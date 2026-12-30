import type { JudgeChat } from "./judge/JudgeChat";
import { appDayKey, appMd, appMdHm } from "./timezone";
import { courseNamesOf, coursesConflict } from "./observed/materials";
import type { TimetableEntry } from "./schedule/logic";
import { timetable } from "./schedule/store";
import { extractPrimaryDivisionSlots } from "./goals/taskDivision";

export interface TodoForSame {
  what: string;
  dueAt?: string;
  quote?: string;
  from?: string;
  said?: string;
  dayOnly?: boolean;
  sameChat?: boolean;
  sameThread?: boolean;
}

function parseMdHmMin(said?: string): number | null {
  const m = /^(\d{1,2})月(\d{1,2})日\s+(\d{1,2}):(\d{2})$/.exec(String(said ?? "").trim());
  if (!m) return null;
  return (((Number(m[1]) * 31) + Number(m[2])) * 24 + Number(m[3])) * 60 + Number(m[4]);
}

export function isSameContinuousThread(a: TodoForSame, b: TodoForSame, windowMin = 45): boolean {
  const fa = String(a.from ?? "").trim();
  const fb = String(b.from ?? "").trim();
  if (!fa || !fb || fa !== fb) return false;
  const ma = parseMdHmMin(a.said);
  const mb = parseMdHmMin(b.said);
  if (ma === null || mb === null) return false;
  return Math.abs(ma - mb) <= windowMin;
}

const hm = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? "" : appMdHm(t);
};
const md = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? "" : appMd(t);
};
const line = (t: TodoForSame) => [
  `做什么：${t.what.trim().slice(0, 60)}`,
  t.dueAt ? (t.dayOnly ? `哪天：${md(t.dueAt)}（没说几点）` : `到点：${hm(t.dueAt)}`) : "",
  t.said ? `说的时候：${t.said}` : "",
  t.quote ? `原话${t.from ? `（${t.from}${t.sameChat ? "，跟新来的那条是同一段聊天" : t.sameThread ? "，与新来的是同一会话短时续聊" : ""}）` : ""}：${t.quote.replace(/\s+/g, " ").trim().slice(0, 140)}` : "",
].filter(Boolean).join("｜");

export const SAME_TODO_SYSTEM = `你在帮一个人整理待办：判断【新来的】这条，是不是跟他已经挂着的某一条是同一件事。
原话里的「明天」「那天」「下周三」按那句话【说的时候】算。
核心采用「四维一致性核对」——逐项比对【①提出人/安排方、②日期与具体时段、③地点/对象、④工作内容/行动性质】：
- 四维均一致，或旧条目原本某维度留白（如还没定具体几点/房间/细则）而新消息在补全该维度，或新消息明确说了「改期/改到/换到/调整到/改为负责」→ 同一件事（换了说法、补了时间地点、别人又提醒了一次、一场活动拆成「几点」一条「在哪」一条 → 是同一件事；课程作业后收到学习平台同课通知、占位小程序/待认领分工后补出具体内容、同会话短时续聊细化，也属同一件事）；
- 只要任意已明确的维度存在实质不同——提出人/托办方不同（哪怕同一天办同类物件，只要托办人或安排方不同就得办两份）、日期或具体时段不重叠且未说改期（如排班表不同日期场次，或同日明确上午场 vs 下午场）、地点/课程不同、工作内容/交付里程碑不同（如现场汇报 vs 另一截止日文字报告、签到考勤 vs 大作业、同课不同分工部分），或同一个活动里要另外做的准备（带东西、交材料、填表、交钱）跟到场本身 → 不是（即使共享了某个日期或房间号，也属于独立事项或需主人另行确认的潜在冲突，绝不静默合并）。
拿不准就答 0。只输出 JSON：{"same": 编号}，没有同一件事就是 {"same": 0}。`;

export const SAME_CHAT_SYSTEM = `同一段微信聊天被读了两遍（一遍是手机截图，一遍是聊天记录本身），各抽出了一条待办。判断这两条是不是在说【同一项事情】（同一个申请 / 同一份材料 / 同一个活动 / 同一件差事）。
一条写「去问谁」「先准备什么」、一条写「几号前办完」，只要是同一项事情 → 是。说的是两项不同的事情（一个报名、一个交作业）→ 不是。
只输出 JSON：{"same": true或false}`;

export function sameChatUser(a: TodoForSame, b: TodoForSame): string {
  return `一条：${line(a)}\n另一条：${line(b)}`;
}

async function sameChatHit(fresh: TodoForSame, pool: readonly TodoForSame[], judge: JudgeChat, entries?: readonly TimetableEntry[]): Promise<number | null> {
  let failed = false;
  for (let i = 0; i < pool.length; i++) {
    if (!pool[i].sameChat) continue;
    if (hardMergeConflict(fresh, pool[i], entries)) continue;
    try {
      const raw = await judge({ system: SAME_CHAT_SYSTEM, user: sameChatUser(pool[i], fresh), maxTokens: 20 });
      if (/"same"\s*:\s*true/.test(raw)) return i;
    } catch { failed = true; }
  }
  return failed ? null : -1;
}

export function sameTodoUser(fresh: TodoForSame, existing: readonly TodoForSame[]): string {
  return `他已经挂着的：\n${existing.map((t, i) => `${i + 1}. ${line(t)}`).join("\n")}\n\n新来的：\n${line(fresh)}`;
}

export function parseSame(raw: string, n: number): number {
  let v: unknown;
  try { v = (JSON.parse(raw) as { same?: unknown }).same; }
  catch { v = /"same"\s*:\s*(\d+)/.exec(raw)?.[1]; }
  const k = Math.floor(Number(v));
  return Number.isFinite(k) && k >= 1 && k <= n ? k : 0;
}

export async function findSameTodo(fresh: TodoForSame, existing: readonly TodoForSame[], judge: JudgeChat): Promise<number> {
  return (await sameOrError(fresh, existing, judge)) ?? -1;
}
async function sameOrError(fresh: TodoForSame, existing: readonly TodoForSame[], judge: JudgeChat): Promise<number | null> {
  if (!existing.length) return -1;
  try {
    const raw = await judge({ system: SAME_TODO_SYSTEM, user: sameTodoUser(fresh, existing), maxTokens: 30 });
    return parseSame(raw, existing.length) - 1;
  } catch { return null; }
}

const grams = (s: string) => { const b = s.replace(/[^\p{L}\p{N}]/gu, ""); const g = new Set<string>(); for (let i = 0; i + 1 < b.length; i++) g.add(b.slice(i, i + 2)); return g; };
const dice = (a: Set<string>, b: Set<string>) => { let n = 0; for (const x of a) if (b.has(x)) n++; return a.size + b.size ? (2 * n) / (a.size + b.size) : 0; };
export const SAME_CANDIDATES = 3;

export function topSimilar(fresh: TodoForSame, pool: readonly TodoForSame[], k = SAME_CANDIDATES): number[] {
  const me = grams(fresh.what + (fresh.from ?? "") + (fresh.quote ?? ""));
  return pool.map((p, i) => ({
    i,
    s: (p.sameChat ? 10 : 0) + (p.sameThread || isSameContinuousThread(fresh, p) ? 5 : 0) + dice(me, grams(p.what + (p.from ?? "") + (p.quote ?? ""))),
  }))
    .sort((a, b) => b.s - a.s).slice(0, k).map((x) => x.i);
}

export const LIST_MAX = 30;
export async function listSame(fresh: TodoForSame, pool: readonly TodoForSame[], judge: JudgeChat, entries?: readonly TimetableEntry[]): Promise<number | null> {
  const hit = await sameChatHit(fresh, pool, judge, entries);
  if (hit !== -1) return hit;
  const enriched = pool.map((p) => (p.sameThread || !isSameContinuousThread(fresh, p) ? p : { ...p, sameThread: true }));
  const idx = topSimilar(fresh, enriched, LIST_MAX).filter(
    (i) => !hardMergeConflict(fresh, enriched[i], entries),
  );
  if (!idx.length) return -1;
  const r = await sameOrError(fresh, idx.map((i) => enriched[i]), judge);
  return r === null || r < 0 ? r : idx[r];
}

export async function pickSame(fresh: TodoForSame, pool: readonly TodoForSame[], judge: JudgeChat, entries?: readonly TimetableEntry[]): Promise<number | null> {
  const hit = await sameChatHit(fresh, pool, judge, entries);
  if (hit !== -1) return hit;
  const enriched = pool.map((p) => (p.sameThread || !isSameContinuousThread(fresh, p) ? p : { ...p, sameThread: true }));
  let failed = false;
  for (const i of topSimilar(fresh, enriched)) {
    if (hardMergeConflict(fresh, enriched[i], entries)) continue;
    const r = await sameOrError(fresh, [enriched[i]], judge);
    if (r === null) { failed = true; continue; }
    if (r === 0) return i;
  }
  return failed ? null : -1;
}

export function fromNote(note: string): { from?: string; quote: string; said?: string } {
  const first = (note ?? "").split("\n")[0]?.trim() ?? "";
  const m = /^[^：:（）()\n]{1,20}（([^，）\n]+)([^）\n]*)）：([\s\S]*)$/.exec(first);
  if (!m) {
    const legacy = /^((?:微信群「[^」]+」|微信·[^|｜]+))[｜|]原话[：:](.+)$/.exec(first);
    if (legacy) return { from: legacy[1], quote: legacy[2].trim() };
    const told = /^他\s+\d{1,2}-\d{1,2}\s+说的[：:]\s*([\s\S]*)$/.exec(first);
    return { quote: (told ? told[1] : first).trim() };
  }
  const t = /(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/.exec(m[2]);
  return { from: m[1].trim(), quote: m[3].trim(), ...(t ? { said: `${Number(t[2])}月${Number(t[3])}日 ${t[4].padStart(2, "0")}:${t[5]}` } : {}) };
}

const DM_SOURCE_RE = /^(微信|飞书|钉钉|企微|企业微信|QQ)·(.+)$/;
const SCREENSHOT_QUOTE_MARKER = /\[图片\]|图上的字|聊天截图|转发的截图|画面：一张聊天截图/;
const NON_PERSON_SPEAKER_LABEL = /^(?:我（主人自己）|我|主人|原话|关键口径|相关目录|事项档案|课表联动|日程联动|依据|当时在场|语音|图片|画面|图上的字|群聊|通知|系统|老师|同学|朋友|同事|管理员)$/;
const PERSONAL_DM_ERRAND_CUE = /(?:帮我|替我|把我|麻烦把我|我(?:桌子上?|办公桌上?|工位上?|这儿|这边|那份|这份|的)(?:报销单|报销|快递|包裹|材料|文件|表|表格|单子|证明|合同|发票|东西|作业|报告|资料))/;

function cleanDmPerson(source?: string): { platform: string; name: string } | null {
  const m = DM_SOURCE_RE.exec(String(source ?? "").trim());
  if (!m) return null;
  const name = m[2].split(/[-—_（(\s]/)[0]?.replace(/[\d.]+$/, "").trim() ?? "";
  return name.length >= 2 ? { platform: m[1], name } : null;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function resolveAuthoritativeLineSource(
  from: string | undefined,
  quote: string,
): { authoritativeFrom?: string; relayedVia?: string; innerSpeaker?: string } {
  const src = String(from ?? "").trim();
  if (!src) return {};
  const dm = cleanDmPerson(src);
  if (!dm) return { authoritativeFrom: src };
  const q = String(quote ?? "").trim();
  const hasOwnSpeaker = new RegExp(`(?:^|[\\n｜|])${escapeRegExp(dm.name)}[^：:\\n]{0,8}[：:]`).test(q);
  if (hasOwnSpeaker) return { authoritativeFrom: src };

  const innerMatches = [...q.matchAll(/(?:^|[\n｜|])\s*([^\s：:（）()「」"'｜|]{2,10})[：:]/g)];
  for (const m of innerMatches) {
    const speaker = m[1].trim();
    if (!speaker || speaker === dm.name || dm.name.includes(speaker) || speaker.includes(dm.name)) continue;
    if (NON_PERSON_SPEAKER_LABEL.test(speaker)) continue;
    if (/^\d+$/.test(speaker) || /时间|地点|说明|依据|备注|标题|内容|状态|进度|结果/.test(speaker)) continue;
    return {
      authoritativeFrom: `${dm.platform}·${speaker}`,
      relayedVia: src,
      innerSpeaker: speaker,
    };
  }

  if (SCREENSHOT_QUOTE_MARKER.test(q)) {
    return { relayedVia: src };
  }
  return { authoritativeFrom: src };
}

export function richFromNote(originNote: string): {
  from?: string;
  quote: string;
  said?: string;
  sources: string[];
  requesters: string[];
} {
  const raw = String(originNote ?? "");
  const first = fromNote(raw);
  const sources: string[] = [];
  const requesters: string[] = [];
  const addSource = (s?: string) => {
    const clean = String(s ?? "").trim();
    if (clean && !sources.includes(clean)) sources.push(clean);
  };
  const addRequester = (name?: string) => {
    const clean = String(name ?? "").trim();
    if (clean.length >= 2 && !NON_PERSON_SPEAKER_LABEL.test(clean) && !requesters.includes(clean)) {
      requesters.push(clean);
    }
  };

  let bestChatFrom = "";
  let bestSpecificQuote = "";
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const matterPerson = /person=([\u4e00-\u9fffA-Za-z]{2,12})/.exec(line)?.[1];
    if (matterPerson) addRequester(matterPerson);
    const trimmed = i === 0 ? line : line.replace(/^又提到[：:]\s*/, "").trim();
    const parsed = i === 0 ? first : fromNote(trimmed);
    if (parsed.from) {
      const resolved = resolveAuthoritativeLineSource(parsed.from, parsed.quote);
      if (resolved.authoritativeFrom) {
        addSource(resolved.authoritativeFrom);
        const dm = cleanDmPerson(resolved.authoritativeFrom);
        if (dm) {
          addRequester(dm.name);
          if (!bestChatFrom) bestChatFrom = resolved.authoritativeFrom;
        }
        if (resolved.innerSpeaker) addRequester(resolved.innerSpeaker);
      }
      if (i > 0 && parsed.quote && parsed.quote.length > bestSpecificQuote.length) {
        bestSpecificQuote = parsed.quote;
      }
    }
  }

  const firstResolved = resolveAuthoritativeLineSource(first.from, first.quote);
  const firstIsGenericVoice = !firstResolved.authoritativeFrom || /^(?:手机随身听|随身听|会上|手机截图|手机拍的照片)/.test(firstResolved.authoritativeFrom);
  const effectiveFrom = (!firstIsGenericVoice ? firstResolved.authoritativeFrom : bestChatFrom || firstResolved.authoritativeFrom) || undefined;
  const effectiveQuote = firstIsGenericVoice && bestSpecificQuote
    ? `${first.quote}｜${bestSpecificQuote}`.slice(0, 260)
    : first.quote;

  return {
    ...(effectiveFrom ? { from: effectiveFrom } : {}),
    quote: effectiveQuote,
    ...(first.said ? { said: first.said } : {}),
    sources,
    requesters,
  };
}

export function distinctDmRequesterConflict(fresh: TodoForSame, cand: TodoForSame): boolean {
  if (fresh.sameChat || cand.sameChat) return false;
  const freshDm = cleanDmPerson(fresh.from);
  if (!freshDm) return false;
  const freshText = `${fresh.what ?? ""} ${fresh.quote ?? ""}`;
  if (!PERSONAL_DM_ERRAND_CUE.test(freshText)) return false;

  const candPersons = new Set<string>();
  const candResolved = resolveAuthoritativeLineSource(cand.from, cand.quote ?? "");
  const candDm = cleanDmPerson(candResolved.authoritativeFrom);
  if (candDm) candPersons.add(candDm.name);
  if (candResolved.innerSpeaker) candPersons.add(candResolved.innerSpeaker);
  for (const m of String(cand.quote ?? "").matchAll(/(?:^|[\n｜|])\s*([^\s：:（）()「」"'｜|]{2,10})[：:]/g)) {
    const sp = m[1].trim();
    if (sp && !NON_PERSON_SPEAKER_LABEL.test(sp) && !/^\d+$/.test(sp)) candPersons.add(sp);
  }
  if (!candPersons.size) return false;

  const matchesFreshDm = [...candPersons].some((p) => p === freshDm.name || p.includes(freshDm.name) || freshDm.name.includes(p));
  if (matchesFreshDm) return false;

  if ([...candPersons].some((p) => freshText.includes(p))) return false;
  return true;
}

const COURSE_CHECKIN_CUE = /(?:签到活动|签到|考勤|点名|签退|打卡签到|课堂抢答|课堂投票|随堂选人|随机选人|抢答活动|投票活动)/;
const COURSE_DELIVERABLE_CUE = /(?:大作业|综合作业|课后作业|期末作业|实验报告|课程作业|作业|汇报|报告|论文|答辩|PPT|项目|作品|考试|期末考|期中测验|问卷)/;

function classifyCourseActivity(t: TodoForSame): "checkin" | "deliverable" | "other" {
  const what = String(t.what ?? "");
  const full = `${what} ${t.quote ?? ""}`;
  if (COURSE_CHECKIN_CUE.test(full) && !COURSE_DELIVERABLE_CUE.test(full)) return "checkin";
  if (COURSE_DELIVERABLE_CUE.test(what)) return "deliverable";
  return "other";
}

export function distinctCourseActivityConflict(fresh: TodoForSame, cand: TodoForSame): boolean {
  if (fresh.sameChat || cand.sameChat) return false;
  const a = classifyCourseActivity(fresh);
  const b = classifyCourseActivity(cand);
  return (a === "checkin" && b === "deliverable") || (a === "deliverable" && b === "checkin");
}

const RESCHEDULE_PHRASE_RE = /(?:改到|改成|改在|改为|改期|推迟|顺延|延后|延到|挪到|换到|调到|调整到|提前到)/;
const LOTTERY_OR_REASSIGN_RE = /(?:抽签|中签|改由|改为负责|覆盖|换成|改做)/;
const LIVE_PRESENTATION_OR_EXAM_RE = /(?:上台|汇报|答辩|演讲|宣讲|路演|试讲|到场.{0,6}(?:手签|签到)|现场汇报|期末考|期中测验|考试|监考|巡考)/;
const WRITTEN_PAPER_REPORT_RE = /(?:文字版报告|书面报告|研究报告|课程论文|小论文|实验报告|综述|结课论文|期末论文|纸质版报告)/;
const SEPARATE_DELIVERABLE_RE = /(?:报告|论文|作业|提交|发到.{0,12}@|邮箱)/;

const EXPLICIT_COURSE_STEM_RE = /([\u4e00-\u9fff]{2,8}(?:体制与政策|体制和政策|技术评估|法规实务|法规|政策|评估|实务|英语|数学|统计|化学|药学|管理|原理|概论|导论|经济学|伦理学|心理学|法学))/g;

function fallbackCourseStems(text: string): string[] {
  const out = new Set<string>();
  const s = String(text || "").replace(/[0-9a-zA-Z]+/g, " ");
  for (const m of s.matchAll(EXPLICIT_COURSE_STEM_RE)) {
    const clean = m[1]
      .replace(/^(?:完成|提交|准备|参加|进行|关于|结合|配合|复习|整理|制作|负责|督促|帮|给|去|上|的|和|与|把)/, "")
      .trim();
    if (clean.length >= 4 && !/^(?:小组作业|文字版报告|纸质版报告|课程作业|期末汇报|汇报材料)$/.test(clean)) {
      out.add(clean);
    }
  }
  return [...out];
}

function shareStrongCourseStem(a: string, b: string): boolean {
  if (a.includes(b) || b.includes(a)) return true;
  let sharedBigrams = 0;
  for (let i = 0; i + 2 <= a.length; i++) {
    if (b.includes(a.slice(i, i + 2))) sharedBigrams++;
  }
  return sharedBigrams >= 2;
}

export function distinctCourseNameConflict(
  fresh: TodoForSame,
  cand: TodoForSame,
  entries?: readonly TimetableEntry[],
): boolean {
  const tt = entries ?? (() => { try { return timetable(); } catch { return []; } })();
  const textA = `${fresh.what ?? ""} ${fresh.from ?? ""}`;
  const textB = `${cand.what ?? ""} ${cand.from ?? ""}`;
  if (tt.length) {
    const ca = courseNamesOf(textA, tt);
    const cb = courseNamesOf(textB, tt);
    if (coursesConflict(ca, cb)) return true;
  }
  const sa = fallbackCourseStems(textA);
  const sb = fallbackCourseStems(textB);
  if (sa.length > 0 && sb.length > 0 && !sa.some((x) => sb.some((y) => shareStrongCourseStem(x, y)))) {
    return true;
  }
  return false;
}

export function distinctDivisionSlotConflict(fresh: TodoForSame, cand: TodoForSame): boolean {
  const sa = extractPrimaryDivisionSlots(fresh.what ?? "");
  const sb = extractPrimaryDivisionSlots(cand.what ?? "");
  if (!sa.size || !sb.size) return false;
  if ([...sa].some((x) => sb.has(x))) return false;
  if (LOTTERY_OR_REASSIGN_RE.test(`${fresh.what ?? ""} ${fresh.quote ?? ""}`)) return false;
  return true;
}

export function distinctMilestoneObligationConflict(fresh: TodoForSame, cand: TodoForSame): boolean {
  const wa = String(fresh.what ?? "");
  const wb = String(cand.what ?? "");
  const aLive = LIVE_PRESENTATION_OR_EXAM_RE.test(wa) && !WRITTEN_PAPER_REPORT_RE.test(wa);
  const bLive = LIVE_PRESENTATION_OR_EXAM_RE.test(wb) && !WRITTEN_PAPER_REPORT_RE.test(wb);
  const aPaper = WRITTEN_PAPER_REPORT_RE.test(wa) && !LIVE_PRESENTATION_OR_EXAM_RE.test(wa);
  const bPaper = WRITTEN_PAPER_REPORT_RE.test(wb) && !LIVE_PRESENTATION_OR_EXAM_RE.test(wb);
  if ((aLive && bPaper) || (bLive && aPaper)) return true;

  if (fresh.dueAt && cand.dueAt) {
    const ta = Date.parse(fresh.dueAt);
    const tb = Date.parse(cand.dueAt);
    if (
      Number.isFinite(ta)
      && Number.isFinite(tb)
      && Math.abs(ta - tb) >= 3 * 86_400_000
      && !RESCHEDULE_PHRASE_RE.test(`${fresh.what ?? ""} ${fresh.quote ?? ""}`)
      && !RESCHEDULE_PHRASE_RE.test(`${cand.what ?? ""} ${cand.quote ?? ""}`)
    ) {
      const aDeliv = SEPARATE_DELIVERABLE_RE.test(wa) && !LIVE_PRESENTATION_OR_EXAM_RE.test(wa);
      const bDeliv = SEPARATE_DELIVERABLE_RE.test(wb) && !LIVE_PRESENTATION_OR_EXAM_RE.test(wb);
      if ((aLive && bDeliv) || (bLive && aDeliv)) return true;
    }
  }
  return false;
}

const SCHEDULED_DUTY_OR_SHIFT_RE = /(?:巡考|监考|值(?:早|中|晚|夜)?班|坐班|排班|考试|测验|汇报|答辩|面试|开会|组会|例会|上课|演出|航班|高铁|火车|就诊|复诊|体检)/;
const ATTRIBUTED_REQUESTER_RE = /[（(]([\u4e00-\u9fff]{2,4})(?:安排|托办|交代|委托|组织|邀约|约|叫|让)[）)]|(?:帮|替)([\u4e00-\u9fff]{2,4})(?:去|到|把|做|拿|取|送|签|办|盯|代|监考|巡考|值班)/g;
const GENERIC_REQUESTER_NOISE_RE = /^(?:导员|辅导员|老师|同学|朋友|同事|大家|所有人|我们|自己|本人|组长|班长|学委|老板|群主|管理员|助理|学生助理)$/;
const EXPLICIT_TIME_RANGE_RE = /(?:(上午|早上|清晨|中午|下午|午后|傍晚|晚上|晚间)\s*)?(\d{1,2})(?:[:：](\d{2})|点(?:(半)|(\d{1,2})分?)?)?\s*[-–~～至到]\s*(\d{1,2})(?:[:：](\d{2})|点(?:(半)|(\d{1,2})分?)?)/g;
const EXPLICIT_PERIOD_RE = /(早上|清晨|明早|今早|上午|早间|下午|午后|晚上|晚间|今晚|明晚)/;

function extractAttributedRequesters(t: TodoForSame): string[] {
  const out = new Set<string>();
  const text = `${t.what ?? ""} ${t.quote ?? ""}`;
  ATTRIBUTED_REQUESTER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ATTRIBUTED_REQUESTER_RE.exec(text)) !== null) {
    const name = (m[1] || m[2] || "").trim();
    if (name.length >= 2 && !GENERIC_REQUESTER_NOISE_RE.test(name) && !NON_PERSON_SPEAKER_LABEL.test(name)) {
      out.add(name);
    }
  }
  return [...out];
}

function parseExplicitTimeWindowMin(text: string): { start: number; end: number } | null {
  const s = String(text || "");
  EXPLICIT_TIME_RANGE_RE.lastIndex = 0;
  const m = EXPLICIT_TIME_RANGE_RE.exec(s);
  if (m) {
    const period = m[1] || "";
    let h1 = Number(m[2]);
    const m1 = m[3] ? Number(m[3]) : m[4] ? 30 : m[5] ? Number(m[5]) : 0;
    let h2 = Number(m[6]);
    const m2 = m[7] ? Number(m[7]) : m[8] ? 30 : m[9] ? Number(m[9]) : 0;
    if (Number.isFinite(h1) && Number.isFinite(h2) && h1 <= 24 && h2 <= 24 && m1 < 60 && m2 < 60) {
      if (/(?:下午|午后|傍晚|晚上|晚间)/.test(period)) {
        if (h1 >= 1 && h1 <= 11) h1 += 12;
        if (h2 >= 1 && h2 <= 11) h2 += 12;
      }
      if (h2 * 60 + m2 > h1 * 60 + m1) {
        return { start: h1 * 60 + m1, end: h2 * 60 + m2 };
      }
    }
  }
  const p = EXPLICIT_PERIOD_RE.exec(s)?.[1];
  if (!p) return null;
  if (/早上|清晨|明早|今早|上午|早间/.test(p)) return { start: 7 * 60, end: 12 * 60 };
  if (/下午|午后/.test(p)) return { start: 13 * 60, end: 18 * 60 };
  if (/晚上|晚间|今晚|明晚/.test(p)) return { start: 18 * 60 + 30, end: 23 * 60 };
  return null;
}

/**
 * 四维一致性 · 维度 1（提出人/安排方冲突）：
 * 一方明确标注了具体提出人/安排人（如「（张三安排）」「帮李四…」），而另一方来自其他渠道/他人名单且全文未提及该提出人 → 非同一件事。
 */
export function distinctAttributedRequesterConflict(fresh: TodoForSame, cand: TodoForSame): boolean {
  if (fresh.sameChat || cand.sameChat) return false;
  const checkSide = (ownerSide: TodoForSame, otherSide: TodoForSame): boolean => {
    const reqs = extractAttributedRequesters(ownerSide);
    if (!reqs.length) return false;
    const otherBlob = `${otherSide.what ?? ""} ${otherSide.from ?? ""} ${otherSide.quote ?? ""}`;
    if (reqs.some((r) => otherBlob.includes(r))) return false;
    // 另一方也须有明确来源或他人姓名/独立表单语境（避免把无上下文的口语提醒误拦）
    const otherHasConcreteSource = Boolean(
      otherSide.from?.trim()
      || extractAttributedRequesters(otherSide).length > 0
      || /(?:表|名单|搭档|群|Sheet\d)/i.test(otherBlob),
    );
    return otherHasConcreteSource;
  };
  return checkSide(cand, fresh) || checkSide(fresh, cand);
}

const EXPLICIT_CALENDAR_DATE_RE = /(?:\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\d{4}-\d{2}-\d{2}|(?<!\d)\d{1,2}\.\d{1,2}(?!\d))/;
const DEADLINE_BEFORE_DATE_RE = /(?:\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\d{4}-\d{2}-\d{2})\s*(?:之?前|以前|截止|截至)/;

function hasExplicitEventDate(t: TodoForSame): boolean {
  const s = `${t.what ?? ""} ${t.quote ?? ""}`;
  return EXPLICIT_CALENDAR_DATE_RE.test(s) && !DEADLINE_BEFORE_DATE_RE.test(s);
}

/**
 * 四维一致性 · 维度 2（日期与具体时段冲突）：
 * 1) 双方均有明确非截止型日历日期（或均为定点排班/日程）且落在不同日历日（无明确改期词）；
 * 2) 双方落在同一天但各自原文均写了互不重叠的具体时段/半天（如 9:00-11:00 vs 下午14-16点，间隔 ≥ 60 分钟且无明确改期词）；
 * 若其中一方原本无具体时段（仅留白/粗估待补全），则不拦截，允许正常细化时间。
 */
export function distinctTimeWindowConflict(fresh: TodoForSame, cand: TodoForSame): boolean {
  const combined = `${fresh.what ?? ""} ${fresh.quote ?? ""} ${cand.what ?? ""} ${cand.quote ?? ""}`;
  if (RESCHEDULE_PHRASE_RE.test(combined)) return false;
  if (/按第二天算的/.test(combined)) return false;

  if (distinctScheduledSessionConflict(fresh, cand)) {
    const bothDatedEvents = hasExplicitEventDate(fresh) && hasExplicitEventDate(cand);
    const bothScheduledDuties = SCHEDULED_DUTY_OR_SHIFT_RE.test(fresh.what ?? "") && SCHEDULED_DUTY_OR_SHIFT_RE.test(cand.what ?? "");
    if (bothDatedEvents || bothScheduledDuties) {
      return true;
    }
  }

  if (fresh.dueAt && cand.dueAt && !fresh.dayOnly && !cand.dayOnly) {
    const ta = Date.parse(fresh.dueAt);
    const tb = Date.parse(cand.dueAt);
    if (Number.isFinite(ta) && Number.isFinite(tb) && appDayKey(ta) === appDayKey(tb)) {
      const wa = parseExplicitTimeWindowMin(`${fresh.what ?? ""} ${fresh.quote ?? ""}`);
      const wb = parseExplicitTimeWindowMin(`${cand.what ?? ""} ${cand.quote ?? ""}`);
      if (wa && wb) {
        const disjointGapMin = Math.max(wa.start - wb.end, wb.start - wa.end);
        if (disjointGapMin >= 60) return true;
      }
    }
  }

  return false;
}

/**
 * 四维一致性 · 维度 1（提出人/安排方统一守卫）：
 * 收口「私聊托办人不同（微信·甲 vs 乙）」与「显式归属安排方不同（张三安排 / 帮李四 vs 其他来源）」两个场景。
 */
export function distinctRequesterConflict(fresh: TodoForSame, cand: TodoForSame): boolean {
  return distinctDmRequesterConflict(fresh, cand) || distinctAttributedRequesterConflict(fresh, cand);
}

export function hardMergeConflict(
  fresh: TodoForSame,
  cand: TodoForSame,
  entries?: readonly TimetableEntry[],
): boolean {
  return (
    distinctRequesterConflict(fresh, cand)
    || distinctCourseActivityConflict(fresh, cand)
    || distinctCourseNameConflict(fresh, cand, entries)
    || distinctDivisionSlotConflict(fresh, cand)
    || distinctMilestoneObligationConflict(fresh, cand)
    || distinctTimeWindowConflict(fresh, cand)
  );
}

export function distinctScheduledSessionConflict(fresh: TodoForSame, cand: TodoForSame): boolean {
  if (!fresh.dueAt || !cand.dueAt) return false;
  if (fresh.dayOnly || cand.dayOnly) return false;
  if (RESCHEDULE_PHRASE_RE.test(fresh.quote ?? "") || RESCHEDULE_PHRASE_RE.test(fresh.what ?? "")) return false;
  const ta = Date.parse(fresh.dueAt);
  const tb = Date.parse(cand.dueAt);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return false;
  return appDayKey(ta) !== appDayKey(tb);
}

export interface ChatPick { what: string; quote: string; mine: boolean; when?: string; clock?: string; dueAt?: string; dayOnly?: boolean; atMs?: number; file?: string }
export type PoolRef = { kind: "todo"; id: number } | { kind: "offer"; offerId?: number; itemIdx?: number } | { kind: "pick"; i: number };

export type SameFinder = (fresh: TodoForSame, pool: readonly TodoForSame[]) => Promise<number | null>;

export async function planPicks<P extends ChatPick>(
  picks: readonly P[], pool: readonly (TodoForSame & { ref: PoolRef })[], find: SameFinder, from?: string,
): Promise<{ kept: P[]; toTodo: { pick: P; id: number }[]; dropped: { pick: P; what: string; offerId?: number; itemIdx?: number }[] }> {
  const kept: P[] = [];
  const toTodo: { pick: P; id: number }[] = [];
  const dropped: { pick: P; what: string; offerId?: number; itemIdx?: number }[] = [];
  const all: (TodoForSame & { ref: PoolRef })[] = [...pool];
  for (const p of picks) {
    const k = all.length ? await find({ what: p.what, quote: p.quote, ...(from ? { from } : {}), ...(p.atMs ? { said: appMdHm(p.atMs) } : {}), ...(p.dueAt && !p.clock ? { dueAt: p.dueAt, dayOnly: !!p.dayOnly } : {}) }, all) : -1;
    const hit = k !== null && k >= 0 ? all[k] : null;
    if (hit?.ref.kind === "todo") { toTodo.push({ pick: p, id: hit.ref.id }); continue; }
    if (hit?.ref.kind === "offer") {
      dropped.push({
        pick: p,
        what: hit.what,
        ...(hit.ref.offerId !== undefined ? { offerId: hit.ref.offerId, itemIdx: hit.ref.itemIdx } : {}),
      });
      continue;
    }
    if (hit?.ref.kind === "pick") {
      const j = hit.ref.i;
      const cur = kept[j];
      const freshDue = p.dueAt && !p.clock ? { dueAt: p.dueAt, dayOnly: !!p.dayOnly } : {};
      const freshPickObj: TodoForSame = { what: p.what, quote: p.quote, ...(from ? { from } : {}), ...freshDue };
      const curPickObj: TodoForSame = { what: cur.what, quote: cur.quote, ...(from ? { from } : {}), dueAt: cur.dueAt, dayOnly: cur.dayOnly };
      if (hardMergeConflict(freshPickObj, curPickObj) || distinctScheduledSessionConflict(freshPickObj, curPickObj)) {
        all.push({ what: p.what, quote: p.quote, ...(from ? { from } : {}), ...(p.atMs ? { said: appMdHm(p.atMs) } : {}), ...freshDue, ref: { kind: "pick", i: kept.length } });
        kept.push(p);
        continue;
      }
      kept[j] = {
        ...cur,
        quote: `${cur.quote}；${p.quote}`,
        ...(cur.when || !p.when ? {} : { when: p.when }),
        ...(cur.dueAt || !p.dueAt ? {} : { dueAt: p.dueAt, ...(p.dayOnly !== undefined ? { dayOnly: p.dayOnly } : {}) }),
        ...(cur.file || !p.file ? {} : { file: p.file }),
      };
      continue;
    }
    all.push({
      what: p.what,
      quote: p.quote,
      ...(from ? { from } : {}),
      ...(p.atMs ? { said: appMdHm(p.atMs) } : {}),
      ...(p.dueAt && !p.clock ? { dueAt: p.dueAt, dayOnly: !!p.dayOnly } : {}),
      ref: { kind: "pick", i: kept.length },
    });
    kept.push(p);
  }
  return { kept, toTodo, dropped };
}
