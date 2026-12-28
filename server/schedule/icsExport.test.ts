import test from "node:test";
import assert from "node:assert/strict";
import { buildPartitaIcs, escapeIcsText } from "./icsExport";

test("📅🔗 RFC 5545 .ics 导出：课表周循环、待办精确提前提醒 VALARM、周期规则与特殊字符转义", () => {
  assert.equal(escapeIcsText("A, B; C\nD"), "A\\, B\\; C\\nD");

  const fixedNow = Date.parse("2026-12-16T10:00:00+08:00");
  const ics = buildPartitaIcs({
    now: fixedNow,
    tz: "Asia/Shanghai",
    timetable: [
      { id: "c1", weekday: 3, start: "09:55", end: "11:35", course: "统计分析实务", place: "B304", teacher: "示例老师", source: "手打", createdAt: fixedNow },
    ],
    todos: [
      {
        id: 88,
        what: "期末英语考试",
        originNote: "带证件, 提前到场",
        dueAt: "2027-01-08T09:00:00+08:00",
        leadMin: 60,
        state: "open",
        discharge: "at_time",
        createdAt: "2026-12-16T09:00:00+08:00",
      } as never,
    ],
    recurring: [
      {
        id: "rec_1",
        title: "周报整理提交",
        cadence: "weekly",
        weekdays: [5],
        time: "18:00",
        leadMin: 45,
        skipHolidays: false,
        active: true,
        autoDetected: false,
        source: "manual",
        quote: "",
        createdAt: fixedNow,
      },
    ],
  });

  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /RRULE:FREQ=WEEKLY;BYDAY=WE/);
  assert.match(ics, /SUMMARY:统计分析实务/);
  assert.match(ics, /LOCATION:B304/);
  assert.match(ics, /UID:partita-todo-88@partita\.local/);
  assert.match(ics, /TRIGGER:-PT60M/);
  assert.match(ics, /DESCRIPTION:带证件\\, 提前到场/);
  assert.match(ics, /SUMMARY:\[每周\] 周报整理提交/);
  assert.match(ics, /RRULE:FREQ=WEEKLY;BYDAY=FR/);
  assert.match(ics, /END:VCALENDAR\r\n$/);
});
