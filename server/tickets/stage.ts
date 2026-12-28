import type { OwnerDecision } from "../ownerDecisions";
import type { TodoRow } from "../todos";
import type { CardSource, EventCard } from "../observed/eventCards";

export const STEPS = ["有人要", "他接了", "在准备", "准备好了", "交出去了", "对方收到了", "结了"] as const;
export type ForwardStep = (typeof STEPS)[number];
export type Step = ForwardStep | "不做了" | "不是他的" | "改期" | "批复提交回执" | "受控放行";

export type TicketOwner = "我" | "它" | "对方" | "";
export type TicketKind = "once" | "standing";

export interface TicketWaitingFor {
  who: TicketOwner;
  reason: string;
  until?: number;
}

export interface Proof {
  step: Step;
  at: number;
  kind: "原话" | "他点头" | "他说的" | "记进待办" | "点了去办" | "文件" | "产出" | "执行失败" | "发出去" | "销账" | "提醒送到" | "课表到场" | "自动顺延" | "受控执行";
  line: string;
  ref?: string;
  askedAt?: number;
}

export interface Ticket {
  step: Step;
  kind: TicketKind;
  owner: TicketOwner;
  proofs: Proof[];
  next: string;
  todoIds: number[];
  waitingFor?: TicketWaitingFor;
  requester?: { where: string; id?: string };
  budget?: { runsUsed: number; maxRuns?: number };
  criteria?: string;
}

export interface StageTodoTask { todoId: number; folder: string; agent: string; at: number }
export interface StageTaskRun { folder: string; status: "running" | "done" | "failed" | "canceled"; agent: string; at: number; note?: string }

export interface StageInput {
  card: Pick<EventCard, "sources" | "task" | "files" | "filesDone" | "notMine" | "at">;
  decisions: readonly OwnerDecision[];
  todos: ReadonlyMap<number, TodoRow>;
  logged: readonly Proof[];
  todoTasks?: readonly StageTodoTask[];
  taskRuns?: readonly StageTaskRun[];
  output?: { files: number; mtime: number } | null;
  longrun?: {
    kind?: TicketKind;
    requester?: { name?: string; wechatId?: string; email?: string };
    auth?: { maxRuns?: number; runsUsed?: number };
    criteria?: { version: number; items: readonly string[] };
    waitingFor?: TicketWaitingFor;
  } | null;
}

const NEXT: Record<ForwardStep, string> = {
  有人要: "等他接：点「记」，或者回一句要做",
  他接了: "还没开始准备：没点去办，电脑里也没看到这两天动过的相关文件",
  在准备: "还没看到做好的那份",
  准备好了: "还没看到他发出去",
  交出去了: "等对方回，或者等他说办完了",
  对方收到了: "等他说办完了",
  结了: "",
};

const ms = (iso: string | undefined) => { const t = Date.parse(iso ?? ""); return Number.isFinite(t) ? t : NaN; };

export function decisionsForAsk(title: string, decisions: readonly OwnerDecision[]): OwnerDecision[] {
  return decisions.filter((d) => (d.kind === "work_offer" || d.kind === "todo_offer") && d.origin !== "event_todo" && !d.dryRun
    && (d.choice === "yes" || d.choice === "no") && (d.title ?? d.ask ?? "").trim() === title);
}

export function ticketKeys(sources: readonly CardSource[], todoIds: readonly number[]): string[] {
  return [...new Set([...sources.map((s) => s.key), ...todoIds.map((id) => `todo:${id}`)])];
}

export function ticketTodoIds(sources: readonly CardSource[], decisions: readonly OwnerDecision[]): number[] {
  const ids = new Set<number>();
  for (const s of sources) {
    if (s.kind === "todo") { const n = Number(s.key.slice("todo:".length)); if (Number.isInteger(n) && n > 0) ids.add(n); }
    if (s.kind === "ask") for (const d of decisionsForAsk(s.title, decisions)) if (d.choice === "yes" && d.todoId) ids.add(d.todoId);
  }
  return [...ids].sort((a, b) => a - b);
}

export function ticketOf(inp: StageInput): Ticket {
  const { card, decisions, todos } = inp;
  const proofs: Proof[] = [];
  const todoIds = ticketTodoIds(card.sources, decisions);

  for (const s of card.sources) {
    proofs.push({ step: "有人要", at: s.atMs, kind: "原话", line: (s.quote || s.title).slice(0, 80), ref: s.where });
  }
  for (const s of card.sources) {
    if (s.kind === "ask") {
      const yes = decisionsForAsk(s.title, decisions).filter((d) => d.choice === "yes");
      const d = yes[yes.length - 1];
      if (!d) continue;
      const at = ms(d.at), asked = ms(d.offeredAt);
      if (!Number.isFinite(at)) continue;
      const how = d.via === "voice" ? "他说的" : "他点头";
      const step: Step = d.kind === "work_offer" ? "在准备" : "他接了";
      const said = d.kind === "work_offer" ? "让它先做" : "记下来";
      proofs.push({ step, at, kind: how, line: `问「${(d.ask ?? s.title).slice(0, 40)}」，他${d.via === "voice" ? "说" : "点了"}${said}`, ...(d.from ? { ref: d.from } : {}), ...(Number.isFinite(asked) ? { askedAt: asked } : {}) });
    } else if (s.kind === "event" && s.said === "yes") {
      proofs.push({ step: "他接了", at: s.atMs, kind: "他点头", line: "在事件页认了是他要做的", ref: s.where });
    }
  }
  for (const id of todoIds) {
    const t = todos.get(id);
    if (!t) continue;
    const at = ms(t.createdAt);
    if (Number.isFinite(at)) proofs.push({ step: "他接了", at, kind: "记进待办", line: `待办 #${id}「${t.what.slice(0, 40)}」`, ref: `todo:${id}` });
  }
  const done = card.filesDone ? card.files?.[0] : undefined;
  const seenFolders = new Set<string>();
  const effectiveFolder = card.task?.folder || inp.todoTasks?.[0]?.folder || "";
  if (card.task) {
    seenFolders.add(card.task.folder.trim().toLowerCase());
    proofs.push({ step: "在准备", at: card.task.at, kind: "点了去办", line: `交给 ${card.task.agent}`, ref: card.task.folder });
  }
  for (const tt of inp.todoTasks ?? []) {
    const k = tt.folder.trim().toLowerCase();
    if (seenFolders.has(k)) continue;
    seenFolders.add(k);
    proofs.push({ step: "在准备", at: tt.at, kind: "点了去办", line: `待办 #${tt.todoId} 交给 ${tt.agent} 先做`, ref: tt.folder });
  }
  for (const f of card.files ?? []) {
    if (f !== done && f.mtime >= card.at) proofs.push({ step: "在准备", at: f.mtime, kind: "文件", line: `电脑里「${f.name}」提起以后动过`, ref: f.path });
  }
  const hasAgentOutput = !!(inp.output && inp.output.files > 0 && effectiveFolder);
  if (done) proofs.push({ step: "准备好了", at: done.mtime, kind: "文件", line: `「${done.name}」像是已经做好了（${done.final ? "在最终版里" : "提起以后才改的"}）`, ref: done.path });
  if (hasAgentOutput) proofs.push({ step: "准备好了", at: inp.output!.mtime, kind: "产出", line: `任务文件夹里交了 ${inp.output!.files} 个文件（等你核对并交出去）`, ref: effectiveFolder });
  const latestRun = inp.taskRuns?.[0];
  const latestFailed = latestRun?.status === "failed" && !hasAgentOutput;
  if (latestFailed && latestRun) {
    proofs.push({ step: "在准备", at: latestRun.at, kind: "执行失败", line: `交给 ${latestRun.agent} 没做成${latestRun.note ? `（${latestRun.note}）` : ""}，退回给你或换智能体重做`, ref: latestRun.folder });
  }
  proofs.push(...inp.logged);

  proofs.sort((a, b) => a.at - b.at);

  const rows = todoIds.map((id) => todos.get(id)).filter((t): t is TodoRow => !!t && t.state !== "invalid");
  let end: Step | null = null;
  if (rows.length && rows.every((t) => t.state !== "open")) {
    end = rows.some((t) => t.state === "done") ? "结了" : "不做了";
    for (const t of rows) {
      const at = ms(t.closedAt);
      proofs.push({ step: t.state === "done" ? "结了" : "不做了", at: Number.isFinite(at) ? at : 0, kind: "销账", line: `待办 #${t.id}：${t.closedWhy || (t.state === "done" ? "办完了" : "不做了")}`, ref: `todo:${t.id}` });
    }
  }
  const lr = inp.longrun;
  const kind: TicketKind = lr?.kind ?? "once";
  const requesterWhere = card.sources.find((s) => s.where?.trim())?.where.trim() || lr?.requester?.name || "";
  const requesterId = lr?.requester?.wechatId || lr?.requester?.email;
  const requester = requesterWhere || requesterId ? { where: requesterWhere, ...(requesterId ? { id: requesterId } : {}) } : undefined;
  const runsUsed = Math.max(inp.taskRuns?.length ?? 0, lr?.auth?.runsUsed ?? 0);
  const maxRuns = lr?.auth?.maxRuns;
  const budget = runsUsed > 0 || maxRuns !== undefined ? { runsUsed, ...(maxRuns !== undefined ? { maxRuns } : {}) } : undefined;
  const criteria = lr?.criteria?.items.length ? `v${lr.criteria.version}：${lr.criteria.items.join("；")}` : undefined;
  if (card.notMine) {
    proofs.push({ step: "不是他的", at: card.notMine, kind: "他点头", line: "他在事件页点了「不是我的事」" });
    return { step: "不是他的", kind, owner: "", proofs, next: "", todoIds, ...(requester ? { requester } : {}), ...(budget ? { budget } : {}), ...(criteria ? { criteria } : {}) };
  }
  if (end) return { step: end, kind, owner: "", proofs, next: "", todoIds, ...(requester ? { requester } : {}), ...(budget ? { budget } : {}), ...(criteria ? { criteria } : {}) };

  let i = 0;
  for (const p of proofs) { const k = STEPS.indexOf(p.step as ForwardStep); if (k > i && k < STEPS.length - 1) i = k; }
  const step = STEPS[i];
  let next = NEXT[step];
  let owner: TicketOwner = step === "交出去了" ? "对方" : "我";
  if (step === "准备好了" && hasAgentOutput) {
    next = "桌宠已交出产出，等你核对后交出去";
    owner = "我";
  } else if (step === "在准备" && latestRun?.status === "running") {
    next = `${latestRun.agent} 正在准备，等它交出产出`;
    owner = "它";
  } else if (step === "在准备" && latestFailed && latestRun) {
    next = `上次交给 ${latestRun.agent} 失败了，需你接手或在干活页换智能体重做`;
    owner = "我";
  }
  const openDueMs = rows
    .filter((t) => t.state === "open" && t.dueAt)
    .map((t) => ms(t.dueAt))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b)[0];
  const waitingFor: TicketWaitingFor = lr?.waitingFor ?? {
    who: owner,
    reason: next,
    ...(openDueMs !== undefined ? { until: openDueMs } : {}),
  };
  return { step, kind, owner, proofs, next, todoIds, waitingFor, ...(requester ? { requester } : {}), ...(budget ? { budget } : {}), ...(criteria ? { criteria } : {}) };
}
