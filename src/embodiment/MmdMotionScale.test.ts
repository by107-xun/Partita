import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MMD_REFERENCE_HEIGHT, motionTranslationScale,
  scaleAnimationTranslations, scalePoseTranslations,
} from "./MmdMotionScale";

function anim(translations: Record<string, number[]>) {
  return { animation: { boneTracks: Object.fromEntries(
    Object.entries(translations).map(([k, v]) => [k, { translations: new Float32Array(v) }]),
  ) } };
}

test("身高比就是缩放比；量不出身高就不动", () => {
  assert.equal(motionTranslationScale(MMD_REFERENCE_HEIGHT), 1);
  assert.ok(Math.abs(motionTranslationScale(12.5) - 0.625) < 1e-9, "团子 12.5 高 → 0.625");
  assert.ok(Math.abs(motionTranslationScale(21.642) - 1.0821) < 1e-3, "维斯卡 21.6 高 → 1.08");
  for (const bad of [0, -5, NaN, Infinity]) {
    assert.equal(motionTranslationScale(bad), 1, `身高 ${bad} 该退回不缩`);
  }
  assert.equal(motionTranslationScale(20.2), 1, "差 1% 以内就别动数据");
});

test("★土下座那条：矮模型不该沉自己身高的 67%", () => {
  const a = anim({ "グルーブ": [0, -8.37, 0] });
  const scale = motionTranslationScale(12.5);
  scaleAnimationTranslations(a, scale);

  const dropped = Math.abs(a.animation.boneTracks["グルーブ"]!.translations[1]!);
  assert.ok(Math.abs(dropped / 12.5 - 8.37 / MMD_REFERENCE_HEIGHT) < 1e-6, "占身高的比例该和标准模型一致");
  assert.ok(dropped < 8.37, "绝对位移该变小");
});

test("只动位移，不动旋转和没位移的骨头", () => {
  const a = anim({ "センター": [1, 2, 3], "右腕": [0, 0, 0] });
  const report = scaleAnimationTranslations(a, 0.5);
  assert.deepEqual([...a.animation.boneTracks["センター"]!.translations], [0.5, 1, 1.5]);
  assert.deepEqual([...a.animation.boneTracks["右腕"]!.translations], [0, 0, 0], "本来就不动的别碰");
  assert.equal(report.bones, 1, "只该数【真的有位移】的那根");
  assert.ok(Math.abs(report.maxBefore - 3) < 1e-6);
});

test("★幂等：同一条动画缩两次不会越播越沉", () => {
  const a = anim({ "センター": [0, -4, 0] });
  scaleAnimationTranslations(a, 0.5);
  scaleAnimationTranslations(a, 0.5);
  assert.ok(Math.abs(a.animation.boneTracks["センター"]!.translations[1]! + 2) < 1e-6, "只该缩一次");
});

test("scale=1 时一个字节都不写", () => {
  const a = anim({ "センター": [1, 2, 3] });
  scaleAnimationTranslations(a, 1);
  assert.deepEqual([...a.animation.boneTracks["センター"]!.translations], [1, 2, 3]);
});

test("过渡桥的目标姿势跟着缩，起手姿势不归它管", () => {
  const to = new Map([
    ["センター", { pos: [2, -8, 4] as const, quat: [0, 0, 0, 1] as const }],
    ["右腕", { pos: [0, 0, 0] as const, quat: [0, 0, 0, 1] as const }],
  ]);
  scalePoseTranslations(to, 0.625);
  assert.deepEqual(to.get("センター")!.pos, [1.25, -5, 2.5]);
  assert.deepEqual(to.get("右腕")!.pos, [0, 0, 0]);
  assert.deepEqual(to.get("センター")!.quat, [0, 0, 0, 1], "旋转不能被动到");
});

test("退化输入不炸", () => {
  for (const bad of [null, undefined, 42, "x", {}, { animation: {} }]) {
    assert.doesNotThrow(() => scaleAnimationTranslations(bad, 0.5));
  }
  assert.doesNotThrow(() => scalePoseTranslations(new Map(), 0.5));
});
