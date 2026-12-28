import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import Database from "better-sqlite3";
import { isLoopback } from "../access";
import { pruneOldUnlinkedObserved } from "../observed/store";
import { dataDir } from "../paths";
import { checkpointAllSqliteDbs } from "../system/selfHeal";

export interface SqliteDbStorageItem {
  name: string;
  label: string;
  mainBytes: number;
  walBytes: number;
  totalBytes: number;
  totalMb: number;
  status: "ok" | "warn" | "bloated";
  canCompact: boolean;
  canPruneObserved: boolean;
}

export interface SqliteStorageOverview {
  totalBytes: number;
  totalMb: number;
  bloatedCount: number;
  warnCount: number;
  dbs: SqliteDbStorageItem[];
  checkedAt: string;
}

export interface CompactDbResult {
  ok: boolean;
  dbName: string;
  beforeBytes: number;
  afterBytes: number;
  freedBytes: number;
  prunedRows: number;
  note: string;
}

const DB_LABELS: Record<string, string> = {
  "memory.db": "核心记忆与待办库（事实/情景/规则/待办）",
  "people.db": "人物关系与发言库",
  "entity-graph.db": "双时态实体知识图谱",
  "observed.db": "环境见闻与聊天片段库",
  "files.db": "本机文件正文与索引库",
  "screentime.db": "屏幕时间统计库",
  "worklog.db": "帮办与工具执行账本",
  "memes.db": "本地热梗与黑话库",
  "phone-notes.db": "跨端便签库",
  "rana-knowledge.db": "Rana 长期知识沉淀库",
  "rana-local.db": "Rana 本地收藏库",
  "state.db": "运行状态 KV 库",
};

const SAFE_DB_NAME_RE = /^[a-zA-Z0-9._-]{1,64}\.db$/;
const WARN_BYTES = 30 * 1024 * 1024;
const BLOATED_BYTES = 100 * 1024 * 1024;

function statBytes(p: string): number {
  try {
    return fs.existsSync(p) ? fs.statSync(p).size : 0;
  } catch {
    return 0;
  }
}

export function isSafeSqliteDbName(name: string): boolean {
  return SAFE_DB_NAME_RE.test(name) && !name.includes("..");
}

export function inspectSqliteStorage(customDataDir?: string): SqliteStorageOverview {
  const root = customDataDir ?? dataDir();
  const dbs: SqliteDbStorageItem[] = [];
  if (fs.existsSync(root)) {
    for (const entry of fs.readdirSync(root)) {
      if (!entry.endsWith(".db") || !isSafeSqliteDbName(entry)) continue;
      const full = path.join(root, entry);
      try {
        if (!fs.statSync(full).isFile()) continue;
      } catch { continue; }
      const mainBytes = statBytes(full);
      const walBytes = statBytes(`${full}-wal`) + statBytes(`${full}-shm`);
      const totalBytes = mainBytes + walBytes;
      const totalMb = Number((totalBytes / 1_048_576).toFixed(2));
      const status: SqliteDbStorageItem["status"] =
        totalBytes >= BLOATED_BYTES ? "bloated" : totalBytes >= WARN_BYTES ? "warn" : "ok";
      dbs.push({
        name: entry,
        label: DB_LABELS[entry] || entry,
        mainBytes,
        walBytes,
        totalBytes,
        totalMb,
        status,
        canCompact: totalBytes > 0,
        canPruneObserved: entry === "observed.db",
      });
    }
  }
  dbs.sort((a, b) => b.totalBytes - a.totalBytes);
  const totalBytes = dbs.reduce((acc, d) => acc + d.totalBytes, 0);
  return {
    totalBytes,
    totalMb: Number((totalBytes / 1_048_576).toFixed(2)),
    bloatedCount: dbs.filter((d) => d.status === "bloated").length,
    warnCount: dbs.filter((d) => d.status === "warn").length,
    dbs,
    checkedAt: new Date().toISOString(),
  };
}

export function compactSqliteDatabase(
  dbName: string,
  opts?: { customDataDir?: string; pruneObservedDays?: number },
): CompactDbResult {
  if (!isSafeSqliteDbName(dbName)) {
    return { ok: false, dbName, beforeBytes: 0, afterBytes: 0, freedBytes: 0, prunedRows: 0, note: "非法数据库文件名" };
  }
  const root = opts?.customDataDir ?? dataDir();
  const full = path.join(root, dbName);
  if (!fs.existsSync(full)) {
    return { ok: false, dbName, beforeBytes: 0, afterBytes: 0, freedBytes: 0, prunedRows: 0, note: `未找到 ${dbName}` };
  }

  const beforeBytes = statBytes(full) + statBytes(`${full}-wal`) + statBytes(`${full}-shm`);
  let prunedRows = 0;

  if (dbName === "observed.db" && !opts?.customDataDir && typeof opts?.pruneObservedDays === "number" && opts.pruneObservedDays >= 7) {
    try {
      for (let i = 0; i < 10; i++) {
        const n = pruneOldUnlinkedObserved(Math.round(opts.pruneObservedDays), Date.now(), 500);
        prunedRows += n;
        if (n < 500) break;
      }
    } catch {  }
  }

  try {
    const db = new Database(full, { timeout: 5000 });
    try {
      db.pragma("wal_checkpoint(TRUNCATE)");
      db.exec("VACUUM");
      db.pragma("wal_checkpoint(TRUNCATE)");
    } finally {
      db.close();
    }
  } catch (err) {
    return {
      ok: false,
      dbName,
      beforeBytes,
      afterBytes: statBytes(full) + statBytes(`${full}-wal`) + statBytes(`${full}-shm`),
      freedBytes: 0,
      prunedRows,
      note: `整理失败（库可能正被占用）：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const afterBytes = statBytes(full) + statBytes(`${full}-wal`) + statBytes(`${full}-shm`);
  const freedBytes = Math.max(0, beforeBytes - afterBytes);
  const freedMb = (freedBytes / 1_048_576).toFixed(2);
  const pruneTag = prunedRows > 0 ? `清理过期未关联见闻 ${prunedRows} 条，` : "";
  return {
    ok: true,
    dbName,
    beforeBytes,
    afterBytes,
    freedBytes,
    prunedRows,
    note: `${dbName} 整理完成（${pruneTag}回收 ${freedMb} MB，现 ${(afterBytes / 1_048_576).toFixed(2)} MB）`,
  };
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) {
    raw += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    if (raw.length > 16_384) break;
  }
  if (!raw.trim()) return {};
  try { return JSON.parse(raw) as Record<string, unknown>; } catch { return {}; }
}

export async function handleDbStorageHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const urlPath = (req.url || "").split("?")[0];
  if (urlPath !== "/api/system/db-storage" && urlPath !== "/api/system/db-storage/compact") return false;

  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return true; }
  if (!isLoopback(req.socket?.remoteAddress)) {
    res.writeHead(403, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "仅允许本机回环查看或整理数据库存储" }));
    return true;
  }

  const json = (status: number, body: unknown) => {
    res.writeHead(status, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };

  if (req.method === "GET" && urlPath === "/api/system/db-storage") {
    json(200, { ok: true, ...inspectSqliteStorage() });
    return true;
  }

  if (req.method === "POST" && urlPath === "/api/system/db-storage/compact") {
    const body = await readJsonBody(req);
    const dbName = typeof body.dbName === "string" ? body.dbName.trim() : "";
    if (!dbName) {
      const checked = checkpointAllSqliteDbs("TRUNCATE");
      json(200, {
        ok: true,
        note: `已完成全部 ${checked.length} 个打开数据库的 WAL 检查点冲刷`,
        storage: inspectSqliteStorage(),
      });
      return true;
    }
    const pruneDays = Number.isFinite(body.pruneObservedDays) ? Number(body.pruneObservedDays) : undefined;
    const resCompact = compactSqliteDatabase(dbName, { pruneObservedDays: pruneDays });
    json(resCompact.ok ? 200 : 400, { ...resCompact, storage: inspectSqliteStorage() });
    return true;
  }

  return false;
}
