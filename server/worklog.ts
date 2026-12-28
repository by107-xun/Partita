import { dataPath } from "./paths";
import Database from "better-sqlite3";
import type { WorkTask } from "../shared/protocol";

function defaultDbPath(): string {
  return process.env.SOUL_WORKLOG_DB || dataPath("worklog.db");
}

const MAX_ARG = 200;
const MAX_RESULT = 500;
const MAX_NOTE = 300;
const KEEP_DAYS = 90;

let db: Database.Database | null = null;

export type ToolFeedback = "" | "good" | "bad";

export interface ToolRunInput {
  tool: string;
  arg?: string;
  ok: boolean;
  ms?: number;
  result?: string;
  note?: string;
  source?: string;
  taskId?: string;
  at?: number;
}

export interface ToolRun {
  id: number;
  tool: string;
  arg: string;
  ok: boolean;
  ms: number;
  result: string;
  note: string;
  source: string;
  taskId: string;
  feedback: ToolFeedback;
  at: number;
}

export interface ToolStats {
  tool: string;
  runs: number;
  ok: number;
  fail: number;
  good: number;
  bad: number;
  lastAt: number;
  lastFailAt: number;
  lastFailNote: string;
}

function cut(s: unknown, max: number): string {
  return String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function ensureWorkTaskProviderColumns(): void {
  if (!db) return;
  const columns = new Set(
    (db.prepare("PRAGMA table_info(work_tasks)").all() as Array<{ name: string }>).map((row) => row.name),
  );
  const additions = [
    ["provider", "TEXT NOT NULL DEFAULT 'local'"],
    ["request_id", "TEXT NOT NULL DEFAULT ''"],
    ["conversation_id", "TEXT NOT NULL DEFAULT ''"],
    ["external_task_id", "TEXT NOT NULL DEFAULT ''"],
    ["external_state", "TEXT NOT NULL DEFAULT ''"],
    ["external_task_code", "TEXT NOT NULL DEFAULT ''"],
    ["agent", "TEXT NOT NULL DEFAULT ''"],
    ["route_id", "TEXT NOT NULL DEFAULT ''"],
    ["target", "TEXT NOT NULL DEFAULT ''"],
    ["cwd", "TEXT NOT NULL DEFAULT ''"],
  ] as const;
  for (const [name, definition] of additions) {
    if (!columns.has(name)) db.exec(`ALTER TABLE work_tasks ADD COLUMN ${name} ${definition}`);
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_work_tasks_external ON work_tasks(provider, external_task_id)");
}

function ensureOwnJobColumns(): void {
  if (!db) return;
  const columns = new Set(
    (db.prepare("PRAGMA table_info(own_jobs)").all() as Array<{ name: string }>).map((row) => row.name),
  );
  if (!columns.has("touched")) db.exec("ALTER TABLE own_jobs ADD COLUMN touched INTEGER NOT NULL DEFAULT 1");
}

export function initWorklog(dbPath = defaultDbPath()): void {
  db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 3000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS tool_runs (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      tool     TEXT    NOT NULL,
      arg      TEXT    NOT NULL DEFAULT '',
      ok       INTEGER NOT NULL,
      ms       INTEGER NOT NULL DEFAULT 0,
      result   TEXT    NOT NULL DEFAULT '',
      note     TEXT    NOT NULL DEFAULT '',
      source   TEXT    NOT NULL DEFAULT '',
      task_id  TEXT    NOT NULL DEFAULT '',
      feedback TEXT    NOT NULL DEFAULT '',
      at       INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tool_runs_tool ON tool_runs(tool, at DESC);
    CREATE INDEX IF NOT EXISTS idx_tool_runs_at   ON tool_runs(at DESC);
    CREATE INDEX IF NOT EXISTS idx_tool_runs_task ON tool_runs(task_id);

    CREATE TABLE IF NOT EXISTS work_tasks (
      id         INTEGER PRIMARY KEY,
      skill_id   TEXT    NOT NULL DEFAULT '',
      skill_name TEXT    NOT NULL DEFAULT '',
      kind       TEXT    NOT NULL DEFAULT 'command',
      input      TEXT    NOT NULL DEFAULT '',
      status     TEXT    NOT NULL DEFAULT 'running',
      output     TEXT    NOT NULL DEFAULT '',
      started_at TEXT    NOT NULL DEFAULT '',
      ended_at   TEXT    NOT NULL DEFAULT '',
      source     TEXT    NOT NULL DEFAULT 'chat',
      provider   TEXT    NOT NULL DEFAULT 'local',
      request_id TEXT    NOT NULL DEFAULT '',
      conversation_id TEXT NOT NULL DEFAULT '',
      external_task_id   TEXT NOT NULL DEFAULT '',
      external_state     TEXT NOT NULL DEFAULT '',
      external_task_code TEXT NOT NULL DEFAULT '',
      agent      TEXT    NOT NULL DEFAULT '',
      route_id   TEXT    NOT NULL DEFAULT '',
      target     TEXT    NOT NULL DEFAULT '',
      cwd        TEXT    NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_work_tasks_started ON work_tasks(started_at DESC);





















    CREATE TABLE IF NOT EXISTS own_jobs (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      goal    TEXT    NOT NULL,
      ok      INTEGER NOT NULL,
      touched INTEGER NOT NULL DEFAULT 1,
      at      INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_own_jobs_at ON own_jobs(at DESC, id DESC);

    CREATE TABLE IF NOT EXISTS capability_lore (
      id     INTEGER PRIMARY KEY AUTOINCREMENT,
      cap_id TEXT    NOT NULL,
      note   TEXT    NOT NULL,
      hits   INTEGER NOT NULL DEFAULT 1,   -- 被再次印证过几次：反复撞上的更可信，排前面
      at     INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_lore_cap ON capability_lore(cap_id, hits DESC, at DESC, id DESC);
  `);
  ensureWorkTaskProviderColumns();
  ensureOwnJobColumns();
  pruneWorklog();
  if (dbPath !== ":memory:") console.log("[做事记忆] 已打开（worklog.db）");
}

export function logToolRun(input: ToolRunInput): number {
  if (!db) return 0;
  try {
    const r = db.prepare(
      `INSERT INTO tool_runs (tool, arg, ok, ms, result, note, source, task_id, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      cut(input.tool, 40), cut(input.arg, MAX_ARG), input.ok ? 1 : 0,
      Math.max(0, Math.round(input.ms ?? 0)),
      cut(input.result, MAX_RESULT), cut(input.note, MAX_NOTE),
      cut(input.source, 20), cut(input.taskId, 40),
      Number.isFinite(input.at) ? Math.round(input.at as number) : Date.now(),
    );
    return Number(r.lastInsertRowid);
  } catch (e) {
    console.warn("[做事记忆] 记一笔失败（忽略）：", e instanceof Error ? e.message : e);
    return 0;
  }
}

export function amendToolRun(id: number, ok: boolean, note = ""): void {
  if (!db || !id) return;
  try {
    db.prepare(`UPDATE tool_runs SET ok = ?, note = ? WHERE id = ?`).run(ok ? 1 : 0, cut(note, MAX_NOTE), id);
  } catch {  }
}

export function setToolFeedback(id: number, feedback: ToolFeedback): void {
  if (!db || !id) return;
  const v: ToolFeedback = feedback === "good" || feedback === "bad" ? feedback : "";
  db.prepare(`UPDATE tool_runs SET feedback = ? WHERE id = ?`).run(v, id);
}

function toRun(r: Record<string, unknown>): ToolRun {
  return {
    id: Number(r.id), tool: String(r.tool), arg: String(r.arg),
    ok: Number(r.ok) === 1, ms: Number(r.ms),
    result: String(r.result), note: String(r.note),
    source: String(r.source), taskId: String(r.task_id),
    feedback: String(r.feedback) as ToolFeedback, at: Number(r.at),
  };
}

export function recentToolRuns(limit = 50, tool = ""): ToolRun[] {
  if (!db) return [];
  const n = Math.max(1, Math.min(500, Math.round(limit)));
  const rows = tool
    ? db.prepare(`SELECT * FROM tool_runs WHERE tool = ? ORDER BY at DESC LIMIT ?`).all(tool, n)
    : db.prepare(`SELECT * FROM tool_runs ORDER BY at DESC LIMIT ?`).all(n);
  return (rows as Record<string, unknown>[]).map(toRun);
}

export function toolStats(tool: string, days = 30, arg = ""): ToolStats {
  const empty: ToolStats = { tool, runs: 0, ok: 0, fail: 0, good: 0, bad: 0, lastAt: 0, lastFailAt: 0, lastFailNote: "" };
  if (!db) return empty;
  const since = Date.now() - Math.max(1, days) * 86400_000;
  const where = arg ? `tool = ? AND at >= ? AND arg = ?` : `tool = ? AND at >= ?`;
  const args: unknown[] = arg ? [tool, since, cut(arg, MAX_ARG)] : [tool, since];
  const agg = db.prepare(
    `SELECT COUNT(*) AS runs,
            SUM(ok) AS ok,
            SUM(CASE WHEN feedback = 'good' THEN 1 ELSE 0 END) AS good,
            SUM(CASE WHEN feedback = 'bad'  THEN 1 ELSE 0 END) AS bad,
            MAX(at) AS lastAt
       FROM tool_runs WHERE ${where}`,
  ).get(...args) as Record<string, unknown>;
  const runs = Number(agg?.runs ?? 0);
  if (!runs) return empty;
  const okCount = Number(agg?.ok ?? 0);
  const lastFail = db.prepare(
    `SELECT at, note FROM tool_runs WHERE ${where} AND ok = 0 ORDER BY at DESC LIMIT 1`,
  ).get(...args) as Record<string, unknown> | undefined;
  return {
    tool, runs, ok: okCount, fail: runs - okCount,
    good: Number(agg?.good ?? 0), bad: Number(agg?.bad ?? 0),
    lastAt: Number(agg?.lastAt ?? 0),
    lastFailAt: Number(lastFail?.at ?? 0),
    lastFailNote: String(lastFail?.note ?? ""),
  };
}

export function countRunsSince(sinceMs: number, tools: readonly string[]): number {
  if (!db || !tools.length) return 0;
  const marks = tools.map(() => "?").join(",");
  const row = db.prepare(
    `SELECT COUNT(*) AS n FROM tool_runs WHERE at >= ? AND tool IN (${marks})`,
  ).get(Math.max(0, Math.round(sinceMs)), ...tools) as { n?: number } | undefined;
  return Number(row?.n ?? 0);
}

export const RETRY_WINDOW_MS = 6 * 3600_000;

export interface OwnJob { goal: string; ok: boolean; touched: boolean; at: number }

export function noteOwnJob(goal: string, ok: boolean, touched = true, at = Date.now()): void {
  const g = String(goal || "").trim().slice(0, 300);
  if (!db || !g) return;
  db.prepare("INSERT INTO own_jobs (goal, ok, touched, at) VALUES (?,?,?,?)")
    .run(g, ok ? 1 : 0, touched ? 1 : 0, at);
}

export function recentOwnJobs(windowMs: number, now = Date.now(), limit = 8): OwnJob[] {
  if (!db) return [];
  const rows = db.prepare(
    "SELECT goal, ok, touched, at FROM own_jobs WHERE at >= ? ORDER BY at DESC, id DESC LIMIT ?",
  ).all(now - Math.max(0, windowMs), limit) as { goal: string; ok: number; touched: number; at: number }[];
  return rows.map((r) => ({ goal: String(r.goal), ok: r.ok === 1, touched: r.touched !== 0, at: Number(r.at) }));
}

export function lastOwnJob(): OwnJob | null {
  if (!db) return null;
  const row = db.prepare("SELECT goal, ok, touched, at FROM own_jobs ORDER BY at DESC, id DESC LIMIT 1")
    .get() as { goal?: string; ok?: number; touched?: number; at?: number } | undefined;
  if (!row?.goal) return null;
  return { goal: String(row.goal), ok: row.ok === 1, touched: row.touched !== 0, at: Number(row.at ?? 0) };
}

export interface LastWorkRun { taskId: string; ok: boolean; at: number }

export function lastWorkRun(): LastWorkRun | null {
  if (!db) return null;
  const row = db.prepare(
    `SELECT task_id, ok, at FROM tool_runs
      WHERE arg LIKE '%·结果' AND task_id <> ''
      ORDER BY at DESC, id DESC LIMIT 1`,
  ).get() as { task_id?: string; ok?: number; at?: number } | undefined;
  if (!row?.task_id) return null;
  return { taskId: String(row.task_id), ok: row.ok === 1, at: Number(row.at ?? 0) };
}

export function lastUnfinishedTaskId(withinMs = RETRY_WINDOW_MS): string {
  const r = lastWorkRun();
  if (!r || r.ok) return "";
  return Date.now() - r.at <= Math.max(0, withinMs) ? r.taskId : "";
}

export function worklogDb(): Database.Database | null { return db; }

export function pruneWorklog(keepDays = KEEP_DAYS): number {
  if (!db) return 0;
  const now = Date.now();
  const r = db.prepare(`DELETE FROM tool_runs WHERE at < ?`).run(now - Math.max(1, keepDays) * 86400_000);
  const rOwn = db.prepare(`DELETE FROM own_jobs WHERE at < ?`).run(now - Math.max(180, keepDays) * 86400_000);
  return r.changes + rOwn.changes;
}

export interface LoreNote { id: number; capId: string; note: string; hits: number; at: number }

export const LORE_PER_CAP = 6;

export function addLore(capId: string, note: string): void {
  if (!db) return;
  const text = (note || "").trim().slice(0, 200);
  if (!text || !capId) return;
  const rows = db.prepare(`SELECT id, note FROM capability_lore WHERE cap_id = ?`).all(capId) as { id: number; note: string }[];
  const same = rows.find((r) => similarEnough(r.note, text));
  if (same) {
    db.prepare(`UPDATE capability_lore SET hits = hits + 1, at = ? WHERE id = ?`).run(Date.now(), same.id);
    return;
  }
  db.prepare(`INSERT INTO capability_lore (cap_id, note, hits, at) VALUES (?, ?, 1, ?)`).run(capId, text, Date.now());
  db.prepare(
    `DELETE FROM capability_lore WHERE cap_id = ? AND id NOT IN
       (SELECT id FROM capability_lore WHERE cap_id = ? ORDER BY hits DESC, at DESC, id DESC LIMIT ?)`,
  ).run(capId, capId, LORE_PER_CAP);
}

const PUNCT = /[\s，。、；：,.;:!?！？"'「」『』()（）]/g;

export function similarEnough(a: string, b: string): boolean {
  const A = bigrams(a), B = bigrams(b);
  if (!A.size || !B.size) return false;
  let both = 0;
  for (const g of A) if (B.has(g)) both++;
  return both / (A.size + B.size - both) >= 0.75;
}

function bigrams(x: string): Set<string> {
  const s = x.replace(PUNCT, "");
  const out = new Set<string>();
  if (s.length < 2) { if (s) out.add(s); return out; }
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

export function bumpLore(id: number): void {
  db?.prepare(`UPDATE capability_lore SET hits = hits + 1, at = ? WHERE id = ?`).run(Date.now(), id);
}

export function loreFor(capId: string): LoreNote[] {
  if (!db) return [];
  const rows = db.prepare(
    `SELECT id, cap_id, note, hits, at FROM capability_lore WHERE cap_id = ? ORDER BY hits DESC, at DESC, id DESC LIMIT ?`,
  ).all(capId, LORE_PER_CAP) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: Number(r.id), capId: String(r.cap_id), note: String(r.note),
    hits: Number(r.hits), at: Number(r.at),
  }));
}

export function loreLine(capId: string): string {
  const notes = loreFor(capId);
  return notes.length ? notes.map((n) => n.note).join("；") : "";
}

export function allLore(limit = 200): LoreNote[] {
  if (!db) return [];
  const rows = db.prepare(
    `SELECT id, cap_id, note, hits, at FROM capability_lore ORDER BY hits DESC, at DESC, id DESC LIMIT ?`,
  ).all(Math.max(1, Math.min(500, limit))) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: Number(r.id), capId: String(r.cap_id), note: String(r.note),
    hits: Number(r.hits), at: Number(r.at),
  }));
}

export function removeLore(id: number): void {
  db?.prepare(`DELETE FROM capability_lore WHERE id = ?`).run(id);
}

export function closeWorklog(): void {
  db?.close();
  db = null;
}

function toTask(r: Record<string, unknown>): WorkTask {
  return {
    id: Number(r.id), skillId: String(r.skill_id), skillName: String(r.skill_name),
    kind: String(r.kind) as WorkTask["kind"], input: String(r.input),
    status: String(r.status) as WorkTask["status"], output: String(r.output),
    startedAt: String(r.started_at), endedAt: String(r.ended_at),
    source: String(r.source) as WorkTask["source"],
    provider: String(r.provider || "local") as WorkTask["provider"],
    requestId: String(r.request_id || "") || undefined,
    conversationId: String(r.conversation_id || "") || undefined,
    externalTaskId: String(r.external_task_id || "") || undefined,
    externalState: String(r.external_state || "") || undefined,
    externalTaskCode: String(r.external_task_code || "") || undefined,
    agent: String(r.agent || "") || undefined,
    routeId: String(r.route_id || "") || undefined,
    target: String(r.target || "") || undefined,
    cwd: String(r.cwd || "") || undefined,
  };
}

export function saveWorkTask(t: WorkTask): void {
  if (!db) return;
  try {
    db.prepare(
      `INSERT INTO work_tasks (
         id, skill_id, skill_name, kind, input, status, output, started_at, ended_at, source,
         provider, request_id, conversation_id, external_task_id, external_state, external_task_code, agent, route_id, target, cwd, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         status = excluded.status, output = excluded.output,
         ended_at = excluded.ended_at, provider = excluded.provider,
         request_id = excluded.request_id, conversation_id = excluded.conversation_id,
         external_task_id = excluded.external_task_id,
         external_state = excluded.external_state, external_task_code = excluded.external_task_code,
         agent = excluded.agent, route_id = excluded.route_id, target = excluded.target,
         cwd = CASE WHEN excluded.cwd <> '' THEN excluded.cwd ELSE work_tasks.cwd END,
         updated_at = excluded.updated_at`,
    ).run(
      t.id, t.skillId, cut(t.skillName, 40), t.kind, cut(t.input, 500),
      t.status, String(t.output ?? "").slice(-4000),
      t.startedAt, t.endedAt, t.source,
      t.provider ?? "local", cut(t.requestId, 128), cut(t.conversationId, 128), cut(t.externalTaskId, 200),
      cut(t.externalState, 80), cut(t.externalTaskCode, 40), cut(t.agent, 80),
      cut(t.routeId, 80), cut(t.target, 200), cut(t.cwd, 400), Date.now(),
    );
  } catch (e) {
    console.warn("[做事记忆] 任务落盘失败（忽略）：", e instanceof Error ? e.message : e);
  }
}

export function loadWorkTasks(limit = 30): WorkTask[] {
  if (!db) return [];
  const rows = db.prepare(
    `SELECT * FROM work_tasks ORDER BY started_at DESC LIMIT ?`,
  ).all(Math.max(1, Math.min(200, Math.round(limit))));
  return (rows as Record<string, unknown>[]).map(toTask);
}

export function maxWorkTaskId(): number {
  if (!db) return 0;
  const r = db.prepare(`SELECT MAX(id) AS m FROM work_tasks`).get() as Record<string, unknown>;
  return Number(r?.m ?? 0);
}

export function failStaleWorkTasks(note: string): number {
  if (!db) return 0;
  const now = new Date().toISOString();
  const r = db.prepare(
    `UPDATE work_tasks
        SET status = 'failed',
            ended_at = ?,
            output = CASE WHEN output = '' THEN ? ELSE output || char(10) || ? END,
            updated_at = ?
      WHERE status = 'running' AND COALESCE(provider, 'local') = 'local'`,
  ).run(now, note, note, Date.now());
  return r.changes;
}

export function pruneWorkTasks(keep = 200): number {
  if (!db) return 0;
  const r = db.prepare(
    `DELETE FROM work_tasks WHERE id NOT IN (SELECT id FROM work_tasks ORDER BY started_at DESC LIMIT ?)`,
  ).run(Math.max(1, Math.round(keep)));
  return r.changes;
}
