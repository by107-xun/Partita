import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface FfmpegCandidate { path: string; mb: number; version: string; hevc: boolean }

const MIN_BYTES = 5 * 1024 * 1024;
const SKIP = new Set(["windows", "$recycle.bin", "system volume information", "node_modules", "programdata", ".git", "winsxs"]);

export function toolFfmpegTarget(toolPath: string): string | null {
  const p = (toolPath || "").trim().replace(/^"|"$/g, "");
  if (!p) return null;
  const dir = /\.exe$/i.test(p) ? path.dirname(p) : p;
  return path.join(dir, "tools", "ffmpeg.exe");
}

export function toolFfmpegNow(toolPath: string): string {
  const t = toolFfmpegTarget(toolPath);
  try { return t && fs.statSync(t).size >= MIN_BYTES ? t : ""; } catch { return ""; }
}

export function defaultFfmpegRoots(): { dir: string; depth: number }[] {
  const out: { dir: string; depth: number }[] = [];
  const env = process.env;
  for (const d of [env.APPDATA, env.LOCALAPPDATA, env.ProgramFiles, env["ProgramFiles(x86)"]]) if (d) out.push({ dir: d, depth: 3 });
  for (const letter of "CDEFG") {
    const root = `${letter}:\\`;
    if (fs.existsSync(root)) out.push({ dir: root, depth: 4 });
  }
  out.push({ dir: path.join(os.homedir(), "Desktop"), depth: 3 });
  return out;
}

export async function findFfmpegFiles(roots = defaultFfmpegRoots(), budgetMs = 15_000, maxHits = 15): Promise<string[]> {
  const deadline = Date.now() + budgetMs;
  const hits: string[] = [];
  const seen = new Map<string, number>();
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth < 0 || hits.length >= maxHits || Date.now() > deadline) return;
    const key = dir.toLowerCase();
    if ((seen.get(key) ?? -1) >= depth) return;
    seen.set(key, depth);
    let ents: fs.Dirent[];
    try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.isFile() && e.name.toLowerCase() === "ffmpeg.exe") {
        const full = path.join(dir, e.name);
        try { if (!hits.includes(full) && (await fs.promises.stat(full)).size >= MIN_BYTES) hits.push(full); } catch {  }
      }
    }
    for (const e of ents) {
      if (!e.isDirectory() || SKIP.has(e.name.toLowerCase())) continue;
      await walk(path.join(dir, e.name), depth - 1);
    }
  };
  await Promise.all(roots.map((r) => walk(r.dir, r.depth)));
  return hits;
}

function run(exe: string, args: string[], timeoutMs = 15_000): Promise<string> {
  return new Promise((resolve) => {
    execFile(exe, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (_e, out, err) => resolve(`${out}\n${err}`));
  });
}

export async function probeFfmpeg(exe: string): Promise<FfmpegCandidate> {
  let mb = 0;
  try { mb = Math.round(fs.statSync(exe).size / 1024 / 1024 * 10) / 10; } catch {  }
  const ver = (await run(exe, ["-hide_banner", "-version"])).match(/ffmpeg version (\S+)/)?.[1] ?? "";
  const hevc = ver ? /^\s*V\S*\s+hevc\s/m.test(await run(exe, ["-hide_banner", "-decoders"])) : false;
  return { path: exe, mb, version: ver, hevc };
}

export async function probeAll(files: readonly string[]): Promise<FfmpegCandidate[]> {
  const out: FfmpegCandidate[] = [];
  for (const f of files) out.push(await probeFfmpeg(f));
  return rankFfmpeg(out);
}

export function rankFfmpeg(list: FfmpegCandidate[]): FfmpegCandidate[] {
  const major = (v: string) => Number(v.match(/^n?(\d+)/)?.[1] ?? 0);
  return [...list].sort((a, b) => Number(b.hevc) - Number(a.hevc) || major(b.version) - major(a.version));
}

export async function downloadFfmpegViaTool(dashboardUrl: string, onProgress: (text: string) => void, timeoutMs = 15 * 60_000): Promise<{ ok: boolean; msg: string }> {
  try {
    const r = await fetch(`${dashboardUrl.replace(/\/+$/, "")}/api/wxgf/install-ffmpeg`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok || !r.body) return { ok: false, msg: `微信工具没接这个活（HTTP ${r.status}），可能是版本太老` };
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    let lastShown = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line.startsWith("data:")) continue;
        let ev: { stage?: string; detail?: string; message?: string; progress?: number };
        try { ev = JSON.parse(line.slice(5)); } catch { continue; }
        if (ev.stage === "done") return { ok: true, msg: "ffmpeg 下载装好了，下一张图就能解出原图。" };
        if (ev.stage === "error") return { ok: false, msg: ev.message || "下载失败" };
        if (ev.detail && Date.now() - lastShown > 1500) { lastShown = Date.now(); onProgress(ev.detail); }
      }
    }
    return { ok: false, msg: "下载中途断了，没说完成" };
  } catch (e) {
    return { ok: false, msg: `下载没成：${e instanceof Error ? e.message : String(e)}` };
  }
}

export function installFfmpegForTool(src: string, toolPath: string): { ok: boolean; msg: string } {
  const target = toolFfmpegTarget(toolPath);
  if (!target) return { ok: false, msg: "还不知道微信工具放在哪，先在上面填「工具位置」" };
  try {
    if (fs.statSync(src).size < MIN_BYTES) return { ok: false, msg: "这个 ffmpeg.exe 太小了，不像能用的" };
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(src, target);
    return { ok: true, msg: `配好了：已复制到 ${target}。工具不用重启，下一张图就能解出原图。` };
  } catch (e) {
    return { ok: false, msg: `复制失败：${e instanceof Error ? e.message : String(e)}` };
  }
}
