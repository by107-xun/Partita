import { critiquesAssistantOutput } from "./outputFeedback";
import fs from "node:fs";
import type { JudgeChat } from "../judge/JudgeChat";
import { type OwnerDecision, readDecisions } from "../ownerDecisions";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import type { TaskMatter } from "../appTasks/folder";
import { type TodoRow, openTodos } from "../todos";
import { type EventTodo, backgroundExtractCloudAllowed, eventCloudJudge, eventTodoState, setEventTodoVerdict } from "./eventTodos";
import type { TimetableEntry } from "../schedule/logic";
import { timetable } from "../schedule/store";
import { courseNamesOf, coursesConflict, fixTeacherName } from "./materials";
import { mattersConflict } from "../matters/matcher";
import { listMatterCards } from "../matters/store";
import type { MatterCard } from "../matters/types";
import { type AttachDeps, type AttachTarget, type FoundMaterial, MAX_PER_RUN, attachMaterials, followMaterials } from "./materialsRun";
import { observedReady } from "./store";
import { fileIndexReady } from "../fileIndex";
import { withBrainPhase, yieldEventLoop } from "../eventLoopWatchdog";
import { chatLabelOf } from "../goals/ownDone";
import { parseChatSource } from "../channels/protocol";
import { isPromoNotification } from "../phone/notifications";
import { type ReadyFile, dirTail, findReadyFiles, looksDone } from "../readyFiles";

export const CARD_WINDOW_MS = 14 * 86400_000;
const KEEP_MS = 30 * 86400_000;
export const MAX_FRESH = 60;
export const RUN_EVERY_MS = 3 * 3600_000;

export interface CardSource {
  key: string;
  kind: "ask" | "event" | "todo";
  title: string;
  quote: string;
  where: string;
  atMs: number;
  said: "yes" | "no" | "open";
}

export interface EventCard {
  id: string;
  title: string;
  needsMaterial: boolean;
  at: number;
  endAt: number;
  sources: CardSource[];
  direct?: FoundMaterial[];
  background?: number;
  removed: FoundMaterial[];
  verdict?: "right" | "soso" | "wrong";
  notMine?: number;
  createdAt: number;
  checkedTo?: number;
  task?: { folder: string; agent: string; agentId?: string; at: number; handed?: string[]; newCount?: number };
  files?: ReadyFile[];
  filesDone?: boolean;
  todoRefinedSigs?: Record<string, string>;
}

export function cardCourses(c: Pick<EventCard, "title" | "sources">, entries: readonly TimetableEntry[] = timetable()): string[] {
  const fromTitle = courseNamesOf(c.title, entries);
  if (fromTitle.length) return fromTitle;
  return courseNamesOf(c.sources.map((s) => `${s.title} ${s.quote} ${s.where}`).join(" "), entries);
}
function sourceCourses(s: Pick<CardSource, "title" | "quote" | "where">, entries: readonly TimetableEntry[] = timetable()): string[] {
  return courseNamesOf(`${s.title} ${s.quote} ${s.where}`, entries);
}

export function cardTopic(c: Pick<EventCard, "title" | "sources">, entries: readonly TimetableEntry[] = timetable()): string {
  const strip = (s: CardSource) => { const label = chatLabelOf(s.where); return label ? s.title.split(label).join(" ") : s.title; };
  const base = [c.title, ...c.sources.map(strip)].join(" / ");
  const courses = cardCourses(c, entries).filter((name) => !base.includes(name));
  return courses.length ? `${base} / ${courses.join(" / ")}` : base;
}

export function refreshCardFiles(
  c: EventCard,
  now = Date.now(),
  entries: readonly TimetableEntry[] = timetable(),
  opts?: { probeFresh?: boolean },
): boolean {
  if (!fileIndexReady()) return false;
  const files = findReadyFiles(cardTopic(c, entries), c.at, now, 5, opts?.probeFresh ? { probeFresh: true } : undefined);
  const done = files.length ? looksDone(files[0], c.at, c.title) : false;
  const key = (fs: readonly ReadyFile[] | undefined) => (fs ?? []).map((f) => `${f.path}|${f.mtime}`).join(";");
  if (key(files) === key(c.files) && done === !!c.filesDone) return false;
  if (files.length) { c.files = files; c.filesDone = done; } else { delete c.files; delete c.filesDone; }
  return true;
}

interface FileShape {
  cards: EventCard[];
  checked: string[];
  splitPairs?: string[];
  runAt: number;
  lastError: string;
  notMineMoved?: boolean;
}

let fileOverride: string | null = null;
export function _setEventCardFile(f: string | null): void { fileOverride = f; cache = null; }
const file = () => fileOverride ?? dataPath("event-cards.json");
let cache: FileShape | null = null;
function load(): FileShape {
  if (cache) return cache;
  try {
    const j = JSON.parse(fs.readFileSync(file(), "utf8")) as Partial<FileShape>;
    cache = {
      cards: Array.isArray(j.cards) ? j.cards : [],
      checked: Array.isArray(j.checked) ? j.checked : [],
      ...(Array.isArray(j.splitPairs) ? { splitPairs: j.splitPairs } : {}),
      runAt: Number(j.runAt) || 0,
      lastError: String(j.lastError ?? ""),
      ...(j.notMineMoved ? { notMineMoved: true } : {}),
    };
  } catch { cache = { cards: [], checked: [], runAt: 0, lastError: "" }; }
  if (!cache.notMineMoved) {
    const moved = cache.cards.filter((c) => c.verdict === "wrong");
    for (const c of moved) { delete c.verdict; markNotMine(c, true, c.checkedTo ?? c.endAt); }
    cache.notMineMoved = true;
    if (moved.length) { console.log(`[事件卡] 以前点的 ${moved.length} 张「不准」按主人说的改成「不是我的事」`); save(); }
  }
  return cache;
}

function markNotMine(c: EventCard, on: boolean, now: number): void {
  if (on) c.notMine = now; else delete c.notMine;
  for (const s of c.sources) if (s.key.startsWith("event:")) setEventTodoVerdict(s.key.slice("event:".length), on ? "no" : null);
}

export function setCardNotMine(id: string, on: boolean, now = Date.now()): void {
  const c = load().cards.find((x) => x.id === id);
  if (!c) return;
  markNotMine(c, on, now);
  save();
}
function save(): void {
  if (!cache) return;
  const tmp = `${file()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(cache), "utf8");
    try { fs.renameSync(tmp, file()); } catch { fs.copyFileSync(tmp, file()); fs.rmSync(tmp, { force: true }); }
  } catch (e) { console.warn("[事件卡] 没存成：", e instanceof Error ? e.message : e); }
}

const VIDEO = /^视频/;
const WALKMAN_WHERE = /随身听|麦克风|实时识别/;
const VAGUE_WALKMAN_TODO = /^(去|先|再|要|得|回头|晚点)?(看一下|看看|弄一下|搞一下|问一下|说一下|确认一下|处理一下|找一下|试一下|发一下|改一下)$/;

export function isNoisyWalkmanEventTodo(t: Pick<EventTodo, "where" | "verdict" | "userTodo" | "quote">): boolean {
  if (t.verdict === "yes" || !WALKMAN_WHERE.test(t.where)) return false;
  const clean = t.userTodo.replace(/[^\p{L}\p{N}]/gu, "");
  if ([...clean].length < 4 || VAGUE_WALKMAN_TODO.test(clean)) return true;
  const q = (t.quote ?? "").replace(/\s+/g, "");
  if (q && /(..+)\1\1/.test(q) && !/\d|表|稿|图|文档|报告|作业|汇报|签到|群|课|项目/.test(t.userTodo)) return true;
  return false;
}

export function collectSources(decisions: readonly OwnerDecision[], eventTodos: readonly EventTodo[], todos: readonly TodoRow[], now: number): CardSource[] {
  const from = now - CARD_WINDOW_MS;
  const asks = new Map<string, CardSource>();
  const coveredTodos = new Set<number>();
  for (const d of decisions) {
    if ((d.kind !== "work_offer" && d.kind !== "todo_offer") || d.origin === "event_todo" || d.dryRun) continue;
    if (d.todoId) coveredTodos.add(d.todoId);
    const title = (d.title ?? d.ask ?? "").trim();
    const atMs = Date.parse(d.offeredAt ?? d.at);
    if (!title || !Number.isFinite(atMs) || atMs < from || VIDEO.test(d.from ?? "")) continue;
    if (d.choice !== "yes" && d.choice !== "no") continue;
    const key = `ask:${title}`;
    const old = asks.get(key);
    asks.set(key, { key, kind: "ask", title, quote: d.quote ?? old?.quote ?? "", where: d.from ?? "", atMs: Math.max(atMs, old?.atMs ?? 0), said: d.choice });
  }
  const out = [...asks.values()];
  for (const t of eventTodos) {
    if (t.verdict === "no" || t.endAt < from || critiquesAssistantOutput(t.quote ?? "") || isNoisyWalkmanEventTodo(t)) continue;
    if (t.verdict !== "yes" && /^(?:notify[·:]|通知)/i.test(t.where) && isPromoNotification(t.where, t.userTodo, t.quote ?? "")) continue;
    out.push({ key: `event:${t.id}`, kind: "event", title: t.userTodo, quote: t.quote ?? "", where: t.where, atMs: t.endAt, said: t.verdict === "yes" ? "yes" : "open" });
  }
  for (const t of todos) {
    const atMs = Date.parse(t.createdAt);
    if (coveredTodos.has(t.id) || t.origin === "residue" || !Number.isFinite(atMs) || atMs < from) continue;
    out.push({ key: `todo:${t.id}`, kind: "todo", title: t.what, quote: "", where: "待办", atMs, said: "yes" });
  }
  return out.sort((a, b) => a.atMs - b.atMs);
}

export const CARD_GROUP_SYSTEM = `下面是这两周从一个学生的聊天、录音、截图里冒出来的一条条「要做的事」，和问他「要不要帮忙」的提问。很多条其实是同一件事，比如同一场比赛的报名、组队、交作品，同一场会议 / 年会 / 项目里的查资料、改 PPT、发群、现场协助，或者同一张申请表的填写、签字、上交。
把说的是同一件事的合成一组。不同课程的作业或汇报不要合并；只是同一个人、同一个群、同一天，不算同一件事。拿不准就分开。
「已有」开头的是已经理好的事：新的条目属于它就放进那一组；两个「已有」不要放进同一组。
每组写 title（这件事是什么，14 个字以内）和 needs（做这件事要不要用资料或交东西：作业、汇报、填表、写材料算 true；赴约、吃饭、带东西、问一句就完的算 false）。
输出 {"groups":[{"title":"","needs":true,"items":["已有1","3"]}]}。每个编号恰好出现一次。只输出 JSON。`;

export function cardGroupUser(cards: readonly EventCard[], fresh: readonly CardSource[], entries: readonly TimetableEntry[] = timetable()): string {
  const tag = (courses: readonly string[]) => (courses.length ? `【课表：${courses.join("、")}】` : "");
  return [
    ...cards.map((c, i) => `已有${i + 1}：${c.title}${tag(cardCourses(c, entries))}`),
    ...fresh.map((s, i) => `${i + 1}：${s.title}${s.where ? `（${s.where}）` : ""}${tag(sourceCourses(s, entries))}`),
  ].join("\n");
}

export interface CardGroup { title: string; needs: boolean; cardIdx: number[]; freshIdx: number[] }

export function parseCardGroups(raw: string, cardCount: number, freshCount: number): CardGroup[] | null {
  let j: { groups?: unknown };
  try { j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as typeof j; } catch { return null; }
  if (!Array.isArray(j.groups)) return null;
  const usedCard = new Set<number>(), usedFresh = new Set<number>();
  const out: CardGroup[] = [];
  for (const g of j.groups as { title?: unknown; needs?: unknown; items?: unknown }[]) {
    const cardIdx: number[] = [], freshIdx: number[] = [];
    for (const it of Array.isArray(g?.items) ? g.items : []) {
      const s = String(it).trim();
      const old = s.match(/^已有\s*(\d+)$/);
      if (old) {
        const k = Number(old[1]) - 1;
        if (k >= 0 && k < cardCount && !usedCard.has(k)) { usedCard.add(k); cardIdx.push(k); }
        continue;
      }
      const k = /^\d+$/.test(s) ? Number(s) - 1 : -1;
      if (k >= 0 && k < freshCount && !usedFresh.has(k)) { usedFresh.add(k); freshIdx.push(k); }
    }
    if (!freshIdx.length) continue;
    out.push({ title: String(g.title ?? "").trim().slice(0, 30), needs: g.needs === true, cardIdx, freshIdx });
  }
  for (let k = 0; k < freshCount; k++) if (!usedFresh.has(k)) out.push({ title: "", needs: false, cardIdx: [], freshIdx: [k] });
  return out;
}

export const CARD_JOIN_SYSTEM = `下面是一个学生的一张事项卡（这件事是什么、以前的几种说法和出处、找到的材料），和新冒出来的一条。判断新的这条是不是这张卡上的那件事（同一份作业、同一场会议 / 年会 / 活动 / 项目里的不同步骤——比如查资料、改 PPT、发群、现场协助——算同一件）。
不同课程的作业或汇报、同一个人经手的两件无关事、同一门课的两份不同作业，都不算同一件。拿不准就算不是。
只输出 JSON：{"same":true|false}`;

export function cardJoinUser(c: EventCard, s: CardSource, entries: readonly TimetableEntry[] = timetable()): string {
  const said = [...c.sources].sort((a, b) => b.atMs - a.atMs).slice(0, 6);
  const hostCourses = cardCourses(c, entries);
  const srcCourses = sourceCourses(s, entries);
  return [
    `卡：${c.title}`,
    ...(hostCourses.length ? [`  课表课程：${hostCourses.join("、")}`] : []),
    ...said.map((x) => `  说法：${x.title}${x.where ? `（出处：${x.where}）` : ""}`),
    ...(c.direct ?? []).slice(0, 3).map((d) => `  材料：${d.use}（${d.where}）`),
    ...(c.files ?? []).slice(0, 2).map((f) => `  文件：${dirTail(f.dir, 2)}\\${f.name}`),
    `新的一条：${s.title}${s.where ? `（出处：${s.where}）` : ""}${srcCourses.length ? `【课表：${srcCourses.join("、")}】` : ""}${s.quote ? `\n  原话：${s.quote}` : ""}`,
  ].join("\n");
}

const STALE_UNREAD_IMAGE_RE = /^(?:[^：:]{1,20}(?:发了图片|发送了图片)[：:]\s*)?\[图片·还没看\]$/;
const STALE_IMAGE_GAP_MS = 5 * 86400_000;

function cardMatterText(c: Pick<EventCard, "title" | "sources">): string {
  return [c.title, ...c.sources.slice(0, 8).map((s) => `${s.title} ${s.quote} ${s.where}`)].join(" ");
}

export async function confirmJoins(groups: readonly CardGroup[], cards: readonly EventCard[], fresh: readonly CardSource[], judge: JudgeChat, entries: readonly TimetableEntry[] = timetable(), matters: readonly MatterCard[] = (() => { try { return listMatterCards(); } catch { return []; } })()): Promise<CardGroup[]> {
  const out: CardGroup[] = [];
  for (const g of groups) {
    const host = g.cardIdx.length ? cards[g.cardIdx[0]] : undefined;
    if (!host) { out.push(g); continue; }
    const hostCourses = cardCourses(host, entries);
    const hostMatterText = cardMatterText(host);
    const keep: number[] = [], drop: number[] = [];
    for (const k of g.freshIdx) {
      const srcCourseList = sourceCourses(fresh[k], entries);
      if (coursesConflict(hostCourses, srcCourseList)) { drop.push(k); continue; }
      if (
        hostCourses.length > 0
        && srcCourseList.length === 0
        && /^(?:notify[·:]|手机通知|通知)/i.test(fresh[k].where ?? "")
        && !hostCourses.some((cn) => `${fresh[k].title} ${fresh[k].quote}`.includes(cn))
      ) {
        drop.push(k);
        continue;
      }
      if (matters.length && mattersConflict(hostMatterText, `${fresh[k].title} ${fresh[k].quote} ${fresh[k].where}`, matters, fresh[k].atMs)) { drop.push(k); continue; }
      if (STALE_UNREAD_IMAGE_RE.test((fresh[k].quote ?? "").trim()) && Math.abs(fresh[k].atMs - host.endAt) > STALE_IMAGE_GAP_MS) { drop.push(k); continue; }
      const raw = await judge({ system: CARD_JOIN_SYSTEM, user: cardJoinUser(host, fresh[k], entries), maxTokens: 40, json: true, temperature: 0 }).catch(() => "");
      let same = false;
      try { same = (JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { same?: unknown }).same === true; } catch {  }
      (same ? keep : drop).push(k);
    }
    if (drop.length) console.log(`[事件卡] ${drop.length} 条没并进「${host.title}」：一对一问过，不是同一件`);
    if (keep.length) out.push({ ...g, freshIdx: keep });
    if (drop.length) out.push({ title: "", needs: g.needs, cardIdx: [], freshIdx: drop });
  }
  return out;
}

export function applyGroups(cards: EventCard[], fresh: readonly CardSource[], groups: readonly CardGroup[], now: number): void {
  const existing = [...cards];
  groups.forEach((g, n) => {
    const mine = g.freshIdx.map((k) => fresh[k]);
    const host = g.cardIdx.length ? existing[g.cardIdx[0]] : undefined;
    if (host) {
      host.sources.push(...mine);
      host.at = Math.min(host.at, ...mine.map((s) => s.atMs));
      host.endAt = Math.max(host.endAt, ...mine.map((s) => s.atMs));
      if (mine.some((s) => s.said !== "no")) delete host.direct;
      return;
    }
    cards.push({
      id: `card:${now}:${n + 1}`, title: g.title || mine[mine.length - 1].title.slice(0, 30), needsMaterial: g.needs,
      at: Math.min(...mine.map((s) => s.atMs)), endAt: Math.max(...mine.map((s) => s.atMs)), sources: mine, removed: [], createdAt: now,
    });
  });
}

export function cardWorth(c: EventCard): boolean {
  return c.needsMaterial && c.sources.some(s => !critiquesAssistantOutput(s.quote)) && (c.sources.length >= 2 || c.sources.some((s) => s.said !== "no"));
}

function targetOf(c: EventCard): AttachTarget {
  const said = [...c.sources].sort((a, b) => b.atMs - a.atMs).slice(0, 6);
  return {
    id: c.id, userTodo: c.title, appTask: c.title, quote: said.map((s) => s.quote).find(Boolean) ?? null, kind: "deliver", where: said[0]?.where ?? "", endAt: c.endAt, segIds: [],
    detail: [`这件事的几种说法：${said.map((s) => `${s.title}${s.where ? `（出处：${s.where}）` : ""}`).join("；")}`, ...said.filter((s) => s.quote).slice(0, 3).map((s) => `原话：${s.quote}`)].join("\n"),
  };
}

export function isOwnAsk(d: FoundMaterial, sources: readonly CardSource[]): boolean {
  const q = d.quote.replace(/\s+/g, "");
  return sources.some((s) => {
    const o = s.quote.replace(/\s+/g, "");
    return Math.min(q.length, o.length) >= 6 && (o.includes(q) || q.includes(o));
  });
}

export function uniqueQuotes(list: readonly FoundMaterial[]): FoundMaterial[] {
  const seen = new Set<string>();
  return [...list].sort((a, b) => a.atMs - b.atMs).filter((d) => {
    const k = d.quote.replace(/\s+/g, "");
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

async function findFor(cards: readonly EventCard[], judge: JudgeChat, now: number, deps: AttachDeps): Promise<number> {
  const entries = deps.entries ?? timetable();
  const targets = cards.map(targetOf);
  await attachMaterials(targets, judge, now, deps);
  let done = 0;
  for (const c of cards) {
    const m = targets.find((t) => t.id === c.id)?.materials;
    if (!m) continue;
    const off = new Set(c.removed.map((x) => x.segId));
    c.direct = uniqueQuotes(m.direct.filter((d) => !off.has(d.segId) && !isOwnAsk(d, c.sources)));
    c.background = m.background;
    c.title = fixTeacherName(c.title, entries);
    c.checkedTo = now;
    refreshCardFiles(c, now, entries);
    done++;
  }
  return done;
}

export const CARD_SAME_SYSTEM = `一个学生的两条事项之间有点联系：挂上了同一份材料、指向电脑里同一份文件 / 同一个项目文件夹、提到同一个活动代号，或者第二条出自第一条材料所在的聊天。判断这两条是不是同一件事（同一份作业、同一场会议 / 年会 / 活动 / 项目里的不同步骤——比如查资料、改 PPT、发文件到群、现场换片——都算同一件）。
不同课程的作业或汇报、一份材料顺便提到两件无关的事、同一个人经手的两件无关事、同一门课的两份不同作业，都不算同一件。拿不准就算不是。
只输出 JSON：{"same":true|false}`;

const pairKey = (a: EventCard, b: EventCard) => [a.id, b.id].sort().join("|");

export function sharedDirect(a: EventCard, b: EventCard): FoundMaterial[] {
  const ids = new Set((b.direct ?? []).map((d) => d.segId));
  return (a.direct ?? []).filter((d) => ids.has(d.segId));
}

const GENERIC_DIR = new Set(["desktop", "桌面", "documents", "文档", "downloads", "下载", "users", "新建文件夹", "输出", "最终版", "终稿", "素材", "产出", "temp", "tmp", "work", "files", "onedrive"]);
export function projectDirOf(filePath: string): string {
  const parts = filePath.split(/[\\/]+/).filter(Boolean);
  for (let i = 0; i < parts.length - 1; i++) {
    const cur = parts[i].toLowerCase();
    if (cur === "desktop" || cur === "桌面" || cur === "documents" || cur === "文档") {
      const next = parts[i + 1];
      if (next && next.length >= 2 && !GENERIC_DIR.has(next.toLowerCase()) && !next.includes(".")) return `${cur}\\${next.toLowerCase()}`;
      return "";
    }
  }
  if (parts.length >= 3 && /^[a-z]:$/i.test(parts[0]) && parts[1].length >= 2 && !GENERIC_DIR.has(parts[1].toLowerCase())) {
    return `${parts[0].toLowerCase()}\\${parts[1].toLowerCase()}`;
  }
  return "";
}

export function sharedFiles(a: EventCard, b: EventCard): { files: ReadyFile[]; projectDir: string } {
  const pathsB = new Set((b.files ?? []).map((f) => f.path.toLowerCase()));
  const files = (a.files ?? []).filter((f) => pathsB.has(f.path.toLowerCase()));
  const dirsB = new Set((b.files ?? []).map((f) => projectDirOf(f.path)).filter(Boolean));
  const projectDir = (a.files ?? []).map((f) => projectDirOf(f.path)).find((d) => d && dirsB.has(d)) ?? "";
  return { files, projectDir };
}

const ACRONYM_SKIP = new Set([
  "PPT", "PPTX", "PDF", "DOC", "DOCX", "XLS", "XLSX", "WPS", "CSV", "ZIP", "RAR", "PNG", "JPG", "JPEG", "TXT",
  "HTTP", "HTTPS", "WWW", "COM", "HTML", "JSON", "API", "URL", "SQL", "LLM", "APP", "GUI", "CPU", "GPU", "USB",
  "IOS", "MAC", "WIN", "MP3", "MP4", "WAV", "M4A", "CHROME", "EDGE", "WORD", "EXCEL", "CHATGPT", "CLAUDE", "CODEX",
  "DSH", "SOUL", "LINK", "TODO", "TASK", "FILE", "DATA", "TEST", "DEMO", "NOTE", "DOCS", "FINAL", "NEW", "OLD",
  "COPY", "USER", "USERS", "DESKTOP", "OFFICE", "SLIDE", "SHOW", "GOOGLE", "WINDOWS", "ANDROID", "WECHAT", "WXID",
  "ERP", "VIP", "FAQ", "DIY", "PDFS", "PPTX",
]);
export function cardAcronyms(c: Pick<EventCard, "title" | "sources" | "direct" | "files">): string[] {
  const text = [
    c.title,
    ...c.sources.map((s) => `${s.title} ${s.quote}`),
    ...(c.direct ?? []).map((d) => `${d.where} ${d.use} ${d.quote}`),
    ...(c.files ?? []).map((f) => `${dirTail(f.dir, 2)} ${f.name}`),
  ].join(" ");
  const out = new Set<string>();
  for (const m of text.matchAll(/(?<![A-Za-z0-9])[A-Z][A-Z0-9]{2,9}(?![A-Za-z0-9])/g)) {
    const w = m[0];
    if ((w.match(/[A-Z]/g)?.length ?? 0) >= 2 && !ACRONYM_SKIP.has(w)) out.add(w);
  }
  return [...out];
}

export function sharedAcronym(a: EventCard, b: EventCard): string {
  if (Math.abs(a.endAt - b.endAt) > CARD_WINDOW_MS) return "";
  const setB = new Set(cardAcronyms(b));
  return cardAcronyms(a).find((w) => setB.has(w)) ?? "";
}

export function chatNameOf(where: string): string {
  const direct = parseChatSource(where);
  if (direct) return direct.label;
  return where.match(/(?:微信|企微|企业微信|QQ|飞书|钉钉|Telegram|Discord|Slack)群?[·「]([^」/]+)/i)?.[1]?.trim() ?? "";
}

const PET_DEV_HINT = /桌宠|Soul[\s_-]?Link|随身听|声纹|事件卡|事件页|待办销账|录屏转写|多麦|智能眼镜|无感拍摄|转写纠错|气泡提醒/i;

export function cardLaneOf(
  c: Pick<EventCard, "title" | "sources" | "direct" | "files">,
  opts?: { entries?: readonly TimetableEntry[]; goalSubjects?: readonly string[] },
): string | undefined {
  const entries = opts?.entries ?? timetable();
  const blob = [
    c.title,
    ...c.sources.map((s) => `${s.title} ${s.quote}`),
    ...(c.files ?? []).map((f) => `${f.dir} ${f.name}`),
  ].join(" ");
  if (PET_DEV_HINT.test(blob) || (c.files ?? []).some((f) => /partita|years plan/i.test(f.dir))) {
    return "🛠 桌宠与随身助手开发";
  }
  const courses = cardCourses(c, entries);
  if (courses.length === 1) return `📚 ${courses[0]}`;
  for (const subj of opts?.goalSubjects ?? []) {
    const clean = subj.trim();
    if ([...clean].length >= 3 && blob.toLowerCase().includes(clean.toLowerCase())) return `🎯 ${clean}`;
  }
  const projDir = (c.files ?? []).map((f) => projectDirOf(f.path)).find(Boolean);
  if (projDir) {
    const seg = projDir.split(/[\\/]+/).pop();
    if (seg && seg.length >= 2) return `📂 ${seg}`;
  }
  const acros = cardAcronyms(c);
  if (acros.length) return `🏷 ${acros[0]}`;
  const groupName = [
    ...c.sources.map((s) => s.where),
    ...(c.direct ?? []).map((d) => d.where),
  ].map((w) => {
    const p = parseChatSource(w);
    return p && (p.conversationType === "group" || p.conversationType === "channel") ? p.label : "";
  }).find(Boolean);
  if (groupName) return `👥 群「${groupName}」`;
  return undefined;
}
const SAME_CHAT_MS = 3 * 86400_000;
export function sameChatMaterial(a: EventCard, b: EventCard): FoundMaterial | null {
  if (b.direct?.length) return null;
  for (const d of a.direct ?? []) {
    const chat = chatNameOf(d.where);
    if (chat && b.sources.some((s) => chatNameOf(s.where) === chat && Math.abs(s.atMs - d.atMs) <= SAME_CHAT_MS)) return d;
  }
  return null;
}

const FAR_MS = 7 * 86400_000;
export function fromOtherMatter(c: EventCard, d: FoundMaterial): boolean {
  const chat = chatNameOf(d.where);
  if (chat && c.sources.some((s) => chatNameOf(s.where) === chat)) return false;
  const gap = d.atMs < c.at ? c.at - d.atMs : d.atMs > c.endAt ? d.atMs - c.endAt : 0;
  return gap > FAR_MS;
}

export function absorbCard(a: EventCard, b: EventCard): void {
  const keys = new Set(a.sources.map((s) => s.key));
  a.sources.push(...b.sources.filter((s) => !keys.has(s.key)));
  a.at = Math.min(a.at, b.at);
  a.endAt = Math.max(a.endAt, b.endAt);
  const removed = new Map([...a.removed, ...b.removed].map((d) => [d.segId, d]));
  a.removed = [...removed.values()];
  const direct = new Map([...(a.direct ?? []), ...(b.direct ?? [])].map((d) => [d.segId, d]));
  a.direct = [...direct.values()].filter((d) => !removed.has(d.segId));
  a.background = (a.background ?? 0) + (b.background ?? 0);
  if (!a.task && b.task) a.task = b.task;
  const files = new Map([...(a.files ?? []), ...(b.files ?? [])].map((f) => [f.path.toLowerCase(), f]));
  if (files.size) { a.files = [...files.values()].slice(0, 5); a.filesDone = !!(a.filesDone || b.filesDone); }
  delete a.verdict;
}

export function hostOf(a: EventCard, b: EventCard): EventCard {
  const na = a.direct?.length ?? 0, nb = b.direct?.length ?? 0;
  if (!na !== !nb) return nb ? b : a;
  return b.at < a.at ? b : a;
}

const MAX_LINK_ASKS = 30;

async function linkCards(f: FileShape, judge: JudgeChat, entries: readonly TimetableEntry[] = timetable()): Promise<number> {
  let merged = 0, asked = 0;
  const splits = new Set(f.splitPairs ?? []);
  const checkedSet = new Set(f.checked);
  const coursesById = new Map<string, string[]>();
  let sliceStart = Date.now();
  for (const c of f.cards) {
    if (c.notMine) continue;
    coursesById.set(c.id, cardCourses(c, entries));
    if (Date.now() - sliceStart >= 12) {
      await yieldEventLoop();
      sliceStart = Date.now();
    }
  }
  const coursesOf = (c: EventCard): string[] => {
    let hit = coursesById.get(c.id);
    if (!hit) {
      hit = cardCourses(c, entries);
      coursesById.set(c.id, hit);
    }
    return hit;
  };
  const matters: readonly MatterCard[] = (() => { try { return listMatterCards(); } catch { return []; } })();
  for (let i = 0; i < f.cards.length && asked < MAX_LINK_ASKS; i++) {
    const a = f.cards[i];
    if (a.notMine) continue;
    for (let j = i + 1; j < f.cards.length && asked < MAX_LINK_ASKS; j++) {
      if (Date.now() - sliceStart >= 12) {
        await yieldEventLoop();
        sliceStart = Date.now();
      }
      const curA = f.cards[i], b = f.cards[j];
      if (!curA || !b || curA.notMine || b.notMine) continue;
      const pk = pairKey(curA, b);
      if (splits.has(pk)) continue;
      const ca = coursesOf(curA), cb = coursesOf(b);
      if (coursesConflict(ca, cb)) continue;
      if (matters.length && mattersConflict(cardMatterText(curA), cardMatterText(b), matters, Math.max(curA.endAt, b.endAt))) continue;
      const shared = sharedDirect(curA, b);
      const fileLink = sharedFiles(curA, b);
      const acro = sharedAcronym(curA, b);
      const hasStrong = shared.length > 0 || fileLink.files.length > 0 || !!fileLink.projectDir || !!acro;
      const link = hasStrong ? null : sameChatMaterial(curA, b) ?? sameChatMaterial(b, curA);
      if (!hasStrong && !link) continue;
      const sig = `d:${shared.length}|f:${fileLink.files.length}|p:${fileLink.projectDir ? 1 : 0}|a:${acro}|c:${link?.segId ?? ""}`;
      const stamped = `${pk}@${sig}`;
      const strongerThanLegacy = shared.length >= 2 || fileLink.files.length > 0 || !!fileLink.projectDir || !!acro;
      if (checkedSet.has(stamped) || (!strongerThanLegacy && checkedSet.has(pk))) continue;
      const clues: string[] = [];
      if (shared.length) clues.push(`都挂上的材料（${shared.length} 份）：${shared.slice(0, 3).map((d) => `${d.where}「${d.quote.slice(0, 60)}」`).join("；")}`);
      if (fileLink.files.length) clues.push(`电脑里共用文件：${fileLink.files.slice(0, 2).map((x) => `${dirTail(x.dir, 2)}\\${x.name}`).join("；")}`);
      else if (fileLink.projectDir) clues.push(`电脑里在同一个项目目录：${fileLink.projectDir}`);
      if (acro) clues.push(`都提到同一个项目 / 活动代号：${acro}`);
      if (link) clues.push(`其中一条的材料在同一个聊天：${link.where}「${link.quote.slice(0, 60)}」`);
      const line = (name: string, c: EventCard, courses: readonly string[]) => [
        `${name}：${c.title}${courses.length ? `【课表：${courses.join("、")}】` : ""}（${c.sources.slice(0, 4).map((s) => `${s.title}${s.quote ? `：“${s.quote.slice(0, 40)}”` : ""}`).join("；")}）`,
        ...(c.direct ?? []).slice(0, 3).map((d) => `  它的材料：${d.use}（${d.where}）`),
        ...(c.files ?? []).slice(0, 2).map((x) => `  电脑文件：${dirTail(x.dir, 2)}\\${x.name}`),
      ].join("\n");
      const user = [line("第一条", curA, ca), line("第二条", b, cb), ...clues].join("\n");
      asked++;
      const raw = await judge({ system: CARD_SAME_SYSTEM, user, maxTokens: 40, temperature: 0 }).catch(() => "");
      sliceStart = Date.now();
      if (!raw) continue;
      f.checked.push(stamped);
      checkedSet.add(stamped);
      let same = false;
      try { same = (JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { same?: unknown }).same === true; } catch {  }
      if (!same) continue;
      const host = hostOf(curA, b);
      absorbCard(host, host === curA ? b : curA);
      host.title = fixTeacherName(host.title, entries);
      coursesById.set(host.id, cardCourses(host, entries));
      f.cards[i] = host;
      f.cards.splice(j, 1);
      j--;
      merged++;
    }
  }
  return merged;
}

const MAX_FOLLOW = 5;
const FOLLOW_RECENT_MS = 7 * 86400_000;
export function cardChats(c: EventCard): string[] {
  return [...new Set([...c.sources.map((s) => s.where), ...(c.direct ?? []).map((d) => d.where)].map(chatNameOf).filter(Boolean))];
}

export function cardEntities(c: Pick<EventCard, "title" | "sources" | "direct">): string[] {
  const chats = [...new Set([...c.sources.map((s) => s.where), ...(c.direct ?? []).map((d) => d.where)].map(chatNameOf).filter(Boolean))];
  const out = new Set<string>();
  for (const ch of chats) {
    for (const part of ch.split(/[、,，\s/]+/)) {
      const clean = part.trim();
      if (clean.length >= 2 && clean.length <= 16 && !/^(我|主人|微信|群聊|手机录音|手机截图)$/.test(clean)) out.add(clean);
    }
  }
  return [...out].slice(0, 12);
}

export function followTargets(cards: readonly EventCard[], now: number, onlyTasks = false, todoCardIds?: ReadonlySet<string>): EventCard[] {
  const live = cards.filter((c) => c.direct && (c.task || (!onlyTasks && !c.notMine && c.verdict !== "wrong" && ((todoCardIds?.has(c.id)) || (cardWorth(c) && now - c.endAt < FOLLOW_RECENT_MS)))));
  return [...live]
    .sort((a, b) => Number(!!b.task) - Number(!!a.task) || Number(!!todoCardIds?.has(b.id)) - Number(!!todoCardIds?.has(a.id)) || b.endAt - a.endAt)
    .slice(0, MAX_FOLLOW);
}

async function followCards(f: FileShape, judge: JudgeChat, now: number, attach: AttachDeps, onlyTasks = false, todoCardIds?: ReadonlySet<string>): Promise<number> {
  let added = 0;
  for (const c of followTargets(f.cards, now, onlyTasks, todoCardIds)) {
    const skip = new Set([...(c.direct ?? []), ...c.removed].map((d) => d.segId));
    const t = targetOf(c);
    const known = (c.direct ?? []).slice(0, 4).map((d) => d.use).join("；");
    const got = await followMaterials({ id: c.id, title: c.title, detail: known ? `${t.detail}\n已经有的材料：${known}` : t.detail ?? "", atMs: now, people: cardEntities(c) }, c.checkedTo ?? c.createdAt, judge, now, skip, attach, cardChats(c)).catch(() => null);
    if (!got) continue;
    c.checkedTo = now;
    const had = new Set((c.direct ?? []).map((d) => d.quote.replace(/\s+/g, "")));
    const fresh = uniqueQuotes(got.filter((d) => !isOwnAsk(d, c.sources) && !had.has(d.quote.replace(/\s+/g, ""))));
    if (!fresh.length) continue;
    c.direct = [...(c.direct ?? []), ...fresh];
    added += fresh.length;
    console.log(`[事件卡] 「${c.title.slice(0, 20)}」又找到 ${fresh.length} 份新材料${c.task ? "，放进任务文件夹" : ""}`);
  }
  return added;
}

async function syncTaskFolders(f: FileShape, now: number): Promise<void> {
  const tasks = f.cards.filter((c) => c.task);
  if (!tasks.length) return;
  const { syncCardFolder } = await import("../appTasks/fromOffer");
  for (const c of tasks) await syncCardFolder(c, now).catch((e) => console.warn("[事件卡] 新材料没放进文件夹：", e instanceof Error ? e.message : e));
}

export function clearCardNew(id: string): void {
  const c = eventCardById(id);
  if (c?.task) { delete c.task.newCount; save(); }
}

async function refreshCardsFilesAsync(
  cards: readonly EventCard[],
  now: number,
  entries: readonly TimetableEntry[],
): Promise<number> {
  if (!fileIndexReady()) return 0;
  let changed = 0;
  let sliceStart = Date.now();
  for (const c of cards) {
    if (!cardWorth(c) || c.notMine) continue;
    if (refreshCardFiles(c, now, entries)) changed++;
    if (Date.now() - sliceStart >= 12) {
      await new Promise<void>((r) => setImmediate(r));
      sliceStart = Date.now();
    }
  }
  return changed;
}

export async function followTaskCards(now = Date.now(), judge: JudgeChat = eventCloudJudge, attach: AttachDeps = {}): Promise<number> {
  if (running || !cardsUsable()) return 0;
  const f = load();
  if (!f.cards.some((c) => c.task)) return 0;
  running = true;
  return withBrainPhase("eventCards:follow", async () => {
    try {
      const n = await followCards(f, judge, now, attach, true);
      await syncTaskFolders(f, now);
      save();
      return n;
    } finally { running = false; }
  });
}

export interface CardRunDeps {
  judge?: JudgeChat;
  decisions?: readonly OwnerDecision[];
  eventTodos?: readonly EventTodo[];
  todos?: readonly TodoRow[];
  maxFind?: number;
  attach?: AttachDeps;
  force?: boolean;
}

let running = false;
export const eventCardsRunning = () => running;

export async function runEventCards(now = Date.now(), deps: CardRunDeps = {}): Promise<{ fresh: number; found: number; merged: number } | null> {
  if (process.env.PARTITA_EVENT_CARDS === "0" || running || privacyOn() || !observedReady()) return null;
  const state = eventTodoState();
  if (!deps.force && !backgroundExtractCloudAllowed()) return null;
  const judge = deps.judge ?? eventCloudJudge;
  const f = load();
  running = true;
  return withBrainPhase("eventCards:run", async () => {
  try {
    f.runAt = now;
    f.cards = f.cards.filter((c) => now - c.endAt < KEEP_MS);
    const all = collectSources(deps.decisions ?? readDecisions(), deps.eventTodos ?? state.todos, deps.todos ?? openTodos(200), now);
    const onCard = new Map(f.cards.flatMap((c) => c.sources.map((s) => [s.key, s] as const)));
    for (const s of all) { const old = onCard.get(s.key); if (old) { old.said = s.said; old.atMs = s.atMs; } }
    const entries = deps.attach?.entries ?? timetable();
    const fresh = all.filter((s) => !onCard.has(s.key)).slice(0, MAX_FRESH);
    if (fresh.length) {
      const near = f.cards.filter((c) => now - c.endAt < CARD_WINDOW_MS);
      const raw = await judge({ system: CARD_GROUP_SYSTEM, user: cardGroupUser(near, fresh, entries), maxTokens: 6000, json: true, temperature: 0 });
      const parsed = parseCardGroups(raw, near.length, fresh.length);
      if (!parsed) throw new Error("合并那一步答的不是 JSON");
      const groups = await confirmJoins(parsed, near, fresh, judge, entries);
      const mapped = groups.map((g) => ({ ...g, cardIdx: g.cardIdx.map((k) => f.cards.indexOf(near[k])) }));
      applyGroups(f.cards, fresh, mapped, now);
      for (const c of f.cards) c.title = fixTeacherName(c.title, entries);
      save();
    }
    const want = f.cards.filter((c) => cardWorth(c) && !c.notMine && !c.direct).sort((a, b) => b.endAt - a.endAt).slice(0, deps.maxFind ?? MAX_PER_RUN);
    const found = want.length ? await findFor(want, judge, now, { max: deps.maxFind ?? MAX_PER_RUN, ...deps.attach }) : 0;
    if (found) save();
    const activeTodos = deps.todos ?? openTodos(200);
    const activeDecisions = deps.decisions ?? readDecisions();
    const askKeysOf = (id: number) => activeDecisions.filter((x) => x.todoId === id).map((x) => `ask:${(x.title ?? x.ask ?? "").trim()}`);
    const todoCardIds = new Set<string>();
    for (const td of activeTodos) {
      if (td.state !== "open") continue;
      const own = new Set([`todo:${td.id}`, ...askKeysOf(td.id)]);
      const hit = f.cards.find((c) => !c.notMine && c.sources.some((s) => own.has(s.key)));
      if (hit) todoCardIds.add(hit.id);
    }
    const followed = await followCards(f, judge, now, deps.attach ?? {}, false, todoCardIds);
    let filed = await refreshCardsFilesAsync(f.cards, now, entries);
    const merged = await linkCards(f, judge, entries);
    if (merged) filed += await refreshCardsFilesAsync(f.cards, now, entries);
    if (filed) console.log(`[事件卡] ${filed} 张卡在电脑里对得上的文件变了`);
    await syncTaskFolders(f, now);
    if (!deps.todos) {
      let todoChanged = false;
      try {
        const { fillTodoTimesFromCards } = await import("./cardTimeFill");
        const { asSame, atDefaultHour, defaultFinder } = await import("../todoMerge");
        const { setTodoTimeFromCard } = await import("../todos");
        const filled = await fillTodoTimesFromCards({ todos: openTodos(200), cards: f.cards.filter((c) => !c.notMine), askKeysOf, find: defaultFinder, asSame, isDefaultHour: atDefaultHour, apply: setTodoTimeFromCard, now });
        if (filled > 0) todoChanged = true;
      } catch (e) { console.warn("[待办] 借卡上的时间没跑成（不影响别的）：", e instanceof Error ? e.message : e); }
      try {
        const { refineTodosFromCards, selectCrossChannelEvidence } = await import("./cardTodoRefine");
        const { closeTodo, listTodos, refineTodoFromCard } = await import("../todos");
        const { listSegments } = await import("./segments");
        const { observedDb } = await import("./store");
        const { relatedCrossChannelCard } = await import("./materials");
        const invalidSourceKeys = new Set<string>();
        for (const t of listTodos(200)) {
          if (t.state !== "invalid") continue;
          invalidSourceKeys.add(`todo:${t.id}`);
          if (t.what.trim()) invalidSourceKeys.add(`ask:${t.what.trim()}`);
          for (const k of askKeysOf(t.id)) invalidSourceKeys.add(k);
        }
        const segWindowFrom = now - 72 * 3_600_000;
        const obsDb = observedDb();
        const linesByGroup = new Map<string, string[]>();
        if (obsDb) {
          try {
            const evStmt = obsDb.prepare(
              "SELECT json_extract(context_json,'$.groupId') AS gid, substr(content, 1, 500) AS content FROM evidence WHERE captured_at >= ? AND captured_at < ? ORDER BY captured_at",
            );
            const evStart = segWindowFrom - 6 * 3_600_000;
            const evEnd = now + 60_000;
            const evStep = 12 * 3_600_000;
            let evSliceStart = Date.now();
            for (let t = evStart; t < evEnd; t += evStep) {
              const evRows = evStmt.all(t, Math.min(evEnd, t + evStep)) as { gid: string | null; content: string }[];
              for (const r of evRows) {
                if (!r.gid) continue;
                const line = r.content.trim();
                if (!line || /^(?:[^：:]{1,20}(?:发了图片|发送了图片)[：:]\s*)?\[图片·还没看\]$/.test(line)) continue;
                const arr = linesByGroup.get(r.gid);
                if (arr) {
                  if (arr.length < 24) arr.push(line);
                } else {
                  linesByGroup.set(r.gid, [line]);
                }
              }
              if (Date.now() - evSliceStart >= 12) {
                await yieldEventLoop();
                evSliceStart = Date.now();
              }
            }
          } catch {  }
        }
        await yieldEventLoop();
        const rawRecentSegs = listSegments(segWindowFrom, now);
        const boundedSegs = rawRecentSegs.length > 600 ? rawRecentSegs.slice(-600) : rawRecentSegs;
        const recentSegs = boundedSegs.map((s) => {
          const lines = s.ref ? linesByGroup.get(s.ref) : undefined;
          const fullGist = lines?.length ? lines.join(" / ").slice(0, 460) : s.gist;
          return {
            id: s.id,
            at: s.at,
            channel: s.channel,
            label: s.label,
            people: s.people.map((p) => p.who),
            gist: fullGist,
          };
        });
        await yieldEventLoop();
        const extraEvidence = (c: { id: string }, td: TodoRow) => {
          const fullCard = f.cards.find((x) => x.id === c.id);
          if (!fullCard) return [];
          const skipIds = new Set([...(fullCard.direct ?? []), ...fullCard.removed].map((d) => d.segId));
          return selectCrossChannelEvidence({
            card: fullCard,
            todo: td,
            segments: recentSegs,
            skipIds,
            chatNameOf,
            matcher: relatedCrossChannelCard,
          });
        };
        const refinedIds: number[] = [];
        const rr = await refineTodosFromCards({
          todos: openTodos(200),
          cards: f.cards,
          askKeysOf,
          judge,
          extraEvidence,
          invalidSourceKeys,
          applyRefine: (id, patch) => {
            const ok = refineTodoFromCard(id, patch);
            if (ok) {
              refinedIds.push(id);
              const updated = openTodos(200).find((t) => t.id === id);
              void import("../goals/watch").then(({ requeueWatchForTodo, syncWatchWithTodo }) => {
                if (updated) syncWatchWithTodo(updated);
                requeueWatchForTodo(id);
              }).catch(() => {});
            }
            return ok;
          },
          applyClose: (id, st, why, nextWatch) => {
            closeTodo(id, st === "cancelled" ? "dropped" : "done", why);
            if (st === "done" && nextWatch) {
              void import("../goals/watch")
                .then(({ transitionWatchToNextStage }) => {
                  transitionWatchToNextStage({ todoId: id, ...nextWatch, now });
                  return import("../ws/todoHandlers");
                })
                .then(({ broadcastTodos }) => broadcastTodos())
                .catch(() => {});
            }
          },
          now,
        });
        if (refinedIds.length > 0) {
          const { sweepDuplicateForTodos } = await import("../todoMerge");
          await sweepDuplicateForTodos(refinedIds).catch(() => 0);
        }
        if (rr.refined > 0 || rr.closed > 0) todoChanged = true;
      } catch (e) { console.warn("[待办] 事件综合精炼没跑成（不影响别的）：", e instanceof Error ? e.message : e); }
      if (todoChanged) {
        try { (await import("../ws/todoHandlers")).broadcastTodos(); } catch {  }
      }
    }
    f.lastError = "";
    save();
    console.log(`[事件卡] 新来源 ${fresh.length} 条，找了 ${found} 件的材料，新内容归进来 ${followed} 份，靠同一份材料又并了 ${merged} 张；现在 ${f.cards.filter(cardWorth).length} 张要给他看`);
    return { fresh: fresh.length, found, merged };
  } catch (e) {
    f.lastError = e instanceof Error ? e.message : String(e);
    save();
    console.warn("[事件卡] 这一遍没理成：", f.lastError);
    return null;
  } finally {
    running = false;
    try {
      const { observedDb } = await import("./store");
      observedDb()?.pragma("shrink_memory");
    } catch {  }
    try {
      const { fileIndexDb } = await import("../fileIndex");
      fileIndexDb()?.pragma("shrink_memory");
    } catch {  }
  }
  });
}

let started = false;
let quickRefineTimer: ReturnType<typeof setTimeout> | null = null;
let lastQuickRefineAt = 0;
const QUICK_REFINE_COOLDOWN_MS = 10 * 60_000;

export function scheduleCardRefineSoon(delayMs = 60_000): void {
  if (!started || running || quickRefineTimer) return;
  if (Date.now() - lastQuickRefineAt < QUICK_REFINE_COOLDOWN_MS) return;
  quickRefineTimer = setTimeout(() => {
    quickRefineTimer = null;
    if (running) return;
    lastQuickRefineAt = Date.now();
    void runEventCards();
  }, Math.max(5_000, delayMs));
  quickRefineTimer.unref?.();
}

export function startEventCards(): void {
  if (started) return;
  started = true;
  setTimeout(() => { void runEventCards(); }, 5 * 60_000).unref?.();
  setInterval(() => { void runEventCards(); }, RUN_EVERY_MS).unref?.();
  setInterval(() => { void followTaskCards().catch((e) => console.warn("[事件卡] 看新内容出错：", e instanceof Error ? e.message : e)); }, 30 * 60_000).unref?.();
}

export function cardsUsable(): boolean {
  return process.env.PARTITA_EVENT_CARDS !== "0" && !privacyOn() && observedReady() && backgroundExtractCloudAllowed();
}

export const eventCardById = (id: string): EventCard | undefined => load().cards.find((c) => c.id === id);
export const eventCardWithSource = (key: string): EventCard | undefined => load().cards.find((c) => c.sources.some((s) => s.key === key));
export function eventCardForTodo(todoId: number, decisions: readonly OwnerDecision[] = readDecisions()): EventCard | undefined {
  const todoKey = `todo:${todoId}`;
  const askTitles = new Set(
    decisions
      .filter((d) => (d.kind === "work_offer" || d.kind === "todo_offer") && d.origin !== "event_todo" && !d.dryRun && d.choice === "yes" && d.todoId === todoId)
      .map((d) => (d.title ?? d.ask ?? "").trim())
      .filter(Boolean),
  );
  return load().cards.find((c) => c.sources.some((s) => s.key === todoKey || (s.kind === "ask" && askTitles.has(s.title.trim()))));
}
export function eventCardByFolder(folder: string): EventCard | undefined {
  const want = folder.trim().toLowerCase();
  if (!want) return undefined;
  return load().cards.find((c) => c.task?.folder.trim().toLowerCase() === want);
}

export function matterOf(c: EventCard): TaskMatter {
  const all = c.direct ?? [];
  const pick = ({ atMs, where, use, quote }: FoundMaterial) => ({ atMs, where, use, quote });
  return {
    said: c.sources.map((s) => ({ at: s.atMs, where: s.where, text: s.title })),
    direct: all.filter((d) => !fromOtherMatter(c, d)).map(pick),
    maybe: all.filter((d) => fromOtherMatter(c, d)).map(pick),
  };
}

export function markCardTask(id: string, task: NonNullable<EventCard["task"]>): void {
  const c = eventCardById(id);
  if (!c) return;
  c.task = task;
  save();
}

export async function ensureCardMaterials(c: EventCard, judge: JudgeChat = eventCloudJudge, now = Date.now(), attach: AttachDeps = {}): Promise<void> {
  if (c.direct) return;
  await findFor([c], judge, now, { max: 1, ...attach });
  save();
}

export async function cardForAsk(src: { ask: string; from: string; at: number; quote?: string }, judge: JudgeChat = eventCloudJudge, now = Date.now(), attach: AttachDeps = {}): Promise<EventCard | null> {
  if (!cardsUsable()) return null;
  const key = `ask:${src.ask}`;
  let c = eventCardWithSource(key);
  if (!c) {
    const f = load();
    const fresh: CardSource[] = [{ key, kind: "ask", title: src.ask, quote: src.quote ?? "", where: src.from, atMs: src.at, said: "yes" }];
    const near = f.cards.filter((x) => now - x.endAt < CARD_WINDOW_MS);
    const entries = attach.entries ?? timetable();
    const raw = await judge({ system: CARD_GROUP_SYSTEM, user: cardGroupUser(near, fresh, entries), maxTokens: 2000, json: true, temperature: 0 }).catch(() => "");
    const groups = await confirmJoins(parseCardGroups(raw, near.length, 1) ?? [{ title: "", needs: true, cardIdx: [], freshIdx: [0] }], near, fresh, judge, entries);
    applyGroups(f.cards, fresh, groups.map((g) => ({ ...g, cardIdx: g.cardIdx.map((k) => f.cards.indexOf(near[k])) })), now);
    c = eventCardWithSource(key);
    if (!c) return null;
    c.title = fixTeacherName(c.title, entries);
    c.needsMaterial = true;
    save();
  }
  await ensureCardMaterials(c, judge, now, attach);
  return c;
}

const cardById = eventCardById;

export function eventCardState(): { cards: EventCard[]; notMine: EventCard[]; hidden: number; lastError: string; runAt: number } {
  const f = load();
  const shown = f.cards.filter((c) => cardWorth(c) && !c.notMine).sort((a, b) => (b.direct?.length ?? -1) - (a.direct?.length ?? -1) || b.endAt - a.endAt);
  const notMine = f.cards.filter((c) => c.notMine).sort((a, b) => (b.notMine ?? 0) - (a.notMine ?? 0));
  return { cards: shown, notMine, hidden: f.cards.length - shown.length - notMine.length, lastError: f.lastError, runAt: f.runAt };
}

export function setCardVerdict(id: string, verdict: "right" | "soso" | "wrong" | null): void {
  const c = cardById(id);
  if (!c) return;
  if (verdict) c.verdict = verdict; else delete c.verdict;
  save();
}

export function setCardMaterial(id: string, segId: string, keep: boolean): void {
  const c = cardById(id);
  if (!c) return;
  if (keep) {
    const back = c.removed.find((d) => d.segId === segId);
    if (!back) return;
    c.removed = c.removed.filter((d) => d.segId !== segId);
    c.direct = [...(c.direct ?? []), back].sort((a, b) => a.atMs - b.atMs);
  } else {
    const off = c.direct?.find((d) => d.segId === segId);
    if (!off) return;
    c.direct = c.direct!.filter((d) => d.segId !== segId);
    c.removed.push(off);
  }
  save();
}

export function splitCardSource(id: string, key: string, now = Date.now()): void {
  const f = load();
  const c = cardById(id);
  const s = c?.sources.find((x) => x.key === key);
  if (!c || !s || c.sources.length < 2) return;
  c.sources = c.sources.filter((x) => x.key !== key);
  const fresh: EventCard = { id: `card:${now}:s${f.cards.length + 1}`, title: s.title.slice(0, 30), needsMaterial: c.needsMaterial, at: s.atMs, endAt: s.atMs, sources: [s], removed: [], createdAt: now };
  f.cards.push(fresh);
  const pk = pairKey(c, fresh);
  f.checked.push(pk);
  f.splitPairs = [...new Set([...(f.splitPairs ?? []), pk])];
  save();
}

export function mergeCards(hostId: string, otherId: string, now = Date.now()): boolean {
  if (!hostId || !otherId || hostId === otherId) return false;
  const f = load();
  const host = f.cards.find((x) => x.id === hostId);
  const idx = f.cards.findIndex((x) => x.id === otherId);
  if (!host || idx < 0) return false;
  const other = f.cards[idx];
  absorbCard(host, other);
  f.cards.splice(idx, 1);
  const pk = pairKey(host, other);
  if (f.splitPairs?.length) f.splitPairs = f.splitPairs.filter((x) => x !== pk);
  refreshCardFiles(host, now);
  save();
  return true;
}
