import fs from "node:fs";
import path from "node:path";
import type { MigrationDatabase } from "./Migration";

function fileTimestamp(now: Date): string {
  return now.toISOString().replace(/[:.]/g, "-");
}

export function backupSqliteDatabase(
  db: MigrationDatabase,
  databasePath: string,
  backupDir = path.join(path.dirname(databasePath), "memory-backups"),
  now = new Date(),
  tag = "v2",
): string {
  fs.mkdirSync(backupDir, { recursive: true });
  const ext = path.extname(databasePath) || ".db";
  const stem = path.basename(databasePath, ext);
  const destination = path.join(backupDir, `${stem}-before-${tag}-${fileTimestamp(now)}-${process.pid}${ext}`);

  db.prepare("VACUUM INTO ?").run(destination);
  return destination;
}
