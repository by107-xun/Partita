import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";
import { CHROMA_HEX, slotPromptsForMasterMode } from "../../shared/embodiment/SpritePrompts";
import { isSpriteState } from "../../shared/embodiment/SpriteStates";
import { convertSpriteMediaIfNeeded, type ChromaDetectKind, type SpriteConvertResult } from "../assets/spriteMediaConvert";

export type VideoGenProvider = "siliconflow" | "openai_compatible" | "custom";

export interface VideoGenConfig {
  provider: VideoGenProvider;
  baseUrl: string;
  statusUrl?: string;
  apiKey: string;
  model: string;
  chromaMode: "auto" | "magenta" | "green" | "none";
}

export interface VideoGenConfigPublic {
  provider: VideoGenProvider;
  baseUrl: string;
  statusUrl: string;
  model: string;
  chromaMode: "auto" | "magenta" | "green" | "none";
  hasKey: boolean;
  keyPreview: string;
}

const DEFAULT_VIDEO_GEN_CONFIG: VideoGenConfig = {
  provider: "siliconflow",
  baseUrl: "https://api.siliconflow.cn/v1/video/submit",
  statusUrl: "https://api.siliconflow.cn/v1/video/status",
  apiKey: "",
  model: "Wan-AI/Wan2.1-I2V-14B-720P",
  chromaMode: "auto",
};

let configPathOverride: string | null = null;
export function _setVideoGenConfigPathForTest(p: string | null): void {
  configPathOverride = p;
}

function configPath(): string {
  return configPathOverride ?? dataPath("video-gen-config.json");
}

export function loadVideoGenConfig(): VideoGenConfig {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), "utf8")) as Partial<VideoGenConfig>;
    return {
      provider: raw.provider === "openai_compatible" || raw.provider === "custom" ? raw.provider : "siliconflow",
      baseUrl: String(raw.baseUrl || DEFAULT_VIDEO_GEN_CONFIG.baseUrl).trim(),
      statusUrl: String(raw.statusUrl ?? DEFAULT_VIDEO_GEN_CONFIG.statusUrl ?? "").trim(),
      apiKey: String(raw.apiKey || "").trim(),
      model: String(raw.model || DEFAULT_VIDEO_GEN_CONFIG.model).trim(),
      chromaMode: raw.chromaMode === "magenta" || raw.chromaMode === "green" || raw.chromaMode === "none" ? raw.chromaMode : "auto",
    };
  } catch {
    return { ...DEFAULT_VIDEO_GEN_CONFIG };
  }
}

export function saveVideoGenConfig(patch: Partial<VideoGenConfig>): VideoGenConfigPublic {
  const cur = loadVideoGenConfig();
  const next: VideoGenConfig = {
    provider: patch.provider === "openai_compatible" || patch.provider === "custom" || patch.provider === "siliconflow"
      ? patch.provider
      : cur.provider,
    baseUrl: typeof patch.baseUrl === "string" && patch.baseUrl.trim() ? patch.baseUrl.trim() : cur.baseUrl,
    statusUrl: typeof patch.statusUrl === "string" ? patch.statusUrl.trim() : (cur.statusUrl ?? ""),
    apiKey: patch.apiKey === "__CLEAR__"
      ? ""
      : typeof patch.apiKey === "string" && patch.apiKey.trim()
        ? patch.apiKey.trim()
        : cur.apiKey,
    model: typeof patch.model === "string" && patch.model.trim() ? patch.model.trim() : cur.model,
    chromaMode: patch.chromaMode === "auto" || patch.chromaMode === "magenta" || patch.chromaMode === "green" || patch.chromaMode === "none"
      ? patch.chromaMode
      : cur.chromaMode,
  };
  const p = configPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(next, null, 2), "utf8");
  return getPublicVideoGenConfig();
}

function effectiveApiKey(cfg: VideoGenConfig): string {
  if (cfg.apiKey) return cfg.apiKey;
  if (process.env.VIDEO_GEN_API_KEY?.trim()) return process.env.VIDEO_GEN_API_KEY.trim();
  if (cfg.provider === "siliconflow" && process.env.SILICONFLOW_API_KEY?.trim()) {
    return process.env.SILICONFLOW_API_KEY.trim();
  }
  return "";
}

export function getPublicVideoGenConfig(): VideoGenConfigPublic {
  const cfg = loadVideoGenConfig();
  const key = effectiveApiKey(cfg);
  const keyPreview = key.length > 8 ? `${key.slice(0, 4)}…${key.slice(-4)}` : key ? "****" : "";
  return {
    provider: cfg.provider,
    baseUrl: cfg.baseUrl,
    statusUrl: cfg.statusUrl ?? "",
    model: cfg.model,
    chromaMode: cfg.chromaMode,
    hasKey: Boolean(key),
    keyPreview,
  };
}

export function buildAutoVideoSlotPrompt(opts: {
  slotKey: string;
  character?: string;
  customPrompt?: string;
  chromaMode?: "auto" | "magenta" | "green" | "none";
}): string {
  const custom = (opts.customPrompt || "").trim();
  if (custom) {
    if (opts.chromaMode === "none" || /#ff00ff|#00ff00|品红|绿幕|chroma/i.test(custom)) return custom;
    return `${custom}。纯 ${CHROMA_HEX} 品红色纯色背景，无阴影无渐变，2~4秒无缝轻动作循环。`;
  }
  const list = slotPromptsForMasterMode({
    capability: "animated",
    animatedSubmode: "video_i2v",
    tier: "all",
    character: opts.character || "",
  });
  const hit = list.find((p) => p.key === opts.slotKey);
  if (hit?.text) return hit.text;
  const bg = opts.chromaMode === "green"
    ? "纯 #00FF00 绿色纯色背景"
    : opts.chromaMode === "none"
      ? "干净简洁纯色背景"
      : `纯 ${CHROMA_HEX} 品红色纯色背景`;
  return `基于参考图角色生成 3 秒无缝循环动作视频（槽位：${opts.slotKey}），保持人物形象与服装完全一致，${bg}，无阴影与镜头晃动。`;
}

export interface VideoGenSlotRequest {
  avatarDir: string;
  slotKey: string;
  asVariant?: boolean;
  character?: string;
  prompt?: string;
  refImageDataUrl?: string;
}

export interface VideoGenSlotDeps {
  fetchFn?: typeof fetch;
  convertFn?: (data: Buffer, ext: string, opts?: { chromaMode?: "auto" | "magenta" | "green" | "none" }) => Promise<SpriteConvertResult>;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
}

export interface VideoGenSlotResult {
  ok: true;
  slotKey: string;
  fileName: string;
  asVariant: boolean;
  chroma: ChromaDetectKind;
  converted: boolean;
  bytes: number;
}

function readDefaultRefImageDataUrl(avatarDir: string): string | undefined {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(avatarDir, "sprite.json"), "utf8")) as {
      states?: Record<string, unknown>;
    };
    const def = manifest?.states?.default;
    const fileName = typeof def === "string" ? def : Array.isArray(def) && typeof def[0] === "string" ? def[0] : "";
    if (!fileName) return undefined;
    const full = path.join(avatarDir, fileName);
    if (!fs.existsSync(full)) return undefined;
    const ext = path.extname(fileName).toLowerCase();
    const mime = ext === ".webp" ? "image/webp" : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : "image/png";
    return `data:${mime};base64,${fs.readFileSync(full).toString("base64")}`;
  } catch {
    return undefined;
  }
}

function extractVideoUrl(obj: Record<string, unknown>): string {
  const results = obj.results as Record<string, unknown> | undefined;
  const videos = (results?.videos ?? obj.videos ?? obj.data) as Array<Record<string, unknown>> | undefined;
  if (Array.isArray(videos) && videos.length) {
    const first = videos[0];
    if (typeof first?.url === "string" && first.url) return first.url;
  }
  const direct = obj.video_url ?? obj.url ?? results?.url;
  return typeof direct === "string" ? direct : "";
}

export async function generateVideoAndInstallSlot(
  req: VideoGenSlotRequest,
  deps: VideoGenSlotDeps = {},
): Promise<VideoGenSlotResult> {
  const slotKey = req.slotKey.trim().toLowerCase();
  if (!isSpriteState(slotKey)) {
    throw new Error(`不支持的动作槽位：${req.slotKey}`);
  }
  const manifestPath = path.join(req.avatarDir, "sprite.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error("目标 2D 形象目录缺少 sprite.json，请先导入默认立绘");
  }

  const cfg = loadVideoGenConfig();
  const apiKey = effectiveApiKey(cfg);
  if (!apiKey) {
    throw new Error("未配置生视频 API Key，请先在动作工坊中填写 API Key 并保存");
  }

  const fetchFn = deps.fetchFn ?? fetch;
  const convertFn = deps.convertFn ?? convertSpriteMediaIfNeeded;
  const prompt = buildAutoVideoSlotPrompt({
    slotKey,
    character: req.character,
    customPrompt: req.prompt,
    chromaMode: cfg.chromaMode,
  });
  const imageRef = req.refImageDataUrl || readDefaultRefImageDataUrl(req.avatarDir);

  const submitBody: Record<string, unknown> = {
    model: cfg.model,
    prompt,
    ...(imageRef ? { image: imageRef } : {}),
  };

  const submitRes = await fetchFn(cfg.baseUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(submitBody),
  });
  if (!submitRes.ok) {
    const errText = await submitRes.text().catch(() => "");
    throw new Error(`生视频任务提交失败（HTTP ${submitRes.status}）：${errText.slice(0, 160)}`);
  }

  const submitJson = (await submitRes.json()) as Record<string, unknown>;
  let videoUrl = extractVideoUrl(submitJson);
  const requestId = String(submitJson.requestId ?? submitJson.id ?? submitJson.task_id ?? "").trim();

  if (!videoUrl) {
    if (!requestId) {
      throw new Error("生视频接口未返回视频链接或任务 ID");
    }
    const pollInterval = deps.pollIntervalMs ?? 3000;
    const maxAttempts = deps.maxPollAttempts ?? 40;
    const statusEndpoint = cfg.statusUrl
      || (cfg.baseUrl.includes("/submit") ? cfg.baseUrl.replace("/submit", "/status") : `${cfg.baseUrl.replace(/\/$/, "")}/${encodeURIComponent(requestId)}`);

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (attempt > 0 && pollInterval > 0) {
        await new Promise((r) => setTimeout(r, pollInterval));
      }
      const isSiliconStatus = cfg.provider === "siliconflow" || statusEndpoint.endsWith("/status");
      const pollRes = await fetchFn(
        isSiliconStatus ? statusEndpoint : `${statusEndpoint.replace(/\/$/, "")}/${encodeURIComponent(requestId)}`,
        {
          method: isSiliconStatus ? "POST" : "GET",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          ...(isSiliconStatus ? { body: JSON.stringify({ requestId }) } : {}),
        },
      );
      if (!pollRes.ok) continue;
      const statusJson = (await pollRes.json()) as Record<string, unknown>;
      const st = String(statusJson.status ?? statusJson.state ?? "").toUpperCase();
      videoUrl = extractVideoUrl(statusJson);
      if (videoUrl) break;
      if (st === "FAILED" || st === "ERROR" || st === "CANCELED") {
        throw new Error(`生视频任务失败：${String(statusJson.reason ?? statusJson.error ?? st)}`);
      }
    }
    if (!videoUrl) {
      throw new Error("生视频轮询超时，请稍后重试或检查模型服务状态");
    }
  }

  const mediaRes = await fetchFn(videoUrl);
  if (!mediaRes.ok) {
    throw new Error(`拉取生成视频失败（HTTP ${mediaRes.status}）`);
  }
  const rawVideoBuf = Buffer.from(await mediaRes.arrayBuffer());
  if (!rawVideoBuf.length) {
    throw new Error("生成视频内容为空");
  }

  const converted = await convertFn(rawVideoBuf, ".mp4", { chromaMode: cfg.chromaMode });

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
    name?: string;
    states: Record<string, unknown>;
    variants?: Record<string, unknown[]>;
    actions?: Record<string, unknown>;
  };
  manifest.states = manifest.states ?? {};

  let fileName: string;
  if (req.asVariant) {
    manifest.variants = manifest.variants ?? {};
    const list = Array.isArray(manifest.variants[slotKey]) ? [...manifest.variants[slotKey]] : [];
    const idx = list.length + 2;
    fileName = `${slotKey}_${idx}${converted.ext}`;
    fs.writeFileSync(path.join(req.avatarDir, fileName), converted.data);
    list.push(fileName);
    manifest.variants[slotKey] = list;
  } else {
    fileName = `${slotKey}${converted.ext}`;
    fs.writeFileSync(path.join(req.avatarDir, fileName), converted.data);
    manifest.states[slotKey] = fileName;
  }

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
  return {
    ok: true,
    slotKey,
    fileName,
    asVariant: Boolean(req.asVariant),
    chroma: converted.chroma,
    converted: converted.converted,
    bytes: converted.data.length,
  };
}
