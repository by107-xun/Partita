import crypto from "node:crypto";
import { chooseLead, noteLeadHabit } from "./todoLead";
import { memoryDb } from "./memory";
import { clockOnTodoDay, keepsAttendanceTime } from "./judge/todoJudge";
import { appDayKey } from "./timezone";
import { hasExplicitClockTime, resolveScheduleAnchorLive } from "./context/groundingPacket";
import { resolveMatterLive } from "./matters/store";
import {
  type TodoDischarge, type TodoLike, type TodoOrigin, type TodoState,
  DEFAULT_LEAD_MIN, canCreate, dischargeAfterDueEdit, groundedLead, isLightweightMiniProgramTodo, isUnclaimedDivisionPlaceholderTodo, keepsOldDue, syncTitleTimeForReschedule,
} from "./todoLogic";

export interface TodoRow extends TodoLike {
  id: number;
  syncUuid?: string;
  closedAt: string;
  closedWhy: string;
}

const nowIso = () => new Date().toISOString();

export function initTodos(): boolean {
  const db = memoryDb();
  if (!db) return false;
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS todos (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        what        TEXT NOT NULL,
        due_at      TEXT NOT NULL DEFAULT '',   -- ISO；空 = 没有时间点
        created_at  TEXT NOT NULL,
        origin      TEXT NOT NULL,              -- extracted | residue | told
        origin_note TEXT NOT NULL DEFAULT '',   -- 从哪句话/哪件事来的，问的时候用得上
        confidence  REAL,                       -- ★ 可空 = 【不知道】，绝不用 1 顶替
        discharge   TEXT NOT NULL,              -- ★★ 销账条件，创建时必填（R3）
        state       TEXT NOT NULL DEFAULT 'open',
        asked_at    TEXT NOT NULL DEFAULT '',   -- 过点之后【销账】问过一次的时刻；别反复问
        lead_min    INTEGER NOT NULL DEFAULT 15, -- ★ 提前多少分钟提醒：模型按事情性质估，代码夹住
        reminded_at TEXT NOT NULL DEFAULT '',   -- 【提前提醒】过一次的时刻。和 asked_at 是两个时刻，别合并
        closed_at   TEXT NOT NULL DEFAULT '',
        closed_why  TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_todo_open ON todos(state, due_at);
    `);
    const cols = new Set((db.prepare("pragma table_info(todos)").all() as { name: string }[]).map((c) => c.name));
    if (!cols.has("lead_min")) db.exec(`ALTER TABLE todos ADD COLUMN lead_min INTEGER NOT NULL DEFAULT ${DEFAULT_LEAD_MIN}`);
    if (!cols.has("reminded_at")) db.exec("ALTER TABLE todos ADD COLUMN reminded_at TEXT NOT NULL DEFAULT ''");
    if (!cols.has("sync_uuid")) db.exec("ALTER TABLE todos ADD COLUMN sync_uuid TEXT NOT NULL DEFAULT ''");
    db.exec("CREATE INDEX IF NOT EXISTS idx_todo_sync_uuid ON todos(sync_uuid)");
    const missingUuids = db.prepare("SELECT id FROM todos WHERE sync_uuid = '' OR sync_uuid IS NULL").all() as { id: number }[];
    if (missingUuids.length) {
      const fill = db.prepare("UPDATE todos SET sync_uuid = ? WHERE id = ?");
      db.transaction(() => { for (const r of missingUuids) fill.run(crypto.randomUUID(), r.id); })();
    }
    const n = (db.prepare("select count(*) as n from todos where state='open'").get() as { n: number }).n;
    reopened.clear();
    for (const row of db.prepare("select id from todos where state='open' and closed_why like '主人恢复了（原来：%'").all() as { id: number }[]) reopened.add(row.id);
    console.log(`[待办] 就绪：还挂着 ${n} 条`);
    return true;
  } catch (e) {
    console.error("[待办] 建表失败（不影响别的）：", e);
    return false;
  }
}

const toRow = (r: any): TodoRow => ({
  id: r.id, syncUuid: String(r.sync_uuid ?? ""), what: r.what, dueAt: r.due_at, createdAt: r.created_at,
  origin: r.origin as TodoOrigin, originNote: r.origin_note,
  confidence: r.confidence === null || r.confidence === undefined ? null : Number(r.confidence),
  discharge: r.discharge as TodoDischarge, state: r.state as TodoState,
  askedAt: r.asked_at, closedAt: r.closed_at, closedWhy: r.closed_why,
  leadMin: groundedLead(r.lead_min), remindedAt: r.reminded_at ?? "",
});

export const OWNER_SET_LEAD = "（提前量他自己定的）";

export interface NewTodo {
  what: string;
  origin: TodoOrigin;
  discharge: TodoDischarge;
  dueAt?: string;
  originNote?: string;
  confidence?: number | null;
  leadMin?: number;
  leadBy?: "owner";
  ownWords?: string;
  syncUuid?: string;
}

export function addTodo(t: NewTodo): number {
  const db = memoryDb();
  if (!db) return 0;
  let what = t.what.trim();
  let dueAt = t.dueAt ?? "";
  let discharge = t.discharge;
  let originNote = t.originNote ?? "";
  if (t.origin !== "residue") {
    try {
      const nowMs = Date.now();
      const matterHit = !originNote.includes("事项档案命中")
        ? resolveMatterLive({ what, quote: originNote, atMs: nowMs, now: nowMs })
        : null;
      if (matterHit) {
        what = matterHit.suggestedTitle.slice(0, 60);
        if (matterHit.dueAt && (!dueAt || !hasExplicitClockTime(`${what} ${originNote}`))) {
          dueAt = matterHit.dueAt;
          discharge = "at_time";
        }
        if (!originNote.includes("事项档案命中")) {
          originNote = originNote ? `${originNote}\n事项档案：${matterHit.reason}` : `事项档案：${matterHit.reason}`;
        }
      } else if (!dueAt || !hasExplicitClockTime(`${what} ${originNote}`)) {
        const anchor = resolveScheduleAnchorLive(what, originNote, nowMs, nowMs);
        if (anchor) {
          if (anchor.enrichedWhat) what = anchor.enrichedWhat.slice(0, 60);
          dueAt = anchor.dueAt;
          discharge = "at_time";
          if (!originNote.includes("日程联动：") && !originNote.includes("课表联动：")) {
            originNote = originNote ? `${originNote}\n日程联动：${anchor.reason}` : `日程联动：${anchor.reason}`;
          }
        }
      }
    } catch {  }
  }
  const gate = canCreate({ what, discharge, dueAt });
  if (!gate.ok) {
    console.log(`[待办] 不收「${what.slice(0, 24)}」：${gate.why}`);
    return 0;
  }
  const { lead, from } = chooseLead({ what, note: t.ownWords ?? (t.origin === "told" ? originNote : ""), given: t.leadMin, byOwner: t.leadBy === "owner" });
  if (from === "他说的") noteLeadHabit(what, lead);
  if (dueAt && from !== "模型") console.log(`[待办] 提前量 ${lead} 分钟（按${from}）`);
  try {
    const syncUuid = (t.syncUuid ?? "").trim() || crypto.randomUUID();
    const r = db.prepare(
      `insert into todos (what, due_at, created_at, origin, origin_note, confidence, discharge, lead_min, sync_uuid)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(what, dueAt, nowIso(), t.origin, from === "他说的" ? `${originNote}${OWNER_SET_LEAD}` : originNote, t.confidence ?? null, discharge, lead, syncUuid);
    const id = Number(r.lastInsertRowid);
    console.log(`[待办] 记下 #${id}「${what.slice(0, 30)}」`
      + `｜出身 ${t.origin}｜怎么算完 ${discharge}`
      + `｜把握 ${t.confidence === null || t.confidence === undefined ? "不知道" : t.confidence.toFixed(2)}`
      + (dueAt ? `｜到点 ${dueAt}｜提前 ${lead} 分钟说` : ""));
    if (t.origin !== "residue") for (const fn of addedListeners) { try { fn({ id, what }); } catch {  } }
    return id;
  } catch (e) { console.error("[待办] 记录失败：", e); return 0; }
}

const scheduleListeners = new Set<() => void>();
export function onScheduleChange(fn: () => void) { scheduleListeners.add(fn); }
function notifyScheduleChange() {
  for (const fn of scheduleListeners) { try { fn(); } catch {  } }
}

const addedListeners: ((t: { id: number; what: string }) => void)[] = [];
export function onTodoAdded(fn: (t: { id: number; what: string }) => void): void { addedListeners.push(fn); }

export function todoById(id: number): TodoRow | null {
  const row = memoryDb()?.prepare("SELECT * FROM todos WHERE id=?").get(id);
  return row ? toRow(row) : null;
}

export function todoBySyncUuid(syncUuid: string): TodoRow | null {
  const u = (syncUuid || "").trim();
  if (!u) return null;
  const row = memoryDb()?.prepare("SELECT * FROM todos WHERE sync_uuid=? LIMIT 1").get(u);
  return row ? toRow(row) : null;
}
export function sortTodosByDueAt(rows: readonly TodoRow[]): TodoRow[] {
  const dueTs = (iso: string): number => {
    if (!iso) return Number.POSITIVE_INFINITY;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
  };
  const closedTs = (iso: string): number => {
    if (!iso) return Number.NEGATIVE_INFINITY;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
  };
  return [...rows].sort((a, b) => {
    const aOpen = a.state === "open" ? 0 : 1;
    const bOpen = b.state === "open" ? 0 : 1;
    if (aOpen !== bOpen) return aOpen - bOpen;
    if (aOpen === 0) {
      const da = dueTs(a.dueAt);
      const db = dueTs(b.dueAt);
      if (da !== db) return da - db;
    } else {
      const ca = closedTs(a.closedAt);
      const cb = closedTs(b.closedAt);
      if (ca !== cb) return cb - ca;
    }
    return b.id - a.id;
  });
}

export function openTodos(limit = 50): TodoRow[] {
  const db = memoryDb();
  if (!db) return [];
  try {
    const rows = db.prepare("select * from todos where state='open' order by due_at='' , due_at asc, id desc limit ?")
      .all(limit).map(toRow);
    return sortTodosByDueAt(rows);
  } catch (e) { console.error("[待办] 读取失败：", e); return []; }
}

export function markAsked(id: number): void {
  const db = memoryDb();
  if (!db) return;
  try { db.prepare("update todos set asked_at=? where id=?").run(nowIso(), id); }
  catch (e) { console.error("[待办] 标记失败：", e); }
}

export function markReminded(id: number): void {
  const db = memoryDb();
  if (!db) return;
  try { db.prepare("update todos set reminded_at=? where id=?").run(nowIso(), id); }
  catch (e) { console.error("[待办] 标记提醒失败：", e); }
}

export function closeTodo(id: number, state: Exclude<TodoState, "open">, why: string): void {
  const db = memoryDb();
  if (!db) return;
  try {
    const was = (db.prepare("select state from todos where id=?").get(id) as { state?: string } | undefined)?.state;
    db.prepare("update todos set state=?, closed_at=?, closed_why=? where id=?")
      .run(state, nowIso(), why, id);
    console.log(`[待办] #${id} → ${state}：${why}`);
    if (was === "open") for (const fn of closedListeners) { try { fn({ id, state }); } catch {  } }
  } catch (e) { console.error("[待办] 销账失败：", e); }
}

export const REOPEN_WINDOW_MS = 24 * 3_600_000;
const reopened = new Set<number>();
const reopenedAtMap = new Map<number, number>();
export function reopenedByOwner(id: number): boolean { return reopened.has(id); }

export function reopenedSuppressesEvidence(
  todo: Pick<TodoRow, "id" | "dueAt" | "closedWhy">,
  evidenceAt?: number,
): boolean {
  if (!reopenedByOwner(todo.id) && !todo.closedWhy.startsWith("主人恢复了")) return false;
  const dueMs = todo.dueAt ? Date.parse(todo.dueAt) : Number.NaN;
  if (
    todo.closedWhy.includes("原来：dropped·跨设备同步")
    && Number.isFinite(dueMs)
    && evidenceAt !== undefined
    && evidenceAt >= dueMs
  ) {
    return false;
  }
  const reAt = reopenedAtMap.get(todo.id);
  if (
    reAt !== undefined
    && Number.isFinite(dueMs)
    && reAt < dueMs - 6 * 3_600_000
    && evidenceAt !== undefined
    && evidenceAt >= dueMs
  ) {
    return false;
  }
  return true;
}

export function reopenTodo(id: number, now = Date.now()): boolean {
  const db = memoryDb();
  if (!db) return false;
  try {
    const r = db.prepare("select state, closed_at, closed_why from todos where id=?").get(id) as { state?: string; closed_at?: string; closed_why?: string } | undefined;
    const closedAt = Date.parse(r?.closed_at ?? "");
    if (!r || r.state === "open" || !Number.isFinite(closedAt) || now - closedAt > REOPEN_WINDOW_MS) return false;
    db.prepare("update todos set state='open', closed_at='', closed_why=? where id=?").run(`主人恢复了（原来：${r.state}·${(r.closed_why ?? "").slice(0, 80)}）`, id);
    reopened.add(id);
    reopenedAtMap.set(id, now);
    console.log(`[待办] #${id} 恢复（原来 ${r.state}：${r.closed_why ?? ""}）`);
    for (const fn of reopenedListeners) { try { fn({ id, prevClosedAt: closedAt, at: now }); } catch {  } }
    return true;
  } catch (e) { console.error("[待办] 恢复失败：", e); return false; }
}

const closedListeners: ((t: { id: number; state: Exclude<TodoState, "open"> }) => void)[] = [];
export function onTodoClosed(fn: (t: { id: number; state: Exclude<TodoState, "open"> }) => void): void { closedListeners.push(fn); }

const reopenedListeners: ((t: { id: number; prevClosedAt: number; at: number }) => void)[] = [];
export function onTodoReopened(fn: (t: { id: number; prevClosedAt: number; at: number }) => void): void { reopenedListeners.push(fn); }

export function editTodo(id: number, patch: { what?: string; dueAt?: string; leadMin?: number }, by = "主人改了"): boolean {
  const db = memoryDb();
  if (!db) return false;
  const cur = listTodos(9999).find((t) => t.id === id);
  if (!cur) return false;
  const dueAt = patch.dueAt === undefined ? cur.dueAt : patch.dueAt;
  const what = patch.what === undefined
    ? (dueAt !== cur.dueAt && cur.dueAt ? syncTitleTimeForReschedule(cur.what, cur.dueAt, dueAt) : cur.what)
    : patch.what.trim();
  const lead = patch.leadMin === undefined ? cur.leadMin : groundedLead(patch.leadMin);
  if (by === "主人改了" && patch.leadMin !== undefined && lead !== cur.leadMin) noteLeadHabit(what, lead);
  const dueChanged = dueAt !== cur.dueAt;
  const whatChanged = patch.what !== undefined && what !== cur.what;
  const discharge = dischargeAfterDueEdit(cur.discharge, cur.dueAt, dueAt);
  const gate = canCreate({ what, discharge, dueAt });
  if (!gate.ok) { console.log(`[待办] #${id} 不接受这次修改：${gate.why}`); return false; }
  const manualOrigin = by === "主人改了" && (whatChanged || dueChanged)
    ? clipNote(cur.originNote ? `${cur.originNote}\n[手动改定|${Date.now()}]` : `[手动改定|${Date.now()}]`)
    : null;
  try {
    if (dueChanged && manualOrigin !== null) db.prepare("update todos set what=?, due_at=?, lead_min=?, discharge=?, reminded_at='', asked_at='', origin_note=? where id=?").run(what, dueAt, lead, discharge, manualOrigin, id);
    else if (dueChanged) db.prepare("update todos set what=?, due_at=?, lead_min=?, discharge=?, reminded_at='', asked_at='' where id=?").run(what, dueAt, lead, discharge, id);
    else if (manualOrigin !== null) db.prepare("update todos set what=?, due_at=?, lead_min=?, origin_note=? where id=?").run(what, dueAt, lead, manualOrigin, id);
    else db.prepare("update todos set what=?, due_at=?, lead_min=? where id=?").run(what, dueAt, lead, id);
    if (dueChanged || whatChanged || lead !== cur.leadMin) notifyScheduleChange();
    console.log(`[待办] #${id} ${by}：「${what.slice(0, 30)}」｜到点 ${dueAt || "（无）"}｜提前 ${lead} 分钟`);
    return true;
  } catch (e) { console.error("[待办] 修改失败：", e); return false; }
}

const NOTE_MAX = 1600;
const clipNote = (s: string): string => (s.length > NOTE_MAX ? `${s.slice(0, NOTE_MAX / 2)}\n…\n${s.slice(-NOTE_MAX / 2)}` : s);

export interface TodoRefinementInfo {
  prevWhat: string;
  at: number;
  summary: string;
}

export function parseTodoRefinement(originNote: string): TodoRefinementInfo | null {
  if (!originNote) return null;
  const refMatches = [...originNote.matchAll(/^\[事件综合更新\|(\d+)\|旧:([^\]]+)\]\s*(.*)$/gm)];
  if (!refMatches.length) return null;
  const last = refMatches[refMatches.length - 1];
  const at = Number(last[1]);
  const prevWhat = (last[2] ?? "").trim();
  const summary = (last[3] ?? "").trim();
  if (!Number.isFinite(at) || !prevWhat) return null;
  if (lastManualDecisionAt(originNote) >= at) return null;
  return { prevWhat, at, summary };
}

export function lastManualDecisionAt(originNote: string): number {
  if (!originNote) return 0;
  let max = 0;
  for (const m of originNote.matchAll(/^\[(?:手动改定|已还原旧文案)\|(\d+)\]/gm)) {
    const ts = Number(m[1]);
    if (Number.isFinite(ts) && ts > max) max = ts;
  }
  return max;
}

export function lastTaskChangeAt(originNote: string): number {
  let at = lastManualDecisionAt(originNote);
  for (const m of (originNote ?? "").matchAll(/^改期消息\[(\d+)\]/gm)) at = Math.max(at, Number(m[1]));
  return at;
}

export function lastDueEvidenceAt(originNote: string): number {
  let at = lastTaskChangeAt(originNote);
  for (const m of (originNote ?? "").matchAll(/\[(?:时间来源|事件综合更新)\|(\d+)/g)) {
    const ts = Number(m[1]);
    if (Number.isFinite(ts) && ts > at) at = ts;
  }
  return at;
}

export function refineTodoFromCard(
  id: number,
  patch: { what: string; dueAt?: string; cardTitle: string; summary: string; quote: string; now?: number },
): boolean {
  const db = memoryDb();
  if (!db) return false;
  const cur = listTodos(9999).find((t) => t.id === id);
  if (!cur || cur.state !== "open") return false;
  const what = patch.what.trim();
  if (!what) return false;
  const dueAt = patch.dueAt !== undefined ? patch.dueAt : cur.dueAt;
  const dueChanged = dueAt !== cur.dueAt;
  if (what === cur.what && !dueChanged) return false;
  const discharge = dischargeAfterDueEdit(cur.discharge, cur.dueAt, dueAt);
  const gate = canCreate({ what, discharge, dueAt });
  if (!gate.ok) { console.log(`[待办] #${id} 事件精炼未通过门禁：${gate.why}`); return false; }
  const now = patch.now ?? Date.now();
  const safePrev = cur.what.replace(/[\r\n\]|]+/g, " ").trim();
  const safeCard = patch.cardTitle.replace(/[\r\n]+/g, " ").trim().slice(0, 30);
  const safeSummary = patch.summary.replace(/[\r\n]+/g, " ").trim().slice(0, 80);
  const safeQuote = patch.quote.replace(/[\r\n]+/g, " ").trim().slice(0, 60);
  const line = `[事件综合更新|${now}|旧:${safePrev}] 结合「${safeCard}」更新：${safeSummary}${safeQuote ? `（依据：${safeQuote}）` : ""}`;
  const origin = clipNote(cur.originNote ? `${cur.originNote}\n${line}` : line);
  try {
    if (dueChanged) {
      db.prepare("update todos set what=?, due_at=?, discharge=?, reminded_at='', asked_at='', origin_note=? where id=?")
        .run(what, dueAt, discharge, origin, id);
    } else {
      db.prepare("update todos set what=?, origin_note=? where id=?").run(what, origin, id);
    }
    recheckDelivery(id, what);
    console.log(`[待办] #${id} ✨ 结合事件「${safeCard}」精炼：「${cur.what.slice(0, 24)}」→「${what.slice(0, 30)}」${dueChanged ? `｜时间 ${dueAt || "（无）"}` : ""}`);
    return true;
  } catch (e) { console.error("[待办] 事件精炼写入失败：", e); return false; }
}

export function revertTodoRefinement(id: number, now = Date.now()): boolean {
  const db = memoryDb();
  if (!db) return false;
  const cur = listTodos(9999).find((t) => t.id === id);
  if (!cur || cur.state !== "open") return false;
  const ref = parseTodoRefinement(cur.originNote);
  if (!ref) return false;
  const gate = canCreate({ what: ref.prevWhat, discharge: cur.discharge, dueAt: cur.dueAt });
  if (!gate.ok) return false;
  const origin = clipNote(`${cur.originNote}\n[已还原旧文案|${now}] 恢复原描述：「${ref.prevWhat}」`);
  try {
    db.prepare("update todos set what=?, origin_note=? where id=?").run(ref.prevWhat, origin, id);
    console.log(`[待办] #${id} ↩ 还原旧文案：「${cur.what.slice(0, 24)}」→「${ref.prevWhat.slice(0, 30)}」`);
    return true;
  } catch (e) { console.error("[待办] 还原旧文案失败：", e); return false; }
}

export function setTodoTimeFromCard(id: number, dueAt: string, note: string, expectedDue?: string, evidenceAt?: number): boolean {
  const db = memoryDb();
  if (!db) return false;
  const cur = listTodos(9999).find((t) => t.id === id);
  if (!cur || cur.state !== "open" || !dueAt || (expectedDue !== undefined && cur.dueAt !== expectedDue)) return false;
  const discharge = cur.discharge === "on_resume" ? cur.discharge : "at_time";
  if (evidenceAt !== undefined) {
    const stamps = [...cur.originNote.matchAll(/^改期消息\[(\d+)\]/gm)];
    if (lastManualDecisionAt(cur.originNote) >= evidenceAt || stamps.some(hit => Number(hit[1]) >= evidenceAt)) return false;
    note = `改期消息[${evidenceAt}] ${note}`;
  }
  const origin = clipNote(cur.originNote ? `${cur.originNote}\n${note}` : note);
  const nextWhat = cur.dueAt ? syncTitleTimeForReschedule(cur.what, cur.dueAt, dueAt) : cur.what;
  try {
    db.prepare("update todos set what=?, due_at=?, discharge=?, reminded_at='', asked_at='', origin_note=? where id=?").run(nextWhat, dueAt, discharge, origin, id);
    notifyScheduleChange();
    return true;
  } catch (e) { console.error("[待办] 借卡上的时间失败：", e); return false; }
}

export function mergeIntoTodo(id: number, more: { note: string; dueAt?: string; dayOnly?: boolean; guessed?: boolean; clock?: string; quote?: string; upgradeWhat?: string; evidenceAt?: number }, why: string): boolean {
  const db = memoryDb();
  if (!db) return false;
  const cur = listTodos(9999).find((t) => t.id === id);
  if (!cur || cur.state !== "open") return false;
  const add = `又提到：${more.note.trim()}`;
  let note = cur.originNote ? `${cur.originNote}\n${add}` : add;
  if (note.length > NOTE_MAX) note = `${note.slice(0, NOTE_MAX / 2)}\n…\n${note.slice(-NOTE_MAX / 2)}`;
  let candidate = more.dueAt;
  if (cur.dueAt && more.clock) candidate = clockOnTodoDay(cur.dueAt, more.clock, Date.now());
  else if (cur.dueAt && more.guessed) candidate = "";
  if (more.clock && candidate && more.quote && keepsAttendanceTime(cur.what, more.quote, cur.dueAt, candidate)) candidate = "";
  const prevEvidenceAt = lastDueEvidenceAt(cur.originNote);
  if (cur.dueAt && candidate && more.evidenceAt !== undefined && Number.isFinite(more.evidenceAt) && prevEvidenceAt > 0 && more.evidenceAt < prevEvidenceAt) {
    candidate = "";
  }
  const newDue = candidate && candidate !== cur.dueAt && !keepsOldDue(cur.dueAt, candidate, !!more.dayOnly, appDayKey) ? candidate : "";
  if (newDue && more.evidenceAt !== undefined && Number.isFinite(more.evidenceAt)) {
    note = clipNote(`${note}\n[时间来源|${more.evidenceAt}]`);
  }
  try {
    const cleanUpgrade = String(more.upgradeWhat ?? "").trim().slice(0, 60);
    const isMiniPlaceholder = isLightweightMiniProgramTodo(cur.what, cur.originNote) && !isLightweightMiniProgramTodo(cleanUpgrade);
    const isDivisionPlaceholder = isUnclaimedDivisionPlaceholderTodo(cur.what) && !isUnclaimedDivisionPlaceholderTodo(cleanUpgrade);
    const DUTY_UPGRADE_RE = /(?:巡考|监考|值班|考试)/;
    const isGenericPreScheduleDuty = Boolean(
      DUTY_UPGRADE_RE.test(cur.what)
      && !/\b[A-Za-z]\d{3,4}\b/.test(cur.what)
      && !/\d{1,2}[:：]\d{2}/.test(cur.what)
      && DUTY_UPGRADE_RE.test(cleanUpgrade)
      && /\b[A-Za-z]\d{3,4}\b/.test(cleanUpgrade)
      && /\d{1,2}[:：]\d{2}/.test(cleanUpgrade),
    );
    const shouldUpgradePlaceholder = Boolean(
      cleanUpgrade
      && cleanUpgrade !== cur.what
      && (isMiniPlaceholder || isDivisionPlaceholder || isGenericPreScheduleDuty),
    );
    let nextWhat = shouldUpgradePlaceholder ? cleanUpgrade : cur.what;
    if (newDue && cur.dueAt && !isGenericPreScheduleDuty) nextWhat = syncTitleTimeForReschedule(nextWhat, cur.dueAt, newDue);
    if (newDue) {
      db.prepare("update todos set what=?, origin_note=?, due_at=?, discharge=?, reminded_at='', asked_at='' where id=?").run(nextWhat, note, newDue, dischargeAfterDueEdit(cur.discharge, cur.dueAt, newDue), id);
      notifyScheduleChange();
    } else if (nextWhat !== cur.what) {
      db.prepare("update todos set what=?, origin_note=? where id=?").run(nextWhat, note, id);
      notifyScheduleChange();
    } else {
      db.prepare("update todos set origin_note=? where id=?").run(note, id);
    }
    recheckDelivery(id, nextWhat);
    const upgradeLabel = isDivisionPlaceholder ? "（已把待认领分工占位升级为具体任务）" : "（已把小程序占位待办升级为具体任务）";
    console.log(`[待办] #${id}「${nextWhat.slice(0, 24)}」${why} → 并进这条，不另记${shouldUpgradePlaceholder ? upgradeLabel : ""}${newDue ? `｜时间改成 ${newDue}（原来 ${cur.dueAt || "没有"}）` : ""}`);
    return true;
  } catch (e) { console.error("[待办] 合并失败：", e); return false; }
}

export function listTodos(limit = 100): TodoRow[] {
  const db = memoryDb();
  if (!db) return [];
  try { return db.prepare("select * from todos order by id desc limit ?").all(limit).map(toRow); }
  catch { return []; }
}

export function listTodosForView(openLimit = 200, closedLimit = 200): TodoRow[] {
  const db = memoryDb();
  if (!db) return [];
  try {
    const open = db.prepare("select * from todos where state='open' order by id desc limit ?").all(openLimit).map(toRow);
    const closed = db.prepare("select * from todos where state!='open' order by closed_at desc, id desc limit ?").all(closedLimit).map(toRow);
    return sortTodosByDueAt([...open, ...closed]);
  } catch {
    return sortTodosByDueAt(listTodos(openLimit));
  }
}

export function recentlyClosedTodos(withinMs = REOPEN_WINDOW_MS, limit = 8, now = Date.now()): TodoRow[] {
  const db = memoryDb();
  if (!db) return [];
  try {
    const fetchLimit = Math.max(limit * 4, 24);
    const rows = db
      .prepare("select * from todos where state != 'open' and closed_at != '' order by closed_at desc, id desc limit ?")
      .all(fetchLimit)
      .map(toRow);
    return rows
      .filter((r) => {
        const closedMs = Date.parse(r.closedAt);
        return Number.isFinite(closedMs) && closedMs <= now + 60_000 && now - closedMs <= withinMs;
      })
      .slice(0, limit);
  } catch {
    return [];
  }
}

function recheckDelivery(id: number, what: string) {
  if (!/[，,；;。]/.test(what)) return;
  void import("./goals/chatFollowup").then(m => m.reconcileDelivery(id))
    .catch(() => console.warn("[待办] 交付记录复查失败，保留原待办"));
}
