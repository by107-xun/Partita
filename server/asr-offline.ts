import fs from "node:fs";
import path from "node:path";
import { modelPath } from "./paths";
import { denoiseForAsr } from "./audioEnhance";
import { loadOptionalPackage } from "./system/optionalModules";

const getSherpa = () => loadOptionalPackage<any>("sherpa-onnx-node", "voice-local");

const MODEL_DIR = modelPath("sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17");

let recognizer: any = null;
let tried = false;

export type SenseVoiceEmotionCode =
  | "happy"
  | "sad"
  | "angry"
  | "fearful"
  | "surprised"
  | "disgusted"
  | "neutral";

export interface SenseVoiceEmotion {
  code: SenseVoiceEmotionCode;
  label: string;
  raw: string;
}

const SENSEVOICE_EMOTION_MAP: Record<string, { code: SenseVoiceEmotionCode; label: string }> = {
  HAPPY: { code: "happy", label: "开心/轻快" },
  SAD: { code: "sad", label: "低落/难过" },
  ANGRY: { code: "angry", label: "生气/烦躁" },
  FEARFUL: { code: "fearful", label: "紧张/担心" },
  SURPRISED: { code: "surprised", label: "惊讶" },
  DISGUSTED: { code: "disgusted", label: "嫌弃/反感" },
  NEUTRAL: { code: "neutral", label: "平静" },
};

export function parseSenseVoiceEmotion(raw: string): SenseVoiceEmotion | null {
  const s = String(raw || "").trim();
  if (!s) return null;
  const m = s.match(/([A-Z_]+)/i);
  if (!m) return null;
  const key = m[1].toUpperCase();
  const hit = SENSEVOICE_EMOTION_MAP[key];
  if (!hit) return null;
  return { code: hit.code, label: hit.label, raw: s };
}

export function sanitizeSenseVoiceText(raw: string): string {
  const cleaned = String(raw || "")
    .replace(/<\|[^|>]*\|>/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (/^[\u3040-\u30FF\uAC00-\uD7AF\s。、，！？.,!?~～ー・]{1,4}$/.test(cleaned)) {
    return "";
  }
  return cleaned;
}

export function initOfflineAsr(): boolean {
  if (recognizer) return true;
  if (tried) return false;
  tried = true;
  if (!fs.existsSync(path.join(MODEL_DIR, "tokens.txt"))) {
    console.log(`[耳朵·SenseVoice] 离线模型还没下载，暂不可用（放这儿：${MODEL_DIR}）`);
    return false;
  }
  try {
    const sherpa = getSherpa();
    if (!sherpa) {
      console.log("[耳朵·SenseVoice] 本地语音引擎模块（voice-local）尚未安装，离线识别暂不可用");
      return false;
    }
    const lang = process.env.PARTITA_SENSEVOICE_LANG !== undefined ? process.env.PARTITA_SENSEVOICE_LANG.trim() : "";
    const useItn = process.env.PARTITA_SENSEVOICE_ITN === "0" ? 0 : 1;
    recognizer = new sherpa.OfflineRecognizer({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        senseVoice: {
          model: path.join(MODEL_DIR, "model.int8.onnx"),
          language: lang,
          useInverseTextNormalization: useItn,
        },
        tokens: path.join(MODEL_DIR, "tokens.txt"),
        numThreads: Math.max(1, Math.min(6, Number(process.env.PARTITA_OFFLINE_ASR_THREADS) || 4)),
        provider: "cpu",
        debug: 0,
      },
    });
    console.log(`[耳朵·SenseVoice] 模型已加载（lang=${lang || "auto"}，ITN=${useItn ? "开" : "关"}）`);
    return true;
  } catch (e) {
    console.error("[耳朵·SenseVoice] 加载失败（不影响主链路）：", e);
    recognizer = null;
    return false;
  }
}

export function offlineReady(): boolean { return recognizer !== null; }

export function recognizeOfflineFull(samples: Float32Array): { text: string; event: string; emotion: string } | null {
  if (!recognizer) return null;
  try {
    const enhanced = denoiseForAsr(samples, { sampleRate: 16000 });
    const s = recognizer.createStream();
    s.acceptWaveform({ sampleRate: 16000, samples: enhanced.samples });
    recognizer.decode(s);
    const r = recognizer.getResult(s);
    return { text: sanitizeSenseVoiceText(String(r.text || "")), event: String(r.event || ""), emotion: String(r.emotion || "") };
  } catch (e) {
    console.error("[耳朵·第二遍] 识别出错：", e);
    return null;
  }
}

type OfflineAsrPriority = "high" | "normal";
export interface OfflineAsrFullResult {
  text: string;
  event: string;
  emotion: string;
}
interface OfflineAsrJob {
  samples: Float32Array;
  priority: OfflineAsrPriority;
  resolve: (result: OfflineAsrFullResult | null) => void;
}
const highQueue: OfflineAsrJob[] = [];
const normalQueue: OfflineAsrJob[] = [];
let runningAsync = false;
let lastRealtimeActivityMs = 0;
const MAX_PENDING_OFFLINE_ASR = 8;

export function isRealtimeAsrBusy(windowMs = 1500, now = Date.now()): boolean {
  return runningAsync || highQueue.length > 0 || normalQueue.length > 0 || (lastRealtimeActivityMs > 0 && now - lastRealtimeActivityMs < windowMs);
}

function drainOfflineAsrQueue(): void {
  if (runningAsync) return;
  const job = highQueue.shift() ?? normalQueue.shift();
  if (!job) return;
  runningAsync = true;
  lastRealtimeActivityMs = Date.now();
  (async () => {
    try {
      if (!recognizer) { job.resolve(null); return; }
      const enhanced = denoiseForAsr(job.samples, { sampleRate: 16000 });
      const s = recognizer.createStream();
      s.acceptWaveform({ sampleRate: 16000, samples: enhanced.samples });
      const r = typeof recognizer.decodeAsync === "function"
        ? await recognizer.decodeAsync(s)
        : (recognizer.decode(s), recognizer.getResult(s));
      job.resolve({
        text: sanitizeSenseVoiceText(String(r?.text || "")),
        event: String(r?.event || ""),
        emotion: String(r?.emotion || ""),
      });
    } catch (e) {
      console.error("[耳朵·定稿] 识别出错：", e);
      job.resolve(null);
    } finally {
      lastRealtimeActivityMs = Date.now();
      runningAsync = false;
      drainOfflineAsrQueue();
    }
  })();
}

export function recognizeOfflineAsyncFull(
  samples: Float32Array,
  opts?: { priority?: OfflineAsrPriority },
): Promise<OfflineAsrFullResult | null> {
  if (!recognizer) return Promise.resolve(null);
  const priority: OfflineAsrPriority = opts?.priority ?? "normal";
  const queued = highQueue.length + normalQueue.length;
  if (queued >= MAX_PENDING_OFFLINE_ASR) {
    if (priority === "high" && normalQueue.length > 0) {
      const evicted = normalQueue.shift()!;
      evicted.resolve(null);
    } else {
      console.warn(`[耳朵·定稿] 离线识别排队已满（${queued} 段），本句直接沿用流式文本防内存积压`);
      return Promise.resolve(null);
    }
  }
  lastRealtimeActivityMs = Date.now();
  return new Promise<OfflineAsrFullResult | null>((resolve) => {
    const job: OfflineAsrJob = { samples, priority, resolve };
    if (priority === "high") highQueue.push(job);
    else normalQueue.push(job);
    drainOfflineAsrQueue();
  });
}

export function recognizeOfflineAsync(
  samples: Float32Array,
  opts?: { priority?: OfflineAsrPriority },
): Promise<string | null> {
  return recognizeOfflineAsyncFull(samples, opts).then((r) => (r ? r.text : null));
}

export function recognizeOffline(samples: Float32Array): string {
  if (!recognizer) return "";
  try {
    const s = recognizer.createStream();
    s.acceptWaveform({ sampleRate: 16000, samples });
    recognizer.decode(s);
    return sanitizeSenseVoiceText(String(recognizer.getResult(s).text || ""));
  } catch (e) {
    console.error("[耳朵·第二遍] 识别出错：", e);
    return "";
  }
}

export function textAgreement(a: string, b: string): number {
  const zh = (s: string) => (s.match(/[一-龥]/g) || []).join("");
  const grams = (s: string) => {
    const z = zh(s), out = new Set<string>();
    for (let i = 0; i + 3 <= z.length; i++) out.add(z.slice(i, i + 3));
    return out;
  };
  const ga = grams(a), gb = grams(b);
  if (!ga.size || !gb.size) return 0;
  let hit = 0;
  for (const g of ga) if (gb.has(g)) hit++;
  return hit / Math.min(ga.size, gb.size);
}
