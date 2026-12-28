import type { JudgeChat } from "../judge/JudgeChat";
import { findQuote } from "../sessions/logic";
import type { Segment } from "./segments";
import { appHm, appParts } from "../timezone";

export interface Episode {
  id: string;
  segs: Segment[];
  at: number;
  endAt: number;
  channel: Segment["channel"];
  label: string;
  gist: string;
  people: Set<string>;
}

export interface Thread {
  id: string;
  title: string;
  segIds: string[];
  episodeIds: string[];
  firstAt: number;
  lastAt: number;
  last: Episode;
}

export type ThreadPick =
  | { kind: "chat" }
  | { kind: "join"; threadId: string; quote: string | null; topic: string }
  | { kind: "new"; threadId: string; title: string; quote: string | null };

export const CHAT_GAP_MS = 60 * 60_000;
export const REC_GAP_MS = 15 * 60_000;
export const EPISODE_GIST_MAX = 600;
export const THREAD_IDLE_MS = 7 * 86_400_000;
export const MAX_CANDIDATES = 5;
const H = 3600_000;

const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);

export function episodesOf(segs: readonly Segment[], chatGap = CHAT_GAP_MS, recGap = REC_GAP_MS): Episode[] {
  const out: Episode[] = [];
  const open = new Map<string, Episode>();
  for (const s of [...segs].sort((a, b) => a.at - b.at)) {
    const key = s.channel === "chat" ? `chat:${s.label}` : s.channel === "recording" ? `rec:${s.label}` : "";
    const gap = s.channel === "chat" ? chatGap : recGap;
    const o = key ? open.get(key) : undefined;
    const people = s.people.map((p) => p.who).filter((w) => w !== "我");
    if (o && s.at - o.endAt <= gap) {
      o.segs.push(s); o.endAt = Math.max(o.endAt, s.endAt);
      o.gist = clip(`${o.gist} / ${s.gist}`, EPISODE_GIST_MAX);
      for (const p of people) o.people.add(p);
      continue;
    }
    const e: Episode = { id: s.id, segs: [s], at: s.at, endAt: s.endAt, channel: s.channel, label: s.label, gist: clip(s.gist, EPISODE_GIST_MAX), people: new Set(people) };
    out.push(e);
    if (key) open.set(key, e);
  }
  return out;
}

export function pickCandidates(ep: Episode, threads: readonly Thread[], epById: ReadonlyMap<string, Episode>, sim: (a: string, b: string) => number | null, max = MAX_CANDIDATES): Thread[] {
  const scored = threads.filter((t) => ep.at - t.lastAt < THREAD_IDLE_MS).map((t) => {
    let best = 0;
    for (const id of t.episodeIds) {
      const o = epById.get(id);
      if (!o) continue;
      let v = sim(ep.id, id) ?? 0;
      if (o.label && o.label === ep.label) v += ep.channel === "chat" ? 0.2 : Math.abs(ep.at - o.endAt) < 6 * H ? 0.3 : 0;
      if ([...o.people].some((w) => ep.people.has(w))) v += 0.15;
      best = Math.max(best, v);
    }
    return { t, v: best };
  });
  return scored.sort((a, b) => b.v - a.v || b.t.lastAt - a.t.lastAt).slice(0, max).map((x) => x.t);
}

const GRAIN = `「一件事」是一段持续的活动或事情，比一条待办粗：
- 一节课 / 一次会 / 一次实训：从头到尾算一件，课上讲的内容、老师布置的、同学说的都算这件
- 一次约饭 / 约玩：从约、改时间到吃完玩完算一件；跟同一批人反复约同一种活动也算同一件
- 一个项目、一份材料、一次报名、一件要办的手续：来回所有消息算一件`;

export const TOPIC_SYSTEM = `你在帮主人把他这几天的经历理成一件一件的事。
${GRAIN}

给你一段素材（微信聊天要点 / 随身听或会议录音的要点 / 屏幕或截图里看到的），判断它是不是在【办一件事】：
- 是：上课、开会、实训（整节都算）；约饭约玩（约时间、地点、人）；交材料、报名、组队、办手续、借还东西、请人帮忙做东西
- 不是，算闲聊：聊天讨论（聊以后的打算、聊游戏、聊八卦、聊工作状态、聊别人的事）、吐槽、玩笑、打招呼、分享或者看看直播 / 战绩 / 天气 / 促销
是 → {"topic": "这件事的名字：用素材里出现的人名和事情，12 个字以内", "quote": "素材里的一句原文，照抄"}
闲聊 → {"topic": null}
只输出 JSON。`;

export const SAME_SYSTEM = `主人这几天在进行好几件事。现在又出现一段，判断它是不是其中某一件。
${GRAIN}
同一节课的后半段、同一次约饭的后续、同一批人又约同一种活动、同一个项目的新进展，都算同一件。
同一个群里也可能在说不同的事，要看内容。拿不准就选 0。
回答 {"same": 编号}，不是其中任何一件就 {"same": 0}。只输出 JSON。`;

const md = (ms: number) => { const p = appParts(ms); return `${p.month}-${p.day} ${appHm(ms)}`; };
const CH: Record<string, string> = { chat: "微信", recording: "随身听", phone: "手机截图", screen: "屏幕", ambient: "环境", world: "外界", media: "视频" };
const where = (e: Episode) => `${CH[e.channel] ?? e.channel}${e.label ? `·${e.label}` : ""}`;
const when = (e: Episode) => (e.endAt - e.at > 90_000 ? `${md(e.at)}–${md(e.endAt).slice(-5)}` : md(e.at));

export function topicPrompt(ep: Episode): string { return `素材（${when(ep)}，${where(ep)}）：\n${ep.gist}`; }

export function samePrompt(ep: Episode, topic: string, cands: readonly Thread[]): string {
  const list = cands.map((t, i) => `${i + 1}. ${t.title}（最近 ${when(t.last)} ${where(t.last)}：${clip(t.last.gist, 80)}）`).join("\n");
  return `新出现的这段：${topic}\n原文（${when(ep)}，${where(ep)}）：${clip(ep.gist, 240)}\n\n0. 都不是，这是一件新的事\n${list}`;
}

const json = (raw: string): Record<string, unknown> | null => { try { return JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch { return null; } };

export function parseTopic(raw: string, ep: Episode): { topic: string; quote: string | null } | "chat" | null {
  const j = json(raw);
  if (!j) return null;
  if (j.topic === null || j.topic === "" || j.topic === "null") return "chat";
  if (typeof j.topic !== "string") return null;
  const quote = typeof j.quote === "string" && j.quote.trim() ? findQuote(j.quote, ep.gist.split(/\s\/\s/).join("\n")) : null;
  return { topic: j.topic.trim().slice(0, 16), quote };
}

export function parseSame(raw: string, cands: readonly Thread[]): Thread | "new" | null {
  const j = json(raw);
  const n = Number(j?.same);
  if (!j || !Number.isInteger(n) || n < 0 || n > cands.length) return null;
  return n === 0 ? "new" : cands[n - 1];
}

export interface ThreadRun { threads: Thread[]; episodes: Episode[]; picks: Map<string, ThreadPick>; failed: number }

export async function threadSegments(segs: readonly Segment[], judge: JudgeChat, embed: (text: string) => Promise<Float32Array | null>, onStep?: (i: number, n: number) => void): Promise<ThreadRun> {
  const episodes = episodesOf(segs);
  const epById = new Map(episodes.map((e) => [e.id, e]));
  const vec = new Map<string, Float32Array>();
  for (const e of episodes) { const v = await embed(e.gist); if (v) vec.set(e.id, v); }
  const sim = (a: string, b: string) => { const x = vec.get(a), y = vec.get(b); if (!x || !y) return null; let d = 0; for (let i = 0; i < x.length; i++) d += x[i] * y[i]; return d; };
  const threads: Thread[] = [];
  const picks = new Map<string, ThreadPick>();
  let failed = 0;
  for (let i = 0; i < episodes.length; i++) {
    const ep = episodes[i];
    let pick: ThreadPick | null = null;
    try {
      const t = parseTopic(await judge({ system: TOPIC_SYSTEM, user: topicPrompt(ep), maxTokens: 120, json: true }), ep);
      if (t === "chat") pick = { kind: "chat" };
      else if (t) {
        const cands = pickCandidates(ep, threads, epById, sim);
        const s = cands.length ? parseSame(await judge({ system: SAME_SYSTEM, user: samePrompt(ep, t.topic, cands), maxTokens: 40, json: true }), cands) : "new";
        if (s === "new") pick = { kind: "new", threadId: `t${threads.length + 1}`, title: t.topic, quote: t.quote };
        else if (s) pick = { kind: "join", threadId: s.id, quote: t.quote, topic: t.topic };
      }
    } catch {  }
    if (!pick) { failed++; pick = { kind: "chat" }; }
    const ids = ep.segs.map((s) => s.id);
    if (pick.kind === "join") {
      const t = threads.find((x) => x.id === (pick as { threadId: string }).threadId)!;
      t.segIds.push(...ids); t.episodeIds.push(ep.id); t.lastAt = Math.max(t.lastAt, ep.endAt); t.last = ep;
    } else if (pick.kind === "new") {
      threads.push({ id: pick.threadId, title: pick.title, segIds: ids, episodeIds: [ep.id], firstAt: ep.at, lastAt: ep.endAt, last: ep });
    }
    picks.set(ep.id, pick);
    onStep?.(i, episodes.length);
  }
  return { threads, episodes, picks, failed };
}

export function scoreThreads(gold: ReadonlyMap<string, string | null>, threads: readonly Thread[]): {
  isEvent: { tp: number; fp: number; fn: number }; pairs: { tp: number; fp: number; fn: number };
} {
  const of = new Map<string, string>();
  for (const t of threads) for (const id of t.segIds) of.set(id, t.id);
  const ids = [...gold.keys()];
  const threadOf = (id: string): string | null => of.get(id) ?? null;
  const isEvent = { tp: 0, fp: 0, fn: 0 };
  for (const id of ids) {
    const g = !!gold.get(id), p = of.has(id);
    if (g && p) isEvent.tp++; else if (p) isEvent.fp++; else if (g) isEvent.fn++;
  }
  const pairs = { tp: 0, fp: 0, fn: 0 };
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    const ga = gold.get(ids[i]), gb = gold.get(ids[j]);
    const g = !!ga && ga === gb;
    const ta = threadOf(ids[i]), tb = threadOf(ids[j]);
    const p = !!ta && ta === tb;
    if (g && p) pairs.tp++; else if (p) pairs.fp++; else if (g) pairs.fn++;
  }
  return { isEvent, pairs };
}

export const GROUP_SYSTEM = `下面是主人一段时间里按时间排好的经历段落（编号、时间、出处、要点）。把它们分成一件一件的事。
${GRAIN}
同一件事可以跨好几天、跨不同的群和录音；同一个群里也可能同时在说不同的事。
闲聊 = 跟任何一件事都不沾边的寒暄、玩笑、吐槽、随便聊聊、看看东西 —— 不用放进任何一件。
输出 {"events": [{"title": "这件事的名字，用素材里的人名和事情，12 个字以内", "eps": [编号, …]}]}。每个编号最多出现一次。只输出 JSON。`;

export const GROUP_CLIP = 150;

export function groupPrompt(eps: readonly Episode[]): string {
  return eps.map((e, i) => `${i + 1}. ${when(e)} ${where(e)}：${clip(e.gist, GROUP_CLIP)}`).join("\n");
}

export function parseGroups(raw: string, eps: readonly Episode[]): Thread[] | null {
  const j = json(raw);
  if (!j || !Array.isArray(j.events)) return null;
  const used = new Set<number>();
  const out: Thread[] = [];
  for (const g of j.events as { title?: unknown; eps?: unknown }[]) {
    const title = typeof g?.title === "string" ? g.title.trim().slice(0, 16) : "";
    const idx = (Array.isArray(g?.eps) ? g.eps : []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= eps.length && !used.has(n));
    idx.forEach((n) => used.add(n));
    if (!title || !idx.length) continue;
    const mine = idx.sort((a, b) => a - b).map((n) => eps[n - 1]);
    out.push({
      id: `g${out.length + 1}`, title, segIds: mine.flatMap((e) => e.segs.map((s) => s.id)), episodeIds: mine.map((e) => e.id),
      firstAt: mine[0].at, lastAt: Math.max(...mine.map((e) => e.endAt)), last: mine[mine.length - 1],
    });
  }
  return out;
}

export const DAY_SYSTEM = `你在帮主人把经历理成一件一件的事。给你两样：他已经在进行的事（编号 E1、E2…、名字、最近一段），和今天新的经历段落（编号 1、2…、时间、出处、要点）。
${GRAIN}
今天的每个段落都要归位，三选一：
- 属于已经在进行的某件事 → 归进那件（同一件事常常跨好几天、跨不同的群和录音）
- 是一件新的事 → 开新的
- 闲聊 → 放进 chat。闲聊 = 段落里没有在约、在办、在上课：寒暄、玩笑、吐槽、随便聊聊、聊游戏聊八卦聊以后、看看东西。
  在一个约饭群、一个同学群里聊天，不等于在办那件事 —— 要看这一段本身有没有在约、在办
同一个群里也可能同时在说不同的事。
归进已有的那件之前，确认这一段说的就是那件事本身；只是同一批人、同一个群、同一天，不算。不同的活动分开：约玩、约吃饭、做项目、上某门课、交某份材料，各是各的。
输出 {"chat": [段落编号, …], "events": [{"id": "已有的写 E 编号，新的写 new", "title": "新的才要：这件事的名字，用素材里的人名和事情，12 个字以内", "eps": [段落编号, …]}]}。
每个编号恰好出现一次（在 chat 里或某一件里）。只输出 JSON。`;

const dayKey = (ms: number) => { const p = appParts(ms); return `${p.year}-${p.month}-${p.day}`; };

export function dayPrompt(eps: readonly Episode[], open: readonly Thread[]): string {
  const known = open.length ? open.map((t, i) => `E${i + 1}. ${t.title}（最近 ${when(t.last)} ${where(t.last)}：${clip(t.last.gist, 80)}）`).join("\n") : "（还没有）";
  return `已经在进行的事：\n${known}\n\n今天的段落：\n${groupPrompt(eps)}`;
}

export function applyDay(raw: string, eps: readonly Episode[], open: readonly Thread[], threads: Thread[]): boolean {
  const j = json(raw);
  if (!j || !Array.isArray(j.events)) return false;
  const used = new Set<number>();
  for (const g of j.events as { id?: unknown; title?: unknown; eps?: unknown }[]) {
    const idx = (Array.isArray(g?.eps) ? g.eps : []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= eps.length && !used.has(n)).sort((a, b) => a - b);
    if (!idx.length) continue;
    const mine = idx.map((n) => eps[n - 1]);
    const k = /^E(\d+)$/i.exec(String(g?.id ?? "").trim());
    const t = k ? open[Number(k[1]) - 1] : undefined;
    if (k && !t) continue;
    idx.forEach((n) => used.add(n));
    if (t) {
      t.segIds.push(...mine.flatMap((e) => e.segs.map((s) => s.id))); t.episodeIds.push(...mine.map((e) => e.id));
      t.lastAt = Math.max(t.lastAt, ...mine.map((e) => e.endAt)); t.last = mine[mine.length - 1];
    } else {
      const title = typeof g?.title === "string" ? g.title.trim().slice(0, 16) : "";
      if (!title) { idx.forEach((n) => used.delete(n)); continue; }
      threads.push({ id: `d${threads.length + 1}`, title, segIds: mine.flatMap((e) => e.segs.map((s) => s.id)), episodeIds: mine.map((e) => e.id), firstAt: mine[0].at, lastAt: Math.max(...mine.map((e) => e.endAt)), last: mine[mine.length - 1] });
    }
  }
  return true;
}

export async function groupByDay(segs: readonly Segment[], judge: JudgeChat): Promise<{ threads: Thread[]; episodes: Episode[]; failedDays: number }> {
  const episodes = episodesOf(segs);
  const threads: Thread[] = [];
  let failedDays = 0;
  const days = new Map<string, Episode[]>();
  for (const e of episodes) { const k = dayKey(e.at); days.set(k, [...(days.get(k) ?? []), e]); }
  for (const eps of days.values()) {
    const open = threads.filter((t) => eps[0].at - t.lastAt < THREAD_IDLE_MS).sort((a, b) => b.lastAt - a.lastAt).slice(0, 30);
    let ok = false;
    try { ok = applyDay(await judge({ system: DAY_SYSTEM, user: dayPrompt(eps, open), maxTokens: 3000, json: true }), eps, open, threads); } catch {  }
    if (!ok) failedDays++;
  }
  return { threads, episodes, failedDays };
}

export const SPLIT_SYSTEM = `下面这些经历段落被归成了同一件事「{title}」。检查：它们是不是真的都在说这一件事？
${GRAIN}
不是同一件的分开（大多数时候就是一件，那就原样一组）；只是同一批人、同一个群，不算同一件。
闲聊（段落里没有在约、在办、在上课：寒暄、玩笑、吐槽、随便聊聊）放进 chat。
输出 {"chat": [段落编号, …], "events": [{"title": "名字，12 个字以内", "eps": [段落编号, …]}]}。每个编号恰好出现一次。只输出 JSON。`;

export function applySplit(raw: string, t: Thread, eps: readonly Episode[]): Thread[] {
  const j = json(raw);
  if (!j || !Array.isArray(j.events)) return [t];
  const used = new Set<number>();
  const out: Thread[] = [];
  for (const g of j.events as { title?: unknown; eps?: unknown }[]) {
    const idx = (Array.isArray(g?.eps) ? g.eps : []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= eps.length && !used.has(n)).sort((a, b) => a - b);
    if (!idx.length) continue;
    idx.forEach((n) => used.add(n));
    const mine = idx.map((n) => eps[n - 1]);
    const title = typeof g?.title === "string" && g.title.trim() ? g.title.trim().slice(0, 16) : t.title;
    out.push({ id: `${t.id}.${out.length + 1}`, title, segIds: mine.flatMap((e) => e.segs.map((s) => s.id)), episodeIds: mine.map((e) => e.id), firstAt: mine[0].at, lastAt: Math.max(...mine.map((e) => e.endAt)), last: mine[mine.length - 1] });
  }
  return out;
}

export async function splitThreads(threads: readonly Thread[], episodes: readonly Episode[], judge: JudgeChat, minEpisodes = 3): Promise<Thread[]> {
  const byId = new Map(episodes.map((e) => [e.id, e]));
  const out: Thread[] = [];
  for (const t of threads) {
    const eps = t.episodeIds.map((id) => byId.get(id)).filter((e): e is Episode => !!e);
    if (eps.length < minEpisodes) { out.push(t); continue; }
    try { out.push(...applySplit(await judge({ system: SPLIT_SYSTEM.replace("{title}", t.title), user: groupPrompt(eps), maxTokens: 2000, json: true }), t, eps)); }
    catch { out.push(t); }
  }
  return out;
}
