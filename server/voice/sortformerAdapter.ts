import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { modelPath, resPath } from "../paths";

export interface DiarizedTurn {
  start: number;
  end: number;
  speaker: number;
  overlap?: boolean;
  speakers?: number[];
}

export interface OverlapSpan {
  start: number;
  end: number;
  speakers: number[];
}

export interface SortformerResult {
  engine: "sortformer";
  segments: DiarizedTurn[];
  overlaps: OverlapSpan[];
}

export type DiarizerMode = "auto" | "sortformer" | "pyannote";

const SORTFORMER_FILE = "diar_streaming_sortformer_4spk-v2.1.onnx";

export function configuredDiarizerMode(): DiarizerMode {
  const v = String(process.env.PARTITA_DIARIZER || "auto").trim().toLowerCase();
  if (v === "pyannote" || v === "0" || v === "off") return "pyannote";
  if (v === "sortformer") return "sortformer";
  return "auto";
}

export function resolveSortformerAssets(): {
  modelFile: string;
  voiceLabRoot: string;
  scriptFile: string;
  pythonBin: string;
} | null {
  const candidateScripts = [
    resPath("scripts", "sortformer_diarize.py"),
    path.resolve(process.cwd(), "server", "scripts", "sortformer_diarize.py"),
  ];
  const scriptFile = candidateScripts.find((p) => fs.existsSync(p));
  if (!scriptFile) return null;

  const repoParent = path.resolve(process.cwd(), "..", "..");
  const candidateModels = [
    process.env.PARTITA_SORTFORMER_MODEL?.trim() || "",
    modelPath("sortformer", SORTFORMER_FILE),
    path.join(repoParent, "new voice", "models", "sortformer", SORTFORMER_FILE),
  ].filter(Boolean);
  const modelFile = candidateModels.find((p) => fs.existsSync(p));
  if (!modelFile) return null;

  const candidateRoots = [
    process.env.PARTITA_VOICE_LAB_ROOT?.trim() || "",
    path.join(repoParent, "new voice"),
  ].filter(Boolean);
  const voiceLabRoot = candidateRoots.find((r) => fs.existsSync(path.join(r, "voice_lab", "sortformer.py")));
  if (!voiceLabRoot) return null;

  const venvPy = path.join(voiceLabRoot, ".venv", "Scripts", "python.exe");
  const pythonBin = process.env.PARTITA_SORTFORMER_PYTHON?.trim()
    || (fs.existsSync(venvPy) ? venvPy : "python");

  return { modelFile, voiceLabRoot, scriptFile, pythonBin };
}

export function splitNonOverlappingTurns(
  rawSegs: readonly { start: number; end: number; speaker: number }[],
  minDurSec = 0.15,
): { segments: DiarizedTurn[]; overlaps: OverlapSpan[] } {
  if (!rawSegs.length) return { segments: [], overlaps: [] };
  const ptSet = new Set<number>();
  for (const s of rawSegs) {
    if (s.end > s.start) {
      ptSet.add(s.start);
      ptSet.add(s.end);
    }
  }
  const pts = [...ptSet].sort((a, b) => a - b);
  const atomic: DiarizedTurn[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const lo = pts[i];
    const hi = pts[i + 1];
    if (hi - lo < 1e-4) continue;
    const mid = 0.5 * (lo + hi);
    const active = [...new Set(rawSegs.filter((s) => s.start <= mid && mid < s.end).map((s) => s.speaker))].sort((a, b) => a - b);
    if (!active.length) continue;
    const isOverlap = active.length > 1;
    const speaker = isOverlap ? -1 : active[0];
    const prev = atomic[atomic.length - 1];
    if (
      prev
      && Math.abs(prev.end - lo) < 1e-3
      && Boolean(prev.overlap) === isOverlap
      && (prev.speakers?.join(",") ?? "") === active.join(",")
    ) {
      prev.end = Number(hi.toFixed(3));
    } else {
      atomic.push({
        start: Number(lo.toFixed(3)),
        end: Number(hi.toFixed(3)),
        speaker,
        overlap: isOverlap,
        speakers: active,
      });
    }
  }
  const segments = atomic.filter((s) => s.end - s.start >= minDurSec);
  const overlaps: OverlapSpan[] = segments
    .filter((s) => s.overlap)
    .map((s) => ({ start: s.start, end: s.end, speakers: s.speakers ?? [] }));
  return { segments, overlaps };
}

function writeTempPcmWav(pcm: Float32Array): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-sf-"));
  const out = path.join(dir, "in.wav");
  const n = pcm.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(n * 2, 40);
  let off = 44;
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, pcm[i]));
    buf.writeInt16LE(Math.round(v * 32767), off);
    off += 2;
  }
  fs.writeFileSync(out, buf);
  return out;
}

export function tryDiarizeWithSortformer(
  pcm: Float32Array,
  opts?: { threads?: number; timeoutMs?: number },
): SortformerResult | null {
  if (configuredDiarizerMode() === "pyannote") return null;
  if (!pcm.length || pcm.length < 16000 * 0.4) return null;
  const assets = resolveSortformerAssets();
  if (!assets) return null;

  const wavPath = writeTempPcmWav(pcm);
  const tmpDir = path.dirname(wavPath);
  const threads = Math.max(1, Math.min(4, opts?.threads ?? (Number(process.env.PARTITA_DIARIZE_THREADS) || 2)));
  const timeoutMs = opts?.timeoutMs ?? Math.max(45_000, Math.round((pcm.length / 16000) * 800));
  try {
    const stdout = execFileSync(
      assets.pythonBin,
      [
        assets.scriptFile,
        "--model", assets.modelFile,
        "--wav", wavPath,
        "--voice-lab-root", assets.voiceLabRoot,
        "--threads", String(threads),
      ],
      { encoding: "utf8", timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    const parsed = JSON.parse(stdout.trim()) as {
      ok?: boolean;
      segments?: DiarizedTurn[];
      overlaps?: OverlapSpan[];
      error?: string;
    };
    if (!parsed?.ok || !Array.isArray(parsed.segments)) {
      console.warn("[Sortformer] 返回异常，回退 pyannote：", parsed?.error || "unknown");
      return null;
    }
    return {
      engine: "sortformer",
      segments: parsed.segments,
      overlaps: Array.isArray(parsed.overlaps) ? parsed.overlaps : [],
    };
  } catch (e) {
    console.warn("[Sortformer] 推理未完成，已自动回退 pyannote：", e instanceof Error ? e.message.slice(0, 180) : e);
    return null;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {  }
  }
}
