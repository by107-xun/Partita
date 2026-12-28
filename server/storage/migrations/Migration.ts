import type Database from "better-sqlite3";

export type MigrationDatabase = Database.Database;

export interface Migration {
  version: number;
  name: string;
  up(db: MigrationDatabase): void;
}

export interface AppliedMigration {
  version: number;
  name: string;
  appliedAt: string;
}
