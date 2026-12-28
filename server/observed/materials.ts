import type { JudgeChat } from "../judge/JudgeChat";
import { sameSounding } from "../nameCandidates";
import type { TimetableEntry } from "../schedule/logic";
import type { Segment } from "./segments";

export interface Anchor {
  id: string;
  title: string;
  detail: string;
  atMs: number;
  label?: string;
  people?: readonly string[];
}

export interface MaterialCard {
  segId: string;
  at: number;
  channel: Segment["channel"];
  label: string;
  people: string[];
  text: string;
}

export type MaterialRole = "direct" | "background";
export interface Attached { segId: string; role: MaterialRole; use: string; quote: string }

export const CARD_MAX = 900;
export const MAX_CANDIDATES = 15;
export const DEFAULT_ROUNDS = 3;
const WINDOW_MS = 14 * 86400_000;
const CHANNEL_QUOTA: Record<string, number> = { chat: 6, phone: 4, recording: 3, ambient: 3, screen: 2, notify: 2, email: 2 };
const CH: Record<string, string> = { chat: "微信", phone: "手机截图", recording: "手机录音", ambient: "环境旁听", screen: "电脑屏幕", media: "视频", meeting: "会议", notify: "手机通知", email: "邮件" };

export interface MatchedCourse {
  entry: TimetableEntry;
  course: string;
  via: "teacher" | "homophone" | "course" | "slot";
  hint: string;
}

const SLOT_WD: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };
const SLOT_RE = /(?:周|星期|礼拜)([一二三四五六日天])(早上|上午|早|中午|下午|晚上|晚)/g;
const COURSE_CUE = /课|汇报|作业|实验|考试|点名|讲稿|ppt/i;

export function cleanCourseName(course: string): string {
  return course.replace(/\(.*?\)|（.*?）/g, "").replace(/\d*班$/, "").trim();
}
const normConnector = (s: string) => s.replace(/[与及]/g, "和");

function entryPeriod(e: TimetableEntry): "morning" | "afternoon" | "evening" | null {
  if (e.start) {
    const h = Number(e.start.slice(0, 2));
    if (Number.isFinite(h)) return h < 12 ? "morning" : h < 18 ? "afternoon" : "evening";
  }
  if (e.periods?.length) {
    const p = e.periods[0];
    return p <= 4 ? "morning" : p <= 8 ? "afternoon" : "evening";
  }
  return null;
}

const VIA_RANK: Record<MatchedCourse["via"], number> = { teacher: 4, homophone: 3, course: 2, slot: 1 };

export function matchCourses(text: string, entries: readonly TimetableEntry[]): MatchedCourse[] {
  if (!text || !entries.length) return [];
  const byCourse = new Map<string, MatchedCourse>();
  const put = (m: MatchedCourse) => {
    const prev = byCourse.get(m.course);
    if (!prev || VIA_RANK[m.via] > VIA_RANK[prev.via]) byCourse.set(m.course, m);
  };
  const han = text.replace(/[^一-鿿]/g, " ");
  const normText = normConnector(text);
  for (const e of entries) {
    const course = cleanCourseName(e.course);
    if (!course) continue;
    const normCourse = normConnector(course);
    if (course.length >= 4 && (text.includes(course.slice(0, 4)) || normText.includes(normCourse) || normText.includes(normCourse.slice(0, 4)))) {
      put({ entry: e, course, via: "course", hint: `${course}课` });
    }
    const t = e.teacher ?? "";
    if (t.length < 2) continue;
    for (const run of han.split(/\s+/)) {
      for (let i = 0; i + t.length <= run.length; i++) {
        const w = run.slice(i, i + t.length);
        if (w === t) put({ entry: e, course, via: "teacher", hint: `${t}老师的${course}课` });
        else if (sameSounding(w, t)) put({ entry: e, course, via: "homophone", hint: `「${w}」可能是${t}老师，${course}课` });
      }
    }
  }
  if (COURSE_CUE.test(text)) {
    for (const m of text.matchAll(SLOT_RE)) {
      const wd = SLOT_WD[m[1]];
      const period = /早|上午/.test(m[2]) ? "morning" : /晚/.test(m[2]) ? "evening" : "afternoon";
      const hits = entries.filter((e) => e.weekday === wd && entryPeriod(e) === period);
      const unique = new Map<string, TimetableEntry>();
      for (const e of hits) { const c = cleanCourseName(e.course); if (c) unique.set(c, e); }
      if (unique.size === 1) {
        const [[course, entry]] = [...unique.entries()];
        put({ entry, course, via: "slot", hint: `按课表${m[0]}是${course}课` });
      }
    }
  }
  return [...byCourse.values()];
}

export function courseHints(text: string, entries: readonly TimetableEntry[]): string[] {
  return matchCourses(text, entries).map((m) => m.hint);
}

export function courseNamesOf(text: string, entries: readonly TimetableEntry[]): string[] {
  return matchCourses(text, entries).map((m) => m.course);
}

export function coursesConflict(a: readonly string[], b: readonly string[]): boolean {
  return a.length > 0 && b.length > 0 && !a.some((c) => b.includes(c));
}

export function fixTeacherName(title: string, entries: readonly TimetableEntry[]): string {
  let out = title;
  for (const e of entries) {
    const t = e.teacher ?? "";
    if (t.length < 2) continue;
    for (let i = 0; i + t.length <= out.length; i++) {
      const w = out.slice(i, i + t.length);
      if (w !== t && /^[一-鿿]+$/.test(w) && out[i + t.length] === "课" && sameSounding(w, t)) out = out.slice(0, i) + t + out.slice(i + t.length);
    }
  }
  return out;
}

export function cardOf(seg: Segment, fullLines: readonly string[], around: readonly string[], entries: readonly TimetableEntry[]): MaterialCard {
  const body = (fullLines.length ? fullLines.join(" / ") : seg.gist).slice(0, CARD_MAX);
  const ctx = around.filter((l) => !fullLines.includes(l)).join(" / ").slice(0, 400);
  const hints = courseHints(`${seg.label} ${seg.gist} ${body}`, entries);
  const text = [
    `来自${CH[seg.channel] ?? seg.channel}${seg.label ? `「${seg.label}」` : ""}`,
    `内容：${body}`,
    ctx ? `前后在说：${ctx}` : "",
    hints.length ? `可能相关的课：${hints.join("；")}` : "",
  ].filter(Boolean).join("\n");
  return { segId: seg.id, at: seg.at, channel: seg.channel, label: seg.label, people: seg.people.map((p) => p.who), text };
}

export function pickCandidates(a: Anchor, cards: readonly MaterialCard[], sim: (c: MaterialCard) => number | null, max = MAX_CANDIDATES): MaterialCard[] {
  const people = new Set(a.people ?? []);
  const scored = cards.filter((c) => Math.abs(c.at - a.atMs) <= WINDOW_MS).map((c) => {
    let v = sim(c) ?? 0;
    if (a.label && c.label === a.label) v += 0.1;
    if (c.people.some((p) => people.has(p))) v += 0.1;
    if (Math.abs(c.at - a.atMs) <= 3 * 86400_000) v += 0.05;
    return { c, v };
  });
  scored.sort((x, y) => y.v - x.v || y.c.at - x.c.at);
  const used: Record<string, number> = {};
  const out: MaterialCard[] = [];
  for (const { c } of scored) {
    if (out.length >= max) break;
    const n = used[c.channel] ?? 0;
    if (n >= (CHANNEL_QUOTA[c.channel] ?? 2)) continue;
    used[c.channel] = n + 1;
    out.push(c);
  }
  for (const { c } of scored) {
    if (out.length >= max) break;
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

const GRAM = 4;
const gramCache = new WeakMap<MaterialCard, Set<string>>();
function gramsOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const run of text.match(/[一-鿿]{4,}/g) ?? []) for (let i = 0; i + GRAM <= run.length; i++) out.add(run.slice(i, i + GRAM));
  return out;
}
const cardGrams = (c: MaterialCard): Set<string> => {
  let g = gramCache.get(c);
  if (!g) { g = gramsOf(c.text); gramCache.set(c, g); }
  return g;
};

export function rareTextHits(clue: string, cards: readonly MaterialCard[], max = 4): MaterialCard[] {
  const grams = gramsOf(clue);
  if (!grams.size) return [];
  const df = new Map<string, number>();
  for (const c of cards) for (const g of cardGrams(c)) if (grams.has(g)) df.set(g, (df.get(g) ?? 0) + 1);
  const rareAt = Math.max(3, Math.ceil(cards.length * 0.02));
  const scored = cards.map((c) => {
    let hits = 0;
    for (const g of cardGrams(c)) if (grams.has(g) && (df.get(g) ?? 0) <= rareAt) hits++;
    return { c, hits };
  }).filter((x) => x.hits >= 2);
  scored.sort((x, y) => y.hits - x.hits || y.c.at - x.c.at);
  return scored.slice(0, max).map((x) => x.c);
}

export interface FindDeps {
  embed: (text: string) => Promise<Float32Array | null>;
  vecOf: (segId: string) => Float32Array | null;
  dot: (a: Float32Array, b: Float32Array) => number;
  judge: JudgeChat;
  entries?: readonly TimetableEntry[];
  rounds?: number;
}
export async function findMaterials(a: Anchor, cards: readonly MaterialCard[], d: FindDeps): Promise<{ attached: Attached[]; failed: number; asked: number }> {
  const entries = d.entries ?? [];
  const hints = courseHints(`${a.title} ${a.detail}`, entries);
  const anchorCourses = courseNamesOf(`${a.title} ${a.detail}`, entries);
  const base = hints.length ? `${a.detail}\n可能相关的课：${hints.join("；")}` : a.detail;
  const courseMap = new Map<string, string[]>();
  const coursesOfCard = (c: MaterialCard): string[] => {
    let list = courseMap.get(c.segId);
    if (!list) { list = courseNamesOf(`${c.label} ${c.text}`, entries); courseMap.set(c.segId, list); }
    return list;
  };
  const scoped = anchorCourses.length ? cards.filter((c) => !coursesConflict(anchorCourses, coursesOfCard(c))) : cards;
  const attached: Attached[] = [];
  const seen = new Set<string>();
  let failed = 0;
  for (let round = 0; round < (d.rounds ?? DEFAULT_ROUNDS); round++) {
    const clues = [...attached].sort((x, y) => Number(y.role === "direct") - Number(x.role === "direct")).map((x) => `${x.use} ${x.quote}`.trim()).join(" / ").slice(0, 400);
    const detail = clues ? `${base}\n已经找到的线索：${clues}` : base;
    const q = await d.embed(`${a.title} ${detail}`.slice(0, 500));
    const left = scoped.filter((c) => !seen.has(c.segId));
    const directText = attached.filter((x) => x.role === "direct").map((x) => scoped.find((c) => c.segId === x.segId)?.text ?? "").join("\n");
    const literal = rareTextHits(`${a.title}\n${a.detail}\n${anchorCourses.join(" ")}\n${directText}`, left);
    const rest = pickCandidates(a, left.filter((c) => !literal.includes(c)), (c) => {
      const v = d.vecOf(c.segId);
      const baseSim = q && v ? d.dot(q, v) : null;
      const sameCourse = anchorCourses.length > 0 && coursesOfCard(c).some((k) => anchorCourses.includes(k));
      if (baseSim === null) return sameCourse ? 0.15 : null;
      return baseSim + (sameCourse ? 0.15 : 0);
    }, MAX_CANDIDATES);
    const cand = [...literal, ...rest];
    if (!cand.length) break;
    for (const c of cand) seen.add(c.segId);
    const r = await judgeMaterial({ ...a, detail }, cand, d.judge);
    attached.push(...r.attached);
    failed += r.failed;
  }
  return { attached, failed, asked: seen.size };
}

export function relatedCrossChannelCard(
  c: { channel: string; label: string; people: readonly string[]; text: string },
  chats: readonly string[],
  entities: readonly string[] = [],
): boolean {
  const keys = [...new Set([...chats, ...entities].map((s) => s.trim()).filter((s) => s.length >= 2))];
  if (!keys.length) return false;
  if (c.channel === "chat") {
    const labelParts = c.label.split(/[、,，\s/]+/).map((s) => s.trim()).filter(Boolean);
    if (keys.some((k) => labelParts.includes(k) || (k.length >= 2 && c.label.includes(k)))) return true;
    if (c.people.some((p) => keys.includes(p.trim()))) return true;
    return false;
  }
  if (c.channel === "ambient" || c.channel === "recording" || c.channel === "meeting" || c.channel === "email" || c.channel === "notify") {
    return keys.some((k) => c.text.includes(k));
  }
  return false;
}

export const MATERIAL_SYSTEM = `你在替主人整理生活、工作和学习里的跨来源信息。下面先给一件他要做的事，再给一段收集到的材料。
材料可能来自跟这件事完全不同的地方：微信私聊、微信群（含后来新拉的对接群）、环境旁听/手机录音转写（常有错字）、手机截图、电脑屏幕、邮件或通知。人名也可能对不上：这件事的人还没说话，或者是别人转述、或者对接到了新联系人/新公司。
判断这段材料对这件事有没有用：
direct：做这件事时直接要用，或者明确改变了这件事的现状/范围。比如别人给的资料和文件、具体要求、主题、分工、时间安排、新拉的对接群/新对接方、方案或交付形式变化、报价/预算约定、前面做过的成品。
background：确实在说这件事，但做的时候用不上内容。比如在商量、抱怨、问进度。
no：说的是别的事，只是碰巧有相同的词、同一个人或同一门课。如果这件事按课表属于某门课，而材料属于另一门课，即使都在做 PPT 或小组汇报，也必须回 no。
先想清楚这段材料具体在说什么，拿不准就回 no。
只输出 JSON：{"role":"direct|background|no","use":"<direct 时写它能拿来做什么或改变了什么，一句话；否则空>","quote":"<材料「内容」里最能说明的一句，一字不改；no 时空>"}`;

export function materialUser(a: Anchor, c: MaterialCard): string {
  return `他要做的事：${a.title}\n${a.detail ? `来龙去脉：${a.detail.slice(0, 500)}\n` : ""}\n材料：\n${c.text}`;
}

export function parseMaterial(raw: string, c: MaterialCard): Attached | null {
  let j: { role?: unknown; use?: unknown; quote?: unknown };
  try { j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as typeof j; } catch { return null; }
  const role = j.role === "direct" || j.role === "background" ? j.role : null;
  if (!role) return null;
  const sq = (s: string) => s.replace(/\s+/g, "");
  const quote = String(j.quote ?? "").trim().slice(0, 200);
  if (sq(quote).length < 2 || !sq(c.text).includes(sq(quote))) return null;
  return { segId: c.segId, role, use: String(j.use ?? "").trim().slice(0, 80), quote };
}

export async function judgeMaterial(a: Anchor, cards: readonly MaterialCard[], judge: JudgeChat, conc = 4): Promise<{ attached: Attached[]; failed: number }> {
  const attached: Attached[] = [];
  let failed = 0, next = 0;
  await Promise.all(Array.from({ length: Math.min(conc, cards.length) }, async () => {
    while (next < cards.length) {
      const c = cards[next++];
      try {
        const got = parseMaterial(await judge({ system: MATERIAL_SYSTEM, user: materialUser(a, c), maxTokens: 160, temperature: 0 }), c);
        if (got) attached.push(got);
      } catch { failed++; }
    }
  }));
  return { attached, failed };
}
