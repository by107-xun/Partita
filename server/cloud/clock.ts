import type { PhoneCalendarItem } from "../../shared/protocol";
import { BRIEF_LATE_MS, briefSlots, composeBrief, type BriefSlot } from "../tickets/brief";
import { groundedLead } from "../todoLogic";
import type { TodoRow } from "../todos";
import type { CloudPhoneClient } from "./gateway";
import type { CloudStore } from "./store";
import { appTimeAt, appWhenWord } from "../timezone";

export const TIMED_LATE_MS = 30 * 60_000;

export function whenWord(due: number, now: number): string {
  return appWhenWord(due, now);
}

export function briefRainWindow(slot: Pick<BriefSlot, "kind" | "at">): [number, number] | null {
  if (slot.kind === "morning") return [slot.at, appTimeAt(slot.at, 22)];
  if (slot.kind === "evening") return [appTimeAt(slot.at, 30), appTimeAt(slot.at, 46)];
  return null;
}

export interface LegacyTimedItem {
  id: string;
  at: number;
  until: number;
  blob: string;
}

export interface CloudClockHooks {
  isPrivacyOn: () => boolean;
  onlinePhones: () => CloudPhoneClient[];
  calendarItems: (now: number) => PhoneCalendarItem[];
  rainHintForBrief?: (slot: BriefSlot) => string | null;
  gmailTitlesForBrief?: (now: number) => string[];
}

export class CloudClock {
  private timer: NodeJS.Timeout | null = null;
  private legacyTimed = new Map<string, LegacyTimedItem[]>();
  private legacySentIds: string[] = [];
  private holds = new Map<string, { dueAt: string; until: number }>();

  setTodoHold(id: string, dueAt: string, until: number, now: number): void {
    if (Number.isFinite(until) && until > now) this.holds.set(id, { dueAt, until: Math.min(until, now + 120 * 60_000) });
    else this.holds.delete(id);
  }

  private held(id: string, dueAt: string, now: number): boolean {
    const h = this.holds.get(id);
    return !!h && h.dueAt === dueAt && h.until > now;
  }

  constructor(
    private readonly store: CloudStore,
    private readonly hooks: CloudClockHooks,
  ) {}

  start(intervalMs = 10_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try { this.tick(Date.now()); } catch (e) { console.warn("[云端钟] tick 异常：", e instanceof Error ? e.message : e); }
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  setLegacyTimed(phoneId: string, items: { id: string; delay_ms: number; ttl_ms: number; blob: string }[], now = Date.now()): number {
    const out: LegacyTimedItem[] = [];
    for (const it of items.slice(0, 200)) {
      if (!it?.id || !it?.blob) continue;
      out.push({ id: it.id, at: now + Math.max(0, it.delay_ms), until: now + Math.max(it.ttl_ms, it.delay_ms + 1), blob: it.blob });
    }
    if (out.length) this.legacyTimed.set(phoneId, out);
    else this.legacyTimed.delete(phoneId);
    return out.length;
  }

  consumeLegacySentIds(): string[] {
    const out = [...this.legacySentIds];
    this.legacySentIds = [];
    return out;
  }

  onNoticeShown(id: string, at: number, seen = ""): void {
    try { this.store.markDeliveryReceipt(id, seen, at); } catch {  }
  }

  flushCatchupToPhone(client: CloudPhoneClient, now = Date.now()): number {
    if (this.hooks.isPrivacyOn()) return 0;
    const due = this.store.pendingCatchupDeliveries(now);
    const calReminded = new Set<string>(this.store.getJsonKv<string[]>("cal_reminded_ids", []));
    const sentBriefs = new Set<string>(this.store.getJsonKv<string[]>("brief_sent_ids", []));
    let calDirty = false;
    let briefDirty = false;
    let sent = 0;
    for (const item of due) {
      if (item.id.startsWith("ctodo:")) {
        const task = this.store.getTodo(item.id.slice(6).replace(/:\d+$/, ""));
        if (!task || task.state !== "open" || task.remindedAt || task.discharge !== "at_time"
          || item.id !== `ctodo:${task.id}:${Date.parse(task.dueAt)}` || this.held(task.id, task.dueAt, now)) continue;
      }
      const text = item.lateMin > 0 ? `${item.text}（${item.lateText}）` : item.text;
      if (client.send({ type: "timed_notice", id: item.id, title: item.title, text })) {
        this.store.markDeliverySent(item.id, `重连补送(${item.lateText})`, now);
        if (item.id.startsWith("ctodo:")) {
          const todoId = item.id.slice("ctodo:".length).replace(/:\d+$/, "");
          if (todoId) this.store.markTodoReminded(todoId, now);
        } else if (item.id.startsWith("ccal:")) {
          calReminded.add(item.id);
          calDirty = true;
        } else if (item.kind === "inform") {
          sentBriefs.add(item.id);
          briefDirty = true;
        }
        sent++;
      }
    }
    if (calDirty) this.store.setJsonKv("cal_reminded_ids", [...calReminded].slice(-200), now);
    if (briefDirty) this.store.setJsonKv("brief_sent_ids", [...sentBriefs].slice(-90), now);
    return sent;
  }

  tick(now = Date.now()): { todoSent: number; calSent: number; briefSent: number; legacySent: number } {
    if (this.hooks.isPrivacyOn()) return { todoSent: 0, calSent: 0, briefSent: 0, legacySent: 0 };
    const phones = this.hooks.onlinePhones();
    let todoSent = 0;
    let calSent = 0;
    let briefSent = 0;
    let legacySent = 0;

    for (const [id, h] of this.holds) if (h.until <= now) this.holds.delete(id);
    for (const t of this.store.openTodos(100)) {
      if (t.discharge !== "at_time" || t.remindedAt || !t.dueAt || this.held(t.id, t.dueAt, now)) continue;
      const due = Date.parse(t.dueAt);
      if (!Number.isFinite(due)) continue;
      const leadMs = groundedLead(t.leadMin) * 60_000;
      const fireAt = due - leadMs;
      const until = due + TIMED_LATE_MS;
      if (now < fireAt || now >= until) continue;

      const noticeId = `ctodo:${t.id}:${due}`;
      const title = "待办提醒";
      const text = `${t.what.slice(0, 60)}（${whenWord(due, now)}）`;
      this.store.enqueueDelivery({ id: noticeId, kind: "due_reminder", title, text, expiresAt: until }, now);
      if (phones.length) {
        let ok = false;
        for (const p of phones) if (p.send({ type: "timed_notice", id: noticeId, title, text })) ok = true;
        if (ok) {
          this.store.markTodoReminded(t.id, now);
          this.store.markDeliverySent(noticeId, "云端钟准点送达", now);
          todoSent++;
        }
      }
    }

    const calReminded = new Set<string>(this.store.getJsonKv<string[]>("cal_reminded_ids", []));
    let calDirty = false;
    for (const ev of this.hooks.calendarItems(now)) {
      if (ev.allDay || ev.start <= now) continue;
      const fireAt = ev.start - 15 * 60_000;
      if (now < fireAt || now >= ev.start) continue;
      const cid = `ccal:${ev.id}:${ev.start}`;
      if (calReminded.has(cid)) continue;
      const title = "手机日历提醒";
      const text = `${ev.title.slice(0, 60)}（${whenWord(ev.start, now)}，手机日历安排）`;
      this.store.enqueueDelivery({ id: cid, kind: "due_reminder", title, text, expiresAt: ev.start }, now);
      if (phones.length) {
        let ok = false;
        for (const p of phones) if (p.send({ type: "timed_notice", id: cid, title, text })) ok = true;
        if (ok) {
          calReminded.add(cid);
          calDirty = true;
          this.store.markDeliverySent(cid, "云端钟日历提醒", now);
          calSent++;
        }
      }
    }
    if (calDirty) this.store.setJsonKv("cal_reminded_ids", [...calReminded].slice(-200), now);

    const sentBriefs = new Set<string>(this.store.getJsonKv<string[]>("brief_sent_ids", []));
    let briefDirty = false;
    const allTodosAsRow: TodoRow[] = this.store.listTodos(200).map((t, idx) => ({
      id: idx + 1,
      what: t.what,
      dueAt: t.dueAt,
      state: t.state === "done" ? "done" : t.state === "dropped" ? "abandoned" : "open",
      discharge: t.discharge,
      leadMin: t.leadMin,
      createdAt: new Date(t.createdAt).toISOString(),
      closedAt: t.state === "done" || t.state === "dropped" ? new Date(t.updatedAt).toISOString() : "",
      remindedAt: t.remindedAt ? new Date(t.remindedAt).toISOString() : "",
      source: t.source,
    } as unknown as TodoRow));
    const calItems = this.hooks.calendarItems(now).map((c) => ({ ...c, phoneId: "cloud" }));
    const gmailTitles = this.hooks.gmailTitlesForBrief?.(now) ?? [];
    const doneWorkTitles = this.store
      .listWorkJobs(10)
      .filter((j) => j.status === "done" && j.finishedAt && now - j.finishedAt <= 12 * 3_600_000)
      .map((j) => `电脑办完：${j.title}`);

    for (const slot of briefSlots(now)) {
      if (now < slot.at || now >= slot.at + BRIEF_LATE_MS || sentBriefs.has(slot.id)) continue;
      const rain = this.hooks.rainHintForBrief?.(slot) ?? null;
      const b = composeBrief(slot.kind, slot.at, allTodosAsRow, new Set(), rain, calItems, gmailTitles, doneWorkTitles, []);
      if (!b) continue;
      const text = b.lines.join("\n");
      this.store.enqueueDelivery({ id: slot.id, kind: "inform", title: b.title, text, expiresAt: slot.at + BRIEF_LATE_MS }, now);
      if (phones.length) {
        let ok = false;
        for (const p of phones) if (p.send({ type: "timed_notice", id: slot.id, title: b.title, text })) ok = true;
        if (ok) {
          sentBriefs.add(slot.id);
          briefDirty = true;
          this.store.markDeliverySent(slot.id, "云端早中晚小结", now);
          briefSent++;
        }
      }
    }
    if (briefDirty) this.store.setJsonKv("brief_sent_ids", [...sentBriefs].slice(-90), now);

    for (const [pid, list] of [...this.legacyTimed.entries()]) {
      const keep: LegacyTimedItem[] = [];
      const phone = phones.find((p) => p.id === pid);
      for (const it of list) {
        if (it.until <= now) continue;
        if (it.at <= now && phone) {
          if (phone.sendRaw(Buffer.from(it.blob, "base64"))) {
            this.legacySentIds.push(it.id);
            legacySent++;
            continue;
          }
        }
        keep.push(it);
      }
      if (keep.length) this.legacyTimed.set(pid, keep);
      else this.legacyTimed.delete(pid);
    }

    return { todoSent, calSent, briefSent, legacySent };
  }
}
