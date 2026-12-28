import fs from "node:fs";
import type { PhoneHealthActivityState, PhoneHealthMotionHint } from "../../shared/protocol";
import { reportEvidence } from "../attention/situation";
import { phoneBluetoothView } from "../devices/bluetooth";
import { watchMotionSignals } from "../devices/health";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { currentWhere, recentPhoneFixes } from "../whereNow";
import { metersBetween, trailSince, type Stay } from "../whereTrail";
import { appDayKey } from "../timezone";

export interface StepReport {
  delta?: number;
  steps?: number;
  total?: number;
  source?: "phone" | "watch";
  sinceMs: number;
  atMs: number;
}
export interface StepPiece { at: number; steps: number; ms: number; source?: "phone" | "watch" }
export interface StepState {
  days: Record<string, number>;
  watchDays?: Record<string, number>;
  pieces: StepPiece[];
  lastAt: number;
}
export type Motion = "walking" | "running" | "cycling" | "riding" | "climbing" | "still" | null;

export interface MotionFusionContext {
  gpsSpeedMps?: number | null;
  gpsSpeedAt?: number;
  recentFixes?: readonly { lat: number; lon: number; atMs: number; accuracyM?: number; speedMps?: number }[];
  watch?: {
    onWrist?: boolean | null;
    charging?: boolean | null;
    activityState?: PhoneHealthActivityState | null;
    motionMg?: number | null;
    cadenceSpm?: number | null;
    angleDeltaDeg?: number | null;
    walkRhythm?: number | null;
    motionHint?: PhoneHealthMotionHint | null;
    altitudeDeltaM?: number | null;
    altitudeAt?: number;
    ambientLux?: number | null;
    ambientLuxAt?: number;
    heartRateBpm?: number | null;
    heartRateAt?: number;
    restingBpm?: number | null;
    at?: number;
  } | null;
  carConnected?: boolean;
}

const DAYS_KEEP = 60;
const PIECES_KEEP = 16;
const MAX_DELTA = 30_000;
const WALK_PER_MIN = 30;
const RUN_PER_MIN = 138;
const FRESH_MS = 15 * 60_000;
const SPEED_FRESH_MS = 5 * 60_000;
const WATCH_FRESH_MS = 5 * 60_000;
const RIDE_MPS = 7;
const CYCLE_MIN_MPS = 2.5;
const CYCLE_MAX_MPS = 7.2;

const beijingDay = (ms: number): string => appDayKey(ms);

export function addSteps(s: StepState, r: StepReport): StepState {
  const delta = Math.round(Number(r.delta ?? r.steps));
  const atMs = Number(r.atMs);
  const src: "phone" | "watch" = r.source === "watch" ? "watch" : "phone";
  if (!Number.isFinite(delta) || delta <= 0 || delta > MAX_DELTA || !Number.isFinite(atMs)) return s;
  const lastSameSrc = [...s.pieces].reverse().find((p) => (p.source ?? "phone") === src);
  if (lastSameSrc ? atMs <= lastSameSrc.at : (src === "phone" && atMs <= s.lastAt)) return s;

  const day = beijingDay(atMs);
  const days = { ...s.days };
  const watchDays = { ...(s.watchDays ?? {}) };
  if (src === "watch") {
    watchDays[day] = (watchDays[day] ?? 0) + delta;
  } else {
    days[day] = (days[day] ?? 0) + delta;
  }
  const keptPhone = Object.keys(days).sort().slice(-DAYS_KEEP);
  const keptWatch = Object.keys(watchDays).sort().slice(-DAYS_KEEP);
  const sinceMs = Number(r.sinceMs);
  const ms = Number.isFinite(sinceMs) && sinceMs > 0 && sinceMs < atMs ? atMs - sinceMs : 5 * 60_000;
  return {
    days: Object.fromEntries(keptPhone.map((d) => [d, days[d]])),
    ...(keptWatch.length ? { watchDays: Object.fromEntries(keptWatch.map((d) => [d, watchDays[d]])) } : {}),
    pieces: [...s.pieces, { at: atMs, steps: delta, ms, ...(src === "watch" ? { source: "watch" as const } : {}) }].slice(-PIECES_KEEP),
    lastAt: Math.max(s.lastAt, atMs),
  };
}

function estimateSpeedMps(stays: readonly Stay[], ctx: MotionFusionContext | undefined, now: number): number | null {
  if (
    typeof ctx?.gpsSpeedMps === "number" &&
    Number.isFinite(ctx.gpsSpeedMps) &&
    ctx.gpsSpeedMps >= 0 &&
    ctx.gpsSpeedMps < 100 &&
    (ctx.gpsSpeedAt === undefined || now - ctx.gpsSpeedAt <= SPEED_FRESH_MS)
  ) {
    return ctx.gpsSpeedMps;
  }
  const fixes = (ctx?.recentFixes ?? []).filter((f) => now - f.atMs <= FRESH_MS && (f.accuracyM === undefined || f.accuracyM <= 180));
  if (fixes.length >= 1) {
    const newest = fixes[fixes.length - 1];
    if (typeof newest.speedMps === "number" && Number.isFinite(newest.speedMps) && now - newest.atMs <= SPEED_FRESH_MS) {
      return newest.speedMps;
    }
    for (let i = fixes.length - 2; i >= 0; i--) {
      const prev = fixes[i];
      const sec = (newest.atMs - prev.atMs) / 1000;
      if (sec < 15) continue;
      const dist = metersBetween(prev, newest);
      if (dist >= 100) return dist / sec;
    }
  }
  const b = stays[stays.length - 1], a = stays[stays.length - 2];
  if (a && b && now - b.from <= FRESH_MS) {
    const sec = (b.from - a.last) / 1000;
    if (sec > 0) return metersBetween(a, b) / sec;
  }
  return null;
}

export function motionOf(
  pieces: readonly StepPiece[],
  stays: readonly Stay[],
  now: number,
  ctx?: MotionFusionContext,
): Motion {
  const last = pieces[pieces.length - 1];
  const pieceFresh = !!last && now - last.at <= FRESH_MS;
  const pieceCadence = pieceFresh ? last.steps / Math.max(1, last.ms / 60_000) : null;

  const w = ctx?.watch;
  const watchWorn = !!w && w.charging !== true && w.onWrist !== false && (!w.at || now - w.at <= FRESH_MS);
  const watchFresh = watchWorn && (!w.at || now - w.at <= WATCH_FRESH_MS);
  const watchCadence = watchFresh && typeof w.cadenceSpm === "number" && w.cadenceSpm > 0 ? w.cadenceSpm : null;
  const cadence = watchCadence ?? pieceCadence;

  const speedMps = estimateSpeedMps(stays, ctx, now);
  const altDeltaM = watchWorn && typeof w.altitudeDeltaM === "number" && (!w.altitudeAt || now - w.altitudeAt <= WATCH_FRESH_MS)
    ? w.altitudeDeltaM
    : null;
  const hrDelta = watchWorn &&
    typeof w.heartRateBpm === "number" &&
    typeof w.restingBpm === "number" &&
    (!w.heartRateAt || now - w.heartRateAt <= 20 * 60_000)
    ? w.heartRateBpm - w.restingBpm
    : null;
  const outdoorLight = watchWorn && typeof w.ambientLux === "number" && w.ambientLux >= 1200;
  const lowCadence = cadence === null || cadence < 25;

  if (ctx?.carConnected && speedMps !== null && speedMps >= 2.0) return "riding";

  if ((cadence !== null && cadence >= RUN_PER_MIN) || (watchFresh && w.motionHint === "running")) {
    return "running";
  }
  if (cadence !== null && cadence >= 115 && speedMps !== null && speedMps >= 2.2) {
    return "running";
  }

  if (watchFresh && altDeltaM !== null && Math.abs(altDeltaM) >= 2.8 && ((cadence !== null && cadence >= 25) || w.motionHint === "climbing")) {
    return "climbing";
  }

  if (lowCadence && speedMps !== null && speedMps >= RIDE_MPS) {
    return "riding";
  }

  if (lowCadence && speedMps !== null && speedMps >= CYCLE_MIN_MPS && speedMps < CYCLE_MAX_MPS) {
    const calmPassenger = watchWorn &&
      typeof w.motionMg === "number" && w.motionMg < 28 &&
      w.motionHint !== "cycling_like" &&
      (hrDelta === null || hrDelta < 12);
    if (calmPassenger) return "riding";
    return "cycling";
  }

  if (
    watchFresh &&
    w.motionHint === "cycling_like" &&
    lowCadence &&
    !ctx?.carConnected &&
    (outdoorLight || (hrDelta !== null && hrDelta >= 15) || (altDeltaM !== null && Math.abs(altDeltaM) >= 2.0))
  ) {
    return "cycling";
  }

  if ((cadence !== null && cadence >= WALK_PER_MIN) || (watchFresh && w.motionHint === "walking")) {
    return "walking";
  }

  if (pieceFresh || (watchWorn && w.activityState === "still")) return "still";
  return null;
}

export const MOTION_WORD: Record<Exclude<Motion, null>, string> = {
  walking: "在走路",
  running: "在跑步",
  cycling: "在骑行",
  riding: "在路上（像是坐车）",
  climbing: "在爬楼",
  still: "手机没怎么动",
};

let cache: StepState | null = null;
let fileOverride: string | null = null;
let lastReportedMotion: Motion = null;
let lastReportedAt = 0;
const file = (): string => fileOverride ?? dataPath("phone-steps.json");
function state(): StepState {
  if (cache) return cache;
  try {
    const j = JSON.parse(fs.readFileSync(file(), "utf8")) as Partial<StepState>;
    cache = {
      days: j.days ?? {},
      ...(j.watchDays && typeof j.watchDays === "object" ? { watchDays: j.watchDays } : {}),
      pieces: Array.isArray(j.pieces) ? j.pieces : [],
      lastAt: Number(j.lastAt) || 0,
    };
  } catch { cache = { days: {}, pieces: [], lastAt: 0 }; }
  return cache;
}
function save(): void {
  try {
    const tmp = `${file()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state()), "utf8");
    fs.renameSync(tmp, file());
  } catch (e) { console.warn("[手机·计步] 存不上：", e instanceof Error ? e.message : e); }
}
export function _resetStepsForTest(path: string | null): void {
  cache = null;
  fileOverride = path;
  lastReportedMotion = null;
  lastReportedAt = 0;
}

function buildLiveFusionContext(now: number): MotionFusionContext {
  const priv = privacyOn();
  const where = priv ? null : currentWhere(now);
  const bt = phoneBluetoothView(now, priv);
  return {
    ...(where?.source === "phone" && typeof where.speedMps === "number" ? { gpsSpeedMps: where.speedMps, gpsSpeedAt: where.atMs } : {}),
    recentFixes: recentPhoneFixes(now),
    watch: watchMotionSignals(now, priv),
    carConnected: bt.fresh && bt.carConnected,
  };
}

export function currentMotion(now = Date.now()): Motion {
  if (privacyOn()) return null;
  return motionOf(state().pieces, stays(now), now, buildLiveFusionContext(now));
}

export function refreshMotionEvidence(now = Date.now(), atMs = now): Motion {
  if (privacyOn()) return null;
  const m = currentMotion(now);
  if (!m) return null;
  if (m === lastReportedMotion && now - lastReportedAt < 3 * 60_000) return m;
  lastReportedMotion = m;
  lastReportedAt = now;
  const source = m === "cycling" || m === "climbing" || m === "running" ? "手机+手表运动融合" : "手机计步";
  reportEvidence(
    {
      source,
      device: "手机",
      claim: MOTION_WORD[m],
      at: atMs,
      ...(m === "still" ? { note: "手机放着不动不代表人没动" } : {}),
    },
    FRESH_MS,
  );
  return m;
}

export function handlePhoneSteps(r: StepReport, now = Date.now()): void {
  const before = state();
  const after = addSteps(before, r);
  if (after === before) return;
  cache = after;
  save();
  lastReportedMotion = null;
  refreshMotionEvidence(now, r.atMs);
}

function stays(now: number): Stay[] {
  try { return trailSince(now - 24 * 3_600_000); } catch { return []; }
}

export function stepsToday(now = Date.now()): number {
  const s = state();
  const day = beijingDay(now);
  return Math.max(s.days[day] ?? 0, s.watchDays?.[day] ?? 0);
}

export function phoneStepsView(now = Date.now()): { today: number; motion: string; at: number; week: { day: string; steps: number }[] } {
  const s = state();
  const m = currentMotion(now);
  const allDays = new Set([...Object.keys(s.days), ...Object.keys(s.watchDays ?? {})]);
  return {
    today: stepsToday(now), motion: m ? MOTION_WORD[m] : "", at: s.lastAt,
    week: [...allDays].sort().slice(-7).map((day) => ({
      day,
      steps: Math.max(s.days[day] ?? 0, s.watchDays?.[day] ?? 0),
    })),
  };
}

export function stepsContextLine(now = Date.now()): string {
  const n = stepsToday(now);
  return n >= 1000 ? `今天记了约${Math.round(n / 100) * 100}步` : "";
}
