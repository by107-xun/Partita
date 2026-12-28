import test from "node:test";
import assert from "node:assert/strict";
import type { TimetableEntry } from "../schedule/logic";
import {
  computeNextTurnDueAt,
  evaluateTurnRollover,
  extractTurnProgress,
  extractTurnSlot,
  parseZhOrNum,
} from "./turnRollover";

const MOCK_TIMETABLE: TimetableEntry[] = [
  {
    id: "tt-1",
    course: "专业法规实务",
    weekday: 3,
    start: "09:55",
    end: "11:45",
    source: "手打",
    createdAt: 1,
  },
];

test("🔄 轮转排号解析：识别中文/阿拉伯组号并避开日期和教室号", () => {
  assert.equal(parseZhOrNum("21"), 21);
  assert.equal(parseZhOrNum("二十一"), 21);
  assert.equal(parseZhOrNum("十"), 10);
  assert.equal(parseZhOrNum("十二"), 12);

  const s1 = extractTurnSlot("专业法规21组首次汇报：PPT已发群，到场手签");
  assert.equal(s1?.slot, 21);
  assert.equal(s1?.unit, "组");

  const s2 = extractTurnSlot("12.29 政策课第18组上台汇报");
  assert.equal(s2?.slot, 18);

  assert.equal(extractTurnSlot("12月16号 B304 3号教室汇报"), null);
});

test("🔄 进度比较与自动顺延：今天只到第10组（10 < 21）→ 自动顺延到课表下周三 09:55", () => {
  const dueAt = "2026-12-16T01:55:00.000Z";
  const nowAfterClass = Date.parse("2026-12-16T03:50:00.000Z");

  const progress = extractTurnProgress(["队友：今天只讲到第十组，我们二十一组下周吧"]);
  assert.equal(progress?.reached, 10);
  assert.equal(progress?.deferred, true);

  const decision = evaluateTurnRollover(
    {
      id: 125,
      what: "专业法规21组首次汇报：PPT讲稿已发群，到场纸质手签",
      dueAt,
      originNote: "专业法规实务课程通知",
      state: "open",
    },
    ["队友：今天只讲到第十组"],
    MOCK_TIMETABLE,
    nowAfterClass,
  );
  assert.ok(decision?.shouldRoll, "10 < 21 应触发自动顺延");
  assert.equal(decision?.nextDueAt, "2026-12-23T01:55:00.000Z", "应顺延至下周三 09:55");
  assert.match(decision?.via ?? "", /专业法规实务/);

  const passedSlot = evaluateTurnRollover(
    {
      id: 125,
      what: "专业法规21组首次汇报",
      dueAt,
      originNote: "",
      state: "open",
    },
    ["队友：今天讲到第25组了"],
    MOCK_TIMETABLE,
    Date.parse("2026-12-16T03:30:00.000Z"),
  );
  assert.equal(passedSlot, null);
});

test("🔄 课后隐式兜底顺延 + 法定节假日跳过（元旦 2026-01-01 休 → 顺延到下周）", () => {
  const dueAt = "2026-12-16T01:55:00.000Z";
  const now3hLater = Date.parse("2026-12-16T05:00:00.000Z");
  const fallback = evaluateTurnRollover(
    {
      id: 125,
      what: "专业法规21组首次汇报：到场纸质手签",
      dueAt,
      originNote: "专业法规实务",
      state: "open",
    },
    [],
    MOCK_TIMETABLE,
    now3hLater,
  );
  assert.ok(fallback?.shouldRoll, "带排号的汇报课后 2.5h 仍未结项应自动顺延下一节");
  assert.equal(fallback?.nextDueAt, "2026-12-23T01:55:00.000Z");

  const noDoubleRoll = evaluateTurnRollover(
    { id: 125, what: "专业法规21组首次汇报", dueAt, originNote: "", state: "open" },
    [],
    MOCK_TIMETABLE,
    now3hLater,
    dueAt,
  );
  assert.equal(noDoubleRoll, null);

  const holidayRoll = computeNextTurnDueAt(
    "项目组周四例会汇报",
    "",
    "2025-12-25T02:00:00.000Z",
    [],
    Date.parse("2025-12-25T05:00:00.000Z"),
    true,
  );
  assert.equal(holidayRoll.dueAt, "2026-01-08T02:00:00.000Z");
});
