import assert from "node:assert/strict";
import { test } from "node:test";
import type { JudgeChat } from "./judge/JudgeChat";
import { SAME_TODO_SYSTEM, distinctAttributedRequesterConflict, distinctCourseActivityConflict, distinctCourseNameConflict, distinctDivisionSlotConflict, distinctMilestoneObligationConflict, distinctRequesterConflict, distinctTimeWindowConflict, findSameTodo, fromNote, listSame, parseSame, pickSame, planPicks, sameTodoUser, topSimilar, type PoolRef, type TodoForSame } from "./todoSame";

function fakeJudge(same: (fresh: string, cand: string) => boolean, calls: string[] = []): JudgeChat {
  return async ({ user }) => {
    const [head, tail] = user.split("新来的：");
    const fresh = /做什么：([^｜\n]+)/.exec(tail)?.[1] ?? "";
    const cands = [...head.matchAll(/^\d+\. 做什么：([^｜\n]+)/gm)].map((m) => m[1]);
    calls.push(`${fresh}?${cands.join("/")}`);
    const k = cands.findIndex((c) => same(fresh, c));
    return JSON.stringify({ same: k + 1 });
  };
}
const SAME_PAIRS = [["周六下午去球馆打球", "周六去球馆"], ["周日七点读书会", "读书会在三楼活动室"]];
const isSame = (a: string, b: string) => SAME_PAIRS.some(([x, y]) => (a === x && b === y) || (a === y && b === x));

test("🔁 解析：编号在范围里才算，坏 JSON / 越界 / 0 都是「不是同一件事」", () => {
  assert.equal(parseSame('{"same": 2}', 3), 2);
  assert.equal(parseSame('{"same": 0}', 3), 0);
  assert.equal(parseSame('{"same": 5}', 3), 0);
  assert.equal(parseSame('前面有字 "same": 1 后面也有', 3), 1);
  assert.equal(parseSame("看不懂", 3), 0);
});

test("🔁 拼给模型的：已有的从 1 编号，带到点和原话；新来的单独一段", () => {
  const u = sameTodoUser({ what: "交读书笔记", quote: "记得周五前交读书笔记", from: "微信·阿木" },
    [{ what: "周五交读书笔记", dueAt: "2026-11-06T10:00:00+08:00" }]);
  assert.match(u, /^他已经挂着的：\n1\. 做什么：周五交读书笔记｜到点：11月6日 10:00/);
  assert.match(u, /新来的：\n做什么：交读书笔记｜原话（微信·阿木）：记得周五前交读书笔记$/);
});

test("🔁 出处 + 原话从 origin_note 里拆出来（渠道无关）；并过的（第二行起）不算", () => {
  assert.deepEqual(fromNote("微信原话（微信·阿木，2026/10/29 13:59，叫到他）：周五交笔记\n又提到：…"), { from: "微信·阿木", quote: "周五交笔记", said: "10月29日 13:59" });
  assert.deepEqual(fromNote("邮件主题和摘要（Gmail·教务通知，2026/12/01 09:30，已确认的邮件请求）：请提交实验报告"), { from: "Gmail·教务通知", quote: "请提交实验报告", said: "12月1日 09:30" });
  assert.deepEqual(fromNote("一直听原话（一直听·教室，2026/12/02 10:15，叫到你）：下周交作业"), { from: "一直听·教室", quote: "下周交作业", said: "12月2日 10:15" });
  assert.deepEqual(fromNote("飞书原话（飞书群「星图项目组」，2026/12/10 14:20，叫到你）：周五发接口文档"), { from: "飞书群「星图项目组」", quote: "周五发接口文档", said: "12月10日 14:20" });
  assert.deepEqual(fromNote("他 11-05 说的：课表第15周是期末考试"), { quote: "课表第15周是期末考试" });
  assert.deepEqual(fromNote("从课表图片里读的日程"), { quote: "从课表图片里读的日程" });
  assert.deepEqual(fromNote("提醒我明天带伞"), { quote: "提醒我明天带伞" });
});

test("🔁 候选按字面挑最像的 3 条（只挑候选，不下结论）", () => {
  const pool: TodoForSame[] = ["买牛奶", "周六去球馆", "交读书笔记", "周六下午去超市", "修自行车"].map((what) => ({ what }));
  const idx = topSimilar({ what: "周六下午去球馆打球" }, pool);
  assert.equal(idx.length, 3);
  assert.ok(idx.includes(1), "真是同一件事的那条进了候选");
  assert.equal(pool[idx[0]].what, "周六下午去超市", "字面最像的反而是另一件事 —— 所以字面只挑候选，是不是同一件事留给判断");
});

test("🔁 一对一问：候选里有同一件事 → 返回它；都不是 → -1；判断器出错 → null（出错不当成「不是」）", async () => {
  const pool: TodoForSame[] = [{ what: "周六去球馆" }, { what: "周六下午去超市" }];
  const calls: string[] = [];
  assert.equal(await pickSame({ what: "周六下午去球馆打球" }, pool, fakeJudge(isSame, calls)), 0);
  assert.ok(calls.every((c) => c.split("/").length === 1), "每次只给一条候选");
  assert.equal(await pickSame({ what: "修自行车" }, pool, fakeJudge(isSame)), -1);
  const broken: JudgeChat = async () => { throw new Error("本机模型没开"); };
  assert.equal(await pickSame({ what: "修自行车" }, pool, broken), null);
  assert.equal(await findSameTodo({ what: "修自行车" }, pool, broken), -1, "记待办那条路：出错就照常记");
});

test("🔁 一批问他之前：跟待办同一件事 → 并进待办；跟还没答的同一件事 → 不再问；这批里重复的 → 合成一条（原话并起来）", async () => {
  const pool: (TodoForSame & { ref: PoolRef })[] = [
    { what: "周六去球馆", ref: { kind: "todo", id: 41 } },
    { what: "借三号教室", ref: { kind: "offer" } },
  ];
  const picks = [
    { what: "周六下午去球馆打球", quote: "周六下午球馆见", mine: true },
    { what: "三号教室借一下", quote: "你去借下三号教室", mine: true },
    { what: "周日七点读书会", quote: "周日七点读书会别忘了", mine: true },
    { what: "读书会在三楼活动室", quote: "地方在三楼活动室", mine: true, when: "周日七点" },
    { what: "给猫买粮", quote: "猫粮没了", mine: true },
  ];
  const sameish = (a: string, b: string) => isSame(a, b) || (a.includes("三号教室") && b.includes("三号教室"));
  const plan = await planPicks(picks, pool, (f, p) => pickSame(f, p, fakeJudge(sameish)));
  assert.deepEqual(plan.toTodo.map((x) => [x.pick.what, x.id]), [["周六下午去球馆打球", 41]]);
  assert.deepEqual(plan.dropped.map((x) => x.what), ["借三号教室"]);
  assert.deepEqual(plan.kept.map((p) => p.what), ["周日七点读书会", "给猫买粮"]);
  assert.equal(plan.kept[0].quote, "周日七点读书会别忘了；地方在三楼活动室", "地点那条并进来了，原话都在");
  assert.equal(plan.kept[0].when, "周日七点", "前一条没时间、后一条有 → 带上");
});

test("🔁 判断器出错：一条都不并，全部照常问（宁可多问不可乱并）", async () => {
  const broken: JudgeChat = async () => { throw new Error("超时"); };
  const plan = await planPicks([{ what: "周六下午去球馆打球", quote: "周六见", mine: true }], [{ what: "周六去球馆", ref: { kind: "todo", id: 1 } }], (f, p) => pickSame(f, p, broken));
  assert.equal(plan.kept.length, 1);
  assert.equal(plan.toTodo.length, 0);
});

test("🔁 一次给一串（云端那条）：只问一次，答的编号对回原来那份里的位置；出错回 null", async () => {
  const pool: TodoForSame[] = ["修自行车", "买牛奶", "周六下午去超市", "周六去球馆", "交读书笔记"].map((what) => ({ what }));
  const calls: string[] = [];
  const k = await listSame({ what: "周六下午去球馆打球" }, pool, fakeJudge(isSame, calls));
  assert.equal(calls.length, 1, "一条只问一次");
  assert.equal(pool[k ?? -1]?.what, "周六去球馆", "候选按字面重排过，编号也得对回原来那份");
  assert.equal(await listSame({ what: "给猫买粮" }, pool, fakeJudge(isSame)), -1);
  assert.equal(await listSame({ what: "给猫买粮" }, pool, async () => { throw new Error("断网"); }), null);
});

test("🔁 同一段聊天（手机截图 + 聊天记录）：一定排进候选、提示里标出来、规则写明算同一件事（例子是编的）", async () => {
  const { sameChatAs } = await import("./todoMerge");
  const shot = { what: "去问小周读书会报名的事", quote: "阿木，读书会报名的事问一下小周，别错过了", from: "手机截图" };
  const chat = "王老师：阿木，读书会报名的事问一下小周，别错过了\n王老师：周五截止\n我（主人自己）：收到";
  assert.equal(sameChatAs("微信·王老师", chat, shot), true, "截图的原话出现在聊天原文里");
  assert.equal(sameChatAs("手机截图", chat, shot), false, "两边都是截图不算");
  assert.equal(sameChatAs("微信·王老师", "王老师：周五截止", shot), false, "原话对不上");
  assert.equal(sameChatAs("手机截图", "截图读出的字：王老师：周五前把报名表交了吧", { what: "周五前交报名表", quote: "周五前把报名表交了吧", from: "微信·王老师" }), true, "反过来：先有聊天那条、后来截图");
  const pool: TodoForSame[] = [{ what: "买牙膏", quote: "牙膏没了记得买" }, { ...shot, sameChat: true }];
  assert.equal(topSimilar({ what: "周五前完成报名", quote: "周五截止" }, pool, 1)[0], 1, "字面不像也排第一");
  assert.match(sameTodoUser({ what: "周五前完成报名", quote: "周五截止", from: "微信·王老师" }, [pool[1]]), /跟新来的那条是同一段聊天/);

  assert.match((await import("./todoSame")).SAME_CHAT_SYSTEM, /同一项事情/);
});

test("🔁 同一段聊天的那一对单独换问法问：判是就并；判不是再走老问法（例子是编的）", async () => {
  const pool: TodoForSame[] = [{ what: "买牙膏", quote: "牙膏没了" }, { what: "去问小周报名的事", quote: "报名的事问一下小周", from: "手机截图", sameChat: true }];
  const asked: string[] = [];
  const judge = async (req: { system: string; user: string }) => { asked.push(req.system.slice(0, 8)); return req.system.includes("被读了两遍") ? '{"same": true}' : '{"same": 0}'; };
  assert.equal(await pickSame({ what: "周五前完成报名", quote: "周五截止" }, pool, judge as never), 1);
  assert.equal(await listSame({ what: "周五前完成报名", quote: "周五截止" }, pool, judge as never), 1);
  const no = async (req: { system: string }) => (req.system.includes("被读了两遍") ? '{"same": false}' : '{"same": 0}');
  assert.equal(await pickSame({ what: "周五前完成报名", quote: "周五截止" }, pool, no as never), -1);
});

test("⏰ 只说了日子的：给模型看「哪天（没说几点）」，不给默认补的假钟点；比的时候带上算好的日子", async () => {
  const at = "2026-12-02T01:00:00.000Z";
  const u = sameTodoUser({ what: "后天去实验室开组会", dueAt: at, dayOnly: true }, [{ what: "14:00 到 305 开组会", dueAt: "2026-12-02T06:00:00.000Z" }]);
  assert.match(u, /哪天：12月2日（没说几点）/);
  assert.doesNotMatch(u.split("新来的")[1], /09:00/);
  assert.match(u, /到点：12月2日 14:00/);
  const seen: TodoForSame[] = [];
  await planPicks([{ what: "后天去实验室开组会", quote: "后天开会", mine: true, dueAt: at, dayOnly: true }], [{ what: "14:00 到 305 开组会", ref: { kind: "todo", id: 1 } }],
    async (f) => { seen.push(f); return -1; });
  assert.equal(seen[0].dueAt, at);
  assert.equal(seen[0].dayOnly, true);
});

test("⏰ 两边都写上「说的时候」：挂着的从原话说明里取回来，新来的用这句自己的时刻", async () => {
  assert.equal(fromNote("会上原话（手机随身听，2026/12/1 9:05，叫到你）：那天要过去一趟").said, "12月1日 09:05");
  assert.equal(fromNote("会上原话（会上，叫到你）：周三交").said, undefined, "没写时间就不编");
  const u = sameTodoUser({ what: "去实验室", said: "12月1日 20:30", quote: "到时候过去一趟" }, [{ what: "12月2日去305", said: "12月1日 18:00" }]);
  assert.match(u, /1\. 做什么：12月2日去305｜说的时候：12月1日 18:00/);
  assert.match(u, /新来的：\n做什么：去实验室｜说的时候：12月1日 20:30｜原话/);
  const seen: TodoForSame[] = [];
  await planPicks([{ what: "去实验室", quote: "到时候过去一趟", mine: true, atMs: Date.parse("2026-12-01T20:30:00+08:00") }], [{ what: "x", ref: { kind: "todo", id: 1 } }], async (f) => { seen.push(f); return -1; });
  assert.ok(seen[0].said?.endsWith("20:30"), seen[0].said);
});

test("🔁 判重复规则：同一个活动里另外要做的准备跟到场本身不是一件（2026-11-29 模拟：到场 vs 带讲义 原来 2/2 合错）", () => {
  assert.match(SAME_TODO_SYSTEM, /同一个活动里要另外做的准备（带东西、交材料、填表、交钱）跟到场本身 → 不是/);
  assert.match(SAME_TODO_SYSTEM, /一场活动拆成「几点」一条「在哪」一条 → 是同一件事/, "「几点 / 在哪」拆两条照旧算一件");
});

test("微信合并时仅补钟点沿用已记的日期，明确改日仍可覆盖", async () => {
  const { initMemory } = await import("./memory");
  const { initTodos, addTodo, closeTodo, listTodos, markAsked } = await import("./todos");
  const { keepNewChatPicks } = await import("./todoMerge");
  const { appAddDays, appTimeAt, appDayKey } = await import("./timezone");
  initMemory();
  initTodos();
  const base = appAddDays(Date.now(), 2);
  const said = appTimeAt(base, 20, 20);
  const next = appAddDays(said, 1);
  const iso = (day: number, h: number, m = 0) => new Date(appTimeAt(day, h, m)).toISOString();
  for (const [original, quote, expected, title] of [
    [iso(next, 7), "估计九点左右九点半那阵过去签到", iso(next, 9)],
    [iso(next, 12), "九点半开始", iso(next, 9, 30)],
    [iso(next, 12), "九点半开始", iso(next, 12), "中午十二点参加活动"],
    [iso(next, 12), "改到九点半参加", iso(next, 9, 30), "中午十二点参加活动"],
    [iso(next, 21), "改到八点半", iso(next, 20, 30)],
    [iso(next, 21), "上午八点半", iso(next, 8, 30)],
    [iso(next, 7), "改到今天晚上九点", iso(said, 21)],
  ]) {
    const what = title || "去现场登记";
    const id = addTodo({ what, origin: "extracted", discharge: "at_time", confidence: null, dueAt: original });
    assert.ok(id);
    try {
      markAsked(id);
      const kept = await keepNewChatPicks("测试", [{ what, quote, mine: true }], said, async (fresh, pool) => {
        if (!quote.includes("今天")) assert.equal(fresh.dueAt, undefined, "判重时不把发言当天当作期限");
        return pool.findIndex(t => t.what === what && t.dueAt === original);
      });
      assert.equal(kept.length, 0);
      const todo = listTodos(9999).find(t => t.id === id)!;
      assert.equal(todo.dueAt, expected, quote + appDayKey(said));
      if (original !== expected) assert.equal(todo.askedAt, "", "改期后能重新提醒");
    } finally { closeTodo(id, "dropped", "测试收尾"); }
  }
});

test("微信下文把活动顺延一小时，合并后保留新钟点和原待办的日期", async () => {
  const { initMemory } = await import("./memory");
  const { initTodos, addTodo, closeTodo, listTodos } = await import("./todos");
  const { dueFromQuote, shiftedWhen } = await import("./judge/todoJudge");
  const { keepNewChatPicks } = await import("./todoMerge");
  const { appAddDays, appTimeAt } = await import("./timezone");
  initMemory();
  initTodos();
  const said = appTimeAt(appAddDays(Date.now(), 1), 10);
  const next = appAddDays(said, 1);
  const what = "参加评审", quote = "评审定在15:30";
  const shift = shiftedWhen(what, quote, [quote, "往后推一小时"]);
  assert.ok(shift);
  const dueAt = dueFromQuote(shift.when, said, said);
  assert.ok(dueAt);
  const original = new Date(appTimeAt(next, 15, 30)).toISOString();
  const id = addTodo({ what, origin: "extracted", discharge: "at_time", confidence: null, dueAt: original });
  assert.ok(id);
  try {
    const kept = await keepNewChatPicks("测试", [{ ...shift, quote, mine: true, dueAt }], said,
      async (_, pool) => pool.findIndex(t => t.what === what && t.dueAt === original));
    assert.equal(kept.length, 0);
    assert.equal(listTodos(9999).find(t => t.id === id)?.dueAt, new Date(appTimeAt(next, 16, 30)).toISOString());
  } finally { closeTodo(id, "dropped", "测试收尾"); }
});

import { isSameContinuousThread } from "./todoSame";

test("🔁 同会话 45 分钟内续聊细化：识别连续对话并优先入候选，就地升级泛化待确认卡片", async () => {
  const a: TodoForSame = { what: "同事A叫下午一起打扫卫生", from: "微信·同事A", said: "12月11日 11:23", quote: "来一起打扫卫生" };
  const b: TodoForSame = { what: "同事A让去活动室擦剩下的玻璃", from: "微信·同事A", said: "12月11日 11:28", quote: "剩下点玻璃留给你擦" };
  const far: TodoForSame = { what: "同事A让整理资料", from: "微信·同事A", said: "12月11日 14:30", quote: "下午整理一下" };
  const other: TodoForSame = { what: "同事B让去活动室擦玻璃", from: "微信·同事B", said: "12月11日 11:28", quote: "帮我擦玻璃" };

  assert.equal(isSameContinuousThread(a, b), true);
  assert.equal(isSameContinuousThread(a, far), false);
  assert.equal(isSameContinuousThread(a, other), false);

  const ranked = topSimilar(b, [other, far, a], 2);
  assert.equal(ranked[0], 2, "同会话几分钟内续聊即便字面重合低也应排进首位候选");

  const { addChatTodoOffer, pendingOffers, answerOffer } = await import("./screenrec/offers");
  const { keepNewChatPicks } = await import("./todoMerge");
  const t1 = Date.now();
  const added = addChatTodoOffer("微信·测试同事", [{ what: "测试同事叫下午打扫卫生", quote: "下午一起打扫卫生吧", mine: true, atMs: t1 }], t1);
  assert.equal(added, 1);
  const offer = pendingOffers().find((o) => o.source === "微信·测试同事");
  assert.ok(offer);
  try {
    const kept = await keepNewChatPicks(
      "微信·测试同事",
      [{ what: "测试同事让去活动室擦剩下的玻璃", quote: "剩下点玻璃留给你擦", mine: true, atMs: t1 + 5 * 60_000 }],
      t1 + 5 * 60_000,
      async (fresh, pool) => {
        const hitIdx = pool.findIndex((p) => p.from === "微信·测试同事" && isSameContinuousThread(fresh, p));
        return hitIdx;
      },
    );
    assert.equal(kept.length, 0, "同会话细化应合并到现有待确认，不另弹第二张卡");
    const refreshed = pendingOffers().find((o) => o.id === offer!.id);
    assert.equal(refreshed?.items[0]?.title, "测试同事让去活动室擦剩下的玻璃", "应就地升级为更具体的细化标题");
    assert.match(refreshed?.items[0]?.text ?? "", /剩下点玻璃留给你擦/);
  } finally {
    answerOffer(offer!.id, [], "console");
  }
});

test("📚 课堂已记大作业 vs 学习平台作业通知：topSimilar 计入出处课程名，准确召回同一课程待办", () => {
  const existing: TodoForSame[] = [
    { what: "12.29 卫生政策汇报", from: "微信·同学A", quote: "准备第二章PPT" },
    { what: "下午去教务处签字", from: "微信·老师B", quote: "下午三点来签字" },
    {
      what: "完成AI大作业：爬数据建问答库并部署演示",
      from: "课堂纪要·智能程序设计1班",
      said: "12月14日 16:39",
      quote: "后面两次课一个个带笔记本展示作品",
    },
  ];
  const notifyFresh: TodoForSame = {
    what: "学习通：通知：作业：《智能程序设计》综合作业",
    from: "手机通知·学习通",
    said: "12月20日 19:58",
    quote: "通知：学习通知：作业:《智能程序设计》综合作业",
  };
  const ranked = topSimilar(notifyFresh, existing, 2);
  assert.equal(ranked[0], 2, "出处含相同课程名的已有大作业应排进首位候选");
});

test("🛡 同课程签到活动绝不并入大作业（但同课程作业通知与两场签到各自仍可正常判重）", async () => {
  const coursework: TodoForSame = {
    what: "完成AI大作业：爬数据建问答库并部署演示",
    from: "课堂纪要·智能程序设计1班",
    quote: "后面两次课一个个带笔记本展示作品",
  };
  const checkIn: TodoForSame = {
    what: "学习通：课程活动：你收到来自《智能程序设计》的签到活动",
    from: "手机通知·学习通",
    quote: "课程活动：你收到来自《智能程序设计》的签到活动",
  };
  const hwNotice: TodoForSame = {
    what: "学习通：通知：作业：《智能程序设计》综合作业",
    from: "手机通知·学习通",
    quote: "通知：学习通知：作业:《智能程序设计》综合作业",
  };
  const checkIn2: TodoForSame = {
    what: "快去智能程序设计签到",
    from: "微信群「课程群」",
    quote: "老师发签到了快点",
  };
  const presentationWithSign: TodoForSame = {
    what: "小组汇报并现场签到",
    from: "微信群「课程群」",
    quote: "明天汇报记得现场签到",
  };

  assert.equal(distinctCourseActivityConflict(checkIn, coursework), true, "纯签到 vs 大作业必须拦截");
  assert.equal(distinctCourseActivityConflict(coursework, checkIn), true, "反向同样拦截");
  assert.equal(distinctCourseActivityConflict(hwNotice, coursework), false, "同课程作业通知仍允许合并");
  assert.equal(distinctCourseActivityConflict(checkIn, checkIn2), false, "两条纯签到之间仍允许判重");
  assert.equal(distinctCourseActivityConflict(presentationWithSign, coursework), false, "含汇报的条目不被误判为纯签到");

  let judgeCalled = 0;
  const alwaysYes: JudgeChat = async () => { judgeCalled++; return '{"same": 1}'; };
  assert.equal(await listSame(checkIn, [coursework], alwaysYes), -1, "listSame 直接拦截，不送给模型误合");
  assert.equal(await pickSame(checkIn, [coursework], alwaysYes), -1, "pickSame 直接拦截，不送给模型误合");
  assert.equal(judgeCalled, 0, "硬守卫命中时不浪费模型调用");
  assert.equal(await listSame(hwNotice, [coursework], alwaysYes), 0, "同课程作业通知照常放行给模型合并");
});

test("🔁 跨会话转发截图/同原话 + 即时小卡统一去重：不重复建卡、自动校正一手来源、不误伤不同私聊托办人", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const {
    _setOffersFileForTest,
    addChatTodoOffer,
    answerOffer,
    isScreenshotLikeSource,
    pendingOffers,
    quotesMatchAcrossSources,
    shouldPromoteOfferSource,
  } = await import("./screenrec/offers");
  const { keepNewChatPicks, sameChatAs } = await import("./todoMerge");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-offers-dedup-"));
  const offersFile = path.join(tmpDir, "screenrec-offers.json");
  _setOffersFileForTest(offersFile);

  try {
    const t0 = Date.now();
    const ocrQuote = "10:14 / 赵建国 / 第8组，林同学到前排找我一下";
    const firstHandQuote = "赵建周：第8组，林同学到前排找我一下";
    assert.equal(isScreenshotLikeSource("微信群「闲聊小群」", ocrQuote), true, "HH:MM / 姓名 / ... OCR 截图原话应被识别为二手截图");
    assert.equal(quotesMatchAcrossSources(ocrQuote, firstHandQuote), true, "剥离时间戳与人名壳后核心原话一致");
    assert.equal(
      shouldPromoteOfferSource(
        { source: "微信群「闲聊小群」", text: ocrQuote },
        { source: "微信群「项目管理群」", quote: firstHandQuote },
      ),
      true,
      "一手文字群聊应把二手截图来源校正为一手来源",
    );
    assert.equal(
      sameChatAs("微信群「项目管理群」", `${firstHandQuote}\n其他人：好的`, {
        what: "到前排找赵建国说明情况",
        quote: ocrQuote,
        from: "微信群「闲聊小群」",
      }),
      true,
      "跨群转发截图/同原话也应命中 sameChatAs",
    );

    const n1 = addChatTodoOffer(
      "微信群「闲聊小群」",
      [{ what: "到前排找赵建国说明情况", quote: ocrQuote, mine: true, atMs: t0 }],
      t0,
      true,
      undefined,
      undefined,
      { immediate: true },
    );
    assert.equal(n1, 1);

    const n2 = addChatTodoOffer(
      "微信群「项目管理群」",
      [{ what: "10:14 到前排找赵建周（项目管理课现场）", quote: firstHandQuote, mine: true, atMs: t0 + 60_000 }],
      t0 + 60_000,
      true,
      undefined,
      undefined,
      { immediate: true },
    );
    assert.equal(n2, 0, "同原话跨群不得重复建第二张即时小卡");
    const active = pendingOffers();
    assert.equal(active.length, 1, "只保留 1 张待确认/即时卡片");
    assert.equal(active[0].source, "微信群「项目管理群」", "来源自动升级为一手文字群聊");
    assert.equal(active[0].items[0].title, "10:14 到前排找赵建周（项目管理课现场）", "标题自动校正为无 OCR 错字的一手说法");

    const keptReg = await keepNewChatPicks(
      "微信·赵助教",
      [{ what: "下课去前排找赵建周老师说明分组打分情况", quote: "下课记得去前排找赵老师说明一下打分情况", mine: true, atMs: t0 + 120_000 }],
      t0 + 120_000,
      async (_fresh, pool) => pool.findIndex((p) => p.from === "微信群「项目管理群」"),
    );
    assert.equal(keptReg.length, 0, "命中已有即时小卡后不应另建第二张常规卡");
    const promotedCard = pendingOffers().find((o) => o.id === active[0].id);
    assert.equal(promotedCard?.immediate, undefined, "被常规高优项命中后即时小卡应升级为常规待确认卡");
    assert.equal(promotedCard?.quiet, undefined);

    answerOffer(active[0].id, [], "console");
    assert.equal(pendingOffers().length, 0);
    const n3 = addChatTodoOffer(
      "微信群「年级通知群」",
      [{ what: "到前排找赵老师", quote: "转发：第8组，林同学到前排找我一下", mine: true, atMs: t0 + 300_000 }],
      t0 + 300_000,
      true,
      undefined,
      undefined,
      { immediate: true },
    );
    assert.equal(n3, 0, "刚点掉的同原话转发消息，迟到群聊不得再次弹出");

    const dm1 = addChatTodoOffer(
      "微信·林同学",
      [{ what: "帮林同学签到（若有签到表）", quote: "有签到表的话帮我签个到呀谢谢", mine: true, atMs: t0 + 400_000 }],
      t0 + 400_000,
    );
    const dm2 = addChatTodoOffer(
      "微信·陈同学",
      [{ what: "帮陈同学签到（若有签到表）", quote: "有签到表的话帮我签个到呀谢谢", mine: true, atMs: t0 + 410_000 }],
      t0 + 410_000,
    );
    assert.equal(dm1, 1);
    assert.equal(dm2, 1, "不同私聊好友各自托办的个人事务绝不误合并");
  } finally {
    _setOffersFileForTest(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("📅 多场次排班待办（不同日期+精确钟点）绝不在同批判重中被误合并成一条", async () => {
  const picks = [
    {
      what: "1月4日 14:00 期末巡考（男生宿舍H·大学语文）",
      quote: "[2026级] 大学语文 | 时间：1月4日14:00 - 16:00 | 男生宿舍H：林小橙",
      mine: true,
      dueAt: "2027-01-04T06:00:00.000Z",
      dayOnly: false,
    },
    {
      what: "1月6日 9:00 期末巡考（男生宿舍H·人工智能通识）",
      quote: "[2026级] 人工智能通识 | 时间：1月6日9:00 - 11:00 | 男生宿舍H：林小橙",
      mine: true,
      dueAt: "2027-01-06T01:00:00.000Z",
      dayOnly: false,
    },
  ];
  // 即使判重模型误判为同一条（返回 index 0），不同日期的精确排班场次也必须全部保留
  const plan = await planPicks(picks, [], async () => 0, "微信群「26级学生骨干群」");
  assert.equal(plan.kept.length, 2, "1月4日与1月6日两场巡考不得合并");
});

test("🛡 期末周相近事项防误合并铁律：不同课程、现场汇报 vs 文字版报告、互斥分工区间一律硬拦截", async () => {
  const alwaysSameJudge: JudgeChat = async () => '{"same": 1}';
  const mockTT = [
    { id: "c1", weekday: 2, start: "18:30", end: "20:50", course: "星图体制与政策1班", source: "手打" as const, createdAt: 1 },
    { id: "c2", weekday: 4, start: "13:30", end: "15:10", course: "星图技术评估1班", source: "手打" as const, createdAt: 1 },
    { id: "c3", weekday: 3, start: "09:55", end: "11:45", course: "行业法规实务1班", source: "手打" as const, createdAt: 1 },
  ];

  // 1) 不同课程（「星图技术评估」vs「星图体制与政策」）绝不合并
  const policyPres: TodoForSame = {
    what: "12.29星图体制与政策18组汇报：本人负责第二章上台",
    dueAt: "2026-12-29T10:30:00.000Z",
    from: "微信群「星图体制与政策18小组」",
  };
  const techEvalPpt: TodoForSame = {
    what: "星图技术评估汇报PPT：顺手帮队友生成一份",
    dueAt: "2026-12-29T11:14:00.000Z",
    from: "微信·队友甲",
  };
  assert.equal(distinctCourseNameConflict(techEvalPpt, policyPres, mockTT), true);
  assert.equal(await listSame(techEvalPpt, [policyPres], alwaysSameJudge, mockTT), -1);
  assert.equal(await pickSame(techEvalPpt, [policyPres], alwaysSameJudge, mockTT), -1);

  // 2) 同课但不同里程碑（12/30 课堂汇报手签 vs 1/8 提交文字版小论文报告）绝不合并
  const regPres: TodoForSame = {
    what: "行业法规21组汇报：PPT讲稿已发群，到场纸质手签",
    dueAt: "2026-12-30T01:55:00.000Z",
    from: "微信群「行业法规小组」",
  };
  const regPaper: TodoForSame = {
    what: "完成行业法规小组文字版报告（含PPT内容小论文）及纸质版，1月8日前提交",
    dueAt: "2027-01-08T15:59:00.000Z",
    from: "微信群「行业法规小组」",
  };
  assert.equal(distinctMilestoneObligationConflict(regPaper, regPres), true);
  assert.equal(await listSame(regPaper, [regPres], alwaysSameJudge, mockTT), -1);

  // 3) 同课互斥分工区间（第 1-3 部分 vs 第 7-9 部分）绝不合并；抽签改派仍允许合并
  const part13: TodoForSame = { what: "星图技术评估 1 班汇报：完成 PPT 第 1-3 部分及封面制作" };
  const part79: TodoForSame = { what: "完成星图技术评估 PPT 第 7-9 部分制作并上传群内" };
  assert.equal(distinctDivisionSlotConflict(part79, part13), true);
  assert.equal(await listSame(part79, [part13], alwaysSameJudge, mockTT), -1);

  const lotterySwap: TodoForSame = { what: "按抽签结果负责星图技术评估 PPT 第 1-3 部分", quote: "我抽中选项1，改为负责1-3部分" };
  const oldPart5: TodoForSame = { what: "星图技术评估 PPT 第 5 部分制作" };
  assert.equal(distinctDivisionSlotConflict(lotterySwap, oldPart5), false, "明确抽签改派允许合并升级");

  // 4) 四维一致性通用护栏：提出人/安排方不同、日期不同、或同日明确互不重叠时段（无改期词）一律硬拦截；同日补全空白时段或明确改期允许合并
  const dutyJan4Placeholder: TodoForSame = {
    what: "1月4日参加期末周学生助理执勤（26级组，考前30分钟到宿管处等候）",
    dueAt: "2027-01-04T00:30:00.000Z",
    from: "微信群「26级学生骨干群」",
  };
  const dutyJan4Concrete: TodoForSame = {
    what: "1月4日13:30到宿舍等候，14:00-16:00执勤B302/B310/B311/B313",
    quote: "1月4日 14:00 - 16:00 B302, B310, B311, B313 13:30 队友甲 林小橙",
    dueAt: "2027-01-04T05:30:00.000Z",
    from: "手机截图",
  };
  const dutyJan12Concrete: TodoForSame = {
    what: "1月12日8:30到宿舍等候，9:00-11:00巡考E302/E303/E304/E306",
    quote: "1月12日 9:00 - 11:00 E302, E303, E304, E306 8:30 队友乙 林小橙",
    dueAt: "2027-01-12T00:30:00.000Z",
    from: "手机截图",
  };
  const teacherAfternoonTask: TodoForSame = {
    what: "1月13日下午14-16点去B311帮忙值守（张老师安排）",
    dueAt: "2027-01-13T06:00:00.000Z",
    from: "微信·张老师",
  };
  const rosterMorningTask: TodoForSame = {
    what: "1月13日8:30到宿舍等候，9:00-11:00巡考B302/B310/B311/B313",
    quote: "1月13日 9:00 - 11:00 B302, B310, B311, B313 8:30 队友乙 林小橙",
    dueAt: "2027-01-13T00:30:00.000Z",
    from: "手机截图",
  };
  const sameDayReschedule: TodoForSame = {
    what: "1月13日上午9:00-11:00去B311帮忙值守（张老师安排）",
    quote: "张老师：原定14-16点改到上午9:00-11:00",
    dueAt: "2027-01-13T01:00:00.000Z",
    from: "微信·张老师",
  };
  assert.equal(distinctTimeWindowConflict(dutyJan12Concrete, dutyJan4Placeholder), true, "不同日期的排班场次不得并进旧场次");
  assert.equal(distinctTimeWindowConflict(dutyJan4Concrete, dutyJan4Placeholder), false, "同日旧条目原本无具体时段，允许补全细化时间");
  assert.equal(distinctAttributedRequesterConflict(rosterMorningTask, teacherAfternoonTask), true, "提出人/安排方不同（张老师安排 vs 他人名单截图）不得静默合并");
  assert.equal(distinctRequesterConflict(rosterMorningTask, teacherAfternoonTask), true, "统一提出人守卫同样拦截不同安排方");
  assert.equal(distinctTimeWindowConflict(rosterMorningTask, teacherAfternoonTask), true, "同日明确互不重叠时段（9:00-11:00 vs 下午14-16点）且无改期词不得静默合并");
  assert.equal(distinctAttributedRequesterConflict(sameDayReschedule, teacherAfternoonTask), false, "同一提出人允许合并");
  assert.equal(distinctTimeWindowConflict(sameDayReschedule, teacherAfternoonTask), false, "有明确改期词允许合并更新时间");
  assert.equal(await listSame(dutyJan12Concrete, [dutyJan4Placeholder], alwaysSameJudge, mockTT), -1);
  assert.equal(await listSame(rosterMorningTask, [dutyJan4Placeholder, teacherAfternoonTask], alwaysSameJudge, mockTT), -1);
  assert.equal(await listSame(dutyJan4Concrete, [dutyJan4Placeholder], alwaysSameJudge, mockTT), 0, "同日补全空白时段可命中旧条目升级");
});
