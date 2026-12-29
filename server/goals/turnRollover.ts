import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { timetable } from "../schedule/store";
import type { TimetableEntry } from "../schedule/logic";
import { closeTodo, editTodo, openTodos, reopenedSuppressesEvidence, todoById, type TodoRow } from "../todos";
import { logProof } from "../tickets/proofs";
import { appAtDayKey, appDayKey, appHm, appMdHm, appParts } from "../timezone";
import { holidayOf } from "./cnHolidays";
import { syncWatchWithTodo } from "./watch";
import { listSegments } from "../observed/segments";
import {
  TURN_OBLIGATION_RE,
  detectLivePresentationCompletion,
  extractTurnProgress,
  extractTurnSlot,
  matchPresentationTimetable,
  parseZhOrNum,
  type TurnProgressCue,
  type TurnSlot,
} from "./presentationEvidence";
import { emitAutoClosedBubble, matchesEventCompletion } from "./chatFollowup";

export { extractTurnProgress, extractTurnSlot, parseZhOrNum, type TurnProgressCue, type TurnSlot };

const DAY_MS = 86_400_000;
const MIN_MS = 60_000;
const POST_SESSION_GRACE_MS = 150 * MIN_MS;
const POST_SESSION_MAX_PAST_MS = 36 * 3600_000;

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

const matchTimetableEntry = matchPresentationTimetable;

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

  if (ctxLines.some((ln) => matchesEventCompletion(ln, todo.what, todo.dueAt, now))) {
    return null;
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
    if (!t.dueAt || !TURN_OBLIGATION_RE.test(t.what)) continue;
    const dueMs = Date.parse(t.dueAt);
    if (!Number.isFinite(dueMs)) continue;
    let sessionSegs: ReturnType<typeof listSegments> = [];
    if (now >= dueMs + 25 * MIN_MS && now <= dueMs + POST_SESSION_MAX_PAST_MS) {
      try {
        sessionSegs = listSegments(dueMs - 48 * 3600_000, now);
      } catch {
        sessionSegs = [];
      }
      const liveProof = detectLivePresentationCompletion(t, sessionSegs, now, entries);
      if (liveProof) {
        if (!reopenedSuppressesEvidence(t, liveProof.lastAt)) {
          logProof(`todo:${t.id}`, {
            step: "结了",
            at: liveProof.lastAt,
            kind: "课表到场",
            line: liveProof.reason,
            ref: "随身听·现场汇报",
          });
          closeTodo(t.id, "done", liveProof.reason);
          emitAutoClosedBubble(t.what, liveProof.reason);
        }
        continue;
      }
    }
    const segCtx = sessionSegs
      .filter((s) => (s.channel === "recording" || s.id.startsWith("phone-mic:")) && s.at >= dueMs - 15 * MIN_MS && s.at <= now)
      .flatMap((s) => s.gist.split(/\s+\/\s+|\r?\n/).map((x) => x.trim()).filter(Boolean));
    const ctx = [...segCtx, ...(extraLinesByTodo?.get(t.id) ?? [])];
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
