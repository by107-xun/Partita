import type { WebSocket } from "ws";
import { editDistance } from "../heardText";
import { CHAT_MODEL, dchat } from "../llm";
import { listFacts, removeFact } from "../memory";
import type { ConversationRuntime } from "../runtime/state/ConversationRuntime";
import { broadcastMemory, send } from "../ws/hub";
import type { ChatBox, ThreadBox } from "./boxes";
import type { makeSpeak } from "./speak";

export const KEEP_RECENT = 12;
export const COMPACT_AT = 20;
export const REPEAT_WINDOW_MS = 10 * 60000;
export function normForRepeat(s: string): string { return (s || "").toLowerCase().replace(/[\s，。、！？!?~～.…,]/g, "").trim(); }
export function similarSaid(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const short = a.length <= b.length ? a : b, long = a.length <= b.length ? b : a;
  if (short.length >= 2 && long.includes(short)) return true;
  const maxL = Math.max(a.length, b.length);
  return maxL >= 3 && 1 - editDistance(a, b) / maxL >= 0.8;
}

export function makeUpkeep(ctx: { socket: WebSocket; chat: ChatBox; thread: ThreadBox; persistConvo: ReturnType<typeof makeSpeak>["persistConvo"] }) {
  const { socket, chat, thread, persistConvo } = ctx;

  function summaryMentions(content: string): boolean {
    const c = (content || "").replace(/[\s，。、！？!?~～.,]/g, "");
    if (!thread.conversationRuntime.memSummary || c.length < 2) return false;
    const win = Math.min(3, c.length);
    for (let i = 0; i + win <= c.length; i++) if (thread.conversationRuntime.memSummary.includes(c.slice(i, i + win))) return true;
    return false;
  }
  function scrubSummaryOnDelete(content: string, tag: string): void {
    if (summaryMentions(content)) {
      thread.conversationRuntime.memSummary = ""; persistConvo();
      console.log(`[记忆] 删除「${(content || "").slice(0, 16)}」波及滚动摘要→已清空摘要(将随后续对话重建)，${tag}`);
    }
  }

  async function compactHistory(runtime: ConversationRuntime = thread.conversationRuntime) {
    if (runtime.compactionState === "running") return;
    const body = runtime.history.slice(1);
    if (body.length < COMPACT_AT) return;
    const old = body.slice(0, body.length - KEEP_RECENT);
    if (old.length < 4) return;
    const text = old.map((m) =>
      `${m.role === "user" ? "用户" : m.role === "assistant" ? "你" : "系统"}：${m.content}`
    ).join("\n");
    runtime.compactionState = "running";
    try {
      const resp = await dchat({
        model: CHAT_MODEL,
        messages: [
          { role: "system", content: "把下面的对话压成一段简短摘要（第三人称、几句话）。保留：关键事实、约定、正在做的事、用户偏好；去掉：寒暄和废话。若给了旧摘要，把它一并融合进来，别丢旧信息。只输出摘要本身，不要任何解释。" },
          { role: "user", content: (runtime.memSummary ? `旧摘要：${runtime.memSummary}\n\n新增对话：\n` : "对话：\n") + text },
        ],
      });
      const s = resp.choices[0]?.message?.content?.trim();
      if (s) {
        runtime.memSummary = s;
        runtime.history.splice(1, old.length);
        console.log(`[记忆] 压缩 ${old.length} 条旧对话 → 摘要 ${runtime.memSummary.length} 字；当前对话剩 ${runtime.history.length - 1} 条`);
      }
    } catch (e: any) {
      console.error("[记忆] 压缩失败（忽略，不影响聊天）：", e?.message ?? e);
    } finally {
      runtime.compactionState = "idle";
    }
  }

  async function forgetMemory(userText: string): Promise<boolean> {
    const facts = listFacts();
    if (facts.length === 0) return false;
    const toDelete = new Set<number>();
    if (chat.lastAddedFactId && facts.some((f) => f.id === chat.lastAddedFactId) &&
        /别记了|别记这|不要记这|不用记这|忘[掉了]?这|删[掉了]?这|忘[掉了]?刚|删[掉了]?刚|撤销|刚才那[个条]|刚记的/.test(userText)) {
      toDelete.add(chat.lastAddedFactId);
    }
    try {
      const listStr = facts.map((f) => `#${f.id}｜${f.category}｜${f.content}${f.id === chat.lastAddedFactId ? "  ←(刚刚记的)" : ""}`).join("\n");
      const r = await dchat({
        model: CHAT_MODEL, temperature: 0, max_tokens: 30,
        messages: [
          { role: "system", content: `已经记住的关于用户的事，每条 #后面的数字是编号(id)：
${listStr}

判断用户这句话是不是想让你【忘掉/别记/删掉】上面某条，返回要删的【编号id】数组（原样照抄#后的数字，不是第几个）：
- "忘掉我喜欢吃辣""删掉学校" → 按内容匹配那条。
- "别记这个/这条/刚才那个/刚记的/别记了/撤销" → 指标着"(刚刚记的)"的那条。
- 不是删记忆（正常聊天，或"我忘了带钥匙""我忘了说…"这类）→ 返回 []。
只输出 JSON 数字数组，别的都不要。` },
          { role: "user", content: userText },
        ],
      });
      let raw = (r.choices[0]?.message?.content ?? "").trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
      const ids = JSON.parse(raw);
      if (Array.isArray(ids)) for (const id of ids) if (facts.some((f) => f.id === Number(id))) toDelete.add(Number(id));
    } catch {  }

    if (toDelete.size === 0) { console.log("[记忆] 没匹配到要删的记忆：", userText); return false; }
    for (const id of toDelete) {
      const f = facts.find((x) => x.id === id);
      if (!f) continue;
      removeFact(id);
      if (id === chat.lastAddedFactId) chat.lastAddedFactId = 0;
      console.log("[记忆] -画像", id, f.content);
      send(socket, { type: "system", payload: { text: `🗑 忘掉了：${f.content}` } });
    }
    broadcastMemory();
    return true;
  }
  function repeatTimes(userText: string): number {
    const norm = normForRepeat(userText);
    if (!norm) return 1;
    const now = Date.now();
    while (chat.recentUserSaid.length && now - chat.recentUserSaid[0].ts > REPEAT_WINDOW_MS) chat.recentUserSaid.shift();
    let n = 1;
    for (const e of chat.recentUserSaid) if (similarSaid(norm, e.norm)) n++;
    chat.recentUserSaid.push({ norm, ts: now });
    if (chat.recentUserSaid.length > 12) chat.recentUserSaid.shift();
    return n;
  }

  return { summaryMentions, scrubSummaryOnDelete, compactHistory, repeatTimes, forgetMemory };
}
