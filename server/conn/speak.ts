import type { WebSocket } from "ws";
import { personaConversationKey, saveConvo } from "../memory";
import { activePersonaId } from "../persona";
import { type EmotionKey, type SynthResult, type VoiceLock, VoiceLockBroken, getTtsConfig, sovitsStreamMode, sovitsSynthStream, ttsReady, ttsSynthesize } from "../tts";
import { OrderedTtsPipeline } from "../ttsPipeline";
import type { ConversationRuntime } from "../runtime/state/ConversationRuntime";
import { interjectionFor, stripForTTS, ttsEmotionHint } from "../ttsText";
import { send } from "../ws/hub";
import { phoneTalk, talkToPhone } from "../state/phoneTalk";
import type { ChatBox, ThreadBox, VoiceBox } from "./boxes";

export function makeSpeak(ctx: {
  socket: WebSocket;
  voice: VoiceBox;
  chat: ChatBox;
  thread: ThreadBox;
  ttsOverride?: (rawText: string, allowInterjection: boolean, emotion?: EmotionKey) => boolean;
  persistOverride?: (runtime: ConversationRuntime) => void;
}) {
  const { socket, voice, chat, thread, ttsOverride, persistOverride } = ctx;

  function persistConvo(runtime: ConversationRuntime = thread.conversationRuntime): void {
    if (persistOverride) {
      persistOverride(runtime);
      return;
    }
    try {
      const turns = runtime.history.slice(1)
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));
      saveConvo(turns, runtime.memSummary, personaConversationKey(runtime.conversationId, activePersonaId()));
    } catch (e: any) { console.warn("[对话持久化] 存盘失败（忽略）：", e?.message ?? e); }
  }
  let voiceLock: { gen: number; at: number; lock: VoiceLock & { broken?: boolean } } | null = null;
  function lockFor(gen: number): VoiceLock & { broken?: boolean } {
    const now = Date.now();
    if (!voiceLock || voiceLock.gen !== gen || now - voiceLock.at > 60_000) voiceLock = { gen, at: now, lock: { engine: null } };
    voiceLock.at = now;
    return voiceLock.lock;
  }
  const synthPipeline = new OrderedTtsPipeline<SynthResult>(2);

  function enqueuePiece(text: string, emotion: EmotionKey): void {
    voice.ttsPending++;
    const gen = chat.genId;
    const useSovitsStream = chat.clientCanStream && sovitsStreamMode() > 0 && !talkToPhone();

    if (useSovitsStream) {
      voice.ttsQueue = voice.ttsQueue.then(async () => {
        if (chat.mutedGen === gen) return;
        const lock = lockFor(gen);
        if (lock.broken) return;
        const sid = ++voice.streamSeq;
        voice.streamAbort = new AbortController();
        try {
          const done = await sovitsSynthStream(text, emotion, {
            onStart: (sampleRate) => send(socket, { type: "audio_stream_start", payload: { sid, sampleRate } }),
            onChunk: (pcm) => send(socket, { type: "audio_stream_chunk", payload: { sid, dataB64: pcm.toString("base64") } }),
            onEnd: () => send(socket, { type: "audio_stream_end", payload: { sid } }),
          }, voice.streamAbort.signal);
          if (done) return;
        } finally { voice.streamAbort = null; }
        await synthAndSendFallback(text, emotion, gen, lock);
      }).catch((e) => {
        console.error("[大脑] TTS 队列此句异常(已隔离，不影响后续句子)：", (e as any)?.message ?? e);
      }).finally(() => { voice.ttsPending--; });
      return;
    }

    const lock = lockFor(gen);
    synthPipeline.enqueue({
      gen,
      waitLock: () => getTtsConfig().engine === "cloud" && lock.engine === null,
      canConcurrent: () => getTtsConfig().engine === "cloud" && lock.engine === "cloud",
      isAborted: () => chat.mutedGen === gen || Boolean(lock.broken),
      synthesize: async () => {
        if (chat.mutedGen === gen || lock.broken) return null;
        return synthWithRetry(text, emotion, gen, lock);
      },
      onReady: (res) => {
        if (chat.mutedGen === gen || lock.broken) return;
        send(socket, { type: "audio", payload: { dataB64: res.dataB64, format: res.format } });
      },
      onFinally: () => { voice.ttsPending--; },
    });
  }

  async function synthWithRetry(
    text: string,
    emotion: EmotionKey,
    gen: number,
    lock: VoiceLock & { broken?: boolean },
  ): Promise<SynthResult | null> {
    const MAX = 3;
    for (let i = 1; i <= MAX; i++) {
      if (chat.mutedGen === gen || lock.broken) return null;
      try {
        const res = await ttsSynthesize(text, emotion, lock);
        if (chat.mutedGen === gen || lock.broken) return null;
        return res;
      } catch (e) {
        if (e instanceof VoiceLockBroken) {
          lock.broken = true;
          console.warn(`[语音] ${e.message}（这段剩下的只出文字）`);
          return null;
        }
        if (i < MAX) {
          console.warn(`[大脑] 合成失败，第 ${i}/${MAX} 次，${i * 400}ms 后重试：`, (e as any)?.message ?? e);
          await new Promise((r) => setTimeout(r, i * 400));
        } else {
          console.error(`[大脑] 合成语音失败 ${MAX} 次（这句没声音，这一轮后面的也不念了）：`, (e as any)?.message ?? e);
          chat.mutedGen = gen;
        }
      }
    }
    return null;
  }

  async function synthAndSendFallback(
    text: string,
    emotion: EmotionKey,
    gen: number,
    lock: VoiceLock & { broken?: boolean },
  ): Promise<void> {
    const res = await synthWithRetry(text, emotion, gen, lock);
    if (res && chat.mutedGen !== gen && !lock.broken) {
      send(socket, { type: "audio", payload: { dataB64: res.dataB64, format: res.format } });
    }
  }
  function flushTtsCarry(emotion: EmotionKey = ttsEmotionHint()): void {
    if (!voice.ttsCarry) return;
    const t = voice.ttsCarry; voice.ttsCarry = "";
    enqueuePiece(t, emotion);
  }
  function enqueueTTS(rawText: string, allowInterjection: boolean, emotion: EmotionKey = ttsEmotionHint(), more = false): boolean {
    if (talkToPhone() && phoneTalk.silent) return false;
    if (!ttsReady()) return false;
    let text = stripForTTS(rawText);
    if (!/[\p{L}\p{N}]/u.test(text)) {
      if (!allowInterjection) { if (!more) flushTtsCarry(emotion); return false; }
      text = interjectionFor(rawText);
    }
    if (voice.ttsCarry) { text = voice.ttsCarry + text; voice.ttsCarry = ""; }
    const letters = (text.match(/[\p{L}\p{N}]/gu) || []).length;
    if (more && letters <= 4 && getTtsConfig().engine === "gptsovits") {
      voice.ttsCarry = text;
      return true;
    }
    if (voice.ttsPending === 0 && text.length >= 10 && getTtsConfig().engine !== "cloud" && !(chat.clientCanStream && sovitsStreamMode() > 0)) {
      const m = /^(.{3,11}?[，、；：。？！…—～,])/.exec(text);
      if (m && text.length - m[1].length >= 3) {
        const lead = m[1];
        console.log(`[语音] 首句快启：先合成前导「${lead}」，其余 ${text.length - lead.length} 字随后`);
        enqueuePiece(lead, emotion);
        enqueuePiece(text.slice(lead.length), emotion);
        return true;
      }
    }
    enqueuePiece(text, emotion);
    return true;
  }
  function pushTurn(who: string, text: string) {
    voice.recentTurns.push({ who, text, at: Date.now() });
    if (voice.recentTurns.length > 8) voice.recentTurns.shift();
  }
  function dropLastTurn(who: string, was: string): boolean {
    const last = voice.recentTurns[voice.recentTurns.length - 1];
    if (!last || last.who !== who || last.text !== was) return false;
    voice.recentTurns.pop();
    return true;
  }

  function emitQuickReplyNow(line: string, opts?: { emotion?: EmotionKey; replace?: boolean }) {
    if (chat.mutedGen === chat.genId) chat.genId++;
    const emotion: EmotionKey = opts?.emotion ?? "happy";
    const replace = opts?.replace !== false;
    console.log(`[开口] ${line}`);
    send(socket, { type: "assistant_chunk", payload: { text: line, done: false, ...(replace ? { replace: true } : {}) } });
    send(socket, { type: "assistant_chunk", payload: { text: "", done: true } });
    send(socket, {
      type: "emotion",
      payload: {
        emotion,
        intensity: emotion === "neutral" ? 0.45 : 0.5,
        mix: emotion === "neutral" ? { neutral: 1 } : { [emotion]: 0.5, neutral: 0.5 },
      },
    });
    if (ttsOverride) ttsOverride(line, true, emotion);
    else enqueueTTS(line, true, emotion);
    thread.conversationRuntime.history.push({ role: "assistant", content: line });
    pushTurn("我", line);
    persistConvo();
  }

  function quickReply(line: string, opts?: { emotion?: EmotionKey; replace?: boolean }) {
    const clean = String(line || "").trim();
    if (!clean) return;
    if (chat.replying) {
      chat.pendingQuickReplies.push({ line: clean, emotion: opts?.emotion, replace: opts?.replace ?? true });
      if (chat.pendingQuickReplies.length > 3) chat.pendingQuickReplies.shift();
      console.log(`[开口·排队] 主回复尚未完成，稍后播报：${clean.slice(0, 60)}`);
      return;
    }
    emitQuickReplyNow(clean, opts);
  }

  function flushPendingQuickReplies() {
    if (chat.replying || !chat.pendingQuickReplies.length) return;
    const batch = chat.pendingQuickReplies.splice(0);
    for (const item of batch) {
      emitQuickReplyNow(item.line, { emotion: item.emotion, replace: item.replace });
    }
  }

  return { enqueuePiece, flushTtsCarry, enqueueTTS, pushTurn, dropLastTurn, persistConvo, quickReply, flushPendingQuickReplies };
}
