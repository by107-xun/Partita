import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EmotionLease, estimateSpeechMs,
  SPEECH_CAP_MS, EMO_HOLD_MIN_MS, EMO_TAIL_MS, IDLE_THOUGHT_MS, IDLE_VIBE_MS, SPEECH_CHAR_MS,
} from "./emotionLease";

const T0 = 1_000_000;

test("说话这一下挂到【这句话说完】，不是挂固定秒数", () => {
  const lease = new EmotionLease();
  lease.take("speech", T0, estimateSpeechMs("嗯"), { ownsMix: true, speaking: true });
  assert.equal(lease.expire(T0 + 10_000), undefined, "还在说话，脸不该撤");
  assert.equal(lease.expire(T0 + 20_000), undefined);
  lease.voice(false, T0 + 20_000);
  assert.equal(lease.expire(T0 + 20_000), undefined, "留一口余韵，不是话音一落就垮脸");
  assert.deepEqual(lease.expire(T0 + 20_000 + EMO_TAIL_MS), { ownsMix: true }, "余韵过了就交还给心情底色");
  assert.equal(lease.active, false);
});

test("语音晚一步才响：估算作废，改跟着语音走", () => {
  const lease = new EmotionLease();
  lease.take("speech", T0, EMO_HOLD_MIN_MS, { ownsMix: true, speaking: false });
  lease.voice(true, T0 + 500);
  assert.equal(lease.expire(T0 + EMO_HOLD_MIN_MS + 1), undefined, "估的时长该让位给真信号");
  lease.voice(false, T0 + 9_000);
  assert.ok(lease.expire(T0 + 9_000 + EMO_TAIL_MS));
});

test("没听见开始就来的「停了」是上一句的尾巴，不能拿它收尾", () => {
  const lease = new EmotionLease();
  lease.take("speech", T0, 30_000, { ownsMix: true, speaking: false });
  lease.voice(false, T0 + 50);
  assert.equal(lease.expire(T0 + 50 + EMO_TAIL_MS + 1), undefined, "被上一句的尾巴提前收掉了");
  assert.equal(lease.expire(T0 + 29_000), undefined, "该按自己估的时长走完");
});

test("关了语音也收得回来：估的时长自己到期", () => {
  const lease = new EmotionLease();
  const text = "今天天气不错，我刚才在想你会不会来找我说话。";
  lease.take("speech", T0, estimateSpeechMs(text), { ownsMix: true, speaking: false });
  const expected = text.length * SPEECH_CHAR_MS;
  assert.equal(lease.expire(T0 + expected - 100), undefined);
  assert.deepEqual(lease.expire(T0 + expected), { ownsMix: true });
});

test("死上限：信号全丢了也不会永远挂着一张脸", () => {
  const lease = new EmotionLease();
  lease.take("speech", T0, SPEECH_CAP_MS * 10, { ownsMix: true, speaking: true });
  lease.voice(true, T0);
  assert.equal(lease.expire(T0 + SPEECH_CAP_MS - 1), undefined);
  assert.ok(lease.expire(T0 + SPEECH_CAP_MS), "到死上限必须松手");
});

test("念头挂到念头飘完，语音信号跟它无关", () => {
  const thought = new EmotionLease();
  thought.take("thought", T0, IDLE_THOUGHT_MS, { ownsMix: true });
  thought.voice(false, T0 + 100);
  assert.equal(thought.expire(T0 + IDLE_THOUGHT_MS - 1), undefined);
  assert.deepEqual(thought.expire(T0 + IDLE_THOUGHT_MS), { ownsMix: true });
});

test("一阵待机神态不挡下一阵，但说话和念头挡", () => {
  const lease = new EmotionLease();
  assert.equal(lease.blocksIdleVibe, false, "空租约不该挡");
  lease.take("idle_vibe", T0, IDLE_VIBE_MS, { ownsMix: true });
  assert.equal(lease.blocksIdleVibe, false, "神态把下一阵神态挡住了");
  lease.take("speech", T0, 3000, { ownsMix: true });
  assert.equal(lease.blocksIdleVibe, true, "正在说话还让神态插进来");
  lease.take("thought", T0, IDLE_THOUGHT_MS, { ownsMix: true });
  assert.equal(lease.blocksIdleVibe, true, "念头正飘着还让神态插进来");
});

test("再短的一句话也看得出来；新一轮开口能直接作废", () => {
  const lease = new EmotionLease();
  lease.take("speech", T0, 200, { ownsMix: true });
  assert.equal(lease.expire(T0 + 1000), undefined, "200ms 的估算该被抬到下限");
  assert.ok(lease.expire(T0 + EMO_HOLD_MIN_MS));

  lease.take("thought", T0, IDLE_THOUGHT_MS, { ownsMix: true });
  assert.equal(lease.active, true);
  lease.clear();
  assert.equal(lease.active, false);
  assert.equal(lease.expire(T0 + 999_999), undefined, "作废之后不该再回一次收尾");
});

test("死上限只管说话：待机神态请几分钟就是几分钟", () => {
  const lease = new EmotionLease();
  lease.take("idle_vibe", T0, IDLE_VIBE_MS, { ownsMix: true });
  assert.equal(lease.expire(T0 + SPEECH_CAP_MS + 1), undefined, "被说话的死上限截断了");
  assert.equal(lease.expire(T0 + IDLE_VIBE_MS - 1), undefined);
  assert.deepEqual(lease.expire(T0 + IDLE_VIBE_MS), { ownsMix: true });
});
