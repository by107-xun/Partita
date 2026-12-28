import test from "node:test";
import assert from "node:assert/strict";
import { CARD_RADIUS_PX, computeStageViewport, easeBust, stageClipHeight, stageClipPath, wantsBust } from "./stageViewport";

const rect = (left: number, top: number, width: number, height: number) => ({
  left, width, height, bottom: top + height,
});

test("目标框完全在窗口内时，viewport 和 scissor 一致", () => {
  const view = computeStageViewport(rect(100, 50, 300, 400), 1200, 900);
  assert.ok(view);
  assert.deepEqual(view!.viewport, [100, 450, 300, 400]);
  assert.deepEqual(view!.scissor, [100, 450, 300, 400]);
});

test("★目标框底边探出窗口时，viewport 不许被平移——只许 scissor 裁掉超出的部分", () => {
  const view = computeStageViewport(rect(600, 815, 360, 560), 1200, 1000);
  assert.ok(view);
  assert.deepEqual(view!.viewport, [600, -375, 360, 560]);
  assert.deepEqual(view!.scissor, [600, 0, 360, 185]);
  assert.notEqual(view!.viewport[1], 0);
});

test("目标框顶边探出窗口时同理", () => {
  const view = computeStageViewport(rect(10, -100, 200, 300), 800, 600);
  assert.ok(view);
  assert.deepEqual(view!.viewport, [10, 400, 200, 300]);
  assert.deepEqual(view!.scissor, [10, 400, 200, 200]);
});

test("左边探出窗口时，scissor 从 0 起算且宽度相应缩短", () => {
  const view = computeStageViewport(rect(-40, 100, 200, 100), 800, 600);
  assert.ok(view);
  assert.deepEqual(view!.viewport, [-40, 400, 200, 100]);
  assert.deepEqual(view!.scissor, [0, 400, 160, 100]);
});

test("完全滚出屏幕就返回 null，这帧不画", () => {
  assert.equal(computeStageViewport(rect(0, 2000, 300, 400), 1200, 900), null);
  assert.equal(computeStageViewport(rect(0, -900, 300, 400), 1200, 900), null);
  assert.equal(computeStageViewport(rect(2000, 10, 300, 400), 1200, 900), null);
});

test("零尺寸目标框返回 null", () => {
  assert.equal(computeStageViewport(rect(10, 10, 0, 400), 1200, 900), null);
  assert.equal(computeStageViewport(rect(10, 10, 300, 0), 1200, 900), null);
});

function radiusOf(css: string): number {
  const m = /round ([\d.]+)px\)$/.exec(css);
  assert.ok(m, `clip-path 里应当有 round 半径：${css}`);
  return Number(m![1]);
}

test("★★★ 贴边(t=1)必须是【正圆】—— 半径 = 短边的一半", () => {
  const css = stageClipPath({ top: 100, right: 164, bottom: 164, left: 100 }, 800, 600, 1);
  assert.equal(radiusOf(css), 32, "64 的一半");
});

test("★★★ 展开(t=0)是圆角矩形 —— 半径必须和卡片 CSS 的 border-radius 一致", () => {
  const css = stageClipPath({ top: 8, right: 332, bottom: 500, left: 8 }, 800, 600, 0);
  assert.equal(radiusOf(css), CARD_RADIUS_PX, "对不上 App.vue 的 .card 就会露出一圈直角");
});

test("★★ 中间态是插值 —— 卡片有 0.34s 过渡，形状不许瞬切", () => {
  const rect = { top: 100, right: 164, bottom: 164, left: 100 };
  const half = radiusOf(stageClipPath(rect, 800, 600, 0.5));
  assert.ok(half > CARD_RADIUS_PX && half < 32, `中间半径应在 18~32 之间，实际 ${half}`);
});

test("★★ inset 四边算对 —— 右/下要换成「离窗口边多远」", () => {
  const css = stageClipPath({ top: 10, right: 200, bottom: 300, left: 40 }, 800, 600, 0);
  assert.match(css, /^inset\(10px 600px 300px 40px round /, `实际 ${css}`);
});

test("★ t 超出 0~1 也不许算飞", () => {
  const rect = { top: 0, right: 64, bottom: 64, left: 0 };
  assert.equal(radiusOf(stageClipPath(rect, 800, 600, 5)), 32);
  assert.equal(radiusOf(stageClipPath(rect, 800, 600, -3)), CARD_RADIUS_PX);
});

test("★★ 头像态判据：prop 说了算，卡片真宽度也说了算（prop 可能还没到位）", () => {
  assert.equal(wantsBust(true, 324), true, "prop 明说贴边");
  assert.equal(wantsBust(false, 64), true, "★ 卡片已经缩到 64 了，动画没到位也得算头像态");
  assert.equal(wantsBust(false, 324), false);
  assert.equal(wantsBust(undefined, 324), false);
});

test("★★ 平滑是【渐近】的：一帧不到位，多帧收敛 —— 和卡片 0.34s 过渡同步", () => {
  let t = 0;
  const first = easeBust(t, true);
  assert.ok(first > 0 && first < 1, `一帧不该直接跳到 1，实际 ${first}`);
  for (let i = 0; i < 60; i++) t = easeBust(t, true);
  assert.ok(t > 0.99, `一秒内该基本到位，实际 ${t}`);
  for (let i = 0; i < 60; i++) t = easeBust(t, false);
  assert.ok(t < 0.01, `回程同理，实际 ${t}`);
});

test("★★★ 卡片被文字撑高时，只裁到基准高 —— 多出来那块留给文字", () => {
  assert.equal(stageClipHeight(760, 580, 0), 580, "撑高到 760，身子仍只露到 580");
});

test("★★ 没撑高就裁到卡片底 —— 别凭空砍掉一截", () => {
  assert.equal(stageClipHeight(580, 580, 0), 580);
  assert.equal(stageClipHeight(500, 580, 0), 500, "卡片比基准还矮：按卡片来");
});

test("★★ 贴边态整块都是脸，不开窗", () => {
  assert.equal(stageClipHeight(64, 580, 1), 64);
  assert.equal(stageClipHeight(760, 580, 0.5), 760, "过渡中只要离开全身态就不开窗");
});

test("★ 搞怪拉伸态（Live2D 独有）按卡片底裁", () => {
  assert.equal(stageClipHeight(760, 580, 0, true), 760);
});

test("★ 没给 cropH / 给了坏值 → 按卡片底裁，不砍", () => {
  assert.equal(stageClipHeight(760, undefined, 0), 760);
  assert.equal(stageClipHeight(760, 0, 0), 760);
  assert.equal(stageClipHeight(760, -5, 0), 760);
});
