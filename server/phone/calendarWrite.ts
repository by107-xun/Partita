import { randomBytes } from "node:crypto";
import type { PhoneCalendarItem, PhoneToBrain, WritePreviewView } from "../../shared/protocol";
import { privacyOn } from "../privacy";
import { appParts } from "../timezone";
import {
  cancelWritePreview, executeConfirmedWriteAction, listPendingWritePreviews,
  stageWritePreview, type PendingWritePreview, type WriteExecutionResult,
} from "../writeActions";
import { readPhoneCalendar } from "./calendar";
import { livePhoneSessions, type PhoneSession } from "./session";

export type CalendarWriteOp = "create" | "update" | "delete";

export interface CalendarWriteInput {
  op: CalendarWriteOp;
  eventId?: string;
  title?: string;
  start?: number;
  end?: number;
  allDay?: boolean;
  description?: string;
  location?: string;
}

type WriteResp = Extract<PhoneToBrain, { type: "calendar_write_result" }>;
export type CalendarWriteSession = Pick<
  PhoneSession,
  "calendarReadable" | "calendarWritable" | "closed" | "lastSeenAt" | "send"
> & { phone: Pick<PhoneSession["phone"], "id"> };

interface PendingRpc {
  id: string;
  finish: (result: WriteResp | Error) => void;
}

const pending = new Map<CalendarWriteSession, PendingRpc>();

function fmtTime(ms?: number): string {
  if (!Number.isFinite(ms)) return "未指定";
  const p = appParts(Number(ms));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

export function extractBaseEventId(rawId?: string): string {
  const s = String(rawId || "").trim();
  const m = /^(\d+)(?::\d+)?$/.exec(s);
  return m ? m[1] : "";
}

export function validateCalendarWriteInput(input: CalendarWriteInput): { ok: true; clean: CalendarWriteInput } | { ok: false; reason: string } {
  const op = input?.op;
  if (op !== "create" && op !== "update" && op !== "delete") {
    return { ok: false, reason: "不支持的日历操作类型（仅支持新建、改期、取消）" };
  }
  const title = typeof input.title === "string" ? input.title.replace(/\s+/g, " ").trim().slice(0, 160) : "";
  const description = typeof input.description === "string" ? input.description.trim().slice(0, 500) : undefined;
  const location = typeof input.location === "string" ? input.location.trim().slice(0, 160) : undefined;
  const eventId = typeof input.eventId === "string" ? input.eventId.trim() : undefined;

  if (op === "update" || op === "delete") {
    if (!extractBaseEventId(eventId)) {
      return { ok: false, reason: "修改或取消手机日历必须提供有效的事件 ID" };
    }
  }
  if (op === "create") {
    if (!title) return { ok: false, reason: "新建手机日历日程必须填写标题" };
    if (!Number.isSafeInteger(input.start) || !Number.isSafeInteger(input.end) || (input.end as number) < (input.start as number)) {
      return { ok: false, reason: "请提供有效的开始与结束时间" };
    }
  }
  if (op === "update") {
    const hasStart = input.start !== undefined;
    const hasEnd = input.end !== undefined;
    if (hasStart !== hasEnd) return { ok: false, reason: "改期需同时提供新的开始与结束时间" };
    if (hasStart && (!Number.isSafeInteger(input.start) || !Number.isSafeInteger(input.end) || (input.end as number) < (input.start as number))) {
      return { ok: false, reason: "新的开始或结束时间无效" };
    }
    if (!title && !hasStart && description === undefined && location === undefined) {
      return { ok: false, reason: "至少需要修改标题、时间、地点或备注中的一项" };
    }
  }
  return {
    ok: true,
    clean: {
      op,
      ...(eventId ? { eventId } : {}),
      ...(title ? { title } : {}),
      ...(input.start !== undefined ? { start: input.start } : {}),
      ...(input.end !== undefined ? { end: input.end } : {}),
      ...(input.allDay !== undefined ? { allDay: input.allDay === true } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(location !== undefined ? { location } : {}),
    },
  };
}

export function calendarCapabilities(sessions: readonly CalendarWriteSession[] = livePhoneSessions()): {
  readable: boolean;
  writable: boolean;
} {
  const live = sessions.filter((s) => !s.closed);
  return {
    readable: live.some((s) => s.calendarReadable),
    writable: live.some((s) => s.calendarWritable),
  };
}

export function stageCalendarWritePreview(
  input: CalendarWriteInput,
  sessions: readonly CalendarWriteSession[] = livePhoneSessions(),
): { ok: true; preview: PendingWritePreview<CalendarWriteInput> } | { ok: false; reason: string } {
  if (privacyOn()) return { ok: false, reason: "隐私模式已开启，已禁止操作手机系统日历" };
  const checked = validateCalendarWriteInput(input);
  if (!checked.ok) return checked;
  const c = checked.clean;
  const opLabel = c.op === "create" ? "新建日程" : c.op === "update" ? "改期/修改日程" : "取消/删除日程";
  const fields: Record<string, string> = { 操作: opLabel };
  if (c.title) fields.标题 = c.title;
  if (c.eventId) fields.事件ID = c.eventId;
  if (c.start !== undefined && c.end !== undefined) {
    fields.时间 = c.allDay ? `${fmtTime(c.start).slice(0, 10)}（全天）` : `${fmtTime(c.start)} ～ ${fmtTime(c.end)}`;
  }
  if (c.location) fields.地点 = c.location;
  if (c.description) fields.备注 = c.description;

  const caps = calendarCapabilities(sessions);
  const warnings: string[] = [];
  if (!caps.writable) {
    warnings.push("当前未检测到支持写入日历的在线手机端（需更新至 v0.4.21+ 并在手机端打开「允许写入手机日历」开关）");
  }
  if (c.op === "delete") {
    warnings.push("删除后将从手机系统日历移除该日程，请核对事件 ID 与标题");
  }

  const summary = c.op === "create"
    ? `新建「${c.title}」（${fields.时间 ?? ""}）`
    : c.op === "update"
      ? `修改日程 ${c.eventId}${c.title ? `「${c.title}」` : ""}${fields.时间 ? ` → ${fields.时间}` : ""}`
      : `删除日程 ${c.eventId}${c.title ? `「${c.title}」` : ""}`;

  const preview = stageWritePreview<CalendarWriteInput>({
    toolId: "phone_calendar_write",
    channel: "calendar",
    actionName: `手机日历·${opLabel}`,
    readbackAction: "phone_calendar_write",
    summary,
    fields,
    warnings,
    remote: false,
    blockedInPrivacy: true,
    hardFloor: c.op === "delete",
    localOnly: false,
    payload: c,
  });
  return { ok: true, preview };
}

export function sendCalendarWriteToPhone(
  input: CalendarWriteInput,
  sessions: readonly CalendarWriteSession[] = livePhoneSessions(),
  timeoutMs = 10_000,
): Promise<WriteResp> {
  if (privacyOn()) return Promise.reject(new Error("隐私模式已开启。"));
  const live = sessions.filter((s) => !s.closed);
  if (!live.length) return Promise.reject(new Error("手机还没连上，请先打开手机上的桌宠。"));
  const phone = live.filter((s) => s.calendarWritable).sort((a, b) => b.lastSeenAt - a.lastSeenAt)[0];
  if (!phone) return Promise.reject(new Error("请将手机桌宠更新到支持日历写入的版本（v0.4.21+）并保持连接。"));
  if (pending.has(phone)) return Promise.reject(new Error("正在写入手机日历，请稍后再试。"));

  return new Promise((resolve, reject) => {
    const id = randomBytes(12).toString("hex");
    const req: PendingRpc = {
      id,
      finish: (res) => {
        clearTimeout(timer);
        pending.delete(phone);
        if (res instanceof Error) reject(res);
        else resolve(res);
      },
    };
    const timer = setTimeout(() => req.finish(new Error("手机日历写入超时，请确认手机仍在线。")), timeoutMs);
    timer.unref?.();
    pending.set(phone, req);
    phone.send({
      type: "calendar_write",
      id,
      op: input.op,
      ...(input.eventId ? { eventId: input.eventId } : {}),
      ...(input.title ? { title: input.title } : {}),
      ...(input.start !== undefined ? { start: input.start } : {}),
      ...(input.end !== undefined ? { end: input.end } : {}),
      ...(input.allDay !== undefined ? { allDay: input.allDay } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.location !== undefined ? { location: input.location } : {}),
    });
  });
}

export function closeCalendarWriteRequest(phone: CalendarWriteSession): void {
  pending.get(phone)?.finish(new Error("手机断开了，请重连后再试。"));
}

export function finishCalendarWriteRequest(phone: CalendarWriteSession, msg: WriteResp): void {
  const req = pending.get(phone);
  if (!req || req.id !== msg.id) return;
  if (privacyOn()) return req.finish(new Error("隐私模式已开启。"));
  req.finish(msg);
}

export function verifyCalendarReadback(
  input: CalendarWriteInput,
  items: readonly PhoneCalendarItem[],
  receiptEventId?: string,
): { matched: boolean; observed: string } {
  const targetBaseId = extractBaseEventId(receiptEventId || input.eventId);
  if (input.op === "delete") {
    const stillThere = targetBaseId ? items.some((e) => extractBaseEventId(e.id) === targetBaseId) : false;
    return stillThere
      ? { matched: false, observed: `回读中仍存在事件 ${targetBaseId}` }
      : { matched: true, observed: `已从手机日历移除（当前共 ${items.length} 条近期日程）` };
  }
  const hit = items.find((e) => {
    if (targetBaseId && extractBaseEventId(e.id) === targetBaseId) return true;
    if (input.title && e.title === input.title && input.start !== undefined && Math.abs(e.start - input.start) <= 120_000) return true;
    return false;
  });
  if (!hit) {
    return {
      matched: false,
      observed: `手机回读（共 ${items.length} 条）未找到目标事件${targetBaseId ? ` ${targetBaseId}` : ""}`,
    };
  }
  if (input.start !== undefined && !input.allDay && Math.abs(hit.start - input.start) > 120_000) {
    return {
      matched: false,
      observed: `事件「${hit.title}」回读开始时间为 ${fmtTime(hit.start)}，与期望 ${fmtTime(input.start)} 不一致`,
    };
  }
  if (input.title && hit.title !== input.title) {
    return {
      matched: false,
      observed: `事件回读标题为「${hit.title}」，与期望「${input.title}」不一致`,
    };
  }
  return {
    matched: true,
    observed: `已回读到「${hit.title}」（${fmtTime(hit.start)}～${fmtTime(hit.end)}，ID ${hit.id}）`,
  };
}

export async function confirmCalendarWrite(
  previewId: string,
  deps: {
    writeFn?: (input: CalendarWriteInput) => Promise<WriteResp>;
    readFn?: () => Promise<PhoneCalendarItem[]>;
    privacy?: boolean;
    source?: string;
  } = {},
): Promise<WriteExecutionResult<{ eventId?: string }>> {
  const writeFn = deps.writeFn ?? ((inp) => sendCalendarWriteToPhone(inp));
  const readFn = deps.readFn ?? (() => readPhoneCalendar());

  return executeConfirmedWriteAction<CalendarWriteInput, { eventId?: string }>({
    previewId,
    source: deps.source ?? "manual",
    privacy: deps.privacy,
    execute: async (payload) => {
      const resp = await writeFn(payload);
      if (resp.status === "off") return { ok: false, detail: "请在手机桌宠打开「允许桌宠写入手机日历」开关" };
      if (resp.status === "permission") return { ok: false, detail: "请在手机系统设置里允许桌宠读写日历权限" };
      if (resp.status === "not_found") return { ok: false, detail: "手机日历里找不到这条日程（可能已被修改或删除）" };
      if (resp.status !== "ok") return { ok: false, detail: resp.detail || "手机写入系统日历失败" };
      return { ok: true, receipt: { eventId: resp.eventId } };
    },
    readback: async (payload, receipt) => {
      const items = await readFn();
      return verifyCalendarReadback(payload, items, receipt?.eventId);
    },
  });
}

export function cancelCalendarWrite(previewId: string): boolean {
  return cancelWritePreview(previewId);
}

export function pendingCalendarPreviewViews(): WritePreviewView[] {
  return listPendingWritePreviews("calendar").map(({
    id, toolId, channel, actionName, summary, fields, warnings, hardFloor, createdAt, expiresAt,
  }) => ({ id, toolId, channel, actionName, summary, fields, warnings, hardFloor, createdAt, expiresAt }));
}
