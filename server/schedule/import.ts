import { ollamaNativeChat } from "../modelRouter";
import { CHAT_MODEL, slotChat } from "../llm";
import { privateViaCloudOn } from "../localModel";
import { privacyOn } from "../privacy";
import { addTodo } from "../todos";
import { readImageJson } from "../vision";
import { SCHEDULE_SYSTEM, type ScheduleEvent, type ScheduleSource, type TimetableEntry, normalizeEntry, normalizeEvent, normalizePeriods, teachingWeekAt } from "./logic";
import { addEntries, currentTermStart, periodTimes, setTermConfig, updateEntryWeeksByCourse } from "./store";
import { appDayKey, appHm, appMdSlash, appParts } from "../timezone";

export interface ImportResult {
  entries: TimetableEntry[];
  events: ScheduleEvent[];
  skipped: string[];
  needTimes: number;
  termUpdated?: string;
  weeksUpdated?: number;
  error?: string;
}

const todayLine = (now: number) => {
  const wd = "日一二三四五六"[appParts(now).weekday];
  return `今天是 ${appDayKey(now)}（周${wd}）。`;
};

export function applyImport(raw: Record<string, unknown>, source: ScheduleSource, now = Date.now(), opts: { events?: boolean } = {}): ImportResult {
  const periods = { ...periodTimes(), ...normalizePeriods(raw.periods) };
  const entries: TimetableEntry[] = [], skipped: string[] = [];
  for (const r of Array.isArray(raw.entries) ? raw.entries : []) {
    const { entry, why } = normalizeEntry((r ?? {}) as Record<string, unknown>, source, now, periods);
    if (entry) entries.push(entry); else if (why) skipped.push(why);
  }
  const events: ScheduleEvent[] = [];
  for (const r of opts.events === false ? [] : Array.isArray(raw.events) ? raw.events : []) {
    const e = normalizeEvent((r ?? {}) as Record<string, unknown>, now);
    if (!e) { const w = String((r as { what?: unknown })?.what ?? "").trim(); if (w) skipped.push(`「${w.slice(0, 16)}」认不出哪天几点（或已经过了）`); continue; }
    const id = addTodo({ what: e.place ? `${e.what}（${e.place}）` : e.what, dueAt: e.dueAt, origin: "extracted", originNote: `从${source}里读的日程`, discharge: "at_time", confidence: null });
    if (id) events.push(e);
  }
  if (entries.length || Object.keys(normalizePeriods(raw.periods)).length) addEntries(entries, normalizePeriods(raw.periods));

  let termUpdated = "";
  const rawTerm = raw.term && typeof raw.term === "object" ? raw.term as { currentWeek?: unknown; termStart?: unknown; termLabel?: unknown } : null;
  if (rawTerm) {
    const cw = Number(rawTerm.currentWeek);
    const ts = String(rawTerm.termStart ?? "").trim();
    const tl = String(rawTerm.termLabel ?? "").trim();
    const termSrc = source === "截图" || source === "照片" || source === "手机截图"
      ? "screenshot"
      : source === "控制台" ? "manual" : "voice";
    const savedTerm = (ts || (Number.isInteger(cw) && cw >= 1 && cw <= 30))
      ? setTermConfig({
          ...(ts ? { termStart: ts } : {}),
          ...(Number.isInteger(cw) && cw >= 1 && cw <= 30 ? { currentWeek: cw } : {}),
          ...(tl ? { termLabel: tl } : {}),
          source: termSrc,
          sourceDetail: ts ? `从${source}读到开学日 ${ts}` : `从${source}读到第 ${cw} 周反推`,
        }, { now })
      : null;
    if (savedTerm) {
      const w = teachingWeekAt(now, savedTerm.termStart);
      termUpdated = `第 1 周周一 ${savedTerm.termStart}${w ? `（本周第 ${w} 周）` : ""}`;
    }
  }

  let weeksUpdated = 0;
  for (const u of Array.isArray(raw.weekUpdates) ? raw.weekUpdates : []) {
    const item = u as { course?: unknown; weeks?: unknown };
    weeksUpdated += updateEntryWeeksByCourse(String(item?.course ?? ""), String(item?.weeks ?? ""));
  }

  const needTimes = entries.filter((e) => !e.start).length;
  console.log(`[课表] 从${source}录入：${entries.length} 节课、${events.length} 个日程${termUpdated ? `、教学周(${termUpdated})` : ""}${weeksUpdated ? `、更新周次 ${weeksUpdated} 条` : ""}${skipped.length ? `；没收 ${skipped.length} 条` : ""}${needTimes ? `；${needTimes} 节只知道第几节` : ""}`);
  return { entries, events, skipped, needTimes, ...(termUpdated ? { termUpdated } : {}), ...(weeksUpdated ? { weeksUpdated } : {}) };
}

export async function importScheduleImage(imageDataUrl: string, source: ScheduleSource = "截图", now = Date.now()): Promise<ImportResult> {
  if (privacyOn()) return { entries: [], events: [], skipped: [], needTimes: 0, error: "隐私模式开着，不看图" };
  try {
    const raw = await readImageJson(imageDataUrl, SCHEDULE_SYSTEM, `${todayLine(now)}这是一张课表或日程的图，把内容读出来。`, { cloud: privateViaCloudOn(), maxTokens: 2000 });
    return applyImport(raw, source, now);
  } catch (e) {
    return { entries: [], events: [], skipped: [], needTimes: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function importScheduleText(text: string, source: ScheduleSource = "语音", now = Date.now()): Promise<ImportResult> {
  const clean = text.trim();
  const pureWeek = /^(?:现在|目前|这周|本周)?(?:是|已经)?第\s*(\d{1,2})\s*周(?:了|啦|呀)?[。！!~]?$/.exec(clean);
  if (pureWeek) {
    return applyImport({ entries: [], periods: [], events: [], term: { currentWeek: Number(pureWeek[1]) } }, source, now, { events: false });
  }
  const pureStart = /^(?:本学期|这学期)?(?:开学)?(?:第[一1]周)?(?:周一)?(?:是|在|从)\s*(\d{4}[-/]\d{1,2}[-/]\d{1,2})(?:开始|开学)?[。！!]?$/.exec(clean);
  if (pureStart) {
    return applyImport({ entries: [], periods: [], events: [], term: { termStart: pureStart[1].replace(/\//g, "-") } }, source, now, { events: false });
  }

  const isWeb = source === "网页";
  const maxInputChars = isWeb ? 11500 : 2000;
  const maxOutTokens = isWeb ? 2600 : 1200;
  const user = `${todayLine(now)}${currentTermStart() ? `（当前已记第1周周一：${currentTermStart()}）` : ""}${isWeb ? "以下是浏览器教务网页课表内容（Markdown 表格已按行/列对齐，请把每一门课的星期、节次/时间、教室、老师、单双周与起止周完整读出来）：\n" : "他说："}${text.slice(0, maxInputChars)}`;
  try {
    let raw = "";
    if (privacyOn()) {
      raw = await ollamaNativeChat({
        slot: "extract",
        localOnly: true,
        format: "json",
        temperature: 0,
        maxTokens: maxOutTokens,
        timeoutMs: 90_000,
        messages: [{ role: "system", content: SCHEDULE_SYSTEM }, { role: "user", content: user }],
      });
    } else {
      const r = await slotChat("extract", { model: CHAT_MODEL, temperature: 0, max_tokens: maxOutTokens, response_format: { type: "json_object" }, messages: [{ role: "system", content: SCHEDULE_SYSTEM }, { role: "user", content: user }] });
      raw = String(r.choices?.[0]?.message?.content ?? "");
    }
    return applyImport(JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1) || "{}") as Record<string, unknown>, source, now, { events: source !== "他说的" && !isWeb });
  } catch (e) {
    return { entries: [], events: [], skipped: [], needTimes: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

const WD = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const entryText = (e: TimetableEntry) => `${WD[e.weekday]} ${e.start ? `${e.start}–${e.end}` : `第${e.periods![0]}${e.periods![1] !== e.periods![0] ? `-${e.periods![1]}` : ""}节`} ${e.course}${e.place ? `（${e.place}）` : ""}`;
const eventText = (e: ScheduleEvent) => `${appMdSlash(Date.parse(e.dueAt))} ${appHm(Date.parse(e.dueAt))} ${e.what}`;

export function importSummary(r: ImportResult): string {
  if (r.error) return `没读成：${r.error}`;
  if (!r.entries.length && !r.events.length && !r.termUpdated && !r.weeksUpdated) {
    return r.skipped.length ? `没记下：${r.skipped.slice(0, 3).join("；")}` : "没从里面认出课或日程。";
  }
  const parts: string[] = [];
  if (r.entries.length) parts.push(`课表记下 ${r.entries.length} 节：${r.entries.slice(0, 8).map(entryText).join("；")}${r.entries.length > 8 ? ` 等` : ""}`);
  if (r.termUpdated) parts.push(`教学周已更新：${r.termUpdated}`);
  if (r.weeksUpdated) parts.push(`已更新 ${r.weeksUpdated} 节课的周次/结课安排`);
  if (r.events.length) parts.push(`${r.events.length} 个日程记进了待办：${r.events.slice(0, 4).map(eventText).join("；")}`);
  if (r.needTimes) parts.push(`有 ${r.needTimes} 节只知道第几节，告诉我每节课几点开始（或发一张作息表）就能对上时间`);
  if (r.skipped.length) parts.push(`没认出：${r.skipped.slice(0, 3).join("；")}`);
  return parts.join("。");
}
