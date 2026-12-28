import { loadConvo, personaConversationKey } from "../memory";
import { activePersonaId } from "../persona";
import { createInitialRuntimeState } from "../runtime/state/RuntimeState";
import type { IdentBox } from "./boxes";

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
export const RESTORE_WINDOW_MS = 6 * 3600000;

export function makeConvoInit(ctx: { ident: IdentBox; buildSystemPrompt: (name: string) => string }) {
  const { ident, buildSystemPrompt } = ctx;

  function initializeConversationRuntime(identity: typeof ident.runtimeIdentity) {
    const history: ChatMessage[] = [{ role: "system", content: buildSystemPrompt("Partita") }];
    let memSummary = "";
    let lastActivityAt = Date.now();
    const convoKey = personaConversationKey(identity.conversationId, activePersonaId());
    try {
      const saved = loadConvo(convoKey);
      if (saved && saved.ageMs < RESTORE_WINDOW_MS && (saved.turns.length || saved.summary)) {
        for (const turn of saved.turns) history.push({ role: turn.role, content: turn.content });
        memSummary = saved.summary;
        lastActivityAt -= saved.ageMs;
        console.log(`[对话持久化] 续上「${convoKey}」：${saved.turns.length} 句原话 + 摘要 ${memSummary.length} 字（距今 ${Math.round(saved.ageMs / 60000)} 分钟）`);
      } else if (saved) {
        console.log(`[对话持久化] 「${convoKey}」上次对话距今 ${Math.round(saved.ageMs / 3600000)} 小时（>${RESTORE_WINDOW_MS / 3600000}h），开新一段`);
      }
    } catch (e: any) { console.warn("[对话持久化] 读回失败（忽略，照常开新）：", e?.message ?? e); }
    return {
      history,
      memSummary,
      lastActivityAt,
      state: createInitialRuntimeState(identity, Date.now()),
    };
  }

  return { initializeConversationRuntime };
}
