import { FACT_NOTE_HEAD, factSelfNote, looksLikeEmptyPromise, looksLikePlannedAction, shouldInjectFacts } from "../factLedger";
import { INNER_HEAD } from "../provenance";
import type { ChatMessage } from "./convo";

export const RETRACT_HEAD = "（……等一下，我得把话收回来";

export function lastOwnLine(history: ChatMessage[]): number {
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m.role === "assistant" && !m.content.startsWith(INNER_HEAD)) return i;
  }
  return -1;
}

export function dropStale(history: ChatMessage[], head: string): void {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role === "assistant" && history[i].content.startsWith(head)) history.splice(i, 1);
  }
}

export function refreshFactNote(history: ChatMessage[], userText: string, busy: boolean): void {
  dropStale(history, FACT_NOTE_HEAD);
  if (!shouldInjectFacts(userText, undefined, undefined, busy)) return;
  history.push({ role: "assistant", content: factSelfNote(undefined, undefined, busy) });
}

export function retractBeforeProactive(history: ChatMessage[], busy: boolean): void {
  dropStale(history, RETRACT_HEAD);
  const at = lastOwnLine(history);
  if (at < 0 || !looksLikePlannedAction(history[at].content)) return;
  console.log(`[事实] 主动开口前对账：我上一句许过"${history[at].content.slice(-24)}"，`
    + `${busy ? "那趟还在跑、手上没有结果" : "可它一次都没跑起来"} → 补一句收回来`);
  history.splice(at + 1, 0, {
    role: "assistant",
    content: busy
      ? `${RETRACT_HEAD}：我上一句说要去弄，那件事**这会儿还在跑**，我手上一个结果都没有。`
        + `所以"改好了""弄完了"一个字都不能说——真跑完了我会另外收到通知，那时候再报。）`
      : `${RETRACT_HEAD}：我上一句说要去弄，可那件事**一步都没开始**——我没写过、没改过、没跑过任何东西。`
        + `所以"写好了""改好了""重新写了一遍"这类话一个字都不能说，那是编的。`
        + `我要么现在真去办，要么老实告诉主人我还没弄。）`,
  });
}

export function retractEmptyPromise(history: ChatMessage[], what: string): void {
  dropStale(history, RETRACT_HEAD);
  let at = -1;
  for (let i = history.length - 1; i >= 0 && i >= history.length - 12; i--) {
    const m = history[i];
    if (m.role === "assistant" && !m.content.startsWith(INNER_HEAD) && looksLikeEmptyPromise(m.content)) { at = i; break; }
  }
  if (at < 0) return;
  console.log(`[事实] 我上一句许过"${history[at].content.slice(0, 20)}…"，可「${what}」还等着主人应一声 → 补一句收回来`);
  history.splice(at + 1, 0, {
    role: "assistant",
    content: `${RETRACT_HEAD}：我刚才说得像是已经动手了，其实**一件都没做**。`
      + `「${what}」这事我还在等主人点头，没点头之前我一步都没开始，也没在后台偷偷跑。`
      + `所以我不能再说"这就去弄""弄好了喊你"——那是空话。我该做的是把该问的问清楚。）`,
  });
}
