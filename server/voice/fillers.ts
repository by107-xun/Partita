import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";
import { getTtsConfig, ttsReady, ttsSynthesize, type SynthResult, type TtsConfig } from "../tts";

export const DEFAULT_FILLER_PHRASES = [
  "嗯，我看一下…",
  "稍等，我查一下…",
  "嗯…让我想一下",
] as const;

export const DEFAULT_FILLER_DELAY_MS = 1200;
export const FILLER_COOLDOWN_MS = 12_000;

export interface CachedFillerClip {
  phrase: string;
  format: SynthResult["format"];
  dataB64: string;
  updatedAt: number;
}

let cacheDirOverride: string | null = null;
let memCache = new Map<string, CachedFillerClip>();
let warmingKeys = new Set<string>();
let rrIndex = 0;
let lastFillerSentAt = 0;

export function _setFillerCacheDirForTest(dir: string | null): void {
  cacheDirOverride = dir;
  memCache = new Map();
  warmingKeys = new Set();
  rrIndex = 0;
  lastFillerSentAt = 0;
}

function fillerBaseDir(): string {
  return cacheDirOverride ?? dataPath("tts-cache", "fillers");
}

export function fillerDelayMs(): number {
  const raw = process.env.PARTITA_VOICE_FILLER_DELAY_MS;
  if (raw === undefined || raw === "") return DEFAULT_FILLER_DELAY_MS;
  const n = Math.round(Number(raw));
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_FILLER_DELAY_MS;
}

export function fillerVoiceCacheKey(cfg: TtsConfig = getTtsConfig()): string {
  const ref = cfg.sovits?.refs?.neutral?.audioPath || cfg.sovits?.refs?.default?.audioPath || "";
  const raw = [
    cfg.engine,
    cfg.voice || "",
    cfg.cloud?.provider || "",
    cfg.localOpenAi?.enabled ? `${cfg.localOpenAi.model}:${cfg.localOpenAi.voice}` : "",
    ref,
  ].join("|");
  return crypto.createHash("sha1").update(raw).digest("hex").slice(0, 12);
}

function clipPath(voiceKey: string, idx: number): string {
  return path.join(fillerBaseDir(), voiceKey, `filler_${idx}.json`);
}

function loadClip(voiceKey: string, idx: number): CachedFillerClip | null {
  const memKey = `${voiceKey}:${idx}`;
  const hit = memCache.get(memKey);
  if (hit) return hit;
  const p = clipPath(voiceKey, idx);
  try {
    if (!fs.existsSync(p)) return null;
    const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<CachedFillerClip>;
    if (typeof parsed.dataB64 === "string" && parsed.dataB64.length > 16 && (parsed.format === "mp3" || parsed.format === "wav")) {
      const clip: CachedFillerClip = {
        phrase: String(parsed.phrase || DEFAULT_FILLER_PHRASES[idx] || ""),
        format: parsed.format,
        dataB64: parsed.dataB64,
        updatedAt: Number(parsed.updatedAt || Date.now()),
      };
      memCache.set(memKey, clip);
      return clip;
    }
  } catch {  }
  return null;
}

function saveClip(voiceKey: string, idx: number, clip: CachedFillerClip): void {
  memCache.set(`${voiceKey}:${idx}`, clip);
  try {
    const p = clipPath(voiceKey, idx);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(clip), "utf8");
    fs.renameSync(tmp, p);
  } catch {  }
}

export async function warmVoiceFillerCache(
  opts: {
    cfg?: TtsConfig;
    synth?: (text: string) => Promise<SynthResult>;
  } = {},
): Promise<number> {
  if (!opts.synth && !ttsReady()) return 0;
  const cfg = opts.cfg ?? getTtsConfig();
  const key = fillerVoiceCacheKey(cfg);
  if (warmingKeys.has(key)) return 0;
  warmingKeys.add(key);
  let created = 0;
  try {
    const synthFn = opts.synth ?? ((text: string) => ttsSynthesize(text, "neutral"));
    for (let i = 0; i < DEFAULT_FILLER_PHRASES.length; i++) {
      if (loadClip(key, i)) continue;
      try {
        const res = await synthFn(DEFAULT_FILLER_PHRASES[i]);
        if (res?.dataB64) {
          saveClip(key, i, {
            phrase: DEFAULT_FILLER_PHRASES[i],
            format: res.format,
            dataB64: res.dataB64,
            updatedAt: Date.now(),
          });
          created++;
        }
      } catch {
      }
    }
  } finally {
    warmingKeys.delete(key);
  }
  return created;
}

export function pickCachedVoiceFiller(opts: {
  cfg?: TtsConfig;
  triggerWarmOnMiss?: boolean;
} = {}): CachedFillerClip | null {
  const cfg = opts.cfg ?? getTtsConfig();
  const key = fillerVoiceCacheKey(cfg);
  for (let offset = 0; offset < DEFAULT_FILLER_PHRASES.length; offset++) {
    const idx = (rrIndex + offset) % DEFAULT_FILLER_PHRASES.length;
    const hit = loadClip(key, idx);
    if (hit) {
      rrIndex = (idx + 1) % DEFAULT_FILLER_PHRASES.length;
      return hit;
    }
  }
  if (opts.triggerWarmOnMiss !== false) {
    void warmVoiceFillerCache({ cfg });
  }
  return null;
}

export interface FillerScheduleHandle {
  cancel: () => void;
  fired: () => boolean;
}

export function scheduleThinkingVoiceFiller(opts: {
  gen: number;
  getCurrentGen: () => number;
  isMuted: () => boolean;
  hasSpoken: () => boolean;
  onEmit: (clip: CachedFillerClip) => void;
  delayMs?: number;
  cooldownMs?: number;
  now?: () => number;
  cfg?: TtsConfig;
}): FillerScheduleHandle {
  const delay = opts.delayMs ?? fillerDelayMs();
  const cooldown = opts.cooldownMs ?? FILLER_COOLDOWN_MS;
  const nowFn = opts.now ?? (() => Date.now());
  let cancelled = false;
  let didFire = false;
  if (delay <= 0) {
    return { cancel: () => { cancelled = true; }, fired: () => false };
  }
  const timer = setTimeout(() => {
    if (cancelled) return;
    if (opts.getCurrentGen() !== opts.gen) return;
    if (opts.isMuted() || opts.hasSpoken()) return;
    const now = nowFn();
    if (lastFillerSentAt > 0 && now - lastFillerSentAt < cooldown) return;
    const clip = pickCachedVoiceFiller({ cfg: opts.cfg, triggerWarmOnMiss: true });
    if (!clip) return;
    lastFillerSentAt = now;
    didFire = true;
    opts.onEmit(clip);
  }, delay);
  timer.unref?.();

  return {
    cancel: () => {
      cancelled = true;
      clearTimeout(timer);
    },
    fired: () => didFire,
  };
}
