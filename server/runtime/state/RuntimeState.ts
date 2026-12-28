import type {
  ActivityState,
  AttentionState,
  BehaviorIntent,
  OngoingView,
  OwnerStateView,
  TransientBehaviorEvent,
} from "../../../shared/behavior/BehaviorTypes";
import { createIdleActivity } from "./ActivityState";
import { createIdleAttention } from "./AttentionState";
import type { RuntimeIdentity } from "./RuntimeIdentity";
import type { RuntimeEventSource } from "../events/RuntimeEvent";

export interface RuntimeAffectState {
  mood: number;
  energy: number;
}

export interface RuntimeRelationshipView {
  familiarity: number;
  affinity: number;
  trust: number;
}

export interface RuntimeStateTransitionTrace {
  eventId: string;
  eventType: string;
  source: RuntimeEventSource;
  capturedAt: number;
  receivedAt: number;
}

export interface CharacterRuntimeState {
  revision: number;
  updatedAt: number;
  identity: RuntimeIdentity;
  affect: RuntimeAffectState;
  relationship: RuntimeRelationshipView;
  activity: ActivityState;
  attention: AttentionState;
  ongoing?: OngoingView;
  ownerState?: OwnerStateView;
  transientEvents: TransientBehaviorEvent[];
  currentBehaviorIntent?: BehaviorIntent;
  lastTransition?: RuntimeStateTransitionTrace;
}

export function createInitialRuntimeState(
  identity: RuntimeIdentity,
  now: number,
): CharacterRuntimeState {
  return {
    revision: 0,
    updatedAt: now,
    identity,
    affect: { mood: 0.1, energy: 0.6 },
    relationship: { familiarity: 0, affinity: 0, trust: 0 },
    activity: createIdleActivity(now),
    attention: createIdleAttention(now),
    transientEvents: [],
  };
}
