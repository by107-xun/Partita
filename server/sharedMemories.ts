import type { JudgeChat } from "./judge/JudgeChat";
import { peopleDb } from "./people";
import { privacyOn } from "./privacy";
import { appDayKey, appHm } from "./timezone";
import { WX_TYPE, type WxMessage } from "./wechat/pullClient";

export const SHARED_CATEGORIES = ["game_played", "recommended", "shared_place", "inside_joke", "project"] as const;
export type SharedCategory = (typeof SHARED_CATEGORIES)[number];
export const SHARED_LABEL: Record<SharedCategory, string> = {
  game_played: "一起玩过 / 买过的游戏",
  recommended: "互相安利过的",
  shared_place: "一起去过的地方",
  inside_joke: "长期的共同梗 / 话题",
  project: "一起做过的事",
};
export const SHARED_MAX = 20;
const ANCHORS_MAX = 8;

export interface SharedMemory {
  id?: number;
  category: SharedCategory;
  summary: string;
  anchors: string[];
  evidenceAt: number;
  updatedAt: number;
}

const isCat = (x: unknown): x is SharedCategory => typeof x === "string" && (SHARED_CATEGORIES as readonly string[]).includes(x);
const norm = (s: string) => s.replace(/\s+/g, "").toLowerCase();

export const SHARED_ASK = `挑出你们俩【一起经历过 / 长期共同】的事放进 shared（0~4 条，没有就空数组）：
- category 只能是：${SHARED_CATEGORIES.map((c) => `${c}（${SHARED_LABEL[c]}）`).join("、")}；
- summary：一句话事实（例：「一起在某平台玩过某款双人合作游戏」），只写聊天里确实发生过的，不写原话、不编；
- anchors：2~5 个以后对方再提到时能联想起这件事的关键词（平台名、作品名、地名、项目名、梗本身），每个都必须在聊天里真出现过；
- quote：照抄一句能证明这件事的原话。
「一起」要有依据：只是一方提了一句、对方没接的不算。`;

export function sharedSystem(label: string): string {
  return `你在帮主人整理他和「${label}」很久以来的私聊里，两人一起经历过、互相安利过、长期共同的事（「我」是主人，「他」是对方）。下面是其中一段，带日期。
${SHARED_ASK}
只输出 JSON：{"shared":[{"category":"…","summary":"…","anchors":["…"],"quote":"…"}]}`;
}

export function datedLines(msgs: readonly WxMessage[], maxChars = 160): string[] {
  return msgs.map((m) => {
    const at = m.ts * 1000;
    return `${m.self ? "我" : "他"} [${appDayKey(at)} ${appHm(at)}]：${m.content.replace(/\s+/g, " ").slice(0, maxChars)}`;
  });
}

export function parseShared(raw: string, msgs: readonly WxMessage[], now: number): SharedMemory[] {
  let j: { shared?: unknown };
  try { j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)); } catch { return []; }
  if (!Array.isArray(j.shared)) return [];
  const texts = msgs.filter((m) => m.type === WX_TYPE.TEXT && m.content);
  const hay = norm(texts.map((m) => m.content).join("\n"));
  const out: SharedMemory[] = [];
  for (const it of j.shared.slice(0, 6)) {
    const o = (it && typeof it === "object" ? it : {}) as Record<string, unknown>;
    if (!isCat(o.category)) continue;
    const summary = typeof o.summary === "string" ? o.summary.replace(/\s+/g, " ").trim().slice(0, 60) : "";
    const quote = typeof o.quote === "string" ? o.quote.trim().slice(0, 80) : "";
    if (summary.length < 4 || !quote || !hay.includes(norm(quote))) continue;
    const anchors = [...new Set((Array.isArray(o.anchors) ? o.anchors : [])
      .map((a) => String(a ?? "").replace(/\s+/g, " ").trim().slice(0, 16))
      .filter((a) => a.length >= 2 && hay.includes(norm(a))))].slice(0, 5);
    if (!anchors.length) continue;
    const src = texts.find((m) => norm(m.content).includes(norm(quote)));
    out.push({ category: o.category, summary, anchors, evidenceAt: src ? src.ts * 1000 : now, updatedAt: now });
  }
  return out;
}

function bigramJaccard(a: string, b: string): number {
  const grams = (s: string) => { const t = norm(s); const g = new Set<string>(); for (let i = 0; i + 2 <= t.length; i++) g.add(t.slice(i, i + 2)); return g; };
  const A = grams(a), B = grams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

export function sameShared(a: Pick<SharedMemory, "category" | "summary" | "anchors">, b: Pick<SharedMemory, "category" | "summary" | "anchors">): boolean {
  if (a.category !== b.category) return false;
  if (norm(a.summary) === norm(b.summary) || bigramJaccard(a.summary, b.summary) >= 0.5) return true;
  const bs = new Set(b.anchors.map(norm));
  return a.anchors.filter((x) => bs.has(norm(x))).length >= 2;
}

export function mergeShared(existing: readonly SharedMemory[], fresh: readonly SharedMemory[], max = SHARED_MAX): { items: SharedMemory[]; added: number; merged: number } {
  const items = existing.map((x) => ({ ...x, anchors: [...x.anchors] }));
  let added = 0, merged = 0;
  for (const f of fresh) {
    const hit = items.find((x) => sameShared(x, f));
    if (hit) {
      const seen = new Set(hit.anchors.map(norm));
      for (const a of f.anchors) if (!seen.has(norm(a)) && hit.anchors.length < ANCHORS_MAX) { hit.anchors.push(a); seen.add(norm(a)); }
      hit.evidenceAt = Math.min(hit.evidenceAt, f.evidenceAt);
      hit.updatedAt = Math.max(hit.updatedAt, f.updatedAt);
      merged++;
    } else {
      items.push({ ...f, anchors: [...f.anchors] });
      added++;
    }
  }
  if (items.length > max) items.sort((a, b) => b.updatedAt - a.updatedAt).splice(max);
  items.sort((a, b) => a.evidenceAt - b.evidenceAt);
  return { items, added, merged };
}

const GAME_PLATFORM = /steam|switch|\bns\b|ps[45]|playstation|xbox|epic|taptap|wegame|网易|米哈游|主机|手柄|游戏/i;

export function recallShared(items: readonly SharedMemory[], texts: readonly string[], max = 3): { item: SharedMemory; by: string }[] {
  const said = norm(texts.join(" "));
  if (!said || !items.length) return [];
  const scored: { item: SharedMemory; by: string; score: number }[] = [];
  for (const it of items) {
    const hits = it.anchors.filter((a) => a.length >= 2 && said.includes(norm(a)));
    if (hits.length) { scored.push({ item: it, by: hits.join("、"), score: 10 + hits.reduce((n, a) => n + a.length, 0) }); continue; }
    if ((it.category === "game_played" || it.category === "recommended") && GAME_PLATFORM.test(said)) {
      scored.push({ item: it, by: "同类（游戏平台）", score: 1 + it.updatedAt / 1e13 });
    }
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, max).map(({ item, by }) => ({ item, by }));
}

export function sharedLine(r: { item: SharedMemory; by: string }): string {
  const since = appDayKey(r.item.evidenceAt).slice(0, 7);
  return `· ${SHARED_LABEL[r.item.category]}：${r.item.summary}（最早 ${since}，这次因为提到「${r.by}」想起来的）`;
}

interface Row { id: number; category: string; summary: string; anchors_json: string; evidence_at: number; updated_at: number }

export function listShared(personId: number): SharedMemory[] {
  const db = peopleDb();
  if (!db || !personId) return [];
  try {
    return (db.prepare("select id, category, summary, anchors_json, evidence_at, updated_at from person_shared_memories where person_id = ? order by evidence_at").all(personId) as Row[])
      .flatMap((r) => {
        if (!isCat(r.category)) return [];
        let anchors: string[] = [];
        try { const a = JSON.parse(r.anchors_json); if (Array.isArray(a)) anchors = a.map(String); } catch {  }
        return [{ id: r.id, category: r.category, summary: r.summary, anchors, evidenceAt: r.evidence_at, updatedAt: r.updated_at }];
      });
  } catch { return []; }
}

export function addShared(personId: number, fresh: readonly SharedMemory[]): { added: number; merged: number } {
  const db = peopleDb();
  if (!db || !personId || !fresh.length || privacyOn()) return { added: 0, merged: 0 };
  const r = mergeShared(listShared(personId), fresh);
  db.transaction(() => {
    db.prepare("delete from person_shared_memories where person_id = ?").run(personId);
    const ins = db.prepare("insert into person_shared_memories (person_id, category, summary, anchors_json, evidence_at, updated_at) values (?, ?, ?, ?, ?, ?)");
    for (const it of r.items) ins.run(personId, it.category, it.summary, JSON.stringify(it.anchors), Math.round(it.evidenceAt), Math.round(it.updatedAt));
  })();
  return { added: r.added, merged: r.merged };
}

export function deleteShared(personId: number, id: number): boolean {
  const db = peopleDb();
  if (!db) return false;
  try { return db.prepare("delete from person_shared_memories where person_id = ? and id = ?").run(personId, id).changes > 0; } catch { return false; }
}

export async function digChunk(chat: JudgeChat, label: string, msgs: readonly WxMessage[], now: number): Promise<SharedMemory[]> {
  if (!msgs.length) return [];
  try {
    const raw = await chat({ system: sharedSystem(label), user: datedLines(msgs).join("\n"), maxTokens: 900, temperature: 0.2, json: true });
    return parseShared(raw, msgs, now);
  } catch { return []; }
}

export function chunksOf<T>(xs: readonly T[], size: number, maxChunks: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length && out.length < maxChunks; i += size) out.push(xs.slice(i, i + size));
  return out;
}
