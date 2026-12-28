import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";
import { embedReady, embedText, vecToBuf } from "../embed";
import { buildPhoneticKey } from "./phonetic";
import { MEME_SEED_PACK, type MemeSeedItem } from "./seed";
import { appDayKey } from "../timezone";

export type MemeSource = "seed" | "import" | "personal" | "web_learned" | "rana_video";

export interface MemeEntry {
  id: number;
  term: string;
  source: MemeSource;
  aliases: string[];
  meaning: string;
  usage: string;
  origin: string;
  tags: string[];
  situations: string;
  phoneticKey: string;
  allowPhonetic: boolean;
  hits: number;
  enabled: boolean;
  vec: Float32Array | null;
  createdAt: number;
  updatedAt: number;
}

export interface ExpressionEntry {
  id: number;
  situation: string;
  style: string;
  source: string;
  hits: number;
  vec: Float32Array | null;
  updatedAt: number;
}

export interface MemeProbeCandidate {
  id: number;
  term: string;
  asrGuess: string;
  hint: string;
  sourceChannel: string;
  sampleContext: string;
  queries: string[];
  attempts: number;
  createdAt: number;
  updatedAt: number;
}

export type CircleCandidateStatus = "collecting" | "ask_owner" | "asked" | "promoted" | "dismissed";

export interface CircleCandidateRow {
  term: string;
  seenCount: number;
  contexts: string[];
  sourceChannel: string;
  status: CircleCandidateStatus;
  askedAt: number;
  lastSeenAt: number;
  createdAt: number;
}

export interface SpooledSpeechRow {
  id: number;
  text: string;
  who: string;
  self: boolean;
  channel: string;
  createdAt: number;
}

export interface UpsertMemeInput {
  term: string;
  source?: MemeSource;
  aliases?: string[];
  meaning: string;
  usage?: string;
  origin?: string;
  tags?: string[];
  situations?: string;
  allowPhonetic?: boolean;
  vec?: Buffer | null;
}

let db: Database.Database | null = null;
let cachedMemes: MemeEntry[] | null = null;
let cachedExpressions: ExpressionEntry[] | null = null;

function bufToVec(b: Buffer | null | undefined): Float32Array | null {
  if (!b || b.byteLength < 4 || b.byteLength % 4 !== 0) return null;
  const copy = new Uint8Array(b.byteLength);
  copy.set(b);
  return new Float32Array(copy.buffer, 0, b.byteLength / 4);
}

function parseStrArr(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map((x) => String(x || "").trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function invalidateCache(): void {
  cachedMemes = null;
  cachedExpressions = null;
}

function openSchema(d: Database.Database): void {
  d.pragma("journal_mode = WAL");
  d.pragma("busy_timeout = 3000");
  d.exec(`
    CREATE TABLE IF NOT EXISTS memes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      term TEXT NOT NULL UNIQUE,
      source TEXT NOT NULL DEFAULT 'seed',
      aliases_json TEXT NOT NULL DEFAULT '[]',
      meaning TEXT NOT NULL,
      usage TEXT NOT NULL DEFAULT '',
      origin TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      situations TEXT NOT NULL DEFAULT '',
      phonetic_key TEXT NOT NULL DEFAULT '',
      allow_phonetic INTEGER NOT NULL DEFAULT 1,
      hits INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      vec BLOB,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_memes_source ON memes(source);
    CREATE INDEX IF NOT EXISTS idx_memes_enabled ON memes(enabled);

    CREATE TABLE IF NOT EXISTS expressions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      situation TEXT NOT NULL,
      style TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'personal',
      hits INTEGER NOT NULL DEFAULT 1,
      vec BLOB,
      updated_at INTEGER NOT NULL,
      UNIQUE(situation, style)
    );

    CREATE TABLE IF NOT EXISTS meme_probe_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      term TEXT NOT NULL UNIQUE,
      asr_guess TEXT NOT NULL DEFAULT '',
      hint TEXT NOT NULL DEFAULT '',
      source_channel TEXT NOT NULL DEFAULT 'ambient',
      sample_context TEXT NOT NULL DEFAULT '',
      queries_json TEXT NOT NULL DEFAULT '[]',
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS meme_circle_candidates (
      term TEXT PRIMARY KEY,
      seen_count INTEGER NOT NULL DEFAULT 1,
      contexts_json TEXT NOT NULL DEFAULT '[]',
      source_channel TEXT NOT NULL DEFAULT 'ambient_voice',
      status TEXT NOT NULL DEFAULT 'collecting',
      asked_at INTEGER NOT NULL DEFAULT 0,
      last_seen_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_circle_status ON meme_circle_candidates(status);

    CREATE TABLE IF NOT EXISTS meme_negative_cache (
      term TEXT PRIMARY KEY,
      reason TEXT NOT NULL DEFAULT '',
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS meme_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS meme_speech_spool (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      text TEXT NOT NULL,
      who TEXT NOT NULL DEFAULT '',
      self INTEGER NOT NULL DEFAULT 0,
      channel TEXT NOT NULL DEFAULT 'ambient_voice',
      created_at INTEGER NOT NULL
    );
  `);
  try { d.exec("ALTER TABLE meme_probe_queue ADD COLUMN sample_context TEXT NOT NULL DEFAULT ''"); } catch {  }
}

function ensureDb(): Database.Database | null {
  if (db) return db;
  return initMemeStore();
}

export function initMemeStore(opts?: {
  dbPath?: string;
  seed?: boolean;
  scanPacks?: boolean;
}): Database.Database | null {
  try {
    if (db && !opts?.dbPath) return db;
    if (db && opts?.dbPath) {
      try { db.close(); } catch {  }
      db = null;
      invalidateCache();
    }
    const target = opts?.dbPath ?? dataPath("memes.db");
    const dir = path.dirname(target);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    db = new Database(target);
    openSchema(db);
    invalidateCache();

    const shouldSeed = opts?.seed ?? true;
    let seeded = 0;
    if (shouldSeed) seeded = seedBuiltinMemes(MEME_SEED_PACK);

    let imported = 0;
    if (opts?.scanPacks ?? !opts?.dbPath) {
      imported = scanMemePacksDir(dataPath("meme-packs"));
    }

    const total = (db.prepare("SELECT COUNT(*) AS n FROM memes WHERE enabled = 1").get() as { n: number })?.n ?? 0;
    if (!opts?.dbPath) {
      console.log(`[梗库] 就绪：共 ${total} 条可用词条${seeded ? `（新写入内置 ${seeded} 条）` : ""}${imported ? `（外部包导入 ${imported} 条）` : ""}`);
    }
    return db;
  } catch (e) {
    console.warn("[梗库] 初始化失败（降级为无梗库）：", e instanceof Error ? e.message : e);
    return null;
  }
}

export function memeDb(): Database.Database | null { return db; }

export function closeMemeStoreForTest(): void {
  if (db) {
    try { db.close(); } catch {  }
    db = null;
  }
  invalidateCache();
}

function seedBuiltinMemes(items: readonly MemeSeedItem[]): number {
  const d = db;
  if (!d) return 0;
  const now = Date.now();
  const stmt = d.prepare(`
    INSERT OR IGNORE INTO memes
      (term, source, aliases_json, meaning, usage, origin, tags_json, situations, phonetic_key, allow_phonetic, hits, enabled, created_at, updated_at)
    VALUES (?, 'seed', ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?)
  `);
  let added = 0;
  const tx = d.transaction((list: readonly MemeSeedItem[]) => {
    for (const item of list) {
      const term = item.term.trim();
      if (!term) continue;
      const allowPhonetic = item.allowPhonetic === false ? 0 : 1;
      const pkey = allowPhonetic ? buildPhoneticKey(term) : "";
      const res = stmt.run(
        term,
        JSON.stringify(item.aliases ?? []),
        item.meaning.trim(),
        (item.usage ?? "").trim(),
        (item.origin ?? "").trim(),
        JSON.stringify(item.tags ?? []),
        (item.situations ?? "").trim(),
        pkey,
        allowPhonetic,
        now,
        now,
      );
      if (res.changes > 0) added++;
    }
  });
  tx(items);
  if (added > 0) invalidateCache();
  return added;
}

export function upsertMeme(input: UpsertMemeInput): boolean {
  const d = ensureDb();
  if (!d) return false;
  const term = input.term.trim().slice(0, 40);
  const meaning = input.meaning.trim().slice(0, 160);
  if (!term || !meaning) return false;
  const source: MemeSource = input.source ?? "personal";
  const allowPhonetic = input.allowPhonetic === false ? 0 : 1;
  const pkey = allowPhonetic ? buildPhoneticKey(term) : "";
  const now = Date.now();

  const existing = d.prepare("SELECT id, source, aliases_json, tags_json FROM memes WHERE term = ?").get(term) as
    | { id: number; source: MemeSource; aliases_json: string; tags_json: string }
    | undefined;

  if (existing) {
    if (existing.source === "personal" && source !== "personal") return false;
    const mergedAliases = [...new Set([...parseStrArr(existing.aliases_json), ...(input.aliases ?? []).map((x) => x.trim()).filter(Boolean)])];
    const mergedTags = [...new Set([...parseStrArr(existing.tags_json), ...(input.tags ?? []).map((x) => x.trim()).filter(Boolean)])];
    d.prepare(`
      UPDATE memes
      SET source = ?, aliases_json = ?, meaning = ?,
          usage = CASE WHEN ? != '' THEN ? ELSE usage END,
          origin = CASE WHEN ? != '' THEN ? ELSE origin END,
          tags_json = ?,
          situations = CASE WHEN ? != '' THEN ? ELSE situations END,
          phonetic_key = ?, allow_phonetic = ?,
          vec = COALESCE(?, vec),
          enabled = 1, updated_at = ?
      WHERE id = ?
    `).run(
      source,
      JSON.stringify(mergedAliases),
      meaning,
      (input.usage ?? "").trim(),
      (input.usage ?? "").trim(),
      (input.origin ?? "").trim(),
      (input.origin ?? "").trim(),
      JSON.stringify(mergedTags),
      (input.situations ?? "").trim(),
      (input.situations ?? "").trim(),
      pkey,
      allowPhonetic,
      input.vec ?? null,
      now,
      existing.id,
    );
  } else {
    d.prepare(`
      INSERT INTO memes
        (term, source, aliases_json, meaning, usage, origin, tags_json, situations, phonetic_key, allow_phonetic, hits, enabled, vec, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?)
    `).run(
      term,
      source,
      JSON.stringify((input.aliases ?? []).map((x) => x.trim()).filter(Boolean)),
      meaning,
      (input.usage ?? "").trim().slice(0, 220),
      (input.origin ?? "").trim().slice(0, 220),
      JSON.stringify((input.tags ?? []).map((x) => x.trim()).filter(Boolean)),
      (input.situations ?? "").trim().slice(0, 160),
      pkey,
      allowPhonetic,
      input.vec ?? null,
      now,
      now,
    );
  }
  invalidateCache();
  return true;
}

export function upsertExpression(situation: string, style: string, source = "personal", vec?: Buffer | null): boolean {
  const d = ensureDb();
  if (!d) return false;
  const s = situation.trim().slice(0, 80);
  const st = style.trim().slice(0, 120);
  if (s.length < 2 || st.length < 2) return false;
  const now = Date.now();
  d.prepare(`
    INSERT INTO expressions (situation, style, source, hits, vec, updated_at)
    VALUES (?, ?, ?, 1, ?, ?)
    ON CONFLICT(situation, style) DO UPDATE SET
      hits = hits + 1,
      vec = COALESCE(excluded.vec, expressions.vec),
      updated_at = excluded.updated_at
  `).run(s, st, source, vec ?? null, now);
  invalidateCache();
  return true;
}

export function bumpMemeHit(id: number): void {
  const d = db;
  if (!d) return;
  try {
    d.prepare("UPDATE memes SET hits = hits + 1 WHERE id = ?").run(id);
  } catch {  }
}

export function listActiveMemes(): readonly MemeEntry[] {
  if (cachedMemes) return cachedMemes;
  const d = ensureDb();
  if (!d) return [];
  const rows = d.prepare("SELECT * FROM memes WHERE enabled = 1 ORDER BY source = 'personal' DESC, hits DESC, id ASC").all() as any[];
  cachedMemes = rows.map((r) => ({
    id: Number(r.id),
    term: String(r.term),
    source: (r.source as MemeSource) || "seed",
    aliases: parseStrArr(r.aliases_json),
    meaning: String(r.meaning || ""),
    usage: String(r.usage || ""),
    origin: String(r.origin || ""),
    tags: parseStrArr(r.tags_json),
    situations: String(r.situations || ""),
    phoneticKey: String(r.phonetic_key || ""),
    allowPhonetic: Number(r.allow_phonetic) !== 0,
    hits: Number(r.hits || 0),
    enabled: Number(r.enabled) !== 0,
    vec: bufToVec(r.vec),
    createdAt: Number(r.created_at || 0),
    updatedAt: Number(r.updated_at || 0),
  }));
  return cachedMemes;
}

export function listExpressions(): readonly ExpressionEntry[] {
  if (cachedExpressions) return cachedExpressions;
  const d = ensureDb();
  if (!d) return [];
  const rows = d.prepare("SELECT * FROM expressions ORDER BY hits DESC, updated_at DESC LIMIT 200").all() as any[];
  cachedExpressions = rows.map((r) => ({
    id: Number(r.id),
    situation: String(r.situation || ""),
    style: String(r.style || ""),
    source: String(r.source || "personal"),
    hits: Number(r.hits || 1),
    vec: bufToVec(r.vec),
    updatedAt: Number(r.updated_at || 0),
  }));
  return cachedExpressions;
}

export function memeEmbedDoc(m: Pick<MemeEntry, "term" | "meaning" | "usage" | "situations" | "tags">): string {
  return [m.term, m.situations, m.meaning, m.usage, m.tags.join(" ")].filter(Boolean).join(" ").slice(0, 260);
}

export async function backfillMemeVecs(): Promise<number> {
  if (!embedReady()) return 0;
  const d = ensureDb();
  if (!d) return 0;
  let filled = 0;

  const missingMemes = d.prepare(
    "SELECT id, term, meaning, usage, situations, tags_json FROM memes WHERE enabled = 1 AND vec IS NULL LIMIT 500",
  ).all() as any[];
  const updMeme = d.prepare("UPDATE memes SET vec = ? WHERE id = ?");
  for (const r of missingMemes) {
    const doc = memeEmbedDoc({
      term: String(r.term),
      meaning: String(r.meaning || ""),
      usage: String(r.usage || ""),
      situations: String(r.situations || ""),
      tags: parseStrArr(r.tags_json),
    });
    const v = await embedText(doc);
    if (v) {
      updMeme.run(vecToBuf(v), r.id);
      filled++;
    }
  }

  const missingExpr = d.prepare("SELECT id, situation, style FROM expressions WHERE vec IS NULL LIMIT 200").all() as any[];
  const updExpr = d.prepare("UPDATE expressions SET vec = ? WHERE id = ?");
  for (const r of missingExpr) {
    const v = await embedText(`${r.situation} ${r.style}`.slice(0, 200));
    if (v) {
      updExpr.run(vecToBuf(v), r.id);
      filled++;
    }
  }

  if (filled > 0) invalidateCache();
  return filled;
}

function parseAstrbotChunkText(text: string): UpsertMemeInput | null {
  const clean = text.trim();
  if (!clean) return null;
  const mTitle = /^[【\[]([^】\]]{1,30})[】\]]\s*([\s\S]*)$/.exec(clean);
  if (!mTitle) return null;
  const term = mTitle[1].trim();
  const rest = mTitle[2].trim();
  const meaningM = /(?:释义|意思|含义)[：:]\s*([^\n。；;]{2,120})/.exec(rest);
  const usageM = /(?:用法|接梗|例句|场景)[：:]\s*([^\n]{2,160})/.exec(rest);
  const originM = /(?:出处|来源|起源)[：:]\s*([^\n]{2,160})/.exec(rest);
  const meaning = (meaningM?.[1] || rest.split(/[。！？\n]/)[0] || "").trim();
  if (!term || !meaning) return null;
  return {
    term,
    source: "import",
    meaning: meaning.slice(0, 120),
    usage: (usageM?.[1] || "").trim().slice(0, 180),
    origin: (originM?.[1] || "").trim().slice(0, 180),
    tags: ["外部梗包"],
    situations: `${meaning} ${usageM?.[1] || ""}`.slice(0, 140),
  };
}

function normalizeJsonItem(obj: unknown, defaultSource: MemeSource): UpsertMemeInput | null {
  if (!obj || typeof obj !== "object") return null;
  const r = obj as Record<string, unknown>;
  if (typeof r.text === "string" && !r.term && !r.title) {
    const parsed = parseAstrbotChunkText(r.text);
    if (parsed) return { ...parsed, source: defaultSource };
    return null;
  }
  const term = String(r.term ?? r.title ?? r.word ?? r.name ?? "").trim();
  const meaning = String(r.meaning ?? r.desc ?? r.definition ?? r.explain ?? "").trim();
  if (!term || !meaning) return null;
  const aliases = Array.isArray(r.aliases) ? r.aliases.map((x) => String(x || "").trim()).filter(Boolean) : [];
  const tags = Array.isArray(r.tags) ? r.tags.map((x) => String(x || "").trim()).filter(Boolean) : [];
  return {
    term,
    source: defaultSource,
    aliases,
    meaning,
    usage: String(r.usage ?? r.example ?? "").trim(),
    origin: String(r.origin ?? r.source_note ?? "").trim(),
    tags,
    situations: String(r.situations ?? r.situation ?? `${meaning} ${r.usage ?? ""}`).trim(),
    allowPhonetic: r.allowPhonetic === false ? false : undefined,
  };
}

export function importMemePackContent(raw: string, ext: ".jsonl" | ".json", source: MemeSource = "import"): number {
  const text = raw.replace(/^\uFEFF/, "").trim();
  if (!text) return 0;
  let count = 0;
  if (ext === ".jsonl") {
    for (const line of text.split(/\r?\n/)) {
      const s = line.trim();
      if (!s) continue;
      try {
        const item = normalizeJsonItem(JSON.parse(s), source);
        if (item && upsertMeme(item)) count++;
      } catch {  }
    }
    return count;
  }

  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) {
      for (const el of parsed) {
        const item = normalizeJsonItem(el, source);
        if (item && upsertMeme(item)) count++;
      }
      return count;
    }
    if (parsed && typeof parsed === "object") {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "string") {
          if (upsertMeme({ term: k, meaning: v, source, situations: v })) count++;
        } else if (v && typeof v === "object") {
          const item = normalizeJsonItem({ term: k, ...(v as Record<string, unknown>) }, source);
          if (item && upsertMeme(item)) count++;
        }
      }
    }
  } catch {  }
  return count;
}

export function scanMemePacksDir(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  try {
    for (const name of fs.readdirSync(dirPath)) {
      const lower = name.toLowerCase();
      if (!lower.endsWith(".json") && !lower.endsWith(".jsonl")) continue;
      const full = path.join(dirPath, name);
      if (!fs.statSync(full).isFile()) continue;
      const ext: ".json" | ".jsonl" = lower.endsWith(".jsonl") ? ".jsonl" : ".json";
      const src: MemeSource = lower.includes("personal") || lower.includes("user") ? "personal" : "import";
      total += importMemePackContent(fs.readFileSync(full, "utf8"), ext, src);
    }
  } catch (e) {
    console.warn("[梗库] 扫描 meme-packs 出错：", e instanceof Error ? e.message : e);
  }
  return total;
}

export function memeStoreStats() {
  const all = listActiveMemes();
  const bySource = { seed: 0, import: 0, personal: 0, web_learned: 0, rana_video: 0 };
  let withVec = 0;
  for (const m of all) {
    bySource[m.source] = (bySource[m.source] || 0) + 1;
    if (m.vec) withVec++;
  }
  const d = db;
  const queued = d ? ((d.prepare("SELECT COUNT(*) AS n FROM meme_probe_queue").get() as { n: number })?.n ?? 0) : 0;
  const spooled = d ? ((d.prepare("SELECT COUNT(*) AS n FROM meme_speech_spool").get() as { n: number })?.n ?? 0) : 0;
  return { total: all.length, withVec, bySource, expressions: listExpressions().length, queued, spooled };
}

const SPOOL_TTL_MS = 24 * 3600_000;
const SPOOL_MAX_ROWS = 400;

export function spoolMemeSpeech(
  items: readonly { text: string; who?: string; self?: boolean; channel: string }[],
  now = Date.now(),
): number {
  const d = ensureDb();
  if (!d || !items.length) return 0;
  const ins = d.prepare(`
    INSERT INTO meme_speech_spool (text, who, self, channel, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  let added = 0;
  const tx = d.transaction((list: typeof items) => {
    for (const it of list) {
      const text = it.text.trim().slice(0, 120);
      if (!text) continue;
      ins.run(text, (it.who ?? "").trim().slice(0, 32), it.self ? 1 : 0, it.channel.slice(0, 24), now);
      added++;
    }
    d.prepare("DELETE FROM meme_speech_spool WHERE created_at < ?").run(now - SPOOL_TTL_MS);
    const total = (d.prepare("SELECT COUNT(*) AS n FROM meme_speech_spool").get() as { n: number })?.n ?? 0;
    if (total > SPOOL_MAX_ROWS) {
      d.prepare(`
        DELETE FROM meme_speech_spool
        WHERE id IN (SELECT id FROM meme_speech_spool ORDER BY id ASC LIMIT ?)
      `).run(total - SPOOL_MAX_ROWS);
    }
  });
  tx(items);
  return added;
}

export function countMemeSpeechSpool(): number {
  const d = ensureDb();
  if (!d) return 0;
  return (d.prepare("SELECT COUNT(*) AS n FROM meme_speech_spool").get() as { n: number })?.n ?? 0;
}

export function peekMemeSpeechSpool(limit = 30): SpooledSpeechRow[] {
  const d = ensureDb();
  if (!d) return [];
  const rows = d.prepare("SELECT * FROM meme_speech_spool ORDER BY id ASC LIMIT ?").all(limit) as any[];
  return rows.map((r) => ({
    id: Number(r.id),
    text: String(r.text || ""),
    who: String(r.who || ""),
    self: Number(r.self) !== 0,
    channel: String(r.channel || "ambient_voice"),
    createdAt: Number(r.created_at || 0),
  }));
}

export function deleteMemeSpeechSpool(ids: readonly number[]): void {
  const d = db;
  if (!d || !ids.length) return;
  const placeholders = ids.map(() => "?").join(",");
  d.prepare(`DELETE FROM meme_speech_spool WHERE id IN (${placeholders})`).run(...ids);
}

const NEGATIVE_TTL_MS = 14 * 24 * 3600_000;

export function isNegativeCached(term: string, now = Date.now()): boolean {
  const d = ensureDb();
  if (!d) return false;
  const key = term.trim().toLowerCase();
  if (!key) return false;
  const row = d.prepare("SELECT expires_at FROM meme_negative_cache WHERE term = ?").get(key) as
    | { expires_at: number }
    | undefined;
  if (!row) return false;
  if (row.expires_at <= now) {
    d.prepare("DELETE FROM meme_negative_cache WHERE term = ?").run(key);
    return false;
  }
  return true;
}

export function markNegativeMeme(term: string, reason = "", now = Date.now()): void {
  const d = ensureDb();
  if (!d) return;
  const key = term.trim().toLowerCase().slice(0, 40);
  if (!key) return;
  d.prepare(`
    INSERT INTO meme_negative_cache (term, reason, expires_at)
    VALUES (?, ?, ?)
    ON CONFLICT(term) DO UPDATE SET reason = excluded.reason, expires_at = excluded.expires_at
  `).run(key, reason.slice(0, 80), now + NEGATIVE_TTL_MS);
}

export function enqueueMemeProbe(input: {
  term: string;
  asrGuess?: string;
  hint?: string;
  sourceChannel?: string;
  sampleContext?: string;
  queries?: string[];
  now?: number;
}): boolean {
  const d = ensureDb();
  if (!d) return false;
  const term = input.term.trim().slice(0, 32);
  if (term.length < 2) return false;
  const now = input.now ?? Date.now();
  if (isNegativeCached(term, now)) return false;
  const lower = term.toLowerCase();
  for (const m of listActiveMemes()) {
    if (m.term.toLowerCase() === lower || m.aliases.some((a) => a.toLowerCase() === lower)) return false;
  }
  const existing = d.prepare("SELECT id, queries_json, sample_context FROM meme_probe_queue WHERE term = ?").get(term) as
    | { id: number; queries_json: string; sample_context: string }
    | undefined;
  const queries = [...new Set((input.queries ?? []).map((x) => x.trim()).filter(Boolean))].slice(0, 4);
  const sampleCtx = (input.sampleContext ?? "").trim().slice(0, 100);
  if (existing) {
    const merged = [...new Set([...parseStrArr(existing.queries_json), ...queries])].slice(0, 4);
    d.prepare("UPDATE meme_probe_queue SET queries_json = ?, sample_context = CASE WHEN sample_context = '' THEN ? ELSE sample_context END, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(merged), sampleCtx, now, existing.id);
    return false;
  }
  d.prepare(`
    INSERT INTO meme_probe_queue (term, asr_guess, hint, source_channel, sample_context, queries_json, attempts, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
  `).run(
    term,
    (input.asrGuess ?? "").trim().slice(0, 32),
    (input.hint ?? "").trim().slice(0, 40),
    (input.sourceChannel ?? "ambient").trim().slice(0, 24),
    sampleCtx,
    JSON.stringify(queries),
    now,
    now,
  );
  return true;
}

export function listPendingMemeProbes(limit = 5): MemeProbeCandidate[] {
  const d = ensureDb();
  if (!d) return [];
  const rows = d.prepare(
    "SELECT * FROM meme_probe_queue ORDER BY attempts ASC, updated_at ASC LIMIT ?",
  ).all(limit) as any[];
  return rows.map((r) => ({
    id: Number(r.id),
    term: String(r.term),
    asrGuess: String(r.asr_guess || ""),
    hint: String(r.hint || ""),
    sourceChannel: String(r.source_channel || "ambient"),
    sampleContext: String(r.sample_context || ""),
    queries: parseStrArr(r.queries_json),
    attempts: Number(r.attempts || 0),
    createdAt: Number(r.created_at || 0),
    updatedAt: Number(r.updated_at || 0),
  }));
}

const CIRCLE_ASK_COOLDOWN_MS = 24 * 3600_000;
const CIRCLE_MAX_CONTEXTS = 5;

function mapCircleRow(r: any): CircleCandidateRow {
  return {
    term: String(r.term),
    seenCount: Number(r.seen_count || 1),
    contexts: parseStrArr(r.contexts_json),
    sourceChannel: String(r.source_channel || "ambient_voice"),
    status: (r.status as CircleCandidateStatus) || "collecting",
    askedAt: Number(r.asked_at || 0),
    lastSeenAt: Number(r.last_seen_at || 0),
    createdAt: Number(r.created_at || 0),
  };
}

export function recordCircleCandidate(
  term: string,
  context: string,
  sourceChannel = "ambient_voice",
  now = Date.now(),
): CircleCandidateRow | null {
  const d = ensureDb();
  if (!d) return null;
  const cleanTerm = term.trim().slice(0, 24);
  if (cleanTerm.length < 2) return null;
  const lower = cleanTerm.toLowerCase();
  for (const m of listActiveMemes()) {
    if (m.term.toLowerCase() === lower || m.aliases.some((a) => a.toLowerCase() === lower)) return null;
  }
  const cleanCtx = context.trim().slice(0, 96);
  const existing = d.prepare("SELECT * FROM meme_circle_candidates WHERE term = ?").get(cleanTerm) as any;
  if (existing) {
    if (existing.status === "promoted" || existing.status === "dismissed") return null;
    const prevCtxs = parseStrArr(existing.contexts_json);
    const nextCtxs = cleanCtx && !prevCtxs.includes(cleanCtx)
      ? [...prevCtxs, cleanCtx].slice(-CIRCLE_MAX_CONTEXTS)
      : prevCtxs;
    const nextCount = Number(existing.seen_count || 1) + 1;
    d.prepare(`
      UPDATE meme_circle_candidates
      SET seen_count = ?, contexts_json = ?, last_seen_at = ?
      WHERE term = ?
    `).run(nextCount, JSON.stringify(nextCtxs), now, cleanTerm);
    return mapCircleRow(d.prepare("SELECT * FROM meme_circle_candidates WHERE term = ?").get(cleanTerm));
  }
  const ctxs = cleanCtx ? [cleanCtx] : [];
  d.prepare(`
    INSERT INTO meme_circle_candidates (term, seen_count, contexts_json, source_channel, status, asked_at, last_seen_at, created_at)
    VALUES (?, 1, ?, ?, 'collecting', 0, ?, ?)
  `).run(cleanTerm, JSON.stringify(ctxs), sourceChannel.slice(0, 24), now, now);
  return mapCircleRow(d.prepare("SELECT * FROM meme_circle_candidates WHERE term = ?").get(cleanTerm));
}

export function bumpKnownCircleCandidatesInText(
  text: string,
  sourceChannel = "ambient_voice",
  now = Date.now(),
): CircleCandidateRow[] {
  const d = ensureDb();
  if (!d) return [];
  const clean = text.trim();
  if (clean.length < 2) return [];
  const lower = clean.toLowerCase();
  const rows = d.prepare(
    "SELECT * FROM meme_circle_candidates WHERE status IN ('collecting', 'ask_owner') ORDER BY last_seen_at DESC LIMIT 80",
  ).all() as any[];
  const hit: CircleCandidateRow[] = [];
  for (const r of rows) {
    const term = String(r.term || "");
    if (term.length < 2 || !lower.includes(term.toLowerCase())) continue;
    const updated = recordCircleCandidate(term, clean, sourceChannel, now);
    if (updated) hit.push(updated);
  }
  return hit;
}

export function listCircleCandidatesReadyForInfer(minSeen = 2, limit = 4): CircleCandidateRow[] {
  const d = ensureDb();
  if (!d) return [];
  const rows = d.prepare(
    "SELECT * FROM meme_circle_candidates WHERE status = 'collecting' AND seen_count >= ? ORDER BY seen_count DESC, last_seen_at DESC LIMIT ?",
  ).all(minSeen, limit) as any[];
  return rows.map(mapCircleRow);
}

export function markCircleCandidateStatus(
  term: string,
  status: CircleCandidateStatus,
  now = Date.now(),
): void {
  const d = ensureDb();
  if (!d) return;
  if (status === "asked") {
    d.prepare("UPDATE meme_circle_candidates SET status = 'asked', asked_at = ?, last_seen_at = ? WHERE term = ?")
      .run(now, now, term.trim());
  } else {
    d.prepare("UPDATE meme_circle_candidates SET status = ?, last_seen_at = ? WHERE term = ?")
      .run(status, now, term.trim());
  }
}

export function pickCircleCandidateToAsk(now = Date.now()): CircleCandidateRow | null {
  const d = ensureDb();
  if (!d) return null;
  const lastAsk = d.prepare("SELECT MAX(asked_at) AS t FROM meme_circle_candidates WHERE asked_at > 0").get() as
    | { t: number | null }
    | undefined;
  if (lastAsk?.t && now - lastAsk.t < CIRCLE_ASK_COOLDOWN_MS) return null;
  const row = d.prepare(
    "SELECT * FROM meme_circle_candidates WHERE status = 'ask_owner' ORDER BY seen_count DESC, last_seen_at DESC LIMIT 1",
  ).get() as any;
  return row ? mapCircleRow(row) : null;
}

export function recentAskedCircleCandidate(now = Date.now(), windowMs = 20 * 60_000): CircleCandidateRow | null {
  const d = ensureDb();
  if (!d) return null;
  const row = d.prepare(
    "SELECT * FROM meme_circle_candidates WHERE status = 'asked' AND asked_at >= ? ORDER BY asked_at DESC LIMIT 1",
  ).get(now - windowMs) as any;
  return row ? mapCircleRow(row) : null;
}

export function getCircleCandidate(term: string): CircleCandidateRow | null {
  const d = ensureDb();
  if (!d) return null;
  const row = d.prepare("SELECT * FROM meme_circle_candidates WHERE term = ?").get(term.trim()) as any;
  return row ? mapCircleRow(row) : null;
}

export function touchMemeProbeAttempt(id: number, now = Date.now()): void {
  const d = db;
  if (!d) return;
  d.prepare("UPDATE meme_probe_queue SET attempts = attempts + 1, updated_at = ? WHERE id = ?").run(now, id);
}

export function removeMemeProbe(id: number): void {
  const d = db;
  if (!d) return;
  d.prepare("DELETE FROM meme_probe_queue WHERE id = ?").run(id);
}

export function listOpenCircleCandidates(limit = 500): CircleCandidateRow[] {
  const d = ensureDb();
  if (!d) return [];
  return (d.prepare(
    "SELECT * FROM meme_circle_candidates WHERE status IN ('collecting', 'ask_owner', 'asked') ORDER BY last_seen_at DESC LIMIT ?",
  ).all(limit) as any[]).map(mapCircleRow);
}

export function deleteExpressions(ids: readonly number[]): number {
  const d = ensureDb();
  if (!d || !ids.length) return 0;
  const st = d.prepare("DELETE FROM expressions WHERE id = ?");
  let n = 0;
  d.transaction(() => { for (const id of ids) n += st.run(id).changes; })();
  if (n) invalidateCache();
  return n;
}

export function deleteCircleCandidates(terms: readonly string[]): number {
  const d = ensureDb();
  if (!d || !terms.length) return 0;
  const st = d.prepare("DELETE FROM meme_circle_candidates WHERE term = ?");
  let n = 0;
  d.transaction(() => { for (const t of terms) n += st.run(t).changes; })();
  return n;
}

export async function backupMemeStore(dest: string): Promise<boolean> {
  const d = ensureDb();
  if (!d) return false;
  await d.backup(dest);
  return true;
}

export function deleteLearnedMemes(ids: readonly number[]): number {
  const d = ensureDb();
  if (!d || !ids.length) return 0;
  const st = d.prepare("DELETE FROM memes WHERE id = ? AND source IN ('personal', 'web_learned')");
  let n = 0;
  d.transaction(() => { for (const id of ids) n += st.run(id).changes; })();
  if (n) invalidateCache();
  return n;
}

function bjDayKey(now: number): string {
  return appDayKey(now);
}

export function getDailyMemeSearchUsed(now = Date.now()): number {
  const d = ensureDb();
  if (!d) return 0;
  const key = `search_used_${bjDayKey(now)}`;
  const row = d.prepare("SELECT value FROM meme_meta WHERE key = ?").get(key) as { value: string } | undefined;
  return row ? Math.max(0, Number(row.value) || 0) : 0;
}

export function consumeDailyMemeSearch(dailyLimit: number, now = Date.now()): boolean {
  const d = ensureDb();
  if (!d) return false;
  const key = `search_used_${bjDayKey(now)}`;
  const used = getDailyMemeSearchUsed(now);
  if (used >= dailyLimit) return false;
  d.prepare(`
    INSERT INTO meme_meta (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, String(used + 1));
  return true;
}
