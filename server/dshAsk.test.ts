import assert from "node:assert/strict";
import { test } from "node:test";
import { ASK_TIMEOUT_MS, answerAsk, askCount, askOwner, cancelAllAsks, cancelAsk, latestAskId, oneAtATime } from "./dshAsk";

test("★ 口头答应：他说了好，那件事就放行", async () => {
  const p = askOwner("call-1");
  assert.equal(askCount(), 1);
  assert.equal(answerAsk("call-1", "allow"), true);
  assert.equal(await p, "allow");
  assert.equal(askCount(), 0, "收完场要把自己摘掉");
});

test("★★★ 超时 = 拒绝，绝不是放行", async () => {
  assert.equal(await askOwner("call-timeout", undefined, 5), "reject");
});

test("★★★ 超时之后再说「好」不算数", async () => {
  const p = askOwner("call-late", undefined, 5);
  assert.equal(await p, "reject");
  assert.equal(answerAsk("call-late", "allow"), false, "过期的答复必须报 false，别静默吞掉");
});

test("★★ 只认第一次答复 —— 第二句「好」不许把已经拒了的事翻过来", async () => {
  const p = askOwner("call-twice");
  assert.equal(answerAsk("call-twice", "reject"), true);
  assert.equal(answerAsk("call-twice", "allow"), false);
  assert.equal(await p, "reject");
});

test("★★ dsh 撤了请求 → cancelled，那不是拒绝", async () => {
  const ac = new AbortController();
  const p = askOwner("call-abort", ac.signal);
  ac.abort();
  assert.equal(await p, "cancelled");
});

test("★ 请求递进来时就已经撤了 —— 别挂上去", async () => {
  const ac = new AbortController();
  ac.abort();
  assert.equal(await askOwner("call-dead", ac.signal), "cancelled");
  assert.equal(askCount(), 0);
});

test("★★ 同一个 id 又问一次 → 旧的按取消收掉，不许两个一起挂着", async () => {
  const first = askOwner("call-same", undefined, 60_000);
  const second = askOwner("call-same", undefined, 60_000);
  assert.equal(await first, "cancelled", "旧的必须有个收场，不然那个 Promise 永远挂着");
  assert.equal(askCount(), 1);
  assert.equal(answerAsk("call-same", "allow"), true);
  assert.equal(await second, "allow");
});

test("★ 主人说「好」时不会报 id —— 认最近挂上的那一件", async () => {
  const a = askOwner("call-a", undefined, 60_000);
  const b = askOwner("call-b", undefined, 60_000);
  assert.equal(latestAskId(), "call-b");
  answerAsk(latestAskId()!, "allow");
  assert.equal(await b, "allow");
  cancelAsk("call-a");
  assert.equal(await a, "cancelled");
});

test("★ 全撤：重启/喊停时别留下永远挂着的 Promise", async () => {
  const a = askOwner("x1", undefined, 60_000);
  const b = askOwner("x2", undefined, 60_000);
  assert.equal(cancelAllAsks(), 2);
  assert.equal(await a, "cancelled");
  assert.equal(await b, "cancelled");
  assert.equal(askCount(), 0);
});

test("★ 时限跟 index.ts 那个待确认的时限对齐 —— 不然会「卡片过期了，dsh 还在等」", () => {
  assert.equal(ASK_TIMEOUT_MS, 3 * 60_000);
});

test("★★ 一次只问一件：两件活前后脚要权限，第二个问题等第一个答完才问出口", async () => {
  const q = oneAtATime();
  const said: string[] = [];
  let answerFirst!: () => void;
  const first = q(() => new Promise<string>((res) => { said.push("问1"); answerFirst = () => res("allow"); }));
  const second = q(async () => { said.push("问2"); return "reject"; });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(said, ["问1"], "第一个还没答，第二个不许问出口");
  answerFirst();
  assert.equal(await first, "allow");
  assert.equal(await second, "reject");
  assert.deepEqual(said, ["问1", "问2"]);
});

test("★ 前一个出错也不许把后面的卡死", async () => {
  const q = oneAtATime();
  await assert.rejects(q(async () => { throw new Error("炸了"); }), /炸了/);
  assert.equal(await q(async () => "ok"), "ok");
});
