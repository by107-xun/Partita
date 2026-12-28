import type {
  ContextBlockFraming,
  ContextBudget,
  ContextCandidate,
  ContextCandidateKind,
  ContextReasonCode,
} from "./ContextTypes";

export const DEFAULT_CONTEXT_BUDGET: Readonly<ContextBudget> = Object.freeze({
  maxTotalChars: 18_000,
  maxBlocks: 36,
  maxBlockChars: 3_500,
  perKind: Object.freeze({
    persona_core: { maxItems: 1, maxChars: 9_000 },
    memory_fact: { maxItems: 5, maxChars: 2_400 },
    memory_preference: { maxItems: 3, maxChars: 1_200 },
    memory_episode: { maxItems: 3, maxChars: 3_000 },
    memory_rule: { maxItems: 3, maxChars: 2_400 },
    environment: { maxItems: 2, maxChars: 1_200 },
    world_state: { maxItems: 9, maxChars: 3_600 },
    retrieved_record: { maxItems: 3, maxChars: 6_400 },
    graph_evidence: { maxItems: 4, maxChars: 2_400 },
    profile_core: { maxItems: 8, maxChars: 3_000 },
  }),
});

const ORDER: Record<ContextCandidateKind, number> = {
  persona_core: 0,
  runtime_state: 10,
  explicit_constraint: 20,
  focus: 30,
  work_running: 33,
  todo_ledger: 34,
  given_by_user: 35,
  work_result: 40,
  retrieved_record: 42,
  external_search: 45,
  transient: 50,
  environment: 60,
  world_state: 62,
  encounter: 64,
  graph_evidence: 66,
  profile_core: 68,
  memory_rule: 70,
  memory_fact: 72,
  memory_preference: 74,
  memory_episode: 76,
  conversation_summary: 80,
  current_time: 90,
  conversation_anchor: 100,
};

const NEEDS_RELEVANCE = new Set<ContextCandidateKind>([
  "environment",
  "world_state",
  "encounter",
  "graph_evidence",
  "memory_fact",
  "memory_preference",
  "memory_episode",
  "memory_rule",
]);

const REJECTED_STATUSES = new Map<ContextCandidate["status"], ContextReasonCode>([
  ["superseded", "rejected:superseded"],
  ["contradicted", "rejected:contradicted"],
  ["invalid", "rejected:invalid_status"],
] as const);

function clamp01(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

function normalizedText(value: string): string {
  return value.toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

function terms(value: string): Set<string> {
  const normalized = normalizedText(value);
  const result = new Set<string>();
  for (const word of value.toLocaleLowerCase().match(/[a-z0-9_]{2,}/g) ?? []) result.add(word);
  for (let index = 0; index < normalized.length - 1; index++) {
    result.add(normalized.slice(index, index + 2));
  }
  if (normalized.length === 1) result.add(normalized);
  return result;
}

const GENERIC_PROFILE_TERMS = new Set([
  "用户", "主人", "喜欢", "不喜", "经常", "常常", "比较", "有点", "一个", "自己",
]);

export function contextTextSimilarity(a: string, b: string): number {
  const left = terms(a);
  const right = terms(b);
  for (const generic of GENERIC_PROFILE_TERMS) {
    left.delete(generic);
    right.delete(generic);
  }
  if (left.size === 0 || right.size === 0) return 0;
  let overlap = 0;
  for (const term of left) if (right.has(term)) overlap++;
  return overlap / Math.min(left.size, right.size);
}

export function keywordRelevance(query: string, candidateText: string): number {
  const queryTerms = terms(query);
  if (queryTerms.size === 0) return 0;
  const candidateTerms = terms(candidateText);
  let hits = 0;
  for (const term of queryTerms) if (candidateTerms.has(term)) hits++;
  return hits / queryTerms.size;
}

export interface ContextPolicyEvaluation {
  accepted: boolean;
  score: number;
  framing: ContextBlockFraming;
  reasons: ContextReasonCode[];
}

export function evaluateContextCandidate(
  candidate: ContextCandidate,
  userMessage: string,
): ContextPolicyEvaluation {
  const text = candidate.text.trim();
  if (!text) return { accepted: false, score: 0, framing: "direct", reasons: ["rejected:empty"] };

  const rejectedStatus = REJECTED_STATUSES.get(candidate.status);
  if (rejectedStatus) {
    return { accepted: false, score: 0, framing: "direct", reasons: [rejectedStatus] };
  }

  const required = candidate.required
    || candidate.kind === "persona_core"
    || candidate.kind === "explicit_constraint"
    || candidate.kind === "current_time"
    || candidate.kind === "conversation_anchor";
  const confidence = clamp01(candidate.confidence, 0.5);
  if (!required && confidence < 0.25) {
    return { accepted: false, score: 0, framing: "direct", reasons: ["rejected:low_confidence"] };
  }

  const keywordScore = keywordRelevance(userMessage, text);
  const relevance = clamp01(candidate.relevance, keywordScore);
  const contextMatch = clamp01(candidate.contextMatch, 0);
  const priority = Number.isFinite(candidate.priority) ? candidate.priority as number : 50;
  const freshnessAdjustment = candidate.freshness === "fresh" ? 5
    : candidate.freshness === "stale" ? -5
      : candidate.freshness === "expired" ? -15
        : candidate.freshness === "historical" ? -20
          : 0;
  const score = priority + relevance * 30 + contextMatch * 20 + confidence * 10 + freshnessAdjustment;

  if (!required && NEEDS_RELEVANCE.has(candidate.kind) && relevance < 0.12 && contextMatch < 0.35) {
    return { accepted: false, score, framing: "direct", reasons: ["rejected:irrelevant"] };
  }

  let framing: ContextBlockFraming = "direct";
  const reasons: ContextReasonCode[] = [];
  if (candidate.status === "historical" || candidate.temporalScope === "historical") {
    framing = "historical";
    reasons.push("selected:historical");
  } else if (candidate.temporalScope === "current"
    && candidate.freshness !== undefined
    && candidate.freshness !== "fresh") {
    framing = "last_known";
    reasons.push("selected:last_known");
  }

  if (candidate.kind === "explicit_constraint") reasons.push("selected:explicit_constraint");
  else if (required) reasons.push("selected:required");
  else if (relevance >= 0.12 || contextMatch >= 0.35) reasons.push("selected:relevant");
  else reasons.push("selected:high_priority");
  return { accepted: true, score, framing, reasons };
}

export function contextKindOrder(kind: ContextCandidateKind): number {
  return ORDER[kind];
}
