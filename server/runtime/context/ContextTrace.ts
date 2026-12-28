import type {
  AssembledConversationContext,
  ContextMessage,
  ContextReasonCode,
} from "./ContextTypes";

export interface ContextShapeSummary {
  messages: number;
  systemMessages: number;
  conversationMessages: number;
  chars: number;
}

export interface ContextDarkLaunchSummary {
  legacy: ContextShapeSummary;
  assembled: ContextShapeSummary;
  selectedIds: string[];
  selectedDecisions: string[];
  rejectedByReason: Partial<Record<ContextReasonCode, number>>;
  selectedChars: number;
  maxChars: number;
}

function summarizeMessages(messages: readonly ContextMessage[]): ContextShapeSummary {
  const systemMessages = messages.filter((message) => message.role === "system").length;
  return {
    messages: messages.length,
    systemMessages,
    conversationMessages: messages.length - systemMessages,
    chars: messages.reduce((sum, message) => sum + message.content.length, 0),
  };
}

export function summarizeContextDarkLaunch(
  context: AssembledConversationContext,
  legacyMessages: readonly ContextMessage[],
  assembledMessages: readonly ContextMessage[],
): ContextDarkLaunchSummary {
  const rejectedByReason: ContextDarkLaunchSummary["rejectedByReason"] = {};
  for (const entry of context.trace) {
    if (entry.decision !== "rejected") continue;
    for (const reason of entry.reasons) rejectedByReason[reason] = (rejectedByReason[reason] ?? 0) + 1;
  }
  return {
    legacy: summarizeMessages(legacyMessages),
    assembled: summarizeMessages(assembledMessages),
    selectedIds: context.trace
      .filter((entry) => entry.decision === "selected")
      .map((entry) => entry.candidateId),
    selectedDecisions: context.trace
      .filter((entry) => entry.decision === "selected")
      .map((entry) => `${entry.candidateId}@${entry.score}[${entry.reasons.join("+")}]`),
    rejectedByReason,
    selectedChars: context.budget.selectedChars,
    maxChars: context.budget.maxTotalChars,
  };
}

export function logContextDarkLaunch(
  context: AssembledConversationContext,
  legacyMessages: readonly ContextMessage[],
  assembledMessages: readonly ContextMessage[],
  logger: (line: string) => void = console.log,
): ContextDarkLaunchSummary {
  const summary = summarizeContextDarkLaunch(context, legacyMessages, assembledMessages);
  const rejected = Object.entries(summary.rejectedByReason)
    .map(([reason, count]) => `${reason}=${count}`)
    .join(",") || "none";
  logger(
    `[上下文·暗运行] legacy=${summary.legacy.systemMessages}块/${summary.legacy.chars}字 `
    + `new=${summary.assembled.systemMessages}块/${summary.assembled.chars}字 `
    + `budget=${summary.selectedChars}/${summary.maxChars} `
    + `selected=${summary.selectedDecisions.join(",") || "none"} rejected=${rejected}`,
  );
  return summary;
}
