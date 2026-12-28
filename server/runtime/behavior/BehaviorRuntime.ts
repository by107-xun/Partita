import type { RuntimeStatus } from "../../../shared/protocol";
import type { TransientBehaviorEvent } from "../../../shared/behavior/BehaviorTypes";
import type { ActionExecutionEventPayload } from "../../../shared/behavior/ActionLifecycle";
import { normalizeRuntimeEvent, type EventNormalizerOptions } from "../events/EventNormalizer";
import type { RuntimeEventCorrection, RuntimeEventInput } from "../events/RuntimeEvent";
import { normalizeActionLifecycleEvent, type ActionLifecycleRuntimeEvent } from "../events/ActionLifecycleEvent";
import type { ConversationRuntime } from "../state/ConversationRuntime";
import { BEHAVIOR_CHANNELS } from "./BehaviorArbiter";
import { directBehavior, type BehaviorDebugSnapshot } from "./BehaviorDirector";
import type { ActionLifecycleReduction, ActionLifecycleRuntimeSnapshot } from "./ActionLifecycleRuntime";
import type { ChannelOwnershipPlan } from "./ownership/ChannelOwnershipPolicy";

export interface BehaviorDarkRunSnapshot extends BehaviorDebugSnapshot {
  mode: "dark";
  trigger: string;
  conversationId: string;
}

export interface RuntimeBehaviorStatusWithIdle extends NonNullable<RuntimeStatus["behavior"]> {
  idle: BehaviorDebugSnapshot["idle"];
  actionLifecycle: ActionLifecycleRuntimeSnapshot;
}

const TRANSIENT_EVENT_POLICY = Object.freeze({
  "avatar.touch": { durationMs: 2_200, priority: 90 },
  "reply.accent": { durationMs: 12_000, priority: 50 },
  "conversation.interrupt": { durationMs: 1_600, priority: 90 },
} as const);

type SupportedTransientEventType = keyof typeof TRANSIENT_EVENT_POLICY;

export interface BehaviorEventRecordResult {
  accepted: boolean;
  corrections: RuntimeEventCorrection[];
  event?: TransientBehaviorEvent;
  snapshot?: BehaviorDarkRunSnapshot;
}

export interface BehaviorActionLifecycleRecordResult {
  accepted: boolean;
  duplicate: boolean;
  event: ActionLifecycleRuntimeEvent;
  reduction: ActionLifecycleReduction;
  snapshot?: BehaviorDarkRunSnapshot;
}

function isSupportedTransientEvent(type: string): type is SupportedTransientEventType {
  return Object.prototype.hasOwnProperty.call(TRANSIENT_EVENT_POLICY, type);
}

function pruneExpiredEvents(runtime: ConversationRuntime, now: number): boolean {
  const active = runtime.state.transientEvents.filter((event) => event.expiresAt > now);
  if (active.length === runtime.state.transientEvents.length) return false;
  runtime.state.transientEvents = active;
  runtime.state.revision += 1;
  runtime.state.updatedAt = now;
  return true;
}

/** Compute and retain an intent for diagnostics without dispatching it to an avatar. */
export function refreshBehaviorDarkRun(
  runtime: ConversationRuntime,
  trigger: string,
  now = Date.now(),
): BehaviorDarkRunSnapshot {
  pruneExpiredEvents(runtime, now);
  runtime.actionLifecycle.pruneExpired(now);
  const idle = runtime.idleBehavior.evaluate(runtime.state, now);
  const result = directBehavior(runtime.state, {
    now,
    idle,
    suppressedGestureCandidateIds: runtime.actionLifecycle.suppressedGestureTokens(),
  });
  runtime.state.currentBehaviorIntent = result.intent;
  const snapshot: BehaviorDarkRunSnapshot = {
    mode: "dark",
    trigger,
    conversationId: runtime.conversationId,
    ...result.debug,
    currentBehaviorIntent: result.intent,
  };
  runtime.behaviorDebug = snapshot;
  return snapshot;
}

export function observeBehaviorActionPlan(
  runtime: ConversationRuntime,
  plan: ChannelOwnershipPlan,
  options: { modelId: string; sessionId: string; observedAt?: number; expiresAt?: number },
): boolean {
  return runtime.actionLifecycle.observePlan(plan, options);
}

export function recordBehaviorActionLifecycleEvent(
  runtime: ConversationRuntime,
  input: RuntimeEventInput<ActionExecutionEventPayload>,
  options: EventNormalizerOptions = {},
): BehaviorActionLifecycleRecordResult {
  const receivedAt = options.receivedAt ?? (options.now ?? Date.now)();
  const event = normalizeActionLifecycleEvent(input, receivedAt);
  const reduction = runtime.actionLifecycle.reduce(event);
  let snapshot: BehaviorDarkRunSnapshot | undefined;
  if (reduction.changed) {
    runtime.idleBehavior.completeGesture(event.payload.actionToken, event.receivedAt);
    snapshot = refreshBehaviorDarkRun(runtime, `event:${event.type}`, event.receivedAt);
  }
  return {
    accepted: reduction.accepted,
    duplicate: reduction.duplicate,
    event,
    reduction,
    ...(snapshot ? { snapshot } : {}),
  };
}

export function recordBehaviorTransientEvent<TPayload>(
  runtime: ConversationRuntime,
  input: RuntimeEventInput<TPayload>,
  options: EventNormalizerOptions = {},
): BehaviorEventRecordResult {
  const normalized = normalizeRuntimeEvent(input, options);
  const { event } = normalized;
  if (!isSupportedTransientEvent(event.type)) {
    return { accepted: false, corrections: normalized.corrections };
  }

  const policy = TRANSIENT_EVENT_POLICY[event.type];
  const now = event.receivedAt;
  const duplicate = runtime.state.transientEvents.find((current) => (
    current.expiresAt > now && current.sourceEventId === event.id
  ));
  if (duplicate) {
    return {
      accepted: true,
      corrections: normalized.corrections,
      event: duplicate,
      ...(runtime.behaviorDebug ? { snapshot: runtime.behaviorDebug } : {}),
    };
  }
  const transient: TransientBehaviorEvent = {
    id: `transient:${event.id}`,
    kind: event.type,
    occurredAt: event.capturedAt,
    expiresAt: now + policy.durationMs,
    priority: policy.priority,
    payload: event.payload,
    sourceEventId: event.id,
  };
  runtime.state.transientEvents = runtime.state.transientEvents.filter((current) => (
    current.expiresAt > now
    && current.kind !== transient.kind
  ));
  runtime.state.transientEvents.push(transient);
  runtime.state.revision += 1;
  runtime.state.updatedAt = now;
  const snapshot = refreshBehaviorDarkRun(runtime, `event:${event.type}`, now);
  return { accepted: true, corrections: normalized.corrections, event: transient, snapshot };
}

export function behaviorDarkRunStatus(runtime?: ConversationRuntime, now = Date.now()): RuntimeBehaviorStatusWithIdle | null {
  if (runtime) {
    const transientExpired = runtime.state.transientEvents.some((event) => event.expiresAt <= now);
    const idleTransitionDue = (runtime.behaviorDebug?.idle.nextTransitionAt ?? Number.POSITIVE_INFINITY) <= now;
    const actionLeaseExpired = runtime.actionLifecycle.pruneExpired(now).length > 0;
    if (transientExpired || idleTransitionDue || actionLeaseExpired) {
      const trigger = transientExpired
        ? "transient_events_expired"
        : actionLeaseExpired
          ? "action_lease_expired"
          : "idle_policy_tick";
      refreshBehaviorDarkRun(runtime, trigger, now);
    }
  }
  const snapshot = runtime?.behaviorDebug;
  if (!snapshot) return null;

  const channels = Object.fromEntries(BEHAVIOR_CHANNELS.map((channel) => {
    const winner = snapshot.arbitration.channels[channel].winner;
    return [channel, winner ?? null];
  })) as RuntimeStatus["behavior"] extends infer T
    ? T extends { channels: infer C } ? C : never
    : never;

  return {
    mode: snapshot.mode,
    trigger: snapshot.trigger,
    conversationId: snapshot.conversationId,
    generatedAt: new Date(snapshot.generatedAt).toISOString(),
    stateRevision: snapshot.stateRevision,
    activity: snapshot.activity,
    attention: snapshot.attention,
    ...(snapshot.ongoing ? { ongoing: snapshot.ongoing } : {}),
    idle: snapshot.idle,
    actionLifecycle: runtime!.actionLifecycle.snapshot(),
    activeAccents: snapshot.activeAccents,
    intent: snapshot.currentBehaviorIntent,
    channels,
  };
}
