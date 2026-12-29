import assert from "node:assert/strict";
import { test } from "node:test";
import { DECLINED_LOOKBACK_MS, EVENT_OFFER_GAP_MS, EVENT_OFFER_TTL_MS, type EventOffer, chatOfferBlocked, declinedAsks, deliverOfferFor, isCancelledNoticeTodo, parseChatTodos, sameAsDeclined, settleTodoOfferHelp, shouldGateOfferByTodo, eventOfferById, eventOfferNow, helpPrompt, markEventOfferSpoken, markEventOfferUsed, openEventOffers, pickEventOffer, addGoalOffer, answeredEventOffer, pruneOffers, resetEventOffersForTest } from "./eventOffers";

const H = 3600_000;
const T = 100 * H;
const offer = (id: string, at: number, used = false): EventOffer =>
  ({ id, ask: "要我先查查那个工具吗？", task: "查某工具的用法整理成文档", from: "会议·某软件", why: "会上提到", at, used });

test("🙋 事情里来的提议：没用过、没过期、离上次够久才拿得出来；新的优先", () => {
  assert.equal(pickEventOffer({ items: [offer("a", T - H)], lastOfferAt: 0 }, T)?.id, "a");
  assert.equal(pickEventOffer({ items: [offer("a", T - H), offer("b", T - 10_000)], lastOfferAt: 0 }, T)?.id, "b", "新的优先");
  assert.equal(pickEventOffer({ items: [offer("a", T - H, true)], lastOfferAt: 0 }, T), null, "提过的不再提");
  assert.equal(pickEventOffer({ items: [offer("a", T - EVENT_OFFER_TTL_MS - 1)], lastOfferAt: 0 }, T), null, "过了那个劲就别翻旧账");
  assert.equal(pickEventOffer({ items: [offer("a", T - H)], lastOfferAt: T - EVENT_OFFER_GAP_MS + 1 }, T), null, "两次之间至少隔 3 小时");
});

test("🙋 同一段问过了（点过去办 / 不用）就不再问：重读同一批消息时别拿新想的顶掉", async () => {
  const { askedBefore } = await import("./eventOffers");
  assert.equal(askedBefore([offer("event:wx:s1:100", T - H, true)], "event:wx:s1:100"), true);
  assert.equal(askedBefore([offer("event:wx:s1:100", T - H)], "event:wx:s1:100"), false, "还没问出口的照常换成新想的");
  assert.equal(askedBefore([offer("event:wx:s1:100", T - H, true)], "event:wx:s1:200"), false, "别的段照问");
});

test("🙋 候选文件只留没过期的、最多 20 条", () => {
  const many = Array.from({ length: 30 }, (_, i) => offer(`x${i}`, T - i * 1000));
  assert.equal(pruneOffers(many, T).length, 20);
  assert.equal(pruneOffers([offer("old", T - EVENT_OFFER_TTL_MS - 1)], T).length, 0);
});

test("🙋 主动开口问过不吞控制台清单：标 spokenAt 防重复念叨，但未答前仍留在 openEventOffers，答过才撤", () => {
  resetEventOffersForTest({ items: [offer("event:g2", T - H)], lastOfferAt: 0 });
  assert.equal(eventOfferNow(T)?.id, "event:g2");
  markEventOfferSpoken("event:g2", T);
  assert.equal(eventOfferNow(T + EVENT_OFFER_GAP_MS + 1), null, "已经开口问过，冷却过后也不再重复主动念叨");
  assert.deepEqual(openEventOffers(T + H).map((x) => x.id), ["event:g2"], "主人还没答，控制台清单照样留着");
  answeredEventOffer("event:g2", T + H);
  assert.deepEqual(openEventOffers(T + H), [], "真正点过「去办 / 不用」才从清单撤掉");
});

test("🙋 提出口了就用掉，这类提议重新计时", () => {
  resetEventOffersForTest({ items: [offer("event:g1", T - H)], lastOfferAt: 0 });
  assert.equal(eventOfferNow(T)?.id, "event:g1");
  markEventOfferUsed("event:g1", T);
  assert.equal(eventOfferById("event:g1")?.used, true);
  assert.equal(eventOfferNow(T + H), null);
});

test("🙋 想提议的提示词：要点、他这阵子在忙的都摆上；只许新做出来的东西；拿不准就说没有", () => {
  const p = helpPrompt({ from: "会议·某软件", doing: "小鱼塘周会", points: ["同事让他回头查一下某工具的授权"] }, ["在推进「小鱼塘」"]);
  assert.match(p, /· 同事让他回头查一下某工具的授权/);
  assert.ok(p.includes("[1] 在推进「小鱼塘」"));
  assert.match(p, /谁需要/);
  assert.ok(!p.includes("规范条款（例"), "不再鼓励「提到规范就提议」");
  assert.match(p, /不许】碰他已有的文件/);
  assert.match(p, /宁可没有，别硬凑/);
});

test("💬→✅ 微信里要他做的事：原话必须真在聊天里（对不上就扔，宁漏不编）；最多 3 条；只在微信那段问", async () => {
  const { parseChatTodos } = await import("./eventOffers");
  const points = ["甲：大家周三晚上十二点前把各自部分发我", "乙：收到", "甲：@小明 序言你负责哈"];
  const raw = JSON.stringify({ ask: "", task: "", why: "", todos: [
    { what: "周三24点前交自己那部分", quote: "大家周三晚上十二点前把各自部分发我", mine: false },
    { what: "负责序言", quote: "@小明 序言你负责哈", mine: true },
    { what: "周五开会", quote: "周五下午三点开会", mine: true },
  ] });
  const got = parseChatTodos(raw, points);
  assert.deepEqual(got.map((t) => t.what), ["周三24点前交自己那部分", "负责序言"]);
  assert.equal(got[1].mine, true);
  assert.deepEqual(parseChatTodos("不是 JSON", points), []);
  assert.match(helpPrompt({ from: "微信群「x」", doing: "", points, todos: true }, []), /"todos"/);
  assert.doesNotMatch(helpPrompt({ from: "会议·某软件", doing: "", points }, []), /"todos"/, "会议那边有自己的会后清单，不重复挑");
});

test("🙋 微信那段的提议：结项那句和请求在同一批里别再提；只许凭新来的那几句；文件传输助手不提；隔了半天多不提", () => {
  const now = Date.parse("2026-03-05T10:00:00+08:00");
  const fresh = now - 3600_000;
  const before = ["阿木：帮我画两张小鱼的图", "阿木：要正面的"];
  const done = { from: "微信·阿木", points: ["阿木：弄好了", "阿木：谢啦"], before, atMs: fresh };
  assert.match(chatOfferBlocked(done, '{"ask":"要我先找小鱼的参考图吗？","task":"找参考图","why":"阿木要画图","quote":"阿木：帮我画两张小鱼的图"}', now), /不是新来的/);
  assert.match(chatOfferBlocked(done, '{"ask":"要我先找参考图吗？","task":"找参考图","why":"阿木要画图"}', now), /不是新来的/);
  const ask = { from: "微信·阿木", points: ["阿木：把上周那份表格找给我"], before, atMs: fresh };
  assert.equal(chatOfferBlocked(ask, '{"ask":"要我找那份表格吗？","task":"找表格","why":"阿木要","quote":"阿木：把上周那份表格找给我"}', now), "");
  assert.match(chatOfferBlocked({ ...ask, from: "微信·文件传输助手" }, '{"quote":"阿木：把上周那份表格找给我"}', now), /自己倒文件/);
  assert.match(chatOfferBlocked({ ...ask, atMs: now - 13 * 3600_000 }, '{"quote":"阿木：把上周那份表格找给我"}', now), /半天多/);
  const p = helpPrompt({ from: "微信·阿木", doing: "", points: done.points, before }, []);
  assert.match(p, /已经办完了】→ 就说没有/);
  assert.match(p, /只能从【新来的】要点里挑/);
  assert.match(p, /"quote"/);
});

test("🙋 说过不用的不再提：点头账里同一个聊天、30 天内说过不用的进提示词；问法几乎一样的代码直接拦，两件事不误拦", () => {
  const now = Date.parse("2026-10-23T10:00:00+08:00");
  const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
  const rows = [
    { at: iso(2 * 86400_000), kind: "work_offer" as const, via: "console" as const, choice: "no" as const, ask: "要我先帮你找读书会海报的参考图吗？", from: "微信·阿木" },
    { at: iso(3 * 86400_000), kind: "work_offer" as const, via: "console" as const, choice: "yes" as const, ask: "要我把书单整理一下吗？", from: "微信·阿木" },
    { at: iso(DECLINED_LOOKBACK_MS + 86400_000), kind: "work_offer" as const, via: "console" as const, choice: "no" as const, ask: "要我查一下场地吗？", from: "微信·阿木" },
    { at: iso(86400_000), kind: "work_offer" as const, via: "voice" as const, choice: "no" as const, ask: "要我查一下小周说的那个软件吗？", from: "微信·小周" },
  ];
  assert.deepEqual(declinedAsks(rows, "微信·阿木", now), ["要我先帮你找读书会海报的参考图吗？"], "点了去办的、太久以前的、别的聊天里的都不算");
  const p = helpPrompt({ from: "微信·阿木", doing: "", points: ["阿木：海报还没定"], todos: true, declined: declinedAsks(rows, "微信·阿木", now) }, []);
  assert.match(p, /他说了「不用」的/);
  assert.match(p, /读书会海报的参考图/);
  assert.equal(sameAsDeclined("要我帮你找读书会海报的官方参考图吗？", ["要我先帮你找读书会海报的参考图吗？"]), "要我先帮你找读书会海报的参考图吗？");
  assert.equal(sameAsDeclined("要我帮你查一下教学楼301那位老师的位置吗？", ["要我先帮你查一下教学楼301那位老师那边的报销单填写要求吗？"]), "", "地方一样、事不一样");
  assert.equal(sameAsDeclined("要我把书单整理一下吗？", ["要我先帮你找读书会海报的参考图吗？"]), "");
});

test("💬→✅ 当场就办掉的（碰头 / 顺手带一下）不进正式待办但收进即时小卡，排障类豁免照留正式候选", () => {
  const points = [
    "阿木：你来 512 吧",
    "阿木：顺手带下会议室的遥控器",
    "阿木：过来一下，数据出错了需要排查",
    "小周：周五前把读书会的书单发群里",
  ];
  const raw = JSON.stringify({ ask: "", task: "", why: "", quote: "", todos: [
    { what: "去 512 找阿木", quote: "你来 512 吧", mine: true, now: true },
    { what: "过来排查数据出错（阿木）", quote: "过来一下，数据出错了需要排查", mine: true, now: true },
    { what: "周五前发读书会书单（小周要的）", quote: "周五前把读书会的书单发群里", mine: false, now: false },
  ] });
  const skipped = { now: 0, immediateItems: [] as { what: string; quote: string; mine: boolean }[] };
  assert.deepEqual(
    parseChatTodos(raw, points, skipped).map((t) => t.what),
    ["过来排查数据出错（阿木）", "周五前发读书会书单（小周要的）"],
  );
  assert.equal(skipped.now, 1);
  assert.deepEqual(skipped.immediateItems.map((t) => t.what), ["去 512 找阿木"], "⚡ 当场碰头收进即时小卡，不再悄悄吞掉");
  assert.match(helpPrompt({ from: "微信·阿木", doing: "", points, todos: true }, []), /"now":true或false/);
});

test("🙋 要紧程度：可有可无的（1）不拿去主动问；一样能提的要紧的先", () => {
  const w = (id: string, at: number, weight?: number): EventOffer => ({ ...offer(id, at), weight });
  assert.equal(pickEventOffer({ items: [w("low", T - 10_000, 1)], lastOfferAt: 0 }, T), null, "旁边的人随口一提的不主动问");
  assert.equal(pickEventOffer({ items: [w("new", T - 10_000, 2), w("old", T - H, 3)], lastOfferAt: 0 }, T)?.id, "old", "要紧的压过新的");
  assert.equal(pickEventOffer({ items: [w("a", T - H), w("b", T - 10_000)], lastOfferAt: 0 }, T)?.id, "b", "没标的当 2，新的优先");
});

test("🔎 提议 JSON 的附带项：快查要有搜索词、要紧程度出界就当 2、坏 JSON 给默认", async () => {
  const { offerMeta } = await import("./eventOffers");
  assert.deepEqual(offerMeta(JSON.stringify({ ask: "要我查查某规范吗？", task: "查某规范", how: "quick", q: "某规范 实验室条款", weight: 3, why: "会上提到" })),
    { why: "会上提到", weight: 3, quick: "某规范 实验室条款" });
  assert.equal(offerMeta(JSON.stringify({ how: "deliver", q: "某规范" })).quick, "", "交付的不算快查");
  assert.equal(offerMeta(JSON.stringify({ how: "quick", q: "" })).quick, "", "没搜索词就不算快查");
  assert.equal(offerMeta(JSON.stringify({ weight: 7 })).weight, 2);
  assert.deepEqual(offerMeta("不是 JSON"), { why: "", weight: 2, quick: "" });
});

test("🙋 这几天问过的（点了去办 / 还挂着没答）也算问过：同一件事别问第二遍", async () => {
  const { askedRecently, ASKED_LOOKBACK_MS } = await import("./eventOffers");
  const now = T;
  const rows = [
    { at: new Date(now - H).toISOString(), kind: "work_offer", via: "voice", choice: "yes", ask: "要我帮你查某药分类标准吗？", task: "上网查某药分类标准" },
    { at: new Date(now - ASKED_LOOKBACK_MS - 1).toISOString(), kind: "work_offer", via: "voice", choice: "yes", ask: "要我查很久以前那件事吗？", task: "查很久以前那件事" },
  ] as unknown as Parameters<typeof askedRecently>[0];
  const got = askedRecently(rows, [offer("x", now - H)], now);
  assert.ok(got.asks.includes("要我帮你查某药分类标准吗？"), "点了去办的也算问过");
  assert.ok(got.asks.includes("要我先查查那个工具吗？"), "还挂着没答的也算");
  assert.ok(!got.asks.includes("要我查很久以前那件事吗？"), "三天前的不算");
  assert.equal(sameAsDeclined("要我先整理某药分类标准吗？", got.asks), "要我帮你查某药分类标准吗？");
  assert.equal(sameAsDeclined("x", got.tasks), "");
  const p = helpPrompt({ from: "手机随身听", doing: "", points: ["有人说某药分类标准"], asked: got.asks }, []);
  assert.match(p, /这几天你已经问过他的/);
  assert.match(p, /"how":"quick或deliver"/);
});

test("🧭 谁需要：旁边的人在讲某个规范 —— 哪种都不算，不提", async () => {
  const { checkNeed } = await import("./eventOffers");
  const seg = { from: "手机随身听", points: ["旁边的人：这一章主要参考某某行业规范第三部分", "旁边的人：下面看流程图"] };
  const say = (o: object) => JSON.stringify({ ask: "要我查一下吗？", task: "查", ...o });
  const r1 = checkNeed(say({ need: "有人等他", use: "复习时对照", quote: "这一章主要参考某某行业规范第三部分" }), seg, []);
  assert.ok("blocked" in r1 && /只是在讲/.test(r1.blocked), "陈述句不算有人请他");
  const r2 = checkNeed(say({ need: "他自己要", use: "复习时对照", quote: "这一章主要参考某某行业规范第三部分" }), seg, []);
  assert.ok("blocked" in r2 && /不是他说的/.test(r2.blocked));
  const r3 = checkNeed(say({ need: "挂着的事要用", goal: 1, use: "复习时对照", quote: "下面看流程图" }), seg, []);
  assert.ok("blocked" in r3 && /编号对不上/.test(r3.blocked), "他心里没挂着这门课");
  const r4 = checkNeed(say({ need: "有人等他", use: "了解一下这个规范", quote: "这一章主要参考某某行业规范第三部分" }), seg, []);
  assert.ok("blocked" in r4 && /用在哪/.test(r4.blocked), "说不出用处的先拦");
});

test("🧭 谁需要：有人请他做 → 照旧问（要紧 3）；他自己说要 → 问（2）；挂着的事要用 → 只挂控制台（1）", async () => {
  const { checkNeed } = await import("./eventOffers");
  const say = (o: object) => JSON.stringify({ ask: "要我先找出来吗？", task: "找", ...o });
  const chat = { from: "微信·阿木", points: ["阿木：你把上次那份报销单发我一下", "我（主人自己）：我回头查一下体育馆周末开不开"] };
  assert.deepEqual(checkNeed(say({ need: "有人等他", use: "发给阿木", quote: "你把上次那份报销单发我一下" }), chat, []),
    { need: "有人等他", weight: 3, use: "发给阿木" });
  assert.deepEqual(checkNeed(say({ need: "他自己要", use: "决定周末去不去", quote: "我回头查一下体育馆周末开不开" }), chat, []),
    { need: "他自己要", weight: 2, use: "决定周末去不去" });
  const r = checkNeed(say({ need: "有人等他", use: "决定周末去不去", quote: "我回头查一下体育馆周末开不开" }), chat, []);
  assert.ok("blocked" in r && /他自己说的/.test(r.blocked));
  const goals = ["在推进「小鱼塘」", "交读书报告（11/1截止）"];
  const g = checkNeed(say({ need: "挂着的事要用", goal: 2, use: "写进读书报告的引用", quote: "你把上次那份报销单发我一下" }), chat, goals);
  assert.deepEqual(g, { need: "挂着的事要用", weight: 1, use: "写进读书报告的引用", goal: "交读书报告（11/1截止）" });
});

test("🧭 谁需要：视频里的人不会等他；群里一句「知道吗？」不算问他，私聊里算", async () => {
  const { checkNeed } = await import("./eventOffers");
  const say = (o: object) => JSON.stringify({ ask: "要我查吗？", task: "查", ...o });
  const v = checkNeed(say({ need: "有人等他", use: "照着做", quote: "大家记得去查一下这个设置" }), { from: "视频·某站", points: ["UP主：大家记得去查一下这个设置"] }, []);
  assert.ok("blocked" in v && /视频/.test(v.blocked));
  const q = "这个周末体育馆开吗？";
  const grp = checkNeed(say({ need: "有人等他", use: "回群里", quote: q }), { from: "微信群「x」", points: [`甲：${q}`] }, []);
  assert.ok("blocked" in grp);
  const pm = checkNeed(say({ need: "有人等他", use: "回阿木", quote: q }), { from: "微信·阿木", points: [`阿木：${q}`] }, []);
  assert.ok(!("blocked" in pm));
  assert.ok("blocked" in checkNeed("不是 JSON", { from: "微信·阿木", points: [] }, []));
});

test("📁 要交文件、又是他负责的待办 → 代码拼一句「要我先帮你起草吗」；不用交文件 / 不是他负责的 → 没有（例子是编的）", async () => {
  const { deliverOfferFor } = await import("./eventOffers");
  const points = ["小周：海报分三份 ①写文案 ②画版面和配图 ③印刷对接", "我（主人自己）：2"];
  const raw = JSON.stringify({ ask: "", task: "", why: "", quote: "", todos: [
    { what: "画读书会海报的版面和配图（小周分的）", quote: "海报分三份 ①写文案 ②画版面和配图 ③印刷对接", mine: true, now: false, file: "PPT" },
  ] });
  const picks = parseChatTodos(raw, points);
  assert.equal(picks[0].file, "PPT");
  const o = deliverOfferFor(picks);
  assert.ok(o);
  assert.match(o!.ask, /^要我先帮你起草「画读书会海报的版面和配图」吗？$/, "括号里的「谁分的」不进问法");
  assert.match(o!.task, /要交的是PPT/);
  assert.equal(o!.deliver.todo, "画读书会海报的版面和配图（小周分的）");
  assert.equal(deliverOfferFor([{ what: "周五去取书", quote: "x", mine: true }]), null, "不用交文件");
  assert.equal(deliverOfferFor([{ what: "交书单", quote: "x", mine: false, file: "Word" }]), null, "对全群说的");
  assert.equal(deliverOfferFor([{ what: "剪一段活动视频交上去", quote: "x", mine: true, file: "视频" }]), null, "视频它做不出来");
  assert.equal(deliverOfferFor([{ what: "把上次那份观测表发给阿木", quote: "x", mine: true, file: "Excel" }]), null, "纯发已有文件不用起草");
  assert.equal(deliverOfferFor([{ what: "把报名表转发给小周", quote: "x", mine: true, file: "Word" }]), null, "纯转发不用起草");
  const sendPrep = deliverOfferFor([{ what: "把读书会汇报PPT发给组长", quote: "x", mine: true, file: "PPT" }]);
  assert.equal(sendPrep?.ask, "要我先帮你准备「读书会汇报PPT」吗？");
  assert.match(sendPrep?.task ?? "", /准备「读书会汇报PPT」.*不替他发送/);
  const sendPrep2 = deliverOfferFor([{ what: "给王老师发活动总结", quote: "x", mine: true, file: "Word" }]);
  assert.equal(sendPrep2?.ask, "要我先帮你准备「活动总结」吗？");
  const sendPrep3 = deliverOfferFor([{ what: "发她一份星图资料", quote: "x", mine: true, file: "Word" }]);
  assert.equal(sendPrep3?.ask, "要我先帮你准备「星图资料」吗？");
  assert.equal(deliverOfferFor([{ what: "发给小周", quote: "x", mine: true, file: "Word" }]), null, "剥掉后没剩实质对象则不提");
  assert.equal(deliverOfferFor([{ what: "发给王老师", quote: "x", mine: true, file: "Word" }]), null, "只有称呼不算待起草对象");
  const sendPrep4 = deliverOfferFor([{ what: "发给王老师活动总结", quote: "x", mine: true, file: "Word" }]);
  assert.equal(sendPrep4?.ask, "要我先帮你准备「活动总结」吗？");
  const sendPrep5 = deliverOfferFor([{ what: "周日前把观测结果表交给小林（对方要）", quote: "x", mine: true, file: "Excel" }]);
  assert.equal(sendPrep5?.ask, "要我先帮你准备「观测结果表」吗？");
  assert.equal(deliverOfferFor([{ what: "把林老师汇报PPT内容拍照/分享给小周", quote: "x", mine: true, file: "PPT" }]), null, "拍照分享已有PPT不用起草");
  const noFile = parseChatTodos(JSON.stringify({ todos: [{ what: "周五去取书", quote: "海报分三份 ①写文案", mine: true, file: "无" }] }), points);
  assert.equal(noFile[0].file, undefined, "「无」当没有");

  const { sentAndAckedInChat, deliverSearchTopic } = await import("./eventOffers");
  const ackLines = [
    "小林：好的尽快哈，周日前结果表给对方",
    "我（主人自己） 发来文件：星图观测_补充表.csv",
    "小林：收到",
  ];
  assert.equal(sentAndAckedInChat("好的尽快哈，周日前结果表给对方", ackLines), "星图观测_补充表.csv");
  assert.equal(sentAndAckedInChat("好的尽快哈，周日前结果表给对方", [...ackLines.slice(0, 2), "小林：这里还要改一下"]), "");
  assert.equal(sentAndAckedInChat("好的尽快哈，周日前结果表给对方", ackLines.slice(0, 2)), "", "只发了文件对方还没回收到不算");
  assert.match(deliverSearchTopic("周日前把结果数据交给小林（对方要）", "微信·小林", ackLines), /星图观测_补充表/, "带出聊天里的文件名线索便于命中本机文件");
});

test("💬→✅ 提示词：认领编号的活照那一项的内容写，标题离开聊天也看得懂，要交的文件单列", () => {
  const p = helpPrompt({ from: "微信群「读书会」", doing: "", points: ["小周：①写文案 ②画版面"], todos: true }, []);
  assert.match(p, /编号是第几项，不等于第几部分/);
  assert.match(p, /不看聊天也知道要做什么/);
  assert.match(p, /"file":/);
});

test("🙋 认领：他只回一个编号 → 代码对出他领的那一项原文；支持带圈/键帽/普通数字列表，小数与日期不误猜（例子是编的）", async () => {
  const { claimHints } = await import("./eventOffers");
  const lines = ["小周：海报分三份 ①写文案和标题 ②画版面和配图 ③印刷对接", "阿木：那我①", "我（主人自己）：2"];
  const h = claimHints(lines);
  assert.equal(h.length, 1);
  assert.match(h[0], /他回的「2」= 领了列表里的「②画版面和配图」/);
  assert.match(claimHints(["小周：①写文案 ②画版面", "我（主人自己）：我来②"])[0], /「②画版面」/);
  assert.match(claimHints(["小周：①写文案 ②画版面", "我（主人自己）：1️⃣"])[0], /「①写文案」/);
  assert.match(claimHints(["小周：1.写文案 2.画版面", "我（主人自己）：2"])[0], /「2\.画版面」/);
  assert.deepEqual(claimHints(["小周：昨天1.5小时，今天2.5小时", "我（主人自己）：2"]), [], "小数 1.5/2.5 不猜");
  assert.deepEqual(claimHints(["小周：①写文案 ②画版面", "我（主人自己）：好的"]), []);
  assert.match(helpPrompt({ from: "微信群「读书会」", doing: "", points: lines, todos: true }, []), /代码对出来的认领/);
});

test("💬→✅ 同一批里已经说了办完的（done）不进「要不要记」，数一下给日志（例子是编的）", () => {
  const points = ["王老师：读书会报名周五截止", "我（主人自己）：收到，已经报上了"];
  const raw = JSON.stringify({ todos: [{ what: "周五前报名读书会（王老师提醒）", quote: "读书会报名周五截止", mine: true, now: false, done: true }] });
  const skipped = { now: 0, done: 0 };
  assert.deepEqual(parseChatTodos(raw, points, skipped), []);
  assert.equal(skipped.done, 1);
  assert.match(helpPrompt({ from: "微信·王老师", doing: "", points, todos: true }, []), /"done":true或false/);
});

test("★★ 他自己那句里的「你」是对方（2026-11-04）", async () => {
  const { ownLineAboutOther, parseChatTodos } = await import("./eventOffers");
  assert.equal(ownLineAboutOther("我（主人自己）：那你周五讲"), true);
  assert.equal(ownLineAboutOther("我（主人自己）：嗯你弄完发我"), true, "我只是宾语");
  assert.equal(ownLineAboutOther("我（主人自己）：你周五讲，我去听"), false, "他揽了事");
  assert.equal(ownLineAboutOther("我（主人自己）：周五我去取"), false);
  const { ownLineNotTodo, notForOwner, otherTookIt } = await import("./eventOffers");
  const G = "微信群「天文社」";
  const pts = ["小周：星图缺个封面，谁能帮忙画，麻烦了", "阿杰：我来吧"];
  const one = (extra: Record<string, unknown>) => JSON.stringify({ todos: [{ what: "画星图封面（小周要）", quote: "星图缺个封面，谁能帮忙画，麻烦了", mine: false, ...extra }] });
  assert.equal(otherTookIt(G, pts, "阿杰：我来吧"), "阿杰：我来吧");
  assert.equal(otherTookIt("微信·小周", pts, "阿杰：我来吧"), "", "只认群里");
  assert.equal(otherTookIt(G, ["我（主人自己）：我来吧"], "我来吧"), "", "他自己接的不算");
  assert.equal(otherTookIt(G, pts, "没这句"), "", "抄不出原话不算");
  const sk = { now: 0, other: 0, taken: 0 };
  assert.deepEqual(parseChatTodos(one({ taken: "阿杰：我来吧" }), pts, sk, G), []);
  assert.equal(sk.taken, 1, "别人接了不问");
  const mineNow = parseChatTodos(one({}), [pts[0], "我（主人自己）：我来吧"], undefined, G);
  assert.deepEqual(mineNow.map((p) => [p.what, p.mine, p.claimed]), [["画星图封面（小周要）", true, true]], "他接了：就算原话在找人也留着，算他的");
  assert.equal(parseChatTodos(one({ taken: "阿杰：要不我来" }), [pts[0], "阿杰：要不我来", "我（主人自己）：我来就行"], undefined, G).length, 1, "两个人都说，他接了就留着");
  assert.equal(ownLineNotTodo("我（主人自己）：听说周末要停水"), true, "转述别人");
  assert.equal(ownLineNotTodo("我（主人自己）：正在食堂排队"), true, "这会儿正干嘛");
  assert.equal(ownLineNotTodo("我（主人自己）：在写海报，周五交"), false, "提到以后的时间，留着");
  assert.equal(ownLineNotTodo("我（主人自己）：听说要改，我来改"), false, "他揽了");
  assert.equal(ownLineNotTodo("我（主人自己）：周五交海报"), false);
  assert.equal(notForOwner("微信群「天文社」", "星图缺个封面，谁能帮忙画，麻烦了"), "群里在找人接，没叫他", "有「麻烦」也是在找人");
  assert.equal(notForOwner("微信群「天文社」", "大家记得周五前把表交了"), "", "对所有人的通知照问");
  assert.equal(ownLineAboutOther("我（主人自己）：问你几点到"), false, "你是宾语，事是他要办的");
  assert.equal(ownLineAboutOther("我（主人自己）：下周你讲"), true, "前面是时间词，主语还是你");
  const points = ["小林：下周谁讲", "我（主人自己）：那你周五讲"];
  const raw = JSON.stringify({ todos: [{ what: "周五讲", quote: "那你周五讲", mine: true }] });
  const skipped = { now: 0, other: 0 };
  assert.deepEqual(parseChatTodos(raw, points, skipped), []);
  assert.equal(skipped.other, 1);
});

test("★★ 模型说不是他的：私聊不问；群里要像在对大家说（2026-11-04）", async () => {
  const { parseChatTodos } = await import("./eventOffers");
  const pick = (quote: string, mine: boolean, points: string[], from: string) =>
    parseChatTodos(JSON.stringify({ todos: [{ what: "某件事", quote, mine }] }), points, undefined, from).length;
  assert.equal(pick("我晚点去弄一下", false, ["阿杰：我晚点去弄一下"], "微信·阿杰"), 0, "私聊里是对方自己的事");
  assert.equal(pick("我还有两页没写完", false, ["阿杰：我还有两页没写完"], "微信群「读书会」"), 0, "群里说自己的进度");
  assert.equal(pick("大家周三前把书单发我", false, ["阿杰：大家周三前把书单发我"], "微信群「读书会」"), 1, "对大家说的");
  assert.equal(pick("活动时间：周六下午两点", false, ["阿杰：活动时间：周六下午两点"], "微信群「读书会」"), 1, "活动通知");
  assert.equal(pick("地点暂定三楼会议室", false, ["阿杰：地点暂定三楼会议室"], "微信群「读书会」"), 1, "活动通知");
  assert.equal(pick("我晚点去弄一下", true, ["阿杰：我晚点去弄一下"], "微信·阿杰"), 1, "模型说是他的不动");
  assert.equal(pick("下午的会我不去了", false, ["我（主人自己）：下午的会我不去了"], "微信·阿杰"), 1, "他自己发的不走这条");
  assert.equal(pick("我晚点去弄一下", false, ["阿杰：我晚点去弄一下"], ""), 1, "不是微信来的不动");
});

test("🎙 随身听：旁边的人说的，没叫他、不是上课对全场说的，模型说是他的也不算（2026-11-09，例子是编的）", () => {
  const points = ["旁边的人：这个编号你改一下再来盖章", "旁边的人：小林你下午把表交了", "旁边的人：大家下周交报告", "我（主人自己）：我晚上把材料发你"];
  const reply = JSON.stringify({ todos: [
    { what: "改编号", quote: "这个编号你改一下再来盖章", mine: true },
    { what: "交表", quote: "小林你下午把表交了", mine: true },
    { what: "交报告", quote: "大家下周交报告", mine: true },
  ] });
  const heard = (inClass: boolean) => parseChatTodos(reply, points, undefined, "手机随身听", { aliases: ["小林"], inClass }).map((p) => p.what);
  assert.deepEqual(heard(false), ["交表"]);
  assert.deepEqual(heard(true), ["交表", "交报告"]);
  assert.equal(parseChatTodos(reply, points, undefined, "微信群「某群」").length, 3);
});

test("🙋 为在推进的事想的提议：问出口时也挂进控制台清单，不会被当成事情里来的再问一遍；答了就收（2026-11-09）", () => {
  resetEventOffersForTest({ items: [], lastOfferAt: 0 });
  addGoalOffer({ id: "goal:x", from: "你最近在做的：在推进「某项目」", why: "", at: T, ask: "要我整理一下某项目的用法吗？", task: "整理某项目的用法" }, T);
  assert.equal(eventOfferById("goal:x")?.origin, "goal");
  assert.equal(eventOfferById("goal:x")?.weight, 1);
  assert.equal(eventOfferNow(T + 1), null, "已经问过一次了，不再拿去开口");
  addGoalOffer({ id: "goal:x", from: "你最近在做的：在推进「某项目」", why: "", at: T + H, ask: "要我把某项目的说明理一份吗？", task: "理说明" }, T + H);
  assert.equal(eventOfferById("goal:x")?.ask, "要我把某项目的说明理一份吗？");
  assert.equal(answeredEventOffer("goal:x", T + H), true);
  assert.equal(eventOfferById("goal:x")?.used, true);
  assert.equal(answeredEventOffer("goal:x", T + H), false, "收过了不用再刷");
  assert.equal(answeredEventOffer("goal:没有这条", T + H), false);
  resetEventOffersForTest({ items: [offer("event:e1", T)], lastOfferAt: 0 });
  assert.equal(answeredEventOffer("event:e1", T + 5), true);
  assert.equal(eventOfferById("event:e1")?.used, true);
});

import { saidWhenLine } from "./eventOffers";

test("⏰ 抽待办的提示词写明这段话是什么时候说的（以前只有跨两小时以上才标时刻）", () => {
  const a = Date.parse("2026-12-01T18:20:00+08:00"), b = Date.parse("2026-12-01T19:05:00+08:00");
  assert.match(saidWhenLine([a, b]), /这段话是 12月1日 18:20（周二）–19:05 说的/);
  assert.match(saidWhenLine(null, b), /这段话是 12月1日 19:05（周二）说的/);
  assert.equal(saidWhenLine(null), "", "不知道就不写");
  assert.match(helpPrompt({ from: "微信群「x」", doing: "", points: ["小周：明天交"], pointTimes: [b], todos: true }, []), /这段话是 12月1日 19:05（周二）说的/);
});

test("🏃 盖章 / 贴公示栏等纯线下事务即使模型误标 now=true 也保留进待办，且不凑帮办（2026-12-04 回归）", () => {
  const quote = "我办公桌上有份活动公告，用印单已经写好了，你帮忙拿着去305盖个章，再贴到一楼公告栏用磁吸贴好并拍照发我";
  const points = [`王老师：${quote}`, "阿木：你来 512 吧"];
  const raw = JSON.stringify({
    todos: [
      { what: "去305盖章并在一楼公告栏张贴拍照（王老师要）", quote, mine: true, now: true },
      { what: "去 512 找阿木", quote: "你来 512 吧", mine: true, now: true },
    ],
  });
  const skipped = { now: 0 };
  const picks = parseChatTodos(raw, points, skipped, "微信·王老师");
  assert.equal(picks.length, 1, "实质线下跑腿即使标 now=true 也要捞回待办");
  assert.match(picks[0].what, /盖章/);
  assert.equal(skipped.now, 1, "纯粹当场碰头仍照旧过滤");
  const p = helpPrompt({ from: "微信·王老师", doing: "", points: [`王老师：${quote}`], todos: true }, []);
  assert.match(p, /纯线下实物跑腿/);
  assert.match(p, /需要去办具体事务的线下跑腿/);
});

test("🛡 addEventOffer 尊重 30 天内主人已拒绝记录，防止 prepOffer 过期后每 12 小时反复重塞复问（2026-12-08）", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { addEventOffer } = await import("./eventOffers");
  const { noteDecision } = await import("../ownerDecisions");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prep-decline-"));
  const prevData = process.env.PARTITA_DATA_DIR;
  process.env.PARTITA_DATA_DIR = dir;
  const now = Date.now();
  try {
    resetEventOffersForTest({ items: [], lastOfferAt: 0 });
    noteDecision({
      at: new Date(now - 13 * 3600_000).toISOString(),
      kind: "work_offer",
      via: "console",
      choice: "no",
      from: "待办",
      offeredAt: new Date(now - 13 * 3600_000).toISOString(),
      id: "event:todo-prep:99",
      title: "要我先帮你起草星图分析提纲吗？",
      quote: "周四前交星图分析提纲",
    });
    const inserted = addEventOffer({
      id: "event:todo-prep:99",
      from: "待办",
      ask: "要我先帮你起草星图分析提纲吗？",
      task: "起草星图分析提纲",
      why: "快到日子了",
      weight: 2,
      at: now,
    }, now);
    assert.equal(inserted, false, "主人拒绝过的 prepOffer 绝不能在 12h 过期清理后重新塞入");
  } finally {
    resetEventOffersForTest({ items: [], lastOfferAt: 0 });
    if (prevData === undefined) delete process.env.PARTITA_DATA_DIR;
    else process.env.PARTITA_DATA_DIR = prevData;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🙋 2026-12-09 帮办闸门放宽与旧文件防误配：私聊确认/二选一问句放行、补截止时间推进前文放行、旧已发文件不误判为新任务成品", async () => {
  const { checkNeed, isActiveBeforeContinuation, ownerSentFileNames, resolveDeliverReady } = await import("./eventOffers");
  const now = Date.parse("2026-12-09T18:20:00+08:00");
  const H1 = 3600_000;

  const pmConfirm = checkNeed(
    JSON.stringify({ need: "有人等他", use: "回复小林确认数据口径", quote: "然后确认一下16周的数据，对照指标是处理前还是处理后的" }),
    { from: "微信·小林", points: ["小林：然后确认一下16周的数据，对照指标是处理前还是处理后的"] },
    [],
  );
  assert.ok(!("blocked" in pmConfirm) && pmConfirm.need === "有人等他" && pmConfirm.weight === 3, "私聊确认/选择问句应放行");

  const pmRetry = checkNeed(
    JSON.stringify({ need: "有人等他", use: "给小林重跑分析表", quote: "还得再尝试一下用两套观测数据做联合分析" }),
    { from: "微信·小林", points: ["小林：还得再尝试一下用两套观测数据做联合分析"] },
    [],
  );
  assert.ok(!("blocked" in pmRetry) && pmRetry.need === "有人等他", "「还得再尝试一下」应识别为明确指派");

  const before = ["小林：还得再尝试一下用两套观测数据做联合分析"];
  const contPoints = ["小林：这个周五晚上前得给我，因为周六得汇报了", "我（主人自己）：好的师姐"];
  const contRaw = JSON.stringify({
    need: "有人等他",
    use: "周五前交联合分析表给小林",
    ask: "要我帮你整理两套观测数据做联合分析吗？",
    task: "整理两套观测数据做联合分析",
    quote: "还得再尝试一下用两套观测数据做联合分析",
  });
  assert.equal(isActiveBeforeContinuation(contPoints, before, "还得再尝试一下用两套观测数据做联合分析", false), true);
  assert.equal(chatOfferBlocked({ from: "微信·小林", points: contPoints, before, atMs: now - 60_000 }, contRaw, now), "");
  assert.equal(chatOfferBlocked({ from: "微信·小林", points: ["小林：周六前就行"], before, atMs: now - 60_000 }, contRaw, now, { updatedActiveTodo: true }), "");
  const needCont = checkNeed(contRaw, { from: "微信·小林", points: contPoints, before }, [], { allowBeforeQuote: true });
  assert.ok(!("blocked" in needCont) && needCont.need === "有人等他");

  assert.match(
    chatOfferBlocked({ from: "微信·小林", points: ["小林：收到了，辛苦了"], before, atMs: now - 60_000 }, contRaw, now),
    /不是新来的/,
  );

  const prevSent = ownerSentFileNames([
    "我（主人自己） 发来文件：12.8_星图基线数据提取.xlsx",
    "小林 发来文件：参考模板.xlsx",
  ]);
  assert.equal(prevSent.has("12.8_星图基线数据提取.xlsx"), true);
  assert.equal(prevSent.has("参考模板.xlsx"), false, "对方发来的参考文件不算主人已交付");

  const staleFinal = {
    path: "C:\\Users\\demo\\Desktop\\proj\\final\\12.8_星图基线数据提取.xlsx",
    name: "12.8_星图基线数据提取.xlsx",
    dir: "C:\\Users\\demo\\Desktop\\proj\\final",
    mtime: now - 5 * H1,
    size: 80_000,
    clue: "星图基线数据提取",
    where: "name" as const,
    final: true,
  };
  const r1 = resolveDeliverReady([staleFinal], now - H1, "用星图和Orion数据做联合分析", prevSent);
  assert.equal(r1.done, false, "前文主人已发过的旧文件绝不标 done=true，保留在 files 当参考素材");
  assert.equal(r1.files.length, 1);

  const otherOldFinal = { ...staleFinal, name: "提交版_星图基线数据提取.xlsx" };
  const r2 = resolveDeliverReady([otherOldFinal], now - H1, "用两套数据做联合分析 还得再尝试一下用两套数据做联合分析", prevSent);
  assert.equal(r2.done, false, "「再尝试」类新任务不能把提起前的旧 final 文件误判成已做好");

  const freshNew = { ...staleFinal, name: "联合分析_新结果.xlsx", mtime: now - 5 * 60_000, final: false };
  const r3 = resolveDeliverReady([staleFinal, freshNew], now - H1, "用两套数据做联合分析", prevSent);
  assert.equal(r3.done, true);
  assert.equal(r3.files[0].name, "联合分析_新结果.xlsx");
});

test("🚫 纯取消 / 停办 / 暂停通知不误建新待办；有新替代行动或主动去退订则保留", () => {
  assert.equal(
    isCancelledNoticeTodo(
      "班长通知：明天晨会因场地检修取消",
      "由于场地设备检修，明天的晨会先取消。具体时间麻烦大家关注后续通知～@所有人",
    ),
    true,
  );
  assert.equal(
    isCancelledNoticeTodo(
      "周六户外团建取消",
      "因为天气原因，周六的户外团建活动取消了，大家不用去了",
    ),
    true,
  );
  assert.equal(
    isCancelledNoticeTodo(
      "明早8:30到报告厅交表",
      "明天晨会取消，改为明早8:30在报告厅交登记表",
    ),
    false,
    "带明确替代行动的改期通知应保留",
  );
  assert.equal(
    isCancelledNoticeTodo(
      "取消明天的酒店预订",
      "记得下午前去把明天的酒店预订取消了",
    ),
    false,
    "要求主人主动去取消/退订的任务应保留",
  );

  const pts = ["班长：由于场地设备检修，明天的晨会先取消。具体时间麻烦大家关注后续通知～@所有人"];
  const raw = JSON.stringify({
    todos: [{
      what: "班长通知：明天晨会因场地检修取消",
      quote: "由于场地设备检修，明天的晨会先取消。具体时间麻烦大家关注后续通知～@所有人",
      mine: false,
      now: false,
      done: false,
    }],
  });
  const skipped = { now: 0, done: 0 };
  const parsed = parseChatTodos(raw, pts, skipped, "微信群「示例群」");
  assert.equal(parsed.length, 0);
  assert.equal(skipped.done, 1);

  const prompt = helpPrompt({
    from: "微信「朋友B」",
    doing: "",
    points: ["朋友B：我有个朋友要做个PPT，你方便帮忙吗"],
    todos: true,
  }, []);
  assert.match(prompt, /牵线.*转达人|真正需求方/, "初次待办抽取应提示区分牵线人与真正需求方");
  assert.match(prompt, /两百一|不同计价单位/, "初次待办抽取应提示数字保真与计价口径隔离");
  assert.match(prompt, /开玩笑/, "帮办规则应明确熟人开玩笑不算推掉");
  assert.match(prompt, /音视频.*转成文字|转写工具/, "帮办规则应显式覆盖音视频转文字");
});

test("🔗 音视频转文字兜底 + 待办点头记账才给帮办、拒绝不加帮办（2026-12-10 主人定）", () => {
  const tr1 = deliverOfferFor([{ what: "朋友A要：把示例录音01.mp4转成文字", quote: "帮我转文字", mine: true }]);
  assert.ok(tr1, "音视频转文字应自动产出帮办提议");
  assert.match(tr1!.ask, /示例录音01\.mp4.*转成文字/);
  assert.match(tr1!.task, /转写工具.*文字稿/);
  assert.equal(tr1!.deliver.files, "文字稿");

  resetEventOffersForTest({
    items: [
      { ...offer("event:staged-1", T - 1000), gatedByTodoOfferId: 9001 },
      { ...offer("event:staged-2", T - 1000), gatedByTodoOfferId: 9002 },
    ],
    lastOfferAt: 0,
  });
  assert.equal(openEventOffers(T).length, 0, "未点头记录待办前，暂存帮办不得提前放出");
  assert.equal(pickEventOffer({ items: [{ ...offer("event:staged-1", T - 1000), gatedByTodoOfferId: 9001 }], lastOfferAt: 0 }, T), null);

  assert.equal(settleTodoOfferHelp({ todoOfferId: 9001, accepted: false, source: "微信·朋友A", now: T }), 0);
  assert.equal(eventOfferById("event:staged-1"), null, "拒绝待办后暂存帮办应被移除");
  assert.equal(openEventOffers(T).length, 0);

  assert.equal(settleTodoOfferHelp({ todoOfferId: 9002, accepted: true, source: "微信·朋友A", now: T }), 1);
  assert.deepEqual(openEventOffers(T).map((x) => x.id), ["event:staged-2"]);

  assert.equal(
    settleTodoOfferHelp({
      todoOfferId: 9003,
      accepted: true,
      source: "微信·朋友B",
      acceptedItems: [{ title: "朋友B要：把访谈音频.m4a转成文字", quote: "帮我转文字" }],
      now: T + 1000,
    }),
    1,
  );
  const autoOffer = eventOfferById("todo-offer:9003");
  assert.ok(autoOffer && /访谈音频\.m4a.*转成文字/.test(autoOffer.ask));
  assert.ok(openEventOffers(T + 1000).some((x) => x.id === "todo-offer:9003"));

  assert.equal(shouldGateOfferByTodo({ task: "【快查】某工具的用法" }), false, "【快查】轻量帮查应直接放行");
  assert.equal(shouldGateOfferByTodo({ task: "查一下明天会议室在哪" }), false, "纯轻量查询应直接放行");
  assert.equal(shouldGateOfferByTodo({ task: "【只拟不发】拟一句问朋友A的话：确认截止时间" }), false, "纯拟一句回复应直接放行");
  assert.equal(shouldGateOfferByTodo({ task: "起草「产品汇报PPT」", deliver: { files: "PPT", todo: "做PPT" } }), true, "交付型帮办应等点头记待办");
  assert.equal(shouldGateOfferByTodo({ task: "整理成一份完整的调研报告文档" }), true, "产出文档型帮办应等点头记待办");
  resetEventOffersForTest();
});

test("🔁 临时故障（402 余额不足 / 限流 / 断网）识别与自动补抽队列", async () => {
  const { isTransientHelpError, pendingHelpRetryCount, flushPendingHelpRetries, _clearPendingHelpRetriesForTest } = await import("./eventOffers");
  _clearPendingHelpRetriesForTest();
  assert.equal(isTransientHelpError(new Error("402 Insufficient Balance")), true);
  assert.equal(isTransientHelpError(new Error("fetch failed")), true);
  assert.equal(isTransientHelpError(new Error("429 Too Many Requests")), true);
  assert.equal(isTransientHelpError(new Error("HTTP 503 Service Unavailable")), true);
  assert.equal(isTransientHelpError(new Error("invalid json syntax")), false);
  assert.equal(pendingHelpRetryCount(), 0);
  assert.equal(await flushPendingHelpRetries(Date.now()), 0);
});

test("👥 群内多人协作跨批改期：主人在前文已参与分工，本批队友敲定中午搬东西时不被误拦且不被 now=true 吞掉", async () => {
  const { ownerParticipatedInGroupThread, parseChatTodos } = await import("./eventOffers");
  const before = [
    "队友甲：这个设备太重了，有能搭把手的吗",
    "我（主人自己）：我现在在，里面两个加我再叫一个就行",
    "队友甲：那等我下课立马过来",
  ];
  const points = [
    "队友乙：不是12点吗",
    "队友甲：11点35下课，过来搬完擦完我还得上课",
  ];
  assert.equal(ownerParticipatedInGroupThread(points, before), true);
  assert.equal(
    ownerParticipatedInGroupThread(points, [...before, "我（主人自己）：算了我不去了，我没空"]),
    false,
  );

  const skipped = { now: 0, done: 0, other: 0, taken: 0, immediateItems: [] as any[] };
  const raw = JSON.stringify({
    todos: [
      {
        what: "中午12点一起搬设备并整理",
        quote: "不是12点吗",
        mine: false,
        now: true,
        done: false,
      },
    ],
  });
  const picks = parseChatTodos(raw, points, skipped, "微信群「项目测试群」", {
    aliases: [],
    inClass: false,
    before,
  });
  assert.equal(picks.length, 1, "主人已在前文参与协作，队友敲定 12 点搬设备不应被 notForOwner 或 now=true 丢掉");
  assert.equal(picks[0].mine, true);
  assert.equal(skipped.other, 0);
  assert.equal(skipped.now, 0);
});

test("🎙 随身听同窗开头叫名 + 主人开口一问一答后交代任务放行，纯旁人互聊仍拦住（2026-12-11）", () => {
  const points = [
    "旁边的人：小林，你有电动车吗",
    "我（主人自己）：下周三下午和周五下午值班",
    "旁边的人：那你周一抽个时间，东西都在驿站，所以你帮我到时候取一下好不好",
  ];
  const raw = JSON.stringify({
    todos: [
      {
        what: "下周一帮同事去驿站取快递",
        quote: "那你周一抽个时间，东西都在驿站，所以你帮我到时候取一下好不好",
        mine: true,
        now: false,
        done: false,
      },
    ],
  });
  const skipped = { now: 0, done: 0, other: 0, taken: 0 };
  const picks = parseChatTodos(raw, points, skipped, "手机随身听", { aliases: ["小林"], inClass: false });
  assert.equal(picks.length, 1, "同窗已点名且主人参与对话，第二人称托付应放行");
  assert.equal(skipped.other, 0);

  const points2 = [
    "我（主人自己）：我周二下午有空",
    "旁边的人：那麻烦你周二下午把那份样本带一下",
  ];
  const raw2 = JSON.stringify({
    todos: [{ what: "周二下午带样本", quote: "那麻烦你周二下午把那份样本带一下", mine: true }],
  });
  assert.equal(parseChatTodos(raw2, points2, undefined, "手机随身听", { aliases: ["小林"], inClass: false }).length, 1);

  const bystanderPoints = [
    "旁边的人：这份材料你改一下再发给我",
    "旁边的人：行我晚点弄",
  ];
  const rawBystander = JSON.stringify({
    todos: [{ what: "改材料", quote: "这份材料你改一下再发给我", mine: true }],
  });
  assert.equal(
    parseChatTodos(rawBystander, bystanderPoints, undefined, "手机随身听", { aliases: ["小林"], inClass: false }).length,
    0,
    "整窗未点名且主人未开口的旁人对话必须继续拦截",
  );
});

test("🎙 随身听语音复核：支持多轮话题上下文 + grounding 锚点消歧课程名，且不误杀消歧后的通顺标题", async () => {
  const { reviewSpokenTodos } = await import("./spokenTodo");
  let seenUser = "";
  let seenSystem = "";
  const mockJudge = async (req: { system: string; user: string }) => {
    seenSystem = req.system;
    seenUser = req.user;
    return JSON.stringify({
      items: [
        {
          id: 0,
          state: "pending",
          title: "周六把合规实务汇报PPT和讲稿发到群里",
          evidence: "周六白天我把 p p t 和讲老发开",
        },
      ],
    });
  };
  const contextLines = [
    "旁边的人：合规实务汇报是下周吗",
    "旁边的人：不知道我也没去",
    "我（主人自己）：合规实务下周几周三是吧",
    "旁边的人：周三上午",
    "我（主人自己）：今天白天吧周六白天我把 p p t 和讲老发开",
    "旁边的人：说好的会把 p p t 发群里去",
  ];
  const kept = await reviewSpokenTodos(
    mockJudge,
    [{ what: "周六把PPT和讲稿发给老发开", quote: "今天白天吧周六白天我把 p p t 和讲老发开" }],
    () => contextLines,
    { grounding: "挂着待办：合规实务小组作业（下周三上午首次汇报）" },
  );
  assert.match(seenSystem, /严禁把听写错字硬编成不存在的人名/);
  assert.match(seenUser, /合规实务小组作业/);
  assert.equal(kept.length, 1, "结合上下文与 grounding 消歧后的通顺标题必须通过 whatFits 校验");
  assert.equal(kept[0].what, "周六把合规实务汇报PPT和讲稿发到群里");
});

test("多人商量时间时，参与讨论不等于接手别人的日程", () => {
  const from = "微信群「实验室」";
  const pick = (q: string, what: string, after: string[] = [], mine = true, actor = "") =>
    parseChatTodos(JSON.stringify({ todos: [{ what, quote: q, mine, actor }] }),
      ["我（主人自己）：我也来参加展览", q, ...after], undefined, from, { inClass: false, aliases: ["小橙"] });
  assert.equal(pick("甲：我还要去看牙", "下午看牙").length, 0);
  assert.equal(pick("甲：两点和四点要上课", "甲：两点和四点上课").length, 0);
  assert.equal(pick("甲：值守", "甲要轮班到三点", ["甲：三点结束"]).length, 0);
  assert.equal(pick("甲：调试仪器", "调试仪器", ["乙：六点结束"], false).length, 0);
  assert.equal(pick("甲：调试仪器", "调试仪器", [], true, "peer").length, 0);
  assert.equal(pick("甲：各队选派一位代表参加观摩", "参加观摩", ["乙：谁来写文案", "我（主人自己）：我来写文案"]).length, 0);
  assert.equal(pick("甲：各队选派一位代表参加观摩", "参加观摩", ["我（主人自己）：我来吧"]).length, 1);
  assert.equal(pick("甲：各队选派一位代表参加观摩，@小橙你去", "参加观摩").length, 1);
  const forwarded = "我（主人自己） 转发了聊天记录：甲：各队选派一位代表参加观摩";
  const sub = { what: "参加观摩", quote: "甲：各队选派一位代表参加观摩", mine: true };
  assert.equal(parseChatTodos(JSON.stringify({ todos: [sub] }), [forwarded], undefined, from).length, 0);
  assert.equal(parseChatTodos(JSON.stringify({ todos: [sub] }), [forwarded, "我（主人自己）：我来吧"], undefined, from).length, 1);
  assert.equal(pick("甲：请大家周六上午布展", "周六布展", [], false).length, 1);
  assert.equal(pick("甲：我想请你帮我画插图", "给甲画插图").length, 1);
});

test("全员到场从新正文补一张确认卡，旧日期、可选邀请、取消与歧义时间不补", async () => {
  const { supplementAttendance } = await import("./eventOffers");
  const said = Date.parse("2026-03-06T04:00:00Z");
  const now = said + 7200_000;
  const quoted = "甲：（回复 乙「上次定于3月5日8点，后取消」）[引用] ";
  const body = "‼️【通知】观星演练调整至3月7日（周六）7：30，请大家准时参加～@所有人";
  const check = (...points: string[]) => supplementAttendance([], points, points.map(() => said), now, now);
  const res = check(quoted + body);
  assert.equal(res.length, 1);
  assert.equal(res[0].quote, body);
  assert.equal(res[0].what, "参加观星演练");
  assert.equal(res[0].attendance?.atMs, said);
  assert.equal(res[0].attendance?.dueAt, "2026-03-06T23:30:00.000Z");
  assert.equal(check("乙：化石修复课定于明天上午九点，请全体成员按时出席").length, 1);
  assert.equal(check("甲：明天上午9点举行入馆培训，请各位准时出席")[0]?.what, "参加入馆培训");
  assert.equal(check(quoted + body, "甲：演练取消，另行通知").length, 0);
  assert.equal(check(quoted + body, "我（主人自己）：我去不了").length, 0);
  assert.equal(check(quoted + body, "乙：这次会取消吗？").length, 1);
  assert.equal(check(quoted + body, quoted + body.replace("7：30", "8：30")).length, 1);
  for (const msg of ["观星演练在明天，请大家准时到场", "研讨会在明天9点，请大家自愿参加",
    "明天八点需要一名代表出席，请大家准时到场", "走读安排定于明天8点或9点，请大家准时参加",
    "资料核对定于明天9点，请大家注意形象", "观星演练定于今天9点，请大家准时参加"]) {
    assert.equal(check("甲：" + msg).length, 0, msg);
  }
  const stale = parseChatTodos(JSON.stringify({ todos: [{ what: "去观星", quote: "上次定于3月5日8点", mine: true }] }), [quoted + body], undefined, "微信群「观星」");
  assert.equal(stale.length, 0);
  const existing = { what: "准时参加观星演练", quote: "请大家准时参加", mine: true };
  assert.equal(supplementAttendance([existing], [quoted + body], undefined, said, now).length, 1);
  assert.equal(supplementAttendance([existing], [quoted + body, "甲：演练取消"], undefined, said, now).length, 0);
});

test("★★ 句首只是搭腔/附和话头或转折后另说日程，不误判成「别人自己的事」（2026-12-15）", async () => {
  const { ownLineAboutOther, parseChatTodos } = await import("./eventOffers");
  assert.equal(ownLineAboutOther("我（主人自己）：你说的对但是1.8上午9点C201专业课考试"), false, "「你说的对」是附和话头，考试是正事");
  assert.equal(ownLineAboutOther("我（主人自己）：你说得没错，不过下周五下午两点要交报告"), false);
  assert.equal(ownLineAboutOther("我（主人自己）：你看，明天上午9点开会"), false);
  assert.equal(ownLineAboutOther("我（主人自己）：你知道吗，1月8号上午9点考试"), false);
  assert.equal(ownLineAboutOther("我（主人自己）：你明天去玩吧，反正1.8上午9点考试"), false);
  assert.equal(ownLineAboutOther("我（主人自己）：你说的对但是你周五还得答辩"), true, "转折后主语仍是「你」");
  assert.equal(ownLineAboutOther("我（主人自己）：你看你明天还得去医院"), true);
  assert.equal(ownLineAboutOther("我（主人自己）：你看看这个表明天交"), true, "让对方看表");
  assert.equal(ownLineAboutOther("我（主人自己）：你周五讲，不过别忘了带电脑"), true, "转折后是叮嘱对方");

  const points = ["我（主人自己）：你说的对但是1.8上午9点C201专业课考试", "小周：啥时候说的"];
  const raw = JSON.stringify({ todos: [{ what: "1月8日上午9点C201专业课考试", quote: "你说的对但是1.8上午9点C201专业课考试", mine: true }] });
  const skipped = { now: 0, other: 0 };
  const got = parseChatTodos(raw, points, skipped, "微信群「课程群」");
  assert.equal(got.length, 1);
  assert.equal(skipped.other, 0);
});

test("★★ 群聊同人连发拆句（题目 + @他 + 交作业）：待办归属、点名识别与 checkNeed 均连贯生效，跨发言人不乱拼（2026-12-15）", async () => {
  const { parseChatTodos, checkNeed, chatOfferBlocked, deliverOfferFor } = await import("./eventOffers");
  const { explicitForOwner } = await import("./chatHabit");
  const from = "微信群「选修课群」";
  const burst = [
    "小周：数字医疗企业成长的五个关键因素，为什么？1.不超过五个 2.排序 3.解释 4.要有文献和数据依据 5.体系化",
    "小周：@阿明",
    "小周：交作业",
  ];
  const aliases = ["阿明"];

  const p1 = parseChatTodos(
    JSON.stringify({ todos: [{ what: "完成数字医疗企业成长五因素作业", quote: "数字医疗企业成长的五个关键因素，为什么？", mine: false }] }),
    burst, undefined, from, { aliases, inClass: false },
  );
  assert.equal(p1.length, 1);
  assert.equal(p1[0].mine, true);
  assert.equal(explicitForOwner(p1[0], burst, [{ alias: "阿明" }]), true);

  const p2 = parseChatTodos(
    JSON.stringify({ todos: [{ what: "完成数字医疗企业成长五因素作业", quote: "交作业", mine: true }] }),
    burst, undefined, from, { aliases, inClass: false },
  );
  assert.equal(p2.length, 1, "同人连发里的 3 字指令句不再被 <4 字静默吞掉");
  const p3 = parseChatTodos(
    JSON.stringify({ todos: [{ what: "完成数字医疗企业成长五因素作业", quote: "@阿明 交作业", mine: true }] }),
    burst, undefined, from, { aliases, inClass: false },
  );
  assert.equal(p3.length, 1, "同人连发跨行引文可命中");

  const isolated = parseChatTodos(
    JSON.stringify({ todos: [{ what: "交作业", quote: "交作业", mine: true }] }),
    ["小周：交作业"], undefined, from, { aliases, inClass: false },
  );
  assert.equal(isolated.length, 0, "孤立 3 字不放行");
  const diffSpeaker = parseChatTodos(
    JSON.stringify({ todos: [{ what: "交作业", quote: "@阿明 交作业", mine: true }] }),
    ["小周：@阿明", "老李：交作业"], undefined, from, { aliases, inClass: false },
  );
  assert.equal(diffSpeaker.length, 0, "不同发言人不跨行合并");

  const offerRaw = JSON.stringify({
    need: "有人等他", goal: 0, use: "整理文献数据并起草课程论述题作业",
    ask: "要我先帮你查文献数据并搭框架起草这份作业吗？",
    task: "查文献与公开数据并起草数字医疗企业成长五因素初稿",
    how: "deliver", q: "", why: "群里小周发了作业题目并@阿明催交作业",
    quote: "数字医疗企业成长的五个关键因素，为什么？",
  });
  const checked = checkNeed(offerRaw, { from, points: burst }, []);
  assert.ok(!("blocked" in checked), `群聊同人连发应通过 checkNeed：${"blocked" in checked ? checked.blocked : ""}`);
  assert.equal(chatOfferBlocked({ from, points: burst, before: ["小周：上次讲过"] }, JSON.stringify({ quote: "@阿明 交作业" }), Date.now()), "");

  const casualQ = checkNeed(
    JSON.stringify({ need: "有人等他", goal: 0, use: "回答群里提问", quote: "大家知道这个概念吗？" }),
    { from, points: ["小周：大家知道这个概念吗？"] }, [],
  );
  assert.ok("blocked" in casualQ, "群聊普通问句不放行");

  const hwOffer = deliverOfferFor([{ what: "完成雨课堂作业", quote: "好像有个雨课堂的作业", mine: true }], burst);
  assert.ok(hwOffer, "带明确题目与文献数据要求的书面作业应生成起草帮办");
  assert.match(hwOffer!.ask, /查资料并起草/);
  assert.equal(deliverOfferFor([{ what: "完成雨课堂签到", quote: "记得雨课堂签到", mine: true }], ["小周：记得雨课堂签到"]), null, "签到不触发起草");
  assert.equal(deliverOfferFor([{ what: "交作业", quote: "记得交作业", mine: true }], ["小周：记得交作业"]), null, "无具体题目要求不乱触发");
});

test("🚫 群聊明确 @别人 布置的个人任务，即便模型误标 mine=true 也由代码硬拦；@所有人 和 @主人别名 正常放行", async () => {
  const { explicitAtOtherInGroup, parseChatTodos } = await import("./eventOffers");
  const from = "微信群「项目大群」";
  assert.equal(explicitAtOtherInGroup(from, "张老师：@李明 明天下午三点前把预算表发我邮箱", ["小橙"]), true);
  assert.equal(explicitAtOtherInGroup(from, "张老师：@小橙 明天下午三点前把预算表发我邮箱", ["小橙"]), false);
  assert.equal(explicitAtOtherInGroup(from, "负责人：麻烦大家把上次的任务完成后发在群里 @所有人", ["小橙"]), false);

  const rawHallucinatedMine = JSON.stringify({
    todos: [{ what: "明天下午三点前把预算表发给张老师", quote: "@李明 明天下午三点前把预算表发我邮箱", mine: true }],
  });
  const skipped = { now: 0, other: 0 };
  const got = parseChatTodos(
    rawHallucinatedMine,
    ["张老师：@李明 明天下午三点前把预算表发我邮箱"],
    skipped,
    from,
    { aliases: ["小橙"], inClass: false },
  );
  assert.equal(got.length, 0, "明确 @别人 的群聊任务绝不能因模型误判 mine=true 漏进主人待办");
  assert.equal(skipped.other, 1);
});

test("🛡 电脑麦克风来源标注准确 + 主人向身边人省略主语发问/调侃不误抽成待办", async () => {
  const { ownLineNotTodo } = await import("./ownLine");
  const { parseChatTodos } = await import("./eventOffers");
  const { resolveAmbientTodoSourceName } = await import("../screenrec/extract");

  assert.equal(resolveAmbientTodoSourceName(null, "电脑麦克风"), "电脑麦克风");
  assert.equal(resolveAmbientTodoSourceName(null, "手表麦克风"), "手表麦克风");
  assert.equal(resolveAmbientTodoSourceName("开会", "电脑麦克风"), "线下会议·随身听");
  assert.equal(resolveAmbientTodoSourceName(null, "手机麦克风"), "手机随身听");

  assert.equal(ownLineNotTodo("我（主人自己）：这回玩完打算歇多久啊"), true);
  assert.equal(ownLineNotTodo("我（主人自己）：晚上打算吃啥"), true);
  assert.equal(ownLineNotTodo("我（主人自己）：明天准备几点起"), true);
  assert.equal(ownLineNotTodo("我（主人自己）：我打算周五把报告写完"), false);
  assert.equal(ownLineNotTodo("我（主人自己）：明天我去把表交了"), false);

  const skipped = { now: 0, other: 0 };
  const got = parseChatTodos(
    JSON.stringify({
      todos: [
        { what: "宣布休息时长", quote: "这回玩完打算歇多久啊", mine: true },
        { what: "把桌子擦一下", quote: "你待会把桌子擦一下", mine: false },
      ],
    }),
    ["我（主人自己）：这回玩完打算歇多久啊", "旁边的人：你待会把桌子擦一下"],
    skipped,
    "电脑麦克风",
    { aliases: ["小橙"], inClass: false },
  );
  assert.equal(got.length, 0, "电脑麦克风里自己的调侃问句与未点名旁人话都不应误抽为待办");
});

test("🔁 预算护栏暂停视为临时故障入队补抽 + 多人排班/考场表按主人姓名精准锁行、拦截他人房号", async () => {
  const { isTransientHelpError, enqueueHelpRetry, flushPendingHelpRetries, pendingHelpRetryCount, _clearPendingHelpRetriesForTest, parseChatTodos } = await import("./eventOffers");
  const { todoPrompt, wrongRosterSlotForOwner, parseThreadTodo } = await import("../observed/threadTodo");

  assert.equal(isTransientHelpError(new Error("今日云端预算护栏已暂停非交互调用（当前已用 ¥3.10）")), true);
  _clearPendingHelpRetriesForTest();
  const t0 = 1_700_000_000_000;
  enqueueHelpRetry(
    { groupId: "wx:budget-test:1", from: "微信·学长", doing: "", points: ["学长：明天交表"], todos: true },
    [],
    t0,
    15 * 60_000,
  );
  assert.equal(pendingHelpRetryCount(), 1);
  assert.equal(await flushPendingHelpRetries(t0 + 60_000, async () => null), 0, "15 分钟退避期内不提前空转");
  let retried = 0;
  assert.equal(await flushPendingHelpRetries(t0 + 16 * 60_000, async () => { retried++; return null; }), 1);
  assert.equal(retried, 1);
  _clearPendingHelpRetriesForTest();

  const roster = "学长：12日下午：A102 14-16点 小甲、小乙 13日下午：A101 14-16点 小丙、林小橙 13日下午：A104 14-16点 小丁、小戊";
  assert.equal(wrongRosterSlotForOwner("12日14-16点去A102监考", roster, ["林小橙"]), true);
  assert.equal(wrongRosterSlotForOwner("13日14-16点去A104监考", roster, ["林小橙"]), true);
  assert.equal(wrongRosterSlotForOwner("13日14-16点去A101监考", roster, ["林小橙"]), false);

  const chatRaw = JSON.stringify({
    todos: [
      { what: "12日14-16点去A102监考", quote: roster, mine: true },
      { what: "13日14-16点去A101监考", quote: roster, mine: true },
      { what: "13日14-16点去A104监考", quote: roster, mine: true },
    ],
  });
  const chatPicks = parseChatTodos(chatRaw, [roster, "我（主人自己）：好的学长"], { now: 0, other: 0 }, "微信·学长", { aliases: ["林小橙"], inClass: false });
  assert.equal(chatPicks.length, 1);
  assert.match(chatPicks[0].what, /A101/);

  const fakeSeg = { id: "s1", at: t0, endAt: t0 + 1000, channel: "chat", label: "学长", doing: "微信·学长", gist: roster, people: [] } as never;
  const fakeEp = { id: "e1", at: t0, endAt: t0 + 1000, channel: "chat", label: "学长", segs: [fakeSeg] } as never;
  const fakeThread = { id: "t1", title: "监考排班", segIds: ["s1"], episodeIds: ["e1"], firstAt: t0, lastAt: t0 + 1000, last: fakeEp } as never;
  const promptText = todoPrompt(fakeThread, [fakeEp], new Map(), [], ["林小橙", "小橙"]);
  assert.match(promptText, /主人姓名与常用称呼/);
  assert.match(promptText, /林小橙/);

  const threadRaw = JSON.stringify({
    todos: [
      { userTodo: "12日去A102监考", appTask: null, kind: null, quote: roster },
      { userTodo: "13日去A101监考", appTask: null, kind: null, quote: roster },
    ],
  });
  const threadPicks = parseThreadTodo(threadRaw, fakeThread, [fakeEp], new Map(), ["林小橙"]);
  assert.equal(threadPicks?.length, 1);
  assert.match(threadPicks![0].userTodo!, /A101/);
});

test("🛡 帮办目标按段相关过滤：视频/文件传输助手/无关群聊不灌入挂着待办，真正沾边时正常带上", async () => {
  const { filterRelevantGoalsForHelp } = await import("./eventOffers");
  const goals = [
    "今天17:00前填写学生骨干问卷",
    "12.29 卫生政策18组汇报：PPT补组员学号姓名",
    "完成AI课程大作业：爬数据建RAG问答库",
  ];
  assert.deepEqual(
    filterRelevantGoalsForHelp({ from: "视频·哔哩哔哩 里的「AI指挥打游戏」", points: ["今天看个游戏视频"] }, goals),
    [],
  );
  assert.deepEqual(
    filterRelevantGoalsForHelp({ from: "微信·文件传输助手", points: ["我（主人自己）：发了链接问卷"] }, goals),
    [],
  );
  assert.deepEqual(
    filterRelevantGoalsForHelp({ from: "微信群「游戏闲聊群」", points: ["队友A：今晚八点开黑吗", "我（主人自己）：吃完了"] }, goals),
    [],
  );
  assert.deepEqual(
    filterRelevantGoalsForHelp({ from: "微信群「18小组」", points: ["同学甲：大家把学号姓名发群里一下"] }, goals),
    ["12.29 卫生政策18组汇报：PPT补组员学号姓名"],
  );
  assert.deepEqual(
    filterRelevantGoalsForHelp({ from: "随身麦克风", points: ["老师：下周检查 RAG 问答库的展示"] }, goals),
    ["完成AI课程大作业：爬数据建RAG问答库"],
  );
  // 泛文件格式词（PPT / docx）与泛词（讲稿 / 汇报）绝不跨课程把无关汇报目标灌进帮办
  assert.deepEqual(
    filterRelevantGoalsForHelp(
      { from: "微信群「法学专题小组」", points: ["我（主人自己） 发来文件：制度专题_19页讲稿.docx", "队友：PPT 和讲稿都齐了"] },
      [
        "12.29 公共管理18组汇报：本人负责第二章上台，PPT补组员学号姓名",
        "1月1日前配合同学完成法学专题 PPT 及讲稿",
      ],
    ),
    ["1月1日前配合同学完成法学专题 PPT 及讲稿"],
  );
});

test("🛡 自己刚发进群的成品文件不反问整理；督促/线上答题/打印代交绝不走 deliverOfferFor 起草帮办", async () => {
  const { checkNeed, deliverOfferFor } = await import("./eventOffers");
  const sentSeg = {
    from: "微信群「法学专题小组」",
    points: ["我（主人自己） 发来文件：制度专题_19页讲稿.docx"],
  };
  const selfSentOffer = JSON.stringify({
    need: "挂着的事要用",
    goal: 1,
    use: "用于上台汇报讲解",
    ask: "要我先帮你把这份19页讲稿整理成逐字稿吗？",
    task: "读取Word文档整理成逐字稿",
    quote: "发来文件：制度专题_19页讲稿.docx",
  });
  const checked = checkNeed(selfSentOffer, sentSeg, ["1月1日前完成法学专题讲稿"]);
  assert.ok("blocked" in checked && /刚发出去的成品/.test(checked.blocked), "主人自己发出的成品文件绝不再反问整理");

  assert.equal(
    deliverOfferFor([{ what: "周三督促汇报同学早点到场", quote: "周三提醒汇报同学早点来", mine: true, file: "PPT 和讲稿" }]),
    null,
  );
  assert.equal(
    deliverOfferFor([{ what: "完成综合作业答题（截止时间：12月28日20:00）", quote: "综合作业答题", mine: true, file: "文档" }]),
    null,
  );
  assert.equal(
    deliverOfferFor([{ what: "打印同学的论文并代为提交", quote: "帮我打印一下论文交上去", mine: true, file: "报告" }]),
    null,
  );
});

test("🔁 无损跨天前文（recentChatContext）+ 重启中断在途 WAL 自动续抽", async () => {
  const os = await import("node:os");
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { closeObservedForTest, initObserved, recentChatContext, recordObserved } = await import("../observed/store");
  const {
    beginInflightHelpWal,
    finishInflightHelpWal,
    recoverInflightHelpWal,
    flushPendingHelpRetries,
    pendingHelpRetryCount,
    _setInflightFileForTest,
    _clearPendingHelpRetriesForTest,
  } = await import("./eventOffers");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-ktv-ctx-"));
  try {
    initObserved(path.join(tmpDir, "obs.db"));
    const tDay1 = Date.parse("2026-12-21T18:36:00+08:00");
    const tDay3 = Date.parse("2026-12-23T11:30:00+08:00");
    recordObserved({
      channel: "chat",
      sourceLabel: "排练小队",
      doing: "微信群聊·排练小队",
      fromMs: tDay1,
      toMs: tDay1,
      groupId: "wx:1001@chatroom:1797849360",
      points: ["队友甲 发来文件：年会合唱分工与排练卡.docx", "队友甲：我们啥时候练一下"],
    });
    recordObserved({
      channel: "chat",
      sourceLabel: "排练小队",
      doing: "微信群聊·排练小队",
      fromMs: tDay1 + 60_000,
      toMs: tDay1 + 60_000,
      groupId: "wx:1001@chatroom:1797849420",
      localOnly: true,
      points: ["队友甲：这条私密测试绝不能透出"],
    });
    const ctx = recentChatContext("排练小队", tDay3, { limit: 20, conversationId: "1001@chatroom" });
    assert.equal(ctx.lines.length, 2, "40 小时跨天仍无损捞回原始前文，且过滤 localOnly");
    assert.equal(ctx.times.length, 2);
    assert.ok(ctx.lines[0].includes("排练卡.docx"));
    assert.ok(!ctx.lines.some((l) => l.includes("绝不能透出")));

    _clearPendingHelpRetriesForTest();
    const walPath = path.join(tmpDir, "inflight.json");
    _setInflightFileForTest(walPath);
    const seg = {
      groupId: "wx:1001@chatroom:1797849900",
      from: "微信群「排练小队」",
      doing: "微信群聊·排练小队",
      points: ["队友丙：那这样就周三下午三四吧"],
      todos: true,
      atMs: tDay1 + 120_000,
    };
    beginInflightHelpWal(seg, [], tDay1 + 125_000);
    assert.ok(fs.existsSync(walPath), "在途 WAL 应落盘");

    const recovered = recoverInflightHelpWal(tDay1 + 130_000);
    assert.equal(recovered, 1);
    assert.equal(pendingHelpRetryCount(), 1);
    assert.ok(!fs.existsSync(walPath), "恢复后清空旧 WAL 文件");

    let replayedGroup = "";
    const ran = await flushPendingHelpRetries(tDay1 + 145_000, async (s) => {
      replayedGroup = s.groupId;
      return null;
    });
    assert.equal(ran, 1);
    assert.equal(replayedGroup, seg.groupId);

    beginInflightHelpWal(seg, [], tDay1 + 150_000);
    finishInflightHelpWal(seg.groupId);
    assert.ok(!fs.existsSync(walPath), "正常完成后立即清理 WAL");
  } finally {
    _setInflightFileForTest(null);
    _clearPendingHelpRetriesForTest();
    closeObservedForTest();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("🔁 截图+聊天帮办全链去重：剥离句首 ISO 日期与截断尾缀、askedRecently 覆盖暂存帮办、解锁与作答自动消重", async () => {
  const { askedRecently, duplicateOfferReason, sweepDuplicateOpenEventOffers } = await import("./eventOffers");

  const d = deliverOfferFor([{
    what: "2027-01-08 1 月 8 日前提交文字版报告至 test@example.com（",
    quote: "文字版的报告请于1月8日前提交",
    mine: true,
    file: "报告",
  }]);
  assert.ok(d);
  assert.equal(d!.ask, "要我先帮你起草「文字版报告」吗？");

  const t0 = Date.parse("2026-12-23T16:55:29+08:00");
  const gatedShot: EventOffer = {
    id: "event:phone:shot1:1001",
    from: "手机截图",
    ask: d!.ask,
    task: d!.task,
    why: "他要交的：文字版报告",
    at: t0,
    weight: 2,
    deliver: d!.deliver,
    gatedByTodoOfferId: 1001,
  };
  assert.equal(askedRecently([], [gatedShot], t0 + 23_000).asks.length, 0, "默认 askedRecently 仍保持未展示暂存帮办不占坑");
  const recentWithGated = askedRecently([], [gatedShot], t0 + 23_000, { includeGated: true });
  assert.ok(recentWithGated.asks.includes(d!.ask), "合并进同一待确认卡片时应看见活跃暂存帮办");
  assert.ok(
    duplicateOfferReason({ ask: "要我先帮你起草文字版报告并整理好提交吗？", task: "起草文字版报告初稿并准备发送" }, recentWithGated),
    "同交付物不同措辞的聊天帮办应被 duplicateOfferReason 拦下",
  );

  const chatTwin: EventOffer = {
    id: "event:wx:grp1:1002",
    from: "微信群「课程讨论群」",
    ask: "要我先帮你起草文字版报告并整理好提交吗？",
    task: "起草文字版报告初稿，按组号命名并准备发送至指定邮箱",
    why: "有人等他",
    at: t0 + 23_000,
    weight: 3,
  };
  resetEventOffersForTest({ items: [gatedShot, chatTwin], lastOfferAt: 0 });
  const unlocked = settleTodoOfferHelp({
    todoOfferId: 1001,
    accepted: true,
    source: "微信群「课程小组」",
    acceptedItems: [{ title: "晚上完成文字版报告（1月8日前提交）", quote: "那我晚上搞吧" }],
    now: t0 + 12 * 60_000,
  });
  assert.equal(unlocked, 0, "已有同类未用帮办存在时，暂存帮办应跳过放出并移除");
  assert.deepEqual(openEventOffers(t0 + 12 * 60_000).map((x) => x.id), ["event:wx:grp1:1002"]);

  const staleShot: EventOffer = {
    id: "event:phone:shot1:2001",
    from: "手机截图",
    ask: "要我先帮你起草「2027-01-08 1 月 8 日前提」吗？",
    task: "起草「2027-01-08 1 月 8 日前提交文字版报告至 test@example.com（」，要交的是报告",
    why: "他要交的",
    at: t0 + 12 * 60_000,
    deliver: { files: "报告", todo: "2027-01-08 1 月 8 日前提交文字版报告至 test@example.com（" },
  };
  resetEventOffersForTest({ items: [staleShot, { ...chatTwin, used: true }], lastOfferAt: 0 });
  assert.equal(sweepDuplicateOpenEventOffers(t0 + 15 * 60_000), 1, "已处理一条时应巡检清掉同交付物残留卡");
  assert.deepEqual(openEventOffers(t0 + 15 * 60_000), []);

  resetEventOffersForTest({ items: [{ ...staleShot }, { ...chatTwin }], lastOfferAt: 0 });
  answeredEventOffer(chatTwin.id, t0 + 16 * 60_000);
  assert.deepEqual(openEventOffers(t0 + 16 * 60_000), [], "作答其中一条应同步收掉重复兄弟卡");
});

test("🙋 帮办召回与保活升级：待办绑定帮办 72h 保活 + 多项待办批量补出 + 私聊协作纠偏 + 跨来源防重复", async () => {
  const { TODO_OFFER_TTL_MS, addEventOffer, checkNeed } = await import("./eventOffers");

  const prepOffer: EventOffer = {
    id: "event:todo-prep:301",
    from: "待办",
    ask: "「用个体数据做分层亚组疗效数据」要做数据处理和分析，要我先帮你整理出结果和表格吗？",
    task: "完成分层亚组疗效数据分析并整理表格放到任务目录（只产出文件，不替他发送）",
    why: "待办",
    at: T - 18 * H,
    weight: 2,
    deliver: { files: "数据与表格", todo: "用个体数据做分层亚组疗效数据" },
  };
  const chatOffer = offer("event:wx:old", T - 18 * H);
  resetEventOffersForTest({ items: [prepOffer, chatOffer], lastOfferAt: 0 });
  assert.deepEqual(openEventOffers(T).map((x) => x.id), ["event:todo-prep:301"], "待办帮办 18h 后仍可见，普通提议 12h 过期");
  assert.equal(pruneOffers([prepOffer, chatOffer], T).map((x) => x.id).join(","), "event:todo-prep:301");
  assert.equal(openEventOffers(prepOffer.at + TODO_OFFER_TTL_MS + 1).length, 0, "超过 72h 后正常消退");

  resetEventOffersForTest({ items: [], lastOfferAt: 0 });
  const created = settleTodoOfferHelp({
    todoOfferId: 77701,
    accepted: true,
    source: "微信群「研究小组」",
    acceptedItems: [
      { title: "用个体数据做高龄亚组疗效数据（甲 vs 乙）", quote: "把高龄亚组疗效数据算一下" },
      { title: "完成英语小组作业第三部分（英文分析报告）", quote: "第三部分英文分析报告你来写" },
      { title: "查看「课程」群抽签小程序：确认分工", quote: "点开抽签小程序确认分工" },
      { title: "下周去实验楼205监考", quote: "去实验楼205监考" },
    ],
    now: T,
  });
  assert.equal(created, 2, "应为两条电脑可办任务分别补出帮办，跳过小程序查看和监考");
  const opened = openEventOffers(T);
  assert.equal(opened.length, 2);
  assert.ok(opened.some((x) => x.deliver?.files === "数据与表格" && /数据处理/.test(x.ask)));
  assert.ok(opened.some((x) => /英语小组作业第三部分/.test(x.ask) && /英文分析报告/.test(x.deliver?.todo ?? "")));

  const dupAdded = addEventOffer({
    id: "event:todo-prep:888",
    from: "待办",
    ask: "「用个体数据做高龄亚组疗效数据」要做数据处理和分析，要我先帮你整理出结果和表格吗？",
    task: "为「用个体数据做高龄亚组疗效数据」完成数据处理",
    why: "待办",
    at: T + 10_000,
    weight: 2,
    deliver: { files: "数据与表格", todo: "用个体数据做高龄亚组疗效数据" },
  }, T + 10_000);
  assert.equal(dupAdded, false, "已有同主题 todo-offer 在挂时，addEventOffer 不应再叠一张重复卡");

  const dmPartner = { from: "微信·搭档甲", points: ["搭档甲：课程作业还要补一个真实案例进去"] };
  const rescued = checkNeed(
    JSON.stringify({ need: "他自己要", use: "补齐课程作业里的案例部分", quote: "课程作业还要补一个真实案例进去" }),
    dmPartner,
    [],
  );
  assert.ok(!("blocked" in rescued) && rescued.need === "有人等他" && rescued.weight === 3, "私聊搭档协作变更误标「他自己要」应转正为「有人等他」");
  const dmDirect = checkNeed(
    JSON.stringify({ need: "有人等他", use: "提前准备下周汇报PPT", quote: "搭档甲确认下周咱们组是第一个汇报" }),
    { from: "微信·搭档甲", points: ["搭档甲：确认了下周咱们组是第一个汇报"] },
    [],
  );
  assert.ok("blocked" in dmDirect, "原话对不上时仍必须拦截");
  const dmDirectOk = checkNeed(
    JSON.stringify({ need: "有人等他", use: "提前准备下周汇报PPT", quote: "确认了下周咱们组是第一个汇报" }),
    { from: "微信·搭档甲", points: ["搭档甲：确认了下周咱们组是第一个汇报"] },
    [],
  );
  assert.ok(!("blocked" in dmDirectOk) && dmDirectOk.need === "有人等他", "私聊搭档同步汇报变更应放行");

  resetEventOffersForTest();
});

test("🔢 编号认领与抽签覆盖提示词：todos:false 帮办链同样注入代码查表，待认领分工占位不误提「起草」", async () => {
  const { claimHints, helpMessages } = await import("./eventOffers");
  const listLine = "队友甲：我们分工如下：1.负责1、2、3部分、封面、标明分工 2.负责4、5、6部分 3.负责7、8、9部分 4.负责10以及最后PPT的汇总";

  const h1 = claimHints([listLine, "我（主人自己）：3吧"]);
  assert.equal(h1.length, 1);
  assert.match(h1[0], /3\.负责7、8、9部分/);
  assert.match(h1[0], /不是「第3部分」/);

  const [sys, usr] = helpMessages(
    { from: "微信群「课程A小组」", doing: "", before: [listLine], points: ["我（主人自己）：3吧"], todos: false },
    ["下周四课程A小组汇报（PPT制作）"],
  );
  assert.match(sys.content, /选项序号 ≠ 第几部分/);
  assert.match(usr.content, /代码对出来的认领/);
  assert.match(usr.content, /3\.负责7、8、9部分/);

  const lotteryLine = "截图：抽签助手 / PPT制作 / 进行中 已抽1/4 / 1 / ×1 我抽中该项 / 2 / ×1 / 3 / ×1 / 4 / ×1";
  const h2 = claimHints([listLine, "我（主人自己）：3吧", lotteryLine]);
  assert.equal(h2.length, 1);
  assert.match(h2[0], /最新抽签结果「抽签选项1」已覆盖先前认领「3吧」/);
  assert.match(h2[0], /1\.负责1、2、3部分、封面、标明分工/);

  assert.equal(
    deliverOfferFor([{
      what: "领取课程A PPT 分工（1-3/4-6/7-9/10+汇总）",
      quote: "@所有人 大家记得领取一下分工",
      mine: true,
      file: "PPT",
    }]),
    null,
  );
});
