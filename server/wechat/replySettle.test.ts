import assert from "node:assert/strict";
import { test } from "node:test";
import type { WxMessage } from "./pullClient";
import { ReplySettle } from "./replySettle";

const m = (id: string, ts: number): WxMessage => ({ id, sender: "x", name: "阿木", ts, type: 1, content: `第${id}句`, self: false } as WxMessage);

test("⏳ 回复推荐等对方说完：最后一批后静 30 秒、没有没读的叮才拟；两批合成一次；刷屏最多等 3 分钟", () => {
  const runs: { wxid: string; ids: string[] }[] = [];
  let pending = false;
  const s = new ReplySettle({ morePending: () => pending, run: (wxid, msgs) => runs.push({ wxid, ids: msgs.map((x) => x.id) }), settleMs: 30_000, maxMs: 180_000 });
  s.add("a", [m("1", 1)], 0);
  s.tick(20_000);
  assert.equal(runs.length, 0, "还没静够");
  s.add("a", [m("1", 1), m("2", 25)], 25_000);
  s.tick(50_000);
  assert.equal(runs.length, 0, "第二批之后重新数");
  pending = true;
  s.tick(60_000);
  assert.equal(runs.length, 0, "还有没读的叮，再等等");
  pending = false;
  s.tick(61_000);
  assert.deepEqual(runs, [{ wxid: "a", ids: ["1", "2"] }]);

  pending = true;
  s.add("b", [m("9", 1)], 100_000);
  s.tick(279_000);
  assert.equal(runs.length, 1);
  s.tick(280_000);
  assert.equal(runs.at(-1)?.wxid, "b");
  assert.equal(s.size, 0);

  const now: string[] = [];
  new ReplySettle({ morePending: () => true, run: (w) => now.push(w), settleMs: 0 }).add("c", [m("5", 1)], 0);
  assert.deepEqual(now, ["c"]);
});

test("下一批补充会撤销上一稿，主人回表情立即收卡，下一轮从新问题开始", () => {
  const runs: { texts: string[]; current: () => boolean }[] = [];
  let changes = 0;
  const s = new ReplySettle({ settleMs: 10, morePending: () => false, onAdvance: () => changes++,
    run: (_, msgs, current) => runs.push({ texts: msgs.filter(m => !m.self).map(m => m.id), current }) });
  s.add("a", [m("1", 1)], 0);
  s.tick(10);
  s.add("a", [m("2", 2)], 12);
  assert.equal(runs[0].current(), false);
  s.tick(22);
  assert.deepEqual(runs[1].texts, ["1", "2"]);
  const owner = { ...m("3", 2), self: true, type: 47, content: "" };
  s.add("a", [owner], 25);
  assert.equal(s.size, 0);
  assert.equal(runs[1].current(), false);
  s.add("a", [owner, m("4", 2)], 27);
  s.tick(37);
  assert.deepEqual(runs[2].texts, ["4"]);
  assert.equal(changes, 4);
});
