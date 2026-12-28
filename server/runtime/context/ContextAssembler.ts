import {
  DEFAULT_CONTEXT_BUDGET,
  contextTextSimilarity,
  contextKindOrder,
  evaluateContextCandidate,
} from "./ContextPolicy";
import type {
  AssembledConversationContext,
  ContextBlock,
  ContextBudget,
  ContextBudgetUsage,
  ContextCandidate,
  ContextCandidateKind,
  ContextReasonCode,
  ContextTraceEntry,
  ConversationContextRequest,
} from "./ContextTypes";

function normalizeBudget(input?: ContextBudget): ContextBudget {
  const budget = input ?? DEFAULT_CONTEXT_BUDGET;
  for (const [name, value] of [
    ["maxTotalChars", budget.maxTotalChars],
    ["maxBlocks", budget.maxBlocks],
    ["maxBlockChars", budget.maxBlockChars],
  ] as const) {
    if (!Number.isFinite(value) || value < 1) throw new RangeError(`${name} must be positive`);
  }
  return budget;
}

function mandatoryCandidates(request: ConversationContextRequest): ContextCandidate[] {
  const state = request.runtimeState;
  const runtimeStateText = request.runtimeStateText?.trim() || [
    "【当前运行状态，仅用于调整回应方式，不要向用户报告内部数值】",
    `情绪 ${state.affect.mood.toFixed(2)}，精力 ${state.affect.energy.toFixed(2)}`,
    `活动 ${state.activity.mode}，注意目标 ${state.attention.target.kind}`,
    `熟悉度 ${state.relationship.familiarity.toFixed(2)}`,
  ].join("；");
  return [
    {
      id: "persona:core",
      kind: "persona_core",
      text: request.persona,
      source: "persona",
      confidence: 1,
      priority: 100,
      required: true,
      temporalScope: "timeless",
    },
    {
      id: "runtime:state",
      kind: "runtime_state",
      text: runtimeStateText,
      source: "runtime_state",
      confidence: 1,
      priority: 95,
      required: true,
      temporalScope: "current",
      freshness: "fresh",
      updatedAt: state.updatedAt,
    },
  ];
}

function traceEntry(
  candidate: ContextCandidate,
  decision: "selected" | "rejected",
  reasons: ContextReasonCode[],
  score: number,
  chars: number,
): ContextTraceEntry {
  return {
    candidateId: candidate.id,
    kind: candidate.kind,
    decision,
    reasons,
    score: Math.round(score * 100) / 100,
    chars,
    source: candidate.source,
  };
}

export function assembleConversationContext(
  request: ConversationContextRequest,
): AssembledConversationContext {
  const budget = normalizeBudget(request.budget);
  const candidates = [...mandatoryCandidates(request), ...request.candidates, ...(request.transient ?? [])];
  const evaluated = candidates.map((candidate, inputOrder) => ({
    candidate,
    inputOrder,
    evaluation: evaluateContextCandidate(candidate, request.userMessage),
  }));
  const isRequired = (candidate: ContextCandidate) => candidate.required
    || candidate.kind === "persona_core"
    || candidate.kind === "runtime_state"
    || candidate.kind === "explicit_constraint"
    || candidate.kind === "current_time"
    || candidate.kind === "conversation_anchor";
  evaluated.sort((a, b) =>
    Number(isRequired(b.candidate)) - Number(isRequired(a.candidate))
    || contextKindOrder(a.candidate.kind) - contextKindOrder(b.candidate.kind)
    || b.evaluation.score - a.evaluation.score
    || b.candidate.text.length - a.candidate.text.length
    || (b.candidate.updatedAt ?? 0) - (a.candidate.updatedAt ?? 0)
    || a.inputOrder - b.inputOrder
    || a.candidate.id.localeCompare(b.candidate.id));

  const blocks: ContextBlock[] = [];
  const trace: ContextTraceEntry[] = [];
  const byKind: ContextBudgetUsage["byKind"] = {};
  let selectedChars = 0;

  for (const item of evaluated) {
    const { candidate, evaluation } = item;
    if (!evaluation.accepted) {
      trace.push(traceEntry(candidate, "rejected", evaluation.reasons, evaluation.score, candidate.text.length));
      continue;
    }

    const duplicate = blocks.some((block) =>
      block.kind === candidate.kind
      && block.source === candidate.source
      && contextTextSimilarity(block.text, candidate.text) >= 0.72);
    if (duplicate) {
      trace.push(traceEntry(candidate, "rejected", ["rejected:duplicate"], evaluation.score, candidate.text.length));
      continue;
    }

    const kindUsage = byKind[candidate.kind] ?? { items: 0, chars: 0 };
    const kindLimit = budget.perKind?.[candidate.kind];
    if (kindLimit?.maxItems !== undefined && kindUsage.items >= kindLimit.maxItems) {
      trace.push(traceEntry(candidate, "rejected", ["rejected:kind_item_budget"], evaluation.score, candidate.text.length));
      continue;
    }
    if (blocks.length >= budget.maxBlocks) {
      trace.push(traceEntry(candidate, "rejected", ["rejected:block_budget"], evaluation.score, candidate.text.length));
      continue;
    }

    const kindRemaining = kindLimit?.maxChars === undefined
      ? Number.POSITIVE_INFINITY
      : kindLimit.maxChars - kindUsage.chars;
    if (kindRemaining <= 0) {
      trace.push(traceEntry(candidate, "rejected", ["rejected:kind_char_budget"], evaluation.score, candidate.text.length));
      continue;
    }
    const totalRemaining = budget.maxTotalChars - selectedChars;
    if (totalRemaining <= 0) {
      trace.push(traceEntry(candidate, "rejected", ["rejected:total_char_budget"], evaluation.score, candidate.text.length));
      continue;
    }

    const blockCap = kindLimit?.maxChars !== undefined
      ? Math.max(budget.maxBlockChars, kindLimit.maxChars)
      : budget.maxBlockChars;
    const allowedChars = Math.floor(Math.min(blockCap, kindRemaining, totalRemaining));
    if (allowedChars < 1) {
      trace.push(traceEntry(candidate, "rejected", ["rejected:total_char_budget"], evaluation.score, candidate.text.length));
      continue;
    }
    const normalizedText = candidate.text.trim();
    const truncated = normalizedText.length > allowedChars;
    const text = truncated ? normalizedText.slice(0, allowedChars) : normalizedText;
    const reasons = [...evaluation.reasons, ...(truncated ? ["selected:truncated" as const] : [])];
    blocks.push({
      id: candidate.id,
      kind: candidate.kind,
      source: candidate.source,
      text,
      framing: evaluation.framing,
      priority: candidate.priority ?? 50,
      score: evaluation.score,
      reasonCodes: reasons,
    });
    kindUsage.items++;
    kindUsage.chars += text.length;
    byKind[candidate.kind] = kindUsage;
    selectedChars += text.length;
    trace.push(traceEntry(candidate, "selected", reasons, evaluation.score, text.length));
  }

  blocks.sort((a, b) =>
    contextKindOrder(a.kind) - contextKindOrder(b.kind)
    || b.score - a.score
    || a.id.localeCompare(b.id));

  return {
    identity: request.identity,
    mode: request.mode,
    blocks,
    recentConversation: request.recentConversation.map((message) => ({ ...message })),
    trace,
    budget: {
      selectedBlocks: blocks.length,
      selectedChars,
      maxBlocks: budget.maxBlocks,
      maxTotalChars: budget.maxTotalChars,
      byKind,
    },
  };
}
