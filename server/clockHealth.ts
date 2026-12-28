import type { RuntimeClockHealth } from "../shared/protocol";
import { HOST_OFFSET_MIN_AT_BOOT, HOST_TZ_AT_BOOT } from "./env";
import { formatUtcOffsetMin, getAppOffsetMin, getAppTimeZone, onTimezoneChanged } from "./timezone";

const DEFAULT_ENDPOINTS = [
  { label: "baidu.com", url: "https://www.baidu.com/" },
  { label: "cloudflare.com", url: "https://www.cloudflare.com/" },
];

export const CLOCK_DRIFT_WARN_SEC = 30;
export const CLOCK_DRIFT_SKEW_GUARD_SEC = 120;

export function formatUtcOffset(offsetMin: number): string {
  return formatUtcOffsetMin(offsetMin);
}

export function buildClockHealth(input: {
  appTz: string;
  appOffsetMin: number;
  hostTz: string;
  hostOffsetMin: number;
  utcDriftSec: number | null;
  netSource?: string;
  checkedAt?: string;
}): RuntimeClockHealth {
  const tzMismatch = input.hostOffsetMin !== input.appOffsetMin;
  const drift = typeof input.utcDriftSec === "number" && Number.isFinite(input.utcDriftSec)
    ? Math.round(input.utcDriftSec)
    : null;
  const clockDrift = drift !== null && Math.abs(drift) >= CLOCK_DRIFT_WARN_SEC;

  let status: RuntimeClockHealth["status"] = "ok";
  const notes: string[] = [];

  if (clockDrift && drift !== null) {
    status = "clock_drift";
    const dir = drift > 0 ? "快" : "慢";
    const abs = Math.abs(drift);
    const span = abs >= 3600
      ? `${(abs / 3600).toFixed(1)} 小时`
      : abs >= 60 ? `${Math.round(abs / 60)} 分钟` : `${abs} 秒`;
    notes.push(`本机 UTC 时钟比网络时间${dir}约 ${span}，建议在 Windows 时间设置中点「立即同步」`);
  }
  if (tzMismatch) {
    if (status === "ok") status = "tz_mismatch";
    const diffHours = Math.round(((input.appOffsetMin - input.hostOffsetMin) / 60) * 10) / 10;
    notes.push(
      `电脑系统时区为 ${formatUtcOffset(input.hostOffsetMin)}（${input.hostTz}），` +
      `与当前生效时区 ${input.appTz}（${formatUtcOffset(input.appOffsetMin)}）相差 ${Math.abs(diffHours)} 小时；` +
      `大脑与控制台已统一按当前生效时区运行`,
    );
  }
  if (!notes.length) {
    notes.push(
      drift === null
        ? `时区正常（${input.appTz}，${formatUtcOffset(input.appOffsetMin)}）`
        : `时钟与时区正常（${input.appTz}，与网络基准偏差 ${drift >= 0 ? "+" : ""}${drift}s）`,
    );
  }

  return {
    appTz: input.appTz,
    appOffsetMin: input.appOffsetMin,
    hostTz: input.hostTz,
    hostOffsetMin: input.hostOffsetMin,
    tzMismatch,
    utcDriftSec: drift,
    ...(input.netSource ? { netSource: input.netSource } : {}),
    checkedAt: input.checkedAt ?? "",
    status,
    note: notes.join("；"),
  };
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<{ headers: { get(name: string): string | null } }>;

export async function probeUtcDriftSec(
  fetchImpl: FetchLike = fetch,
  endpoints: readonly { label: string; url: string }[] = DEFAULT_ENDPOINTS,
  nowFn: () => number = Date.now,
): Promise<{ driftSec: number; source: string } | null> {
  for (const ep of endpoints) {
    try {
      const t0 = nowFn();
      const resp = await fetchImpl(ep.url, { method: "HEAD", signal: AbortSignal.timeout(3000) });
      const t1 = nowFn();
      const rawDate = resp.headers.get("date");
      if (!rawDate) continue;
      const serverMs = Date.parse(rawDate);
      if (!Number.isFinite(serverMs)) continue;
      const localMidMs = (t0 + t1) / 2;
      const driftSec = Math.round((localMidMs - (serverMs + 500)) / 1000);
      return { driftSec, source: ep.label };
    } catch {
    }
  }
  return null;
}

let lastProbe: { driftSec: number; source: string; checkedAt: string } | null = null;
let cachedHealth: RuntimeClockHealth = rebuildHealth();
let probeTimer: ReturnType<typeof setInterval> | null = null;
let tzSubscribed = false;

function rebuildHealth(): RuntimeClockHealth {
  return buildClockHealth({
    appTz: getAppTimeZone(),
    appOffsetMin: getAppOffsetMin(),
    hostTz: HOST_TZ_AT_BOOT,
    hostOffsetMin: HOST_OFFSET_MIN_AT_BOOT,
    utcDriftSec: lastProbe ? lastProbe.driftSec : null,
    netSource: lastProbe?.source,
    checkedAt: lastProbe?.checkedAt,
  });
}

export function getClockHealth(): RuntimeClockHealth {
  cachedHealth = rebuildHealth();
  return cachedHealth;
}

export function isPcUtcDrifted(): boolean {
  return lastProbe !== null && Math.abs(lastProbe.driftSec) >= CLOCK_DRIFT_SKEW_GUARD_SEC;
}

export function startClockHealthMonitor(): void {
  if (!tzSubscribed) {
    tzSubscribed = true;
    onTimezoneChanged(() => {
      cachedHealth = rebuildHealth();
    });
  }
  cachedHealth = rebuildHealth();
  if (cachedHealth.tzMismatch) {
    console.log(`[时钟] ℹ ${cachedHealth.note}`);
  } else {
    console.log(`[时钟] 时区 ${cachedHealth.appTz}（${formatUtcOffset(cachedHealth.appOffsetMin)}）`);
  }

  const runProbe = async () => {
    const res = await probeUtcDriftSec();
    if (!res) return;
    const prevStatus = cachedHealth.status;
    lastProbe = { driftSec: res.driftSec, source: res.source, checkedAt: new Date().toISOString() };
    cachedHealth = rebuildHealth();
    if (cachedHealth.status === "clock_drift") {
      console.warn(`[时钟] ⚠ ${cachedHealth.note}（基准：${res.source}）`);
    } else if (prevStatus !== "ok" && cachedHealth.status === "ok") {
      console.log(`[时钟] ✅ ${cachedHealth.note}`);
    } else if (Math.abs(res.driftSec) >= 5) {
      console.log(`[时钟] 网络 UTC 校对完成：偏差 ${res.driftSec >= 0 ? "+" : ""}${res.driftSec}s（基准：${res.source}）`);
    }
  };

  setTimeout(() => { void runProbe(); }, 1000).unref();
  if (!probeTimer) {
    probeTimer = setInterval(() => { void runProbe(); }, 60 * 60_000);
    probeTimer.unref();
  }
}
