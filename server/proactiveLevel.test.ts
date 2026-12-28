import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyNudgeState, pickNudge } from "./nudges";
import { levelOf, levelPatch, proactiveIntent } from "./proactiveLevel";

test("🎚 一句话调档：各种说法", () => {
  for (const s of ["以后别主动找我了", "不用主动找我", "不要主动开口", "别没事找我", "把主动发言关掉"]) assert.equal(proactiveIntent(s), "关", s);
  for (const s of ["少找我一点", "少点主动", "主动少一点", "别老找我", "别总是主动", "把主动调低"]) assert.equal(proactiveIntent(s), "少", s);
  for (const s of ["多找我", "多跟我聊", "你主动一点", "把主动调高"]) assert.equal(proactiveIntent(s), "多", s);
  for (const s of ["恢复主动", "主动恢复正常", "可以主动找我了", "调回默认的主动"]) assert.equal(proactiveIntent(s), "正常", s);
  for (const s of ["你现在主动程度是多少", "主动程度是什么"]) assert.equal(proactiveIntent(s), "问", s);
});

test("🎚 不该动：这一会儿嫌烦、说别人、不相干", () => {
  for (const s of ["别吵", "待会再说", "别烦我", "他很主动", "老师主动找我聊了", "别主动找他", "我主动联系她了", "今晚吃什么", "少说点废话", "主动脉那个病"]) {
    assert.equal(proactiveIntent(s), null, s);
  }
});

test("🎚 档位和设置互相对得上；手填的数按最接近的算", () => {
  assert.deepEqual(levelPatch("关"), { proactiveSpeech: { enabled: false }, innerThought: { enabled: false }, nudges: { enabled: false } });
  assert.deepEqual(levelPatch("少"), { proactiveSpeech: { enabled: true, intervalMin: 60, maxMisses: 1 }, innerThought: { enabled: true }, nudges: { enabled: true } });
  assert.deepEqual(levelPatch("多"), { proactiveSpeech: { enabled: true, intervalMin: 10, maxMisses: 3 }, innerThought: { enabled: true }, nudges: { enabled: true } });
  for (const l of ["关", "少", "正常", "多"] as const) assert.equal(levelOf(levelPatch(l).proactiveSpeech), l);
  assert.equal(levelOf({ enabled: true, intervalMin: 30 }), "正常");
  assert.equal(levelOf({ enabled: true, intervalMin: 90 }), "少");
  assert.equal(levelOf(undefined), "正常");
});

test("🎚 小提醒开关关了（urgentOnly）：待办快到了照常，饭点、太晚了、歇歇不出", () => {
  const at = (hhmm: string) => Date.parse(`2026-03-02T${hhmm}:00+08:00`);
  const quiet = { idleSec: 10, breakMin: 60, urgentOnly: true };
  const todo = { id: 1, what: "给老周回电话", dueAt: at("12:30") };
  assert.match(pickNudge(emptyNudgeState(), { ...quiet, now: at("12:00"), todos: [todo] })?.text ?? "", /给老周回电话/);
  assert.equal(pickNudge(emptyNudgeState(), { ...quiet, now: at("12:00"), todos: [] }), null);
  assert.equal(pickNudge(emptyNudgeState(), { ...quiet, now: at("01:00"), todos: [] }), null);
  const sat = { ...emptyNudgeState(), activeSince: at("09:00") };
  assert.equal(pickNudge(sat, { ...quiet, now: at("15:00"), todos: [] }), null);
  assert.match(pickNudge(emptyNudgeState(), { ...quiet, urgentOnly: false, now: at("12:00"), todos: [] })?.text ?? "", /🍚/);
});
