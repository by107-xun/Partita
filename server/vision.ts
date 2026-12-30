import fs from "node:fs";
import path from "node:path";
import { dataPath } from "./paths";
import { privateViaCloudOn } from "./localModel";
import { privacyOn } from "./privacy";
import { localImageTurn, phoneImageCloud } from "./localImage";
import { extractMeaningfulOcrText, ocrDataUrlLocal } from "./ocrLocal";
import { visionSlotCandidates } from "./modelRouter";
import { LOCAL_JUDGE_DEFAULTS, ollamaOptions } from "./judge/LocalJudge";
import { recordUsage } from "./memory";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import OpenAI from "openai";
import { ACTIVITY_KEYS, normalizeActivity } from "../shared/activity";
import { EMOTION_KEYS } from "../shared/embodiment/Emotions";
import type { CameraAmbientScene, CameraAmbientTriggerKind, CameraAutoMode, VisionConfigPublic, VisionProvider, VisionResult } from "../shared/protocol";

interface VisionConfigFile {
  enabled: boolean;
  watchEnabled: boolean;
  cameraAutoMode: CameraAutoMode;
  ambientCameraEnabled: boolean;
  ambientCameraScene: CameraAmbientScene;
  provider: VisionProvider;
  baseUrl: string;
  cloudModel: string;
  localModel: string;
  chatModel: string;
  apiKey: string;
}

interface ChatSource { baseUrl: string; apiKey: string; model: string }
let chatSource: ChatSource = { baseUrl: "", apiKey: "", model: "" };
export function setVisionChatSource(src: ChatSource): void { chatSource = src; }

const CONFIG_PATH = dataPath("vision-settings.json");
const CONTEXT_TTL_MS = 10 * 60_000;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const LOCAL_HOST = (process.env.PARTITA_LOCAL_JUDGE_HOST || "http://127.0.0.1:11434").replace(/[/]+$/, "");
const LOCAL_TIMEOUT_MS = 120_000;

const VISION_FACT_BOUNDARY = '你是桌面陪伴应用的视觉感知器。只报告画面中能直接看见的内容，不根据常识补写比分、人物身份、时间、输赢或窗口外发生的事。无法确认的内容放进 uncertainties，不要混入 facts。';

const VISION_SYSTEM = [
  VISION_FACT_BOUNDARY,
  '',
  '只输出 JSON：',
  '{',
  '  "summary": "一两句画面概括",',
  '  "text": "画面里能看清的文字，原样抄下来（从上到下）。看不清的跳过，绝不猜、不补全、不翻译；画面没文字就留空字符串。若画面是电子表格/排班表/名单，必须逐行按单元格用 | 分隔抄写，空单元格写 -，严禁把上一行或下一行的人名/内容顺延复制到其他行或错行",',
  `  "activity": "只能填这几个之一，都不像就留空：${ACTIVITY_KEYS.join(" / ")}",`,
  '  "facts": ["画面直接支持的事实"],',
  '  "uncertainties": ["模糊、遮挡或需要确认的内容"],',
  '  "sensitive": false',
  '}',
  '',
  'sensitive 在画面明显含私人聊天、账号、密钥、支付、医疗或身份证明内容时为 true。不要输出 Markdown。',
  'text 只抄画面上真实存在的字。宁可少抄，也不要写一个画面上没有的字；表格每行必须独立核对本行格子，绝不靠规律惯性沿用相邻行姓名。',
].join("\n");
const VISION_BRIEF_SYSTEM = [
  VISION_FACT_BOUNDARY,
  '',
  '只输出一个简短 JSON（不要输出 text / activity / facts / uncertainties，不要抄画面里的文字，不要输出 Markdown）：',
  '{',
  '  "summary": "一两句简短概括他在做什么（60字以内）",',
  '  "sensitive": false',
  '}',
  '',
  'sensitive 在画面明显含私人聊天、账号、密钥、支付、医疗或身份证明内容时为 true。',
].join("\n");
export const PROVIDER_LABEL: Record<VisionProvider, string> = {
  local: "本机", chat: "对话模型", cloud: "视觉接口",
};

const execFileAsync = promisify(execFile);

function defaults(): VisionConfigFile {
  return {
    enabled: true,
    provider: "local",
    watchEnabled: false,
    cameraAutoMode: "ask",
    ambientCameraEnabled: false,
    ambientCameraScene: "desk",
    baseUrl: process.env.VISION_BASE_URL?.trim() || "https://api.openai.com/v1",
    cloudModel: process.env.VISION_MODEL?.trim() || "",
    localModel: process.env.PARTITA_LOCAL_JUDGE_MODEL?.trim() || LOCAL_JUDGE_DEFAULTS.model,
    chatModel: "",
    apiKey: process.env.VISION_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim() || "",
  };
}

let config = defaults();
let currentResult: VisionResult | null = null;
let currentAuto = false;
let lastCameraState: { at: number; via: "pc" | "phone"; label: string } | null = null;

export function lastCameraLook(now = Date.now()): { at: number; via: "pc" | "phone"; label: string } | null {
  if (!lastCameraState) return null;
  if (now - lastCameraState.at > CONTEXT_TTL_MS) {
    lastCameraState = null;
    return null;
  }
  return { ...lastCameraState };
}

try {
  const saved = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")) as Partial<VisionConfigFile> & { model?: string };
  config = {
    enabled: saved.enabled !== false,
    watchEnabled: saved.watchEnabled === true,
    cameraAutoMode: saved.cameraAutoMode === "off" || saved.cameraAutoMode === "auto" || saved.cameraAutoMode === "ask"
      ? saved.cameraAutoMode
      : "ask",
    ambientCameraEnabled: saved.ambientCameraEnabled === true,
    ambientCameraScene: saved.ambientCameraScene === "auto" || saved.ambientCameraScene === "classroom"
      || saved.ambientCameraScene === "outing" || saved.ambientCameraScene === "social" || saved.ambientCameraScene === "desk"
      ? saved.ambientCameraScene
      : "desk",
    provider: saved.provider === "cloud" || saved.provider === "chat" ? saved.provider : "local",
    baseUrl: typeof saved.baseUrl === "string" && saved.baseUrl.trim() ? saved.baseUrl.trim() : config.baseUrl,
    cloudModel: typeof saved.cloudModel === "string" ? saved.cloudModel.trim()
      : typeof saved.model === "string" ? saved.model.trim() : config.cloudModel,
    localModel: typeof saved.localModel === "string" && saved.localModel.trim() ? saved.localModel.trim() : config.localModel,
    chatModel: typeof saved.chatModel === "string" ? saved.chatModel.trim() : config.chatModel,
    apiKey: typeof saved.apiKey === "string" && saved.apiKey.trim() ? saved.apiKey.trim() : config.apiKey,
  };
} catch {  }

function save(): void {
  try { fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), "utf8"); } catch {  }
}

function validBaseUrl(input: string): string {
  const value = input.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(value)) throw new Error("接口地址必须以 http:// 或 https:// 开头");
  return value.slice(0, 500);
}

export function visionWatchOn(): boolean { return config.enabled && config.watchEnabled; }
export function cameraAutoModeNow(): CameraAutoMode { return config.enabled ? config.cameraAutoMode : "off"; }

export function getVisionConfig(): VisionConfigPublic {
  return {
    enabled: config.enabled,
    watchEnabled: config.watchEnabled,
    cameraAutoMode: config.cameraAutoMode,
    ambientCameraEnabled: config.ambientCameraEnabled,
    ambientCameraScene: config.ambientCameraScene,
    provider: config.provider,
    baseUrl: config.baseUrl,
    cloudModel: config.cloudModel,
    localModel: config.localModel,
    chatModel: config.chatModel,
    apiKeySet: !!config.apiKey,
    chatKeySet: !!chatSource.apiKey,
    chatBaseUrl: chatSource.baseUrl,
    chatDefaultModel: chatSource.model,
    contextTtlMin: Math.round(CONTEXT_TTL_MS / 60_000),
  };
}

export function patchVisionConfig(input: {
  enabled?: boolean; watchEnabled?: boolean; cameraAutoMode?: CameraAutoMode;
  ambientCameraEnabled?: boolean; ambientCameraScene?: CameraAmbientScene;
  provider?: VisionProvider;
  baseUrl?: string; cloudModel?: string; localModel?: string; chatModel?: string;
  apiKey?: string; clearApiKey?: boolean;
}): VisionConfigPublic {
  if (typeof input.enabled === "boolean") config.enabled = input.enabled;
  if (typeof input.watchEnabled === "boolean") config.watchEnabled = input.watchEnabled;
  if (input.cameraAutoMode === "off" || input.cameraAutoMode === "ask" || input.cameraAutoMode === "auto") {
    config.cameraAutoMode = input.cameraAutoMode;
  }
  if (typeof input.ambientCameraEnabled === "boolean") config.ambientCameraEnabled = input.ambientCameraEnabled;
  if (input.ambientCameraScene === "auto" || input.ambientCameraScene === "classroom"
    || input.ambientCameraScene === "outing" || input.ambientCameraScene === "social" || input.ambientCameraScene === "desk") {
    config.ambientCameraScene = input.ambientCameraScene;
  }
  if (input.provider === "local" || input.provider === "cloud" || input.provider === "chat") config.provider = input.provider;
  if (typeof input.baseUrl === "string" && input.baseUrl.trim()) config.baseUrl = validBaseUrl(input.baseUrl);
  if (typeof input.cloudModel === "string") config.cloudModel = input.cloudModel.trim().slice(0, 160);
  if (typeof input.localModel === "string" && input.localModel.trim()) config.localModel = input.localModel.trim().slice(0, 160);
  if (typeof input.chatModel === "string") config.chatModel = input.chatModel.trim().slice(0, 160);
  if (input.clearApiKey) config.apiKey = "";
  else if (typeof input.apiKey === "string" && input.apiKey.trim()) config.apiKey = input.apiKey.trim().slice(0, 1000);
  save();
  return getVisionConfig();
}

export async function capturePointerScreen(opts: { maxEdge?: number } = {}): Promise<{ imageDataUrl: string; sourceLabel: string }> {
  if (process.platform !== "win32") throw new Error("本地截图目前只支持 Windows");
  const maxEdge = Math.max(0, Math.round(opts.maxEdge ?? 0));
  const script = `
$ErrorActionPreference = 'Stop'
$maxEdge = ${maxEdge}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$point = [System.Windows.Forms.Cursor]::Position
$screen = [System.Windows.Forms.Screen]::FromPoint($point)
$bounds = $screen.Bounds
$bitmap = [System.Drawing.Bitmap]::new($bounds.Width, $bounds.Height)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$stream = [System.IO.MemoryStream]::new()
$out = $bitmap
try {
  $graphics.CopyFromScreen($bounds.X, $bounds.Y, 0, 0, $bounds.Size, [System.Drawing.CopyPixelOperation]::SourceCopy)
  $long = [Math]::Max($bounds.Width, $bounds.Height)
  if ($maxEdge -gt 0 -and $long -gt $maxEdge) {
    $scale = $maxEdge / $long
    $w = [int][Math]::Round($bounds.Width * $scale)
    $h = [int][Math]::Round($bounds.Height * $scale)
    $out = [System.Drawing.Bitmap]::new($w, $h)
    $g2 = [System.Drawing.Graphics]::FromImage($out)
    $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g2.DrawImage($bitmap, 0, 0, $w, $h)
    $g2.Dispose()
  }
  $out.Save($stream, [System.Drawing.Imaging.ImageFormat]::Jpeg)
  Write-Output ('SCREEN|' + $out.Width + '|' + $out.Height)
  Write-Output ([Convert]::ToBase64String($stream.ToArray()))
} finally {
  $stream.Dispose()
  $graphics.Dispose()
  if ($out -ne $bitmap) { $out.Dispose() }
  $bitmap.Dispose()
}
`;
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded], {
    windowsHide: true,
    timeout: 20_000,
    maxBuffer: 24 * 1024 * 1024,
    encoding: "utf8",
  });
  const lines = stdout.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const meta = lines.find((line) => line.startsWith("SCREEN|"));
  const base64 = lines.find((line) => /^[A-Za-z0-9+/]+=*$/.test(line) && line.length > 1000);
  if (!base64) throw new Error("Windows 没有返回可读取的截图");
  const [, width = "", height = ""] = meta?.split("|") || [];
  return {
    imageDataUrl: `data:image/jpeg;base64,${base64}`,
    sourceLabel: width && height ? `鼠标所在屏幕（${width}×${height}）` : "鼠标所在屏幕",
  };
}

export async function captureForegroundWindow(opts: {
  expectedProcess?: string;
  maxEdge?: number;
} = {}): Promise<{ imageDataUrl: string; title: string; width: number; height: number } | null> {
  if (process.platform !== "win32") return null;
  const maxEdge = Math.max(0, Math.round(opts.maxEdge ?? 1600));
  const expected = String(opts.expectedProcess || "").replace(/\.exe$/i, "").replace(/[^A-Za-z0-9_.-]/g, "");
  const script = `
$ErrorActionPreference = 'Stop'
$maxEdge = ${maxEdge}
$expected = '${expected}'
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class PartitaFgWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
}
"@
$hwnd = [PartitaFgWin]::GetForegroundWindow()
if ($hwnd -eq [IntPtr]::Zero) { Write-Output 'NONE'; exit 0 }
[uint32]$pidOut = 0
[void][PartitaFgWin]::GetWindowThreadProcessId($hwnd, [ref]$pidOut)
$proc = Get-Process -Id $pidOut -ErrorAction SilentlyContinue
$pname = if ($proc) { $proc.ProcessName } else { '' }
if ($expected -and ($pname.ToLower() -ne $expected.ToLower())) { Write-Output ('MISMATCH|' + $pname); exit 0 }
$sb = New-Object System.Text.StringBuilder 256
[void][PartitaFgWin]::GetWindowText($hwnd, $sb, $sb.Capacity)
$title = $sb.ToString().Trim()
$rc = New-Object PartitaFgWin+RECT
if (-not [PartitaFgWin]::GetWindowRect($hwnd, [ref]$rc)) { Write-Output 'NONE'; exit 0 }
$w0 = $rc.Right - $rc.Left
$h0 = $rc.Bottom - $rc.Top
if ($w0 -lt 160 -or $h0 -lt 160) { Write-Output 'SMALL'; exit 0 }
$bitmap = [System.Drawing.Bitmap]::new($w0, $h0)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$stream = [System.IO.MemoryStream]::new()
$out = $bitmap
try {
  $graphics.CopyFromScreen($rc.Left, $rc.Top, 0, 0, [System.Drawing.Size]::new($w0, $h0), [System.Drawing.CopyPixelOperation]::SourceCopy)
  $long = [Math]::Max($w0, $h0)
  if ($maxEdge -gt 0 -and $long -gt $maxEdge) {
    $scale = $maxEdge / $long
    $w = [int][Math]::Round($w0 * $scale)
    $h = [int][Math]::Round($h0 * $scale)
    $out = [System.Drawing.Bitmap]::new($w, $h)
    $g2 = [System.Drawing.Graphics]::FromImage($out)
    $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g2.DrawImage($bitmap, 0, 0, $w, $h)
    $g2.Dispose()
  }
  $out.Save($stream, [System.Drawing.Imaging.ImageFormat]::Jpeg)
  $titleB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($title))
  Write-Output ('WIN|' + $out.Width + '|' + $out.Height + '|' + $titleB64)
  Write-Output ([Convert]::ToBase64String($stream.ToArray()))
} finally {
  $stream.Dispose()
  $graphics.Dispose()
  if ($out -ne $bitmap) { $out.Dispose() }
  $bitmap.Dispose()
}
`;
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded], {
    windowsHide: true,
    timeout: 15_000,
    maxBuffer: 24 * 1024 * 1024,
    encoding: "utf8",
  });
  const lines = stdout.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const meta = lines.find((line) => line.startsWith("WIN|"));
  if (!meta) return null;
  const base64 = lines.find((line) => /^[A-Za-z0-9+/]+=*$/.test(line) && line.length > 1000);
  if (!base64) return null;
  const [, wStr = "0", hStr = "0", titleB64 = ""] = meta.split("|");
  const title = titleB64 ? Buffer.from(titleB64, "base64").toString("utf8") : "";
  return {
    imageDataUrl: `data:image/jpeg;base64,${base64}`,
    title,
    width: Number(wStr) || 0,
    height: Number(hStr) || 0,
  };
}

function imageByteSize(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return Number.POSITIVE_INFINITY;
  return Math.floor((dataUrl.length - comma - 1) * 0.75);
}

export function parseVisionJson(text: string): Record<string, unknown> {
  const withoutThink = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const clean = withoutThink.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  const start = clean.indexOf("{");
  if (start < 0) throw new Error("视觉模型没有返回可读取的结构化结果");
  const end = clean.lastIndexOf("}");
  if (end > start) {
    try {
      return JSON.parse(clean.slice(start, end + 1)) as Record<string, unknown>;
    } catch {  }
  }
  const slice = clean.slice(start);
  const sumMatch = /"summary"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(slice);
  if (sumMatch) {
    let summary = "";
    try { summary = JSON.parse(`"${sumMatch[1]}"`) as string; } catch { summary = sumMatch[1]; }
    const actMatch = /"activity"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(slice);
    let activity = "";
    if (actMatch) {
      try { activity = JSON.parse(`"${actMatch[1]}"`) as string; } catch { activity = actMatch[1]; }
    }
    const sensMatch = /"sensitive"\s*:\s*(true|false)/i.exec(slice);
    return {
      summary: summary.trim(),
      activity: activity.trim(),
      sensitive: sensMatch ? sensMatch[1].toLowerCase() === "true" : false,
    };
  }
  throw new Error("视觉模型没有返回可读取的结构化结果");
}
const parseJson = parseVisionJson;

function stringList(value: unknown, max = 8): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item ?? "").trim()).filter(Boolean).slice(0, max).map((item) => item.slice(0, 240));
}

export const ZHIPU_FREE_VISION = { baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4v-flash" } as const;
export const SILICONFLOW_VISION_BASE = "https://api.siliconflow.cn/v1";
export const SILICONFLOW_VISION_PRIMARY = "Qwen/Qwen3-VL-30B-A3B-Instruct";
export const SILICONFLOW_VISION_LITE = "Qwen/Qwen3-VL-8B-Instruct";

async function askCloudVisionFallback(imageDataUrl: string, system: string, ask: string, maxTokens: number): Promise<{ content: string; modelTag: string }> {
  const candidates: Array<{ baseUrl: string; apiKey: string; model: string; tag: string }> = [];
  const seen = new Set<string>();
  const push = (c: { baseUrl: string; apiKey: string; model: string; tag: string }) => {
    const k = `${c.baseUrl.replace(/\/+$/, "")}|${c.model}`;
    if (!c.apiKey || !c.model || seen.has(k)) return;
    seen.add(k);
    candidates.push(c);
  };
  for (const c of visionSlotCandidates().cloudTargets) push(c);
  if (config.apiKey && config.cloudModel) {
    push({ baseUrl: config.baseUrl, apiKey: config.apiKey, model: config.cloudModel, tag: `云端·${config.cloudModel}` });
  }
  const sfKey = process.env.SILICONFLOW_API_KEY?.trim();
  if (sfKey) {
    const primary = process.env.PARTITA_VISION_SF_MODEL?.trim() || SILICONFLOW_VISION_PRIMARY;
    const shortName = primary.split("/").pop() || primary;
    push({ baseUrl: SILICONFLOW_VISION_BASE, apiKey: sfKey, model: primary, tag: `硅基·${shortName}` });
    if (primary !== SILICONFLOW_VISION_LITE) {
      push({ baseUrl: SILICONFLOW_VISION_BASE, apiKey: sfKey, model: SILICONFLOW_VISION_LITE, tag: "硅基·Qwen3-VL-8B-Instruct" });
    }
  }
  const chatModel = config.chatModel || chatSource.model;
  if (chatSource.apiKey && chatSource.baseUrl && chatModel) {
    push({ baseUrl: chatSource.baseUrl, apiKey: chatSource.apiKey, model: chatModel, tag: `对话·${chatModel}` });
  }
  const zhipu = process.env.ZHIPU_API_KEY?.trim();
  if (zhipu) {
    push({ ...ZHIPU_FREE_VISION, apiKey: zhipu, tag: `智谱·${ZHIPU_FREE_VISION.model}` });
  }
  if (!candidates.length) {
    throw new Error("本机模型不在，云端也没有能看图的模型（请配置 SILICONFLOW_API_KEY、主对话 Key、视觉接口或 ZHIPU_API_KEY）");
  }
  let lastErr: unknown = null;
  for (const src of candidates) {
    const t0 = Date.now();
    try {
      const client = new OpenAI({ apiKey: src.apiKey, baseURL: src.baseUrl, timeout: 60_000, maxRetries: 1 });
      const response = await client.chat.completions.create({
        model: src.model, temperature: 0, max_tokens: maxTokens,
        messages: [{ role: "user", content: [
          { type: "text", text: `${system}\n\n${ask}` },
          { type: "image_url", image_url: { url: imageDataUrl, ...(maxTokens >= 800 ? { detail: "high" } : {}) } },
        ] }],
      } as never);
      const r = response as {
        choices?: { message?: { content?: string } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const content = r.choices?.[0]?.message?.content || "";
      if (content.trim()) {
        const tokInfo = r.usage?.prompt_tokens ? ` · ${r.usage.prompt_tokens}+${r.usage.completion_tokens ?? 0} tok` : "";
        console.log(`[视觉·云端] ${src.tag}${tokInfo} · ${((Date.now() - t0) / 1000).toFixed(1)}s`);
        return { content, modelTag: src.tag };
      }
      lastErr = new Error(`${src.tag} 返回了空内容`);
    } catch (e) {
      lastErr = e;
      console.warn(`[视觉·云端回退] ${src.tag} 调用失败，尝试下一个候选：`, e instanceof Error ? e.message : e);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("云端视觉候选全部调用失败");
}

function visionUserAsk(brief: boolean, prompt?: string): string {
  if (brief) return BRIEF_ASK;
  const q = (prompt || "").trim().slice(0, 240);
  if (!q) return "看这张画面。";
  return `看这张画面。用户同时问你：「${q}」。请严格只根据画面里真实看得见的内容，在 summary 中直接回答他的问题；看不清就直说看不清，绝不编造、绝不猜人物身份。`;
}

async function askVision(imageDataUrl: string, brief = false, prompt?: string): Promise<string> {
  const slotPlan = visionSlotCandidates();
  if (privacyOn()) return askLocal(imageDataUrl, brief, prompt);
  const sysPrompt = brief ? VISION_BRIEF_SYSTEM : VISION_SYSTEM;
  if (!slotPlan.preferLocal && slotPlan.cloudTargets.length && config.provider === "local") {
    try {
      const ask = visionUserAsk(brief, prompt);
      return (await askCloudVisionFallback(imageDataUrl, sysPrompt, ask, brief ? 360 : 900)).content;
    } catch (e) {
      if (!slotPlan.fallbackToLocal) throw e;
    }
  }
  if (config.provider === "local") return askLocal(imageDataUrl, brief, prompt);
  const src = config.provider === "chat"
    ? { baseUrl: chatSource.baseUrl, apiKey: chatSource.apiKey, model: config.chatModel || chatSource.model, who: "对话模型" }
    : { baseUrl: config.baseUrl, apiKey: config.apiKey, model: config.cloudModel, who: "视觉接口" };
  if (!src.apiKey) throw new Error(config.provider === "chat" ? "主对话的 API Key 没配好，没法借它看图" : "请先填写视觉模型 API Key");
  if (!src.model) throw new Error(`请先填写${src.who}的模型名称`);

  const ask = visionUserAsk(brief, prompt);
  const client = new OpenAI({ apiKey: src.apiKey, baseURL: src.baseUrl, timeout: 60_000, maxRetries: 1 });
  const response = await client.chat.completions.create({
    model: src.model,
    temperature: 0.1,
    max_tokens: brief ? 360 : 900,
    messages: [{
      role: "user",
      content: [
        { type: "text", text: sysPrompt },
        ...(brief || prompt?.trim() ? [{ type: "text", text: ask }] : []),
        { type: "image_url", image_url: { url: imageDataUrl, detail: "auto" } },
      ],
    }],
  } as never);
  return (response as { choices?: { message?: { content?: string } }[] }).choices?.[0]?.message?.content || "";
}

const LOCAL_FORMAT = {
  type: "object",
  properties: {
    summary: { type: "string" },
    activity: { type: "string", enum: [...ACTIVITY_KEYS, ""] },
    text: { type: "string" },
    facts: { type: "array", items: { type: "string" } },
    uncertainties: { type: "array", items: { type: "string" } },
    sensitive: { type: "boolean" },
  },
  required: ["summary", "activity", "text", "facts", "uncertainties", "sensitive"],
} as const;

const BRIEF_ASK = "看这张画面。只要一两句概括他在做什么，外加 sensitive；不用抄画面上的字。";
const LOCAL_BRIEF_FORMAT = {
  type: "object",
  properties: { summary: { type: "string" }, sensitive: { type: "boolean" } },
  required: ["summary", "sensitive"],
} as const;

async function callOllamaVision(opts: {
  model?: string;
  system: string;
  user: string;
  imageDataUrl: string;
  format: unknown;
  numPredict: number;
  temperature?: number;
  caller: string;
  timeoutMsg?: string;
}): Promise<string> {
  const model = opts.model || config.localModel;
  const base64 = opts.imageDataUrl.slice(opts.imageDataUrl.indexOf(",") + 1);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LOCAL_TIMEOUT_MS);
  try {
    const r = await fetch(`${LOCAL_HOST}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: ctrl.signal,
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        format: opts.format,
        messages: [
          { role: "system", content: opts.system },
          { role: "user", content: opts.user, images: [base64] },
        ],
        options: ollamaOptions({ temperature: opts.temperature ?? 0.1, num_predict: opts.numPredict }),
      }),
    });
    if (!r.ok) {
      throw new Error(r.status === 404
        ? `本机没有「${model}」这个模型，先 ollama pull 一下`
        : `本机模型回了 ${r.status}`);
    }
    const j = await r.json() as { message?: { content?: string }; prompt_eval_count?: number; eval_count?: number };
    if ((j.prompt_eval_count ?? 0) > 0 || (j.eval_count ?? 0) > 0) {
      try {
        recordUsage(j.prompt_eval_count ?? 0, j.eval_count ?? 0, `ollama:${model}`, {
          slot: "vision",
          caller: opts.caller,
        });
      } catch {  }
    }
    return j.message?.content ?? "";
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/abort/i.test(msg)) throw new Error(opts.timeoutMsg || "本机模型看图超时（第一次装载显存会稍慢）");
    if (/fetch failed|ECONNREFUSED/i.test(msg)) throw new Error("连不上本机模型（ollama 没跑起来？在设置页可以启动它）");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function prewarmOllamaModel(model: string): Promise<boolean> {
  try {
    const r = await fetch(`${LOCAL_HOST}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, keep_alive: "5m", options: ollamaOptions({}) }),
      signal: AbortSignal.timeout(60_000),
    });
    return r.ok;
  } catch {
    return false;
  }
}

async function askLocal(imageDataUrl: string, brief = false, prompt?: string): Promise<string> {
  return callOllamaVision({
    system: brief ? VISION_BRIEF_SYSTEM : VISION_SYSTEM,
    user: visionUserAsk(brief, prompt),
    imageDataUrl,
    format: brief ? LOCAL_BRIEF_FORMAT : LOCAL_FORMAT,
    numPredict: brief ? 240 : 900,
    caller: brief ? "vision_local_brief" : "vision_local",
    timeoutMsg: "本机模型看了太久没出结果（第一次要把模型装进显存，会慢一些）",
  });
}

export async function analyzeFrameLocal(imageDataUrl: string): Promise<Pick<VisionResult, "summary" | "text" | "facts" | "sensitive" | "activity">> {
  const ocrPromise = process.env.PARTITA_LOCAL_OCR_FALLBACK === "0"
    ? Promise.resolve(null)
    : ocrDataUrlLocal(imageDataUrl).catch(() => null);
  const local = () => localImageTurn(() => askLocal(imageDataUrl, false));
  let raw = "";
  try {
    raw = privateViaCloudOn()
      ? await askCloudVisionFallback(imageDataUrl, VISION_SYSTEM, "看这张画面。", 900).then((r) => r.content).catch(local)
      : await local();
  } catch (err) {
    const ocr = await ocrPromise;
    const cleaned = ocr?.ok ? extractMeaningfulOcrText(ocr.text) : null;
    if (cleaned && cleaned.charCount >= 10) {
      return {
        summary: (cleaned.lines[0] || cleaned.text).slice(0, 120),
        text: cleaned.text.slice(0, 1200),
        facts: cleaned.lines.slice(0, 3).map((l) => l.slice(0, 120)),
        sensitive: false,
        activity: "",
      };
    }
    throw err;
  }
  const parsed = parseJson(raw);
  let text = String(parsed.text ?? "").trim().slice(0, 1200);
  const ocr = await ocrPromise;
  const cleaned = ocr?.ok ? extractMeaningfulOcrText(ocr.text) : null;
  if (cleaned && cleaned.charCount >= 30 && text.replace(/\s+/g, "").length < 30) {
    text = cleaned.text.slice(0, 1200);
  }
  return {
    summary: String(parsed.summary ?? "").trim().slice(0, 300),
    text,
    facts: stringList(parsed.facts),
    sensitive: parsed.sensitive === true,
    activity: normalizeActivity(String(parsed.activity ?? "")),
  };
}

const STICKER_SYSTEM = [
  "你是聊天表情包理解器。用户会给你一张聊天里用的表情包（可能是动图的某一帧），有时还附一点它出现时的聊天场景。",
  "用一句话说清它想表达的情绪或意思，比如：开心地笑 / 无语扶额 / 卖萌求抱抱 / 生气跺脚 / 无所谓摊手。",
  "画面以你真正看见的为准，看不清就说看不清，别编故事；附带的聊天场景只用来帮你判断它被用来表达什么，不要把场景里的话当成表情包本身的内容抄进来。",
  `再从下面这组情绪里挑一个最贴近这张表情包的词，拿不准就填 neutral：${EMOTION_KEYS.join(" / ")}`,
  "",
  "只输出 JSON：",
  '{ "meaning": "一句话意思", "emotion": "上面那组里的一个词", "sensitive": false }',
  "画面或场景明显含私人聊天、账号、密钥、支付或身份证明内容时 sensitive 为 true。不要输出 Markdown。",
].join("\n");

const STICKER_FORMAT = {
  type: "object",
  properties: {
    meaning: { type: "string" },
    emotion: { type: "string", enum: [...EMOTION_KEYS] },
    sensitive: { type: "boolean" },
  },
  required: ["meaning", "emotion", "sensitive"],
} as const;

export interface StickerSense { meaning: string; emotion: string; sensitive: boolean }

export async function describeSticker(imageDataUrl: string, context?: string): Promise<StickerSense> {
  if (!privateViaCloudOn()) return describeStickerLocal(imageDataUrl, context);
  try {
    const parsed = parseJson((await askCloudVisionFallback(imageDataUrl, STICKER_SYSTEM, stickerAsk(context), 200)).content);
    const emotion = String(parsed.emotion ?? "").trim();
    return {
      meaning: String(parsed.meaning ?? "").trim().slice(0, 120),
      emotion: (EMOTION_KEYS as readonly string[]).includes(emotion) ? emotion : "neutral",
      sensitive: parsed.sensitive === true,
    };
  } catch { return describeStickerLocal(imageDataUrl, context); }
}

function stickerAsk(context?: string): string {
  const scene = (context || "").trim().slice(0, 200);
  return scene
    ? `看这张表情包，说说它想表达什么。它出现时聊天里前后大致是这样（只作参考）：${scene}`
    : "看这张表情包，说说它想表达什么。";
}

function describeStickerLocal(imageDataUrl: string, context?: string): Promise<StickerSense> {
  return localImageTurn(() => describeStickerLocalNow(imageDataUrl, context));
}
async function describeStickerLocalNow(imageDataUrl: string, context?: string): Promise<StickerSense> {
  const raw = await callOllamaVision({
    system: STICKER_SYSTEM,
    user: stickerAsk(context),
    imageDataUrl,
    format: STICKER_FORMAT,
    numPredict: 160,
    caller: "vision_sticker",
    timeoutMsg: "本机模型看表情包看了太久没出结果（第一次要把模型装进显存，会慢一些）",
  });
  const parsed = parseJson(raw);
  const emotion = String(parsed.emotion ?? "").trim();
  return {
    meaning: String(parsed.meaning ?? "").trim().slice(0, 120),
    emotion: (EMOTION_KEYS as readonly string[]).includes(emotion) ? emotion : "neutral",
    sensitive: parsed.sensitive === true,
  };
}

const IMAGE_IN_CONTEXT_SYSTEM = [
  "你是看图的。用户给你一张图，有时附上它出现的场景：聊天里前后几句话，或者它在电脑里的文件夹和文件名。",
  "只输出 JSON：",
  '{ "summary": "一两句画面概括", "text": "图上能看清的字，原样抄下来（从上到下分行，聊天标题和每个时间分隔条各占单独一行；若为微信/QQ/飞书等聊天截图，必须按气泡左右位置标清发言人：右侧气泡（常为绿底或蓝底）写「我（主人自己）：内容」，左侧气泡写「头像上方昵称（无昵称写对方）：内容」，绝不把左右双方的话混成无主列表；文档保留文件名、页码和总页数，概括里写清版式）；看不清的跳过，绝不猜、不补全；没字就留空字符串", "about": "结合场景，一句话说这张图在这儿是干什么用的（比如：群里在定的招新海报终稿）；场景不够判断就留空字符串", "sensitive": false }',
  "场景只用来帮你理解图的用途：text 和 summary 只写图上真看得见的东西，绝不把场景里的话抄进去。",
  "sensitive 在图上明显含账号、密钥、支付、医疗或身份证明内容时为 true。不要输出 Markdown。",
].join("\n");
const IMAGE_IN_CONTEXT_FORMAT = {
  type: "object",
  properties: { summary: { type: "string" }, text: { type: "string" }, about: { type: "string" }, sensitive: { type: "boolean" } },
  required: ["summary", "text", "about", "sensitive"],
} as const;

export interface ImageInContext { summary: string; text: string; about: string; sensitive: boolean; via: "cloud" | "local" }

export function textOfField(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  const parts = Array.isArray(v) ? v : Object.values(v as Record<string, unknown>);
  return parts.map(textOfField).map((s) => s.trim()).filter(Boolean).join(" / ");
}

export async function analyzeImageInContext(imageDataUrl: string, opts: { context?: string; cloud: boolean; fallbackLocal?: boolean }): Promise<ImageInContext> {
  const scene = (opts.context || "").trim().slice(0, 400);
  const ask = scene ? `看这张图。它出现的场景（只作参考）：${scene}` : "看这张图。";
  const pick = (raw: string, via: ImageInContext["via"]): ImageInContext => {
    const p = parseJson(raw);
    return {
      summary: String(p.summary ?? "").trim().slice(0, 300), text: textOfField(p.text).trim().slice(0, 1500),
      about: String(p.about ?? "").trim().slice(0, 120), sensitive: p.sensitive === true, via,
    };
  };
  const slotPlan = visionSlotCandidates({ localOnly: !opts.cloud });
  const tryCloudFirst = opts.cloud && !privacyOn() && !slotPlan.preferLocal && slotPlan.cloudTargets.length > 0;
  if (tryCloudFirst) {
    try { return pick((await askCloudVisionFallback(imageDataUrl, IMAGE_IN_CONTEXT_SYSTEM, ask, 700)).content, "cloud"); }
    catch (e) {
      if (opts.fallbackLocal === false || (!opts.fallbackLocal && !slotPlan.fallbackToLocal)) throw e;
    }
  }
  const localModelName = slotPlan.localModel || config.localModel;
  return localImageTurn(async () => {
    try {
      const raw = await callOllamaVision({
        model: localModelName,
        system: IMAGE_IN_CONTEXT_SYSTEM,
        user: ask,
        imageDataUrl,
        format: IMAGE_IN_CONTEXT_FORMAT,
        numPredict: 700,
        caller: "vision_in_context",
        timeoutMsg: "本机模型看图看了太久没出结果",
      });
      return pick(raw, "local");
    } catch (e) {
      if (process.env.PARTITA_LOCAL_OCR_FALLBACK !== "0") {
        const ocr = await ocrDataUrlLocal(imageDataUrl).catch(() => null);
        const cleaned = ocr?.ok ? extractMeaningfulOcrText(ocr.text) : null;
        if (cleaned && cleaned.charCount >= 10) {
          return {
            summary: `本地 OCR 识别文字：${(cleaned.lines[0] || cleaned.text).slice(0, 80)}`,
            text: cleaned.text.slice(0, 1500),
            about: "",
            sensitive: false,
            via: "local",
          };
        }
      }
      throw e;
    }
  });
}

export async function readImageJson(imageDataUrl: string, system: string, ask: string, opts: { cloud: boolean; maxTokens?: number; fallbackLocal?: boolean }): Promise<Record<string, unknown>> {
  const maxTokens = opts.maxTokens ?? 1500;
  if (opts.cloud && !privacyOn()) {
    try { return parseJson((await askCloudVisionFallback(imageDataUrl, system, ask, maxTokens)).content); }
    catch (e) {
      if (opts.fallbackLocal === false) throw e;
      console.warn("[看图] 云端没读成，换本机：", e instanceof Error ? e.message : e);
    }
  }
  if (opts.fallbackLocal === false) throw new Error("未启用云端视觉，跳过本机读图兜底");
  const raw = await callOllamaVision({
    system,
    user: ask,
    imageDataUrl,
    format: "json",
    numPredict: maxTokens,
    caller: "vision_read_json",
    timeoutMsg: "本机模型看图看了太久没出结果",
  });
  return parseJson(raw);
}

export async function analyzeVision(
  imageDataUrl: string,
  sourceLabel = "手动截取的画面",
  opts: { auto?: boolean; brief?: boolean; cameraVia?: "pc" | "phone"; prompt?: string } = {},
): Promise<VisionResult> {
  if (!config.enabled) throw new Error("视觉分析当前已关闭");
  if (opts.cameraVia && privacyOn()) throw new Error("隐私模式开着，摄像头画面已拦截");
  if (!/^data:image\/(?:png|jpeg|jpg|webp);base64,/i.test(imageDataUrl)) throw new Error("只支持 PNG、JPEG 或 WebP 截图");
  if (imageByteSize(imageDataUrl) > MAX_IMAGE_BYTES) throw new Error("截图超过 8MB，请缩小后再分析");

  const raw = await askVision(imageDataUrl, opts.brief === true, opts.prompt);
  const parsed = parseJson(raw);
  const now = Date.now();
  const result: VisionResult = {
    summary: String(parsed.summary ?? "").trim().slice(0, 600) || "画面已分析，但模型没有给出摘要。",
    activity: normalizeActivity(String(parsed.activity ?? "")),
    text: String(parsed.text ?? "").trim().slice(0, 1200),
    facts: stringList(parsed.facts),
    uncertainties: stringList(parsed.uncertainties),
    sensitive: parsed.sensitive === true,
    sourceLabel: sourceLabel.trim().slice(0, 160) || "手动截取的画面",
    analyzedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + CONTEXT_TTL_MS).toISOString(),
  };
  currentResult = result;
  currentAuto = opts.auto === true;
  if (opts.cameraVia) {
    lastCameraState = { at: now, via: opts.cameraVia, label: result.sourceLabel };
  }
  console.log(`[视觉·${PROVIDER_LABEL[config.provider]}] 已分析「${result.sourceLabel}」：${result.summary.slice(0, 100)}${result.sensitive ? "（含敏感内容）" : ""}`);
  return result;
}

const AMBIENT_VISION_SYSTEM = [
  "你是个人陪伴智能体的实时镜头视觉感知器（眼镜视角预演）。只根据画面中真实看得见的内容作答，看不清就直说看不清，绝不编造画面里没有的信息。",
  "",
  "【防编造铁律】凡是字号过小、反光、过曝泛白或抖糊的文字/商标/药名，必须跳过并在 uncertainties 说明「看不清」，严禁根据颜色、形状或常识联想猜品牌名、药名、文件名或代码片段；宁可只写看清的 2 个词，也绝不编造 1 个不存在的字。",
  "",
  "只输出 JSON（不要输出 Markdown）：",
  "{",
  '  "worth": true,',
  '  "title": "4~10字短标签（如：PPT要点 / 桌面物品 / 药品识别 / 场景感知）",',
  '  "summary": "极简直接的中文事实结论（日常识物/场景控制在 80 字内，课堂 PPT/密集表格控制在 180 字内），直接列出核心场景/物品名称/关键结论，不写多余客套或泛泛铺垫",',
  '  "text": "按原语言原样抄下画面中央主体能看清的关键文字；中文必须保留中文，严禁翻译成英文；看不清直接跳过，没字留空字符串",',
  '  "uncertainties": ["模糊、遮挡或拿不准的地方（没有就留空数组）"],',
  '  "sensitive": false',
  "}",
  "",
  "判定 worth 的标准：画面严重抖糊/漆黑/纯天花板地面墙面/毫无可读文字或明显主体时，worth 设为 false；否则为 true。",
].join("\n");

const AMBIENT_LOCAL_FORMAT = {
  type: "object",
  properties: {
    worth: { type: "boolean" },
    title: { type: "string" },
    summary: { type: "string" },
    text: { type: "string" },
    uncertainties: { type: "array", items: { type: "string" } },
    sensitive: { type: "boolean" },
  },
  required: ["worth", "title", "summary", "text", "uncertainties", "sensitive"],
} as const;

export interface AmbientVisionAnalysis {
  worth: boolean;
  title: string;
  summary: string;
  text: string;
  uncertainties: string[];
  sensitive: boolean;
  providerLabel: string;
}

function ambientSceneInstruction(
  scene: CameraAmbientScene,
  trigger: CameraAmbientTriggerKind,
  cueText?: string,
  mandatory = false,
  prevSummary?: string,
): string {
  const sceneGuide: Record<CameraAmbientScene, string> = {
    desk:
      "【场景：桌前/游戏陪伴】这是固定机位的桌前/电脑视角。铁律：单凭画面绝不可擅自认定人物身份，一律客观称为「座位前有人 / 镜头前有人」或「空座无人」，严禁自行称为「主人」或猜测姓名。优先识别四类真实新变化：① 镜头前有人明确举起或展示的独立物品（包装袋/水杯/耳机/充电宝/药盒/纸条等——必须清晰看到独立物体轮廓、包装或材质，严禁把空手动作如托下巴、挠脸、扶眼镜、摸嘴边、比手势、挥手脑补成「手举食物/零食/物品」，暗光或看不清手里是否真有东西时一律不算举物！）；② 座位刚变为空座无人，或从空座变为有人入座；③ 明显的环境或状态变化（房间变暗/开灯、趴桌休息、身后有人经过）；④ 如果只是普通坐姿微调或空手动作（低头、侧脸、托下巴、举手、摸脸、凑近屏幕），没有展示清晰新物品也没有空座/入座或环境变化，必须把 worth 设为 false！summary 控制在 70 字内，说人话。",
    classroom:
      "【场景：课堂/会议】优先聚焦画面中央的黑板、投影幕、PPT、课件、文档正文、表格、试题或公式，不要被左右侧边栏菜单带偏。如果有明确题目/例题，请在 summary 中直接给出简洁答案与关键解题思路；如果是知识 PPT/文档/表格，先提炼 2~3 条最核心的中文要点（保留关键数字与对比结论），并在 text 按原语言原样抄下标题与主体关键文字（严禁把中文翻译成英文，看不清的不要脑补）。如果画面严重抖糊、被挡住或完全无法辨认，把 worth 设为 false。",
    outing:
      "【场景：外出/日常识物】只看视野中央最明确的主体（商品、药盒、花草、路牌、招牌、食物或人物状态）。summary 控制在 70 字内，直接报出【场景 + 确认物品名/种类 + 清晰可见的关键规格】，看不清品牌或药名严禁靠包装颜色瞎猜。若只是空桌面/模糊路景，把 worth 设为 false。",
    social:
      "【场景：社交聊天参考】简洁列出人物当前可见的穿搭特征与表情/状态线索（控制在 80 字内），看不清就直说。若画面无清晰主体或太糊，把 worth 设为 false。",
    auto:
      "【场景：自动场景感知】按画面主体直接给出最精炼的事实：① 可读 PPT/题目/文档→提炼 2~3 条核心要点（保留原中文）；② 清晰物品/药品/食物/标识→控制在 70 字内直接列出确认的物品名与清晰文字（严禁猜模糊品牌/药名）；③ 人物主体→简述表情/穿搭状态。杂乱无有效信息时 worth 设为 false。",
  };
  const parts = [sceneGuide[scene] ?? sceneGuide.auto];
  if (scene === "desk" && prevSummary?.trim() && !mandatory) {
    parts.push(`上次已记录的桌前状态为：「${prevSummary.trim().slice(0, 120)}」。若本帧仍是同样的日常在座/空座且没有展示新物品或环境变化，请务必把 worth 设为 false，不要重复描述坐姿和背景。`);
  }
  if (cueText?.trim()) {
    parts.push(`同时旁听/附带线索为：「${cueText.trim().slice(0, 140)}」，请优先回应这条线索关心的内容。`);
  }
  if (mandatory) {
    parts.push("这是用户明确要求立刻看一眼的画面：无论画面是否清晰，请务必把 worth 设为 true，并用简洁人话如实回复你看到了什么（如果模糊或太暗，就直说没看清、建议怎么调整角度）。");
  } else if (trigger === "slide_flip") {
    parts.push("本帧由画面切换稳态自动抓拍。");
  } else if (trigger === "gaze_dwell") {
    parts.push("本帧由镜头停顿凝视自动抓拍。");
  } else if (trigger === "periodic_check") {
    parts.push("本帧由桌前低频巡检自动抓拍：仅汇报当前在座状态、环境光线变化或镜头前新出现的关键物品；若画面太糊或无有效线索，把 worth 设为 false。");
  }
  return parts.join("\n");
}

async function askAmbientRaw(imageDataUrl: string, ask: string, mandatory: boolean, maxTokens = 680): Promise<{ raw: string; providerLabel: string }> {
  if (config.provider === "local") {
    const runLocal = (): Promise<string> => callOllamaVision({
      system: AMBIENT_VISION_SYSTEM,
      user: ask,
      imageDataUrl,
      format: AMBIENT_LOCAL_FORMAT,
      numPredict: 850,
      temperature: 0.15,
      caller: "vision_ambient",
      timeoutMsg: "本机模型看图超时",
    });
    if (!privacyOn() && (privateViaCloudOn() || phoneImageCloud())) {
      try {
        const { content, modelTag } = await askCloudVisionFallback(imageDataUrl, AMBIENT_VISION_SYSTEM, ask, maxTokens);
        return { raw: content, providerLabel: modelTag };
      } catch (cloudErr) {
        try {
          const raw = await (mandatory ? runLocal() : localImageTurn(runLocal));
          return { raw, providerLabel: `本机·${config.localModel}` };
        } catch {
          throw cloudErr;
        }
      }
    }
    return { raw: await (mandatory ? runLocal() : localImageTurn(runLocal)), providerLabel: `本机·${config.localModel}` };
  }

  const src = config.provider === "chat"
    ? { baseUrl: chatSource.baseUrl, apiKey: chatSource.apiKey, model: config.chatModel || chatSource.model, who: "对话模型" }
    : { baseUrl: config.baseUrl, apiKey: config.apiKey, model: config.cloudModel, who: "视觉接口" };
  if (!src.apiKey) throw new Error(config.provider === "chat" ? "主对话的 API Key 没配好，没法借它看图" : "请先填写视觉模型 API Key");
  if (!src.model) throw new Error(`请先填写${src.who}的模型名称`);

  const client = new OpenAI({ apiKey: src.apiKey, baseURL: src.baseUrl, timeout: 60_000, maxRetries: 1 });
  const response = await client.chat.completions.create({
    model: src.model,
    temperature: 0.15,
    max_tokens: 1000,
    messages: [{
      role: "user",
      content: [
        { type: "text", text: AMBIENT_VISION_SYSTEM },
        { type: "text", text: ask },
        { type: "image_url", image_url: { url: imageDataUrl, detail: "auto" } },
      ],
    }],
  } as never);
  return {
    raw: (response as { choices?: { message?: { content?: string } }[] }).choices?.[0]?.message?.content || "",
    providerLabel: `${PROVIDER_LABEL[config.provider]}·${src.model}`,
  };
}

export async function analyzeAmbientVision(
  imageDataUrl: string,
  opts: {
    scene: CameraAmbientScene;
    trigger: CameraAmbientTriggerKind;
    cueText?: string;
    mandatory?: boolean;
    cameraVia: "pc" | "phone";
    sourceLabel?: string;
    prevSummary?: string;
  },
): Promise<AmbientVisionAnalysis> {
  if (!config.enabled) throw new Error("视觉分析当前已关闭");
  if (privacyOn()) throw new Error("隐私模式开着，摄像头画面已拦截");
  if (!/^data:image\/(?:png|jpeg|jpg|webp);base64,/i.test(imageDataUrl)) throw new Error("只支持 PNG、JPEG 或 WebP 图片");
  if (imageByteSize(imageDataUrl) > MAX_IMAGE_BYTES) throw new Error("图片过大，已拒绝");

  const mandatory = opts.mandatory === true;
  const ask = ambientSceneInstruction(opts.scene, opts.trigger, opts.cueText, mandatory, opts.prevSummary);
  const maxTokens = opts.scene === "classroom" ? 680 : 420;
  const { raw, providerLabel } = await askAmbientRaw(imageDataUrl, ask, mandatory, maxTokens);
  const parsed = parseJson(raw);
  const worth = mandatory ? true : parsed.worth !== false;
  const defaultTitle: Record<CameraAmbientScene, string> = {
    desk: "桌前画面感知",
    classroom: "课堂 / PPT",
    outing: "花草 / 物品识别",
    social: "穿搭 / 神态参考",
    auto: "眼镜视角画面",
  };
  const title = String(parsed.title ?? "").trim().slice(0, 28) || defaultTitle[opts.scene] || "即时画面";
  const summary = String(parsed.summary ?? "").trim().slice(0, 480) || (mandatory ? "画面不太清晰，建议稍微稳住或拉近一点再看。" : "");
  const text = String(parsed.text ?? "").trim().slice(0, 900);
  const uncertainties = stringList(parsed.uncertainties, 4);
  const sensitive = parsed.sensitive === true;
  const now = Date.now();
  const label = (opts.sourceLabel || (opts.cameraVia === "phone" ? "手机眼镜预演" : "电脑眼镜预演")).trim().slice(0, 160);

  if (worth && summary) {
    currentResult = {
      summary: `${title}：${summary}`.slice(0, 600),
      activity: "",
      text,
      facts: [summary],
      uncertainties,
      sensitive,
      sourceLabel: label,
      analyzedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + CONTEXT_TTL_MS).toISOString(),
    };
    currentAuto = !mandatory;
    lastCameraState = { at: now, via: opts.cameraVia, label };
  }

  return {
    worth,
    title,
    summary,
    text,
    uncertainties,
    sensitive,
    providerLabel,
  };
}

export async function prewarmLocalVision(): Promise<boolean> {
  if (!config.enabled || config.provider !== "local") return false;
  return prewarmOllamaModel(config.localModel);
}

export function clearVisionContext(): void {
  currentResult = null;
  currentAuto = false;
  lastCameraState = null;
  console.log("[视觉] 已清除临时画面上下文");
}

export function visionContextLine(): string {
  if (privacyOn() || !currentResult) return "";
  if (Date.now() >= Date.parse(currentResult.expiresAt)) { currentResult = null; return ""; }
  if (currentResult.sensitive) return "";
  const r = currentResult;
  const seen = r.text ? `；画面上的字：${r.text.slice(0, 400)}` : "";
  const facts = r.facts.length ? `；直接可见：${r.facts.join("；")}` : "";
  const uncertain = r.uncertainties.length ? `；仍不确定：${r.uncertainties.join("；")}` : "";
  const body = `画面摘要：${r.summary}${r.activity ? `；他此刻大概在：${r.activity}` : ""}${seen}${facts}${uncertain}`;
  if (!currentAuto) {
    return `用户刚刚主动提交了一张「${r.sourceLabel}」供你看。${body}`;
  }
  return `（背景·你刚才自己瞥了一眼他的屏幕，他并没有给你看什么）${body}。` +
    `**心里有数就行，别主动提"我看到你在…"**；他自己聊到相关的时候再自然带出来。`;
}

export async function loadImageFile(filePath: string, maxEdge = 1600): Promise<{ imageDataUrl: string; sourceLabel: string }> {
  if (process.platform !== "win32") throw new Error("读图片文件目前只支持 Windows");
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile($env:PARTITA_IMG_PATH)
$stream = [System.IO.MemoryStream]::new()
try {
  $edge = [Math]::Max($src.Width, $src.Height)
  $k = if ($edge -gt ${maxEdge}) { ${maxEdge} / $edge } else { 1 }
  $w = [Math]::Max(1, [int]($src.Width * $k))
  $h = [Math]::Max(1, [int]($src.Height * $k))
  $out = [System.Drawing.Bitmap]::new($w, $h)
  $g = [System.Drawing.Graphics]::FromImage($out)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($src, 0, 0, $w, $h)
  $out.Save($stream, [System.Drawing.Imaging.ImageFormat]::Jpeg)
  Write-Output ('IMG|' + $src.Width + '|' + $src.Height)
  Write-Output ([Convert]::ToBase64String($stream.ToArray()))
  $g.Dispose(); $out.Dispose()
} finally { $stream.Dispose(); $src.Dispose() }
`;
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
    {
      windowsHide: true, timeout: 20_000, maxBuffer: 24 * 1024 * 1024, encoding: "utf8",
      env: { ...process.env, PARTITA_IMG_PATH: filePath },
    },
  );
  const lines = stdout.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const base64 = lines.find((l) => /^[A-Za-z0-9+/]+=*$/.test(l) && l.length > 200);
  if (!base64) throw new Error("这张图读不出来");
  const [, w = "", h = ""] = (lines.find((l) => l.startsWith("IMG|")) || "").split("|");
  return {
    imageDataUrl: `data:image/jpeg;base64,${base64}`,
    sourceLabel: w && h ? `主人拖过来的图（${w}×${h}）` : "主人拖过来的图",
  };
}

export const PEEK_W = 64;
export const PEEK_H = 36;

const PEEK_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$point = [System.Windows.Forms.Cursor]::Position
$screen = [System.Windows.Forms.Screen]::FromPoint($point)
$b = $screen.Bounds
$full = [System.Drawing.Bitmap]::new($b.Width, $b.Height)
$g = [System.Drawing.Graphics]::FromImage($full)
try {
  $g.CopyFromScreen($b.X, $b.Y, 0, 0, $b.Size, [System.Drawing.CopyPixelOperation]::SourceCopy)
  $small = [System.Drawing.Bitmap]::new($full, ${PEEK_W}, ${PEEK_H})
  $bytes = New-Object byte[] (${PEEK_W} * ${PEEK_H})
  $i = 0
  for ($y = 0; $y -lt ${PEEK_H}; $y++) {
    for ($x = 0; $x -lt ${PEEK_W}; $x++) {
      $p = $small.GetPixel($x, $y)
      $bytes[$i] = [byte](($p.R * 30 + $p.G * 59 + $p.B * 11) / 100)
      $i++
    }
  }
  $small.Dispose()
  [Convert]::ToBase64String($bytes)
} finally { $g.Dispose(); $full.Dispose() }
`;

export async function peekScreen(): Promise<Uint8Array | null> {
  if (process.platform !== "win32") return null;
  try {
    const encoded = Buffer.from(PEEK_SCRIPT, "utf16le").toString("base64");
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
      { windowsHide: true, timeout: 10_000, maxBuffer: 1 << 20, encoding: "utf8" },
    );
    const b64 = stdout.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() || "";
    const buf = Buffer.from(b64, "base64");
    return buf.length === PEEK_W * PEEK_H ? new Uint8Array(buf) : null;
  } catch { return null; }
}

export const PEEK_CELL_DELTA = 24;

export function frameDelta(a: Uint8Array | null, b: Uint8Array | null): number {
  if (!a || !b || a.length !== b.length || !a.length) return 1;
  let changed = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > PEEK_CELL_DELTA) changed++;
  return changed / a.length;
}
