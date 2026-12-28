import { checkFolderCached } from "../appTasks/check";
import { todoTaskOf } from "../appTasks/todoTasks";
import type { EventCard } from "../observed/eventCards";
import { readDecisions } from "../ownerDecisions";
import { listTodos } from "../todos";
import { lastLine, listWorkTasks, taskFolderOf } from "../work";
import { getTicketLongrun } from "./longrun";
import { proofsFor } from "./proofs";
import { type StageTaskRun, type StageTodoTask, type Ticket, ticketKeys, ticketOf, ticketTodoIds } from "./stage";

export function ticketsFor(cards: readonly EventCard[]): Map<string, Ticket> {
  const out = new Map<string, Ticket>();
  if (!cards.length) return out;
  const decisions = readDecisions();
  const todos = new Map(listTodos(100_000).map((t) => [t.id, t]));
  const runs = listWorkTasks();
  for (const card of cards) {
    try {
      const ids = ticketTodoIds(card.sources, decisions);
      const todoTasks: StageTodoTask[] = [];
      for (const id of ids) {
        const tt = todoTaskOf(id);
        if (tt) todoTasks.push({ todoId: id, ...tt });
      }
      const folders = new Set(
        [card.task?.folder, ...todoTasks.map((x) => x.folder)].filter((x): x is string => !!x).map((x) => x.trim().toLowerCase()),
      );
      const effectiveFolder = card.task?.folder || todoTasks[0]?.folder || "";
      const chk = effectiveFolder ? checkFolderCached(effectiveFolder) : null;
      const taskRuns: StageTaskRun[] = folders.size
        ? runs
            .filter((r) => folders.has(taskFolderOf(r).trim().toLowerCase()))
            .map((r) => ({
              folder: taskFolderOf(r),
              status: r.status,
              agent: r.skillName,
              at: Date.parse(r.endedAt || r.startedAt) || 0,
              ...(r.status === "failed" ? { note: lastLine(r.output) } : {}),
            }))
        : [];
      out.set(card.id, ticketOf({
        card, decisions, todos, logged: proofsFor(ticketKeys(card.sources, ids)),
        todoTasks, taskRuns,
        output: chk ? { files: chk.files, mtime: chk.mtime } : null,
        longrun: getTicketLongrun(card.id),
      }));
    } catch (e) { console.warn(`[一张单] 「${card.title}」推不出到哪一步（不影响别的）：`, e instanceof Error ? e.message : e); }
  }
  return out;
}
