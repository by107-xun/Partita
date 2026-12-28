export const TAKEOVER_MODES = ["legacy", "shadow", "active"] as const;
export type TakeoverMode = (typeof TAKEOVER_MODES)[number];

export const TAKEOVER_RENDERERS = ["live2d", "vrm", "gltf", "sprite", "pmx"] as const;
export type TakeoverRenderer = (typeof TAKEOVER_RENDERERS)[number];

export const TAKEOVER_CHANNELS = [
  "attention",
  "gaze",
  "eye",
  "blink",
  "expression",
  "posture",
  "gesture",
  "speech",
  "spatial",
  "sprite_state",
] as const;
export type TakeoverChannel = (typeof TAKEOVER_CHANNELS)[number];

export interface ModelTakeoverModes {
  renderer: TakeoverRenderer;
  channels: Partial<Record<TakeoverChannel, TakeoverMode>>;
}
export interface BehaviorTakeoverPolicy {
  schemaVersion: 1;
  revision: number;
  globalEnabled: boolean;
  rendererEnabled: Record<TakeoverRenderer, boolean>;
  channelEnabled: Record<TakeoverChannel, boolean>;
  defaultMode: TakeoverMode;
  rendererModes: Record<TakeoverRenderer, Partial<Record<TakeoverChannel, TakeoverMode>>>;
  modelModes: Record<string, ModelTakeoverModes>;
}

export interface BehaviorTakeoverPolicyPatch {
  globalEnabled?: boolean;
  rendererEnabled?: Partial<Record<TakeoverRenderer, boolean>>;
  channelEnabled?: Partial<Record<TakeoverChannel, boolean>>;
  defaultMode?: TakeoverMode;
  rendererMode?: {
    renderer: TakeoverRenderer;
    channel: TakeoverChannel;
    mode: TakeoverMode;
  };
  modelMode?: {
    modelId: string;
    renderer: TakeoverRenderer;
    channel: TakeoverChannel;
    mode: TakeoverMode | null;
  };
}

export type TakeoverFallback = "legacy" | "safe_noop";
export type TakeoverWriter = "legacy" | "runtime" | "none";

export const TAKEOVER_DOWNGRADE_CAUSES = ["no_command", "unsupported", "adapter_failure", "parameter_ownership"] as const;
export type TakeoverDowngradeCause = (typeof TAKEOVER_DOWNGRADE_CAUSES)[number];

export interface BehaviorTakeoverCommandPayload {
  schemaVersion: 1;
  dispatchId: string;
  sessionId: string;
  renderer: TakeoverRenderer;
  modelId: string;
  channel: TakeoverChannel;
  requestedMode: TakeoverMode;
  effectiveMode: TakeoverMode;
  writer: TakeoverWriter;
  downgradeCause?: TakeoverDowngradeCause;
  legacyMasked: boolean;
  fallback: TakeoverFallback;
  intentId: string;
  stateRevision: number;
  generatedAt: number;
  command?: {
    commandId: string;
    operation: string;
    target: string;
    status: "resolved" | "fallback";
    resourceName?: string;
    priority?: number;
    actionToken?: string;
    claims?: import("./ActionChannelClaims").ActionChannelClaims;
    expiresAt?: number;
    expressionComposition?: import("../embodiment/ExpressionComposition").ExpressionCompositionRequest;
    gazeRequest?: import("../embodiment/GazeRuntime").GazeRuntimeRequest;
    blinkRequest?: import("../embodiment/BlinkRuntime").BlinkRuntimeRequest;
    postureRequest?: import("../embodiment/PostureRuntime").PostureRuntimeRequest;
  };
  reason: string[];
}

export interface BehaviorTakeoverResultPayload {
  dispatchId: string;
  sessionId: string;
  renderer: TakeoverRenderer;
  modelId: string;
  channel: TakeoverChannel;
  result: "applied" | "shadow" | "legacy" | "fallback_legacy" | "safe_noop" | "stale";
  actualTarget?: string;
  reason: string;
}
