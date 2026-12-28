import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { noticePoint, pickNewNotices, readGroupNotices, type GroupNoticeRow } from "./groupNotice";

test("📌 群公告：从通讯录库读（群名 / 发布人用备注或昵称），空公告不要", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-notice-"));
  const f = path.join(dir, "contact.db");
  const db = new Database(f);
  db.exec("CREATE TABLE contact (username TEXT, remark TEXT, nick_name TEXT); CREATE TABLE chat_room_info_detail (username_ TEXT, announcement_ TEXT, announcement_editor_ TEXT, announcement_publish_time_ INTEGER)");
  db.prepare("INSERT INTO contact VALUES (?,?,?)").run("r1@chatroom", "", "读书会");
  db.prepare("INSERT INTO contact VALUES (?,?,?)").run("wx_a", "小周", "zhou");
  db.prepare("INSERT INTO chat_room_info_detail VALUES (?,?,?,?)").run("r1@chatroom", "周六上午九点\n图书馆三楼", "wx_a", 1800000000);
  db.prepare("INSERT INTO chat_room_info_detail VALUES (?,?,?,?)").run("r2@chatroom", "", "", 1800000000);
  db.close();
  try {
    assert.deepEqual(readGroupNotices(f), [{ room: "r1@chatroom", name: "读书会", text: "周六上午九点\n图书馆三楼", editor: "小周", at: 1800000000_000 }]);
    assert.deepEqual(readGroupNotices(path.join(dir, "没有.db")), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("📌 只认他在读的群、比上次见过的新；3 天内新发的才交给抽待办", () => {
  const now = Date.parse("2026-12-01T12:00:00+08:00");
  const row = (room: string, daysAgo: number): GroupNoticeRow => ({ room, name: room, text: "x", editor: "", at: now - daysAgo * 86400_000 });
  const rows = [row("a", 1), row("b", 10), row("c", 1), row("d", 0.5)];
  const { all, fresh } = pickNewNotices(rows, new Set(["a", "b", "d"]), { d: now - 0.5 * 86400_000 }, now);
  assert.deepEqual(all.map((r) => r.room), ["a", "b"], "c 不在读、d 见过了");
  assert.deepEqual(fresh.map((r) => r.room), ["a"], "b 是 10 天前的，只存不交给抽待办");
  assert.equal(noticePoint({ room: "r", name: "读书会", text: "周六九点\n  图书馆", editor: "小周", at: Date.parse("2026-12-01T10:00:00+08:00") }), "群公告（小周 12月1日 发）：周六九点 / 图书馆");
});
