import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  _setBriefingStatePathForTest,
  buildDailyBriefing,
  markBriefingSent,
  pickDueScheduledBriefing,
} from "./dailyBriefing";

test("🌅🌙 主动晨间/晚间简报：融合课表、天气带伞提醒、到期与待批复执行单，按日去重防重推", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-brief-"));
  _setBriefingStatePathForTest(path.join(tmp, "briefing-state.json"));
  try {
    const wedMorning = Date.parse("2026-12-16T08:15:00+08:00");
    const m = buildDailyBriefing("morning", wedMorning, {
      timetable: [
        { id: "c1", weekday: 3, start: "09:55", end: "11:35", course: "临床数据分析", place: "B203", source: "手打", createdAt: wedMorning },
        { id: "c2", weekday: 4, start: "08:00", end: "09:40", course: "统计实务", place: "A101", source: "手打", createdAt: wedMorning },
      ],
      weather: { tempC: 7, lowC: 5, highC: 10, code: "rain", label: "小雨", updatedAt: wedMorning },
      openTodos: [{
        id: 1, what: "提交中期报告", dueAt: "2026-12-16T18:00:00+08:00", leadMin: 30,
        state: "open", discharge: "at_time", createdAt: "2026-12-15T10:00:00+08:00",
      } as never],
      runs: [{
        id: "exec_1111", goal: "提交课程问卷", status: "awaiting_approval",
        steps: [], matchedFiles: [], createdAt: wedMorning, updatedAt: wedMorning,
      }],
      turnTracked: [],
    });
    assert.match(m.summary, /记得带伞/);
    assert.match(m.summary, /临床数据分析/);
    assert.match(m.summary, /提交中期报告/);
    assert.match(m.summary, /批复/);

    const wedNight = Date.parse("2026-12-16T22:00:00+08:00");
    const e = buildDailyBriefing("evening", wedNight, {
      timetable: [{ id: "c2", weekday: 4, start: "08:00", end: "09:40", course: "统计实务", place: "A101", source: "手打", createdAt: wedNight }],
      weather: null,
      openTodos: [{
        id: 2, what: "下周二小组汇报", dueAt: "2026-12-22T14:00:00+08:00", leadMin: 30,
        state: "open", discharge: "at_time", createdAt: "2026-12-15T10:00:00+08:00",
      } as never],
      runs: [],
      turnTracked: [],
    });
    assert.match(e.summary, /早课/);
    assert.match(e.summary, /统计实务/);
    assert.match(e.summary, /明天暂无待办安排/);
    assert.deepEqual(e.sections.todos, []);

    assert.equal(pickDueScheduledBriefing(wedMorning), "morning");
    markBriefingSent("morning", wedMorning);
    assert.equal(pickDueScheduledBriefing(wedMorning), null);
    assert.equal(pickDueScheduledBriefing(wedNight), "evening");
    markBriefingSent("evening", wedNight);
    assert.equal(pickDueScheduledBriefing(wedNight), null);
  } finally {
    _setBriefingStatePathForTest(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("🎊 晚间简报尊重节假日放假不报假课、使用明日预报温度、不重复拼接日期前缀并修剪断句标点", () => {
  const newYearsEve = Date.parse("2026-12-31T22:45:00+08:00");
  const e = buildDailyBriefing("evening", newYearsEve, {
    timetable: [
      { id: "c1", weekday: 5, start: "09:55", end: "11:35", course: "马克思主义与社会科学方法论", place: "A201", source: "手打", createdAt: newYearsEve },
    ],
    holiday: { kind: "休", name: "元旦" },
    weather: {
      tempC: 8, lowC: 1, highC: 9, code: "clear", label: "晴", updatedAt: newYearsEve,
      tomorrowLabel: "多云", tomorrowCode: "cloudy", tomorrowLowC: -4, tomorrowHighC: 2,
    },
    openTodos: [{
      id: 10,
      what: "1月1日 13:30 参加跨年线上复盘交流会（含年度总结与下阶段计划｜",
      dueAt: "2027-01-01T13:30:00+08:00",
      leadMin: 30,
      state: "open",
      discharge: "at_time",
      createdAt: "2026-12-30T10:00:00+08:00",
    } as never],
    runs: [],
    turnTracked: [],
    wellnessNote: null,
  });
  assert.deepEqual(e.sections.classes, [], "元旦放假明天不应列出课表课程");
  assert.match(e.summary, /元旦放假，没有排课/);
  assert.match(e.summary, /明日天气 多云 -4~2°C/, "晚间简报应报明日预报而非当日气温");
  assert.doesNotMatch(e.summary, /1月1日 13:30 1月1日/, "不应重复拼接日期前缀");
  assert.doesNotMatch(e.sections.todos[0] ?? "", /[（｜]$/, "截断尾部不应留残缺标点");
});
