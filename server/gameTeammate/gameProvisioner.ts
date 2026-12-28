import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { JudgeChat } from "../judge/JudgeChat";
import { parseJudgeJson } from "../judge/parseJudgeJson";
import { judgeChat } from "../llm";
import {
  _resetGameDetectorCacheForTest,
  findMinecraftLauncherPath,
  isMinecraftPluginInstalled,
  minecraftPluginDir,
  probeTeammateEnvironment,
  saveDiscoveredBlueprint,
} from "./gameDetector";
import type { DiscoveredGameBlueprint } from "./types";

export interface ProvisionProgress {
  stage: string;
  progress: number;
}

export interface ProvisionResult {
  ok: boolean;
  gameId: string;
  gameName: string;
  installedNow: boolean;
  launched: boolean;
  launchNote: string;
  detail: string;
  blueprint?: DiscoveredGameBlueprint;
}

export type ExecRunner = (
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number },
) => Promise<{ ok: boolean; stdout: string; stderr: string }>;

const defaultExecRunner: ExecRunner = (cmd, args, opts) =>
  new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        cwd: opts.cwd,
        timeout: opts.timeoutMs ?? 180_000,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? (err?.message ?? "")),
        });
      },
    );
  });

export function isWindowsProcessRunning(pattern: RegExp): boolean {
  if (process.platform !== "win32") return false;
  try {
    const out = execFileSync("tasklist", ["/NH", "/FO", "CSV"], {
      encoding: "utf8",
      timeout: 2000,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return pattern.test(out);
  } catch {
    return false;
  }
}

function launchWindowsExecutable(exePath: string, workingDir?: string): boolean {
  if (process.platform !== "win32" || !exePath || !fs.existsSync(exePath)) return false;
  try {
    const cwd = workingDir || path.dirname(exePath);
    execFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-WindowStyle",
        "Hidden",
        "-Command",
        "Start-Process -FilePath $env:PARTITA_LAUNCH_EXE -WorkingDirectory $env:PARTITA_LAUNCH_CWD",
      ],
      {
        cwd,
        env: {
          ...process.env,
          PARTITA_LAUNCH_EXE: exePath,
          PARTITA_LAUNCH_CWD: cwd,
        },
        windowsHide: true,
        timeout: 15_000,
      },
      (err, _stdout, stderr) => {
        if (err) {
          console.warn(`[游戏准备] ShellExecute 拉起失败：${err.message}${stderr ? `｜${stderr.trim()}` : ""}`);
        }
      },
    );
    return true;
  } catch {
    return false;
  }
}

export function launchStardewGame(): { launched: boolean; note: string } {
  if (process.platform !== "win32") {
    return { launched: false, note: "非 Windows 环境，请手动启动星露谷 SMAPI" };
  }
  if (isWindowsProcessRunning(/StardewModdingAPI\.exe|Stardew Valley\.exe/i)) {
    return { launched: true, note: "检测到星露谷已在运行，进存档即可自动接管" };
  }
  const env = probeTeammateEnvironment();
  if (!env.stardewPath) {
    return { launched: false, note: "未自动找到星露谷安装目录，请手动启动游戏" };
  }
  const smapiExe = path.join(env.stardewPath, "StardewModdingAPI.exe");
  if (!fs.existsSync(smapiExe)) {
    return { launched: false, note: "未找到 StardewModdingAPI.exe，请先安装 SMAPI 后启动" };
  }
  const ok = launchWindowsExecutable(smapiExe, env.stardewPath);
  if (ok) {
    console.log(`[游戏准备] 已通过 ShellExecute 拉起星露谷 SMAPI：${smapiExe}`);
    return { launched: true, note: "已自动拉起星露谷 SMAPI，进存档就能一起玩" };
  }
  return { launched: false, note: "星露谷队友已就绪，请手动启动 SMAPI 进存档" };
}

export function launchMinecraftGame(): { launched: boolean; note: string } {
  if (process.platform !== "win32") {
    return { launched: false, note: "请手动打开你的 Minecraft 启动器并进入局域网世界" };
  }
  if (isWindowsProcessRunning(/Minecraft\.exe|MinecraftLauncher\.exe|HMCL|Plain Craft Launcher|PCL2|PrismLauncher|Lunar Client|javaw\.exe/i)) {
    return { launched: true, note: "检测到 Minecraft 或启动器已在运行，进存档点「对局域网开放」我就能秒进" };
  }
  const launcher = findMinecraftLauncherPath();
  if (!launcher || !/\.(?:exe|jar)$/i.test(launcher)) {
    return { launched: false, note: "未自动找到 MC 启动器 exe（可设环境变量 PARTITA_MC_LAUNCHER），请手动打开 MC 并点「对局域网开放」" };
  }
  const ok = launchWindowsExecutable(launcher);
  if (ok) {
    console.log(`[游戏准备] 已自动拉起 Minecraft 启动器：${launcher}`);
    return { launched: true, note: `已自动拉起 Minecraft 启动器（${path.basename(launcher)}），进存档点「对局域网开放」我就能秒进世界` };
  }
  return { launched: false, note: "请手动打开 Minecraft 启动器并点「对局域网开放」" };
}

export async function provisionMinecraftPlugin(opts?: {
  autoLaunch?: boolean;
  onProgress?: (p: ProvisionProgress) => void;
  exec?: ExecRunner;
  pluginDir?: string;
}): Promise<ProvisionResult> {
  const dir = opts?.pluginDir ?? minecraftPluginDir();
  const run = opts?.exec ?? defaultExecRunner;
  const emit = (stage: string, progress: number) => opts?.onProgress?.({ stage, progress });

  emit("正在检查 Mineflayer 联机能力环境…", 15);
  let installedNow = false;
  const alreadyInstalled =
    fs.existsSync(path.join(dir, "node_modules", "mineflayer", "package.json"))
    && fs.existsSync(path.join(dir, "node_modules", "mineflayer-pathfinder", "package.json"));

  if (!alreadyInstalled) {
    emit("正在自动下载并安装 MC 操作能力（mineflayer + pathfinder）…", 35);
    fs.mkdirSync(dir, { recursive: true });
    const pkgPath = path.join(dir, "package.json");
    if (!fs.existsSync(pkgPath)) {
      fs.writeFileSync(
        pkgPath,
        JSON.stringify(
          {
            name: "partita-game-plugin-minecraft",
            private: true,
            description: "Isolated Mineflayer runtime for Partita AI Minecraft teammate",
            dependencies: {},
          },
          null,
          2,
        ),
        "utf8",
      );
    }
    const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
    const installRes = await run(
      npmCmd,
      ["install", "--no-audit", "--no-fund", "mineflayer", "mineflayer-pathfinder"],
      { cwd: dir, timeoutMs: 240_000 },
    );
    if (!installRes.ok) {
      const errTail = (installRes.stderr || installRes.stdout).trim().slice(-160);
      return {
        ok: false,
        gameId: "minecraft",
        gameName: "我的世界",
        installedNow: false,
        launched: false,
        launchNote: "",
        detail: `自动安装 Mineflayer 失败：${errTail || "请检查本机网络与 npm 环境"}`,
      };
    }
    installedNow = true;
    _resetGameDetectorCacheForTest();
    emit("Mineflayer 联机能力安装完成，正在验证…", 75);
  }

  let launched = false;
  let launchNote = "";
  if (opts?.autoLaunch !== false) {
    emit("正在拉起 Minecraft 启动器并开启局域网世界自动监听…", 90);
    const l = launchMinecraftGame();
    launched = l.launched;
    launchNote = l.note;
  }

  emit("Minecraft 队友已准备就绪！", 100);
  return {
    ok: true,
    gameId: "minecraft",
    gameName: "我的世界",
    installedNow,
    launched,
    launchNote,
    detail: [
      installedNow ? "已自动装好 Mineflayer 联机能力" : "Mineflayer 联机能力已就绪",
      launchNote,
    ].filter(Boolean).join("；"),
  };
}

export async function provisionStardewGame(opts?: {
  autoLaunch?: boolean;
  onProgress?: (p: ProvisionProgress) => void;
}): Promise<ProvisionResult> {
  const emit = (stage: string, progress: number) => opts?.onProgress?.({ stage, progress });
  emit("正在核验星露谷 SMAPI 与 StardewMCP 模组…", 30);
  const env = probeTeammateEnvironment(true);

  if (!env.smapiInstalled || !env.smapiBridgeInstalled) {
    const missing: string[] = [];
    if (!env.stardewPath) missing.push("星露谷本体目录");
    if (!env.smapiInstalled) missing.push("SMAPI");
    if (!env.smapiBridgeInstalled) missing.push("StardewMCP Mod");
    return {
      ok: false,
      gameId: "stardew_valley",
      gameName: "星露谷物语",
      installedNow: false,
      launched: false,
      launchNote: "",
      detail: `星露谷缺少 ${missing.join(" / ")}，请确认 SMAPI 与 Mods/StardewMCP 已就位`,
    };
  }

  let launched = false;
  let launchNote = "";
  if (opts?.autoLaunch !== false) {
    emit("正在拉起星露谷 SMAPI…", 80);
    const l = launchStardewGame();
    launched = l.launched;
    launchNote = l.note;
  }

  emit("星露谷真 2P 队友已准备就绪！", 100);
  return {
    ok: true,
    gameId: "stardew_valley",
    gameName: "星露谷物语",
    installedNow: false,
    launched,
    launchNote,
    detail: launchNote || "星露谷 StardewMCP 真 2P 队友已就绪",
  };
}

export type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  json: () => Promise<unknown>;
}>;

export async function discoverExternalGameSolution(params: {
  gameName: string;
  gameId?: string;
  onProgress?: (p: ProvisionProgress) => void;
  fetchFn?: FetchLike;
  planner?: JudgeChat;
}): Promise<ProvisionResult> {
  const name = params.gameName.trim();
  const gameId = params.gameId?.trim() || `custom_${name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "_")}`;
  const emit = (stage: string, progress: number) => params.onProgress?.({ stage, progress });
  const fetcher: FetchLike = params.fetchFn ?? ((url, init) => fetch(url, init));
  const planner: JudgeChat = params.planner ?? judgeChat;

  emit(`正在检索「${name}」的开源 AI 队友 / Mod / MCP 接口方案…`, 25);

  const repos: Array<{ full_name: string; html_url: string; description: string; stars: number }> = [];
  try {
    const q = encodeURIComponent(`${name} ai agent OR mcp OR bot OR mod`);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 8000);
    try {
      const res = await fetcher(
        `https://api.github.com/search/repositories?q=${q}&sort=stars&order=desc&per_page=5`,
        {
          headers: { Accept: "application/vnd.github+json", "User-Agent": "Partita-GameTeammate" },
          signal: ac.signal,
        },
      );
      if (res.ok) {
        const data = (await res.json()) as { items?: Array<Record<string, unknown>> };
        for (const it of data.items ?? []) {
          repos.push({
            full_name: String(it.full_name || ""),
            html_url: String(it.html_url || ""),
            description: String(it.description || "").slice(0, 120),
            stars: Number(it.stargazers_count || 0),
          });
        }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {  }

  emit(`正在整理「${name}」的最佳开源接入蓝图…`, 65);
  let blueprint: DiscoveredGameBlueprint = {
    gameId,
    gameName: name,
    protocol: repos[0] ? `${repos[0].full_name}（GitHub ★${repos[0].stars}）` : "开源 Mod / RCON / 本地协议待适配",
    ...(repos[0]?.html_url ? { repoUrl: repos[0].html_url } : {}),
    installHint: repos[0]?.html_url ? `参考开源方案 ${repos[0].html_url} 实现 GameTeammateAdapter` : "待补充该游戏专属协议适配器",
    summary: repos[0]?.description || `已记录「${name}」扩展需求，可按 GameTeammateAdapter 协议接入`,
    autoInstallable: false,
    discoveredAt: Date.now(),
  };

  try {
    const repoText = repos.length
      ? repos.map((r, i) => `${i + 1}. ${r.full_name} (★${r.stars}) ${r.html_url} - ${r.description}`).join("\n")
      : "（未拉取到 GitHub 搜索结果，请结合已有知识给出该游戏最成熟的开源 AI 队友/Mod/RCON 方案）";
    const raw = await planner({
      system: "你是联机游戏 AI 队友架构师。只输出合法 JSON：{\"protocol\":\"最佳开源协议或Mod名(20字内)\",\"repoUrl\":\"最相关GitHub链接或空\",\"installHint\":\"简短安装/接入步骤(50字内)\",\"summary\":\"一句话说明能怎么控制2P队友(40字内)\"}",
      user: `目标游戏：${name}\n检索到的开源仓库：\n${repoText}`,
      maxTokens: 220,
      temperature: 0.2,
      json: true,
    });
    const obj = parseJudgeJson<Record<string, unknown>>(raw);
    if (obj && typeof obj === "object") {
      const protocol = String(obj.protocol || "").trim();
      const repoUrl = String(obj.repoUrl || "").trim();
      const installHint = String(obj.installHint || "").trim();
      const summary = String(obj.summary || "").trim();
      if (protocol) blueprint.protocol = protocol.slice(0, 48);
      if (repoUrl && /^https?:\/\//i.test(repoUrl)) blueprint.repoUrl = repoUrl.slice(0, 160);
      if (installHint) blueprint.installHint = installHint.slice(0, 100);
      if (summary) blueprint.summary = summary.slice(0, 100);
    }
  } catch {  }

  try {
    saveDiscoveredBlueprint(blueprint);
  } catch {  }

  emit(`已找到「${name}」开源接入方案并登记到扩展列表`, 100);
  return {
    ok: false,
    gameId,
    gameName: name,
    installedNow: false,
    launched: false,
    launchNote: "",
    blueprint,
    detail: `已查到「${name}」的开源参考方案：${blueprint.protocol}（${blueprint.summary}）。目前还没内置它的实时操作适配器，我已经把接入蓝图存进控制台扩展列表啦，想接的话随时告诉我我来给它写适配器！`,
  };
}

export function isMinecraftReady(): boolean {
  return isMinecraftPluginInstalled();
}
