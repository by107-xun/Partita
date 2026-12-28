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
import { expressionCompositionRequest } from "../../../../shared/embodiment/ExpressionComposition";
import { gazeRuntimeRequest } from "../../../../shared/embodiment/GazeRuntime";
import { postureRuntimeRequest } from "../../../../shared/embodiment/PostureRuntime";

function ownershipMode(input: RendererBehaviorFacadeInput, channel: "gaze" | "expression" | "posture" | "gesture" | "spatial"): RendererCommandMode {
  const decision = input.plan.channelOwnership.channels[channel];
  if (decision.owner === "shared") return "additive";
  return decision.mode === "additive" ? "additive" : "replace";
}

function gestureOperation(operation: string): string {
  if (operation === "animation_clip") return "three.action_controller.play_once";
  if (operation === "authored_performance") return "three.action_controller.play_performance";
  if (operation === "vrm_expression") return "vrm.expression.play_as_gesture";
  if (operation === "procedural_touch_reaction") return "three.wrapper.touch_reaction";
  return "three.gesture.noop";
}

export const VrmBehaviorAdapter: RendererBehaviorFacade = {
  kind: "vrm",
  adapt(input) {
    const isVrm = input.plan.bodyKind === "vrm";
    const blink = proceduralBlinkCommand(input, "vrm.blink.apply_envelope");
    const expressionCapabilities = input.plan.profile.capabilityManifest?.semantic.channels.expression?.implementations ?? [];
    const nativeBlink = isVrm && expressionCapabilities.some((name) => /^(blink|blinkleft|blinkright)$/i.test(name));
    if (isVrm && !nativeBlink) {
      blink.status = "unsupported";
      blink.mode = "noop";
      blink.reason = ["loaded VRM reports no native blink expression", ...blink.reason];
    }
    if (!isVrm) {
      blink.status = "unsupported";
      blink.mode = "noop";
      blink.operation = "gltf.blink.noop";
      blink.reason = ["generic glTF reports no standard blink primitive", ...blink.reason];
    }
    const expression = facadeCommand(input, "expression", isVrm ? "vrm.expression.compose" : "gltf.expression.noop", ownershipMode(input, "expression"));
    const expressionComposition = isVrm ? expressionCompositionRequest(input.intent, input.plan.modelId) : undefined;
    if (expressionComposition) expression.expressionComposition = expressionComposition;
    const gaze = facadeCommand(
      input,
      "gaze",
      isVrm ? "vrm.head_gaze.compose" : "gltf.gaze.noop",
      ownershipMode(input, "gaze"),
      isVrm ? { status: input.intent.gaze ? "resolved" : "noop" } : {},
    );
    const gazeRequest = isVrm ? gazeRuntimeRequest(input.intent, input.plan.modelId) : undefined;
    if (gazeRequest) gaze.gazeRequest = gazeRequest;
    const eye: RendererBehaviorCommand = {
      ...gaze,
      commandId: `${input.intent.intentId}:eye`,
      channel: "eye",
      operation: isVrm ? "vrm.eye_gaze.compose" : "gltf.eye_gaze.noop",
      reason: isVrm
        ? ["VRM native LookAt receives a coordinated eye-direction contribution", ...gaze.reason]
        : ["generic glTF exposes no standard eye-direction primitive", ...gaze.reason],
    };
    const posture = facadeCommand(input, "posture", "three.baseline.compose_posture", ownershipMode(input, "posture"));
    const postureRequest = isVrm ? postureRuntimeRequest(input.intent, input.plan.modelId) : undefined;
    if (postureRequest) posture.postureRequest = postureRequest;
    const commands: RendererBehaviorCommand[] = [
      facadeCommand(input, "attention", "three.attention.retain", "observe"),
      ...idleContinuityCommands(input, {
        baseline: "three.idle.baseline.apply",
        micro: "three.wrapper.micro_idle.apply",
        eye: isVrm ? "vrm.eye.set_energy_baseline" : "gltf.eye.noop",
        eyeSupported: isVrm,
      }),
      gaze,
      eye,
      expression,
      posture,
      facadeCommand(input, "gesture", gestureOperation(input.plan.channels.gesture.operation), ownershipMode(input, "gesture")),
      facadeCommand(input, "speech", isVrm ? "vrm.viseme.set_mode" : "gltf.speech.noop", "procedural"),
      facadeCommand(input, "spatial", "desktop.window.keep_anchor", ownershipMode(input, "spatial")),
      blink,
    ];
    return finalizeFacadePlan(input, "vrm", commands, [
      isVrm ? "commands map to VRM expression, viseme, wrapper, and mixer primitives" : "generic glTF exposes only wrapper and animation primitives",
      "VRM head gaze is resolved as a bounded contribution; generic glTF remains a safe no-op",
      "facade is diagnostic only and does not call ThreeStage",
    ]);
  },
};
