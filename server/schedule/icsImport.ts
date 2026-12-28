import { appDayKey, appParts, appWallToMs } from "../timezone";
import { type ScheduleSource, type TimetableEntry, normalizeTermMonday, teachingWeekAt } from "./logic";
import { addEntries, currentTermStart, setTermConfig } from "./store";

interface RawIcsEvent {
  summary: string;
  location: string;
  description: string;
  dtStart: string;
  dtEnd: string;
  rrule: string;
}

function unescapeIcs(s: string): string {
  return String(s || "")
    .replace(/\\n/gi, " ")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\")
    .trim();
}

function parseIcsDateTime(raw: string): { ms: number; ymd: string; hm: string; weekday: number } | null {
  const m = /(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?/i.exec(String(raw || "").trim());
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]), h = Number(m[4]), mi = Number(m[5]), se = Number(m[6]);
  const isUtc = Boolean(m[7]);
  const ms = isUtc
    ? Date.UTC(y, mo - 1, d, h, mi, se)
    : appWallToMs(y, mo, d, h, mi, se);
  if (!Number.isFinite(ms)) return null;
  const p = appParts(ms);
  const weekday = p.weekday === 0 ? 7 : p.weekday;
  const hm = `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
  return { ms, ymd: appDayKey(ms), hm, weekday };
}

export function formatWeekNumbers(weeks: readonly number[]): string {
  const uniq = [...new Set(weeks.filter((w) => Number.isInteger(w) && w >= 1 && w <= 30))].sort((a, b) => a - b);
  if (!uniq.length) return "";
  if (uniq.length === 1) return `第${uniq[0]}周`;
  const allOdd = uniq.every((w) => w % 2 === 1);
  const allEven = uniq.every((w) => w % 2 === 0);
  if (uniq.length >= 2 && (allOdd || allEven)) {
    let contiguousStep2 = true;
    for (let i = 1; i < uniq.length; i++) {
      if (uniq[i] - uniq[i - 1] !== 2) { contiguousStep2 = false; break; }
    }
    if (contiguousStep2) {
      return `${uniq[0]}-${uniq[uniq.length - 1]}周(${allOdd ? "单" : "双"})`;
    }
  }
  const segs: string[] = [];
  let start = uniq[0], prev = uniq[0];
  for (let i = 1; i < uniq.length; i++) {
    if (uniq[i] === prev + 1) { prev = uniq[i]; continue; }
    segs.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = prev = uniq[i];
  }
  segs.push(start === prev ? `${start}` : `${start}-${prev}`);
  return `${segs.join(",")}周`;
}

function parseRrule(rrule: string): { freq: string; interval: number; count: number; untilMs: number } {
  const out = { freq: "", interval: 1, count: 0, untilMs: 0 };
  for (const part of String(rrule || "").split(";")) {
    const [k, v] = part.split("=");
    if (!k || !v) continue;
    const key = k.trim().toUpperCase(), val = v.trim().toUpperCase();
    if (key === "FREQ") out.freq = val;
    else if (key === "INTERVAL") out.interval = Math.max(1, Number(val) || 1);
    else if (key === "COUNT") out.count = Math.max(0, Number(val) || 0);
    else if (key === "UNTIL") {
      const dt = parseIcsDateTime(val);
      if (dt) out.untilMs = dt.ms;
      else if (/^\d{8}$/.test(val)) out.untilMs = appWallToMs(Number(val.slice(0, 4)), Number(val.slice(4, 6)), Number(val.slice(6, 8)), 23, 59, 59);
    }
  }
  return out;
}

export function parseIcsTimetable(
  icsText: string,
  now = Date.now(),
  existingTermStart?: string,
  source: ScheduleSource = "ICS导入",
): { entries: TimetableEntry[]; inferredTermStart: string; skipped: string[] } {
  const unfolded = String(icsText || "").replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "");
  const lines = unfolded.split("\n");
  const rawEvents: RawIcsEvent[] = [];
  let cur: RawIcsEvent | null = null;
  for (const line of lines) {
    const l = line.trim();
    if (l === "BEGIN:VEVENT") { cur = { summary: "", location: "", description: "", dtStart: "", dtEnd: "", rrule: "" }; continue; }
    if (l === "END:VEVENT") { if (cur) rawEvents.push(cur); cur = null; continue; }
    if (!cur) continue;
    const sep = l.indexOf(":");
    if (sep <= 0) continue;
    const key = l.slice(0, sep).split(";")[0].toUpperCase();
    const val = l.slice(sep + 1);
    if (key === "SUMMARY") cur.summary = unescapeIcs(val);
    else if (key === "LOCATION") cur.location = unescapeIcs(val);
    else if (key === "DESCRIPTION") cur.description = unescapeIcs(val);
    else if (key === "DTSTART") cur.dtStart = val;
    else if (key === "DTEND") cur.dtEnd = val;
    else if (key === "RRULE") cur.rrule = val;
  }

  const parsedEvents = rawEvents.map((ev) => {
    const st = parseIcsDateTime(ev.dtStart);
    const en = parseIcsDateTime(ev.dtEnd);
    return { ev, st, en };
  }).filter((x): x is { ev: RawIcsEvent; st: NonNullable<ReturnType<typeof parseIcsDateTime>>; en: NonNullable<ReturnType<typeof parseIcsDateTime>> } => {
    if (!x.st || !x.en || !x.ev.summary) return false;
    const durMin = (x.en.ms - x.st.ms) / 60_000;
    return durMin >= 20 && durMin <= 300;
  });

  if (!parsedEvents.length) {
    return { entries: [], inferredTermStart: "", skipped: ["ICS 文件里没有识别出有效课程日程"] };
  }

  const earliestYmd = parsedEvents.map((x) => x.st.ymd).sort()[0];
  const inferredTermStart = normalizeTermMonday(existingTermStart || "") || normalizeTermMonday(earliestYmd);

  const groups = new Map<string, {
    course: string;
    weekday: number;
    start: string;
    end: string;
    place: string;
    teacher: string;
    weeks: number[];
    fallbackWeeksText: string;
  }>();

  for (const { ev, st, en } of parsedEvents) {
    const course = ev.summary.replace(/\s+/g, "").slice(0, 20);
    if (course.length < 2) continue;
    const teacherMatch = /(?:教师|老师|任课老师)[：:\s]*([\u4e00-\u9fffA-Za-z]{2,8})/.exec(ev.description);
    const teacher = teacherMatch?.[1] ?? "";
    const key = `${st.weekday}|${st.hm}|${en.hm}|${course}`;
    let g = groups.get(key);
    if (!g) {
      g = { course, weekday: st.weekday, start: st.hm, end: en.hm, place: ev.location.slice(0, 30), teacher, weeks: [], fallbackWeeksText: "" };
      groups.set(key, g);
    }
    if (!g.place && ev.location) g.place = ev.location.slice(0, 30);
    if (!g.teacher && teacher) g.teacher = teacher;

    const rr = ev.rrule ? parseRrule(ev.rrule) : null;
    if (rr && rr.freq === "WEEKLY") {
      const startW = teachingWeekAt(st.ms, inferredTermStart);
      if (startW !== null && startW >= 1) {
        if (rr.count > 0) {
          for (let i = 0; i < Math.min(rr.count, 30); i++) {
            const w = startW + i * rr.interval;
            if (w <= 30) g.weeks.push(w);
          }
        } else if (rr.untilMs > st.ms) {
          const endW = teachingWeekAt(rr.untilMs, inferredTermStart) ?? startW;
          for (let w = startW; w <= Math.min(endW, 30); w += rr.interval) g.weeks.push(w);
        } else if (rr.interval === 2) {
          g.fallbackWeeksText = startW % 2 === 1 ? "单周" : "双周";
        }
      }
    } else {
      const w = teachingWeekAt(st.ms, inferredTermStart);
      if (w !== null && w >= 1 && w <= 30) g.weeks.push(w);
    }
  }

  const entries: TimetableEntry[] = [];
  for (const g of groups.values()) {
    const weeks = formatWeekNumbers(g.weeks) || g.fallbackWeeksText;
    const weekIdPart = weeks ? `-${weeks.replace(/[^\p{L}\p{N}-]+/gu, "").slice(0, 12)}` : "";
    entries.push({
      id: `${g.weekday}-${g.start}-${g.course}${weekIdPart}`,
      course: g.course,
      weekday: g.weekday,
      start: g.start,
      end: g.end,
      ...(g.place ? { place: g.place } : {}),
      ...(weeks ? { weeks } : {}),
      ...(g.teacher ? { teacher: g.teacher } : {}),
      source,
      createdAt: now,
    });
  }
  entries.sort((a, b) => a.weekday - b.weekday || (a.start ?? "").localeCompare(b.start ?? "") || a.course.localeCompare(b.course));
  return { entries, inferredTermStart, skipped: [] };
}

export function importScheduleIcs(icsText: string, now = Date.now()): { entries: TimetableEntry[]; termStart: string; skipped: string[]; error?: string } {
  try {
    const res = parseIcsTimetable(icsText, now, currentTermStart());
    if (!res.entries.length) {
      return { entries: [], termStart: "", skipped: res.skipped, error: res.skipped[0] || "未在 ICS 文件中识别出课表" };
    }
    if (res.inferredTermStart && !currentTermStart()) {
      setTermConfig({ termStart: res.inferredTermStart, source: "ics", sourceDetail: "由导入的 ICS 课表首周推算" }, { now });
    }
    addEntries(res.entries);
    console.log(`[课表·ICS] 导入 ${res.entries.length} 节课${res.inferredTermStart ? `（学期第 1 周周一 ${res.inferredTermStart}）` : ""}`);
    return { entries: res.entries, termStart: res.inferredTermStart, skipped: res.skipped };
  } catch (e) {
    return { entries: [], termStart: "", skipped: [], error: e instanceof Error ? e.message : String(e) };
  }
}
