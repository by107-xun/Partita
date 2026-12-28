import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { v2FoundationMigration } from "./001_v2_foundation";
import { backupSqliteDatabase } from "./MemoryBackup";
import type { Migration } from "./Migration";
import { listAppliedMigrations, runMigrations } from "./MigrationRunner";

test("foundation migration is additive and idempotent", () => {
  const db = new Database(":memory:");
  try {
    db.pragma("foreign_keys = ON");
    db.exec("CREATE TABLE profile(id INTEGER PRIMARY KEY, content TEXT NOT NULL); INSERT INTO profile VALUES(1, 'kept');");

    const first = runMigrations(db, [v2FoundationMigration]);
    const second = runMigrations(db, [v2FoundationMigration]);

    assert.deepEqual(first.applied.map((item) => item.version), [1]);
    assert.equal(second.applied.length, 0);
    assert.equal((db.prepare("SELECT content FROM profile WHERE id=1").get() as { content: string }).content, "kept");
    assert.deepEqual(listAppliedMigrations(db).map((item) => item.name), ["v2_foundation"]);
    for (const table of ["evidence", "beliefs", "belief_versions", "belief_evidence"]) {
      const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table);
      assert.ok(row, `missing table ${table}`);
    }
  } finally {
    db.close();
  }
});

test("runner applies migrations in version order", () => {
  const db = new Database(":memory:");
  const seen: number[] = [];
  const migrations: Migration[] = [
    { version: 2, name: "second", up: () => { seen.push(2); } },
    { version: 1, name: "first", up: () => { seen.push(1); } },
  ];
  try {
    const report = runMigrations(db, migrations);
    assert.deepEqual(seen, [1, 2]);
    assert.deepEqual(report.applied.map((item) => item.version), [1, 2]);
  } finally {
    db.close();
  }
});

test("failed migration rolls back its schema and ledger row", () => {
  const db = new Database(":memory:");
  const migrations: Migration[] = [
    { version: 1, name: "stable", up: (database) => { database.exec("CREATE TABLE stable(id INTEGER)"); } },
    {
      version: 2,
      name: "broken",
      up: (database) => {
        database.exec("CREATE TABLE should_rollback(id INTEGER)");
        throw new Error("expected failure");
      },
    },
  ];
  try {
    assert.throws(() => runMigrations(db, migrations), /Migration 2 \(broken\) failed/);
    assert.deepEqual(listAppliedMigrations(db).map((item) => item.version), [1]);
    const rolledBack = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='should_rollback'").get();
    assert.equal(rolledBack, undefined);
  } finally {
    db.close();
  }
});

test("runner rejects a changed name for an applied version", () => {
  const db = new Database(":memory:");
  try {
    runMigrations(db, [{ version: 1, name: "original", up: () => {} }]);
    assert.throws(
      () => runMigrations(db, [{ version: 1, name: "renamed", up: () => {} }]),
      /name mismatch/,
    );
  } finally {
    db.close();
  }
});

test("SQLite backup is consistent with WAL data", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-migration-"));
  const dbPath = path.join(dir, "memory.db");
  const backupDir = path.join(dir, "backups");
  const db = new Database(dbPath);
  try {
    db.pragma("journal_mode = WAL");
    db.exec("CREATE TABLE sample(id INTEGER PRIMARY KEY, value TEXT); INSERT INTO sample(value) VALUES('preserved');");
    const backupPath = backupSqliteDatabase(db, dbPath, backupDir, new Date("2026-08-11T00:00:00.000Z"));
    const backup = new Database(backupPath, { readonly: true });
    try {
      const row = backup.prepare("SELECT value FROM sample").get() as { value: string };
      assert.equal(row.value, "preserved");
    } finally {
      backup.close();
    }
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
