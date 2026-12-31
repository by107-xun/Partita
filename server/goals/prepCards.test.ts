import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  _resetPrepBubbleSentForTest,
  _setPrepBubbleFileForTest,
  buildActionablePrepCards,
  extractVenueHint,
  formatPrepReminderSuffix,
  markPrepBubbleSent,
  pickActionablePrepTrigger,
} from "./prepCards";
import { buildPrepCardRichBubble } from "../devices/richBubble";
import type { TodoRow } from "../todos";
import type { TimetableEntry } from "../schedule/logic";

test("🎒 行动准备卡：融合实时天气+地点+出发建议+本机文件检查+群补充线索，隐私模式自动脱敏", () => {
  const now = Date.parse("2026-12-16T07:30:00+08:00");
  const examTodo: TodoRow = {
    id: 201,
    what: "B304 英语期末考试",
    dueAt: new Date(now + 90 * 60_000).toISOString(),
    createdAt: new Date(now - 24 * 3_600_000).toISOString(),
    origin: "told",
    originNote: "研究生院公告附件命中课表：学术英语 B304",
    confidence: null,
    discharge: "at_time",
    state: "open",
    askedAt: "",
    leadMin: 30,
    remindedAt: "",
    closedAt: "",
    closedWhy: "",
  };
  const pptTodo: TodoRow = {
    ...examTodo,
    id: 202,
    what: "下午实验楼报告厅小组汇报PPT",
    dueAt: new Date(now + 6 * 3_600_000).toISOString(),
    originNote: "",
  };

  assert.equal(extractVenueHint(examTodo.what, examTodo.originNote), "B304");
  assert.equal(extractVenueHint(pptTodo.what, ""), "实验楼报告厅");
  assert.equal(extractVenueHint("晚上在 502 与同学见面", ""), "502");

  const cards = buildActionablePrepCards({
    now,
    todos: [examTodo, pptTodo],
    timetableEntries: [],
    weather: { tempC: 12, lowC: 8, highC: 15, code: "rain", label: "小雨", updatedAt: now },
    privacy: false,
    readyFilesLookup: (topic) => topic.includes("PPT")
      ? [{ name: "小组汇报终稿.pptx", path: "D:\\work\\小组汇报终稿.pptx", mtime: now - 3600_000 }]
      : [],
    recentObsLookup: () => [
      { fromMs: now - 2 * 3_600_000, sourceLabel: "班群", statement: "英语期末考试记得提前15分钟到B304带好校园卡" },
    ],
  });

  assert.equal(cards.length, 2);
  assert.equal(cards[0].todoId, 201);
  assert.equal(cards[0].urgency, "imminent");
  assert.equal(cards[0].venue, "B304");
  assert.match(cards[0].weatherAdvice, /带伞/);
  assert.ok(cards[0].checklist.some((c) => c.kind === "essential" && /证件/.test(c.text)));
  assert.ok(cards[0].checklist.some((c) => c.kind === "clue" && /班群/.test(c.text)));

  assert.equal(cards[1].todoId, 202);
  assert.ok(cards[1].checklist.some((c) => c.kind === "file" && c.status === "ok" && /小组汇报终稿\.pptx/.test(c.text)));

  const suffix = formatPrepReminderSuffix(examTodo, {
    now,
    weather: { tempC: 12, code: "rain", label: "小雨", updatedAt: now },
    privacy: false,
    readyFilesLookup: () => [],
    recentObsLookup: () => [],
  });
  assert.match(suffix, /有雨带伞/);
  assert.match(suffix, /带好证件文具/);

  const privCards = buildActionablePrepCards({
    now,
    todos: [examTodo],
    timetableEntries: [],
    weather: { tempC: 5, code: "cloudy", label: "多云", updatedAt: now },
    privacy: true,
  });
  assert.equal(privCards[0].recentClues.length, 0);
  assert.equal(privCards[0].readyFiles.length, 0);
  assert.match(privCards[0].weatherAdvice, /保暖外套/);
});

test("🎒 行动准备卡联动单双周/结课周课表：生效课程自动生成课前卡，已结课或单双周不符不误出卡", () => {
  const now = Date.parse("2026-12-21T08:00:00+08:00");
  const entries: TimetableEntry[] = [
    {
      id: "1-10:00-单周实验课",
      course: "单周实验课",
      weekday: 1,
      start: "10:00",
      end: "11:40",
      place: "实验楼A302",
      teacher: "王老师",
      weeks: "1-18周(单)",
      source: "截图",
      createdAt: Date.parse("2026-09-01T08:00:00+08:00"),
    },
    {
      id: "1-14:00-双周讨论课",
      course: "双周讨论课",
      weekday: 1,
      start: "14:00",
      end: "15:40",
      place: "教B201",
      weeks: "2-18周(双)",
      source: "截图",
      createdAt: Date.parse("2026-09-01T08:00:00+08:00"),
    },
    {
      id: "1-16:00-已结课专业课",
      course: "已结课专业课",
      weekday: 1,
      start: "16:00",
      end: "17:40",
      place: "教C101",
      weeks: "第15周结课",
      source: "截图",
      createdAt: Date.parse("2026-09-01T08:00:00+08:00"),
    },
  ];
  const cards = buildActionablePrepCards({
    now,
    todos: [],
    timetableEntries: entries,
    termStart: "2026-08-31",
    weather: { tempC: 6, lowC: 2, highC: 9, code: "cloudy", label: "多云", updatedAt: now },
    privacy: false,
    readyFilesLookup: () => [],
    recentObsLookup: () => [],
  });
  assert.equal(cards.length, 1);
  assert.equal(cards[0].kind, "class");
  assert.equal(cards[0].venue, "实验楼A302");
  assert.match(cards[0].what, /单周实验课/);
  assert.ok(cards[0].checklist.some((c) => c.kind === "course" && /第 17 周/.test(c.text)));
  assert.match(cards[0].weatherAdvice, /保暖外套/);
});

test("🎒 事件前 2 小时跨源预检：无异常绝对静默；缺稿/群变动/天气预警/分工才触发富气泡且去重不刷屏", () => {
  _resetPrepBubbleSentForTest();
  const now = Date.parse("2026-12-26T12:00:00+08:00");
  const cleanTodo: TodoRow = {
    id: 301,
    what: "线上项目例会",
    dueAt: new Date(now + 90 * 60_000).toISOString(),
    createdAt: new Date(now - 24 * 3_600_000).toISOString(),
    origin: "told",
    originNote: "",
    confidence: null,
    discharge: "at_time",
    state: "open",
    askedAt: "",
    leadMin: 15,
    remindedAt: "",
    closedAt: "",
    closedWhy: "",
  };
  const quiet = pickActionablePrepTrigger(now, {
    todos: [cleanTodo],
    timetableEntries: [],
    weather: { tempC: 20, lowC: 16, highC: 23, code: "clear", label: "晴朗", updatedAt: now },
    privacy: false,
    readyFilesLookup: () => [],
    recentObsLookup: () => [],
  });
  assert.equal(quiet, null, "没有任何异常或变动时绝不应打扰");

  const reportTodo: TodoRow = {
    ...cleanTodo,
    id: 302,
    what: "系统工程导论汇报第三部分PPT",
    dueAt: new Date(now + 100 * 60_000).toISOString(),
    originNote: "微信·课程小组群",
  };
  const hit = pickActionablePrepTrigger(now, {
    todos: [reportTodo],
    timetableEntries: [],
    weather: { tempC: 12, lowC: 8, highC: 15, code: "rain", label: "小雨", updatedAt: now },
    privacy: false,
    readyFilesLookup: () => [],
    recentObsLookup: () => [
      { fromMs: now - 3600_000, sourceLabel: "课程小组群", statement: "系统工程导论汇报改到A204，请提前10分钟拷PPT" },
    ],
  });
  assert.ok(hit);
  assert.ok(hit!.reasons.includes("missing_file"));
  assert.ok(hit!.reasons.includes("new_clue"));
  assert.ok(hit!.reasons.includes("weather_warn"));
  assert.match(hit!.card.divisionHint || "", /Part3|第3部分|PPT制作/);

  const bubble = buildPrepCardRichBubble(hit!.card, hit!.summaryLine, {
    tempC: 12, lowC: 8, highC: 15, code: "rain", label: "小雨", updatedAt: now,
  });
  assert.equal(bubble.id, "prep:todo:302");
  assert.ok(bubble.weather);
  assert.equal(bubble.todos?.[0]?.id, 302);

  markPrepBubbleSent(hit!.card.cardKey, now);
  const dup = pickActionablePrepTrigger(now + 10 * 60_000, {
    todos: [reportTodo],
    timetableEntries: [],
    weather: { tempC: 12, code: "rain", label: "小雨", updatedAt: now },
    privacy: false,
    readyFilesLookup: () => [],
    recentObsLookup: () => [],
  });
  assert.equal(dup, null);

  // 回归：标题写「PPT讲稿已发群」且原委写明「汇报人：赵同学」时，临场准备卡绝不误说「你负责 汇报主讲」
  const nonSpeakerTodo: TodoRow = {
    ...cleanTodo,
    id: 303,
    what: "行业法规21组汇报：核心制度PPT讲稿已发群，到场纸质手签",
    dueAt: new Date(now + 100 * 60_000).toISOString(),
    originNote: "微信原话（微信群「行业法规小组」，2026/12/29 12:43）：已发成品PPT与19页讲稿（汇报人：赵同学，12月30日09:55上课）",
  };
  const nonSpeakerCards = buildActionablePrepCards({
    now,
    todos: [nonSpeakerTodo],
    timetableEntries: [],
    weather: { tempC: 3, lowC: 2, highC: 10, code: "cloudy", label: "阴", updatedAt: now },
    privacy: false,
    readyFilesLookup: () => [],
    recentObsLookup: () => [],
    ownerAliases: ["林小橙"],
  });
  assert.equal(nonSpeakerCards.length, 1);
  assert.equal(nonSpeakerCards[0].divisionHint, undefined, "非主人主讲时不应设置 divisionHint");
  assert.ok(
    nonSpeakerCards[0].checklist.some((c) => c.kind === "division" && c.text.includes("本组汇报主讲：赵同学")),
    "清单应清晰标明他人为主讲而非主人",
  );
  assert.ok(
    !nonSpeakerCards[0].checklist.some((c) => c.text.includes("你负责")),
    "绝不能出现「你负责」误报",
  );
});

test("🎒 事件前 2 小时预检去重持久化：大脑重启后不再重复推送同一课程的临场准备提醒", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-prep-sent-"));
  const file = path.join(dir, "prep-bubble-sent.json");
  const now = Date.parse("2026-12-28T08:54:00+08:00");
  const entries: TimetableEntry[] = [
    {
      id: "1-09:55-示例实训课",
      course: "示例实训课",
      weekday: 1,
      start: "09:55",
      end: "11:35",
      place: "实验楼B201",
      teacher: "李老师",
      weeks: "1-18周",
      source: "截图",
      createdAt: Date.parse("2026-09-01T08:00:00+08:00"),
    },
  ];
  const deps = {
    todos: [],
    timetableEntries: entries,
    termStart: "2026-08-31",
    weather: { tempC: -1, lowC: -2, highC: 12, code: "clear" as const, label: "晴", updatedAt: now },
    privacy: false,
    readyFilesLookup: () => [],
    recentObsLookup: () => [],
  };

  try {
    _setPrepBubbleFileForTest(file);
    const first = pickActionablePrepTrigger(now, deps);
    assert.ok(first, "首次进入 2 小时窗口应触发一次临场准备");
    markPrepBubbleSent(first!.card.cardKey, now);
    assert.ok(fs.existsSync(file), "已推去重表应落盘持久化");

    _setPrepBubbleFileForTest(file);
    const afterRestart = pickActionablePrepTrigger(now + 90_000, deps);
    assert.equal(afterRestart, null, "大脑重启后同一课程 18 小时内不得再次重复触发");
  } finally {
    _setPrepBubbleFileForTest(null);
    _resetPrepBubbleSentForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🎒 课前准备卡跨周回看课程群携带要求（7天前携带电脑通知），并拦截无关短信凭泛词「管理」误匹配", () => {
  const now = Date.parse("2026-12-29T11:15:00+08:00");
  const lastWeek = Date.parse("2026-12-22T15:35:00+08:00");
  const entries: TimetableEntry[] = [
    {
      id: "2-13:30-企业经营管理实务1班",
      course: "企业经营管理实务1班",
      weekday: 2,
      start: "13:30",
      end: "15:10",
      place: "教学楼B楼B213",
      teacher: "周老师",
      weeks: "1-20周",
      source: "截图",
      createdAt: Date.parse("2026-09-01T08:00:00+08:00"),
    },
  ];
  const cards = buildActionablePrepCards({
    now,
    todos: [],
    timetableEntries: entries,
    termStart: "2026-08-31",
    weather: { tempC: 15, lowC: 10, highC: 18, code: "clear", label: "晴", updatedAt: now },
    privacy: false,
    readyFilesLookup: () => [],
    courseObsLookup: () => [
      {
        fromMs: now - 2 * 3_600_000,
        sourceLabel: "信息",
        statement: "信息的通知：某市政务：【某市政务】各位同学：因银行限额，2026级奖学金将于12月29日发放，请登录管理系统核对卡号",
      },
      {
        fromMs: lastWeek,
        sourceLabel: "企业经营管理实务",
        statement: "赵助教：@所有人 各位同学，下次课完成第三次随堂作业，请大家携带电脑，按时上课，不排除线下提交手写作业的可能",
      },
    ],
  });

  assert.equal(cards.length, 1);
  assert.equal(cards[0].kind, "class");
  assert.equal(cards[0].recentClues.length, 1, "只应命中课程群的携带电脑通知，绝不混入奖学金短信");
  assert.equal(cards[0].recentClues[0].source, "企业经营管理实务");
  assert.match(cards[0].recentClues[0].text, /携带电脑/);
  assert.ok(cards[0].checklist.some((c) => c.kind === "clue" && c.status === "warn" && /携带电脑/.test(c.text)));
});

test("🛡️ 准备卡拦截跨事件噪声线索（反恐短信/ChatGPT/Chrome/模糊王者图/串科文件）、宅家活动不提示出门添衣、法定节假日不排课", () => {
  const now = Date.parse("2026-12-30T12:00:00+08:00");
  const coldWeather = { tempC: 2, lowC: -2, highC: 7, code: "clear" as const, label: "晴", updatedAt: now };

  const cards = buildActionablePrepCards({
    now,
    todos: [
      {
        id: 202,
        what: "12 月 30 日 13:00 与林同学、周同学玩瓦瓦",
        dueAt: "2026-12-30T13:00:00+08:00",
        createdAt: "2026-12-30T11:00:00+08:00",
        origin: "extracted",
        originNote: "微信群「宿舍开黑群」",
        confidence: 0.9,
        discharge: "at_time",
        state: "open",
        askedAt: "",
        leadMin: 15,
        remindedAt: "",
        closedAt: "",
        closedWhy: "",
      },
      {
        id: 206,
        what: "应用统计分析1班当堂测试结课（带电脑，教学楼D楼D501）",
        dueAt: "2026-12-30T13:30:00+08:00",
        createdAt: "2026-12-23T15:30:00+08:00",
        origin: "extracted",
        originNote: "微信群「应用统计分析」",
        confidence: 0.9,
        discharge: "at_time",
        state: "open",
        askedAt: "",
        leadMin: 30,
        remindedAt: "",
        closedAt: "",
        closedWhy: "",
      },
    ],
    timetableEntries: [
      {
        id: "3-13:30-人工智能",
        course: "人工智能1班",
        weekday: 3,
        start: "14:00",
        end: "15:40",
        place: "教B-202",
        teacher: "张老师",
        weeks: "1-20周",
        source: "截图",
        createdAt: Date.parse("2026-09-01T08:00:00+08:00"),
      },
    ],
    termStart: "2026-08-31",
    weather: coldWeather,
    privacy: false,
    readyFilesLookup: () => [],
    recentObsLookup: () => [
      { fromMs: now - 30 * 60_000, sourceLabel: "信息", statement: "中国移动：【某省反恐怖工作领导小组】谨防人工智能电信诈骗", channel: "notify" },
      { fromMs: now - 25 * 60_000, sourceLabel: "ChatGPT", statement: "ChatGPT 正在讨论人工智能 Live2D 立绘绘制笔记", channel: "screen" },
      { fromMs: now - 20 * 60_000, sourceLabel: "Chrome", statement: "Soul-Link 管理台 人工智能调试日志", channel: "screen" },
      { fromMs: now - 15 * 60_000, sourceLabel: "虎牙王者开黑群", statement: "[图片·只有缩略图，里面具体写了啥看不清] 人工智能王者战绩", channel: "chat" },
      { fromMs: now - 10 * 60_000, sourceLabel: "赵同学", statement: "发来文件：环境工程文献综述汇报分析.pptx", channel: "chat" },
    ],
    holidayLookup: () => null,
  });

  const gaming = cards.find((c) => c.todoId === 202);
  assert.ok(gaming);
  assert.equal(gaming!.weatherAdvice, "", "在家打瓦瓦不应提示室外偏冷出门加外套");
  assert.equal(gaming!.checklist.some((c) => c.kind === "weather"), false);

  const exam = cards.find((c) => c.todoId === 206);
  assert.ok(exam);
  assert.equal(exam!.recentClues.length, 0, "不同学科的 HTA 文献汇报不得串入数量分析考试准备卡");

  const aiClass = cards.find((c) => c.kind === "class");
  assert.ok(aiClass);
  assert.equal(aiClass!.recentClues.length, 0, "反恐短信、ChatGPT/Chrome 屏幕噪声与游戏群模糊图均不得混入课前准备卡");

  const holidayCards = buildActionablePrepCards({
    now: Date.parse("2027-01-01T08:00:00+08:00"),
    todos: [],
    timetableEntries: [
      {
        id: "5-09:55-测试课",
        course: "测试课程1班",
        weekday: 5,
        start: "09:55",
        end: "11:35",
        place: "A101",
        teacher: "王老师",
        weeks: "1-20周",
        source: "截图",
        createdAt: Date.parse("2026-09-01T08:00:00+08:00"),
      },
    ],
    termStart: "2026-08-31",
    weather: coldWeather,
    privacy: false,
    readyFilesLookup: () => [],
    recentObsLookup: () => [],
    holidayLookup: (dayKey) => (dayKey === "2027-01-01" ? { kind: "休", name: "元旦" } : null),
  });
  assert.equal(holidayCards.length, 0, "法定节假日放假当天不生成课前准备卡");
});
