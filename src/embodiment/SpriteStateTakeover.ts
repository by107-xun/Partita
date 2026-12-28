import type {
  BehaviorTakeoverCommandPayload,
  BehaviorTakeoverResultPayload,
  TakeoverWriter,
} from "../../shared/behavior/RealTakeover";

export interface SpriteStateSelection {
  state: string;
  writer: TakeoverWriter;
  result: BehaviorTakeoverResultPayload["result"];
  reason: string;
}
export function selectSpriteState(input: {
  modelId: string;
  availableStates: readonly string[];
  legacyState: string;
  heldState: string;
  takeover?: BehaviorTakeoverCommandPayload;
}): SpriteStateSelection {
  const takeover = input.takeover;
  if (!takeover || takeover.effectiveMode === "legacy") {
    return { state: input.legacyState, writer: "legacy", result: "legacy", reason: "legacy Sprite state chain owns the image state" };
  }
  if (takeover.modelId !== input.modelId || takeover.renderer !== "sprite" || takeover.channel !== "sprite_state") {
    return { state: input.legacyState, writer: "legacy", result: "stale", reason: "takeover command belongs to a different renderer or model" };
  }
  if (takeover.effectiveMode === "shadow") {
    return {
      state: input.legacyState,
      writer: "legacy",
      result: "shadow",
      reason: `shadow target=${takeover.command?.target ?? "none"}; legacy writer retained`,
    };
  }

  const target = takeover.command?.target ?? "";
  const resolvedTarget = input.availableStates.find((state) => state.toLowerCase() === target.toLowerCase());
  if (takeover.writer === "runtime" && resolvedTarget) {
    return {
      state: resolvedTarget,
      writer: "runtime",
      result: "applied",
      reason: "runtime Sprite state is the exclusive image-state writer",
    };
  }
  if (takeover.fallback === "safe_noop") {
    const held = input.availableStates.includes(input.heldState) ? input.heldState : "default";
    return { state: held, writer: "none", result: "safe_noop", reason: "runtime command unavailable; current image state retained" };
  }
  return {
    state: input.legacyState,
    writer: "legacy",
    result: "fallback_legacy",
    reason: target
      ? `runtime target '${target}' is unavailable; legacy writer retained`
      : "runtime command unavailable; legacy writer retained",
  };
}
