import assert from "node:assert/strict";
import { test } from "node:test";
import { CARD_RENEW_AT, exchangesWith, groupExchanges, mixedLines } from "./chatCard";
import { makeChatCard } from "./chatCardRun";
import { closePeopleForTest, initPeople, peopleDb } from "./people";
import { noteOwnerWxid, recordWechatMessages, setOnCardDue } from "./peopleGraph";
import { WX_TYPE, type PullClient, type WxMessage } from "./wechat/pullClient";

const T0 = 1_790_000_000;
let seq = 0;
const say = (ts: number, sender: string, content: string, over: Partial<WxMessage> = {}): WxMessage =>
  ({ id: `${sender}:${ts}:${seq++}`, sender, name: sender === "wxid_amu" ? "阿木" : sender === "wxid_zhou" ? "小周" : "我", ts, type: WX_TYPE.TEXT, content, self: sender === "wxid_me01", ...over });
const GROUP = { id: "g1@chatroom", name: "读书会", isGroup: true };
const owner = (w: string) => w === "wxid_me01";

test("💬 群里的一来一回：挨着接话 10 分钟内算、隔太久不算、别人之间不算；引用回复不挨着也算", () => {
  const msgs = [
    say(T0, "wxid_amu", "这周读哪本"),
    say(T0 + 60, "wxid_me01", "读那本小说吧"),
    say(T0 + 120, "wxid_zhou", "我没意见"),
    say(T0 + 180, "wxid_amu", "行"),
    say(T0 + 3000, "wxid_me01", "那就定了"),
    say(T0 + 9000, "wxid_amu", "收到", { replyTo: { name: "我", wxid: "wxid_me01" } }),
    say(T0 + 9100, "wxid_me01", "好嘞", { replyTo: { name: "小周", wxid: "wxid_zhou" } }),
  ];
  const ex = groupExchanges(msgs, owner);
  const amu = exchangesWith(ex, (w) => w === "wxid_amu").map((m) => m.content);
  assert.deepEqual(amu, ["这周读哪本", "读那本小说吧", "收到"]);
  const zhou = exchangesWith(ex, (w) => w === "wxid_zhou").map((m) => m.content);
  assert.deepEqual(zhou, ["读那本小说吧", "我没意见", "好嘞"], "我说完他接着说（我说话他接话）+ 我引用回他");
  assert.ok(!amu.includes("好嘞"), "「好嘞」挨着阿木那句，但引用的是小周：是在回小周，不算接阿木");
  const byNick = groupExchanges([say(T0, "wxid_me01", "你来吗", { replyTo: { name: "阿木" } })], owner);
  assert.equal(exchangesWith(byNick, (w, name) => !w && name === "阿木").length, 1);
});

test("💬 私聊 + 群里一来一回合给模型看：按时间排，群里的标出是哪个群", () => {
  const lines = mixedLines([say(T0 + 100, "wxid_amu", "在吗")], [{ name: "读书会", msgs: [say(T0, "wxid_me01", "读那本吧")] }]);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^我（群「读书会」） \[/);
  assert.match(lines[1], /^他 \[.*\]：在吗$/);
});

test("💬 上张卡之后新聊够 50 条（私聊两边 + 群里一来一回）→ 自动重出；出完从头数；材料里带上群里那几句", async () => {
  closePeopleForTest(); assert.ok(initPeople(":memory:"));
  noteOwnerWxid("wxid_me01");
  const due: number[] = [];
  setOnCardDue((id) => due.push(id));
  try {
    const priv = Array.from({ length: 30 }, (_, i) => say(T0 + i * 60, i % 2 ? "wxid_me01" : "wxid_amu", `私聊第${i}句`));
    recordWechatMessages({ id: "wxid_amu", name: "阿木", isGroup: false }, priv);
    const db = peopleDb()!;
    const amuId = (db.prepare("select person_id from identities where kind = 'wechat' and key = 'wxid_amu'").get() as { person_id: number }).person_id;
    const n = () => (db.prepare("select n from card_new where person_id = ?").get(amuId) as { n: number } | undefined)?.n ?? 0;
    assert.equal(n(), 30);
    assert.deepEqual(due, []);
    const g1 = [say(T0 + 4000, "wxid_zhou", "大家好"), say(T0 + 4010, "wxid_zhou", "今天几点")];
    for (let i = 0; i < 9; i++) g1.push(say(T0 + 5000 + i * 100, "wxid_amu", `群里问${i}`), say(T0 + 5030 + i * 100, "wxid_me01", `群里答${i}`));
    g1.push(say(T0 + 7000, "wxid_amu", "那明天见"));
    recordWechatMessages(GROUP, g1);
    assert.equal(n(), 48, "跟阿木的 18 句 + 批末他那句后面还没人接，先不算");
    recordWechatMessages(GROUP, [say(T0 + 7050, "wxid_me01", "明天见")]);
    assert.equal(n(), 50);
    assert.deepEqual(due, [amuId], `够 ${CARD_RENEW_AT} 条了`);
    const prompts: string[] = [];
    const chat = async (req: { system: string; user: string }) => {
      prompts.push(req.user);
      return req.system.includes("是什么关系") ? JSON.stringify({ kind: "其他", quote: "" }) : JSON.stringify({ sections: {} });
    };
    const client: PullClient = {
      health: async () => true, sessions: async () => [],
      messages: async (id) => ({ messages: id === "wxid_amu" ? priv : [...g1, say(T0 + 7050, "wxid_me01", "明天见")], nextSince: 0, hasMore: false }),
    };
    const r = await makeChatCard(amuId, { client, chat: chat as never, now: (T0 + 8000) * 1000 });
    assert.equal(r.status, "ready", r.note);
    assert.ok(prompts.some((u) => u.includes("我（群「读书会」）") && u.includes("群里问3")), "群里一来一回的进了材料");
    assert.ok(!prompts.some((u) => u.includes("今天几点")), "群里别人的闲聊不进材料");
    assert.equal(n(), 0, "出完从头数");
  } finally { setOnCardDue(null); closePeopleForTest(); }
});

test("💬 自动出卡连着几个都没取到私聊 = 微信在忙：放回队头、整队停一会儿、不记失败；真没私聊的不会无限重排", async () => {
  closePeopleForTest(); assert.ok(initPeople(":memory:"));
  const { drainRenew, renewCardSoon, renewState, setRenewMakerForTest, unpauseRenewForTest, RENEW_BUSY_STREAK } = await import("./chatCardUse");
  const tried: number[] = [];
  let busy = true;
  setRenewMakerForTest(async (id) => { tried.push(id); return busy ? { status: "no_chat", note: "解好的微信库里没有跟他的私聊" } : { status: "ready" }; });
  try {
    for (const id of [1, 2, 3, 4, 5]) renewCardSoon(id);
    await new Promise((r) => setTimeout(r, 20));
    let s = renewState();
    assert.deepEqual(tried, [1, 2, 3].slice(0, RENEW_BUSY_STREAK), "连着几个没取到就停，不往下烧");
    assert.deepEqual(s.queue, [1, 2, 3, 4, 5], "那几个放回队头，顺序不变");
    assert.deepEqual(s.failed, [], "不记失败");
    assert.ok(s.pausedUntil > Date.now());
    renewCardSoon(6);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(tried.length, RENEW_BUSY_STREAK, "停着的时候新排进来的也只排队不出");
    busy = false; unpauseRenewForTest(); await drainRenew();
    s = renewState();
    assert.deepEqual(s.queue, []);
    assert.deepEqual(tried.slice(RENEW_BUSY_STREAK), [1, 2, 3, 4, 5, 6]);

    setRenewMakerForTest(async (id) => { tried.push(id); return { status: "no_chat", note: "这人没有能读的私聊（只在群里见过）" }; });
    for (const id of [7, 8, 9]) renewCardSoon(id);
    for (let round = 0; round < 3; round++) { await new Promise((r) => setTimeout(r, 20)); unpauseRenewForTest(); await drainRenew(); }
    s = renewState();
    assert.deepEqual(s.queue, []);
    assert.deepEqual(s.failed.sort(), [7, 8, 9]);

    setRenewMakerForTest(async () => ({ status: "error", note: "模型没出成卡（这次算了，再点一次试试）" }));
    for (const id of [10, 11, 12, 13]) renewCardSoon(id);
    await new Promise((r) => setTimeout(r, 20));
    s = renewState();
    assert.deepEqual(s.queue, []);
    assert.equal(s.pausedUntil, 0);
  } finally { setRenewMakerForTest(null); closePeopleForTest(); }
});

test("💬 补算以前的：有卡的从出卡那刻算起、没卡的从 120 天前；私聊 + 群里一来一回；够数的排得出来", async () => {
  closePeopleForTest(); assert.ok(initPeople(":memory:"));
  noteOwnerWxid("wxid_me01");
  setOnCardDue(null);
  try {
    recordWechatMessages({ id: "wxid_amu", name: "阿木", isGroup: false }, [say(T0, "wxid_amu", "hi")]);
    recordWechatMessages({ id: "wxid_zhou", name: "小周", isGroup: false }, [say(T0, "wxid_zhou", "hi")]);
    recordWechatMessages(GROUP, [say(T0, "wxid_zhou", "大家好")]);
    const db = peopleDb()!;
    db.prepare("delete from card_new").run();
    const pid = (w: string) => (db.prepare("select person_id from identities where kind = 'wechat' and key = ?").get(w) as { person_id: number }).person_id;
    const now = (T0 + 100_000) * 1000;
    db.prepare("insert into chat_cards (person_id, kind, body, made_at) values (?, '朋友', '{}', ?)").run(pid("wxid_amu"), new Date((T0 + 50_000) * 1000).toISOString());
    const amuPriv = Array.from({ length: 60 }, (_, i) => say(T0 + 40_000 + i * 300, i % 2 ? "wxid_me01" : "wxid_amu", `第${i}句`));
    const zhouPriv = Array.from({ length: 20 }, (_, i) => say(T0 + 1000 + i * 60, "wxid_zhou", `小周${i}`));
    const group = [say(T0 + 2000, "wxid_zhou", "这周读哪本"), say(T0 + 2060, "wxid_me01", "小说吧"), say(T0 + 2100, "wxid_amu", "路过")];
    const client: PullClient = {
      health: async () => true, sessions: async () => [],
      messages: async (id) => ({ messages: id === "wxid_amu" ? amuPriv : id === "wxid_zhou" ? zhouPriv : id === GROUP.id ? group : [], nextSince: 0, hasMore: false }),
    };
    const { backfillCardCounts, cardsDue } = await import("./chatCardRun");
    const dry = await backfillCardCounts(client, now, false);
    const of = (w: string) => dry.find((r) => r.id === pid(w))!;
    assert.deepEqual([of("wxid_amu").private, of("wxid_amu").group, of("wxid_amu").hasCard], [26, 0, true], "出卡之后的 26 句（T0+50000 之后）");
    assert.deepEqual([of("wxid_zhou").private, of("wxid_zhou").group], [20, 2], "没卡的从 120 天前算；群里他问我答那一来一回 2 句");
    assert.equal((db.prepare("select count(*) n from card_new").get() as { n: number }).n, 0, "write=false 不落库");
    await backfillCardCounts(client, now, true);
    assert.equal((db.prepare("select n from card_new where person_id = ?").get(pid("wxid_zhou")) as { n: number }).n, 22);
    assert.deepEqual(cardsDue(), [], "都不够 50");
  } finally { closePeopleForTest(); }
});
