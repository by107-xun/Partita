import type { ActCap, ReadCap } from "./vocab";

export interface ActiveActionSession {
  domainId: string;
  cap?: ReadCap | ActCap;
  goal: string;
  targetApp?: string;
  status: "running" | "interrupted" | "done";
  startedAt: number;
  updatedAt: number;
  interruptedAt?: number;
  habitId?: string;
}

const DEFAULT_TTL_MS = 3 * 60_000;
const NEGATIVE_FEEDBACK_WINDOW_MS = 25_000;

let currentSession: ActiveActionSession | null = null;

export function noteActionSession(params: {
  domainId: string;
  cap?: ReadCap | ActCap;
  goal: string;
  targetApp?: string;
  status?: "running" | "interrupted" | "done";
  habitId?: string;
  now?: number;
}): ActiveActionSession {
  const now = params.now ?? Date.now();
  currentSession = {
    domainId: params.domainId,
    ...(params.cap ? { cap: params.cap } : {}),
    goal: params.goal.trim().slice(0, 180),
    ...(params.targetApp ? { targetApp: params.targetApp.trim().slice(0, 64) } : {}),
    status: params.status ?? "done",
    startedAt: now,
    updatedAt: now,
    ...(params.habitId ? { habitId: params.habitId } : {}),
  };
  return currentSession;
}

export function updateActionSessionStatus(
  status: "running" | "interrupted" | "done",
  now = Date.now(),
): void {
  if (!currentSession) return;
  currentSession = {
    ...currentSession,
    status,
    updatedAt: now,
    ...(status === "interrupted" ? { interruptedAt: now } : {}),
  };
}

export function getActiveActionSession(now = Date.now(), ttlMs = DEFAULT_TTL_MS): ActiveActionSession | null {
  if (!currentSession) return null;
  if (now - currentSession.updatedAt > ttlMs) {
    currentSession = null;
    return null;
  }
  return currentSession;
}

export function recentHabitIdForFeedback(now = Date.now()): string | null {
  if (!currentSession?.habitId) return null;
  if (now - currentSession.updatedAt > NEGATIVE_FEEDBACK_WINDOW_MS) return null;
  return currentSession.habitId;
}

export function wasRecentlyInterrupted(now = Date.now(), windowMs = 15_000): boolean {
  if (!currentSession?.interruptedAt) return false;
  return now - currentSession.interruptedAt <= windowMs;
}

export function formatActionSessionHint(now = Date.now()): string {
  const s = getActiveActionSession(now);
  if (!s) return "";
  const statusLabel = s.status === "running" ? "正在执行" : s.status === "interrupted" ? "刚刚被打断" : "刚刚执行";
  const appPart = s.targetApp ? `（应用：${s.targetApp}）` : "";
  return `最近操控[${s.domainId}]${statusLabel}：「${s.goal.slice(0, 100)}」${appPart}`;
}

export function parseRelativeSessionFollowUp(
  rawText: string,
  now = Date.now(),
): { domainId: "pc.volume" | "pc.brightness" | "avatar.scale" | "pet.activity"; direction: "up" | "down" } | null {
  const s = getActiveActionSession(now, 60_000);
  if (!s) return null;
  if (
    s.domainId !== "pc.volume"
    && s.domainId !== "pc.brightness"
    && s.domainId !== "avatar.scale"
    && s.domainId !== "pet.activity"
  ) {
    return null;
  }
  const t = String(rawText || "").trim().replace(/[。！!~～\s]+$/g, "");
  if (!t || t.length > 10) return null;
  if (/^(?:再|还|稍微|往?上)?(?:调)?(?:大|高|亮|响|多|活泼)(?:一?点|些|一些)?(?:吧|呗|嘛|呀)?$/.test(t)) {
    if (/亮/.test(t) && s.domainId !== "pc.brightness") return null;
    if (/响/.test(t) && s.domainId !== "pc.volume") return null;
    if (/活泼/.test(t) && s.domainId !== "pet.activity") return null;
    return { domainId: s.domainId, direction: "up" };
  }
  if (/^(?:再|还|稍微|往?下)?(?:调)?(?:小|低|暗|轻|少|安静)(?:一?点|些|一些)?(?:吧|呗|嘛|呀)?$/.test(t)) {
    if (/暗/.test(t) && s.domainId !== "pc.brightness") return null;
    if (/轻/.test(t) && s.domainId !== "pc.volume") return null;
    if (/安静/.test(t) && s.domainId !== "pet.activity") return null;
    return { domainId: s.domainId, direction: "down" };
  }
  return null;
}

export function clearActionSessionForTest(): void {
  currentSession = null;
}
