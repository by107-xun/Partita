import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { cachePath } from "./paths";

const envDir = (): string => cachePath("edge-tts-py");
const venvPython = (): string => path.join(envDir(), process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const PACKAGE = "edge-tts>=7.3.1";

const HELPER = `import sys, json, base64, asyncio, threading
import edge_tts

def main():
    loop = asyncio.new_event_loop()

    def emit(o):
        sys.stdout.write(json.dumps(o) + "\\n")
        sys.stdout.flush()

    async def one(job):
        try:
            buf = bytearray()
            async for c in edge_tts.Communicate(job["text"], job["voice"]).stream():
                if c["type"] == "audio":
                    buf += c["data"]
            emit({"id": job["id"], "b64": base64.b64encode(bytes(buf)).decode()})
        except Exception as e:
            emit({"id": job.get("id"), "error": f"{type(e).__name__}: {e}"})

    def reader():
        for line in sys.stdin:
            try:
                job = json.loads(line)
            except Exception:
                continue
            asyncio.run_coroutine_threadsafe(one(job), loop)
        loop.call_soon_threadsafe(loop.stop)

    threading.Thread(target=reader, daemon=True).start()
    loop.run_forever()

main()
`;

function run(cmd: string, args: string[], timeoutMs: number): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    let out = "";
    let child: ChildProcess;
    try { child = spawn(cmd, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }); }
    catch (e) { resolve({ code: -1, out: String(e) }); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch {  } }, timeoutMs);
    child.stdout?.on("data", (d: Buffer) => { out = (out + d).slice(-4000); });
    child.stderr?.on("data", (d: Buffer) => { out = (out + d).slice(-4000); });
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: -1, out: String(e) }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

async function findPython(): Promise<string[] | null> {
  for (const c of [["py", "-3"], ["python"], ["python3"]]) {
    const r = await run(c[0], [...c.slice(1), "-c", "import sys;print(sys.version_info>=(3,9))"], 15_000);
    if (r.code === 0 && r.out.trim().endsWith("True")) return c;
  }
  return null;
}

let preparing: Promise<boolean> | null = null;
let failedAt = 0;
export function edgePyPrepare(): Promise<boolean> {
  if (preparing) return preparing;
  if (failedAt && Date.now() - failedAt < 10 * 60_000) return Promise.resolve(false);
  preparing = (async () => {
    if (fs.existsSync(venvPython()) && (await run(venvPython(), ["-c", "import edge_tts"], 30_000)).code === 0) return true;
    const sys = await findPython();
    if (!sys) { console.warn("[大脑] 微软 TTS 的 Python 后备用不了：本机没找到 Python 3.9+"); return false; }
    console.log("[大脑] 微软 TTS：第一次用 Python 版，正在装 edge-tts（独立环境，一两分钟）…");
    if (!fs.existsSync(venvPython())) {
      const r = await run(sys[0], [...sys.slice(1), "-m", "venv", envDir()], 120_000);
      if (r.code !== 0) { console.warn("[大脑] 建 Python 环境失败：", r.out.trim().split(/\r?\n/).pop()); return false; }
    }
    for (const index of [[], ["-i", "https://mirrors.aliyun.com/pypi/simple/"]]) {
      const r = await run(venvPython(), ["-m", "pip", "install", "-q", "--disable-pip-version-check", ...index, PACKAGE], 300_000);
      if (r.code === 0) { console.log("[大脑] edge-tts 装好了"); return true; }
      console.warn("[大脑] 装 edge-tts 没成：", r.out.trim().split(/\r?\n/).pop());
    }
    return false;
  })().then((ok) => { if (!ok) failedAt = Date.now(); preparing = ok ? Promise.resolve(true) : null; return ok; });
  return preparing;
}

let proc: ChildProcess | null = null;
let seq = 0;
const waiting = new Map<string, { resolve: (b64: string) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

function helper(): ChildProcess {
  if (proc) return proc;
  const file = path.join(envDir(), "partita_tts.py");
  fs.writeFileSync(file, HELPER, "utf8");
  const child = spawn(venvPython(), ["-u", file], {
    windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, PYTHONIOENCODING: "utf-8" },
  });
  proc = child;
  let buf = "", err = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/); buf = lines.pop() ?? "";
    for (const line of lines) {
      let o: { id?: string; b64?: string; error?: string };
      try { o = JSON.parse(line); } catch { continue; }
      const w = o.id ? waiting.get(o.id) : undefined;
      if (!w) continue;
      waiting.delete(o.id!); clearTimeout(w.timer);
      if (o.b64) w.resolve(o.b64); else w.reject(new Error(o.error || "空音频"));
    }
  });
  child.stderr?.on("data", (d: Buffer) => { err = (err + d).slice(-2000); });
  child.stdin?.on("error", () => {  });
  child.on("close", () => {
    if (proc === child) proc = null;
    for (const [id, w] of waiting) { clearTimeout(w.timer); w.reject(new Error(`Python 合成进程退出了：${err.trim().split(/\r?\n/).pop() ?? ""}`)); waiting.delete(id); }
  });
  return child;
}

export function edgePySynth(text: string, voice: string, timeoutMs = 20_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const id = `t${++seq}`;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error("Python 合成超时")); }, timeoutMs);
    waiting.set(id, { resolve, reject, timer });
    helper().stdin?.write(`${JSON.stringify({ id, text, voice })}\n`);
  });
}
