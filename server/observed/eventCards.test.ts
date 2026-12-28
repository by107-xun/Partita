import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { OwnerDecision } from "../ownerDecisions";
import type { TodoRow } from "../todos";
import { type EventCard, type CardSource, CARD_JOIN_SYSTEM, _setEventCardFile, absorbCard, applyGroups, cardAcronyms, cardChats, cardForAsk, cardLaneOf, cardWorth, chatNameOf, confirmJoins, setCardNotMine, eventCardById, followTargets, fromOtherMatter, isNoisyWalkmanEventTodo, matterOf, mergeCards, projectDirOf, collectSources, eventCardState, hostOf, isOwnAsk, parseCardGroups, runEventCards, sameChatMaterial, setCardMaterial, setCardVerdict, sharedAcronym, sharedDirect, sharedFiles, splitCardSource, uniqueQuotes } from "./eventCards";
import type { TimetableEntry } from "../schedule/logic";
import { type EventTodo, _setEventTodoFile, eventTodoState, setEventTodoMode } from "./eventTodos";
import { followMaterials } from "./materialsRun";
import { segmentOf, writeSegment } from "./segments";
import { closeObservedForTest, initObserved, recordObserved } from "./store";
import { folderForCard, syncCardFolder } from "../appTasks/fromOffer";
import { readHandoff } from "../appTasks/asks";

const NOW = Date.parse("2026-10-20T20:00:00+08:00");
const H = 3600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const ask = (over: Partial<OwnerDecision>): OwnerDecision => ({ at: iso(NOW - H), kind: "todo_offer", via: "console", choice: "yes", title: "交星图作业", from: "微信·小周", ...over });
const src = (key: string, said: CardSource["said"] = "yes", atMs = NOW - H): CardSource => ({ key, kind: "ask", title: key, quote: "", where: "微信·小周", atMs, said });
const card = (id: string, over: Partial<EventCard> = {}): EventCard => ({ id, title: id, needsMaterial: true, at: NOW - H, endAt: NOW - H, sources: [src(`${id}-句`)], removed: [], createdAt: NOW - H, ...over });
const mat = (segId: string) => ({ segId, atMs: NOW - 2 * H, where: "微信·小周", use: "当底稿", quote: `原话${segId}` });

test("来源：同一句问几次算一条取最后的回答；视频的、事件线「不是」的、太久以前的都不算", () => {
  const decisions = [
    ask({ choice: "no", at: iso(NOW - 5 * H) }), ask({ choice: "yes", at: iso(NOW - H), quote: "周二交" }),
    ask({ kind: "work_offer", title: undefined, ask: "要我查星图吗？", choice: "no" }),
    ask({ title: "看流星教程", from: "视频·某站" }),
    ask({ title: "太久了", at: iso(NOW - 20 * 86400_000) }),
    ask({ title: "让它先做的", origin: "event_todo" }),
    ask({ title: "只记不办", dryRun: true }),
    ask({ title: "早记进待办了", todoId: 7 }),
  ];
  const ev = (over: Partial<EventTodo>): EventTodo => ({ id: "e1", at: NOW - H, endAt: NOW - H, where: "随身听", segIds: [], userTodo: "准备星图汇报", appTask: null, quote: null, createdAt: NOW, ...over });
  const todo = (id: number, what: string): TodoRow => ({ id, what, dueAt: "", createdAt: iso(NOW - H), origin: "told", originNote: "", confidence: null, discharge: "on_say_done", state: "open", askedAt: "", leadMin: 0, remindedAt: "", closedAt: "", closedWhy: "" } as unknown as TodoRow);
  const got = collectSources(decisions, [ev({}), ev({ id: "e2", verdict: "no" })], [todo(7, "早记进待办了"), todo(8, "买望远镜")], NOW);
  assert.deepEqual(got.map((s) => s.key).sort(), ["ask:交星图作业", "ask:早记进待办了", "ask:要我查星图吗？", "event:e1", "todo:8"].sort());
  const one = got.find((s) => s.key === "ask:交星图作业")!;
  assert.equal(one.said, "yes");
  assert.equal(one.quote, "周二交");
});

test("合并的答案：答坏了不存；编号不存在的丢、重复的算第一组、漏掉的各自一组；两张已有的卡不并", () => {
  assert.equal(parseCardGroups("不是 JSON", 1, 2), null);
  const g = parseCardGroups(JSON.stringify({ groups: [
    { title: "星图作业", needs: true, items: ["已有1", "1", "9"] },
    { title: "别的", needs: false, items: ["1", "已有1", "已有7"] },
    { title: "只有已有的", items: ["已有2"] },
  ] }), 2, 3)!;
  assert.deepEqual(g.map((x) => [x.title, x.cardIdx, x.freshIdx]), [["星图作业", [0], [0]], ["", [], [1]], ["", [], [2]]]);

  const cards = [card("甲"), card("乙")];
  const fresh = [src("新一", "yes", NOW - 30 * 60_000), src("新二")];
  cards[0].direct = [mat("s1")];
  applyGroups(cards, fresh, [{ title: "甲事", needs: true, cardIdx: [0, 1], freshIdx: [0] }, { title: "丙事", needs: true, cardIdx: [], freshIdx: [1] }], NOW);
  assert.equal(cards.length, 3, "两张已有的不并，新开一张");
  assert.deepEqual(cards[0].sources.map((s) => s.key), ["甲-句", "新一"]);
  assert.equal(cards[0].direct, undefined, "又说起这件事：材料重新找");
  assert.equal(cards[1].sources.length, 1);
  assert.equal(cards[2].title, "丙事");
});

test("★ 并进已有的卡要再一对一问：说不是、答不上来的另开一张（同组拿出来的还在一起），说是的才并（2026-11-10）", async () => {
  const host = card("天文社汇报", { sources: [{ ...src("周二天文社汇报讲二十分钟"), where: "手机随身听" }], direct: [mat("s1")] });
  const fresh = [
    { ...src("天文社汇报加一页分工"), where: "微信群「天文社」" },
    { ...src("把问卷表发给小林"), where: "微信·小林", quote: "表发我一下" },
    { ...src("给小林的表加一列"), where: "微信·小林" },
  ];
  const users: string[] = [];
  const judge = async (req: { system: string; user: string }) => {
    users.push(req.user);
    if (req.user.includes("新的一条：天文社汇报加一页分工")) return JSON.stringify({ same: true });
    if (req.user.includes("新的一条：给小林的表加一列")) throw new Error("断了");
    return JSON.stringify({ same: false });
  };
  const g = await confirmJoins([{ title: "天文社汇报", needs: true, cardIdx: [0], freshIdx: [0, 1, 2] }, { title: "别的", needs: false, cardIdx: [], freshIdx: [] }], [host], fresh, judge as never);
  assert.deepEqual(g.map((x) => [x.cardIdx, x.freshIdx]), [[[0], [0]], [[], [1, 2]], [[], []]]);
  assert.equal(users.length, 3, "没要并进已有卡的组不问");
  assert.match(users[1], /卡：天文社汇报\n  说法：周二天文社汇报讲二十分钟（出处：手机随身听）\n  材料：当底稿/);
  assert.match(users[1], /新的一条：把问卷表发给小林（出处：微信·小林）\n  原话：表发我一下/);
});

test("哪些卡给他看：要用资料的；只问过一次又说不用的不看；问过两次说不用的还看（事还在）", () => {
  assert.equal(cardWorth(card("甲")), true);
  assert.equal(cardWorth(card("甲", { needsMaterial: false })), false);
  assert.equal(cardWorth(card("甲", { sources: [src("一", "no")] })), false);
  assert.equal(cardWorth(card("甲", { sources: [src("一", "no"), src("二", "no")] })), true);
});

test("★ 不是我的事 ≠ 合错了：收到最下面、能恢复，卡下面事件线那几条一起标；以前点的「不准」照他说的改成不是我的事（2026-11-10）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-notmine-"));
  const ev = (id: string): EventTodo => ({ id, at: NOW - H, endAt: NOW - H, where: "随身听", segIds: [], userTodo: "交社团会费", appTask: null, quote: null, createdAt: NOW });
  fs.writeFileSync(path.join(dir, "event-todos.json"), JSON.stringify({ mode: "cloud", todos: [ev("e1"), ev("e2")] }));
  const evSrc = (id: string): CardSource => ({ ...src(`event:${id}`), kind: "event", where: "随身听" });
  fs.writeFileSync(path.join(dir, "event-cards.json"), JSON.stringify({ cards: [
    card("旧不准", { verdict: "wrong", sources: [evSrc("e1")] }),
    card("好好的", { sources: [evSrc("e2"), src("二")] }),
  ], checked: [], runAt: 0, lastError: "" }));
  _setEventTodoFile(path.join(dir, "event-todos.json"));
  _setEventCardFile(path.join(dir, "event-cards.json"));
  try {
    const verdictOf = (id: string) => eventTodoState().todos.find((t) => t.id === id)?.verdict;
    let s = eventCardState();
    assert.deepEqual(s.cards.map((c) => c.id), ["好好的"]);
    assert.deepEqual(s.notMine.map((c) => [c.id, c.verdict]), [["旧不准", undefined]], "以前的「不准」改成不是我的事，准不准那栏清掉");
    assert.equal(verdictOf("e1"), "no", "卡下面事件线那条也标成不是我要做的");
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "event-cards.json"), "utf8")).notMineMoved, true, "只改一次");

    setCardNotMine("好好的", true, NOW);
    s = eventCardState();
    assert.deepEqual(s.cards, []);
    assert.equal(s.notMine.length, 2);
    assert.equal(verdictOf("e2"), "no");
    assert.deepEqual(followTargets(s.notMine.map((c) => ({ ...c, direct: [mat("s1")] })), NOW), [], "不是他的事：不再跟新内容");

    setCardNotMine("好好的", false, NOW);
    assert.deepEqual(eventCardState().cards.map((c) => c.id), ["好好的"], "恢复");
    assert.equal(verdictOf("e2"), undefined);
    setCardVerdict("好好的", "wrong");
    assert.deepEqual(eventCardState().cards.map((c) => [c.id, c.verdict]), [["好好的", "wrong"]], "现在点「合错了」就只是合错了，还在页面上");
  } finally { _setEventCardFile(null); _setEventTodoFile(null); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("并卡：来源和材料合起来，他去掉的不回来，「准不准」清掉重认", () => {
  const a = card("甲", { direct: [mat("s1"), mat("s2")], verdict: "right" });
  const b = card("乙", { direct: [mat("s2"), mat("s3")], removed: [mat("s1")], background: 2 });
  assert.deepEqual(sharedDirect(a, b).map((d) => d.segId), ["s2"]);
  absorbCard(a, b);
  assert.deepEqual(a.direct!.map((d) => d.segId), ["s2", "s3"]);
  assert.deepEqual(a.removed.map((d) => d.segId), ["s1"]);
  assert.equal(a.sources.length, 2);
  assert.equal(a.background, 2);
  assert.equal(a.verdict, undefined);

  const early = card("早", { at: NOW - 9 * H, direct: [mat("s1")] }), late = card("晚", { at: NOW - H, direct: [mat("s2"), mat("s3")] }), none = card("空", { at: NOW - 20 * H });
  assert.equal(hostOf(early, late).id, "早", "都有材料：留先说起的");
  assert.equal(hostOf(late, early).id, "早");
  assert.equal(hostOf(none, late).id, "晚", "只有一张有材料：留它");
});

test("同一句话只留一份；一句提问出自另一张卡材料所在的聊天算有联系（前后三天内、它自己没找到材料）", () => {
  const twice = uniqueQuotes([{ ...mat("s2"), atMs: NOW - H, quote: "星图 资料" }, { ...mat("s1"), atMs: NOW - 2 * H, quote: "星图资料" }]);
  assert.deepEqual(twice.map((d) => d.segId), ["s1"]);
  const asked = [{ ...src("问过"), quote: "小周：这周五之前把星图表交上来" }];
  assert.equal(isOwnAsk({ ...mat("s1"), quote: "把星图表交上来" }, asked), true, "就是提出这件事的那句");
  assert.equal(isOwnAsk({ ...mat("s1"), quote: "小周 发来文件：星图表.xlsx" }, asked), false);
  assert.equal(isOwnAsk({ ...mat("s1"), quote: "星图" }, asked), false, "太短不算");

  const span = card("星", { at: NOW - 2 * H, endAt: NOW - H });
  const far = { ...mat("s7"), where: "微信·阿杰", atMs: NOW + 8 * 86400_000 };
  assert.equal(fromOtherMatter(span, far), true, "别的聊天，隔了一周多");
  assert.equal(fromOtherMatter(span, { ...far, atMs: NOW + 2 * 86400_000 }), false, "隔得不久");
  assert.equal(fromOtherMatter(span, { ...far, where: "微信·小周" }), false, "这件事自己的聊天，隔再久也算它的");
  assert.equal(fromOtherMatter(span, { ...far, where: "手机截图·手机", atMs: NOW - 9 * 86400_000 }), true, "截图隔久了也算别的");
  assert.equal(chatNameOf("微信·小周"), "小周");
  assert.equal(chatNameOf("微信群「天文社」"), "天文社");
  assert.equal(chatNameOf("手机随身听"), "");
  const a = card("甲", { direct: [mat("s1")] });
  assert.equal(sameChatMaterial(a, card("乙"))?.segId, "s1");
  assert.equal(sameChatMaterial(a, card("丙", { sources: [{ ...src("远"), atMs: NOW - 5 * 86400_000 }] })), null, "隔太久不算");
  assert.equal(sameChatMaterial(a, card("丁", { sources: [{ ...src("别处"), where: "微信·阿杰" }] })), null);
  assert.equal(sameChatMaterial(a, card("戊", { direct: [mat("s9")] })), null, "自己有材料的看有没有同一份");
  assert.equal(sameChatMaterial(card("己", { direct: [{ ...mat("s1"), where: "手机截图·手机" }] }), card("庚", { sources: [{ ...src("截图"), where: "手机截图·手机" }] })), null, "手机截图不是一个聊天");
});

test("★★ 跑一遍：说法不同的两句靠挂上同一份文件并成一张；他去掉的材料再找也不挂回来；不是云端不跑（2026-11-05）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-card-"));
  closeObservedForTest();
  assert.ok(initObserved(path.join(dir, "observed.db")));
  _setEventCardFile(path.join(dir, "event-cards.json"));
  _setEventTodoFile(path.join(dir, "event-todos.json"));
  try {
    const put = (label: string, points: string[], at: number) => {
      const input = { channel: "chat" as const, points, sourceLabel: label, doing: `微信·${label}`, fromMs: at, toMs: at, groupId: `wx:${label}:${at}` };
      recordObserved(input);
      writeSegment(segmentOf(input));
    };
    put("小周", ["小周 发来文件：星图资料汇总.xlsx"], NOW - 7 * H);
    put("阿杰", ["阿杰：火锅吃不吃"], NOW - 6 * H);
    const decisions = [ask({ title: "周二星图课汇报", from: "手机随身听", at: iso(NOW - 3 * H) }), ask({ title: "改天文社那份表", from: "微信·小周", at: iso(NOW - 2 * H) }), ask({ title: "拿快递", from: "微信·阿杰", at: iso(NOW - H) })];
    const asked: string[] = [];
    const judge = async (req: { system: string; user: string }) => {
      if (req.system.includes("合成一组")) return JSON.stringify({ groups: [{ title: "星图课汇报", needs: true, items: ["1"] }, { title: "改表", needs: true, items: ["2"] }, { title: "拿快递", needs: false, items: ["3"] }] });
      if (req.system.includes("有点联系")) { asked.push(req.user); return JSON.stringify({ same: true }); }
      if (req.user.includes("星图资料汇总")) return JSON.stringify({ role: "direct", use: "当底稿", quote: "星图资料汇总.xlsx" });
      return JSON.stringify({ role: "no", use: "", quote: "" });
    };
    const attach = { ready: true, entries: [], embed: async () => new Float32Array([1, 0]) };

    assert.equal(await runEventCards(NOW, { judge: judge as never, decisions, eventTodos: [], todos: [], attach }), null, "事件线没选云端不跑");
    const r = await runEventCards(NOW, { judge: judge as never, decisions, eventTodos: [], todos: [], attach, force: true });
    assert.deepEqual(r, { fresh: 3, found: 2, merged: 1 });
    assert.equal(asked.length, 1, "一对一只问一次");
    let s = eventCardState();
    assert.equal(s.cards.length, 1);
    assert.equal(s.hidden, 1, "拿快递不用找材料，不放出来");
    const c = s.cards[0];
    assert.deepEqual(c.sources.map((x) => x.title).sort(), ["周二星图课汇报", "改天文社那份表"].sort());
    assert.deepEqual(c.direct!.map((d) => d.quote), ["星图资料汇总.xlsx"]);

    const again = await runEventCards(NOW + H, { judge: (async () => { throw new Error("不该问"); }) as never, decisions, eventTodos: [], todos: [], attach, force: true });
    assert.deepEqual(again, { fresh: 0, found: 0, merged: 0 });

    const seg = c.direct![0].segId;
    setCardMaterial(c.id, seg, false);
    s = eventCardState();
    assert.deepEqual(s.cards[0].direct, []);
    assert.equal(s.cards[0].removed.length, 1);
    setCardVerdict(c.id, "right");
    assert.equal(eventCardState().cards[0].verdict, "right");

    const more = [...decisions, ask({ title: "星图课汇报再提一次", at: iso(NOW + H) })];
    const judge2 = async (req: { system: string; user: string }) => (req.system.includes("合成一组") ? JSON.stringify({ groups: [{ title: "", needs: true, items: ["已有1", "1"] }] })
      : req.system === CARD_JOIN_SYSTEM ? JSON.stringify({ same: true }) : judge(req));
    await runEventCards(NOW + 2 * H, { judge: judge2 as never, decisions: more, eventTodos: [], todos: [], attach, force: true });
    assert.deepEqual(eventCardState().cards[0].direct, [], "去掉的不回来");

    setCardMaterial(c.id, seg, true);
    assert.equal(eventCardState().cards[0].direct!.length, 1);
    assert.equal(eventCardState().cards[0].removed.length, 0);

    const key = eventCardState().cards[0].sources.find((x) => x.title === "改天文社那份表")!.key;
    splitCardSource(c.id, key, NOW + 3 * H);
    s = eventCardState();
    assert.equal(s.cards.length, 2, "拆出去自己一张");
    assert.equal(s.cards.find((x) => x.id === c.id)!.sources.some((x) => x.key === key), false);

    const bad = await runEventCards(NOW + 4 * H, { judge: (async () => "坏的") as never, decisions: [...more, ask({ title: "全新的一件", at: iso(NOW + 3 * H) })], eventTodos: [], todos: [], attach, force: true });
    assert.equal(bad, null);
    assert.ok(eventCardState().lastError.includes("JSON"));
  } finally { _setEventCardFile(null); _setEventTodoFile(null); closeObservedForTest(); }
});

test("这件事自己的聊天里后来发的文件，说法对不上也会被看到（2026-11-05）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-follow-"));
  closeObservedForTest();
  assert.ok(initObserved(path.join(dir, "observed.db")));
  try {
    const put = (label: string, line: string, at: number) => {
      const input = { channel: "chat" as const, points: [line], sourceLabel: label, doing: `微信·${label}`, fromMs: at, toMs: at, groupId: `wx:${label}:${at}` };
      recordObserved(input);
      writeSegment(segmentOf(input));
    };
    for (let i = 0; i < 8; i++) put("天文社", `阿杰：今天第${i}次闲聊`, NOW + i * 60_000);
    put("天文社", "小周 发来文件：最终版.pptx", NOW - 60_000);
    const asked: string[] = [];
    const judge = async (req: { user: string }) => { asked.push(req.user); return /内容：[^\n]*最终版/.test(req.user) ? JSON.stringify({ role: "direct", use: "新版", quote: "最终版.pptx" }) : JSON.stringify({ role: "no", use: "", quote: "" }); };
    const attach = { ready: true, entries: [], embed: async () => new Float32Array([0, 1]) };
    const got = await followMaterials({ id: "c", title: "做第二部分", detail: "", atMs: NOW }, NOW - H, judge as never, NOW + H, new Set(), attach, ["天文社"]);
    assert.deepEqual(got?.map((d) => d.quote), ["最终版.pptx"]);
    assert.ok(asked.length <= 12, "一遍问得不多");
    assert.ok(asked.some((u) => u.includes("最终版")), "文件排在最前");
    assert.deepEqual(cardChats(card("甲", { sources: [{ ...src("一"), where: "微信群「天文社」" }, { ...src("二"), where: "手机随身听" }], direct: [{ ...mat("s1"), where: "微信·小周" }] })).sort(), ["天文社", "小周"].sort());
  } finally { closeObservedForTest(); }
});

test("看新内容：开工的先看，其余只看最近还在说、他没说不准的，最多 5 张", () => {
  const dm = { direct: [mat("s1")] };
  const old = card("旧", { ...dm, endAt: NOW - 9 * 86400_000 });
  const wrong = card("错", { ...dm, verdict: "wrong" });
  const task = card("工", { ...dm, endAt: NOW - 20 * 86400_000, task: { folder: "x", agent: "a", at: 1 } });
  const none = card("空");
  assert.deepEqual(followTargets([old, wrong, none, card("新", dm), task], NOW).map((c) => c.id), ["工", "新"]);
  assert.deepEqual(followTargets([card("新", dm), task], NOW, true).map((c) => c.id), ["工"], "只看开工的");
  assert.equal(followTargets(Array.from({ length: 8 }, (_, i) => card(String(i), dm)), NOW).length, 5);
});

test("★★ 去办带材料，开工后新来的也进文件夹：提问归进已有的卡；别的事的只列不当依据；放过的不再放（2026-11-05）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-go-"));
  closeObservedForTest();
  assert.ok(initObserved(path.join(dir, "observed.db")));
  _setEventCardFile(path.join(dir, "event-cards.json"));
  _setEventTodoFile(path.join(dir, "event-todos.json"));
  try {
    setEventTodoMode("cloud", NOW);
    const put = (label: string, points: string[], at: number) => {
      const input = { channel: "chat" as const, points, sourceLabel: label, doing: `微信·${label}`, fromMs: at, toMs: at, groupId: `wx:${label}:${at}` };
      recordObserved(input);
      writeSegment(segmentOf(input));
    };
    put("小周", ["小周 发来文件：星图资料汇总.xlsx"], NOW - 2 * H);
    put("阿杰", ["阿杰：老模板在这，天文社旧版.pptx"], NOW - 10 * 86400_000);
    const judge = async (req: { system: string; user: string }) => {
      if (req.system.includes("合成一组")) return JSON.stringify({ groups: [{ title: "星图课汇报", needs: true, items: ["1"] }] });
      if (req.user.includes("星图资料汇总")) return JSON.stringify({ role: "direct", use: "当底稿", quote: "星图资料汇总.xlsx" });
      if (req.user.includes("天文社旧版")) return JSON.stringify({ role: "direct", use: "老模板", quote: "天文社旧版.pptx" });
      if (req.user.includes("补充说明")) return JSON.stringify({ role: "direct", use: "新的要求", quote: "补充说明：周二改成周三讲" });
      return JSON.stringify({ role: "no", use: "", quote: "" });
    };
    const attach = { ready: true, entries: [], embed: async () => new Float32Array([1, 0]) };
    const c = await cardForAsk({ ask: "要我起草星图汇报吗？", from: "手机随身听", at: NOW - H }, judge as never, NOW, attach);
    assert.ok(c);
    assert.deepEqual(c.direct!.map((d) => d.quote).sort(), ["天文社旧版.pptx", "星图资料汇总.xlsx"].sort());
    const m = matterOf(c);
    assert.deepEqual(m.direct.map((d) => d.quote), ["星图资料汇总.xlsx"]);
    assert.deepEqual(m.maybe.map((d) => d.quote), ["天文社旧版.pptx"], "别的聊天、隔了一周多");

    const again = await cardForAsk({ ask: "要我起草星图汇报吗？", from: "手机随身听", at: NOW - H }, (async () => { throw new Error("不该问"); }) as never, NOW, attach);
    assert.equal(again?.id, c.id, "已经在卡上：不再问");

    const root = path.join(dir, "out");
    fs.mkdirSync(root);
    const r = await folderForCard(c, NOW, root);
    const list = fs.readFileSync(path.join(r.folder, "素材", "素材清单.md"), "utf8");
    assert.match(list, /这件事的材料[\s\S]*星图资料汇总\.xlsx/);
    assert.match(list, /别的事里的，可能用得上[\s\S]*天文社旧版\.pptx/);
    assert.match(list, /找到的材料原文\.txt/);
    assert.ok(fs.readFileSync(path.join(r.folder, "素材", "找到的材料原文.txt"), "utf8").includes("星图资料汇总"));
    assert.ok(eventCardById(c.id)?.task);

    put("小林", ["小林：补充说明：周二改成周三讲"], NOW + H);
    const after = await runEventCards(NOW + 2 * H, { judge: judge as never, decisions: [], eventTodos: [], todos: [], attach, force: true });
    assert.ok(after);
    const card2 = eventCardById(c.id)!;
    assert.ok(card2.direct!.some((d) => d.quote.includes("周二改成周三讲")), "新内容归进已有的卡");
    assert.equal(card2.task?.newCount, 1);
    const later = fs.readFileSync(path.join(r.folder, "素材", "开工后新来的.txt"), "utf8");
    assert.match(later, /周二改成周三讲/);
    assert.match(readHandoff(r.folder), /又来了 1 样/);
    assert.equal(await syncCardFolder(card2, NOW + 3 * H), 0, "放过的不再放");
  } finally { _setEventCardFile(null); _setEventTodoFile(null); closeObservedForTest(); }
});

test("★★ 不同课表课程的条目硬拦截不并卡；同一场会议的分散卡靠共用文件 / 项目目录 / 活动代号合并，且手动拆开不再自动并回", async () => {
  const entries: TimetableEntry[] = [
    { id: "c1", course: "天文与观测1班", weekday: 2, start: "18:30", end: "20:10", teacher: "林风", source: "截图", createdAt: 1 },
    { id: "c2", course: "行星地质评估1班", weekday: 4, start: "13:30", end: "15:10", teacher: "周明", source: "截图", createdAt: 1 },
  ];
  const host = card("周二晚林风课小组汇报", { sources: [{ ...src("周二晚临风课小组汇报"), where: "手机随身听" }] });
  const conflictSrc: CardSource = { ...src("周四行星地质评估PPT加分工"), where: "微信·行星地质评估小组作业" };
  let called = 0;
  const g = await confirmJoins([{ title: "小组汇报", needs: true, cardIdx: [0], freshIdx: [0] }], [host], [conflictSrc], (async () => { called++; return JSON.stringify({ same: true }); }) as never, entries);
  assert.equal(called, 0, "明确属于不同课程，直接不问模型、拒绝合并");
  assert.deepEqual(g.map((x) => [x.cardIdx, x.freshIdx]), [[[], [0]]]);

  assert.equal(projectDirOf(String.raw`C:\Users\demo\Desktop\PROJECTX\输出\主论坛.pptx`), String.raw`desktop\projectx`);
  assert.equal(projectDirOf(String.raw`C:\Users\demo\Desktop\随手.pptx`), "");
  const cA = card("修改五位讲者PPT", {
    direct: [mat("s1"), mat("s2")],
    files: [{ path: String.raw`C:\Users\demo\Desktop\PROJECTX\输出\PROJECTX主论坛_第9页.pptx`, name: "PROJECTX主论坛_第9页.pptx", dir: String.raw`C:\Users\demo\Desktop\PROJECTX\输出`, mtime: NOW, size: 100, clue: "主论坛", where: "name", final: false }],
  });
  const cB = card("查看PROJECTX会议议程", {
    direct: [mat("s1"), mat("s2")],
    files: [{ path: String.raw`C:\Users\demo\Desktop\PROJECTX\议程表.pdf`, name: "议程表.pdf", dir: String.raw`C:\Users\demo\Desktop\PROJECTX`, mtime: NOW, size: 80, clue: "projectx", where: "name", final: false }],
  });
  const cC = card("发今日PROJECTX文件到群", { direct: [mat("s3")] });
  assert.equal(sharedFiles(cA, cB).projectDir, String.raw`desktop\projectx`);
  assert.deepEqual(cardAcronyms(cB), ["PROJECTX"]);
  assert.equal(sharedAcronym(cA, cC), "PROJECTX");
  assert.equal(sharedAcronym(card("改PPT文件"), card("发PDF文档")), "", "通用格式词不算活动代号");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-conf-merge-"));
  closeObservedForTest();
  assert.ok(initObserved(path.join(dir, "observed.db")));
  const cardFile = path.join(dir, "event-cards.json");
  const legacyPair = [cA.id, cB.id].sort().join("|");
  fs.writeFileSync(cardFile, JSON.stringify({ cards: [cA, cB, cC], checked: [legacyPair], runAt: 0, lastError: "", notMineMoved: true }));
  _setEventCardFile(cardFile);
  _setEventTodoFile(path.join(dir, "event-todos.json"));
  try {
    const prompts: string[] = [];
    const judge = async (req: { system: string; user: string }) => {
      if (req.system.includes("有点联系")) { prompts.push(req.user); return JSON.stringify({ same: true }); }
      return JSON.stringify({ role: "no", use: "", quote: "" });
    };
    const r = await runEventCards(NOW + H, { judge: judge as never, decisions: [], eventTodos: [], todos: [], attach: { ready: true, entries, embed: async () => new Float32Array([1, 0]) }, force: true });
    assert.equal(r?.merged, 2, "三张分散的同一会议卡合成一张");
    assert.equal(eventCardState().cards.length, 1);
    assert.ok(prompts.some((u) => u.includes("PROJECTX") && u.includes("同一个项目目录")), "合卡提示词带上了项目目录和活动代号");
    const mergedCard = eventCardState().cards[0];
    assert.equal(mergedCard.files?.length, 2, "合并保留两边的文件线索");

    const splitKey = mergedCard.sources[mergedCard.sources.length - 1].key;
    splitCardSource(mergedCard.id, splitKey, NOW + 2 * H);
    assert.equal(eventCardState().cards.length, 2);
    const again = await runEventCards(NOW + 3 * H, { judge: (async () => { throw new Error("手动拆开的卡对不该再自动问合并"); }) as never, decisions: [], eventTodos: [], todos: [], attach: { ready: true, entries, embed: async () => new Float32Array([1, 0]) }, force: true });
    assert.equal(again?.merged, 0);

    const [hCard, oCard] = eventCardState().cards;
    assert.equal(mergeCards(hCard.id, oCard.id, NOW + 4 * H), true);
    assert.equal(eventCardState().cards.length, 1);
  } finally { _setEventCardFile(null); _setEventTodoFile(null); closeObservedForTest(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("🎙 随身听残碎错字单句不刷事件卡：短泛口语或明显口吃且未确认的不收，有具体内容或已标 yes 的照收", () => {
  const mk = (over: Partial<EventTodo>): EventTodo => ({ id: "w1", at: NOW - H, endAt: NOW - H, where: "手机随身听", segIds: [], userTodo: "准备星图汇报", appTask: null, quote: null, createdAt: NOW, ...over });
  assert.equal(isNoisyWalkmanEventTodo(mk({ userTodo: "确认一下" })), true, "随身听未确认的空泛短句拦住");
  assert.equal(isNoisyWalkmanEventTodo(mk({ userTodo: "看下" })), true, "少于四字拦住");
  assert.equal(isNoisyWalkmanEventTodo(mk({ userTodo: "那个事情再看", quote: "那个那个那个再说" })), true, "连着口吃且无具体锚点拦住");
  assert.equal(isNoisyWalkmanEventTodo(mk({ userTodo: "确认一下", verdict: "yes" })), false, "主人点过是我要做的照收");
  assert.equal(isNoisyWalkmanEventTodo(mk({ userTodo: "确认一下", where: "微信·阿杰" })), false, "微信不走随身听残句拦截");
  assert.equal(isNoisyWalkmanEventTodo(mk({ userTodo: "准备星图汇报" })), false, "有具体事项的随身听条目照收");
});

test("📁 事件页主线自动归拢（cardLaneOf）：桌宠开发散卡、同课表课程、推进目标与群聊自动归入对应抽屉", () => {
  const entries: TimetableEntry[] = [{ id: "c1", course: "计量经济学", weekday: 2, start: "19:00", end: "21:00", teacher: "周明远", place: "经管302", source: "手打", createdAt: NOW }];
  assert.equal(cardLaneOf(card("测试桌宠声纹门禁"), { entries }), "🛠 桌宠与随身助手开发");
  assert.equal(cardLaneOf(card("修随身听转写错字"), { entries }), "🛠 桌宠与随身助手开发");
  assert.equal(cardLaneOf(card("交计量经济学实证报告"), { entries }), "📚 计量经济学");
  assert.equal(cardLaneOf(card("改校园天文赛报名海报"), { entries, goalSubjects: ["校园天文赛"] }), "🎯 校园天文赛");
  assert.equal(cardLaneOf(card("补签签到表", { sources: [{ ...src("补签签到表"), where: "微信群「学术年会群」" }] }), { entries }), "👥 群「学术年会群」");
});
