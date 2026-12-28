import type {
  BehaviorDecisionSource,
  BehaviorIntent,
  ExpressionLayerValue,
} from "../behavior/BehaviorTypes";
import type {
  BodyCompositionLayer,
  TemporalStabilityPolicy,
} from "./BodyComposition";

export const EXPRESSION_PROTECTED_TARGETS = [
  "aa", "ih", "ou", "ee", "oh",
  "blink", "blinkLeft", "blinkRight",
] as const;

export type ExpressionResolutionTier =
  | "native_semantic"
  | "mapped_native"
  | "safe_approximation"
  | "safe_noop";

export interface ExpressionContributionRequest {
  contributionId: string;
  semantic: string;
  intensity: number;
  layer: BodyCompositionLayer;
  source: BehaviorDecisionSource;
  priority: number;
  enteredAt: number;
  expiresAt?: number;
  temporal: TemporalStabilityPolicy;
}

export interface ExpressionCompositionRequest {
  schemaVersion: 1;
  modelId: string;
  intentId: string;
  stateRevision: number;
  generatedAt: number;
  contributions: ExpressionContributionRequest[];
  protectedTargets: readonly string[];
  releaseStrategy: "fade_to_latest_baseline";
}

const BASE_TEMPORAL: Readonly<TemporalStabilityPolicy> = Object.freeze({
  fadeInMs: 280,
  fadeOutMs: 320,
  minimumHoldMs: 240,
  cooldownMs: 0,
  decayMs: 0,
  enterThreshold: 0.015,
  exitThreshold: 0.01,
});

const ACCENT_TEMPORAL: Readonly<TemporalStabilityPolicy> = Object.freeze({
  fadeInMs: 110,
  fadeOutMs: 260,
  minimumHoldMs: 180,
  cooldownMs: 80,
  decayMs: 0,
  enterThreshold: 0.02,
  exitThreshold: 0.01,
});

function clampUnit(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

function stableContributionId(
  intentId: string,
  slot: string,
  value: ExpressionLayerValue,
): string {
  return value.candidateId
    ?? `${intentId}:${slot}:${value.source}:${value.emotion}:${value.createdAt ?? 0}`;
}

function contribution(
  intentId: string,
  slot: "base" | "activity" | "accent",
  value: ExpressionLayerValue,
  priority: number,
): ExpressionContributionRequest {
  const accent = slot === "accent";
  return {
    contributionId: stableContributionId(intentId, slot, value),
    semantic: value.emotion.trim().toLowerCase(),
    intensity: clampUnit(value.intensity),
    layer: slot === "base"
      ? "persistent_baseline"
      : slot === "activity"
        ? "activity_modifier"
        : value.source === "reflex" || value.source === "safety"
          ? "reflex"
          : "event_gesture",
    source: value.source,
    priority,
    enteredAt: value.createdAt ?? 0,
    ...(value.expiresAt !== undefined ? { expiresAt: value.expiresAt } : {}),
    temporal: { ...(accent ? ACCENT_TEMPORAL : BASE_TEMPORAL) },
  };
}

export function expressionCompositionRequest(
  intent: BehaviorIntent,
  modelId: string,
): ExpressionCompositionRequest | undefined {
  const decision = intent.expression;
  if (!decision) return undefined;
  const composition = decision.value.composition;
  const contributions: ExpressionContributionRequest[] = [];

  if (composition?.base) {
    contributions.push(contribution(intent.intentId, "base", composition.base, decision.priority));
  }
  if (composition?.activityModifier) {
    contributions.push(contribution(intent.intentId, "activity", composition.activityModifier, decision.priority));
  }
  for (const accent of composition?.accents ?? []) {
    contributions.push(contribution(intent.intentId, "accent", accent, decision.priority));
  }
  if (!contributions.length) {
    contributions.push(contribution(intent.intentId, "base", {
      emotion: decision.value.emotion,
      intensity: decision.value.intensity,
      source: decision.source,
      reason: decision.reason,
      ...(decision.expiresAt !== undefined ? { expiresAt: decision.expiresAt } : {}),
      ...(decision.candidateId ? { candidateId: decision.candidateId } : {}),
      ...(decision.createdAt !== undefined ? { createdAt: decision.createdAt } : {}),
    }, decision.priority));
  }

  return {
    schemaVersion: 1,
    modelId,
    intentId: intent.intentId,
    stateRevision: intent.stateRevision,
    generatedAt: intent.generatedAt,
    contributions,
    protectedTargets: EXPRESSION_PROTECTED_TARGETS,
    releaseStrategy: "fade_to_latest_baseline",
  };
}
