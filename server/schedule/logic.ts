import { appAtDayKey, appDayKey, appMdSlash, appParts, appTimeAt } from "../timezone";
export type ScheduleSource = "截图" | "照片" | "语音" | "手打" | "他说的" | "手机截图" | "控制台" | "ICS导入" | "网页";

export type TermStartSource = "manual" | "voice" | "screenshot" | "ics" | "school_calendar";

export interface TermConfig {
  termStart: string;
  termLabel?: string;
  source: TermStartSource;
  sourceDetail?: string;
  updatedAt: number;
}

export interface TimetableEntry {
  id: string;
  course: string;
  weekday: number;
  start?: string;
  end?: string;
  periods?: [number, number];
  place?: string;
  weeks?: string;
  teacher?: string;
  source: ScheduleSource;
  createdAt: number;
}

export type PeriodTimes = Record<number, { start: string; end: string }>;

export interface ScheduleEvent { what: string; dueAt: string; place?: string }

const WEEKDAY: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7, "1": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7 };

export function weekdayOf(v: unknown): number {
  if (typeof v === "number") return Number.isInteger(v) && v >= 1 && v <= 7 ? v : 0;
  const s = String(v ?? "").trim();
  const m = s.match(/^(?:周|星期|礼拜)?([一二三四五六日天1-7])$/);
  if (m) return WEEKDAY[m[1]] ?? 0;
  const en = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].indexOf(s.slice(0, 3).toLowerCase());
  return en >= 0 ? en + 1 : 0;
}

export function clockOf(v: unknown): string {
  const s = String(v ?? "").trim().replace(/：/g, ":");
  const m = s.match(/^(上午|早上|中午|下午|晚上)?\s*(\d{1,2})(?:[:.点](\d{1,2}|半)?)?分?$/);
  if (!m) return "";
  let h = Number(m[2]);
  const min = m[3] === "半" ? 30 : Number(m[3] ?? 0);
  if (/下午|晚上/.test(m[1] ?? "") && h < 12) h += 12;
  if (m[1] === "中午" && h < 11) h += 12;
  if (h > 23 || min > 59) return "";
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

const minutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));

const PLACEHOLDERS = new Set(["课程名", "地点", "第几周", "周几", "开始时间", "结束时间", "什么事", "几点", "无", "暂无", "未知"]);
const notPlaceholder = (s: string) => (PLACEHOLDERS.has(s) ? "" : s);

export function normalizeEntry(raw: Record<string, unknown>, source: ScheduleSource, now: number, periodTimes: PeriodTimes = {}): { entry: TimetableEntry | null; why: string } {
  const course = notPlaceholder(String(raw.course ?? "").replace(/\s+/g, "").trim().slice(0, 20));
  if (course.length < 2) return { entry: null, why: "没有课程名" };
  const weekday = weekdayOf(raw.weekday);
  if (!weekday) return { entry: null, why: `「${course}」认不出星期几` };
  let start = clockOf(raw.start), end = clockOf(raw.end);
  const p1 = Number(raw.periodFrom), p2 = Number(raw.periodTo || raw.periodFrom);
  const periods: [number, number] | undefined = Number.isInteger(p1) && p1 >= 1 && p1 <= 16 && Number.isInteger(p2) && p2 >= p1 && p2 <= 16 ? [p1, p2] : undefined;
  if ((!start || !end) && periods && periodTimes[periods[0]] && periodTimes[periods[1]]) {
    start = periodTimes[periods[0]].start; end = periodTimes[periods[1]].end;
  }
  if (start && end && (minutes(end) <= minutes(start) || minutes(end) - minutes(start) > 300)) return { entry: null, why: `「${course}」的时间不对（${start}–${end}）` };
  if (!(start && end) && !periods) return { entry: null, why: `「${course}」认不出几点或第几节` };
  const place = notPlaceholder(String(raw.place ?? "").trim().slice(0, 30));
  const w = notPlaceholder(String(raw.weeks ?? "").trim().slice(0, 48));
  const weeks = /\d|单周|双周|全|结课|停课/.test(w) ? w : "";
  const teacher = notPlaceholder(String(raw.teacher ?? "").replace(/\s+/g, "").trim().slice(0, 10));
  const weekIdPart = weeks ? `-${weeks.replace(/[^\p{L}\p{N}-]+/gu, "").slice(0, 12)}` : "";
  return {
    entry: {
      id: `${weekday}-${start || `p${periods![0]}`}-${course}${weekIdPart}`, course, weekday,
      ...(start && end ? { start, end } : {}), ...(periods ? { periods } : {}),
      ...(place ? { place } : {}), ...(weeks ? { weeks } : {}), ...(teacher ? { teacher } : {}), source, createdAt: now,
    },
    why: "",
  };
}

const YMD_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function normalizeTermMonday(ymd: string): string {
  const m = YMD_RE.exec(String(ymd || "").trim());
  if (!m) return "";
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (y < 2020 || y > 2040 || mo < 1 || mo > 12 || d < 1 || d > 31) return "";
  const noon = Date.UTC(y, mo - 1, d, 12, 0, 0);
  const dt = new Date(noon);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== mo || dt.getUTCDate() !== d) return "";
  const wd = dt.getUTCDay();
  const offsetToMon = wd === 0 ? -6 : 1 - wd;
  const mon = new Date(noon + offsetToMon * 86_400_000);
  return `${mon.getUTCFullYear()}-${pad2(mon.getUTCMonth() + 1)}-${pad2(mon.getUTCDate())}`;
}

export function termStartFromCurrentWeek(weekNo: number, now: number): string {
  const w = Math.round(Number(weekNo));
  if (!Number.isInteger(w) || w < 1 || w > 30) return "";
  const todayMon = normalizeTermMonday(appDayKey(now));
  if (!todayMon) return "";
  const m = YMD_RE.exec(todayMon)!;
  const monMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
  const w1 = new Date(monMs - (w - 1) * 7 * 86_400_000);
  return `${w1.getUTCFullYear()}-${pad2(w1.getUTCMonth() + 1)}-${pad2(w1.getUTCDate())}`;
}

export function teachingWeekAt(ms: number, termStart?: string): number | null {
  const mon = normalizeTermMonday(termStart ?? "");
  if (!mon) return null;
  const day = appDayKey(ms);
  const ma = YMD_RE.exec(mon), mb = YMD_RE.exec(day);
  if (!ma || !mb) return null;
  const aNoon = Date.UTC(Number(ma[1]), Number(ma[2]) - 1, Number(ma[3]), 12, 0, 0);
  const bNoon = Date.UTC(Number(mb[1]), Number(mb[2]) - 1, Number(mb[3]), 12, 0, 0);
  const diffDays = Math.round((bNoon - aNoon) / 86_400_000);
  return Math.floor(diffDays / 7) + 1;
}

export interface ParsedWeeksSpec {
  hasRule: boolean;
  includedWeeks: Set<number> | null;
  parity: "odd" | "even" | null;
  excludedWeeks: Set<number>;
  maxWeek: number | null;
  endMonthDay: { month: number; day: number } | null;
}

export function parseWeeksSpec(weeksRaw?: string): ParsedWeeksSpec {
  const empty: ParsedWeeksSpec = { hasRule: false, includedWeeks: null, parity: null, excludedWeeks: new Set(), maxWeek: null, endMonthDay: null };
  const s = String(weeksRaw ?? "").trim();
  if (!s) return empty;

  const excludedWeeks = new Set<number>();
  let maxWeek: number | null = null;
  let endMonthDay: { month: number; day: number } | null = null;
  let globalParity: "odd" | "even" | null = null;

  const mdMatch = /(?:结课|结束|考试|考完|截止)[^0-9]{0,6}(\d{1,2})\s*[月./-]\s*(\d{1,2})\s*日?|(\d{1,2})\s*[月./-]\s*(\d{1,2})\s*日?\s*(?:结课|结束|考试|考完|截止)/.exec(s);
  if (mdMatch) {
    const mo = Number(mdMatch[1] || mdMatch[3]), d = Number(mdMatch[2] || mdMatch[4]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) endMonthDay = { month: mo, day: d };
  }

  let cleaned = s;
  for (const m of s.matchAll(/(?:除(?:了)?第?|第)?(\d{1,2}(?:\s*[,，、]\s*\d{1,2})*)\s*周?\s*(?:没有|无课|无|停课|不上|放假|跳过)/g)) {
    for (const num of m[1].split(/[,，、\s]+/)) {
      const w = Number(num);
      if (w >= 1 && w <= 30) excludedWeeks.add(w);
    }
    cleaned = cleaned.replace(m[0], " ");
  }

  const endWeekMatch = /(?:(?:到|至)?第?(\d{1,2})\s*周\s*(?:结课|结束|考试|考完|完结)|(?:结课|结束|截止)(?:于|在)?第?(\d{1,2})\s*周)/.exec(cleaned);
  if (endWeekMatch) {
    const w = Number(endWeekMatch[1] || endWeekMatch[2]);
    if (w >= 1 && w <= 30) maxWeek = w;
    cleaned = cleaned.replace(endWeekMatch[0], " ");
  }

  cleaned = cleaned.replace(/\d{1,2}\s*[月./]\s*\d{1,2}\s*日?/g, " ");

  const included = new Set<number>();
  const segRe = /(\d{1,2}(?:\s*[-~～至—]\s*\d{1,2})?(?:\s*[,，、]\s*\d{1,2}(?:\s*[-~～至—]\s*\d{1,2})?)*)\s*(?:周)?\s*(?:\(?\s*(单|双)周?\s*\)?)?/g;
  for (const m of cleaned.matchAll(segRe)) {
    const endIdx = (m.index ?? 0) + m[0].length;
    const afterChar = cleaned[endIdx] ?? "";
    if (/[班节号楼室层]/.test(afterChar)) continue;
    const localParity: "odd" | "even" | null = m[2] === "单" ? "odd" : m[2] === "双" ? "even" : null;
    for (const part of m[1].split(/[,，、]+/)) {
      const rm = /^\s*(\d{1,2})(?:\s*[-~～至—]\s*(\d{1,2}))?\s*$/.exec(part);
      if (!rm) continue;
      const a = Number(rm[1]), b = rm[2] ? Number(rm[2]) : a;
      if (a < 1 || b > 30 || b < a) continue;
      for (let w = a; w <= b; w++) {
        if (localParity === "odd" && w % 2 === 0) continue;
        if (localParity === "even" && w % 2 === 1) continue;
        included.add(w);
      }
    }
  }

  if (!included.size) {
    if (/单周|单/.test(cleaned) && !/双周/.test(cleaned)) globalParity = "odd";
    else if (/双周|双/.test(cleaned) && !/单周/.test(cleaned)) globalParity = "even";
  }

  const includedWeeks = included.size ? included : null;
  const hasRule = Boolean(includedWeeks || globalParity || excludedWeeks.size || maxWeek !== null || endMonthDay);
  return { hasRule, includedWeeks, parity: globalParity, excludedWeeks, maxWeek, endMonthDay };
}

export function weeksDisjoint(weeksA?: string, weeksB?: string): boolean {
  const a = parseWeeksSpec(weeksA);
  const b = parseWeeksSpec(weeksB);
  if (!a.hasRule || !b.hasRule) return false;
  if (a.parity && b.parity && a.parity !== b.parity) return true;
  if (a.includedWeeks && b.includedWeeks) {
    for (const w of a.includedWeeks) if (b.includedWeeks.has(w)) return false;
    return true;
  }
  if (a.includedWeeks && b.parity) {
    for (const w of a.includedWeeks) {
      if ((b.parity === "odd" && w % 2 === 1) || (b.parity === "even" && w % 2 === 0)) return false;
    }
    return true;
  }
  if (b.includedWeeks && a.parity) {
    for (const w of b.includedWeeks) {
      if ((a.parity === "odd" && w % 2 === 1) || (a.parity === "even" && w % 2 === 0)) return false;
    }
    return true;
  }
  return false;
}

export function isEntryActiveOn(entry: Pick<TimetableEntry, "weeks" | "createdAt">, ms: number, termStart?: string): boolean {
  const spec = parseWeeksSpec(entry.weeks);
  if (!spec.hasRule) return true;

  if (spec.endMonthDay) {
    const p = appParts(ms);
    const createdYear = entry.createdAt ? appParts(entry.createdAt).year : p.year;
    const createdMonth = entry.createdAt ? appParts(entry.createdAt).month : p.month;
    const endYear = createdMonth >= 8 && spec.endMonthDay.month <= 2 ? createdYear + 1 : createdYear;
    const endDay = `${endYear}-${pad2(spec.endMonthDay.month)}-${pad2(spec.endMonthDay.day)}`;
    if (appDayKey(ms) > endDay) return false;
  }

  const hasWeekConstraint = Boolean(spec.includedWeeks || spec.parity || spec.excludedWeeks.size || spec.maxWeek !== null);
  if (!hasWeekConstraint) return true;
  const w = teachingWeekAt(ms, termStart);
  if (w === null) return true;
  if (w < 1) return false;
  if (spec.excludedWeeks.has(w)) return false;
  if (spec.maxWeek !== null && w > spec.maxWeek) return false;
  if (spec.includedWeeks && !spec.includedWeeks.has(w)) return false;
  if (spec.parity === "odd" && w % 2 === 0) return false;
  if (spec.parity === "even" && w % 2 === 1) return false;
  return true;
}

export function isEntryEndedAt(entry: Pick<TimetableEntry, "weeks" | "createdAt">, ms: number, termStart?: string): boolean {
  const spec = parseWeeksSpec(entry.weeks);
  if (!spec.hasRule) return false;
  if (spec.endMonthDay) {
    const p = appParts(ms);
    const createdYear = entry.createdAt ? appParts(entry.createdAt).year : p.year;
    const createdMonth = entry.createdAt ? appParts(entry.createdAt).month : p.month;
    const endYear = createdMonth >= 8 && spec.endMonthDay.month <= 2 ? createdYear + 1 : createdYear;
    const endDay = `${endYear}-${pad2(spec.endMonthDay.month)}-${pad2(spec.endMonthDay.day)}`;
    if (appDayKey(ms) > endDay) return true;
  }
  const w = teachingWeekAt(ms, termStart);
  if (w === null) return false;
  if (spec.maxWeek !== null && w > spec.maxWeek) return true;
  if (spec.includedWeeks && spec.includedWeeks.size) {
    const maxInc = Math.max(...spec.includedWeeks);
    if (w > maxInc) return true;
  }
  return false;
}

export function normalizePeriods(raw: unknown): PeriodTimes {
  const out: PeriodTimes = {};
  for (const r of Array.isArray(raw) ? raw : []) {
    const n = Number((r as { period?: unknown }).period), start = clockOf((r as { start?: unknown }).start), end = clockOf((r as { end?: unknown }).end);
    if (Number.isInteger(n) && n >= 1 && n <= 16 && start && end && minutes(end) > minutes(start)) out[n] = { start, end };
  }
  return out;
}

export function normalizeEvent(raw: Record<string, unknown>, now: number): ScheduleEvent | null {
  const what = String(raw.what ?? "").trim().slice(0, 60);
  const date = String(raw.date ?? "").trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  const time = clockOf(raw.time);
  if (what.length < 2 || !date || !time) return null;
  const at = appAtDayKey(`${date[1]}-${date[2].padStart(2, "0")}-${date[3].padStart(2, "0")}`, time);
  if (!Number.isFinite(at) || at < now - 3600_000) return null;
  const place = String(raw.place ?? "").trim().slice(0, 30);
  return { what, dueAt: new Date(at).toISOString(), ...(place ? { place } : {}) };
}

export function mergeEntries(old: readonly TimetableEntry[], fresh: readonly TimetableEntry[]): TimetableEntry[] {
  const slotOf = (e: TimetableEntry) => `${e.weekday}|${e.start ?? `p${e.periods?.[0]}`}`;
  const list = [...old];
  for (const e of fresh) {
    const s = slotOf(e);
    const idx = list.findIndex((o) => {
      if (slotOf(o) !== s) return false;
      if (o.course === e.course) return true;
      return !weeksDisjoint(o.weeks, e.weeks);
    });
    if (idx >= 0) list[idx] = e;
    else list.push(e);
  }
  return list.sort((a, b) => a.weekday - b.weekday || (a.start ?? "").localeCompare(b.start ?? "") || (a.periods?.[0] ?? 0) - (b.periods?.[0] ?? 0) || a.course.localeCompare(b.course));
}

const weekdayAt = (ms: number) => { const d = appParts(ms).weekday; return d === 0 ? 7 : d; };
const minuteAt = (ms: number) => { const d = appParts(ms); return d.hour * 60 + d.minute; };

export function entryAt(entries: readonly TimetableEntry[], ms: number, slackMin = 15, termStart?: string): TimetableEntry | null {
  const wd = weekdayAt(ms), m = minuteAt(ms);
  return entries.find((e) =>
    e.weekday === wd
    && e.start && e.end
    && m >= minutes(e.start) - slackMin
    && m <= minutes(e.end)
    && isEntryActiveOn(e, ms, termStart),
  ) ?? null;
}

const ASKING = /吗|什么|几点|哪|多少|有没有|是不是|[?？]$/;
const HAS_DAY = /周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|每周|每个?星期/;
const HAS_TIME = /\d{1,2}[:：点]|[一二三四五六七八九十]+点|第[一二三四五六七八九十\d]+(?:[-到~～—][一二三四五六七八九十\d]+)?节/;
const TERM_OR_WEEK_UPDATE_RE = /(?:这周|本周|现在|目前).{0,4}第\s*\d{1,2}\s*周|开学(?:第[一1]周)?(?:是|在)\s*\d{4}[-/年]\d{1,2}|第\s*\d{1,2}\s*周(?:结课|停课|没有|结束)|(?:只上|改成|都是)(?:单周|双周)/;
export function isScheduleEntry(text: string): boolean {
  if (/下课/.test(text) || ASKING.test(text)) return false;
  if (TERM_OR_WEEK_UPDATE_RE.test(text)) return true;
  return HAS_DAY.test(text) && HAS_TIME.test(text) && /课|课表|每周|每个?星期|作息/.test(text);
}
export function asksSchedule(text: string): boolean {
  return /课表|有什么课|有课|上课|几点.{0,4}课|哪节课|什么课|第几周|单周还是双周|单双周/.test(text) && ASKING.test(text);
}

export function dayAskedText(text: string, entries: readonly TimetableEntry[], now: number, termStart?: string): string {
  const WD = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  const todayWd = weekdayAt(now);
  let offset = -1, label = "";
  if (/今天|今早|今晚/.test(text)) { offset = 0; label = "今天"; }
  else if (/后天/.test(text)) { offset = 2; label = "后天"; }
  else if (/明天|明早|明晚/.test(text)) { offset = 1; label = "明天"; }
  else {
    const m = text.match(/(下周|下星期|下礼拜|这周|本周|这星期)?(?:周|星期|礼拜)?([一二三四五六日天])(?=$|[^一二三四五六七八九十])/);
    const hasDay = m && (m[1] || /(?:周|星期|礼拜)[一二三四五六日天]/.test(m[0]));
    if (m && hasDay) {
      const wd = WEEKDAY[m[2]];
      const d = wd - todayWd;
      offset = /下/.test(m[1] ?? "") ? d + 7 : m[1] ? d : d < 0 ? d + 7 : d;
      if (offset < 0) offset = -1;
      label = m[0];
    }
  }
  if (offset < 0) return "";
  const at = appTimeAt(now, 12 + offset * 24);
  const wd = ((todayWd - 1 + offset) % 7) + 1;
  const date = appMdSlash(at);
  const w = teachingWeekAt(at, termStart);
  const weekTag = w !== null && w >= 1 ? ` · 第${w}周（${w % 2 === 1 ? "单周" : "双周"}）` : "";
  const list = entries.filter((e) => e.weekday === wd && isEntryActiveOn(e, at, termStart));
  const items = list.map((e) => `${e.start ? `${e.start}–${e.end}` : `第${e.periods![0]}-${e.periods![1]}节`} ${e.course}${e.place ? `（${e.place}）` : ""}`);
  return `他问的「${label}」= ${date} ${WD[wd]}${weekTag}（代码算的，照这个说，别自己推日期）：${items.length ? items.join("；") : "那天课表上没有课"}`;
}

export function timetableText(entries: readonly TimetableEntry[], now?: number, termStart?: string): string {
  if (!entries.length) return "";
  const WD = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  const w = now && termStart ? teachingWeekAt(now, termStart) : null;
  const head = w !== null && w >= 1
    ? `他录过的课表（当前第 ${w} 周 / ${w % 2 === 1 ? "单周" : "双周"}，第 1 周周一 ${normalizeTermMonday(termStart!)}；标「已结课」的不再提醒上课）：`
    : "他录过的课表（每周重复；他自己给的，截图 / 说的读出来的，可能读错）：";
  return [head,
    ...entries.map((e) => {
      const ended = now ? isEntryEndedAt(e, now, termStart) : false;
      return `- ${WD[e.weekday]} ${e.start ? `${e.start}–${e.end}` : `第${e.periods![0]}-${e.periods![1]}节`} ${e.course}${e.teacher ? `，${e.teacher}老师` : ""}${e.place ? `（${e.place}）` : ""}${e.weeks ? `，${e.weeks}` : ""}${ended ? " [已结课]" : ""}`;
    })].join("\n");
}

export function looksLikeTimetable(text: string, desc = ""): boolean {
  if (/课表|课程表|日程表|作息表|课程安排/.test(desc)) return true;
  const days = new Set(text.match(/周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]/g) ?? []);
  return days.size >= 3 && /第?[一二三四五六七八九十\d]+节|\d{1,2}[:：]\d{2}/.test(text);
}

export const SCHEDULE_CUE =/课表|课程表|作息表|日程|行程|每周.{0,4}[一二三四五六日天]?.{0,6}(上|有).{0,10}课|周[一二三四五六日天].{0,10}(上|有).{0,12}课|第[一二三四五六七八九十\d]+(到|-|～|~)?[一二三四五六七八九十\d]*节/;

export const SCHEDULE_SYSTEM = [
  "你从用户给的课表 / 日程（截图、照片或一段话）里把内容读出来，只输出 JSON：",
  '{"entries":[{"course":"课程名","weekday":"周几","start":"开始时间","end":"结束时间","periodFrom":第几节开始,"periodTo":第几节结束,"place":"地点","weeks":"完整周次如1-16周(单)/第15周结课","teacher":"老师"}],',
  ' "periods":[{"period":第几节,"start":"开始时间","end":"结束时间"}],',
  ' "events":[{"what":"什么事","date":"YYYY-MM-DD","time":"几点","place":"地点"}],',
  ' "term":{"currentWeek":当前第几周数字或null,"termStart":"学期第1周周一YYYY-MM-DD或空串","termLabel":"学期名或空串"},',
  ' "weekUpdates":[{"course":"课程名","weeks":"周次或结课说明"}]}',
  "entries：每周重复的课（课表上每一格一条；若同一格有单双周两门课请拆成两条，分别写清 weeks）。只写看得见 / 说到的：时间没写就留空、只有节次就只填节次，不许猜。",
  "weeks：务必保留完整周次、单双周、停课周或结课周（如「1-16周(单)」「2-16双周」「1-5,7-16周」「第15周结课」）；没写就留空。",
  "term：图顶部或用户话里如果明确出现「第X周」或「本学期第1周开学日期」，填进 term；没有就留 null/空串，不许猜。",
  "weekUpdates：如果用户只是在补充/修改已有某门课的周次或结课周（如「某某课第15周结课了」「周二早八只上单周」），填进 weekUpdates。",
  "periods：图上如果有「第几节几点到几点」的作息表就抄下来，没有就空数组。",
  "events：只发生一次、写了具体日期的安排（考试、会议、活动）。日期按今天往后推算成 YYYY-MM-DD；没有日期的不算。",
  "认不出的格子就不写。不要编。",
].join("\n");
