import { hiddenStarReason } from "../shared/memorySelection";

import Database from "better-sqlite3";
import path from "node:path";
import { dataPath } from "./paths";
import { entityGraphReady, ingestProfileFactToGraph } from "./memory/entityGraph";
import { getMemoryControl, memoryControlMultiplier } from "./memory/memoryControls";
import { V2_FOUNDATION_MIGRATIONS } from "./storage/migrations/001_v2_foundation";
import { backupSqliteDatabase } from "./storage/migrations/MemoryBackup";
import { runMigrations } from "./storage/migrations/MigrationRunner";
import { gistClaimsDoing } from "./factLedger";
import { dotUnit } from "./vecMath";
import {
  buildCjkFtsOrQuery,
  deleteFtsRow,
  deleteVecRow,
  ensureHybridIndexTables,
  queryFtsTopK,
  queryVecTopK,
  upsertFtsRow,
  upsertVecRow,
} from "./vectorStore";
import { appDayKey } from "./timezone";
import { estimateCostCny } from "./budgetGuard";
import {
  evaluateFactFreshness,
  filterFactsForPersonaScope,
  findStaleTemporaryFacts,
  type PersonaMemoryScope,
} from "./memoryDecay";

const DB_PATH = dataPath("memory.db");

export interface Fact {
  id: number;
  category: string;
  content: string;
  created_at: string;
  updated_at: string;
}

export const MEM_CATS = ["名字", "喜好", "雷区", "在意的人", "职业", "学校", "地点", "约定", "其他"] as const;
const MEM_CAT_ALIAS: Record<string, string> = {
  城市: "地点", 地区: "地点", 住址: "地点", 家乡: "地点", 老家: "地点",
  专业: "学校", 年级: "学校", 学历: "学校", 院校: "学校",
  工作: "职业", 工种: "职业", 行业: "职业",
  讨厌: "雷区", 禁忌: "雷区", 厌恶: "雷区",
  习惯: "喜好", 爱好: "喜好", 口味: "喜好",
  朋友: "在意的人", 家人: "在意的人", 恋人: "在意的人", 亲人: "在意的人",
  生日: "约定", 纪念日: "约定", 日期: "约定", 计划: "约定",
};
export function normCat(c: unknown): string {
  const s = typeof c === "string" ? c.trim() : "";
  if ((MEM_CATS as readonly string[]).includes(s)) return s;
  return MEM_CAT_ALIAS[s] ?? "其他";
}

export interface Episode {
  id: number;
  type: string;
  content: string;
  entities: string;
  emotion: string;
  importance: number;
  created_at: string;
  happened_at: string;
  time_note: string;
  last_seen: string;
  kind: string;
  self_gist: string;
  basis: EpisodeBasis;
  evidence: string;
  speaker?: string;
  speaker_person_id?: number;
}

export interface EvidenceItem { k: string; w: string; at: number }

export const EVIDENCE_MAX = 6;
export const EVIDENCE_SHOW = 2;

export function packEvidence(facts: readonly { kind: string; what: string; at: number }[]): string {
  const list = (facts || []).slice(-EVIDENCE_MAX)
    .map((f) => ({ k: String(f.kind), w: String(f.what || "").slice(0, 160), at: Number(f.at) || 0 }));
  return list.length ? JSON.stringify(list) : "";
}

export function unpackEvidence(raw: string): EvidenceItem[] {
  const s = String(raw || "").trim();
  if (!s) return [];
  try {
    const v = JSON.parse(s);
    if (!Array.isArray(v)) return [];
    return v
      .filter((x) => x && typeof x === "object" && typeof x.k === "string" && typeof x.w === "string")
      .map((x) => ({ k: x.k, w: x.w, at: Number(x.at) || 0 }));
  } catch { return []; }
}

export type EpisodeBasis =
  | "tool"
  | "said"
  | "inner";

export function normBasis(v: unknown): EpisodeBasis {
  return v === "tool" || v === "inner" ? v : "said";
}

export type RuleScope = "long" | "short";

export interface RuleMemory {
  id: number;
  topic: string;
  content: string;
  source: string;
  scope: RuleScope;
  expires_at: string;
  created_at: string;
  updated_at: string;
  last_used: string;
}

let db: Database.Database | null = null;
let epVecIndexOn = false;
let epFtsIndexOn = false;

function scheduleEpisodeHybridBackfill(database: Database.Database): void {
  if (!epVecIndexOn && !epFtsIndexOn) return;
  let cursor = 0;
  let syncedFts = 0;
  let syncedVec = 0;
  const step = () => {
    if (db !== database) return;
    try {
      const batch = database.prepare(
        "SELECT id, content, entities, self_gist, time_note, vec FROM episodes WHERE id > ? ORDER BY id ASC LIMIT 300",
      ).all(cursor) as { id: number; content: string; entities: string; self_gist: string; time_note: string; vec: Buffer | null }[];
      if (!batch.length) {
        if (syncedFts > 0 || syncedVec > 0) {
          console.log(`[记忆·混合索引] 后台同步完成（FTS5 +${syncedFts} / sqlite-vec +${syncedVec}）`);
        }
        return;
      }
      const existingFts = epFtsIndexOn
        ? new Set((database.prepare(`SELECT rowid FROM episodes_fts WHERE rowid BETWEEN ? AND ?`).all(batch[0].id, batch[batch.length - 1].id) as { rowid: number }[]).map((r) => Number(r.rowid)))
        : null;
      const existingVec = epVecIndexOn
        ? new Set((database.prepare(`SELECT rowid FROM episodes_vec WHERE rowid BETWEEN ? AND ?`).all(batch[0].id, batch[batch.length - 1].id) as { rowid: number }[]).map((r) => Number(r.rowid)))
        : null;
      const tx = database.transaction(() => {
        for (const r of batch) {
          cursor = r.id;
          if (epFtsIndexOn && existingFts && !existingFts.has(r.id)) {
            upsertFtsRow(database, "episodes_fts", r.id, `${r.content} ${r.entities} ${r.self_gist} ${r.time_note}`);
            syncedFts++;
          }
          if (epVecIndexOn && r.vec && existingVec && !existingVec.has(r.id)) {
            upsertVecRow(database, "episodes_vec", r.id, r.vec);
            syncedVec++;
          }
        }
      });
      tx();
      setImmediate(step);
    } catch {  }
  };
  setImmediate(step);
}

export function memoryDb(): Database.Database | null { return db; }

export function initMemory(): void {
  db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 3000");
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS profile (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      category   TEXT NOT NULL DEFAULT '其他',
      content    TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      superseded_by INTEGER NOT NULL DEFAULT 0  -- 被哪条顶替了；0=还在用。见 supersedeFact
    );
    CREATE TABLE IF NOT EXISTS episodes (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      type       TEXT NOT NULL DEFAULT '闲聊',
      content    TEXT NOT NULL,
      entities   TEXT NOT NULL DEFAULT '',
      emotion    TEXT NOT NULL DEFAULT '',
      importance INTEGER NOT NULL DEFAULT 3,
      created_at TEXT NOT NULL,
      happened_at TEXT NOT NULL DEFAULT '',
      time_note  TEXT NOT NULL DEFAULT '',
      last_seen  TEXT NOT NULL,
      kind       TEXT NOT NULL DEFAULT '互动',
      self_gist  TEXT NOT NULL DEFAULT '',
      basis      TEXT NOT NULL DEFAULT 'said',  -- 凭什么信这条，见 EpisodeBasis
      evidence   TEXT NOT NULL DEFAULT '',      -- 撑着它的那几笔事实，见 Episode.evidence
      speaker    TEXT NOT NULL DEFAULT '',      -- 说话人标记（空=主人互动；多人场景标访客/旁人）
      speaker_person_id INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS usage_daily (
      day               TEXT NOT NULL,            -- 本地日期 YYYY-MM-DD
      model             TEXT NOT NULL DEFAULT 'deepseek-chat',
      calls             INTEGER NOT NULL DEFAULT 0,
      prompt_tokens     INTEGER NOT NULL DEFAULT 0,  -- 输入 token 累计
      cached_tokens     INTEGER NOT NULL DEFAULT 0,  -- 命中前缀缓存的输入 token 累计
      completion_tokens INTEGER NOT NULL DEFAULT 0,  -- 输出 token 累计
      PRIMARY KEY (day, model)
    );
    CREATE TABLE IF NOT EXISTS usage_daily_detail (
      day               TEXT NOT NULL,
      slot              TEXT NOT NULL DEFAULT 'chat',
      caller            TEXT NOT NULL DEFAULT 'unknown',
      model             TEXT NOT NULL DEFAULT 'deepseek-chat',
      calls             INTEGER NOT NULL DEFAULT 0,
      prompt_tokens     INTEGER NOT NULL DEFAULT 0,
      cached_tokens     INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, slot, caller, model)
    );

    -- 重启/断线/关开 App 后能续上，不再一断就忘。单用户桌宠先用单行(id='default')。

    CREATE TABLE IF NOT EXISTS style_samples (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      content    TEXT NOT NULL,
      created_at TEXT NOT NULL,
      -- 锚位：主人亲手点过「这句像你」的样本。永不被淘汰、不受间隔限制。
      anchored   INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS convo_state (
      id         TEXT PRIMARY KEY,          -- 会话键，单用户先固定 'default'
      turns      TEXT NOT NULL DEFAULT '[]', -- JSON：[{role,content},…]（不含人格 system，那是每轮现拼的）
      summary    TEXT NOT NULL DEFAULT '',   -- 滚动摘要 memSummary
      updated_ms INTEGER NOT NULL DEFAULT 0, -- 最后更新的 epoch 毫秒（判"隔了多久/要不要续"）
      updated_at TEXT NOT NULL DEFAULT ''    -- 人看的时间
    );
    CREATE TABLE IF NOT EXISTS runtime_state (
      id         TEXT PRIMARY KEY,           -- 运行节奏类状态，如 proactive_rhythm
      value      TEXT NOT NULL DEFAULT '{}', -- JSON
      updated_ms INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS message_archive (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      at         TEXT NOT NULL,
      kind       TEXT NOT NULL,
      text       TEXT NOT NULL,
      emotion    TEXT NOT NULL DEFAULT '',
      meta       TEXT NOT NULL DEFAULT '{}',
      persona_id TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS rule_book (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      topic      TEXT NOT NULL,
      content    TEXT NOT NULL,
      source     TEXT NOT NULL DEFAULT 'user',
      scope      TEXT NOT NULL DEFAULT 'long',
      expires_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_used  TEXT NOT NULL
    );
  `);
  migrateEpisodeCols();
  try { db.exec("ALTER TABLE usage_daily ADD COLUMN cached_tokens INTEGER NOT NULL DEFAULT 0;"); } catch {  }
  try { db.exec("ALTER TABLE message_archive ADD COLUMN persona_id TEXT NOT NULL DEFAULT '';"); } catch {  }
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_message_archive_persona ON message_archive(persona_id, id DESC);"); } catch {  }
  const database = db;
  const legacyRows = ["profile", "episodes", "rule_book", "message_archive", "convo_state"]
    .reduce((sum, table) => sum + (database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n, 0);
  try {
    const migrationReport = runMigrations(database, V2_FOUNDATION_MIGRATIONS, {
      beforeMigrate(pending) {
        if (legacyRows <= 0) return;
        const backupPath = backupSqliteDatabase(database, DB_PATH);
        console.log(`[记忆] V2 migration 前一致性备份：${backupPath}（待执行 ${pending.map((m) => m.version).join(",")}）`);
      },
    });
    if (migrationReport.applied.length) {
      console.log(`[记忆] V2 schema 已升级：${migrationReport.applied.map((m) => `${m.version}:${m.name}`).join(", ")}`);
    }
  } catch (error) {
    console.error("[记忆] V2 schema 升级失败，已回滚当前 migration；旧记忆链继续可用：", error);
  }
  const idx = ensureHybridIndexTables(database, { vecTable: "episodes_vec", ftsTable: "episodes_fts" });
  epVecIndexOn = idx.vecEnabled;
  epFtsIndexOn = idx.ftsEnabled;
  scheduleEpisodeHybridBackfill(database);
  console.log(`[记忆] 库就绪：${DB_PATH} 画像 ${countFacts()} 条，事件 ${countEpisodes()} 条，规则 ${countRules()} 条（混合索引：vec=${epVecIndexOn ? "开" : "关"}/fts=${epFtsIndexOn ? "开" : "关"}）`);
}

function migrateEpisodeCols(): void {
  if (!db) return;
  const cols = db.prepare("PRAGMA table_info(episodes)").all() as { name: string }[];
  const has = (n: string) => cols.some((c) => c.name === n);
  if (!has("kind")) db.exec("ALTER TABLE episodes ADD COLUMN kind TEXT NOT NULL DEFAULT '互动'");
  if (!has("self_gist")) db.exec("ALTER TABLE episodes ADD COLUMN self_gist TEXT NOT NULL DEFAULT ''");
  if (!has("happened_at")) db.exec("ALTER TABLE episodes ADD COLUMN happened_at TEXT NOT NULL DEFAULT ''");
  if (!has("time_note")) db.exec("ALTER TABLE episodes ADD COLUMN time_note TEXT NOT NULL DEFAULT ''");
  if (!has("vec")) db.exec("ALTER TABLE episodes ADD COLUMN vec BLOB");
  db.exec("UPDATE episodes SET kind='自我念想' WHERE kind='自我'");
  if (!has("basis")) {
    db.exec("ALTER TABLE episodes ADD COLUMN basis TEXT NOT NULL DEFAULT 'said'");
    db.exec("UPDATE episodes SET basis='inner' WHERE kind IN ('自我事件','自我念想')");
  }
  if (!has("evidence")) db.exec("ALTER TABLE episodes ADD COLUMN evidence TEXT NOT NULL DEFAULT ''");
  if (!has("speaker")) db.exec("ALTER TABLE episodes ADD COLUMN speaker TEXT NOT NULL DEFAULT ''");
  if (!has("speaker_person_id")) db.exec("ALTER TABLE episodes ADD COLUMN speaker_person_id INTEGER NOT NULL DEFAULT 0");
  const pcols = db.prepare("PRAGMA table_info(profile)").all() as { name: string }[];
  if (!pcols.some((c) => c.name === "vec")) db.exec("ALTER TABLE profile ADD COLUMN vec BLOB");
  if (!pcols.some((c) => c.name === "superseded_by")) {
    db.exec("ALTER TABLE profile ADD COLUMN superseded_by INTEGER NOT NULL DEFAULT 0");
  }
  const rcols = db.prepare("PRAGMA table_info(rule_book)").all() as { name: string }[];
  if (!rcols.some((c) => c.name === "vec")) db.exec("ALTER TABLE rule_book ADD COLUMN vec BLOB");
  if (!rcols.some((c) => c.name === "scope")) db.exec("ALTER TABLE rule_book ADD COLUMN scope TEXT NOT NULL DEFAULT 'long'");
  if (!rcols.some((c) => c.name === "expires_at")) db.exec("ALTER TABLE rule_book ADD COLUMN expires_at TEXT NOT NULL DEFAULT ''");
  const scols = db.prepare("PRAGMA table_info(style_samples)").all() as { name: string }[];
  if (!scols.some((c) => c.name === "anchored")) {
    db.exec("ALTER TABLE style_samples ADD COLUMN anchored INTEGER NOT NULL DEFAULT 0");
  }
}

export function setEpisodeVec(id: number, vec: Buffer): void {
  if (!db) return;
  db.prepare("UPDATE episodes SET vec=? WHERE id=?").run(vec, id);
  if (epVecIndexOn) upsertVecRow(db, "episodes_vec", id, vec);
}
export function episodesNeedingVec(limit = 500): { id: number; text: string }[] {
  if (!db) return [];
  const rows = db.prepare("SELECT id, content, entities, time_note FROM episodes WHERE vec IS NULL ORDER BY id DESC LIMIT ?").all(limit) as { id: number; content: string; entities: string; time_note: string }[];
  return rows.map((r) => ({ id: r.id, text: [r.content, r.entities, r.time_note].filter(Boolean).join(" ") }));
}

function localDay(): string {
  return appDayKey();
}

export function recordUsage(
  promptTokens: number,
  completionTokens: number,
  model = "deepseek-chat",
  meta?: { cachedTokens?: number; slot?: string; caller?: string; detailOnly?: boolean },
): void {
  if (!db) return;
  const day = localDay();
  const pTok = Math.max(0, promptTokens | 0);
  const cTok = Math.max(0, completionTokens | 0);
  const hitTok = Math.max(0, Math.min(pTok, (meta?.cachedTokens ?? 0) | 0));
  if (!meta?.detailOnly) {
    db.prepare(`
      INSERT INTO usage_daily (day, model, calls, prompt_tokens, cached_tokens, completion_tokens)
      VALUES (?,?,1,?,?,?)
      ON CONFLICT(day, model) DO UPDATE SET
        calls = calls + 1,
        prompt_tokens = prompt_tokens + excluded.prompt_tokens,
        cached_tokens = cached_tokens + excluded.cached_tokens,
        completion_tokens = completion_tokens + excluded.completion_tokens
    `).run(day, model, pTok, hitTok, cTok);
  }
  const slot = (meta?.slot || "chat").slice(0, 40);
  const caller = (meta?.caller || slot).slice(0, 64);
  try {
    db.prepare(`
      INSERT INTO usage_daily_detail (day, slot, caller, model, calls, prompt_tokens, cached_tokens, completion_tokens)
      VALUES (?,?,?,?,1,?,?,?)
      ON CONFLICT(day, slot, caller, model) DO UPDATE SET
        calls = calls + 1,
        prompt_tokens = prompt_tokens + excluded.prompt_tokens,
        cached_tokens = cached_tokens + excluded.cached_tokens,
        completion_tokens = completion_tokens + excluded.completion_tokens
    `).run(day, slot, caller, model, pTok, hitTok, cTok);
  } catch {  }
}

export interface UsageDay {
  day: string;
  calls: number;
  prompt_tokens: number;
  cached_tokens?: number;
  completion_tokens: number;
  cost_cny?: number;
}

export interface UsageModuleItem {
  slot: string;
  caller: string;
  model: string;
  calls: number;
  prompt_tokens: number;
  cached_tokens: number;
  completion_tokens: number;
  cost_cny: number;
}

export function usageByDay(limit = 30): UsageDay[] {
  if (!db) return [];
  const rows = db.prepare(`
    SELECT day, model, calls, prompt_tokens, COALESCE(cached_tokens, 0) AS cached_tokens, completion_tokens
    FROM usage_daily
    WHERE day IN (SELECT DISTINCT day FROM usage_daily ORDER BY day DESC LIMIT ?)
    ORDER BY day DESC
  `).all(limit) as { day: string; model: string; calls: number; prompt_tokens: number; cached_tokens: number; completion_tokens: number }[];
  const byDay = new Map<string, UsageDay>();
  for (const r of rows) {
    const cost = estimateCostCny(r.prompt_tokens, r.completion_tokens, r.cached_tokens, r.model);
    const cur = byDay.get(r.day);
    if (cur) {
      cur.calls += r.calls;
      cur.prompt_tokens += r.prompt_tokens;
      cur.cached_tokens = (cur.cached_tokens ?? 0) + r.cached_tokens;
      cur.completion_tokens += r.completion_tokens;
      cur.cost_cny = Number(((cur.cost_cny ?? 0) + cost).toFixed(4));
    } else {
      byDay.set(r.day, {
        day: r.day,
        calls: r.calls,
        prompt_tokens: r.prompt_tokens,
        cached_tokens: r.cached_tokens,
        completion_tokens: r.completion_tokens,
        cost_cny: Number(cost.toFixed(4)),
      });
    }
  }
  return [...byDay.values()];
}

export function usageTodayCostCny(): number {
  if (!db) return 0;
  const rows = db.prepare(`
    SELECT model, prompt_tokens, COALESCE(cached_tokens, 0) AS cached_tokens, completion_tokens
    FROM usage_daily WHERE day = ?
  `).all(localDay()) as { model: string; prompt_tokens: number; cached_tokens: number; completion_tokens: number }[];
  let sum = 0;
  for (const r of rows) {
    sum += estimateCostCny(r.prompt_tokens, r.completion_tokens, r.cached_tokens, r.model);
  }
  return Number(sum.toFixed(4));
}

export function usageMonthCostCny(): number {
  if (!db) return 0;
  const monthPrefix = `${localDay().slice(0, 7)}-%`;
  const rows = db.prepare(`
    SELECT model, prompt_tokens, COALESCE(cached_tokens, 0) AS cached_tokens, completion_tokens
    FROM usage_daily WHERE day LIKE ?
  `).all(monthPrefix) as { model: string; prompt_tokens: number; cached_tokens: number; completion_tokens: number }[];
  let sum = 0;
  for (const r of rows) {
    sum += estimateCostCny(r.prompt_tokens, r.completion_tokens, r.cached_tokens, r.model);
  }
  return Number(sum.toFixed(4));
}

export function usageByModuleToday(day = localDay(), limit = 20): UsageModuleItem[] {
  if (!db) return [];
  try {
    const rows = db.prepare(`
      SELECT slot, caller, model, calls, prompt_tokens, cached_tokens, completion_tokens
      FROM usage_daily_detail WHERE day = ?
    `).all(day) as { slot: string; caller: string; model: string; calls: number; prompt_tokens: number; cached_tokens: number; completion_tokens: number }[];
    return rows
      .map((r) => ({
        ...r,
        cost_cny: Number(estimateCostCny(r.prompt_tokens, r.completion_tokens, r.cached_tokens, r.model).toFixed(4)),
      }))
      .sort((a, b) => (b.cost_cny - a.cost_cny) || (b.calls - a.calls))
      .slice(0, limit);
  } catch {
    return [];
  }
}

export function usageTotal(): UsageDay {
  const empty: UsageDay = { day: "合计", calls: 0, prompt_tokens: 0, cached_tokens: 0, completion_tokens: 0, cost_cny: 0 };
  if (!db) return empty;
  const rows = db.prepare(`
    SELECT model, SUM(calls) AS calls, SUM(prompt_tokens) AS prompt_tokens,
           SUM(COALESCE(cached_tokens, 0)) AS cached_tokens, SUM(completion_tokens) AS completion_tokens
    FROM usage_daily GROUP BY model
  `).all() as { model: string; calls: number | null; prompt_tokens: number | null; cached_tokens: number | null; completion_tokens: number | null }[];
  let calls = 0, prompt = 0, cached = 0, comp = 0, cost = 0;
  for (const r of rows) {
    const p = r.prompt_tokens ?? 0;
    const h = r.cached_tokens ?? 0;
    const c = r.completion_tokens ?? 0;
    calls += r.calls ?? 0;
    prompt += p;
    cached += h;
    comp += c;
    cost += estimateCostCny(p, c, h, r.model);
  }
  return { day: "合计", calls, prompt_tokens: prompt, cached_tokens: cached, completion_tokens: comp, cost_cny: Number(cost.toFixed(4)) };
}

export const STYLE_SAMPLE_GAP_MS = 10 * 60_000;

export function addStyleSampleTo(
  database: Pick<Database.Database, "prepare">,
  content: string,
  keep = 14,
  now = Date.now(),
): void {
  const t = (content || "").trim();
  if (!t) return;
  const last = database.prepare("SELECT content, created_at FROM style_samples ORDER BY id DESC LIMIT 1").get() as
    { content: string; created_at: string } | undefined;
  if (last && last.content === t) return;
  if (last && now - Date.parse(last.created_at) < STYLE_SAMPLE_GAP_MS) return;
  database.prepare("INSERT INTO style_samples (content, created_at) VALUES (?,?)").run(t, new Date(now).toISOString());
  database.prepare(`
    DELETE FROM style_samples
    WHERE anchored = 0
      AND id NOT IN (SELECT id FROM style_samples WHERE anchored = 0 ORDER BY id DESC LIMIT ?)
  `).run(keep);
}

export function setStyleAnchorTo(
  database: Pick<Database.Database, "prepare">, id: number, on: boolean,
): void {
  database.prepare("UPDATE style_samples SET anchored=? WHERE id=?").run(on ? 1 : 0, id);
}
export function setStyleAnchor(id: number, on: boolean): void {
  if (db) setStyleAnchorTo(db, id, on);
}

export interface StyleSampleRow { id: number; content: string; createdAt: string; anchored: boolean }

export function listStyleSamplesFrom(database: Pick<Database.Database, "prepare">): StyleSampleRow[] {
  return (database.prepare(
    "SELECT id, content, created_at, anchored FROM style_samples ORDER BY anchored DESC, id DESC",
  ).all() as { id: number; content: string; created_at: string; anchored: number }[])
    .map((r) => ({ id: r.id, content: r.content, createdAt: r.created_at, anchored: r.anchored === 1 }));
}
export function listStyleSamples(): StyleSampleRow[] { return db ? listStyleSamplesFrom(db) : []; }

export function removeStyleSampleFrom(database: Pick<Database.Database, "prepare">, id: number): void {
  database.prepare("DELETE FROM style_samples WHERE id=?").run(id);
}
export function removeStyleSample(id: number): void { if (db) removeStyleSampleFrom(db, id); }

export function countStyleAnchorsIn(database: Pick<Database.Database, "prepare">): number {
  return (database.prepare("SELECT COUNT(*) AS n FROM style_samples WHERE anchored=1").get() as { n: number }).n;
}
export function countStyleAnchors(): number { return db ? countStyleAnchorsIn(db) : 0; }

export function addStyleSample(content: string, keep = 14): void {
  if (!db) return;
  addStyleSampleTo(db, content, keep);
}
export function pickStyleSamples(n = 2): string[] { return db ? pickStyleSamplesFrom(db, n) : []; }

export function pickStyleSamplesFrom(database: Pick<Database.Database, "prepare">, n = 2): string[] {
  const shuffle = (a: string[]): string[] => {
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };
  const col = (sql: string): string[] =>
    (database.prepare(sql).all() as { content: string }[]).map((r) => r.content);
  const anchors = shuffle(col("SELECT content FROM style_samples WHERE anchored=1 ORDER BY id DESC LIMIT 12"));
  if (anchors.length >= n) return anchors.slice(0, n);
  const auto = shuffle(col("SELECT content FROM style_samples WHERE anchored=0 ORDER BY id DESC LIMIT 12"));
  return [...anchors, ...auto].slice(0, n);
}

export type ConvoTurn = { role: "user" | "assistant"; content: string };
type ConvoDatabase = Pick<Database.Database, "prepare">;

export function personaConversationKey(baseId: string, personaId?: string): string {
  const pid = (personaId || "").trim();
  if (!pid || pid === "default") return baseId;
  return `${baseId}::persona:${pid}`;
}

export function saveConvoTo(database: ConvoDatabase, turns: ConvoTurn[], summary: string, id: string): void {
  const now = Date.now();
  database.prepare(`
    INSERT INTO convo_state (id, turns, summary, updated_ms, updated_at) VALUES (?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET turns=excluded.turns, summary=excluded.summary, updated_ms=excluded.updated_ms, updated_at=excluded.updated_at
  `).run(id, JSON.stringify(turns), summary || "", now, new Date(now).toISOString());
}

export function loadConvoFrom(database: ConvoDatabase, id: string): { turns: ConvoTurn[]; summary: string; ageMs: number } | null {
  const row = database.prepare("SELECT turns, summary, updated_ms FROM convo_state WHERE id=?").get(id) as
    { turns: string; summary: string; updated_ms: number } | undefined;
  if (!row) return null;
  let turns: ConvoTurn[] = [];
  try { turns = JSON.parse(row.turns || "[]"); } catch { turns = []; }
  return { turns, summary: row.summary || "", ageMs: Date.now() - (row.updated_ms || 0) };
}

export function saveConvo(turns: ConvoTurn[], summary: string, id = "default"): void {
  if (!db) return;
  saveConvoTo(db, turns, summary, id);
}

export function loadConvo(id = "default"): { turns: ConvoTurn[]; summary: string; ageMs: number } | null {
  if (!db) return null;
  return loadConvoFrom(db, id);
}

export function saveRuntimeState(id: string, value: unknown): void {
  if (!db) return;
  const now = Date.now();
  db.prepare(`
    INSERT INTO runtime_state (id, value, updated_ms, updated_at) VALUES (?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET value=excluded.value, updated_ms=excluded.updated_ms, updated_at=excluded.updated_at
  `).run(id, JSON.stringify(value ?? {}), now, new Date(now).toISOString());
}

export function loadRuntimeState<T = unknown>(id: string): { value: T; ageMs: number } | null {
  if (!db) return null;
  const r = db.prepare("SELECT value, updated_ms FROM runtime_state WHERE id=?").get(id) as
    { value: string; updated_ms: number } | undefined;
  if (!r) return null;
  try {
    return { value: JSON.parse(r.value) as T, ageMs: Date.now() - (r.updated_ms || 0) };
  } catch {
    return null;
  }
}

export type MessageArchiveKind = "user" | "assistant" | "proactive" | "idle_thought";
export interface MessageArchiveItem {
  id: number;
  at: string;
  kind: MessageArchiveKind;
  text: string;
  emotion: string;
  meta: Record<string, unknown>;
  personaId?: string;
}

export function addMessageArchive(input: { kind: MessageArchiveKind; text: string; emotion?: string; meta?: Record<string, unknown>; personaId?: string }): MessageArchiveItem | null {
  if (!db) return null;
  const text = (input.text || "").trim();
  if (!text) return null;
  const at = new Date().toISOString();
  const meta = input.meta ?? {};
  const personaId = (input.personaId || "").trim();
  const info = db.prepare("INSERT INTO message_archive (at, kind, text, emotion, meta, persona_id) VALUES (?,?,?,?,?,?)")
    .run(at, input.kind, text, input.emotion || "", JSON.stringify(meta), personaId);
  return { id: Number(info.lastInsertRowid), at, kind: input.kind, text, emotion: input.emotion || "", meta, ...(personaId ? { personaId } : {}) };
}

export function updateMessageArchiveMeta(id: number, patch: Record<string, unknown>): MessageArchiveItem | null {
  if (!db || !Number.isFinite(id) || id <= 0) return null;
  const row = db.prepare("SELECT * FROM message_archive WHERE id = ?").get(id) as
    { id: number; at: string; kind: MessageArchiveKind; text: string; emotion: string; meta: string; persona_id?: string } | undefined;
  if (!row) return null;
  let prev: Record<string, unknown> = {};
  try { prev = JSON.parse(row.meta || "{}"); } catch { prev = {}; }
  const next = { ...prev, ...patch };
  db.prepare("UPDATE message_archive SET meta = ? WHERE id = ?").run(JSON.stringify(next), id);
  const pid = (row.persona_id || "").trim();
  return { id: row.id, at: row.at, kind: row.kind, text: row.text, emotion: row.emotion || "", meta: next, ...(pid ? { personaId: pid } : {}) };
}

export function listMessageArchive(limit = 300, personaId?: string): MessageArchiveItem[] {
  if (!db) return [];
  const safeLimit = Math.max(20, Math.min(1000, Math.round(Number.isFinite(limit) ? limit : 300)));
  const pid = (personaId || "").trim();
  let rows: { id: number; at: string; kind: MessageArchiveKind; text: string; emotion: string; meta: string; persona_id?: string }[];
  if (pid && pid !== "all") {
    rows = pid === "default"
      ? (db.prepare("SELECT * FROM message_archive WHERE persona_id = '' OR persona_id = 'default' ORDER BY id DESC LIMIT ?").all(safeLimit) as typeof rows)
      : (db.prepare("SELECT * FROM message_archive WHERE persona_id = ? ORDER BY id DESC LIMIT ?").all(pid, safeLimit) as typeof rows);
  } else {
    rows = db.prepare("SELECT * FROM message_archive ORDER BY id DESC LIMIT ?").all(safeLimit) as typeof rows;
  }
  return rows.reverse().map((r) => {
    let meta: Record<string, unknown> = {};
    try { meta = JSON.parse(r.meta || "{}"); } catch { meta = {}; }
    const rowPid = (r.persona_id || "").trim();
    return { id: r.id, at: r.at, kind: r.kind, text: r.text, emotion: r.emotion || "", meta, ...(rowPid ? { personaId: rowPid } : {}) };
  });
}

export function countFacts(): number {
  if (!db) return 0;
  return (db.prepare("SELECT COUNT(*) AS n FROM profile WHERE superseded_by=0").get() as { n: number }).n;
}

export function listFacts(): Fact[] {
  if (!db) return [];
  return db.prepare("SELECT * FROM profile WHERE superseded_by=0 ORDER BY id").all() as Fact[];
}

export function listSupersededFacts(): (Fact & { superseded_by: number })[] {
  if (!db) return [];
  return db.prepare("SELECT * FROM profile WHERE superseded_by<>0 ORDER BY id")
    .all() as (Fact & { superseded_by: number })[];
}

export function earliestMemoryMs(): number {
  if (!db) return 0;
  const a = (db.prepare("SELECT MIN(created_at) AS m FROM profile").get() as { m: string | null }).m;
  const b = (db.prepare("SELECT MIN(created_at) AS m FROM episodes").get() as { m: string | null }).m;
  const times = [a, b].filter(Boolean).map((s) => new Date(s as string).getTime());
  return times.length ? Math.min(...times) : 0;
}

export function addFact(content: string, category = "其他"): Fact | null {
  if (!db) return null;
  const text = content.trim();
  if (!text) return null;
  const now = new Date().toISOString();
  const dup = db.prepare("SELECT * FROM profile WHERE category=? AND content=? AND superseded_by=0").get(category, text) as Fact | undefined;
  if (dup) {
    db.prepare("UPDATE profile SET updated_at=? WHERE id=?").run(now, dup.id);
    console.log(`[记忆] 画像已存在(跳过重复) [${category}] ${text}`);
    return db.prepare("SELECT * FROM profile WHERE id=?").get(dup.id) as Fact;
  }
  const info = db
    .prepare("INSERT INTO profile (category, content, created_at, updated_at) VALUES (?,?,?,?)")
    .run(category, text, now, now);
  console.log(`[记忆] +画像 [${category}] ${text}`);
  if (entityGraphReady()) {
    try { ingestProfileFactToGraph(text, category, { sourceChannel: "memory_profile" }); } catch {  }
  }
  return db.prepare("SELECT * FROM profile WHERE id=?").get(info.lastInsertRowid) as Fact;
}

export function removeFact(id: number): void {
  db?.prepare("DELETE FROM profile WHERE id=?").run(id);
}

export function supersedeFact(oldId: number, newId: number): boolean {
  if (!db || !(oldId > 0) || !(newId > 0) || oldId === newId) return false;
  const info = db.prepare("UPDATE profile SET superseded_by=?, updated_at=? WHERE id=? AND superseded_by=0")
    .run(newId, new Date().toISOString(), oldId);
  return info.changes > 0;
}

export function acceptsReplaces(
  target: { id: number; category: string } | undefined,
  newCategory: string,
): boolean {
  if (!target) return false;
  return normCat(target.category) === normCat(newCategory);
}

export function updateFact(id: number, content: string, category: string): void {
  if (!db) return;
  const text = content.trim();
  if (!text) return;
  db.prepare("UPDATE profile SET content=?, category=?, updated_at=? WHERE id=?")
    .run(text, category || "其他", new Date().toISOString(), id);
}

export function clearFacts(): void {
  db?.prepare("DELETE FROM profile").run();
}

export function setFactVec(id: number, vec: Buffer): void { db?.prepare("UPDATE profile SET vec=? WHERE id=?").run(vec, id); }
export function factsNeedingVec(limit = 500): { id: number; text: string }[] {
  if (!db) return [];
  return (db.prepare("SELECT id, content FROM profile WHERE vec IS NULL ORDER BY id DESC LIMIT ?").all(limit) as { id: number; content: string }[])
    .map((r) => ({ id: r.id, text: r.content }));
}

const PROFILE_FILTER_CATS = new Set(["喜好"]);
const PROFILE_SEM_THRESHOLD = 0.42;

export function activeFactRowsFrom(database: Pick<Database.Database, "prepare">): (Fact & { vec?: Buffer })[] {
  return database.prepare("SELECT * FROM profile WHERE superseded_by=0 ORDER BY id").all() as (Fact & { vec?: Buffer })[];
}

export function formatFactLine(
  f: Pick<Fact, "category" | "content" | "updated_at" | "created_at">,
  now = Date.now(),
): string {
  const raw = String(f.updated_at || f.created_at || "").trim();
  const ym = /^\d{4}-\d{2}/.test(raw) ? raw.slice(0, 7) : "";
  const freshness = evaluateFactFreshness(f, now);
  const suffix = freshness.staleHint ? `（${freshness.staleHint}）` : "";
  return ym ? `· [${f.category}·${ym}记] ${f.content}${suffix}` : `· [${f.category}] ${f.content}${suffix}`;
}

export function listStaleTemporaryProfileFacts(now = Date.now()) {
  if (!db) return [];
  return findStaleTemporaryFacts(activeFactRowsFrom(db), now).map((f) => ({
    id: f.id,
    category: f.category,
    content: f.content,
    ageDays: f.ageDays,
    staleHint: f.staleHint,
    updatedAt: f.updated_at || f.created_at || "",
  }));
}

export function profileForPromptRelevant(
  queryVec: Float32Array | null,
  maxLikes = 6,
  opts?: { memoryScope?: PersonaMemoryScope; now?: number },
): string {
  if (!db) return "";
  const now = opts?.now ?? Date.now();
  const scope = opts?.memoryScope ?? "shared";
  const facts = filterFactsForPersonaScope(activeFactRowsFrom(db), scope);
  if (facts.length === 0) return "";
  if (!queryVec) {
    return facts
      .filter((f) => getMemoryControl("fact", f.id) !== "faded")
      .map((f) => formatFactLine(f, now))
      .join("\n");
  }
  const always: Fact[] = [];
  const likes: { f: Fact; sem: number; rank: number }[] = [];
  for (const f of facts) {
    const ctrl = getMemoryControl("fact", f.id);
    if (ctrl === "faded") continue;
    if (ctrl === "pinned" || !PROFILE_FILTER_CATS.has(f.category)) { always.push(f); continue; }
    const sem = f.vec ? dotUnit(queryVec, blobToVec(f.vec)) : 0;
    const freshness = evaluateFactFreshness(f, now);
    likes.push({ f, sem, rank: sem * freshness.weight * memoryControlMultiplier("fact", f.id) });
  }
  const picked = likes
    .filter((x) => x.sem >= PROFILE_SEM_THRESHOLD)
    .sort((a, b) => b.rank - a.rank)
    .slice(0, maxLikes)
    .map((x) => x.f);
  console.log(`[画像] 按需注入(${scope === "isolated" ? "独立视野" : "共享视野"})：常驻${always.length}条 + 相关喜好${picked.length}/${likes.length}条`);
  return [...always, ...picked].map((f) => formatFactLine(f, now)).join("\n");
}

export function countEpisodes(): number {
  if (!db) return 0;
  return (db.prepare("SELECT COUNT(*) AS n FROM episodes").get() as { n: number }).n;
}

export function backupMemoryNow(tag: string): string | null {
  return db ? backupSqliteDatabase(db, DB_PATH, undefined, new Date(), tag) : null;
}

export function recentOwnerMatters(limit = 3, withinDays = 30): Episode[] {
  if (!db) return [];
  const since = new Date(Date.now() - withinDays * 86_400_000).toISOString();
  return db.prepare(`SELECT * FROM episodes WHERE kind='他的事'
    AND COALESCE(NULLIF(happened_at, ''), created_at) >= ?
    ORDER BY COALESCE(NULLIF(happened_at, ''), created_at) DESC, id DESC LIMIT ?`).all(since, limit) as Episode[];
}

export function recentOwnerMessages(days = 14, limit = 2000): string[] {
  if (!db) return [];
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  return (db.prepare(`SELECT text, meta FROM message_archive WHERE kind='user' AND at >= ? ORDER BY id DESC LIMIT ?`).all(since, limit) as { text: string; meta: string }[])
    .filter((r) => { try { return (JSON.parse(r.meta || "{}") as { speaker?: string }).speaker !== "guest"; } catch { return true; } })
    .map((r) => r.text);
}

export function listEpisodes(limit = 200): Episode[] {
  if (!db) return [];
  return db.prepare("SELECT * FROM episodes ORDER BY created_at DESC, id DESC LIMIT ?").all(limit) as Episode[];
}

export function emotionToValence(emotion?: string, content?: string): number {
  const e = String(emotion || "").trim().toLowerCase();
  if (e === "excited" || e === "thrilled" || /兴奋|激动|惊喜|超开心/.test(e)) return 0.88;
  if (e === "happy" || e === "joy" || e === "amused" || /开心|高兴|愉快|乐/.test(e)) return 0.72;
  if (e === "content" || e === "grateful" || e === "proud" || e === "warm" || /满足|欣慰|温暖|感动|顺利/.test(e)) return 0.56;
  if (e === "curious" || e === "interested" || e === "hopeful" || /好奇|期待|感兴趣/.test(e)) return 0.30;
  if (e === "calm" || e === "relaxed" || e === "peaceful" || /平静|放松|安稳/.test(e)) return 0.14;
  if (e === "tired" || e === "sleepy" || e === "bored" || /累|疲惫|困|乏|无聊/.test(e)) return -0.36;
  if (e === "anxious" || e === "worried" || e === "stressed" || e === "nervous" || /焦虑|紧张|担心|压力/.test(e)) return -0.54;
  if (e === "sad" || e === "lonely" || e === "down" || e === "upset" || /难过|低落|委屈|孤单|失落|伤心/.test(e)) return -0.72;
  if (e === "angry" || e === "frustrated" || e === "annoyed" || /生气|烦躁|郁闷|恼火|崩溃/.test(e)) return -0.82;
  if (content) {
    const pos = /开心|高兴|搞定|通过|顺利|好评|喜欢|太棒|舒服|满意|收获|拿下/.test(content);
    const neg = /难过|焦虑|累死|崩溃|头疼|失眠|烦死|担心|迟到|搞砸|好累|压力大/.test(content);
    if (pos && !neg) return 0.22;
    if (neg && !pos) return -0.24;
  }
  return 0;
}

export function listStarField(): {
  id: number;
  kind: string;
  importance: number;
  created_at: string;
  emotion: string;
  valence: number;
  type: string;
  entities: string[];
  snippet: string;
}[] {
  if (!db) return [];
  const rows = db
    .prepare("SELECT id, kind, type, importance, created_at, emotion, entities, content FROM episodes ORDER BY created_at ASC, id ASC")
    .all() as Pick<Episode, "id" | "kind" | "type" | "importance" | "created_at" | "emotion" | "entities" | "content">[];
  return rows
    .filter((r) => !hiddenStarReason(r.content))
    .map((r) => ({
      id: r.id,
      kind: r.kind || "互动",
      type: r.type || "经历",
      importance: r.importance,
      created_at: r.created_at,
      emotion: r.emotion || "neutral",
      valence: emotionToValence(r.emotion, r.content),
      entities: splitEntities(r.entities).slice(0, 6),
      snippet: r.content.replace(/\s+/g, " ").trim().slice(0, 64),
    }));
}

export function getEpisodeById(id: number): Episode | null {
  if (!db) return null;
  return (db.prepare("SELECT id, type, content, entities, emotion, importance, created_at, happened_at, time_note, last_seen, kind, self_gist FROM episodes WHERE id=?").get(id) as Episode | undefined) ?? null;
}

function splitEntities(s?: string): string[] {
  return (s || "").split(/[,，、;；\s]+/).map((x) => x.trim()).filter(Boolean);
}

export function relatedEpisodes(id: number, limit = 8): { id: number; shared: string }[] {
  if (!db) return [];
  const me = db.prepare("SELECT entities FROM episodes WHERE id=?").get(id) as { entities: string } | undefined;
  const mine = splitEntities(me?.entities);
  if (!mine.length) return [];
  const rows = db.prepare("SELECT id, entities, created_at, content FROM episodes WHERE id != ? AND entities != ''").all(id) as { id: number; entities: string; created_at: string; content: string }[];
  const scored: { id: number; shared: string; n: number; t: string }[] = [];
  for (const r of rows) {
    if (hiddenStarReason(r.content)) continue;
    const theirs = splitEntities(r.entities);
    const hit = mine.filter((e) => theirs.includes(e));
    if (hit.length) scored.push({ id: r.id, shared: hit[0], n: hit.length, t: r.created_at });
  }
  scored.sort((a, b) => b.n - a.n || (a.t < b.t ? 1 : -1));
  return scored.slice(0, limit).map(({ id: rid, shared }) => ({ id: rid, shared }));
}

export function selfEpisodesSince(sinceMs: number, limit = 3): Episode[] {
  if (!db) return [];
  return db.prepare(
    "SELECT * FROM episodes WHERE kind LIKE '自我%' AND created_at > ? ORDER BY created_at DESC, id DESC LIMIT ?",
  ).all(new Date(sinceMs).toISOString(), limit) as Episode[];
}

export function weightyEpisodes(limit = 6): Episode[] {
  if (!db) return [];
  return db.prepare(
    "SELECT * FROM episodes WHERE kind='互动' AND importance >= 3 AND emotion NOT IN ('neutral','calm','') ORDER BY importance DESC, created_at DESC LIMIT ?",
  ).all(limit) as Episode[];
}

export function addEpisode(
  content: string,
  opts: {
    type?: string; entities?: string; emotion?: string; importance?: number; at?: string;
    happened_at?: string; time_note?: string; kind?: string; self_gist?: string; basis?: EpisodeBasis;
    evidence?: readonly { kind: string; what: string; at: number }[];
    speaker?: string;
    speaker_person_id?: number;
  } = {},
): Episode | null {
  if (!db) return null;
  const text = content.trim();
  if (!text) return null;
  const now = opts.at || new Date().toISOString();
  const imp = Math.max(1, Math.min(5, Math.round(opts.importance ?? 3)));
  const happened = opts.happened_at?.trim() || "";
  const note = opts.time_note?.trim() || "";
  const kind = opts.kind?.trim() || "互动";
  const gist = opts.self_gist?.trim() || "";
  const basis = normBasis(opts.basis);
  const evidence = basis === "tool" ? packEvidence(opts.evidence || []) : "";
  const speaker = opts.speaker?.trim().slice(0, 40) || "";
  const speakerPersonId = Number.isSafeInteger(opts.speaker_person_id) && (opts.speaker_person_id as number) > 0
    ? Number(opts.speaker_person_id)
    : 0;
  const info = db
    .prepare("INSERT INTO episodes (type, content, entities, emotion, importance, created_at, happened_at, time_note, last_seen, kind, self_gist, basis, evidence, speaker, speaker_person_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(opts.type?.trim() || "闲聊", text, opts.entities?.trim() || "", opts.emotion?.trim() || "", imp, now, happened, note, now, kind, gist, basis, evidence, speaker, speakerPersonId);
  console.log(`[记忆] +事件 (${kind}·${basis}·重要性${imp}${speaker ? `·说话人:${speaker}` : ""}${opts.emotion ? "·" + opts.emotion : ""}) ${text}${happened ? ` ｜发生:${happened}` : note ? ` ｜时间:${note}` : ""}${gist ? ` ｜我:${gist}` : ""}${evidence ? ` ｜🪢${unpackEvidence(evidence).length}笔` : ""}`);
  const inserted = db.prepare("SELECT * FROM episodes WHERE id=?").get(info.lastInsertRowid) as Episode;
  if (epFtsIndexOn && inserted) {
    upsertFtsRow(db, "episodes_fts", inserted.id, `${inserted.content} ${inserted.entities} ${inserted.self_gist} ${inserted.time_note}`);
  }
  return inserted;
}

export function removeEpisode(id: number): void {
  if (!db) return;
  db.prepare("DELETE FROM episodes WHERE id=?").run(id);
  if (epVecIndexOn) deleteVecRow(db, "episodes_vec", id);
  if (epFtsIndexOn) deleteFtsRow(db, "episodes_fts", id);
}

export function touchEpisode(id: number): void {
  db?.prepare("UPDATE episodes SET last_seen=? WHERE id=?").run(new Date().toISOString(), id);
}

function bigrams(s: string): Set<string> {
  const raw = (s || "").toLowerCase();
  const out = new Set<string>();
  for (const m of raw.matchAll(/[\u4e00-\u9fff]+|[a-z0-9]+(?:[-_.][a-z0-9]+)*/g)) {
    const seg = m[0];
    if (/^[a-z0-9]/.test(seg)) {
      if (seg.length >= 2) out.add(seg);
      if (/[-_.]/.test(seg)) {
        for (const part of seg.split(/[-_.]+/)) {
          if (part.length >= 2) out.add(part);
        }
      }
    } else if (seg.length === 1) {
      if (raw.trim().length === 1) out.add(seg);
    } else {
      for (let i = 0; i < seg.length - 1; i++) out.add(seg.slice(i, i + 2));
    }
  }
  return out;
}

const STOP_BIGRAMS = new Set([
  "今天", "明天", "昨天", "现在", "刚才", "以后", "最近",
  "什么", "怎么", "可以", "知道", "喜欢", "觉得", "应该", "可能",
  "我们", "你们", "他们", "这个", "那个", "一个", "一下", "一点", "有点",
  "这样", "那样", "就是", "不是", "还是", "这么", "那么", "为什",
]);

const SEM_THRESHOLD = 0.55;
function blobToVec(b: Buffer): Float32Array { const ab = new ArrayBuffer(b.length); new Uint8Array(ab).set(b); return new Float32Array(ab); }

const HALF_LIFE_DAYS = 14;

export function scoreEpisodeFor(
  e: Pick<Episode, "content" | "entities" | "self_gist" | "time_note" | "created_at" | "importance">,
  queryBigrams: readonly string[], sem: number, now: number,
): { pass: boolean; hit: number; score: number } {
  const eg = bigrams(`${e.content} ${e.entities} ${e.self_gist} ${e.time_note}`);
  let hit = 0; for (const g of queryBigrams) if (eg.has(g)) hit++;
  const relevance = queryBigrams.length ? hit / queryBigrams.length : 0;
  const ageDays = Math.max(0, (now - new Date(e.created_at).getTime()) / 86400000);
  const recency = Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
  const kw = Math.min(KW_CAP, hit * KW_PER_HIT);
  const rel = Math.max(relevance, sem) + kw;
  const importance = (e.importance / 5) * IMPORTANCE_SPAN;
  return { pass: hit >= 2 || sem >= SEM_THRESHOLD, hit, score: rel + recency * 0.5 + importance };
}

export const KW_PER_HIT = 0.05;
const KW_CAP = 0.3;

export const IMPORTANCE_SPAN = 0.04;

export function queryBigramsOf(queryText: string): string[] {
  return [...bigrams(queryText)].filter((g) => !STOP_BIGRAMS.has(g));
}

export interface Recalled { e: Episode; sem: number; hit: number; score: number }

export function recallEpisodesScored(queryText: string, queryVec: Float32Array | null, k = 3): Recalled[] {
  if (!db) return [];
  const candidateIds = new Set<number>();
  if (epVecIndexOn && queryVec) {
    for (const id of queryVecTopK(db, "episodes_vec", queryVec, 80)) candidateIds.add(id);
  }
  if (epFtsIndexOn && queryText) {
    const ftsQ = buildCjkFtsOrQuery(queryText);
    if (ftsQ) {
      for (const id of queryFtsTopK(db, "episodes_fts", ftsQ, 80)) candidateIds.add(id);
    }
  }
  const recentLimit = candidateIds.size > 0 ? 250 : 500;
  const recentRows = db.prepare(
    "SELECT * FROM episodes WHERE kind IN ('互动','自我事件','录屏','他的事') ORDER BY created_at DESC, id DESC LIMIT ?",
  ).all(recentLimit) as (Episode & { vec?: Buffer })[];
  const byId = new Map<number, Episode & { vec?: Buffer }>();
  for (const r of recentRows) byId.set(r.id, r);

  const missingIds = [...candidateIds].filter((id) => !byId.has(id));
  if (missingIds.length > 0) {
    const placeholders = missingIds.map(() => "?").join(",");
    const extraRows = db.prepare(
      `SELECT * FROM episodes WHERE id IN (${placeholders}) AND kind IN ('互动','自我事件','录屏','他的事')`,
    ).all(...missingIds) as (Episode & { vec?: Buffer })[];
    for (const r of extraRows) byId.set(r.id, r);
  }
  const all = [...byId.values()];
  if (all.length === 0) return [];
  const q = queryBigramsOf(queryText);
  const now = Date.now();
  const scored = all.map((e) => {
    const sem = (queryVec && e.vec) ? dotUnit(queryVec, blobToVec(e.vec)) : 0;
    const base = scoreEpisodeFor(e, q, sem, now);
    const ctrl = getMemoryControl("episode", e.id);
    const mult = memoryControlMultiplier("episode", e.id);
    const pass = base.pass || (ctrl === "pinned" && (base.hit >= 1 || sem >= SEM_THRESHOLD * 0.85));
    const score = ctrl === "pinned" ? base.score * mult + 0.25 : base.score * mult;
    return { e, sem, hit: base.hit, pass, score };
  });
  return scored.filter((x) => x.pass).sort((a, b) => b.score - a.score).slice(0, k)
    .map(({ e, sem, hit, score }) => ({ e, sem, hit, score }));
}

export function recallMissedTheWords(picked: readonly Recalled[]): boolean {
  return picked.length > 0 && picked.every((x) => x.hit === 0);
}

export function recallEpisodesHybrid(queryText: string, queryVec: Float32Array | null, k = 3): Episode[] {
  return notePicked(recallEpisodesScored(queryText, queryVec, k));
}

export function notePicked(picked: readonly Recalled[]): Episode[] {
  for (const x of picked) {
    touchEpisode(x.e.id);
    console.log(`[向量] 召回 #${x.e.id}（语义${x.sem.toFixed(2)}/关键词命中${x.hit}）：${x.e.content.slice(0, 20)}`);
  }
  return picked.map((x) => x.e);
}

export const LONG_RULE_SEM_THRESHOLD = 0.62;
export const SHORT_RULE_SEM_THRESHOLD = 0.72;
export const SHORT_RULE_TTL_MS = 24 * 3600_000;
export const SHORT_RULE_MAX_ACTIVE = 12;

const SHORT_RULE_TOPIC_CUE =
  /^(?:帮(?:用户|主人)|替(?:用户|主人)|(?:继续|重新)(?:做|完成|处理|跑|执行|检查|修|改)|在\s*(?:playwright|浏览器|桌面|电脑)[^，。]{0,16}(?:查看|完成|执行|操作|处理|提交))|(?:第[一二三四五六七八九十\d]+[章页节批步回]|剩余|未提交|没提交|这一(?:轮|次|批|份)|这次|本次|当前窗口|刚建的)/i;

export function classifyRuleScope(topic: string, content: string, isJobFocus = false): RuleScope {
  if (isJobFocus) return "short";
  const t = String(topic || "").trim();
  const c = String(content || "").trim();
  if (SHORT_RULE_TOPIC_CUE.test(t) || /(?:用户叫停时|等用户说继续|先给用户确认|点头后再提交|未提交的|剩余题目)/.test(c)) {
    return "short";
  }
  return "long";
}

function normRuleScope(v?: string): RuleScope {
  return v === "short" ? "short" : "long";
}

export function pruneExpiredRules(nowMs = Date.now()): number {
  if (!db) return 0;
  const nowIso = new Date(nowMs).toISOString();
  const res = db.prepare("DELETE FROM rule_book WHERE scope='short' AND expires_at != '' AND expires_at <= ?").run(nowIso);
  let removed = res.changes;
  const shorts = db.prepare("SELECT id FROM rule_book WHERE scope='short' ORDER BY updated_at DESC, id DESC").all() as { id: number }[];
  if (shorts.length > SHORT_RULE_MAX_ACTIVE) {
    const staleIds = shorts.slice(SHORT_RULE_MAX_ACTIVE).map((x) => x.id);
    for (const id of staleIds) {
      db.prepare("DELETE FROM rule_book WHERE id=?").run(id);
      removed++;
    }
  }
  return removed;
}

const RULE_SELECT_COLS = "id, topic, content, scope, expires_at, source, created_at, updated_at, last_used";

export function countRules(): number {
  if (!db) return 0;
  pruneExpiredRules();
  return (db.prepare("SELECT COUNT(*) AS n FROM rule_book").get() as { n: number }).n;
}

export function listRules(limit = 200): RuleMemory[] {
  if (!db) return [];
  pruneExpiredRules();
  return db.prepare(`SELECT ${RULE_SELECT_COLS} FROM rule_book ORDER BY CASE WHEN scope='long' THEN 0 ELSE 1 END, updated_at DESC, id DESC LIMIT ?`).all(limit) as RuleMemory[];
}

function ruleDice(a: string, b: string): number {
  const ga = bigrams(a.toLowerCase());
  const gb = bigrams(b.toLowerCase());
  if (!ga.size || !gb.size) return 0;
  let hit = 0;
  for (const g of ga) if (gb.has(g)) hit++;
  return (2 * hit) / (ga.size + gb.size);
}

function normRuleTopic(s: string): string {
  return (s || "").toLowerCase().replace(/[\s，。、！？,.!?；;：:""''（）()\[\]【】~…—-]+/g, "");
}

export function findMatchingRule<T extends Pick<RuleMemory, "id" | "topic" | "content" | "source"> & { scope?: RuleScope }>(
  topic: string,
  content: string,
  existing: readonly T[],
  source = "user",
  scope: RuleScope = "long",
): T | null {
  const normT = normRuleTopic(topic);
  if (!normT) return null;
  for (const r of existing) {
    if (normRuleTopic(r.topic) === normT) return r;
  }
  let best: { row: T; score: number } | null = null;
  for (const r of existing) {
    const rScope: RuleScope = r.scope === "short" ? "short" : "long";
    if (scope === "short" && rScope === "long") continue;
    const td = ruleDice(topic, r.topic);
    const cd = ruleDice(content, r.content);
    const isDup = td >= 0.55
      || (cd >= 0.65 && td >= 0.2)
      || (source === "focus" && r.source === "focus" && rScope === scope && cd >= 0.72);
    if (!isDup) continue;
    const score = Math.max(td, cd);
    if (!best || score > best.score) best = { row: r, score };
  }
  return best?.row ?? null;
}

export interface AddRuleOptions {
  scope?: RuleScope;
  ttlMs?: number;
}

export function addOrUpdateRule(topic: string, content: string, source = "user", opts: AddRuleOptions = {}): RuleMemory | null {
  if (!db) return null;
  const t = (topic || "").trim().slice(0, 120);
  const c = (content || "").trim();
  if (!t || !c) return null;
  const src = source.trim() || "user";
  const scope = normRuleScope(opts.scope);
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  pruneExpiredRules(nowMs);
  const candidates = db.prepare("SELECT id, topic, content, source, scope FROM rule_book ORDER BY updated_at DESC, id DESC LIMIT 200")
    .all() as Pick<RuleMemory, "id" | "topic" | "content" | "source" | "scope">[];
  const existing = findMatchingRule(t, c, candidates, src, scope);
  if (existing) {
    const nextScope: RuleScope = (existing.scope === "long" && scope === "short" && src === "focus") ? "long" : scope;
    const nextExp = nextScope === "short" ? new Date(nowMs + (opts.ttlMs ?? SHORT_RULE_TTL_MS)).toISOString() : "";
    db.prepare("UPDATE rule_book SET topic=?, content=?, source=?, scope=?, expires_at=?, updated_at=?, last_used=?, vec=NULL WHERE id=?")
      .run(t, c, src, nextScope, nextExp, now, now, existing.id);
    const tag = existing.topic === t ? "更新" : "合并更新";
    console.log(`[规则库] ${tag}${nextScope === "short" ? "（短期）" : ""} #${existing.id} ${t}：${c}`);
    return db.prepare(`SELECT ${RULE_SELECT_COLS} FROM rule_book WHERE id=?`).get(existing.id) as RuleMemory;
  }
  const expiresAt = scope === "short" ? new Date(nowMs + (opts.ttlMs ?? SHORT_RULE_TTL_MS)).toISOString() : "";
  const info = db.prepare("INSERT INTO rule_book (topic, content, source, scope, expires_at, created_at, updated_at, last_used) VALUES (?,?,?,?,?,?,?,?)")
    .run(t, c, src, scope, expiresAt, now, now, now);
  console.log(`[规则库] 新增${scope === "short" ? "（短期）" : ""} ${t}：${c}`);
  pruneExpiredRules(nowMs);
  return db.prepare(`SELECT ${RULE_SELECT_COLS} FROM rule_book WHERE id=?`).get(info.lastInsertRowid) as RuleMemory;
}

export function removeRule(id: number): void {
  db?.prepare("DELETE FROM rule_book WHERE id=?").run(id);
}

export function updateRule(id: number, topic: string, content: string, source = "manual", scope?: RuleScope): RuleMemory | null {
  if (!db) return null;
  const t = (topic || "").trim().slice(0, 120);
  const c = (content || "").trim();
  if (!id || !t || !c) return null;
  const cur = db.prepare("SELECT scope, expires_at FROM rule_book WHERE id=?").get(id) as { scope?: string; expires_at?: string } | undefined;
  if (!cur) return null;
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const nextScope: RuleScope = scope ? normRuleScope(scope) : normRuleScope(cur.scope);
  const nextExp = nextScope === "short"
    ? (cur.scope === "short" && cur.expires_at && Date.parse(cur.expires_at) > nowMs ? cur.expires_at : new Date(nowMs + SHORT_RULE_TTL_MS).toISOString())
    : "";
  db.prepare("UPDATE rule_book SET topic=?, content=?, source=?, scope=?, expires_at=?, updated_at=?, vec=NULL WHERE id=?")
    .run(t, c, source.trim() || "manual", nextScope, nextExp, now, id);
  return db.prepare(`SELECT ${RULE_SELECT_COLS} FROM rule_book WHERE id=?`).get(id) as RuleMemory | null;
}

export function setRuleVec(id: number, vec: Buffer): void {
  db?.prepare("UPDATE rule_book SET vec=? WHERE id=?").run(vec, id);
}

export function rulesNeedingVec(limit = 500): { id: number; text: string }[] {
  if (!db) return [];
  pruneExpiredRules();
  const rows = db.prepare("SELECT id, topic, content FROM rule_book WHERE vec IS NULL ORDER BY id DESC LIMIT ?").all(limit) as { id: number; topic: string; content: string }[];
  return rows.map((r) => ({ id: r.id, text: `${r.topic} ${r.content}` }));
}

export interface RecallRulesOptions {
  allowShort?: boolean;
  maxShort?: number;
  nowMs?: number;
}

export interface ScoredRule<T extends RuleMemory = RuleMemory> {
  r: T;
  sem: number;
  hit: number;
  topicHit: number;
  score: number;
}

export function selectRecalledRules<T extends RuleMemory & { vec?: Buffer | Float32Array | null }>(
  all: readonly T[],
  queryText: string,
  queryVec: Float32Array | null,
  k = 3,
  opts: RecallRulesOptions = {},
): ScoredRule<T>[] {
  if (!all.length || k <= 0) return [];
  const allowShort = opts.allowShort ?? true;
  const maxShort = Math.max(0, opts.maxShort ?? 1);
  const nowMs = opts.nowMs ?? Date.now();
  const q = [...bigrams(queryText.toLowerCase())].filter((g) => !STOP_BIGRAMS.has(g));
  const scored: ScoredRule<T>[] = [];
  for (const r of all) {
    const isShort = r.scope === "short";
    if (isShort) {
      if (!allowShort || maxShort === 0) continue;
      const expMs = r.expires_at ? Date.parse(r.expires_at) : NaN;
      if (Number.isFinite(expMs) && expMs <= nowMs) continue;
    }
    const tg = bigrams(r.topic.toLowerCase());
    const rg = bigrams(`${r.topic} ${r.content}`.toLowerCase());
    let hit = 0;
    let topicHit = 0;
    let strongTopicHit = 0;
    for (const g of q) {
      if (rg.has(g)) hit++;
      if (tg.has(g)) {
        topicHit++;
        if (/^[a-z0-9][a-z0-9_.-]{3,}$/.test(g)) strongTopicHit++;
      }
    }
    const relevance = q.length ? hit / q.length : 0;
    const rVec = r.vec ? (r.vec instanceof Float32Array ? r.vec : blobToVec(r.vec)) : null;
    const sem = (queryVec && rVec) ? dotUnit(queryVec, rVec) : 0;
    const pass = isShort
      ? (topicHit >= 2 || strongTopicHit >= 1 || (hit >= 3 && sem >= 0.58) || (hit >= 1 && sem >= SHORT_RULE_SEM_THRESHOLD))
      : ((topicHit >= 1 && hit >= 2) || hit >= 5 || strongTopicHit >= 1 || (topicHit >= 1 && sem >= 0.56) || sem >= LONG_RULE_SEM_THRESHOLD);
    if (!pass) continue;
    let score = Math.max(relevance, sem) + Math.min(hit, 4) * 0.06 + Math.min(topicHit, 3) * 0.04;
    if (isShort) {
      const updatedMs = Date.parse(r.updated_at || r.created_at || "");
      const ageHours = Number.isFinite(updatedMs) ? Math.max(0, (nowMs - updatedMs) / 3600_000) : 0;
      const freshness = 0.85 + 0.15 * Math.exp(-ageHours / 12);
      score *= freshness;
    }
    scored.push({ r, sem, hit, topicHit, score });
  }
  scored.sort((a, b) => b.score - a.score);
  const picked: ScoredRule<T>[] = [];
  let shortUsed = 0;
  for (const x of scored) {
    if (picked.length >= k) break;
    if (x.r.scope === "short") {
      if (shortUsed >= maxShort) continue;
      shortUsed++;
    }
    picked.push(x);
  }
  return picked;
}

export function recallRulesHybrid(queryText: string, queryVec: Float32Array | null, k = 3, opts: RecallRulesOptions = {}): RuleMemory[] {
  if (!db) return [];
  const nowMs = opts.nowMs ?? Date.now();
  pruneExpiredRules(nowMs);
  const all = db.prepare(`SELECT ${RULE_SELECT_COLS}, vec FROM rule_book ORDER BY updated_at DESC, id DESC LIMIT 300`).all() as (RuleMemory & { vec?: Buffer })[];
  const picked = selectRecalledRules(all, queryText, queryVec, k, { ...opts, nowMs });
  const now = new Date(nowMs).toISOString();
  for (const x of picked) {
    db.prepare("UPDATE rule_book SET last_used=? WHERE id=?").run(now, x.r.id);
    const scopeTag = x.r.scope === "short" ? "[短期]" : "[长期]";
    console.log(`[规则库] 召回${scopeTag} #${x.r.id}（语义${x.sem.toFixed(2)}/关键词${x.hit}/主题${x.topicHit}）：${x.r.topic}`);
  }
  return picked.map((x) => x.r);
}

export function episodeSourceMark(e: Pick<Episode, "kind" | "basis" | "self_gist"> & { evidence?: string; type?: string; speaker?: string }): string {
  if (e.kind === "自我事件" || e.basis === "inner") {
    return "【你自己独处时的事，主人不在场、他不知道】";
  }
  const sp = (e.speaker || "").trim();
  if (sp && sp !== "owner" && sp !== "主人") {
    return `【这是「${sp}」在场时说过的话，不是主人本人说的】`;
  }
  if (e.kind === "录屏") {
    return "【从主人电脑里放出来的声音（会议/视频）里听写、再由机器总结的；多半是别人说的，可能听错，提起时说「我好像听到…」】";
  }
  if (e.kind === "他的事") {
    if (e.type === "屏幕画面") return "【他在电脑上看的东西，机器看图总结的，可能看错；不是他跟你说的，提起时说「你之前在看的那份…」】";
    return `【跟主人有关、但不是他跟你说的：从${e.type || "他电脑里"}听来、机器总结的，可能听错；提起时说「${e.type || "那边"}上好像提到…」】`;
  }
  if (e.basis === "tool") {
    const ev = unpackEvidence(e.evidence || "");
    if (ev.length) {
      const shown = ev.slice(-EVIDENCE_SHOW).map((x) => x.w).join("；");
      const more = ev.length > EVIDENCE_SHOW ? `，另外还有 ${ev.length - EVIDENCE_SHOW} 笔` : "";
      return `【这一轮你真动过东西，当时记下的是：${shown}${more}】`;
    }
    return "【这一轮你真动过东西，有记录（具体几笔没留下）】";
  }
  if (e.self_gist?.trim()) return "【末尾那句只是你**说过的话**，不等于做过】";
  return "";
}

export const DOING_GOES_STALE_MS = 30 * 60_000;

export function unresolvedDoingMark(
  e: Pick<Episode, "self_gist" | "created_at">,
  now = Date.now(),
): string {
  const g = String(e.self_gist || "").trim();
  if (!g || !gistClaimsDoing(g)) return "";
  const t = Date.parse(String(e.created_at || ""));
  if (!Number.isFinite(t)) return "";
  if (now - t < DOING_GOES_STALE_MS) return "";
  return "【⚠ 末尾那句是当时说的「正在做」——那是过去式，**成没成这条记忆里没写**，别当成已经办好了】";
}

export const NAMED_PATH_MAX = 3;

const PATH_TAIL_JUNK = /[.,;:!?'"`)\]}，。；：、！？）】》]+$/;

export function namedPathsIn(text: string, max = NAMED_PATH_MAX): string[] {
  const out: string[] = [];
  const src = String(text || "");
  const re = /[A-Za-z]:\\[^\s"'<>|*?，。；：、！？（）()【】\n]+/g;
  for (const m of src.matchAll(re)) {
    let p = m[0].replace(PATH_TAIL_JUNK, "");
    const ext = p.match(/^(.*\.[A-Za-z0-9]{1,5})[\u4e00-\u9fff]/);
    if (ext) p = ext[1];
    p = p.replace(PATH_TAIL_JUNK, "");
    if (p.split("\\").length < 3) continue;
    if (p.length <= 3) continue;
    if (out.includes(p)) continue;
    out.push(p);
    if (out.length >= max) break;
  }
  return out;
}

export function staleObjectMark(
  e: Pick<Episode, "content" | "self_gist"> & { evidence?: string },
  exists: (p: string) => boolean,
): string {
  const hay = [e.content || "", e.self_gist || "", ...unpackEvidence(e.evidence || "").map((x) => x.w)].join(" ");
  const gone: string[] = [];
  for (const p of namedPathsIn(hay)) {
    let ok = true;
    try { ok = exists(p); } catch { ok = true; }
    if (!ok) gone.push(p);
  }
  if (!gone.length) return "";
  return `【⚠ 这条提到的 ${gone.join("、")}，现在这台机器上找不到了 —— 别照着它说"那个文件还在"】`;
}

const QUOTES_OWNER = /(主人|你)(上次|之前|那次|前几天|昨天|今天|老)?(说|提过|讲过|要过|想要|念叨|嘱咐|问过)/;

export function innerQuoteIsGrounded(thought: string, material: string): boolean {
  const t = String(thought || "");
  const m = QUOTES_OWNER.exec(t);
  if (!m) return true;
  const said = t.slice(m.index + m[0].length).split(/[，,。！？；;\n]/)[0] || "";
  const words = [...bigrams(said)].filter((g) => !STOP_BIGRAMS.has(g));
  if (!words.length) return true;
  const pool = bigrams(String(material || ""));
  return words.some((g) => pool.has(g));
}

export function profileTracesToOwner(content: string, ownerSaid: string): boolean {
  const words = [...bigrams(String(content || ""))].filter((g) => !STOP_BIGRAMS.has(g));
  if (!words.length) return true;
  const pool = bigrams(String(ownerSaid || ""));
  return words.some((g) => pool.has(g));
}

export const SAME_DAY_MS = 20 * 3600_000;

const TIME_WORDS = new RegExp(
  "(前|昨|今|明|后)天|昨晚|昨儿|前晚|大前天"
  + "|上(周|星期|个?月|次|回)|这(周|个?月)|本(周|月)|去年|前年|今年"
  + "|刚才|刚刚|方才|之前|以前|早先|当时|那天|那次|那会儿|上回"
  + "|(\\d+|[一二两三四五六七八九十几半]+)\\s*(天|周|个?月|年|小时|分钟)前"
  + "|\\d{1,2}\\s*[月/-]\\s*\\d{1,2}\\s*[日号]?"
  + "|(周|星期|礼拜)[一二三四五六日天]"
  + "|(早上|上午|中午|下午|傍晚|晚上|凌晨|半夜)",
);

export function timeMetaIsGrounded(happenedAt: string, material: string, createdAt: string): boolean {
  const h = String(happenedAt || "").trim();
  if (!h) return true;
  const hMs = Date.parse(h);
  const cMs = Date.parse(String(createdAt || ""));
  if (!Number.isFinite(hMs) || !Number.isFinite(cMs)) return true;
  if (Math.abs(hMs - cMs) <= SAME_DAY_MS) return true;
  return TIME_WORDS.test(String(material || ""));
}

export const PROFILE_DUP_MIN = 0.88;

export function nearestFact(
  vec: Float32Array, category: string, min = PROFILE_DUP_MIN,
): { id: number; content: string; sim: number } | null {
  return db ? nearestFactFrom(db, vec, category, min) : null;
}

export function nearestFactFrom(
  database: Pick<Database.Database, "prepare">, vec: Float32Array, category: string, min = PROFILE_DUP_MIN,
): { id: number; content: string; sim: number } | null {
  const rows = database.prepare("SELECT id, content, vec FROM profile WHERE category=? AND vec IS NOT NULL AND superseded_by=0")
    .all(category) as { id: number; content: string; vec: Buffer }[];
  let best: { id: number; content: string; sim: number } | null = null;
  for (const r of rows) {
    const sim = dotUnit(vec, blobToVec(r.vec));
    if (sim >= min && (!best || sim > best.sim)) best = { id: r.id, content: r.content, sim };
  }
  return best;
}
