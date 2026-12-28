import fs from "node:fs";
import path from "node:path";
import { initOfflineAsr, offlineReady, recognizeOffline, recognizeOfflineAsync, recognizeOfflineFull } from "./asr-offline";
import { modelPath } from "./paths";
import { loadOptionalPackage } from "./system/optionalModules";

const getSherpa = () => loadOptionalPackage<any>("sherpa-onnx-node", "voice-local");

const STREAM_MODELS = ["sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30", "sherpa-onnx-streaming-zipformer-zh-xlarge-int8-2025-06-30"];
const MODEL_DIR = (() => {
  const want = process.env.PARTITA_STREAM_MODEL?.trim();
  if (want) return modelPath(want);
  for (const n of STREAM_MODELS) if (fs.existsSync(path.join(modelPath(n), "tokens.txt"))) return modelPath(n);
  return modelPath(STREAM_MODELS[0]);
})();

const SILERO_VAD_PATH = (() => {
  const want = process.env.PARTITA_SILERO_VAD_PATH?.trim();
  if (want) return want;
  return modelPath("silero_vad.onnx");
})();

const VAD_WINDOW_SAMPLES = 512;
const PRE_ROLL_SAMPLES = 3200;
const PARTIAL_MIN_SAMPLES = 4800;
const PARTIAL_INTERVAL_SAMPLES = 4480;
const PARTIAL_MAX_WINDOW_SAMPLES = 16000 * 8;

export type StreamEngineKind = "sensevoice_vad" | "zipformer" | "none";

export interface SenseVoiceVadStream {
  readonly __kind: "sensevoice_vad";
  vad: any;
  vadRem: Float32Array;
  preRoll: Float32Array;
  inSpeech: boolean;
  lastVadDetected: boolean;
  speechChunks: Float32Array[];
  speechSamples: number;
  lastPartialAtSamples: number;
  partialText: string;
  lastEmotionRaw: string;
  endpointHit: boolean;
  finalSamples: Float32Array | null;
  partialInFlight: boolean;
  generation: number;
}

let activeEngine: StreamEngineKind = "none";
let zipformerRecognizer: any = null;
let sileroModelFile = "";

export function resolveStreamEngineChoice(opts: {
  envEngine?: string;
  hasSileroVad: boolean;
  hasSenseVoice: boolean;
  hasZipformer: boolean;
}): StreamEngineKind {
  const pref = (opts.envEngine || "auto").trim().toLowerCase();
  if (pref === "zipformer") return opts.hasZipformer ? "zipformer" : "none";
  if (pref === "sensevoice" || pref === "sensevoice_vad") {
    return opts.hasSileroVad && opts.hasSenseVoice ? "sensevoice_vad" : "none";
  }
  if (opts.hasSileroVad && opts.hasSenseVoice) return "sensevoice_vad";
  if (opts.hasZipformer) return "zipformer";
  return "none";
}

function concatFloat32(chunks: readonly Float32Array[], totalLen: number): Float32Array {
  const out = new Float32Array(totalLen);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function createSileroVadInstance(): any {
  const sherpa = getSherpa();
  if (!sherpa) throw new Error("未安装本地语音引擎模块（voice-local）");
  const minSilenceSec = Math.max(0.25, Math.min(1.2, Number(process.env.PARTITA_VAD_SILENCE_S) || 0.42));
  const threshold = Math.max(0.25, Math.min(0.85, Number(process.env.PARTITA_VAD_THRESHOLD) || 0.50));
  return new sherpa.Vad({
    sileroVad: {
      model: sileroModelFile,
      threshold,
      minSilenceDuration: minSilenceSec,
      minSpeechDuration: 0.12,
      maxSpeechDuration: 12.0,
      windowSize: VAD_WINDOW_SAMPLES,
    },
    sampleRate: 16000,
    bufferSizeInSeconds: 30,
    numThreads: 1,
    provider: "cpu",
    debug: 0,
  });
}

function initZipformer(): boolean {
  if (!fs.existsSync(path.join(MODEL_DIR, "tokens.txt"))) {
    console.log(`[耳朵·流式] 语音识别模型还没下载，先用不了（放这儿：${MODEL_DIR}）`);
    return false;
  }
  try {
    const sherpa = getSherpa();
    if (!sherpa) {
      console.log("[耳朵·流式] 本地语音引擎模块（voice-local）尚未安装，流式识别暂不可用");
      return false;
    }
    zipformerRecognizer = new sherpa.OnlineRecognizer({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        transducer: {
          encoder: path.join(MODEL_DIR, "encoder.int8.onnx"),
          decoder: path.join(MODEL_DIR, "decoder.onnx"),
          joiner: path.join(MODEL_DIR, "joiner.int8.onnx"),
        },
        tokens: path.join(MODEL_DIR, "tokens.txt"),
        numThreads: 2,
        provider: "cpu",
        debug: 0,
      },
      decodingMethod: "modified_beam_search",
      maxActivePaths: 4,
      enableEndpoint: true,
      rule1MinTrailingSilence: 2.4,
      rule2MinTrailingSilence: 1.1,
      rule3MinUtteranceLength: 10,
    });
    activeEngine = "zipformer";
    console.log(`[耳朵·流式] 已启用 Zipformer 兜底引擎（${path.basename(MODEL_DIR)}）`);
    return true;
  } catch (e) {
    console.error("[耳朵·流式] Zipformer 加载失败：", e);
    zipformerRecognizer = null;
    return false;
  }
}

export function initStreamAsr(): boolean {
  const hasVadFile = fs.existsSync(SILERO_VAD_PATH);
  const pref = (process.env.PARTITA_ASR_ENGINE || "auto").trim().toLowerCase();
  const hasZipFile = fs.existsSync(path.join(MODEL_DIR, "tokens.txt"));

  if (pref !== "zipformer" && hasVadFile && initOfflineAsr()) {
    try {
      sileroModelFile = SILERO_VAD_PATH;
      createSileroVadInstance();
      activeEngine = "sensevoice_vad";
      const silMs = Math.round((Number(process.env.PARTITA_VAD_SILENCE_S) || 0.42) * 1000);
      console.log(`[耳朵·流式] 已启用 Silero VAD（尾静默 ${silMs}ms）+ SenseVoice 准流式引擎（中英双语·省内存免二次定稿）`);
      return true;
    } catch (e) {
      console.error("[耳朵·流式] Silero VAD 初始化失败，自动回退 Zipformer：", e);
      sileroModelFile = "";
    }
  }

  if (pref === "sensevoice" || pref === "sensevoice_vad") {
    console.log(`[耳朵·流式] 已强制指定 SenseVoice 准流式，但缺少 silero_vad.onnx（${SILERO_VAD_PATH}）或 SenseVoice 模型`);
    activeEngine = "none";
    return false;
  }

  if (hasZipFile && initZipformer()) return true;
  activeEngine = "none";
  return false;
}

export function streamEngineKind(): StreamEngineKind { return activeEngine; }
export function streamReady(): boolean { return activeEngine !== "none"; }

function isSenseVoiceStream(stream: any): stream is SenseVoiceVadStream {
  return Boolean(stream && typeof stream === "object" && stream.__kind === "sensevoice_vad");
}

export function newAsrStream(): any {
  if (activeEngine === "sensevoice_vad") {
    return {
      __kind: "sensevoice_vad",
      vad: createSileroVadInstance(),
      vadRem: new Float32Array(0),
      preRoll: new Float32Array(0),
      inSpeech: false,
      lastVadDetected: false,
      speechChunks: [],
      speechSamples: 0,
      lastPartialAtSamples: 0,
      partialText: "",
      lastEmotionRaw: "",
      endpointHit: false,
      finalSamples: null,
      partialInFlight: false,
      generation: 0,
    } satisfies SenseVoiceVadStream;
  }
  return zipformerRecognizer ? zipformerRecognizer.createStream() : null;
}

export function feedAsrStream(stream: any, samples: Float32Array): void {
  if (!stream || !samples?.length) return;
  if (isSenseVoiceStream(stream)) {
    if (stream.endpointHit) return;

    const merged = new Float32Array(stream.vadRem.length + samples.length);
    merged.set(stream.vadRem, 0);
    merged.set(samples, stream.vadRem.length);

    let off = 0;
    for (; off + VAD_WINDOW_SAMPLES <= merged.length; off += VAD_WINDOW_SAMPLES) {
      const frame = merged.subarray(off, off + VAD_WINDOW_SAMPLES);
      stream.vad.acceptWaveform(frame);
      const detected = Boolean(stream.vad.isDetected());
      stream.lastVadDetected = detected;

      if (detected) {
        if (!stream.inSpeech) {
          stream.inSpeech = true;
          stream.speechChunks = [];
          stream.speechSamples = 0;
          stream.lastPartialAtSamples = 0;
          if (stream.preRoll.length > 0) {
            const pr = stream.preRoll.slice();
            stream.speechChunks.push(pr);
            stream.speechSamples += pr.length;
            stream.preRoll = new Float32Array(0);
          }
        }
        const copy = frame.slice();
        stream.speechChunks.push(copy);
        stream.speechSamples += copy.length;
        while (stream.speechSamples > 16000 * 16 && stream.speechChunks.length > 1) {
          const dropped = stream.speechChunks.shift();
          if (dropped) stream.speechSamples -= dropped.length;
        }
      } else if (!stream.inSpeech) {
        const nextPre = new Float32Array(Math.min(PRE_ROLL_SAMPLES, stream.preRoll.length + frame.length));
        const keep = nextPre.length - frame.length;
        if (keep > 0) nextPre.set(stream.preRoll.subarray(stream.preRoll.length - keep), 0);
        nextPre.set(frame, Math.max(0, keep));
        stream.preRoll = nextPre;
      } else {
        const copy = frame.slice();
        stream.speechChunks.push(copy);
        stream.speechSamples += copy.length;
      }

      if (!stream.vad.isEmpty()) {
        const seg = stream.vad.front();
        stream.vad.pop();
        const segSamples: Float32Array = seg?.samples instanceof Float32Array
          ? seg.samples
          : new Float32Array(seg?.samples ?? []);
        stream.inSpeech = false;
        stream.speechChunks = [];
        stream.speechSamples = 0;
        stream.lastPartialAtSamples = 0;
        stream.preRoll = new Float32Array(0);
        if (segSamples.length > 0) {
          stream.generation++;
          stream.partialInFlight = false;
          stream.finalSamples = segSamples;
          const finalRes = recognizeOfflineFull(segSamples);
          if (finalRes?.text) stream.partialText = finalRes.text;
          stream.lastEmotionRaw = finalRes?.emotion || "";
          stream.endpointHit = true;
          break;
        }
      }
    }
    stream.vadRem = merged.slice(off);

    if (
      !stream.endpointHit
      && stream.inSpeech
      && !stream.partialInFlight
      && stream.speechSamples >= PARTIAL_MIN_SAMPLES
      && stream.speechSamples - stream.lastPartialAtSamples >= PARTIAL_INTERVAL_SAMPLES
    ) {
      stream.lastPartialAtSamples = stream.speechSamples;
      const full = concatFloat32(stream.speechChunks, stream.speechSamples);
      const win = full.length > PARTIAL_MAX_WINDOW_SAMPLES
        ? full.subarray(full.length - PARTIAL_MAX_WINDOW_SAMPLES).slice()
        : full;
      const gen = stream.generation;
      stream.partialInFlight = true;
      void recognizeOfflineAsync(win, { priority: "high" })
        .then((text) => {
          if (text && stream.generation === gen && !stream.endpointHit) {
            stream.partialText = text;
          }
        })
        .catch(() => {})
        .finally(() => {
          if (stream.generation === gen) stream.partialInFlight = false;
        });
    }
    return;
  }

  if (!zipformerRecognizer) return;
  zipformerRecognizer.isReady && (() => {
    stream.acceptWaveform({ sampleRate: 16000, samples });
    while (zipformerRecognizer.isReady(stream)) zipformerRecognizer.decode(stream);
  })();
}

export function asrPartial(stream: any): string {
  if (!stream) return "";
  if (isSenseVoiceStream(stream)) {
    if (!stream.endpointHit && stream.speechSamples >= 1600 && !stream.partialText) {
      const full = concatFloat32(stream.speechChunks, stream.speechSamples);
      const text = recognizeOffline(full);
      if (text) stream.partialText = text;
    }
    return stream.partialText.trim();
  }
  if (!zipformerRecognizer) return "";
  const r = zipformerRecognizer.getResult(stream);
  return (r && r.text ? String(r.text) : "").trim();
}

export function asrIsEndpoint(stream: any): boolean {
  if (!stream) return false;
  if (isSenseVoiceStream(stream)) return stream.endpointHit;
  return zipformerRecognizer ? zipformerRecognizer.isEndpoint(stream) : false;
}

export function asrVadSpeechActive(stream: any): boolean | null {
  if (!isSenseVoiceStream(stream)) return null;
  return Boolean(stream.lastVadDetected || stream.inSpeech);
}

export function asrLastEmotionRaw(stream: any): string {
  if (!isSenseVoiceStream(stream)) return "";
  return stream.lastEmotionRaw || "";
}

export function asrTakeFinalSamples(stream: any): Float32Array | null {
  if (!isSenseVoiceStream(stream)) return null;
  if (stream.finalSamples && stream.finalSamples.length > 0) {
    const out = stream.finalSamples;
    stream.finalSamples = null;
    return out;
  }
  if (stream.speechSamples > 0) {
    return concatFloat32(stream.speechChunks, stream.speechSamples);
  }
  return null;
}

export function asrReset(stream: any): void {
  if (!stream) return;
  if (isSenseVoiceStream(stream)) {
    try { stream.vad.reset(); } catch {  }
    stream.vadRem = new Float32Array(0);
    stream.preRoll = new Float32Array(0);
    stream.inSpeech = false;
    stream.lastVadDetected = false;
    stream.speechChunks = [];
    stream.speechSamples = 0;
    stream.lastPartialAtSamples = 0;
    stream.partialText = "";
    stream.lastEmotionRaw = "";
    stream.endpointHit = false;
    stream.finalSamples = null;
    stream.partialInFlight = false;
    stream.generation++;
    return;
  }
  if (zipformerRecognizer) zipformerRecognizer.reset(stream);
}

export function recognizeWhole(samples: Float32Array): string {
  if (!samples?.length) return "";
  if (offlineReady()) {
    const sv = recognizeOffline(samples);
    if (sv) return sv;
  }
  if (!zipformerRecognizer) return "";
  const s = zipformerRecognizer.createStream();
  s.acceptWaveform({ sampleRate: 16000, samples });
  s.acceptWaveform({ sampleRate: 16000, samples: new Float32Array(8000) });
  s.inputFinished();
  while (zipformerRecognizer.isReady(s)) zipformerRecognizer.decode(s);
  const r = zipformerRecognizer.getResult(s);
  return (r && r.text ? String(r.text) : "").trim();
}
