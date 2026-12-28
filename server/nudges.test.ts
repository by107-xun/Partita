import "./testTz";
import assert from "node:assert/strict";
import { test } from "node:test";
import { NUDGE_GAP_MS, emptyNudgeState, pickNudge, stepPresence } from "./nudges";
import { applyExternalTimeZone, getAppTimeZone } from "./timezone";

const local = (h: number, m = 0) => { const d = new Date(2026, 9, 10, h, m, 0, 0); return d.getTime(); };
const MIN = 60_000;

test("🫧 不在电脑前（或不知道在不在）一律不冒；两条之间至少隔 10 分钟", () => {
  const st = emptyNudgeState();
  const todos = [{ id: 1, what: "交序言初稿", dueAt: local(15, 0) }];
  assert.equal(pickNudge(st, { now: local(14, 30), idleSec: null, breakMin: 60, todos }), null, "没有新鲜信号");
  assert.equal(pickNudge(st, { now: local(14, 30), idleSec: 600, breakMin: 60, todos }), null, "人走开了");
  st.sent.x = local(14, 25);
  assert.equal(pickNudge(st, { now: local(14, 30), idleSec: 5, breakMin: 60, todos }), null, "5 分钟前刚提醒过");
  assert.ok(pickNudge(st, { now: local(14, 25) + NUDGE_GAP_MS, idleSec: 5, breakMin: 60, todos }));
});

test("⏰ 待办一小时内到点：提醒一次、写清几点和还剩多久；更远的不提", () => {
  const st = emptyNudgeState();
  const todos = [{ id: 7, what: "交序言初稿", dueAt: local(15, 0) }, { id: 8, what: "开组会", dueAt: local(18, 0) }];
  const n = pickNudge(st, { now: local(14, 20), idleSec: 3, breakMin: 60, todos });
  assert.deepEqual(n, { key: "todo:7", text: "⏰ 15:00「交序言初稿」，还有 40 分钟" });
  st.sent["todo:7"] = local(14, 20);
  assert.equal(pickNudge(st, { now: local(14, 40), idleSec: 3, breakMin: 60, todos }), null, "同一件不提第二次；18:00 那件还远");
});

test("🍚 饭点提醒一次；这个饭点里离开过 20 分钟以上（多半吃过了）就不提", () => {
  const st = emptyNudgeState();
  assert.equal(pickNudge(st, { now: local(12, 10), idleSec: 3, breakMin: 60, todos: [] })?.key, "meal:2026-10-10:lunch");
  const ate = emptyNudgeState();
  stepPresence(ate, local(12, 0), 25 * 60);
  stepPresence(ate, local(12, 1), 2);
  assert.equal(pickNudge(ate, { now: local(12, 10), idleSec: 3, breakMin: 60, todos: [] }), null);
  assert.equal(pickNudge(st, { now: local(15, 0), idleSec: 3, breakMin: 60, todos: [] }), null, "不在饭点");
});

test("👀 连着在电脑前超过设定分钟才提醒；离开 5 分钟以上就重新计时", () => {
  const st = emptyNudgeState();
  stepPresence(st, local(9, 0), 1);
  assert.equal(pickNudge(st, { now: local(9, 50), idleSec: 1, breakMin: 60, todos: [] }), null);
  const n = pickNudge(st, { now: local(10, 5), idleSec: 1, breakMin: 60, todos: [] });
  assert.equal(n?.key, "break");
  assert.match(n!.text, /65 分钟/);
  stepPresence(st, local(10, 10), 6 * 60);
  stepPresence(st, local(10, 11), 1);
  assert.equal(pickNudge(st, { now: local(10, 40), idleSec: 1, breakMin: 60, todos: [] }), null, "歇过了，重新计时");
});

test("🌙 过了 00:30 还在电脑前：每晚一次", () => {
  const st = emptyNudgeState();
  assert.equal(pickNudge(st, { now: local(0, 40), idleSec: 1, breakMin: 60, todos: [] })?.key, "late:2026-10-10");
  assert.equal(pickNudge(st, { now: local(23, 50), idleSec: 1, breakMin: 600, todos: [] }), null);
});

test("🌍 回归（11-28 实机）：宿主机美东 00:35、生效时区北京 13:35 → 绝不弹「早点休息」；北京真 00:35 才弹", () => {
  const prevTz = getAppTimeZone();
  const prevEnv = process.env.TZ;
  try {
    applyExternalTimeZone("Asia/Shanghai", "测试");
    process.env.TZ = "America/New_York";
    const afternoonBj = Date.parse("2026-11-28T05:35:00.000Z");
    const n = pickNudge(emptyNudgeState(), { now: afternoonBj, idleSec: 1, breakMin: 600, todos: [] });
    assert.ok(!n || !n.key.startsWith("late:"), `不该弹睡觉提醒：${JSON.stringify(n)}`);
    const midnightBj = Date.parse("2026-11-27T16:35:00.000Z");
    const late = pickNudge(emptyNudgeState(), { now: midnightBj, idleSec: 1, breakMin: 600, todos: [] });
    assert.equal(late?.key, "late:2026-11-28");
    assert.match(late!.text, /00:35/);
  } finally {
    applyExternalTimeZone(prevTz, "测试还原");
    if (prevEnv === undefined) delete process.env.TZ; else process.env.TZ = prevEnv;
  }
});

test("👀 连续计时落盘：大脑重启隔不到 5 分钟就接着算，隔久了从头来", async () => {
  const { restoreActiveSince } = await import("./nudges");
  const now = local(10, 0);
  assert.equal(restoreActiveSince({ activeSince: local(9, 0), lastSeenAt: now - 60_000 }, now), local(9, 0), "重启只隔了 1 分钟");
  assert.equal(restoreActiveSince({ activeSince: local(9, 0), lastSeenAt: now - 10 * 60_000 }, now), null, "隔了 10 分钟，多半走开过");
  assert.equal(restoreActiveSince({}, now), null);
});
