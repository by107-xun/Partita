import type { JudgeChat } from "../judge/JudgeChat";
import { FEATURED_INTEGRATIONS, matchIntegrationFromText, type UniversalFlowStepView } from "./haIntegrationFlow";
import type { DeskDisplayMode, DeskThemeMode } from "./deskControl";

export type DeviceToolCallDecision =
  | { tool: "none"; reason: string }
  | { tool: "start_ecosystem_onboarding"; handler: string; reuseCachedInput?: boolean; reason: string }
  | { tool: "submit_onboarding_step"; fieldValue?: string; callbackUrl?: string; qrDone?: boolean; cancel?: boolean; reason: string }
  | { tool: "scan_smart_devices"; reason: string }
  | { tool: "adopt_pending_device"; adopt: boolean; alias?: string; reason: string }
  | {
      tool: "control_desk_screen";
      mode?: DeskDisplayMode;
      theme?: DeskThemeMode;
      pairNew?: boolean;
      queryOnly?: boolean;
      notice?: string | null;
      reason: string;
    }
  | { tool: "ask_ecosystem_brand"; reason: string };

export interface DeviceToolCallContext {
  activeFlow: UniversalFlowStepView | null;
  cachedHandler?: string;
  hasCachedInputForHandler?: boolean;
  hasPendingDiscovery: boolean;
  pendingDiscoveryName?: string;
  deskLive: boolean;
  deskMode: DeskDisplayMode;
  configuredDomains: string[];
  availableHandlers: string[];
  recentContext?: string;
}

const BROAD_DEVICE_CUE_RE = /(?:副屏|平板|便携屏|外接屏|扩展屏|显示器|spacedesk|二维码|扫码|扫一扫|的码|扫完|扫好|扫不过|扫不出|用户代码|user.?code|配对码|授权|中枢|home\s*assistant|\bha\b|涂鸦|tuya|smart\s*life|米家|小米|homekit|aqara|绿米|matter|易来|yeelight|hue|飞利浦|switchbot|esphome|shelly|tapo|kasa|博联|broadlink|mqtt|zigbee|蓝牙|pir|传感器|感应器|人体感应|红外|门磁|网关|智能家居|新设备|接进来|接上|连接|链接|配对|接管|usb|数据线|调试|亮屏|暗屏|熄屏|息屏|屏保|晃眼|刺眼)/i;

const RECENT_DEVICE_CTX_RE = /(?:涂鸦|tuya|米家|home\s*assistant|\bha\b|二维码|扫码|用户代码|副屏|平板|spacedesk|usb|调试|pir|传感器|感应器|新设备|接管|接入|配对)/i;

export function mightNeedDeviceToolCall(text: string, ctx: Pick<DeviceToolCallContext, "activeFlow" | "hasPendingDiscovery" | "recentContext">): boolean {
  const t = text.trim();
  if (!t || t.length > 140) return false;
  if (ctx.activeFlow) return true;
  if (ctx.hasPendingDiscovery && t.length <= 45) return true;
  if (BROAD_DEVICE_CUE_RE.test(t)) return true;
  if (ctx.recentContext && t.length <= 40 && RECENT_DEVICE_CTX_RE.test(ctx.recentContext)) {
    return true;
  }
  return false;
}

const VALID_DESK_MODES = new Set<DeskDisplayMode>(["normal", "dim", "blackout", "hide_panel", "display_off"]);
const VALID_DESK_THEMES = new Set<DeskThemeMode>(["day", "dark"]);

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)?.[1]?.trim();
  const candidate = fenced || trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function validateDeviceToolCall(
  parsed: Record<string, unknown> | null,
  availableHandlers: readonly string[] = [],
): DeviceToolCallDecision {
  if (!parsed) return { tool: "none", reason: "invalid_json" };
  const tool = String(parsed.tool ?? "none").trim();
  const reason = typeof parsed.reason === "string" ? parsed.reason.trim().slice(0, 80) : "";

  if (tool === "none") return { tool: "none", reason };
  if (tool === "scan_smart_devices") return { tool: "scan_smart_devices", reason };
  if (tool === "ask_ecosystem_brand") return { tool: "ask_ecosystem_brand", reason };

  if (tool === "start_ecosystem_onboarding") {
    const rawHandler = String(parsed.handler ?? "").trim();
    const matched = matchIntegrationFromText(rawHandler, availableHandlers);
    const handler = matched?.handler || (
      /^[a-z][a-z0-9_]{1,40}$/.test(rawHandler.toLowerCase())
      && (!availableHandlers.length || availableHandlers.includes(rawHandler.toLowerCase()))
        ? rawHandler.toLowerCase()
        : ""
    );
    if (!handler) return { tool: "ask_ecosystem_brand", reason: reason || "unrecognized_handler" };
    return {
      tool: "start_ecosystem_onboarding",
      handler,
      reuseCachedInput: parsed.reuseCachedInput !== false,
      reason,
    };
  }

  if (tool === "submit_onboarding_step") {
    const fieldValue = typeof parsed.fieldValue === "string" && parsed.fieldValue.trim()
      ? parsed.fieldValue.trim().slice(0, 120)
      : undefined;
    const callbackUrl = typeof parsed.callbackUrl === "string" && /^https?:\/\//i.test(parsed.callbackUrl.trim())
      ? parsed.callbackUrl.trim()
      : undefined;
    const qrDone = parsed.qrDone === true;
    const cancel = parsed.cancel === true;
    if (!fieldValue && !callbackUrl && !qrDone && !cancel) {
      return { tool: "none", reason: "empty_onboarding_step" };
    }
    return {
      tool: "submit_onboarding_step",
      ...(fieldValue ? { fieldValue } : {}),
      ...(callbackUrl ? { callbackUrl } : {}),
      ...(qrDone ? { qrDone: true } : {}),
      ...(cancel ? { cancel: true } : {}),
      reason,
    };
  }

  if (tool === "adopt_pending_device") {
    const adopt = parsed.adopt === true;
    const alias = typeof parsed.alias === "string" && parsed.alias.trim()
      ? parsed.alias.trim().slice(0, 24)
      : undefined;
    return { tool: "adopt_pending_device", adopt, ...(alias ? { alias } : {}), reason };
  }

  if (tool === "control_desk_screen") {
    const modeRaw = typeof parsed.mode === "string" ? parsed.mode.trim() as DeskDisplayMode : undefined;
    const mode = modeRaw && VALID_DESK_MODES.has(modeRaw) ? modeRaw : undefined;
    const themeRaw = typeof parsed.theme === "string" ? parsed.theme.trim() as DeskThemeMode : undefined;
    const theme = themeRaw && VALID_DESK_THEMES.has(themeRaw) ? themeRaw : undefined;
    const pairNew = parsed.pairNew === true;
    const queryOnly = parsed.queryOnly === true;
    const notice = parsed.notice === null
      ? null
      : (typeof parsed.notice === "string" && parsed.notice.trim() ? parsed.notice.trim().slice(0, 80) : undefined);
    if (!mode && !theme && !pairNew && !queryOnly && notice === undefined) {
      return { tool: "none", reason: "empty_desk_cmd" };
    }
    return {
      tool: "control_desk_screen",
      ...(mode ? { mode } : {}),
      ...(theme ? { theme } : {}),
      ...(pairNew ? { pairNew: true } : {}),
      ...(queryOnly ? { queryOnly: true } : {}),
      ...(notice !== undefined ? { notice } : {}),
      reason,
    };
  }

  return { tool: "none", reason: "unknown_tool" };
}

export async function planDeviceToolCall(
  judge: JudgeChat,
  userText: string,
  ctx: DeviceToolCallContext,
): Promise<DeviceToolCallDecision> {
  const featuredBrief = FEATURED_INTEGRATIONS.map((f) => `${f.handler}(${f.name})`).join("、");
  const flowDesc = ctx.activeFlow
    ? `当前正在进行「${ctx.activeFlow.integrationName}」(${ctx.activeFlow.handler}) 接入：stepKind=${ctx.activeFlow.stepKind}，stepId=${ctx.activeFlow.stepId}`
      + (ctx.activeFlow.fields.length ? `，待填字段=[${ctx.activeFlow.fields.map((f) => `${f.name}:${f.label}`).join(", ")}]` : "")
    : `当前无活跃接入流${ctx.cachedHandler ? `（最近使用过生态：${ctx.cachedHandler}${ctx.hasCachedInputForHandler ? "，已缓存非密码字段可直接出码" : ""}）` : ""}`;

  const system = [
    "你是 Partita 桌宠的【设备与智能家居 Tool-Call 路由判断器】。你只输出一个严格 JSON 对象，不要输出任何多余解释。",
    "你的职责：判断主人这句话是否需要立即调用下面 6 个真实设备工具之一；如果只是普通聊天、讨论技术原理、或与当前设备操控无关，必须返回 {\"tool\":\"none\",\"reason\":\"...\"}。",
    "注意：控制已接管的灯/充电站亮度功率（如「屋里太暗」「开灯」「充电站关屏」）以及「以后每当…就…」的自动化建场景，由后续专门规划器处理，这里直接返回 tool=\"none\"，不要抢拦。",
    "",
    "可用工具列表：",
    "1. start_ecosystem_onboarding: {\"tool\":\"start_ecosystem_onboarding\",\"handler\":\"<HA集成名如tuya/xiaomi_home/homekit_controller/matter/yeelight/hue/switchbot/esphome/shelly/mqtt/bluetooth>\",\"reuseCachedInput\":true,\"reason\":\"...\"}",
    "   何时用：主人想接入某个品牌/生态的新设备，或想重新弹出/重发 HA 扫码二维码（如「再推一下 HA 的码」「重新出个涂鸦二维码」「把刚买的绿米门磁接进来」「涂鸦的」「再试试」）。",
    "   ⚠ 严格规则：必须根据当前话、最近对话或最近接入生态来确定 handler；【绝对不要】仅仅因为某个生态（如 xiaomi_home）出现在「已配置生态」里就选它——已配置生态是早就接好的旧生态！若对话和缓存里都看不出是哪个品牌，必须选 ask_ecosystem_brand 而不能瞎猜。",
    "2. submit_onboarding_step: {\"tool\":\"submit_onboarding_step\",\"fieldValue\"?:\"...\",\"callbackUrl\"?:\"https://...\",\"qrDone\"?:true,\"cancel\"?:true,\"reason\":\"...\"}",
    "   何时用：当前存在活跃接入流，主人在提供待填字段值（如用户代码、配对码、局域网 IP，哪怕夹在口语里如「我刚看了是 AaSICT9」）、粘贴回调网址、告知已扫完二维码确认授权、或取消本次接入。",
    "3. scan_smart_devices: {\"tool\":\"scan_smart_devices\",\"reason\":\"...\"}",
    "   何时用：主人想扫描/刷新本机 HA 看看有没有新设备，或想接入一台尚未说明品牌的新硬件（如「把桌边那个新买的感应器接进来」「帮我搜一下新设备」）。",
    "4. adopt_pending_device: {\"tool\":\"adopt_pending_device\",\"adopt\":true|false,\"alias\"?:\"设备别名\",\"reason\":\"...\"}",
    "   何时用：当前有待主人点头的刚发现新设备，主人在同意接管（可带起名）或拒绝忽略。",
    "5. control_desk_screen: {\"tool\":\"control_desk_screen\",\"mode\"?:\"normal\"|\"dim\"|\"blackout\"|\"hide_panel\"|\"display_off\",\"theme\"?:\"day\"|\"dark\",\"pairNew\"?:true,\"queryOnly\"?:true,\"notice\"?:string|null,\"reason\":\"...\"}",
    "   何时用：主人想连接/打开/唤醒/配对桌面副屏（含新平板/新便携屏、插好 USB 续接）、调整副屏亮暗熄屏/主题/置顶提醒、收起面板或断开副屏。",
    "6. none: {\"tool\":\"none\",\"reason\":\"...\"}",
    "   何时用：不是上述设备接入/副屏操作（或属于控已接管灯/插座/建场景规则），放行。",
  ].join("\n");

  const user = [
    `【当前设备实时状态】`,
    `- 接入流：${flowDesc}`,
    `- 待接管新设备：${ctx.hasPendingDiscovery ? `有（${ctx.pendingDiscoveryName || "新设备"}）` : "无"}`,
    `- 桌面副屏：${ctx.deskLive ? `在线（当前模式：${ctx.deskMode}）` : "当前未在线"}`,
    `- 本地 HA 已经接好的旧生态（仅供参考，不是要接入的目标）：${ctx.configuredDomains.join("、") || "无"}`,
    `- 常用 HA 生态 handler 参考：${featuredBrief}`,
    ctx.recentContext ? `\n【最近对话上下文（重点从这里看主人到底在接哪个品牌/设备）】\n${ctx.recentContext.slice(-1400)}` : "",
    `\n【主人刚才说的这句话】\n${userText}`,
    `\n请只输出一行 JSON：`,
  ].filter(Boolean).join("\n");

  try {
    const raw = await judge({ system, user, maxTokens: 180, temperature: 0, json: true });
    return validateDeviceToolCall(extractJsonObject(raw), ctx.availableHandlers);
  } catch (e) {
    console.warn("[设备工具·ToolCall] 判断模型调用失败：", e instanceof Error ? e.message : String(e));
    return { tool: "none", reason: "judge_error" };
  }
}
