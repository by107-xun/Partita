import fs from "node:fs";
import type { RuntimeOutboxEntryView } from "../../shared/protocol";
import { dataPath } from "../paths";
import { readNowSnapshot, type ActiveDevice } from "../perception/nowSnapshot";
import { privacyOn } from "../privacy";
import { logProof } from "../tickets/proofs";
import { phoneBluetoothView } from "./bluetooth";
import { canEnableAmbientMode, inspectAllDeviceCards, type DeviceCard, type DeliveryChannel } from "./deviceCards";
import type { RuntimeDeviceCardView } from "../../shared/protocol";
import { appDayKey } from "../timezone";

export type DeliveryKind = "due_reminder" | "ask_decision" | "inform" | "chitchat";
export type DeliveryUrgency = "high" | "normal" | "low";
export type DeliveryReplyMode = "yes_no" | "choice" | "free_text" | "none";
export type DeliveryStatus = "queued" | "sent" | "delivered" | "acked" | "deferred_brief" | "expired" | "suppressed";

export interface DeliveryItemInput {
  id: string;
  ticketId?: string;
  kind: DeliveryKind;
  urgency?: DeliveryUrgency;
  title: string;
  text: string;
  replyMode?: DeliveryReplyMode;
  expiresAt?: number;
  ambientRequested?: boolean;
}

export interface DeliveryEntry {
  id: string;
  ticketId?: string;
  kind: DeliveryKind;
  urgency: DeliveryUrgency;
  title: string;
  text: string;
  replyMode: DeliveryReplyMode;
  ambientRequested?: boolean;
  createdAt: number;
  expiresAt: number;
  status: DeliveryStatus;
  targetDevice?: string;
  targetChannel?: DeliveryChannel;
  sentAt?: number;
  deliveredAt?: number;
  ackedAt?: number;
  receiptNote?: string;
  attempts: number;
  reason?: string;
}

export interface RouteContext {
  now: number;
  privacyOn: boolean;
  activeDevice: ActiveDevice;
  quietNow: boolean;
  audioPrivate: boolean;
  todayNonUrgentCount: number;
  dailyNonUrgentCap: number;
  cards: readonly RuntimeDeviceCardView[];
}

export interface DeliveryRoutePlan {
  action: "send_now" | "defer_brief" | "wait_device" | "drop_expired" | "blocked_privacy" | "suppress_cap";
  targetDevice?: string;
  targetChannel?: DeliveryChannel;
  ambientEffective: boolean;
  reason: string;
}

const MAX_OUTBOX_KEEP = 120;
const DEFAULT_TTL_MS = 6 * 3_600_000;
export const DEFAULT_DAILY_NON_URGENT_CAP = 12;

interface OutboxFile {
  entries: DeliveryEntry[];
}

let fileOverride: string | null = null;
let cache: OutboxFile | null = null;
const recentPcBubbleBySig = new Map<string, number>();

export function _setOutboxFileForTest(p: string | null): void {
  fileOverride = p;
  cache = null;
  recentPcBubbleBySig.clear();
}

const storePath = () => fileOverride ?? dataPath("device-outbox.json");

function load(): OutboxFile {
  if (cache) return cache;
  try {
    const j = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<OutboxFile>;
    cache = { entries: Array.isArray(j?.entries) ? j.entries.slice(-MAX_OUTBOX_KEEP) : [] };
  } catch {
    cache = { entries: [] };
  }
  return cache;
}

function save(data: OutboxFile): void {
  cache = data;
  const p = storePath();
  try {
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    try { fs.renameSync(tmp, p); } catch { fs.copyFileSync(tmp, p); fs.rmSync(tmp, { force: true }); }
  } catch (e) {
    console.warn("[递话口] 发件箱没存上（不影响运行）：", e instanceof Error ? e.message : e);
  }
}

const beijingDay = (ms: number): string => appDayKey(ms);

export function countTodayNonUrgent(entries: readonly DeliveryEntry[], now = Date.now()): number {
  const day = beijingDay(now);
  let n = 0;
  for (const e of entries) {
    if (e.kind === "due_reminder") continue;
    if (e.status !== "sent" && e.status !== "delivered" && e.status !== "acked") continue;
    if (beijingDay(e.sentAt ?? e.createdAt) === day) n++;
  }
  return n;
}

function pickChannel(
  card: RuntimeDeviceCardView,
  entry: Pick<DeliveryEntry, "kind" | "urgency">,
  opts: { quietNow: boolean; audioPrivate: boolean; ambientEffective: boolean },
): DeliveryChannel | null {
  const chs = card.deliveryChannels as DeliveryChannel[];
  if (!chs.length) return null;
  if (opts.ambientEffective && chs.includes("hud_line")) return "hud_line";
  if (card.category === "glasses") {
    return chs.includes("hud_line") ? "hud_line" : chs[0];
  }
  if (card.category === "wearable") {
    return chs.includes("vibrate") ? "vibrate" : chs[0];
  }
  if (card.category === "phone") {
    if (entry.kind === "due_reminder" && chs.includes("notification")) return "notification";
    if (opts.audioPrivate && !opts.quietNow && chs.includes("voice")) return "voice";
    if (chs.includes("notification")) return "notification";
    return chs[0];
  }
  if (opts.quietNow) {
    if (chs.includes("bubble")) return "bubble";
    if (chs.includes("card")) return "card";
    return chs[0];
  }
  if (entry.kind === "due_reminder" && chs.includes("voice")) return "voice";
  if (chs.includes("bubble")) return "bubble";
  return chs[0];
}

export function planDeliveryRoute(
  entry: Pick<DeliveryEntry, "kind" | "urgency" | "expiresAt" | "ambientRequested">,
  ctx: RouteContext,
): DeliveryRoutePlan {
  if (ctx.now >= entry.expiresAt) {
    return { action: "drop_expired", ambientEffective: false, reason: "已过有效时间，不再打扰" };
  }

  const ambientAllowed = canEnableAmbientMode(ctx.cards);
  const ambientEffective = entry.ambientRequested === true && ambientAllowed;

  if (ctx.privacyOn) {
    if (entry.kind !== "due_reminder") {
      return { action: "blocked_privacy", ambientEffective: false, reason: "隐私模式已开启，暂停外发与非到点打扰" };
    }
    const pc = ctx.cards.find((c) => c.id === "pc.local" && c.state === "online");
    if (pc && (ctx.activeDevice === "电脑" || ctx.activeDevice === "电脑+手机")) {
      return {
        action: "send_now",
        targetDevice: pc.id,
        targetChannel: "bubble",
        ambientEffective: false,
        reason: "隐私模式下到点提醒只走本机桌面气泡，不外推手机",
      };
    }
    return { action: "wait_device", ambientEffective: false, reason: "隐私模式下不外推手机，待回到电脑前补送" };
  }

  if (entry.kind !== "due_reminder") {
    if (entry.urgency !== "high" && ctx.quietNow && !ambientEffective) {
      return { action: "defer_brief", ambientEffective: false, reason: "此刻场合/处境需安静，攒进下一次小结" };
    }
    if (entry.urgency !== "high" && ctx.todayNonUrgentCount >= ctx.dailyNonUrgentCap) {
      return {
        action: "suppress_cap",
        ambientEffective: false,
        reason: `今日非紧急打扰已达上限（${ctx.todayNonUrgentCount}/${ctx.dailyNonUrgentCap}），攒进小结`,
      };
    }
  }

  const findCard = (cat: DeviceCard["category"], acceptStandby = false): RuntimeDeviceCardView | undefined =>
    ctx.cards.find((c) => c.category === cat && c.deliveryChannels.length > 0 && (c.state === "online" || (acceptStandby && c.state === "standby")));

  const pc = findCard("pc");
  const phoneOnline = findCard("phone", false);
  const phoneAny = findCard("phone", entry.kind === "due_reminder");
  const glasses = findCard("glasses");
  const wearable = findCard("wearable");

  const order: (RuntimeDeviceCardView | undefined)[] = [];
  if (ambientEffective && glasses) {
    order.push(glasses, phoneAny, pc);
  } else if (ctx.activeDevice === "手机") {
    order.push(phoneOnline, glasses, wearable, phoneAny, pc);
  } else if (ctx.activeDevice === "电脑") {
    order.push(pc, glasses, phoneOnline, wearable, phoneAny);
  } else if (ctx.activeDevice === "电脑+手机") {
    order.push(entry.kind === "due_reminder" ? phoneOnline : pc, pc, phoneOnline, glasses, wearable, phoneAny);
  } else {
    order.push(glasses, phoneOnline, wearable, phoneAny);
    if (entry.kind === "due_reminder" && !phoneAny) order.push(pc);
  }

  for (const candidate of order) {
    if (!candidate) continue;
    if (candidate.category === "pc" && ctx.activeDevice === "unknown" && entry.kind !== "due_reminder") continue;
    const ch = pickChannel(candidate, entry, {
      quietNow: ctx.quietNow,
      audioPrivate: ctx.audioPrivate,
      ambientEffective,
    });
    if (!ch) continue;
    const suffix = entry.ambientRequested && !ambientEffective ? "（无支持无感档的穿戴设备在线，已降回常规递话）" : "";
    return {
      action: "send_now",
      targetDevice: candidate.id,
      targetChannel: ch,
      ambientEffective,
      reason: `此刻设备=${ctx.activeDevice} → 选「${candidate.name}」(${ch})${suffix}`,
    };
  }

  return {
    action: "wait_device",
    ambientEffective: false,
    reason: "当前没有可送达的在线设备，已落盘保留待下次出现第一时间补送",
  };
}

export function liveRouteContext(now = Date.now()): RouteContext {
  const snap = readNowSnapshot(now);
  const bt = phoneBluetoothView(now, snap.privacyOn);
  const quietNow =
    snap.situation?.verdict === "quiet" ||
    snap.situation?.verdict === "hold" ||
    snap.scene?.scene === "开会" ||
    snap.scene?.scene === "上课" ||
    snap.scene?.scene === "考试";
  return {
    now,
    privacyOn: snap.privacyOn,
    activeDevice: snap.activeDevice,
    quietNow,
    audioPrivate: bt.audioPrivate && bt.routeVerified,
    todayNonUrgentCount: countTodayNonUrgent(load().entries, now),
    dailyNonUrgentCap: DEFAULT_DAILY_NON_URGENT_CAP,
    cards: inspectAllDeviceCards(now),
  };
}

export function enqueueDelivery(
  input: DeliveryItemInput,
  now = Date.now(),
): { created: boolean; entry: DeliveryEntry } {
  const id = String(input.id || "").trim();
  if (!id) throw new Error("递话条目 id 不能为空");
  const data = load();
  const existing = data.entries.find((e) => e.id === id);
  if (existing) return { created: false, entry: existing };

  const entry: DeliveryEntry = {
    id,
    ...(input.ticketId ? { ticketId: input.ticketId } : {}),
    kind: input.kind,
    urgency: input.urgency ?? (input.kind === "due_reminder" ? "high" : "normal"),
    title: String(input.title || "桌宠").trim().slice(0, 60),
    text: String(input.text || "").trim().slice(0, 400),
    replyMode: input.replyMode ?? "none",
    ...(input.ambientRequested ? { ambientRequested: true } : {}),
    createdAt: now,
    expiresAt: Number.isFinite(input.expiresAt) ? Number(input.expiresAt) : now + DEFAULT_TTL_MS,
    status: "queued",
    attempts: 0,
  };
  data.entries.push(entry);
  if (data.entries.length > MAX_OUTBOX_KEEP) data.entries = data.entries.slice(-MAX_OUTBOX_KEEP);
  save(data);
  return { created: true, entry };
}

export function markDeliverySent(
  id: string,
  targetDevice: string,
  targetChannel: DeliveryChannel,
  reason = "",
  now = Date.now(),
): DeliveryEntry | null {
  const data = load();
  const entry = data.entries.find((e) => e.id === id);
  if (!entry) return null;
  entry.status = "sent";
  entry.targetDevice = targetDevice;
  entry.targetChannel = targetChannel;
  entry.sentAt = now;
  entry.attempts += 1;
  if (reason) entry.reason = reason.slice(0, 120);
  save(data);
  return entry;
}

export function markDeliveryReceipt(
  id: string,
  note = "",
  now = Date.now(),
): DeliveryEntry | null {
  const data = load();
  const entry = data.entries.find((e) => e.id === id);
  if (!entry) return null;
  entry.status = "delivered";
  entry.deliveredAt = now;
  if (note) entry.receiptNote = note.slice(0, 80);
  save(data);
  if (entry.ticketId) {
    try {
      logProof(entry.ticketId, {
        step: "他接了",
        at: now,
        kind: "提醒送到",
        line: `递话已送达「${entry.targetDevice || "设备"}」${note ? `（${note}）` : ""}`,
        ref: entry.id,
      });
    } catch {  }
  }
  return entry;
}

export function markDeliveryDeferred(id: string, status: "deferred_brief" | "suppressed", reason: string): DeliveryEntry | null {
  const data = load();
  const entry = data.entries.find((e) => e.id === id);
  if (!entry) return null;
  entry.status = status;
  entry.reason = reason.slice(0, 120);
  save(data);
  return entry;
}

export function expireStaleDeliveries(now = Date.now()): number {
  const data = load();
  let n = 0;
  for (const e of data.entries) {
    if ((e.status === "queued" || e.status === "deferred_brief") && now >= e.expiresAt) {
      e.status = "expired";
      e.reason = "已过有效时间";
      n++;
    }
  }
  if (n) save(data);
  return n;
}

export function pendingCatchupDeliveries(now = Date.now()): { entry: DeliveryEntry; lateMin: number; lateText: string }[] {
  expireStaleDeliveries(now);
  const data = load();
  const out: { entry: DeliveryEntry; lateMin: number; lateText: string }[] = [];
  for (const e of data.entries) {
    if (e.status !== "queued") continue;
    const lateMin = Math.max(0, Math.round((now - e.createdAt) / 60_000));
    const lateText = lateMin >= 60
      ? `迟了 ${Math.floor(lateMin / 60)} 小时 ${lateMin % 60} 分钟`
      : lateMin > 0
        ? `迟了 ${lateMin} 分钟`
        : "刚到";
    out.push({ entry: e, lateMin, lateText });
  }
  return out;
}

export function listOutboxEntries(): DeliveryEntry[] {
  return [...load().entries];
}

export function normalizeDeliveryText(s: string): string {
  return String(s || "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[：:；;，,。.！!？?]/g, "")
    .toLowerCase()
    .slice(0, 160);
}

export function hasRecentSentDelivery(id: string, windowMs: number, now = Date.now()): boolean {
  const cleanId = String(id || "").trim();
  if (!cleanId || windowMs <= 0) return false;
  const entry = load().entries.find((e) => e.id === cleanId);
  if (!entry) return false;
  if (entry.status !== "sent" && entry.status !== "delivered" && entry.status !== "acked") return false;
  const at = entry.sentAt ?? entry.createdAt;
  const age = now - at;
  return age >= 0 && age < windowMs;
}

export function hasRecentSimilarDelivery(opts: {
  targetDevice?: string;
  title?: string;
  text: string;
  windowMs: number;
  crossTitleWindowMs?: number;
  now?: number;
}): boolean {
  const now = opts.now ?? Date.now();
  const normText = normalizeDeliveryText(opts.text);
  if (!normText || opts.windowMs <= 0) return false;
  const normTitle = normalizeDeliveryText(opts.title ?? "");
  const crossMs = opts.crossTitleWindowMs ?? 0;

  for (const e of load().entries) {
    if (e.status !== "sent" && e.status !== "delivered" && e.status !== "acked") continue;
    if (opts.targetDevice && e.targetDevice !== opts.targetDevice) continue;
    const age = now - (e.sentAt ?? e.createdAt);
    if (age < 0 || age >= Math.max(opts.windowMs, crossMs)) continue;
    const eText = normalizeDeliveryText(e.text);
    if (eText !== normText) continue;
    if (age < opts.windowMs && normalizeDeliveryText(e.title) === normTitle) return true;
    if (crossMs > 0 && normText.length >= 12 && age < crossMs) return true;
  }
  return false;
}

export interface PcBubbleDispatchInput {
  id: string;
  kind: DeliveryKind;
  urgency?: DeliveryUrgency;
  title: string;
  text: string;
  dedupWindowMs?: number;
  routeCtx?: RouteContext;
  now?: number;
  deliver: (text: string) => void;
}

export interface PcBubbleDispatchResult {
  sent: boolean;
  action: DeliveryRoutePlan["action"] | "dedup_recent";
  reason: string;
}

export function dispatchPcDesktopBubble(input: PcBubbleDispatchInput): PcBubbleDispatchResult {
  const now = input.now ?? Date.now();
  const cleanText = String(input.text || "").trim();
  if (!cleanText) return { sent: false, action: "suppress_cap", reason: "空内容跳过" };

  const dedupMs = input.dedupWindowMs ?? 15 * 60_000;
  const sig = `${input.kind}:${cleanText.replace(/\s+/g, " ").slice(0, 120)}`;
  const prevAt = recentPcBubbleBySig.get(sig);
  if (prevAt !== undefined && now - prevAt < dedupMs) {
    return { sent: false, action: "dedup_recent", reason: "冷却期内重复气泡已去重" };
  }
  if (recentPcBubbleBySig.size > 160) {
    for (const [k, ts] of recentPcBubbleBySig.entries()) {
      if (now - ts >= Math.max(dedupMs, 30 * 60_000)) recentPcBubbleBySig.delete(k);
    }
  }

  const { created, entry } = enqueueDelivery({
    id: input.id,
    kind: input.kind,
    urgency: input.urgency,
    title: input.title,
    text: cleanText,
  }, now);
  if (!created && (entry.status === "sent" || entry.status === "delivered" || entry.status === "acked")) {
    return { sent: false, action: "dedup_recent", reason: "发件箱已有同 id 递话记录" };
  }

  const ctx = input.routeCtx ?? liveRouteContext(now);
  const plan = planDeliveryRoute(entry, ctx);
  const allowLocalFallback = input.kind === "due_reminder" && plan.action === "wait_device";
  if (plan.action !== "send_now" && !allowLocalFallback) {
    if (plan.action === "defer_brief") markDeliveryDeferred(entry.id, "deferred_brief", plan.reason);
    else if (plan.action === "suppress_cap" || plan.action === "blocked_privacy") markDeliveryDeferred(entry.id, "suppressed", plan.reason);
    return { sent: false, action: plan.action, reason: plan.reason };
  }

  recentPcBubbleBySig.set(sig, now);
  markDeliverySent(entry.id, "pc.local", "bubble", allowLocalFallback ? "桌面端到点提醒直出兜底" : plan.reason, now);
  input.deliver(cleanText);
  markDeliveryReceipt(entry.id, "pc_bubble_shown", now);
  return { sent: true, action: "send_now", reason: plan.reason };
}

export function outboxSummaryView(now = Date.now()): {
  queued: number;
  sent: number;
  delivered: number;
  deferred: number;
  expired: number;
  todayNonUrgent: number;
  recent: RuntimeOutboxEntryView[];
} {
  expireStaleDeliveries(now);
  const entries = load().entries;
  let queued = 0, sent = 0, delivered = 0, deferred = 0, expired = 0;
  for (const e of entries) {
    if (e.status === "queued") queued++;
    else if (e.status === "sent") sent++;
    else if (e.status === "delivered" || e.status === "acked") delivered++;
    else if (e.status === "deferred_brief") deferred++;
    else if (e.status === "expired") expired++;
  }
  const recent: RuntimeOutboxEntryView[] = entries.slice(-12).reverse().map((e) => ({
    id: e.id,
    kind: e.kind,
    title: e.title,
    status: e.status,
    ...(e.targetDevice ? { targetDevice: e.targetDevice } : {}),
    ...(e.targetChannel ? { targetChannel: e.targetChannel } : {}),
    createdAt: e.createdAt,
    ...(e.deliveredAt ? { deliveredAt: e.deliveredAt } : {}),
    ...(e.reason ? { reason: e.reason } : {}),
  }));
  return {
    queued,
    sent,
    delivered,
    deferred,
    expired,
    todayNonUrgent: countTodayNonUrgent(entries, now),
    recent,
  };
}
