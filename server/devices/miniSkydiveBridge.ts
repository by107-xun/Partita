import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { installMcpServer, mcpServerStates, reloadMcpServers, uninstallMcpServer } from "../mcp/McpRegistry";
import { resolveSlotPlan } from "../modelRouter";
import { dataPath } from "../paths";
import { onPrivacyChange, privacyOn } from "../privacy";
import { importSkillToStore } from "../skills/SkillRegistry";
import {
  detectGuiInteractionMode,
  detectMiniSkydiveBlockReason,
  detectPhoneGuiTarget,
  type GuiBlockDiagnosis,
  type GuiInteractionMode,
} from "../work/guiRouter";
import { detectDesktopLocked } from "./desktopLock";

export const MINISKYDIVE_MCP_ID = "skydive-computer-use";
export const MINISKYDIVE_DSH_SERVER = "skydive";
export const MINISKYDIVE_DEFAULT_PORT = 8790;

export type MiniSkydiveTarget = "auto" | "phone";

export interface MiniSkydiveLinkConfig {
  enabled: boolean;
  installDir: string;
  daemonPort: number;
  target: MiniSkydiveTarget;
  autoStartDaemon: boolean;
}

export interface MiniSkydiveInstallInfo {
  installed: boolean;
  installDir: string;
  mcpCommand: string;
  agentCommand: string;
  configToml: string;
  skillDir: string;
}

export interface MiniSkydiveStatusView {
  enabled: boolean;
  installed: boolean;
  installDir: string;
  mcpCommand: string;
  daemonPort: number;
  target: MiniSkydiveTarget;
  autoStartDaemon: boolean;
  daemonOnline: boolean;
  daemonManagedByPartita: boolean;
  daemonUrl: string;
  daemonModel: string;
  daemonHasToken: boolean;
  mcpConnected: boolean;
  mcpToolCount: number;
  dshInjected: boolean;
}

const DEFAULT_CONFIG: MiniSkydiveLinkConfig = {
  enabled: false,
  installDir: "",
  daemonPort: MINISKYDIVE_DEFAULT_PORT,
  target: "auto",
  autoStartDaemon: true,
};

let configFileOverride: string | null = null;
export function _setMiniSkydiveConfigFileForTest(p: string | null): void {
  configFileOverride = p;
}

function configFilePath(): string {
  return configFileOverride ?? dataPath("miniskydive-link.json");
}

function defaultInstallDir(): string {
  if (process.platform === "win32") {
    const localAppData = (process.env.LOCALAPPDATA || "").trim() || path.join(os.homedir(), "AppData", "Local");
    return path.join(localAppData, "Programs", "MiniSkydive");
  }
  return path.join(os.homedir(), "MiniSkydive");
}

export function loadMiniSkydiveConfig(): MiniSkydiveLinkConfig {
  try {
    const raw = JSON.parse(fs.readFileSync(configFilePath(), "utf8")) as Partial<MiniSkydiveLinkConfig>;
    const port = Number(raw.daemonPort);
    return {
      enabled: raw.enabled === true,
      installDir: typeof raw.installDir === "string" ? raw.installDir.trim() : "",
      daemonPort: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : MINISKYDIVE_DEFAULT_PORT,
      target: raw.target === "phone" ? "phone" : "auto",
      autoStartDaemon: raw.autoStartDaemon !== false,
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveMiniSkydiveConfig(patch: Partial<MiniSkydiveLinkConfig>): MiniSkydiveLinkConfig {
  const cur = loadMiniSkydiveConfig();
  const nextPort = patch.daemonPort !== undefined ? Number(patch.daemonPort) : cur.daemonPort;
  const next: MiniSkydiveLinkConfig = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
    installDir: patch.installDir !== undefined ? String(patch.installDir).trim() : cur.installDir,
    daemonPort: Number.isInteger(nextPort) && nextPort >= 1024 && nextPort <= 65535 ? nextPort : cur.daemonPort,
    target: patch.target === "phone" ? "phone" : patch.target === "auto" ? "auto" : cur.target,
    autoStartDaemon: patch.autoStartDaemon !== undefined ? Boolean(patch.autoStartDaemon) : cur.autoStartDaemon,
  };
  const file = configFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return next;
}

export function detectMiniSkydiveInstall(customDir = ""): MiniSkydiveInstallInfo {
  const dir = (customDir || "").trim() || defaultInstallDir();
  const isWin = process.platform === "win32";
  const binDir = isWin ? path.join(dir, ".venv", "Scripts") : path.join(dir, ".venv", "bin");
  const mcpCommand = path.join(binDir, isWin ? "skydive-agent-mcp.exe" : "skydive-agent-mcp");
  const agentCommand = path.join(binDir, isWin ? "skydive-agent.exe" : "skydive-agent");
  const configToml = path.join(dir, "config.toml");
  const skillDir = path.join(dir, "plugin", "skydive-computer-use", "skills", "skydive-computer-use");
  const installed = fs.existsSync(mcpCommand);
  return {
    installed,
    installDir: dir,
    mcpCommand,
    agentCommand: fs.existsSync(agentCommand) ? agentCommand : "",
    configToml: fs.existsSync(configToml) ? configToml : "",
    skillDir: fs.existsSync(path.join(skillDir, "SKILL.md")) ? skillDir : "",
  };
}

export function miniSkydiveDshMcpSpec(): {
  id: string;
  serverName: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  toolCallTimeoutMs: number;
} | null {
  const cfg = loadMiniSkydiveConfig();
  if (!cfg.enabled) return null;
  const info = detectMiniSkydiveInstall(cfg.installDir);
  if (!info.installed) return null;
  const env: Record<string, string> = {
    SKYDIVE_DAEMON_URL: `http://127.0.0.1:${cfg.daemonPort}`,
  };
  if (cfg.target === "phone") env.SKYDIVE_TARGET = "phone";
  for (const k of ["SystemRoot", "windir", "LOCALAPPDATA", "APPDATA", "USERPROFILE", "TEMP", "TMP", "PATH", "Path"]) {
    const v = process.env[k];
    if (v && !(k in env)) env[k] = v;
  }
  return {
    id: "partita-skydive",
    serverName: MINISKYDIVE_DSH_SERVER,
    command: info.mcpCommand,
    args: [],
    env,
    toolCallTimeoutMs: 5 * 60_000,
  };
}

export function isMiniSkydiveDshEnabled(): boolean {
  return miniSkydiveDshMcpSpec() !== null;
}

let managedDaemon: ChildProcess | null = null;
let managedDaemonPid: number | null = null;

function spawnHiddenWinDaemon(cmd: string, args: string[], cwd: string): Promise<number | null> {
  const quoteArg = (a: string) => (/[\s"]/u.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
  const argLine = args.map(quoteArg).join(" ");
  const script = [
    "$p = Start-Process -FilePath $env:PARTITA_MSD_CMD -ArgumentList $env:PARTITA_MSD_ARGS -WorkingDirectory $env:PARTITA_MSD_CWD -WindowStyle Hidden -PassThru",
    "[Console]::Out.Write($p.Id)",
  ].join("; ");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      {
        windowsHide: true,
        timeout: 15_000,
        env: { ...process.env, PARTITA_MSD_CMD: cmd, PARTITA_MSD_ARGS: argLine, PARTITA_MSD_CWD: cwd },
      },
      (err, stdout, stderr) => {
        const pid = Number(String(stdout).trim());
        if (Number.isInteger(pid) && pid > 0) resolve(pid);
        else reject(new Error((err?.message || String(stderr) || "未拿到隐藏进程号").trim().slice(0, 160)));
      },
    );
  });
}
let activeFastGui: { goal: string; startedAt: number; abort: AbortController } | null = null;
let lastFastGui: { goal: string; atMs: number; active: boolean; ok?: boolean; paused?: boolean; summary?: string } | null = null;
let fastGuiAckStreak = 0;
let lastFastGuiAckAt = 0;

const CONSECUTIVE_ACK_POOL = ["好~", "行", "点啦", "来啦", "嗯好"] as const;
const FRESH_ACK_POOL = ["好，我来点~", "好嘞，这就去", "行，我来弄~"] as const;

export function buildMiniSkydiveVoiceAck(now = Date.now()): string {
  const isConsecutive = lastFastGuiAckAt > 0 && now - lastFastGuiAckAt <= 2 * 60_000;
  const idx = fastGuiAckStreak++;
  lastFastGuiAckAt = now;
  return isConsecutive
    ? CONSECUTIVE_ACK_POOL[idx % CONSECUTIVE_ACK_POOL.length]
    : FRESH_ACK_POOL[idx % FRESH_ACK_POOL.length];
}

export function resetMiniSkydiveAckStateForTest(): void {
  fastGuiAckStreak = 0;
  lastFastGuiAckAt = 0;
}

function daemonBaseUrl(port = loadMiniSkydiveConfig().daemonPort): string {
  return `http://127.0.0.1:${port}`;
}

export function isMiniSkydiveFastGuiRunning(): boolean {
  return activeFastGui !== null;
}

export function activeMiniSkydiveFastGuiGoal(): string {
  return activeFastGui?.goal ?? "";
}

export function recentMiniSkydiveJob(
  now = Date.now(),
  windowMs = 3 * 60_000,
): { active: boolean; goal: string; atMs: number; ok?: boolean; paused?: boolean; summary?: string } | null {
  if (activeFastGui) {
    return { active: true, goal: activeFastGui.goal, atMs: activeFastGui.startedAt };
  }
  if (lastFastGui && now - lastFastGui.atMs <= windowMs) {
    return { ...lastFastGui };
  }
  return null;
}

interface MiniSkydiveWinSettings {
  dialect?: string;
  url?: string;
  model?: string;
  token?: string;
  virtual_cursor?: boolean;
}

function readMiniSkydiveWindowsSettings(): MiniSkydiveWinSettings | null {
  if (process.platform !== "win32") return null;
  const localAppData = (process.env.LOCALAPPDATA || "").trim() || path.join(os.homedir(), "AppData", "Local");
  const file = path.join(localAppData, "MiniSkydive", "settings.json");
  try {
    if (!fs.existsSync(file)) return null;
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as MiniSkydiveWinSettings;
    if (!raw || typeof raw !== "object") return null;
    return raw;
  } catch {
    return null;
  }
}

export async function hydrateMiniSkydiveDaemonConfig(
  port = loadMiniSkydiveConfig().daemonPort,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; source: "existing" | "win_settings" | "partita_slot" | "none"; note: string }> {
  const probe = await probeMiniSkydiveDaemon(port, fetchImpl);
  if (!probe.online) return { ok: false, source: "none", note: "后台引擎未在线" };
  if (probe.hasToken && probe.model && probe.model !== "your-vision-model") {
    return { ok: true, source: "existing", note: `引擎已配置 ${probe.model}` };
  }
  const win = readMiniSkydiveWindowsSettings();
  if (win?.token && win?.url && win?.model) {
    try {
      const r = await fetchImpl(`${daemonBaseUrl(port)}/v1/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dialect: win.dialect || "deepseek",
          url: win.url,
          model: win.model,
          token: win.token,
          virtual_cursor: win.virtual_cursor !== false,
          asr: { mode: "mock" },
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (r.ok) {
        return { ok: true, source: "win_settings", note: `已自动复用本机 MiniSkydive 配置（${win.model}，零抢麦模式）` };
      }
    } catch {  }
  }
  if (!privacyOn()) {
    const sync = await syncPartitaModelToMiniSkydive({ slot: "vision", fetchImpl });
    if (sync.ok) return { ok: true, source: "partita_slot", note: sync.note };
  }
  return { ok: false, source: "none", note: "MiniSkydive 引擎尚未配置模型 API Key" };
}

export async function probeMiniSkydiveDaemon(
  port = loadMiniSkydiveConfig().daemonPort,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 4500,
): Promise<{ online: boolean; url: string; model: string; hasToken: boolean }> {
  const base = daemonBaseUrl(port);
  try {
    const r = await fetchImpl(`${base}/v1/config`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return { online: false, url: "", model: "", hasToken: false };
    const j = (await r.json()) as { url?: unknown; model?: unknown; has_token?: unknown; llm?: { base_url?: unknown; model?: unknown; has_api_key?: unknown } };
    return {
      online: true,
      url: String(j.llm?.base_url ?? j.url ?? ""),
      model: String(j.llm?.model ?? j.model ?? ""),
      hasToken: Boolean(j.llm?.has_api_key ?? j.has_token),
    };
  } catch {
    return { online: false, url: "", model: "", hasToken: false };
  }
}

export async function startMiniSkydiveDaemon(
  cfg = loadMiniSkydiveConfig(),
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; note: string }> {
  let existing = await probeMiniSkydiveDaemon(cfg.daemonPort, fetchImpl);
  if (!existing.online) {
    await new Promise((r) => setTimeout(r, 300));
    existing = await probeMiniSkydiveDaemon(cfg.daemonPort, fetchImpl);
  }
  if (existing.online) {
    const hyd = await hydrateMiniSkydiveDaemonConfig(cfg.daemonPort, fetchImpl);
    return {
      ok: true,
      note: `后台引擎已在 127.0.0.1:${cfg.daemonPort} 运行（${hyd.ok ? hyd.note : "已自动复用"}）`,
    };
  }
  const info = detectMiniSkydiveInstall(cfg.installDir);
  if (!info.agentCommand) {
    return { ok: false, note: `未找到 skydive-agent 可执行文件（目录：${info.installDir}）` };
  }
  const args = [
    "serve",
    ...(info.configToml ? ["--config", info.configToml] : []),
    "--host", "127.0.0.1",
    "--port", String(cfg.daemonPort),
    "--live",
    "--asr-mode", "mock",
    ...(cfg.target === "phone" ? ["--target", "phone"] : []),
  ];
  try {
    if (process.platform === "win32") {
      managedDaemonPid = await spawnHiddenWinDaemon(info.agentCommand, args, info.installDir);
    } else {
      const child = spawn(info.agentCommand, args, {
        cwd: info.installDir,
        windowsHide: true,
        detached: true,
        stdio: "ignore",
      });
      child.unref();
      managedDaemon = child;
      managedDaemonPid = child.pid ?? null;
      child.once("exit", () => {
        if (managedDaemon === child) { managedDaemon = null; managedDaemonPid = null; }
      });
    }
    for (let i = 0; i < 16; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const p = await probeMiniSkydiveDaemon(cfg.daemonPort, fetchImpl);
      if (p.online) {
        const hyd = await hydrateMiniSkydiveDaemonConfig(cfg.daemonPort, fetchImpl);
        return {
          ok: true,
          note: `已静默启动 MiniSkydive 后台引擎（127.0.0.1:${cfg.daemonPort}，无浮条、零抢麦${hyd.ok ? `；${hyd.note}` : ""}）`,
        };
      }
      if (process.platform !== "win32" && !managedDaemon) break;
    }
    return { ok: false, note: "后台引擎启动超时（8 秒内未响应 /v1/config）" };
  } catch (e) {
    return { ok: false, note: `启动后台引擎失败：${e instanceof Error ? e.message : String(e)}` };
  }
}

export function killManagedMiniSkydiveDaemonSync(): void {
  const pid = managedDaemonPid ?? managedDaemon?.pid ?? null;
  managedDaemon = null;
  managedDaemonPid = null;
  if (!pid || pid <= 0) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {  }
}

export async function stopMiniSkydiveDaemon(fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; note: string }> {
  const cfg = loadMiniSkydiveConfig();
  await emergencyStopMiniSkydive(fetchImpl);
  if (managedDaemonPid && process.platform === "win32") {
    const pid = managedDaemonPid;
    managedDaemonPid = null;
    managedDaemon = null;
    await new Promise<void>((resolve) => {
      execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => resolve());
    });
    return { ok: true, note: "已停止由 Partita 托管的 MiniSkydive 后台引擎" };
  }
  if (managedDaemon && !managedDaemon.killed) {
    try { managedDaemon.kill(); } catch {  }
    managedDaemon = null;
    managedDaemonPid = null;
    return { ok: true, note: "已停止由 Partita 托管的 MiniSkydive 后台引擎" };
  }
  const p = await probeMiniSkydiveDaemon(cfg.daemonPort, fetchImpl);
  if (p.online) {
    return { ok: true, note: "已向正在运行的 MiniSkydive 发出急停信号（该进程由外部启动，未强制关闭窗口）" };
  }
  return { ok: true, note: "MiniSkydive 后台引擎当前未运行" };
}

export async function emergencyStopMiniSkydive(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (activeFastGui) {
    lastFastGui = { goal: activeFastGui.goal, atMs: Date.now(), active: false, summary: "用户中断" };
    try { activeFastGui.abort.abort(); } catch {  }
    activeFastGui = null;
  }
  const cfg = loadMiniSkydiveConfig();
  try {
    const r = await fetchImpl(`${daemonBaseUrl(cfg.daemonPort)}/v1/control/stop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: "partita-fast" }),
      signal: AbortSignal.timeout(1500),
    });
    void fetchImpl(`${daemonBaseUrl(cfg.daemonPort)}/v1/control/stop`, {
      method: "POST",
      signal: AbortSignal.timeout(1200),
    }).catch(() => {});
    return r.ok;
  } catch {
    return false;
  }
}

export function bootMiniSkydiveIfEnabled(): void {
  const cfg = loadMiniSkydiveConfig();
  if (!cfg.enabled || !cfg.autoStartDaemon) return;
  const info = detectMiniSkydiveInstall(cfg.installDir);
  if (!info.installed) return;
  const timer = setTimeout(() => {
    void startMiniSkydiveDaemon(cfg).then((res) => {
      console.log(`[MiniSkydive] 启动预热：${res.note}`);
    }).catch(() => {});
  }, 6000);
  timer.unref?.();
}

const L3_HEAVY_TASK_RE = /(?:playwright|写代码|改代码|修bug|重构|编译|部署|终端|脚本|python|node|git|npm|安装|下载安装|写一篇|写个文档|整理文档|总结|分析|调研|论文|查文献|做ppt|做表格|excel|word|pdf|课表|待办|复盘|日报|周报|邮件|邮箱|快递|健康|步数|睡眠|台灯|桌灯|床头灯|吸顶灯|氛围灯|灯带|插座|插排|充电站|空调|风扇|加湿器|净化器|开灯|关灯|熄灯|副屏|智能家居|导出聊天)/i;

const L2_DANGEROUS_RE = /(?:付款|支付|转账|发红包|下单|提交订单|确认购买|删除文件|删掉文件|永久删除|清空回收站|格式化|卸载程序|卸载软件|发钱|改密码)/;

const L2_NARRATIVE_RE = /(?:如果|要是|假如|刚才我|昨天我|上次|朋友|同学|室友|别人|他说|她说|为什么|怎么老是)/;

export function parseMiniSkydiveFastGuiIntent(
  raw: string,
  opts?: { recentGuiActive?: boolean },
): { goal: string; label: string; mode: GuiInteractionMode; target: "desktop" | "phone" } | null {
  const t = String(raw || "").trim();
  if (t.length < 3 || t.length > 220) return null;
  if (L3_HEAVY_TASK_RE.test(t) || L2_DANGEROUS_RE.test(t) || L2_NARRATIVE_RE.test(t)) return null;

  const mode: GuiInteractionMode = detectGuiInteractionMode(t);
  const target: "desktop" | "phone" = detectPhoneGuiTarget(t) ? "phone" : "desktop";

  if (mode === "show") {
    return { goal: t, label: `屏幕标注指引：${t.slice(0, 22)}`, mode: "show", target };
  }

  if (target === "phone" && /(?:点|开|关|搜|滑|滚|翻|刷|输|进|切|退|回|看)/.test(t)) {
    return { goal: t, label: `手机ADB快操：${t.slice(0, 22)}`, mode: "do", target: "phone" };
  }

  if (/(?:(?:用|让)\s*(?:(?:mini\s*)?sky\s*(?:dive|drive)|斯凯戴夫|视觉手眼)|直接(?:动手|点屏幕|操作电脑)帮我)/i.test(t)) {
    return { goal: t, label: `MiniSkydive 快车道：${t.slice(0, 22)}`, mode, target };
  }

  const hasPointerVerb = /(?:帮我|给我|请|现在|把)?(?:点一下|点击|双击|右键点|点(?:那个|这个|开|进|掉|第)|勾选|取消勾选|关掉|关闭|关了|关一下|点掉|叉掉|滑到|滚到|往下滚|往上滚|向下滚|向上滚|往下翻|往上翻|拉到底|回到顶部|点开|点进去|打开|开一下|进入|切到|切换标签|关掉这个标签|新建标签|刷新页面|返回上一页|搜一下|搜索并播放|放一首|搜索|输入)/.test(t);
  const hasUiTarget = /(?:屏幕上|屏幕|屏目|页面上|页面里|页面中|当前页面|这个页面|网页上|网页里|网页中|网页版|官网|入口|浏览器(?:页面|窗口|里|中|上)?|搜索栏|地址栏|右上角|左上角|右下角|左下角|中间|按钮|链接|任务栏|图标|第[一二三四五六七八九十\d]+[个条项]|弹窗|广告|提示框|窗口里的|窗口|界面|客户端|直播间|直播|投稿|评论|弹幕|首页|推荐|频道|菜单|选项|列表|卡片|标签页|下一页|上一页|一页|到底|顶部|输入框|搜索框|确定|确认|取消|关闭|播放|暂停|全屏|微信里|QQ里|网易云|B站|哔哩哔哩|抖音|小红书|知乎|淘宝|京东|飞书|钉钉|歌|视频)/i.test(t);
  const pureBareOpen = /^(?:请|麻烦)?(?:帮我|给我)?(?:直接)?(?:打开|启动|开一下)(?:一下)?\s*(?:微信|QQ|浏览器|Chrome|Edge|网易云(?:音乐)?|QQ音乐|B站|哔哩哔哩|抖音|小红书|知乎|淘宝|京东|飞书|钉钉|高德)[。！!吧呀]*$/i.test(t);
  if (hasPointerVerb && hasUiTarget && !pureBareOpen) {
    return { goal: t, label: `桌面视觉快操：${t.slice(0, 22)}`, mode, target };
  }

  const hasInAppPrefix = /^(?:请|麻烦|现在|先|呃[，,\s]*)?(?:帮我|给我)?(?:打开|去|在|切到)(?:一下)?(?:一个|这个|那个)?(?:微信|QQ|浏览器|谷歌浏览器|Chrome|Edge|网易云(?:音乐)?|QQ音乐|B站|哔哩哔哩|抖音|小红书|知乎|淘宝|京东|飞书|钉钉|高德)(?:里|里面|中|上|后)?[，,\s]*(?:然后|再|并|顺便|帮我|去)?(?:搜|找|查|点|看|放|播放|打开|进入|切换|输入)/i.test(t);
  if (hasInAppPrefix) {
    return { goal: t, label: `应用内多步快操：${t.slice(0, 22)}`, mode, target };
  }

  if (opts?.recentGuiActive) {
    if (/^(?:呃|嗯|那|再|然后|现在|先)?[，,\s]*(?:帮我|给我|请)?(?:搜索|搜一下|搜|输入|点一下|点击|点开|点|选|打开|开一下|关掉|关闭|关了|关一下|往下翻|往上翻|刷新|返回|继续|接着|依次)/.test(t)) {
      return { goal: t, label: `桌面连续快操：${t.slice(0, 22)}`, mode, target };
    }
    if (t.length <= 24 && /^(?:呃|嗯|那)?[，,\s]*(?:(?:那个|这个)?(?:第[一二三四五六七八九十\d]+[个条项页章题]|最(?:上面|下面|左边|右边|新)(?:那|这)?[个条]|(?:未完成|已完成|上面|下面|左边|右边)(?:的)?(?:那|这)?[个条])[^，。！？]{0,14})[。！!吧呀啊呢了]*$/.test(t)) {
      return { goal: `点击页面上的「${t.replace(/^[呃嗯那，,\s]+|[。！!吧呀啊呢了]+$/g, "")}」`, label: `桌面连续点选：${t.slice(0, 20)}`, mode, target };
    }
    if (t.length <= 24 && /^(?:呃|嗯|那|就)?[，,\s]*(?:(?:左上角|右上角|左下角|右下角|左边|右边|上面|下面|中间|顶部|底部)(?:的)?(?:那个|这个)?[^，。！？]{1,14})[。！!吧呀啊呢了]*$/.test(t)) {
      return { goal: `点击页面上的「${t.replace(/^[呃嗯那就，,\s]+|[。！!吧呀啊呢了]+$/g, "")}」`, label: `桌面连续点选：${t.slice(0, 20)}`, mode, target };
    }
  }

  return null;
}

export interface MiniSkydiveStreamStepEvent {
  type: string;
  text: string;
  uipiBlocked?: boolean;
}

export interface MiniSkydiveFastGuiDoneInfo {
  ok: boolean;
  status?: string;
  paused?: boolean;
  aborted?: boolean;
  sayText?: string;
  stepsCount?: number;
  summary: string;
  elapsedMs: number;
  block?: GuiBlockDiagnosis;
  snapshotPath?: string;
}

export interface MiniSkydiveFastGuiDispatchResult {
  ok: boolean;
  started: boolean;
  locked?: boolean;
  note: string;
}

export function buildMiniSkydiveDispatchPayload(params: {
  goal: string;
  contextHint?: string;
  prevGoal?: string;
  mode?: GuiInteractionMode;
}): string {
  const lines = [String(params.goal || "").trim()];
  const meta: string[] = [];
  if (params.contextHint?.trim()) meta.push(`Window: ${params.contextHint.trim().slice(0, 96)}`);
  if (params.prevGoal && params.prevGoal !== params.goal) {
    meta.push(`Correction/follow-up after previous goal: "${params.prevGoal.slice(0, 72)}"`);
  }
  if (params.mode === "show") {
    meta.push("SHOW-ONLY MODE: highlight/annotate on the transparent overlay using pen/marker/circle/label/caption + say + done; DO NOT click, type, or steal mouse focus.");
  }
  if (meta.length) {
    lines.push(`[${meta.join(" | ")}]`);
  }
  return lines.join("\n");
}

export function formatMiniSkydiveStreamEvent(raw: Record<string, unknown>): MiniSkydiveStreamStepEvent | null {
  const type = String(raw.type ?? raw.event ?? "").trim().toLowerCase();
  const data = (raw.data && typeof raw.data === "object" ? raw.data : raw) as Record<string, unknown>;
  if (!type || type === "hello" || type === "pong" || type === "frame") return null;
  if (type === "say") {
    const txt = cleanMiniSkydiveSayText(String(data.text ?? data.message ?? ""));
    return txt ? { type, text: txt.slice(0, 80) } : null;
  }
  if (type === "action" || type === "fast_action" || type === "action_result") {
    const verb = String(data.verb ?? data.action ?? "").trim();
    const err = String(data.error ?? "").trim();
    const uipi = /uipi|管理员|access denied|elevation/i.test(err);
    if (uipi) {
      return { type: "uipi_error", text: "⚠ 目标窗口需要管理员权限（UIPI 拦截），请人工点一下", uipiBlocked: true };
    }
    if (verb && verb !== "noop") {
      return { type, text: `视觉动作：${verb}${data.detail ? ` ${String(data.detail).slice(0, 32)}` : ""}` };
    }
    return null;
  }
  if (type === "error") {
    const msg = String(data.message ?? data.error ?? "").trim();
    if (!msg) return null;
    const uipi = /uipi|管理员|access denied|elevation/i.test(msg);
    return { type, text: msg.slice(0, 80), ...(uipi ? { uipiBlocked: true } : {}) };
  }
  return null;
}

export async function fetchMiniSkydiveLiveScreenshot(
  port = loadMiniSkydiveConfig().daemonPort,
  fetchImpl: typeof fetch = fetch,
): Promise<Buffer | null> {
  try {
    const r = await fetchImpl(`${daemonBaseUrl(port)}/v1/device/screenshot.jpg`, {
      signal: AbortSignal.timeout(3500),
    });
    if (!r.ok) return null;
    const ab = await r.arrayBuffer();
    return ab.byteLength > 256 ? Buffer.from(ab) : null;
  } catch {
    return null;
  }
}

async function saveMiniSkydiveBlockSnapshot(
  kind: GuiBlockDiagnosis["kind"],
  port: number,
  fetchImpl: typeof fetch,
): Promise<string | undefined> {
  try {
    const buf = await fetchMiniSkydiveLiveScreenshot(port, fetchImpl);
    if (!buf) return undefined;
    const dir = dataPath("skydive-blocks");
    await fs.promises.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${Date.now()}-${kind}.jpg`);
    await fs.promises.writeFile(file, buf);
    const entries = (await fs.promises.readdir(dir))
      .filter((f) => f.endsWith(".jpg"))
      .sort();
    if (entries.length > 20) {
      await Promise.all(
        entries.slice(0, entries.length - 20).map((f) => fs.promises.rm(path.join(dir, f), { force: true }).catch(() => {})),
      );
    }
    return file;
  } catch {
    return undefined;
  }
}

export async function setMiniSkydiveDeviceTarget(
  target: "auto" | "windows" | "android",
  port = loadMiniSkydiveConfig().daemonPort,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const r = await fetchImpl(`${daemonBaseUrl(port)}/v1/device`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_target: target }),
      signal: AbortSignal.timeout(3500),
    });
    return r.ok;
  } catch {
    return false;
  }
}

export interface MiniSkydiveOutcomeReport {
  ok: boolean;
  paused: boolean;
  statusLabel: string;
  stepText: string;
  factKind: "work_done" | "work_failed";
  factWhat: string;
  shouldSpeak: boolean;
  spokenLine: string;
  emotion: "happy" | "neutral";
}

export function trimAtSentenceBoundary(text: string, maxChars: number): string {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean || clean.length <= maxChars) return clean;
  const slice = clean.slice(0, maxChars);
  const minCut = Math.floor(maxChars * 0.45);
  let cut = -1;
  for (let i = slice.length - 1; i >= minCut; i--) {
    if ("。！？!?；;".includes(slice[i])) {
      cut = i + 1;
      break;
    }
  }
  if (cut > 0) return slice.slice(0, cut).trim();
  return `${slice.slice(0, Math.max(1, maxChars - 1)).trim()}…`;
}

export function buildMiniSkydiveOutcomeReport(
  goal: string,
  done: MiniSkydiveFastGuiDoneInfo,
): MiniSkydiveOutcomeReport | null {
  if (done.aborted) return null;
  const paused = Boolean(
    done.paused
    || done.block?.blocked
    || (!done.ok && /paused/i.test(String(done.status || ""))),
  );
  const ok = Boolean(done.ok && !paused);
  const sec = (done.elapsedMs / 1000).toFixed(1);
  const stepTag = done.stepsCount ? `${done.stepsCount}步·` : "";
  const statusLabel = ok
    ? `MiniSkydive 已完成（${stepTag}${sec}s）`
    : paused
      ? `MiniSkydive 已暂停（${stepTag}${sec}s）`
      : `MiniSkydive 提示（${sec}s）`;
  const detail = ok
    ? (done.sayText || done.summary || "桌面操作已完成").trim()
    : (done.sayText || done.block?.userHint || done.summary || "操作已暂停，需要你确认或接手").trim();
  const goalShort = String(goal || "").trim().slice(0, 48);
  const stepText = `${statusLabel}：${detail.slice(0, 56)}`;
  const factKind: "work_done" | "work_failed" = ok ? "work_done" : "work_failed";
  const factWhat = ok
    ? `视觉操作已完成（${goalShort}）：${trimAtSentenceBoundary(detail, 80)}`
    : `视觉操作已暂停/未完成（${goalShort}）：${trimAtSentenceBoundary(detail, 120)}`;
  const shouldSpeak = !ok || Boolean(done.sayText?.trim()) || (done.stepsCount ?? 0) >= 5 || done.elapsedMs >= 18_000;
  let spokenLine = "";
  if (shouldSpeak) {
    const body = trimAtSentenceBoundary(detail, 150);
    if (!ok && !/(?:停下|暂停|没能|不能|无法|失败|拒绝|需要你|拦截|锁屏|登录|验证码|接手|接管|照做)/.test(body)) {
      spokenLine = trimAtSentenceBoundary(`刚才的操作停下了：${body}`, 155);
    } else {
      spokenLine = body;
    }
  }
  return {
    ok,
    paused,
    statusLabel,
    stepText,
    factKind,
    factWhat,
    shouldSpeak,
    spokenLine,
    emotion: ok ? "happy" : "neutral",
  };
}

export function buildMiniSkydivePhoneHandoffText(
  goal: string,
  done: MiniSkydiveFastGuiDoneInfo,
): { title: string; body: string } | null {
  const diag = done.block ?? detectMiniSkydiveBlockReason(done);
  if (!diag.blocked) return null;
  const titleMap: Record<GuiBlockDiagnosis["kind"], string> = {
    uipi_admin: "⚠ 电脑管理员窗口拦截",
    login_or_captcha: "🔐 需要你扫码或过验证码",
    payment_or_destructive: "🛡 高危操作等你确认",
    locked_or_blank: "🔒 电脑已锁屏无法点击",
    paused_need_user: "⏸ 视觉操作暂停待接手",
    none: "视觉操作提醒",
  };
  return {
    title: titleMap[diag.kind],
    body: `执行「${goal.slice(0, 32)}」时停下：${diag.userHint.slice(0, 120)}`,
  };
}

const TECHNICAL_REFLECTION_ERR_RE = /invalid reflection json|expecting property name|jsondecodeerror|unterminated string/i;

function sanitizeMiniSkydivePlanText(raw: string): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (TECHNICAL_REFLECTION_ERR_RE.test(s)) {
    return "刚才视觉模型返回格式出了点小岔子，先停下来了，你可以换个说法再让我试一次。";
  }
  return s;
}

function cleanMiniSkydiveSayText(raw: string): string {
  let s = String(raw || "").trim();
  const plusDoneIdx = s.search(/["”]\s*\+\s*done\b/i);
  if (plusDoneIdx > 0) s = s.slice(0, plusDoneIdx).trim();
  return s.replace(/^["“]+|["”]+$/g, "").trim();
}

export function extractMiniSkydiveRunOutcome(j: Record<string, unknown>): {
  ok: boolean;
  status: string;
  paused: boolean;
  sayText: string;
  stepsCount: number;
  summary: string;
} {
  const status = String(j.status ?? "").trim().toLowerCase() || "completed";
  const steps = Array.isArray(j.steps) ? j.steps : [];
  let lastSay = "";
  let lastDone = "";

  for (const st of steps) {
    if (!st || typeof st !== "object") continue;
    const actions = Array.isArray((st as Record<string, unknown>).actions)
      ? ((st as Record<string, unknown>).actions as unknown[])
      : [];
    for (const act of actions) {
      if (!act || typeof act !== "object") continue;
      const rec = act as Record<string, unknown>;
      const cmd = (rec.command && typeof rec.command === "object" ? rec.command : rec) as Record<string, unknown>;
      const verb = String(cmd.verb ?? rec.verb ?? "").toLowerCase();
      const args = (cmd.args && typeof cmd.args === "object" ? cmd.args : rec.args) as Record<string, unknown> | undefined;
      const txt = typeof args?.text === "string" ? args.text.trim() : "";
      if (verb === "say" && txt) lastSay = cleanMiniSkydiveSayText(txt);
      else if (verb === "done" && txt) lastDone = cleanMiniSkydiveSayText(txt);
    }
  }

  const refl = j.last_reflection && typeof j.last_reflection === "object"
    ? (j.last_reflection as Record<string, unknown>)
    : null;
  const reflCompleted = typeof refl?.task_completed === "boolean" ? refl.task_completed : undefined;
  const reflPlan = sanitizeMiniSkydivePlanText(typeof refl?.next_action_plan === "string" ? refl.next_action_plan.trim() : "");

  const directText = cleanMiniSkydiveSayText(
    String(j.final_text ?? j.reply ?? j.summary ?? j.message ?? "").trim(),
  );
  const sayText = (lastSay || directText).slice(0, 240);
  const paused = status === "paused" || reflCompleted === false;
  const ok = !paused && (status === "completed" || status === "done" || (reflCompleted === true && status !== "stopped" && status !== "error"));

  let summary = sayText || lastDone || "";
  if (!summary && paused && reflPlan) {
    summary = reflPlan.slice(0, 140);
  }
  if (!summary) {
    summary = ok ? "桌面操作已完成" : paused ? "操作已暂停，需要你确认或接手" : `状态：${status}`;
  }

  return {
    ok,
    status,
    paused,
    sayText,
    stepsCount: steps.length,
    summary: summary.slice(0, 180),
  };
}

export async function dispatchMiniSkydiveFastGui(params: {
  goal: string;
  contextHint?: string;
  mode?: GuiInteractionMode;
  targetOverride?: "desktop" | "phone";
  useStream?: boolean;
  desktopLockedOverride?: boolean;
  skipLockCheck?: boolean;
  onStep?: (ev: MiniSkydiveStreamStepEvent) => void;
  onDone?: (res: MiniSkydiveFastGuiDoneInfo) => void;
  fetchImpl?: typeof fetch;
}): Promise<MiniSkydiveFastGuiDispatchResult> {
  const fetchImpl = params.fetchImpl ?? fetch;
  if (privacyOn()) {
    return { ok: false, started: false, note: "当前处于隐私模式，已禁止视觉操控屏幕" };
  }
  const cfg = loadMiniSkydiveConfig();
  if (!cfg.enabled) {
    return { ok: false, started: false, note: "MiniSkydive 深度联动未开启" };
  }

  const isPhoneTarget = params.targetOverride === "phone" || cfg.target === "phone";
  if (!isPhoneTarget && !params.skipLockCheck) {
    const isLocked = params.desktopLockedOverride !== undefined
      ? params.desktopLockedOverride
      : (fetchImpl === fetch ? (await detectDesktopLocked()).locked : false);
    if (isLocked) {
      return {
        ok: false,
        started: false,
        locked: true,
        note: "检测到电脑处于锁屏状态，无法截屏点击桌面窗口",
      };
    }
  }

  let probe = await probeMiniSkydiveDaemon(cfg.daemonPort, fetchImpl);
  if (!probe.online && cfg.autoStartDaemon) {
    const st = await startMiniSkydiveDaemon(cfg, fetchImpl);
    if (!st.ok) return { ok: false, started: false, note: st.note };
    probe = await probeMiniSkydiveDaemon(cfg.daemonPort, fetchImpl);
  }
  if (!probe.online) {
    return { ok: false, started: false, note: `MiniSkydive 后台引擎（127.0.0.1:${cfg.daemonPort}）未在线` };
  }
  if (!probe.hasToken || probe.model === "your-vision-model") {
    const hyd = await hydrateMiniSkydiveDaemonConfig(cfg.daemonPort, fetchImpl);
    if (!hyd.ok) {
      return { ok: false, started: false, note: hyd.note };
    }
  }

  const wantPhoneTarget = params.targetOverride === "phone" && cfg.target !== "phone";
  if (wantPhoneTarget) {
    const switched = await setMiniSkydiveDeviceTarget("android", cfg.daemonPort, fetchImpl);
    if (!switched) {
      return { ok: false, started: false, note: "切换到安卓手机 ADB 视觉操控失败，请确认手机已连上 USB/无线 ADB" };
    }
  }

  const prevGoalSnapshot = activeFastGui?.goal || (lastFastGui && Date.now() - lastFastGui.atMs <= 90_000 ? lastFastGui.goal : "");
  if (activeFastGui) {
    try { activeFastGui.abort.abort(); } catch {  }
    activeFastGui = null;
    try {
      await fetchImpl(`${daemonBaseUrl(cfg.daemonPort)}/v1/control/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: "partita-fast" }),
        signal: AbortSignal.timeout(600),
      });
    } catch {  }
  }

  const abort = new AbortController();
  const startedAt = Date.now();
  const job = { goal: params.goal, startedAt, abort };
  activeFastGui = job;
  lastFastGui = { goal: params.goal, atMs: startedAt, active: true };

  const textPayload = buildMiniSkydiveDispatchPayload({
    goal: params.goal,
    contextHint: params.contextHint,
    prevGoal: prevGoalSnapshot,
    mode: params.mode,
  });
  const timeoutTimer = setTimeout(() => {
    try { abort.abort(); } catch {  }
  }, 180_000);
  timeoutTimer.unref?.();

  let streamWs: WebSocket | null = null;
  let sawUipiInStream = false;
  const closeStream = () => {
    if (!streamWs) return;
    try { streamWs.close(); } catch {  }
    streamWs = null;
  };
  if (params.onStep && params.useStream !== false && fetchImpl === fetch) {
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${cfg.daemonPort}/v1/stream?session_id=partita-fast`);
      streamWs = ws;
      ws.on("message", (buf) => {
        try {
          const parsed = JSON.parse(String(buf)) as Record<string, unknown>;
          const ev = formatMiniSkydiveStreamEvent(parsed);
          if (ev) {
            if (ev.uipiBlocked) sawUipiInStream = true;
            params.onStep?.(ev);
          }
        } catch {  }
      });
      ws.on("error", () => {  });
    } catch {  }
  }

  const restoreTargetIfNeeded = () => {
    if (!wantPhoneTarget) return;
    void setMiniSkydiveDeviceTarget("auto", cfg.daemonPort, fetchImpl).catch(() => {});
  };

  void fetchImpl(`${daemonBaseUrl(cfg.daemonPort)}/v1/input/text`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: textPayload,
      wait: true,
      session_id: "partita-fast",
    }),
    signal: abort.signal,
  })
    .then(async (r) => {
      clearTimeout(timeoutTimer);
      closeStream();
      restoreTargetIfNeeded();
      if (activeFastGui === job) activeFastGui = null;
      const elapsedMs = Date.now() - startedAt;
      if (!r.ok) {
        lastFastGui = { goal: params.goal, atMs: Date.now(), active: false, ok: false, paused: false, summary: `HTTP ${r.status}` };
        params.onDone?.({ ok: false, status: `http_${r.status}`, summary: `MiniSkydive 返回 HTTP ${r.status}`, elapsedMs });
        return;
      }
      let outcome = { ok: true, status: "completed", paused: false, sayText: "", stepsCount: 0, summary: "桌面操作已完成" };
      try {
        const j = (await r.json()) as Record<string, unknown>;
        outcome = extractMiniSkydiveRunOutcome(j);
      } catch {  }
      if (sawUipiInStream && !outcome.sayText) {
        outcome.ok = false;
        outcome.paused = true;
        outcome.summary = "目标窗口为管理员权限（UIPI 拦截），需要人工接管";
      }
      const block = detectMiniSkydiveBlockReason(outcome);
      const snapshotPath = block.blocked && fetchImpl === fetch
        ? await saveMiniSkydiveBlockSnapshot(block.kind, cfg.daemonPort, fetchImpl)
        : undefined;
      lastFastGui = { goal: params.goal, atMs: Date.now(), active: false, ok: outcome.ok, paused: outcome.paused || block.blocked, summary: outcome.summary };
      params.onDone?.({
        ok: outcome.ok,
        status: outcome.status,
        paused: outcome.paused,
        ...(outcome.sayText ? { sayText: outcome.sayText } : {}),
        stepsCount: outcome.stepsCount,
        summary: outcome.summary,
        elapsedMs,
        ...(block.blocked ? { block } : {}),
        ...(snapshotPath ? { snapshotPath } : {}),
      });
    })
    .catch((e) => {
      clearTimeout(timeoutTimer);
      closeStream();
      restoreTargetIfNeeded();
      if (activeFastGui === job) activeFastGui = null;
      const elapsedMs = Date.now() - startedAt;
      const aborted = abort.signal.aborted;
      const summary = aborted ? "已中止桌面操作" : `执行异常：${e instanceof Error ? e.message : String(e)}`;
      lastFastGui = { goal: params.goal, atMs: Date.now(), active: false, ok: false, paused: false, summary };
      params.onDone?.({
        ok: false,
        aborted,
        summary,
        elapsedMs,
      });
    });

  const modeTag = params.mode === "show" ? "·仅标注指引" : wantPhoneTarget ? "·手机ADB" : "";
  return {
    ok: true,
    started: true,
    note: `已直连本机 MiniSkydive（${probe.model || "vision"}${modeTag}）开始执行「${params.goal.slice(0, 36)}」`,
  };
}

export async function syncPartitaModelToMiniSkydive(
  opts?: { slot?: "vision" | "chat"; fetchImpl?: typeof fetch },
): Promise<{ ok: boolean; note: string }> {
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const cfg = loadMiniSkydiveConfig();
  const probe = await probeMiniSkydiveDaemon(cfg.daemonPort, fetchImpl);
  if (!probe.online) {
    return { ok: false, note: "MiniSkydive 后台引擎未在线，请先点「静默启动后台引擎」或打开 MiniSkydive" };
  }
  const wantSlot = opts?.slot ?? "vision";
  let target = resolveSlotPlan(wantSlot).primary;
  if (target.mode !== "cloud" || !target.apiKey || !target.baseUrl) {
    const alt = resolveSlotPlan(wantSlot === "vision" ? "chat" : "vision").primary;
    if (alt.mode === "cloud" && alt.apiKey && alt.baseUrl) target = alt;
  }
  if (target.mode !== "cloud" || !target.apiKey || !target.baseUrl) {
    return { ok: false, note: "Partita 当前视觉/聊天槽位未配置云端 API Key，无法同步" };
  }
  try {
    const r = await fetchImpl(`${daemonBaseUrl(cfg.daemonPort)}/v1/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        dialect: "deepseek",
        url: target.baseUrl,
        model: target.model,
        token: target.apiKey,
        virtual_cursor: true,
        asr: { mode: "mock" },
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) return { ok: false, note: `同步失败：MiniSkydive 返回 HTTP ${r.status}` };
    return { ok: true, note: `已同步「${target.providerName} · ${target.model}」到本机 MiniSkydive（${target.baseUrl}）` };
  } catch (e) {
    return { ok: false, note: `同步失败：${e instanceof Error ? e.message : String(e)}` };
  }
}

export async function enableMiniSkydiveDeepLink(opts?: {
  installDir?: string;
  daemonPort?: number;
  target?: MiniSkydiveTarget;
  autoStartDaemon?: boolean;
  refreshDsh?: () => void;
}): Promise<{ ok: boolean; note: string; status: MiniSkydiveStatusView }> {
  const cfg = saveMiniSkydiveConfig({
    enabled: true,
    ...(opts?.installDir !== undefined ? { installDir: opts.installDir } : {}),
    ...(opts?.daemonPort !== undefined ? { daemonPort: opts.daemonPort } : {}),
    ...(opts?.target !== undefined ? { target: opts.target } : {}),
    ...(opts?.autoStartDaemon !== undefined ? { autoStartDaemon: opts.autoStartDaemon } : {}),
  });
  const info = detectMiniSkydiveInstall(cfg.installDir);
  if (!info.installed) {
    saveMiniSkydiveConfig({ enabled: false });
    return {
      ok: false,
      note: `未检测到 MiniSkydive（${info.mcpCommand}），请先安装 Windows 安装包或填写真实安装目录`,
      status: await getMiniSkydiveStatus(),
    };
  }

  const notes: string[] = [];

  const env: Record<string, string> = {
    SKYDIVE_DAEMON_URL: `http://127.0.0.1:${cfg.daemonPort}`,
  };
  if (cfg.target === "phone") env.SKYDIVE_TARGET = "phone";
  let mcpRes = await installMcpServer({
    id: MINISKYDIVE_MCP_ID,
    transport: "stdio",
    command: info.mcpCommand,
    args: [],
    env,
    presetId: "miniskydive-stdio",
  });
  if (!mcpRes.ok && /已经有一台/.test(mcpRes.note)) {
    const states = await reloadMcpServers();
    const hit = states.find((s) => s.id === MINISKYDIVE_MCP_ID);
    if (hit?.connected) {
      mcpRes = { ok: true, note: `已连上「${MINISKYDIVE_MCP_ID}」（${hit.toolCount} 个能力）`, tools: [] };
    }
  }
  notes.push(mcpRes.ok ? "MCP 已连上" : `MCP 提示：${mcpRes.note}`);

  if (info.skillDir) {
    const skRes = importSkillToStore({ slug: "skydive-computer-use", folderPath: info.skillDir, enable: true });
    if (skRes.ok) notes.push("官方技能已启用");
  }

  try { opts?.refreshDsh?.(); notes.push("已注入 dsh"); } catch {  }

  if (cfg.autoStartDaemon) {
    const st = await startMiniSkydiveDaemon(cfg);
    notes.push(st.ok ? "后台引擎已就绪" : st.note);
    if (st.ok) {
      const p = await probeMiniSkydiveDaemon(cfg.daemonPort);
      if (p.online && !p.hasToken && !privacyOn()) {
        const sync = await syncPartitaModelToMiniSkydive({ slot: "vision" });
        if (sync.ok) notes.push("已自动同步视觉模型");
      }
    }
  }

  return {
    ok: mcpRes.ok,
    note: `MiniSkydive 深度联动已开启（${notes.join(" · ")}）`,
    status: await getMiniSkydiveStatus(),
  };
}

export async function disableMiniSkydiveDeepLink(opts?: {
  refreshDsh?: () => void;
}): Promise<{ ok: boolean; note: string; status: MiniSkydiveStatusView }> {
  saveMiniSkydiveConfig({ enabled: false });
  try { await uninstallMcpServer(MINISKYDIVE_MCP_ID); } catch {  }
  try { opts?.refreshDsh?.(); } catch {  }
  await stopMiniSkydiveDaemon();
  return {
    ok: true,
    note: "已关闭 MiniSkydive 深度联动并清理 dsh 注入",
    status: await getMiniSkydiveStatus(),
  };
}

export async function getMiniSkydiveStatus(fetchImpl: typeof fetch = fetch): Promise<MiniSkydiveStatusView> {
  const cfg = loadMiniSkydiveConfig();
  const info = detectMiniSkydiveInstall(cfg.installDir);
  const probe = await probeMiniSkydiveDaemon(cfg.daemonPort, fetchImpl);
  const mcpState = mcpServerStates().find((s) => s.id === MINISKYDIVE_MCP_ID);
  return {
    enabled: cfg.enabled,
    installed: info.installed,
    installDir: info.installDir,
    mcpCommand: info.mcpCommand,
    daemonPort: cfg.daemonPort,
    target: cfg.target,
    autoStartDaemon: cfg.autoStartDaemon,
    daemonOnline: probe.online,
    daemonManagedByPartita: Boolean((managedDaemon && !managedDaemon.killed) || (managedDaemonPid !== null && probe.online)),
    daemonUrl: probe.url,
    daemonModel: probe.model,
    daemonHasToken: probe.hasToken,
    mcpConnected: Boolean(mcpState?.connected),
    mcpToolCount: mcpState?.toolCount ?? 0,
    dshInjected: cfg.enabled && info.installed,
  };
}

onPrivacyChange((on) => {
  if (on) void emergencyStopMiniSkydive();
});
