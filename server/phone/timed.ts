import { seal } from "./envelope";
import { pairedPhones, phoneKey } from "./pairing";
import { relayIsCloudCore, relayPhoneOnline, relayState, sendRelayControl, setRelayTimedHooks } from "./relayLink";
import { setPhoneSinks } from "./inbox";
import { livePhoneSessions, type PhoneSession } from "./session";
import { privacyOn } from "../privacy";
import { groundedLead } from "../todoLogic";
import { appAtDayKey, appTimeAt, appWhenWord } from "../timezone";
import { holdDeparture } from "../goals/eventTracking";
import { listTodos, markReminded, onTodoAdded, onTodoClosed, openTodos, type TodoRow } from "../todos";
import { logProof } from "../tickets/proofs";
import { markDeliveryReceipt } from "../devices/outbox";
import { BRIEF_LATE_MS, type BriefSlot, _clearBriefDeskShownForTest, briefDeskShown, briefSent, briefSlots, briefTimes, composeBrief, markBriefDeskShown, markBriefSent } from "../tickets/brief";
import { markRevisionsBriefed, pendingRevisionBriefTitles } from "../tickets/longrun";
import { receivedFor } from "../tickets/received";
import { sentDoneFor } from "../goals/sentDone";
import { gmailBriefTitles, gmailProgressTitles } from "../google/inbox";
import { mailBriefTitles, mailProgressTitles } from "../mail/qqMail";
import { noteUmbrellaSaid, rainForBrief } from "../goals/umbrella";
import { formatPrepReminderSuffix } from "../goals/prepCards";
import { calendarEntries, calendarReminderId, calendarReminded, markCalendarReminded, type CalendarEntry } from "./calendarAgenda";

export const TIMED_AHEAD_MS = 7 * 86_400_000;
export const TIMED_MAX = 50;
export const TIMED_LATE_MS = 30 * 60_000;
export const PC_GRACE_MS = 3 * 60_000;
export const DESK_AWAY_SEC = 180;
const SYNC_EVERY_MS = 60_000;
const LAN_TICK_MS = 10_000;

export interface TimedPlan { id: string; todoId: number | null; fireAt: number; until: number; title: string; text: string; calendarPhoneId?: string }

export function calendarPlans(now: number, events: readonly CalendarEntry[] = calendarEntries(now)): TimedPlan[] {
  if (process.env.PARTITA_PHONE === "0") return [];
  return events.filter((e) => !e.allDay && e.start > now && !calendarReminded(calendarReminderId(e), now)).map((e) => ({
    id: calendarReminderId(e), todoId: null, calendarPhoneId: e.phoneId,
    fireAt: e.start - 15 * 60_000, until: e.start, title: "手机日历提醒",
    text: `${e.title.slice(0, 60)}（${whenWord(e.start, now)}，手机日历安排）`,
  }));
}

export function whenWord(due: number, now: number): string {
  return appWhenWord(due, now);
}

export function timedPlans<T extends Pick<TodoRow, "id" | "what" | "dueAt" | "state" | "discharge" | "leadMin" | "remindedAt">>(
  todos: readonly T[],
  now: number,
  prepEnrich?: (todo: T, now: number) => string,
): TimedPlan[] {
  const out: TimedPlan[] = [];
  for (const t of todos) {
    if (t.state !== "open" || t.discharge !== "at_time" || t.remindedAt || holdDeparture(t, now)) continue;
    const due = Date.parse(t.dueAt);
    if (!Number.isFinite(due)) continue;
    const lead = groundedLead(t.leadMin) * 60_000;
    const until = lead > 0 ? due : due + TIMED_LATE_MS;
    if (until <= now) continue;
    const fireAt = Math.max(now, due - lead);
    if (fireAt - now > TIMED_AHEAD_MS) continue;
    const baseText = `${t.what.slice(0, 60)}（${whenWord(due, fireAt)}）`;
    const prepHint = prepEnrich && due - now <= 24 * 3_600_000 ? prepEnrich(t, now) : "";
    out.push({ id: `todo:${t.id}:${due}`, todoId: t.id, fireAt, until, title: "待办提醒", text: prepHint ? `${baseText} · ${prepHint}` : baseText });
  }
  return out.sort((a, b) => a.fireAt - b.fireAt).slice(0, TIMED_MAX);
}

export function todoIdOfTimed(id: string): number | null {
  const m = /^todo:(\d+):\d+$/.exec(id);
  return m ? Number(m[1]) : null;
}

function briefTodos(): TodoRow[] { return listTodos(500).filter((t) => t.state === "open" || t.state === "done"); }
function waitingIds(todos: readonly TodoRow[]): Set<number> {
  return new Set(todos.filter((t) => t.state === "open" && (receivedFor(t.id) || sentDoneFor(t.id))).map((t) => t.id));
}
export function briefRainWindow(slot: Pick<BriefSlot, "kind" | "at">): [number, number] | null {
  if (slot.kind === "morning") return [slot.at, appTimeAt(slot.at, 22)];
  if (slot.kind === "evening") return [appTimeAt(slot.at, 30), appTimeAt(slot.at, 46)];
  return null;
}
function briefRain(slot: BriefSlot): string | null {
  const w = briefRainWindow(slot);
  return w ? rainForBrief(w[0], w[1], slot.at) : null;
}
function briefOf(slot: BriefSlot, todos: readonly TodoRow[]) {
  const mailBriefs = [...gmailBriefTitles(slot.at), ...mailBriefTitles(slot.at)];
  const mailProgressList = [...new Set([...gmailProgressTitles(slot.at), ...mailProgressTitles(slot.at)])];
  return composeBrief(slot.kind, slot.at, todos, waitingIds(todos), briefRain(slot), calendarEntries(slot.at), mailBriefs, mailProgressList, pendingRevisionBriefTitles(slot.at));
}
function briefDelivered(id: string, now: number): void {
  if (briefSent(id)) return;
  markBriefSent(id);
  markRevisionsBriefed(now);
  const m = /^brief:(\d{4})(\d{2})(\d{2}):morning$/.exec(id);
  if (m) {
    const [hour, minute] = briefTimes().morning;
    const at = appAtDayKey(`${m[1]}-${m[2]}-${m[3]}`, `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`);
    if (briefRain({ kind: "morning", at, id })) noteUmbrellaSaid(now);
  }
}
export function briefPlans(now: number, todos: readonly TodoRow[] = briefTodos()): TimedPlan[] {
  if (process.env.PARTITA_BRIEF === "0") return [];
  const out: TimedPlan[] = [];
  for (const slot of briefSlots(now)) {
    if (briefSent(slot.id)) continue;
    const b = briefOf(slot, todos);
    if (b) out.push({ id: slot.id, todoId: null, fireAt: slot.at, until: slot.at + BRIEF_LATE_MS, title: b.title, text: b.lines.join("\n") });
  }
  return out;
}
function allPlans(now: number): TimedPlan[] {
  return [
    ...timedPlans(openTodos(200), now, (t, at) => formatPrepReminderSuffix(t, { now: at })),
    ...briefPlans(now),
    ...calendarPlans(now),
  ];
}

const deskShownBriefs = new Set<string>();
const deskShownCalendars = new Set<string>();
const rememberDesk = (set: Set<string>, id: string) => {
  set.add(id);
  if (set.size > 60) { const first = set.values().next().value; if (first) set.delete(first); }
};
export function _resetDeskShownForTest(): void {
  deskShownBriefs.clear();
  deskShownCalendars.clear();
  _clearBriefDeskShownForTest();
}

function phoneWayReady(): boolean {
  const timedOn = process.env.PARTITA_PHONE_TIMED !== "0" && !privacyOn();
  return timedOn && pairedPhones().length > 0 && (relayState().state === "online" || livePhoneSessions().some((s) => s.via === "lan" && !s.closed));
}

export function calendarForDesk(now = Date.now(), idleSec: number | null = null, phoneWay = phoneWayReady()): string | null {
  if (privacyOn()) return null;
  if (phoneWay && idleSec !== null && idleSec >= DESK_AWAY_SEC) return null;
  const p = calendarPlans(now).find((e) => !deskShownCalendars.has(e.id) && (phoneWay ? e.fireAt + PC_GRACE_MS <= now : e.fireAt <= now));
  if (!p) return null;
  rememberDesk(deskShownCalendars, p.id);
  if (!phoneWay) markCalendarReminded(p.id, now);
  return `🗓 ${p.text}`;
}

export function briefForDesk(now = Date.now(), idleSec: number | null = null, phoneWay = phoneWayReady()): string | null {
  if (privacyOn() || process.env.PARTITA_BRIEF === "0") return null;
  const phones = pairedPhones();
  const relay = relayState().state;
  const timedOn = process.env.PARTITA_PHONE_TIMED !== "0" && !privacyOn();
  for (const slot of briefSlots(now)) {
    if (slot.at > now || briefSent(slot.id) || deskShownBriefs.has(slot.id) || briefDeskShown(slot.id)) continue;
    if (phoneWay) {
      if (now < slot.at + PC_GRACE_MS) continue;
      if (idleSec !== null && idleSec >= DESK_AWAY_SEC) continue;
    }
    const b = briefOf(slot, briefTodos());
    if (!b) continue;
    rememberDesk(deskShownBriefs, slot.id);
    markBriefDeskShown(slot.id);
    if (!phoneWay) briefDelivered(slot.id, now);
    const online = phones.filter((p) => relayPhoneOnline(p.id)).length;
    const reason = phoneWay ? "宽限内未收到转发回执，保留中转待手机重连" : "手机推送暂不可用";
    console.log(`[小结] ${slot.id} 桌面兜底（${reason}，定时=${timedOn ? "开" : "停"}，中转=${relay}，中转手机在线=${online}/${phones.length}）`);
    return `🗒 ${b.title}｜${b.lines.join("｜")}`;
  }
  return null;
}

const lastSig = new Map<string, string>();
const handed = new Map<number, { planId: string; fireAt: number; until: number; sent: boolean }>();
let timer: NodeJS.Timeout | null = null;

export function syncTimed(force = false, now = Date.now()): void {
  if (relayState().state !== "online") return;
  if (relayIsCloudCore()) return;
  const all = privacyOn() ? [] : allPlans(now);
  for (const p of pairedPhones()) {
    const plans = all.filter((x) => !x.calendarPhoneId || x.calendarPhoneId === p.id);
    const sig = JSON.stringify(plans.map((x) => [x.id, x.fireAt, x.until, x.title, x.text]));
    if (!force && lastSig.get(p.id) === sig) continue;
    const key = phoneKey(p);
    const items = plans.map((x) => ({
      id: x.id, delay_ms: Math.max(0, x.fireAt - now), ttl_ms: Math.max(x.until - now, x.fireAt - now + 1),
      blob: seal(key, p.id, "d", { type: "timed_notice", id: x.id, title: x.title, text: x.text }).toString("base64"),
    }));
    if (sendRelayControl({ t: "timed_set", phone: p.id, items })) {
      lastSig.set(p.id, sig);
      for (const x of plans) if (x.todoId !== null) {
        const previous = handed.get(x.todoId);
        handed.set(x.todoId, { planId: x.id, fireAt: x.fireAt, until: x.until, sent: previous?.planId === x.id && previous.sent });
      }
      const briefs = plans.filter((x) => x.id.startsWith("brief:")).map((x) => x.id);
      const calendar = plans.filter((x) => x.calendarPhoneId).length;
      console.log(`[手机·定时] 发给中转 ${items.length - briefs.length - calendar} 条待办提醒、${calendar} 条日程、${briefs.length} 条小结（${p.name}）${briefs.length ? `：${briefs.join("、")}` : ""}`);
    }
  }
  for (const [id, h] of handed) if (h.until <= now) handed.delete(id);
}

function markSent(todoId: number, planId: string, now: number): void {
  const h = handed.get(todoId);
  if (h?.planId === planId) h.sent = true;
  else handed.set(todoId, { planId, fireAt: now, until: now + TIMED_LATE_MS, sent: true });
}

export function phoneWillRemind(todoId: number, now = Date.now()): boolean {
  if (process.env.PARTITA_PHONE_TIMED === "0") return false;
  if (relayIsCloudCore() && relayState().state === "online" && !privacyOn()) {
    const t = openTodos(200).find((x) => x.id === todoId);
    if (t && t.state === "open" && t.discharge === "at_time" && !holdDeparture(t, now)) {
      if (t.remindedAt) return true;
      const due = Date.parse(t.dueAt);
      if (Number.isFinite(due)) {
        const lead = groundedLead(t.leadMin) * 60_000;
        const until = lead > 0 ? due : due + TIMED_LATE_MS;
        const fireAt = Math.max(0, due - lead);
        if (now < until && now < fireAt + PC_GRACE_MS) return true;
      }
    }
    return false;
  }
  let h = handed.get(todoId);
  if (!h && relayState().state === "online") { syncTimed(false, now); h = handed.get(todoId); }
  if (!h || now >= h.until) return false;
  if (h.sent) return true;
  return relayState().state === "online" && now < h.fireAt + PC_GRACE_MS;
}

export function onTimedSent(ids: readonly string[], now = Date.now()): number {
  let n = 0;
  const open = new Map(openTodos(200).map((t) => [t.id, t]));
  for (const id of ids) {
    if (id.startsWith("calendar:")) { markCalendarReminded(id, now); continue; }
    if (id.startsWith("brief:")) { briefDelivered(id, now); console.log(`[小结] 服务器转给手机了（${id}）`); continue; }
    const todoId = todoIdOfTimed(id);
    if (todoId === null) continue;
    const t = open.get(todoId);
    if (!t || id !== `todo:${todoId}:${Date.parse(t.dueAt)}`) continue;
    if (!t.remindedAt) { markReminded(todoId); n++; }
    markSent(todoId, id, now);
    logProof(`todo:${todoId}`, { step: "他接了", at: now, kind: "提醒送到", line: "服务器到点把提醒转给了手机", ref: id });
  }
  if (n) console.log(`[手机·定时] 服务器转出 ${ids.length} 条，${n} 条待办记成提醒过了`);
  lastSig.clear();
  return n;
}

export function onNoticeShown(id: string, at: number, seen = ""): void {
  try { markDeliveryReceipt(id, seen, at); } catch {  }
  if (id.startsWith("calendar:")) {
    markCalendarReminded(id);
    console.log(`[手机日历] 手机提醒回执${seen ? `（${seen}）` : ""}`);
    return;
  }
  if (/^brief:\d{8}:(morning|noon|evening)$/.test(id)) {
    briefDelivered(id, Date.now());
    console.log(`[小结] 手机回执（${id}${seen ? `，${seen}` : ""}）`);
    return;
  }
  const todoId = todoIdOfTimed(id);
  if (todoId === null) return;
  const t = listTodos(100_000).find((x) => x.id === todoId);
  logProof(`todo:${todoId}`, { step: "他接了", at, kind: "提醒送到", line: `手机上弹出了提醒${t ? `「${t.what.slice(0, 30)}」` : ""}${seen ? `（${seen}）` : ""}`, ref: id });
  console.log(`[手机·定时] #${todoId} 手机弹出来了${seen ? `：${seen}` : ""}`);
}

export function deliverViaLan(now = Date.now(), sessions: readonly Pick<PhoneSession, "via" | "closed" | "phone" | "send">[] = livePhoneSessions()): number {
  if (privacyOn()) return 0;
  if (relayIsCloudCore() && relayState().state === "online") return 0;
  const lanByPhone = new Map<string, Pick<PhoneSession, "via" | "closed" | "phone" | "send">>();
  for (const s of sessions) {
    if (s.via === "lan" && !s.closed) lanByPhone.set(s.phone.id, s);
  }
  const lan = [...lanByPhone.values()];
  if (!lan.length) return 0;
  const due = allPlans(now).filter((p) => p.fireAt <= now);
  let delivered = 0;
  for (const p of due) {
    const targets = lan.filter((s) => !p.calendarPhoneId || s.phone.id === p.calendarPhoneId);
    if (!targets.length) continue;
    for (const s of targets) s.send({ type: "timed_notice", id: p.id, title: p.title, text: p.text });
    delivered++;
    if (p.calendarPhoneId) { markCalendarReminded(p.id, now); continue; }
    if (p.todoId === null) { briefDelivered(p.id, now); console.log(`[小结] 手机在家里直连 → 直接发（${p.id}）`); continue; }
    markReminded(p.todoId);
    markSent(p.todoId, p.id, now);
    logProof(`todo:${p.todoId}`, { step: "他接了", at: now, kind: "提醒送到", line: "到点时手机在家里直连，大脑直接发给了手机", ref: p.id });
    console.log(`[手机·定时] #${p.todoId} 到点，手机在家里直连 → 直接发`);
  }
  if (delivered) syncTimed(true, now);
  return delivered;
}

export function startPhoneTimed(): void {
  if (process.env.PARTITA_PHONE_TIMED === "0" || timer) return;
  setRelayTimedHooks({ up: () => syncTimed(true), sent: (ids) => { onTimedSent(ids); syncTimed(true); } });
  setPhoneSinks({ noticeShown: (m) => onNoticeShown(String(m.id), m.at, typeof m.seen === "string" ? m.seen.slice(0, 20) : "") });
  onTodoAdded(() => { try { syncTimed(); } catch {  } });
  onTodoClosed(() => { try { syncTimed(true); } catch {  } });
  timer = setInterval(() => { try { syncTimed(); } catch (e) { console.warn("[手机·定时] 这趟没交成：", e instanceof Error ? e.message : e); } }, SYNC_EVERY_MS);
  timer.unref?.();
  const lanTimer = setInterval(() => { try { deliverViaLan(); } catch (e) { console.warn("[手机·定时] 直连这趟没发成：", e instanceof Error ? e.message : e); } }, LAN_TICK_MS);
  lanTimer.unref?.();
}
