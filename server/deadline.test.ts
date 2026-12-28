import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_REARM, STARVED_RATIO, deadline, starved } from "./deadline";

test("正常响应慢 ≠ 睡过头", () => {
  assert.equal(starved(2000, 2000), false);
  assert.equal(starved(2000, 2010), false);
  assert.equal(starved(2000, 3999), false);
});

test("★ 睡过头才算数：真实流逝到了预算的两倍", () => {
  assert.equal(starved(2000, 4000), true);
  assert.equal(starved(2000, 12000), true, "真机那 12 秒");
  assert.equal(STARVED_RATIO, 2);
});

function fakeTimers() {
  let now = 0;
  let seq = 0;
  const jobs = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    schedule: ((fn: () => void, ms: number) => {
      const id = ++seq;
      jobs.set(id, { at: now + ms, fn });
      return id as unknown as NodeJS.Timeout;
    }),
    cancel: ((t: NodeJS.Timeout) => { jobs.delete(t as unknown as number); }),
    freeze(ms: number) {
      now += ms;
      for (const [id, j] of [...jobs]) if (j.at <= now) { jobs.delete(id); j.fn(); }
    },
    pending: () => jobs.size,
  };
}

test("★★★ 真机那一幕：挂完闹钟事件循环被堵死 12 秒 → 不许算对面超时", () => {
  const T = fakeTimers();
  const d = deadline(2000, "探 ollama 活没活", T.now, T.schedule, T.cancel);
  T.freeze(12_000);
  assert.equal(d.signal.aborted, false, "★ 这一觉不算数——ollama 压根没被问到");
  assert.equal(T.pending(), 1, "重新计时了，闹钟还挂着");
});

test("重新计时之后，对面再不答就真掐", () => {
  const T = fakeTimers();
  const d = deadline(2000, "", T.now, T.schedule, T.cancel);
  T.freeze(12_000);
  T.freeze(2_000);
  assert.equal(d.signal.aborted, true);
});

test("★ 只让一次 —— 再让下去就成了「没有超时」", () => {
  const T = fakeTimers();
  const d = deadline(2000, "", T.now, T.schedule, T.cancel);
  T.freeze(12_000);
  assert.equal(d.signal.aborted, false);
  T.freeze(12_000);
  assert.equal(d.signal.aborted, true, "超时得还能超——真连不上时要赶紧退回云端，不能吊着");
  assert.equal(MAX_REARM, 1);
});

test("请求回来了 → done() 把闹钟摘掉，之后再冻也不会 abort", () => {
  const T = fakeTimers();
  const d = deadline(2000, "", T.now, T.schedule, T.cancel);
  d.done();
  T.freeze(99_999);
  assert.equal(d.signal.aborted, false);
  assert.equal(T.pending(), 0);
});
