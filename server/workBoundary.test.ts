import assert from "node:assert/strict";
import { test } from "node:test";
import { GUEST_TAG, OWNER_TAG } from "./provenance";
import { evaluateWorkExecution, mayTriggerWork } from "./workBoundary";

test("★★★ 访客最多说话 —— 绝不能动手（主人 2026-09-18 定的边界）", () => {
  assert.equal(mayTriggerWork({ learnOwner: false, speakerTag: GUEST_TAG }), false);
});

test("★★★ 就算哪天有人为了【记忆功能】把访客的 learnOwner 打开，这道闸也不许开", () => {
  assert.equal(mayTriggerWork({ learnOwner: true, speakerTag: GUEST_TAG }), false,
    "出身是访客 → 不看 learnOwner，直接不许");
});

test("★ 主人自己的话照常能动手", () => {
  assert.equal(mayTriggerWork({ learnOwner: true, speakerTag: undefined }), true);
  assert.equal(mayTriggerWork({ learnOwner: true, speakerTag: OWNER_TAG }), true,
    "多人在场时主人的话带「主人：」标记，仍然是主人");
});

test("★ 它自己的话 / 主动开口 / 视频里的声音 —— 也不能动手", () => {
  assert.equal(mayTriggerWork({ learnOwner: false, speakerTag: undefined }), false);
});

test("★ 两道闸是【与】不是【或】：任何一道不过都不许", () => {
  const cases: [boolean, string | undefined, boolean][] = [
    [true, undefined, true],
    [true, GUEST_TAG, false],
    [false, undefined, false],
    [false, GUEST_TAG, false],
  ];
  for (const [learnOwner, speakerTag, want] of cases) {
    assert.equal(mayTriggerWork({ learnOwner, speakerTag }), want,
      `learnOwner=${learnOwner} speakerTag=${speakerTag}`);
  }
});

test("★★★ 认不出是谁的人（某人1/某人2…）与已命名访客/旁人都绝不能动手", async () => {
  const { STRANGER_TAG, guestSpeakerTag, strangerSpeakerTag } = await import("./provenance");
  for (const n of [1, 2, 7]) {
    assert.equal(mayTriggerWork({ learnOwner: false, speakerTag: `${STRANGER_TAG}${n}` }), false);
    assert.equal(mayTriggerWork({ learnOwner: true, speakerTag: `${STRANGER_TAG}${n}` }), false,
      "同样不看 learnOwner");
  }
  assert.equal(mayTriggerWork({ learnOwner: true, speakerTag: guestSpeakerTag("小林") }), false);
  assert.equal(mayTriggerWork({ learnOwner: true, speakerTag: strangerSpeakerTag("小周") }), false);
  assert.equal(mayTriggerWork({ learnOwner: true, speakerTag: "任意未登记旁人" }), false);
});

test("★★★ 一直听总闸（回归）：decision=none 带装手/重试兜底也必须等对象闸，访客说话绝不滑进 applyWorkDecision", () => {
  assert.deepEqual(
    evaluateWorkExecution({ decisionDo: "none", forcedWork: false, callerAllowed: true, hasNoneSideEffect: true, hasGate: true }),
    { run: true, needGate: true },
  );
  assert.deepEqual(
    evaluateWorkExecution({ decisionDo: "none", forcedWork: false, callerAllowed: true, hasNoneSideEffect: false, hasGate: true }),
    { run: false, needGate: false },
  );
  assert.deepEqual(
    evaluateWorkExecution({ decisionDo: "none", forcedWork: false, callerAllowed: false, hasNoneSideEffect: true, hasGate: false }),
    { run: false, needGate: false },
  );
  assert.deepEqual(
    evaluateWorkExecution({ decisionDo: "cancel", forcedWork: false, callerAllowed: true, hasNoneSideEffect: false, hasGate: true }),
    { run: true, needGate: false },
  );
});
