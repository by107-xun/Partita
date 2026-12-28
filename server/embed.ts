import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { modelPath } from "./paths";
import { modulesRootDir } from "./system/optionalModules";

const SMART_TURN_MODEL = modelPath("smart-turn-v3.2-cpu.onnx");

const MODEL = "Xenova/bge-small-zh-v1.5";
export const VEC_DIM = 512;

const IDLE_UNLOAD_MS = Math.max(
  30_000,
  Number(process.env.PARTITA_EMBED_IDLE_MS) || 30 * 60_000,
);
const WORKER_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "embedWorker.mjs");

interface PendingReq {
  resolve: (v: Record<string, unknown>) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

let worker: ChildProcess | null = null;
let workerReady = false;
let everReady = false;
let initPromise: Promise<boolean> | null = null;
let idleTimer: NodeJS.Timeout | null = null;
let nextReqId = 1;
const pending = new Map<number, PendingReq>();
let stdoutBuf = "";

function clearIdleTimer(): void {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function armIdleTimer(): void {
  clearIdleTimer();
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (pending.size > 0) {
      armIdleTimer();
      return;
    }
    if (worker) {
      console.log("[向量] 闲置超时，自动卸载向量子进程归还原生 ONNX 内存（下次按需自动拉起）");
      shutdownEmbedWorker();
    }
  }, IDLE_UNLOAD_MS);
  idleTimer.unref?.();
}

function failAllPending(reason: string): void {
  for (const [, p] of pending) {
    clearTimeout(p.timer);
    p.reject(new Error(reason));
  }
  pending.clear();
}

function sendRpc(cmd: string, payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    if (!worker || !worker.stdin || worker.killed) {
      reject(new Error("embed_worker_not_running"));
      return;
    }
    const id = nextReqId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`embed_worker_timeout:${cmd}`));
    }, timeoutMs);
    timer.unref?.();
    pending.set(id, { resolve, reject, timer });
    try {
      worker.stdin.write(`${JSON.stringify({ id, cmd, ...payload })}\n`);
    } catch (e) {
      pending.delete(id);
      clearTimeout(timer);
      reject(e instanceof Error ? e : new Error(String(e)));
    }
  });
}

function spawnWorkerProcess(): ChildProcess {
  stdoutBuf = "";
  const child = spawn(process.execPath, ["--max-old-space-size=512", WORKER_SCRIPT], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env: { ...process.env, PARTITA_MODULES_DIR: modulesRootDir() },
  });
  try {
    if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {  }

  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    stdoutBuf += chunk;
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() ?? "";
    for (const line of lines) {
      const s = line.trim();
      if (!s) continue;
      let msg: { id?: number; ok?: boolean; error?: string; [k: string]: unknown };
      try { msg = JSON.parse(s) as typeof msg; } catch { continue; }
      const id = Number(msg.id);
      const p = pending.get(id);
      if (!p) continue;
      pending.delete(id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg);
      else p.reject(new Error(String(msg.error ?? "embed_worker_error")));
    }
  });

  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", () => {  });

  child.on("close", () => {
    if (worker === child) {
      worker = null;
      workerReady = false;
      clearIdleTimer();
      failAllPending("embed_worker_closed");
    }
  });
  child.on("error", () => {
    if (worker === child) {
      worker = null;
      workerReady = false;
      clearIdleTimer();
      failAllPending("embed_worker_spawn_error");
    }
  });

  worker = child;
  return child;
}

async function ensureWorkerReady(): Promise<boolean> {
  if (worker && workerReady) {
    armIdleTimer();
    return true;
  }
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      if (!worker) spawnWorkerProcess();
      await sendRpc("init", { cacheDir: modelPath("tfjs-cache") }, 60_000);
      workerReady = true;
      everReady = true;
      armIdleTimer();
      return true;
    } catch (e: unknown) {
      console.warn("[向量] 嵌入子进程加载失败（召回退回关键词 bigram）：", (e as Error)?.message ?? e);
      shutdownEmbedWorker();
      return false;
    } finally {
      initPromise = null;
    }
  })();
  return initPromise;
}

export function shutdownEmbedWorker(): void {
  clearIdleTimer();
  const child = worker;
  worker = null;
  workerReady = false;
  failAllPending("embed_worker_shutdown");
  if (!child) return;
  try { child.stdin?.end(); } catch {  }
  try { child.kill(); } catch {  }
}

export function embedWorkerStatus(): { available: boolean; resident: boolean; pid: number | null } {
  return {
    available: everReady || workerReady,
    resident: Boolean(worker && workerReady),
    pid: worker?.pid ?? null,
  };
}

export async function initEmbed(): Promise<void> {
  const ok = await ensureWorkerReady();
  if (ok) {
    console.log(`[向量] 嵌入子进程就绪 ${MODEL}（${VEC_DIM}维 · 独立进程零主线程阻塞）`);
  }
}

export function embedReady(): boolean {
  return workerReady || everReady;
}

export async function embedText(text: string): Promise<Float32Array | null> {
  const t = (text || "").trim();
  if (!t || (!workerReady && !everReady)) return null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const ok = await ensureWorkerReady();
      if (!ok) return null;
      const res = await sendRpc("embed", { text: t }, 15_000);
      armIdleTimer();
      const b64 = typeof res.b64 === "string" ? res.b64 : "";
      if (!b64) return null;
      const buf = Buffer.from(b64, "base64");
      if (buf.byteLength !== VEC_DIM * 4) return null;
      const out = new Float32Array(VEC_DIM);
      for (let i = 0; i < VEC_DIM; i++) out[i] = buf.readFloatLE(i * 4);
      return out;
    } catch (e: unknown) {
      const msg = (e as Error)?.message ?? String(e);
      if (attempt === 0 && /embed_worker_shutdown|embed_worker_exited|embed_worker_not_running/.test(msg)) {
        continue;
      }
      console.warn("[向量] 编码失败：", msg);
      return null;
    }
  }
  return null;
}

export async function embedBatch(texts: readonly string[], chunkSize = 48): Promise<(Float32Array | null)[]> {
  if (!texts.length || (!workerReady && !everReady)) return texts.map(() => null);
  const ok = await ensureWorkerReady();
  if (!ok) return texts.map(() => null);
  const out: (Float32Array | null)[] = new Array(texts.length).fill(null);
  const step = Math.max(1, Math.min(128, chunkSize));
  for (let start = 0; start < texts.length; start += step) {
    const slice = texts.slice(start, start + step);
    try {
      const res = await sendRpc("embed_batch", { texts: slice }, 45_000);
      armIdleTimer();
      const b64 = typeof res.b64 === "string" ? res.b64 : "";
      const valid = Array.isArray(res.valid) ? res.valid : [];
      if (!b64) continue;
      const buf = Buffer.from(b64, "base64");
      if (buf.byteLength !== slice.length * VEC_DIM * 4) continue;
      for (let i = 0; i < slice.length; i++) {
        if (!valid[i]) continue;
        const vec = new Float32Array(VEC_DIM);
        const base = i * VEC_DIM * 4;
        for (let j = 0; j < VEC_DIM; j++) vec[j] = buf.readFloatLE(base + j * 4);
        out[start + i] = vec;
      }
    } catch (e: unknown) {
      console.warn("[向量] 批量编码分片失败：", (e as Error)?.message ?? e);
    }
  }
  return out;
}

export function vecToBuf(v: Float32Array): Buffer { return Buffer.from(v.buffer, v.byteOffset, v.byteLength); }

export function smartTurnAvailable(): boolean {
  return process.env.PARTITA_SMART_TURN !== "0" && fs.existsSync(SMART_TURN_MODEL);
}

export async function predictSmartTurn(
  samples: Float32Array,
  timeoutMs = 1500,
): Promise<{ prob: number; complete: boolean } | null> {
  if (!smartTurnAvailable() || samples.length < 1600) return null;
  if (!worker || worker.killed) {
    spawnWorkerProcess();
  }
  armIdleTimer();
  const tail = samples.length > 128_000 ? samples.subarray(samples.length - 128_000) : samples;
  const pcmB64 = Buffer.from(tail.buffer, tail.byteOffset, tail.byteLength).toString("base64");
  try {
    const res = await sendRpc("smart_turn", { modelFile: SMART_TURN_MODEL, pcmB64 }, timeoutMs);
    const prob = Number(res.prob);
    if (!Number.isFinite(prob)) return null;
    return { prob, complete: Boolean(res.complete) };
  } catch {
    return null;
  }
}
