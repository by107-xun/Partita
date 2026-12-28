import fs from "node:fs";
import path from "node:path";
import type { CloudTtsProvider, SovitsRef } from "../shared/protocol";

export const CLOUD_PROVIDERS: Record<CloudTtsProvider, { name: string; env: string }> = {
  mimo: { name: "小米 MiMo", env: "MIMO_API_KEY" },
  siliconflow: { name: "硅基流动", env: "SILICONFLOW_API_KEY" },
};

export function cloudKeySet(p: CloudTtsProvider, env: NodeJS.ProcessEnv = process.env): boolean {
  return !!env[CLOUD_PROVIDERS[p].env]?.trim();
}

const AUDIO_MIME: Record<string, string> = { ".wav": "audio/wav", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".opus": "audio/ogg", ".flac": "audio/flac", ".m4a": "audio/mp4" };

const MAX_REF_CACHE = 32;
const refCache = new Map<string, { mtime: number; uri: string }>();
export function refDataUri(audioPath: string): string {
  const mtime = fs.statSync(audioPath).mtimeMs;
  const hit = refCache.get(audioPath);
  if (hit && hit.mtime === mtime) return hit.uri;
  const mime = AUDIO_MIME[path.extname(audioPath).toLowerCase()] ?? "audio/wav";
  const uri = `data:${mime};base64,${fs.readFileSync(audioPath).toString("base64")}`;
  if (refCache.has(audioPath)) refCache.delete(audioPath);
  else if (refCache.size >= MAX_REF_CACHE) {
    const oldest = refCache.keys().next().value;
    if (oldest !== undefined) refCache.delete(oldest);
  }
  refCache.set(audioPath, { mtime, uri });
  return uri;
}

export function cloudRequest(p: CloudTtsProvider, text: string, refUri: string, promptText: string, key: string): { url: string; init: RequestInit } {
  const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  if (p === "mimo") {
    return {
      url: "https://api.xiaomimimo.com/v1/chat/completions",
      init: {
        method: "POST", headers,
        body: JSON.stringify({
          model: "mimo-v2.5-tts-voiceclone",
          messages: [{ role: "user", content: "" }, { role: "assistant", content: text }],
          audio: { format: "wav", voice: refUri },
        }),
      },
    };
  }
  return {
    url: "https://api.siliconflow.cn/v1/audio/speech",
    init: {
      method: "POST", headers,
      body: JSON.stringify({
        model: "FunAudioLLM/CosyVoice2-0.5B", voice: "", input: text, response_format: "mp3",
        references: [{ audio: refUri, text: promptText }],
      }),
    },
  };
}

export async function cloudSynth(
  p: CloudTtsProvider, text: string, ref: SovitsRef | null,
  opts: { timeoutMs: number; fetcher?: typeof fetch; env?: NodeJS.ProcessEnv },
): Promise<{ dataB64: string; format: string }> {
  const name = CLOUD_PROVIDERS[p]?.name ?? p;
  const key = (opts.env ?? process.env)[CLOUD_PROVIDERS[p]?.env ?? ""]?.trim();
  if (!key) throw new Error(`${name} 还没配 key`);
  if (!ref?.audioPath) throw new Error("还没配参考音");
  if (p === "siliconflow" && !ref.promptText?.trim()) throw new Error("硅基流动要参考音里说的原话，这条参考音没填");
  const { url, init } = cloudRequest(p, text, refDataUri(ref.audioPath), ref.promptText || "", key);
  let res: Response;
  try {
    res = await (opts.fetcher ?? fetch)(url, { ...init, signal: AbortSignal.timeout(opts.timeoutMs) });
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new Error(timedOut ? `${name} ${Math.round(opts.timeoutMs / 1000)} 秒没回来` : `连不上 ${name}：${e instanceof Error ? e.message : String(e)}`);
  }
  if (!res.ok) {
    let detail = ""; try { detail = (await res.text()).slice(0, 200); } catch {  }
    throw new Error(`${name} HTTP ${res.status} ${detail}`);
  }
  if (p === "mimo") {
    const j = await res.json() as { choices?: { message?: { audio?: { data?: string } } }[] };
    const data = j.choices?.[0]?.message?.audio?.data;
    if (!data) throw new Error(`${name} 回来里没有声音`);
    return { dataB64: data, format: "audio/wav" };
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error(`${name} 返回空音频`);
  return { dataB64: buf.toString("base64"), format: "audio/mpeg" };
}

export const CLOUD_FAILS_TO_REST = 2;
export const CLOUD_REST_MS = 10 * 60_000;
let fails = 0;
let restUntil = 0;
export function cloudResting(now = Date.now()): boolean { return now < restUntil; }
export function noteCloudResult(ok: boolean, now = Date.now()): boolean {
  if (ok) { fails = 0; return false; }
  if (++fails < CLOUD_FAILS_TO_REST) return false;
  fails = 0; restUntil = now + CLOUD_REST_MS;
  return true;
}
export function resetCloudRest(): void { fails = 0; restUntil = 0; }

export interface VoiceLock { engine: "cloud" | "msedge" | null }
export const LOCKED_CLOUD_TIMEOUT_MS = 20_000;
export class VoiceLockBroken extends Error {}
export function voiceStep(lock: VoiceLock): "cloud-first" | "cloud-only" | "edge" {
  return lock.engine === "cloud" ? "cloud-only" : lock.engine === "msedge" ? "edge" : "cloud-first";
}
