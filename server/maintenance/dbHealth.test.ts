import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { compactSqliteDatabase, inspectSqliteStorage, isSafeSqliteDbName } from "./dbHealth";

test("🗄️🧹 SQLite 存储体检与 VACUUM 瘦身：正确统计体积、拦截非法文件名并真回收已删除空闲页", () => {
  assert.equal(isSafeSqliteDbName("observed.db"), true);
  assert.equal(isSafeSqliteDbName("../memory.db"), false);
  assert.equal(isSafeSqliteDbName("evil.exe"), false);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-dbhealth-"));
  try {
    const dbPath = path.join(tmp, "observed.db");
    const db = new Database(dbPath);
    db.pragma("journal_mode = WAL");
    db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT)");
    const ins = db.prepare("INSERT INTO items (body) VALUES (?)");
    const bigPayload = "X".repeat(8192);
    const tx = db.transaction(() => {
      for (let i = 0; i < 120; i++) ins.run(bigPayload);
    });
    tx();
    db.exec("DELETE FROM items WHERE id > 5");
    db.close();

    const beforeView = inspectSqliteStorage(tmp);
    assert.equal(beforeView.dbs.length, 1);
    assert.equal(beforeView.dbs[0].name, "observed.db");
    assert.ok(beforeView.dbs[0].totalBytes > 500_000, "删除后未 VACUUM 前仍占大体积");

    const res = compactSqliteDatabase("observed.db", { customDataDir: tmp });
    assert.equal(res.ok, true);
    assert.ok(res.freedBytes > 400_000, `VACUUM 后应显著释放空间，实际释放 ${res.freedBytes} B`);
    assert.ok(res.afterBytes < beforeView.dbs[0].totalBytes / 2);

    const bad = compactSqliteDatabase("../secret.db", { customDataDir: tmp });
    assert.equal(bad.ok, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
