import { yieldEventLoop } from "../eventLoopWatchdog";
import { findNameCandidates } from "../nameCandidates";
import type { ObservedChannel } from "./channels";
import { type ObservedInput, listObserved, observedDb } from "./store";

export function eventsOn(): boolean { return process.env.PARTITA_EVENTS !== "0"; }

export interface SegmentPerson { who: string; role: "说话" | "被提到"; sure: "确定" | "提到" }

export interface Segment {
  id: string;
  at: number;
  endAt: number;
  channel: ObservedChannel;
  label: string;
  doing: string;
  gist: string;
  people: SegmentPerson[];
  ref: string;
}

export const GIST_MAX = 240;
const SELF = /^我（主人自己）/;

export function speakerOf(point: string): string {
  const m = point.match(/^([^：:\s][^：:]{0,19}?)(?:\s+(?:发来文件|发了图片|转发了聊天记录))?[：:]/);
  if (!m) return "";
  return SELF.test(m[1]) ? "我" : m[1].trim();
}

export function segmentOf(input: Pick<ObservedInput, "channel" | "points" | "sourceLabel" | "doing" | "fromMs" | "toMs" | "groupId">): Segment {
  const people: SegmentPerson[] = [];
  const add = (p: SegmentPerson) => { if (p.who && !people.some((x) => x.who === p.who)) people.push(p); };
  if (input.channel === "chat") for (const pt of input.points) add({ who: speakerOf(pt), role: "说话", sure: "确定" });
  const text = input.points.join("\n");
  for (const c of findNameCandidates(text)) if (c.strong && (input.channel === "chat" || c.name.length === 3)) add({ who: c.name, role: "被提到", sure: "提到" });
  const gist = input.points.map((p) => p.replace(/\s+/g, " ").trim()).join(" / ");
  return {
    id: input.groupId, at: input.fromMs, endAt: input.toMs, channel: input.channel, label: input.sourceLabel ?? "", doing: input.doing ?? "",
    gist: gist.length > GIST_MAX ? `${gist.slice(0, GIST_MAX)}…` : gist, people: people.slice(0, 12), ref: input.groupId,
  };
}

function ensure(): boolean {
  const d = observedDb();
  if (!d) return false;
  d.exec(`CREATE TABLE IF NOT EXISTS segments (
    id TEXT PRIMARY KEY, at INTEGER NOT NULL, end_at INTEGER NOT NULL, channel TEXT NOT NULL, label TEXT NOT NULL DEFAULT '',
    doing TEXT NOT NULL DEFAULT '', gist TEXT NOT NULL, people TEXT NOT NULL DEFAULT '[]', ref TEXT NOT NULL, thread_id TEXT,
    created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_segments_at ON segments(at);`);
  return true;
}

function mergeGist(oldGist: string, newGist: string): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    for (const part of raw.replace(/…$/, "").split(/\s+\/\s+/)) {
      const p = part.trim();
      if (!p || seen.has(p)) continue;
      seen.add(p);
      parts.push(p);
    }
  };
  add(oldGist);
  add(newGist);
  const joined = parts.join(" / ");
  return joined.length > GIST_MAX ? `${joined.slice(0, GIST_MAX)}…` : joined;
}

function mergePeople(oldPeople: SegmentPerson[], newPeople: SegmentPerson[]): SegmentPerson[] {
  const out = [...oldPeople];
  for (const p of newPeople) {
    if (!p.who) continue;
    const idx = out.findIndex((x) => x.who === p.who);
    if (idx < 0) out.push(p);
    else if (out[idx].role !== "说话" && p.role === "说话") out[idx] = p;
  }
  return out.slice(0, 12);
}

export function writeSegment(s: Segment, now = Date.now(), opts: { replace?: boolean } = {}): void {
  if (!ensure()) return;
  const d = observedDb()!;
  let merged = s;
  if (!opts.replace) {
    const prev = d.prepare("SELECT at, end_at, gist, people, label, doing FROM segments WHERE id = ?").get(s.id) as
      { at: number; end_at: number; gist: string; people: string; label: string; doing: string } | undefined;
    if (prev) {
      let prevPeople: SegmentPerson[] = [];
      try { prevPeople = JSON.parse(String(prev.people || "[]")) as SegmentPerson[]; } catch {  }
      merged = {
        ...s,
        at: Math.min(Number(prev.at), s.at),
        endAt: Math.max(Number(prev.end_at), s.endAt),
        label: s.label || String(prev.label || ""),
        doing: s.doing || String(prev.doing || ""),
        gist: mergeGist(String(prev.gist || ""), s.gist),
        people: mergePeople(prevPeople, s.people),
      };
    }
  }
  d.prepare(`INSERT INTO segments (id, at, end_at, channel, label, doing, gist, people, ref, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET at=excluded.at, end_at=excluded.end_at, gist=excluded.gist, people=excluded.people, label=excluded.label, doing=excluded.doing`)
    .run(merged.id, merged.at, merged.endAt, merged.channel, merged.label, merged.doing, merged.gist, JSON.stringify(merged.people), merged.ref, now);
}

export function noteSegmentFromObserved(input: ObservedInput): void {
  if (!eventsOn() || input.localOnly) return;
  try { writeSegment(segmentOf(input)); } catch (e) { console.warn("[片段] 没写成（不影响见闻）：", e instanceof Error ? e.message : e); }
}

export function listSegments(fromMs: number, toMs: number, opts: { withMedia?: boolean } = {}): Segment[] {
  if (!ensure()) return [];
  const rows = observedDb()!.prepare(`SELECT * FROM segments WHERE at >= ? AND at < ? ${opts.withMedia ? "" : "AND channel <> 'media'"} ORDER BY at`).all(fromMs, toMs) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: String(r.id), at: Number(r.at), endAt: Number(r.end_at), channel: r.channel as ObservedChannel, label: String(r.label), doing: String(r.doing),
    gist: String(r.gist), people: JSON.parse(String(r.people || "[]")) as SegmentPerson[], ref: String(r.ref),
  }));
}

export function backfillSegments(fromMs: number, toMs = Date.now(), opts: { forceReplace?: boolean } = {}): number {
  const d = observedDb();
  if (!d || !ensure()) return 0;
  const missingClause = opts.forceReplace ? "" : "AND NOT EXISTS (SELECT 1 FROM segments s WHERE s.id = observed_index.group_id)";
  const groups = d.prepare(`SELECT group_id, channel, source_label, doing, MIN(observed_from) f, MAX(observed_to) t FROM observed_index
    WHERE observed_from >= ? AND observed_from < ? AND group_id <> '' AND channel <> 'notify' AND local_only = 0 ${missingClause} GROUP BY group_id`).all(fromMs, toMs) as { group_id: string; channel: ObservedChannel; source_label: string; doing: string; f: number; t: number }[];
  if (!groups.length) return 0;
  const now = Date.now();
  const tx = d.transaction((batch: typeof groups) => {
    let count = 0;
    for (const g of batch) {
      const items = listObserved({ groupId: g.group_id, limit: 60 }).sort((a, b) => a.fromMs - b.fromMs);
      if (!items.length) continue;
      writeSegment(segmentOf({ channel: g.channel, points: items.map((i) => i.statement), sourceLabel: g.source_label, doing: g.doing, fromMs: g.f, toMs: g.t, groupId: g.group_id }), now, { replace: true });
      count++;
    }
    return count;
  });
  return tx(groups);
}

export async function backfillSegmentsAsync(fromMs: number, toMs = Date.now()): Promise<number> {
  const d = observedDb();
  if (!d || !ensure()) return 0;
  const groups = d.prepare(`SELECT group_id, channel, source_label, doing, MIN(observed_from) f, MAX(observed_to) t FROM observed_index
    WHERE observed_from >= ? AND observed_from < ? AND group_id <> '' AND channel <> 'notify' AND local_only = 0
      AND NOT EXISTS (SELECT 1 FROM segments s WHERE s.id = observed_index.group_id)
    GROUP BY group_id`).all(fromMs, toMs) as { group_id: string; channel: ObservedChannel; source_label: string; doing: string; f: number; t: number }[];
  if (!groups.length) return 0;
  const now = Date.now();
  const runBatch = d.transaction((batch: typeof groups) => {
    let count = 0;
    for (const g of batch) {
      const items = listObserved({ groupId: g.group_id, limit: 60 }).sort((a, b) => a.fromMs - b.fromMs);
      if (!items.length) continue;
      writeSegment(segmentOf({ channel: g.channel, points: items.map((i) => i.statement), sourceLabel: g.source_label, doing: g.doing, fromMs: g.f, toMs: g.t, groupId: g.group_id }), now, { replace: true });
      count++;
    }
    return count;
  });
  let total = 0;
  for (let i = 0; i < groups.length; i += 30) {
    total += runBatch(groups.slice(i, i + 30));
    if (i + 30 < groups.length) await yieldEventLoop();
  }
  return total;
}
