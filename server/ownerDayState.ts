import fs from "node:fs";
import type { ActivityTimelineSegment, OwnerDayNote, OwnerDayStateView, OwnerMoodTone } from "../shared/protocol";
import { activityTimelineView } from "./devices/activityTimeline";
import { healthSummaryView, sleepSegmentsForDay } from "./devices/health";
import { getEnergy } from "./energy";
import type { JudgeChat } from "./judge/JudgeChat";
import { privateJudge } from "./llm";
import { privateViaCloudOn } from "./localModel";
import { listSegments, type Segment } from "./observed/segments";
import { dataPath } from "./paths";
import { isCollabMiniProgramText } from "./wechat/dashClient";
import { phoneStepsView } from "./phone/steps";
import { privacyOn } from "./privacy";
import { recentActivityContextLine, screenTimeContextLine } from "./screentime";
import { envState } from "./state/envState";
import { appAtDayKey, appDayKey, appHm, getAppTimeZone } from "./timezone";
import { openTodos } from "./todos";
import { stayMs, trailSince, type Stay } from "./whereTrail";

export interface StoredOwnerDayState {
  day: string;
  updatedAt: number;
  fingerprint: string;
  summary: string;
  moodRead: string;
  moodTone: OwnerMoodTone;
  personalThreads: string[];
  sceneGuard: string;
  ownerNotes: OwnerDayNote[];
  via: "local" | "cloud" | "fallback";
}

export interface DayDigestInput {
  day: string;
  yesterday: string;
  nowHm: string;
  timelineLines: string[];
  stayLines: string[];
  bodyLines: string[];
  yesterdayEveLines: string[];
  todayObservedLines: string[];
  pcLines?: string[];
  openTodoLines: string[];
  ownerNotes: OwnerDayNote[];
}

const VALID_TONES = new Set<OwnerMoodTone>(["bright", "steady", "tired", "frustrated", "stressed", "mixed", "unknown"]);
export const MOOD_TONE_LABEL: Record<OwnerMoodTone, string> = {
  bright: "轻松愉悦",
  steady: "平稳正常",
  tired: "偏疲惫",
  frustrated: "略烦闷",
  stressed: "偏紧绷",
  mixed: "有起有伏",
  unknown: "待观察",
};

const CHECK_GAP_MS = 5 * 60_000;
const REFRESH_GAP_MS = 45 * 60_000;
const MIN_STAY_MS = 10 * 60_000;
const MAX_OWNER_NOTES = 6;

const PROMO_OR_NOISE_RE = /福利|领券|点击首页|立即下单|服务提醒|验证码|取件码|公众号|广告/;
const TRIVIAL_REPLY_RE = /^(?:我（主人自己）：)?(?:好的|收到|嗯|哦|知道了|行|ok|可以|谢谢|哈哈|哈+|[。！!~～?？]+)$/i;

export function isPromoOrNoiseGist(gist: string): boolean {
  if (gist.includes("[小程序")) {
    return !isCollabMiniProgramText(gist);
  }
  return PROMO_OR_NOISE_RE.test(gist);
}

let stateFileOverride: string | null = null;
let cache: StoredOwnerDayState | null = null;
let loaded = false;
let inflight = false;
let lastCheckAt = 0;
const listeners: Array<() => void> = [];

const storePath = () => stateFileOverride ?? dataPath("owner-day-state.json");

export function ownerDayStateOn(): boolean {
  return process.env.PARTITA_OWNER_DAY_STATE !== "0";
}

export function onOwnerDayStateChanged(fn: () => void): () => void {
  listeners.push(fn);
  return () => {
    const i = listeners.indexOf(fn);
    if (i >= 0) listeners.splice(i, 1);
  };
}

function emitChanged(): void {
  for (const fn of listeners) {
    try { fn(); } catch {  }
  }
}

function loadStore(): StoredOwnerDayState | null {
  if (loaded) return cache;
  loaded = true;
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<StoredOwnerDayState>;
    if (raw && typeof raw.day === "string") {
      cache = {
        day: raw.day,
        updatedAt: Number(raw.updatedAt) || 0,
        fingerprint: String(raw.fingerprint ?? ""),
        summary: String(raw.summary ?? ""),
        moodRead: String(raw.moodRead ?? ""),
        moodTone: VALID_TONES.has(raw.moodTone as OwnerMoodTone) ? (raw.moodTone as OwnerMoodTone) : "unknown",
        personalThreads: Array.isArray(raw.personalThreads) ? raw.personalThreads.map(String).filter(Boolean).slice(0, 3) : [],
        sceneGuard: String(raw.sceneGuard ?? ""),
        ownerNotes: Array.isArray(raw.ownerNotes)
          ? raw.ownerNotes
            .filter((n): n is OwnerDayNote => !!n && typeof n.text === "string" && n.text.trim().length > 0)
            .map((n) => ({ at: Number(n.at) || 0, text: n.text.trim().slice(0, 120) }))
            .slice(-MAX_OWNER_NOTES)
          : [],
        via: raw.via === "local" || raw.via === "cloud" ? raw.via : "fallback",
      };
    }
  } catch {
    cache = null;
  }
  return cache;
}

function saveStore(next: StoredOwnerDayState): void {
  cache = next;
  loaded = true;
  try {
    fs.writeFileSync(storePath(), JSON.stringify(next, null, 2), "utf8");
  } catch {  }
}

export function _resetOwnerDayStateForTest(fileOverride: string | null = null): void {
  stateFileOverride = fileOverride;
  cache = null;
  loaded = false;
  inflight = false;
  lastCheckAt = 0;
}

function cleanText(s: string, maxLen: number): string {
  return s.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

export function selectInformativeSegments(segs: readonly Segment[], limit: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const channelName = (ch: Segment["channel"]): string => {
    switch (ch) {
      case "recording": return "随身听";
      case "phone": return "照片/手机";
      case "chat": return "微信";
      case "meeting": return "会议";
      case "media": return "视频";
      default: return "记录";
    }
  };
  for (const seg of segs) {
    const gist = cleanText(seg.gist || "", 110);
    if (!gist || gist.length < 4) continue;
    if (isPromoOrNoiseGist(gist) || TRIVIAL_REPLY_RE.test(gist)) continue;
    const dedupKey = `${seg.channel}:${gist.slice(0, 28)}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    const label = seg.label ? `·${cleanText(seg.label, 14)}` : "";
    out.push(`${appHm(seg.at)} [${channelName(seg.channel)}${label}] ${gist}`);
  }
  if (out.length <= limit) return out;
  const head = Math.max(3, Math.floor(limit * 0.35));
  const tail = limit - head;
  return [...out.slice(0, head), ...out.slice(-tail)];
}

export function formatStayLines(stays: readonly Stay[], now: number): string[] {
  const real: string[] = [];
  for (let i = 0; i < stays.length; i++) {
    const s = stays[i];
    const dur = stayMs(s, now);
    const isLatest = i === stays.length - 1;
    const label = cleanText(s.poi || s.place || "", 26);
    if (!label) continue;
    if (dur < MIN_STAY_MS && !isLatest) continue;
    const mins = Math.max(1, Math.round(dur / 60_000));
    const range = s.left ? `${appHm(s.from)}–${appHm(s.left)}` : `${appHm(s.from)}–现在`;
    real.push(`${range} ${label}（约${mins}分）`);
  }
  return real.slice(-6);
}

export function formatTimelineLines(segments: readonly ActivityTimelineSegment[]): string[] {
  const meaningful = segments.filter((s) => s.kind === "stay" || s.kind === "motion" || s.kind === "sleep" || s.kind === "hr_peak");
  return meaningful.slice(-10).map((s) => {
    const t0 = appHm(s.fromMs);
    const t1 = s.toMs - s.fromMs >= 2 * 60_000 ? `–${appHm(s.toMs)}` : "";
    const detail = s.detail ? `（${cleanText(s.detail, 36)}）` : "";
    return `${t0}${t1} ${cleanText(s.title, 24)}${detail}`;
  });
}

export function hasEnoughDaySignals(d: DayDigestInput): boolean {
  return d.ownerNotes.length > 0
    || d.timelineLines.length > 0
    || d.stayLines.length > 0
    || d.todayObservedLines.length > 0
    || d.bodyLines.length > 0
    || (d.pcLines?.length ?? 0) > 0;
}

export function digestFingerprint(d: DayDigestInput): string {
  const raw = [
    d.day,
    d.timelineLines.join("|"),
    d.stayLines.join("|"),
    d.bodyLines.join("|"),
    (d.pcLines ?? []).join("|"),
    d.yesterdayEveLines.slice(-4).join("|"),
    d.todayObservedLines.join("|"),
    d.openTodoLines.slice(0, 6).join("|"),
    d.ownerNotes.map((n) => `${n.at}:${n.text}`).join("|"),
  ].join("\n");
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${d.day}:${(h >>> 0).toString(36)}:${d.todayObservedLines.length}:${d.stayLines.length}:${d.ownerNotes.length}`;
}

export const OWNER_DAY_STATE_SYSTEM = `你是桌宠的「主人今日状态综合器」。
根据昨晚傍晚至今的多渠道真实线索（定位停留、步数睡眠、随身听/照片/微信摘要、待办、主人补充），帮桌宠形成一份克制、准确、不越界的「今日状态底色」。

严格规则：
1. 只依据材料里真出现过的线索；没证据绝不编造地点、人物、原因或心情。
2. 若有「主人亲口补充」，以主人补充为最高真源并自然融合进总结与个人小事。
3. 语气克制、平实，像贴心老友心里默默记下的备忘；心情判断要给依据（如昨晚吐槽/今天出门散心/拍照/步数变化/待办压力），不要下诊断，不要过度渲染。
4. sceneGuard 专门用来防止桌宠主动搭话时串台：
   · 如果主人今天确实出门骑车、多地奔波、步数明显上升且不在电脑前，不要默认他整天坐在电脑前；
   · 反之，如果【今日电脑使用与活动】显示主人今天/傍晚在电脑前持续写代码、打游戏、看文档或办公，且步数极低（如 <800 步）、定位只在同一个住处或同一条路名附近反复出现短时停留，那是**室内 GPS 信号漂移**，绝不要脑补成「出门办事/在外面等人」，也绝不要在 sceneGuard 里否定他用电脑的客观事实。
5. 只输出合法 JSON，不要代码块或额外说明：
{
  "summary": "1-3 句平实概括今天去了哪、做了什么、刚回到哪（100字以内）",
  "moodTone": "bright|steady|tired|frustrated|stressed|mixed|unknown 选一个",
  "moodRead": "1-2 句对今天状态与心情底色的克制判断，带具体依据（90字以内）",
  "personalThreads": ["正在推进或刚办完的个人生活小事，最多3条，没有就空数组"],
  "sceneGuard": "一句给主动开口/随身吐槽用的现实锚点（60字以内，说明今天实际动向与不宜乱猜的点）"
}`;

export function formatDayDigestPrompt(d: DayDigestInput): string {
  const blocks: string[] = [`日期：${d.day}（当前约 ${d.nowHm}）`];
  if (d.ownerNotes.length) {
    blocks.push(`【主人亲口补充（最高优先级）】\n${d.ownerNotes.map((n) => `- ${n.text}`).join("\n")}`);
  }
  if (d.bodyLines.length) {
    blocks.push(`【体征与活动量】\n${d.bodyLines.map((x) => `- ${x}`).join("\n")}`);
  }
  if (d.pcLines?.length) {
    blocks.push(`【今日电脑使用与活动（客观事实，优先于室内 GPS 漂移）】\n${d.pcLines.map((x) => `- ${x}`).join("\n")}`);
  }
  if (d.stayLines.length) {
    blocks.push(`【今日主要停留点】\n${d.stayLines.map((x) => `- ${x}`).join("\n")}`);
  }
  if (d.timelineLines.length) {
    blocks.push(`【今日设备活动时间线】\n${d.timelineLines.map((x) => `- ${x}`).join("\n")}`);
  }
  if (d.yesterdayEveLines.length) {
    blocks.push(`【昨晚前情（${d.yesterday} 傍晚后）】\n${d.yesterdayEveLines.map((x) => `- ${x}`).join("\n")}`);
  }
  if (d.todayObservedLines.length) {
    blocks.push(`【今日跨渠道见闻（随身听/照片/聊天）】\n${d.todayObservedLines.map((x) => `- ${x}`).join("\n")}`);
  }
  if (d.openTodoLines.length) {
    blocks.push(`【手头挂着的待办】\n${d.openTodoLines.map((x) => `- ${x}`).join("\n")}`);
  }
  return blocks.join("\n\n");
}

export interface ParsedDayState {
  summary: string;
  moodTone: OwnerMoodTone;
  moodRead: string;
  personalThreads: string[];
  sceneGuard: string;
}

export function parseOwnerDayStateJson(raw: string): ParsedDayState | null {
  if (!raw || !raw.trim()) return null;
  const s = raw.indexOf("{");
  const e = raw.lastIndexOf("}");
  if (s < 0 || e <= s) return null;
  try {
    const j = JSON.parse(raw.slice(s, e + 1)) as Record<string, unknown>;
    const summary = cleanText(String(j.summary ?? ""), 150);
    const moodRead = cleanText(String(j.moodRead ?? ""), 130);
    if (!summary && !moodRead) return null;
    const rawTone = String(j.moodTone ?? "unknown").trim().toLowerCase() as OwnerMoodTone;
    const moodTone: OwnerMoodTone = VALID_TONES.has(rawTone) ? rawTone : "unknown";
    const personalThreads = Array.isArray(j.personalThreads)
      ? j.personalThreads.map((x) => cleanText(String(x ?? ""), 40)).filter(Boolean).slice(0, 3)
      : [];
    const sceneGuard = cleanText(String(j.sceneGuard ?? ""), 100);
    return { summary, moodTone, moodRead, personalThreads, sceneGuard };
  } catch {
    return null;
  }
}

export function buildFallbackDayState(d: DayDigestInput): ParsedDayState {
  const parts: string[] = [];
  if (d.pcLines?.length) parts.push(d.pcLines[0]);
  if (d.stayLines.length) parts.push(`今日主要停留：${d.stayLines.slice(-3).join("；")}`);
  else if (d.timelineLines.length) parts.push(`今日设备记录：${d.timelineLines.slice(-3).join("；")}`);
  if (d.bodyLines.length) parts.push(d.bodyLines[0]);
  if (d.ownerNotes.length) parts.push(`主人补充：${d.ownerNotes.map((n) => n.text).join("；")}`);

  const summary = cleanText(parts.join("。"), 150) || "今天目前只收到零星信号，整体脉络还不完整。";
  const distinctStayPlaces = new Set(
    d.stayLines
      .map((l) => l.replace(/^\d{1,2}:\d{2}(?:–(?:\d{1,2}:\d{2}|现在))?\s*/, "").replace(/（约\d+分）$/, "").trim())
      .filter(Boolean),
  );
  const hasRealMove = d.timelineLines.some((l) => /骑|步行|外出|通勤|运动/.test(l));
  const indoorDrift = (d.pcLines?.length ?? 0) > 0 && distinctStayPlaces.size <= 1 && !hasRealMove;
  const hasOuting = !indoorDrift && (distinctStayPlaces.size >= 2 || hasRealMove || (d.stayLines.length >= 2 && (d.pcLines?.length ?? 0) === 0));
  const sceneGuard = hasOuting
    ? `今天有出门活动记录（${d.stayLines.slice(-2).join(" / ") || d.timelineLines.slice(-2).join(" / ")}），别默认一整天都在电脑前。`
    : (d.ownerNotes.length
      ? `主人今天提到：${d.ownerNotes[d.ownerNotes.length - 1].text}`
      : (d.pcLines?.length ? `今日有持续电脑活动（${cleanText(d.pcLines[0], 45)}），住处附近零碎定位属室内信号漂移。` : ""));

  return {
    summary,
    moodTone: "unknown",
    moodRead: "当前由基础轨迹与体征生成简报，未做情绪推测。",
    personalThreads: d.ownerNotes.map((n) => cleanText(n.text, 36)).slice(-2),
    sceneGuard: cleanText(sceneGuard, 100),
  };
}

export function collectLiveDayDigest(now = Date.now()): DayDigestInput | null {
  if (privacyOn()) return null;
  const tz = getAppTimeZone();
  const day = appDayKey(now);
  const yesterday = appDayKey(now - 86_400_000);
  const todayStart = appAtDayKey(day, "00:00");
  const yesterdayEveStart = appAtDayKey(yesterday, "18:00");

  let timelineLines: string[] = [];
  try {
    const view = activityTimelineView(day, now);
    timelineLines = formatTimelineLines(view.segments);
  } catch {  }

  let stayLines: string[] = [];
  try {
    stayLines = formatStayLines(trailSince(todayStart), now);
  } catch {  }

  const bodyLines: string[] = [];
  try {
    const sv = phoneStepsView(now);
    const ySteps = sv.week.find((w) => w.day === yesterday)?.steps ?? 0;
    if (sv.today >= 200) {
      const cmp = ySteps >= 200 ? `（昨日约 ${ySteps} 步）` : "";
      bodyLines.push(`今日步数约 ${sv.today} 步${cmp}${sv.motion ? `，最近动作：${sv.motion}` : ""}`);
    }
  } catch {  }
  try {
    const sleeps = sleepSegmentsForDay(day, tz);
    const prevSleeps = sleeps.length ? sleeps : sleepSegmentsForDay(yesterday, tz);
    if (prevSleeps.length) {
      const totalMin = prevSleeps.reduce((sum, s) => sum + Math.max(0, Math.round((s.endMs - s.startMs) / 60_000)), 0);
      if (totalMin >= 60) {
        const last = prevSleeps[prevSleeps.length - 1];
        const tag = sleeps.length ? "最近一段睡眠" : "前一日睡眠";
        bodyLines.push(`${tag} ${appHm(last.startMs)}–${appHm(last.endMs)}（约 ${(totalMin / 60).toFixed(1)} 小时）`);
      }
    }
    const hv = healthSummaryView(now);
    if (hv.configured && hv.at > 0 && now - hv.at < 3 * 3_600_000) {
      const bits: string[] = [];
      if (hv.stressLevel) bits.push(`压力${hv.stressLevel}`);
      if (hv.onWrist === true && hv.activityState) bits.push(`佩戴中·${hv.activityState}`);
      if (bits.length) bodyLines.push(`手表近况：${bits.join("、")}`);
    }
  } catch {  }
  try {
    const en = getEnergy(now);
    if (en <= 0.45) bodyLines.push("系统估算精力偏低、略感疲惫");
  } catch {  }

  const pcLines: string[] = [];
  try {
    const stLine = cleanText(screenTimeContextLine(), 140);
    if (stLine) pcLines.push(stLine);
    const recentAct = cleanText(recentActivityContextLine(now), 120);
    if (recentAct && !pcLines.some((l) => l.includes(recentAct.slice(0, 18)))) pcLines.push(recentAct);
    if (envState.envUpdatedAt > 0 && now - envState.envUpdatedAt <= 15 * 60_000 && envState.envIdleSec <= 300 && envState.envCategory) {
      pcLines.push(`此刻/刚刚在电脑前：${envState.envCategory}`);
    }
  } catch {  }

  let yesterdayEveLines: string[] = [];
  let todayObservedLines: string[] = [];
  try {
    const segs = listSegments(yesterdayEveStart, now);
    const ySegs = segs.filter((s) => s.at < todayStart);
    const tSegs = segs.filter((s) => s.at >= todayStart);
    yesterdayEveLines = selectInformativeSegments(ySegs, 10);
    todayObservedLines = selectInformativeSegments(tSegs, 22);
  } catch {  }

  let openTodoLines: string[] = [];
  try {
    openTodoLines = openTodos(12).slice(0, 8).map((t) => {
      const due = t.dueAt ? `（截止 ${t.dueAt.slice(5, 16).replace("T", " ")}）` : "";
      return `${cleanText(t.what, 42)}${due}`;
    });
  } catch {  }

  const existing = loadStore();
  const ownerNotes = existing && existing.day === day ? existing.ownerNotes : [];

  return {
    day,
    yesterday,
    nowHm: appHm(now),
    timelineLines,
    stayLines,
    bodyLines,
    ...(pcLines.length ? { pcLines } : {}),
    yesterdayEveLines,
    todayObservedLines,
    openTodoLines,
    ownerNotes,
  };
}

export async function refreshOwnerDayState(
  now = Date.now(),
  opts: { force?: boolean; judge?: JudgeChat; digest?: DayDigestInput } = {},
): Promise<StoredOwnerDayState | null> {
  if (!ownerDayStateOn() || privacyOn()) return null;
  if (inflight && !opts.digest) return loadStore();

  const digest = opts.digest ?? collectLiveDayDigest(now);
  if (!digest || !hasEnoughDaySignals(digest)) return null;

  const fp = digestFingerprint(digest);
  const prev = loadStore();
  const sameDay = prev?.day === digest.day;
  const elapsed = sameDay ? now - prev.updatedAt : Infinity;

  if (!opts.force && sameDay) {
    if (prev.fingerprint === fp) return prev;
    if (elapsed < REFRESH_GAP_MS) return prev;
  }

  inflight = true;
  if (!opts.digest) emitChanged();
  try {
    const judge = opts.judge ?? privateJudge;
    let parsed: ParsedDayState | null = null;
    let via: "local" | "cloud" | "fallback" = "fallback";
    try {
      const raw = await judge({
        system: OWNER_DAY_STATE_SYSTEM,
        user: formatDayDigestPrompt(digest),
        maxTokens: 420,
        temperature: 0.25,
        json: true,
      });
      parsed = parseOwnerDayStateJson(raw);
      if (parsed) via = opts.judge ? "local" : (privateViaCloudOn() ? "cloud" : "local");
    } catch (e) {
      console.warn("[今日状态] 综合推理失败，退回规则简报：", e instanceof Error ? e.message : e);
    }

    const body = parsed ?? buildFallbackDayState(digest);
    const next: StoredOwnerDayState = {
      day: digest.day,
      updatedAt: now,
      fingerprint: fp,
      summary: body.summary,
      moodRead: body.moodRead,
      moodTone: body.moodTone,
      personalThreads: body.personalThreads,
      sceneGuard: body.sceneGuard,
      ownerNotes: digest.ownerNotes,
      via,
    };
    saveStore(next);
    console.log(`[今日状态] 已更新（${next.via}｜${MOOD_TONE_LABEL[next.moodTone]}）：${next.summary.slice(0, 60)}`);
    return next;
  } finally {
    inflight = false;
    if (!opts.digest) emitChanged();
  }
}

export function maybeRefreshOwnerDayState(now = Date.now()): void {
  if (!ownerDayStateOn() || privacyOn() || inflight) return;
  if (now - lastCheckAt < CHECK_GAP_MS) return;
  lastCheckAt = now;
  void refreshOwnerDayState(now).catch(() => {  });
}

export function ownerDayStateView(now = Date.now()): OwnerDayStateView {
  const day = appDayKey(now);
  if (privacyOn()) {
    return {
      day, updatedAt: 0, summary: "", moodRead: "", moodTone: "unknown",
      personalThreads: [], sceneGuard: "", ownerNotes: [], via: "fallback",
      privacyOn: true, refreshing: false,
    };
  }
  const cur = loadStore();
  if (!cur || cur.day !== day) {
    return {
      day, updatedAt: 0, summary: "", moodRead: "", moodTone: "unknown",
      personalThreads: [], sceneGuard: "", ownerNotes: [], via: "fallback",
      privacyOn: false, refreshing: inflight,
    };
  }
  return { ...cur, privacyOn: false, refreshing: inflight };
}

export function addOwnerDayNote(text: string, now = Date.now()): OwnerDayStateView {
  const cleaned = cleanText(text, 120);
  if (!cleaned || privacyOn()) return ownerDayStateView(now);
  const day = appDayKey(now);
  const cur = loadStore();
  const base: StoredOwnerDayState = cur && cur.day === day
    ? { ...cur, ownerNotes: [...cur.ownerNotes] }
    : {
      day, updatedAt: 0, fingerprint: "", summary: "", moodRead: "",
      moodTone: "unknown", personalThreads: [], sceneGuard: "",
      ownerNotes: [], via: "fallback",
    };
  if (!base.ownerNotes.some((n) => n.text === cleaned)) {
    base.ownerNotes = [...base.ownerNotes, { at: now, text: cleaned }].slice(-MAX_OWNER_NOTES);
  }
  saveStore(base);
  emitChanged();
  return ownerDayStateView(now);
}

export function clearOwnerDayNotes(now = Date.now()): OwnerDayStateView {
  const day = appDayKey(now);
  const cur = loadStore();
  if (cur && cur.day === day && cur.ownerNotes.length) {
    saveStore({ ...cur, ownerNotes: [] });
    emitChanged();
  }
  return ownerDayStateView(now);
}

const DAY_STATE_ASK_RE = /今天|今日|状态|心情|烦|郁闷|闷|累|疲惫|压力|低落|开心|放松|逛|出门|刚回来|干了啥|做了什么|怎么样|配镜|眼镜|验光|忙|最近/;

export function ownerDayContextMatch(userText: string): number {
  return DAY_STATE_ASK_RE.test(userText) ? 1 : 0.55;
}

export function formatOwnerDayChatContext(st: Pick<StoredOwnerDayState, "summary" | "moodRead" | "moodTone" | "personalThreads" | "ownerNotes">): string {
  if (!st.summary && !st.moodRead && !st.ownerNotes.length) return "";
  const lines: string[] = [];
  if (st.summary) lines.push(`今日脉络：${st.summary}`);
  if (st.moodRead && st.moodTone !== "unknown") {
    lines.push(`状态与心情底色（${MOOD_TONE_LABEL[st.moodTone]}）：${st.moodRead}`);
  } else if (st.moodRead) {
    lines.push(`状态参考：${st.moodRead}`);
  }
  if (st.personalThreads.length) lines.push(`今日/近期个人小事：${st.personalThreads.join("；")}`);
  if (st.ownerNotes.length) lines.push(`主人亲口补充：${st.ownerNotes.map((n) => n.text).join("；")}`);
  return `主人今天的综合状态（由今日轨迹、步数、随身记录与聊天综合推断，可能有偏差，只作心里有数的背景）：${lines.join("｜")}。`
    + "【克制原则】绝不主动背流水账或显得在监视，也别把推断说成板上钉钉的事实；主人聊到今天过得怎么样、心情或刚办的事时自然接得住；若底色偏烦闷/疲惫/紧绷，语气放柔和些、少抖机灵。";
}

export function formatOwnerDayProactiveGuard(st: Pick<StoredOwnerDayState, "summary" | "moodRead" | "moodTone" | "sceneGuard">): string {
  if (!st.sceneGuard && !st.summary) return "";
  const toneHint = st.moodTone === "frustrated" || st.moodTone === "tired" || st.moodTone === "stressed"
    ? `；他今天底色偏「${MOOD_TONE_LABEL[st.moodTone]}」（${st.moodRead || "略消耗"}），开口温和轻一点，别硬开玩笑或催事`
    : "";
  const anchor = st.sceneGuard || st.summary;
  return `【真实信号·主人今日动向与状态】${anchor}${toneHint}。只作心里有数的护栏：绝别说出和今日真实动向矛盾的话（如出门在外却说他打了一下午游戏），也别主动背他的行程。`;
}

export function formatOwnerDayBanterCue(st: Pick<StoredOwnerDayState, "moodTone" | "moodRead" | "sceneGuard">): string {
  if (!st.sceneGuard && (!st.moodRead || st.moodTone === "unknown")) return "";
  const bits: string[] = [];
  if (st.moodTone !== "unknown") bits.push(`底色：${MOOD_TONE_LABEL[st.moodTone]}`);
  if (st.moodRead) bits.push(st.moodRead.slice(0, 55));
  if (st.sceneGuard) bits.push(st.sceneGuard.slice(0, 55));
  return bits.join("｜");
}

function freshTodayState(now: number): StoredOwnerDayState | null {
  if (!ownerDayStateOn() || privacyOn()) return null;
  const cur = loadStore();
  if (!cur || cur.day !== appDayKey(now)) return null;
  if (!cur.summary && !cur.moodRead && !cur.ownerNotes.length) return null;
  return cur;
}

export function ownerDayChatContext(now = Date.now()): string {
  const cur = freshTodayState(now);
  return cur ? formatOwnerDayChatContext(cur) : "";
}

export function ownerDayProactiveGuard(now = Date.now()): string {
  const cur = freshTodayState(now);
  return cur ? formatOwnerDayProactiveGuard(cur) : "";
}

export function ownerDayBanterCue(now = Date.now()): string {
  const cur = freshTodayState(now);
  return cur ? formatOwnerDayBanterCue(cur) : "";
}
