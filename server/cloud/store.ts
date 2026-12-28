import Database from "better-sqlite3";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  CloudAskRecord,
  CloudMemoryKind,
  CloudMemoryRecord,
  CloudTodoRecord,
  CloudTodoState,
  CloudTurnRecord,
  CloudWorkJobRecord,
  CloudWorkJobStatus,
} from "../../shared/cloudProtocol";

const MAX_TURNS_KEEP = 80;
const MAX_NOTIFICATIONS_KEEP = 120;

export function tokenizeSearch(text: string): string[] {
  const s = String(text || "").toLowerCase();
  const out = new Set<string>();
  for (const m of s.matchAll(/[a-z0-9]{2,24}/g)) out.add(m[0]);
  for (const m of s.matchAll(/[\u4e00-\u9fff]+/g)) {
    const seg = m[0];
    if (seg.length === 1) out.add(seg);
    for (let i = 0; i < seg.length - 1; i++) out.add(seg.slice(i, i + 2));
  }
  return [...out];
}

export class CloudStore {
  readonly db: Database.Database;

  constructor(readonly dbPath: string) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("busy_timeout = 3000");
    this.db.pragma("synchronous = NORMAL");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cloud_todos (
        id TEXT PRIMARY KEY,
        external_key TEXT UNIQUE,
        what TEXT NOT NULL,
        due_at TEXT NOT NULL DEFAULT '',
        discharge TEXT NOT NULL DEFAULT 'anytime',
        lead_min INTEGER NOT NULL DEFAULT 15,
        state TEXT NOT NULL DEFAULT 'open',
        source TEXT NOT NULL DEFAULT 'cloud',
        reminded_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        origin TEXT NOT NULL DEFAULT 'cloud'
      );
      CREATE INDEX IF NOT EXISTS idx_cloud_todos_state ON cloud_todos(state, updated_at DESC);

      CREATE TABLE IF NOT EXISTS cloud_memory (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        tokens TEXT NOT NULL DEFAULT '',
        importance REAL NOT NULL DEFAULT 0.5,
        at_ms INTEGER NOT NULL,
        source TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_cloud_memory_kind ON cloud_memory(kind, at_ms DESC);

      CREATE VIRTUAL TABLE IF NOT EXISTS cloud_memory_fts USING fts5(
        id UNINDEXED,
        tokens
      );

      CREATE TABLE IF NOT EXISTS cloud_turns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        channel TEXT NOT NULL,
        at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cloud_work_queue (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        instruction TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        created_at INTEGER NOT NULL,
        claimed_at INTEGER,
        finished_at INTEGER,
        result_summary TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_cloud_work_status ON cloud_work_queue(status, created_at ASC);

      CREATE TABLE IF NOT EXISTS cloud_asks (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        due_at TEXT,
        source TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cloud_asks_status ON cloud_asks(status, created_at DESC);

      CREATE TABLE IF NOT EXISTS cloud_kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cloud_deliveries (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL DEFAULT 'inform',
        title TEXT NOT NULL,
        text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        sent_at INTEGER,
        receipt_at INTEGER,
        seen TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_cloud_deliveries_status ON cloud_deliveries(status, expires_at);
    `);
  }

  close(): void {
    this.db.close();
  }

  upsertTodo(input: {
    id?: string;
    externalKey?: string;
    what: string;
    dueAt?: string;
    discharge?: "at_time" | "anytime";
    leadMin?: number;
    state?: CloudTodoState;
    source?: string;
    remindedAt?: number;
    createdAt?: number;
    updatedAt?: number;
    origin?: "cloud" | "pc";
  }): CloudTodoRecord {
    const now = input.updatedAt ?? Date.now();
    const ext = input.externalKey?.trim() || undefined;
    let existing = ext
      ? (this.db.prepare("SELECT * FROM cloud_todos WHERE external_key = ?").get(ext) as Record<string, unknown> | undefined)
      : input.id
        ? (this.db.prepare("SELECT * FROM cloud_todos WHERE id = ?").get(input.id) as Record<string, unknown> | undefined)
        : undefined;
    if (!existing && ext?.startsWith("uuid:") && input.origin === "pc" && input.what.trim()) {
      const createdAt = input.createdAt ?? 0;
      const legacy = createdAt > 0
        ? (this.db.prepare(
            "SELECT * FROM cloud_todos WHERE external_key LIKE 'pc:todo:%' AND what = ? AND ABS(created_at - ?) <= 5000 ORDER BY updated_at DESC LIMIT 1",
          ).get(input.what.trim().slice(0, 160), createdAt) as Record<string, unknown> | undefined)
        : undefined;
      if (legacy) {
        this.db.prepare("UPDATE cloud_todos SET external_key = ? WHERE id = ?").run(ext, String(legacy.id));
        existing = { ...legacy, external_key: ext };
      }
    }

    if (existing) {
      const id = String(existing.id);
      const what = input.what.trim().slice(0, 160) || String(existing.what);
      const dueAt = input.dueAt !== undefined ? input.dueAt : String(existing.due_at ?? "");
      const discharge = input.discharge ?? (dueAt ? "at_time" : (existing.discharge as "at_time" | "anytime"));
      const leadMin = input.leadMin !== undefined ? Math.max(0, Math.min(240, Math.round(input.leadMin))) : Number(existing.lead_min ?? 15);
      const existingUpdated = Number(existing.updated_at) || 0;
      const existingReminded = existing.reminded_at ? Number(existing.reminded_at) : 0;
      const pollutedByReminder =
        existing.state === "open" &&
        existingReminded > 0 &&
        existingReminded === existingUpdated &&
        (input.state === "done" || input.state === "dropped");
      const state: CloudTodoState = (now >= existingUpdated || pollutedByReminder) && input.state
        ? input.state
        : (existing.state as CloudTodoState);
      const remindedAt = input.remindedAt ?? (dueAt === existing.due_at && existing.reminded_at ? Number(existing.reminded_at) : undefined);
      this.db.prepare(`
        UPDATE cloud_todos
        SET what = ?, due_at = ?, discharge = ?, lead_min = ?, state = ?, reminded_at = ?, updated_at = ?
        WHERE id = ?
      `).run(what, dueAt, discharge, leadMin, state, remindedAt ?? null, Math.max(now, existingUpdated), id);
      if (ext?.startsWith("uuid:") && input.origin === "pc" && (state === "done" || state === "dropped")) {
        const createdAt = input.createdAt ?? Number(existing.created_at) ?? 0;
        if (createdAt > 0) {
          this.db.prepare(
            "UPDATE cloud_todos SET state = ?, updated_at = ? WHERE id != ? AND external_key LIKE 'pc:todo:%' AND state = 'open' AND what = ? AND ABS(created_at - ?) <= 60000",
          ).run(state, Math.max(now, existingUpdated), id, what, createdAt);
        }
      }
      return this.getTodo(id)!;
    }

    const id = input.id?.trim() || `ct_${crypto.randomBytes(6).toString("hex")}`;
    const dueAt = String(input.dueAt ?? "").trim();
    const discharge = input.discharge ?? (dueAt ? "at_time" : "anytime");
    const leadMin = Math.max(0, Math.min(240, Math.round(input.leadMin ?? 15)));
    const state: CloudTodoState = input.state ?? "open";
    const createdAt = input.createdAt ?? now;
    const origin = input.origin ?? "cloud";
    this.db.prepare(`
      INSERT INTO cloud_todos (id, external_key, what, due_at, discharge, lead_min, state, source, reminded_at, created_at, updated_at, origin)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      ext ?? null,
      input.what.trim().slice(0, 160),
      dueAt,
      discharge,
      leadMin,
      state,
      String(input.source || "cloud").slice(0, 40),
      input.remindedAt ?? null,
      createdAt,
      now,
      origin,
    );
    return this.getTodo(id)!;
  }

  private mapTodo(r: Record<string, unknown>): CloudTodoRecord {
    return {
      id: String(r.id),
      ...(r.external_key ? { externalKey: String(r.external_key) } : {}),
      what: String(r.what),
      dueAt: String(r.due_at ?? ""),
      discharge: r.discharge === "at_time" ? "at_time" : "anytime",
      leadMin: Number(r.lead_min) || 0,
      state: (r.state === "done" || r.state === "dropped" ? r.state : "open"),
      source: String(r.source ?? ""),
      ...(r.reminded_at ? { remindedAt: Number(r.reminded_at) } : {}),
      createdAt: Number(r.created_at) || 0,
      updatedAt: Number(r.updated_at) || 0,
      origin: r.origin === "pc" ? "pc" : "cloud",
    };
  }

  getTodo(id: string): CloudTodoRecord | null {
    const r = this.db.prepare("SELECT * FROM cloud_todos WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.mapTodo(r) : null;
  }

  listTodos(limit = 200): CloudTodoRecord[] {
    const rows = this.db.prepare("SELECT * FROM cloud_todos ORDER BY updated_at DESC LIMIT ?").all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.mapTodo(r));
  }

  openTodos(limit = 100): CloudTodoRecord[] {
    const rows = this.db.prepare("SELECT * FROM cloud_todos WHERE state = 'open' ORDER BY CASE WHEN due_at = '' THEN 1 ELSE 0 END, due_at ASC, created_at DESC LIMIT ?").all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.mapTodo(r));
  }

  markTodoState(id: string, state: CloudTodoState, now = Date.now()): CloudTodoRecord | null {
    const info = this.db.prepare("UPDATE cloud_todos SET state = ?, updated_at = ? WHERE id = ?").run(state, now, id);
    return info.changes > 0 ? this.getTodo(id) : null;
  }

  markTodoReminded(id: string, now = Date.now()): boolean {
    const info = this.db.prepare("UPDATE cloud_todos SET reminded_at = ? WHERE id = ?").run(now, id);
    return info.changes > 0;
  }

  findOpenTodoByQuery(query: string): CloudTodoRecord | null {
    const qTokens = tokenizeSearch(query);
    if (!qTokens.length) return null;
    let best: CloudTodoRecord | null = null;
    let bestScore = 0;
    for (const t of this.openTodos(100)) {
      const tTokens = new Set(tokenizeSearch(t.what));
      let hit = 0;
      for (const tok of qTokens) if (tTokens.has(tok)) hit++;
      if (hit > bestScore) {
        bestScore = hit;
        best = t;
      }
    }
    return bestScore >= 1 ? best : null;
  }

  upsertMemory(rec: CloudMemoryRecord): void {
    const id = rec.id.trim();
    if (!id || !rec.content.trim()) return;
    const title = String(rec.title ?? "").trim().slice(0, 80);
    const content = rec.content.trim().slice(0, 600);
    const tokens = tokenizeSearch(`${title} ${content}`).join(" ");
    const importance = Math.max(0, Math.min(1, Number(rec.importance) || 0.5));
    const atMs = Number(rec.atMs) || Date.now();
    const tx = this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO cloud_memory (id, kind, title, content, tokens, importance, at_ms, source)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          kind = excluded.kind, title = excluded.title, content = excluded.content,
          tokens = excluded.tokens, importance = excluded.importance, at_ms = excluded.at_ms, source = excluded.source
      `).run(id, rec.kind, title, content, tokens, importance, atMs, String(rec.source ?? "").slice(0, 60));
      this.db.prepare("DELETE FROM cloud_memory_fts WHERE id = ?").run(id);
      if (tokens) this.db.prepare("INSERT INTO cloud_memory_fts (id, tokens) VALUES (?, ?)").run(id, tokens);
      if (rec.kind === "notification") {
        this.db.prepare(`
          DELETE FROM cloud_memory WHERE kind = 'notification' AND id NOT IN (
            SELECT id FROM cloud_memory WHERE kind = 'notification' ORDER BY at_ms DESC LIMIT ?
          )
        `).run(MAX_NOTIFICATIONS_KEEP);
      }
    });
    tx();
  }

  listMemoriesByKind(kind: CloudMemoryKind, limit = 50): CloudMemoryRecord[] {
    const rows = this.db.prepare("SELECT * FROM cloud_memory WHERE kind = ? ORDER BY at_ms DESC LIMIT ?").all(kind, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      kind: r.kind as CloudMemoryKind,
      title: String(r.title ?? ""),
      content: String(r.content ?? ""),
      importance: Number(r.importance) || 0.5,
      atMs: Number(r.at_ms) || 0,
      source: String(r.source ?? ""),
    }));
  }

  recallMemories(query: string, opts: { kinds?: CloudMemoryKind[]; limit?: number; now?: number } = {}): CloudMemoryRecord[] {
    const limit = opts.limit ?? 6;
    const now = opts.now ?? Date.now();
    const qToks = tokenizeSearch(query);
    if (!qToks.length) return [];

    const safeFts = qToks.slice(0, 12).map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ");
    let rows: Record<string, unknown>[] = [];
    if (safeFts) {
      try {
        rows = this.db.prepare(`
          SELECT m.* FROM cloud_memory_fts f
          JOIN cloud_memory m ON m.id = f.id
          WHERE cloud_memory_fts MATCH ?
          LIMIT 60
        `).all(safeFts) as Record<string, unknown>[];
      } catch {
        rows = [];
      }
    }
    const kindSet = opts.kinds ? new Set<string>(opts.kinds) : null;
    const qSet = new Set(qToks);
    const scored = rows
      .filter((r) => !kindSet || kindSet.has(String(r.kind)))
      .map((r) => {
        const toks = String(r.tokens ?? "").split(" ").filter(Boolean);
        let overlap = 0;
        for (const t of toks) if (qSet.has(t)) overlap++;
        const lex = overlap / Math.max(1, Math.min(qSet.size, 8));
        const ageDays = Math.max(0, (now - (Number(r.at_ms) || now)) / 86_400_000);
        const recency = Math.exp(-ageDays / 14);
        const imp = Number(r.importance) || 0.5;
        const score = lex * 0.6 + recency * 0.25 + imp * 0.15;
        const rec: CloudMemoryRecord = {
          id: String(r.id),
          kind: r.kind as CloudMemoryKind,
          title: String(r.title ?? ""),
          content: String(r.content ?? ""),
          importance: imp,
          atMs: Number(r.at_ms) || 0,
          source: String(r.source ?? ""),
        };
        return { rec, score };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
    return scored.map((s) => s.rec);
  }

  addTurn(role: "user" | "assistant", text: string, channel: CloudTurnRecord["channel"], atMs = Date.now()): CloudTurnRecord {
    const clean = text.trim().slice(0, 1200);
    const res = this.db.prepare("INSERT INTO cloud_turns (role, text, channel, at_ms) VALUES (?, ?, ?, ?)").run(role, clean, channel, atMs);
    this.db.prepare(`
      DELETE FROM cloud_turns WHERE id NOT IN (SELECT id FROM cloud_turns ORDER BY id DESC LIMIT ?)
    `).run(MAX_TURNS_KEEP);
    return { id: Number(res.lastInsertRowid), role, text: clean, channel, atMs };
  }

  recentTurns(limit = 14): CloudTurnRecord[] {
    const rows = this.db.prepare("SELECT * FROM cloud_turns ORDER BY id DESC LIMIT ?").all(limit) as Record<string, unknown>[];
    return rows.reverse().map((r) => ({
      id: Number(r.id),
      role: r.role === "assistant" ? "assistant" : "user",
      text: String(r.text ?? ""),
      channel: (r.channel === "phone_voice" || r.channel === "pc" ? r.channel : "phone_text"),
      atMs: Number(r.at_ms) || 0,
    }));
  }

  enqueueWorkJob(title: string, instruction: string, now = Date.now()): CloudWorkJobRecord {
    const id = `cw_${crypto.randomBytes(6).toString("hex")}`;
    const t = title.trim().slice(0, 80);
    const ins = instruction.trim().slice(0, 1000);
    this.db.prepare(`
      INSERT INTO cloud_work_queue (id, title, instruction, status, created_at)
      VALUES (?, ?, ?, 'queued', ?)
    `).run(id, t, ins, now);
    return this.getWorkJob(id)!;
  }

  private mapWorkJob(r: Record<string, unknown>): CloudWorkJobRecord {
    return {
      id: String(r.id),
      title: String(r.title),
      instruction: String(r.instruction),
      status: r.status as CloudWorkJobStatus,
      createdAt: Number(r.created_at) || 0,
      ...(r.claimed_at ? { claimedAt: Number(r.claimed_at) } : {}),
      ...(r.finished_at ? { finishedAt: Number(r.finished_at) } : {}),
      ...(r.result_summary ? { resultSummary: String(r.result_summary) } : {}),
    };
  }

  getWorkJob(id: string): CloudWorkJobRecord | null {
    const r = this.db.prepare("SELECT * FROM cloud_work_queue WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.mapWorkJob(r) : null;
  }

  listWorkJobs(limit = 30): CloudWorkJobRecord[] {
    const rows = this.db.prepare("SELECT * FROM cloud_work_queue ORDER BY created_at DESC LIMIT ?").all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.mapWorkJob(r));
  }

  queuedWorkJobs(limit = 20): CloudWorkJobRecord[] {
    const rows = this.db.prepare("SELECT * FROM cloud_work_queue WHERE status = 'queued' ORDER BY created_at ASC LIMIT ?").all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.mapWorkJob(r));
  }

  claimWorkJob(id: string, now = Date.now()): CloudWorkJobRecord | null {
    const info = this.db.prepare("UPDATE cloud_work_queue SET status = 'claimed', claimed_at = ? WHERE id = ? AND status = 'queued'").run(now, id);
    return info.changes > 0 ? this.getWorkJob(id) : null;
  }

  finishWorkJob(id: string, ok: boolean, summary: string, now = Date.now()): CloudWorkJobRecord | null {
    const info = this.db.prepare(`
      UPDATE cloud_work_queue SET status = ?, finished_at = ?, result_summary = ? WHERE id = ?
    `).run(ok ? "done" : "failed", now, summary.trim().slice(0, 400), id);
    return info.changes > 0 ? this.getWorkJob(id) : null;
  }

  upsertAsk(ask: Omit<CloudAskRecord, "status"> & { status?: CloudAskRecord["status"] }): CloudAskRecord {
    const status = ask.status ?? "open";
    this.db.prepare(`
      INSERT INTO cloud_asks (id, kind, title, detail, due_at, source, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title, detail = excluded.detail, due_at = excluded.due_at
    `).run(ask.id, ask.kind, ask.title.slice(0, 120), ask.detail.slice(0, 300), ask.dueAt ?? null, ask.source.slice(0, 60), status, ask.createdAt);
    return this.getAsk(ask.id)!;
  }

  private mapAsk(r: Record<string, unknown>): CloudAskRecord {
    return {
      id: String(r.id),
      kind: r.kind as CloudAskRecord["kind"],
      title: String(r.title),
      detail: String(r.detail ?? ""),
      ...(r.due_at ? { dueAt: String(r.due_at) } : {}),
      source: String(r.source ?? ""),
      status: r.status as CloudAskRecord["status"],
      createdAt: Number(r.created_at) || 0,
    };
  }

  getAsk(id: string): CloudAskRecord | null {
    const r = this.db.prepare("SELECT * FROM cloud_asks WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.mapAsk(r) : null;
  }

  openAsks(limit = 30): CloudAskRecord[] {
    const rows = this.db.prepare("SELECT * FROM cloud_asks WHERE status = 'open' ORDER BY created_at DESC LIMIT ?").all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.mapAsk(r));
  }

  resolveAsk(id: string, accepted: boolean): CloudAskRecord | null {
    const info = this.db.prepare("UPDATE cloud_asks SET status = ? WHERE id = ? AND status = 'open'").run(accepted ? "accepted" : "dismissed", id);
    return info.changes > 0 ? this.getAsk(id) : null;
  }

  getKv(key: string): string | null {
    const r = this.db.prepare("SELECT value FROM cloud_kv WHERE key = ?").get(key) as { value: string } | undefined;
    return r ? r.value : null;
  }

  setKv(key: string, value: string, now = Date.now()): void {
    this.db.prepare(`
      INSERT INTO cloud_kv (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(key, value, now);
  }

  getJsonKv<T>(key: string, fallback: T): T {
    const raw = this.getKv(key);
    if (!raw) return fallback;
    try { return JSON.parse(raw) as T; } catch { return fallback; }
  }

  setJsonKv(key: string, value: unknown, now = Date.now()): void {
    this.setKv(key, JSON.stringify(value), now);
  }

  enqueueDelivery(
    d: { id: string; kind?: string; title: string; text: string; expiresAt?: number },
    now = Date.now(),
  ): void {
    const exp = d.expiresAt ?? now + 6 * 3_600_000;
    this.db.prepare(`
      INSERT INTO cloud_deliveries (id, kind, title, text, status, created_at, expires_at)
      VALUES (?, ?, ?, ?, 'queued', ?, ?)
      ON CONFLICT(id) DO NOTHING
    `).run(d.id, d.kind ?? "inform", d.title.slice(0, 80), d.text.slice(0, 600), now, exp);
  }

  markDeliverySent(id: string, note = "", now = Date.now()): void {
    this.db.prepare(`
      UPDATE cloud_deliveries SET status = 'sent', sent_at = ?, note = ?
      WHERE id = ? AND status != 'acked'
    `).run(now, note.slice(0, 120), id);
  }

  markDeliveryReceipt(id: string, seen = "", now = Date.now()): void {
    this.db.prepare(`
      UPDATE cloud_deliveries SET status = 'acked', receipt_at = ?, seen = ?
      WHERE id = ?
    `).run(now, seen.slice(0, 120), id);
  }

  deliverySummary(): { queued: number; sent: number; acked: number } {
    const rows = this.db.prepare("SELECT status, COUNT(*) AS c FROM cloud_deliveries GROUP BY status").all() as { status: string; c: number }[];
    const out = { queued: 0, sent: 0, acked: 0 };
    for (const r of rows) {
      if (r.status === "queued") out.queued = r.c;
      else if (r.status === "sent") out.sent = r.c;
      else if (r.status === "acked") out.acked = r.c;
    }
    return out;
  }

  pendingCatchupDeliveries(now = Date.now(), limit = 20): { id: string; kind: string; title: string; text: string; lateMin: number; lateText: string }[] {
    this.db.prepare("DELETE FROM cloud_deliveries WHERE created_at < ?").run(now - 7 * 86_400_000);
    const rows = this.db.prepare(`
      SELECT id, kind, title, text, created_at FROM cloud_deliveries
      WHERE status = 'queued' AND expires_at > ?
      ORDER BY created_at ASC LIMIT ?
    `).all(now, limit) as { id: string; kind: string; title: string; text: string; created_at: number }[];
    return rows.map((r) => {
      const lateMin = Math.max(0, Math.round((now - r.created_at) / 60_000));
      const lateText = lateMin >= 60 ? `迟了 ${Math.floor(lateMin / 60)} 小时 ${lateMin % 60} 分钟` : lateMin > 0 ? `迟了 ${lateMin} 分钟` : "准点";
      return { id: r.id, kind: r.kind, title: r.title, text: r.text, lateMin, lateText };
    });
  }
}
