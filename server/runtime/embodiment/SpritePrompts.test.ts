import assert from "node:assert/strict";
import { test } from "node:test";
import { SPRITE_SLOTS } from "../../../shared/embodiment/SpriteStates";
import {
  CHARACTER_PLACEHOLDER, CHROMA_HEX, CHROMA_RGB, COMPOSITION_RULES,
  SPRITE_PACK_TIERS, WORKFLOW_STEPS, allSpritePrompts, buildMasterSpritePrompt,
  parseDroppedSpriteStem, slotPromptsForMasterMode, slotsForPackTier, spritePrompt,
} from "../../../shared/embodiment/SpritePrompts";
import { DEFAULT_TOLERANCE, keyOut, looksChromaKeyed } from "../../../src/admin/chromaKey";

test("每个槽位都得有提示词——少一个，那个格子主人就只能自己编", () => {
  const prompts = allSpritePrompts("测试角色");
  assert.equal(prompts.length, SPRITE_SLOTS.length);
  assert.deepEqual(prompts.map((p) => p.key), SPRITE_SLOTS.map((s) => s.key));
  for (const p of prompts) assert.ok(p.text.length > 30, `「${p.key}」的提示词太短，等于没写`);
});

test("★ 构图约束每条都要带上——少哪条，哪条就会在第 7 张开始漂", () => {
  for (const p of allSpritePrompts("银发少女")) {
    assert.ok(p.text.includes(COMPOSITION_RULES), `「${p.key}」漏了构图约束，换图会跳`);
  }
});

test("★ 角色描述必须进每一条——这是 29 张像同一个人的唯一保证", () => {
  const who = "银色长发、蓝眼、白色连帽衫的少女";
  for (const p of allSpritePrompts(who)) assert.ok(p.text.includes(who), `「${p.key}」没带角色描述`);
  assert.ok(spritePrompt("happy", "").includes(CHARACTER_PLACEHOLDER));
  assert.ok(spritePrompt("happy", "   ").includes(CHARACTER_PLACEHOLDER));
});

test("每个状态的神情不能雷同，不然生出来 29 张一个样", () => {
  const prompts = allSpritePrompts("同一个人");
  const poses = prompts.map((p) => p.text.replace(COMPOSITION_RULES, "").replace("同一个人", ""));
  assert.equal(new Set(poses).size, poses.length, "有状态的神情描述重复了");
});

test("背景色约定：提示词里说的和去背用的必须是同一个", () => {
  assert.match(CHROMA_HEX, /^#[0-9A-F]{6}$/i);
  const hex = `#${[CHROMA_RGB.r, CHROMA_RGB.g, CHROMA_RGB.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  assert.equal(hex.toUpperCase(), CHROMA_HEX.toUpperCase(), "两处对不上就会去不掉背景");
  for (const p of allSpritePrompts("x")) assert.ok(p.text.includes(CHROMA_HEX), `「${p.key}」没写背景色`);
});

test("工作流第一步必须是「先做参考图」——顺序错了角色就会漂", () => {
  assert.ok(WORKFLOW_STEPS.length >= 3);
  assert.match(WORKFLOW_STEPS[0], /默认/, "第一步得先把「默认」那张定下来");
  assert.ok(WORKFLOW_STEPS.some((t) => /参考图/.test(t)), "得告诉主人拿它当参考图，不然逐张生成必漂");
  assert.ok(WORKFLOW_STEPS.some((t) => /不用你抠|自动去/.test(t)), "得说清背景不用他自己抠");
});

function makeImage(w: number, h: number, bg: [number, number, number], fg: [number, number, number]) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const inside = x > w / 4 && x < (w * 3) / 4 && y > h / 4 && y < (h * 3) / 4;
      const c = inside ? fg : bg;
      data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
    }
  }
  return data;
}

test("认得出「按提示词生成的那种图」，也认得出不是", () => {
  const key = CHROMA_RGB;
  const good = makeImage(20, 20, [255, 0, 255], [200, 160, 140]);
  assert.equal(looksChromaKeyed(good, 20, 20, key), true);

  const white = makeImage(20, 20, [255, 255, 255], [200, 160, 140]);
  assert.equal(looksChromaKeyed(white, 20, 20, key), false);
});

test("★ 只抹背景，不吃角色——粉色头发不能被当成背景抠掉", () => {
  const data = makeImage(20, 20, [255, 0, 255], [255, 105, 180]);
  keyOut(data, CHROMA_RGB);
  const centerAlpha = data[((10 * 20) + 10) * 4 + 3];
  assert.equal(centerAlpha, 255, "角色被抠掉了——容差太松，这是最坏的一种错");
  const cornerAlpha = data[3];
  assert.equal(cornerAlpha, 0, "背景没抹干净");
});

test("压缩糊过的背景也得抹掉，不然留一圈脏边", () => {
  const data = makeImage(12, 12, [250, 6, 249], [40, 40, 40]);
  const hit = keyOut(data, CHROMA_RGB);
  assert.ok(hit > 0, "稍微偏一点就抹不掉的话，等于没做");
  assert.equal(data[3], 0);
});

test("容差别调得太离谱——这个数是「抹干净」和「别吃角色」之间的平衡点", () => {
  assert.ok(DEFAULT_TOLERANCE >= 40 && DEFAULT_TOLERANCE <= 100);
});

test("套数档位覆盖核心 8 槽 / 常用 16 槽 / 全套 44 槽，且都包含 default", () => {
  assert.equal(SPRITE_PACK_TIERS.length, 3);
  const core = slotsForPackTier("core");
  const standard = slotsForPackTier("standard");
  const all = slotsForPackTier("all");
  assert.equal(core.length, 8);
  assert.equal(standard.length, 16);
  assert.equal(all.length, SPRITE_SLOTS.length);
  for (const list of [core, standard, all]) {
    assert.ok(list.some((s) => s.key === "default"), "每个打包档位必须包含 default 槽");
  }
});

test("整套一键提示词：静态图 / AI直接出动态图 / 图生视频三种模式都完整包含角色、打包要求与全部槽位文件名", () => {
  const who = "黑短发琥珀瞳穿米白针织衫的二次元少女";

  const staticPrompt = buildMasterSpritePrompt({ capability: "static", tier: "core", character: who });
  assert.ok(staticPrompt.includes(who));
  assert.ok(staticPrompt.includes(CHROMA_HEX));
  assert.ok(staticPrompt.includes(".zip"));
  for (const s of slotsForPackTier("core")) {
    assert.ok(staticPrompt.includes(`${s.key}.png`), `静态整套提示词漏了 ${s.key}.png`);
  }

  const gifPrompt = buildMasterSpritePrompt({
    capability: "animated",
    animatedSubmode: "direct_gif",
    tier: "standard",
    character: who,
  });
  assert.ok(gifPrompt.includes(who));
  assert.ok(gifPrompt.includes(".zip"));
  assert.ok(gifPrompt.includes(".gif"));
  for (const s of slotsForPackTier("standard")) {
    assert.ok(gifPrompt.includes(`${s.key}.gif`), `直接动态图提示词漏了 ${s.key}.gif`);
  }

  const videoPrompt = buildMasterSpritePrompt({
    capability: "animated",
    animatedSubmode: "video_i2v",
    tier: "all",
    character: "",
  });
  assert.ok(videoPrompt.includes(CHARACTER_PLACEHOLDER));
  assert.ok(videoPrompt.includes("#00FF00"));
  for (const s of SPRITE_SLOTS) {
    assert.ok(videoPrompt.includes(`${s.key}.mp4`), `图生视频整套提示词漏了 ${s.key}.mp4`);
  }

  const perSlotGif = slotPromptsForMasterMode({
    capability: "animated",
    animatedSubmode: "direct_gif",
    tier: "core",
    character: who,
  });
  assert.equal(perSlotGif.length, 8);
  assert.ok(perSlotGif[0].text.includes("default.gif"));
});

test("拖拽与 .zip 内的文件名匹配：支持标准名、子目录、序号前缀与多变体后缀", () => {
  assert.deepEqual(parseDroppedSpriteStem("default.png"), { key: "default", variantIdx: null });
  assert.deepEqual(parseDroppedSpriteStem("pet_sprites/01_happy.gif"), { key: "happy", variantIdx: null });
  assert.deepEqual(parseDroppedSpriteStem("12-rubhead.webp"), { key: "rubhead", variantIdx: null });
  assert.deepEqual(parseDroppedSpriteStem("idle_2.mp4"), { key: "idle", variantIdx: 2 });
  assert.deepEqual(parseDroppedSpriteStem("08_wave-3.webm"), { key: "wave", variantIdx: 3 });
  assert.equal(parseDroppedSpriteStem("readme.txt"), null);
  assert.equal(parseDroppedSpriteStem("unknown_slot.png"), null);
});
