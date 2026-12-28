import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { userEnvVar } from "../localModel";

export interface Gpu { name: string; vendor: "nvidia" | "amd" | "intel" | "other";  vramMB: number | null }
export interface Hardware {
  gpus: Gpu[];
  ramMB: number;
  cores: number;
  modelDir: string;
  diskFreeMB: number | null;
  ollamaInstalled: boolean;
}

function run(cmd: string, args: string[], timeoutMs = 8000): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: timeoutMs }, (err, stdout) => resolve(err ? "" : String(stdout)));
  });
}

export function parseNvidiaSmi(out: string): Gpu[] {
  return out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const [name, mem] = l.split(",").map((s) => s.trim());
    const v = Number(mem);
    return { name, vendor: "nvidia" as const, vramMB: Number.isFinite(v) && v > 0 ? v : null };
  }).filter((g) => g.name);
}

export function parseVideoControllers(json: string): Gpu[] {
  let arr: unknown;
  try { arr = JSON.parse(json); } catch { return []; }
  const list = (Array.isArray(arr) ? arr : arr ? [arr] : []) as { Name?: string; AdapterCompatibility?: string }[];
  return list.map((c) => {
    const name = String(c.Name ?? "").trim(), maker = `${c.AdapterCompatibility ?? ""} ${name}`.toLowerCase();
    const vendor: Gpu["vendor"] = /nvidia/.test(maker) ? "nvidia" : /amd|advanced micro|radeon/.test(maker) ? "amd" : /intel/.test(maker) ? "intel" : "other";
    return { name, vendor, vramMB: null };
  }).filter((g) => g.name && g.vendor !== "other" && !/virtual|remote|basic display|mirror/i.test(g.name));
}

export function ollamaModelDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.OLLAMA_MODELS?.trim() || path.join(os.homedir(), ".ollama", "models");
}

function freeMB(dir: string): number | null {
  let d = dir;
  for (let i = 0; i < 10 && !fs.existsSync(d); i++) d = path.dirname(d);
  try { const s = fs.statfsSync(d); return Math.floor((s.bavail * s.bsize) / 1048576); } catch { return null; }
}

export async function probeHardware(ollamaInstalled: boolean): Promise<Hardware> {
  let gpus = parseNvidiaSmi(await run("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]));
  const others = parseVideoControllers(await run("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_VideoController | Select-Object Name, AdapterCompatibility | ConvertTo-Json -Compress"]));
  gpus = [...gpus, ...others.filter((g) => g.vendor !== "nvidia" || !gpus.length)];
  const modelDir = ollamaModelDir({ ...process.env, OLLAMA_MODELS: process.env.OLLAMA_MODELS || await userEnvVar("OLLAMA_MODELS") });
  return { gpus, ramMB: Math.floor(os.totalmem() / 1048576), cores: os.cpus().length, modelDir, diskFreeMB: freeMB(modelDir), ollamaInstalled };
}

export const LOCAL_MODELS = {
  big: { model: "qwen3.5:4b", sizeMB: 3300, vramMB: 6000 },
  small: { model: "qwen3.5:2b", sizeMB: 2700, vramMB: 3500 },
} as const;
const INSTALL_SLACK_MB = 2000;

export interface LocalOption {
  ok: boolean;
  model: string;
  slow: boolean;
  why: string;
  needInstall: boolean;
}
export interface Recommendation {
  recommended: "local" | "cloud";
  local: LocalOption;
  cloud: { why: string };
  summary: string;
}

export function recommend(hw: Hardware): Recommendation {
  const nv = hw.gpus.filter((g) => g.vendor === "nvidia" && g.vramMB !== null).sort((a, b) => (b.vramMB ?? 0) - (a.vramMB ?? 0))[0];
  const vram = nv?.vramMB ?? 0;
  const pick = vram >= LOCAL_MODELS.big.vramMB ? LOCAL_MODELS.big : LOCAL_MODELS.small;
  const needInstall = !hw.ollamaInstalled;
  const needDisk = pick.sizeMB + (needInstall ? INSTALL_SLACK_MB : 500);
  const cloud = { why: "用 DeepSeek（必填）和硅基流动（可选，判断器先走它、免费）的 API；不吃这台电脑的显卡和硬盘，要联网" };
  const diskShort = hw.diskFreeMB !== null && hw.diskFreeMB < needDisk;
  const diskWhy = diskShort ? `模型要放的 ${path.parse(hw.modelDir).root || hw.modelDir} 只剩 ${(hw.diskFreeMB! / 1024).toFixed(1)}GB，至少要 ${(needDisk / 1024).toFixed(1)}GB` : "";

  if (hw.ramMB < 8000) {
    const local = { ok: false, model: pick.model, slow: true, needInstall, why: `内存只有 ${(hw.ramMB / 1024).toFixed(0)}GB，跑不动本机模型` };
    return { recommended: "cloud", local, cloud, summary: `推荐云端：${local.why}` };
  }
  if (vram >= LOCAL_MODELS.small.vramMB) {
    const local = { ok: !diskShort, model: pick.model, slow: false, needInstall, why: diskShort ? diskWhy : `${nv!.name} 显存 ${(vram / 1024).toFixed(0)}GB，能用显卡跑 ${pick.model}` };
    return diskShort
      ? { recommended: "cloud", local, cloud, summary: `显卡够用，但${diskWhy}；腾出空间后可以改用本机` }
      : { recommended: "local", local, cloud, summary: `推荐本机：${local.why}${needInstall ? "（要先装 ollama，点一下自动装）" : ""}；判断走本机，隐私的东西不出这台电脑` };
  }
  const slowOk = hw.ramMB >= 16000 && !diskShort;
  const hasOther = hw.gpus.some((g) => g.vendor === "amd" || (g.vendor === "nvidia" && g.vramMB === null));
  const local = {
    ok: slowOk, model: LOCAL_MODELS.small.model, slow: true, needInstall,
    why: diskShort ? diskWhy : slowOk ? `${hasOther ? "显卡用不上（不是 NVIDIA 或问不出显存）" : "没有独立显卡"}，只能用 CPU 跑，一句判断要一两秒` : "没有能用的显卡、内存也不到 16GB",
  };
  return { recommended: "cloud", local, cloud, summary: `推荐云端：${local.why}${slowOk ? "；想要隐私的东西不出这台电脑，也可以选本机（慢）" : ""}` };
}
