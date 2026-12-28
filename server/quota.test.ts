import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY_ACT_CAP, dayStart, quotaView, quotaWhy } from "./quota";
import { SessionGrants, decideAutonomy, type AutonomyInput } from "./autonomy";

const T0 = new Date(2026, 7, 28, 14, 30, 0).getTime();

function cap(over: Partial<AutonomyInput> = {}): AutonomyInput {
  return {
    capId: "mcp:文件:convert", risk: "act", destructive: false, trusted: false,
    stats: { ok: 0, fail: 0, bad: 0 }, now: T0, ...over,
  };
}

test("★ 今天是【本地】的今天 —— 不然主人会在晚上八点看见配额莫名清零", () => {
  const d = new Date(dayStart(T0));
  assert.equal(d.getHours(), 0);
  assert.equal(d.getMinutes(), 0);
  assert.equal(d.getSeconds(), 0);
  assert.equal(d.getDate(), new Date(T0).getDate(), "还得是同一天");
});

test("同一天的任何时刻，算出来的零点是同一个", () => {
  const morning = new Date(2026, 7, 28, 6, 0, 0).getTime();
  const night = new Date(2026, 7, 28, 23, 59, 59).getTime();
  assert.equal(dayStart(morning), dayStart(night));
});

test("跨了一天就换一个零点", () => {
  const tomorrow = new Date(2026, 7, 29, 0, 30, 0).getTime();
  assert.notEqual(dayStart(T0), dayStart(tomorrow));
});

test("没用过就是满的", () => {
  const q = quotaView(0, 40);
  assert.deepEqual(q, { used: 0, cap: 40, left: 40, over: false });
});

test("刚好用满就算到顶（不是超过才算）", () => {
  assert.equal(quotaView(40, 40).over, true);
  assert.equal(quotaView(39, 40).over, false);
});

test("超了也不该报出负数的剩余", () => {
  const q = quotaView(99, 40);
  assert.equal(q.left, 0);
  assert.equal(q.over, true);
});

test("默认上限是个正数", () => {
  assert.ok(DAY_ACT_CAP > 0);
});

test("★ 到顶之后，连主人勾过的免问旗也回到「先问一句」", () => {
  const g = new SessionGrants();
  const v = decideAutonomy(cap({ trusted: true, quotaOver: true }), g);
  assert.equal(v.do, "ask", "免问旗防的是「这一次」，防不住量");
  assert.match(v.why, /上限/);
});

test("★ 到顶之后，刚点过的头也不再顶用", () => {
  const g = new SessionGrants();
  g.grant("mcp:文件:convert", T0);
  assert.equal(decideAutonomy(cap({ quotaOver: true }), g).do, "ask");
});

test("★ 只是降到「先问」，不是拒绝 —— 主人就在跟前说做，那就该做", () => {
  const g = new SessionGrants();
  const v = decideAutonomy(cap({ trusted: true, quotaOver: true }), g);
  assert.notEqual(v.do, "run");
  assert.ok(v.do === "ask", "★一律拒绝会逼主人把整个机制关掉，那才是真没闸了");
});

test("只是查看的不受配额影响 —— 它不改变任何东西", () => {
  const g = new SessionGrants();
  assert.equal(decideAutonomy(cap({ risk: "read", quotaOver: true }), g).do, "run");
});

test("会毁东西的仍然排在最前 —— 配额没到顶也照样问", () => {
  const g = new SessionGrants();
  const v = decideAutonomy(cap({ destructive: true, quotaOver: false }), g);
  assert.equal(v.do, "ask");
  assert.match(v.why, /毁东西/, "★这条的理由不该被配额那条盖掉");
});

test("没到顶就一切照旧", () => {
  const g = new SessionGrants();
  assert.equal(decideAutonomy(cap({ trusted: true, quotaOver: false }), g).do, "run");
  assert.equal(decideAutonomy(cap({ trusted: true }), g).do, "run", "不填这一项也该当没到顶");
});

test("★ 说清是配额挡的 —— 否则主人只会觉得它今天变磨叽了", () => {
  const s = quotaWhy(quotaView(40, 40));
  assert.match(s, /40/);
  assert.match(s, /上限/);
});
