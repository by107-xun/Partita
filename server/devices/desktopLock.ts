import { execFile } from "node:child_process";

export interface DesktopLockStatus {
  locked: boolean;
  reason: string;
  checkedAt: number;
}

const DEFAULT_TTL_MS = 4000;
const DEFAULT_TIMEOUT_MS = 2000;

let testOverride: boolean | null = null;
let cachedStatus: DesktopLockStatus | null = null;
let inflightProbe: Promise<DesktopLockStatus> | null = null;

export function _setDesktopLockedForTest(val: boolean | null): void {
  testOverride = val;
  cachedStatus = null;
  inflightProbe = null;
}

export function isDesktopProvablyActiveFromEnv(
  env: { envLastApp?: string; envIdleSec?: number; envUpdatedAt?: number },
  now = Date.now(),
): boolean {
  const app = String(env.envLastApp || "").trim().toLowerCase();
  if (!app || app === "lockapp.exe" || app === "logonui.exe") return false;
  if (!Number.isFinite(env.envUpdatedAt) || now - (env.envUpdatedAt ?? 0) > 6000) return false;
  return (env.envIdleSec ?? 999) < 5;
}

export function parseDesktopLockProbeOutput(stdout: string): { locked: boolean; reason: string } {
  const raw = String(stdout || "").trim();
  if (!raw) return { locked: false, reason: "probe_unknown" };

  if (/^"logonui\.exe",/im.test(raw)) {
    return { locked: true, reason: "logonui_process" };
  }
  if (/^(?:info|信息)\s*[:：]/im.test(raw) || (raw.includes(":") && !raw.startsWith('"') && !raw.startsWith("LOCKED:"))) {
    return { locked: false, reason: "desktop_active" };
  }

  const token = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).pop() || "";
  if (token === "LOCKED:LOGONUI_RUNNING") return { locked: true, reason: "logonui_process" };
  if (token === "LOCKED:INPUT_DESKTOP_NULL") return { locked: true, reason: "input_desktop_unavailable" };
  if (token === "LOCKED:DESKTOP_WINLOGON") return { locked: true, reason: "winlogon_desktop" };
  if (token === "LOCKED:DESKTOP_SCREENSAVER") return { locked: true, reason: "screensaver_desktop" };
  if (token.startsWith("LOCKED:")) return { locked: true, reason: token.slice(7).toLowerCase() || "locked" };
  if (token === "UNLOCKED") return { locked: false, reason: "desktop_active" };
  return { locked: false, reason: "probe_unknown" };
}

function probeWindowsLockAsync(timeoutMs: number): Promise<DesktopLockStatus> {
  return new Promise((resolve) => {
    execFile(
      "tasklist.exe",
      ["/FI", "IMAGENAME eq LogonUI.exe", "/NH", "/FO", "CSV"],
      { windowsHide: true, timeout: timeoutMs },
      (err, stdout) => {
        const now = Date.now();
        if (err && !String(stdout || "").trim()) {
          resolve({ locked: false, reason: "probe_error_failopen", checkedAt: now });
          return;
        }
        const parsed = parseDesktopLockProbeOutput(String(stdout || ""));
        resolve({ locked: parsed.locked, reason: parsed.reason, checkedAt: now });
      },
    );
  });
}

export async function detectDesktopLocked(opts?: {
  force?: boolean;
  ttlMs?: number;
  timeoutMs?: number;
  recentActiveDesktop?: boolean;
}): Promise<DesktopLockStatus> {
  const now = Date.now();
  if (testOverride !== null) {
    return {
      locked: testOverride,
      reason: testOverride ? "test_override_locked" : "test_override_unlocked",
      checkedAt: now,
    };
  }
  if (process.platform !== "win32") {
    return { locked: false, reason: "non_windows", checkedAt: now };
  }
  if (!opts?.force && opts?.recentActiveDesktop) {
    const res: DesktopLockStatus = { locked: false, reason: "recent_desktop_input", checkedAt: now };
    cachedStatus = res;
    return res;
  }
  const ttl = opts?.ttlMs ?? DEFAULT_TTL_MS;
  if (!opts?.force && cachedStatus && now - cachedStatus.checkedAt <= ttl) {
    return cachedStatus;
  }
  if (!opts?.force && inflightProbe) {
    return inflightProbe;
  }
  const p = probeWindowsLockAsync(opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS).then((res) => {
    cachedStatus = res;
    if (inflightProbe === p) inflightProbe = null;
    return res;
  });
  inflightProbe = p;
  return p;
}

export function lastKnownDesktopLocked(maxAgeMs = 15_000): boolean {
  if (testOverride !== null) return testOverride;
  if (!cachedStatus) return false;
  return Date.now() - cachedStatus.checkedAt <= maxAgeMs ? cachedStatus.locked : false;
}
