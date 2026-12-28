import type { AppliedMigration, Migration, MigrationDatabase } from "./Migration";

const CREATE_LEDGER_SQL = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version    INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )
`;

export interface MigrationRunOptions {
  beforeMigrate?: (pending: readonly Migration[]) => void;
}

export interface MigrationRunReport {
  applied: AppliedMigration[];
  alreadyApplied: AppliedMigration[];
}

function orderedMigrations(migrations: readonly Migration[]): Migration[] {
  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  const versions = new Set<number>();
  for (const migration of ordered) {
    if (!Number.isInteger(migration.version) || migration.version <= 0) {
      throw new Error(`Migration version must be a positive integer: ${migration.version}`);
    }
    if (!migration.name.trim()) throw new Error(`Migration ${migration.version} has no name`);
    if (versions.has(migration.version)) throw new Error(`Duplicate migration version: ${migration.version}`);
    versions.add(migration.version);
  }
  return ordered;
}

export function ensureMigrationLedger(db: MigrationDatabase): void {
  db.exec(CREATE_LEDGER_SQL);
}

export function listAppliedMigrations(db: MigrationDatabase): AppliedMigration[] {
  ensureMigrationLedger(db);
  const rows = db.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version").all() as {
    version: number;
    name: string;
    applied_at: string;
  }[];
  return rows.map((row) => ({ version: row.version, name: row.name, appliedAt: row.applied_at }));
}

export function runMigrations(
  db: MigrationDatabase,
  migrations: readonly Migration[],
  options: MigrationRunOptions = {},
): MigrationRunReport {
  const ordered = orderedMigrations(migrations);
  const alreadyApplied = listAppliedMigrations(db);
  const appliedByVersion = new Map(alreadyApplied.map((item) => [item.version, item]));

  for (const migration of ordered) {
    const previous = appliedByVersion.get(migration.version);
    if (previous && previous.name !== migration.name) {
      throw new Error(
        `Migration ${migration.version} name mismatch: database=${previous.name}, code=${migration.name}`,
      );
    }
  }

  const pending = ordered.filter((migration) => !appliedByVersion.has(migration.version));
  if (pending.length) options.beforeMigrate?.(pending);

  const applied: AppliedMigration[] = [];
  for (const migration of pending) {
    const appliedAt = new Date().toISOString();
    const apply = db.transaction(() => {
      migration.up(db);
      db.prepare("INSERT INTO schema_migrations(version, name, applied_at) VALUES(?,?,?)")
        .run(migration.version, migration.name, appliedAt);
    });
    try {
      apply();
    } catch (cause) {
      throw new Error(`Migration ${migration.version} (${migration.name}) failed`, { cause });
    }
    applied.push({ version: migration.version, name: migration.name, appliedAt });
  }

  return { applied, alreadyApplied };
}
