import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";
import { type PeriodTimes, type TermConfig, type TermStartSource, type TimetableEntry, clockOf, mergeEntries, normalizeTermMonday, termStartFromCurrentWeek } from "./logic";

interface TimetableFile { entries: TimetableEntry[]; periods: PeriodTimes; term?: TermConfig | null }

let fileOverride: string | null = null;
export function _setTimetableDir(dir: string | null): void { fileOverride = dir; cache = null; }
const file = () => (fileOverride ? path.join(fileOverride, "timetable.json") : dataPath("timetable.json"));

let cache: TimetableFile | null = null;
function load(): TimetableFile {
  if (cache) return cache;
  try {
    const j = JSON.parse(fs.readFileSync(file(), "utf8")) as Partial<TimetableFile>;
    cache = { entries: Array.isArray(j.entries) ? j.entries : [], periods: j.periods ?? {}, term: j.term ?? null };
  } catch {
    cache = { entries: [], periods: {}, term: null };
  }
  return cache;
}
const listeners: (() => void)[] = [];
export function onTimetableChanged(fn: () => void): void { listeners.push(fn); }
function save(): void {
  if (!cache) return;
  try { fs.writeFileSync(`${file()}.tmp`, JSON.stringify(cache), "utf8"); fs.renameSync(`${file()}.tmp`, file()); }
  catch (e) { console.warn("[课表] 没存成：", e instanceof Error ? e.message : e); }
  for (const fn of listeners) { try { fn(); } catch {  } }
}

export function timetable(): TimetableEntry[] { return [...load().entries]; }
export function periodTimes(): PeriodTimes { return { ...load().periods }; }
export function termConfig(): TermConfig | null { return load().term ? { ...load().term! } : null; }
export function currentTermStart(): string | undefined { return load().term?.termStart || undefined; }

const TERM_SOURCE_PRIORITY: Record<TermStartSource, number> = {
  manual: 5,
  voice: 4,
  screenshot: 3,
  ics: 3,
  school_calendar: 1,
};

export function setTermConfig(
  input: { termStart?: string; currentWeek?: number; termLabel?: string; source: TermStartSource; sourceDetail?: string },
  opts: { force?: boolean; now?: number } = {},
): TermConfig | null {
  const now = opts.now ?? Date.now();
  const rawStart = input.termStart
    ? normalizeTermMonday(input.termStart)
    : (input.currentWeek ? termStartFromCurrentWeek(input.currentWeek, now) : "");
  if (!rawStart) return null;
  const f = load();
  if (f.term && !opts.force && TERM_SOURCE_PRIORITY[input.source] < TERM_SOURCE_PRIORITY[f.term.source]) {
    return { ...f.term };
  }
  f.term = {
    termStart: rawStart,
    ...(input.termLabel?.trim() ? { termLabel: input.termLabel.trim().slice(0, 40) } : {}),
    source: input.source,
    ...(input.sourceDetail?.trim() ? { sourceDetail: input.sourceDetail.trim().slice(0, 80) } : {}),
    updatedAt: now,
  };
  save();
  return { ...f.term };
}

export function updateEntryWeeksByCourse(courseHint: string, weeks: string): number {
  const hint = String(courseHint || "").replace(/\s+/g, "").trim();
  const w = String(weeks || "").trim().slice(0, 48);
  if (hint.length < 2 || !w) return 0;
  const f = load();
  let updated = 0;
  for (const e of f.entries) {
    const c = e.course.replace(/\s+/g, "");
    if (c === hint || c.includes(hint) || hint.includes(c)) {
      e.weeks = w;
      updated++;
    }
  }
  if (updated) save();
  return updated;
}

function fillFromPeriods(f: TimetableFile): void {
  for (const e of f.entries) {
    if (e.start || !e.periods) continue;
    const a = f.periods[e.periods[0]], b = f.periods[e.periods[1]];
    if (a && b) { e.start = a.start; e.end = b.end; }
  }
}

export function addEntries(fresh: readonly TimetableEntry[], periods: PeriodTimes = {}): void {
  const f = load();
  f.periods = { ...f.periods, ...periods };
  f.entries = mergeEntries(f.entries, fresh);
  fillFromPeriods(f);
  save();
}

export function removeEntry(id: string): boolean {
  const f = load();
  const n = f.entries.length;
  f.entries = f.entries.filter((e) => e.id !== id);
  if (f.entries.length === n) return false;
  save();
  return true;
}

export function editEntry(id: string, patch: { course?: string; place?: string; start?: string; end?: string; weeks?: string }): boolean {
  const f = load();
  const e = f.entries.find((x) => x.id === id);
  if (!e) return false;
  if (patch.course?.trim()) e.course = patch.course.trim().slice(0, 20);
  if (patch.place !== undefined) { const p = patch.place.trim().slice(0, 30); if (p) e.place = p; else delete e.place; }
  if (patch.weeks !== undefined) { const w = patch.weeks.trim().slice(0, 48); if (w) e.weeks = w; else delete e.weeks; }
  const s = clockOf(patch.start), t = clockOf(patch.end);
  if (s && t && t > s) { e.start = s; e.end = t; }
  save();
  return true;
}

export function clearTimetable(): void { cache = { entries: [], periods: {}, term: null }; save(); }
