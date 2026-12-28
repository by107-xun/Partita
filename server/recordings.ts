import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type http from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import Database from "better-sqlite3";
import type { RecordingLine, RecordingState, RecordingTranscriptView, RecordingView } from "../shared/protocol";
import { dataDir, resDir } from "./paths";
import { asrFixes } from "./asr";
import { isRealtimeAsrBusy } from "./asr-offline";
import { asrSettings, finalizeRoute } from "./asrCloud";
import { allowedOrigin, isLoopback } from "./access";
import { resolveRecordingClock } from "./voice/recordingClock";
import { isSpeakersReliable } from "./voice/relabel";
import { cosine } from "./vecMath";
import { yieldEventLoop } from "./eventLoopWatchdog";

export const AUDIO_EXTS = [".wav", ".m4a", ".mp3", ".aac", ".flac", ".ogg", ".opus", ".amr", ".awb", ".3gp", ".3gpp", ".wma", ".mp4"];
export const MAX_RECORDING_BYTES = 2 * 1024 ** 3;

const dir = (): string => { const d = path.join(dataDir(), "recordings"); fs.mkdirSync(d, { recursive: true }); return d; };

export function newRecordingId(rand: () => number = Math.random): string {
  let s = "";
  for (let i = 0; i < 8; i++) s += String.fromCharCode(97 + Math.floor(rand() * 26));
  return s;
}

export function safeRecordingName(raw: unknown): string {
  const base = path.basename(String(raw ?? "").replace(/\\/g, "/"));
  const clean = base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "").trim().slice(0, 120);
  return clean || "录音";
}

export { allowedOrigin, isLoopback } from "./access";

export function progressOf(line: string): number | null {
  const m = /^@@progress (\w+) (\d+) (\d+)/.exec(line.trim());
  if (!m) return null;
  const done = Number(m[2]), total = Math.max(1, Number(m[3]));
  if (m[1] === "diarize") return done >= total ? 0.1 : 0.02;
  if (m[1] === "recognize") return 0.1 + 0.9 * Math.min(1, done / total);
  if (m[1] === "done") return 1;
  return null;
}

export function friendlyError(stderr: string, code: number | null): string {
  if (/离线模型没就绪/.test(stderr)) return "离线识别模型没装（SenseVoice），装好了才能转";
  if (/ffmpeg/i.test(stderr)) return "这个格式要 ffmpeg 才能解码，本机没找到 ffmpeg（或者换成 wav 再拖进来）";
  const last = stderr.trim().split(/\r?\n/).filter(Boolean).pop();
  return last ? `转写出错：${last.slice(0, 120)}` : `转写出错（退出码 ${code ?? "未知"}）`;
}

interface JsonlRow { from: number; to: number; at: string; speaker: string; who: string; text: string; voiceprint?: number[] | null }

export function backfillShortSpeakers(
  rows: readonly JsonlRow[],
  minSim = 0.42,
  minMargin = 0.12,
): string[] {
  const buckets = new Map<string, number[][]>();
  for (const r of rows) {
    if (!r.speaker || !Array.isArray(r.voiceprint) || !r.voiceprint.length) continue;
    let list = buckets.get(r.speaker);
    if (!list) { list = []; buckets.set(r.speaker, list); }
    list.push(r.voiceprint);
  }
  if (buckets.size < 2) return rows.map((r) => r.speaker || "");
  const centroids: Array<{ spk: string; vec: number[] }> = [];
  for (const [spk, vs] of buckets) {
    const dim = vs[0].length;
    const sum = new Array<number>(dim).fill(0);
    for (const v of vs) {
      if (v.length !== dim) continue;
      for (let i = 0; i < dim; i++) sum[i] += v[i];
    }
    const norm = Math.hypot(...sum);
    if (norm > 0) centroids.push({ spk, vec: sum.map((x) => x / norm) });
  }
  if (centroids.length < 2) return rows.map((r) => r.speaker || "");
  return rows.map((r) => {
    if (r.speaker) return r.speaker;
    const vp = r.voiceprint;
    if (!Array.isArray(vp) || vp.length !== centroids[0].vec.length) return "";
    let bestSpk = "", bestSim = -2, secondSim = -2;
    for (const c of centroids) {
      const sim = cosine(vp, c.vec);
      if (sim > bestSim) { secondSim = bestSim; bestSim = sim; bestSpk = c.spk; }
      else if (sim > secondSim) { secondSim = sim; }
    }
    return bestSim >= minSim && bestSim - secondSim >= minMargin ? bestSpk : "";
  });
}

export function formatSpeakerLabel(speaker: string): string {
  const m = /^spk(\d+)$/i.exec((speaker || "").trim());
  return m ? `第${Number(m[1]) + 1}个人` : (speaker || "");
}

export function transcriptView(id: string, rows: readonly JsonlRow[]): RecordingTranscriptView {
  const rawSpeakers = rows.map((r) => r.speaker || "");
  const reliable = isSpeakersReliable(rawSpeakers);
  const resolved = reliable ? backfillShortSpeakers(rows) : rawSpeakers;
  const lines: RecordingLine[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r.text || r.text === "（没识别出内容）") continue;
    lines.push({ at: r.at, from: r.from, text: r.text, isOwner: r.who === "主人", speaker: reliable ? resolved[i] : "" });
  }
  return {
    id, lines, speakersReliable: reliable,
    ownerLines: lines.filter((l) => l.isOwner).length,
    durationSec: rows.length ? Math.max(...rows.map((r) => r.to)) : 0,
  };
}

const settingsPath = () => path.join(dataDir(), "recording-settings.json");

export function isFfmpegPath(p: string): boolean {
  return /^ffmpeg(\.exe)?$/i.test(path.basename(p)) && fs.existsSync(p);
}

export function findFfmpeg(): { path: string; from: "setting" | "env" | "path" | "common" } | null {
  try {
    const s = JSON.parse(fs.readFileSync(settingsPath(), "utf8")) as { ffmpeg?: string };
    if (s.ffmpeg && isFfmpegPath(s.ffmpeg)) return { path: s.ffmpeg, from: "setting" };
  } catch {  }
  const env = process.env.PARTITA_FFMPEG;
  if (env && isFfmpegPath(env)) return { path: env, from: "env" };
  for (const d of (process.env.PATH ?? "").split(path.delimiter)) {
    const p = path.join(d, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
    if (d && isFfmpegPath(p)) return { path: p, from: "path" };
  }
  const pf = process.env.ProgramFiles ?? "C:\\Program Files";
  const common = [
    path.join(pf, "ffmpeg", "bin", "ffmpeg.exe"), "C:\\ffmpeg\\bin\\ffmpeg.exe",
    path.join(process.env.LOCALAPPDATA ?? "", "Microsoft", "WinGet", "Links", "ffmpeg.exe"),
    path.join(process.env.USERPROFILE ?? "", "scoop", "shims", "ffmpeg.exe"),
    "C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe",
  ];
  for (const p of common) if (isFfmpegPath(p)) return { path: p, from: "common" };
  return null;
}

export function setFfmpegPath(p: string): boolean {
  const clean = String(p || "").trim().replace(/^"|"$/g, "");
  if (!isFfmpegPath(clean)) return false;
  fs.writeFileSync(settingsPath(), JSON.stringify({ ffmpeg: clean }, null, 1), "utf8");
  for (const m of allMetas()) {
    if (m.state === "error" && /ffmpeg/.test(m.error ?? "")) writeMeta({ ...m, state: "queued", error: undefined });
  }
  notify(); kick();
  return true;
}

export function retryRecording(id: string): boolean {
  const m = /^[a-z]{8}$/.test(id) ? readMeta(id) : null;
  if (!m || m.state !== "error") return false;
  writeMeta({ ...m, state: "queued", progress: null, error: undefined });
  notify(); kick();
  return true;
}

export type RecordingDeviceKind = "phone" | "watch";
interface Meta extends RecordingView { file: string; givenAt?: string; origin?: "phone" | "help"; deviceKind?: RecordingDeviceKind; helpOut?: string; audioGone?: boolean; noDiarize?: boolean; fixedClusters?: number }

const metaPath = (id: string) => path.join(dir(), `${id}.json`);
const jsonlOf = (m: Meta) => `${path.join(path.dirname(m.file), path.basename(m.file, path.extname(m.file)))}_转写.jsonl`;

interface MetaStore {
  dir: string;
  byId: Map<string, Meta>;
  db: Database.Database | null;
  upsert: Database.Statement<[string, string]> | null;
  remove: Database.Statement<[string]> | null;
}
let metaCache: MetaStore | null = null;

function closeMetaStore(): void {
  if (metaCache?.db) {
    try { metaCache.db.close(); } catch {  }
  }
  metaCache = null;
}

export function closeRecordingsMetaForTest(): void {
  closeMetaStore();
}

function loadLegacyJsonDir(d: string): Map<string, Meta> {
  const byId = new Map<string, Meta>();
  for (const f of fs.readdirSync(d)) {
    if (!/^[a-z]{8}\.json$/.test(f)) continue;
    try { const m = JSON.parse(fs.readFileSync(path.join(d, f), "utf8")) as Meta; byId.set(f.slice(0, 8), m); } catch {  }
  }
  return byId;
}

function openMetaStore(d: string): MetaStore {
  const byId = new Map<string, Meta>();
  try {
    const db = new Database(path.join(d, "meta.db"));
    db.pragma("journal_mode = WAL");
    db.pragma("busy_timeout = 3000");
    db.exec(`
      CREATE TABLE IF NOT EXISTS recording_meta (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS meta_state (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL
      );
    `);
    const upsert = db.prepare<[string, string]>("INSERT OR REPLACE INTO recording_meta (id, json) VALUES (?, ?)");
    const remove = db.prepare<[string]>("DELETE FROM recording_meta WHERE id = ?");
    const migrated = db.prepare("SELECT v FROM meta_state WHERE k = 'migrated_json'").get() as { v: string } | undefined;
    if (migrated?.v !== "1") {
      const t0 = Date.now();
      const legacy = loadLegacyJsonDir(d);
      const insertIgnore = db.prepare<[string, string]>("INSERT OR IGNORE INTO recording_meta (id, json) VALUES (?, ?)");
      const markDone = db.prepare("INSERT OR REPLACE INTO meta_state (k, v) VALUES ('migrated_json', '1')");
      db.transaction(() => {
        for (const [id, m] of legacy) insertIgnore.run(id, JSON.stringify(m));
        markDone.run();
      })();
      if (legacy.size > 0) {
        console.log(`[录音] 已将 ${legacy.size} 条历史说明迁入 meta.db（耗时 ${Date.now() - t0} ms，后续启动秒开）`);
      }
    }
    const rows = db.prepare("SELECT id, json FROM recording_meta").all() as { id: string; json: string }[];
    for (const r of rows) {
      try { byId.set(r.id, JSON.parse(r.json) as Meta); } catch {  }
    }
    return { dir: d, byId, db, upsert, remove };
  } catch (e) {
    console.warn("[录音] meta.db 打开失败，回退逐个读 .json：", e instanceof Error ? e.message : e);
    return { dir: d, byId: loadLegacyJsonDir(d), db: null, upsert: null, remove: null };
  }
}

function store(): MetaStore {
  const d = dir();
  if (metaCache?.dir !== d) {
    closeMetaStore();
    metaCache = openMetaStore(d);
  }
  return metaCache;
}

function metas(): Map<string, Meta> {
  return store().byId;
}
const readMeta = (id: string): Meta | null => { const m = metas().get(id); return m ? { ...m } : null; };
const writeMeta = (m: Meta) => {
  const s = store();
  if (s.upsert) s.upsert.run(m.id, JSON.stringify(m));
  else fs.writeFileSync(metaPath(m.id), JSON.stringify(m, null, 1), "utf8");
  s.byId.set(m.id, { ...m });
};

function allMetas(): Meta[] {
  return [...metas().values()].map((m) => ({ ...m }))
    .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
}

export function listRecordings(): RecordingView[] {
  const out: RecordingView[] = [];
  for (const m of metas().values()) {
    if (m.origin === "phone") continue;
    const { file: _f, givenAt: _g, origin: _o, audioGone: _a, ...v } = m;
    out.push({ ...v });
  }
  return out.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
}

let notify: () => void = () => {};
export function onRecordingsChanged(fn: () => void): void { notify = fn; }

interface ScreenrecJob {
  id: string;
  audioDir: string;
  outDir: string;
  srcDir?: string;
  clipsDir?: string;
  names: unknown[];
  fixes: unknown[];
  resolve: (ok: boolean) => void;
}
let running: { id: string; screenrec?: ScreenrecJob } | null = null;
let runningManual: { id: string } | null = null;
const screenrecQueue: ScreenrecJob[] = [];
let screenrecSeq = 0;
let yieldTimer: NodeJS.Timeout | null = null;
let yieldCount = 0;
const REALTIME_YIELD_MS = 800;
const MAX_CONSECUTIVE_YIELDS = 4;

export function recordingWorkerLane(origin: Meta["origin"]): "manual" | "ambient" {
  return origin === "phone" ? "ambient" : "manual";
}

export function shouldYieldPhoneTranscribe(
  origin: Meta["origin"],
  realtimeBusy: boolean,
  consecutiveYields: number,
): boolean {
  return origin === "phone" && realtimeBusy && consecutiveYields < MAX_CONSECUTIVE_YIELDS;
}

export function runScreenrecInWorker(params: {
  audioDir: string;
  outDir: string;
  srcDir?: string;
  clipsDir?: string;
  names: unknown[];
  fixes: unknown[];
}): Promise<boolean> | null {
  if (!transcribeCommand()) return null;
  return new Promise<boolean>((resolve) => {
    screenrecQueue.push({
      id: `sr-${++screenrecSeq}`,
      audioDir: params.audioDir,
      outDir: params.outDir,
      srcDir: params.srcDir,
      clipsDir: params.clipsDir,
      names: params.names,
      fixes: params.fixes,
      resolve,
    });
    kick();
  });
}

const WORKER_IDLE_MS = process.env.PARTITA_ASR_WORKER === "0" ? 0 : 10 * 60_000;
interface Worker { child: ChildProcess; stderr: string; idle: NodeJS.Timeout | null }
let worker: Worker | null = null;
let manualWorker: Worker | null = null;

function transcribeCommand(): string[] | null {
  const packaged = path.join(path.dirname(process.argv[1] ?? ""), "transcribe.mjs");
  if (fs.existsSync(packaged)) return [packaged];
  const tsx = path.join(resDir(), "..", "node_modules", "tsx", "dist", "cli.mjs");
  const script = path.join(resDir(), "voice", "transcribe.ts");
  if (fs.existsSync(tsx) && fs.existsSync(script)) return [tsx, script];
  return null;
}

function killChildTree(child: ChildProcess | null | undefined): void {
  if (!child) return;
  const pid = child.pid;
  try { child.kill(); } catch {  }
  if (process.platform === "win32" && pid) {
    try {
      const tk = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      tk.unref();
    } catch {  }
  }
}

function kick(): void {
  kickManual();
  kickAmbient();
}

function kickManual(): void {
  if (runningManual) return;
  let nextManual: Meta | null = null;
  for (const r of metas().values()) {
    if (r.state !== "queued" || recordingWorkerLane(r.origin) !== "manual") continue;
    if (!nextManual || r.uploadedAt.localeCompare(nextManual.uploadedAt) < 0) nextManual = r;
  }
  if (!nextManual) {
    if (manualWorker) {
      const mw = manualWorker;
      manualWorker = null;
      try { mw.child.stdin?.end(); } catch {  }
      try { mw.child.kill(); } catch {  }
    }
    return;
  }
  const m = { ...nextManual };
  const cmd = transcribeCommand();
  if (!cmd) {
    writeMeta({ ...m, state: "error", progress: null, error: "这个版本里没有转写工具" });
    notify(); kickManual(); return;
  }
  const ff = findFfmpeg();
  if (path.extname(m.file).toLowerCase() !== ".wav" && !ff) {
    writeMeta({ ...m, state: "error", progress: null, error: "这个格式要 ffmpeg 才能解码，本机没找到 ffmpeg —— 在下面指一下它在哪" });
    notify(); kickManual(); return;
  }
  if (!manualWorker) manualWorker = startWorker(cmd, "manual");
  manualWorker.stderr = "";
  runningManual = { id: m.id };
  writeMeta({ ...m, state: "transcribing", progress: 0, error: undefined });
  if (m.origin !== "phone") notify();
  console.log(`[录音] 开始转写（独立按需通道）${m.id}「${m.name}」`);
  const cloudAsr = finalizeRoute().mode === "cloud" ? asrSettings().cloudModel : "";
  manualWorker.child.stdin?.write(`${JSON.stringify({ id: m.id, file: m.file, at: m.givenAt, fixes: asrFixes(), ffmpeg: ff?.path, diarize: !m.noDiarize, auditClips: m.origin !== "phone" && m.origin !== "help", ...(cloudAsr ? { cloudAsr } : {}), ...(m.fixedClusters ? { clusters: m.fixedClusters } : {}) })}\n`);
}

function kickAmbient(): void {
  if (running) return;
  let nextPhone: Meta | null = null;
  for (const r of metas().values()) {
    if (r.state !== "queued" || recordingWorkerLane(r.origin) !== "ambient") continue;
    if (!nextPhone || r.uploadedAt.localeCompare(nextPhone.uploadedAt) < 0) nextPhone = r;
  }
  const hasScreenrec = screenrecQueue.length > 0;
  if (!hasScreenrec && !nextPhone) { yieldCount = 0; armIdle(); return; }

  if (shouldYieldPhoneTranscribe("phone", isRealtimeAsrBusy(1500), yieldCount)) {
    if (!yieldTimer) {
      yieldCount++;
      yieldTimer = setTimeout(() => { yieldTimer = null; kickAmbient(); }, REALTIME_YIELD_MS);
      yieldTimer.unref?.();
    }
    return;
  }
  if (yieldTimer) { clearTimeout(yieldTimer); yieldTimer = null; }
  yieldCount = 0;

  if (hasScreenrec) {
    const job = screenrecQueue.shift()!;
    const cmd = transcribeCommand();
    if (!cmd) { job.resolve(false); kickAmbient(); return; }
    if (!worker) worker = startWorker(cmd, "ambient");
    if (worker.idle) { clearTimeout(worker.idle); worker.idle = null; }
    worker.stderr = "";
    running = { id: job.id, screenrec: job };
    worker.child.stdin?.write(`${JSON.stringify({
      id: job.id, kind: "screenrec",
      audioDir: job.audioDir, outDir: job.outDir,
      ...(job.srcDir ? { srcDir: job.srcDir } : {}),
      ...(job.clipsDir ? { clipsDir: job.clipsDir } : {}),
      names: job.names, fixes: job.fixes,
    })}\n`);
    return;
  }

  const m = { ...nextPhone! };
  const cmd = transcribeCommand();
  if (!cmd) {
    writeMeta({ ...m, state: "error", progress: null, error: "这个版本里没有转写工具" });
    notify(); kickAmbient(); return;
  }
  const ff = findFfmpeg();
  if (path.extname(m.file).toLowerCase() !== ".wav" && !ff) {
    writeMeta({ ...m, state: "error", progress: null, error: "这个格式要 ffmpeg 才能解码，本机没找到 ffmpeg —— 在下面指一下它在哪" });
    notify(); kickAmbient(); return;
  }
  if (!worker) worker = startWorker(cmd, "ambient");
  if (worker.idle) { clearTimeout(worker.idle); worker.idle = null; }
  worker.stderr = "";
  running = { id: m.id };
  writeMeta({ ...m, state: "transcribing", progress: 0, error: undefined });
  if (m.origin !== "phone") notify();
  console.log(`[录音] 开始转写 ${m.id}「${m.name}」`);
  const cloudAsr = finalizeRoute().mode === "cloud" ? asrSettings().cloudModel : "";
  worker.child.stdin?.write(`${JSON.stringify({ id: m.id, file: m.file, at: m.givenAt, fixes: asrFixes(), ffmpeg: ff?.path, diarize: !m.noDiarize, auditClips: false, ...(cloudAsr ? { cloudAsr } : {}), ...(m.fixedClusters ? { clusters: m.fixedClusters } : {}) })}\n`);
}

function startWorker(cmd: string[], lane: "manual" | "ambient"): Worker {
  const child = spawn(process.execPath, ["--max-old-space-size=768", ...cmd, "--serve"], {
    env: {
      ...process.env,
      PARTITA_PROGRESS: "1",
      PARTITA_OFFLINE_ASR_THREADS: process.env.PARTITA_OFFLINE_ASR_THREADS ?? "2",
    },
    windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
  });
  try { if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {  }
  const w: Worker = { child, stderr: "", idle: null };
  let buf = "", lastPushed = 0;
  const activeId = () => (lane === "manual" ? runningManual?.id : running?.id);
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/); buf = lines.pop() ?? "";
    for (const line of lines) {
      const done = /^@@done (\S+) (ok|error)(?: (.*))?/.exec(line.trim());
      if (done) { finishJob(lane, done[1], done[2] === "ok", `${w.stderr}\n${done[3] ?? ""}`, 0); continue; }
      const p = progressOf(line);
      const id = activeId();
      if (p === null || !id) continue;
      const cur = readMeta(id);
      if (!cur) continue;
      writeMeta({ ...cur, progress: p });
      if (cur.origin !== "phone" && Date.now() - lastPushed > 1000) { lastPushed = Date.now(); notify(); }
    }
  });
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => { w.stderr = (w.stderr + chunk).slice(-4000); });
  child.stdin?.on("error", () => {  });
  child.on("close", (code) => {
    if (lane === "manual") { if (manualWorker === w) manualWorker = null; }
    else { if (worker === w) worker = null; }
    if (w.idle) clearTimeout(w.idle);
    const slot = lane === "manual" ? runningManual : running;
    const isSr = lane === "ambient" && Boolean(running?.screenrec);
    const cur = slot && !isSr && crashedMidway(w.stderr, code) ? readMeta(slot.id) : null;
    if (slot && cur && !cur.noDiarize) {
      const retry = crashRetry(cur);
      console.log(`[录音] 转写进程崩了（${crashReason(w.stderr, code)}）→ ${cur.id} ${"noDiarize" in retry ? "不分说话人" : "固定两个人"}再转一遍`);
      if (lane === "manual") runningManual = null;
      else running = null;
      writeMeta({ ...cur, state: "queued", progress: null, ...retry });
      if (lane === "manual") kickManual(); else kickAmbient();
    } else if (slot) finishJob(lane, slot.id, false, w.stderr, code);
    else if (lane === "manual") kickManual(); else kickAmbient();
  });
  return w;
}

export function crashReason(stderr: string, code: number | null): string {
  const last = stderr.trim().split(/\r?\n/).pop()?.slice(0, 80);
  return last || `退出码 ${code ?? "未知"}`;
}

export function crashRetry(m: { fixedClusters?: number }): { fixedClusters: number } | { noDiarize: true } {
  return m.fixedClusters ? { noDiarize: true } : { fixedClusters: 2 };
}

export function crashedMidway(stderr: string, code: number | null): boolean {
  if (/录音文件不在了/.test(stderr)) return false;
  return !!stderr || (code !== null && code !== 0);
}

function finishJob(lane: "manual" | "ambient", id: string, ok: boolean, stderr: string, code: number | null): void {
  const slot = lane === "manual" ? runningManual : running;
  if (slot?.id !== id) return;
  const sr = lane === "ambient" ? running?.screenrec : undefined;
  if (lane === "manual") runningManual = null;
  else running = null;
  const kickLane = () => (lane === "manual" ? kickManual() : kickAmbient());
  if (sr) {
    if (!ok) console.warn(`[录屏] 共享转写子进程失败（${crashReason(stderr, code)}）`);
    try { sr.resolve(ok); } catch {  }
    kickLane();
    return;
  }
  const cur = readMeta(id);
  if (!cur) {
    for (const f of fs.readdirSync(dir())) if (f.startsWith(`${id}-`)) fs.rmSync(path.join(dir(), f), { force: true });
  } else if (ok && fs.existsSync(jsonlOf(cur))) {
    const clock = resolveRecordingClock(cur.file, cur.givenAt);
    writeMeta({ ...cur, state: "done", progress: 1, recordedAt: new Date(clock.startedAt).toISOString(), recordedAtBasis: clock.basis });
    console.log(`[录音] 转写完 ${id}`);
    if (cur.origin === "help") helpFinished(cur, "");
    else try { onDone?.(id, cur.origin); } catch (e) { console.warn("[录音] 转写完之后的处理出错（不影响转写）：", e instanceof Error ? e.message : e); }
  } else {
    writeMeta({ ...cur, state: "error", progress: null, error: friendlyError(stderr, code) });
    console.log(`[录音] 转写失败 ${id}：${stderr.trim().split(/\r?\n/).pop() ?? code}`);
    if (cur.origin === "help") helpFinished(cur, friendlyError(stderr, code));
  }
  if (!cur || cur.origin !== "phone") notify();
  kickLane();
}

function armIdle(): void {
  const w = worker;
  if (!w || w.idle) return;
  w.idle = setTimeout(() => { if (worker === w && !running) w.child.kill(); }, WORKER_IDLE_MS);
  w.idle.unref?.();
}

export function resumeRecordings(): void {
  for (const m of allMetas()) {
    if (m.state === "transcribing") writeMeta({ ...m, state: "queued", progress: null });
  }
  kick();
}

let onDone: ((id: string, origin?: "phone") => void) | null = null;
export function onRecordingDone(fn: ((id: string, origin?: "phone") => void) | null): void { onDone = fn; }

export function addPhoneRecording(src: string, name: string, recordedAt: string, deviceKind?: RecordingDeviceKind): string {
  const id = newRecordingId();
  const clean = safeRecordingName(name);
  const file = path.join(dir(), `${id}-${clean}`);
  try { fs.renameSync(src, file); }
  catch { fs.copyFileSync(src, file); fs.rmSync(src, { force: true }); }
  const bytes = fs.statSync(file).size;
  const kind: RecordingDeviceKind = deviceKind ?? (clean.startsWith("手表") ? "watch" : "phone");
  writeMeta({ id, name: clean, file, bytes, uploadedAt: new Date().toISOString(), state: "queued", progress: null, givenAt: recordedAt, origin: "phone", deviceKind: kind });
  kick();
  return id;
}

export function transcriptText(name: string, v: RecordingTranscriptView): string {
  const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const head = `「${name}」的文字稿（桌宠在本机转写，可能有听错的字${v.speakersReliable ? "；「第几个人」是按声音分的，不一定准" : "；说话人没分开"}）`;
  return [head, "", ...v.lines.map((l) => `[${mmss(l.from)}] ${v.speakersReliable && l.speaker ? `${formatSpeakerLabel(l.speaker)}：` : ""}${l.text}`)].join("\n");
}

function helpFinished(m: Meta, error: string): void {
  let err = error;
  if (!err && m.helpOut) {
    const t = readTranscript(m.id);
    if ("error" in t) err = t.error;
    else if (!t.lines.length) err = "转完了，可一句话都没认出来";
    else {
      try { fs.mkdirSync(path.dirname(m.helpOut), { recursive: true }); fs.writeFileSync(m.helpOut, `﻿${transcriptText(m.name, t)}\n`, "utf8"); }
      catch (e) { err = `文字稿没写成：${e instanceof Error ? e.message : e}`; }
    }
  }
  if (err) writeMeta({ ...m, state: "error", progress: null, error: err });
  console.log(`[录音·手要转的] 「${m.name}」${err ? `没转成：${err}` : `转好了 → ${m.helpOut}`}`);
}

export function addToolRecording(src: string, out: string): string {
  const id = newRecordingId();
  const clean = safeRecordingName(path.basename(src));
  const file = path.join(dir(), `${id}-${clean}`);
  fs.copyFileSync(src, file);
  const bytes = fs.statSync(file).size;
  writeMeta({ id, name: clean, file, bytes, uploadedAt: new Date().toISOString(), state: "queued", progress: null, origin: "help", helpOut: out });
  console.log(`[录音·手要转的] 收下「${clean}」${(bytes / 1024 / 1024).toFixed(1)} MB，排队转写 → ${out}`);
  notify();
  kick();
  return id;
}

export function toolRecordingState(id: string): { state: RecordingState; progress: number | null; error?: string; out?: string } | null {
  const m = /^[a-z]{8}$/.test(id) ? readMeta(id) : null;
  if (!m || m.origin !== "help") return null;
  return { state: m.state, progress: m.progress, ...(m.error ? { error: m.error } : {}), ...(m.helpOut ? { out: m.helpOut } : {}) };
}

export const TOOL_TOKEN = randomBytes(16).toString("hex");

export function toolTranscribeCheck(file: string, out: string): string {
  if (!path.isAbsolute(file) || !path.isAbsolute(out)) return "路径要是绝对路径";
  if (!AUDIO_EXTS.includes(path.extname(file).toLowerCase())) return `不认这个格式：${path.extname(file) || "（没有扩展名）"}`;
  let size = 0;
  try { size = fs.statSync(file).size; } catch { return "录音文件不存在"; }
  if (size > MAX_RECORDING_BYTES) return "录音超过 2 GB，转不了";
  if (path.extname(out).toLowerCase() !== ".txt") return "文字稿要存成 .txt";
  if (fs.existsSync(out)) return "文字稿那个位置已经有文件了，换个名字（不覆盖已有文件）";
  return "";
}

export async function handleToolTranscribe(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const reply = (code: number, body: object) => { res.statusCode = code; res.setHeader("Content-Type", "application/json; charset=utf-8"); res.end(JSON.stringify(body)); };
  if (!isLoopback(req.socket.remoteAddress)) { reply(403, { error: "只收这台电脑自己发来的" }); return; }
  const url = new URL(req.url || "/", "http://localhost");
  if (req.method === "GET") {
    if (url.searchParams.get("token") !== TOOL_TOKEN) { reply(403, { error: "口令不对" }); return; }
    const s = toolRecordingState(url.searchParams.get("id") || "");
    reply(s ? 200 : 404, s ?? { error: "没有这一段" });
    return;
  }
  let raw = "";
  for await (const c of req) { raw += String(c); if (raw.length > 8192) { reply(413, { error: "太长" }); return; } }
  let j: { token?: unknown; file?: unknown; out?: unknown };
  try { j = JSON.parse(raw) as typeof j; } catch { reply(400, { error: "不是 JSON" }); return; }
  if (j.token !== TOOL_TOKEN) { reply(403, { error: "口令不对" }); return; }
  const file = String(j.file ?? ""), out = String(j.out ?? "");
  const why = toolTranscribeCheck(file, out);
  if (why) { reply(400, { error: why }); return; }
  try { reply(200, { id: addToolRecording(file, out) }); }
  catch (e) { reply(500, { error: `没收下：${e instanceof Error ? e.message : e}` }); }
}

export function phoneRecordingById(id: string): { id: string; at: number; state: RecordingState; error?: string; audioGone: boolean; device: RecordingDeviceKind } | null {
  if (!/^[a-z]{8}$/.test(id)) return null;
  const m = metas().get(id);
  if (!m || m.origin !== "phone") return null;
  const at = Date.parse(m.recordedAt ?? m.givenAt ?? m.uploadedAt);
  if (!Number.isFinite(at)) return null;
  return {
    id: m.id,
    at,
    state: m.state,
    ...(m.error ? { error: m.error } : {}),
    audioGone: !!m.audioGone,
    device: m.deviceKind ?? (m.name.startsWith("手表") ? "watch" : "phone"),
  };
}

export function phoneRecordingsIn(fromMs: number, toMs: number): { id: string; at: number; state: RecordingState; error?: string; audioGone: boolean; device: RecordingDeviceKind }[] {
  const out: { id: string; at: number; state: RecordingState; error?: string; audioGone: boolean; device: RecordingDeviceKind }[] = [];
  for (const m of metas().values()) {
    if (m.origin !== "phone") continue;
    const at = Date.parse(m.recordedAt ?? m.givenAt ?? m.uploadedAt);
    if (!Number.isFinite(at) || at < fromMs || at >= toMs) continue;
    out.push({
      id: m.id,
      at,
      state: m.state,
      ...(m.error ? { error: m.error } : {}),
      audioGone: !!m.audioGone,
      device: m.deviceKind ?? (m.name.startsWith("手表") ? "watch" : "phone"),
    });
  }
  return out.sort((a, b) => b.at - a.at);
}
export function isPhoneRecording(id: string): boolean { return /^[a-z]{8}$/.test(id) && readMeta(id)?.origin === "phone"; }

export function diagnosticAudioFilesOf(file: string): string[] {
  const base = file.replace(/\.[^.]+$/, "");
  return [`${base}_像是主人.wav`, `${base}_差一点.wav`];
}

const DIAG_WAV_RE = /^([a-z]{8})-.+_(?:像是主人|差一点)\.wav$/;
const ORPHAN_TRANSCRIPT_RE = /^([a-z]{8})-(?:手机麦克风|手表麦克风|电脑麦克风|随身麦克风|随身实时麦)-.+_(?:转写_SenseVoice\.txt|SenseVoice\.txt|转写\.jsonl|主人在场\.json)$/;

export function phoneRecordingsOlderThan(ms: number, now = Date.now()): string[] {
  const ids: string[] = [];
  for (const m of metas().values()) {
    if (m.origin !== "phone" || m.state !== "done" || m.audioGone) continue;
    const up = Date.parse(m.uploadedAt);
    if (Number.isFinite(up) && now - up > ms) ids.push(m.id);
  }
  return ids;
}

export function pruneOldPhoneRecordings(keepMs = 30 * 86_400_000, now = Date.now()): number {
  const s = store();
  const expired: Meta[] = [];
  for (const m of s.byId.values()) {
    if (m.origin !== "phone") continue;
    if (m.state !== "done" && m.state !== "error") continue;
    if (!m.audioGone && m.state === "done") continue;
    const up = Date.parse(m.uploadedAt);
    if (!Number.isFinite(up) || now - up <= keepMs) continue;
    expired.push(m);
  }
  if (!expired.length) return 0;
  const d = dir();
  const removeTx = s.db && s.remove
    ? s.db.transaction((rows: Meta[]) => { for (const r of rows) s.remove!.run(r.id); })
    : null;
  if (removeTx) removeTx(expired);
  for (const m of expired) {
    s.byId.delete(m.id);
    const stem = path.join(path.dirname(m.file), path.basename(m.file, path.extname(m.file)));
    for (const p of [m.file, `${stem}_转写.jsonl`, `${stem}_转写_SenseVoice.txt`, `${stem}_SenseVoice.txt`, `${stem}_主人在场.json`, ...diagnosticAudioFilesOf(m.file), path.join(d, `${m.id}.json`)]) {
      try { fs.rmSync(p, { force: true }); } catch {  }
    }
  }
  console.log(`[录音] 已滚动清理 ${expired.length} 条超过 ${Math.round(keepMs / 86_400_000)} 天的旧随身听元数据与切片（见闻库要点不受影响）`);
  return expired.length;
}
export function dropRecordingAudio(id: string): void {
  const m = readMeta(id);
  if (!m) return;
  const stem = path.join(path.dirname(m.file), path.basename(m.file, path.extname(m.file)));
  try { fs.rmSync(m.file, { force: true }); } catch {  }
  for (const extra of [...diagnosticAudioFilesOf(m.file), `${stem}_主人在场.json`]) {
    try { fs.rmSync(extra, { force: true }); } catch {  }
  }
  if (!fs.existsSync(m.file) && !m.audioGone) {
    writeMeta({ ...m, audioGone: true });
  }
}

export function retryStrandedPhoneAudioDrops(keepMs = 7 * 86_400_000, now = Date.now()): number {
  let freed = 0;
  for (const m of metas().values()) {
    if (m.origin !== "phone" || m.state !== "done") continue;
    const up = Date.parse(m.uploadedAt);
    const expired = Number.isFinite(up) && now - up > keepMs;
    if (!m.audioGone && !expired) continue;
    const stem = path.join(path.dirname(m.file), path.basename(m.file, path.extname(m.file)));
    if (fs.existsSync(m.file)) {
      try {
        fs.rmSync(m.file, { force: true });
        if (!fs.existsSync(m.file)) {
          freed++;
          if (!m.audioGone) writeMeta({ ...m, audioGone: true });
        }
      } catch {  }
    }
    const presenceJson = `${stem}_主人在场.json`;
    if (fs.existsSync(presenceJson)) {
      try { fs.rmSync(presenceJson, { force: true }); } catch {  }
    }
  }
  if (freed > 0) console.log(`[录音] 已补清理 ${freed} 个残存超期随身听音频文件`);
  return freed;
}

export function checkpointRecordingsMetaDb(): void {
  if (!metaCache?.db) return;
  try {
    metaCache.db.pragma("shrink_memory");
    metaCache.db.pragma("wal_checkpoint(TRUNCATE)");
  } catch {  }
}

export async function prunePhoneDiagnosticWavsAsync(keepMs: number, now = Date.now()): Promise<number> {
  const d = dir();
  if (!fs.existsSync(d)) return 0;
  let removed = 0;
  let files: string[];
  try { files = await fs.promises.readdir(d); } catch { return 0; }
  let sliceStart = Date.now();
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const match = DIAG_WAV_RE.exec(f);
    if (match) {
      const m = readMeta(match[1]);
      if (m && m.origin === "phone") {
        const expired = m.state === "done" && Number.isFinite(Date.parse(m.uploadedAt)) && now - Date.parse(m.uploadedAt) > keepMs;
        if (m.audioGone || expired) {
          try {
            await fs.promises.rm(path.join(d, f), { force: true });
            removed++;
          } catch {  }
        }
      }
    }
    if ((i & 255) === 255 && Date.now() - sliceStart >= 12) {
      await yieldEventLoop();
      sliceStart = Date.now();
    }
  }
  return removed;
}

export async function pruneOrphanPhoneTranscriptsAsync(keepMs = 30 * 86_400_000, now = Date.now()): Promise<number> {
  const d = dir();
  if (!fs.existsSync(d)) return 0;
  let files: string[];
  try { files = await fs.promises.readdir(d); } catch { return 0; }
  const known = metas();
  let removed = 0;
  let sliceStart = Date.now();
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const m = ORPHAN_TRANSCRIPT_RE.exec(f);
    if (m && !known.has(m[1])) {
      const full = path.join(d, f);
      try {
        const st = await fs.promises.stat(full);
        if (now - st.mtimeMs > keepMs) {
          await fs.promises.rm(full, { force: true });
          removed++;
        }
      } catch {  }
    }
    if ((i & 255) === 255 && Date.now() - sliceStart >= 12) {
      await yieldEventLoop();
      sliceStart = Date.now();
    }
  }
  if (removed > 0) console.log(`[录音] 已清理 ${removed} 个超期孤儿随身听转写文件`);
  return removed;
}

export function prunePhoneDiagnosticWavs(keepMs: number, now = Date.now()): number {
  const d = dir();
  if (!fs.existsSync(d)) return 0;
  let removed = 0;
  let files: string[];
  try { files = fs.readdirSync(d); } catch { return 0; }
  for (const f of files) {
    const match = DIAG_WAV_RE.exec(f);
    if (!match) continue;
    const m = readMeta(match[1]);
    if (!m || m.origin !== "phone") continue;
    const expired = m.state === "done" && Number.isFinite(Date.parse(m.uploadedAt)) && now - Date.parse(m.uploadedAt) > keepMs;
    if (!m.audioGone && !expired) continue;
    try {
      fs.rmSync(path.join(d, f), { force: true });
      removed++;
    } catch {  }
  }
  return removed;
}

export async function handleRecordingUpload(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const reply = (code: number, body: object) => {
    res.statusCode = code;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(body));
  };
  if (!isLoopback(req.socket.remoteAddress) || !allowedOrigin(req.headers.origin)) {
    reply(403, { error: "只收这台电脑自己的控制台传来的录音" });
    return;
  }
  const url = new URL(req.url || "/", "http://localhost");
  const name = safeRecordingName(url.searchParams.get("name"));
  const ext = path.extname(name).toLowerCase();
  if (!AUDIO_EXTS.includes(ext)) { reply(400, { error: `不认这个格式：${ext || "（没有扩展名）"}` }); return; }
  const lastModified = Number(url.searchParams.get("lastModified"));
  const givenRaw = (url.searchParams.get("recordedAt") || "").trim();
  if (givenRaw && !Number.isFinite(Date.parse(givenRaw))) { reply(400, { error: `录制时间读不懂：${givenRaw}` }); return; }

  const id = newRecordingId();
  const file = path.join(dir(), `${id}-${name}`);
  const part = `${file}.part`;
  let bytes = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      const out = fs.createWriteStream(part);
      req.on("data", (c: Buffer) => {
        bytes += c.length;
        if (bytes > MAX_RECORDING_BYTES) { req.destroy(); out.destroy(); reject(new Error("too_big")); }
      });
      req.pipe(out);
      out.on("finish", () => resolve());
      out.on("error", reject);
      req.on("error", reject);
    });
  } catch (e) {
    try { fs.rmSync(part, { force: true }); } catch {  }
    reply(e instanceof Error && e.message === "too_big" ? 413 : 500, { error: e instanceof Error && e.message === "too_big" ? "文件太大了（上限 2 GB）" : "没存下来" });
    return;
  }
  fs.renameSync(part, file);
  if (Number.isFinite(lastModified) && lastModified > 0) {
    try { fs.utimesSync(file, new Date(), new Date(lastModified)); } catch {  }
  }
  writeMeta({
    id, name, file, bytes, uploadedAt: new Date().toISOString(),
    state: "queued", progress: null, givenAt: givenRaw || undefined,
  });
  console.log(`[录音] 收下 ${id}「${name}」${(bytes / 1024 / 1024).toFixed(1)} MB${givenRaw ? `｜录制于 ${givenRaw}` : ""}`);
  notify();
  kick();
  reply(200, { id });
}

export function readTranscript(id: string): RecordingTranscriptView | { id: string; error: string } {
  const m = /^[a-z]{8}$/.test(id) ? readMeta(id) : null;
  if (!m) return { id, error: "没有这段录音" };
  if (m.state !== "done") return { id, error: "还没转写完" };
  try {
    const rows = fs.readFileSync(jsonlOf(m), "utf8").split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l) as JsonlRow);
    return transcriptView(id, rows);
  } catch { return { id, error: "转写文件读不出来" }; }
}

export function transcriptVoiceprints(id: string, minSec = 1.5): { at: number; vp: number[]; ownerSim: number | null; from: number; to: number; text: string }[] {
  const m = /^[a-z]{8}$/.test(id) ? readMeta(id) : null;
  if (!m || m.state !== "done") return [];
  try {
    return fs.readFileSync(jsonlOf(m), "utf8").split(/\r?\n/).filter((l) => l.trim())
      .map((l) => JSON.parse(l) as JsonlRow & { voiceprint?: number[] | null; ownerSim?: number | null })
      .filter((r) => Array.isArray(r.voiceprint) && r.voiceprint.length && r.to - r.from >= minSec && Number.isFinite(Date.parse(r.at)))
      .map((r) => ({ at: Date.parse(r.at), vp: r.voiceprint!, ownerSim: r.ownerSim ?? null, from: r.from, to: r.to, text: r.text }));
  } catch { return []; }
}

export function servePhoneAudio(req: http.IncomingMessage, res: http.ServerResponse): void {
  const id = new URL(req.url ?? "", "http://x").searchParams.get("id") ?? "";
  const m = /^[a-z]{8}$/.test(id) ? readMeta(id) : null;
  if (!m || m.origin !== "phone" || m.audioGone || !fs.existsSync(m.file)) { res.statusCode = 404; res.end(); return; }
  const size = fs.statSync(m.file).size;
  const type = /\.wav$/i.test(m.file) ? "audio/wav" : "audio/mp4";
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Type", type);
  const r = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
  if (r && (r[1] || r[2])) {
    const start = r[1] ? Number(r[1]) : Math.max(0, size - Number(r[2]));
    const end = r[1] && r[2] ? Math.min(Number(r[2]), size - 1) : size - 1;
    if (start > end || start >= size) { res.statusCode = 416; res.setHeader("Content-Range", `bytes */${size}`); res.end(); return; }
    res.statusCode = 206;
    res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
    res.setHeader("Content-Length", String(end - start + 1));
    fs.createReadStream(m.file, { start, end }).pipe(res);
    return;
  }
  res.setHeader("Content-Length", String(size));
  fs.createReadStream(m.file).pipe(res);
}

export function deleteRecording(id: string): boolean {
  if (!/^[a-z]{8}$/.test(id)) return false;
  const m = readMeta(id);
  if (!m) return false;
  if (running?.id === id) { killChildTree(worker?.child); }
  if (runningManual?.id === id) { killChildTree(manualWorker?.child); }
  for (const f of fs.readdirSync(dir())) if (f.startsWith(`${id}-`) || f === `${id}.json`) fs.rmSync(path.join(dir(), f), { force: true });
  const s = store();
  s.remove?.run(id);
  s.byId.delete(id);
  console.log(`[录音] 删了 ${id}「${m.name}」`);
  notify();
  return true;
}
