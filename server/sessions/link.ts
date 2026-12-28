import { cjkBigrams } from "../screenrec/logic";
import { courseMentioned, knownCourses, maybeCourse } from "./course";
import { strongMaybe, type MaybeItem } from "./logic";
import type { SessionRecord } from "./store";
import { appAddDays, appDayKeyToMs, getAppTimeZone } from "../timezone";

const MENTION = /课|会议|开会|会上|散会|汇报|展示|上台|ppt|幻灯片|文稿|讲稿|演讲|总结|笔记|老师|讲了|讲的|说了什么|作业|答辩/i;
const GENERIC = /课|会议|开会|会上|散会|ppt|幻灯片|文稿|讲稿|总结|笔记|老师|讲了|讲的|说了什么|帮我|做个|做一个/gi;
const MAKE = /汇报|展示|上台|ppt|幻灯片|文稿|讲稿|演讲|答辩/i;

const DAY = 86_400_000;
const dayOf = (ms: number) => new Date(ms).toLocaleDateString("en-CA", { timeZone: getAppTimeZone() });

export function timeWindow(text: string, now: number): { from: number; to: number } | null {
  if (/刚才|刚刚|刚上完|刚开完|刚下课|刚散会/.test(text)) return { from: now - 3 * 3600_000, to: now };
  const day = (offset: number) => { const d = dayOf(now - offset * DAY); const s = appDayKeyToMs(d); return { from: s, to: appAddDays(s, 1) }; };
  if (/今天|今早|今天上午|今天下午/.test(text)) return day(0);
  if (/昨天/.test(text)) return day(1);
  if (/前天/.test(text)) return day(2);
  if (/上周|上星期|上礼拜/.test(text)) return { from: now - 14 * DAY, to: now - 2 * DAY };
  if (/这周|这星期|本周/.test(text)) return { from: now - 7 * DAY, to: now };
  return null;
}

function coverIn(text: string, corpus: string, stripMention = true): number {
  const b = [...new Set(cjkBigrams(stripMention ? text.replace(GENERIC, " ") : text))];
  if (!b.length) return 0;
  return b.filter((g) => corpus.includes(g)).length / b.length;
}

export function findSession(text: string, sessions: readonly SessionRecord[], now: number): SessionRecord | null {
  if (!MENTION.test(text)) return null;
  const win = timeWindow(text, now);
  const wantClass = /课|老师|作业/.test(text), wantMeeting = /会议|开会|会上|散会/.test(text);
  let best: { s: SessionRecord; score: number } | null = null;
  for (const s of sessions) {
    if (s.status !== "好了" || !s.summary || s.blocked) continue;
    if (now - s.toMs > 30 * DAY) continue;
    if (win && (s.toMs < win.from || s.toMs > win.to)) continue;
    if ((wantClass && !wantMeeting && s.kind !== "上课") || (wantMeeting && !wantClass && s.kind !== "开会")) continue;
    const corpus = [s.summary.topic, ...s.summary.outline, ...s.summary.maybe.map((m) => `${m.what}${m.quote}`)].join("\n");
    let score = (win ? 2 : 0) + (wantClass || wantMeeting ? 1 : 0) + 3 * coverIn(text, corpus);
    if (MAKE.test(text) && s.summary.maybe.some(strongMaybe)) score += 1.5;
    if (now - s.toMs < 7 * DAY) score += 1;
    if (!best || score > best.score || (score === best.score && s.toMs > best.s.toMs)) best = { s, score };
  }
  return best && best.score >= 2 ? best.s : null;
}

const when = (s: SessionRecord) => {
  const f = (ms: number, o: Intl.DateTimeFormatOptions) => new Date(ms).toLocaleString("zh-CN", { timeZone: getAppTimeZone(), hour12: false, ...o });
  return `${f(s.fromMs, { month: "numeric", day: "numeric" })} ${f(s.fromMs, { hour: "2-digit", minute: "2-digit" })}–${f(s.toMs, { hour: "2-digit", minute: "2-digit" })}`;
};
const hm = (ms: number) => new Date(ms).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: getAppTimeZone() });
const md = (ms: number) => new Date(ms).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric", timeZone: getAppTimeZone() });
const maybeLine = (m: MaybeItem) => `「${m.what}」（原话：「${m.quote.slice(0, 50)}」${m.atMs ? `，${hm(m.atMs)}` : ""}）`;
const nameOf = (s: SessionRecord) => (s.course ? `「${s.course}」` : "") + (s.kind === "上课" ? "课" : "会");
const usable = (s: SessionRecord, now: number) => s.status === "好了" && !!s.summary && !s.blocked && now - s.toMs <= 90 * DAY;

export function sessionBlock(s: SessionRecord, courses: readonly string[] = []): string {
  const sum = s.summary!;
  return [
    `${when(s)} ${nameOf(s)}${sum.topic ? `：讲的是「${sum.topic}」` : ""}`,
    ...(sum.outline.length ? ["提纲：", ...sum.outline.map((o, i) => `${i + 1}. ${o}`)] : []),
    ...(sum.maybe.length ? ["当时提到、还没定下来的事：", ...sum.maybe.map((m) => {
      const c = maybeCourse(m, s, courses);
      return `- ${maybeLine(m)}${c && c !== s.course ? `（说的是「${c}」那门课）` : ""}`;
    })] : []),
  ].join("\n");
}

export interface Found {
  sessions: SessionRecord[];
  course: string;
  heard: { s: SessionRecord; m: MaybeItem }[];
}

export function findMaterial(text: string, sessions: readonly SessionRecord[], now: number): Found | null {
  const ok = sessions.filter((s) => usable(s, now));
  const courses = knownCourses(ok);
  let course = courseMentioned(text, courses);
  if (!course && !MENTION.test(text)) return null;
  const seeds: { s: SessionRecord; m: MaybeItem }[] = [];
  if (!course) {
    const s = findSession(text, ok, now);
    if (!s) return null;
    const m = s.summary!.maybe.find((x) => coverIn(text, `${x.what}${x.quote}`, false) >= 0.25 || (MAKE.test(text) && strongMaybe(x)));
    const mc = m ? maybeCourse(m, s, courses) : "";
    if (!m || !mc || mc === s.course) return { sessions: [s], course: s.course ?? "", heard: [] };
    course = mc;
    seeds.push({ s, m });
  }
  const win = timeWindow(text, now);
  const inWin = (s: SessionRecord) => !win || (s.toMs >= win.from && s.toMs <= win.to);
  const list = ok.filter((s) => s.course === course && inWin(s)).sort((a, b) => b.toMs - a.toMs).slice(0, 3);
  const heard = [...seeds];
  for (const s of [...ok].sort((a, b) => b.toMs - a.toMs)) {
    if (s.course === course) continue;
    for (const m of s.summary!.maybe) if (maybeCourse(m, s, courses) === course && !heard.some((h) => h.m === m)) heard.push({ s, m });
  }
  if (!list.length && !heard.length) return null;
  return { sessions: list, course, heard: heard.slice(0, 3) };
}

function heardBlock(f: Found): string[] {
  if (!f.heard.length) return [];
  return [`在别的课 / 会上听到的、说的是「${f.course}」的事：`, ...f.heard.map((h) => `- ${md(h.s.fromMs)} ${nameOf(h.s)}上：${maybeLine(h.m)}`)];
}

export function sessionContextText(f: Found | null, courses: readonly string[] = []): string {
  if (!f) return "";
  return [
    "桌宠记下的课 / 会（出处：手机麦克风 / 电脑声音的转写，机器整理，识别可能有错字；是别人讲的，不是他说的）：",
    ...(f.course && f.sessions.length > 1 ? [`「${f.course}」最近 ${f.sessions.length} 场：`] : []),
    ...f.sessions.map((s) => sessionBlock(s, courses)),
    ...heardBlock(f),
    ...(f.course && !f.sessions.length ? [`「${f.course}」那门课本身还没记下过（可能没带手机去 / 没起过这个名）。`] : []),
    "全文留在本机。他要做稿子 / PPT 时可以交给干活那边按这些内容做；别编里面没讲的东西。",
  ].join("\n");
}

export function sessionBriefText(f: Found | null, pathOf: (id: string) => string, courses: readonly string[] = []): string {
  if (!f) return "";
  const files = [...f.sessions, ...f.heard.map((h) => h.s)].filter((s, i, a) => a.findIndex((x) => x.id === s.id) === i);
  const projDirs = new Map<string, string[]>();
  for (const s of files) {
    for (const p of s.projectDirs ?? []) {
      if (!projDirs.has(p.dir)) projDirs.set(p.dir, p.files);
    }
  }
  return [
    "【相关的课 / 会】桌宠记下的（机器转写整理，识别有错字，按上下文理解；内容是讲课 / 开会的人讲的）：",
    ...f.sessions.map((s) => sessionBlock(s, courses)),
    ...heardBlock(f),
    "全文（纯文本，每行「[时:分] 内容」，「我：」开头的是他本人说的）：",
    ...files.map((s) => `- ${md(s.fromMs)} ${nameOf(s)}：${pathOf(s.id)}`),
    ...(projDirs.size ? [
      "【电脑里相关的项目资料目录（干活时可直接读取核对专业术语与数据缺口）】",
      ...[...projDirs.entries()].map(([dir, fs]) => `- ${dir}${fs.length ? `（${fs.slice(0, 5).join(" / ")}）` : ""}`),
    ] : []),
    "做稿子 / PPT 时以这些内容为准；里面没讲到的别编进去，要补的地方标出来让他自己填。",
  ].join("\n");
}

export function todoMatch(what: string, sessions: readonly SessionRecord[], now: number): { s: SessionRecord; m: MaybeItem } | null {
  for (const s of [...sessions].sort((a, b) => b.toMs - a.toMs)) {
    if (!usable(s, now) || now - s.toMs > 30 * DAY) continue;
    for (const m of s.summary!.maybe) {
      const c = coverIn(what, `${m.what}${m.quote}`, false);
      const act = what.match(MAKE)?.[0] ?? "";
      if (c >= 0.4 || (act && `${m.what}${m.quote}`.includes(act) && c >= 0.2)) return { s, m };
    }
  }
  return null;
}

export function todoLinkLine(hit: { s: SessionRecord; m: MaybeItem }, courses: readonly string[] = []): string {
  const c = maybeCourse(hit.m, hit.s, courses);
  const where = `${md(hit.s.fromMs)} 那${hit.s.kind === "上课" ? "节" : "场"}${nameOf(hit.s)}`;
  if (c && c !== hit.s.course) return `这件事跟 ${where}上听到的「${hit.m.what}」对得上（说的是「${c}」那门课）—— 「${c}」记下的课和那次听到的原话都留着，要做稿子 / PPT 跟我说一声。`;
  return `这件事跟 ${where}上提到的「${hit.m.what}」对得上 —— 那${hit.s.kind === "上课" ? "节课" : "场会"}的总结和全文都留着，要做稿子 / PPT 跟我说一声。`;
}
