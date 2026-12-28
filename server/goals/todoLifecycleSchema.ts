import type http from "node:http";
import type { TimetableEntry } from "../schedule/logic";
import type { TodoRow } from "../todos";
import { auxiliaryStepCannotDischargeCore } from "./taskEvidence";
import { computeNextTurnDueAt, extractTurnSlot } from "./turnRollover";

export type TodoLifecycleAction =
  | "COMPLETE"
  | "PARTIAL_STEP"
  | "DEFER_TURN"
  | "RESCHEDULE"
  | "CANCEL"
  | "RECUR"
  | "DETAIL_UPDATE"
  | "NOOP";

export interface TodoLifecycleProposal {
  todoId: number;
  action: TodoLifecycleAction;
  quote: string;
  reason?: string;
  newDueAt?: string;
  updatedWhat?: string;
  reachedSlot?: number;
  recurrence?: { cadence: "weekly" | "biweekly"; weekdays: number[]; time: string };
}

export interface TodoLifecycleVerdict {
  accepted: boolean;
  effectiveAction: TodoLifecycleAction;
  blockedByGuard?: string;
  computedDueAt?: string;
  via?: string;
}

export const TODO_LIFECYCLE_TOOL_SCHEMA = {
  type: "function",
  function: {
    name: "transition_todo_lifecycle",
    description:
      "根据最新对话/录音/通知证据，判定一条未结待办的状态迁移。严格区分核心义务完成(COMPLETE)、仅完成附属签到/发稿(PARTIAL_STEP)、轮转未轮到顺延(DEFER_TURN)、明确改期(RESCHEDULE)、取消(CANCEL)与周期化(RECUR)。",
    parameters: {
      type: "object",
      properties: {
        todoId: { type: "integer", description: "目标待办 ID" },
        action: {
          type: "string",
          enum: ["COMPLETE", "PARTIAL_STEP", "DEFER_TURN", "RESCHEDULE", "CANCEL", "RECUR", "DETAIL_UPDATE", "NOOP"],
        },
        quote: { type: "string", description: "原话逐字引文（必须真实存在于本批证据中）" },
        reason: { type: "string", description: "简要判断依据" },
        newDueAt: { type: "string", description: "RESCHEDULE 时的新 ISO 时间（可选）" },
        updatedWhat: { type: "string", description: "DETAIL_UPDATE 时补充后的完整待办文案" },
        reachedSlot: { type: "integer", description: "DEFER_TURN 时本场实际进行到的组号/序号（如 10）" },
      },
      required: ["todoId", "action", "quote"],
    },
  },
} as const;

export function validateLifecycleTransition(
  proposal: TodoLifecycleProposal,
  todo: Pick<TodoRow, "id" | "what" | "dueAt" | "originNote" | "state">,
  ctxLines: readonly string[],
  entries: readonly TimetableEntry[],
  now = Date.now(),
): TodoLifecycleVerdict {
  if (todo.state !== "open") {
    return { accepted: false, effectiveAction: "NOOP", blockedByGuard: "待办已非 open 状态" };
  }
  const q = proposal.quote.trim();
  const sq = (s: string) => s.replace(/\s+/g, "");
  if (proposal.action !== "NOOP" && (!q || !ctxLines.some((ln) => sq(ln).includes(sq(q))))) {
    return { accepted: false, effectiveAction: "NOOP", blockedByGuard: "引文不在当前证据批次中（防幻觉）" };
  }

  if (proposal.action === "COMPLETE") {
    if (auxiliaryStepCannotDischargeCore(todo.what, q, ctxLines)) {
      const slot = extractTurnSlot(todo.what);
      const isDeferred = ctxLines.some((ln) => /轮不到|只讲?到第|下周再|顺延/.test(ln));
      if (isDeferred && todo.dueAt) {
        const next = computeNextTurnDueAt(todo.what, todo.originNote ?? "", todo.dueAt, entries, now);
        return {
          accepted: true,
          effectiveAction: "DEFER_TURN",
          blockedByGuard: `核心义务未完成且检测到未轮到顺延，自动将 COMPLETE 降级为 DEFER_TURN（${slot?.label ?? "轮转"}）`,
          computedDueAt: next.dueAt,
          via: next.via,
        };
      }
      return {
        accepted: true,
        effectiveAction: "PARTIAL_STEP",
        blockedByGuard: "仅完成签到/代签/附属步骤，降级为 PARTIAL_STEP（保留核心待办）",
      };
    }
    return { accepted: true, effectiveAction: "COMPLETE" };
  }

  if (proposal.action === "DEFER_TURN") {
    const slot = extractTurnSlot(todo.what);
    if (slot && proposal.reachedSlot !== undefined && proposal.reachedSlot >= slot.slot) {
      return { accepted: false, effectiveAction: "NOOP", blockedByGuard: `现场已进行到第${proposal.reachedSlot}${slot.unit}，不小于${slot.label}` };
    }
    const next = computeNextTurnDueAt(todo.what, todo.originNote ?? "", todo.dueAt, entries, now);
    return { accepted: true, effectiveAction: "DEFER_TURN", computedDueAt: next.dueAt, via: next.via };
  }

  if (proposal.action === "RESCHEDULE") {
    const ms = Date.parse(proposal.newDueAt ?? "");
    if (!Number.isFinite(ms) || ms <= now) {
      return { accepted: false, effectiveAction: "NOOP", blockedByGuard: "新时间无效或已过期" };
    }
    return { accepted: true, effectiveAction: "RESCHEDULE", computedDueAt: new Date(ms).toISOString() };
  }

  return { accepted: true, effectiveAction: proposal.action };
}

export function handleTodoLifecycleSchemaHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): boolean {
  const url = (req.url ?? "").split("?")[0];
  if (url !== "/api/todos/lifecycle-schema") return false;
  if (req.method === "OPTIONS") {
    res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS" });
    res.end();
    return true;
  }
  if (req.method !== "GET") return false;
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" });
  res.end(JSON.stringify({ ok: true, tool: TODO_LIFECYCLE_TOOL_SCHEMA }));
  return true;
}
