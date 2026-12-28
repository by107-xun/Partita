import assert from "node:assert/strict";
import { test } from "node:test";
import { WechatWatch, type WatchTimings } from "./watch";

const T: WatchTimings = { dingQuietSec: 20, dingMaxSec: 45, walMinMin: 10, walMaxMin: 60, hourlyMax: 20 };
const S = 1000;

function rig(opts: { relevant?: number; wal?: () => number | null; cap?: number } = {}) {
  let clock = 0;
  let busy = false;
  const reads: { at: number; reason: string }[] = [];
  let finish: (() => void) | null = null;
  const w = new WechatWatch({
    timings: () => T,
    enabled: () => true,
    read: async (reason) => { reads.push({ at: clock, reason }); busy = true; await new Promise<void>((r) => { finish = r; }); busy = false; return opts.relevant ?? 1; },
    busy: () => busy,
    decryptsLastHour: () => opts.cap ?? 0,
    walMtime: opts.wal ?? (() => null),
    log: () => {},
    now: () => clock,
  });
  const at = (sec: number) => { clock = sec * S; w.tick(clock); };
  const done = async () => { finish?.(); finish = null; await new Promise((r) => setImmediate(r)); };
  return { w, at, reads, done, ding: (sec: number, dur = 500) => { clock = sec * S; w.onSound(dur, clock); } };
}

test("🔔 连发几声：静够 20 秒才读，静的那 20 秒从【最后一声】算", () => {
  const r = rig();
  for (const s of [0, 3, 6, 9]) r.ding(s);
  r.at(28);
  assert.equal(r.reads.length, 0, "最后一声在第 9 秒，28 秒还没静够 20 秒");
  r.at(29);
  assert.equal(r.reads.length, 1);
  assert.match(r.reads[0].reason, /静了 20 秒/);
});

test("🔔 一直在叮：从【第一声】起满 45 秒必须读，不会被后面的叮一直往后拖", () => {
  const r = rig();
  for (let s = 0; s <= 50; s += 5) { r.ding(s); r.at(s); if (r.reads.length) break; }
  assert.equal(r.reads.length, 1);
  assert.equal(r.reads[0].at, 45 * S);
  assert.match(r.reads[0].reason, /满 45 秒/);
});

test("🔔 读的时候又叮了：记成下一轮（第一声的时刻照记），读完接着排；同时只读一份", async () => {
  const r = rig();
  r.ding(0); r.at(20);
  assert.equal(r.reads.length, 1);
  r.ding(30); r.ding(40);
  r.at(70);
  assert.equal(r.reads.length, 1, "上一份还在读，不开第二份");
  await r.done();
  r.at(71);
  assert.equal(r.reads.length, 2, "读完了：这一轮第一声在 30 秒，早就满 45 秒了，马上读");
});

test("📞 响了 3 秒以上＝来电，不触发读消息", () => {
  const r = rig();
  r.ding(0, 8000);
  r.at(60);
  assert.equal(r.reads.length, 0);
});

test("🗂 兜底：消息库在变但没听到叮 → 最短隔 10 分钟读；读不到相关的就翻倍，最长 60 分钟；读到了回到 10 分钟", async () => {
  let m = 1;
  const r = rig({ relevant: 0, wal: () => m });
  r.at(0);
  m = 2; r.at(1);
  assert.equal(r.reads.length, 1, "没有冷却 → 读");
  await r.done();
  assert.equal(r.w.walBackoffMin, 20, "没读到相关的 → 10 翻倍到 20");
  m = 3; r.at(5 * 60);
  assert.equal(r.reads.length, 1, "还没到 20 分钟");
  r.at(21 * 60);
  assert.equal(r.reads.length, 2);
  await r.done();
  assert.equal(r.w.walBackoffMin, 40);
  m = 4; r.at(62 * 60); await r.done();
  m = 5; r.at(130 * 60); await r.done();
  assert.equal(r.w.walBackoffMin, 60, "封顶 60 分钟");
});

test("🔔 叮触发的读之后，兜底那路先歇 10 分钟（刚读过）", async () => {
  let m = 1;
  const r = rig({ wal: () => m });
  r.at(0);
  r.ding(1); r.at(21); await r.done();
  m = 2; r.at(5 * 60);
  assert.equal(r.reads.length, 1, "叮刚读过，消息库再变也先不读");
  r.at(11 * 60 + 30);
  assert.equal(r.reads.length, 2);
});

test("每小时解库到上限就先等", () => {
  const r = rig({ cap: 20 });
  r.ding(0); r.at(60);
  assert.equal(r.reads.length, 0);
});

test("挂着新回复卡时，无提示音的新消息可以提前读；每小时上限仍有效", async () => {
  let mtime = 1;
  for (const cap of [0, T.hourlyMax]) {
    const r = rig({ wal: () => mtime, cap });
    r.at(0);
    r.w.walNextAt = 600_000;
    mtime++;
    r.w.tick(19_000, true);
    assert.equal(r.reads.length, 0);
    r.w.tick(21_000, true);
    assert.equal(r.reads.length, cap ? 0 : 1);
    await r.done();
  }
});
