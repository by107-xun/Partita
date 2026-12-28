import type { OngoingView } from "../../../shared/behavior/BehaviorTypes";
import { normalizeRuntimeEvent } from "./EventNormalizer";
import type {
  RuntimeEvent,
  RuntimeEventSource,
} from "./RuntimeEvent";

export const RUNTIME_STATE_EVENT_TYPES = Object.freeze({
  conversationRequestStarted: "conversation.request.started",
  conversationRequestFinished: "conversation.request.finished",
  conversationInterrupted: "conversation.interrupted",
  userSpeechStarted: "user.speech.started",
  userSpeechEnded: "user.speech.ended",
  speechRecognitionFailed: "speech.recognition.failed",
  audioPlaybackChanged: "audio.playback.changed",
  workActivitySynchronized: "work.activity.synchronized",
  ongoingSynchronized: "runtime.ongoing.synchronized",
} as const);

export interface ConversationRequestStartedPayload {
  proactive: boolean;
  userId: string;
}

export interface RuntimePresencePayload {
  userId: string;
  audioPlaying: boolean;
  talking: boolean;
  listening: boolean;
  replying: boolean;
}

export interface UserDirectedPayload {
  userId: string;
}

export interface SpeechRecognitionFailedPayload {
  reason: "unavailable" | "too_short" | "not_recognized";
}

export interface OngoingSynchronizedPayload {
  ongoing: OngoingView | null;
}

export interface WorkActivitySynchronizedPayload {
  task: {
    id: string;
    label: string;
  } | null;
}

export interface RuntimeStateEventPayloadMap {
  [RUNTIME_STATE_EVENT_TYPES.conversationRequestStarted]: ConversationRequestStartedPayload;
  [RUNTIME_STATE_EVENT_TYPES.conversationRequestFinished]: RuntimePresencePayload;
  [RUNTIME_STATE_EVENT_TYPES.conversationInterrupted]: UserDirectedPayload;
  [RUNTIME_STATE_EVENT_TYPES.userSpeechStarted]: UserDirectedPayload;
  [RUNTIME_STATE_EVENT_TYPES.userSpeechEnded]: Record<string, never>;
  [RUNTIME_STATE_EVENT_TYPES.speechRecognitionFailed]: SpeechRecognitionFailedPayload;
  [RUNTIME_STATE_EVENT_TYPES.audioPlaybackChanged]: RuntimePresencePayload;
  [RUNTIME_STATE_EVENT_TYPES.workActivitySynchronized]: WorkActivitySynchronizedPayload;
  [RUNTIME_STATE_EVENT_TYPES.ongoingSynchronized]: OngoingSynchronizedPayload;
}

export type RuntimeStateEventType = keyof RuntimeStateEventPayloadMap;

export type RuntimeStateEvent<TType extends RuntimeStateEventType = RuntimeStateEventType> = {
  [K in TType]: RuntimeEvent<RuntimeStateEventPayloadMap[K]> & { type: K };
}[TType];

export interface CreateRuntimeStateEventOptions {
  id?: string;
  source?: RuntimeEventSource;
  capturedAt: number;
  receivedAt?: number;
  sequence?: number;
  confidence?: number;
}

export function createRuntimeStateEvent<TType extends RuntimeStateEventType>(
  type: TType,
  payload: RuntimeStateEventPayloadMap[TType],
  options: CreateRuntimeStateEventOptions,
): RuntimeStateEvent<TType> {
  const receivedAt = options.receivedAt ?? options.capturedAt;
  const normalized = normalizeRuntimeEvent({
    ...(options.id ? { id: options.id } : {}),
    type,
    source: options.source ?? { kind: "system" },
    capturedAt: options.capturedAt,
    ...(options.sequence === undefined ? {} : { sequence: options.sequence }),
    ...(options.confidence === undefined ? {} : { confidence: options.confidence }),
    payload,
  }, { receivedAt });
  return normalized.event as RuntimeStateEvent<TType>;
}
