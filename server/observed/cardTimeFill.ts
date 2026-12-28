import { GUESSED_NEXT_DAY, groundedDueAt } from "../judge/todoJudge";
import type { SameFinder, TodoForSame } from "../todoSame";
import type { TodoRow } from "../todos";
import { appDayKey, appMdHm } from "../timezone";
import { type SourceTime, CLOCK_GAP_MS, sourceTime } from "./cardTimes";

export interface FillSource { key: string; title: string; quote: string; where: string; atMs: number }

export function fillNeed(t: Pick<TodoRow, "dueAt" | "originNote" | "origin">, isDefaultHour: (iso: string) => boolean): { kind: "none" | "guessed" | "dayOnly"; day?: string } | null {
  if (t.origin === "residue") return null;
  if (!t.dueAt) return { kind: "none" };
  if ((t.originNote ?? "").includes(GUESSED_NEXT_DAY)) return { kind: "guessed" };
  if (isDefaultHour(t.dueAt)) return { kind: "dayOnly", day: appDayKey(Date.parse(t.dueAt)) };
  return null;
}

export function timeCandidates(need: { kind: string; day?: string }, sources: readonly FillSource[], ownKeys: ReadonlySet<string>, now: number): { src: FillSource; t: SourceTime }[] {
  const out: { src: FillSource; t: SourceTime }[] = [];
  for (const src of sources) {
    if (ownKeys.has(src.key)) continue;
    const t = sourceTime(src);
    if (!t) continue;
    const sameDay = need.kind === "dayOnly" && need.day === appDayKey(t.at);
    if (!(t.how === "clock" || ((t.how === "guess" || t.how === "clockToday") && sameDay))) continue;
    if (!groundedDueAt(new Date(t.at).toISOString(), now)) continue;
    out.push({ src, t });
  }
  return out.sort((a, b) => Number(b.t.how === "clock") - Number(a.t.how === "clock") || b.src.atMs - a.src.atMs).slice(0, 3);
}

export async function pickCardTime(todo: TodoForSame, cands: readonly { src: FillSource; t: SourceTime }[], find: SameFinder): Promise<{ dueAt: string; src: FillSource } | { conflict: true; times: string[] } | null> {
  const ok: { src: FillSource; t: SourceTime }[] = [];
  for (const c of cands) {
    const k = await find(todo, [{ what: c.src.title, quote: c.src.quote, from: c.src.where, said: appMdHm(c.src.atMs) }]);
    if (k === 0) ok.push(c);
  }
  if (!ok.length) return null;
  const ats = ok.map((c) => c.t.at);
  if (Math.max(...ats) - Math.min(...ats) >= CLOCK_GAP_MS) return { conflict: true, times: ok.map((c) => c.t.text) };
  const best = ok.reduce((a, b) => (b.src.atMs > a.src.atMs ? b : a));
  return { dueAt: new Date(best.t.at).toISOString(), src: best.src };
}

export interface FillDeps {
  todos: readonly TodoRow[];
  cards: readonly { title: string; sources: readonly FillSource[] }[];
  askKeysOf: (todoId: number) => string[];
  find: SameFinder;
  asSame: (t: TodoRow) => TodoForSame;
  isDefaultHour: (iso: string) => boolean;
  apply: (id: number, dueAt: string, note: string) => boolean;
  now: number;
}

export async function fillTodoTimesFromCards(d: FillDeps): Promise<number> {
  if (process.env.PARTITA_CARD_TIME_FILL === "0") return 0;
  let filled = 0;
  for (const todo of d.todos) {
    if (todo.state !== "open") continue;
    const need = fillNeed(todo, d.isDefaultHour);
    if (!need) continue;
    const own = new Set([`todo:${todo.id}`, ...d.askKeysOf(todo.id)]);
    const card = d.cards.find((c) => c.sources.some((s) => own.has(s.key)));
    if (!card) continue;
    const cands = timeCandidates(need, card.sources, own, d.now);
    if (!cands.length) continue;
    const base = d.asSame(todo);
    const forJudge = need.kind === "dayOnly" ? { ...base, dayOnly: true } : need.kind === "guessed" ? (({ dueAt: _drop, ...rest }) => rest)(base) : base;
    const r = await pickCardTime(forJudge, cands, d.find);
    if (!r) continue;
    if ("conflict" in r) {
      console.log(`[待办] #${todo.id}「${todo.what.slice(0, 20)}」事件卡「${card.title.slice(0, 20)}」里几条说的时间对不上（${r.times.join(" / ")}），不借`);
      continue;
    }
    const note = `时间借的事件卡「${card.title.slice(0, 30)}」里这条：${r.src.where}「${r.src.title.slice(0, 40)}」（${appMdHm(r.src.atMs)} 说的）`;
    if (d.apply(todo.id, r.dueAt, note)) {
      filled++;
      console.log(`[待办] #${todo.id}「${todo.what.slice(0, 20)}」时间补成 ${appMdHm(Date.parse(r.dueAt))}（原来${need.kind === "none" ? "没时间" : need.kind === "guessed" ? "是按第二天猜的" : "只说了日子"}）：${note}`);
    }
  }
  return filled;
}
