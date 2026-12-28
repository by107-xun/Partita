import assert from "node:assert/strict";
import { test } from "node:test";
import { agendaLines, agendaRelation, type AgendaTodo } from "./replyAgenda";

const at = (hm: string) => new Date(`2026-12-07T${hm}:00+08:00`).toISOString();
const todos: AgendaTodo[] = [
  { what: "中午一起吃饭", dueAt: at("12:00"), originNote: "会上原话（手机随身听，2026/12/07 08:30，叫到你）：阿杰中午一起吃饭啊" },
  { what: "去工位开会", dueAt: at("12:15"), originNote: "微信原话（微信群「工位群」，2026/12/07 09:10，对所有人说的）：十二点一刻都到工位" },
  { what: "去健身", dueAt: at("20:00"), originNote: "微信原话（微信·老周，2026/11/07 21:10，叫到你）：以后每周一晚上一起去健身" },
  { what: "交表", dueAt: at("08:00"), originNote: "微信原话（微信·老周，2026/12/06 20:00，叫到你）：明早八点交表" },
];
const now = Date.parse("2026-12-07T11:55:00+08:00");

test("🗓 每件安排跟对方什么关系：私聊来的 > TA 也在的群 > 提到了 TA > 看不出", () => {
  assert.deepEqual(agendaRelation(todos[2], { label: "老周", groups: [] }), [4, "就是你们私聊里说的"]);
  assert.deepEqual(agendaRelation(todos[1], { label: "小林", groups: ["工位群"] }), [3, "来自「工位群」，TA 也在这个群"]);
  assert.equal(agendaRelation(todos[0], { label: "阿杰", groups: [] })[1], "你当面说的时候提到了 阿杰（随身听录到的）");
  assert.deepEqual(agendaRelation(todos[1], { label: "阿杰", groups: [] }), [0, "来自「工位群」，TA 不在这个群"]);
});

test("🗓 线下约的：话里没人名，靠声纹认出 TA 当时在场；过了点的标出来", () => {
  const met: AgendaTodo = { what: "中午一起吃饭", dueAt: at("12:00"), originNote: "会上原话（手机随身听，2026/12/07 08:30，叫到你）：中午一起吃饭啊 行啊\n当时在场（声纹认的）：阿杰、小林" };
  assert.deepEqual(agendaRelation(met, { label: "阿杰", groups: [] }), [4, "当时 TA 在场，你们当面约的（声纹认出来的）"]);
  assert.deepEqual(agendaRelation(met, { label: "老周", groups: [] })[0], 0, "不在场的不算");
  const lines = agendaLines([met], { label: "阿杰", groups: [] }, Date.parse("2026-12-07T12:20:00+08:00"));
  assert.equal(lines[0], "· 12:00（已过点） 中午一起吃饭｜跟阿杰：当时 TA 在场，你们当面约的（声纹认出来的）");
});

test("🗓 给回复推荐的几行：只看今天这一块、关系强的在前；一件都不沾就只说一句，不列出来诱导", () => {
  const lines = agendaLines(todos, { label: "小林", groups: ["工位群"] }, now);
  assert.equal(lines[0], "· 12:15 去工位开会｜跟小林：来自「工位群」，TA 也在这个群");
  assert.equal(lines.some((l) => l.includes("交表")), false, "早上八点那件已经过了一个多小时，不要");
  assert.equal(lines.length, 3);
  assert.deepEqual(agendaLines(todos, { label: "小王", groups: ["羽毛球群"] }, now), ["· 今天还有 3 件安排，都看不出跟小王有关（是别的圈子的事），别往小王身上套"]);
  assert.deepEqual(agendaLines([], { label: "小王", groups: [] }, now), []);
});
