import { SEMANTIC_ACTIONS, type SemanticAction } from "../../../shared/behavior/SemanticAction";
import type { IdleContinuityPlan } from "../../../shared/behavior/IdleBehavior";
import type {
  AttentionState,
  AttentionTargetRef,
  BehaviorChannelDecision,
  BehaviorIntentDraft,
  BehaviorIntentLayer,
  OngoingView,
  OwnerStateView,
  TransientBehaviorEvent,
} from "../../../shared/behavior/BehaviorTypes";
import type { CharacterRuntimeState } from "../state/RuntimeState";
import {
  addBehaviorDraftCandidate,
  arbitrateBehaviorDraft,
  createBehaviorIntentDraft,
  type BehaviorArbitrationTrace,
  type BehaviorChannel,
  type BehaviorChannelValues,
} from "./BehaviorArbiter";
import {
  ACTIVITY_BEHAVIOR_POLICY,
  BEHAVIOR_PRIORITY,
  activityPriority,
  baseAffectExpression,
  clampUnit,
} from "./BehaviorPolicy";
import { IdleBehaviorController } from "./IdleBehaviorPolicy";

type AccentPayload = {
  emotion?: unknown;
  semanticAction?: unknown;
  intensity?: unknown;
};

export interface BehaviorDebugSnapshot {
  generatedAt: number;
  stateRevision: number;
  activity: CharacterRuntimeState["activity"];
  attention: CharacterRuntimeState["attention"];
  ongoing?: CharacterRuntimeState["ongoing"];
  idle: IdleContinuityPlan;
  activeAccents: Array<{
    id: string;
    kind: string;
    expiresAt: number;
    sourceEventId?: string;
  }>;
  draft: BehaviorIntentDraft;
  currentBehaviorIntent: CharacterRuntimeState["currentBehaviorIntent"];
  arbitration: BehaviorArbitrationTrace;
}

export interface BehaviorDirectorResult {
  draft: BehaviorIntentDraft;
  intent: NonNullable<CharacterRuntimeState["currentBehaviorIntent"]>;
  debug: BehaviorDebugSnapshot;
}

export interface BehaviorDirectorOptions {
  now?: number;
  intentId?: string;
  idle?: IdleContinuityPlan;
  suppressedGestureCandidateIds?: ReadonlySet<string>;
}

function addCandidate<K extends BehaviorChannel>(
  draft: BehaviorIntentDraft,
  layer: BehaviorIntentLayer,
  channel: K,
  decision: BehaviorChannelDecision<BehaviorChannelValues[K]>,
): void {
  addBehaviorDraftCandidate(draft, layer, channel, decision);
}

function ongoingIsLive(ongoing: OngoingView | undefined): ongoing is OngoingView {
  return Boolean(ongoing && (ongoing.status === "active" || ongoing.status === "waiting"));
}

function ownerStateIsLive(owner: OwnerStateView | undefined): owner is OwnerStateView {
  return Boolean(owner && owner.label && owner.basis !== "none" && owner.freshness !== "gone");
}

function ongoingAttention(ongoing: OngoingView): AttentionState {
  return {
    target: { kind: "task", id: ongoing.id, label: ongoing.label, confidence: 1 },
    since: ongoing.updatedAt,
    strength: ongoing.status === "active" ? 0.85 : 0.55,
    reason: `goal_${ongoing.kind}`,
    mode: "task_focus",
    confidence: 1,
  };
}

function activityAttentionMode(mode: CharacterRuntimeState["activity"]["mode"]): AttentionState["mode"] {
  if (mode === "listening") return "listening";
  if (mode === "thinking") return "thinking";
  if (mode === "working" || mode === "reading") return "task_focus";
  if (mode === "observing") return "watching";
  if (mode === "speaking") return "social";
  if (mode === "waiting") return "searching";
  return "idle";
}

function fallbackTarget(state: CharacterRuntimeState): AttentionTargetRef {
  const preset = ACTIVITY_BEHAVIOR_POLICY[state.activity.mode];
  if (preset.fallbackAttention === "user") return { kind: "user", id: state.identity.userId };
  if (preset.fallbackAttention === "task" && ongoingIsLive(state.ongoing)) {
    return { kind: "task", id: state.ongoing.id, label: state.ongoing.label };
  }
  return { kind: preset.fallbackAttention };
}

function semanticAction(value: unknown): SemanticAction | undefined {
  return typeof value === "string" && (SEMANTIC_ACTIONS as readonly string[]).includes(value)
    ? value as SemanticAction
    : undefined;
}

function accentPayload(event: TransientBehaviorEvent): AccentPayload {
  return event.payload && typeof event.payload === "object" ? event.payload as AccentPayload : {};
}

function transientReasons(event: TransientBehaviorEvent): string[] {
  return [
    `transient:${event.kind}`,
    `transient_id:${event.id}`,
    ...(event.sourceEventId ? [`source_event_id:${event.sourceEventId}`] : []),
  ];
}

function addOwnerStateCandidates(draft: BehaviorIntentDraft, owner: OwnerStateView): void {
  const legacyStrength = owner.freshness === "active" ? 0.85 : 0.55;
  const focusStrength = owner.focus !== undefined && process.env.PARTITA_ATTENTION_GAZE !== "0" ? owner.focus : legacyStrength;
  const attention: AttentionState = {
    target: {
      kind: "task", id: OWNER_STATE_ID, label: owner.label,
      confidence: owner.basis === "said" ? 0.8 : 0.5,
    },
    since: owner.updatedAt,
    strength: focusStrength,
    reason: `owner_state_${owner.basis}${focusStrength !== legacyStrength ? "+attention" : ""}`,
    mode: "task_focus",
    confidence: owner.basis === "said" ? 0.8 : 0.5,
  };
  const reason = [`owner_state:${owner.basis}`, `owner_state_freshness:${owner.freshness}`];
  const common = { priority: BEHAVIOR_PRIORITY.ongoing, source: "owner_state" as const, reason };
  addCandidate(draft, "ongoing", "attention", { value: attention, ...common });
  addCandidate(draft, "ongoing", "gaze", { value: { target: attention.target, intensity: attention.strength }, ...common });
  addCandidate(draft, "ongoing", "posture", { value: { stance: "focused", intensity: attention.strength }, ...common });
  addCandidate(draft, "ongoing", "spatial", { value: { anchor: "task", targetId: OWNER_STATE_ID, distance: "normal" }, ...common });
}

const OWNER_STATE_ID = "runtime-focus";

function addOngoingCandidates(draft: BehaviorIntentDraft, ongoing: OngoingView): void {
  if (ongoing.kind === "work_task") {
    const attention = ongoingAttention(ongoing);
    addCandidate(draft, "ongoing", "attention", {
      value: attention,
      priority: BEHAVIOR_PRIORITY.ongoing,
      source: "ongoing",
      reason: [`ongoing:${ongoing.kind}`, `ongoing_id:${ongoing.id}`],
    });
    addCandidate(draft, "ongoing", "gaze", {
      value: { target: attention.target, intensity: attention.strength },
      priority: BEHAVIOR_PRIORITY.ongoing,
      source: "ongoing",
      reason: [`ongoing:${ongoing.kind}`, `ongoing_id:${ongoing.id}`],
    });
    addCandidate(draft, "ongoing", "posture", {
      value: { stance: "focused", intensity: attention.strength },
      priority: BEHAVIOR_PRIORITY.ongoing,
      source: "ongoing",
      reason: [`ongoing:${ongoing.kind}`, `ongoing_id:${ongoing.id}`],
    });
    addCandidate(draft, "ongoing", "spatial", {
      value: { anchor: "task", targetId: ongoing.id, distance: "normal" },
      priority: BEHAVIOR_PRIORITY.ongoing,
      source: "ongoing",
      reason: [`ongoing:${ongoing.kind}`, `ongoing_id:${ongoing.id}`],
    });
    return;
  }
  if (ongoing.kind === "conversation") {
    addCandidate(draft, "ongoing", "spatial", {
      value: { anchor: "user", distance: "normal" },
      priority: BEHAVIOR_PRIORITY.ongoing,
      source: "ongoing",
      reason: [`ongoing:${ongoing.kind}`, `ongoing_id:${ongoing.id}`],
    });
  }
}

function addActivityCandidates(draft: BehaviorIntentDraft, state: CharacterRuntimeState): void {
  const preset = ACTIVITY_BEHAVIOR_POLICY[state.activity.mode];
  const priority = activityPriority(state.activity.mode);
  const target = fallbackTarget(state);
  const strength = clampUnit(state.activity.intensity, state.activity.mode === "idle" ? 0 : 0.7);
  const reason = [`activity:${state.activity.mode}`, ...(state.activity.source ? [`source:${state.activity.source}`] : [])];

  addCandidate(draft, "activity", "attention", {
    value: {
      target: { ...target, confidence: 0.8 },
      since: state.activity.since,
      strength,
      reason: `activity_${state.activity.mode}`,
      mode: activityAttentionMode(state.activity.mode),
      confidence: 0.8,
    },
    priority,
    source: "activity",
    reason,
  });
  addCandidate(draft, "activity", "gaze", {
    value: { target, intensity: strength },
    priority,
    source: "activity",
    reason,
  });
  addCandidate(draft, "activity", "posture", {
    value: { stance: preset.posture, intensity: strength },
    priority,
    source: "activity",
    reason,
  });
  addCandidate(draft, "activity", "speech", {
    value: { mode: preset.speech },
    priority,
    source: "activity",
    reason,
  });
  addCandidate(draft, "activity", "expression", {
    value: { emotion: preset.expression, intensity: Math.max(0.25, strength * 0.65) },
    priority: BEHAVIOR_PRIORITY.activityExpression,
    source: "activity",
    reason,
  });
}

function addAttentionCandidates(draft: BehaviorIntentDraft, state: CharacterRuntimeState): void {
  if (state.attention.target.kind === "none") return;
  const reason = [
    `attention:${state.attention.target.kind}`,
    ...(state.attention.reason ? [`reason:${state.attention.reason}`] : []),
  ];
  addCandidate(draft, "interaction", "attention", {
    value: state.attention,
    priority: BEHAVIOR_PRIORITY.interaction,
    source: "attention",
    reason,
  });
  addCandidate(draft, "interaction", "gaze", {
    value: { target: state.attention.target, intensity: clampUnit(state.attention.strength) },
    priority: BEHAVIOR_PRIORITY.interaction,
    source: "attention",
    reason,
  });
}

function addTransientCandidates(
  draft: BehaviorIntentDraft,
  events: readonly TransientBehaviorEvent[],
  now: number,
  suppressedGestureCandidateIds: ReadonlySet<string>,
): void {
  for (const event of events) {
    if (event.expiresAt <= now) continue;
    const payload = accentPayload(event);
    const intensity = clampUnit(typeof payload.intensity === "number" ? payload.intensity : undefined, 0.7);
    if (event.kind === "avatar.touch") {
      const priority = Math.min(BEHAVIOR_PRIORITY.safety - 1, Math.max(BEHAVIOR_PRIORITY.reflex, event.priority));
      const action = semanticAction(payload.semanticAction) ?? "touch_reaction";
      const candidateId = `${event.id}:gesture`;
      if (!suppressedGestureCandidateIds.has(candidateId)) {
        addCandidate(draft, "reflex", "gesture", {
          value: { semanticAction: action, intensity },
          priority,
          source: "reflex",
          reason: transientReasons(event),
          expiresAt: event.expiresAt,
          candidateId,
          createdAt: event.occurredAt,
        });
      }
      addCandidate(draft, "reflex", "expression", {
        value: { emotion: typeof payload.emotion === "string" ? payload.emotion : "happy", intensity },
        priority,
        source: "reflex",
        reason: transientReasons(event),
        expiresAt: event.expiresAt,
        candidateId: `${event.id}:expression`,
        createdAt: event.occurredAt,
      });
      continue;
    }
    if (event.kind === "reply.accent") {
      const priority = Math.min(
        BEHAVIOR_PRIORITY.reflex - 1,
        Math.max(BEHAVIOR_PRIORITY.eventAccent, event.priority),
      );
      if (typeof payload.emotion === "string" && payload.emotion.trim()) {
        addCandidate(draft, "event_accent", "expression", {
          value: { emotion: payload.emotion.trim(), intensity },
          priority,
          source: "event_accent",
          reason: transientReasons(event),
          expiresAt: event.expiresAt,
          candidateId: `${event.id}:expression`,
          createdAt: event.occurredAt,
        });
      }
      const action = semanticAction(payload.semanticAction);
      const candidateId = `${event.id}:gesture`;
      if (action && !suppressedGestureCandidateIds.has(candidateId)) {
        addCandidate(draft, "event_accent", "gesture", {
          value: { semanticAction: action, intensity },
          priority,
          source: "event_accent",
          reason: transientReasons(event),
          expiresAt: event.expiresAt,
          candidateId,
          createdAt: event.occurredAt,
        });
      }
      continue;
    }
    if (event.kind === "conversation.interrupt") {
      const priority = Math.min(BEHAVIOR_PRIORITY.safety - 1, Math.max(BEHAVIOR_PRIORITY.reflex, event.priority));
      const reason = transientReasons(event);
      addCandidate(draft, "reflex", "posture", {
        value: { stance: "attentive", intensity },
        priority,
        source: "reflex",
        reason,
        expiresAt: event.expiresAt,
        candidateId: `${event.id}:posture`,
        createdAt: event.occurredAt,
      });
      const candidateId = `${event.id}:gesture`;
      if (!suppressedGestureCandidateIds.has(candidateId)) {
        addCandidate(draft, "reflex", "gesture", {
          value: { semanticAction: semanticAction(payload.semanticAction) ?? "look_at_user", intensity },
          priority,
          source: "reflex",
          reason,
          expiresAt: event.expiresAt,
          candidateId,
          createdAt: event.occurredAt,
        });
      }
      addCandidate(draft, "reflex", "expression", {
        value: { emotion: typeof payload.emotion === "string" ? payload.emotion : "surprised", intensity },
        priority,
        source: "reflex",
        reason,
        expiresAt: event.expiresAt,
        candidateId: `${event.id}:expression`,
        createdAt: event.occurredAt,
      });
    }
  }
}

function addIdleCandidates(
  draft: BehaviorIntentDraft,
  idle: IdleContinuityPlan,
  suppressedGestureCandidateIds: ReadonlySet<string>,
): void {
  addCandidate(draft, "idle", "spatial", {
    value: { anchor: "current" },
    priority: BEHAVIOR_PRIORITY.idle,
    source: "idle",
    reason: ["current_position_baseline"],
  });
  const candidateId = `idle-gesture:${idle.gesture.startedAt ?? idle.generatedAt}`;
  if (
    idle.gesture.phase !== "active"
    || !idle.gesture.semanticAction
    || idle.gesture.activeUntil === undefined
    || suppressedGestureCandidateIds.has(candidateId)
  ) return;
  addCandidate(draft, "event_accent", "gesture", {
    value: { semanticAction: idle.gesture.semanticAction, intensity: 0.35 },
    priority: BEHAVIOR_PRIORITY.idleGesture,
    source: "idle",
    reason: ["low_frequency_idle_gesture", ...idle.gesture.reason],
    expiresAt: idle.gesture.activeUntil,
    candidateId,
    createdAt: idle.gesture.startedAt ?? idle.generatedAt,
  });
}

export function directBehavior(
  state: CharacterRuntimeState,
  options: BehaviorDirectorOptions = {},
): BehaviorDirectorResult {
  const now = options.now ?? Date.now();
  const idle = options.idle ?? new IdleBehaviorController().evaluate(state, now);
  const suppressedGestureCandidateIds = options.suppressedGestureCandidateIds ?? new Set<string>();
  const intentId = options.intentId ?? `behavior:${state.identity.conversationId}:${state.revision}:${now}`;
  const draft = createBehaviorIntentDraft({
    draftId: `${intentId}:draft`,
    generatedAt: now,
    stateRevision: state.revision,
  });
  if (ongoingIsLive(state.ongoing)) addOngoingCandidates(draft, state.ongoing);
  if (ownerStateIsLive(state.ownerState)) addOwnerStateCandidates(draft, state.ownerState);
  addActivityCandidates(draft, state);
  addAttentionCandidates(draft, state);
  addCandidate(draft, "base", "expression", {
    value: baseAffectExpression(state.affect),
    priority: BEHAVIOR_PRIORITY.baseAffect,
    source: "base_affect",
    reason: ["runtime_affect_baseline"],
  });
  addIdleCandidates(draft, idle, suppressedGestureCandidateIds);
  addTransientCandidates(draft, state.transientEvents, now, suppressedGestureCandidateIds);

  const activeAccents = state.transientEvents
    .filter((event) => event.expiresAt > now && (
      event.kind === "avatar.touch"
      || event.kind === "reply.accent"
      || event.kind === "conversation.interrupt"
    ))
    .map((event) => ({
      id: event.id,
      kind: event.kind,
      expiresAt: event.expiresAt,
      ...(event.sourceEventId ? { sourceEventId: event.sourceEventId } : {}),
    }));
  const arbitration = arbitrateBehaviorDraft(draft, { intentId });
  return {
    draft,
    intent: arbitration.intent,
    debug: {
      generatedAt: now,
      stateRevision: state.revision,
      activity: state.activity,
      attention: state.attention,
      ...(state.ongoing ? { ongoing: state.ongoing } : {}),
      idle,
      activeAccents,
      draft,
      currentBehaviorIntent: arbitration.intent,
      arbitration: arbitration.trace,
    },
  };
}
