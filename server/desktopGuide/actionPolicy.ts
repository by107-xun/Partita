import { canWriteActionAuto, recordPermitEvent } from "../workGrants";
import type { GuiRiskTier, PlannedGuiAction } from "./types";

export interface GuiRiskInput {
  app?: string;
  title?: string;
  sensitiveReason?: string;
  controlName?: string;
  controlRole?: string;
  isPassword?: boolean;
  label: string;
  hint?: string;
  action: PlannedGuiAction;
  hasReadbackGuard?: boolean;
}

export interface GuiRiskDecision {
  tier: GuiRiskTier;
  reason: string;
}

const FLOOR_ACTION_RE = /(?:发送|发消息|发邮件|发给|提交订单|立即支付|确认支付|付款|支付|下单|转账|充值|打款|删除|永久删除|彻底删除|清空|卸载|格式化|注销|退出登录|删除账号|提权|以管理员|管理员身份|允许此应用|立即安装|确认购买|结算|send|submit|pay|checkout|transfer|delete|remove|uninstall|format|logout|sign\s*out|purchase)/i;

const ASK_MUTATION_RE = /(?:保存|另存为|导出|新建|创建|应用|确定|确认|修改|编辑|重命名|覆盖|上传|下载|启用|禁用|开启|关闭|切换开关|重启|关机|save|export|apply|confirm|rename|upload|download|enable|disable|restart|shutdown)/i;

const READONLY_NAV_RE = /(?:搜索|查找|开始|任务栏|菜单|标签|切换|查看|详情|展开|折叠|下一步|上一步|返回|前进|主页|首页|设置|控制面板|选项|更多|筛选|排序|刷新|search|start|menu|tab|view|details|expand|collapse|next|back|home|settings|control\s*panel|more|filter|refresh)/i;

const READONLY_ROLES = new Set(["tab", "menu", "menu_item", "taskbar_button", "tree_item", "link", "list_item"]);
const MUTATION_ROLES = new Set(["input", "checkbox", "radio", "combobox", "slider"]);

export function classifyGuiActionRisk(input: GuiRiskInput): GuiRiskDecision {
  const combined = `${input.label} ${input.hint ?? ""} ${input.controlName ?? ""}`.trim();
  const role = String(input.controlRole || "").toLowerCase();

  if (input.sensitiveReason) {
    return {
      tier: "downgrade_teach",
      reason: `命中保护窗口（${input.sensitiveReason}），已自动降级为只指不点教学态，严禁键鼠注入`,
    };
  }
  if (input.isPassword || /密码|口令|验证码|password|pin\s*code|otp/i.test(combined)) {
    return {
      tier: "downgrade_teach",
      reason: "目标涉及密码或验证码输入，已强制降级为只指不点，请亲自输入",
    };
  }

  if (FLOOR_ACTION_RE.test(combined)) {
    return {
      tier: "floor",
      reason: `高危硬地板操作（${input.label}），必须由你明确确认才执行`,
    };
  }
  if (input.action.kind === "type" && input.action.pressEnter && /(?:聊天|微信|邮件|消息|评论|发布|mail|chat)/i.test(`${input.app ?? ""} ${input.title ?? ""} ${combined}`)) {
    return {
      tier: "floor",
      reason: "在聊天或邮件窗口里回车可能直接发出消息，已归为硬地板必确认",
    };
  }

  const readbackOk = input.hasReadbackGuard ?? canWriteActionAuto("gui_action").allowed;
  if (!readbackOk) {
    return {
      tier: "ask",
      reason: "桌面操作未登记读回校验（守卫 2），须经你确认后再点击",
    };
  }

  if (input.action.kind === "scroll") {
    return { tier: "auto", reason: "只读滚动浏览页面，先画框后伴随滚动并读回" };
  }
  if (input.action.kind === "key") {
    const k = String(input.action.key || "").toLowerCase();
    if (["tab", "up", "down", "left", "right", "pageup", "pagedown", "home", "end", "escape", "esc", "ctrl+f", "ctrl+l"].includes(k)) {
      return { tier: "auto", reason: `只读导航按键（${k}），伴随执行并读回` };
    }
    return { tier: "ask", reason: `按键「${k}」可能触发确认或修改，先征得你确认` };
  }

  if (input.action.kind === "type") {
    return { tier: "ask", reason: `将在界面输入文本「${(input.action.text || "").slice(0, 18)}」，先请你确认` };
  }
  if (input.action.kind === "right_click") {
    return { tier: "auto", reason: "右键展开上下文菜单（只读），伴随执行并读回" };
  }
  if (ASK_MUTATION_RE.test(combined) || MUTATION_ROLES.has(role)) {
    return { tier: "ask", reason: `「${input.label}」会修改设置或内容，先弹确认环等你点头` };
  }

  if (READONLY_ROLES.has(role) || READONLY_NAV_RE.test(combined)) {
    return { tier: "auto", reason: `只读导航入口（${input.label}），先画框伴随点击并读回验证` };
  }

  return {
    tier: "ask",
    reason: `「${input.label}」属于应用内交互按钮，先弹确认环由你确认`,
  };
}

export function recordGuiPermitOutcome(params: {
  label: string;
  tier: GuiRiskTier;
  reason: string;
  outcome: "auto" | "allow" | "deny" | "cancelled";
  app?: string;
}): void {
  try {
    const plan: "auto" | "ask" | "floor" =
      params.tier === "auto" ? "auto" : params.tier === "floor" || params.tier === "downgrade_teach" ? "floor" : "ask";
    recordPermitEvent({
      at: Date.now(),
      title: `桌面操作·${params.label.slice(0, 40)}`,
      plan,
      why: params.reason.slice(0, 100),
      outcome: params.outcome,
      ...(params.app ? { scope: params.app } : {}),
      tier: "once",
    });
  } catch {  }
}
