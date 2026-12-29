import { J4_AVATAR } from "../../shared/j4Avatar";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getAvatarSettings, onAvatarStoreChange } from "../avatarStore";
import { avatarDir, dataPath, resPath } from "../paths";
import { importOptionalPackage } from "../system/optionalModules";
import { writeFileAtomic } from "../system/atomicWrite";
import { stripSolidBackgroundPng } from "./pngAlphaKey";

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEFAULT_FALLBACK_AVATAR_URL = J4_AVATAR.url;

export type AvatarKind = "live2d" | "sprite" | "vrm" | "pmx";
export type AvatarBodyForm = "chibi" | "humanoid";
export type AvatarPoseKey = "idle" | "happy" | "cheek" | "peek" | "blink" | "talk";
export const CAPTURE_POSES: readonly AvatarPoseKey[] = ["idle", "happy", "cheek", "peek", "blink", "talk"];

export interface AvatarAssetFile {
  state: string;
  absPath: string;
  mime: string;
  size: number;
}

export interface ActiveAvatarInfo {
  id: string;
  url: string;
  label: string;
  kind: AvatarKind;
  bodyForm: AvatarBodyForm;
  versionHash: string;
  portraitPath: string | null;
  portraitMime: string;
  stateFiles: Record<string, AvatarAssetFile>;
  states: string[];
}

export interface Vr3dAvatarOption {
  url: string;
  label: string;
  kind: "vrm" | "pmx";
  rel: string;
}

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export const MAX_SYNC_IMAGE_BYTES = 1_500_000;
const MAX_SOURCE_SPRITE_BYTES = 12 * 1024 * 1024;
export const AR_SYNC_TARGET_BYTES = 880 * 1024;

export function detectAvatarKind(urlOrRel: string): AvatarKind {
  const low = (urlOrRel || "").toLowerCase();
  if (low.endsWith("sprite.json") || low.includes("/sprite.json")) return "sprite";
  if (low.endsWith(".vrm") || low.endsWith(".glb") || low.endsWith(".gltf")) return "vrm";
  if (low.endsWith(".pmx") || low.endsWith(".pmd")) return "pmx";
  return "live2d";
}

function safeResolveUnder(baseDir: string, relParts: string[]): string | null {
  const clean = relParts
    .map((p) => decodeURIComponent(p))
    .filter((p) => p && p !== "." && p !== "..");
  if (!clean.length) return null;
  const target = path.resolve(baseDir, ...clean);
  const normBase = path.resolve(baseDir);
  const a = process.platform === "win32" ? normBase.toLowerCase() : normBase;
  const b = process.platform === "win32" ? target.toLowerCase() : target;
  const prefix = a.endsWith(path.sep) ? a : `${a}${path.sep}`;
  return b.startsWith(prefix) ? target : null;
}

export function resolveAvatarFilePath(url: string, opts?: { publicModelsDir?: string; importedAvatarDir?: string }): string | null {
  const raw = (url || "").trim();
  if (!raw) return null;
  let pathname = raw;
  let isAvatarHttpUrl = false;
  try {
    if (/^https?:\/\//i.test(raw)) {
      const u = new URL(raw);
      pathname = u.pathname;
      isAvatarHttpUrl = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "::1";
    }
  } catch {  }

  const devModelsRoot = path.join(PROJECT_ROOT, "public", "models");
  const modelsRoot = opts?.publicModelsDir
    ?? (fs.existsSync(devModelsRoot) ? devModelsRoot : resPath("public", "models"));
  const importedRoot = opts?.importedAvatarDir ?? avatarDir();

  if (pathname.startsWith("/models/")) {
    const rel = pathname.slice("/models/".length).split("/");
    return safeResolveUnder(modelsRoot, rel);
  }
  if (pathname.startsWith("/avatars/")) {
    const rel = pathname.slice("/avatars/".length).split("/");
    return safeResolveUnder(importedRoot, rel);
  }
  if (isAvatarHttpUrl && pathname.startsWith("/") && !pathname.startsWith("/__")) {
    const rel = pathname.slice(1).split("/");
    return safeResolveUnder(importedRoot, rel);
  }
  return null;
}

function guessMime(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return IMAGE_MIME[ext] ?? "application/octet-stream";
}

function findPortraitInDir(dirPath: string): string | null {
  if (!fs.existsSync(dirPath)) return null;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return null;
  }
  const images: Array<{ full: string; name: string; size: number; score: number }> = [];
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const ext = path.extname(ent.name).toLowerCase();
    if (!IMAGE_MIME[ext]) continue;
    const full = path.join(dirPath, ent.name);
    let size = 0;
    try { size = fs.statSync(full).size; } catch { continue; }
    if (size <= 0 || size > MAX_SOURCE_SPRITE_BYTES) continue;
    const low = ent.name.toLowerCase();
    let score = 10;
    if (/^(ico_|icon|avatar|portrait|thumb|thumbnail|preview|cover|idle|default)/.test(low)) score = 100;
    else if (/(icon|portrait|preview|thumb|cover|idle)/.test(low)) score = 70;
    else if (/texture_/.test(low)) score = 1;
    images.push({ full, name: ent.name, size, score });
  }
  images.sort((a, b) => b.score - a.score || a.size - b.size);
  return images[0]?.full ?? null;
}

function readSpriteStates(spriteJsonPath: string): Record<string, AvatarAssetFile> {
  const out: Record<string, AvatarAssetFile> = {};
  if (!fs.existsSync(spriteJsonPath)) return out;
  const dir = path.dirname(spriteJsonPath);
  try {
    const j = JSON.parse(fs.readFileSync(spriteJsonPath, "utf8")) as {
      states?: Record<string, string | { file?: string; url?: string }>;
      images?: Record<string, string>;
    };
    const rawMap = j.states ?? j.images ?? {};
    for (const [state, val] of Object.entries(rawMap)) {
      const rel = typeof val === "string" ? val : (val?.file ?? val?.url ?? "");
      if (!rel || /^https?:\/\//i.test(rel)) continue;
      const abs = safeResolveUnder(dir, rel.replace(/\\/g, "/").split("/"));
      if (!abs || !fs.existsSync(abs)) continue;
      const stat = fs.statSync(abs);
      if (stat.size <= 0 || stat.size > MAX_SOURCE_SPRITE_BYTES) continue;
      out[state.toLowerCase()] = {
        state: state.toLowerCase(),
        absPath: abs,
        mime: guessMime(abs),
        size: stat.size,
      };
    }
  } catch {  }
  return out;
}

function labelFromUrl(url: string, imported: Array<{ label?: string; rel?: string }>): string {
  if (url === J4_AVATAR.url) return J4_AVATAR.label;
  for (const item of imported) {
    if (item.rel && url.includes(item.rel)) {
      return (item.label || path.basename(item.rel)).trim();
    }
  }
  const clean = url.split("?")[0];
  const parts = clean.split("/").filter(Boolean);
  if (parts.length >= 2 && parts[0] === "models") return parts[1];
  return (parts[parts.length - 1] || "Partita").replace(/\.(model3\.json|sprite\.json|vrm|glb|pmx|pmd)$/i, "");
}

const keyedCache = new Map<string, { sig: string; buf: Buffer }>();
const activeAvatarListeners = new Set<() => void>();

function emitActiveAvatarChange(): void {
  for (const fn of activeAvatarListeners) {
    try { fn(); } catch {  }
  }
}

export function onActiveAvatarChange(fn: () => void): () => void {
  activeAvatarListeners.add(fn);
  return () => { activeAvatarListeners.delete(fn); };
}

onAvatarStoreChange(() => emitActiveAvatarChange());

function avatarHashId(avatarUrl: string): string {
  return crypto.createHash("sha1").update((avatarUrl || "").trim()).digest("hex").slice(0, 10);
}

function normalizePoseKey(raw?: string): AvatarPoseKey {
  const k = (raw || "idle").trim().toLowerCase();
  if (k === "happy" || k === "cheek" || k === "peek" || k === "blink" || k === "talk") return k;
  return "idle";
}

function readPngDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (!width || !height) return null;
  return { width, height };
}

function readWebpDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 30) return null;
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WEBP") return null;
  const chunk = buf.toString("ascii", 12, 16);
  if (chunk === "VP8X" && buf.length >= 30) {
    const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    return w > 0 && h > 0 ? { width: w, height: h } : null;
  }
  if (chunk === "VP8L" && buf.length >= 25 && buf[20] === 0x2f) {
    const b0 = buf[21], b1 = buf[22], b2 = buf[23], b3 = buf[24];
    const w = 1 + (((b1 & 0x3f) << 8) | b0);
    const h = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    return w > 0 && h > 0 ? { width: w, height: h } : null;
  }
  if (chunk === "VP8 " && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
    const w = buf.readUInt16LE(26) & 0x3fff;
    const h = buf.readUInt16LE(28) & 0x3fff;
    return w > 0 && h > 0 ? { width: w, height: h } : null;
  }
  return { width: 512, height: 512 };
}

function detectImageFormat(buf: Buffer): { ext: ".webp" | ".png"; mime: "image/webp" | "image/png"; dims: { width: number; height: number } } | null {
  const png = readPngDimensions(buf);
  if (png) return { ext: ".png", mime: "image/png", dims: png };
  const webp = readWebpDimensions(buf);
  if (webp) return { ext: ".webp", mime: "image/webp", dims: webp };
  return null;
}

export function capturedPortraitPath(avatarUrl: string, pose: AvatarPoseKey = "idle", ext: ".png" | ".webp" = ".png"): string {
  const id = avatarHashId(avatarUrl);
  if (pose === "idle") return path.join(dataPath("avatar-portraits"), `${id}${ext}`);
  return path.join(dataPath("avatar-portraits"), `${id}__${pose}${ext}`);
}

function findCapturedPortraitFile(avatarUrl: string, pose: AvatarPoseKey): { absPath: string; mime: string } | null {
  const webp = capturedPortraitPath(avatarUrl, pose, ".webp");
  if (fs.existsSync(webp)) return { absPath: webp, mime: "image/webp" };
  const png = capturedPortraitPath(avatarUrl, pose, ".png");
  if (fs.existsSync(png)) return { absPath: png, mime: "image/png" };
  return null;
}

function capturedMetaPath(avatarUrl: string): string {
  return path.join(dataPath("avatar-portraits"), `${avatarHashId(avatarUrl)}.meta.json`);
}

function readCapturedMeta(avatarUrl: string): { bodyForm?: AvatarBodyForm; manualBodyForm?: boolean; aspectRatio?: number } {
  try {
    const raw = fs.readFileSync(capturedMetaPath(avatarUrl), "utf8");
    return JSON.parse(raw) as { bodyForm?: AvatarBodyForm; manualBodyForm?: boolean; aspectRatio?: number };
  } catch {
    return {};
  }
}

export function setActiveAvatarBodyForm(avatarUrl: string, bodyForm: AvatarBodyForm): { ok: boolean; bodyForm: AvatarBodyForm } {
  const targetUrl = (avatarUrl || "").trim() || getAvatarSettings().current || DEFAULT_FALLBACK_AVATAR_URL;
  const prev = readCapturedMeta(targetUrl);
  const metaPath = capturedMetaPath(targetUrl);
  try {
    fs.mkdirSync(path.dirname(metaPath), { recursive: true });
    fs.writeFileSync(metaPath, JSON.stringify({ ...prev, bodyForm, manualBodyForm: true, updatedAt: Date.now() }, null, 2), "utf8");
    emitActiveAvatarChange();
    return { ok: true, bodyForm };
  } catch {
    return { ok: false, bodyForm };
  }
}

export function saveCapturedAvatarPortrait(
  avatarUrl: string,
  imgBuf: Buffer,
  opts?: { pose?: string; bodyForm?: AvatarBodyForm },
): { ok: boolean; path?: string; pose?: AvatarPoseKey; bodyForm?: AvatarBodyForm; versionHash?: string } {
  if (!imgBuf || imgBuf.length < 32 || imgBuf.length > MAX_SYNC_IMAGE_BYTES) return { ok: false };
  const fmt = detectImageFormat(imgBuf);
  if (!fmt) return { ok: false };
  const dims = fmt.dims;
  const targetUrl = (avatarUrl || "").trim() || getAvatarSettings().current || DEFAULT_FALLBACK_AVATAR_URL;
  const pose = normalizePoseKey(opts?.pose);
  const filePath = capturedPortraitPath(targetUrl, pose, fmt.ext);
  const altPath = capturedPortraitPath(targetUrl, pose, fmt.ext === ".webp" ? ".png" : ".webp");
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(`${filePath}.tmp`, imgBuf);
    fs.renameSync(`${filePath}.tmp`, filePath);
    if (fs.existsSync(altPath)) {
      try { fs.unlinkSync(altPath); } catch {  }
    }
    keyedCache.delete(filePath);
    keyedCache.delete(altPath);

    const prevMeta = readCapturedMeta(targetUrl);
    const ratio = dims.height / Math.max(1, dims.width);
    const kindForInfer = detectAvatarKind(targetUrl);
    const inferred: AvatarBodyForm = kindForInfer === "sprite" && ratio < 1.25 ? "chibi" : "humanoid";
    const nextForm: AvatarBodyForm = opts?.bodyForm ?? (prevMeta.manualBodyForm ? (prevMeta.bodyForm ?? inferred) : inferred);
    if (pose === "idle" || opts?.bodyForm) {
      fs.writeFileSync(
        capturedMetaPath(targetUrl),
        JSON.stringify({
          ...prevMeta,
          bodyForm: nextForm,
          ...(opts?.bodyForm ? { manualBodyForm: true } : {}),
          aspectRatio: Number(ratio.toFixed(3)),
          updatedAt: Date.now(),
        }, null, 2),
        "utf8",
      );
    }

    const info = resolveActiveAvatar({ currentUrl: targetUrl });
    emitActiveAvatarChange();
    return { ok: true, path: filePath, pose, bodyForm: info.bodyForm, versionHash: info.versionHash };
  } catch {
    return { ok: false };
  }
}

export function resolveActiveAvatar(opts?: {
  currentUrl?: string;
  imported?: Array<{ label: string; rel: string }>;
  publicModelsDir?: string;
  importedAvatarDir?: string;
}): ActiveAvatarInfo {
  const settings = getAvatarSettings();
  const url = (opts?.currentUrl ?? settings.current ?? "").trim() || DEFAULT_FALLBACK_AVATAR_URL;
  const imported = opts?.imported ?? (settings.imported ?? []);
  const kind = detectAvatarKind(url);
  const label = labelFromUrl(url, imported);
  const absEntry = resolveAvatarFilePath(url, opts);

  const stateFiles: Record<string, AvatarAssetFile> = {};
  if (absEntry && kind === "sprite") {
    Object.assign(stateFiles, readSpriteStates(absEntry));
  }

  let portraitPath: string | null =
    stateFiles.idle?.absPath ??
    stateFiles.neutral?.absPath ??
    Object.values(stateFiles)[0]?.absPath ??
    null;

  const shouldLoadCaptured = !opts?.publicModelsDir && !opts?.importedAvatarDir && (kind !== "sprite" || !portraitPath);
  if (shouldLoadCaptured) {
    for (const pose of CAPTURE_POSES) {
      const cap = findCapturedPortraitFile(url, pose);
      if (!cap) continue;
      try {
        const capStat = fs.statSync(cap.absPath);
        if (capStat.size > 64 && capStat.size <= MAX_SYNC_IMAGE_BYTES) {
          stateFiles[pose] = {
            state: pose,
            absPath: cap.absPath,
            mime: cap.mime,
            size: capStat.size,
          };
          if (pose === "idle") portraitPath = cap.absPath;
        }
      } catch {  }
    }
  }

  if (!portraitPath && absEntry) {
    const dir = fs.existsSync(absEntry) && fs.statSync(absEntry).isDirectory()
      ? absEntry
      : path.dirname(absEntry);
    portraitPath = findPortraitInDir(dir);
    if (!portraitPath) {
      portraitPath = findPortraitInDir(path.dirname(dir));
    }
  }

  if (portraitPath && !stateFiles.idle) {
    try {
      const stat = fs.statSync(portraitPath);
      stateFiles.idle = {
        state: "idle",
        absPath: portraitPath,
        mime: guessMime(portraitPath),
        size: stat.size,
      };
    } catch {  }
  }

  const meta = !opts?.publicModelsDir && !opts?.importedAvatarDir ? readCapturedMeta(url) : {};
  // J4 的名字含「团子」，原画是正常身材比例。首次捕获肖像前也应使用相同的取景。
  const knownForm = url === J4_AVATAR.url ? "humanoid" : undefined;
  let bodyForm: AvatarBodyForm = meta.bodyForm ?? knownForm ?? (/(团子|chibi|q版|dango|毛球)/i.test(`${label} ${url}`) ? "chibi" : "humanoid");
  if (!meta.bodyForm && !knownForm && portraitPath) {
    try {
      const head = Buffer.alloc(32);
      const fd = fs.openSync(portraitPath, "r");
      try { fs.readSync(fd, head, 0, 32, 0); } finally { fs.closeSync(fd); }
      const fmt = detectImageFormat(head);
      const base = path.basename(portraitPath).toLowerCase();
      if (
        fmt
        && fmt.dims.height / Math.max(1, fmt.dims.width) < 1.12
        && (kind === "sprite" || /(团子|chibi|q版|sprite)/i.test(`${label} ${url}`) || /^ico_by107\./i.test(base))
      ) {
        bodyForm = "chibi";
      }
    } catch {  }
  }

  const hash = crypto.createHash("sha1");
  hash.update(`${url}|${kind}|${label}|${bodyForm}|v3_poses`);
  for (const k of Object.keys(stateFiles).sort()) {
    const f = stateFiles[k];
    try {
      const st = fs.statSync(f.absPath);
      hash.update(`|${k}:${st.size}:${Math.trunc(st.mtimeMs)}`);
    } catch {
      hash.update(`|${k}:${f.size}`);
    }
  }
  const versionHash = hash.digest("hex").slice(0, 12);
  const id = avatarHashId(url);

  return {
    id,
    url,
    label,
    kind,
    bodyForm,
    versionHash,
    portraitPath,
    portraitMime: portraitPath ? guessMime(portraitPath) : "image/png",
    stateFiles,
    states: Object.keys(stateFiles),
  };
}

export function isAnimatedWebpBuffer(buf: Buffer): boolean {
  if (buf.length < 21) return false;
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WEBP") return false;
  if (buf.toString("ascii", 12, 16) !== "VP8X") return false;
  return (buf[20] & 0x02) !== 0;
}

function arThumbCachePath(absPath: string, sig: string): string {
  const key = crypto.createHash("sha1").update(`${absPath}|${sig}|v1`).digest("hex").slice(0, 16);
  return path.join(dataPath("avatar-portraits", "ar-sync-cache"), `${key}.webp`);
}

export function readActiveAvatarImage(
  state = "idle",
  opts?: Parameters<typeof resolveActiveAvatar>[0] & { allowLargeRaw?: boolean },
): { info: ActiveAvatarInfo; state: string; mime: string; buf: Buffer } | null {
  const info = resolveActiveAvatar(opts);
  const key = (state || "idle").toLowerCase();
  const hit = info.stateFiles[key] ?? info.stateFiles.idle ?? info.stateFiles.default ?? Object.values(info.stateFiles)[0];
  if (!hit) return null;
  const maxBytes = opts?.allowLargeRaw ? MAX_SOURCE_SPRITE_BYTES : MAX_SYNC_IMAGE_BYTES;
  try {
    const st = fs.statSync(hit.absPath);
    const sig = `${st.size}:${Math.trunc(st.mtimeMs)}`;
    const thumbFile = arThumbCachePath(hit.absPath, sig);
    if (fs.existsSync(thumbFile)) {
      const tBuf = fs.readFileSync(thumbFile);
      if (tBuf.length > 32 && tBuf.length <= MAX_SYNC_IMAGE_BYTES) {
        return { info, state: hit.state, mime: "image/webp", buf: tBuf };
      }
    }
    const cached = keyedCache.get(hit.absPath);
    if (cached && cached.sig === sig && cached.buf.length <= maxBytes) {
      return { info, state: hit.state, mime: hit.mime, buf: cached.buf };
    }
    let buf: Buffer = fs.readFileSync(hit.absPath);
    if (buf.length === 0 || buf.length > maxBytes) return null;
    if (hit.mime === "image/png" && buf.length <= MAX_SYNC_IMAGE_BYTES) {
      buf = stripSolidBackgroundPng(buf);
    }
    keyedCache.set(hit.absPath, { sig, buf });
    if (keyedCache.size > 24) {
      const oldest = keyedCache.keys().next().value;
      if (oldest) keyedCache.delete(oldest);
    }
    return { info, state: hit.state, mime: hit.mime, buf };
  } catch {
    return null;
  }
}

export async function readActiveAvatarImageForSync(
  state = "idle",
  opts?: Parameters<typeof resolveActiveAvatar>[0] & { allowLargeRaw?: boolean },
): Promise<{ info: ActiveAvatarInfo; state: string; mime: string; buf: Buffer } | null> {
  const info = resolveActiveAvatar(opts);
  const key = (state || "idle").toLowerCase();
  const hit = info.stateFiles[key] ?? info.stateFiles.idle ?? info.stateFiles.default ?? Object.values(info.stateFiles)[0];
  if (!hit) return null;
  try {
    const st = fs.statSync(hit.absPath);
    const sig = `${st.size}:${Math.trunc(st.mtimeMs)}`;
    const thumbFile = arThumbCachePath(hit.absPath, sig);
    if (fs.existsSync(thumbFile)) {
      const tBuf = fs.readFileSync(thumbFile);
      if (tBuf.length > 32 && tBuf.length <= AR_SYNC_TARGET_BYTES) {
        return { info, state: hit.state, mime: "image/webp", buf: tBuf };
      }
    }

    const head = Buffer.alloc(32);
    const fd = fs.openSync(hit.absPath, "r");
    try { fs.readSync(fd, head, 0, 32, 0); } finally { fs.closeSync(fd); }
    const needsTranscode = st.size > AR_SYNC_TARGET_BYTES || isAnimatedWebpBuffer(head);

    if (!needsTranscode) {
      return readActiveAvatarImage(state, opts);
    }

    const sharpMod = await importOptionalPackage<any>("sharp", "local-connectors");
    const sharpFn = sharpMod?.default ?? sharpMod;
    if (typeof sharpFn === "function") {
      const outBuf: Buffer = await sharpFn(hit.absPath, { pages: 1 })
        .resize(720, 720, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 84, alphaQuality: 90 })
        .toBuffer();
      if (outBuf.length > 32 && outBuf.length <= AR_SYNC_TARGET_BYTES) {
        try { writeFileAtomic(thumbFile, outBuf); } catch {  }
        return { info, state: hit.state, mime: "image/webp", buf: outBuf };
      }
    }
    return readActiveAvatarImage(state, opts);
  } catch {
    return readActiveAvatarImage(state, opts);
  }
}

export function listVr3dAvatars(opts?: {
  imported?: Array<{ label: string; rel: string }>;
  avatarPort?: number;
}): Vr3dAvatarOption[] {
  const imported = opts?.imported ?? (getAvatarSettings().imported ?? []);
  const port = opts?.avatarPort ?? 18766;
  const out: Vr3dAvatarOption[] = [];
  for (const item of imported) {
    if (!item?.rel) continue;
    const kind = detectAvatarKind(item.rel);
    if (kind !== "vrm" && kind !== "pmx") continue;
    const cleanRel = item.rel.replace(/\\/g, "/").replace(/^\/+/, "");
    out.push({
      url: `http://127.0.0.1:${port}/${cleanRel.split("/").map(encodeURIComponent).join("/")}`,
      label: (item.label || path.basename(cleanRel)).trim(),
      kind,
      rel: cleanRel,
    });
  }
  return out;
}
