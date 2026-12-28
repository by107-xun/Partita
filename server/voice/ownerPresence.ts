import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";
import { cosine, embed } from "../speaker";

export const PRESENCE_RATE = 16000;
export const PRESENCE_WINDOW_SEC = 3.0;
export const PRESENCE_HOP_SEC = 1.5;

export interface PresenceConditionEdges {
  nearDbfs: number;
  noisySnrDb: number;
}

export const DEFAULT_PRESENCE_EDGES: PresenceConditionEdges = {
  nearDbfs: -32.0,
  noisySnrDb: 12.0,
};

export interface PresenceCalibrationRule {
  minYes: number;
  minNo: number;
  minDays: number;
  guard: number;
}

export const DEFAULT_PRESENCE_CAL_RULE: PresenceCalibrationRule = {
  minYes: 5,
  minNo: 5,
  minDays: 2,
  guard: 0.02,
};

export interface PresenceConditionInfo {
  device: string;
  field: "near" | "far";
  noise: "quiet" | "noisy";
  key: string;
  levelDbfs: number;
  floorDbfs: number;
  snrDb: number;
}

export interface PresenceWindowScore {
  from: number;
  to: number;
  sim: number;
  conditionKey: string;
  field: "near" | "far";
  noise: "quiet" | "noisy";
  state: "present" | "below" | "uncalibrated";
  threshold: number | null;
}

export interface OwnerPresenceSummary {
  present: boolean;
  calibrated: boolean;
  windowCount: number;
  hitCount: number;
  peakSim: number;
  topWindows: PresenceWindowScore[];
}

export interface PresenceAnswerRecord {
  conditionKey: string;
  sim: number;
  answer: "yes" | "no" | "unclear";
  dayKey: string;
  at: string;
}

export interface PresenceCalibrationFile {
  edges: PresenceConditionEdges;
  rule: PresenceCalibrationRule;
  answers: PresenceAnswerRecord[];
  byCondition: Record<string, {
    threshold: number;
    yesCount: number;
    noCount: number;
    dayCount: number;
    updatedAt: string;
  }>;
}

let calFileOverride: string | null = null;
export function _setPresenceCalFileForTest(p: string | null): void {
  calFileOverride = p;
}
function calFilePath(): string {
  return calFileOverride ?? dataPath("owner-presence-cal.json");
}

export function presenceWindows(
  frameCount: number,
  rate = PRESENCE_RATE,
  windowSec = PRESENCE_WINDOW_SEC,
  hopSec = PRESENCE_HOP_SEC,
): [number, number][] {
  const size = Math.round(windowSec * rate);
  const step = Math.max(1, Math.round(hopSec * rate));
  if (frameCount < size) return [];
  const last = frameCount - size;
  const starts: number[] = [];
  for (let s = 0; s <= last; s += step) starts.push(s);
  if (starts[starts.length - 1] !== last) starts.push(last);
  return starts.map((s) => [s, s + size]);
}

function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return -100;
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export function measurePresenceCondition(
  samples: Float32Array,
  device: string,
  edges: PresenceConditionEdges = DEFAULT_PRESENCE_EDGES,
  rate = PRESENCE_RATE,
): PresenceConditionInfo {
  const cleanDev = (String(device || "unknown").trim().toLowerCase() || "unknown").slice(0, 32);
  const frameLen = Math.max(1, Math.round(rate * 0.1));
  const nFrames = Math.floor(samples.length / frameLen);
  const levels: number[] = [];
  if (nFrames <= 0) {
    levels.push(-100);
  } else {
    for (let f = 0; f < nFrames; f++) {
      let sumSq = 0;
      const base = f * frameLen;
      for (let i = 0; i < frameLen; i++) {
        const v = samples[base + i];
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / frameLen);
      levels.push(20 * Math.log10(Math.max(rms, 1e-9)));
    }
  }
  levels.sort((a, b) => a - b);
  const level = percentile(levels, 90);
  const floor = percentile(levels, 10);
  const snr = level - floor;
  const field: "near" | "far" = level >= edges.nearDbfs ? "near" : "far";
  const noise: "quiet" | "noisy" = snr < edges.noisySnrDb ? "noisy" : "quiet";
  return {
    device: cleanDev,
    field,
    noise,
    key: `${cleanDev}|${field}|${noise}`,
    levelDbfs: Number(level.toFixed(2)),
    floorDbfs: Number(floor.toFixed(2)),
    snrDb: Number(snr.toFixed(2)),
  };
}

export function passesPresenceQuality(samples: Float32Array, cond: PresenceConditionInfo): boolean {
  if (!samples.length || cond.levelDbfs < -50) return false;
  let clipped = 0;
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]) >= 0.98) clipped++;
  }
  return clipped / samples.length < 0.005;
}

export function loadPresenceCalibration(): PresenceCalibrationFile {
  try {
    const f = calFilePath();
    if (fs.existsSync(f)) {
      const parsed = JSON.parse(fs.readFileSync(f, "utf8")) as PresenceCalibrationFile;
      if (parsed && typeof parsed === "object" && parsed.byCondition) return parsed;
    }
  } catch {  }
  return {
    edges: { ...DEFAULT_PRESENCE_EDGES },
    rule: { ...DEFAULT_PRESENCE_CAL_RULE },
    answers: [],
    byCondition: {},
  };
}

export function recomputePresenceThresholds(
  answers: readonly PresenceAnswerRecord[],
  rule: PresenceCalibrationRule = DEFAULT_PRESENCE_CAL_RULE,
): PresenceCalibrationFile["byCondition"] {
  const grouped = new Map<string, PresenceAnswerRecord[]>();
  for (const a of answers) {
    if (a.answer !== "yes" && a.answer !== "no") continue;
    const list = grouped.get(a.conditionKey) ?? [];
    list.push(a);
    grouped.set(a.conditionKey, list);
  }
  const byCondition: PresenceCalibrationFile["byCondition"] = {};
  const now = new Date().toISOString();
  for (const [key, list] of grouped) {
    const yes = list.filter((x) => x.answer === "yes");
    const no = list.filter((x) => x.answer === "no");
    const days = new Set(list.map((x) => x.dayKey).filter(Boolean));
    if (yes.length >= rule.minYes && no.length >= rule.minNo && days.size >= rule.minDays) {
      const maxNo = Math.max(...no.map((x) => x.sim));
      byCondition[key] = {
        threshold: Number((maxNo + rule.guard).toFixed(4)),
        yesCount: yes.length,
        noCount: no.length,
        dayCount: days.size,
        updatedAt: now,
      };
    }
  }
  return byCondition;
}

export function recordOwnerPresenceAnswer(entry: Omit<PresenceAnswerRecord, "at"> & { at?: string }): PresenceCalibrationFile {
  const cur = loadPresenceCalibration();
  const nextAnswers = [...cur.answers, { ...entry, at: entry.at ?? new Date().toISOString() }].slice(-2000);
  const next: PresenceCalibrationFile = {
    edges: cur.edges,
    rule: cur.rule,
    answers: nextAnswers,
    byCondition: recomputePresenceThresholds(nextAnswers, cur.rule),
  };
  const f = calFilePath();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
  fs.renameSync(tmp, f);
  return next;
}

export function analyzeOwnerPresence(
  pcm: Float32Array,
  ownerTemplates: readonly Float32Array[],
  opts?: {
    device?: string;
    calibration?: PresenceCalibrationFile;
    embedFn?: (slice: Float32Array) => Float32Array | null;
  },
): OwnerPresenceSummary {
  const validTemplates = ownerTemplates.filter((t) => t && t.length > 0);
  if (!pcm.length || !validTemplates.length) {
    return { present: false, calibrated: false, windowCount: 0, hitCount: 0, peakSim: 0, topWindows: [] };
  }
  const cal = opts?.calibration ?? loadPresenceCalibration();
  const device = opts?.device || "phone";
  const embedFn = opts?.embedFn ?? embed;
  const spans = presenceWindows(pcm.length);
  const scored: PresenceWindowScore[] = [];
  let calibratedAny = false;
  let hitCount = 0;
  let peakSim = 0;

  for (const [a, b] of spans) {
    const slice = pcm.subarray(a, b);
    const cond = measurePresenceCondition(slice, device, cal.edges);
    if (!passesPresenceQuality(slice, cond)) continue;
    const vec = embedFn(slice);
    if (!vec) continue;
    let sim = -1;
    for (const tmpl of validTemplates) {
      const s = cosine(vec, tmpl);
      if (s > sim) sim = s;
    }
    if (sim > peakSim) peakSim = sim;
    const entry = cal.byCondition[cond.key];
    let state: PresenceWindowScore["state"] = "uncalibrated";
    let threshold: number | null = null;
    if (entry) {
      calibratedAny = true;
      threshold = entry.threshold;
      if (sim >= entry.threshold) {
        state = "present";
        hitCount++;
      } else {
        state = "below";
      }
    }
    scored.push({
      from: Number((a / PRESENCE_RATE).toFixed(2)),
      to: Number((b / PRESENCE_RATE).toFixed(2)),
      sim: Number(sim.toFixed(4)),
      conditionKey: cond.key,
      field: cond.field,
      noise: cond.noise,
      state,
      threshold,
    });
  }

  const hits = scored.filter((w) => w.state === "present");
  const topWindows = (hits.length ? hits : [...scored].sort((a, b) => b.sim - a.sim)).slice(0, 12);
  return {
    present: hitCount > 0,
    calibrated: calibratedAny,
    windowCount: scored.length,
    hitCount,
    peakSim: Number(peakSim.toFixed(4)),
    topWindows,
  };
}
