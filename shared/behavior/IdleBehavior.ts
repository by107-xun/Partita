import type { ActionChannelClaims } from "./ActionChannelClaims";
import type { ActivityMode } from "./BehaviorTypes";
import type { SemanticAction } from "./SemanticAction";

export const IDLE_CLASSES = ["baseline", "micro", "gesture", "not_idle"] as const;
export type IdleClass = (typeof IDLE_CLASSES)[number];

export type IdleGesturePhase = "disabled" | "blocked" | "waiting" | "active" | "cooldown";

export interface IdleEyePolicy {
  energy: number;
  sleepiness: number;
  baseOpenness: number;
  blinkDurationScale: number;
  blinkIntervalScale: number;
  gazeResponseScale: number;
  composition: "base_openness_x_blink_envelope";
  reason: string[];
}

export interface IdleBaselinePlan {
  idleClass: "baseline";
  active: boolean;
  operations: string[];
  reason: string[];
}

export interface MicroIdlePlan {
  idleClass: "micro";
  active: boolean;
  amplitude: number;
  preservesAttentionTarget: true;
  preservesBaseExpression: true;
  claims: ActionChannelClaims;
  operations: string[];
  reason: string[];
}

export interface IdleGesturePlan {
  idleClass: "gesture";
  phase: IdleGesturePhase;
  eligible: boolean;
  interruptible: true;
  cooldownMs: number;
  claims: ActionChannelClaims;
  semanticAction?: SemanticAction;
  startedAt?: number;
  activeUntil?: number;
  lastTriggeredAt?: number;
  nextEligibleAt?: number;
  reason: string[];
}

export interface IdleContinuityPlan {
  schemaVersion: 1;
  mode: "dark";
  enabled: boolean;
  generatedAt: number;
  activityMode: ActivityMode;
  eye: IdleEyePolicy;
  baseline: IdleBaselinePlan;
  micro: MicroIdlePlan;
  gesture: IdleGesturePlan;
  nextTransitionAt?: number;
  reason: string[];
}
