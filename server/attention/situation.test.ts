import assert from "node:assert/strict";
import { test } from "node:test";
import { type Evidence, evidenceLine, externalEvidence, needsJudge, parseSituation, reportEvidence, situationAllow, stricter } from "./situation";

const NOW = 1_800_000_000_000;
const SRC = new Set(["待办", "键鼠", "前台窗口"]);

test("🧭 证据一行：出处、设备、多久以前写在最前面", () => {
  const e: Evidence = { source: "麦克风", device: "手机", claim: "最近 5 分钟听到别人说了 4 句", at: NOW - 30_000, note: "声纹分人不稳" };
  assert.equal(evidenceLine(e, NOW), "[出处：麦克风｜手机｜30 秒前] 最近 5 分钟听到别人说了 4 句（声纹分人不稳）");
  assert.match(evidenceLine({ ...e, at: NOW - 600_000, note: undefined }, NOW), /10 分钟前\] 最近/);
});

test("🧭 判断器的回答：要说清凭哪几条，而且得是清单里有的出处；不然算拿不准", () => {
  assert.deepEqual(parseSituation('{"quiet":"yes","doing":"在上课","basis":["待办","键鼠"]}', SRC, NOW)?.verdict, "quiet");
  assert.equal(parseSituation('{"quiet":"no","doing":"在打游戏","basis":["前台窗口"]}', SRC, NOW)?.verdict, "free");
  assert.equal(parseSituation('{"quiet":"yes","doing":"在开会","basis":[]}', SRC, NOW)?.verdict, "hold", "没说凭据");
  assert.equal(parseSituation('{"quiet":"yes","doing":"在开会","basis":["日历"]}', SRC, NOW)?.verdict, "hold", "凭据不在清单里（编的）");
  assert.equal(parseSituation('{"quiet":"unsure"}', SRC, NOW)?.verdict, "hold");
  assert.equal(parseSituation("不是 JSON", SRC, NOW), null);
});

test("🧭 只许更安静：两边取更严的；处境放行（free）不改规则那边", () => {
  const light = { speak: "yes", bubble: "all", idleAct: "yes" } as const;
  const quiet = situationAllow({ verdict: "quiet", doing: "", basis: [], why: "", at: NOW })!;
  assert.deepEqual(stricter(light, quiet), { speak: "no", bubble: "urgent", idleAct: "light" });
  assert.deepEqual(stricter({ speak: "no", bubble: "urgent", idleAct: "no" }, situationAllow({ verdict: "hold", doing: "", basis: [], why: "", at: NOW })), { speak: "no", bubble: "urgent", idleAct: "no" }, "规则更严就保持");
  assert.equal(situationAllow({ verdict: "free", doing: "", basis: [], why: "", at: NOW }), null);
  assert.deepEqual(stricter(null, quiet), quiet, "认不出在干嘛时处境就是唯一依据");
});

test("🧭 什么时候才判（平时零模型）", () => {
  assert.deepEqual(needsJudge({ scheduleNow: false, activityKnown: true, othersHeard: 0 }), []);
  assert.deepEqual(needsJudge({ scheduleNow: true, activityKnown: true, othersHeard: 2 }), ["待办里有会 / 课正在点上"], "两句不算");
  assert.equal(needsJudge({ scheduleNow: false, activityKnown: false, othersHeard: 5 }).length, 2);
});

test("🧭 外面报进来的证据（以后手机走这儿）：同出处同设备新的顶旧的，过期作废", () => {
  const now = Date.now();
  reportEvidence({ source: "麦克风", device: "手机", claim: "旧的", at: now }, 60_000);
  reportEvidence({ source: "麦克风", device: "手机", claim: "新的", at: now }, 60_000);
  reportEvidence({ source: "位置", device: "手机", claim: "过期的", at: now - 120_000 }, 60_000);
  assert.deepEqual(externalEvidence(now).map((e) => e.claim), ["新的"]);
});

test("🧭 凭据几条挤一句、带冒号说明，也拆得出出处名", () => {
  const s = parseSituation('{"quiet":"no","doing":"在玩游戏","basis":["前台窗口：在打游戏，键鼠：刚在动"]}', SRC, NOW);
  assert.equal(s?.verdict, "free");
  assert.deepEqual([...(s?.basis ?? [])].sort(), ["前台窗口", "键鼠"].sort());
});

test("🧭 凭据把整行抄回来（原话里带逗号）也认得出", () => {
  const s = parseSituation('{"quiet":"yes","doing":"在上课","basis":["待办｜14:00 某课（计划，不代表真去了）","前台窗口｜在「看文档/办公」"]}', SRC, NOW);
  assert.equal(s?.verdict, "quiet");
  assert.deepEqual(s?.basis, ["待办", "前台窗口"]);
});

test("🧭 全屏但不是看片打游戏（放 PPT / 全屏文档）也要掂量", () => {
  assert.deepEqual(needsJudge({ scheduleNow: false, activityKnown: true, othersHeard: 0, fullscreenOther: true }), ["全屏、又不是看片打游戏"]);
});

test("🧭 处境判断路由遵循「隐私项走云端」开关，且隐私模式强制锁本机", async () => {
  const { selectSituationJudge } = await import("./situationRun");
  const cloud = async () => "cloud";
  const local = async () => "local";
  const req = { system: "s", user: "u", maxTokens: 16 };
  assert.equal(await selectSituationJudge(cloud, local, () => true, () => false)(req), "cloud");
  assert.equal(await selectSituationJudge(cloud, local, () => true, () => true)(req), "local", "隐私模式开着绝不走云端");
  assert.equal(await selectSituationJudge(cloud, local, () => false, () => false)(req), "local");
});
