import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { WebSocket } from "ws";
import {
  ambientTextSimilarity,
  type AmbientSensorSource,
  type CameraAmbientScene,
  type CameraAmbientTriggerKind,
} from "../shared/cameraAmbientLogic";
import type { CameraAmbientNote, ServerToClient } from "../shared/protocol";
import { detectAmbientCameraCue, listCameraDecisions, recordAmbientDecision } from "./cameraDecision";
import { getActiveEdgeBridge } from "./edge/bridge";
import { dataPath } from "./paths";
import { sendPhoneCameraRequest } from "./phone/cameraLook";
import { livePhoneSessions, liveWatchSessions } from "./phone/session";
import { detectCameraOthersInScene, noteCameraOthersPresent, ROOM_PARTICIPANT_TTL_MS } from "./perception/roomPresence";
import { privacyOn } from "./privacy";
import { estimateCameraLumaFromBuffer } from "./devices/cameraLuma";
import { noteCameraAmbientLuma, noteSeatPresence } from "./devices/envState";
import { scheduleFaceSync } from "./faceSync";
import { enrollOwnerFace, invalidateKnownFacesCache, verifyOwnerFace, type OwnerFaceVerifyResult } from "./ownerFace";
import { peopleDb } from "./people";
import { createOfflinePerson } from "./peopleGraph";
import { setPersonFace } from "./personFace";
import { findWaitingPhotoAsk } from "./appTasks/quests";
import { listScanBatchesView, startScanBatch } from "./appTasks/scanBatch";
import { sceneNow } from "./state/attentionNow";
import { envState } from "./state/envState";
import { runTool } from "./tools";
import { analyzeAmbientVision, type AmbientVisionAnalysis } from "./vision";
import { recordItemsFromVisualObservation } from "./vision/itemLocationMemory";
import { send } from "./ws/hub";
import { appDayKey, appHms, appIsoLocal } from "./timezone";

const MAX_NOTES = 40;
const DEDUP_WINDOW_MS = 5 * 60_000;
const DEDUP_SIM_THRESHOLD = 0.72;
const SPEECH_PULL_COOLDOWN_MS = 15_000;
const PREVIEW_TTL_MS = 10 * 60_000;

interface PcPreviewSession {
  socket: WebSocket;
  scene: CameraAmbientScene;
  host: "pet" | "console";
  updatedAt: number;
}

interface PhonePreviewSession {
  phoneId: string;
  scene: CameraAmbientScene;
  updatedAt: number;
}

export interface CameraAmbientOutputs {
  broadcast?: (msg: ServerToClient) => void;
  bubble?: (text: string) => void;
}

export type PcScreenSuppressReason = "" | "typing" | "video" | "game";

const PPT_APP_RE = /\b(powerpnt|wpp|keynote|soffice|impress)\b/i;
const PPT_TITLE_RE = /\.pptx?\b|幻灯片|演示文稿|课件|讲义|\bppt\b|\bslide/i;
const VIDEO_HINT_RE = /看视频|直播|哔哩哔哩|bilibili|youtube|douyu|huya|斗鱼|虎牙|抖音|twitch|爱奇艺|腾讯视频|优酷|芒果tv|potplayer|vlc|mpv/i;

export function pcScreenSuppressNow(
  now = Date.now(),
  override?: {
    scene?: string | null;
    envUpdatedAt?: number;
    envIdleSec?: number;
    envRawCategory?: string;
    envLastApp?: string;
    envTitle?: string;
    workMode?: string;
  },
): PcScreenSuppressReason {
  const activeScene = override && "scene" in override ? override.scene : sceneNow(now)?.scene ?? null;
  if (activeScene === "上课" || activeScene === "开会" || activeScene === "考试") return "";

  const updatedAt = override?.envUpdatedAt ?? envState.envUpdatedAt;
  if (!updatedAt || now - updatedAt > 45_000) return "";

  const idleSec = override?.envIdleSec ?? envState.envIdleSec;
  const rawCat = override?.envRawCategory ?? envState.envRawCategory ?? "";
  const app = override?.envLastApp ?? envState.envLastApp ?? "";
  const title = override?.envTitle ?? envState.envTitle ?? "";
  const mode = override?.workMode ?? "";

  if (PPT_APP_RE.test(app) || PPT_TITLE_RE.test(title)) return "";

  if (rawCat === "看视频" || (!rawCat && mode === "video") || VIDEO_HINT_RE.test(`${rawCat} ${app} ${title}`)) {
    return idleSec < 1800 ? "video" : "";
  }
  if (rawCat === "打游戏" || (!rawCat && mode === "game")) {
    return idleSec < 300 ? "game" : "";
  }
  if (Number.isFinite(idleSec) && idleSec <= 15) {
    return "typing";
  }
  return "";
}

const MAX_CONCURRENT_AMBIENT = 3;
let outputs: CameraAmbientOutputs = {};
let noteSeq = 0;
let inFlightCount = 0;
let lastSpeechPullAt = 0;
const recentNotes: CameraAmbientNote[] = [];
let notesLoadedPath: string | null = null;
const pcPreviews = new Map<WebSocket, PcPreviewSession>();
const consoleCameraSockets = new Set<WebSocket>();
const externalCameraYields = new Set<string>();
let lastAmbientHostError = "";
const phonePreviews = new Map<string, PhonePreviewSession>();

function ambientNotesFile(): string {
  return dataPath("ambient-notes.json");
}

function ensureNotesLoaded(): void {
  const file = ambientNotesFile();
  if (notesLoadedPath === file) return;
  notesLoadedPath = file;
  try {
    if (!fs.existsSync(file)) return;
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { items?: CameraAmbientNote[]; seq?: number };
    const items = Array.isArray(raw?.items) ? raw.items.slice(0, MAX_NOTES) : [];
    recentNotes.length = 0;
    for (const item of items) {
      if (item && typeof item.title === "string" && typeof item.summary === "string") {
        recentNotes.push(item);
        if (typeof item.id === "number" && item.id > noteSeq) noteSeq = item.id;
      }
    }
    if (typeof raw?.seq === "number" && raw.seq > noteSeq) noteSeq = raw.seq;
  } catch {  }
}

function saveRecentNotes(): void {
  if (process.env.PARTITA_AMBIENT_SAVE === "0" || privacyOn()) return;
  const file = ambientNotesFile();
  notesLoadedPath = file;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ seq: noteSeq, items: recentNotes.slice(0, MAX_NOTES) }, null, 2), "utf8");
    fs.renameSync(tmp, file);
  } catch (e) {
    console.warn("[眼镜预演·留存] ambient-notes.json 写盘失败：", e instanceof Error ? e.message : e);
  }
}

export function setCameraAmbientOutputs(o: CameraAmbientOutputs): void {
  outputs = o;
}

export function getPcAmbientStatus(now = Date.now()): {
  active: boolean;
  host: "pet" | "console" | null;
  scene: CameraAmbientScene;
  consolePreview: boolean;
  error?: string;
} {
  for (const [sock, p] of [...pcPreviews.entries()]) {
    if (sock.readyState !== 1 || now - p.updatedAt > PREVIEW_TTL_MS) pcPreviews.delete(sock);
  }
  for (const sock of [...consoleCameraSockets]) {
    if (sock.readyState !== 1) consoleCameraSockets.delete(sock);
  }
  const latest = [...pcPreviews.values()].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  return {
    active: Boolean(latest) && !privacyOn(),
    host: latest && !privacyOn() ? latest.host : null,
    scene: latest?.scene ?? "desk",
    consolePreview: consoleCameraSockets.size > 0,
    ...(lastAmbientHostError ? { error: lastAmbientHostError } : {}),
  };
}

function broadcastPcAmbientStatus(now = Date.now()): void {
  outputs.broadcast?.({ type: "camera_ambient_status", payload: getPcAmbientStatus(now) });
}

function anyCameraYieldActive(): boolean {
  return consoleCameraSockets.size > 0 || externalCameraYields.size > 0;
}

export function setExternalCameraYield(holder: string, active: boolean): void {
  const key = holder.trim();
  if (!key) return;
  const prev = anyCameraYieldActive();
  if (active && !privacyOn()) {
    externalCameraYields.add(key);
  } else {
    externalCameraYields.delete(key);
  }
  const next = anyCameraYieldActive();
  if (next !== prev) {
    outputs.broadcast?.({ type: "desktop_command", payload: { action: "yield_camera", yield: next } });
  }
}

export function setPcAmbientPreview(
  socket: WebSocket,
  active: boolean,
  scene: CameraAmbientScene = "auto",
  now = Date.now(),
  opts: { host?: "pet" | "console"; consolePreview?: boolean; error?: string } = {},
): void {
  const prevYield = anyCameraYieldActive();
  if (opts.consolePreview === true && !privacyOn()) {
    consoleCameraSockets.add(socket);
  } else if (opts.consolePreview === false) {
    consoleCameraSockets.delete(socket);
  }
  const nextYield = anyCameraYieldActive();
  if (nextYield !== prevYield) {
    outputs.broadcast?.({ type: "desktop_command", payload: { action: "yield_camera", yield: nextYield } });
  }

  if (typeof opts.error === "string") {
    lastAmbientHostError = opts.error.trim().slice(0, 180);
  } else if (active) {
    lastAmbientHostError = "";
  }

  if (!active || privacyOn()) {
    pcPreviews.delete(socket);
    broadcastPcAmbientStatus(now);
    return;
  }
  pcPreviews.set(socket, { socket, scene, host: opts.host ?? "console", updatedAt: now });
  broadcastPcAmbientStatus(now);
}

export function clearPcAmbientPreview(socket: WebSocket): void {
  const prevYield = anyCameraYieldActive();
  const hadPreview = pcPreviews.delete(socket);
  const hadConsole = consoleCameraSockets.delete(socket);
  const nextYield = anyCameraYieldActive();
  if (hadConsole && prevYield && !nextYield) {
    outputs.broadcast?.({ type: "desktop_command", payload: { action: "yield_camera", yield: false } });
  }
  if (hadPreview || hadConsole) {
    broadcastPcAmbientStatus();
  }
}

export function requestPcAmbientForceSnap(opts: { prompt?: string; scene?: CameraAmbientScene } = {}): boolean {
  if (privacyOn()) return false;
  const latest = [...pcPreviews.values()]
    .filter((p) => p.socket.readyState === 1)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (!latest) return false;
  const reqId = `snap_${crypto.randomBytes(4).toString("hex")}`;
  send(latest.socket, {
    type: "camera_ambient_pull",
    payload: {
      requestId: reqId,
      scene: opts.scene ?? latest.scene,
      cueText: (opts.prompt || "").trim() || "主人手动强制看一眼",
      trigger: "command",
    },
  });
  return true;
}

export function setPhoneAmbientPreview(phoneId: string, active: boolean, scene: CameraAmbientScene = "auto", now = Date.now()): void {
  if (!phoneId) return;
  if (!active || privacyOn()) {
    phonePreviews.delete(phoneId);
    return;
  }
  phonePreviews.set(phoneId, { phoneId, scene, updatedAt: now });
}

export function clearPhoneAmbientPreview(phoneId: string): void {
  if (phoneId) phonePreviews.delete(phoneId);
}

export function onAmbientPrivacyChanged(on: boolean): void {
  if (on) {
    pcPreviews.clear();
    consoleCameraSockets.clear();
    externalCameraYields.clear();
    phonePreviews.clear();
  }
  outputs.broadcast?.({ type: "privacy_state", payload: { on } });
  broadcastPcAmbientStatus();
}

export function listCameraAmbientNotes(limit = 15): CameraAmbientNote[] {
  ensureNotesLoaded();
  return recentNotes.slice(0, Math.max(1, Math.min(MAX_NOTES, limit)));
}

const AMBIENT_CHAT_CONTEXT_TTL_MS = 3 * 60_000;

export function ambientCameraContextLine(now = Date.now()): string {
  if (privacyOn()) return "";
  ensureNotesLoaded();
  const fresh = recentNotes.filter((n) => {
    if (now - n.at > AMBIENT_CHAT_CONTEXT_TTL_MS) return false;
    if (n.ownerMatch === "other" || n.ownerMatch === "known") return false;
    if (!n.summary?.trim()) return false;
    if (n.scene === "desk" && n.trigger !== "command" && !hasMeaningfulDeskEvent(n.title, n.summary, n.text ?? "")) {
      return false;
    }
    return true;
  }).slice(0, 2);
  if (!fresh.length) return "";
  const body = fresh
    .map((n) => `「${n.title || "镜头画面"}」：${n.summary.slice(0, 100)}${n.text ? `（可读字：${n.text.slice(0, 60)}）` : ""}`)
    .join("；");
  return `【桌前/随身镜头近 3 分钟刚看到（系统自动观察，非主人手动递图）】：${body}`;
}

export function hasActiveAmbientPreview(now = Date.now()): { pc: boolean; phone: boolean } {
  let pc = false;
  for (const [sock, p] of [...pcPreviews.entries()]) {
    if (sock.readyState !== 1 || now - p.updatedAt > PREVIEW_TTL_MS) pcPreviews.delete(sock);
    else pc = true;
  }
  let phone = false;
  for (const [id, p] of [...phonePreviews.entries()]) {
    if (now - p.updatedAt > PREVIEW_TTL_MS) phonePreviews.delete(id);
    else phone = true;
  }
  return { pc, phone };
}

function pushNoteToPhone(phoneId: string | undefined, note: CameraAmbientNote): void {
  const payload = {
    type: "camera_ambient_note" as const,
    id: note.id,
    at: note.at,
    title: note.title,
    summary: note.summary,
    ...(note.text ? { text: note.text } : {}),
    scene: note.scene,
    trigger: note.trigger,
    mandatory: note.mandatory,
  };
  const live = livePhoneSessions().filter((s) => !s.closed);
  const deliveredIds = new Set<string>();
  const direct = phoneId ? live.find((s) => s.phone.id === phoneId) : live.find((s) => s.deviceKind !== "watch");
  if (direct) {
    direct.send(payload);
    deliveredIds.add(direct.phone.id);
  }
  for (const w of liveWatchSessions()) {
    if (!deliveredIds.has(w.phone.id)) {
      w.send(payload);
      deliveredIds.add(w.phone.id);
    }
  }
  if (deliveredIds.size > 0 && (!phoneId || deliveredIds.has(phoneId))) return;
  const bridge = getActiveEdgeBridge();
  const targetId = phoneId || bridge?.cloudOnlinePhones()[0]?.id;
  if (bridge && targetId) {
    bridge.sendPhoneAmbientNote(targetId, {
      id: note.id,
      at: note.at,
      title: note.title,
      summary: note.summary,
      ...(note.text ? { text: note.text } : {}),
      scene: note.scene,
      trigger: note.trigger,
      mandatory: note.mandatory,
    });
  }
}

function inExamNow(now = Date.now()): boolean {
  try { return sceneNow(now)?.scene === "考试"; } catch { return false; }
}

export function triggerRemoteSnapFromWatch(
  scene: CameraAmbientScene = "auto",
  now = Date.now(),
): { ok: boolean; via?: string; message: string } {
  if (privacyOn()) return { ok: false, message: "隐私模式开着，摄像头已拦截" };
  if (inExamNow(now)) return { ok: false, message: "当前处于考试场合，摄像头已自动静默拦截" };
  const active = hasActiveAmbientPreview(now);
  const reqId = `wcam_${crypto.randomBytes(5).toString("hex")}`;
  if (active.phone) {
    const firstPhone = [...phonePreviews.values()].sort((a, b) => b.updatedAt - a.updatedAt)[0];
    const targetScene = scene !== "auto" ? scene : (firstPhone?.scene ?? "auto");
    const sent = pushPullToPhone(firstPhone?.phoneId, {
      id: reqId,
      scene: targetScene,
      cueText: "手表一键遥控必看",
      trigger: "command",
    });
    if (sent) {
      return { ok: true, via: "phone_ambient", message: "已通知手机静默拍 1 帧，答案马上回到手表" };
    }
  }
  const req = sendPhoneCameraRequest("手表遥控看一眼", "", true);
  if (req.ok) {
    return { ok: true, via: req.via, message: "已通知手机拉起镜头拍一帧，看完会同步到手表" };
  }
  if (active.pc) {
    const firstPc = [...pcPreviews.values()].sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (firstPc && firstPc.socket.readyState === 1) {
      send(firstPc.socket, {
        type: "camera_ambient_pull",
        payload: { requestId: reqId, scene, cueText: "手表一键遥控必看", trigger: "command" },
      });
      return { ok: true, via: "pc_ambient", message: "已用电脑眼镜预演镜头抓拍 1 帧，结果马上发回手表" };
    }
  }
  return { ok: false, message: "手机还没连上且电脑未开眼镜预演，暂时拍不了" };
}

function pushPullToPhone(phoneId: string | undefined, req: { id: string; scene: CameraAmbientScene; cueText: string; trigger: CameraAmbientTriggerKind }): boolean {
  const live = livePhoneSessions().filter((s) => !s.closed);
  const direct = phoneId ? live.find((s) => s.phone.id === phoneId) : live[0];
  if (direct) {
    direct.send({ type: "camera_ambient_pull", ...req });
    return true;
  }
  const bridge = getActiveEdgeBridge();
  if (bridge && bridge.cloudOnlinePhones().length) {
    return bridge.sendPhoneAmbientPull({ ...(phoneId ? { phoneId } : {}), ...req });
  }
  return false;
}

function emitDecisions(): void {
  outputs.broadcast?.({ type: "camera_decisions", payload: { items: listCameraDecisions(15) } });
}

export interface AmbientFrameInput {
  imageDataUrl: string;
  via: "pc" | "phone";
  phoneId?: string;
  sourceLabel?: string;
  trigger: CameraAmbientTriggerKind;
  scene: CameraAmbientScene;
  cueText?: string;
  mandatory?: boolean;
  sensorSource?: AmbientSensorSource;
  now?: number;
}

export interface AmbientFrameOutcome {
  ok: boolean;
  surfaced: boolean;
  note?: CameraAmbientNote;
  reason?: string;
}

const TRIGGER_LABEL: Record<CameraAmbientTriggerKind, string> = {
  slide_flip: "画面切换稳态",
  gaze_dwell: "停顿凝视",
  speech_cue: "旁听线索",
  command: "强制必看指令",
  periodic_check: "低频巡检",
};

const DESK_NO_CHANGE_RE = /无(?:其他|明显)?(?:明显)?(?:动作|物品|环境)?变化|未见明显(?:动作|物品|环境)?(?:或(?:动作|物品|环境))?变化|没有(?:其他|明显)?变化|保持不变|与之前基本一致/i;
const DESK_ACTION_EVENT_RE = /离开|不在座|空座|无人|空椅|起身|回座|回到座位|入座|举起|举着|拿着|手里|手持|手握|展示|递到|戴上耳机|摘下耳机|戴着耳机|耳机|充电宝|移动电源|水杯|水瓶|饮料|矿泉水|零食|食品|食物|牛肉|包装袋|药盒|药瓶|纸条|快递|手柄|喝水|吃东西|有人经过|身后有人|开灯|关灯|变暗|趴桌|睡觉/;
const DESK_ORDINARY_SEATED_RE = /有人在座|座位前有人|镜头前有人|在座|静坐|坐在|正脸|侧脸|低头|托着下巴|后脑勺|看电脑|用电脑|打游戏|床前近照/;
const DESK_SEATED_FOLD_WINDOW_MS = 10 * 60_000;

function hasMeaningfulDeskEvent(title: string, summary: string, text: string): boolean {
  if (text.replace(/\s+/g, "").length >= 3) return true;
  const cleaned = `${title} ${summary}`.replace(DESK_NO_CHANGE_RE, "");
  return DESK_ACTION_EVENT_RE.test(cleaned);
}

interface ArchivedFrameMeta {
  fullPath: string;
  day: string;
  fname: string;
  bjIso: string;
}

function beijingStamp(now: number): { day: string; hhmmss: string; bjIso: string } {
  return { day: appDayKey(now), hhmmss: appHms(now).replace(/:/g, ""), bjIso: appIsoLocal(now) };
}

function archiveAmbientFrame(input: AmbientFrameInput, now: number, mandatory: boolean): ArchivedFrameMeta | null {
  if (process.env.PARTITA_AMBIENT_SAVE === "0" || privacyOn()) return null;
  const m = /^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/i.exec(input.imageDataUrl);
  if (!m) return null;
  try {
    const ext = m[1].toLowerCase() === "png" ? "png" : m[1].toLowerCase() === "webp" ? "webp" : "jpg";
    const buf = Buffer.from(m[2], "base64");
    if (!buf.length) return null;
    const { day, hhmmss, bjIso } = beijingStamp(now);
    const dir = dataPath("ambient-frames", day);
    fs.mkdirSync(dir, { recursive: true });
    const fname = `${hhmmss}_${now}_${input.trigger}_${input.scene}.${ext}`;
    const fullPath = path.join(dir, fname);
    fs.writeFileSync(fullPath, buf);
    const meta = {
      file: fname,
      atMs: now,
      beijingTime: bjIso,
      via: input.via,
      scene: input.scene,
      trigger: input.trigger,
      mandatory,
      bytes: buf.length,
      ...(input.cueText ? { cueText: input.cueText.slice(0, 120) } : {}),
      ...(input.sensorSource ? { sensorSource: input.sensorSource } : {}),
    };
    fs.appendFileSync(path.join(dir, "index.jsonl"), `${JSON.stringify(meta)}\n`, "utf8");
    console.log(`[眼镜预演·留档] 已存 ${day}/${fname}（${Math.round(buf.length / 1024)} KB）`);
    return { fullPath, day, fname, bjIso };
  } catch (e) {
    console.warn("[眼镜预演·留档] 写盘失败（不影响主流程）：", e instanceof Error ? e.message : e);
    return null;
  }
}

function appendAmbientNoteArchive(
  archived: ArchivedFrameMeta | null,
  note: CameraAmbientNote,
  providerLabel: string,
): void {
  if (process.env.PARTITA_AMBIENT_SAVE === "0" || privacyOn()) return;
  try {
    const stamp = archived ? { day: archived.day, bjIso: archived.bjIso } : beijingStamp(note.at);
    const dir = dataPath("ambient-frames", stamp.day);
    fs.mkdirSync(dir, { recursive: true });
    const row = {
      id: note.id,
      atMs: note.at,
      beijingTime: stamp.bjIso,
      ...(archived ? { file: archived.fname } : {}),
      via: note.via,
      scene: note.scene,
      trigger: note.trigger,
      mandatory: note.mandatory,
      provider: providerLabel,
      title: note.title,
      summary: note.summary,
      ...(note.text ? { text: note.text } : {}),
      ...(note.uncertainties?.length ? { uncertainties: note.uncertainties } : {}),
      ...(note.cueText ? { cueText: note.cueText } : {}),
      ...(note.sensorSource ? { sensorSource: note.sensorSource } : {}),
      ...(note.ownerMatch ? { ownerMatch: note.ownerMatch } : {}),
      ...(typeof note.ownerMatchScore === "number" ? { ownerMatchScore: note.ownerMatchScore } : {}),
      ...(note.matchedPersonName ? { matchedPersonName: note.matchedPersonName } : {}),
    };
    fs.appendFileSync(path.join(dir, "notes.jsonl"), `${JSON.stringify(row)}\n`, "utf8");
  } catch (e) {
    console.warn("[眼镜预演·留档] 写入 notes.jsonl 失败：", e instanceof Error ? e.message : e);
  }
}

export async function handleAmbientCameraFrame(
  input: AmbientFrameInput,
  deps: {
    analyze?: (
      imageDataUrl: string,
      opts: {
        scene: CameraAmbientScene;
        trigger: CameraAmbientTriggerKind;
        cueText?: string;
        mandatory?: boolean;
        cameraVia: "pc" | "phone";
        sourceLabel?: string;
        prevSummary?: string;
      },
    ) => Promise<AmbientVisionAnalysis>;
    verifyOwnerFace?: (imageDataUrl: string) => Promise<OwnerFaceVerifyResult>;
    persist?: boolean;
  } = {},
): Promise<AmbientFrameOutcome> {
  ensureNotesLoaded();
  const shouldPersist = deps.persist ?? !deps.analyze;
  const now = input.now ?? Date.now();
  const mandatory = input.mandatory === true || input.trigger === "command";
  const snippet = input.cueText?.trim() || `${TRIGGER_LABEL[input.trigger]}（${input.scene}）`;

  if (privacyOn()) {
    recordAmbientDecision({
      channel: input.via,
      snippet,
      goal: snippet,
      action: "blocked_privacy",
      reason: "隐私模式开着，无感镜头帧已硬拦截",
      trigger: input.trigger,
      mandatory,
      now,
    });
    emitDecisions();
    return { ok: false, surfaced: false, reason: "privacy" };
  }

  if (inExamNow(now)) {
    recordAmbientDecision({
      channel: input.via,
      snippet,
      goal: snippet,
      action: "blocked_privacy",
      reason: "当前处于考试场合，眼镜视觉与镜头抓拍已自动硬拦截",
      trigger: input.trigger,
      mandatory,
      now,
    });
    emitDecisions();
    return { ok: false, surfaced: false, reason: "exam" };
  }

  const archived = shouldPersist ? archiveAmbientFrame(input, now, mandatory) : null;

  if (input.via === "pc" && input.imageDataUrl.startsWith("data:image/")) {
    const comma = input.imageDataUrl.indexOf(",");
    if (comma > 0) {
      const buf = Buffer.from(input.imageDataUrl.slice(comma + 1), "base64");
      void estimateCameraLumaFromBuffer(buf).then((luma) => {
        if (typeof luma === "number") noteCameraAmbientLuma(luma, now);
      }).catch(() => {});
    }
  }

  if (!mandatory && inFlightCount >= MAX_CONCURRENT_AMBIENT) {
    recordAmbientDecision({
      channel: input.via,
      snippet,
      goal: snippet,
      action: "ambient_busy",
      reason: `已有 ${inFlightCount} 帧正在分析中，本帧静默跳过护显卡`,
      trigger: input.trigger,
      now,
    });
    emitDecisions();
    return { ok: false, surfaced: false, reason: "busy" };
  }

  inFlightCount++;
  try {
    const analyzeFn = deps.analyze ?? analyzeAmbientVision;
    const verifyFaceFn = deps.verifyOwnerFace ?? verifyOwnerFace;
    const label = input.sourceLabel || `${input.via === "phone" ? "手机" : "电脑"}眼镜预演·${TRIGGER_LABEL[input.trigger]}`;
    const prevDeskNote = input.scene === "desk" ? recentNotes.find((n) => n.scene === "desk") : undefined;
    const prevSummary = prevDeskNote ? `${prevDeskNote.title}：${prevDeskNote.summary}` : undefined;
    const facePromise: Promise<OwnerFaceVerifyResult | null> =
      input.scene === "desk" && input.via === "pc"
        ? verifyFaceFn(input.imageDataUrl).catch(() => ({ verdict: "unknown" as const, faceCount: 0, reason: "error" }))
        : Promise.resolve(null);
    const [res, faceCheck] = await Promise.all([
      deps.analyze
        ? analyzeFn(input.imageDataUrl, {
            scene: input.scene,
            trigger: input.trigger,
            cueText: input.cueText,
            mandatory,
            cameraVia: input.via,
            sourceLabel: label,
            ...(prevSummary ? { prevSummary } : {}),
          })
        : runTool(
            "screen",
            label,
            () =>
              analyzeFn(input.imageDataUrl, {
                scene: input.scene,
                trigger: input.trigger,
                cueText: input.cueText,
                mandatory,
                cameraVia: input.via,
                sourceLabel: label,
                ...(prevSummary ? { prevSummary } : {}),
              }),
            { source: mandatory ? "manual" : "ambient", summarize: (r) => r.summary || (r.worth ? r.title : "无有效画面") },
          ),
      facePromise,
    ]);
    const ownerMatch = faceCheck?.verdict;
    const ownerMatchScore = faceCheck?.score;
    const matchedPersonName = faceCheck?.matchedPersonName;
    const nonOwnerPresent = ownerMatch === "other" || ownerMatch === "known";
    if (input.via === "pc" && input.scene === "desk" && !res.sensitive && !privacyOn()) {
      const textAll = `${res.title} ${res.summary}`;
      const noFaceDetected = faceCheck?.verdict === "unknown" && faceCheck.faceCount === 0 && faceCheck.reason === "no_clear_face";
      const textSaysSomeoneSeated = /(?:座位前有人|镜头前有人|有人在座|正脸|侧脸|背影|低头|托下巴|趴桌|有人坐|回座|入座)/.test(textAll);
      if (nonOwnerPresent) noteSeatPresence("other", now, "camera_face", matchedPersonName || "陌生人", { knownPerson: ownerMatch === "known" });
      else if (ownerMatch === "owner") noteSeatPresence("owner", now, "camera_face");
      else if (/离开|不在座|空座|无人|空椅/.test(textAll) || (noFaceDetected && !textSaysSomeoneSeated)) {
        noteSeatPresence("empty", now, "camera_desk");
      } else if (DESK_ORDINARY_SEATED_RE.test(textAll)) {
        noteSeatPresence("occupied", now, "camera_desk");
      }
    }
    const nonOwnerJustArrived =
      nonOwnerPresent &&
      (prevDeskNote?.ownerMatch !== ownerMatch || prevDeskNote?.matchedPersonName !== matchedPersonName);

    if (res.sensitive) {
      if (archived?.fullPath) {
        try { fs.rmSync(archived.fullPath, { force: true }); } catch {  }
      }
      recordAmbientDecision({
        channel: input.via,
        snippet,
        goal: snippet,
        action: "blocked_privacy",
        reason: "画面包含敏感隐私内容，已自动丢弃并删除暂存帧，不落盘不推送",
        trigger: input.trigger,
        mandatory,
        now,
      });
      emitDecisions();
      return { ok: true, surfaced: false, reason: "sensitive" };
    }

    const deskHasEvent = input.scene === "desk" ? hasMeaningfulDeskEvent(res.title, res.summary, res.text) : false;
    const deskNoChange =
      input.scene === "desk" &&
      !mandatory &&
      input.trigger !== "speech_cue" &&
      !deskHasEvent &&
      !nonOwnerJustArrived &&
      DESK_NO_CHANGE_RE.test(res.summary);

    if ((!mandatory && !nonOwnerJustArrived && (!res.worth || !res.summary.trim())) || deskNoChange) {
      if (archived?.fullPath) {
        try { fs.rmSync(archived.fullPath, { force: true }); } catch {  }
      }
      recordAmbientDecision({
        channel: input.via,
        snippet,
        goal: res.title || snippet,
        action: "ambient_ignored",
        reason: deskNoChange ? "桌前画面无实质变化（仅普通在座），已静默丢弃不打扰" : "画面模糊或无新增有效信息，已静默丢弃不打扰",
        trigger: input.trigger,
        now,
      });
      emitDecisions();
      return { ok: true, surfaced: false, reason: "low_value" };
    }

    const combined = `${res.title} ${res.summary} ${res.text.slice(0, 120)}`;
    if (!mandatory && !nonOwnerJustArrived && recentNotes.length > 0) {
      const prev = recentNotes[0];
      const sameOrdinaryDeskSeated =
        input.scene === "desk" &&
        input.trigger !== "speech_cue" &&
        input.trigger !== "periodic_check" &&
        prev.scene === "desk" &&
        (prev.ownerMatch ?? "unknown") === (ownerMatch ?? "unknown") &&
        (prev.matchedPersonName ?? "") === (matchedPersonName ?? "") &&
        now - prev.at <= DESK_SEATED_FOLD_WINDOW_MS &&
        !deskHasEvent &&
        !hasMeaningfulDeskEvent(prev.title, prev.summary, prev.text || "") &&
        DESK_ORDINARY_SEATED_RE.test(`${res.title} ${res.summary}`) &&
        DESK_ORDINARY_SEATED_RE.test(`${prev.title} ${prev.summary}`);
      if (sameOrdinaryDeskSeated) {
        if (archived?.fullPath) {
          try { fs.rmSync(archived.fullPath, { force: true }); } catch {  }
        }
        recordAmbientDecision({
          channel: input.via,
          snippet,
          goal: res.title,
          action: "ambient_dedup",
          reason: "仍为同一桌前日常在座状态，已静默折叠不刷屏",
          trigger: input.trigger,
          now,
        });
        emitDecisions();
        return { ok: true, surfaced: false, reason: "dedup" };
      }
      if (now - prev.at <= DEDUP_WINDOW_MS) {
        const prevCombined = `${prev.title} ${prev.summary} ${(prev.text || "").slice(0, 120)}`;
        const sim = ambientTextSimilarity(combined, prevCombined);
        if (sim >= DEDUP_SIM_THRESHOLD) {
          if (archived?.fullPath) {
            try { fs.rmSync(archived.fullPath, { force: true }); } catch {  }
          }
          recordAmbientDecision({
            channel: input.via,
            snippet,
            goal: res.title,
            action: "ambient_dedup",
            reason: `内容与上一条高度重复（相似度 ${Math.round(sim * 100)}%），已静默折叠`,
            trigger: input.trigger,
            now,
          });
          emitDecisions();
          return { ok: true, surfaced: false, reason: "dedup" };
        }
      }
    }

    const noteTitle = ownerMatch === "known" && matchedPersonName
      ? `熟人（${matchedPersonName}）· ${res.title || "桌前有人"}`.slice(0, 28)
      : ownerMatch === "other" && !/非本人|陌生人/.test(res.title)
        ? `非本人 · ${res.title || "桌前有人"}`.slice(0, 28)
        : res.title;
    const noteSummary = ownerMatch === "known" && matchedPersonName
      ? `${res.summary || "镜头前有人在座。"}（本机核验为人物库中的「${matchedPersonName}」，非本人已静默防窥）`.slice(0, 480)
      : ownerMatch === "other"
        ? `${res.summary || "镜头前有人在座。"}（本机核验非本人且未命中人物库，已静默隐藏桌面气泡）`.slice(0, 480)
        : res.summary;

    const note: CameraAmbientNote = {
      id: ++noteSeq,
      at: now,
      via: input.via,
      trigger: input.trigger,
      scene: input.scene,
      mandatory,
      title: noteTitle,
      summary: noteSummary,
      ...(res.text ? { text: res.text } : {}),
      ...(res.uncertainties.length ? { uncertainties: res.uncertainties } : {}),
      ...(input.cueText ? { cueText: input.cueText.slice(0, 100) } : {}),
      ...(input.sensorSource ? { sensorSource: input.sensorSource } : {}),
      ...(ownerMatch ? { ownerMatch } : {}),
      ...(typeof ownerMatchScore === "number" ? { ownerMatchScore } : {}),
      ...(matchedPersonName ? { matchedPersonName } : {}),
      ...(faceCheck && faceCheck.faceCount > 0 ? { faceCount: faceCheck.faceCount } : {}),
      ...(archived ? { frameRef: `${archived.day}/${archived.fname}` } : {}),
    };

    recentNotes.unshift(note);
    if (recentNotes.length > MAX_NOTES) recentNotes.length = MAX_NOTES;
    if (!privacyOn()) {
      const camOthers = detectCameraOthersInScene(note);
      if (camOthers.detected) {
        noteCameraOthersPresent(now + ROOM_PARTICIPANT_TTL_MS, camOthers.reason, now);
        console.log(`[眼镜预演·多人在场] 视觉检测到室内有他人（${camOthers.reason}），90s 内联动对象闸防插嘴`);
      }
      try {
        recordItemsFromVisualObservation({
          title: note.title,
          summary: note.summary,
          text: note.text,
          via: input.via,
          frameRef: note.frameRef,
          nowMs: now,
        });
      } catch {  }
    }
    if (shouldPersist) {
      saveRecentNotes();
      appendAmbientNoteArchive(archived, note, res.providerLabel);
    }

    recordAmbientDecision({
      channel: input.via,
      snippet,
      goal: note.title,
      action: "ambient_surfaced",
      reason: `${mandatory ? "主人强制必看" : TRIGGER_LABEL[input.trigger]}（${res.providerLabel}）→ ${note.title}：${note.summary.slice(0, 42)}`,
      trigger: input.trigger,
      mandatory,
      now,
    });

    outputs.broadcast?.({ type: "camera_ambient_note", payload: note });
    emitDecisions();

    const explicitUserLook = mandatory || input.trigger === "command";
    if (!nonOwnerPresent && explicitUserLook) {
      const bubbleLine = `👓 ${note.title}：${note.summary.slice(0, 96)}${note.summary.length > 96 ? "…" : ""}`;
      outputs.bubble?.(bubbleLine);
    }
    const silentPatrol =
      nonOwnerPresent ||
      (input.scene === "desk" &&
        !explicitUserLook &&
        input.trigger !== "speech_cue" &&
        (input.trigger === "periodic_check" || !deskHasEvent));
    if (!silentPatrol && (explicitUserLook || input.via === "phone")) {
      if (input.via === "phone" || hasActiveAmbientPreview(now).phone || liveWatchSessions().length > 0) {
        pushNoteToPhone(input.phoneId, note);
      }
    }

    if (
      input.via === "phone" &&
      /纸质|表格|签字|单据|票据|盖章|证明|合同|申报|报销|申请表|材料/.test(`${note.title} ${note.summary}`)
    ) {
      try {
        const waiting = findWaitingPhotoAsk();
        if (waiting && !listScanBatchesView().activeBatchId) {
          startScanBatch({
            questId: waiting.questId,
            askId: waiting.askId,
            title: waiting.title,
            spec: waiting.spec,
            windowSec: 90,
          }, now);
        }
      } catch {  }
    }

    console.log(`[眼镜预演·${res.providerLabel}] ${input.via}/${input.trigger}${mandatory ? "/必看" : ""} → ${note.title}：${note.summary.slice(0, 72)}`);
    return { ok: true, surfaced: true, note };
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    console.warn("[眼镜预演] 画面分析失败：", detail);
    recordAmbientDecision({
      channel: input.via,
      snippet,
      goal: "画面分析失败",
      action: "ambient_ignored",
      reason: `画面分析失败：${detail.slice(0, 96)}`,
      trigger: input.trigger,
      mandatory,
      now,
    });
    emitDecisions();
    if (mandatory) {
      const errNote: CameraAmbientNote = {
        id: ++noteSeq,
        at: now,
        via: input.via,
        trigger: input.trigger,
        scene: input.scene,
        mandatory: true,
        title: "没看成这一帧",
        summary: `刚才那一下没能分析成功：${detail}`,
        ...(input.cueText ? { cueText: input.cueText.slice(0, 100) } : {}),
      };
      outputs.broadcast?.({ type: "camera_ambient_note", payload: errNote });
      if (input.via === "phone") pushNoteToPhone(input.phoneId, errNote);
    }
    return { ok: false, surfaced: false, reason: detail };
  } finally {
    inFlightCount = Math.max(0, inFlightCount - 1);
  }
}

export function onAmbientSpeechHeard(
  text: string,
  opts: {
    source: "live_phone" | "live_pc" | "room_voice";
    sceneHint?: string;
    now?: number;
  },
): { pulled: boolean; target?: "pc" | "phone"; scene?: CameraAmbientScene; why?: string } {
  const now = opts.now ?? Date.now();
  if (privacyOn()) return { pulled: false, why: "privacy" };
  if (inExamNow(now)) return { pulled: false, why: "exam" };
  const cue = detectAmbientCameraCue(text, opts.sceneHint);
  if (!cue.matched) return { pulled: false };
  if (now - lastSpeechPullAt < SPEECH_PULL_COOLDOWN_MS) {
    return { pulled: false, why: "cooldown" };
  }

  const active = hasActiveAmbientPreview(now);
  if (!active.phone && !active.pc) {
    return { pulled: false, why: "no_active_preview" };
  }

  const reqId = `amb_${crypto.randomBytes(5).toString("hex")}`;
  const preferPhone = opts.source === "live_phone" ? active.phone : !active.pc && active.phone;

  if (preferPhone || (active.phone && !active.pc)) {
    const firstPhone = [...phonePreviews.values()].sort((a, b) => b.updatedAt - a.updatedAt)[0];
    const scene = firstPhone?.scene && firstPhone.scene !== "auto" ? firstPhone.scene : cue.scene;
    const sent = pushPullToPhone(firstPhone?.phoneId, {
      id: reqId,
      scene,
      cueText: cue.goal,
      trigger: "speech_cue",
    });
    if (sent) {
      lastSpeechPullAt = now;
      console.log(`[眼镜预演·旁听] 手机端拉帧（${cue.why}）：「${cue.goal}」`);
      return { pulled: true, target: "phone", scene, why: cue.why };
    }
  }

  if (active.pc) {
    const firstPc = [...pcPreviews.values()].sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (firstPc && firstPc.socket.readyState === 1) {
      const scene = firstPc.scene !== "auto" ? firstPc.scene : cue.scene;
      send(firstPc.socket, {
        type: "camera_ambient_pull",
        payload: { requestId: reqId, scene, cueText: cue.goal, trigger: "speech_cue" },
      });
      lastSpeechPullAt = now;
      console.log(`[眼镜预演·旁听] 电脑端拉帧（${cue.why}）：「${cue.goal}」`);
      return { pulled: true, target: "pc", scene, why: cue.why };
    }
  }

  return { pulled: false, why: "send_failed" };
}

const SAFE_FRAME_REF_RE = /^\d{4}-\d{2}-\d{2}\/[A-Za-z0-9_.-]+\.(?:jpg|jpeg|png|webp)$/i;

function readSafeAmbientFrame(frameRef: string | undefined): { buf: Buffer; mime: string } | null {
  if (!frameRef || !SAFE_FRAME_REF_RE.test(frameRef)) return null;
  const root = path.resolve(dataPath("ambient-frames"));
  const resolved = path.resolve(root, frameRef);
  if (!resolved.startsWith(root + path.sep) || !fs.existsSync(resolved)) return null;
  try {
    const buf = fs.readFileSync(resolved);
    if (!buf.length) return null;
    const ext = path.extname(resolved).toLowerCase();
    const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
    return { buf, mime };
  } catch {
    return null;
  }
}

export interface LabelAmbientFaceRequest {
  noteId: number;
  action: "stranger" | "known" | "owner";
  personId?: number;
  newName?: string;
}

export interface LabelAmbientFaceOutcome {
  ok: boolean;
  message: string;
  note?: CameraAmbientNote;
}

export async function labelAmbientNotePerson(
  req: LabelAmbientFaceRequest,
  deps: {
    enrollOwner?: typeof enrollOwnerFace;
    saveFace?: (personId: number, buf: Buffer) => Promise<boolean>;
    createPerson?: (name: string) => number;
    lookupPersonLabel?: (personId: number) => string | null;
    persist?: boolean;
  } = {},
): Promise<LabelAmbientFaceOutcome> {
  ensureNotesLoaded();
  const note = recentNotes.find((n) => n.id === req.noteId);
  if (!note) return { ok: false, message: "没找到对应的抓拍卡片，可能已被清理。" };
  const shouldPersist = deps.persist ?? (!deps.enrollOwner && !deps.saveFace && !deps.createPerson);

  if (req.action === "stranger") {
    note.ownerMatch = "other";
    note.labeledAs = "stranger";
    delete note.matchedPersonName;
    if (!/陌生人/.test(note.title)) {
      note.title = `陌生人 · ${note.title.replace(/^(?:非本人|熟人（[^）]+）)\s*·\s*/, "") || "桌前有人"}`.slice(0, 28);
    }
    if (shouldPersist) saveRecentNotes();
    outputs.broadcast?.({ type: "camera_ambient_note", payload: note });
    return { ok: true, message: "已标记为陌生人（不建人物档案，不存陌生人特征）。", note };
  }

  const frame = readSafeAmbientFrame(note.frameRef);

  if (req.action === "owner") {
    if (!frame) return { ok: false, message: "这条卡片没有可用的本地抓拍图，请直接对着镜头点「录入当前镜头为本人」。" };
    const dataUrl = `data:${frame.mime};base64,${frame.buf.toString("base64")}`;
    const enrollFn = deps.enrollOwner ?? enrollOwnerFace;
    const r = await enrollFn(dataUrl);
    if (!r.ok) return { ok: false, message: r.message };
    note.ownerMatch = "owner";
    note.labeledAs = "owner";
    delete note.matchedPersonName;
    note.title = note.title.replace(/^(?:非本人|陌生人|熟人（[^）]+）)\s*·\s*/, "") || "桌前画面感知";
    if (shouldPersist) saveRecentNotes();
    outputs.broadcast?.({ type: "camera_ambient_note", payload: note });
    return { ok: true, message: `已更正为本人并追加样本（${r.status.sampleCount}/5）。`, note };
  }

  let targetId = Number.isInteger(req.personId) && (req.personId ?? 0) > 0 ? req.personId! : 0;
  let targetName = "";
  const lookupLabel = deps.lookupPersonLabel ?? ((id: number) => {
    const row = peopleDb()?.prepare("SELECT label FROM people WHERE id = ? AND is_owner = 0").get(id) as { label?: string } | undefined;
    return row?.label?.trim() || null;
  });

  if (targetId > 0) {
    const found = lookupLabel(targetId);
    if (!found) return { ok: false, message: "人物库里没找到选中的那位人物。" };
    targetName = found;
  } else {
    const cleanName = (req.newName || "").trim().slice(0, 32);
    if (!cleanName) return { ok: false, message: "请选择人物库里的熟人，或输入这位熟人的称呼。" };
    const createFn = deps.createPerson ?? ((label: string) => createOfflinePerson(label, "", "桌前镜头标记"));
    targetId = createFn(cleanName);
    if (targetId <= 0) return { ok: false, message: "新建人物失败，请稍后再试。" };
    targetName = cleanName;
  }

  let faceSaved = false;
  if (frame) {
    const saveFaceFn = deps.saveFace ?? setPersonFace;
    faceSaved = await saveFaceFn(targetId, frame.buf);
    if (faceSaved) {
      invalidateKnownFacesCache();
      if (shouldPersist) scheduleFaceSync();
    }
  }

  note.ownerMatch = "known";
  note.labeledAs = "known";
  note.matchedPersonName = targetName;
  note.title = `熟人（${targetName}）· ${note.title.replace(/^(?:非本人|陌生人|熟人（[^）]+）)\s*·\s*/, "") || "桌前有人"}`.slice(0, 28);
  if (shouldPersist) saveRecentNotes();
  outputs.broadcast?.({ type: "camera_ambient_note", payload: note });
  return {
    ok: true,
    message: faceSaved
      ? `已标记为熟人「${targetName}」，并将该帧写入本机人物库头像，下次坐桌前就能直接认出。`
      : `已将本条记录标记为熟人「${targetName}」（未找到原帧图片，未更新头像）。`,
    note,
  };
}

export function _resetCameraAmbientForTest(opts: { reloadFromDisk?: boolean } = {}): void {
  recentNotes.length = 0;
  pcPreviews.clear();
  consoleCameraSockets.clear();
  externalCameraYields.clear();
  lastAmbientHostError = "";
  phonePreviews.clear();
  noteSeq = 0;
  inFlightCount = 0;
  lastSpeechPullAt = 0;
  outputs = {};
  notesLoadedPath = opts.reloadFromDisk ? null : ambientNotesFile();
}
