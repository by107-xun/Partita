import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { dataPath } from "./paths";
import { privacyOn } from "./privacy";
import { localJudgeConfig, probeLocalJudge } from "./judge/LocalJudge";
import { deadline } from "./deadline";

const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_VALUE = "PartitaOllama";

export const LOCAL_MODEL_SETTINGS_PATH = dataPath("local-model.json");

export interface LocalModelStatus {
  installed: boolean;
  running: boolean;
  modelReady: boolean;
  onGpu: boolean | null;
  model: string;
  judgeOn: boolean;
  privateViaCloud: boolean;
  privacyBlocksCloud: boolean;
  autostart: boolean;
  note: string;
}

function candidates(): string[] {
  const home = os.homedir();
  return [
    path.join(process.env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "Programs", "Ollama", "ollama.exe"),
    path.join(process.env.ProgramFiles || "C:\\Program Files", "Ollama", "ollama.exe"),
  ];
}

export function ollamaExe(): string {
  return candidates().find((p) => fs.existsSync(p)) ?? "";
}

function ollamaTrayApp(): string {
  const exe = ollamaExe();
  if (!exe) return "";
  const tray = path.join(path.dirname(exe), "ollama app.exe");
  return fs.existsSync(tray) ? tray : exe;
}

interface Persisted { judgeOn?: boolean; privateViaCloud?: boolean }

function readSettings(): Persisted {
  try { return JSON.parse(fs.readFileSync(LOCAL_MODEL_SETTINGS_PATH, "utf8")) as Persisted; } catch { return {}; }
}

let judgeOn = readSettings().judgeOn ?? localJudgeConfig().enabled;

export function localJudgeOn(): boolean { return judgeOn; }

let privateViaCloud = readSettings().privateViaCloud ?? process.env.PARTITA_PRIVATE_VIA_CLOUD === "1";
export function privateViaCloudOn(): boolean { return privateViaCloud && !privacyOn(); }
export function setPrivateViaCloud(on: boolean): void {
  privateViaCloud = !!on;
  saveSettings();
  console.log(`[本机模型] 隐私相关的判断和看图${privateViaCloud ? `一律走云端${privacyOn() ? "（但隐私模式开着，眼下不生效）" : ""}` : "只走本机（照旧）"}`);
}
function saveSettings(): void {
  try { fs.writeFileSync(LOCAL_MODEL_SETTINGS_PATH, JSON.stringify({ judgeOn, privateViaCloud }, null, 2), "utf8"); } catch {  }
}

export function setLocalJudgeOn(on: boolean): void {
  judgeOn = !!on;
  saveSettings();
  console.log(`[判断器] 判断走${judgeOn ? "本机小模型（云端仍然兜底）" : "云端"}`);
}

function reg(args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile("reg.exe", args, { windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: `${stdout || ""}${stderr || ""}`.trim() });
    });
  });
}

export function autostartCommand(exePath: string): string { return `"${exePath}"`; }

export function autostartTarget(value: string): string {
  return value.trim().replace(/^"(.*)"$/, "$1").trim();
}

export function parseUserEnvValue(out: string, name: string, env: NodeJS.ProcessEnv = process.env): string {
  const m = out.match(new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+REG_(EXPAND_)?SZ\\s+(.+?)\\s*$`, "m"));
  if (!m) return "";
  return m[1] ? m[2].replace(/%([^%]+)%/g, (all, k: string) => env[k] ?? all) : m[2];
}

export async function userEnvVar(name: string): Promise<string> {
  const r = await reg(["query", "HKCU\\Environment", "/v", name]);
  return r.ok ? parseUserEnvValue(r.out, name) : "";
}

export function parseAutostartValue(out: string, name = RUN_VALUE): string {
  const m = out.match(new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+REG_SZ\\s+(.+)`));
  return m ? m[1].trim() : "";
}

export async function getAutostart(): Promise<boolean> {
  const r = await reg(["query", RUN_KEY, "/v", RUN_VALUE]);
  if (!r.ok) return false;
  const p = autostartTarget(parseAutostartValue(r.out));
  return !!p && fs.existsSync(p);
}

export async function setAutostart(on: boolean): Promise<{ ok: boolean; note: string }> {
  if (on) {
    const tray = ollamaTrayApp();
    if (!tray) return { ok: false, note: "没找到 ollama，先装上再开自启" };
    const r = await reg(["add", RUN_KEY, "/v", RUN_VALUE, "/t", "REG_SZ", "/d", autostartCommand(tray), "/f"]);
    return r.ok ? { ok: true, note: "开机会自己起来了" } : { ok: false, note: `写注册表失败：${r.out.slice(0, 120)}` };
  }
  const r = await reg(["delete", RUN_KEY, "/v", RUN_VALUE, "/f"]);
  return { ok: true, note: r.ok ? "开机不再自动起了" : "本来就没开" };
}

const UP_TTL_MS = 30_000;
let upSeen = false;
let upAt = 0;

export async function isRunning(host = localJudgeConfig().host): Promise<boolean> {
  let ok = false;
  try {
    const d = deadline(2000, "探 ollama 活没活");
    try { ok = (await fetch(`${host}/api/tags`, { signal: d.signal })).ok; } finally { d.done(); }
  } catch { ok = false; }
  upSeen = ok;
  upAt = Date.now();
  return ok;
}

export async function localModelUp(host = localJudgeConfig().host): Promise<boolean> {
  if (upAt && Date.now() - upAt < UP_TTL_MS) return upSeen;
  return isRunning(host);
}

export function localModelUpCached(): boolean { return upSeen; }

export async function startLocalModel(): Promise<{ ok: boolean; note: string }> {
  if (await isRunning()) return { ok: true, note: "本来就在跑" };
  const tray = ollamaTrayApp();
  if (!tray) return { ok: false, note: "没找到 ollama，先装上" };
  const models = process.env.OLLAMA_MODELS || await userEnvVar("OLLAMA_MODELS");
  try {
    spawn(tray, [], { detached: true, stdio: "ignore", windowsHide: true, env: models ? { ...process.env, OLLAMA_MODELS: models } : process.env }).unref();
  } catch (e) {
    return { ok: false, note: `起不来：${e instanceof Error ? e.message : String(e)}` };
  }
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    if (await isRunning()) return { ok: true, note: "起来了" };
  }
  return { ok: false, note: "起了但十几秒还没应答，可能装坏了" };
}

export async function stopLocalModel(): Promise<{ ok: boolean; note: string }> {
  if (!(await isRunning())) return { ok: true, note: "本来就没跑" };
  await new Promise<void>((resolve) => {
    execFile("taskkill", ["/F", "/IM", "ollama app.exe", "/T"], { windowsHide: true }, () => {
      execFile("taskkill", ["/F", "/IM", "ollama.exe", "/T"], { windowsHide: true }, () => resolve());
    });
  });
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 400));
    if (!(await isRunning())) return { ok: true, note: "关掉了（判断自动回到云端）" };
  }
  return { ok: false, note: "没关干净，可能有别的程序把它拉起来了" };
}

export async function localModelStatus(): Promise<LocalModelStatus> {
  const cfg = localJudgeConfig();
  const installed = !!ollamaExe();
  const running = installed && await isRunning(cfg.host);
  const autostart = installed && await getAutostart();

  let modelReady = false;
  let onGpu: boolean | null = null;
  let note: string;
  if (!installed) note = "这台电脑还没装 ollama";
  else if (!running) note = "ollama 没在跑——判断全走云端";
  else {
    const p = await probeLocalJudge(cfg);
    modelReady = p.ok;
    onGpu = p.onGpu ?? null;
    note = p.note;
  }
  return { installed, running, modelReady, onGpu, model: cfg.model, judgeOn, privateViaCloud, privacyBlocksCloud: privateViaCloud && privacyOn(), autostart, note };
}

export function privateViaCloudSetting(): boolean { return privateViaCloud; }
