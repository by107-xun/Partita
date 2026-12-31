import { type EventOffer, openEventOffers, retireEventOffer } from "../goals/eventOffers";
import { stopWatchForClosedTodo } from "../goals/watch";
import { todoIdOfOffer } from "../appTasks/todoTasks";
import { whatOverlap } from "../judge/todoJudge";
import { clearPendingIf } from "../state/askState";
import { type TodoRow, listTodos, onTodoClosed } from "../todos";

const norm = (s: string) => s.replace(/[\s「」『』"'“”，。、,.!！?？:：]/g, "");
export const SAME_WHAT_OVERLAP = 0.8;

export function offersToRetire(t: Pick<TodoRow, "id" | "what" | "originNote">, offers: readonly EventOffer[]): EventOffer[] {
  return offers.filter((o) => {
    if (todoIdOfOffer(o.id) === t.id || o.id === `todo:${t.id}`) return true;
    const want = o.deliver?.todo ?? "";
    if (!want) return false;
    if (norm(want) === norm(t.what)) return true;
    const sameChat = !!o.from && (t.originNote ?? "").includes(o.from);
    return sameChat && Math.min(whatOverlap(want, t.what), whatOverlap(t.what, want)) >= SAME_WHAT_OVERLAP;
  });
}

export function startTicketSync(onChange: () => void): void {
  onTodoClosed(({ id, state }) => {
    const watchStopped = stopWatchForClosedTodo(id, state);
    const t = listTodos(100_000).find((x) => x.id === id);
    if (!t) {
      if (watchStopped) { try { onChange(); } catch {  } }
      return;
    }
    const gone = offersToRetire(t, openEventOffers());
    const goneIds = new Set(gone.map((g) => g.id));
    for (const o of gone) {
      retireEventOffer(o.id, id);
      const stateLabel = state === "done" ? "办完了" : state === "invalid" ? "标为误抽/无效" : "不做了";
      console.log(`[一张单] 待办 #${id}「${t.what.slice(0, 24)}」${stateLabel} → 撤掉挂着的帮办「${o.ask.slice(0, 30)}」`);
    }
    clearPendingIf((p) => p.kind === "workOffer" && (goneIds.has(p.goalId) || p.goalId === `todo:${id}` || todoIdOfOffer(p.goalId) === id));
    if (gone.length || watchStopped) { try { onChange(); } catch {  } }
  });
}
