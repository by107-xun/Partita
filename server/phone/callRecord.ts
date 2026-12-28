import fs from "node:fs";
import path from "node:path";
import { heardAliases, polishAmbientText } from "../asr";
import { noteHeardLines } from "../attention/scene";
import { reportEvidence } from "../attention/situation";
import { noteMentions } from "../mentions";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { addPhoneRecording, readTranscript } from "../recordings";
import type { Piece } from "../screenrec/logic";
import { getAppTimeZone } from "../timezone";
import type { PhoneItem } from "./inbox";
import { usefulHeardLines } from "./mic";
import { labelPieces, voiceNamesSafeAsync } from "./voiceNames";

export type CallRecordChannel = "phone_call" | "wechat_call" | "qq_call" | "app_call";

export interface CallRecordingMeta {
  channel: CallRecordChannel;
  channelLabel: string;
  contact?: string;
  sourceLabel: string;
  recordedAt: number;
}

interface StoredCallRecord extends CallRecordingMeta {
  id: string;
  createdAt: number;
  endAt?: number;
  done?: boolean;
}

interface CallRecordStoreFile {
  version: 1;
  records: Record<string, StoredCallRecord>;
}

const CHANNEL_LABELS: Record<CallRecordChannel, string> = {
  phone_call: "电话录音",
  wechat_call: "微信语音",
  qq_call: "QQ语音",
  app_call: "应用通话",
};

const CALL_AUDIO_EXT_RE = /\.(m4a|mp3|aac|wav|amr|awb|ogg|opus|3gp|3gpp|flac|mp4)$/i;
const STORE_KEEP_MS = 7 * 24 * 3600_000;
const STORE_MAX_ITEMS = 200;

let storeFileOverride: string | null = null;
let storeCache: CallRecordStoreFile | null = null;

function storeFilePath(): string {
  return storeFileOverride ?? dataPath("phone-call-records.json");
}

function loadStore(): CallRecordStoreFile {
  if (storeCache) return storeCache;
  try {
    const p = storeFilePath();
    if (fs.existsSync(p)) {
      const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<CallRecordStoreFile>;
      if (raw && typeof raw.records === "object" && raw.records) {
        storeCache = { version: 1, records: raw.records };
        return storeCache;
      }
    }
  } catch {  }
  storeCache = { version: 1, records: {} };
  return storeCache;
}

function saveStore(now = Date.now()): void {
  const s = loadStore();
  const entries = Object.entries(s.records)
    .filter(([, r]) => now - r.createdAt <= STORE_KEEP_MS)
    .sort((a, b) => b[1].createdAt - a[1].createdAt)
    .slice(0, STORE_MAX_ITEMS);
  s.records = Object.fromEntries(entries);
  try {
    const p = storeFilePath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), "utf8");
    fs.renameSync(tmp, p);
  } catch {  }
}

const GENERIC_CONTACT_RE = /^(?:通话录音|应用通话|电话录音|录音|语音通话|视频通话|来电|去电|未知|未知号码|陌生号码|私人号码|匿名|微信|微信语音|微信通话|qq|qq语音|qq通话|wechat|weixin|tim|call|record|recording|callrecord|call_rec|appcall|audio|voice|sound|rec)$/i;

export function cleanCallContactName(raw: string): string | undefined {
  let s = String(raw ?? "").trim();
  if (!s) return undefined;
  s = s.replace(/[（(]\s*\+?\d[\d\s\-]{4,}\s*[）)]/g, " ");
  s = s
    .replace(/\b20\d{2}[-_.]?\d{2}[-_.]?\d{2}(?:[-_.\sT]?\d{2}[-_.]?\d{2}(?:[-_.]?\d{2})?)?\b/g, " ")
    .replace(/\b\d{6}[-_]\d{6}\b/g, " ")
    .replace(/(?:^|[\s_\-@/])\+?(?:86)?1[3-9]\d{9}(?=$|[\s_\-@])/g, " ")
    .replace(/(?:^|[\s_\-@/])\d{7,15}(?=$|[\s_\-@])/g, " ");
  s = s
    .replace(/^(?:通话录音|应用通话|电话录音|微信通话|微信语音|QQ通话|QQ语音|微信|WeChat|QQ|Call\s*Recording|CallRecord|Record|Rec)[\s@_\-·:：]+/i, "")
    .replace(/[\s@_\-·:：]+(?:通话录音|应用通话|电话录音|微信通话|微信语音|QQ通话|QQ语音|微信|WeChat|QQ|CallRecord|Record|Rec)$/i, "")
    .replace(/^[\s_\-@()（）·:：]+|[\s_\-@()（）·:：]+$/g, "")
    .trim();
  if (!s || s.length > 20) return undefined;
  if (/^[\d\s+\-_().]+$/.test(s)) return undefined;
  if (GENERIC_CONTACT_RE.test(s)) return undefined;
  return s;
}

export function parseCallRecordingMeta(fileName: string, recordedAt = Date.now()): CallRecordingMeta {
  const base = path.basename(String(fileName ?? "").replace(/\\/g, "/"));
  const noExt = base.replace(CALL_AUDIO_EXT_RE, "");

  let channel: CallRecordChannel = "phone_call";
  let contact: string | undefined;

  const structured = /^callrec__(phone|wechat|qq|app)__([^_]*)__(.*)$/i.exec(noExt);
  if (structured) {
    const ch = structured[1].toLowerCase();
    channel = ch === "wechat" ? "wechat_call" : ch === "qq" ? "qq_call" : ch === "app" ? "app_call" : "phone_call";
    const hinted = decodeHintSegment(structured[2]);
    const fromHint = hinted && hinted.toLowerCase() !== "unknown" ? cleanCallContactName(hinted) : undefined;
    const fromOrig = cleanCallContactName(structured[3]);
    contact = fromHint || fromOrig;
  } else {
    const low = noExt.toLowerCase();
    if (/微信|wechat|weixin|micromsg/i.test(noExt)) channel = "wechat_call";
    else if (/(?:^|[\s_\-@/])qq(?:$|[\s_\-@/]|语音|通话)|mobileqq|\btim\b/i.test(low)) channel = "qq_call";
    else if (/appcall|应用通话|飞书|钉钉|feishu|dingtalk|telegram/i.test(noExt)) channel = "app_call";
    else channel = "phone_call";
    contact = cleanCallContactName(noExt);
  }

  const channelLabel = CHANNEL_LABELS[channel];
  const sourceLabel = contact ? `${channelLabel}·${contact}` : channelLabel;
  return { channel, channelLabel, ...(contact ? { contact } : {}), sourceLabel, recordedAt };
}

function decodeHintSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function isCallRecordItem(it: Pick<PhoneItem, "origin" | "name">): boolean {
  return it.origin === "call_record" || /^callrec__/i.test(String(it.name ?? ""));
}

export function isCallRecordingId(recId: string): boolean {
  return Boolean(loadStore().records[recId]);
}

const hhmmss = (ms: number): string =>
  new Date(ms).toLocaleTimeString("zh-CN", { timeZone: getAppTimeZone(), hour12: false }).replace(/:/g, "");

export function handlePhoneCallRecording(it: PhoneItem, now = Date.now()): string | null {
  if (privacyOn()) return null;
  const meta = parseCallRecordingMeta(it.name, it.at);
  const ext = CALL_AUDIO_EXT_RE.exec(it.name)?.[0]?.toLowerCase() ?? ".m4a";
  const recName = `${meta.channelLabel}-${hhmmss(it.at)}${ext}`;
  const id = addPhoneRecording(it.file, recName, new Date(it.at).toISOString(), "phone");
  const s = loadStore();
  s.records[id] = {
    ...meta,
    id,
    createdAt: now,
    ...(it.endAt ? { endAt: it.endAt } : {}),
  };
  saveStore(now);
  const sec = it.endAt && it.endAt > it.at ? Math.round((it.endAt - it.at) / 1000) : 0;
  console.log(`[通话录音] 收到一条${meta.channelLabel}${sec ? `（约 ${sec} 秒）` : ""}，已排入本机离线转写`);
  return id;
}

export function attributeCallLines(
  pieces: readonly Piece[],
  contact?: string,
): Piece[] {
  const cleanContact = contact?.trim();
  if (!cleanContact) return [...pieces];
  return pieces.map((p) => {
    if (p.self || p.who) return p;
    return { ...p, who: cleanContact };
  });
}

export interface CallRecordingPipelineDeps {
  readTranscript?: typeof readTranscript;
  voiceNames?: typeof voiceNamesSafeAsync;
  extractWindow?: (pieces: Piece[], label: string) => Promise<{ doing: string; points: unknown[]; blocked?: boolean } | null>;
  considerWindow?: (pieces: Piece[], label: string) => Promise<void>;
  closeFromRecording?: (from: number, lines: readonly string[], doing: string) => Promise<void>;
  noteMentions?: (text: string, label: string, at: number) => void;
  noteHeardLines?: typeof noteHeardLines;
  reportEvidence?: typeof reportEvidence;
  now?: number;
}

export async function onCallRecordingTranscribed(
  id: string,
  origin?: "phone",
  deps: CallRecordingPipelineDeps = {},
): Promise<boolean> {
  if (origin !== "phone" || privacyOn()) return false;
  const store = loadStore();
  const rec = store.records[id];
  if (!rec || rec.done) return false;

  const tr = (deps.readTranscript ?? readTranscript)(id);
  if ("error" in tr) return false;
  const now = deps.now ?? Date.now();
  const rawLines = usefulHeardLines(tr.lines);
  if (!rawLines.length) {
    rec.done = true;
    saveStore(now);
    return false;
  }

  const aliases = heardAliases();
  const basePieces: Piece[] = rawLines
    .map((l) => {
      const atMs = Date.parse(l.at);
      const text = polishAmbientText(l.text, aliases);
      return {
        atMs: Number.isFinite(atMs) ? atMs : rec.recordedAt,
        text,
        event: "",
        device: "phone" as const,
        ...(l.isOwner ? { self: true } : {}),
      };
    })
    .filter((p) => p.text.length > 0)
    .sort((a, b) => a.atMs - b.atMs);

  if (!basePieces.length) {
    rec.done = true;
    saveStore(now);
    return false;
  }

  const names = await (deps.voiceNames ?? voiceNamesSafeAsync)(now).catch(() => new Map());
  const voiceLabeled = labelPieces(basePieces, names);
  const pieces = attributeCallLines(voiceLabeled, rec.contact);

  const fromMs = pieces[0].atMs;
  const endMs = pieces[pieces.length - 1].atMs;
  const label = rec.sourceLabel;
  const workText = pieces.map((p) => p.text).join("\n");

  try {
    (deps.reportEvidence ?? reportEvidence)(
      {
        source: rec.channelLabel,
        device: "手机",
        claim: `刚结束一段${rec.channelLabel}（转写 ${pieces.length} 句）`,
        at: endMs,
        note: "来自手机系统通话录音，双向人声清晰",
      },
      15 * 60_000,
    );
  } catch {  }

  try { (deps.noteHeardLines ?? noteHeardLines)(rec.channelLabel, pieces, endMs); } catch {  }
  try { (deps.noteMentions ?? noteMentions)(workText, label, endMs); } catch {  }

  let doing = rec.channelLabel;
  try {
    const extractFn = deps.extractWindow ?? (async (w, l) => {
      const { extractPhoneMicWindow } = await import("../screenrec/extract");
      return extractPhoneMicWindow(w, l);
    });
    const r = await extractFn(pieces, label);
    if (r?.doing) doing = r.doing;
    if (r && !r.blocked) {
      const closeFn = deps.closeFromRecording ?? (async (f, lns, d) => {
        const { closeFromRecording } = await import("../goals/recordingCompletion");
        await closeFromRecording(f, lns, d);
      });
      const formatted = pieces.map((p) => (p.self ? `主人：${p.text}` : `${p.who || "对方"}：${p.text}`));
      await closeFn(fromMs, formatted, doing).catch(() => {});
    }
  } catch (e) {
    console.warn("[通话录音] 整理见闻出错（不影响待办抽取）：", e instanceof Error ? e.message : e);
  }

  try {
    const considerFn = deps.considerWindow ?? (async (w, l) => {
      const { considerPhoneWindow } = await import("../screenrec/extract");
      await considerPhoneWindow(w, l);
    });
    await considerFn(pieces, label);
  } catch (e) {
    console.warn("[通话录音] 抽取待办出错：", e instanceof Error ? e.message : e);
  }

  rec.done = true;
  saveStore(now);
  console.log(`[通话录音] 已完成整理（${rec.channelLabel}，${pieces.length} 句）`);
  return true;
}

export function _setCallRecordStoreForTest(file: string | null): void {
  storeFileOverride = file;
  storeCache = null;
}

export function _registerCallRecordForTest(id: string, meta: CallRecordingMeta, now = Date.now()): void {
  const s = loadStore();
  s.records[id] = { ...meta, id, createdAt: now };
  saveStore(now);
}
