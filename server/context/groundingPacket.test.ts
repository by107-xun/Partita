import assert from "node:assert/strict";
import test from "node:test";
import {
  buildGroundingPacket,
  classifyScheduleKind,
  extractTopicTerms,
  formatGroundingForPrompt,
  hasExplicitClockTime,
  normalizeSpacedAcronyms,
  pickNearbySignals,
  resolveScheduleAnchorTime,
  resolveScheduleEventMatch,
  resolveTimetableClassSlot,
  type NearbySignalCandidate,
} from "./groundingPacket";
import { isCollectionSubmission, shouldRunFollowupReferee } from "../goals/followupReferee";
import { parseFollowups, type FollowItem } from "../goals/chatFollowup";
import { _setTimetableDir, addEntries, clearTimetable } from "../schedule/store";
import type { TimetableEntry } from "../schedule/logic";
import { _setCalendarAgendaFile, updateCalendarAgenda } from "../phone/calendarAgenda";
import { appDayKey, appHm } from "../timezone";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const WED_1046 = Date.parse("2026-12-09T02:46:00Z");

const SAMPLE_TIMETABLE = [
  { id: "2-18:30-公共政策1班", course: "公共政策1班", weekday: 2, start: "18:30", end: "20:10", place: "A504", source: "截图" as const, createdAt: WED_1046 },
  { id: "3-09:55-工程伦理实务1班", course: "工程伦理实务1班", weekday: 3, start: "09:55", end: "11:35", place: "D103", source: "截图" as const, createdAt: WED_1046 },
  { id: "3-13:30-数量分析1班", course: "数量分析1班", weekday: 3, start: "13:30", end: "15:10", place: "D108", source: "截图" as const, createdAt: WED_1046 },
];

test("🧭 跨会话热线索：校园场景自动关联 2 分钟前同伴消息与同源拉群专名，绝不泄露 localOnly", () => {
  const candidates: NearbySignalCandidate[] = [
    { sourceLabel: "阿周", text: "阿周：下周开始汇报", atMs: WED_1046, channel: "chat" },
    { sourceLabel: "小林", text: '我（主人自己）分享了：邀请你加入群聊"工程伦理"', atMs: WED_1046 - 5 * 60_000, channel: "chat" },
    { sourceLabel: "小林", text: "小林：第一次汇报是在下一周，汇报有纸质签到", atMs: WED_1046 - 2 * 60_000, channel: "chat" },
    { sourceLabel: "阿明", text: "阿明：中午去二食堂吃面吗", atMs: WED_1046 - 3 * 60_000, channel: "chat" },
    { sourceLabel: "内部群", text: "内部群：下周汇报机密财务数字", atMs: WED_1046 - 1 * 60_000, channel: "chat", localOnly: true },
  ];

  const picked = pickNearbySignals("阿周：下周开始汇报，要来手签", "微信·阿周", candidates, WED_1046, {
    scheduleTitles: SAMPLE_TIMETABLE.map((t) => t.course),
  });

  assert.equal(picked.some((p) => p.source === "小林" && p.text.includes("汇报有纸质签到")), true);
  assert.equal(picked.some((p) => p.source === "小林" && p.text.includes("工程伦理")), true);
  assert.equal(picked.some((p) => p.source === "内部群"), false, "localOnly 绝不能进入热线索");
  assert.equal(picked.some((p) => p.source === "阿周"), false, "同会话消息不重复入选");
  assert.equal(picked.some((p) => p.source === "阿明"), false, "无关闲聊不入选");
});

test("🧭 通用日程锚点时间落地：覆盖校园/工作/旅游，且严防「上 A 课聊 B 课」误套当前课表", () => {
  const nextTueReviewStart = Date.parse("2026-12-15T06:00:00Z");
  const travelFlightStart = Date.parse("2026-12-18T07:20:00Z");
  const calendar = [
    { id: "cal-work-1", title: "Q4产品评审会", start: nextTueReviewStart, end: nextTueReviewStart + 3600_000, allDay: false, phoneId: "p1" },
    { id: "cal-trip-1", title: "虹桥→成都航班CA1234", start: travelFlightStart, end: travelFlightStart + 3 * 3600_000, allDay: false, phoneId: "p1" },
  ];

  const campusNext = resolveScheduleAnchorTime(
    "工程伦理实务：下周开始汇报，需来手签",
    "下周开始汇报，要来手签",
    WED_1046,
    { timetable: SAMPLE_TIMETABLE, calendar },
  );
  assert.ok(campusNext);
  assert.equal(appDayKey(Date.parse(campusNext.dueAt)), "2026-12-16");
  assert.equal(appHm(Date.parse(campusNext.dueAt)), "09:55");

  const campusDate = resolveScheduleAnchorTime(
    "公共政策小组：12.29汇报",
    "汇报日期应该是12.29",
    WED_1046,
    { timetable: SAMPLE_TIMETABLE, calendar },
  );
  assert.ok(campusDate);
  assert.equal(appDayKey(Date.parse(campusDate.dueAt)), "2026-12-29");
  assert.equal(appHm(Date.parse(campusDate.dueAt)), "18:30");

  const conflictOtherCourse = resolveScheduleAnchorTime(
    "公共政策：下周开始汇报",
    "公共政策下周开始汇报",
    WED_1046,
    { timetable: SAMPLE_TIMETABLE, calendar },
  );
  assert.ok(conflictOtherCourse);
  assert.equal(appDayKey(Date.parse(conflictOtherCourse.dueAt)), "2026-12-15");
  assert.equal(appHm(Date.parse(conflictOtherCourse.dueAt)), "18:30");

  const vagueNoCourse = resolveScheduleAnchorTime(
    "阿周：下周开始汇报",
    "下周开始汇报",
    WED_1046,
    { timetable: SAMPLE_TIMETABLE, calendar },
  );
  assert.equal(vagueNoCourse, null);

  const workMeeting = resolveScheduleAnchorTime(
    "下周Q4产品评审会同步新版报价",
    "下周例会再过一遍Q4产品评审会",
    WED_1046,
    { timetable: [], calendar },
  );
  assert.ok(workMeeting);
  assert.equal(Date.parse(workMeeting.dueAt), nextTueReviewStart);

  const travelFlight = resolveScheduleAnchorTime(
    "12.18成都航班提前去机场",
    "12.18去成都航班别迟到",
    WED_1046,
    { timetable: [], calendar },
  );
  assert.ok(travelFlight);
  assert.equal(Date.parse(travelFlight.dueAt), travelFlightStart);
});

test("🧭 情境锚点包格式与隐私硬闸：privacyOn=true 时彻底静默，正常模式输出四级防误判原则", () => {
  const pktNormal = buildGroundingPacket({
    from: "微信·阿周",
    text: "阿周：下周开始汇报，要来手签",
    atMs: WED_1046,
    now: WED_1046,
    privacyEnabled: false,
    deps: {
      timetable: SAMPLE_TIMETABLE,
      calendar: [],
      timedTodos: [],
      nearbyCandidates: [
        { sourceLabel: "小林", text: "小林：第一次汇报是在下一周，汇报有签到", atMs: WED_1046 - 2 * 60_000 },
      ],
      present: {
        location: "宿舍区",
        pcApp: "wps.exe",
        pcTitle: "第18组公共政策汇报.pptx",
        phoneApp: "微信",
        cameraSummary: "",
      },
      daySummary: "上午在宿舍整理小组PPT",
    },
  });
  const todoBlock = formatGroundingForPrompt(pktNormal, "todo");
  assert.ok(todoBlock.includes("工程伦理实务1班"));
  assert.ok(todoBlock.includes("汇报有签到"));
  assert.ok(todoBlock.includes("第18组公共政策汇报.pptx"));
  assert.ok(todoBlock.includes("当前对话显式提到的课程/项目/行程最高优先"));

  const replyBlock = formatGroundingForPrompt(pktNormal, "reply");
  assert.ok(replyBlock.includes("优先采信热线索与当下现实"));

  const pktPriv = buildGroundingPacket({
    from: "微信·阿周",
    text: "阿周：下周开始汇报",
    atMs: WED_1046,
    now: WED_1046,
    privacyEnabled: true,
    deps: {
      timetable: SAMPLE_TIMETABLE,
      calendar: [],
      timedTodos: [],
      nearbyCandidates: [
        { sourceLabel: "小林", text: "小林：汇报有签到", atMs: WED_1046 - 2 * 60_000 },
      ],
      present: { location: "宿舍区", pcApp: "wps.exe", pcTitle: "私密文档.docx", phoneApp: "微信", cameraSummary: "桌上有文件" },
      daySummary: "隐私摘要",
    },
  });
  assert.equal(formatGroundingForPrompt(pktPriv, "todo"), "");
  assert.equal(pktPriv.nearbySignals.length, 0);
  assert.equal(pktPriv.present.pcTitle, "");
});

test("⚖️ 消账预筛：收集类待办放行 >=4 位编号（手机号后四位/学号/单号）、邮箱与姓名信息，纯闲聊仍跳过", () => {
  const collectPhoneTail: FollowItem[] = [{
    ref: 1, kind: "todo", id: 201,
    what: "收集大家姓名和手机号后四位订门票",
    quote: "大家发一下姓名和手机号后四位，我统一预约",
    hasDue: false,
  }];
  assert.equal(isCollectionSubmission(collectPhoneTail, ["阿林：4821"]), true);
  assert.equal(shouldRunFollowupReferee(collectPhoneTail, ["阿林：4821"]), true);
  assert.equal(shouldRunFollowupReferee(collectPhoneTail, ["小陈：2026041304"]), true);
  assert.equal(shouldRunFollowupReferee(collectPhoneTail, ["小王：wang@example.com"]), true);
  assert.equal(shouldRunFollowupReferee(collectPhoneTail, ["小李：李明 负责第三章"]), true);
  assert.equal(isCollectionSubmission(collectPhoneTail, ["阿林：这顿饭花了120"]), false);
  assert.equal(shouldRunFollowupReferee(collectPhoneTail, ["阿林：哈哈哈太搞笑了"]), false);

  const normalTimed: FollowItem[] = [{
    ref: 1, kind: "todo", id: 202,
    what: "周五交实验报告",
    quote: "周五前交实验报告",
    hasDue: true,
    dueAt: "2026-12-11T10:00:00.000Z",
  }];
  assert.equal(shouldRunFollowupReferee(normalTimed, ["阿林：8848"]), false);
});

test("🔁 事后补全 detail：把模糊待办补上具体课程/行程名后，自动按统一日程锚点补齐精确 dueAt", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-grounding-"));
  const calFile = path.join(tmpDir, "phone-calendar.json");
  _setTimetableDir(tmpDir);
  _setCalendarAgendaFile(calFile);
  try {
    clearTimetable();
    addEntries(SAMPLE_TIMETABLE);
    updateCalendarAgenda("p1", [], WED_1046);

    const items: FollowItem[] = [{
      ref: 1, kind: "todo", id: 125,
      what: "阿周：下周开始汇报，需来手签",
      quote: "下周开始汇报",
      hasDue: false,
      crossChat: true,
    }];
    const points = ["阿周：一会工程伦理实务会拉组长进小黑屋"];
    const raw = JSON.stringify({
      followups: [{
        ref: 1,
        state: "detail",
        what: "工程伦理实务：下周开始汇报，需来手签",
        when: "",
        quote: "阿周：一会工程伦理实务会拉组长进小黑屋",
        why: "同位同学在工程伦理群明确指出该汇报课程名称",
      }],
    });
    const parsed = parseFollowups(raw, points, items, WED_1046 + 15 * 60_000, WED_1046 + 15 * 60_000, "微信群「工程伦理小组」");
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].state, "detail");
    assert.equal(parsed[0].what, "工程伦理实务：下周开始汇报，需来手签");
    assert.ok(parsed[0].dueAt, "补全课名后应自动按周三课表补齐下周三 09:55 dueAt");
    assert.equal(appDayKey(Date.parse(parsed[0].dueAt)), "2026-12-16");
    assert.equal(appHm(Date.parse(parsed[0].dueAt)), "09:55");
  } finally {
    _setTimetableDir(null);
    _setCalendarAgendaFile(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("🔎 近 48 小时跨会话数字/地点印证召回 + 周期日程保留地点（防金额错读成房号，2026-12-11）", () => {
  const fri1005 = Date.parse("2026-12-11T10:05:00+08:00");
  const pkt = buildGroundingPacket({
    from: "微信·阿林",
    text: "我下午去东楼320去了\n下午估计要抓人搬箱子",
    atMs: fri1005,
    now: fri1005,
    privacyEnabled: false,
    deps: {
      timetable: [
        { id: "5-1330", course: "值班助理", weekday: 5, start: "13:30", end: "17:00", place: "东楼108", source: "截图", createdAt: fri1005 },
      ],
      calendar: [],
      timedTodos: [],
      nearbyCandidates: [
        { sourceLabel: "手机", text: "照片：一只深棕色大箱子放在地下车库电梯旁", atMs: fri1005 - 25 * 60_000, channel: "phone" },
        { sourceLabel: "小周", text: "我估计明天上午去工位，下午去东楼赚320", atMs: fri1005 - 17 * 3_600_000, channel: "chat" },
        { sourceLabel: "银行通知", text: "账户存入320元，附言：勤工补贴", atMs: fri1005 - 18 * 3_600_000, channel: "notify" },
      ],
      present: { location: "", pcApp: "", pcTitle: "", phoneApp: "", cameraSummary: "" },
      daySummary: "",
    },
  });

  assert.ok(pkt.nearbySignals.some((s) => s.text.includes("深棕色大箱子")), "±45 分钟内同主题照片热线索应命中");
  assert.ok((pkt.recentAnchorSignals ?? []).some((s) => s.text.includes("赚320")), "近 48h 含 3 位金额数字的跨会话记录应召回");
  assert.ok((pkt.recentAnchorSignals ?? []).some((s) => s.text.includes("存入320元")), "近 48h 含同一数字的通知记录应召回");
  const rendered = formatGroundingForPrompt(pkt, "todo");
  assert.match(rendered, /值班助理@东楼108/, "周期日程必须保留地点字段供消歧");
  assert.match(rendered, /近 48 小时跨会话印证线索/, "todo 提示词必须包含 48h 印证块");
});

test("🎙 随身听拆字母缩写（p p t → ppt）归一并命中近 48h 工作台交付物消歧（2026-12-11）", () => {
  assert.equal(normalizeSpacedAcronyms("周六白天我把 p p t 和讲稿发出去"), "周六白天我把 ppt 和讲稿发出去");
  const terms = extractTopicTerms("周六白天我把 p p t 和讲老发开");
  assert.ok(terms.includes("ppt"), "拆开的 p p t 必须归一成 ppt 才能命中跨渠道 PPT 交付物");

  const sat0100 = Date.parse("2026-12-12T01:00:00+08:00");
  const pkt = buildGroundingPacket({
    from: "手机随身听",
    text: "今天白天吧周六白天我把 p p t 和讲老发开",
    atMs: sat0100,
    now: sat0100,
    privacyEnabled: false,
    deps: {
      timetable: [],
      calendar: [],
      timedTodos: [
        { what: "政策分析课程汇报（下周三首次汇报）", dueAt: "2026-12-16T01:55:00.000Z" },
      ],
      nearbyCandidates: [
        { sourceLabel: "任务工作台", text: "近期交付/推进：政策分析课程汇报，产出了 PPT 和讲稿", atMs: sat0100 - 4 * 3_600_000, channel: "work" },
      ],
      present: { location: "", pcApp: "", pcTitle: "", phoneApp: "", cameraSummary: "" },
      daySummary: "",
    },
  });
  assert.ok(
    (pkt.recentAnchorSignals ?? []).some((s) => s.text.includes("政策分析课程汇报")),
    "随身听里的 p p t 必须召回近 48h 任务工作台同名 PPT 交付物",
  );
});

test("🏫 相对课节/时段联动课表：12:56 说「去上第一节的课 / 下午第一节课」自动补全具体课名、教室、老师与准确开课钟点（2026-12-16）", () => {
  const wed1256 = Date.parse("2026-12-16T12:56:00+08:00");
  const tt: TimetableEntry[] = [
    { id: "w1", course: "专业法规实务1班", weekday: 3, start: "09:55", end: "11:35", periods: [3, 4], place: "D103", teacher: "陈老师", source: "截图", createdAt: 1 },
    { id: "w2", course: "数量分析方法1班", weekday: 3, start: "13:30", end: "15:10", periods: [5, 6], place: "D108", teacher: "李老师", source: "截图", createdAt: 1 },
    { id: "w3", course: "学生助理值班", weekday: 3, start: "15:25", end: "17:05", periods: [7, 8], place: "教学楼130", teacher: "周老师", source: "截图", createdAt: 1 },
    { id: "t1", course: "应用统计学", weekday: 4, start: "08:00", end: "09:40", periods: [1, 2], place: "A201", teacher: "王老师", source: "截图", createdAt: 1 },
  ];

  const hit1 = resolveTimetableClassSlot("去上第一节的课（不确定老师是谁）", "我去上课", wed1256, tt, wed1256);
  assert.ok(hit1);
  assert.equal(hit1.matchedTitle, "数量分析方法1班");
  assert.equal(hit1.dueAt, new Date(Date.parse("2026-12-16T13:30:00+08:00")).toISOString());
  assert.equal(hit1.enrichedWhat, "去上数量分析方法1班（D108 · 李老师）");

  const hit2 = resolveTimetableClassSlot("去上下午第二节课", "下午第二节课别迟到", wed1256, tt, wed1256);
  assert.ok(hit2);
  assert.equal(hit2.matchedTitle, "学生助理值班");
  assert.equal(hit2.dueAt, new Date(Date.parse("2026-12-16T15:25:00+08:00")).toISOString());

  const hit3 = resolveTimetableClassSlot("明天早八去上课", "明天早八", wed1256, tt, wed1256);
  assert.ok(hit3);
  assert.equal(hit3.matchedTitle, "应用统计学");
  assert.equal(hit3.dueAt, new Date(Date.parse("2026-12-17T08:00:00+08:00")).toISOString());

  const viaAnchor = resolveScheduleAnchorTime("去上下午第一节课", "我去上课", wed1256, { timetable: tt, calendar: [] }, wed1256);
  assert.ok(viaAnchor);
  assert.equal(viaAnchor.enrichedWhat, "去上数量分析方法1班（D108 · 李老师）");
  assert.equal(viaAnchor.dueAt, new Date(Date.parse("2026-12-16T13:30:00+08:00")).toISOString());
});

test("🧩 多形态事项对齐与防混淆：值班↔学生助理精确落 13:30，严拦工位冲突/听课错配/显式钟点/同半天歧义（2026-12-18）", () => {
  const fri1123 = Date.parse("2026-12-18T11:23:00+08:00");
  const thu1123 = Date.parse("2026-12-17T11:23:00+08:00");
  const tt: TimetableEntry[] = [
    { id: "m1", course: "导论1班", weekday: 1, start: "08:00", end: "09:40", place: "A101", source: "截图", createdAt: 1 },
    { id: "m2", course: "方法论1班", weekday: 1, start: "09:55", end: "11:35", place: "A102", source: "截图", createdAt: 1 },
    { id: "m3", course: "实务A1班", weekday: 1, start: "13:30", end: "15:10", place: "A103", source: "截图", createdAt: 1 },
    { id: "m4", course: "专题讲座", weekday: 1, start: "18:30", end: "20:10", place: "A104", source: "截图", createdAt: 1 },
    { id: "t1", course: "统计基础1班", weekday: 2, start: "08:00", end: "11:35", place: "B201", source: "截图", createdAt: 1 },
    { id: "t2", course: "管理实务1班", weekday: 2, start: "13:30", end: "15:10", place: "B202", source: "截图", createdAt: 1 },
    { id: "t3", course: "政策研究1班", weekday: 2, start: "18:30", end: "20:10", place: "B203", source: "截图", createdAt: 1 },
    { id: "w1", course: "法规实务1班", weekday: 3, start: "09:55", end: "11:35", place: "C301", source: "截图", createdAt: 1 },
    { id: "w2", course: "数量分析1班", weekday: 3, start: "13:30", end: "15:10", place: "C302", source: "截图", createdAt: 1 },
    { id: "h1", course: "技术评估1班", weekday: 4, start: "13:30", end: "15:10", place: "E103", source: "截图", createdAt: 1 },
    { id: "f1", course: "学术英语13班", weekday: 5, start: "09:55", end: "11:35", place: "B302", source: "截图", createdAt: 1 },
    { id: "f2", course: "辅导员学生助理", weekday: 5, start: "13:30", end: "17:05", place: "东楼130", teacher: "赵老师", source: "截图", createdAt: 1 },
  ];

  const pkt = buildGroundingPacket({
    from: "手机随身听",
    text: "我下午去值班",
    atMs: fri1123,
    now: fri1123,
    privacyEnabled: false,
    deps: {
      timetable: tt,
      calendar: [],
      timedTodos: [],
      nearbyCandidates: [],
      present: { location: "", pcApp: "", pcTitle: "", phoneApp: "", cameraSummary: "" },
      daySummary: "",
    },
  });
  const rendered = formatGroundingForPrompt(pkt, "todo");
  assert.match(rendered, /今日完整日程\/课表：.*13:30-17:05 辅导员学生助理@东楼130/);

  assert.equal(hasExplicitClockTime("午饭后去值班（手机随身听，2026/12/18 11:23）"), false);
  assert.equal(hasExplicitClockTime("下午两点去值班"), true);
  assert.equal(hasExplicitClockTime("下午13:30去值班"), true);
  assert.equal(classifyScheduleKind("辅导员学生助理", "timetable"), "duty");
  assert.equal(classifyScheduleKind("技术评估1班", "timetable"), "class");

  const hit = resolveScheduleEventMatch(
    "午饭后去值班",
    "我应该去食堂吃一口然后我下午去值班去了",
    fri1123,
    { timetable: tt, calendar: [] },
    fri1123,
  );
  assert.ok(hit);
  assert.equal(hit.dueAt, new Date(Date.parse("2026-12-18T13:30:00+08:00")).toISOString());
  assert.equal(hit.matchedTitle, "辅导员学生助理");
  assert.match(hit.enrichedWhat, /辅导员学生助理.*东楼130/);

  const corpConflict = resolveScheduleEventMatch(
    "下午去公司工位值班",
    "下午得去公司工位值班",
    fri1123,
    { timetable: tt, calendar: [] },
    fri1123,
  );
  assert.equal(corpConflict, null, "公司工位值班与校园学生助理属于不同事项，必须硬拦截");

  const classMismatch = resolveScheduleEventMatch(
    "下午去值班",
    "我下午去值班",
    thu1123,
    { timetable: tt, calendar: [] },
    thu1123,
  );
  assert.equal(classMismatch, null, "普通听课绝不能被「值班」误匹配");

  const explicitClock = resolveScheduleEventMatch(
    "下午两点去值班",
    "下午两点去值班",
    fri1123,
    { timetable: tt, calendar: [] },
    fri1123,
  );
  assert.equal(explicitClock, null, "用户显式给出钟点时绝不覆盖");

  const twoDuties: TimetableEntry[] = [
    ...tt,
    { id: "f3", course: "图书馆志愿值班", weekday: 5, start: "15:30", end: "17:00", place: "中心图书馆", source: "截图", createdAt: 1 },
  ];
  assert.equal(
    resolveScheduleEventMatch("下午去值班", "我下午去值班", fri1123, { timetable: twoDuties, calendar: [] }, fri1123),
    null,
    "同半天两场排班无额外印证时宁缺毋滥",
  );
  const byTrail = resolveScheduleEventMatch(
    "下午去值班",
    "我下午去值班",
    fri1123,
    { timetable: twoDuties, calendar: [] },
    fri1123,
    {
      stays: [
        {
          lat: 31.23,
          lon: 121.47,
          from: Date.parse("2026-12-11T13:25:00+08:00"),
          last: Date.parse("2026-12-11T17:00:00+08:00"),
          left: Date.parse("2026-12-11T17:00:00+08:00"),
          poi: "青石大学东楼",
        },
      ],
    },
  );
  assert.ok(byTrail);
  assert.equal(byTrail.matchedTitle, "辅导员学生助理");
  assert.match(byTrail.reason, /历史楼栋轨迹印证/);
});

test("🏫 「下节课汇报 / 下次课小测 / 下周四某课汇报」精准落回本门课下一次开课时刻，不串当天其他课（2026-12-24）", () => {
  const thu1519 = Date.parse("2026-12-24T15:19:12+08:00");
  const wed1515 = Date.parse("2026-12-23T15:15:00+08:00");
  const wed1100 = Date.parse("2026-12-23T11:00:00+08:00");
  const tue0945 = Date.parse("2026-12-22T09:45:00+08:00");
  const fri1520 = Date.parse("2026-12-25T15:20:00+08:00");

  const tt: TimetableEntry[] = [
    { id: "t1", course: "高等数学", weekday: 2, start: "08:00", end: "09:40", place: "A101", source: "截图", createdAt: 1 },
    { id: "h0", course: "高等数学", weekday: 4, start: "08:00", end: "09:40", place: "A101", source: "截图", createdAt: 1 },
    { id: "w1", course: "数据建模2班", weekday: 3, start: "13:30", end: "15:10", place: "B204", source: "截图", createdAt: 1 },
    { id: "w2", course: "设计研讨课", weekday: 3, start: "15:25", end: "17:05", place: "B309", source: "截图", createdAt: 1 },
    { id: "h1", course: "应用统计学1班", weekday: 4, start: "13:30", end: "15:10", place: "A305", source: "截图", createdAt: 1 },
    { id: "f1", course: "辅导员学生助理", weekday: 5, start: "13:30", end: "17:05", place: "东楼130", source: "截图", createdAt: 1 },
  ];

  const bareNextClass = resolveScheduleAnchorTime("下节课汇报", "下节课汇报", thu1519, { timetable: tt, calendar: [] }, thu1519);
  assert.ok(bareNextClass);
  assert.equal(bareNextClass.matchedTitle, "应用统计学1班");
  assert.equal(appDayKey(Date.parse(bareNextClass.dueAt)), "2026-12-31");
  assert.equal(appHm(Date.parse(bareNextClass.dueAt)), "13:30");
  assert.equal(bareNextClass.enrichedWhat, "应用统计学1班：下节课汇报（A305）");

  const bareNextTimeClass = resolveScheduleAnchorTime("下次课小测", "下次课小测", thu1519, { timetable: tt, calendar: [] }, thu1519);
  assert.ok(bareNextTimeClass);
  assert.equal(bareNextTimeClass.matchedTitle, "应用统计学1班");
  assert.equal(appDayKey(Date.parse(bareNextTimeClass.dueAt)), "2026-12-31");
  assert.equal(appHm(Date.parse(bareNextTimeClass.dueAt)), "13:30");

  const namedNextClass = resolveScheduleAnchorTime("应用统计学1班：下节课汇报", "下节课汇报", thu1519, { timetable: tt, calendar: [] }, thu1519);
  assert.ok(namedNextClass);
  assert.equal(appDayKey(Date.parse(namedNextClass.dueAt)), "2026-12-31");
  assert.equal(appHm(Date.parse(namedNextClass.dueAt)), "13:30");
  assert.equal(namedNextClass.enrichedWhat, undefined);

  const sameDayOtherClass = resolveScheduleAnchorTime("下节课汇报", "下节课汇报", wed1515, { timetable: tt, calendar: [] }, wed1515);
  assert.ok(sameDayOtherClass);
  assert.equal(sameDayOtherClass.matchedTitle, "数据建模2班");
  assert.equal(appDayKey(Date.parse(sameDayOtherClass.dueAt)), "2026-12-30");
  assert.equal(appHm(Date.parse(sameDayOtherClass.dueAt)), "13:30");

  const goNextClassToday = resolveTimetableClassSlot("我去上下一节课", "我去上下一节课", wed1100, tt, wed1100);
  assert.ok(goNextClassToday);
  assert.equal(goNextClassToday.matchedTitle, "数据建模2班");
  assert.equal(appDayKey(Date.parse(goNextClassToday.dueAt)), "2026-12-23");
  assert.equal(appHm(Date.parse(goNextClassToday.dueAt)), "13:30");

  const explicitDowNoClock = resolveScheduleAnchorTime("下周四应用统计学1班汇报", "下周四汇报", thu1519, { timetable: tt, calendar: [] }, thu1519);
  assert.ok(explicitDowNoClock);
  assert.equal(appDayKey(Date.parse(explicitDowNoClock.dueAt)), "2026-12-31");
  assert.equal(appHm(Date.parse(explicitDowNoClock.dueAt)), "13:30");

  const diffDow = resolveScheduleAnchorTime("下周三应用统计学1班交PPT", "下周三前交PPT", thu1519, { timetable: tt, calendar: [] }, thu1519);
  assert.equal(diffDow, null, "明确指了别的星期时不得硬套周四开课时间");

  const explicitClock = resolveScheduleAnchorTime("下周四14:00应用统计学1班汇报", "下周四14:00汇报", thu1519, { timetable: tt, calendar: [] }, thu1519);
  assert.equal(explicitClock, null, "已有明确钟点时绝不覆盖");

  const twiceWeekly = resolveScheduleAnchorTime("高等数学下节课小测", "高等数学下节课小测", tue0945, { timetable: tt, calendar: [] }, tue0945);
  assert.ok(twiceWeekly);
  assert.equal(appDayKey(Date.parse(twiceWeekly.dueAt)), "2026-12-24");
  assert.equal(appHm(Date.parse(twiceWeekly.dueAt)), "08:00");

  assert.equal(resolveScheduleAnchorTime("下周汇报", "下周汇报", thu1519, { timetable: tt, calendar: [] }, thu1519), null);
  assert.equal(resolveScheduleAnchorTime("下节课汇报", "下节课汇报", fri1520, { timetable: tt, calendar: [] }, fri1520), null);

  // 来源群匹配课表课程时，即使消息在非上课日发送、正文未重复课程名，也能按课表落定下节课时间
  const friNight = Date.parse("2026-12-25T20:00:00+08:00");
  const fromCourseGroup = resolveScheduleAnchorTime(
    "下次课携带电脑按时上课完成第三次随堂作业",
    "@所有人 各位同学，下次课完成第三次随堂作业，请大家携带电脑，按时上课",
    friNight,
    { timetable: tt, calendar: [] },
    friNight,
    { source: "微信群「应用统计学」" },
  );
  assert.ok(fromCourseGroup, "来源课程群应能锚定下节课时间");
  assert.equal(fromCourseGroup.matchedTitle, "应用统计学1班");
  assert.equal(appDayKey(Date.parse(fromCourseGroup.dueAt)), "2026-12-31");
  assert.equal(appHm(Date.parse(fromCourseGroup.dueAt)), "13:30");

  const multiSessionCarry = resolveScheduleAnchorTime(
    "后面的课程均携带电脑完成随堂作业",
    "请大家在后面的课程中均携带电脑，以便完成随堂作业",
    thu1519,
    { timetable: tt, calendar: [] },
    thu1519,
    { source: "微信群「应用统计学」" },
  );
  assert.ok(multiSessionCarry, "「后面的课程均携带电脑」应落定到下一次上课时间");
  assert.equal(appDayKey(Date.parse(multiSessionCarry.dueAt)), "2026-12-31");

  const pktCourse = buildGroundingPacket({
    from: "微信群「应用统计学」",
    text: "@所有人 下次课携带电脑",
    atMs: friNight,
    now: friNight,
    privacyEnabled: false,
    deps: { timetable: tt, calendar: [], timedTodos: [], nearbyCandidates: [] },
  });
  const todoBlock = formatGroundingForPrompt(pktCourse, "todo");
  assert.match(todoBlock, /当前会话群归属：该群对应主人课表中的在修课程「应用统计学1班」/);
});
