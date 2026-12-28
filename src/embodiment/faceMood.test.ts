import assert from "node:assert/strict";
import { test } from "node:test";
import { INTENSITY_FLOOR, MOOD_DEADZONE, MOOD_TINT_GAIN, intensityScale, moodTint } from "./faceMood";

test("不好不坏就真的什么都不挂", () => {
  for (const mood of [0, MOOD_DEADZONE * 0.99, -MOOD_DEADZONE * 0.99]) {
    assert.equal(moodTint(mood), undefined, `心情 ${mood} 落在死区里，不该上底色`);
  }
  assert.equal(moodTint(undefined), undefined, "没给心情就别猜");
  assert.equal(moodTint(NaN), undefined);
});

test("心情决定挂哪张脸、挂多重", () => {
  assert.deepEqual(moodTint(1), { key: "happy", scale: MOOD_TINT_GAIN });
  assert.deepEqual(moodTint(-1), { key: "sad", scale: MOOD_TINT_GAIN });
  const half = moodTint(0.5)!;
  assert.equal(half.key, "happy");
  assert.ok(Math.abs(half.scale - 0.5 * MOOD_TINT_GAIN) < 1e-9);
});

test("★底色永远盖不过真情绪：拉满心情也只有情绪最弱时的量级", () => {
  const strongestTint = moodTint(1)!.scale;
  const weakestEmotion = intensityScale(0);
  const fullEmotion = intensityScale(1);
  assert.ok(strongestTint < fullEmotion, "心情不该盖过满强度的情绪");
  assert.ok(strongestTint > weakestEmotion, "但也不能弱到看不见");
});

test("★强度留地板：再弱的情绪也得演出三成", () => {
  assert.equal(intensityScale(0), INTENSITY_FLOOR, "强度 0 变空脸是修过的老毛病");
  assert.equal(intensityScale(1), 1);
  assert.equal(intensityScale(undefined), 1, "没给强度按满算");
  assert.ok(Math.abs(intensityScale(0.5) - (INTENSITY_FLOOR + (1 - INTENSITY_FLOOR) * 0.5)) < 1e-9);
});

test("超范围的输入被夹住，不会算出负权重或大于 1", () => {
  assert.equal(intensityScale(-5), INTENSITY_FLOOR);
  assert.equal(intensityScale(99), 1);
  assert.equal(moodTint(9)!.scale, MOOD_TINT_GAIN);
  assert.equal(moodTint(-9)!.scale, MOOD_TINT_GAIN);
});
