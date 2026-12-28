import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { isSpriteState } from "../../shared/embodiment/SpriteStates";
import { findFfmpeg } from "../recordings";

const execFileAsync = promisify(execFile);

export const SPRITE_VIDEO_EXTS = new Set([".mp4", ".webm", ".mov", ".m4v"]);
export const SPRITE_IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".apng"]);

export type ParsedSpriteUpload =
  | { kind: "state"; stateKey: string; variantIdx: number | null; ext: string }
  | { kind: "custom_action"; actionKey: string; label: string; ext: string };

export function parseSpriteUploadField(fieldName: string): ParsedSpriteUpload | null {
  if (!fieldName.startsWith("file:")) return null;
  const raw = fieldName.slice(5).trim();
  const extMatch = raw.match(/(\.[a-z0-9]+)$/i);
  if (!extMatch) return null;
  const ext = extMatch[1].toLowerCase();
  if (!SPRITE_IMAGE_EXTS.has(ext) && !SPRITE_VIDEO_EXTS.has(ext)) return null;
  const stem = raw.slice(0, -ext.length);

  if (stem.startsWith("action:")) {
    const rest = stem.slice(7);
    const sep = rest.indexOf(":");
    const rawSlug = (sep >= 0 ? rest.slice(0, sep) : rest).toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 24);
    const label = (sep >= 0 ? rest.slice(sep + 1) : rawSlug).trim().slice(0, 20) || rawSlug;
    if (!rawSlug) return null;
    return { kind: "custom_action", actionKey: `custom_${rawSlug}`, label, ext };
  }

  const m = stem.match(/^([a-z]+)(?:[_-]([1-9]\d?))?$/i);
  if (!m) return null;
  const stateKey = m[1].toLowerCase();
  if (!isSpriteState(stateKey)) return null;
  const variantIdx = m[2] ? Number(m[2]) : null;
  return { kind: "state", stateKey, variantIdx, ext };
}

export type ChromaDetectKind = "magenta" | "green" | "none";

export function detectCornerChroma(rgbSamples: readonly [number, number, number][]): ChromaDetectKind {
  if (!rgbSamples.length) return "none";
  let magentaHits = 0;
  let greenHits = 0;
  for (const [r, g, b] of rgbSamples) {
    if (r >= 185 && b >= 185 && g <= 95 && Math.abs(r - b) <= 65) magentaHits++;
    if (g >= 180 && r <= 105 && b <= 105) greenHits++;
  }
  const need = Math.ceil(rgbSamples.length * 0.75);
  if (magentaHits >= need) return "magenta";
  if (greenHits >= need) return "green";
  return "none";
}

async function probeVideoCornerChroma(ffmpegBin: string, inputPath: string): Promise<ChromaDetectKind> {
  try {
    const { stdout } = await execFileAsync(
      ffmpegBin,
      [
        "-v", "error",
        "-i", inputPath,
        "-frames:v", "1",
        "-vf", "scale=4:4:flags=neighbor",
        "-f", "rawvideo",
        "-pix_fmt", "rgb24",
        "pipe:1",
      ],
      { encoding: "buffer", maxBuffer: 64 * 1024, timeout: 10_000 },
    );
    const buf = stdout as unknown as Buffer;
    if (!Buffer.isBuffer(buf) || buf.length < 4 * 4 * 3) return "none";
    const px = (x: number, y: number): [number, number, number] => {
      const i = (y * 4 + x) * 3;
      return [buf[i], buf[i + 1], buf[i + 2]];
    };
    return detectCornerChroma([px(0, 0), px(3, 0), px(0, 3), px(3, 3)]);
  } catch {
    return "none";
  }
}

export interface SpriteConvertResult {
  data: Buffer;
  ext: string;
  converted: boolean;
  chroma: ChromaDetectKind;
}

export async function convertSpriteMediaIfNeeded(
  data: Buffer,
  ext: string,
  opts?: { chromaMode?: "auto" | "magenta" | "green" | "none"; fps?: number; maxEdge?: number },
): Promise<SpriteConvertResult> {
  const isVideo = SPRITE_VIDEO_EXTS.has(ext);
  const isGif = ext === ".gif";
  const chromaMode = opts?.chromaMode ?? "auto";
  if (!isVideo && !isGif) {
    return { data, ext, converted: false, chroma: "none" };
  }

  const ff = findFfmpeg();
  if (!ff) {
    if (isVideo) {
      throw new Error("未找到 ffmpeg，无法自动转换视频动图；请先安装 ffmpeg 或在控制台录音页指定路径，或直接上传透明 GIF / WebP。");
    }
    return { data, ext, converted: false, chroma: "none" };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-sprite-"));
  const inFile = path.join(tmpDir, `in${ext}`);
  const outFile = path.join(tmpDir, "out.webp");
  try {
    fs.writeFileSync(inFile, data);
    let chroma: ChromaDetectKind = "none";
    if (chromaMode === "magenta" || chromaMode === "green") {
      chroma = chromaMode;
    } else if (chromaMode === "auto") {
      chroma = await probeVideoCornerChroma(ff.path, inFile);
    }

    if (isGif && chroma === "none") {
      return { data, ext, converted: false, chroma: "none" };
    }

    const fps = Math.max(8, Math.min(24, opts?.fps ?? 15));
    const maxEdge = Math.max(256, Math.min(768, opts?.maxEdge ?? 512));
    const filters: string[] = [
      `fps=${fps}`,
      `scale='min(${maxEdge},iw)':'min(${maxEdge},ih)':force_original_aspect_ratio=decrease`,
      "format=rgba",
    ];
    if (chroma === "magenta") {
      filters.push("colorkey=0xFF00FF:0.26:0.10");
    } else if (chroma === "green") {
      filters.push("colorkey=0x00FF00:0.26:0.10", "despill=type=green:mix=0.5:expand=0");
    }

    await execFileAsync(
      ff.path,
      [
        "-y",
        "-v", "error",
        "-t", "10",
        "-i", inFile,
        "-vf", filters.join(","),
        "-c:v", "libwebp",
        "-lossless", "0",
        "-q:v", "82",
        "-compression_level", "4",
        "-loop", "0",
        "-an",
        outFile,
      ],
      { timeout: 45_000 },
    );

    const outBuf = fs.readFileSync(outFile);
    if (!outBuf.length) throw new Error("ffmpeg 输出为空");
    return { data: outBuf, ext: ".webp", converted: true, chroma };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {  }
  }
}
