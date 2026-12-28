import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTIVITY_KEYS, activityDomain } from "../shared/activity";
import { activityWeight, OWNER_ACTIVITY_UNKNOWN } from "./attention/ownerWeight";
import { REPLY_WINDOW_MS, classifyReply, listReactions, noteOwnerSpoke, noteProactiveSaid, resetReactionsForTest } from "./proactiveReactions";

test("📝 它主动开口后：10 分钟内回了 = 回了；回的话像叫它别吵 = 嫌烦；没等到回又开口 / 过了 10 分钟 = 没回", () => {
  resetReactionsForTest();
  const T = 1_000_000;
  noteProactiveSaid("在忙什么呀", { activity: "写代码", focus: 0.8 }, T);
  noteOwnerSpoke("在改个 bug", T + 60_000);
  noteProactiveSaid("要不要歇会儿", { activity: "写代码", focus: 0.8 }, T + 30 * 60_000);
  noteOwnerSpoke("别吵，待会再说", T + 31 * 60_000);
  noteProactiveSaid("今天天气不错", { activity: "看视频", focus: 0.45 }, T + 60 * 60_000);
  noteProactiveSaid("还在看呀", { activity: "看视频", focus: 0.45 }, T + 65 * 60_000);
  noteProactiveSaid("最后一句", { activity: "上网", focus: 0.4 }, T + 90 * 60_000);
  const rows = listReactions(10, T + 90 * 60_000 + REPLY_WINDOW_MS + 1).reverse();
  assert.deepEqual(rows.map((r) => r.outcome), ["replied", "annoyed", "ignored", "ignored", "ignored"]);
  assert.equal(rows[0].reply, "在改个 bug");
  assert.equal(rows[1].activity, "写代码");
});

test("嫌烦的认法保守：正常回话不算嫌烦", () => {
  assert.equal(classifyReply("哈哈还行"), "replied");
  assert.equal(classifyReply("在写论文呢，你呢"), "replied");
  assert.equal(classifyReply("别吵"), "annoyed");
  assert.equal(classifyReply("现在没空，回头再说"), "annoyed");
});

test("🗂 每个小类都必须挂在一个大类下面（以后加小类忘了挂，这条会红）", () => {
  for (const k of ACTIVITY_KEYS) assert.ok(activityDomain(k), `「${k}」没挂大类`);
  for (const k of ["开会", "通话", "刚开完会"]) assert.ok(activityDomain(k), k);
  assert.equal(activityDomain("在走路"), "", "不认识的小类不声称");
  assert.equal(activityWeight("在走路"), OWNER_ACTIVITY_UNKNOWN);
  assert.equal(activityWeight("写代码"), 0.8, "小类表里有的照旧按小类");
});
