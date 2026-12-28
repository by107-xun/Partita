import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runLocalOcr as runRapidOrWinRtOcr } from "./vision/localOcr";

const OCR_WORKER_SCRIPT = [
  "$ProgressPreference = 'SilentlyContinue'",
  "[Console]::InputEncoding = [System.Text.Encoding]::UTF8",
  "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
  "Add-Type -AssemblyName System.Runtime.WindowsRuntime",
  "$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]",
  "function Await($WinRtTask, $ResultType) { $asTask = $asTaskGeneric.MakeGenericMethod($ResultType); $netTask = $asTask.Invoke($null, @($WinRtTask)); $netTask.Wait(8000) | Out-Null; $netTask.Result }",
  "[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime] | Out-Null",
  "[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null",
  "[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null",
  "[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null",
  "[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null",
  "[Windows.Globalization.Language,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null",
  "$engine = $null",
  "try { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('zh-Hans-CN')) } catch {}",
  "if (-not $engine) { try { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() } catch {} }",
  "if (-not $engine) { [Console]::Out.WriteLine('NO_ENGINE'); [Console]::Out.Flush(); exit 0 }",
  "[Console]::Out.WriteLine('READY')",
  "[Console]::Out.Flush()",
  "while (($line = [Console]::In.ReadLine()) -ne $null) {",
  "  $parts = $line.Split('|')",
  "  if ($parts.Length -lt 3 -or $parts[0] -ne 'OCR') { continue }",
  "  $id = $parts[1]",
  "  try {",
  "    $imgPath = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[2]))",
  "    $sf = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imgPath)) ([Windows.Storage.StorageFile])",
  "    $st = Await ($sf.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])",
  "    $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($st)) ([Windows.Graphics.Imaging.BitmapDecoder])",
  "    $bmp = Await ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])",
  "    $res = Await ($engine.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])",
  "    $st.Dispose()",
  "    $lines = @()",
  "    foreach ($ln in $res.Lines) { $t = ([string]$ln.Text).Trim(); if ($t.Length -gt 0) { $lines += $t } }",
  "    $joined = $lines -join \"`n\"",
  "    $b64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($joined))",
  "    [Console]::Out.WriteLine('OK|' + $id + '|' + $b64)",
  "  } catch {",
  "    $msg = $_.Exception.Message -replace '[\\r\\n]+', ' '",
  "    [Console]::Out.WriteLine('ERR|' + $id + '|' + $msg)",
  "  }",
  "  [Console]::Out.Flush()",
  "}",
].join("\r\n");

interface PendingOcr {
  resolve: (text: string) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

let ocrWorker: ChildProcess | null = null;
let ocrReady = false;
let ocrBootPromise: Promise<boolean> | null = null;
let ocrSeq = 0;
let ocrBuf = "";
let ocrIdleTimer: NodeJS.Timeout | null = null;
const ocrPending = new Map<string, PendingOcr>();

function cleanupOcrWorker(): void {
  if (ocrIdleTimer) { clearTimeout(ocrIdleTimer); ocrIdleTimer = null; }
  const proc = ocrWorker;
  ocrWorker = null;
  ocrReady = false;
  ocrBootPromise = null;
  ocrBuf = "";
  for (const [, p] of ocrPending) {
    clearTimeout(p.timer);
    p.reject(new Error("ocr_worker_closed"));
  }
  ocrPending.clear();
  if (proc && !proc.killed) {
    try { proc.kill(); } catch {  }
  }
}

function armOcrIdle(): void {
  if (ocrIdleTimer) clearTimeout(ocrIdleTimer);
  ocrIdleTimer = setTimeout(() => {
    if (ocrPending.size === 0) cleanupOcrWorker();
  }, 10 * 60_000);
  ocrIdleTimer.unref?.();
}

function ensureOcrWorker(): Promise<boolean> {
  if (process.platform !== "win32") return Promise.resolve(false);
  if (ocrWorker && ocrReady && !ocrWorker.killed && ocrWorker.exitCode === null) {
    armOcrIdle();
    return Promise.resolve(true);
  }
  if (ocrBootPromise) return ocrBootPromise;

  ocrBootPromise = new Promise<boolean>((resolve) => {
    const scriptPath = path.join(os.tmpdir(), "partita-winrt-ocr-worker.ps1");
    try {
      const content = `\uFEFF${OCR_WORKER_SCRIPT}`;
      let needWrite = true;
      try { if (fs.readFileSync(scriptPath, "utf8") === content) needWrite = false; } catch {  }
      if (needWrite) fs.writeFileSync(scriptPath, content, "utf8");
    } catch {
      ocrBootPromise = null;
      resolve(false);
      return;
    }

    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
      { stdio: ["pipe", "pipe", "ignore"], windowsHide: true },
    );
    ocrWorker = child;
    ocrReady = false;
    ocrBuf = "";
    child.unref?.();

    const timer = setTimeout(() => {
      if (!ocrReady) {
        cleanupOcrWorker();
        resolve(false);
      }
    }, 10_000);
    timer.unref?.();

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      ocrBuf += chunk;
      let nl: number;
      while ((nl = ocrBuf.indexOf("\n")) >= 0) {
        const line = ocrBuf.slice(0, nl).replace(/\r$/, "");
        ocrBuf = ocrBuf.slice(nl + 1);
        if (!line) continue;
        if (line === "READY") {
          ocrReady = true;
          clearTimeout(timer);
          armOcrIdle();
          resolve(true);
          continue;
        }
        if (line === "NO_ENGINE") {
          clearTimeout(timer);
          cleanupOcrWorker();
          resolve(false);
          return;
        }
        const p1 = line.indexOf("|");
        if (p1 < 0) continue;
        const tag = line.slice(0, p1);
        const rest = line.slice(p1 + 1);
        const p2 = rest.indexOf("|");
        const id = p2 >= 0 ? rest.slice(0, p2) : rest;
        const payload = p2 >= 0 ? rest.slice(p2 + 1) : "";
        const pending = ocrPending.get(id);
        if (!pending) continue;
        ocrPending.delete(id);
        clearTimeout(pending.timer);
        if (tag === "OK") {
          pending.resolve(payload ? Buffer.from(payload, "base64").toString("utf8") : "");
        } else {
          pending.reject(new Error(payload || "ocr_error"));
        }
      }
    });

    const onExit = () => {
      clearTimeout(timer);
      const wasReady = ocrReady;
      if (ocrWorker === child) cleanupOcrWorker();
      if (!wasReady) resolve(false);
    };
    child.once("exit", onExit);
    child.once("error", onExit);
  });

  return ocrBootPromise;
}

export interface LocalOcrResult {
  ok: boolean;
  engine: "winrt_ocr" | "rapidocr" | "none";
  text: string;
  elapsedMs: number;
  error?: string;
}

export async function ocrImageFileLocal(imagePath: string, timeoutMs = 8_000): Promise<LocalOcrResult> {
  const t0 = Date.now();
  const abs = path.resolve(imagePath);
  if (!fs.existsSync(abs)) {
    return { ok: false, engine: "none", text: "", elapsedMs: Date.now() - t0, error: "file_not_found" };
  }
  if (process.env.PARTITA_OCR_ENGINE === "rapidocr") {
    const rapid = await runRapidOrWinRtOcr(abs, { engine: "rapidocr", timeoutMs, allowInPrivacy: true });
    if (rapid.ok) return { ok: true, engine: "rapidocr", text: rapid.text.trim(), elapsedMs: Date.now() - t0 };
  }
  const ready = await ensureOcrWorker();
  if (!ready || !ocrWorker?.stdin) {
    const rapid = await runRapidOrWinRtOcr(abs, { engine: "rapidocr", timeoutMs, allowInPrivacy: true });
    if (rapid.ok) return { ok: true, engine: "rapidocr", text: rapid.text.trim(), elapsedMs: Date.now() - t0 };
    return { ok: false, engine: "none", text: "", elapsedMs: Date.now() - t0, error: "winrt_ocr_unavailable" };
  }
  const id = String(++ocrSeq);
  const b64Path = Buffer.from(abs, "utf8").toString("base64");
  try {
    const text = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        ocrPending.delete(id);
        reject(new Error("ocr_timeout"));
      }, timeoutMs);
      timer.unref?.();
      ocrPending.set(id, { resolve, reject, timer });
      ocrWorker!.stdin!.write(`OCR|${id}|${b64Path}\n`, "utf8");
    });
    armOcrIdle();
    const cleaned = text.trim();
    if (!cleaned && process.env.PARTITA_OCR_RAPID_FALLBACK !== "0") {
      const rapid = await runRapidOrWinRtOcr(abs, { engine: "rapidocr", timeoutMs: Math.min(timeoutMs, 6000), allowInPrivacy: true });
      if (rapid.ok && rapid.text.trim()) {
        return { ok: true, engine: "rapidocr", text: rapid.text.trim(), elapsedMs: Date.now() - t0 };
      }
    }
    return { ok: true, engine: "winrt_ocr", text: cleaned, elapsedMs: Date.now() - t0 };
  } catch (e) {
    const rapid = await runRapidOrWinRtOcr(abs, { engine: "rapidocr", timeoutMs: Math.min(timeoutMs, 6000), allowInPrivacy: true });
    if (rapid.ok) {
      return { ok: true, engine: "rapidocr", text: rapid.text.trim(), elapsedMs: Date.now() - t0 };
    }
    return {
      ok: false,
      engine: "winrt_ocr",
      text: "",
      elapsedMs: Date.now() - t0,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export async function ocrImageBufferLocal(buf: Buffer, ext = ".png"): Promise<LocalOcrResult> {
  const tmpFile = path.join(os.tmpdir(), `partita-ocr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
  try {
    fs.writeFileSync(tmpFile, buf);
    return await ocrImageFileLocal(tmpFile);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {  }
  }
}

export async function ocrDataUrlLocal(imageDataUrl: string): Promise<LocalOcrResult> {
  const t0 = Date.now();
  const m = /^data:image\/([a-z0-9+.-]+);base64,(.+)$/i.exec((imageDataUrl || "").trim());
  if (!m) {
    return { ok: false, engine: "none", text: "", elapsedMs: Date.now() - t0, error: "invalid_data_url" };
  }
  const rawExt = m[1].toLowerCase();
  const ext = rawExt === "jpeg" || rawExt === "jpg" ? ".jpg" : rawExt === "webp" ? ".webp" : rawExt === "bmp" ? ".bmp" : ".png";
  const buf = Buffer.from(m[2], "base64");
  if (buf.length < 32) {
    return { ok: false, engine: "none", text: "", elapsedMs: Date.now() - t0, error: "image_too_small" };
  }
  return ocrImageBufferLocal(buf, ext);
}

export function extractMeaningfulOcrText(raw: string): { text: string; charCount: number; lines: string[] } {
  const lines = String(raw || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const text = lines.join("\n");
  const charCount = text.replace(/\s+/g, "").length;
  return { text, charCount, lines };
}

export function shutdownLocalOcr(): void {
  cleanupOcrWorker();
}
