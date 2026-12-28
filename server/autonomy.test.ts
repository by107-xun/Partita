import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GRANT_MAX_USES, GRANT_MS, STREAK_FOR_OFFER,
  SessionGrants, decideAutonomy, type AutonomyInput,
  wantsNoMoreAsking,
} from "./autonomy";

const T0 = 1_700_000_000_000;
function cap(over: Partial<AutonomyInput> = {}): AutonomyInput {
  return {
    capId: "mcp:文件:convert", risk: "act", destructive: false, trusted: false,
    stats: { ok: 0, fail: 0, bad: 0 }, now: T0, ...over,
  };
}

test("★ 会毁东西的永远问——战绩再好也撬不动", () => {
  const g = new SessionGrants();
  const d = cap({ destructive: true, stats: { ok: 999, fail: 0, bad: 0 } });
  assert.equal(decideAutonomy(d, g).do, "ask");
  assert.equal(decideAutonomy({ ...d, trusted: true }, g).do, "ask", "连主人勾过的旗都压不过它");
});

test("★ 「删这个」答应了，不等于「那个也删」答应了", () => {
  const g = new SessionGrants();
  g.grant("mcp:文件:rm", T0);
  assert.equal(decideAutonomy(cap({ capId: "mcp:文件:rm", destructive: true }), g).do, "ask",
    "破坏性那条必须压过刚点过的头，否则一次点头能连删一串");
});

test("★ 主人说过一次「不对」，就再也不给它挣了", () => {
  const g = new SessionGrants();
  const d = cap({ stats: { ok: 100, fail: 0, bad: 1 } });
  assert.equal(decideAutonomy(d, g).do, "ask");
  assert.match(decideAutonomy(d, g).why, /办得不对/);
});

test("★ 砸过就不够格——「它办这事很稳」正是这条路的全部前提", () => {
  const g = new SessionGrants();
  assert.equal(decideAutonomy(cap({ stats: { ok: 50, fail: 1, bad: 0 } }), g).do, "ask");
});

test("只是看看的本来就不问", () => {
  assert.equal(decideAutonomy(cap({ risk: "read" }), new SessionGrants()).do, "run");
});

test("主人在控制台勾过「别再问我」的，直接做", () => {
  assert.equal(decideAutonomy(cap({ trusted: true }), new SessionGrants()).do, "run");
});

test("刚攒够战绩的，还是问——只是顺带问一句以后还用不用问", () => {
  const g = new SessionGrants();
  const v = decideAutonomy(cap({ stats: { ok: STREAK_FOR_OFFER, fail: 0, bad: 0 } }), g);
  assert.equal(v.do, "offer", "★战绩换来的是【少问一次的机会】，不是自动放行——通行证只能主人自己发");
});

test("没攒够就老老实实问", () => {
  const g = new SessionGrants();
  assert.equal(decideAutonomy(cap({ stats: { ok: STREAK_FOR_OFFER - 1, fail: 0, bad: 0 } }), g).do, "ask");
});

test("主人半分钟前才说「行」，别再问一遍", () => {
  const g = new SessionGrants();
  g.grant("mcp:文件:convert", T0);
  assert.equal(decideAutonomy(cap({ now: T0 + 30_000 }), g).do, "run");
});

test("★ 过了时限就重新问——他早走开了", () => {
  const g = new SessionGrants();
  g.grant("mcp:文件:convert", T0);
  assert.equal(decideAutonomy(cap({ now: T0 + GRANT_MS }), g).do, "ask");
});

test("★ 一次点头有次数上限——答应转一个文件，不是答应转四十个", () => {
  const g = new SessionGrants();
  g.grant("mcp:文件:convert", T0);
  for (let i = 0; i < GRANT_MAX_USES; i++) {
    assert.equal(decideAutonomy(cap(), g).do, "run", `第 ${i + 1} 次该放行`);
    g.use("mcp:文件:convert", T0);
  }
  assert.equal(decideAutonomy(cap(), g).do, "ask", "用完了就得重新问");
});

test("★ 判定不消耗次数，动手才消耗——否则上限形同虚设", () => {
  const g = new SessionGrants();
  g.grant("x", T0);
  for (let i = 0; i < 20; i++) g.has("x", T0);
  assert.equal(g.has("x", T0), true, "光问「能不能」不该把额度问没了");
});

test("换个能力就不作数了", () => {
  const g = new SessionGrants();
  g.grant("mcp:文件:convert", T0);
  assert.equal(decideAutonomy(cap({ capId: "mcp:邮件:send" }), g).do, "ask");
});

test("主人说这个办错了 → 剩下的次数当场作废", () => {
  const g = new SessionGrants();
  g.grant("mcp:文件:convert", T0);
  g.revoke("mcp:文件:convert");
  assert.equal(decideAutonomy(cap(), g).do, "ask");
});

test("空 capId 不该凭空拿到授权", () => {
  const g = new SessionGrants();
  g.grant("", T0);
  assert.equal(g.has("", T0), false);
});

test("清空之后一切归零", () => {
  const g = new SessionGrants();
  g.grant("x", T0);
  g.clear();
  assert.equal(g.has("x", T0), false);
});

test("★ 明说不用问的，认下来", () => {
  for (const t of ["以后不用问了", "别问了", "不用再问我", "以后都不用问", "不必确认了", "以后不要每次都问"]) {
    assert.equal(wantsNoMoreAsking(t), true, `「${t}」该认成不用再问`);
  }
});

test("★ 光是答应，不等于以后都别问", () => {
  for (const t of ["好", "嗯", "行吧", "可以", "去吧", "以后我自己弄", "以后再说", "好，你去做"]) {
    assert.equal(wantsNoMoreAsking(t), false, `「${t}」只是答应这一次，不该拿去发通行证`);
  }
});

test("「不用，问我一下」不能被认成不用问", () => {
  assert.equal(wantsNoMoreAsking("不用，问我一下"), false, "隔着标点的两个词凑不成一句授权");
});

test("空话不作数", () => {
  assert.equal(wantsNoMoreAsking(""), false);
  assert.equal(wantsNoMoreAsking("   "), false);
});

test("★ 还剩几次要报得准——这是给控制台看的，闸门看不见就不算闸门", () => {
  const g = new SessionGrants();
  assert.equal(g.left("x", T0), 0, "没点过头就是 0");
  g.grant("x", T0);
  assert.equal(g.left("x", T0), GRANT_MAX_USES);
  g.use("x", T0);
  assert.equal(g.left("x", T0), GRANT_MAX_USES - 1);
  assert.equal(g.left("x", T0 + GRANT_MS), 0, "过期的别报成还剩几次");
});

test("🔒 隐私阻断与未登记读回校验压过免问旗与会话授权", () => {
  const g = new SessionGrants();
  g.grant("mcp:remote:write", T0);
  const priv = decideAutonomy(cap({ capId: "mcp:remote:write", trusted: true, privacyBlocked: true }), g);
  assert.equal(priv.do, "ask");
  assert.match(priv.why, /隐私模式/);

  const rb = decideAutonomy(cap({ capId: "mcp:remote:write", trusted: true, readbackBlocked: "写动作未登记读回校验" }), g);
  assert.equal(rb.do, "ask");
  assert.match(rb.why, /读回/);
});
