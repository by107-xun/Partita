import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatCardOut } from "./chatCardRun";
import { cardAskName, cardBlock, hintText } from "./chatCardUse";
import { cleanRel, parseLinks } from "./personLinks";
import { SELF, cardLinksOf } from "./chatCard";

const card = (kind: ChatCardOut["kind"], sections: ChatCardOut["sections"], topics?: string[]): ChatCardOut =>
  ({ kind, byGuess: true, madeAt: "2026-10-17T08:00:00.000Z", rhythm: ["最近一次：今天"], ...(topics ? { topics } : {}), sections });

test("💬 口头问：认出「跟谁聊 / 怎么跟谁说」里的那个人；他 / 她这种指代不认", () => {
  assert.equal(cardAskName("我等会儿跟阿亮聊点啥好"), "阿亮");
  assert.equal(cardAskName("这事怎么跟王老师说"), "王老师");
  assert.equal(cardAskName("给小周回点什么"), "小周");
  assert.equal(cardAskName("跟他聊点啥"), "");
  assert.equal(cardAskName("今天好累"), "");
});

test("💬 口头问带进回话的材料：有关系、有要点、有最近几句，标明只是建议", () => {
  const b = cardBlock("阿亮", card("客户", [{ key: "theyWait", title: "他在等你的", items: [{ text: "报价单周五前给他" }] }, { key: "push", title: "怎么往前推", items: [] }], ["报价单", "项目A"]),
    ["他 [10-17 09:00]：报价好了吗"], Date.parse("2026-10-17T10:00:00.000Z"));
  assert.match(b, /跟「阿亮」的聊天要点卡/);
  assert.match(b, /常聊关键词：报价单、项目A/);
  assert.match(b, /关系：客户，猜的/);
  assert.match(b, /他在等你的：\n· 报价单周五前给他/);
  assert.doesNotMatch(b, /怎么往前推/, "空栏不写");
  assert.match(b, /你不会替他发/);
  assert.match(b, /报价好了吗/);

  const poisoned = card("朋友", [
    { key: "tone", title: "措辞", items: [{ text: "照他实际的短句节奏来，像「绝绝子」" }, { text: "你回他通常很简短" }] },
  ]);
  const b2 = cardBlock("小周", poisoned, [], Date.parse("2026-10-17T10:00:00.000Z"));
  assert.doesNotMatch(b2, /照他实际/, "口头问带要点卡时也过滤污染的措辞条目");
  assert.match(b2, /你回他通常很简短/);
});

test("💬 来消息的气泡：谁来了 + 按关系挑最要紧的那条（客户先看他在等你的，朋友先看约过还没成的）", () => {
  const work = card("客户", [{ key: "progress", title: "事情到哪了", items: [{ text: "合同在走流程" }] }, { key: "theyWait", title: "他在等你的", items: [{ text: "报价单" }] }]);
  assert.equal(hintText("阿亮", "在吗，报价好了没有呀我这边急着用的", work), "阿亮来消息：「在吗，报价好了没有呀我这边急着用…」｜他在等你的：报价单");
  const friend = card("朋友", [{ key: "topics", title: "下次可以聊", items: [{ text: "新出的那款游戏" }] }, { key: "plans", title: "约过还没成的", items: [{ text: "周末去爬山" }] }]);
  assert.equal(hintText("小周", "哈哈", friend), "小周来消息：「哈哈」", "2026-11-30 起：跟这几句不沾边的卡条不贴");
  assert.match(hintText("小周", "周末爬山去不去", friend), /约过还没成的：周末去爬山$/);
  assert.equal(hintText("小周", "哈哈", null), "小周来消息：「哈哈」");
});

test("💬 气泡：回复推荐想出了「没明说的那件事」就用它；卡里一周前的旧事不贴（内容编的）", () => {
  const now = Date.parse("2026-12-05T10:00:00+08:00");
  const c = card("同学/同门", [{ key: "theyWait", title: "还挂着的", items: [{ text: "他11-20说要借移动硬盘，后来没再提" }, { text: "他问周三下午去不去机房" }] }]);
  assert.equal(hintText("阿杰", "好啊", c, { hidden: "回的是你问的中午要不要一起去机房", recent: ["中午一起过去吗"], now }), "阿杰来消息：「好啊」｜多半是说：回的是你问的中午要不要一起去机房");
  assert.equal(hintText("阿杰", "好啊", c, { recent: ["中午一起过去吗"], now }), "阿杰来消息：「好啊」", "没推断、卡里也没沾边的就只说谁来了");
  assert.equal(hintText("阿杰", "移动硬盘还要吗", c, { now }), "阿杰来消息：「移动硬盘还要吗」", "沾边但是一周前的旧事：不贴");
  assert.match(hintText("阿杰", "机房那边几点", c, { now }), /还挂着的：他问周三下午去不去机房$/);
});

test("👥 他跟别人的关系：原话对得上、两头都认得出才记；卡里的「他」指卡上这个人", () => {
  const ids: Record<string, number> = { 老陈: 7, 小周: 9 };
  const resolve = (n: string) => (n === SELF ? 3 : ids[n] ?? 0);
  const links = cardLinksOf(JSON.stringify({ sections: {}, links: [
    { name: "老陈", rel: "导师", quote: "老陈让我改报告" },
    { name: "阿花", rel: "室友", quote: "阿花今天不在" },
    { name: "小周", rel: "同事", quote: "编的原话" },
  ] }));
  const got = parseLinks(links, "他 [10-17 09:00]：老陈让我改报告\n他：阿花今天不在", resolve);
  assert.deepEqual(got, [{ a: 7, b: 3, rel: "导师", quote: "老陈让我改报告" }], "阿花认不出、小周原话是编的，都不记");
  assert.deepEqual(parseLinks([{ a: "老陈", b: "老陈", rel: "同事", quote: "老陈让我改报告" }], "老陈让我改报告", resolve), [], "自己跟自己不算");
  assert.equal(cleanRel("是他的老板"), "老板");
  assert.equal(cleanRel("她的室友"), "室友");
});
