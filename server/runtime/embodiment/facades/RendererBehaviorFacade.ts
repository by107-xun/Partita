import type { RuntimeAvatarBodyKind, RuntimeAvatarPlanChannel, RuntimeBehaviorChannel } from "../../../../shared/protocol";
import type { BehaviorIntent } from "../../../../shared/behavior/BehaviorTypes";
import type { IdleContinuityPlan } from "../../../../shared/behavior/IdleBehavior";
import type { RuntimeAvatarAdapterPlanWithOwnership } from "../AvatarCapabilityAdapter";
import type { ActionChannelClaims } from "../../../../shared/behavior/ActionChannelClaims";
import type { ExpressionCompositionRequest } from "../../../../shared/embodiment/ExpressionComposition";
import type { GazeRuntimeRequest } from "../../../../shared/embodiment/GazeRuntime";
import type { BlinkRuntimeRequest } from "../../../../shared/embodiment/BlinkRuntime";
import type { PostureRuntimeRequest } from "../../../../shared/embodiment/PostureRuntime";
import { blinkRuntimeRequest } from "../../../../shared/embodiment/BlinkRuntime";

export type RendererFacadeKind = "live2d" | "vrm" | "sprite" | "mmd" | "unsupported";
export type RendererCommandMode = "observe" | "replace" | "additive" | "procedural" | "noop";

export interface RendererBehaviorCommand {
  commandId: string;
  channel: RuntimeBehaviorChannel | "blink" | "eye" | "idle";
  status: RuntimeAvatarPlanChannel["status"];
  mode: RendererCommandMode;
  operation: string;
  target: string;
  resourceName?: string;
  priority?: number;
  actionToken?: string;
  claims?: ActionChannelClaims;
  expiresAt?: number;
  expressionComposition?: ExpressionCompositionRequest;
  gazeRequest?: GazeRuntimeRequest;
  blinkRequest?: BlinkRuntimeRequest;
  postureRequest?: PostureRuntimeRequest;
  reason: string[];
}

export interface RendererBehaviorFacadePlan {
  schemaVersion: 1;
  mode: "dark";
  adapter: RendererFacadeKind;
  bodyKind: RuntimeAvatarBodyKind;
  modelId: string;
  intentId: string;
  generatedAt: number;
  commands: RendererBehaviorCommand[];
  skipped: RendererBehaviorCommand[];
  restoreTarget: {
    strategy: "latest_behavior_intent";
    intentId: string;
    stateRevision: number;
  };
  reason: string[];
}

export interface PetLifeSpriteContext {
  activity?: string;
  detail?: string;
  spotLabel?: string;
  moodTag?: string;
  emotion?: string;
  needDriven?: "curiosity" | "connection" | "expression" | "rest";
  vibe?: string;
  vibeEmotion?: string;
  vibeIntensity?: number;
  energy?: number;
}

export interface WorkSpriteContext {
  startedAt?: number;
  outcome?: {
    state: "done" | "failed";
    until: number;
  };
}

export interface RendererBehaviorFacadeInput {
  intent: BehaviorIntent;
  plan: RuntimeAvatarAdapterPlanWithOwnership;
  generatedAt: number;
  idle?: IdleContinuityPlan;
  petLife?: PetLifeSpriteContext;
  work?: WorkSpriteContext;
}

export interface RendererBehaviorFacade {
  readonly kind: RendererFacadeKind;
  adapt(input: RendererBehaviorFacadeInput): RendererBehaviorFacadePlan;
}

export function intentPriority(
  intent: BehaviorIntent,
  channel: RuntimeBehaviorChannel,
): number | undefined {
  return intent[channel]?.priority;
}

export function facadeCommand(
  input: RendererBehaviorFacadeInput,
  channel: RuntimeBehaviorChannel,
  operation: string,
  mode: RendererCommandMode,
  overrides: Partial<Pick<RendererBehaviorCommand, "target" | "status" | "resourceName" | "reason">> = {},
): RendererBehaviorCommand {
  const planned = input.plan.channels[channel];
  const ownership = channel === "attention" || channel === "speech"
    ? undefined
    : input.plan.channelOwnership.channels[channel];
  return {
    commandId: `${input.intent.intentId}:${channel}`,
    channel,
    status: overrides.status ?? planned.status,
    mode,
    operation,
    target: overrides.target ?? planned.target,
    ...(overrides.resourceName ?? planned.resourceName
      ? { resourceName: overrides.resourceName ?? planned.resourceName }
      : {}),
    ...(intentPriority(input.intent, channel) !== undefined
      ? { priority: intentPriority(input.intent, channel) }
      : {}),
    ...(ownership?.actionToken ? { actionToken: ownership.actionToken } : {}),
    ...(channel === "gesture" && input.plan.channelOwnership.action?.claims
      ? { claims: { ...input.plan.channelOwnership.action.claims } }
      : {}),
    ...(channel === "gesture" && input.intent.gesture?.expiresAt !== undefined
      ? { expiresAt: input.intent.gesture.expiresAt }
      : {}),
    reason: overrides.reason ?? [...planned.reason],
  };
}

export function proceduralBlinkCommand(
  input: RendererBehaviorFacadeInput,
  operation: string,
): RendererBehaviorCommand {
  const command: RendererBehaviorCommand = {
    commandId: `${input.intent.intentId}:blink`,
    channel: "blink",
    status: "resolved",
    mode: "procedural",
    operation,
    target: input.idle
      ? `duration_scale:${input.idle.eye.blinkDurationScale.toFixed(3)}`
      : "blink_envelope",
    reason: [
      ...input.plan.channelOwnership.channels.blink.reason,
      ...(input.idle ? ["blink envelope remains separate from base eye openness"] : []),
    ],
  };
  command.blinkRequest = blinkRuntimeRequest(
    input.intent,
    input.plan.modelId,
    input.idle?.eye.blinkDurationScale ?? 1,
  );
  return command;
}

export function idleContinuityCommands(
  input: RendererBehaviorFacadeInput,
  operations: {
    baseline: string;
    micro: string;
    eye: string;
    eyeSupported: boolean;
  },
): RendererBehaviorCommand[] {
  const idle = input.idle;
  if (!idle) return [];
  return [
    {
      commandId: `${input.intent.intentId}:idle_baseline`,
      channel: "idle",
      status: idle.baseline.active ? "resolved" : "noop",
      mode: "procedural",
      operation: operations.baseline,
      target: "continuous_life_baseline",
      reason: [...idle.baseline.reason],
    },
    {
      commandId: `${input.intent.intentId}:micro_idle`,
      channel: "idle",
      status: idle.micro.active ? "resolved" : "noop",
      mode: idle.micro.active ? "additive" : "noop",
      operation: operations.micro,
      target: `amplitude:${idle.micro.amplitude.toFixed(3)}`,
      reason: [...idle.micro.reason],
    },
    {
      commandId: `${input.intent.intentId}:eye_baseline`,
      channel: "eye",
      status: operations.eyeSupported ? "resolved" : "unsupported",
      mode: operations.eyeSupported ? "procedural" : "noop",
      operation: operations.eye,
      target: `openness:${idle.eye.baseOpenness.toFixed(3)}`,
      reason: [...idle.eye.reason],
    },
  ];
}

export function finalizeFacadePlan(
  input: RendererBehaviorFacadeInput,
  adapter: RendererFacadeKind,
  commands: RendererBehaviorCommand[],
  reason: string[],
): RendererBehaviorFacadePlan {
  const normalized = commands.map((command) => command.operation.endsWith(".noop")
    && command.status !== "unsupported"
    && command.status !== "noop"
    ? {
        ...command,
        status: "noop" as const,
        mode: "noop" as const,
        reason: ["renderer exposes no executable primitive for this operation", ...command.reason],
      }
    : command);
  const executable = normalized.filter((command) => command.status === "resolved" || command.status === "fallback");
  const skipped = normalized.filter((command) => command.status === "unsupported" || command.status === "noop");
  return {
    schemaVersion: 1,
    mode: "dark",
    adapter,
    bodyKind: input.plan.bodyKind,
    modelId: input.plan.modelId,
    intentId: input.intent.intentId,
    generatedAt: input.generatedAt,
    commands: executable,
    skipped,
    restoreTarget: {
      strategy: "latest_behavior_intent",
      intentId: input.intent.intentId,
      stateRevision: input.intent.stateRevision,
    },
    reason,
  };
}
