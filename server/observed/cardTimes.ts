import { mentionsClassEnd, timeSpanAt, PERIOD_SPAN, composeDueAt, dueFromBareClock, findTimeSpan, splitWhen, whenFromTitle } from "../judge/todoJudge";
import { appDayKey, appHm, appMd, appMdHm } from "../timezone";

export type TimeHow = "clock" | "period" | "day" | "clockToday" | "guess";
export const TIME_HOW_LABEL: Record<TimeHow, string> = {
  clock: "日子钟点都有",
  period: "有日子和时段",
  day: "只说了日子",
  clockToday: "只说了钟点（按当天）",
  guess: "只说了钟点，日子按第二天算（猜的）",
};

export interface SourceTime {
  at: number;
  text: string;
  how: TimeHow;
  words: string;
  span?: readonly [string, string];
  titleSays?: string;
}

export function sourceTime(s: { title: string; quote: string; atMs: number }): SourceTime | null {
  if (!s.atMs) return null;
  if (mentionsClassEnd(s.quote)) {
    const bell = timeSpanAt(s.quote, s.atMs);
    const at = Date.parse(bell.at);
    return Number.isFinite(at) ? { at, text: appMdHm(at), how: "clock", words: bell.seg } : null;
  }
  const fromQuote = findTimeSpan(s.quote, s.atMs);
  const seg = fromQuote || whenFromTitle(s.title, [s.quote], s.atMs);
  const inTitle = findTimeSpan(s.title, s.atMs);
  const flat = (x: string) => x.replace(/\s+/g, "");
  const titleSays = fromQuote && inTitle && flat(inTitle) !== flat(fromQuote) ? { titleSays: inTitle } : {};
  if (seg) {
    const w = splitWhen(seg);
    const iso = composeDueAt(w.day, w.time, s.atMs);
    const at = Date.parse(iso);
    if (!Number.isFinite(at)) return null;
    const period = w.time ? PERIOD_SPAN[w.time] : undefined;
    if (!w.time) return { at, text: appMd(at), how: "day", words: seg, ...titleSays };
    if (period) return { at: Date.parse(composeDueAt(w.day, period[0], s.atMs)) || at, text: `${appMd(at)} ${w.time}`, how: "period", words: seg, span: period, ...titleSays };
    return { at, text: appMdHm(at), how: w.day ? "clock" : "clockToday", words: seg, ...titleSays };
  }
  const guess = dueFromBareClock(s.quote, s.atMs, s.atMs);
  if (!guess) return null;
  const at = Date.parse(guess);
  return { at, text: appMdHm(at), how: "guess", words: "" };
}

export function sourceTimeView(s: { title: string; quote: string; atMs: number }): { time?: { text: string; how: string; words: string; titleSays?: string } } {
  const t = sourceTime(s);
  return t ? { time: { text: t.text, how: TIME_HOW_LABEL[t.how], words: t.words, ...(t.titleSays ? { titleSays: t.titleSays } : {}) } } : {};
}
export function cardTimeNotes(sources: readonly { title: string; quote: string; atMs: number }[]): { timeNotes?: string[] } {
  const items = sources.flatMap((s) => { const t = sourceTime(s); return t ? [{ title: s.title, t }] : []; });
  const notes = timeConflicts(items);
  return notes.length ? { timeNotes: notes } : {};
}

export const CLOCK_GAP_MS = 30 * 60_000;
const minutesOf = (hm: string): number => { const [h, m] = hm.split(":").map(Number); return h * 60 + m; };

export function timeConflicts(items: readonly { title: string; t: SourceTime }[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      if (a.t.how === "day" || b.t.how === "day" || appDayKey(a.t.at) !== appDayKey(b.t.at)) continue;
      const clashes = (p: SourceTime, c: SourceTime) => !!p.span && (minutesOf(appHm(c.at)) < minutesOf(p.span[0]) || minutesOf(appHm(c.at)) > minutesOf(p.span[1]));
      let why = "";
      if (a.t.span && b.t.span) continue;
      if (a.t.span || b.t.span) why = clashes(a.t.span ? a.t : b.t, a.t.span ? b.t : a.t) ? "时段和钟点对不上" : "";
      else if (Math.abs(a.t.at - b.t.at) >= CLOCK_GAP_MS) why = "钟点不一样";
      if (why) out.push(`${a.t.text}（${a.title.slice(0, 16)}）vs ${b.t.text}（${b.title.slice(0, 16)}）：${why}，看看是不是同一件小事`);
    }
  }
  return out;
}
