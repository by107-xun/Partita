import assert from "node:assert/strict";
import { explicitForOwner, meetsQuietBar, quietChat } from "./chatHabit";
import { ownLineClaims } from "./ownLine";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ambiguousDoneTarget, chatPlace, closedBubbleText, followupPrompt, matchesEventCompletion, parseFollowups, sharesConcreteTopic, specificCancelTokensOf, stripCompletedPrepClause, stripUnrelatedNextEventClause, validCancelQuote, validCrossChatDone, validGroupDoneQuote, type FollowItem } from "./chatFollowup";
import { closeObservedForTest, initObserved, recentChatLines, recordObserved } from "../observed/store";

const ITEMS: FollowItem[] = [
  { ref: 1, kind: "todo", id: 11, what: "把读书会报名表发给小林", quote: "报名表弄好发我一下", hasDue: false },
  { ref: 2, kind: "offerItem", id: 22, idx: 0, what: "去图书馆找阿杰", quote: "你下完课来图书馆找我", hasDue: false },
  { ref: 3, kind: "eventOffer", id: "event:x", what: "整理一份书单", quote: "提到了下期要读的书", hasDue: true },
];
const POINTS = ["小林：收到了，谢谢", "阿杰：三点吧，明天下午三点", "阿杰：好的", "小林：书单不用整理了，我这有"];
const SAID = Date.parse("2026-10-20T18:00:00+08:00"), NOW = Date.parse("2026-10-20T18:05:00+08:00");

test("🔁 回头看：哪件办完了 / 取消了 / 定了时间 —— 原话真在这批里才算", () => {
  const raw = JSON.stringify({ ask: "", task: "", why: "", followups: [
    { ref: 1, state: "done", when: "", quote: "小林：收到了，谢谢" },
    { ref: 2, state: "time", when: "明天下午三点", quote: "阿杰：三点吧，明天下午三点" },
    { ref: 3, state: "cancelled", when: "", quote: "小林：书单不用整理了，我这有" },
  ] });
  const got = parseFollowups(raw, POINTS, ITEMS, SAID, NOW);
  assert.deepEqual(got.map((f) => [f.item.ref, f.state]), [[1, "done"], [2, "time"], [3, "cancelled"]]);
  assert.equal(got[1].dueAt, new Date(Date.parse("2026-10-21T15:00:00+08:00")).toISOString(), "时间按那句话说的时刻算");
});

test("🔁 站不住的都扔：编的原话、编号对不上、拿当初那句当凭据、时间不在原话里 / 已经过了 / 那件本来就有时间", () => {
  const bad = (f: Record<string, unknown>, items = ITEMS) => parseFollowups(JSON.stringify({ followups: [f] }), [...POINTS, "阿杰：你下完课来图书馆找我", "阿杰：今天上午十点吧"], items, SAID, NOW);
  assert.deepEqual(bad({ ref: 1, state: "done", quote: "小林：已经收到啦（编的）" }), []);
  assert.deepEqual(bad({ ref: 9, state: "done", quote: "小林：收到了，谢谢" }), []);
  assert.deepEqual(bad({ ref: 2, state: "done", quote: "阿杰：你下完课来图书馆找我" }), [], "当初那句不能当办完的凭据");
  assert.deepEqual(bad({ ref: 2, state: "time", when: "后天", quote: "阿杰：三点吧，明天下午三点" }), [], "时间得在原话里");
  assert.deepEqual(bad({ ref: 2, state: "time", when: "今天上午十点", quote: "阿杰：今天上午十点吧" }), [], "已经过了的不安");
  assert.deepEqual(bad({ ref: 3, state: "time", when: "明天下午三点", quote: "阿杰：三点吧，明天下午三点" }), [], "本来就有时间的不改");
  assert.deepEqual(parseFollowups("不是 JSON", POINTS, ITEMS, SAID, NOW), []);
});

test("🔁 提示词：列出还挂着的事，没定时间的标出来；没有就不加这段", () => {
  const p = followupPrompt(ITEMS);
  assert.match(p, /\[1\] 把读书会报名表发给小林（当时的原话：报名表弄好发我一下）【还没定时间】/);
  assert.doesNotMatch(p.split("\n").find((l) => l.startsWith("[3]")) ?? "", /还没定时间/);
  assert.match(p, /只是「好的」「嗯」「知道了」不算办完/);
  assert.equal(followupPrompt([]), "");
});

test("🔁 前文从见闻库取：同一个聊天、这批之前、24 小时内，旧的在前（重启不丢）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-chatctx-"));
  closeObservedForTest();
  assert.ok(initObserved(path.join(dir, "observed.db")));
  const t0 = Date.parse("2026-10-20T10:00:00+08:00");
  recordObserved({ channel: "chat", points: ["阿杰：明天几点有空"], sourceLabel: "阿杰", doing: "微信·阿杰", fromMs: t0, toMs: t0, groupId: "wx:a:1" });
  recordObserved({ channel: "chat", points: ["我（主人自己）：下午都行"], sourceLabel: "阿杰", doing: "微信·阿杰", fromMs: t0 + 60_000, toMs: t0 + 60_000, groupId: "wx:a:2" });
  recordObserved({ channel: "chat", points: ["小林：别的聊天"], sourceLabel: "小林", doing: "微信·小林", fromMs: t0 + 90_000, toMs: t0 + 90_000, groupId: "wx:b:1" });
  recordObserved({ channel: "chat", points: ["阿杰：这批里的"], sourceLabel: "阿杰", doing: "微信·阿杰", fromMs: t0 + 120_000, toMs: t0 + 120_000, groupId: "wx:a:3" });
  assert.deepEqual(recentChatLines("阿杰", t0 + 120_000), ["阿杰：明天几点有空", "我（主人自己）：下午都行"]);
  assert.deepEqual(recentChatLines("阿杰", t0 + 120_000 + 2 * 86400_000), [], "超过 24 小时的不算");
  closeObservedForTest();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("★★ 手机截图记下的事，聊天里也销得掉（2026-11-04）", async () => {
  const { addTodo, closeTodo } = await import("../todos");
  const { openItemsFrom } = await import("./chatFollowup");
  const quote = "读书会报名表周五之前要交";
  const id = addTodo({ what: "周五前交报名表", origin: "extracted", discharge: "on_say_done", confidence: null, originNote: `会上原话（手机截图，2026/10/20 18:00，叫到你）：${quote}` });
  if (!id) return;
  try {
    assert.ok(openItemsFrom("微信·阿杰", Date.now(), `阿杰：${quote}`).some((x) => x.id === id), "截图拍的就是这段");
    assert.ok(!openItemsFrom("微信·阿杰", Date.now(), "阿杰：今晚吃啥").some((x) => x.id === id), "别的聊天不算");
    assert.ok(!openItemsFrom("微信·阿杰", Date.now()).some((x) => x.id === id), "没给原文认不出");
  } finally { closeTodo(id, "dropped", "测试"); }
});

test("★★ 事里点了名的人：跟那人的私聊也算这件事的聊天（2026-11-04）", async () => {
  const { namesChatPerson, openItemsFrom } = await import("./chatFollowup");
  assert.equal(namesChatPerson("微信·小林", "去问问小林和阿杰读书会的事"), true);
  assert.equal(namesChatPerson("微信·小林7.1", "去问问小林和阿杰"), true, "备注带数字");
  assert.equal(namesChatPerson("微信·小林-25级-信息", "去问问小林"), true, "备注带班级");
  assert.equal(namesChatPerson("微信·小周", "去问问小林"), false);
  assert.equal(namesChatPerson("微信·林", "去问问小林"), false, "一个字太容易碰上");
  assert.equal(namesChatPerson("微信群「小林」", "去问问小林"), false, "只看私聊");
  const { addTodo, closeTodo } = await import("../todos");
  const id = addTodo({ what: "问小林读书会的事", origin: "extracted", discharge: "on_say_done", confidence: null, originNote: "微信原话（微信·阿杰，2026/10/20 18:00，叫到你）：我去问问小林" });
  if (!id) return;
  try {
    assert.ok(openItemsFrom("微信·小林").some((x) => x.id === id), "小林的私聊看得到");
    assert.ok(!openItemsFrom("微信·小周").some((x) => x.id === id), "别人的看不到");
  } finally { closeTodo(id, "dropped", "测试"); }
});

test("★★ 回头看的提示词：给了答案、问到了人、说了结论都算办完；还在商量的不算", async () => {
  const { followupPrompt } = await import("./chatFollowup");
  const p = followupPrompt(ITEMS);
  assert.match(p, /已经把答案告诉对方/);
  assert.match(p, /要都问到才算/);
  assert.match(p, /看完的结论/);
  assert.match(p, /还在商量/);
});

test("★★ 模型说取消 / 办完也要看原话：闲聊不算取消，还在说以后不算办完（2026-11-04）", () => {
  const item: FollowItem = { ref: 1, kind: "todo", id: 1, what: "周日去比赛", quote: "周日比赛都要到", hasDue: true };
  const run = (state: string, quote: string) => parseFollowups(JSON.stringify({ followups: [{ ref: 1, state, when: "", quote }] }), [quote], [item], SAID, NOW).length;
  assert.equal(run("cancelled", "奶茶喝不喝"), 0, "闲聊");
  assert.equal(run("cancelled", "OK"), 0);
  assert.equal(run("cancelled", "比赛取消了"), 1);
  assert.equal(run("cancelled", "这场我就不参加了"), 1);
  assert.equal(run("done", "放心，下周我会记得带球拍"), 0, "还在说以后");
  assert.equal(run("done", "路上了，等下到"), 0);
  assert.equal(run("done", "打完了，输了一分"), 1);
});

test("★★ 要问两个人的事：问到一个不算办完，两个都问了才算（2026-11-04）", async () => {
  const { otherPersonCandidates } = await import("./chatFollowup");
  assert.deepEqual(otherPersonCandidates("微信·小周", "问小周和阿杰周六爬山"), ["阿杰周", "阿杰"]);
  assert.deepEqual(otherPersonCandidates("微信·小周", "问小周周六爬山"), []);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-two-"));
  closeObservedForTest();
  assert.ok(initObserved(path.join(dir, "observed.db")));
  try {
    const now = Date.now();
    const item: FollowItem = { ref: 1, kind: "todo", id: 1, what: "问小周和阿杰周六爬山的事", quote: "我替你问他们", hasDue: false };
    const raw = JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: "小周：去，带水就行" }] });
    const run = () => parseFollowups(raw, ["小周：去，带水就行"], [item], now, now + 1000, "微信·小周").length;
    assert.equal(run(), 0, "阿杰还没问");
    recordObserved({ channel: "chat", points: ["我（主人自己）：周六爬山你去吗"], sourceLabel: "阿杰", doing: "微信·阿杰", fromMs: now - 60_000, toMs: now - 60_000, groupId: "wx:j:1" });
    assert.equal(run(), 1, "阿杰也问了");
    const single: FollowItem = { ...item, what: "问小周周六爬山的事" };
    assert.equal(parseFollowups(raw, ["小周：去，带水就行"], [single], now, now + 1000, "微信·小周").length, 1, "只问一个人的不受影响");
  } finally { closeObservedForTest(); }
});

test("👥 群里挂着的事：别人接了销掉；他自己接的留着；私聊不认（2026-11-05）", () => {
  const item: FollowItem = { ref: 1, kind: "todo", id: 1, what: "画星图封面", quote: "星图缺个封面谁能画", hasDue: true };
  const G = "微信群「天文社」", at = Date.parse("2026-10-20T18:00:00+08:00");
  const said = (quote: string) => JSON.stringify({ followups: [{ ref: 1, state: "taken", quote }] });
  assert.equal(parseFollowups(said("阿杰：我来吧"), ["阿杰：我来吧"], [item], at, at, G)[0]?.state, "taken");
  assert.deepEqual(parseFollowups(said("我（主人自己）：我来吧"), ["我（主人自己）：我来吧"], [item], at, at, G), [], "模型说错成他自己那句也不销");
  assert.deepEqual(parseFollowups(said("阿杰：要不我来"), ["阿杰：要不我来", "我（主人自己）：我来吧"], [item], at, at, G), [], "这批他接了就留着");
  assert.deepEqual(parseFollowups(said("阿杰：我来吧"), ["阿杰：我来吧"], [item], at, at, "微信·阿杰"), [], "私聊不认");
  assert.match(followupPrompt([item], G), /taken/);
  assert.doesNotMatch(followupPrompt([item], "微信·阿杰"), /taken/);
});

test("💬 大多说不要的聊天不是不问：有时间或要交文件就问（2026-11-05）", () => {
  assert.equal(meetsQuietBar({}, true), true, "有时间");
  assert.equal(meetsQuietBar({ file: "PPT" }, false), true, "要交文件");
  assert.equal(meetsQuietBar({}, false), false, "都没有");
});

test("💬 按聊天学：问够 6 次几乎都说不要才算；明确叫到他、他接了照问（2026-11-05）", () => {
  const now = Date.parse("2026-10-20T18:00:00+08:00");
  const d = (choice: "yes" | "no", from = "微信群「天文社」", ago = 1) => ({ at: new Date(now - ago * 86400_000).toISOString(), kind: "todo_offer", via: "console", choice, from }) as never;
  assert.equal(quietChat([d("no"), d("no"), d("no"), d("no"), d("no")], "微信群「天文社」", now), false, "次数不够");
  assert.equal(quietChat([d("no"), d("no"), d("no"), d("no"), d("no"), d("no"), d("yes")], "微信群「天文社」", now), true);
  assert.equal(quietChat([d("no"), d("no"), d("no"), d("no"), d("yes"), d("yes")], "微信群「天文社」", now), false, "要的不算少");
  assert.equal(quietChat(Array.from({ length: 7 }, () => d("no", "微信群「天文社」", 40)), "微信群「天文社」", now), false, "太久以前的不算");
  assert.equal(quietChat(Array.from({ length: 7 }, () => d("no", "微信·阿杰")), "微信群「天文社」", now), false, "别的聊天不算");

  const A = [{ alias: "小葵" }];
  assert.equal(explicitForOwner({ quote: "周五交表", mine: false }, ["小周：周五交表"], A), false);
  assert.equal(explicitForOwner({ quote: "周五交表", mine: true, claimed: true }, ["小周：周五交表"], A), true, "他接了");
  assert.equal(explicitForOwner({ quote: "我来交", mine: true }, ["我（主人自己）：我来交"], A), true, "凭的是他接活那句");
  assert.equal(explicitForOwner({ quote: "晚点回去看下", mine: true }, ["我（主人自己）：晚点回去看下"], A), true, "他自己说要做的，没有接活字眼也算");
  assert.equal(explicitForOwner({ quote: "小葵周五交表", mine: false }, ["小周：小葵周五交表"], A), true, "叫了他的称呼");
  assert.equal(explicitForOwner({ quote: "@阿葵 周五交表", mine: true }, ["小周：@阿葵 周五交表"], A), true, "模型说是他的，又真 @ 了");
  assert.equal(explicitForOwner({ quote: "@所有人 周五交表", mine: true }, ["小周：@所有人 周五交表"], A), false, "@所有人不算点名");
  assert.equal(ownLineClaims("我（主人自己）：交给我"), true);
  assert.equal(ownLineClaims("我（主人自己）：我弄不了"), false);
  assert.equal(ownLineClaims("我（主人自己）：我来了"), false);
  assert.equal(ownLineClaims("阿杰：我来吧"), false);
});

test("📝 微信后续补内容：只改待办，新说法要对得上，对不上不改", () => {
  const item = { ref: 1, kind: "todo" as const, id: 7, what: "寄个东西", quote: "周一要寄个东西", hasDue: true };
  const pts = ["老板：是寄给房东的合同"];
  const NOW = Date.parse("2026-09-21T09:00:00+08:00");
  const raw = (o: object) => JSON.stringify({ followups: [{ ref: 1, quote: "老板：是寄给房东的合同", ...o }] });
  const got = parseFollowups(raw({ state: "detail", what: "把合同寄给房东" }), pts, [item], NOW, NOW);
  assert.equal(got[0]?.state, "detail");
  assert.equal(got[0]?.what, "把合同寄给房东");
  assert.equal(parseFollowups(raw({ state: "detail", what: "去月球采样本" }), pts, [item], NOW, NOW).length, 0, "编的不要");
  assert.equal(parseFollowups(raw({ state: "detail", what: "寄个东西" }), pts, [item], NOW, NOW).length, 0, "没变不算");
  assert.equal(parseFollowups(raw({ state: "detail", what: "把合同寄给房东" }), pts, [{ ...item, kind: "offerItem" as const }], NOW, NOW).length, 0, "还没记下的不改");
  assert.match(followupPrompt([item]), /detail/);
});

test("🫧 自动划掉待办飘的气泡：说划了哪条、凭哪句，几条合一个（2026-12-01）", () => {
  assert.equal(chatPlace("微信群「读书会」"), "群「读书会」");
  assert.equal(chatPlace("微信·小林"), "跟小林的私聊");
  assert.equal(chatPlace("手机截图"), "手机截图");
  assert.equal(closedBubbleText([]), "", "没划就不飘");
  const one = closedBubbleText([{ what: "把报名表交到三楼办公室", why: "群「读书会」里说「交好了」" }]);
  assert.equal(one, "「把报名表交到三楼办公室」划掉了：群「读书会」里说「交好了」｜不对就去待办点恢复");
  const two = closedBubbleText([
    { what: "去图书馆还那本很厚的统计学教材顺便续借两本", why: "跟小林的私聊里说「还完了」" },
    { what: "整理书单", why: "跟小林的私聊里说「不用了」" },
  ]);
  assert.ok(two.startsWith("「去图书馆还那本很厚的统计学教材顺便续借两…」划掉了"), "长的截到 20 字");
  assert.ok(two.includes("，还有 1 条｜"), "一批几条只飘一个");
});

test("👥 群聊里判 done 认说话人：主人自己说 / 点名主人 / 全员收齐 / 紧跟主人回应才销，群友报个人进度不误划", () => {
  const G = "微信群「学术年会群」";
  const item: FollowItem = { ref: 1, kind: "todo", id: 101, what: "明早去经管302补签年会签到表", quote: "还没签到的同学明早去302补签", hasDue: true };
  const A = [{ alias: "小葵" }];

  assert.equal(validGroupDoneQuote("我（主人自己）：签完了", ["小周：来签，签完了说一下", "我（主人自己）：签完了"], A), true, "主人自己说签完了");
  assert.equal(validGroupDoneQuote("阿杰：我签完了", ["小周：来签，签完了说一下", "阿杰：我签完了"], A), false, "群友自己签完不算主人办完");
  assert.equal(validGroupDoneQuote("小林：已投", ["小林：已投"], A), false, "群友单报已投不算");
  assert.equal(validGroupDoneQuote("小周：@所有人 还没签的抓紧", ["小周：@所有人 还没签的抓紧"], A), false, "@所有人不算点名主人");
  assert.equal(validGroupDoneQuote("小周：@小葵 你的补签表登记好了", ["小周：@小葵 你的补签表登记好了"], A), true, "点名主人的称呼");
  assert.equal(validGroupDoneQuote("小周：全员都签完了，名单已经交上去了", ["小周：全员都签完了，名单已经交上去了"], A), true, "整体收齐结项");
  assert.equal(validGroupDoneQuote("小周：收到了，登记上了", ["我（主人自己）：补签照片发群里了", "小周：收到了，登记上了"], A), true, "紧跟主人发言后的确认");

  const mk = (quote: string, pts: string[]) => parseFollowups(JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote }] }), pts, [item], SAID, NOW, G);
  assert.equal(mk("我（主人自己）：签完了", ["小周：来签，签完了说一下", "我（主人自己）：签完了"]).length, 1);
  assert.equal(mk("阿杰：我签完了", ["小周：来签，签完了说一下", "阿杰：我签完了"]).length, 0, "群友报自己签完被拦住");
  assert.equal(mk("小周：大家全都签完了，表交上去了", ["小周：大家全都签完了，表交上去了"]).length, 1);
});

test("🔀 同群同类易混待办防盲猜：一签一投照常秒销，两件签到没线索时不瞎猜、有前文线索时准确定位", () => {
  const G = "微信群「学术年会群」";
  const signAnnual: FollowItem = { ref: 1, kind: "todo", id: 1, what: "明早去经管302补签年会签到表", quote: "年会还没签的明早补签", hasDue: true };
  const voteNoon: FollowItem = { ref: 2, kind: "todo", id: 2, what: "中午十二点参加评优投票", quote: "十二点群里投票", hasDue: true };
  const signCourse: FollowItem = { ref: 2, kind: "todo", id: 3, what: "周三选修课课堂签到", quote: "周三选修课记得签到", hasDue: true };

  const pts1 = ["小周：来签，签完了可以说一下", "我（主人自己）：签完了"];
  assert.equal(ambiguousDoneTarget(signAnnual, [signAnnual, voteNoon], "我（主人自己）：签完了", pts1, G), false);
  assert.equal(parseFollowups(JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: "我（主人自己）：签完了" }] }), pts1, [signAnnual, voteNoon], SAID, NOW, G).length, 1);

  const ptsBare = ["我（主人自己）：签完了"];
  assert.equal(ambiguousDoneTarget(signAnnual, [signAnnual, signCourse], "我（主人自己）：签完了", ptsBare, G), true);
  assert.equal(parseFollowups(JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: "我（主人自己）：签完了" }] }), ptsBare, [signAnnual, signCourse], SAID, NOW, G).length, 0);

  const ptsWithCtx = ["小周：年会还没补签的来302签一下", "我（主人自己）：签完了"];
  assert.equal(ambiguousDoneTarget(signAnnual, [signAnnual, signCourse], "我（主人自己）：签完了", ptsWithCtx, G), false);
  assert.equal(parseFollowups(JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: "我（主人自己）：签完了" }] }), ptsWithCtx, [signAnnual, signCourse], SAID, NOW, G).length, 1);

  const sendForm: FollowItem = { ref: 1, kind: "todo", id: 4, what: "把活动报名表发给小林", quote: "表填好传我", hasDue: false };
  const pickParcel: FollowItem = { ref: 2, kind: "todo", id: 5, what: "周三帮小林去取快递", quote: "周三帮我取下件", hasDue: true };
  assert.equal(ambiguousDoneTarget(sendForm, [sendForm, pickParcel], "小林：收到了，多谢", ["小林：收到了，多谢"], "微信·小林"), false);
});

test("🗂 事件卡背景线索与跨关联私聊结项：同事项卡的私聊里主人说补签完了也能安全归结原群待办", async () => {
  const purePeer: FollowItem = {
    ref: 1, kind: "todo", id: 901, what: "明早去经管302补签年会签到表", quote: "还没签到的明早去302补签",
    hasDue: true, clue: "事项「学术年会签到与会务」，原记于微信群「学术年会群」", crossChat: true,
  };
  assert.match(followupPrompt([purePeer], "微信群「学术年会群」"), /事项「学术年会签到与会务」/);
  const okRaw = JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: "我（主人自己）：刚去302补签完签到表了" }] });
  assert.equal(parseFollowups(okRaw, ["我（主人自己）：刚去302补签完签到表了"], [purePeer], SAID, NOW, "微信·阿杰").length, 1);
  const vagueRaw = JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: "我（主人自己）：搞定了" }] });
  assert.equal(parseFollowups(vagueRaw, ["我（主人自己）：搞定了"], [purePeer], SAID, NOW, "微信·阿杰").length, 0, "跨聊天光说搞定了不乱销原群待办");

  if (!process.env.PARTITA_DATA_DIR) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-card-followup-"));
  const { initMemory } = await import("../memory");
  const { addTodo, closeTodo, initTodos } = await import("../todos");
  const { _setEventCardFile } = await import("../observed/eventCards");
  const { openItemsFrom } = await import("./chatFollowup");
  initMemory();
  initTodos();
  const id = addTodo({
    what: "明早去经管302补签年会签到表",
    origin: "extracted",
    discharge: "on_say_done",
    confidence: null,
    originNote: "微信原话（微信群「学术年会群」，2026/10/20 18:00，叫到你）：还没签到的明早去302补签",
  });
  assert.ok(id > 0);
  const cardFile = path.join(dir, "event-cards.json");
  fs.writeFileSync(cardFile, JSON.stringify({
    cards: [{
      id: "c-annual",
      title: "学术年会签到与会务",
      needsMaterial: true,
      at: Date.now() - 3600_000,
      endAt: Date.now() - 1800_000,
      createdAt: Date.now() - 3600_000,
      removed: [],
      sources: [
        { key: `todo:${id}`, kind: "todo", title: "明早去经管302补签年会签到表", quote: "", where: "待办", atMs: Date.now() - 3600_000, said: "yes" },
        { key: "ask:核对年会签到名单", kind: "ask", title: "核对年会签到名单", quote: "名单你再对一下", where: "微信·阿杰", atMs: Date.now() - 1800_000, said: "yes" },
      ],
    }],
    checked: [],
    runAt: Date.now(),
    lastError: "",
  }));
  _setEventCardFile(cardFile);
  try {
    const inGroup = openItemsFrom("微信群「学术年会群」");
    const hitGroup = inGroup.find((x) => x.id === id);
    assert.ok(hitGroup?.clue?.includes("学术年会签到与会务"), "同群候选带上事项卡背景线索");
    assert.equal(hitGroup?.crossChat, undefined);

    const inPeer = openItemsFrom("微信·阿杰");
    const hitPeer = inPeer.find((x) => x.id === id);
    assert.ok(hitPeer, "同一张事件卡关联的私聊也能看到原群待办");
    assert.equal(hitPeer?.crossChat, true);
    assert.ok(!openItemsFrom("微信·小周").some((x) => x.id === id), "不在这张卡上的私聊看不到");
  } finally {
    _setEventCardFile(null);
    closeTodo(id, "dropped", "测试");
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🔁 跨群主题关联销账（回 1 / 接龙）：投完回 1 与完成接龙可安全跨群销掉，未来活动报名回 1 不误销", async () => {
  assert.equal(sharesConcreteTopic("班委小周：投票改方案了，可以自己提前去投，投完回1", "中午十二点参加投票"), true);
  assert.equal(sharesConcreteTopic("班委小周：12月13号中午十二点去礼堂当观众，能参加的回复1", "中午十二点参加投票"), false, "剥掉时间和「参加」后不误把别的事当投票");

  const notice = "班委小周：投票改方案了，可以自己提前去投，投完回1";
  const pureVote: FollowItem = { ref: 1, kind: "todo", id: 902, what: "中午十二点参加投票", quote: "投票中午十二点", hasDue: true, crossChat: true };
  const rawOne = JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: "我（主人自己）：1" }] });
  assert.equal(parseFollowups(rawOne, ["我（主人自己）：1"], [pureVote], SAID, NOW, "微信群「选修班群」", [notice]).length, 1);
  assert.equal(parseFollowups(rawOne, ["我（主人自己）：1"], [pureVote], SAID, NOW, "微信群「选修班群」", []).length, 0, "没有结项通知前文时，裸回 1 不销账");

  const sol = "我（主人自己） 接龙了：8. 小葵（接龙「投票完成接龙」）";
  const rawSol = JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: sol }] });
  assert.equal(parseFollowups(rawSol, [sol], [pureVote], SAID, NOW, "微信群「选修班群」").length, 1);
  assert.equal(validCrossChatDone(pureVote, "阿杰：1", ["阿杰：1"], [notice]), false, "别人回 1 不销主人的");

  const sameSignup: FollowItem = { ref: 1, kind: "todo", id: 903, what: "12月13日学术会现场听众，能参加回复1", quote: "能按时参与的回复1", hasDue: true };
  const rawSignup = JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: "我（主人自己）：1" }] });
  assert.equal(
    parseFollowups(rawSignup, ["我（主人自己）：1"], [sameSignup], SAID, NOW, "微信群「年级小群」", ["班委小周：12月13号学术会需要现场听众，能按时参与的同学回复1"]).length,
    0,
    "报名回 1 不是结项，绝不误销未来活动待办",
  );

  if (!process.env.PARTITA_DATA_DIR) return;
  const { initMemory } = await import("../memory");
  const { addTodo, closeTodo, initTodos } = await import("../todos");
  const { openItemsFrom } = await import("./chatFollowup");
  initMemory();
  initTodos();
  const voteId = addTodo({
    what: "中午十二点参加投票",
    origin: "extracted",
    discharge: "at_time",
    dueAt: new Date(Date.now() + 3600_000).toISOString(),
    confidence: null,
    originNote: "微信原话（微信群「宿舍小群」，2026/10/20 20:15，叫到你）：投票中午十二点",
  });
  const signupId = addTodo({
    what: "12月13日学术会现场听众，能参加回复1",
    origin: "extracted",
    discharge: "at_time",
    dueAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
    confidence: null,
    originNote: "微信原话（微信群「年级小群」，2026/10/20 10:39，对所有人说的）：12月13号学术会需要现场听众，能按时参与的回复1",
  });
  assert.ok(voteId > 0 && signupId > 0);
  try {
    const recent = [notice, "我（主人自己）：1"];
    const inClass = openItemsFrom("微信群「选修班群」", Date.now(), recent.join("\n"), recent);
    const voteItem = inClass.find((x) => x.id === voteId);
    assert.ok(voteItem?.crossChat, "班级群提了投票且主人回复 → 自动带入宿舍群记下的投票待办");
    assert.ok(!inClass.some((x) => x.id === signupId), "不沾边的听众报名待办不被带入");
  } finally {
    closeTodo(voteId, "dropped", "测试");
    closeTodo(signupId, "dropped", "测试");
  }
});

test("已有时刻只采纳确认的改期。只改钟点继承原日期，只改日期继承原钟点", () => {
  const dueAt = new Date("2026-10-23T15:00:00+08:00").toISOString();
  const item = { ...ITEMS[0], quote: "交报名表", hasDue: true, dueAt };
  const parse = (line: string, when: string, quote = line) => parseFollowups(
    JSON.stringify({ followups: [{ ref: 1, state: "time", when, quote }] }), [line], [item], SAID, NOW)[0]?.dueAt;
  assert.equal(parse("小林：交报名表改到下午四点", "下午四点"), "2026-10-23T08:00:00.000Z");
  assert.equal(parse("小林：交报名表提前到明天", "明天"), "2026-10-21T07:00:00.000Z");
  assert.equal(parse("小林：交表从下午三点改到下午四点", "下午三点"), undefined);
  assert.equal(parse("小林：交表改到下午四点行吗？", "下午四点", "改到下午四点"), undefined);
  assert.equal(parse("小林：我下午四点会路过学校", "下午四点"), undefined);
  assert.equal(parse("小林：报名表改到明天早上八点", "明天早上八点"), "2026-10-21T00:00:00.000Z");
});

test("🪪 群里待办「看报告有没有问题并回姓名学号」：主人直接发姓名+学号即使模型漏标也自动结项（2026-12-05 回归）", () => {
  const item: FollowItem = {
    ref: 1,
    kind: "todo",
    id: 115,
    what: "老周要看报告有没有问题并回姓名学号",
    quote: "老周：看下有没有什么问题，然后发下姓名学号",
    hasDue: false,
  };
  const othersOnly = [
    "小林：@所有人 记得发一下姓名学号",
    "小林：小林 2026041301",
    "小赵：小赵 2026041302",
  ];
  assert.deepEqual(
    parseFollowups('{"followups":[]}', othersOnly, [item], SAID, NOW, "微信群「课程小组群」"),
    [],
    "别人发学号绝不销主人的待办",
  );
  const withOwner = [...othersOnly, "我（主人自己）：小陈 2026041309"];
  const hit = parseFollowups('{"followups":[]}', withOwner, [item], SAID, NOW, "微信群「课程小组群」");
  assert.equal(hit.length, 1);
  assert.equal(hit[0].state, "done");
  assert.equal(hit[0].quote, "我（主人自己）：小陈 2026041309");
});

test("🌐 渠道无关待办统一消账：口头补录/课表/邮件/飞书等所有待办到点后宽限期内可凭私聊「考完了」安全销账（2026-12-07 回归）", async () => {
  const examDue = Date.parse("2026-12-07T08:00:00+08:00");
  const afterExam = Date.parse("2026-12-07T09:35:00+08:00");
  const nextWeekExamDue = Date.parse("2026-12-14T08:00:00+08:00");

  assert.equal(matchesEventCompletion("我（主人自己）：考完了，过去了", "课程期末考试（教学楼A302，08:00-09:40）", new Date(examDue).toISOString(), afterExam), true);
  assert.equal(matchesEventCompletion("我（主人自己）：考完了", "另一门期末考试", new Date(nextWeekExamDue).toISOString(), afterExam), false, "未来几天的考试不被单句考完了误消");
  assert.equal(matchesEventCompletion("我（主人自己）：还没考完呢", "课程期末考试", new Date(examDue).toISOString(), afterExam), false, "否定语不匹配");

  const examItem: FollowItem = {
    ref: 1,
    kind: "todo",
    id: 804,
    what: "课程期末考试（教学楼A302，08:00-09:40，第15周）",
    quote: "课表上的第15周是12月7日考试",
    hasDue: true,
    dueAt: new Date(examDue).toISOString(),
    crossChat: true,
  };
  const chatBatch = [
    "我（主人自己）：考完了，过去了",
    "小林：好早啊",
    "我（主人自己）：早八考试",
  ];
  assert.equal(validCrossChatDone(examItem, "我（主人自己）：考完了，过去了", chatBatch, [], afterExam), true);
  const rawDone = JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: "我（主人自己）：考完了，过去了" }] });
  assert.equal(parseFollowups(rawDone, chatBatch, [examItem], afterExam - 30 * 60_000, afterExam, "微信·小林").length, 1);

  const examItem2: FollowItem = { ...examItem, ref: 2, id: 805, what: "数据结构期末考试（教学楼B201，14:00-15:40）" };
  assert.equal(
    parseFollowups(rawDone, ["我（主人自己）：考完了，过去了"], [examItem, examItem2], afterExam - 30 * 60_000, afterExam, "微信·小林").length,
    0,
    "同日多门考试无区分词时不盲猜",
  );

  assert.equal(chatPlace("飞书·小林"), "跟小林的私聊");
  assert.equal(chatPlace("飞书群「项目协作群」"), "群「项目协作群」");
  assert.equal(
    parseFollowups(
      JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: "阿杰：我签完了" }] }),
      ["阿杰：我签完了"],
      [{ ref: 1, kind: "todo", id: 9, what: "项目群补签", quote: "记得补签", hasDue: false }],
      SAID,
      NOW,
      "飞书群「项目协作群」",
    ).length,
    0,
    "飞书群同样拦住群友个人进度",
  );

  if (!process.env.PARTITA_DATA_DIR) return;
  const { initMemory, memoryDb } = await import("../memory");
  const { addTodo, closeTodo, initTodos } = await import("../todos");
  const { openItemsFrom } = await import("./chatFollowup");
  initMemory();
  initTodos();
  const examId = addTodo({
    what: "课程期末考试（教学楼A302，08:00-09:40，第15周）",
    origin: "told",
    discharge: "at_time",
    dueAt: new Date(examDue).toISOString(),
    confidence: null,
    originNote: "他 11-05 说的：课表上的第15周是12月7日考试",
  });
  const feishuId = addTodo({
    what: "把星图接口文档发到项目群",
    origin: "extracted",
    discharge: "on_say_done",
    confidence: null,
    originNote: "飞书原话（飞书群「项目协作群」，2026/12/06 10:00，叫到你）：星图接口文档明天发群里",
  });
  assert.ok(examId > 0 && feishuId > 0);
  memoryDb()!.prepare("UPDATE todos SET created_at=? WHERE id=?").run("2026-11-05T01:07:58.000Z", examId);
  try {
    const cands = openItemsFrom("微信·小林", afterExam, chatBatch.join("\n"), chatBatch);
    const hitExam = cands.find((x) => x.id === examId);
    assert.ok(hitExam, "非微信来源且建于一个月前的定时待办，到点后宽限期内必须进跨来源候选");
    assert.equal(hitExam?.crossChat, true);

    const bareCands = openItemsFrom("微信·小林", afterExam, "我（主人自己）：考完了", ["我（主人自己）：考完了"]);
    assert.ok(bareCands.some((x) => x.id === examId), "仅说「考完了」也能捞出今天刚考的待办");

    const feishuSame = openItemsFrom("飞书群「项目协作群」", afterExam);
    assert.ok(feishuSame.some((x) => x.id === feishuId && !x.crossChat), "飞书群同源直接进入候选");
    const feishuCross = openItemsFrom("微信·小林", afterExam, "我（主人自己）：星图接口文档刚发完了", ["我（主人自己）：星图接口文档刚发完了"]);
    assert.ok(feishuCross.some((x) => x.id === feishuId && x.crossChat), "飞书待办在微信私聊里也能跨源关联");
  } finally {
    closeTodo(examId, "dropped", "测试");
    closeTodo(feishuId, "dropped", "测试");
  }
});

test("📤 同聊天多条相关待办+配对帮办卡：发交付文件+交付说明只精准销对得上的那条，不误销MAIC、不被自己帮办卡挡死（2026-12-07 回归）", () => {
  const items: FollowItem[] = [
    {
      ref: 1, kind: "todo", id: 201,
      what: "小林要：用星海单臂和月影中国人群做非锚定MAIC疗效结果",
      quote: "小林：师弟，你用一下星海的单臂和月影的中国人群，做一个非锚定的maic的疗效结果",
      hasDue: true, dueAt: "2026-12-09T01:00:00.000Z",
    },
    {
      ref: 2, kind: "todo", id: 202,
      what: "给小林检索中国人群月影三期临床疗效数据",
      quote: "小林：麻烦你检索一下中国人群的月影三期临床的疗效数据",
      hasDue: false,
    },
    {
      ref: 3, kind: "todo", id: 203,
      what: "小林要：星海与月影疗效数据分布（直接对照数据）",
      quote: "小林：你把这两个产品的疗效数据分布发给我一下",
      hasDue: false,
    },
    {
      ref: 4, kind: "eventOffer", id: "event:wx:demo:1",
      what: "核对「小林要：星海与月影疗效数据分布（直接对照数据）」：电脑里已有表格像是做好了",
      quote: "他要交的：小林要：星海与月影疗效数据分布（直接对照数据）（Excel）",
      hasDue: true,
    },
  ];
  const points = [
    "我（主人自己） 发来文件：星海单臂vs月影中国人群_疗效数据分布12.7.xlsx",
    "我（主人自己）：打扰了师姐，这里是疗效数据分布的表格，主要做了应答率和指标分布，如果有遗漏的方面或者哪里不太对我来继续修改",
  ];

  const byFallback = parseFollowups('{"followups":[]}', points, items, SAID, NOW, "微信·小林");
  assert.equal(byFallback.length, 1);
  assert.equal(byFallback[0].item.id, 203);
  assert.equal(byFallback[0].state, "done");
  assert.deepEqual(byFallback[0].deliveredFiles, ["星海单臂vs月影中国人群_疗效数据分布12.7.xlsx"]);

  const byLlm = parseFollowups(
    JSON.stringify({ followups: [{ ref: 3, state: "done", when: "", quote: points[1] }] }),
    points, items, SAID, NOW, "微信·小林",
  );
  assert.equal(byLlm.length, 1);
  assert.equal(byLlm[0].item.id, 203);

  const wrongByFile = parseFollowups(
    JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: points[0] }] }),
    points, items, SAID, NOW, "微信·小林",
  );
  assert.deepEqual(wrongByFile.map((x) => x.item.id), [203], "发疗效分布表绝不能误销非锚定MAIC，且纠偏后只销 #203");
  const wrongByText = parseFollowups(
    JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: points[1] }] }),
    points, items, SAID, NOW, "微信·小林",
  );
  assert.deepEqual(wrongByText.map((x) => x.item.id), [203]);
  const onlyMaic = parseFollowups(
    JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: points[0] }] }),
    points, items.slice(0, 2), SAID, NOW, "微信·小林",
  );
  assert.equal(onlyMaic.length, 0, "没有匹配待办时绝不误销非锚定MAIC");

  assert.equal(parseFollowups('{"followups":[]}', [points[0]], items, SAID, NOW, "微信·小林").length, 0, "裸文件不直接自动销账");
  assert.equal(
    parseFollowups('{"followups":[]}', [points[0], "我（主人自己）：先发个草稿看看，还没做完"], items, SAID, NOW, "微信·小林").length,
    0,
    "草稿不自动销账",
  );
});

test("✍️ 同聊天「晚上上课签到」+「晚上课有事说一声」：主人回「签好了」只精准销签到，不被共享「晚上/上课」误判歧义（2026-12-07 回归）", () => {
  const offerPair: FollowItem[] = [
    { ref: 1, kind: "offerItem", id: 9001, idx: 0, what: "帮小林晚上上课签到", quote: "能麻烦你帮我签个到吗", hasDue: true },
    { ref: 2, kind: "offerItem", id: 9001, idx: 1, what: "晚上课有事跟小林说一声", quote: "如果有什么事，能麻烦你和我说一声吗", hasDue: true },
  ];
  const todoPair: FollowItem[] = [
    { ref: 1, kind: "todo", id: 320, what: "帮小林晚上上课签到", quote: "能麻烦你帮我签个到吗", hasDue: false },
    { ref: 2, kind: "todo", id: 321, what: "晚上课有事跟小林说一声", quote: "如果有什么事，能麻烦你和我说一声吗", hasDue: false },
  ];
  const pts = ["我（主人自己）：签好了"];

  const offerHit = parseFollowups('{"followups":[]}', pts, offerPair, SAID, NOW, "微信·小林");
  assert.deepEqual(offerHit.map((x) => x.item.idx), [0]);

  const todoLlm = parseFollowups(
    JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: "我（主人自己）：签好了" }] }),
    pts, todoPair, SAID, NOW, "微信·小林",
  );
  assert.deepEqual(todoLlm.map((x) => x.item.id), [320]);
  const todoFallback = parseFollowups('{"followups":[]}', pts, todoPair, SAID, NOW, "微信·小林");
  assert.deepEqual(todoFallback.map((x) => x.item.id), [320]);

  const twoSignIns: FollowItem[] = [
    { ref: 1, kind: "todo", id: 330, what: "帮小林补签高数课签到", quote: "高数帮我签个到", hasDue: false },
    { ref: 2, kind: "todo", id: 331, what: "帮小林补签英语课签到", quote: "英语帮我签个到", hasDue: false },
  ];
  assert.equal(parseFollowups('{"followups":[]}', pts, twoSignIns, SAID, NOW, "微信·小林").length, 0, "两条都是签到时不盲猜");
});

test("🔗 跨聊天口语「给某人干完活就回了」：该人名下唯一近期未结待办确定性销账，多条未结/将来条件句/未来日程一律拦截（2026-12-07 回归）", () => {
  const dueToday = new Date(NOW - 30 * 60_000).toISOString();
  const dueNextWeek = new Date(NOW + 5 * 86_400_000).toISOString();
  const itemA: FollowItem = {
    ref: 1, kind: "todo", id: 417,
    what: "陈老师让下午过去调实验系统",
    quote: "下午过来把实验系统调一下",
    hasDue: true, dueAt: dueToday, crossChat: true,
  };
  const chatBatch = [
    "我（主人自己）：换成低难度就熟悉了",
    "我（主人自己）：第一节给陈老师干完活就回了",
    "小林：那确实无所谓了",
  ];
  const hit = parseFollowups('{"followups":[]}', chatBatch, [itemA], SAID, NOW, "微信·小林");
  assert.equal(hit.length, 1);
  assert.equal(hit[0].item.id, 417);
  assert.equal(hit[0].state, "done");

  for (const bad of [
    "我（主人自己）：先给陈老师干完活再走",
    "我（主人自己）：下午给陈老师干完活就回",
    "我（主人自己）：还没给陈老师干完活呢",
    "我（主人自己）：等给陈老师干完活再去吃饭",
    "我（主人自己）：明天给陈老师干完活就回了",
    "小林：我给陈老师干完活就回了",
  ]) {
    assert.equal(parseFollowups('{"followups":[]}', [bad], [itemA], SAID, NOW, "微信·小林").length, 0, `不应误销：${bad}`);
  }

  const itemA2: FollowItem = { ref: 2, kind: "todo", id: 418, what: "给陈老师整理实验报告", quote: "整理一份实验报告", hasDue: false, crossChat: true };
  assert.equal(parseFollowups('{"followups":[]}', chatBatch, [itemA, itemA2], SAID, NOW, "微信·小林").length, 0, "同人多条待办时不盲猜");

  const futureItem: FollowItem = { ...itemA, dueAt: dueNextWeek };
  assert.equal(parseFollowups('{"followups":[]}', chatBatch, [futureItem], SAID, NOW, "微信·小林").length, 0, "未来日程不误销");
});

test("🔗 多来源合并待办与中英混排备注名：后续直连客户私聊认成直属会话 + 微信视频消息保留占位", async () => {
  const { namesChatPerson, originSourcesOf } = await import("./chatFollowup");
  const { keepMessage, pointOf } = await import("../wechat/source");
  const { WX_TYPE } = await import("../wechat/pullClient");

  assert.equal(namesChatPerson("微信·Alex小周", "对接小周试剪宣传片"), true, "中英混排备注名应命中中文子名");
  assert.equal(namesChatPerson("微信·Alex小周", "回复 Alex 报价"), true, "中英混排备注名应命中英文子名");
  assert.equal(namesChatPerson("微信·Alex小周", "回复老王报价"), false);

  const mergedNote = [
    "微信原话（微信·牵线人A，2026/12/9 17:55，叫到你）：确定主题后初稿一天给",
    "又提到：微信原话（微信·Alex小周，2026/12/10 23:07，叫到你）：选一个试剪",
    "又提到：微信原话（微信·客户B，2026/12/11 10:00）：确认报价",
  ].join("\n");
  assert.deepEqual(originSourcesOf(mergedNote), ["微信·牵线人A", "微信·Alex小周", "微信·客户B"]);

  const videoMsg = { id: "v1", ts: 1700000000, type: WX_TYPE.VIDEO, self: true, sender: "me", name: "我", content: "" };
  assert.equal(keepMessage(videoMsg), true, "微信视频消息应保留在见闻要点中");
  assert.equal(pointOf(videoMsg), "我（主人自己） 发了视频：[视频]");
});

test("🙅 礼貌婉拒邀约自动取消挂起待确认卡片（不要求生硬说「不去/取消」），改期仍不被误判取消", () => {
  const offerItem: FollowItem = {
    ref: 1,
    kind: "offerItem",
    id: 9001,
    idx: 0,
    what: "客户A约明天去城北展厅观摩拍摄",
    quote: "客户A：明天有空可以来看看",
    hasDue: true,
    dueAt: new Date(NOW + 24 * 3600_000).toISOString(),
  };

  const politeQuote = "我（主人自己）：好的张总，可能我这边过去不是太方便，距离有些远，后续意愿还是保持线上合作，以后近一点的地点我再看时间过去学习";
  const rawPolite = JSON.stringify({ followups: [{ ref: 1, state: "cancelled", when: "", quote: politeQuote }] });
  const got1 = parseFollowups(rawPolite, [politeQuote, "客户A：OK"], [offerItem], SAID, NOW, "微信·客户A");
  assert.equal(got1.length, 1);
  assert.equal(got1[0].state, "cancelled");

  for (const line of [
    "我（主人自己）：实在抱歉明天下午时间冲突走不开，下次再约",
    "我（主人自己）：这周抽不开身，这次先不了，改天再过去",
    "我（主人自己）：明天赶不过去了，实在不好意思",
  ]) {
    const raw = JSON.stringify({ followups: [{ ref: 1, state: "cancelled", when: "", quote: line }] });
    assert.equal(parseFollowups(raw, [line], [offerItem], SAID, NOW, "微信·客户A").length, 1, `应放行礼貌婉拒：${line}`);
  }

  const rescheduleQuote = "我（主人自己）：明天不太方便，我们改到周四下午过去吧";
  const rawReschedule = JSON.stringify({ followups: [{ ref: 1, state: "cancelled", when: "", quote: rescheduleQuote }] });
  assert.equal(
    parseFollowups(rawReschedule, [rescheduleQuote], [offerItem], SAID, NOW, "微信·客户A").length,
    0,
    "明确改期不得按取消划掉",
  );
});

test("随访必须看完整条件，不能靠截短引文结项", () => {
  const now = Date.now();
  const raw = JSON.stringify({ followups: [{ ref: 1, state: "done", quote: "报名表发了" }] });
  assert.equal(parseFollowups(raw, ["我（主人自己）：你把报名表发了之后再整理附件"], ITEMS.slice(0, 1), now, now).length, 0);
});

test("跨会话按采集时间匹配完整动作，弱关联、嵌套引用、局部进度均不能单独销账", () => {
  const target: FollowItem = { ref: 1, kind: "todo", id: 91, what: "参加社区巡河活动（提前到场）", quote: "",
    crossChat: true, hasDue: true, dueAt: new Date(SAID - 12 * 60_000).toISOString(), createdAt: SAID - 3600_000 };
  const run = (body: string, tasks = [target], at = SAID, raw = "bad json") => {
    const line = "我（主人自己）：" + body;
    return parseFollowups(raw, [line], tasks, SAID, NOW, "微信·隔壁组", [], [at]);
  };
  assert.equal(run("巡完河了在想要不要去吃饭").length, 1);
  assert.equal(run("我刚抽完血了", [{ ...target, what: "抽血" }]).length, 1);
  assert.equal(run("值完班了", [{ ...target, what: "参加夜间值班" }]).length, 1);
  assert.equal(run("巡完河了", [target, { ...target, id: 92, ref: 2, what: "参加南岸巡河" }]).length, 0);
  assert.equal(run("巡完河了", [target], SAID - 7200_000).length, 0);
  assert.equal(run("巡完河了", [{ ...target, protectedUntil: SAID + 1 }]).length, 0);
  for (const body of ["巡完河了再走", "等我巡完河了", "我没巡完河了", "巡完河了吗", "巡完河了才怪", "他巡完河了", "昨天巡完河了", "（回复 同伴「巡完河了」）[引用] 真的吗", "巡完河了，开玩笑的", "巡完河了，才走了一半"]) {
    assert.equal(run(body).length, 0, body);
  }
  for (const what of ["参加巡河并交报告", "准备巡河活动", "参加巡河活动后拍照", "参加巡河培训", "通知全员参加巡河活动"]) {
    assert.equal(run("巡完河了", [{ ...target, what }]).length, 0, what);
  }
  const confirmed = "我（主人自己）：巡完河了";
  const forced = JSON.stringify({ followups: [{ ref: 1, state: "done", quote: confirmed }] });
  assert.equal(parseFollowups(forced, [confirmed, "我（主人自己）：说错了"], [target], SAID, NOW).length, 0);
  assert.equal(parseFollowups(forced, [confirmed], [{ ...target, what: "参加巡河活动并提交记录", crossChat: false }], SAID, NOW).length, 0);
  const model = (subject: string, action: string) => JSON.stringify({ followups: [{ ref: 1, state: "done", quote: "我（主人自己）：巡完河道了", subject, action }] });
  assert.equal(run("巡完河道了", [{ ...target, timeOnly: true }], SAID, model("巡河", "巡完河道")).length, 0);
  const line = "我（主人自己）：巡完内河了";
  const propose = (action: string) => JSON.stringify({ followups: [{ ref: 1, state: "done", quote: line, subject: "巡河", action }] });
  assert.equal(run("巡完内河了", [{ ...target, timeOnly: true }], SAID, propose("巡完内河")).length, 1);
  assert.equal(run("巡完内河了", [{ ...target, timeOnly: true }], SAID, propose("巡完南河")).length, 0);
});

test("跨会话只接受本人对明确事项的确定改期，拒绝无关消息、试探和冲突", () => {
  const task: FollowItem = { ref: 1, kind: "todo", id: 290, what: "参加社区巡河", quote: "", dueAt: new Date(NOW + 3600_000).toISOString(), hasDue: true, crossChat: true };
  const change = (line: string) => parseFollowups(JSON.stringify({ followups: [{ ref: 1, state: "time", quote: line, when: "明天下午三点" }] }), [line], [task], SAID, NOW, "微信·通讯组");
  assert.equal(change("我（主人自己）：社区巡河改到明天下午三点").length, 1);
  assert.equal(change("群友：社区巡河改到明天下午三点").length, 0);
  assert.equal(change("我（主人自己）：社区巡河改到明天下午三点可以吗").length, 0);
  assert.equal(change("我（主人自己）：聚餐改到明天下午三点").length, 0);
});

test("活动口语完全改写须有原句、同一事件、完成全部步骤和独立到场依据", () => {
  const current: FollowItem = { ref: 1, kind: "todo", id: 102, what: "参加社团晨练", quote: "",
    crossChat: true, timeOnly: true, hasDue: true, dueAt: new Date(SAID - 20 * 60_000).toISOString(), presenceAt: SAID - 15 * 60_000 };
  const proof = { ref: 1, state: "done", subject: "晨练", action: "跑完步了", quote: "我（主人自己）：我跑完步了", sameEvent: true, complete: true };
  const check = (items = [current], change = {}) => parseFollowups(JSON.stringify({ followups: [{ ...proof, ...change }] }),
    [proof.quote], items, SAID, NOW, "微信·茶话会");
  assert.equal(check().length, 1);
  assert.equal(check([{ ...current, presenceAt: undefined }]).length, 0);
  assert.equal(check([{ ...current, presenceAt: SAID + 1000 }]).length, 0);
  assert.equal(check([current, { ...current, ref: 2, id: 103, what: "参加长跑" }]).length, 0);
  assert.equal(check([current], { complete: false }).length, 0);
  assert.equal(check([current], { action: "参加完了" }).length, 0);
  assert.equal(check([current], { subject: "早操" }).length, 0);
  assert.equal(check([{ ...current, what: "参加社团晨练并交记录" }]).length, 0);
});

test("定时口头待办在陌生会话可召回，迟到的真实本人凭据只核销一次，恢复后重启仍保留", async () => {
  if (!process.env.PARTITA_DATA_DIR) return;
  const { initMemory } = await import("../memory");
  const { addTodo, closeTodo, reopenTodo, initTodos, todoById, reopenedByOwner } = await import("../todos");
  const { openItemsFrom, applyFollowups } = await import("./chatFollowup");
  const { sweepEvents } = await import("./eventTracking");
  initMemory();
  initTodos();
  closeObservedForTest();
  assert.ok(initObserved(":memory:"));
  const at = Date.now() + 30 * 60_000;
  const id = addTodo({ what: "参加社区巡河活动", discharge: "at_time", dueAt: new Date(at - 15 * 60_000).toISOString(),
    origin: "told", originNote: "本机控制台", confidence: null });
  assert.ok(id > 0);
  try {
    const other = "微信·茶话会";
    const short = "我（主人自己）：巡完河了";
    const unfamiliar = "我（主人自己）：沿岸走了一圈";
    const scope = (text: string) => openItemsFrom(other, at, text, [text]).find(x => x.id === id);
    assert.equal(scope(short)?.crossChat, true);
    assert.equal(scope(unfamiliar)?.timeOnly, true);
    assert.equal(scope("同事：沿岸走了一圈"), undefined);
    const context = { channel: "chat" as const, sourceLabel: "茶话会", fromMs: at, toMs: at, groupId: "wx:testroom:1" };
    recordObserved({ ...context, points: [short], localOnly: true });
    recordObserved({ ...context, points: ["同事：巡完河了"] });
    let count = 0;
    const tick = () => sweepEvents(at + 60_000, (event, report) => {
      assert.equal(event.id, id);
      const item = scope(short)!;
      const matches = parseFollowups('{"followups":[]}', [report.text], [item], at, at + 60_000, other);
      assert.equal(matches.length, 1);
      applyFollowups(matches, other);
      count++;
    });
    tick();
    assert.equal(count, 0);
    recordObserved({ ...context, groupId: "wx:testroom:2", points: [short] });
    tick();
    tick();
    assert.equal(count, 1);
    assert.equal(todoById(id)?.state, "done");
    assert.ok(reopenTodo(id));
    initTodos();
    assert.ok(reopenedByOwner(id));
    tick();
    assert.equal(count, 1);
    assert.equal(todoById(id)?.state, "open");
  } finally {
    closeTodo(id, "dropped", "测试");
    closeObservedForTest();
  }
});

test("🔁 跨聊同主题续聊短结项（「交了」）：紧邻前文已在讨论同一待办主题且主人参与讨论，本批主人明确说「交了」可安全销账（2026-12-15）", () => {
  const item: FollowItem = {
    ref: 1,
    kind: "todo",
    id: 953,
    what: "完成雨课堂作业",
    quote: "好像有个雨课堂的作业",
    hasDue: false,
    crossChat: true,
  };
  const before = [
    "小周：（回复 阿明「在哪交」）[引用] 雨课堂",
    "我（主人自己）：（回复 小周「雨课堂」）[引用] 没找着",
    "小周 发了图片：[图片] 图上的字：「作业 / 讨论区 / 目录」",
    "我（主人自己）：还没发是吧",
  ];
  const points = [
    "我（主人自己）：能交吗",
    "小周：刚交",
    "我（主人自己）：交了",
  ];
  const rawDone = JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: "我（主人自己）：交了" }] });
  assert.equal(validCrossChatDone(item, "我（主人自己）：交了", points, before, NOW, "微信群「课程群」"), true);
  assert.equal(parseFollowups(rawDone, points, [item], SAID, NOW, "微信群「课程群」", before).length, 1);

  assert.equal(validCrossChatDone(item, "小周：刚交", points, before, NOW, "微信群「课程群」"), false, "别人交了不算主人交了");
  assert.equal(validCrossChatDone(item, "我（主人自己）：还没交", ["我（主人自己）：还没交"], before, NOW, "微信群「课程群」"), false);
  assert.equal(validCrossChatDone(item, "我（主人自己）：交了吗", ["我（主人自己）：交了吗"], before, NOW, "微信群「课程群」"), false);
  assert.equal(validCrossChatDone(item, "我（主人自己）：交了", ["我（主人自己）：交了"], ["小周：中午吃什么", "我（主人自己）：盖浇饭"], NOW, "微信群「课程群」"), false, "前文无关主题绝不误销");
});

test("🔁 跨会话动补完成对与逗号后补句销账（取快递/打印/盖章/交作业），同时严守未完成防误销", () => {
  const parcelItem: FollowItem = {
    ref: 1,
    kind: "todo",
    id: 961,
    what: "去菜鸟驿站拿包裹",
    quote: "快递到驿站了记得取件",
    hasDue: false,
    crossChat: true,
  };
  assert.equal(
    validCrossChatDone(parcelItem, "我（主人自己）：刚把快递取回来了，放桌上", ["我（主人自己）：刚把快递取回来了，放桌上"], [], NOW, "微信·室友"),
    true,
  );
  assert.equal(
    validCrossChatDone(parcelItem, "我（主人自己）：快递还没拿，一会去", ["我（主人自己）：快递还没拿，一会去"], [], NOW, "微信·室友"),
    false,
  );

  const hwItem: FollowItem = {
    ref: 2,
    kind: "todo",
    id: 962,
    what: "提交课程实验报告",
    quote: "今晚截止实验报告",
    hasDue: false,
    crossChat: true,
  };
  const before = ["队友：实验报告你那边改好了吗", "我（主人自己）：在导出PDF"];
  assert.equal(
    validCrossChatDone(hwItem, "我（主人自己）：刚交完了，你看看系统", ["我（主人自己）：刚交完了，你看看系统"], before, NOW, "微信·队友"),
    true,
  );
  assert.equal(
    validCrossChatDone(hwItem, "我（主人自己）：还没交完，等下发", ["我（主人自己）：还没交完，等下发"], before, NOW, "微信·队友"),
    false,
  );
});

test("🛡 复合待办局部完成 / 代签 / 轮次顺延守卫：签到/代签或只讲到前几组绝不误销核心汇报待办（2026-12-16）", () => {
  const presentationItem: FollowItem = {
    ref: 1,
    kind: "todo",
    id: 971,
    what: "课程21组首次汇报：PPT讲稿已发群，到场纸质手签",
    quote: "下周开始汇报，到场手签",
    hasDue: true,
    dueAt: new Date(NOW - 30 * 60_000).toISOString(),
  };

  const ptsSignOnly = ["我（主人自己）：签了", "队友：我的超人"];
  const beforeProxy = ["队友：有手写签到没", "队友：帮我签下"];
  const rawModelDone = JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: "我（主人自己）：签了" }] });
  assert.equal(parseFollowups(rawModelDone, ptsSignOnly, [presentationItem], SAID, NOW, "微信·队友", beforeProxy).length, 0);
  assert.equal(parseFollowups("{}", ptsSignOnly, [presentationItem], SAID, NOW, "微信·队友", beforeProxy).length, 0);

  const beforeDeferred = ["队友：这周轮不到吧", "我（主人自己）：今天只讲到第十组"];
  const ptsAfterClass = ["我（主人自己）：下课了，签完了"];
  const rawDeferredDone = JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: "我（主人自己）：下课了，签完了" }] });
  assert.equal(parseFollowups(rawDeferredDone, ptsAfterClass, [presentationItem], SAID, NOW, "微信·队友", beforeDeferred).length, 0);

  const ownSignItem: FollowItem = {
    ref: 2,
    kind: "todo",
    id: 972,
    what: "学术讲座现场手写签到",
    quote: "记得去讲座现场签到",
    hasDue: true,
    dueAt: new Date(NOW - 10 * 60_000).toISOString(),
  };
  const rawOwnSign = JSON.stringify({ followups: [{ ref: 2, state: "done", when: "", quote: "我（主人自己）：签了" }] });
  assert.equal(parseFollowups(rawOwnSign, ["我（主人自己）：签了"], [ownSignItem], SAID, NOW, "微信·队友", ["队友：帮我签下"]).length, 0);

  const helpSignItem: FollowItem = {
    ref: 3,
    kind: "todo",
    id: 973,
    what: "帮队友晚上上课签到",
    quote: "帮我签一下到",
    hasDue: false,
  };
  const rawHelpSign = JSON.stringify({ followups: [{ ref: 3, state: "done", when: "", quote: "我（主人自己）：签了" }] });
  assert.equal(parseFollowups(rawHelpSign, ["我（主人自己）：签了"], [helpSignItem], SAID, NOW, "微信·队友", ["队友：帮我签下"]).length, 1);

  const ptsCoreDone = ["我（主人自己）：21组终于汇报完了，刚下台"];
  const rawCoreDone = JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: "我（主人自己）：21组终于汇报完了，刚下台" }] });
  assert.equal(parseFollowups(rawCoreDone, ptsCoreDone, [presentationItem], SAID, NOW, "微信·队友", []).length, 1);
});

test("🕒 仅定日期(默认09:00占位)的待办，后续补说「晚饭吃 / 五点后再说」自动更新到点；已有明确钟点仍严守改期动词", () => {
  const created = Date.parse("2026-12-16T09:00:00+08:00");
  const atNoon = Date.parse("2026-12-17T13:25:00+08:00");
  const mealTodo: FollowItem = {
    ref: 1,
    kind: "todo",
    id: 980,
    what: "周四和好友去吃东北炖/锅包肉",
    quote: "好友：周四去",
    hasDue: true,
    dayOnlyDue: true,
    dueAt: "2026-12-17T01:00:00.000Z",
    createdAt: created,
  };

  assert.ok(followupPrompt([mealTodo], "微信群「老友群」").includes("未定具体几点"));

  const pts1 = ["我（主人自己）：吃锅包肉", "好友：晚饭吃"];
  const r1 = parseFollowups(
    JSON.stringify({ followups: [{ ref: 1, state: "time", when: "晚饭", quote: "好友：晚饭吃" }] }),
    pts1, [mealTodo], atNoon, atNoon, "微信群「老友群」", [],
  );
  assert.equal(r1.length, 1);
  assert.equal(r1[0].state, "time");
  assert.equal(r1[0].dueAt, "2026-12-17T09:30:00.000Z");

  const pts2 = ["我（主人自己）：吃锅包肉", "好友：五点后再说"];
  const r2 = parseFollowups(
    JSON.stringify({ followups: [{ ref: 1, state: "time", when: "五点", quote: "好友：五点后再说" }] }),
    pts2, [mealTodo], atNoon, atNoon, "微信群「老友群」", [],
  );
  assert.equal(r2.length, 1);
  assert.equal(r2[0].dueAt, "2026-12-17T09:00:00.000Z");

  const rTent = parseFollowups(
    JSON.stringify({ followups: [{ ref: 1, state: "time", when: "晚饭", quote: "好友：晚饭吃行不行？" }] }),
    ["我（主人自己）：吃锅包肉", "好友：晚饭吃行不行？"], [mealTodo], atNoon, atNoon, "微信群「老友群」", [],
  );
  assert.equal(rTent.length, 0);

  const fixedTodo: FollowItem = { ...mealTodo, dayOnlyDue: false, dueAt: "2026-12-17T06:00:00.000Z" };
  const rFixed = parseFollowups(
    JSON.stringify({ followups: [{ ref: 1, state: "time", when: "五点", quote: "好友：五点后再说" }] }),
    pts2, [fixedTodo], atNoon, atNoon, "微信群「老友群」", [],
  );
  assert.equal(rFixed.length, 0, "原本已定死具体钟点的待办仍需显式改期依据");

  const rStandalone = parseFollowups(
    JSON.stringify({ followups: [{ ref: 1, state: "time", when: "晚饭", quote: "好友：晚饭吃" }] }),
    ["好友：晚饭吃"], [mealTodo], atNoon, atNoon, "微信群「老友群」", [],
  );
  assert.equal(rStandalone.length, 1);
  assert.equal(rStandalone[0].dueAt, "2026-12-17T09:30:00.000Z");
});

test("🛡 泛化取消守卫：跨聊无关第三人/他人组内私事/泛词碰撞/群友个人请假/疑问否定假设绝不误消待办", () => {
  const now = Date.parse("2026-12-18T11:20:00+08:00");
  const courseGroupTodo: FollowItem = {
    ref: 1,
    kind: "todo",
    id: 501,
    what: "12.29公共政策18组汇报：本人负责第二章上台",
    quote: "汇报日期应该是12.29",
    hasDue: true,
    dueAt: "2026-12-29T10:30:00.000Z",
    createdAt: Date.parse("2026-12-09T11:47:00+08:00"),
    clue: "跨来源关联（原记于微信群「公共政策18小组」）",
    crossChat: true,
  };
  const tokens = specificCancelTokensOf(courseGroupTodo.what);
  assert.ok(tokens.includes("12.29") && tokens.includes("18组") && tokens.includes("公共"));
  assert.ok(!tokens.includes("汇报"), "泛事件大类词不应被当成专有区分词");

  const mkCancel = (item: FollowItem, quote: string, pts: string[], from: string, before: string[] = [], items: FollowItem[] = [item]) =>
    parseFollowups(JSON.stringify({ followups: [{ ref: item.ref, state: "cancelled", when: "", quote }] }), pts, items, now, now, from, before);

  assert.equal(
    mkCancel(
      courseGroupTodo,
      "阿杰：汇报取消了",
      ["阿杰：我组内有点事情", "阿杰：汇报取消了"],
      "微信·阿杰",
    ).length,
    0,
    "跨聊第三人聊自己组内汇报取消，绝不误消主人课程群待办",
  );

  assert.equal(
    mkCancel(courseGroupTodo, "阿杰：汇报取消了", ["阿杰：汇报取消了"], "微信·阿杰").length,
    0,
    "无关私聊第三人无权跨聊取消待办",
  );

  assert.equal(
    mkCancel(
      courseGroupTodo,
      "我（主人自己）：下周那个汇报取消了，不用赶PPT了",
      ["我（主人自己）：下周那个汇报取消了，不用赶PPT了"],
      "微信·阿杰",
    ).length,
    1,
    "主人本人说且无同类歧义、非他人私事语境时，不应强求念出课程全称",
  );

  const tenBefore = [
    "阿杰：今天我们组里出了点事",
    "阿杰：折腾了一上午",
    "我（主人自己）：咋了",
    "阿杰：资料没对上",
    "我（主人自己）：那挺麻烦的",
    "阿杰：嗯刚跟指导沟通完",
    "我（主人自己）：中午还一起吃吗",
    "阿杰：吃啊",
    "我（主人自己）：行",
    "阿杰：刚发通知了",
  ];
  assert.equal(
    mkCancel(courseGroupTodo, "我（主人自己）：汇报取消了", ["我（主人自己）：汇报取消了"], "微信·阿杰", tenBefore).length,
    0,
    "16 句前文窗内对方在聊自己组私事，主人顺口附和泛词不误消自己待办",
  );

  assert.equal(
    mkCancel(
      courseGroupTodo,
      "我（主人自己）：12.29那个公共政策汇报取消了",
      ["我（主人自己）：12.29那个公共政策汇报取消了"],
      "微信·阿杰",
      tenBefore,
    ).length,
    1,
    "主人亲口点出专有标识的跨聊取消应放行",
  );
  assert.equal(
    mkCancel(
      courseGroupTodo,
      "我（主人自己）：18组汇报取消了",
      ["我（主人自己）：18组汇报取消了"],
      "微信·阿杰",
    ).length,
    1,
  );

  assert.equal(
    mkCancel(
      courseGroupTodo,
      "教务通知：12.29公共政策汇报取消",
      ["教务通知：12.29公共政策汇报取消"],
      "手机拍的照片",
    ).length,
    1,
  );

  const fromOrganizer: FollowItem = { ...courseGroupTodo, recipient: "陈班长" };
  assert.equal(
    mkCancel(fromOrganizer, "陈班长：18组那个汇报取消了，不用准备了", ["陈班长：18组那个汇报取消了，不用准备了"], "微信·陈班长").length,
    1,
  );

  const sameChatTodo: FollowItem = { ...courseGroupTodo, crossChat: false, clue: undefined };
  assert.equal(
    mkCancel(
      sameChatTodo,
      "阿杰：汇报取消了",
      ["阿杰：汇报取消了"],
      "微信·阿杰",
      ["阿杰：今天我们组里临时出状况了"],
    ).length,
    0,
    "同会话对方在聊自己组里私事时不误伤主人待办",
  );

  const groupMeeting: FollowItem = {
    ref: 1,
    kind: "todo",
    id: 502,
    what: "周五下午参加课题组例会",
    quote: "周五下午三点开课题组例会",
    hasDue: true,
    dueAt: "2026-12-19T07:00:00.000Z",
  };
  assert.equal(
    mkCancel(groupMeeting, "小周：我明天撞时间去不了，请个假", ["小周：我明天撞时间去不了，请个假"], "微信群「课题组群」").length,
    0,
    "群友个人请假绝不取消主人待办",
  );
  assert.equal(
    mkCancel(groupMeeting, "陈老师：明天下午课题组例会取消了，大家不用过来了", ["陈老师：明天下午课题组例会取消了，大家不用过来了"], "微信群「课题组群」").length,
    1,
    "群里宣布整场活动取消应放行",
  );

  assert.equal(validCancelQuote(groupMeeting, "小周：明天例会取消了吗？", ["小周：明天例会取消了吗？"], [], "微信群「课题组群」", now), false);
  assert.equal(validCancelQuote(groupMeeting, "小周：刚问了，例会没取消，照常进行", ["小周：刚问了，例会没取消，照常进行"], [], "微信群「课题组群」", now), false);
  assert.equal(validCancelQuote(groupMeeting, "我（主人自己）：要是明天例会取消了就好了", ["我（主人自己）：要是明天例会取消了就好了"], [], "微信·阿杰", now), false);
  assert.equal(validCancelQuote(sameChatTodo, "我（主人自己）：他组里的汇报取消了", ["我（主人自己）：他组里的汇报取消了"], [], "微信·阿杰", now), false);

  const otherReport: FollowItem = {
    ref: 2,
    kind: "todo",
    id: 503,
    what: "周三实验课总结汇报",
    quote: "周三实验课汇报",
    hasDue: true,
    dueAt: "2026-12-23T06:00:00.000Z",
  };
  assert.equal(
    mkCancel(sameChatTodo, "我（主人自己）：汇报取消了", ["我（主人自己）：汇报取消了"], "微信群「学习群」", [], [sameChatTodo, otherReport]).length,
    0,
    "同类兄弟待办取消有歧义时不盲猜",
  );
});

test("📍 群聊协同发定位与到场下游反馈：原提问人确认 ok/下游托拿物品且主人同批互动可过守卫，个人签到/作业仍严守", () => {
  const locItem: FollowItem = {
    ref: 1,
    kind: "todo",
    id: 601,
    what: "到达后发定位给林小阳",
    quote: "林小阳：你们到了发个定位",
    hasDue: false,
    requesters: ["林小阳"],
  };
  const batchLoc = [
    "队友乙：这里的二楼",
    "林小阳：ok",
    "我（主人自己）：v13",
  ];
  assert.equal(
    validGroupDoneQuote("林小阳：ok", batchLoc, [{ alias: "阿明" }], locItem),
    true,
    "同行已发位置、原提问人回 ok 且主人紧随发房号，应放行",
  );

  const batchDownstream = [
    "林小阳：我手套好像落在那个桌子上，帮我拿一下",
    "我（主人自己）：OK",
  ];
  assert.equal(
    validGroupDoneQuote("林小阳：我手套好像落在那个桌子上，帮我拿一下", batchDownstream, [{ alias: "阿明" }], locItem),
    true,
    "原提问人明确到场后离场托拿物品且主人回应，应允许作为前置发定位的下游闭环凭据",
  );
  assert.equal(
    validGroupDoneQuote("林小阳：还没到，等会再发", ["林小阳：还没到，等会再发", "我（主人自己）：OK"], [{ alias: "阿明" }], locItem),
    false,
    "含推迟/未到语义时仍由 NOT_YET 守卫拦截",
  );

  const signItem: FollowItem = {
    ref: 2,
    kind: "todo",
    id: 602,
    what: "完成课程在线签到",
    quote: "班长：大家记得完成在线签到",
    hasDue: false,
    requesters: ["班长"],
  };
  assert.equal(
    validGroupDoneQuote("班长：我签完了", ["班长：我签完了", "我（主人自己）：收到"], [{ alias: "阿明" }], signItem),
    false,
    "个人签到类待办绝不能因原提问人报自己进度而误放行",
  );
});

test("🛡 严禁把刚应约/刚出发/刚开局短词（「来」「上号」「出发了」「好的」）当 done 凭据，赛后复盘句可正常结项", async () => {
  const { isStartOrOpeningOnlyQuote } = await import("./chatFollowup");
  const gameItem: FollowItem = {
    ref: 1,
    kind: "todo",
    id: 701,
    what: "今晚 18:30 与小张组队打《星际对战》",
    quote: "小张：六点半",
    hasDue: true,
    dueAt: "2026-12-23T10:30:00.000Z",
  };
  const now = Date.parse("2026-12-23T23:52:00+08:00");
  const saidAt = Date.parse("2026-12-23T23:40:00+08:00");

  for (const q of ["我（主人自己）：来", "我（主人自己）：来了", "我（主人自己）：上号", "我（主人自己）：出发了", "我（主人自己）：好的", "小张：开吧"]) {
    assert.equal(isStartOrOpeningOnlyQuote(q), true, `应拦截开局/应声词：${q}`);
  }
  const pts = [
    "我（主人自己）：来",
    "小张：刚才那局配合真难受",
    "我（主人自己）：我看回放感觉刚才几把道具协同没打好，今天先打到这",
  ];
  assert.equal(
    parseFollowups(
      JSON.stringify({ followups: [{ ref: 1, state: "done", quote: "我（主人自己）：来" }] }),
      pts,
      [gameItem],
      saidAt,
      now,
      "微信群「开黑小队」",
    ).length,
    0,
    "单字「来」绝不能通过 parseFollowups 作为 done 凭据",
  );

  const ok = parseFollowups(
    JSON.stringify({ followups: [{ ref: 1, state: "done", quote: "我（主人自己）：我看回放感觉刚才几把道具协同没打好，今天先打到这" }] }),
    pts,
    [gameItem],
    saidAt,
    now,
    "微信群「开黑小队」",
  );
  assert.equal(ok.length, 1);
  assert.equal(ok[0].state, "done");

  assert.equal(
    isStartOrOpeningOnlyQuote("我（主人自己）：收到", ["班长：大家投完票后回复收到"], ["我（主人自己）：收到"]),
    false,
  );
});

test("🧩 小组分工交付交接闭环：发完 Part3 初稿 + 负责整合的群友回「收到收到 我明天下午前整合好」→ 自动 done 且严禁 detail/time 嫁接他人整合任务", () => {
  const item: FollowItem = {
    ref: 1,
    kind: "todo",
    id: 187,
    what: "完成课程B小组作业 Part3（英文分析报告）",
    quote: "Part3 1/1 已抽中",
    hasDue: false,
    originNote: "关键口径：[分工归属|本人:Part3|他人:格式整合=队友甲,摘要=队友甲,Part1,Part2]",
  };
  const saidAt = Date.parse("2026-12-26T21:07:00+08:00");
  const now = Date.parse("2026-12-26T21:08:00+08:00");
  const before = ["我（主人自己） 发来文件：第二组Theme_Part3初稿.docx"];
  const points = ["队友甲：收到收到 我明天下午前整合好发在群里哦"];

  const wrongDetailRaw = JSON.stringify({
    followups: [{
      ref: 1,
      state: "detail",
      what: "完成课程B小组作业 Part3（待整合格式）",
      quote: points[0],
    }],
  });
  const res1 = parseFollowups(wrongDetailRaw, points, [item], saidAt, now, "微信群「课程B小组」", before, undefined, [{ alias: "林小橙" }]);
  assert.equal(res1.length, 1);
  assert.equal(res1[0].state, "done", "应拦截误改派 detail 并走分工交接闭环直接 done");
  assert.equal(res1[0].deliveryVerified, true);
  assert.deepEqual(res1[0].deliveredFiles, ["第二组Theme_Part3初稿.docx"]);

  const wrongTimeRaw = JSON.stringify({
    followups: [{
      ref: 1,
      state: "time",
      when: "明天下午",
      quote: points[0],
    }],
  });
  const res2 = parseFollowups(wrongTimeRaw, points, [item], saidAt, now, "微信群「课程B小组」", before, undefined, [{ alias: "林小橙" }]);
  assert.equal(res2.length, 1);
  assert.equal(res2[0].state, "done");

  const goodDoneRaw = JSON.stringify({
    followups: [{
      ref: 1,
      state: "done",
      quote: points[0],
    }],
  });
  const res3 = parseFollowups(goodDoneRaw, points, [item], saidAt, now, "微信群「课程B小组」", before, undefined, [{ alias: "林小橙" }]);
  assert.equal(res3.length, 1);
  assert.equal(res3[0].state, "done");
  assert.equal(res3[0].deliveryVerified, true);

  const resWrongFile = parseFollowups(
    wrongDetailRaw,
    points,
    [item],
    saidAt,
    now,
    "微信群「课程B小组」",
    ["我（主人自己） 发来文件：第二组Theme_Part1初稿.docx"],
    undefined,
    [{ alias: "林小橙" }],
  );
  assert.equal(resWrongFile.length, 0, "发错部分的文件绝不误销 Part3，也不得改派待整合格式");

  const resNeedRevise = parseFollowups(
    JSON.stringify({ followups: [] }),
    ["队友甲：收到了，但第三段有点问题你改一下，我明天再整合"],
    [item],
    saidAt,
    now,
    "微信群「课程B小组」",
    before,
    undefined,
    [{ alias: "林小橙" }],
  );
  assert.equal(resNeedRevise.length, 0);

  const reassignPoints = [
    "队友甲：@林小橙 我明天发烧了，格式整合换你来做可以吗",
    "我（主人自己）：好呀没问题，发我吧我来整合格式",
  ];
  const resAccepted = parseFollowups(
    JSON.stringify({
      followups: [{
        ref: 1,
        state: "detail",
        what: "完成课程B小组作业 Part3 及格式整合",
        quote: reassignPoints[1],
      }],
    }),
    reassignPoints,
    [item],
    saidAt,
    now,
    "微信群「课程B小组」",
    [],
    undefined,
    [{ alias: "林小橙" }],
  );
  assert.equal(resAccepted.length, 1);
  assert.equal(resAccepted[0].state, "detail");
});

test("📤 跨批/跨同课群发 PPT + 交付说明：自动结项纯制作待办，剥离远期复合汇报待办的已完成 PPT 半截，不误伤别课与未来上台义务", () => {
  const NOW = Date.parse("2026-12-29T18:00:30+08:00");
  const SAID = Date.parse("2026-12-29T18:00:18+08:00");
  const items: FollowItem[] = [
    {
      ref: 1,
      kind: "todo",
      id: 901,
      what: "星图技术评估1班小组：完成第一部分PPT并发送群里",
      quote: "我（主人自己）：我抽了第一部分",
      hasDue: false,
      crossChat: true,
    },
    {
      ref: 2,
      kind: "todo",
      id: 902,
      what: "星图技术评估 1 班汇报：基于新模板完成 PPT 第 1-3 部分及封面制作",
      quote: "下周汇报",
      hasDue: true,
      dueAt: "2026-12-31T05:30:00.000Z",
      crossChat: true,
      originNote: "分工确认：本人负责上台汇报及 PPT 第 1-3 部分",
    },
    {
      ref: 3,
      kind: "todo",
      id: 903,
      what: "12.29星图体制与政策18组汇报：本人负责第二章上台，PPT补组员信息",
      quote: "补组员信息",
      hasDue: true,
      dueAt: "2026-12-29T10:30:00.000Z",
      crossChat: true,
    },
  ];

  const batchCross = [
    "我（主人自己）：发来文件：第一部分_封面分工及1-3部分_测试.pptx（已读取，内容：=== 第 1 页 ===）",
    "我（主人自己）：我发了我的第一部分，一共13页，包括封面页、分工页，还有1-3部分，大家看看",
  ];
  const rCross = parseFollowups('{"followups":[]}', batchCross, items, SAID, NOW, "微信群「星图技术评估PPT」");
  assert.equal(rCross.find((x) => x.item.ref === 1)?.state, "done", "纯第一部分 PPT 制作待办应跨同课兄弟群自动结项");
  const detail2 = rCross.find((x) => x.item.ref === 2);
  assert.equal(detail2?.state, "detail", "远期 12/31 汇报复合待办应保留汇报节点、剥离已完成 PPT 筹备");
  assert.equal(detail2?.what, "星图技术评估 1 班汇报（PPT 已提交）");
  assert.equal(rCross.find((x) => x.item.ref === 3), undefined, "绝不误伤别课待办");

  const sameChatItems = items.map((x) => ({ ...x, crossChat: x.ref === 3 }));
  const rSplit = parseFollowups(
    '{"followups":[]}',
    ["我（主人自己）：发来文件：第一部分_封面分工及1-3部分_测试.pptx（已读取，内容：...）"],
    sameChatItems,
    SAID,
    NOW,
    "微信群「星图技术评估1班小组」",
    ["我（主人自己）：我的第一部分发在群里啦，一共 13 页，包含封面页、分工目录页，以及 1–3 部分，麻烦大家看一下"],
  );
  assert.equal(rSplit.find((x) => x.item.ref === 1)?.state, "done", "跨轮询相邻批次的文本+文件应配对结项");
  assert.equal(rSplit.find((x) => x.item.ref === 2)?.state, "detail");

  const rNotYet = parseFollowups(
    '{"followups":[]}',
    ["我（主人自己）：没事，我的第一部分刚刚已经做完了，马上发群里"],
    sameChatItems,
    SAID,
    NOW,
    "微信群「星图技术评估1班小组」",
  );
  assert.equal(rNotYet.length, 0, "尚未发出文件前绝不提前结项");
  assert.equal(stripCompletedPrepClause("12.29星图体制与政策18组汇报：本人负责第二章上台，PPT补组员信息"), null);
  assert.equal(stripCompletedPrepClause("星图技术评估 1 班汇报：基于新模板完成 PPT 第 1-3 部分及封面制作"), "星图技术评估 1 班汇报（PPT 已提交）");
});

test("📤 群聊静默裸传分工 PPT 与队友代传本人成品 PPT：精准匹配区间号，不误伤草稿、无关群文件或其他分块", () => {
  const NOW = Date.parse("2026-12-29T19:50:30+08:00");
  const SAID = Date.parse("2026-12-29T19:50:00+08:00");
  const items: FollowItem[] = [
    {
      ref: 1,
      kind: "todo",
      id: 921,
      what: "星图技术评估 1 班汇报：基于新模板完成 PPT 第 1-3 部分及封面制作",
      quote: "下周汇报",
      hasDue: true,
      dueAt: "2026-12-31T05:30:00.000Z",
      crossChat: true,
    },
    {
      ref: 2,
      kind: "todo",
      id: 922,
      what: "完成星图技术评估 PPT 第 7-9 部分制作并上传群内",
      quote: "@所有人 大家别忘了 PPT",
      hasDue: false,
      originNote: "微信原话（微信群「星图技术评估PPT」，2026/12/29 15:03）：@所有人 大家别忘了 PPT\n又提到：微信原话（微信·队友乙，2026/12/29 17:56）：我（主人自己）发来文件：第三部分_7-9部分_队友乙.pptx",
    },
    {
      ref: 3,
      kind: "todo",
      id: 923,
      what: "12.29公共政策18组汇报：本人负责第二章上台",
      quote: "第二章上台",
      hasDue: true,
      dueAt: "2026-12-29T10:30:00.000Z",
      crossChat: true,
    },
  ];

  // 1) Silent bare group PPT upload (no accompanying text message):
  //    PPT-only contributor (no owner stage/presentation role) -> closes #921 directly as done!
  const silentBare = parseFollowups(
    '{"followups":[]}',
    ["我（主人自己） 发来文件：第一部分_封面分工及1-3部分_林小橙.pptx"],
    items,
    SAID,
    NOW,
    "微信群「星图技术评估PPT」",
  );
  assert.equal(silentBare.length, 1);
  assert.equal(silentBare[0].item.ref, 1);
  assert.equal(silentBare[0].state, "done", "本人仅负责 PPT 制作（非上台主讲）时，群内上传对应分工成品即直接结项");

  // 1b) If owner IS also presenting on stage (originNote has 本人负责上台汇报), keep future presentation via detail strip!
  const presenterItems: FollowItem[] = [
    { ...items[0], originNote: "分工确认：本人负责上台汇报，先做 PPT 第 1-3 部分" },
    ...items.slice(1),
  ];
  const silentBarePresenter = parseFollowups(
    '{"followups":[]}',
    ["我（主人自己） 发来文件：第一部分_封面分工及1-3部分_林小橙.pptx"],
    presenterItems,
    SAID,
    NOW,
    "微信群「星图技术评估PPT」",
  );
  assert.equal(silentBarePresenter.length, 1);
  assert.equal(silentBarePresenter[0].item.ref, 1);
  assert.equal(silentBarePresenter[0].state, "detail");
  assert.equal(silentBarePresenter[0].what, "星图技术评估 1 班汇报（PPT 已提交）");

  // 2) Draft filename in silent bare upload must NOT close/strip
  const silentDraft = parseFollowups(
    '{"followups":[]}',
    ["我（主人自己） 发来文件：第一部分_1-3部分_草稿.pptx"],
    items,
    SAID,
    NOW,
    "微信群「星图技术评估PPT」",
  );
  assert.equal(silentDraft.length, 0, "草稿裸传绝不自动结项");

  // 3) Relayed group upload: teammate uploads exact file owner previously sent -> closes #922 only, never collides with #921 (part 1-3 vs 第三部分_7-9部分)
  const relayed = parseFollowups(
    '{"followups":[]}',
    ["队友乙 发来文件：第三部分_7-9部分_队友乙.pptx"],
    items,
    SAID,
    NOW,
    "微信群「星图技术评估PPT」",
  );
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].item.ref, 2);
  assert.equal(relayed[0].state, "done");
  assert.equal(relayed[0].deliveryVerified, true);
  assert.deepEqual(relayed[0].deliveredFiles, ["第三部分_7-9部分_队友乙.pptx"]);

  // 4) Peer uploading their own file that owner never sent must NOT close owner's todo
  const unrelatedPeerFile = parseFollowups(
    '{"followups":[]}',
    ["队友丙 发来文件：第三部分_7-9部分_队友丙自制.pptx"],
    items,
    SAID,
    NOW,
    "微信群「星图技术评估PPT」",
  );
  assert.equal(unrelatedPeerFile.length, 0, "队友上传的并非主人发出过的同名成品，不得误销");
});

test("🎤 上台汇报/答辩口语结项与末尾对比未来日程从句剥离：同群/跨聊精准结项，绝不误销下场未来汇报", () => {
  const NOW = Date.parse("2026-12-29T19:58:00+08:00");
  const SAID = Date.parse("2026-12-29T19:57:00+08:00");
  const todayPres: FollowItem = {
    ref: 1,
    kind: "todo",
    id: 931,
    what: "12.29公共政策18组汇报：本人负责第二章上台，PPT补组员信息",
    quote: "汇报日期应该是12.29",
    hasDue: true,
    dueAt: "2026-12-29T10:30:00.000Z",
  };
  const futurePres: FollowItem = {
    ref: 2,
    kind: "todo",
    id: 932,
    what: "星图技术评估 1 班汇报（PPT 已提交）",
    quote: "周四汇报",
    hasDue: true,
    dueAt: "2026-12-31T05:30:00.000Z",
  };

  assert.equal(
    stripUnrelatedNextEventClause("哈哈谢谢，终于把政策汇报熬过去了，下周就剩咱们周四那场了"),
    "哈哈谢谢，终于把政策汇报熬过去了",
  );
  assert.equal(
    stripUnrelatedNextEventClause("我还没讲完，明天再汇报"),
    "我还没讲完，明天再汇报",
  );

  // Same-chat deterministic close
  const sameChat = parseFollowups(
    '{"followups":[]}',
    ["队友甲：太稳了，刚刚第二章讲得真顺", "我（主人自己）：呼，总算讲完了，紧张死我了"],
    [todayPres, futurePres],
    SAID,
    NOW,
    "微信群「公共政策18小组」",
  );
  assert.equal(sameChat.length, 1);
  assert.equal(sameChat[0].item.id, 931);
  assert.equal(sameChat[0].state, "done");

  // Cross-chat contrast clause ("...熬过去了，下周就剩咱们周四那场了") -> closes today's ONLY, never Thursday's
  const crossItems: FollowItem[] = [{ ...todayPres, crossChat: true }, futurePres];
  const contrastLine = "我（主人自己）：哈哈谢谢，终于把政策汇报熬过去了，下周就剩咱们周四那场了";
  const crossRes = parseFollowups(
    JSON.stringify({ followups: [{ ref: 1, state: "done", quote: contrastLine }] }),
    ["队友乙：恭喜讲完了！", contrastLine],
    crossItems,
    SAID,
    NOW,
    "微信·队友乙",
  );
  assert.equal(crossRes.length, 1);
  assert.equal(crossRes[0].item.id, 931);
  assert.equal(crossRes[0].state, "done");

  // Guardrails: not-yet & future dueAt must NOT close
  assert.equal(
    parseFollowups('{"followups":[]}', ["我（主人自己）：我还没讲完，明天再汇报"], [todayPres], SAID, NOW, "微信群「公共政策18小组」").length,
    0,
  );
  assert.equal(
    parseFollowups('{"followups":[]}', ["我（主人自己）：总算讲完了"], [futurePres], SAID, NOW, "微信群「星图技术评估PPT」").length,
    0,
    "未来日程绝不能被「讲完了」提前销账",
  );
});

test("🛡️ 考前/提交类待办不被无完成动词的语音吐槽误销账（但明确说「刚考完交卷了」照常销账）", () => {
  const AT = Date.parse("2026-12-30T14:51:00+08:00");
  const examTodo: FollowItem = {
    ref: 1,
    kind: "todo",
    id: 206,
    what: "应用统计分析1班当堂测试结课（带电脑，教学楼D楼D501）",
    quote: "请于考试结束前将 word 以附件形式发送至邮箱",
    originNote: "请于考试结束前将 word 以附件形式发送至邮箱",
    hasDue: true,
    dueAt: "2026-12-30T15:10:00+08:00",
    createdAt: Date.parse("2026-12-23T15:31:00+08:00"),
  };
  const rantVoice = "我（主人自己） 发了语音：[语音 14 秒] 说的是：「我我就是争进AI里了，然后我发现AI大人写的东西没有个十分钟」";
  const blocked = parseFollowups(
    JSON.stringify({ followups: [{ ref: 1, state: "done", quote: rantVoice }] }),
    [rantVoice],
    [examTodo],
    AT,
    AT,
    "微信群「学习交流群」",
  );
  assert.equal(blocked.length, 0, "未含完成/交卷动词的语音吐槽不得提前销账考试待办");

  const doneVoice = "我（主人自己） 发了语音：[语音 6 秒] 说的是：「刚考完把报告发邮箱交卷了」";
  const allowed = parseFollowups(
    JSON.stringify({ followups: [{ ref: 1, state: "done", quote: doneVoice }] }),
    [doneVoice],
    [examTodo],
    AT,
    AT,
    "微信群「学习交流群」",
  );
  assert.equal(allowed.length, 1);
  assert.equal(allowed[0].state, "done");
});
