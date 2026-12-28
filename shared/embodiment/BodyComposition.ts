export const BODY_COMPOSITION_LAYERS = [
  "persistent_baseline",
  "activity_modifier",
  "event_gesture",
  "reflex",
] as const;

export type BodyCompositionLayer = (typeof BODY_COMPOSITION_LAYERS)[number];

export const BODY_COMPOSITION_POLICIES = [
  "override",
  "additive",
  "multiplicative",
  "weighted",
  "max",
  "min",
  "exclusive",
  "clamped",
] as const;

export type CompositionPolicy = (typeof BODY_COMPOSITION_POLICIES)[number];
export type ExpressionApplicationPolicy = "safe_relative" | "weighted_target" | "exclusive_native";

export interface TemporalStabilityPolicy {
  fadeInMs: number;
  fadeOutMs: number;
  minimumHoldMs: number;
  cooldownMs: number;
  decayMs: number;
  enterThreshold: number;
  exitThreshold: number;
}

export interface ReleasePolicy {
  mode: "immediate" | "fade_to_latest_baseline";
  fadeOutMs?: number;
}

export interface AfterglowPolicy {
  mode: "none" | "hold" | "decay";
  durationMs?: number;
}

export interface BodyScalarContribution {
  contributionId: string;
  modelId: string;
  channel: string;
  layer: BodyCompositionLayer;
  writerId: string;
  value: number;
  priority: number;
  policy: CompositionPolicy;
  enteredAt: number;
  temporal: TemporalStabilityPolicy;
  releasePolicy: ReleasePolicy;
  afterglowPolicy: AfterglowPolicy;
  releaseRequestedAt?: number;
  clamp?: { min: number; max: number };
}

export interface EvaluatedBodyContribution {
  contribution: BodyScalarContribution;
  phase: "entering" | "held" | "releasing" | "released";
  weight: number;
  active: boolean;
  releaseStartsAt?: number;
}

export interface BodyCompositionResult {
  value: number;
  writerId: "body_composer";
  appliedContributionIds: string[];
  suppressedContributionIds: string[];
}

export interface BodyTargetDescriptor {
  targetId: string;
  known: boolean;
  allowedChannels: readonly string[];
}

export interface BodyWriterLease {
  modelId: string;
  channel: string;
  writerId: string;
  leaseToken: string;
}

const LAYER_ORDER = new Map<BodyCompositionLayer, number>(
  BODY_COMPOSITION_LAYERS.map((layer, index) => [layer, index]),
);

const DEFAULT_TEMPORAL_POLICY: Readonly<TemporalStabilityPolicy> = Object.freeze({
  fadeInMs: 0,
  fadeOutMs: 0,
  minimumHoldMs: 0,
  cooldownMs: 0,
  decayMs: 0,
  enterThreshold: 0.001,
  exitThreshold: 0.001,
});

function finiteNonNegative(value: number | undefined): number {
  return Number.isFinite(value) ? Math.max(0, value as number) : 0;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function lerp(from: number, to: number, weight: number): number {
  return from + (to - from) * clamp01(weight);
}

export function temporalPolicy(
  patch: Partial<TemporalStabilityPolicy> = {},
): TemporalStabilityPolicy {
  const enterThreshold = clamp01(patch.enterThreshold ?? DEFAULT_TEMPORAL_POLICY.enterThreshold);
  const exitThreshold = Math.min(
    enterThreshold,
    clamp01(patch.exitThreshold ?? DEFAULT_TEMPORAL_POLICY.exitThreshold),
  );
  return {
    fadeInMs: finiteNonNegative(patch.fadeInMs),
    fadeOutMs: finiteNonNegative(patch.fadeOutMs),
    minimumHoldMs: finiteNonNegative(patch.minimumHoldMs),
    cooldownMs: finiteNonNegative(patch.cooldownMs),
    decayMs: finiteNonNegative(patch.decayMs),
    enterThreshold,
    exitThreshold,
  };
}

export function evaluateBodyContribution(
  contribution: BodyScalarContribution,
  now: number,
): EvaluatedBodyContribution {
  const temporal = temporalPolicy(contribution.temporal);
  const age = Math.max(0, now - contribution.enteredAt);
  const enteringWeight = temporal.fadeInMs > 0 ? clamp01(age / temporal.fadeInMs) : 1;
  const holdUntil = contribution.enteredAt + temporal.minimumHoldMs;
  const releaseStartsAt = contribution.releaseRequestedAt === undefined
    ? undefined
    : Math.max(contribution.releaseRequestedAt, holdUntil);

  let weight = enteringWeight;
  let phase: EvaluatedBodyContribution["phase"] = enteringWeight < 1 ? "entering" : "held";
  if (releaseStartsAt !== undefined && now >= releaseStartsAt) {
    const fadeOutMs = finiteNonNegative(contribution.releasePolicy.fadeOutMs ?? temporal.fadeOutMs);
    weight = contribution.releasePolicy.mode === "immediate" || fadeOutMs === 0
      ? 0
      : clamp01(1 - (now - releaseStartsAt) / fadeOutMs);
    phase = weight <= temporal.exitThreshold ? "released" : "releasing";
  } else if (temporal.decayMs > 0 && age > temporal.minimumHoldMs) {
    weight *= clamp01(1 - (age - temporal.minimumHoldMs) / temporal.decayMs);
    phase = weight <= temporal.exitThreshold ? "released" : "releasing";
  }

  const threshold = phase === "entering" ? temporal.enterThreshold : temporal.exitThreshold;
  const active = phase !== "released" && weight >= threshold;
  return {
    contribution,
    phase: active ? phase : "released",
    weight: active ? weight : 0,
    active,
    ...(releaseStartsAt !== undefined ? { releaseStartsAt } : {}),
  };
}

function applyScalarPolicy(current: number, evaluated: EvaluatedBodyContribution): number {
  const { contribution, weight } = evaluated;
  switch (contribution.policy) {
    case "additive":
      return current + contribution.value * weight;
    case "multiplicative":
      return current * lerp(1, contribution.value, weight);
    case "max":
      return Math.max(current, lerp(current, contribution.value, weight));
    case "min":
      return Math.min(current, lerp(current, contribution.value, weight));
    case "clamped": {
      const next = lerp(current, contribution.value, weight);
      const min = contribution.clamp?.min ?? Number.NEGATIVE_INFINITY;
      const max = contribution.clamp?.max ?? Number.POSITIVE_INFINITY;
      return Math.max(min, Math.min(max, next));
    }
    case "override":
    case "weighted":
    case "exclusive":
      return lerp(current, contribution.value, weight);
  }
}

function contributionOrder(left: EvaluatedBodyContribution, right: EvaluatedBodyContribution): number {
  return (LAYER_ORDER.get(left.contribution.layer) ?? 0) - (LAYER_ORDER.get(right.contribution.layer) ?? 0)
    || left.contribution.priority - right.contribution.priority
    || left.contribution.enteredAt - right.contribution.enteredAt
    || left.contribution.contributionId.localeCompare(right.contribution.contributionId);
}

export function composeBodyScalar(
  latestBaseline: number,
  contributions: readonly BodyScalarContribution[],
  now: number,
): BodyCompositionResult {
  const evaluated = contributions
    .map((contribution) => evaluateBodyContribution(contribution, now))
    .filter((item) => item.active)
    .sort(contributionOrder);
  const exclusiveCandidates = evaluated.filter((item) => item.contribution.policy === "exclusive");
  const exclusive = exclusiveCandidates[exclusiveCandidates.length - 1];
  const applied = exclusive ? [exclusive] : evaluated;
  const appliedIds = new Set(applied.map((item) => item.contribution.contributionId));
  let value = latestBaseline;
  for (const item of applied) value = applyScalarPolicy(value, item);
  return {
    value,
    writerId: "body_composer",
    appliedContributionIds: applied.map((item) => item.contribution.contributionId),
    suppressedContributionIds: evaluated
      .filter((item) => !appliedIds.has(item.contribution.contributionId))
      .map((item) => item.contribution.contributionId),
  };
}

export function afterglowWeight(
  policy: AfterglowPolicy,
  terminalAt: number,
  now: number,
): number {
  if (policy.mode === "none") return 0;
  const duration = finiteNonNegative(policy.durationMs);
  if (duration === 0 || now >= terminalAt + duration) return 0;
  if (policy.mode === "hold") return 1;
  return clamp01(1 - (now - terminalAt) / duration);
}

export function assessBodyTargetWrite(
  target: BodyTargetDescriptor,
  channel: string,
): { allowed: boolean; reason: string } {
  if (!target.known) return { allowed: false, reason: "unknown body target is protected" };
  if (!target.allowedChannels.includes(channel)) {
    return { allowed: false, reason: `channel ${channel} does not own target ${target.targetId}` };
  }
  return { allowed: true, reason: "known target is explicitly allowed for this channel" };
}

export class BodyWriterLeaseTable {
  private readonly leases = new Map<string, BodyWriterLease>();
  private readonly releasedTokens = new Set<string>();

  acquire(lease: BodyWriterLease): boolean {
    if (this.releasedTokens.has(lease.leaseToken)) return false;
    const key = `${lease.modelId}\u0000${lease.channel}`;
    const current = this.leases.get(key);
    if (current) return current.writerId === lease.writerId && current.leaseToken === lease.leaseToken;
    this.leases.set(key, { ...lease });
    return true;
  }

  release(leaseToken: string): boolean {
    if (this.releasedTokens.has(leaseToken)) return false;
    const entry = [...this.leases.entries()].find(([, lease]) => lease.leaseToken === leaseToken);
    if (!entry) return false;
    this.leases.delete(entry[0]);
    this.releasedTokens.add(leaseToken);
    return true;
  }

  clearModel(modelId: string): number {
    let cleared = 0;
    for (const [key, lease] of this.leases) {
      if (lease.modelId !== modelId) continue;
      this.leases.delete(key);
      this.releasedTokens.add(lease.leaseToken);
      cleared++;
    }
    return cleared;
  }

  snapshot(): BodyWriterLease[] {
    return [...this.leases.values()].map((lease) => ({ ...lease }));
  }
}
