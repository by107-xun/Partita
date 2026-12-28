import type { Segment } from "./segments";
import { dedupeMultiMic, dropPetTalkEcho, type AmbientDevice } from "../phone/multiMic";
import { getAppTimeZone } from "../timezone";

export interface RawLine { atMs: number; text: string; self?: boolean; who?: string; device?: AmbientDevice }

export function linesInWindow(lines: readonly RawLine[], fromMs: number, toMs: number, slackMs = 30_000): RawLine[] {
  return lines
    .filter((l) => l.atMs >= fromMs - slackMs && l.atMs <= toMs + slackMs && l.text.trim() && !/^（没识别出内容）$/.test(l.text.trim()))
    .sort((a, b) => a.atMs - b.atMs);
}

const hms = (ms: number): string => new Date(ms).toLocaleTimeString("zh-CN", { hour12: false, timeZone: getAppTimeZone() });

export function rawText(lines: readonly RawLine[]): string {
  return lines.map((l) => `${hms(l.atMs)} ${l.self ? "他说" : l.who ? `旁边（声音像${l.who}）` : "旁边"}：${l.text.trim()}`).join("\n");
}

export function clipRaw(text: string, max: number): string {
  if (text.length <= max) return text;
  const lines = text.split("\n");
  const out: string[] = [];
  let n = 0;
  const step = Math.max(1, Math.ceil(text.length / max));
  for (let i = 0; i < lines.length; i += step) {
    if (n + lines[i].length + 1 > max) break;
    out.push(lines[i]); n += lines[i].length + 1;
  }
  return `${out.join("\n")}\n（太长，中间隔着取了一部分）`;
}

export async function recordingLines(fromMs: number, toMs: number, from: "phone" | "pc"): Promise<RawLine[]> {
  const out: RawLine[] = [];
  if (from === "phone") try {
    const { phoneRecordingsIn, readTranscript } = await import("../recordings");
    const { pcMicLinesIn, recentPetLines } = await import("../phone/mic");
    for (const c of phoneRecordingsIn(fromMs - 6 * 3600_000, toMs + 60_000)) {
      if (c.state !== "done") continue;
      const t = readTranscript(c.id);
      if ("error" in t) continue;
      for (const l of t.lines) { const at = Date.parse(l.at); if (Number.isFinite(at)) out.push({ atMs: at, text: l.text, device: c.device, ...(l.isOwner ? { self: true } : {}) }); }
    }
    for (const p of pcMicLinesIn(fromMs - 60_000, toMs + 60_000)) {
      out.push({ atMs: p.atMs, text: p.text, device: "pc_mic", ...(p.self ? { self: true } : {}), ...(p.who ? { who: p.who } : {}) });
    }
    const clean = dropPetTalkEcho(dedupeMultiMic(out), recentPetLines(fromMs - 60_000));
    return linesInWindow(clean, fromMs, toMs);
  } catch {  }
  if (from === "pc") try {
    const { screenrecPieces } = await import("../screenrec/recorder");
    for (const p of screenrecPieces(fromMs - 60_000)) out.push({ atMs: p.atMs, text: p.text, ...(p.self ? { self: true } : {}), ...(p.who ? { who: p.who } : {}) });
  } catch {  }
  return linesInWindow(out, fromMs, toMs);
}

export async function rawForSegments(segs: readonly Segment[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const s of segs) {
    if (s.channel !== "recording") continue;
    const lines = await recordingLines(s.at, s.endAt, s.ref.startsWith("phone-mic:") ? "phone" : "pc");
    if (lines.length) out.set(s.id, rawText(lines));
  }
  return out;
}
