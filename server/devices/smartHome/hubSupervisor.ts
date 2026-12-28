import { type ChildProcess, execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getSmartHomeHubConfig, loadStore, syncAdoptedToManifest, syncConfiguredAreaCameras } from "./haClient";
import { stopSmartHomeWatcher } from "./runtimeWatcher";
import { inFlightAreaCameraProbes, sh } from "./state";
import type { HubInstallState, HubInstallerDeps, HubRuntimeState, HubSupervisorDeps, LocalHubEnvView, WslHaCheck } from "./types";
import { bootstrapLocalHomeAssistant } from "./xiaomiOAuth";

const HA_WSL_BIN = "/root/ha-venv/bin/hass";
const HA_WSL_CFG = "/root/ha-config";
const HUB_HEALTH_INTERVAL_MS = 60_000;
const MAX_RESTARTS_WINDOW_MS = 10 * 60_000;
const MAX_RESTARTS_IN_WINDOW = 3;
let hubStartInFlight: Promise<{ ok: boolean; state: HubRuntimeState }> | null = null;
let hubShuttingDown = false;
let hubWatchTimer: ReturnType<typeof setInterval> | null = null;
let hubRestartStamps: number[] = [];
let customSupervisorDeps: HubSupervisorDeps | null = null;

export function isLoopbackHubUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === "127.0.0.1" || h === "localhost" || h === "::1";
  } catch {
    return false;
  }
}

async function defaultProbeLocalHub(url: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/api/onboarding`, {
      method: "GET",
      signal: AbortSignal.timeout(3500),
    });
    return res.status >= 200 && res.status < 500;
  } catch {
    return false;
  }
}

let cachedPreferredWslDistro = "";

async function queryPreferredWslDistroOnce(timeoutMs: number): Promise<{ distro: string; timedOut: boolean }> {
  if (process.platform !== "win32") return { distro: "", timedOut: false };
  return new Promise((resolve) => {
    execFile("wsl.exe", ["--list", "--quiet"], { timeout: timeoutMs, windowsHide: true, encoding: "buffer" }, (err, stdout) => {
      if (err || !stdout) {
        const timedOut = Boolean((err as { killed?: boolean; code?: string } | null)?.killed || (err as { code?: string } | null)?.code === "ETIMEDOUT");
        resolve({ distro: "", timedOut });
        return;
      }
      const list = parseWslDistroList(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
      const ubuntu = list.find((d) => /ubuntu/i.test(d));
      const picked = ubuntu ?? list[0] ?? "";
      if (picked) cachedPreferredWslDistro = picked;
      resolve({ distro: picked, timedOut: false });
    });
  });
}

async function detectPreferredWslDistro(): Promise<string> {
  if (process.platform !== "win32") return "";
  const first = await queryPreferredWslDistroOnce(15_000);
  if (first.distro) return first.distro;
  if (cachedPreferredWslDistro) return cachedPreferredWslDistro;
  if (first.timedOut) {
    await new Promise((r) => setTimeout(r, 1500));
    const retry = await queryPreferredWslDistroOnce(15_000);
    if (retry.distro) return retry.distro;
  }
  return cachedPreferredWslDistro;
}

async function defaultCheckWslHa(): Promise<WslHaCheck> {
  if (process.platform !== "win32") return "missing";
  const distro = await detectPreferredWslDistro();
  if (!distro) return cachedPreferredWslDistro ? "busy" : "missing";
  return new Promise<WslHaCheck>((resolve) => {
    execFile(
      "wsl.exe",
      ["-d", distro, "-u", "root", "--", "test", "-x", HA_WSL_BIN],
      { timeout: 15_000, windowsHide: true },
      (err) => {
        if (!err) { resolve("installed"); return; }
        const e = err as { killed?: boolean; code?: number | string };
        if (e.killed || e.code === "ETIMEDOUT") { resolve("busy"); return; }
        resolve("missing");
      },
    );
  });
}

async function defaultHasWslHa(): Promise<boolean> {
  return (await defaultCheckWslHa()) === "installed";
}

async function defaultIsWslHaRunning(): Promise<boolean> {
  if (process.platform !== "win32") return false;
  const distro = await detectPreferredWslDistro();
  if (!distro) return false;
  return new Promise<boolean>((resolve) => {
    execFile(
      "wsl.exe",
      ["-d", distro, "-u", "root", "--", "pgrep", "-f", HA_WSL_BIN],
      { timeout: 8000, windowsHide: true },
      (err) => resolve(!err),
    );
  });
}

function defaultSpawnWslHa(distro?: string): ChildProcess | null {
  if (process.platform !== "win32") return null;
  try {
    const args = distro
      ? ["-d", distro, "-u", "root", "--", HA_WSL_BIN, "-c", HA_WSL_CFG]
      : ["-u", "root", "--", HA_WSL_BIN, "-c", HA_WSL_CFG];
    const child = spawn("wsl.exe", args, {
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    return child;
  } catch {
    return null;
  }
}

export function getSmartHomeHubRuntime(): { managed: boolean; runtimeState: HubRuntimeState } {
  return {
    managed: sh.managedHubChild !== null && !sh.managedHubChild.killed,
    runtimeState: sh.hubRuntimeState,
  };
}

export async function ensureLocalHomeAssistantRunning(opts?: {
  waitReadyMs?: number;
  force?: boolean;
}): Promise<{ ok: boolean; state: HubRuntimeState }> {
  if (hubShuttingDown) return { ok: false, state: "stopped" };
  if (process.env.PARTITA_HA_AUTOSTART === "0") return { ok: false, state: sh.hubRuntimeState };
  if (!customSupervisorDeps && (sh.customClient !== null || sh.customStoreFile !== null)) {
    return { ok: false, state: "idle" };
  }
  const cfg = getSmartHomeHubConfig();
  if (!isLoopbackHubUrl(cfg.url)) return { ok: true, state: "idle" };

  if (hubStartInFlight) return hubStartInFlight;

  const probe = customSupervisorDeps?.probe ?? defaultProbeLocalHub;
  const hasWslHa = customSupervisorDeps?.hasWslHa ?? defaultHasWslHa;
  const isWslHaRunning = customSupervisorDeps?.isWslHaRunning ?? (customSupervisorDeps ? async () => false : defaultIsWslHaRunning);
  const spawnHub = customSupervisorDeps?.spawnHub ?? (async () => defaultSpawnWslHa(await detectPreferredWslDistro()));
  const stepMs = customSupervisorDeps?.waitStepMs ?? 1200;
  const waitReadyMs = opts?.waitReadyMs ?? 30_000;

  hubStartInFlight = (async () => {
    try {
      if (await probe(cfg.url)) {
        sh.hubRuntimeState = "running";
        return { ok: true, state: "running" as const };
      }

      let externalBooting = false;
      if (!sh.managedHubChild || sh.managedHubChild.killed || sh.managedHubChild.exitCode !== null) {
        if (await isWslHaRunning()) {
          externalBooting = true;
          sh.hubRuntimeState = "starting";
        } else {
          const check: WslHaCheck = customSupervisorDeps?.hasWslHa
            ? ((await hasWslHa()) ? "installed" : "missing")
            : await defaultCheckWslHa();
          if (check === "busy") {
            console.warn("[家居中枢] 本机 WSL2 响应繁忙（启动高峰），10 秒后自动重试拉起，不误判未安装");
            sh.hubRuntimeState = "starting";
            const t = setTimeout(() => {
              if (!hubShuttingDown) void ensureLocalHomeAssistantRunning({ waitReadyMs: 30_000 }).catch(() => null);
            }, 10_000);
            t.unref?.();
            return { ok: false, state: "starting" as const };
          }
          if (check === "missing") {
            if (sh.hubRuntimeState !== "not_installed") {
              console.log("[家居中枢] 未检测到本机 WSL2 Home Assistant，跳过自动拉起");
            }
            sh.hubRuntimeState = "not_installed";
            return { ok: false, state: "not_installed" as const };
          }
          const now = Date.now();
          hubRestartStamps = hubRestartStamps.filter((t) => now - t < MAX_RESTARTS_WINDOW_MS);
          if (!opts?.force && hubRestartStamps.length >= MAX_RESTARTS_IN_WINDOW) {
            console.warn("[家居中枢] 10 分钟内重启次数已达上限，暂缓自动拉起");
            sh.hubRuntimeState = "stopped";
            return { ok: false, state: "stopped" as const };
          }
          hubRestartStamps.push(now);
          sh.hubRuntimeState = "starting";
          console.log("[家居中枢] 正在随桌宠静默启动本机 Home Assistant（WSL2）…");
          const child = await spawnHub();
          if (!child) {
            sh.hubRuntimeState = "stopped";
            return { ok: false, state: "stopped" as const };
          }
          sh.managedHubChild = child;
          child.on("exit", (code, signal) => {
            if (sh.managedHubChild === child) sh.managedHubChild = null;
            if (!hubShuttingDown) {
              sh.hubRuntimeState = "stopped";
              console.log(`[家居中枢] 本机 Home Assistant 已退出（code=${code ?? "null"} signal=${signal ?? "null"}）`);
            }
          });
          child.on("error", (err) => {
            if (sh.managedHubChild === child) sh.managedHubChild = null;
            sh.hubRuntimeState = "stopped";
            console.warn("[家居中枢] 启动本机 Home Assistant 失败：", err instanceof Error ? err.message : err);
          });
        }
      }

      const deadline = Date.now() + waitReadyMs;
      while (Date.now() <= deadline) {
        if (hubShuttingDown) return { ok: false, state: "stopped" as const };
        if (await probe(cfg.url)) {
          sh.hubRuntimeState = "running";
          console.log(`[家居中枢] 本机 Home Assistant 已就绪 ✅（${cfg.url}）`);
          return { ok: true, state: "running" as const };
        }
        if (!externalBooting && (!sh.managedHubChild || sh.managedHubChild.exitCode !== null)) {
          sh.hubRuntimeState = "stopped";
          return { ok: false, state: "stopped" as const };
        }
        await new Promise((r) => setTimeout(r, stepMs));
      }
      return { ok: false, state: sh.hubRuntimeState };
    } finally {
      hubStartInFlight = null;
    }
  })();

  return hubStartInFlight;
}

export function stopSmartHomeHub(): void {
  stopSmartHomeWatcher();
  hubShuttingDown = true;
  if (hubWatchTimer) {
    clearInterval(hubWatchTimer);
    hubWatchTimer = null;
  }
  const child = sh.managedHubChild;
  sh.managedHubChild = null;
  if (child && !child.killed) {
    try { child.kill(); } catch {  }
  }
  sh.hubRuntimeState = "stopped";
}

export function startSmartHomeBridge(): void {
  hubShuttingDown = false;
  const s = loadStore();
  for (const dev of s.adopted) {
    syncAdoptedToManifest(dev);
  }
  syncConfiguredAreaCameras();
  const cfg = getSmartHomeHubConfig();
  const shouldAutoStart =
    process.env.PARTITA_HA_AUTOSTART !== "0"
    && sh.customClient === null
    && sh.customStoreFile === null
    && isLoopbackHubUrl(cfg.url)
    && (s.adopted.length > 0 || cfg.tokenSet);
  if (!shouldAutoStart) return;

  void ensureLocalHomeAssistantRunning({ waitReadyMs: 35_000 }).catch(() => null);
  if (!hubWatchTimer) {
    hubWatchTimer = setInterval(() => {
      if (hubShuttingDown) return;
      const latest = loadStore();
      const latestCfg = getSmartHomeHubConfig();
      if (!isLoopbackHubUrl(latestCfg.url) || (latest.adopted.length === 0 && !latestCfg.tokenSet)) return;
      void ensureLocalHomeAssistantRunning({ waitReadyMs: 25_000 }).catch(() => null);
    }, HUB_HEALTH_INTERVAL_MS);
    hubWatchTimer.unref();
  }
}

let hubInstallState: HubInstallState = {
  running: false,
  stage: "idle",
  percent: 0,
  message: "",
  logs: [],
};
let customInstallerDeps: HubInstallerDeps | null = null;

function pushInstallLog(line: string): void {
  const clean = line.replace(/\r/g, "").trim();
  if (!clean) return;
  hubInstallState.logs.push(clean.slice(0, 200));
  if (hubInstallState.logs.length > 40) hubInstallState.logs = hubInstallState.logs.slice(-40);
}

export function getLocalHubInstallState(): HubInstallState {
  return { ...hubInstallState, logs: [...hubInstallState.logs] };
}

function parseWslDistroList(buf: Buffer): string[] {
  const hasNull = buf.includes(0);
  const text = hasNull ? buf.toString("utf16le") : buf.toString("utf8");
  return text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((s) => s.replace(/\0/g, "").trim())
    .filter((s) => s.length > 0 && !/^docker-desktop/i.test(s));
}

async function defaultDetectLocalHubEnvironment(url: string): Promise<LocalHubEnvView> {
  if (process.platform !== "win32") {
    const haRunning = await defaultProbeLocalHub(url);
    return { supported: false, wslAvailable: false, wslDistro: "", haInstalled: haRunning, haRunning, xiaomiComponentInstalled: false };
  }
  const haRunning = await defaultProbeLocalHub(url);
  const wslDistro = await new Promise<string>((resolve) => {
    execFile("wsl.exe", ["--list", "--quiet"], { timeout: 5000, windowsHide: true, encoding: "buffer" }, (err, stdout) => {
      if (err || !stdout) { resolve(""); return; }
      const list = parseWslDistroList(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
      const ubuntu = list.find((d) => /ubuntu/i.test(d));
      resolve(ubuntu ?? list[0] ?? "");
    });
  });
  let wslAvailable = !!wslDistro;
  if (!wslAvailable) {
    wslAvailable = await new Promise<boolean>((resolve) => {
      execFile("wsl.exe", ["--status"], { timeout: 5000, windowsHide: true }, (err) => resolve(!err));
    });
  }
  if (!wslDistro) {
    return { supported: true, wslAvailable, wslDistro: "", haInstalled: false, haRunning, xiaomiComponentInstalled: false };
  }
  const probeOut = await new Promise<string>((resolve) => {
    execFile(
      "wsl.exe",
      ["-d", wslDistro, "-u", "root", "--", "sh", "-c", `[ -x "${HA_WSL_BIN}" ] && echo HA=1 || echo HA=0; [ -d "${HA_WSL_CFG}/custom_components/xiaomi_home" ] && echo XM=1 || echo XM=0`],
      { timeout: 6000, windowsHide: true },
      (err, stdout) => resolve(err ? "" : String(stdout ?? "")),
    );
  });
  return {
    supported: true,
    wslAvailable: true,
    wslDistro,
    haInstalled: /HA=1/.test(probeOut),
    haRunning,
    xiaomiComponentInstalled: /XM=1/.test(probeOut),
  };
}

export async function detectLocalHubEnvironment(url = getSmartHomeHubConfig().url): Promise<LocalHubEnvView> {
  if (customInstallerDeps?.detectEnv) return customInstallerDeps.detectEnv(url);
  if (sh.customClient !== null || sh.customStoreFile !== null) {
    return { supported: true, wslAvailable: true, wslDistro: "Ubuntu-24.04", haInstalled: true, haRunning: true, xiaomiComponentInstalled: true };
  }
  return defaultDetectLocalHubEnvironment(url);
}

async function defaultInstallWsl(log: (line: string) => void): Promise<{ ok: boolean; error?: string }> {
  if (process.platform !== "win32") return { ok: false, error: "当前系统暂不支持自动安装 WSL2" };
  log("正在请求 Windows 管理员权限以安装 WSL2 与 Ubuntu-24.04（请在弹出的 UAC 窗口点「是」）…");
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$p = Start-Process -FilePath 'wsl.exe' -ArgumentList '--install -d Ubuntu-24.04 --no-launch' -Verb RunAs -PassThru -Wait; exit $p.ExitCode",
      ],
      { timeout: 10 * 60_000, windowsHide: true },
      (err) => {
        if (err) {
          resolve({ ok: false, error: `WSL2 安装未完成（可能取消了管理员授权）：${err.message}` });
        } else {
          log("WSL2 / Ubuntu 安装命令已返回，正在复检环境…");
          resolve({ ok: true });
        }
      },
    );
  });
}

function toWslMountPath(winPath: string): string {
  const norm = path.resolve(winPath).replace(/\\/g, "/");
  const m = norm.match(/^([A-Za-z]):\/(.*)$/);
  return m ? `/mnt/${m[1].toLowerCase()}/${m[2]}` : norm;
}

async function defaultInstallHaInWsl(
  distro: string,
  opts: { installHa: boolean; installXiaomi: boolean },
  log: (line: string) => void,
): Promise<{ ok: boolean; error?: string }> {
  const scriptLines = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    "export DEBIAN_FRONTEND=noninteractive",
  ];
  if (opts.installHa) {
    scriptLines.push(
      'echo "[STEP] 更新软件源并安装 Python / 编译依赖…"',
      "apt-get update -qq",
      "apt-get install -y -qq python3 python3-venv python3-dev build-essential libffi-dev libssl-dev libjpeg-dev zlib1g-dev autoconf libopenjp2-7 libtiff6 tzdata ffmpeg libpcap0.8 git curl >/dev/null || apt-get install -y -qq python3 python3-venv python3-dev build-essential libffi-dev libssl-dev libjpeg-dev zlib1g-dev autoconf tzdata ffmpeg git curl >/dev/null",
      "apt-get install -y -qq libturbojpeg >/dev/null 2>&1 || apt-get install -y -qq libturbojpeg0 >/dev/null 2>&1 || true",
      'echo "[STEP] 创建隔离虚拟环境 /root/ha-venv…"',
      "python3 -m venv /root/ha-venv",
      "/root/ha-venv/bin/pip install --upgrade --quiet pip wheel",
      'echo "[STEP] 安装 Home Assistant Core（首次约需 2~5 分钟）…"',
      "/root/ha-venv/bin/pip install --prefer-binary homeassistant",
      "mkdir -p /root/ha-config/custom_components",
    );
  }
  if (opts.installXiaomi) {
    scriptLines.push(
      'echo "[STEP] 安装小米官方 Home Assistant 集成（ha_xiaomi_home）…"',
      "mkdir -p /root/ha-config/custom_components",
      "rm -rf /tmp/ha_xiaomi_home",
      "git clone --depth 1 https://github.com/XiaoMi/ha_xiaomi_home.git /tmp/ha_xiaomi_home",
      "rm -rf /root/ha-config/custom_components/xiaomi_home",
      "cp -r /tmp/ha_xiaomi_home/custom_components/xiaomi_home /root/ha-config/custom_components/xiaomi_home",
      "rm -rf /tmp/ha_xiaomi_home",
    );
  }
  scriptLines.push('echo "[STEP] 安装脚本全部完成 ✅"');

  const tmpScript = path.join(os.tmpdir(), `partita-ha-install-${Date.now()}.sh`);
  fs.writeFileSync(tmpScript, `${scriptLines.join("\n")}\n`, "utf8");
  const wslPath = toWslMountPath(tmpScript);

  return new Promise((resolve) => {
    const child = spawn("wsl.exe", ["-d", distro, "-u", "root", "--", "bash", wslPath], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const onData = (buf: Buffer) => {
      for (const rawLine of buf.toString("utf8").split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        log(line);
        if (line.includes("安装 Home Assistant Core")) {
          hubInstallState.stage = "installing_ha";
          hubInstallState.percent = 45;
          hubInstallState.message = "正在 WSL2 中安装 Home Assistant Core（约需 2~5 分钟）…";
        } else if (line.includes("ha_xiaomi_home")) {
          hubInstallState.stage = "installing_xiaomi";
          hubInstallState.percent = 72;
          hubInstallState.message = "正在安装小米官方 Home Assistant 集成组件…";
        }
      }
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.on("error", (err) => {
      try { fs.unlinkSync(tmpScript); } catch {  }
      resolve({ ok: false, error: err.message });
    });
    child.on("close", (code) => {
      try { fs.unlinkSync(tmpScript); } catch {  }
      if (code === 0) resolve({ ok: true });
      else resolve({ ok: false, error: `WSL2 安装脚本退出码 ${code ?? "unknown"}` });
    });
  });
}

async function runLocalHubInstall(): Promise<void> {
  const cfg = getSmartHomeHubConfig();
  const detect = customInstallerDeps?.detectEnv ?? detectLocalHubEnvironment;
  const installWsl = customInstallerDeps?.installWsl ?? defaultInstallWsl;
  const installHaInWsl = customInstallerDeps?.installHaInWsl ?? defaultInstallHaInWsl;
  const startHub = customInstallerDeps?.startHub ?? (() => ensureLocalHomeAssistantRunning({ force: true, waitReadyMs: 60_000 }));
  const bootstrapHub = customInstallerDeps?.bootstrapHub ?? bootstrapLocalHomeAssistant;

  hubInstallState = {
    running: true,
    stage: "checking",
    percent: 5,
    message: "正在检测本机 WSL2 与 Home Assistant 环境…",
    logs: [],
  };

  try {
    let env = await detect(cfg.url);
    if (!env.supported) {
      throw new Error("当前系统暂不支持 Windows WSL2 一键安装，请手动配置本地/局域网 Home Assistant 地址。");
    }

    if (!env.wslAvailable || !env.wslDistro) {
      hubInstallState.stage = "installing_wsl";
      hubInstallState.percent = 15;
      hubInstallState.message = "未检测到 WSL2 / Ubuntu，正在调用系统安装器…";
      const wslRes = await installWsl(pushInstallLog);
      if (!wslRes.ok) throw new Error(wslRes.error || "WSL2 安装失败");
      env = await detect(cfg.url);
      if (!env.wslDistro) {
        hubInstallState = {
          running: false,
          stage: "needs_reboot",
          percent: 30,
          needsReboot: true,
          message: "WSL2 系统组件已安装完成，请重启一次电脑，重新打开桌宠后再点一次「一键安装」即可自动装完 Home Assistant。",
          logs: [...hubInstallState.logs],
        };
        return;
      }
    }

    if (!env.haInstalled || !env.xiaomiComponentInstalled) {
      hubInstallState.stage = env.haInstalled ? "installing_xiaomi" : "installing_ha";
      hubInstallState.percent = env.haInstalled ? 72 : 30;
      hubInstallState.message = env.haInstalled
        ? "正在补充安装通用生态集成组件…"
        : `正在 ${env.wslDistro} 中自动安装 Home Assistant Core 与运行依赖…`;
      const haRes = await installHaInWsl(
        env.wslDistro,
        { installHa: !env.haInstalled, installXiaomi: !env.xiaomiComponentInstalled },
        pushInstallLog,
      );
      if (!haRes.ok) throw new Error(haRes.error || "Home Assistant 安装失败");
    }

    hubInstallState.stage = "starting_hub";
    hubInstallState.percent = 85;
    hubInstallState.message = "正在随桌宠拉起本机 Home Assistant 中枢（首次启动约需 15~40 秒）…";
    const started = await startHub();
    if (!started.ok) throw new Error("本机 Home Assistant 未能在超时内就绪，请稍后重试启动。");

    hubInstallState.stage = "bootstrapping";
    hubInstallState.percent = 94;
    hubInstallState.message = "正在自动完成本地中枢无头初始化与令牌签发…";
    const boot = await bootstrapHub();
    if (!boot.ok) throw new Error(boot.message || "中枢初始化失败");

    hubInstallState = {
      running: false,
      stage: "done",
      percent: 100,
      message: "本机智能家居中枢（WSL2 + Home Assistant）已安装并初始化完成 ✅，现在可以直接授权米家或接入其他设备。",
      logs: [...hubInstallState.logs],
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    pushInstallLog(`错误：${msg}`);
    hubInstallState = {
      running: false,
      stage: "error",
      percent: hubInstallState.percent,
      message: msg,
      error: msg,
      logs: [...hubInstallState.logs],
    };
  }
}

export function startLocalHubInstall(): HubInstallState {
  if (!hubInstallState.running) {
    void runLocalHubInstall();
  }
  return getLocalHubInstallState();
}

export function _setSmartHomeHubInstallerForTest(deps: HubInstallerDeps | null): void {
  customInstallerDeps = deps;
  hubInstallState = { running: false, stage: "idle", percent: 0, message: "", logs: [] };
}

export function _setSmartHomeHubSupervisorForTest(deps: HubSupervisorDeps | null): void {
  customSupervisorDeps = deps;
  hubShuttingDown = false;
  hubStartInFlight = null;
  hubRestartStamps = [];
  if (sh.managedHubChild && !sh.managedHubChild.killed) {
    try { sh.managedHubChild.kill(); } catch {  }
  }
  sh.managedHubChild = null;
  sh.hubRuntimeState = "idle";
}

export async function _waitPendingAreaCameraProbesForTest(): Promise<void> {
  await Promise.all([...inFlightAreaCameraProbes.values()]);
}
