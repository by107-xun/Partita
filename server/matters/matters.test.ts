import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { appHm } from "../timezone";
import { buildGroundingPacket, formatGroundingForPrompt } from "../context/groundingPacket";
import type { TimetableEntry } from "../schedule/logic";
import { harvestMatterCards } from "./learner";
import { buildMatterTodoTitle, formatMattersForPrompt, matchMatterCards, mattersConflict, normalizeSpokenNumbers, pickRelevantMattersForPrompt } from "./matcher";
import { _setMattersFileForTest, deleteMatterCard, listMatterCards, upsertUserMatterCard } from "./store";
import type { MatterCard } from "./types";

const FRI_1130 = Date.parse("2026-12-18T11:30:00+08:00");

const TWO_DUTY_CARDS: MatterCard[] = [
  {
    id: "mt_assistant",
    name: "辅导员学生助理",
    category: "duty",
    aliases: ["值班", "坐班", "学生助理"],
    schedules: [
      { weekday: 3, startHm: "15:25", endHm: "17:05", period: "afternoon" },
      { weekday: 5, startHm: "13:30", endHm: "17:05", period: "afternoon" },
    ],
    places: ["东楼130", "东楼"],
    people: ["赵老师", "导员"],
    responsibilities: ["处理导员日常事务", "跑跑腿", "搬运物品", "盖章"],
    outcomes: ["240", "240元", "勤工补贴"],
    source: "user",
    evidence: ["合成测试用例"],
    confidence: 1,
    updatedAt: FRI_1130,
  },
  {
    id: "mt_workstation",
    name: "课题组工位值班",
    category: "work",
    aliases: ["值班", "坐班", "去工位"],
    schedules: [{ flexible: true }],
    places: ["课题组工位", "工位"],
    people: ["师兄", "课题组"],
    responsibilities: ["支持师兄工作", "做自己事", "课题组事务"],
    outcomes: [],
    source: "user",
    evidence: ["合成测试用例"],
    confidence: 1,
    updatedAt: FRI_1130,
  },
];

test("🎯 多维事项反推与同名隔离：同样说「值班」，按成果/人物/内容/地点任一暴露信息精准分开两件事", () => {
  assert.equal(normalizeSpokenNumbers("去值班赚两百四"), "去值班赚240");

  const byOutcome = matchMatterCards(
    { what: "下午去值班赚240", quote: "下午去值班赚240", atMs: FRI_1130, now: FRI_1130 },
    TWO_DUTY_CARDS,
  );
  assert.ok(byOutcome.winner);
  assert.equal(byOutcome.winner.card.id, "mt_assistant");
  assert.equal(appHm(Date.parse(byOutcome.winner.dueAt!)), "13:30");
  assert.match(byOutcome.winner.suggestedTitle, /辅导员学生助理.*东楼130/);
  assert.ok(byOutcome.winner.hits.some((h) => h.facet === "outcome" && h.cue === "240"));

  const bySpokenNum = matchMatterCards(
    { what: "下午去值班挣两百四", quote: "下午去值班挣两百四", atMs: FRI_1130, now: FRI_1130 },
    TWO_DUTY_CARDS,
  );
  assert.equal(bySpokenNum.winner?.card.id, "mt_assistant");
  assert.equal(appHm(Date.parse(bySpokenNum.winner!.dueAt!)), "13:30");

  const byPersonContent = matchMatterCards(
    { what: "下午去值班支持一下师兄工作", quote: "下午去值班支持一下师兄工作", atMs: FRI_1130, now: FRI_1130 },
    TWO_DUTY_CARDS,
  );
  assert.ok(byPersonContent.winner);
  assert.equal(byPersonContent.winner.card.id, "mt_workstation");
  assert.equal(byPersonContent.winner.dueAt, undefined, "flexible 工位值班绝不借用竞品卡的 13:30");
  assert.match(byPersonContent.winner.suggestedTitle, /课题组工位值班/);
  assert.ok(!byPersonContent.winner.suggestedTitle.includes("东楼130"));
  const rivalAssistant = byPersonContent.candidates.find((c) => c.card.id === "mt_assistant");
  assert.equal(rivalAssistant?.conflicted, true, "竞品卡应因跨卡强特征隔离被标记冲突");

  const byResponsibility = matchMatterCards(
    { what: "下午帮导员跑跑腿", quote: "下午要去处理一下导员的日常跑跑腿", atMs: FRI_1130, now: FRI_1130 },
    TWO_DUTY_CARDS,
  );
  assert.equal(byResponsibility.winner?.card.id, "mt_assistant");
  assert.equal(appHm(Date.parse(byResponsibility.winner!.dueAt!)), "13:30");

  const byPlaceA = matchMatterCards(
    { what: "去东楼值班", quote: "下午去东楼值班", atMs: FRI_1130, now: FRI_1130 },
    TWO_DUTY_CARDS,
  );
  assert.equal(byPlaceA.winner?.card.id, "mt_assistant");
  assert.equal(appHm(Date.parse(byPlaceA.winner!.dueAt!)), "13:30");

  const byPlaceB = matchMatterCards(
    { what: "下午去工位做自己事", quote: "去工位值班做点自己的事", atMs: FRI_1130, now: FRI_1130 },
    TWO_DUTY_CARDS,
  );
  assert.equal(byPlaceB.winner?.card.id, "mt_workstation");
  assert.equal(byPlaceB.winner?.dueAt, undefined);

  const byUniqueSchedule = matchMatterCards(
    { what: "下午去值班", quote: "吃完饭下午去值班", atMs: FRI_1130, now: FRI_1130 },
    TWO_DUTY_CARDS,
  );
  assert.equal(byUniqueSchedule.winner?.card.id, "mt_assistant");
  assert.equal(appHm(Date.parse(byUniqueSchedule.winner!.dueAt!)), "13:30");

  const explicitClock = matchMatterCards(
    { what: "下午两点去东楼值班", quote: "下午两点去东楼值班", atMs: FRI_1130, now: FRI_1130 },
    TWO_DUTY_CARDS,
  );
  assert.equal(explicitClock.winner?.card.id, "mt_assistant");
  assert.equal(explicitClock.winner?.dueAt, undefined, "显式钟点不被卡片排班覆盖");

  const casualNote = matchMatterCards(
    { what: "去工位放纸条并后续取回", quote: "我去工位一趟放个纸条，看啥时候他看见了，写完放那我再去拿", atMs: FRI_1130, now: FRI_1130 },
    TWO_DUTY_CARDS,
  );
  assert.equal(casualNote.winner, null, "去工位放纸条属于临时小跑腿，绝不误挂课题组工位值班");

  assert.equal(
    mattersConflict("下午去值班赚240", "去值班支持一下师兄工作", TWO_DUTY_CARDS, FRI_1130),
    true,
    "学生助理值班与课题组工位值班必须被判冲突，防止事件卡误合",
  );
  assert.equal(
    mattersConflict("下午去值班赚240", "去东楼帮导员跑跑腿", TWO_DUTY_CARDS, FRI_1130),
    false,
    "同属学生助理值班的两段文本不冲突",
  );
});

test("🌱 纯本地跨源学习：自动从周期表 + 聊天线程吸收「240/搬东西」并拆分独立的「课题组工位值班」，不覆盖用户锁定卡", () => {
  const tt: TimetableEntry[] = [
    { id: "w3", course: "辅导员学生助理", weekday: 3, start: "15:25", end: "17:05", place: "东楼130", teacher: "赵老师", source: "截图", createdAt: 1 },
    { id: "w5", course: "辅导员学生助理", weekday: 5, start: "13:30", end: "17:05", place: "东楼130", teacher: "赵老师", source: "截图", createdAt: 1 },
    { id: "c1", course: "统计学1班", weekday: 2, start: "08:00", end: "11:35", place: "A201", teacher: "钱老师", source: "截图", createdAt: 1 },
  ];
  const t0 = FRI_1130 - 2 * 86_400_000;
  const observed = [
    { sourceLabel: "小孙", text: "小孙：这个月240到账挺早", atMs: t0, channel: "chat" },
    { sourceLabel: "小孙", text: "我：上周五在东楼值班还搬了个展架", atMs: t0 + 20_000, channel: "chat" },
    { sourceLabel: "小李", text: "我：明天去工位帮师兄值班支持一下师兄工作", atMs: t0 + 3_600_000, channel: "chat" },
    { sourceLabel: "随身听", text: "主人说：下午没课就去课题组工位坐着做自己事", atMs: t0 + 7_200_000, channel: "recording" },
    { sourceLabel: "小周", text: "我：导员发通知20202那个240工资到账了，下午去东楼值班；另外回头去工位放个资料", atMs: t0 + 9_000_000, channel: "chat" },
    { sourceLabel: "机密群", text: "东楼值班机密补贴9999元", atMs: t0 + 10_000, channel: "chat", localOnly: true },
  ];

  const cards = harvestMatterCards({ timetable: tt, observedSignals: observed, now: FRI_1130 });
  const assistant = cards.find((c) => c.name === "辅导员学生助理");
  const workstation = cards.find((c) => c.name === "课题组工位值班");
  assert.ok(assistant, "应从周期表聚合成一张跨周三/周五的助理事项卡");
  assert.equal(assistant.schedules.length, 2);
  assert.ok(assistant.outcomes.includes("240"), "应从同线程自动吸收 240 成果线索");
  assert.ok(!assistant.outcomes.includes("20202"), "无元/块单位的 5 位编号绝不误当报酬吸收");
  assert.ok(!assistant.outcomes.includes("9999"), "localOnly 绝不能被吸收");
  assert.ok(assistant.places.includes("东楼130"));
  assert.ok(workstation, "应自动拆分出独立的课题组工位值班卡");
  assert.equal(workstation.schedules[0]?.flexible, true);
  assert.ok(!workstation.outcomes.includes("240"), "辅导员助理的 240 补贴绝不能串味污染到课题组工位值班");
  assert.ok(!workstation.aliases.includes("去工位"), "去工位只是物理动向，不应作为岗位值班别名");

  const hit240 = matchMatterCards({ what: "下午去值班赚240", quote: "下午去值班赚240", atMs: FRI_1130 }, cards);
  assert.equal(hit240.winner?.card.name, "辅导员学生助理");
  assert.equal(appHm(Date.parse(hit240.winner!.dueAt!)), "13:30");

  const hitSenior = matchMatterCards({ what: "去值班支持一下师兄工作", quote: "去值班支持一下师兄工作", atMs: FRI_1130 }, cards);
  assert.equal(hitSenior.winner?.card.name, "课题组工位值班");
  assert.equal(hitSenior.winner?.dueAt, undefined);

  const locked: MatterCard = { ...assistant, source: "user", outcomes: ["240元月薪"], responsibilities: ["只做自定义职责"] };
  const after = harvestMatterCards({ timetable: tt, observedSignals: observed, existing: [locked], now: FRI_1130 + 60_000 });
  const stillLocked = after.find((c) => c.id === locked.id);
  assert.deepEqual(stillLocked?.responsibilities, ["只做自定义职责"]);
});

test("🧭 GroundingPrompt 注入竞品事项档案对照 + 存储持久化 CRUD", () => {
  const relevant = pickRelevantMattersForPrompt("下午去值班", TWO_DUTY_CARDS, FRI_1130);
  assert.equal(relevant.length, 2, "提到共享别名「值班」时应把两张竞品卡一并交给模型对照区分");
  const block = formatMattersForPrompt(relevant);
  assert.match(block, /辅导员学生助理.*成果:240/);
  assert.match(block, /课题组工位值班.*人物:师兄/);

  const pkt = buildGroundingPacket({
    from: "手机随身听",
    text: "下午去值班赚240",
    atMs: FRI_1130,
    now: FRI_1130,
    privacyEnabled: false,
    deps: {
      timetable: [],
      calendar: [],
      timedTodos: [],
      matters: TWO_DUTY_CARDS,
      nearbyCandidates: [],
      present: { location: "", pcApp: "", pcTitle: "", phoneApp: "", cameraSummary: "" },
      daySummary: "",
    },
  });
  const rendered = formatGroundingForPrompt(pkt, "todo");
  assert.match(rendered, /关联事项档案/);
  assert.match(rendered, /辅导员学生助理/);
  assert.match(rendered, /课题组工位值班/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-matters-"));
  _setMattersFileForTest(path.join(dir, "matters.json"));
  try {
    const saved = upsertUserMatterCard({
      name: "自定义值班",
      category: "duty",
      aliases: ["值班"],
      places: ["测试楼201"],
      outcomes: ["300"],
      now: FRI_1130,
    });
    assert.ok(saved);
    assert.equal(listMatterCards(FRI_1130).some((c) => c.id === saved.id), true);
    assert.equal(deleteMatterCard(saved.id), true);
    assert.equal(listMatterCards(FRI_1130).some((c) => c.id === saved.id), false);
  } finally {
    _setMattersFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("✂️ buildMatterTodoTitle：去除重复 ISO 日期前缀并按子句整洁截断，绝不把括号档案标签截成半截", () => {
  const card = TWO_DUTY_CARDS[0];
  const raw = "2027-01-04 1 月 4 日参加期末周助理巡考（26 级组）：考前 30 分钟到组团宿管处等候，开考 15 分钟后前往考场巡考";
  const built = buildMatterTodoTitle(raw, card);
  assert.ok(built.length <= 60, `长度不得超过60: ${built.length}`);
  assert.ok(!built.startsWith("2027-01-04"), "不得保留与中文日期重复的 ISO 前缀");
  assert.ok(built.endsWith("）"), `末尾括号必须完整闭合: ${built}`);
  assert.equal(
    (built.match(/（/g) ?? []).length,
    (built.match(/）/g) ?? []).length,
    `中文括号必须成对闭合: ${built}`,
  );
  assert.ok(built.includes("辅导员学生助理"), "应完整保留事项档案名称而不是截成半截");
});
