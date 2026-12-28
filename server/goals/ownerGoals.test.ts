import assert from "node:assert/strict";
import { test } from "node:test";
import { createAttentionShadow, type AttentionTickInput } from "../attention/run";
import {
  type OwnerGoal, type SustainTracker, SUSTAIN, addSustained, classifyOwnerGoalKind, detailOfLabel, dismissOwnerGoal, goalDetailOf, ownerGoalsLine, pickOwnerGoalExits, resolveOwnerGoalExit, topicOfTitle,
  isRealThing, normalizeTracker, noteInferredGoal, noteSustainTick, ownerGoalsNow, relevantToNow, resetGoalsForTest, stripTrailingNote,
  sustainedGoals, upsertInferred,
} from "./ownerGoals";

const DAY = 86_400_000;
const T = Date.parse("2026-10-02T12:00:00+08:00");

function muted<T>(fn: () => T): T {
  const real = console.log;
  console.log = () => {};
  try { return fn(); } finally { console.log = real; }
}

test("🎯 连着几天在做：一天满 15 分钟、近 7 天里有 2 天以上才算；只做一天不算", () => {
  const t: SustainTracker = {};
  addSustained(t, "写代码：小鱼塘", 90, T - DAY);
  assert.equal(sustainedGoals(t, T).length, 0, "只有一天");
  addSustained(t, "写代码：小鱼塘", 10, T);
  assert.equal(sustainedGoals(t, T).length, 0, "今天还没满 15 分钟");
  addSustained(t, "写代码：小鱼塘", 5, T);
  const g = sustainedGoals(t, T);
  assert.equal(g.length, 1);
  assert.equal(g[0].statement, "在推进「小鱼塘」");
  assert.equal(g[0].source, "连着几天在做");
  assert.match(g[0].evidence, /2 天/);
});

test("连着几天在做：窗口外的天会被丢掉（不会永远是目标）", () => {
  const t: SustainTracker = {};
  addSustained(t, "写代码：旧项目", 120, T - 10 * DAY);
  addSustained(t, "写代码：旧项目", 120, T - 9 * DAY);
  assert.equal(sustainedGoals(t, T).length, 0);
  addSustained(t, "写代码：别的", 1, T);
  assert.equal(t["写代码：旧项目"], undefined, "记新一笔时顺手清掉");
  assert.equal(SUSTAIN.WINDOW_DAYS, 7);
});

test("从标签里拿细节：去掉「：」前的类别和末尾括号", () => {
  assert.equal(detailOfLabel("写代码：小鱼塘"), "小鱼塘");
  assert.equal(detailOfLabel("看文档/办公：讲义.pdf（刚开完会）"), "讲义.pdf");
  assert.equal(detailOfLabel("看视频"), undefined);
  assert.equal(detailOfLabel("写代码：（刚开完会）"), undefined);
});

test("对不对得上眼下：细节名字出现在目标里 / 字面重合够高才算", () => {
  const goal = { statement: "在推进「小鱼塘」" };
  assert.equal(relevantToNow(goal, { label: "写代码：小鱼塘", detail: "小鱼塘" }), true);
  assert.equal(relevantToNow(goal, { label: "看视频：猫猫合集", detail: "猫猫合集" }), false);
  assert.equal(relevantToNow({ statement: "周五前交读书报告" }, { label: "在写读书报告" }), true);
});

test("猜的目标：同一件事归到一条（刷新时间、留更高把握），不同的另起一条", () => {
  let list: OwnerGoal[] = [];
  list = upsertInferred(list, { statement: "周五前交读书报告", evidence: "周五要交读书报告", confidence: 0.6 }, T);
  list = upsertInferred(list, { statement: "周五前交读书报告初稿", evidence: "报告初稿", confidence: 0.8 }, T + 1000);
  assert.equal(list.length, 1);
  assert.equal(list[0].confidence, 0.8);
  assert.equal(list[0].lastSeen, T + 1000);
  list = upsertInferred(list, { statement: "学会做红烧肉", evidence: "想学红烧肉", confidence: 0.5 }, T + 2000);
  assert.equal(list.length, 2);
});

test("眼下的目标表：待办只收没过点、两周内截止的；猜的两周没再猜到就过去了；猜的可以删", () => {
  resetGoalsForTest();
  noteInferredGoal({ statement: "学会做红烧肉", evidence: "想学红烧肉", confidence: null }, T - 20 * DAY);
  noteInferredGoal({ statement: "周五前交读书报告", evidence: "周五要交读书报告", confidence: 0.7 }, T);
  const todos = [
    { id: 1, what: "交读书报告", dueAt: new Date(T + 2 * DAY).toISOString() },
    { id: 2, what: "已经过点的", dueAt: new Date(T - DAY).toISOString() },
    { id: 3, what: "很久以后的", dueAt: new Date(T + 40 * DAY).toISOString() },
    { id: 4, what: "没时间点的" },
  ];
  const g = ownerGoalsNow(todos, T);
  assert.deepEqual(g.map((x) => `${x.source}:${x.statement}`), ["待办:交读书报告", "猜的:周五前交读书报告"]);
  assert.equal(g[0].dueAt, T + 2 * DAY);
  const inferred = g.find((x) => x.source === "猜的")!;
  assert.equal(dismissOwnerGoal(inferred.id, T), true);
  assert.equal(dismissOwnerGoal("sustained:写代码：小鱼塘", T), false, "表里没有的划不掉");
  assert.equal(dismissOwnerGoal("todo:1", T), false, "待办来的去待办页管");
  assert.deepEqual(ownerGoalsNow([], T).map((x) => x.statement), []);
});

test("🎯 连着几天在做的也能划掉：划掉后照算、但不再当目标", () => {
  resetGoalsForTest();
  for (const day of [T - DAY, T]) for (let i = 0; i < 40; i++) noteSustainTick({ activity: "写代码", detail: "小鱼塘" }, 0.5, day + i * 30_000);
  const [g] = ownerGoalsNow([], T + 3600_000);
  assert.equal(g.statement, "在推进「小鱼塘」");
  assert.equal(dismissOwnerGoal(g.id, T), true);
  assert.deepEqual(ownerGoalsNow([], T + 3600_000), []);
  noteSustainTick({ activity: "写代码", detail: "小鱼塘" }, 0.5, T + 3600_000);
  assert.deepEqual(ownerGoalsNow([], T + 3600_000), [], "接着做也不会冒回来");
});

test("🧹 括号说明剥干净（套括号、被截断的也算）；系统壳 / 自己的控制台不算一件事", () => {
  assert.equal(stripTrailingNote("某项目（刚打完电话/语音（微信，17:05 开始、17:08 结束））"), "某项目");
  assert.equal(stripTrailingNote("某项目（刚打完电话/语音（微信，17:05 开始、17:08 结束"), "某项目");
  assert.equal(stripTrailingNote("报告（终版）.docx"), "报告（终版）.docx", "括号在中间的不动");
  assert.equal(detailOfLabel("整理文件：桌面图标（刚开完会（某会议软件，15:31–15:46））"), "桌面图标");
  assert.equal(isRealThing("Program Manager"), false);
  assert.equal(isRealThing("请用手机微信扫码支付"), false);
  assert.equal(isRealThing("Partita 管理台"), false);
  assert.equal(isRealThing("partita"), true, "项目文件夹叫这个名字的是真在做的事（第一版把它也扔了）");
  assert.equal(isRealThing("小鱼塘"), true);
  assert.equal(isRealThing(undefined), false);
});

test("🧹 老表读进来时重排：同一件事的分钟数合到一起，不算事的扔掉，视频按主题归", () => {
  const t = normalizeTracker({
    "写代码：小鱼塘": { "2026-10-01": 10 },
    "写代码：小鱼塘（刚打完电话/语音（微信，17:05 开始": { "2026-10-01": 8 },
    "整理文件：Program Manager": { "2026-10-01": 300 },
    "看视频：《某游戏》评测9.8分": { "2026-10-01": 11 },
    "看视频：[中配]某媒体《某游戏》深度评测": { "2026-10-01": 13 },
  });
  assert.deepEqual(t, { "写代码：小鱼塘": { "2026-10-01": 18 }, "看视频：某游戏": { "2026-10-01": 24 } });
});

test("每 30 秒记半分钟：没有细节（不知道在做哪个项目）的不记", () => {
  resetGoalsForTest();
  for (let i = 0; i < 130; i++) noteSustainTick({ activity: "写代码", detail: "小鱼塘" }, 0.5, T - DAY + i * 30_000);
  for (let i = 0; i < 130; i++) noteSustainTick({ activity: "写代码", detail: "小鱼塘" }, 0.5, T + i * 30_000);
  for (let i = 0; i < 300; i++) noteSustainTick({ activity: "看视频" }, 0.5, T + i * 30_000);
  assert.deepEqual(ownerGoalsNow([], T + DAY / 4).map((x) => x.statement), ["在推进「小鱼塘」"]);
});

const coding = (detail: string, goals: OwnerGoal[]): AttentionTickInput => ({
  lastOwnerSpokeAt: 0, pendingFollowUp: null, envCategory: "写代码", envFresh: true, ongoing: null,
  ownerState: { label: `写代码：${detail}`, basis: "probed", activity: "写代码", since: T, updatedAt: T, freshness: "active", urgency: 0.1 },
  goals,
});
const goal = (statement: string, source: OwnerGoal["source"] = "连着几天在做"): OwnerGoal =>
  ({ id: `x:${statement}`, statement, source, evidence: "测试", confidence: 0.6, firstSeen: T, lastSeen: T });

test("🎯 注意力 GOAL：只有跟他眼下在做的事对得上的目标才出候选，signature 带出处", () => {
  const a = createAttentionShadow();
  const d = muted(() => a.tick(T, coding("小鱼塘", [goal("在推进「小鱼塘」"), goal("学会做红烧肉", "猜的")])));
  const goals = d.scored.filter((c) => c.source === "GOAL");
  assert.deepEqual(goals.map((c) => c.signature), ["goal/连着几天在做/在推进「小鱼塘」"]);
  assert.equal(goals[0].target.label, "在推进「小鱼塘」");
});

test("注意力 GOAL：不知道他在做什么 / 没有目标表，就一条 GOAL 都不出（跟加之前一样）", () => {
  const a = createAttentionShadow();
  const none = muted(() => a.tick(T, { ...coding("小鱼塘", [goal("在推进「小鱼塘」")]), ownerState: null }));
  assert.equal(none.scored.filter((c) => c.source === "GOAL").length, 0);
  const b = createAttentionShadow();
  const noTable = muted(() => b.tick(T, { ...coding("小鱼塘", []), goals: undefined }));
  assert.equal(noTable.scored.filter((c) => c.source === "GOAL").length, 0);
});

test("📺 视频标题 → 在追的那个东西：套话标签跳过、日期场次去掉、网站首页不算", () => {
  assert.equal(topicOfTitle("【直播回放】【秋季邀请赛】红队 vs 蓝队 2026年10月01日16点场"), "秋季邀请赛");
  assert.equal(topicOfTitle("【直播回放】【秋季邀请赛】绿队 vs 白队 2026年10月02日19点场…"), "秋季邀请赛", "换了日期和对阵，还是同一个东西");
  assert.equal(topicOfTitle("小鱼塘养成日记 第12集_哔哩哔哩_bilibili"), "小鱼塘养成日记");
  assert.equal(topicOfTitle("哔哩哔哩 (゜-゜)つロ 干杯~-bilibili"), undefined);
  assert.equal(topicOfTitle("bilibili"), undefined);
  assert.equal(topicOfTitle("[中配]9分！某媒体《某游戏》深度评测：武侠"), "某游戏", "书名号里的就是那个东西");
  assert.equal(topicOfTitle("某某锐评某部剧23：这一集的副标题"), "某某锐评某部剧", "系列视频按系列归");
  assert.equal(topicOfTitle("IGN：短"), "IGN：短", "冒号前太短不切");
});

test("📺 眼下具体在做哪个：前台窗口拿「：」后面；听出来在看视频拿标题；他说的、不在电脑前的不算", () => {
  assert.equal(goalDetailOf({ basis: "probed", label: "写代码：小鱼塘", activity: "写代码", freshness: "active" }), "小鱼塘");
  assert.equal(goalDetailOf({ basis: "heard", label: "在看视频（某站 里的「【直播】【秋季邀请赛】红队 vs 蓝队」）", activity: "看视频", freshness: "active" }), "秋季邀请赛");
  assert.equal(goalDetailOf({ basis: "heard", label: "在开会（某会议软件）", activity: "开会", freshness: "active" }), undefined, "开会不是在追的东西");
  assert.equal(goalDetailOf({ basis: "said", label: "在整理照片", activity: "", freshness: "active" }), undefined);
  assert.equal(goalDetailOf({ basis: "probed", label: "写代码：小鱼塘", activity: "写代码", freshness: "stale" }), undefined);
});

test("📺 连着两天每天看一个多小时同一个比赛 →「在追」；不拿来提议帮忙", () => {
  resetGoalsForTest();
  for (let i = 0; i < 150; i++) noteSustainTick({ activity: "看视频", detail: "秋季邀请赛" }, 0.5, T - DAY + i * 30_000);
  for (let i = 0; i < 150; i++) noteSustainTick({ activity: "看视频", detail: "秋季邀请赛" }, 0.5, T + i * 30_000);
  const g = ownerGoalsNow([], T + DAY / 4);
  assert.equal(g.length, 1);
  assert.equal(g[0].statement, "在追「秋季邀请赛」");
  assert.equal(g[0].follow, true);
});

test("🎯 回话时带上的那句：待办不重复、跟眼下对得上的排前面、说清是看出来的还是他说过的、最多三件", () => {
  const owner = { basis: "probed", label: "写代码：小鱼塘", activity: "写代码", freshness: "active" };
  const gs: OwnerGoal[] = [
    { ...goal("在追「秋季邀请赛」"), confidence: 0.8, follow: true },
    { ...goal("在推进「小鱼塘」"), confidence: 0.5 },
    { ...goal("周五前交报告", "待办") },
    { ...goal("想把吉他练熟", "猜的"), confidence: 0.6 },
    { ...goal("在推进「旧项目」"), confidence: 0.4 },
  ];
  const line = ownerGoalsLine(gs, owner);
  assert.match(line, /^他这阵子在忙/);
  assert.ok(line.indexOf("小鱼塘") < line.indexOf("秋季邀请赛"), "眼下正在做的排前面");
  assert.match(line, /在推进「小鱼塘」（你看他电脑看出来的，眼下正在做）/);
  assert.match(line, /想把吉他练熟（他话里提过）/);
  assert.doesNotMatch(line, /周五前交报告/, "待办那块已经有了");
  assert.doesNotMatch(line, /旧项目/, "最多三件");
  assert.equal(ownerGoalsLine([], owner), "", "没有就一个字都不加");
});

test("🎯 四类目标归类与单一统一出口（deadline / ongoing_project / follow_interest / habit_or_life）", () => {
  const gDeadline: OwnerGoal = { ...goal("周五前交报告", "待办"), dueAt: T + DAY, confidence: 0.9 };
  const gProject: OwnerGoal = { ...goal("在推进「小鱼塘」", "连着几天在做"), confidence: 0.75 };
  const gFollow: OwnerGoal = { ...goal("在追「秋季邀请赛」", "连着几天在做"), follow: true, confidence: 0.85 };
  const gHabit: OwnerGoal = { ...goal("想把吉他练熟", "猜的"), confidence: 0.65 };

  assert.equal(classifyOwnerGoalKind(gDeadline), "deadline");
  assert.equal(classifyOwnerGoalKind(gProject), "ongoing_project");
  assert.equal(classifyOwnerGoalKind(gFollow), "follow_interest");
  assert.equal(classifyOwnerGoalKind(gHabit), "habit_or_life");

  const dFollow = resolveOwnerGoalExit(gFollow, T, { allowOffer: true });
  assert.equal(dFollow.exit, "mention");

  const dDeadlineNoOffer = resolveOwnerGoalExit(gDeadline, T, { allowOffer: false });
  assert.equal(dDeadlineNoOffer.exit, "due_reminder");

  const dProjectOffer = resolveOwnerGoalExit(gProject, T, { allowOffer: true });
  assert.equal(dProjectOffer.exit, "offer");

  const dHabit = resolveOwnerGoalExit(gHabit, T, { allowOffer: true });
  assert.equal(dHabit.exit, "mention");

  const picked = pickOwnerGoalExits([gDeadline, gProject, gFollow, gHabit], T, {
    allowOffer: true,
    touchOf: () => ({}),
    lastAnyMentionAt: 0,
    lastAnyOfferAt: 0,
  });
  assert.equal(picked.offer?.goal.id, gDeadline.id, "置信度高的待办目标在允许帮办时优先出 offer");
  assert.equal(picked.mention?.goal.id, gFollow.id, "追更目标在无冷却阻挡时可作轻提候选");
});
