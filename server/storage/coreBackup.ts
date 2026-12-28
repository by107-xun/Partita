import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { unzipSync, zipSync } from "fflate";
import { memoryDb } from "../memory";
import { peopleDb } from "../people";
import { dataDir, dataPath } from "../paths";
import { appCompactDayKey, appDayKey } from "../timezone";
import { CORE_BACKUP_CONFIG_FILES, CORE_BACKUP_SQLITE_FILES } from "./backupManifestSchema";

const CORE_JSON_FILES = CORE_BACKUP_CONFIG_FILES;
const CORE_DB_FILES = CORE_BACKUP_SQLITE_FILES;

export interface CoreBackupResult {
  fileName: string;
  zipBuffer: Buffer;
  includedFiles: string[];
  totalBytes: number;
}

function safeReadFile(absPath: string): Uint8Array | null {
  try {
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return null;
    return new Uint8Array(fs.readFileSync(absPath));
  } catch {
    return null;
  }
}

export function buildCorePersonalBackupZip(opts?: {
  customDataDir?: string;
  now?: Date;
}): CoreBackupResult {
  const root = opts?.customDataDir ?? dataDir();
  const now = opts?.now ?? new Date();
  const day = appDayKey(now.getTime());
  const fileName = `partita-core-backup-${day}.zip`;

  const files: Record<string, Uint8Array> = {};
  const includedFiles: string[] = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-bak-"));

  try {
    for (const dbName of CORE_DB_FILES) {
      const dbPath = opts?.customDataDir ? path.join(root, dbName) : dataPath(dbName);
      if (!fs.existsSync(dbPath)) continue;
      let dbBytes: Uint8Array | null = null;
      if (!opts?.customDataDir) {
        const liveHandle = dbName === "memory.db" ? memoryDb() : dbName === "people.db" ? peopleDb() : null;
        if (liveHandle) {
          try {
            const snap = path.join(tmpDir, dbName);
            liveHandle.prepare("VACUUM INTO ?").run(snap);
            dbBytes = safeReadFile(snap);
          } catch {  }
        } else {
          try {
            const snap = path.join(tmpDir, dbName);
            const handle = new Database(dbPath, { fileMustExist: true, timeout: 3000 });
            try {
              handle.exec(`VACUUM INTO '${snap.replace(/'/g, "''")}'`);
              dbBytes = safeReadFile(snap);
            } finally {
              handle.close();
            }
          } catch {  }
        }
      }
      if (!dbBytes) dbBytes = safeReadFile(dbPath);
      if (dbBytes) {
        files[`db/${dbName}`] = dbBytes;
        includedFiles.push(`db/${dbName}`);
      }
    }

    for (const rel of CORE_JSON_FILES) {
      const b = safeReadFile(path.join(root, rel));
      if (b) {
        files[`config/${rel}`] = b;
        includedFiles.push(`config/${rel}`);
      }
    }

    const l2dDir = path.join(root, "motion-library", "live2d");
    if (fs.existsSync(l2dDir)) {
      for (const name of fs.readdirSync(l2dDir)) {
        if (!name.endsWith(".json")) continue;
        const b = safeReadFile(path.join(l2dDir, name));
        if (b) {
          files[`motion-library/live2d/${name}`] = b;
          includedFiles.push(`motion-library/live2d/${name}`);
        }
      }
    }

    const manifest = {
      schemaVersion: 1,
      exportedAt: now.toISOString(),
      note: "Partita 核心个人数据备份（不含大体积录音与本地大模型引擎；恢复时放回数据目录即可）",
      fileCount: includedFiles.length,
      files: includedFiles,
    };
    files["backup-manifest.json"] = new Uint8Array(Buffer.from(JSON.stringify(manifest, null, 2), "utf8"));

    const zipped = zipSync(files, { level: 6 });
    const zipBuffer = Buffer.from(zipped.buffer, zipped.byteOffset, zipped.byteLength);
    return {
      fileName,
      zipBuffer,
      includedFiles,
      totalBytes: zipBuffer.length,
    };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {  }
  }
}

export interface CoreRestoreResult {
  ok: boolean;
  restoredFiles: string[];
  skippedFiles: string[];
  safetyBackupPath: string | null;
  restartRequired: boolean;
}

const ALLOWED_CORE_JSON = new Set<string>(CORE_JSON_FILES);
const SAFE_LIVE2D_JSON_RE = /^[a-zA-Z0-9._-]{1,80}\.json$/;
const MAX_CORE_UNZIP_BYTES = 256 * 1024 * 1024;
const ALLOWED_PENDING_DBS = new Set<string>(CORE_DB_FILES);

export function applyPendingCoreRestore(customDataDir?: string): string[] {
  const root = customDataDir ?? dataDir();
  const pendingDir = path.join(root, "pending-restore");
  if (!fs.existsSync(pendingDir)) return [];
  const applied: string[] = [];
  for (const name of fs.readdirSync(pendingDir)) {
    if (!ALLOWED_PENDING_DBS.has(name)) continue;
    const src = path.join(pendingDir, name);
    const dst = path.join(root, name);
    try {
      for (const sidecar of [`${dst}-wal`, `${dst}-shm`]) {
        try { fs.rmSync(sidecar, { force: true }); } catch {  }
      }
      try {
        fs.renameSync(src, dst);
      } catch {
        fs.copyFileSync(src, dst);
        fs.rmSync(src, { force: true });
      }
      applied.push(name);
    } catch (err) {
      console.error(`[换机恢复] 启动期应用 ${name} 失败：`, err);
    }
  }
  try {
    if (fs.existsSync(pendingDir) && fs.readdirSync(pendingDir).length === 0) {
      fs.rmdirSync(pendingDir);
    }
  } catch {  }
  if (applied.length) {
    console.log(`[换机恢复] 启动期已安全替换数据库并清理旧 WAL：${applied.join("、")}`);
  }
  return applied;
}

export function restoreCorePersonalBackupZip(
  zipBuffer: Buffer | Uint8Array,
  opts?: { customDataDir?: string; now?: Date; skipSafetyBackup?: boolean; stageLiveDbs?: boolean },
): CoreRestoreResult {
  const root = opts?.customDataDir ?? dataDir();
  const now = opts?.now ?? new Date();
  fs.mkdirSync(root, { recursive: true });

  let totalUnzipped = 0;
  const entries = unzipSync(zipBuffer instanceof Uint8Array ? zipBuffer : new Uint8Array(zipBuffer), {
    filter(file) {
      totalUnzipped += file.originalSize || 0;
      if (totalUnzipped > MAX_CORE_UNZIP_BYTES) {
        throw new Error("备份包解压总大小超过 256MB 安全上限，已拒绝");
      }
      return true;
    },
  });
  const candidates: Array<{ entryName: string; targetPath: string; bytes: Uint8Array; isDb: boolean }> = [];
  const skippedFiles: string[] = [];

  for (const [rawName, bytes] of Object.entries(entries)) {
    const clean = rawName.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!clean || clean.includes("..") || clean === "backup-manifest.json") {
      if (clean !== "backup-manifest.json") skippedFiles.push(rawName);
      continue;
    }
    if (clean.startsWith("db/")) {
      const base = clean.slice("db/".length);
      if (ALLOWED_PENDING_DBS.has(base)) {
        candidates.push({ entryName: clean, targetPath: path.join(root, base), bytes, isDb: true });
      } else {
        skippedFiles.push(rawName);
      }
      continue;
    }
    if (clean.startsWith("config/")) {
      const base = clean.slice("config/".length);
      if (ALLOWED_CORE_JSON.has(base)) {
        candidates.push({ entryName: clean, targetPath: path.join(root, base), bytes, isDb: false });
      } else {
        skippedFiles.push(rawName);
      }
      continue;
    }
    if (clean.startsWith("motion-library/live2d/")) {
      const base = clean.slice("motion-library/live2d/".length);
      if (SAFE_LIVE2D_JSON_RE.test(base)) {
        candidates.push({ entryName: clean, targetPath: path.join(root, "motion-library", "live2d", base), bytes, isDb: false });
      } else {
        skippedFiles.push(rawName);
      }
      continue;
    }
    skippedFiles.push(rawName);
  }

  if (!candidates.length) {
    throw new Error("备份包中未找到可恢复的白名单核心个人数据");
  }

  let safetyBackupPath: string | null = null;
  if (!opts?.skipSafetyBackup) {
    try {
      const pre = buildCorePersonalBackupZip({ customDataDir: opts?.customDataDir, now });
      if (pre.includedFiles.length > 0) {
        const bakDir = path.join(root, "backups");
        fs.mkdirSync(bakDir, { recursive: true });
        safetyBackupPath = path.join(bakDir, `pre-restore-${appCompactDayKey(now.getTime())}-${now.getTime()}.zip`);
        fs.writeFileSync(safetyBackupPath, pre.zipBuffer);
      }
    } catch {  }
  }

  const liveDbStaging = opts?.stageLiveDbs ?? (!opts?.customDataDir);
  const restoredFiles: string[] = [];
  for (const c of candidates) {
    if (c.isDb && liveDbStaging) {
      const stagedPath = path.join(root, "pending-restore", path.basename(c.targetPath));
      fs.mkdirSync(path.dirname(stagedPath), { recursive: true });
      const tmp = `${stagedPath}.tmp`;
      fs.writeFileSync(tmp, c.bytes);
      fs.renameSync(tmp, stagedPath);
      restoredFiles.push(c.entryName);
      continue;
    }
    fs.mkdirSync(path.dirname(c.targetPath), { recursive: true });
    const tmp = `${c.targetPath}.restore.tmp`;
    fs.writeFileSync(tmp, c.bytes);
    try {
      fs.renameSync(tmp, c.targetPath);
    } catch {
      fs.copyFileSync(tmp, c.targetPath);
      fs.rmSync(tmp, { force: true });
    }
    if (c.isDb) {
      for (const sidecar of [`${c.targetPath}-wal`, `${c.targetPath}-shm`]) {
        try { fs.rmSync(sidecar, { force: true }); } catch {  }
      }
    }
    restoredFiles.push(c.entryName);
  }

  const restartRequired = restoredFiles.length > 0;
  return {
    ok: true,
    restoredFiles,
    skippedFiles,
    safetyBackupPath,
    restartRequired,
  };
}
