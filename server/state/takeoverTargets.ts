import { WebSocket } from "ws";
import type { ConversationRuntime } from "../runtime/state/ConversationRuntime";
export interface TakeoverDispatchTarget {
  runtime: ConversationRuntime;
  socket: WebSocket;
  sessionId: string;
  modelId: string;
  timer?: ReturnType<typeof setTimeout>;
  paused?: boolean;
}
export const takeoverDispatchTargets = new Map<string, TakeoverDispatchTarget>();
