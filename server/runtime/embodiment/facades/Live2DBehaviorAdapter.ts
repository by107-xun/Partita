import {
  facadeCommand,
  finalizeFacadePlan,
  idleContinuityCommands,
  proceduralBlinkCommand,
  type RendererBehaviorCommand,
  type RendererBehaviorFacade,
  type RendererBehaviorFacadeInput,
  type RendererCommandMode,
} from "./RendererBehaviorFacade";

function ownershipMode(input: RendererBehaviorFacadeInput, channel: "gaze" | "expression" | "posture" | "gesture" | "spatial"): RendererCommandMode {
  const decision = input.plan.channelOwnership.channels[channel];
  if (decision.owner === "shared") return "additive";
  return decision.mode === "additive" ? "additive" : "replace";
}

function expressionOperation(operation: string): string {
  if (operation === "mapped_expression") return "live2d.expression.play";
  if (operation === "live2d_universal_expression") return "live2d.expression.apply_recipe";
  return "live2d.expression.noop";
}

function gestureOperation(operation: string): string {
  if (operation === "mapped_action") return "live2d.motion.play";
  if (operation === "mapped_expression") return "live2d.expression.play_as_gesture";
  if (operation === "live2d_touch_fallback") return "live2d.touch.react_procedurally";
  return "live2d.gesture.noop";
}

export const Live2DBehaviorAdapter: RendererBehaviorFacade = {
  kind: "live2d",
  adapt(input) {
    const commands: RendererBehaviorCommand[] = [
      facadeCommand(input, "attention", "live2d.attention.retain", "observe"),
      ...idleContinuityCommands(input, {
        baseline: "live2d.idle.baseline.apply",
        micro: "live2d.idle.micro.apply",
        eye: "live2d.eye.set_energy_baseline",
        eyeSupported: true,
      }),
      facadeCommand(input, "gaze", "live2d.gaze_engine.set_attention", ownershipMode(input, "gaze")),
      facadeCommand(input, "expression", expressionOperation(input.plan.channels.expression.operation), ownershipMode(input, "expression")),
      facadeCommand(input, "posture", "live2d.posture.apply", ownershipMode(input, "posture")),
      facadeCommand(input, "gesture", gestureOperation(input.plan.channels.gesture.operation), ownershipMode(input, "gesture")),
      facadeCommand(input, "speech", "live2d.mouth.set_mode", "procedural"),
      facadeCommand(input, "spatial", "desktop.window.keep_anchor", ownershipMode(input, "spatial")),
      proceduralBlinkCommand(input, "live2d.blink.apply_envelope"),
    ];
    return finalizeFacadePlan(input, "live2d", commands, [
      "commands map to existing Live2D runtime primitives",
      "facade is diagnostic only and does not call Live2DStage",
    ]);
  },
};
