import assert from "node:assert/strict";
import { test } from "node:test";
import { OrderedTtsPipeline } from "./ttsPipeline";
import { splitFirstClause } from "./ttsText";

test("⚡ 首句流式早切：在第一个自然停顿（≥6实字）切出，不切未闭合神态括号和数字分隔符", () => {
  const r1 = splitFirstClause("好呀，我已经帮你把隔空遥控打开了，待会儿伸手就能滑屏");
  assert.ok(r1);
  assert.equal(r1.clause, "好呀，我已经帮你把隔空遥控打开了，");
  assert.equal(r1.rest, "待会儿伸手就能滑屏");

  assert.equal(splitFirstClause("好呀，我先"), null);

  assert.equal(splitFirstClause("（轻轻一笑，歪了歪头"), null);
  const r2 = splitFirstClause("（轻轻一笑）我已经帮你把灯关好啦，早点休息");
  assert.ok(r2);
  assert.equal(r2.clause, "（轻轻一笑）我已经帮你把灯关好啦，");
  assert.equal(r2.rest, "早点休息");

  assert.equal(splitFirstClause("预算大概1,000块左右"), null);
  assert.equal(splitFirstClause("明天下午12:30出发"), null);
  const r3 = splitFirstClause("明天下午12:30出发，记得带伞");
  assert.ok(r3);
  assert.equal(r3.clause, "明天下午12:30出发，");
});

test("⚡ 有序预取管线：云端首句先确立锁，随后 2 路并发预合成，且严格按 FIFO 顺序吐出", async () => {
  const pipe = new OrderedTtsPipeline<string>(2);
  let lockedEngine: "cloud" | "msedge" | null = null;
  let active = 0;
  let maxConcurrent = 0;
  const startedOrder: string[] = [];
  const emittedOrder: string[] = [];

  const defer = (ms: number, label: string, onStart?: () => void) => async () => {
    startedOrder.push(label);
    active++;
    if (active > maxConcurrent) maxConcurrent = active;
    onStart?.();
    await new Promise((r) => setTimeout(r, ms));
    active--;
    if (label === "p1") lockedEngine = "cloud";
    return label;
  };

  let doneCount = 0;
  let resolveAll!: () => void;
  const allDone = new Promise<void>((r) => { resolveAll = r; });

  const specs: Array<[string, number]> = [["p1", 30], ["p2", 80], ["p3", 15]];
  for (const [label, ms] of specs) {
    pipe.enqueue({
      gen: 1,
      waitLock: () => lockedEngine === null,
      canConcurrent: () => lockedEngine === "cloud",
      isAborted: () => false,
      synthesize: defer(ms, label),
      onReady: (res) => emittedOrder.push(res),
      onFinally: () => { if (++doneCount === specs.length) resolveAll(); },
    });
  }

  await Promise.resolve();
  assert.deepEqual(startedOrder, ["p1"]);
  await allDone;
  assert.equal(maxConcurrent, 2, "锁确立后 p2 与 p3 应并发预合成");
  assert.deepEqual(emittedOrder, ["p1", "p2", "p3"], "落音必须严格保持 FIFO 顺序");
});

test("🛡 有序预取管线：msedge 模式保持严格串行（concurrency=1）；打断后丢弃在途和排队音频", async () => {
  const pipe = new OrderedTtsPipeline<string>(2);
  let active = 0;
  let maxConcurrent = 0;
  const emitted: string[] = [];
  let aborted = false;

  let doneCount = 0;
  let resolveAll!: () => void;
  const allDone = new Promise<void>((r) => { resolveAll = r; });

  for (const label of ["e1", "e2", "e3"]) {
    pipe.enqueue({
      gen: 2,
      waitLock: () => false,
      canConcurrent: () => false,
      isAborted: () => aborted,
      synthesize: async () => {
        active++;
        if (active > maxConcurrent) maxConcurrent = active;
        await new Promise((r) => setTimeout(r, 20));
        active--;
        if (label === "e1") aborted = true;
        return label;
      },
      onReady: (res) => emitted.push(res),
      onFinally: () => { if (++doneCount === 3) resolveAll(); },
    });
  }

  await allDone;
  assert.equal(maxConcurrent, 1, "msedge 模式绝不并发");
  assert.deepEqual(emitted, [], "打断后已算完与排队的音频都不再落音");
});
