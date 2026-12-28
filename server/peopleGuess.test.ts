import assert from "node:assert/strict";
import { test } from "node:test";
import { closePeopleForTest, initPeople } from "./people";
import { addOwnerTag, listPeopleCards, recordWechatMessages } from "./peopleGraph";
import { enoughToGuess, GUESS_GAP_MS, guessDue, guessRolesFrom, parseRoles } from "./peopleGuess";
import type { JudgeChat } from "./judge/JudgeChat";
import type { WxMessage } from "./wechat/pullClient";
import { WX_TYPE } from "./wechat/pullClient";

const G = { id: "g1@chatroom", name: "读书会", isGroup: true };
const msg = (ts: number, sender: string, name: string, content: string): WxMessage => ({ id: `${sender}${ts}`, sender, name, ts, type: WX_TYPE.TEXT, content, self: false });
const BATCH = [
  msg(1, "wxid_lin", "林老师", "下周的书单我发群里了"),
  msg(2, "wxid_amu", "阿木", "收到林老师，这次材料交给我"),
  msg(3, "wxid_zhou", "小周", "我是这期的负责人，有事找我"),
  msg(4, "wxid_amu", "阿木", "好的"),
  msg(5, "wxid_zhou", "小周", "周六见"),
];
const lines = BATCH.map((m) => `${m.name}：${m.content}`);

test("👥 认角色：原话对不上、名字不在这批里、角色太短的都扔", () => {
  const raw = JSON.stringify({ roles: [
    { name: "小周", role: "负责人", quote: "我是这期的负责人" },
    { name: "阿木", role: "收材料的", quote: "这次材料交给我" },
    { name: "林老师", role: "导师", quote: "他是我们导师" },
    { name: "老王", role: "组长", quote: "周六见" },
    { name: "小周", role: "长", quote: "周六见" },
  ] });
  const got = parseRoles(raw, lines, new Set(["小周", "阿木", "林老师"]));
  assert.deepEqual(got.map((r) => `${r.name}/${r.role}`), ["小周/负责人", "阿木/收材料的"]);
  assert.deepEqual(parseRoles("不是 JSON", lines, new Set(["小周"])), []);
});

test("👥 认角色：增量读的一批常常就三两句 → 够不够数只数别人说的", () => {
  assert.equal(enoughToGuess(BATCH), true);
  assert.equal(enoughToGuess(BATCH.slice(0, 3)), false);
  assert.equal(enoughToGuess([...BATCH.slice(0, 4), { ...BATCH[4], self: true }]), false, "主人自己说的不算");
});

test("👥 认角色：记成「猜的」、没确认；你点了对才算；同一个群 6 小时只认一次；不够 5 条不认", async () => {
  closePeopleForTest(); assert.ok(initPeople(":memory:"));
  recordWechatMessages(G, BATCH);
  let asked = 0;
  const chat: JudgeChat = async () => { asked++; return JSON.stringify({ roles: [{ name: "小周", role: "负责人", quote: "我是这期的负责人" }] }); };
  const t0 = 1_800_000_000_000;
  assert.equal(await guessRolesFrom(G, BATCH, chat, t0), 1);
  const zhou = () => listPeopleCards().find((c) => c.label === "小周")!;
  assert.deepEqual(zhou().tags, [{ tag: "负责人", source: "guess", confirmed: false }]);
  assert.equal(await guessRolesFrom(G, BATCH, chat, t0 + 60_000), 0, "6 小时内不再认");
  assert.equal(asked, 1);
  assert.equal(guessDue(G.id, t0 + 60_000), false);
  assert.equal(guessDue(G.id, t0 + GUESS_GAP_MS), true);
  assert.equal(guessDue("没认过的群@chatroom", t0), true);
  assert.equal(await guessRolesFrom({ ...G, id: "g2@chatroom" }, BATCH.slice(0, 3), chat, t0 + GUESS_GAP_MS + 1), 0, "不够 5 条不认");
  assert.equal(asked, 1);
  addOwnerTag(zhou().id, "负责人");
  assert.deepEqual(zhou().tags, [{ tag: "负责人", source: "guess", confirmed: true }]);
  closePeopleForTest();
});
