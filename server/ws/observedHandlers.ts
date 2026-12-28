import type { WebSocket } from "ws";
import { removeEpisode } from "../memory";
import { CHANNELS } from "../observed/channels";
import { correctObserved, deleteObservedItem, listObserved, observedHistory } from "../observed/store";
import { listReactions } from "../proactiveReactions";
import { broadcast, broadcastEpisodes, type ClientMsg, send } from "./hub";

function listMsg() {
  return {
    type: "observed_list" as const,
    payload: {
      items: listObserved({ limit: 300 }).map((it) => ({
        id: it.id, channel: it.channel, channelLabel: CHANNELS[it.channel]?.label ?? it.channel,
        statement: it.statement, confidence: it.confidence, status: it.status,
        sourceLabel: it.sourceLabel, doing: it.doing, at: new Date(it.fromMs).toISOString(),
        related: it.episodeId !== null, history: observedHistory(it.id),
      })),
    },
  };
}

export async function onGetProactiveReactions(socket: WebSocket, _msg: ClientMsg<"get_proactive_reactions">) {
  send(socket, {
    type: "proactive_reactions",
    payload: { items: listReactions(100).map((r) => ({ at: new Date(r.at).toISOString(), said: r.said, activity: r.activity, focus: r.focus, ...(r.topic ? { topic: r.topic } : {}), outcome: r.outcome, ...(r.reply ? { reply: r.reply } : {}) })) },
  });
}

export async function onGetObserved(socket: WebSocket, _msg: ClientMsg<"get_observed">) {
  send(socket, listMsg());
}

export async function onReviseObserved(_socket: WebSocket, msg: ClientMsg<"revise_observed">) {
  const id = String(msg.payload?.id ?? "");
  if (!id) return;
  if (msg.payload.action === "delete") {
    const ep = deleteObservedItem(id);
    if (ep !== null) { removeEpisode(ep); broadcastEpisodes(); }
  } else if (msg.payload.action === "wrong") {
    const ep = correctObserved(id, "（在控制台标了不对）", false)?.episodeId;
    if (ep != null) { removeEpisode(ep); broadcastEpisodes(); }
  }
  broadcast(listMsg());
}
