import type { WorkSkill } from "../../shared/protocol";
import type { InstallPlan } from "../handInstall";
import type { ClaudeTool } from "../handPermit";
import type { McpCandidate } from "../mcp/McpDiscovery";
import type { McpCapability } from "../mcp/McpRegistry";

export type Pending =
  | { kind: "skill"; skill: WorkSkill; input: string; at: number }
  | { kind: "agentHub"; task: string; at: number }
  | { kind: "mcpCall"; cap: McpCapability; args: Record<string, unknown>; task: string; at: number;
       offered?: boolean }
  | { kind: "mcpInstall"; candidate: McpCandidate; want: string; at: number }
  | { kind: "handInstall"; plan: InstallPlan; want: string; at: number }
  | { kind: "toolPermit"; skillId: string; input: string; tools: ClaudeTool[]; at: number }
  | { kind: "dshPermit"; askId: string; what: string; at: number; jobId: number; cwd: string }
  | { kind: "meetingOffer"; offerId: number; count: number; at: number;  source?: string;
      more?: number[] }
  | { kind: "workOffer"; ask: string; task: string; goalId: string; at: number;  doneChecked?: boolean;  confirmReason?: string;  byConsole?: boolean;  guide?: string }
  | { kind: "whereAsk"; want: string; said: string; at: number }
  | { kind: "todoDone"; todoId: number; what: string; why: string; at: number;
      cause?: "sent" | "received" }
  | { kind: "cameraLook"; target: "pc" | "phone"; goal: string; prompt: string; at: number };
