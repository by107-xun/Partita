import type { BehaviorTakeoverCommandPayload } from "../../shared/behavior/RealTakeover";

export type GestureTakeoverDecision =
  | { kind: "shadow" }
  | { kind: "idle_tick" }
  | { kind: "handoff"; reason: "gate_closed" | "writer_not_runtime" }
  | { kind: "dispatch" };

type GesturePayload = Pick<
  BehaviorTakeoverCommandPayload,
  "effectiveMode" | "writer" | "downgradeCause"
> & { command?: unknown };

export function decideGestureTakeover(payload: GesturePayload): GestureTakeoverDecision {
  if (payload.effectiveMode === "shadow") return { kind: "shadow" };
  const idleDowngrade = payload.downgradeCause === "no_command" || payload.downgradeCause === "unsupported";
  if (!payload.command && (payload.effectiveMode === "active" || idleDowngrade)) return { kind: "idle_tick" };
  if (payload.effectiveMode !== "active") return { kind: "handoff", reason: "gate_closed" };
  if (payload.writer !== "runtime") return { kind: "handoff", reason: "writer_not_runtime" };
  return { kind: "dispatch" };
}
