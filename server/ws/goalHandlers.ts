import type { WebSocket } from "ws";
import { dismissOwnerGoal, ownerGoalsNow } from "../goals/ownerGoals";
import { closePetGoal, petGoalsNow } from "../goals/petGoals";
import { openTodos } from "../todos";
import { broadcast, type ClientMsg, send } from "./hub";

function listMsg() {
  const iso = (ms: number) => new Date(ms).toISOString();
  return {
    type: "owner_goals" as const,
    payload: {
      items: ownerGoalsNow(openTodos()).map((g) => ({
        id: g.id, statement: g.statement, source: g.source, evidence: g.evidence, confidence: g.confidence,
        firstSeen: iso(g.firstSeen), lastSeen: iso(g.lastSeen), ...(g.dueAt !== undefined ? { dueAt: iso(g.dueAt) } : {}),
      })),
      pet: petGoalsNow().map((g) => ({ id: g.id, statement: g.statement, source: g.source, evidence: g.evidence, at: iso(g.at) })),
    },
  };
}

export async function onGetOwnerGoals(socket: WebSocket, _msg: ClientMsg<"get_owner_goals">) {
  send(socket, listMsg());
}

export async function onClosePetGoal(_socket: WebSocket, msg: ClientMsg<"close_pet_goal">) {
  const id = String(msg.payload?.id ?? "");
  const how = msg.payload?.how === "done" ? "done" : "dropped";
  if (!/^(promise|curious):\d+$/.test(id)) return;
  closePetGoal(id, how);
  console.log(`[它的目标] 控制台标了「${how === "done" ? "办了" : "不用了"}」：${id}`);
  broadcast(listMsg());
}

export async function onDismissOwnerGoal(_socket: WebSocket, msg: ClientMsg<"dismiss_owner_goal">) {
  const id = String(msg.payload?.id ?? "");
  if (!dismissOwnerGoal(id)) return;
  console.log(`[目标] 控制台划掉一条（${id}）`);
  broadcast(listMsg());
}
