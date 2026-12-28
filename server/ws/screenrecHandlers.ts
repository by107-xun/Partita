import { WebSocket } from "ws";
import { recentScreenrecLines, screenrecStatus, setScreenrec } from "../screenrec/recorder";
import { deleteScreenrecNote, extractorBlocked, screenrecNotesView } from "../screenrec/extract";
import { broadcast, broadcastEpisodes, type ClientMsg, send } from "./hub";

export async function onGetScreenrec(socket: WebSocket, _msg: ClientMsg<"get_screenrec">) {
  send(socket, { type: "screenrec_status", payload: screenrecStatus() });
}

export async function onSetScreenrec(socket: WebSocket, msg: ClientMsg<"set_screenrec">) {
  const p = msg.payload ?? {};
  const error = setScreenrec({
    enabled: typeof p.enabled === "boolean" ? p.enabled : undefined,
    dir: p.dir === null || typeof p.dir === "string" ? p.dir : undefined,
    sensitive: Array.isArray(p.sensitive) ? p.sensitive : undefined,
  });
  if (error) { send(socket, { type: "screenrec_status", payload: { ...screenrecStatus(), error } }); return; }
  broadcast({ type: "screenrec_status", payload: screenrecStatus() });
}

export async function onGetScreenrecLines(socket: WebSocket, _msg: ClientMsg<"get_screenrec_lines">) {
  send(socket, { type: "screenrec_lines", payload: { lines: recentScreenrecLines() } });
}

const notesMsg = () => ({ type: "screenrec_notes" as const, payload: { notes: screenrecNotesView(), extractor: extractorBlocked() } });

export async function onGetScreenrecNotes(socket: WebSocket, _msg: ClientMsg<"get_screenrec_notes">) {
  send(socket, notesMsg());
}

export async function onDeleteScreenrecNote(socket: WebSocket, msg: ClientMsg<"delete_screenrec_note">) {
  if (deleteScreenrecNote(String(msg.payload?.id ?? ""))) broadcastEpisodes();
  send(socket, notesMsg());
}
