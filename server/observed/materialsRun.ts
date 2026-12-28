import { yieldEventLoop } from "../eventLoopWatchdog";
import { embedReady, embedText } from "../embed";
import type { JudgeChat } from "../judge/JudgeChat";
import { privacyOn } from "../privacy";
import { timetable } from "../schedule/store";
import type { TimetableEntry } from "../schedule/logic";
import { dotUnit } from "../vecMath";
import { type Anchor, type MaterialCard, cardOf, courseNamesOf, coursesConflict, findMaterials, judgeMaterial, pickCandidates, rareTextHits, relatedCrossChannelCard } from "./materials";
import { type Segment, backfillSegmentsAsync, listSegments } from "./segments";
import { chatEvidence, observedDb } from "./store";

const AROUND_MS = 20 * 60_000;
const LOOKBACK_MS = 14 * 86400_000;
export const MAX_PER_RUN = 3;

export interface FoundMaterial { segId: string; atMs: number; where: string; use: string; quote: string }
export interface TodoMaterials { at: number; direct: FoundMaterial[]; background: number; failed: number }

export function buildCards(segs: readonly Segment[], entries: readonly TimetableEntry[]): MaterialCard[] {
  const db = observedDb();
  if (!db || !segs.length) return [];
  const minAt = Math.min(...segs.map((s) => s.at)) - 6 * 3_600_000;
  const maxAt = Math.max(...segs.map((s) => s.endAt)) + 6 * 3_600_000;
  const byGroup = new Map<string, string[]>();
  try {
    const rows = db.prepare(
      "SELECT json_extract(context_json,'$.groupId') AS gid, content FROM evidence WHERE captured_at >= ? AND captured_at <= ? ORDER BY captured_at",
    ).all(minAt, maxAt) as { gid: string | null; content: string }[];
    for (const r of rows) {
      if (!r.gid) continue;
      const arr = byGroup.get(r.gid);
      if (arr) arr.push(r.content);
      else byGroup.set(r.gid, [r.content]);
    }
  } catch {  }
  return segs.map((s) => {
    const full = s.ref ? (byGroup.get(s.ref) ?? []) : [];
    const around = s.channel === "chat" ? chatEvidence(s.label, s.at - AROUND_MS, s.endAt + AROUND_MS, 12).map((x) => x.text) : [];
    return cardOf(s, full, around, entries);
  });
}

const EVIDENCE_SLICE_MS = 24 * 3_600_000;
const MAX_SEGMENTS_PER_ATTACH = 800;

async function buildCardsAsync(segs: readonly Segment[], entries: readonly TimetableEntry[]): Promise<MaterialCard[]> {
  const db = observedDb();
  if (!db || !segs.length) return [];
  const wantedRefs = new Set(segs.map((s) => s.ref).filter(Boolean));
  const minAt = Math.min(...segs.map((s) => s.at)) - 6 * 3_600_000;
  const maxAt = Math.max(...segs.map((s) => s.endAt)) + 6 * 3_600_000;
  const byGroup = new Map<string, string[]>();
  let sliceStart = Date.now();
  try {
    const stmt = db.prepare(
      "SELECT json_extract(context_json,'$.groupId') AS gid, substr(content, 1, 1200) AS content FROM evidence WHERE captured_at >= ? AND captured_at < ? ORDER BY captured_at",
    );
    for (let t = minAt; t <= maxAt; t += EVIDENCE_SLICE_MS) {
      const hi = Math.min(maxAt + 1, t + EVIDENCE_SLICE_MS);
      const rows = stmt.all(t, hi) as { gid: string | null; content: string }[];
      for (const r of rows) {
        if (!r.gid || (wantedRefs.size && !wantedRefs.has(r.gid))) continue;
        const arr = byGroup.get(r.gid);
        if (arr) {
          if (arr.length < 30) arr.push(r.content);
        } else {
          byGroup.set(r.gid, [r.content]);
        }
      }
      if (Date.now() - sliceStart >= 12) {
        await yieldEventLoop();
        sliceStart = Date.now();
      }
    }
  } catch {  }
  const out: MaterialCard[] = [];
  sliceStart = Date.now();
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const full = s.ref ? (byGroup.get(s.ref) ?? []) : [];
    const around = s.channel === "chat" ? chatEvidence(s.label, s.at - AROUND_MS, s.endAt + AROUND_MS, 12).map((x) => x.text) : [];
    out.push(cardOf(s, full, around, entries));
    if (Date.now() - sliceStart >= 12) {
      await yieldEventLoop();
      sliceStart = Date.now();
    }
  }
  return out;
}

const MAX_EMBED_CARDS = 240;

export interface AttachTarget {
  id: string;
  userTodo: string;
  appTask: string | null;
  quote: string | null;
  kind?: string | null;
  where: string;
  endAt: number;
  segIds: string[];
  detail?: string;
  materials?: TodoMaterials;
}

export function wantsMaterials(t: AttachTarget): boolean {
  return !!t.appTask && t.kind !== "quick" && !t.materials;
}

const CH_WHERE: Record<string, string> = { chat: "微信", phone: "手机截图", recording: "手机录音", ambient: "环境旁听", screen: "电脑屏幕", media: "视频", meeting: "会议", notify: "手机通知", email: "邮件" };
const whereOf = (c: MaterialCard) => `${CH_WHERE[c.channel] ?? c.channel}${c.label ? `·${c.label}` : ""}`;

export async function followMaterials(a: Anchor, sinceMs: number, judge: JudgeChat, now: number, skip: ReadonlySet<string>, deps: AttachDeps = {}, chats: readonly string[] = []): Promise<FoundMaterial[] | null> {
  if (process.env.PARTITA_EVENT_MATERIALS === "0" || privacyOn() || !(deps.ready ?? embedReady())) return null;
  await backfillSegmentsAsync(sinceMs, now);
  const segs = listSegments(sinceMs + 1, now).filter((s) => !skip.has(s.id));
  if (!segs.length) return [];
  const embed = deps.embed ?? embedText;
  const entries = deps.entries ?? timetable();
  const anchorCourses = courseNamesOf(`${a.title} ${a.detail}`, entries);
  const allCards = await buildCardsAsync(segs, entries);
  const cards = anchorCourses.length ? allCards.filter((c) => !coursesConflict(anchorCourses, courseNamesOf(`${c.label} ${c.text}`, entries))) : allCards;
  if (!cards.length) return [];
  const hasFile = (c: MaterialCard) => Number(c.text.split("\n前后在说")[0].includes("发来文件"));
  const own = cards.filter((c) => chats.includes(c.label)).sort((x, y) => hasFile(y) - hasFile(x) || y.at - x.at).slice(0, 5);
  const cross = cards
    .filter((c) => !own.includes(c) && relatedCrossChannelCard(c, chats, a.people ?? []))
    .sort((x, y) => hasFile(y) - hasFile(x) || y.at - x.at)
    .slice(0, 4);
  const pickedSoFar = new Set([...own, ...cross]);
  const literal = rareTextHits(`${a.title}\n${a.detail}\n${anchorCourses.join(" ")}`, cards.filter((c) => !pickedSoFar.has(c)));
  for (const c of literal) pickedSoFar.add(c);
  const rest = cards.filter((c) => !pickedSoFar.has(c)).sort((x, y) => y.at - x.at).slice(0, MAX_EMBED_CARDS);
  const q = await embed(`${a.title} ${a.detail}`.slice(0, 500));
  const vec = new Map<string, Float32Array>();
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i];
    const v = await embed(c.text.slice(0, 500));
    if (v) vec.set(c.segId, v);
    if ((i + 1) % 8 === 0) await yieldEventLoop();
  }
  const near = pickCandidates(a, rest, (c) => { const v = vec.get(c.segId); return q && v ? dotUnit(q, v) : null; }, 4);
  const cand = [...own, ...cross, ...literal, ...near];
  const r = await judgeMaterial(a, cand, judge);
  const byId = new Map(cand.map((c) => [c.segId, c]));
  return r.attached.filter((x) => x.role === "direct").map((x) => { const c = byId.get(x.segId)!; return { segId: x.segId, atMs: c.at, where: whereOf(c), use: x.use, quote: x.quote }; });
}

export interface AttachDeps { embed?: (t: string) => Promise<Float32Array | null>; entries?: readonly TimetableEntry[]; ready?: boolean;  max?: number }

export async function attachMaterials(todos: readonly AttachTarget[], judge: JudgeChat, now = Date.now(), deps: AttachDeps = {}): Promise<number> {
  if (process.env.PARTITA_EVENT_MATERIALS === "0" || privacyOn() || !(deps.ready ?? embedReady())) return 0;
  const picked = todos.filter(wantsMaterials).slice(-(deps.max ?? MAX_PER_RUN));
  if (!picked.length) return 0;
  const embed = deps.embed ?? embedText;
  const entries = deps.entries ?? timetable();
  const rawSegs = listSegments(Math.min(now, ...picked.map((t) => t.endAt)) - LOOKBACK_MS, now);
  const allSegs = rawSegs.length > MAX_SEGMENTS_PER_ATTACH ? rawSegs.slice(-MAX_SEGMENTS_PER_ATTACH) : rawSegs;
  await yieldEventLoop();
  const cards = await buildCardsAsync(allSegs, entries);
  const embedPool = cards.length > MAX_EMBED_CARDS
    ? [...cards].sort((a, b) => b.at - a.at).slice(0, MAX_EMBED_CARDS)
    : cards;
  const vec = new Map<string, Float32Array>();
  for (let i = 0; i < embedPool.length; i++) {
    const c = embedPool[i];
    const v = await embed(c.text.slice(0, 500));
    if (v) vec.set(c.segId, v);
    if ((i + 1) % 8 === 0) await yieldEventLoop();
  }
  const byId = new Map(cards.map((c) => [c.segId, c]));
  let done = 0;
  for (const t of picked) {
    const own = new Set(t.segIds);
    const a: Anchor = { id: t.id, title: t.userTodo, detail: t.detail ?? [t.appTask ? `桌宠能帮：${t.appTask}` : "", t.quote ? `原话：${t.quote}` : "", `出处：${t.where}`].filter(Boolean).join("\n"), atMs: t.endAt };
    const r = await findMaterials(a, cards.filter((c) => !own.has(c.segId)), { embed, vecOf: (id) => vec.get(id) ?? null, dot: dotUnit, judge, entries }).catch(() => null);
    if (!r) continue;
    if (r.failed && !r.attached.length) continue;
    const direct = r.attached.filter((x) => x.role === "direct").map((x) => { const c = byId.get(x.segId)!; return { segId: x.segId, atMs: c.at, where: whereOf(c), use: x.use, quote: x.quote }; });
    t.materials = { at: now, direct, background: r.attached.length - direct.length, failed: r.failed };
    done++;
    console.log(`[事件待办·材料] 「${t.userTodo.slice(0, 24)}」挂上 ${direct.length} 份直接有用的（来自 ${new Set(direct.map((d) => d.where)).size} 个地方），另有 ${r.attached.length - direct.length} 段相关；问了 ${r.asked} 段`);
  }
  return done;
}
