import fs from "node:fs";
import type {
  TimezoneChangeAlert,
  TimezoneDeviceEntry,
  TimezoneMode,
  TimezoneStateView,
} from "../shared/protocol";
import { HOST_OFFSET_MIN_AT_BOOT, HOST_TZ_AT_BOOT } from "./hostTz";
import { dataPath } from "./paths";

export const DEVICE_OFFLINE_GRACE_MS = 2 * 60_000;

export interface LastMobileTz {
  tz: string;
  kind: "phone" | "watch";
}

interface PersistedTimezoneConfig {
  mode: TimezoneMode;
  manualTz: string;
  knownDeviceTzs: Record<string, string>;
  lastMobile?: LastMobileTz;
}

const validTzCache = new Set<string>();

export function isValidIanaTz(tz: string): boolean {
  const s = String(tz || "").trim();
  if (!s || s.length > 64) return false;
  if (validTzCache.has(s)) return true;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: s }).format(0);
    validTzCache.add(s);
    return true;
  } catch {
    return false;
  }
}

export function formatUtcOffsetMin(offsetMin: number): string {
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(Math.round(offsetMin));
  const h = String(Math.floor(abs / 60)).padStart(2, "0");
  const m = String(abs % 60).padStart(2, "0");
  return `UTC${sign}${h}:${m}`;
}

const offsetFmtCache = new Map<string, Intl.DateTimeFormat>();

export function tzOffsetMinAt(tz: string, atMs = Date.now()): number {
  if (!isValidIanaTz(tz)) return 0;
  let fmt = offsetFmtCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    offsetFmtCache.set(tz, fmt);
  }
  const parts = fmt.formatToParts(new Date(atMs));
  let y = 0, mo = 0, da = 0, h = 0, mi = 0, se = 0;
  for (const p of parts) {
    const v = Number(p.value);
    if (p.type === "year") y = v;
    else if (p.type === "month") mo = v;
    else if (p.type === "day") da = v;
    else if (p.type === "hour") h = v === 24 ? 0 : v;
    else if (p.type === "minute") mi = v;
    else if (p.type === "second") se = v;
  }
  const asUtcMs = Date.UTC(y, mo - 1, da, h, mi, se);
  return Math.round((asUtcMs - Math.floor(atMs / 1000) * 1000) / 60_000);
}

export function formatTzLabel(tz: string, atMs = Date.now()): string {
  return `${tz} (${formatUtcOffsetMin(tzOffsetMinAt(tz, atMs))})`;
}

export interface AutoTzDecision {
  tz: string;
  offsetMin: number;
  reason: string;
  decidedBy: "pc_default" | "last_mobile" | "phone_pair" | "majority" | "tie_break";
}

export function resolveAutoTimezone(
  devices: readonly TimezoneDeviceEntry[],
  now = Date.now(),
  lastMobile?: LastMobileTz,
): AutoTzDecision {
  const valid = devices.filter(
    (d) =>
      isValidIanaTz(d.tz) &&
      (d.kind === "pc" || d.online || now - d.updatedAt <= DEVICE_OFFLINE_GRACE_MS),
  );
  const pc = valid.find((d) => d.kind === "pc") ?? {
    id: "pc",
    kind: "pc" as const,
    name: "本机电脑",
    tz: isValidIanaTz(HOST_TZ_AT_BOOT) ? HOST_TZ_AT_BOOT : "Asia/Shanghai",
    offsetMin: HOST_OFFSET_MIN_AT_BOOT,
    online: true,
    updatedAt: now,
  };
  const external = valid.filter((d) => d.kind !== "pc");

  if (external.length === 0 && lastMobile && isValidIanaTz(lastMobile.tz)) {
    return {
      tz: lastMobile.tz,
      offsetMin: tzOffsetMinAt(lastMobile.tz, now),
      reason: `手机 / 手表暂时都没连上，沿用上次${lastMobile.kind === "watch" ? "手表" : "手机"}报的时区（${lastMobile.tz}）`,
      decidedBy: "last_mobile",
    };
  }

  if (external.length === 0) {
    return {
      tz: pc.tz,
      offsetMin: tzOffsetMinAt(pc.tz, now),
      reason: `默认按本机电脑时区（${pc.tz}）`,
      decidedBy: "pc_default",
    };
  }

  if (external.length === 1 && external[0].kind === "phone") {
    const phone = external[0];
    return {
      tz: phone.tz,
      offsetMin: tzOffsetMinAt(phone.tz, now),
      reason: `仅手机与电脑接入，按手机「${phone.name}」时区（${phone.tz}）`,
      decidedBy: "phone_pair",
    };
  }

  const participants = [pc, ...external];
  const buckets = new Map<
    string,
    { tz: string; count: number; hasPhone: boolean; hasWatch: boolean; hasPc: boolean; names: string[] }
  >();
  for (const d of participants) {
    const cur = buckets.get(d.tz) ?? {
      tz: d.tz,
      count: 0,
      hasPhone: false,
      hasWatch: false,
      hasPc: false,
      names: [],
    };
    cur.count += 1;
    if (d.kind === "phone") cur.hasPhone = true;
    if (d.kind === "watch") cur.hasWatch = true;
    if (d.kind === "pc") cur.hasPc = true;
    cur.names.push(d.name);
    buckets.set(d.tz, cur);
  }

  const ranked = [...buckets.values()].sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    if (a.hasPhone !== b.hasPhone) return a.hasPhone ? -1 : 1;
    if (a.hasWatch !== b.hasWatch) return a.hasWatch ? -1 : 1;
    if (a.hasPc !== b.hasPc) return a.hasPc ? -1 : 1;
    return a.tz.localeCompare(b.tz);
  });

  const winner = ranked[0];
  const runnerUp = ranked[1];
  const isStrictMajority = !runnerUp || winner.count > runnerUp.count;

  if (isStrictMajority) {
    return {
      tz: winner.tz,
      offsetMin: tzOffsetMinAt(winner.tz, now),
      reason: `按接入设备多数表决（${winner.count}/${participants.length} 台：${winner.names.join("、")}）`,
      decidedBy: "majority",
    };
  }

  const tieWinnerKind = winner.hasPhone ? "手机" : winner.hasWatch ? "手表" : "电脑";
  return {
    tz: winner.tz,
    offsetMin: tzOffsetMinAt(winner.tz, now),
    reason: `接入设备票数持平（${winner.count}/${participants.length}），优先采用含${tieWinnerKind}的时区（${winner.tz}）`,
    decidedBy: "tie_break",
  };
}

const KIND_LABEL: Record<TimezoneDeviceEntry["kind"], string> = {
  pc: "电脑",
  phone: "手机",
  watch: "手表",
};

let initialized = false;
let configFilePath: string | null = null;
let config: PersistedTimezoneConfig = {
  mode: "auto",
  manualTz: "",
  knownDeviceTzs: {},
};
let deviceMap = new Map<string, TimezoneDeviceEntry>();
let activeTz = isValidIanaTz(process.env.TZ || "") ? String(process.env.TZ) : "Asia/Shanghai";
let activeReason = "默认时区";
let changeAlert: TimezoneChangeAlert | null = null;
const listeners = new Set<(view: TimezoneStateView) => void>();
const offlineTimers = new Map<string, ReturnType<typeof setTimeout>>();

function cfgPath(): string {
  return configFilePath ?? dataPath("timezone-config.json");
}

function loadConfig(): PersistedTimezoneConfig {
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath(), "utf8")) as Partial<PersistedTimezoneConfig>;
    const mode: TimezoneMode = raw.mode === "manual" ? "manual" : "auto";
    const manualTz = typeof raw.manualTz === "string" && isValidIanaTz(raw.manualTz) ? raw.manualTz : "";
    const known: Record<string, string> = {};
    if (raw.knownDeviceTzs && typeof raw.knownDeviceTzs === "object") {
      for (const [k, v] of Object.entries(raw.knownDeviceTzs)) {
        if (typeof v === "string" && isValidIanaTz(v)) known[k] = v;
      }
    }
    let lastMobile: LastMobileTz | undefined;
    const lm = raw.lastMobile as Partial<LastMobileTz> | undefined;
    if (lm && typeof lm.tz === "string" && isValidIanaTz(lm.tz)) {
      lastMobile = { tz: lm.tz, kind: lm.kind === "watch" ? "watch" : "phone" };
    } else {
      const mobileTzs = new Set(Object.entries(known).filter(([k]) => k !== "pc").map(([, v]) => v));
      if (mobileTzs.size === 1) lastMobile = { tz: [...mobileTzs][0], kind: "phone" };
    }
    return { mode: mode === "manual" && manualTz ? "manual" : "auto", manualTz, knownDeviceTzs: known, ...(lastMobile ? { lastMobile } : {}) };
  } catch {
    return { mode: "auto", manualTz: "", knownDeviceTzs: {} };
  }
}

function saveConfig(): void {
  try {
    fs.writeFileSync(cfgPath(), JSON.stringify(config, null, 2), "utf8");
  } catch {
  }
}

function listDevicesForView(now = Date.now()): TimezoneDeviceEntry[] {
  const out: TimezoneDeviceEntry[] = [];
  for (const d of deviceMap.values()) {
    if (d.kind === "pc" || d.online || now - d.updatedAt <= DEVICE_OFFLINE_GRACE_MS) {
      out.push({ ...d });
    }
  }
  const order = { pc: 0, phone: 1, watch: 2 };
  return out.sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name));
}

function recompute(now = Date.now()): boolean {
  const prevTz = activeTz;
  if (config.mode === "manual" && isValidIanaTz(config.manualTz)) {
    activeTz = config.manualTz;
    activeReason = `用户手动选定（${config.manualTz}）`;
  } else {
    const res = resolveAutoTimezone(listDevicesForView(now), now, config.lastMobile);
    activeTz = res.tz;
    activeReason = res.reason;
  }
  if (initialized) {
    process.env.TZ = activeTz;
  }
  return activeTz !== prevTz;
}

function notifyListeners(now = Date.now()): TimezoneStateView {
  const view = getTimezoneState(now);
  for (const fn of listeners) {
    try { fn(view); } catch {  }
  }
  return view;
}

export function onTimezoneChanged(fn: (view: TimezoneStateView) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function getAppTimeZone(): string {
  return activeTz;
}

export function getAppOffsetMin(atMs = Date.now()): number {
  return tzOffsetMinAt(activeTz, atMs);
}

export function getTimezoneState(now = Date.now()): TimezoneStateView {
  const offsetMin = tzOffsetMinAt(activeTz, now);
  return {
    mode: config.mode,
    manualTz: config.manualTz,
    effectiveTz: activeTz,
    effectiveOffsetMin: offsetMin,
    effectiveLabel: `${activeTz} (${formatUtcOffsetMin(offsetMin)})`,
    reason: activeReason,
    devices: listDevicesForView(now),
    changeAlert: changeAlert ? { ...changeAlert } : null,
  };
}

export function initTimezone(opts?: {
  configPath?: string;
  hostTz?: string;
  hostOffsetMin?: number;
  now?: number;
}): TimezoneStateView {
  const now = opts?.now ?? Date.now();
  if (opts?.configPath !== undefined) configFilePath = opts.configPath;
  for (const t of offlineTimers.values()) clearTimeout(t);
  offlineTimers.clear();
  deviceMap.clear();
  changeAlert = null;
  initialized = true;

  config = loadConfig();
  const hostTz = isValidIanaTz(opts?.hostTz ?? HOST_TZ_AT_BOOT)
    ? (opts?.hostTz ?? HOST_TZ_AT_BOOT)
    : "Asia/Shanghai";
  const hostOffset = typeof opts?.hostOffsetMin === "number"
    ? opts.hostOffsetMin
    : tzOffsetMinAt(hostTz, now);

  deviceMap.set("pc", {
    id: "pc",
    kind: "pc",
    name: "本机电脑",
    tz: hostTz,
    offsetMin: hostOffset,
    online: true,
    updatedAt: now,
  });

  const prevPcTz = config.knownDeviceTzs.pc;
  if (prevPcTz && prevPcTz !== hostTz) {
    config.knownDeviceTzs.pc = hostTz;
    if (config.lastMobile) {
      console.log(`[时区] 电脑时区变了（${prevPcTz} → ${hostTz}），不再沿用手机 / 手表上次的 ${config.lastMobile.tz}`);
      delete config.lastMobile;
    }
    saveConfig();
    if (config.mode === "manual" && config.manualTz && hostTz !== config.manualTz) {
      const autoSug = resolveAutoTimezone(listDevicesForView(now), now);
      changeAlert = {
        id: `tz-${now}-pc`,
        deviceId: "pc",
        deviceKind: "pc",
        deviceName: "本机电脑",
        fromTz: prevPcTz,
        toTz: hostTz,
        toOffsetMin: hostOffset,
        suggestedTz: autoSug.tz,
        at: now,
        message: `检测到电脑系统时区从 ${prevPcTz} 变更为 ${hostTz}（当前手动锁定为 ${config.manualTz}）`,
      };
    }
  } else if (!prevPcTz) {
    config.knownDeviceTzs.pc = hostTz;
    saveConfig();
  }

  recompute(now);
  console.log(`[时区] 已初始化：${activeTz}（${formatUtcOffsetMin(tzOffsetMinAt(activeTz, now))}）· ${activeReason}`);
  if (changeAlert) console.log(`[时区] ⚠ ${changeAlert.message}`);
  return notifyListeners(now);
}

export function reportDeviceTimezone(
  input: {
    id: string;
    kind: "pc" | "phone" | "watch";
    name: string;
    tz?: string;
    tzOffsetMin?: number;
    online?: boolean;
  },
  now = Date.now(),
): { changed: boolean; alertCreated: boolean; view: TimezoneStateView } {
  const tz = String(input.tz || "").trim();
  if (!input.id || !isValidIanaTz(tz)) {
    return { changed: false, alertCreated: false, view: getTimezoneState(now) };
  }

  const timer = offlineTimers.get(input.id);
  if (timer) {
    clearTimeout(timer);
    offlineTimers.delete(input.id);
  }

  const offsetMin = typeof input.tzOffsetMin === "number" && Number.isFinite(input.tzOffsetMin)
    ? Math.round(input.tzOffsetMin)
    : tzOffsetMinAt(tz, now);

  deviceMap.set(input.id, {
    id: input.id,
    kind: input.kind,
    name: input.name || KIND_LABEL[input.kind],
    tz,
    offsetMin,
    online: input.online !== false,
    updatedAt: now,
  });

  let alertCreated = false;
  if (input.kind !== "pc" && config.lastMobile?.tz !== tz) {
    config.lastMobile = { tz, kind: input.kind };
    saveConfig();
  }
  const prevKnown = config.knownDeviceTzs[input.id];
  if (prevKnown && prevKnown !== tz) {
    config.knownDeviceTzs[input.id] = tz;
    saveConfig();
    if (config.mode === "manual" && config.manualTz && tz !== config.manualTz) {
      const autoSug = resolveAutoTimezone(listDevicesForView(now), now);
      const kindWord = KIND_LABEL[input.kind];
      changeAlert = {
        id: `tz-${now}-${input.id}`,
        deviceId: input.id,
        deviceKind: input.kind,
        deviceName: input.name || kindWord,
        fromTz: prevKnown,
        toTz: tz,
        toOffsetMin: offsetMin,
        suggestedTz: autoSug.tz,
        at: now,
        message: `检测到${kindWord}「${input.name || kindWord}」时区从 ${prevKnown} 变更为 ${tz}（当前手动锁定为 ${config.manualTz}）`,
      };
      alertCreated = true;
      console.log(`[时区] ⚠ ${changeAlert.message}`);
    }
  } else if (!prevKnown) {
    config.knownDeviceTzs[input.id] = tz;
    saveConfig();
  }

  const prevTz = activeTz;
  const changed = recompute(now);
  if (changed) {
    console.log(`[时区] 自动切换：${prevTz} → ${activeTz}（${activeReason}）`);
  }
  const view = notifyListeners(now);
  return { changed, alertCreated, view };
}

export function markDeviceTimezoneOffline(id: string, now = Date.now(), skipTimer = false): TimezoneStateView {
  const cur = deviceMap.get(id);
  if (!cur || cur.kind === "pc") return getTimezoneState(now);
  cur.online = false;
  cur.updatedAt = now;
  if (!skipTimer) {
    const old = offlineTimers.get(id);
    if (old) clearTimeout(old);
    const t = setTimeout(() => {
      offlineTimers.delete(id);
      const checkNow = Date.now();
      const d = deviceMap.get(id);
      if (d && !d.online && checkNow - d.updatedAt >= DEVICE_OFFLINE_GRACE_MS - 500) {
        const changed = recompute(checkNow);
        if (changed) console.log(`[时区] 设备「${d.name}」离线超时 → 切回 ${activeTz}（${activeReason}）`);
        notifyListeners(checkNow);
      }
    }, DEVICE_OFFLINE_GRACE_MS + 500);
    t.unref();
    offlineTimers.set(id, t);
  }
  return notifyListeners(now);
}

export function setTimezoneConfig(
  patch: { mode: TimezoneMode; tz?: string },
  now = Date.now(),
): TimezoneStateView {
  if (patch.mode === "manual") {
    const target = patch.tz && isValidIanaTz(patch.tz)
      ? patch.tz.trim()
      : (isValidIanaTz(config.manualTz) ? config.manualTz : activeTz);
    config.mode = "manual";
    config.manualTz = target;
    for (const d of deviceMap.values()) {
      if (isValidIanaTz(d.tz)) config.knownDeviceTzs[d.id] = d.tz;
    }
    changeAlert = null;
    saveConfig();
    recompute(now);
    console.log(`[时区] 用户手动锁定：${activeTz}（${formatUtcOffsetMin(tzOffsetMinAt(activeTz, now))}）`);
    return notifyListeners(now);
  }

  config.mode = "auto";
  changeAlert = null;
  saveConfig();
  recompute(now);
  console.log(`[时区] 切回自动判断：${activeTz}（${activeReason}）`);
  return notifyListeners(now);
}

export function dismissTimezoneAlert(alertId?: string, now = Date.now()): TimezoneStateView {
  if (!changeAlert) return getTimezoneState(now);
  if (!alertId || changeAlert.id === alertId) {
    changeAlert = null;
  }
  return notifyListeners(now);
}

export function applyExternalTimeZone(tz: string, reason: string, now = Date.now()): boolean {
  const s = String(tz || "").trim();
  if (!isValidIanaTz(s)) return false;
  const changed = s !== activeTz;
  activeTz = s;
  activeReason = reason;
  process.env.TZ = s;
  if (changed) notifyListeners(now);
  return changed;
}

export interface AppDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
}

const partsFmtCache = new Map<string, Intl.DateTimeFormat>();
const WEEKDAY_IDX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function partsFmt(tz: string): Intl.DateTimeFormat {
  let f = partsFmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      weekday: "short",
      hourCycle: "h23",
    });
    partsFmtCache.set(tz, f);
  }
  return f;
}

function resolveTz(tz?: string): string {
  if (tz && tz !== activeTz) return isValidIanaTz(tz) ? tz : activeTz;
  return activeTz;
}

export function appParts(ms: number = Date.now(), tz?: string): AppDateParts {
  const zone = resolveTz(tz);
  const out: AppDateParts = { year: 1970, month: 1, day: 1, hour: 0, minute: 0, second: 0, weekday: 4 };
  for (const p of partsFmt(zone).formatToParts(new Date(ms))) {
    switch (p.type) {
      case "year": out.year = Number(p.value); break;
      case "month": out.month = Number(p.value); break;
      case "day": out.day = Number(p.value); break;
      case "hour": out.hour = Number(p.value) % 24; break;
      case "minute": out.minute = Number(p.value); break;
      case "second": out.second = Number(p.value); break;
      case "weekday": out.weekday = WEEKDAY_IDX[p.value] ?? 0; break;
    }
  }
  return out;
}

const p2 = (n: number) => String(n).padStart(2, "0");

export function appDayKey(ms: number = Date.now(), tz?: string): string {
  const d = appParts(ms, tz);
  return `${d.year}-${p2(d.month)}-${p2(d.day)}`;
}

export function appCompactDayKey(ms: number = Date.now(), tz?: string): string {
  const d = appParts(ms, tz);
  return `${d.year}${p2(d.month)}${p2(d.day)}`;
}

export function appHm(ms: number = Date.now(), tz?: string): string {
  const d = appParts(ms, tz);
  return `${p2(d.hour)}:${p2(d.minute)}`;
}

export function appHms(ms: number = Date.now(), tz?: string): string {
  const d = appParts(ms, tz);
  return `${p2(d.hour)}:${p2(d.minute)}:${p2(d.second)}`;
}

export function appMd(ms: number = Date.now(), tz?: string): string {
  const d = appParts(ms, tz);
  return `${d.month}月${d.day}日`;
}

export function appMdHm(ms: number = Date.now(), tz?: string): string {
  const d = appParts(ms, tz);
  return `${d.month}月${d.day}日 ${p2(d.hour)}:${p2(d.minute)}`;
}

export function appWallToMs(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  tz?: string,
): number {
  const zone = resolveTz(tz);
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  let guess = asUtc - tzOffsetMinAt(zone, asUtc) * 60_000;
  for (let i = 0; i < 2; i++) {
    const next = asUtc - tzOffsetMinAt(zone, guess) * 60_000;
    if (next === guess) break;
    guess = next;
  }
  return guess;
}

export function appStartOfDay(ms: number = Date.now(), tz?: string): number {
  const d = appParts(ms, tz);
  return appWallToMs(d.year, d.month, d.day, 0, 0, 0, tz);
}

export function appTimeAt(ms: number, hour: number, minute = 0, tz?: string): number {
  const d = appParts(ms, tz);
  const dayShift = Math.floor(hour / 24);
  const h = hour - dayShift * 24;
  const base = new Date(Date.UTC(d.year, d.month - 1, d.day + dayShift));
  return appWallToMs(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), h, minute, 0, tz);
}

export function appAddDays(ms: number, n: number, tz?: string): number {
  const d = appParts(ms, tz);
  const base = new Date(Date.UTC(d.year, d.month - 1, d.day + n));
  return appWallToMs(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), 0, 0, 0, tz);
}

export function appDayDiff(aMs: number, bMs: number, tz?: string): number {
  const a = appParts(aMs, tz);
  const b = appParts(bMs, tz);
  return Math.round((Date.UTC(a.year, a.month - 1, a.day) - Date.UTC(b.year, b.month - 1, b.day)) / 86_400_000);
}

export function appDayKeyToMs(key: string, tz?: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || "").trim());
  if (!m) return NaN;
  return appWallToMs(Number(m[1]), Number(m[2]), Number(m[3]), 0, 0, 0, tz);
}

export function appWhenWord(due: number, now: number, tz?: string): string {
  const hm = appHm(due, tz);
  const diff = appDayDiff(due, now, tz);
  return diff === 0 ? hm : diff === 1 ? `明天 ${hm}` : diff === 2 ? `后天 ${hm}` : `${appMd(due, tz)} ${hm}`;
}

export function appAtDayKey(dayKey: string, hm = "00:00", tz?: string): number {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayKey || "").trim());
  const t = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(hm || "").trim());
  if (!d || !t) return NaN;
  const h = Number(t[1]), mi = Number(t[2]), s = Number(t[3] ?? 0);
  if (h > 23 || mi > 59 || s > 59) return NaN;
  return appWallToMs(Number(d[1]), Number(d[2]), Number(d[3]), h, mi, s, tz);
}

export function appWeekIndex(ms: number, tz?: string): number {
  const d = appParts(ms, tz);
  const dayNo = Math.round(Date.UTC(d.year, d.month - 1, d.day) / 86_400_000);
  return Math.floor((dayNo + 3) / 7);
}

export function appMdSlash(ms: number = Date.now(), tz?: string): string {
  const d = appParts(ms, tz);
  return `${d.month}/${d.day}`;
}

export function appIsoLocal(ms: number = Date.now(), tz?: string): string {
  const zone = resolveTz(tz);
  return `${appDayKey(ms, zone)}T${appHms(ms, zone)}${formatUtcOffsetMin(tzOffsetMinAt(zone, ms)).slice(3)}`;
}
