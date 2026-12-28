import assert from "node:assert/strict";
import { test } from "node:test";
import { GOAL_COOLDOWN, goalCoolOk } from "./goals/ownerGoals";
import { CHECKIN, COST, type Topic, TOPIC_VALUE, checkinValue, decideSpeak, interruptCost } from "./proactiveWorth";
import { lastAnnoyedAt, listReactions, noteOwnerSpoke, noteProactiveSaid, resetReactionsForTest, tagNextProactive } from "./proactiveReactions";

const MIN = 60_000;
const T = 1_800_000_000_000;
const checkin = (silentGaps: number): Topic => ({ kind: "checkin", value: checkinValue(silentGaps * 20 * MIN, 20 * MIN), note: "想他了" });

test("💬 想他了那一档：闲够时最轻，越闲越重，封顶比「念头」低", () => {
  assert.equal(checkinValue(20 * MIN, 20 * MIN), CHECKIN.BASE);
  assert.ok(checkinValue(60 * MIN, 20 * MIN) > CHECKIN.BASE);
  assert.equal(checkinValue(1000 * MIN, 20 * MIN), CHECKIN.MAX);
  assert.ok(CHECKIN.MAX < TOPIC_VALUE.inner, "有真话题时永远先说真话题");
});

test("打扰代价：专注越高越贵；三小时内嫌过它吵、叫了几声没人应都会更贵", () => {
  const base = interruptCost({ focus: 0.4, lastAnnoyedAt: 0, misses: 0, now: T });
  assert.ok(Math.abs(base - 0.4 * COST.FOCUS) < 1e-9);
  assert.ok(interruptCost({ focus: 0.4, lastAnnoyedAt: T - 60 * MIN, misses: 0, now: T }) > base + 0.29);
  assert.equal(interruptCost({ focus: 0.4, lastAnnoyedAt: T - 4 * 60 * MIN, misses: 0, now: T }), base, "三小时前的不算了");
  assert.ok(interruptCost({ focus: 0.4, lastAnnoyedAt: 0, misses: 2, now: T }) > base);
});

test("值不值：他在刷网页、有念头 → 说念头；只有「想他了」且刚闲够 → 先不说；闲久了 → 说", () => {
  const browsing = interruptCost({ focus: 0.4, lastAnnoyedAt: 0, misses: 0, now: T });
  const inner: Topic = { kind: "inner", value: TOPIC_VALUE.inner, note: "念头" };
  const a = decideSpeak([checkin(1), inner], browsing);
  assert.equal(a.speak, true);
  assert.equal(a.topic?.kind, "inner");
  assert.equal(decideSpeak([checkin(1)], browsing).speak, false);
  assert.equal(decideSpeak([checkin(4)], 0.1).speak, true);
});

test("值不值：刚被嫌吵过，连念头也先忍着；会后那一问照样问", () => {
  const annoyed = interruptCost({ focus: 0.4, lastAnnoyedAt: T - 10 * MIN, misses: 0, now: T });
  const inner: Topic = { kind: "inner", value: TOPIC_VALUE.inner, note: "念头" };
  assert.equal(decideSpeak([inner, checkin(3)], annoyed).speak, false);
  const meeting: Topic = { kind: "meeting", value: TOPIC_VALUE.meeting, note: "会后" };
  assert.equal(decideSpeak([inner, meeting], annoyed).topic?.kind, "meeting");
  assert.equal(decideSpeak([inner, meeting], annoyed).speak, true);
});

test("目标冷却：提一次隔一天；被拒过隔七天", () => {
  assert.equal(goalCoolOk({}, "mention", T), true);
  assert.equal(goalCoolOk({ mentioned: T - 3600_000 }, "mention", T), false);
  assert.equal(goalCoolOk({ mentioned: T - GOAL_COOLDOWN.MENTION_MS }, "mention", T), true);
  assert.equal(goalCoolOk({ offered: T - 86_400_000 }, "offer", T), false);
  assert.equal(goalCoolOk({ declined: T - 2 * 86_400_000 }, "mention", T), false);
});

test("📝 反应记录带上这次聊的是什么；标一次只管一句", () => {
  resetReactionsForTest();
  tagNextProactive("它自己的念头");
  noteProactiveSaid("我刚在想星星", { activity: "上网", focus: 0.4 }, T);
  noteOwnerSpoke("别吵", T + MIN);
  noteProactiveSaid("还在呀", { activity: "上网", focus: 0.4 }, T + 60 * MIN);
  const rows = listReactions(10, T + 61 * MIN).reverse();
  assert.equal(rows[0].topic, "它自己的念头");
  assert.equal(rows[1].topic, undefined);
  assert.equal(lastAnnoyedAt(), T + MIN);
});

test("目标开口有总冷却：提过随便哪个目标，四小时内不再拿目标开口", async () => {
  const g = await import("./goals/ownerGoals");
  g.resetGoalsForTest();
  assert.equal(g.lastGoalMentionAt(), 0);
  g.noteGoalTouched("sustained:写代码：甲", "mentioned", T);
  g.noteGoalTouched("inferred:1", "offered", T + 1000);
  assert.equal(g.lastGoalMentionAt(), T);
  assert.equal(g.GOAL_COOLDOWN.ANY_MENTION_MS, 4 * 3600_000);
});

test("追问也过值不值：他在看视频（专注 0.45）时它问了没回 → 不追；他闲着 → 追", async () => {
  const { FOLLOWUP_VALUE, MARGIN } = await import("./proactiveWorth");
  const watching = interruptCost({ focus: 0.45, lastAnnoyedAt: 0, misses: 0, now: T });
  assert.ok(FOLLOWUP_VALUE - watching < MARGIN);
  const idle = interruptCost({ focus: 0.2, lastAnnoyedAt: 0, misses: 0, now: T });
  assert.ok(FOLLOWUP_VALUE - idle >= MARGIN);
});
