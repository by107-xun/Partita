import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTION_FADE_IN_SEC, ACTION_FADE_OUT_SEC, actionFadeFor } from "./ThreeActionFade";

test("long performances get the full fade, and fading out is the slower half", () => {
  const fade = actionFadeFor(6);
  assert.equal(fade.fadeIn, ACTION_FADE_IN_SEC);
  assert.equal(fade.fadeOut, ACTION_FADE_OUT_SEC);
  assert.ok(fade.fadeOut > fade.fadeIn);
});

test("short reactions shrink their fades instead of being all fade", () => {
  const fade = actionFadeFor(1.05);
  assert.ok(fade.fadeIn < ACTION_FADE_IN_SEC && fade.fadeOut < ACTION_FADE_OUT_SEC);
  assert.ok(fade.fadeIn + fade.fadeOut < 1.05 * 0.65, "淡化不该吃掉大半个片段");
});

test("fades never exceed the clip, however short it is", () => {
  for (const duration of [0.05, 0.2, 0.5, 1, 2, 5, 30]) {
    const fade = actionFadeFor(duration);
    assert.ok(fade.fadeIn <= duration && fade.fadeOut <= duration, `${duration}s 的片段淡化时长超了`);
    assert.ok(fade.fadeIn >= 0 && fade.fadeOut >= 0);
  }
});

test("an unknown duration falls back to the full fade rather than a hard cut", () => {
  for (const value of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(actionFadeFor(value), { fadeIn: ACTION_FADE_IN_SEC, fadeOut: ACTION_FADE_OUT_SEC });
  }
});
