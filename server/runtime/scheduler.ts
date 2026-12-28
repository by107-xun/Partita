import type { RuntimeSchedulerTaskView, RuntimeSchedulerView } from "../../shared/protocol";

export interface ScheduledTaskSpec {
  id: string;
  label: string;
  intervalMs: number;
  initialDelayMs?: number;
  allowOverlap?: boolean;
  run: (now: number) => void | Promise<void>;
}

interface InternalTask {
  spec: ScheduledTaskSpec;
  nextRunAt: number;
  running: boolean;
  runs: number;
  errors: number;
  lastRunAt: number;
  lastDurationMs: number;
  maxDurationMs: number;
  lastError: string;
}

export class BrainScheduler {
  private readonly tasks = new Map<string, InternalTask>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private startedAt = 0;

  register(spec: ScheduledTaskSpec, now = Date.now()): void {
    const id = String(spec.id || "").trim();
    if (!id) throw new Error("scheduler task id 不能为空");
    const intervalMs = Math.max(500, Math.floor(spec.intervalMs));
    const delay = spec.initialDelayMs !== undefined
      ? Math.max(0, Math.floor(spec.initialDelayMs))
      : intervalMs;
    this.tasks.set(id, {
      spec: { ...spec, id, intervalMs },
      nextRunAt: now + delay,
      running: false,
      runs: 0,
      errors: 0,
      lastRunAt: 0,
      lastDurationMs: 0,
      maxDurationMs: 0,
      lastError: "",
    });
  }

  unregister(id: string): boolean {
    return this.tasks.delete(id);
  }

  start(tickIntervalMs = 1000): void {
    if (this.timer) return;
    this.startedAt = Date.now();
    this.timer = setInterval(() => {
      this.tick(Date.now());
    }, Math.max(250, tickIntervalMs));
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  tick(now = Date.now()): string[] {
    const triggered: string[] = [];
    for (const task of this.tasks.values()) {
      if (now < task.nextRunAt) continue;
      if (task.running && !task.spec.allowOverlap) continue;
      task.nextRunAt = now + task.spec.intervalMs;
      task.running = true;
      task.lastRunAt = now;
      triggered.push(task.spec.id);
      const t0 = performance.now();
      const finish = (err?: unknown) => {
        const dur = Math.max(0, Math.round((performance.now() - t0) * 10) / 10);
        task.running = false;
        task.runs += 1;
        task.lastDurationMs = dur;
        if (dur > task.maxDurationMs) task.maxDurationMs = dur;
        if (err !== undefined) {
          task.errors += 1;
          task.lastError = (err instanceof Error ? err.message : String(err)).slice(0, 160);
        } else {
          task.lastError = "";
        }
      };
      try {
        const res = task.spec.run(now);
        if (res && typeof (res as Promise<void>).then === "function") {
          void (res as Promise<void>).then(
            () => finish(),
            (err) => {
              finish(err);
              console.warn(`[调度钟] 任务「${task.spec.label}」异步异常：`, err instanceof Error ? err.message : err);
            },
          );
        } else {
          finish();
        }
      } catch (err) {
        finish(err);
        console.warn(`[调度钟] 任务「${task.spec.label}」同步异常：`, err instanceof Error ? err.message : err);
      }
    }
    return triggered;
  }

  snapshot(now = Date.now()): RuntimeSchedulerView {
    const tasks: RuntimeSchedulerTaskView[] = [...this.tasks.values()]
      .sort((a, b) => a.spec.intervalMs - b.spec.intervalMs || a.spec.id.localeCompare(b.spec.id))
      .map((t) => ({
        id: t.spec.id,
        label: t.spec.label,
        intervalMs: t.spec.intervalMs,
        running: t.running,
        runs: t.runs,
        errors: t.errors,
        lastRunAt: t.lastRunAt || undefined,
        lastDurationMs: t.lastDurationMs,
        maxDurationMs: t.maxDurationMs,
        nextRunInSec: Math.max(0, Math.ceil((t.nextRunAt - now) / 1000)),
        ...(t.lastError ? { lastError: t.lastError } : {}),
      }));
    const totalRuns = tasks.reduce((s, t) => s + t.runs, 0);
    const totalErrors = tasks.reduce((s, t) => s + t.errors, 0);
    return {
      running: this.timer !== null,
      startedAt: this.startedAt || undefined,
      taskCount: tasks.length,
      totalRuns,
      totalErrors,
      tasks,
    };
  }

  clear(): void {
    this.stop();
    this.tasks.clear();
    this.startedAt = 0;
  }
}

export const brainScheduler = new BrainScheduler();
