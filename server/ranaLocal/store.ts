import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import type { RanaResult } from "../cloud/rana";
import { dataPath } from "../paths";
import { filterSecrets } from "../secretFilter";

export interface BuiltinRanaItemInput {
  id: string;
  platform: "bilibili" | "douyin" | "wechat" | string;
  kind?: string;
  externalId?: string;
  url?: string;
  title: string;
  author?: string;
  folderName?: string;
  tags?: string[];
  rawText?: string;
  noteMarkdown?: string;
  noteStatus?: "pending" | "ready" | "local";
  favTimeSec?: number;
  firstSeenSec?: number;
}

export interface BuiltinRanaStoredItem {
  id: string;
  platform: string;
  kind: string;
  externalId: string;
  url: string;
  title: string;
  author: string;
  folderName: string;
  tags: string[];
  rawText: string;
  noteMarkdown: string;
  noteStatus: string;
  favTime: number;
  firstSeen: number;
  updatedAt: number;
}

export interface BuiltinRanaDigestInput {
  date: string;
  title: string;
  summary: string;
  content: string;
  topics?: string[];
  itemCount?: number;
  createdAt?: number;
}

export interface BuiltinRanaStatsView {
  totalItems: number;
  bilibiliCount: number;
  douyinCount: number;
  otherCount: number;
  notedCount: number;
  digestCount: number;
  lastSyncAt: number;
  lastError: string;
}

const MAX_ITEMS = 5000;
const MAX_DIGESTS = 90;
const MAX_RAW_CHARS = 12_000;
const MAX_NOTE_CHARS = 8_000;

let db: Database.Database | null = null;
let customDbPathOverride: string | null = null;

export function _setBuiltinRanaDbForTest(dbPath: string | null): void {
  closeBuiltinRanaStore();
  customDbPathOverride = dbPath;
}

export function closeBuiltinRanaStore(): void {
  if (db) {
    try { db.close(); } catch {  }
    db = null;
  }
}

function openSchema(d: Database.Database): void {
  d.pragma("journal_mode = WAL");
  d.pragma("busy_timeout = 3000");
  d.exec(`
    CREATE TABLE IF NOT EXISTS rana_items (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'video',
      external_id TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT '',
      folder_name TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      raw_text TEXT NOT NULL DEFAULT '',
      note_markdown TEXT NOT NULL DEFAULT '',
      note_status TEXT NOT NULL DEFAULT 'pending',
      fav_time INTEGER NOT NULL DEFAULT 0,
      first_seen INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_builtin_rana_platform ON rana_items(platform, fav_time DESC);
    CREATE INDEX IF NOT EXISTS idx_builtin_rana_time ON rana_items(fav_time DESC, first_seen DESC);
    CREATE INDEX IF NOT EXISTS idx_builtin_rana_note_status ON rana_items(note_status);

    CREATE VIRTUAL TABLE IF NOT EXISTS rana_items_fts USING fts5(
      item_id UNINDEXED,
      title,
      author,
      tags_text,
      raw_text,
      note_markdown
    );

    CREATE TABLE IF NOT EXISTS rana_digests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      content TEXT NOT NULL,
      topics_json TEXT NOT NULL DEFAULT '[]',
      item_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_builtin_rana_digests_date ON rana_digests(date DESC);

    CREATE TABLE IF NOT EXISTS rana_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
}

export function initBuiltinRanaStore(opts?: { dbPath?: string }): Database.Database | null {
  const target = opts?.dbPath ?? customDbPathOverride ?? dataPath("rana-local.db");
  if (db && !opts?.dbPath) return db;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (db) {
      try { db.close(); } catch {  }
      db = null;
    }
    const opened = new Database(target);
    openSchema(opened);
    db = opened;
    return db;
  } catch (e) {
    console.warn("[内置Rana] SQLite 初始化失败：", e instanceof Error ? e.message : e);
    return null;
  }
}

function ensureDb(): Database.Database | null {
  return db ?? initBuiltinRanaStore();
}

export function setBuiltinRanaMeta(key: string, value: string): void {
  const d = ensureDb();
  if (!d) return;
  d.prepare("INSERT OR REPLACE INTO rana_meta (key, value) VALUES (?, ?)").run(key, value);
}

export function getBuiltinRanaMeta(key: string): string {
  const d = ensureDb();
  if (!d) return "";
  const row = d.prepare("SELECT value FROM rana_meta WHERE key = ?").get(key) as { value?: string } | undefined;
  return row?.value ?? "";
}

function cleanStr(raw: unknown, maxLen: number): string {
  return filterSecrets(String(raw ?? "")).replace(/\r\n/g, "\n").trim().slice(0, maxLen);
}

function parseTags(json: unknown): string[] {
  if (typeof json !== "string" || !json.trim()) return [];
  try {
    const arr = JSON.parse(json);
    return Array.isArray(arr) ? arr.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 16) : [];
  } catch {
    return [];
  }
}

function rowToItem(r: Record<string, unknown>): BuiltinRanaStoredItem {
  return {
    id: String(r.id),
    platform: String(r.platform ?? ""),
    kind: String(r.kind ?? "video"),
    externalId: String(r.external_id ?? ""),
    url: String(r.url ?? ""),
    title: String(r.title ?? ""),
    author: String(r.author ?? ""),
    folderName: String(r.folder_name ?? ""),
    tags: parseTags(r.tags_json),
    rawText: String(r.raw_text ?? ""),
    noteMarkdown: String(r.note_markdown ?? ""),
    noteStatus: String(r.note_status ?? "pending"),
    favTime: Number(r.fav_time) || 0,
    firstSeen: Number(r.first_seen) || 0,
    updatedAt: Number(r.updated_at) || 0,
  };
}

function syncFtsRow(d: Database.Database, item: BuiltinRanaStoredItem): void {
  d.prepare("DELETE FROM rana_items_fts WHERE item_id = ?").run(item.id);
  d.prepare(
    "INSERT INTO rana_items_fts (item_id, title, author, tags_text, raw_text, note_markdown) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(item.id, item.title, item.author, item.tags.join(" "), item.rawText.slice(0, 4000), item.noteMarkdown.slice(0, 4000));
}

export function upsertBuiltinRanaItem(input: BuiltinRanaItemInput, nowMs = Date.now()): "inserted" | "updated" | "unchanged" {
  const d = ensureDb();
  if (!d) return "unchanged";
  const id = cleanStr(input.id, 120);
  const title = cleanStr(input.title, 180);
  if (!id || !title) return "unchanged";

  const platform = cleanStr(input.platform || "other", 24).toLowerCase();
  const kind = cleanStr(input.kind || (platform === "bilibili" || platform === "douyin" ? "video" : "article"), 24);
  const externalId = cleanStr(input.externalId ?? "", 80);
  const url = cleanStr(input.url ?? "", 320);
  const author = cleanStr(input.author ?? "", 64);
  const folderName = cleanStr(input.folderName ?? "", 64);
  const tags = (input.tags ?? []).map((t) => cleanStr(t, 28)).filter(Boolean).slice(0, 12);
  const tagsJson = JSON.stringify(tags);
  const rawText = cleanStr(input.rawText ?? "", MAX_RAW_CHARS);
  const nowSec = Math.floor(nowMs / 1000);
  const favTime = input.favTimeSec && input.favTimeSec > 0 ? Math.floor(input.favTimeSec) : nowSec;
  const firstSeen = input.firstSeenSec && input.firstSeenSec > 0 ? Math.floor(input.firstSeenSec) : nowSec;

  const existing = d.prepare("SELECT * FROM rana_items WHERE id = ?").get(id) as Record<string, unknown> | undefined;
  if (existing) {
    const prev = rowToItem(existing);
    const nextNote = input.noteMarkdown !== undefined ? cleanStr(input.noteMarkdown, MAX_NOTE_CHARS) : prev.noteMarkdown;
    const nextStatus = input.noteStatus ?? (nextNote ? (prev.noteStatus === "pending" ? "local" : prev.noteStatus) : prev.noteStatus);
    const nextRaw = rawText || prev.rawText;
    const nextTags = tags.length ? tags : prev.tags;
    const nextTagsJson = JSON.stringify(nextTags);

    if (
      prev.title === title
      && prev.author === (author || prev.author)
      && prev.rawText === nextRaw
      && prev.noteMarkdown === nextNote
      && prev.noteStatus === nextStatus
      && prev.folderName === (folderName || prev.folderName)
    ) {
      return "unchanged";
    }

    const updated: BuiltinRanaStoredItem = {
      id,
      platform,
      kind,
      externalId: externalId || prev.externalId,
      url: url || prev.url,
      title,
      author: author || prev.author,
      folderName: folderName || prev.folderName,
      tags: nextTags,
      rawText: nextRaw,
      noteMarkdown: nextNote,
      noteStatus: nextStatus,
      favTime: Math.max(prev.favTime, favTime),
      firstSeen: prev.firstSeen || firstSeen,
      updatedAt: nowMs,
    };

    const tx = d.transaction(() => {
      d.prepare(`
        UPDATE rana_items
        SET platform = ?, kind = ?, external_id = ?, url = ?, title = ?, author = ?,
            folder_name = ?, tags_json = ?, raw_text = ?, note_markdown = ?, note_status = ?,
            fav_time = ?, updated_at = ?
        WHERE id = ?
      `).run(
        updated.platform,
        updated.kind,
        updated.externalId,
        updated.url,
        updated.title,
        updated.author,
        updated.folderName,
        nextTagsJson,
        updated.rawText,
        updated.noteMarkdown,
        updated.noteStatus,
        updated.favTime,
        updated.updatedAt,
        updated.id,
      );
      syncFtsRow(d, updated);
    });
    tx();
    return "updated";
  }

  const noteMarkdown = cleanStr(input.noteMarkdown ?? "", MAX_NOTE_CHARS);
  const noteStatus = input.noteStatus ?? (noteMarkdown ? "ready" : "pending");
  const inserted: BuiltinRanaStoredItem = {
    id,
    platform,
    kind,
    externalId,
    url,
    title,
    author,
    folderName,
    tags,
    rawText,
    noteMarkdown,
    noteStatus,
    favTime,
    firstSeen,
    updatedAt: nowMs,
  };
  const tx = d.transaction(() => {
    d.prepare(`
      INSERT INTO rana_items
        (id, platform, kind, external_id, url, title, author, folder_name, tags_json, raw_text, note_markdown, note_status, fav_time, first_seen, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      inserted.id,
      inserted.platform,
      inserted.kind,
      inserted.externalId,
      inserted.url,
      inserted.title,
      inserted.author,
      inserted.folderName,
      tagsJson,
      inserted.rawText,
      inserted.noteMarkdown,
      inserted.noteStatus,
      inserted.favTime,
      inserted.firstSeen,
      inserted.updatedAt,
    );
    syncFtsRow(d, inserted);
  });
  tx();
  return "inserted";
}

export function updateBuiltinRanaItemNote(id: string, noteMarkdown: string, noteStatus: "ready" | "local" = "ready", extraTags?: string[], nowMs = Date.now()): boolean {
  const d = ensureDb();
  if (!d) return false;
  const row = d.prepare("SELECT * FROM rana_items WHERE id = ?").get(id) as Record<string, unknown> | undefined;
  if (!row) return false;
  const cur = rowToItem(row);
  const mergedTags = extraTags?.length
    ? [...new Set([...cur.tags, ...extraTags.map((t) => cleanStr(t, 24)).filter(Boolean)])].slice(0, 12)
    : cur.tags;
  const next: BuiltinRanaStoredItem = {
    ...cur,
    tags: mergedTags,
    noteMarkdown: cleanStr(noteMarkdown, MAX_NOTE_CHARS),
    noteStatus,
    updatedAt: nowMs,
  };
  const tx = d.transaction(() => {
    d.prepare("UPDATE rana_items SET tags_json = ?, note_markdown = ?, note_status = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(next.tags), next.noteMarkdown, next.noteStatus, next.updatedAt, next.id);
    syncFtsRow(d, next);
  });
  tx();
  return true;
}

export function listPendingNoteItems(limit = 8): BuiltinRanaStoredItem[] {
  const d = ensureDb();
  if (!d) return [];
  const rows = d.prepare("SELECT * FROM rana_items WHERE note_status = 'pending' ORDER BY fav_time DESC, updated_at DESC LIMIT ?")
    .all(Math.max(1, Math.min(50, limit))) as Record<string, unknown>[];
  return rows.map(rowToItem);
}

export function listRecentBuiltinItems(limit = 30, platform?: string): BuiltinRanaStoredItem[] {
  const d = ensureDb();
  if (!d) return [];
  const lim = Math.max(1, Math.min(200, limit));
  const rows = platform
    ? d.prepare("SELECT * FROM rana_items WHERE platform = ? ORDER BY fav_time DESC, first_seen DESC LIMIT ?").all(platform, lim)
    : d.prepare("SELECT * FROM rana_items ORDER BY fav_time DESC, first_seen DESC LIMIT ?").all(lim);
  return (rows as Record<string, unknown>[]).map(rowToItem);
}

export function upsertBuiltinRanaDigest(input: BuiltinRanaDigestInput): number {
  const d = ensureDb();
  if (!d) return 0;
  const date = cleanStr(input.date, 20);
  const title = cleanStr(input.title, 120);
  const summary = cleanStr(input.summary, 600);
  const content = cleanStr(input.content, 10_000);
  const topicsJson = JSON.stringify((input.topics ?? []).map((t) => cleanStr(t, 24)).filter(Boolean).slice(0, 10));
  const createdAt = input.createdAt ?? Date.now();
  d.prepare(`
    INSERT INTO rana_digests (date, title, summary, content, topics_json, item_count, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(date) DO UPDATE SET
      title = excluded.title,
      summary = excluded.summary,
      content = excluded.content,
      topics_json = excluded.topics_json,
      item_count = excluded.item_count,
      created_at = excluded.created_at
  `).run(date, title, summary, content, topicsJson, input.itemCount ?? 0, createdAt);
  const row = d.prepare("SELECT id FROM rana_digests WHERE date = ?").get(date) as { id: number } | undefined;
  return row?.id ?? 0;
}

export function pruneBuiltinRanaStore(): void {
  const d = ensureDb();
  if (!d) return;
  const countRow = d.prepare("SELECT COUNT(*) AS c FROM rana_items").get() as { c: number };
  if (countRow.c > MAX_ITEMS) {
    const excess = countRow.c - MAX_ITEMS;
    const oldIds = (d.prepare("SELECT id FROM rana_items ORDER BY fav_time ASC, updated_at ASC LIMIT ?").all(excess) as { id: string }[]).map((r) => r.id);
    const tx = d.transaction(() => {
      const delItem = d.prepare("DELETE FROM rana_items WHERE id = ?");
      const delFts = d.prepare("DELETE FROM rana_items_fts WHERE item_id = ?");
      for (const id of oldIds) {
        delItem.run(id);
        delFts.run(id);
      }
    });
    tx();
  }
  const dCount = d.prepare("SELECT COUNT(*) AS c FROM rana_digests").get() as { c: number };
  if (dCount.c > MAX_DIGESTS) {
    d.prepare("DELETE FROM rana_digests WHERE id NOT IN (SELECT id FROM rana_digests ORDER BY date DESC LIMIT ?)").run(MAX_DIGESTS);
  }
}

export function builtinRanaStats(): BuiltinRanaStatsView {
  const d = ensureDb();
  if (!d) {
    return { totalItems: 0, bilibiliCount: 0, douyinCount: 0, otherCount: 0, notedCount: 0, digestCount: 0, lastSyncAt: 0, lastError: "" };
  }
  const agg = d.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN platform = 'bilibili' THEN 1 ELSE 0 END) AS bili,
      SUM(CASE WHEN platform = 'douyin' THEN 1 ELSE 0 END) AS dy,
      SUM(CASE WHEN note_markdown != '' THEN 1 ELSE 0 END) AS noted
    FROM rana_items
  `).get() as { total: number; bili: number | null; dy: number | null; noted: number | null };
  const dig = d.prepare("SELECT COUNT(*) AS c FROM rana_digests").get() as { c: number };
  const totalItems = agg.total || 0;
  const bilibiliCount = agg.bili || 0;
  const douyinCount = agg.dy || 0;
  return {
    totalItems,
    bilibiliCount,
    douyinCount,
    otherCount: Math.max(0, totalItems - bilibiliCount - douyinCount),
    notedCount: agg.noted || 0,
    digestCount: dig.c || 0,
    lastSyncAt: Number(getBuiltinRanaMeta("last_sync_at")) || 0,
    lastError: getBuiltinRanaMeta("last_error"),
  };
}

function formatLibraryItem(it: BuiltinRanaStoredItem, view: string, full: boolean) {
  const wantRaw = view !== "notes";
  const wantNotes = view !== "raw";
  return {
    item: {
      id: it.id,
      platform: it.platform,
      kind: it.kind,
      url: it.url,
      title: it.title,
      author: it.author,
      folder: it.folderName,
      tags: it.tags,
      fav_time: it.favTime,
      first_seen: it.firstSeen,
    },
    ...(wantRaw
      ? {
          raw: {
            available: Boolean(it.rawText),
            body_available: Boolean(it.rawText),
            preview: it.rawText.slice(0, 320),
            ...(full ? { body: it.rawText } : {}),
            preview_truncated: it.rawText.length > 320,
          },
        }
      : {}),
    ...(wantNotes
      ? {
          notes: {
            available: Boolean(it.noteMarkdown),
            status: it.noteStatus,
            current: it.noteStatus !== "pending",
            preview: it.noteMarkdown.slice(0, 360),
            ...(full ? { markdown: it.noteMarkdown, content: it.noteMarkdown } : {}),
          },
        }
      : {}),
  };
}

function buildFtsQuery(q: string): string {
  const tokens = q
    .replace(/["'`*():^~\\]/g, " ")
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2)
    .slice(0, 8);
  if (!tokens.length) return "";
  return tokens.map((t) => `"${t}"`).join(" OR ");
}

export function handleBuiltinRanaGet(pathname: string, query: Record<string, string> = {}): RanaResult {
  const d = ensureDb();
  if (!d) return { ok: false, status: 500, error: "内置 Rana 数据库初始化失败" };

  if (pathname === "/api/v1/library/contract") {
    const st = builtinRanaStats();
    return {
      ok: true,
      status: 200,
      body: {
        version: "1.0",
        engine: "partita-builtin-rana",
        readonly: true,
        platforms: ["bilibili", "douyin", "wechat"],
        stats: { total: st.totalItems, bilibili: st.bilibiliCount, douyin: st.douyinCount, digests: st.digestCount },
      },
    };
  }

  if (pathname === "/api/v1/library/search") {
    const q = String(query.q ?? "").trim();
    const platform = String(query.platform ?? "").trim().toLowerCase();
    const view = String(query.view ?? "both").trim().toLowerCase();
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));

    let rows: Record<string, unknown>[] = [];
    if (!q) {
      rows = (platform
        ? d.prepare("SELECT * FROM rana_items WHERE platform = ? ORDER BY fav_time DESC, first_seen DESC LIMIT ?").all(platform, limit)
        : d.prepare("SELECT * FROM rana_items ORDER BY fav_time DESC, first_seen DESC LIMIT ?").all(limit)) as Record<string, unknown>[];
    } else {
      const ftsQ = buildFtsQuery(q);
      if (ftsQ) {
        try {
          rows = (platform
            ? d.prepare(`
                SELECT i.* FROM rana_items_fts f
                JOIN rana_items i ON i.id = f.item_id
                WHERE rana_items_fts MATCH ? AND i.platform = ?
                ORDER BY bm25(rana_items_fts), i.fav_time DESC
                LIMIT ?
              `).all(ftsQ, platform, limit)
            : d.prepare(`
                SELECT i.* FROM rana_items_fts f
                JOIN rana_items i ON i.id = f.item_id
                WHERE rana_items_fts MATCH ?
                ORDER BY bm25(rana_items_fts), i.fav_time DESC
                LIMIT ?
              `).all(ftsQ, limit)) as Record<string, unknown>[];
        } catch {  }
      }
      if (rows.length < limit) {
        const seen = new Set(rows.map((r) => String(r.id)));
        const likePat = `%${q.slice(0, 60)}%`;
        const extra = (platform
          ? d.prepare(`
              SELECT * FROM rana_items
              WHERE platform = ? AND (title LIKE ? OR author LIKE ? OR tags_json LIKE ? OR raw_text LIKE ? OR note_markdown LIKE ?)
              ORDER BY fav_time DESC LIMIT ?
            `).all(platform, likePat, likePat, likePat, likePat, likePat, limit)
          : d.prepare(`
              SELECT * FROM rana_items
              WHERE title LIKE ? OR author LIKE ? OR tags_json LIKE ? OR raw_text LIKE ? OR note_markdown LIKE ?
              ORDER BY fav_time DESC LIMIT ?
            `).all(likePat, likePat, likePat, likePat, likePat, limit)) as Record<string, unknown>[];
        for (const r of extra) {
          if (!seen.has(String(r.id)) && rows.length < limit) {
            seen.add(String(r.id));
            rows.push(r);
          }
        }
      }
    }

    const items = rows.map(rowToItem).map((it) => formatLibraryItem(it, view, false));
    return {
      ok: true,
      status: 200,
      body: { total: items.length, items },
    };
  }

  if (pathname === "/api/v1/library/item") {
    const id = String(query.id ?? "").trim();
    const view = String(query.view ?? "both").trim().toLowerCase();
    if (!id) return { ok: false, status: 400, error: "缺少 id 参数" };
    const row = d.prepare("SELECT * FROM rana_items WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    if (!row) return { ok: false, status: 404, error: "未找到该收藏条目" };
    return { ok: true, status: 200, body: formatLibraryItem(rowToItem(row), view, true) };
  }

  if (pathname === "/api/digests") {
    const limit = Math.max(1, Math.min(30, Number(query.limit) || 6));
    const rows = d.prepare("SELECT * FROM rana_digests ORDER BY date DESC LIMIT ?").all(limit) as Record<string, unknown>[];
    const digests = rows.map((r) => ({
      id: Number(r.id),
      date: String(r.date),
      title: String(r.title),
      summary: String(r.summary),
      preview: String(r.summary),
      content: String(r.content),
      topics: parseTags(r.topics_json),
      item_count: Number(r.item_count) || 0,
    }));
    return { ok: true, status: 200, body: { digests } };
  }

  if (pathname === "/api/digest") {
    const id = Number(query.id);
    const date = String(query.date ?? "").trim();
    const row = (Number.isFinite(id) && id > 0
      ? d.prepare("SELECT * FROM rana_digests WHERE id = ?").get(id)
      : date
        ? d.prepare("SELECT * FROM rana_digests WHERE date = ?").get(date)
        : d.prepare("SELECT * FROM rana_digests ORDER BY date DESC LIMIT 1").get()) as Record<string, unknown> | undefined;
    if (!row) return { ok: false, status: 404, error: "暂无对应专题日报" };
    return {
      ok: true,
      status: 200,
      body: {
        id: Number(row.id),
        date: String(row.date),
        title: String(row.title),
        summary: String(row.summary),
        content: String(row.content),
        topics: parseTags(row.topics_json),
        item_count: Number(row.item_count) || 0,
      },
    };
  }

  return { ok: false, status: 403, error: "这个接口不放行" };
}
