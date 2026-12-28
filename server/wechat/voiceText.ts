import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { offlineReady, recognizeOfflineAsync } from "../asr-offline";
import { dataPath } from "../paths";
import { writeFileAtomic } from "../system/atomicWrite";
import { WX_TYPE, type WxMessage } from "./pullClient";

export interface VoiceText { text: string; at: number; sec: number; skipped?: string }

export const VOICE_BATCH_BUDGET_MS = 20_000;
export const VOICE_MAX_MS = 65_000;

const MAX_VOICE_CACHE_ENTRIES = 6000;
let cache: Map<string, VoiceText> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
const file = () => dataPath("wechat-media", "voice-text.json");
function trimVoiceCache(m: Map<string, VoiceText>): void {
  while (m.size > MAX_VOICE_CACHE_ENTRIES) {
    const oldest = m.keys().next().value;
    if (oldest === undefined) break;
    m.delete(oldest);
  }
}
function load(): Map<string, VoiceText> {
  if (cache) return cache;
  cache = new Map();
  try {
    for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(file(), "utf8")) as Record<string, VoiceText>)) {
      if (v && typeof v === "object") cache.set(k, v);
    }
    trimVoiceCache(cache);
  } catch {  }
  return cache;
}
function flushSaveNow(): void {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  const mem = load();
  try {
    try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(file(), "utf8")) as Record<string, VoiceText>)) if (v && typeof v === "object" && !mem.has(k)) mem.set(k, v); } catch {  }
    trimVoiceCache(mem);
    writeFileAtomic(file(), JSON.stringify(Object.fromEntries(mem)));
  } catch (e) { console.warn("[微信·语音] 存转写结果失败：", e instanceof Error ? e.message : e); }
}
function save(): void {
  trimVoiceCache(load());
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; flushSaveNow(); }, 1500);
  saveTimer.unref?.();
}
export function _setVoiceCache(entries: Record<string, VoiceText> | null): void {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  cache = entries ? new Map(Object.entries(entries)) : null;
}

export function voiceTextOf(m: Pick<WxMessage, "voice">): VoiceText | undefined { return m.voice ? load().get(m.voice.path) : undefined; }

export function voiceLine(m: Pick<WxMessage, "voice">, look: (m: Pick<WxMessage, "voice">) => VoiceText | undefined = voiceTextOf): string {
  const sec = m.voice ? Math.max(1, Math.round(m.voice.ms / 1000)) : 0;
  const len = sec ? `${sec} 秒` : "";
  const e = look(m);
  if (!e) return `[语音${len ? ` ${len}` : ""}·还没转成文字]`;
  if (e.skipped) return `[语音${len ? ` ${len}` : ""}·没转成：${e.skipped}]`;
  return e.text ? `[语音${len ? ` ${len}` : ""}] 说的是：「${e.text.replace(/「/g, "『").replace(/」/g, "』")}」` : `[语音${len ? ` ${len}` : ""}·没听出字]`;
}

export function readableWxContent(
  m: Pick<WxMessage, "type" | "content" | "voice">,
  look: (m: Pick<WxMessage, "voice">) => VoiceText | undefined = voiceTextOf,
): string {
  if (m.type === WX_TYPE.VOICE && m.voice) return voiceLine(m, look);
  return m.content ?? "";
}

export function voicePreviewContent(
  m: Pick<WxMessage, "type" | "content" | "voice">,
  look: (m: Pick<WxMessage, "voice">) => VoiceText | undefined = voiceTextOf,
): string {
  if (m.type === WX_TYPE.VOICE && m.voice) {
    const e = look(m);
    if (e && !e.skipped && e.text) return `[语音] ${e.text}`;
    return voiceLine(m, look);
  }
  return m.content ?? "";
}

export function spokenOrTextContent(
  m: Pick<WxMessage, "type" | "content" | "voice">,
  look: (m: Pick<WxMessage, "voice">) => VoiceText | undefined = voiceTextOf,
): string {
  if (m.type === WX_TYPE.VOICE) return m.voice ? (look(m)?.text?.trim() ?? "") : "";
  return m.content ?? "";
}

export interface VoiceDeps {
  fetchAudio(m: WxMessage, chatId: string): Promise<Buffer>;
  decode(audio: Buffer): Promise<Float32Array>;
  recognize(samples: Float32Array): Promise<string | null>;
  now?: () => number;
}

export async function transcribeVoices(msgs: readonly WxMessage[], chatId: string, deps: VoiceDeps, budgetMs = VOICE_BATCH_BUDGET_MS): Promise<number> {
  if (process.env.PARTITA_WECHAT_VOICE_TEXT === "0") return 0;
  const now = deps.now ?? Date.now;
  const deadline = now() + budgetMs;
  const c = load();
  let n = 0, dirty = false;
  for (const m of msgs) {
    if (!m.voice || c.has(m.voice.path)) continue;
    if (now() > deadline) break;
    const sec = Math.round(m.voice.ms / 1000);
    if (m.voice.ms > VOICE_MAX_MS) { c.set(m.voice.path, { text: "", at: now(), sec, skipped: "太长" }); dirty = true; continue; }
    let samples: Float32Array;
    try { samples = await deps.decode(await deps.fetchAudio(m, chatId)); }
    catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const transient = /HTTP 5\d\d|AbortError|timeout|ECONNREFUSED|ECONNRESET|fetch failed/i.test(msg);
      if (!transient) {
        c.set(m.voice.path, { text: "", at: now(), sec, skipped: "取不到音频" });
        dirty = true;
      }
      console.warn(`[微信·语音] 取 / 解音频失败${transient ? "（临时故障，下批重试）" : ""}：`, msg);
      continue;
    }
    const text = await deps.recognize(samples);
    if (text === null) break;
    c.set(m.voice.path, { text: text.trim(), at: now(), sec });
    dirty = true; n++;
  }
  if (dirty) save();
  return n;
}

export function prodVoiceDeps(dashboardUrl: string, ffmpeg: string, token = ""): VoiceDeps {
  return {
    async fetchAudio(m, chatId) {
      const v = m.voice!;
      const u = `${dashboardUrl.replace(/\/+$/, "")}/api/voice?path=${encodeURIComponent(v.path)}&create_time=${m.ts}&local_id=${v.localId}&chat=${encodeURIComponent(chatId)}`;
      const headers: Record<string, string> = {};
      if (token.trim()) headers.Authorization = `Bearer ${token.trim()}`;
      const r = await fetch(u, { headers, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    },
    decode(audio) {
      return new Promise((resolve, reject) => {
        const p = spawn(ffmpeg, ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-f", "f32le", "-ac", "1", "-ar", "16000", "pipe:1"], { windowsHide: true });
        const out: Buffer[] = [];
        p.stdout.on("data", (b: Buffer) => out.push(b));
        p.stderr.resume();
        const t = setTimeout(() => p.kill(), 20_000);
        p.on("error", (e) => { clearTimeout(t); reject(e); });
        p.on("close", (code) => {
          clearTimeout(t);
          const buf = Buffer.concat(out);
          if (code !== 0 || buf.length < 4) return reject(new Error(`ffmpeg 退出码 ${code}`));
          resolve(new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4)).slice());
        });
        p.stdin.on("error", () => {  });
        p.stdin.end(audio);
      });
    },
    async recognize(samples) {
      if (!offlineReady()) return null;
      return recognizeOfflineAsync(samples);
    },
  };
}
