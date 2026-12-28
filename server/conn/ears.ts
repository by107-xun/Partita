import { gameNameMatches, nameMatches } from "../heardText";
import { type GroupReply, decideGroupReply } from "../judge/listenJudge";
import { judgeChatFor } from "../llm";
import { classifyNameCall } from "../voice/ambientPolicy";
import type { ChatBox, VoiceBox } from "./boxes";
import { ownerAliases } from "../ownerAliases";

export const GUEST_TIMEOUT = 90000;
export const EARS_KEEPALIVE = 60000;

export function makeEars(ctx: { voice: VoiceBox; chat: ChatBox; onRoomChange?: () => void }) {
  const { voice, chat, onRoomChange } = ctx;

  function startOpenEars() {
    voice.openEarsUntil = Date.now() + EARS_KEEPALIVE;
    voice.earsBuffer = [];
    if (voice.earsIdleTimer) { clearTimeout(voice.earsIdleTimer); voice.earsIdleTimer = null; }
  }
  function calledName(text: string, gameQuiet = false): boolean {
    return (gameQuiet ? gameNameMatches : nameMatches)(text, chat.currentName.trim(), ownerAliases().map((a) => a.alias));
  }
  function pruneGuests() {
    const now = Date.now();
    const before = voice.guests.length;
    voice.guests = voice.guests.filter((g) => now - g.lastActive < GUEST_TIMEOUT);
    if (voice.guests.length !== before) console.log("[声纹] 访客超时踢出，当前访客数", voice.guests.length);
    const sBefore = voice.strangers.length;
    voice.strangers = voice.strangers.filter((s) => now - s.lastActive < GUEST_TIMEOUT);
    if (voice.strangers.length !== sBefore) console.log("[声纹] 某人超时踢出，当前", voice.strangers.length);
    const inGroup = voice.guests.length > 0 || voice.strangers.length > 0;
    if (inGroup !== voice.groupMode) { voice.groupMode = inGroup; console.log("[群聊]", voice.groupMode ? "进入群聊模式" : "全员散场，退出群聊模式"); }
    onRoomChange?.();
  }

  async function groupDecide(text: string, who: string, gameQuiet = false): Promise<GroupReply> {
    const rawHit = calledName(text, gameQuiet);
    const kind = classifyNameCall({ text, petName: chat.currentName, rawNameMatched: rawHit, othersAround: true });
    if (kind === "direct_call") return "RESPOND";
    return decideGroupReply(judgeChatFor(true), { name: chat.currentName, recentTurns: voice.recentTurns, who, text });
  }

  return { calledName, groupDecide, pruneGuests, startOpenEars };
}
