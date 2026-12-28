import { type TimetableEntry, entryAt } from "../schedule/logic";
import { currentTermStart } from "../schedule/store";
import type { SessionRecord } from "./store";
import { appParts } from "../timezone";

export type CourseFrom = "他起的" | "同一时段" | "课表";

export const SLOT_TOLERANCE_MIN = 40;

const weekdayOf = (ms: number) => appParts(ms).weekday;
const minuteOf = (ms: number) => { const d = appParts(ms); return d.hour * 60 + d.minute; };

export function sameSlot(a: Pick<SessionRecord, "kind" | "fromMs">, b: Pick<SessionRecord, "kind" | "fromMs">): boolean {
  return a.kind === b.kind && weekdayOf(a.fromMs) === weekdayOf(b.fromMs) && Math.abs(minuteOf(a.fromMs) - minuteOf(b.fromMs)) <= SLOT_TOLERANCE_MIN;
}

export function courseFromTodo(what: string): string {
  return what
    .replace(/(今天|明天|后天|周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|上午|下午|晚上|早上|中午|\d{1,2}[点:：]\d{0,2}分?|第[一二三四五六七八九十\d]+(节|到第?[一二三四五六七八九十\d]+节)?)/g, "")
    .replace(/^(去|要|得|记得)?上?/, "").replace(/(的)?(课程|课|实验课)$/, "").replace(/[，,。\s]+/g, "").trim().slice(0, 16);
}

const CLASS_TODO = /上课|课程|第[一二三四五六七八九十\d]+节|实验课|[^开]课$|讲座/;

export function autoCourse(
  rec: Pick<SessionRecord, "kind" | "fromMs">,
  others: readonly Pick<SessionRecord, "kind" | "fromMs" | "course" | "courseFrom">[],
  todos: readonly { what: string; dueAt?: string }[],
  entries: readonly TimetableEntry[] = [],
): { course: string; from: CourseFrom } | null {
  if (rec.kind === "上课") { const e = entryAt(entries, rec.fromMs + 25 * 60_000, 15, currentTermStart()); if (e) return { course: e.course, from: "课表" }; }
  const named = others.filter((o) => o.course && o.courseFrom === "他起的" && sameSlot(o, rec)).sort((a, b) => b.fromMs - a.fromMs)[0];
  if (named?.course) return { course: named.course, from: "同一时段" };
  if (rec.kind === "上课") {
    const t = todos.find((x) => {
      const due = x.dueAt ? Date.parse(x.dueAt) : NaN;
      return Number.isFinite(due) && CLASS_TODO.test(x.what) && due >= rec.fromMs - 15 * 60_000 && due <= rec.fromMs + 60 * 60_000;
    });
    const c = t ? courseFromTodo(t.what) : "";
    if (c.length >= 2) return { course: c, from: "课表" };
  }
  return null;
}

export function knownCourses(sessions: readonly Pick<SessionRecord, "course">[]): string[] {
  return [...new Set(sessions.map((s) => s.course?.trim() ?? "").filter((c) => c.length >= 2))];
}

export function courseMentioned(text: string, courses: readonly string[]): string {
  return [...courses].sort((a, b) => b.length - a.length).find((c) => text.includes(c)) ?? "";
}

export function maybeCourse(m: { what: string; quote: string }, s: Pick<SessionRecord, "course">, courses: readonly string[]): string {
  const other = courseMentioned(`${m.what}${m.quote}`, courses.filter((c) => c !== s.course));
  return other || s.course || "";
}
