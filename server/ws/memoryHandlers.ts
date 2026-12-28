import { WebSocket } from "ws";
import { addOrUpdateRule, getEpisodeById, listRules, listStarField, relatedEpisodes, removeRule, updateFact, updateRule } from "../memory";
import { embedRule } from "../memoryVec";
import { broadcastEpisodes, broadcastMemory, broadcastRules, episodesForClient, factsForClient, type ClientMsg, send } from "./hub";

export async function onGetMemory(socket: WebSocket, _msg: ClientMsg<"get_memory">) {
  send(socket, { type: "memory_list", payload: { facts: factsForClient() } });
  return;
}
export async function onEditMemory(socket: WebSocket, msg: ClientMsg<"edit_memory">) {
  updateFact(msg.payload.id, msg.payload.content, msg.payload.category || "其他");
  console.log("[记忆] 记忆本修改 #", msg.payload.id);
  broadcastMemory();
  return;
}

export async function onGetEpisodes(socket: WebSocket, _msg: ClientMsg<"get_episodes">) {
  send(socket, { type: "episode_list", payload: { episodes: episodesForClient() } });
  return;
}
export async function onGetStarField(socket: WebSocket, msg: ClientMsg<"get_star_field">) {
  const stars = listStarField();
  send(socket, { type: "star_field", payload: { total: stars.length, stars } });
  return;
}
export async function onGetEpisodeBrief(socket: WebSocket, msg: ClientMsg<"get_episode_brief">) {
  send(socket, { type: "episode_brief", payload: { episode: getEpisodeById(msg.payload.id) } });
  return;
}
export async function onGetRelatedStars(socket: WebSocket, msg: ClientMsg<"get_related_stars">) {
  send(socket, { type: "related_stars", payload: { id: msg.payload.id, related: relatedEpisodes(msg.payload.id) } });
  return;
}
export async function onGetRules(socket: WebSocket, msg: ClientMsg<"get_rules">) { send(socket, { type: "rule_list", payload: { rules: listRules() } }); return; }
export async function onAddRule(socket: WebSocket, msg: ClientMsg<"add_rule">) {
  const rule = addOrUpdateRule(msg.payload.topic, msg.payload.content, msg.payload.source || "manual", { scope: msg.payload.scope });
  embedRule(rule);
  broadcastRules();
  return;
}
export async function onEditRule(socket: WebSocket, msg: ClientMsg<"edit_rule">) {
  const rule = updateRule(msg.payload.id, msg.payload.topic, msg.payload.content, msg.payload.source || "manual", msg.payload.scope);
  embedRule(rule);
  broadcastRules();
  return;
}
export async function onDeleteRule(socket: WebSocket, msg: ClientMsg<"delete_rule">) {
  removeRule(msg.payload.id);
  broadcastRules();
  return;
}
