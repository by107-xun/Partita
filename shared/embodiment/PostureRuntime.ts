import type { BehaviorIntent } from "../behavior/BehaviorTypes";

export interface PostureRuntimeRequest {
  schemaVersion: 1;
  modelId: string;
  intentId: string;
  stateRevision: number;
  generatedAt: number;
  stance: string;
  intensity: number;
  movementEnergy: number;
  priority: number;
}

const STANCE_ENERGY: Readonly<Record<string, number>> = Object.freeze({
  relaxed: 0.42,
  attentive: 0.58,
  thinking: 0.34,
  engaged: 0.7,
  focused: 0.46,
});

function clampUnit(value: number | undefined, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value as number));
}

export function postureRuntimeRequest(intent: BehaviorIntent, modelId: string): PostureRuntimeRequest | undefined {
  const posture = intent.posture;
  if (!posture) return undefined;
  const stance = posture.value.stance.trim() || "relaxed";
  const intensity = clampUnit(posture.value.intensity, 0.6);
  const baseEnergy = STANCE_ENERGY[stance] ?? 0.5;
  return {
    schemaVersion: 1,
    modelId,
    intentId: intent.intentId,
    stateRevision: intent.stateRevision,
    generatedAt: intent.generatedAt,
    stance,
    intensity,
    movementEnergy: clampUnit(baseEnergy + (intensity - 0.5) * 0.18, baseEnergy),
    priority: posture.priority,
  };
}
