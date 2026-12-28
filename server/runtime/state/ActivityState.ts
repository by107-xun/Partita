import type { ActivityState } from "../../../shared/behavior/BehaviorTypes";

export type { ActivityMode, ActivityState } from "../../../shared/behavior/BehaviorTypes";

export function createIdleActivity(now: number): ActivityState {
  return { mode: "idle", since: now, intensity: 0, source: "runtime_initialization" };
}
