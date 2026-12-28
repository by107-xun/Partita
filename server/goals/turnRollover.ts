import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { timetable } from "../schedule/store";
import type { TimetableEntry } from "../schedule/logic";
import { editTodo, openTodos, todoById, type TodoRow } from "../todos";
import { logProof } from "../tickets/proofs";
import { appAtDayKey, appDayKey, appHm, appMdHm, appParts } from "../timezone";
import { holidayOf } from "./cnHolidays";
import { syncWatchWithTodo } from "./watch";

const DAY_MS = 86_400_000;
const MIN_MS = 60_000;
const POST_SESSION_GRACE_MS = 150 * MIN_MS;
const POST_SESSION_MAX_PAST_MS = 36 * 3600_000;

const TURN_OBLIGATION_RE = /汇报|答辩|展示|演讲|上台|宣讲|路演|试讲|说课|开题|评审|轮流/;
const TURN_SLOT_RE = /(?:第\s*)?([0-9]{1,3}|[一二两三四五六七八九十百]{1,4})\s*(组|号|位|批|轮)/g;
const REACHED_PROGRESS_RE = /(?:今天|今日|本节|这次|目前|现在|刚才|最后)?(?:只|仅|才)?(?:讲|汇报|答辩|展|展示|排|轮|进行)?到\s*(?:第\s*)?([0-9]{1,3}|[一二两三四五六七八九十百]{1,4})\s*(组|号|位|批)/;
const NEXT_START_RE = /(?:下周|下次|下节)(?:从|开始)?\s*(?:第\s*)?([0-9]{1,3}|[一二两三四五六七八九十百]{1,4})\s*(组|号|位|批)/;
const EXPLICIT_DEFER_RE = /(?:这周|本周|今天|今日|本节|这次)(?:应该|可能|大概率)?(?:轮不到|没轮到|还没轮到|未轮到|排不到)|(?:下周|下次|下节)(?:再|继续)?(?:汇报|讲|答辩|展示)/;

export interface TurnSlot {
  slot: number;
  unit: string;
  label: string;
}

export interface TurnProgressCue {
  reached?: number;
  unit?: string;
  deferred: boolean;
  quote: string;
}

export interface RolloverRecord {
  todoId: number;
  what: string;
  prevDueAt: string;
  nextDueAt: string;
  via: string;
  reason: string;
  at: number;
}

export interface TurnTrackedTodoView {
  todoId: number;
  what: string;
  dueAt: string;
  slot: TurnSlot | null;
  suggestedNextDueAt: string;
  suggestedVia: string;
  rolloverCount: number;
  lastReason?: string;
  lastRolloverAt?: number;
}

interface RolloverStoreFile {
  records: RolloverRecord[];
  lastRolledDue: Record<string, string>;
}

let dirOverride: string | null = null;
let storeCache: RolloverStoreFile | null = null;

export function _setTurnRolloverDir(dir: string | null): void {
  dirOverride = dir;
  storeCache = null;
}

function storePath(): string {
  return dirOverride ? path.join(dirOverride, "turn-rollovers.json") : dataPath("turn-rollovers.json");
}

function loadStore(): RolloverStoreFile {
  if (storeCache) return storeCache;
  try {
    const j = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<RolloverStoreFile>;
    storeCache = {
      records: Array.isArray(j.records) ? j.records.slice(-80) : [],
      lastRolledDue: j.lastRolledDue && typeof j.lastRolledDue === "object" ? { ...j.lastRolledDue } : {},
    };
  } catch {
    storeCache = { records: [], lastRolledDue: {} };
  }
  return storeCache;
}

function saveStore(): void {
  if (!storeCache) return;
  try {
    const p = storePath();
    fs.writeFileSync(`${p}.tmp`, JSON.stringify(storeCache, null, 2), "utf8");
    fs.renameSync(`${p}.tmp`, p);
  } catch (e) {
    console.warn("[轮转顺延] 状态未存成：", e instanceof Error ? e.message : e);
  }
}

const ZH_DIGIT: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

export function parseZhOrNum(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{1,3}$/.test(s)) {
    const n = Number(s);
    return n >= 1 && n <= 200 ? n : null;
  }
  if (/^[一二两三四五六七八九十百]+$/.test(s)) {
    let total = 0;
    let cur = 0;
    for (const ch of s) {
      if (ch === "百") {
        total += (cur || 1) * 100;
        cur = 0;
      } else if (ch === "十") {
        total += (cur || 1) * 10;
        cur = 0;
      } else {
        const d = ZH_DIGIT[ch];
        if (d === undefined) return null;
        cur = d;
      }
    }
    total += cur;
    return total >= 1 && total <= 200 ? total : null;
  }
  return null;
}

export function extractTurnSlot(what: string): TurnSlot | null {
  if (!TURN_OBLIGATION_RE.test(what)) return null;
  const cleaned = what
    .replace(/\d{1,2}\s*月\s*\d{1,2}\s*[日号]/g, " ")
    .replace(/\d{1,2}\.\d{1,2}/g, " ")
    .replace(/\d{1,2}\s*[:：]\s*\d{2}/g, " ")
    .replace(/[A-Za-z]\d{2,4}/g, " ");
  TURN_SLOT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TURN_SLOT_RE.exec(cleaned)) !== null) {
    const unit = m[2];
    if (unit === "轮") continue;
    const slot = parseZhOrNum(m[1]);
    if (slot === null) continue;
    const tail = cleaned.slice(m.index + m[0].length, m.index + m[0].length + 3);
    if (unit === "号" && /^(?:楼|厅|室|教室|座位|考场|门)/.test(tail)) continue;
    return { slot, unit, label: `第${slot}${unit}` };
  }
  return null;
}

export function extractTurnProgress(lines: readonly string[]): TurnProgressCue | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = lines[i].trim();
    if (!raw) continue;
    const body = raw.replace(/^[^：:\n]{1,20}[：:]\s*/, "").trim();
    const mReached = REACHED_PROGRESS_RE.exec(body);
    if (mReached) {
      const n = parseZhOrNum(mReached[1]);
      if (n !== null) return { reached: n, unit: mReached[2], deferred: true, quote: body.slice(0, 80) };
    }
    const mNext = NEXT_START_RE.exec(body);
    if (mNext) {
      const n = parseZhOrNum(mNext[1]);
      if (n !== null && n > 1) return { reached: n - 1, unit: mNext[2], deferred: true, quote: body.slice(0, 80) };
    }
    if (EXPLICIT_DEFER_RE.test(body)) {
      return { deferred: true, quote: body.slice(0, 80) };
    }
  }
  return null;
}

function normCourse(s: string): string {
  return s.replace(/[\s·・\-—_()（）【】\[\]「」"'，,。、:：]/g, "").toLowerCase();
}

function matchTimetableEntry(what: string, originNote: string, currentDueMs: number, entries: readonly TimetableEntry[]): TimetableEntry | null {
  if (!entries.length) return null;
  const hay = normCourse(`${what} ${originNote}`);
  let best: { e: TimetableEntry; score: number } | null = null;
  const curParts = Number.isFinite(currentDueMs) ? appParts(currentDueMs) : null;
  const curWeekday = curParts ? (curParts.weekday === 0 ? 7 : curParts.weekday) : 0;
  const curMin = curParts ? curParts.hour * 60 + curParts.minute : -1;

  for (const e of entries) {
    const cn = normCourse(e.course);
    if (cn.length < 2) continue;
    let score = 0;
    if (hay.includes(cn)) {
      score += 10 + cn.length;
    } else {
      let overlapChars = 0;
      for (let i = 0; i <= cn.length - 2; i++) {
        if (hay.includes(cn.slice(i, i + 2))) overlapChars++;
      }
      if (overlapChars >= 2) score += 4 + overlapChars;
    }
    if (curWeekday && e.weekday === curWeekday) score += 3;
    if (curMin >= 0 && e.start) {
      const [sh, sm] = e.start.split(":").map(Number);
      if (Number.isFinite(sh) && Number.isFinite(sm)) {
        const diff = Math.abs(sh * 60 + sm - curMin);
        if (diff <= 45) score += 3;
      }
    }
    if (score >= 7 && (!best || score > best.score)) best = { e, score };
  }
  return best?.e ?? null;
}

export function computeNextTurnDueAt(
  what: string,
  originNote: string,
  currentDueAt: string,
  entries: readonly TimetableEntry[],
  now: number,
  skipHolidays = true,
): { dueAt: string; via: string } {
  const curMs = Date.parse(currentDueAt);
  const anchorMs = Number.isFinite(curMs) ? curMs : now;
  const baseHm = Number.isFinite(curMs) ? appHm(curMs) : "09:00";
  const matched = matchTimetableEntry(what, originNote, anchorMs, entries);
  const targetWeekday = matched ? matched.weekday : ((appParts(anchorMs).weekday === 0 ? 7 : appParts(anchorMs).weekday));
  const targetHm = matched?.start || baseHm;
  const minAfter = Math.max(anchorMs, now) + 12 * 3600_000;

  for (let d = 1; d <= 35; d++) {
    const probeMs = Math.max(anchorMs, now) + d * DAY_MS;
    const parts = appParts(probeMs);
    const wd = parts.weekday === 0 ? 7 : parts.weekday;
    if (wd !== targetWeekday) continue;
    const dayKey = appDayKey(probeMs);
    if (skipHolidays && holidayOf(dayKey)?.kind === "休") continue;
    const candidateMs = appAtDayKey(dayKey, targetHm);
    if (candidateMs <= minAfter) continue;
    return {
      dueAt: new Date(candidateMs).toISOString(),
      via: matched ? `课表下节「${matched.course}」` : "下周同时段",
    };
  }
  const fallbackDay = appDayKey(Math.max(anchorMs, now) + 7 * DAY_MS);
  return {
    dueAt: new Date(appAtDayKey(fallbackDay, targetHm)).toISOString(),
    via: matched ? `课表下节「${matched.course}」` : "下周同时段",
  };
}

export interface TurnRolloverDecision {
  shouldRoll: boolean;
  reason: string;
  nextDueAt: string;
  via: string;
}

export function evaluateTurnRollover(
  todo: Pick<TodoRow, "id" | "what" | "dueAt" | "originNote" | "state">,
  ctxLines: readonly string[],
  entries: readonly TimetableEntry[],
  now: number,
  alreadyRolledDue?: string,
): TurnRolloverDecision | null {
  if (todo.state !== "open" || !todo.dueAt) return null;
  if (!TURN_OBLIGATION_RE.test(todo.what)) return null;
  const dueMs = Date.parse(todo.dueAt);
  if (!Number.isFinite(dueMs)) return null;
  if (alreadyRolledDue && alreadyRolledDue === todo.dueAt) return null;

  const slot = extractTurnSlot(todo.what);
  const progress = extractTurnProgress(ctxLines);

  if (progress) {
    if (progress.reached !== undefined && slot) {
      if (progress.reached < slot.slot && now >= dueMs - 30 * MIN_MS && now <= dueMs + POST_SESSION_MAX_PAST_MS) {
        const next = computeNextTurnDueAt(todo.what, todo.originNote ?? "", todo.dueAt, entries, now);
        return {
          shouldRoll: true,
          reason: `本轮进行到第${progress.reached}${progress.unit ?? slot.unit}，${slot.label}未轮到（「${progress.quote.slice(0, 32)}」）`,
          nextDueAt: next.dueAt,
          via: next.via,
        };
      }
      return null;
    }
    if (progress.deferred && now >= dueMs + 60 * MIN_MS && now <= dueMs + POST_SESSION_MAX_PAST_MS) {
      const next = computeNextTurnDueAt(todo.what, todo.originNote ?? "", todo.dueAt, entries, now);
      return {
        shouldRoll: true,
        reason: `本节未轮到，顺延下一轮（「${progress.quote.slice(0, 32)}」）`,
        nextDueAt: next.dueAt,
        via: next.via,
      };
    }
  }

  if (slot && now >= dueMs + POST_SESSION_GRACE_MS && now <= dueMs + POST_SESSION_MAX_PAST_MS) {
    const next = computeNextTurnDueAt(todo.what, todo.originNote ?? "", todo.dueAt, entries, now);
    return {
      shouldRoll: true,
      reason: `本节时段已过且${slot.label}尚未完成，自动顺延至${next.via}`,
      nextDueAt: next.dueAt,
      via: next.via,
    };
  }

  return null;
}

export function applyTurnRollover(
  todoId: number,
  nextDueAt: string,
  via: string,
  reason: string,
  now = Date.now(),
): RolloverRecord | null {
  const cur = todoById(todoId);
  if (!cur || cur.state !== "open") return null;
  const prevDueAt = cur.dueAt;
  if (!editTodo(todoId, { dueAt: nextDueAt }, `轮转顺延（${via}）`)) return null;
  const rec: RolloverRecord = {
    todoId,
    what: cur.what,
    prevDueAt,
    nextDueAt,
    via,
    reason,
    at: now,
  };
  const st = loadStore();
  st.records.push(rec);
  if (st.records.length > 80) st.records = st.records.slice(-80);
  if (prevDueAt) st.lastRolledDue[String(todoId)] = prevDueAt;
  saveStore();
  logProof(`todo:${todoId}`, {
    step: "改期",
    at: now,
    kind: "自动顺延",
    line: `顺延至 ${appMdHm(Date.parse(nextDueAt))}（${via}）：${reason}`,
    ref: "轮转顺延",
  });
  try { syncWatchWithTodo({ id: todoId, what: cur.what, dueAt: nextDueAt }); } catch {  }
  return rec;
}

export function runTurnRolloverSweep(
  now = Date.now(),
  extraLinesByTodo?: ReadonlyMap<number, readonly string[]>,
): RolloverRecord[] {
  if (privacyOn()) return [];
  const entries = timetable();
  const st = loadStore();
  const rolled: RolloverRecord[] = [];
  for (const t of openTodos(120)) {
    if (!t.dueAt) continue;
    const ctx = extraLinesByTodo?.get(t.id) ?? [];
    const decision = evaluateTurnRollover(t, ctx, entries, now, st.lastRolledDue[String(t.id)]);
    if (!decision?.shouldRoll) continue;
    const rec = applyTurnRollover(t.id, decision.nextDueAt, decision.via, decision.reason, now);
    if (rec) rolled.push(rec);
  }
  return rolled;
}

export function checkTurnRolloverFromChat(
  lines: readonly string[],
  now = Date.now(),
): RolloverRecord[] {
  if (privacyOn() || !lines.length) return [];
  if (!extractTurnProgress(lines)) return [];
  const entries = timetable();
  const st = loadStore();
  const rolled: RolloverRecord[] = [];
  for (const t of openTodos(120)) {
    if (!t.dueAt || !TURN_OBLIGATION_RE.test(t.what)) continue;
    const decision = evaluateTurnRollover(t, lines, entries, now, st.lastRolledDue[String(t.id)]);
    if (!decision?.shouldRoll) continue;
    const rec = applyTurnRollover(t.id, decision.nextDueAt, decision.via, decision.reason, now);
    if (rec) rolled.push(rec);
  }
  return rolled;
}

export function listTurnTrackedTodos(now = Date.now()): TurnTrackedTodoView[] {
  const entries = timetable();
  const st = loadStore();
  const out: TurnTrackedTodoView[] = [];
  for (const t of openTodos(120)) {
    const slot = extractTurnSlot(t.what);
    if (!slot && !/轮流|首次汇报|分组汇报/.test(t.what)) continue;
    const next = computeNextTurnDueAt(t.what, t.originNote ?? "", t.dueAt, entries, now);
    const hist = st.records.filter((r) => r.todoId === t.id);
    const last = hist[hist.length - 1];
    out.push({
      todoId: t.id,
      what: t.what,
      dueAt: t.dueAt,
      slot,
      suggestedNextDueAt: next.dueAt,
      suggestedVia: next.via,
      rolloverCount: hist.length,
      ...(last ? { lastReason: last.reason, lastRolloverAt: last.at } : {}),
    });
  }
  return out;
}

export function recentTurnRollovers(limit = 10): RolloverRecord[] {
  return loadStore().records.slice(-limit).reverse();
}
