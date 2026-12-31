import fs from "node:fs";
import type http from "node:http";
import { dataPath } from "../paths";
import { isLoopback } from "../access";
import { briefSent, markBriefSent } from "../tickets/brief";
import { privacyOn } from "../privacy";
import { timetable } from "../schedule/store";
import { isEntryActiveOn, type TimetableEntry } from "../schedule/logic";
import { currentTermStart } from "../schedule/store";
import { holidayOf } from "../goals/cnHolidays";
import { openTodos, type TodoRow } from "../todos";
import { getCachedWeather, type WeatherSnapshot } from "../weather";
import { listTurnTrackedTodos } from "../goals/turnRollover";
import { listSupervisedRuns, type SupervisedRun } from "../work/supervisedExecutor";
import { wellnessBriefingHint } from "../life/wellnessGuardrail";
import { healthSummaryView } from "../devices/health";
import { readyParcels } from "../parcels/store";
import { calendarEntries, type CalendarEntry } from "../phone/calendarAgenda";
import { getNightlySafetyNetView } from "../goals/nightlySafetyNet";
import { autoAdvanceStatusView } from "../goals/todoAutoAdvance";
import { writeFileAtomic } from "../system/atomicWrite";
import { appDayKey, appHm, appMdHm, appParts } from "../timezone";

export type BriefingKind = "morning" | "evening";

export interface BriefingPrefs {
  morningEnabled: boolean;
  eveningEnabled: boolean;
  voiceSpeakMorning: boolean;
  includeNewsDigest: boolean;
  newsTopics: string[];
}

const DEFAULT_BRIEFING_PREFS: BriefingPrefs = {
  morningEnabled: true,
  eveningEnabled: true,
  voiceSpeakMorning: false,
  includeNewsDigest: false,
  newsTopics: ["AI", "科技", "时政"],
};

export interface DailyBriefing {
  kind: BriefingKind;
  dayKey: string;
  generatedAt: number;
  headline: string;
  summary: string;
  sections: {
    weather: string | null;
    classes: string[];
    todos: string[];
    approvals: string[];
    turnTracked: string[];
    news?: string[];
    sleepNote?: string;
    parcelsNote?: string;
    calendarEvents?: string[];
    safetyNetNote?: string;
    prepReadyNote?: string;
  };
}

export interface BriefingDeps {
  timetable?: readonly TimetableEntry[];
  openTodos?: readonly TodoRow[];
  weather?: WeatherSnapshot | null;
  runs?: readonly SupervisedRun[];
  turnTracked?: readonly { todoId: number; what: string; dueAt: string }[];
  news?: readonly string[];
  wellnessNote?: string | null;
  sleepMin?: number | null;
  readyParcelsCount?: number;
  calendarEvents?: readonly CalendarEntry[];
  safetyNetPendingCount?: number;
  prepReadyCount?: number;
  holiday?: ReturnType<typeof holidayOf>;
  termStart?: string;
}

interface BriefingState {
  lastMorningDay?: string;
  lastEveningDay?: string;
  prefs?: Partial<BriefingPrefs>;
  cachedNewsDay?: string;
  cachedNews?: string[];
}

let statePathOverride: string | null = null;
export function _setBriefingStatePathForTest(p: string | null): void {
  statePathOverride = p;
}

function statePath(): string {
  return statePathOverride ?? dataPath("briefing-state.json");
}

function loadState(): BriefingState {
  try {
    return JSON.parse(fs.readFileSync(statePath(), "utf8")) as BriefingState;
  } catch {
    return {};
  }
}

function saveState(st: BriefingState): void {
  try {
    writeFileAtomic(statePath(), JSON.stringify(st, null, 2));
  } catch {  }
}

export function getBriefingPrefs(): BriefingPrefs {
  const raw = loadState().prefs ?? {};
  return {
    morningEnabled: raw.morningEnabled !== false,
    eveningEnabled: raw.eveningEnabled !== false,
    voiceSpeakMorning: raw.voiceSpeakMorning === true,
    includeNewsDigest: raw.includeNewsDigest === true,
    newsTopics: Array.isArray(raw.newsTopics) && raw.newsTopics.length
      ? raw.newsTopics.map((x) => String(x).trim().slice(0, 12)).filter(Boolean).slice(0, 5)
      : [...DEFAULT_BRIEFING_PREFS.newsTopics],
  };
}

export function saveBriefingPrefs(patch: Partial<BriefingPrefs>): BriefingPrefs {
  const st = loadState();
  const cur = getBriefingPrefs();
  const next: BriefingPrefs = {
    morningEnabled: typeof patch.morningEnabled === "boolean" ? patch.morningEnabled : cur.morningEnabled,
    eveningEnabled: typeof patch.eveningEnabled === "boolean" ? patch.eveningEnabled : cur.eveningEnabled,
    voiceSpeakMorning: typeof patch.voiceSpeakMorning === "boolean" ? patch.voiceSpeakMorning : cur.voiceSpeakMorning,
    includeNewsDigest: typeof patch.includeNewsDigest === "boolean" ? patch.includeNewsDigest : cur.includeNewsDigest,
    newsTopics: Array.isArray(patch.newsTopics) && patch.newsTopics.length
      ? patch.newsTopics.map((x) => String(x).trim().slice(0, 12)).filter(Boolean).slice(0, 5)
      : cur.newsTopics,
  };
  st.prefs = next;
  saveState(st);
  return next;
}

export function parseRssTitles(xml: string, limit = 3): string[] {
  const out: string[] = [];
  const re = /<(?:item|entry)\b[\s\S]*?<title[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null && out.length < limit) {
    const clean = m[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (clean.length >= 4) out.push(clean.slice(0, 48));
  }
  return out;
}

export async function fetchMorningNewsDigest(
  now = Date.now(),
  fetchFn: typeof fetch = fetch,
): Promise<string[]> {
  const prefs = getBriefingPrefs();
  if (!prefs.includeNewsDigest || privacyOn()) return [];
  const today = appDayKey(now);
  const st = loadState();
  if (st.cachedNewsDay === today && Array.isArray(st.cachedNews) && st.cachedNews.length) {
    return st.cachedNews.slice(0, 2);
  }
  const feeds = [
    "https://36kr.com/feed",
    "https://www.ithome.com/rss/",
  ];
  const collected: string[] = [];
  for (const feedUrl of feeds) {
    if (collected.length >= 2) break;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 4000);
      const r = await fetchFn(feedUrl, { signal: ctrl.signal }).finally(() => clearTimeout(t));
      if (!r.ok) continue;
      const titles = parseRssTitles(await r.text(), 2);
      for (const title of titles) {
        if (collected.length < 2 && !collected.includes(title)) collected.push(title);
      }
    } catch {  }
  }
  if (collected.length) {
    st.cachedNewsDay = today;
    st.cachedNews = collected;
    saveState(st);
  }
  return collected;
}

function weekday1to7(ms: number): number {
  const wd = appParts(ms).weekday;
  return wd === 0 ? 7 : wd;
}

function weatherTip(w: WeatherSnapshot | null): string | null {
  if (!w) return null;
  const range = w.lowC !== undefined && w.highC !== undefined ? `（${w.lowC}~${w.highC}°C）` : "";
  const extra: string[] = [];
  if (w.code === "rain" || w.code === "storm") extra.push("记得带伞");
  else if (w.code === "snow") extra.push("下雪路滑注意保暖");
  if (w.tempC <= 8) extra.push("偏冷多穿点");
  return `${w.label} ${w.tempC}°C${range}${extra.length ? `，${extra.join("、")}` : ""}`;
}

function tomorrowWeatherTip(w: WeatherSnapshot | null): string | null {
  if (!w) return null;
  const hasTomorrow = Boolean(w.tomorrowLabel) || (w.tomorrowLowC !== undefined && w.tomorrowHighC !== undefined);
  if (!hasTomorrow) return null;
  const label = w.tomorrowLabel || w.label;
  const range = w.tomorrowLowC !== undefined && w.tomorrowHighC !== undefined
    ? `${w.tomorrowLowC}~${w.tomorrowHighC}°C`
    : w.tomorrowHighC !== undefined
      ? `最高 ${w.tomorrowHighC}°C`
      : w.tomorrowLowC !== undefined
        ? `最低 ${w.tomorrowLowC}°C`
        : "";
  const extra: string[] = [];
  if (w.tomorrowCode === "rain" || w.tomorrowCode === "storm" || (typeof w.tomorrowRainProbPct === "number" && w.tomorrowRainProbPct >= 55)) {
    extra.push("记得带伞");
  } else if (w.tomorrowCode === "snow") {
    extra.push("下雪路滑注意保暖");
  }
  const refCold = w.tomorrowHighC ?? w.tomorrowLowC;
  if ((typeof refCold === "number" && refCold <= 8) || (typeof w.tomorrowLowC === "number" && w.tomorrowLowC <= 0)) {
    extra.push("偏冷多穿点");
  }
  return `${label}${range ? ` ${range}` : ""}${extra.length ? `，${extra.join("、")}` : ""}`;
}

function trimBriefSlice(text: string, maxLen: number): string {
  const s = String(text || "").trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen).replace(/[（(\[【｜|:：、，,\-–—\s]+$/, "").trim() || s.slice(0, maxLen);
}

function formatBriefTodoLine(t: TodoRow, maxLen = 32): string {
  const cleanWhat = trimBriefSlice(t.what, maxLen);
  const ms = Date.parse(t.dueAt);
  if (!Number.isFinite(ms)) return cleanWhat;
  const when = appMdHm(ms);
  const p = appParts(ms);
  const hm = appHm(ms);
  const startsWithDate = new RegExp(`^(?:20\\d{2}[-/.年]\\s*)?(?:0?${p.month}\\s*[月./-]\\s*0?${p.day}[日号]?|今天|明天|今晚|明早)`).test(cleanWhat);
  const hasClock = /(?:\d{1,2}[:：]\d{2}|\d{1,2}点)/.test(cleanWhat);
  if (startsWithDate && hasClock) return cleanWhat;
  if (startsWithDate) return `${hm} ${cleanWhat}`;
  return `${when} ${cleanWhat}`;
}

export function buildDailyBriefing(
  kind: BriefingKind,
  now = Date.now(),
  deps: BriefingDeps = {},
): DailyBriefing {
  const targetMs = kind === "evening" ? now + 86_400_000 : now;
  const targetDayKey = appDayKey(targetMs);
  const todayKey = appDayKey(now);
  const targetWd = weekday1to7(targetMs);

  const isMocked = deps.timetable !== undefined || deps.openTodos !== undefined;
  const targetHoliday = deps.holiday !== undefined ? deps.holiday : holidayOf(targetDayKey);
  const isHolidayRest = targetHoliday?.kind === "休";
  const termStart = deps.termStart !== undefined ? deps.termStart : (deps.timetable !== undefined ? undefined : currentTermStart());

  const entries = isHolidayRest
    ? []
    : (deps.timetable ?? timetable())
        .filter((e) => e.weekday === targetWd && (!termStart || isEntryActiveOn(e, targetMs, termStart)))
        .sort((a, b) => (a.start ?? "99:99").localeCompare(b.start ?? "99:99"));
  const classes = entries.map((e) => `${e.start ?? "待定"} ${e.course}${e.place ? `（${e.place}）` : ""}`);

  const allTodos = deps.openTodos ?? openTodos(40);
  const todayRemaining = allTodos.filter((t) => {
    if (!t.dueAt) return false;
    const ms = Date.parse(t.dueAt);
    return Number.isFinite(ms) && appDayKey(ms) === todayKey;
  });
  const dayTodos = allTodos.filter((t) => {
    if (!t.dueAt) return false;
    const ms = Date.parse(t.dueAt);
    if (!Number.isFinite(ms)) return false;
    return appDayKey(ms) === targetDayKey;
  });
  const urgentTodos = kind === "evening"
    ? [...todayRemaining, ...dayTodos].slice(0, 4)
    : (dayTodos.length ? dayTodos : allTodos.slice(0, 3)).slice(0, 4);
  const todos = urgentTodos.map((t) => formatBriefTodoLine(t, 32));

  const runs = (deps.runs ?? listSupervisedRuns(15)).filter((r) => r.status === "awaiting_approval");
  const approvals = runs.slice(0, 3).map((r) => `「${r.goal.slice(0, 24)}」待批复放行`);

  const tracked = (deps.turnTracked ?? listTurnTrackedTodos()).slice(0, 3);
  const turnTracked = tracked.map((t) => {
    const ms = Date.parse(t.dueAt);
    return `${t.what.slice(0, 22)}${Number.isFinite(ms) ? `（下轮 ${appMdHm(ms)}）` : ""}`;
  });

  const w = deps.weather !== undefined ? deps.weather : getCachedWeather(now);
  const todayWeatherLine = weatherTip(w);
  const tomorrowWeatherLine = tomorrowWeatherTip(w);
  const weatherLine = kind === "evening" ? (tomorrowWeatherLine ?? todayWeatherLine) : todayWeatherLine;

  const prefs = getBriefingPrefs();
  const stCache = loadState();
  const news = deps.news !== undefined
    ? [...deps.news].slice(0, 2)
    : (kind === "morning" && prefs.includeNewsDigest && stCache.cachedNewsDay === todayKey && Array.isArray(stCache.cachedNews)
      ? stCache.cachedNews.slice(0, 2)
      : []);

  const priv = privacyOn();

  const sleepMinVal = deps.sleepMin !== undefined
    ? deps.sleepMin
    : (!priv && !isMocked && kind === "morning"
      ? (() => {
        try {
          const h = healthSummaryView(now);
          const sleepEndAt = h.lastSleepEndAt ?? 0;
          if (h.lastSleepMin <= 0 || sleepEndAt <= 0) return null;
          const ageMs = now - sleepEndAt;
          const endedToday = appDayKey(sleepEndAt) === todayKey;
          if (!endedToday && (ageMs > 14 * 3_600_000 || ageMs < -3_600_000)) return null;
          return h.lastSleepMin;
        } catch { return null; }
      })()
      : null);
  const sleepNote = typeof sleepMinVal === "number" && sleepMinVal >= 60
    ? (sleepMinVal < 390
      ? `昨晚睡眠约 ${(sleepMinVal / 60).toFixed(1)} 小时（偏短，注意午间小憩）`
      : `昨晚睡眠约 ${(sleepMinVal / 60).toFixed(1)} 小时`)
    : undefined;

  const readyParcelsNum = deps.readyParcelsCount !== undefined
    ? deps.readyParcelsCount
    : (!priv && !isMocked && kind === "morning"
      ? (() => { try { return readyParcels(now).length; } catch { return 0; } })()
      : 0);
  const parcelsNote = readyParcelsNum > 0 ? `驿站有 ${readyParcelsNum} 件待取快递` : undefined;

  const rawCals = deps.calendarEvents !== undefined
    ? deps.calendarEvents
    : (!priv && !isMocked && kind === "morning"
      ? (() => { try { return calendarEntries(now); } catch { return []; } })()
      : []);
  const calendarEvents = rawCals
    .filter((c) => appDayKey(c.start) === targetDayKey)
    .sort((a, b) => a.start - b.start)
    .slice(0, 3)
    .map((c) => `${c.allDay ? "全天" : appHm(c.start)} ${c.title.slice(0, 24)}`);

  const safetyNetCount = deps.safetyNetPendingCount !== undefined
    ? deps.safetyNetPendingCount
    : (!priv && !isMocked && kind === "evening"
      ? (() => { try { return getNightlySafetyNetView(now).pendingCount ?? 0; } catch { return 0; } })()
      : 0);
  const safetyNetNote = safetyNetCount > 0 ? `夜间兜底有 ${safetyNetCount} 条疑似未结事项待核对` : undefined;

  const prepReadyNum = deps.prepReadyCount !== undefined
    ? deps.prepReadyCount
    : (!priv && !isMocked && kind === "evening"
      ? (() => {
        try {
          return autoAdvanceStatusView(now).recent.filter((r) => appDayKey(r.at) === todayKey).length;
        } catch { return 0; }
      })()
      : 0);
  const prepReadyNote = prepReadyNum > 0 ? `今日已为你预备好 ${prepReadyNum} 份待办筹备资料` : undefined;

  const parts: string[] = [];
  if (kind === "morning") {
    if (weatherLine) parts.push(`今天${weatherLine}`);
    if (sleepNote) parts.push(sleepNote);
    if (classes.length) {
      parts.push(`共 ${classes.length} 节课，首节 ${classes[0]}`);
    } else if (isHolidayRest) {
      parts.push(`今天是${targetHoliday?.name || "节假日"}放假，无排课`);
    } else {
      parts.push("今天课表无排课");
    }
    if (calendarEvents.length) {
      parts.push(`日历行程 ${calendarEvents.length} 项：${calendarEvents.slice(0, 2).join("；")}`);
    }
    if (dayTodos.length) {
      parts.push(`今日到期 ${dayTodos.length} 项：${todos.slice(0, 2).join("；")}`);
    } else if (todos.length) {
      parts.push(`近期关注：${todos[0]}`);
    }
    if (parcelsNote) parts.push(parcelsNote);
    if (approvals.length) {
      parts.push(`另有 ${approvals.length} 条受控预案等你批复（回「批复放行」即可处理）`);
    }
    if (news.length) {
      parts.push(`早报速览：${news.join("｜")}`);
    }
  } else {
    if (classes.length) {
      const firstStart = entries[0]?.start ?? "";
      const earlyHint = firstStart && firstStart <= "08:30" ? "⚠️ 明天有早课：" : "明天首节课：";
      parts.push(`${earlyHint}${classes[0]}（全天 ${classes.length} 节）`);
    } else if (isHolidayRest) {
      parts.push(`明天是${targetHoliday?.name || "节假日"}放假，没有排课`);
    } else {
      parts.push("明天没有排课");
    }
    if (todayRemaining.length) {
      parts.push(`今天还剩 ${todayRemaining.length} 项待办未销账：${todayRemaining.slice(0, 2).map((t) => trimBriefSlice(t.what, 20)).join("、")}`);
    } else if (dayTodos.length) {
      const tomorrowLines = dayTodos.slice(0, 2).map((t) => formatBriefTodoLine(t, 24));
      parts.push(`明天安排：${tomorrowLines.join("；")}`);
    } else {
      parts.push("明天暂无待办安排");
    }
    if (safetyNetNote) parts.push(safetyNetNote);
    if (prepReadyNote) parts.push(prepReadyNote);
    if (approvals.length) {
      parts.push(`待批复预案 ${approvals.length} 条`);
    }
    const gentleNote = deps.wellnessNote !== undefined ? deps.wellnessNote : wellnessBriefingHint(now);
    if (gentleNote) {
      parts.push(gentleNote);
    } else if (tomorrowWeatherLine) {
      parts.push(`明日天气 ${tomorrowWeatherLine}`);
    } else if (weatherLine) {
      parts.push(`当前天气 ${weatherLine}`);
    }
  }

  const headline = kind === "morning" ? "早安 · 今日出发简报" : "晚安 · 明日预告与收尾";
  const summary = parts.join("。") + "。";

  return {
    kind,
    dayKey: todayKey,
    generatedAt: now,
    headline,
    summary,
    sections: {
      weather: weatherLine,
      classes,
      todos,
      approvals,
      turnTracked,
      ...(news.length ? { news } : {}),
      ...(sleepNote ? { sleepNote } : {}),
      ...(parcelsNote ? { parcelsNote } : {}),
      ...(calendarEvents.length ? { calendarEvents } : {}),
      ...(safetyNetNote ? { safetyNetNote } : {}),
      ...(prepReadyNote ? { prepReadyNote } : {}),
    },
  };
}

export function pickDueScheduledBriefing(now = Date.now()): BriefingKind | null {
  if (privacyOn()) return null;
  const p = appParts(now);
  const mins = p.hour * 60 + p.minute;
  const today = appDayKey(now);
  const compactDay = today.replace(/-/g, "");
  const st = loadState();
  const prefs = getBriefingPrefs();
  if (prefs.morningEnabled && mins >= 7 * 60 + 30 && mins <= 9 * 60 + 30 && st.lastMorningDay !== today && !briefSent(`brief:${compactDay}:morning`)) {
    return "morning";
  }
  if (prefs.eveningEnabled && mins >= 21 * 60 + 30 && mins <= 23 * 60 && st.lastEveningDay !== today && !briefSent(`brief:${compactDay}:evening`)) {
    return "evening";
  }
  return null;
}

export function markBriefingSent(kind: BriefingKind, now = Date.now()): void {
  const st = loadState();
  const today = appDayKey(now);
  if (kind === "morning") st.lastMorningDay = today;
  else st.lastEveningDay = today;
  saveState(st);
  markBriefSent(`brief:${today.replace(/-/g, "")}:${kind}`);
}

let schedulerStarted = false;
export function startDailyBriefingScheduler(onPush: (b: DailyBriefing) => void): void {
  if (schedulerStarted) return;
  schedulerStarted = true;
  const tick = () => {
    const due = pickDueScheduledBriefing(Date.now());
    if (!due) return;
    void (async () => {
      const news = due === "morning" ? await fetchMorningNewsDigest(Date.now()).catch(() => []) : [];
      const briefing = buildDailyBriefing(due, Date.now(), { ...(news.length ? { news } : {}) });
      markBriefingSent(due);
      try { onPush(briefing); } catch {  }
    })();
  };
  setTimeout(tick, 90_000).unref?.();
  setInterval(tick, 15 * 60_000).unref?.();
}

function readJsonBody(req: http.IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total <= maxBytes) chunks.push(c);
    });
    req.on("end", () => {
      if (total > maxBytes) { resolve({}); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>); }
      catch { resolve({}); }
    });
    req.on("error", () => resolve({}));
  });
}

function sendJson(res: http.ServerResponse, code: number, payload: unknown): void {
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(payload));
}

export async function handleDailyBriefingHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  onPush?: (b: DailyBriefing) => void,
): Promise<boolean> {
  const url = (req.url ?? "").split("?")[0];
  if (!url.startsWith("/api/briefing")) return false;
  if (!isLoopback(req.socket?.remoteAddress)) {
    sendJson(res, 403, { ok: false, error: "loopback only" });
    return true;
  }
  if (req.method === "OPTIONS") { sendJson(res, 204, {}); return true; }
  if (req.method === "GET" && url === "/api/briefing/today") {
    const q = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
    const rawKind = q.get("kind");
    const kind: BriefingKind = rawKind === "evening"
      ? "evening"
      : rawKind === "morning"
        ? "morning"
        : appParts(Date.now()).hour >= 18
          ? "evening"
          : "morning";
    sendJson(res, 200, { ok: true, briefing: buildDailyBriefing(kind) });
    return true;
  }
  if (req.method === "GET" && url === "/api/briefing/prefs") {
    sendJson(res, 200, { ok: true, prefs: getBriefingPrefs() });
    return true;
  }
  if (req.method === "POST" && url === "/api/briefing/prefs") {
    const body = await readJsonBody(req);
    const saved = saveBriefingPrefs({
      ...(typeof body.morningEnabled === "boolean" ? { morningEnabled: body.morningEnabled } : {}),
      ...(typeof body.eveningEnabled === "boolean" ? { eveningEnabled: body.eveningEnabled } : {}),
      ...(typeof body.voiceSpeakMorning === "boolean" ? { voiceSpeakMorning: body.voiceSpeakMorning } : {}),
      ...(typeof body.includeNewsDigest === "boolean" ? { includeNewsDigest: body.includeNewsDigest } : {}),
      ...(Array.isArray(body.newsTopics) ? { newsTopics: body.newsTopics.map(String) } : {}),
    });
    sendJson(res, 200, { ok: true, prefs: saved });
    return true;
  }
  if (req.method === "POST" && url === "/api/briefing/push") {
    const body = await readJsonBody(req);
    const kind: BriefingKind = body.kind === "evening" ? "evening" : body.kind === "morning" ? "morning" : (appParts(Date.now()).hour >= 18 ? "evening" : "morning");
    const news = kind === "morning" ? await fetchMorningNewsDigest(Date.now()).catch(() => []) : [];
    const briefing = buildDailyBriefing(kind, Date.now(), { ...(news.length ? { news } : {}) });
    try { onPush?.(briefing); } catch {  }
    sendJson(res, 200, { ok: true, pushed: true, briefing });
    return true;
  }
  return false;
}
