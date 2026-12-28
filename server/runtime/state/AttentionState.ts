import type { AttentionState } from "../../../shared/behavior/BehaviorTypes";

export type {
  AttentionMode,
  AttentionState,
  AttentionTargetKind,
  AttentionTargetRef,
} from "../../../shared/behavior/BehaviorTypes";

export function createIdleAttention(now: number): AttentionState {
  return {
    target: { kind: "none" },
    since: now,
    strength: 0,
    reason: "runtime_initialization",
    mode: "idle",
    confidence: 1,
  };
}
