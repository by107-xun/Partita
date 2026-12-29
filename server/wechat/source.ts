import path from "node:path";
import fs from "node:fs";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { recentChatContext, recordObserved, observedReady } from "../observed/store";
import { WX_TYPE, type PullClient, type WxMessage, type WxSession } from "./pullClient";
import { collapseSolitaire, solitairePoint } from "./solitaire";
import { type VoiceDeps, prodVoiceDeps, transcribeVoices, voiceLine } from "./voiceText";
import { pollGroupNotices, toolContactDb } from "./groupNotice";
import { fetchAddressBook, isCollabMiniProgramText, resetContactsCache, httpDashClient } from "./dashClient";
import { importAddressBook, mergeToolIdTwins, noteOwnerWxid, ownerWxidFromDbDir, recordWechatMessages } from "../peopleGraph";
import type { WechatStatusView } from "../../shared/protocol";
import { toolFfmpegNow } from "./ffmpeg";
import { cleanSenseTmp, mediaLine, noteImageAlias, queueSense, senseOf, setSenseDeps, withQuotedImage } from "./mediaSense";
import { type StartResult, detectToolDirs, ourToolPid, resolveToolLaunch, startWechatTool } from "./launcher";
import { noteMentions } from "../mentions";
import { effectiveOwnerAliases } from "../ownerAliases";
import { observeCircleSpeech } from "../meme";
import { observeHumanChatTone } from "../personaTone";
import { appMd } from "../timezone";
import { routeIncomingMessage } from "../tickets/routeShadow";
import { HARD_PROMO_OR_FAN_GROUP_RE, matchesCourseName } from "../goals/collectiveRelevance";

export interface WechatConfig {
  enabled: boolean;
  pullUrl: string;
  dashboardUrl: string;
  token?: string;
  groups: string[];
  autoGroups: boolean;
  groupsOff: string[];
  groupsAuto: Record<string, number>;
  activeDays: number;
  lookbackDays: number;
  lookupLines: number;
  backupDbDirs: string[];
  backupOutputDir: string;
  toolPath: string;
  toolAutoStart: boolean;
  dingQuietSec: number;
  dingMaxSec: number;
  walMinMin: number;
  walMaxMin: number;
  hourlyMax: number;
  imageCloud: boolean;
}

const DEFAULTS: WechatConfig = Object.freeze({
  enabled: false, pullUrl: "http://127.0.0.1:8765/api/v1", dashboardUrl: "http://127.0.0.1:5000", groups: [],
  autoGroups: false, groupsOff: [], groupsAuto: {}, activeDays: 14,
  lookbackDays: 30, lookupLines: 40, backupDbDirs: [], backupOutputDir: "",
  toolPath: "", toolAutoStart: true,
  dingQuietSec: 20, dingMaxSec: 45, walMinMin: 10, walMaxMin: 60, hourlyMax: 20, imageCloud: false,
});

function clampInt(v: unknown, def: number, lo: number, hi: number): number {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
}

function cfgFile(): string { return dataPath("wechat.json"); }
function cursorFile(): string { return dataPath("wechat-cursors.json"); }

export function wechatConfig(): WechatConfig {
  try {
    const j = JSON.parse(fs.readFileSync(cfgFile(), "utf8")) as Partial<WechatConfig>;
    return {
      enabled: j.enabled === true,
      pullUrl: typeof j.pullUrl === "string" && j.pullUrl ? j.pullUrl : DEFAULTS.pullUrl,
      dashboardUrl: typeof j.dashboardUrl === "string" && j.dashboardUrl ? j.dashboardUrl : DEFAULTS.dashboardUrl,
      token: typeof j.token === "string" && j.token ? j.token : undefined,
      groups: Array.isArray(j.groups) ? j.groups.filter((x): x is string => typeof x === "string") : [],
      autoGroups: j.autoGroups === true,
      groupsOff: Array.isArray(j.groupsOff) ? j.groupsOff.filter((x): x is string => typeof x === "string") : [],
      groupsAuto: j.groupsAuto && typeof j.groupsAuto === "object"
        ? Object.fromEntries(Object.entries(j.groupsAuto).filter(([, v]) => typeof v === "number")) as Record<string, number> : {},
      activeDays: clampInt(j.activeDays, DEFAULTS.activeDays, 1, 365),
      lookbackDays: clampInt(j.lookbackDays, DEFAULTS.lookbackDays, 1, 365),
      lookupLines: clampInt(j.lookupLines, DEFAULTS.lookupLines, 5, 200),
      backupDbDirs: Array.isArray(j.backupDbDirs) ? j.backupDbDirs.filter((x): x is string => typeof x === "string" && !!x.trim()) : [],
      backupOutputDir: typeof j.backupOutputDir === "string" ? j.backupOutputDir.trim() : "",
      toolPath: typeof j.toolPath === "string" ? j.toolPath.trim() : "",
      toolAutoStart: j.toolAutoStart !== false,
      dingQuietSec: clampInt(j.dingQuietSec, DEFAULTS.dingQuietSec, 5, 300),
      dingMaxSec: clampInt(j.dingMaxSec, DEFAULTS.dingMaxSec, 15, 600),
      walMinMin: clampInt(j.walMinMin, DEFAULTS.walMinMin, 2, 120),
      walMaxMin: clampInt(j.walMaxMin, DEFAULTS.walMaxMin, 10, 360),
      hourlyMax: clampInt(j.hourlyMax, DEFAULTS.hourlyMax, 1, 120),
      imageCloud: j.imageCloud === true,
    };
  } catch { return { ...DEFAULTS }; }
}

export function saveWechatConfig(patch: Partial<WechatConfig>): WechatConfig {
  const next = { ...wechatConfig(), ...patch };
  try {
    fs.writeFileSync(`${cfgFile()}.tmp`, JSON.stringify(next, null, 2), "utf8");
    fs.renameSync(`${cfgFile()}.tmp`, cfgFile());
  } catch (e) { console.warn("[微信] 存配置失败：", e instanceof Error ? e.message : e); }
  return next;
}

export function wechatOn(): boolean {
  const env = process.env.PARTITA_WECHAT;
  if (env === "0") return false;
  if (env === "1") return true;
  return wechatConfig().enabled;
}

const PROBE_KEY = "probe:";
export const PROBE_EVERY_MS = 30 * 60_000;
export const PROBES_PER_ROUND = 6;
const PROBE_LIMIT = 200;
export const NEW_GROUP_LOOKBACK_SEC = 2 * 3600;
const probedAt = new Map<string, number>();
export const PROBE_FAIL_BASE_MS = 2 * 3600_000;
export const PROBE_FAIL_MAX_MS = 12 * 3600_000;
export const MAX_PROBE_TIMEOUTS_PER_ROUND = 2;
const probeBackoff = new Map<string, { until: number; fails: number }>();
let probeBackoffLoadedFrom = "";
function probeBackoffFile(): string { return dataPath("wechat-probe-backoff.json"); }
function ensureProbeBackoffLoaded(now = Date.now()): void {
  const file = probeBackoffFile();
  if (probeBackoffLoadedFrom === file) return;
  probeBackoffLoadedFrom = file;
  probeBackoff.clear();
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, { until?: unknown; fails?: unknown }>;
    for (const [k, v] of Object.entries(raw || {})) {
      if (v && typeof v.until === "number" && typeof v.fails === "number" && v.until > now) {
        probeBackoff.set(k, { until: v.until, fails: Math.max(1, Math.floor(v.fails)) });
      }
    }
  } catch {  }
}
function saveProbeBackoff(now = Date.now()): void {
  const out: Record<string, { until: number; fails: number }> = {};
  for (const [k, v] of probeBackoff.entries()) {
    if (v.until > now) out[k] = v;
  }
  const file = probeBackoffFile();
  try {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(out), "utf8");
    fs.renameSync(`${file}.tmp`, file);
  } catch {  }
}
export function _resetProbeBackoffForTest(keepDisk = false): void {
  probedAt.clear();
  probeBackoff.clear();
  probeBackoffLoadedFrom = "";
  if (!keepDisk) {
    try { fs.rmSync(probeBackoffFile(), { force: true }); } catch {  }
  }
}
const MAX_PROBED_CACHE = 500;
const MAX_LAST_LINES_CACHE = 200;
function loadCursors(): Record<string, number> {
  try {
    const j = JSON.parse(fs.readFileSync(cursorFile(), "utf8")) as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(j)) if (typeof v === "number") out[k] = v;
    return out;
  } catch { return {}; }
}
function saveCursors(c: Record<string, number>): void {
  try {
    fs.writeFileSync(`${cursorFile()}.tmp`, JSON.stringify(c), "utf8");
    fs.renameSync(`${cursorFile()}.tmp`, cursorFile());
  } catch (e) { console.warn("[微信] 存游标失败：", e instanceof Error ? e.message : e); }
}

export function ownerSpoke(m: WxMessage): boolean {
  const kinds: number[] = [WX_TYPE.TEXT, WX_TYPE.QUOTE, WX_TYPE.VOICE, WX_TYPE.IMAGE, WX_TYPE.VIDEO, WX_TYPE.FILE, WX_TYPE.FORWARD, WX_TYPE.SOLITAIRE];
  return m.self && kinds.includes(m.type) && (m.type === WX_TYPE.VIDEO || !!(m.content || "").trim());
}

const PROMO_OR_FAN_GROUP_RE = HARD_PROMO_OR_FAN_GROUP_RE;
const ALL_MENTION_RE = /@(?:所有人|全体成员)/;
const WORK_TASK_CUE_RE = /(?:任务|作业|随堂|携带|带电脑|自带|带好|带齐|按时上课|准时上课|调课|补课|停课|换教室|教室|考核|综述|手写|点名|考勤|测验|小测|笔试|机试|汇报|提交|上交|截止|ddl|开会|例会|组会|大组会|签到|填表|问卷|测评|发群里|发在群里|发到群里|核对|汇总|交一下|发一下|统计|上报|答辩|考试|报备|打分|领表|放假|寒假|暑假|收假|离校|返校|开学|购票|通知|查收|安排)/i;
const FORMAL_NOTICE_OPENING_RE = /(?:各位同学|全体(?:同学|研[一二三]|大四|博士|成员|师生)|关于.{2,18}(?:安排|通知)|通知如下)/;
const COURSE_TASK_EXTRA_RE = /(?:学习通|雨课堂|小组作业|课程作业|随堂|携带|带电脑|选题|分组|ppt|课件|资料|汇报|说明|调课|补课|教室|下次课|下节课|后面的课程)/i;
const TASK_OR_COURSE_GROUP_NAME_RE = /(?:小组|作业|组长|课题|项目|调研|答辩|汇报|实训|课程|班$|专硕|实验组)/;
const PROMO_MSG_RE = /(?:领券|下单|折扣|开播|直播间|秒杀|抽奖|满减|包邮|拼团|立减|抢购|福利|进店|优惠券|限量|免单|砍价|团购价|报价|家教|一小时|接彩印|求问.{0,12}用|出.{1,10}(?:知识点|教材|二手)|点点关注|求关注|圣诞节?快乐|新年快乐|生日快乐|大麦开抢|报销名额)/i;

export function matchesTimetableCourseGroup(groupName: string, courseNames: readonly string[]): boolean {
  return matchesCourseName(groupName, courseNames);
}

export function urgentAllTaskInGroup(
  s: Pick<WxSession, "isGroup" | "name">,
  msgs: readonly WxMessage[],
  ownerAliases: readonly string[] = [],
  courseNames: readonly string[] = [],
): WxMessage | undefined {
  if (!s.isGroup || PROMO_OR_FAN_GROUP_RE.test(s.name || "")) return undefined;
  const cleanAliases = ownerAliases.map((a) => a.trim()).filter((a) => a.length >= 2);
  const directHit = msgs.find((m) => {
    if (m.self || (m.type !== WX_TYPE.TEXT && m.type !== WX_TYPE.QUOTE)) return false;
    const text = (m.content || "").trim();
    if (!text || PROMO_MSG_RE.test(text)) return false;
    if (ALL_MENTION_RE.test(text) && WORK_TASK_CUE_RE.test(text)) return true;
    if (text.length >= 30 && FORMAL_NOTICE_OPENING_RE.test(text) && WORK_TASK_CUE_RE.test(text)) return true;
    if (cleanAliases.length && text.includes("@")) {
      return cleanAliases.some((alias) => text.includes(`@${alias}`));
    }
    return false;
  });
  if (directHit) return directHit;

  const isCourseGroup = matchesTimetableCourseGroup(s.name || "", courseNames);
  const isTaskGroup = isCourseGroup || TASK_OR_COURSE_GROUP_NAME_RE.test(s.name || "");
  if (!isTaskGroup) return undefined;

  const taskSignal = msgs.find((m) => {
    if (m.self) return false;
    const text = (m.content || "").trim();
    if (PROMO_MSG_RE.test(text)) return false;
    if (m.type === WX_TYPE.FILE) return true;
    if (m.type === WX_TYPE.LINK && isCollabMiniProgramText(text)) return true;
    if ((m.type === WX_TYPE.TEXT || m.type === WX_TYPE.QUOTE) && (WORK_TASK_CUE_RE.test(text) || COURSE_TASK_EXTRA_RE.test(text))) {
      return true;
    }
    return false;
  });
  const ownerSticker = msgs.find((m) => m.self && m.type === WX_TYPE.STICKER);
  if (isCourseGroup && (taskSignal || ownerSticker)) return taskSignal ?? ownerSticker;
  if (taskSignal && ownerSticker) return ownerSticker;
  return undefined;
}

export function keepMessage(m: WxMessage): boolean {
  const kinds: number[] = [WX_TYPE.TEXT, WX_TYPE.QUOTE, WX_TYPE.FILE, WX_TYPE.IMAGE, WX_TYPE.VIDEO, WX_TYPE.FORWARD, WX_TYPE.SOLITAIRE, WX_TYPE.VOICE, WX_TYPE.LINK];
  if (!kinds.includes(m.type)) return false;
  if (m.type === WX_TYPE.VIDEO) return true;
  const t = (m.content || "").trim();
  if (!t) return false;
  return true;
}

export function ownRepliesDropped(all: readonly WxMessage[]): WxMessage[] {
  return all.filter((m) => m.self && !keepMessage(m) && m.type !== WX_TYPE.SYSTEM && m.type !== WX_TYPE.RECALL);
}

export const SELF_LABEL = "我（主人自己）";

export function pointOf(m: WxMessage, look?: Parameters<typeof mediaLine>[1]): string {
  const who = m.self ? SELF_LABEL : (m.name || m.sender || "").trim();
  const lead = (verb: string, body: string) => (who ? `${who} ${verb}：${body}` : `${verb}：${body}`);
  if (m.type === WX_TYPE.FILE) {
    const fname = (m.content || "").replace(/^\s*\[文件\]\s*/, "").trim().slice(0, 120) || "一个文件";
    const e = m.media ? (look ?? senseOf)(m.media) : undefined;
    return lead("发来文件", e?.text ? `${fname}，正文：「${e.text}」` : fname);
  }
  if (m.type === WX_TYPE.IMAGE) return lead("发了图片", mediaLine(m, look));
  if (m.type === WX_TYPE.VIDEO) return lead("发了视频", "[视频]");
  if (m.type === WX_TYPE.FORWARD) return lead("转发了聊天记录", (m.content || "").replace(/^\[聊天记录[^\]]*\]\s*/, "").slice(0, 500));
  if (m.type === WX_TYPE.SOLITAIRE) return solitairePoint(m, who, SELF_LABEL);
  if (m.type === WX_TYPE.VOICE) return lead("发了语音", voiceLine(m));
  if (m.type === WX_TYPE.LINK) return lead("分享了", (m.content || "").replace(/\s+/g, " ").trim().slice(0, 200));
  const body = (m.type === WX_TYPE.QUOTE ? withQuotedImage(m) : (m.content || "")).trim().replace(/\s+/g, " ").slice(0, m.referImg ? 480 : 600);
  return who ? `${who}：${body}` : body;
}

const SENSE_RETRY_DELAYS_MS = [45_000, 180_000] as const;

function senseLater(
  m: WxMessage,
  s: WxSession,
  doing: string,
  groupId: string,
  context: string,
  attempt = 0,
  onLateSensed?: () => void,
): void {
  if (!m.media || senseOf(m.media)) return;
  ensureSenseDeps();
  const media = m.media;
  void queueSense(media, () => {
    try {
      if (!observedReady() || privacyOn()) return;
      recordObserved({
        channel: "chat", points: [`${pointOf(m)}${context ? `（当时前后在说：${context}）` : ""}`], sourceLabel: s.name, doing,
        fromMs: m.ts * 1000, toMs: m.ts * 1000, groupId,
      });
      onLateSensed?.();
    } catch (e) { console.warn("[微信·看图读文件] 补记失败：", e instanceof Error ? e.message : e); }
  }, context).then((entry) => {
    if (!entry && !senseOf(media) && attempt < SENSE_RETRY_DELAYS_MS.length && !privacyOn()) {
      const t = setTimeout(() => {
        if (!senseOf(media) && !privacyOn()) senseLater(m, s, doing, groupId, context, attempt + 1, onLateSensed);
      }, SENSE_RETRY_DELAYS_MS[attempt]);
      t.unref();
    }
  }).catch(() => {});
}

export const SENSE_WAIT_MS = 120_000;

export async function waitSensed(msgs: readonly WxMessage[], waitMs: number): Promise<void> {
  const jobs = msgs.flatMap((m) => (m.media ? [queueSense(m.media)] : []));
  if (!jobs.length) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.allSettled(jobs), new Promise<void>((r) => { timer = setTimeout(r, waitMs); })]);
  if (timer) clearTimeout(timer);
}

export function chatContextAround(list: readonly WxMessage[], i: number, n = 3): string {
  const cut = (w: WxMessage) => pointOf(w).replace(/\s+/g, " ").slice(0, 60);
  const before = list.slice(Math.max(0, i - n), i).map(cut);
  const after = list.slice(i + 1, i + 1 + n).map(cut);
  return [...before, ...(after.length ? ["（图之后）", ...after] : [])].join(" / ");
}

let senseDepsReady = false;
export function ensureSenseDeps(): void {
  if (senseDepsReady) return;
  senseDepsReady = true;
  cleanSenseTmp();
  setSenseDeps({
    async fetchBytes(media) {
      const cfg = wechatConfig();
      const q = `?md5=${encodeURIComponent(media.md5)}&path=${encodeURIComponent(media.localPath)}`
        + `&type=${media.kind === "image" ? 3 : 6}&file_name=${encodeURIComponent(media.fileName)}`;
      const r = await fetch(`${cfg.dashboardUrl.replace(/\/+$/, "")}/api/hardlink-media${q}`, {
        headers: cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}, signal: AbortSignal.timeout(30_000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    },
    async seeImage(file, context) {
      const { loadImageFile, analyzeImageInContext } = await import("../vision");
      const { privateViaCloudOn } = await import("../localModel");
      const img = await loadImageFile(file, 1600);
      const [, w = "0", h = "0"] = /（(\d+)×(\d+)）/.exec(img.sourceLabel) ?? [];
      const r = await analyzeImageInContext(img.imageDataUrl, { context, cloud: wechatConfig().imageCloud || privateViaCloudOn(), fallbackLocal: true });
      return { text: r.text, desc: r.summary, about: r.about, w: Number(w), h: Number(h) };
    },
    async readFile(file, ext) {
      const rd = await import("../readDoc");
      if (ext === "docx") return rd.readDocx(file);
      if (ext === "doc") return rd.readLegacyDoc(file);
      if (ext === "xlsx") {
        const ownerNames = await effectiveOwnerAliases().catch(() => []);
        return rd.readXlsxSmart(file, { ownerAliases: ownerNames });
      }
      if (ext === "csv") {
        const buf = fs.readFileSync(file);
        if (buf.subarray(0, 4096).includes(0)) throw new Error("看着不像文本");
        const raw = buf.toString("utf8");
        if (raw.length > 2500) {
          const ownerNames = await effectiveOwnerAliases().catch(() => []);
          if (ownerNames.length) {
            const { extractOwnerSpreadsheetDigest } = await import("../officeText");
            const rows = raw.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split(",").map((c) => c.trim().replace(/^"|"$/g, "")).join("\t"));
            const { digest } = extractOwnerSpreadsheetDigest([{ name: "CSV", rows }], { ownerAliases: ownerNames });
            if (digest) return digest;
          }
        }
        return raw;
      }
      if (ext === "pptx") return rd.readPptx(file);
      if (ext === "pdf") return rd.readPdf(file);
      const buf = fs.readFileSync(file);
      if (buf.subarray(0, 4096).includes(0)) throw new Error("看着不像文本");
      return buf.toString("utf8");
    },
  });
}

export const SEG_GAP_SEC = 10 * 60;
export const SEG_MAX_SPAN_SEC = 30 * 60;

export function splitByTime<T extends { ts: number }>(msgs: readonly T[]): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  for (const m of msgs) {
    const prev = cur[cur.length - 1];
    if (cur.length && (m.ts - prev.ts > SEG_GAP_SEC || m.ts - cur[0].ts > SEG_MAX_SPAN_SEC)) { out.push(cur); cur = []; }
    cur.push(m);
  }
  if (cur.length) out.push(cur);
  return out;
}

export interface IngestResult { bySession: Record<string, number>; total: number; primed: number }

export interface IngestDeps {
  client: PullClient;
  groups: ReadonlySet<string>;
  autoGroups?: { off: ReadonlySet<string>; onJoin: (s: WxSession, spokeAtMs: number, nowMs: number, reason?: "spoke" | "urgent_all" | "timetable_course") => void; everyMs?: number };
  joinedAt?: Readonly<Record<string, number>>;
  quietEveryMs?: number;
  activeDays?: number;
  onHelp?: (seg: { groupId: string; from: string; doing: string; points: string[]; pointTimes?: number[]; todos?: boolean; atMs?: number; before?: string[]; beforeTimes?: number[] }) => void;
  onPrivate?: (wxid: string, msgs: readonly WxMessage[]) => void;
  voice?: VoiceDeps;
  courseNames?: readonly string[];
  now?: number;
}

const lastLines = new Map<string, string[]>();
const CONTEXT_LINES = 20;

export async function ingestOnce(deps: IngestDeps): Promise<IngestResult> {
  const now = deps.now ?? Date.now();
  const nowSec = Math.floor(now / 1000);
  const result: IngestResult = { bySession: {}, total: 0, primed: 0 };
  if (privacyOn() || !observedReady()) return result;

  let sessions: WxSession[];
  try { sessions = await deps.client.sessions(); }
  catch (e) { console.warn("[微信] 取会话列表失败：", e instanceof Error ? e.message : e); return result; }

  const cursors = loadCursors();
  const hadCursors = Object.keys(cursors).length > 0;
  let dirty = false;
  const quietEvery = deps.quietEveryMs ?? 0;
  const askQuiet = quietEvery <= 0 || now - lastQuietSweep() >= quietEvery;

  const isListed = (s: WxSession) => !s.isGroup || deps.groups.has(s.id);
  ensureProbeBackoffLoaded(now);
  const unlisted = sessions.filter((s) => !isListed(s)).sort((a, b) => (probedAt.get(a.id) ?? 0) - (probedAt.get(b.id) ?? 0));
  const ordered = [...sessions.filter(isListed), ...unlisted];
  let probes = 0;
  let probeTimeouts = 0;
  for (const s of ordered) {
    const listed = isListed(s);
    if (!listed && (!deps.autoGroups || deps.autoGroups.off.has(s.id))) continue;
    if (!listed) {
      if (probeTimeouts >= MAX_PROBE_TIMEOUTS_PER_ROUND) continue;
      const bo = probeBackoff.get(s.id);
      if (bo && now < bo.until) continue;
      if (s.lastAt === undefined) continue;
      const every = deps.autoGroups?.everyMs ?? PROBE_EVERY_MS;
      const last = probedAt.get(s.id);
      if (last !== undefined && now - last < every) continue;
    }
    const key = listed ? s.id : `${PROBE_KEY}${s.id}`;
    let firstSeenNewGroup = false;
    if (cursors[key] === undefined) {
      const freshNewGroup = !listed && hadCursors && cursors[s.id] === undefined
        && s.lastAt !== undefined && s.lastAt <= nowSec && nowSec - s.lastAt <= NEW_GROUP_LOOKBACK_SEC;
      if (!freshNewGroup) {
        cursors[key] = nowSec; dirty = true; result.primed++; continue;
      }
      if (probes >= PROBES_PER_ROUND) continue;
      firstSeenNewGroup = true;
    }
    const effectiveCursor = firstSeenNewGroup ? Math.max(0, nowSec - NEW_GROUP_LOOKBACK_SEC) : cursors[key];
    const joined = listed ? Math.floor((deps.joinedAt?.[s.id] ?? 0) / 1000) : 0;
    const sinceCursor = joined > effectiveCursor ? joined : effectiveCursor;
    if (!firstSeenNewGroup && joined > cursors[key]) { cursors[key] = joined; dirty = true; }
    const recent = sinceCursor >= nowSec - (deps.activeDays ?? 0) * 86400;
    if (listed && s.lastAt === undefined && !askQuiet && !recent) continue;
    if (!firstSeenNewGroup && s.lastAt !== undefined && s.lastAt <= sinceCursor) continue;

    let batch: { messages: WxMessage[]; nextSince: number; hasMore: boolean };
    if (!listed) {
      if (probes >= PROBES_PER_ROUND) continue;
      probes++;
      if (probedAt.size >= MAX_PROBED_CACHE && !probedAt.has(s.id)) {
        const oldestKey = probedAt.keys().next().value;
        if (oldestKey !== undefined) probedAt.delete(oldestKey);
      }
      probedAt.set(s.id, now);
    }
    try {
      batch = await deps.client.messages(s.id, sinceCursor, listed ? undefined : PROBE_LIMIT);
      if (!listed && probeBackoff.delete(s.id)) saveProbeBackoff(now);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!listed) {
        probeTimeouts++;
        const prevFails = probeBackoff.get(s.id)?.fails ?? 0;
        const fails = prevFails + 1;
        const waitMs = Math.min(PROBE_FAIL_MAX_MS, PROBE_FAIL_BASE_MS * (2 ** Math.min(3, fails - 1)));
        probeBackoff.set(s.id, { until: now + waitMs, fails });
        saveProbeBackoff(now);
        console.warn(`[微信] 取未勾群「${s.name}」超时/失败（退避 ${Math.round(waitMs / 3600_000)}h）：`, msg);
      } else {
        console.warn(`[微信] 取「${s.name}」消息失败：`, msg);
      }
      continue;
    }

    let justJoined = false;
    if (!listed) {
      const spoke = batch.messages.find(ownerSpoke);
      const ownerNames = spoke ? [] : await effectiveOwnerAliases().catch(() => []);
      const urgentTask = spoke ? undefined : urgentAllTaskInGroup(s, batch.messages, ownerNames, deps.courseNames ?? []);
      const trigger = spoke ?? urgentTask;
      if (!trigger) {
        const nextProbe = firstSeenNewGroup ? Math.max(batch.nextSince, nowSec) : batch.nextSince;
        if (firstSeenNewGroup || nextProbe > cursors[key]) { cursors[key] = nextProbe; dirty = true; }
        continue;
      }
      justJoined = true;
      cursors[s.id] = sinceCursor;
      delete cursors[key];
      dirty = true;
      const joinReason: "spoke" | "urgent_all" | "timetable_course" = spoke
        ? "spoke"
        : matchesTimetableCourseGroup(s.name || "", deps.courseNames ?? [])
          ? "timetable_course"
          : "urgent_all";
      deps.autoGroups?.onJoin(s, (trigger.ts || nowSec) * 1000, now, joinReason);
    }

    for (const m of batch.messages) noteImageAlias(m.media);
    const kept = collapseSolitaire(batch.messages.filter(keepMessage));
    if (deps.voice && kept.some((m) => m.type === WX_TYPE.VOICE)) {
      try { const n = await transcribeVoices(kept.filter((m) => m.type === WX_TYPE.VOICE), s.id, deps.voice); if (n) console.log(`[微信·语音] 「${s.name}」转了 ${n} 条语音`); }
      catch (e) { console.warn("[微信·语音] 转写出错（不影响读消息）：", e instanceof Error ? e.message : e); }
    }
    const prevCursor = cursors[s.id];
    const hadPrevCursor = Object.prototype.hasOwnProperty.call(cursors, s.id);
    if (batch.nextSince > cursors[s.id]) { cursors[s.id] = batch.nextSince; dirty = true; }
    try { recordWechatMessages(s, batch.messages); } catch (e) { console.warn("[人物库] 记微信里的人失败（不影响读消息）：", e instanceof Error ? e.message : e); }
    if (s.isGroup) void guessRolesForBatch(s, batch.messages, deps.client, now);
    const ownOnly = s.isGroup ? [] : ownRepliesDropped(batch.messages);
    if (!s.isGroup && (kept.length || ownOnly.length)) {
      const relevant = new Set([...kept, ...ownOnly]);
      try { deps.onPrivate?.(s.id, batch.messages.filter(m => relevant.has(m))); }
      catch (e) { console.warn("[回复推荐] 收消息时出错", e instanceof Error ? e.message : e); }
    }
    if (!kept.length) continue;
    try { noteMentions(kept.map((m) => m.content).join("\n"), "微信", (kept[kept.length - 1].ts || 0) * 1000 || now); } catch {  }
    try {
      const wxTexts = kept
        .filter((m) => (m.type === WX_TYPE.TEXT || m.type === WX_TYPE.QUOTE) && !m.media && m.content.trim().length >= 2)
        .map((m) => ({ text: m.content.trim(), self: m.self, who: m.self ? undefined : s.name, channel: "wechat" as const }));
      if (wxTexts.length) {
        observeCircleSpeech(wxTexts, null, "wechat");
        const ownerCasual = wxTexts.filter((x) => x.self).map((x) => x.text);
        if (ownerCasual.length) observeHumanChatTone(ownerCasual, "wechat");
      }
    } catch {  }

    const doing = s.isGroup ? `微信群聊·${s.name}` : `微信·${s.name}`;
    const segs = splitByTime(kept);
    const allPoints: string[] = [];
    const allTimes: number[] = [];
    let lastGroupId = "";
    try {
      const pendingLateSense: Array<{ m: WxMessage; groupId: string; ctx: string }> = [];
      for (const seg of segs) {
        const points = seg.map((m) => pointOf(m));
        const times = seg.map((m) => (m.ts || nowSec) * 1000);
        const fromMs = (seg[0].ts || nowSec) * 1000;
        const toMs = (seg[seg.length - 1].ts || nowSec) * 1000;
        lastGroupId = `wx:${s.id}:${seg[0].ts || nowSec}`;
        recordObserved({ channel: "chat", points, sourceLabel: s.name, doing, fromMs, toMs, groupId: lastGroupId });
        for (const m of seg) {
          if (m.self) continue;
          const txt = pointOf(m);
          if (!txt) continue;
          routeIncomingMessage({
            sourceId: `${lastGroupId}:${m.id || m.ts || 0}`,
            channel: "wechat",
            chatId: s.id,
            senderWechatId: m.sender || undefined,
            senderName: s.name,
            text: txt,
            hasAttachment: Boolean(m.media),
            at: (m.ts || nowSec) * 1000,
          });
        }
        allPoints.push(...points);
        allTimes.push(...times);
        for (const m of seg) if (m.media) pendingLateSense.push({ m, groupId: lastGroupId, ctx: chatContextAround(kept, kept.indexOf(m)) });
      }
      result.bySession[s.id] = allPoints.length;
      result.total += allPoints.length;
      const storedCtx = observedReady()
        ? recentChatContext(s.name, (kept[0]?.ts || nowSec) * 1000, { limit: CONTEXT_LINES, conversationId: s.id })
        : { lines: [], times: [] };
      let joinBefore: string[] = [];
      let joinBeforeTimes: number[] = [];
      if (justJoined && !firstSeenNewGroup && !storedCtx.lines.length) {
        const firstTs = kept[0]?.ts || nowSec;
        if (firstTs > 0) {
          try {
            const peek = await deps.client.messages(s.id, Math.max(0, firstTs - NEW_GROUP_LOOKBACK_SEC), PROBE_LIMIT);
            const prev = collapseSolitaire(peek.messages.filter((m) => m.ts < firstTs && keepMessage(m))).slice(-CONTEXT_LINES);
            joinBefore = prev.map((m) => pointOf(m));
            joinBeforeTimes = prev.map((m) => (m.ts || firstTs) * 1000);
          } catch {  }
        }
      }
      const before = storedCtx.lines.length ? storedCtx.lines : joinBefore.length ? joinBefore : (lastLines.get(s.id) ?? []);
      const beforeTimes = storedCtx.lines.length
        ? (storedCtx.times.length === storedCtx.lines.length ? storedCtx.times : undefined)
        : (joinBefore.length ? joinBeforeTimes : undefined);
      if (lastLines.size >= MAX_LAST_LINES_CACHE && !lastLines.has(s.id)) {
        const oldestKey = lastLines.keys().next().value;
        if (oldestKey !== undefined) lastLines.delete(oldestKey);
      }
      lastLines.set(s.id, [...(lastLines.get(s.id) ?? joinBefore), ...allPoints].slice(-CONTEXT_LINES));
      const helpSeg = (points: string[]) => ({
        groupId: lastGroupId,
        from: s.isGroup ? `微信群「${s.name}」` : `微信·${s.name}`,
        doing,
        points,
        pointTimes: allTimes,
        todos: true,
        atMs: (kept[kept.length - 1]?.ts || nowSec) * 1000,
        before,
        ...(beforeTimes ? { beforeTimes } : {}),
      });
      const help = deps.onHelp;
      let initialHelpDone = false;
      let lateHelpTimer: ReturnType<typeof setTimeout> | null = null;
      const triggerLateHelp = help
        ? () => {
            if (!initialHelpDone) return;
            if (lateHelpTimer) return;
            lateHelpTimer = setTimeout(() => {
              lateHelpTimer = null;
              if (privacyOn()) return;
              try {
                help(helpSeg(segs.flat().map((m) => pointOf(m))));
              } catch (e) {
                console.warn(`[微信] 延迟看图后补抽待办失败（${s.name}）：`, e instanceof Error ? e.message : e);
              }
            }, 400);
            lateHelpTimer.unref?.();
          }
        : undefined;
      for (const item of pendingLateSense) {
        senseLater(item.m, s, doing, item.groupId, item.ctx, 0, triggerLateHelp);
      }
      const unseen = kept.filter((m) => m.media && !senseOf(m.media));
      if (help && unseen.length) {
        void waitSensed(unseen, SENSE_WAIT_MS).then(() => {
          initialHelpDone = true;
          help(helpSeg(segs.flat().map((m) => pointOf(m))));
        }).catch((e) => console.warn(`[微信] 等看图后再想要不要帮忙失败（${s.name}）：`, e instanceof Error ? e.message : e));
      } else {
        initialHelpDone = true;
        help?.(helpSeg(allPoints));
      }
    } catch (e) {
      if (hadPrevCursor) cursors[s.id] = prevCursor;
      else delete cursors[s.id];
      console.warn(`[微信] 写见闻失败（${s.name}，已回滚游标下次重读）：`, e instanceof Error ? e.message : e);
      continue;
    }
    saveCursors(cursors); dirty = false;
  }

  if (dirty) saveCursors(cursors);
  if (quietEvery > 0 && askQuiet) saveQuietSweep(now);
  return result;
}

export const QUIET_EVERY_MS = 3 * 3600_000;
const quietFile = () => dataPath("wechat-quiet.json");
function lastQuietSweep(): number { try { return Number((JSON.parse(fs.readFileSync(quietFile(), "utf8")) as { at?: unknown }).at) || 0; } catch { return 0; } }
function saveQuietSweep(at: number): void { try { fs.writeFileSync(quietFile(), JSON.stringify({ at }), "utf8"); } catch {  } }

function lastPollFile(): string { return dataPath("wechat-lastpoll.json"); }
let lastPoll: { at: number; total: number } | null = (() => {
  try { const j = JSON.parse(fs.readFileSync(lastPollFile(), "utf8")) as { at?: unknown; total?: unknown }; return typeof j.at === "number" ? { at: j.at, total: Number(j.total) || 0 } : null; } catch { return null; }
})();
export function lastWechatPoll(): { at: number; total: number } | null { return lastPoll; }

export function firstWechatPollDelay(lastAt: number | null, now: number, periodMs: number, soonMs = 2 * 60_000): number {
  if (lastAt === null) return soonMs;
  return Math.max(soonMs, periodMs - (now - lastAt));
}

let registeredOnHelp: IngestDeps["onHelp"] | undefined;
export function setWechatOnHelp(fn: IngestDeps["onHelp"]): void { registeredOnHelp = fn; }
let registeredOnPrivate: IngestDeps["onPrivate"] | undefined;
export function setWechatOnPrivate(fn: IngestDeps["onPrivate"]): void { registeredOnPrivate = fn; }

export async function pollWechatOnce(
  onHelp?: IngestDeps["onHelp"], now = Date.now(), full = false,
): Promise<IngestResult> {
  if (!wechatOn()) return { bySession: {}, total: 0, primed: 0 };
  const cfg = wechatConfig();
  const client = httpDashClient(cfg.dashboardUrl, cfg.token);
  const autoGroups = cfg.autoGroups ? { off: new Set(cfg.groupsOff), onJoin: joinGroup } : undefined;
  const ff = (await import("../recordings")).findFfmpeg();
  const voice = ff ? prodVoiceDeps(cfg.dashboardUrl, ff.path, cfg.token) : undefined;
  const courseNames = await import("../schedule/store")
    .then((m) => [...new Set(m.timetable().map((e) => e.course).filter(Boolean))])
    .catch(() => [] as string[]);
  const r = await ingestOnce({ client, groups: new Set(cfg.groups), autoGroups, joinedAt: cfg.groupsAuto, quietEveryMs: full ? 1 : QUIET_EVERY_MS, activeDays: cfg.activeDays, onHelp: onHelp ?? registeredOnHelp, onPrivate: registeredOnPrivate, ...(voice ? { voice } : {}), courseNames, now });
  lastPoll = { at: now, total: r.total };
  try { fs.writeFileSync(lastPollFile(), JSON.stringify(lastPoll), "utf8"); } catch {  }
  return r;
}

export function joinGroup(
  s: WxSession,
  spokeAtMs: number,
  nowMs = Date.now(),
  reason: "spoke" | "urgent_all" | "timetable_course" = "spoke",
): boolean {
  const cfg = wechatConfig();
  if (cfg.groups.includes(s.id) || cfg.groupsOff.includes(s.id)) return false;
  saveWechatConfig({ groups: [...cfg.groups, s.id], groupsAuto: { ...cfg.groupsAuto, [s.id]: nowMs } });
  const why = reason === "timetable_course"
    ? `群「${s.name}」匹配在修课表课程且出现课程通知（${appMd(spokeAtMs)}）`
    : reason === "urgent_all"
      ? `群「${s.name}」出现 @所有人/全员任务通知（${appMd(spokeAtMs)}）`
      : `你 ${appMd(spokeAtMs)} 在群「${s.name}」里说了话`;
  console.log(`[微信] ${why} → 自动勾上，之后这个群的新消息也读`);
  return true;
}

export const PAST_GROUP_DAYS = 14;
const PAST_GROUP_LIMIT = 1000;
let scanningGroups = false;

export async function scanPastGroups(
  now = Date.now(),
  client?: PullClient,
  courseNames?: readonly string[],
): Promise<string[] | null> {
  if (!wechatOn() || privacyOn() || scanningGroups) return null;
  scanningGroups = true;
  try {
    const cfg = wechatConfig();
    const c = client ?? httpDashClient(cfg.dashboardUrl, cfg.token);
    const skip = new Set([...cfg.groups, ...cfg.groupsOff]);
    const since = Math.floor(now / 1000) - PAST_GROUP_DAYS * 86400;
    const courses = courseNames ?? await import("../schedule/store")
      .then((m) => [...new Set(m.timetable().map((e) => e.course).filter(Boolean))])
      .catch(() => [] as string[]);
    const joined: string[] = [];
    for (const s of await c.sessions()) {
      if (!s.isGroup || skip.has(s.id)) continue;
      if (s.lastAt !== undefined && s.lastAt <= since) continue;
      let msgs: WxMessage[];
      try { msgs = (await c.messages(s.id, since, PAST_GROUP_LIMIT)).messages; } catch { continue; }
      const spoke = msgs.filter(ownerSpoke).pop();
      if (spoke) {
        if (joinGroup(s, spoke.ts * 1000, now, "spoke")) joined.push(s.name);
        continue;
      }
      if (courses.length && matchesTimetableCourseGroup(s.name || "", courses)) {
        const courseHit = urgentAllTaskInGroup(s, msgs, [], courses) ?? msgs.find(keepMessage);
        if (courseHit && joinGroup(s, (courseHit.ts || Math.floor(now / 1000)) * 1000, now, "timetable_course")) {
          joined.push(s.name);
        }
      }
    }
    console.log(`[微信] 回头找了近 ${PAST_GROUP_DAYS} 天：你说过话或在修课表课程群、之前没勾的群 ${joined.length} 个，已勾上`);
    return joined;
  } catch (e) {
    console.warn("[微信] 回头找群失败：", e instanceof Error ? e.message : e);
    return null;
  } finally { scanningGroups = false; }
}

async function detectBackupDbDirs(root: string, headers: Record<string, string>): Promise<string[]> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15_000);
  try {
    const r = await fetch(`${root}/api/backup/run`, { method: "POST", headers, body: JSON.stringify({ days: 1 }), signal: ctl.signal });
    if (!r.ok || !r.body) return [];
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (let i = 0; i < 40 && !buf.includes("\n"); i++) { const { done, value } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true }); }
    try { await reader.cancel(); } catch {  }
    const ln = buf.split(/\r?\n/).find((l) => l.startsWith("data:"));
    if (!ln) return [];
    const d = JSON.parse(ln.slice(5)) as { matches?: { db_path?: unknown }[] };
    return (d.matches || []).map((m) => (typeof m.db_path === "string" ? m.db_path : "")).filter(Boolean);
  } catch { return []; } finally { clearTimeout(timer); }
}

export interface DbDirInfo { path: string; lastAt: number | null; bytes: number }

export function describeDbDir(dir: string): DbDirInfo {
  let lastAt: number | null = null;
  let bytes = 0;
  const walk = (p: string, depth: number) => {
    let ents: fs.Dirent[];
    try { ents = fs.readdirSync(p, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = `${p}${p.endsWith("\\") || p.endsWith("/") ? "" : "\\"}${e.name}`;
      if (e.isDirectory()) { if (depth < 3) walk(full, depth + 1); continue; }
      try {
        const st = fs.statSync(full);
        bytes += st.size;
        if (lastAt === null || st.mtimeMs > lastAt) lastAt = st.mtimeMs;
      } catch {  }
    }
  };
  walk(dir, 0);
  return { path: dir, lastAt, bytes };
}

export async function detectBackupDbDirsFromConfig(): Promise<DbDirInfo[]> {
  const cfg = wechatConfig();
  const headers: Record<string, string> = { "content-type": "application/json", ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}) };
  const dirs = await detectBackupDbDirs(cfg.dashboardUrl.replace(/\/+$/, ""), headers);
  return dirs.map(describeDbDir).sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0));
}

async function runBackupFor(root: string, headers: Record<string, string>, dbDir: string, timeoutMs: number, outputDir = ""): Promise<boolean> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const body: Record<string, unknown> = { db_dir: dbDir, days: 1 };
    if (outputDir) body.output_dir = outputDir;
    const r = await fetch(`${root}/api/backup/run`, { method: "POST", headers, body: JSON.stringify(body), signal: ctl.signal });
    if (!r.ok || !r.body) return false;
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    let sseErr = "";
    let doneErrors: string[] = [];
    let sawSuccess: boolean | null = null;
    const consume = (chunk: string) => {
      buf += chunk;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      for (const ln of lines) {
        if (!ln.startsWith("data:")) continue;
        try {
          const ev = JSON.parse(ln.slice(5)) as { stage?: string; message?: string; result?: { success?: boolean; errors?: unknown[] } };
          if (ev.stage === "error") sseErr = String(ev.message || "备份出错");
          if (ev.stage === "done" && ev.result && typeof ev.result === "object") {
            if (typeof ev.result.success === "boolean") sawSuccess = ev.result.success;
            if (Array.isArray(ev.result.errors)) doneErrors = ev.result.errors.map((x) => String(x)).filter(Boolean);
          }
        } catch {  }
      }
    };
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) consume(dec.decode(value, { stream: true }));
    }
    consume(dec.decode() + "\n");
    if (sseErr || doneErrors.length || sawSuccess === false) {
      console.warn(`[微信] 增量备份返回错误（chats.db 索引可能未更新）：${sseErr || doneErrors.join("；") || "success=false"}`);
      return false;
    }
    return true;
  } catch { return false; } finally { clearTimeout(timer); }
}

let lastDbDirs: string[] = [];
export function wechatDbDirs(): string[] { return lastDbDirs.length ? lastDbDirs : wechatConfig().backupDbDirs; }

export async function refreshBackup(timeoutMs = 180_000, onProgress?: (text: string) => void): Promise<boolean> {
  const cfg = wechatConfig();
  const root = cfg.dashboardUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = { "content-type": "application/json", ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}) };
  const dirs = cfg.backupDbDirs.length ? cfg.backupDbDirs
    : (await detectBackupDbDirs(root, headers)).map(describeDbDir).sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0)).slice(0, 1).map((d) => d.path);
  if (!dirs.length) { console.warn("[微信] 备份没跑：工具没检出任何账号数据库目录（db_dir）"); return false; }
  lastDbDirs = dirs;
  for (const d of dirs) { const w = ownerWxidFromDbDir(d); if (w) try { noteOwnerWxid(w); } catch (e) { console.warn("[人物库] 记主人微信号失败（不影响备份）：", e instanceof Error ? e.message : e); } }
  const per = Math.max(45_000, Math.floor(timeoutMs / dirs.length));
  let any = false;
  for (const [i, d] of dirs.entries()) {
    onProgress?.(dirs.length > 1 ? `正在备份第 ${i + 1}/${dirs.length} 个账号（解密最近的消息，一个账号一两分钟）……` : "正在备份（解密最近的消息，一两分钟）……");
    if (await runBackupFor(root, headers, d, per, cfg.backupOutputDir)) any = true;
  }
  console.log(`[微信] 增量备份：${dirs.length} 个账号，${any ? "至少一个跑完" : "都没跑成（超时/连不上）"}`);
  if (any) resetContactsCache();
  return any;
}

export async function ensureWechatTool(): Promise<StartResult | null> {
  if (!wechatOn()) return null;
  let cfg = wechatConfig();
  if (!cfg.toolAutoStart) return null;
  if (!cfg.toolPath) {
    const found = detectToolDirs();
    if (found.length !== 1) {
      console.log(`[微信·工具] 没指定工具位置，附近找到 ${found.length} 份，${found.length ? "不替你挑，去控制台选一个" : "去控制台填一下"}`);
      return null;
    }
    cfg = saveWechatConfig({ toolPath: found[0] });
    console.log(`[微信·工具] 在附近找到工具，记下了：${found[0]}`);
  }
  return startWechatTool(cfg.toolPath, cfg.dashboardUrl);
}

export async function extractAndPoll(onHelp?: IngestDeps["onHelp"], now = Date.now(), onProgress?: (text: string) => void, full = false): Promise<IngestResult> {
  if (!wechatOn() || privacyOn()) return { bySession: {}, total: 0, primed: 0 };
  if (inflight) { onProgress?.("已经在读了，等这一份读完……"); return inflight; }
  inflight = (async () => {
    onProgress?.("确认微信工具在跑……");
    await ensureWechatTool().catch(() => null);
    decryptsAt.push(Date.now());
    await refreshBackup(undefined, onProgress);
    onProgress?.("备份完了，正在读新消息……");
    const got = await pollWechatOnce(onHelp, now, full);
    void syncAddressBook(now);
    try {
      if (!privacyOn() && observedReady()) {
        const cfg = wechatConfig();
        const help = onHelp ?? registeredOnHelp;
        const allTrackedGroups = new Set([...cfg.groups, ...Object.keys(cfg.groupsAuto ?? {})]);
        const n = pollGroupNotices(toolContactDb(cfg.toolPath), allTrackedGroups, {
          record: (r, point) => recordObserved({ channel: "chat", points: [point], sourceLabel: r.name, doing: `微信群聊·${r.name}`, fromMs: r.at, toMs: r.at, groupId: `wxnotice:${r.room}:${r.at}` }),
          onFresh: (r, point) => help?.({ groupId: `wxnotice:${r.room}:${r.at}`, from: `微信群「${r.name}」`, doing: `微信群聊·${r.name}`, points: [point], pointTimes: [r.at], todos: true, atMs: r.at }),
        }, now);
        if (n) console.log(`[微信·群公告] 记了 ${n} 条新公告`);
      }
    } catch (e) { console.warn("[微信·群公告] 没读成（不影响读消息）：", e instanceof Error ? e.message : e); }
    void import("./syncView").then((m) => m.scheduleWechatSyncView()).catch(() => {});
    return got;
  })().finally(() => { inflight = null; });
  return inflight;
}
let inflight: Promise<IngestResult> | null = null;
export function wechatReading(): boolean { return inflight !== null; }
const decryptsAt: number[] = [];
export function decryptsLastHour(now = Date.now()): number {
  while (decryptsAt.length && now - decryptsAt[0] > 3600_000) decryptsAt.shift();
  return decryptsAt.length;
}

const MENTION = /微信|聊天记录|群里|他发(的|来)|谁(找|发)我|私聊|朋友圈/;
const MENTION_MIN_GAP_MS = 3 * 60_000;
let lastMentionAt = 0;
let mentionRunning = false;
export function maybeExtractOnMention(text: string, onHelp?: IngestDeps["onHelp"], now = Date.now()): boolean {
  if (!wechatOn() || privacyOn() || mentionRunning) return false;
  if (!MENTION.test(text || "")) return false;
  if (now - lastMentionAt < MENTION_MIN_GAP_MS) return false;
  lastMentionAt = now;
  mentionRunning = true;
  void extractAndPoll(onHelp, now)
    .then((r) => { if (r.total) console.log(`[微信·提到了] 顺手增量提取，进了 ${r.total} 条`); })
    .catch(() => {  })
    .finally(() => { mentionRunning = false; });
  return true;
}

export type { WechatStatusView };

export async function wechatStatus(): Promise<WechatStatusView> {
  const cfg = wechatConfig();
  const base: WechatStatusView = {
    enabled: cfg.enabled, pullUrl: cfg.pullUrl, dashboardUrl: cfg.dashboardUrl, reachable: false,
    privacyBlocking: privacyOn(), groups: [], autoGroups: cfg.autoGroups, scanningGroups, activeDays: cfg.activeDays,
    lastPollAt: lastPoll?.at ?? null, lastPollTotal: lastPoll?.total ?? 0,
    lookbackDays: cfg.lookbackDays, lookupLines: cfg.lookupLines,
    backupDbDirs: cfg.backupDbDirs, backupOutputDir: cfg.backupOutputDir, imageCloud: cfg.imageCloud,
    tool: {
      path: cfg.toolPath, autoStart: cfg.toolAutoStart, running: false, ours: ourToolPid() !== null,
      launchable: !!resolveToolLaunch(cfg.toolPath), candidates: cfg.toolPath ? [] : detectToolDirs(),
      ffmpeg: toolFfmpegNow(cfg.toolPath),
    },
  };
  try {
    const client = httpDashClient(cfg.dashboardUrl, cfg.token);
    base.reachable = await client.health();
    base.tool.running = base.reachable;
    if (base.reachable) {
      const whitelist = new Set(cfg.groups), off = new Set(cfg.groupsOff);
      const sessions = await client.sessions();
      base.groups = sessions.filter((s) => s.isGroup)
        .sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))
        .map((s) => {
          const on = whitelist.has(s.id), auto = cfg.groupsAuto[s.id];
          return { id: s.id, name: s.name, on, ...(on && auto ? { auto } : {}), ...(off.has(s.id) ? { off: true } : {}) };
        });
    }
  } catch {  }
  return base;
}

export const ADDRESS_BOOK_EVERY_MS = 60 * 60_000;
let lastAddressBookAt = 0;

export async function syncAddressBook(now = Date.now(), force = false): Promise<{ people: number; tags: number } | null> {
  if (!wechatOn() || privacyOn()) return null;
  if (!force && now - lastAddressBookAt < ADDRESS_BOOK_EVERY_MS) return null;
  lastAddressBookAt = now;
  try {
    const cfg = wechatConfig();
    const list = await fetchAddressBook(cfg.dashboardUrl, cfg.token);
    const r = importAddressBook(list);
    console.log(`[人物库] 通讯录同步：${list.length} 个聊过的好友，进了 ${r.people} 个人，新标签 ${r.tags} 个`);
    mergeToolIdTwins();
    void syncCircles();
    return r;
  } catch (e) {
    console.warn("[人物库] 通讯录没拉成（下次再试）：", e instanceof Error ? e.message : e);
    lastAddressBookAt = 0;
    return null;
  }
}

let guessLocal: import("../judge/JudgeChat").JudgeChat | null = null;
async function guessJudge(mode: "local" | "cloud"): Promise<import("../judge/JudgeChat").JudgeChat> {
  if (mode === "cloud") return (await import("../llm")).makeSlotJudge("extract", "people_guess", "background_low");
  const { localJudgeConfig, makeLocalJudge } = await import("../judge/LocalJudge");
  guessLocal ??= makeLocalJudge({ ...localJudgeConfig(), timeoutMs: 60_000 });
  return guessLocal;
}

async function syncCircles(): Promise<void> {
  try {
    const cfg = wechatConfig();
    const { decryptedDir } = await import("./brief");
    const dir = decryptedDir(cfg.toolPath, cfg.backupOutputDir);
    if (!dir) return;
    const { refreshCircles } = await import("../peopleCircles");
    const n = refreshCircles(path.join(dir, "contact", "contact.db"));
    if (n === null) return;
    console.log(`[人物库] 共同群算好了：${n} 个人`);
    const { peopleGuessMode } = await import("../peopleGuess");
    const mode = peopleGuessMode();
    if (mode === "off") return;
    const { guessFromCircles } = await import("../peopleCirclesGuess");
    await guessFromCircles(await guessJudge(mode));
  } catch (e) { console.warn("[人物库] 共同群没算成（下次再来）：", e instanceof Error ? e.message : e); }
}
async function guessRolesForBatch(s: WxSession, msgs: readonly WxMessage[], client: PullClient, now: number): Promise<void> {
  try {
    const { peopleGuessMode, guessRolesFrom, guessDue, enoughToGuess, GUESS_WINDOW_DAYS } = await import("../peopleGuess");
    const mode = peopleGuessMode();
    if (mode === "off" || !guessDue(s.id, now)) return;
    if (!enoughToGuess(msgs)) msgs = (await client.messages(s.id, Math.floor(now / 1000) - GUESS_WINDOW_DAYS * 86400, 120)).messages;
    await guessRolesFrom(s, msgs, await guessJudge(mode), now);
  } catch (e) { console.warn("[人物库] 认角色出错（不影响读消息）：", e instanceof Error ? e.message : e); }
}
