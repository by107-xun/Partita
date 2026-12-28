import fs from "node:fs";
import path from "node:path";
import { dataPath, modelPath } from "./paths";
import { denoiseForAsr } from "./audioEnhance";
import { loadOptionalPackage } from "./system/optionalModules";

const getSherpa = () => loadOptionalPackage<any>("sherpa-onnx-node", "voice-local");

export function resolveSpeakerModelPath(): { path: string; quantizedInt8: boolean } {
  const custom = process.env.PARTITA_SPEAKER_MODEL?.trim();
  if (custom) {
    const resolved = path.isAbsolute(custom) ? custom : modelPath(custom);
    return { path: resolved, quantizedInt8: /int8/i.test(path.basename(resolved)) };
  }
  const int8Path = modelPath("speaker-campplus-int8.onnx");
  const fp32Path = modelPath("speaker.onnx");
  if (process.env.PARTITA_SPEAKER_INT8 === "1" && fs.existsSync(int8Path)) {
    return { path: int8Path, quantizedInt8: true };
  }
  if (fs.existsSync(fp32Path)) {
    return { path: fp32Path, quantizedInt8: false };
  }
  if (fs.existsSync(int8Path)) {
    return { path: int8Path, quantizedInt8: true };
  }
  return { path: fp32Path, quantizedInt8: false };
}

const RESOLVED_MODEL = resolveSpeakerModelPath();
const MODEL = RESOLVED_MODEL.path;
const PROFILE = dataPath("owner-voiceprint.json");

let extractor: any = null;

export interface SpeakerModelStatus {
  modelPath: string;
  modelName: string;
  quantizedInt8: boolean;
  loaded: boolean;
  dim: number;
  hasOwner: boolean;
  hasWechat: boolean;
  hasWatch: boolean;
}

export function speakerModelStatus(): SpeakerModelStatus {
  const resolved = resolveSpeakerModelPath();
  return {
    modelPath: resolved.path,
    modelName: path.basename(resolved.path),
    quantizedInt8: resolved.quantizedInt8,
    loaded: Boolean(extractor),
    dim: Number(extractor?.dim ?? 0),
    hasOwner: Boolean(loadOwner()),
    hasWechat: Boolean(loadOwnerWechat()),
    hasWatch: Boolean(loadOwnerWatch()),
  };
}

export function initSpeaker(): boolean {
  if (!fs.existsSync(MODEL)) {
    console.log(`[声纹] 声纹模型还没下载，认不出谁在说话（放这儿：${MODEL}）`);
    return false;
  }
  try {
    const sherpa = getSherpa();
    if (!sherpa) {
      console.log("[声纹] 本地语音引擎模块（voice-local）尚未安装，暂不启用本地声纹核人");
      return false;
    }
    extractor = new sherpa.SpeakerEmbeddingExtractor({ model: MODEL, numThreads: 1, provider: "cpu", debug: 0 });
    console.log(`[声纹] 模型已加载（${path.basename(MODEL)} · 3D-Speaker CAM++，维度 ${extractor.dim}）`);
    return true;
  } catch (e) {
    console.error("[声纹] 模型加载失败：", e);
    extractor = null;
    return false;
  }
}
export function embed(samples: Float32Array, sampleRate = 16000): Float32Array | null {
  if (!extractor) return null;
  const input = process.env.PARTITA_SPEAKER_DENOISE === "0"
    ? samples
    : denoiseForAsr(samples, { sampleRate }).samples;
  const s = extractor.createStream();
  s.acceptWaveform({ sampleRate, samples: input });
  s.inputFinished();
  if (!extractor.isReady(s)) return null;
  return extractor.compute(s);
}

export { cosine } from "./vecMath";

interface CachedVec { path: string; mtimeMs: number; vec: Float32Array | null }
let ownerCache: CachedVec | null = null;
let ownerWechatCache: CachedVec | null = null;
let ownerWatchCache: CachedVec | null = null;

function readVecCached(p: string, prev: CachedVec | null): CachedVec {
  try {
    const st = fs.statSync(p);
    if (prev && prev.path === p && prev.mtimeMs === st.mtimeMs) return prev;
    const arr = JSON.parse(fs.readFileSync(p, "utf8"));
    const vec = Array.isArray(arr) && arr.length > 0 ? new Float32Array(arr) : null;
    return { path: p, mtimeMs: st.mtimeMs, vec };
  } catch {
    return { path: p, mtimeMs: -1, vec: null };
  }
}

export function saveOwner(v: Float32Array): void {
  fs.writeFileSync(PROFILE, JSON.stringify(Array.from(v)));
  ownerCache = null;
}
export function loadOwner(): Float32Array | null {
  ownerCache = readVecCached(PROFILE, ownerCache);
  return ownerCache.vec;
}
const PROFILE_WECHAT = dataPath("owner-voiceprint-wechat.json");
export function saveOwnerWechat(v: ArrayLike<number>): void {
  fs.writeFileSync(PROFILE_WECHAT, JSON.stringify(Array.from(v)));
  ownerWechatCache = null;
}
export function loadOwnerWechat(): Float32Array | null {
  ownerWechatCache = readVecCached(PROFILE_WECHAT, ownerWechatCache);
  return ownerWechatCache.vec;
}
let watchProfileOverride: string | null = null;
export function _setWatchProfilePath(p: string | null): void { watchProfileOverride = p; ownerWatchCache = null; }
const watchProfilePath = (): string => watchProfileOverride ?? dataPath("owner-voiceprint-watch.json");

function normalizeUnit(v: ArrayLike<number>): Float32Array {
  const out = new Float32Array(v.length);
  let sum = 0;
  for (let i = 0; i < v.length; i++) { const x = Number(v[i]) || 0; out[i] = x; sum += x * x; }
  const norm = Math.sqrt(sum) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= norm;
  return out;
}

export function saveOwnerWatch(v: ArrayLike<number>): Float32Array {
  const u = normalizeUnit(v);
  fs.writeFileSync(watchProfilePath(), JSON.stringify(Array.from(u)));
  ownerWatchCache = null;
  return u;
}
export function loadOwnerWatch(): Float32Array | null {
  ownerWatchCache = readVecCached(watchProfilePath(), ownerWatchCache);
  return ownerWatchCache.vec;
}
export function updateOwnerWatch(v: ArrayLike<number>): Float32Array {
  const cur = loadOwnerWatch();
  const next = normalizeUnit(v);
  if (!cur || cur.length !== next.length) return saveOwnerWatch(next);
  const blended = new Float32Array(next.length);
  for (let i = 0; i < next.length; i++) blended[i] = cur[i] * 0.85 + next[i] * 0.15;
  return saveOwnerWatch(blended);
}
export function hasOwnerWatch(): boolean {
  return fs.existsSync(watchProfilePath());
}
export function ownerWatchUpdatedAt(): number {
  try { return Math.round(fs.statSync(watchProfilePath()).mtimeMs); } catch { return 0; }
}
export function clearOwnerWatch(): boolean {
  const p = watchProfilePath();
  ownerWatchCache = null;
  if (!fs.existsSync(p)) return false;
  try { fs.unlinkSync(p); return true; } catch { return false; }
}
export function hasOwner(): boolean {
  return fs.existsSync(PROFILE);
}
