import assert from "node:assert/strict";
import { test } from "node:test";
import { canCarryIdleBase, idleBaseClipName, idleBaseRejection, originalIdleBaseClipName, ThreeIdleRotation } from "./ThreeIdleRotation";

function fixedRandom(values: number[]): () => number {
  let index = 0;
  return () => values[index++ % values.length];
}

test("a single idle clip never rotates", () => {
  const rotation = new ThreeIdleRotation(["only"], { random: () => 0.5 });
  assert.equal(rotation.canRotate, false);
  assert.equal(rotation.current, "only");
  for (let t = 0; t < 120; t += 1) assert.equal(rotation.next(t), undefined);
});

test("duplicates collapse so the pool never picks the same clip twice in a row", () => {
  const rotation = new ThreeIdleRotation(["a", "a", "a"], { random: () => 0.5 });
  assert.equal(rotation.size, 1);
  assert.equal(rotation.canRotate, false);
});

test("the base swaps on the dwell cadence and never repeats the current clip", () => {
  const rotation = new ThreeIdleRotation(["a", "b", "c"], {
    dwellSec: 12,
    jitter: 0,
    random: fixedRandom([0.9, 0.1, 0.9, 0.1]),
  });
  assert.equal(rotation.next(0), undefined, "第一拍只是起计时");
  assert.equal(rotation.next(11.9), undefined, "没到点不换");

  const swaps: string[] = [];
  let previous = rotation.current!;
  for (let t = 12; t <= 60; t += 0.5) {
    const picked = rotation.next(t);
    if (!picked) continue;
    assert.notEqual(picked, previous, "不能连着播同一条");
    swaps.push(picked);
    previous = picked;
  }
  assert.ok(swaps.length >= 3, `48 秒里按 12 秒节奏至少该换 3 次，实际 ${swaps.length}`);
});

test("jitter keeps the cadence off the metronome but inside a sane band", () => {
  const rotation = new ThreeIdleRotation(["a", "b"], {
    dwellSec: 12,
    jitter: 0.25,
    random: fixedRandom([0, 1, 0.5]),
  });
  const swapTimes: number[] = [];
  for (let t = 0; t <= 200; t += 0.1) {
    if (rotation.next(+t.toFixed(1))) swapTimes.push(+t.toFixed(1));
  }
  const gaps = swapTimes.slice(1).map((time, index) => time - swapTimes[index]);
  assert.ok(gaps.length >= 3);
  for (const gap of gaps) assert.ok(gap >= 8.9 && gap <= 15.2, `间隔 ${gap} 超出抖动范围`);
  assert.ok(new Set(gaps).size > 1, "抖动应该让间隔不完全相同");
});

test("a performance holding the base blocks the swap instead of tearing the crossfade", () => {
  const rotation = new ThreeIdleRotation(["a", "b"], { dwellSec: 12, jitter: 0, random: () => 0.5 });
  rotation.next(0);
  for (let t = 0.5; t <= 40; t += 0.5) {
    assert.equal(rotation.next(t, true), undefined, `t=${t} 被压着时不该换`);
  }
  assert.equal(rotation.current, "a", "整段被压期间底座不变");

  assert.equal(rotation.next(40.5), undefined, "刚放开不该马上换");
  assert.equal(rotation.next(52.6), "b", "重新计满 12 秒之后才换");
});

test("idle base clips are renamed so they never share an action with the gesture path", () => {
  const gestureName = "vrma:34c0d6f3c6c9:0";
  const baseName = idleBaseClipName(gestureName);
  assert.notEqual(baseName, gestureName, "底座片段名必须和手势片段名不同");
  assert.equal(originalIdleBaseClipName(baseName), gestureName, "要能还原回去，日志才显示得出人认得的名字");

  assert.equal(idleBaseClipName(baseName), baseName);
  assert.equal(originalIdleBaseClipName(gestureName), gestureName);
});

test("the idle base only accepts clips that cover the whole body AND loop cleanly", () => {
  const ok = { writes: { torso: true, armsHands: true, legs: true }, loop: { likelyLooping: true } };
  assert.equal(canCarryIdleBase(ok), true);

  assert.equal(idleBaseRejection({ ...ok, writes: { ...ok.writes, legs: false } }), "partial_body");
  assert.equal(idleBaseRejection({ ...ok, writes: { ...ok.writes, torso: false } }), "partial_body");
  assert.equal(idleBaseRejection({ ...ok, writes: { ...ok.writes, armsHands: false } }), "partial_body");

  assert.equal(idleBaseRejection({ ...ok, loop: { likelyLooping: false } }), "not_loopable");

  assert.equal(idleBaseRejection(undefined), "no_profile", "没有控制档就无从判断，宁可不用");
  assert.equal(idleBaseRejection(ok), undefined);
});
