export interface ProactiveRhythmState {
  lastUserAt?: number;
  lastProactiveAt?: number;
  proactiveMisses?: number;
  lastProactiveLine?: string;
  lastInnerAt?: number;
  lastInnerSharedAt?: number;
  innerMomentsThisIdle?: number;
}

export interface ProactiveRhythmSnapshot {
  lastUserAt: number;
  lastProactiveAt: number;
  proactiveMisses: number;
  lastProactiveLine: string;
  lastInnerAt: number;
  lastInnerSharedAt: number;
  innerMomentsThisIdle: number;
}

export function createProactiveRhythmState(snapshot: ProactiveRhythmSnapshot): ProactiveRhythmState {
  return { ...snapshot };
}

export function normalizeProactiveRhythmState(value: ProactiveRhythmState | undefined, now = Date.now()): ProactiveRhythmState {
  if (!value) return {};
  const validPastMs = (candidate: unknown): candidate is number => (
    typeof candidate === "number"
    && Number.isFinite(candidate)
    && candidate > 0
    && candidate <= now + 60_000
  );
  const normalized: ProactiveRhythmState = {};
  if (validPastMs(value.lastUserAt)) normalized.lastUserAt = value.lastUserAt;
  if (validPastMs(value.lastProactiveAt)) normalized.lastProactiveAt = value.lastProactiveAt;
  if (validPastMs(value.lastInnerAt)) normalized.lastInnerAt = value.lastInnerAt;
  if (validPastMs(value.lastInnerSharedAt)) normalized.lastInnerSharedAt = value.lastInnerSharedAt;
  if (typeof value.proactiveMisses === "number" && Number.isFinite(value.proactiveMisses)) {
    normalized.proactiveMisses = Math.max(0, Math.min(20, Math.round(value.proactiveMisses)));
  }
  if (typeof value.innerMomentsThisIdle === "number" && Number.isFinite(value.innerMomentsThisIdle)) {
    normalized.innerMomentsThisIdle = Math.max(0, Math.min(20, Math.round(value.innerMomentsThisIdle)));
  }
  if (typeof value.lastProactiveLine === "string") normalized.lastProactiveLine = value.lastProactiveLine.slice(0, 80);
  return normalized;
}
