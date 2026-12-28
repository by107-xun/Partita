import { filterSecrets } from "../secretFilter";
import Database from "better-sqlite3";
import { BeliefStore } from "../cognition/belief/BeliefStore";
import { EvidenceStore } from "../cognition/evidence/EvidenceStore";
import { embedReady, embedText, vecToBuf } from "../embed";
import { dataPath } from "../paths";
import { V2_FOUNDATION_MIGRATIONS } from "../storage/migrations/001_v2_foundation";
import { runMigrations } from "../storage/migrations/MigrationRunner";
import { CHANNELS, OBSERVED_CHANNELS, type ObservedChannel } from "./channels";
import type { RecallItem } from "./recall";
import { MERGE_BOOST, MERGE_CAP, relateObserved } from "./revise";
import { noteSegmentFromObserved } from "./segments";
import {
  buildCjkFtsOrQuery,
  buildNamesFtsQuery,
  deleteFtsRow,
  deleteVecRow,
  ensureHybridIndexTables,
  queryFtsTopK,
  queryVecTopK,
  upsertFtsRow,
  upsertVecRow,
} from "../vectorStore";

export const OBSERVED_SCOPE = { userId: "owner", companionId: "pet" } as const;
const IDENTITY = { ...OBSERVED_SCOPE, conversationId: "", sessionId: "", deviceId: "" };

let db: Database.Database | null = null;
let evidence: EvidenceStore | null = null;
let beliefs: BeliefStore | null = null;
let obsVecIndexOn = false;
let obsFtsIndexOn = false;

function syncObservedIndexByBeliefId(database: Database.Database, beliefId: string): void {
  if (!obsFtsIndexOn && !obsVecIndexOn) return;
  try {
    const r = database.prepare(`SELECT i.rowid AS rid, i.source_label, i.doing, i.vec, v.statement, v.status
      FROM observed_index i JOIN beliefs b ON b.id=i.belief_id
      JOIN belief_versions v ON v.belief_id=b.id AND v.version=b.current_version
      WHERE i.belief_id=?`).get(beliefId) as { rid: number; source_label: string; doing: string; vec: Buffer | null; statement: string; status: string } | undefined;
    if (!r) return;
    if (r.status !== "active") {
      if (obsFtsIndexOn) deleteFtsRow(database, "observed_fts", r.rid);
      if (obsVecIndexOn) deleteVecRow(database, "observed_vec", r.rid);
      return;
    }
    if (obsFtsIndexOn) upsertFtsRow(database, "observed_fts", r.rid, `${r.statement} ${r.source_label} ${r.doing}`);
    if (obsVecIndexOn && r.vec) upsertVecRow(database, "observed_vec", r.rid, r.vec);
  } catch {  }
}

function scheduleObservedHybridBackfill(database: Database.Database): void {
  if (!obsFtsIndexOn && !obsVecIndexOn) return;
  let cursor = 0;
  let syncedFts = 0;
  let syncedVec = 0;
  const step = () => {
    if (db !== database) return;
    try {
      const batch = database.prepare(`SELECT i.rowid AS rid, i.source_label, i.doing, i.vec, v.statement
        FROM observed_index i JOIN beliefs b ON b.id=i.belief_id
        JOIN belief_versions v ON v.belief_id=b.id AND v.version=b.current_version
        WHERE v.status='active' AND i.rowid > ? ORDER BY i.rowid ASC LIMIT 400`).all(cursor) as {
          rid: number; source_label: string; doing: string; vec: Buffer | null; statement: string;
        }[];
      if (!batch.length) {
        if (syncedFts > 0 || syncedVec > 0) {
          console.log(`[见闻库·混合索引] 后台全库同步完成（FTS5 +${syncedFts} / sqlite-vec +${syncedVec}）`);
        }
        return;
      }
      const lo = batch[0].rid;
      const hi = batch[batch.length - 1].rid;
      const hasFts = obsFtsIndexOn
        ? new Set((database.prepare("SELECT rowid FROM observed_fts WHERE rowid BETWEEN ? AND ?").all(lo, hi) as { rowid: number }[]).map((x) => Number(x.rowid)))
        : null;
      const hasVec = obsVecIndexOn
        ? new Set((database.prepare("SELECT rowid FROM observed_vec WHERE rowid BETWEEN ? AND ?").all(lo, hi) as { rowid: number }[]).map((x) => Number(x.rowid)))
        : null;
      const tx = database.transaction(() => {
        for (const r of batch) {
          cursor = r.rid;
          if (obsFtsIndexOn && hasFts && !hasFts.has(r.rid)) {
            upsertFtsRow(database, "observed_fts", r.rid, `${r.statement} ${r.source_label} ${r.doing}`);
            syncedFts++;
          }
          if (obsVecIndexOn && r.vec && hasVec && !hasVec.has(r.rid)) {
            upsertVecRow(database, "observed_vec", r.rid, r.vec);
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

export function initObserved(file = dataPath("observed.db")): boolean {
  try {
    const d = new Database(file);
    d.pragma("journal_mode = WAL");
    d.pragma("synchronous = NORMAL");
    d.pragma("cache_size = -16000");
    d.pragma("mmap_size = 0");
    d.pragma("busy_timeout = 3000");
    d.pragma("foreign_keys = ON");
    runMigrations(d, V2_FOUNDATION_MIGRATIONS);
    d.exec(`
      CREATE TABLE IF NOT EXISTS observed_index (
        belief_id     TEXT PRIMARY KEY REFERENCES beliefs(id),
        channel       TEXT NOT NULL,
        source_label  TEXT NOT NULL DEFAULT '',   -- 「腾讯会议」「哔哩哔哩 里的「…」」
        doing         TEXT NOT NULL DEFAULT '',   -- 那一段在干什么（一句话，给召回时当背景）
        observed_from INTEGER NOT NULL,           -- 听到 / 看到的时刻（不是写进来的时刻）
        observed_to   INTEGER NOT NULL,
        group_id      TEXT NOT NULL DEFAULT '',   -- 同一段抽出来的几条（录屏一窗 = 一条笔记）
        episode_id    INTEGER,                    -- 跟主人相关、过了桥的那条经历（memory.db episodes.id）
        vec           BLOB,
        created_at    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_observed_channel ON observed_index(channel, observed_from);
      CREATE INDEX IF NOT EXISTS idx_observed_group ON observed_index(group_id);
      CREATE INDEX IF NOT EXISTS idx_observed_from ON observed_index(observed_from DESC, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_observed_channel_source ON observed_index(channel, source_label, observed_from DESC);
    `);
    const cols = (d.prepare("PRAGMA table_info(observed_index)").all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes("last_recalled_at")) d.exec("ALTER TABLE observed_index ADD COLUMN last_recalled_at INTEGER");
    if (!cols.includes("local_only")) d.exec("ALTER TABLE observed_index ADD COLUMN local_only INTEGER NOT NULL DEFAULT 0");
    if (!cols.includes("domain")) d.exec("ALTER TABLE observed_index ADD COLUMN domain TEXT NOT NULL DEFAULT 'life'");
    db = d;
    evidence = new EvidenceStore(d);
    beliefs = new BeliefStore(d);
    const idx = ensureHybridIndexTables(d, { vecTable: "observed_vec", ftsTable: "observed_fts" });
    obsVecIndexOn = idx.vecEnabled;
    obsFtsIndexOn = idx.ftsEnabled;
    scheduleObservedHybridBackfill(d);
    console.log(`[见闻库] 就绪：${file}，${countObserved()} 条（混合索引：vec=${obsVecIndexOn ? "开" : "关"}/fts=${obsFtsIndexOn ? "开" : "关"}）`);
    return true;
  } catch (e) {
    console.error("[见闻库] 打开失败（这次感知到的东西只留在录屏笔记里，不影响对话）：", e);
    db = null; evidence = null; beliefs = null;
    return false;
  }
}

export function observedReady(): boolean { return db !== null; }
export function observedDb(): Database.Database | null { return db; }

export function countObserved(): number {
  return db ? (db.prepare("SELECT COUNT(*) AS n FROM observed_index").get() as { n: number }).n : 0;
}

export type ObservedDomain = "life" | "work";

export interface ObservedInput {
  channel: ObservedChannel;
  points: readonly string[];
  sourceLabel?: string;
  doing?: string;
  fromMs: number;
  toMs: number;
  groupId: string;
  localOnly?: boolean;
  domain?: ObservedDomain;
  skipSecretFilter?: boolean;
}

export interface ObservedItem {
  id: string;
  channel: ObservedChannel;
  statement: string;
  confidence: number;
  status: string;
  sourceLabel: string;
  doing: string;
  fromMs: number;
  toMs: number;
  groupId: string;
  episodeId: number | null;
  localOnly?: boolean;
  domain?: ObservedDomain;
}

const observedHooks: ((input: ObservedInput, ids: readonly string[]) => void)[] = [];
export function onObservedRecorded(fn: (input: ObservedInput, ids: readonly string[]) => void): () => void {
  observedHooks.push(fn);
  return () => { const i = observedHooks.indexOf(fn); if (i >= 0) observedHooks.splice(i, 1); };
}

export function recordObserved(input: ObservedInput): string[] {
  if (!db || !evidence || !beliefs) return [];
  if (!OBSERVED_CHANNELS.includes(input.channel)) throw new TypeError(`未知渠道：${input.channel}`);
  const spec = CHANNELS[input.channel];
  const now = Date.now();
  const ids: string[] = [];
  const localOnlyInt = input.localOnly ? 1 : 0;
  const domain: ObservedDomain = input.domain === "work" ? "work" : "life";
  const keepRawForLocalNote = input.skipSecretFilter === true && localOnlyInt === 1;
  const write = db.transaction(() => {
    for (const raw of input.points) {
      const trimmed = raw.trim();
      const statement = keepRawForLocalNote ? trimmed : filterSecrets(trimmed);
      if (!statement) continue;
      const ev = evidence!.create({
        provenance: spec.provenance, content: statement, identity: IDENTITY,
        capturedAt: input.fromMs, receivedAt: now, confidence: spec.confidence,
        context: {
          channel: input.channel, sourceLabel: input.sourceLabel ?? "", groupId: input.groupId,
          ...(localOnlyInt ? { localOnly: true } : {}),
          ...(domain === "work" ? { domain } : {}),
        },
      });
      const same = findSameThing(input.channel, statement, now, input.sourceLabel ?? "");
      if (same) {
        const cur = beliefs!.getById(same.id)!;
        const merged = same.how === "merge";
        beliefs!.revise({
          beliefId: same.id, expectedVersion: cur.currentVersion, operation: "supersede",
          ...(merged ? {} : { statement }),
          confidence: merged ? Math.min(MERGE_CAP, (cur.version.confidence ?? spec.confidence) + MERGE_BOOST) : spec.confidence,
          evidence: [{ evidenceId: ev.id, relation: "supports" }],
          reason: merged ? "又听到一次，可信度上调" : `后来的说法不一样，新的取代旧的（旧的是「${cur.version.statement}」）`,
        });
        if (input.fromMs >= same.observedFrom) {
          db!.prepare("UPDATE observed_index SET observed_from=?, observed_to=?, group_id=?, doing=?, local_only=MAX(local_only, ?), domain=CASE WHEN ?='work' THEN 'work' ELSE domain END, vec=CASE WHEN ? THEN vec ELSE NULL END WHERE belief_id=?")
            .run(input.fromMs, input.toMs, input.groupId, input.doing ?? "", localOnlyInt, domain, merged ? 1 : 0, same.id);
        } else {
          db!.prepare("UPDATE observed_index SET local_only=MAX(local_only, ?), domain=CASE WHEN ?='work' THEN 'work' ELSE domain END, vec=CASE WHEN ? THEN vec ELSE NULL END WHERE belief_id=?")
            .run(localOnlyInt, domain, merged ? 1 : 0, same.id);
        }
        console.log(`[见闻库] ${merged ? "又听到一次，归进" : "说法变了，取代"}已有的一条：${localOnlyInt ? "（仅本机记录）" : cur.version.statement.slice(0, 24)}`);
        ids.push(same.id);
        continue;
      }
      const b = beliefs!.create({
        ...OBSERVED_SCOPE, statement, kind: "observation", confidence: spec.confidence,
        contexts: [`channel:${input.channel}`], evidence: [{ evidenceId: ev.id, relation: "supports" }],
        reason: `${spec.label}${input.sourceLabel ? `·${input.sourceLabel}` : ""}`,
      });
      db!.prepare(`INSERT INTO observed_index(belief_id, channel, source_label, doing, observed_from, observed_to, group_id, local_only, domain, created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run(b.id, input.channel, input.sourceLabel ?? "", input.doing ?? "",
        input.fromMs, input.toMs, input.groupId, localOnlyInt, domain, new Date(now).toISOString());
      ids.push(b.id);
    }
  });
  write();
  for (const id of ids) {
    if (db) syncObservedIndexByBeliefId(db, id);
    embedObserved(id);
  }
  console.log(`[见闻库] +${ids.length} 条（${spec.label}${input.sourceLabel ? `·${input.sourceLabel}` : ""}）`);
  if (ids.length) {
    noteSegmentFromObserved(input);
    for (const fn of observedHooks) { try { fn(input, ids); } catch {  } }
  }
  return ids;
}

function findSameThing(channel: ObservedChannel, statement: string, now: number, sourceLabel = ""): { id: string; how: "merge" | "supersede"; observedFrom: number } | null {
  if (channel === "email" || channel === "note") return null;
  const spec = CHANNELS[channel];
  const rows = (channel === "chat"
    ? db!.prepare(`SELECT i.belief_id, i.observed_from, v.statement, v.status, v.contexts_json
        FROM observed_index i CROSS JOIN beliefs b ON b.id=i.belief_id
        CROSS JOIN belief_versions v ON v.belief_id=b.id AND v.version=b.current_version
        WHERE i.channel=? AND i.source_label=? ORDER BY i.observed_from DESC LIMIT 50`).all(channel, sourceLabel)
    : db!.prepare(`SELECT i.belief_id, i.observed_from, v.statement, v.status, v.contexts_json
        FROM observed_index i CROSS JOIN beliefs b ON b.id=i.belief_id
        CROSS JOIN belief_versions v ON v.belief_id=b.id AND v.version=b.current_version
        WHERE i.channel=? ORDER BY i.observed_from DESC LIMIT 50`).all(channel)) as
    { belief_id: string; observed_from: number; statement: string; status: string; contexts_json: string }[];
  for (const r of rows) {
    if (r.status !== "active" || r.contexts_json.includes("user-corrected")) continue;
    if (now - r.observed_from > spec.freshness.expireAfterMs) continue;
    const how = relateObserved(r.statement, statement);
    if (how !== "separate") return { id: r.belief_id, how, observedFrom: r.observed_from };
  }
  return null;
}

function embedObserved(id: string): void {
  if (!db || !embedReady()) return;
  const it = getObserved(id);
  if (!it) return;
  embedText([it.doing, it.statement].filter(Boolean).join(" "))
    .then((v) => {
      if (v && db) {
        const buf = vecToBuf(v);
        db.prepare("UPDATE observed_index SET vec=? WHERE belief_id=?").run(buf, id);
        if (obsVecIndexOn) {
          const row = db.prepare("SELECT rowid AS rid FROM observed_index WHERE belief_id=?").get(id) as { rid: number } | undefined;
          if (row?.rid) upsertVecRow(db, "observed_vec", row.rid, buf);
        }
      }
    })
    .catch(() => {  });
}

export async function backfillObservedVecs(): Promise<number> {
  if (!db || !embedReady()) return 0;
  const ids = (db.prepare("SELECT belief_id FROM observed_index WHERE vec IS NULL").all() as { belief_id: string }[]).map((r) => r.belief_id);
  let n = 0;
  for (const id of ids) {
    const it = getObserved(id);
    if (!it) continue;
    const v = await embedText([it.doing, it.statement].filter(Boolean).join(" "));
    if (v && db) {
      const buf = vecToBuf(v);
      db.prepare("UPDATE observed_index SET vec=? WHERE belief_id=?").run(buf, id);
      if (obsVecIndexOn) {
        const row = db.prepare("SELECT rowid AS rid FROM observed_index WHERE belief_id=?").get(id) as { rid: number } | undefined;
        if (row?.rid) upsertVecRow(db, "observed_vec", row.rid, buf);
      }
      n++;
    }
  }
  return n;
}

export function linkEpisode(id: string, episodeId: number): void {
  db?.prepare("UPDATE observed_index SET episode_id=? WHERE belief_id=?").run(episodeId, id);
}

interface IndexRow {
  belief_id: string; channel: ObservedChannel; source_label: string; doing: string;
  observed_from: number; observed_to: number; group_id: string; episode_id: number | null;
  local_only?: number | null; domain?: string | null;
}

function toItem(r: IndexRow): ObservedItem | null {
  const b = beliefs?.getById(r.belief_id);
  if (!b) return null;
  return {
    id: r.belief_id, channel: r.channel, statement: b.version.statement, confidence: b.version.confidence ?? 0,
    status: b.version.status, sourceLabel: r.source_label, doing: r.doing,
    fromMs: r.observed_from, toMs: r.observed_to, groupId: r.group_id, episodeId: r.episode_id,
    localOnly: r.local_only === 1,
    domain: r.domain === "work" ? "work" : "life",
  };
}

export function getObserved(id: string): ObservedItem | null {
  const r = db?.prepare("SELECT * FROM observed_index WHERE belief_id=?").get(id) as IndexRow | undefined;
  return r ? toItem(r) : null;
}

export function recentChatLines(sourceLabel: string, beforeMs: number, limit = 20, windowMs = 24 * 3600_000): string[] {
  if (!db) return [];
  const rows = db.prepare(`SELECT * FROM observed_index WHERE channel = 'chat' AND source_label = ? AND local_only = 0 AND observed_from < ? AND observed_from >= ?
    ORDER BY observed_from DESC, created_at DESC LIMIT ?`).all(sourceLabel, beforeMs, beforeMs - windowMs, limit) as IndexRow[];
  return rows.map(toItem).filter((x): x is ObservedItem => x !== null).map((x) => x.statement).reverse();
}

export function recentChatContext(
  sourceLabel: string,
  beforeMs: number,
  opts?: { limit?: number; fallbackWindowMs?: number; conversationId?: string },
): { lines: string[]; times: number[] } {
  if (!db || !sourceLabel) return { lines: [], times: [] };
  const limit = opts?.limit ?? 20;
  const fallbackWindowMs = opts?.fallbackWindowMs ?? 7 * 86_400_000;
  const fromMs = beforeMs - fallbackWindowMs;
  const ev = chatEvidence(sourceLabel, fromMs, beforeMs, limit, opts?.conversationId);
  if (ev.length) {
    return {
      lines: ev.map((r) => r.text),
      times: ev.map((r) => r.atMs),
    };
  }
  const fallback = recentChatLines(sourceLabel, beforeMs, limit, fallbackWindowMs);
  return { lines: fallback, times: [] };
}

export function chatEvidence(sourceLabel: string, fromMs: number, beforeMs: number, limit = 200, conversationId?: string): { text: string; sourceLabel: string; atMs: number }[] {
  if (!db) return [];
  const rows = db.prepare(`SELECT content, captured_at, json_extract(context_json, '$.sourceLabel') AS label FROM evidence
    WHERE captured_at >= ? AND captured_at < ? AND json_extract(context_json, '$.channel') = 'chat'
    AND (CASE WHEN json_valid(context_json) THEN COALESCE(json_extract(context_json, '$.localOnly'), 0) ELSE 0 END) = 0
    ${sourceLabel ? "AND json_extract(context_json, '$.sourceLabel') = ?" : ""}
    ${conversationId ? "AND instr(json_extract(context_json, '$.groupId'), 'wx:'||?||':') = 1" : ""}
    ORDER BY captured_at DESC, rowid DESC LIMIT ?`).all(fromMs, beforeMs, ...(sourceLabel ? [sourceLabel] : []), ...(conversationId ? [conversationId] : []), limit) as { content: string; captured_at: number; label: string | null }[];
  return rows.map((r) => ({ text: r.content, sourceLabel: r.label ?? "", atMs: r.captured_at })).reverse();
}

export function partnerSharedGroupEvidence(
  partner: string,
  fromMs: number,
  beforeMs: number,
  limit = 300,
): { text: string; sourceLabel: string; atMs: number }[] {
  const clean = partner.trim();
  if (!db || clean.length < 2) return [];
  const pFull = `${clean}：%`;
  const pHalf = `${clean}:%`;
  const groups = db.prepare(`SELECT json_extract(context_json, '$.sourceLabel') AS label, MAX(captured_at) AS last_at
    FROM evidence
    WHERE captured_at >= ? AND captured_at < ? AND json_extract(context_json, '$.channel') = 'chat'
      AND (CASE WHEN json_valid(context_json) THEN COALESCE(json_extract(context_json, '$.localOnly'), 0) ELSE 0 END) = 0
      AND json_extract(context_json, '$.sourceLabel') IS NOT NULL
      AND json_extract(context_json, '$.sourceLabel') != ''
      AND json_extract(context_json, '$.sourceLabel') != ?
      AND (content LIKE ? OR content LIKE ?)
    GROUP BY label
    ORDER BY last_at DESC
    LIMIT 3`).all(fromMs, beforeMs, clean, pFull, pHalf) as { label: string; last_at: number }[];
  if (!groups.length) return [];
  const labels = groups.map((g) => g.label).filter(Boolean);
  const placeholders = labels.map(() => "?").join(", ");
  const rows = db.prepare(`SELECT content, captured_at, json_extract(context_json, '$.sourceLabel') AS label FROM evidence
    WHERE captured_at >= ? AND captured_at < ? AND json_extract(context_json, '$.channel') = 'chat'
      AND (CASE WHEN json_valid(context_json) THEN COALESCE(json_extract(context_json, '$.localOnly'), 0) ELSE 0 END) = 0
      AND json_extract(context_json, '$.sourceLabel') IN (${placeholders})
    ORDER BY captured_at DESC, rowid DESC LIMIT ?`).all(fromMs, beforeMs, ...labels, limit) as { content: string; captured_at: number; label: string | null }[];
  return rows.map((r) => ({ text: r.content, sourceLabel: r.label ?? "", atMs: r.captured_at })).reverse();
}

export function eventChatLines(from: number, now: number, ownersOnly: boolean) {
  if (!db) return [];
  const rows = db.prepare(`SELECT substr(content, 1, 1800) AS text, captured_at AS atMs, received_at AS receivedAt,
    json_extract(context_json, '$.groupId') AS gid FROM evidence
    WHERE captured_at BETWEEN ? AND ? AND received_at <= ?
    AND ${ownersOnly ? "content LIKE '我（主人自己）%' AND length(content)<=220" : "(length(content)>=12 OR instr(content,'取消')>0)"}
    AND json_valid(context_json) AND json_extract(context_json,'$.channel')='chat'
    AND COALESCE(json_extract(context_json,'$.localOnly'),0)=0
    ORDER BY captured_at DESC, rowid DESC LIMIT ?`).all(from, now, now, ownersOnly ? 600 : 3600) as
    { text: string; atMs: number; receivedAt: number; gid: string | null }[];
  return rows.reverse();
}

export function listObserved(opts: {
  channel?: ObservedChannel;
  groupId?: string;
  doing?: string;
  sinceMs?: number;
  untilMs?: number;
  limit?: number;
} = {}): ObservedItem[] {
  if (!db) return [];
  const where: string[] = [], args: unknown[] = [];
  if (opts.channel) { where.push("i.channel=?"); args.push(opts.channel); }
  if (opts.groupId !== undefined) { where.push("i.group_id=?"); args.push(opts.groupId); }
  if (opts.doing !== undefined) { where.push("i.doing=?"); args.push(opts.doing); }
  if (typeof opts.sinceMs === "number" && Number.isFinite(opts.sinceMs)) { where.push("i.observed_from>=?"); args.push(opts.sinceMs); }
  if (typeof opts.untilMs === "number" && Number.isFinite(opts.untilMs)) { where.push("i.observed_from<=?"); args.push(opts.untilMs); }
  const rows = db.prepare(`SELECT i.belief_id, i.channel, i.source_label, i.doing, i.observed_from, i.observed_to,
      i.group_id, i.episode_id, i.local_only, i.domain,
      v.statement, v.confidence, v.status
    FROM observed_index i
    CROSS JOIN beliefs b ON b.id=i.belief_id
    CROSS JOIN belief_versions v ON v.belief_id=b.id AND v.version=b.current_version
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY i.observed_from DESC, i.created_at DESC LIMIT ?`).all(...args, opts.limit ?? 200) as (IndexRow & {
      statement: string; confidence: number | null; status: string;
    })[];
  return rows.map((r) => ({
    id: r.belief_id,
    channel: r.channel,
    statement: r.statement,
    confidence: r.confidence ?? 0,
    status: r.status,
    sourceLabel: r.source_label,
    doing: r.doing,
    fromMs: r.observed_from,
    toMs: r.observed_to,
    groupId: r.group_id,
    episodeId: r.episode_id,
    localOnly: r.local_only === 1,
    domain: r.domain === "work" ? "work" : "life",
  }));
}

export function deleteObservedGroup(groupId: string): number[] {
  if (!db) return [];
  return deleteRows(db.prepare("SELECT belief_id, episode_id FROM observed_index WHERE group_id=?").all(groupId) as { belief_id: string; episode_id: number | null }[]);
}

export function deleteObservedItem(id: string): number | null {
  if (!db) return null;
  return deleteRows(db.prepare("SELECT belief_id, episode_id FROM observed_index WHERE belief_id=?").all(id) as { belief_id: string; episode_id: number | null }[])[0] ?? null;
}

function deleteRows(rows: { belief_id: string; episode_id: number | null }[]): number[] {
  if (!db || !rows.length) return [];
  const del = db.transaction(() => {
    for (const { belief_id: id } of rows) {
      const ridRow = db!.prepare("SELECT rowid AS rid FROM observed_index WHERE belief_id=?").get(id) as { rid: number } | undefined;
      const evIds = (db!.prepare("SELECT DISTINCT evidence_id FROM belief_evidence WHERE belief_id=?").all(id) as { evidence_id: string }[]).map((x) => x.evidence_id);
      db!.prepare("DELETE FROM observed_index WHERE belief_id=?").run(id);
      if (ridRow?.rid) {
        if (obsVecIndexOn) deleteVecRow(db!, "observed_vec", ridRow.rid);
        if (obsFtsIndexOn) deleteFtsRow(db!, "observed_fts", ridRow.rid);
      }
      db!.prepare("DELETE FROM belief_evidence WHERE belief_id=?").run(id);
      db!.prepare("DELETE FROM belief_versions WHERE belief_id=?").run(id);
      db!.prepare("DELETE FROM beliefs WHERE id=?").run(id);
      for (const ev of evIds) {
        const still = db!.prepare("SELECT 1 FROM belief_evidence WHERE evidence_id=? LIMIT 1").get(ev);
        if (!still) db!.prepare("DELETE FROM evidence WHERE id=?").run(ev);
      }
    }
  });
  del();
  return rows.map((r) => r.episode_id).filter((x): x is number => x !== null);
}

export function observedForRecall(
  channel?: ObservedChannel,
  queryHint?: { text?: string; vec?: Float32Array | null },
): RecallItem[] {
  if (!db) return [];
  type Row = {
    belief_id: string; channel: ObservedChannel; doing: string; source_label: string; observed_from: number; group_id: string;
    vec: Buffer | null; last_recalled_at: number | null; local_only: number | null; domain: string | null;
    statement: string; confidence: number | null; status: string;
  };
  const candidateRids = new Set<number>();
  if (obsVecIndexOn && queryHint?.vec) {
    for (const rid of queryVecTopK(db, "observed_vec", queryHint.vec, 100)) candidateRids.add(rid);
  }
  if (obsFtsIndexOn && queryHint?.text) {
    const ftsQ = buildCjkFtsOrQuery(queryHint.text);
    if (ftsQ) {
      for (const rid of queryFtsTopK(db, "observed_fts", ftsQ, 100)) candidateRids.add(rid);
    }
  }
  const recentLimit = candidateRids.size > 0 ? 250 : 500;
  const recentRows = db.prepare(`SELECT i.belief_id, i.channel, i.doing, i.source_label, i.observed_from, i.group_id, i.vec, i.last_recalled_at,
      i.local_only, i.domain, v.statement, v.confidence, v.status
    FROM observed_index i CROSS JOIN beliefs b ON b.id=i.belief_id
    CROSS JOIN belief_versions v ON v.belief_id=b.id AND v.version=b.current_version
    WHERE v.status='active' ${channel ? "AND i.channel=?" : ""}
    ORDER BY i.observed_from DESC LIMIT ?`).all(...(channel ? [channel, recentLimit] : [recentLimit])) as Row[];

  const merged = new Map<string, Row>();
  for (const r of recentRows) {
    if (r.status === "active") merged.set(r.belief_id, r);
  }
  if (candidateRids.size > 0) {
    const ridList = [...candidateRids];
    const placeholders = ridList.map(() => "?").join(",");
    const extraRows = db.prepare(`SELECT i.belief_id, i.channel, i.doing, i.source_label, i.observed_from, i.group_id, i.vec, i.last_recalled_at,
        i.local_only, i.domain, v.statement, v.confidence, v.status
      FROM observed_index i JOIN beliefs b ON b.id=i.belief_id
      JOIN belief_versions v ON v.belief_id=b.id AND v.version=b.current_version
      WHERE i.rowid IN (${placeholders}) AND v.status='active' ${channel ? "AND i.channel=?" : ""}`)
      .all(...ridList, ...(channel ? [channel] : [])) as Row[];
    for (const r of extraRows) {
      if (r.status === "active" && !merged.has(r.belief_id)) merged.set(r.belief_id, r);
    }
  }
  return [...merged.values()].map((r) => ({
    id: r.belief_id, channel: r.channel, statement: r.statement, doing: r.doing, sourceLabel: r.source_label,
    confidence: r.confidence ?? 0, fromMs: r.observed_from, groupId: r.group_id, lastRecalledAt: r.last_recalled_at,
    localOnly: r.local_only === 1,
    domain: r.domain === "work" ? "work" : "life",
    vec: r.vec ? new Float32Array(r.vec.buffer.slice(r.vec.byteOffset, r.vec.byteOffset + r.vec.byteLength)) : null,
  }));
}

export function observedForPeople(names: readonly string[], limit = 100): RecallItem[] {
  if (!db) return [];
  const clean = [...new Set(names.map((s) => s.trim()).filter((s) => s.length >= 2))].slice(0, 12);
  if (!clean.length) return [];
  type Row = {
    belief_id: string; channel: ObservedChannel; doing: string; source_label: string; observed_from: number; group_id: string;
    vec: Buffer | null; last_recalled_at: number | null; local_only: number | null; domain: string | null;
    statement: string; confidence: number | null; status: string;
  };
  let direct: Row[] = [];
  if (obsFtsIndexOn) {
    const ftsQ = buildNamesFtsQuery(clean);
    const rids = ftsQ ? queryFtsTopK(db, "observed_fts", ftsQ, Math.max(limit * 2, 160)) : [];
    if (rids.length > 0) {
      const placeholders = rids.map(() => "?").join(",");
      direct = db.prepare(`SELECT i.belief_id, i.channel, i.doing, i.source_label, i.observed_from, i.group_id, i.vec, i.last_recalled_at,
          i.local_only, i.domain, v.statement, v.confidence, v.status
        FROM observed_index i JOIN beliefs b ON b.id=i.belief_id
        JOIN belief_versions v ON v.belief_id=b.id AND v.version=b.current_version
        WHERE i.rowid IN (${placeholders}) AND v.status='active' AND i.channel NOT IN ('media','notify')
        ORDER BY i.observed_from DESC LIMIT ?`).all(...rids, limit) as Row[];
    }
  }
  if (!direct.length) {
    const likes = clean.map((n) => `%${n.replace(/[%_]/g, "")}%`);
    const clauses = likes.map(() => "(v.statement LIKE ? OR i.source_label LIKE ? OR i.doing LIKE ?)").join(" OR ");
    const params = likes.flatMap((l) => [l, l, l]);
    direct = db.prepare(`SELECT i.belief_id, i.channel, i.doing, i.source_label, i.observed_from, i.group_id, i.vec, i.last_recalled_at,
        i.local_only, i.domain, v.statement, v.confidence, v.status
      FROM observed_index i JOIN beliefs b ON b.id=i.belief_id
      JOIN belief_versions v ON v.belief_id=b.id AND v.version=b.current_version
      WHERE v.status='active' AND i.channel NOT IN ('media','notify') AND (${clauses})
      ORDER BY i.observed_from DESC LIMIT ?`).all(...params, limit) as Row[];
  }

  const recentGroups = [...new Set(direct.map((r) => r.group_id).filter(Boolean))].slice(0, 8);
  const siblings: Row[] = recentGroups.length
    ? (db.prepare(`SELECT i.belief_id, i.channel, i.doing, i.source_label, i.observed_from, i.group_id, i.vec, i.last_recalled_at,
        i.local_only, i.domain, v.statement, v.confidence, v.status
      FROM observed_index i JOIN beliefs b ON b.id=i.belief_id
      JOIN belief_versions v ON v.belief_id=b.id AND v.version=b.current_version
      WHERE v.status='active' AND i.group_id IN (${recentGroups.map(() => "?").join(",")})
      ORDER BY i.observed_from DESC LIMIT 80`).all(...recentGroups) as Row[])
    : [];

  const merged = new Map<string, Row>();
  for (const r of [...direct, ...siblings]) {
    if (r.status === "active" && !merged.has(r.belief_id)) merged.set(r.belief_id, r);
  }
  return [...merged.values()].map((r) => ({
    id: r.belief_id, channel: r.channel, statement: r.statement, doing: r.doing, sourceLabel: r.source_label,
    confidence: r.confidence ?? 0, fromMs: r.observed_from, groupId: r.group_id, lastRecalledAt: r.last_recalled_at,
    localOnly: r.local_only === 1,
    domain: r.domain === "work" ? "work" : "life",
    vec: r.vec ? new Float32Array(r.vec.buffer.slice(r.vec.byteOffset, r.vec.byteOffset + r.vec.byteLength)) : null,
  }));
}

export function markObservedRecalled(ids: readonly string[], at = Date.now()): void {
  if (!db || !ids.length) return;
  const st = db.prepare("UPDATE observed_index SET last_recalled_at=? WHERE belief_id=?");
  for (const id of ids) st.run(at, id);
}

function userEvidence(words: string, now: number) {
  return evidence!.create({
    provenance: "user_explicit", content: words.trim().slice(0, 300), identity: IDENTITY,
    capturedAt: now, receivedAt: now, confidence: 1, context: { said: "owner" },
  });
}

export function correctObserved(id: string, ownerWords: string, fix: boolean, now = Date.now()): { newId: string | null; episodeId: number | null } | null {
  if (!db || !beliefs || !evidence) return null;
  const cur = beliefs.getById(id);
  const row = db.prepare("SELECT * FROM observed_index WHERE belief_id=?").get(id) as IndexRow | undefined;
  if (!cur || !row || cur.version.status !== "active") return null;
  let newId: string | null = null;
  const run = db.transaction(() => {
    const ev = userEvidence(ownerWords, now);
    if (fix) {
      const b = beliefs!.create({
        ...OBSERVED_SCOPE, statement: `主人更正：${ownerWords.trim()}`, kind: "observation", confidence: 1,
        contexts: [`channel:${row.channel}`, "user-corrected"], evidence: [{ evidenceId: ev.id, relation: "supports" }],
        reason: `主人更正了「${cur.version.statement}」`,
      });
      db!.prepare(`INSERT INTO observed_index(belief_id, channel, source_label, doing, observed_from, observed_to, group_id, created_at)
        VALUES(?,?,?,?,?,?,?,?)`).run(b.id, row.channel, row.source_label, row.doing, row.observed_from, row.observed_to, row.group_id, new Date(now).toISOString());
      newId = b.id;
    }
    beliefs!.revise({
      beliefId: id, expectedVersion: cur.currentVersion, operation: "invalidate",
      evidence: [{ evidenceId: ev.id, relation: "contradicts" }],
      ...(newId ? { relatedBeliefIds: [newId] } : {}),
      reason: `主人说不对：${ownerWords.trim().slice(0, 60)}`,
    });
    if (row.episode_id !== null) db!.prepare("UPDATE observed_index SET episode_id=NULL WHERE belief_id=?").run(id);
  });
  run();
  if (newId) embedObserved(newId);
  console.log(`[见闻库] 主人说不对 → 作废「${cur.version.statement.slice(0, 24)}」${newId ? "，照他的话另记了一条" : ""}${row.episode_id !== null ? "，经历里那条他的事也撤掉" : ""}`);
  return { newId, episodeId: row.episode_id };
}

export function unlinkOwnerEpisode(id: string, ownerWords: string, now = Date.now()): number | null {
  if (!db || !beliefs || !evidence) return null;
  const row = db.prepare("SELECT * FROM observed_index WHERE belief_id=?").get(id) as IndexRow | undefined;
  const cur = beliefs.getById(id);
  if (!row || !cur || row.episode_id === null) return null;
  const run = db.transaction(() => {
    const ev = userEvidence(ownerWords, now);
    beliefs!.revise({
      beliefId: id, expectedVersion: cur.currentVersion, operation: "relabel", kind: "observation",
      contexts: [...cur.version.contexts.filter((c) => c !== "owner-related"), "not-owner"],
      evidence: [{ evidenceId: ev.id, relation: "context" }],
      reason: `主人说不是他的事：${ownerWords.trim().slice(0, 60)}`,
    });
    db!.prepare("UPDATE observed_index SET episode_id=NULL WHERE belief_id=?").run(id);
  });
  run();
  return row.episode_id;
}

export function observedIdOfEpisode(episodeId: number): string | null {
  const r = db?.prepare("SELECT belief_id FROM observed_index WHERE episode_id=?").get(episodeId) as { belief_id: string } | undefined;
  return r?.belief_id ?? null;
}

export interface ObservedVersionView { version: number; operation: string; statement: string; status: string; confidence: number | null; reason: string; at: string }
export function observedHistory(id: string): ObservedVersionView[] {
  return (beliefs?.getHistory(id) ?? []).map((v) => ({
    version: v.version, operation: v.operation, statement: v.statement, status: v.status,
    confidence: v.confidence ?? null, reason: v.reason ?? "", at: v.createdAt,
  }));
}

export const SURFACED_TTL_MS = 10 * 60_000;
let surfaced: { observed: { id: string; statement: string; groupId?: string }[]; ownerEpisodes: { id: number; content: string }[]; at: number } | null = null;
export function noteSurfaced(observed: { id: string; statement: string; groupId?: string }[], ownerEpisodes: { id: number; content: string }[], at = Date.now()): void {
  surfaced = observed.length || ownerEpisodes.length ? { observed, ownerEpisodes, at } : surfaced;
}
export function recentlySurfaced(now = Date.now()) {
  return surfaced && now - surfaced.at <= SURFACED_TTL_MS ? surfaced : null;
}
export function clearSurfaced(): void { surfaced = null; }

export function pruneOldUnlinkedObserved(keepDays = 180, now = Date.now(), maxBatch = 500): number {
  if (!db) return 0;
  const cutoff = now - Math.max(60, keepDays) * 86_400_000;
  try {
    const rows = db.prepare(
      `SELECT belief_id, episode_id FROM observed_index
       WHERE episode_id IS NULL
         AND channel IN ('ambient', 'media', 'screen', 'recording')
         AND observed_from < ?
       ORDER BY observed_from ASC
       LIMIT ?`,
    ).all(cutoff, Math.max(1, Math.min(2000, maxBatch))) as { belief_id: string; episode_id: number | null }[];
    if (!rows.length) return 0;
    deleteRows(rows);
    return rows.length;
  } catch {
    return 0;
  }
}

export function closeObservedForTest(): void { db?.close(); db = null; evidence = null; beliefs = null; }
