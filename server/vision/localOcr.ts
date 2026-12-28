import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { privacyOn } from "../privacy";

const execFileAsync = promisify(execFile);

export type LocalOcrEngine = "rapidocr" | "winrt" | "none";

export interface LocalOcrLine {
  text: string;
  score: number;
}

export interface LocalOcrResult {
  ok: boolean;
  engine: LocalOcrEngine;
  text: string;
  lines: LocalOcrLine[];
  avgScore: number;
  charCount: number;
  elapsedMs: number;
  error?: string;
}

export interface TextDenseVerdict {
  textDense: boolean;
  canSkipVlmForTextOnly: boolean;
  reason: string;
}

const RAPIDOCR_PY_SNIPPET = `
import json, sys
from rapidocr_onnxruntime import RapidOCR
ocr = RapidOCR()
res, _ = ocr(sys.argv[1])
lines = []
if res:
    for item in res:
        if len(item) >= 3:
            txt = str(item[1]).strip()
            sc = float(item[2]) if item[2] is not None else 0.85
            if txt:
                lines.append({"text": txt, "score": round(sc, 4)})
print(json.dumps({"lines": lines}, ensure_ascii=False))
`.trim();

const WINRT_PS_SNIPPET = `
param([string]$ImgPath)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($WinRtTask, $ResultType) {
  $netTask = $asTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
[Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($ImgPath)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $engine) {
  $lang = [Windows.Globalization.Language]::new("zh-Hans-CN")
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
}
$res = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$lines = @()
foreach ($ln in $res.Lines) {
  $t = ($ln.Text -as [string]).Trim()
  if ($t) { $lines += @{ text = $t; score = 0.88 } }
}
@{ lines = $lines } | ConvertTo-Json -Compress -Depth 4
`.trim();

let rapidOcrAvailableCache: boolean | null = null;

export function localOcrEnabled(): boolean {
  return process.env.PARTITA_LOCAL_OCR !== "0";
}

export function classifyTextDenseFrame(ocr: LocalOcrResult): TextDenseVerdict {
  if (!ocr.ok || ocr.lines.length === 0) {
    return { textDense: false, canSkipVlmForTextOnly: false, reason: "no_text" };
  }
  const cjkOrWordChars = (ocr.text.match(/[\u4e00-\u9fffA-Za-z0-9]/g) ?? []).length;
  const textDense = cjkOrWordChars >= 28 && ocr.lines.length >= 2 && ocr.avgScore >= 0.72;
  const canSkipVlmForTextOnly = cjkOrWordChars >= 55 && ocr.lines.length >= 3 && ocr.avgScore >= 0.80;
  return {
    textDense,
    canSkipVlmForTextOnly,
    reason: canSkipVlmForTextOnly
      ? `rich_text(${cjkOrWordChars}chars/${ocr.lines.length}lines)`
      : textDense
        ? `dense_text(${cjkOrWordChars}chars)`
        : `sparse_text(${cjkOrWordChars}chars)`,
  };
}

export function formatLocalOcrHint(ocr: LocalOcrResult, maxChars = 900): string {
  if (!ocr.ok || !ocr.text.trim()) return "";
  const clipped = ocr.text.trim().slice(0, maxChars);
  return `【本机离线 OCR 逐字提取（${ocr.engine}，${ocr.lines.length} 行，均分 ${ocr.avgScore.toFixed(2)}）】：\n${clipped}`;
}

async function runRapidOcrFile(imgPath: string, timeoutMs: number): Promise<LocalOcrLine[] | null> {
  if (rapidOcrAvailableCache === false) return null;
  try {
    const { stdout } = await execFileAsync("python", ["-X", "utf8", "-c", RAPIDOCR_PY_SNIPPET, imgPath], {
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    });
    const parsed = JSON.parse(stdout.trim()) as { lines?: LocalOcrLine[] };
    rapidOcrAvailableCache = true;
    return Array.isArray(parsed.lines) ? parsed.lines : [];
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/No module named|ENOENT|not recognized/i.test(msg)) {
      rapidOcrAvailableCache = false;
    }
    return null;
  }
}

async function runWinRtOcrFile(imgPath: string, timeoutMs: number): Promise<LocalOcrLine[] | null> {
  if (process.platform !== "win32") return null;
  const scriptPath = path.join(os.tmpdir(), `partita-winrt-ocr-${process.pid}.ps1`);
  try {
    if (!fs.existsSync(scriptPath)) {
      fs.writeFileSync(scriptPath, WINRT_PS_SNIPPET, "utf8");
    }
    const { stdout } = await execFileAsync(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, imgPath],
      { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
    );
    const trimmed = stdout.trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed) as { lines?: LocalOcrLine[] | LocalOcrLine };
    if (!parsed.lines) return [];
    return Array.isArray(parsed.lines) ? parsed.lines : [parsed.lines];
  } catch {
    return null;
  }
}

export async function runLocalOcr(
  input: string | Buffer,
  opts: {
    engine?: "auto" | "rapidocr" | "winrt";
    timeoutMs?: number;
    allowInPrivacy?: boolean;
  } = {},
): Promise<LocalOcrResult> {
  const t0 = Date.now();
  if (!localOcrEnabled()) {
    return { ok: false, engine: "none", text: "", lines: [], avgScore: 0, charCount: 0, elapsedMs: 0, error: "disabled" };
  }
  if (privacyOn() && !opts.allowInPrivacy) {
    return { ok: false, engine: "none", text: "", lines: [], avgScore: 0, charCount: 0, elapsedMs: 0, error: "privacy_on" };
  }

  let tempFile = "";
  let imgPath = "";
  try {
    if (Buffer.isBuffer(input)) {
      tempFile = path.join(os.tmpdir(), `partita-ocr-${process.pid}-${Date.now()}.png`);
      fs.writeFileSync(tempFile, input);
      imgPath = tempFile;
    } else {
      imgPath = path.resolve(input);
      if (!fs.existsSync(imgPath)) {
        return { ok: false, engine: "none", text: "", lines: [], avgScore: 0, charCount: 0, elapsedMs: Date.now() - t0, error: "file_not_found" };
      }
    }

    const pref = opts.engine ?? (process.env.PARTITA_OCR_ENGINE as "auto" | "rapidocr" | "winrt") ?? "auto";
    const timeoutMs = Math.max(1500, Math.min(20_000, opts.timeoutMs ?? 8000));

    let lines: LocalOcrLine[] | null = null;
    let used: LocalOcrEngine = "none";

    if (pref === "rapidocr" || pref === "auto") {
      lines = await runRapidOcrFile(imgPath, timeoutMs);
      if (lines !== null) used = "rapidocr";
    }
    if (lines === null && (pref === "winrt" || pref === "auto")) {
      lines = await runWinRtOcrFile(imgPath, timeoutMs);
      if (lines !== null) used = "winrt";
    }

    if (lines === null) {
      return { ok: false, engine: "none", text: "", lines: [], avgScore: 0, charCount: 0, elapsedMs: Date.now() - t0, error: "no_ocr_engine" };
    }

    const cleanLines = lines
      .map((l) => ({ text: String(l?.text || "").trim(), score: Number.isFinite(l?.score) ? Number(l.score) : 0.85 }))
      .filter((l) => l.text.length > 0);
    const text = cleanLines.map((l) => l.text).join("\n");
    const avgScore = cleanLines.length
      ? cleanLines.reduce((acc, l) => acc + l.score, 0) / cleanLines.length
      : 0;

    return {
      ok: true,
      engine: used,
      text,
      lines: cleanLines,
      avgScore: Number(avgScore.toFixed(4)),
      charCount: text.length,
      elapsedMs: Date.now() - t0,
    };
  } finally {
    if (tempFile) {
      try { fs.unlinkSync(tempFile); } catch {  }
    }
  }
}
