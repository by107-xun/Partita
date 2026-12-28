import fs from "node:fs";
import { modelPath } from "./paths";
import { loadOptionalPackage } from "./system/optionalModules";

const getSherpa = () => loadOptionalPackage<any>("sherpa-onnx-node", "voice-local");

const MODEL_FILE = modelPath("gtcrn_simple.onnx");

let denoiser: any = null;
let tried = false;

export interface SignalNoiseStats {
  peakRms: number;
  noiseFloorRms: number;
  snrDb: number;
  noisy: boolean;
}

export function estimateAudioSnr(samples: Float32Array, sampleRate = 16000): SignalNoiseStats {
  const frameLen = Math.max(160, Math.round(sampleRate * 0.02));
  if (samples.length < frameLen * 3) {
    let sq = 0;
    for (let i = 0; i < samples.length; i++) sq += samples[i] * samples[i];
    const rms = samples.length ? Math.sqrt(sq / samples.length) : 0;
    return { peakRms: rms, noiseFloorRms: rms, snrDb: 20, noisy: false };
  }
  const frameRms: number[] = [];
  for (let off = 0; off + frameLen <= samples.length; off += frameLen) {
    let sq = 0;
    for (let i = 0; i < frameLen; i++) {
      const v = samples[off + i];
      sq += v * v;
    }
    frameRms.push(Math.sqrt(sq / frameLen));
  }
  frameRms.sort((a, b) => a - b);
  const lowIdx = Math.min(frameRms.length - 1, Math.floor(frameRms.length * 0.2));
  const highIdx = Math.min(frameRms.length - 1, Math.floor(frameRms.length * 0.92));
  const noiseFloorRms = frameRms[lowIdx];
  const peakRms = frameRms[highIdx];
  const snrDb = 20 * Math.log10((peakRms + 1e-6) / (noiseFloorRms + 1e-6));
  const noisy = (noiseFloorRms >= 0.004 && snrDb < 15) || (peakRms > 0.004 && peakRms < 0.032 && noiseFloorRms >= 0.0025);
  return { peakRms, noiseFloorRms, snrDb, noisy };
}

export function initAudioEnhance(): boolean {
  if (process.env.PARTITA_GTCRN_DENOISE === "0") return false;
  if (denoiser) return true;
  if (tried) return false;
  tried = true;
  if (!fs.existsSync(MODEL_FILE)) {
    return false;
  }
  const sherpa = getSherpa();
  if (!sherpa?.OfflineSpeechDenoiser) {
    return false;
  }
  try {
    denoiser = new sherpa.OfflineSpeechDenoiser({
      model: {
        gtcrn: { model: MODEL_FILE },
        numThreads: 1,
        debug: 0,
        provider: "cpu",
      },
    });
    console.log("[语音降噪] GTCRN 神经降噪模型已加载（0.5MB CPU）");
    return true;
  } catch (e) {
    console.warn("[语音降噪] GTCRN 加载失败（自动直通原音频）：", e instanceof Error ? e.message : e);
    denoiser = null;
    return false;
  }
}

export function audioEnhanceReady(): boolean {
  return denoiser !== null;
}

export interface DenoiseResult {
  samples: Float32Array;
  applied: boolean;
  stats: SignalNoiseStats;
}

export function denoiseForAsr(
  samples: Float32Array,
  opts?: { sampleRate?: number; force?: boolean },
): DenoiseResult {
  const sampleRate = opts?.sampleRate ?? 16000;
  const stats = estimateAudioSnr(samples, sampleRate);
  if (process.env.PARTITA_GTCRN_DENOISE === "0") {
    return { samples, applied: false, stats };
  }
  if (samples.length < Math.round(sampleRate * 0.25) || samples.length > sampleRate * 45) {
    return { samples, applied: false, stats };
  }
  if (!opts?.force && !stats.noisy) {
    return { samples, applied: false, stats };
  }
  if (!denoiser && !initAudioEnhance()) {
    return { samples, applied: false, stats };
  }
  try {
    const out = denoiser.run({ samples, sampleRate });
    if (out?.samples && out.samples.length > 0) {
      const arr = out.samples instanceof Float32Array ? out.samples : new Float32Array(out.samples);
      return { samples: arr, applied: true, stats };
    }
  } catch {  }
  return { samples, applied: false, stats };
}
