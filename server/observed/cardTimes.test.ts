import assert from "node:assert/strict";
import { test } from "node:test";
import { cardTimeNotes, sourceTime, sourceTimeView } from "./cardTimes";

const at = (hm: string) => Date.parse(`2026-12-01T${hm}:00+08:00`);

test("🕒 卡上每条来源的时间：按它自己说的时候算，标明说得多明确", () => {
  assert.deepEqual(sourceTimeView({ title: "明天下午三点开组会", quote: "明天下午三点到305开组会", atMs: at("10:00") }).time,
    { text: "12月2日 15:00", how: "日子钟点都有", words: "明天下午三点" });
  assert.equal(sourceTime({ title: "x", quote: "明天上午去实验室", atMs: at("10:00") })?.how, "period");
  assert.equal(sourceTime({ title: "x", quote: "明天我把书还回去", atMs: at("10:00") })?.text, "12月2日", "只说了日子：只显示日子，不显示默认钟点");
  const g = sourceTime({ title: "x", quote: "两点四十去机房拿硬盘", atMs: at("19:02") });
  assert.equal(g?.how, "guess");
  assert.equal(g?.text, "12月2日 14:40");
  assert.equal(sourceTime({ title: "x", quote: "大家尽快填一下", atMs: at("19:02") }), null, "没说时间就没有");
});

test("🕒 标题里的时间只在原话里核得上才用；跟原话不一样时两样都给看", () => {
  assert.equal(sourceTime({ title: "明天去机房", quote: "到时候去机房看看", atMs: at("20:30") }), null, "原话没有「明天」，标题的不收");
  const t = sourceTime({ title: "明天上午去机房", quote: "机房那边明天下午有人", atMs: at("18:30") });
  assert.equal(t?.text, "12月2日 下午");
  assert.equal(t?.titleSays, "明天上午", "原话说下午、标题写上午 → 都摆出来，不替他挑");
});

test("🕒 同一天对不上的软提醒：时段 vs 钟点不重叠、两个钟点差半小时以上；只说了日子的不比", () => {
  const notes = cardTimeNotes([
    { title: "明天上午去机房", quote: "明天上午去机房", atMs: at("18:57") },
    { title: "两点四十去机房", quote: "两点四十去机房拿硬盘", atMs: at("19:02") },
    { title: "明天还书", quote: "明天我把书还回去", atMs: at("20:31") },
  ]).timeNotes ?? [];
  assert.equal(notes.length, 1);
  assert.match(notes[0], /12月2日 上午.*vs 12月2日 14:40.*时段和钟点对不上，看看是不是同一件小事/);
  assert.equal(cardTimeNotes([{ title: "a", quote: "明天下午三点", atMs: at("10:00") }, { title: "b", quote: "明天下午三点十分", atMs: at("10:00") }]).timeNotes, undefined, "差不到半小时不提");
});
