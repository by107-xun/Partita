import type { WebSocket } from "ws";
import { asrPartial } from "../asr-stream";
import { selfGistIsBacked } from "../factLedger";
import { CHAT_MODEL, dchat } from "../llm";
import { readRoomPresence } from "../perception/roomPresence";
import { entryAt } from "../schedule/logic";
import { currentTermStart, timetable } from "../schedule/store";
import { casualCallNow, inMeetingNow } from "../screenrec/recorder";
import { latestKnownPhoneFix } from "../whereNow";
import { resolveSemanticPlace } from "../whereSemantic";
import { resolveAmbientVoiceMode } from "../voice/ambientPolicy";
import {
  getInterruptPolicy,
  matchesInterruptStopWord,
  resolveInterruptReaction,
  shouldAllowMidSentenceInterject,
} from "../voice/interruptPolicy";
import { recordBehaviorTransientEvent } from "../runtime/behavior/BehaviorRuntime";
import type { RuntimeEventSource } from "../runtime/events/RuntimeEvent";
import { RUNTIME_STATE_EVENT_TYPES, type RuntimeStateEventPayloadMap, type RuntimeStateEventType } from "../runtime/events/RuntimeStateEvent";
import type { ConversationRuntime } from "../runtime/state/ConversationRuntime";
import { send } from "../ws/hub";
import type { ChatBox, IdentBox, ThreadBox, VoiceBox } from "./boxes";
import type { makeSpeak } from "./speak";

export function makeInterrupt(ctx: { socket: WebSocket; voice: VoiceBox; chat: ChatBox; thread: ThreadBox; ident: IdentBox; enqueueTTS: ReturnType<typeof makeSpeak>["enqueueTTS"]; workBusy: () => boolean; applyRuntimeStateEvent: <TType extends RuntimeStateEventType>(runtime: ConversationRuntime, type: TType, payload: RuntimeStateEventPayloadMap[TType], source: RuntimeEventSource, nowMs: number) => boolean; observeBehavior: (runtime: ConversationRuntime, trigger: string, nowMs?: number) => void; dispatchBehaviorTakeover: (runtime: ConversationRuntime, trigger: string, nowMs?: number) => void }) {
  const { socket, voice, chat, thread, ident, enqueueTTS, workBusy, applyRuntimeStateEvent, observeBehavior, dispatchBehaviorTakeover } = ctx;

  function transitionRuntimeState<TType extends RuntimeStateEventType>(
    runtime: ConversationRuntime,
    type: TType,
    payload: RuntimeStateEventPayloadMap[TType],
    trigger: string,
    source: RuntimeEventSource,
    nowMs = Date.now(),
  ): void {
    runtime.state = { ...runtime.state, identity: ident.runtimeIdentity };
    applyRuntimeStateEvent(runtime, type, payload, source, nowMs);
    observeBehavior(runtime, trigger, nowMs);
  }

  function currentAmbientState(nowMs = Date.now()) {
    const room = readRoomPresence(nowMs);
    const fix = latestKnownPhoneFix();
    const sem = fix ? resolveSemanticPlace(fix) : null;
    return {
      room,
      ambient: resolveAmbientVoiceMode({
        inFormalMeeting: inMeetingNow() && !casualCallNow(),
        inScheduledClass: Boolean(entryAt(timetable(), nowMs, 5, currentTermStart())),
        placeCategory: sem?.category ?? null,
        placeLabel: sem?.label || fix?.place || "",
        groupMode: voice.groupMode,
        othersPresent: room.othersPresent,
        cameraOthersPresent: room.cameraOthersPresent,
      }),
    };
  }

  function bargeInIfReplying(heard = "", explicit = false) {
    if (!chat.replying && !chat.audioPlaying && voice.ttsPending <= 0) return;
    if (chat.mutedGen === chat.genId && !chat.audioPlaying && voice.ttsPending <= 0) return;
    const policy = getInterruptPolicy();
    if (!explicit && chat.replyMustFinish && !matchesInterruptStopWord(heard, policy.customStopWords)) {
      voice.bargeBaseLen = voice.asrStream ? asrPartial(voice.asrStream).trim().length : 0;
      if (mustFinishLoggedGen !== chat.genId) { mustFinishLoggedGen = chat.genId; console.log(`[打断] 它这句在答你的问题，先说完（明确说「停 / 别说了」才停）${heard ? `：${heard.slice(0, 20)}` : ""}`); }
      return;
    }
    const nowMs = Date.now();
    const { ambient } = currentAmbientState(nowMs);
    const reaction = resolveInterruptReaction({
      style: policy.style,
      isQuietContext: ambient.isQuietContext,
      explicit,
      heard,
    });
    console.log(`[打断] 检测到主人/访客插话 → 停掉声音（文字照常出完，反馈档=${reaction.style}${reaction.bubbleText ? `，气泡="${reaction.bubbleText}"` : ""}）`);
    chat.mutedGen = chat.genId;
    chat.audioPlaying = false;
    voice.ttsCarry = "";
    voice.streamAbort?.abort();
    send(socket, reaction.bubbleText
      ? { type: "stop_audio", payload: { bubble: reaction.bubbleText, style: reaction.style } }
      : { type: "stop_audio" });
    transitionRuntimeState(
      thread.conversationRuntime,
      RUNTIME_STATE_EVENT_TYPES.conversationInterrupted,
      { userId: ident.runtimeIdentity.userId },
      "full_duplex_interrupted",
      { kind: "voice", deviceId: ident.runtimeIdentity.deviceId },
      nowMs,
    );
    recordBehaviorTransientEvent(thread.conversationRuntime, {
      type: "conversation.interrupt",
      source: { kind: "voice", deviceId: ident.runtimeIdentity.deviceId },
      capturedAt: nowMs,
      payload: { emotion: reaction.emotion, semanticAction: reaction.semanticAction, intensity: reaction.intensity },
    }, { receivedAt: nowMs });
    dispatchBehaviorTakeover(thread.conversationRuntime, "full_duplex_interrupt_accent", nowMs);
    voice.bargeBaseLen = voice.asrStream ? asrPartial(voice.asrStream).trim().length : 0;
  }
  let mustFinishLoggedGen = -1;

  async function maybeInterject() {
    if (voice.interjecting) return;
    const { room, ambient } = currentAmbientState();
    if (!shouldAllowMidSentenceInterject({
      ambientMode: ambient.mode,
      isQuietContext: ambient.isQuietContext,
      othersPresent: room.othersPresent || room.cameraOthersPresent,
      groupMode: voice.groupMode,
    })) {
      return;
    }
    const partial = asrPartial(voice.asrStream).trim();
    if (Date.now() - voice.interjectTime < 1800000) return;
    if (partial.length < 8 || partial.length - voice.lastJudgedLen < 10 && voice.lastJudgedLen > 0) return;
    voice.lastJudgedLen = partial.length; voice.interjecting = true;
    try {
      const r = await dchat({
        model: CHAT_MODEL, temperature: 0.6, max_tokens: 24,
        messages: [
          { role: "system", content: `用户话说到一半。如果你有【真实的即时反应】——不同意他的观点、想调侃吐槽、惊讶、纠正错误——就插一句话；只是平平无奇的内容、没什么可说的，输出 PASS。
插话要求：超短口语(3~12字)、像朋友脱口而出、按当下内容现编、别用固定套话。只输出插话或 PASS。` },
          { role: "user", content: `用户正在说(还没说完)：${partial}` },
        ],
      });
      const line = (r.choices[0]?.message?.content ?? "").trim();
      if (!line || /PASS/i.test(line)) console.log(`[插嘴] 判了一次→不插（你说到: ${partial.slice(0, 20)}…）`);
      if (line && !/PASS/i.test(line) && !selfGistIsBacked(line, workBusy())) {
        console.log(`[插嘴·对账] 这句声称做完了什么，可账上一件真动过的事都没有 → 不说：${line}`);
        voice.interjecting = false;
        return;
      }
      if (line && !/PASS/i.test(line) && line.length <= 14 && (chat.replying === false)) {
        console.log("[插嘴] 它忍不住了：", line, "（你说到:", partial, "）");
        voice.interjectTime = Date.now();
        voice.lastJudgedLen = 9999;
        send(socket, { type: "system", payload: { text: `🗣️ ${line}` } });
        enqueueTTS(line, false);
        thread.conversationRuntime.history.push({ role: "system", content: `（刚才用户说话时，你已经出声插了一句："${line}"，用户【已经听到了】。所以你的正式回复【禁止再写出这句话或相近的话】——直接从它的下一句开始说，就像接着自己刚说完的话往下讲。）` });
      }
    } catch {  }
    voice.interjecting = false;
  }

  return { transitionRuntimeState, bargeInIfReplying, maybeInterject };
}
