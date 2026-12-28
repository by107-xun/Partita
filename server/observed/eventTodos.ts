import { critiquesAssistantOutput } from "./outputFeedback";
import fs from "node:fs";
import { ephemeralImmediateTodo, explicitlyJoking, generalTeaching, otherPartySummaryQuote, unclaimedInvitation } from "../goals/ownLine";
import { addTodo, listTodos, type TodoRow } from "../todos";
import type { JudgeChat } from "../judge/JudgeChat";
import { localLongJudge } from "../judge/privateLong";
import { CHAT_MODEL, slotChat } from "../llm";
import { shouldRunStrongExtract } from "../judge/contentGate";
import { dataPath } from "../paths";
import { privateViaCloudOn } from "../localModel";
import { privacyOn } from "../privacy";
import { backfillSegments, listSegments } from "./segments";
import { chatEvidence, observedReady } from "./store";
import { type AppTaskKind, type ThreadTodo, dedupeTodos, threadTodos } from "./threadTodo";
import { recordingLines, rawForSegments, rawText } from "./segmentRaw";
import { CHAT_GAP_MS, type Episode, type Thread, episodesOf } from "./threads";
import { type TaskAsk, mergeAsks } from "../appTasks/asks";
import { readFolderMissing } from "../appTasks/report";
import { collectActiveCrossChatTasks, type CrossChatTask } from "../goals/crossChatContext";
import { ownDoneLine, sharesLatin } from "../goals/ownDone";
import { parseChatGroupId } from "../channels/protocol";
import { sharesWords } from "../judge/listenJudge";

export type EventTodoMode = "off" | "local" | "cloud";

export interface EventTodo {
  id: string;
  at: number;
  endAt: number;
  where: string;
  segIds: string[];
  userTodo: string;
  appTask: string | null;
  quote: string | null;
  verdict?: "yes" | "no";
  createdAt: number;
  kind?: AppTaskKind | null;
  files?: string | null;
  query?: string | null;
  task?: { folder: string; agent: string; agentId?: string; at: number; asks?: TaskAsk[] };
  done?: { at: number; line: string };
}

interface FileShape { mode: EventTodoMode; cursor: number; runAt: number; lastError: string; todos: EventTodo[]; doneEps: string[]; deliverAgent?: string; migratedToTodosDbAt?: number }

export const RUN_EVERY_MS = 3 * 3600_000;
export const FIRST_LOOKBACK_MS = 24 * 3600_000;
const KEEP_MS = 30 * 86_400_000;

let fileOverride: string | null = null;
export function _setEventTodoFile(f: string | null): void { fileOverride = f; cache = null; }
const file = () => fileOverride ?? dataPath("event-todos.json");
let cache: FileShape | null = null;
function load(): FileShape {
  if (cache) return cache;
  try {
    const j = JSON.parse(fs.readFileSync(file(), "utf8")) as Partial<FileShape>;
    cache = {
      mode: j.mode === "local" || j.mode === "cloud" ? j.mode : "off",
      cursor: Number(j.cursor) || 0,
      runAt: Number(j.runAt) || 0,
      lastError: String(j.lastError ?? ""),
      todos: Array.isArray(j.todos) ? j.todos : [],
      doneEps: Array.isArray(j.doneEps) ? j.doneEps : [],
      ...(typeof j.deliverAgent === "string" && j.deliverAgent ? { deliverAgent: j.deliverAgent } : {}),
      ...(Number(j.migratedToTodosDbAt) > 0 ? { migratedToTodosDbAt: Number(j.migratedToTodosDbAt) } : {}),
    };
    if (repairIds(cache.todos)) save();
  } catch { cache = { mode: "off", cursor: 0, runAt: 0, lastError: "", todos: [], doneEps: [] }; }
  return cache;
}

export function repairIds(todos: EventTodo[]): boolean {
  const n = new Map<string, number>();
  for (const t of todos) n.set(t.id, (n.get(t.id) ?? 0) + 1);
  let changed = false;
  const seen = new Map<string, number>();
  for (const t of todos) {
    if ((n.get(t.id) ?? 0) < 2) continue;
    const k = (seen.get(t.id) ?? 0) + 1;
    seen.set(t.id, k);
    t.id = `${t.id}:${k}`;
    delete t.verdict;
    changed = true;
  }
  return changed;
}
function save(): void {
  if (!cache) return;
  const tmp = `${file()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(cache), "utf8");
    try { fs.renameSync(tmp, file()); } catch { fs.copyFileSync(tmp, file()); fs.rmSync(tmp, { force: true }); }
  } catch (e) { console.warn("[事件待办] 没存成：", e instanceof Error ? e.message : e); }
}

export function obsoleteEventCandidate(t: EventTodo): boolean {
  if (t.task || t.verdict || t.done || !t.quote) return false;
  if (otherPartySummaryQuote(t.quote) || ephemeralImmediateTodo(t.userTodo, t.quote)) return true;
  if (!t.where.startsWith("随身听")) return false;
  return explicitlyJoking(t.quote) || unclaimedInvitation(t.quote) || generalTeaching(t.quote);
}

export function matchedClosedTodo(t: EventTodo, rows: readonly TodoRow[]): EventTodo["done"] {
  if (t.done || t.task || t.verdict === "no" || !t.quote || t.userTodo.length < 4) return;
  const norm = (s: string) => s.replace(/[\s，。,.：:！!？?「」]/g, "");
  const q = norm(t.quote);
  const matches = rows.filter(r => {
    const created = Date.parse(r.createdAt);
    if (created < t.at - 60000 || created > t.endAt + 86400_000 || !norm(r.what).includes(norm(t.userTodo))) return false;
    const original = r.originNote.split("\n")[0].replace(/^.*?）：/, "");
    const evidence = norm(original);
    return evidence.length >= 12 && q.length >= 12 && (q.includes(evidence) || evidence.includes(q));
  });
  const row = matches.length === 1 ? matches[0] : null;
  if (row?.state === "done") return { at: Date.parse(row.closedAt), line: row.closedWhy };
}

export function eventTodoState(): { mode: EventTodoMode; runAt: number; cursor: number; lastError: string; running: boolean; todos: EventTodo[] } {
  const f = load();
  const rows = listTodos(-1);
  const shown = f.todos.filter(t => !obsoleteEventCandidate(t) && (t.verdict || t.task || !critiquesAssistantOutput(t.quote ?? ""))).map(t => {
    const done = matchedClosedTodo(t, rows);
    return done ? { ...t, done } : t;
  });
  return { mode: f.mode, runAt: f.runAt, cursor: f.cursor, lastError: f.lastError, running, todos: shown.sort((a, b) => b.endAt - a.endAt) };
}

export function setEventTodoMode(mode: EventTodoMode, now = Date.now()): void {
  const f = load();
  f.mode = mode;
  if (mode !== "off" && !f.cursor) f.cursor = now - FIRST_LOOKBACK_MS;
  save();
  console.log(`[事件待办] 试运行：${mode === "off" ? "关" : mode === "local" ? "本机模型" : "云端 DeepSeek"}`);
}

export function backgroundExtractCloudAllowed(): boolean {
  if (privacyOn()) return false;
  const mode = load().mode;
  if (mode === "local") return false;
  if (mode === "cloud") return true;
  return privateViaCloudOn();
}

export function deliverAgentId(): string { return load().deliverAgent ?? ""; }
export function setDeliverAgent(id: string): void {
  const f = load();
  if (id) f.deliverAgent = id; else delete f.deliverAgent;
  save();
  console.log(`[事件任务] 要交文件的事默认交给：${id || "dsh（默认）"}`);
}

export function setEventTodoVerdict(id: string, verdict: "yes" | "no" | null): void {
  const t = load().todos.find((x) => x.id === id);
  if (!t) return;
  if (verdict) t.verdict = verdict; else delete t.verdict;
  save();
}

const CLOUD_TIMEOUT_MS = 3 * 60_000;
export const eventCloudJudge: JudgeChat = async (req) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("DeepSeek 三分钟没回")), CLOUD_TIMEOUT_MS); });
  try {
    const r = await Promise.race([slotChat("extract", { model: CHAT_MODEL, temperature: 0, max_tokens: req.maxTokens, response_format: { type: "json_object" }, messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }] }, { caller: "event_todos", priority: "background_core" }), late]);
    return String(r.choices?.[0]?.message?.content ?? "").trim();
  } finally { clearTimeout(timer); }
};

const CH: Record<string, string> = { chat: "微信", recording: "随身听", phone: "手机截图", screen: "屏幕", ambient: "环境", world: "外界" };
const whereOf = (e: Episode) => `${CH[e.channel] ?? e.channel}${e.label ? `·${e.label}` : ""}`;

export function pickEpisodes(eps: readonly Episode[], done: ReadonlySet<string>, now: number): { todo: Episode[]; nextCursor: number } {
  const open = eps.filter((e) => e.endAt > now - CHAT_GAP_MS);
  return { todo: eps.filter((e) => e.endAt <= now - CHAT_GAP_MS && !done.has(e.id)), nextCursor: open.length ? Math.min(...open.map((e) => e.at)) - 1 : now - CHAT_GAP_MS };
}

export function toEventTodos(todos: readonly ThreadTodo[], groups: readonly { todo: string; items: number[] }[], epOf: ReadonlyMap<string, Episode>, now: number): EventTodo[] {
  return groups.map((g, k) => {
    const mine = g.items.map((i) => todos[i]);
    const eps = mine.map((t) => epOf.get(t.threadId)!).filter(Boolean);
    const last = mine[mine.length - 1];
    const helper = mine.find((t) => t.appTask && t.kind === "deliver") ?? mine.find((t) => t.appTask);
    return {
      id: `et:${eps[0]?.id ?? last.threadId}:${now}:${k + 1}`, at: Math.min(...eps.map((e) => e.at)), endAt: Math.max(...eps.map((e) => e.endAt)),
      where: [...new Set(eps.map(whereOf))].join(" / "), segIds: eps.flatMap((e) => e.segs.map((s) => s.id)),
      userTodo: g.todo || last.userTodo!, appTask: helper?.appTask ?? null, quote: mine.map((t) => t.quote).find(Boolean) ?? null, createdAt: now,
      ...(helper?.kind ? { kind: helper.kind } : {}), ...(helper?.files ? { files: helper.files } : {}), ...(helper?.query ? { query: helper.query } : {}),
    };
  });
}

const SENT_FILE = /^我（主人自己）\s*发来文件[：:]\s*(.+?)(（当时前后在说：.*)?$/;
const flatName = (s: string) => s.replace(/[\s，。,.！？!?、：:「」“”"'（）()_\-—]/g, "").toLowerCase();

export function doneLater(t: Pick<EventTodo, "userTodo" | "appTask" | "quote">, lines: readonly string[]): string {
  const said = ownDoneLine(t.userTodo, t.quote ?? "", lines);
  if (said) return said;
  const topic = `${t.userTodo} ${t.appTask ?? ""}`;
  for (const l of lines) {
    const m = SENT_FILE.exec(l.trim());
    if (!m) continue;
    const file = m[1].trim();
    if (flatName(topic).includes(flatName(file))) continue;
    const name = file.replace(/\.[a-z0-9]{1,5}$/i, "");
    if (sharesWords(name, topic) || sharesLatin(name, topic)) return `发来文件：${file}`;
  }
  return "";
}

const chatOf = (segId: string): string => {
  const p = parseChatGroupId(segId);
  if (!p) return "";
  return p.platform === "wechat" ? p.conversationId : `${p.platform}:${p.conversationId}`;
};

export function markDoneLater(todos: EventTodo[], segs: readonly { id: string; at: number; gist: string }[]): EventTodo[] {
  const hit: EventTodo[] = [];
  for (const t of todos) {
    if (t.done || t.task || t.verdict === "no") continue;
    const chats = new Set(t.segIds.map(chatOf).filter(Boolean));
    if (!chats.size) continue;
    const later = segs.filter((s) => s.at > t.endAt && chats.has(chatOf(s.id))).sort((a, b) => a.at - b.at);
    for (const s of later) {
      const line = doneLater(t, s.gist.split(/\n| \/ /));
      if (line) { t.done = { at: s.at, line }; hit.push(t); break; }
    }
  }
  return hit;
}

function closeDone(f: FileShape, now: number): void {
  const open = f.todos.filter((t) => !t.done && !t.task && t.verdict !== "no" && t.segIds.some((id) => chatOf(id)));
  if (!open.length) return;
  const chats = new Set(open.flatMap((t) => t.segIds.map(chatOf)).filter(Boolean));
  const segs = listSegments(Math.min(...open.map((x) => x.endAt)) + 1, now).filter((s) => chats.has(chatOf(s.id)))
    .map((s) => ({ id: s.id, at: s.at, gist: [s.gist, ...(s.label ? chatEvidence(s.label, s.at, s.endAt + 1).map((x) => x.text) : [])].join("\n") }));
  for (const t of markDoneLater(open, segs)) {
    console.log(`[事件待办] 「${t.userTodo.slice(0, 24)}」后来在「${t.where}」里像是办了：「${t.done!.line.slice(0, 40)}」`);
  }
}

let running = false;

export async function runEventTodos(
  now = Date.now(),
  judgeOverride?: JudgeChat,
  opts?: { skipChat?: boolean },
): Promise<number | null> {
  const f = load();
  if (f.mode === "off" || running || privacyOn() || !observedReady()) return null;
  running = true;
  try {
    const from = f.cursor || now - FIRST_LOOKBACK_MS;
    backfillSegments(from, now);
    const picked = pickEpisodes(episodesOf(listSegments(from, now)), new Set(f.doneEps), now);
    const skipChat = opts?.skipChat ?? (!judgeOverride && process.env.PARTITA_EVENT_TODO_CHAT !== "1");
    const skippedChatIds = skipChat ? picked.todo.filter((e) => e.channel === "chat").map((e) => e.id) : [];
    const eps = skipChat ? picked.todo.filter((e) => e.channel !== "chat") : picked.todo;
    f.runAt = now;
    if (!eps.length) {
      f.cursor = picked.nextCursor;
      if (skippedChatIds.length) f.doneEps = [...f.doneEps, ...skippedChatIds].slice(-3000);
      f.lastError = "";
      closeDone(f, now);
      save();
      return 0;
    }
    const judge = judgeOverride ?? (f.mode === "cloud" ? eventCloudJudge : localLongJudge);
    const threads: Thread[] = eps.map((e) => ({ id: e.id, title: "（一个段落）", segIds: e.segs.map((s) => s.id), episodeIds: [e.id], firstAt: e.at, lastAt: e.endAt, last: e }));
    const failed = { ids: [] as string[], error: "" };
    const raw = await rawForSegments(eps.flatMap((e) => e.segs)).catch(() => new Map<string, string>());
    const existingCross: CrossChatTask[] = f.todos
      .filter((t) => !t.done && t.verdict !== "no" && now - t.endAt < KEEP_MS)
      .map((t) => ({ what: t.userTodo, source: t.where, ...(t.quote ? { quote: t.quote } : {}) }));
    const crossPool = collectActiveCrossChatTasks(now, existingCross);
    const preGate = !judgeOverride && f.mode === "cloud"
      ? (lines: readonly string[]) => shouldRunStrongExtract(lines, { tag: "event_todos" })
      : undefined;
    const mergedAliases = await (await import("../ownerAliases")).effectiveOwnerAliases();
    const todos = await threadTodos(threads, eps, judge, failed, raw, mergedAliases, crossPool, preGate);
    if (failed.ids.length === eps.length) throw new Error(`${eps.length} 个段落全没理成：${failed.error}`);
    const epOf = new Map(eps.map((e) => [e.id, e]));
    const groups = await dedupeTodos(todos, (t) => whereOf(epOf.get(t.threadId)!), judge);
    const fresh = toEventTodos(todos, groups, epOf, now);
    f.todos = [...f.todos.filter((t) => now - t.endAt < KEEP_MS), ...fresh];
    f.cursor = picked.nextCursor;
    const bad = new Set(failed.ids);
    f.doneEps = [...f.doneEps, ...skippedChatIds, ...eps.filter((e) => !bad.has(e.id)).map((e) => e.id)].slice(-3000);
    if (bad.size) f.cursor = Math.min(f.cursor, ...eps.filter((e) => bad.has(e.id)).map((e) => e.at - 1));
    f.lastError = bad.size ? `${bad.size} 个段落没理成，下次再试：${failed.error}` : "";
    closeDone(f, now);
    save();
    console.log(`[事件待办] 理了 ${eps.length} 个非微信段落${skippedChatIds.length ? `（跳过 ${skippedChatIds.length} 个已由 V2 处理的微信段落）` : ""}，出了 ${fresh.length} 条（${f.mode === "cloud" ? "云端" : "本机"}）`);
    return fresh.length;
  } catch (e) {
    f.lastError = e instanceof Error ? e.message : String(e);
    save();
    console.warn("[事件待办] 这一遍没理成：", f.lastError);
    return null;
  } finally { running = false; }
}

export function migrateLegacyEventTodosToTodosDb(now = Date.now()): { migrated: number; skipped: number } {
  const f = load();
  if (f.migratedToTodosDbAt && f.migratedToTodosDbAt > 0) return { migrated: 0, skipped: 0 };
  const existing = listTodos();
  const existingNorm = new Set(existing.map((t) => t.what.replace(/\s+/g, "").toLowerCase()));
  let migrated = 0;
  let skipped = 0;
  const MIGRATE_LOOKBACK_MS = 14 * 86_400_000;
  for (const item of f.todos) {
    if (item.verdict !== "yes" || item.done) { skipped++; continue; }
    if (item.endAt && now - item.endAt > MIGRATE_LOOKBACK_MS) { skipped++; continue; }
    const what = (item.userTodo || "").trim();
    if (!what) { skipped++; continue; }
    const norm = what.replace(/\s+/g, "").toLowerCase();
    if (existingNorm.has(norm)) { skipped++; continue; }
    try {
      const createdId = addTodo({
        what,
        origin: "extracted",
        discharge: "on_say_done",
        confidence: null,
        originNote: `历史事件待办迁移（${item.where || "事件线"}）：${item.quote || what}`,
      });
      if (createdId > 0) {
        existingNorm.add(norm);
        migrated++;
      } else {
        skipped++;
      }
    } catch {
      skipped++;
    }
  }
  f.migratedToTodosDbAt = now;
  save();
  if (migrated > 0) {
    console.log(`[事件待办·退役收口] 已将 ${migrated} 条已确认历史事项平滑迁移至 todos.db`);
  }
  return { migrated, skipped };
}

let started = false;
export function startEventTodos(): void {
  if (started) return;
  started = true;
  setTimeout(() => {
    try { migrateLegacyEventTodosToTodosDb(); } catch {  }
    void runEventTodos();
  }, 2 * 60_000).unref?.();
  setInterval(() => { void runEventTodos(); }, RUN_EVERY_MS).unref?.();
}

export function eventTodoByFolder(folder: string): EventTodo | undefined {
  return load().todos.find(t => t.task?.folder && t.task.folder.toLowerCase() === folder.toLowerCase());
}
export function eventTodoById(id: string): EventTodo | undefined { return load().todos.find((t) => t.id === id); }

export function bundleOf(todos: readonly EventTodo[], t: EventTodo): { steps: EventTodo[]; mentioned: EventTodo[] } {
  const sib = todos.filter((x) => x.id !== t.id && x.segIds[0] === t.segIds[0] && x.appTask && x.kind !== "quick" && !x.task && x.verdict !== "no");
  return { steps: [t, ...sib.filter((x) => x.verdict === "yes")], mentioned: sib.filter((x) => x.verdict !== "yes") };
}
export function eventTodoBundle(t: EventTodo): ReturnType<typeof bundleOf> { return bundleOf(load().todos, t); }

export function markEventTodoTask(id: string, task: NonNullable<EventTodo["task"]>): void {
  const t = load().todos.find((x) => x.id === id);
  if (!t) return;
  t.task = task;
  save();
}

export function eventTodoSources(t: EventTodo): { at: number; where: string; text: string }[] {
  const ids = new Set(t.segIds);
  return listSegments(t.at - 1, t.endAt + 1).filter((s) => ids.has(s.id)).map((s) => ({ at: s.at, where: `${CH[s.channel] ?? s.channel}${s.label ? `·${s.label}` : ""}`, text: s.gist }));
}

export async function eventTodoRaw(t: EventTodo): Promise<{ name: string; text: string }[]> {
  const ids = new Set(t.segIds);
  const segs = listSegments(t.at - 1, t.endAt + 1).filter((s) => ids.has(s.id) && s.channel === "recording");
  const out: { name: string; text: string }[] = [];
  for (const from of ["phone", "pc"] as const) {
    const mine = segs.filter((s) => s.ref.startsWith("phone-mic:") === (from === "phone"));
    if (!mine.length) continue;
    const lines = await recordingLines(Math.min(...mine.map((s) => s.at)), Math.max(...mine.map((s) => s.endAt)), from).catch(() => []);
    if (lines.length) out.push({ name: from === "phone" ? "录音原话_手机随身听.txt" : "录音原话_电脑录到的.txt", text: `机器转写的原话，人名、专业词常听错（「他说」= 声纹认出是主人）。\n\n${rawText(lines)}\n` });
  }
  return out;
}

export function syncTaskAsks(id: string, now = Date.now()): TaskAsk[] {
  const t = load().todos.find((x) => x.id === id);
  if (!t?.task?.folder) return t?.task?.asks ?? [];
  const old = t.task.asks ?? [];
  const next = mergeAsks(old, readFolderMissing(t.task.folder), now);
  if (JSON.stringify(next) !== JSON.stringify(old)) { t.task.asks = next; save(); }
  return next;
}

export function updateTaskAsk(id: string, k: number, patch: Partial<TaskAsk>): TaskAsk | null {
  const a = load().todos.find((x) => x.id === id)?.task?.asks?.[k];
  if (!a) return null;
  Object.assign(a, patch);
  save();
  return a;
}
