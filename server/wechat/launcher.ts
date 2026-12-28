import { spawn, execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dataPath } from "../paths";

export interface ToolLaunch { cmd: string; args: string[]; cwd: string;  how: "exe" | "源码" }

const EXE = "wechat_exp.exe";
const MARKERS = ["wechat_exp.spec", EXE];

export function resolveToolLaunch(toolPath: string, exists: (p: string) => boolean = fs.existsSync): ToolLaunch | null {
  const p = (toolPath || "").trim().replace(/^"|"$/g, "");
  if (!p) return null;
  if (/\.exe$/i.test(p)) return exists(p) ? { cmd: p, args: [], cwd: path.dirname(p), how: "exe" } : null;
  const exe = path.join(p, EXE);
  if (exists(exe)) return { cmd: exe, args: [], cwd: p, how: "exe" };
  if (exists(path.join(p, "src", "main.py"))) {
    const venv = path.join(p, ".venv", "Scripts", "python.exe");
    return { cmd: exists(venv) ? venv : "python", args: [path.join("src", "main.py")], cwd: p, how: "源码" };
  }
  return null;
}

export function detectToolDirs(starts: readonly string[] = defaultSearchRoots(), maxHits = 5): string[] {
  const hits: string[] = [];
  const seen = new Set<string>();
  const look = (dir: string, depth: number) => {
    if (hits.length >= maxHits || depth < 0) return;
    const key = dir.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    let names: fs.Dirent[];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (names.some((d) => d.isFile() && MARKERS.includes(d.name))) { hits.push(dir); return; }
    for (const d of names) {
      if (!d.isDirectory() || d.name.startsWith(".") || d.name === "node_modules") continue;
      look(path.join(dir, d.name), depth - 1);
    }
  };
  for (const s of starts) look(s, 2);
  return hits;
}

function defaultSearchRoots(): string[] {
  const roots: string[] = [];
  let d = process.cwd();
  for (let i = 0; i < 3; i++) { d = path.dirname(d); roots.push(d); }
  const home = os.homedir();
  roots.push(path.join(home, "Desktop"), path.join(home, "Downloads"));
  return roots;
}

function pidFile(): string { return dataPath("wechat-tool.pid"); }
function logFile(): string { return dataPath("wechat-tool.log"); }

function readPid(): number | null {
  try { const n = Number(fs.readFileSync(pidFile(), "utf8").trim()); return Number.isInteger(n) && n > 0 ? n : null; } catch { return null; }
}
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
export function ourToolPid(): number | null {
  const pid = readPid();
  return pid && alive(pid) ? pid : null;
}

export async function dashboardUp(dashboardUrl: string, timeoutMs = 2500): Promise<boolean> {
  try {
    const r = await fetch(dashboardUrl.replace(/\/+$/, "") + "/", { signal: AbortSignal.timeout(timeoutMs) });
    return r.status < 500;
  } catch { return false; }
}

export interface StartResult { ok: boolean; already?: boolean; msg: string }

let starting: Promise<StartResult> | null = null;

export function startWechatTool(toolPath: string, dashboardUrl: string, waitMs = 30_000): Promise<StartResult> {
  if (!starting) starting = doStart(toolPath, dashboardUrl, waitMs).finally(() => { starting = null; });
  return starting;
}

async function doStart(toolPath: string, dashboardUrl: string, waitMs: number): Promise<StartResult> {
  if (await dashboardUp(dashboardUrl)) return { ok: true, already: true, msg: "微信工具已经在跑了" };
  const running = ourToolPid();
  if (running) {
    const ok = await waitDashboard(dashboardUrl, waitMs, running);
    return ok !== null
      ? { ok: true, already: true, msg: `微信工具已经在跑了（等了 ${ok} 秒才答话）` }
      : { ok: false, already: true, msg: `微信工具在跑（pid ${running}），但 ${Math.round(waitMs / 1000)} 秒没答话，可能在忙；没再起一份` };
  }
  const launch = resolveToolLaunch(toolPath);
  if (!launch) return { ok: false, msg: toolPath ? `在「${toolPath}」没认出微信工具（要有 wechat_exp.exe 或 src/main.py）` : "还没告诉我微信工具放在哪" };
  const env = { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1", BROWSER: "cmd /c rem %s" };
  let pid: number | null;
  let spawnErr = "";
  try { pid = process.platform === "win32" ? await startHiddenWin(launch, env) : startPlain(launch, env); }
  catch (e) { pid = null; spawnErr = e instanceof Error ? e.message : String(e); }
  if (!pid) return { ok: false, msg: `微信工具没起来${spawnErr ? `：${spawnErr}` : ""}` };
  try { fs.writeFileSync(pidFile(), String(pid), "utf8"); } catch {  }
  console.log(`[微信·工具] 拉起（${launch.how}）：${launch.cmd} ${launch.args.join(" ")}｜pid ${pid}`);

  const t0 = Date.now();
  const up = await waitDashboard(dashboardUrl, waitMs, pid);
  if (up !== null) return { ok: true, msg: `微信工具起来了（${up} 秒）` };
  if (!alive(pid)) { const tail = logTail(); return { ok: false, msg: `微信工具一启动就退出了${tail ? `：${tail}` : ""}` }; }
  return { ok: false, msg: `微信工具起了 ${Math.round((Date.now() - t0) / 1000)} 秒仪表盘还没答话，可能还在加载；日志在 ${logFile()}` };
}

async function waitDashboard(dashboardUrl: string, waitMs: number, pid: number): Promise<number | null> {
  const t0 = Date.now();
  while (Date.now() - t0 < waitMs) {
    await new Promise((r) => setTimeout(r, 1000));
    if (!alive(pid)) return null;
    if (await dashboardUp(dashboardUrl, 1500)) return Math.round((Date.now() - t0) / 1000);
  }
  return null;
}

function startHiddenWin(launch: ToolLaunch, env: NodeJS.ProcessEnv): Promise<number | null> {
  return Promise.resolve(startPlain(launch, env));
}

function startPlain(launch: ToolLaunch, env: NodeJS.ProcessEnv): number | null {
  let out: number;
  try { out = fs.openSync(logFile(), "w"); } catch { out = -1; }
  const child = spawn(launch.cmd, launch.args, { cwd: launch.cwd, detached: true, windowsHide: true, stdio: ["ignore", out >= 0 ? out : "ignore", out >= 0 ? out : "ignore"], env });
  child.on("error", () => {  });
  child.unref();
  if (out >= 0) try { fs.closeSync(out); } catch {  }
  return child.pid ?? null;
}

function logTail(): string {
  try {
    const lines = fs.readFileSync(logFile(), "utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return (lines.at(-1) ?? "").slice(0, 160);
  } catch { return ""; }
}

export async function stopWechatTool(dashboardUrl: string): Promise<StartResult> {
  const pid = ourToolPid();
  if (!pid) {
    return (await dashboardUp(dashboardUrl))
      ? { ok: false, msg: "微信工具是在别处打开的（不是从这儿起的），去它自己的窗口关" }
      : { ok: true, msg: "微信工具本来就没在跑" };
  }
  await new Promise<void>((resolve) => execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => resolve()));
  try { fs.unlinkSync(pidFile()); } catch {  }
  console.log(`[微信·工具] 停了（pid ${pid}）`);
  return { ok: true, msg: "微信工具停了" };
}
