import { randomBytes } from "node:crypto";
import type { PhoneCalendarItem, PhoneToBrain } from "../../shared/protocol";
import { filterSecrets } from "../secretFilter";
import { livePhoneSessions, type PhoneSession } from "./session";
import { privacyOn } from "../privacy";
import { removeCalendarAgenda, updateCalendarAgenda } from "./calendarAgenda";

type Response = Extract<PhoneToBrain, { type: "calendar_result" }>;
type CalendarSession = Pick<PhoneSession, "calendarReadable" | "closed" | "lastSeenAt" | "send"> & { phone: Pick<PhoneSession["phone"], "id"> };
interface Request { id: string; startedAt: number; finish: (result: PhoneCalendarItem[] | Error) => void }
const pending = new Map<CalendarSession, Request>();
const refreshing = new Set<CalendarSession>();
const editedDuringRead = new WeakSet<CalendarSession>();

export function readPhoneCalendar(sessions: readonly CalendarSession[] = livePhoneSessions()): Promise<PhoneCalendarItem[]> {
  if (privacyOn()) return Promise.reject(new Error("隐私模式已开启。"));
  const live = sessions.filter((s) => !s.closed);
  if (!live.length) return Promise.reject(new Error("手机还没连上。请打开手机上的桌宠。"));
  const phone = live.filter((s) => s.calendarReadable).sort((a, b) => b.lastSeenAt - a.lastSeenAt)[0];
  if (!phone) return Promise.reject(new Error("请把手机桌宠更新到 0.3.2 或更新版本。"));
  if (pending.has(phone)) return Promise.reject(new Error("正在读取手机日历，请稍后再试。"));
  return new Promise((resolve, reject) => {
    const id = randomBytes(12).toString("hex");
    const request: Request = { id, startedAt: Date.now(), finish: (result) => {
      clearTimeout(timer);
      pending.delete(phone);
      if (result instanceof Error) reject(result); else resolve(result);
      if (editedDuringRead.delete(phone)) setImmediate(() => void refreshPhoneCalendar(phone));
    } };
    const timer = setTimeout(() => request.finish(new Error("手机没有回复，请确认手机仍连着再试。")), 8_000);
    timer.unref?.();
    pending.set(phone, request);
    phone.send({ type: "calendar_query", id });
  });
}

export function closeCalendarRequest(phone: CalendarSession): void {
  editedDuringRead.delete(phone);
  pending.get(phone)?.finish(new Error("手机断开了，请重连后再试。"));
}

export function finishCalendarRequest(phone: CalendarSession, msg: Response, now = Date.now()): void {
  const request = pending.get(phone);
  if (!request || request.id !== msg.id) return;
  if (privacyOn()) return request.finish(new Error("隐私模式已开启。"));
  if (editedDuringRead.has(phone) && msg.status === "ok") return request.finish(new Error("日程刚被编辑，正在重新读取。"));
  if (msg.status === "off" || msg.status === "permission") {
    try { removeCalendarAgenda(phone.phone.id); }
    catch { return request.finish(new Error("日历同步状态未能保存，请稍后再试。")); }
  }
  if (msg.status === "off") return request.finish(new Error("请在手机桌宠打开「允许桌宠读取手机日历」。"));
  if (msg.status === "permission") return request.finish(new Error("请在手机系统设置里允许桌宠读取日历。"));
  if (msg.status !== "ok" || !Array.isArray(msg.items)) return request.finish(new Error("手机未能读取系统日历。"));

  const items: PhoneCalendarItem[] = [];
  const seen = new Set<string>();
  const grace = 5 * 60_000;
  for (const e of msg.items.slice(0, 50)) {
    if (!e || typeof e.id !== "string" || !/^\d+:\d+$/.test(e.id)) return request.finish(new Error("手机日历返回了无效日程，保留上次同步内容。"));
    if (seen.has(e.id)) continue;
    if (!Number.isSafeInteger(e.start) || !Number.isSafeInteger(e.end) || !Number.isFinite(new Date(e.start).getTime()) ||
      !Number.isFinite(new Date(e.end).getTime()) || e.end < e.start || e.end < now - grace || e.start > now + 7 * 86_400_000 + grace) return request.finish(new Error("手机日历时间无效，保留上次同步内容。"));
    const title = typeof e.title === "string" ? filterSecrets(e.title).replace(/\s+/g, " ").trim().slice(0, 160) : "";
    items.push({ id: e.id, title: title || "（无标题）", start: e.start, end: e.end, allDay: e.allDay === true });
    seen.add(e.id);
  }
  items.sort((a, b) => a.start - b.start);
  try { updateCalendarAgenda(phone.phone.id, items, request.startedAt); }
  catch { return request.finish(new Error("手机日历未能保存，请稍后再试。")); }
  request.finish(items);
}

export function calendarEdited(phone: CalendarSession): void {
  if (pending.has(phone)) editedDuringRead.add(phone);
  else if (refreshing.has(phone)) setImmediate(() => void refreshPhoneCalendar(phone));
  else void refreshPhoneCalendar(phone);
}
export async function refreshPhoneCalendar(phone: CalendarSession): Promise<void> {
  if (privacyOn() || !phone.calendarReadable || phone.closed || pending.has(phone) || refreshing.has(phone)) return;
  refreshing.add(phone);
  try { await readPhoneCalendar([phone]); }
  catch {  }
  finally { refreshing.delete(phone); }
}

let timer: NodeJS.Timeout | null = null;
export function startCalendarSync(): void {
  if (timer) return;
  timer = setInterval(() => {
    for (const phone of livePhoneSessions()) void refreshPhoneCalendar(phone);
  }, 5 * 60_000);
  timer.unref?.();
}
