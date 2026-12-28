import type { ContextMessage } from "./ContextTypes";

export type ContextRolloutMode = "active" | "shadow" | "legacy";

export function resolveContextRolloutMode(
  configuredMode: string | undefined,
  legacyDarkLaunchFlag?: string,
): ContextRolloutMode {
  const normalized = configuredMode?.trim().toLocaleLowerCase();
  if (normalized === "active" || normalized === "shadow" || normalized === "legacy") return normalized;
  if (legacyDarkLaunchFlag === "0") return "legacy";
  return "active";
}

export function selectConversationMessages(
  mode: ContextRolloutMode,
  legacyMessages: readonly ContextMessage[],
  assembledMessages: readonly ContextMessage[] | null,
): { messages: ContextMessage[]; source: "assembler" | "legacy" | "legacy_fallback" } {
  if (mode === "active" && assembledMessages) {
    return { messages: assembledMessages.map((message) => ({ ...message })), source: "assembler" };
  }
  const source = mode === "active" && !assembledMessages ? "legacy_fallback" : "legacy";
  return { messages: legacyMessages.map((message) => ({ ...message })), source };
}
