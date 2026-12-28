import assert from "node:assert/strict";
import { test } from "node:test";
import { allSpriteSheetPrompts, allSpriteVideoPrompts } from "../../shared/embodiment/SpritePrompts";
import { SPRITE_DAILY_ACTION_KEYS, SPRITE_SLOTS } from "../../shared/embodiment/SpriteStates";
import { detectCornerChroma, parseSpriteUploadField } from "./spriteMediaConvert";

test("🖼 parseSpriteUploadField：支持标准槽、同槽多变体与自定义动作槽，并兼容视频后缀", () => {
  assert.deepEqual(parseSpriteUploadField("file:happy.png"), { kind: "state", stateKey: "happy", variantIdx: null, ext: ".png" });
  assert.deepEqual(parseSpriteUploadField("file:wave.mp4"), { kind: "state", stateKey: "wave", variantIdx: null, ext: ".mp4" });
  assert.deepEqual(parseSpriteUploadField("file:rubhead.webp"), { kind: "state", stateKey: "rubhead", variantIdx: null, ext: ".webp" });
  assert.deepEqual(parseSpriteUploadField("file:idle_2.webp"), { kind: "state", stateKey: "idle", variantIdx: 2, ext: ".webp" });
  assert.deepEqual(parseSpriteUploadField("file:drink-3.gif"), { kind: "state", stateKey: "drink", variantIdx: 3, ext: ".gif" });
  assert.deepEqual(parseSpriteUploadField("file:action:coffee:喝咖啡.mp4"), { kind: "custom_action", actionKey: "custom_coffee", label: "喝咖啡", ext: ".mp4" });
  assert.equal(parseSpriteUploadField("file:unknownslot.png"), null);
  assert.equal(parseSpriteUploadField("file:happy.exe"), null);
});

test("🎨 detectCornerChroma：准确识别品红与绿幕纯色底，不误伤普通背景", () => {
  assert.equal(detectCornerChroma([[255, 0, 255], [248, 8, 250], [252, 4, 248], [240, 12, 245]]), "magenta");
  assert.equal(detectCornerChroma([[0, 255, 0], [10, 240, 15], [5, 250, 8], [18, 230, 12]]), "green");
  assert.equal(detectCornerChroma([[255, 255, 255], [250, 250, 250], [245, 245, 245], [240, 240, 240]]), "none");
  assert.equal(detectCornerChroma([[30, 40, 60], [32, 42, 58], [28, 38, 55], [35, 45, 62]]), "none");
});

test("✍️ 提示词包：覆盖全部 44 槽位的图生视频与 4 帧精灵表提示词", () => {
  assert.ok(SPRITE_DAILY_ACTION_KEYS.includes("wave"));
  assert.ok(SPRITE_DAILY_ACTION_KEYS.includes("stretch"));
  assert.ok(SPRITE_DAILY_ACTION_KEYS.includes("drink"));
  assert.ok(SPRITE_DAILY_ACTION_KEYS.includes("sit"));
  assert.ok(SPRITE_DAILY_ACTION_KEYS.includes("peek"));

  const videoPrompts = allSpriteVideoPrompts("测试角色");
  const sheetPrompts = allSpriteSheetPrompts("测试角色");
  assert.equal(videoPrompts.length, SPRITE_SLOTS.length);
  assert.equal(sheetPrompts.length, SPRITE_SLOTS.length);
  for (const p of videoPrompts) {
    assert.ok(p.text.includes("固定机位"), p.key);
    assert.ok(p.text.includes("测试角色"), p.key);
  }
  for (const p of sheetPrompts) {
    assert.ok(p.text.includes("4 帧"), p.key);
  }
});
