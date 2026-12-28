import fs from "node:fs";
import { dataPath } from "../paths";

export interface HolidayDay { kind: "休" | "班"; name: string }
type YearTable = Record<string, HolidayDay>;
interface HolidayFile { years: Record<string, YearTable>; checkedAt: number }

const CHECK_EVERY_MS = 12 * 3600_000;
const MAX_FILE_CHARS = 64 * 1024;
const FROM_MONTH_FOR_NEXT_YEAR = 10;
const url = (year: number) => `https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/${year}.json`;

const Y2026: readonly [string, string, string, readonly string[]][] = [
  ["元旦", "01-01", "01-03", ["01-04"]],
  ["春节", "02-15", "02-23", ["02-14", "02-28"]],
  ["清明节", "04-04", "04-06", []],
  ["劳动节", "05-01", "05-05", ["05-09"]],
  ["端午节", "06-19", "06-21", []],
  ["中秋节", "09-25", "09-27", []],
  ["国庆节", "10-01", "10-07", ["09-20", "10-10"]],
];

function expand(year: number, rows: typeof Y2026): YearTable {
  const out: YearTable = {};
  for (const [name, a, b, work] of rows) {
    const end = Date.parse(`${year}-${b}T00:00:00Z`);
    for (let t = Date.parse(`${year}-${a}T00:00:00Z`); t <= end; t += 86_400_000) out[new Date(t).toISOString().slice(0, 10)] = { kind: "休", name };
    for (const d of work) out[`${year}-${d}`] = { kind: "班", name };
  }
  return out;
}
const BUILTIN: Record<string, YearTable> = { 2026: expand(2026, Y2026) };

const realDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const validDate = (d: string) => { try { return realDate(d); } catch { return false; } };

export function parseHolidayFile(raw: string, year: number): YearTable | null {
  if (raw.length > MAX_FILE_CHARS) return null;
  let j: { days?: unknown };
  try { j = JSON.parse(raw) as { days?: unknown }; } catch { return null; }
  if (!Array.isArray(j?.days) || j.days.length < 15 || j.days.length > 80) return null;
  const out: YearTable = {};
  for (const d of j.days as { name?: unknown; date?: unknown; isOffDay?: unknown }[]) {
    const name = d?.name, date = d?.date, off = d?.isOffDay;
    if (typeof name !== "string" || !/^[一-龥]{2,6}$/.test(name)) return null;
    if (typeof date !== "string" || !date.startsWith(`${year}-`) || !validDate(date)) return null;
    if (typeof off !== "boolean") return null;
    out[date] = { kind: off ? "休" : "班", name };
  }
  const names = new Set(Object.values(out).map((d) => d.name));
  return names.has("春节") && names.has("国庆节") ? out : null;
}

let cache: HolidayFile | null = null;
let fileOverride = "";
const file = () => fileOverride || dataPath("cn-holidays.json");
function load(): HolidayFile {
  if (cache) return cache;
  cache = { years: {}, checkedAt: 0 };
  try {
    const j = JSON.parse(fs.readFileSync(file(), "utf8")) as Partial<HolidayFile>;
    cache.checkedAt = Number(j.checkedAt) || 0;
    for (const [y, table] of Object.entries(j.years ?? {})) {
      const rows = Object.entries(table ?? {}).filter(([d, v]) => validDate(d) && (v?.kind === "休" || v?.kind === "班") && typeof v?.name === "string");
      if (rows.length) cache.years[y] = Object.fromEntries(rows);
    }
  } catch {  }
  return cache;
}
function save(): void {
  if (!cache) return;
  try { fs.writeFileSync(`${file()}.tmp`, JSON.stringify(cache), "utf8"); fs.renameSync(`${file()}.tmp`, file()); }
  catch (e) { console.warn("[规律] 放假安排没存成（不影响别的）：", e instanceof Error ? e.message : e); }
}
export function resetHolidaysForTest(path: string): void { cache = null; fileOverride = path; }

const tableOf = (year: string): YearTable | undefined => load().years[year] ?? BUILTIN[year];

export function holidayOf(day: string): HolidayDay | null {
  return tableOf(day.slice(0, 4))?.[day] ?? null;
}

export function yearsToFetch(now: number, known: (year: string) => boolean): number[] {
  const d = new Date(now + 8 * 3600_000);
  const year = d.getUTCFullYear();
  const out: number[] = [];
  if (!known(String(year))) out.push(year);
  if (d.getUTCMonth() + 1 >= FROM_MONTH_FOR_NEXT_YEAR && !known(String(year + 1))) out.push(year + 1);
  return out;
}

async function fetchYear(year: number): Promise<string> {
  const res = await fetch(url(year), { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

export async function refreshHolidays(now = Date.now(), get: (year: number) => Promise<string> = fetchYear): Promise<void> {
  if (process.env.PARTITA_HOLIDAY_FETCH === "0") return;
  const f = load();
  if (now - f.checkedAt < CHECK_EVERY_MS) return;
  f.checkedAt = now;
  const thisYear = String(new Date(now + 8 * 3600_000).getUTCFullYear());
  for (const year of yearsToFetch(now, (y) => !!tableOf(y))) {
    try {
      const table = parseHolidayFile(await get(year), year);
      if (table) { f.years[year] = table; console.log(`[规律] 拿到 ${year} 年的放假安排（${Object.keys(table).length} 天）`); }
    } catch (e) { console.log(`[规律] ${year} 年放假安排这回没取到：${e instanceof Error ? e.message : e}`); }
  }
  if (!tableOf(thisYear)) console.log(`[规律] 还不知道 ${thisYear} 年的放假安排，先按星期提醒`);
  save();
}
