import { spawn, type ChildProcess } from "node:child_process";
import { shouldSweepAsGame } from "./sources";
import { classifyGameVoiceMode, type GameVoiceModeVerdict } from "./gameMode";
import { readRoomPresence } from "../perception/roomPresence";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import type { WebSocket } from "ws";
import type { ScreenrecLine, ScreenrecStatus } from "../../shared/protocol";
import { dataPath, resDir } from "../paths";
import { asrFixes, heardAliases } from "../asr";
import { runScreenrecInWorker } from "../recordings";
import { ASR_FIX_ENV } from "../asrFix";
import { ownerAliases } from "../ownerAliases";
import { unifyNames } from "../nameUnify";
import { privacyOn, privacyReported } from "../privacy";
import { clients } from "../state/clients";
import { envState } from "../state/envState";
import { gameSpansOverlap } from "../envAwareness";
import { capturePointerScreen, frameDelta } from "../vision";
import { offerFrame } from "../observed/screenSeen";
import {
  AudioSegmenter, DEFAULT_SENSITIVE, FRAME, KEEP_MS, TRANSCRIPT_KEEP_MS, audioName, expiredFiles, fileEndMs, frameName,
  isSensitiveWindow, PC_WORK_NEAR_MS, pcWorkTalk, recordDecision, shouldSaveFrame, transcriptName, wavBytes, type ClosedSegment, type Piece,
} from "./logic";
import { KIND_LABEL, dominantSource, meetingHeard, sourceLabel, type SoundKind, type SoundSource } from "./sources";
import { sceneNow } from "../state/attentionNow";
import { withBrainPhase, yieldEventLoop } from "../eventLoopWatchdog";

const WORK_TALK_CACHE_MAX = 10_000;
const workTalkKept = new Map<string, boolean>();
const gameSrcCache = new Map<string, boolean>();
let sweepInFlight = false;

const gameKeptFile = () => path.join(screenrecDir(), "game-kept.json");
function gameKeptRanges(): [number, number][] {
  try {
    const j = JSON.parse(fs.readFileSync(gameKeptFile(), "utf8")) as unknown;
    return Array.isArray(j) ? j.filter((r): r is [number, number] => Array.isArray(r) && Number.isFinite(r[0]) && Number.isFinite(r[1])) : [];
  } catch { return []; }
}
export function keepGameRange(fromMs: number, toMs: number, now = Date.now()): void {
  try {
    const list = gameKeptRanges().filter((r) => now - r[1] < TRANSCRIPT_KEEP_MS);
    list.push([fromMs, toMs]);
    const f = gameKeptFile();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(`${f}.tmp`, JSON.stringify(list));
    fs.renameSync(`${f}.tmp`, f);
  } catch (e) { console.warn("[录屏] 记「这片留着」没记成（这片转写会按 1 天删）：", e instanceof Error ? e.message : e); }
}

const SERIOUS_SCENES = new Set(["上课", "开会", "考试"]);
import { HeardActivity, heardLabel } from "./heard";
import type { HeardInput } from "../ownerState";
import { callPurposeNow, contentPurposeNow } from "./callNature";

interface Settings { enabled: boolean; dir: string | null; sensitive: string[] }
const settingsFile = () => dataPath("screenrec-settings.json");

function loadSettings(): Settings {
  try {
    const s = JSON.parse(fs.readFileSync(settingsFile(), "utf8")) as Partial<Settings>;
    return {
      enabled: s.enabled !== false,
      dir: typeof s.dir === "string" && s.dir ? s.dir : null,
      sensitive: Array.isArray(s.sensitive) ? s.sensitive.filter((x) => typeof x === "string") : [...DEFAULT_SENSITIVE],
    };
  } catch { return { enabled: true, dir: null, sensitive: [...DEFAULT_SENSITIVE] }; }
}
let settings = loadSettings();

function saveSettings(): void {
  const f = settingsFile(), tmp = `${f}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2), "utf8");
  fs.renameSync(tmp, f);
}

function defaultDir(): string { return process.env.PARTITA_SCREENREC_DIR || dataPath("screenrec-data"); }
export function screenrecDir(): string { return settings.dir || defaultDir(); }
const audioDir = () => path.join(screenrecDir(), "audio");
const framesDir = () => path.join(screenrecDir(), "frames");
const transcriptsDir = () => path.join(screenrecDir(), "transcripts");
const sourcesDir = () => path.join(screenrecDir(), "sources");
const voiceClipsDir = () => path.join(screenrecDir(), "voice-clips");

export const MEETING_CLIP_KEEP_MS = 3 * 24 * 60 * 60 * 1000;
export const GAME_CLIP_KEEP_MS = 24 * 60 * 60 * 1000;
export const screenrecTranscriptsDir = () => transcriptsDir();
export const screenrecVoiceClipsDir = () => voiceClipsDir();

export function serveScreenrecAudio(req: http.IncomingMessage, res: http.ServerResponse): void {
  const id = new URL(req.url ?? "", "http://x").searchParams.get("id") ?? "";
  if (!/^\d{13}-\d{13}$/.test(id)) { res.statusCode = 404; res.end(); return; }
  const file = path.join(voiceClipsDir(), `${id}.wav`);
  if (!fs.existsSync(file)) { res.statusCode = 404; res.end(); return; }
  const size = fs.statSync(file).size;
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Type", "audio/wav");
  const r = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
  if (r && (r[1] || r[2])) {
    const start = r[1] ? Number(r[1]) : Math.max(0, size - Number(r[2]));
    const end = r[1] && r[2] ? Math.min(Number(r[2]), size - 1) : size - 1;
    if (start > end || start >= size) { res.statusCode = 416; res.setHeader("Content-Range", `bytes */${size}`); res.end(); return; }
    res.statusCode = 206;
    res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
    res.setHeader("Content-Length", String(end - start + 1));
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.setHeader("Content-Length", String(size));
  fs.createReadStream(file).pipe(res);
}

function setDir(dir: string | null): string | undefined {
  if (dir === null || dir.trim() === "") { settings.dir = null; return; }
  const d = dir.trim();
  if (!path.isAbsolute(d)) return "要填完整路径，比如 E:\\录屏";
  try {
    fs.mkdirSync(path.join(d, "audio"), { recursive: true });
    fs.mkdirSync(path.join(d, "frames"), { recursive: true });
    const probe = path.join(d, ".写入测试");
    fs.writeFileSync(probe, "");
    fs.rmSync(probe);
  } catch (e) {
    return `这个位置写不进去：${e instanceof Error ? e.message : e}`;
  }
  settings.dir = path.resolve(d);
}

function petConnected(): boolean { return !!clients.petSocket && clients.petSocket.readyState === 1; }

function decision() {
  return recordDecision({
    enabled: settings.enabled, petConnected: petConnected(),
    privacyReported: privacyReported(), privacyOn: privacyOn(),
  });
}

function sensitiveNow(): boolean {
  return isSensitiveWindow(envState.envLastApp, envState.envTitle, settings.sensitive);
}

const segmenter = new AudioSegmenter();
let loopbackSocket: WebSocket | null = null;
let lastAudioMs: number | null = null;

const sourceTimeline: { atMs: number; list: SoundSource[] }[] = [];
const heard = new HeardActivity();

export function heardInput(now = Date.now()): HeardInput | null {
  const v = heard.view(now);
  if (!v) return null;
  const callPurpose = v.phase === "ongoing" && v.kind === "call"
    ? callPurposeNow(now, v.source, v.fromMs)
    : undefined;
  return {
    phase: v.phase,
    label: heardLabel(v),
    confirmedMeeting: v.confirmedMeeting,
    kind: v.kind,
    source: v.source,
    ...(callPurpose ? { callPurpose } : {}),
    since: v.fromMs,
    updatedAt: v.toMs,
  };
}
const SOURCE_KEEP_MS = 10 * 60 * 1000;

function noteSources(list: unknown, now: number): void {
  if (!Array.isArray(list)) return;
  const clean: SoundSource[] = list
    .filter((x): x is SoundSource => !!x && typeof x.app === "string")
    .map((x) => ({ app: x.app, title: typeof x.title === "string" ? x.title : "", peak: Number(x.peak) || 0 }));
  sourceTimeline.push({ atMs: now, list: clean });
  heard.note(dominantSource([clean]), now);
  while (sourceTimeline.length && now - sourceTimeline[0].atMs > SOURCE_KEEP_MS) sourceTimeline.shift();
}

function sensitiveSourceNow(now = Date.now()): boolean {
  const last = sourceTimeline[sourceTimeline.length - 1];
  return !!last && now - last.atMs < 3000 && last.list.some((s) => isSensitiveWindow(s.app, s.title, settings.sensitive));
}

function sourceOf(startMs: number, endMs: number) {
  return dominantSource(sourceTimeline.filter((x) => x.atMs >= startMs - 1500 && x.atMs <= endMs + 1500).map((x) => x.list));
}

function writeSegments(segs: ClosedSegment[]): void {
  for (const s of segs) {
    try {
      fs.mkdirSync(audioDir(), { recursive: true });
      const found = sourceOf(s.startMs, s.endMs);
      let callPurpose;
      if (found?.kind === "call") {
        const source = sourceLabel(found);
        const call = heardInput(s.endMs);
        const since = call?.phase === "ongoing" && call.source === source ? call.since : s.startMs;
        callPurpose = callPurposeNow(s.endMs, source, since);
      }
      const meetingDisproved = found?.kind === "meeting"
        && (() => {
          const p = contentPurposeNow(s.endMs, sourceLabel(found), s.startMs);
          return p === "game" || p === "casual";
        })();
      const withMeeting = (!meetingDisproved && meetingHeard(sourceTimeline.filter((x) => x.atMs >= s.startMs - 1500 && x.atMs <= s.endMs + 1500).map((x) => x.list)))
        || callPurpose === "meeting"
        || SERIOUS_SCENES.has(sceneNow()?.scene ?? "");
      const gaming = !withMeeting && gameSpansOverlap(envState.gameSpans, s.startMs, s.endMs) >= 0.5;
      const mark = { ...(callPurpose ? { callPurpose } : {}), ...(gaming ? { gaming: true } : {}), ...(withMeeting ? { withMeeting: true } : {}) };
      const src = found ? { ...found, ...mark } : gaming ? { app: "", title: "", kind: "other" as SoundKind, ...mark } : null;
      if (src) {
        fs.mkdirSync(sourcesDir(), { recursive: true });
        const sf = path.join(sourcesDir(), transcriptName(audioName(s)));
        fs.writeFileSync(`${sf}.tmp`, JSON.stringify(src));
        fs.renameSync(`${sf}.tmp`, sf);
      }
      const f = path.join(audioDir(), audioName(s));
      fs.writeFileSync(`${f}.tmp`, wavBytes(s.samples));
      fs.renameSync(`${f}.tmp`, f);
      lastAudioMs = s.endMs;
    } catch (e) {
      console.warn("[录屏] 声音段没存成：", e instanceof Error ? e.message : e);
    }
  }
}

let loopbackTap: ((pcm: Int16Array) => void) | null = null;
export function setLoopbackTap(fn: ((pcm: Int16Array) => void) | null): void { loopbackTap = fn; }

export function onLoopbackSocket(socket: WebSocket): void {
  if (loopbackSocket && loopbackSocket !== socket) loopbackSocket.close();
  loopbackSocket = socket;
  console.log("[录屏] 电脑声音接上了");
  socket.on("message", (raw: Buffer, isBinary: boolean) => {
    if (!isBinary) {
      if (!decision().on) return;
      try {
        const m = JSON.parse(raw.toString("utf8")) as { type?: string; list?: unknown };
        if (m.type === "sources") noteSources(m.list, Date.now());
      } catch {  }
      return;
    }
    if (raw.length < 2 || raw.length % 2) return;
    if (!decision().on || sensitiveNow() || sensitiveSourceNow()) { segmenter.drop(); return; }
    const pcm = new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
    const self = clients.floorProbe?.() === "pet";
    if (!self) { try { loopbackTap?.(pcm); } catch {  } }
    writeSegments(segmenter.push(pcm, Date.now(), self));
  });
  socket.on("close", () => {
    if (loopbackSocket === socket) { loopbackSocket = null; console.log("[录屏] 电脑声音断开"); }
    if (decision().on) writeSegments(segmenter.tick(Number.MAX_SAFE_INTEGER));
    else segmenter.drop();
  });
}

let lastFrameFp: Uint8Array | null = null;
let lastFrameMs = 0;
let frameBusy = false;

export function screenrecWantsFingerprint(): boolean { return decision().on && !sensitiveNow(); }

export async function screenrecOfferFrame(fp: Uint8Array): Promise<void> {
  if (frameBusy) return;
  const now = Date.now();
  if (!shouldSaveFrame(frameDelta(lastFrameFp, fp), now, lastFrameMs)) return;
  frameBusy = true;
  try {
    const shot = await capturePointerScreen({ maxEdge: FRAME.MAX_EDGE });
    if (!screenrecWantsFingerprint()) return;
    const b64 = shot.imageDataUrl.replace(/^data:image\/\w+;base64,/, "");
    fs.mkdirSync(framesDir(), { recursive: true });
    const file = path.join(framesDir(), frameName(now));
    fs.writeFileSync(file, Buffer.from(b64, "base64"));
    lastFrameFp = fp; lastFrameMs = now;
    offerFrame({ file, atMs: now, app: envState.envLastApp.replace(/\.exe$/i, ""), title: envState.envTitle,
      category: envState.envRawCategory, categorySince: envState.envRawSince });
  } catch (e) {
    console.warn("[录屏] 截图没存成（忽略）：", e instanceof Error ? e.message : e);
  } finally { frameBusy = false; }
}

function parseStemStartMs(name: string): number {
  const dash = name.indexOf("-");
  const raw = dash >= 0 ? name.slice(0, dash) : name.replace(/\.(wav|json)$/, "");
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function lowerBoundByStart(sorted: readonly { name: string; startMs: number }[], targetMs: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].startMs < targetMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

async function sweepAsync(now = Date.now()): Promise<number> {
  if (sweepInFlight) return 0;
  sweepInFlight = true;
  return withBrainPhase("screenrec:sweep", async () => {
    let n = 0;
    let sliceStart = Date.now();
    const maybeYield = async () => {
      if (Date.now() - sliceStart >= 8) {
        await yieldEventLoop();
        sliceStart = Date.now();
      }
    };
    const fsp = fs.promises;
    try {
      for (const [d, keep] of [[audioDir(), KEEP_MS], [framesDir(), KEEP_MS], [voiceClipsDir(), MEETING_CLIP_KEEP_MS], [transcriptsDir(), TRANSCRIPT_KEEP_MS], [sourcesDir(), TRANSCRIPT_KEEP_MS]] as const) {
        let names: string[] = [];
        try { names = await fsp.readdir(d); } catch { continue; }
        await maybeYield();
        for (const f of expiredFiles(names, now, keep)) {
          try { await fsp.rm(path.join(d, f), { force: true }); n++; } catch {  }
          const stem = f.replace(/\.(wav|json)$/, "");
          workTalkKept.delete(stem);
          gameSrcCache.delete(stem);
          await maybeYield();
        }
        await maybeYield();
      }
      const gameSrc = async (stem: string): Promise<boolean> => {
        const cached = gameSrcCache.get(stem);
        if (cached !== undefined) return cached;
        let isGame = false;
        try {
          const raw = await fsp.readFile(path.join(sourcesDir(), `${stem}.json`), "utf8");
          const s = JSON.parse(raw) as {
            gaming?: boolean; kind?: string; app?: string; title?: string; withMeeting?: boolean; callPurpose?: string;
          };
          isGame = shouldSweepAsGame(s);
        } catch {
          isGame = false;
        }
        if (gameSrcCache.size >= WORK_TALK_CACHE_MAX) {
          const oldest = gameSrcCache.keys().next().value;
          if (oldest !== undefined) gameSrcCache.delete(oldest);
        }
        gameSrcCache.set(stem, isGame);
        return isGame;
      };
      const kept = gameKeptRanges();
      const inKept = (stem: string): boolean => {
        const [a, b] = stem.split("-").map(Number);
        return kept.some(([x, y]) => a <= y + 60_000 && b >= x - 60_000);
      };
      let sortedTranscripts: { name: string; startMs: number }[] | null = null;
      const transcriptSet = new Set<string>();
      let transcriptSetReady = false;
      const transcriptCache = new Map<string, { app: string; text: string } | null>();
      const readT = async (name: string): Promise<{ app: string; text: string } | null> => {
        if (transcriptCache.has(name)) return transcriptCache.get(name)!;
        let parsed: { app: string; text: string } | null = null;
        try {
          const raw = await fsp.readFile(path.join(transcriptsDir(), name), "utf8");
          const t = JSON.parse(raw) as { pieces?: { text?: unknown }[]; source?: { app?: string } };
          parsed = { app: t.source?.app ?? "", text: (t.pieces ?? []).map((p) => (typeof p.text === "string" ? p.text : "")).join("") };
        } catch { parsed = null; }
        if (transcriptCache.size < 400) transcriptCache.set(name, parsed);
        return parsed;
      };
      const ensureSortedTranscripts = async () => {
        if (sortedTranscripts) return sortedTranscripts;
        let names: string[] = [];
        try { names = await fsp.readdir(transcriptsDir()); } catch { names = []; }
        await maybeYield();
        transcriptSet.clear();
        for (const name of names) transcriptSet.add(name);
        transcriptSetReady = true;
        sortedTranscripts = names
          .filter((name) => name.endsWith(".json"))
          .map((name) => ({ name, startMs: parseStemStartMs(name) }))
          .sort((a, b) => a.startMs - b.startMs);
        await maybeYield();
        return sortedTranscripts;
      };
      const hasWork = async (stem: string): Promise<boolean> => {
        const known = workTalkKept.get(stem);
        if (known !== undefined) return known;
        const me = await readT(`${stem}.json`);
        if (!me) return false;
        const at = parseStemStartMs(stem);
        const list = await ensureSortedTranscripts();
        const lo = lowerBoundByStart(list, at - PC_WORK_NEAR_MS);
        const parts: string[] = [];
        for (let idx = lo; idx < list.length && list[idx].startMs <= at + PC_WORK_NEAR_MS; idx++) {
          const item = await readT(list[idx].name);
          if (item && item.app === me.app) parts.push(item.text);
          await maybeYield();
        }
        const keep = pcWorkTalk(parts.join(""));
        if (workTalkKept.size >= WORK_TALK_CACHE_MAX) {
          const oldest = workTalkKept.keys().next().value;
          if (oldest !== undefined) workTalkKept.delete(oldest);
        }
        workTalkKept.set(stem, keep);
        if (keep) console.log(`[录屏] 打游戏时录的「${stem}」那一片像在说正事，转写照普通的留着`);
        return keep;
      };
      for (const d of [voiceClipsDir(), transcriptsDir(), sourcesDir()]) {
        let names: string[] = [];
        try { names = await fsp.readdir(d); } catch { continue; }
        await maybeYield();
        const old = expiredFiles(names, now, GAME_CLIP_KEEP_MS);
        if (d === sourcesDir() && old.length && !transcriptSetReady) {
          await ensureSortedTranscripts();
        }
        for (const f of old) {
          await maybeYield();
          const stem = f.replace(/\.(wav|json)$/, "");
          if (!(await gameSrc(stem))) continue;
          if (d === transcriptsDir() && (inKept(stem) || await hasWork(stem))) continue;
          if (d === sourcesDir() && transcriptSet.has(`${stem}.json`)) continue;
          try {
            await fsp.rm(path.join(d, f), { force: true });
            n++;
            if (d === transcriptsDir()) transcriptSet.delete(f);
          } catch {  }
          if (d !== transcriptsDir()) gameSrcCache.delete(stem);
        }
      }
      if (n) console.log(`[录屏] 滚动删掉 ${n} 个过期文件（声音 / 截图 6 小时，会议试听 3 天，打游戏时的 1 天，转写 90 天）`);
      return n;
    } finally {
      sweepInFlight = false;
    }
  });
}

const WORKER_CHECK_MS = 30_000;
let worker: ChildProcess | null = null;
let sharedWorkerBusy = false;

function workerCommand(): string[] | null {
  const packaged = path.join(path.dirname(process.argv[1] ?? ""), "transcribeWorker.mjs");
  if (fs.existsSync(packaged)) return [packaged];
  const tsx = path.join(resDir(), "..", "node_modules", "tsx", "dist", "cli.mjs");
  const script = path.join(resDir(), "screenrec", "transcribeWorker.ts");
  if (fs.existsSync(tsx) && fs.existsSync(script)) return [tsx, script];
  return null;
}

function pendingAudio(): number {
  try {
    return fs.readdirSync(audioDir())
      .filter((n) => /^\d{13}-\d{13}\.wav$/.test(n) && !fs.existsSync(path.join(transcriptsDir(), transcriptName(n)))).length;
  } catch { return 0; }
}

function kickWorker(): void {
  if (worker || sharedWorkerBusy || (clients.floorProbe?.() ?? "idle") !== "idle" || !pendingAudio()) return;
  const shared = runScreenrecInWorker({
    audioDir: audioDir(),
    outDir: transcriptsDir(),
    srcDir: sourcesDir(),
    clipsDir: voiceClipsDir(),
    names: heardAliases(),
    fixes: asrFixes(),
  });
  if (shared) {
    sharedWorkerBusy = true;
    onChange?.(screenrecStatus());
    void shared.finally(() => {
      sharedWorkerBusy = false;
      onChange?.(screenrecStatus());
    });
    return;
  }
  const cmd = workerCommand();
  if (!cmd) return;
  const child = spawn(process.execPath, [...cmd, audioDir(), transcriptsDir(), sourcesDir(), voiceClipsDir()], {
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      PARTITA_NAME_TABLE: JSON.stringify(heardAliases()),
      [ASR_FIX_ENV]: JSON.stringify(asrFixes()),
      PARTITA_OFFLINE_ASR_THREADS: process.env.PARTITA_OFFLINE_ASR_THREADS ?? "2",
    },
  });
  try { if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {  }
  worker = child;
  let stderr = "";
  child.stdout?.resume();
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (c: string) => { stderr = (stderr + c).slice(-2000); });
  child.on("close", (code) => {
    worker = null;
    if (code !== 0) console.warn(`[录屏] 转文字的子进程退出码 ${code}：${stderr.trim().split(/\r?\n/).pop() ?? ""}`);
    onChange?.(screenrecStatus());
  });
  onChange?.(screenrecStatus());
}

export function recentScreenrecLines(limit = 200): ScreenrecLine[] {
  let names: string[] = [];
  try { names = fs.readdirSync(transcriptsDir()).filter((n) => fileEndMs(n) !== null && n.endsWith(".json")).sort().reverse(); } catch { return []; }
  const out: ScreenrecLine[] = [];
  for (const n of names) {
    try {
      const f = JSON.parse(fs.readFileSync(path.join(transcriptsDir(), n), "utf8")) as { pieces?: { atMs: number; text: string; event: string; raw?: string; unsure?: boolean }[]; error?: string; source?: { app: string; title: string; kind: string } };
      const k = (f.source?.kind ?? "other") as SoundKind;
      const label = (f as { self?: boolean }).self ? "" : f.source ? `${KIND_LABEL[k] ?? ""}·${sourceLabel({ app: f.source.app, title: f.source.title, kind: k })}` : "";
      for (const p of [...(f.pieces ?? [])].reverse()) {
        if (!p.text) continue;
        out.push({ at: new Date(p.atMs).toISOString(), text: p.text, music: /BGM/i.test(p.event), source: label, ...(p.raw ? { raw: p.raw, unsure: !!p.unsure } : {}), ...((p as { self?: boolean }).self ? { self: true } : {}) });
        if (out.length >= limit) return out;
      }
    } catch {  }
  }
  return out;
}

export function screenrecStatus(): ScreenrecStatus {
  const d = decision();
  const count = (dir: string) => {
    let n = 0, bytes = 0, last: number | null = null;
    try {
      for (const f of fs.readdirSync(dir)) {
        const end = fileEndMs(f);
        if (end === null) continue;
        n++; bytes += fs.statSync(path.join(dir, f)).size;
        if (last === null || end > last) last = end;
      }
    } catch {  }
    return { n, bytes, last };
  };
  const a = count(audioDir()), f = count(framesDir()), tr = count(transcriptsDir());
  const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
  const sens = sensitiveNow();
  return {
    enabled: settings.enabled,
    recording: d.on && !sens,
    why: d.on && sens ? "前台是敏感窗口，暂时没录" : d.why,
    dir: screenrecDir(),
    dirIsDefault: settings.dir === null,
    keepHours: KEEP_MS / 3_600_000,
    transcriptKeepDays: TRANSCRIPT_KEEP_MS / 86_400_000,
    audioSegments: a.n,
    frames: f.n,
    transcripts: tr.n,
    transcribing: !!worker || sharedWorkerBusy,
    bytes: a.bytes + f.bytes + tr.bytes,
    lastAudioAt: iso(a.last ?? lastAudioMs),
    lastFrameAt: iso(f.last),
    audioLive: !!loopbackSocket,
    sensitive: [...settings.sensitive],
    sensitiveNow: sens,
    heard: heardInput()?.label ?? "",
  };
}

export function setScreenrec(p: { enabled?: boolean; dir?: string | null; sensitive?: string[] }): string | undefined {
  if (p.dir !== undefined) { const err = setDir(p.dir); if (err) return err; }
  if (typeof p.enabled === "boolean") settings.enabled = p.enabled;
  if (Array.isArray(p.sensitive)) settings.sensitive = p.sensitive.map((s) => String(s).trim()).filter(Boolean).slice(0, 100);
  try { saveSettings(); } catch (e) { return `设置没存上：${e instanceof Error ? e.message : e}`; }
  tick();
}

let told: boolean | null = null;
let toldSocket: WebSocket | null = null;
let onChange: ((s: ScreenrecStatus) => void) | null = null;

function tick(): void {
  const on = decision().on;
  if (!on) { segmenter.drop(); heard.reset(); }
  else writeSegments(segmenter.tick(Date.now()));
  const pet = clients.petSocket;
  if (pet && pet.readyState === 1 && (on !== told || pet !== toldSocket)) {
    pet.send(JSON.stringify({ type: "screenrec_capture", payload: { on } }));
    const changed = on !== told;
    told = on; toldSocket = pet;
    if (changed) {
      console.log(`[录屏] ${on ? "开始录" : `停了（${decision().why}）`}`);
      onChange?.(screenrecStatus());
    }
  } else if (!pet) { told = null; toldSocket = null; }
}

export function startScreenrec(opts: { onStatusChange: (s: ScreenrecStatus) => void }): void {
  onChange = opts.onStatusChange;
  ownerAliases();
  setInterval(tick, 1000).unref?.();
  setTimeout(() => { void sweepAsync(); }, 18_000).unref?.();
  setInterval(kickWorker, WORKER_CHECK_MS).unref?.();
  setInterval(() => { void sweepAsync(); }, 10 * 60 * 1000).unref?.();
  console.log(`[录屏] 目录：${screenrecDir()}（${settings.enabled ? "开关开着" : "开关关着"}）`);
}

export function screenrecPieces(sinceMs = Date.now() - KEEP_MS): Piece[] {
  const out: Piece[] = [];
  let names: string[] = [];
  try { names = fs.readdirSync(transcriptsDir()).filter((n) => n.endsWith(".json") && (fileEndMs(n) ?? 0) >= sinceMs); } catch { return out; }
  for (const n of names) {
    try {
      const f = JSON.parse(fs.readFileSync(path.join(transcriptsDir(), n), "utf8")) as { pieces?: Piece[]; source?: Piece["source"] };
      const source = f.source && typeof f.source.app === "string" ? f.source : undefined;
      for (const p of f.pieces ?? []) if (typeof p.atMs === "number" && typeof p.text === "string") out.push({ atMs: p.atMs, text: p.text, event: String(p.event ?? ""), ...(source ? { source } : {}), ...(p.self ? { self: true } : {}) });
    } catch {  }
  }
  return out.sort((a, b) => a.atMs - b.atMs);
}

let mentionedHeardSince = 0;
export function heardMentioned(since: number): boolean { return mentionedHeardSince === since; }
export function markHeardMentioned(since: number): void { mentionedHeardSince = since; }

export function meetingSoundingNow(now = Date.now()): boolean { return heard.meetingSounding(now); }

export function hasFreshAudioMeter(now = Date.now()): boolean {
  const last = sourceTimeline[sourceTimeline.length - 1];
  return Boolean(last && now - last.atMs <= 10_000);
}

export function recentSoundingApps(windowMs = 90_000, now = Date.now()): string[] {
  const apps = new Set<string>();
  for (let i = sourceTimeline.length - 1; i >= 0; i--) {
    const entry = sourceTimeline[i];
    if (now - entry.atMs > windowMs) break;
    for (const s of entry.list) {
      if (s.peak > 0 && s.app) apps.add(s.app);
    }
  }
  return [...apps];
}

export function meetingSceneSourceNow(now = Date.now()): string {
  return heard.meetingSceneSource(
    now,
    (source, since) => callPurposeNow(now, source, since) === "meeting",
    (source, since) => {
      const p = contentPurposeNow(now, source, since);
      return p === "game" || p === "casual";
    },
  );
}

export function endedMeeting(h: HeardInput | null): h is HeardInput {
  return h?.phase === "ended" && (h.kind === "meeting" || (h.kind === "call" && h.confirmedMeeting === true));
}

export function pendingAudioBefore(ms: number, sinceMs = 0): number {
  try {
    return fs.readdirSync(audioDir()).filter((n) => {
      const m = /^(\d{13})-(\d{13})\.wav$/.exec(n);
      return !!m && Number(m[1]) < ms && Number(m[2]) >= sinceMs && !fs.existsSync(path.join(transcriptsDir(), transcriptName(n)));
    }).length;
  } catch { return 0; }
}

export function noteOwnerLine(text: string, atMs = Date.now()): boolean {
  const t = text.trim();
  if (t.length < 2 || !decision().on || sensitiveNow()) return false;
  const u = unifyNames(t, heardAliases());
  const hv = heardInput(atMs);
  try {
    fs.mkdirSync(transcriptsDir(), { recursive: true });
    const f = path.join(transcriptsDir(), `${atMs}-${atMs + 1}.json`);
    fs.writeFileSync(`${f}.tmp`, JSON.stringify({
      startMs: atMs, endMs: atMs + 1, self: true,
      pieces: [{ atMs, text: u.text, event: "<|Speech|>", self: true, ...(u.hits.length ? { raw: t } : {}) }],
      ...(hv?.source ? { source: { app: "mic", title: hv.source, kind: hv.kind } } : {}),
    }));
    fs.renameSync(`${f}.tmp`, f);
    return true;
  } catch (e) {
    console.warn("[录屏] 主人的话没记上：", e instanceof Error ? e.message : e);
    return false;
  }
}

export function casualCallNow(now = Date.now()): boolean {
  const info = heard.soundingInfo(now);
  const h = heardInput(now);
  const activeCall = h?.phase === "ongoing" && h.kind === "call"
    ? { source: h.source ?? "", since: h.since }
    : info?.kind === "call"
      ? { source: info.source, since: info.since }
      : null;
  if (activeCall) {
    const purpose = callPurposeNow(now, activeCall.source, activeCall.since);
    return purpose === "game" || purpose === "casual";
  }
  if (info?.kind === "meeting") {
    const p = contentPurposeNow(now, info.source, info.since);
    return p === "game" || p === "casual";
  }
  return false;
}

export function activeGameCall(now: number): boolean {
  const h = heardInput(now);
  return h?.phase === "ongoing" && h.kind === "call" && (h.callPurpose ?? callPurposeNow(now, h.source ?? "", h.since)) === "game";
}

export function activeMeetingCall(now = Date.now()): boolean {
  const h = heardInput(now);
  return h?.phase === "ongoing" && (
    (h.kind === "meeting" && !casualCallNow(now))
    || (h.kind === "call" && (h.callPurpose ?? callPurposeNow(now, h.source ?? "", h.since)) === "meeting")
  );
}

export function inMeetingNow(now = Date.now()): boolean {
  const h = heardInput(now);
  return meetingSoundingNow(now) || (!!h && h.phase === "ongoing" && (h.kind === "meeting" || h.kind === "call"));
}

export function currentGameVoiceMode(
  now = Date.now(),
  opts: { inGame?: boolean; recentOwnerText?: string; recentOwnerUtterances?: number } = {},
): GameVoiceModeVerdict {
  const inGame = opts.inGame ?? (envState.envCategory === "打游戏" || envState.envRawCategory === "打游戏");
  if (!inGame) return { mode: "none", why: "未在打游戏" };
  const externalCallActive = inMeetingNow(now) || activeGameCall(now);
  const recentGameAudioText = (() => {
    try {
      return recentScreenrecLines(20)
        .filter((l) => !l.self && !l.music && now - Date.parse(l.at) <= 2 * 60_000)
        .map((l) => l.text)
        .join(" ")
        .slice(0, 400);
    } catch { return ""; }
  })();
  const roomPartnerTalking = (() => {
    try { return readRoomPresence(now).participants.length > 0; } catch { return false; }
  })();
  return classifyGameVoiceMode({
    inGame,
    externalCallActive,
    gameApp: envState.envLastApp || envState.envTitle || "",
    recentGameAudioText,
    recentOwnerText: opts.recentOwnerText,
    recentOwnerUtterances: opts.recentOwnerUtterances,
    roomPartnerTalking,
  });
}
