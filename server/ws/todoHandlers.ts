import { todoTaskOf, todoTaskStatus } from "../appTasks/todoTasks";
import { readTaskSummary } from "../appTasks/taskViews";
import { listWorkTasks } from "../work";
import { clearPendingIf } from "../state/askState";
import { answerOffer, offersView, sweepResolvedOffers } from "../screenrec/offers";
import { openEventOffers, restoreRetiredOffersForTodo } from "../goals/eventOffers";
import { dismissPrepared, preparedAnswers } from "../goals/prepared";
import { noticesView, stopNoticeSource, stopNoticeTopic } from "../goals/notices";
import { routinesView, stopRoutine } from "../goals/routines";
import { reopenWatchForTodo, startWatchForTodo, stopWatch, syncWatchWithTodo, watchesView } from "../goals/watch";
import { dismissReply, replySuggestions } from "../wechat/replySuggest";
import { WebSocket } from "ws";
import type { TodoView } from "../../shared/protocol";
import { progressFor } from "../goals/eventTracking";
import { addTodo, closeTodo, editTodo, listTodos, listTodosForView, parseTodoRefinement, reopenTodo, revertTodoRefinement } from "../todos";
import { cloudChoices, isCloudChoiceKey, setCloudChoice } from "../cloudChoices";
import { setTodoSameCloud, sweepOpenDuplicates, todoSameCloudSetting } from "../todoMerge";
import { broadcast, type ClientMsg, send, localSocket } from "./hub";
import { submitQuestText, submitQuestFile, checkQuestChild, restoreQuest, retryQuest, setQuestBudget, questPanel } from "../appTasks/quests";
import { deskResponse } from "../appTasks/taskDesk";
import { tickQuests } from "../appTasks/quests";
import { mailProgress } from "../google/progress";
import { captureCorrectionSample } from "../review/feedbackCapture";

function view() {
  const mail = mailProgress();
  const runs = listWorkTasks();
  const todos: TodoView[] = listTodosForView(200, 200).map((t) => {
    const tt = todoTaskOf(t.id);
    const p = t.state === "open" ? progressFor(t) : undefined;
    const ref = t.state === "open" ? parseTodoRefinement(t.originNote) : null;
    return {
      id: t.id, what: t.what, dueAt: t.dueAt, createdAt: t.createdAt,
      origin: t.origin, originNote: t.originNote,
      ...(p && (p.reason || p.venue || p.conflict) ? { progress: {
        reason: p.conflict ? "安排有变，待核实" : p.reason || (p.remote ? "线上安排" : p.noticeAt ? "已关联通知" : "计划地点"),
        venue: p.venue, inherited: p.inherited, held: p.holdUntil > Date.now(),
      } } : {}),
      confidence: t.confidence,
      discharge: t.discharge, state: t.state, leadMin: t.leadMin,
      askedAt: t.askedAt, remindedAt: t.remindedAt,
      closedAt: t.closedAt, closedWhy: t.closedWhy,
      ...(mail ? { mailUpdates: mail.updates(t.id) } : {}),
      ...(tt ? { task: { ...tt, status: todoTaskStatus(tt.folder, runs), ...readTaskSummary(tt.folder) } } : {}),
      ...(ref ? { refined: { prevWhat: ref.prevWhat, at: new Date(ref.at).toISOString(), summary: ref.summary } } : {}),
    };
  });
  const watches = watchesView().map((w) => ({ id: w.id, todoId: w.todoId, what: w.what, lookFor: w.lookFor, web: !!w.query, active: w.state === "active", stopWhy: w.stopWhy ?? "", news: w.news.slice(-3).map((n) => ({ at: n.at, what: n.what, source: n.source, url: n.url })) }));
  return { type: "todo_list" as const, payload: { todos, quests: questPanel(), choices: cloudChoices(), sameCloud: todoSameCloudSetting(), watches, notices: noticesView(), routines: routinesView() } };
}

export async function onSetCloudChoice(socket: WebSocket, msg: ClientMsg<"set_cloud_choice">) {
  const key = msg.payload?.key;
  if (!isCloudChoiceKey(key)) return;
  if (!setCloudChoice(key, msg.payload?.on === true)) send(socket, { type: "system", payload: { text: "这个开关没存上，再点一次试试" } });
  broadcastTodos();
}

export async function onSetTodoSame(_socket: WebSocket, msg: ClientMsg<"set_todo_same">) {
  setTodoSameCloud(msg.payload?.cloud === true);
  broadcastTodos();
}

export async function onStopWatch(_socket: WebSocket, msg: ClientMsg<"stop_watch">) {
  stopWatch(String(msg.payload?.id ?? ""));
  broadcastTodos();
}

export async function onStartWatch(_socket: WebSocket, msg: ClientMsg<"start_watch">) {
  const id = Number(msg.payload?.todoId);
  if (!Number.isFinite(id) || id <= 0) return;
  const todo = listTodos(200).find((t) => t.id === id && t.state === "open");
  if (!todo) return;
  startWatchForTodo({ id: todo.id, what: todo.what, dueAt: todo.dueAt, originNote: todo.originNote });
  broadcastTodos();
}

export async function onStopRoutine(_socket: WebSocket, msg: ClientMsg<"stop_routine">) {
  stopRoutine(String(msg.payload?.id ?? ""));
  broadcastTodos();
}

export async function onStopNoticeSource(_socket: WebSocket, msg: ClientMsg<"stop_notice_source">) {
  if (msg.payload?.topic) stopNoticeTopic(String(msg.payload.topic));
  else stopNoticeSource(String(msg.payload?.url ?? ""));
  broadcastTodos();
}

export function broadcastTodos(): void { broadcast(view()); }

export function onTaskDesk(socket: WebSocket,msg: ClientMsg<"task_desk">) {
  const p=msg.payload;
  if(!p || typeof p.request!=="string") return;
  try {
    if(!localSocket(socket)) throw new Error("请使用本机控制台打开任务工作台");
    send(socket,{type:"task_desk_state",payload:deskResponse(p)});
    if(p.resume) broadcastTodos();
    if(p.revise || p.resume) void tickQuests().catch(e=>console.warn("[任务改稿]",e));
  } catch(e) { send(socket,{type:"task_desk_state",payload:{request:p.request,id:p.id,error:e instanceof Error?e.message:"无法读取任务"}}); }
}
export async function onQuestAction(socket: WebSocket, msg: ClientMsg<"quest_action">) {
  if (!localSocket(socket) || !msg.payload) return;
  const p = msg.payload;
  try {
    if (p.action === "budget") setQuestBudget(p.yuan);
    if (p.action === "retry") retryQuest(p.id);
    if (p.action === "text" && typeof p.text === "string") await submitQuestText(p.ask,p.text);
    if (p.action === "file") await submitQuestFile(p.ask,p.name,p.base64);
    send(socket,view());
  } catch(e) { send(socket,{type:"system",payload:{text:"任务栏：" + (e instanceof Error ? e.message : String(e))}}); }
}

export async function onReviewTodoMail(socket: WebSocket, msg: ClientMsg<"review_todo_mail">) {
  if (!localSocket(socket)) return;
  mailProgress()?.review(Number(msg.payload?.todoId), String(msg.payload?.messageId ?? ""));
  broadcastTodos();
}

const offersMsg = () => ({ type: "meeting_offers" as const, payload: { offers: offersView() } });
export function broadcastOffers(): void { broadcast(offersMsg()); }
export async function onGetMeetingOffers(socket: WebSocket, _msg: ClientMsg<"get_meeting_offers">) {
  try { sweepResolvedOffers(); } catch {  }
  send(socket, offersMsg());
}

const eventOffersMsg = () => ({
  type: "event_offers" as const,
  payload: { items: openEventOffers().map((o) => ({ id: o.id, from: o.from, ask: o.ask, task: o.task, why: o.why, at: new Date(o.at).toISOString() })) },
});
export function broadcastEventOffers(): void { broadcast(eventOffersMsg()); }

const repliesMsg = () => ({ type: "reply_suggestions" as const, payload: { items: replySuggestions() } });
export function broadcastReplies(): void { broadcast(repliesMsg()); }
export async function onGetReplySuggestions(socket: WebSocket, _msg: ClientMsg<"get_reply_suggestions">) { send(socket, repliesMsg()); }
export async function onDismissReply(_socket: WebSocket, msg: ClientMsg<"dismiss_reply">) {
  if (dismissReply(String(msg.payload?.id ?? ""))) console.log("[回复推荐] 控制台上点了「不用回」");
  broadcastReplies();
}
export async function onGetEventOffers(socket: WebSocket, _msg: ClientMsg<"get_event_offers">) { send(socket, eventOffersMsg()); }

const preparedMsg = () => ({ type: "prepared_answers" as const, payload: { items: preparedAnswers() } });
export function broadcastPrepared(): void { broadcast(preparedMsg()); }
export async function onGetPreparedAnswers(socket: WebSocket, _msg: ClientMsg<"get_prepared_answers">) { send(socket, preparedMsg()); }
export async function onDismissPrepared(_socket: WebSocket, msg: ClientMsg<"dismiss_prepared">) {
  dismissPrepared(String(msg.payload?.id ?? ""));
  broadcastPrepared();
}
export async function onAnswerMeetingOffer(_socket: WebSocket, msg: ClientMsg<"answer_meeting_offer">) {
  const picks = Array.isArray(msg.payload?.picks) ? msg.payload.picks.filter((p) => Number.isInteger(p?.i)) : [];
  const id = Number(msg.payload?.id);
  const ids = answerOffer(id, picks.map((p) => ({ i: p.i, title: typeof p.title === "string" ? p.title : undefined })), "console");
  clearPendingIf((p) => p.kind === "meetingOffer" && (p.offerId === id || !!p.more?.includes(id)));
  broadcastTodos();
  broadcastOffers();
  broadcastEventOffers();
  if (ids.length > 0) {
    void sweepOpenDuplicates().then((n) => { if (n > 0) broadcastTodos(); }).catch(() => {});
  }
}

export async function onGetTodos(socket: WebSocket, _msg: ClientMsg<"get_todos">) {
  send(socket, view());
}

export async function onAddTodo(socket: WebSocket, msg: ClientMsg<"add_todo">) {
  const { what, dueAt, leadMin } = msg.payload;
  addTodo({
    what,
    dueAt: dueAt || "",
    origin: "told",
    originNote: "主人在控制台上自己加的",
    ...(typeof leadMin === "number" ? { leadBy: "owner" as const } : {}),
    confidence: null,
    discharge: dueAt ? "at_time" : "on_say_done",
    leadMin,
  });
  broadcastTodos();
}

export async function onEditTodo(socket: WebSocket, msg: ClientMsg<"edit_todo">) {
  const { id, ...patch } = msg.payload;
  if (editTodo(id, patch)) {
    const updated = listTodos(200).find((t) => t.id === id);
    if (updated) syncWatchWithTodo(updated);
  }
  broadcastTodos();
}

export async function onCloseTodo(socket: WebSocket, msg: ClientMsg<"close_todo">) {
  const { id, state, why } = msg.payload;
  if (state === "done" && checkQuestChild(id)) { send(socket,{type:"system",payload:{text:"正在核验补料。也可以在任务栏选择文件或补充正文。"}}); return; }
  if (state === "dropped" || state === "invalid") {
    const existing = listTodos(200).find((t) => t.id === id);
    if (existing && existing.origin !== "told") {
      captureCorrectionSample({
        kind: "todo_false_positive",
        text: existing.what,
        detail: why || state,
        origin: existing.origin,
        confidence: existing.confidence,
        meta: { state },
      });
    }
  }
  closeTodo(id, state, why || "主人在控制台上关掉的");
  broadcastTodos();
}

export async function onReopenTodo(_socket: WebSocket, msg: ClientMsg<"reopen_todo">) {
  const id = Number(msg.payload?.id);
  if (reopenTodo(id)) {
    restoreQuest(id);
    reopenWatchForTodo(id);
    if (restoreRetiredOffersForTodo(id) > 0) broadcastEventOffers();
  }
  broadcastTodos();
}

export async function onRevertTodoRefinement(_socket: WebSocket, msg: ClientMsg<"revert_todo_refinement">) {
  const id = Number(msg.payload?.id);
  revertTodoRefinement(id);
  broadcastTodos();
}
