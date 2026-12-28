import type { JudgeChat } from "../judge/JudgeChat";
import { localJudgeConfig, makeLocalJudge } from "../judge/LocalJudge";
import { arrivalCloudOn, routinesCloudOn } from "../cloudChoices";
import { apiKey, makeSlotJudge } from "../llm";
import { privacyOn } from "../privacy";
import { listFacts } from "../memory";
import { observedDb } from "../observed/store";
import { habitLead } from "../todoLead";
import { editTodo, listTodos, onTodoAdded, openTodos, OWNER_SET_LEAD } from "../todos";
import { placeTick } from "../wherePlace";
import { pcFixForWeather } from "../whereNow";
import { trailSince } from "../whereTrail";
import { refreshHolidays } from "./cnHolidays";
import { addPrepared } from "./prepared";
import { remoteTask } from "./taskConditions";
import { destinationOf, routeTick, type RouteItem } from "./routeLead";
import { planWindow, umbrellaTick, type UmbrellaPlan } from "./umbrella";
import { pushPhoneNotice } from "../phone/notice";
import { prepOfferOf, todoIdOfOffer, todoTaskOf } from "../appTasks/todoTasks";
import { addEventOffer, openEventOffers, retireEventOffer } from "./eventOffers";
import { noteRoutineRoute, noteRoutineSpotCheck, routinePlans, routineRouteItems, routinesTick, routineSpotChecks, type RoutineLine } from "./routines";
import { appDayKey } from "../timezone";
import { arrivalTick, type IntentLine } from "./arrival";
import { heardLinesIn } from "../phone/mic";
import { livePhoneSessions } from "../phone/session";
import { currentMotion, phoneStepsView } from "../phone/steps";
import { lastPhoneContact } from "../whereTrail";
import { sceneNow } from "../state/attentionNow";

const TICK_MS = 60_000;
const MAX_ROWS = 20_000;
let local: JudgeChat | null = null;

const routinesCloudJudge = makeSlotJudge("extract", "routines", "background_low");
const arrivalCloudJudge = makeSlotJudge("extract", "arrival", "background_core");

function judge(): JudgeChat {
  if (routinesCloudOn() && apiKey && !privacyOn()) return routinesCloudJudge;
  local ??= makeLocalJudge({ ...localJudgeConfig(), timeoutMs: 60_000 });
  return local;
}

function arrivalJudge(): JudgeChat {
  if (arrivalCloudOn() && apiKey && !privacyOn()) return arrivalCloudJudge;
  local ??= makeLocalJudge({ ...localJudgeConfig(), timeoutMs: 60_000 });
  return local;
}

export function chatLinesFromObserved(since: number): RoutineLine[] {
  const db = observedDb();
  if (!db) return [];
  const rows = db.prepare(`select content, captured_at, context_json from evidence where captured_at > ?
    and context_json like '%"channel":"chat"%'
    and (case when json_valid(context_json) then coalesce(json_extract(context_json, '$.localOnly'), 0) else 0 end) = 0
    order by captured_at desc limit ?`)
    .all(since, MAX_ROWS) as { content: string; captured_at: number; context_json: string | null }[];
  return rows.reverse().map((r) => {
    let source = "聊天";
    try { source = (JSON.parse(r.context_json ?? "{}") as { sourceLabel?: string }).sourceLabel || source; } catch {  }
    return { at: r.captured_at, text: r.content, source, own: /^我（主人自己）/.test(r.content) };
  });
}

function arrivalLines(fromMs: number, toMs: number): IntentLine[] {
  const chat = chatLinesFromObserved(fromMs).filter((l) => l.at <= toMs).map((l) => ({ at: l.at, text: l.text, source: l.source }));
  const heard = heardLinesIn(fromMs, toMs).map((x) => ({ at: x.atMs, text: `${x.self ? "我（主人自己）" : "身边的人"}：${x.text}`, source: "身边听到的" }));
  const todos = openTodos(50).flatMap((t) => {
    const due = t.dueAt ? Date.parse(t.dueAt) : Number.NaN;
    return !remoteTask(t) && Number.isFinite(due) && due >= fromMs && due <= toMs + 3 * 3_600_000 ? [{ at: Math.min(due, toMs), text: t.what, source: "待办" }] : [];
  });
  return [...chat, ...heard, ...todos].sort((a, b) => a.at - b.at);
}

function routeItems(now = Date.now()): RouteItem[] {
  const todos: RouteItem[] = openTodos(50).flatMap((t) => {
    const dueMs = t.dueAt ? Date.parse(t.dueAt) : Number.NaN;
    if (t.discharge !== "at_time" || t.remindedAt || !Number.isFinite(dueMs) || dueMs <= now) return [];
    const name = destinationOf(t.what, t.originNote);
    if (!name || t.originNote.includes(OWNER_SET_LEAD)) return [];
    return [{ key: `todo:${t.id}`, dueMs, name, lead: t.leadMin, text: t.what, apply: (lead: number) => { editTodo(t.id, { leadMin: Math.max(lead, habitLead(t.what) ?? 0) }, "路程算好了"); } }];
  });
  const routines: RouteItem[] = routineRouteItems(listFacts().map((f) => f.content), now).map((r) => ({
    key: `routine:${r.id}:${appDayKey(now)}`,
    dueMs: r.dueMs, lead: r.lead, text: r.text, ...(r.at ? { at: r.at } : {}), ...(r.name ? { name: r.name } : {}),
    apply: (lead: number, minutes: number) => noteRoutineRoute(r.id, lead, minutes, now),
  }));
  return [...todos, ...routines];
}

function umbrellaPlans(now: number): UmbrellaPlan[] {
  const todos = openTodos(50).flatMap((t) => {
    const dueMs = t.dueAt ? Date.parse(t.dueAt) : Number.NaN;
    if (t.discharge !== "at_time" || !Number.isFinite(dueMs) || now >= dueMs || now < dueMs - t.leadMin * 60_000 || !destinationOf(t.what, t.originNote)) return [];
    return [planWindow(t.what, dueMs)];
  });
  return [...todos, ...routinePlans(now).map((r) => planWindow(r.what, r.dueMs))];
}

export function syncTodoPrepOffers(now = Date.now(), onChange?: () => void): number {
  if (process.env.PARTITA_TODO_PREP === "0") return 0;
  let added = 0;
  try {
    let changed = false;
    const open = openTodos(100);
    for (const t of open) {
      const o = prepOfferOf(t, now, !!todoTaskOf(t.id));
      if (o && addEventOffer(o, now)) {
        console.log(`[待办·任务] 识别到桌宠可帮忙准备的待办，挂入帮办：#${t.id}「${t.what.slice(0, 24)}」`);
        added++;
        changed = true;
      }
    }
    for (const o of openEventOffers(now)) {
      const id = todoIdOfOffer(o.id);
      if (id !== null && !open.some((t) => t.id === id)) { retireEventOffer(o.id); changed = true; }
    }
    if (changed) onChange?.();
  } catch (e) { console.warn("[待办·任务] 这趟没看成：", e instanceof Error ? e.message : e); }
  return added;
}

let todoPrepWired = false;
export function wireTodoPrepOffers(onChange?: () => void): void {
  if (todoPrepWired || process.env.PARTITA_TODO_PREP === "0") return;
  todoPrepWired = true;
  onTodoAdded((added) => {
    setTimeout(() => {
      try {
        const fresh = listTodos(500).find((x) => x.id === added.id);
        if (!fresh || fresh.state !== "open") return;
        const o = prepOfferOf(fresh, Date.now(), !!todoTaskOf(fresh.id));
        if (o && addEventOffer(o)) {
          console.log(`[待办·任务] 新待办 #${fresh.id}「${fresh.what.slice(0, 24)}」可由桌宠先办，已挂入帮办`);
          onChange?.();
        }
      } catch (e) { console.warn("[待办·任务] 新待办帮办评估失败：", e instanceof Error ? e.message : e); }
    }, 10_000).unref?.();
  });
  setTimeout(() => { syncTodoPrepOffers(Date.now(), onChange); }, 15_000).unref?.();
}

function prepTick(now: number, onChange?: () => void): void {
  syncTodoPrepOffers(now, onChange);
}

export function startRoutines(p: { notify: (text: string) => boolean; bubble?: (text: string) => boolean; onChange?: () => void }): void {
  if (process.env.PARTITA_ROUTINES === "0") return;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      void refreshHolidays().catch(() => {  });
      void placeTick({ spotChecks: routineSpotChecks, noteCheck: noteRoutineSpotCheck }).catch(() => {  });
      void routeTick({ items: routeItems, facts: () => listFacts().map((f) => f.content) }).catch(() => {  });
      try {
        await routinesTick({
          judge: judge(),
          facts: () => listFacts().map((f) => f.content),
          lines: chatLinesFromObserved,
          stays: trailSince,
          todos: () => openTodos(50).map((t) => t.what),
          record: (r, text, now) => { addPrepared({ kind: "规律提醒", q: r.what, answer: text, from: r.source, at: now }); p.onChange?.(); },
          notify: p.notify,
        });
      } catch (e) { console.warn("[规律] 出错（下趟再来）：", e instanceof Error ? e.message : e); }
      await arrivalTick({
        judge: arrivalJudge(), stays: trailSince, lines: arrivalLines,
        contactAt: () => (livePhoneSessions().length ? Date.now() : Math.max(lastPhoneContact(), phoneStepsView().at)),
        motion: () => currentMotion(), scene: () => sceneNow()?.scene ?? null,
        notify: (text) => { const phone = pushPhoneNotice(text, "附近"); return (p.bubble ?? p.notify)(text) || phone; },
      }).catch((e) => console.warn("[附近] 出错（下趟再来）：", e instanceof Error ? e.message : e));
      const umbrellaNotify = (text: string): boolean => {
        const phone = pushPhoneNotice(text, "桌宠", undefined, {
          id: `umbrella:${appDayKey(Date.now())}`,
          kind: "inform",
        });
        return p.notify(text) || phone;
      };
      if (process.env.PARTITA_TODO_PREP !== "0") prepTick(Date.now(), p.onChange);
      await umbrellaTick({ plans: umbrellaPlans, notify: umbrellaNotify, pc: pcFixForWeather }).catch(() => {  });
    } finally {
      busy = false;
    }
  };
  setTimeout(() => { void tick(); setInterval(() => void tick(), TICK_MS).unref?.(); }, 120_000).unref?.();
}
