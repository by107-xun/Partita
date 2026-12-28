import { WebSocket } from "ws";
import type { EventTodosView } from "../../shared/protocol";
import { labels, setEventNote, setSegLabel } from "../observed/eventLabels";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { DSH_AGENT_ID, pickAgent, taskAgents } from "../appTasks/agents";
import { checkFolder, checkFolderCached } from "../appTasks/check";
import { activeCooldowns, clearAgentCooldown, fallbackEnabled } from "../appTasks/fallback";
import { readTaskSummary, runCodeAuditForFolder } from "../appTasks/taskViews";
import { pendingQuestAsk, acceptQuestEvidence } from "../appTasks/quests";
import { todoTaskOf } from "../appTasks/todoTasks";
import { deliverAgentId, eventTodoById, eventTodoState, runEventTodos, setDeliverAgent, setEventTodoMode, setEventTodoVerdict, syncTaskAsks, updateTaskAsk } from "../observed/eventTodos";
import { eventCardById, eventCardState, mergeCards, setCardNotMine, eventCardsRunning, fromOtherMatter, runEventCards, setCardMaterial, setCardVerdict, splitCardSource, cardLaneOf } from "../observed/eventCards";
import { appendLog, writeAnswer } from "../appTasks/asks";
import { addTodo, closeTodo, openTodos } from "../todos";
import { ownerGoalsNow } from "../goals/ownerGoals";
import { timetable } from "../schedule/store";
import { broadcastTodos } from "./todoHandlers";
import { backfillSegments, listSegments } from "../observed/segments";
import { observedReady } from "../observed/store";
import { ticketsFor } from "../tickets/view";
import { receivedScore } from "../tickets/received";
import { cardTimeNotes, sourceTimeView } from "../observed/cardTimes";
import { captureCorrectionSample } from "../review/feedbackCapture";
import { type ClientMsg, broadcast, send } from "./hub";

export async function onGetEventLabelSheet(socket: WebSocket, msg: ClientMsg<"get_event_label_sheet">) {
  const days = Math.max(1, Math.min(14, Number(msg.payload?.days) || 7));
  const toMs = Date.now(), fromMs = toMs - days * 86_400_000;
  if (!observedReady()) { send(socket, { type: "event_label_sheet", payload: { segments: [], labels: labels(), fromMs, toMs } }); return; }
  const n = backfillSegments(fromMs, toMs);
  console.log(`[标事件] 从见闻库补了 ${n} 段（过去 ${days} 天）`);
  send(socket, { type: "event_label_sheet", payload: { segments: listSegments(fromMs, toMs), labels: labels(), fromMs, toMs } });
}

export async function onSetSegmentLabel(socket: WebSocket, msg: ClientMsg<"set_segment_label">) {
  const p = msg.payload ?? { id: "" };
  if (!p.id) return;
  setSegLabel(String(p.id), { ...(p.event !== undefined ? { event: String(p.event) } : {}), ...(p.unrelated ? { unrelated: true } : {}), ...(p.chitchat ? { chitchat: true } : {}) });
  send(socket, { type: "event_labels", payload: labels() });
}

export async function onSetEventNote(socket: WebSocket, msg: ClientMsg<"set_event_note">) {
  const p = msg.payload ?? { name: "" };
  if (!p.name) return;
  setEventNote(String(p.name), {
    ...(p.userTodo !== undefined ? { userTodo: String(p.userTodo) } : {}), ...(p.appTask !== undefined ? { appTask: String(p.appTask) } : {}),
    ...(p.rename !== undefined ? { rename: String(p.rename) } : {}),
  });
  send(socket, { type: "event_labels", payload: labels() });
}

function checkOf(folder: string | undefined) {
  const c = folder ? checkFolderCached(folder) : null;
  return c ? { check: { files: c.files, quotes: c.quotes, numbers: c.numbers } } : {};
}
export function todosView(): EventTodosView {
  const s = eventTodoState();
  const c = eventCardState();
  const tickets = ticketsFor(c.cards);
  const entries = (() => { try { return timetable(); } catch { return []; } })();
  const goalSubjects = (() => {
    try {
      return ownerGoalsNow(openTodos(30))
        .flatMap((g) => [...g.statement.matchAll(/[「《]([^」》]{3,16})[」》]/g)].map((m) => m[1]));
    } catch { return []; }
  })();
  const closed = (id: string) => { const s = tickets.get(id)?.step; return s === "结了" || s === "不做了"; };
  const doneCards = c.cards.filter((x) => closed(x.id)).map(({ id, title, at }) => ({ id, title, at, step: tickets.get(id)!.step }));
  return {
    doneCards, receivedScore: receivedScore(),
    cards: c.cards.filter((x) => !closed(x.id)).map((card) => ({ card, far: (card.direct ?? []).filter((d) => fromOtherMatter(card, d)), lane: cardLaneOf(card, { entries, goalSubjects }) })).map(({ card: { id, title, at, endAt, sources, direct, background, removed, verdict, task, files, filesDone }, far, lane }) => ({
      ...(lane ? { lane } : {}),
      ...(tickets.has(id) ? { ticket: (({ step, kind, owner, next, waitingFor, requester, budget, criteria, proofs }) => ({ step, kind, owner, next, ...(waitingFor ? { waitingFor } : {}), ...(requester ? { requester } : {}), ...(budget ? { budget } : {}), ...(criteria ? { criteria } : {}), proofs }))(tickets.get(id)!) } : {}),
      ...(files?.length ? { files: files.map(({ path, name, dir, mtime, clue, where, final }) => ({ path, name, dir, mtime, clue, where, final })), ...(filesDone ? { filesDone } : {}) } : {}),
      id, title, at, endAt, sources: sources.map(({ key, title: t, where, atMs, said, quote }) => ({ key, title: t, where, atMs, said, ...sourceTimeView({ title: t, quote, atMs }) })), ...cardTimeNotes(sources), ...(direct ? { direct: direct.filter((d) => !far.includes(d)) } : {}), maybe: far, background: background ?? 0, removed, ...(verdict ? { verdict } : {}), ...(task ? { task: { folder: task.folder, agent: task.agent, at: task.at, ...(task.newCount ? { newCount: task.newCount } : {}), ...readTaskSummary(task.folder) } } : {}),
    })),
    hiddenCards: c.hidden, cardError: c.lastError, notMineCards: c.notMine.map(({ id, title, at }) => ({ id, title, at })),
    mode: s.mode, runAt: s.runAt, lastError: s.lastError, running: s.running || eventCardsRunning(), agents: taskAgents().map(({ id, name }) => ({ id, name })),
    deliverAgent: pickAgent(deliverAgentId() || undefined).id,
    todos: s.todos.map(({ id, at, endAt, where, userTodo, appTask, quote, verdict, task, kind, files, query, done }) => ({
      id, at, endAt, where, userTodo, appTask, quote, ...(verdict ? { verdict } : {}), ...(done ? { done } : {}),
      ...(appTask ? { kind: kind ?? "deliver" } : {}), ...(files ? { files } : {}), ...(query ? { query } : {}),
      ...(task ? { task: { folder: task.folder, agent: task.agent, at: task.at, asks: syncTaskAsks(id).map(({ text, who, status, answer, todoId }) => ({ text, ...(who ? { who } : {}), status, ...(answer ? { answer } : {}), ...(todoId ? { todoId } : {}) })), ...readTaskSummary(task.folder) } } : {}),
      ...checkOf(task?.folder),
    })),
  };
}
export async function onGetEventTodos(socket: WebSocket) { send(socket, { type: "event_todos", payload: todosView() }); }
export async function onSetDeliverAgent(socket: WebSocket, msg: ClientMsg<"set_deliver_agent">) {
  const id = String(msg.payload?.agent ?? "");
  setDeliverAgent(taskAgents().some((a) => a.id === id) && id !== DSH_AGENT_ID ? id : "");
  send(socket, { type: "event_todos", payload: todosView() });
  broadcast({ type: "deliver_agent", payload: deliverAgentView() });
}
export function deliverAgentView() {
  return {
    agents: taskAgents().map(({ id, name }) => ({ id, name })),
    current: pickAgent(deliverAgentId() || undefined).id,
    cooldowns: activeCooldowns().map(({ agentId, agentName, kind, reason, until, resetText }) => ({
      agentId, agentName, kind, reason, until, ...(resetText ? { resetText } : {}),
    })),
    fallbackOn: fallbackEnabled(),
  };
}
export async function onGetDeliverAgent(socket: WebSocket) { send(socket, { type: "deliver_agent", payload: deliverAgentView() }); }
export async function onClearAgentCooldown(_socket: WebSocket, msg: ClientMsg<"clear_agent_cooldown">) {
  const agentId = String(msg.payload?.agentId ?? "");
  if (agentId && clearAgentCooldown(agentId)) console.log(`[路由兜底] 主人手动解除「${agentId}」冷却`);
  broadcast({ type: "deliver_agent", payload: deliverAgentView() });
}
export async function onSetEventTodosMode(socket: WebSocket, msg: ClientMsg<"set_event_todos_mode">) {
  const m = msg.payload?.mode;
  if (m === "off" || m === "local" || m === "cloud") setEventTodoMode(m);
  send(socket, { type: "event_todos", payload: todosView() });
}
export async function onRunEventTodos(socket: WebSocket) {
  const p = runEventTodos();
  send(socket, { type: "event_todos", payload: todosView() });
  await p;
  send(socket, { type: "event_todos", payload: todosView() });
  const cards = runEventCards();
  send(socket, { type: "event_todos", payload: todosView() });
  await cards;
  send(socket, { type: "event_todos", payload: todosView() });
}
export async function onEventCardAct(socket: WebSocket, msg: ClientMsg<"event_card_act">) {
  const p = msg.payload;
  const id = String(p?.id ?? "");
  const cardBefore = (p?.act === "wrong" || p?.act === "not_mine") ? eventCardById(id) : null;
  if (p?.act === "right" || p?.act === "soso" || p?.act === "wrong") setCardVerdict(id, p.act);
  else if (p?.act === "clear") setCardVerdict(id, null);
  else if (p?.act === "not_mine" || p?.act === "mine") setCardNotMine(id, p.act === "not_mine");
  else if ((p?.act === "drop_material" || p?.act === "keep_material") && p.segId) setCardMaterial(id, String(p.segId), p.act === "keep_material");
  else if (p?.act === "split" && p.key) splitCardSource(id, String(p.key));
  else if (p?.act === "merge" && p.targetId) mergeCards(String(p.targetId), id);
  if (cardBefore && (p?.act === "wrong" || p?.act === "not_mine")) {
    captureCorrectionSample({
      kind: p.act === "wrong" ? "event_card_wrong" : "event_card_not_mine",
      text: cardBefore.title,
      meta: { sources: cardBefore.sources?.length ?? 0 },
    });
  }
  send(socket, { type: "event_todos", payload: todosView() });
}
export async function onSetEventTodoVerdict(socket: WebSocket, msg: ClientMsg<"set_event_todo_verdict">) {
  const p = msg.payload;
  if (p?.id) {
    const id = String(p.id);
    const todoBefore = p.verdict === "no" ? eventTodoById(id) : null;
    setEventTodoVerdict(id, p.verdict === "yes" || p.verdict === "no" ? p.verdict : null);
    if (todoBefore && p.verdict === "no") {
      captureCorrectionSample({
        kind: "event_todo_no",
        text: todoBefore.userTodo || todoBefore.quote || "",
        detail: todoBefore.appTask || undefined,
        origin: todoBefore.where,
      });
    }
  }
  send(socket, { type: "event_todos", payload: todosView() });
}

export async function onOpenEventTodoFolder(socket: WebSocket, msg: ClientMsg<"open_event_todo_folder">) {
  const key = String(msg.payload?.id ?? "");
  const dir = key.startsWith("todo:")
    ? todoTaskOf(Number(key.slice(5)))?.folder
    : (eventTodoById(key)?.task?.folder ?? eventCardById(key)?.task?.folder);
  if (!dir || !fs.existsSync(dir)) { send(socket, { type: "event_todos", payload: todosView() }); return; }
  spawn("explorer.exe", [dir], { detached: true, stdio: "ignore" }).unref();
}

export async function onAuditTaskFolder(socket: WebSocket, msg: ClientMsg<"audit_task_folder">) {
  const kind = msg.payload?.kind;
  const rawId = msg.payload?.id;
  let folder: string | undefined;
  let expectedFiles: string | undefined;
  if (kind === "todo") {
    folder = todoTaskOf(Number(rawId))?.folder;
  } else if (kind === "card") {
    folder = eventCardById(String(rawId ?? ""))?.task?.folder;
  } else if (kind === "event_todo") {
    const t = eventTodoById(String(rawId ?? ""));
    folder = t?.task?.folder;
    expectedFiles = t?.files ?? undefined;
  }
  if (folder && fs.existsSync(folder)) {
    runCodeAuditForFolder(folder, expectedFiles);
    checkFolder(folder);
  }
  if (kind === "todo") broadcastTodos();
  else send(socket, { type: "event_todos", payload: todosView() });
}

export async function onTaskAsk(socket: WebSocket, msg: ClientMsg<"task_ask">) {
  const p = msg.payload;
  const t = eventTodoById(String(p?.id ?? ""));
  const k = Number(p?.k);
  const ask = t?.task?.asks?.[k];
  if (!t?.task || !ask) { send(socket, { type: "event_todos", payload: todosView() }); return; }
  const now = Date.now();
  if (p.act === "answer" && String(p.answer ?? "").trim()) {
    const answer = String(p.answer).trim().slice(0, 500);
    const managed = ask.todoId ? pendingQuestAsk(ask.todoId) : undefined;
    if (managed) {
      await acceptQuestEvidence(managed.id,{kind:"text",source:"用户补充",text:answer});
      send(socket,{type:"event_todos",payload:todosView()});
      return;
    }
    writeAnswer(t.task.folder, ask, answer, now);
    updateTaskAsk(t.id, k, { status: "answered", answer });
    if (ask.todoId) { closeTodo(ask.todoId, "done", "在控制台补上了"); broadcastTodos(); }
  } else if (p.act === "skip") {
    appendLog(t.task.folder, `主人说「${ask.text}」不用补`, now);
    updateTaskAsk(t.id, k, { status: "skipped" });
    if (ask.todoId) { closeTodo(ask.todoId, "dropped", "主人说不用补了"); broadcastTodos(); }
  } else if (p.act === "todo" && !ask.todoId) {
    const what = `${ask.who ? `问${ask.who}：` : "补上："}${ask.text}`.slice(0, 80);
    const todoId = addTodo({ what, origin: "told", discharge: "on_say_done", originNote: `任务「${t.appTask ?? t.userTodo}」缺的东西（控制台「🧵 事件」）` });
    if (todoId) { updateTaskAsk(t.id, k, { todoId }); broadcastTodos(); }
  }
  send(socket, { type: "event_todos", payload: todosView() });
}
