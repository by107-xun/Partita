export type GuiExecutorKind =
  | "playwright"
  | "miniskydive_desktop"
  | "miniskydive_phone"
  | "phone_handoff";

export type GuiInteractionMode = "do" | "show";

export interface GuiRouteInput {
  goal: string;
  desktopLocked?: boolean;
  userAway?: boolean;
  miniSkydiveAvailable: boolean;
  playwrightAvailable: boolean;
  hasAdbPhone?: boolean;
}

export interface GuiRouteDecision {
  executor: GuiExecutorKind;
  mode: GuiInteractionMode;
  reason: string;
  fallback?: GuiExecutorKind;
}

export type GuiBlockKind =
  | "uipi_admin"
  | "login_or_captcha"
  | "payment_or_destructive"
  | "locked_or_blank"
  | "paused_need_user"
  | "none";

export interface GuiBlockDiagnosis {
  blocked: boolean;
  kind: GuiBlockKind;
  userHint: string;
}

const SHOW_ONLY_RE = /(?:标给我看|圈出来(?:给我看)?|框出来(?:给我看)?|画出来(?:给我看)?|指给我看|只画不点|别点只画|只标不点|告诉我.{0,8}按钮在哪|帮我指一下.{0,10}在哪|先别点.{0,8}(?:标|画|圈|指))/;
const PHONE_GUI_TARGET_RE = /(?:(?:在|去|用|切到|帮我在|给我去)\s*(?:我的)?手机(?:上|里|屏幕|端)|操作(?:一下)?手机|手机上(?:打开|点|搜|刷|关掉|发))/;
const EXPLICIT_PLAYWRIGHT_RE = /playwright|无头浏览器|后台浏览器|直读网页|抓(?:取)?网页|读(?:一下)?(?:这个|那个)?网页(?:正文|内容)|https?:\/\/[^\s]+/i;
const WEB_READ_OR_QUERY_RE = /(?:网页正文|文章内容|页面正文|读(?:一下|取)?(?:当前)?(?:标签页|网页|页面)|列出(?:所有)?标签页|查一下(?:官网|网站|网页)|填(?:一下)?(?:网页)?表单)/;
const NATIVE_DESKTOP_APP_RE = /(?:微信(?:客户端|窗口|里)?|QQ(?:客户端|窗口|里)?|钉钉|飞书|网易云(?:音乐)?|QQ音乐|B站客户端|哔哩哔哩客户端|任务栏|托盘|桌面图标|资源管理器|此电脑|控制面板|系统设置|弹窗|广告窗|提示框|Word|Excel|PPT|WPS|剪映|OBS|Steam|游戏窗口)/i;
const VISUAL_CLICK_RE = /(?:点一下|点击|双击|右键点|拖拽|拖动|画一个|圈一下|标一下|右上角|左上角|右下角|左下角|屏幕上)/;

export function detectGuiInteractionMode(text: string): GuiInteractionMode {
  return SHOW_ONLY_RE.test(String(text || "").trim()) ? "show" : "do";
}

export function detectPhoneGuiTarget(text: string): boolean {
  return PHONE_GUI_TARGET_RE.test(String(text || "").trim());
}

export function chooseGuiExecutor(input: GuiRouteInput): GuiRouteDecision {
  const goal = String(input.goal || "").trim();
  const mode = detectGuiInteractionMode(goal);
  const wantPhone = detectPhoneGuiTarget(goal);

  if (wantPhone) {
    if (input.miniSkydiveAvailable && input.hasAdbPhone !== false) {
      return {
        executor: "miniskydive_phone",
        mode,
        reason: "明确指向手机端界面操作，切 MiniSkydive Android ADB 通道",
        fallback: "phone_handoff",
      };
    }
    return {
      executor: "phone_handoff",
      mode: "do",
      reason: "请求操控手机界面，但 MiniSkydive 或 ADB 手机通道暂未就绪，转手机端提示用户接手",
    };
  }

  if (mode === "show") {
    if (input.miniSkydiveAvailable && !input.desktopLocked) {
      return {
        executor: "miniskydive_desktop",
        mode: "show",
        reason: "用户要求仅屏幕标注指引（Show 模式），走 MiniSkydive 透明画布且零鼠标接管",
      };
    }
    return {
      executor: "phone_handoff",
      mode: "show",
      reason: input.desktopLocked ? "桌面已锁屏，无法绘制屏幕指引" : "MiniSkydive 视觉标注引擎未就绪",
    };
  }

  const isExplicitPlaywright = EXPLICIT_PLAYWRIGHT_RE.test(goal);
  const isWebRead = WEB_READ_OR_QUERY_RE.test(goal);
  const isNativeDesktop = NATIVE_DESKTOP_APP_RE.test(goal);
  const isVisualClick = VISUAL_CLICK_RE.test(goal);

  if ((isExplicitPlaywright || (isWebRead && !isNativeDesktop)) && input.playwrightAvailable) {
    return {
      executor: "playwright",
      mode: "do",
      reason: "网页直读/URL/DOM 表单任务优先走 Playwright，零抢鼠标且锁屏/无人值守可用",
      ...(input.miniSkydiveAvailable && !input.desktopLocked ? { fallback: "miniskydive_desktop" as const } : {}),
    };
  }

  if (input.desktopLocked) {
    if (input.playwrightAvailable && !isNativeDesktop && /(?:网页|浏览器|网站|搜|查|表单|链接|官网|网课|系统)/i.test(goal)) {
      return {
        executor: "playwright",
        mode: "do",
        reason: "检测到电脑处于锁屏态，网页任务自动路由至后台 Playwright",
      };
    }
    return {
      executor: "phone_handoff",
      mode: "do",
      reason: "电脑处于锁屏/黑屏态，原生桌面视觉点击无法截屏执行，转手机端异步提醒",
    };
  }

  if ((isNativeDesktop || isVisualClick) && input.miniSkydiveAvailable) {
    return {
      executor: "miniskydive_desktop",
      mode: "do",
      reason: isNativeDesktop ? "目标为原生桌面软件/系统窗口，交 MiniSkydive 像素视觉执行" : "明确桌面视觉点击指令，交 MiniSkydive 实时手眼执行",
      ...(input.playwrightAvailable && !isNativeDesktop ? { fallback: "playwright" as const } : {}),
    };
  }

  if (input.userAway && input.playwrightAvailable && !isNativeDesktop) {
    return {
      executor: "playwright",
      mode: "do",
      reason: "用户当前不在电脑前，优先使用后台 Playwright 完成网页操作",
      ...(input.miniSkydiveAvailable ? { fallback: "miniskydive_desktop" as const } : {}),
    };
  }

  if (input.miniSkydiveAvailable) {
    return {
      executor: "miniskydive_desktop",
      mode: "do",
      reason: "常规 GUI 操作交 MiniSkydive 视觉引擎处理",
      ...(input.playwrightAvailable ? { fallback: "playwright" as const } : {}),
    };
  }
  if (input.playwrightAvailable) {
    return {
      executor: "playwright",
      mode: "do",
      reason: "MiniSkydive 未就绪，回落内置 Playwright 浏览器通道",
    };
  }
  return {
    executor: "phone_handoff",
    mode: "do",
    reason: "当前无可用 GUI 自动化通道，转提醒人工接手",
  };
}

export function detectMiniSkydiveBlockReason(outcome: {
  ok?: boolean;
  status?: string;
  paused?: boolean;
  sayText?: string;
  summary?: string;
}): GuiBlockDiagnosis {
  const combined = `${outcome.status || ""} ${outcome.sayText || ""} ${outcome.summary || ""}`.trim();
  if (!combined && outcome.ok) return { blocked: false, kind: "none", userHint: "" };

  if (/uipi|管理员权限|restart as admin|elevation|access denied/i.test(combined)) {
    return {
      blocked: true,
      kind: "uipi_admin",
      userHint: "目标窗口为 Windows 管理员权限（UIPI 拦截），需要你回电脑亲自点一下或以管理员身份运行 MiniSkydive。",
    };
  }
  if (/验证码|扫码|二维码|登录|登陆|密码|人脸|双重验证|2fa|captcha|login|sign in/i.test(combined)) {
    return {
      blocked: true,
      kind: "login_or_captcha",
      userHint: "页面需要登录/扫码/验证码，已安全暂停等待你亲自通过后继续。",
    };
  }
  if (/支付|付款|下单|转账|提交订单|删除|永久删|评分作业|代交|交卷|不可逆/i.test(combined)) {
    return {
      blocked: true,
      kind: "payment_or_destructive",
      userHint: "遇到高危提交/支付/删除确认节点，已按安全红线停下等你确认。",
    };
  }
  if (/黑屏|锁屏|屏幕关闭|blank screen|screen locked|no display/i.test(combined)) {
    return {
      blocked: true,
      kind: "locked_or_blank",
      userHint: "电脑疑似锁屏或息屏导致无法截屏，解锁桌面后即可继续操作。",
    };
  }
  if (outcome.paused || outcome.status === "paused") {
    return {
      blocked: true,
      kind: "paused_need_user",
      userHint: outcome.sayText || outcome.summary || "桌面操作已暂停，需要你确认或接手。",
    };
  }
  return { blocked: false, kind: "none", userHint: "" };
}

export function isShowOnlyOverlayAction(commands: unknown): boolean {
  const lines = Array.isArray(commands)
    ? commands.map((c) => String(c || ""))
    : typeof commands === "string"
      ? commands.split(/\r?\n/)
      : [];
  const nonEmpty = lines.map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  if (!nonEmpty.length) return false;
  return nonEmpty.every((l) => /^(?:pen|marker|circle|ellipse|label|caption|clear|wait|say|done)\b/i.test(l));
}
