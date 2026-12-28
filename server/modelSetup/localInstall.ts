import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { cacheDir } from "../paths";
import { localJudgeConfig, probeLocalJudge } from "../judge/LocalJudge";
import { isRunning, ollamaExe, setLocalJudgeOn, startLocalModel } from "../localModel";
import { upsertEnv, userEnvFile } from "./apiKeys";

export type InstallState = "idle" | "downloading" | "installing" | "starting" | "pulling" | "done" | "failed" | "cancelled";
export interface InstallStatus { state: InstallState; progress: number; detail: string; model: string }

const INSTALLER_URLS = [
  "https://ollama.com/download/OllamaSetup.exe",
  "https://github.com/ollama/ollama/releases/latest/download/OllamaSetup.exe",
];

let status: InstallStatus = { state: "idle", progress: 0, detail: "", model: "" };
let abort: AbortController | null = null;
let notify: ((s: InstallStatus) => void) | null = null;
export function onInstallStatus(fn: (s: InstallStatus) => void): void { notify = fn; }
export function installStatus(): InstallStatus { return status; }
function set(p: Partial<InstallStatus>): void {
  status = { ...status, ...p };
  notify?.(status);
}
const busy = () => ["downloading", "installing", "starting", "pulling"].includes(status.state);

export function parsePullLine(line: string): { done?: boolean; error?: string; pct?: number; detail?: string } {
  let j: { status?: string; total?: number; completed?: number; error?: string };
  try { j = JSON.parse(line); } catch { return {}; }
  if (j.error) return { error: j.error };
  if (j.status === "success") return { done: true, pct: 100, detail: "模型拉好了" };
  if (j.total && j.completed !== undefined) {
    const pct = Math.floor((j.completed / j.total) * 100);
    return { pct, detail: `拉模型 ${Math.round(j.completed / 1048576)} / ${Math.round(j.total / 1048576)} MB` };
  }
  return { detail: j.status ? `拉模型：${j.status}` : undefined };
}

async function download(dest: string, signal: AbortSignal): Promise<void> {
  const part = `${dest}.part`;
  for (let attempt = 0; attempt < 6; attempt++) {
    if (signal.aborted) throw new Error("取消了");
    let have = 0;
    try { have = fs.statSync(part).size; } catch { have = 0; }
    try {
      const resp = await fetch(INSTALLER_URLS[attempt % INSTALLER_URLS.length], { headers: have ? { Range: `bytes=${have}-` } : {}, signal, redirect: "follow" });
      if (have && resp.status === 200) { have = 0; fs.rmSync(part, { force: true }); }
      else if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      if (!resp.body) throw new Error("没有内容");
      const total = have + Number(resp.headers.get("content-length") || 0);
      let got = have, last = 0;
      const counter = new Transform({
        transform(chunk, _e, cb) {
          got += chunk.length;
          if (Date.now() - last > 500) { last = Date.now(); set({ progress: total ? Math.floor((got / total) * 100) : 0, detail: `下载 ollama ${Math.round(got / 1048576)} / ${Math.round(total / 1048576)} MB` }); }
          cb(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(resp.body as never), counter, fs.createWriteStream(part, { flags: have ? "a" : "w" }));
      if (total && fs.statSync(part).size < total) throw new Error("没下完，续传");
      fs.renameSync(part, dest);
      return;
    } catch (e) {
      if (signal.aborted) throw new Error("取消了");
      set({ detail: `下载断了（${e instanceof Error ? e.message : e}），第 ${attempt + 1} 次重试…` });
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  throw new Error("下载 ollama 失败（换了几个地址都没下成）");
}

function runInstaller(exe: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(exe, ["/VERYSILENT", "/NORESTART", "/SUPPRESSMSGBOXES"], { windowsHide: true, stdio: "ignore" });
    p.on("error", reject);
    p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`安装程序退出码 ${code}`))));
  });
}

async function pull(model: string, host: string, signal: AbortSignal): Promise<void> {
  const resp = await fetch(`${host}/api/pull`, { method: "POST", body: JSON.stringify({ model, stream: true }), signal });
  if (!resp.ok || !resp.body) throw new Error(`ollama 拉模型返回 ${resp.status}`);
  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buf = "", last = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const p = parsePullLine(buf.slice(0, i)); buf = buf.slice(i + 1);
      if (p.error) throw new Error(`拉模型出错：${p.error}`);
      if (p.done) return;
      if (Date.now() - last > 500 && (p.pct !== undefined || p.detail)) { last = Date.now(); set({ ...(p.pct !== undefined ? { progress: p.pct } : {}), ...(p.detail ? { detail: p.detail } : {}) }); }
    }
  }
  throw new Error("拉模型的连接断了，没等到 success");
}

export function startLocalSetup(model = localJudgeConfig().model): boolean {
  if (busy()) return false;
  abort = new AbortController();
  const signal = abort.signal;
  set({ state: "starting", progress: 0, detail: "准备…", model });
  void (async () => {
    try {
      if (!ollamaExe()) {
        const dir = path.join(cacheDir(), "downloads");
        fs.mkdirSync(dir, { recursive: true });
        const exe = path.join(dir, "OllamaSetup.exe");
        if (!fs.existsSync(exe)) { set({ state: "downloading", progress: 0, detail: "开始下载 ollama…" }); await download(exe, signal); }
        set({ state: "installing", progress: 0, detail: "安装 ollama（一两分钟，别关）…" });
        await runInstaller(exe);
        if (!ollamaExe()) throw new Error("装完了却找不到 ollama.exe");
      }
      set({ state: "starting", progress: 0, detail: "启动 ollama…" });
      const up = await startLocalModel();
      if (!up.ok && !(await isRunning())) throw new Error(`ollama 起不来：${up.note}`);
      set({ state: "pulling", progress: 0, detail: `拉模型 ${model}…` });
      await pull(model, localJudgeConfig().host, signal);
      const switched = model !== localJudgeConfig().model;
      if (switched) {
        const f = userEnvFile();
        let text = "";
        try { text = fs.readFileSync(f, "utf8"); } catch {  }
        fs.writeFileSync(`${f}.tmp`, upsertEnv(text, "PARTITA_LOCAL_JUDGE_MODEL", model), "utf8");
        fs.renameSync(`${f}.tmp`, f);
        process.env.PARTITA_LOCAL_JUDGE_MODEL = model;
      }
      setLocalJudgeOn(true);
      const probe = await probeLocalJudge({ ...localJudgeConfig(), model });
      const gpuNote = probe.onGpu === false ? "（⚠ 跑在 CPU 上，会慢十倍左右：显卡驱动 / CUDA 可能没认上）" : probe.onGpu ? "，跑在显卡上" : "";
      set({ state: "done", progress: 100, detail: `本机模型 ${model} 装好了，判断已经改走本机${gpuNote}${switched ? "；换了模型，重启一下大脑判断器和识图才用上它" : ""}` });
      console.log(`[模型] 本机装好：${model}${gpuNote}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      set(signal.aborted ? { state: "cancelled", detail: "取消了（判断照旧走云端）" } : { state: "failed", detail: `没装成：${msg}（判断照旧走云端）` });
      console.warn(`[模型] 本机没装成：${msg}`);
    } finally { abort = null; }
  })();
  return true;
}

export function cancelLocalSetup(): boolean {
  if (!abort || status.state === "installing") return false;
  abort.abort();
  return true;
}
