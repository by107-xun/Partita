import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import Database from "better-sqlite3";
import { ASCII_TOPIC_STOP } from "../chatCard";
import { privacyOn } from "../privacy";

export interface RecallLine { ts: number; self: boolean; text: string; hit: boolean }

const TEXT = 1;
try { zlib.zstdDecompressSync(zlib.zstdCompressSync(Buffer.from("x"))); } catch {  }
const COMPRESSED = 4;

export function decodeContent(raw: unknown, ct: number): string {
  try {
    if (ct === COMPRESSED) {
      const buf = Buffer.isBuffer(raw) ? raw : typeof raw === "string" ? Buffer.from(raw, "latin1") : null;
      return buf ? zlib.zstdDecompressSync(buf).toString("utf8") : "";
    }
    return Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw ?? "");
  } catch { return ""; }
}

export function strongAnchors(texts: readonly string[], known: readonly string[]): string[] {
  const said = texts.join(" ");
  const lower = said.toLowerCase();
  const out: string[] = [];
  const add = (w: string) => { if (!out.some((x) => x.toLowerCase() === w.toLowerCase())) out.push(w); };
  for (const k of [...known].sort((a, b) => b.length - a.length)) if (k.length >= 2 && lower.includes(k.toLowerCase())) add(k);
  for (const mm of said.matchAll(/[A-Za-z][A-Za-z0-9_+-]{2,20}/g)) if (!ASCII_TOPIC_STOP.has(mm[0].toLowerCase())) add(mm[0]);
  return out.slice(0, 4);
}

interface MsgRow { sort_seq: number; create_time: number; real_sender_id: number; message_content: unknown; ct: number }

export function searchTable(
  d: Database.Database, table: string, ownerRowIds: ReadonlySet<number>, anchors: readonly string[], beforeSec: number,
  opts: { maxHits?: number; budgetMs?: number; scanMax?: number; scanMin?: number } = {},
): RecallLine[] {
  if (!anchors.length || !/^Msg_[0-9a-fA-F]+$/.test(table)) return [];
  const maxHits = opts.maxHits ?? 3, budget = opts.budgetMs ?? 20, scanMax = opts.scanMax ?? 50_000;
  const scanMin = opts.scanMin ?? 128;
  const cols = "sort_seq, create_time, real_sender_id, message_content, WCDB_CT_message_content AS ct";
  const picked: MsgRow[] = [];
  let t0 = 0;
  const lowers = anchors.map((a) => a.toLowerCase());
  try {
    let scanned = 0;
    for (const r of d.prepare(`SELECT ${cols} FROM [${table}] WHERE local_type = ${TEXT} ORDER BY sort_seq DESC`).iterate() as IterableIterator<MsgRow>) {
      if (!t0) t0 = performance.now();
      if (++scanned > scanMax || (scanned > scanMin && (scanned & 15) === 0 && performance.now() - t0 > budget)) break;
      if (r.create_time >= beforeSec) continue;
      const text = decodeContent(r.message_content, r.ct).toLowerCase();
      if (lowers.some((a) => text.includes(a)) && picked.push(r) >= maxHits) break;
    }
  } catch {  }
  const bySeq = new Map<number, RecallLine>();
  const put = (r: MsgRow, hit: boolean) => {
    const text = decodeContent(r.message_content, r.ct).replace(/\s+/g, " ").trim();
    if (!text) return;
    const old = bySeq.get(r.sort_seq);
    bySeq.set(r.sort_seq, { ts: r.create_time, self: ownerRowIds.has(Number(r.real_sender_id)), text: text.slice(0, 120), hit: hit || !!old?.hit });
  };
  for (const r of picked) put(r, true);
  try {
    const prev = d.prepare(`SELECT ${cols} FROM [${table}] WHERE local_type = ${TEXT} AND sort_seq < ? ORDER BY sort_seq DESC LIMIT 1`);
    const next = d.prepare(`SELECT ${cols} FROM [${table}] WHERE local_type = ${TEXT} AND sort_seq > ? ORDER BY sort_seq ASC LIMIT 1`);
    for (const r of picked) {
      const p = prev.get(r.sort_seq) as MsgRow | undefined, n = next.get(r.sort_seq) as MsgRow | undefined;
      if (p) put(p, false);
      if (n && n.create_time < beforeSec) put(n, false);
    }
  } catch {  }
  return [...bySeq.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}

const shardCache = new Map<string, { shard: string; owner: Set<number>; at: number }>();
const SHARD_TTL_MS = 10 * 60_000;

export interface LocalRecallDeps { decrypted: string | null; ownerWxids: ReadonlySet<string> }

export function recallLocal(wxid: string, anchors: readonly string[], beforeSec: number, deps: LocalRecallDeps, budgetMs = 12): { lines: RecallLine[]; ms: number } {
  const t0 = performance.now();
  const done = (lines: RecallLine[]) => ({ lines, ms: Math.round((performance.now() - t0) * 10) / 10 });
  if (privacyOn() || process.env.PARTITA_REPLY_LOCAL_RECALL === "0") return done([]);
  if (!deps.decrypted || !anchors.length || !wxid || /^\d+$/.test(wxid) || wxid.endsWith("@chatroom")) return done([]);
  const msgDir = path.join(deps.decrypted, "message");
  const table = `Msg_${crypto.createHash("md5").update(wxid).digest("hex")}`;
  let shards: string[];
  const key = `${deps.decrypted}|${wxid}`;
  const hit = shardCache.get(key);
  const cached = hit && Date.now() - hit.at < SHARD_TTL_MS ? hit : null;
  try { shards = fs.readdirSync(msgDir).filter((n) => /^message_\d+\.db$/i.test(n)).sort(); } catch { return done([]); }
  if (cached && shards.includes(cached.shard)) shards = [cached.shard, ...shards.filter((s) => s !== cached.shard)];
  for (const shard of shards) {
    let d: Database.Database | null = null;
    try {
      d = new Database(path.join(msgDir, shard), { readonly: true, fileMustExist: true });
      d.pragma("busy_timeout = 200");
      if (!d.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) continue;
      let owner = cached?.shard === shard ? cached.owner : null;
      if (!owner) {
        owner = new Set<number>();
        for (const r of d.prepare("SELECT rowid, user_name FROM Name2Id").all() as { rowid: number; user_name: unknown }[]) {
          const u = Buffer.isBuffer(r.user_name) ? r.user_name.toString("utf8").trim() : String(r.user_name ?? "").trim();
          if (deps.ownerWxids.has(u)) owner.add(Number(r.rowid));
        }
        const now = Date.now();
        if (shardCache.size >= 200) {
          for (const [k, v] of shardCache) if (now - v.at >= SHARD_TTL_MS) shardCache.delete(k);
          while (shardCache.size >= 200) {
            const oldest = shardCache.keys().next().value;
            if (!oldest) break;
            shardCache.delete(oldest);
          }
        }
        shardCache.set(key, { shard, owner, at: now });
      }
      return done(searchTable(d, table, owner, anchors, beforeSec, { budgetMs }));
    } catch {  }
    finally { try { d?.close(); } catch {  } }
  }
  return done([]);
}
