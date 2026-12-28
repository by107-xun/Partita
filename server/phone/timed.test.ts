import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { _setBriefSentFile, briefSent } from "../tickets/brief";
import { _setCalendarAgendaFile, updateCalendarAgenda } from "./calendarAgenda";
import { open, seal } from "./envelope";
import { _resetDeskShownForTest, DESK_AWAY_SEC, PC_GRACE_MS, TIMED_LATE_MS, briefForDesk, briefPlans, calendarForDesk, calendarPlans, onTimedSent, timedPlans, todoIdOfTimed, whenWord } from "./timed";

const at = (s: string) => Date.parse(`2026-11-13T${s}:00+08:00`);
const now = at("09:00");
const todo = (over: Record<string, unknown> = {}) => ({
  id: 7, what: "组会汇报", dueAt: new Date(at("15:00")).toISOString(), state: "open", discharge: "at_time", leadMin: 30, remindedAt: "", ...over,
}) as Parameters<typeof timedPlans>[0][number];

test("⏰ 到点提醒交给服务器：时刻跟电脑那头同一个公式（到点 − 提前量），过期 = 到点；编号带到点时刻", () => {
  const [p] = timedPlans([todo()], now);
  assert.equal(p.fireAt, at("14:30"));
  assert.equal(p.until, at("15:00"));
  assert.equal(p.text, "组会汇报（15:00）");
  assert.equal(todoIdOfTimed(p.id), 7);
  assert.notEqual(timedPlans([todo({ dueAt: new Date(at("16:00")).toISOString() })], now)[0].id, p.id, "时间改了 = 新的一条");
});

test("⏰ 不交的：没准点的、提醒过了的、关了的、已经过了的、太远的；提醒时刻已过还没到点的马上交", () => {
  assert.deepEqual(timedPlans([
    todo({ discharge: "on_say_done" }), todo({ remindedAt: "2026-11-13T06:00:00Z" }), todo({ state: "done" }),
    todo({ dueAt: new Date(at("08:00")).toISOString() }), todo({ dueAt: new Date(now + 8 * 86_400_000).toISOString() }), todo({ dueAt: "" }),
  ], now), []);
  const late = timedPlans([todo({ dueAt: new Date(at("09:10")).toISOString() })], now)[0];
  assert.equal(late.fireAt, now, "提前量已经过了：马上转");
  const zero = timedPlans([todo({ leadMin: 0 })], now)[0];
  assert.equal(zero.fireAt, at("15:00"));
  assert.equal(zero.until, at("15:00") + TIMED_LATE_MS, "到点才说的，到点后还留一会儿");
});

test("⏰ 说时间：今天只说几点，明天 / 后天 / 更远带日子", () => {
  assert.equal(whenWord(at("15:00"), now), "15:00");
  assert.equal(whenWord(at("15:00") + 86_400_000, now), "明天 15:00");
  assert.equal(whenWord(at("15:00") + 2 * 86_400_000, now), "后天 15:00");
  assert.equal(whenWord(Date.parse("2026-11-20T08:05:00+08:00"), now), "11月20日 08:05");
});

test("⏰ 封好的信：只有这台手机解得开、方向对得上；不带 sid / seq（封的时候不知道是哪趟连接）", () => {
  const key = crypto.randomBytes(32);
  const blob = seal(key, "p1", "d", { type: "timed_notice", id: "todo:7:1", title: "待办提醒", text: "组会汇报（15:00）" });
  const o = open(key, "p1", "d", blob);
  assert.deepEqual(o?.head, { type: "timed_notice", id: "todo:7:1", title: "待办提醒", text: "组会汇报（15:00）" });
  assert.equal(open(key, "p2", "d", blob), null, "换台手机解不开");
  assert.equal(open(key, "p1", "u", blob), null, "方向不对解不开");
  assert.equal(open(crypto.randomBytes(32), "p1", "d", blob), null, "钥匙不对解不开");
});

test("☂ 小结说哪段时间的雨：早上 = 今天到 22 点，晚上 = 明天 6~22 点，中午不说", async () => {
  const { briefRainWindow } = await import("./timed");
  const morning = Date.parse("2026-11-13T08:00:00+08:00"), evening = Date.parse("2026-11-13T21:00:00+08:00");
  assert.deepEqual(briefRainWindow({ kind: "morning", at: morning }), [morning, Date.parse("2026-11-13T22:00:00+08:00")]);
  assert.deepEqual(briefRainWindow({ kind: "evening", at: evening }), [Date.parse("2026-11-14T06:00:00+08:00"), Date.parse("2026-11-14T22:00:00+08:00")]);
  assert.equal(briefRainWindow({ kind: "noon", at: Date.parse("2026-11-13T12:00:00+08:00") }), null);
});

test("⏰ 手机通道开着时，桌面兜底不往空桌面上飘，也不撤掉中转里等着手机重连收的小结和日程", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-desk-fallback-"));
  _setBriefSentFile(path.join(dir, "brief-sent.json"));
  _setCalendarAgendaFile(path.join(dir, "calendar.json"));
  _resetDeskShownForTest();
  t.after(() => {
    _setBriefSentFile(null);
    _setCalendarAgendaFile(null);
    _resetDeskShownForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const slotAt = Date.parse("2026-11-13T21:00:00+08:00");
  const tomorrow = Date.parse("2026-11-14T09:00:00+08:00");
  updateCalendarAgenda("p1", [{ id: "e1", title: "社团例会", start: tomorrow, end: tomorrow + 3_600_000, allDay: false }], slotAt - 60_000);
  const afterGrace = slotAt + PC_GRACE_MS + 10_000;

  assert.equal(briefForDesk(afterGrace, DESK_AWAY_SEC, true), null);
  assert.equal(briefSent("brief:20261113:evening"), false);
  assert.ok(briefPlans(afterGrace, []).some((p) => p.id === "brief:20261113:evening"));

  const desk = briefForDesk(afterGrace, 10, true);
  assert.ok(desk && desk.includes("晚上小结"));
  assert.equal(briefForDesk(afterGrace + 30_000, 10, true), null, "同一条桌面不重复飘");
  assert.equal(briefSent("brief:20261113:evening"), false, "没收到手机转发回执前不撤中转");
  assert.ok(briefPlans(afterGrace + 60_000, []).some((p) => p.id === "brief:20261113:evening"));

  onTimedSent(["brief:20261113:evening"], afterGrace + 120_000);
  assert.equal(briefSent("brief:20261113:evening"), true);
  assert.equal(briefPlans(afterGrace + 130_000, []).some((p) => p.id === "brief:20261113:evening"), false);

  const calFire = tomorrow - 15 * 60_000 + PC_GRACE_MS + 1_000;
  assert.equal(calendarForDesk(calFire, DESK_AWAY_SEC, true), null);
  const calDesk = calendarForDesk(calFire, 5, true);
  assert.ok(calDesk && calDesk.includes("社团例会"));
  assert.equal(calendarForDesk(calFire + 30_000, 5, true), null);
  assert.equal(calendarPlans(calFire).length, 1, "手机重连前不撤中转上的日程提醒");

  _resetDeskShownForTest();
  const noon = Date.parse("2026-11-14T12:00:05+08:00");
  updateCalendarAgenda("p1", [{ id: "e2", title: "下午讨论", start: Date.parse("2026-11-14T15:00:00+08:00"), end: Date.parse("2026-11-14T16:00:00+08:00"), allDay: false }], noon - 60_000);
  assert.ok(briefForDesk(noon, 5, false));
  assert.equal(briefSent("brief:20261114:noon"), true);
});
