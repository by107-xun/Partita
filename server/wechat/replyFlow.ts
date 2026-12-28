import { critiquesAssistantOutput } from "../observed/outputFeedback";
import fs from "node:fs";
import path from "node:path";
import type { WorkTask } from "../../shared/protocol";
import { ASCII_TOPIC_STOP } from "../chatCard";
import type { EventCard } from "../observed/eventCards";
import { appAddDays, appDayKey, appHm } from "../timezone";

export interface FlowPerson {
  label: string;
  aliases?: readonly string[];
  groups: readonly string[];
  courseNames?: readonly string[];
}

export interface GroupEvidenceRow {
  content: string;
  context_json?: string | null;
  captured_at: number;
}

const FLOW_STOP = new Set([
  "今天", "昨天", "明天", "后天", "前天", "这周", "上周", "下周", "现在", "刚才", "一下", "什么", "怎么",
  "这个", "那个", "是不是", "有没有", "可以", "不是", "就是", "真的", "还是", "或者", "因为", "所以", "如果", "但是",
  "笑死", "笑死了", "哈哈", "哈哈哈", "好的", "收到", "没问题", "谢谢", "确实", "感觉", "应该", "可能", "知道",
  "看看", "问下", "一下", "一点", "事情", "东西", "那边", "这边", "咱们", "我们", "你们", "他们", "已经", "还没",
  "微信", "消息", "图片", "语音", "表情", "视频", "文件", "链接", "群里", "私聊",
]);

const CARD_FLOW_WINDOW_MS = 14 * 86400_000;
const GROUP_FLOW_WINDOW_MS = 7 * 86400_000;
const WORK_FLOW_WINDOW_MS = 48 * 3600_000;

export function flowTokens(texts: readonly string[]): string[] {
  const joined = texts.join(" ");
  const out = new Set<string>();
  for (const m of joined.matchAll(/[A-Za-z][A-Za-z0-9_+-]{2,20}/g)) {
    const w = m[0].toLowerCase();
    if (!ASCII_TOPIC_STOP.has(w)) out.add(w);
  }
  for (const seg of joined.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    if (seg.length <= 4) {
      if (!FLOW_STOP.has(seg)) out.add(seg);
      continue;
    }
    for (let i = 0; i <= seg.length - 2; i++) {
      const bi = seg.slice(i, i + 2);
      if (!FLOW_STOP.has(bi)) out.add(bi);
      if (i <= seg.length - 3) {
        const tri = seg.slice(i, i + 3);
        if (!FLOW_STOP.has(tri)) out.add(tri);
      }
    }
  }
  return [...out].slice(0, 48);
}

function overlapCount(tokens: readonly string[], hay: string): number {
  if (!tokens.length || !hay) return 0;
  const low = hay.toLowerCase();
  let n = 0;
  for (const t of tokens) if (low.includes(t)) n++;
  return n;
}

function personNamesOf(p: FlowPerson): string[] {
  return [...new Set([p.label, ...(p.aliases ?? [])].map((s) => s.trim()).filter((s) => s.length >= 2))];
}

function groupNameInWhere(where: string): string {
  return /微信群「([^」]+)」/.exec(where)?.[1]?.trim() ?? "";
}

function privatePeerInWhere(where: string): string {
  return /微信·([^，,）)\s]+)/.exec(where)?.[1]?.trim() ?? "";
}

function normSubjectCore(s: string): string {
  return String(s || "")
    .replace(/[（(][^）)]*[）)]/g, "")
    .replace(/(?:\d+班|第?[一二三四五六七八九十\d]+组|小组作业|组长群|课程群|通知群|作业群|实务|小组|群)$/g, "")
    .replace(/[\s\-—_·:：,，。！？!?/\\]+/g, "")
    .toLowerCase()
    .trim();
}

const GENERIC_GROUP_SUBJECT_RE = /^(?:测试|默认|闲聊|通知|文件|学习|作业|小组|项目|研究|研究生|同学|朋友|家人|宿舍|寝室|班级|学院|学校|大学|福利|粉丝|外卖|拼单|会员)$/;

export function buildKnownSubjects(person: Pick<FlowPerson, "groups" | "courseNames">): string[] {
  const out = new Set<string>();
  for (const raw of [...(person.courseNames ?? []), ...(person.groups ?? [])]) {
    const core = normSubjectCore(raw);
    if (core.length < 3 || GENERIC_GROUP_SUBJECT_RE.test(core)) continue;
    out.add(core);
  }
  return [...out];
}

function textMentionsSubject(normText: string, subject: string): boolean {
  if (!normText || subject.length < 3) return false;
  if (normText.includes(subject)) return true;
  if (subject.length >= 4 && normText.includes(subject.slice(0, 4))) return true;
  return false;
}

export function detectExplicitSubjectScope(
  threadTexts: readonly string[],
  knownSubjects: readonly string[],
): Set<string> {
  const scope = new Set<string>();
  if (!knownSubjects.length || !threadTexts.length) return scope;
  const hay = normSubjectCore(threadTexts.join(" "));
  if (!hay) return scope;
  for (const subj of knownSubjects) {
    if (textMentionsSubject(hay, subj)) scope.add(subj);
  }
  return scope;
}

export function conflictsWithExplicitScope(
  candidateText: string,
  explicitScope: ReadonlySet<string>,
  knownSubjects: readonly string[],
): boolean {
  if (!explicitScope.size || !candidateText) return false;
  const hay = normSubjectCore(candidateText);
  if (!hay) return false;
  for (const active of explicitScope) {
    if (textMentionsSubject(hay, active)) return false;
  }
  for (const other of knownSubjects) {
    if (explicitScope.has(other)) continue;
    let overlapsActive = false;
    for (const active of explicitScope) {
      if (active.includes(other) || other.includes(active)) { overlapsActive = true; break; }
    }
    if (overlapsActive) continue;
    if (textMentionsSubject(hay, other)) return true;
  }
  return false;
}

export function datedFlowText(text: string, sourceAt: number, now: number): string | null {
  const day = appDayKey(sourceAt), today = appDayKey(now);
  if (day === today) return text;
  if (/(?:下|这|本)(?:周|星期|礼拜)|今晚|今早|今晨|这两天|明早|明晚|明晨/.test(text)) return null;
  let expired = false;
  const dated = text.replace(/今天|今日|明天|明日|后天/g, word => {
    const offset = word === "后天" ? 2 : word.startsWith("明") ? 1 : 0;
    const date = appDayKey(appAddDays(sourceAt, offset));
    if (date < today) expired = true;
    return date;
  });
  return expired ? null : dated;
}

export function eventCardFlowLines(
  cards: readonly EventCard[],
  person: FlowPerson,
  incomingTexts: readonly string[],
  now: number,
  max = 3,
  closed: ReadonlySet<string> = new Set(),
): { lines: string[]; matchedFolders: string[] } {
  const names = personNamesOf(person);
  const groupSet = new Set(person.groups.map((g) => g.trim()).filter(Boolean));
  const knownSubjects = buildKnownSubjects(person);
  const explicitScope = detectExplicitSubjectScope(incomingTexts, knownSubjects);
  const qTokens = flowTokens(incomingTexts);
  const scored: { card: EventCard; score: number; line: string }[] = [];

  for (const c of cards) {
    if (c.notMine || c.verdict === "wrong") continue;
    const sec = c as EventCard & { localOnly?: boolean; domain?: "life" | "work" };
    if (sec.localOnly === true || sec.domain === "work") continue;
    if (now - c.endAt > CARD_FLOW_WINDOW_MS || closed.has(c.title)) continue;
    const titleSource = c.sources.find(s => s.title === c.title);
    if (titleSource && closed.has(titleSource.key)) continue;
    const title = datedFlowText(c.title, titleSource?.atMs ?? c.at, now);
    if (!title) continue;

    const privPeers = c.sources.map((s) => privatePeerInWhere(s.where)).filter(Boolean);
    const hasForeignPrivateOnly = privPeers.length > 0 && c.sources.every((s) => {
      const pp = privatePeerInWhere(s.where);
      return pp && !names.some((n) => pp === n || pp.includes(n));
    });
    if (hasForeignPrivateOnly) continue;

    const hasDirectPerson = c.sources.some((s) => {
      const pp = privatePeerInWhere(s.where);
      const hay = `${s.where} ${s.title} ${s.quote}`;
      return (pp && names.some((n) => pp === n || pp.includes(n))) || names.some((n) => hay.includes(n));
    });
    const hasSharedGroup = c.sources.some((s) => {
      const g = groupNameInWhere(s.where);
      return !!g && groupSet.has(g);
    });
    const foreignGroups = c.sources.map((s) => groupNameInWhere(s.where)).filter((g) => g && !groupSet.has(g));
    const circleSafe = hasDirectPerson || hasSharedGroup || (privPeers.length === 0 && foreignGroups.length === 0);
    if (!circleSafe) continue;

    const cardHay = [
      c.title,
      ...c.sources.map((s) => `${s.where} ${s.title} ${s.quote}`),
      ...(c.files ?? []).map((f) => f.name),
    ].join(" ");
    if (conflictsWithExplicitScope(cardHay, explicitScope, knownSubjects)) continue;
    const hits = overlapCount(qTokens, cardHay);

    if (hits === 0) continue;
    if (!hasDirectPerson && !hasSharedGroup && hits < 2) continue;

    const safeSources = [...c.sources]
      .filter((s) => {
        if (s.said === "no" || closed.has(s.key) || closed.has(s.title) || critiquesAssistantOutput(s.quote) || !datedFlowText(s.title, s.atMs, now)) return false;
        const pp = privatePeerInWhere(s.where);
        if (pp && !names.some((n) => pp === n || pp.includes(n))) return false;
        const g = groupNameInWhere(s.where);
        if (g && !groupSet.has(g)) return false;
        return true;
      })
      .sort((a, b) => b.atMs - a.atMs)
      .slice(0, 2);

    if (!safeSources.length) continue;
    const bits: string[] = [];
    if (safeSources.length) {
      const latest = safeSources[0];
      const tag = latest.where ? `（${latest.where} ${appDayKey(latest.atMs).slice(5)}）` : `（${appDayKey(latest.atMs).slice(5)}）`;
      bits.push(`最新动态：${datedFlowText(latest.title, latest.atMs, now)!.slice(0, 52)}${tag}`);
    }
    if (c.files?.length) {
      bits.push(`${c.filesDone ? "电脑已有疑已完成文件" : "电脑相关文件"}：${c.files[0].name.slice(0, 36)}`);
    }
    if (c.task?.folder) {
      bits.push(`已交帮办处理（${c.task.agent || "助手"}）`);
    }
    if (!bits.length) continue;

    const score = hits * 10 + (hasDirectPerson ? 6 : 0) + (hasSharedGroup ? 4 : 0) + (c.filesDone || c.task ? 2 : 0) + (now - c.endAt <= 2 * 86400_000 ? 2 : 0);
    scored.push({
      card: c,
      score,
      line: `· [事件卡] ${title.slice(0, 46)}｜${bits.join("；")}`,
    });
  }

  scored.sort((a, b) => b.score - a.score || b.card.endAt - a.card.endAt);
  const picked = scored.slice(0, max);
  const matchedFolders = picked.map((x) => x.card.task?.folder?.trim() || "").filter(Boolean);
  return { lines: picked.map((x) => x.line), matchedFolders };
}

const TRIVIAL_GROUP_MSG_RE = /^(?:[0-9]{1,3}|ok|okay|好的?|行|嗯+|哦+|收到|谢谢|哈哈+|笑死|\[[^\]]{1,10}\])[!！。.~～]*$/i;

export function sharedGroupFlowLines(
  rows: readonly GroupEvidenceRow[],
  person: FlowPerson,
  incomingTexts: readonly string[],
  now: number,
  max = 4,
): string[] {
  const groupSet = new Set(person.groups.map((g) => g.trim()).filter(Boolean));
  if (!groupSet.size || !rows.length) return [];
  const names = personNamesOf(person);
  const knownSubjects = buildKnownSubjects(person);
  const explicitScope = detectExplicitSubjectScope(incomingTexts, knownSubjects);
  const qTokens = flowTokens(incomingTexts);
  const incomingJoined = incomingTexts.join(" ").replace(/\s+/g, "");
  const seen = new Set<string>();
  const scored: { score: number; at: number; line: string }[] = [];

  for (const r of rows) {
    if (now - r.captured_at > GROUP_FLOW_WINDOW_MS) continue;
    let ctx: { channel?: string; sourceLabel?: string; groupId?: string; localOnly?: boolean; domain?: string } = {};
    try { ctx = JSON.parse(r.context_json || "{}") as typeof ctx; } catch { continue; }
    if (ctx.localOnly === true || ctx.domain === "work") continue;
    if (ctx.channel !== "chat") continue;
    if (!String(ctx.groupId || "").includes("@chatroom")) continue;
    const grp = String(ctx.sourceLabel || "").trim();
    if (!grp || !groupSet.has(grp)) continue;

    const clean = String(r.content || "").replace(/\s+/g, " ").trim();
    const original = clean.includes("：") ? clean.slice(clean.indexOf("：") + 1).trim() : clean;
    const body = datedFlowText(original, r.captured_at, now);
    if (!body || critiquesAssistantOutput(body) || body.length < 4 || TRIVIAL_GROUP_MSG_RE.test(body)) continue;
    if (incomingJoined && incomingJoined.includes(body.slice(0, 14))) continue;
    if (conflictsWithExplicitScope(`${grp} ${body}`, explicitScope, knownSubjects)) continue;
    const dedup = `${grp}|${body.slice(0, 32)}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);

    const hits = overlapCount(qTokens, `${grp} ${body}`);
    const mentionsPeer = names.some((n) => clean.includes(n));
    const recent24h = now - r.captured_at <= 24 * 3600_000;
    const groupMatchesExplicitScope = explicitScope.size === 0 || [...explicitScope].some((s) => textMentionsSubject(normSubjectCore(`${grp} ${body}`), s));
    if (hits === 0 && !(mentionsPeer && recent24h && groupMatchesExplicitScope)) continue;

    const stamp = `${appDayKey(r.captured_at).slice(5)} ${appHm(r.captured_at)}`;
    scored.push({
      score: hits * 10 + (mentionsPeer ? 4 : 0) + (recent24h ? 2 : 0),
      at: r.captured_at,
      line: `· [共同群「${grp}」 ${stamp}] ${clean.slice(0, 96)}`,
    });
  }

  return scored
    .sort((a, b) => b.score - a.score || b.at - a.at)
    .slice(0, max)
    .map((x) => x.line);
}

export function extractWorkConclusion(output: string, reportSummary = ""): string {
  const rep = reportSummary.replace(/\s+/g, " ").trim();
  if (rep.length >= 8) return rep.slice(0, 130);
  const lines = String(output || "")
    .replace(/\u001b\[[0-9;]*m/g, "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s•·\-*#]+/, "").replace(/\s+/g, " ").trim())
    .filter((l) => l.length >= 6 && !/^(?:stdout|stderr|exit|running|done|```|\{|\[)/i.test(l));
  if (!lines.length) return "";
  const hit = [...lines].reverse().find((l) => /(?:结论|结果|核对|对得上|对不上|已完成|已定稿|发现|没有|确认|整理完)/.test(l));
  return (hit ?? lines[lines.length - 1]).slice(0, 130);
}

export function workResultFlowLines(
  tasks: readonly (Pick<WorkTask, "id" | "input" | "status" | "output" | "endedAt" | "cwd"> & { reportSummary?: string; localOnly?: boolean; domain?: "life" | "work" })[],
  person: FlowPerson,
  incomingTexts: readonly string[],
  matchedCardFolders: readonly string[],
  otherPeopleNames: readonly string[],
  now: number,
  max = 2,
): string[] {
  const names = personNamesOf(person);
  const folderSet = new Set(matchedCardFolders.map((f) => f.trim().toLowerCase()).filter(Boolean));
  const knownSubjects = buildKnownSubjects(person);
  const explicitScope = detectExplicitSubjectScope(incomingTexts, knownSubjects);
  const qTokens = flowTokens(incomingTexts);
  const scored: { score: number; at: number; line: string }[] = [];

  for (const t of tasks) {
    if (t.status !== "done") continue;
    if (t.localOnly === true || t.domain === "work") continue;
    const endedMs = Date.parse(t.endedAt || "");
    if (!Number.isFinite(endedMs) || now - endedMs > WORK_FLOW_WINDOW_MS) continue;
    if (conflictsWithExplicitScope(`${t.input} ${t.reportSummary ?? ""}`, explicitScope, knownSubjects)) continue;

    const folderHit = !!t.cwd && folderSet.has(t.cwd.trim().toLowerCase());
    const nameHit = names.some((n) => t.input.includes(n));
    const hits = overlapCount(qTokens, `${t.input} ${t.reportSummary ?? ""}`);

    if (!folderHit && !nameHit) {
      if (hits < 2) continue;
      const foreign = otherPeopleNames.some((o) => o.length >= 2 && !names.includes(o) && t.input.includes(o));
      if (foreign) continue;
    }

    const conclusion = extractWorkConclusion(t.output, t.reportSummary);
    if (!conclusion) continue;

    const stamp = `${appDayKey(endedMs).slice(5)} ${appHm(endedMs)}`;
    const briefInput = t.input.replace(/\s+/g, " ").trim().slice(0, 44);
    scored.push({
      score: (folderHit ? 20 : 0) + (nameHit ? 12 : 0) + hits * 6,
      at: endedMs,
      line: `· [近期帮办已完成 ${stamp}] ${briefInput} → ${conclusion}`,
    });
  }

  return scored
    .sort((a, b) => b.score - a.score || b.at - a.at)
    .slice(0, max)
    .map((x) => x.line);
}

export function readWorkReportSummary(cwd?: string): string {
  const dir = (cwd || "").trim();
  if (!dir) return "";
  try {
    const p = path.join(dir, "自查报告.json");
    if (!fs.existsSync(p)) return "";
    const j = JSON.parse(fs.readFileSync(p, "utf8")) as { summary?: unknown; conclusion?: unknown };
    const s = String(j?.summary ?? j?.conclusion ?? "").replace(/\s+/g, " ").trim();
    return s.slice(0, 140);
  } catch {
    return "";
  }
}
