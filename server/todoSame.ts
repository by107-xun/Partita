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
只用一个标准：他把其中一条做完了，另一条是不是也就跟着完了、不用再做？是 → 同一件事；还得另外再做一趟 → 不是。
所以：换了说法、后来补了时间地点、别人又提醒了一次、一场活动拆成「几点」一条「在哪」一条 → 是同一件事。
课堂/群聊里先记下的某门课作业或项目，后来教务/学习平台（如学习通/雨课堂等）又发了同一门课的作业通知 → 是同一件事。
群聊里先记下的「查看/打开/填写某群里的小程序/文档/问卷」占位待办，后来通过截图或看屏读出该小程序里的具体任务与截止时间 → 是同一件事（合并升级，不要另建一条）。
同一会话短时间内（几分钟到半小时内）先泛说一件事、紧接着把同一件事具体细化到地点或具体分工（如先说「一起打扫卫生」，紧接着说「去某处擦剩下的玻璃」；先说「聊聊方案」，接着说「看第二页预算」）→ 是同一件事。
两个人各托他办一件同类的事（哪怕都是同一天办同类物件，如甲托办甲的报销单/快递/签字，乙另托送乙桌上的报销单/快递/签字，只要托办人或物件来源不同就得办两份）、同一个人交代的两件不同的事、不同课程的作业/汇报/PPT（如「公共政策实务」vs「技术评估方法」、「行业法规实务」vs「技术评估方法」）、同一门课的不同交付/里程碑（如课堂现场汇报/上台 vs 另一截止日的文字版报告/小论文提交；或同课不同分工部分如第1-3部分 vs 第7-9部分）、同一门课的不同场次或不同性质活动（如签到/考勤/点名/投票/抢答 vs 作业/项目/汇报/考试，或平时作业 vs 考试）、排班表/巡考表/考试安排里不同日期或不同场次的班次（如 1月4日 14:00 场次 vs 1月6日 9:00 场次）、不同考务岗位（如「巡考」vs「帮忙监考」）、去同一个地方办不同的事、同一个活动里要另外做的准备（带东西、交材料、填表、交钱）跟到场本身 → 不是。拿不准就答 0。只输出 JSON：{"same": 编号}，没有同一件事就是 {"same": 0}。`;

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

export function distinctDutyRoleConflict(fresh: TodoForSame, cand: TodoForSame): boolean {
  const a = String(fresh.what ?? "");
  const b = String(cand.what ?? "");
  const aPatrol = /巡考/.test(a) && !/监考/.test(a);
  const bPatrol = /巡考/.test(b) && !/监考/.test(b);
  const aProctor = /监考/.test(a) && !/巡考/.test(a);
  const bProctor = /监考/.test(b) && !/巡考/.test(b);
  return (aPatrol && bProctor) || (aProctor && bPatrol);
}

export function distinctScheduledShiftConflict(fresh: TodoForSame, cand: TodoForSame): boolean {
  if (!distinctScheduledSessionConflict(fresh, cand)) return false;
  if (RESCHEDULE_PHRASE_RE.test(cand.quote ?? "") || RESCHEDULE_PHRASE_RE.test(cand.what ?? "")) return false;
  if (/按第二天算的/.test(`${fresh.quote ?? ""} ${cand.quote ?? ""}`)) return false;
  return SCHEDULED_DUTY_OR_SHIFT_RE.test(fresh.what ?? "") && SCHEDULED_DUTY_OR_SHIFT_RE.test(cand.what ?? "");
}

export function hardMergeConflict(
  fresh: TodoForSame,
  cand: TodoForSame,
  entries?: readonly TimetableEntry[],
): boolean {
  return (
    distinctDmRequesterConflict(fresh, cand)
    || distinctCourseActivityConflict(fresh, cand)
    || distinctCourseNameConflict(fresh, cand, entries)
    || distinctDivisionSlotConflict(fresh, cand)
    || distinctMilestoneObligationConflict(fresh, cand)
    || distinctDutyRoleConflict(fresh, cand)
    || distinctScheduledShiftConflict(fresh, cand)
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
      if (distinctScheduledSessionConflict({ what: p.what, quote: p.quote, ...freshDue }, { what: cur.what, quote: cur.quote, dueAt: cur.dueAt, dayOnly: cur.dayOnly })) {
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
