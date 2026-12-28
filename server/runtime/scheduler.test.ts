import assert from "node:assert/strict";
import { test } from "node:test";
import { BrainScheduler } from "./scheduler";

test("🕰️ BrainScheduler：统一时钟按间隔调度、记录耗时、异常隔离且默认防重入", async () => {
  const sched = new BrainScheduler();
  const base = 1_700_000_000_000;
  let fastCount = 0;
  let slowCount = 0;
  let releaseSlow!: () => void;
  const slowGate = new Promise<void>((r) => { releaseSlow = r; });

  sched.register({
    id: "fast",
    label: "1秒心跳",
    intervalMs: 1000,
    initialDelayMs: 0,
    run: () => { fastCount++; },
  }, base);

  sched.register({
    id: "slow_async",
    label: "慢速巡检",
    intervalMs: 2000,
    initialDelayMs: 0,
    run: async () => {
      slowCount++;
      await slowGate;
    },
  }, base);

  sched.register({
    id: "boom",
    label: "异常隔离",
    intervalMs: 5000,
    initialDelayMs: 1000,
    run: () => { throw new Error("模拟任务报错"); },
  }, base);

  const t0 = sched.tick(base);
  assert.deepEqual(t0.sort(), ["fast", "slow_async"]);
  assert.equal(fastCount, 1);
  assert.equal(slowCount, 1);

  const t2 = sched.tick(base + 2000);
  assert.deepEqual(t2.sort(), ["boom", "fast"]);
  assert.equal(fastCount, 2);
  assert.equal(slowCount, 1);

  releaseSlow();
  await new Promise((r) => setTimeout(r, 15));

  const snap = sched.snapshot(base + 2500);
  assert.equal(snap.taskCount, 3);
  assert.equal(snap.totalErrors, 1);
  const boomTask = snap.tasks.find((t) => t.id === "boom");
  assert.equal(boomTask?.errors, 1);
  assert.match(boomTask?.lastError ?? "", /模拟任务报错/);
  const slowTask = snap.tasks.find((t) => t.id === "slow_async");
  assert.equal(slowTask?.running, false);
  assert.equal(slowTask?.runs, 1);
});
