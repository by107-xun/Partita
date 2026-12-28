import { WebSocket } from "ws";
import { polishHeard } from "../asr";
import { asrReset, newAsrStream, recognizeWhole, streamReady } from "../asr-stream";
import { looksGarbled } from "../heardText";
import { recordBehaviorTransientEvent } from "../runtime/behavior/BehaviorRuntime";
import { RUNTIME_STATE_EVENT_TYPES } from "../runtime/events/RuntimeStateEvent";
import { embed, saveOwner } from "../speaker";
import { notePetDialogueLine } from "../phone/mic";
import { sovitsWarmup } from "../tts";
import { type ClientMsg, send } from "../ws/hub";
import type { ChatBox, IdentBox, ThreadBox, VoiceBox } from "./boxes";
import type { makeChat } from "./chat";
import type { makeInterrupt } from "./interrupt";
import type { makeVoiceIn } from "./voiceIn";
import type { ConversationRuntime } from "../runtime/state/ConversationRuntime";
import type { OngoingProvider } from "../runtime/state/OngoingProvider";

export function makeVoiceMsgs(ctx: { socket: WebSocket; voice: VoiceBox; chat: ChatBox; thread: ThreadBox; ident: IdentBox; processUtterance: ReturnType<typeof makeVoiceIn>["processUtterance"]; transitionRuntimeState: ReturnType<typeof makeInterrupt>["transitionRuntimeState"]; queueUserText: ReturnType<typeof makeChat>["queueUserText"]; replaceConversationOngoing: (runtime: ConversationRuntime, key: string, label: string, target: string, source: string, nowMs: number) => void; voiceConversationOngoingKey: (runtime: ConversationRuntime) => string; dispatchBehaviorTakeover: (runtime: ConversationRuntime, trigger: string, nowMs?: number) => void; ongoingProvider: OngoingProvider }) {
  const { socket, voice, chat, thread, ident, processUtterance, transitionRuntimeState, queueUserText, replaceConversationOngoing, voiceConversationOngoingKey, dispatchBehaviorTakeover, ongoingProvider } = ctx;

  async function onSetListen(msg: ClientMsg<"set_listen">) {
    voice.listening = msg.payload.on;
    if (voice.listening) {
      if (!voice.asrStream) voice.asrStream = newAsrStream(); else asrReset(voice.asrStream);
      voice.uttBuf = []; voice.uttLen = 0; voice.bargeRem = new Float32Array(0);
    } else {
      voice.uttBuf = []; voice.uttLen = 0; voice.bargeRem = new Float32Array(0);
      voice.heldSpeech = null;
    }
    console.log("[耳朵] 一直听：", voice.listening ? "开" : "关");
    return;
  }
  async function onEnrollEnd(msg: ClientMsg<"enroll_end">) {
    voice.enrolling = false;
    let total = 0; for (const a of voice.audioBuf) total += a.length;
    const f = new Float32Array(total);
    let off = 0; for (const a of voice.audioBuf) { for (let i = 0; i < a.length; i++) f[off + i] = a[i] / 32768; off += a.length; }
    voice.audioBuf = [];
    if (total < 16000 * 1.5) { send(socket, { type: "system", payload: { text: "录得太短，按住多说几秒（约5秒）再松" } }); return; }
    const ev = embed(f);
    if (!ev) { send(socket, { type: "system", payload: { text: "声纹录入失败，再试一次" } }); return; }
    voice.ownerEmb = ev; saveOwner(ev);
    send(socket, { type: "owner_status", payload: { enrolled: true } });
    send(socket, { type: "system", payload: { text: "声纹录好啦，开了\"只听我\"就只回应你 🔑" } });
    console.log("[声纹] 主人声纹已录入");
    return;
  }

  async function onSpeechStart(msg: ClientMsg<"speech_start">) {
    const interrupted = chat.replying || chat.audioPlaying;
    voice.pendingInterrupt = chat.replying;
    if (interrupted) { chat.mutedGen = chat.genId; chat.audioPlaying = false; }
    voice.talking = true;
    voice.audioBuf = [];
    voice.ttsCarry = "";
    sovitsWarmup();
    const nowMs = Date.now();
    replaceConversationOngoing(
      thread.conversationRuntime,
      voiceConversationOngoingKey(thread.conversationRuntime),
      "听取用户发言",
      ident.runtimeIdentity.userId,
      "voice_input",
      nowMs,
    );
    transitionRuntimeState(
      thread.conversationRuntime,
      RUNTIME_STATE_EVENT_TYPES.userSpeechStarted,
      { userId: ident.runtimeIdentity.userId },
      "user_speech_started",
      { kind: "voice", deviceId: ident.runtimeIdentity.deviceId },
      nowMs,
    );
    if (interrupted) {
      recordBehaviorTransientEvent(thread.conversationRuntime, {
        type: "conversation.interrupt",
        source: { kind: "voice", deviceId: ident.runtimeIdentity.deviceId },
        capturedAt: nowMs,
        payload: { emotion: "surprised", semanticAction: "look_at_user", intensity: 0.75 },
      }, { receivedAt: nowMs });
      dispatchBehaviorTakeover(thread.conversationRuntime, "speech_interrupt_accent", nowMs);
    }
    return;
  }

  async function onSpeechEnd(msg: ClientMsg<"speech_end">) {
    voice.talking = false;
    const speechEndedAt = Date.now();
    transitionRuntimeState(
      thread.conversationRuntime,
      RUNTIME_STATE_EVENT_TYPES.userSpeechEnded,
      {},
      "user_speech_ended",
      { kind: "voice", deviceId: ident.runtimeIdentity.deviceId },
      speechEndedAt,
    );
    if (!streamReady()) {
      voice.audioBuf = [];
      send(socket, { type: "system", payload: { text: "语音识别没就绪（模型没加载）" } });
      const nowMs = Date.now();
      ongoingProvider.remove(thread.conversationRuntime.key, voiceConversationOngoingKey(thread.conversationRuntime));
      transitionRuntimeState(
        thread.conversationRuntime,
        RUNTIME_STATE_EVENT_TYPES.speechRecognitionFailed,
        { reason: "unavailable" },
        "speech_recognition_unavailable",
        { kind: "voice", deviceId: ident.runtimeIdentity.deviceId },
        nowMs,
      );
      return;
    }
    let total = 0; for (const a of voice.audioBuf) total += a.length;
    const mergedF = new Float32Array(total);
    let off = 0; for (const a of voice.audioBuf) { for (let i = 0; i < a.length; i++) mergedF[off + i] = a[i] / 32768; off += a.length; }
    voice.audioBuf = [];
    if (total < 16000 * 0.25) {
      const nowMs = Date.now();
      ongoingProvider.remove(thread.conversationRuntime.key, voiceConversationOngoingKey(thread.conversationRuntime));
      transitionRuntimeState(
        thread.conversationRuntime,
        RUNTIME_STATE_EVENT_TYPES.speechRecognitionFailed,
        { reason: "too_short" },
        "speech_too_short",
        { kind: "voice", deviceId: ident.runtimeIdentity.deviceId },
        nowMs,
      );
      return;
    }
    let text = "";
    try { text = polishHeard(recognizeWhole(mergedF)); } catch (e) { console.error("[耳朵] 识别出错：", e); }
    if (!text || looksGarbled(text)) {
      if (text) console.log("[耳朵] 识别像乱码，丢弃：", text);
      send(socket, { type: "system", payload: { text: "没听清，再说一次？" } });
      const nowMs = Date.now();
      ongoingProvider.remove(thread.conversationRuntime.key, voiceConversationOngoingKey(thread.conversationRuntime));
      transitionRuntimeState(
        thread.conversationRuntime,
        RUNTIME_STATE_EVENT_TYPES.speechRecognitionFailed,
        { reason: "not_recognized" },
        "speech_not_recognized",
        { kind: "voice", deviceId: ident.runtimeIdentity.deviceId },
        nowMs,
      );
      return;
    }
    console.log("[耳朵] 识别：", text);
    try { notePetDialogueLine(text); } catch {  }
    send(socket, { type: "asr_text", payload: { text } });
    if (voice.pendingInterrupt) {
      thread.conversationRuntime.history.push({ role: "system", content: "（用户刚打断了你上一条回复，别复述，直接回应这条新消息。）" });
      voice.pendingInterrupt = false;
    }
    queueUserText(text, undefined, true);
    return;
  }

  async function onPlayingState(msg: ClientMsg<"playing_state">) {
    chat.audioPlaying = msg.payload.on;
    const nowMs = Date.now();
    if (chat.audioPlaying) voice.audioPlayStartAt = nowMs;
    console.log("[原生音频] 播音状态：", chat.audioPlaying ? "在放" : "停了");
    transitionRuntimeState(
      thread.conversationRuntime,
      RUNTIME_STATE_EVENT_TYPES.audioPlaybackChanged,
      { userId: ident.runtimeIdentity.userId, audioPlaying: chat.audioPlaying, talking: voice.talking, listening: voice.listening, replying: chat.replying },
      chat.audioPlaying ? "audio_playback_started" : "audio_playback_stopped",
      { kind: "avatar", deviceId: ident.runtimeIdentity.deviceId },
      nowMs,
    );
    return;
  }

  return { onSetListen, onEnrollEnd, onSpeechStart, onSpeechEnd, onPlayingState };
}
