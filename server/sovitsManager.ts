import fs from "node:fs";
import path from "node:path";
import { enginesDir } from "./paths";
import { spawn, type ChildProcess } from "node:child_process";
import { registerShutdownHook } from "./system/shutdown";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { loadOptionalPackage } from "./system/optionalModules";
import type { SovitsStatus, SovitsInstallState } from "../shared/protocol";
import { patchSovits, sovitsHealth, applySovitsWeights, sovitsWarmup } from "./tts";

const ENGINE_DIR = path.join(enginesDir(), "gpt-sovits");
const INSTALL_JSON = path.join(ENGINE_DIR, "install.json");
const MODELS_DIR = path.join(enginesDir(), "models");
const PORT = 9880;

const VERSION = "GPT-SoVITS-v2pro-20250604";
const PKG_FILE = `${VERSION}.7z`;
const MIRRORS = [
  `https://hf-mirror.com/lj1995/GPT-SoVITS-windows-package/resolve/main/${PKG_FILE}?download=true`,
  `https://huggingface.co/lj1995/GPT-SoVITS-windows-package/resolve/main/${PKG_FILE}?download=true`,
];

let status: SovitsStatus = { state: "not_installed", version: VERSION };
let notify: (s: SovitsStatus) => void = () => {};
let child: ChildProcess | null = null;
let apiRoot = "";
let downloadAbort: AbortController | null = null;
let busy = false;

export function onSovitsStatus(fn: (s: SovitsStatus) => void): void { notify = fn; }
export function getSovitsStatus(): SovitsStatus { return status; }

function setStatus(p: Partial<SovitsStatus>): void {
  status = { ...status, ...p };
  try { notify(status); } catch {  }
}
function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }
const mb = (bytes: number) => Math.round(bytes / 1048576);

export function initSovits(): void {
  try {
    const rec = JSON.parse(fs.readFileSync(INSTALL_JSON, "utf8"));
    if (rec?.root && fs.existsSync(path.join(rec.root, "api_v2.py"))) {
      apiRoot = rec.root;
      setStatus({ state: "installed", version: rec.version || VERSION, detail: "已安装（未运行）" });
      return;
    }
  } catch {  }
  setStatus({ state: "not_installed", detail: "尚未安装", version: VERSION });
}

export async function installSovits(): Promise<void> {
  if (busy) return;
  if (status.state === "running" || status.state === "installed") { await startSovits(); return; }
  busy = true;
  try {
    fs.mkdirSync(ENGINE_DIR, { recursive: true });
    const archive = path.join(ENGINE_DIR, PKG_FILE);

    if (!fs.existsSync(archive)) {
      setStatus({ state: "downloading", progress: 0, detail: "开始下载整合包（约 8GB）…", downloadedMB: 0, totalMB: 0 });
      await download(archive);
    }

    setStatus({ state: "extracting", progress: 0, detail: "解压中（约 15GB，稍久，别关）…" });
    const extractDir = path.join(ENGINE_DIR, "unpacked");
    try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch {  }
    fs.mkdirSync(extractDir, { recursive: true });
    await extract(archive, extractDir);

    const root = findApiRoot(extractDir);
    if (!root) throw new Error("解压完没找到 api_v2.py，整合包结构可能变了");
    apiRoot = root;
    fs.writeFileSync(INSTALL_JSON, JSON.stringify({ version: VERSION, root }, null, 2));
    try { fs.unlinkSync(archive); } catch {  }

    setStatus({ state: "installed", progress: 100, detail: "安装完成，正在启动…" });
    busy = false;
    await startSovits();
  } catch (e: any) {
    busy = false;
    if (e?.name === "AbortError") { setStatus({ state: "not_installed", detail: "已取消下载（下次继续）" }); return; }
    setStatus({ state: "error", detail: "安装失败：" + (e?.message ?? e) });
  }
}

export function cancelInstall(): void {
  if (downloadAbort) downloadAbort.abort();
}

async function download(dest: string): Promise<void> {
  const part = dest + ".part";
  const MAX = 8;
  let lastReport = 0;
  for (let attempt = 1; attempt <= MAX; attempt++) {
    let have = 0;
    try { have = fs.statSync(part).size; } catch { have = 0; }
    const url = MIRRORS[(attempt - 1) % MIRRORS.length];
    downloadAbort = new AbortController();
    try {
      const headers: Record<string, string> = {};
      if (have > 0) headers["Range"] = `bytes=${have}-`;
      const resp = await fetch(url, { headers, signal: downloadAbort.signal, redirect: "follow" });
      if (have > 0 && resp.status === 200) { have = 0; try { fs.unlinkSync(part); } catch {  } }
      else if (have > 0 && resp.status !== 206) throw new Error(`HTTP ${resp.status}`);
      else if (have === 0 && resp.status !== 200) throw new Error(`HTTP ${resp.status}`);
      if (!resp.body) throw new Error("无响应体");

      let total = 0;
      const cr = resp.headers.get("content-range");
      const m = cr && cr.match(/\/(\d+)\s*$/);
      if (m) total = Number(m[1]);
      else total = have + Number(resp.headers.get("content-length") || 0);

      let recv = have;
      const counter = new Transform({
        transform(chunk, _enc, cb) {
          recv += chunk.length;
          const now = Date.now();
          if (now - lastReport > 500) {
            lastReport = now;
            setStatus({ state: "downloading", downloadedMB: mb(recv), totalMB: mb(total), progress: total ? Math.floor((recv / total) * 100) : 0, detail: `下载中 ${mb(recv)} / ${mb(total)} MB` });
          }
          cb(null, chunk);
        },
      });
      const out = fs.createWriteStream(part, { flags: have > 0 ? "a" : "w" });
      await pipeline(Readable.fromWeb(resp.body as any), counter, out);

      const size = fs.statSync(part).size;
      if (total > 0 && size < total) throw new Error("下载不完整，续传");
      fs.renameSync(part, dest);
      setStatus({ downloadedMB: mb(size), totalMB: mb(size), progress: 100 });
      return;
    } catch (e: any) {
      if (e?.name === "AbortError") throw e;
      if (attempt === MAX) throw new Error(`下载失败（重试 ${MAX} 次）：${e?.message ?? e}`);
      setStatus({ detail: `网络中断，第 ${attempt}/${MAX} 次重试中…` });
      await sleep(Math.min(8000, attempt * 1500));
    } finally {
      downloadAbort = null;
    }
  }
}

function extract(archive: string, destDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const Seven = loadOptionalPackage<any>("node-7z", "local-connectors");
    const sevenBin = loadOptionalPackage<{ path7za?: string }>("7zip-bin", "local-connectors");
    if (!Seven?.extractFull || !sevenBin?.path7za) {
      reject(new Error("解压 GPT-SoVITS 7z 整合包需先在控制台「设置 → 模块与模型」安装「本机文件与文档索引」模块。"));
      return;
    }
    let lastReport = 0;
    const stream = Seven.extractFull(archive, destDir, { $bin: sevenBin.path7za, $progress: true });
    stream.on("progress", (p: { percent?: number }) => {
      const now = Date.now();
      if (typeof p.percent === "number" && now - lastReport > 500) {
        lastReport = now;
        setStatus({ state: "extracting", progress: Math.floor(p.percent), detail: `解压中 ${Math.floor(p.percent)}%…` });
      }
    });
    stream.on("end", () => resolve());
    stream.on("error", (e: unknown) => reject(e));
  });
}

function findApiRoot(base: string): string | null {
  if (fs.existsSync(path.join(base, "api_v2.py"))) return base;
  for (const name of fs.readdirSync(base)) {
    const p = path.join(base, name);
    try {
      if (fs.statSync(p).isDirectory() && fs.existsSync(path.join(p, "api_v2.py"))) return p;
    } catch {  }
  }
  return null;
}

export async function startSovits(): Promise<void> {
  if (!apiRoot || !fs.existsSync(path.join(apiRoot, "api_v2.py"))) { setStatus({ state: "not_installed", detail: "还没安装" }); return; }
  if (child) { setStatus({ state: "running", detail: "已在运行" }); return; }
  const pre = await sovitsHealth();
  if (pre.ok) { patchSovits({ baseUrl: `http://127.0.0.1:${PORT}` }); setStatus({ state: "running", detail: "运行中 ✅" }); void applySovitsWeights().then(() => sovitsWarmup(true)); return; }
  const py = path.join(apiRoot, "runtime", "python.exe");
  const exe = fs.existsSync(py) ? py : "python";
  setStatus({ state: "starting", detail: "正在启动引擎（首次要加载模型，约 1~2 分钟）…" });
  try {
    child = spawn(exe, ["api_v2.py", "-a", "127.0.0.1", "-p", String(PORT)], { cwd: apiRoot, windowsHide: true });
  } catch (e: any) {
    child = null; setStatus({ state: "error", detail: "启动失败：" + (e?.message ?? e) }); return;
  }
  child.stdout?.on("data", (d) => console.log("[SoVITS]", String(d).trim().slice(0, 300)));
  child.stderr?.on("data", (d) => console.log("[SoVITS]", String(d).trim().slice(0, 300)));
  child.on("exit", (code) => {
    child = null;
    if (status.state === "running" || status.state === "starting") setStatus({ state: "installed", detail: `引擎已退出（code ${code}）` });
  });

  patchSovits({ baseUrl: `http://127.0.0.1:${PORT}` });
  for (let i = 0; i < 75; i++) {
    if (!child) return;
    const h = await sovitsHealth();
    if (h.ok) {
      setStatus({ state: "running", detail: "运行中 ✅" });
      void applySovitsWeights().then(() => sovitsWarmup(true));
      return;
    }
    await sleep(2000);
  }
  setStatus({ state: "starting", detail: "启动较慢，仍在等待引擎就绪…（可稍后再看）" });
}

export function stopSovits(): void {
  killChild();
  setStatus({ state: "installed", detail: "已停止" });
}

function killChild(): void {
  if (!child || child.pid == null) { child = null; return; }
  const pid = child.pid;
  child = null;
  try {
    if (process.platform === "win32") spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
    else process.kill(pid, "SIGTERM");
  } catch {  }
}

export async function uninstallSovits(): Promise<void> {
  killChild();
  try { fs.rmSync(ENGINE_DIR, { recursive: true, force: true }); } catch {  }
  apiRoot = "";
  setStatus({ state: "not_installed", detail: "已卸载", version: VERSION });
}

export async function ensureRunning(): Promise<void> {
  if (status.state === "installed") await startSovits();
}

export function scanModels(): { dir: string; gpt: string[]; sovits: string[] } {
  try { fs.mkdirSync(MODELS_DIR, { recursive: true }); } catch {  }
  const gpt: string[] = [];
  const sovits: string[] = [];
  try {
    for (const f of fs.readdirSync(MODELS_DIR)) {
      const low = f.toLowerCase();
      if (low.endsWith(".ckpt")) gpt.push(f);
      else if (low.endsWith(".pth")) sovits.push(f);
    }
  } catch {  }
  return { dir: MODELS_DIR, gpt, sovits };
}
export function resolveModelPath(file: string): string {
  return file ? path.join(MODELS_DIR, file) : "";
}
export function openModelsDir(): void {
  try { fs.mkdirSync(MODELS_DIR, { recursive: true }); } catch {  }
  if (process.platform !== "win32") return;
  const ps = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type @"
using System; using System.Runtime.InteropServices;
public class FG {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
}
"@
function Find-Win {
  @((New-Object -ComObject Shell.Application).Windows() | Where-Object { $_.LocationURL -match 'engines/models' })
}
$w = Find-Win
if (-not $w.Count) {
  Start-Process explorer.exe -ArgumentList '${MODELS_DIR.replace(/'/g, "''")}'
  for ($i = 0; $i -lt 20 -and -not $w.Count; $i++) { Start-Sleep -Milliseconds 200; $w = Find-Win }
}
if ($w.Count) {
  $h = [IntPtr]$w[$w.Count - 1].HWND
  [FG]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
  [FG]::ShowWindow($h, 9) | Out-Null
  [FG]::SetForegroundWindow($h) | Out-Null
  [FG]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
}
`;
  try { spawn("powershell", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", ps], { windowsHide: true }); } catch {  }
}
export function isInstalled(): boolean { return status.state === "installed" || status.state === "running" || status.state === "starting"; }

registerShutdownHook("sovits_child", () => killChild());
