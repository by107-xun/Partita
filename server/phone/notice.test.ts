import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { _setOutboxFileForTest } from "../devices/outbox";
import { _resetPhoneNoticeDedupForTest, pushPhoneNotice, type NoticeTargetSession } from "./notice";

function withTempOutbox(fn: () => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-notice-test-"));
  const file = path.join(dir, "device-outbox.json");
  _setOutboxFileForTest(file);
  _resetPhoneNoticeDedupForTest();
  try {
    fn();
  } finally {
    _setOutboxFileForTest(null);
    _resetPhoneNoticeDedupForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("📣 手机提醒防重复：同 id 跨大脑重启绝不复推（持久化发件箱兜底）", () => {
  withTempOutbox(() => {
    const sent: unknown[] = [];
    const mockSession: NoticeTargetSession = { send: (m) => sent.push(m) };
    const t0 = Date.parse("2026-12-28T08:54:18+08:00");

    assert.equal(
      pushPhoneNotice(
        "约 1 小时后（09:55）「示例实训课（课前准备）」：室外偏冷，记得加外套",
        "临场准备·09:55",
        () => [mockSession],
        { id: "phone:prep:class:1-09:55-demo:2026-12-28", kind: "due_reminder", now: t0 },
      ),
      true,
    );
    assert.equal(sent.length, 1);

    assert.equal(
      pushPhoneNotice(
        "约 1 小时后（09:55）「示例实训课（课前准备）」：室外偏冷，记得加外套",
        "临场准备·09:55",
        () => [mockSession],
        { id: "phone:prep:class:1-09:55-demo:2026-12-28", kind: "due_reminder", now: t0 + 60_000 },
      ),
      false,
    );
    assert.equal(sent.length, 1);

    _resetPhoneNoticeDedupForTest();
    assert.equal(
      pushPhoneNotice(
        "58 分钟后（09:55）「示例实训课（课前准备）」：室外偏冷，记得加外套",
        "临场准备·09:55",
        () => [mockSession],
        { id: "phone:prep:class:1-09:55-demo:2026-12-28", kind: "due_reminder", now: t0 + 2 * 60_000 },
      ),
      false,
    );
    assert.equal(sent.length, 1);
  });
});

test("📣 手机提醒防重复：无显式 id 的重复正文与跨标题双发均在冷却期内拦截，过期后恢复放行", () => {
  withTempOutbox(() => {
    const sent: unknown[] = [];
    const mockSession: NoticeTargetSession = { send: (m) => sent.push(m) };
    const t0 = Date.parse("2026-12-28T10:00:00+08:00");

    assert.equal(
      pushPhoneNotice("今天 14 点前后有小雨，出门的话带把伞", "桌宠", () => [mockSession], { now: t0 }),
      true,
    );
    assert.equal(
      pushPhoneNotice("今天 14 点前后有小雨，出门的话带把伞！", "桌宠", () => [mockSession], { now: t0 + 3 * 60_000 }),
      false,
    );
    assert.equal(
      pushPhoneNotice("今天 14 点前后有小雨，出门的话带把伞", "天气助手", () => [mockSession], { now: t0 + 2 * 60_000 }),
      false,
    );
    _resetPhoneNoticeDedupForTest();
    assert.equal(
      pushPhoneNotice("今天 14 点前后有小雨，出门的话带把伞", "桌宠", () => [mockSession], { now: t0 + 10 * 60_000 }),
      false,
    );
    assert.equal(sent.length, 1);

    assert.equal(
      pushPhoneNotice("今天 14 点前后有小雨，出门的话带把伞", "桌宠", () => [mockSession], { now: t0 + 25 * 60_000 }),
      true,
    );
    assert.equal(sent.length, 2);

    assert.equal(
      pushPhoneNotice("今天 14 点前后有小雨，出门的话带把伞", "桌宠", () => [mockSession], { now: t0 + 26 * 60_000, allowDuplicate: true }),
      true,
    );
    assert.equal(sent.length, 3);
  });
});

test("📣 手机提醒单设备会话去重：同一台手机同时挂着 lan 与 relay 时只发 1 份（活跃 lan 优先，僵尸 lan 自动回落 relay），不同设备各发 1 份", () => {
  withTempOutbox(() => {
    const now = Date.parse("2026-12-28T11:00:00+08:00");
    const hits: string[] = [];
    const sessions: NoticeTargetSession[] = [
      {
        phone: { id: "phone-1" },
        via: "relay",
        closed: false,
        lastSeenAt: now - 2_000,
        send: () => hits.push("phone-1:relay"),
      },
      {
        phone: { id: "phone-1" },
        via: "lan",
        closed: false,
        lastSeenAt: now - 5_000,
        send: () => hits.push("phone-1:lan"),
      },
      {
        phone: { id: "phone-1" },
        via: "lan",
        closed: true,
        lastSeenAt: now,
        send: () => hits.push("phone-1:closed"),
      },
      {
        phone: { id: "watch-1" },
        via: "relay",
        closed: false,
        lastSeenAt: now - 3_000,
        send: () => hits.push("watch-1:relay"),
      },
    ];

    assert.equal(
      pushPhoneNotice("快递已到菜鸟驿站，取件码 88-2-1024", "快递取件管家", () => sessions, {
        id: "parcel:demo-1",
        now,
      }),
      true,
    );
    assert.deepEqual(hits, ["phone-1:lan", "watch-1:relay"]);

    const staleHits: string[] = [];
    const staleLanSessions: NoticeTargetSession[] = [
      {
        phone: { id: "phone-2" },
        via: "lan",
        closed: false,
        lastSeenAt: now - 120_000,
        send: () => staleHits.push("phone-2:stale-lan"),
      },
      {
        phone: { id: "phone-2" },
        via: "relay",
        closed: false,
        lastSeenAt: now - 2_000,
        send: () => staleHits.push("phone-2:fresh-relay"),
      },
    ];
    assert.equal(
      pushPhoneNotice("另一个包裹已到驿站，取件码 66-1-2048", "快递取件管家", () => staleLanSessions, {
        id: "parcel:demo-2",
        now,
      }),
      true,
    );
    assert.deepEqual(staleHits, ["phone-2:fresh-relay"]);
  });
});
