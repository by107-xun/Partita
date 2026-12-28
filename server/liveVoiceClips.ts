import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import type { LiveVoiceClipView, PersonUtteranceSample } from "../shared/protocol";
import { checkAccess } from "./access";
import { dataPath } from "./paths";
import { peopleDb } from "./people";
import { privacyOn } from "./privacy";

const SAMPLE_RATE = 16000;
const MIN_SAMPLES = Math.floor(SAMPLE_RATE * 0.7);
const MAX_SAMPLES = SAMPLE_RATE * 10;
export const MAX_LIVE_CLIPS_PER_PERSON = 3;

let overrideDir: string | null = null;
export function _setLiveVoiceClipsDirForTest(dir: string | null): void {
  overrideDir = dir;
}

export function liveVoiceClipsDir(): string {
  return overrideDir ?? dataPath("live-voice-clips");
}

export function encodePcm16Wav(samples: Float32Array, sampleRate = SAMPLE_RATE): Buffer {
  const len = Math.min(samples.length, MAX_SAMPLES);
  const dataBytes = len * 2;
  const buf = Buffer.allocUnsafe(44 + dataBytes);
  buf.write("RIFF", 0, 4, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, 4, "ascii");
  buf.write("fmt ", 12, 4, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, 4, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < len; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(v < 0 ? Math.round(v * 32768) : Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

function safeUnlink(fileName: string): void {
  if (!fileName || /[/\\]/.test(fileName)) return;
  try {
    const full = path.join(liveVoiceClipsDir(), fileName);
    if (fs.existsSync(full)) fs.unlinkSync(full);
  } catch {  }
}

export function saveLiveVoiceClip(
  personId: number,
  samples: Float32Array,
  text: string,
  peakRms = 0,
  now = Date.now(),
): number {
  const db = peopleDb();
  if (!db || privacyOn() || !personId || samples.length < MIN_SAMPLES) return 0;
  try {
    const dir = liveVoiceClipsDir();
    fs.mkdirSync(dir, { recursive: true });
    const sliceLen = Math.min(samples.length, MAX_SAMPLES);
    const durationMs = Math.round((sliceLen / SAMPLE_RATE) * 1000);
    const file = `p${personId}_${now}_${Math.random().toString(36).slice(2, 7)}.wav`;
    const wav = encodePcm16Wav(samples.length > sliceLen ? samples.subarray(0, sliceLen) : samples);
    fs.writeFileSync(path.join(dir, file), wav);
    const r = db.prepare(
      "insert into live_voice_clips (person_id, file, text, duration_ms, peak_rms, captured_at) values (?, ?, ?, ?, ?, ?)",
    ).run(personId, file, (text || "").replace(/\s+/g, " ").trim().slice(0, 120), durationMs, peakRms, new Date(now).toISOString());
    const id = Number(r.lastInsertRowid);

    const existing = db.prepare(
      "select id, file, duration_ms, peak_rms from live_voice_clips where person_id = ? order by id desc",
    ).all(personId) as { id: number; file: string; duration_ms: number; peak_rms: number }[];
    if (existing.length > MAX_LIVE_CLIPS_PER_PERSON) {
      const newest = existing[0];
      const rest = existing.slice(1).sort((a, b) => (b.duration_ms * (0.2 + b.peak_rms)) - (a.duration_ms * (0.2 + a.peak_rms)));
      const drop = rest.slice(MAX_LIVE_CLIPS_PER_PERSON - 1);
      for (const d of drop) {
        if (d.id === newest.id) continue;
        db.prepare("delete from live_voice_clips where id = ?").run(d.id);
        safeUnlink(d.file);
      }
    }
    return id;
  } catch (e) {
    console.warn("[人物库] 保存电脑麦试听片段失败（不影响声纹）：", e instanceof Error ? e.message : e);
    return 0;
  }
}

export function listLiveVoiceClips(personId: number): LiveVoiceClipView[] {
  const db = peopleDb();
  if (!db || !personId) return [];
  try {
    const dir = liveVoiceClipsDir();
    const rows = db.prepare(
      "select id, file, text, duration_ms, captured_at from live_voice_clips where person_id = ? order by id desc limit ?",
    ).all(personId, MAX_LIVE_CLIPS_PER_PERSON) as { id: number; file: string; text: string; duration_ms: number; captured_at: string }[];
    return rows
      .filter((r) => r.file && !/[/\\]/.test(r.file) && fs.existsSync(path.join(dir, r.file)))
      .map((r) => ({ id: r.id, text: r.text, durationMs: r.duration_ms, capturedAt: r.captured_at }));
  } catch { return []; }
}

export function countLiveVoiceClipsByPerson(): Map<number, number> {
  const out = new Map<number, number>();
  const db = peopleDb();
  if (!db) return out;
  try {
    const dir = liveVoiceClipsDir();
    for (const r of db.prepare("select person_id, file from live_voice_clips").all() as { person_id: number; file: string }[]) {
      if (r.file && !/[/\\]/.test(r.file) && fs.existsSync(path.join(dir, r.file))) {
        out.set(r.person_id, (out.get(r.person_id) ?? 0) + 1);
      }
    }
  } catch {  }
  return out;
}

export function recentPersonUtterances(personId: number, limit = 5): PersonUtteranceSample[] {
  const db = peopleDb();
  if (!db || !personId) return [];
  try {
    return (db.prepare(
      "select text, heard_at from utterances where person_id = ? and blocked = 0 order by id desc limit ?",
    ).all(personId, limit) as { text: string; heard_at: string }[]).map((r) => ({
      text: r.text.slice(0, 120),
      heardAt: r.heard_at,
    }));
  } catch { return []; }
}

export function deleteLiveVoiceClipsFor(personId: number): void {
  const db = peopleDb();
  if (!db || !personId) return;
  try {
    const rows = db.prepare("select file from live_voice_clips where person_id = ?").all(personId) as { file: string }[];
    for (const r of rows) safeUnlink(r.file);
    db.prepare("delete from live_voice_clips where person_id = ?").run(personId);
  } catch {  }
}

export function wipeLiveVoiceClips(): void {
  try {
    const dir = liveVoiceClipsDir();
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  } catch {  }
}

export function serveLiveVoiceClip(req: http.IncomingMessage, res: http.ServerResponse): void {
  const gate = checkAccess({ remoteAddress: req.socket.remoteAddress, origin: req.headers.origin, url: req.url });
  if (!gate.ok) { res.statusCode = 403; res.end(gate.why || "forbidden"); return; }
  const u = new URL(req.url || "/", "http://x");
  const id = Number(u.searchParams.get("id") || 0);
  const db = peopleDb();
  if (!db || !Number.isInteger(id) || id <= 0) { res.statusCode = 404; res.end("not found"); return; }
  let file = "";
  try {
    file = (db.prepare("select file from live_voice_clips where id = ?").get(id) as { file: string } | undefined)?.file ?? "";
  } catch { file = ""; }
  if (!file || /[/\\]/.test(file)) { res.statusCode = 404; res.end("not found"); return; }
  const full = path.join(liveVoiceClipsDir(), file);
  if (!fs.existsSync(full)) { res.statusCode = 404; res.end("not found"); return; }
  try {
    const data = fs.readFileSync(full);
    res.statusCode = 200;
    res.setHeader("Content-Type", "audio/wav");
    res.setHeader("Content-Length", String(data.length));
    res.setHeader("Cache-Control", "no-store");
    res.end(data);
  } catch {
    res.statusCode = 500;
    res.end("read failed");
  }
}
