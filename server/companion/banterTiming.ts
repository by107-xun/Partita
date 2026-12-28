import type { ActiveDevice } from "../perception/nowSnapshot";
import type { AmbientDevice } from "../phone/multiMic";
import { appDayKey } from "../timezone";

export type BanterMode = "off" | "quiet" | "normal" | "chatty";

export interface BanterPreset {
  label: string;
  minEvalGapMs: number;
  cooldown2Ms: number;
  cooldown3Ms: number;
  streakWindowMs: number;
  streakBackoffMs: number;
  budget30m: number;
  budget2h: number;
  budgetDay: number;
}

export const BEAT_DEBOUNCE_LIVE_MS = 2_800;
export const BEAT_MAX_HOLD_MS = 6_000;
export const BANTER_STALE_MS = 75_000;
export const MIN_EVAL_GAP_MS = 45_000;
export const COOLDOWN_SPICE2_MS = 3 * 60_000;
export const COOLDOWN_SPICE3_MS = 75_000;
export const STREAK_WINDOW_MS = 8 * 60_000;
export const STREAK_BACKOFF_MS = 8 * 60_000;
export const BUDGET_30M = 3;
export const BUDGET_2H = 8;
export const BUDGET_DAY = 24;

export const BANTER_PRESETS: Readonly<Record<BanterMode, BanterPreset>> = Object.freeze({
  off: {
    label: "关闭",
    minEvalGapMs: 0, cooldown2Ms: 0, cooldown3Ms: 0,
    streakWindowMs: 0, streakBackoffMs: 0,
    budget30m: 0, budget2h: 0, budgetDay: 0,
  },
  quiet: {
    label: "少说",
    minEvalGapMs: 3 * 60_000, cooldown2Ms: 15 * 60_000, cooldown3Ms: 5 * 60_000,
    streakWindowMs: 25 * 60_000, streakBackoffMs: 25 * 60_000,
    budget30m: 1, budget2h: 3, budgetDay: 8,
  },
  normal: {
    label: "适中",
    minEvalGapMs: 90_000, cooldown2Ms: 8 * 60_000, cooldown3Ms: 3 * 60_000,
    streakWindowMs: 16 * 60_000, streakBackoffMs: 15 * 60_000,
    budget30m: 2, budget2h: 5, budgetDay: 14,
  },
  chatty: {
    label: "话多",
    minEvalGapMs: MIN_EVAL_GAP_MS, cooldown2Ms: COOLDOWN_SPICE2_MS, cooldown3Ms: COOLDOWN_SPICE3_MS,
    streakWindowMs: STREAK_WINDOW_MS, streakBackoffMs: STREAK_BACKOFF_MS,
    budget30m: BUDGET_30M, budget2h: BUDGET_2H, budgetDay: BUDGET_DAY,
  },
});

export function presetOf(mode?: BanterMode): BanterPreset {
  return BANTER_PRESETS[mode ?? "chatty"] ?? BANTER_PRESETS.normal;
}

export interface BanterHistoryEntry {
  at: number;
  spice: 2 | 3;
  text: string;
  angle?: string;
}

export interface BanterDraft {
  spice: 2 | 3;
  angle: string;
  text: string;
}

export interface BanterDeliveryPlan {
  deliver: boolean;
  phoneChannel: "whisper" | "card" | "none";
  watchCard: boolean;
  desktopBubble: boolean;
  why: string;
}

const BLOCKED_SCENES = new Set(["上课", "开会", "考试"]);

export function blockedSceneForBanter(scene: string | null | undefined): string {
  const s = String(scene ?? "").trim();
  return BLOCKED_SCENES.has(s) ? `当前场合是「${s}」` : "";
}

const beijingDay = (ms: number): string => appDayKey(ms);

export function canEvaluateBanter(input: {
  now: number;
  latestAtMs: number;
  privacyOn: boolean;
  scene?: string | null;
  inGame: boolean;
  soloGame?: boolean;
  busyTalking: boolean;
  lastEvalAt: number;
  history: readonly BanterHistoryEntry[];
  bufferChars: number;
  mode?: BanterMode;
  focusQuiet?: boolean;
  motionQuiet?: boolean;
}): { ok: boolean; why: string } {
  const mode = input.mode ?? "chatty";
  if (mode === "off") return { ok: false, why: "随身吐槽已关闭" };
  if (input.privacyOn) return { ok: false, why: "隐私模式开着" };
  const scWhy = blockedSceneForBanter(input.scene);
  if (scWhy) return { ok: false, why: scWhy };
  if (input.inGame && !input.soloGame) return { ok: false, why: "正在多人开黑语音，不打岔" };
  if (input.busyTalking) return { ok: false, why: "正在直接跟桌宠对话" };
  if (input.motionQuiet) return { ok: false, why: "正在骑行/跑步/乘车或已熄灯休息，不打扰" };
  if (input.focusQuiet && mode !== "chatty") {
    return { ok: false, why: "主人正专注做事或看视频，先不打岔" };
  }
  if (input.bufferChars < 8) return { ok: false, why: "听到的字太少，不够成梗" };
  if (!Number.isFinite(input.latestAtMs) || input.now - input.latestAtMs > BANTER_STALE_MS) {
    return { ok: false, why: "原话已超过时效死线（不吐冷梗）" };
  }
  const preset = presetOf(mode);
  if (input.lastEvalAt > 0 && input.now - input.lastEvalAt < preset.minEvalGapMs) {
    return { ok: false, why: "刚评过不久，省一次调用" };
  }
  const cap = canEmitBanter(3, input.history, input.now, mode);
  if (!cap.ok) return cap;
  return { ok: true, why: "放行裁判" };
}

export function canEmitBanter(
  spice: 2 | 3,
  history: readonly BanterHistoryEntry[],
  now: number,
  mode: BanterMode = "chatty",
): { ok: boolean; why: string } {
  if (mode === "off") return { ok: false, why: "随身吐槽已关闭" };
  const p = presetOf(mode);
  const sorted = [...history].sort((a, b) => a.at - b.at);
  const last = sorted[sorted.length - 1];
  const prev = sorted[sorted.length - 2];

  const in30m = sorted.filter((h) => now - h.at < 30 * 60_000).length;
  if (in30m >= p.budget30m) return { ok: false, why: `30 分钟内已吐 ${in30m}/${p.budget30m} 条，先潜水` };
  const in2h = sorted.filter((h) => now - h.at < 2 * 3_600_000).length;
  if (in2h >= p.budget2h) return { ok: false, why: `2 小时内已吐 ${in2h}/${p.budget2h} 条，先潜水` };
  const today = beijingDay(now);
  const inDay = sorted.filter((h) => beijingDay(h.at) === today).length;
  if (inDay >= p.budgetDay) return { ok: false, why: `今日已达上限 ${inDay}/${p.budgetDay} 条` };

  if (!last) return { ok: true, why: "今天首次吐槽" };
  const gap = now - last.at;

  if (prev && last.at - prev.at <= p.streakWindowMs && gap < p.streakBackoffMs) {
    return { ok: false, why: `刚连冒两句，潜水冷却中（还差 ${Math.ceil((p.streakBackoffMs - gap) / 1000)} 秒）` };
  }

  if (spice === 3) {
    const need = last.spice === 3 ? p.cooldown2Ms : p.cooldown3Ms;
    if (gap < need) return { ok: false, why: `神梗冷却中（还差 ${Math.ceil((need - gap) / 1000)} 秒）` };
    return { ok: true, why: gap < p.cooldown2Ms ? "神梗破常规冷却放行" : "常规放行" };
  }

  if (gap < p.cooldown2Ms) {
    return { ok: false, why: `常规冷却中（还差 ${Math.ceil((p.cooldown2Ms - gap) / 1000)} 秒）` };
  }
  return { ok: true, why: "常规放行" };
}

export function banterTodayCount(history: readonly BanterHistoryEntry[], now: number): number {
  const today = beijingDay(now);
  return history.filter((h) => beijingDay(h.at) === today).length;
}

export function decideBanterDelivery(input: {
  privacyOn: boolean;
  scene?: string | null;
  quietNow: boolean;
  audioPrivate: boolean;
  audioRouteVerified?: boolean;
  hasPhoneOnline: boolean;
  hasWatchOnline: boolean;
  hasPetSocket: boolean;
  activeDevice: ActiveDevice;
  sourceDevice: AmbientDevice;
  whisperEnabled?: boolean;
  focusQuiet?: boolean;
}): BanterDeliveryPlan {
  if (input.privacyOn) {
    return { deliver: false, phoneChannel: "none", watchCard: false, desktopBubble: false, why: "隐私模式拦截" };
  }
  const scWhy = blockedSceneForBanter(input.scene);
  if (scWhy) {
    return { deliver: false, phoneChannel: "none", watchCard: false, desktopBubble: false, why: scWhy };
  }

  const allowWhisper =
    input.whisperEnabled !== false &&
    input.audioPrivate &&
    input.audioRouteVerified !== false &&
    !input.quietNow &&
    !input.focusQuiet;
  const phoneChannel: "whisper" | "card" | "none" = !input.hasPhoneOnline
    ? "none"
    : allowWhisper
      ? "whisper"
      : "card";
  const watchCard = input.hasWatchOnline && !input.focusQuiet;
  const desktopBubble = input.hasPetSocket && (
    input.activeDevice === "电脑" ||
    input.activeDevice === "电脑+手机" ||
    input.sourceDevice === "pc_mic"
  );

  const deliver = phoneChannel !== "none" || watchCard || desktopBubble;
  if (!deliver) {
    return { deliver: false, phoneChannel: "none", watchCard: false, desktopBubble: false, why: "没有在线的私密接收端" };
  }
  const routes = [
    phoneChannel === "whisper" ? "手机蓝牙耳机耳语" : phoneChannel === "card" ? "手机静默短卡" : "",
    watchCard ? "手表轻震短卡" : "",
    desktopBubble ? "桌面无声气泡" : "",
  ].filter(Boolean);
  return { deliver: true, phoneChannel, watchCard, desktopBubble, why: routes.join(" + ") };
}

const AI_CRINGE_RE = /作为(?:一个|你的)?(?:AI|人工智能|虚拟伙伴|助手)|听起来(?:你们|你|大家|好|真)|祝(?:你们|你)(?:开心|愉快|顺利)|一定要注意休息哦|加油哦|哈哈哈哈(?:真|好)(?:有趣|好玩|开心)|很有意思呢|不错哦[！!~]*$|数据流|赛博空间|这脑回路|堪比.{1,8}$|简直比.{1,8}还/;

export function parseBanterJson(raw: string): BanterDraft | null {
  const s = String(raw ?? "").trim();
  const i = s.indexOf("{");
  const j = s.lastIndexOf("}");
  if (i < 0 || j <= i) return null;
  let obj: { pass?: unknown; spice?: unknown; angle?: unknown; text?: unknown };
  try {
    obj = JSON.parse(s.slice(i, j + 1)) as typeof obj;
  } catch {
    return null;
  }
  if (obj.pass === true) return null;
  const spiceNum = Number(obj.spice);
  if (spiceNum !== 2 && spiceNum !== 3) return null;
  let text = String(obj.text ?? "")
    .replace(/^[（(][^）)]{1,12}[）)]\s*/g, "")
    .replace(/^["'「『（(]+|["'」』）)]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  text = text.replace(/。+$/, "").trim();
  if (text.length < 3 || text.length > 34) return null;
  if (AI_CRINGE_RE.test(text)) return null;
  const angle = String(obj.angle ?? "洞察").trim().slice(0, 12) || "洞察";
  return { spice: spiceNum, angle, text };
}
