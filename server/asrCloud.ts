import fs from "node:fs";
import { dataPath } from "./paths";
import { privacyOn } from "./privacy";

export const CLOUD_ASR_MODELS = [
  { id: "XingChenAGI/XingChenASR-V3.2", name: "XingChenASR（免费）", note: "免费；比较保守，听不清就少出字" },
  { id: "Qwen/Qwen3-ASR-1.7B", name: "Qwen3-ASR（按秒计费）", note: "听得清时最准最快；听不清时会补出整句；每秒 0.00022 元（一小时说话约 0.8 元）" },
] as const;
export type FinalizeMode = "local" | "cloud";
interface Settings { finalize: FinalizeMode; cloudModel: string }
const FILE = () => dataPath("asr-settings.json");
const DEFAULTS: Settings = { finalize: "local", cloudModel: CLOUD_ASR_MODELS[0].id };

let settings: Settings = (() => {
  try {
    const j = JSON.parse(fs.readFileSync(FILE(), "utf8")) as Partial<Settings>;
    return { finalize: j.finalize === "cloud" ? "cloud" : "local", cloudModel: CLOUD_ASR_MODELS.some((m) => m.id === j.cloudModel) ? j.cloudModel! : DEFAULTS.cloudModel };
  } catch { return { ...DEFAULTS }; }
})();
export function asrSettings(): Settings { return { ...settings }; }
let persist = true;
export function asrSettingsForTest(s: Partial<Settings>): void { persist = false; settings = { ...settings, ...s }; }
export function setAsrSettings(p: Partial<Settings>): Settings {
  if (p.finalize === "local" || p.finalize === "cloud") settings.finalize = p.finalize;
  if (p.cloudModel && CLOUD_ASR_MODELS.some((m) => m.id === p.cloudModel)) settings.cloudModel = p.cloudModel;
  if (persist) {
    try { fs.writeFileSync(`${FILE()}.tmp`, JSON.stringify(settings, null, 2), "utf8"); fs.renameSync(`${FILE()}.tmp`, FILE()); }
    catch (e) { console.warn("[耳朵·云端] 设置没存上：", e instanceof Error ? e.message : e); }
  }
  console.log(`[耳朵·云端] 定稿改成：${settings.finalize === "cloud" ? `云端（${settings.cloudModel}）` : "本机"}`);
  return asrSettings();
}

export function finalizeRoute(): { mode: FinalizeMode; why: string } {
  if (settings.finalize !== "cloud") return { mode: "local", why: "" };
  if (privacyOn()) return { mode: "local", why: "隐私模式开着，只用本机" };
  if (!process.env.SILICONFLOW_API_KEY?.trim()) return { mode: "local", why: "没配硅基流动的 key" };
  return { mode: "cloud", why: "" };
}

export function amplify(samples: Float32Array, target = 0.1, maxGain = 12): Float32Array {
  let ss = 0, peak = 0;
  for (const v of samples) { ss += v * v; peak = Math.max(peak, Math.abs(v)); }
  const rms = Math.sqrt(ss / Math.max(1, samples.length));
  const g = Math.max(1, Math.min(maxGain, target / Math.max(rms, 1e-6), 0.98 / Math.max(peak, 1e-6)));
  if (g === 1) return samples;
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * g;
  return out;
}

export function wavOf(samples: Float32Array, rate = 16000): Buffer {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write("WAVE", 8);
  b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  return b;
}

export function cloudTimeoutMs(samplesLen: number): number {
  return Math.min(4000, 1500 + 100 * (samplesLen / 16000));
}

export async function recognizeCloud(samples: Float32Array, timeoutMs: number, fetcher: typeof fetch = fetch, modelOverride?: string): Promise<string | null> {
  const key = process.env.SILICONFLOW_API_KEY?.trim();
  if (!key || !samples.length) return null;
  try {
    const fd = new FormData();
    fd.append("model", modelOverride?.trim() || settings.cloudModel);
    fd.append("file", new Blob([wavOf(amplify(samples))], { type: "audio/wav" }), "mic.wav");
    const r = await fetcher("https://api.siliconflow.cn/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: fd, signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) { console.warn(`[耳朵·云端] 硅基返回 ${r.status}（这句退回本机 / 流式）`); return null; }
    return String(((await r.json()) as { text?: unknown }).text ?? "").trim();
  } catch (e) {
    console.warn(`[耳朵·云端] 没认成（${e instanceof Error ? e.message : e}），这句退回本机 / 流式`);
    return null;
  }
}
