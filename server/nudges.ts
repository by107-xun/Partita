import { dataPath } from "./paths";
import { migrateJsonFileToStateStore, setStateJson } from "./storage/stateStore";
import { appDayKey, appHm, appTimeAt } from "./timezone";

export interface NudgeState {
  activeSince: number | null;
  lastLongBreakAt: number;
  sent: Record<string, number>;
}
export interface NudgeTodo { id: number; what: string; dueAt: number }
export interface NudgeInput {
  now: number;
  idleSec: number | null;
  breakMin: number;
  todos: readonly NudgeTodo[];
  urgentOnly?: boolean;
}
export interface Nudge { key: string; text: string }

export const BREAK_RESET_SEC = 5 * 60;
export const MEAL_AWAY_SEC = 20 * 60;
export const PRESENT_SEC = 120;
export const NUDGE_GAP_MS = 10 * 60_000;
export const TODO_AHEAD_MS = 60 * 60_000;

export function emptyNudgeState(): NudgeState { return { activeSince: null, lastLongBreakAt: 0, sent: {} }; }

export function stepPresence(st: NudgeState, now: number, idleSec: number | null): void {
  if (idleSec === null) return;
  if (idleSec >= BREAK_RESET_SEC) {
    if (idleSec >= MEAL_AWAY_SEC) st.lastLongBreakAt = now;
    st.activeSince = null;
    return;
  }
  if (st.activeSince === null) st.activeSince = now - idleSec * 1000;
}

const hm = (ms: number) => appHm(ms);
const dayKey = (ms: number) => appDayKey(ms);
function at(now: number, h: number, m: number): number { return appTimeAt(now, h, m); }

const MEALS = [
  { name: "lunch", from: [11, 45], to: [13, 30], text: "到饭点了，记得吃午饭～" },
  { name: "dinner", from: [17, 45], to: [19, 30], text: "到晚饭点了，记得吃饭～" },
] as const;

export function pickNudge(st: NudgeState, inp: NudgeInput): Nudge | null {
  const { now, idleSec } = inp;
  if (idleSec === null || idleSec > PRESENT_SEC) return null;
  const lastAny = Math.max(0, ...Object.values(st.sent));
  if (now - lastAny < NUDGE_GAP_MS) return null;

  const soon = inp.todos.filter((t) => t.dueAt > now && t.dueAt - now <= TODO_AHEAD_MS && !st.sent[`todo:${t.id}`])
    .sort((a, b) => a.dueAt - b.dueAt)[0];
  if (soon) {
    const min = Math.max(1, Math.round((soon.dueAt - now) / 60_000));
    return { key: `todo:${soon.id}`, text: `⏰ ${hm(soon.dueAt)}「${soon.what.slice(0, 24)}」，还有 ${min} 分钟` };
  }
  if (inp.urgentOnly) return null;

  for (const m of MEALS) {
    const from = at(now, m.from[0], m.from[1]), to = at(now, m.to[0], m.to[1]);
    const key = `meal:${dayKey(now)}:${m.name}`;
    if (now >= from && now <= to && !st.sent[key] && st.lastLongBreakAt < from) return { key, text: `🍚 ${m.text}` };
  }

  const lateKey = `late:${dayKey(now)}`;
  if (now >= at(now, 0, 30) && now < at(now, 4, 0) && !st.sent[lateKey]) return { key: lateKey, text: `🌙 已经 ${hm(now)} 了，早点休息吧` };

  const breakMs = Math.max(15, inp.breakMin) * 60_000;
  if (st.activeSince !== null && now - st.activeSince >= breakMs && now - (st.sent.break ?? 0) >= breakMs) {
    const min = Math.round((now - st.activeSince) / 60_000);
    return { key: "break", text: `👀 连着在电脑前 ${min} 分钟了，看看远处、起来动一动吧` };
  }
  return null;
}

let state: NudgeState | null = null;
function file(): string { return dataPath("nudges-state.json"); }
export function nudgeState(): NudgeState {
  if (state) return state;
  state = emptyNudgeState();
  try {
    const { value: j } = migrateJsonFileToStateStore<Partial<NudgeState> & { lastSeenAt?: unknown }>(
      "nudges",
      "presence",
      file(),
      {},
    );
    if (j.sent && typeof j.sent === "object") state.sent = j.sent as Record<string, number>;
    if (typeof j.lastLongBreakAt === "number") state.lastLongBreakAt = j.lastLongBreakAt;
    state.activeSince = restoreActiveSince(j, Date.now());
  } catch {  }
  return state;
}
export function noteNudgeSent(key: string, now: number): void {
  const st = nudgeState();
  st.sent[key] = now;
  for (const [k, t] of Object.entries(st.sent)) if (now - t > 2 * 86_400_000) delete st.sent[k];
  saveNudgeState(now);
}

let lastSeenAt = 0;
export function saveNudgeState(now: number): void {
  const st = nudgeState();
  lastSeenAt = now;
  try {
    setStateJson("nudges", "presence", { sent: st.sent, lastLongBreakAt: st.lastLongBreakAt, activeSince: st.activeSince, lastSeenAt: now }, now);
  } catch {  }
}
export function restoreActiveSince(saved: { activeSince?: unknown; lastSeenAt?: unknown }, now: number): number | null {
  const since = typeof saved.activeSince === "number" ? saved.activeSince : null;
  const seen = typeof saved.lastSeenAt === "number" ? saved.lastSeenAt : 0;
  return since !== null && seen > 0 && now - seen < BREAK_RESET_SEC * 1000 ? since : null;
}
export function maybeSaveNudgeState(prevActiveSince: number | null, now: number): void {
  if (nudgeState().activeSince !== prevActiveSince || now - lastSeenAt >= 60_000) saveNudgeState(now);
}
export function _resetNudgeState(s: NudgeState | null): void { state = s; }
