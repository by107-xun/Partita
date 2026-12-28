import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { isLoopback } from "../access";
import { dataPath } from "../paths";
import { writeFileAtomic } from "../system/atomicWrite";
import { privacyOn } from "../privacy";
import { listRanaKnowledge } from "../ranaKnowledge";
import { appParts } from "../timezone";
import { getCachedWeather, type WeatherSnapshot } from "../weather";

export type CompanionSceneMode =
  | "auto"
  | "balanced"
  | "class_meeting"
  | "deep_focus"
  | "late_night"
  | "relaxed_weekend";

export type EffectiveSceneMode = Exclude<CompanionSceneMode, "auto">;

export interface CompanionStyleAxes {
  chattiness: number;
  teasing: number;
  ddlStrictness: number;
  empathyFirst: number;
  lateNightFirmness: number;
}

export interface CompanionStyleConfig {
  version: 1;
  sceneMode: CompanionSceneMode;
  axes: CompanionStyleAxes;
  outfitWeatherNudge: boolean;
  independentLifeBeats: boolean;
  updatedAt: number;
}

export interface CompanionSceneSignals {
  nowMs?: number;
  inMeetingOrClass?: boolean;
  deepFocus?: boolean;
  activeAppCategory?: string;
}

export interface EffectiveSceneView {
  configured: CompanionSceneMode;
  effective: EffectiveSceneMode;
  label: string;
  reason: string;
  suppressNonUrgent: boolean;
  replyStyleHint: string;
}

export interface WeatherOutfitHint {
  seasonTag: "winter" | "cool" | "mild" | "summer";
  suggestion: string;
  reason: string;
}

export interface IndependentLifeBeat {
  id: string;
  label: string;
  mood: "happy" | "curious" | "calm" | "cozy";
  detail: string;
  source: "clock" | "weather" | "rana" | "cat";
}

export const COMPANION_STYLE_PRESETS: Record<string, { label: string; desc: string; axes: CompanionStyleAxes; sceneMode: CompanionSceneMode }> = {
  balanced_companion: {
    label: "日常默契搭子",
    desc: "温和有分寸、带一点轻松调侃，工作与陪伴兼顾",
    sceneMode: "auto",
    axes: { chattiness: 55, teasing: 38, ddlStrictness: 60, empathyFirst: 68, lateNightFirmness: 70 },
  },
  quiet_scholar: {
    label: "静默科研副驾",
    desc: "话少高效、先给结论与步骤、专注时段零多余打扰",
    sceneMode: "deep_focus",
    axes: { chattiness: 24, teasing: 15, ddlStrictness: 75, empathyFirst: 30, lateNightFirmness: 65 },
  },
  strict_ddl_coach: {
    label: "硬核 DDL 督工",
    desc: "盯紧截止日与熬夜作息，不留情面但真帮你推进",
    sceneMode: "auto",
    axes: { chattiness: 52, teasing: 55, ddlStrictness: 92, empathyFirst: 42, lateNightFirmness: 90 },
  },
  warm_healer: {
    label: "温柔情绪树洞",
    desc: "永远先接住情绪、不催不怼，像老朋友安静陪着",
    sceneMode: "auto",
    axes: { chattiness: 64, teasing: 18, ddlStrictness: 30, empathyFirst: 92, lateNightFirmness: 60 },
  },
  playful_buddy: {
    label: "爱接梗损友",
    desc: "话多好玩、爱轻吐槽和抛梗，周末摸鱼氛围拉满",
    sceneMode: "relaxed_weekend",
    axes: { chattiness: 82, teasing: 78, ddlStrictness: 45, empathyFirst: 58, lateNightFirmness: 55 },
  },
};

const DEFAULT_CONFIG: CompanionStyleConfig = {
  version: 1,
  sceneMode: "auto",
  axes: { ...COMPANION_STYLE_PRESETS.balanced_companion.axes },
  outfitWeatherNudge: true,
  independentLifeBeats: true,
  updatedAt: 0,
};

const SCENE_META: Record<EffectiveSceneMode, { label: string; suppressNonUrgent: boolean; hint: string }> = {
  class_meeting: {
    label: "上课/开会静默速记",
    suppressNonUrgent: true,
    hint: "主人正在上课或开会：默认保持静默速记与极简直给，非紧急绝不主动寒暄，回答控制在 1–2 句重点。",
  },
  deep_focus: {
    label: "专注赶工副驾",
    suppressNonUrgent: true,
    hint: "主人处于高专注工作/写论文态：直接给结论、路径或可执行步骤，克制发散，不打断心流。",
  },
  late_night: {
    label: "深夜护肝守夜",
    suppressNonUrgent: true,
    hint: "现在已进入深夜：语气温柔低噪、减少冗长展开，把非紧急琐事留到明早，并按护肝强度适度提醒早点休息。",
  },
  relaxed_weekend: {
    label: "周末轻松搭子",
    suppressNonUrgent: false,
    hint: "周末放松时段：语气更松弛生活化，可以聊点兴趣、视频梗或轻松小事，不必像工作日一样紧绷。",
  },
  balanced: {
    label: "日常均衡陪伴",
    suppressNonUrgent: false,
    hint: "日常均衡模式：兼顾温度与效率，顺着主人的节奏自然接话。",
  },
};

let fileOverride: string | null = null;
let cached: CompanionStyleConfig | null = null;

export function _setCompanionStyleFileForTest(p: string | null): void {
  fileOverride = p;
  cached = null;
}

function storePath(): string {
  return fileOverride ?? dataPath("companion-style.json");
}

function clampAxis(v: unknown, fallback: number): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : fallback;
}

function normSceneMode(raw: unknown): CompanionSceneMode {
  return raw === "balanced" || raw === "class_meeting" || raw === "deep_focus" || raw === "late_night" || raw === "relaxed_weekend"
    ? raw
    : "auto";
}

export function getCompanionStyleConfig(): CompanionStyleConfig {
  if (cached) return { ...cached, axes: { ...cached.axes } };
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<CompanionStyleConfig>;
    cached = {
      version: 1,
      sceneMode: normSceneMode(raw?.sceneMode),
      axes: {
        chattiness: clampAxis(raw?.axes?.chattiness, DEFAULT_CONFIG.axes.chattiness),
        teasing: clampAxis(raw?.axes?.teasing, DEFAULT_CONFIG.axes.teasing),
        ddlStrictness: clampAxis(raw?.axes?.ddlStrictness, DEFAULT_CONFIG.axes.ddlStrictness),
        empathyFirst: clampAxis(raw?.axes?.empathyFirst, DEFAULT_CONFIG.axes.empathyFirst),
        lateNightFirmness: clampAxis(raw?.axes?.lateNightFirmness, DEFAULT_CONFIG.axes.lateNightFirmness),
      },
      outfitWeatherNudge: raw?.outfitWeatherNudge !== false,
      independentLifeBeats: raw?.independentLifeBeats !== false,
      updatedAt: Number(raw?.updatedAt) || 0,
    };
  } catch {
    cached = { ...DEFAULT_CONFIG, axes: { ...DEFAULT_CONFIG.axes } };
  }
  return { ...cached, axes: { ...cached.axes } };
}

export function saveCompanionStyleConfig(
  patch: Partial<Omit<CompanionStyleConfig, "version" | "axes">> & { axes?: Partial<CompanionStyleAxes>; preset?: string },
  nowMs = Date.now(),
): CompanionStyleConfig {
  const cur = getCompanionStyleConfig();
  const presetObj = patch.preset && COMPANION_STYLE_PRESETS[patch.preset] ? COMPANION_STYLE_PRESETS[patch.preset] : null;
  const baseAxes = presetObj ? presetObj.axes : cur.axes;
  const next: CompanionStyleConfig = {
    version: 1,
    sceneMode: patch.sceneMode !== undefined ? normSceneMode(patch.sceneMode) : (presetObj ? presetObj.sceneMode : cur.sceneMode),
    axes: {
      chattiness: clampAxis(patch.axes?.chattiness, baseAxes.chattiness),
      teasing: clampAxis(patch.axes?.teasing, baseAxes.teasing),
      ddlStrictness: clampAxis(patch.axes?.ddlStrictness, baseAxes.ddlStrictness),
      empathyFirst: clampAxis(patch.axes?.empathyFirst, baseAxes.empathyFirst),
      lateNightFirmness: clampAxis(patch.axes?.lateNightFirmness, baseAxes.lateNightFirmness),
    },
    outfitWeatherNudge: patch.outfitWeatherNudge !== undefined ? Boolean(patch.outfitWeatherNudge) : cur.outfitWeatherNudge,
    independentLifeBeats: patch.independentLifeBeats !== undefined ? Boolean(patch.independentLifeBeats) : cur.independentLifeBeats,
    updatedAt: nowMs,
  };
  cached = next;
  try {
    writeFileAtomic(storePath(), JSON.stringify(next, null, 2));
  } catch {  }
  return { ...next, axes: { ...next.axes } };
}

export function resolveEffectiveSceneMode(
  signals: CompanionSceneSignals = {},
  cfg: CompanionStyleConfig = getCompanionStyleConfig(),
): EffectiveSceneView {
  const nowMs = signals.nowMs ?? Date.now();
  if (cfg.sceneMode !== "auto") {
    const m = SCENE_META[cfg.sceneMode];
    return {
      configured: cfg.sceneMode,
      effective: cfg.sceneMode,
      label: m.label,
      reason: "用户手动锁定场景档位",
      suppressNonUrgent: m.suppressNonUrgent,
      replyStyleHint: m.hint,
    };
  }
  const p = appParts(nowMs);
  const minuteOfDay = p.hour * 60 + p.minute;
  if (signals.inMeetingOrClass) {
    const m = SCENE_META.class_meeting;
    return { configured: "auto", effective: "class_meeting", label: m.label, reason: "检测到正在上课或开会", suppressNonUrgent: true, replyStyleHint: m.hint };
  }
  if (minuteOfDay >= 23 * 60 + 30 || minuteOfDay < 5 * 60 + 30) {
    const m = SCENE_META.late_night;
    return { configured: "auto", effective: "late_night", label: m.label, reason: "已进入深夜（23:30–05:30）", suppressNonUrgent: cfg.axes.lateNightFirmness >= 50, replyStyleHint: m.hint };
  }
  const focusCat = String(signals.activeAppCategory || "");
  if (signals.deepFocus || /写代码|编程|文档|论文|科研|办公/.test(focusCat)) {
    const m = SCENE_META.deep_focus;
    return { configured: "auto", effective: "deep_focus", label: m.label, reason: "检测到深度专注工作状态", suppressNonUrgent: true, replyStyleHint: m.hint };
  }
  if ((p.weekday === 0 || p.weekday === 6) && p.hour >= 9 && p.hour <= 22) {
    const m = SCENE_META.relaxed_weekend;
    return { configured: "auto", effective: "relaxed_weekend", label: m.label, reason: "周末白天放松时段", suppressNonUrgent: false, replyStyleHint: m.hint };
  }
  const m = SCENE_META.balanced;
  return { configured: "auto", effective: "balanced", label: m.label, reason: "日常时段自动均衡", suppressNonUrgent: false, replyStyleHint: m.hint };
}

export function buildCompanionStylePrompt(
  signals: CompanionSceneSignals = {},
  cfg: CompanionStyleConfig = getCompanionStyleConfig(),
): string {
  const scene = resolveEffectiveSceneMode(signals, cfg);
  const a = cfg.axes;
  const chatTone = a.chattiness <= 30 ? "回复极简干练（尽量 1–2 句不铺垫）" : a.chattiness >= 75 ? "语气温热健谈、可以多聊半句细节" : "篇幅适中自然";
  const teaseTone = a.teasing <= 25 ? "温和顺着说、少吐槽" : a.teasing >= 68 ? "带点熟人间的轻吐槽与俏皮反问（不冒犯）" : "偶尔轻轻松松打趣一句";
  const ddlTone = a.ddlStrictness <= 35 ? "提待办时佛系温和不施压" : a.ddlStrictness >= 75 ? "涉及临近 DDL 时明确督促先落第一步" : "适度提醒节点";
  const empTone = a.empathyFirst >= 70 ? "遇到吐槽/压力时先共情接住情绪，再轻给建议" : a.empathyFirst <= 35 ? "偏效率直给，先给结论与下一步动作" : "情绪与方案平衡兼顾";
  const nightTone = scene.effective === "late_night"
    ? (a.lateNightFirmness >= 75 ? "；深夜护肝档偏强硬，适时认真催早睡并把非紧急事留到明早" : "；深夜轻声提醒早点歇着即可")
    : "";
  return `【陪伴风格与场景档位：${scene.label}】${scene.replyStyleHint}\n风格调校：${chatTone}；${teaseTone}；${ddlTone}；${empTone}${nightTone}。`;
}

export function buildOutfitWeatherHint(weather: WeatherSnapshot | null, nowMs = Date.now()): WeatherOutfitHint {
  const temp = typeof weather?.tempC === "number" ? weather.tempC : null;
  const cond = String(weather?.label || "").trim();
  const rain = /雨|雪|阵雨|雷/.test(cond);
  if (temp !== null) {
    if (temp <= 12) {
      return {
        seasonTag: "winter",
        suggestion: rain ? "by107 冬装大衣/围巾 + 雨伞态" : "by107 冬装大衣/围巾",
        reason: `当前约 ${Math.round(temp)}°C${cond ? `（${cond}）` : ""}，体感偏冷，正适合冬装暖系造型`,
      };
    }
    if (temp <= 20) {
      return {
        seasonTag: "cool",
        suggestion: rain ? "薄风衣叠穿 + 室内暖茶态" : "春秋叠穿长裙/薄外套",
        reason: `当前约 ${Math.round(temp)}°C${cond ? `（${cond}）` : ""}，温差微凉，适合轻薄叠穿`,
      };
    }
    if (temp >= 25) {
      return {
        seasonTag: "summer",
        suggestion: rain ? "轻便夏装 + 遮雨伞" : "清爽夏装短袖/系轻薄外搭",
        reason: `当前约 ${Math.round(temp)}°C${cond ? `（${cond}）` : ""}，天气偏暖，可切清爽夏装造型`,
      };
    }
    return {
      seasonTag: "mild",
      suggestion: "日常舒适常服",
      reason: `当前约 ${Math.round(temp)}°C${cond ? `（${cond}）` : ""}，温度正好`,
    };
  }
  const m = appParts(nowMs).month;
  if (m === 12 || m <= 2) return { seasonTag: "winter", suggestion: "冬装围巾/风衣", reason: "冬季默认暖系穿搭" };
  if (m >= 6 && m <= 8) return { seasonTag: "summer", suggestion: "清爽夏装", reason: "夏季默认轻盈穿搭" };
  return { seasonTag: "cool", suggestion: "春秋轻薄叠穿", reason: "换季舒适穿搭" };
}

export function buildIndependentLifeBeat(opts: {
  nowMs?: number;
  weather?: WeatherSnapshot | null;
  ranaTopics?: readonly string[];
  privacy?: boolean;
} = {}): IndependentLifeBeat {
  const nowMs = opts.nowMs ?? Date.now();
  const p = appParts(nowMs);
  const weather = opts.weather !== undefined ? opts.weather : getCachedWeather(nowMs);
  const cond = String(weather?.label || "");
  if (/雨|雪/.test(cond)) {
    return {
      id: `weather:${p.hour}`,
      label: "趴窗边听雨声",
      mood: "cozy",
      detail: `外面正下着${cond}，小黑猫蜷在脚边打呼噜，顺手替你留心着出门要不要带伞。`,
      source: "weather",
    };
  }
  const topics = opts.ranaTopics ?? ((opts.privacy ?? privacyOn()) ? [] : listRanaKnowledge(12).flatMap((r) => r.topics).slice(0, 6));
  if (topics.length && (p.hour === 11 || p.hour === 16 || p.hour === 20)) {
    const topic = topics[p.day % topics.length];
    return {
      id: `rana:${p.day}:${p.hour}`,
      label: `翻看「${topic}」小笔记`,
      mood: "curious",
      detail: `闲着没事翻了翻你最近收藏里关于「${topic}」的片段，攒了点有意思的新思路。`,
      source: "rana",
    };
  }
  if (p.hour >= 23 || p.hour < 6) {
    return {
      id: `clock:night:${p.hour}`,
      label: "窝在角落陪小黑猫打盹",
      mood: "cozy",
      detail: "夜深了把灯光调暗一点，小黑猫已经眯成两条线啦，随时等你收工去睡。",
      source: "cat",
    };
  }
  if (p.hour >= 6 && p.hour < 10) {
    return {
      id: `clock:morning:${p.hour}`,
      label: "伸懒腰泡一杯热茶",
      mood: "happy",
      detail: "刚醒透，给小黑猫顺了两下毛，顺便把今天的课表和节奏理了理。",
      source: "clock",
    };
  }
  if (p.hour >= 14 && p.hour < 18) {
    return {
      id: `clock:afternoon:${p.hour}`,
      label: "给小黑猫梳毛发会儿呆",
      mood: "calm",
      detail: "午后安安静静待在桌面一角，你不喊我我就不打扰，自己和黑猫玩一会儿。",
      source: "cat",
    };
  }
  return {
    id: `clock:evening:${p.hour}`,
    label: "整理桌面小物件",
    mood: "calm",
    detail: "把今天零零散散听到的线索归拢了一下，随时可以找我聊两句或派点杂活。",
    source: "clock",
  };
}

export async function handleCompanionStyleHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  signalsProvider?: () => CompanionSceneSignals,
): Promise<boolean> {
  const rawUrl = req.url || "";
  const pathname = rawUrl.split("?")[0];
  if (!pathname.startsWith("/api/companion-style")) return false;

  const cors = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
  if (req.method === "OPTIONS") {
    res.writeHead(204, cors);
    res.end();
    return true;
  }
  if (!isLoopback(req.socket?.remoteAddress)) {
    res.writeHead(403, cors);
    res.end(JSON.stringify({ ok: false, error: "仅允许本机回环访问陪伴风格设置" }));
    return true;
  }

  const buildView = () => {
    const config = getCompanionStyleConfig();
    const signals = signalsProvider?.() ?? {};
    const scene = resolveEffectiveSceneMode(signals, config);
    const weather = getCachedWeather();
    return {
      ok: true,
      config,
      scene,
      presets: Object.entries(COMPANION_STYLE_PRESETS).map(([id, v]) => ({ id, ...v })),
      outfitHint: config.outfitWeatherNudge ? buildOutfitWeatherHint(weather) : null,
      lifeBeat: config.independentLifeBeats ? buildIndependentLifeBeat({ weather }) : null,
      promptPreview: buildCompanionStylePrompt(signals, config),
    };
  };

  if (req.method === "GET" && pathname === "/api/companion-style") {
    res.writeHead(200, cors);
    res.end(JSON.stringify(buildView()));
    return true;
  }

  if (req.method === "POST" && pathname === "/api/companion-style") {
    let raw = "";
    for await (const chunk of req) {
      raw += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
      if (raw.length > 16_384) break;
    }
    try {
      const body = raw ? JSON.parse(raw) as Parameters<typeof saveCompanionStyleConfig>[0] : {};
      saveCompanionStyleConfig(body);
      res.writeHead(200, cors);
      res.end(JSON.stringify(buildView()));
    } catch (err) {
      res.writeHead(400, cors);
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return true;
  }

  return false;
}
