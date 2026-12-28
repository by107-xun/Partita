import assert from "node:assert/strict";
import { test } from "node:test";
import type { JudgeChat } from "../judge/JudgeChat";
import type { PullClient, WxMessage, WxSession } from "../wechat/pullClient";
import { findPulledGroup, groupNameRelevant, isPullGroupTask, looksDefaultName, privatePerson } from "./groupPulled";

const T0 = Date.parse("2026-10-20T10:00:00+08:00") / 1000;
const msg = (ts: number, name: string, content = "随便说一句"): WxMessage => ({ id: `${ts}`, sender: name, name, ts, type: 1, content, self: name === "我" });

function fakeClient(sessions: WxSession[], data: Record<string, WxMessage[]>): PullClient {
  return {
    health: async () => true,
    sessions: async () => sessions,
    messages: async (id, since, limit = 2000) => {
      const m = (data[id] ?? []).filter((x) => x.ts > since).sort((a, b) => a.ts - b.ts);
      return { messages: m.slice(-limit), nextSince: since, hasMore: false };
    },
  };
}
const yes: JudgeChat = async () => "YES";
const no: JudgeChat = async () => "NO";
const boom: JudgeChat = async () => { throw new Error("连不上"); };

const CHECK = { from: "微信·小林7.1", what: "拉周末爬山群（小林让他拉）", quote: "那就建个群吧", atMs: (T0 + 7 * 3600) * 1000 };
const PRIVATE: WxSession = { id: "lin", name: "小林7.1", isGroup: false };
const privateLines = [msg(T0, "小林7.1", "那就建个群吧")];
const GROUP: WxSession = { id: "g1@chatroom", name: "登山！", isGroup: true };
const groupLines = [msg(T0 + 180, "我", "周末几点出发"), msg(T0 + 240, "小林7.1", "八点吧")];

test("★★ 新群、群名相关：算他拉了（2026-11-04）", async () => {
  const c = fakeClient([PRIVATE, GROUP], { lin: privateLines, "g1@chatroom": groupLines });
  const got = await findPulledGroup(c, yes, CHECK);
  assert.equal(got?.name, "登山！");
  assert.equal(got?.firstAtMs, (T0 + 180) * 1000);
});

test("★★ 批次时刻比那句话晚好几小时：按那句话真正说的时刻算，群还是新的", async () => {
  const c = fakeClient([PRIVATE, GROUP], { lin: privateLines, "g1@chatroom": groupLines });
  assert.ok(await findPulledGroup(c, yes, { ...CHECK, atMs: (T0 + 7 * 3600) * 1000 }), "群在批次时刻之前就有了，也认");
});

test("★★ 老群不算：拉群之前就有消息", async () => {
  const old = [msg(T0 - 3 * 86400, "小周"), ...groupLines];
  assert.equal(await findPulledGroup(fakeClient([PRIVATE, GROUP], { lin: privateLines, "g1@chatroom": old }), yes, CHECK), null);
});

test("★★ 对方还没说话也算：刚建的群可能一时没人说话（2026-11-05）", async () => {
  const onlyHim = [msg(T0 + 180, "我")];
  assert.equal((await findPulledGroup(fakeClient([PRIVATE, GROUP], { lin: privateLines, "g1@chatroom": onlyHim }), yes, CHECK))?.name, "登山！");
  const nobody = [msg(T0 + 180, "系统")];
  assert.equal((await findPulledGroup(fakeClient([PRIVATE, GROUP], { lin: privateLines, "g1@chatroom": nobody }), yes, CHECK))?.name, "登山！", "只有进群提示");
});

test("★★ 没起名的群靠人：成员名里有对方或对方说过话才算", async () => {
  const noName = (name: string): WxSession => ({ id: "g3@chatroom", name, isGroup: true });
  const only = [msg(T0 + 180, "我")];
  assert.equal(await findPulledGroup(fakeClient([PRIVATE, noName("阿杰、小周")], { lin: privateLines, "g3@chatroom": only }), boom, CHECK), null, "名单里没有对方");
  assert.ok(await findPulledGroup(fakeClient([PRIVATE, noName("小林7.1、阿杰")], { lin: privateLines, "g3@chatroom": only }), boom, CHECK), "名单里有对方");
  assert.ok(await findPulledGroup(fakeClient([PRIVATE, noName("阿杰、小周")], { lin: privateLines, "g3@chatroom": groupLines }), boom, CHECK), "对方说过话");
});

test("★★ 太晚才有的群不算：两天以后", async () => {
  const lines = [msg(T0 + 3 * 86400, "我"), msg(T0 + 3 * 86400 + 60, "小林7.1")];
  assert.equal(await findPulledGroup(fakeClient([PRIVATE, GROUP], { lin: privateLines, "g1@chatroom": lines }), yes, CHECK), null);
});

test("★★ 群名不相关、模型出错：都不算", async () => {
  const c = fakeClient([PRIVATE, GROUP], { lin: privateLines, "g1@chatroom": groupLines });
  assert.equal(await findPulledGroup(c, no, CHECK), null);
  assert.equal(await findPulledGroup(c, boom, CHECK), null);
});

test("没起名的群看不出来，不问模型也算", async () => {
  const g: WxSession = { id: "g2@chatroom", name: "小林7.1、阿杰、我", isGroup: true };
  const got = await findPulledGroup(fakeClient([PRIVATE, g], { lin: privateLines, "g2@chatroom": groupLines }), boom, CHECK);
  assert.equal(got?.name, g.name);
});

test("翻满了还没到头：算不出是不是新群，当老群", async () => {
  const many = Array.from({ length: 2000 }, (_, i) => msg(T0 + 100 + i, i % 2 ? "我" : "小林7.1"));
  assert.equal(await findPulledGroup(fakeClient([PRIVATE, GROUP], { lin: privateLines, "g1@chatroom": many }), yes, CHECK), null);
});

test("不是拉群的事、不是私聊来的：不查", async () => {
  const c = fakeClient([PRIVATE, GROUP], { lin: privateLines, "g1@chatroom": groupLines });
  assert.equal(await findPulledGroup(c, yes, { ...CHECK, what: "周末去爬山", quote: "周末去爬山吧" }), null);
  assert.equal(await findPulledGroup(c, yes, { ...CHECK, from: "微信群「读书会」" }), null);
});

test("几个小判断", () => {
  assert.equal(isPullGroupTask("拉周末爬山群", ""), true);
  assert.equal(isPullGroupTask("", "那就建个群吧"), true);
  assert.equal(isPullGroupTask("", "拉个群"), true);
  assert.equal(isPullGroupTask("退出那个群", "群里说一下"), false);
  assert.equal(isPullGroupTask("", "我问问他拉不拉群"), false, "在商量");
  assert.equal(isPullGroupTask("", "把他拉黑，群里别说"), false);
  assert.deepEqual(privatePerson("微信·小林-25级"), { full: "小林-25级", who: "小林" });
  assert.equal(privatePerson("微信群「读书会」"), null);
  assert.equal(looksDefaultName("小林、阿杰"), true);
  assert.equal(looksDefaultName("登山！"), false);
  assert.equal(groupNameRelevant("YES"), true);
  assert.equal(groupNameRelevant("NO"), false);
  assert.equal(groupNameRelevant(""), false);
});
