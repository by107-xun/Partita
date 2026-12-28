import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import {
  _setBackupDataDirForTest,
  createPersonalBackup,
  listPersonalBackups,
  restorePersonalBackup,
} from "./backup";

test("💾🛡️ 个人数据备份与校验恢复：SQLite VACUUM 快照、排除 .env、篡改拦截与恢复前保护快照", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-bak-"));
  _setBackupDataDirForTest(tmp);
  try {
    const dbPath = path.join(tmp, "memory.db");
    const db = new Database(dbPath);
    db.pragma("journal_mode = WAL");
    db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, text TEXT); INSERT INTO items VALUES (1, 'v1_memory');");
    db.close();

    fs.writeFileSync(path.join(tmp, "timetable.json"), JSON.stringify([{ course: "课程A", weekday: 1 }]), "utf8");
    fs.writeFileSync(path.join(tmp, ".env"), "SECRET_API_KEY=do_not_backup\n", "utf8");

    const manifest = createPersonalBackup("单元测试快照");
    assert.equal(manifest.files.some((f) => f.name === "memory.db"), true);
    assert.equal(manifest.files.some((f) => f.name === "timetable.json"), true);
    assert.equal(manifest.files.some((f) => f.name === ".env"), false, "严禁备份 .env 密钥文件");

    const list = listPersonalBackups();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, manifest.id);

    fs.writeFileSync(path.join(tmp, "timetable.json"), JSON.stringify([{ course: "被改坏的课表", weekday: 5 }]), "utf8");
    const restored = restorePersonalBackup(manifest.id);
    assert.equal(restored.ok, true);
    assert.ok(restored.safetyBackupId, "恢复前必须自动生成保护快照");
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(tmp, "timetable.json"), "utf8")),
      [{ course: "课程A", weekday: 1 }],
    );

    const tamperedPath = path.join(tmp, "backups", manifest.id, "timetable.json");
    fs.writeFileSync(tamperedPath, '{"corrupted":true}', "utf8");
    const bad = restorePersonalBackup(manifest.id);
    assert.equal(bad.ok, false);
    assert.match(bad.note, /校验和不匹配/);
  } finally {
    _setBackupDataDirForTest(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
