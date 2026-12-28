import assert from "node:assert/strict";
import { test } from "node:test";
import {
  _resetBgQueueForTest,
  enqueueLowPriorityTask,
  getBgQueueHealth,
  getEventLoopHealth,
  withBrainPhase,
} from "./eventLoopWatchdog";

test("🩺🐢 P2 后台低优协作队列：单并发串行、dedupeKey 去重、阶段归因与错误隔离", async () => {
  _resetBgQueueForTest();
  const order: string[] = [];
  let seenPhaseDuringRun = false;

  enqueueLowPriorityTask("jobA", async () => {
    order.push("A-start");
    seenPhaseDuringRun = getEventLoopHealth().activePhases.includes("bg:jobA");
    await new Promise((r) => setTimeout(r, 15));
    order.push("A-end");
  }, { dedupeKey: "k1" });

  enqueueLowPriorityTask("jobB", () => { order.push("B"); }, { dedupeKey: "k2" });
  const dupAccepted = enqueueLowPriorityTask("jobB-dup", () => { order.push("B-dup"); }, { dedupeKey: "k2" });
  assert.equal(dupAccepted, false, "同 dedupeKey 尚在队列中时应合并去重");

  enqueueLowPriorityTask("jobFail", () => {
    order.push("fail");
    throw new Error("boom");
  });
  enqueueLowPriorityTask("jobC", () => { order.push("C"); });

  await new Promise((r) => setTimeout(r, 90));
  assert.deepEqual(order, ["A-start", "A-end", "B", "fail", "C"], "应严格按单并发串行执行且隔离错误");
  assert.equal(seenPhaseDuringRun, true, "执行期间必须自动标注 bg:<label> 阶段供 Watchdog 归因");

  const snap = getBgQueueHealth();
  assert.equal(snap.completed, 3);
  assert.equal(snap.failed, 1);
  assert.equal(snap.deduped, 1);
  assert.equal(snap.running, null);
  assert.equal(snap.pending, 0);

  const v = await withBrainPhase("unitTestPhase", () => {
    assert.ok(getEventLoopHealth().activePhases.includes("unitTestPhase"));
    return 42;
  });
  assert.equal(v, 42);
  assert.equal(getEventLoopHealth().activePhases.includes("unitTestPhase"), false);
});
