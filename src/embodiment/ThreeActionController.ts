import * as THREE from "three";
import {
  ACTION_EXECUTION_EVENT_TYPES,
  type ActionExecutionEventPayload,
  type ActionExecutionEventType,
} from "../../shared/behavior/ActionLifecycle";
import {
  ACTION_CLAIM_CHANNELS,
  resolveActionChannelClaims,
  type ActionChannelClaims,
  type ResolvedActionChannelClaims,
} from "../../shared/behavior/ActionChannelClaims";

export type ThreeActionInterruptPolicy = "never" | "lower" | "always";
export type ThreeActionLifecycleType =
  | "requested"
  | "resolved"
  | "fallback"
  | "started"
  | "completed"
  | "interrupted"
  | "failed"
  | "noop";

export interface ThreeActionRequest {
  actionId: string;
  actionToken: string;
  resourceName: string;
  fallbackResources?: string[];
  claims?: ActionChannelClaims;
  priority?: number;
  interrupt?: ThreeActionInterruptPolicy;
  issuedAt: number;
  ttlMs?: number;
  fadeInSec?: number;
  fadeOutSec?: number;
}

export interface ThreeBaselineRef {
  intentId: string;
  stateRevision: number;
  resourceName?: string;
}

export interface ThreeActionLifecycleEvent {
  type: ThreeActionLifecycleType;
  actionId: string;
  actionToken: string;
  occurredAt: number;
  requestedResource: string;
  resolvedResource?: string;
  reason: string;
}

export interface ThreeActionRuntimeEventDraft {
  type: ActionExecutionEventType;
  capturedAt: number;
  payload: ActionExecutionEventPayload;
}

export function toThreeActionRuntimeEvent(
  event: ThreeActionLifecycleEvent,
  identity: { modelId: string; sessionId: string },
): ThreeActionRuntimeEventDraft | undefined {
  const type = event.type === "started"
    ? ACTION_EXECUTION_EVENT_TYPES.started
    : event.type === "completed"
      ? ACTION_EXECUTION_EVENT_TYPES.completed
      : event.type === "interrupted"
        ? ACTION_EXECUTION_EVENT_TYPES.interrupted
        : event.type === "failed"
          ? ACTION_EXECUTION_EVENT_TYPES.failed
          : undefined;
  if (!type) return undefined;
  return {
    type,
    capturedAt: event.occurredAt,
    payload: {
      actionId: event.actionId,
      executionId: event.actionId,
      actionToken: event.actionToken,
      modelId: identity.modelId,
      sessionId: identity.sessionId,
      requestedResource: event.requestedResource,
      ...(event.resolvedResource ? { resolvedResource: event.resolvedResource } : {}),
      reason: event.reason,
    },
  };
}

export interface ThreeBaselineRestoreRequest {
  strategy: "recompute_latest_behavior_intent";
  actionId: string;
  actionToken: string;
  reason: "completed" | "interrupted" | "failed";
  requestedAt: number;
  currentBaseline?: ThreeBaselineRef;
}

export interface ThreeActionHandle {
  readonly resourceName: string;
  prepareOneShot(): void;
  play(): void;
  fadeIn(durationSec: number): void;
  crossFadeFrom(previous: ThreeActionHandle, durationSec: number): void;
  fadeOut(durationSec: number): void;
  stop(): void;
}

export interface ThreeActionPort {
  resources(): string[];
  action(resourceName: string): ThreeActionHandle | undefined;
  onFinished(listener: (handle: ThreeActionHandle) => void): () => void;
  dispose(): void;
}

export interface ThreeActionControllerCallbacks {
  onLifecycle?: (event: ThreeActionLifecycleEvent) => void;
  onAcquireClaim?: (actionToken: string, request: ThreeActionRequest) => boolean | void;
  onReleaseClaim?: (actionToken: string, reason: string, releasedAt: number) => void;
  onRestoreRequested?: (request: ThreeBaselineRestoreRequest) => void;
}

export interface ThreeActiveActionState {
  actionId: string;
  actionToken: string;
  requestedResource: string;
  resolvedResource: string;
  priority: number;
  claims: ResolvedActionChannelClaims;
  startedAt: number;
}

export interface ThreeActionControllerSnapshot {
  loaded: boolean;
  registeredResources: string[];
  currentBaseline?: ThreeBaselineRef;
  activeActions: ThreeActiveActionState[];
}

export interface ThreeActionPlayResult {
  status: "started" | "blocked" | "noop" | "failed";
  actionId: string;
  resolvedResource?: string;
  reason: string;
}

interface ActiveAction extends ThreeActiveActionState {
  request: ThreeActionRequest;
  handle: ThreeActionHandle;
}

function normalizedDuration(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) ? Math.max(0, value as number) : fallback;
}

function normalizedPriority(value: number | undefined): number {
  return Number.isFinite(value) ? value as number : 0;
}

function actionsConflict(left: ActiveAction, rightClaims: ResolvedActionChannelClaims, resourceName: string): boolean {
  if (left.resolvedResource === resourceName) return true;
  return ACTION_CLAIM_CHANNELS.some((channel) => {
    const current = left.claims[channel];
    const incoming = rightClaims[channel];
    return current !== "none" && incoming !== "none" && (current === "exclusive" || incoming === "exclusive");
  });
}

function canInterrupt(active: ActiveAction, incomingPriority: number, policy: ThreeActionInterruptPolicy): boolean {
  if (policy === "always") return true;
  if (policy === "never") return false;
  return incomingPriority > active.priority;
}

export function requiresImmediateStop(reason: string): boolean {
  return reason === "runtime_takeover_disabled"
    || reason === "legacy_writer_resumed"
    || reason === "runtime_command_unsupported"
    || reason === "runtime_action_fallback"
    || reason === "body_composition_activation_failed";
}

export class ThreeActionController {
  private readonly active = new Map<string, ActiveAction>();
  private readonly actionIdByHandle = new Map<ThreeActionHandle, string>();
  private readonly terminalActionIds = new Set<string>();
  private readonly terminalActionOrder: string[] = [];
  private readonly acquiredTokens = new Set<string>();
  private readonly releasedTokens = new Set<string>();
  private readonly unsubscribeFinished: () => void;
  private currentBaseline?: ThreeBaselineRef;
  private disposed = false;

  constructor(
    private readonly port: ThreeActionPort,
    private readonly callbacks: ThreeActionControllerCallbacks = {},
  ) {
    this.unsubscribeFinished = port.onFinished((handle) => this.handleFinished(handle));
  }

  setCurrentBaseline(baseline: ThreeBaselineRef | undefined): boolean {
    if (this.disposed) return false;
    this.currentBaseline = baseline ? { ...baseline } : undefined;
    return true;
  }

  play(request: ThreeActionRequest, now = Date.now()): ThreeActionPlayResult {
    if (this.disposed) return { status: "noop", actionId: request.actionId, reason: "controller_unloaded" };
    if (this.active.has(request.actionId) || this.terminalActionIds.has(request.actionId)) {
      return { status: "noop", actionId: request.actionId, reason: "duplicate_action_id" };
    }
    this.emit("requested", request, now, "action_requested");
    if (request.ttlMs !== undefined && request.issuedAt + Math.max(0, request.ttlMs) <= now) {
      return this.result(request, "noop", "request_expired", now);
    }

    const candidates = [request.resourceName, ...(request.fallbackResources ?? [])]
      .map((resource) => resource.trim())
      .filter((resource, index, all) => Boolean(resource) && all.indexOf(resource) === index);
    const resolvedResource = candidates.find((resource) => this.port.action(resource));
    if (!resolvedResource) return this.result(request, "noop", "no_registered_clip", now);
    const handle = this.port.action(resolvedResource);
    if (!handle) return this.result(request, "failed", "clip_handle_unavailable", now);
    if (resolvedResource !== request.resourceName) {
      this.emit("fallback", request, now, "fallback_clip_selected", resolvedResource);
    }
    this.emit("resolved", request, now, "clip_resolved", resolvedResource);

    const claims = resolveActionChannelClaims(request.claims);
    const priority = normalizedPriority(request.priority);
    const interruptPolicy = request.interrupt ?? "lower";
    const conflicts = [...this.active.values()].filter((current) => actionsConflict(current, claims, resolvedResource));
    if (conflicts.some((current) => !canInterrupt(current, priority, interruptPolicy))) {
      this.emit("failed", request, now, "conflicting_action_has_priority", resolvedResource);
      return { status: "blocked", actionId: request.actionId, resolvedResource, reason: "conflicting_action_has_priority" };
    }
    if (this.acquiredTokens.has(request.actionToken)) {
      this.emit("failed", request, now, "action_token_already_active", resolvedResource);
      return { status: "blocked", actionId: request.actionId, resolvedResource, reason: "action_token_already_active" };
    }
    if (this.releasedTokens.has(request.actionToken)) {
      this.emit("failed", request, now, "action_token_already_released", resolvedResource);
      return { status: "blocked", actionId: request.actionId, resolvedResource, reason: "action_token_already_released" };
    }
    let claimAccepted = true;
    try {
      claimAccepted = this.callbacks.onAcquireClaim?.(request.actionToken, request) !== false;
    } catch {
      claimAccepted = false;
    }
    if (!claimAccepted) {
      this.emit("failed", request, now, "claim_acquire_rejected", resolvedResource);
      return { status: "blocked", actionId: request.actionId, resolvedResource, reason: "claim_acquire_rejected" };
    }
    this.acquiredTokens.add(request.actionToken);

    const fadeInSec = normalizedDuration(request.fadeInSec, 0.18);
    const fadeOutSec = normalizedDuration(request.fadeOutSec, 0.18);
    try {
      for (const current of conflicts) this.terminate(current, "interrupted", "interrupted_by_higher_priority_action", now, false, false);
      handle.prepareOneShot();
      handle.play();
      if (conflicts.length) {
        for (const current of conflicts) handle.crossFadeFrom(current.handle, fadeInSec);
      } else if (fadeInSec > 0) {
        handle.fadeIn(fadeInSec);
      }
      const active: ActiveAction = {
        actionId: request.actionId,
        actionToken: request.actionToken,
        requestedResource: request.resourceName,
        resolvedResource,
        priority,
        claims,
        startedAt: now,
        request: { ...request, fadeOutSec },
        handle,
      };
      this.active.set(request.actionId, active);
      this.actionIdByHandle.set(handle, request.actionId);
      this.emit("started", request, now, "action_started", resolvedResource);
      return { status: "started", actionId: request.actionId, resolvedResource, reason: "action_started" };
    } catch {
      handle.stop();
      this.releaseClaim(request.actionToken, "start_failed", now);
      this.markTerminal(request.actionId);
      this.emit("failed", request, now, "driver_start_failed", resolvedResource);
      this.requestRestore(request, "failed", now);
      return { status: "failed", actionId: request.actionId, resolvedResource, reason: "driver_start_failed" };
    }
  }

  interrupt(actionId: string, reason = "explicit_interrupt", now = Date.now()): boolean {
    const active = this.active.get(actionId);
    if (!active) return false;
    this.terminate(active, "interrupted", reason, now, true, true);
    return true;
  }

  interruptAll(reason = "runtime_takeover_disabled", now = Date.now()): number {
    if (this.disposed) return 0;
    const active = [...this.active.values()];
    for (const action of active) this.terminate(action, "interrupted", reason, now, true, true);
    return active.length;
  }

  unload(now = Date.now()): void {
    if (this.disposed) return;
    for (const active of [...this.active.values()]) {
      this.terminate(active, "interrupted", "model_unload", now, false, false);
    }
    this.unsubscribeFinished();
    this.port.dispose();
    this.currentBaseline = undefined;
    this.disposed = true;
  }

  snapshot(): ThreeActionControllerSnapshot {
    return {
      loaded: !this.disposed,
      registeredResources: this.disposed ? [] : this.port.resources(),
      ...(this.currentBaseline ? { currentBaseline: { ...this.currentBaseline } } : {}),
      activeActions: [...this.active.values()].map(({ request: _request, handle: _handle, ...state }) => ({
        ...state,
        claims: { ...state.claims },
      })),
    };
  }

  private handleFinished(handle: ThreeActionHandle): void {
    const actionId = this.actionIdByHandle.get(handle);
    if (!actionId) return;
    const active = this.active.get(actionId);
    if (!active || active.handle !== handle) return;
    this.terminate(active, "completed", "mixer_finished", Date.now(), true, true);
  }

  private terminate(
    active: ActiveAction,
    type: "completed" | "interrupted",
    reason: string,
    now: number,
    fadeOut: boolean,
    restore: boolean,
  ): void {
    if (!this.active.delete(active.actionId)) return;
    this.actionIdByHandle.delete(active.handle);
    this.markTerminal(active.actionId);
    if (fadeOut) {
      if (requiresImmediateStop(reason)) active.handle.stop();
      else {
        const duration = normalizedDuration(active.request.fadeOutSec, 0.18);
        if (duration > 0) active.handle.fadeOut(duration);
        else active.handle.stop();
      }
    }
    this.releaseClaim(active.actionToken, reason, now);
    this.emit(type, active.request, now, reason, active.resolvedResource);
    if (restore) this.requestRestore(active.request, type, now);
  }

  private releaseClaim(actionToken: string, reason: string, now: number): void {
    if (!this.acquiredTokens.delete(actionToken)) return;
    this.markReleasedToken(actionToken);
    try {
      this.callbacks.onReleaseClaim?.(actionToken, reason, now);
    } catch {  }
  }

  private requestRestore(
    request: ThreeActionRequest,
    reason: "completed" | "interrupted" | "failed",
    now: number,
  ): void {
    try {
      this.callbacks.onRestoreRequested?.({
        strategy: "recompute_latest_behavior_intent",
        actionId: request.actionId,
        actionToken: request.actionToken,
        reason,
        requestedAt: now,
        ...(this.currentBaseline ? { currentBaseline: { ...this.currentBaseline } } : {}),
      });
    } catch {  }
  }

  private result(
    request: ThreeActionRequest,
    status: "noop" | "failed",
    reason: string,
    now: number,
  ): ThreeActionPlayResult {
    this.markTerminal(request.actionId);
    this.emit(status === "noop" ? "noop" : "failed", request, now, reason);
    return { status, actionId: request.actionId, reason };
  }

  private emit(
    type: ThreeActionLifecycleType,
    request: ThreeActionRequest,
    occurredAt: number,
    reason: string,
    resolvedResource?: string,
  ): void {
    try {
      this.callbacks.onLifecycle?.({
        type,
        actionId: request.actionId,
        actionToken: request.actionToken,
        occurredAt,
        requestedResource: request.resourceName,
        ...(resolvedResource ? { resolvedResource } : {}),
        reason,
      });
    } catch {  }
  }

  private markTerminal(actionId: string): void {
    if (this.terminalActionIds.has(actionId)) return;
    this.terminalActionIds.add(actionId);
    this.terminalActionOrder.push(actionId);
    if (this.terminalActionOrder.length <= 512) return;
    const expired = this.terminalActionOrder.shift();
    if (expired) this.terminalActionIds.delete(expired);
  }

  private markReleasedToken(actionToken: string): void {
    this.releasedTokens.add(actionToken);
  }
}

class ThreeMixerActionHandle implements ThreeActionHandle {
  constructor(
    readonly resourceName: string,
    readonly action: THREE.AnimationAction,
  ) {}

  prepareOneShot(): void {
    this.action.reset().setLoop(THREE.LoopOnce, 1);
    this.action.clampWhenFinished = true;
    this.action.enabled = true;
    this.action.setEffectiveWeight(1);
  }

  play(): void {
    this.action.play();
  }

  fadeIn(durationSec: number): void {
    this.action.fadeIn(durationSec);
  }

  crossFadeFrom(previous: ThreeActionHandle, durationSec: number): void {
    if (durationSec <= 0) {
      previous.stop();
      return;
    }
    if (previous instanceof ThreeMixerActionHandle) {
      this.action.crossFadeFrom(previous.action, durationSec, false);
      return;
    }
    this.action.fadeIn(durationSec);
  }

  fadeOut(durationSec: number): void {
    this.action.fadeOut(durationSec);
  }

  stop(): void {
    this.action.stop();
  }
}

export function createThreeMixerActionPort(
  mixer: THREE.AnimationMixer,
  clips: readonly THREE.AnimationClip[],
): ThreeActionPort {
  const clipsByName = new Map(clips.filter((clip) => clip.name).map((clip) => [clip.name, clip]));
  const handlesByName = new Map<string, ThreeMixerActionHandle>();
  const handlesByAction = new Map<THREE.AnimationAction, ThreeMixerActionHandle>();

  function handle(resourceName: string): ThreeMixerActionHandle | undefined {
    const existing = handlesByName.get(resourceName);
    if (existing) return existing;
    const clip = clipsByName.get(resourceName);
    if (!clip) return undefined;
    const created = new ThreeMixerActionHandle(resourceName, mixer.clipAction(clip));
    handlesByName.set(resourceName, created);
    handlesByAction.set(created.action, created);
    return created;
  }

  return {
    resources: () => [...clipsByName.keys()],
    action: handle,
    onFinished(listener) {
      const finished = (event: THREE.AnimationMixerEventMap["finished"]) => {
        const completed = handlesByAction.get(event.action);
        if (completed) listener(completed);
      };
      mixer.addEventListener("finished", finished);
      return () => mixer.removeEventListener("finished", finished);
    },
    dispose() {
      for (const actionHandle of handlesByName.values()) actionHandle.stop();
      for (const clip of clipsByName.values()) mixer.uncacheClip(clip);
      handlesByName.clear();
      handlesByAction.clear();
      clipsByName.clear();
    },
  };
}
