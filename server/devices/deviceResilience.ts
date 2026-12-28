export type DeviceHealthState = "unknown" | "online" | "degraded" | "offline";

export interface DeviceResilienceEntry {
  deviceKey: string;
  state: DeviceHealthState;
  consecutiveFails: number;
  consecutiveOk: number;
  lastOkAt: number;
  lastFailAt: number;
  lastOfflineAt: number;
  backoffUntil: number;
  lastError: string;
  suppressedCount: number;
  updatedAt: number;
}

export interface AutoActionGuardResult {
  suppress: boolean;
  reason?: string;
  retryAfterMs?: number;
  state: DeviceHealthState;
}

const BACKOFF_STEPS_MS = [60_000, 3 * 60_000, 10 * 60_000, 30 * 60_000] as const;
const OFFLINE_RECHECK_MS = 5 * 60_000;

const healthMap = new Map<string, DeviceResilienceEntry>();

function normalizeKey(deviceKey: string): string {
  return String(deviceKey || "").trim().toLowerCase();
}

function getOrInit(deviceKey: string, now: number): DeviceResilienceEntry {
  const key = normalizeKey(deviceKey);
  let e = healthMap.get(key);
  if (!e) {
    e = {
      deviceKey: deviceKey.trim(),
      state: "unknown",
      consecutiveFails: 0,
      consecutiveOk: 0,
      lastOkAt: 0,
      lastFailAt: 0,
      lastOfflineAt: 0,
      backoffUntil: 0,
      lastError: "",
      suppressedCount: 0,
      updatedAt: now,
    };
    healthMap.set(key, e);
  }
  return e;
}

export function recordDeviceSuccess(deviceKey: string, now = Date.now()): DeviceResilienceEntry {
  const e = getOrInit(deviceKey, now);
  e.state = "online";
  e.consecutiveFails = 0;
  e.consecutiveOk += 1;
  e.lastOkAt = now;
  e.backoffUntil = 0;
  e.lastError = "";
  e.updatedAt = now;
  return { ...e };
}

export function recordDeviceOffline(
  deviceKey: string,
  reason = "设备离线",
  now = Date.now(),
  recheckMs = OFFLINE_RECHECK_MS,
): DeviceResilienceEntry {
  const e = getOrInit(deviceKey, now);
  e.state = "offline";
  e.consecutiveOk = 0;
  e.lastOfflineAt = now;
  e.lastError = reason.slice(0, 160);
  e.backoffUntil = Math.max(e.backoffUntil, now + Math.max(15_000, recheckMs));
  e.updatedAt = now;
  return { ...e };
}

export function recordDeviceFailure(
  deviceKey: string,
  error: string,
  now = Date.now(),
): DeviceResilienceEntry {
  const e = getOrInit(deviceKey, now);
  e.consecutiveFails += 1;
  e.consecutiveOk = 0;
  e.lastFailAt = now;
  e.lastError = String(error || "执行失败").slice(0, 160);
  const stepIdx = Math.min(BACKOFF_STEPS_MS.length - 1, e.consecutiveFails - 1);
  e.backoffUntil = now + BACKOFF_STEPS_MS[stepIdx];
  e.state = e.consecutiveFails >= 3 ? "offline" : "degraded";
  e.updatedAt = now;
  return { ...e };
}

export function shouldSuppressAutoAction(
  deviceKey: string,
  now = Date.now(),
): AutoActionGuardResult {
  const e = healthMap.get(normalizeKey(deviceKey));
  if (!e) return { suppress: false, state: "unknown" };
  if (e.backoffUntil > now) {
    e.suppressedCount += 1;
    e.updatedAt = now;
    return {
      suppress: true,
      state: e.state,
      reason: e.lastError || (e.state === "offline" ? "设备离线冷却中" : "设备异常退避中"),
      retryAfterMs: e.backoffUntil - now,
    };
  }
  return { suppress: false, state: e.state };
}

export function getDeviceResilience(deviceKey: string): DeviceResilienceEntry | null {
  const e = healthMap.get(normalizeKey(deviceKey));
  return e ? { ...e } : null;
}

export function listDeviceResilienceSnapshot(now = Date.now()): Array<DeviceResilienceEntry & { inBackoff: boolean }> {
  return [...healthMap.values()]
    .map((e) => ({ ...e, inBackoff: e.backoffUntil > now }))
    .sort((a, b) => Number(b.inBackoff) - Number(a.inBackoff) || b.updatedAt - a.updatedAt);
}

export function _resetDeviceResilienceForTest(): void {
  healthMap.clear();
}
