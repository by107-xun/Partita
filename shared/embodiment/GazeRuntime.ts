import type { AttentionTargetRef, BehaviorIntent } from "../behavior/BehaviorTypes";

export interface GazeSpatialTarget {
  space: "screen_normalized" | "angular" | "world_direction";
  x: number;
  y: number;
  z?: number;
}

export interface GazeRuntimeRequest {
  schemaVersion: 1;
  modelId: string;
  intentId: string;
  stateRevision: number;
  generatedAt: number;
  target: AttentionTargetRef;
  intensity: number;
  priority: number;
  holdHintMs: number;
  spatialTarget?: GazeSpatialTarget;
}

export function gazeRuntimeRequest(intent: BehaviorIntent, modelId: string): GazeRuntimeRequest | undefined {
  const gaze = intent.gaze;
  if (!gaze) return undefined;
  return {
    schemaVersion: 1,
    modelId,
    intentId: intent.intentId,
    stateRevision: intent.stateRevision,
    generatedAt: intent.generatedAt,
    target: { ...gaze.value.target },
    intensity: Math.max(0, Math.min(1, gaze.value.intensity ?? 0.6)),
    priority: gaze.priority,
    holdHintMs: 320,
  };
}
