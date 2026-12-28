import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { autoCourse } from "../sessions/course";
import { applyImport, importSummary } from "./import";
import { asksSchedule, clockOf, dayAskedText, entryAt, isScheduleEntry, looksLikeTimetable, mergeEntries, normalizeEntry, normalizeEvent, normalizePeriods, timetableText, weekdayOf } from "./logic";
import { _setTimetableDir, timetable } from "./store";

const NOW = Date.parse("2026-10-28T12:00:00+08:00");
const tue14 = Date.parse("2026-11-03T14:05:00+08:00");

test("🗓 星期 / 钟点由代码读：周二、星期二、2、Tue；下午2点半 → 14:30；读不出 = 空", () => {
  assert.deepEqual(["周二", "星期二", "礼拜二", "2", "Tue", 2, "周八", ""].map(weekdayOf), [2, 2, 2, 2, 2, 2, 0, 0]);
  assert.deepEqual(["8:00", "08:00", "8点", "下午2点半", "14.30", "晚上7点", "25:00", "随便"].map(clockOf), ["08:00", "08:00", "08:00", "14:30", "14:30", "19:00", "", ""]);
});

test("🗓 一条课表：要课程名 + 星期 + （钟点或节次）；只有节次时按作息表补钟点；时间倒过来 / 太长的不收", () => {
  const ok = normalizeEntry({ course: "天文 观测", weekday: "周二", start: "14:00", end: "15:30", place: "教三201" }, "截图", NOW);
  assert.deepEqual(ok.entry && { c: ok.entry.course, w: ok.entry.weekday, s: ok.entry.start, e: ok.entry.end, p: ok.entry.place }, { c: "天文观测", w: 2, s: "14:00", e: "15:30", p: "教三201" });
  const periods = normalizePeriods([{ period: 1, start: "8:00", end: "8:45" }, { period: 2, start: "8:55", end: "9:40" }, { period: 3, start: "乱写", end: "x" }]);
  assert.deepEqual(Object.keys(periods), ["1", "2"]);
  const byPeriod = normalizeEntry({ course: "数据库", weekday: 3, periodFrom: 1, periodTo: 2 }, "截图", NOW, periods).entry!;
  assert.deepEqual([byPeriod.start, byPeriod.end, byPeriod.periods], ["08:00", "09:40", [1, 2]]);
  assert.equal(normalizeEntry({ course: "数据库", weekday: 3, periodFrom: 1, periodTo: 2 }, "截图", NOW).entry?.start, undefined, "没作息表：只留节次");
  assert.match(normalizeEntry({ course: "体育", weekday: 5, start: "16:00", end: "15:00" }, "截图", NOW).why, /时间不对/);
  assert.match(normalizeEntry({ course: "体育", weekday: "某天", start: "16:00", end: "17:00" }, "截图", NOW).why, /星期几/);
  assert.match(normalizeEntry({ course: "体育", weekday: 5 }, "截图", NOW).why, /几点或第几节/);
});

test("🗓 一次性日程：日期 + 钟点都读得出、还没过去才收", () => {
  assert.equal(normalizeEvent({ what: "期中考试", date: "2026-11-12", time: "9:00", place: "大礼堂" }, NOW)?.dueAt, new Date("2026-11-12T09:00:00+08:00").toISOString());
  assert.equal(normalizeEvent({ what: "期中考试", date: "下周", time: "9:00" }, NOW), null);
  assert.equal(normalizeEvent({ what: "开学典礼", date: "2026-09-01", time: "9:00" }, NOW), null, "已经过了");
});

test("🗓 新读到的盖掉同一格的旧的；这个时刻课表上是哪节课（开始前一刻钟起算）", () => {
  const e = (course: string, weekday: number, start: string, end: string) => normalizeEntry({ course, weekday, start, end }, "截图", NOW).entry!;
  const merged = mergeEntries([e("天文", 2, "14:00", "15:30"), e("数据库", 3, "08:00", "09:40")], [e("天文观测", 2, "14:00", "15:30")]);
  assert.deepEqual(merged.map((x) => x.course), ["天文观测", "数据库"]);
  assert.equal(entryAt(merged, tue14)?.course, "天文观测");
  assert.equal(entryAt(merged, Date.parse("2026-11-03T13:50:00+08:00"))?.course, "天文观测", "开始前一刻钟");
  assert.equal(entryAt(merged, Date.parse("2026-11-03T16:00:00+08:00")), null);
  assert.match(timetableText(merged), /周二 14:00–15:30 天文观测/);
});

test("🗓 哪句是在录、哪句是在问；一次性的「周五下午开会」不在这儿录（待办那条会记）", () => {
  assert.equal(isScheduleEntry("我每周二下午2点到3点半上天文课"), true);
  assert.equal(isScheduleEntry("周三上午第1-2节是数据库课"), true);
  assert.equal(isScheduleEntry("我周二有什么课"), false, "问的");
  assert.equal(isScheduleEntry("周五下午三点开会"), false, "一次性的会");
  assert.equal(asksSchedule("我明天有什么课？"), true);
  assert.equal(asksSchedule("周二几点上课"), true);
  assert.equal(asksSchedule("帮我查下天气"), false);
});

test("🗓 手机截图像不像课表：画面就说是，或者三个以上不同的星期几 + 节次 / 钟点", () => {
  assert.equal(looksLikeTimetable("", "一张大学课程表的截图"), true);
  assert.equal(looksLikeTimetable("周一 周二 周三 周四 周五\n第1节 天文\n第3节 数据库"), true);
  assert.equal(looksLikeTimetable("周一记得交作业 周二聚餐"), false);
});

test("🗓 录入：校验 → 进库 → 那句照实说记下了什么、缺什么、没认出什么；场次自动起名用上课表", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "timetable-"));
  try {
    _setTimetableDir(dir);
    const r = applyImport({
      entries: [{ course: "天文", weekday: "周二", start: "14:00", end: "15:30", place: "教三201" }, { course: "数据库", weekday: "周三", periodFrom: 1, periodTo: 2 }, { course: "", weekday: "周四" }],
      periods: [], events: [],
    }, "截图", NOW, { events: false });
    assert.equal(r.entries.length, 2);
    assert.equal(r.needTimes, 1);
    const s = importSummary(r);
    assert.match(s, /课表记下 2 节：周二 14:00–15:30 天文（教三201）；周三 第1-2节 数据库/);
    assert.match(s, /有 1 节只知道第几节/);
    assert.match(s, /没认出：没有课程名/);
    applyImport({ entries: [], periods: [{ period: 1, start: "8:00", end: "8:45" }, { period: 2, start: "8:55", end: "9:40" }], events: [] }, "截图", NOW, { events: false });
    assert.deepEqual(timetable().map((e) => `${e.course}${e.start ?? ""}`), ["天文14:00", "数据库08:00"]);
    assert.deepEqual(autoCourse({ kind: "上课", fromMs: Date.parse("2026-11-03T13:50:00+08:00") }, [], [], timetable()), { course: "天文", from: "课表" });
    assert.equal(importSummary({ entries: [], events: [], skipped: [], needTimes: 0, error: "连不上本机模型" }), "没读成：连不上本机模型");
  } finally { _setTimetableDir(null); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("🗓 模型照抄格式说明（「第几周」「地点」「课程名」）= 没给", () => {
  const e = normalizeEntry({ course: "天文", weekday: 2, start: "14:00", end: "15:30", place: "地点", weeks: "第几周" }, "截图", NOW).entry!;
  assert.equal(e.place, undefined);
  assert.equal(e.weeks, undefined);
  assert.equal(normalizeEntry({ course: "天文", weekday: 2, start: "14:00", end: "15:30", weeks: "1-16周" }, "截图", NOW).entry?.weeks, "1-16周");
  assert.match(normalizeEntry({ course: "课程名", weekday: 2, start: "14:00", end: "15:30" }, "截图", NOW).why, /没有课程名/);
});

test("🗓 他问哪天由代码算（今天是周三：明天 = 周四，不是周三）", () => {
  const es = ["周三|08:00|09:40|数据结构", "周四|10:00|11:40|大学英语", "周一|08:00|09:40|线性代数"].map((s) => {
    const [weekday, start, end, course] = s.split("|");
    return normalizeEntry({ weekday, start, end, course }, "截图", NOW).entry!;
  });
  assert.equal(dayAskedText("明天有课吗", es, NOW), "他问的「明天」= 10/29 周四（代码算的，照这个说，别自己推日期）：10:00–11:40 大学英语");
  assert.match(dayAskedText("今天有什么课", es, NOW), /= 10\/28 周三.*数据结构/);
  assert.match(dayAskedText("下周一呢", es, NOW), /「下周一」= 11\/2 周一.*线性代数/, "中文的下周一 = 下一个日历周的周一");
  assert.match(dayAskedText("下周四", es, NOW), /= 11\/5 周四/);
  assert.match(dayAskedText("这周四呢", es, NOW), /= 10\/29 周四/);
  assert.equal(dayAskedText("这周一呢", es, NOW), "", "已经过了的不答");
  assert.match(dayAskedText("周一有课吗", es, NOW), /= 11\/2 周一/);
  assert.match(dayAskedText("后天呢", es, NOW), /= 10\/30 周五.*那天课表上没有课/);
  assert.equal(dayAskedText("我的课表", es, NOW), "");
});

test("课表记任课老师（录音里常按老师叫这门课）", async () => {
  const { normalizeEntry } = await import("./logic");
  const got = normalizeEntry({ course: "读书方法", weekday: 2, start: "18:30", end: "20:10", teacher: " 林 老 师 " }, "手打", 1000).entry;
  assert.equal(got?.teacher, "林老师");
  assert.equal(normalizeEntry({ course: "读书方法", weekday: 2, start: "18:30", end: "20:10" }, "手打", 1000).entry?.teacher, undefined);
});

test("🗓 教学周、单双周、停课周、结课周纯代码解析与同格单双周共存", async () => {
  const {
    isEntryActiveOn, isEntryEndedAt, normalizeTermMonday, parseWeeksSpec,
    teachingWeekAt, termStartFromCurrentWeek, weeksDisjoint,
  } = await import("./logic");
  const { currentTermStart, setTermConfig, termConfig } = await import("./store");

  assert.equal(normalizeTermMonday("2026-09-02"), "2026-08-31", "周三自动归到该周周一");
  assert.equal(teachingWeekAt(Date.parse("2026-08-31T09:00:00+08:00"), "2026-08-31"), 1);
  assert.equal(teachingWeekAt(Date.parse("2026-12-21T09:00:00+08:00"), "2026-08-31"), 17);
  assert.equal(termStartFromCurrentWeek(17, Date.parse("2026-12-21T12:00:00+08:00")), "2026-08-31");

  const oddSpec = parseWeeksSpec("1-16周(单)");
  assert.equal(oddSpec.includedWeeks?.has(1), true);
  assert.equal(oddSpec.includedWeeks?.has(2), false);
  assert.equal(oddSpec.includedWeeks?.has(15), true);
  const exclSpec = parseWeeksSpec("1-16周，第10周没有");
  assert.equal(exclSpec.excludedWeeks.has(10), true);
  assert.equal(weeksDisjoint("1-16周(单)", "2-16周(双)"), true);
  assert.equal(weeksDisjoint("1-8周", "9-16周"), true);
  assert.equal(weeksDisjoint("1-16周", "2-16周"), false);

  const oddCourse = normalizeEntry({ course: "实验甲", weekday: 1, start: "08:00", end: "09:40", weeks: "1-16周(单)" }, "截图", NOW).entry!;
  const evenCourse = normalizeEntry({ course: "实验乙", weekday: 1, start: "08:00", end: "09:40", weeks: "2-16周(双)" }, "截图", NOW).entry!;
  const endedCourse = normalizeEntry({ course: "通识课", weekday: 1, start: "10:00", end: "11:40", weeks: "第15周考试（12月7日）" }, "截图", NOW).entry!;
  const merged = mergeEntries([oddCourse, endedCourse], [evenCourse]);
  assert.equal(merged.length, 3, "同时间格单周甲课与双周乙课应共存");

  const w1Mon = Date.parse("2026-08-31T08:30:00+08:00");
  const w2Mon = Date.parse("2026-09-07T08:30:00+08:00");
  const w17Mon = Date.parse("2026-12-21T08:30:00+08:00");
  assert.equal(entryAt(merged, w1Mon, 15, "2026-08-31")?.course, "实验甲");
  assert.equal(entryAt(merged, w2Mon, 15, "2026-08-31")?.course, "实验乙");
  assert.equal(entryAt(merged, w17Mon, 15, "2026-08-31"), null, "第 17 周超过 1-16 周，两门都已结课");

  assert.equal(isEntryActiveOn(endedCourse, Date.parse("2026-12-07T08:30:00+08:00")), true);
  assert.equal(isEntryActiveOn(endedCourse, Date.parse("2026-12-14T08:30:00+08:00")), false);
  assert.equal(isEntryEndedAt(endedCourse, Date.parse("2026-12-14T08:30:00+08:00")), true);

  const askedW2 = dayAskedText("今天有什么课", merged, w2Mon, "2026-08-31");
  assert.match(askedW2, /第2周（双周）/);
  assert.match(askedW2, /实验乙/);
  assert.doesNotMatch(askedW2, /实验甲/);
  assert.match(timetableText(merged, w17Mon, "2026-08-31"), /\[已结课\]/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tt-term-"));
  try {
    _setTimetableDir(dir);
    setTermConfig({ termStart: "2026-09-01", source: "manual" }, { now: NOW });
    assert.equal(currentTermStart(), "2026-08-31");
    setTermConfig({ termStart: "2026-09-07", source: "school_calendar" }, { now: NOW });
    assert.equal(termConfig()?.termStart, "2026-08-31", "自动校历不得覆盖手动设置的基准周");
  } finally { _setTimetableDir(null); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("🏫 校历自动识别：画像提取校名与本硕阶段、学期窗口校验拦截往年校历", async () => {
  const { currentTermSpec, extractSchoolFromFacts, parseSchoolCalendarReply } = await import("./schoolCalendar");
  const hint = extractSchoolFromFacts([
    { category: "学校", content: "就读于清河大学研究生" },
    { category: "喜好", content: "喜欢打篮球" },
  ]);
  assert.deepEqual(hint, { school: "清河大学", level: "研究生" });

  const hint2 = extractSchoolFromFacts([
    { category: "其他", content: "本科毕业于测试甲学院商科专业，2026年9月起在清河大学读研（目前研一）" },
  ]);
  assert.deepEqual(hint2, { school: "清河大学", level: "研究生" });

  const fallSpec = currentTermSpec(Date.parse("2026-12-21T12:00:00+08:00"));
  assert.equal(fallSpec.termLabel, "2026-2027学年第一学期");
  assert.equal(
    parseSchoolCalendarReply('{"termStart":"2026-09-01","evidence":"9月1日第一周正式上课"}', fallSpec)?.termStart,
    "2026-08-31",
  );
  assert.equal(
    parseSchoolCalendarReply('{"termStart":"2025-09-01","evidence":"去年校历"}', fallSpec),
    null,
    "往年校历日期超出本学期合理窗口必须拦截",
  );

  const { alignCalendarStartToMonday, extractCalendarImageUrls, mondaysInWindow } = await import("./schoolCalendar");
  assert.equal(alignCalendarStartToMonday("2026-08-31"), "2026-08-31", "周一保持不变");
  assert.equal(alignCalendarStartToMonday("2026-09-01"), "2026-08-31", "周二回退到本周一");
  assert.equal(alignCalendarStartToMonday("2026-08-28"), "2026-08-31", "周五报到顺延到下周一");
  assert.equal(alignCalendarStartToMonday("2026-09-06"), "2026-09-07", "周日报到顺延到下周一");
  assert.equal(alignCalendarStartToMonday("2026-09-20"), "2026-09-21", "周日补课顺延到下周一");
  assert.ok(mondaysInWindow("2026-08-15", "2026-10-15").includes("2026-08-31"));
  assert.ok(!mondaysInWindow("2026-08-15", "2026-10-15").includes("2026-09-01"));

  const sampleHtml = `
    <img src="/static/logo.png" alt="校徽logo" />
    <img src="/images/qrcode.jpg" alt="二维码" />
    <img src="/_upload/article/images/2026_xiaoli.png" alt="2026-2027学年校历" />
    <img data-src="https://mmbiz.qpic.cn/mmbiz_png/abc123/640?wx_fmt=png" alt="校历图" />
  `;
  const imgs = extractCalendarImageUrls(sampleHtml, "https://jwc.example.edu.cn/2026/0815/c100a1/page.htm");
  assert.equal(imgs.length, 2);
  assert.equal(imgs[0], "https://jwc.example.edu.cn/_upload/article/images/2026_xiaoli.png");
  assert.equal(imgs[1], "https://mmbiz.qpic.cn/mmbiz_png/abc123/640?wx_fmt=png");

  const { formatBrowserTimetablePayload, pickTimetableTab } = await import("./browserImport");
  const picked = pickTimetableTab([
    { id: "t1", title: "新闻首页", url: "https://example.com/news", wsUrl: "ws://127.0.0.1:9222/1" },
    { id: "t2", title: "学生个人课表查询 - 教务系统", url: "https://jwxt.example.edu.cn/kbcx", wsUrl: "ws://127.0.0.1:9222/2" },
  ]);
  assert.equal(picked?.id, "t2");
  const formatted = formatBrowserTimetablePayload({
    title: "学生个人课表",
    url: "https://jwxt.example.edu.cn/kbcx",
    tables: ["| 节次 | 周一 | 周二 |\n| --- | --- | --- |\n| 1-2节 | 高等数学(1-16周) | |"],
    text: "2026-2027学年第一学期",
  });
  assert.match(formatted, /网页课表结构化表格/);
  assert.match(formatted, /高等数学/);
});

test("📅 ICS 课表导入：支持 RRULE 单双周与 WakeUp 逐周拆分 VEVENT 自动归并周次", async () => {
  const { formatWeekNumbers, parseIcsTimetable } = await import("./icsImport");
  assert.equal(formatWeekNumbers([1, 3, 5, 7]), "1-7周(单)");
  assert.equal(formatWeekNumbers([1, 2, 3, 5, 6]), "1-3,5-6周");

  const sampleIcs = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "DTSTART;TZID=Asia/Shanghai:20260901T080000",
    "DTEND;TZID=Asia/Shanghai:20260901T094000",
    "RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=8",
    "SUMMARY:数据科学导论",
    "LOCATION:教一201",
    "DESCRIPTION:任课老师：张老师",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "DTSTART;TZID=Asia/Shanghai:20260902T140000",
    "DTEND;TZID=Asia/Shanghai:20260902T154000",
    "SUMMARY:概率统计",
    "LOCATION:教二105",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "DTSTART;TZID=Asia/Shanghai:20260916T140000",
    "DTEND;TZID=Asia/Shanghai:20260916T154000",
    "SUMMARY:概率统计",
    "LOCATION:教二105",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  const parsed = parseIcsTimetable(sampleIcs, NOW);
  assert.equal(parsed.inferredTermStart, "2026-08-31");
  assert.equal(parsed.entries.length, 2);
  const ds = parsed.entries.find((x) => x.course === "数据科学导论")!;
  assert.equal(ds.weeks, "1-15周(单)");
  assert.equal(ds.teacher, "张老师");
  const prob = parsed.entries.find((x) => x.course === "概率统计")!;
  assert.equal(prob.weeks, "1-3周(单)");
});
