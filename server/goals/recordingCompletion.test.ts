import test from "node:test";
import assert from "node:assert/strict";
import { matchClassAttendanceDischarge } from "./recordingCompletion";

test("🏫 随身听上课实况自动销账：仅销账单纯「去上某课」出勤待办，绝不误销同课作业/汇报/考试", () => {
  const entries = [
    { id: "c1", weekday: 3, start: "13:30", end: "15:10", course: "统计分析实务1班", place: "D108", source: "手打" as const, createdAt: 0 },
  ];
  const inClassMs = Date.parse("2026-12-16T13:45:00+08:00");

  const ok = matchClassAttendanceDischarge(
    { what: "去上统计分析实务1班（D108）", dueAt: "2026-12-16T13:30:00+08:00" },
    inClassMs,
    "上课听讲",
    6,
    entries,
  );
  assert.ok(ok && ok.includes("随身听证实已在教室上课") && ok.includes("统计分析实务"));

  for (const what of [
    "提交统计分析实务作业",
    "统计分析实务小组汇报",
    "统计分析实务期末考试",
    "帮同学定位签到统计分析实务课",
  ]) {
    const blocked = matchClassAttendanceDischarge(
      { what, dueAt: "2026-12-16T13:30:00+08:00" },
      inClassMs,
      "上课听讲",
      6,
      entries,
    );
    assert.equal(blocked, null, `不得误销核心任务：${what}`);
  }

  const tooEarly = matchClassAttendanceDischarge(
    { what: "去上统计分析实务1班（D108）", dueAt: "2026-12-16T13:30:00+08:00" },
    Date.parse("2026-12-16T13:28:00+08:00"),
    "上课听讲",
    6,
    entries,
  );
  assert.equal(tooEarly, null);
});
