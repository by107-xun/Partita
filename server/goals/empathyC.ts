export type EmpathyVoiceEmotionCode =
  | "happy"
  | "sad"
  | "angry"
  | "fearful"
  | "surprised"
  | "disgusted"
  | "neutral";

export interface EmpathyCInput {
  userText: string;
  voiceEmotion?: { code: string; label?: string; ageMs: number } | null;
  hourOfDay: number;
  healthLine?: string;
  ownerDayLine?: string;
  proactive?: boolean;
  isOwner?: boolean;
}

export interface EmpathyCDecision {
  triggered: boolean;
  score: number;
  reasons: string[];
  promptHint: string;
}

const NEGATIVE_VOICE_CODES = new Set(["sad", "angry", "fearful", "disgusted"]);

const COMMAND_ONLY_RE = /^(?:帮我|给我|请|把|打开|关闭|查一下|搜一下|算一下|调高|调低|设置|切换|提醒我|记一下|看看)/;

const UNSPOKEN_FEELING_RE = /(?:说不上来|提不起劲|好空|有点空|算了(?:吧)?|随便吧|没意思|不想动|挺累|好累|累死了|有点累|有点烦|烦死了|烦得很|心情一般|心情不好|不太开心|开心不起来|不知道怎么说|撑不住|绷不住|好崩溃|有点崩溃|压力(?:好|挺)?大|好焦虑|有点慌|叹气|唉|哎\b|emo|难受|委屈|心累)/i;

const DEEP_UNSPOKEN_RE = /(?:说不上来|提不起劲|撑不住|绷不住|好空|心情(?:不好|很差|一般)|不想说话|有点委屈|好心累|心累|好崩溃|算了随便吧)/i;

const FATIGUE_CONTEXT_RE = /(?:睡(?:眠)?(?:不足|偏短|很少|太少)|熬夜|压力(?:偏)?高|心率(?:偏)?高|疲惫|疲劳|低谷|连续.*(?:小时|久坐)|刚忙完)/;

export const EMPATHY_C_COOLDOWN_MS = 4 * 3600_000;

export function evaluateEmpathyC(input: EmpathyCInput): EmpathyCDecision {
  const empty: EmpathyCDecision = { triggered: false, score: 0, reasons: [], promptHint: "" };
  if (input.proactive || input.isOwner === false) return empty;
  const text = (input.userText || "").trim();
  if (!text || text.length > 220) return empty;
  if (COMMAND_ONLY_RE.test(text) && !DEEP_UNSPOKEN_RE.test(text)) return empty;

  let score = 0;
  const reasons: string[] = [];

  const ve = input.voiceEmotion;
  const hasNegVoice = Boolean(
    ve
    && Number.isFinite(ve.ageMs)
    && ve.ageMs >= 0
    && ve.ageMs <= 90_000
    && NEGATIVE_VOICE_CODES.has(ve.code),
  );
  if (hasNegVoice) {
    score += 1.4;
    reasons.push(`语音语气偏${ve!.label || ve!.code}`);
  }

  const hasUnspokenText = UNSPOKEN_FEELING_RE.test(text);
  const hasDeepUnspoken = DEEP_UNSPOKEN_RE.test(text);
  if (hasDeepUnspoken) {
    score += 1.8;
    reasons.push("话里透出没完全说透的疲惫或低落");
  } else if (hasUnspokenText) {
    score += 1.1;
    reasons.push("措辞略带倦意或烦闷");
  }

  const isLateNight = input.hourOfDay >= 23 || input.hourOfDay <= 4;
  if (isLateNight && (hasNegVoice || hasUnspokenText)) {
    score += 0.7;
    reasons.push("此刻已是深夜");
  }

  const fatigueCtx = `${input.healthLine || ""} ${input.ownerDayLine || ""}`;
  if (FATIGUE_CONTEXT_RE.test(fatigueCtx) && (hasNegVoice || hasUnspokenText)) {
    score += 0.7;
    reasons.push("近期作息或身体负荷偏重");
  }

  const triggered = score >= 2.0 || (hasDeepUnspoken && text.length <= 45);
  if (!triggered) return { triggered: false, score, reasons, promptHint: "" };

  const clueText = reasons.join("、");
  const promptHint =
    `【轻柔共情·惊喜C（克制）】从这一刻的线索里（${clueText}）能隐约感到对方心里有点沉、累或没完全说透。` +
    `顺手用极自然的一句平视熟人口吻轻轻接住这份感受（例如顺口点出他其实挺累/挺憋屈的，让他知道你听懂了），` +
    `不讲大道理、不给鸡汤、不连环追问审讯、绝不说「我检测到你情绪/语音」，点到为止，他想展开再听他说。`;

  return { triggered: true, score, reasons, promptHint };
}

let lastTriggeredAtMs = 0;

export function maybeBuildEmpathyCue(
  input: EmpathyCInput,
  nowMs = Date.now(),
  cooldownMs = EMPATHY_C_COOLDOWN_MS,
): EmpathyCDecision {
  if (lastTriggeredAtMs > 0 && nowMs - lastTriggeredAtMs < cooldownMs) {
    return { triggered: false, score: 0, reasons: ["cooldown"], promptHint: "" };
  }
  const decision = evaluateEmpathyC(input);
  if (decision.triggered) {
    lastTriggeredAtMs = nowMs;
  }
  return decision;
}

export function resetEmpathyCCooldown(): void {
  lastTriggeredAtMs = 0;
}
