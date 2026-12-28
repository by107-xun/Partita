import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";
import type { Live2dMotion3Json } from "./motionCompilers";

export interface Live2dMotionItem {
  id: string;
  label: string;
  fileName: string;
  duration: number;
  triggers: string[];
  source: "video" | "upload" | "rana";
  createdAt: number;
}

interface ManifestFile {
  version: 1;
  items: Live2dMotionItem[];
}

const DIR = () => dataPath("motion-library", "live2d");
const MANIFEST = () => path.join(DIR(), "manifest.json");

function loadManifest(): ManifestFile {
  try {
    const raw = JSON.parse(fs.readFileSync(MANIFEST(), "utf8")) as Partial<ManifestFile>;
    if (Array.isArray(raw.items)) {
      return { version: 1, items: raw.items.filter((x) => x && typeof x.id === "string" && typeof x.fileName === "string") };
    }
  } catch {  }
  return { version: 1, items: [] };
}

function saveManifest(m: ManifestFile): void {
  fs.mkdirSync(DIR(), { recursive: true });
  const tmp = `${MANIFEST()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(m, null, 2), "utf8");
  fs.renameSync(tmp, MANIFEST());
}

export function live2dMotionDir(): string {
  fs.mkdirSync(DIR(), { recursive: true });
  return DIR();
}

export function listLive2dMotions(): Live2dMotionItem[] {
  const m = loadManifest();
  const dir = DIR();
  return m.items.filter((it) => fs.existsSync(path.join(dir, it.fileName)));
}

export function saveLive2dMotion(opts: {
  label: string;
  motion: Live2dMotion3Json;
  triggers?: string[];
  source?: "video" | "upload" | "rana";
}): Live2dMotionItem {
  const dir = live2dMotionDir();
  const id = `l2d_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
  const safeSlug = opts.label.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, "").slice(0, 20) || "motion";
  const fileName = `${id}_${safeSlug}.motion3.json`;
  fs.writeFileSync(path.join(dir, fileName), JSON.stringify(opts.motion, null, 2), "utf8");

  const item: Live2dMotionItem = {
    id,
    label: opts.label.trim().slice(0, 32) || "学成动作",
    fileName,
    duration: Number(opts.motion.Meta?.Duration) || 2.0,
    triggers: [...new Set((opts.triggers ?? []).map((s) => s.trim()).filter(Boolean))],
    source: opts.source ?? "video",
    createdAt: Date.now(),
  };
  const m = loadManifest();
  m.items = [item, ...m.items.filter((x) => x.id !== id)];
  saveManifest(m);
  return item;
}

export function deleteLive2dMotion(id: string): boolean {
  const m = loadManifest();
  const hit = m.items.find((x) => x.id === id);
  if (!hit) return false;
  m.items = m.items.filter((x) => x.id !== id);
  saveManifest(m);
  try { fs.rmSync(path.join(DIR(), hit.fileName), { force: true }); } catch {  }
  return true;
}

export function resolveLive2dMotionFile(fileName: string): string | null {
  const base = path.basename(fileName);
  if (!base.endsWith(".motion3.json") || base !== fileName) return null;
  const full = path.join(DIR(), base);
  return fs.existsSync(full) ? full : null;
}
