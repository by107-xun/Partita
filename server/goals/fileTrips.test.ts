import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { type Trip, _resetTripsForTest, editedDaysByKey, lastTrip, markTripResidue, residueStats, tripEnd, tripFile, tripTick, unsavedClause, weakMinFor, weakMinStretchMs } from "./fileTrips";
import { sustainedGoals } from "./ownerGoals";
import { DOC_MIN_STRETCH_MS, residueFromLeft } from "./pcResidue";

const T = Date.parse("2026-10-28T15:00:00+08:00");
const M = 60_000, H = 3600_000, D = 86_400_000;
const K = "看文档/办公：实验数据.xlsx";

test("🔁 隔了一阵回来、打字够两个半分钟 → 当场认出「接着改了」（只报一次）；只翻看不算", () => {
  _resetTripsForTest({ [K]: [{ start: T - 5 * H, end: T - 4 * H, typedTicks: 6, saved: true, residue: false, ext: "xlsx" }] });
  assert.equal(tripTick(K, 3, T), false, "按了 3 下：在翻看");
  assert.equal(tripTick(K, 40, T + 30_000), false, "一个打字的半分钟还不够");
  assert.equal(tripTick(K, 25, T + 60_000), true, "第二个 → 认出");
  assert.equal(tripTick(K, 50, T + 90_000), false, "同一趟不再报");
  assert.ok(editedDaysByKey()[K].includes("2026-10-28"), "正在改的这一趟当天就算改过");
});

test("🔁 第一次碰的文件不算「回来」；隔不到半小时算同一趟，接着攒", () => {
  _resetTripsForTest();
  assert.equal(tripTick("看文档/办公：新表.xlsx", 50, T), false);
  assert.equal(tripTick("看文档/办公：新表.xlsx", 50, T + 30_000), false, "从没碰过：不是回来");
  _resetTripsForTest({ [K]: [{ start: T - 40 * M, end: T - 10 * M, typedTicks: 1, saved: false, residue: true, ext: "xlsx" }] });
  assert.equal(tripTick(K, 50, T), false, "十分钟前刚离开：接回上一趟，不报");
  assert.equal(lastTrip(K), undefined, "上一趟先从账上拿下来，离开时再放回去");
});

test("🔁 存没存看盘上的修改时间；改了没存回来时说一句「改的没存进文件」（盘上的事实）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trips-"));
  const f = path.join(dir, "实验数据.xlsx");
  fs.writeFileSync(f, "a");
  fs.utimesSync(f, new Date(T - H), new Date(T - H));
  try {
    _resetTripsForTest();
    tripTick(K, 40, T); tripTick(K, 40, T + 30_000);
    await tripFile(K, f, T);
    const t1 = await tripEnd(K, T + 60_000);
    assert.equal(t1?.saved, false, "打了字、文件没变 = 没存");
    assert.equal(t1?.end, T + 30_000, "一趟的结尾 = 最后一下还在做的时刻，不是发现他走了的时刻");
    tripTick(K, 0, T + 2 * H);
    assert.match(await tripFile(K, f, T + 2 * H), /^上次（今天 15:00）改的没存进文件$/);
    fs.writeFileSync(f, "b");
    fs.utimesSync(f, new Date(T + 3 * H), new Date(T + 3 * H));
    const t2 = await tripEnd(K, T + 3 * H);
    assert.equal(t2?.saved, true, "这一趟存了");
    assert.equal(await tripFile(K, f, T + 4 * H), "", "存过了：不说");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("🔁 改了没存、窗口还开着就走了 = 停在半路；窗口关了 = 多半不要了，不记", () => {
  const left = { key: K, activity: "看文档/办公", detail: "实验数据.xlsx", stretchMs: 25 * M, leftAt: T };
  assert.deepEqual(residueFromLeft(left, { stillOpen: true, unsaved: true }), { what: "实验数据.xlsx 改了还没保存", confidence: 0.8 });
  assert.equal(residueFromLeft(left, { stillOpen: false, unsaved: true }), null);
});

test("🔁 对答案：记了又回来改 = 判对；记了七天没再改 = 多余 → 多余多的那类弱证据要做更久，一回都没用上就不再凭它记", () => {
  const tr = (start: number, o: Partial<Trip> = {}): Trip => ({ start, end: start + 40 * M, typedTicks: 4, saved: true, residue: false, ext: "xlsx", ...o });
  const trips = {
    a: [tr(T - 20 * D, { residue: true }), tr(T - 19 * D)],
    b: [tr(T - 15 * D, { residue: true })],
    c: [tr(T - 12 * D, { residue: true })],
    d: [tr(T - 10 * D, { residue: true })],
    e: [tr(T - 9 * D), tr(T - 8 * D)],
    f: [tr(T - 2 * D, { residue: true })],
    g: [tr(T - 9 * D, { residue: true, ext: "docx" })],
  };
  assert.deepEqual(residueStats(trips, "xlsx", T), { hit: 1, extra: 3, miss: 1 });
  assert.equal(weakMinStretchMs({ hit: 1, extra: 3 }, DOC_MIN_STRETCH_MS), 60 * M);
  assert.equal(weakMinStretchMs({ hit: 0, extra: 5 }, DOC_MIN_STRETCH_MS), Infinity);
  assert.equal(weakMinStretchMs({ hit: 3, extra: 3 }, DOC_MIN_STRETCH_MS), DOC_MIN_STRETCH_MS, "判对的不比多余的少：不动");
  _resetTripsForTest(trips);
  assert.equal(weakMinFor("另一个.xlsx", DOC_MIN_STRETCH_MS, T), 60 * M);
  assert.equal(weakMinFor("某项目", DOC_MIN_STRETCH_MS, T), DOC_MIN_STRETCH_MS, "没有扩展名：不调");
  const left = { key: "x", activity: "看文档/办公", detail: "另一个.xlsx", stretchMs: 45 * M, leftAt: T };
  assert.equal(residueFromLeft(left, { stillOpen: true, weakMinMs: 60 * M }), null, "做了 45 分钟、这类要 60");
  assert.ok(residueFromLeft(left, { stillOpen: true }), "不调时 45 分钟照记");
});

test("🔁 刚收尾的那一趟记成了残留待办", async () => {
  _resetTripsForTest();
  tripTick(K, 0, T);
  await tripEnd(K, T + M);
  markTripResidue(K, T + M);
  assert.equal(lastTrip(K)?.residue, true);
});

test("🔁 目标表：分几天改的同一个文件，每天只有十来分钟也算在推进；光开着不改的不算", () => {
  const t = { [K]: { "2026-10-26": 8, "2026-10-28": 10 }, "看文档/办公：只看看.pdf": { "2026-10-26": 8, "2026-10-28": 10 } };
  assert.equal(sustainedGoals(t, T).length, 0, "不知道改没改：每天不满 15 分钟不算");
  const g = sustainedGoals(t, T, { [K]: ["2026-10-26", "2026-10-28"] });
  assert.deepEqual(g.map((x) => x.statement), ["在推进「实验数据.xlsx」"]);
  assert.match(g[0].evidence, /其中 2 天动手改过/);
});

test("🔁 外壳太老不报按键（null）：不算打字，也不报错", () => {
  _resetTripsForTest({ [K]: [{ start: T - 5 * H, end: T - 4 * H, typedTicks: 6, saved: true, residue: false, ext: "xlsx" }] });
  assert.equal(tripTick(K, null, T), false);
  assert.equal(tripTick(K, null, T + 30_000), false);
  assert.equal(unsavedClause(undefined, 1, T), "");
});
