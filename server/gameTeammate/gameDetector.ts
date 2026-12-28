import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dataPath } from "../paths";
import type {
  DetectedGameInfo,
  DiscoveredGameBlueprint,
  TeammateAdapterId,
  TeammateEnvStatus,
} from "./types";

const STEAM_COMMON_ROOTS = [
  "C:\\Program Files (x86)\\Steam\\steamapps\\common",
  "D:\\Steam\\steamapps\\common",
  "D:\\SteamLibrary\\steamapps\\common",
  "E:\\Steam\\steamapps\\common",
  "E:\\SteamLibrary\\steamapps\\common",
  "F:\\SteamLibrary\\steamapps\\common",
];

function findStardewDir(): string {
  for (const root of STEAM_COMMON_ROOTS) {
    if (!fs.existsSync(root)) continue;
    const full = path.join(root, "Stardew Valley");
    if (fs.existsSync(full)) return full;
  }
  return "";
}

export function findMinecraftLauncherPath(): string {
  const custom = process.env.PARTITA_MC_LAUNCHER?.trim();
  if (custom && fs.existsSync(custom)) return custom;

  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
  const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const exactCandidates = [
    "C:\\XboxGames\\Minecraft Launcher\\Content\\Minecraft.exe",
    "C:\\Program Files (x86)\\Minecraft Launcher\\MinecraftLauncher.exe",
    "C:\\Program Files\\Minecraft Launcher\\MinecraftLauncher.exe",
    path.join(localAppData, "Programs", "PrismLauncher", "prismlauncher.exe"),
    path.join(localAppData, "Programs", "launcher", "Lunar Client.exe"),
    path.join(appData, ".minecraft"),
  ];
  for (const p of exactCandidates) {
    if (fs.existsSync(p)) return p;
  }

  const scanDirs = [
    path.join(home, "Desktop"),
    "D:\\Games",
    "E:\\Games",
    "D:\\Minecraft",
    "E:\\Minecraft",
    "D:\\MC",
    "E:\\MC",
  ];
  for (const dir of scanDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      const entries = fs.readdirSync(dir);
      const hit = entries.find((f) => /^(?:Plain Craft Launcher|PCL2?|HMCL).*\.(?:exe|jar)$/i.test(f));
      if (hit) return path.join(dir, hit);
    } catch {  }
  }
  return "";
}

export function minecraftPluginDir(): string {
  return dataPath("game-plugins", "minecraft");
}

export function isMinecraftPluginInstalled(): boolean {
  const dir = minecraftPluginDir();
  return (
    fs.existsSync(path.join(dir, "node_modules", "mineflayer", "package.json"))
    && fs.existsSync(path.join(dir, "node_modules", "mineflayer-pathfinder", "package.json"))
  );
}

export function discoveredCatalogFile(): string {
  return dataPath("game-plugins", "discovered.json");
}

export function loadDiscoveredBlueprints(): DiscoveredGameBlueprint[] {
  try {
    const raw = fs.readFileSync(discoveredCatalogFile(), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as DiscoveredGameBlueprint[]) : [];
  } catch {
    return [];
  }
}

export function saveDiscoveredBlueprint(bp: DiscoveredGameBlueprint): DiscoveredGameBlueprint[] {
  const list = loadDiscoveredBlueprints().filter((x) => x.gameId !== bp.gameId);
  list.unshift(bp);
  const trimmed = list.slice(0, 20);
  const file = discoveredCatalogFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(trimmed, null, 2), "utf8");
  cachedEnv = null;
  return trimmed;
}

let cachedEnv: TeammateEnvStatus | null = null;
const CACHE_TTL_MS = 60_000;

function quickProbe(cmd: string, args: string[], timeoutMs = 2500): { ok: boolean; out: string } {
  try {
    const out = execFileSync(cmd, args, {
      encoding: "utf8",
      timeout: timeoutMs,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, out: String(out || "").trim() };
  } catch {
    return { ok: false, out: "" };
  }
}

export function probeTeammateEnvironment(force = false, now = Date.now()): TeammateEnvStatus {
  if (!force && cachedEnv && now - cachedEnv.checkedAt < CACHE_TTL_MS) {
    return cachedEnv;
  }

  const dotnet = quickProbe("dotnet", ["--version"]);
  const node = quickProbe("node", ["--version"]);
  const npm = quickProbe(process.platform === "win32" ? "npm.cmd" : "npm", ["--version"]);

  const stardewPath = findStardewDir();
  const smapiInstalled = Boolean(
    stardewPath
    && (fs.existsSync(path.join(stardewPath, "smapi-internal")) || fs.existsSync(path.join(stardewPath, "StardewModdingAPI.exe"))),
  );
  const smapiBridgeInstalled = Boolean(
    stardewPath
    && (
      fs.existsSync(path.join(stardewPath, "Mods", "StardewMCP", "manifest.json"))
      || fs.existsSync(path.join(stardewPath, "Mods", "PartitaBridge", "manifest.json"))
    ),
  );

  const minecraftLauncherPath = findMinecraftLauncherPath();
  const minecraftPluginInstalled = isMinecraftPluginInstalled();

  const detectedGames: DetectedGameInfo[] = [
    {
      id: "stardew_valley",
      name: "星露谷物语",
      englishName: "Stardew Valley",
      recommendedAdapter: "stardew_smapi",
      supportedAdapters: ["stardew_smapi"],
      installed: Boolean(stardewPath),
      aiReady: smapiInstalled && smapiBridgeInstalled,
      autoInstallable: true,
      ...(stardewPath ? { installPath: stardewPath } : {}),
      smapiInstalled,
      smapiBridgeInstalled,
      cpuTier: "ultra_low",
      note: "已深度适配 StardewMCP 真 2P 玩家 Mod：自动拉起 SMAPI、语音正常聊天、模糊语义指令 + 自主连续打理农场",
    },
    {
      id: "minecraft",
      name: "我的世界",
      englishName: "Minecraft",
      recommendedAdapter: "minecraft_mineflayer",
      supportedAdapters: ["minecraft_mineflayer"],
      installed: Boolean(minecraftLauncherPath),
      aiReady: minecraftPluginInstalled,
      autoInstallable: true,
      ...(minecraftLauncherPath ? { installPath: minecraftLauncherPath } : {}),
      mcPluginInstalled: minecraftPluginInstalled,
      cpuTier: "low",
      note: "支持一句话自动安装 Mineflayer 协议级 AI 队友（0 显卡占用）：自动拉起启动器 + 监听局域网世界自动进服，支持语音聊天、模糊指令与自主生存协作",
    },
  ];

  cachedEnv = {
    dotnetInstalled: dotnet.ok,
    nodeAvailable: node.ok,
    npmAvailable: npm.ok,
    stardewPath,
    smapiInstalled,
    smapiBridgeInstalled,
    minecraftLauncherPath,
    minecraftPluginInstalled,
    detectedGames,
    discoveredGames: loadDiscoveredBlueprints(),
    checkedAt: now,
  };
  return cachedEnv;
}

export interface GameAiSolution {
  gameId: string;
  gameName: string;
  adapterId: TeammateAdapterId | null;
  status: "ready" | "needs_install" | "needs_discovery";
  solutionName: string;
  reason: string;
  missingHint?: string;
}

export function resolveGameAiSolution(
  gameId: string,
  gameName = "",
  env: TeammateEnvStatus = probeTeammateEnvironment(),
): GameAiSolution {
  const id = String(gameId || "").trim();
  const displayName = gameName.trim() || env.detectedGames.find((g) => g.id === id)?.name || id || "未知游戏";

  if (id === "stardew_valley") {
    if (env.smapiInstalled && env.smapiBridgeInstalled) {
      return {
        gameId: "stardew_valley",
        gameName: "星露谷物语",
        adapterId: "stardew_smapi",
        status: "ready",
        solutionName: "星露谷 StardewMCP 真 2P 玩家 Mod",
        reason: "星露谷 SMAPI 与 StardewMCP 均已就绪，可直接拉起联机",
      };
    }
    const missing: string[] = [];
    if (!env.stardewPath) missing.push("星露谷游戏本体");
    if (!env.smapiInstalled) missing.push("SMAPI");
    if (!env.smapiBridgeInstalled) missing.push("StardewMCP Mod");
    return {
      gameId: "stardew_valley",
      gameName: "星露谷物语",
      adapterId: "stardew_smapi",
      status: "needs_install",
      solutionName: "星露谷 StardewMCP 真 2P 玩家 Mod",
      missingHint: missing.join(" / "),
      reason: `星露谷缺少 ${missing.join(" / ")}，需要准备安装后拉起`,
    };
  }

  if (id === "minecraft") {
    if (env.minecraftPluginInstalled) {
      return {
        gameId: "minecraft",
        gameName: "我的世界",
        adapterId: "minecraft_mineflayer",
        status: "ready",
        solutionName: "Minecraft Mineflayer 协议级 AI 队友",
        reason: "Mineflayer 联机运行环境已就绪，可直接拉起启动器并自动监听局域网世界",
      };
    }
    return {
      gameId: "minecraft",
      gameName: "我的世界",
      adapterId: "minecraft_mineflayer",
      status: "needs_install",
      solutionName: "Minecraft Mineflayer 协议级 AI 队友",
      missingHint: "mineflayer + mineflayer-pathfinder 运行环境",
      reason: "需要自动安装 Mineflayer 联机能力包（约 20~40 秒，纯本地隔离目录），装好后自动拉起 MC 一起玩",
    };
  }

  const prev = env.discoveredGames.find((g) => g.gameId === id || g.gameName === displayName);
  return {
    gameId: id || `custom_${displayName.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "_")}`,
    gameName: displayName,
    adapterId: null,
    status: "needs_discovery",
    solutionName: prev ? prev.protocol : "待联网检索开源 AI 队友接口",
    reason: prev
      ? `此前查到「${displayName}」参考方案：${prev.protocol}（${prev.summary}），尚未编写专属运行适配器`
      : `「${displayName}」暂未内置适配器，可自动检索开源 AI 操作能力 / Mod 接口并登记接入蓝图`,
  };
}

export function _resetGameDetectorCacheForTest(): void {
  cachedEnv = null;
}
