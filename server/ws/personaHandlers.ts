import { WebSocket } from "ws";
import { styleView } from "../consoleViews";
import { countStyleAnchors, removeStyleSample, setStyleAnchor } from "../memory";
import { deletePersonaCard, listPersonaCards, savePersonaCard } from "../persona";
import { broadcast, type ClientMsg, send } from "./hub";
export async function onGetPersonaCards(socket: WebSocket, msg: ClientMsg<"get_persona_cards">) { send(socket, { type: "persona_cards", payload: listPersonaCards() }); return; }
export async function onSavePersonaCard(socket: WebSocket, msg: ClientMsg<"save_persona_card">) { broadcast({ type: "persona_cards", payload: savePersonaCard(msg.payload.card) }); return; }
export async function onDeletePersonaCard(socket: WebSocket, msg: ClientMsg<"delete_persona_card">) { broadcast({ type: "persona_cards", payload: deletePersonaCard(msg.payload.id) }); return; }
export async function onGetStyleSamples(socket: WebSocket, msg: ClientMsg<"get_style_samples">) { send(socket, { type: "style_samples", payload: styleView() }); return; }
export async function onSetStyleAnchor(socket: WebSocket, msg: ClientMsg<"set_style_anchor">) {
  const id = Number(msg.payload?.id ?? 0);
  const on = msg.payload?.on === true;
  if (id) {
    setStyleAnchor(id, on);
    console.log(`[语气] 主人${on ? "钉了一条锚位" : "取消了一条锚位"}（#${id}）→ 现在有 ${countStyleAnchors()} 条`);
  }
  broadcast({ type: "style_samples", payload: styleView() });
  return;
}
export async function onDeleteStyleSample(socket: WebSocket, msg: ClientMsg<"delete_style_sample">) {
  const id = Number(msg.payload?.id ?? 0);
  if (id) { removeStyleSample(id); console.log(`[语气] 主人从镜子里删了一条（#${id}）`); }
  broadcast({ type: "style_samples", payload: styleView() });
  return;
}
