import { gameCallSpeech } from "../screenrec/callPurpose";
import fs from "node:fs";
import { allowsCloudCall } from "../budgetGuard";
import { localJudgeOn, privateViaCloudOn } from "../localModel";
import { usageMonthCostCny, usageTodayCostCny } from "../memory";
import { SCENE_LOOKBACK_MS, noteHeardLines } from "../attention/scene";
import { externalEvidence, reportEvidence } from "../attention/situation";
import { deleteObservedGroup, listObserved, observedReady } from "../observed/store";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { addPhoneRecording, deleteRecording, dropRecordingAudio, isPhoneRecording, onRecordingDone, phoneRecordingById, phoneRecordingsIn, phoneRecordingsOlderThan, prunePhoneDiagnosticWavsAsync, readTranscript } from "../recordings";
import { withBrainPhase, yieldEventLoop } from "../eventLoopWatchdog";
import type { PhoneHeardClip, PhoneHeardNote } from "../../shared/protocol";
import { closedWindows, windowScene, EXTRACT, type Piece } from "../screenrec/logic";
import type { PhoneItem } from "./inbox";
import {
  MIC_SOURCE_LABELS, ambientSourceLabel, dedupeMultiMic, dropPetTalkEcho, heardThroughMulti,
  type AmbientDevice, type PetDialogueLine,
} from "./multiMic";
import { phoneById } from "./pairing";
import { labelPieces, namesSummary, voiceNamesSafe, voiceNamesSafeAsync } from "./voiceNames";
import { noteMentions } from "../mentions";
import { heardAliases, polishAmbientText } from "../asr";
import { feedBanterLine } from "../companion/banter";
import { BANTER_STALE_MS } from "../companion/banterTiming";
import { isProfanityOrVenting, observeCircleSpeech } from "../meme";
import { readNowSnapshot } from "../perception/nowSnapshot";
import { appAddDays, getAppTimeZone } from "../timezone";
import { gameOverlapRatio, wasInGameAt } from "../envAwareness";
import { isJunkText } from "../heardText";
import { handlePhoneCallRecording, isCallRecordingId, isCallRecordItem, onCallRecordingTranscribed } from "./callRecord";

export { ambientSourceLabel, dedupeMultiMic, dropPetTalkEcho, heardThroughMulti, MIC_SOURCE_LABELS, type AmbientDevice, type PetDialogueLine };

export const AUDIO_KEEP_MS = (Number(process.env.PARTITA_PHONE_AUDIO_DAYS) || 3) * 24 * 3600_000;
const PIECES_KEEP_MS = 6 * 3600_000;
export const PHONE_LAG_MS = 3 * 60_000;
const LAST_CLIP = /-end\.\w+$/;

const PC_MIC_MIN_CHARS = 4;
const PET_LINES_MAX = 200;
const SPEECH_OVERRIDES_QUIET_MS = 2 * 60_000;

type MicDeviceKind = "phone" | "watch";

const gameQuietOn = (): boolean => process.env.PARTITA_GAME_QUIET_WALKMAN !== "0";
const SERIOUS_SCENES = new Set(["上课", "开会", "考试"]);
export const GAME_WINDOW_RATIO = 0.7;
export const REAL_LIFE_ESCAPE = /开会|上课|考试|提交|截止|明天|后天|下周|周[一二三四五六日天]|记得|帮我|发邮件|邮件|发给|约了|买票|订票|交材料|作业|报告|ddl|deadline/i;

const GAME_TALK = /报点|对局|开黑|排位|残血|满血|没血|血量|架枪|补枪|拉枪|下包|拆包|[ABCabc]点|进点|回防|点位|打野|上路|中路|下路|推塔|团战|大招|技能|装备|段位|上分|掉分|这把|这局|上一把|下一把|再来一把|投了吧|对面|敌人|爆头|闪光|烟雾|买枪|一枪|开枪|狙|子弹|换弹|经济局|回合|复活|击杀|人头|五杀|超神|开团|残了|奶妈|奶一口|开飞机|屁股|扣(?:他)?身体|打身体/i;
export const GAME_LIFE_MIN_CHARS = 8;
const LIFE_HINT = /我妈|我爸|老妈|老爸|爸妈|家里人|爷爷|奶奶|姥姥|姥爷|外公|外婆|老婆|老公|女朋友|男朋友|对象|室友|同学|老师|导师|老板|领导|同事|学校|宿舍|食堂|上课|考试|作业|论文|答辩|毕业|实习|工作|上班|加班|公司|面试|简历|工资|房租|租房|搬家|回老家|医院|生病|感冒|发烧|看病|吃药|体检|身体|吃饭|外卖|快递|块钱|多少钱|借钱|还钱|车票|机票|高铁|火车|出差|旅游|驾照|生日|手术|住院|天气|周末|放假|寒假|暑假|过年|国庆/;

export function gameLifeLines<T extends { atMs: number; text: string }>(pieces: readonly T[], inGameAt: (atMs: number) => boolean): T[] {
  return pieces.filter((p) => {
    if (!inGameAt(p.atMs)) return true;
    const t = p.text.trim();
    const clean = t.replace(SWEAR_WORDS, "");
    if (clean.replace(/[^\p{L}\p{N}]/gu, "").length < 6) return false;
    if (REAL_LIFE_ESCAPE.test(t)) return true;
    if (GAME_TALK.test(clean) || isProfanityOrVenting(clean)) return false;
    return LIFE_HINT.test(clean);
  });
}
const SWEAR_WORDS = /卧槽|我操|我草|握草|沃日|我日|我靠|他妈的?|你妈的?|妈的|尼玛|草泥马|操你妈?|tmd|特么|nmsl|cnm|傻逼|煞笔/gi;

export function gameMutesLine(inGameAtThatTime: boolean, scene: string | null | undefined, on = true): boolean {
  return on && inGameAtThatTime && !(scene && SERIOUS_SCENES.has(scene));
}

export function gameWindowPlan(ratio: number, scene: string | null | undefined, text: string, on = true): { quiet: boolean; offer: boolean } {
  const quiet = on && ratio >= GAME_WINDOW_RATIO && !(scene && SERIOUS_SCENES.has(scene));
  return { quiet, offer: !quiet || REAL_LIFE_ESCAPE.test(text) };
}

interface MicState {
  doneUntilMs: number; pieces: Piece[];
  ends?: Record<string, number>;
  kinds?: Record<string, MicDeviceKind>;
  lastKind?: MicDeviceKind;
  stops?: string[];
  petLines?: PetDialogueLine[];
}

let fileOverride: string | null = null;
export function _setMicFile(p: string | null): void { fileOverride = p; }
const file = (): string => fileOverride ?? dataPath("phone-mic.json");

function load(): MicState {
  try {
    const j = JSON.parse(fs.readFileSync(file(), "utf8")) as Partial<MicState>;
    const lastKind: MicDeviceKind | undefined = j.lastKind === "watch" || j.lastKind === "phone" ? j.lastKind : undefined;
    return {
      doneUntilMs: Number(j.doneUntilMs) || 0,
      pieces: Array.isArray(j.pieces) ? j.pieces : [],
      ends: j.ends && typeof j.ends === "object" ? j.ends : {},
      kinds: j.kinds && typeof j.kinds === "object" ? j.kinds : {},
      ...(lastKind ? { lastKind } : {}),
      stops: Array.isArray(j.stops) ? j.stops : [],
      petLines: Array.isArray(j.petLines) ? j.petLines.filter((x) => x && Number.isFinite(x.atMs) && typeof x.text === "string") : [],
    };
  } catch { return { doneUntilMs: 0, pieces: [], ends: {}, kinds: {}, stops: [], petLines: [] }; }
}
function save(s: MicState): void {
  fs.writeFileSync(`${file()}.tmp`, JSON.stringify(s), "utf8");
  fs.renameSync(`${file()}.tmp`, file());
}

export const micSeen = { lastClipAt: 0, lastSpeechAt: 0, clips: 0 };

const hhmmss = (ms: number): string =>
  new Date(ms).toLocaleTimeString("zh-CN", { hour12: false, timeZone: getAppTimeZone() }).replace(/:/g, "");

function deviceKindOfItem(phoneId: string): MicDeviceKind {
  try { return phoneById(phoneId)?.kind === "watch" ? "watch" : "phone"; } catch { return "phone"; }
}
const micLabelOf = (k: AmbientDevice) => (
  k === "watch" ? "手表麦克风" : k === "pc_mic" ? "电脑麦克风" : k === "live" ? "随身实时麦" : "手机麦克风"
);
const sceneSourceOf = (k: AmbientDevice) => (
  k === "watch" ? "麦克风·手表" : k === "pc_mic" ? "麦克风·电脑" : k === "live" ? "实时识别·随身" : "麦克风·手机"
);
const isMicSourceLabel = (label: string | undefined): boolean => !!label && MIC_SOURCE_LABELS.has(label);

export function handlePhoneAudio(it: PhoneItem): void {
  if (privacyOn()) return;
  if (isCallRecordItem(it)) {
    handlePhoneCallRecording(it);
    return;
  }
  const kind = deviceKindOfItem(it.phoneId);
  const ext = /\.(m4a|aac|ogg|opus|wav|amr)$/i.exec(it.name)?.[0] ?? ".m4a";
  const id = addPhoneRecording(it.file, `${micLabelOf(kind)}-${hhmmss(it.at)}${ext}`, new Date(it.at).toISOString(), kind);
  const s = load();
  if (it.endAt) {
    s.ends = Object.fromEntries([...Object.entries(s.ends ?? {}).filter(([, t]) => Date.now() - t < PIECES_KEEP_MS), [id, it.endAt]]);
    s.stops = [...(s.stops ?? []).filter((x) => x in s.ends!), ...(LAST_CLIP.test(it.name) ? [id] : [])];
  }
  const keepIds = new Set(Object.keys(s.ends ?? {}));
  s.kinds = Object.fromEntries([...Object.entries(s.kinds ?? {}).filter(([k]) => keepIds.has(k)), [id, kind]]);
  s.lastKind = kind;
  save(s);
  micSeen.lastClipAt = Date.now();
  micSeen.clips++;
  const sec = it.endAt ? Math.round((it.endAt - it.at) / 1000) : 0;
  console.log(`[${kind === "watch" ? "手表" : "手机"}·随身听] 收下一段${sec ? ` ${sec} 秒` : ""}，排队转写`);
}

export function absorbLines(s: MicState, lines: readonly { at: string; text: string; isOwner: boolean }[], device?: AmbientDevice): Piece[] {
  const got: Piece[] = lines
    .map((l) => ({
      atMs: Date.parse(l.at),
      text: l.text.trim(),
      event: "",
      ...(l.isOwner ? { self: true } : {}),
      ...(device ? { device } : {}),
    }))
    .filter((p) => Number.isFinite(p.atMs) && p.text);
  s.pieces.push(...got);
  s.pieces.sort((a, b) => a.atMs - b.atMs);
  return got;
}

function anotherMicHeardSpeechRecently(mySource: string, now: number): boolean {
  try {
    return externalEvidence(now).some((e) =>
      e.source !== mySource &&
      MIC_SOURCE_LABELS.has(e.source) &&
      now - e.at <= SPEECH_OVERRIDES_QUIET_MS &&
      e.claim.includes("有人在说话"),
    );
  } catch { return false; }
}

export function notePcMicLine(p: { text: string; isOwner: boolean; speaker?: string; atMs?: number }): boolean {
  if (privacyOn()) return false;
  const raw = p.text.trim();
  if (!raw || raw.replace(/[^\p{L}\p{N}]/gu, "").length < PC_MIC_MIN_CHARS) return false;
  const atMs = p.atMs ?? Date.now();
  const text = polishAmbientText(raw);
  const piece: Piece = {
    atMs,
    text,
    event: "",
    device: "pc_mic",
    ...(p.isOwner ? { self: true } : p.speaker ? { who: p.speaker } : {}),
  };
  const s = load();
  s.pieces.push(piece);
  s.pieces = s.pieces.filter((x) => atMs - x.atMs < PIECES_KEEP_MS).sort((a, b) => a.atMs - b.atMs);
  save(s);
  micSeen.lastSpeechAt = atMs;
  noteHeardLines("麦克风·电脑", [piece], atMs);
  feedBanterLine({ atMs, text, self: p.isOwner, who: p.speaker, device: "pc_mic" });
  const pcScene = readNowSnapshot(atMs).scene?.scene ?? null;
  if (!gameMutesLine(wasInGameAt(atMs), pcScene, gameQuietOn())) {
    observeCircleSpeech([{ text, self: p.isOwner, who: p.speaker, channel: "ambient_voice" }], pcScene);
  }
  return true;
}

export function noteLiveCompanionLine(p: { text: string; isOwner: boolean; speaker?: string; atMs?: number }): boolean {
  if (privacyOn()) return false;
  const raw = p.text.trim();
  if (!raw || raw.replace(/[^\p{L}\p{N}]/gu, "").length < 3) return false;
  const atMs = p.atMs ?? Date.now();
  const text = polishAmbientText(raw);
  const piece: Piece = {
    atMs,
    text,
    event: "",
    device: "live",
    ...(p.isOwner ? { self: true } : p.speaker ? { who: p.speaker } : {}),
  };
  const s = load();
  s.pieces.push(piece);
  s.pieces = s.pieces.filter((x) => atMs - x.atMs < PIECES_KEEP_MS).sort((a, b) => a.atMs - b.atMs);
  save(s);
  micSeen.lastSpeechAt = atMs;
  noteHeardLines("实时识别·随身", [piece], atMs);
  const liveScene = readNowSnapshot(atMs).scene?.scene ?? null;
  if (!gameMutesLine(wasInGameAt(atMs), liveScene, gameQuietOn())) {
    observeCircleSpeech([{ text, self: p.isOwner, who: p.speaker, channel: "ambient_voice" }], liveScene);
  }
  return true;
}

export function notePetDialogueLine(text: string, atMs = Date.now()): void {
  if (privacyOn()) return;
  const clean = text.trim();
  if (!clean) return;
  const s = load();
  const list = [...(s.petLines ?? []).filter((x) => atMs - x.atMs < PIECES_KEEP_MS), { atMs, text: clean }];
  if (list.length > PET_LINES_MAX) list.splice(0, list.length - PET_LINES_MAX);
  s.petLines = list;
  save(s);
}

export function recentPetLines(fromMs = 0): PetDialogueLine[] {
  return (load().petLines ?? []).filter((x) => x.atMs >= fromMs);
}

export function heardLinesIn(fromMs: number, toMs: number): Piece[] {
  if (privacyOn()) return [];
  return load().pieces.filter((p) => p.atMs >= fromMs && p.atMs <= toMs);
}

export function pcMicLinesIn(fromMs: number, toMs: number): Piece[] {
  return load().pieces.filter((p) => p.device === "pc_mic" && p.atMs >= fromMs && p.atMs <= toMs);
}

export function usefulHeardLines<T extends { text: string }>(lines: readonly T[]): T[] {
  return lines.filter((l) => !isJunkText(l.text));
}

function onTranscribed(id: string, origin?: "phone"): void {
  if (origin !== "phone") return;
  if (isCallRecordingId(id)) {
    void onCallRecordingTranscribed(id, origin).catch((e) =>
      console.warn("[通话录音] 转写后处理出错：", e instanceof Error ? e.message : e),
    );
    return;
  }
  const t = readTranscript(id);
  if ("error" in t) return;
  const lines = usefulHeardLines(t.lines);
  const ownerLines = lines.filter((l) => l.isOwner).length;
  const s = load();
  const recDev = phoneRecordingById(id)?.device;
  const kind: MicDeviceKind = s.kinds?.[id] ?? recDev ?? s.lastKind ?? "phone";
  const now = Date.now();
  const lastAt = lines.length ? Math.max(...lines.map((l) => Date.parse(l.at)).filter(Number.isFinite)) : now;
  const srcLabel = micLabelOf(kind);
  if (lines.length || !anotherMicHeardSpeechRecently(srcLabel, now)) {
    reportEvidence({
      source: srcLabel, device: kind === "watch" ? "手表" : "手机",
      claim: lines.length ? `他身边有人在说话（这一段听出 ${lines.length} 句${ownerLines ? `，其中 ${ownerLines} 句像是他自己` : ""}）` : "他身边很安静（这一段没听出话）",
      at: Number.isFinite(lastAt) ? lastAt : now,
      note: kind === "watch" ? "随身手表录的，声音可能离得远；说话人分不太准" : "随身手机录的，声音可能离得远；说话人分不太准",
    }, 10 * 60_000);
  }
  if (!lines.length) { void micTick(); return; }
  micSeen.lastSpeechAt = now;
  const aliases = heardAliases();
  const unifiedLines = lines.map((l) => ({ ...l, text: polishAmbientText(l.text, aliases) }));
  const got = absorbLines(s, unifiedLines, kind);
  save(s);
  const earliestGot = got.reduce((m, p) => Math.min(m, p.atMs), now);
  const pcRecent = pcPieces(Math.min(now - BANTER_STALE_MS, earliestGot) - 30_000).filter((x) => !x.self && x.text.trim());
  const forScene = filterScenePcEcho(got, pcRecent);
  if (forScene.length) noteHeardLines(sceneSourceOf(kind), forScene);
  const speakerByAt = new Map<string, string>();
  for (const l of unifiedLines) {
    const spk = (l as { speaker?: string }).speaker?.trim();
    if (spk) speakerByAt.set(`${Date.parse(l.at)}|${l.text.trim()}`, spk);
  }
  const freshForBanter = forScene.filter((p) => now - p.atMs <= BANTER_STALE_MS);
  for (const p of freshForBanter.slice(-6)) {
    const speaker = !p.self && !p.who ? speakerByAt.get(`${p.atMs}|${p.text}`) : undefined;
    feedBanterLine({ atMs: p.atMs, text: p.text, self: p.self, who: p.who, speaker, device: kind });
  }
  const memeScene = readNowSnapshot(now).scene?.scene ?? null;
  const forMeme = got.filter((p) => !gameMutesLine(wasInGameAt(p.atMs), memeScene, gameQuietOn()));
  if (forMeme.length < got.length) console.log(`[随身麦克风] ${got.length - forMeme.length} 句是打游戏时说的，不进梗库自学习`);
  observeCircleSpeech(
    forMeme.map((p) => ({ text: p.text, self: p.self, who: p.who, channel: "ambient_voice" as const })),
    memeScene,
  );
  void micTick();
}

export function heardThrough(clips: readonly { at: number; state: string; endAt?: number; last?: boolean; device?: string }[], now: number): number {
  return heardThroughMulti(clips, now, PHONE_LAG_MS);
}

const ECHO_SLACK_MS = 20_000;
export const ECHO_COVER = 0.4;
const ECHO_SHORT = 10;
const ECHO_WAIT_MS = 10 * 60_000;

const bare = (s: string): string => s.replace(/[^\p{L}\p{N}]/gu, "");
function bigrams(s: string): Set<string> {
  const t = bare(s), g = new Set<string>();
  for (let i = 0; i + 1 < t.length; i++) g.add(t.slice(i, i + 2));
  return g;
}

const NON_LIVE_PC_MEDIA = new Set(["video", "music", "browser"]);
export function filterScenePcEcho(got: readonly Piece[], pc: readonly Piece[]): Piece[] {
  const heard = pc.filter((x) => !x.self && x.text.trim());
  if (!heard.length) return [...got];
  return got.filter((p) => {
    if (p.self) return true;
    const len = bare(p.text).length;
    const near = heard.filter((x) => x.atMs >= p.atMs - ECHO_SLACK_MS && x.atMs <= p.atMs + len * 250 + ECHO_SLACK_MS);
    if (!near.length) return true;
    if (len < 8) {
      return !near.some((x) => x.source?.kind && NON_LIVE_PC_MEDIA.has(x.source.kind));
    }
    const g = bigrams(p.text);
    if (!g.size) return true;
    const ng = bigrams(near.map((x) => x.text).join(""));
    return [...g].filter((x) => ng.has(x)).length / g.size < ECHO_COVER;
  });
}

export function dropPcEcho(w: readonly Piece[], pc: readonly Piece[]): Piece[] {
  const heard = pc.filter((x) => !x.self && x.text.trim());
  if (!heard.length) return [...w];
  return w.filter((p) => {
    if (p.self) return true;
    const len = bare(p.text).length;
    const near = heard.filter((x) => x.atMs >= p.atMs - ECHO_SLACK_MS && x.atMs <= p.atMs + len * 250 + ECHO_SLACK_MS);
    if (!near.length) return true;
    if (len < ECHO_SHORT) return false;
    const g = bigrams(p.text), ng = bigrams(near.map((x) => x.text).join(""));
    return [...g].filter((x) => ng.has(x)).length / g.size < ECHO_COVER;
  });
}

function commitDone(ms: number): void {
  const cur = load();
  cur.doneUntilMs = Math.max(cur.doneUntilMs, ms);
  save(cur);
}

let ticking = false;
const AUDIO_CLEANUP_EVERY_MS = 30 * 60_000;
let lastAudioCleanupAt = 0;
let lastBudgetPauseLogAt = 0;
export async function micTick(now = Date.now()): Promise<void> {
  if (ticking) return;
  ticking = true;
  return withBrainPhase("phoneMic:tick", async () => {
  try {
    if (now - lastAudioCleanupAt >= AUDIO_CLEANUP_EVERY_MS) {
      lastAudioCleanupAt = now;
      const expiredIds = phoneRecordingsOlderThan(AUDIO_KEEP_MS, now);
      let sliceStart = Date.now();
      for (const id of expiredIds) {
        dropRecordingAudio(id);
        if (Date.now() - sliceStart >= 12) {
          await yieldEventLoop();
          sliceStart = Date.now();
        }
      }
      const prunedWavs = await prunePhoneDiagnosticWavsAsync(AUDIO_KEEP_MS, now);
      if (prunedWavs > 0) console.log(`[录音] 已清理 ${prunedWavs} 个过期随身听诊断 .wav 文件（转写文本完整保留）`);
    }
    const s = load();
    if (!s.pieces.length) return;
    const clips = phoneRecordingsIn(now - 3600_000, now + 60_000).map((r) => ({ ...r, endAt: s.ends?.[r.id], last: s.stops?.includes(r.id), device: s.kinds?.[r.id] ?? r.device }));
    const onlyLiveLocal = clips.length === 0 && s.pieces.every((p) => p.device === "pc_mic" || p.device === "live");
    const watermark = onlyLiveLocal ? now : Math.max(now - PHONE_LAG_MS, heardThrough(clips, now));
    const { windows, doneUntilMs } = closedWindows(s.pieces, s.doneUntilMs, watermark);
    if (doneUntilMs === s.doneUntilMs) return;
    if (privateViaCloudOn() && !localJudgeOn()) {
      const spent = usageTodayCostCny();
      const monthSpent = usageMonthCostCny();
      if (!allowsCloudCall("background_core", spent, undefined, "event_offers", monthSpent) && !allowsCloudCall("background_core", spent, undefined, "extract", monthSpent)) {
        if (now - lastBudgetPauseLogAt >= 15 * 60_000) {
          lastBudgetPauseLogAt = now;
          console.log(`[随身听] 云端预算护栏已暂停后台整理（今日 ¥${spent.toFixed(2)} / 本月 ¥${monthSpent.toFixed(2)}），暂留 ${windows.length} 窗待额度恢复`);
        }
        return;
      }
    }
    const { considerPhoneWindow, extractPhoneMicWindow, offerOfflinePhoneWindow } = await import("../screenrec/extract");
    const { pendingAudioBefore, screenrecPieces } = await import("../screenrec/recorder");
    const names = await withBrainPhase("phoneMic:voiceNames", () => voiceNamesSafeAsync(now));
    if (names.size) console.log(`[手机·认人] 最近 6 小时一簇簇认出：${namesSummary(names)}`);
    const petLines = s.petLines ?? [];
    let held = false;
    let unavailable = false;
    for (const w of windows) {
      const from = w[0].atMs, end = w[w.length - 1].atMs;
      if (pendingAudioBefore(end + ECHO_SLACK_MS, from - ECHO_SLACK_MS) > 0 && now - end < ECHO_WAIT_MS) { held = true; break; }
      const labeled = labelPieces(w, names);
      const deduped = dedupeMultiMic(labeled);
      if (deduped.length < labeled.length) console.log(`[随身听·多麦去重] 这一窗合并了 ${labeled.length - deduped.length} 句跨设备双录`);
      const noPet = dropPetTalkEcho(deduped, petLines);
      if (noPet.length < deduped.length) console.log(`[随身听·对话剔重] 去掉 ${deduped.length - noPet.length} 句刚跟桌宠说的话`);
      const pc = screenrecPieces(from - 5 * 60_000);
      const kept = dropPcEcho(noPet, pc);
      if (kept.length < noPet.length) console.log(`[手机·随身听] 这一段有 ${noPet.length - kept.length} 句电脑录屏也录到了，不重复整理`);
      const keptText = kept.map((p) => p.text).join("\n");
      const ratio = kept.length ? gameOverlapRatio(kept[0].atMs, kept[kept.length - 1].atMs) : 0;
      const callLines = pc.filter(p => p.source?.kind === "call" && p.atMs >= from && p.atMs <= end);
      const meetingCall = callLines.some(p => p.source?.callPurpose === "meeting");
      const recordedGame = !meetingCall &&
        (callLines.some(p => p.source?.callPurpose === "game") || gameCallSpeech(keptText));
      const scene = meetingCall ? "开会" : windowScene(readNowSnapshot(now).scene, end, SCENE_LOOKBACK_MS);
      const game = gameWindowPlan(recordedGame ? 1 : ratio, scene, keptText, gameQuietOn());
      const work = game.quiet ? gameLifeLines(kept, (at) => recordedGame || wasInGameAt(at)) : kept;
      const workText = work.map((p) => p.text).join("\n");
      const offerOk = !game.quiet || (work.length > 0 && REAL_LIFE_ESCAPE.test(workText));
      if (game.quiet) {
        console.log(`[随身麦克风] 游戏时段窗口（${kept.length} 句，重叠 ${Math.round(ratio * 100)}%）：挑出 ${work.length} 句像现实生活的话去整理${offerOk ? "（碰上现实安排，提议照想）" : ""}，其余当游戏话不整理`);
      }
      const label = ambientSourceLabel(work);
      if (unavailable) {
        if (offerOk && work.length) await offerOfflinePhoneWindow(work, label);
        continue;
      }
      try {
        if (work.length) {
          try { noteMentions(workText, label, end); } catch {  }
        }
        const chars = work.reduce((n, p) => n + p.text.length, 0);
        const enoughText = chars >= (game.quiet ? GAME_LIFE_MIN_CHARS : EXTRACT.MIN_CHARS);
        if (enoughText) {
          const r = await extractPhoneMicWindow(work, label, game.quiet ? { gaming: true } : undefined);
          const isPortableMic = (dev?: string) => dev === "phone" || dev === "watch" || dev === "live";
          if (r && !r.blocked && !game.quiet && work.some(p => isPortableMic(p.device))) {
            const { closeFromRecording } = await import("../goals/recordingCompletion");
            await closeFromRecording(from, work.filter(p => isPortableMic(p.device)).map(p => (p.self ? "主人：" : "现场：") + p.text), r.doing)
              .catch(err => console.warn("[随身听] 完成证据核对暂不可用", err instanceof Error ? err.message : err));
          }
          if (r) console.log(`[${label}] 整理出一段${game.quiet ? "（游戏时段里挑出来的现实生活的话）" : ""}：${r.points.length} 条要点${r.blocked ? "（隐私闸拦下，只留本机）" : "，进了见闻库"}`);
        }
        if (offerOk && work.length && (work.some(p => p.self) || enoughText)) await considerPhoneWindow(work, label);
        commitDone(end);
      } catch (err) {
        unavailable = true;
        held = true;
        if (offerOk && work.length) await offerOfflinePhoneWindow(work, label);
        console.warn("[随身听] 保留未核对窗口，后续明确交代继续本机处理：", err instanceof Error ? err.message : err);
      }
    }
    const cur = load();
    if (!held) cur.doneUntilMs = Math.max(cur.doneUntilMs, doneUntilMs);
    cur.pieces = cur.pieces.filter((p) => now - p.atMs < PIECES_KEEP_MS);
    cur.petLines = (cur.petLines ?? []).filter((p) => now - p.atMs < PIECES_KEEP_MS);
    save(cur);
  } catch (e) {
    console.warn("[手机·随身听] 这一轮没整理成（下次再试）：", e instanceof Error ? e.message : e);
  } finally { ticking = false; }
  });
}

const ASKS_ABOUT_HEARD = /说了|说过|说要|说的|讲了|讲的|聊了|聊的|提到|听到|听见|刚才.{0,6}(说|讲|聊)|会上|开会|课上|上课|老师/;
export const HEARD_RECENT_MS = 6 * 3600_000;

export interface HeardSeg { fromMs: number; toMs: number; doing: string; points: string[]; sourceLabel?: string }

const hm = (ms: number): string =>
  new Date(ms).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: getAppTimeZone() });

const hms = (ms: number): string =>
  new Date(ms).toLocaleTimeString("zh-CN", { hour12: false, timeZone: getAppTimeZone() });

export const RAW_RECENT_MS = 15 * 60_000;
const RAW_MAX_CHARS = 600;

let pcPieces: (sinceMs: number) => Piece[] = () => [];

export function rawHeard(pieces: readonly Piece[], segs: readonly HeardSeg[], pc: readonly Piece[], now: number, petLines: readonly PetDialogueLine[] = []): Piece[] {
  const fresh = pieces.filter((p) => now - p.atMs <= RAW_RECENT_MS && p.text.trim() && !segs.some((s) => p.atMs >= s.fromMs && p.atMs <= s.toMs));
  const deduped = dropPetTalkEcho(dedupeMultiMic([...fresh].sort((a, b) => a.atMs - b.atMs)), petLines);
  const kept = dropPcEcho(deduped, pc);
  const out: Piece[] = [];
  let n = 0;
  for (const p of kept.reverse()) {
    if (n + p.text.length > RAW_MAX_CHARS && out.length) break;
    out.unshift(p); n += p.text.length;
  }
  return out;
}

export function phoneHeardLine(userText: string, now = Date.now(), segs = recentHeard(), raw?: Piece[]): string {
  if (privacyOn() || !ASKS_ABOUT_HEARD.test(userText)) return "";
  const fresh = segs.filter((s) => now - s.toMs <= HEARD_RECENT_MS).slice(0, 4);
  const st = raw === undefined ? load() : null;
  const lines = raw ?? rawHeard(labelPieces(st!.pieces, voiceNamesSafe(now)), segs, pcPieces(now - RAW_RECENT_MS - 60_000), now, st!.petLines ?? []);
  if (!fresh.length && !lines.length) return "";
  return [
    "他随身/桌面麦克风最近录到的（机器转写，人名、数字可能听错）：",
    ...(fresh.length ? ["整理好的要点（开头写了是谁说的；没写的别说成「你说」）："] : []),
    ...fresh.map((s) => `- （${s.sourceLabel ?? "手机麦克风"} · ${hm(s.fromMs)}${s.toMs - s.fromMs > 90_000 ? `–${hm(s.toMs)}` : ""}）${s.doing ? `${s.doing}：` : ""}${s.points.join("；")}`),
    ...(lines.length ? ["刚录到、还没整理的原话（「他说」= 声纹认出是他本人；「旁边」= 身边的人或外放的声音，不是他说的；「声音像某某」只是像、没确认）："] : []),
    ...lines.map((p) => `- ${hms(p.atMs)} ${p.self ? "他说" : p.likeSelf ? "旁边（声音有点像他，没确认）" : p.who ? `旁边（声音像${p.who}）` : "旁边"}：${p.text.trim()}`),
  ].join("\n");
}

export function recentHeard(): HeardSeg[] {
  try {
    if (!observedReady()) return [];
    const by = new Map<string, HeardSeg>();
    for (const o of listObserved({ channel: "recording", limit: 30 })) {
      if (o.localOnly || !isMicSourceLabel(o.sourceLabel)) continue;
      const g = by.get(o.groupId) ?? { fromMs: o.fromMs, toMs: o.toMs, doing: o.doing, points: [], sourceLabel: o.sourceLabel };
      g.points.push(o.statement);
      by.set(o.groupId, g);
    }
    return [...by.values()].sort((a, b) => b.toMs - a.toMs);
  } catch { return []; }
}

export function beijingDay(day: number, now = Date.now()): { fromMs: number; toMs: number } {
  const back = Math.max(0, Math.floor(day));
  return { fromMs: appAddDays(now, -back), toMs: appAddDays(now, 1 - back) };
}

export function heardDay(day: number, now = Date.now()): { clips: PhoneHeardClip[]; notes: PhoneHeardNote[] } {
  const { fromMs, toMs } = beijingDay(day, now);
  const clips: PhoneHeardClip[] = phoneRecordingsIn(fromMs, toMs).map((r) => {
    const t = r.state === "done" ? readTranscript(r.id) : null;
    const ok = t && !("error" in t);
    return {
      id: r.id, at: r.at, state: r.state, ...(r.error ? { error: r.error } : {}),
      durSec: ok ? Math.round(t.durationSec) : 0,
      lines: ok ? t.lines.map((l) => ({ at: Date.parse(l.at), text: l.text, mine: l.isOwner })) : [],
    };
  });
  const by = new Map<string, PhoneHeardNote>();
  if (observedReady()) {
    for (const o of listObserved({ channel: "recording", limit: 500 })) {
      if (!isMicSourceLabel(o.sourceLabel) || o.fromMs < fromMs || o.fromMs >= toMs) continue;
      const g = by.get(o.groupId) ?? { group: o.groupId, fromMs: o.fromMs, toMs: o.toMs, doing: o.doing, points: [] };
      g.points.push(o.statement);
      by.set(o.groupId, g);
    }
  }
  return { clips, notes: [...by.values()].sort((a, b) => b.fromMs - a.fromMs) };
}

export function forgetHeard(p: { clipId?: string; group?: string }): boolean {
  if (p.clipId && isPhoneRecording(p.clipId)) {
    const t = readTranscript(p.clipId);
    const r = phoneRecordingById(p.clipId);
    if (r) {
      const end = r.at + ((t && !("error" in t) ? t.durationSec : 0) || 130) * 1000 + 5000;
      const s = load();
      const before = s.pieces.length;
      s.pieces = s.pieces.filter((x) => x.atMs < r.at || x.atMs > end);
      if (s.pieces.length !== before) save(s);
    }
    deleteRecording(p.clipId);
    return true;
  }
  if (p.group?.startsWith("phone-mic:") && observedReady()) return deleteObservedGroup(p.group).length > 0;
  return false;
}

let started = false;
export function startPhoneMic(): void {
  if (started) return;
  started = true;
  onRecordingDone(onTranscribed);
  if (!privacyOn()) {
    const now = Date.now();
    const s = load();
    const recent = s.pieces.filter((p) => now - p.atMs <= SCENE_LOOKBACK_MS);
    const byDev = new Map<AmbientDevice, Piece[]>();
    for (const p of recent) {
      const d: AmbientDevice = p.device ?? s.lastKind ?? "phone";
      const arr = byDev.get(d);
      if (arr) arr.push(p); else byDev.set(d, [p]);
    }
    for (const [d, list] of byDev) noteHeardLines(sceneSourceOf(d), list, now);
  }
  void import("../screenrec/recorder").then((m) => { pcPieces = m.screenrecPieces; }).catch(() => {  });
  setInterval(() => void micTick(), 60_000).unref?.();
}
