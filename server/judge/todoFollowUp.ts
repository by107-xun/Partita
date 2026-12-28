import type { JudgeChat } from "./JudgeChat";
import { cleanWhat, dueFromQuote, WHAT_MIN_OVERLAP, whatOverlap } from "./todoJudge";

export interface RecentTodo { id: number; what: string; at: number; turns: number }
export const FOLLOW_MS = 5 * 60_000;
export const FOLLOW_TURNS = 3;

export function stillFollowing(r: RecentTodo | null, now: number): r is RecentTodo {
  return !!r && now - r.at <= FOLLOW_MS && r.turns < FOLLOW_TURNS;
}

export const FOLLOW_SYS = `主人刚记下一件待办，紧接着又说了一句。判断这句是在补充这件事（补充时间、地点、具体是什么、交给谁），还是在澄清这不是他的待办/只是吐槽/要求撤回不记。只输出一行 JSON。

是补充：{"add":true,"what":"把补充算进去之后，这件事的完整说法"}
澄清不是他的事 / 纯吐槽 / 要求别记或撤回：{"cancel":true}
既不是补充也不是撤回：{"add":false}

例：记下「周一要寄个东西」，他说「是寄给房东的合同」→ {"add":true,"what":"周一把合同寄给房东"}
例：记下「去体检」，他说「周三上午吧」→ {"add":true,"what":"去体检"}
例：记下「回办公室加班」，他说「不是我，是单纯吐槽」→ {"cancel":true}
例：记下「去体检」，他说「别记了，我随口说的」→ {"cancel":true}
例：记下「去体检」，他说「今天好冷」→ {"add":false}
例：记下「去体检」，他说「对了明天还要去修车」（这是另一件事）→ {"add":false}
例：记下「去体检」，他说「好的谢谢」→ {"add":false}

拿不准就是 {"add":false}。`;

export interface FollowUpPlan { what?: string; dueAt?: string; cancel?: boolean }

const CANCEL_CUE_RE = /不是我|不是咱|不是说我|不关我|没我事|不是待办|说别人|说舍友|说同事|说朋友|别人的事|别人的活|别记|不要记|不用记|不用管|记错了|抽错了|听错了|取消|撤销|删掉|算了|吐槽|开玩笑|说笑|瞎说|随口/;
const DIRECT_RETRACT_RE = /(?:不是我(?:的|干|去|要)?|不是我的(?:活|事|任务)|单纯吐槽|纯吐槽|随便吐槽|吐槽而已|不是待办|别记(?:这个|这|了)?|不要记(?:这个|这|了)?|不用记(?:这个|这|了)?|记错了|抽错了|撤回(?:刚才|这条)?待办|取消(?:刚才|这条)?待办)/;

export function looksLikeTodoCancel(text: string): boolean {
  return CANCEL_CUE_RE.test(String(text).replace(/\s+/g, ""));
}

export function isDirectTodoRetraction(text: string): boolean {
  return DIRECT_RETRACT_RE.test(String(text).replace(/\s+/g, ""));
}

export function planFromReply(raw: string, recent: { what: string }, text: string, now: number): FollowUpPlan | null {
  let add = false, cancel = false, proposed: unknown;
  try {
    const j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { add?: unknown; cancel?: unknown; what?: unknown };
    add = j.add === true; cancel = j.cancel === true; proposed = j.what;
  } catch { return null; }
  if (cancel && looksLikeTodoCancel(text)) return { cancel: true };
  if (!add) return null;
  const plan: FollowUpPlan = {};
  const what = cleanWhat(proposed);
  if (what && what !== recent.what && whatOverlap(what, `${recent.what}${text}`) >= WHAT_MIN_OVERLAP) plan.what = what;
  const dueAt = dueFromQuote(text, now, now);
  if (dueAt) plan.dueAt = dueAt;
  return plan;
}

export async function judgeFollowUp(chat: JudgeChat, recent: { what: string }, text: string, now: number): Promise<FollowUpPlan | null> {
  if (isDirectTodoRetraction(text)) return { cancel: true };
  return planFromReply(await chat({ system: FOLLOW_SYS, user: `刚记下：${recent.what}\n他接着说：${text}`, maxTokens: 80, temperature: 0, json: true }), recent, text, now);
}

export function contextBefore(history: readonly { role: string; content: unknown }[], text: string, n = 4): string[] {
  const talk = history.filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string") as { role: string; content: string }[];
  let at = talk.length;
  for (let i = talk.length - 1; i >= 0; i--) if (talk[i].role === "user" && talk[i].content.includes(text)) { at = i; break; }
  return talk.slice(Math.max(0, at - n), at).map((m) => `${m.role === "user" ? "他" : "你"}：${m.content.slice(0, 100)}`);
}
