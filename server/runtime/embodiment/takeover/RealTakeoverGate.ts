import {
  TAKEOVER_CHANNELS,
  TAKEOVER_MODES,
  TAKEOVER_RENDERERS,
  type BehaviorTakeoverCommandPayload,
  type BehaviorTakeoverPolicy,
  type BehaviorTakeoverPolicyPatch,
  type TakeoverChannel,
  type TakeoverDowngradeCause,
  type TakeoverFallback,
  type TakeoverMode,
  type TakeoverRenderer,
} from "../../../../shared/behavior/RealTakeover";
import { AVATAR_PORT } from "../../../../shared/protocol";
import type { RendererBehaviorCommand } from "../facades/RendererBehaviorFacade";
import type { ParameterOwnershipDecision } from "./ParameterOwnershipGuard";

export interface TakeoverScope {
  renderer: TakeoverRenderer;
  modelId: string;
  channel: TakeoverChannel;
}

export interface PrepareTakeoverDispatchInput extends TakeoverScope {
  dispatchId: string;
  sessionId: string;
  intentId: string;
  stateRevision: number;
  generatedAt: number;
  command?: RendererBehaviorCommand;
  adapterFailure?: string;
  parameterOwnership?: ParameterOwnershipDecision;
  fallback?: TakeoverFallback;
}

function booleanRecord<T extends readonly string[]>(keys: T, value: boolean): Record<T[number], boolean> {
  return Object.fromEntries(keys.map((key) => [key, value])) as Record<T[number], boolean>;
}

function rendererModeRecord(): BehaviorTakeoverPolicy["rendererModes"] {
  return Object.fromEntries(TAKEOVER_RENDERERS.map((renderer) => [renderer, {}])) as BehaviorTakeoverPolicy["rendererModes"];
}

export const KNOWN_GOOD_NATURAL_POSTURE_MODELS = Object.freeze([
  `http://localhost:${AVATAR_PORT}/_takeover-test/sample-a.vrm`,
  `http://localhost:${AVATAR_PORT}/_takeover-test/sample-b.vrm`,
]);

export const KNOWN_GOOD_LIVE2D_MODELS = Object.freeze([
  "/models/sample/sample.model3.json",
]);

export function createDefaultTakeoverPolicy(): BehaviorTakeoverPolicy {
  const rendererModes = rendererModeRecord();
  rendererModes.sprite.sprite_state = "active";
  const modelModes: BehaviorTakeoverPolicy["modelModes"] = {
    ...Object.fromEntries(KNOWN_GOOD_NATURAL_POSTURE_MODELS.map((modelId) => [
      modelId,
      { renderer: "vrm" as const, channels: { posture: "active" as const, gesture: "active" as const } },
    ])),
    ...Object.fromEntries(KNOWN_GOOD_LIVE2D_MODELS.map((modelId) => [
      modelId,
      { renderer: "live2d" as const, channels: { expression: "active" as const, gesture: "active" as const } },
    ])),
  };
  return {
    schemaVersion: 1,
    revision: 1,
    globalEnabled: process.env.PARTITA_TAKEOVER_ENABLED !== "0",
    rendererEnabled: {
      ...booleanRecord(TAKEOVER_RENDERERS, true),
      live2d: process.env.PARTITA_TAKEOVER_LIVE2D !== "0",
      vrm: process.env.PARTITA_TAKEOVER_THREE !== "0",
      gltf: process.env.PARTITA_TAKEOVER_THREE !== "0",
      sprite: process.env.PARTITA_TAKEOVER_SPRITE !== "0",
    },
    channelEnabled: booleanRecord(TAKEOVER_CHANNELS, true),
    defaultMode: "shadow",
    rendererModes,
    modelModes,
  };
}

function isMode(value: unknown): value is TakeoverMode {
  return TAKEOVER_MODES.includes(value as TakeoverMode);
}

function clonePolicy(policy: BehaviorTakeoverPolicy): BehaviorTakeoverPolicy {
  return {
    ...policy,
    rendererEnabled: { ...policy.rendererEnabled },
    channelEnabled: { ...policy.channelEnabled },
    rendererModes: Object.fromEntries(TAKEOVER_RENDERERS.map((renderer) => [
      renderer,
      { ...policy.rendererModes[renderer] },
    ])) as BehaviorTakeoverPolicy["rendererModes"],
    modelModes: Object.fromEntries(Object.entries(policy.modelModes).map(([modelId, entry]) => [
      modelId,
      { renderer: entry.renderer, channels: { ...entry.channels } },
    ])),
  };
}

export class RealTakeoverGate {
  private policy: BehaviorTakeoverPolicy;

  constructor(policy = createDefaultTakeoverPolicy()) {
    this.policy = clonePolicy(policy);
  }

  snapshot(): BehaviorTakeoverPolicy {
    return clonePolicy(this.policy);
  }

  update(patch: BehaviorTakeoverPolicyPatch): BehaviorTakeoverPolicy {
    const next = clonePolicy(this.policy);
    if (typeof patch.globalEnabled === "boolean") next.globalEnabled = patch.globalEnabled;
    for (const renderer of TAKEOVER_RENDERERS) {
      const enabled = patch.rendererEnabled?.[renderer];
      if (typeof enabled === "boolean") next.rendererEnabled[renderer] = enabled;
    }
    for (const channel of TAKEOVER_CHANNELS) {
      const enabled = patch.channelEnabled?.[channel];
      if (typeof enabled === "boolean") next.channelEnabled[channel] = enabled;
    }
    if (patch.defaultMode !== undefined) {
      if (!isMode(patch.defaultMode)) throw new TypeError("invalid takeover default mode");
      next.defaultMode = patch.defaultMode;
    }
    if (patch.rendererMode) {
      if (!TAKEOVER_RENDERERS.includes(patch.rendererMode.renderer)) throw new TypeError("invalid takeover renderer");
      if (!TAKEOVER_CHANNELS.includes(patch.rendererMode.channel)) throw new TypeError("invalid takeover channel");
      if (!isMode(patch.rendererMode.mode)) throw new TypeError("invalid takeover renderer mode");
      next.rendererModes[patch.rendererMode.renderer][patch.rendererMode.channel] = patch.rendererMode.mode;
    }
    if (patch.modelMode) {
      if (!TAKEOVER_RENDERERS.includes(patch.modelMode.renderer)) throw new TypeError("invalid takeover model renderer");
      if (!TAKEOVER_CHANNELS.includes(patch.modelMode.channel)) throw new TypeError("invalid takeover model channel");
      const modelId = patch.modelMode.modelId.trim();
      if (!modelId) throw new TypeError("takeover modelId must be non-empty");
      const current = next.modelModes[modelId];
      if (current && current.renderer !== patch.modelMode.renderer) {
        throw new TypeError("takeover model renderer cannot change in place");
      }
      const channels = { ...(current?.channels ?? {}) };
      if (patch.modelMode.mode === null) delete channels[patch.modelMode.channel];
      else {
        if (!isMode(patch.modelMode.mode)) throw new TypeError("invalid takeover model mode");
        channels[patch.modelMode.channel] = patch.modelMode.mode;
      }
      if (Object.keys(channels).length) {
        next.modelModes[modelId] = { renderer: patch.modelMode.renderer, channels };
      } else {
        delete next.modelModes[modelId];
      }
    }
    next.revision += 1;
    this.policy = next;
    return this.snapshot();
  }

  requestedMode(scope: TakeoverScope): TakeoverMode {
    if (!this.policy.globalEnabled) return "legacy";
    if (!this.policy.rendererEnabled[scope.renderer]) return "legacy";
    if (!this.policy.channelEnabled[scope.channel]) return "legacy";
    const model = this.policy.modelModes[scope.modelId];
    if (model?.renderer === scope.renderer && model.channels[scope.channel]) {
      return model.channels[scope.channel]!;
    }
    return this.policy.rendererModes[scope.renderer][scope.channel] ?? this.policy.defaultMode;
  }

  prepare(input: PrepareTakeoverDispatchInput): BehaviorTakeoverCommandPayload {
    const requestedMode = this.requestedMode(input);
    const fallback = input.fallback ?? "legacy";
    const executable = input.command
      && (input.command.status === "resolved" || input.command.status === "fallback")
      && input.command.mode !== "noop";
    const adapterFailed = Boolean(input.adapterFailure);
    const ownershipRejected = input.parameterOwnership?.safeToExecute === false;
    const unavailable = !executable || adapterFailed || ownershipRejected;
    const effectiveMode = requestedMode === "active" && unavailable && fallback === "legacy"
      ? "legacy"
      : requestedMode;
    const downgradeCause: TakeoverDowngradeCause | undefined = effectiveMode === requestedMode
      ? undefined
      : adapterFailed
        ? "adapter_failure"
        : ownershipRejected
          ? "parameter_ownership"
          : input.command?.status === "unsupported"
            ? "unsupported"
            : "no_command";
    const writer = effectiveMode === "active"
      ? unavailable ? "none" : "runtime"
      : "legacy";
    const reason = [
      `takeover requested=${requestedMode} effective=${effectiveMode}`,
      ...(input.adapterFailure ? [`adapter failure: ${input.adapterFailure}`] : []),
      ...(ownershipRejected ? input.parameterOwnership!.reason : []),
      ...(requestedMode === "active" && !executable ? [`runtime command unavailable; fallback=${fallback}`] : []),
      ...(downgradeCause ? [`downgrade cause: ${downgradeCause}`] : []),
    ];
    return {
      schemaVersion: 1,
      dispatchId: input.dispatchId,
      sessionId: input.sessionId,
      renderer: input.renderer,
      modelId: input.modelId,
      channel: input.channel,
      requestedMode,
      effectiveMode,
      writer,
      ...(downgradeCause ? { downgradeCause } : {}),
      legacyMasked: effectiveMode === "active",
      fallback,
      intentId: input.intentId,
      stateRevision: input.stateRevision,
      generatedAt: input.generatedAt,
      ...(effectiveMode !== "legacy" && executable && !adapterFailed && !ownershipRejected
        ? {
            command: {
              commandId: input.command!.commandId,
              operation: input.command!.operation,
              target: input.command!.target,
              status: input.command!.status as "resolved" | "fallback",
              ...(input.command!.resourceName ? { resourceName: input.command!.resourceName } : {}),
              ...(input.command!.priority !== undefined ? { priority: input.command!.priority } : {}),
              ...(input.command!.actionToken ? { actionToken: input.command!.actionToken } : {}),
              ...(input.command!.claims ? { claims: { ...input.command!.claims } } : {}),
              ...(input.command!.expiresAt !== undefined ? { expiresAt: input.command!.expiresAt } : {}),
              ...(input.command!.expressionComposition
                ? { expressionComposition: input.command!.expressionComposition }
                : {}),
              ...(input.command!.gazeRequest
                ? { gazeRequest: input.command!.gazeRequest }
                : {}),
              ...(input.command!.blinkRequest
                ? { blinkRequest: input.command!.blinkRequest }
                : {}),
              ...(input.command!.postureRequest
                ? { postureRequest: input.command!.postureRequest }
                : {}),
            },
          }
        : {}),
      reason,
    };
  }
}
