import { spawn } from "node:child_process";

export interface SystemToolSpec {
  id: string;
  name: string;
  aliases: readonly string[];
  target: string;
  confirmAlways?: boolean;
}

export const SYSTEM_TOOLS: readonly SystemToolSpec[] = [
  { id: "control_panel", name: "控制面板", aliases: ["控制面板"], target: "control.exe" },
  { id: "win_settings", name: "系统设置", aliases: ["系统设置", "电脑设置", "windows设置", "win设置"], target: "ms-settings:" },
  { id: "task_manager", name: "任务管理器", aliases: ["任务管理器"], target: "taskmgr.exe" },
  { id: "device_manager", name: "设备管理器", aliases: ["设备管理器"], target: "devmgmt.msc" },
  { id: "network_conn", name: "网络连接", aliases: ["网络连接", "网络适配器", "网络设置", "wifi设置", "无线网络"], target: "ncpa.cpl" },
  { id: "sound_settings", name: "声音设置", aliases: ["声音设置", "音频设备", "扬声器设置", "耳机设置", "音频输出"], target: "mmsys.cpl" },
  { id: "bluetooth", name: "蓝牙设置", aliases: ["蓝牙设置", "蓝牙设备", "蓝牙连接", "连了什么蓝牙", "连了哪些蓝牙", "蓝牙列表"], target: "ms-settings:bluetooth" },
  { id: "display", name: "显示设置", aliases: ["显示设置", "屏幕分辨率"], target: "ms-settings:display" },
  { id: "storage", name: "存储设置", aliases: ["存储设置", "磁盘清理"], target: "ms-settings:storagesense" },
  { id: "apps_uninstall", name: "程序和功能", aliases: ["程序和功能", "卸载程序", "应用卸载"], target: "appwiz.cpl" },
  { id: "calculator", name: "计算器", aliases: ["计算器"], target: "calc.exe" },
  { id: "mspaint", name: "画图", aliases: ["画图工具", "画图"], target: "mspaint.exe" },
  { id: "snipping", name: "截图工具", aliases: ["截图工具"], target: "ms-screenclip:" },
  { id: "explorer", name: "文件资源管理器", aliases: ["文件资源管理器", "资源管理器", "此电脑"], target: "explorer.exe" },
  { id: "regedit", name: "注册表编辑器", aliases: ["注册表编辑器", "注册表"], target: "regedit.exe", confirmAlways: true },
];

export interface PendingSystemToolChoice {
  tool: SystemToolSpec;
  askedAt: number;
}

export const TOOL_CHOICE_TTL_MS = 90_000;

export type SystemToolAction =
  | { kind: "open_now"; tool: SystemToolSpec }
  | { kind: "guide_now"; tool: SystemToolSpec; goal: string }
  | { kind: "ask_choice"; tool: SystemToolSpec }
  | { kind: "cancel_choice"; tool: SystemToolSpec };

const DISQUALIFY_RE = /(?:如果|要是|每当|每次|的时候|规则|场景|室友|同学|朋友|别人|他说|她说|昨天|以前|手机的|手机上)/;

function findMentionedTool(text: string): SystemToolSpec | null {
  const low = text.toLowerCase();
  for (const spec of SYSTEM_TOOLS) {
    for (const a of spec.aliases) {
      if (low.includes(a.toLowerCase())) return spec;
    }
  }
  return null;
}

export function parseSystemToolIntent(
  raw: string,
  pending: PendingSystemToolChoice | null,
  now = Date.now(),
): SystemToolAction | null {
  const t = String(raw || "").trim();
  if (!t || t.length > 36 || DISQUALIFY_RE.test(t)) return null;

  if (pending && now - pending.askedAt <= TOOL_CHOICE_TTL_MS) {
    if (/^(?:不用了?|算了|取消|别开了?|不开了?)[。！!.]?$/.test(t)) {
      return { kind: "cancel_choice", tool: pending.tool };
    }
    if (/(?:标注|指给我看|带我找|教我|画框|一步步)/.test(t) && !/不用标注|别标注/.test(t)) {
      return { kind: "guide_now", tool: pending.tool, goal: `帮我标注一下怎么找${pending.tool.name}` };
    }
    if (/(?:直接(?:打?开|帮我开)|帮我(?:打?开)|打开吧|开吧|你开|直接来|开一下|好的?打开)/.test(t)) {
      return { kind: "open_now", tool: pending.tool };
    }
  }

  const tool = findMentionedTool(t);
  if (!tool) return null;

  if (/(?:怎么(?:找|开|打开|进)|在哪(?:儿|里)?|教我|指给我看|带我找|标注|引导)/.test(t)) {
    return { kind: "guide_now", tool, goal: t };
  }

  if (/(?:直接|帮我|给我|立刻|马上)(?:打开|开一下|启动|调出)/.test(t)) {
    return tool.confirmAlways ? { kind: "ask_choice", tool } : { kind: "open_now", tool };
  }

  if (/(?:我想|我要|想|打算|准备)(?:开|打开|进|找|用|看看?|查(?:一?下)?)(?:一下)?/.test(t) || /^(?:开一下|打开一下|打开|看看|查一下)/.test(t)) {
    return { kind: "ask_choice", tool };
  }

  return null;
}

export function launchWhitelistedSystemTool(tool: SystemToolSpec): { ok: boolean; detail: string } {
  const verified = SYSTEM_TOOLS.find((s) => s.id === tool.id && s.target === tool.target);
  if (!verified) {
    return { ok: false, detail: `工具「${tool.name}」不在系统白名单内，已拒绝执行` };
  }
  try {
    const child = spawn("cmd.exe", ["/c", "start", "", verified.target], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    return { ok: true, detail: `已直接为你打开「${verified.name}」` };
  } catch (e) {
    return { ok: false, detail: `打开「${verified.name}」失败：${e instanceof Error ? e.message : String(e)}` };
  }
}
