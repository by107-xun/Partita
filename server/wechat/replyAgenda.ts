import { appHm } from "../timezone";

export interface AgendaTodo { what: string; dueAt: string; originNote: string }
export interface AgendaPerson { label: string; aliases?: readonly string[]; groups: readonly string[] }

export const AGENDA_BACK_MS = 3600_000;
export const AGENDA_AHEAD_MS = 18 * 3600_000;

export function agendaRelation(t: AgendaTodo, p: AgendaPerson): [number, string] {
  const note = t.originNote ?? "";
  const first = note.split("\n")[0] ?? "";
  const names = [p.label, ...(p.aliases ?? [])].map((s) => s.trim()).filter((s) => s.length >= 2);
  if (new RegExp(`^微信原话（微信·${esc(p.label)}[，）]`).test(first)) return [4, "就是你们私聊里说的"];
  const present = /当时在场（声纹认的）：([^｜\n]+)/.exec(note)?.[1]?.split("、").map((s) => s.trim()) ?? [];
  if (names.some((n) => present.includes(n))) return [4, "当时 TA 在场，你们当面约的（声纹认出来的）"];
  const g = /^微信原话（微信群「([^」]+)」/.exec(first)?.[1];
  if (g && p.groups.includes(g)) return [3, `来自「${g}」，TA 也在这个群`];
  const hay = `${t.what}\n${note}`;
  const named = names.find((n) => hay.includes(n));
  if (named) return [2, /手机随身听|电脑麦克风|手表麦克风|随身麦克风|随身实时麦|一直听|会上原话/.test(first) ? `你当面说的时候提到了 ${named}（随身听录到的）` : `里面提到了 ${named}`];
  if (g) return [0, `来自「${g}」，TA 不在这个群`];
  return [0, "看不出跟 TA 有关"];
}
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function agendaLines(todos: readonly AgendaTodo[], p: AgendaPerson, now: number, max = 6): string[] {
  const rows = todos
    .map((t) => ({ t, at: Date.parse(t.dueAt) }))
    .filter((x) => Number.isFinite(x.at) && x.at >= now - AGENDA_BACK_MS && x.at <= now + AGENDA_AHEAD_MS)
    .map((x) => ({ ...x, rel: agendaRelation(x.t, p) }))
    .sort((a, b) => b.rel[0] - a.rel[0] || a.at - b.at);
  if (!rows.length) return [];
  if (!rows.some((x) => x.rel[0] > 0)) return [`· 今天还有 ${rows.length} 件安排，都看不出跟${p.label}有关（是别的圈子的事），别往${p.label}身上套`];
  return rows.slice(0, max).map((x) => `· ${appHm(x.at)}${x.at < now ? "（已过点）" : ""} ${x.t.what.replace(/\s+/g, " ").slice(0, 40)}｜跟${p.label}：${x.rel[1]}`);
}
