export const ACTION_EXECUTION_EVENT_TYPES = Object.freeze({
  started: "avatar.action.started",
  completed: "avatar.action.completed",
  interrupted: "avatar.action.interrupted",
  failed: "avatar.action.failed",
} as const);

export type ActionExecutionEventType = typeof ACTION_EXECUTION_EVENT_TYPES[keyof typeof ACTION_EXECUTION_EVENT_TYPES];
export type ActionExecutionTerminalEventType =
  | typeof ACTION_EXECUTION_EVENT_TYPES.completed
  | typeof ACTION_EXECUTION_EVENT_TYPES.interrupted
  | typeof ACTION_EXECUTION_EVENT_TYPES.failed;

export interface ActionExecutionEventPayload {
  actionId: string;
  executionId: string;
  actionToken: string;
  modelId: string;
  sessionId: string;
  requestedResource: string;
  resolvedResource?: string;
  reason: string;
}

export function isActionExecutionEventType(value: string): value is ActionExecutionEventType {
  return Object.values(ACTION_EXECUTION_EVENT_TYPES).includes(value as ActionExecutionEventType);
}

export function isActionExecutionTerminalEventType(value: string): value is ActionExecutionTerminalEventType {
  return value === ACTION_EXECUTION_EVENT_TYPES.completed
    || value === ACTION_EXECUTION_EVENT_TYPES.interrupted
    || value === ACTION_EXECUTION_EVENT_TYPES.failed;
}
