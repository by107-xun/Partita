import fs from "node:fs";
import { dataPath } from "../paths";
import type { TodoRow } from "../todos";
import type { PhoneCalendarItem } from "../../shared/protocol";
import { appAddDays, appCompactDayKey, appHm, appMd, appStartOfDay, appTimeAt, appWallToMs } from "../timezone";

export type BriefKind = "morning" | "noon" | "evening";
export const BRIEF_AT: Record<BriefKind, [number, number]> = { morning: [8, 0], noon: [12, 0], evening: [21, 0] };
export function briefTimes(env = process.env.PARTITA_BRIEF_AT): Record<BriefKind, [number, number]> {
  const out = { ...BRIEF_AT };
  const parts = String(env ?? "").split(/[,，]/);
  (["morning", "noon", "evening"] as BriefKind[]).forEach((k, i) => {
    const m = /^\s*(\d{1,2})[:：](\d{2})\s*$/.exec(parts[i] ?? "");
    if (m && +m[1] < 24 && +m[2] < 60) out[k] = [+m[1], +m[2]];
  });
  return out;
}
const TITLE: Record<BriefKind, string> = { morning: "早上小结", noon: "中午小结", evening: "晚上小结" };
export const BRIEF_LATE_MS = 2 * 3_600_000;
const NAMES_PER_LINE = 3;

export interface BriefSlot { kind: BriefKind; at: number; id: string }
export interface Brief { title: string; lines: string[] }

const dayKey = (ms: number) => appCompactDayKey(ms);
const hm = (ms: number) => appHm(ms);
const md = (ms: number) => appMd(ms);

export function briefSlots(now: number, times = briefTimes()): BriefSlot[] {
  const out: BriefSlot[] = [];
  for (const kind of Object.keys(times) as BriefKind[]) {
    const [h, m] = times[kind];
    for (const dayOff of [-1, 0, 1]) {
      const at = appTimeAt(now, h + dayOff * 24, m);
      if (at + BRIEF_LATE_MS > now) { out.push({ kind, at, id: `brief:${dayKey(at)}:${kind}` }); break; }
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

function line(head: string, items: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const x of items) counts.set(x, (counts.get(x) ?? 0) + 1);
  const names = [...counts].map(([x, n]) => (n > 1 ? `${x} ×${n}` : x));
  const shown = names.slice(0, NAMES_PER_LINE).join("、");
  return `${head}${items.length > 1 ? ` ${items.length} 件` : ""}：${shown}${names.length > NAMES_PER_LINE ? `，等 ${names.length - NAMES_PER_LINE} 件` : ""}`;
}
const name = (t: Pick<TodoRow, "what">) => t.what.replace(/\s+/g, "").slice(0, 14);
const due = (t: Pick<TodoRow, "dueAt">) => { const x = Date.parse(t.dueAt); return Number.isFinite(x) ? x : NaN; };

export function composeBrief(kind: BriefKind, slotAt: number, todos: readonly TodoRow[], waiting: ReadonlySet<number> = new Set(), rain: string | null = null, calendar: readonly PhoneCalendarItem[] = [], mail: readonly string[] = [], updates: readonly string[] = [], revisions: readonly string[] = []): Brief | null {
  let b = composeItems(kind, slotAt, todos, waiting, calendar);
  for (const [head, items] of [["交办人改了要求", revisions], ["待办有后续邮件", updates], ["邮件待确认", mail]] as const) {
    if (!items.length) continue;
    const extraLine = line(head, items.map((s) => s.replace(/\s+/g, " ").slice(0, 28)));
    b ??= { title: TITLE[kind], lines: [] };
    if (b.lines.length < 3) b.lines.push(extraLine);
  }
  return composeBriefWithRain(b, kind, rain);
}
function composeBriefWithRain(b: Brief | null, kind: BriefKind, rain: string | null): Brief | null {
  if (!rain) return b;
  if (!b) return { title: TITLE[kind], lines: [`${rain}，出门记得带伞`] };
  return { title: `${b.title} · ${rain}，记得带伞`, lines: b.lines };
}

function composeItems(kind: BriefKind, slotAt: number, todos: readonly TodoRow[], waiting: ReadonlySet<number>, calendar: readonly PhoneCalendarItem[]): Brief | null {
  const rows = todos.filter((t) => t.origin !== "residue");
  const open = rows.filter((t) => t.state === "open");
  const today0 = appStartOfDay(slotAt), today1 = appAddDays(slotAt, 1), tomorrow1 = appAddDays(slotAt, 2);
  const timed = (from: number, to: number) => {
    const entries = open.filter((t) => { const x = due(t); return x >= from && x < to; })
      .map((t) => ({ at: due(t), text: `${hm(due(t))} ${name(t)}` }));
    const keys = new Set(open.map((t) => `${due(t)}:${t.what.replace(/\s+/g, "")}`));
    for (const e of calendar) {
      const d = new Date(e.start);
      const at = e.allDay ? appWallToMs(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()) : e.start;
      if (at < (e.allDay ? appStartOfDay(from) : from) || at >= to) continue;
      const key = `${at}:${e.title.replace(/\s+/g, "")}`;
      if (keys.has(key)) continue;
      keys.add(key);
      entries.push({ at, text: `${e.allDay ? "全天" : hm(at)} ${e.title.slice(0, 14)}（手机日历）` });
    }
    return entries.sort((a, b) => a.at - b.at).map((e) => e.text);
  };
  const overdue = open.filter((t) => t.discharge === "at_time" && due(t) < slotAt && !waiting.has(t.id)).sort((a, b) => due(a) - due(b))
    .map((t) => `${name(t)}（${due(t) >= today0 ? hm(due(t)) : md(due(t))}）`);
  const asks = open.filter((t) => waiting.has(t.id)).map(name);
  const lines: string[] = [];
  if (kind === "morning" || kind === "noon") {
    const ahead = timed(slotAt, today1);
    if (ahead.length) lines.push(line(kind === "morning" ? "今天" : "下午", ahead));
    if (overdue.length) lines.push(line("过了时间还没说法", overdue));
    if (asks.length) lines.push(line("像是办完了，等你说一声", asks));
  } else {
    const doneToday = rows.filter((t) => t.state === "done" && Date.parse(t.closedAt) >= today0 && Date.parse(t.closedAt) < today1).map(name);
    if (doneToday.length) lines.push(line("今天办完", doneToday));
    const tomorrow = timed(today1, tomorrow1);
    if (tomorrow.length) lines.push(line("明天", tomorrow));
    const still = [...asks, ...overdue];
    if (still.length) lines.push(line("还挂着", still));
  }
  return lines.length ? { title: TITLE[kind], lines: lines.slice(0, 3) } : null;
}

let fileOverride: string | null = null;
export function _setBriefSentFile(f: string | null): void { fileOverride = f; sentCache = null; }
const sentFile = () => fileOverride ?? dataPath("brief-sent.json");
let sentCache: string[] | null = null;
function sentIds(): string[] {
  if (sentCache) return sentCache;
  try { const j = JSON.parse(fs.readFileSync(sentFile(), "utf8")); sentCache = Array.isArray(j) ? j.filter((x): x is string => typeof x === "string") : []; }
  catch { sentCache = []; }
  return sentCache;
}
export function briefSent(id: string): boolean { return sentIds().includes(id); }
export function markBriefSent(id: string): void {
  if (briefSent(id)) return;
  sentCache = [...sentIds(), id].slice(-60);
  try { fs.writeFileSync(sentFile(), JSON.stringify(sentCache), "utf8"); } catch (e) { console.warn("[小结] 没记上发过（不影响别的）：", e instanceof Error ? e.message : e); }
}

export function briefDeskShown(id: string): boolean { return sentIds().includes(`desk:${id}`); }
export function markBriefDeskShown(id: string): void {
  const key = `desk:${id}`;
  if (sentIds().includes(key)) return;
  sentCache = [...sentIds(), key].slice(-60);
  try { fs.writeFileSync(sentFile(), JSON.stringify(sentCache), "utf8"); } catch {  }
}
export function _clearBriefDeskShownForTest(): void {
  sentCache = sentIds().filter((x) => !x.startsWith("desk:"));
  try { if (fileOverride) fs.writeFileSync(sentFile(), JSON.stringify(sentCache), "utf8"); } catch {  }
}
