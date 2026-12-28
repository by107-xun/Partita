import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { modelPath } from "./paths";
import { loadOptionalPackage, modulesRootDir } from "./system/optionalModules";

const getSherpa = () => loadOptionalPackage<any>("sherpa-onnx-node", "voice-local");
const WORKER_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "ttsLocalWorker.mjs");
const TTS_WORKER_IDLE_MS = Math.max(60_000, Number(process.env.PARTITA_LOCAL_TTS_IDLE_MS) || 10 * 60_000);

export interface LocalTtsModelSpec {
  kind: "vits_melo" | "matcha_zh" | "kokoro";
  dir: string;
  label: string;
}

const CANDIDATE_MODELS: Array<{ kind: LocalTtsModelSpec["kind"]; dirName: string; marker: string; label: string }> = [
  { kind: "vits_melo", dirName: "vits-melo-tts-zh_en", marker: "model.onnx", label: "MeloTTS 中英离线神经语音" },
  { kind: "matcha_zh", dirName: "matcha-icefall-zh-baker", marker: "model-steps-3.onnx", label: "Matcha-ZH 中文离线语音" },
  { kind: "kokoro", dirName: "kokoro-multi-lang-v1_0", marker: "model.onnx", label: "Kokoro 多语离线语音" },
];

let ttsEngine: any = null;
let loadedSpec: LocalTtsModelSpec | null = null;
let loadTried = false;
let disabledForTest = false;

interface TtsPendingReq {
  resolve: (v: Record<string, unknown>) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

let worker: ChildProcess | null = null;
let workerReady = false;
let workerInitPromise: Promise<boolean> | null = null;
let workerIdleTimer: NodeJS.Timeout | null = null;
let workerNextId = 1;
let workerStdoutBuf = "";
const workerPending = new Map<number, TtsPendingReq>();
let exitHookRegistered = false;

function buildLocalTtsConfig(spec: LocalTtsModelSpec, threads: number): Record<string, unknown> {
  const fsts = ["phone.fst", "date.fst", "number.fst", "new_heteronym.fst"]
    .map((f) => path.join(spec.dir, f))
    .filter((p) => fs.existsSync(p));
  const dictDir = fs.existsSync(path.join(spec.dir, "dict")) ? path.join(spec.dir, "dict") : "";

  if (spec.kind === "vits_melo") {
    return {
      model: {
        vits: {
          model: path.join(spec.dir, "model.onnx"),
          lexicon: path.join(spec.dir, "lexicon.txt"),
          tokens: path.join(spec.dir, "tokens.txt"),
          ...(dictDir ? { dictDir } : {}),
        },
        numThreads: threads,
        debug: 0,
        provider: "cpu",
      },
      ...(fsts.length ? { ruleFsts: fsts.join(",") } : {}),
    };
  }
  if (spec.kind === "matcha_zh") {
    const vocoder = ["vocos-22khz-univ.onnx", "hifigan_v2.onnx"]
      .map((f) => path.join(spec.dir, f))
      .find((p) => fs.existsSync(p)) ?? "";
    return {
      model: {
        matcha: {
          acousticModel: path.join(spec.dir, "model-steps-3.onnx"),
          vocoder,
          lexicon: path.join(spec.dir, "lexicon.txt"),
          tokens: path.join(spec.dir, "tokens.txt"),
          ...(dictDir ? { dictDir } : {}),
        },
        numThreads: threads,
        debug: 0,
        provider: "cpu",
      },
      ...(fsts.length ? { ruleFsts: fsts.join(",") } : {}),
    };
  }
  return {
    model: {
      kokoro: {
        model: path.join(spec.dir, "model.onnx"),
        voices: path.join(spec.dir, "voices.bin"),
        tokens: path.join(spec.dir, "tokens.txt"),
        dataDir: path.join(spec.dir, "espeak-ng-data"),
        ...(dictDir ? { dictDir } : {}),
        lexicon: ["lexicon-us-en.txt", "lexicon-zh.txt"]
          .map((f) => path.join(spec.dir, f))
          .filter((p) => fs.existsSync(p))
          .join(","),
      },
      numThreads: threads,
      debug: 0,
      provider: "cpu",
    },
  };
}

function clearWorkerIdleTimer(): void {
  if (workerIdleTimer) {
    clearTimeout(workerIdleTimer);
    workerIdleTimer = null;
  }
}

function armWorkerIdleTimer(): void {
  clearWorkerIdleTimer();
  workerIdleTimer = setTimeout(() => {
    workerIdleTimer = null;
    if (workerPending.size > 0) {
      armWorkerIdleTimer();
      return;
    }
    if (worker) {
      console.log("[大脑] 本机离线 TTS 子进程闲置超时，自动卸载归还内存（下次按需秒拉）");
      shutdownLocalTtsWorker();
    }
  }, TTS_WORKER_IDLE_MS);
  workerIdleTimer.unref?.();
}

function failAllWorkerPending(reason: string): void {
  for (const [, p] of workerPending) {
    clearTimeout(p.timer);
    p.reject(new Error(reason));
  }
  workerPending.clear();
}

export function shutdownLocalTtsWorker(): void {
  clearWorkerIdleTimer();
  const child = worker;
  worker = null;
  workerReady = false;
  workerInitPromise = null;
  failAllWorkerPending("tts_worker_shutdown");
  if (child && !child.killed) {
    try { child.stdin?.end(); } catch {  }
    try { child.kill(); } catch {  }
  }
}

function useIsolatedTtsWorker(): boolean {
  return process.env.PARTITA_LOCAL_TTS_INPROCESS !== "1" && fs.existsSync(WORKER_SCRIPT);
}

function sendWorkerRpc(cmd: string, payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    if (!worker || !worker.stdin || worker.killed) {
      reject(new Error("tts_worker_not_running"));
      return;
    }
    const id = workerNextId++;
    const timer = setTimeout(() => {
      workerPending.delete(id);
      reject(new Error(`tts_worker_timeout:${cmd}`));
    }, timeoutMs);
    timer.unref?.();
    workerPending.set(id, { resolve, reject, timer });
    try {
      worker.stdin.write(`${JSON.stringify({ id, cmd, ...payload })}\n`);
    } catch (e) {
      workerPending.delete(id);
      clearTimeout(timer);
      reject(e instanceof Error ? e : new Error(String(e)));
    }
  });
}

function spawnTtsWorker(): ChildProcess {
  workerStdoutBuf = "";
  const child = spawn(process.execPath, ["--max-old-space-size=512", WORKER_SCRIPT], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env: { ...process.env, PARTITA_MODULES_DIR: modulesRootDir() },
  });
  try {
    if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {  }
  child.unref?.();
  if (!exitHookRegistered) {
    exitHookRegistered = true;
    process.once("exit", () => {
      try { if (worker && !worker.killed) worker.kill(); } catch {  }
    });
  }
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    workerStdoutBuf += chunk;
    const lines = workerStdoutBuf.split(/\r?\n/);
    workerStdoutBuf = lines.pop() ?? "";
    for (const line of lines) {
      const s = line.trim();
      if (!s) continue;
      let msg: { id?: number; ok?: boolean; error?: string; [k: string]: unknown };
      try { msg = JSON.parse(s) as typeof msg; } catch { continue; }
      const id = Number(msg.id);
      const p = workerPending.get(id);
      if (!p) continue;
      workerPending.delete(id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg);
      else p.reject(new Error(String(msg.error || "tts_worker_error")));
    }
  });
  child.once("exit", () => {
    if (worker === child) {
      worker = null;
      workerReady = false;
      workerInitPromise = null;
      clearWorkerIdleTimer();
      failAllWorkerPending("tts_worker_exited");
    }
  });
  return child;
}

async function ensureLocalTtsWorkerReady(): Promise<boolean> {
  if (workerReady && worker && !worker.killed) return true;
  if (workerInitPromise) return workerInitPromise;
  const spec = detectLocalOnnxTtsModel();
  if (!spec) return false;
  const threads = Math.max(1, Math.min(4, Number(process.env.PARTITA_LOCAL_TTS_THREADS) || 3));
  const cfg = buildLocalTtsConfig(spec, threads);
  workerInitPromise = (async () => {
    try {
      if (!worker || worker.killed) worker = spawnTtsWorker();
      await sendWorkerRpc("init", { cfg, label: spec.label }, 45_000);
      workerReady = true;
      loadedSpec = spec;
      armWorkerIdleTimer();
      console.log(`[大脑] 本机离线神经 TTS 就绪（${spec.label}，${threads} 线程独立子进程 · 零主线程阻塞）`);
      return true;
    } catch (e) {
      console.warn("[大脑] 本机离线神经 TTS 子进程加载失败：", e instanceof Error ? e.message : e);
      shutdownLocalTtsWorker();
      return false;
    } finally {
      workerInitPromise = null;
    }
  })();
  return workerInitPromise;
}

export function _setLocalOnnxTtsDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

export function detectLocalOnnxTtsModel(): LocalTtsModelSpec | null {
  if (disabledForTest) return null;
  for (const c of CANDIDATE_MODELS) {
    const dir = modelPath(c.dirName);
    if (fs.existsSync(path.join(dir, c.marker)) && fs.existsSync(path.join(dir, "tokens.txt"))) {
      return { kind: c.kind, dir, label: c.label };
    }
  }
  return null;
}

export function localOnnxTtsAvailable(): boolean {
  return detectLocalOnnxTtsModel() !== null;
}

export function localOnnxTtsReady(): boolean {
  return workerReady || ttsEngine !== null;
}

export function localOnnxTtsLabel(): string {
  return loadedSpec?.label ?? detectLocalOnnxTtsModel()?.label ?? "未安装离线语音模型";
}

export function float32ToWavBuffer(samples: Float32Array, sampleRate: number): Buffer {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const s16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    buf.writeInt16LE(s16, 44 + i * 2);
  }
  return buf;
}

export function initLocalOnnxTts(): boolean {
  if (workerReady || ttsEngine) return true;
  const spec = detectLocalOnnxTtsModel();
  if (!spec) return false;
  if (useIsolatedTtsWorker()) {
    void ensureLocalTtsWorkerReady();
    return true;
  }
  if (loadTried) return false;
  loadTried = true;
  const sherpa = getSherpa();
  if (!sherpa?.OfflineTts) return false;

  const threads = Math.max(1, Math.min(4, Number(process.env.PARTITA_LOCAL_TTS_THREADS) || 3));
  try {
    const cfg = buildLocalTtsConfig(spec, threads);
    ttsEngine = new sherpa.OfflineTts(cfg);
    loadedSpec = spec;
    console.log(`[大脑] 本机离线神经 TTS 就绪（${spec.label}，${threads} 线程 CPU，零网络）`);
    return true;
  } catch (e) {
    console.warn("[大脑] 本机离线神经 TTS 加载失败：", e instanceof Error ? e.message : e);
    ttsEngine = null;
    loadedSpec = null;
    return false;
  }
}

let synthChain: Promise<unknown> = Promise.resolve();

export async function localOnnxTtsSynth(
  text: string,
  opts?: { speed?: number; sid?: number },
): Promise<{ dataB64: string; format: "audio/wav" }> {
  const clean = String(text || "").trim();
  if (!clean) throw new Error("empty_text");
  const speed = Math.max(0.6, Math.min(1.6, Number(opts?.speed) || 1.05));
  const sid = Number.isInteger(opts?.sid) ? Number(opts?.sid) : 0;

  if (useIsolatedTtsWorker()) {
    const job = synthChain.then(async () => {
      const ok = await ensureLocalTtsWorkerReady();
      if (!ok) throw new Error("local_onnx_tts_unavailable");
      const res = await sendWorkerRpc("synth", { text: clean, sid, speed }, 30_000);
      armWorkerIdleTimer();
      return { dataB64: String(res.dataB64 || ""), format: "audio/wav" as const };
    });
    synthChain = job.catch(() => {});
    return job;
  }

  if (!ttsEngine && !initLocalOnnxTts()) {
    throw new Error("local_onnx_tts_unavailable");
  }

  const job = synthChain.then(() => {
    const out = ttsEngine.generate({ text: clean, sid, speed });
    if (!out?.samples || out.samples.length === 0) {
      throw new Error("local_onnx_tts_empty_audio");
    }
    const samples = out.samples instanceof Float32Array ? out.samples : new Float32Array(out.samples);
    const wav = float32ToWavBuffer(samples, Number(out.sampleRate) || 44100);
    return { dataB64: wav.toString("base64"), format: "audio/wav" as const };
  });
  synthChain = job.catch(() => {});
  return job;
}

export async function tryLocalOpenAiTtsSynth(
  text: string,
  opts?: {
    baseUrl?: string;
    model?: string;
    voice?: string;
    speed?: number;
    timeoutMs?: number;
    refAudioPath?: string;
    refText?: string;
  },
): Promise<{ dataB64: string; format: string } | null> {
  const endpoint = (opts?.baseUrl ?? process.env.PARTITA_LOCAL_OPENAI_TTS_URL ?? "").trim();
  if (!endpoint) return null;
  const url = endpoint.endsWith("/audio/speech") ? endpoint : `${endpoint.replace(/\/+$/, "")}/v1/audio/speech`;
  const payload: Record<string, unknown> = {
    model: opts?.model || process.env.PARTITA_LOCAL_OPENAI_TTS_MODEL || "Qwen/Qwen3-TTS-12Hz-0.6B-Base",
    voice: opts?.voice || process.env.PARTITA_LOCAL_OPENAI_TTS_VOICE || "default",
    input: text,
    response_format: "wav",
    speed: opts?.speed ?? 1.0,
  };
  if (opts?.refAudioPath && fs.existsSync(opts.refAudioPath)) {
    try {
      const refBuf = fs.readFileSync(opts.refAudioPath);
      if (refBuf.length > 128 && refBuf.length <= 5 * 1024 * 1024) {
        payload.ref_audio_path = opts.refAudioPath;
        payload.reference_audio = refBuf.toString("base64");
        if (opts.refText?.trim()) {
          payload.ref_text = opts.refText.trim();
          payload.reference_text = opts.refText.trim();
        }
      }
    } catch {  }
  }
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(opts?.timeoutMs ?? 8_000),
    });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 128) return null;
    const ct = r.headers.get("content-type") || "audio/wav";
    return { dataB64: buf.toString("base64"), format: ct.includes("mpeg") ? "audio/mpeg" : "audio/wav" };
  } catch {
    return null;
  }
}

export async function probeLocalOpenAiTtsHealth(baseUrl: string): Promise<{ ok: boolean; latencyMs: number; detail: string }> {
  const clean = (baseUrl || "").trim().replace(/\/+$/, "").replace(/\/v1\/audio\/speech$/i, "");
  if (!clean) return { ok: false, latencyMs: 0, detail: "未填写服务端地址" };
  const t0 = Date.now();
  for (const probePath of ["/health", "/v1/models", "/v1/audio/voices"]) {
    try {
      const r = await fetch(`${clean}${probePath}`, { signal: AbortSignal.timeout(2500) });
      if (r.ok || r.status === 405) {
        return { ok: true, latencyMs: Date.now() - t0, detail: `已连通（${probePath} · ${Date.now() - t0}ms）` };
      }
    } catch {  }
  }
  return {
    ok: false,
    latencyMs: Date.now() - t0,
    detail: `未检测到运行中的 Qwen3-TTS 服务（${clean}），合成时会自动无感回落 CPU 离线 MeloTTS`,
  };
}
