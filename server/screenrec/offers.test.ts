import assert from "node:assert/strict";
import { test } from "node:test";
import { fallbackTitle, selfTitle } from "./offers";

const NAMES = ["志远", "陈志远"];

test("★★ 截原话当标题：事情在名字前面时，从前面最近的「然后 / 关于」起截", () => {
  const q = { atMs: 0, why: "named" as const, unsure: false, text: "…先说一下然后表格汇总是晓楠和志远一起弄周五给我" };
  assert.equal(fallbackTitle(q, NAMES), "表格汇总是晓楠和志远一起弄周五给我");
});

test("对所有人说的：截日期 / 截止 / 禁止前后一段，不截开头的客套话", () => {
  const q = { atMs: 0, why: "everyone" as const, unsure: false, text: "今天辛苦大家了然后说一下大家二十号之前要把附件填好" };
  assert.match(fallbackTitle(q, NAMES), /二十号之前要把附件填好/);
  assert.ok(!fallbackTitle(q, NAMES).startsWith("今天辛苦"));
});

test("太长的截到 30 个字加省略号", () => {
  const q = { atMs: 0, why: "named" as const, unsure: false, text: `关于${"很长".repeat(20)}志远你去做` };
  assert.ok(fallbackTitle(q, NAMES).length <= 31);
});

test("他自己答应的那条：标题就是他那句话，去掉开头的应声", () => {
  const q = { atMs: 0, why: "self" as const, unsure: false, text: "表格这块谁有空接一下【你】好的这个我来吧周五前发群里" };
  assert.equal(selfTitle(q), "这个我来吧周五前发群里（你说的）");
});
