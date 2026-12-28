import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FaceOnset, ONSET_FALL_SECONDS, ONSET_HOLD_SECONDS, ONSET_TOTAL_SECONDS,
  onsetEnvelope, onsetWeight,
} from "./faceOnset";

test("包络形状：先保持满格，再平滑落到 0", () => {
  assert.equal(onsetEnvelope(ONSET_TOTAL_SECONDS), 1);
  assert.equal(onsetEnvelope(ONSET_FALL_SECONDS), 1, "保持段结束的那一刻仍是满格");
  assert.equal(onsetEnvelope(0), 0);
  assert.equal(onsetEnvelope(-1), 0);
  assert.ok(Math.abs(onsetEnvelope(ONSET_FALL_SECONDS / 2) - 0.5) < 1e-9, "半程该在一半");

  let prev = 0;
  for (let i = 1; i <= 20; i++) {
    const v = onsetEnvelope((i / 20) * ONSET_FALL_SECONDS);
    assert.ok(v >= prev, "落的过程不能回头");
    prev = v;
  }
});

test("★峰值按剩余余量算，常驻已经很强时不硬顶到 1 再回落", () => {
  assert.ok(onsetWeight(0.3, 1) > 0.3, "包络满格时该冲上去");
  assert.equal(onsetWeight(0.3, 0), 0.3, "包络走完就回到常驻强度");
  assert.equal(onsetWeight(1, 1), 1, "常驻已经满了就没得冲，也不该溢出");

  const weak = onsetWeight(0.2, 1) - 0.2;
  const strong = onsetWeight(0.8, 1) - 0.8;
  assert.ok(weak > strong, "常驻越强，冲的幅度越小");
  for (const s of [0, 0.5, 1]) {
    const v = onsetWeight(s, 1);
    assert.ok(v >= 0 && v <= 1, `冲峰不能越界（常驻 ${s} → ${v}）`);
  }
});

test("★情绪没变就自己走完，别每帧重新冲", () => {
  const onset = new FaceOnset();
  assert.equal(onset.update("happy", 0), 1, "刚切过来是满格");
  assert.equal(onset.update("happy", ONSET_HOLD_SECONDS), 1, "保持段内还是满格");
  const mid = onset.update("happy", ONSET_FALL_SECONDS / 2);
  assert.ok(mid > 0 && mid < 1, "开始往下落");
  assert.equal(onset.update("happy", 99), 0, "走完就归零");
  assert.equal(onset.update("happy", 1), 0, "情绪不变不会再冲");
});

test("换了情绪才重新起一次", () => {
  const onset = new FaceOnset();
  onset.update("happy", 0);
  onset.update("happy", 99);
  assert.equal(onset.remaining, 0);
  assert.equal(onset.update("sad", 0), 1, "换情绪要重新冲");
  assert.ok(Math.abs(onset.remaining - ONSET_TOTAL_SECONDS) < 1e-9);
});

test("换模型清干净，不把上一只的余量带过来", () => {
  const onset = new FaceOnset();
  onset.update("happy", 0);
  onset.reset();
  assert.equal(onset.remaining, 0);
  assert.equal(onset.update("happy", 0), 1, "reset 之后同名情绪也算新的一次");
});

test("退化输入：负的帧间隔不该把包络倒着走", () => {
  const onset = new FaceOnset();
  onset.update("happy", 0);
  onset.update("happy", -5);
  assert.ok(Math.abs(onset.remaining - ONSET_TOTAL_SECONDS) < 1e-9);
});
