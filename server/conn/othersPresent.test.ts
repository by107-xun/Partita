import assert from "node:assert/strict";
import { test } from "node:test";
import {
  OTHERS_PRESENT_TIMEOUT, OWNER_THRESHOLD,
  SHORT_FOLLOW_FLOOR, SHORT_FOLLOW_MAX, SHORT_FOLLOW_WINDOW,
  provesOthersPresent, shortFollowOk,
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
