import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import type { PhoneCalendarItem } from "../../shared/protocol";
import { dataPath } from "../paths";

export interface CalendarEntry extends PhoneCalendarItem { phoneId: string }
interface Snapshot { at: number; items: PhoneCalendarItem[] }
interface AgendaFile { sources: Record<string, Snapshot>; sent: Record<string, number> }
let fileOverride: string | null = null;
let cached: AgendaFile | null = null;
const changed: (() => void)[] = [];

export function _setCalendarAgendaFile(file: string | null): void { fileOverride = file; cached = null; }
const filePath = () => fileOverride ?? dataPath("phone-calendar.json");

function load(): AgendaFile {
  if (cached) return cached;
  try {
    const data = JSON.parse(fs.readFileSync(filePath(), "utf8")) as AgendaFile;
    cached = { sources: data.sources ?? {}, sent: data.sent ?? {} };
  } catch { cached = { sources: {}, sent: {} }; }
  return cached;
}

function save(next: AgendaFile): void {
  const file = filePath(), tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, file);
    cached = next;
  } finally { fs.rmSync(tmp, { force: true }); }
  for (const fn of changed) { try { fn(); } catch {  } }
}

export function onCalendarAgendaChanged(fn: () => void): void { changed.push(fn); }

export function updateCalendarAgenda(phoneId: string, items: readonly PhoneCalendarItem[], at = Date.now()): void {
  const data = load(), old = data.sources[phoneId];
  if (old && old.at > at) return;
  const sent = Object.fromEntries(Object.entries(data.sent).filter(([, expiry]) => expiry > at));
  const cutoff = items.length >= 50 ? Math.max(...items.map((e) => e.start)) : Infinity;
  const freshIds = new Set(items.map((e) => e.id));
  const later = old?.items.filter((e) => e.start >= cutoff && !freshIds.has(e.id)) ?? [];
  save({ sources: { ...data.sources, [phoneId]: { at, items: [...items.map((e) => ({ ...e })), ...later] } }, sent });
}

export function removeCalendarAgenda(phoneId: string): void {
  const data = load();
  if (!data.sources[phoneId]) return;
  const sources = { ...data.sources };
  delete sources[phoneId];
  save({ ...data, sources });
}

export function pruneCalendarAgenda(phoneIds: ReadonlySet<string>): void {
  const data = load();
  const sources = Object.fromEntries(Object.entries(data.sources).filter(([id]) => phoneIds.has(id)));
  if (Object.keys(sources).length !== Object.keys(data.sources).length) save({ ...data, sources });
}

export function calendarEntries(now = Date.now()): CalendarEntry[] {
  const entries: CalendarEntry[] = [];
  for (const [phoneId, s] of Object.entries(load().sources)) {
    for (const e of s.items) {
      if (e.end <= now - 86_400_000 || e.start > now + 7 * 86_400_000) continue;
      entries.push({ ...e, phoneId });
    }
  }
  return entries.sort((a, b) => a.start - b.start);
}

export function calendarLatestSyncAt(): number {
  let latest = 0;
  for (const s of Object.values(load().sources)) {
    if (Number.isFinite(s.at) && s.at > latest) latest = s.at;
  }
  return latest;
}

export function calendarReminderId(e: CalendarEntry): string {
  const key = createHash("sha256").update(`${e.phoneId}\0${e.id}\0${e.start}`).digest("hex").slice(0, 24);
  return `calendar:${key}`;
}

export function calendarReminded(id: string, now = Date.now()): boolean { return (load().sent[id] ?? 0) > now; }

export function markCalendarReminded(id: string, now = Date.now()): void {
  if (!/^calendar:[a-f0-9]{24}$/.test(id)) return;
  const expiry = now + 8 * 86_400_000;
  save({ ...load(), sent: { ...load().sent, [id]: expiry } });
}
