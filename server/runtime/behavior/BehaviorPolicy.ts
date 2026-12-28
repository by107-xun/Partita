import type {
  ActivityMode,
  AttentionTargetRef,
  ExpressionIntent,
  SpeechIntent,
} from "../../../shared/behavior/BehaviorTypes";
import type { RuntimeAffectState } from "../state/RuntimeState";

export const BEHAVIOR_PRIORITY = Object.freeze({
  safety: 100,
  reflex: 90,
  interaction: 80,
  ongoing: 70,
  activity: 60,
  eventAccent: 50,
  activityExpression: 40,
  baseAffect: 30,
  idleGesture: 20,
  idle: 10,
});

export interface ActivityBehaviorPreset {
  posture: string;
  expression: string;
  speech: SpeechIntent["mode"];
  fallbackAttention: AttentionTargetRef["kind"];
}

export const ACTIVITY_BEHAVIOR_POLICY: Readonly<Record<ActivityMode, ActivityBehaviorPreset>> = Object.freeze({
  idle: { posture: "relaxed", expression: "calm", speech: "silent", fallbackAttention: "none" },
  listening: { posture: "attentive", expression: "calm", speech: "listening", fallbackAttention: "user" },
  thinking: { posture: "thinking", expression: "thinking", speech: "preparing", fallbackAttention: "internal" },
  speaking: { posture: "engaged", expression: "engaged", speech: "speaking", fallbackAttention: "user" },
  working: { posture: "focused", expression: "focused", speech: "silent", fallbackAttention: "task" },
  observing: { posture: "attentive", expression: "curious", speech: "silent", fallbackAttention: "screen" },
  waiting: { posture: "relaxed", expression: "calm", speech: "silent", fallbackAttention: "none" },
  reading: { posture: "focused", expression: "calm", speech: "silent", fallbackAttention: "screen" },
});

export function activityPriority(mode: ActivityMode): number {
  return mode === "listening" || mode === "thinking" || mode === "speaking"
    ? BEHAVIOR_PRIORITY.interaction
    : BEHAVIOR_PRIORITY.activity;
}

export function clampUnit(value: number | undefined, fallback = 0.5): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value as number));
}

export function baseAffectExpression(affect: RuntimeAffectState): ExpressionIntent {
  const mood = Math.max(-1, Math.min(1, affect.mood));
  const energy = clampUnit(affect.energy, 0.6);
  if (energy < 0.2) return { emotion: "tired", intensity: 0.75 - energy };
  if (mood >= 0.35) return { emotion: "happy", intensity: clampUnit(0.35 + mood * 0.45) };
  if (mood <= -0.35) return { emotion: "sad", intensity: clampUnit(0.35 + Math.abs(mood) * 0.45) };
  return { emotion: "neutral", intensity: clampUnit(0.25 + Math.abs(mood) * 0.25) };
}
