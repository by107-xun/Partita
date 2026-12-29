import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { unzipSync } from "fflate";
import { dataPath, modelPath, resPath } from "../paths";
import { initEmbed } from "../embed";
import { writeFileAtomic } from "./atomicWrite";
import {
  downloadMissingVoiceModels,
  getVoiceDownloadState,
  inspectVoiceModelsReadiness,
  type VoiceModelId,
} from "../modelSetup/voiceModels";
import {
  clearOptionalModuleCache,
  isOptionalPackageAvailable,
  moduleInstallDir,
  modulesRootDir,
} from "./optionalModules";

export type ModuleLayer = "connection" | "local_model";
export type ModelGroup = "voice" | "judge_vec" | "vision" | "llm";
export type HardwareTier = "green" | "yellow" | "red";
export type PresetId = "lite_laptop" | "daily_all" | "offline_pro";

export interface ModuleSpec {
  id: string;
  layer: ModuleLayer;
  name: string;
  summary: string;
  approxMb: number;
  license: string;
  navTabs?: string[];
  runtimePkgId?: string;
  probePackages?: string[];
  modelGroup?: ModelGroup;
  hardwareTier?: HardwareTier;
  hardwareHint?: string;
  cloudFallback?: string;
  voiceModelIds?: VoiceModelId[];
  directFileModel?: {
    relPath: string;
    url: string;
    sha256?: string;
  };
  manageView?: string;
  defaultEnabled?: boolean;
  githubReleaseAsset?: boolean;
}

export interface ModuleConfigFile {
  version: 1;
  preset: PresetId | "custom";
  enabledConnections: Record<string, boolean>;
  githubRepo: string;
  releaseTag: string;
  mirrorPrefix: string;
  onboardingCompleted: boolean;
  updatedAt: string;
}

export interface UpdateCheckResult {
  ok: boolean;
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  publishedAt: string;
  summary: string;
  checkedAt: string;
  offline?: boolean;
  error?: string;
}

export interface ModuleRuntimeView extends ModuleSpec {
  enabled: boolean;
  installed: boolean;
  runtimeReady: boolean;
  diskMb: number;
  canInstallOnline: boolean;
  canUninstall: boolean;
  installState: {
    status: "idle" | "downloading" | "extracting" | "done" | "error";
    progress: number;
    message: string;
  };
}

export interface ModulesOverview {
  buildMode: "core" | "full" | "dev";
  version: string;
  preset: PresetId | "custom";
  githubRepo: string;
  releaseTag: string;
  mirrorPrefix: string;
  onboardingCompleted: boolean;
  modulesRoot: string;
  totalDiskMb: number;
  enabledConnectionCount: number;
  installedModelCount: number;
  hiddenNavTabs: string[];
  presets: Array<{ id: PresetId; label: string; desc: string; approxTotalMb: number }>;
  connections: ModuleRuntimeView[];
  localModels: ModuleRuntimeView[];
}

export const MODULE_PRESETS: Array<{
  id: PresetId;
  label: string;
  desc: string;
  approxTotalMb: number;
  connections: Record<string, boolean>;
}> = [
  {
    id: "lite_laptop",
    label: "轻薄本极简档",
    desc: "保留核心桌宠、云端聊天、记忆待办与微信/手机轻量连接；关闭重磁盘扫描与本地大模型，零风扇噪音。",
    approxTotalMb: 55,
    connections: {
      "conn-wechat": true,
      "conn-qq": true,
      "conn-files": false,
      "conn-helper": false,
      "conn-devices": true,
      "conn-rana": false,
      "conn-space": false,
      "conn-vision": false,
      "avatar-by107-full": false,
      "avatar-live2d-engine": false,
    },
  },
  {
    id: "daily_all",
    label: "日常全能档（推荐）",
    desc: "开启微信、本机文件、帮办干活、手机手表副屏、视觉与智能家居全部控制台连接；AI 推理仍走云端轻负载。",
    approxTotalMb: 115,
    connections: {
      "conn-wechat": true,
      "conn-qq": true,
      "conn-files": true,
      "conn-helper": true,
      "conn-devices": true,
      "conn-rana": true,
      "conn-space": true,
      "conn-vision": true,
      "avatar-by107-full": false,
      "avatar-live2d-engine": false,
    },
  },
  {
    id: "offline_pro",
    label: "离线隐私 / 高配档",
    desc: "全控制台连接 + 支持按需部署本地离线语音、语义向量与完整动态形象包（建议 16GB+ 内存）。",
    approxTotalMb: 460,
    connections: {
      "conn-wechat": true,
      "conn-qq": true,
      "conn-files": true,
      "conn-helper": true,
      "conn-devices": true,
      "conn-rana": true,
      "conn-space": true,
      "conn-vision": true,
      "avatar-by107-full": true,
      "avatar-live2d-engine": true,
    },
  },
];

export const MODULE_CATALOG: readonly ModuleSpec[] = [
  {
    id: "conn-wechat",
    layer: "connection",
    name: "微信只读连接",
    summary: "只读同步群聊、私聊与朋友圈线索，自动抽取分工待办与人物关系。",
    approxMb: 10,
    license: "MIT（自研桥接）",
    navTabs: ["wechat"],
    runtimePkgId: "local-connectors",
    probePackages: ["sharp"],
    defaultEnabled: true,
    githubReleaseAsset: true,
  },
  {
    id: "conn-qq",
    layer: "connection",
    name: "QQ 只读连接",
    summary: "统一接入手机 QQ/TIM 通知桥、PC 端 OneBot 11（NapCat / Lagrange 只读）与官方 .txt 聊天记录导入。",
    approxMb: 0.2,
    license: "MIT（轻量只读协议）",
    navTabs: ["qq"],
    defaultEnabled: true,
    githubReleaseAsset: false,
  },
  {
    id: "conn-files",
    layer: "connection",
    name: "本机文件与文档索引",
    summary: "后台低负载索引常用目录，支持解析 PDF、旧版 Office 与 7z/RAR 归档。",
    approxMb: 16,
    license: "MIT / BSD / LGPL",
    navTabs: ["files"],
    runtimePkgId: "local-connectors",
    probePackages: ["7zip-bin", "unpdf"],
    defaultEnabled: true,
    githubReleaseAsset: true,
  },
  {
    id: "conn-helper",
    layer: "connection",
    name: "帮办自动干活引擎",
    summary: "授权桌宠在指定目录跑命令、改文档与建工作台任务（含审批安全闸门）。",
    approxMb: 22,
    license: "Apache-2.0 / MIT",
    navTabs: ["work", "taskdesk"],
    runtimePkgId: "helper-dsh",
    probePackages: ["@agentclientprotocol/sdk", "@deepseek-ai/dsh/lib/bin.js"],
    defaultEnabled: true,
    githubReleaseAsset: true,
  },
  {
    id: "conn-devices",
    layer: "connection",
    name: "手机 / 手表 / 桌面副屏",
    summary: "跨端配对、公网中转、菜鸟/短信快递同步、手表提醒与桌面副屏投屏。",
    approxMb: 0.5,
    license: "MIT（核心轻量开关）",
    navTabs: ["phone", "watch", "desk"],
    defaultEnabled: true,
    githubReleaseAsset: false,
  },
  {
    id: "conn-rana",
    layer: "connection",
    name: "内置 Rana 收藏库（B站/抖音同机部署）",
    summary: "无需单独搭服务器：随 Partita 内置 B站官方扫码登录口、抖音登录窗口、本地 FTS5 收藏库、AI 笔记与视频热梗融合。",
    approxMb: 0.2,
    license: "MIT（内置轻量同机部署）",
    defaultEnabled: true,
    githubReleaseAsset: false,
  },
  {
    id: "conn-space",
    layer: "connection",
    name: "智能家居 & 虚拟空间",
    summary: "连接 Home Assistant 控灯/家电、桌面互动与 VRChat OSC 双向桥接。",
    approxMb: 0.5,
    license: "MIT（核心轻量开关）",
    navTabs: ["smarthome", "life_xr"],
    defaultEnabled: true,
    githubReleaseAsset: false,
  },
  {
    id: "conn-vision",
    layer: "connection",
    name: "视觉感知与隔空手势",
    summary: "摄像头离席/防偷窥感知、物品摆放记忆与隔空手势遥控。",
    approxMb: 12,
    license: "Apache-2.0 / MIT",
    navTabs: ["vision"],
    runtimePkgId: "local-connectors",
    probePackages: ["sharp"],
    defaultEnabled: true,
    githubReleaseAsset: true,
  },
  {
    id: "avatar-by107-full",
    layer: "connection",
    name: "by107 独立形象资源包",
    summary: "原创形象 by107 的独立资源包（核心安装包已默认内置冬装 J4 实时网格，此项用于手动重装或离线更新）。",
    approxMb: 3,
    license: "自有原创（by107）",
    runtimePkgId: "avatar-by107-full",
    defaultEnabled: false,
    githubReleaseAsset: true,
  },
  {
    id: "avatar-live2d-engine",
    layer: "connection",
    name: "Live2D 渲染支持",
    summary: "按需启用 Live2D .model3.json 导入渲染支持（需按 README 说明自行准备本地 Live2D SDK）。",
    approxMb: 1,
    license: "用户自备（需遵守 Live2D 官方条款）",
    runtimePkgId: "avatar-live2d-engine",
    defaultEnabled: false,
    githubReleaseAsset: true,
  },

  {
    id: "model-voice-core",
    layer: "local_model",
    modelGroup: "voice",
    name: "基础本地语音核人包",
    summary: "sherpa-onnx 语音引擎 + Silero VAD 人声检测 + GTCRN 降噪 + 3D-Speaker 声纹核人。",
    approxMb: 32,
    license: "Apache-2.0 / MIT",
    runtimePkgId: "voice-local",
    probePackages: ["sherpa-onnx-node"],
    voiceModelIds: ["silero_vad", "speaker_campplus", "gtcrn_denoise"],
    hardwareTier: "green",
    hardwareHint: "轻薄本无压力（纯 CPU 极低占用）",
    cloudFallback: "未安装时跳过本地声纹核人，可继续文字交互",
    githubReleaseAsset: true,
  },
  {
    id: "model-voice-asr",
    layer: "local_model",
    modelGroup: "voice",
    name: "SenseVoice 本地离线听写（ASR）",
    summary: "中英日韩粤离线高精度语音转写 + 语调情绪识别，课堂/会议录音纯本机转文字。",
    approxMb: 228,
    license: "Apache-2.0（FunAudioLLM）",
    runtimePkgId: "voice-local",
    probePackages: ["sherpa-onnx-node"],
    voiceModelIds: ["sensevoice_int8"],
    hardwareTier: "yellow",
    hardwareHint: "建议 ≥8GB 内存（CPU 可运行）",
    cloudFallback: "未安装时改走云端语音识别 API 或纯文字交互",
    githubReleaseAsset: true,
  },
  {
    id: "model-voice-tts",
    layer: "local_model",
    modelGroup: "voice",
    name: "MeloTTS 本地离线发音（TTS）",
    summary: "断网或开启隐私模式时仍可纯本机 CPU 离线开口说话。",
    approxMb: 183,
    license: "MIT（MyShell）",
    runtimePkgId: "voice-local",
    probePackages: ["sherpa-onnx-node"],
    voiceModelIds: ["melotts_zh_en"],
    hardwareTier: "yellow",
    hardwareHint: "建议 ≥8GB 内存（CPU 实时合成）",
    cloudFallback: "未安装时默认使用在线 Edge TTS 或云端音色",
    githubReleaseAsset: true,
  },
  {
    id: "model-turn-judge",
    layer: "local_model",
    modelGroup: "judge_vec",
    name: "Smart Turn v3.2 轮次判断器",
    summary: "本地声学语调完结概率预测，判断你是否说完话，防止思考停顿时抢话打断。",
    approxMb: 8.3,
    license: "BSD-2-Clause（Pipecat）",
    runtimePkgId: "semantic-local",
    probePackages: ["@huggingface/transformers"],
    voiceModelIds: ["smart_turn_v3"],
    hardwareTier: "green",
    hardwareHint: "轻薄本无压力（仅 8MB，按需推理）",
    cloudFallback: "未安装时回落到静音时长阈值切句",
    githubReleaseAsset: true,
  },
  {
    id: "model-semantic-vec",
    layer: "local_model",
    modelGroup: "judge_vec",
    name: "本地语义向量检索（bge + ONNX）",
    summary: "精简 win32-x64 ONNX + sqlite-vec + bge-small-zh，实现全库按语义毫秒级模糊召回。",
    approxMb: 132,
    license: "MIT / Apache-2.0",
    runtimePkgId: "semantic-local",
    probePackages: ["@huggingface/transformers", "sqlite-vec"],
    hardwareTier: "yellow",
    hardwareHint: "建议 ≥8GB 内存（闲置 10 分钟自动卸载归还内存）",
    cloudFallback: "未安装时自动退回 SQLite FTS5 + 实体图谱召回，零报错",
    githubReleaseAsset: true,
  },
  {
    id: "model-vision-light",
    layer: "local_model",
    modelGroup: "vision",
    name: "轻视觉隔空手势模型（MediaPipe）",
    summary: "纯本机手部关键点检测模型，用于隔空手势切状态与悬浮轮盘操控。",
    approxMb: 7.5,
    license: "Apache-2.0（Google MediaPipe）",
    directFileModel: {
      relPath: "hand_landmarker.task",
      url: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
    },
    hardwareTier: "green",
    hardwareHint: "轻薄本无压力（仅在开启摄像头手势时加载）",
    cloudFallback: "未安装时仅关闭隔空手势，桌面键鼠与语音正常",
    githubReleaseAsset: false,
  },
  {
    id: "model-voice-sovits",
    layer: "local_model",
    modelGroup: "voice",
    name: "GPT-SoVITS 本地克隆音色引擎",
    summary: "独立外置高保真声线克隆引擎，需在「语音与气泡」页单独下载整合包并配置参考音频。",
    approxMb: 14000,
    license: "MIT（RVC-Boss）",
    hardwareTier: "red",
    hardwareHint: "需独立显卡 ≥8GB 显存（不建议轻薄本安装）",
    cloudFallback: "默认使用在线 Edge TTS 或云端语音接口",
    manageView: "voice",
    githubReleaseAsset: false,
  },
  {
    id: "model-local-vlm",
    layer: "local_model",
    modelGroup: "vision",
    name: "本地多模态看图模型（VLM）",
    summary: "纯离线读取截图、照片与文档图片（需自行接入兼容 OpenAI 协议的本地视觉端点）。",
    approxMb: 3500,
    license: "开源自备（如 Qwen-VL / MiniCPM-V）",
    hardwareTier: "red",
    hardwareHint: "需 ≥16GB 内存或独立显卡，轻薄本建议走云端看图",
    cloudFallback: "默认走云端多模态 API（隐私模式下可设为不看图）",
    manageView: "settings:models",
    githubReleaseAsset: false,
  },
  {
    id: "model-local-llm",
    layer: "local_model",
    modelGroup: "llm",
    name: "本地大模型 LLM（Ollama / llama.cpp）",
    summary: "完全离线对话与本地记忆提炼（高配台式机/独显可选；轻薄本请保持云端路由避免卡顿死机）。",
    approxMb: 6000,
    license: "MIT / Apache-2.0（用户自选开源权重）",
    hardwareTier: "red",
    hardwareHint: "轻薄本勿选！需 ≥16GB 内存 + 独立显卡",
    cloudFallback: "默认走云端 API 智能路由（零本机算力占用）",
    manageView: "settings:models",
    githubReleaseAsset: false,
  },
];

const DEFAULT_GITHUB_REPO = "by107-xun/partita";
const DEFAULT_RELEASE_TAG = "v0.2.0";
const MAX_IMPORT_ZIP_BYTES = 180 * 1024 * 1024;
const MAX_MOD_UNZIP_BYTES = 512 * 1024 * 1024;
const ALLOWED_RUNTIME_PKG_IDS = new Set([
  "voice-local",
  "semantic-local",
  "helper-dsh",
  "local-connectors",
  "avatar-by107-full",
  "avatar-live2d-engine",
]);

const activeInstalls = new Map<string, { status: "idle" | "downloading" | "extracting" | "done" | "error"; progress: number; message: string }>();

function configFilePath(): string {
  return dataPath("modules-config.json");
}

function defaultEnabledConnections(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const m of MODULE_CATALOG) {
    if (m.layer === "connection") out[m.id] = Boolean(m.defaultEnabled);
  }
  return out;
}

export function loadModuleConfig(): ModuleConfigFile {
  const hasExistingUserData = fs.existsSync(dataPath("memory.db")) || fs.existsSync(dataPath(".env"));
  const defaults: ModuleConfigFile = {
    version: 1,
    preset: "daily_all",
    enabledConnections: defaultEnabledConnections(),
    githubRepo: DEFAULT_GITHUB_REPO,
    releaseTag: `v${detectBuildManifest().version}`,
    mirrorPrefix: "",
    onboardingCompleted: hasExistingUserData,
    updatedAt: new Date().toISOString(),
  };
  try {
    const file = configFilePath();
    if (!fs.existsSync(file)) return defaults;
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<ModuleConfigFile>;
    return {
      version: 1,
      preset: raw.preset === "lite_laptop" || raw.preset === "daily_all" || raw.preset === "offline_pro" || raw.preset === "custom"
        ? raw.preset
        : defaults.preset,
      enabledConnections: {
        ...defaults.enabledConnections,
        ...(raw.enabledConnections && typeof raw.enabledConnections === "object" ? raw.enabledConnections : {}),
      },
      githubRepo: typeof raw.githubRepo === "string" && /^[\w.-]+\/[\w.-]+$/.test(raw.githubRepo.trim())
        ? raw.githubRepo.trim()
        : defaults.githubRepo,
      releaseTag: typeof raw.releaseTag === "string" && /^[\w.-]{1,40}$/.test(raw.releaseTag.trim())
        ? raw.releaseTag.trim()
        : defaults.releaseTag,
      mirrorPrefix: typeof raw.mirrorPrefix === "string" ? raw.mirrorPrefix.trim().replace(/\/+$/, "") : "",
      onboardingCompleted: typeof raw.onboardingCompleted === "boolean" ? raw.onboardingCompleted : defaults.onboardingCompleted,
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : defaults.updatedAt,
    };
  } catch {
    return defaults;
  }
}

export function setOnboardingCompleted(done = true): ModuleConfigFile {
  const cfg = loadModuleConfig();
  cfg.onboardingCompleted = Boolean(done);
  return saveModuleConfig(cfg);
}

export function compareSemver(a: string, b: string): number {
  const pa = String(a || "").replace(/^v/i, "").split("-")[0].split(".").map((x) => Number(x) || 0);
  const pb = String(b || "").replace(/^v/i, "").split("-")[0].split(".").map((x) => Number(x) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

let cachedUpdateCheck: { at: number; result: UpdateCheckResult } | null = null;
const UPDATE_CHECK_TTL_MS = 6 * 3600_000;

export async function checkGitHubReleaseUpdate(
  opts?: { force?: boolean; fetchImpl?: typeof fetch },
): Promise<UpdateCheckResult> {
  const now = Date.now();
  if (!opts?.force && cachedUpdateCheck && now - cachedUpdateCheck.at < UPDATE_CHECK_TTL_MS) {
    return cachedUpdateCheck.result;
  }
  const cfg = loadModuleConfig();
  const manifest = detectBuildManifest();
  const currentVersion = manifest.version;
  const fallbackUrl = `https://github.com/${cfg.githubRepo}/releases`;
  const apiUrl = `https://api.github.com/repos/${cfg.githubRepo}/releases/latest`;
  const fetchFn = opts?.fetchImpl ?? fetch;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetchFn(apiUrl, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": `Partita/${currentVersion}` },
      signal: ctrl.signal,
    }).finally(() => clearTimeout(timer));
    if (res.status === 404) {
      const out: UpdateCheckResult = {
        ok: true,
        currentVersion,
        latestVersion: currentVersion,
        hasUpdate: false,
        releaseUrl: fallbackUrl,
        publishedAt: "",
        summary: "仓库暂未发布公开 Release，当前版本已是最新。",
        checkedAt: new Date(now).toISOString(),
      };
      cachedUpdateCheck = { at: now, result: out };
      return out;
    }
    if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
    const j = (await res.json()) as { tag_name?: string; html_url?: string; published_at?: string; body?: string; name?: string };
    const latestVersion = String(j.tag_name || currentVersion).replace(/^v/i, "");
    const hasUpdate = compareSemver(latestVersion, currentVersion) > 0;
    const out: UpdateCheckResult = {
      ok: true,
      currentVersion,
      latestVersion,
      hasUpdate,
      releaseUrl: typeof j.html_url === "string" && j.html_url ? j.html_url : fallbackUrl,
      publishedAt: typeof j.published_at === "string" ? j.published_at : "",
      summary: String(j.name || j.body || "").replace(/\r?\n/g, " ").trim().slice(0, 140),
      checkedAt: new Date(now).toISOString(),
    };
    cachedUpdateCheck = { at: now, result: out };
    return out;
  } catch (err) {
    return {
      ok: false,
      offline: true,
      currentVersion,
      latestVersion: currentVersion,
      hasUpdate: false,
      releaseUrl: fallbackUrl,
      publishedAt: "",
      summary: "",
      checkedAt: new Date(now).toISOString(),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

const moduleConfigListeners = new Set<(cfg: ModuleConfigFile) => void>();
let cachedEnabledMap: { mtimeMs: number; file: string; map: Record<string, boolean> } | null = null;

export function onModuleConfigChanged(cb: (cfg: ModuleConfigFile) => void): () => void {
  moduleConfigListeners.add(cb);
  return () => moduleConfigListeners.delete(cb);
}

export function isConnectionModuleEnabled(id: string): boolean {
  const fp = configFilePath();
  let mtimeMs = -1;
  try {
    mtimeMs = fs.statSync(fp).mtimeMs;
  } catch {  }
  if (!cachedEnabledMap || cachedEnabledMap.file !== fp || cachedEnabledMap.mtimeMs !== mtimeMs) {
    const cfg = loadModuleConfig();
    cachedEnabledMap = { mtimeMs, file: fp, map: { ...cfg.enabledConnections } };
  }
  if (id in cachedEnabledMap.map) return cachedEnabledMap.map[id] !== false;
  const spec = MODULE_CATALOG.find((m) => m.id === id && m.layer === "connection");
  return spec ? spec.defaultEnabled !== false : true;
}

export function saveModuleConfig(cfg: ModuleConfigFile): ModuleConfigFile {
  const next: ModuleConfigFile = { ...cfg, version: 1, updatedAt: new Date().toISOString() };
  writeFileAtomic(configFilePath(), `${JSON.stringify(next, null, 2)}\n`);
  cachedEnabledMap = null;
  for (const fn of moduleConfigListeners) {
    try { fn(next); } catch {  }
  }
  return next;
}

export function toggleConnectionModule(id: string, enabled: boolean): ModuleConfigFile {
  const spec = MODULE_CATALOG.find((m) => m.id === id && m.layer === "connection");
  if (!spec) throw new Error(`未知的连接模块：${id}`);
  const cfg = loadModuleConfig();
  cfg.enabledConnections[id] = Boolean(enabled);
  cfg.preset = "custom";
  return saveModuleConfig(cfg);
}

export function applyModulePreset(presetId: PresetId): ModuleConfigFile {
  const p = MODULE_PRESETS.find((x) => x.id === presetId);
  if (!p) throw new Error(`未知的预设档位：${presetId}`);
  const cfg = loadModuleConfig();
  cfg.preset = p.id;
  cfg.enabledConnections = { ...defaultEnabledConnections(), ...p.connections };
  return saveModuleConfig(cfg);
}

export function updateModuleMirrorConfig(patch: { githubRepo?: string; releaseTag?: string; mirrorPrefix?: string }): ModuleConfigFile {
  const cfg = loadModuleConfig();
  if (typeof patch.githubRepo === "string" && /^[\w.-]+\/[\w.-]+$/.test(patch.githubRepo.trim())) {
    cfg.githubRepo = patch.githubRepo.trim();
  }
  if (typeof patch.releaseTag === "string" && /^[\w.-]{1,40}$/.test(patch.releaseTag.trim())) {
    cfg.releaseTag = patch.releaseTag.trim();
  }
  if (typeof patch.mirrorPrefix === "string") {
    const clean = patch.mirrorPrefix.trim().replace(/\/+$/, "");
    if (!clean) {
      cfg.mirrorPrefix = "";
    } else {
      let parsed: URL | null = null;
      try { parsed = new URL(clean); } catch { parsed = null; }
      const host = (parsed?.hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
      const blockedHost = !host
        || host === "localhost"
        || host === "::1"
        || host === "0.0.0.0"
        || host.endsWith(".local")
        || host.endsWith(".internal")
        || /^127\./.test(host)
        || /^10\./.test(host)
        || /^192\.168\./.test(host)
        || /^169\.254\./.test(host)
        || /^172\.(?:1[6-9]|2\d|3[01])\./.test(host);
      if (parsed && parsed.protocol === "https:" && !parsed.username && !parsed.password && !blockedHost) {
        cfg.mirrorPrefix = clean;
      } else {
        throw new Error("下载镜像地址仅支持公网 HTTPS 地址");
      }
    }
  }
  return saveModuleConfig(cfg);
}

function dirSizeMb(target: string): number {
  if (!fs.existsSync(target)) return 0;
  let total = 0;
  const walk = (p: string) => {
    let st: fs.Stats;
    try { st = fs.statSync(p); } catch { return; }
    if (!st.isDirectory()) { total += st.size; return; }
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(p, { withFileTypes: true }); } catch { return; }
    for (const e of entries) walk(path.join(p, e.name));
  };
  walk(target);
  return Math.round((total / 1024 / 1024) * 10) / 10;
}

function detectBuildManifest(): { buildMode: "core" | "full" | "dev"; version: string } {
  try {
    const p = resPath("build-manifest.json");
    if (fs.existsSync(p)) {
      const j = JSON.parse(fs.readFileSync(p, "utf8")) as { buildMode?: string; version?: string };
      return {
        buildMode: j.buildMode === "core" ? "core" : j.buildMode === "full" ? "full" : "dev",
        version: typeof j.version === "string" && j.version ? j.version : "0.2.0",
      };
    }
  } catch {  }
  let pkgVersion = "0.2.0";
  try {
    const pkgPath = path.resolve(process.cwd(), "package.json");
    if (fs.existsSync(pkgPath)) {
      const pj = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
      if (typeof pj.version === "string" && pj.version.trim()) pkgVersion = pj.version.trim();
    }
  } catch {  }
  return { buildMode: process.env.PARTITA_PACKAGED === "1" ? "core" : "dev", version: pkgVersion };
}

function applyMirror(url: string, mirrorPrefix: string): string {
  if (!mirrorPrefix) return url;
  if (/^https:\/\/github\.com\//i.test(url)) {
    return `${mirrorPrefix}/${url}`;
  }
  return url;
}

export function buildGitHubReleaseAssetUrl(runtimePkgId: string, cfg = loadModuleConfig()): string {
  const fileName = `${runtimePkgId}-${cfg.releaseTag}-win-x64.partita-mod.zip`;
  const raw = `https://github.com/${cfg.githubRepo}/releases/download/${cfg.releaseTag}/${fileName}`;
  return applyMirror(raw, cfg.mirrorPrefix);
}

function safeDestJoin(rootDir: string, entryName: string): string | null {
  const parts = entryName.replace(/\\/g, "/").split("/").filter((s) => s && s !== "." && s !== "..");
  if (!parts.length) return null;
  const full = path.normalize(path.join(rootDir, ...parts));
  const root = path.normalize(rootDir);
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  return full;
}

export function extractModuleZipArchive(
  zipBytes: Uint8Array,
  expectedPkgId?: string,
  expectedSha256?: string,
): { pkgId: string; fileCount: number; installPath: string } {
  if (zipBytes.byteLength < 22 || zipBytes.byteLength > MAX_IMPORT_ZIP_BYTES) {
    throw new Error("模块包大小无效或超出 180MB 安全上限");
  }
  if (expectedSha256) {
    const actual = crypto.createHash("sha256").update(zipBytes).digest("hex");
    if (actual.toLowerCase() !== expectedSha256.toLowerCase()) {
      throw new Error("模块包 SHA-256 校验未通过，文件可能损坏或被篡改");
    }
  }
  let plannedUnzipBytes = 0;
  const files = unzipSync(zipBytes, {
    filter: (info) => {
      if (info.name.endsWith("/")) return false;
      plannedUnzipBytes += Math.max(0, Number(info.originalSize) || 0);
      if (plannedUnzipBytes > MAX_MOD_UNZIP_BYTES) {
        throw new Error("模块包解压后总体积超过 512MB 安全上限，已拒绝解压");
      }
      return true;
    },
  });
  const manifestRaw = files["module.json"] || files["./module.json"];
  if (!manifestRaw) {
    throw new Error("无效的模块包：根目录缺少 module.json 清单");
  }
  const manifest = JSON.parse(Buffer.from(manifestRaw).toString("utf8")) as { id?: string; version?: string };
  const pkgId = String(manifest.id || "").trim();
  if (!ALLOWED_RUNTIME_PKG_IDS.has(pkgId)) {
    throw new Error(`不允许安装的模块标识：${pkgId || "空"}（仅接受官方白名单模块）`);
  }
  if (expectedPkgId && pkgId !== expectedPkgId) {
    throw new Error(`模块标识不匹配：期望 ${expectedPkgId}，包内为 ${pkgId}`);
  }

  const targetDir = moduleInstallDir(pkgId);
  const stagingDir = `${targetDir}.staging-${Date.now()}`;
  fs.mkdirSync(stagingDir, { recursive: true });
  let fileCount = 0;
  try {
    for (const [entryName, content] of Object.entries(files)) {
      if (entryName.endsWith("/")) continue;
      const outPath = safeDestJoin(stagingDir, entryName);
      if (!outPath) throw new Error(`拒绝越界路径条目：${entryName}`);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, content);
      fileCount++;
    }
    if (!fileCount) throw new Error("模块包内容为空");
    fs.writeFileSync(
      path.join(stagingDir, "installed.json"),
      `${JSON.stringify({ id: pkgId, version: manifest.version || "0.1.0", installedAt: new Date().toISOString(), fileCount }, null, 2)}\n`,
      "utf8",
    );
    fs.mkdirSync(path.dirname(targetDir), { recursive: true });
    const backupDir = `${targetDir}.bak-${Date.now()}`;
    let hadPrev = false;
    if (fs.existsSync(targetDir)) {
      fs.renameSync(targetDir, backupDir);
      hadPrev = true;
    }
    try {
      fs.renameSync(stagingDir, targetDir);
    } catch (swapErr) {
      if (hadPrev && !fs.existsSync(targetDir) && fs.existsSync(backupDir)) {
        try { fs.renameSync(backupDir, targetDir); } catch {  }
      }
      throw swapErr;
    }
    if (hadPrev) {
      try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch {  }
    }
    clearOptionalModuleCache();
    if (pkgId === "semantic-local") {
      void initEmbed().catch(() => {});
    }
    return { pkgId, fileCount, installPath: targetDir };
  } catch (err) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    throw err;
  }
}

async function downloadFileWithProgress(
  url: string,
  onProgress: (pct: number) => void,
): Promise<Uint8Array> {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}（${url}）`);
  }
  const total = Number(res.headers.get("content-length") || 0);
  if (!res.body) {
    const ab = await res.arrayBuffer();
    onProgress(100);
    return new Uint8Array(ab);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      if (loaded > MAX_IMPORT_ZIP_BYTES) throw new Error("下载体积超出安全上限");
      if (total > 0) onProgress(Math.min(99, Math.round((loaded / total) * 100)));
    }
  }
  const out = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  onProgress(100);
  return out;
}

export function startOnlineModuleInstall(id: string): { ok: boolean; error?: string } {
  const spec = MODULE_CATALOG.find((m) => m.id === id);
  if (!spec) return { ok: false, error: `未知模块：${id}` };
  if (spec.manageView) return { ok: false, error: `请前往对应设置页管理「${spec.name}」` };
  const cur = activeInstalls.get(id);
  if (cur && (cur.status === "downloading" || cur.status === "extracting")) {
    return { ok: true };
  }

  activeInstalls.set(id, { status: "downloading", progress: 2, message: "准备下载…" });
  const cfg = loadModuleConfig();

  void (async () => {
    try {
      if (spec.runtimePkgId && spec.githubReleaseAsset) {
        const pkgReady = spec.probePackages?.length
          ? spec.probePackages.every((p) => isOptionalPackageAvailable(p, spec.runtimePkgId))
          : fs.existsSync(path.join(moduleInstallDir(spec.runtimePkgId), "installed.json"));
        if (!pkgReady) {
          const url = buildGitHubReleaseAssetUrl(spec.runtimePkgId, cfg);
          const manifestUrl = applyMirror(
            `https://github.com/${cfg.githubRepo}/releases/download/${cfg.releaseTag}/modules-manifest.json`,
            cfg.mirrorPrefix,
          );
          let expectedSha256: string | undefined;
          try {
            const mr = await fetch(manifestUrl, { redirect: "follow", signal: AbortSignal.timeout(10_000) });
            if (!mr.ok) throw new Error(`HTTP ${mr.status}`);
            const mj = (await mr.json()) as { modules?: Array<{ id?: string; sha256?: string }> };
            expectedSha256 = mj.modules?.find((m) => m.id === spec.runtimePkgId)?.sha256;
          } catch (err) {
            throw new Error(`无法获取模块完整性校验清单（modules-manifest.json），已拒绝安装：${err instanceof Error ? err.message : String(err)}`);
          }
          if (!expectedSha256 || !/^[0-9a-f]{64}$/i.test(expectedSha256)) {
            throw new Error(`模块清单缺少 ${spec.runtimePkgId} 的有效 SHA-256 校验值，已拒绝安装`);
          }
          activeInstalls.set(id, { status: "downloading", progress: 5, message: `正在从 GitHub Releases 下载 ${spec.runtimePkgId}…` });
          const bytes = await downloadFileWithProgress(url, (pct) => {
            activeInstalls.set(id, { status: "downloading", progress: Math.max(5, Math.round(pct * 0.75)), message: `下载扩展包 ${pct}%` });
          });
          activeInstalls.set(id, { status: "extracting", progress: 82, message: "校验并原子解压模块包…" });
          extractModuleZipArchive(bytes, spec.runtimePkgId, expectedSha256);
        }
      }

      if (spec.voiceModelIds?.length) {
        activeInstalls.set(id, { status: "downloading", progress: 50, message: "正在从官方开源源下载模型权重…" });
        await downloadMissingVoiceModels({ ids: spec.voiceModelIds, mirrorPrefix: cfg.mirrorPrefix });
        const vst = getVoiceDownloadState();
        const failed = vst.lastResults.find((r) => !r.ok);
        if (failed) throw new Error(failed.note || `下载模型 ${failed.id} 失败`);
      }

      if (spec.directFileModel) {
        const dest = modelPath(spec.directFileModel.relPath);
        if (!fs.existsSync(dest)) {
          const url = applyMirror(spec.directFileModel.url, cfg.mirrorPrefix);
          activeInstalls.set(id, { status: "downloading", progress: 15, message: `下载 ${spec.directFileModel.relPath}…` });
          const bytes = await downloadFileWithProgress(url, (pct) => {
            activeInstalls.set(id, { status: "downloading", progress: pct, message: `下载模型 ${pct}%` });
          });
          writeFileAtomic(dest, bytes);
        }
      }

      if (spec.layer === "connection") {
        toggleConnectionModule(spec.id, true);
      }
      if (spec.id === "model-semantic-vec" || spec.runtimePkgId === "semantic-local") {
        void initEmbed().catch(() => {});
      }
      activeInstalls.set(id, { status: "done", progress: 100, message: "已安装就绪" });
    } catch (err) {
      activeInstalls.set(id, {
        status: "error",
        progress: 0,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  })();

  return { ok: true };
}

export function uninstallModule(id: string): { ok: boolean; reclaimedMb: number; error?: string } {
  const spec = MODULE_CATALOG.find((m) => m.id === id);
  if (!spec) return { ok: false, reclaimedMb: 0, error: `未知模块：${id}` };
  let reclaimedMb = 0;

  if (spec.voiceModelIds?.length) {
    const readiness = inspectVoiceModelsReadiness();
    for (const vid of spec.voiceModelIds) {
      const m = readiness.models.find((x) => x.id === vid);
      if (m && fs.existsSync(m.absPath)) {
        reclaimedMb += dirSizeMb(m.absPath);
        fs.rmSync(m.absPath, { recursive: true, force: true });
      }
    }
  }
  if (spec.directFileModel) {
    const p = modelPath(spec.directFileModel.relPath);
    if (fs.existsSync(p)) {
      reclaimedMb += dirSizeMb(p);
      fs.rmSync(p, { force: true });
    }
  }
  if (spec.layer === "connection") {
    toggleConnectionModule(spec.id, false);
  }
  if (spec.runtimePkgId) {
    const cfg = loadModuleConfig();
    const readiness = inspectVoiceModelsReadiness();
    const voiceMap = new Map(readiness.models.map((m) => [m.id, m]));
    const stillUsedByOther = MODULE_CATALOG.some((other) => {
      if (other.id === spec.id || other.runtimePkgId !== spec.runtimePkgId) return false;
      if (other.layer === "connection") {
        return Boolean(cfg.enabledConnections[other.id] ?? other.defaultEnabled);
      }
      if (other.voiceModelIds?.length) {
        return other.voiceModelIds.some((vid) => Boolean(voiceMap.get(vid)?.installed));
      }
      if (other.directFileModel) {
        return fs.existsSync(modelPath(other.directFileModel.relPath));
      }
      return false;
    });
    if (!stillUsedByOther) {
      const dir = moduleInstallDir(spec.runtimePkgId);
      if (fs.existsSync(dir)) {
        reclaimedMb += dirSizeMb(dir);
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }
  clearOptionalModuleCache();
  activeInstalls.delete(id);
  return { ok: true, reclaimedMb: Math.round(reclaimedMb * 10) / 10 };
}

export function getModulesOverview(): ModulesOverview {
  const cfg = loadModuleConfig();
  const manifest = detectBuildManifest();
  const voiceReadiness = inspectVoiceModelsReadiness();
  const voiceMap = new Map(voiceReadiness.models.map((m) => [m.id, m]));

  const evaluate = (spec: ModuleSpec): ModuleRuntimeView => {
    const runtimeInstalledDir = spec.runtimePkgId ? moduleInstallDir(spec.runtimePkgId) : "";
    const hasModDir = Boolean(runtimeInstalledDir && fs.existsSync(path.join(runtimeInstalledDir, "installed.json")));
    const pkgsOk = spec.probePackages?.length
      ? spec.probePackages.every((p) => isOptionalPackageAvailable(p, spec.runtimePkgId))
      : !spec.runtimePkgId || hasModDir;

    let modelsOk = true;
    let diskMb = hasModDir ? dirSizeMb(runtimeInstalledDir) : 0;

    if (spec.voiceModelIds?.length) {
      for (const vid of spec.voiceModelIds) {
        const vm = voiceMap.get(vid);
        if (!vm?.installed) modelsOk = false;
        if (vm?.installed) diskMb += vm.sizeMb;
      }
    }
    if (spec.directFileModel) {
      const p = modelPath(spec.directFileModel.relPath);
      if (fs.existsSync(p)) diskMb += dirSizeMb(p);
      else modelsOk = false;
    }
    if (spec.id === "model-semantic-vec") {
      const tfCache = modelPath("tfjs-cache");
      if (fs.existsSync(tfCache)) diskMb += dirSizeMb(tfCache);
    }

    const installed = spec.manageView
      ? false
      : spec.layer === "connection"
        ? pkgsOk
        : pkgsOk && modelsOk;

    const enabled = spec.layer === "connection"
      ? (cfg.enabledConnections[spec.id] ?? Boolean(spec.defaultEnabled))
      : installed;

    const st = activeInstalls.get(spec.id) ?? { status: "idle" as const, progress: 0, message: "" };
    const canInstallOnline = !spec.manageView && Boolean(spec.githubReleaseAsset || spec.voiceModelIds?.length || spec.directFileModel);
    const canUninstall = !spec.manageView && (hasModDir || (Boolean(spec.voiceModelIds?.length || spec.directFileModel) && diskMb > 0));

    return {
      ...spec,
      enabled,
      installed,
      runtimeReady: pkgsOk,
      diskMb: Math.round(diskMb * 10) / 10,
      canInstallOnline,
      canUninstall,
      installState: st,
    };
  };

  const connections = MODULE_CATALOG.filter((m) => m.layer === "connection").map(evaluate);
  const localModels = MODULE_CATALOG.filter((m) => m.layer === "local_model").map(evaluate);

  const hiddenNavTabs: string[] = [];
  for (const c of connections) {
    if (!c.enabled && c.navTabs?.length) {
      for (const t of c.navTabs) hiddenNavTabs.push(t);
    }
  }

  const totalDiskMb = Math.round(
    (dirSizeMb(modulesRootDir()) + voiceReadiness.models.reduce((a, b) => a + (b.installed ? b.sizeMb : 0), 0)) * 10,
  ) / 10;

  return {
    buildMode: manifest.buildMode,
    version: manifest.version,
    preset: cfg.preset,
    githubRepo: cfg.githubRepo,
    releaseTag: cfg.releaseTag,
    mirrorPrefix: cfg.mirrorPrefix,
    onboardingCompleted: cfg.onboardingCompleted,
    modulesRoot: modulesRootDir(),
    totalDiskMb,
    enabledConnectionCount: connections.filter((c) => c.enabled).length,
    installedModelCount: localModels.filter((m) => m.installed).length,
    hiddenNavTabs,
    presets: MODULE_PRESETS.map(({ id, label, desc, approxTotalMb }) => ({ id, label, desc, approxTotalMb })),
    connections,
    localModels,
  };
}

function isLoopbackReq(req: IncomingMessage): boolean {
  const addr = String(req.socket?.remoteAddress || "");
  return /^(?:::1|127\.|::ffff:127\.)/.test(addr);
}

async function readJsonBody(req: IncomingMessage, maxBytes = 32_768): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) {
    raw += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    if (raw.length > maxBytes) break;
  }
  try { return JSON.parse(raw || "{}") as Record<string, unknown>; } catch { return {}; }
}

export async function handleModuleManagerHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const cleanPath = (req.url || "").split("?")[0];
  if (!cleanPath.startsWith("/api/modules") && cleanPath !== "/api/system/update-check") return false;

  const cors = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Partita-File-Name",
  };
  if (req.method === "OPTIONS") {
    res.writeHead(204, cors);
    res.end();
    return true;
  }
  if (!isLoopbackReq(req)) {
    res.writeHead(403, cors);
    res.end(JSON.stringify({ ok: false, error: "仅允许本机回环管理模块与本地模型" }));
    return true;
  }

  try {
    if (req.method === "GET" && (cleanPath === "/api/modules/update-check" || cleanPath === "/api/system/update-check")) {
      const force = new URL(req.url || "/", "http://127.0.0.1").searchParams.get("force") === "1";
      const result = await checkGitHubReleaseUpdate({ force });
      res.writeHead(200, cors);
      res.end(JSON.stringify(result));
      return true;
    }

    if (req.method === "POST" && cleanPath === "/api/modules/onboarding") {
      const b = await readJsonBody(req);
      setOnboardingCompleted(b.completed !== false);
      res.writeHead(200, cors);
      res.end(JSON.stringify({ ok: true, overview: getModulesOverview() }));
      return true;
    }

    if (req.method === "GET" && cleanPath === "/api/modules") {
      res.writeHead(200, cors);
      res.end(JSON.stringify({ ok: true, overview: getModulesOverview() }));
      return true;
    }

    if (req.method === "POST" && cleanPath === "/api/modules/toggle") {
      const b = await readJsonBody(req);
      toggleConnectionModule(String(b.id || ""), Boolean(b.enabled));
      res.writeHead(200, cors);
      res.end(JSON.stringify({ ok: true, overview: getModulesOverview() }));
      return true;
    }

    if (req.method === "POST" && cleanPath === "/api/modules/preset") {
      const b = await readJsonBody(req);
      applyModulePreset(String(b.preset || "") as PresetId);
      res.writeHead(200, cors);
      res.end(JSON.stringify({ ok: true, overview: getModulesOverview() }));
      return true;
    }

    if (req.method === "POST" && cleanPath === "/api/modules/mirror") {
      const b = await readJsonBody(req);
      updateModuleMirrorConfig({
        githubRepo: typeof b.githubRepo === "string" ? b.githubRepo : undefined,
        releaseTag: typeof b.releaseTag === "string" ? b.releaseTag : undefined,
        mirrorPrefix: typeof b.mirrorPrefix === "string" ? b.mirrorPrefix : undefined,
      });
      res.writeHead(200, cors);
      res.end(JSON.stringify({ ok: true, overview: getModulesOverview() }));
      return true;
    }

    if (req.method === "POST" && cleanPath === "/api/modules/install") {
      const b = await readJsonBody(req);
      const out = startOnlineModuleInstall(String(b.id || ""));
      res.writeHead(out.ok ? 200 : 400, cors);
      res.end(JSON.stringify({ ...out, overview: getModulesOverview() }));
      return true;
    }

    if (req.method === "POST" && cleanPath === "/api/modules/uninstall") {
      const b = await readJsonBody(req);
      const out = uninstallModule(String(b.id || ""));
      res.writeHead(out.ok ? 200 : 400, cors);
      res.end(JSON.stringify({ ...out, overview: getModulesOverview() }));
      return true;
    }

    if (req.method === "POST" && cleanPath === "/api/modules/import-zip") {
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.byteLength;
        if (total > MAX_IMPORT_ZIP_BYTES) {
          res.writeHead(413, cors);
          res.end(JSON.stringify({ ok: false, error: "离线模块包超出 180MB 上限" }));
          return true;
        }
        chunks.push(buf);
      }
      const raw = Buffer.concat(chunks);
      const installed = extractModuleZipArchive(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
      res.writeHead(200, cors);
      res.end(JSON.stringify({ ok: true, installed, overview: getModulesOverview() }));
      return true;
    }
  } catch (err) {
    res.writeHead(400, cors);
    res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  return false;
}
