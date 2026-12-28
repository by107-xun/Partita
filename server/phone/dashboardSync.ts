import type { PhoneToBrain, ServerToClient } from "../../shared/protocol";
import { actSmartDeviceStructured, listAdoptedSmartDeviceSummaries } from "../devices/smartHome";
import { listSmartWatchers, stopSmartWatcher, type SmartWatcher } from "../goals/smartWatchers";
import { autoAdvanceStatusView } from "../goals/todoAutoAdvance";
import { watchesView } from "../goals/watch";
import { buildDailyReportForMcp } from "../mcp/partitaContextHttp";
import { privacyOn } from "../privacy";
import { appParts } from "../timezone";
import { addTodo, closeTodo, openTodos } from "../todos";
import { refreshWeatherSnapshot } from "../weather";
import { onCoarseLocationChange } from "../whereNow";
import { tapBroadcast } from "../ws/hub";
import { broadcastTodos } from "../ws/todoHandlers";
import { livePhoneSessions, type PhoneSession } from "./session";

let dashboardSyncRev = 0;
function nextSyncRev(): number {
  dashboardSyncRev = (dashboardSyncRev + 1) % 1_000_000_000;
  return dashboardSyncRev;
}

function formatDueAtAppTz(iso: string): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const p = appParts(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

function openTodosPayload() {
  const activeWatchTodoIds = new Set(
    watchesView()
      .filter((w) => w.state === "active" && typeof w.todoId === "number")
      .map((w) => w.todoId as number),
  );
  const preppedTodoIds = new Set(
    (() => {
      try { return autoAdvanceStatusView().recent.map((r) => r.todoId); } catch { return []; }
    })(),
  );
  const items = openTodos(40)
    .map((t) => ({
      id: t.id,
      what: t.what,
      dueAt: formatDueAtAppTz(t.dueAt || ""),
      origin: t.origin,
      watched: activeWatchTodoIds.has(t.id),
      ...(preppedTodoIds.has(t.id) ? { prepped: true } : {}),
    }));
  return { type: "todos_sync" as const, items, rev: nextSyncRev(), at: Date.now() };
}

export async function sendWeatherToPhone(s?: PhoneSession, force = false): Promise<void> {
  const targets = s ? [s] : livePhoneSessions();
  if (!targets.length) return;
  try {
    const w = await refreshWeatherSnapshot({ force });
    if (!w) return;
    const msg = {
      type: "weather_sync" as const,
      tempC: w.tempC,
      ...(typeof w.lowC === "number" ? { lowC: w.lowC } : {}),
      ...(typeof w.highC === "number" ? { highC: w.highC } : {}),
      code: w.code,
      label: w.label,
      ...(w.city ? { city: w.city } : {}),
      rev: nextSyncRev(),
      updatedAt: w.updatedAt,
    };
    for (const x of targets) x.send(msg);
  } catch {  }
}

export function sendTodosToPhone(s?: PhoneSession): void {
  const msg = openTodosPayload();
  for (const x of s ? [s] : livePhoneSessions()) x.send(msg);
}

export async function sendSmartHomeToPhone(s?: PhoneSession): Promise<void> {
  const targets = (s ? [s] : livePhoneSessions()).filter((x) => x.deviceKind !== "watch");
  if (!targets.length) return;
  try {
    const devices = await listAdoptedSmartDeviceSummaries();
    const msg = { type: "smarthome_sync" as const, devices, rev: nextSyncRev(), at: Date.now() };
    for (const x of targets) x.send(msg);
  } catch {  }
}

function summarizeSmartWatcher(w: SmartWatcher): string {
  if (w.kind === "stock" && w.stock) {
    const px = typeof w.stock.lastPrice === "number" ? `${w.stock.lastPrice.toFixed(2)}` : "";
    const pct = typeof w.stock.lastChangePct === "number"
      ? `${w.stock.lastChangePct >= 0 ? "+" : ""}${w.stock.lastChangePct.toFixed(2)}%`
      : "";
    if (px || pct) return `现价 ${px} ${pct}`.trim();
    return `${w.stock.displayName} 盯守中`;
  }
  if (w.kind === "ticket_sale" && w.ticket) {
    if (w.state === "fulfilled" && w.ticket.confirmedTrip) {
      return `已购票：${w.ticket.confirmedTrip.summary.slice(0, 40)}`;
    }
    return w.ticket.saleOpenLabel || (w.ticket.travelDateIso ? `出行日 ${w.ticket.travelDateIso}` : "售票倒计时中");
  }
  if (w.kind === "price_drop" && w.priceDrop) {
    const cur = typeof w.priceDrop.lastPrice === "number" ? `现价 ¥${w.priceDrop.lastPrice}` : "比价中";
    return `目标 ≤¥${w.priceDrop.targetPrice} · ${cur}`;
  }
  return w.stopWhy || "运行中";
}

export function buildDailyReportSyncPayload(now = Date.now()) {
  if (privacyOn()) return null;
  try {
    const res = buildDailyReportForMcp({ date: "latest", includeMarkdown: false, nowMs: now });
    const rep = res.report;
    if (!rep) return null;
    return {
      type: "daily_report_sync" as const,
      periodKey: rep.periodKey,
      title: rep.title,
      moodLabel: rep.moodLabel,
      moodScore: rep.moodScore,
      todosDone: rep.metrics.todosDone,
      todosOverdue: rep.metrics.todosOverdue,
      screenTotalMin: rep.metrics.screenTotalMin,
      ...(typeof rep.metrics.phoneScreenMin === "number" ? { phoneScreenMin: rep.metrics.phoneScreenMin } : {}),
      sleepMin: rep.metrics.sleepMin,
      summaryText: rep.summaryText.slice(0, 260),
      personaNote: rep.personaNote.slice(0, 160),
      highlights: rep.highlights.slice(0, 3).map((h) => h.text.slice(0, 64)),
      isLivePreview: rep.isLivePreview,
      rev: nextSyncRev(),
      at: now,
    };
  } catch {
    return null;
  }
}

export function sendDailyReportToPhone(s?: PhoneSession): void {
  const targets = s ? [s] : livePhoneSessions();
  if (!targets.length || privacyOn()) return;
  const msg = buildDailyReportSyncPayload();
  if (!msg) return;
  for (const x of targets) x.send(msg);
}

export function buildSmartWatchSyncPayload(now = Date.now()) {
  if (privacyOn()) return { type: "smart_watch_sync" as const, items: [], rev: nextSyncRev(), at: now };
  const all = listSmartWatchers({ state: "all" });
  const items = all
    .filter((w) => w.state === "active" || now - w.updatedAt <= 48 * 3_600_000)
    .slice(0, 12)
    .map((w) => {
      const lastAlert = w.alerts.length ? w.alerts[w.alerts.length - 1] : null;
      return {
        id: w.id,
        kind: w.kind,
        title: w.title.slice(0, 48),
        state: w.state,
        detail: summarizeSmartWatcher(w).slice(0, 64),
        ...(lastAlert ? { latestAlert: lastAlert.message.slice(0, 100), latestAlertAt: lastAlert.at } : {}),
      };
    });
  return { type: "smart_watch_sync" as const, items, rev: nextSyncRev(), at: now };
}

export function sendSmartWatchesToPhone(s?: PhoneSession): void {
  const targets = s ? [s] : livePhoneSessions();
  if (!targets.length) return;
  const msg = buildSmartWatchSyncPayload();
  for (const x of targets) x.send(msg);
}

export function handlePhoneSmartWatchAction(
  s: PhoneSession,
  m: Extract<PhoneToBrain, { type: "smart_watch_action" }>,
): void {
  if (m.op === "stop" && m.id) {
    const ok = Boolean(stopSmartWatcher(m.id, "手机/手表端停止"));
    sendSmartWatchesToPhone();
    s.send({ type: "answer_result", ok, text: ok ? "已停止该盯守" : "未找到该盯守" });
    return;
  }
  sendSmartWatchesToPhone(s);
  sendDailyReportToPhone(s);
}

let todoTimer: NodeJS.Timeout | null = null;
function scheduleTodoSync(): void {
  if (todoTimer) return;
  todoTimer = setTimeout(() => {
    todoTimer = null;
    if (livePhoneSessions().length) sendTodosToPhone();
  }, 450);
}

let tapped = false;
export function startPhoneDashboardSync(): void {
  if (tapped) return;
  tapped = true;
  tapBroadcast((msg: ServerToClient) => {
    if (msg.type === "todo_list") scheduleTodoSync();
  });
  onCoarseLocationChange(() => {
    void refreshWeatherSnapshot({ force: true }).then(() => {
      if (livePhoneSessions().length) void sendWeatherToPhone(undefined, false);
    });
  });
  setInterval(() => {
    if (livePhoneSessions().length) void sendWeatherToPhone();
  }, 30 * 60_000).unref?.();
}

export function handlePhoneTodoAction(s: PhoneSession, m: Extract<PhoneToBrain, { type: "todo_action" }>): void {
  if (m.op === "add") {
    const what = String(m.what ?? "").trim();
    if (!what) {
      s.send({ type: "answer_result", ok: false, text: "待办内容不能为空" });
      return;
    }
    const dueAt = String(m.dueAt ?? "");
    addTodo({
      what,
      dueAt,
      origin: "told",
      originNote: "手机端直接记下",
      confidence: null,
      discharge: dueAt ? "at_time" : "on_say_done",
    });
    broadcastTodos();
    sendTodosToPhone();
    s.send({ type: "answer_result", ok: true, text: "已记进待办" });
    return;
  }
  const id = Number(m.id);
  if (!Number.isFinite(id) || id <= 0) {
    s.send({ type: "answer_result", ok: false, text: "待办编号无效" });
    return;
  }
  const state = m.op === "done" ? "done" : "dropped";
  const why = state === "done" ? "主人在手机上标为做完了" : "主人在手机上取消了这条待办";
  closeTodo(id, state, why);
  broadcastTodos();
  sendTodosToPhone();
  s.send({ type: "answer_result", ok: true, text: state === "done" ? "已销账" : "已取消" });
}

export async function handlePhoneSmartHomeAct(s: PhoneSession, m: Extract<PhoneToBrain, { type: "smarthome_act" }>): Promise<void> {
  const deviceKey = String(m.deviceKey ?? "").trim();
  if (!deviceKey) return;
  const action = m.action === "turn_off"
    ? "turn_off"
    : m.action === "set_number"
      ? "set_number"
      : m.action === "select_option"
        ? "select_option"
        : (m.action === "set_brightness" || typeof m.brightnessPct === "number" ? "set_brightness" : "turn_on");
  const res = await actSmartDeviceStructured({
    deviceKey,
    action,
    ...(typeof m.entityId === "string" && m.entityId ? { entityId: m.entityId } : {}),
    ...(typeof m.brightnessPct === "number" ? { brightnessPct: m.brightnessPct } : {}),
    ...(typeof m.value === "number" ? { value: m.value } : {}),
    ...(typeof m.option === "string" ? { option: m.option } : {}),
  });
  s.send({ type: "answer_result", ok: res.ok, text: res.reply });
  await sendSmartHomeToPhone();
}
