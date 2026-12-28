import type Database from "better-sqlite3";
import { loadOptionalPackage } from "./system/optionalModules";

export const VECTOR_DIM = 512;
const EXPECTED_VEC_BYTES = VECTOR_DIM * 4;

const vecLoadedDbs = new WeakSet<Database.Database>();

export function ensureSqliteVecLoaded(db: Database.Database): boolean {
  if (vecLoadedDbs.has(db)) return true;
  try {
    const sqliteVec = loadOptionalPackage<{ load: (conn: Database.Database) => void }>("sqlite-vec", "semantic-local");
    if (!sqliteVec?.load) return false;
    sqliteVec.load(db);
    vecLoadedDbs.add(db);
    return true;
  } catch (e) {
    console.warn("[向量引擎] sqlite-vec 扩展加载失败（自动回退纯 FTS5/近窗扫描）：", e instanceof Error ? e.message : e);
    return false;
  }
}

export function toCjkFtsGrams(text: string): string {
  const raw = String(text || "").toLowerCase();
  const tokens: string[] = [];
  const seen = new Set<string>();
  const push = (tok: string) => {
    if (!tok || seen.has(tok)) return;
    seen.add(tok);
    tokens.push(tok);
  };
  for (const m of raw.matchAll(/[\u4e00-\u9fff]+|[a-z0-9]+/g)) {
    const seg = m[0];
    if (/^[a-z0-9]/.test(seg)) {
      if (seg.length >= 2) push(seg);
    } else if (seg.length === 1) {
      push(seg);
    } else {
      for (let i = 0; i < seg.length - 1; i++) {
        push(seg.slice(i, i + 2));
      }
    }
  }
  return tokens.join(" ");
}

const FTS_STOP_TOKENS = new Set([
  "今天", "明天", "昨天", "现在", "刚才", "以后", "最近",
  "什么", "怎么", "可以", "知道", "喜欢", "觉得", "应该", "可能",
  "我们", "你们", "他们", "这个", "那个", "一个", "一下", "一点", "有点",
  "这样", "那样", "就是", "不是", "还是", "这么", "那么", "帮我", "一下",
]);

export function buildCjkFtsOrQuery(text: string, maxTokens = 16): string {
  const toks = toCjkFtsGrams(text)
    .split(" ")
    .filter((t) => t.length >= 2 && !FTS_STOP_TOKENS.has(t))
    .slice(0, maxTokens);
  if (!toks.length) return "";
  return toks.map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ");
}

export function buildNamesFtsQuery(names: readonly string[]): string {
  const parts: string[] = [];
  for (const name of names) {
    const toks = toCjkFtsGrams(name).split(" ").filter((t) => t.length >= 2);
    if (!toks.length) continue;
    if (toks.length === 1) parts.push(`"${toks[0]}"`);
    else parts.push(`(${toks.map((t) => `"${t}"`).join(" AND ")})`);
  }
  return parts.join(" OR ");
}

export function normalizeVecBuffer(vec: Buffer | Float32Array | null | undefined): Buffer | null {
  if (!vec) return null;
  if (vec instanceof Float32Array) {
    if (vec.length !== VECTOR_DIM) return null;
    return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
  }
  if (Buffer.isBuffer(vec)) {
    return vec.byteLength === EXPECTED_VEC_BYTES ? vec : null;
  }
  return null;
}

export function ensureHybridIndexTables(
  db: Database.Database,
  names: { vecTable: string; ftsTable: string },
): { vecEnabled: boolean; ftsEnabled: boolean } {
  let vecEnabled = false;
  let ftsEnabled = false;
  if (ensureSqliteVecLoaded(db)) {
    try {
      db.exec(
        `CREATE VIRTUAL TABLE IF NOT EXISTS ${names.vecTable} USING vec0(embedding float[${VECTOR_DIM}] distance_metric=cosine)`,
      );
      vecEnabled = true;
    } catch (e) {
      console.warn(`[向量引擎] 创建 ${names.vecTable} 失败：`, e instanceof Error ? e.message : e);
    }
  }
  try {
    db.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS ${names.ftsTable} USING fts5(grams, tokenize='unicode61')`,
    );
    ftsEnabled = true;
  } catch (e) {
    console.warn(`[向量引擎] 创建 ${names.ftsTable} 失败：`, e instanceof Error ? e.message : e);
  }
  return { vecEnabled, ftsEnabled };
}

export function upsertVecRow(
  db: Database.Database,
  vecTable: string,
  rowid: number,
  vec: Buffer | Float32Array | null | undefined,
): void {
  const buf = normalizeVecBuffer(vec);
  if (!buf || !Number.isInteger(rowid) || rowid <= 0) return;
  const rid = BigInt(rowid);
  try {
    db.prepare(`DELETE FROM ${vecTable} WHERE rowid = ?`).run(rid);
    db.prepare(`INSERT INTO ${vecTable}(rowid, embedding) VALUES (?, ?)`).run(rid, buf);
  } catch {  }
}

export function deleteVecRow(db: Database.Database, vecTable: string, rowid: number): void {
  if (!Number.isInteger(rowid) || rowid <= 0) return;
  try { db.prepare(`DELETE FROM ${vecTable} WHERE rowid = ?`).run(BigInt(rowid)); } catch {  }
}

export function upsertFtsRow(
  db: Database.Database,
  ftsTable: string,
  rowid: number,
  text: string,
): void {
  if (!Number.isInteger(rowid) || rowid <= 0) return;
  const grams = toCjkFtsGrams(text);
  try {
    db.prepare(`DELETE FROM ${ftsTable} WHERE rowid = ?`).run(rowid);
    if (grams) db.prepare(`INSERT INTO ${ftsTable}(rowid, grams) VALUES (?, ?)`).run(rowid, grams);
  } catch {  }
}

export function deleteFtsRow(db: Database.Database, ftsTable: string, rowid: number): void {
  if (!Number.isInteger(rowid) || rowid <= 0) return;
  try { db.prepare(`DELETE FROM ${ftsTable} WHERE rowid = ?`).run(rowid); } catch {  }
}

export function queryVecTopK(
  db: Database.Database,
  vecTable: string,
  queryVec: Float32Array | null | undefined,
  k = 80,
): number[] {
  const buf = normalizeVecBuffer(queryVec);
  if (!buf) return [];
  try {
    const rows = db.prepare(
      `SELECT rowid FROM ${vecTable} WHERE embedding MATCH ? AND k = ? ORDER BY distance`,
    ).all(buf, Math.max(1, Math.min(250, k))) as { rowid: number }[];
    return rows.map((r) => Number(r.rowid));
  } catch {
    return [];
  }
}

export function queryFtsTopK(
  db: Database.Database,
  ftsTable: string,
  ftsQuery: string,
  limit = 80,
): number[] {
  const q = ftsQuery.trim();
  if (!q) return [];
  try {
    const rows = db.prepare(
      `SELECT rowid FROM ${ftsTable} WHERE ${ftsTable} MATCH ? ORDER BY bm25(${ftsTable}) LIMIT ?`,
    ).all(q, Math.max(1, Math.min(300, limit))) as { rowid: number }[];
    return rows.map((r) => Number(r.rowid));
  } catch {
    return [];
  }
}
