import { gameAudioSource } from "./sources";
import { isSoloStoryGame } from "./gameMode";
import fs from "node:fs";
import path from "node:path";
import { initOfflineAsr, recognizeOfflineFull } from "../asr-offline";
import { embed, initSpeaker } from "../speaker";
import { splitPoints, transcriptName } from "./logic";
import { asrFixesFromEnv, applyAsrFixes } from "../asrFix";
import { type Alias, unifyNames } from "../nameUnify";

function ownerNames(): (Alias | string)[] {
  try { const v = JSON.parse(process.env.PARTITA_NAME_TABLE ?? "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}

const SR = 16000;
const VP_MIN_SAMPLES = Math.round(SR * 1.5);

export interface TranscriptPiece {
  atMs: number;
  text: string;
  event: string;
  raw?: string;
  unsure?: boolean;
  from?: number;
  to?: number;
  vp?: number[];
}
export interface TranscriptFile {
  startMs: number; endMs: number; pieces: TranscriptPiece[]; error?: string;
  source?: { app: string; title: string; kind: string;  gaming?: boolean;  callPurpose?: import("./callPurpose").CallPurpose; withMeeting?: boolean };
}

function readWav(file: string): Int16Array {
  const b = fs.readFileSync(file);
  if (b.length < 44 || b.toString("ascii", 0, 4) !== "RIFF" || b.readUInt32LE(24) !== SR || b.readUInt16LE(22) !== 1) {
    throw new Error("不是 16k 单声道 wav");
  }
  return new Int16Array(b.buffer.slice(b.byteOffset + 44, b.byteOffset + b.length));
}

function readSource(dir: string | undefined, name: string): { source?: TranscriptFile["source"] } {
  if (!dir) return {};
  try {
    const s = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as TranscriptFile["source"];
    return s && typeof s.app === "string" ? { source: s } : {};
  } catch { return {}; }
}

function writeJson(file: string, data: TranscriptFile): void {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), "utf8");
  fs.renameSync(tmp, file);
}

function moveOrCopyWav(srcFile: string, dstFile: string): void {
  fs.mkdirSync(path.dirname(dstFile), { recursive: true });
  try {
    fs.renameSync(srcFile, dstFile);
  } catch {
    fs.copyFileSync(srcFile, dstFile);
    fs.rmSync(srcFile, { force: true });
  }
}

export interface ScreenrecTranscribeInput {
  audioDir: string;
  outDir: string;
  srcDir?: string;
  clipsDir?: string;
  names?: (Alias | string)[];
  fixes?: ReturnType<typeof asrFixesFromEnv>;
  initOfflineAsrFn?: () => boolean;
  initSpeakerFn?: () => boolean;
}

export function transcribeScreenrecDir(input: ScreenrecTranscribeInput): { done: number; total: number } {
  const { audioDir, outDir, srcDir, clipsDir } = input;
  fs.mkdirSync(outDir, { recursive: true });
  const todo = fs.readdirSync(audioDir)
    .filter((n) => /^\d{13}-\d{13}\.wav$/.test(n) && !fs.existsSync(path.join(outDir, transcriptName(n))))
    .sort();
  if (!todo.length) return { done: 0, total: 0 };
  const initAsr = input.initOfflineAsrFn ?? initOfflineAsr;
  const initSpk = input.initSpeakerFn ?? initSpeaker;
  if (!initAsr()) throw new Error("离线识别模型用不了");
  const names = input.names ?? ownerNames();
  const fixes = input.fixes ?? asrFixesFromEnv();
  let speakerReady: boolean | null = null;

  let done = 0;
  for (const name of todo) {
    const [startMs, endMs] = name.replace(".wav", "").split("-").map(Number);
    const out = path.join(outDir, transcriptName(name));
    const srcInfo = readSource(srcDir, transcriptName(name));
    const isMeeting = srcInfo.source?.kind === "meeting" || srcInfo.source?.kind === "call";
    const wantVp = isMeeting || (srcInfo.source?.gaming === true && gameAudioSource(srcInfo.source) && !isSoloStoryGame(srcInfo.source?.app) && process.env.PARTITA_GAME_VOICEPRINT !== "0");
    if (wantVp && speakerReady === null) speakerReady = initSpk();
    try {
      const wavPath = path.join(audioDir, name);
      const pcm = readWav(wavPath);
      const pieces: TranscriptPiece[] = [];
      const cuts = [0, ...splitPoints(pcm), pcm.length];
      let hasVp = false;
      for (let i = 0; i + 1 < cuts.length; i++) {
        const slice = pcm.subarray(cuts[i], cuts[i + 1]);
        const f32 = Float32Array.from(slice, (x) => x / 32768);
        const r = recognizeOfflineFull(f32);
        if (!r) throw new Error("识别出错");
        const u = unifyNames(applyAsrFixes(r.text, fixes), names);
        let vp: number[] | undefined;
        if (wantVp && speakerReady && !/BGM/i.test(r.event) && slice.length >= VP_MIN_SAMPLES && u.text.trim()) {
          const e = embed(f32, SR);
          if (e && e.length) { vp = Array.from(e, (x) => Number(x.toFixed(5))); hasVp = true; }
        }
        pieces.push({
          atMs: startMs + Math.round((cuts[i] / SR) * 1000), text: u.text, event: r.event,
          ...(u.text !== r.text ? { raw: r.text } : {}),
          ...(u.hits.some((h) => !h.sure) ? { unsure: true } : {}),
          ...(vp ? { from: Number((cuts[i] / SR).toFixed(2)), to: Number((cuts[i + 1] / SR).toFixed(2)), vp } : {}),
        });
      }
      writeJson(out, { startMs, endMs, pieces, ...srcInfo });
      if (wantVp && hasVp && clipsDir) moveOrCopyWav(wavPath, path.join(clipsDir, name));
      else fs.rmSync(wavPath);
    } catch (e) {
      writeJson(out, { startMs, endMs, pieces: [], error: e instanceof Error ? e.message : String(e) });
    }
    done++;
    console.log(`@@progress screenrec ${done} ${todo.length}`);
  }
  return { done, total: todo.length };
}

function main(): void {
  const [audioDir, outDir, srcDir, clipsDir] = process.argv.slice(2);
  if (!audioDir || !outDir) { console.error("用法：transcribeWorker <声音目录> <转写目录>"); process.exit(2); }
  try {
    transcribeScreenrecDir({ audioDir, outDir, srcDir, clipsDir });
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(3);
  }
}

if (/transcribeWorker\.(ts|mjs)$/.test(process.argv[1] ?? "")) main();
