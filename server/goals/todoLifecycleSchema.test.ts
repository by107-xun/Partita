import test from "node:test";
import assert from "node:assert/strict";
import type { TimetableEntry } from "../schedule/logic";
import { validateLifecycleTransition } from "./todoLifecycleSchema";

const TT: TimetableEntry[] = [
  { id: "c1", course: "专业法规实务", weekday: 3, start: "09:55", end: "11:45", source: "手打", createdAt: 1 },
];

test("🔄📋 统一待办状态机底线护栏：模型误标 COMPLETE 自动降级为 PARTIAL_STEP 或 DEFER_TURN", () => {
  const todo = {
    id: 125,
    what: "专业法规21组首次汇报：PPT讲稿已发群，到场纸质手签",
    dueAt: "2026-12-16T01:55:00.000Z",
    originNote: "专业法规实务",
    state: "open" as const,
  };
  const now = Date.parse("2026-12-16T03:50:00.000Z");

  const v1 = validateLifecycleTransition(
    { todoId: 125, action: "COMPLETE", quote: "我（主人自己）：签了" },
    todo,
    ["队友：今天只到第十组", "我（主人自己）：签了"],
    TT,
    now,
  );
  assert.equal(v1.accepted, true);
  assert.equal(v1.effectiveAction, "DEFER_TURN");
  assert.equal(v1.computedDueAt, "2026-12-23T01:55:00.000Z");

  const v2 = validateLifecycleTransition(
    { todoId: 125, action: "COMPLETE", quote: "我（主人自己）：签了" },
    todo,
    ["队友：帮我签下", "我（主人自己）：签了"],
    TT,
    now,
  );
  assert.equal(v2.accepted, true);
  assert.equal(v2.effectiveAction, "PARTIAL_STEP");

  const v3 = validateLifecycleTransition(
    { todoId: 125, action: "COMPLETE", quote: "我（主人自己）：汇报完了" },
    todo,
    ["我（主人自己）：签了"],
    TT,
    now,
  );
  assert.equal(v3.accepted, false);
  assert.equal(v3.effectiveAction, "NOOP");

  const v4 = validateLifecycleTransition(
    { todoId: 125, action: "COMPLETE", quote: "我（主人自己）：21组汇报完了，刚下台" },
    todo,
    ["我（主人自己）：21组汇报完了，刚下台"],
    TT,
    now,
  );
  assert.equal(v4.accepted, true);
  assert.equal(v4.effectiveAction, "COMPLETE");
});
