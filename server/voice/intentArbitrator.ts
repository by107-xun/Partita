import { looksLikeNo, looksLikeYes } from "../router/decision";

export type PendingSlotKind = "desktop_guide" | "game_teammate" | "system_tool" | "work_ask";

export interface PendingSlotCandidate {
  kind: PendingSlotKind;
  askedAt: number;
  ttlMs: number;
}

export interface PendingArbitrationResult {
  winner: PendingSlotKind | null;
  polarity: "yes" | "no" | "specific" | null;
  reason: string;
}

const SPECIFIC_DESKTOP_GUIDE_RE = /^(?:点吧|就点这个|点这个|点下去|别点|不要点|取消点击)$/;
const SPECIFIC_SYSTEM_TOOL_RE = /(?:直接打开|帮我直接开|直接开吧|直接启动|标注一下|标出来|指给我看|带我找)/;
const SPECIFIC_WORK_ASK_RE = /^(?:好[的呀]?[，,\s]*)?(?:批复放行|批准放行|放行预案|同意放行|批准执行单?|放行执行单?|驳回预案|驳回执行单?|拒绝放行|先不放行|取消预案)(?:吧|一下)?[。！!]?$/;

export function arbitratePendingReply(params: {
  text: string;
  slots: readonly PendingSlotCandidate[];
  now?: number;
}): PendingArbitrationResult {
  const now = params.now ?? Date.now();
  const t = params.text.trim();
  if (!t || !params.slots.length) return { winner: null, polarity: null, reason: "" };

  const active = params.slots
    .filter((s) => s.askedAt > 0 && now - s.askedAt <= s.ttlMs)
    .sort((a, b) => b.askedAt - a.askedAt);
  if (!active.length) return { winner: null, polarity: null, reason: "" };

  const has = (k: PendingSlotKind) => active.some((s) => s.kind === k);

  if (has("desktop_guide") && SPECIFIC_DESKTOP_GUIDE_RE.test(t)) {
    const isNo = /别点|不要点|取消/.test(t);
    return { winner: "desktop_guide", polarity: isNo ? "no" : "yes", reason: "命中桌面确认环特异口令" };
  }
  if (has("system_tool") && SPECIFIC_SYSTEM_TOOL_RE.test(t)) {
    return { winner: "system_tool", polarity: "specific", reason: "命中系统工具二选一特异口令" };
  }
  if (has("work_ask") && SPECIFIC_WORK_ASK_RE.test(t)) {
    const isNo = /驳回|拒绝|不放行|取消/.test(t);
    return { winner: "work_ask", polarity: isNo ? "no" : "yes", reason: "命中受控执行单特异口令" };
  }

  if (t.length <= 16) {
    if (looksLikeYes(t)) {
      return { winner: active[0].kind, polarity: "yes", reason: `通用肯定按最新挂起时间归属 ${active[0].kind}` };
    }
    if (looksLikeNo(t)) {
      return { winner: active[0].kind, polarity: "no", reason: `通用否定按最新挂起时间归属 ${active[0].kind}` };
    }
  }

  return { winner: null, polarity: null, reason: "" };
}

export type StopTargetKind = "desktop_guide" | "game_teammate" | "work_task" | "none";

const GENERIC_STOP_RE = /^(?:(?:好[的呀]?|行[吧呀]?|那|那就|还是|算了)[，,\s]*){0,2}(?:先)?(?:停|停下|停一下|停止|别动|别干|别弄|别做|别搞|别折腾|停手|算了|取消任务|取消操作|不用弄|不用做|不弄)(?:一下|一会)?(?:吧|了|呀|啊|先)?[！!。~？?]*$/;

export function resolveUrgentStopTarget(params: {
  text: string;
  desktopGuideActive: boolean;
  gameTeammateActive: boolean;
  workTaskRunning: boolean;
}): StopTargetKind {
  const t = params.text.trim();
  if (!GENERIC_STOP_RE.test(t)) return "none";
  if (params.desktopGuideActive) return "desktop_guide";
  if (params.gameTeammateActive) return "game_teammate";
  if (params.workTaskRunning) return "work_task";
  return "none";
}

export type FuzzyToolLane = "brain_tool" | "smart_home" | "none";

const BRAIN_TOOL_PRIORITY_RE = /(?:简报|早间简报|晚间简报|今日简报|体检一下|系统健康|内存占用|卡顿诊断|顺延到下周|顺延下节|推到下周|预案|受控|代办执行|准备提交|准备填表|批复放行|批准放行|放行预案|同意放行|批准执行单?|驳回预案|驳回执行单?|拒绝放行|(?:提前|推迟)\s*\d+\s*分钟|(?:如果|要是).{0,14}(?:下雨|有雨|降温|有课|提前|推迟)|(?:看下|查下|看看|查查).{0,10}(?:课表|日程).{0,10}(?:天气|下雨|待办))/;

const SMART_HOME_LANE_RE = /(?:台灯|桌灯|床头灯|吸顶灯|氛围灯|灯带|开关|插座|插排|充电站|空调|风扇|加湿器|净化器|智能家居|智能设备|米家|涂鸦|新设备|开灯|关灯|熄灯|把灯|调亮|调暗|亮一点|暗一点|调暖|调冷|暖一点|冷一点|色温|亮度|功率|多少瓦|几瓦|哪几个口|充电口|太暗|好暗|有点暗|太黑|看不清|太亮|好亮|刺眼|晃眼|快没电|充一下电|充个电|开快充|准备睡|要睡了|去睡了|人体感应|有人吗|环境光|温度传感器|湿度)/;

export function chooseFuzzyToolLane(text: string): FuzzyToolLane {
  const t = text.trim();
  if (t.length < 2 || t.length > 260) return "none";
  if (BRAIN_TOOL_PRIORITY_RE.test(t)) return "brain_tool";
  if (SMART_HOME_LANE_RE.test(t)) return "smart_home";
  return "none";
}

export const WINDOWS_SYSTEM_TOOL_GUARD_RE = /(?:windows|系统|电脑|本机)(?:的)?(?:设置|控制面板|声音设置|显示设置|网络设置|蓝牙设置|存储设置|电源设置|应用设置)|(?:控制面板|任务管理器|设备管理器|注册表|环境变量|磁盘管理|服务管理器|网络适配器|音量合成器)/i;

export const SCREEN_UI_ELEMENT_GUARD_RE = /(?:按钮|图标|菜单|标签|弹窗|勾选|选项|链接|输入框|文字|报错|点一下|点击|点那个|帮我点|标注|指一下|看看|看一下|瞧瞧|那个|这个|那里|这里有个)/;
