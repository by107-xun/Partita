import fs from "node:fs";
import { dataPath } from "../paths";
import { RESUME_GAP_MS } from "./resume";
import { appDayKey, appHm } from "../timezone";

export const TYPING_TICK_KEYS = 15;
export const EDITING_TICKS = 2;
export const TRIP_GAP_MS = RESUME_GAP_MS;
export const EXTRA_AFTER_MS = 7 * 86_400_000;
const KEEP_MS = 30 * 86_400_000;

export interface Trip {
  start: number;
  end: number;
  typedTicks: number;
  saved: boolean | null;
  mtimeEnd?: number;
  residue: boolean;
  ext: string;
}

interface Active { start: number; last: number; typedTicks: number; path: string; mtime0: number | null; saved0: boolean | null; residue: boolean; returned: boolean; announced: boolean; prevEnd: number | null }

export const edited = (t: Pick<Trip, "typedTicks" | "saved">) => t.typedTicks >= EDITING_TICKS || t.saved === true;
export const extOf = (detail: string) => detail.match(/\.([a-z0-9]{1,6})$/i)?.[1]?.toLowerCase() ?? "";
const dayOf = (ms: number) => appDayKey(ms);

export function residueStats(trips: Readonly<Record<string, readonly Trip[]>>, ext: string, now: number): { hit: number; extra: number; miss: number } {
  const out = { hit: 0, extra: 0, miss: 0 };
  for (const list of Object.values(trips)) {
    list.forEach((t, i) => {
      if (t.ext !== ext) return;
      const back = list.slice(i + 1).find((n) => edited(n) && n.start - t.end <= EXTRA_AFTER_MS);
      if (t.residue && back) out.hit++;
      else if (t.residue && now - t.end >= EXTRA_AFTER_MS) out.extra++;
      else if (!t.residue && back && edited(t)) out.miss++;
    });
  }
  return out;
}

export function weakMinStretchMs(s: { hit: number; extra: number }, base: number): number {
  if (s.extra >= 5 && s.hit === 0) return Infinity;
  if (s.extra >= 3 && s.extra > s.hit) return Math.max(base, 60 * 60_000);
  return base;
}

export function unsavedClause(last: Trip | undefined, mtimeNow: number | null, now: number): string {
  if (!last || last.saved !== false || last.typedTicks < EDITING_TICKS || mtimeNow === null || last.mtimeEnd === undefined || mtimeNow !== last.mtimeEnd) return "";
  const clock = appHm(last.end);
  return `上次（${dayOf(last.end) === dayOf(now) ? "今天" : dayOf(last.end) === dayOf(now - 86_400_000) ? "昨天" : `${Math.round((now - last.end) / 86_400_000)} 天前`} ${clock}）改的没存进文件`;
}

interface TripFile { trips: Record<string, Trip[]> }
const file = () => dataPath("file-trips.json");
let cache: TripFile | null = null;
let persist = true;
const active = new Map<string, Active>();

function load(): TripFile {
  if (cache) return cache;
  try { cache = { trips: (JSON.parse(fs.readFileSync(file(), "utf8")) as TripFile).trips ?? {} }; }
  catch { cache = { trips: {} }; }
  return cache;
}
function save(now: number): void {
  if (!persist || !cache) return;
  for (const [k, list] of Object.entries(cache.trips)) {
    cache.trips[k] = list.filter((t) => now - t.end < KEEP_MS);
    if (!cache.trips[k].length) delete cache.trips[k];
  }
  try { fs.writeFileSync(`${file()}.tmp`, JSON.stringify(cache), "utf8"); fs.renameSync(`${file()}.tmp`, file()); }
  catch (e) { console.warn("[分几趟] 没存成（不影响别的）：", e instanceof Error ? e.message : e); }
}

async function mtimeOf(path: string): Promise<number | null> {
  if (!path) return null;
  try { return (await fs.promises.stat(path)).mtimeMs; } catch { return null; }
}

export function tripTick(key: string, keys: number | null, now = Date.now()): boolean {
  let a = active.get(key);
  if (!a) {
    const list = load().trips[key] ?? [];
    const prev = list[list.length - 1];
    if (prev && now - prev.end < TRIP_GAP_MS) {
      list.pop();
      a = { start: prev.start, last: now, typedTicks: prev.typedTicks, path: "", mtime0: null, saved0: prev.saved, residue: prev.residue, returned: false, announced: true, prevEnd: null };
    } else {
      a = { start: now, last: now, typedTicks: 0, path: "", mtime0: null, saved0: null, residue: false, returned: !!prev, announced: false, prevEnd: prev?.end ?? null };
    }
    active.set(key, a);
  }
  a.last = now;
  if (keys !== null && keys >= TYPING_TICK_KEYS) a.typedTicks++;
  if (a.returned && !a.announced && a.typedTicks >= EDITING_TICKS) { a.announced = true; return true; }
  return false;
}

export async function tripFile(key: string, path: string, now = Date.now()): Promise<string> {
  const a = active.get(key);
  const m = await mtimeOf(path);
  if (a && !a.path) { a.path = path; a.mtime0 ??= m; }
  const list = load().trips[key] ?? [];
  return unsavedClause(list[list.length - 1], m, now);
}

export async function tripEnd(key: string, now = Date.now()): Promise<Trip | null> {
  const a = active.get(key);
  if (!a) return null;
  active.delete(key);
  const m = await mtimeOf(a.path);
  const savedNow = a.mtime0 !== null && m !== null ? m > a.mtime0 : null;
  const t: Trip = {
    start: a.start, end: a.last, typedTicks: a.typedTicks,
    saved: savedNow === true || a.saved0 === true ? true : savedNow ?? a.saved0,
    ...(m !== null ? { mtimeEnd: m } : {}),
    residue: a.residue, ext: extOf(key),
  };
  (load().trips[key] ??= []).push(t);
  save(now);
  return t;
}

export function markTripResidue(key: string, now = Date.now()): void {
  const list = load().trips[key];
  if (list?.length) { list[list.length - 1].residue = true; save(now); }
}

export function weakMinFor(detail: string, base: number, now = Date.now()): number {
  const ext = extOf(detail);
  return ext ? weakMinStretchMs(residueStats(load().trips, ext, now), base) : base;
}

export function editedDaysByKey(): Record<string, string[]> {
  const out: Record<string, Set<string>> = {};
  for (const [k, list] of Object.entries(load().trips)) for (const t of list) if (edited(t)) (out[k] ??= new Set()).add(dayOf(t.end));
  for (const [k, a] of active) if (a.typedTicks >= EDITING_TICKS) (out[k] ??= new Set()).add(dayOf(a.last));
  return Object.fromEntries(Object.entries(out).map(([k, s]) => [k, [...s]]));
}

export function lastTrip(key: string): Trip | undefined { const l = load().trips[key]; return l?.[l.length - 1]; }
export function prevEndOf(key: string): number | null { return active.get(key)?.prevEnd ?? null; }

export function _resetTripsForTest(trips: Record<string, Trip[]> = {}): void { cache = { trips }; persist = false; active.clear(); }
