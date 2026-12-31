import type { LocalPicker } from "./LocalJudge";
import type { JudgeChat } from "./JudgeChat";
import { commonLead } from "../todoLead";
import { groundedLead } from "../todoLogic";
import { timetable, periodTimes } from "../schedule/store";
import type { TimetableEntry, PeriodTimes } from "../schedule/logic";
import { appParts, appAtDayKey, appDayKey, appHm } from "../timezone";
import { GATE_ONLY_VERBS, TASK_VERBS, verbGroup } from "./taskLexicon";

export const PERIOD_WORDS = ["凌晨", "早上", "早晨", "清晨", "上午", "中午", "晌午", "下午", "傍晚", "晚上", "夜里", "半夜"] as const;
export type PeriodWord = typeof PERIOD_WORDS[number];
const PERIOD_ALT = PERIOD_WORDS.join("|");
export const MEAL_PERIOD_WORDS = ["早饭", "早餐", "午饭", "午餐", "中饭", "晚饭", "晚餐"] as const;
const MEAL_PERIOD_ALT = MEAL_PERIOD_WORDS.join("|");

const DOT_MD_UNIT = "(?:[\\d.元块万千百亿%％倍米厘米毫米分秒天周月年时小个张份页件条次级楼层室栋座斤克吨升度℃°版折星]|(?:GB|MB|KB|TB|kg|mg|cm|mm|km|ms|px|em|rem|Hz|MHz|GHz)\\b|(?:[mghs])(?![a-zA-Z]))";
const DOT_MD_PAT = `(?<![\\d.vV])(?:1[0-2]|0?[1-9])\\.(?:3[01]|[12]\\d|0?[1-9])(?!${DOT_MD_UNIT})`;

const FUTURE_HINT = new RegExp([
  "明天|后天|大后天|今晚|晚点|待会|等会|一会|回头|过会|过两天|过几天|改天",
  "[一二三四五六七八九十]{1,2}\\s*月\\s*[一二三四五六七八九十]{1,3}\\s*[号日]?\\s*(?:之后|以后|之前|前)",
  "周[一二三四五六日天]|礼拜[一二三四五六日天]|星期[一二三四五六日天]",
  "下周|下个?月|月底|年底",
  "\\d{1,2}\\s*[:：]\\s*\\d{2}",
  "\\d{1,2}\\s*点(半|钟)?",
  "[一二三四五六七八九十]\\s*点(半|钟)?",
  "\\d{1,2}\\s*[月号日]",
  DOT_MD_PAT,
  PERIOD_ALT,
  MEAL_PERIOD_ALT,
  "记得|提醒我|别忘|到时候|截止|deadline|ddl|帮我盯|帮我留意|盯着|盯一下",
].join("|"), "i");

const DO_V = verbGroup([...TASK_VERBS, ...GATE_ONLY_VERBS]);

const ASSIGN_HINT = new RegExp([
  `(你|您|谁)\\s*(?:${DO_V}|看一下)`,
  `(?:你|您|你们)\\s*(?:先|再|就|一会|等下|直接|回头|还|赶快|也得|得)+\\s*(?:${DO_V}|做)`,
  `(?:我们|咱们|我|咱)\\s*(?:再|先|就|来|直接|等下|等会|一会|马上|回头|估计|还|得|要|会|在[\\u4e00-\\u9fa5]{1,3}里)*\\s*${DO_V}`,
  `(?<![申邀聘转出礼])(?:让|叫)\\s*[\\u4e00-\\u9fa5]{1,4}?\\s*(?:重新)?\\s*(?:${DO_V}|开|做)`,
  "(?:他|她|他们|她们)\\s*(?:去|来)\\s*(?:找|问|拿|交|送|办|盖|签)",
  "(?:你|您)\\s*跟\\s*[\\u4e00-\\u9fa5]{1,4}\\s*(?:说|讲|打个招呼)",
  "给我|发我|交给我|放我这|放到我这|拿过来给我|拿回来给我",
  "(?:分|筛|问|核|查|改|弄|整理|统计|确认|登记|联系|排|说|讲|告诉)一下",
  "(?:还要|得|要)\\s*(?:去|把)",
  "帮我|帮个忙|帮忙|麻烦你|麻烦您|劳驾",
  "把.{1,12}(弄|填|交|发|改|写|办|做|整理|安排|准备|签|打印|收|寄|给到|交到|放到|送到|拿到)",
  "^(?:交到|送到|拿到|放到)",
  "记得|别忘|你负责|交给你|归你",
].join("|"), "i");

export function looksLikeAssignment(text: string): boolean {
  return ASSIGN_HINT.test(text.trim());
}

export function mightHaveFutureTodo(text: string): boolean {
  const t = text.trim();
  if (t.length < 4) return false;
  return FUTURE_HINT.test(t) || looksLikeAssignment(t);
}

export const MAX_HORIZON_MS = 90 * 24 * 3600_000;
export const PAST_SLACK_MS = 10 * 60_000;

export interface TodoDraft {
  what: string;
  dueAt: string;
  leadMin: number;
}

export function groundedDueAt(raw: unknown, now: number): string {
  if (typeof raw !== "string" || !raw.trim()) return "";
  const t = Date.parse(raw.trim());
  if (!Number.isFinite(t)) return "";
  if (t < now - PAST_SLACK_MS) return "";
  if (t > now + MAX_HORIZON_MS) return "";
  return new Date(t).toISOString();
}

const WEEKDAY: Record<string, number> = {
  周日: 0, 周天: 0, 星期日: 0, 星期天: 0, sun: 0,
  周一: 1, 星期一: 1, mon: 1, 周二: 2, 星期二: 2, tue: 2, 周三: 3, 星期三: 3, wed: 3,
  周四: 4, 星期四: 4, thu: 4, 周五: 5, 星期五: 5, fri: 5, 周六: 6, 星期六: 6, sat: 6,
};

export function shanghaiToday(now: number): string {
  return appDayKey(now);
}

// tz-ok: pure calendar date arithmetic on UTC midnight
const addDays = (ymd: string, n: number): string =>
  new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

const dowOf = (ymd: string): number => new Date(`${ymd}T00:00:00Z`).getUTCDay();

export function resolveDay(raw: unknown, now: number): string {
  const today = shanghaiToday(now);
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!s || s === "today" || s === "今天" || s === "本日") return today;
  if (s === "tomorrow" || s === "明天" || s === "明日") return addDays(today, 1);
  if (s === "后天" || s === "day_after_tomorrow") return addDays(today, 2);
  if (s === "大后天") return addDays(today, 3);

  const rel = /^\+(\d{1,2})$/.exec(s);
  if (rel) return addDays(today, Number(rel[1]));

  const dow = WEEKDAY[s];
  if (dow !== undefined) {
    const diff = (dow - dowOf(today) + 7) % 7;
    return addDays(today, diff);
  }

  const next = /^(?:下周|下星期|下个?礼拜)([一二三四五六日天])?$/.exec(s);
  if (next) {
    const nextMonday = addDays(today, 7 - ((dowOf(today) + 6) % 7));
    if (!next[1]) return nextMonday;
    const d = WEEKDAY[`周${next[1]}`];
    return addDays(nextMonday, (d + 6) % 7);
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;

  const NUM = "(?:\\d{1,2}|[零一二三四五六七八九十廿卅]{1,3})";
  const YR = "(?:\\d{2,4}|[零一二三四五六七八九]{2,4})";
  const md = new RegExp(`^(?:(${YR})\\s*年\\s*)?(${NUM})\\s*[-/月]\\s*(${NUM})\\s*[号日]?$`).exec(s)
    ?? /^(?:(\d{2,4})\.)?(\d{1,2})\.(\d{1,2})$/.exec(s);
  if (md) {
    const y = md[1] ? cnYear(md[1]) : Number(today.slice(0, 4));
    const mo = cnToNum(md[2]), d = cnToNum(md[3]);
    if (!(y >= 1970 && y <= 2999)) return "";
    if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return "";
    const validThis = d <= daysInMonth(y, mo);
    const ymd = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (!md[1] && (!validThis || ymd < today)) {
      const ny = y + 1;
      if (d <= daysInMonth(ny, mo)) {
        const nextYmd = `${ny}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
        const diffMs = Date.parse(`${nextYmd}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`);
        if (diffMs > 0 && diffMs <= MAX_HORIZON_MS) return nextYmd;
      }
    }
    if (!validThis) return "";
    return ymd;
  }

  const bare = new RegExp(`^(${NUM})\\s*号$`).exec(s);
  if (bare) {
    const d = cnToNum(bare[1]);
    if (!(d >= 1 && d <= 31)) return "";
    const y = Number(today.slice(0, 4)), mo = Number(today.slice(5, 7)), td = Number(today.slice(8, 10));
    let ym = y * 12 + (mo - 1) + (d < td ? 1 : 0);
    for (let i = 0; i < 13; i++, ym++) {
      const yy = Math.floor(ym / 12), mm = (ym % 12) + 1;
      if (d <= daysInMonth(yy, mm)) return `${yy}-${String(mm).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
  }
  return "";
}

export function splitWhen(raw: unknown): { day: string; time: string } {
  const s = (typeof raw === "string" ? raw.trim().replace(/\s+/g, "") : "")
    .replace(/^今晚/, "今天晚上").replace(/^明晚/, "明天晚上")
    .replace(/^今早/, "今天早上").replace(/^明早/, "明天早上");
  if (!s) return { day: "", time: "" };

  const isoLocal = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2})?$/.exec(s);
  if (isoLocal) {
    return { day: isoLocal[1], time: isoLocal[2] };
  }
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s)) {
    const t = Date.parse(s);
    if (Number.isFinite(t)) {
      return { day: appDayKey(t), time: appHm(t) };
    }
  }
  const N = "(?:\\d{1,2}|[零一二三四五六七八九十廿卅]{1,3})";
  const Y = "(?:\\d{2,4}|[零一二三四五六七八九]{2,4})\\s*年\\s*";
  const DAY_HEAD = new RegExp("^(大后天|后天|明天|明日|今天|今日|本日"
    + "|下周[一二三四五六日天]?|下星期[一二三四五六日天]?|下个?礼拜[一二三四五六日天]?|[周星期礼拜]+[一二三四五六日天]"
    + `|\\d{4}-\\d{2}-\\d{2}|(?:${Y})?${N}\\s*[-/月]\\s*${N}\\s*[号日]?|\\d{1,2}\\.\\d{1,2}|${N}\\s*号|\\+\\d{1,2})`);
  const m = DAY_HEAD.exec(s);
  if (!m) return { day: "", time: s };
  const rest = s.slice(m[0].length).replace(DOW_NOTE, "").replace(/^[，,、]+/, "").replace(/^(之前|以前|前|的|那天)/, "");
  return { day: m[0].replace(/^(星期|礼拜)/, "周"), time: rest };
}

const CN_MD = "[零一二三四五六七八九十廿卅]{1,3}";
const YEAR_PAT = "(?:\\d{2,4}|[零一二三四五六七八九]{2,4})\\s*年";
const DAY_PAT = "(?:大?后天|明天|明日|今天|今晚|明晚|今早|明早|下?周[一二三四五六日天]|下?星期[一二三四五六日天]"
  + `|(?:${YEAR_PAT}\\s*)?(?:\\d{1,2}|${CN_MD})\\s*月\\s*(?:\\d{1,2}|${CN_MD})\\s*[号日]`
  + `|${DOT_MD_PAT}`
  + `|(?:(?<![\\d零一二三四五六七八九十廿卅])(?:\\d{1,2}|${CN_MD})\\s*号(?![码线楼床位]))`
  + ")";
const CN_HOUR = "(?:十[一二]?|[一两二三四五六七八九])";
const CN_MIN = "(?:[二三四五]?十[一二三四五六七八九]?|零[一二三四五六七八九])";
const CLOCK_PAT = `(?:(?:${PERIOD_ALT}|晚)?\\s*`
  + `(?:2[0-4]|1\\d|\\d|${CN_HOUR})`
  + `\\s*[点时](?:半|一刻|三刻|\\s*\\d{1,2}\\s*分?|${CN_MIN}\\s*分?)?(?![零一两二三四五六七八九十])`
  + `|(?:(?:${PERIOD_ALT}|晚)\\s*)?(?<!\\d)\\d{1,2}\\s*[:：]\\s*\\d{2})`;
const DOW_NOTE_CORE = "[（(](?:(?:这|本|下)?(?:周|星期|礼拜)[一二三四五六日天]|今天|明天|后天|大后天)[)）]";
const DOW_NOTE_PAT = `(?:${DOW_NOTE_CORE})?`;
const DOW_NOTE = new RegExp(`^${DOW_NOTE_CORE}`);
const PERIOD_PAT = `(?:${PERIOD_ALT}|${MEAL_PERIOD_ALT})(?!\\s*(?:\\d{1,2}\\s*[:：点时]|(?:十[一二]?|[一两二三四五六七八九])\\s*[点时]))`;
const TIME_SPAN = new RegExp(
  `${DAY_PAT}\\s*${DOW_NOTE_PAT}\\s*(?:[，,、]\\s*)?${CLOCK_PAT}|${CLOCK_PAT}|${DAY_PAT}\\s*${DOW_NOTE_PAT}\\s*(?:[，,、]\\s*)?${PERIOD_PAT}|${DAY_PAT}|${PERIOD_PAT}`, "g");
const BARE_PERIOD = new RegExp(`^${PERIOD_PAT}$`);
const DAY_FILLER_CLOCK = new RegExp(`(${DAY_PAT})\\s*(?:[对嗯呃啊哦就是那个的，,、]\\s*){1,4}(?=${CLOCK_PAT})`, "g");

export function findTimeSpan(text: string, now: number): string {
  return timeSpanAt(text, now).seg;
}

const DEADLINE_AFTER = /^(?:之前|以前|前(?![往去来])|截止|截至|为止)/;
const DEADLINE_BEFORE = /(?:截止|截至|最晚|最迟|不晚于)(?:到|至|日期|时间)?[：:为是]?\s*$/;
export const DAY_END = "23:59";

const CLASS_END = /第([两一二三四五六七八九十\d]+)(小?节|门)(?:课)?(?:结束|下课)|下(?:了)?第([两一二三四五六七八九十\d]+)(小?节|门)课|(?:这|那)(?:一)?(?:节|门|堂)课(?:下课|结束)|(?:上午|下午|晚上)(?:的课)?下课|下课(?:前|之前|以前)/;
export function mentionsClassEnd(text: string): boolean { return CLASS_END.test(text); }

export function classEndTime(text: string, now: number, periods: PeriodTimes, entries: readonly TimetableEntry[]): { seg: string; at: string } | null {
  const m = CLASS_END.exec(text);
  if (!m) return null;
  const before = text.slice(0, m.index);
  const day = [...before.matchAll(new RegExp(DAY_PAT, "g"))].pop()?.[0] ?? "";
  const date = resolveDay(day, now);
  const unknown = { seg: m[0], at: "" };
  if (!date || /下次|那天|过几天|上周|上星期|昨天|上次/.test(before) || /(?:后|前)\s*[一二三四五六七八九十半\d]/.test(text.slice(m.index + m[0].length))) return unknown;
  const bareEnd = /^下课(?:前|之前|以前)$/.test(m[0]);
  const explicit = /(上午|早上|下午|晚上)(?:的)?\s*$/.exec(before)?.[1] ?? /^(上午|下午|晚上)/.exec(m[0])?.[1];
  const afternoon = !day && !explicit && appHm(now) >= "12:00" && appHm(now) < "18:00" && !/全天|全日/.test(before);
  const part = explicit ?? (afternoon ? "下午" : "");
  const inPart = (start: string) => !part || (part === "下午" ? start >= "12:00" && start < "18:00" : part === "晚上" ? start >= "18:00" : start < "12:00");
  const ordinal = m[1] ?? m[3];
  const n = ordinal ? cnToNum(ordinal) : 1;
  if (!(n > 0)) return unknown;
  const weekday = appParts(appAtDayKey(date, "12:00")).weekday || 7;
  const blocks = entries.filter(e => e.weekday === weekday && e.start && e.end && inPart(e.start));
  let clock: string | undefined;
  if ((m[2] ?? m[4]) === "小节") {
    const bells = Object.entries(periods).sort(([a],[b]) => Number(a) - Number(b)).map(([,bell]) => bell);
    clock = part ? bells.filter(bell => inPart(bell.start))[n-1]?.end : periods[n]?.end;
  } else {
    const starts = [...new Set(blocks.map(e => e.start!))].sort();
    let start = starts[n-1];
    if ((!ordinal && starts.length > 1) || (bareEnd && !day && !explicit)) {
      const active = blocks.filter(e => date === appDayKey(now) && e.start! <= appHm(now) && appHm(now) < e.end!);
      if (active.length !== 1) return unknown;
      start = active[0].start!;
    }
    const ends = new Set(blocks.filter(e => e.start === start).map(e => e.end!));
    if (ends.size === 1) clock = [...ends][0];
  }
  const at = clock ? appAtDayKey(date, clock) : NaN;
  return Number.isFinite(at) ? { seg: m[0], at: new Date(at).toISOString() } : unknown;
}

const REL_NUM_PAT = "(?:\\d+(?:\\.\\d+)?|半|[一两二三四五六七八九十]{1,3})";
const REL_UNIT_PAT = "(?:小时|钟头|分钟|min|分)";
const REL_AFTER_RE = new RegExp(
  `(?:(?:稍后|待会儿?|一会儿?|大概|大约|约|差不多|预计|再过|过|等)\\s*)?(?:(${REL_NUM_PAT})\\s*(个半|个)?\\s*(${REL_UNIT_PAT})|(一|两|三)刻钟)\\s*(?:左右|前后|多|来)?\\s*(?:以|之)?后`,
);
const REL_LEAD_PASS_RE = new RegExp(
  `(?:再过|过|稍后|待会儿?|一会儿?)\\s*(?:大概|大约|约|差不多)?\\s*(?:(${REL_NUM_PAT})\\s*(个半|个)?\\s*(${REL_UNIT_PAT})|(一|两|三)刻钟)\\s*(?:左右|前后|多)?(?!\\s*(?:前|之前|以前|的|了))`,
);

function parseRelAmount(numStr: string, mod: string | undefined, unit: string): number {
  const isHour = /小时|钟头/.test(unit);
  let base = numStr === "半" ? 0.5 : /^\d/.test(numStr) ? Number(numStr) : cnToNum(numStr);
  if (!Number.isFinite(base) || base <= 0) return 0;
  if (mod === "个半") base += 0.5;
  const mins = isHour ? base * 60 : base;
  return mins >= 1 && mins <= 48 * 60 ? Math.round(mins) : 0;
}

export function relativeDurationAt(text: string, baseMs: number): { seg: string; at: string; minutes: number } | null {
  const s = String(text || "");
  const m = REL_AFTER_RE.exec(s) ?? REL_LEAD_PASS_RE.exec(s);
  if (!m) return null;
  let minutes = 0;
  if (m[4]) {
    const q = m[4] === "一" ? 1 : m[4] === "两" ? 2 : 3;
    minutes = q * 15;
  } else {
    minutes = parseRelAmount(m[1] ?? "", m[2], m[3] ?? "");
  }
  if (!minutes) return null;
  const atMs = baseMs + minutes * 60_000;
  if (!Number.isFinite(atMs)) return null;
  return { seg: m[0].trim(), at: new Date(atMs).toISOString(), minutes };
}

export function timeSpanAt(text: string, now: number): { seg: string; at: string } {
  const text_ = String(text).replace(DAY_FILLER_CLOCK, "$1");
  const bell = CLASS_END.test(text_) ? classEndTime(text_, now, periodTimes(), timetable()) : null;
  const rel = relativeDurationAt(text_, now);
  const hits: { seg: string; at: string; modifier: boolean; bare: boolean; start: number; end: number }[] = [];
  for (const m of text_.matchAll(TIME_SPAN)) {
    const seg = m[0].trim();
    if (!seg) continue;
    const w = splitWhen(seg);
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const after = text_.slice(end).replace(/^\s+/, "");
    const dayEnd = !!w.day && !w.time && (DEADLINE_AFTER.test(after) || DEADLINE_BEFORE.test(text_.slice(0, start)));
    const at = composeDueAt(w.day, dayEnd ? DAY_END : w.time, now);
    if (!at || !groundedDueAt(at, now)) continue;
    hits.push({ seg, at, modifier: after.startsWith("的"), bare: BARE_PERIOD.test(seg), start, end });
  }
  if (bell) {
    const clock = hits.find(h => !h.bare && !h.modifier && /[:：点时]/.test(h.seg));
    return clock ? { seg: clock.seg, at: clock.at } : bell;
  }
  const concreteHits = hits.filter((h) => !h.modifier && !h.bare);
  if (concreteHits.length >= 2) {
    const RESCHED_CONN = /(?:改到|改成|改在|改为|推迟到|延到|延后到|顺延到|挪到|换到|调到|调整到)/;
    for (let i = concreteHits.length - 1; i >= 1; i--) {
      const gap = text_.slice(concreteHits[i - 1].end, concreteHits[i].start);
      if (RESCHED_CONN.test(gap)) {
        return { seg: concreteHits[i].seg, at: concreteHits[i].at };
      }
    }
  }
  const concrete = concreteHits[0];
  if (concrete) return { seg: concrete.seg, at: concrete.at };
  if (rel && groundedDueAt(rel.at, now)) return { seg: rel.seg, at: rel.at };
  const pick = hits.find((h) => !h.modifier) ?? hits[0];
  return { seg: pick?.seg ?? "", at: pick?.at ?? "" };
}

export function dueFromQuote(text: string, saidAt: number, now: number): string {
  const { at } = timeSpanAt(text, saidAt);
  return at ? groundedDueAt(at, now) : "";
}

export function clockWithoutDay(text: string, saidAt: number): string {
  if (CLASS_END.test(text)) return "";
  let clock = "";
  for (const m of text.matchAll(TIME_SPAN)) {
    const w = splitWhen(m[0].trim());
    if (w.day) return "";
    if (!clock && w.time && !PERIOD_SPAN[w.time]) clock = w.time;
  }
  const selected = findTimeSpan(text, saidAt);
  return selected ? splitWhen(selected).time : clock;
}

export function keepsAttendanceTime(what: string, quote: string, oldDue: string, candidate: string): boolean {
  if (!/参加|到场|到达|前往/.test(what) || !/开始|开放|开门|入场时间/.test(quote)) return false;
  if (/改到|改为|改成|提前到|推迟到|延到|换到|到场|参加/.test(quote)) return false;
  const old = Date.parse(oldDue), start = Date.parse(candidate);
  if (!(start < old) || appDayKey(old) !== appDayKey(start)) return false;
  return [...what.matchAll(TIME_SPAN)].some(([span]) => {
    const time = splitWhen(span.trim()).time;
    return !!time && !PERIOD_SPAN[time] && resolveTime(time) === appHm(old);
  });
}

export function clockOnTodoDay(oldDue: string, clock: string, now: number): string {
  const old = Date.parse(oldDue);
  const hm = resolveTime(clock);
  if (!Number.isFinite(old) || !hm) return "";
  const [hour, minute] = hm.split(":").map(Number);
  const span = PERIOD_SPAN[clock];
  const day = appDayKey(old);
  const priorHm = appHm(old);
  if (span && span[0] <= priorHm && priorHm <= span[1] && priorHm !== DEFAULT_HOUR) return oldDue;
  if (span) {
    const startAt = appAtDayKey(day, span[0]);
    if (Number.isFinite(startAt)) {
      const startIso = groundedDueAt(new Date(startAt).toISOString(), now);
      if (startIso) return startIso;
    }
    const endAt = appAtDayKey(day, span[1]);
    return Number.isFinite(endAt) ? groundedDueAt(new Date(endAt).toISOString(), now) : "";
  }
  let target = hm;
  if (hour > 0 && hour < 12 && bareHour(clock)) {
    const prior = appParts(old);
    const distance = prior.hour * 60 + prior.minute - (hour * 60 + minute);
    if (distance > 6 * 60) target = String(hour + 12) + hm.slice(2);
  }
  let at = appAtDayKey(day, target);
  if (Number.isFinite(at) && at < now - PAST_SLACK_MS && hour >= 1 && hour <= 11 && bareHour(clock)) {
    const pmAt = appAtDayKey(day, `${String(hour + 12).padStart(2, "0")}:${String(minute).padStart(2, "0")}`);
    if (Number.isFinite(pmAt)) at = pmAt;
  }
  return Number.isFinite(at) ? groundedDueAt(new Date(at).toISOString(), now) : "";
}

export function dueFromBareClock(text: string, saidAt: number, now: number): string {
  const text_ = String(text).replace(DAY_FILLER_CLOCK, "$1");
  if (CLASS_END.test(text_)) return "";
  let clock = "";
  for (const m of text_.matchAll(TIME_SPAN)) {
    const w = splitWhen(m[0].trim());
    if (w.day) return "";
    if (!clock && w.time && !PERIOD_SPAN[w.time]) clock = w.time;
  }
  if (!clock) return "";
  const sameDay = composeDueAt("", clock, saidAt);
  if (!sameDay || groundedDueAt(sameDay, saidAt)) return "";
  let next = Date.parse(composeDueAt("明天", clock, saidAt));
  if (!Number.isFinite(next)) return "";
  const h = Number(appHm(next).slice(0, 2));
  if (bareHour(clock) && h >= 1 && h <= 6) next += 12 * 3600_000;
  return groundedDueAt(new Date(next).toISOString(), now);
}
export const GUESSED_NEXT_DAY = "（没说哪天，按第二天算的）";

export function quoteDayOnly(text: string, saidAt: number): boolean {
  const seg = findTimeSpan(text, saidAt);
  return !!seg && !splitWhen(seg).time;
}

export function whenFromTitle(title: string, lines: readonly string[], saidAt: number): string {
  const span = findTimeSpan(title, saidAt);
  if (!span) return "";
  const hay = lines.join("").replace(/\s+/g, "")
    .replace(/今晚/g, "今天晚上").replace(/明晚/g, "明天晚上").replace(/今早/g, "今天早上").replace(/明早/g, "明天早上");
  const { day, time } = splitWhen(span);
  const period = PERIOD_WORDS.find((p) => time.startsWith(p)) ?? "";
  const parts = [day, period, time.slice(period.length)].filter(Boolean);
  return parts.length && parts.every((p) => hay.includes(p)) ? span : "";
}

export function dropUnsaidTitleTime(title: string, lines: readonly string[]): string {
  const normColon = (s: string) => s.replace(/\s+/g, "").replace(/：/g, ":");
  const hay = normColon(lines.join(""));
  const haySpans = [...hay.matchAll(TIME_SPAN)].map(([s]) => splitWhen(s.trim()));
  const clockOf = (time: string): string => (time && !PERIOD_SPAN[time] ? resolveTime(time) : "");
  const hayClocks = haySpans.map((w) => clockOf(w.time)).filter(Boolean);
  const sameClock = (a: string, b: string) => Number(a.slice(0, 2)) % 12 === Number(b.slice(0, 2)) % 12 && a.slice(3) === b.slice(3);
  let out = title;
  for (const [raw] of title.matchAll(TIME_SPAN)) {
    const span = raw.trim();
    if (!span || hay.includes(normColon(span))) continue;
    const { day, time } = splitWhen(span);
    const clock = clockOf(time);
    if (!clock) { if (haySpans.length) continue; }
    else if (hayClocks.some((c) => sameClock(c, clock))) continue;
    const keep = clock && day && haySpans.length ? day : "";
    out = out.replace(raw, keep);
  }
  if (out === title) return title;
  return out
    .replace(/[（(]\s*[-–—~～至]?\s*[）)]/g, "")
    .replace(/([，,、：:；;\s])\s*[-–—~～至]+\s*(?=[，,、：:；;\s]|[\u4e00-\u9fff]|$)/g, "$1")
    .replace(/^\s*[-–—~～至]+\s*|\s*[-–—~～至]+\s*$/g, "")
    .replace(/^[\s，,、：:]+|[\s，,、：:]+$/g, "")
    .replace(/[，,]{2,}/g, "，")
    .replace(/\s{2,}/g, " ")
    .trim() || title;
}

const SHIFT_RE = /(往后推|往后挪|往后延|向后推|推迟|推后|延迟|延后|顺延|提前|往前挪|往前提)\s*了?\s*([0-9]+(?:\.[0-9]+)?|半|[零一两二三四五六七八九十]{1,3})\s*(个半|个)?\s*(H|h|小时|钟头|分钟|min|分)/;
export function shiftedWhen(title: string, quote: string, lines: readonly string[]): { when: string; what: string } | null {
  const flat = (s: string) => s.replace(/\s+/g, "");
  const clockOf = (time: string): string => (time && !PERIOD_SPAN[time] ? resolveTime(time) : "");
  const sameClock = (a: string, b: string) => Number(a.slice(0, 2)) % 12 === Number(b.slice(0, 2)) % 12 && a.slice(3) === b.slice(3);
  const shiftAfter = (i: number): number => {
    const after = lines.slice(i + 1).map((l) => l.replace(/^[^：:]{1,24}[：:]/, "")).join("").replace(/\s+/g, "");
    const m = SHIFT_RE.exec(after);
    if (!m) return 0;
    const n = m[2] === "半" ? 0.5 : /^[0-9.]+$/.test(m[2]) ? Number(m[2]) : cnToNum(m[2]);
    const hours = /H|h|小时|钟头/.test(m[4]);
    const mins = Math.round((n + (m[3] === "个半" ? 0.5 : 0)) * (hours ? 60 : 1)) * (/提前|往前/.test(m[1]) ? -1 : 1);
    return Number.isFinite(mins) && Math.abs(mins) <= 6 * 60 ? mins : 0;
  };
  const plus = (clock: string, mins: number, keepBare = false): string => {
    const [h, mi] = clock.split(":").map(Number);
    const total = h * 60 + mi + mins;
    if (total < 0 || total >= 24 * 60) return "";
    const nh = Math.floor(total / 60);
    const nm = String(total % 60).padStart(2, "0");
    const hStr = keepBare && nh >= 1 && nh <= 11 ? String(nh) : String(nh).padStart(2, "0");
    return `${hStr}:${nm}`;
  };
  const said: { clock: string; to: string; bare: boolean }[] = [];
  lines.forEach((ln, i) => {
    for (const [s] of flat(ln).matchAll(TIME_SPAN)) {
      const timePart = splitWhen(s.trim()).time;
      const c = clockOf(timePart);
      const d = c ? shiftAfter(i) : 0;
      const isBare = bareHour(timePart);
      const to = d ? plus(c, d, isBare) : "";
      if (to) said.push({ clock: c, to, bare: isBare });
    }
  });
  if (!said.length) return null;
  for (const host of [quote, title]) {
    for (const [raw] of host.matchAll(TIME_SPAN)) {
      const w = splitWhen(raw.trim());
      const clock = clockOf(w.time);
      if (!clock) continue;
      const hit = said.find((x) => sameClock(x.clock, clock) || sameClock(x.to, clock));
      if (!hit) continue;
      const toClock = hit.bare && !bareHour(w.time) && Number(clock.slice(0, 2)) >= 12 && Number(hit.to.split(":")[0]) < 12
        ? `${Number(hit.to.split(":")[0]) + 12}:${hit.to.split(":")[1]}`
        : hit.to;
      const when = `${w.day}${toClock}`;
      const what = host === title ? title.replace(raw, raw.match(/^\s*/)![0] + when) : title;
      return { when, what };
    }
  }
  return null;
}

export const DEFAULT_HOUR = "09:00";

const CN_NUM: Record<string, number> = {
  零: 0, 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
  十一: 11, 十二: 12, 廿: 20,
};

export function cnToNum(raw: string): number {
  const s = String(raw).trim();
  if (/^\d+$/.test(s)) return Number(s);
  if (CN_NUM[s] !== undefined) return CN_NUM[s];
  const ten = /^([廿卅])([一二三四五六七八九])?$/.exec(s);
  if (ten) return (ten[1] === "廿" ? 20 : 30) + (ten[2] ? CN_NUM[ten[2]] : 0);
  const cn = /^([二三四五])?十([一二三四五六七八九])?$/.exec(s);
  if (cn) return (cn[1] ? CN_NUM[cn[1]] : 1) * 10 + (cn[2] ? CN_NUM[cn[2]] : 0);
  return Number.NaN;
}

const daysInMonth = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();

export function cnYear(raw: string): number {
  const s = String(raw).trim();
  const d = /^\d+$/.test(s)
    ? s
    : [...s].map((c) => (CN_NUM[c] !== undefined && CN_NUM[c] < 10 ? String(CN_NUM[c]) : "?")).join("");
  if (d.length === 2) return 2000 + Number(d);
  if (d.length === 4) return Number(d);
  return Number.NaN;
}

export const PERIOD_SPAN: Record<string, readonly [string, string]> = {
  凌晨: ["04:00", "06:00"],
  早上: ["07:00", "09:00"], 早晨: ["07:00", "09:00"], 清晨: ["06:00", "08:00"],
  早饭: ["07:30", "09:00"], 早餐: ["07:30", "09:00"],
  上午: ["09:00", "12:00"],
  中午: ["11:30", "13:30"], 晌午: ["11:30", "13:30"],
  午饭: ["11:30", "13:30"], 午餐: ["11:30", "13:30"], 中饭: ["11:30", "13:30"],
  下午: ["14:00", "18:00"],
  傍晚: ["17:00", "19:00"],
  晚饭: ["17:30", "20:00"], 晚餐: ["17:30", "20:00"],
  晚上: ["19:00", "22:00"], 夜里: ["20:00", "23:00"],
  半夜: ["23:00", "23:59"],
} satisfies Record<PeriodWord | typeof MEAL_PERIOD_WORDS[number], readonly [string, string]>;

const PERIOD: Record<string, "am" | "noon" | "pm"> = {
  凌晨: "am", 早上: "am", 早晨: "am", 清晨: "am", 上午: "am",
  中午: "noon", 晌午: "noon",
  下午: "pm", 傍晚: "pm", 晚上: "pm", 夜里: "pm", 半夜: "pm", 晚: "pm",
} satisfies Record<PeriodWord | "晚", "am" | "noon" | "pm">;

export function resolveTime(raw: unknown): string {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return DEFAULT_HOUR;

  const hm = (h: number, min: number): string =>
    h >= 0 && h <= 23 && min >= 0 && min <= 59
      ? `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}` : "";

  if (PERIOD_SPAN[s]) return PERIOD_SPAN[s][0];

  const digits = /^(?:(凌晨|早上|早晨|清晨|上午|中午|晌午|下午|傍晚|晚上|夜里|半夜|晚)\s*)?(\d{1,2})\s*[:：.]\s*(\d{1,2})$/.exec(s);
  if (digits) {
    let dh = Number(digits[2]);
    const dp = digits[1] ? PERIOD[digits[1]] : undefined;
    if ((dp === "pm" || dp === "noon") && dh < 12) dh += 12;
    return hm(dh, Number(digits[3]));
  }

  const m = /^(凌晨|早上|早晨|清晨|上午|中午|晌午|下午|傍晚|晚上|夜里|半夜|晚)?\s*([0-9]{1,2}|[零一两二三四五六七八九十]{1,3})\s*[点时]?\s*(半|一刻|三刻|[0-9]{1,2}\s*分?|(?:[二三四五]?十[一二三四五六七八九]?|零[一二三四五六七八九])\s*分?|[零一两二三四五六七八九十]{1,3}\s*分)?$/.exec(s);
  if (!m) return "";

  const num = cnToNum;
  let h = num(m[2]);
  if (!Number.isFinite(h)) return "";

  const tail = (m[3] ?? "").replace(/\s|分/g, "");
  const min = tail === "" ? 0 : tail === "半" ? 30 : tail === "一刻" ? 15 : tail === "三刻" ? 45 : num(tail);
  if (!Number.isFinite(min)) return "";

  if (h === 24 && min === 0) return "23:59";

  const p = m[1] ? PERIOD[m[1]] : undefined;
  if (p === "pm" && h < 12) h += 12;
  else if (p === "noon" && h < 12) h += 12;
  else if (p === "am" && h === 12) h = 0;
  return hm(h, min);
}

export function bareHour(raw: unknown): boolean {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return false;
  if (new RegExp(`^(?:${PERIOD_ALT}|晚)`).test(s)) return false;
  const colon = /^(\d{1,2})\s*[:：.]\s*\d{1,2}$/.exec(s);
  if (colon) {
    const hStr = colon[1];
    const h = Number(hStr);
    if (hStr.startsWith("0") || h === 0 || h >= 12) return false;
    return true;
  }
  return true;
}

export function composeDueAt(day: unknown, time: unknown, now: number): string {
  const ymd = resolveDay(day, now);
  const hm = resolveTime(time);
  if (!ymd || !hm) return "";
  const t = appAtDayKey(ymd, hm);
  if (!Number.isFinite(t)) return "";
  const period = typeof time === "string" ? PERIOD_SPAN[time.trim()] : undefined;
  if (period && t < now - PAST_SLACK_MS) {
    const end = appAtDayKey(ymd, period[1]);
    if (Number.isFinite(end) && end > now) return new Date(end).toISOString();
  }
  if (t < now - PAST_SLACK_MS && bareHour(time) && Number(hm.slice(0, 2)) < 12) {
    const pm = t + 12 * 3600_000;
    if (pm >= now - PAST_SLACK_MS) return new Date(pm).toISOString();
  }
  return new Date(t).toISOString();
}

export function whatOverlap(what: string, text: string): number {
  const cn = "零一二三四五六七八九";
  const chars = (s: string) => [...new Set(s.replace(/[0-9]/g, (d) => cn[Number(d)]).match(/[一-龥A-Za-z]/g) ?? [])];
  const w = chars(what);
  if (!w.length) return 1;
  const t = new Set(chars(text));
  return w.filter((c) => t.has(c)).length / w.length;
}
export const WHAT_MIN_OVERLAP = 0.3;

export function cleanWhat(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const s = raw.trim().replace(/^["'「『]|["'」』]$/g, "").trim();
  if (s.length < 2 || s.length > 40) return "";
  return s;
}

const HAS_SYS = `你在帮一个桌面虚拟伙伴判一件事：主人刚对它说的这句话里，有没有一件【他将来要做的事】。
只回一个词。

YES —— 话里提到了一件**还没做、要去做**的具体事，**有没有说时间都算**
· 「下午三点去会议室开会」「明天要交报告」「记得提醒我五点吃药」
· 「周五之前得把这个弄完」「等会我去拿个快递」「记得给王老师发个信息」
· **他只是陈述"有这么一件事"，没说自己要干嘛，照样算**：
  「明天上午十点的航班要登机」「下午两点半有个线上面试」「后天早上九点体检」
  ——只要那件事需要他到场、参加、或者动手，就是 YES。

NO —— 其余全部
· 已经做完的（「刚开完会」「昨天交了」）
· 正在做的（「我在改代码」）
· 没有具体要做的事，只是提到时间（「今天天气不错」「下午好热」）
· 没着落的愿望（「以后想学学画画」「哪天去趟西藏」）
· **叫你（这个虚拟伙伴）现在就去办的事**：「帮我查一下明天天气」「打开网易云」「你搜一下这个」
  ——那是在使唤你，你当场就办了，不用记。（「帮我记一下…」「到时候提醒我…」不在此列，那是 YES）
· **他在跟你聊你的事，不是他自己要做的事**
· **纯吐槽、感叹、议论别人或转述别人的安排**（如「十点了还要加班真惨」「他明天还得早起」「听说下周要出差」）——没有明确指向主人本人要去做、也没叫你「提醒我/帮我记」的，一律 NO
· **熟人打趣、损友互坑/恶搞拆台、夸张反讽或玩笑话**（如「明天去抢银行」「我帮你给老师发消息说你旷课」「转一份收费五百」），就算带「我帮你」「明天」，明显不是真要办的事，一律 NO

只回 YES 或 NO，别的都不要。`;

const HAS_SYS_AMBIENT = `你在帮一个随身的虚拟伙伴判一件事：下面是它从主人身上的录音里听到的一小段话。
说话的可能是主人，也可能是他身边的别人。这是语音自动转的文字，**错字多、常常只有半句**，这很正常。

这段话里，有没有人**要去做、答应去做、或者让别人去做**一件事？
只回一个词。

YES —— 能看出有这么一件还没做的事，哪怕句子不完整、有错字
· 让别人做：「你帮我把快递拿上来」「你把合同扫描一份发我」「让小陈下午过来一趟」「你跟财务说一声」
· 自己答应做：「我待会儿把链接发你」「行，我改完再给你」「我去问问看」「这个我来订」
· 定下来的安排：「明天上午九点开会」「周五之前交上来」「下周找个时间聊聊」

NO —— 看不出有要做的事
· 已经做完的、正在做的、在描述情况的
· 转述别人过去的事或别人自己的打算（「他说明天要去打工」）
· 闲聊、议论、问问题、客套话（「好的好的」「没问题」）
· 熟人之间的打趣、损友互坑/恶搞玩笑或明显反讽（「我帮你跟老板说你翘班」「明天把电脑砸了」）

只回 YES 或 NO，别的都不要。`;

export type TodoHeard = "to_pet" | "ambient";

export const HAS_PROMPTS: Readonly<Record<TodoHeard, string>> = { to_pet: HAS_SYS, ambient: HAS_SYS_AMBIENT };

const PICK_OPTIONS = ["YES", "NO"] as const;

function leadOfDraft(raw: unknown, what: string): number {
  const blank = raw === undefined || raw === null || (typeof raw === "string" && !raw.trim()) || !Number.isFinite(Number(raw));
  return blank ? groundedLead(commonLead(what) ?? "") : groundedLead(raw);
}

const DRAFT_SYS = (nowText: string, situation: string, withNear = false) =>
  `你在帮一个桌面虚拟伙伴把主人话里的【将来要做的事】抠出来，并估计该**提前多久提醒他**。
只输出一行 JSON。

{"what":"要做什么","when":"他说的时间，原话抄过来","lead":提前几分钟}

**现在是 ${nowText}。**

照着这个样子填：
  他说「明天上午十点的航班要登机」→ {"what":"赶航班","when":"明天上午十点","lead":180}
  他说「下午三点去会议室开会」　　→ {"what":"去会议室开会","when":"下午三点","lead":25}
  他说「周五之前得把报告交了」　　→ {"what":"交报告","when":"周五","lead":60}
  他说「记得晚上八点吃药」　　　　→ {"what":"吃药","when":"晚上八点","lead":10}
  他说「等会通知一下他们」　　　　→ {"what":"通知他们","when":"等会","lead":0}

⚠ **what 只能用${withNear ? "他这句话和「前面刚聊过」" : "他这句话"}里出现过的词**，上面例子里的词一个都不许搬过来。
  ${withNear ? "这句话和前面都" : "这句话里"}看不出要做什么，what 就留空字符串，别拿例子凑一个。

- what：简短一句，**别带时间词**（时间已经在 day/time 里了）。例：「去会议室开会」「交报告」
  ⚠ **只写他这句话里真说了的那件事**，别换成别的、也别自己补细节。
- when：**把他说时间的那几个字原样抄过来就行**，
  **不要换算成日期、也不要换成 24 小时制**——那些都有别的程序来做。
  「明天上午十点」「晚上八点」「后天早上九点」「周五」「下周三下午两点半」「15:30」都照抄。
  · 他没提时间 → 留空字符串
- **拿不准就留空，绝不要猜一个。**${situation ? `

参考（**只用来估下面的 lead**）：他这会儿在${situation}。
⚠ 这句是背景，**绝不能写进 what** —— what 只能是他刚说的那件事。` : ""}
lead（提前几分钟）怎么估 —— 把这三样算进去：
  ① **路上要多久**：就在手边/同一栋楼 ≈ 0；要出门跨城 ≈ 按真实通勤算
  ② **要不要准备**：带材料、换衣服、值机安检，都得算上
  ③ **晚了有多大代价**：错过了还能补 → 给短些；错过就没了（航班、考试）→ 给宽些
例（只当标尺，别照抄）：
  · 「下午三点去会议室开会」→ 走几步 + 理一下材料 → lead 20~30
  · 「晚上八点记得吃药」→ 人就在跟前 → lead 5~10
  · 「明天上午十点的航班」→ 去机场的路 + 安检 + 早到 → lead 120~180
- **不确定就往宽了给**：早说一句只是啰嗦，晚说一句就误事了。
- lead 是个整数分钟，0 到 240 之间。
- 只输出那一行 JSON，别解释。`;

function envThreshold(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}

export const EXTRACT_MIN_CONFIDENCE = envThreshold("PARTITA_EXTRACT_MIN_CONFIDENCE", 0.56, 0, 0.99);

export interface TodoExtractResult {
  draft: TodoDraft | null;
  confidence: number | null;
  has: "YES" | "NO" | null;
  verdict: TodoVerdict;
  why: string;
}

export type TodoVerdict = "record" | "ask" | "skip";

export const AMBIENT_RECORD_MIN = 0.7;
export const AMBIENT_ASK_MIN = 0.5;

const SELF_SUBJECT_RE = /(?<![给向跟对帮替找问和同为叫让请])(?:我们|咱们|我|咱)(?!操|靠|草|擦|勒个|去[啊呀吧]|的[妈天哪]|日)/;

export function hasExplicitSelfSubject(text: string): boolean {
  return SELF_SUBJECT_RE.test(String(text).replace(/\s+/g, ""));
}

export function shouldDeferAmbientVoiceTodo(input: {
  text: string;
  ambientVoice: boolean;
  asked: boolean;
  confidence: number | null;
}): { defer: boolean; why: string } {
  if (!input.ambientVoice || input.asked) return { defer: false, why: "" };
  if (!hasExplicitSelfSubject(input.text)) {
    return { defer: true, why: "一直听未点名且没明说「我」，先进待确认清单，不直接记" };
  }
  if (input.confidence !== null && input.confidence < AMBIENT_RECORD_MIN) {
    return { defer: true, why: `一直听把握偏低（${input.confidence.toFixed(2)} < ${AMBIENT_RECORD_MIN}），先进待确认清单` };
  }
  return { defer: false, why: "" };
}

export function needsContext(text: string): boolean {
  const t = text.replace(/\s+/g, "");
  return t.length <= 8 || /^(那|这|就|对|嗯|好|行)/.test(t) || /这个|那个|这件|那件|这事|那事|它|上面|刚才|刚说|前面/.test(t);
}

export function withContext(text: string, context: readonly string[]): string {
  return `前面刚聊过（只当上文）：\n${context.map((l) => `  ${l}`).join("\n")}\n\n他刚说的这句：${text}`;
}

export const CONTEXT_RULE = `

给了「前面刚聊过」时：他这句话里的这、那、它，或者只说了时间没说事，可以从前面找到指的是什么。但判断的还是【他刚说的这句】：这句没接着说的事不算，前面已经办完的不算。指的事在前面时，what 用前面的词把它写全，不留空。`;

export function makeTodoExtractor(
  picker: LocalPicker,
  chat: JudgeChat,
  nowText: () => string,
  situation: () => string = () => "",
  heard: TodoHeard = "to_pet",
) {
  const ambient = heard === "ambient";
  const verdictOf = (confidence: number | null): TodoVerdict => {
    if (!ambient) return "record";
    if (confidence === null) return "ask";
    if (confidence >= AMBIENT_RECORD_MIN) return "record";
    return confidence >= AMBIENT_ASK_MIN ? "ask" : "skip";
  };
  const rawWhat = (t: string) => t.replace(/\s+/g, "").slice(0, 40);
  return async function extractTodo(text: string, now = Date.now(), context: readonly string[] = []): Promise<TodoExtractResult> {
    if (!mightHaveFutureTodo(text)) return { draft: null, confidence: null, has: null, verdict: "skip", why: "没有将来时间的影子（零模型前置）" };
    try {
      const near = needsContext(text) ? context : [];
      const asked = near.length ? withContext(text, near) : text;
      const contextRule = near.length ? CONTEXT_RULE : "";
      const system = (ambient ? HAS_SYS_AMBIENT : HAS_SYS) + contextRule;
      const got = await picker({ system, user: asked, options: PICK_OPTIONS, fallback: "NO" });
      if (got.best !== "YES") {
        return { draft: null, confidence: got.confidence, has: "NO", verdict: "skip", why: `判了没有将来要做的事（把握 ${got.confidence?.toFixed(2) ?? "不知道"}${near.length ? `，带了上文 ${near.length} 句` : ""}）` };
      }
      const raw = await chat({
        maxTokens: 160, temperature: 0, json: true,
        system: DRAFT_SYS(nowText(), situation(), near.length > 0) + contextRule, user: asked,
      });
      const j = JSON.parse(raw.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim()) as Record<string, unknown>;
      const what = cleanWhat(j.what);
      const span = timeSpanAt(text, now);
      const bySelf = span.seg;
      const squash = (s: unknown) => String(s ?? "").replace(/\s+/g, "");
      const copied = squash(j.when) && squash(text).includes(squash(j.when)) ? String(j.when) : "";
      const said = String(bySelf || copied).trim();
      const w = splitWhen(said);
      const composed = bySelf ? span.at : said ? composeDueAt(w.day, w.time, now) : "";
      const dueAt = groundedDueAt(composed, now);
      if (!dueAt && composed) {
        return { draft: null, confidence: got.confidence, has: "YES", verdict: "skip", why: "时间核不过（已过去/远到离谱）—— 宁可漏也不替他编日程" };
      }
      if (!what || whatOverlap(what, near.length ? `${text}\n${near.join("\n")}` : text) < WHAT_MIN_OVERLAP) {
        const why = what ? `「${what}」跟原话对不上，多半是照着例子编的` : "抠不出像样的「做什么」";
        if (!ambient) return { draft: null, confidence: got.confidence, has: "YES", verdict: "skip", why };
        return {
          draft: { what: rawWhat(text), dueAt, leadMin: leadOfDraft(j.lead, rawWhat(text)) },
          confidence: got.confidence, has: "YES", verdict: "ask", why: `${why} —— 改成问主人，「做什么」用原话`,
        };
      }
      if (got.confidence !== null && got.confidence <= EXTRACT_MIN_CONFIDENCE) {
        return { draft: null, confidence: got.confidence, has: "YES", verdict: "skip", why: `把握 ${got.confidence.toFixed(2)} 没过创建门槛（${EXTRACT_MIN_CONFIDENCE}）` };
      }
      const verdict = verdictOf(got.confidence);
      return {
        draft: verdict === "skip" ? null : { what, dueAt, leadMin: leadOfDraft(j.lead, what) },
        confidence: got.confidence, has: "YES", verdict,
        why: verdict === "ask" ? `把握 ${got.confidence?.toFixed(2) ?? "不知道"}，拿不准 —— 问主人` : "",
      };
    } catch (e) {
      return { draft: null, confidence: null, has: null, verdict: "skip", why: `抽取出错：${e instanceof Error ? e.message : String(e)}` };
    }
  };
}
