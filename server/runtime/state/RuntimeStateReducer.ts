import type {
  ActivityState,
  AttentionState,
  OngoingView,
} from "../../../shared/behavior/BehaviorTypes";
import {
  RUNTIME_STATE_EVENT_TYPES,
  type RuntimePresencePayload,
  type RuntimeStateEvent,
} from "../events/RuntimeStateEvent";
import type { RuntimeEvent } from "../events/RuntimeEvent";
import type { CharacterRuntimeState } from "./RuntimeState";

interface RuntimeStatePatch {
  activity?: ActivityState;
  attention?: AttentionState;
  ongoing?: OngoingView | null;
}

export interface RuntimeStateReduction {
  state: CharacterRuntimeState;
  changed: boolean;
}

function userAttention(
  userId: string,
  at: number,
  strength: number,
  reason: string,
  mode: AttentionState["mode"],
): AttentionState {
  return {
    target: { kind: "user", id: userId, confidence: 1 },
    since: at,
    strength,
    reason,
    mode,
    confidence: 1,
  };
}

function idleActivity(at: number, source: string): ActivityState {
  return { mode: "idle", since: at, intensity: 0, source };
}

function idleAttention(at: number, reason: string): AttentionState {
  return {
    target: { kind: "none", confidence: 1 },
    since: at,
    strength: 0,
    reason,
    mode: "idle",
    confidence: 1,
  };
}

function workBaseline(task: { id: string; label: string }, at: number): RuntimeStatePatch {
  return {
    activity: { mode: "working", since: at, intensity: 0.75, source: "work_task" },
    attention: {
      target: {
        kind: "task",
        id: task.id,
        label: task.label,
        confidence: 1,
      },
      since: at,
      strength: 0.85,
      reason: "work_task_running",
      mode: "task_focus",
      confidence: 1,
    },
  };
}

function presencePatch(
  payload: RuntimePresencePayload,
  at: number,
  speakingIntensity: number,
  includeReplying: boolean,
  ongoing?: OngoingView,
): RuntimeStatePatch {
  if (payload.audioPlaying) {
    return {
      activity: { mode: "speaking", since: at, intensity: speakingIntensity, source: "audio_playback" },
      attention: userAttention(payload.userId, at, 0.85, "speaking_to_user", "social"),
    };
  }
  if (payload.talking || payload.listening) {
    return {
      activity: { mode: "listening", since: at, intensity: 0.6, source: "microphone" },
      attention: userAttention(payload.userId, at, 0.85, "listening_to_user", "listening"),
    };
  }
  if (includeReplying && payload.replying) {
    return {
      activity: { mode: "thinking", since: at, intensity: 0.5, source: "reply_generation" },
      attention: {
        target: { kind: "internal", confidence: 1 },
        since: at,
        strength: 0.75,
        reason: "reply_generation",
        mode: "thinking",
        confidence: 1,
      },
    };
  }
  if (ongoing?.kind === "work_task") {
    return workBaseline({ id: ongoing.id, label: ongoing.label }, at);
  }
  const reason = includeReplying ? "audio_playback_stopped" : "chat_request_finished";
  return {
    activity: idleActivity(at, reason),
    attention: idleAttention(at, reason),
  };
}

function sameActivity(a: ActivityState, b: ActivityState): boolean {
  return a.mode === b.mode
    && a.since === b.since
    && a.intensity === b.intensity
    && a.source === b.source;
}

function sameAttention(a: AttentionState, b: AttentionState): boolean {
  const secondaryA = a.secondaryTargets ?? [];
  const secondaryB = b.secondaryTargets ?? [];
  return a.target.kind === b.target.kind
    && a.target.id === b.target.id
    && a.target.label === b.target.label
    && a.target.confidence === b.target.confidence
    && a.since === b.since
    && a.strength === b.strength
    && a.reason === b.reason
    && a.mode === b.mode
    && a.confidence === b.confidence
    && secondaryA.length === secondaryB.length
    && secondaryA.every((target, index) => {
      const other = secondaryB[index];
      return target.kind === other.kind
        && target.id === other.id
        && target.label === other.label
        && target.confidence === other.confidence;
    });
}

function sameGoal(a: OngoingView | undefined, b: OngoingView | null): boolean {
  if (!a || !b) return !a && !b;
  return a.id === b.id
    && a.kind === b.kind
    && a.label === b.label
    && a.status === b.status
    && a.startedAt === b.startedAt
    && a.updatedAt === b.updatedAt
    && a.progress === b.progress
    && a.target === b.target
    && a.urgency === b.urgency
    && a.source === b.source;
}

function cloneActivity(value: ActivityState): ActivityState {
  return { ...value };
}

function cloneAttention(value: AttentionState): AttentionState {
  return {
    ...value,
    target: { ...value.target },
    ...(value.secondaryTargets
      ? { secondaryTargets: value.secondaryTargets.map((target) => ({ ...target })) }
      : {}),
  };
}

function cloneGoal(value: OngoingView): OngoingView {
  return { ...value };
}

function applyPatch(
  state: CharacterRuntimeState,
  event: RuntimeEvent,
  patch: RuntimeStatePatch,
): RuntimeStateReduction {
  const hasGoalPatch = Object.prototype.hasOwnProperty.call(patch, "ongoing");
  const activity = patch.activity && patch.activity.since >= state.activity.since
    ? patch.activity
    : undefined;
  const attention = patch.attention && patch.attention.since >= state.attention.since
    ? patch.attention
    : undefined;
  const requestedGoal = hasGoalPatch ? patch.ongoing ?? null : null;
  const goalIsFresh = !hasGoalPatch
    || !state.ongoing
    || event.capturedAt >= state.ongoing.updatedAt;

  const activityChanged = Boolean(activity && !sameActivity(state.activity, activity));
  const attentionChanged = Boolean(attention && !sameAttention(state.attention, attention));
  const goalChanged = hasGoalPatch && goalIsFresh && !sameGoal(state.ongoing, requestedGoal);
  if (!activityChanged && !attentionChanged && !goalChanged) return { state, changed: false };

  const next: CharacterRuntimeState = {
    ...state,
    revision: state.revision + 1,
    updatedAt: Math.max(state.updatedAt, event.receivedAt),
    ...(activityChanged && activity ? { activity: cloneActivity(activity) } : {}),
    ...(attentionChanged && attention ? { attention: cloneAttention(attention) } : {}),
    lastTransition: {
      eventId: event.id,
      eventType: event.type,
      source: { ...event.source },
      capturedAt: event.capturedAt,
      receivedAt: event.receivedAt,
    },
  };
  if (goalChanged) {
    if (requestedGoal) next.ongoing = cloneGoal(requestedGoal);
    else delete next.ongoing;
  }
  return { state: next, changed: true };
}

function patchForEvent(state: CharacterRuntimeState, event: RuntimeStateEvent): RuntimeStatePatch {
  const at = event.capturedAt;
  switch (event.type) {
    case RUNTIME_STATE_EVENT_TYPES.conversationRequestStarted:
      return {
        activity: { mode: "thinking", since: at, intensity: 0.6, source: "chat_request" },
        attention: event.payload.proactive
          ? {
              target: { kind: "internal", confidence: 1 },
              since: at,
              strength: 0.9,
              reason: "proactive_turn",
              mode: "thinking",
              confidence: 1,
            }
          : userAttention(event.payload.userId, at, 0.9, "user_turn", "thinking"),
      };
    case RUNTIME_STATE_EVENT_TYPES.conversationRequestFinished:
      return presencePatch(event.payload, at, 0.7, false, state.ongoing);
    case RUNTIME_STATE_EVENT_TYPES.conversationInterrupted:
      return {
        activity: { mode: "listening", since: at, intensity: 0.9, source: "full_duplex_barge_in" },
        attention: userAttention(event.payload.userId, at, 1, "user_interrupted", "alert"),
      };
    case RUNTIME_STATE_EVENT_TYPES.userSpeechStarted:
      return {
        activity: { mode: "listening", since: at, intensity: 0.85, source: "push_to_talk" },
        attention: userAttention(event.payload.userId, at, 1, "user_speaking", "listening"),
      };
    case RUNTIME_STATE_EVENT_TYPES.userSpeechEnded:
      return {
        activity: { mode: "thinking", since: at, intensity: 0.45, source: "speech_recognition" },
        attention: {
          target: { kind: "internal", confidence: 1 },
          since: at,
          strength: 0.7,
          reason: "recognizing_speech",
          mode: "thinking",
          confidence: 1,
        },
      };
    case RUNTIME_STATE_EVENT_TYPES.speechRecognitionFailed: {
      if (state.ongoing?.kind === "work_task") {
        return workBaseline({ id: state.ongoing.id, label: state.ongoing.label }, at);
      }
      const reason = `speech_recognition_${event.payload.reason}`;
      return {
        activity: idleActivity(at, reason),
        attention: idleAttention(at, reason),
      };
    }
    case RUNTIME_STATE_EVENT_TYPES.audioPlaybackChanged:
      return presencePatch(event.payload, at, 0.75, true, state.ongoing);
    case RUNTIME_STATE_EVENT_TYPES.workActivitySynchronized:
      if (event.payload.task) {
        const baseline = workBaseline(event.payload.task, at);
        const interactionActive = state.activity.mode === "listening"
          || state.activity.mode === "thinking"
          || state.activity.mode === "speaking";
        return interactionActive ? {} : baseline;
      }
      if (state.ongoing?.kind === "conversation") {
        const target = state.ongoing.target === "internal"
          ? { kind: "internal" as const, confidence: 0.9 }
          : {
              kind: "user" as const,
              id: state.ongoing.target || state.identity.userId,
              confidence: 0.9,
            };
        return {
          ...(state.activity.mode === "working"
            ? { activity: { mode: "thinking" as const, since: at, intensity: 0.6, source: "conversation_goal" } }
            : {}),
          ...(state.attention.target.kind === "task"
            ? {
                attention: {
                  target,
                  since: at,
                  strength: 0.75,
                  reason: "conversation_goal_resumed",
                  mode: "thinking" as const,
                  confidence: 0.9,
                },
              }
            : {}),
        };
      }
      return {
        ...(state.activity.mode === "working"
          ? { activity: idleActivity(at, "work_tasks_finished") }
          : {}),
        ...(state.attention.target.kind === "task"
          ? { attention: idleAttention(at, "work_tasks_finished") }
          : {}),
      };
    case RUNTIME_STATE_EVENT_TYPES.ongoingSynchronized:
      return { ongoing: event.payload.ongoing };
    default:
      return {};
  }
}

export function reduceRuntimeState(
  state: CharacterRuntimeState,
  event: RuntimeEvent,
): RuntimeStateReduction {
  if (!Object.values(RUNTIME_STATE_EVENT_TYPES).includes(event.type as RuntimeStateEvent["type"])) {
    return { state, changed: false };
  }
  return applyPatch(state, event, patchForEvent(state, event as RuntimeStateEvent));
}
