import fs from "node:fs";
import path from "node:path";
import { dataPath } from "./paths";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import { VOICES, TTS_REF_SLOTS } from "../shared/protocol";
import type { CloudTtsProvider, EmotionKey, LocalOpenAiTtsConfig, TtsEngine, TtsRefSlot, SovitsRef, SovitsConfig, TtsConfig, TtsConfigMsg } from "../shared/protocol";
import { CLOUD_PROVIDERS, CLOUD_REST_MS, LOCKED_CLOUD_TIMEOUT_MS, type VoiceLock, VoiceLockBroken, cloudKeySet, cloudResting, cloudSynth, noteCloudResult, resetCloudRest, voiceStep } from "./ttsCloud";
import { privacyOn } from "./privacy";
import { edgePyPrepare, edgePySynth } from "./edgeTtsPy";
import { initLocalOnnxTts, localOnnxTtsAvailable, localOnnxTtsLabel, localOnnxTtsSynth, probeLocalOpenAiTtsHealth, tryLocalOpenAiTtsSynth } from "./ttsLocal";

export const REF_SLOTS = TTS_REF_SLOTS;
export type RefSlot = TtsRefSlot;
export type { EmotionKey, SovitsRef, SovitsConfig, TtsConfig };

const CFG_FILE = dataPath("tts-settings.json");
export const REF_DIR = dataPath("tts-refs");

function defaultLocalOpenAi(): LocalOpenAiTtsConfig {
  const envUrl = (process.env.PARTITA_LOCAL_OPENAI_TTS_URL || "").trim();
  return {
    enabled: Boolean(envUrl),
    baseUrl: envUrl || "http://127.0.0.1:8880",
    model: (process.env.PARTITA_LOCAL_OPENAI_TTS_MODEL || "Qwen/Qwen3-TTS-12Hz-0.6B-Base").trim(),
    voice: (process.env.PARTITA_LOCAL_OPENAI_TTS_VOICE || "default").trim(),
    speed: 1.0,
    timeoutSec: 8,
    passRefAudio: true,
  };
}

function freshDefault(): TtsConfig {
  return {
    engine: "msedge",
    voice: VOICES[0].id,
    sovits: { baseUrl: "http://127.0.0.1:9880", textLang: "zh", speed: 1.0, refs: {}, streamingMode: 1 },
    cloud: { provider: "mimo", timeoutSec: 5 },
    localOpenAi: defaultLocalOpenAi(),
  };
}

let cfg: TtsConfig = freshDefault();
try {
  const loaded = JSON.parse(fs.readFileSync(CFG_FILE, "utf8"));
  cfg = {
    ...freshDefault(),
    ...loaded,
    sovits: { ...freshDefault().sovits, ...(loaded.sovits ?? {}), refs: { ...(loaded.sovits?.refs ?? {}) } },
    cloud: { ...freshDefault().cloud, ...(loaded.cloud ?? {}) },
    localOpenAi: { ...defaultLocalOpenAi(), ...(loaded.localOpenAi ?? {}) },
  };
} catch {  }

function save(): void {
  try { fs.writeFileSync(CFG_FILE, JSON.stringify(cfg, null, 2)); } catch {  }
}

export function getTtsConfig(): TtsConfig { return cfg; }
export function ttsConfigPayload(): TtsConfigMsg["payload"] {
  return { config: cfg, cloudKeys: { mimo: cloudKeySet("mimo"), siliconflow: cloudKeySet("siliconflow") } };
}

let edge = new MsEdgeTTS();
let edgeReady = false;
let edgeVoice = cfg.voice;
let edgeViaPy = false;
const EDGE_429_BASE_COOLDOWN_MS = 5 * 60_000;
const EDGE_429_MAX_COOLDOWN_MS = 15 * 60_000;
let edgeRateLimitedUntil = 0;
let edgeRateLimitStreak = 0;

export function isEdgeRateLimitError(e: unknown): boolean {
  const msg = String((e as { message?: unknown })?.message ?? e ?? "");
  return /\b429\b|too many requests|rate.?limit/i.test(msg);
}

export function edgeRateLimitStatus(now = Date.now()): { cooling: boolean; remainingMs: number; streak: number } {
  const remainingMs = Math.max(0, edgeRateLimitedUntil - now);
  return { cooling: remainingMs > 0, remainingMs, streak: edgeRateLimitStreak };
}

export function noteEdgeRateLimit(now = Date.now()): number {
  edgeRateLimitStreak = Math.min(4, edgeRateLimitStreak + 1);
  const waitMs = Math.min(EDGE_429_MAX_COOLDOWN_MS, EDGE_429_BASE_COOLDOWN_MS * edgeRateLimitStreak);
  edgeRateLimitedUntil = Math.max(edgeRateLimitedUntil, now + waitMs);
  return waitMs;
}

export function clearEdgeRateLimit(): void {
  edgeRateLimitedUntil = 0;
  edgeRateLimitStreak = 0;
}

export function _resetEdgeRateLimitForTest(): void {
  clearEdgeRateLimit();
}

async function edgeApplyVoice(voiceId: string, quiet = false): Promise<boolean> {
  if (edgeRateLimitStatus().cooling) return false;
  try {
    const inst = new MsEdgeTTS();
    await inst.setMetadata(voiceId, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    edge = inst; edgeVoice = voiceId; edgeReady = true;
    clearEdgeRateLimit();
    console.log("[大脑] msedge TTS 就绪（音色", voiceId, "）");
    return true;
  } catch (e) {
    if (isEdgeRateLimitError(e)) {
      const waitMs = noteEdgeRateLimit();
      if (!quiet) {
        const offlineHint = localOnnxTtsAvailable() ? `，期间自动无感使用本机离线语音（${localOnnxTtsLabel()}）` : "";
        console.warn(`[大脑] msedge TTS 触发 429 限流，冷却 ${Math.round(waitMs / 60_000)} 分钟${offlineHint}`);
      }
      return false;
    }
    if (!quiet) console.error("[大脑] 设置音色失败：", (e as any)?.message ?? e);
    return false;
  }
}
let edgeInitStarted = false;
async function edgeInit(): Promise<void> {
  if (edgeInitStarted) return;
  edgeInitStarted = true;
  let fails = 0;
  while (true) {
    if (privacyOn()) {
      await new Promise<void>((r) => { const t = setTimeout(r, 5000); t.unref(); });
      continue;
    }
    const rl = edgeRateLimitStatus();
    if (rl.cooling) {
      await new Promise<void>((r) => { const t = setTimeout(r, Math.min(rl.remainingMs + 1000, EDGE_429_MAX_COOLDOWN_MS)); t.unref(); });
      continue;
    }
    if (await edgeApplyVoice(edgeVoice, fails >= 2)) break;
    fails++;
    const afterRl = edgeRateLimitStatus();
    if (afterRl.cooling) {
      if (localOnnxTtsAvailable()) initLocalOnnxTts();
      await new Promise<void>((r) => { const t = setTimeout(r, Math.min(afterRl.remainingMs + 1000, EDGE_429_MAX_COOLDOWN_MS)); t.unref(); });
      continue;
    }
    if (fails === 2) {
      console.warn("[大脑] msedge TTS 连不上 → 试 Python 版（edge-tts）");
      void usePy();
    }
    await new Promise<void>((r) => { const t = setTimeout(r, fails < 2 ? 3000 : 10 * 60_000); t.unref(); });
  }
  if (edgeViaPy) console.log("[大脑] Node 版微软 TTS 又连上了，换回来");
  edgeViaPy = false;
}
async function usePy(): Promise<void> {
  if (privacyOn()) return;
  if (!(await edgePyPrepare())) return;
  try {
    await edgePySynth("好", edgeVoice);
    if (!edgeReady) { edgeViaPy = true; console.log("[大脑] 微软 TTS 改走 Python 版，能出声了（音色", edgeVoice, "）"); }
  } catch (e) {
    console.warn("[大脑] Python 版微软 TTS 也没成：", (e as any)?.message ?? e);
  }
}
export function startTtsInit(): void {
  void edgeInit();
}

async function edgeSynth(text: string): Promise<string> {
  if (!edgeInitStarted && !privacyOn()) void edgeInit();
  const rl = edgeRateLimitStatus();
  if (rl.cooling) {
    throw new Error(`msedge 429 冷却中（剩余 ${Math.ceil(rl.remainingMs / 1000)}s）`);
  }
  if (!edgeReady && edgeViaPy) {
    try {
      const b64 = await edgePySynth(text, edgeVoice);
      clearEdgeRateLimit();
      return b64;
    } catch (e) {
      if (isEdgeRateLimitError(e)) noteEdgeRateLimit();
      throw e;
    }
  }
  try {
    const b64 = await edgeSynthOnce(text);
    if (b64) {
      clearEdgeRateLimit();
      return b64;
    }
    console.warn("[大脑] msedge TTS 回来一段空音频 → 再试一次");
  } catch (e) {
    if (isEdgeRateLimitError(e)) {
      const waitMs = noteEdgeRateLimit();
      console.warn(`[大脑] msedge TTS 合成触发 429 限流，进入 ${Math.round(waitMs / 60_000)} 分钟冷却并切离线语音兜底`);
      throw e;
    }
    console.warn("[大脑] msedge TTS 合成出错 → 再试一次：", (e as any)?.message ?? e);
  }
  try {
    const b64 = await edgeSynthOnce(text);
    if (b64) clearEdgeRateLimit();
    return b64;
  } catch (e) {
    if (isEdgeRateLimitError(e)) noteEdgeRateLimit();
    throw e;
  }
}

function edgeSynthOnce(text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!edgeReady) { reject(new Error("msedge 尚未就绪")); return; }
    const { audioStream } = edge.toStream(text);
    const chunks: Buffer[] = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { audioStream.destroy?.(); } catch {  }
      reject(new Error("msedge 合成超时（15s）"));
    }, 15_000);
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const finish = () => done(() => resolve(Buffer.concat(chunks).toString("base64")));
    audioStream.on("data", (d: Buffer) => chunks.push(d));
    audioStream.on("end", finish);
    audioStream.on("close", finish);
    audioStream.on("error", (e) => done(() => reject(e)));
  });
}

function pickRef(emotion: EmotionKey): SovitsRef | null {
  const r = cfg.sovits.refs;
  return r[emotion] ?? r.default ?? r.neutral ?? Object.values(r)[0] ?? null;
}

function ensureEndPunct(text: string): string {
  return /[。？！…～，、；：,.?!;:~—]\s*$/.test(text) ? text : text + "。";
}

function sovitsCleanText(text: string): string {
  let t = text.replace(/…+|\.{3,}|。{3,}/g, "…");
  t = t.replace(/…\s*$/, "。").replace(/…/g, "，");
  t = t.replace(/([。？！，、；：])\1+/g, "$1");
  t = t.replace(/，(?=[。？！])/g, "");
  t = t.replace(/^[\s。？！，、；：,.!?;:]+/, "");
  return t.trim() || text;
}

let lastSovitsAt = 0;
let warming = false;
const WARM_AFTER_MS = 3 * 60000;

export function sovitsWarmup(force = false): void {
  if (cfg.engine !== "gptsovits" || warming) return;
  if (!force && Date.now() - lastSovitsAt < WARM_AFTER_MS) return;
  const ref = pickRef("neutral");
  if (!ref || !ref.audioPath) return;
  warming = true;
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  fetch(cfg.sovits.baseUrl.replace(/\/+$/, "") + "/tts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      text: "嗯。",
      text_lang: cfg.sovits.textLang || "zh",
      ref_audio_path: ref.audioPath,
      prompt_text: ref.promptText || "",
      prompt_lang: ref.promptLang || "zh",
      text_split_method: "cut5",
      media_type: "wav",
      streaming_mode: false,
      speed_factor: cfg.sovits.speed || 1.0,
    }),
    signal: ctrl.signal,
  })
    .then((r) => r.arrayBuffer())
    .then(() => console.log(`[大脑] 语音引擎预热完成（${((Date.now() - t0) / 1000).toFixed(1)}s）`))
    .catch(() => {  })
    .finally(() => { clearTimeout(timer); warming = false; lastSovitsAt = Date.now(); });
}

async function sovitsSynth(text: string, emotion: EmotionKey): Promise<string> {
  const ref = pickRef(emotion);
  if (!ref || !ref.audioPath) throw new Error("GPT-SoVITS 未配置参考音频");
  const body = {
    text: ensureEndPunct(sovitsCleanText(text)),
    text_lang: cfg.sovits.textLang || "zh",
    ref_audio_path: ref.audioPath,
    prompt_text: ref.promptText || "",
    prompt_lang: ref.promptLang || "zh",
    text_split_method: "cut5",
    media_type: "wav",
    streaming_mode: false,
    fragment_interval: 0.2,
    speed_factor: cfg.sovits.speed || 1.0,
  };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const resp = await fetch(cfg.sovits.baseUrl.replace(/\/+$/, "") + "/tts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!resp.ok) {
      let detail = ""; try { detail = await resp.text(); } catch {  }
      throw new Error(`GPT-SoVITS HTTP ${resp.status} ${detail.slice(0, 200)}`);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    if (!buf.length) throw new Error("GPT-SoVITS 返回空音频");
    lastSovitsAt = Date.now();
    return buf.toString("base64");
  } finally {
    clearTimeout(timer);
  }
}

export function sovitsStreamMode(): number {
  if (cfg.engine !== "gptsovits" || !pickRef("neutral")) return 0;
  const m = cfg.sovits.streamingMode ?? 1;
  return [0, 1, 2, 3].includes(m) ? m : 1;
}

export interface StreamSink {
  onStart(sampleRate: number): void;
  onChunk(pcm: Buffer): void;
  onEnd(): void;
}

export async function sovitsSynthStream(
  text: string,
  emotion: EmotionKey,
  sink: StreamSink,
  abort?: AbortSignal,
): Promise<boolean> {
  const mode = sovitsStreamMode();
  if (mode <= 0) return false;
  const ref = pickRef(emotion);
  if (!ref || !ref.audioPath) return false;
  const body = {
    text: ensureEndPunct(sovitsCleanText(text)),
    text_lang: cfg.sovits.textLang || "zh",
    ref_audio_path: ref.audioPath,
    prompt_text: ref.promptText || "",
    prompt_lang: ref.promptLang || "zh",
    text_split_method: "cut5",
    media_type: "wav",
    streaming_mode: mode,
    fragment_interval: 0.2,
    speed_factor: cfg.sovits.speed || 1.0,
  };
  const ctrl = new AbortController();
  let timer = setTimeout(() => ctrl.abort(), 20000);
  const bump = (): void => { clearTimeout(timer); timer = setTimeout(() => ctrl.abort(), 20000); };
  const onOuterAbort = (): void => ctrl.abort();
  abort?.addEventListener("abort", onOuterAbort);
  let started = false;
  try {
    const resp = await fetch(cfg.sovits.baseUrl.replace(/\/+$/, "") + "/tts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!resp.ok || !resp.body) {
      let detail = ""; try { detail = await resp.text(); } catch {  }
      throw new Error(`GPT-SoVITS HTTP ${resp.status} ${detail.slice(0, 200)}`);
    }
    let head = Buffer.alloc(0);
    let carry = Buffer.alloc(0);
    for await (const raw of resp.body as unknown as AsyncIterable<Uint8Array>) {
      bump();
      let chunk = Buffer.from(raw);
      if (!started) {
        head = Buffer.concat([head, chunk]);
        if (head.length < 44) continue;
        if (head.toString("ascii", 0, 4) !== "RIFF") throw new Error("流式返回不是 WAV（引擎版本不支持？）");
        const sr = head.readUInt32LE(24);
        started = true;
        sink.onStart(sr > 0 ? sr : 32000);
        chunk = head.subarray(44);
        if (!chunk.length) continue;
      }
      const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const even = buf.length & ~1;
      carry = buf.subarray(even);
      if (even > 0) sink.onChunk(buf.subarray(0, even));
    }
    return true;
  } catch (e) {
    if (started) {
      console.warn("[大脑] 流式合成中途断流（已播部分保留）：", (e as any)?.message ?? e);
      return true;
    }
    console.warn("[大脑] 流式合成没能开始 → 走整段回落：", (e as any)?.message ?? e);
    return false;
  } finally {
    clearTimeout(timer);
    abort?.removeEventListener("abort", onOuterAbort);
    lastSovitsAt = Date.now();
    if (started) sink.onEnd();
  }
}

export async function sovitsHealth(): Promise<{ ok: boolean; detail: string }> {
  const url = cfg.sovits.baseUrl.replace(/\/+$/, "");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try {
    const resp = await fetch(url + "/", { signal: ctrl.signal });
    return { ok: true, detail: `已连接（HTTP ${resp.status}）` };
  } catch (e: any) {
    return { ok: false, detail: e?.name === "AbortError" ? "连接超时（api_v2 没在跑？）" : (e?.message ?? "连不上") };
  } finally {
    clearTimeout(timer);
  }
}

export interface SynthResult { dataB64: string; format: string; }

export function ttsReady(): boolean {
  if (privacyOn()) {
    return (cfg.engine === "gptsovits" && !!pickRef("neutral")) || localOnnxTtsAvailable();
  }
  if (edgeReady || edgeViaPy || localOnnxTtsAvailable()) return true;
  return (cfg.engine === "gptsovits" || cfg.engine === "cloud") && !!pickRef("neutral");
}

const CLOUD_FIRST_TIMEOUT_CAP_MS = 5000;
async function cloudTry(text: string, emotion: EmotionKey, timeoutMs = Math.min(cfg.cloud.timeoutSec * 1000, CLOUD_FIRST_TIMEOUT_CAP_MS), ignoreRest = false): Promise<SynthResult | null> {
  if (privacyOn()) return null;
  if (!ignoreRest && cloudResting()) return null;
  const p = cfg.cloud.provider;
  try {
    const r = await cloudSynth(p, text, pickRef(emotion), { timeoutMs });
    noteCloudResult(true);
    return r;
  } catch (e) {
    const rest = noteCloudResult(false);
    console.warn(`[大脑] 云端克隆（${CLOUD_PROVIDERS[p].name}）没成 → 回落微软 TTS：`, (e as any)?.message ?? e);
    if (rest) console.warn(`[大脑] 云端克隆连着没成，先歇 ${CLOUD_REST_MS / 60000} 分钟，这期间直接用微软`);
    return null;
  }
}

export { type VoiceLock, LOCKED_CLOUD_TIMEOUT_MS, VoiceLockBroken, voiceStep };

async function tryConfiguredLocalOpenAi(text: string, emotion: EmotionKey): Promise<SynthResult | null> {
  const lo = cfg.localOpenAi;
  const envUrl = (process.env.PARTITA_LOCAL_OPENAI_TTS_URL || "").trim();
  const baseUrl = lo?.enabled ? lo.baseUrl : envUrl;
  if (!baseUrl) return null;
  const ref = lo?.passRefAudio !== false ? pickRef(emotion) : null;
  return tryLocalOpenAiTtsSynth(text, {
    baseUrl,
    model: lo?.model,
    voice: lo?.voice,
    speed: lo?.speed,
    timeoutMs: Math.max(2, Math.min(30, Number(lo?.timeoutSec) || 8)) * 1000,
    refAudioPath: ref?.audioPath,
    refText: ref?.promptText,
  });
}

async function edgeOrOfflineFallback(text: string, emotion: EmotionKey): Promise<SynthResult> {
  if (edgeRateLimitStatus().cooling) {
    const localOai = await tryConfiguredLocalOpenAi(text, emotion);
    if (localOai) return localOai;
    if (localOnnxTtsAvailable()) return localOnnxTtsSynth(text);
  }
  try {
    const dataB64 = await edgeSynth(text);
    return { dataB64, format: "audio/mpeg" };
  } catch (e) {
    const localOai = await tryConfiguredLocalOpenAi(text, emotion);
    if (localOai) return localOai;
    if (localOnnxTtsAvailable()) {
      console.warn("[大脑] 微软在线 TTS 不可用 → 自动回落本机离线 ONNX TTS：", (e as any)?.message ?? e);
      return localOnnxTtsSynth(text);
    }
    throw e;
  }
}

export async function ttsSynthesize(text: string, emotion: EmotionKey = "neutral", lock?: VoiceLock): Promise<SynthResult> {
  if (privacyOn()) {
    if (cfg.engine === "gptsovits") {
      try {
        const dataB64 = await sovitsSynth(text, emotion);
        return { dataB64, format: "audio/wav" };
      } catch (e) {
        console.warn("[大脑] 隐私模式下本机 GPT-SoVITS 合成失败，尝试本机离线 ONNX TTS：", (e as any)?.message ?? e);
      }
    }
    const localOai = await tryConfiguredLocalOpenAi(text, emotion);
    if (localOai) return localOai;
    if (localOnnxTtsAvailable()) {
      try {
        return await localOnnxTtsSynth(text);
      } catch (e) {
        console.warn("[大脑] 隐私模式下本机离线 ONNX TTS 合成失败：", (e as any)?.message ?? e);
      }
    }
    throw new VoiceLockBroken("隐私模式开着，已禁止发送文字到在线语音服务");
  }
  if (cfg.engine === "local_onnx") {
    const localOai = await tryConfiguredLocalOpenAi(text, emotion);
    if (localOai) return localOai;
    try {
      return await localOnnxTtsSynth(text);
    } catch (e) {
      console.warn("[大脑] 本机离线 ONNX TTS 合成失败 → 回落微软 TTS：", (e as any)?.message ?? e);
    }
  }
  if (cfg.engine === "cloud" && lock) {
    const step = voiceStep(lock);
    if (step === "cloud-only") {
      const r = await cloudTry(text, emotion, Math.max(LOCKED_CLOUD_TIMEOUT_MS, cfg.cloud.timeoutSec * 1000), true);
      if (r) return r;
      throw new VoiceLockBroken("这一轮用的云端克隆没接上，剩下的不换成微软念");
    }
    if (step === "cloud-first") {
      const r = await cloudTry(text, emotion);
      lock.engine = r ? "cloud" : "msedge";
      if (r) return r;
      console.warn("[大脑] 这一轮第一句云端克隆没成 → 这一轮都用微软");
    }
    return edgeOrOfflineFallback(text, emotion);
  }
  if (cfg.engine === "cloud") {
    const r = await cloudTry(text, emotion);
    if (r) return r;
  }
  if (cfg.engine === "gptsovits") {
    try {
      const dataB64 = await sovitsSynth(text, emotion);
      return { dataB64, format: "audio/wav" };
    } catch (e) {
      console.warn("[大脑] GPT-SoVITS 合成失败 → 回落微软 TTS：", (e as any)?.message ?? e);
    }
  }
  return edgeOrOfflineFallback(text, emotion);
}

export function setTtsEngine(engine: TtsEngine): void {
  if (engine === "msedge" || engine === "gptsovits" || engine === "cloud" || engine === "local_onnx") {
    cfg.engine = engine;
    resetCloudRest();
    save();
  }
}

export function patchCloud(p: { provider?: CloudTtsProvider; timeoutSec?: number }): void {
  if (p.provider && p.provider in CLOUD_PROVIDERS) { cfg.cloud.provider = p.provider; resetCloudRest(); }
  if (typeof p.timeoutSec === "number" && Number.isFinite(p.timeoutSec)) cfg.cloud.timeoutSec = Math.max(3, Math.min(60, Math.round(p.timeoutSec)));
  save();
}

export function patchLocalOpenAiTts(p: Partial<LocalOpenAiTtsConfig>): void {
  const cur = cfg.localOpenAi ?? defaultLocalOpenAi();
  cfg.localOpenAi = {
    enabled: typeof p.enabled === "boolean" ? p.enabled : cur.enabled,
    baseUrl: typeof p.baseUrl === "string" && p.baseUrl.trim() ? p.baseUrl.trim().slice(0, 300) : cur.baseUrl,
    model: typeof p.model === "string" && p.model.trim() ? p.model.trim().slice(0, 160) : cur.model,
    voice: typeof p.voice === "string" && p.voice.trim() ? p.voice.trim().slice(0, 80) : cur.voice,
    speed: typeof p.speed === "number" && Number.isFinite(p.speed) ? Math.max(0.5, Math.min(2.0, p.speed)) : cur.speed,
    timeoutSec: typeof p.timeoutSec === "number" && Number.isFinite(p.timeoutSec) ? Math.max(2, Math.min(30, Math.round(p.timeoutSec))) : cur.timeoutSec,
    passRefAudio: typeof p.passRefAudio === "boolean" ? p.passRefAudio : cur.passRefAudio,
  };
  save();
}

export async function localTtsHealth(): Promise<{ ok: boolean; detail: string }> {
  const lo = cfg.localOpenAi;
  const parts: string[] = [];
  let ok = false;
  if (lo?.enabled && lo.baseUrl) {
    const p = await probeLocalOpenAiTtsHealth(lo.baseUrl);
    parts.push(`Qwen3-TTS：${p.detail}`);
    if (p.ok) ok = true;
  }
  const onnxOk = localOnnxTtsAvailable();
  parts.push(`CPU 离线保底：${onnxOk ? `${localOnnxTtsLabel()} 已就绪` : "未安装模型"}`);
  if (!lo?.enabled) ok = onnxOk;
  return { ok, detail: parts.join(" ｜ ") };
}

export async function ttsSetVoice(voiceId: string): Promise<boolean> {
  clearEdgeRateLimit();
  const ok = await edgeApplyVoice(voiceId, edgeViaPy) || edgeViaPy;
  if (ok) { edgeVoice = voiceId; cfg.voice = voiceId; save(); }
  return ok;
}
export function ttsCurrentVoice(): string { return edgeVoice; }

export function patchSovits(p: Partial<Pick<SovitsConfig, "baseUrl" | "textLang" | "speed">> & { streamingMode?: number }): void {
  if (typeof p.baseUrl === "string" && p.baseUrl.trim()) cfg.sovits.baseUrl = p.baseUrl.trim();
  if (typeof p.textLang === "string" && p.textLang.trim()) cfg.sovits.textLang = p.textLang.trim();
  if (typeof p.speed === "number" && Number.isFinite(p.speed)) cfg.sovits.speed = Math.max(0.5, Math.min(2, p.speed));
  if (typeof p.streamingMode === "number" && [0, 1, 2, 3].includes(p.streamingMode)) cfg.sovits.streamingMode = p.streamingMode as 0 | 1 | 2 | 3;
  save();
}

export function setSovitsRef(slot: RefSlot, ref: SovitsRef | null): void {
  if (!REF_SLOTS.includes(slot)) return;
  if (ref == null || !ref.audioPath) delete cfg.sovits.refs[slot];
  else cfg.sovits.refs[slot] = { audioPath: ref.audioPath, promptText: ref.promptText || "", promptLang: ref.promptLang || "zh" };
  save();
}

export function setSovitsWeights(gptAbs: string, sovitsAbs: string): void {
  cfg.sovits.gptWeights = gptAbs || "";
  cfg.sovits.sovitsWeights = sovitsAbs || "";
  save();
}
export function getSovitsWeights(): { gpt: string; sovits: string } {
  return { gpt: cfg.sovits.gptWeights || "", sovits: cfg.sovits.sovitsWeights || "" };
}
export async function applySovitsWeights(): Promise<{ ok: boolean; detail: string }> {
  const base = cfg.sovits.baseUrl.replace(/\/+$/, "");
  const errs: string[] = [];
  async function hit(endpoint: string, p: string): Promise<void> {
    if (!p) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const r = await fetch(`${base}/${endpoint}?weights_path=${encodeURIComponent(p)}`, { signal: ctrl.signal });
      if (!r.ok) { let d = ""; try { d = await r.text(); } catch {  } errs.push(`${endpoint} HTTP ${r.status} ${d.slice(0, 120)}`); }
    } catch (e: any) {
      errs.push(`${endpoint}: ${e?.name === "AbortError" ? "超时" : (e?.message ?? e)}`);
    } finally { clearTimeout(timer); }
  }
  await hit("set_gpt_weights", cfg.sovits.gptWeights || "");
  await hit("set_sovits_weights", cfg.sovits.sovitsWeights || "");
  return errs.length ? { ok: false, detail: errs.join("；") } : { ok: true, detail: "角色模型已加载" };
}

export function saveRefAudio(fileName: string, base64: string): string {
  if (!fs.existsSync(REF_DIR)) fs.mkdirSync(REF_DIR, { recursive: true });
  const base = (fileName || "").replace(/[^\w.\-]/g, "_");
  const safe = base && /\.\w+$/.test(base) ? base : `ref_${Date.now()}.wav`;
  const abs = path.join(REF_DIR, safe);
  fs.writeFileSync(abs, Buffer.from(base64, "base64"));
  return abs;
}

export async function ttsPreview(text: string, emotion: EmotionKey = "neutral"): Promise<SynthResult> {
  return ttsSynthesize(text?.trim() || "你好呀，我在这里，能听到我的声音吗？", emotion);
}
