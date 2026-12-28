import type { PlaceCategory } from "../whereSemantic";

export type AmbientVoiceMode = "solo" | "social" | "quiet_office";
export type AmbientModeOverride = "auto" | AmbientVoiceMode;

export type NameCallKind = "direct_call" | "mention_about_pet" | "none";

export interface AmbientContextInput {
  override?: AmbientModeOverride;
  inFormalMeeting?: boolean;
  inScheduledClass?: boolean;
  placeCategory?: PlaceCategory | null;
  placeLabel?: string;
  groupMode?: boolean;
  othersPresent?: boolean;
  cameraOthersPresent?: boolean;
  shortOtherBurstActive?: boolean;
}

export interface ResolvedAmbientMode {
  mode: AmbientVoiceMode;
  reason: string;
  isQuietContext: boolean;
}

let manualAmbientOverride: AmbientModeOverride = "auto";

export function getAmbientModeOverride(): AmbientModeOverride {
  return manualAmbientOverride;
}

export function setAmbientModeOverride(mode: AmbientModeOverride): AmbientModeOverride {
  manualAmbientOverride = mode;
  return manualAmbientOverride;
}

const QUIET_PLACE_LABEL_RE = /(?:办公室|工位|公司|会议室|教室|教学楼|实验室|图书馆|自习室|考场|医院|诊室)/;

export function resolveAmbientVoiceMode(input: AmbientContextInput): ResolvedAmbientMode {
  const ov = input.override ?? manualAmbientOverride;
  if (ov === "quiet_office") {
    return { mode: "quiet_office", reason: "用户手动开启办公安静模式", isQuietContext: true };
  }
  if (ov === "social") {
    return { mode: "social", reason: "用户手动开启多人克制模式", isQuietContext: false };
  }
  if (ov === "solo") {
    return { mode: "solo", reason: "用户手动开启独处宽松模式", isQuietContext: false };
  }

  if (input.inFormalMeeting) {
    return { mode: "quiet_office", reason: "正在正式开会/通话", isQuietContext: true };
  }
  if (input.inScheduledClass) {
    return { mode: "quiet_office", reason: "课表显示正在上课", isQuietContext: true };
  }
  if (input.placeCategory === "work" || input.placeCategory === "study") {
    return {
      mode: "quiet_office",
      reason: input.placeCategory === "work" ? "当前在办公/工位地点" : "当前在学习/教室/图书馆地点",
      isQuietContext: true,
    };
  }
  if (input.placeLabel && QUIET_PLACE_LABEL_RE.test(input.placeLabel)) {
    return { mode: "quiet_office", reason: `当前在安静地点「${input.placeLabel}」`, isQuietContext: true };
  }

  if (input.groupMode || input.othersPresent || input.cameraOthersPresent || input.shortOtherBurstActive) {
    const why = input.cameraOthersPresent
      ? "桌前摄像头检测到旁人"
      : input.shortOtherBurstActive
        ? "短时间内多次听到近场非本人短句"
        : "检测到身边有旁人说话";
    return { mode: "social", reason: why, isQuietContext: false };
  }

  return { mode: "solo", reason: "独处环境", isQuietContext: false };
}

export const SHORT_OTHER_WINDOW_MS = 45_000;
export const SHORT_OTHER_HOLD_MS = 90_000;
export const SHORT_OTHER_SIM_CEILING = 0.22;
export const SHORT_OTHER_MIN_HITS = 2;

export class ShortOtherSpeakerTracker {
  private hits: number[] = [];
  private activeUntil = 0;

  recordShortNonOwner(params: { ownerSim: number; peakRms: number; farVoiceRms: number; now?: number }): boolean {
    const now = params.now ?? Date.now();
    if (params.peakRms < params.farVoiceRms) return this.isActive(now);
    if (params.ownerSim >= SHORT_OTHER_SIM_CEILING) return this.isActive(now);
    this.hits = this.hits.filter((t) => now - t <= SHORT_OTHER_WINDOW_MS);
    this.hits.push(now);
    if (this.hits.length >= SHORT_OTHER_MIN_HITS) {
      this.activeUntil = Math.max(this.activeUntil, now + SHORT_OTHER_HOLD_MS);
    }
    return this.isActive(now);
  }

  isActive(now = Date.now()): boolean {
    return now < this.activeUntil;
  }

  reset(): void {
    this.hits = [];
    this.activeUntil = 0;
  }
}

const INTRO_NAME_PREFIX_RE = /(?:起名叫?|取名叫?|名字叫?|叫做|叫作|叫它|叫他|叫她|就是|这是|那个|这个|介绍|提起|提到|说到|聊到|演示|展示)\s*$/;
const THIRD_PERSON_AFTER_NAME_RE = /^\s*(?:[，,、]?\s*)?(?:他|她|它)(?:有|会|能|不会|不能|不是|就是|只|正在|其实|好像|挺|蛮|特别|还|不听|听不见|听不懂|认的是|不认)/;
const THIRD_PERSON_MENTION_RE = /(?:给(?:桌宠|助手|软件|它|他)起名叫|它的名字叫|他叫|它叫|我做的(?:桌宠|软件|助手)叫|这就是我(?:做的)?|不会听你的|只认我的声纹|有声纹识别)/;
const DIRECT_CALL_TAIL_RE = /^\s*[，,！!？?\s]*(?:在吗|在不在|来一下|过来|帮我|给我|替我|查一下|看一下|打开|关掉|关闭|开启|启动|记一下|提醒我|停|别动|别闹|退出|静音|听一下|你|您|咱|咱们|陪我|一起|总结|念一下|说一下|今天|明天|现在|怎么|啥|什么|吗|呢|呀|啊|呗|吧)?/;
const VOCATIVE_PREFIX_RE = /^(?:喂|哎|唉|诶|嗨|嘿|哈喽|hello|hi|那个|麻烦|请)?\s*$/i;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function classifyNameCall(params: {
  text: string;
  petName: string;
  rawNameMatched: boolean;
  othersAround?: boolean;
}): NameCallKind {
  if (!params.rawNameMatched) return "none";
  const t = params.text.trim();
  const name = params.petName.trim();
  if (!t) return "none";

  if (THIRD_PERSON_MENTION_RE.test(t)) return "mention_about_pet";

  if (name && name.length >= 2) {
    const m = new RegExp(escapeRe(name), "i").exec(t);
    if (m) {
      const before = t.slice(0, m.index).trim();
      const after = t.slice(m.index + m[0].length).trim();

      if (before && INTRO_NAME_PREFIX_RE.test(before)) {
        return "mention_about_pet";
      }
      if (after && THIRD_PERSON_AFTER_NAME_RE.test(after)) {
        return "mention_about_pet";
      }
      if (params.othersAround && before.length >= 4 && !VOCATIVE_PREFIX_RE.test(before) && after.length >= 3) {
        const hasSecondPersonOrCmd = /(?:你|帮我|给我|替我|打开|关闭|查一下|看一下|记一下|提醒我|陪我|停|静音|在吗)/.test(after);
        if (!hasSecondPersonOrCmd) return "mention_about_pet";
      }
      if (!before || VOCATIVE_PREFIX_RE.test(before) || DIRECT_CALL_TAIL_RE.test(after)) {
        return "direct_call";
      }
    }
  }

  return "direct_call";
}

export interface AmbientGateDecision {
  action: "pass_direct" | "pass_judges" | "silent";
  mode: AmbientVoiceMode;
  reason: string;
  preferQuietReply: boolean;
}

export function evaluateAmbientGate(params: {
  mode: AmbientVoiceMode;
  isOwner: boolean;
  nameCall: NameCallKind;
  addressedAlways?: boolean;
  waitingAnswer?: boolean;
  answerLike?: boolean;
  activeDesktopGuide?: boolean;
  activeGameTeammate?: boolean;
}): AmbientGateDecision {
  if (params.addressedAlways) {
    return { action: "pass_judges", mode: params.mode, reason: "主动按键说话", preferQuietReply: false };
  }

  if (params.mode === "quiet_office") {
    if (!params.isOwner) {
      return { action: "silent", mode: "quiet_office", reason: "办公/上课极静档，旁人说话一律静默", preferQuietReply: true };
    }
    if (params.nameCall === "direct_call") {
      return { action: "pass_direct", mode: "quiet_office", reason: "办公/上课极静档，明确点名直呼", preferQuietReply: true };
    }
    if (params.waitingAnswer && params.answerLike) {
      return { action: "pass_direct", mode: "quiet_office", reason: "办公/上课极静档，回复挂起确认", preferQuietReply: true };
    }
    if (params.activeDesktopGuide) {
      return { action: "pass_judges", mode: "quiet_office", reason: "桌面标注进行中，允许本人语音指挥/秒停", preferQuietReply: true };
    }
    return { action: "silent", mode: "quiet_office", reason: "办公/上课极静档，未直接点名保持静默", preferQuietReply: true };
  }

  if (params.mode === "social") {
    if (params.nameCall === "direct_call") {
      return { action: "pass_direct", mode: "social", reason: "社交场景明确直接呼唤", preferQuietReply: false };
    }
    if (params.nameCall === "mention_about_pet") {
      return { action: "pass_judges", mode: "social", reason: "社交场景下为第三人称聊起桌宠，交保守闸判别（不直达必应）", preferQuietReply: false };
    }
    return { action: "pass_judges", mode: "social", reason: "社交克制档，交保守对象/群聊闸判别", preferQuietReply: false };
  }

  if (params.nameCall === "direct_call") {
    return { action: "pass_direct", mode: "solo", reason: "独处明确呼唤", preferQuietReply: false };
  }
  return { action: "pass_judges", mode: "solo", reason: "独处常规双闸判别", preferQuietReply: false };
}

export const QUIET_OFFICE_SKIP_HINT_COOLDOWN_MS = 15_000;

export function buildQuietOfficeSkipHint(ambReason: string, petName: string): string {
  const name = (petName || "Partita").trim() || "Partita";
  const shortReason = (ambReason || "办公/上课静默")
    .replace(/^用户手动开启/, "")
    .replace(/^当前在/, "")
    .trim()
    .slice(0, 18);
  return `静默模式（${shortReason}），叫「${name}」或按住说话`;
}
