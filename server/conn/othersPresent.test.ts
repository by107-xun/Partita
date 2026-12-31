import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACTIVE_TASK_FOLLOW_WINDOW_MS,
  FAR_VOICE_RMS,
  OTHERS_PRESENT_TIMEOUT, OWNER_THRESHOLD,
  SHORT_FOLLOW_FLOOR, SHORT_FOLLOW_MAX, SHORT_FOLLOW_WINDOW,
  activeTaskOwnerFollowOk, provesOthersPresent, shortFollowOk,
} from "./voiceIn";

const NOW = 1_700_000_000_000;
const sec = (s: number) => Math.round(16000 * s);

test("★★ 只有【shortFollow 管不着的长句】才能证明有别人在", () => {
  assert.equal(provesOthersPresent(0.15, sec(3)), true);
  assert.equal(provesOthersPresent(0.29, sec(2.5)), true, "2.5s 正好是下界，算数");

  assert.equal(provesOthersPresent(0.05, sec(2.4)), false);
  assert.equal(provesOthersPresent(0.05, sec(0.8)), false);

  assert.equal(provesOthersPresent(OWNER_THRESHOLD, sec(5)), false, "正好到门槛就算主人");
  assert.equal(provesOthersPresent(0.65, sec(5)), false);
});

test("★★★ 能当证据的句子 和 会被跟随豁免的句子，必须完全不重叠", () => {
  for (const s of [0.5, 1.0, 1.6, 2.4, 2.5, 3.0, 6.0]) {
    const canProve = provesOthersPresent(0.05, sec(s));
    const canFollow = shortFollowOk(0.5, sec(s), NOW - 1000, 0, NOW);
    assert.ok(!(canProve && canFollow), `${s}s 的句子不该同时"能当证据"和"能被跟随"`);
  }
});

test("★★ 多人在场期间，短句跟随被关掉", () => {
  const justOwner = NOW - 1000;
  const shortEnough = sec(1.5);
  const looksABit = SHORT_FOLLOW_FLOOR + 0.01;

  assert.equal(shortFollowOk(looksABit, shortEnough, justOwner, 0, NOW), true);

  assert.equal(shortFollowOk(looksABit, shortEnough, justOwner, NOW + 1000, NOW), false);

  assert.equal(shortFollowOk(looksABit, shortEnough, justOwner, NOW - 1, NOW), true);
});

test("★ 关掉短句跟随，不影响「本来就够像主人」的句子", () => {
  const strong = 0.62;
  assert.ok(strong >= OWNER_THRESHOLD, "够像主人的句子不依赖 shortFollow");
  assert.equal(shortFollowOk(strong, sec(1.0), NOW - 1000, NOW + 1000, NOW), false, "多人模式下豁免确实关了");
});

test("★ 跟随的三个条件缺一不可（抽常量时不许改行为）", () => {
  const ok = { sim: 0.5, len: sec(1.0), last: NOW - 1000 };
  assert.equal(shortFollowOk(ok.sim, ok.len, ok.last, 0, NOW), true);

  assert.equal(shortFollowOk(SHORT_FOLLOW_FLOOR - 0.001, ok.len, ok.last, 0, NOW), false, "低于 0.12 地板");
  assert.equal(shortFollowOk(ok.sim, SHORT_FOLLOW_MAX, ok.last, 0, NOW), false, "到 2.5s 就不算短句了");
  assert.equal(shortFollowOk(ok.sim, ok.len, NOW - SHORT_FOLLOW_WINDOW, 0, NOW), false, "超过 15 秒没确认过主人");
});

test("★ 超时是 90 秒，跟访客超时同一个尺度", () => {
  assert.equal(OTHERS_PRESENT_TIMEOUT, 90000);
});

test("🎯 2026-12-31 回归：主人刚下发操控任务 27s 后短句临近声纹门槛（0.285）不误判成陌生人拉进群聊", () => {
  const base = {
    ownerSim: 0.285,
    ownerThreshold: OWNER_THRESHOLD,
    samplesLen: sec(2.01),
    peakRms: 0.111,
    lastOwnerAt: NOW - 27_000,
    othersPresentUntil: 0,
    cameraOthersPresent: false,
    now: NOW,
    hasActiveGuiOrCommand: true,
  };
  assert.equal(activeTaskOwnerFollowOk(base), true, "单人桌前刚执行 GUI 任务 27s 后的临近门槛短指令仍应算主人");
  assert.equal(activeTaskOwnerFollowOk({ ...base, ownerSim: 0.18 }), false, "真陌生人低相似度绝不放行");
  assert.equal(activeTaskOwnerFollowOk({ ...base, othersPresentUntil: NOW + 10_000 }), false, "多人态期间绝不放行");
  assert.equal(activeTaskOwnerFollowOk({ ...base, cameraOthersPresent: true }), false, "摄像头看到旁人时绝不放行");
  assert.equal(activeTaskOwnerFollowOk({ ...base, samplesLen: sec(2.6) }), false, "长句不走跟随豁免，避免与 provesOthersPresent 冲突");
  assert.equal(activeTaskOwnerFollowOk({ ...base, peakRms: FAR_VOICE_RMS - 0.005 }), false, "远场/轻声绝不放行");
  assert.equal(activeTaskOwnerFollowOk({ ...base, hasActiveGuiOrCommand: false }), false, "非操控态普通闲聊不放宽");
  assert.equal(activeTaskOwnerFollowOk({ ...base, lastOwnerAt: NOW - ACTIVE_TASK_FOLLOW_WINDOW_MS }), false, "超过 60 秒窗口失效");
});
