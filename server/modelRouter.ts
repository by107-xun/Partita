import fs from "node:fs";
import path from "node:path";
import OpenAI from "openai";
import { dataDir, dataPath } from "./paths";
import { privacyOn } from "./privacy";
import { localJudgeConfig, ollamaOptions } from "./judge/LocalJudge";
import { recordUsage, usageMonthCostCny, usageTodayCostCny } from "./memory";
import { allowsCloudCall, noteBudgetBlocked, type CallPriority } from "./budgetGuard";
import { appDayKey } from "./timezone";
import { neutralizeMasterWordForLLM } from "./userAddressing";
import type {
  ModelProviderKind,
  ModelProviderView,
  ModelRoutingPresetId,
  ModelRoutingView,
  ModelSlotConfig,
  ModelSlotId,
  ModelSlotView,
  SlotFallbackConfig,
} from "../shared/protocol";

export const MODEL_SLOT_IDS: readonly ModelSlotId[] = [
  "chat",
  "fast_judge",
  "vision",
  "extract",
  "social_todo",
  "quest_review",
  "live_answer",
] as const;

export interface SlotMeta {
  id: ModelSlotId;
  label: string;
  desc: string;
  privacyLocksLocal: boolean;
  isVision?: boolean;
}

export const SLOT_META: Record<ModelSlotId, SlotMeta> = {
  chat: {
    id: "chat",
    label: "主对话与陪伴",
    desc: "日常聊天、主动开口、记忆总结、情绪与反思",
    privacyLocksLocal: false,
  },
  fast_judge: {
    id: "fast_judge",
    label: "快速实时判断器",
    desc: "噪音闸、群聊插话闸、路由意图分类、要不要联网搜（低延迟）",
    privacyLocksLocal: true,
  },
  vision: {
    id: "vision",
    label: "视觉识图",
    desc: "看屏幕、手机截图/照片、微信图片、课表识图",
    privacyLocksLocal: true,
    isVision: true,
  },
  extract: {
    id: "extract",
    label: "长文本整理与抽取",
    desc: "录屏/随身听要点抽取、课后总结、事件线与事件卡归并",
    privacyLocksLocal: true,
  },
  social_todo: {
    id: "social_todo",
    label: "社交与待办跟进",
    desc: "微信抽待办、待办去重、跨源消账回头看、私聊回复推荐与要点卡",
    privacyLocksLocal: false,
  },
  quest_review: {
    id: "quest_review",
    label: "任务补料与独立复核",
    desc: "RPG 补料验收与交付质量复核（自动校验与执行 Agent 异族）",
    privacyLocksLocal: true,
  },
  live_answer: {
    id: "live_answer",
    label: "实时答题",
    desc: "课堂/会议跟听实时快答（可单独配更快或更强模型）",
    privacyLocksLocal: false,
  },
};

export const ROUTING_PRESETS: readonly {
  id: ModelRoutingPresetId;
  name: string;
  platforms: string;
  desc: string;
}[] = [
  {
    id: "dual_recommended",
    name: "双平台满血（推荐）",
    platforms: "2 平台：DeepSeek + 硅基流动",
    desc: "对话/搜索/干活用 DeepSeek；视觉识图与免费小模型判断/兜底用硅基流动，本机 Ollama 优先加速判断",
  },
  {
    id: "local_first",
    name: "本机优先省钱",
    platforms: "1 平台：仅 DeepSeek + 本机 Ollama",
    desc: "有独显电脑最省心：判断、视觉、整理与复核优先本机免费跑，主对话与社交待办走 DeepSeek",
  },
  {
    id: "deepseek_only",
    name: "单平台·仅 DeepSeek",
    platforms: "1 平台：仅 DeepSeek",
    desc: "全部文本与搜索只注册 DeepSeek 一家，视觉识图走本机 Ollama",
  },
  {
    id: "siliconflow_only",
    name: "单平台·仅硅基流动",
    platforms: "1 平台：仅硅基流动",
    desc: "全云端只注册硅基流动一家：DeepSeek-V4.1-Flash 对话 + Qwen3-VL 识图 + Qwen3.5-4B 判断 + CosyVoice2 声音克隆一把 Key 通吃",
  },
  {
    id: "siliconflow_saver",
    name: "省钱保质·硅基分层（推荐省钱）",
    platforms: "1 平台：仅硅基流动（不增新平台）",
    desc: "主对话用 DeepSeek-V4.1-Flash（享 50 倍前缀缓存）；免费 Qwen3.5-4B 做初筛门卫；实测满分 MoE 模型 Qwen3.5-35B-A3B 承接抽取与社交待办，单日费用直降 80%+",
  },
];

interface ProviderDef {
  id: string;
  kind: ModelProviderKind;
  name: string;
  baseUrl: string;
  builtin: boolean;
  recommended?: boolean;
  badge?: string;
  envVar?: string;
  suggestedModels: string[];
  supportsVision?: boolean;
}

const BUILTIN_PROVIDERS: readonly ProviderDef[] = [
  {
    id: "deepseek",
    kind: "deepseek",
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com",
    builtin: true,
    recommended: true,
    badge: "推荐 · 主力对话 + 联网搜索 + dsh 帮办",
    envVar: "DEEPSEEK_API_KEY",
    suggestedModels: ["deepseek-flash", "deepseek-v4-pro", "deepseek-chat", "deepseek-reasoner"],
    supportsVision: false,
  },
  {
    id: "siliconflow",
    kind: "siliconflow",
    name: "硅基流动 SiliconFlow",
    baseUrl: "https://api.siliconflow.cn/v1",
    builtin: true,
    recommended: true,
    badge: "推荐 · 多模态识图 + 免费小模型判断 + 声音克隆",
    envVar: "SILICONFLOW_API_KEY",
    suggestedModels: [
      "deepseek-ai/DeepSeek-V4.1-Flash",
      "deepseek-ai/DeepSeek-V4-Pro",
      "Qwen/Qwen3-VL-30B-A3B-Instruct",
      "Qwen/Qwen3-VL-8B-Instruct",
      "Qwen/Qwen3.5-4B",
      "Qwen/Qwen3.8-27B",
      "zai-org/GLM-5.3-Flash",
    ],
    supportsVision: true,
  },
  {
    id: "dashscope",
    kind: "dashscope",
    name: "阿里百炼 DashScope",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    builtin: true,
    badge: "可选 · 通义千问全系（文本 + VL 视觉）",
    envVar: "DASHSCOPE_API_KEY",
    suggestedModels: ["qwen-plus", "qwen-turbo", "qwen-max", "qwen-vl-max", "qwen-vl-plus"],
    supportsVision: true,
  },
  {
    id: "zhipu",
    kind: "zhipu",
    name: "智谱清言 GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    builtin: true,
    badge: "可选 · 含免费看图 glm-4v-flash",
    envVar: "ZHIPU_API_KEY",
    suggestedModels: ["glm-4-flash", "glm-4v-flash", "glm-4-plus"],
    supportsVision: true,
  },
  {
    id: "openrouter",
    kind: "openrouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    builtin: true,
    badge: "可选 · 海外多模型聚合路由",
    envVar: "OPENROUTER_API_KEY",
    suggestedModels: ["anthropic/claude-sonnet-4", "openai/gpt-4o-mini", "google/gemini-2.5-flash", "deepseek/deepseek-chat"],
    supportsVision: true,
  },
  {
    id: "openai",
    kind: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    builtin: true,
    badge: "可选 · 官方 GPT 接口",
    envVar: "OPENAI_API_KEY",
    suggestedModels: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini"],
    supportsVision: true,
  },
];

interface PersistedRoutes {
  version: 1;
  customProviders: {
    id: string;
    kind: ModelProviderKind;
    name: string;
    baseUrl: string;
    suggestedModels: string[];
    supportsVision?: boolean;
  }[];
  providerOverrides: Record<string, { baseUrl?: string; suggestedModels?: string[] }>;
  slots: Record<ModelSlotId, ModelSlotConfig>;
}

const ROUTES_FILE = () => dataPath("model-routes.json");
const KEYS_FILE = () => dataPath("model-provider-keys.json");
const ENV_FILE = () => path.join(dataDir(), ".env");

let customFileOverride: { routes?: string; keys?: string; env?: string } = {};
export function _setModelRouterFilesForTest(files: { routes?: string; keys?: string; env?: string } | null): void {
  customFileOverride = files ? { ...files } : {};
  cachedRoutes = null;
  cachedKeys = null;
  clientCache.clear();
  cachedLocalModels = { at: 0, running: false, models: [] };
  liveModelFetchedAt.clear();
}

const routesPath = () => customFileOverride.routes ?? ROUTES_FILE();
const keysPath = () => customFileOverride.keys ?? KEYS_FILE();
const envPath = () => customFileOverride.env ?? ENV_FILE();

function upsertEnvText(text: string, name: string, value: string): string {
  const lines = text.split(/\r?\n/);
  const re = new RegExp(`^\\s*${name}\\s*=`);
  const kept = lines.filter((l) => !re.test(l));
  while (kept.length && kept[kept.length - 1] === "") kept.pop();
  if (value) kept.push(`${name}=${value}`);
  return kept.length ? kept.join("\n") + "\n" : "";
}

function validUrl(url: string): string {
  const u = url.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(u)) throw new Error("接口地址必须以 http:// 或 https:// 开头");
  return u.slice(0, 500);
}

function readLegacyLocalModelSettings(): { judgeOn?: boolean; privateViaCloud?: boolean } {
  try {
    return JSON.parse(fs.readFileSync(dataPath("local-model.json"), "utf8")) as { judgeOn?: boolean; privateViaCloud?: boolean };
  } catch {
    return {};
  }
}

function readLegacyVisionSettings(): { provider?: string; baseUrl?: string; cloudModel?: string; localModel?: string; apiKey?: string } {
  try {
    return JSON.parse(fs.readFileSync(dataPath("vision-settings.json"), "utf8")) as {
      provider?: string; baseUrl?: string; cloudModel?: string; localModel?: string; apiKey?: string;
    };
  } catch {
    return {};
  }
}

function buildPresetSlots(preset: ModelRoutingPresetId, env: NodeJS.ProcessEnv = process.env): Record<ModelSlotId, ModelSlotConfig> {
  const localModel = env.PARTITA_LOCAL_JUDGE_MODEL?.trim() || localJudgeConfig().model;
  const chatModel = env.CHAT_MODEL?.trim() || "deepseek-chat";
  const sfJudge = env.PARTITA_SILICON_JUDGE_MODEL?.trim() || "Qwen/Qwen3.5-4B";
  const sfVision = env.PARTITA_VISION_SF_MODEL?.trim() || "Qwen/Qwen3-VL-30B-A3B-Instruct";

  if (preset === "local_first") {
    return {
      chat: { id: "chat", mode: "cloud", providerId: "deepseek", model: chatModel },
      fast_judge: {
        id: "fast_judge", mode: "local", providerId: "ollama", model: localModel,
        fallback: { enabled: true, mode: "cloud", providerId: "deepseek", model: chatModel },
      },
      vision: {
        id: "vision", mode: "local", providerId: "ollama", model: localModel,
        fallback: { enabled: false, mode: "cloud", providerId: "siliconflow", model: sfVision },
      },
      extract: {
        id: "extract", mode: "local", providerId: "ollama", model: localModel,
        fallback: { enabled: true, mode: "cloud", providerId: "deepseek", model: chatModel },
      },
      social_todo: { id: "social_todo", mode: "cloud", providerId: "deepseek", model: chatModel },
      quest_review: {
        id: "quest_review", mode: "local", providerId: "ollama", model: localModel,
        fallback: { enabled: true, mode: "cloud", providerId: "deepseek", model: "deepseek-flash" },
      },
      live_answer: { id: "live_answer", mode: "cloud", providerId: "deepseek", model: chatModel },
    };
  }

  if (preset === "deepseek_only") {
    return {
      chat: { id: "chat", mode: "cloud", providerId: "deepseek", model: chatModel },
      fast_judge: {
        id: "fast_judge", mode: "cloud", providerId: "deepseek", model: chatModel,
        fallback: { enabled: true, mode: "local", providerId: "ollama", model: localModel },
      },
      vision: {
        id: "vision", mode: "local", providerId: "ollama", model: localModel,
        fallback: { enabled: false, mode: "cloud", providerId: "deepseek", model: chatModel },
      },
      extract: {
        id: "extract", mode: "cloud", providerId: "deepseek", model: chatModel,
        fallback: { enabled: true, mode: "local", providerId: "ollama", model: localModel },
      },
      social_todo: { id: "social_todo", mode: "cloud", providerId: "deepseek", model: chatModel },
      quest_review: {
        id: "quest_review", mode: "cloud", providerId: "deepseek", model: "deepseek-flash",
        fallback: { enabled: true, mode: "local", providerId: "ollama", model: localModel },
      },
      live_answer: { id: "live_answer", mode: "cloud", providerId: "deepseek", model: chatModel },
    };
  }

  if (preset === "siliconflow_only") {
    return {
      chat: { id: "chat", mode: "cloud", providerId: "siliconflow", model: "deepseek-ai/DeepSeek-V4.1-Flash" },
      fast_judge: {
        id: "fast_judge", mode: "cloud", providerId: "siliconflow", model: sfJudge,
        fallback: { enabled: true, mode: "cloud", providerId: "siliconflow", model: "deepseek-ai/DeepSeek-V4.1-Flash" },
      },
      vision: {
        id: "vision", mode: "cloud", providerId: "siliconflow", model: sfVision,
        fallback: { enabled: true, mode: "cloud", providerId: "siliconflow", model: "Qwen/Qwen3-VL-8B-Instruct" },
      },
      extract: {
        id: "extract", mode: "cloud", providerId: "siliconflow", model: "deepseek-ai/DeepSeek-V4.1-Flash",
        fallback: { enabled: true, mode: "local", providerId: "ollama", model: localModel },
      },
      social_todo: { id: "social_todo", mode: "cloud", providerId: "siliconflow", model: "deepseek-ai/DeepSeek-V4.1-Flash" },
      quest_review: {
        id: "quest_review", mode: "cloud", providerId: "siliconflow", model: "Qwen/Qwen3.8-27B",
        fallback: { enabled: true, mode: "local", providerId: "ollama", model: localModel },
      },
      live_answer: { id: "live_answer", mode: "cloud", providerId: "siliconflow", model: "deepseek-ai/DeepSeek-V4.1-Flash" },
    };
  }

  if (preset === "siliconflow_saver") {
    return {
      chat: { id: "chat", mode: "cloud", providerId: "siliconflow", model: "deepseek-ai/DeepSeek-V4.1-Flash" },
      fast_judge: {
        id: "fast_judge", mode: "cloud", providerId: "siliconflow", model: sfJudge,
        fallback: { enabled: true, mode: "local", providerId: "ollama", model: localModel },
      },
      vision: {
        id: "vision", mode: "cloud", providerId: "siliconflow", model: sfVision,
        fallback: { enabled: true, mode: "cloud", providerId: "siliconflow", model: "Qwen/Qwen3-VL-8B-Instruct" },
      },
      extract: {
        id: "extract", mode: "cloud", providerId: "siliconflow", model: "Qwen/Qwen3.5-35B-A3B",
        fallback: { enabled: true, mode: "cloud", providerId: "siliconflow", model: "deepseek-ai/DeepSeek-V4.1-Flash" },
      },
      social_todo: {
        id: "social_todo", mode: "cloud", providerId: "siliconflow", model: "Qwen/Qwen3.5-35B-A3B",
        fallback: { enabled: true, mode: "cloud", providerId: "siliconflow", model: "deepseek-ai/DeepSeek-V4.1-Flash" },
      },
      quest_review: {
        id: "quest_review", mode: "cloud", providerId: "siliconflow", model: "Qwen/Qwen3.5-35B-A3B",
        fallback: { enabled: true, mode: "local", providerId: "ollama", model: localModel },
      },
      live_answer: { id: "live_answer", mode: "cloud", providerId: "siliconflow", model: "deepseek-ai/DeepSeek-V4.1-Flash" },
    };
  }

  return {
    chat: { id: "chat", mode: "cloud", providerId: "deepseek", model: chatModel },
    fast_judge: {
      id: "fast_judge", mode: "local", providerId: "ollama", model: localModel,
      fallback: { enabled: true, mode: "cloud", providerId: "siliconflow", model: sfJudge },
    },
    vision: {
      id: "vision", mode: "cloud", providerId: "siliconflow", model: sfVision,
      fallback: { enabled: true, mode: "local", providerId: "ollama", model: localModel },
    },
    extract: {
      id: "extract", mode: "cloud", providerId: "deepseek", model: chatModel,
      fallback: { enabled: true, mode: "local", providerId: "ollama", model: localModel },
    },
    social_todo: { id: "social_todo", mode: "cloud", providerId: "deepseek", model: chatModel },
    quest_review: {
      id: "quest_review", mode: "cloud", providerId: "deepseek", model: "deepseek-flash",
      fallback: { enabled: true, mode: "local", providerId: "ollama", model: localModel },
    },
    live_answer: { id: "live_answer", mode: "cloud", providerId: "deepseek", model: chatModel },
  };
}

function defaultRoutesFromLegacy(env: NodeJS.ProcessEnv = process.env): PersistedRoutes {
  const legacyLocal = readLegacyLocalModelSettings();
  const legacyVision = readLegacyVisionSettings();
  const localModel = env.PARTITA_LOCAL_JUDGE_MODEL?.trim() || localJudgeConfig().model;
  const hasSf = !!env.SILICONFLOW_API_KEY?.trim();
  const hasDs = !!env.DEEPSEEK_API_KEY?.trim();
  const base = buildPresetSlots(hasSf ? "dual_recommended" : hasDs ? "local_first" : "dual_recommended", env);

  const judgeLocal = legacyLocal.judgeOn ?? localJudgeConfig().enabled;
  if (!judgeLocal) {
    base.fast_judge = hasSf
      ? {
          id: "fast_judge", mode: "cloud", providerId: "siliconflow", model: env.PARTITA_SILICON_JUDGE_MODEL?.trim() || "Qwen/Qwen3.5-4B",
          fallback: { enabled: true, mode: "cloud", providerId: "deepseek", model: env.CHAT_MODEL?.trim() || "deepseek-chat" },
        }
      : {
          id: "fast_judge", mode: "cloud", providerId: "deepseek", model: env.CHAT_MODEL?.trim() || "deepseek-chat",
          fallback: { enabled: true, mode: "local", providerId: "ollama", model: localModel },
        };
  }
  const privCloud = legacyLocal.privateViaCloud ?? (env.PARTITA_PRIVATE_VIA_CLOUD === "1");
  base.extract = {
    id: "extract",
    mode: "cloud",
    providerId: "deepseek",
    model: env.CHAT_MODEL?.trim() || "deepseek-chat",
    fallback: { enabled: true, mode: "local", providerId: "ollama", model: localModel },
  };
  if (legacyVision.provider === "local" && !privCloud) {
    base.vision = {
      id: "vision", mode: "local", providerId: "ollama", model: legacyVision.localModel?.trim() || localModel,
      fallback: { enabled: hasSf, mode: "cloud", providerId: "siliconflow", model: env.PARTITA_VISION_SF_MODEL?.trim() || "Qwen/Qwen3-VL-30B-A3B-Instruct" },
    };
  }

  return {
    version: 1,
    customProviders: [],
    providerOverrides: {},
    slots: base,
  };
}

let cachedRoutes: PersistedRoutes | null = null;
let cachedKeys: Record<string, string> | null = null;

function loadRoutes(): PersistedRoutes {
  if (cachedRoutes) return cachedRoutes;
  const fallback = defaultRoutesFromLegacy();
  try {
    const raw = JSON.parse(fs.readFileSync(routesPath(), "utf8")) as Partial<PersistedRoutes>;
    const slots = { ...fallback.slots };
    if (raw.slots && typeof raw.slots === "object") {
      for (const id of MODEL_SLOT_IDS) {
        const s = raw.slots[id];
        if (s && (s.mode === "local" || s.mode === "cloud") && typeof s.providerId === "string" && typeof s.model === "string") {
          slots[id] = {
            id,
            mode: s.mode,
            providerId: s.providerId.trim() || (s.mode === "local" ? "ollama" : "deepseek"),
            model: s.model.trim(),
            ...(s.fallback && typeof s.fallback === "object"
              ? {
                  fallback: {
                    enabled: !!s.fallback.enabled,
                    mode: s.fallback.mode === "local" ? "local" : "cloud",
                    providerId: String(s.fallback.providerId ?? "").trim() || (s.fallback.mode === "local" ? "ollama" : "deepseek"),
                    model: String(s.fallback.model ?? "").trim(),
                  },
                }
              : {}),
          };
        }
      }
    }
    const customProviders = Array.isArray(raw.customProviders)
      ? raw.customProviders
          .filter((p) => p && typeof p.id === "string" && p.id.trim() && typeof p.baseUrl === "string")
          .map((p) => ({
            id: p.id.trim(),
            kind: (p.kind || "custom") as ModelProviderKind,
            name: String(p.name || p.id).trim().slice(0, 40),
            baseUrl: String(p.baseUrl).trim().replace(/\/+$/, ""),
            suggestedModels: Array.isArray(p.suggestedModels) ? p.suggestedModels.map(String).filter(Boolean).slice(0, 300) : [],
            supportsVision: p.supportsVision !== false,
          }))
      : [];
    cachedRoutes = {
      version: 1,
      customProviders,
      providerOverrides: raw.providerOverrides && typeof raw.providerOverrides === "object" ? raw.providerOverrides : {},
      slots,
    };
    return cachedRoutes;
  } catch {
    cachedRoutes = fallback;
    return cachedRoutes;
  }
}

function saveRoutes(r: PersistedRoutes): void {
  cachedRoutes = r;
  try {
    const file = routesPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(r, null, 2), "utf8");
    fs.renameSync(`${file}.tmp`, file);
  } catch (e) {
    console.warn("[模型路由] 存盘失败（本次内存已生效）：", e instanceof Error ? e.message : e);
  }
}

function loadProviderKeys(): Record<string, string> {
  if (cachedKeys) return cachedKeys;
  try {
    const raw = JSON.parse(fs.readFileSync(keysPath(), "utf8")) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) if (typeof v === "string" && v.trim()) out[k] = v.trim();
    cachedKeys = out;
    return out;
  } catch {
    cachedKeys = {};
    return cachedKeys;
  }
}

function saveProviderKeys(map: Record<string, string>): void {
  cachedKeys = map;
  try {
    const file = keysPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(map, null, 2), "utf8");
    fs.renameSync(`${file}.tmp`, file);
  } catch (e) {
    console.warn("[模型路由] 密钥存盘失败：", e instanceof Error ? e.message : e);
  }
}

const listeners: (() => void)[] = [];
export function onModelRoutingChanged(fn: () => void): void {
  listeners.push(fn);
}

export interface ProviderAuthErrorInfo {
  providerId: string;
  providerName: string;
  status: number;
  fallbackUsed?: string;
}
const authErrorListeners = new Set<(info: ProviderAuthErrorInfo) => void>();
const lastAuthAlertAt = new Map<string, number>();
const AUTH_ALERT_COOLDOWN_MS = 6 * 3_600_000;

export function onProviderAuthError(fn: (info: ProviderAuthErrorInfo) => void): () => void {
  authErrorListeners.add(fn);
  return () => authErrorListeners.delete(fn);
}

export function _resetProviderAuthAlertsForTest(): void {
  lastAuthAlertAt.clear();
}

export function isProviderAuthOrBillingError(err: unknown): { matched: boolean; status?: number } {
  const statusRaw = Number((err as { status?: unknown; statusCode?: unknown } | null)?.status
    ?? (err as { statusCode?: unknown } | null)?.statusCode);
  if (statusRaw === 401 || statusRaw === 402 || statusRaw === 403) {
    return { matched: true, status: statusRaw };
  }
  const msg = String(err instanceof Error ? err.message : err ?? "");
  const codeM = /\b(401|402|403)\b/.exec(msg);
  if (codeM) return { matched: true, status: Number(codeM[1]) };
  if (/unauthorized|invalid api key|incorrect api key|authentication failed|insufficient balance/i.test(msg)) {
    return { matched: true, status: /balance/i.test(msg) ? 402 : 401 };
  }
  return { matched: false };
}

function emitProviderAuthError(info: ProviderAuthErrorInfo, now = Date.now()): void {
  const prev = lastAuthAlertAt.get(info.providerId) ?? 0;
  if (prev > 0 && now - prev < AUTH_ALERT_COOLDOWN_MS) return;
  lastAuthAlertAt.set(info.providerId, now);
  for (const fn of authErrorListeners) {
    try { fn(info); } catch {  }
  }
}

function notifyChanged(): void {
  clientCache.clear();
  lastAuthAlertAt.clear();
  for (const fn of listeners) {
    try { fn(); } catch {  }
  }
}

export function allProviders(): ProviderDef[] {
  const r = loadRoutes();
  const builtins = BUILTIN_PROVIDERS.map((p) => {
    const ov = r.providerOverrides[p.id];
    const models = ov?.suggestedModels?.length
      ? [...new Set([...ov.suggestedModels, ...p.suggestedModels])].slice(0, 300)
      : [...p.suggestedModels];
    return {
      ...p,
      baseUrl: ov?.baseUrl?.trim() || p.baseUrl,
      suggestedModels: models,
    };
  });
  const customs: ProviderDef[] = r.customProviders.map((c) => ({
    ...c,
    builtin: false,
  }));
  return [...builtins, ...customs];
}

export function getProvider(id: string): ProviderDef | undefined {
  return allProviders().find((p) => p.id === id);
}

export function getProviderApiKey(id: string, env: NodeJS.ProcessEnv = process.env): string {
  const p = getProvider(id);
  if (p?.envVar) {
    const fromEnv = env[p.envVar]?.trim();
    if (fromEnv) return fromEnv;
  }
  return loadProviderKeys()[id]?.trim() ?? "";
}

export function syncProviderKeyStore(providerId: string, newKey: string): void {
  const id = providerId.trim();
  if (!id) return;
  const k = newKey.trim();
  const keys = { ...loadProviderKeys() };
  if (k) keys[id] = k;
  else delete keys[id];
  saveProviderKeys(keys);
  notifyChanged();
}

export function getSlotConfig(id: ModelSlotId): ModelSlotConfig {
  const s = loadRoutes().slots[id];
  return { ...s, ...(s.fallback ? { fallback: { ...s.fallback } } : {}) };
}

export function syncSlotMode(id: ModelSlotId, mode: "local" | "cloud"): void {
  const r = loadRoutes();
  const cur = r.slots[id];
  if (!cur || cur.mode === mode) return;
  const localModel = process.env.PARTITA_LOCAL_JUDGE_MODEL?.trim() || localJudgeConfig().model;
  if (mode === "local") {
    r.slots[id] = {
      ...cur,
      mode: "local",
      providerId: "ollama",
      model: cur.mode === "local" ? cur.model : localModel,
      fallback: cur.fallback ?? { enabled: true, mode: "cloud", providerId: cur.providerId !== "ollama" ? cur.providerId : "deepseek", model: cur.model || "deepseek-chat" },
    };
  } else {
    const cloudProv = cur.fallback?.mode === "cloud" ? cur.fallback.providerId : (getProviderApiKey("siliconflow") && id === "fast_judge" ? "siliconflow" : "deepseek");
    const cloudModel = cur.fallback?.mode === "cloud" && cur.fallback.model
      ? cur.fallback.model
      : (cloudProv === "siliconflow" && id === "fast_judge" ? "Qwen/Qwen3.5-4B" : process.env.CHAT_MODEL?.trim() || "deepseek-chat");
    r.slots[id] = {
      ...cur,
      mode: "cloud",
      providerId: cloudProv,
      model: cloudModel,
      fallback: { enabled: true, mode: "local", providerId: "ollama", model: localModel },
    };
  }
  saveRoutes(r);
  notifyChanged();
}

export function setSlotConfig(cfg: ModelSlotConfig): ModelSlotConfig {
  if (!MODEL_SLOT_IDS.includes(cfg.id)) throw new Error(`未知功能槽位：${cfg.id}`);
  const mode = cfg.mode === "local" ? "local" : "cloud";
  const providerId = mode === "local" ? "ollama" : cfg.providerId.trim();
  if (mode === "cloud" && !getProvider(providerId)) throw new Error(`找不到供应商：${providerId}`);
  const model = cfg.model.trim();
  if (!model) throw new Error("请填写模型名称");
  const fallback = cfg.fallback
    ? {
        enabled: !!cfg.fallback.enabled,
        mode: cfg.fallback.mode === "local" ? ("local" as const) : ("cloud" as const),
        providerId: cfg.fallback.mode === "local" ? "ollama" : cfg.fallback.providerId.trim() || "deepseek",
        model: cfg.fallback.model.trim() || (cfg.fallback.mode === "local" ? localJudgeConfig().model : "deepseek-chat"),
      }
    : undefined;
  const r = loadRoutes();
  r.slots[cfg.id] = { id: cfg.id, mode, providerId, model, ...(fallback ? { fallback } : {}) };
  saveRoutes(r);
  notifyChanged();
  console.log(`[模型路由] ${SLOT_META[cfg.id].label} → ${mode === "local" ? `本机·${model}` : `${getProvider(providerId)?.name ?? providerId}·${model}`}${fallback?.enabled ? `（兜底：${fallback.mode === "local" ? `本机·${fallback.model}` : `${fallback.providerId}·${fallback.model}`}）` : ""}`);
  return getSlotConfig(cfg.id);
}

export function applyPreset(preset: ModelRoutingPresetId): Record<ModelSlotId, ModelSlotConfig> {
  const r = loadRoutes();
  r.slots = buildPresetSlots(preset);
  saveRoutes(r);
  notifyChanged();
  console.log(`[模型路由] 已应用预设方案：${preset}`);
  return r.slots;
}

export function saveProvider(input: {
  id: string;
  kind?: ModelProviderKind;
  name?: string;
  baseUrl?: string;
  apiKey?: string;
  clearKey?: boolean;
  suggestedModels?: string[];
}): { ok: boolean; note: string; id: string } {
  const rawId = input.id.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  if (!rawId || rawId === "ollama") return { ok: false, note: "供应商标识无效", id: rawId };
  const r = loadRoutes();
  const builtin = BUILTIN_PROVIDERS.find((p) => p.id === rawId);
  let cleanBaseUrl: string | undefined;
  if (input.baseUrl !== undefined && input.baseUrl.trim()) {
    try { cleanBaseUrl = validUrl(input.baseUrl); }
    catch (e) { return { ok: false, note: e instanceof Error ? e.message : "地址格式不对", id: rawId }; }
  }
  const cleanModels = Array.isArray(input.suggestedModels)
    ? [...new Set(input.suggestedModels.map((m) => String(m).trim()).filter(Boolean))].slice(0, 300)
    : undefined;

  if (builtin) {
    const prev = r.providerOverrides[rawId] ?? {};
    if (cleanBaseUrl || cleanModels) {
      r.providerOverrides[rawId] = {
        ...prev,
        ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : {}),
        ...(cleanModels ? { suggestedModels: cleanModels } : {}),
      };
      saveRoutes(r);
    }
  } else {
    const idx = r.customProviders.findIndex((c) => c.id === rawId);
    const prev = idx >= 0 ? r.customProviders[idx] : undefined;
    const baseUrl = cleanBaseUrl || prev?.baseUrl;
    if (!baseUrl) return { ok: false, note: "自定义供应商必须填写接口地址（Base URL）", id: rawId };
    const next = {
      id: rawId,
      kind: (input.kind || prev?.kind || "custom") as ModelProviderKind,
      name: (input.name?.trim() || prev?.name || rawId).slice(0, 40),
      baseUrl,
      suggestedModels: cleanModels ?? prev?.suggestedModels ?? [],
      supportsVision: true,
    };
    if (idx >= 0) r.customProviders[idx] = next;
    else r.customProviders.push(next);
    saveRoutes(r);
  }

  if (input.clearKey || (input.apiKey !== undefined && input.apiKey.trim() !== "")) {
    const newKey = input.clearKey ? "" : (input.apiKey ?? "").trim();
    if (newKey && !/^[\x21-\x7e]{8,240}$/.test(newKey)) {
      return { ok: false, note: "API Key 格式不像有效密钥（含空白或过短）", id: rawId };
    }
    const keys = { ...loadProviderKeys() };
    if (newKey) keys[rawId] = newKey; else delete keys[rawId];
    saveProviderKeys(keys);

    if (builtin?.envVar) {
      if (newKey) process.env[builtin.envVar] = newKey;
      else delete process.env[builtin.envVar];
      try {
        const ef = envPath();
        let text = "";
        try { text = fs.readFileSync(ef, "utf8"); } catch {  }
        fs.mkdirSync(path.dirname(ef), { recursive: true });
        fs.writeFileSync(`${ef}.tmp`, upsertEnvText(text, builtin.envVar, newKey), "utf8");
        fs.renameSync(`${ef}.tmp`, ef);
      } catch (e) {
        console.warn(`[模型路由] 同步 .env 失败（不影响路由）：`, e instanceof Error ? e.message : e);
      }
    }
  }

  notifyChanged();
  const label = getProvider(rawId)?.name ?? rawId;
  return { ok: true, note: input.clearKey ? `已清空 ${label} 的 Key` : `已保存 ${label} 配置`, id: rawId };
}

export function deleteCustomProvider(id: string): { ok: boolean; note: string } {
  if (BUILTIN_PROVIDERS.some((p) => p.id === id)) return { ok: false, note: "内置供应商不可删除，可清空其 Key" };
  const r = loadRoutes();
  const idx = r.customProviders.findIndex((c) => c.id === id);
  if (idx < 0) return { ok: false, note: "找不到该自定义供应商" };
  r.customProviders.splice(idx, 1);
  for (const sid of MODEL_SLOT_IDS) {
    if (r.slots[sid].providerId === id) {
      r.slots[sid] = { ...r.slots[sid], providerId: "deepseek", model: "deepseek-chat" };
    }
    if (r.slots[sid].fallback?.providerId === id) {
      r.slots[sid] = { ...r.slots[sid], fallback: { ...r.slots[sid].fallback!, enabled: false } };
    }
  }
  saveRoutes(r);
  const keys = { ...loadProviderKeys() };
  if (id in keys) { delete keys[id]; saveProviderKeys(keys); }
  notifyChanged();
  return { ok: true, note: "已删除自定义供应商" };
}

export async function testModelProvider(
  input: { id: string; baseUrl?: string; apiKey?: string },
  fetcher: typeof fetch = fetch,
): Promise<{ ok: boolean; note: string; models?: string[] }> {
  const p = getProvider(input.id);
  let baseUrl = input.baseUrl?.trim() || p?.baseUrl || "";
  if (!baseUrl) return { ok: false, note: "请先填写接口地址（Base URL）" };
  try { baseUrl = validUrl(baseUrl); } catch (e) { return { ok: false, note: e instanceof Error ? e.message : "地址不对" }; }
  const key = input.apiKey?.trim() || getProviderApiKey(input.id);
  if (!key) return { ok: false, note: "请先填写 API Key" };
  const isSilicon = input.id === "siliconflow" || /siliconflow\.cn/i.test(baseUrl);
  const url = isSilicon ? `${baseUrl}/models?type=text` : `${baseUrl}/models`;
  try {
    const r = await fetcher(url, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (r.status === 401 || r.status === 403) return { ok: false, note: `认证失败（HTTP ${r.status}），请检查 API Key` };
    if (!r.ok) return { ok: false, note: `接口返回 HTTP ${r.status}` };
    const j = (await r.json().catch(() => ({}))) as { data?: { id?: string }[] };
    const models = Array.isArray(j.data)
      ? [...new Set(j.data.map((m) => String(m?.id ?? "").trim()).filter(Boolean))].slice(0, 300)
      : [];
    return {
      ok: true,
      note: models.length ? `连通正常（拉取到 ${models.length} 个模型）` : "连通正常",
      ...(models.length ? { models } : {}),
    };
  } catch (e) {
    return { ok: false, note: `连不上接口：${e instanceof Error ? e.message : String(e)}` };
  }
}

const liveModelFetchedAt = new Map<string, number>();
const LIVE_MODELS_TTL_MS = 10 * 60_000;

async function refreshLiveCloudModels(force = false, fetcher: typeof fetch = fetch): Promise<void> {
  if (customFileOverride.routes) return;
  if (privacyOn() && !force) return;
  const now = Date.now();
  const targets = allProviders().filter((p) => {
    if (!getProviderApiKey(p.id)) return false;
    const last = liveModelFetchedAt.get(p.id) ?? 0;
    return force || !last || now - last >= LIVE_MODELS_TTL_MS;
  });
  if (!targets.length) return;
  await Promise.allSettled(
    targets.map(async (p) => {
      const res = await testModelProvider({ id: p.id }, fetcher);
      if (res.ok && res.models?.length) {
        liveModelFetchedAt.set(p.id, now);
        saveProvider({ id: p.id, suggestedModels: res.models });
      } else {
        liveModelFetchedAt.set(p.id, now - LIVE_MODELS_TTL_MS + 30_000);
      }
    }),
  );
}

let cachedLocalModels: { at: number; running: boolean; models: string[] } = { at: 0, running: false, models: [] };

export async function probeOllamaModels(refresh = false, fetcher: typeof fetch = fetch): Promise<{ running: boolean; models: string[] }> {
  const now = Date.now();
  if (!refresh && cachedLocalModels.at && now - cachedLocalModels.at < 30_000) {
    return { running: cachedLocalModels.running, models: cachedLocalModels.models };
  }
  const host = localJudgeConfig().host;
  try {
    const r = await fetcher(`${host}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!r.ok) {
      cachedLocalModels = { at: now, running: false, models: [] };
      return { running: false, models: [] };
    }
    const j = (await r.json()) as { models?: { name?: string }[] };
    const models = Array.isArray(j.models) ? j.models.map((m) => String(m?.name ?? "").trim()).filter(Boolean) : [];
    cachedLocalModels = { at: now, running: true, models };
    return { running: true, models };
  } catch {
    cachedLocalModels = { at: now, running: false, models: [] };
    return { running: false, models: [] };
  }
}

export interface ResolvedTarget {
  mode: "local" | "cloud";
  providerId: string;
  providerName: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  lockedLocal?: boolean;
}

export interface ResolvedSlotPlan {
  primary: ResolvedTarget;
  fallback: ResolvedTarget | null;
  lockedLocal?: boolean;
  note?: string;
}

function toTarget(
  spec: { mode: "local" | "cloud"; providerId: string; model: string },
  env: NodeJS.ProcessEnv = process.env,
): ResolvedTarget | null {
  const localCfg = localJudgeConfig();
  if (spec.mode === "local" || spec.providerId === "ollama") {
    return {
      mode: "local",
      providerId: "ollama",
      providerName: "本机 Ollama",
      baseUrl: localCfg.host,
      apiKey: "ollama",
      model: spec.model.trim() || localCfg.model,
    };
  }
  const p = getProvider(spec.providerId);
  if (!p) return null;
  const key = getProviderApiKey(p.id, env);
  return {
    mode: "cloud",
    providerId: p.id,
    providerName: p.name,
    baseUrl: p.baseUrl,
    apiKey: key,
    model: spec.model.trim() || p.suggestedModels[0] || "",
  };
}

export function resolveSlotPlan(
  slotId: ModelSlotId,
  opts: { localOnly?: boolean; privacyLocked?: boolean; env?: NodeJS.ProcessEnv } = {},
): ResolvedSlotPlan {
  const env = opts.env ?? process.env;
  const cfg = getSlotConfig(slotId);
  const meta = SLOT_META[slotId];
  const localModel = (cfg.mode === "local" && cfg.model)
    ? cfg.model
    : (cfg.fallback?.mode === "local" && cfg.fallback.model)
      ? cfg.fallback.model
      : localJudgeConfig().model;

  const mustLocal = opts.localOnly === true || opts.privacyLocked === true || (meta.privacyLocksLocal && privacyOn());
  if (mustLocal) {
    return {
      lockedLocal: true,
      primary: {
        mode: "local",
        providerId: "ollama",
        providerName: "本机 Ollama",
        baseUrl: localJudgeConfig().host,
        apiKey: "ollama",
        model: localModel,
        lockedLocal: true,
      },
      fallback: null,
      note: opts.localOnly ? "🔒 仅本机数据：已强制锁死本机模型" : "🔒 隐私模式开启：已强制锁死本机模型",
    };
  }

  const primary = toTarget(cfg, env) ?? {
    mode: "cloud" as const,
    providerId: "deepseek",
    providerName: "DeepSeek",
    baseUrl: "https://api.deepseek.com",
    apiKey: getProviderApiKey("deepseek", env),
    model: env.CHAT_MODEL?.trim() || "deepseek-chat",
  };
  const fallback = cfg.fallback?.enabled ? toTarget(cfg.fallback, env) : null;
  let note: string | undefined;
  if (primary.mode === "cloud" && !primary.apiKey) {
    note = `⚠ ${primary.providerName} 尚未配置 API Key`;
  }
  return { primary, fallback, ...(note ? { note } : {}) };
}

export async function modelRoutingView(refreshLocal = false): Promise<ModelRoutingView> {
  const [local] = await Promise.all([
    probeOllamaModels(refreshLocal),
    refreshLiveCloudModels(refreshLocal),
  ]);
  const priv = privacyOn();
  const providers: ModelProviderView[] = allProviders().map((p) => {
    const key = getProviderApiKey(p.id);
    return {
      id: p.id,
      kind: p.kind,
      name: p.name,
      baseUrl: p.baseUrl,
      builtin: p.builtin,
      ...(p.recommended ? { recommended: true } : {}),
      ...(p.badge ? { badge: p.badge } : {}),
      configured: !!key,
      keyTail: key ? key.slice(-4) : "",
      suggestedModels: p.suggestedModels,
      ...(p.supportsVision !== undefined ? { supportsVision: p.supportsVision } : {}),
    };
  });
  const slots: ModelSlotView[] = MODEL_SLOT_IDS.map((id) => {
    const cfg = getSlotConfig(id);
    const meta = SLOT_META[id];
    const plan = resolveSlotPlan(id);
    const eff = `${plan.primary.providerName} · ${plan.primary.model}`;
    let note = plan.note;
    if (!note && plan.primary.mode === "local" && !local.running) {
      note = plan.fallback && (plan.fallback.mode === "local" || plan.fallback.apiKey)
        ? `本机 Ollama 未运行，当前自动兜底 → ${plan.fallback.providerName} · ${plan.fallback.model}`
        : "⚠ 本机 Ollama 未运行且无可用兜底";
    }
    return {
      ...cfg,
      label: meta.label,
      desc: meta.desc,
      effective: eff,
      ...(note ? { note } : {}),
    };
  });
  return {
    providers,
    slots,
    localModels: local.models,
    localRunning: local.running,
    privacyActive: priv,
    presets: ROUTING_PRESETS.map((x) => ({ ...x })),
  };
}

const clientCache = new Map<string, OpenAI>();

function getOpenAIClient(target: ResolvedTarget): OpenAI {
  const baseURL = target.mode === "local" ? `${target.baseUrl.replace(/\/+$/, "")}/v1` : target.baseUrl;
  const cacheKey = `${target.providerId}|${baseURL}|${target.apiKey.slice(-6)}`;
  let c = clientCache.get(cacheKey);
  if (!c) {
    if (clientCache.size >= 32) {
      const oldest = clientCache.keys().next().value;
      if (oldest !== undefined) clientCache.delete(oldest);
    }
    c = new OpenAI({ apiKey: target.apiKey || "未配置", baseURL });
    clientCache.set(cacheKey, c);
  }
  return c;
}

export function stripLoneSurrogates(text: string): string {
  if (!/[\uD800-\uDFFF]/.test(text)) return text;
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i++;
      }
    } else if (c < 0xdc00 || c > 0xdfff) {
      out += text[i];
    }
  }
  return out;
}

export function sanitizeMessagesPayload<T>(messages: T): T {
  if (!Array.isArray(messages)) return messages;
  return messages.map((msg) => {
    if (!msg || typeof msg !== "object") return msg;
    const m = msg as Record<string, unknown>;
    if (typeof m.content === "string") {
      const clean = stripLoneSurrogates(m.content);
      return clean === m.content ? msg : { ...m, content: clean };
    }
    if (Array.isArray(m.content)) {
      let changed = false;
      const parts = m.content.map((part) => {
        if (part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string") {
          const orig = (part as Record<string, unknown>).text as string;
          const clean = stripLoneSurrogates(orig);
          if (clean !== orig) {
            changed = true;
            return { ...(part as Record<string, unknown>), text: clean };
          }
        }
        return part;
      });
      return changed ? { ...m, content: parts } : msg;
    }
    return msg;
  }) as unknown as T;
}

export function adaptCloudParams(target: ResolvedTarget, params: Record<string, unknown>, slotId: ModelSlotId): Record<string, unknown> {
  const out: Record<string, unknown> = { ...params, model: target.model };
  if (Array.isArray(out.messages)) {
    out.messages = sanitizeMessagesPayload(out.messages);
  }
  if (target.providerId !== "deepseek" && "thinking" in out) {
    delete out.thinking;
  }
  const isSiliconHybridThinking = target.providerId === "siliconflow"
    && /qwen3|deepseek-v4|deepseek-v3\.[12]|glm-5|glm-4\.5|kimi-k2/i.test(target.model);
  if (isSiliconHybridThinking) {
    const forceNoThinkSlot =
      slotId === "fast_judge" || slotId === "extract" || slotId === "social_todo"
      || slotId === "quest_review" || slotId === "live_answer" || Boolean(out.response_format);
    const chatNoThink = slotId === "chat" && process.env.PARTITA_CHAT_THINKING !== "1";
    if ((forceNoThinkSlot || chatNoThink) && !("enable_thinking" in out)) {
      out.enable_thinking = false;
    }
  }
  return out;
}

export interface OllamaNativeChatInput {
  slot?: ModelSlotId;
  localOnly?: boolean;
  messages: readonly { role: string; content: string; images?: string[] }[];
  format?: "json" | Record<string, unknown>;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  think?: boolean;
}

export async function ollamaNativeChat(input: OllamaNativeChatInput): Promise<string> {
  const cfg = localJudgeConfig();
  const plan = resolveSlotPlan(input.slot ?? "extract", { localOnly: input.localOnly ?? true });
  const host = (plan.primary.baseUrl || cfg.host).replace(/\/v1\/?$/i, "").replace(/\/+$/, "");
  const model = plan.primary.model || cfg.model;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), input.timeoutMs ?? 60_000);
  try {
    const r = await fetch(`${host}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: ctl.signal,
      body: JSON.stringify({
        model,
        stream: false,
        think: input.think ?? false,
        keep_alive: cfg.keepAlive,
        ...(input.format ? { format: input.format } : {}),
        options: ollamaOptions({ temperature: input.temperature ?? 0, num_predict: input.maxTokens ?? 400 }),
        messages: sanitizeMessagesPayload(input.messages),
      }),
    });
    if (!r.ok) throw new Error(`ollama HTTP ${r.status}`);
    const j = (await r.json()) as { message?: { content?: string } };
    return (j.message?.content ?? "").trim();
  } finally {
    clearTimeout(timer);
  }
}

async function callOllamaNative(
  target: ResolvedTarget,
  params: Record<string, unknown>,
  timeoutMs: number,
): Promise<any> {
  const cfg = localJudgeConfig();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  const messages = Array.isArray(params.messages) ? sanitizeMessagesPayload(params.messages) : [];
  const rf = params.response_format as { type?: string } | undefined;
  const maxTokens = typeof params.max_tokens === "number" ? params.max_tokens : 512;
  const temperature = typeof params.temperature === "number" ? params.temperature : 0.2;
  try {
    const r = await fetch(`${target.baseUrl.replace(/\/+$/, "")}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: ctl.signal,
      body: JSON.stringify({
        model: target.model,
        stream: false,
        think: false,
        keep_alive: cfg.keepAlive,
        ...(rf?.type === "json_object" ? { format: "json" } : {}),
        options: ollamaOptions({ temperature, num_predict: maxTokens }),
        messages,
      }),
    });
    if (!r.ok) throw new Error(`ollama HTTP ${r.status}`);
    const j = (await r.json()) as {
      message?: { content?: string };
      prompt_eval_count?: number;
      eval_count?: number;
    };
    return {
      model: target.model,
      choices: [{ message: { role: "assistant", content: j.message?.content ?? "" } }],
      usage: {
        prompt_tokens: j.prompt_eval_count ?? 0,
        completion_tokens: j.eval_count ?? 0,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface SlotChatOptions {
  maxRetries?: number;
  timeout?: number;
  localOnly?: boolean;
  privacyLocked?: boolean;
  skipUsage?: boolean;
  noFallback?: boolean;
  caller?: string;
  priority?: CallPriority;
  onFallback?: (err: unknown, from: ResolvedTarget, to: ResolvedTarget) => void;
}

function defaultPriorityForSlot(slotId: ModelSlotId): CallPriority {
  if (slotId === "chat" || slotId === "live_answer" || slotId === "vision") return "interactive";
  if (slotId === "extract" || slotId === "social_todo" || slotId === "quest_review") return "background_core";
  return "background_low";
}

async function runTarget(
  slotId: ModelSlotId,
  target: ResolvedTarget,
  params: Record<string, unknown>,
  opts?: SlotChatOptions,
): Promise<any> {
  const isStream = params.stream === true;
  if (target.mode === "local") {
    if (isStream) {
      const client = getOpenAIClient(target);
      const clean: Record<string, unknown> = { ...params, model: target.model };
      delete clean.thinking;
      return client.chat.completions.create(clean as any, {
        maxRetries: opts?.maxRetries ?? 0,
        timeout: opts?.timeout ?? 120_000,
      });
    }
    const defaultTimeout = slotId === "fast_judge" ? 8_000 : 120_000;
    return callOllamaNative(target, params, opts?.timeout ?? defaultTimeout);
  }

  if (!target.apiKey) {
    throw new Error(`${target.providerName} 未配置 API Key`);
  }
  const isFreeSfJudge = target.providerId === "siliconflow" && /qwen3\.5-4b/i.test(target.model);
  const priority: CallPriority = opts?.priority ?? defaultPriorityForSlot(slotId);
  if (!isFreeSfJudge && priority !== "interactive") {
    const spent = usageTodayCostCny();
    const monthSpent = usageMonthCostCny();
    if (!allowsCloudCall(priority, spent, undefined, opts?.caller, monthSpent)) {
      noteBudgetBlocked(appDayKey());
      throw new Error(`云端预算护栏已暂停非交互调用（今日 ¥${spent.toFixed(2)} / 本月 ¥${monthSpent.toFixed(2)}，优先保障主对话额度）`);
    }
  }
  const client = getOpenAIClient(target);
  const adapted = adaptCloudParams(target, params, slotId);
  const isBg = priority !== "interactive";
  const sfJudgeTimeout = isBg ? 10_000 : 3_500;
  const reqOpts = opts && (opts.maxRetries !== undefined || opts.timeout !== undefined)
    ? { ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}), ...(opts.timeout !== undefined ? { timeout: opts.timeout } : {}) }
    : (slotId === "fast_judge" && target.providerId === "siliconflow" ? { maxRetries: 0, timeout: sfJudgeTimeout } : undefined);
  const r: any = await client.chat.completions.create(adapted as any, reqOpts);
  if (!isStream && r?.usage) {
    const cachedTokens = Number(
      r.usage.prompt_cache_hit_tokens
      ?? r.usage.prompt_tokens_details?.cached_tokens
      ?? 0,
    ) || 0;
    const modelTag = target.providerId === "deepseek" ? (r.model ?? target.model) : `${target.providerId}:${r.model ?? target.model}`;
    if (isFreeSfJudge) {
      recordUsage(r.usage.prompt_tokens ?? 0, r.usage.completion_tokens ?? 0, modelTag, {
        cachedTokens,
        slot: slotId,
        caller: opts?.caller || slotId,
        detailOnly: true,
      });
    } else if (!opts?.skipUsage) {
      recordUsage(r.usage.prompt_tokens ?? 0, r.usage.completion_tokens ?? 0, modelTag, {
        cachedTokens,
        slot: slotId,
        caller: opts?.caller || slotId,
      });
    }
  }
  return r;
}

const EMERGENCY_CLOUD_PRIORITY: ReadonlyArray<{ providerId: string; textModel: (env: NodeJS.ProcessEnv) => string; visionModel?: string }> = [
  { providerId: "deepseek", textModel: (env) => env.CHAT_MODEL?.trim() || "deepseek-chat" },
  { providerId: "zhipu", textModel: () => "glm-4-flash", visionModel: "glm-4v-flash" },
  { providerId: "dashscope", textModel: () => "qwen-plus", visionModel: "qwen-vl-plus" },
  { providerId: "siliconflow", textModel: () => "deepseek-ai/DeepSeek-V4.1-Flash", visionModel: "Qwen/Qwen3-VL-30B-A3B-Instruct" },
];

export function resolveEmergencyCloudFallback(
  slotId: ModelSlotId,
  excludeProviderIds: ReadonlySet<string>,
  opts: { env?: NodeJS.ProcessEnv; localOnly?: boolean; privacyLocked?: boolean } = {},
): ResolvedTarget | null {
  if (opts.localOnly || opts.privacyLocked || (SLOT_META[slotId].privacyLocksLocal && privacyOn())) {
    return null;
  }
  const env = opts.env ?? process.env;
  for (const cand of EMERGENCY_CLOUD_PRIORITY) {
    if (excludeProviderIds.has(cand.providerId)) continue;
    if (slotId === "vision" && !cand.visionModel) continue;
    const prov = getProvider(cand.providerId);
    if (!prov) continue;
    const key = getProviderApiKey(prov.id, env);
    if (!key) continue;
    const model = slotId === "vision" ? cand.visionModel! : cand.textModel(env);
    return {
      mode: "cloud",
      providerId: prov.id,
      providerName: prov.name,
      baseUrl: prov.baseUrl,
      apiKey: key,
      model,
    };
  }
  return null;
}

export async function slotChat(
  slotId: ModelSlotId,
  params: Record<string, unknown>,
  opts?: SlotChatOptions,
): Promise<any> {
  const safeParams: Record<string, unknown> = Array.isArray(params?.messages)
    ? {
        ...params,
        messages: (params.messages as Array<Record<string, unknown>>).map((m) =>
          m && m.role === "system" && typeof m.content === "string"
            ? { ...m, content: neutralizeMasterWordForLLM(m.content) }
            : m,
        ),
      }
    : params;
  const plan = resolveSlotPlan(slotId, { localOnly: opts?.localOnly, privacyLocked: opts?.privacyLocked });
  const cloudAllowed = !(opts?.localOnly || opts?.privacyLocked || (SLOT_META[slotId].privacyLocksLocal && privacyOn()));
  try {
    return await runTarget(slotId, plan.primary, safeParams, opts);
  } catch (err) {
    const authErr = plan.primary.mode === "cloud" ? isProviderAuthOrBillingError(err) : { matched: false as const };
    const triedProviders = new Set<string>(plan.primary.mode === "cloud" ? [plan.primary.providerId] : []);
    if (opts?.noFallback) {
      if (authErr.matched) {
        emitProviderAuthError({
          providerId: plan.primary.providerId,
          providerName: plan.primary.providerName,
          status: authErr.status ?? 401,
        });
      }
      throw err;
    }

    const sameDeadCloudProvider = Boolean(
      authErr.matched
      && plan.fallback?.mode === "cloud"
      && plan.fallback.providerId === plan.primary.providerId,
    );
    const canTryConfiguredFallback = Boolean(
      plan.fallback
      && !sameDeadCloudProvider
      && (plan.fallback.mode === "local" || (cloudAllowed && plan.fallback.apiKey)),
    );

    let lastErr: unknown = err;
    if (canTryConfiguredFallback && plan.fallback) {
      if (plan.fallback.mode === "cloud") triedProviders.add(plan.fallback.providerId);
      try {
        opts?.onFallback?.(err, plan.primary, plan.fallback);
        const res = await runTarget(slotId, plan.fallback, safeParams, opts);
        if (authErr.matched) {
          emitProviderAuthError({
            providerId: plan.primary.providerId,
            providerName: plan.primary.providerName,
            status: authErr.status ?? 401,
            fallbackUsed: `${plan.fallback.providerName}·${plan.fallback.model}`,
          });
        }
        return res;
      } catch (fbErr) {
        lastErr = fbErr;
      }
    }

    if (plan.primary.mode === "cloud" && cloudAllowed) {
      const emergency = resolveEmergencyCloudFallback(slotId, triedProviders, {
        localOnly: opts?.localOnly,
        privacyLocked: opts?.privacyLocked,
      });
      if (emergency) {
        console.warn(
          `[模型路由·跨厂商应急兜底] ${plan.primary.providerName} 调用失败（${err instanceof Error ? err.message : String(err)}）→ 自动切换 ${emergency.providerName}·${emergency.model}`,
        );
        try {
          opts?.onFallback?.(err, plan.primary, emergency);
          const res = await runTarget(slotId, emergency, safeParams, opts);
          if (authErr.matched) {
            emitProviderAuthError({
              providerId: plan.primary.providerId,
              providerName: plan.primary.providerName,
              status: authErr.status ?? 401,
              fallbackUsed: `${emergency.providerName}·${emergency.model}`,
            });
          }
          return res;
        } catch (emErr) {
          lastErr = emErr;
        }
      }
    }

    if (authErr.matched) {
      emitProviderAuthError({
        providerId: plan.primary.providerId,
        providerName: plan.primary.providerName,
        status: authErr.status ?? 401,
      });
    }
    throw lastErr;
  }
}

export function visionSlotCandidates(opts: { localOnly?: boolean } = {}): {
  preferLocal: boolean;
  localModel: string;
  cloudTargets: { baseUrl: string; apiKey: string; model: string; tag: string }[];
  fallbackToLocal: boolean;
} {
  const plan = resolveSlotPlan("vision", { localOnly: opts.localOnly });
  if (plan.primary.mode === "local") {
    const cloudTargets =
      plan.fallback && plan.fallback.mode === "cloud" && plan.fallback.apiKey
        ? [{ baseUrl: plan.fallback.baseUrl, apiKey: plan.fallback.apiKey, model: plan.fallback.model, tag: `${plan.fallback.providerName}·${plan.fallback.model.split("/").pop() || plan.fallback.model}` }]
        : [];
    return {
      preferLocal: true,
      localModel: plan.primary.model,
      cloudTargets,
      fallbackToLocal: true,
    };
  }
  const cloudTargets: { baseUrl: string; apiKey: string; model: string; tag: string }[] = [];
  if (plan.primary.apiKey && plan.primary.model) {
    cloudTargets.push({
      baseUrl: plan.primary.baseUrl,
      apiKey: plan.primary.apiKey,
      model: plan.primary.model,
      tag: `${plan.primary.providerName}·${plan.primary.model.split("/").pop() || plan.primary.model}`,
    });
  }
  if (plan.fallback?.mode === "cloud" && plan.fallback.apiKey && plan.fallback.model) {
    cloudTargets.push({
      baseUrl: plan.fallback.baseUrl,
      apiKey: plan.fallback.apiKey,
      model: plan.fallback.model,
      tag: `${plan.fallback.providerName}·${plan.fallback.model.split("/").pop() || plan.fallback.model}`,
    });
  }
  const localModel = plan.fallback?.mode === "local" ? plan.fallback.model : localJudgeConfig().model;
  return {
    preferLocal: false,
    localModel,
    cloudTargets,
    fallbackToLocal: plan.fallback?.mode === "local",
  };
}
