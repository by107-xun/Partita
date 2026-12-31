import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { JudgeChat } from "../judge/JudgeChat";
import { activeWatches, watchAskOf, DAILY_SEARCH_CAP, nextWebCheck, parseFinding, parseWatchPlan, reopenWatchForTodo, resetWatchForTest, staleHit, stopWatch, stopWatchBySay, transferWatchTodo, watchesView, watchSayLine, watchTick, WATCH_PLAN_SYSTEM, type LocalLine, type WatchDeps, type WatchNews } from "./watch";

const T0 = Date.parse("2026-05-10T02:00:00.000Z");
const HOUR = 3600_000;
function fresh(): void { resetWatchForTest(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sl-watch-")), "watches.json")); }

const plan = (o: object) => JSON.stringify({ watch: true, public: false, query: "", keywords: ["读书会"], lookFor: "时间改了", ...o });
const news = (o: object) => JSON.stringify({ news: true, what: "改到周四", quote: "读书会改到周四晚上", final: false, ...o });

function deps(over: Partial<WatchDeps> & { lines?: LocalLine[] } = {}) {
  const recorded: WatchNews[] = [], said: string[] = [];
  const d: WatchDeps = {
    judge: async (r) => (r.system === WATCH_PLAN_SYSTEM ? plan({}) : JSON.stringify({ news: false })),
    openTodos: () => [{ id: 1, what: "周五去读书会", dueAt: "" }],
    personNames: () => ["阿木"],
    localLines: () => over.lines ?? [],
    record: (_w, n) => recorded.push(n),
    notify: (t) => { said.push(t); return true; },
    ...over,
  };
  return { d, recorded, said };
}

test("👀 判要不要盯：不值得盯、说不清的不收；哪儿都有的词滤掉", () => {
  assert.equal(parseWatchPlan(JSON.stringify({ watch: false })), null);
  assert.equal(parseWatchPlan("不是 JSON"), null);
  assert.equal(parseWatchPlan(plan({ keywords: ["老师", "通知"] })), null, "只剩泛词又不能搜 → 没法盯");
  assert.deepEqual(parseWatchPlan(plan({ keywords: ["老师", "读书会"] }))?.keywords, ["读书会"]);
});

test("👀 搜索词里的年份去掉（模型爱写旧年份）", () => {
  assert.equal(parseWatchPlan(plan({ public: true, query: "2025年四级报名时间" }))?.query, "四级报名时间");
});

test("👀 搜索词带人名的不发出去，身边的消息照盯", () => {
  const got = parseWatchPlan(plan({ public: true, query: "阿木 四级报名时间" }), ["阿木"]);
  assert.equal(got?.query, "");
  assert.deepEqual(got?.keywords, ["读书会"]);
  assert.equal(parseWatchPlan(plan({ public: true, query: "四级报名时间" }), ["阿木"])?.query, "四级报名时间");
  assert.equal(parseWatchPlan(plan({ public: false, query: "四级报名时间" }))?.query, "", "不公开的事不搜");
});

test("👀 新情况要有凭据：原文不在材料里就当没有", () => {
  assert.equal(parseFinding(news({}), "[群] 读书会改到周四晚上，大家注意")?.what, "改到周四");
  assert.equal(parseFinding(news({}), "[群] 今晚吃什么"), null, "编的原文");
  assert.equal(parseFinding(news({ quote: "周四" }), "[群] 周四见"), null, "太短不算凭据");
  assert.equal(parseFinding(JSON.stringify({ news: false }), "读书会改到周四晚上"), null);
});

test("👀 网页旧闻不算：日期太早、引文写的是往年", () => {
  const hit = { title: "", url: "", snippet: "", site: "", date: "" };
  assert.equal(staleHit({ ...hit, date: "2025-01-01" }, "报名开始", T0, T0), true);
  assert.equal(staleHit({ ...hit, date: "2026-05-01" }, "报名开始", T0, T0), false);
  assert.equal(staleHit(hit, "2024 年报名开始", T0, T0), true);
  assert.equal(staleHit(hit, "2026 年报名开始", T0, T0), false);
});

test("👀 快到点查勤一点", () => {
  assert.equal(nextWebCheck({ until: T0 + 24 * HOUR }, T0), T0 + 4 * HOUR);
  assert.equal(nextWebCheck({ until: T0 + 20 * 24 * HOUR }, T0), T0 + 12 * HOUR);
});

test("👀 无感：记下待办就自己开始盯，不问也不说话；同一条不判第二遍", async () => {
  fresh();
  let plans = 0;
  const { d, said } = deps({ judge: async (r) => { if (r.system === WATCH_PLAN_SYSTEM) plans++; return r.system === WATCH_PLAN_SYSTEM ? plan({}) : JSON.stringify({ news: false }); } });
  await watchTick(d, T0);
  assert.equal(activeWatches().length, 1);
  assert.equal(said.length, 0);
  await watchTick(d, T0 + 60_000);
  assert.equal(plans, 1);
});

test("👀 身边的消息：筛不到词不调模型（不花钱）；查到了并进待办、飘气泡，只说一次", async () => {
  fresh();
  let checks = 0;
  const judge: JudgeChat = async (r) => { if (r.system === WATCH_PLAN_SYSTEM) return plan({}); checks++; return news({}); };
  const quiet = deps({ judge });
  await watchTick(quiet.d, T0);
  await watchTick(quiet.d, T0 + HOUR);
  assert.equal(checks, 0, "没有带词的新消息就不调模型");
  const loud = deps({ judge, lines: [{ at: T0 + HOUR, text: "林老师：读书会改到周四晚上", source: "微信·读书会" }] });
  await watchTick(loud.d, T0 + 2 * HOUR);
  assert.equal(checks, 1);
  assert.equal(loud.recorded[0].source, "微信·读书会");
  assert.match(loud.said[0], /周五去读书会：改到周四（微信·读书会）/);
  await watchTick(loud.d, T0 + 2 * HOUR + 60_000);
  assert.equal(loud.said.length, 1, "没到下次查的时候，不重复说");
});

test("👀 这会儿不方便说（开会）：攒着，方便了再说，不丢", async () => {
  fresh();
  const judge: JudgeChat = async (r) => (r.system === WATCH_PLAN_SYSTEM ? plan({}) : news({}));
  const lines = [{ at: T0, text: "读书会改到周四晚上", source: "群" }];
  await watchTick(deps({ judge }).d, T0);
  const said: string[] = [];
  await watchTick({ ...deps({ judge, lines }).d, notify: () => false }, T0 + HOUR);
  assert.equal(said.length, 0);
  await watchTick({ ...deps({ judge }).d, notify: (t) => { said.push(t); return true; } }, T0 + HOUR + 60_000);
  assert.equal(said.length, 1);
});

test("👀 等的结果出来了、待办结了、过了点：自己停", async () => {
  fresh();
  const judge: JudgeChat = async (r) => (r.system === WATCH_PLAN_SYSTEM ? plan({}) : news({ final: true }));
  await watchTick(deps({ judge }).d, T0);
  await watchTick(deps({ judge, lines: [{ at: T0, text: "读书会改到周四晚上", source: "群" }] }).d, T0 + HOUR);
  assert.equal(activeWatches().length, 0);
  assert.equal(watchesView(T0 + HOUR)[0].stopWhy, "等的结果出来了");
  assert.equal(watchesView(T0 + 50 * HOUR).length, 0, "已停且最新进展超过 48 小时不再挂在控制台");

  fresh();
  const nonFinalJudge: JudgeChat = async (r) => (r.system === WATCH_PLAN_SYSTEM ? plan({}) : news({ final: false }));
  await watchTick(deps({ judge: nonFinalJudge }).d, T0);
  await watchTick(deps({ judge: nonFinalJudge, lines: [{ at: T0, text: "读书会改到周四晚上", source: "群" }] }).d, T0 + HOUR);
  assert.equal(watchesView(T0 + HOUR).length, 1);
  assert.equal(stopWatch(activeWatches()[0].id), true);
  assert.equal(watchesView(T0 + HOUR).length, 0, "主人主动说不用盯了应立即收起");

  fresh();
  await watchTick(deps().d, T0);
  await watchTick(deps({ openTodos: () => [] }).d, T0 + HOUR);
  assert.equal(activeWatches().length, 0, "待办结了");

  fresh();
  const todo = () => [{ id: 2, what: "周五考试", dueAt: new Date(T0 + HOUR).toISOString() }];
  await watchTick(deps({ openTodos: todo }).d, T0);
  assert.equal(activeWatches().length, 1);
  await watchTick(deps({ openTodos: todo }).d, T0 + HOUR + 25 * HOUR);
  assert.equal(activeWatches().length, 0, "过了点再留一天");
});

test("👀 网页：只搜公开的事；一天有上限；旧闻不说；搜挂了也算一次", async () => {
  fresh();
  let searches = 0;
  const judge: JudgeChat = async (r) => (r.system === WATCH_PLAN_SYSTEM ? plan({ public: true, query: "四级报名时间", keywords: [] }) : news({ quote: "2026 年报名 5 月 20 日开始" }));
  const hit = { title: "公告", url: "https://example.edu/a", snippet: "2026 年报名 5 月 20 日开始", site: "考试院", date: "2026-05-09" };
  const { d, recorded, said } = deps({ judge, search: async () => { searches++; return [hit]; } });
  await watchTick(d, T0);
  assert.equal(searches, 1);
  assert.equal(recorded[0].url, "https://example.edu/a");
  assert.equal(said.length, 1);

  fresh();
  const stale = deps({ judge, search: async () => [{ ...hit, date: "2024-05-09" }] });
  await watchTick(stale.d, T0);
  assert.equal(stale.said.length, 0, "旧闻不说");

  fresh();
  let n = 0;
  const many = deps({ judge, openTodos: () => Array.from({ length: 30 }, (_, i) => ({ id: i + 1, what: `事${i}`, dueAt: "" })), search: async () => { n++; throw new Error("断网"); } });
  for (let i = 0; i < 40; i++) await watchTick(many.d, T0 + i * 60_000);
  assert.equal(n, DAILY_SEARCH_CAP);
});

test("👀 模型出错不算查过：待办下趟再判，消息下趟再看", async () => {
  fresh();
  let plans = 0;
  await watchTick(deps({ judge: async () => { plans++; throw new Error("断网"); } }).d, T0);
  assert.equal(activeWatches().length, 0);
  await watchTick(deps().d, T0 + 60_000);
  assert.equal(activeWatches().length, 1);
  assert.equal(plans, 1);
  const lines = [{ at: T0, text: "读书会改到周四晚上", source: "群" }];
  await watchTick(deps({ lines, judge: async () => { throw new Error("断网"); } }).d, T0 + 2 * HOUR);
  const { d, said } = deps({ lines, judge: async () => news({}) });
  await watchTick(d, T0 + 2 * HOUR + 60_000);
  assert.equal(said.length, 1);
});

test("👀 口头：说了哪件停哪件；只盯一件就停这件；好几件说不清就问；不是这句话不动", async () => {
  fresh();
  const two = () => [{ id: 1, what: "周五去读书会", dueAt: "" }, { id: 2, what: "等四级报名", dueAt: "" }];
  const judge: JudgeChat = async (r) => plan({ keywords: [r.user.includes("读书会") ? "读书会" : "四级"] });
  await watchTick(deps({ judge, openTodos: two }).d, T0);
  assert.equal(activeWatches().length, 2);
  assert.equal(stopWatchBySay("今天天气不错"), null);
  assert.equal(watchSayLine("今天天气不错"), "");
  assert.match(watchSayLine("你在盯什么"), /周五去读书会.*等四级报名/);
  assert.match(watchSayLine("别盯了"), /问他是哪件/);
  assert.equal(activeWatches().length, 2);
  assert.match(watchSayLine("四级不用盯了"), /已经不再盯「等四级报名」/);
  assert.equal(activeWatches().length, 1);
  assert.equal(stopWatchBySay("别盯了")?.length, 1);
  assert.match(watchSayLine("你在盯什么"), /什么都没在盯/);
});

test("👀 明说要盯：要有「帮我」，别的句子不算", () => {
  assert.equal(watchAskOf("帮我盯着今年四级报名什么时候开始"), "今年四级报名什么时候开始");
  assert.equal(watchAskOf("你帮我留意一下读书会的通知吧。"), "读书会的通知");
  assert.equal(watchAskOf("盯一下四级报名"), "四级报名");
  assert.equal(watchAskOf("盯着屏幕好累"), null);
  assert.equal(watchAskOf("他一直盯着我看"), null);
  assert.equal(watchAskOf("别盯了"), null);
});

test("👀 控制台点一下就停", async () => {
  fresh();
  await watchTick(deps().d, T0);
  assert.equal(stopWatch(activeWatches()[0].id), true);
  assert.equal(activeWatches().length, 0);
  assert.equal(stopWatch("没有这个"), false);
});

test("👀 待办误关后点恢复：因「待办已经结了」联动停掉的盯守自动恢复；手动停或已过期的不恢复（2026-12-07 回归）", async () => {
  fresh();
  const changed1 = await watchTick(deps().d, T0);
  assert.equal(changed1, true);
  assert.equal(activeWatches().length, 1);
  const changed2 = await watchTick(deps({ openTodos: () => [] }).d, T0 + HOUR);
  assert.equal(changed2, true);
  assert.equal(activeWatches().length, 0);
  assert.equal(reopenWatchForTodo(1, T0 + 2 * HOUR), true);
  assert.equal(activeWatches().length, 1);
  assert.equal(activeWatches()[0].stopWhy, undefined);

  assert.equal(stopWatch(activeWatches()[0].id), true);
  assert.equal(reopenWatchForTodo(1, T0 + 3 * HOUR), false);
  assert.equal(activeWatches().length, 0);
  assert.match(WATCH_PLAN_SYSTEM, /分清谁要交东西/);
});

test("🔁 重复待办合并时同步迁移盯守与 todoTasks 绑定，避免旧待办作废后孤儿化", async () => {
  fresh();
  const { _resetTodoTasksForTest, markTodoTask, todoTaskOf, transferTodoTask } = await import("../appTasks/todoTasks");
  const taskFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sl-tt-")), "todo-tasks.json");
  _resetTodoTasksForTest(taskFile);
  try {
    await watchTick(deps({ openTodos: () => [{ id: 10, what: "周五去读书会", dueAt: "" }] }).d, T0);
    assert.equal(activeWatches()[0]?.todoId, 10);
    assert.equal(transferWatchTodo(10, 2), true);
    assert.equal(activeWatches()[0]?.todoId, 2);
    assert.equal(activeWatches()[0]?.id, "watch:2");

    markTodoTask(10, { folder: "C:\\Tasks\\demo", agent: "dsh", at: T0 });
    assert.equal(transferTodoTask(10, 2), true);
    assert.equal(todoTaskOf(10), null);
    assert.equal(todoTaskOf(2)?.folder, "C:\\Tasks\\demo");
  } finally {
    _resetTodoTasksForTest(null);
  }
});

test("👀 长线待办：喂入来源线索、精炼后支持重评、控制台一键手动开启盯守", async () => {
  fresh();
  const { extractWatchKeywords, requeueWatchForTodo, startWatchForTodo } = await import("./watch");
  let seenUser = "";
  let calls = 0;
  const judge: JudgeChat = async (r) => {
    calls++;
    seenUser = r.user;
    return calls === 1 ? JSON.stringify({ watch: false }) : plan({ keywords: ["蓝鲸项目", "汇报"] });
  };
  await watchTick(deps({
    judge,
    openTodos: () => [{ id: 88, what: "下周做汇报", dueAt: "", originNote: "微信原话（微信·蓝鲸项目群）：下周定顺序，先等素材" }],
  }).d, T0);
  assert.match(seenUser, /来源线索：.*蓝鲸项目群/, "评估要不要盯时应带上 originNote 线索");
  assert.equal(activeWatches().length, 0);

  assert.equal(requeueWatchForTodo(88), true);
  await watchTick(deps({
    judge,
    openTodos: () => [{ id: 88, what: "蓝鲸项目下周汇报（等定顺序与素材）", dueAt: "", originNote: "微信原话（微信·蓝鲸项目群）" }],
  }).d, T0 + 60_000);
  assert.equal(calls, 2);
  assert.equal(activeWatches().length, 1);

  assert.equal(stopWatch(activeWatches()[0].id), true);
  assert.equal(requeueWatchForTodo(88), false, "主人手动停过的不再自动重评");
  const manual = startWatchForTodo({ id: 88, what: "蓝鲸项目下周汇报", originNote: "微信原话（微信·蓝鲸项目群）" }, T0 + 120_000);
  assert.equal(manual.state, "active");
  assert.equal(activeWatches().length, 1);

  const w2 = startWatchForTodo({ id: 99, what: "对接星火客户：拍好素材发来剪辑", originNote: "微信原话（微信·星火对接群）" }, T0 + 120_000);
  assert.equal(w2.state, "active");
  assert.ok(extractWatchKeywords(w2.what, "微信原话（微信·星火对接群）").length >= 2);
  assert.match(WATCH_PLAN_SYSTEM, /跨多天/);
});

test("🔄 阶段性待办结项后，一直盯转入下一阶段独立续航（standalone=true 不因原待办关闭而停，可继续守候派单）", async () => {
  fresh();
  const { transitionWatchToNextStage } = await import("./watch");
  await watchTick(deps({
    judge: async () => plan({ keywords: ["星火客户", "试剪"] }),
    openTodos: () => [{ id: 130, what: "对接星火客户交试剪作品并报价", dueAt: "" }],
  }).d, T0);
  assert.equal(activeWatches().length, 1);

  const evolved = transitionWatchToNextStage({
    todoId: 130,
    what: "对接星火客户：等待下一次派单命令",
    lookFor: "对方发来正式派单、新素材网盘或下阶段排期",
    keywords: ["星火客户", "派单", "素材"],
    ttlDays: 45,
    now: T0 + 60_000,
  });
  assert.equal(evolved.standalone, true);
  assert.equal(evolved.state, "active");
  assert.deepEqual(evolved.keywords, ["星火客户", "派单", "素材"]);

  const recorded: string[] = [];
  const notified: string[] = [];
  await watchTick(deps({
    openTodos: () => [],
    localLines: () => [{ at: T0 + 40 * 60_000, text: "星火客户：新素材网盘发你了，开始正式派单", source: "微信·星火客户" }],
    judge: async () => JSON.stringify({ news: true, what: "星火客户开始正式派单并发来新素材", quote: "新素材网盘发你了，开始正式派单", final: false }),
    record: (w, n) => recorded.push(`${w.standalone ? "standalone" : "bound"}:${n.what}`),
    notify: (t) => { notified.push(t); return true; },
  }).d, T0 + 45 * 60_000);
  assert.equal(activeWatches().length, 1, "原待办结项后独立续航盯守不应被自动停掉");
  assert.equal(recorded.length, 1);
  assert.ok(recorded[0].startsWith("standalone:"));
  assert.equal(notified.length, 1);
});

test("🧹 stopWatchForClosedTodo 立即停掉已结待办盯守，不影响独立续航；pruneWatches 清理旧停用项", async () => {
  fresh();
  const { pruneWatches, stopWatchForClosedTodo } = await import("./watch");
  await watchTick(deps({ openTodos: () => [{ id: 55, what: "周五交报告", dueAt: "" }] }).d, T0);
  assert.equal(activeWatches().length, 1);
  assert.equal(stopWatchForClosedTodo(55, "done"), true);
  assert.equal(activeWatches().length, 0);
  assert.equal(pruneWatches(T0 + 10 * 86_400_000), 1, "超期且无近期新消息的已停用盯守应自动清理");
});

test("🔄 待办标题改定或精炼后，一直盯立刻同步标题并淘汰错误关键词，下一轮重算 lookFor 且保留旧进展", async () => {
  fresh();
  const { syncWatchWithTodo } = await import("./watch");
  let planCalls = 0;
  await watchTick(deps({
    judge: async () => {
      planCalls++;
      return plan({
        lookFor: "错误人名是否回复收到材料",
        keywords: ["PPT", "错误人名", "讲稿"],
      });
    },
    openTodos: () => [{ id: 144, what: "周六把PPT和讲稿发给错误人名", dueAt: "" }],
  }).d, T0);
  assert.equal(planCalls, 1);
  assert.equal(activeWatches()[0].what, "周六把PPT和讲稿发给错误人名");

  const synced = syncWatchWithTodo({
    id: 144,
    what: "周六把合规汇报的PPT和讲稿发到群里",
    originNote: "会上原话（手机随身听）：周六白天我把 p p t 和讲稿发群里",
  }, T0 + 10_000);
  assert.equal(synced, true);
  const afterSync = activeWatches()[0];
  assert.equal(afterSync.what, "周六把合规汇报的PPT和讲稿发到群里");
  assert.ok(!afterSync.keywords.includes("错误人名"), "错误旧关键词必须被淘汰");
  assert.equal(afterSync.needsReplan, true);

  let seenPlanUser = "";
  await watchTick(deps({
    judge: async (r) => {
      planCalls++;
      seenPlanUser = r.user;
      return plan({
        lookFor: "课程群内是否对周六发出的汇报PPT和讲稿提出修改意见或时间变动",
        keywords: ["合规汇报", "PPT", "讲稿"],
      });
    },
    openTodos: () => [{ id: 144, what: "周六把合规汇报的PPT和讲稿发到群里", dueAt: "" }],
  }).d, T0 + 60_000);
  assert.equal(planCalls, 2);
  assert.match(seenPlanUser, /合规汇报/);
  const replanned = activeWatches()[0];
  assert.equal(replanned.lookFor, "课程群内是否对周六发出的汇报PPT和讲稿提出修改意见或时间变动");
  assert.deepEqual(replanned.keywords, ["合规汇报", "PPT", "讲稿"]);
  assert.equal(replanned.needsReplan, undefined);
});

test("⏱ 过点后的在盯待办不会每分钟无限往后推 until 或反复触发同步", async () => {
  fresh();
  const { syncWatchWithTodo } = await import("./watch");
  const dueIso = new Date(T0 + 30 * 60_000).toISOString();
  await watchTick(deps({
    judge: async () => plan({ lookFor: "时间地点是否变动", keywords: ["协同会", "会场"] }),
    openTodos: () => [{ id: 155, what: "8:00到星海酒店参加协同会", dueAt: dueIso }],
  }).d, T0);
  const w0 = activeWatches()[0];
  assert.ok(w0);
  const initialUntil = w0.until;

  assert.equal(syncWatchWithTodo({ id: 155, what: "8:00到星海酒店参加协同会", dueAt: dueIso }, T0 + 40 * 60_000), false);
  assert.equal(syncWatchWithTodo({ id: 155, what: "8:00到星海酒店参加协同会", dueAt: dueIso }, T0 + 50 * 60_000), false);
  assert.equal(activeWatches()[0].until, initialUntil);
});
