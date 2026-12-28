export type FreshnessState = "fresh" | "stale" | "expired" | "historical";

export interface FreshnessPolicy {
  staleAfterMs: number;
  expireAfterMs: number;
  historicalAfterMs: number;
}

export interface FreshnessEvaluation {
  state: FreshnessState;
  ageMs: number;
  observedAt: number;
  evaluatedAt: number;
  reason: "within_policy" | "clock_skew";
}

export interface FreshValue<T> extends FreshnessEvaluation {
  currentValue?: T;
  lastKnownValue: T;
}

function assertFiniteTimestamp(value: number, name: string): void {
  if (!Number.isFinite(value)) throw new TypeError(`${name} must be finite`);
}

function validatePolicy(policy: FreshnessPolicy): void {
  const { staleAfterMs, expireAfterMs, historicalAfterMs } = policy;
  for (const [name, value] of Object.entries(policy)) {
    if (!Number.isFinite(value) || value < 0) throw new RangeError(`${name} must be non-negative and finite`);
  }
  if (staleAfterMs > expireAfterMs || expireAfterMs > historicalAfterMs) {
    throw new RangeError("freshness thresholds must be ordered stale <= expire <= historical");
  }
}

export function evaluateFreshness(input: {
  observedAt: number;
  now: number;
  policy: FreshnessPolicy;
}): FreshnessEvaluation {
  assertFiniteTimestamp(input.observedAt, "observedAt");
  assertFiniteTimestamp(input.now, "now");
  validatePolicy(input.policy);

  const clockSkew = input.observedAt > input.now;
  const ageMs = Math.max(0, input.now - input.observedAt);
  let state: FreshnessState;
  if (ageMs < input.policy.staleAfterMs) state = "fresh";
  else if (ageMs < input.policy.expireAfterMs) state = "stale";
  else if (ageMs < input.policy.historicalAfterMs) state = "expired";
  else state = "historical";

  return {
    state,
    ageMs,
    observedAt: input.observedAt,
    evaluatedAt: input.now,
    reason: clockSkew ? "clock_skew" : "within_policy",
  };
}

export function tagFreshValue<T>(input: {
  value: T;
  observedAt: number;
  now: number;
  policy: FreshnessPolicy;
}): FreshValue<T> {
  const evaluation = evaluateFreshness(input);
  return {
    ...evaluation,
    ...(evaluation.state === "fresh" ? { currentValue: input.value } : {}),
    lastKnownValue: input.value,
  };
}
