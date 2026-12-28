import fs from "node:fs";
import type {
  PhoneHealthActivityState,
  PhoneHealthHrv,
  PhoneHealthLightEnv,
  PhoneHealthMotionHint,
  PhoneHealthSleep,
  PhoneHealthStressLevel,
} from "../../shared/protocol";
import { dataPath } from "../paths";
import { appDayKey, appHm } from "../timezone";
import { privacyOn } from "../privacy";
import { registerRestSource, type RestJudgement } from "../restWindow";
import { registerPresenceSource, type PresenceReading } from "../attention/signals";
import type { Evidence } from "../attention/situation";
import { registerObservationSource, type Observation } from "../perception/observations";
import { noteEnvActivityMode } from "./envState";
import { notePressure } from "./floorTrack";

export const HEALTH_FRESH_MS = 12 * 3_600_000;
export const WATCH_LIVE_FRESH_MS = 15 * 60_000;
export const WATCH_METRIC_FRESH_MS = 30 * 60_000;
export const WATCH_HRV_FRESH_MS = 2 * 3_600_000;
const KEEP_DAYS_MS = 14 * 86_400_000;
const MIN_SLEEP_MS = 5 * 60_000;
const MAX_SLEEP_MS = 24 * 3_600_000;
const MERGE_GAP_MS = 10 * 60_000;
const REST_OVERLAP_MIN_MS = 20 * 60_000;
const REST_OVERLAP_LONG_MS = 60 * 60_000;
const REST_OVERLAP_RATIO = 0.5;
const MAX_DAILY_SAMPLES = 96;
export const BASELINE_SAMPLE_GAP_MS = 10 * 60_000;
export const HR_BASELINE_MIN_DAYS = 5;
export const HR_BASELINE_MIN_SAMPLES = 24;
const VALID_ACTIVITY_STATES = new Set<PhoneHealthActivityState>(["charging", "off_wrist", "still", "light", "active"]);
const VALID_MOTION_HINTS = new Set<PhoneHealthMotionHint>(["still", "light", "walking", "running", "cycling_like", "climbing", "active"]);
export const WATCH_MOTION_FRESH_MS = 5 * 60_000;
export const WATCH_GESTURE_FRESH_MS = 5 * 60_000;
export const WATCH_LIGHT_FRESH_MS = 25 * 60_000;

export function classifyLightEnv(lux: number | null | undefined): PhoneHealthLightEnv | null {
  if (typeof lux !== "number" || !Number.isFinite(lux) || lux < 0) return null;
  if (lux < 5) return "dark";
  if (lux >= 1500) return "outdoor";
  return "indoor";
}

export interface DailyHealthBaselineBucket {
  day: string;
  hrs: number[];
  rmssds: number[];
  wristTemps: number[];
  lastHrAt?: number;
  lastTempAt?: number;
}

export interface HealthBaselineSummary {
  restingBpm: number | null;
  typicalBpm: number | null;
  typicalHighBpm: number | null;
  rmssdMs: number | null;
  wristTempC: number | null;
  sampleDays: number;
  hrSamples: number;
  hrBaselineReady: boolean;
}

export interface HealthHrvRecord {
  rmssdMs: number;
  sdnnMs: number | null;
  hrBpm: number | null;
  quality: number | null;
  validBeats: number | null;
  atMs: number;
}

export interface HealthState {
  sleep: PhoneHealthSleep[];
  heartRate: { bpm: number; atMs: number } | null;
  restingBpm: number | null;
  hrv: HealthHrvRecord | null;
  spo2: { pct: number; atMs: number } | null;
  wristTemp: { c: number; bodyC?: number | null; ambC?: number | null; atMs: number } | null;
  onWrist: boolean | null;
  onWristAt: number;
  charging: boolean | null;
  plugged: string;
  activityState: PhoneHealthActivityState | null;
  motionHint: { hint: PhoneHealthMotionHint; atMs: number } | null;
  cadence: { spm: number; atMs: number } | null;
  angleDeltaDeg: number | null;
  walkRhythm: number | null;
  stillMin: number;
  ongoingSleepMin?: number;
  motionMg: number | null;
  pressureHpa: number | null;
  altitudeDelta: { m: number; atMs: number } | null;
  pressureTrend3hHpa: number | null;
  ambientLux: { lux: number; atMs: number } | null;
  darkSinceAt: number;
  lastWristTiltAt: number;
  lastSigMotionAt: number;
  watchBatteryPct: number | null;
  dailyBaseline: DailyHealthBaselineBucket[];
  source: string;
  lastAt: number;
}

export interface HealthSummaryView {
  configured: boolean;
  lastSleepMin: number;
  lastSleepRange: string;
  lastSleepEndAt?: number;
  heartRateBpm: number | null;
  heartRateAt: number;
  restingBpm: number | null;
  spo2Pct: number | null;
  spo2At: number;
  wristTempC: number | null;
  wristBodyTempC: number | null;
  wristAmbTempC: number | null;
  wristTempDeltaC: number | null;
  wristTempAt: number;
  onWrist: boolean | null;
  onWristAt: number;
  charging: boolean | null;
  plugged: string;
  activityState: PhoneHealthActivityState | null;
  motionHint: PhoneHealthMotionHint | null;
  cadenceSpm: number | null;
  angleDeltaDeg: number | null;
  walkRhythm: number | null;
  stillMin: number;
  ongoingSleepMin?: number;
  hrvRmssdMs: number | null;
  hrvSdnnMs: number | null;
  hrvAt: number;
  stressScore: number | null;
  stressLevel: PhoneHealthStressLevel | null;
  baseline: HealthBaselineSummary;
  pressureHpa: number | null;
  altitudeDeltaM: number | null;
  altitudeAt: number;
  pressureTrend3hHpa: number | null;
  ambientLux: number | null;
  ambientLuxAt: number;
  lightEnv: PhoneHealthLightEnv | null;
  darkMin: number;
  lastWristTiltAt: number;
  lastSigMotionAt: number;
  watchBatteryPct: number | null;
  source: string;
  at: number;
}

export interface HealthReportInput {
  sleep?: PhoneHealthSleep[];
  heartRate?: { bpm: number; atMs: number };
  restingBpm?: number;
  hrv?: PhoneHealthHrv;
  spo2Pct?: number;
  wristTempC?: number;
  wristBodyTempC?: number;
  wristAmbTempC?: number;
  onWrist?: boolean;
  charging?: boolean;
  plugged?: string;
  activityState?: PhoneHealthActivityState;
  motionHint?: PhoneHealthMotionHint;
  cadenceSpm?: number;
  angleDeltaDeg?: number;
  walkRhythm?: number;
  stillMin?: number;
  ongoingSleepMin?: number;
  motionMg?: number;
  pressureHpa?: number;
  altitudeDeltaM?: number;
  pressureTrend3hHpa?: number;
  ambientLux?: number;
  ambientLuxAt?: number;
  lastWristTiltAt?: number;
  lastSigMotionAt?: number;
  batteryPct?: number;
  source?: string;
  at?: number;
}

const emptyBaseline = (): HealthBaselineSummary => ({
  restingBpm: null,
  typicalBpm: null,
  typicalHighBpm: null,
  rmssdMs: null,
  wristTempC: null,
  sampleDays: 0,
  hrSamples: 0,
  hrBaselineReady: false,
});

const emptyHealth = (): HealthState => ({
  sleep: [],
  heartRate: null,
  restingBpm: null,
  hrv: null,
  spo2: null,
  wristTemp: null,
  onWrist: null,
  onWristAt: 0,
  charging: null,
  plugged: "none",
  activityState: null,
  motionHint: null,
  cadence: null,
  angleDeltaDeg: null,
  walkRhythm: null,
  stillMin: 0,
  ongoingSleepMin: 0,
  motionMg: null,
  pressureHpa: null,
  altitudeDelta: null,
  pressureTrend3hHpa: null,
  ambientLux: null,
  darkSinceAt: 0,
  lastWristTiltAt: 0,
  lastSigMotionAt: 0,
  watchBatteryPct: null,
  dailyBaseline: [],
  source: "",
  lastAt: 0,
});

const emptySummaryView = (): HealthSummaryView => ({
  configured: false,
  lastSleepMin: 0,
  lastSleepRange: "",
  lastSleepEndAt: 0,
  heartRateBpm: null,
  heartRateAt: 0,
  restingBpm: null,
  spo2Pct: null,
  spo2At: 0,
  wristTempC: null,
  wristBodyTempC: null,
  wristAmbTempC: null,
  wristTempDeltaC: null,
  wristTempAt: 0,
  onWrist: null,
  onWristAt: 0,
  charging: null,
  plugged: "none",
  activityState: null,
  motionHint: null,
  cadenceSpm: null,
  angleDeltaDeg: null,
  walkRhythm: null,
  stillMin: 0,
  ongoingSleepMin: 0,
  hrvRmssdMs: null,
  hrvSdnnMs: null,
  hrvAt: 0,
  stressScore: null,
  stressLevel: null,
  baseline: emptyBaseline(),
  pressureHpa: null,
  altitudeDeltaM: null,
  altitudeAt: 0,
  pressureTrend3hHpa: null,
  ambientLux: null,
  ambientLuxAt: 0,
  lightEnv: null,
  darkMin: 0,
  lastWristTiltAt: 0,
  lastSigMotionAt: 0,
  watchBatteryPct: null,
  source: "",
  at: 0,
});

let fileOverride: string | null = null;
let cache: HealthState | null = null;
let restUnregister: (() => void) | null = null;
let presenceUnregister: (() => void) | null = null;
let obsUnregister: (() => void) | null = null;

export function _setHealthFileForTest(p: string | null): void {
  fileOverride = p;
  cache = null;
}

const storePath = () => fileOverride ?? dataPath("device-health.json");

function dayKey(ms: number): string {
  return appDayKey(ms);
}

function median(nums: readonly number[]): number | null {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function quantile(nums: readonly number[], q: number): number | null {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.floor((s.length - 1) * q)));
  return s[idx];
}

function pushCapped(arr: number[], value: number): number[] {
  const next = [...arr, value];
  return next.length > MAX_DAILY_SAMPLES ? next.slice(next.length - MAX_DAILY_SAMPLES) : next;
}

export function computeHealthBaseline(
  buckets: readonly DailyHealthBaselineBucket[],
  fallbackRestingBpm: number | null = null,
): HealthBaselineSummary {
  const dailyQuietHrs: number[] = [];
  const dailyTypicalHrs: number[] = [];
  const allHrs: number[] = [];
  const allRmssds: number[] = [];
  const allTemps: number[] = [];
  let sampleDays = 0;
  let hrDays = 0;

  for (const b of buckets) {
    const hasAny = b.hrs.length > 0 || b.rmssds.length > 0 || b.wristTemps.length > 0;
    if (hasAny) sampleDays++;
    if (b.hrs.length > 0) {
      hrDays++;
      const q20 = quantile(b.hrs, 0.2);
      const q50 = quantile(b.hrs, 0.5);
      if (q20 !== null) dailyQuietHrs.push(q20);
      if (q50 !== null) dailyTypicalHrs.push(q50);
      for (const h of b.hrs) allHrs.push(h);
    }
    for (const r of b.rmssds) allRmssds.push(r);
    for (const t of b.wristTemps) allTemps.push(t);
  }

  const medHr = median(dailyQuietHrs);
  const medTypical = median(dailyTypicalHrs);
  const p90Hr = quantile(allHrs, 0.9);
  const medRmssd = median(allRmssds);
  const medTemp = median(allTemps);
  return {
    restingBpm: medHr !== null ? Math.round(medHr) : fallbackRestingBpm,
    typicalBpm: medTypical !== null ? Math.round(medTypical) : (medHr !== null ? Math.round(medHr) : fallbackRestingBpm),
    typicalHighBpm: p90Hr !== null ? Math.round(p90Hr) : null,
    rmssdMs: medRmssd !== null ? Math.round(medRmssd * 10) / 10 : null,
    wristTempC: medTemp !== null ? Math.round(medTemp * 10) / 10 : null,
    sampleDays,
    hrSamples: allHrs.length,
    hrBaselineReady: hrDays >= HR_BASELINE_MIN_DAYS && allHrs.length >= HR_BASELINE_MIN_SAMPLES,
  };
}

export function isPhysicalExertion(
  v: Pick<HealthSummaryView, "activityState"> & Partial<Pick<HealthSummaryView, "motionHint" | "altitudeDeltaM" | "altitudeAt">>,
  now = Date.now(),
): boolean {
  if (v.activityState === "active") return true;
  if (v.motionHint && (v.motionHint === "walking" || v.motionHint === "running" || v.motionHint === "cycling_like" || v.motionHint === "climbing")) {
    return true;
  }
  if (typeof v.altitudeDeltaM === "number" && Math.abs(v.altitudeDeltaM) >= 2.5 && (v.altitudeAt ?? 0) > 0 && now - (v.altitudeAt ?? 0) <= WATCH_MOTION_FRESH_MS) {
    return true;
  }
  return false;
}

export function isHeartRateElevated(
  v: Pick<HealthSummaryView, "heartRateBpm" | "restingBpm" | "activityState" | "baseline">
    & Partial<Pick<HealthSummaryView, "motionHint" | "altitudeDeltaM" | "altitudeAt">>,
  now = Date.now(),
): boolean {
  if (v.heartRateBpm === null || isPhysicalExertion(v, now)) return false;
  if (!v.baseline.hrBaselineReady) return false;
  const upper = v.baseline.typicalHighBpm ?? v.baseline.typicalBpm ?? v.restingBpm;
  if (upper === null) return false;
  const restFloor = v.restingBpm !== null ? v.restingBpm + 30 : 0;
  return v.heartRateBpm >= Math.max(upper + 12, restFloor);
}

export function computeStressFromHrv(
  hrv: Readonly<HealthHrvRecord> | null,
  baseline: Readonly<HealthBaselineSummary>,
  allRmssdCount: number,
  curHrBpm: number | null,
  activityState: PhoneHealthActivityState | null,
  exerting = false,
): { score: number; level: PhoneHealthStressLevel } | null {
  if (!hrv || !Number.isFinite(hrv.rmssdMs) || hrv.rmssdMs < 4 || hrv.rmssdMs > 220) return null;
  const personalReady = baseline.rmssdMs !== null && allRmssdCount >= 3;
  const refRmssd = personalReady ? baseline.rmssdMs! : 45.0;
  const scale = personalReady ? 0.35 : 0.50;
  const zHrv = (Math.log(refRmssd) - Math.log(hrv.rmssdMs)) / scale;

  let hrAdj = 0;
  const hr = hrv.hrBpm ?? curHrBpm;
  if (hr !== null && activityState !== "active" && !exerting) {
    const refHr = baseline.typicalHighBpm ?? baseline.typicalBpm ?? baseline.restingBpm;
    if (refHr !== null) {
      const margin = baseline.hrBaselineReady ? 8 : 20;
      const excess = hr - refHr - margin;
      if (excess > 0) hrAdj = Math.min(baseline.hrBaselineReady ? 14 : 6, excess * 0.45);
    }
  }

  const score = Math.max(5, Math.min(98, Math.round(42 + zHrv * 22 + hrAdj)));
  const level: PhoneHealthStressLevel =
    score < 30 ? "放松" :
    score < 55 ? "平稳" :
    score < 75 ? "偏紧" : "偏高";
  return { score, level };
}

export function mergeSleepIntervals(
  intervals: readonly PhoneHealthSleep[],
  now = Date.now(),
): PhoneHealthSleep[] {
  const cutoff = now - KEEP_DAYS_MS;
  const maxFuture = now + 5 * 60_000;
  const valid = intervals
    .map((s) => ({
      startMs: Math.round(Number(s?.startMs)),
      endMs: Math.round(Number(s?.endMs)),
      ...(typeof s?.source === "string" && s.source.trim() ? { source: s.source.trim().slice(0, 32) } : {}),
    }))
    .filter((s) =>
      Number.isFinite(s.startMs) &&
      Number.isFinite(s.endMs) &&
      s.endMs > s.startMs &&
      s.endMs - s.startMs >= MIN_SLEEP_MS &&
      s.endMs - s.startMs <= MAX_SLEEP_MS &&
      s.endMs >= cutoff &&
      s.endMs <= maxFuture,
    )
    .sort((a, b) => a.startMs - b.startMs);

  const merged: PhoneHealthSleep[] = [];
  for (const cur of valid) {
    const prev = merged[merged.length - 1];
    if (prev && cur.startMs <= prev.endMs + MERGE_GAP_MS) {
      prev.endMs = Math.max(prev.endMs, cur.endMs);
      if (!prev.source && cur.source) prev.source = cur.source;
    } else {
      merged.push({ ...cur });
    }
  }
  return merged.slice(-60);
}

export function mergeHealthReport(
  prev: HealthState,
  input: HealthReportInput,
  now = Date.now(),
): HealthState {
  const atRaw = Number(input.at);
  const at = Number.isFinite(atRaw) && atRaw > 0 && atRaw <= now + 5 * 60_000 ? atRaw : now;
  const isNewest = !prev.lastAt || at >= prev.lastAt;

  const sleep = Array.isArray(input.sleep)
    ? mergeSleepIntervals([...prev.sleep, ...input.sleep], now)
    : mergeSleepIntervals(prev.sleep, now);

  let charging = prev.charging;
  let plugged = prev.plugged || "none";
  if (isNewest && typeof input.charging === "boolean") {
    charging = input.charging;
  }
  if (isNewest && typeof input.plugged === "string" && ["usb", "ac", "wireless", "none"].includes(input.plugged)) {
    plugged = input.plugged;
    if (plugged !== "none" && charging === null) charging = true;
  }

  let onWrist = prev.onWrist;
  let onWristAt = prev.onWristAt;
  if (isNewest) {
    if (charging === true) {
      onWrist = false;
      onWristAt = at;
    } else if (typeof input.onWrist === "boolean") {
      onWrist = input.onWrist;
      onWristAt = at;
    }
  }

  let activityState = prev.activityState;
  if (isNewest) {
    if (charging === true) {
      activityState = "charging";
    } else if (input.activityState && VALID_ACTIVITY_STATES.has(input.activityState)) {
      activityState = input.activityState;
    } else if (onWrist === false) {
      activityState = "off_wrist";
    }
  }

  let stillMin = prev.stillMin;
  if (isNewest) {
    if (input.stillMin !== undefined) {
      const sm = Math.round(Number(input.stillMin));
      if (Number.isFinite(sm) && sm >= 0 && sm <= 24 * 60) stillMin = sm;
    }
    if (charging === true || onWrist === false) stillMin = 0;
  }

  let ongoingSleepMin = prev.ongoingSleepMin ?? 0;
  if (isNewest) {
    if (input.ongoingSleepMin !== undefined) {
      const om = Math.round(Number(input.ongoingSleepMin));
      if (Number.isFinite(om) && om >= 0 && om <= 24 * 60) ongoingSleepMin = om;
    }
    if (charging === true || onWrist === false) ongoingSleepMin = 0;
  }

  let motionMg = prev.motionMg;
  if (isNewest && input.motionMg !== undefined) {
    const mg = Math.round(Number(input.motionMg) * 10) / 10;
    if (Number.isFinite(mg) && mg >= 0 && mg <= 10_000) motionMg = mg;
  }

  let motionHint = prev.motionHint;
  if (isNewest) {
    if (charging === true || onWrist === false) {
      motionHint = null;
    } else if (input.motionHint && VALID_MOTION_HINTS.has(input.motionHint)) {
      motionHint = { hint: input.motionHint, atMs: at };
    }
  }

  let cadence = prev.cadence;
  if (isNewest) {
    if (charging === true || onWrist === false) {
      cadence = null;
    } else if (input.cadenceSpm !== undefined) {
      const spm = Math.round(Number(input.cadenceSpm));
      if (Number.isFinite(spm) && spm >= 0 && spm <= 260) {
        cadence = { spm, atMs: at };
      }
    }
  }

  let angleDeltaDeg = prev.angleDeltaDeg;
  if (isNewest && input.angleDeltaDeg !== undefined) {
    const ang = Math.round(Number(input.angleDeltaDeg) * 10) / 10;
    if (Number.isFinite(ang) && ang >= 0 && ang <= 180) angleDeltaDeg = ang;
  }

  let walkRhythm = prev.walkRhythm;
  if (isNewest && input.walkRhythm !== undefined) {
    const wr = Math.round(Number(input.walkRhythm) * 100) / 100;
    if (Number.isFinite(wr) && wr >= 0 && wr <= 1) walkRhythm = wr;
  }

  let heartRate = prev.heartRate;
  let newHrSample: number | null = null;
  if (input.heartRate) {
    const bpm = Math.round(Number(input.heartRate.bpm));
    const hrAt = Number(input.heartRate.atMs);
    if (
      Number.isFinite(bpm) && bpm >= 30 && bpm <= 230 &&
      Number.isFinite(hrAt) && hrAt > 0 && hrAt <= now + 5 * 60_000 &&
      (!heartRate || hrAt >= heartRate.atMs)
    ) {
      if (!heartRate || hrAt > heartRate.atMs) newHrSample = bpm;
      heartRate = { bpm, atMs: hrAt };
    }
  }

  let restingBpm = prev.restingBpm;
  if (input.restingBpm !== undefined) {
    const r = Math.round(Number(input.restingBpm));
    if (Number.isFinite(r) && r >= 30 && r <= 150) restingBpm = r;
  }

  let hrv = prev.hrv;
  let newRmssdSample: number | null = null;
  if (input.hrv) {
    const rmssd = Math.round(Number(input.hrv.rmssdMs) * 10) / 10;
    const hrvAt = Number(input.hrv.atMs);
    const sdnnRaw = input.hrv.sdnnMs !== undefined ? Math.round(Number(input.hrv.sdnnMs) * 10) / 10 : null;
    const sdnn = sdnnRaw !== null && Number.isFinite(sdnnRaw) && sdnnRaw >= 2 && sdnnRaw <= 300 ? sdnnRaw : null;
    const hrBpmRaw = input.hrv.hrBpm !== undefined ? Math.round(Number(input.hrv.hrBpm)) : null;
    const hrBpm = hrBpmRaw !== null && Number.isFinite(hrBpmRaw) && hrBpmRaw >= 30 && hrBpmRaw <= 220 ? hrBpmRaw : null;
    const qRaw = input.hrv.quality !== undefined ? Math.round(Number(input.hrv.quality) * 100) / 100 : null;
    const quality = qRaw !== null && Number.isFinite(qRaw) && qRaw >= 0 && qRaw <= 1 ? qRaw : null;
    const beatsRaw = input.hrv.validBeats !== undefined ? Math.round(Number(input.hrv.validBeats)) : null;
    const validBeats = beatsRaw !== null && Number.isFinite(beatsRaw) && beatsRaw >= 5 && beatsRaw <= 500 ? beatsRaw : null;
    if (
      Number.isFinite(rmssd) && rmssd >= 4 && rmssd <= 220 &&
      Number.isFinite(hrvAt) && hrvAt > 0 && hrvAt <= now + 5 * 60_000 &&
      (!hrv || hrvAt >= hrv.atMs)
    ) {
      if (!hrv || hrvAt > hrv.atMs) {
        if (quality === null || quality >= 0.45) newRmssdSample = rmssd;
      }
      hrv = { rmssdMs: rmssd, sdnnMs: sdnn, hrBpm, quality, validBeats, atMs: hrvAt };
      if (charging !== true && (quality === null || quality >= 0.45) && onWrist !== true) {
        onWrist = true;
        onWristAt = Math.max(onWristAt, hrvAt);
      }
    }
  }

  let spo2 = prev.spo2;
  if (input.spo2Pct !== undefined) {
    const pct = Math.round(Number(input.spo2Pct));
    if (Number.isFinite(pct) && pct >= 70 && pct <= 100 && (!spo2 || at >= spo2.atMs)) {
      spo2 = { pct, atMs: at };
    }
  }

  let wristTemp = prev.wristTemp;
  let newTempSample: number | null = null;
  if (input.wristTempC !== undefined) {
    const c = Math.round(Number(input.wristTempC) * 10) / 10;
    if (Number.isFinite(c) && c >= 20 && c <= 45 && (!wristTemp || at >= wristTemp.atMs)) {
      const bodyRaw = input.wristBodyTempC !== undefined ? Math.round(Number(input.wristBodyTempC) * 10) / 10 : null;
      const bodyC = bodyRaw !== null && Number.isFinite(bodyRaw) && bodyRaw >= 10 && bodyRaw <= 45 ? bodyRaw : (wristTemp?.bodyC ?? null);
      const ambRaw = input.wristAmbTempC !== undefined ? Math.round(Number(input.wristAmbTempC) * 10) / 10 : null;
      const ambC = ambRaw !== null && Number.isFinite(ambRaw) && ambRaw >= 5 && ambRaw <= 45 ? ambRaw : (wristTemp?.ambC ?? null);
      if ((!wristTemp || at > wristTemp.atMs) && c >= 29 && c <= 40) newTempSample = c;
      wristTemp = { c, ...(bodyC !== null ? { bodyC } : {}), ...(ambC !== null ? { ambC } : {}), atMs: at };
    }
  }

  let pressureHpa = prev.pressureHpa;
  if (input.pressureHpa !== undefined) {
    const p = Math.round(Number(input.pressureHpa) * 10) / 10;
    if (Number.isFinite(p) && p >= 300 && p <= 1200) { pressureHpa = p; notePressure(p, at); }
  }

  let altitudeDelta = prev.altitudeDelta;
  if (input.altitudeDeltaM !== undefined) {
    const m = Math.round(Number(input.altitudeDeltaM) * 10) / 10;
    if (Number.isFinite(m) && Math.abs(m) <= 500) {
      altitudeDelta = Math.abs(m) >= 1.2 ? { m, atMs: at } : null;
    }
  }

  let pressureTrend3hHpa = prev.pressureTrend3hHpa;
  if (input.pressureTrend3hHpa !== undefined) {
    const tr = Math.round(Number(input.pressureTrend3hHpa) * 10) / 10;
    if (Number.isFinite(tr) && Math.abs(tr) <= 50) pressureTrend3hHpa = tr;
  }

  let ambientLux = prev.ambientLux;
  let darkSinceAt = prev.darkSinceAt || 0;
  if (input.ambientLux !== undefined) {
    const lux = Math.round(Number(input.ambientLux));
    const luxAtRaw = Number(input.ambientLuxAt);
    const luxAt = Number.isFinite(luxAtRaw) && luxAtRaw > 0 && luxAtRaw <= now + 5 * 60_000 ? luxAtRaw : at;
    if (Number.isFinite(lux) && lux >= 0 && lux <= 200_000 && (!ambientLux || luxAt >= ambientLux.atMs)) {
      ambientLux = { lux, atMs: luxAt };
      if (lux < 5 && charging !== true && onWrist !== false) {
        if (!darkSinceAt || luxAt - (prev.ambientLux?.atMs ?? luxAt) > 40 * 60_000) darkSinceAt = luxAt;
      } else {
        darkSinceAt = 0;
      }
    }
  }
  if (charging === true || onWrist === false) darkSinceAt = 0;

  let lastWristTiltAt = prev.lastWristTiltAt || 0;
  if (typeof input.lastWristTiltAt === "number" && Number.isFinite(input.lastWristTiltAt) && input.lastWristTiltAt > lastWristTiltAt && input.lastWristTiltAt <= now + 5 * 60_000) {
    lastWristTiltAt = input.lastWristTiltAt;
  }

  let lastSigMotionAt = prev.lastSigMotionAt || 0;
  if (typeof input.lastSigMotionAt === "number" && Number.isFinite(input.lastSigMotionAt) && input.lastSigMotionAt > lastSigMotionAt && input.lastSigMotionAt <= now + 5 * 60_000) {
    lastSigMotionAt = input.lastSigMotionAt;
  }

  let watchBatteryPct = prev.watchBatteryPct;
  if (isNewest && input.batteryPct !== undefined) {
    const b = Math.round(Number(input.batteryPct));
    if (Number.isFinite(b) && b >= 0 && b <= 100) watchBatteryPct = b;
  }

  const cutoffDay = dayKey(now - KEEP_DAYS_MS);
  const dailyBaseline: DailyHealthBaselineBucket[] = (prev.dailyBaseline ?? [])
    .filter((b) => typeof b.day === "string" && b.day >= cutoffDay)
    .map((b) => ({
      day: b.day,
      hrs: [...b.hrs],
      rmssds: [...b.rmssds],
      wristTemps: [...b.wristTemps],
      ...(typeof b.lastHrAt === "number" ? { lastHrAt: b.lastHrAt } : {}),
      ...(typeof b.lastTempAt === "number" ? { lastTempAt: b.lastTempAt } : {}),
    }));

  const wornAndNotCharging = charging !== true && onWrist !== false;
  if (wornAndNotCharging && (newHrSample !== null || newRmssdSample !== null || newTempSample !== null)) {
    const dk = dayKey(at);
    let bucket = dailyBaseline.find((b) => b.day === dk);
    if (!bucket) {
      bucket = { day: dk, hrs: [], rmssds: [], wristTemps: [] };
      dailyBaseline.push(bucket);
      dailyBaseline.sort((a, b) => a.day.localeCompare(b.day));
    }
    const hrSampleAt = heartRate?.atMs ?? at;
    if (newHrSample !== null && (!bucket.lastHrAt || hrSampleAt - bucket.lastHrAt >= BASELINE_SAMPLE_GAP_MS)) {
      bucket.hrs = pushCapped(bucket.hrs, newHrSample);
      bucket.lastHrAt = hrSampleAt;
    }
    if (newRmssdSample !== null) bucket.rmssds = pushCapped(bucket.rmssds, newRmssdSample);
    if (newTempSample !== null && (!bucket.lastTempAt || at - bucket.lastTempAt >= BASELINE_SAMPLE_GAP_MS)) {
      bucket.wristTemps = pushCapped(bucket.wristTemps, newTempSample);
      bucket.lastTempAt = at;
    }
  }
  const trimmedBaseline = dailyBaseline.slice(-14);

  const source = typeof input.source === "string" && input.source.trim()
    ? input.source.trim().slice(0, 32)
    : (prev.source || "健康数据");

  return {
    sleep,
    heartRate,
    restingBpm,
    hrv,
    spo2,
    wristTemp,
    onWrist,
    onWristAt,
    charging,
    plugged,
    activityState,
    motionHint,
    cadence,
    angleDeltaDeg,
    walkRhythm,
    stillMin,
    ongoingSleepMin,
    motionMg,
    pressureHpa,
    altitudeDelta,
    pressureTrend3hHpa,
    ambientLux,
    darkSinceAt,
    lastWristTiltAt,
    lastSigMotionAt,
    watchBatteryPct,
    dailyBaseline: trimmedBaseline,
    source,
    lastAt: Math.max(prev.lastAt, at),
  };
}

function load(): HealthState {
  if (cache) return cache;
  try {
    const j = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<HealthState>;
    const rawDaily = Array.isArray(j.dailyBaseline)
      ? j.dailyBaseline
          .filter((b): b is DailyHealthBaselineBucket => !!b && typeof b.day === "string")
          .map((b) => ({
            day: b.day,
            hrs: Array.isArray(b.hrs) ? b.hrs.filter((n) => typeof n === "number" && Number.isFinite(n)).slice(-MAX_DAILY_SAMPLES) : [],
            rmssds: Array.isArray(b.rmssds) ? b.rmssds.filter((n) => typeof n === "number" && Number.isFinite(n)).slice(-MAX_DAILY_SAMPLES) : [],
            wristTemps: Array.isArray(b.wristTemps) ? b.wristTemps.filter((n) => typeof n === "number" && Number.isFinite(n)).slice(-MAX_DAILY_SAMPLES) : [],
            ...(typeof b.lastHrAt === "number" && Number.isFinite(b.lastHrAt) ? { lastHrAt: b.lastHrAt } : {}),
            ...(typeof b.lastTempAt === "number" && Number.isFinite(b.lastTempAt) ? { lastTempAt: b.lastTempAt } : {}),
          }))
          .slice(-14)
      : [];
    cache = {
      sleep: Array.isArray(j.sleep) ? mergeSleepIntervals(j.sleep) : [],
      heartRate: j.heartRate && typeof j.heartRate.bpm === "number" ? j.heartRate : null,
      restingBpm: typeof j.restingBpm === "number" ? j.restingBpm : null,
      hrv: j.hrv && typeof j.hrv.rmssdMs === "number" ? j.hrv : null,
      spo2: j.spo2 && typeof j.spo2.pct === "number" ? j.spo2 : null,
      wristTemp: j.wristTemp && typeof j.wristTemp.c === "number" ? j.wristTemp : null,
      onWrist: typeof j.onWrist === "boolean" ? j.onWrist : null,
      onWristAt: Number(j.onWristAt) || 0,
      charging: typeof j.charging === "boolean" ? j.charging : null,
      plugged: typeof j.plugged === "string" ? j.plugged : "none",
      activityState: j.activityState && VALID_ACTIVITY_STATES.has(j.activityState) ? j.activityState : null,
      motionHint: j.motionHint && VALID_MOTION_HINTS.has(j.motionHint.hint) && typeof j.motionHint.atMs === "number" ? j.motionHint : null,
      cadence: j.cadence && typeof j.cadence.spm === "number" && typeof j.cadence.atMs === "number" ? j.cadence : null,
      angleDeltaDeg: typeof j.angleDeltaDeg === "number" ? j.angleDeltaDeg : null,
      walkRhythm: typeof j.walkRhythm === "number" ? j.walkRhythm : null,
      stillMin: Number(j.stillMin) || 0,
      ongoingSleepMin: Number(j.ongoingSleepMin) || 0,
      motionMg: typeof j.motionMg === "number" ? j.motionMg : null,
      pressureHpa: typeof j.pressureHpa === "number" ? j.pressureHpa : null,
      altitudeDelta: j.altitudeDelta && typeof j.altitudeDelta.m === "number" && typeof j.altitudeDelta.atMs === "number" ? j.altitudeDelta : null,
      pressureTrend3hHpa: typeof j.pressureTrend3hHpa === "number" ? j.pressureTrend3hHpa : null,
      ambientLux: j.ambientLux && typeof j.ambientLux.lux === "number" && typeof j.ambientLux.atMs === "number" ? j.ambientLux : null,
      darkSinceAt: Number(j.darkSinceAt) || 0,
      lastWristTiltAt: Number(j.lastWristTiltAt) || 0,
      lastSigMotionAt: Number(j.lastSigMotionAt) || 0,
      watchBatteryPct: typeof j.watchBatteryPct === "number" ? j.watchBatteryPct : null,
      dailyBaseline: rawDaily,
      source: typeof j.source === "string" ? j.source : "",
      lastAt: Number(j.lastAt) || 0,
    };
  } catch {
    cache = emptyHealth();
  }
  return cache;
}

function save(s: HealthState): void {
  cache = s;
  const p = storePath();
  try {
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), "utf8");
    try { fs.renameSync(tmp, p); } catch { fs.copyFileSync(tmp, p); fs.rmSync(tmp, { force: true }); }
  } catch (e) {
    console.warn("[设备·健康] 没存上（不影响运行）：", e instanceof Error ? e.message : e);
  }
}

function fmtHm(ms: number): string {
  return appHm(ms);
}

export function judgeHealthRest(
  state: Readonly<Partial<HealthState> & Pick<HealthState, "sleep" | "source">>,
  fromMs: number,
  toMs: number,
): RestJudgement | null {
  if (!(toMs > fromMs) || !state.sleep.length) return null;
  let overlapMs = 0;
  let best: PhoneHealthSleep | null = null;
  let bestOverlap = 0;
  for (const seg of state.sleep) {
    const ov = Math.min(toMs, seg.endMs) - Math.max(fromMs, seg.startMs);
    if (ov > 0) {
      overlapMs += ov;
      if (ov > bestOverlap) {
        bestOverlap = ov;
        best = seg;
      }
    }
  }
  const spanMs = toMs - fromMs;
  if (!best || overlapMs < REST_OVERLAP_MIN_MS) return null;
  if (overlapMs / spanMs < REST_OVERLAP_RATIO && overlapMs < REST_OVERLAP_LONG_MS) return null;
  const src = best.source === "watch_actigraphy" ? "手表体动" : (state.source || "健康/手环");
  return {
    verdict: "rest",
    source: src,
    note: `${src}记录 ${fmtHm(best.startMs)}–${fmtHm(best.endMs)} 在睡觉`,
  };
}

export function handlePhoneHealth(
  input: HealthReportInput,
  now = Date.now(),
): HealthState | null {
  if (privacyOn()) return null;
  const prev = load();
  const next = mergeHealthReport(prev, input, now);
  save(next);
  const lastSleep = next.sleep[next.sleep.length - 1];
  const sleepMin = lastSleep ? Math.round((lastSleep.endMs - lastSleep.startMs) / 60_000) : 0;
  const baseline = computeHealthBaseline(next.dailyBaseline, next.restingBpm);
  const totalRmssds = next.dailyBaseline.reduce((sum, b) => sum + b.rmssds.length, 0);
  const exerting = isPhysicalExertion(
    { activityState: next.activityState, motionHint: next.motionHint?.hint ?? null, altitudeDeltaM: next.altitudeDelta?.m ?? null, altitudeAt: next.altitudeDelta?.atMs ?? 0 },
    now,
  );
  const stress = computeStressFromHrv(next.hrv, baseline, totalRmssds, next.heartRate?.bpm ?? null, next.activityState, exerting);
  const wearLabel = next.charging === true
    ? `充电中(${next.plugged})`
    : typeof next.onWrist === "boolean"
      ? (next.onWrist ? "佩戴中" : "已摘表")
      : "";
  const lightWord = next.ambientLux ? ` · 光线 ${next.ambientLux.lux}lx` : "";
  const altWord = next.altitudeDelta && Math.abs(next.altitudeDelta.m) >= 2.0 ? ` · 高度 ${next.altitudeDelta.m > 0 ? "+" : ""}${next.altitudeDelta.m}m` : "";
  const hintWord = next.motionHint && next.motionHint.hint !== "still" && next.motionHint.hint !== "light" ? ` · 动作 ${next.motionHint.hint}` : "";
  console.log(
    `[设备·健康] 收到 ${next.source} 摘要：睡眠 ${next.sleep.length} 段` +
    `${sleepMin ? `（最近 ${sleepMin} 分钟）` : ""}` +
    `${next.heartRate ? ` · 心率 ${next.heartRate.bpm} bpm` : ""}` +
    `${next.hrv ? ` · HRV ${next.hrv.rmssdMs}ms` : ""}` +
    `${stress ? ` · 压力 ${stress.score}(${stress.level})` : ""}` +
    `${next.wristTemp ? ` · 腕温 ${next.wristTemp.c}°C${typeof next.wristTemp.ambC === "number" ? `(环${next.wristTemp.ambC}°C)` : ""}` : ""}` +
    `${lightWord}${altWord}${hintWord}` +
    `${wearLabel ? ` · ${wearLabel}` : ""}`,
  );
  return next;
}

export function healthSummaryView(now = Date.now(), privacyEnabled = privacyOn()): HealthSummaryView {
  if (privacyEnabled) return emptySummaryView();
  const s = load();
  if (!s.lastAt) return emptySummaryView();

  const recentSleep = [...s.sleep].reverse().find((seg) => now - seg.endMs <= 48 * 3_600_000);
  const lastSleepMin = recentSleep ? Math.round((recentSleep.endMs - recentSleep.startMs) / 60_000) : 0;
  const lastSleepRange = recentSleep ? `${fmtHm(recentSleep.startMs)}–${fmtHm(recentSleep.endMs)}` : "";
  const hrFresh = s.heartRate && now - s.heartRate.atMs <= HEALTH_FRESH_MS ? s.heartRate : null;
  const hrvFresh = s.hrv && now - s.hrv.atMs <= HEALTH_FRESH_MS ? s.hrv : null;
  const spo2Fresh = s.spo2 && now - s.spo2.atMs <= HEALTH_FRESH_MS ? s.spo2 : null;
  const tempFresh = s.wristTemp && now - s.wristTemp.atMs <= HEALTH_FRESH_MS ? s.wristTemp : null;
  const wearFresh = s.onWrist !== null && now - s.onWristAt <= HEALTH_FRESH_MS ? s.onWrist : null;
  const recentStateFresh = now - s.lastAt <= HEALTH_FRESH_MS;
  const motionFresh = s.motionHint && now - s.motionHint.atMs <= WATCH_MOTION_FRESH_MS ? s.motionHint : null;
  const cadenceFresh = s.cadence && now - s.cadence.atMs <= WATCH_MOTION_FRESH_MS ? s.cadence : null;
  const altFresh = s.altitudeDelta && now - s.altitudeDelta.atMs <= WATCH_MOTION_FRESH_MS ? s.altitudeDelta : null;
  const luxFresh = s.ambientLux && now - s.ambientLux.atMs <= WATCH_LIGHT_FRESH_MS ? s.ambientLux : null;
  const lightEnv = luxFresh ? classifyLightEnv(luxFresh.lux) : null;
  const darkMin = lightEnv === "dark" && s.darkSinceAt > 0 && now >= s.darkSinceAt
    ? Math.max(0, Math.round((now - s.darkSinceAt) / 60_000))
    : 0;
  const baseline = computeHealthBaseline(s.dailyBaseline, s.restingBpm);
  const totalRmssds = s.dailyBaseline.reduce((sum, b) => sum + b.rmssds.length, 0);
  const exertingNow = isPhysicalExertion(
    { activityState: recentStateFresh ? s.activityState : null, motionHint: motionFresh?.hint ?? null, altitudeDeltaM: altFresh?.m ?? null, altitudeAt: altFresh?.atMs ?? 0 },
    now,
  );
  const stress = hrvFresh
    ? computeStressFromHrv(hrvFresh, baseline, totalRmssds, hrFresh?.bpm ?? null, recentStateFresh ? s.activityState : null, exertingNow)
    : null;
  const wristBodyTempC = typeof tempFresh?.bodyC === "number" ? tempFresh.bodyC : null;
  const wristAmbTempC = typeof tempFresh?.ambC === "number" ? tempFresh.ambC : null;
  const wristTempDeltaC = tempFresh && wristAmbTempC !== null
    ? Math.round((tempFresh.c - wristAmbTempC) * 10) / 10
    : null;

  return {
    configured: true,
    lastSleepMin,
    lastSleepRange,
    lastSleepEndAt: recentSleep?.endMs ?? 0,
    heartRateBpm: hrFresh?.bpm ?? null,
    heartRateAt: hrFresh?.atMs ?? 0,
    restingBpm: s.restingBpm ?? baseline.restingBpm,
    spo2Pct: spo2Fresh?.pct ?? null,
    spo2At: spo2Fresh?.atMs ?? 0,
    wristTempC: tempFresh?.c ?? null,
    wristBodyTempC,
    wristAmbTempC,
    wristTempDeltaC,
    wristTempAt: tempFresh?.atMs ?? 0,
    onWrist: wearFresh,
    onWristAt: wearFresh !== null ? s.onWristAt : 0,
    charging: recentStateFresh ? s.charging : null,
    plugged: recentStateFresh ? s.plugged : "none",
    activityState: recentStateFresh ? s.activityState : null,
    motionHint: recentStateFresh && s.charging !== true && s.onWrist !== false ? (motionFresh?.hint ?? null) : null,
    cadenceSpm: recentStateFresh && s.charging !== true && s.onWrist !== false ? (cadenceFresh?.spm ?? null) : null,
    angleDeltaDeg: recentStateFresh ? s.angleDeltaDeg : null,
    walkRhythm: recentStateFresh ? s.walkRhythm : null,
    stillMin: recentStateFresh ? s.stillMin : 0,
    ongoingSleepMin: recentStateFresh ? (s.ongoingSleepMin ?? 0) : 0,
    hrvRmssdMs: hrvFresh?.rmssdMs ?? null,
    hrvSdnnMs: hrvFresh?.sdnnMs ?? null,
    hrvAt: hrvFresh?.atMs ?? 0,
    stressScore: stress?.score ?? null,
    stressLevel: stress?.level ?? null,
    baseline,
    pressureHpa: s.pressureHpa,
    altitudeDeltaM: altFresh?.m ?? null,
    altitudeAt: altFresh?.atMs ?? 0,
    pressureTrend3hHpa: recentStateFresh ? s.pressureTrend3hHpa : null,
    ambientLux: luxFresh?.lux ?? null,
    ambientLuxAt: luxFresh?.atMs ?? 0,
    lightEnv,
    darkMin,
    lastWristTiltAt: s.lastWristTiltAt || 0,
    lastSigMotionAt: s.lastSigMotionAt || 0,
    watchBatteryPct: s.watchBatteryPct,
    source: s.source,
    at: s.lastAt,
  };
}

export function isLightsOutResting(
  now = Date.now(),
  privacyEnabled = privacyOn(),
  viewOverride?: HealthSummaryView,
): boolean {
  if (privacyEnabled) return false;
  const v = viewOverride ?? healthSummaryView(now, false);
  if (!v.configured || v.charging === true || v.onWrist !== true) return false;
  if (v.lightEnv !== "dark") return false;
  return v.stillMin >= 10 || v.darkMin >= 10;
}

const EXTERNAL_SLEEP_TTL_MS = 45 * 60_000;
let externalSleepOnset: { source: string; atMs: number; detail: string } | null = null;

const HEALTH_APP_CUE_RE = /(?:health|wear|fitness|watch|band|sleep|运动健康|健康|手环|手表|睡眠)/i;
const SLEEP_ONSET_NOTIFY_RE = /(?:检测到(?:你|您)?(?:已|已经)?入睡|已(?:经)?入睡|进入睡眠(?:状态|模式)|(?:入睡|睡着).{0,8}(?:暂停|停止|关闭).{0,6}(?:播放|音乐|音频)|sleep\s*detected|asleep.{0,16}paused)/i;
const SLEEP_NOTIFY_EXCLUDE_RE = /(?:该睡觉|准备睡觉|就寝提醒|睡眠报告|昨晚睡眠|睡眠评分|睡眠分析|睡眠质量|睡眠建议|闹钟|起床)/i;

export function detectHealthAppSleepNotification(
  pkg: string,
  app: string,
  title = "",
  text = "",
): { matched: boolean; detail: string } {
  if (!HEALTH_APP_CUE_RE.test(`${pkg} ${app}`)) return { matched: false, detail: "" };
  const combined = `${title} ${text}`.replace(/\s+/g, " ").trim();
  if (!combined || SLEEP_NOTIFY_EXCLUDE_RE.test(combined)) return { matched: false, detail: "" };
  if (!SLEEP_ONSET_NOTIFY_RE.test(combined)) return { matched: false, detail: "" };
  return { matched: true, detail: combined.slice(0, 60) };
}

export function noteExternalSleepOnset(source: string, atMs = Date.now(), detail = ""): void {
  if (privacyOn()) return;
  externalSleepOnset = { source: source || "系统健康", atMs, detail };
  noteEnvActivityMode("sleep", atMs);
}

export function clearExternalSleepOnset(): void {
  externalSleepOnset = null;
}

export function isLikelySleepingNow(
  now = Date.now(),
  opts: {
    privacyEnabled?: boolean;
    pcInputActive?: boolean;
    phoneScreenOn?: boolean;
    seatState?: import("./envState").SeatState;
    minStillMin?: number;
    viewOverride?: HealthSummaryView;
  } = {},
): boolean {
  if (opts.privacyEnabled ?? privacyOn()) return false;
  if (opts.pcInputActive) return false;
  if (opts.phoneScreenOn) return false;
  if (opts.seatState === "owner") return false;
  const v = opts.viewOverride ?? healthSummaryView(now, false);

  if (externalSleepOnset && now >= externalSleepOnset.atMs && now - externalSleepOnset.atMs <= EXTERNAL_SLEEP_TTL_MS) {
    const wokeByWatch =
      (v.lastWristTiltAt > externalSleepOnset.atMs + 60_000)
      || (v.lastSigMotionAt > externalSleepOnset.atMs + 60_000)
      || (v.at > externalSleepOnset.atMs + 60_000 && v.activityState === "active");
    if (!wokeByWatch) return true;
  }

  if (!v.configured || v.charging === true || v.onWrist !== true) return false;
  if (!v.at || now - v.at > 25 * 60_000) return false;
  const minStill = Math.max(10, opts.minStillMin ?? 20);
  const effectiveStill = Math.max(v.ongoingSleepMin ?? 0, v.activityState === "still" ? v.stillMin : 0);
  if (effectiveStill < minStill) return false;
  if (v.activityState === "active") return false;
  if (v.lastWristTiltAt > 0 && now - v.lastWristTiltAt <= 10 * 60_000) return false;
  if (v.lastSigMotionAt > 0 && now - v.lastSigMotionAt <= 10 * 60_000) return false;
  if (typeof v.heartRateBpm === "number") {
    const restFloor = (typeof v.restingBpm === "number" ? v.restingBpm : 60) + 6;
    const typicalCap = v.baseline?.hrBaselineReady && typeof v.baseline.typicalBpm === "number"
      ? Math.max(restFloor, Math.round(v.baseline.typicalBpm * 0.92))
      : null;
    const restCap = typeof v.restingBpm === "number" ? v.restingBpm + 12 : 76;
    const ceiling = typicalCap !== null ? Math.min(typicalCap, restCap) : restCap;
    if (v.heartRateBpm > ceiling) return false;
  }
  return true;
}

export function watchSleepDiagHint(now = Date.now(), privacyEnabled = privacyOn()): string {
  if (privacyEnabled) return "";
  if (externalSleepOnset && now >= externalSleepOnset.atMs && now - externalSleepOnset.atMs <= EXTERNAL_SLEEP_TTL_MS) {
    return `${externalSleepOnset.source}已检出入睡`;
  }
  const s = load();
  if (!s.lastAt) return "未收到手表体动";
  const watchActAt = Math.max(
    s.motionHint?.atMs ?? 0,
    s.ambientLux?.atMs ?? 0,
    s.source !== "HealthConnect" ? s.lastAt : 0,
  );
  if (!watchActAt) return "手表体动未上报";
  const staleMin = Math.floor((now - watchActAt) / 60_000);
  if (staleMin > 30) {
    const hr = staleMin >= 60 ? `${Math.floor(staleMin / 60)}小时` : `${staleMin}分钟`;
    return `手表体动已${hr}未同步`;
  }
  if (s.charging === true) return "手表充电中";
  if (s.onWrist === false) return "未佩戴手表";
  const effStill = Math.max(s.ongoingSleepMin ?? 0, s.activityState === "still" ? s.stillMin : 0);
  if (effStill > 0) return `手表入睡静止 ${effStill}/20 分钟`;
  return `手表=${s.activityState || "未知"}`;
}

export function watchMotionSignals(now = Date.now(), privacyEnabled = privacyOn()) {
  if (privacyEnabled) return null;
  const s = load();
  if (!s.lastAt || now - s.lastAt > WATCH_LIVE_FRESH_MS) return null;
  const baseline = computeHealthBaseline(s.dailyBaseline, s.restingBpm);
  return {
    onWrist: s.onWrist,
    charging: s.charging,
    activityState: s.activityState,
    motionMg: s.motionMg,
    cadenceSpm: s.cadence && now - s.cadence.atMs <= WATCH_MOTION_FRESH_MS ? s.cadence.spm : null,
    angleDeltaDeg: s.angleDeltaDeg,
    walkRhythm: s.walkRhythm,
    motionHint: s.motionHint && now - s.motionHint.atMs <= WATCH_MOTION_FRESH_MS ? s.motionHint.hint : null,
    altitudeDeltaM: s.altitudeDelta && now - s.altitudeDelta.atMs <= WATCH_MOTION_FRESH_MS ? s.altitudeDelta.m : null,
    altitudeAt: s.altitudeDelta?.atMs ?? 0,
    ambientLux: s.ambientLux && now - s.ambientLux.atMs <= WATCH_LIGHT_FRESH_MS ? s.ambientLux.lux : null,
    ambientLuxAt: s.ambientLux?.atMs ?? 0,
    heartRateBpm: s.heartRate && now - s.heartRate.atMs <= WATCH_METRIC_FRESH_MS ? s.heartRate.bpm : null,
    heartRateAt: s.heartRate?.atMs ?? 0,
    restingBpm: s.restingBpm ?? baseline.restingBpm,
    at: s.lastAt,
  };
}

export function readWatchPresence(state: Readonly<HealthState>, now: number): PresenceReading | null {
  if (!state.lastAt || now - state.lastAt > WATCH_LIVE_FRESH_MS) return null;
  if (state.charging === true || state.onWrist !== true) return null;
  if (state.activityState === "active") {
    const hr = state.heartRate && now - state.heartRate.atMs <= WATCH_METRIC_FRESH_MS ? state.heartRate.bpm : null;
    return { presence: "active", note: hr ? `手表佩戴中正在活动（心率 ${hr} bpm）` : "手表佩戴中正在活动" };
  }
  if (state.activityState === "light") {
    return { presence: "active", note: "手表佩戴中轻度活动" };
  }
  if ((state.lastWristTiltAt ?? 0) > 0 && now - state.lastWristTiltAt <= WATCH_GESTURE_FRESH_MS) {
    return { presence: "active", note: "刚刚抬腕看过手表" };
  }
  if ((state.lastSigMotionAt ?? 0) > 0 && now - state.lastSigMotionAt <= WATCH_GESTURE_FRESH_MS) {
    return { presence: "active", note: "手表感知刚起身走动" };
  }
  return null;
}

export function readWatchObservation(state: Readonly<HealthState>, now: number): Observation[] {
  if (!state.lastAt || now - state.lastAt > WATCH_LIVE_FRESH_MS) return [];
  if (state.charging === true || state.onWrist !== true) return [];
  if (state.activityState !== "active") return [];
  const hr = state.heartRate && now - state.heartRate.atMs <= WATCH_METRIC_FRESH_MS ? state.heartRate.bpm : null;
  return [{
    source: "手表",
    scope: "person",
    subject: "owner",
    kind: "activity",
    basis: "watch",
    value: "在活动",
    ...(hr ? { detail: `心率 ${hr} bpm` } : {}),
    confidence: 0.45,
    at: state.lastAt,
    extra: { activityState: "active", ...(hr ? { heartRateBpm: hr } : {}) },
  }];
}

export function watchHealthEvidence(
  now = Date.now(),
  privacyEnabled = privacyOn(),
  viewOverride?: HealthSummaryView,
): Evidence[] {
  if (privacyEnabled) return [];
  const v = viewOverride ?? healthSummaryView(now, false);
  if (!v.configured || !v.at || now - v.at > WATCH_LIVE_FRESH_MS) return [];
  if (v.charging === true) {
    return [{ source: "手表体征", device: "手表", claim: "手表正在充电（未佩戴）", at: v.at, note: "充电中不代表人在不在" }];
  }
  if (v.onWrist === false) {
    return [{ source: "手表体征", device: "手表", claim: "手表已摘下", at: v.at, note: "摘表不代表人在不在" }];
  }
  if (v.onWrist !== true) return [];

  const parts: string[] = [];
  if (v.activityState === "active") parts.push("佩戴中·正在活动");
  else if (v.activityState === "light") parts.push("佩戴中·轻度活动");
  else if (v.stillMin >= 20) parts.push(`佩戴中·已静止 ${v.stillMin} 分钟`);
  else parts.push("佩戴中");

  if (typeof v.altitudeDeltaM === "number" && Math.abs(v.altitudeDeltaM) >= 2.8 && v.altitudeAt > 0 && now - v.altitudeAt <= WATCH_MOTION_FRESH_MS) {
    parts.push(v.altitudeDeltaM > 0 ? `刚爬升约 ${Math.round(v.altitudeDeltaM)} 米` : `刚下降约 ${Math.round(Math.abs(v.altitudeDeltaM))} 米`);
  }
  if (isLightsOutResting(now, false, v)) {
    parts.push("已熄灯且手腕静止（可能准备睡了）");
  } else if (v.lightEnv === "outdoor") {
    parts.push("室外强光环境");
  }

  if (v.heartRateBpm !== null && now - v.heartRateAt <= WATCH_METRIC_FRESH_MS) {
    const elevated = isHeartRateElevated(v, now);
    if (v.activityState === "active" || elevated) {
      parts.push(`心率 ${v.heartRateBpm} bpm${elevated ? `（高于本人日常区间）` : ""}`);
    }
  }
  if (v.stressLevel === "偏高" && v.hrvAt > 0 && now - v.hrvAt <= WATCH_HRV_FRESH_MS) {
    parts.push(`压力${v.stressLevel}${v.stressScore !== null ? `(${v.stressScore})` : ""}`);
  }
  return [{ source: "手表体征", device: "手表", claim: parts.join("，"), at: v.at, note: "体征只作参考，不代表他在做什么" }];
}

const HEALTH_ASK_RE = /心率|心跳|脉搏|hrv|压力|紧张|累|困|睡|熬夜|体温|腕温|发烧|血氧|手表|电量|久坐|身体|状态|健康|头晕|难受|光线|熄灯|暗|室外|太阳|爬楼|气压|步频|骑行|骑车|跑步|走路/i;

export function healthContextLine(
  now = Date.now(),
  userText = "",
  privacyEnabled = privacyOn(),
  viewOverride?: HealthSummaryView,
): string {
  if (privacyEnabled) return "";
  const v = viewOverride ?? healthSummaryView(now, false);
  if (!v.configured) return "";

  const asked = HEALTH_ASK_RE.test(userText);
  const parts: string[] = [];

  if (v.at > 0 && now - v.at <= WATCH_LIVE_FRESH_MS) {
    if (v.charging === true) parts.push("手表充电中");
    else if (v.onWrist === false) parts.push("手表未佩戴");
    else if (v.onWrist === true) {
      if (v.activityState === "active") parts.push("戴着手表正在活动");
      else if (v.activityState === "light") parts.push("戴着手表轻度活动");
      else if (v.stillMin >= 45) parts.push(`戴着手表已连续静止约 ${v.stillMin} 分钟`);
      else if (asked) parts.push("手表佩戴中");
    }
  }

  const hrWindow = asked ? WATCH_HRV_FRESH_MS : WATCH_METRIC_FRESH_MS;
  if (v.heartRateBpm !== null && v.heartRateAt > 0 && now - v.heartRateAt <= hrWindow) {
    const elevated = isHeartRateElevated(v);
    if (asked) {
      const baseNote = v.baseline.hrBaselineReady && v.baseline.typicalHighBpm !== null
        ? `（本人日常约 ${v.restingBpm ?? v.baseline.typicalBpm}–${v.baseline.typicalHighBpm}${elevated ? "，此刻明显偏高" : "，属本人常态"}）`
        : `（个人日常心率基线还在收集中：已记录 ${Math.max(1, v.baseline.sampleDays)}/${HR_BASELINE_MIN_DAYS} 天，先不按通用标准判偏高）`;
      parts.push(`心率 ${v.heartRateBpm} bpm${baseNote}`);
    } else if (elevated) {
      parts.push(`心率 ${v.heartRateBpm} bpm（明显高于本人日常上沿 ${v.baseline.typicalHighBpm ?? v.restingBpm}）`);
    }
  }

  if (v.hrvRmssdMs !== null && v.hrvAt > 0 && now - v.hrvAt <= WATCH_HRV_FRESH_MS) {
    const notableStress = v.stressLevel === "偏高";
    if (notableStress || asked) {
      const stressPart = v.stressLevel ? `，压力${v.stressLevel}${v.stressScore !== null ? `(${v.stressScore})` : ""}` : "";
      parts.push(`HRV ${v.hrvRmssdMs}ms${stressPart}`);
    }
  }

  if (v.wristTempC !== null && v.wristTempAt > 0 && now - v.wristTempAt <= WATCH_HRV_FRESH_MS) {
    const delta = v.baseline.wristTempC !== null ? Math.round((v.wristTempC - v.baseline.wristTempC) * 10) / 10 : null;
    const coldAmbientCooling = delta !== null && delta <= -0.8 && v.wristAmbTempC !== null && v.wristAmbTempC < 22;
    if (((delta !== null && Math.abs(delta) >= 0.8) && !coldAmbientCooling) || asked) {
      const ambNote = v.wristAmbTempC !== null ? `，环参 ${v.wristAmbTempC}°C` : "";
      const baseDelta = delta !== null && Math.abs(delta) >= 0.5 ? `，较个人基线 ${delta > 0 ? "+" : ""}${delta}°C` : "";
      parts.push(`腕温 ${v.wristTempC}°C${ambNote || baseDelta ? `（${[ambNote.replace(/^，/, ""), baseDelta.replace(/^，/, "")].filter(Boolean).join("，")}）` : ""}`);
    }
  }

  if (v.lightEnv === "dark" && (v.stillMin >= 10 || v.darkMin >= 10 || asked)) {
    parts.push(`环境很暗（约 ${v.ambientLux ?? 0} lux，像是已熄灯）`);
  } else if (v.lightEnv === "outdoor" && (asked || v.activityState === "active")) {
    parts.push("当前处于室外强光环境");
  } else if (asked && typeof v.ambientLux === "number") {
    parts.push(`环境光线约 ${v.ambientLux} lux（${v.lightEnv === "indoor" ? "室内" : "室外"}）`);
  }

  if (typeof v.altitudeDeltaM === "number" && Math.abs(v.altitudeDeltaM) >= 2.8 && v.altitudeAt > 0 && now - v.altitudeAt <= WATCH_MOTION_FRESH_MS) {
    parts.push(v.altitudeDeltaM > 0 ? `刚才爬升了约 ${Math.round(v.altitudeDeltaM)} 米` : `刚才下降了约 ${Math.round(Math.abs(v.altitudeDeltaM))} 米`);
  } else if (asked && typeof v.pressureTrend3hHpa === "number" && v.pressureTrend3hHpa <= -2.0) {
    parts.push(`近 3 小时气压下降 ${Math.abs(v.pressureTrend3hHpa)} hPa（可能变天）`);
  }

  if (v.spo2Pct !== null && v.spo2At > 0 && now - v.spo2At <= WATCH_HRV_FRESH_MS) {
    if (v.spo2Pct < 95 || asked) parts.push(`血氧 ${v.spo2Pct}%`);
  }

  const sleepFresh = !v.lastSleepEndAt || now - v.lastSleepEndAt <= 18 * 3_600_000;
  if (v.lastSleepRange && v.lastSleepMin >= 30 && (sleepFresh || asked)) {
    const h = Math.floor(v.lastSleepMin / 60);
    const m = v.lastSleepMin % 60;
    const dur = h > 0 ? `${h}小时${m ? `${m}分` : ""}` : `${m}分`;
    parts.push(`最近睡眠 ${v.lastSleepRange}（约 ${dur}）`);
  }

  if (v.watchBatteryPct !== null && v.at > 0 && now - v.at <= (asked ? HEALTH_FRESH_MS : WATCH_METRIC_FRESH_MS)) {
    if ((v.watchBatteryPct <= 15 && v.charging !== true) || asked) {
      parts.push(`手表电量 ${v.watchBatteryPct}%${v.charging ? "（充电中）" : ""}`);
    }
  }

  return parts.join("；");
}

export interface WatchCareCue {
  kind: "high_stress" | "sedentary" | "short_sleep" | "low_battery";
  note: string;
  prompt: string;
  cooldownMs: number;
}

export function watchCareCues(
  now = Date.now(),
  privacyEnabled = privacyOn(),
  viewOverride?: HealthSummaryView,
): WatchCareCue[] {
  if (privacyEnabled) return [];
  const v = viewOverride ?? healthSummaryView(now, false);
  if (!v.configured) return [];
  const out: WatchCareCue[] = [];

  if (
    v.onWrist === true &&
    v.charging !== true &&
    v.activityState !== "active" &&
    v.stressLevel === "偏高" &&
    (v.stressScore ?? 0) >= 78 &&
    v.hrvAt > 0 &&
    now - v.hrvAt <= WATCH_METRIC_FRESH_MS
  ) {
    const hrNote = v.heartRateBpm !== null && now - v.heartRateAt <= WATCH_METRIC_FRESH_MS && isHeartRateElevated(v)
      ? `（心率也明显高于他本人的日常区间）`
      : "";
    out.push({
      kind: "high_stress",
      note: `手表体征显示压力偏高（${v.stressScore}）`,
      prompt: `手表体征显示主人刚才压力偏高${hrNote}。请用自然轻柔的口吻关心一句（比如问问是不是太累或绷太紧了，要不要缓口气），绝不报压力分数或具体心率数字，绝不下医疗诊断，别显得在监控他。`,
      cooldownMs: 6 * 3_600_000,
    });
  }

  const lightsOut = isLightsOutResting(now, false, v);
  const justMoved = (v.lastSigMotionAt ?? 0) > 0 && now - (v.lastSigMotionAt ?? 0) <= WATCH_GESTURE_FRESH_MS;

  if (
    !lightsOut &&
    !justMoved &&
    v.onWrist === true &&
    v.charging !== true &&
    v.activityState === "still" &&
    v.stillMin >= 90 &&
    v.at > 0 &&
    now - v.at <= WATCH_LIVE_FRESH_MS
  ) {
    out.push({
      kind: "sedentary",
      note: `戴表连续静止约 ${v.stillMin} 分钟`,
      prompt: `手表显示主人戴着表已经连续坐着/静止约 ${v.stillMin} 分钟没动了。请自然轻柔地提醒一句起来走两步、喝口水或活动下肩颈，别报精确分钟数，别像闹钟说教。`,
      cooldownMs: 3 * 3_600_000,
    });
  }

  if (
    (v.lastSleepEndAt ?? 0) > 0 &&
    now - (v.lastSleepEndAt ?? 0) <= 6 * 3_600_000 &&
    v.lastSleepMin >= 60 &&
    v.lastSleepMin < 330
  ) {
    const h = Math.floor(v.lastSleepMin / 60);
    const m = v.lastSleepMin % 60;
    out.push({
      kind: "short_sleep",
      note: `最近一段睡眠偏短（${v.lastSleepRange}）`,
      prompt: `手表/健康记录显示主人刚结束的那段睡眠只有约 ${h} 小时${m ? ` ${m} 分钟` : ""}（${v.lastSleepRange}），偏短。请自然暖心地轻问一句精神还行不行、今天别太拼，别像查岗念报表。`,
      cooldownMs: 12 * 3_600_000,
    });
  }

  if (
    !lightsOut &&
    v.watchBatteryPct !== null &&
    v.watchBatteryPct <= 15 &&
    v.charging !== true &&
    v.at > 0 &&
    now - v.at <= WATCH_METRIC_FRESH_MS
  ) {
    out.push({
      kind: "low_battery",
      note: `手表电量仅剩 ${v.watchBatteryPct}%`,
      prompt: `主人的手表电量只剩约 ${v.watchBatteryPct}% 了，顺嘴轻提醒一句记得充电就好，别啰嗦。`,
      cooldownMs: 8 * 3_600_000,
    });
  }

  return out;
}

export function watchCareCue(
  now = Date.now(),
  privacyEnabled = privacyOn(),
  viewOverride?: HealthSummaryView,
): WatchCareCue | null {
  return watchCareCues(now, privacyEnabled, viewOverride)[0] ?? null;
}

export function mergeBackfillSleep(sleep: readonly PhoneHealthSleep[], now = Date.now()): number {
  if (privacyOn() || !Array.isArray(sleep) || !sleep.length) return 0;
  const st = load();
  const valid = sleep.filter(
    (seg) =>
      Number.isFinite(seg?.startMs) &&
      Number.isFinite(seg?.endMs) &&
      seg.endMs > seg.startMs &&
      seg.endMs - seg.startMs >= MIN_SLEEP_MS &&
      seg.endMs - seg.startMs <= MAX_SLEEP_MS &&
      seg.endMs <= now + 60_000,
  );
  if (!valid.length) return 0;
  const before = st.sleep.length;
  st.sleep = mergeSleepIntervals([...st.sleep, ...valid], now).filter((seg) => seg.endMs > now - KEEP_DAYS_MS);
  save(st);
  return Math.max(0, st.sleep.length - before);
}

export function sleepSegmentsForDay(dayKey: string, tz: string): PhoneHealthSleep[] {
  if (privacyOn()) return [];
  const toDay = (ms: number) => new Date(ms).toLocaleDateString("sv-SE", { timeZone: tz });
  return load().sleep.filter((seg) => toDay(seg.endMs) === dayKey || toDay(seg.startMs) === dayKey);
}

export function sleepSegmentsInWindow(startMs: number, endMs: number): PhoneHealthSleep[] {
  if (privacyOn()) return [];
  return load().sleep.filter((seg) => seg.endMs >= startMs && seg.startMs <= endMs);
}

export function startHealthRestSource(): void {
  if (restUnregister) return;
  restUnregister = registerRestSource({
    name: "手环/健康睡眠",
    judge: (fromMs, toMs) => (privacyOn() ? null : judgeHealthRest(load(), fromMs, toMs)),
  });
}

export function startHealthSignals(): void {
  if (!presenceUnregister) {
    presenceUnregister = registerPresenceSource({
      name: "手表",
      scope: "person",
      read: (now) => (privacyOn() ? null : readWatchPresence(load(), now)),
    });
  }
  if (!obsUnregister) {
    obsUnregister = registerObservationSource({
      name: "手表",
      read: (now) => (privacyOn() ? [] : readWatchObservation(load(), now)),
    });
  }
}

export function _resetHealthForTest(): void {
  cache = null;
  externalSleepOnset = null;
  if (restUnregister) {
    restUnregister();
    restUnregister = null;
  }
  if (presenceUnregister) {
    presenceUnregister();
    presenceUnregister = null;
  }
  if (obsUnregister) {
    obsUnregister();
    obsUnregister = null;
  }
}
