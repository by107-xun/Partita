import { ref } from "vue";

type DateInput = Date | number | string;

function detectBrowserTz(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) return tz;
  } catch {
  }
  return "Asia/Shanghai";
}

function isValidTz(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(0);
    return true;
  } catch {
    return false;
  }
}

let currentTz = detectBrowserTz();
export const appTimeZoneRef = ref<string>(currentTz);

function makePartsFmt(tz: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
}

function makeMdWeekdayFmt(tz: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: tz,
    month: "numeric",
    day: "numeric",
    weekday: "short",
  });
}

let partsFmt = makePartsFmt(currentTz);
let mdWeekdayFmt = makeMdWeekdayFmt(currentTz);

export function getAppTimeZone(): string {
  return appTimeZoneRef.value;
}

export function setAppTimeZone(tz: string): boolean {
  const clean = String(tz || "").trim();
  if (!clean || clean === currentTz || !isValidTz(clean)) return false;
  currentTz = clean;
  partsFmt = makePartsFmt(clean);
  mdWeekdayFmt = makeMdWeekdayFmt(clean);
  appTimeZoneRef.value = clean;
  return true;
}

function toDate(input?: DateInput): Date {
  if (input === undefined) return new Date();
  return input instanceof Date ? input : new Date(input);
}

export interface AppDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const p2 = (n: number) => String(n).padStart(2, "0");

export function appParts(input?: DateInput): AppDateParts | null {
  void appTimeZoneRef.value;
  const d = toDate(input);
  if (Number.isNaN(d.getTime())) return null;
  let year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0;
  for (const p of partsFmt.formatToParts(d)) {
    const v = Number(p.value);
    if (p.type === "year") year = v;
    else if (p.type === "month") month = v;
    else if (p.type === "day") day = v;
    else if (p.type === "hour") hour = v === 24 ? 0 : v;
    else if (p.type === "minute") minute = v;
    else if (p.type === "second") second = v;
  }
  return { year, month, day, hour, minute, second };
}

export function appHour(input?: DateInput): number {
  return appParts(input)?.hour ?? 0;
}

export function appDayKey(input?: DateInput): string {
  const p = appParts(input);
  return p ? `${p.year}-${p2(p.month)}-${p2(p.day)}` : "";
}

export function appDayDiff(target: DateInput, now: DateInput = Date.now()): number {
  const t = appParts(target);
  const n = appParts(now);
  if (!t || !n) return 0;
  const t0 = Date.UTC(t.year, t.month - 1, t.day);
  const n0 = Date.UTC(n.year, n.month - 1, n.day);
  return Math.round((n0 - t0) / 86_400_000);
}

export function appHm(input?: DateInput): string {
  const p = appParts(input);
  return p ? `${p2(p.hour)}:${p2(p.minute)}` : "";
}

export function appHms(input?: DateInput): string {
  const p = appParts(input);
  return p ? `${p2(p.hour)}:${p2(p.minute)}:${p2(p.second)}` : "";
}

/** "YYYY/M/D" */
export function appDate(input?: DateInput): string {
  const p = appParts(input);
  return p ? `${p.year}/${p.month}/${p.day}` : "";
}

/** "M/D" */
export function appMd(input?: DateInput): string {
  const p = appParts(input);
  return p ? `${p.month}/${p.day}` : "";
}

export function appMmDd(input?: DateInput): string {
  const p = appParts(input);
  return p ? `${p2(p.month)}-${p2(p.day)}` : "";
}

/** "M/D HH:MM" */
export function appMdHm(input?: DateInput): string {
  const p = appParts(input);
  return p ? `${p.month}/${p.day} ${p2(p.hour)}:${p2(p.minute)}` : "";
}

export function appMmDdHm(input?: DateInput): string {
  const p = appParts(input);
  return p ? `${p2(p.month)}-${p2(p.day)} ${p2(p.hour)}:${p2(p.minute)}` : "";
}

export function appMdHmCn(input?: DateInput): string {
  const p = appParts(input);
  return p ? `${p.month}月${p.day}日 ${p2(p.hour)}:${p2(p.minute)}` : "";
}

export function appMdWeekday(input?: DateInput): string {
  void appTimeZoneRef.value;
  const d = toDate(input);
  if (Number.isNaN(d.getTime())) return "";
  return mdWeekdayFmt.format(d);
}

/** "YYYY-MM-DD HH:MM:SS" */
export function appDateTime(input?: DateInput): string {
  const p = appParts(input);
  return p ? `${p.year}-${p2(p.month)}-${p2(p.day)} ${p2(p.hour)}:${p2(p.minute)}:${p2(p.second)}` : "";
}

export function appYmdCn(input?: DateInput): string {
  const p = appParts(input);
  return p ? `${p.year}年${p.month}月${p.day}日` : "";
}

export function appYmCn(input?: DateInput): string {
  const p = appParts(input);
  return p ? `${p.year} 年 ${p.month} 月` : "";
}

function currentOffsetMinAt(ms: number): number {
  const p = appParts(ms);
  if (!p) return 0;
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
}

export function appLocalInputToIso(raw: string): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/[Zz]$|[+-]\d{2}:?\d{2}$/.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? "" : d.toISOString();
  }
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? "" : d.toISOString();
  }
  const wallUtcMs = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6] || "0"),
  );
  let guess = wallUtcMs - currentOffsetMinAt(wallUtcMs) * 60_000;
  guess = wallUtcMs - currentOffsetMinAt(guess) * 60_000;
  return new Date(guess).toISOString();
}
