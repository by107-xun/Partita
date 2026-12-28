import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import Database from "better-sqlite3";
import { isLoopback } from "../access";
import { dataDir } from "../paths";
import { CORE_BACKUP_CONFIG_FILES, CORE_BACKUP_SQLITE_FILES } from "../storage/backupManifestSchema";
import { appParts } from "../timezone";

export const BACKUP_SQLITE_FILES = CORE_BACKUP_SQLITE_FILES;

export const BACKUP_CONFIG_FILES = CORE_BACKUP_CONFIG_FILES;

const ALLOWED_RESTORE_NAMES = new Set<string>([
  ...BACKUP_SQLITE_FILES,
  ...BACKUP_CONFIG_FILES,
]);

export interface BackupFileEntry {
  name: string;
  bytes: number;
  sha256: string;
}

export interface BackupManifest {
  id: string;
  version: 1;
  createdAt: string;
  note: string;
  files: BackupFileEntry[];
  totalBytes: number;
}

export interface BackupRestoreResult {
  ok: boolean;
  id: string;
  restoredFiles: string[];
  safetyBackupId?: string;
  note: string;
}

let dataDirOverride: string | null = null;
export function _setBackupDataDirForTest(dir: string | null): void {
  dataDirOverride = dir;
}

function baseDataDir(): string {
  return dataDirOverride ?? dataDir();
}

function backupsRoot(): string {
  const dir = path.join(baseDataDir(), "backups");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function makeBackupId(now = Date.now()): string {
  const p = appParts(now);
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${p.year}${pad(p.month)}${pad(p.day)}-${pad(p.hour)}${pad(p.minute)}${pad(p.second)}`;
  const suffix = crypto.randomBytes(2).toString("hex");
  return `partita-backup-${stamp}-${suffix}`;
}

export function isValidBackupId(id: string): boolean {
  return /^partita-backup-[0-9]{8}-[0-9]{6}(?:-[a-f0-9]{4})?$/.test(id);
}

function snapshotSqliteFile(srcPath: string, dstPath: string): boolean {
  if (!fs.existsSync(srcPath)) return false;
  try {
    const db = new Database(srcPath, { readonly: true, fileMustExist: true });
    try {
      const escaped = dstPath.replace(/'/g, "''");
      db.exec(`VACUUM INTO '${escaped}'`);
      return fs.existsSync(dstPath);
    } finally {
      db.close();
    }
  } catch {
    try {
      fs.copyFileSync(srcPath, dstPath);
      return fs.existsSync(dstPath);
    } catch {
      return false;
    }
  }
}

export function createPersonalBackup(note = "手动一键备份", now = Date.now()): BackupManifest {
  const root = backupsRoot();
  const id = makeBackupId(now);
  const dstDir = path.join(root, id);
  fs.mkdirSync(dstDir, { recursive: true });

  const srcRoot = baseDataDir();
  const files: BackupFileEntry[] = [];
  let totalBytes = 0;

  for (const name of BACKUP_SQLITE_FILES) {
    const src = path.join(srcRoot, name);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(dstDir, name);
    if (!snapshotSqliteFile(src, dst)) continue;
    const bytes = fs.statSync(dst).size;
    files.push({ name, bytes, sha256: sha256File(dst) });
    totalBytes += bytes;
  }

  for (const name of BACKUP_CONFIG_FILES) {
    const src = path.join(srcRoot, name);
    if (!fs.existsSync(src)) continue;
    try {
      const st = fs.statSync(src);
      if (!st.isFile() || st.size > 20 * 1024 * 1024) continue;
      const dst = path.join(dstDir, name);
      fs.copyFileSync(src, dst);
      const bytes = fs.statSync(dst).size;
      files.push({ name, bytes, sha256: sha256File(dst) });
      totalBytes += bytes;
    } catch {  }
  }

  const manifest: BackupManifest = {
    id,
    version: 1,
    createdAt: new Date(now).toISOString(),
    note: String(note || "手动一键备份").slice(0, 80),
    files,
    totalBytes,
  };
  fs.writeFileSync(path.join(dstDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  return manifest;
}

export function listPersonalBackups(limit = 20): BackupManifest[] {
  const root = backupsRoot();
  if (!fs.existsSync(root)) return [];
  const out: BackupManifest[] = [];
  for (const name of fs.readdirSync(root)) {
    if (!isValidBackupId(name)) continue;
    const mp = path.join(root, name, "manifest.json");
    if (!fs.existsSync(mp)) continue;
    try {
      const m = JSON.parse(fs.readFileSync(mp, "utf8")) as BackupManifest;
      if (m && m.id === name && Array.isArray(m.files)) out.push(m);
    } catch {  }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
}

export function restorePersonalBackup(id: string): BackupRestoreResult {
  if (!isValidBackupId(id)) {
    return { ok: false, id, restoredFiles: [], note: "非法备份编号" };
  }
  const srcDir = path.join(backupsRoot(), id);
  const mp = path.join(srcDir, "manifest.json");
  if (!fs.existsSync(mp)) {
    return { ok: false, id, restoredFiles: [], note: "备份清单不存在" };
  }
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(fs.readFileSync(mp, "utf8")) as BackupManifest;
  } catch {
    return { ok: false, id, restoredFiles: [], note: "备份清单损坏，无法解析" };
  }
  if (!Array.isArray(manifest.files) || !manifest.files.length) {
    return { ok: false, id, restoredFiles: [], note: "备份包中无有效文件" };
  }

  for (const f of manifest.files) {
    if (!ALLOWED_RESTORE_NAMES.has(f.name)) {
      return { ok: false, id, restoredFiles: [], note: `检测到非白名单文件：${f.name}` };
    }
    const fp = path.join(srcDir, f.name);
    if (!fs.existsSync(fp)) {
      return { ok: false, id, restoredFiles: [], note: `备份缺少文件：${f.name}` };
    }
    if (sha256File(fp) !== f.sha256) {
      return { ok: false, id, restoredFiles: [], note: `文件校验和不匹配（已损坏）：${f.name}` };
    }
  }

  const safety = createPersonalBackup(`恢复 ${id} 前自动保护快照`);

  const dstRoot = baseDataDir();
  const liveRuntime = !dataDirOverride;
  const restoredFiles: string[] = [];
  let stagedDbs = 0;
  for (const f of manifest.files) {
    const src = path.join(srcDir, f.name);
    const dst = path.join(dstRoot, f.name);
    if (liveRuntime && f.name.endsWith(".db")) {
      const pendingPath = path.join(dstRoot, "pending-restore", path.basename(f.name));
      fs.mkdirSync(path.dirname(pendingPath), { recursive: true });
      const tmp = `${pendingPath}.restore.tmp`;
      fs.copyFileSync(src, tmp);
      fs.renameSync(tmp, pendingPath);
      stagedDbs++;
      restoredFiles.push(f.name);
      continue;
    }
    const tmp = `${dst}.restore.tmp`;
    fs.copyFileSync(src, tmp);
    try {
      fs.renameSync(tmp, dst);
      if (f.name.endsWith(".db")) {
        try { fs.rmSync(`${dst}-wal`, { force: true }); } catch {  }
        try { fs.rmSync(`${dst}-shm`, { force: true }); } catch {  }
      }
    } catch {
      if (f.name.endsWith(".db")) {
        const pendingPath = path.join(dstRoot, "pending-restore", path.basename(f.name));
        fs.mkdirSync(path.dirname(pendingPath), { recursive: true });
        fs.renameSync(tmp, pendingPath);
        stagedDbs++;
      } else {
        fs.copyFileSync(tmp, dst);
        fs.rmSync(tmp, { force: true });
      }
    }
    restoredFiles.push(f.name);
  }

  return {
    ok: true,
    id,
    restoredFiles,
    safetyBackupId: safety.id,
    note: `已核验并恢复 ${restoredFiles.length} 份核心个人数据${stagedDbs ? `（其中 ${stagedDbs} 个打开中的数据库已安全暂存，重启大脑后自动替换）` : ""}（已自动留存恢复前保护快照 ${safety.id}）`,
  };
}

function readJsonBody(req: http.IncomingMessage, maxBytes = 65_536): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.byteLength;
      if (total <= maxBytes) chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>); }
      catch { resolve({}); }
    });
    req.on("error", () => resolve({}));
  });
}

function sendJson(res: http.ServerResponse, code: number, payload: unknown): void {
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(payload));
}

export async function handleSystemBackupHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const url = (req.url ?? "").split("?")[0];
  if (!url.startsWith("/api/system/backup")) return false;
  if (req.method === "OPTIONS") { sendJson(res, 204, {}); return true; }
  if (!isLoopback(req.socket?.remoteAddress)) {
    sendJson(res, 403, { ok: false, error: "仅允许本机回环操作备份恢复" });
    return true;
  }
  if (req.method === "GET" && url === "/api/system/backup/list") {
    sendJson(res, 200, { ok: true, backups: listPersonalBackups(20) });
    return true;
  }
  if (req.method === "POST" && url === "/api/system/backup/create") {
    const body = await readJsonBody(req);
    const note = typeof body.note === "string" && body.note.trim() ? body.note.trim() : "控制台一键备份";
    const backup = createPersonalBackup(note);
    sendJson(res, 200, { ok: true, backup, backups: listPersonalBackups(20) });
    return true;
  }
  if (req.method === "POST" && url === "/api/system/backup/restore") {
    const body = await readJsonBody(req);
    const id = String(body.id ?? "").trim();
    const result = restorePersonalBackup(id);
    sendJson(res, result.ok ? 200 : 400, { ...result, backups: listPersonalBackups(20) });
    return true;
  }
  return false;
}
