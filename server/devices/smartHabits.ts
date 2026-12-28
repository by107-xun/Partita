import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";
import { appDayKey } from "../timezone";
import type { EnvironmentStateSnapshot, HourBucket, LightBand, SeatState } from "./envState";
import type { SmartDomain } from "./smartHome";

export const MIN_HABIT_DAYS = 3;
export const DEFAULT_MANUAL_OVERRIDE_MS = 15 * 60_000;
const PARTITA_ECHO_WINDOW_MS = 12_000;
const RAPID_ADJUST_COALESCE_MS = 10_000;
const MAX_HABIT_EVENTS = 800;
const KEEP_DAYS_MS = 60 * 86_400_000;
const DISMISS_COOLDOWN_MS = 60 * 86_400_000;

export type HabitPatternKey = "seated_dark" | "left_seat_off" | "arrived_home_on" | "evening_on" | "late_night_off";

export interface DeviceHabitEvent {
  at: number;
  dayKey: string;
  deviceKey: string;
  entityId: string;
  alias: string;
  domain: SmartDomain;
  action: string;
  params: Record<string, unknown>;
  env: {
    lightBand: LightBand;
    seated: SeatState;
    atHome: "at_home" | "away" | "unknown";
    hourBucket: HourBucket;
    arrivedHomeRecently: boolean;
  };
}

export interface HabitProposal {
  id: string;
  patternKey: HabitPatternKey;
  deviceKey: string;
  entityId: string;
  alias: string;
  domain: SmartDomain;
  action: string;
  params: Record<string, unknown>;
  daysCount: number;
  sampleCount: number;
  summary: string;
  suggestedSceneName: string;
  createdAt: number;
}

export interface ExistingSceneConditionLike {
  type: string;
  area?: string;
  op?: string;
  value?: number | string | boolean;
  forMinutes?: number;
  fromHHMM?: string;
  toHHMM?: string;
}

export interface ExistingSceneActionLike {
  deviceKey: string;
  entityId?: string;
  domain: string;
  service: string;
  customParams?: Record<string, unknown>;
}

export interface ExistingSceneLike {
  id?: string;
  name?: string;
  enabled?: boolean;
  triggerMode?: string;
  conditions?: readonly ExistingSceneConditionLike[];
  actions?: readonly ExistingSceneActionLike[];
}

interface HabitsStoreFile {
  version: 1;
  events: DeviceHabitEvent[];
  dismissed: Record<string, number>;
  promoted: Record<string, number>;
}

let fileOverride: string | null = null;
let existingScenesReader: (() => readonly ExistingSceneLike[]) | null = null;
const manualOverrideUntil = new Map<string, number>();
const manualOverrideSetAt = new Map<string, number>();
const partitaTriggeredAt = new Map<string, number>();

export function registerExistingScenesReader(reader: (() => readonly ExistingSceneLike[]) | null): void {
  existingScenesReader = reader;
}

function storePath(): string {
  return fileOverride ?? dataPath("smart-habits.json");
}

export function _setSmartHabitsFileForTest(p: string | null): void {
  fileOverride = p;
  manualOverrideUntil.clear();
  manualOverrideSetAt.clear();
  partitaTriggeredAt.clear();
}

function loadStore(now = Date.now()): HabitsStoreFile {
  const p = storePath();
  let st: HabitsStoreFile = { version: 1, events: [], dismissed: {}, promoted: {} };
  try {
    if (fs.existsSync(p)) {
      const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<HabitsStoreFile>;
      st = {
        version: 1,
        events: Array.isArray(raw.events) ? raw.events.filter((e) => e && now - e.at <= KEEP_DAYS_MS).slice(-MAX_HABIT_EVENTS) : [],
        dismissed: raw.dismissed && typeof raw.dismissed === "object" ? raw.dismissed : {},
        promoted: raw.promoted && typeof raw.promoted === "object" ? raw.promoted : {},
      };
    }
  } catch {  }
  return st;
}

function saveStore(st: HabitsStoreFile): void {
  const p = storePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(st, null, 2), "utf8");
  fs.renameSync(tmp, p);
}

export function markPartitaDeviceAction(entityId: string, now = Date.now()): void {
  if (!entityId) return;
  partitaTriggeredAt.set(entityId, now);
}

export function isPartitaEcho(entityId: string, now = Date.now()): boolean {
  const t = partitaTriggeredAt.get(entityId) ?? 0;
  return t > 0 && now - t <= PARTITA_ECHO_WINDOW_MS;
}

export function noteManualDeviceOverride(entityId: string, now = Date.now(), holdMs = DEFAULT_MANUAL_OVERRIDE_MS): void {
  if (!entityId) return;
  manualOverrideSetAt.set(entityId, now);
  manualOverrideUntil.set(entityId, now + Math.max(60_000, holdMs));
}

export function getManualOverrideSetAt(entityId: string): number {
  return manualOverrideSetAt.get(entityId) ?? 0;
}

export function isEntityManuallyOverridden(entityId: string, now = Date.now()): boolean {
  const until = manualOverrideUntil.get(entityId) ?? 0;
  return until > now;
}

export function getManualOverrideRemainingMin(entityId: string, now = Date.now()): number {
  const until = manualOverrideUntil.get(entityId) ?? 0;
  if (until <= now) return 0;
  return Math.max(1, Math.ceil((until - now) / 60_000));
}

export function recordDeviceHabitEvent(input: {
  deviceKey: string;
  entityId: string;
  alias: string;
  domain: SmartDomain;
  action: string;
  params?: Record<string, unknown>;
  env: EnvironmentStateSnapshot;
  now?: number;
  markManualOverride?: boolean;
}): void {
  const now = input.now ?? Date.now();
  if (input.markManualOverride !== false) {
    noteManualDeviceOverride(input.entityId, now);
  }
  const st = loadStore(now);
  const arrivedHomeRecently =
    input.env.home.state === "at_home"
    && input.env.home.changedAt > 0
    && now - input.env.home.changedAt <= 15 * 60_000;

  const ev: DeviceHabitEvent = {
    at: now,
    dayKey: appDayKey(now),
    deviceKey: input.deviceKey,
    entityId: input.entityId,
    alias: input.alias,
    domain: input.domain,
    action: input.action,
    params: input.params ? { ...input.params } : {},
    env: {
      lightBand: input.env.ambientLight.band,
      seated: input.env.seat.state,
      atHome: input.env.home.state,
      hourBucket: input.env.hourBucket,
      arrivedHomeRecently,
    },
  };
  const last = st.events[st.events.length - 1];
  if (
    last
    && last.entityId === ev.entityId
    && last.action === ev.action
    && ev.at >= last.at
    && ev.at - last.at <= RAPID_ADJUST_COALESCE_MS
    && Object.keys(ev.params).length > 0
  ) {
    st.events[st.events.length - 1] = ev;
  } else {
    st.events.push(ev);
  }
  if (st.events.length > MAX_HABIT_EVENTS) st.events = st.events.slice(-MAX_HABIT_EVENTS);
  saveStore(st);
}

function medianNum(vals: number[]): number | undefined {
  if (!vals.length) return undefined;
  const s = [...vals].sort((a, b) => a - b);
  return Math.round(s[Math.floor(s.length / 2)]!);
}

function modeStr(vals: string[]): string | undefined {
  if (!vals.length) return undefined;
  const freq = new Map<string, number>();
  for (const v of vals) freq.set(v, (freq.get(v) ?? 0) + 1);
  return [...freq.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

function aggregateParams(domain: SmartDomain, events: readonly DeviceHabitEvent[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (domain === "light") {
    const bris = events.map((e) => Number(e.params.brightness_pct)).filter((n) => Number.isFinite(n) && n >= 1 && n <= 100);
    const kelvs = events.map((e) => Number(e.params.color_temp_kelvin)).filter((n) => Number.isFinite(n) && n >= 1500 && n <= 8000);
    const mBri = medianNum(bris);
    const mK = medianNum(kelvs);
    if (typeof mBri === "number") out.brightness_pct = mBri;
    if (typeof mK === "number") out.color_temp_kelvin = mK;
  } else if (domain === "climate") {
    const temps = events.map((e) => Number(e.params.temperature)).filter((n) => Number.isFinite(n) && n >= 16 && n <= 32);
    const mT = medianNum(temps);
    if (typeof mT === "number") out.temperature = mT;
  } else if (domain === "select") {
    const opts = events.map((e) => (typeof e.params.option === "string" ? e.params.option : "")).filter(Boolean);
    const mOpt = modeStr(opts);
    if (mOpt) out.option = mOpt;
  } else if (domain === "number") {
    const vals = events.map((e) => Number(e.params.value)).filter((n) => Number.isFinite(n));
    const mVal = medianNum(vals);
    if (typeof mVal === "number") out.value = mVal;
  }
  return out;
}

export function formatParamsSummary(domain: SmartDomain, params: Record<string, unknown>): string {
  const parts: string[] = [];
  if (domain === "light") {
    if (typeof params.brightness_pct === "number") parts.push(`亮度 ${params.brightness_pct}%`);
    if (typeof params.color_temp_kelvin === "number") parts.push(`色温 ${params.color_temp_kelvin}K`);
  } else if (domain === "climate") {
    if (typeof params.temperature === "number") parts.push(`${params.temperature}°C`);
  } else if (domain === "select" && typeof params.option === "string") {
    parts.push(`切到「${params.option}」`);
  } else if (domain === "number" && typeof params.value === "number") {
    parts.push(`调到 ${params.value}`);
  }
  return parts.join("、");
}

export interface LearnedHabitProfile {
  params: Record<string, unknown>;
  sampleCount: number;
  daysCount: number;
  summary: string;
}

export function lookupHabitParams(
  deviceKey: string,
  domain: SmartDomain,
  opts?: { context?: string; hourBucket?: HourBucket; now?: number },
): LearnedHabitProfile | null {
  const st = loadStore(opts?.now ?? Date.now());
  const base = st.events.filter(
    (e) => e.deviceKey === deviceKey && e.domain === domain && e.action !== "turn_off",
  );
  if (!base.length) return null;

  const withParams = base.filter((e) => Object.keys(e.params ?? {}).length > 0);
  const pool = withParams.length ? withParams : base;

  let filtered = pool;
  if (opts?.context === "seated_dark") {
    const seatedDark = pool.filter((e) => e.env.seated === "owner" && (e.env.lightBand === "dark" || e.env.lightBand === "dim"));
    const seatedDarkSameBucket = opts.hourBucket ? seatedDark.filter((e) => e.env.hourBucket === opts.hourBucket) : [];
    const sameBucket = opts.hourBucket ? pool.filter((e) => e.env.hourBucket === opts.hourBucket) : [];
    if (seatedDarkSameBucket.length >= 1) filtered = seatedDarkSameBucket;
    else if (sameBucket.length >= 1) filtered = sameBucket;
    else if (seatedDark.length >= 1) filtered = seatedDark;
  } else if (opts?.context === "arrived_home") {
    const m = pool.filter((e) => e.env.arrivedHomeRecently);
    if (m.length >= 1) filtered = m;
  } else if (opts?.hourBucket) {
    const m = pool.filter((e) => e.env.hourBucket === opts.hourBucket);
    if (m.length >= 1) filtered = m;
  }

  const params = aggregateParams(domain, filtered);
  const daysCount = new Set(filtered.map((e) => e.dayKey)).size;
  const summary = formatParamsSummary(domain, params);
  return {
    params,
    sampleCount: filtered.length,
    daysCount,
    summary,
  };
}

export function buildHabitSummaryLines(
  adopted: readonly { deviceKey: string; alias: string; domains: SmartDomain[] }[],
  hourBucket?: HourBucket,
  now = Date.now(),
): string[] {
  const lines: string[] = [];
  for (const dev of adopted) {
    for (const domain of dev.domains) {
      if (domain === "sensor" || domain === "binary_sensor" || domain === "camera") continue;
      const prof = lookupHabitParams(dev.deviceKey, domain, { hourBucket, now });
      if (prof && prof.sampleCount >= 2 && prof.summary) {
        lines.push(`- 「${dev.alias}」(${domain}) 平时习惯：${prof.summary}（来自 ${prof.daysCount} 天 ${prof.sampleCount} 次操作）`);
      }
    }
  }
  return lines;
}

function classifyPattern(ev: DeviceHabitEvent): HabitPatternKey | null {
  if (ev.action === "turn_on" && ev.env.seated === "owner" && (ev.env.lightBand === "dark" || ev.env.lightBand === "dim")) {
    return "seated_dark";
  }
  if (ev.action === "turn_off" && ev.env.seated === "empty") {
    return "left_seat_off";
  }
  if (ev.action === "turn_on" && ev.env.arrivedHomeRecently) {
    return "arrived_home_on";
  }
  if (ev.action === "turn_on" && ev.env.hourBucket === "evening" && ev.domain === "light") {
    return "evening_on";
  }
  if (ev.action === "turn_off" && ev.env.hourBucket === "late_night") {
    return "late_night_off";
  }
  return null;
}

const PATTERN_TEXT: Record<HabitPatternKey, { scenePrefix: string; when: string }> = {
  seated_dark: { scenePrefix: "在座天暗自动开", when: "坐在电脑前且周围环境偏暗时" },
  left_seat_off: { scenePrefix: "离座自动关", when: "离开座位一段时间后" },
  arrived_home_on: { scenePrefix: "到家自动开", when: "刚回到家时" },
  evening_on: { scenePrefix: "傍晚自动开", when: "傍晚时段" },
  late_night_off: { scenePrefix: "深夜自动关", when: "深夜准备休息时" },
};

function parseClockMinutes(hhmm?: string): number | null {
  if (!hhmm) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function windowOverlapsInterval(fromHHMM: string | undefined, toHHMM: string | undefined, startMin: number, endMin: number): boolean {
  const from = parseClockMinutes(fromHHMM);
  const to = parseClockMinutes(toHHMM);
  if (from === null || to === null) return false;
  const toSegments = (a: number, b: number): Array<[number, number]> => (a <= b ? [[a, b]] : [[a, 1440], [0, b]]);
  const segA = toSegments(from, to);
  const segB = toSegments(startMin, endMin);
  return segA.some(([a1, a2]) => segB.some(([b1, b2]) => Math.max(a1, b1) <= Math.min(a2, b2)));
}

function isDeskOrDefaultArea(area?: string): boolean {
  const a = String(area ?? "").trim();
  return !a || a === "书桌";
}

function isDimOrDarkLightCondition(c: ExistingSceneConditionLike): boolean {
  if (c.type !== "ambient_light") return false;
  if (typeof c.value === "number") {
    return (c.op === "<" || c.op === "<=") && c.value <= 120;
  }
  const v = String(c.value ?? "").trim().toLowerCase();
  return v === "dim_or_dark" || v === "dark" || v === "dim";
}

function sceneCoversProposalAction(
  scene: ExistingSceneLike,
  prop: Pick<HabitProposal, "deviceKey" | "entityId" | "domain" | "action" | "params">,
): boolean {
  const actions = Array.isArray(scene.actions) ? scene.actions : [];
  return actions.some((a) => {
    if (!a || a.service !== prop.action) return false;
    const sameEntity = Boolean(a.entityId && prop.entityId && a.entityId === prop.entityId);
    const sameDeviceDomain = a.deviceKey === prop.deviceKey && a.domain === prop.domain;
    const samePendingDomain = a.deviceKey === `pending:${prop.domain}`;
    if (!sameEntity && !sameDeviceDomain && !samePendingDomain) return false;
    if (prop.action === "select_option") {
      const sceneOpt = typeof a.customParams?.option === "string" ? a.customParams.option : "";
      const propOpt = typeof prop.params?.option === "string" ? prop.params.option : "";
      if (sceneOpt && propOpt && sceneOpt !== propOpt) return false;
    }
    return true;
  });
}

function sceneCoversHabitPattern(scene: ExistingSceneLike, patternKey: HabitPatternKey): boolean {
  if (scene.triggerMode === "phrase") return false;
  const conds = Array.isArray(scene.conditions) ? scene.conditions : [];
  if (!conds.length) return false;

  const hasDimOrDark = conds.some(isDimOrDarkLightCondition);
  const hasOwnerDeskPresence = conds.some((c) => (
    (c.type === "seat_presence" && String(c.value ?? "owner_seated") === "owner_seated")
    || (c.type === "area_presence" && isDeskOrDefaultArea(c.area) && ["owner_seated", "owner", "occupied", "anyone"].includes(String(c.value ?? "occupied")))
  ));
  const hasDeskEmpty = conds.some((c) => (
    (c.type === "seat_presence" && String(c.value ?? "") === "empty")
    || (c.type === "area_presence" && isDeskOrDefaultArea(c.area) && String(c.value ?? "") === "empty")
  ));
  const hasArrivedOrHome = conds.some((c) => (
    c.type === "home_presence" && (String(c.value ?? "") === "arrived_home" || String(c.value ?? "") === "at_home")
  ));
  const hasSleepActivity = conds.some((c) => c.type === "activity_mode" && String(c.value ?? "") === "sleep");
  const hasEveningWindow = conds.some((c) => c.type === "time_window" && windowOverlapsInterval(c.fromHHMM, c.toHHMM, 16 * 60, 23 * 60));
  const hasLateNightWindow = conds.some((c) => c.type === "time_window" && windowOverlapsInterval(c.fromHHMM, c.toHHMM, 22 * 60, 5 * 60));

  switch (patternKey) {
    case "seated_dark":
      return hasDimOrDark && (hasOwnerDeskPresence || conds.every((c) => c.type === "ambient_light"));
    case "left_seat_off":
      return hasDeskEmpty;
    case "arrived_home_on":
      return hasArrivedOrHome;
    case "evening_on":
      return hasEveningWindow || (hasDimOrDark && (hasOwnerDeskPresence || conds.every((c) => c.type === "ambient_light")));
    case "late_night_off":
      return hasSleepActivity || hasLateNightWindow;
  }
}

export function isHabitProposalCoveredByScene(
  prop: Pick<HabitProposal, "patternKey" | "deviceKey" | "entityId" | "domain" | "action" | "params">,
  scene: ExistingSceneLike,
): boolean {
  return sceneCoversProposalAction(scene, prop) && sceneCoversHabitPattern(scene, prop.patternKey);
}

export function isHabitProposalCoveredByScenes(
  prop: Pick<HabitProposal, "patternKey" | "deviceKey" | "entityId" | "domain" | "action" | "params">,
  scenes: readonly ExistingSceneLike[],
): boolean {
  return scenes.some((s) => isHabitProposalCoveredByScene(prop, s));
}

export function discoverHabitProposals(
  now = Date.now(),
  minDays = MIN_HABIT_DAYS,
  opts?: { existingScenes?: readonly ExistingSceneLike[] },
): HabitProposal[] {
  const st = loadStore(now);
  const existingScenes = opts?.existingScenes ?? existingScenesReader?.() ?? [];
  const buckets = new Map<string, { patternKey: HabitPatternKey; events: DeviceHabitEvent[] }>();

  for (const ev of st.events) {
    const pk = classifyPattern(ev);
    if (!pk) continue;
    const key = `${pk}:${ev.deviceKey}:${ev.entityId}:${ev.action}`;
    let b = buckets.get(key);
    if (!b) {
      b = { patternKey: pk, events: [] };
      buckets.set(key, b);
    }
    b.events.push(ev);
  }

  const proposals: HabitProposal[] = [];
  for (const [id, b] of buckets.entries()) {
    if (st.promoted[id]) continue;
    const dismissedAt = st.dismissed[id] ?? 0;
    if (dismissedAt > 0 && now - dismissedAt < DISMISS_COOLDOWN_MS) continue;
    const days = new Set(b.events.map((e) => e.dayKey));
    if (days.size < minDays) continue;

    const sample = b.events[b.events.length - 1]!;
    const params = sample.action === "turn_off" ? {} : aggregateParams(sample.domain, b.events);
    if (isHabitProposalCoveredByScenes({
      patternKey: b.patternKey,
      deviceKey: sample.deviceKey,
      entityId: sample.entityId,
      domain: sample.domain,
      action: sample.action,
      params,
    }, existingScenes)) {
      continue;
    }
    const paramText = formatParamsSummary(sample.domain, params);
    const meta = PATTERN_TEXT[b.patternKey];
    const actText = sample.action === "turn_off" ? `关闭「${sample.alias}」` : `打开「${sample.alias}」${paramText ? `（${paramText}）` : ""}`;
    proposals.push({
      id,
      patternKey: b.patternKey,
      deviceKey: sample.deviceKey,
      entityId: sample.entityId,
      alias: sample.alias,
      domain: sample.domain,
      action: sample.action,
      params,
      daysCount: days.size,
      sampleCount: b.events.length,
      summary: `连续 ${days.size} 天注意到你${meta.when}习惯${actText}，要不要以后自动帮你办？`,
      suggestedSceneName: `${meta.scenePrefix}${sample.alias}`,
      createdAt: now,
    });
  }

  return proposals.sort((a, b) => b.daysCount - a.daysCount || b.sampleCount - a.sampleCount);
}

export function markHabitProposalDismissed(id: string, now = Date.now()): void {
  const st = loadStore(now);
  st.dismissed[id] = now;
  saveStore(st);
}

export function markHabitProposalPromoted(id: string, now = Date.now()): void {
  const st = loadStore(now);
  st.promoted[id] = now;
  saveStore(st);
}

export function listRecentHabitEvents(limit = 30, now = Date.now()): DeviceHabitEvent[] {
  return loadStore(now).events.slice(-limit).reverse();
}
