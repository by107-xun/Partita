import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { _setCalendarAgendaFile, calendarEntries, calendarReminderId, calendarReminded, markCalendarReminded, removeCalendarAgenda, updateCalendarAgenda } from "./calendarAgenda";
import { calendarPlans } from "./timed";
import { composeBrief } from "../tickets/brief";

test("手机日历改期和取消同步撤下旧提醒，重启后不重复提醒", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-agenda-"));
  const file = path.join(dir, "calendar.json");
  _setCalendarAgendaFile(file);
  t.after(() => { _setCalendarAgendaFile(null); fs.rmSync(dir, { recursive: true, force: true }); });
  const now = new Date("2026-11-20T08:00:00+08:00").getTime();
  const event = { id: `7:${now + 3_600_000}`, title: "日历里的预约", start: now + 3_600_000, end: now + 7_200_000, allDay: false };
  updateCalendarAgenda("test", [event], now);
  const old = calendarPlans(now);
  assert.equal(old.length, 1);
  assert.equal(old[0].fireAt, event.start - 15 * 60_000);
  markCalendarReminded(old[0].id, now);
  _setCalendarAgendaFile(file);
  assert.deepEqual(calendarPlans(now), []);
  const moved = { ...event, id: `7:${event.start + 3_600_000}`, start: event.start + 3_600_000 };
  updateCalendarAgenda("test", [moved], now + 1);
  const next = calendarPlans(now);
  assert.equal(next.length, 1);
  assert.notEqual(next[0].id, old[0].id);
  assert.equal(calendarReminded(old[0].id, now), true);
  updateCalendarAgenda("test", [], now + 2);
  assert.deepEqual(calendarPlans(now), []);
  assert.deepEqual(calendarEntries(now), []);
  updateCalendarAgenda("test", [event], now + 3);
  removeCalendarAgenda("test");
  assert.deepEqual(calendarEntries(now), []);
});

test("全天活动出现在小结里，日历过去的安排不算办完或逾期待办", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-agenda-"));
  _setCalendarAgendaFile(path.join(dir, "calendar.json"));
  t.after(() => { _setCalendarAgendaFile(null); fs.rmSync(dir, { recursive: true, force: true }); });
  const now = new Date("2026-11-20T08:00:00+08:00").getTime();
  const day = { id: "1:1795132800000", title: "示例全天活动", start: Date.UTC(2026, 10, 20), end: Date.UTC(2026, 10, 21), allDay: true };
  const event = { id: `2:${now + 3_600_000}`, title: "示例预约", start: now + 3_600_000, end: now + 7_200_000, allDay: false };
  updateCalendarAgenda("test", [day, event], now);
  assert.equal(calendarPlans(now).length, 1);
  const brief = composeBrief("morning", now, [], new Set(), null, [day, event]);
  assert.ok(brief?.lines[0].includes("全天 示例全天活动（手机日历）"));
  assert.ok(brief?.lines[0].includes("09:00 示例预约（手机日历）"));
  assert.equal(composeBrief("evening", now + 13 * 3_600_000, [], new Set(), null, [day, event]), null);
});

test("读满 50 条时保留更晚的旧实例，旧回包不覆盖新快照", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-agenda-"));
  _setCalendarAgendaFile(path.join(dir, "calendar.json"));
  t.after(() => { _setCalendarAgendaFile(null); fs.rmSync(dir, { recursive: true, force: true }); });
  const now = Date.UTC(2026, 10, 20);
  const old = { id: "99:1795305600000", title: "较晚的日程", start: now + 5 * 86_400_000, end: now + 5 * 86_400_000 + 3_600_000, allDay: false };
  updateCalendarAgenda("test", [old], now);
  const fresh = Array.from({ length: 50 }, (_, i) => ({ ...old, id: `${i}:${now + i * 60_000}`, start: now + i * 60_000, end: now + (i + 1) * 60_000 }));
  updateCalendarAgenda("test", fresh, now + 2);
  assert.equal(calendarEntries(now).length, 51);
  updateCalendarAgenda("test", [], now + 1);
  assert.equal(calendarEntries(now).length, 51);
  assert.notEqual(calendarReminderId({ ...old, phoneId: "a" }), calendarReminderId({ ...old, phoneId: "b" }));
});
