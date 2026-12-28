import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrainToPhone } from "../../shared/protocol";
import { calendarEdited, closeCalendarRequest, finishCalendarRequest, readPhoneCalendar } from "./calendar";
import { _setCalendarAgendaFile, calendarEntries } from "./calendarAgenda";

function fakePhone(calendarReadable = true) {
  const sent: BrainToPhone[] = [];
  const phone = { phone: { id: "test-phone" }, closed: false, calendarReadable, lastSeenAt: 1, send: (m: BrainToPhone) => { sent.push(m); } };
  return { phone, sent };
}

test("改期碰到上一轮读取时，丢弃旧快照并合并为一次回读", async () => {
  const {phone,sent} = fakePhone();
  const before = readPhoneCalendar([phone]);
  const query = sent[0];
  assert.ok(query.type === "calendar_query");
  calendarEdited(phone);
  calendarEdited(phone);
  finishCalendarRequest(phone,{type:"calendar_result",id:query.id,status:"ok",items:[]});
  await assert.rejects(before,/重新读取/);
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.equal(sent.length,2);
  assert.ok(sent[1].type === "calendar_query" && sent[1].id !== query.id);
  closeCalendarRequest(phone);
});

test("手机日历只接受本次请求对应的手机回包，保留全天和重复活动实例", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-calendar-"));
  _setCalendarAgendaFile(path.join(dir, "calendar.json"));
  t.after(() => { _setCalendarAgendaFile(null); fs.rmSync(dir, { recursive: true, force: true }); });
  const { phone, sent } = fakePhone();
  const result = readPhoneCalendar([phone]);
  const query = sent[0];
  assert.ok(query?.type === "calendar_query");
  const now = Date.UTC(2026, 10, 18);
  const first = { id: `7:${now}`, title: "全天活动", start: now, end: now + 86_400_000, allDay: true };
  const second = { id: `7:${now + 86_400_000}`, title: "普通活动", start: now + 86_400_000, end: now + 90_000_000, allDay: false };
  finishCalendarRequest(fakePhone().phone, { type: "calendar_result", id: query.id, status: "ok", items: [] }, now);
  finishCalendarRequest(phone, { type: "calendar_result", id: "stale", status: "off" }, now);
  finishCalendarRequest(phone, { type: "calendar_result", id: query.id, status: "ok", items: [second, first, first] }, now);
  assert.deepEqual(await result, [first, second]);
  assert.equal(calendarEntries(now).length, 2);
  const denied = readPhoneCalendar([phone]);
  const secondQuery = sent[1];
  assert.ok(secondQuery?.type === "calendar_query");
  finishCalendarRequest(phone, { type: "calendar_result", id: secondQuery.id, status: "off" }, now);
  await assert.rejects(denied, /允许桌宠读取手机日历/);
  assert.deepEqual(calendarEntries(now), []);
});

test("手机日历区分旧版、权限未给、以及读取中断线", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-calendar-"));
  _setCalendarAgendaFile(path.join(dir, "calendar.json"));
  t.after(() => { _setCalendarAgendaFile(null); fs.rmSync(dir, { recursive: true, force: true }); });
  await assert.rejects(readPhoneCalendar([fakePhone(false).phone]), /更新到 0.3.2/);
  const { phone, sent } = fakePhone();
  const result = readPhoneCalendar([phone]);
  const query = sent[0];
  assert.ok(query?.type === "calendar_query");
  finishCalendarRequest(phone, { type: "calendar_result", id: query.id, status: "permission" });
  await assert.rejects(result, /系统设置/);
  const retry = readPhoneCalendar([phone]);
  closeCalendarRequest(phone);
  await assert.rejects(retry, /手机断开/);
});
