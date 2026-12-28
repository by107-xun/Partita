import type { SemanticAction } from "./SemanticAction";

export type ActivityMode =
  | "idle"
  | "listening"
  | "thinking"
  | "speaking"
  | "working"
  | "observing"
  | "waiting"
  | "reading";

export interface ActivityState {
  mode: ActivityMode;
  since: number;
  intensity?: number;
  source?: string;
}

export type AttentionTargetKind =
  | "user"
  | "person"
  | "object"
  | "screen"
  | "location"
  | "task"
  | "internal"
  | "none";

export interface AttentionTargetRef {
  kind: AttentionTargetKind;
  id?: string;
  label?: string;
  confidence?: number;
}

export type AttentionMode =
  | "idle"
  | "listening"
  | "watching"
  | "task_focus"
  | "searching"
  | "thinking"
  | "social"
  | "alert";

export interface AttentionState {
  target: AttentionTargetRef;
  since: number;
  strength: number;
  reason?: string;
  mode?: AttentionMode;
  confidence?: number;
  secondaryTargets?: AttentionTargetRef[];
}

export type OngoingKind = "conversation" | "work_task" | "none";

export interface OwnerStateView {
  label: string;
  basis: "said" | "probed" | "heard" | "none";
  since: number;
  updatedAt: number;
  freshness: "active" | "waiting" | "gone";
  urgency: number;
  activity?: string;
  focus?: number;
  idleAct?: "no" | "light" | "yes";
  activities?: { activity: string; p: number }[];
}

export interface OngoingView {
  id: string;
  kind: OngoingKind;
  label: string;
  status: "active" | "waiting" | "completed" | "cancelled";
  startedAt: number;
  updatedAt: number;
  progress?: number;
  target?: string;
  urgency?: number;
  source?: string;
}

export interface TransientBehaviorEvent<TPayload = unknown> {
  id: string;
  kind: string;
  occurredAt: number;
  expiresAt: number;
  priority: number;
  payload?: TPayload;
  sourceEventId?: string;
}

export type BehaviorDecisionSource =
  | "safety"
  | "reflex"
  | "ongoing"
  | "owner_state"
  | "attention"
  | "activity"
  | "event_accent"
  | "base_affect"
  | "idle";

export type BehaviorIntentLayer =
  | "idle"
  | "base"
  | "activity"
  | "ongoing"
  | "interaction"
  | "event_accent"
  | "reflex"
  | "safety";

export interface BehaviorChannelDecision<TValue> {
  value: TValue;
  priority: number;
  source: BehaviorDecisionSource;
  reason: string[];
  expiresAt?: number;
  layer?: BehaviorIntentLayer;
  candidateId?: string;
  createdAt?: number;
}

export interface GazeIntent {
  target: AttentionTargetRef;
  intensity?: number;
}

export interface ExpressionIntent {
  emotion: string;
  intensity: number;
  composition?: ExpressionComposition;
}

export interface ExpressionLayerValue {
  emotion: string;
  intensity: number;
  source: BehaviorDecisionSource;
  reason: string[];
  expiresAt?: number;
  candidateId?: string;
  createdAt?: number;
}

export interface ExpressionComposition {
  base?: ExpressionLayerValue;
  activityModifier?: ExpressionLayerValue;
  accents: ExpressionLayerValue[];
}

export interface PostureIntent {
  stance: string;
  intensity?: number;
}

export interface GestureIntent {
  semanticAction: SemanticAction;
  intensity?: number;
}

export interface SpeechIntent {
  mode: "silent" | "listening" | "preparing" | "speaking";
  emphasis?: number;
}

export interface SpatialIntent {
  anchor: "current" | "user" | "screen" | "task" | "custom";
  targetId?: string;
  distance?: "near" | "normal" | "far";
}

export interface BehaviorIntentChannelCandidates {
  attention?: Array<BehaviorChannelDecision<AttentionState>>;
  gaze?: Array<BehaviorChannelDecision<GazeIntent>>;
  expression?: Array<BehaviorChannelDecision<ExpressionIntent>>;
  posture?: Array<BehaviorChannelDecision<PostureIntent>>;
  gesture?: Array<BehaviorChannelDecision<GestureIntent>>;
  speech?: Array<BehaviorChannelDecision<SpeechIntent>>;
  spatial?: Array<BehaviorChannelDecision<SpatialIntent>>;
}

export interface BehaviorIntentDraftLayer {
  layer: BehaviorIntentLayer;
  channels: BehaviorIntentChannelCandidates;
}

export interface BehaviorIntentDraft {
  schemaVersion: 1;
  draftId: string;
  generatedAt: number;
  stateRevision: number;
  layers: BehaviorIntentDraftLayer[];
}

export interface BehaviorIntent {
  schemaVersion: 1;
  intentId: string;
  generatedAt: number;
  stateRevision: number;
  attention?: BehaviorChannelDecision<AttentionState>;
  gaze?: BehaviorChannelDecision<GazeIntent>;
  expression?: BehaviorChannelDecision<ExpressionIntent>;
  posture?: BehaviorChannelDecision<PostureIntent>;
  gesture?: BehaviorChannelDecision<GestureIntent>;
  speech?: BehaviorChannelDecision<SpeechIntent>;
  spatial?: BehaviorChannelDecision<SpatialIntent>;
}
