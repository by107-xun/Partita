import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { embedReady, embedText, vecToBuf } from "./embed";
import { runLearnBatch } from "./meme/learn";
import { bigramOverlap, charBigrams } from "./meme/phonetic";
import { memeStoreStats } from "./meme/store";
import { dataPath } from "./paths";
import { privacyOn } from "./privacy";
import { ranaReady, ranaRequest } from "./rana";
import { filterSecrets } from "./secretFilter";
import { dotUnit } from "./vecMath";

export type RanaKnowledgeKind = "video" | "article" | "digest";

export interface RanaKnowledgeRecord {
  itemKey: string;
  kind: RanaKnowledgeKind;
  platform: string;
  title: string;
  author: string;
  url: string;
  summary: string;
  takeaways: string[];
  topics: string[];
  rawSnippet: string;
  sourceTs: number;
  syncedAt: number;
  memeScanned: boolean;
  hits: number;
  vec: Float32Array | null;
}

export interface RanaKnowledgeStats {
  total: number;
  videoCount: number;
  articleCount: number;
  digestCount: number;
  withVec: number;
  memeScannedCount: number;
  videoMemesLearned: number;
  topTopics: { topic: string; count: number }[];
  lastSyncAt: number;
  lastError: string;
}

export interface RanaSyncSummary {
  ok: boolean;
  fetchedItems: number;
  fetchedDigests: number;
  upserted: number;
  skippedUnchanged: number;
  memeScannedVideos: number;
  learnedVideoMemes: string[];
  enqueuedWebMemes: string[];
  note: string;
}

const PLATFORM_LABEL: Record<string, string> = {
  bilibili: "B站",
  douyin: "抖音",
  wechat: "公众号",
  digest: "专题日报",
};

const TOPIC_STOP = new Set([
  "视频", "合集", "教程", "分享", "推荐", "攻略", "总结", "笔记", "每日", "专题", "日报", "最新",
  "完整", "全集", "详解", "指南", "入门", "实战", "保姆", "干货", "方法", "技巧", "体验", "评测",
  "如何", "怎么", "为什么", "真的", "太强", "必看", "收藏", "一键", "三连", "最新", "一个", "这个",
  "那个", "什么", "可以", "直接", "自己", "我们", "大家", "今天", "最近", "原来", "其实", "就是",
]);

export const MIN_RANA_KNOWLEDGE_VEC_SIM = 0.57;
export const MIN_RANA_KNOWLEDGE_BIGRAM_SIM = 0.21;
const MAX_RANA_RECALL_ITEMS = 2;
const RANA_SYNC_INTERVAL_MS = 2 * 3_600_000;
const RANA_BOOT_DELAY_MS = 2 * 60_000;

let db: Database.Database | null = null;
export function ranaKnowledgeDb(): Database.Database | null { return db; }
let cachedAll: RanaKnowledgeRecord[] | null = null;
let syncInFlight: Promise<RanaSyncSummary> | null = null;
let schedulerStarted = false;

function invalidateCache(): void {
  cachedAll = null;
}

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

function openSchema(d: Database.Database): void {
  d.pragma("journal_mode = WAL");
  d.pragma("busy_timeout = 3000");
  d.exec(`
    CREATE TABLE IF NOT EXISTS rana_knowledge (
      item_key TEXT PRIMARY KEY,
      kind TEXT NOT NULL DEFAULT 'article',
      platform TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL,
      takeaways_json TEXT NOT NULL DEFAULT '[]',
      topics_json TEXT NOT NULL DEFAULT '[]',
      raw_snippet TEXT NOT NULL DEFAULT '',
      source_ts INTEGER NOT NULL DEFAULT 0,
      synced_at INTEGER NOT NULL,
      meme_scanned INTEGER NOT NULL DEFAULT 0,
      hits INTEGER NOT NULL DEFAULT 0,
      vec BLOB
    );
    CREATE INDEX IF NOT EXISTS idx_rana_kind ON rana_knowledge(kind);
    CREATE INDEX IF NOT EXISTS idx_rana_meme_scanned ON rana_knowledge(meme_scanned, kind);
    CREATE INDEX IF NOT EXISTS idx_rana_source_ts ON rana_knowledge(source_ts DESC);

    CREATE TABLE IF NOT EXISTS rana_sync_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
}

function ensureDb(): Database.Database | null {
  if (db) return db;
  return initRanaKnowledgeStore();
}

export function initRanaKnowledgeStore(opts?: { dbPath?: string }): Database.Database | null {
  if (db && !opts?.dbPath) return db;
  try {
    const file = opts?.dbPath ?? dataPath("rana-knowledge.db");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (db) {
      try { db.close(); } catch {  }
      db = null;
    }
    const opened = new Database(file);
    openSchema(opened);
    db = opened;
    invalidateCache();
    return db;
  } catch (e) {
    console.warn("[Rana知识库] 初始化失败（不影响对话主链）：", e instanceof Error ? e.message : e);
    return null;
  }
}

export function closeRanaKnowledgeForTest(): void {
  if (db) {
    try { db.close(); } catch {  }
    db = null;
  }
  invalidateCache();
  syncInFlight = null;
}

function setMeta(key: string, value: string): void {
  const d = ensureDb();
  if (!d) return;
  d.prepare("INSERT OR REPLACE INTO rana_sync_meta (key, value) VALUES (?, ?)").run(key, value);
}

function getMeta(key: string): string {
  const d = db;
  if (!d) return "";
  const row = d.prepare("SELECT value FROM rana_sync_meta WHERE key = ?").get(key) as { value?: string } | undefined;
  return row?.value ?? "";
}

const cleanText = (s: unknown, max: number): string =>
  filterSecrets(String(s ?? ""))
    .replace(/[#>*`\[\]]/g, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

export function extractTakeawaysLocal(noteText: string, rawText: string): string[] {
  const source = cleanText(noteText || rawText, 1200);
  if (!source) return [];
  const segs = source
    .split(/[。！？；\n]+/)
    .map((s) => s.replace(/^[\d一二三四五六七八九十]+[、.．)）]\s*/, "").replace(/^[-•·]\s*/, "").trim())
    .filter((s) => s.length >= 10 && s.length <= 120);
  const out: string[] = [];
  for (const seg of segs) {
    if (out.some((x) => x.includes(seg) || seg.includes(x))) continue;
    out.push(seg.slice(0, 96));
    if (out.length >= 3) break;
  }
  return out;
}

export function extractTopicsLocal(title: string, noteText: string, explicitTags?: readonly string[]): string[] {
  const out: string[] = [];
  const add = (raw: string) => {
    const t = raw.trim().replace(/^[#@]+/, "");
    if (t.length < 2 || t.length > 16 || TOPIC_STOP.has(t) || /^\d+$/.test(t)) return;
    if (!out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  };
  for (const tag of explicitTags ?? []) add(tag);
  const combined = `${title} ${noteText.slice(0, 260)}`;
  for (const m of combined.matchAll(/#([\u4e00-\u9fffA-Za-z0-9_-]{2,14})|【([\u4e00-\u9fffA-Za-z0-9_-]{2,12})】/g)) {
    add(m[1] || m[2] || "");
  }
  for (const m of title.matchAll(/\b([A-Za-z][A-Za-z0-9+._-]{1,14})\b/g)) {
    const w = m[1];
    if (!/^(?:the|and|for|with|from|this|that|how|why|all|new|top|best|vs|ep|vol|part|bv\w+)$/i.test(w)) {
      add(w);
    }
  }
  for (const seg of title.split(/[\s|｜/\\—\-：:，,。！？!?（）()【】\[\]「」《》]+/)) {
    const zh = seg.trim();
    if (/^[\u4e00-\u9fff]{2,6}$/.test(zh) && !TOPIC_STOP.has(zh)) add(zh);
  }
  return out.slice(0, 6);
}

interface RawRanaSearchItem {
  item?: {
    id?: string | number;
    platform?: string;
    kind?: string;
    url?: string;
    title?: string;
    author?: string;
    tags?: unknown;
    first_seen?: unknown;
    fav_time?: unknown;
  };
  raw?: { available?: boolean; body_available?: boolean; preview?: string; body?: string; text?: string };
  notes?: { available?: boolean; current?: boolean; preview?: string; body?: string; markdown?: string; content?: string };
}

interface RawRanaDigestItem {
  id?: string | number;
  date?: string;
  title?: string;
  summary?: string;
  preview?: string;
  content?: string;
  topics?: unknown;
}

export function extractRanaKnowledgeRecords(
  searchBody: unknown,
  digestsBody?: unknown,
  now = Date.now(),
): Omit<RanaKnowledgeRecord, "memeScanned" | "hits" | "vec">[] {
  const out: Omit<RanaKnowledgeRecord, "memeScanned" | "hits" | "vec">[] = [];
  const seenKeys = new Set<string>();

  const searchItems = (
    searchBody && typeof searchBody === "object" && Array.isArray((searchBody as { items?: unknown }).items)
      ? (searchBody as { items: unknown[] }).items
      : []
  ) as RawRanaSearchItem[];

  for (const row of searchItems) {
    const it = row.item ?? {};
    const title = cleanText(it.title ?? "", 100);
    if (title.length < 3) continue;
    const platform = String(it.platform ?? "").trim().toLowerCase() || "other";
    const rawId = it.id !== undefined && it.id !== null && String(it.id).trim()
      ? String(it.id).trim()
      : title.slice(0, 32);
    const itemKey = `item:${platform}:${rawId}`;
    if (seenKeys.has(itemKey)) continue;
    seenKeys.add(itemKey);

    const noteBody = cleanText(
      row.notes?.markdown ?? row.notes?.content ?? row.notes?.body ?? row.notes?.preview ?? "",
      900,
    );
    const rawBody = cleanText(
      row.raw?.preview ?? row.raw?.body ?? row.raw?.text ?? "",
      600,
    );
    const summary = cleanText(noteBody || rawBody || title, 280);
    if (!summary) continue;

    const kindStr = String(it.kind ?? "").toLowerCase();
    const kind: RanaKnowledgeKind =
      platform === "bilibili" || platform === "douyin" || kindStr.includes("video")
        ? "video"
        : "article";
    const explicitTags = Array.isArray(it.tags) ? it.tags.map((x) => String(x ?? "").trim()).filter(Boolean) : [];
    const takeaways = extractTakeawaysLocal(noteBody, rawBody);
    const topics = extractTopicsLocal(title, noteBody || rawBody, explicitTags);
    const sec = Number(it.first_seen) || Number(it.fav_time) || 0;
    const sourceTs = sec > 1e12 ? Math.round(sec) : sec > 0 ? Math.round(sec * 1000) : now;

    out.push({
      itemKey,
      kind,
      platform,
      title,
      author: cleanText(it.author ?? "", 32),
      url: String(it.url ?? "").trim().slice(0, 260),
      summary,
      takeaways,
      topics,
      rawSnippet: rawBody.slice(0, 320),
      sourceTs,
      syncedAt: now,
    });
  }

  const rawDigests = (
    digestsBody && typeof digestsBody === "object" && Array.isArray((digestsBody as { digests?: unknown }).digests)
      ? (digestsBody as { digests: unknown[] }).digests
      : digestsBody && typeof digestsBody === "object" && Array.isArray((digestsBody as { items?: unknown }).items)
        ? (digestsBody as { items: unknown[] }).items
        : Array.isArray(digestsBody)
          ? digestsBody
          : []
  ) as RawRanaDigestItem[];

  for (let i = 0; i < rawDigests.length; i++) {
    const d = rawDigests[i] ?? {};
    const title = cleanText(d.title ?? (d.date ? `${d.date} 专题日报` : `专题日报 #${d.id ?? i + 1}`), 90);
    const body = cleanText(d.summary ?? d.preview ?? d.content ?? "", 900);
    if (title.length < 3 || body.length < 12) continue;
    const keyId = String(d.id ?? d.date ?? i).trim();
    const itemKey = `digest:${keyId}`;
    if (seenKeys.has(itemKey)) continue;
    seenKeys.add(itemKey);

    const explicitTags = Array.isArray(d.topics) ? d.topics.map((x) => String(x ?? "").trim()).filter(Boolean) : [];
    const parsedTs = d.date ? Date.parse(d.date) : NaN;
    out.push({
      itemKey,
      kind: "digest",
      platform: "digest",
      title,
      author: "Rana专题日报",
      url: "",
      summary: body.slice(0, 280),
      takeaways: extractTakeawaysLocal(body, ""),
      topics: extractTopicsLocal(title, body, explicitTags),
      rawSnippet: body.slice(0, 320),
      sourceTs: Number.isFinite(parsedTs) ? parsedTs : now,
      syncedAt: now,
    });
  }

  return out;
}

export function knowledgeEmbedDoc(rec: Pick<RanaKnowledgeRecord, "title" | "summary" | "takeaways" | "topics">): string {
  return [rec.title, rec.topics.join(" "), rec.summary, rec.takeaways.join(" ")].filter(Boolean).join(" ").slice(0, 360);
}

export function upsertRanaKnowledge(
  rec: Omit<RanaKnowledgeRecord, "memeScanned" | "hits" | "vec"> & { vec?: Buffer | null },
): "inserted" | "updated" | "unchanged" {
  const d = ensureDb();
  if (!d) return "unchanged";
  const existing = d.prepare("SELECT title, summary, takeaways_json, vec FROM rana_knowledge WHERE item_key = ?").get(rec.itemKey) as
    | { title: string; summary: string; takeaways_json: string; vec: Buffer | null }
    | undefined;
  const takeawaysJson = JSON.stringify(rec.takeaways);
  const topicsJson = JSON.stringify(rec.topics);

  if (existing) {
    const sameContent =
      existing.title === rec.title
      && existing.summary === rec.summary
      && existing.takeaways_json === takeawaysJson;
    if (sameContent && (existing.vec || !rec.vec)) {
      return "unchanged";
    }
    d.prepare(`
      UPDATE rana_knowledge
      SET kind = ?, platform = ?, title = ?, author = ?, url = ?,
          summary = ?, takeaways_json = ?, topics_json = ?, raw_snippet = ?,
          source_ts = ?, synced_at = ?, vec = COALESCE(?, vec)
      WHERE item_key = ?
    `).run(
      rec.kind,
      rec.platform,
      rec.title,
      rec.author,
      rec.url,
      rec.summary,
      takeawaysJson,
      topicsJson,
      rec.rawSnippet,
      rec.sourceTs,
      rec.syncedAt,
      rec.vec ?? null,
      rec.itemKey,
    );
    invalidateCache();
    return "updated";
  }

  d.prepare(`
    INSERT INTO rana_knowledge
      (item_key, kind, platform, title, author, url, summary, takeaways_json, topics_json, raw_snippet, source_ts, synced_at, meme_scanned, hits, vec)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
  `).run(
    rec.itemKey,
    rec.kind,
    rec.platform,
    rec.title,
    rec.author,
    rec.url,
    rec.summary,
    takeawaysJson,
    topicsJson,
    rec.rawSnippet,
    rec.sourceTs,
    rec.syncedAt,
    rec.vec ?? null,
  );
  invalidateCache();
  return "inserted";
}

function rowToRecord(r: Record<string, unknown>): RanaKnowledgeRecord {
  return {
    itemKey: String(r.item_key),
    kind: (r.kind === "video" || r.kind === "digest" ? r.kind : "article") as RanaKnowledgeKind,
    platform: String(r.platform ?? ""),
    title: String(r.title ?? ""),
    author: String(r.author ?? ""),
    url: String(r.url ?? ""),
    summary: String(r.summary ?? ""),
    takeaways: parseStrArr(r.takeaways_json),
    topics: parseStrArr(r.topics_json),
    rawSnippet: String(r.raw_snippet ?? ""),
    sourceTs: Number(r.source_ts) || 0,
    syncedAt: Number(r.synced_at) || 0,
    memeScanned: Number(r.meme_scanned) === 1,
    hits: Number(r.hits) || 0,
    vec: bufToVec(r.vec as Buffer | null | undefined),
  };
}

export function listRanaKnowledge(limit = 500): RanaKnowledgeRecord[] {
  if (!cachedAll) {
    const d = ensureDb();
    if (!d) return [];
    const rows = d.prepare("SELECT * FROM rana_knowledge ORDER BY source_ts DESC, synced_at DESC LIMIT 800").all() as Record<string, unknown>[];
    cachedAll = rows.map(rowToRecord);
  }
  return cachedAll.slice(0, limit);
}

export function ranaKnowledgeStats(): RanaKnowledgeStats {
  const all = listRanaKnowledge(800);
  let videoCount = 0;
  let articleCount = 0;
  let digestCount = 0;
  let withVec = 0;
  let memeScannedCount = 0;
  const topicCounts = new Map<string, { display: string; count: number }>();

  for (const r of all) {
    if (r.kind === "video") videoCount++;
    else if (r.kind === "digest") digestCount++;
    else articleCount++;
    if (r.vec) withVec++;
    if (r.memeScanned) memeScannedCount++;
    for (const t of r.topics) {
      const key = t.toLowerCase();
      const prev = topicCounts.get(key);
      if (prev) {
        prev.count++;
        if (/[A-Z]/.test(t) && !/[A-Z]/.test(prev.display)) prev.display = t;
      } else {
        topicCounts.set(key, { display: t, count: 1 });
      }
    }
  }
  const topTopics = [...topicCounts.values()]
    .sort((a, b) => b.count - a.count || a.display.localeCompare(b.display))
    .slice(0, 8)
    .map(({ display, count }) => ({ topic: display, count }));

  let videoMemesLearned = 0;
  try {
    videoMemesLearned = memeStoreStats().bySource.rana_video ?? 0;
  } catch {  }

  return {
    total: all.length,
    videoCount,
    articleCount,
    digestCount,
    withVec,
    memeScannedCount,
    videoMemesLearned,
    topTopics,
    lastSyncAt: Number(getMeta("last_sync_at")) || 0,
    lastError: getMeta("last_error"),
  };
}

export function searchRanaKnowledge(
  queryText: string,
  queryVec: Float32Array | null,
  opts?: { limit?: number; recordHits?: boolean },
): { record: RanaKnowledgeRecord; score: number }[] {
  const clean = queryText.trim();
  if (clean.length < 4 || privacyOn()) return [];
  const all = listRanaKnowledge(800);
  if (!all.length) return [];

  const limit = opts?.limit ?? MAX_RANA_RECALL_ITEMS;
  const lowQ = clean.toLowerCase();
  const qBigrams = charBigrams(clean);
  const scored: { record: RanaKnowledgeRecord; score: number }[] = [];

  for (const rec of all) {
    let score = 0;
    const topicExactHit = rec.topics.some((t) => t.length >= 2 && lowQ.includes(t.toLowerCase()));

    if (queryVec && rec.vec && rec.vec.length === queryVec.length) {
      const sim = dotUnit(queryVec, rec.vec);
      if (sim < MIN_RANA_KNOWLEDGE_VEC_SIM && !(topicExactHit && sim >= MIN_RANA_KNOWLEDGE_VEC_SIM - 0.06)) continue;
      score = sim + (topicExactHit ? 0.06 : 0);
    } else {
      const doc = `${rec.title} ${rec.topics.join(" ")} ${rec.summary}`;
      const bi = bigramOverlap(qBigrams, charBigrams(doc));
      const titleHit = rec.title.length >= 4 && lowQ.includes(rec.title.slice(0, 6).toLowerCase());
      if (bi < MIN_RANA_KNOWLEDGE_BIGRAM_SIM && !topicExactHit && !titleHit) continue;
      score = bi + (topicExactHit ? 0.14 : 0) + (titleHit ? 0.12 : 0);
    }
    scored.push({ record: rec, score });
  }

  scored.sort((a, b) => b.score - a.score || b.record.sourceTs - a.record.sourceTs);
  const picked = scored.slice(0, limit);
  if (opts?.recordHits !== false && picked.length && db) {
    const stmt = db.prepare("UPDATE rana_knowledge SET hits = hits + 1 WHERE item_key = ?");
    for (const p of picked) {
      try { stmt.run(p.record.itemKey); } catch {  }
      p.record.hits++;
    }
  }
  return picked;
}

export function buildRanaKnowledgeContext(
  userText: string,
  queryVec: Float32Array | null,
  opts?: { limit?: number; recordHits?: boolean },
): { text: string; hitCount: number; topScore: number } {
  const hits = searchRanaKnowledge(userText, queryVec, opts);
  if (!hits.length) return { text: "", hitCount: 0, topScore: 0 };
  const lines = hits.map(({ record: r }) => {
    const plat = PLATFORM_LABEL[r.platform] ?? r.platform;
    const keyPoints = r.takeaways.length ? r.takeaways.slice(0, 2).join("；") : r.summary.slice(0, 140);
    const topicTag = r.topics.length ? `（#${r.topics.slice(0, 3).join(" #")}）` : "";
    return `· [${plat}] ${r.title}${topicTag}：${keyPoints}`;
  });
  return {
    text: `你在主人平时刷过、收藏并整理进 Rana 的资料里沉淀过这些相关知识（像懂行的老友一样自然融会贯通即可，绝不要机械背书或说「知识库里显示」；未写到的细节别编）：\n${lines.join("\n")}`,
    hitCount: hits.length,
    topScore: hits[0].score,
  };
}

export function buildRanaMemeUtterances(
  records: readonly Pick<RanaKnowledgeRecord, "platform" | "title" | "summary" | "rawSnippet" | "author">[],
): { text: string; who: string; self: false; channel: "rana_video" }[] {
  const out: { text: string; who: string; self: false; channel: "rana_video" }[] = [];
  for (const r of records) {
    const plat = PLATFORM_LABEL[r.platform] ?? r.platform ?? "视频";
    const combined = `${r.title}｜${(r.summary || r.rawSnippet).slice(0, 110)}`.trim();
    if (combined.length < 6) continue;
    out.push({
      text: filterSecrets(combined).slice(0, 160),
      who: r.author ? `${plat}·${r.author.slice(0, 12)}` : plat,
      self: false,
      channel: "rana_video",
    });
  }
  return out;
}

export async function scanRanaItemsForMemes(
  opts?: { maxVideos?: number; maxProbes?: number; now?: number },
): Promise<{ scannedCount: number; learnedVideoMemes: string[]; enqueuedWebMemes: string[] }> {
  if (privacyOn() || process.env.PARTITA_MEME_LEARN === "0") {
    return { scannedCount: 0, learnedVideoMemes: [], enqueuedWebMemes: [] };
  }
  const d = ensureDb();
  if (!d) return { scannedCount: 0, learnedVideoMemes: [], enqueuedWebMemes: [] };

  const maxVideos = Math.max(1, Math.min(20, opts?.maxVideos ?? 12));
  const rows = d.prepare(`
    SELECT * FROM rana_knowledge
    WHERE meme_scanned = 0 AND kind = 'video'
    ORDER BY source_ts DESC
    LIMIT ?
  `).all(maxVideos) as Record<string, unknown>[];
  if (!rows.length) return { scannedCount: 0, learnedVideoMemes: [], enqueuedWebMemes: [] };

  const records = rows.map(rowToRecord);
  const utterances = buildRanaMemeUtterances(records);
  if (!utterances.length) return { scannedCount: 0, learnedVideoMemes: [], enqueuedWebMemes: [] };

  const learnRes = await runLearnBatch(utterances, {
    maxProbes: opts?.maxProbes ?? 2,
    now: opts?.now ?? Date.now(),
  });

  const markStmt = d.prepare("UPDATE rana_knowledge SET meme_scanned = 1 WHERE item_key = ?");
  const tx = d.transaction((keys: string[]) => {
    for (const k of keys) markStmt.run(k);
  });
  tx(records.map((r) => r.itemKey));
  invalidateCache();

  return {
    scannedCount: records.length,
    learnedVideoMemes: learnRes.learnedRanaVideo,
    enqueuedWebMemes: learnRes.enqueued,
  };
}

export async function backfillRanaKnowledgeVecs(limit = 40): Promise<number> {
  if (!embedReady()) return 0;
  const d = ensureDb();
  if (!d) return 0;
  const rows = d.prepare("SELECT * FROM rana_knowledge WHERE vec IS NULL ORDER BY source_ts DESC LIMIT ?").all(limit) as Record<string, unknown>[];
  if (!rows.length) return 0;
  const upd = d.prepare("UPDATE rana_knowledge SET vec = ? WHERE item_key = ?");
  let filled = 0;
  for (const r of rows) {
    const rec = rowToRecord(r);
    const v = await embedText(knowledgeEmbedDoc(rec));
    if (!v) continue;
    upd.run(vecToBuf(v), rec.itemKey);
    filled++;
  }
  if (filled > 0) invalidateCache();
  return filled;
}

export interface SyncRanaDeps {
  request?: typeof ranaRequest;
  isReady?: () => boolean;
  scanMemes?: boolean;
  maxItems?: number;
  maxVideosForMeme?: number;
  now?: number;
}

export async function syncRanaKnowledgeAndMemes(deps?: SyncRanaDeps): Promise<RanaSyncSummary> {
  if (syncInFlight && !deps?.request) return syncInFlight;
  const run = async (): Promise<RanaSyncSummary> => {
    const now = deps?.now ?? Date.now();
    const empty: RanaSyncSummary = {
      ok: false,
      fetchedItems: 0,
      fetchedDigests: 0,
      upserted: 0,
      skippedUnchanged: 0,
      memeScannedVideos: 0,
      learnedVideoMemes: [],
      enqueuedWebMemes: [],
      note: "",
    };
    if (privacyOn()) {
      return { ...empty, note: "隐私模式开启中，已跳过 Rana 知识沉淀" };
    }
    const ready = deps?.isReady ? deps.isReady() : ranaReady();
    if (!ready) {
      return { ...empty, note: "尚未连上云端或本机 Rana 收藏库" };
    }
    const req = deps?.request ?? ranaRequest;
    const limit = String(Math.max(10, Math.min(100, deps?.maxItems ?? 50)));
    const [searchRes, digestRes] = await Promise.all([
      req("/api/v1/library/search", { q: "", view: "both", limit }).catch((e) => ({
        ok: false as const,
        status: 0,
        error: e instanceof Error ? e.message : String(e),
      })),
      req("/api/digests", { limit: "6" }).catch(() => ({ ok: false as const, status: 0, body: undefined })),
    ]);

    if (!searchRes.ok && !digestRes.ok) {
      const errMsg = searchRes.error || `HTTP ${searchRes.status}`;
      setMeta("last_error", errMsg);
      return { ...empty, note: `拉取 Rana 收藏失败：${errMsg}` };
    }

    const records = extractRanaKnowledgeRecords(
      searchRes.ok ? searchRes.body : undefined,
      digestRes.ok ? digestRes.body : undefined,
      now,
    );
    let upserted = 0;
    let skippedUnchanged = 0;
    let fetchedItems = 0;
    let fetchedDigests = 0;

    for (const rec of records) {
      if (rec.kind === "digest") fetchedDigests++;
      else fetchedItems++;
      let vec: Buffer | null = null;
      if (embedReady()) {
        const v = await embedText(knowledgeEmbedDoc(rec)).catch(() => null);
        if (v) vec = vecToBuf(v);
      }
      const st = upsertRanaKnowledge({ ...rec, vec });
      if (st === "unchanged") skippedUnchanged++;
      else upserted++;
    }

    let memeScannedVideos = 0;
    let learnedVideoMemes: string[] = [];
    let enqueuedWebMemes: string[] = [];
    if (deps?.scanMemes !== false) {
      try {
        const mr = await scanRanaItemsForMemes({ maxVideos: deps?.maxVideosForMeme ?? 12, now });
        memeScannedVideos = mr.scannedCount;
        learnedVideoMemes = mr.learnedVideoMemes;
        enqueuedWebMemes = mr.enqueuedWebMemes;
      } catch (e) {
        console.warn("[Rana知识库] 联动视频梗提取异常（不影响知识沉淀）：", e instanceof Error ? e.message : e);
      }
    }

    setMeta("last_sync_at", String(now));
    setMeta("last_error", "");

    const noteParts = [
      `沉淀新增/更新 ${upserted} 条（总拉取 ${fetchedItems} 条收藏 + ${fetchedDigests} 份日报）`,
      memeScannedVideos > 0
        ? `扫描 ${memeScannedVideos} 条视频提取热梗（直接学到 ${learnedVideoMemes.length} 个，入查证队列 ${enqueuedWebMemes.length} 个）`
        : "",
    ].filter(Boolean);
    const note = noteParts.join("；");
    if (upserted > 0 || memeScannedVideos > 0) {
      console.log(`[Rana知识库] ${note}`);
    }
    return {
      ok: true,
      fetchedItems,
      fetchedDigests,
      upserted,
      skippedUnchanged,
      memeScannedVideos,
      learnedVideoMemes,
      enqueuedWebMemes,
      note,
    };
  };

  if (deps?.request) return run();
  syncInFlight = run().finally(() => { syncInFlight = null; });
  return syncInFlight;
}

export function startRanaKnowledgeSyncScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;
  const tick = () => {
    if (privacyOn() || !ranaReady()) return;
    void syncRanaKnowledgeAndMemes().catch(() => {  });
  };
  setTimeout(tick, RANA_BOOT_DELAY_MS).unref?.();
  setInterval(tick, RANA_SYNC_INTERVAL_MS).unref?.();
}
