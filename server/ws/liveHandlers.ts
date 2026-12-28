import type { WebSocket } from "ws";
import { liveView, setLiveByOwner } from "../live/run";
import { type ClientMsg, send } from "./hub";

export async function onGetLive(socket: WebSocket, _msg: ClientMsg<"get_live">) {
  send(socket, { type: "live_state", payload: liveView() });
}

export async function onSetLive(_socket: WebSocket, msg: ClientMsg<"set_live">) {
  setLiveByOwner(msg.payload?.on === true, "在控制台上");
}
