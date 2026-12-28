import fs from "node:fs";
import path from "node:path";
import { unzipSync } from "fflate";
import { planShimejiPackMapping } from "../../shared/embodiment/shimejiImport";
import { SPRITE_IMAGE_EXTS, SPRITE_VIDEO_EXTS, convertSpriteMediaIfNeeded } from "./spriteMediaConvert";

export interface ShimejiImportResult {
  id: string;
  label: string;
  rel: string;
  stateCount: number;
  variantCount: number;
  mappedCount: number;
  skippedCount: number;
}

export async function importShimejiZipToDir(
  zipBuffer: Buffer,
  targetRootDir: string,
  label: string,
): Promise<ShimejiImportResult> {
  const entries = unzipSync(new Uint8Array(zipBuffer));
  const filesByPath = new Map<string, Buffer>();
  const validNames: string[] = [];

  for (const [entryPath, data] of Object.entries(entries)) {
    if (!data || data.length === 0) continue;
    const clean = entryPath.replace(/\\/g, "/");
    if (clean.endsWith("/") || clean.includes("__MACOSX/")) continue;
    const base = clean.split("/").pop() || "";
    if (!base || base.startsWith(".") || base.startsWith("._")) continue;
    const ext = path.extname(base).toLowerCase();
    if (!SPRITE_IMAGE_EXTS.has(ext) && !SPRITE_VIDEO_EXTS.has(ext)) continue;
    filesByPath.set(clean, Buffer.from(data));
    validNames.push(clean);
  }

  if (!validNames.length) {
    throw new Error("压缩包内未找到可用图片或动图（PNG/WebP/GIF）");
  }

  const plan = planShimejiPackMapping(validNames);
  if (!plan.mapped.length) {
    throw new Error("未能从压缩包中识别到任何 Shimeji 或标准动作帧");
  }

  const safeLabel = label.trim().slice(0, 28) || "Shimeji桌宠";
  const slug = safeLabel.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24) || "shimeji";
  const id = `shimeji_${slug}_${Date.now().toString(36)}`;
  const outDir = path.join(targetRootDir, id);
  fs.mkdirSync(outDir, { recursive: true });

  const states: Record<string, string> = {};
  const variants: Record<string, string[]> = {};
  let variantCount = 0;

  for (const item of plan.mapped) {
    const rawBuf = filesByPath.get(item.originalName);
    if (!rawBuf) continue;
    const rawExt = path.extname(item.originalName).toLowerCase() || ".png";
    const converted = await convertSpriteMediaIfNeeded(rawBuf, rawExt, { chromaMode: "auto" });
    const fileName = item.variantIdx
      ? `${item.slotKey}_${item.variantIdx}${converted.ext}`
      : `${item.slotKey}${converted.ext}`;
    fs.writeFileSync(path.join(outDir, fileName), converted.data);
    if (item.variantIdx) {
      variants[item.slotKey] = [...(variants[item.slotKey] ?? []), fileName];
      variantCount++;
    } else {
      states[item.slotKey] = fileName;
    }
  }

  if (!states.default) {
    const firstFile = Object.values(states)[0];
    if (firstFile) states.default = firstFile;
  }

  const manifest = {
    name: safeLabel,
    source: "shimeji",
    states,
    ...(Object.keys(variants).length ? { variants } : {}),
  };
  fs.writeFileSync(path.join(outDir, "sprite.json"), JSON.stringify(manifest, null, 2), "utf8");

  return {
    id,
    label: safeLabel,
    rel: `${id}/sprite.json`,
    stateCount: Object.keys(states).length,
    variantCount,
    mappedCount: plan.mapped.length,
    skippedCount: plan.skipped.length,
  };
}
