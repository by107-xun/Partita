import crypto from "node:crypto";
import Database from "better-sqlite3";
import type { DataDomain, PhoneNote, PhoneNoteSource } from "../../shared/protocol";
import { dueFromQuote } from "../judge/todoJudge";
import { deleteObservedGroup, observedReady, recordObserved } from "../observed/store";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { addTodo, closeTodo, mergeIntoTodo, onTodoClosed, openTodos, reopenedByOwner, todoById } from "../todos";
import { sameThing } from "../todoLogic";
import { livePhoneSessions, type PhoneSession } from "./session";

const MAX_BODY_CHARS = 16_384;
const MAX_TITLE_CHARS = 80;
const TOMBSTONE_KEEP_MS = 30 * 86_400_000;
const VALID_SOURCES = new Set<PhoneNoteSource>(["widget", "tile", "app", "share", "brain"]);

let db: Database.Database | null = null;
export function phoneNotesDb(): Database.Database | null { return db; }
let todoSyncWired = false;
let syncingFromNote = false;
let syncingFromTodo = false;
const changeListeners: Array<() => void> = [];

export function onPhoneNotesChanged(fn: () => void): () => void {
  changeListeners.push(fn);
  return () => {
    const i = changeListeners.indexOf(fn);
    if (i >= 0) changeListeners.splice(i, 1);
  };
}

function emitChanged(): void {
  for (const fn of changeListeners) {
    try { fn(); } catch {  }
  }
}

export function initPhoneNotes(file = dataPath("phone-notes.db")): boolean {
  try {
    if (db) { try { db.close(); } catch {  } db = null; }
    const d = new Database(file);
    d.pragma("journal_mode = WAL");
    d.pragma("busy_timeout = 3000");
    d.exec(`
      CREATE TABLE IF NOT EXISTS phone_notes (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL,
        domain TEXT NOT NULL DEFAULT 'life',
        local_only INTEGER NOT NULL DEFAULT 0,
        tags_json TEXT NOT NULL DEFAULT '[]',
        pinned INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        deleted INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'app',
        origin_app TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        rev INTEGER NOT NULL DEFAULT 1,
        linked_todo_id INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_phone_notes_updated ON phone_notes(updated_at DESC);
    `);
    db = d;
    wireTodoCloseSync();
    return true;
  } catch (e) {
    console.error("[便签] 打开 phone-notes.db 失败：", e);
    db = null;
    return false;
  }
}

export function phoneNotesReady(): boolean {
  return db !== null;
}

export function _closePhoneNotesForTest(): void {
  if (db) { try { db.close(); } catch {  } db = null; }
}

function ensureDb(): Database.Database | null {
  if (!db) initPhoneNotes();
  return db;
}

const SENSITIVE_NOTE_RE = /(?:密码|口令|通行码|门禁(?:码|密码)?|开锁码|取件密码|pin码?|secret|api[\s_-]?key|access[\s_-]?token|私钥|密钥|秘钥|sk-[A-Za-z0-9]{10,}|身份证(?:号)?|银行卡(?:号)?|卡号\s*[:：是]|账号.{0,8}(?:密码|[:：是])|wifi.{0,6}(?:密码|口令))/i;

export function containsSensitiveNoteContent(title: string, body: string): boolean {
  const joined = `${title}\n${body}`;
  return SENSITIVE_NOTE_RE.test(joined);
}

export function shouldAcceptIncomingNote(
  existing: Pick<PhoneNote, "updatedAt" | "rev"> | null,
  incoming: Pick<PhoneNote, "updatedAt" | "rev">,
): boolean {
  if (!existing) return true;
  if (incoming.updatedAt !== existing.updatedAt) return incoming.updatedAt > existing.updatedAt;
  return incoming.rev > existing.rev;
}

export interface ChecklistAnalysis {
  hasChecklist: boolean;
  openItems: string[];
  doneItems: string[];
  allDone: boolean;
}

const CHECKBOX_LINE_RE = /^\s*(?:[-*•]\s*)?\[([ xX✓√])\]\s+(.+?)\s*$/;

export function parseNoteChecklist(body: string): ChecklistAnalysis {
  const openItems: string[] = [];
  const doneItems: string[] = [];
  for (const line of String(body || "").split(/\r?\n/)) {
    const m = CHECKBOX_LINE_RE.exec(line);
    if (!m) continue;
    const text = m[2].trim();
    if (!text) continue;
    if (m[1] === " ") openItems.push(text);
    else doneItems.push(text);
  }
  const hasChecklist = openItems.length + doneItems.length > 0;
  return { hasChecklist, openItems, doneItems, allDone: hasChecklist && openItems.length === 0 };
}

export function markNoteChecklistDone(body: string): { body: string; changed: boolean } {
  let changed = false;
  const next = String(body || "").split(/\r?\n/).map((line) => {
    const m = /^(\s*(?:[-*•]\s*)?)\[ \](\s+.+)$/.exec(line);
    if (!m) return line;
    changed = true;
    return `${m[1]}[x]${m[2]}`;
  }).join("\n");
  return { body: next, changed };
}

export interface NoteTriageResult {
  kind: "todo" | "info";
  todoWhat?: string;
  dueText?: string;
}

const PURE_INFO_RE = /^(?:(?:密码|口令|门禁|账号|手机号|电话|邮箱|地址|房间号|卡号|税号|工号|学号|网址|链接|备注|参考|笔记|想法|摘录|书单|片单|配置|型号|尺寸|度数|瞳距)[\s:：是]|https?:\/\/)/i;
const TODO_TIME_RE = /(?:今[天日早晚]|明[天日早晚]|后[天日]|下周|本周|这周|周[一二三四五六日天末]|星期[一二三四五六日天末]|\d{1,2}月\d{1,2}[日号]?|\d{1,2}[点时:：](?:\d{1,2}|半)?|上午|下午|晚上|中午|下课|下班|月底|年底|之前|前|截止)/;
const TODO_ACTION_RE = /(?:记得|别忘|提醒|要去|要交|要发|要给|要买|要改|要办|要审|要填|要写|要查|要问|要约|去拿|去取|去盖章|去办|去买|发给|交给|提交|交稿|交表|交报告|交作业|报销|预约|回复|整理|复盘|准备|联系|打卡|缴费|签到|签字|打印|寄|还给|带给|开会|例会|组会|面试|笔试|考试|测验|答辩|上课|补课|取快递|拿快递|寄快递|聚餐|约饭|复诊|体检|值班|监考|出发|集合|给.{0,8}(?:发|交|寄|送|回|看|传|报告|资料|文件))/;

export function classifyNoteIntent(title: string, body: string, sensitive = false): NoteTriageResult {
  if (sensitive) return { kind: "info" };
  const t = title.trim();
  const b = body.trim();
  if (!t && !b) return { kind: "info" };

  const cl = parseNoteChecklist(b);
  if (cl.hasChecklist) {
    if (cl.openItems.length > 0) {
      const what = (cl.openItems.length === 1 ? cl.openItems[0] : (t || cl.openItems[0])).slice(0, 48);
      return { kind: "todo", todoWhat: what, dueText: `${t}\n${cl.openItems[0]}` };
    }
    return { kind: "info" };
  }

  const firstLine = (t || b.split(/\r?\n/)[0] || "").trim();
  const joined = `${t} ${b}`.trim();
  if (PURE_INFO_RE.test(firstLine) || PURE_INFO_RE.test(b)) return { kind: "info" };
  if (b.length > 180 && !/^(?:待办|TODO|todo)[:：\s]/.test(firstLine)) return { kind: "info" };

  const explicitTodoPrefix = /^(?:待办|TODO)[:：\s]+(.+)/i.exec(firstLine);
  if (explicitTodoPrefix) {
    const what = explicitTodoPrefix[1].trim().slice(0, 48);
    if (what.length >= 2) return { kind: "todo", todoWhat: what, dueText: joined };
  }

  const hasAction = TODO_ACTION_RE.test(joined);
  const hasTime = TODO_TIME_RE.test(joined);
  if (hasAction && (hasTime || firstLine.length <= 36)) {
    const what = (t && t.length >= 2 ? t : firstLine).slice(0, 48);
    return { kind: "todo", todoWhat: what, dueText: joined };
  }
  return { kind: "info" };
}

export function normalizeIncomingNote(raw: Partial<PhoneNote>, now: number): PhoneNote | null {
  const id = String(raw.id ?? "").trim().slice(0, 64);
  if (!id || !/^[A-Za-z0-9._:-]{3,64}$/.test(id)) return null;
  const body = String(raw.body ?? "").slice(0, MAX_BODY_CHARS);
  const title = typeof raw.title === "string" ? raw.title.trim().slice(0, MAX_TITLE_CHARS) : "";
  const deleted = raw.deleted === true;
  if (!deleted && !body.trim() && !title) return null;

  const domain: DataDomain = raw.domain === "work" ? "work" : "life";
  const sensitive = !deleted && containsSensitiveNoteContent(title, body);
  const localOnly = raw.localOnly === true || sensitive || (privacyOn() && raw.localOnly !== false);
  const source: PhoneNoteSource = VALID_SOURCES.has(raw.source as PhoneNoteSource) ? (raw.source as PhoneNoteSource) : "app";
  const tags = Array.isArray(raw.tags)
    ? raw.tags.map((x) => String(x ?? "").trim().slice(0, 20)).filter(Boolean).slice(0, 8)
    : [];
  const createdAt = Number.isFinite(raw.createdAt) && Number(raw.createdAt) > 0 ? Math.round(Number(raw.createdAt)) : now;
  const updatedAt = Number.isFinite(raw.updatedAt) && Number(raw.updatedAt) > 0 ? Math.round(Number(raw.updatedAt)) : now;
  const rev = Number.isFinite(raw.rev) && Number(raw.rev) >= 1 ? Math.round(Number(raw.rev)) : 1;

  return {
    id,
    ...(title ? { title } : {}),
    body,
    domain,
    localOnly,
    ...(tags.length ? { tags } : {}),
    pinned: raw.pinned === true,
    archived: raw.archived === true,
    deleted,
    source,
    ...(typeof raw.originApp === "string" && raw.originApp.trim() ? { originApp: raw.originApp.trim().slice(0, 64) } : {}),
    createdAt,
    updatedAt,
    rev,
    ...(typeof raw.linkedTodoId === "number" && Number.isFinite(raw.linkedTodoId) ? { linkedTodoId: raw.linkedTodoId } : {}),
  };
}

interface NoteRow {
  id: string;
  title: string;
  body: string;
  domain: string;
  local_only: number;
  tags_json: string;
  pinned: number;
  archived: number;
  deleted: number;
  source: string;
  origin_app: string;
  created_at: number;
  updated_at: number;
  rev: number;
  linked_todo_id: number | null;
}

function rowToNote(r: NoteRow): PhoneNote {
  let tags: string[] = [];
  try { const arr = JSON.parse(r.tags_json); if (Array.isArray(arr)) tags = arr.map(String).filter(Boolean); } catch {  }
  return {
    id: r.id,
    ...(r.title ? { title: r.title } : {}),
    body: r.body,
    domain: r.domain === "work" ? "work" : "life",
    localOnly: r.local_only === 1,
    ...(tags.length ? { tags } : {}),
    pinned: r.pinned === 1,
    archived: r.archived === 1,
    deleted: r.deleted === 1,
    source: VALID_SOURCES.has(r.source as PhoneNoteSource) ? (r.source as PhoneNoteSource) : "app",
    ...(r.origin_app ? { originApp: r.origin_app } : {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    rev: r.rev,
    linkedTodoId: r.linked_todo_id ?? null,
  };
}

export function getPhoneNote(id: string): PhoneNote | null {
  const d = ensureDb();
  if (!d) return null;
  const r = d.prepare("SELECT * FROM phone_notes WHERE id = ?").get(id) as NoteRow | undefined;
  return r ? rowToNote(r) : null;
}

export function listPhoneNotes(opts: { includeArchived?: boolean; includeDeleted?: boolean; sinceMs?: number } = {}): PhoneNote[] {
  const d = ensureDb();
  if (!d) return [];
  const where: string[] = [];
  const args: unknown[] = [];
  if (!opts.includeDeleted) where.push("deleted = 0");
  if (!opts.includeArchived && !opts.includeDeleted) where.push("archived = 0");
  if (typeof opts.sinceMs === "number" && opts.sinceMs > 0) {
    where.push("updated_at > ?");
    args.push(opts.sinceMs);
  }
  const sql = `SELECT * FROM phone_notes ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY pinned DESC, updated_at DESC LIMIT 300`;
  return (d.prepare(sql).all(...args) as NoteRow[]).map(rowToNote);
}

export function pruneDeletedPhoneNotes(now = Date.now()): number {
  const d = ensureDb();
  if (!d) return 0;
  const res = d.prepare("DELETE FROM phone_notes WHERE deleted = 1 AND updated_at < ?").run(now - TOMBSTONE_KEEP_MS);
  return res.changes;
}

function saveNoteRow(note: PhoneNote): void {
  const d = ensureDb();
  if (!d) return;
  d.prepare(`
    INSERT INTO phone_notes (
      id, title, body, domain, local_only, tags_json, pinned, archived, deleted,
      source, origin_app, created_at, updated_at, rev, linked_todo_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      body = excluded.body,
      domain = excluded.domain,
      local_only = excluded.local_only,
      tags_json = excluded.tags_json,
      pinned = excluded.pinned,
      archived = excluded.archived,
      deleted = excluded.deleted,
      source = excluded.source,
      origin_app = excluded.origin_app,
      updated_at = excluded.updated_at,
      rev = excluded.rev,
      linked_todo_id = excluded.linked_todo_id
  `).run(
    note.id,
    note.title ?? "",
    note.body,
    note.domain,
    note.localOnly ? 1 : 0,
    JSON.stringify(note.tags ?? []),
    note.pinned ? 1 : 0,
    note.archived ? 1 : 0,
    note.deleted ? 1 : 0,
    note.source,
    note.originApp ?? "",
    note.createdAt,
    note.updatedAt,
    note.rev,
    note.linkedTodoId ?? null,
  );
}

function syncNoteToObserved(note: PhoneNote): void {
  if (!observedReady()) return;
  const groupId = `note:${note.id}`;
  deleteObservedGroup(groupId);
  if (note.deleted || note.archived) return;
  const head = note.title ? `《${note.title}》` : "";
  const statement = `${head}${note.body.trim()}`.trim();
  if (!statement) return;
  recordObserved({
    channel: "note",
    points: [statement],
    sourceLabel: note.domain === "work" ? "工作便签" : "生活便签",
    doing: note.title || "",
    fromMs: note.updatedAt,
    toMs: note.updatedAt,
    groupId,
    localOnly: note.localOnly,
    domain: note.domain,
    skipSecretFilter: note.localOnly,
  });
}

function syncNoteToTodos(note: PhoneNote, prev: PhoneNote | null, now: number): number | null {
  let linkedId = note.linkedTodoId ?? prev?.linkedTodoId ?? null;
  if (syncingFromTodo) return linkedId;
  syncingFromNote = true;
  try {
    if (linkedId) {
      const existingTodo = todoById(linkedId);
      if (existingTodo && existingTodo.state === "open") {
        if (note.deleted) {
          closeTodo(linkedId, "dropped", "对应手机便签已删除");
          return linkedId;
        }
        const cl = parseNoteChecklist(note.body);
        if ((note.archived || cl.allDone) && !reopenedByOwner(linkedId)) {
          closeTodo(linkedId, "done", note.archived ? "对应手机便签已归档" : "手机便签清单已勾选完成");
          return linkedId;
        }
      }
      return linkedId;
    }

    if (note.deleted || note.archived) return null;

    const sensitive = containsSensitiveNoteContent(note.title ?? "", note.body);
    const triage = classifyNoteIntent(note.title ?? "", note.body, sensitive);
    if (triage.kind !== "todo" || !triage.todoWhat) return null;

    const dueAt = triage.dueText ? (dueFromQuote(triage.dueText, note.updatedAt, now) ?? "") : "";
    const existingOpen = openTodos(150).filter((t) => t.origin !== "residue");
    const normWhat = (s: string) => s.replace(/[\s，。,.！？!?、：:「」『』“”"'（）()【】\[\]]+/g, "").toLowerCase();
    const todoWhat = triage.todoWhat;
    const targetNorm = normWhat(todoWhat);
    const matched = existingOpen.find((t) => {
      if (sameThing(t.what, todoWhat)) return true;
      const tn = normWhat(t.what);
      if (targetNorm.length < 5 || tn.length < 5) return false;
      const ga = new Set<string>();
      const gb = new Set<string>();
      for (let i = 0; i + 1 < targetNorm.length; i++) ga.add(targetNorm.slice(i, i + 2));
      for (let i = 0; i + 1 < tn.length; i++) gb.add(tn.slice(i, i + 2));
      let hit = 0;
      for (const g of ga) if (gb.has(g)) hit++;
      return (2 * hit) / (ga.size + gb.size) >= 0.72;
    });
    if (matched) {
      linkedId = matched.id;
      if (!note.localOnly) {
        mergeIntoTodo(
          matched.id,
          { note: `手机便签补充（${note.source}）：${triage.todoWhat}`, ...(dueAt ? { dueAt } : {}) },
          `手机便签与已有待办 #${matched.id} 为同一件事`,
        );
      }
      console.log(`[便签→待办] 命中已有待办 #${matched.id}，直接关联不再重复建单`);
      return linkedId;
    }

    const id = addTodo({
      what: triage.todoWhat,
      dueAt,
      origin: "told",
      originNote: note.localOnly ? "来自手机便签（仅本机）" : `来自手机便签（${note.source}）`,
      discharge: dueAt ? "at_time" : "on_say_done",
    });
    if (id) {
      linkedId = id;
      console.log(`[便签→待办] 无声记下 #${id}（domain=${note.domain}，localOnly=${note.localOnly ? 1 : 0}）`);
      if (!note.localOnly && existingOpen.length > 0 && !process.env.NODE_TEST_CONTEXT) {
        void import("../todoMerge").then(({ sweepDuplicateForTodos }) => sweepDuplicateForTodos([id])).catch(() => {});
      }
    }
    return linkedId;
  } catch (e) {
    console.warn("[便签→待办] 联动跳过（待办库可能未初始化）：", e instanceof Error ? e.message : e);
    return linkedId;
  } finally {
    syncingFromNote = false;
  }
}

function wireTodoCloseSync(): void {
  if (todoSyncWired) return;
  todoSyncWired = true;
  onTodoClosed(({ id, state }) => {
    if (syncingFromNote || !db) return;
    if (state !== "done") return;
    const row = db.prepare("SELECT * FROM phone_notes WHERE linked_todo_id = ? AND deleted = 0 LIMIT 1").get(id) as NoteRow | undefined;
    if (!row) return;
    const cur = rowToNote(row);
    const now = Date.now();
    const { body, changed } = markNoteChecklistDone(cur.body);
    const next: PhoneNote = {
      ...cur,
      body: changed ? body : cur.body,
      archived: changed ? cur.archived : true,
      updatedAt: Math.max(now, cur.updatedAt + 1),
      rev: cur.rev + 1,
    };
    syncingFromTodo = true;
    try {
      saveNoteRow(next);
      syncNoteToObserved(next);
      pushNotesToPhones([next], now);
      emitChanged();
      console.log(`[待办→便签] 待办 #${id} 已完成，已回写并同步便签 ${next.id}`);
    } finally {
      syncingFromTodo = false;
    }
  });
}

export function pushNotesToPhones(notes: readonly PhoneNote[], serverNow = Date.now(), excludeSid?: string): void {
  if (!notes.length) return;
  for (const s of livePhoneSessions()) {
    if (excludeSid && s.sid === excludeSid) continue;
    try {
      s.send({ type: "note_sync", notes: [...notes], serverNow });
    } catch {  }
  }
}

export function upsertNoteFromPhone(
  raw: Partial<PhoneNote>,
  now = Date.now(),
  opts: { session?: PhoneSession; toLocalTime?: (ms: number) => number } = {},
): { ok: boolean; accepted: boolean; note: PhoneNote | null } {
  const adjust = opts.toLocalTime ?? ((ms: number) => ms);
  const adjustedRaw: Partial<PhoneNote> = {
    ...raw,
    ...(typeof raw.createdAt === "number" ? { createdAt: adjust(raw.createdAt) } : {}),
    ...(typeof raw.updatedAt === "number" ? { updatedAt: adjust(raw.updatedAt) } : {}),
  };
  const incoming = normalizeIncomingNote(adjustedRaw, now);
  if (!incoming) {
    if (opts.session && typeof raw.id === "string" && raw.id) {
      opts.session.send({ type: "note_ack", id: raw.id, rev: Number(raw.rev) || 0, updatedAt: now, ok: false });
    }
    return { ok: false, accepted: false, note: null };
  }

  const existing = getPhoneNote(incoming.id);
  if (!shouldAcceptIncomingNote(existing, incoming)) {
    if (opts.session && existing) {
      opts.session.send({ type: "note_ack", id: incoming.id, rev: existing.rev, updatedAt: existing.updatedAt, ok: true, localOnly: existing.localOnly });
      opts.session.send({ type: "note_sync", notes: [existing], serverNow: now });
    }
    return { ok: true, accepted: false, note: existing };
  }

  const linkedTodoId = syncNoteToTodos(incoming, existing, now);
  const stored: PhoneNote = { ...incoming, linkedTodoId };
  saveNoteRow(stored);
  syncNoteToObserved(stored);
  pruneDeletedPhoneNotes(now);

  console.log(`[便签] 收到手机同步（id=${stored.id.slice(0, 12)}，${stored.deleted ? "删除" : `${stored.body.length}字`}，domain=${stored.domain}，localOnly=${stored.localOnly ? 1 : 0}，rev=${stored.rev}）`);

  if (opts.session) {
    opts.session.send({ type: "note_ack", id: stored.id, rev: stored.rev, updatedAt: stored.updatedAt, ok: true, localOnly: stored.localOnly });
  }
  pushNotesToPhones([stored], now, opts.session?.sid);
  emitChanged();
  return { ok: true, accepted: true, note: stored };
}

export function handlePhoneNoteSyncReq(s: PhoneSession, sinceMs: number, now = Date.now()): void {
  const since = Number.isFinite(sinceMs) && sinceMs > 0 ? Math.round(sinceMs) : 0;
  const notes = listPhoneNotes({ includeArchived: true, includeDeleted: true, sinceMs: since });
  s.send({ type: "note_sync", notes, serverNow: now });
}

export function upsertNoteFromBrain(
  input: {
    id?: string;
    title?: string;
    body: string;
    domain?: DataDomain;
    localOnly?: boolean;
    tags?: string[];
    pinned?: boolean;
    archived?: boolean;
  },
  now = Date.now(),
): PhoneNote | null {
  const id = (input.id || "").trim() || `note_${now.toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
  const existing = getPhoneNote(id);
  const candidate = normalizeIncomingNote({
    id,
    title: input.title ?? existing?.title,
    body: input.body,
    domain: input.domain ?? existing?.domain ?? "life",
    localOnly: input.localOnly ?? existing?.localOnly ?? false,
    tags: input.tags ?? existing?.tags,
    pinned: input.pinned ?? existing?.pinned ?? false,
    archived: input.archived ?? existing?.archived ?? false,
    deleted: false,
    source: existing?.source ?? "brain",
    originApp: existing?.originApp,
    createdAt: existing?.createdAt ?? now,
    updatedAt: Math.max(now, (existing?.updatedAt ?? 0) + 1),
    rev: (existing?.rev ?? 0) + 1,
    linkedTodoId: existing?.linkedTodoId ?? null,
  }, now);
  if (!candidate) return null;

  const linkedTodoId = syncNoteToTodos(candidate, existing, now);
  const stored: PhoneNote = { ...candidate, linkedTodoId };
  saveNoteRow(stored);
  syncNoteToObserved(stored);
  pushNotesToPhones([stored], now);
  emitChanged();
  console.log(`[便签] 控制台保存（id=${stored.id.slice(0, 12)}，${stored.body.length}字，domain=${stored.domain}，localOnly=${stored.localOnly ? 1 : 0}，rev=${stored.rev}）`);
  return stored;
}

export function deleteNoteFromBrain(id: string, now = Date.now()): PhoneNote | null {
  const existing = getPhoneNote(id);
  if (!existing || existing.deleted) return existing;
  const tomb: PhoneNote = {
    ...existing,
    deleted: true,
    updatedAt: Math.max(now, existing.updatedAt + 1),
    rev: existing.rev + 1,
  };
  syncNoteToTodos(tomb, existing, now);
  saveNoteRow(tomb);
  syncNoteToObserved(tomb);
  pushNotesToPhones([tomb], now);
  emitChanged();
  console.log(`[便签] 控制台软删除（id=${tomb.id.slice(0, 12)}，rev=${tomb.rev}）`);
  return tomb;
}
