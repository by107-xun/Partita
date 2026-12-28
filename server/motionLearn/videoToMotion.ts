import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { modelPath, resPath } from "../paths";
import {
  compileLive2dMotion3FromFrames,
  compileVmdFromFrames,
  compileVrmaFromFrames,
  type ExtractedVideoMotionFrame,
  type Live2dMotion3Json,
} from "./motionCompilers";

const execFileAsync = promisify(execFile);
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = fs.existsSync(resPath("scripts", "video_to_motion.py"))
  ? resPath("scripts", "video_to_motion.py")
  : path.resolve(MODULE_DIR, "../scripts/video_to_motion.py");
const MODELS_DIR = fs.existsSync(modelPath("")) ? modelPath("") : path.resolve(MODULE_DIR, "../models");

export type VideoMotionTarget = "vrma" | "vmd" | "live2d";
export type VideoMotionBackend = "auto" | "mediapipe" | "gvhmr";

export interface MotionHardwarePreflight {
  gpuName: string;
  vramTotalMb: number;
  vramFreeMb: number;
  ollamaLoadedModels: Array<{ name: string; vramMb: number }>;
  gvhmrInstalled: boolean;
  gvhmrDir: string;
  estimatedGvhmrVramMb: number;
  recommendedBackend: "mediapipe" | "gvhmr";
  severity: "ok" | "warn" | "info";
  clearanceHint: string;
}

export interface VideoToMotionInput {
  videoBuffer: Buffer;
  originalFileName: string;
  label: string;
  targets: VideoMotionTarget[];
  backend?: VideoMotionBackend;
  startSec?: number;
  durationSec?: number;
  fps?: number;
}

export interface VideoToMotionOutput {
  label: string;
  duration: number;
  frameCount: number;
  poseHits: number;
  faceHits: number;
  backend: "mediapipe" | "gvhmr";
  backendNote?: string;
  vrma?: Buffer;
  vmd?: Buffer;
  live2d?: Live2dMotion3Json;
}

interface PyExtractResult {
  ok: boolean;
  error?: string;
  duration?: number;
  fps?: number;
  poseHits?: number;
  faceHits?: number;
  backend?: "mediapipe" | "gvhmr";
  backendNote?: string;
  frames?: ExtractedVideoMotionFrame[];
}

const ESTIMATED_GVHMR_VRAM_MB = 5200;
const OLLAMA_HOST = (process.env.PARTITA_LOCAL_JUDGE_HOST || "http://127.0.0.1:11434").replace(/\/+$/, "");

export function buildMotionClearanceAdvice(info: {
  gpuName: string;
  vramTotalMb: number;
  vramFreeMb: number;
  ollamaLoadedModels: Array<{ name: string; vramMb: number }>;
  gvhmrInstalled: boolean;
}): { recommendedBackend: "mediapipe" | "gvhmr"; severity: "ok" | "warn" | "info"; clearanceHint: string } {
  const fmtGb = (mb: number) => `${(mb / 1024).toFixed(1)} GB`;
  const ollamaNote = info.ollamaLoadedModels.length
    ? `当前本机 Ollama 正驻留显存（${info.ollamaLoadedModels.map((m) => `${m.name}${m.vramMb ? ` ~${fmtGb(m.vramMb)}` : ""}`).join("、")}）`
    : "";

  if (!info.gpuName || info.vramTotalMb <= 0) {
    return {
      recommendedBackend: "mediapipe",
      severity: "info",
      clearanceHint: "未检测到 NVIDIA 独立显卡：建议直接使用零显存 CPU MediaPipe 极速提姿（2~10 秒短视频约耗时 3~8 秒）。",
    };
  }
  if (!info.gvhmrInstalled) {
    const extra = ollamaNote ? `；${ollamaNote}` : "";
    return {
      recommendedBackend: "mediapipe",
      severity: "info",
      clearanceHint: `检测到 ${info.gpuName}（总显存 ${fmtGb(info.vramTotalMb)} / 空闲 ${fmtGb(info.vramFreeMb)}${extra}）。当前默认走零显存 CPU MediaPipe，不抢显卡；若后续安装了 GVHMR（设置 PARTITA_GVHMR_DIR），高精 3D 提姿前建议预留 5~6 GB 空闲显存。`,
    };
  }
  if (info.vramTotalMb < 6000) {
    return {
      recommendedBackend: "mediapipe",
      severity: "warn",
      clearanceHint: `检测到 ${info.gpuName}（总显存仅 ${fmtGb(info.vramTotalMb)}），GVHMR 峰值需约 5~6 GB 显存容易爆卡；建议改用零显存 CPU MediaPipe，或仅提取 3~5 秒短视频并关闭所有占显存程序。`,
    };
  }
  if (info.vramFreeMb < ESTIMATED_GVHMR_VRAM_MB) {
    const action = info.ollamaLoadedModels.length
      ? `${ollamaNote}，建议先点「一键暂卸 Ollama 腾显存」并关闭游戏/渲染/直播软件为显卡让路，或改选 CPU MediaPipe。`
      : "建议先关闭正在运行的 3D 游戏、视频渲染或其他本地 AI 模型腾出 5~6 GB 显存，避免笔记本显卡满载复位；或改选零显存 CPU MediaPipe。";
    return {
      recommendedBackend: "mediapipe",
      severity: "warn",
      clearanceHint: `⚠️ 显卡余量紧张：${info.gpuName} 总显存 ${fmtGb(info.vramTotalMb)}，当前仅空闲 ${fmtGb(info.vramFreeMb)}（GVHMR 需约 5~6 GB）。${action}`,
    };
  }
  return {
    recommendedBackend: "gvhmr",
    severity: "ok",
    clearanceHint: `✅ ${info.gpuName} 当前空闲显存 ${fmtGb(info.vramFreeMb)} / ${fmtGb(info.vramTotalMb)}，满足 GVHMR 全身 3D 提姿需求（提取完成后子进程立即退出释放显存；仍建议转换期间暂停大型 3D 游戏）。`,
  };
}

export async function probeMotionExtractionHardware(): Promise<MotionHardwarePreflight> {
  let gpuName = "";
  let vramTotalMb = 0;
  let vramFreeMb = 0;
  try {
    const { stdout } = await execFileAsync(
      "nvidia-smi",
      ["--query-gpu=name,memory.total,memory.free", "--format=csv,noheader,nounits"],
      { timeout: 3000, windowsHide: true },
    );
    const first = String(stdout || "").trim().split(/\r?\n/)[0] || "";
    const parts = first.split(",").map((s) => s.trim());
    if (parts.length >= 3) {
      gpuName = parts[0];
      vramTotalMb = Number(parts[1]) || 0;
      vramFreeMb = Number(parts[2]) || 0;
    }
  } catch {  }

  const ollamaLoadedModels: Array<{ name: string; vramMb: number }> = [];
  try {
    const r = await fetch(`${OLLAMA_HOST}/api/ps`, { signal: AbortSignal.timeout(1500) });
    if (r.ok) {
      const j = await r.json() as { models?: Array<{ name?: string; size_vram?: number }> };
      for (const m of j.models ?? []) {
        if (m?.name) {
          ollamaLoadedModels.push({ name: m.name, vramMb: Math.round((Number(m.size_vram) || 0) / 1048576) });
        }
      }
    }
  } catch {  }

  const gvhmrDir = (process.env.PARTITA_GVHMR_DIR || "").trim();
  const gvhmrInstalled = Boolean(gvhmrDir && fs.existsSync(path.join(gvhmrDir, "tools", "demo", "demo.py")));
  const advice = buildMotionClearanceAdvice({ gpuName, vramTotalMb, vramFreeMb, ollamaLoadedModels, gvhmrInstalled });

  return {
    gpuName,
    vramTotalMb,
    vramFreeMb,
    ollamaLoadedModels,
    gvhmrInstalled,
    gvhmrDir,
    estimatedGvhmrVramMb: ESTIMATED_GVHMR_VRAM_MB,
    ...advice,
  };
}

export async function unloadLocalOllamaModelsForVram(): Promise<{ unloaded: string[] }> {
  const unloaded: string[] = [];
  try {
    const r = await fetch(`${OLLAMA_HOST}/api/ps`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return { unloaded };
    const j = await r.json() as { models?: Array<{ name?: string }> };
    const names = (j.models ?? []).map((m) => m?.name).filter((n): n is string => Boolean(n));
    await Promise.all(names.map(async (model) => {
      try {
        const res = await fetch(`${OLLAMA_HOST}/api/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model, keep_alive: 0 }),
          signal: AbortSignal.timeout(3000),
        });
        if (res.ok) unloaded.push(model);
      } catch {  }
    }));
  } catch {  }
  return { unloaded };
}

let activeJob: Promise<unknown> | null = null;

export function isVideoMotionBusy(): boolean {
  return activeJob !== null;
}

export async function runVideoToMotionExtraction(input: VideoToMotionInput): Promise<VideoToMotionOutput> {
  if (activeJob) {
    throw new Error("已有另一个视频动作正在提取中，请等几秒完成再试");
  }
  const job = (async (): Promise<VideoToMotionOutput> => {
    const ext = path.extname(input.originalFileName || ".mp4").toLowerCase() || ".mp4";
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-v2m-"));
    const tmpVideo = path.join(tmpDir, `clip${ext}`);
    try {
      fs.writeFileSync(tmpVideo, input.videoBuffer);
      const pyBin = process.env.PARTITA_PYTHON?.trim() || "python";
      const start = Math.max(0, Number(input.startSec ?? 0) || 0);
      const duration = Math.max(1, Math.min(12, Number(input.durationSec ?? 8) || 8));
      const fps = Math.max(8, Math.min(24, Number(input.fps ?? 15) || 15));
      const backend: VideoMotionBackend = input.backend === "gvhmr" || input.backend === "mediapipe" ? input.backend : "auto";

      const { stdout } = await execFileAsync(
        pyBin,
        [
          SCRIPT_PATH,
          "--video", tmpVideo,
          "--models-dir", MODELS_DIR,
          "--start", String(start),
          "--duration", String(duration),
          "--fps", String(fps),
          "--backend", backend,
        ],
        {
          timeout: backend === "gvhmr" ? 300_000 : 120_000,
          maxBuffer: 16 * 1024 * 1024,
          windowsHide: true,
          env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
        },
      );

      let parsed: PyExtractResult;
      try {
        parsed = JSON.parse(String(stdout || "").trim()) as PyExtractResult;
      } catch {
        throw new Error("视频提姿脚本返回格式异常，请确认本机 Python 已安装 opencv-python 与 mediapipe");
      }
      if (!parsed.ok || !Array.isArray(parsed.frames) || parsed.frames.length < 4) {
        throw new Error(parsed.error || "未能从视频中提取到足够的人物姿态帧");
      }

      const targets = new Set<VideoMotionTarget>(input.targets.length ? input.targets : ["vrma", "vmd", "live2d"]);
      const safeName = input.label.trim().slice(0, 32) || "learned_motion";

      const out: VideoToMotionOutput = {
        label: safeName,
        duration: parsed.duration ?? parsed.frames[parsed.frames.length - 1].t,
        frameCount: parsed.frames.length,
        poseHits: parsed.poseHits ?? 0,
        faceHits: parsed.faceHits ?? 0,
        backend: parsed.backend === "gvhmr" ? "gvhmr" : "mediapipe",
        ...(parsed.backendNote ? { backendNote: parsed.backendNote } : {}),
      };
      if (targets.has("vrma")) {
        out.vrma = compileVrmaFromFrames(parsed.frames, { name: safeName });
      }
      if (targets.has("vmd")) {
        out.vmd = compileVmdFromFrames(parsed.frames, { name: safeName });
      }
      if (targets.has("live2d")) {
        out.live2d = compileLive2dMotion3FromFrames(parsed.frames);
      }
      return out;
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {  }
    }
  })();

  activeJob = job;
  try {
    return await job;
  } finally {
    if (activeJob === job) activeJob = null;
  }
}
