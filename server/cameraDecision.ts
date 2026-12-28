import type { CameraAmbientScene, CameraAmbientTriggerKind } from "../shared/cameraAmbientLogic";

export type CameraAutoMode = "off" | "ask" | "auto";
export type CameraTarget = "pc" | "phone" | "glasses";
export type CameraDecisionAction =
  | "none"
  | "snap_now"
  | "ask_confirm"
  | "reuse_recent"
  | "blocked_privacy"
  | "skip_mode_off"
  | "cooldown"
  | "ambient_surfaced"
  | "ambient_ignored"
  | "ambient_dedup"
  | "ambient_busy";

export interface CameraDecisionInput {
  userText: string;
  recentCtx?: string;
  channel: CameraTarget;
  routerLook?: { arg: string; sure: boolean } | null;
  mode: CameraAutoMode;
  privacyOn: boolean;
  othersPresent?: boolean;
  forceCommand?: boolean;
  lastCameraAt?: number;
  lastDecisionAt?: number;
  now?: number;
}

export interface CameraDecisionResult {
  action: CameraDecisionAction;
  target: CameraTarget;
  confidence: "high" | "medium" | "none";
  goal: string;
  reason: string;
  overrideScreenLook: boolean;
  mandatory?: boolean;
}

export interface CameraDecisionLogEntry {
  id: number;
  at: number;
  channel: CameraTarget;
  target: CameraTarget;
  userSnippet: string;
  goal: string;
  confidence: "high" | "medium" | "none";
  action: CameraDecisionAction;
  reason: string;
  trigger?: CameraAmbientTriggerKind;
  mandatory?: boolean;
}

export const CAMERA_REUSE_MS = 20_000;
export const CAMERA_COOLDOWN_MS = 30_000;

const EXPLICIT_CAMERA_RE = /(摄像头|镜头|拍一张|拍一帧|拍一下|拍一眼|拍张照|拍个照|拍照|再拍|重新拍|用相机|扫一下|照一下|开镜头|给镜头看)/;
const EXPLICIT_MANDATORY_CMD_RE = /(拍一张|拍一帧|拍一下|拍一眼|拍张照|拍个照|拍个照片|拍照|再拍|重新拍|用摄像头|用镜头|开摄像头|开镜头|用相机|给镜头看|(?:立刻|马上|现在|直接|必须)(?:帮我)?(?:看一眼|看一下|拍))/;
const PHYSICAL_WORLD_RE = /(手里|手上|拿着|握着|捧着|举着|面前|眼前|桌子上|桌上的|纸上|黑板|白板|投影幕|招牌|路牌|菜单|说明书|包装[盒袋]?|药盒|药瓶|配料表|保质期|成分表|标签|小票|发票|收据|快递单?|名片|车位|停车位|这[件套身双顶]衣|穿搭|服饰|搭配|表情|神态|发型|气色|脸色|花草|这[朵棵株]花|植物|我(现在)?长|我(今天)?穿|背后|后面乱|屋里|房间里|实物|真物|这个盒|这瓶|这杯|这碗|这盘|这本书|这页纸|纸质|插座|接口|线(该|怎么)插|前面那[块个张])/;
const SCREEN_WORLD_RE = /(屏幕|网页|浏览器|弹窗|报错|终端|代码|编辑器|vscode|ide|窗口|界面|微信里|聊天框|文档里|pdf|表格里|excel|ppt里|这个网站|这个软件|电脑上|截屏|截图)/i;
const DEICTIC_ASK_STRONG_RE = /(帮我?看(一?下|一眼|看)|你看看|看(一?下|一眼)|瞅一眼|认(一?下|出)|读(一?下|出)|翻译(一?下)?|这是(什么|啥)|这[个玩意儿东西]+(是什么|叫啥|怎么用|咋用|什么牌子|多少钱|过期没|能吃吗|能用吗)|上面写(的|了)?(啥|什么)|写的是啥)/;
const DEICTIC_ASK_SOFT_RE = /(看不清|字太小|不知道(这|它)(是|怎么)|记(一?下|住)(这|那个)(纸|牌|车位|号|白板|黑板)|好像过期|配不配|合不合适)/;
const FORCE_RESNAP_RE = /(再(拍|看|瞅)|重新(拍|看)|换了(个|一个|方向|角度)|转过来|现在再看|另[外一]个)/;
const NO_CAPTURE_RE = /(别拍|不用拍|不要拍|关掉摄像头|别开摄像头|别看我|只是说说|随便聊聊)/;

function extractGoal(text: string, fallback?: string): string {
  const clean = text.replace(/\s+/g, " ").trim().slice(0, 48);
  return clean || fallback || "眼前画面";
}

export function decideCameraCapture(input: CameraDecisionInput): CameraDecisionResult {
  const now = input.now ?? Date.now();
  const text = String(input.userText || "").trim();
  const target: CameraTarget = input.channel;
  const none = (reason: string): CameraDecisionResult => ({
    action: "none",
    target,
    confidence: "none",
    goal: "",
    reason,
    overrideScreenLook: false,
  });

  if (!input.forceCommand && (!text || text.length < 2)) return none("空话");
  if (!input.forceCommand && NO_CAPTURE_RE.test(text)) return none("主人明确表示不用拍");

  const hasExplicitCamera = EXPLICIT_CAMERA_RE.test(text);
  const isMandatoryCmd = input.forceCommand === true || (EXPLICIT_MANDATORY_CMD_RE.test(text) && !/截屏|截图/.test(text));
  const hasPhysical = PHYSICAL_WORLD_RE.test(text);
  const hasScreen = SCREEN_WORLD_RE.test(text);
  const hasStrongDeictic = DEICTIC_ASK_STRONG_RE.test(text);
  const hasSoftDeictic = DEICTIC_ASK_SOFT_RE.test(text);
  const recentHadCamera = /(摄像头|手机镜头|拍一帧|手里|桌子上|眼前|说明书|包装)/.test(
    String(input.recentCtx || "").split("\n").slice(-3).join("\n"),
  );

  if (isMandatoryCmd) {
    const goal = extractGoal(text, input.routerLook?.arg || "眼前画面");
    if (input.privacyOn) {
      return {
        action: "blocked_privacy",
        target,
        confidence: "high",
        goal,
        reason: "主人明确下达拍照指令，但隐私模式开着已硬拦截",
        overrideScreenLook: true,
        mandatory: true,
      };
    }
    return {
      action: "snap_now",
      target,
      confidence: "high",
      goal,
      reason: input.forceCommand ? "主人触发无声强制看一眼指令（绕过冷却与复用）" : "主人明确下达看一眼指令，强制立即拍单帧",
      overrideScreenLook: true,
      mandatory: true,
    };
  }

  let confidence: "high" | "medium" | "none" = "none";
  let signalWhy = "";

  if (hasScreen && !hasExplicitCamera && !hasPhysical) {
    return none("命中屏幕/软件线索，交由截屏而非摄像头");
  }

  if (hasExplicitCamera && (hasStrongDeictic || hasPhysical || /拍一张|拍一帧|拍一下|拍一眼|拍张照|再拍|用镜头|用摄像头/.test(text))) {
    confidence = "high";
    signalWhy = "明确要求用镜头看眼前画面";
  } else if (hasPhysical && (hasStrongDeictic || /[？?]|什么|啥|几号|多少|怎么|咋|帮我|看看|查|认|读|记|拍/.test(text))) {
    confidence = "high";
    signalWhy = "命中现实实物/纸面线索且在提问，仅靠文字答不出";
  } else if (hasPhysical && hasSoftDeictic) {
    confidence = "medium";
    signalWhy = "提到现实物品且像看不清/需要确认，先征求再拍";
  } else if (input.channel !== "pc" && hasStrongDeictic && !hasScreen) {
    confidence = "high";
    signalWhy = `${input.channel === "glasses" ? "眼镜" : "手机"}对话里指代眼前画面`;
  } else if (input.channel !== "pc" && hasSoftDeictic && !hasScreen) {
    confidence = "medium";
    signalWhy = `${input.channel === "glasses" ? "眼镜" : "手机"}对话里隐含视觉确认需求`;
  } else if (recentHadCamera && !hasScreen && (hasStrongDeictic || /上面|保质期|多少钱|写着|那行|再看|换个/.test(text))) {
    confidence = hasStrongDeictic || FORCE_RESNAP_RE.test(text) ? "high" : "medium";
    signalWhy = "承接上一轮镜头话题追问细节";
  } else {
    return none("无需现实世界视觉画面");
  }

  const goal = extractGoal(text, input.routerLook?.arg);

  if (input.privacyOn) {
    return {
      action: "blocked_privacy",
      target,
      confidence,
      goal,
      reason: `${signalWhy}，但隐私模式开着已硬拦截`,
      overrideScreenLook: true,
    };
  }

  if (input.mode === "off") {
    return {
      action: "skip_mode_off",
      target,
      confidence,
      goal,
      reason: `${signalWhy}，但自主镜头判断已设为「关闭（仅手动）」`,
      overrideScreenLook: false,
    };
  }

  const lastCam = Number(input.lastCameraAt) || 0;
  if (lastCam > 0 && now - lastCam <= CAMERA_REUSE_MS && !FORCE_RESNAP_RE.test(text)) {
    return {
      action: "reuse_recent",
      target,
      confidence,
      goal,
      reason: `${Math.max(1, Math.round((now - lastCam) / 1000))} 秒前刚拍过一帧且未要求重拍，直接复用上下文`,
      overrideScreenLook: true,
    };
  }

  const lastDec = Number(input.lastDecisionAt) || 0;
  if (confidence === "medium" && lastDec > 0 && now - lastDec < CAMERA_COOLDOWN_MS) {
    return {
      action: "cooldown",
      target,
      confidence,
      goal,
      reason: "刚判断过一次隐式拍照请求，冷却 30 秒内不重复打扰",
      overrideScreenLook: false,
    };
  }

  if (input.mode === "auto" && confidence === "high") {
    if (input.othersPresent) {
      return {
        action: "ask_confirm",
        target,
        confidence,
        goal,
        reason: `${signalWhy}，但检测到旁人在场，自动直拍降级为先确认`,
        overrideScreenLook: true,
      };
    }
    return {
      action: "snap_now",
      target,
      confidence,
      goal,
      reason: `${signalWhy}（眼镜直拍模式·单帧即关灯）`,
      overrideScreenLook: true,
    };
  }

  return {
    action: "ask_confirm",
    target,
    confidence,
    goal,
    reason: input.mode === "ask"
      ? `${signalWhy}（先征求模式，等主人点头再拍）`
      : `${signalWhy}（话没说满，先问一句再拍）`,
    overrideScreenLook: true,
  };
}

const MAX_LOG = 30;
let seq = 0;
let lastDecisionTs = 0;
const decisionLog: CameraDecisionLogEntry[] = [];

export function recordCameraDecision(
  input: Pick<CameraDecisionInput, "userText" | "channel">,
  decision: CameraDecisionResult,
  now = Date.now(),
): CameraDecisionLogEntry | null {
  if (decision.action === "none") return null;
  if (decision.action === "snap_now" || decision.action === "ask_confirm") {
    lastDecisionTs = now;
  }
  const entry: CameraDecisionLogEntry = {
    id: ++seq,
    at: now,
    channel: input.channel,
    target: decision.target,
    userSnippet: String(input.userText || "").trim().slice(0, 40),
    goal: decision.goal,
    confidence: decision.confidence,
    action: decision.action,
    reason: decision.reason,
    ...(decision.mandatory ? { mandatory: true, trigger: "command" as const } : {}),
  };
  decisionLog.unshift(entry);
  if (decisionLog.length > MAX_LOG) decisionLog.length = MAX_LOG;
  return entry;
}

export function recordAmbientDecision(entryInput: {
  channel: CameraTarget;
  snippet: string;
  goal: string;
  action: Extract<CameraDecisionAction, "ambient_surfaced" | "ambient_ignored" | "ambient_dedup" | "ambient_busy" | "blocked_privacy">;
  reason: string;
  trigger: CameraAmbientTriggerKind;
  mandatory?: boolean;
  now?: number;
}): CameraDecisionLogEntry {
  const now = entryInput.now ?? Date.now();
  const entry: CameraDecisionLogEntry = {
    id: ++seq,
    at: now,
    channel: entryInput.channel,
    target: entryInput.channel,
    userSnippet: String(entryInput.snippet || "").trim().slice(0, 48),
    goal: String(entryInput.goal || "").trim().slice(0, 48),
    confidence: entryInput.mandatory ? "high" : "medium",
    action: entryInput.action,
    reason: entryInput.reason,
    trigger: entryInput.trigger,
    ...(entryInput.mandatory ? { mandatory: true } : {}),
  };
  decisionLog.unshift(entry);
  if (decisionLog.length > MAX_LOG) decisionLog.length = MAX_LOG;
  return entry;
}

export interface AmbientSpeechCueResult {
  matched: boolean;
  scene: CameraAmbientScene;
  goal: string;
  why: string;
}

const CLASSROOM_CUE_RE = /(?:看(?:一下|看|清楚)?(?:屏幕|大屏|投影|PPT|课件|幻灯片|黑板|白板|板书|这?张图|下一?张图|这个图|这道题|这题|例题|公式|表格|上面|下面)|如图所示|这道题(?:怎么|咋|选|算|做|解|求)|翻到第.{1,6}页|下[一]?(?:页|张图)(?:PPT|课件)?|把(?:这道题|这题|黑板|板书)记)/i;
const OUTING_CUE_RE = /(?:(?:这|那)(?:朵|棵|株|种|片|盆|只|条|个)?(?:花|草|植物|树|叶子|虫子?|鸟|蘑菇|菌子?|果子|招牌|牌子|标志|菜|东西)(?:叫啥|叫什么|是什么|认识吗|能吃吗|什么品种|干嘛用的)|(?:这|那)(?:个|份)?(?:菜单|配料表|说明牌|铭牌)(?:上写|写着|是什么))/;
const SOCIAL_CUE_RE = /(?:(?:这|那|她|他|对方|你)(?:件|身|套|条)?(?:衣服|穿搭|服饰|搭配|配色|造型|风格|外套|裙子|配饰){1,2}(?:怎么样|好看吗|搭不搭|合不合适|什么风格)|(?:对方|她|他)(?:现在)?(?:表情|神态|脸色|情绪)(?:怎么样|好像|看着|看起来)|(?:看起来|看着)(?:像|好像|有点)?(?:不开心|不太高兴|生气|严肃|紧张|累|疲惫|尴尬|犹豫|开心))/;

export function detectAmbientCameraCue(text: string, sceneHint?: string): AmbientSpeechCueResult {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  const none: AmbientSpeechCueResult = { matched: false, scene: "auto", goal: "", why: "" };
  if (clean.length < 4 || NO_CAPTURE_RE.test(clean)) return none;

  if (CLASSROOM_CUE_RE.test(clean)) {
    return {
      matched: true,
      scene: "classroom",
      goal: clean.slice(0, 48),
      why: sceneHint === "开会" ? "会议发言提到屏幕/图表/页码" : "课堂发言提到 PPT/黑板/题目",
    };
  }
  if (OUTING_CUE_RE.test(clean)) {
    return {
      matched: true,
      scene: "outing",
      goal: clean.slice(0, 48),
      why: "聊天中提到眼前花草/物品/菜单需要识别",
    };
  }
  if (SOCIAL_CUE_RE.test(clean)) {
    return {
      matched: true,
      scene: "social",
      goal: clean.slice(0, 48),
      why: "对话中关注当前穿搭或表情神态线索",
    };
  }
  return none;
}

export function listCameraDecisions(limit = 12): CameraDecisionLogEntry[] {
  return decisionLog.slice(0, Math.max(1, Math.min(MAX_LOG, limit)));
}

export function lastCameraDecisionAt(): number {
  return lastDecisionTs;
}

export function _resetCameraDecisionsForTest(): void {
  decisionLog.length = 0;
  seq = 0;
  lastDecisionTs = 0;
}
