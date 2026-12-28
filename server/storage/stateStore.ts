import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";

let dbOverride: string | null = null;
let dbInstance: Database.Database | null = null;

export function _setStateStoreDbForTest(filePath: string | null): void {
  if (dbInstance) {
    try { dbInstance.close(); } catch {  }
    dbInstance = null;
  }
  dbOverride = filePath;
}

function dbPath(): string {
  return dbOverride ?? dataPath("state.db");
}

function getDb(): Database.Database {
  if (dbInstance) return dbInstance;
  const p = dbPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const db = new Database(p);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS kv_state (
      namespace TEXT NOT NULL,
      key TEXT NOT NULL,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (namespace, key)
    );
    CREATE INDEX IF NOT EXISTS idx_kv_state_ns ON kv_state(namespace);
  `);
  dbInstance = db;
  return db;
}

export function getStateJson<T>(namespace: string, key: string, fallback: T): T {
  try {
    const row = getDb()
      .prepare("SELECT value_json FROM kv_state WHERE namespace = ? AND key = ?")
      .get(namespace, key) as { value_json?: string } | undefined;
    if (!row?.value_json) return fallback;
    return JSON.parse(row.value_json) as T;
  } catch {
    return fallback;
  }
}

export function hasStateKey(namespace: string, key: string): boolean {
  try {
    const row = getDb()
      .prepare("SELECT 1 AS ok FROM kv_state WHERE namespace = ? AND key = ?")
      .get(namespace, key) as { ok?: number } | undefined;
    return row?.ok === 1;
  } catch {
    return false;
  }
}

export function setStateJson<T>(namespace: string, key: string, value: T, now = Date.now()): void {
  const json = JSON.stringify(value);
  getDb()
    .prepare(
      `INSERT INTO kv_state (namespace, key, value_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(namespace, key) DO UPDATE SET
         value_json = excluded.value_json,
         updated_at = excluded.updated_at`,
    )
    .run(namespace, key, json, now);
}

export function deleteStateKey(namespace: string, key: string): boolean {
  const res = getDb()
    .prepare("DELETE FROM kv_state WHERE namespace = ? AND key = ?")
    .run(namespace, key);
  return res.changes > 0;
}

export function listStateNamespace(namespace: string): Array<{ key: string; value: unknown; updatedAt: number }> {
  const rows = getDb()
    .prepare("SELECT key, value_json, updated_at FROM kv_state WHERE namespace = ? ORDER BY updated_at DESC")
    .all(namespace) as Array<{ key: string; value_json: string; updated_at: number }>;
  return rows.map((r) => {
    let parsed: unknown = null;
    try { parsed = JSON.parse(r.value_json); } catch {  }
    return { key: r.key, value: parsed, updatedAt: r.updated_at };
  });
}

export function migrateJsonFileToStateStore<T>(
  namespace: string,
  key: string,
  legacyFilePath: string,
  fallback: T,
  now = Date.now(),
): { value: T; migrated: boolean } {
  if (hasStateKey(namespace, key)) {
    return { value: getStateJson<T>(namespace, key, fallback), migrated: false };
  }
  try {
    if (fs.existsSync(legacyFilePath)) {
      const parsed = JSON.parse(fs.readFileSync(legacyFilePath, "utf8")) as T;
      setStateJson(namespace, key, parsed, now);
      return { value: parsed, migrated: true };
    }
  } catch {  }
  return { value: fallback, migrated: false };
}

export function stateStoreStats(): { totalKeys: number; namespaces: string[] } {
  try {
    const db = getDb();
    const total = (db.prepare("SELECT COUNT(*) AS c FROM kv_state").get() as { c?: number } | undefined)?.c ?? 0;
    const nsRows = db
      .prepare("SELECT DISTINCT namespace FROM kv_state ORDER BY namespace ASC")
      .all() as Array<{ namespace: string }>;
    return { totalKeys: total, namespaces: nsRows.map((r) => r.namespace) };
  } catch {
    return { totalKeys: 0, namespaces: [] };
  }
}

export function stateStoreDb(): Database.Database | null {
  return dbInstance;
}

export function closeStateStore(): void {
  if (dbInstance) {
    try { dbInstance.close(); } catch {  }
    dbInstance = null;
  }
}
