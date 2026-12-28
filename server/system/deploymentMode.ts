import fs from "node:fs";
import path from "node:path";
import { dataPath, resPath } from "../paths";
import { writeFileAtomic } from "./atomicWrite";
import { relayConf } from "../phone/pairing";

export type DeploymentTopology = "local_only" | "with_server";

interface DeploymentModeFile {
  version: 1;
  topology: DeploymentTopology;
  updatedAt: number;
}

export interface DeploymentModeView {
  topology: DeploymentTopology;
  forced: DeploymentTopology | null;
  hasRelayConfig: boolean;
  label: string;
  summary: string;
  availableFeatures: string[];
  inactiveFeatures: string[];
  serverlessTip: string;
}

let fileOverride: string | null = null;
let installProfileOverride: string | null = null;
let cachedFile: DeploymentModeFile | null | undefined = undefined;

function modeFilePath(): string {
  return fileOverride ?? dataPath("deployment-mode.json");
}

function installProfilePath(): string {
  return installProfileOverride ?? resPath("install-profile.json");
}

export function _setDeploymentModeFilesForTest(opts: { modeFile?: string | null; installProfile?: string | null }): void {
  fileOverride = opts.modeFile ?? null;
  installProfileOverride = opts.installProfile ?? null;
  cachedFile = undefined;
}

export function normalizeDeploymentTopology(raw: unknown): DeploymentTopology | null {
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "local_only" || s === "local" || s === "serverless" || s === "no_server") return "local_only";
  if (s === "with_server" || s === "server" || s === "cloud" || s === "relay") return "with_server";
  return null;
}

function readSavedModeFile(): DeploymentModeFile | null {
  if (cachedFile !== undefined) return cachedFile;
  try {
    const raw = JSON.parse(fs.readFileSync(modeFilePath(), "utf8")) as Partial<DeploymentModeFile>;
    const topo = normalizeDeploymentTopology(raw?.topology);
    if (topo) {
      cachedFile = { version: 1, topology: topo, updatedAt: Number(raw.updatedAt) || 0 };
      return cachedFile;
    }
  } catch {  }
  cachedFile = null;
  return null;
}

function readInstallProfileDefault(): DeploymentTopology | null {
  try {
    const raw = JSON.parse(fs.readFileSync(installProfilePath(), "utf8")) as { topology?: unknown };
    return normalizeDeploymentTopology(raw?.topology);
  } catch {
    return null;
  }
}

export function getForcedDeploymentTopology(): DeploymentTopology | null {
  return normalizeDeploymentTopology(process.env.PARTITA_DEPLOY_MODE);
}

export function resolveDeploymentTopology(opts?: { hasRelay?: boolean }): DeploymentTopology {
  const forced = getForcedDeploymentTopology();
  if (forced) return forced;

  const saved = readSavedModeFile();
  if (saved) return saved.topology;

  const pkgDefault = readInstallProfileDefault();
  if (pkgDefault) return pkgDefault;

  const hasRelay = opts?.hasRelay ?? Boolean(relayConf());
  return hasRelay ? "with_server" : "local_only";
}

export function isServerlessMode(opts?: { hasRelay?: boolean }): boolean {
  return resolveDeploymentTopology(opts) === "local_only";
}

export function saveDeploymentTopology(topology: DeploymentTopology, now = Date.now()): DeploymentTopology {
  const clean = normalizeDeploymentTopology(topology) ?? "local_only";
  const payload: DeploymentModeFile = { version: 1, topology: clean, updatedAt: now };
  cachedFile = payload;
  try {
    writeFileAtomic(modeFilePath(), JSON.stringify(payload, null, 2));
  } catch {  }
  return clean;
}

export function getDeploymentModeView(opts?: { hasRelay?: boolean }): DeploymentModeView {
  const hasRelayConfig = opts?.hasRelay ?? Boolean(relayConf());
  const forced = getForcedDeploymentTopology();
  const topology = resolveDeploymentTopology({ hasRelay: hasRelayConfig });

  if (topology === "local_only") {
    return {
      topology,
      forced,
      hasRelayConfig,
      label: "无服务器 · 纯本机与局域网",
      summary: "所有核心能力完全运行在本机；手机与手表在家里同一 Wi-Fi 下自动直连，出门离线记录回家后自动补同步。",
      availableFeatures: [
        "电脑端全部桌宠、语音、记忆库、待办助手与生活提醒",
        "桌面副屏与 Home Assistant 全屋智能家居本机直控",
        "家里同一 Wi-Fi 下手机与手表端到端局域网直连",
        "外出离线便签/随身听本地排队，回家连网自动同步",
      ],
      inactiveFeatures: [
        "外出 4G/5G 实时公网中转（已静默关闭，不报错不空转）",
        "电脑关机期间的 24 小时云端值守与云端网页盯梢",
      ],
      serverlessTip: "零服务器费用即可完整使用；若未来想外出 5G 直连电脑，可随时切换为「有服务器」模式，或用 Tailscale / ZeroTier 免费私网组网。",
    };
  }

  return {
    topology,
    forced,
    hasRelayConfig,
    label: "有服务器 · 公网中转与云端兜底",
    summary: hasRelayConfig
      ? "已启用公网加密中转：在家优先局域网直连，出门切流量自动经你的服务器无缝续接。"
      : "已选择有服务器模式，请在下方填入你的中转服务器地址、证书指纹与大脑口令即可激活外出实时连接。",
    availableFeatures: [
      "全部本机与局域网能力",
      "外出 4G/5G 手机与手表实时加密连接家里电脑",
      "电脑关机期间由云端核心接管基础聊天与通知值守",
    ],
    inactiveFeatures: [],
    serverlessTip: "若暂未部署公网服务器，可随时一键切回「无服务器」模式，告别离线报错提示。",
  };
}
