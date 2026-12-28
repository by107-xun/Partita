import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { modelPath } from "../paths";
import { writeFileAtomic } from "../system/atomicWrite";

const execFileAsync = promisify(execFile);

export type VoiceModelId =
  | "silero_vad"
  | "sensevoice_int8"
  | "speaker_campplus"
  | "gtcrn_denoise"
  | "smart_turn_v3"
  | "melotts_zh_en";

export interface VoiceModelSpec {
  id: VoiceModelId;
  name: string;
  role: string;
  tier: "core" | "optional";
  kind: "file" | "dir";
  relPath: string;
  sentinelFiles: string[];
  approxSizeMb: number;
  downloadUrl: string;
  archiveKind?: "tar.bz2";
}

export interface VoiceModelStatus extends VoiceModelSpec {
  absPath: string;
  installed: boolean;
  sizeMb: number;
  missingSentinels: string[];
}

export interface VoiceModelsReadiness {
  checkedAt: string;
  modelsRoot: string;
  readyCore: number;
  totalCore: number;
  readyAll: number;
  totalAll: number;
  allCoreReady: boolean;
  missingCoreIds: VoiceModelId[];
  missingOptionalIds: VoiceModelId[];
  models: VoiceModelStatus[];
}

export const VOICE_MODEL_SPECS: readonly VoiceModelSpec[] = [
  {
    id: "silero_vad",
    name: "Silero VAD",
    role: "神经人声活动检测与防误打断门控",
    tier: "core",
    kind: "file",
    relPath: "silero_vad.onnx",
    sentinelFiles: [""],
    approxSizeMb: 2.1,
    downloadUrl: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx",
  },
  {
    id: "sensevoice_int8",
    name: "SenseVoice-Small (int8)",
    role: "中英双语高精度准流式识别 + 语音情绪（SER）",
    tier: "core",
    kind: "dir",
    relPath: "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17",
    sentinelFiles: ["model.int8.onnx", "tokens.txt"],
    approxSizeMb: 228,
    downloadUrl: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2",
    archiveKind: "tar.bz2",
  },
  {
    id: "speaker_campplus",
    name: "3D-Speaker CAM++",
    role: "192 维声纹认人（主人 / 访客 / 旁人隔离）",
    tier: "core",
    kind: "file",
    relPath: "speaker.onnx",
    sentinelFiles: [""],
    approxSizeMb: 27,
    downloadUrl: "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx",
  },
  {
    id: "gtcrn_denoise",
    name: "GTCRN 神经降噪",
    role: "远场与高底噪音频自适应降噪增强",
    tier: "optional",
    kind: "file",
    relPath: "gtcrn_simple.onnx",
    sentinelFiles: [""],
    approxSizeMb: 0.5,
    downloadUrl: "https://github.com/k2-fsa/sherpa-onnx/releases/download/speech-enhancement-models/gtcrn_simple.onnx",
  },
  {
    id: "smart_turn_v3",
    name: "Smart Turn v3.2 CPU",
    role: "声学语调完结概率预测（防抢话截断思考）",
    tier: "optional",
    kind: "file",
    relPath: "smart-turn-v3.2-cpu.onnx",
    sentinelFiles: [""],
    approxSizeMb: 8.3,
    downloadUrl: "https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/main/smart-turn-v3.2-cpu.onnx",
  },
  {
    id: "melotts_zh_en",
    name: "VITS MeloTTS 中英离线包",
    role: "断网/隐私模式本地离线语音合成兜底",
    tier: "optional",
    kind: "dir",
    relPath: "vits-melo-tts-zh_en",
    sentinelFiles: ["model.onnx", "tokens.txt"],
    approxSizeMb: 165,
    downloadUrl: "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-melo-tts-zh_en.tar.bz2",
    archiveKind: "tar.bz2",
  },
] as const;

function dirBytes(targetPath: string): number {
  try {
    const st = fs.statSync(targetPath);
    if (!st.isDirectory()) return st.size;
    let total = 0;
    for (const ent of fs.readdirSync(targetPath, { withFileTypes: true })) {
      total += dirBytes(path.join(targetPath, ent.name));
    }
    return total;
  } catch {
    return 0;
  }
}

export function inspectVoiceModelsReadiness(modelsRoot?: string): VoiceModelsReadiness {
  const root = modelsRoot || modelPath("");
  const models: VoiceModelStatus[] = VOICE_MODEL_SPECS.map((spec) => {
    const absPath = path.join(root, spec.relPath);
    const missingSentinels: string[] = [];
    for (const s of spec.sentinelFiles) {
      const checkPath = s ? path.join(absPath, s) : absPath;
      if (!fs.existsSync(checkPath)) {
        missingSentinels.push(s || spec.relPath);
      }
    }
    const installed = missingSentinels.length === 0;
    const sizeMb = installed ? Math.round((dirBytes(absPath) / (1024 * 1024)) * 10) / 10 : 0;
    return {
      ...spec,
      absPath,
      installed,
      sizeMb,
      missingSentinels,
    };
  });

  const core = models.filter((m) => m.tier === "core");
  const missingCoreIds = core.filter((m) => !m.installed).map((m) => m.id);
  const missingOptionalIds = models.filter((m) => m.tier === "optional" && !m.installed).map((m) => m.id);

  return {
    checkedAt: new Date().toISOString(),
    modelsRoot: root,
    readyCore: core.length - missingCoreIds.length,
    totalCore: core.length,
    readyAll: models.filter((m) => m.installed).length,
    totalAll: models.length,
    allCoreReady: missingCoreIds.length === 0,
    missingCoreIds,
    missingOptionalIds,
    models,
  };
}

export interface VoiceModelDownloadResult {
  ok: boolean;
  id: VoiceModelId;
  path?: string;
  note: string;
}

export interface VoiceModelDownloadState {
  busy: boolean;
  activeId: VoiceModelId | null;
  progressNote: string;
  startedAt: string | null;
  finishedAt: string | null;
  lastResults: VoiceModelDownloadResult[];
}

const downloadState: VoiceModelDownloadState = {
  busy: false,
  activeId: null,
  progressNote: "",
  startedAt: null,
  finishedAt: null,
  lastResults: [],
};

export function getVoiceDownloadState(): VoiceModelDownloadState {
  return { ...downloadState, lastResults: [...downloadState.lastResults] };
}

function applyVoiceMirror(url: string, mirrorPrefix?: string): string {
  const clean = String(mirrorPrefix || "").trim().replace(/\/+$/, "");
  if (!clean) return url;
  if (/^https:\/\/github\.com\//i.test(url)) return `${clean}/${url}`;
  return url;
}

export async function downloadSingleFileVoiceModel(
  id: VoiceModelId,
  opts?: { modelsRoot?: string; fetchImpl?: typeof fetch; timeoutMs?: number; mirrorPrefix?: string },
): Promise<VoiceModelDownloadResult> {
  const spec = VOICE_MODEL_SPECS.find((s) => s.id === id);
  if (!spec) return { ok: false, id, note: `未知模型 ID：${id}` };
  const root = opts?.modelsRoot || modelPath("");
  const target = path.join(root, spec.relPath);
  const alreadyInstalled = spec.sentinelFiles.every((s) => fs.existsSync(s ? path.join(target, s) : target));
  if (alreadyInstalled) {
    return { ok: true, id, path: target, note: "模型已存在，跳过下载" };
  }
  const fetchFn = opts?.fetchImpl ?? fetch;
  const ctrl = new AbortController();
  const timeoutMs = opts?.timeoutMs ?? (spec.kind === "dir" ? 600_000 : 120_000);
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetchFn(applyVoiceMirror(spec.downloadUrl, opts?.mirrorPrefix), { signal: ctrl.signal });
    if (!resp.ok) {
      return { ok: false, id, note: `下载失败（HTTP ${resp.status}）` };
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length < 1024) {
      return { ok: false, id, note: `下载内容异常过小（${buf.length} bytes）` };
    }
    fs.mkdirSync(root, { recursive: true });
    if (spec.kind === "file") {
      writeFileAtomic(target, buf);
      return { ok: true, id, path: target, note: `已下载 ${spec.name}（${(buf.length / 1024 / 1024).toFixed(1)} MB）` };
    }
    const tmpArchive = path.join(os.tmpdir(), `partita-${id}-${Date.now()}.tar.bz2`);
    try {
      fs.writeFileSync(tmpArchive, buf);
      await execFileAsync("tar", ["-xjf", tmpArchive, "-C", root], { timeout: 180_000, windowsHide: true });
    } finally {
      try { fs.rmSync(tmpArchive, { force: true }); } catch {  }
    }
    const verified = spec.sentinelFiles.every((s) => fs.existsSync(path.join(target, s)));
    if (!verified) {
      return { ok: false, id, note: `${spec.name} 解压完成但未找到核心文件（${spec.sentinelFiles.join(", ")}）` };
    }
    return { ok: true, id, path: target, note: `已下载并解压 ${spec.name}（${(buf.length / 1024 / 1024).toFixed(1)} MB）` };
  } catch (err) {
    return { ok: false, id, note: `下载异常：${err instanceof Error ? err.message : String(err)}` };
  } finally {
    clearTimeout(timer);
  }
}

let activeDownloadPromise: Promise<VoiceModelDownloadState> | null = null;

export async function downloadMissingVoiceModels(opts?: {
  ids?: VoiceModelId[];
  tier?: "core" | "all";
  modelsRoot?: string;
  fetchImpl?: typeof fetch;
  mirrorPrefix?: string;
}): Promise<VoiceModelDownloadState> {
  if (activeDownloadPromise) {
    await activeDownloadPromise.catch(() => {});
  }
  const run = (async (): Promise<VoiceModelDownloadState> => {
    const readiness = inspectVoiceModelsReadiness(opts?.modelsRoot);
    const wanted = opts?.ids?.length
      ? readiness.models.filter((m) => opts.ids!.includes(m.id) && !m.installed)
      : readiness.models.filter((m) => !m.installed && (opts?.tier === "core" ? m.tier === "core" : true));

    if (!wanted.length) {
      downloadState.progressNote = "所需本地语音模型均已就绪";
      downloadState.finishedAt = new Date().toISOString();
      downloadState.lastResults = [];
      return getVoiceDownloadState();
    }

    downloadState.busy = true;
    downloadState.startedAt = new Date().toISOString();
    downloadState.finishedAt = null;
    downloadState.lastResults = [];
    try {
      for (let i = 0; i < wanted.length; i++) {
        const m = wanted[i]!;
        downloadState.activeId = m.id;
        downloadState.progressNote = `正在拉取 ${m.name}（${i + 1}/${wanted.length}，约 ${m.approxSizeMb} MB）…`;
        const res = await downloadSingleFileVoiceModel(m.id, {
          modelsRoot: opts?.modelsRoot,
          fetchImpl: opts?.fetchImpl,
          mirrorPrefix: opts?.mirrorPrefix,
        });
        downloadState.lastResults.push(res);
      }
      const okCount = downloadState.lastResults.filter((r) => r.ok).length;
      downloadState.progressNote = `处理完成：成功 ${okCount}/${wanted.length} 项`;
    } finally {
      downloadState.busy = false;
      downloadState.activeId = null;
      downloadState.finishedAt = new Date().toISOString();
    }
    return getVoiceDownloadState();
  })();
  activeDownloadPromise = run;
  try {
    return await run;
  } finally {
    if (activeDownloadPromise === run) activeDownloadPromise = null;
  }
}
