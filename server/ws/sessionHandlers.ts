import { WebSocket } from "ws";
import { redoSession, sessionNotesOn, sessionsView, setSessionCourse } from "../sessions/run";
import { deleteSession, onSessionsChanged, readSessionText, sessionById } from "../sessions/store";
import { broadcast, type ClientMsg, send } from "./hub";

const view = () => ({ type: "sessions_list" as const, payload: { ...sessionsView(), on: sessionNotesOn() } });

export function wireSessionBroadcast(): void { onSessionsChanged(() => broadcast(view())); }

export async function onGetSessions(socket: WebSocket, _msg: ClientMsg<"get_sessions">) {
  send(socket, view());
}

export async function onGetSessionText(socket: WebSocket, msg: ClientMsg<"get_session_text">) {
  const id = String(msg.payload?.id ?? "");
  const session = sessionById(id);
  const evidenceOnly = msg.payload.evidenceOnly === true;
  send(socket, { type: "session_text", payload: { id, evidenceOnly, text: session && !evidenceOnly ? readSessionText(id) : "", outlineEvidence: session?.summary?.outlineEvidence } });
}

export async function onSetSessionCourse(_socket: WebSocket, msg: ClientMsg<"set_session_course">) {
  setSessionCourse(String(msg.payload?.id ?? ""), String(msg.payload?.course ?? ""));
}

export async function onDeleteSession(_socket: WebSocket, msg: ClientMsg<"delete_session">) {
  deleteSession(String(msg.payload?.id ?? ""));
}

export async function onRedoSession(socket: WebSocket, msg: ClientMsg<"redo_session">) {
  const r = await redoSession(String(msg.payload?.id ?? ""));
  if (!r) send(socket, { type: "system", payload: { text: "这一场的全文已经不在了（过了 90 天或删掉了），没法重新总结" } });
}
