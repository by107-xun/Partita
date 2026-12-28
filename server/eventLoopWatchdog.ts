import fs from "node:fs";
import type http from "node:http";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { isLoopback } from "./access";
import { dataPath } from "./paths";

export interface EventLoopStallEntry {
  at: number;
  stallMs: number;
  phases: string[];
  rssMb: number;
  heapMb: number;
  p99Ms?: number;
}

export interface BgQueueHealth {
  running: string | null;
  pending: number;
  completed: number;
  failed: number;
  deduped: number;
  lastSlowTask: { label: string; durationMs: number; at: number } | null;
}

const activePhases = new Map<string, number>();
const recentStalls: EventLoopStallEntry[] = [];
const MAX_STALL_HISTORY = 32;
const STALL_RECORD_MS = 500;
const STALL_WARN_MS = 1_500;
const TICK_MS = 1_000;
const MAX_DIAG_LOG_BYTES = 256 * 1024;

let started = false;
let maxStallMs = 0;

export function enterBrainPhase(name: string): () => void {
  activePhases.set(name, (activePhases.get(name) ?? 0) + 1);
  let left = false;
  return () => {
    if (left) return;
    left = true;
    const n = (activePhases.get(name) ?? 1) - 1;
    if (n <= 0) activePhases.delete(name);
    else activePhases.set(name, n);
  };
}

export async function withBrainPhase<T>(name: string, fn: () => Promise<T> | T): Promise<T> {
  const leave = enterBrainPhase(name);
  try {
    return await fn();
  } finally {
    leave();
  }
}

export function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function appendSlowDiagLog(entry: EventLoopStallEntry): void {
  try {
    const file = dataPath("stall-diagnostics.jsonl");
    try {
      const st = fs.statSync(file);
      if (st.size > MAX_DIAG_LOG_BYTES) {
        fs.writeFileSync(file, "", "utf8");
      }
    } catch {  }
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, "utf8");
  } catch {  }
}

export function startEventLoopWatchdog(): void {
  if (started) return;
  started = true;

  let hist: ReturnType<typeof monitorEventLoopDelay> | null = null;
  try {
    hist = monitorEventLoopDelay({ resolution: 50 });
    hist.enable();
  } catch {  }

  let lastTick = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    const driftMs = Math.max(0, now - lastTick - TICK_MS);
    lastTick = now;
    if (driftMs >= STALL_RECORD_MS) {
      if (driftMs > maxStallMs) maxStallMs = driftMs;
      const mem = process.memoryUsage();
      const rssMb = Math.round(mem.rss / (1024 * 1024));
      const heapMb = Math.round(mem.heapUsed / (1024 * 1024));
      const phases = Array.from(activePhases.keys());
      const p99Ms = hist ? Math.round(hist.percentile(99) / 1e6) : 0;
      const entry: EventLoopStallEntry = { at: now, stallMs: driftMs, phases, rssMb, heapMb, ...(p99Ms ? { p99Ms } : {}) };
      recentStalls.unshift(entry);
      if (recentStalls.length > MAX_STALL_HISTORY) recentStalls.length = MAX_STALL_HISTORY;
      if (driftMs >= STALL_WARN_MS) {
        appendSlowDiagLog(entry);
        console.warn(
          `[大脑·卡顿监测] 主线程阻塞 ${(driftMs / 1000).toFixed(2)}s`
          + `（活跃阶段：${phases.length ? phases.join("、") : "无标注"}｜RSS ${rssMb}MB｜堆 ${heapMb}MB${p99Ms ? `｜p99 ${p99Ms}ms` : ""}）`,
        );
      }
      hist?.reset();
    }
  }, TICK_MS);
  timer.unref?.();
}

export function getEventLoopHealth(): {
  activePhases: string[];
  maxStallMs: number;
  recentStalls: EventLoopStallEntry[];
} {
  return {
    activePhases: Array.from(activePhases.keys()),
    maxStallMs,
    recentStalls: [...recentStalls],
  };
}

interface QueuedBgJob {
  label: string;
  dedupeKey?: string;
  run: () => Promise<void> | void;
}

const bgQueue: QueuedBgJob[] = [];
const queuedKeys = new Set<string>();
let bgRunningLabel: string | null = null;
let bgCompleted = 0;
let bgFailed = 0;
let bgDeduped = 0;
let bgLastSlowTask: { label: string; durationMs: number; at: number } | null = null;
let bgDraining = false;

async function drainBgQueue(): Promise<void> {
  if (bgDraining) return;
  bgDraining = true;
  try {
    while (bgQueue.length > 0) {
      await yieldEventLoop();
      const job = bgQueue.shift()!;
      if (job.dedupeKey) queuedKeys.delete(job.dedupeKey);
      bgRunningLabel = job.label;
      const t0 = Date.now();
      try {
        await withBrainPhase(`bg:${job.label}`, job.run);
        bgCompleted++;
      } catch (e) {
        bgFailed++;
        console.warn(`[后台队列] 任务「${job.label}」出错：`, e instanceof Error ? e.message : e);
      } finally {
        const dur = Date.now() - t0;
        if (dur >= STALL_RECORD_MS) {
          bgLastSlowTask = { label: job.label, durationMs: dur, at: Date.now() };
        }
        bgRunningLabel = null;
      }
    }
  } finally {
    bgDraining = false;
  }
}

export function enqueueLowPriorityTask(
  label: string,
  run: () => Promise<void> | void,
  opts: { dedupeKey?: string } = {},
): boolean {
  if (opts.dedupeKey && queuedKeys.has(opts.dedupeKey)) {
    bgDeduped++;
    return false;
  }
  if (opts.dedupeKey) queuedKeys.add(opts.dedupeKey);
  bgQueue.push({ label, dedupeKey: opts.dedupeKey, run });
  void drainBgQueue();
  return true;
}

export function getBgQueueHealth(): BgQueueHealth {
  return {
    running: bgRunningLabel,
    pending: bgQueue.length,
    completed: bgCompleted,
    failed: bgFailed,
    deduped: bgDeduped,
    lastSlowTask: bgLastSlowTask ? { ...bgLastSlowTask } : null,
  };
}

export function _resetBgQueueForTest(): void {
  bgQueue.length = 0;
  queuedKeys.clear();
  bgRunningLabel = null;
  bgCompleted = 0;
  bgFailed = 0;
  bgDeduped = 0;
  bgLastSlowTask = null;
  bgDraining = false;
}

export function handleSystemDiagnosticsHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): boolean {
  const url = req.url || "";
  if (req.method !== "GET" || (url !== "/api/system/diagnostics" && !url.startsWith("/api/system/diagnostics?"))) {
    return false;
  }
  if (!isLoopback(req.socket.remoteAddress)) {
    res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "loopback_only" }));
    return true;
  }
  const mem = process.memoryUsage();
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify({
    ok: true,
    uptimeSec: Math.round(process.uptime()),
    memoryMb: {
      rss: Math.round(mem.rss / (1024 * 1024)),
      heapUsed: Math.round(mem.heapUsed / (1024 * 1024)),
      heapTotal: Math.round(mem.heapTotal / (1024 * 1024)),
      external: Math.round(mem.external / (1024 * 1024)),
      arrayBuffers: Math.round(mem.arrayBuffers / (1024 * 1024)),
    },
    eventLoop: getEventLoopHealth(),
    bgQueue: getBgQueueHealth(),
  }));
  return true;
}
