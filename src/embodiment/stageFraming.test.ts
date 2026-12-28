import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BOTTOM_RESERVE_MAX_PX, BUST_HEAD_SPAN, HEADROOM_PX, WIDTH_FILL,
  bottomReservePx, cameraDistanceFor, computeStageFraming, headroomPx,
} from "./stageFraming";

function screenPx(f: { visibleHeight: number; eyeY: number }, worldY: number, frameH: number): number {
  const topWorld = f.eyeY + f.visibleHeight / 2;
  return ((topWorld - worldY) / f.visibleHeight) * frameH;
}

const CARD = { frameW: 340, frameH: 580, referenceH: 580 };

test("★头顶正好停在气泡留白下面，不是垂直居中", () => {
  const f = computeStageFraming({ ...CARD, charW: 0.5, charH: 1 });
  assert.ok(Math.abs(screenPx(f, 1, 580) - HEADROOM_PX) < 0.5, "角色顶该距框顶 54px");
});

test("★脚底之下给名字/字幕留得出位置", () => {
  const f = computeStageFraming({ ...CARD, charW: 0.5, charH: 1 });
  const feetPx = screenPx(f, 0, 580);
  assert.ok(Math.abs((580 - feetPx) - bottomReservePx(580)) < 0.5, "脚底之下该留出底部保留区");
  assert.equal(bottomReservePx(580), Math.min(BOTTOM_RESERVE_MAX_PX, 580 * 0.26));
});

test("★宽体角色按宽度收，不再被裁掉两边", () => {
  const wide = computeStageFraming({ ...CARD, charW: 1.4, charH: 1 });
  assert.equal(wide.limitedBy, "width");
  const visibleWidth = wide.visibleHeight * (340 / 580);
  assert.ok(Math.abs(1.4 / visibleWidth - WIDTH_FILL) < 0.01, "角色该正好占到 96% 框宽");
  assert.ok(Math.abs(screenPx(wide, 1, 580) - HEADROOM_PX) < 0.5, "被宽度限制时仍然顶部锚定");

  const tall = computeStageFraming({ ...CARD, charW: 0.4, charH: 1 });
  assert.equal(tall.limitedBy, "height");
  assert.ok(tall.visibleHeight < wide.visibleHeight, "瘦角色该被拉得更近");
});

test("★把窗口拖矮是【裁】不是【缩】——缩放按全身参考高算", () => {
  const full = computeStageFraming({ ...CARD, charW: 0.5, charH: 1 });
  const cropped = computeStageFraming({ ...CARD, frameH: 380, charW: 0.5, charH: 1 });

  const worldPerPxFull = full.visibleHeight / 580;
  const worldPerPxCrop = cropped.visibleHeight / 380;
  assert.ok(Math.abs(worldPerPxFull - worldPerPxCrop) < 1e-9, "每像素代表的世界尺寸不该变");
  assert.ok(Math.abs(screenPx(cropped, 1, 380) - HEADROOM_PX) < 0.5, "拖矮之后头顶留白照旧");
  assert.ok(screenPx(cropped, 0, 380) > 380, "脚该被裁到框外，而不是把整个人缩小");
});

test("贴边按【真实头大小】取景，Q 版大头自动放宽", () => {
  const real = computeStageFraming({ ...CARD, bust: true, charW: 0.5, charH: 1, headY: 0.87 });
  const chibi = computeStageFraming({ ...CARD, bust: true, charW: 0.9, charH: 1, headY: 0.62 });

  assert.ok(chibi.visibleHeight > real.visibleHeight, "头越大，看得见的范围越大");
  for (const [name, f, headY] of [["写实", real, 0.87], ["Q版", chibi, 0.62]] as const) {
    assert.ok(screenPx(f, 1, 580) > 0, `${name}：头顶不该被切掉`);
    assert.ok(Math.abs(f.eyeY - (headY + 1) / 2) < 1e-9, `${name}：该盯着头的中间`);
  }
});

test("没有头骨也能贴边，按写实人形估一个", () => {
  const f = computeStageFraming({ ...CARD, bust: true, charW: 0.5, charH: 1 });
  assert.ok(f.visibleHeight > 0 && f.eyeY > 0.8, "退化路径也得给出合理的脸部特写");
  assert.equal(f.limitedBy, "bust");
});

test("zoom 旋钮拉近，且被夹在安全区间里", () => {
  const base = computeStageFraming({ ...CARD, charW: 0.5, charH: 1 });
  const zoomed = computeStageFraming({ ...CARD, charW: 0.5, charH: 1, zoom: 2 });
  assert.ok(Math.abs(zoomed.visibleHeight - base.visibleHeight / 2) < 1e-9);

  const crazy = computeStageFraming({ ...CARD, charW: 0.5, charH: 1, zoom: 99 });
  assert.ok(Math.abs(crazy.visibleHeight - base.visibleHeight / 3) < 1e-9, "zoom 上限 3");
});

test("相机距离换算：看得见多高 ↔ 站多远", () => {
  const fov = (30 * Math.PI) / 180;
  const d = cameraDistanceFor(2, fov);
  assert.ok(Math.abs(2 * d * Math.tan(fov / 2) - 2) < 1e-9);
});

test("退化输入不炸：零尺寸、缺参考高", () => {
  assert.doesNotThrow(() => computeStageFraming({ frameW: 0, frameH: 0, charW: 0, charH: 0 }));
  const noRef = computeStageFraming({ frameW: 340, frameH: 580, charW: 0.5, charH: 1 });
  const withRef = computeStageFraming({ ...CARD, charW: 0.5, charH: 1 });
  assert.ok(Math.abs(noRef.visibleHeight - withRef.visibleHeight) < 1e-9, "不给参考高就等于用当前高");
});

const CHAR = { charW: 0.5, charH: 1, headY: 0.87 };

test("★★★ 中间进度要落在两端之间 —— 一帧跳过去就和卡片脱节了", () => {
  const full = computeStageFraming({ ...CARD, ...CHAR, bust: 0 });
  const bust = computeStageFraming({ ...CARD, ...CHAR, bust: 1 });
  const half = computeStageFraming({ ...CARD, ...CHAR, bust: 0.5 });
  assert.ok(bust.visibleHeight < half.visibleHeight && half.visibleHeight < full.visibleHeight,
    `半程可见高度应在两端之间：全身 ${full.visibleHeight} / 半程 ${half.visibleHeight} / 头像 ${bust.visibleHeight}`);
  assert.ok(Math.abs(half.visibleHeight - (full.visibleHeight + bust.visibleHeight) / 2) < 1e-9, "就是线性插值");
});

test("★★ 两端和老行为逐位一致 —— 布尔仍然认，别把已经调好的取景动了", () => {
  const boolFull = computeStageFraming({ ...CARD, ...CHAR, bust: false });
  const boolBust = computeStageFraming({ ...CARD, ...CHAR, bust: true });
  assert.deepEqual(computeStageFraming({ ...CARD, ...CHAR, bust: 0 }), boolFull);
  assert.deepEqual(computeStageFraming({ ...CARD, ...CHAR, bust: 1 }), boolBust);
  assert.equal(boolBust.limitedBy, "bust");
});

test("★★★ 贴边那一档框很小：eyeY 不许飞 —— 54/64 会让它变成负的", () => {
  const small = { frameW: 64, frameH: 64, referenceH: 580 };
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    const f = computeStageFraming({ ...small, ...CHAR, bust: t });
    assert.ok(Number.isFinite(f.eyeY), `t=${t} eyeY 得是有限值`);
    assert.ok(f.eyeY > 0 && f.eyeY < CHAR.charH * 2,
      `t=${t} 注视点该落在角色身上附近，实际 ${f.eyeY}`);
  }
});

test("★★ 顶部留白按比例封顶 —— 和 bottomReservePx 一个路子", () => {
  assert.equal(headroomPx(580), HEADROOM_PX, "框够大时就是原值，取景不变");
  assert.equal(headroomPx(64), 16, "框只有 64 时最多留四分之一");
  assert.ok(headroomPx(64) < HEADROOM_PX);
});

test("★ 越界的进度值钳住", () => {
  const bust = computeStageFraming({ ...CARD, ...CHAR, bust: 1 });
  assert.deepEqual(computeStageFraming({ ...CARD, ...CHAR, bust: 9 }), bust);
  const full = computeStageFraming({ ...CARD, ...CHAR, bust: 0 });
  assert.deepEqual(computeStageFraming({ ...CARD, ...CHAR, bust: -4 }), full);
  assert.deepEqual(computeStageFraming({ ...CARD, ...CHAR }), full, "不给就是全身");
});

const SQUARE = { frameW: 64, frameH: 64, referenceH: 580 };

test("★★★ 过渡途中卡片还是竖长的：头不许被左右切掉", () => {
  const tall = computeStageFraming({ frameW: 324, frameH: 580, referenceH: 580, ...CHAR, bust: 1 });
  const square = computeStageFraming({ ...SQUARE, ...CHAR, bust: 1 });
  assert.ok(tall.visibleHeight > square.visibleHeight,
    `竖长时该退得更远：竖长 ${tall.visibleHeight} vs 正方 ${square.visibleHeight}`);
  const wideEnough = (f: { visibleHeight: number }, w: number, h: number) => f.visibleHeight * (w / h);
  assert.ok(wideEnough(tall, 324, 580) >= wideEnough(square, 64, 64) - 1e-9,
    "竖长画面的可见宽不该比正方那档还窄");
});

test("★★ 贴边终态（正方）取景不变 —— 别把已经调好的头像态动了", () => {
  const f = computeStageFraming({ ...SQUARE, ...CHAR, bust: 1 });
  const headSpan = CHAR.charH - CHAR.headY;
  assert.ok(Math.abs(f.visibleHeight - headSpan * BUST_HEAD_SPAN) < 1e-9,
    `正方画面下就该正好是 headSpan × BUST_HEAD_SPAN，实际 ${f.visibleHeight}`);
});

test("★ 横长画面不用额外退 —— 高度那一条已经够严", () => {
  const wide = computeStageFraming({ frameW: 200, frameH: 64, referenceH: 580, ...CHAR, bust: 1 });
  const square = computeStageFraming({ ...SQUARE, ...CHAR, bust: 1 });
  assert.ok(Math.abs(wide.visibleHeight - square.visibleHeight) < 1e-9);
});

test("★★★ 头比高更宽时要退得更远 —— 球形/Q 版模型就是这种", () => {
  const square = computeStageFraming({ ...SQUARE, ...CHAR, bust: 1 });
  const wideHead = computeStageFraming({ ...SQUARE, ...CHAR, headW: 0.4, bust: 1 });
  const headSpan = CHAR.charH - CHAR.headY;
  assert.ok(0.4 > headSpan, "这个用例里头确实比它高得多");
  assert.ok(wideHead.visibleHeight > square.visibleHeight,
    `宽头该退得更远：量了 ${wideHead.visibleHeight} vs 近似 ${square.visibleHeight}`);
  assert.ok(Math.abs(wideHead.visibleHeight - 0.4 * BUST_HEAD_SPAN) < 1e-9, "正方画面下就该由宽度说了算");
});

test("★★ 头比高窄时不吃亏 —— 高度那条约束仍然管着，不许把脸缩小", () => {
  const narrow = computeStageFraming({ ...SQUARE, ...CHAR, headW: 0.05, bust: 1 });
  const square = computeStageFraming({ ...SQUARE, ...CHAR, bust: 1 });
  assert.ok(Math.abs(narrow.visibleHeight - square.visibleHeight) < 1e-9,
    "窄头时结果该和方头近似一样——由高度封底");
});

test("★★ 没量到（headW 缺失/0/负）→ 退回方头近似，不许把脸放到无穷大", () => {
  const base = computeStageFraming({ ...SQUARE, ...CHAR, bust: 1 });
  for (const bad of [undefined, 0, -3]) {
    const f = computeStageFraming({ ...SQUARE, ...CHAR, headW: bad, bust: 1 });
    assert.deepEqual(f, base, `headW=${bad} 该退回近似`);
  }
});
