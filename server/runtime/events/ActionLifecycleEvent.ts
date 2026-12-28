import {
  isActionExecutionEventType,
  type ActionExecutionEventPayload,
  type ActionExecutionEventType,
} from "../../../shared/behavior/ActionLifecycle";
import { normalizeRuntimeEvent } from "./EventNormalizer";
import type { RuntimeEvent, RuntimeEventInput, RuntimeEventSource } from "./RuntimeEvent";

export type ActionLifecycleRuntimeEvent = RuntimeEvent<ActionExecutionEventPayload> & {
  type: ActionExecutionEventType;
};

export interface CreateActionLifecycleEventOptions {
  id?: string;
  source?: RuntimeEventSource;
  capturedAt: number;
  receivedAt?: number;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${field} must be a non-empty string`);
  return value.trim();
}

export function createActionLifecycleEvent(
  type: ActionExecutionEventType,
  payload: ActionExecutionEventPayload,
  options: CreateActionLifecycleEventOptions,
): ActionLifecycleRuntimeEvent {
  if (!isActionExecutionEventType(type)) throw new TypeError("unsupported action lifecycle event type");
  const normalizedPayload: ActionExecutionEventPayload = {
    actionId: requiredString(payload.actionId, "actionId"),
    executionId: requiredString(payload.executionId, "executionId"),
    actionToken: requiredString(payload.actionToken, "actionToken"),
    modelId: requiredString(payload.modelId, "modelId"),
    sessionId: requiredString(payload.sessionId, "sessionId"),
    requestedResource: requiredString(payload.requestedResource, "requestedResource"),
    ...(payload.resolvedResource?.trim() ? { resolvedResource: payload.resolvedResource.trim() } : {}),
    reason: requiredString(payload.reason, "reason"),
  };
  return normalizeRuntimeEvent({
    ...(options.id ? { id: options.id } : {}),
    type,
    source: options.source ?? { kind: "avatar" },
    capturedAt: options.capturedAt,
    payload: normalizedPayload,
  }, { receivedAt: options.receivedAt ?? options.capturedAt }).event as ActionLifecycleRuntimeEvent;
}

export function normalizeActionLifecycleEvent(
  input: RuntimeEventInput<ActionExecutionEventPayload>,
  receivedAt = Date.now(),
): ActionLifecycleRuntimeEvent {
  if (typeof input.type !== "string" || !isActionExecutionEventType(input.type.trim())) {
    throw new TypeError("unsupported action lifecycle event type");
  }
  return createActionLifecycleEvent(input.type.trim() as ActionExecutionEventType, input.payload as ActionExecutionEventPayload, {
    ...(typeof input.id === "string" && input.id.trim() ? { id: input.id.trim() } : {}),
    source: input.source?.kind ? input.source as RuntimeEventSource : { kind: "avatar" },
    capturedAt: typeof input.capturedAt === "number" ? input.capturedAt : receivedAt,
    receivedAt,
  });
}
