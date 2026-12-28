import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { BrainToPhone, PhoneCalendarItem } from "../../shared/protocol";
import { _setWorkGrantsFileForTest } from "../workGrants";
import {
  cancelCalendarWrite, closeCalendarWriteRequest, confirmCalendarWrite,
  finishCalendarWriteRequest, sendCalendarWriteToPhone, stageCalendarWritePreview,
  validateCalendarWriteInput, verifyCalendarReadback, type CalendarWriteSession,
} from "./calendarWrite";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "soul-cal-write-"));
_setWorkGrantsFileForTest(path.join(tmpDir, "work-grants.json"));
after(() => {
  _setWorkGrantsFileForTest(null);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function fakePhone(opts: { writable?: boolean; onSend?: (msg: BrainToPhone) => void } = {}): CalendarWriteSession {
  return {
    phone: { id: "phone-test-1" },
    calendarReadable: true,
    calendarWritable: opts.writable ?? true,
    closed: false,
    lastSeenAt: Date.now(),
    send: (msg) => { opts.onSend?.(msg); return true; },
  };
}

test("手机日历写回参数校验：拦截非法事件 ID、缺标题、时间倒挂", () => {
  assert.equal(validateCalendarWriteInput({ op: "create", title: "", start: 1000, end: 2000 }).ok, false);
  assert.equal(validateCalendarWriteInput({ op: "create", title: "例会", start: 2000, end: 1000 }).ok, false);
  assert.equal(validateCalendarWriteInput({ op: "update", eventId: "bad-id", title: "改名" }).ok, false);
  assert.equal(validateCalendarWriteInput({ op: "delete", eventId: "42:1700000000000" }).ok, true);
  assert.equal(validateCalendarWriteInput({ op: "create", title: "团队同步", start: 1700000000000, end: 1700003600000 }).ok, true);
});

test("手机日历写回全链路：预览 → 确认 → 下发手机 → 自动回读核验（新建 / 改期 / 删除）", async () => {
  const start = Date.UTC(2026, 11, 10, 6, 0, 0);
  const end = start + 3_600_000;
  const store: PhoneCalendarItem[] = [];
  let seqId = 100;

  let session!: CalendarWriteSession;
  session = fakePhone({
    onSend: (msg) => {
      if (msg.type !== "calendar_write") return;
      if (msg.op === "create") {
        seqId += 1;
        const eid = `${seqId}:${msg.start}`;
        store.push({ id: eid, title: msg.title || "", start: msg.start!, end: msg.end!, allDay: msg.allDay === true });
        setImmediate(() => finishCalendarWriteRequest(session, { type: "calendar_write_result", id: msg.id, op: "create", status: "ok", eventId: eid }));
      } else if (msg.op === "update") {
        const hit = store.find((e) => e.id.split(":")[0] === String(msg.eventId).split(":")[0]);
        if (hit) {
          if (msg.title) hit.title = msg.title;
          if (msg.start !== undefined) hit.start = msg.start;
          if (msg.end !== undefined) hit.end = msg.end;
          hit.id = `${hit.id.split(":")[0]}:${hit.start}`;
        }
        setImmediate(() => finishCalendarWriteRequest(session, { type: "calendar_write_result", id: msg.id, op: "update", status: hit ? "ok" : "not_found", eventId: hit?.id }));
      } else if (msg.op === "delete") {
        const idx = store.findIndex((e) => e.id.split(":")[0] === String(msg.eventId).split(":")[0]);
        if (idx >= 0) store.splice(idx, 1);
        setImmediate(() => finishCalendarWriteRequest(session, { type: "calendar_write_result", id: msg.id, op: "delete", status: idx >= 0 ? "ok" : "not_found", eventId: msg.eventId }));
      }
    },
  });

  const prevCreate = stageCalendarWritePreview({ op: "create", title: "架构评审", start, end }, [session]);
  assert.equal(prevCreate.ok, true);
  if (!prevCreate.ok) return;
  const resCreate = await confirmCalendarWrite(prevCreate.preview.id, {
    privacy: false,
    writeFn: (inp) => sendCalendarWriteToPhone(inp, [session]),
    readFn: async () => [...store],
  });
  assert.equal(resCreate.ok, true);
  assert.equal(resCreate.verified, true);
  assert.equal(store.length, 1);
  const createdId = resCreate.receipt?.eventId!;
  assert.ok(createdId.startsWith("101:"));

  const newStart = start + 2 * 3_600_000;
  const newEnd = newStart + 3_600_000;
  const prevUpdate = stageCalendarWritePreview({ op: "update", eventId: createdId, title: "架构评审（改期）", start: newStart, end: newEnd }, [session]);
  assert.equal(prevUpdate.ok, true);
  if (!prevUpdate.ok) return;
  const resUpdate = await confirmCalendarWrite(prevUpdate.preview.id, {
    privacy: false,
    writeFn: (inp) => sendCalendarWriteToPhone(inp, [session]),
    readFn: async () => [...store],
  });
  assert.equal(resUpdate.ok, true);
  assert.equal(resUpdate.verified, true);
  assert.equal(store[0].start, newStart);

  const prevDel = stageCalendarWritePreview({ op: "delete", eventId: store[0].id, title: store[0].title }, [session]);
  assert.equal(prevDel.ok, true);
  if (!prevDel.ok) return;
  assert.equal(prevDel.preview.hardFloor, true, "删除日程属于硬地板");
  const resDel = await confirmCalendarWrite(prevDel.preview.id, {
    privacy: false,
    writeFn: (inp) => sendCalendarWriteToPhone(inp, [session]),
    readFn: async () => [...store],
  });
  assert.equal(resDel.ok, true);
  assert.equal(resDel.verified, true);
  assert.equal(store.length, 0);
});

test("手机写入关闭开关 / 读回对不上 / 断线失败都要如实报错，绝不假装成功", async () => {
  const start = Date.UTC(2026, 11, 10, 8, 0, 0);
  const end = start + 1_800_000;

  const p1 = stageCalendarWritePreview({ op: "create", title: "测试日程", start, end }, [fakePhone()]);
  assert.equal(p1.ok, true);
  if (p1.ok) {
    const r = await confirmCalendarWrite(p1.preview.id, {
      privacy: false,
      writeFn: async () => ({ type: "calendar_write_result", id: "1", op: "create", status: "off" }),
      readFn: async () => [],
    });
    assert.equal(r.ok, false);
    assert.match(r.detail, /允许桌宠写入手机日历/);
  }

  const rbMiss = verifyCalendarReadback({ op: "create", title: "漏掉的日程", start, end }, [], "205:1700000000000");
  assert.equal(rbMiss.matched, false);

  const s = fakePhone();
  const pendingPromise = sendCalendarWriteToPhone({ op: "delete", eventId: "99:1" }, [s], 5000);
  closeCalendarWriteRequest(s);
  await assert.rejects(() => pendingPromise, /断开了/);

  const p2 = stageCalendarWritePreview({ op: "delete", eventId: "99:1" }, [s]);
  if (p2.ok) assert.equal(cancelCalendarWrite(p2.preview.id), true);
});
