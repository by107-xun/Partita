import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { embed, initSpeaker } from "../speaker";

export interface VoiceJob {
  tool: { cmd: string; args: string[]; cwd: string };
  decrypted: string;
  owner: string;
  senders: string[];
  from: string;
  tmp: string;
  result: string;
}

export interface VoiceResult {
  owner: { n: number; clips?: number; vec: number[] } | null;
  people: { wxid: string; n: number; clips?: number; name?: string; vec: number[] }[];
}

export const OWNER_CLIPS = 300;
export const OTHER_CLIPS = 40;
export const MIN_CLIPS = 8;
export const CLIP_MIN_S = 2;
export const CLIP_MAX_S = 65;
export const SLICE_MIN_S = 9;
export const SLICE_WIN_S = 5;
export const SLICE_STEP_S = 3.5;
export const SLICE_MAX_PER_CLIP = 6;
const SLICE_MIN_RMS = 0.004;

export function estimateSlices(durSec: number): number {
  if (durSec < SLICE_MIN_S) return 1;
  return Math.min(SLICE_MAX_PER_CLIP, Math.max(1, Math.floor((durSec - SLICE_WIN_S) / SLICE_STEP_S) + 1));
}

export function sliceVoicePcm(pcm: Float32Array, sr: number): Float32Array[] {
  if (!sr || pcm.length <= Math.round(sr * SLICE_MIN_S)) return [pcm];
  const win = Math.round(sr * SLICE_WIN_S);
  const rawStep = Math.max(1, Math.round(sr * SLICE_STEP_S));
  const count = Math.min(SLICE_MAX_PER_CLIP, Math.max(1, Math.floor((pcm.length - win) / rawStep) + 1));
  if (count <= 1 || win >= pcm.length) return [pcm];
  const span = pcm.length - win;
  const step = Math.floor(span / (count - 1));
  const kept: Float32Array[] = [];
  for (let i = 0; i < count; i++) {
    const start = i === count - 1 ? span : i * step;
    const seg = pcm.subarray(start, start + win);
    let e = 0;
    for (let j = 0; j < seg.length; j++) e += seg[j] * seg[j];
    if (Math.sqrt(e / seg.length) >= SLICE_MIN_RMS) kept.push(seg);
  }
  return kept.length ? kept : [pcm];
}

export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out;
}

export function pickClips(csv: string, owner: string): Map<string, string[]> {
  const lines = csv.replace(/^﻿/, "").split(/\r?\n/).filter(Boolean);
  if (!lines.length) return new Map();
  const head = splitCsvLine(lines[0]);
  const col = (n: string) => head.indexOf(n);
  const [cSid, cAt, cDur, cFile, cOk] = [col("sender_id"), col("datetime"), col("duration_s"), col("file"), col("status")];
  if ([cSid, cAt, cDur, cFile, cOk].some((c) => c < 0)) return new Map();
  const by = new Map<string, { at: string; file: string; dur: number }[]>();
  for (const l of lines.slice(1)) {
    const r = splitCsvLine(l);
    const dur = Number(r[cDur]);
    if (r[cOk] !== "ok" || !(dur >= CLIP_MIN_S && dur <= CLIP_MAX_S) || !r[cSid]) continue;
    if (!by.has(r[cSid])) by.set(r[cSid], []);
    by.get(r[cSid])!.push({ at: r[cAt], file: r[cFile], dur });
  }
  const out = new Map<string, string[]>();
  for (const [id, xs] of by) {
    const sorted = xs.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, id === owner ? OWNER_CLIPS : OTHER_CLIPS);
    const slices = sorted.reduce((sum, x) => sum + estimateSlices(x.dur), 0);
    if (slices < MIN_CLIPS) continue;
    out.set(id, sorted.map((x) => x.file));
  }
  return out;
}

export function pickSenderNames(csv: string): Map<string, string> {
  const out = new Map<string, string>();
  const lines = csv.replace(/^﻿/, "").split(/\r?\n/).filter(Boolean);
  if (!lines.length) return out;
  const head = splitCsvLine(lines[0]);
  const cSid = head.indexOf("sender_id"), cName = head.indexOf("sender_name");
  if (cSid < 0 || cName < 0) return out;
  for (const l of lines.slice(1)) {
    const r = splitCsvLine(l);
    const sid = (r[cSid] || "").trim(), name = (r[cName] || "").trim();
    if (sid && name && name !== sid && name !== "未知" && name !== "我" && !out.has(sid)) out.set(sid, name);
  }
  return out;
}

export function readWav(buf: Buffer): { pcm: Float32Array; sr: number } | null {
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF") return null;
  let o = 12, sr = 16000, ch = 1, bits = 16;
  while (o + 8 <= buf.length) {
    const id = buf.toString("ascii", o, o + 4), n = buf.readUInt32LE(o + 4);
    if (id === "fmt ") { ch = buf.readUInt16LE(o + 10) || 1; sr = buf.readUInt32LE(o + 12); bits = buf.readUInt16LE(o + 22); }
    if (id === "data") {
      if (bits !== 16) return null;
      const frames = Math.floor(Math.min(n, buf.length - o - 8) / (2 * ch));
      const pcm = new Float32Array(frames);
      for (let i = 0; i < frames; i++) pcm[i] = buf.readInt16LE(o + 8 + i * ch * 2) / 32768;
      return { pcm, sr };
    }
    o += 8 + n + (n & 1);
  }
  return null;
}

export function meanUnit(vs: readonly ArrayLike<number>[]): number[] {
  if (!vs.length) return [];
  const d = vs[0].length, acc = new Array<number>(d).fill(0);
  for (const v of vs) {
    let s = 0;
    for (let i = 0; i < d; i++) s += v[i] * v[i];
    s = Math.sqrt(s) || 1;
    for (let i = 0; i < d; i++) acc[i] += v[i] / s;
  }
  const s = Math.sqrt(acc.reduce((t, x) => t + x * x, 0)) || 1;
  return acc.map((x) => Number((x / s).toFixed(5)));
}

function say(o: object): void { console.log(JSON.stringify(o)); }

function exportVoices(job: VoiceJob): Promise<void> {
  const args = [...job.tool.args, "voice-export", ...job.senders.flatMap((s) => ["--sender", s]),
    "--format", "wav", "--layout", "files", "--merge-by", "none", "--no-zip",
    "--from", job.from, "--decrypted-dir", job.decrypted, "--out", job.tmp];
  return new Promise((resolve, reject) => {
    execFile(job.tool.cmd, args, { cwd: job.tool.cwd, windowsHide: true, timeout: 30 * 60_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, PYTHONIOENCODING: "utf-8" } },
      (err, _out, stderr) => (err ? reject(new Error(`导出语音没成：${(stderr || err.message).trim().split(/\r?\n/).pop()?.slice(0, 160)}`)) : resolve()));
  });
}

function findManifest(dir: string): string | null {
  if (!fs.existsSync(dir)) return null;
  for (const d of fs.readdirSync(dir)) {
    const p = path.join(dir, d, "manifest.csv");
    if (fs.existsSync(p)) return p;
  }
  return fs.existsSync(path.join(dir, "manifest.csv")) ? path.join(dir, "manifest.csv") : null;
}

async function run(job: VoiceJob): Promise<void> {
  if (!initSpeaker()) throw new Error("声纹模型没装");
  fs.rmSync(job.tmp, { recursive: true, force: true });
  try {
    say({ stage: "export", senders: job.senders.length });
    await exportVoices(job);
    const mf = findManifest(job.tmp);
    if (!mf) throw new Error("工具没导出任何语音（manifest.csv 不在）");
    const root = path.dirname(mf);
    const csvText = fs.readFileSync(mf, "utf8");
    const picks = pickClips(csvText, job.owner);
    const senderNames = pickSenderNames(csvText);
    say({ stage: "embed", people: picks.size });
    const result: VoiceResult = { owner: null, people: [] };
    let done = 0;
    for (const [wxid, files] of picks) {
      const vs: Float32Array[] = [];
      let clips = 0;
      for (const f of files) {
        try {
          const w = readWav(fs.readFileSync(path.join(root, f)));
          if (!w) continue;
          let got = 0;
          for (const seg of sliceVoicePcm(w.pcm, w.sr)) {
            const e = embed(seg, w.sr);
            if (e) { vs.push(e); got++; }
          }
          if (got > 0) clips++;
        } catch {  }
      }
      if (vs.length >= MIN_CLIPS) {
        const one = { n: vs.length, clips, vec: meanUnit(vs) };
        if (wxid === job.owner) result.owner = one;
        else {
          const name = senderNames.get(wxid);
          result.people.push({ wxid, ...one, ...(name ? { name } : {}) });
        }
      }
      if (++done % 10 === 0) say({ stage: "embed", done, of: picks.size });
    }
    fs.writeFileSync(job.result, JSON.stringify(result));
    say({ stage: "done", owner: result.owner?.n ?? 0, people: result.people.length });
  } finally {
    fs.rmSync(job.tmp, { recursive: true, force: true });
  }
}

if (/voiceBookWorker\.(ts|mjs)$/.test(process.argv[1] ?? "")) {
  const job = JSON.parse(process.env.SL_VOICE_JOB ?? "{}") as VoiceJob;
  run(job).then(() => process.exit(0), (e) => { say({ stage: "error", error: e instanceof Error ? e.message : String(e) }); process.exit(1); });
}
