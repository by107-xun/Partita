import { chatEvidence, listObserved, observedReady } from "../observed/store";
import { privacyOn } from "../privacy";
import { openTodos, type TodoRow } from "../todos";
import { pendingOffers } from "../screenrec/offers";
import { timetable } from "../schedule/store";
import { appMdHm } from "../timezone";
import { isLightweightMiniProgramTodo } from "../todoLogic";
export { isLightweightMiniProgramTodo };

export const MINI_MATCH_LOOKBACK_MS = 14 * 86400_000;

const APP_CANONICAL_RULES: readonly [string, RegExp][] = [
  ["kdocs", /(?:金山文档|wps云文档|wps文档|kdocs)/i],
  ["qqdocs", /(?:腾讯文档|docs\.qq)/i],
  ["qqform", /(?:腾讯收集表|微信收集表|收集表)/i],
  ["survey", /(?:问卷星|腾讯问卷|金数据|麦客|表单大师|问卷调查|wjx)/i],
  ["chaoxing", /(?:学习通|超星|chaoxing)/i],
  ["yuketang", /(?:雨课堂|yuketang|荷塘雨课堂|长江雨课堂)/i],
  ["vote", /(?:群投票|微信投票|投票助手)/i],
  ["solitaire", /(?:接龙管家|群接龙|报名接龙|报名工具|小打卡)/i],
  ["draw", /(?:群抽签|抽签帮手|抽签助手|随机抽签|抽签|已抽中|中签|完成分工)/i],
  ["feishu", /(?:飞书文档|飞书|feishu)/i],
  ["meeting", /(?:腾讯会议|meeting\.tencent)/i],
];

const UI_STOP_TOKENS = new Set([
  "返回", "分享", "转发", "更多", "取消", "确定", "完成", "登录", "微信", "小程序", "全部", "首页", "我的",
  "设置", "保存", "下载", "上传", "编辑", "删除", "搜索", "关闭", "打开", "查看", "详情", "提交", "确认",
  "中国移动", "中国联通", "中国电信", "wifi", "5g", "4g", "微信群", "手机截图", "截图", "图片", "文件",
  "上午", "下午", "晚上", "今天", "昨天", "明天", "星期", "小时", "分钟",
]);

export function canonicalAppsOf(text: string): string[] {
  const s = String(text || "");
  const out: string[] = [];
  for (const [id, re] of APP_CANONICAL_RULES) {
    if (re.test(s)) out.push(id);
  }
  return out;
}

export function extractAnchorTokens(text: string): Set<string> {
  const clean = String(text || "")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\[(?:小程序|链接|文件|图片|语音|视频|表情)(?:·[^\]]*)?\]/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  const out = new Set<string>();
  for (const seg of clean.split(/\s+/)) {
    const low = seg.toLowerCase();
    if (low.length < 2 || UI_STOP_TOKENS.has(low)) continue;
    if (/^[a-z0-9]+$/.test(low)) {
      if (low.length >= 3 && !/^\d+$/.test(low)) out.add(low);
      continue;
    }
    if (low.length <= 6) {
      out.add(low);
    }
    if (/[\u4e00-\u9fff]/.test(low) && low.length >= 3) {
      const cap = Math.min(low.length, 32);
      for (let i = 0; i + 2 <= cap; i++) {
        const bi = low.slice(i, i + 2);
        if (!UI_STOP_TOKENS.has(bi)) out.add(bi);
      }
      for (let i = 0; i + 3 <= cap; i++) {
        const tri = low.slice(i, i + 3);
        if (!UI_STOP_TOKENS.has(tri)) out.add(tri);
      }
    }
  }
  return out;
}

function normCourse(s: string): string {
  return String(s || "")
    .replace(/[（(][^）)]*[）)]/g, "")
    .replace(/(?:\d+班|第?[一二三四五六七八九十\d]+组|小组作业|组长群|课程群|通知群|作业群|小组|群)$/g, "")
    .replace(/[\s\-—_·:：,，。！？!?/\\]+/g, "")
    .toLowerCase()
    .trim();
}

export interface ChatAnchorRecord {
  sourceLabel: string;
  text: string;
  atMs: number;
}

export interface TodoAnchorRecord {
  id: number;
  what: string;
  originNote: string;
  dueAt?: string;
}

export interface OfferAnchorRecord {
  id: number;
  source: string;
  title: string;
  text: string;
  atMs: number;
}

export interface MiniProgramMatchInput {
  text: string;
  desc?: string;
  windowTitle?: string;
  atMs: number;
}

export interface MiniProgramMatchResult {
  beforeLines: string[];
  matchedSourceLabel?: string;
  matchedCourse?: string;
  matchedTodoIds: number[];
}

function recencyTieBonus(deltaMs: number): number {
  const abs = Math.abs(deltaMs);
  if (abs <= 2 * 3600_000) return 1.2;
  if (abs <= 48 * 3600_000) return 0.8;
  if (abs <= 7 * 86400_000) return 0.4;
  return 0.1;
}

const GENERIC_ASSIGNMENT_SHOT_RE = /(?:综合作业|阶段作业|平时作业|期末作业|实验报告|章节测验|在线测试|随堂测验|讨论题|课后作业|课程作业|小组作业|大作业|继续答题|截止时间)/;
const GENERIC_BRACKET_TAG_RE = /^(?:通知|提醒|学习通知|作业通知|重要通知|系统通知|学习通|超星|雨课堂|智慧树|微信|小程序|公告|温馨提示)$/;

export function extractCourseOrProjectFromTitle(text: string): string {
  const s = String(text || "");
  for (const m of s.matchAll(/《([^》\n]{2,32})》/g)) {
    const v = m[1].trim();
    if (v.length >= 2 && !GENERIC_BRACKET_TAG_RE.test(v)) return v;
  }
  for (const m of s.matchAll(/【([^】\n]{2,26})】/g)) {
    const v = m[1].trim();
    if (v.length >= 2 && !GENERIC_BRACKET_TAG_RE.test(v) && !/(?:验证码|银行|快递|移动|联通|电信)/.test(v)) return v;
  }
  return "";
}

export function matchMiniProgramAnchors(
  input: MiniProgramMatchInput,
  pool: {
    chatLines: readonly ChatAnchorRecord[];
    notifyLines?: readonly ChatAnchorRecord[];
    openTodos?: readonly TodoAnchorRecord[];
    pendingOffers?: readonly OfferAnchorRecord[];
    courseNames?: readonly string[];
  },
): MiniProgramMatchResult {
  const appBlob = [input.windowTitle ?? "", input.desc ?? "", input.text ?? ""].filter(Boolean).join("\n");
  const textBlob = [input.windowTitle ?? "", input.text ?? ""].filter(Boolean).join("\n");
  if (appBlob.trim().length < 4) return { beforeLines: [], matchedTodoIds: [] };

  const inputApps = new Set(canonicalAppsOf(appBlob));
  const inputTokens = extractAnchorTokens(textBlob || appBlob);
  const blobNorm = normCourse(textBlob || appBlob);

  let matchedCourse: string | undefined;
  const courseCores: { raw: string; core: string }[] = [];
  for (const c of pool.courseNames ?? []) {
    const core = normCourse(c);
    if (core.length < 3) continue;
    courseCores.push({ raw: c, core });
    if (!matchedCourse && (blobNorm.includes(core) || (core.length >= 4 && blobNorm.includes(core.slice(0, 4))))) {
      matchedCourse = c;
    }
  }

  const overlapScore = (candText: string): number => {
    const cTokens = extractAnchorTokens(candText);
    if (!cTokens.size || !inputTokens.size) return 0;
    let hits = 0;
    for (const t of cTokens) {
      if (inputTokens.has(t)) hits += t.length >= 3 ? 2 : 1;
    }
    return Math.min(10, hits * 1.1);
  };

  const matchedTodoIds: number[] = [];
  const todoLinkedGroups = new Set<string>();
  const scoredTodos: { line: string; score: number; id?: number; group?: string }[] = [];
  for (const t of pool.openTodos ?? []) {
    const tBlob = `${t.what} ${t.originNote}`;
    const appHit = canonicalAppsOf(tBlob).some((a) => inputApps.has(a));
    const tok = overlapScore(tBlob);
    const light = isLightweightMiniProgramTodo(t.what, t.originNote);
    const courseHit = Boolean(matchedCourse && normCourse(tBlob).includes(normCourse(matchedCourse).slice(0, 4)));
    const score = tok + (appHit ? 4.0 : 0) + (courseHit ? 4.0 : 0) + (light && (appHit || tok >= 1.1 || courseHit) ? 2.5 : 0);
    if (score >= 4.0) {
      const grp = /微信群「([^」]+)」|「([^」]+)」群/.exec(tBlob);
      const group = (grp?.[1] || grp?.[2] || "").trim();
      if (group && (light || score >= 6.0)) todoLinkedGroups.add(group);
      scoredTodos.push({
        id: t.id,
        score,
        group,
        line: `关联挂着待办（#${t.id}${light ? "·待补全的小程序核查项" : ""}）：${t.what}${t.dueAt ? `（原时间 ${t.dueAt.slice(0, 16)}）` : ""}`,
      });
    }
  }
  for (const o of pool.pendingOffers ?? []) {
    const oBlob = `${o.source} ${o.title} ${o.text}`;
    const appHit = canonicalAppsOf(oBlob).some((a) => inputApps.has(a));
    const tok = overlapScore(oBlob);
    const light = isLightweightMiniProgramTodo(o.title, o.text);
    const score = tok + (appHit ? 4.0 : 0) + (light && (appHit || tok >= 1.1) ? 2.5 : 0);
    if (score >= 4.0) {
      const grp = /微信群「([^」]+)」|「([^」]+)」群/.exec(oBlob);
      const group = (grp?.[1] || grp?.[2] || "").trim();
      if (group && (light || score >= 6.0)) todoLinkedGroups.add(group);
      scoredTodos.push({
        score,
        group,
        line: `关联待确认卡片（${o.source}，${appMdHm(o.atMs)}）：${o.title}｜${o.text.slice(0, 80)}`,
      });
    }
  }
  scoredTodos.sort((a, b) => b.score - a.score);
  for (const x of scoredTodos.slice(0, 2)) {
    if (x.id !== undefined) matchedTodoIds.push(x.id);
  }

  const stripVisualBoilerplate = (s: string) => s.replace(/（画面：[^）]*）/g, " ").replace(/（当时前后在说：[\s\S]*$/g, " ");
  const scoredChats: { rec: ChatAnchorRecord; score: number }[] = [];
  for (const rec of pool.chatLines) {
    if (!rec.text || !rec.sourceLabel) continue;
    if (Math.abs(input.atMs - rec.atMs) > MINI_MATCH_LOOKBACK_MS) continue;
    const isMiniCard = rec.text.includes("[小程序");
    const isCardOrDoc = isMiniCard || /\[(?:链接|文件)|发来文件[：:]/.test(rec.text);
    const labelNorm = normCourse(rec.sourceLabel);
    const matchesMatchedCourse = Boolean(
      matchedCourse && labelNorm.length >= 3 && (normCourse(matchedCourse).includes(labelNorm) || labelNorm.includes(normCourse(matchedCourse))),
    );
    const cleanRecText = stripVisualBoilerplate(rec.text);
    const recApps = canonicalAppsOf(`${rec.sourceLabel} ${cleanRecText}`);
    const appHit = recApps.some((a) => inputApps.has(a));
    const tokScore = overlapScore(`${rec.sourceLabel} ${cleanRecText}`);
    const todoGroupHit = todoLinkedGroups.has(rec.sourceLabel);
    let score = tokScore;
    if (appHit) score += 4.5;
    if (matchesMatchedCourse) score += 4.5;
    if (isMiniCard && (appHit || tokScore >= 1.1 || todoGroupHit)) score += 3.5;
    else if (isCardOrDoc && (appHit || tokScore >= 2.2 || matchesMatchedCourse)) score += 1.5;
    if (todoGroupHit && (isMiniCard || appHit || tokScore >= 1.1)) score += 5.0;
    if (score < 3.3) continue;
    score += recencyTieBonus(input.atMs - rec.atMs);
    scoredChats.push({ rec, score });
  }
  scoredChats.sort((a, b) => b.score - a.score || b.rec.atMs - a.rec.atMs);

  const pickedChats: { rec: ChatAnchorRecord; score: number }[] = [];
  const seenSources = new Set<string>();
  for (const item of scoredChats) {
    if (seenSources.has(item.rec.sourceLabel)) continue;
    seenSources.add(item.rec.sourceLabel);
    pickedChats.push(item);
    if (pickedChats.length >= 2) break;
  }

  const isGenericAssignmentShot = GENERIC_ASSIGNMENT_SHOT_RE.test(textBlob || appBlob);
  const scoredNotifies: { rec: ChatAnchorRecord; score: number; courseTitle: string }[] = [];
  for (const rec of pool.notifyLines ?? []) {
    if (!rec.text) continue;
    if (Math.abs(input.atMs - rec.atMs) > MINI_MATCH_LOOKBACK_MS) continue;
    const recApps = canonicalAppsOf(`${rec.sourceLabel} ${rec.text}`);
    const appHit = recApps.some((a) => inputApps.has(a));
    const tokScore = overlapScore(`${rec.sourceLabel} ${rec.text}`);
    const courseTitle = extractCourseOrProjectFromTitle(rec.text);
    const sameTaskPhrase = ["综合作业", "期末作业", "阶段作业", "平时作业", "实验报告", "章节测验", "课后作业", "小组作业", "大作业"]
      .some((kw) => (textBlob || appBlob).includes(kw) && rec.text.includes(kw));
    let score = tokScore;
    if (appHit) score += 4.5;
    if (sameTaskPhrase) score += 4.2;
    if (courseTitle && (sameTaskPhrase || appHit || (isGenericAssignmentShot && tokScore >= 2.2))) score += 2.0;
    if (score < 3.5) continue;
    score += recencyTieBonus(input.atMs - rec.atMs);
    scoredNotifies.push({ rec, score, courseTitle });
  }
  scoredNotifies.sort((a, b) => b.score - a.score || b.rec.atMs - a.rec.atMs);

  const topNotify = scoredNotifies[0];
  if (!matchedCourse && topNotify?.courseTitle) {
    matchedCourse = topNotify.courseTitle;
  }

  const beforeLines: string[] = [];
  if (matchedCourse) beforeLines.push(`关联课表/通知课程：${matchedCourse}`);
  if (topNotify) {
    beforeLines.push(`关联课程/项目通知（来自「${topNotify.rec.sourceLabel || "手机通知"}」，${appMdHm(topNotify.rec.atMs)}）：${topNotify.rec.text.slice(0, 160)}`);
  }
  for (const p of pickedChats) {
    beforeLines.push(`关联微信线索（来自「${p.rec.sourceLabel}」，${appMdHm(p.rec.atMs)}）：${p.rec.text.slice(0, 160)}`);
  }
  const topMatched = pickedChats[0];
  if (topMatched) {
    const TRIVIAL_CTX_RE = /^(?:[^：:\n]{1,20}[：:]\s*)?(?:ok+|okok|嗯+|好的?|行|可以|收到|em+|哈哈+|\[图片·还没看\]|\[表情\])[!！。.~～\s]*$/i;
    const neighbors = pool.chatLines
      .filter((c) =>
        c.sourceLabel === topMatched.rec.sourceLabel
        && c.text !== topMatched.rec.text
        && Math.abs(c.atMs - topMatched.rec.atMs) <= 3 * 3600_000
        && c.text.trim().length >= 8
        && !TRIVIAL_CTX_RE.test(c.text.trim()),
      )
      .sort((a, b) => {
        const rank = (s: string) => (/(?:作业|主题|小组|报告|汇报|说明|要求|部分|分工|提交|截止|ddl|word|ppt|\.doc|\.pdf)/i.test(s) ? 10 : 0) + Math.min(4, s.length / 40);
        return rank(b.text) - rank(a.text) || Math.abs(a.atMs - topMatched.rec.atMs) - Math.abs(b.atMs - topMatched.rec.atMs);
      })
      .slice(0, 2);
    for (const n of neighbors) {
      beforeLines.push(`同群相关讨论（来自「${topMatched.rec.sourceLabel}」，${appMdHm(n.atMs)}）：${n.text.replace(/\s+/g, " ").slice(0, 180)}`);
    }
  }
  for (const x of scoredTodos.slice(0, 1)) {
    beforeLines.push(x.line);
  }

  const topChat = pickedChats[0];
  if (!matchedCourse && topChat) {
    const lNorm = normCourse(topChat.rec.sourceLabel);
    const hit = courseCores.find((c) => lNorm.length >= 3 && (c.core.includes(lNorm) || lNorm.includes(c.core) || (lNorm.length >= 4 && c.core.startsWith(lNorm.slice(0, 4)))));
    if (hit) matchedCourse = hit.raw;
  }

  return {
    beforeLines: beforeLines.slice(0, 6),
    ...(topChat && topChat.score >= 5.5 ? { matchedSourceLabel: topChat.rec.sourceLabel } : {}),
    ...(matchedCourse ? { matchedCourse } : {}),
    matchedTodoIds,
  };
}

export function collectCrossChannelMiniProgramContext(
  input: MiniProgramMatchInput,
  opts: { localOnly?: boolean } = {},
): MiniProgramMatchResult {
  if (privacyOn() || opts.localOnly) return { beforeLines: [], matchedTodoIds: [] };
  const chatLines: ChatAnchorRecord[] = [];
  const notifyLines: ChatAnchorRecord[] = [];
  if (observedReady()) {
    try {
      const fromMs = Math.max(0, input.atMs - MINI_MATCH_LOOKBACK_MS);
      const raw = chatEvidence("", fromMs, input.atMs + 60_000, 600);
      for (const r of raw) {
        chatLines.push({ sourceLabel: r.sourceLabel, text: r.text, atMs: r.atMs });
      }
    } catch {  }
    try {
      const fromMs = Math.max(0, input.atMs - MINI_MATCH_LOOKBACK_MS);
      const rawNotify = listObserved({ channel: "notify", limit: 200 });
      for (const n of rawNotify) {
        if (n.localOnly) continue;
        if (n.fromMs < fromMs || n.fromMs > input.atMs + 60_000) continue;
        notifyLines.push({ sourceLabel: n.sourceLabel || "手机通知", text: n.statement, atMs: n.fromMs });
      }
    } catch {  }
  }
  let todos: TodoAnchorRecord[] = [];
  try {
    todos = openTodos(120)
      .filter((t: TodoRow) => t.origin !== "residue")
      .map((t: TodoRow) => ({ id: t.id, what: t.what, originNote: t.originNote, ...(t.dueAt ? { dueAt: t.dueAt } : {}) }));
  } catch {  }
  let offers: OfferAnchorRecord[] = [];
  try {
    offers = pendingOffers(input.atMs).flatMap((o) =>
      o.items.map((it) => ({ id: o.id, source: o.source, title: it.title, text: it.text, atMs: it.atMs || o.toMs })),
    );
  } catch {  }
  let courseNames: string[] = [];
  try {
    courseNames = [...new Set(timetable().map((e) => e.course).filter(Boolean))];
  } catch {  }
  return matchMiniProgramAnchors(input, { chatLines, notifyLines, openTodos: todos, pendingOffers: offers, courseNames });
}

export function recentWechatMiniProgramTitles(now = Date.now()): string[] {
  if (privacyOn() || !observedReady()) return [];
  try {
    const raw = chatEvidence("", Math.max(0, now - 7 * 86400_000), now + 60_000, 400);
    const out = new Set<string>();
    for (const r of raw) {
      if (!r.text.includes("[小程序")) continue;
      const m = /\[小程序(?:·([^\]]+))?\]\s*([^\r\n（(]{1,40})/.exec(r.text);
      if (m?.[1]?.trim()) out.add(m[1].trim());
      if (m?.[2]?.trim()) out.add(m[2].trim());
    }
    return [...out].slice(0, 40);
  } catch {
    return [];
  }
}
