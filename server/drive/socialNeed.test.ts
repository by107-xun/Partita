import assert from "node:assert/strict";
import { test } from "node:test";
import {
  NEED_TO_TALK, checkinFromNeed, drainNeed, energyFactor, needLine, needNow, noteOwnerTalked, resetNeedForTest, stepNeed, tickNeed, wantsToTalk,
} from "./socialNeed";

const MIN = 60_000;
const GAP = 20 * MIN;

test("💗 满精力时，从零涨到「想找你」正好是控制台那个间隔 —— 跟原来看时钟一样快", () => {
  const s = stepNeed({ value: 0, at: 0 }, GAP, 1, GAP);
  assert.ok(Math.abs(s.value - NEED_TO_TALK) < 1e-9);
  assert.ok(stepNeed({ value: 0, at: 0 }, GAP - MIN, 1, GAP).value < NEED_TO_TALK, "差一分钟还不够");
});

test("💗 累了涨得慢：没精力时同样的时间只涨四成", () => {
  assert.equal(energyFactor(0), 0.4);
  assert.equal(energyFactor(1), 1);
  const tired = stepNeed({ value: 0, at: 0 }, GAP, 0, GAP).value;
  assert.ok(Math.abs(tired - NEED_TO_TALK * 0.4) < 1e-9);
});

test("💗 关机一整夜回来不会一下子憋满（一次最多补 6 小时），但封顶 1", () => {
  const s = stepNeed({ value: 0, at: 0 }, 24 * 3600_000, 1, GAP);
  assert.equal(s.value, 1);
  const short = stepNeed({ value: 0, at: 0 }, 24 * 3600_000, 1, 10 * 3600_000);
  assert.ok(short.value < 1, "间隔很长时，一夜也补不满");
});

test("💗 他说一句消掉一截；聊几句就聊够了", () => {
  let s = { value: 0.9, at: 0 };
  s = drainNeed(s, 1);
  assert.ok(Math.abs(s.value - 0.55) < 1e-9);
  s = drainNeed(drainNeed(s, 2), 3);
  assert.equal(s.value, 0);
});

test("💗 劲够了才找他；他刚说完话半个间隔内不抢话", () => {
  const now = 100 * MIN;
  assert.equal(wantsToTalk(0.4, now, 0, GAP), false, "劲不够");
  assert.equal(wantsToTalk(0.6, now, 0, GAP), true);
  assert.equal(wantsToTalk(0.9, now, now - 5 * MIN, GAP), false, "他 5 分钟前刚说过话");
  assert.equal(wantsToTalk(0.9, now, now - 11 * MIN, GAP), true, "过了半个间隔");
});

test("💗「想你了」的分量跟原来同一个范围（0.25 起、封顶 0.45）；它对自己那句只在很想 / 刚聊够时说", () => {
  assert.equal(checkinFromNeed(NEED_TO_TALK), 0.25);
  assert.equal(checkinFromNeed(1), 0.45);
  assert.match(needLine(0.8), /挺想跟他说说话/);
  assert.match(needLine(0.05), /聊得挺够/);
  assert.equal(needLine(0.4), "", "不高不低就不说");
});

test("💗 存盘那层：走步 + 他开口消一截", () => {
  resetNeedForTest({ value: 0, at: 0 });
  tickNeed(GAP, 1, GAP);
  assert.ok(Math.abs(needNow(GAP) - NEED_TO_TALK) < 1e-9);
  noteOwnerTalked(GAP + 1);
  assert.ok(Math.abs(needNow(GAP + 1) - (NEED_TO_TALK - 0.35)) < 1e-9);
});
