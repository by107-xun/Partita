import type { WebSocket } from "ws";
import { attachArchiveSticker } from "../consoleActions";
import { buildWeatherRichBubble } from "../devices/richBubble";
import { SPEND, getEnergy, spendEnergy } from "../energy";
import { judgeChat } from "../llm";
import { getMood, moodDeltaFromMix, nudgeMood } from "../mood";
import { penalizeIfHurt } from "../relationship";
import { recordBehaviorTransientEvent } from "../runtime/behavior/BehaviorRuntime";
import type { ConversationRuntime } from "../runtime/state/ConversationRuntime";
import { avatarAct } from "../state/avatarAct";
import { getCachedWeather } from "../weather";
import { stickerForReply } from "../wechat/stickers";
import { broadcast, send } from "../ws/hub";
import type { ChatBox, IdentBox } from "./boxes";
import type { ActionDecisionLog } from "./chatContextHelpers";

export interface StickerSlotState {
  archivedId: number;
  pending: { file: string; meaning?: string } | null;
}

export async function applyPostReplyExpressionAndEffects(params: {
  socket: WebSocket;
  chat: ChatBox;
  ident: IdentBox;
  runtime: ConversationRuntime;
  myGen: number;
  full: string;
  proactive: boolean;
  userText: string;
  stickerSlot: StickerSlotState;
  judgeEmotionMix: (text: string, actions?: { name: string; triggers?: string[] }[]) => Promise<{ mix: Record<string, number>; dominant: string; action?: string }>;
  dispatchBehaviorTakeover: (runtime: ConversationRuntime, trigger: string, nowMs?: number) => void;
  actionCooldownMs: () => number;
  pushActionLog: (log: Omit<ActionDecisionLog, "id" | "at">) => void;
}): Promise<string> {
  const {
    socket, chat, ident, runtime, myGen, full, proactive, userText,
    stickerSlot, judgeEmotionMix, dispatchBehaviorTakeover, actionCooldownMs, pushActionLog,
  } = params;

  const { mix, dominant, action } = full.trim()
    ? await judgeEmotionMix(full, avatarAct.currentPickActions)
    : { mix: {} as Record<string, number>, dominant: "", action: undefined as string | undefined };

  if (myGen === chat.genId && full.trim()) {
    const intensity = Math.max(...Object.values(mix));
    console.log(`[表情] 神情配比：`, mix);
    send(socket, { type: "emotion", payload: { emotion: dominant, intensity, mix } });

    if (!proactive && /(?:天气|气温|多少度|下雨|带伞|冷不冷|热不热|穿什么)/.test(userText)) {
      const wSnap = getCachedWeather();
      if (wSnap) {
        send(socket, {
          type: "idle_thought",
          payload: { text: full.slice(0, 120), emotion: dominant || "neutral", rich: buildWeatherRichBubble(wSnap, full) },
        });
      }
    }

    void stickerForReply(judgeChat, { emotion: dominant, reply: full, said: proactive ? "" : userText })
      .then((st) => {
        if (!st) return;
        send(socket, { type: "pet_sticker", payload: { dataUrl: st.dataUrl, file: st.file, meaning: st.meaning } });
        if (stickerSlot.archivedId > 0) attachArchiveSticker(stickerSlot.archivedId, st.file, st.meaning);
        else stickerSlot.pending = { file: st.file, meaning: st.meaning };
        console.log(`[表情] 配了一张：${st.meaning}`);
      })
      .catch(() => {  });

    const accentAt = Date.now();
    recordBehaviorTransientEvent(runtime, {
      type: "reply.accent",
      source: { kind: "system", deviceId: ident.runtimeIdentity.deviceId },
      capturedAt: accentAt,
      payload: { emotion: dominant, intensity },
    }, { receivedAt: accentAt });
    dispatchBehaviorTakeover(runtime, "reply_accent", accentAt);
    nudgeMood(moodDeltaFromMix(mix));
    broadcast({ type: "mood", payload: { value: getMood() } });
    spendEnergy(SPEND.chatBurst, "对话");
    broadcast({ type: "energy", payload: { value: getEnergy() } });
    penalizeIfHurt(getMood());

    const cooldownMs = actionCooldownMs();
    if (action) {
      const elapsed = Date.now() - avatarAct.lastActionAt;
      if (elapsed > cooldownMs) {
        avatarAct.lastActionAt = Date.now();
        console.log(`[动作] 主动挑动作：${action}`);
        send(socket, { type: "action", payload: { name: action } });
        pushActionLog({
          text: full.slice(0, 240), emotion: dominant, mix, action,
          accepted: true, reason: "sent", cooldownSec: Math.round(cooldownMs / 1000),
          poolSize: avatarAct.currentPickActions.length,
        });
      } else {
        const left = Math.max(0, Math.round((cooldownMs - elapsed) / 1000));
        console.log(`[动作] 挑了「${action}」但冷却中(剩 ${left}s)→跳过`);
        pushActionLog({
          text: full.slice(0, 240), emotion: dominant, mix, action,
          accepted: false, reason: "cooldown", cooldownLeftSec: left,
          cooldownSec: Math.round(cooldownMs / 1000), poolSize: avatarAct.currentPickActions.length,
        });
      }
    } else {
      pushActionLog({
        text: full.slice(0, 240), emotion: dominant, mix,
        accepted: false, reason: "none", cooldownSec: Math.round(cooldownMs / 1000),
        poolSize: avatarAct.currentPickActions.length,
      });
    }
  }

  return dominant;
}
