import type { Pick } from "./pick";
import { getStateJson, setStateJson } from "../storage/stateStore";
import { EXTRACT_MIN_CONFIDENCE } from "./todoJudge";
import { INTENT_MAX_EVIDENCE_CHARS, INTENT_MIN_CONFIDENCE } from "./ownerIntentJudge";
import { RESIDUE_MIN_CONFIDENCE } from "./residueJudge";

export interface JudgeConfidenceSample {
  tag: string;
  textVerdict: string;
  distBest: string;
  agree: boolean;
  confidence: number | null;
  mass: number;
  from: "logprobs" | "text";
  at: number;
}

export interface TagCalibrationSummary {
  tag: string;
  total: number;
  agreeRate: number;
  logprobsCount: number;
  lowConfidenceCount: number;
  medianConfidence: number | null;
  p10Confidence: number | null;
}

export interface JudgeCalibrationSummary {
  totalSamples: number;
  thresholds: {
    todoExtractMinConfidence: number;
    intentMinConfidence: number;
    intentMaxEvidenceChars: number;
    residueMinConfidence: number;
  };
  byTag: TagCalibrationSummary[];
}

const NAMESPACE = "judge_calibration";
const SAMPLES_KEY = "samples";
const MAX_SAMPLES = 300;
const LOW_CONF_MARK = 0.65;

let cache: JudgeConfidenceSample[] | null = null;

function loadSamples(): JudgeConfidenceSample[] {
  if (cache) return cache;
  try {
    const stored = getStateJson<JudgeConfidenceSample[]>(NAMESPACE, SAMPLES_KEY, []);
    cache = Array.isArray(stored) ? stored.slice(-MAX_SAMPLES) : [];
  } catch {
    cache = [];
  }
  return cache;
}

export function recordJudgeConfidenceSample(sample: Omit<JudgeConfidenceSample, "at"> & { at?: number }): void {
  const list = loadSamples();
  list.push({
    tag: String(sample.tag || "unknown").slice(0, 48),
    textVerdict: String(sample.textVerdict || "").slice(0, 32),
    distBest: String(sample.distBest || "").slice(0, 32),
    agree: Boolean(sample.agree),
    confidence: typeof sample.confidence === "number" && Number.isFinite(sample.confidence) ? sample.confidence : null,
    mass: typeof sample.mass === "number" && Number.isFinite(sample.mass) ? sample.mass : 0,
    from: sample.from === "logprobs" ? "logprobs" : "text",
    at: sample.at ?? Date.now(),
  });
  if (list.length > MAX_SAMPLES) list.splice(0, list.length - MAX_SAMPLES);
  try {
    setStateJson(NAMESPACE, SAMPLES_KEY, list);
  } catch {
  }
}

export function listJudgeConfidenceSamples(): JudgeConfidenceSample[] {
  return [...loadSamples()];
}

export function _resetJudgeCalibrationCacheForTest(): void {
  cache = null;
}

export function shouldHesitateFromLogprobs(
  pick: Pick<string>,
  minConfidence: number,
  textVerdict?: string,
): { hesitate: boolean; reason: "distribution_disagree" | "low_confidence" | "no_distribution" | "aligned" } {
  if (pick.from !== "logprobs" || pick.confidence === null) {
    return { hesitate: false, reason: "no_distribution" };
  }
  if (textVerdict && pick.best.trim().toUpperCase() !== textVerdict.trim().toUpperCase()) {
    return { hesitate: true, reason: "distribution_disagree" };
  }
  if (pick.confidence < minConfidence) {
    return { hesitate: true, reason: "low_confidence" };
  }
  return { hesitate: false, reason: "aligned" };
}

function quantile(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * q)));
  return Number(sorted[idx].toFixed(3));
}

export function summarizeJudgeCalibration(samples: readonly JudgeConfidenceSample[] = loadSamples()): JudgeCalibrationSummary {
  const groups = new Map<string, JudgeConfidenceSample[]>();
  for (const s of samples) {
    const arr = groups.get(s.tag) ?? [];
    arr.push(s);
    groups.set(s.tag, arr);
  }
  const byTag: TagCalibrationSummary[] = [];
  for (const [tag, list] of groups) {
    const agrees = list.filter((s) => s.agree).length;
    const confs = list
      .filter((s) => s.from === "logprobs" && s.confidence !== null)
      .map((s) => s.confidence as number)
      .sort((a, b) => a - b);
    byTag.push({
      tag,
      total: list.length,
      agreeRate: list.length ? Number((agrees / list.length).toFixed(3)) : 0,
      logprobsCount: confs.length,
      lowConfidenceCount: confs.filter((c) => c < LOW_CONF_MARK).length,
      medianConfidence: quantile(confs, 0.5),
      p10Confidence: quantile(confs, 0.1),
    });
  }
  byTag.sort((a, b) => b.total - a.total);
  return {
    totalSamples: samples.length,
    thresholds: {
      todoExtractMinConfidence: EXTRACT_MIN_CONFIDENCE,
      intentMinConfidence: INTENT_MIN_CONFIDENCE,
      intentMaxEvidenceChars: INTENT_MAX_EVIDENCE_CHARS,
      residueMinConfidence: RESIDUE_MIN_CONFIDENCE,
    },
    byTag,
  };
}
