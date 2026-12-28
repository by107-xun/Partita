import assert from "node:assert/strict";
import { test } from "node:test";
import { computeDockedCardTop, computeDockedOverlayLayout } from "./dockOverlayGeometry";

test("📐 贴边小圆脸竖直锚点：按角色头下/胸口上方收起，不再跳到隐藏窗口最顶部", () => {
  const spriteTop = computeDockedCardTop({ winW: 340, winH: 580, dockSize: 64, isSprite: true });
  assert.ok(spriteTop >= 220 && spriteTop <= 340, `2D 角色收起 top 应在头下/胸口附近: ${spriteTop}`);

  const measuredTop = computeDockedCardTop({ winW: 340, winH: 580, dockSize: 64, isSprite: true, measuredAnchorY: 310 });
  assert.equal(measuredTop, 310 - 32);

  const fullTop = computeDockedCardTop({ winW: 340, winH: 580, dockSize: 64, isSprite: false, cropLevel: "full" });
  assert.ok(fullTop >= 110 && fullTop <= 210, `Live2D/3D 全身收起应在胸口上方: ${fullTop}`);

  const tinyTop = computeDockedCardTop({ winW: 240, winH: 120, dockSize: 64, isSprite: true, measuredAnchorY: 500 });
  assert.equal(tinyTop, 120 - 64 - 8);
});

test("📐 贴边卡片几何定位：胸口高度右贴边稳放头像内侧且上下左右均 0 越界", () => {
  const cardTop = computeDockedCardTop({ winW: 340, winH: 580, dockSize: 64, isSprite: true });
  const lay = computeDockedOverlayLayout({ dockSide: "right", winW: 340, winH: 580, dockSize: 64, dockOffset: 0, cardTop });
  assert.equal(lay.placement, "side");
  assert.ok(lay.winLeft >= 8, `左沿不得越出窗口: ${lay.winLeft}`);
  assert.ok(lay.winLeft + lay.width <= 340 - 64 - 8, "右侧不得盖住小圆脸");
  assert.ok(lay.winTop >= 8 && lay.winTop + lay.maxHeight <= 580 - 8, "上下不得越出窗口");
  assert.equal(lay.style.transform, "none");
  assert.equal(lay.style.overflowX, "hidden", "卡片禁止横向滚动条");
  assert.equal(lay.style.overflowY, "auto");

  const lowSide = computeDockedOverlayLayout({ dockSide: "right", winW: 340, winH: 360, dockSize: 64, dockOffset: 0, cardTop: 220 });
  assert.equal(lowSide.placement, "side");
  assert.equal(lowSide.shiftedUp, true);
  assert.ok(lowSide.maxHeight >= 220, `向上让位后高度应充足: ${lowSide.maxHeight}`);
  assert.ok(lowSide.winTop >= 8);
});

test("📐 贴边卡片几何定位：小窗或窗口深推入屏幕边缘时自动上下择优并严格钳位在可见区", () => {
  const smLow = computeDockedOverlayLayout({ dockSide: "right", winW: 240, winH: 320, dockSize: 64, dockOffset: 0, cardTop: 180 });
  assert.equal(smLow.placement, "above");
  assert.equal(smLow.winLeft, 8);
  assert.equal(smLow.winLeft + smLow.width, 232);
  assert.ok(smLow.maxHeight >= 160);

  const smHigh = computeDockedOverlayLayout({ dockSide: "right", winW: 240, winH: 320, dockSize: 64, dockOffset: 0, cardTop: 40 });
  assert.equal(smHigh.placement, "below");
  assert.equal(smHigh.winTop, 40 + 64 + 8);

  const deepRight = computeDockedOverlayLayout({ dockSide: "right", winW: 340, winH: 580, dockSize: 64, dockOffset: 140, cardTop: 280 });
  assert.ok(deepRight.winLeft >= 8, `不得越出窗口左沿: ${deepRight.winLeft}`);
  assert.ok(deepRight.winLeft + deepRight.width <= 340 - 140 - 8, "不得越出屏幕右沿");

  const deepLeft = computeDockedOverlayLayout({ dockSide: "left", winW: 340, winH: 580, dockSize: 64, dockOffset: 120, cardTop: 280 });
  assert.ok(deepLeft.winLeft >= 128, `不得越出屏幕左沿: ${deepLeft.winLeft}`);
  assert.ok(deepLeft.winLeft + deepLeft.width <= 332, "不得越出窗口右沿");
});

test("📐 贴边轻量气泡（.poke）：对齐头像且永不被窗口顶边裁切", () => {
  const poke = computeDockedOverlayLayout({
    dockSide: "right",
    winW: 340,
    winH: 580,
    dockSize: 64,
    dockOffset: 0,
    cardTop: 285,
    maxCardW: 220,
    minSideW: 144,
    fitContent: true,
  });
  assert.equal(poke.placement, "side");
  assert.equal(poke.shiftedUp, false);
  assert.equal(poke.style.top, "0px");
  assert.equal(poke.style.transform, "none");
  assert.equal(poke.style.width, undefined, "气泡保持自然内容宽");
  assert.equal(poke.style.overflowX, undefined, "轻量气泡不设 overflow，避免 ::after 尖角触发原生滚动条");
  assert.equal(poke.style.overflowY, undefined, "轻量气泡不设 overflowY，避免原生滑条一闪而出");
});
