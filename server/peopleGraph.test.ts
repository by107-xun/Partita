import assert from "node:assert/strict";
import { test } from "node:test";
import { addPerson, addVoiceprint, closePeopleForTest, initPeople, mergeNames, peopleAliasTable, peopleDb, peopleWechatContactAliases, renamePerson } from "./people";
import { addOwnerTag, attachNames, deletePerson, importAddressBook, isPersonWxid, linksForNames, listPeopleCards, mentionBriefs, mentionedNames, mergePersons, peopleMentioned, personBrief, personDetail, mergeToolIdTwins, peopleGraphView, recordWechatMessages, rejectSame, removeTag, samePersonPairs } from "./peopleGraph";
import { setPrivacy } from "./privacy";
import type { WxMessage } from "./wechat/pullClient";
import { WX_TYPE } from "./wechat/pullClient";

function fresh() { closePeopleForTest(); assert.ok(initPeople(":memory:")); }
const msg = (ts: number, sender: string, name: string, over: Partial<WxMessage> = {}): WxMessage =>
  ({ id: `${sender}:${ts}`, sender, name, ts, type: WX_TYPE.TEXT, content: "你好", self: false, ...over });
const GROUP = { id: "g1@chatroom", name: "读书会", isGroup: true };

test("👥 不是人的号不收：公众号、文件传输助手、群", () => {
  assert.equal(isPersonWxid("gh_abc"), false);
  assert.equal(isPersonWxid("filehelper"), false);
  assert.equal(isPersonWxid("g1@chatroom"), false);
  assert.equal(isPersonWxid("wxid_amu"), true);
});

test("👥 通讯录：只收聊过的；备注当名字、标签当标签、私聊条数照抄；再导一次跟着微信改", () => {
  fresh();
  const r = importAddressBook([
    { wxid: "wxid_amu", remark: "阿木", nick_name: "Moo", labels: ["同学"], msg_count: 213, last_msg_time: 1_790_000_000 },
    { wxid: "wxid_never", remark: "没聊过的", msg_count: 0 },
    { wxid: "gh_news", nick_name: "某公众号", msg_count: 50 },
  ]);
  assert.equal(r.people, 1);
  let c = listPeopleCards();
  assert.equal(c.length, 1);
  assert.equal(c[0].label, "阿木");
  assert.equal(c[0].labelSource, "wechat_remark");
  assert.deepEqual(c[0].tags.map((t) => `${t.tag}/${t.source}`), ["同学/wechat_label"]);
  assert.equal(c[0].privateCount, 213);
  assert.deepEqual(c[0].from, ["微信好友"]);
  importAddressBook([{ wxid: "wxid_amu", remark: "阿木哥", labels: ["同事"], msg_count: 220, last_msg_time: 1_790_100_000 }]);
  c = listPeopleCards();
  assert.equal(c[0].label, "阿木哥", "改了备注跟着改");
  assert.deepEqual(c[0].tags.map((t) => t.tag), ["同事"], "微信里删了的标签这边也删");
  assert.equal(c[0].privateCount, 220, "照抄不累加");
});

test("👥 主人自己被误建成一个人（自己发的消息上只有库内编号，别人引用他时带的才是真号）：认出他的号后并回主人，回他的改记成回主人", async () => {
  fresh();
  const { noteOwnerWxid, ownerWxidFromDbDir } = await import("./peopleGraph");
  recordWechatMessages(GROUP, [
    msg(100, "2", "我", { self: true }),
    msg(101, "wxid_zhou", "小周", { type: WX_TYPE.QUOTE, replyTo: { name: "半糖", wxid: "wxid_mine01" } }),
  ]);
  assert.deepEqual(listPeopleCards().map((c) => c.label).sort(), ["半糖", "小周"], "修之前：他被当成了一个人");
  assert.equal(ownerWxidFromDbDir("D:\\xwechat_files\\wxid_mine01_a1b2\\db_storage"), "wxid_mine01");
  assert.equal(ownerWxidFromDbDir("D:/xwechat_files/wxid_mine01_a1b2/db_storage/"), "wxid_mine01");
  assert.equal(ownerWxidFromDbDir("D:\\随便\\db_storage"), "", "认不出就不认");
  noteOwnerWxid(ownerWxidFromDbDir("D:\\xwechat_files\\wxid_mine01_a1b2\\db_storage"));
  assert.deepEqual(listPeopleCards().map((c) => c.label), ["小周"], "并回主人，人物列表里不再有他");
  const zhou = listPeopleCards()[0].id;
  assert.equal((peopleDb()!.prepare("select count from relations where a_id = ? and b_id = 0 and kind = 'replied'").get(zhou) as { count: number }).count, 1, "小周回过他 → 回过主人");
  recordWechatMessages(GROUP, [msg(102, "wxid_chen", "老陈", { type: WX_TYPE.QUOTE, replyTo: { name: "半糖", wxid: "wxid_mine01" } })]);
  assert.deepEqual(listPeopleCards().map((c) => c.label).sort(), ["小周", "老陈"], "以后再被引用也不再建出来");
});

test("👥 微信的系统通知（撤回 / 加群）不是人：不建；以前建出来的「系统消息」收掉，真叫这个名字、有真微信号的不动", () => {
  fresh();
  const db = peopleDb()!;
  db.prepare("insert into people (id, label, named_by_owner, is_owner, first_heard_at, last_heard_at, encounter_count, label_source) values (90, '系统消息', 0, 0, '', '', 0, 'auto')").run();
  db.prepare("insert into identities (person_id, kind, key, display, source, first_seen, last_seen) values (90, 'wechat', '22', '系统消息', 'chat', '', '')").run();
  recordWechatMessages(GROUP, [
    msg(100, "33", "系统消息", { type: WX_TYPE.SYSTEM, content: "" }),
    msg(101, "wxid_zhou", "小周", { type: WX_TYPE.RECALL, content: "撤回了一条消息" }),
    msg(102, "wxid_sys", "系统消息"),
  ]);
  assert.deepEqual(listPeopleCards().map((c) => c.id === 90 ? "老的那个" : c.label), ["系统消息"]);
  assert.notEqual(listPeopleCards()[0].id, 90, "留下的是有真微信号的那个");
});

test("👥 认主人的号时，那个人身上还挂着别的微信号 → 是真有这么个人，只把号挪走，人不删", async () => {
  fresh();
  const { noteOwnerWxid } = await import("./peopleGraph");
  importAddressBook([{ wxid: "wxid_amu", remark: "阿木", msg_count: 3 }]);
  const amu = listPeopleCards()[0].id;
  peopleDb()!.prepare("insert into identities (person_id, kind, key, display, source, first_seen, last_seen) values (?, 'wechat', 'wxid_mine01', '', 'chat', '', '')").run(amu);
  noteOwnerWxid("wxid_mine01");
  assert.equal(listPeopleCards().length, 1);
});

test("👥 你告诉它「这人也叫老周」：话里这么叫就认得是他；一个叫法只归一个人；删掉就不认了；不进会议转写那张同音表", async () => {
  fresh();
  const { setCalledAs } = await import("./peopleGraph");
  importAddressBook([{ wxid: "wxid_zhou", remark: "周明", msg_count: 3 }, { wxid: "wxid_zq", remark: "周晴", msg_count: 3 }]);
  const [ming, qing] = ["周明", "周晴"].map((n) => listPeopleCards().find((c) => c.label === n)!.id);
  assert.deepEqual(peopleMentioned("老周让我晚上去开会"), [], "没告诉它之前认不出");
  assert.deepEqual(setCalledAs(ming, "老周", true), { ok: true });
  assert.deepEqual(peopleMentioned("老周让我晚上去开会").map((m) => m.label), ["周明"]);
  assert.deepEqual(personDetail(ming)?.calledAs, ["老周"]);
  assert.deepEqual(setCalledAs(qing, "老周", true), { ok: false, takenBy: "周明" }, "已经给了别人的不悄悄挪过来");
  assert.equal(peopleAliasTable().length, 0, "转写里的原话不被改写");
  setCalledAs(ming, "老周", false);
  assert.deepEqual(peopleMentioned("老周让我晚上去开会"), []);
});

test("👥 你在人物页改过的名字，导入不覆盖", () => {
  fresh();
  importAddressBook([{ wxid: "wxid_amu", remark: "阿木", msg_count: 3 }]);
  const id = listPeopleCards()[0].id;
  renamePerson(id, "木头");
  importAddressBook([{ wxid: "wxid_amu", remark: "阿木", msg_count: 4 }]);
  assert.equal(listPeopleCards()[0].label, "木头");
});

test("👥 读群消息：发送人成了人、记在哪个群说过话、回过谁、@过谁；回给主人记成 b=0，不把主人建成一个人", () => {
  fresh();
  importAddressBook([{ wxid: "wxid_amu", remark: "阿木", msg_count: 3 }]);
  recordWechatMessages(GROUP, [
    msg(100, "wxid_me", "我", { self: true }),
    msg(101, "wxid_amu", "木木"),
    msg(102, "wxid_zhou", "小周", { content: "@木木 周三交", type: WX_TYPE.TEXT }),
    msg(103, "wxid_chen", "老陈", { type: WX_TYPE.QUOTE, replyTo: { name: "小周", wxid: "wxid_zhou" } }),
    msg(104, "wxid_chen", "老陈", { type: WX_TYPE.QUOTE, replyTo: { name: "我", wxid: "wxid_me" } }),
  ]);
  recordWechatMessages(GROUP, [msg(200, "wxid_zhou", "小周", { type: WX_TYPE.QUOTE, replyTo: { name: "我", wxid: "wxid_me" } })]);
  const cards = listPeopleCards();
  assert.deepEqual(cards.map((c) => c.label).sort(), ["小周", "老陈", "阿木"].sort(), "主人不在人列表里");
  const amu = personDetail(cards.find((c) => c.label === "阿木")!.id)!;
  assert.equal(amu.label, "阿木", "备注名不被群昵称盖掉");
  assert.deepEqual(amu.nicks, [{ group: "读书会", nick: "木木" }]);
  assert.deepEqual(amu.from.sort(), ["微信好友", "微信群"].sort());
  const zhou = personDetail(cards.find((c) => c.label === "小周")!.id)!;
  assert.equal(zhou.close.find((x) => x.label === "阿木")?.count, 1, "小周 @过阿木");
  assert.equal(zhou.close.find((x) => x.label === "老陈")?.count, 1, "老陈回过小周");
  assert.equal(zhou.toOwner, 1);
  const chen = personDetail(cards.find((c) => c.label === "老陈")!.id)!;
  assert.equal(chen.toOwner, 1);
  assert.equal(chen.groups[0].count, 2);
  const ownerRows = peopleDb()!.prepare("select count(*) n from people where is_owner = 1").get() as { n: number };
  assert.equal(ownerRows.n, 1);
});

test("👥 隐私模式开着一个字不写", () => {
  fresh();
  setPrivacy(true);
  try {
    importAddressBook([{ wxid: "wxid_amu", remark: "阿木", msg_count: 3 }]);
    recordWechatMessages(GROUP, [msg(1, "wxid_zhou", "小周")]);
    assert.equal(listPeopleCards().length, 0);
  } finally { setPrivacy(false); }
  closePeopleForTest();
});

test("👥 @谁：微信 @ 后面跟名字和一个空格；@所有人不算", () => {
  assert.deepEqual(mentionedNames("@木木 周三交 @所有人 看下"), ["木木"]);
  assert.deepEqual(mentionedNames("@小周 你好"), ["小周"]);
});

test("👥 人物页动作：加 / 删自己的标签（微信标签删不掉）；合并两人关系次数加起来；删人并「别再记」后不再建出来", () => {
  fresh();
  importAddressBook([{ wxid: "wxid_amu", remark: "阿木", labels: ["同学"], msg_count: 3 }]);
  recordWechatMessages(GROUP, [msg(1, "wxid_zhou", "小周"), msg(2, "wxid_zhou2", "周周", { type: WX_TYPE.QUOTE, replyTo: { name: "小周", wxid: "wxid_zhou" } })]);
  const id = (label: string) => listPeopleCards().find((c) => c.label === label)!.id;
  assert.ok(addOwnerTag(id("阿木"), "球友"));
  assert.equal(removeTag(id("阿木"), "同学"), false, "微信标签要去微信里改");
  assert.ok(removeTag(id("阿木"), "球友"));
  assert.ok(mergePersons(id("小周"), id("周周")));
  const zhou = personDetail(id("小周"))!;
  assert.deepEqual(zhou.wechatIds.sort(), ["wxid_zhou", "wxid_zhou2"]);
  assert.equal(zhou.groups[0].count, 2, "两个号在群里说的话加起来");
  assert.equal(zhou.close.length, 0, "自己回自己不算来往");
  assert.ok(deletePerson(id("阿木"), true));
  recordWechatMessages(GROUP, [msg(3, "wxid_amu", "木木")]);
  assert.equal(listPeopleCards().some((c) => c.label === "阿木" || c.label === "木木"), false, "说过别再记，就不再建出来");
  closePeopleForTest();
});

test("👥 第 3 步：话里提到的人 —— 备注、群昵称都认得出，长名字优先，「某人N」不算；一句话说清是谁；微信查人对到他的私聊", async () => {
  fresh();
  importAddressBook([{ wxid: "wxid_amu", remark: "阿木", labels: ["同学"], msg_count: 213, last_msg_time: Math.floor(Date.now() / 1000) - 86400 }]);
  recordWechatMessages(GROUP, [msg(1, "wxid_amu", "木木同学"), msg(2, "wxid_zhou", "小周")]);
  const got = peopleMentioned("木木同学说周三交，小周也在");
  assert.deepEqual(got.map((p) => `${p.label}/${p.as}`), ["阿木/木木同学", "小周/小周"]);
  assert.deepEqual(peopleMentioned("今天好累"), []);
  const brief = personBrief(got[0].id, got[0].as);
  assert.match(brief, /^木木同学（就是阿木）：同学；跟主人私聊 213 条，最近昨天；在「读书会」群里/);
  const { sessionOfPersonMentioned } = await import("./wechat/lookup");
  const s = sessionOfPersonMentioned([{ id: "g1@chatroom", name: "读书会", isGroup: true }, { id: "wxid_amu", name: "阿木", isGroup: false }], "木木同学最近找过我吗");
  assert.equal(s?.id, "wxid_amu");
  closePeopleForTest();
});

test("👥 同名不同人：两个「小王」是两个人；话里提「小王」分不清就照实说，在某个群的上下文里就认那个群的；查微信不猜；列表标同名", async () => {
  fresh();
  importAddressBook([{ wxid: "wxid_wang1", remark: "小王", labels: ["同事"], msg_count: 30 }]);
  recordWechatMessages(GROUP, [msg(1, "wxid_wang2", "小王"), msg(2, "wxid_amu", "阿木")]);
  const cards = listPeopleCards().filter((c) => c.label === "小王");
  assert.equal(cards.length, 2, "微信号不同就是两个人");
  assert.ok(cards.every((c) => c.sameName));
  assert.deepEqual(cards.map((c) => c.where).sort(), ["同事·微信好友", "读书会群"].sort());
  const m = peopleMentioned("小王说周三交");
  assert.equal(m.length, 1);
  assert.equal(m[0].others.length, 1, "分不清");
  assert.match(mentionBriefs("小王说周三交")[0], /「小王」对得上 2 个人：.*分不清是哪个就别认定/);
  const inGroup = peopleMentioned("小王说周三交", 4, { groupId: GROUP.id });
  assert.equal(inGroup[0].others.length, 0, "在读书会的上下文里就是群里那个");
  assert.equal(personDetail(inGroup[0].id)!.wechatIds[0], "wxid_wang2");
  const { sessionOfPersonMentioned } = await import("./wechat/lookup");
  assert.equal(sessionOfPersonMentioned([{ id: "wxid_wang1", name: "小王", isGroup: false }], "小王找我了吗"), null, "同名不猜");
  closePeopleForTest();
});

test("👥 同名不同人：同一个群里两个人用同一个昵称，回谁 / @谁对不准就不记", () => {
  fresh();
  recordWechatMessages(GROUP, [msg(1, "wxid_a", "阿明"), msg(2, "wxid_b", "阿明"), msg(3, "wxid_c", "老陈", { content: "@阿明\u2005你看下" })]);
  const chen = personDetail(listPeopleCards().find((c) => c.label === "老陈")!.id)!;
  assert.equal(chen.close.length, 0);
  closePeopleForTest();
});

test("👥 第 4 步：会议里的名字 ↔ 微信里读音一样的人（同名的都列出来）；以前按会议记下的人 ↔ 微信里的人；两个微信号永不配对；「不是」记下来", () => {
  fresh();
  importAddressBook([{ wxid: "wxid_li", remark: "李明", msg_count: 5 }, { wxid: "wxid_fang", remark: "汪芳", msg_count: 5 }]);
  recordWechatMessages(GROUP, [msg(1, "wxid_li2", "李明")]);
  const links = linksForNames(["黎明"]);
  assert.equal(links.length, 2);
  assert.equal(samePersonPairs().length, 0, "两个李明都有微信号，永不互相提示");
  mergeNames(["王芳"], "王芳");
  const pairs = samePersonPairs();
  assert.deepEqual(pairs.map((p) => `${p.a.label}↔${p.b.label}`), ["王芳↔汪芳"]);
  rejectSame(`p:${pairs[0].a.id}`, `p:${pairs[0].b.id}`);
  assert.equal(samePersonPairs().length, 0, "说过不是就不再提");
  const friend = links.find((l) => l.where.includes("微信好友"))!;
  assert.ok(attachNames(["黎明"], friend.id));
  assert.ok(peopleAliasTable().some((a) => a.alias === "黎明" && a.to === "李明"));
  rejectSame("name:黎明", `p:${links.find((l) => l.id !== friend.id)!.id}`);
  assert.deepEqual(linksForNames(["黎明"]).map((l) => l.id), [friend.id], "另一个李明说过不是");
  closePeopleForTest();
});

const PRIVATE_AMU = { id: "wxid_amu", name: "阿木", isGroup: false };

test("🔗 私聊里对方没带微信号（工具给了纯数字编号）→ 记到会话那个微信号上，不另建一个同名的人", () => {
  fresh();
  importAddressBook([{ wxid: "wxid_amu", remark: "阿木", msg_count: 30 }]);
  recordWechatMessages(PRIVATE_AMU, [msg(1, "1018", "阿木"), msg(2, "1018", "阿木")]);
  assert.deepEqual(listPeopleCards().map((c) => c.label), ["阿木"], "还是一个人");
  closePeopleForTest();
});

test("🔗 已经建出来的替身：只挂纯数字、没进过群、同名里恰好一个有真微信号 → 并过去；再跑一遍什么都不做", () => {
  fresh();
  importAddressBook([{ wxid: "wxid_amu", remark: "阿木", msg_count: 30 }]);
  peopleDb()!.prepare("insert into people (label, first_heard_at, last_heard_at) values ('阿木', '2026-10-01', '2026-10-01')").run();
  const twin = (peopleDb()!.prepare("select max(id) id from people").get() as { id: number }).id;
  peopleDb()!.prepare("insert into identities (person_id, kind, key, display, source, first_seen, last_seen) values (?, 'wechat', '1018', '阿木', 'chat', '2026-10-01', '2026-10-01')").run(twin);
  assert.equal(listPeopleCards().length, 2);
  assert.equal(mergeToolIdTwins(), 1);
  const left = listPeopleCards();
  assert.equal(left.length, 1);
  assert.deepEqual(personDetail(left[0].id)!.wechatIds.sort(), ["1018", "wxid_amu"], "编号挂到真人身上");
  assert.equal(mergeToolIdTwins(), 0, "幂等");
  closePeopleForTest();
});

test("🔗 不并：在群里出现过的纯数字（可能真是另一个同名的人）、同名里有两个真微信号（分不清并给谁）", () => {
  fresh();
  importAddressBook([{ wxid: "wxid_amu", remark: "阿木", msg_count: 30 }]);
  recordWechatMessages(GROUP, [msg(1, "2002", "阿木")]);
  assert.equal(mergeToolIdTwins(), 0);
  assert.equal(listPeopleCards().length, 2);
  fresh();
  importAddressBook([{ wxid: "wxid_amu", remark: "阿木", msg_count: 30 }, { wxid: "wxid_amu2", remark: "阿木", msg_count: 5 }]);
  peopleDb()!.prepare("insert into people (label, first_heard_at, last_heard_at) values ('阿木', '2026-10-01', '2026-10-01')").run();
  const twin = (peopleDb()!.prepare("select max(id) id from people").get() as { id: number }).id;
  peopleDb()!.prepare("insert into identities (person_id, kind, key, display, source, first_seen, last_seen) values (?, 'wechat', '1018', '阿木', 'chat', '2026-10-01', '2026-10-01')").run(twin);
  assert.equal(mergeToolIdTwins(), 0, "两个真阿木，替身归谁说不清");
  assert.equal(listPeopleCards().length, 3);
  closePeopleForTest();
});

test("🕸 关系图：你在中间、私聊过的连你（标关系）、群是一个点连着成员、人和人之间回过话的有线", () => {
  fresh();
  importAddressBook([{ wxid: "wxid_amu", remark: "阿木", msg_count: 30 }]);
  recordWechatMessages(GROUP, [
    msg(1, "wxid_amu", "阿木"),
    msg(2, "wxid_zhou", "小周", { replyTo: { wxid: "wxid_amu", name: "阿木" } }),
  ]);
  const amu = listPeopleCards().find((c) => c.label === "阿木")!.id;
  peopleDb()!.prepare("insert into person_relation (person_id, kind, source, confirmed, quote, at) values (?, '朋友', 'owner', 1, '', '2026-10-19')").run(amu);
  const g = peopleGraphView();
  assert.ok(g.nodes.some((n) => n.id === "me" && n.kind === "owner"));
  assert.ok(g.nodes.some((n) => n.kind === "group" && n.label === "读书会"));
  const priv = g.edges.find((e) => e.kind === "private" && e.b === `p${amu}`);
  assert.equal(priv?.label, "朋友");
  assert.equal(g.edges.filter((e) => e.kind === "member").length, 2, "两个人都连到群上");
  assert.equal(g.edges.filter((e) => e.kind === "talk").length, 1, "小周回过阿木");
  assert.ok(!g.edges.some((e) => e.kind === "private" && e.b !== `p${amu}`), "只在群里见过的不连你");
  closePeopleForTest();
});

test("🎙 人物卡声纹来源计数与待认领电脑麦访客标记：合并进熟人后自动继承电脑麦声纹且不再标待认领", () => {
  fresh();
  importAddressBook([{ wxid: "wxid_amu", remark: "阿木", msg_count: 10 }]);
  const guestId = addPerson("某人2");
  addVoiceprint(guestId, new Float32Array([1, 0, 0, 0]));
  let cards = listPeopleCards();
  const guest = cards.find((c) => c.id === guestId)!;
  const amu = cards.find((c) => c.label === "阿木")!;
  assert.deepEqual(guest.voiceSources, { live: 1, phone: 0, wechat: 0 });
  assert.equal(guest.unclaimedLiveVoice, true, "未命名的电脑麦访客标为待认领");
  assert.equal(guest.encounterCount, 1);
  assert.deepEqual(amu.voiceSources, { live: 0, phone: 0, wechat: 0 });
  assert.equal(amu.unclaimedLiveVoice, false);

  mergePersons(amu.id, guestId);
  cards = listPeopleCards();
  const merged = cards.find((c) => c.id === amu.id)!;
  assert.deepEqual(merged.voiceSources, { live: 1, phone: 0, wechat: 0 }, "合并后熟人继承电脑麦声纹");
  assert.equal(merged.unclaimedLiveVoice, false, "已命名熟人不再标待认领");
  closePeopleForTest();
});

test("🔊 语音同音安全纠偏：三字同音唯一命中、两字共字同音命中、多同音人不瞎猜、普通词不误撞", () => {
  fresh();
  importAddressBook([
    { wxid: "wxid_c1", remark: "林思远", msg_count: 10 },
    { wxid: "wxid_c2", remark: "周杰", msg_count: 8 },
    { wxid: "wxid_c3", remark: "赵子明", msg_count: 6 },
    { wxid: "wxid_c4", remark: "赵子铭", msg_count: 6 },
  ]);
  const m1 = peopleMentioned("帮我查一下林思源刚说的那个无线网卡速度");
  assert.equal(m1.length, 1);
  assert.equal(m1[0].label, "林思远");
  assert.equal(m1[0].as, "林思源");
  assert.equal(m1[0].homophone, true);
  assert.deepEqual(m1[0].others, []);

  const m2 = peopleMentioned("周结刚发的消息是啥");
  assert.equal(m2.length, 1);
  assert.equal(m2[0].label, "周杰");
  assert.equal(m2[0].homophone, true);

  const m3 = peopleMentioned("赵子鸣刚才说了啥");
  assert.equal(m3.length, 1);
  assert.equal(m3[0].others.length, 1, "多位同音人必须保留歧义列表，不擅自硬归");

  assert.deepEqual(peopleMentioned("今天晚上天气不错出去散散步"), []);
  closePeopleForTest();
});

test("🔊 微信带后缀备注自动抽纯姓名进熟人同音表与提及匹配；同音碰撞保守跳过", () => {
  fresh();
  importAddressBook([
    { wxid: "wxid_s1", remark: "陈毅-25级-数据分析", msg_count: 10 },
    { wxid: "wxid_s2", remark: "林晓（社区代购）", msg_count: 6 },
    { wxid: "wxid_s3", remark: "赵子明-25级", msg_count: 5 },
    { wxid: "wxid_s4", remark: "赵子铭-24级", msg_count: 5 },
  ]);
  const aliases = peopleWechatContactAliases();
  assert.ok(aliases.some((a) => a.alias === "陈毅" && a.to === "陈毅" && a.strict === true), "剥离 -年级-专业 后缀并开启2字语境保护");
  assert.ok(aliases.some((a) => a.alias === "林晓" && a.to === "林晓" && a.strict === true), "剥离括号备注");
  assert.ok(!aliases.some((a) => a.alias === "赵子明" || a.alias === "赵子铭"), "同音对应两个不同熟人时保守跳过");
  const hit = peopleMentioned("帮我查一下陈一刚才发的消息");
  assert.equal(hit.length, 1);
  assert.equal(hit[0].label, "陈毅-25级-数据分析");
  assert.equal(hit[0].homophone, true);
  closePeopleForTest();
});
