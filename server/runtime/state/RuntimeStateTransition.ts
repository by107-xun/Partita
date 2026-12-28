import {
  createRuntimeStateEvent,
  type RuntimeStateEventPayloadMap,
  type RuntimeStateEventType,
} from "../events/RuntimeStateEvent";
import type { RuntimeEventSource } from "../events/RuntimeEvent";
import type { ConversationRuntime } from "./ConversationRuntime";
import { reduceRuntimeState, type RuntimeStateReduction } from "./RuntimeStateReducer";

export interface ApplyRuntimeStateEventOptions {
  source: RuntimeEventSource;
  capturedAt: number;
  receivedAt?: number;
  id?: string;
}

export function applyRuntimeStateEvent<TType extends RuntimeStateEventType>(
  runtime: ConversationRuntime,
  type: TType,
  payload: RuntimeStateEventPayloadMap[TType],
  options: ApplyRuntimeStateEventOptions,
): RuntimeStateReduction {
  const event = createRuntimeStateEvent(type, payload, options);
  const reduction = reduceRuntimeState(runtime.state, event);
  runtime.state = reduction.state;
  return reduction;
}
