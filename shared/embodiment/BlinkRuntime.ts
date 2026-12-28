import type { BehaviorIntent } from "../behavior/BehaviorTypes";

export interface BlinkRuntimeRequest {
  schemaVersion: 1;
  modelId: string;
  intentId: string;
  stateRevision: number;
  generatedAt: number;
  intervalMs: number;
  durationMs: number;
}

export function blinkRuntimeRequest(
  intent: BehaviorIntent,
  modelId: string,
  durationScale = 1,
): BlinkRuntimeRequest {
  return {
    schemaVersion: 1,
    modelId,
    intentId: intent.intentId,
    stateRevision: intent.stateRevision,
    generatedAt: intent.generatedAt,
    intervalMs: 4_600,
    durationMs: Math.max(80, Math.min(320, 160 * durationScale)),
  };
}
