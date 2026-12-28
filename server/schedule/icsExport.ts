import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import { isLoopback } from "../access";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { currentTermStart, timetable } from "./store";
import { type TimetableEntry, isEntryEndedAt, normalizeTermMonday, parseWeeksSpec, teachingWeekAt } from "./logic";
import { openTodos, type TodoRow } from "../todos";
import { listRecurringRules, type RecurringTodoRule } from "../goals/recurringTodos";
import { appParts, getAppTimeZone } from "../timezone";

const ICS_BYDAY = ["", "MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;

export function escapeIcsText(raw: string): string {
  return String(raw ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatIcsLocal(ms: number, tz: string): string {
  const p = appParts(ms, tz);
  return `${p.year}${pad2(p.month)}${pad2(p.day)}T${pad2(p.hour)}${pad2(p.minute)}${pad2(p.second)}`;
}

function formatIcsUtc(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}Z`;
}

function parseHm(hm?: string, fallbackH = 9, fallbackM = 0): { h: number; m: number } {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hm ?? "").trim());
  if (!m) return { h: fallbackH, m: fallbackM };
  return { h: Math.min(23, Math.max(0, Number(m[1]))), m: Math.min(59, Math.max(0, Number(m[2]))) };
}

function anchorDayYmd(now: number, targetWeekday1to7: number, tz: string): string {
  const p = appParts(now, tz);
  const curWd = p.weekday === 0 ? 7 : p.weekday;
  const deltaDays = (targetWeekday1to7 - curWd + 7) % 7;
  const target = appParts(now + deltaDays * 86_400_000, tz);
  return `${target.year}${pad2(target.month)}${pad2(target.day)}`;
}

export function buildPartitaIcs(input: {
  timetable?: readonly TimetableEntry[];
  todos?: readonly TodoRow[];
  recurring?: readonly RecurringTodoRule[];
  now?: number;
  tz?: string;
  termStart?: string;
} = {}): string {
  const now = input.now ?? Date.now();
  const tz = input.tz ?? getAppTimeZone();
  const termStart = input.termStart ?? currentTermStart();
  const stamp = formatIcsUtc(now);
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Partita//Personal Agent Schedule//ZH",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText("Partita 课表与待办")}`,
    `X-WR-TIMEZONE:${escapeIcsText(tz)}`,
  ];

  const courses = input.timetable ?? timetable();
  courses.forEach((c, idx) => {
    if (!c.course || !c.weekday || c.weekday < 1 || c.weekday > 7) return;
    if (isEntryEndedAt(c, now, termStart)) return;
    const spec = parseWeeksSpec(c.weeks);
    const byday = ICS_BYDAY[c.weekday];
    const st = parseHm(c.start, 8, 0);
    const en = c.end ? parseHm(c.end, st.h + 1, st.m + 40) : { h: Math.min(23, st.h + 1), m: Math.min(59, st.m + 35) };

    let ymd = anchorDayYmd(now, c.weekday, tz);
    let interval = 1;
    let untilTag = "";
    const termMon = normalizeTermMonday(termStart ?? "");
    if (termMon) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(termMon);
      if (m) {
        const monNoon = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
        const oddOnly = spec.parity === "odd" || (spec.includedWeeks && [...spec.includedWeeks].every((w) => w % 2 === 1) && spec.includedWeeks.size >= 2);
        const evenOnly = spec.parity === "even" || (spec.includedWeeks && [...spec.includedWeeks].every((w) => w % 2 === 0) && spec.includedWeeks.size >= 2);
        if (oddOnly || evenOnly) interval = 2;
        const firstW = spec.includedWeeks?.size ? Math.min(...spec.includedWeeks) : (evenOnly ? 2 : 1);
        const curW = teachingWeekAt(now, termMon) ?? 1;
        let anchorW = Math.max(firstW, curW);
        if (oddOnly && anchorW % 2 === 0) anchorW++;
        if (evenOnly && anchorW % 2 === 1) anchorW++;
        const dt = new Date(monNoon + ((anchorW - 1) * 7 + (c.weekday - 1)) * 86_400_000);
        ymd = `${dt.getUTCFullYear()}${pad2(dt.getUTCMonth() + 1)}${pad2(dt.getUTCDate())}`;
        const lastW = spec.maxWeek ?? (spec.includedWeeks?.size ? Math.max(...spec.includedWeeks) : null);
        if (lastW) {
          const endDt = new Date(monNoon + ((lastW - 1) * 7 + 6) * 86_400_000);
          untilTag = `;UNTIL=${endDt.getUTCFullYear()}${pad2(endDt.getUTCMonth() + 1)}${pad2(endDt.getUTCDate())}T235959Z`;
        }
      }
    }
    const rrule = `RRULE:FREQ=WEEKLY${interval > 1 ? `;INTERVAL=${interval}` : ""};BYDAY=${byday}${untilTag}`;
    const dtStart = `${ymd}T${pad2(st.h)}${pad2(st.m)}00`;
    const dtEnd = `${ymd}T${pad2(en.h)}${pad2(en.m)}00`;
    const loc = c.place || (c as { room?: string }).room || "";
    const descParts = [c.teacher ? `任课老师：${c.teacher}` : "", c.weeks ? `周次：${c.weeks}` : ""].filter(Boolean);
    lines.push(
      "BEGIN:VEVENT",
      `UID:partita-course-${idx + 1}-${c.weekday}-${st.h}${pad2(st.m)}@partita.local`,
      `DTSTAMP:${stamp}`,
      `DTSTART;TZID=${tz}:${dtStart}`,
      `DTEND;TZID=${tz}:${dtEnd}`,
      rrule,
      `SUMMARY:${escapeIcsText(c.course)}`,
      ...(loc ? [`LOCATION:${escapeIcsText(loc)}`] : []),
      ...(descParts.length ? [`DESCRIPTION:${escapeIcsText(descParts.join(" · "))}`] : []),
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escapeIcsText(`即将上课：${c.course}`)}`,
      "TRIGGER:-PT15M",
      "END:VALARM",
      "END:VEVENT",
    );
  });

  const todos = input.todos ?? openTodos(120);
  for (const t of todos) {
    if (!t.dueAt || t.state !== "open") continue;
    const dueMs = Date.parse(t.dueAt);
    if (!Number.isFinite(dueMs)) continue;
    const leadMin = Math.max(5, Math.min(1440, Number(t.leadMin) || 15));
    const endMs = dueMs + 30 * 60_000;
    lines.push(
      "BEGIN:VEVENT",
      `UID:partita-todo-${t.id}@partita.local`,
      `DTSTAMP:${stamp}`,
      `DTSTART;TZID=${tz}:${formatIcsLocal(dueMs, tz)}`,
      `DTEND;TZID=${tz}:${formatIcsLocal(endMs, tz)}`,
      `SUMMARY:${escapeIcsText(t.what)}`,
      ...(t.originNote ? [`DESCRIPTION:${escapeIcsText(t.originNote.slice(0, 240))}`] : []),
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escapeIcsText(t.what)}`,
      `TRIGGER:-PT${leadMin}M`,
      "END:VALARM",
      "END:VEVENT",
    );
  }

  const rules = (input.recurring ?? listRecurringRules()).filter((r) => r.active);
  for (const r of rules) {
    const validDays = (r.weekdays ?? []).filter((d) => d >= 1 && d <= 7);
    if (!validDays.length) continue;
    const byday = validDays.map((d) => ICS_BYDAY[d]).join(",");
    const ymd = anchorDayYmd(now, validDays[0], tz);
    const st = parseHm(r.time, 18, 0);
    const endH = Math.min(23, st.h + (st.m >= 30 ? 1 : 0));
    const endM = (st.m + 30) % 60;
    const leadMin = Math.max(5, Math.min(1440, Number(r.leadMin) || 30));
    const intervalPart = r.cadence === "biweekly" ? ";INTERVAL=2" : "";
    lines.push(
      "BEGIN:VEVENT",
      `UID:partita-recur-${r.id}@partita.local`,
      `DTSTAMP:${stamp}`,
      `DTSTART;TZID=${tz}:${ymd}T${pad2(st.h)}${pad2(st.m)}00`,
      `DTEND;TZID=${tz}:${ymd}T${pad2(endH)}${pad2(endM)}00`,
      `RRULE:FREQ=WEEKLY${intervalPart};BYDAY=${byday}`,
      `SUMMARY:${escapeIcsText(`[每周] ${r.title}`)}`,
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escapeIcsText(r.title)}`,
      `TRIGGER:-PT${leadMin}M`,
      "END:VALARM",
      "END:VEVENT",
    );
  }

  lines.push("END:VCALENDAR", "");
  return lines.join("\r\n");
}

export function buildFreeBusyIcs(input: {
  timetable?: readonly TimetableEntry[];
  todos?: readonly TodoRow[];
  recurring?: readonly RecurringTodoRule[];
  now?: number;
  tz?: string;
  termStart?: string;
} = {}): string {
  const now = input.now ?? Date.now();
  const tz = input.tz ?? getAppTimeZone();
  const termStart = input.termStart ?? currentTermStart();
  const stamp = formatIcsUtc(now);
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Partita//ReadOnly FreeBusy Schedule//ZH",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText("Partita 忙闲日程（脱敏只读）")}`,
    `X-WR-TIMEZONE:${escapeIcsText(tz)}`,
  ];

  const courses = input.timetable ?? timetable();
  courses.forEach((c, idx) => {
    if (!c.course || !c.weekday || c.weekday < 1 || c.weekday > 7) return;
    if (isEntryEndedAt(c, now, termStart)) return;
    const spec = parseWeeksSpec(c.weeks);
    const byday = ICS_BYDAY[c.weekday];
    const st = parseHm(c.start, 8, 0);
    const en = c.end ? parseHm(c.end, st.h + 1, st.m + 40) : { h: Math.min(23, st.h + 1), m: Math.min(59, st.m + 35) };
    let ymd = anchorDayYmd(now, c.weekday, tz);
    let interval = 1;
    let untilTag = "";
    const termMon = normalizeTermMonday(termStart ?? "");
    if (termMon) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(termMon);
      if (m) {
        const monNoon = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
        const oddOnly = spec.parity === "odd" || (spec.includedWeeks && [...spec.includedWeeks].every((w) => w % 2 === 1) && spec.includedWeeks.size >= 2);
        const evenOnly = spec.parity === "even" || (spec.includedWeeks && [...spec.includedWeeks].every((w) => w % 2 === 0) && spec.includedWeeks.size >= 2);
        if (oddOnly || evenOnly) interval = 2;
        const firstW = spec.includedWeeks?.size ? Math.min(...spec.includedWeeks) : (evenOnly ? 2 : 1);
        const curW = teachingWeekAt(now, termMon) ?? 1;
        let anchorW = Math.max(firstW, curW);
        if (oddOnly && anchorW % 2 === 0) anchorW++;
        if (evenOnly && anchorW % 2 === 1) anchorW++;
        const dt = new Date(monNoon + ((anchorW - 1) * 7 + (c.weekday - 1)) * 86_400_000);
        ymd = `${dt.getUTCFullYear()}${pad2(dt.getUTCMonth() + 1)}${pad2(dt.getUTCDate())}`;
        const lastW = spec.maxWeek ?? (spec.includedWeeks?.size ? Math.max(...spec.includedWeeks) : null);
        if (lastW) {
          const endDt = new Date(monNoon + ((lastW - 1) * 7 + 6) * 86_400_000);
          untilTag = `;UNTIL=${endDt.getUTCFullYear()}${pad2(endDt.getUTCMonth() + 1)}${pad2(endDt.getUTCDate())}T235959Z`;
        }
      }
    }
    const rrule = `RRULE:FREQ=WEEKLY${interval > 1 ? `;INTERVAL=${interval}` : ""};BYDAY=${byday}${untilTag}`;
    lines.push(
      "BEGIN:VEVENT",
      `UID:partita-fb-c-${idx + 1}-${c.weekday}-${st.h}${pad2(st.m)}@partita.local`,
      `DTSTAMP:${stamp}`,
      `DTSTART;TZID=${tz}:${ymd}T${pad2(st.h)}${pad2(st.m)}00`,
      `DTEND;TZID=${tz}:${ymd}T${pad2(en.h)}${pad2(en.m)}00`,
      rrule,
      "SUMMARY:忙碌",
      "TRANSP:OPAQUE",
      "CLASS:PRIVATE",
      "END:VEVENT",
    );
  });

  const todos = input.todos ?? openTodos(120);
  for (const t of todos) {
    if (!t.dueAt || t.state !== "open") continue;
    const dueMs = Date.parse(t.dueAt);
    if (!Number.isFinite(dueMs)) continue;
    lines.push(
      "BEGIN:VEVENT",
      `UID:partita-fb-t-${t.id}@partita.local`,
      `DTSTAMP:${stamp}`,
      `DTSTART;TZID=${tz}:${formatIcsLocal(dueMs, tz)}`,
      `DTEND;TZID=${tz}:${formatIcsLocal(dueMs + 30 * 60_000, tz)}`,
      "SUMMARY:忙碌",
      "TRANSP:OPAQUE",
      "CLASS:PRIVATE",
      "END:VEVENT",
    );
  }

  const rules = (input.recurring ?? listRecurringRules()).filter((r) => r.active);
  for (const r of rules) {
    const validDays = (r.weekdays ?? []).filter((d) => d >= 1 && d <= 7);
    if (!validDays.length) continue;
    const byday = validDays.map((d) => ICS_BYDAY[d]).join(",");
    const ymd = anchorDayYmd(now, validDays[0], tz);
    const st = parseHm(r.time, 18, 0);
    const endH = Math.min(23, st.h + (st.m >= 30 ? 1 : 0));
    const endM = (st.m + 30) % 60;
    const intervalPart = r.cadence === "biweekly" ? ";INTERVAL=2" : "";
    lines.push(
      "BEGIN:VEVENT",
      `UID:partita-fb-r-${r.id}@partita.local`,
      `DTSTAMP:${stamp}`,
      `DTSTART;TZID=${tz}:${ymd}T${pad2(st.h)}${pad2(st.m)}00`,
      `DTEND;TZID=${tz}:${ymd}T${pad2(endH)}${pad2(endM)}00`,
      `RRULE:FREQ=WEEKLY${intervalPart};BYDAY=${byday}`,
      "SUMMARY:忙碌",
      "TRANSP:OPAQUE",
      "CLASS:PRIVATE",
      "END:VEVENT",
    );
  }

  lines.push("END:VCALENDAR", "");
  return lines.join("\r\n");
}

function freeBusyToken(): string {
  const fp = dataPath("freebusy-token");
  try {
    const existing = fs.readFileSync(fp, "utf8").trim();
    if (existing.length >= 16) return existing;
  } catch {  }
  const tok = crypto.randomBytes(24).toString("base64url");
  try {
    fs.mkdirSync(dataPath(), { recursive: true });
    fs.writeFileSync(fp, `${tok}\n`, { encoding: "utf8", mode: 0o600 });
  } catch {  }
  return tok;
}

export function getFreeBusyShareToken(): string {
  return freeBusyToken();
}

function validFreeBusyToken(given: string | null): boolean {
  if (!given) return false;
  const expected = Buffer.from(freeBusyToken(), "utf8");
  const actual = Buffer.from(given.trim(), "utf8");
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

export function handleCalendarIcsHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): boolean {
  const url = (req.url ?? "").split("?")[0];
  if (req.method !== "GET") return false;
  if (url === "/api/schedule/freebusy.ics") {
    const q = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
    if (!isLoopback(req.socket?.remoteAddress) && !validFreeBusyToken(q.get("token"))) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("forbidden");
      return true;
    }
    if (privacyOn()) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("privacy mode active");
      return true;
    }
    const ics = buildFreeBusyIcs();
    const headers: Record<string, string> = {
      "Content-Type": "text/calendar; charset=utf-8",
      "Cache-Control": "private, max-age=300",
    };
    if (q.get("download") === "1") {
      headers["Content-Disposition"] = 'attachment; filename="partita-freebusy.ics"';
    }
    res.writeHead(200, headers);
    res.end(ics);
    return true;
  }
  if (url !== "/api/schedule/calendar.ics") return false;
  if (!isLoopback(req.socket?.remoteAddress)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("loopback only");
    return true;
  }
  if (privacyOn()) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("privacy mode active");
    return true;
  }
  const q = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
  const ics = buildPartitaIcs();
  const headers: Record<string, string> = {
    "Content-Type": "text/calendar; charset=utf-8",
    "Cache-Control": "no-store",
  };
  if (q.get("download") === "1") {
    headers["Content-Disposition"] = 'attachment; filename="partita-schedule.ics"';
  }
  res.writeHead(200, headers);
  res.end(ics);
  return true;
}
