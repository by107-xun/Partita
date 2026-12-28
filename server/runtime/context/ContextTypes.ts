import type { RuntimeIdentity } from "../state/RuntimeIdentity";
import type { CharacterRuntimeState } from "../state/RuntimeState";
import type { FreshnessState } from "../../world/state/Freshness";

export type ConversationContextMode = "conversation" | "proactive";

export type ContextCandidateKind =
  | "persona_core"
  | "runtime_state"
  | "explicit_constraint"
  | "focus"
  | "environment"
  | "world_state"
  | "encounter"
  | "graph_evidence"
  | "profile_core"
  | "memory_fact"
  | "memory_preference"
  | "memory_episode"
  | "memory_rule"
  | "conversation_summary"
  | "external_search"
  | "work_result"
  | "retrieved_record"
  | "given_by_user"
  | "work_running"
  | "todo_ledger"
  | "transient"
  | "current_time"
  | "conversation_anchor";

export type ContextCandidateStatus =
  | "active"
  | "uncertain"
  | "superseded"
  | "contradicted"
  | "invalid"
  | "historical";

export type ContextTemporalScope = "timeless" | "current" | "historical";
export type ContextBlockFraming = "direct" | "last_known" | "historical";

export interface ContextCandidate {
  id: string;
  kind: ContextCandidateKind;
  text: string;
  source: string;
  relevance?: number;
  contextMatch?: number;
  confidence?: number;
  freshness?: FreshnessState;
  status?: ContextCandidateStatus;
  contexts?: string[];
  supports?: string[];
  contradicts?: string[];
  observedAt?: number;
  updatedAt?: number;
  temporalScope?: ContextTemporalScope;
  priority?: number;
  required?: boolean;
}

export interface ContextBudgetLimit {
  maxItems?: number;
  maxChars?: number;
}

export interface ContextBudget {
  maxTotalChars: number;
  maxBlocks: number;
  maxBlockChars: number;
  perKind?: Partial<Record<ContextCandidateKind, ContextBudgetLimit>>;
}

export interface ContextMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ConversationContextRequest {
  identity: RuntimeIdentity;
  userMessage: string;
  mode: ConversationContextMode;
  persona: string;
  runtimeState: CharacterRuntimeState;
  runtimeStateText?: string;
  recentConversation: ContextMessage[];
  candidates: ContextCandidate[];
  transient?: ContextCandidate[];
  budget?: ContextBudget;
}

export type ContextTraceDecision = "selected" | "rejected";

export type ContextReasonCode =
  | "selected:required"
  | "selected:explicit_constraint"
  | "selected:relevant"
  | "selected:high_priority"
  | "selected:last_known"
  | "selected:historical"
  | "selected:truncated"
  | "rejected:empty"
  | "rejected:invalid_status"
  | "rejected:superseded"
  | "rejected:contradicted"
  | "rejected:low_confidence"
  | "rejected:irrelevant"
  | "rejected:duplicate"
  | "rejected:kind_item_budget"
  | "rejected:kind_char_budget"
  | "rejected:block_budget"
  | "rejected:total_char_budget";

export interface ContextTraceEntry {
  candidateId: string;
  kind: ContextCandidateKind;
  decision: ContextTraceDecision;
  reasons: ContextReasonCode[];
  score: number;
  chars: number;
  source: string;
}

export interface ContextBlock {
  id: string;
  kind: ContextCandidateKind;
  source: string;
  text: string;
  framing: ContextBlockFraming;
  priority: number;
  score: number;
  reasonCodes: ContextReasonCode[];
}

export interface ContextBudgetUsage {
  selectedBlocks: number;
  selectedChars: number;
  maxBlocks: number;
  maxTotalChars: number;
  byKind: Partial<Record<ContextCandidateKind, { items: number; chars: number }>>;
}

export interface AssembledConversationContext {
  identity: RuntimeIdentity;
  mode: ConversationContextMode;
  blocks: ContextBlock[];
  recentConversation: ContextMessage[];
  trace: ContextTraceEntry[];
  budget: ContextBudgetUsage;
}
