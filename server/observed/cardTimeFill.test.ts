import assert from "node:assert/strict";
import { test } from "node:test";
import { GUESSED_NEXT_DAY } from "../judge/todoJudge";
import type { TodoRow } from "../todos";
import { type FillSource, fillNeed, fillTodoTimesFromCards, timeCandidates } from "./cardTimeFill";

const at = (s: string) => Date.parse(`2026-12-${s}:00+08:00`);
const nine = (iso: string) => new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(11, 16) === "09:00";
const todo = (o: Partial<TodoRow>): TodoRow => ({ id: 7, what: "去机房拿硬盘", dueAt: "", createdAt: "", origin: "extracted", originNote: "", confidence: null, discharge: "on_say_done", state: "open", askedAt: "", leadMin: 25, remindedAt: "", closedAt: "", closedWhy: "", ...o } as TodoRow);
const src = (key: string, title: string, quote: string, when: string): FillSource => ({ key, title, quote, where: "微信群「机房」", atMs: at(when) });

test("🕒→✅ 只补没时间 / 只说了日子 / 按第二天猜的；他说定的不碰；残留型不碰", () => {
  assert.deepEqual(fillNeed(todo({}), nine), { kind: "none" });
  assert.deepEqual(fillNeed(todo({ dueAt: "2026-12-02T01:00:00.000Z" }), nine), { kind: "dayOnly", day: "2026-12-02" });
  assert.deepEqual(fillNeed(todo({ dueAt: "2026-12-02T06:40:00.000Z", originNote: `微信原话（x）：两点四十去${GUESSED_NEXT_DAY}` }), nine), { kind: "guessed" });
  assert.equal(fillNeed(todo({ dueAt: "2026-12-02T06:40:00.000Z" }), nine), null, "说定的钟点不碰");
  assert.equal(fillNeed(todo({ origin: "residue" }), nine), null);
});

test("🕒→✅ 能借的：别的来源里日子钟点都有的；只说了钟点的，只在待办自己说了同一天时才借；自己那条不算", () => {
  const sources = [
    src("todo:7", "去机房拿硬盘", "", "01T18:00"),
    src("ask:a", "明天下午三点去机房", "明天下午三点去机房拿硬盘", "01T18:10"),
    src("ask:b", "两点四十到", "两点四十到机房", "01T19:00"),
    src("ask:c", "去机房", "到时候去机房", "01T19:30"),
  ];
  const own = new Set(["todo:7"]);
  const now = at("01T20:00");
  assert.deepEqual(timeCandidates({ kind: "none" }, sources, own, now).map((c) => c.src.key), ["ask:a"], "没时间的：只借说定日子钟点的");
  assert.deepEqual(timeCandidates({ kind: "dayOnly", day: "2026-12-02" }, sources, own, now).map((c) => c.src.key), ["ask:a", "ask:b"], "自己说了明天：明天的钟点也能借");
  assert.deepEqual(timeCandidates({ kind: "dayOnly", day: "2026-12-03" }, sources, own, now).map((c) => c.src.key), ["ask:a"], "不是同一天的光钟点不借");
});

test("🕒→✅ 借之前问是不是同一件事；判成同一件才借、几条对不上就不借", async () => {
  const card = { title: "去机房", sources: [src("todo:7", "去机房拿硬盘", "", "01T18:00"), src("ask:a", "明天下午三点去机房拿硬盘", "明天下午三点去机房拿硬盘", "01T18:10"), src("ask:z", "明天上午十点交机房登记表", "明天上午十点交机房登记表", "01T18:20")] };
  const applied: [number, string, string][] = [];
  const base = { cards: [card], askKeysOf: () => [], asSame: (t: TodoRow) => ({ what: t.what }), isDefaultHour: nine, now: at("01T20:00"),
    apply: (id: number, dueAt: string, note: string) => { applied.push([id, dueAt, note]); return true; } };
  const n = await fillTodoTimesFromCards({ ...base, todos: [todo({})], find: async (_f, pool) => (pool[0].what.includes("拿硬盘") ? 0 : -1) });
  assert.equal(n, 1);
  assert.equal(new Date(Date.parse(applied[0][1]) + 8 * 3600_000).toISOString().slice(5, 16), "12-02T15:00");
  assert.match(applied[0][2], /时间借的事件卡「去机房」里这条：.*明天下午三点去机房拿硬盘/);
  applied.length = 0;
  assert.equal(await fillTodoTimesFromCards({ ...base, todos: [todo({})], find: async () => 0 }), 0);
  assert.equal(applied.length, 0);
  assert.equal(await fillTodoTimesFromCards({ ...base, todos: [todo({})], find: async () => -1 }), 0);
  assert.equal(await fillTodoTimesFromCards({ ...base, todos: [todo({ id: 8 })], find: async () => 0 }), 0);
  assert.equal(await fillTodoTimesFromCards({ ...base, todos: [todo({})], find: async () => null }), 0);
  const seen: { dueAt?: string; dayOnly?: boolean }[] = [];
  const asSame = (t: TodoRow) => ({ what: t.what, ...(t.dueAt ? { dueAt: t.dueAt } : {}) });
  await fillTodoTimesFromCards({ ...base, asSame, todos: [todo({ dueAt: "2026-12-02T01:00:00.000Z" })], find: async (f) => { seen.push(f); return -1; } });
  assert.equal(seen[0].dayOnly, true);
  seen.length = 0;
  await fillTodoTimesFromCards({ ...base, asSame, todos: [todo({ dueAt: "2026-12-02T06:40:00.000Z", originNote: `x${GUESSED_NEXT_DAY}` })], find: async (f) => { seen.push(f); return -1; } });
  assert.equal(seen[0].dueAt, undefined, "猜的钟点不给判重的看");
});
