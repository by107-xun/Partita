import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { SEMANTIC_ACTIONS, type SemanticAction } from "../../shared/behavior/SemanticAction";
import type { FbxMotionIntakePayload, RetargetedMotionCachePayload, VrmaMotionIntakePayload } from "../../shared/embodiment/AssetCapabilities";
import { isSpriteState } from "../../shared/embodiment/SpriteStates";
import { convertSpriteMediaIfNeeded, parseSpriteUploadField } from "./spriteMediaConvert";
import { importShimejiZipToDir } from "./spritePackImport";
import { generateVideoAndInstallSlot, getPublicVideoGenConfig, saveVideoGenConfig } from "../motionLearn/videoGenAutoSlot";
import {
  probeMotionExtractionHardware,
  runVideoToMotionExtraction,
  unloadLocalOllamaModelsForVram,
  type VideoMotionBackend,
  type VideoMotionTarget,
} from "../motionLearn/videoToMotion";
import { deleteLive2dMotion, listLive2dMotions, resolveLive2dMotionFile, saveLive2dMotion } from "../motionLearn/live2dMotionStore";
import { decideMotionIdea, getMotionLearnState, patchMotionLearnPrefs, scanRanaForMotionIdeas } from "../motionLearn/ranaDiscovery";
import { decideNightlySafetyNetItem, getNightlySafetyNetView } from "../goals/nightlySafetyNet";
import { buildCorePersonalBackupZip, restoreCorePersonalBackupZip } from "../storage/coreBackup";
import { getSpatialContinuitySnapshot } from "../devices/spatialContinuity";
import {
  dismissLifeCareCard,
  getLifeAutonomySnapshot,
  patchLifeAutonomyPrefs,
  type LifeDomainKey,
} from "../life/lifeAutonomy";
import {
  addLifeRecurring,
  addLifeWish,
  updateLifeRecurringStatus,
  updateLifeWishStatus,
  type LifeItemStatus,
  type LifeRecurringKind,
  type LifeWishKind,
} from "../life/lifeWishlist";
import { listStaleTemporaryProfileFacts } from "../memory";
import {
  getDeploymentModeView,
  normalizeDeploymentTopology,
  saveDeploymentTopology,
} from "../system/deploymentMode";
import { syncRelayWithDeploymentMode } from "../phone/relayLink";
import { broadcastTodos } from "../ws/todoHandlers";
import type { ServerToClient } from "../../shared/protocol";
import { avatarDir } from "../paths";
import { extractArchive } from "./ArchiveExtract";
import { deleteImportedAvatar } from "./AvatarLibraryStore";
import { FbxMotionAssetStore } from "./FbxMotionAssetStore";
import { deleteMotionAsset, makeAllMotionAssetsGlobal, updateMotionAssetScope } from "./MotionAssetBindingStore";
import { VmdMotionAssetStore } from "./VmdMotionAssetStore";
import { VrmaMotionAssetStore } from "./VrmaMotionAssetStore";
import { handleRecordingUpload, handleToolTranscribe, servePhoneAudio } from "../recordings";
import { handleWorkbenchUpload, serveWechatStagedFile } from "../wechat/recentFiles";
import { serveScreenrecAudio } from "../screenrec/recorder";
import { serveLiveVoiceClip } from "../liveVoiceClips";
import { handlePersonAvatarUpload, handlePersonFaceUpload, servePersonAvatar, servePersonFace } from "../personFace";
import { handleOwnerCardImageUpload, handleOwnerCardVoiceprintUpload, serveOwnerCardImage } from "../social/profileCard";
import { serveScanPageHttp, serveScanPdfHttp } from "../appTasks/scanBatch";
import { scheduleFaceSync } from "../faceSync";
import { allowedOrigin, checkAccess, isLoopback } from "../access";
import { privacyOn } from "../privacy";
import { moduleInstallDir } from "../system/optionalModules";
import { peopleDb } from "../people";
import { serveMomentImage } from "../wechat/momentsImageHttp";
import { handleMomentPeople } from "../wechat/momentPeopleHttp";
import { detectMomentFaces } from "../wechat/momentFaceDetector";

let AVATAR_PORT_NOW = 0;
let broadcast: (msg: ServerToClient) => void = () => {  };

const AVATAR_DIR = avatarDir();
const ASSET_LIBRARY_DIR = path.join(AVATAR_DIR, "_asset-library");
export const fbxMotionAssetStore = new FbxMotionAssetStore(ASSET_LIBRARY_DIR);
export const vrmaMotionAssetStore = new VrmaMotionAssetStore(ASSET_LIBRARY_DIR);
export const vmdMotionAssetStore = new VmdMotionAssetStore(ASSET_LIBRARY_DIR);
const AVATAR_MIME: Record<string, string> = {
  ".json": "application/json", ".iki": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".apng": "image/apng",
  ".js": "application/javascript; charset=utf-8", ".mp4": "video/mp4", ".webm": "video/webm",
  ".moc3": "application/octet-stream", ".bin": "application/octet-stream", ".wav": "audio/wav", ".mp3": "audio/mpeg",
  ".vrm": "model/gltf-binary", ".glb": "model/gltf-binary", ".gltf": "model/gltf+json",
  ".fbx": "application/octet-stream", ".vrma": "model/gltf-binary",
};
type UploadedPart = { name: string; filename: string; data: Buffer };
const RESERVED_AVATAR_NAMES = new Set(["", ".", "..", "runtime", "_asset-library"]);

export function safeAvatarLabel(raw: string, opts?: { underscores?: boolean }): string {
  const cleaned = (raw || "")
    .trim()
    .replace(opts?.underscores ? /[<>:"/\\|?* -]/g : /[\\/:*?"<>|]/g, opts?.underscores ? "_" : "")
    .replace(/[. ]+$/g, "")
    .slice(0, 40)
    .trim();
  const low = cleaned.toLowerCase();
  if (!cleaned || RESERVED_AVATAR_NAMES.has(low) || cleaned.startsWith("_") || cleaned.includes("..")) return "";
  return cleaned;
}

export function isPathInsideDir(baseDir: string, targetPath: string): boolean {
  const normBase = path.resolve(baseDir);
  const normTarget = path.resolve(targetPath);
  const a = process.platform === "win32" ? normBase.toLowerCase() : normBase;
  const b = process.platform === "win32" ? normTarget.toLowerCase() : normTarget;
  const prefix = a.endsWith(path.sep) ? a : `${a}${path.sep}`;
  return b.startsWith(prefix);
}

function safeImportPath(p: string): string {
  return p.replace(/\\/g, "/").split("/").filter((x) => x && x !== "." && x !== "..").join("/");
}
function modelStem(file: string): string {
  return path.basename(file).replace(/\.model3\.json$/i, "");
}
function genericFolderName(n: string): boolean {
  const l = n.toLowerCase();
  return !l || ["runtime", "model", "live2d", "models", "res", "resources", "assets"].includes(l);
}
function stemAssetName(rel: string): string {
  return path.basename(rel).replace(/\.exp3\.json$/i, "").replace(/\.motion3\.json$/i, "");
}
function readMocVersion(p: string): number {
  try { const b = fs.readFileSync(p); return b.length > 4 ? b[4] : 0; } catch { return 0; }
}
function parseMultipart(body: Buffer, contentType: string): UploadedPart[] {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const boundary = m?.[1] || m?.[2];
  if (!boundary) throw new Error("missing multipart boundary");
  const sep = Buffer.from(`--${boundary}`);
  const out: UploadedPart[] = [];
  let pos = body.indexOf(sep);
  while (pos >= 0) {
    pos += sep.length;
    if (body.slice(pos, pos + 2).toString() === "--") break;
    if (body.slice(pos, pos + 2).toString() === "\r\n") pos += 2;
    const headEnd = body.indexOf(Buffer.from("\r\n\r\n"), pos);
    if (headEnd < 0) break;
    const header = body.slice(pos, headEnd).toString("utf8");
    let dataStart = headEnd + 4;
    let next = body.indexOf(sep, dataStart);
    if (next < 0) break;
    let dataEnd = next;
    if (body.slice(dataEnd - 2, dataEnd).toString() === "\r\n") dataEnd -= 2;
    const name = /name="([^"]+)"/i.exec(header)?.[1] || "";
    const filename = /filename="([^"]*)"/i.exec(header)?.[1] || "";
    const clean = filename.includes("�") ? "" : filename;
    if (!clean && filename) {
      console.warn(`[上传] 文件名编码已损坏（含替换字符），改用占位名。原始串：${JSON.stringify(filename)}`);
    }
    if (filename) out.push({ name, filename: clean || `未命名-${Date.now().toString(36)}${path.extname(filename)}`, data: body.slice(dataStart, dataEnd) });
    pos = next;
  }
  return out;
}
async function readBody(req: http.IncomingMessage, limit = 280 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += b.length;
    if (total > limit) throw new Error("模型文件夹太大（超过 280MB）");
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}
function registerImportedModel(destDir: string, model3Rel: string): { rel: string; mocVersion: number; expressionCount: number; motionCount: number } {
  const model3Path = path.join(destDir, model3Rel);
  const modelRoot = path.dirname(model3Path);
  const v = JSON.parse(fs.readFileSync(model3Path, "utf8"));
  const walk = (dir: string, suffix: string, out: string[] = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p, suffix, out);
      else if (ent.name.toLowerCase().endsWith(suffix)) out.push(path.relative(modelRoot, p).replace(/\\/g, "/"));
    }
    return out;
  };
  const exps = walk(modelRoot, ".exp3.json");
  const mots = walk(modelRoot, ".motion3.json");
  if (!v.FileReferences || typeof v.FileReferences !== "object") v.FileReferences = {};
  const fr = v.FileReferences;
  const expArr = Array.isArray(fr.Expressions) ? [...fr.Expressions] : [];
  const haveExp = new Set(expArr.map((x: any) => String(x?.File || "").replace(/\\/g, "/")));
  for (const rel of exps) if (!haveExp.has(rel)) expArr.push({ Name: stemAssetName(rel), File: rel });
  if (expArr.length) fr.Expressions = expArr;
  const motions = fr.Motions && typeof fr.Motions === "object" ? fr.Motions : {};
  const haveMot = new Set<string>();
  for (const arr of Object.values(motions) as any[]) if (Array.isArray(arr)) for (const it of arr) if (it?.File) haveMot.add(String(it.File).replace(/\\/g, "/"));
  const missing = mots.filter((rel) => !haveMot.has(rel));
  if (missing.length) {
    const action = Array.isArray(motions.Action) ? [...motions.Action] : [];
    for (const rel of missing) action.push({ File: rel });
    motions.Action = action;
    fr.Motions = motions;
  }
  fs.writeFileSync(model3Path, JSON.stringify(v, null, 2));
  const mocVersion = typeof fr.Moc === "string" ? readMocVersion(path.join(modelRoot, fr.Moc)) : 0;
  return { rel: `${path.basename(destDir)}/${model3Rel.replace(/\\/g, "/")}`, mocVersion, expressionCount: exps.length, motionCount: mots.length };
}
async function importAvatarFromRequest(req: http.IncomingMessage): Promise<{ rel: string; label: string; mocVersion: number; expressionCount: number; motionCount: number }> {
  const q = new URL(req.url || "/", "http://x").searchParams;
  const body = await readBody(req);
  const parts = parseMultipart(body, String(req.headers["content-type"] || ""));
  if (!parts.length) throw new Error("没有收到模型文件");
  const files = parts.map((p, i) => ({ rel: safeImportPath(p.name.startsWith("file:") ? p.name.slice(5) : p.filename || `file-${i}`), data: p.data })).filter((p) => p.rel);

  const ikiFile = files.find((f) => {
    const low = f.rel.toLowerCase();
    return low.endsWith(".iki") || low.endsWith(".iki.json");
  });
  if (ikiFile) {
    let parsed: { version?: unknown; canvas?: unknown; parts?: unknown; expressions?: unknown; motions?: unknown };
    try {
      parsed = JSON.parse(ikiFile.data.toString("utf8"));
    } catch {
      throw new Error(".iki 文件不是有效的 JSON 格式");
    }
    if (parsed?.version !== 1 || !parsed?.canvas || !Array.isArray(parsed?.parts)) {
      throw new Error(".iki 文件结构不完整（缺少 version/canvas/parts）");
    }
    const baseName = path.basename(ikiFile.rel);
    const stem = baseName.replace(/\.iki(\.json)?$/i, "");
    const rawLabel = (q.get("label") || stem || "导入的Iki形象").trim();
    const label = safeAvatarLabel(rawLabel);
    if (!label) throw new Error("形象名称不合法（不能为保留目录或含路径符号）");
    const destDir = path.join(AVATAR_DIR, label);
    if (!isPathInsideDir(AVATAR_DIR, destDir)) throw new Error("形象目录越界");
    const safeFile = `${safeAvatarLabel(stem) || "model"}.iki`;
    fs.rmSync(destDir, { recursive: true, force: true });
    fs.mkdirSync(destDir, { recursive: true });
    fs.writeFileSync(path.join(destDir, safeFile), ikiFile.data);
    const expressionCount = Array.isArray(parsed.expressions) ? parsed.expressions.length : 0;
    const motionCount = parsed.motions && typeof parsed.motions === "object"
      ? Object.values(parsed.motions as Record<string, unknown>).reduce<number>((sum, arr) => sum + (Array.isArray(arr) ? arr.length : 0), 0)
      : 0;
    const rel = `${label}/${safeFile}`;
    console.log(`[形象导入] 单文件 Iki「${label}」→ ${rel} (exp ${expressionCount}, motion ${motionCount}, ${(ikiFile.data.length / 1024 / 1024).toFixed(2)} MB)`);
    return { label, rel, mocVersion: 0, expressionCount, motionCount };
  }

  const model = files.find((f) => f.rel.toLowerCase().endsWith(".model3.json"));
  if (!model) throw new Error("没找到 .model3.json 或 .iki 模型文件");
  const top = model.rel.split("/")[0] || "imported";
  const picked = genericFolderName(top) ? modelStem(model.rel) : top;
  const label = safeAvatarLabel(picked || "导入的形象");
  if (!label) throw new Error("形象名称不合法（不能为保留目录或含路径符号）");
  const destDir = path.join(AVATAR_DIR, label);
  if (!isPathInsideDir(AVATAR_DIR, destDir)) throw new Error("形象目录越界");
  fs.rmSync(destDir, { recursive: true, force: true });
  const stripTop = (rel: string) => rel.split("/").slice(top === rel.split("/")[0] ? 1 : 0).join("/") || path.basename(rel);
  for (const f of files) {
    const rel = stripTop(f.rel);
    const out = path.resolve(destDir, rel);
    if (!isPathInsideDir(destDir, out)) continue;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, f.data);
  }
  const model3Rel = stripTop(model.rel);
  const result = registerImportedModel(destDir, model3Rel);
  console.log(`[形象导入] 控制台上传 ${label} → ${result.rel} (exp ${result.expressionCount}, motion ${result.motionCount}, moc v${result.mocVersion})`);
  return { label, ...result };
}
async function importSpriteFromRequest(req: http.IncomingMessage): Promise<{ rel: string; label: string; stateCount: number; variantCount: number; actionCount: number; convertedCount: number }> {
  const q = new URL(req.url || "/", "http://x").searchParams;
  const label = safeAvatarLabel(q.get("label") || "");
  if (!label) throw new Error("差分形象要有个合法的名字");
  const chromaRaw = (q.get("chroma") || "auto").toLowerCase();
  const chromaMode = chromaRaw === "magenta" || chromaRaw === "green" || chromaRaw === "none" ? chromaRaw : "auto";
  const body = await readBody(req);
  const parts = parseMultipart(body, String(req.headers["content-type"] || ""));

  const destDir = path.join(AVATAR_DIR, label);
  if (!isPathInsideDir(AVATAR_DIR, destDir)) throw new Error("差分形象目录越界");

  let mergedStates: Record<string, unknown> = {};
  let mergedVariants: Record<string, string[]> = {};
  let mergedActions: Record<string, { label: string; file: string; triggers?: string[] }> = {};
  try {
    const old = JSON.parse(fs.readFileSync(path.join(destDir, "sprite.json"), "utf8")) as {
      states?: Record<string, unknown>;
      variants?: Record<string, string[]>;
      actions?: Record<string, { label: string; file: string; triggers?: string[] }>;
    };
    if (old?.states && typeof old.states === "object") mergedStates = { ...old.states };
    if (old?.variants && typeof old.variants === "object") {
      for (const [k, arr] of Object.entries(old.variants)) {
        if (Array.isArray(arr)) mergedVariants[k] = arr.filter((x) => typeof x === "string");
      }
    }
    if (old?.actions && typeof old.actions === "object") mergedActions = { ...old.actions };
  } catch {  }
  const isNew = !Object.keys(mergedStates).length;

  const files: { name: string; data: Buffer }[] = [];
  let addedCount = 0;
  let convertedCount = 0;

  for (const p of parts) {
    const parsed = parseSpriteUploadField(p.name);
    if (!parsed) continue;
    const conv = await convertSpriteMediaIfNeeded(p.data, parsed.ext, { chromaMode });
    if (conv.converted) convertedCount++;

    if (parsed.kind === "state") {
      if (parsed.variantIdx && parsed.variantIdx >= 2) {
        const fname = `${parsed.stateKey}_v${parsed.variantIdx}${conv.ext}`;
        const list = mergedVariants[parsed.stateKey] ?? [];
        if (!list.includes(fname)) list.push(fname);
        mergedVariants[parsed.stateKey] = list;
        if (!mergedStates[parsed.stateKey]) mergedStates[parsed.stateKey] = fname;
        files.push({ name: fname, data: conv.data });
      } else {
        const fname = `${parsed.stateKey}${conv.ext}`;
        mergedStates[parsed.stateKey] = fname;
        files.push({ name: fname, data: conv.data });
      }
      addedCount++;
    } else {
      const fname = `${parsed.actionKey}${conv.ext}`;
      mergedActions[parsed.actionKey] = {
        label: parsed.label,
        file: fname,
        triggers: [parsed.label],
      };
      files.push({ name: fname, data: conv.data });
      addedCount++;
    }
  }

  if (!mergedStates.default) throw new Error("至少要有一张「默认」立绘");

  fs.mkdirSync(destDir, { recursive: true });
  for (const f of files) fs.writeFileSync(path.join(destDir, f.name), f.data);
  const manifest: Record<string, unknown> = { kind: "sprite", states: mergedStates };
  if (Object.keys(mergedVariants).length) manifest.variants = mergedVariants;
  if (Object.keys(mergedActions).length) manifest.actions = mergedActions;
  fs.writeFileSync(path.join(destDir, "sprite.json"), JSON.stringify(manifest, null, 2), "utf8");

  const variantCount = Object.values(mergedVariants).reduce((sum, arr) => sum + arr.length, 0);
  const actionCount = Object.keys(mergedActions).length;
  console.log(
    `[形象导入] 2D差分「${label}」：${isNew ? "新建" : "补了"} ${addedCount} 项`
    + `（状态 ${Object.keys(mergedStates).length} / 变体 ${variantCount} / 自定义动作 ${actionCount}${convertedCount ? ` / 视频去背转WebP ${convertedCount}` : ""}）`,
  );
  return {
    rel: `${label}/sprite.json`,
    label,
    stateCount: Object.keys(mergedStates).length,
    variantCount,
    actionCount,
    convertedCount,
  };
}

async function import3dFromRequest(req: http.IncomingMessage): Promise<{ rel: string; label: string; kind: "vrm" | "gltf" }> {
  const query = new URL(req.url || "/", "http://x").searchParams;
  const body = await readBody(req);
  const parts = parseMultipart(body, String(req.headers["content-type"] || ""));
  const file = parts.find((part) => part.name === "file") ?? parts[0];
  if (!file) throw new Error("没有收到 3D 模型文件");
  const ext = path.extname(file.filename).toLowerCase();
  if (ext !== ".vrm" && ext !== ".glb") throw new Error("第一阶段只支持单文件 .vrm 或 .glb");
  const fallback = path.basename(file.filename, ext);
  const label = safeAvatarLabel(query.get("label") || fallback || "导入的3D形象");
  if (!label) throw new Error("请给 3D 形象起一个合法的名字");
  const destDir = path.join(AVATAR_DIR, label);
  if (!isPathInsideDir(AVATAR_DIR, destDir)) throw new Error("3D 形象目录越界");
  const filename = `model${ext}`;
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });
  fs.writeFileSync(path.join(destDir, filename), file.data);
  const kind = ext === ".vrm" ? "vrm" : "gltf";
  console.log(`[形象导入] 3D「${label}」：${kind.toUpperCase()}，${(file.data.length / 1024 / 1024).toFixed(1)} MB`);
  return { rel: `${label}/${filename}`, label, kind };
}
const MMD_STANDARD_BONES = ["センター", "グルーブ", "上半身", "下半身", "首", "頭", "左腕", "右腕", "左足", "右足"];
function mmdStandardBoneScore(pmxFile: string): number {
  try {
    const data = fs.readFileSync(pmxFile);
    return MMD_STANDARD_BONES.filter((name) =>
      data.includes(Buffer.from(name, "utf16le")) || data.includes(Buffer.from(name, "utf8"))).length;
  } catch { return 0; }
}
async function importPmxFromRequest(req: http.IncomingMessage): Promise<{ rel: string; label: string; boneScore: number; pmxCount: number }> {
  const query = new URL(req.url || "/", "http://x").searchParams;
  const body = await readBody(req);
  const parts = parseMultipart(body, String(req.headers["content-type"] || ""));
  const archive = parts.find((part) => /\.(zip|rar|7z)$/i.test(part.filename)) ?? parts[0];
  if (!archive?.data?.length) throw new Error("没有收到压缩包");

  const label = safeAvatarLabel(query.get("label")?.trim() || path.parse(archive.filename).name || "MMD形象", { underscores: true });
  if (!label) throw new Error("MMD 形象名称不合法");
  const destDir = path.join(AVATAR_DIR, label);
  if (!isPathInsideDir(AVATAR_DIR, destDir)) throw new Error("MMD 形象目录越界");
  const stageDir = path.join(AVATAR_DIR, `_importing-${Date.now().toString(36)}`);
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  const found: string[] = [];
  let main: { file: string; score: number; size: number };
  try {
    const tmp = path.join(stageDir, `__src${path.extname(archive.filename) || ".zip"}`);
    fs.writeFileSync(tmp, archive.data);
    await extractArchive(tmp, stageDir, archive.filename);
    fs.rmSync(tmp, { force: true });

    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.toLowerCase().endsWith(".pmx")) found.push(full);
      }
    };
    walk(stageDir);
    if (!found.length) throw new Error("压缩包里没找到 .pmx 模型文件");
    main = found
      .map((file) => ({ file, score: mmdStandardBoneScore(file), size: fs.statSync(file).size }))
      .sort((a, b) => b.score - a.score || b.size - a.size)[0]!;
  } catch (error) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    throw error;
  }
  const rel = `${label}/${path.relative(stageDir, main.file).replace(/\\/g, "/")}`;
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.renameSync(stageDir, destDir);
  console.log(`[形象导入] MMD「${label}」：${found.length} 个 pmx，选中 ${path.basename(main.file)}（标准骨 ${main.score}/${MMD_STANDARD_BONES.length}）`);
  return { rel, label, boneScore: main.score, pmxCount: found.length };
}

function announceMotionLibraryChange(
  format: "fbx" | "vrma" | "vmd",
  imported: { source: { originalFileName: string } },
): void {
  const originalFileName = imported.source.originalFileName;
  broadcast({ type: "motion_library_changed", payload: { format, originalFileName } });
  console.log(`[动作资产导入] 已广播动作库变更：${format} / ${originalFileName}`);
}

async function importFbxMotionFromRequest(req: http.IncomingMessage) {
  const body = await readBody(req);
  const parts = parseMultipart(body, String(req.headers["content-type"] || ""));
  const source = parts.find((part) => part.name === "file");
  const manifest = parts.find((part) => part.name === "profile");
  if (!source || path.extname(source.filename).toLowerCase() !== ".fbx") throw new Error("请选择原始 .fbx 动作文件");
  if (!manifest) throw new Error("缺少 Partita 生成的 FBX 轨道扫描结果");
  let payload: FbxMotionIntakePayload;
  try {
    payload = JSON.parse(manifest.data.toString("utf8")) as FbxMotionIntakePayload;
  } catch {
    throw new Error("FBX 轨道扫描结果不是有效 JSON");
  }
  if (payload.originalFileName !== source.filename) payload = { ...payload, originalFileName: source.filename };
  const imported = fbxMotionAssetStore.import(source.data, payload);
  console.log(`[动作资产导入] FBX「${source.filename}」：${imported.profiles.length} clip，原文件保留，扫描结果写入可重建 cache`);
  return imported;
}
async function importVrmaMotionFromRequest(req: http.IncomingMessage) {
  const query = new URL(req.url || "/", "http://x").searchParams;
  const body = await readBody(req);
  const parts = parseMultipart(body, String(req.headers["content-type"] || ""));
  const source = parts.find((part) => part.name === "file") ?? parts[0];
  if (!source || path.extname(source.filename).toLowerCase() !== ".vrma") throw new Error("please select a .vrma motion source");
  const supported = new Set<string>(SEMANTIC_ACTIONS);
  const semanticActions = [...new Set(query.getAll("semantic").flatMap((value) => value.split(",")).map((value) => value.trim()).filter((value): value is SemanticAction => supported.has(value)))];
  const payload: VrmaMotionIntakePayload = {
    schemaVersion: 1,
    originalFileName: source.filename,
    ...(query.get("modelId")?.trim() ? { modelId: query.get("modelId")!.trim() } : {}),
    ...(semanticActions.length ? { semanticActions } : {}),
  };
  const imported = vrmaMotionAssetStore.import(source.data, payload);
  console.log(`[motion asset intake] VRMA ${source.filename}: immutable source preserved; semantics=${semanticActions.join(",") || "unmapped"}`);
  return imported;
}
async function importVmdMotionFromRequest(req: http.IncomingMessage) {
  const query = new URL(req.url || "/", "http://x").searchParams;
  const parts = parseMultipart(await readBody(req), String(req.headers["content-type"] || ""));
  const source = parts.find((part) => part.filename.toLowerCase().endsWith(".vmd")) ?? parts[0];
  if (!source || path.extname(source.filename).toLowerCase() !== ".vmd") throw new Error("请选择 .vmd 动作文件");
  const supported = new Set<string>(SEMANTIC_ACTIONS);
  const semanticActions = [...new Set(query.getAll("semantic").flatMap((v) => v.split(","))
    .map((v) => v.trim()).filter((v): v is SemanticAction => supported.has(v)))];
  const imported = vmdMotionAssetStore.import(source.data, {
    schemaVersion: 1,
    originalFileName: source.filename,
    ...(query.get("modelId")?.trim() ? { modelId: query.get("modelId")!.trim() } : {}),
    ...(semanticActions.length ? { semanticActions } : {}),
  });
  console.log(`[动作资产导入] VMD「${source.filename}」：原文件保留；语义=${semanticActions.join("、") || "未指定"}`);
  return imported;
}

export function startAvatarServer(opts: { port: number; broadcast: (msg: ServerToClient) => void }): void {
  AVATAR_PORT_NOW = opts.port;
  broadcast = opts.broadcast;
  let avatarRetries = 0;
  const srv = http.createServer({ maxHeaderSize: 65_536 }, async (req, res) => {
    const gate = checkAccess({ remoteAddress: req.socket.remoteAddress, origin: req.headers.origin, url: req.url });
    if (!gate.ok) {
      console.warn(`[门禁] 形象服务拒绝一个请求：${gate.why}`);
      res.statusCode = 403; res.end(); return;
    }
    const reqOrigin = req.headers.origin;
    if (reqOrigin && allowedOrigin(reqOrigin)) {
      res.setHeader("Access-Control-Allow-Origin", reqOrigin);
      res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") { res.statusCode = 204; res.end(); return; }
    const pathname = new URL(req.url || "/", "http://localhost").pathname;
    const LOOPBACK_ONLY_PREFIXES = [
      "/__avatar_delete", "/__motion_delete", "/__motion_scope", "/__motion_scope_all_global",
      "/__import_", "/__video_to_motion", "/__live2d_motion_delete", "/__motion_learn_", "/__todo_safetynet", "/__backup_core_zip", "/__restore_core_zip", "/__sprite_video_gen_", "/__spatial_continuity", "/__memory_decay_stale", "/__life_autonomy", "/__deployment_mode", "/__cache_retargeted_motion", "/__workbench_upload", "/__wechat_file",
      "/__phone_audio", "/__screenrec_audio", "/__live_voice_clip", "/__moment_image",
      "/__recording_upload", "/__tool_transcribe", "/__moment_people", "/__person_face",
      "/__person_avatar", "/__owner_card_avatar", "/__owner_card_face", "/__owner_card_voiceprint",
      "/__scan_page", "/__scan_pdf",
    ];
    if (LOOPBACK_ONLY_PREFIXES.some((p) => pathname === p || pathname.startsWith(p)) && !isLoopback(req.socket.remoteAddress)) {
      res.statusCode = 403; res.end("loopback only"); return;
    }
    try {
      if (req.method === "POST" && (req.url || "").startsWith("/__recording_upload")) {
        await handleRecordingUpload(req, res);
        return;
      }
      if (new URL(req.url || "/", "http://x").pathname === "/__tool_transcribe") {
        await handleToolTranscribe(req, res);
        return;
      }
      if (req.method === "GET" && (req.url || "").startsWith("/__phone_audio")) {
        servePhoneAudio(req, res);
        return;
      }
      if (req.method === "GET" && new URL(req.url || "/", "http://x").pathname === "/__wechat_file") {
        serveWechatStagedFile(req, res);
        return;
      }
      if (req.method === "POST" && new URL(req.url || "/", "http://x").pathname === "/__workbench_upload") {
        await handleWorkbenchUpload(req, res);
        return;
      }
      if (req.method === "GET" && (req.url || "").startsWith("/__screenrec_audio")) {
        serveScreenrecAudio(req, res);
        return;
      }
      if (req.method === "GET" && (req.url || "").startsWith("/__live_voice_clip")) {
        serveLiveVoiceClip(req, res);
        return;
      }
      if (["/__moment_people", "/__moment_people_photo"].includes(new URL(req.url || "/", "http://x").pathname)) {
        await handleMomentPeople(req, res, { db: peopleDb, detect: detectMomentFaces });
        return;
      }
      if (req.method === "GET" && new URL(req.url || "/", "http://x").pathname === "/__moment_image") {
        serveMomentImage(peopleDb(), req, res);
        return;
      }
      if ((req.url || "").startsWith("/__person_face")) {
        if (req.method === "POST") { await handlePersonFaceUpload(req, res); scheduleFaceSync(); }
        else servePersonFace(req, res);
        return;
      }
      if ((req.url || "").startsWith("/__person_avatar")) {
        if (req.method === "POST") { await handlePersonAvatarUpload(req, res); }
        else servePersonAvatar(req, res);
        return;
      }
      if ((req.url || "").startsWith("/__owner_card_avatar")) {
        if (req.method === "POST") { await handleOwnerCardImageUpload(req, res, "avatar"); }
        else serveOwnerCardImage(req, res, "avatar");
        return;
      }
      if ((req.url || "").startsWith("/__owner_card_face")) {
        if (req.method === "POST") { await handleOwnerCardImageUpload(req, res, "face"); }
        else serveOwnerCardImage(req, res, "face");
        return;
      }
      if (req.method === "POST" && (req.url || "").startsWith("/__owner_card_voiceprint")) {
        await handleOwnerCardVoiceprintUpload(req, res);
        return;
      }
      if (req.method === "GET" && (req.url || "").startsWith("/__scan_page")) {
        serveScanPageHttp(req, res);
        return;
      }
      if (req.method === "GET" && (req.url || "").startsWith("/__scan_pdf")) {
        serveScanPdfHttp(req, res);
        return;
      }
      if (req.method === "POST" && (req.url || "").startsWith("/__import_avatar")) {
        const imported = await importAvatarFromRequest(req);
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify(imported));
        return;
      }
      if (req.method === "POST" && (req.url || "").startsWith("/__import_sprite")) {
        try {
          const imported = await importSpriteFromRequest(req);
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(imported));
        } catch (e) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(e instanceof Error ? e.message : "导入失败");
        }
        return;
      }
      if (req.method === "POST" && (req.url || "").startsWith("/__import_shimeji")) {
        try {
          const query = new URL(req.url || "/", "http://localhost").searchParams;
          const parts = parseMultipart(await readBody(req), String(req.headers["content-type"] || ""));
          const zipPart = parts.find((p) => p.name === "file") ?? parts[0];
          if (!zipPart?.data?.length) throw new Error("请上传 Shimeji .zip 贴图包");
          const rawLabel = (query.get("label") || path.basename(zipPart.filename || "Shimeji桌宠", ".zip")).trim();
          const imported = await importShimejiZipToDir(zipPart.data, avatarDir(), rawLabel);
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(imported));
        } catch (e) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "Shimeji 贴图包导入失败" }));
        }
        return;
      }
      if (req.method === "GET" && new URL(req.url || "/", "http://localhost").pathname === "/__sprite_video_gen_config") {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ ok: true, config: getPublicVideoGenConfig() }));
        return;
      }
      if (req.method === "POST" && new URL(req.url || "/", "http://localhost").pathname === "/__sprite_video_gen_config") {
        try {
          const body = JSON.parse((await readBody(req)).toString("utf8") || "{}") as Record<string, unknown>;
          const saved = saveVideoGenConfig({
            ...(typeof body.provider === "string" ? { provider: body.provider as "siliconflow" | "openai_compatible" | "custom" } : {}),
            ...(typeof body.baseUrl === "string" ? { baseUrl: body.baseUrl } : {}),
            ...(typeof body.statusUrl === "string" ? { statusUrl: body.statusUrl } : {}),
            ...(typeof body.apiKey === "string" ? { apiKey: body.apiKey } : {}),
            ...(typeof body.model === "string" ? { model: body.model } : {}),
            ...(typeof body.chromaMode === "string" ? { chromaMode: body.chromaMode as "auto" | "magenta" | "green" | "none" } : {}),
          });
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ok: true, config: saved }));
        } catch (e) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "保存失败" }));
        }
        return;
      }
      if (req.method === "POST" && new URL(req.url || "/", "http://localhost").pathname === "/__sprite_video_gen_slot") {
        try {
          const body = JSON.parse((await readBody(req)).toString("utf8") || "{}") as Record<string, unknown>;
          const rel = String(body.rel || "").trim().replace(/^\/+/, "");
          if (!rel || rel.includes("..")) throw new Error("请先选择一个已导入的 2D 差分形象");
          const fullManifest = path.resolve(avatarDir(), rel);
          const rootResolved = path.resolve(avatarDir());
          if (!fullManifest.startsWith(rootResolved + path.sep)) throw new Error("非法的形象路径");
          const targetDir = path.dirname(fullManifest);
          const result = await generateVideoAndInstallSlot({
            avatarDir: targetDir,
            slotKey: String(body.slotKey || "idle"),
            asVariant: body.asVariant === true,
            character: typeof body.character === "string" ? body.character : undefined,
            prompt: typeof body.prompt === "string" ? body.prompt : undefined,
          });
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(result));
        } catch (e) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "生视频入槽失败" }));
        }
        return;
      }
      if (req.method === "POST" && (req.url || "").startsWith("/__import_pmx")) {
        try {
          const imported = await importPmxFromRequest(req);
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(imported));
        } catch (error) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
        }
        return;
      }
      if (req.method === "POST" && (req.url || "").startsWith("/__import_3d")) {
        try {
          const imported = await import3dFromRequest(req);
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(imported));
        } catch (e) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(e instanceof Error ? e.message : "3D 形象导入失败");
        }
        return;
      }
      if (req.method === "POST" && (req.url || "").startsWith("/__import_motion_fbx")) {
        try {
          const imported = await importFbxMotionFromRequest(req);
          announceMotionLibraryChange("fbx", imported);
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(imported));
        } catch (e) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(e instanceof Error ? e.message : "FBX 动作导入失败");
        }
        return;
      }
      if (req.method === "POST" && (req.url || "").startsWith("/__import_motion_vrma")) {
        try {
          const imported = await importVrmaMotionFromRequest(req);
          announceMotionLibraryChange("vrma", imported);
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(imported));
        } catch (e) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(e instanceof Error ? e.message : "VRMA motion intake failed");
        }
        return;
      }
      if (req.method === "POST" && (req.url || "").startsWith("/__import_motion_vmd")) {
        try {
          const imported = await importVmdMotionFromRequest(req);
          announceMotionLibraryChange("vmd", imported);
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(imported));
        } catch (e) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(e instanceof Error ? e.message : "VMD motion intake failed");
        }
        return;
      }
      if (req.method === "GET" && new URL(req.url || "/", "http://localhost").pathname === "/__video_to_motion_preflight") {
        try {
          const hw = await probeMotionExtractionHardware();
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ok: true, ...hw }));
        } catch (e) {
          res.statusCode = 500;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }));
        }
        return;
      }
      if (req.method === "POST" && new URL(req.url || "/", "http://localhost").pathname === "/__video_to_motion_clear_vram") {
        try {
          const cleared = await unloadLocalOllamaModelsForVram();
          await new Promise((r) => setTimeout(r, 400));
          const hw = await probeMotionExtractionHardware();
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ok: true, ...cleared, ...hw }));
        } catch (e) {
          res.statusCode = 500;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }));
        }
        return;
      }
      if (req.method === "POST" && new URL(req.url || "/", "http://localhost").pathname === "/__video_to_motion") {
        try {
          const query = new URL(req.url || "/", "http://localhost").searchParams;
          const parts = parseMultipart(await readBody(req), String(req.headers["content-type"] || ""));
          const source = parts.find((part) => part.name === "file") ?? parts[0];
          if (!source?.data?.length) throw new Error("请选择要提取动作的短视频（MP4 / WebM / MOV / GIF）");
          const rawLabel = (query.get("name") || path.basename(source.filename || "learned", path.extname(source.filename || ""))).trim();
          const label = rawLabel.slice(0, 32) || "学成动作";
          const rawTargets = (query.get("targets") || "vrma,vmd,live2d").split(",").map((s) => s.trim().toLowerCase());
          const targets = rawTargets.filter((t): t is VideoMotionTarget => t === "vrma" || t === "vmd" || t === "live2d");
          const startSec = Number(query.get("start") ?? 0) || 0;
          const durationSec = Number(query.get("duration") ?? 8) || 8;
          const rawBackend = (query.get("backend") || "auto").trim().toLowerCase();
          const backend: VideoMotionBackend = rawBackend === "gvhmr" || rawBackend === "mediapipe" ? rawBackend : "auto";
          const scopeModelId = query.get("scope") === "model" ? (query.get("modelId")?.trim() || undefined) : undefined;
          const supportedSem = new Set<string>(SEMANTIC_ACTIONS);
          const semanticActions = [...new Set(
            query.getAll("semantic")
              .flatMap((v) => v.split(","))
              .map((v) => v.trim())
              .filter((v): v is SemanticAction => supportedSem.has(v)),
          )];

          const extracted = await runVideoToMotionExtraction({
            videoBuffer: source.data,
            originalFileName: source.filename || "clip.mp4",
            label,
            targets: targets.length ? targets : ["vrma", "vmd", "live2d"],
            backend,
            startSec,
            durationSec,
          });

          const saved: Record<string, unknown> = {};
          const safeSlug = label.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, "").slice(0, 20) || "learned";

          if (extracted.vrma) {
            const vrmaRes = vrmaMotionAssetStore.import(extracted.vrma, {
              schemaVersion: 1,
              originalFileName: `video-${safeSlug}.vrma`,
              ...(scopeModelId ? { modelId: scopeModelId } : {}),
              ...(semanticActions.length ? { semanticActions } : {}),
            });
            saved.vrma = vrmaRes.source.originalFileName;
            announceMotionLibraryChange("vrma", vrmaRes);
          }
          if (extracted.vmd) {
            const vmdRes = vmdMotionAssetStore.import(extracted.vmd, {
              schemaVersion: 1,
              originalFileName: `video-${safeSlug}.vmd`,
              ...(scopeModelId ? { modelId: scopeModelId } : {}),
              ...(semanticActions.length ? { semanticActions } : {}),
            });
            saved.vmd = vmdRes.source.originalFileName;
            announceMotionLibraryChange("vmd", vmdRes);
          }
          if (extracted.live2d) {
            const l2dItem = saveLive2dMotion({
              label,
              motion: extracted.live2d,
              triggers: semanticActions.length ? semanticActions : [label],
              source: "video",
            });
            saved.live2d = {
              ...l2dItem,
              url: `http://localhost:${AVATAR_PORT_NOW}/__live2d_motion_file/${encodeURIComponent(l2dItem.fileName)}`,
            };
          }

          console.log(`[视频学动作] 「${label}」提取成功（${extracted.frameCount} 帧 / ${extracted.duration}s）→ ${Object.keys(saved).join(" + ")}`);
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({
            ok: true,
            label,
            duration: extracted.duration,
            frameCount: extracted.frameCount,
            poseHits: extracted.poseHits,
            faceHits: extracted.faceHits,
            backend: extracted.backend,
            ...(extracted.backendNote ? { backendNote: extracted.backendNote } : {}),
            saved,
          }));
        } catch (e) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(e instanceof Error ? e.message : "视频动作提取失败");
        }
        return;
      }
      if (req.method === "GET" && new URL(req.url || "/", "http://localhost").pathname === "/__live2d_motions") {
        const items = listLive2dMotions().map((it) => ({
          ...it,
          url: `http://localhost:${AVATAR_PORT_NOW}/__live2d_motion_file/${encodeURIComponent(it.fileName)}`,
        }));
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ schemaVersion: 1, items }));
        return;
      }
      if (req.method === "GET" && (req.url || "").startsWith("/__live2d_motion_file/")) {
        const name = decodeURIComponent((new URL(req.url || "/", "http://localhost").pathname).slice("/__live2d_motion_file/".length));
        const file = resolveLive2dMotionFile(name);
        if (!file) { res.statusCode = 404; res.end(); return; }
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        fs.createReadStream(file).pipe(res);
        return;
      }
      if (req.method === "GET" && new URL(req.url || "/", "http://localhost").pathname === "/__todo_safetynet") {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        if (privacyOn()) { res.end(JSON.stringify({ privacyMasked: true, items: [] })); return; }
        res.end(JSON.stringify(getNightlySafetyNetView()));
        return;
      }
      if (req.method === "POST" && new URL(req.url || "/", "http://localhost").pathname === "/__todo_safetynet_decide") {
        try {
          const raw = JSON.parse((await readBody(req, 64 * 1024)).toString("utf8") || "{}") as { id?: string; decision?: "add" | "dismiss" };
          const dec = raw.decision === "dismiss" ? "dismiss" : "add";
          const result = decideNightlySafetyNetItem(String(raw.id ?? ""), dec);
          if (dec === "add" && result.ok) broadcastTodos();
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ...result, view: getNightlySafetyNetView() }));
        } catch (e) {
          res.statusCode = 400;
          res.end(e instanceof Error ? e.message : "safety net decide failed");
        }
        return;
      }
      if (req.method === "GET" && new URL(req.url || "/", "http://localhost").pathname === "/__deployment_mode") {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ ok: true, ...getDeploymentModeView() }));
        return;
      }
      if (req.method === "POST" && new URL(req.url || "/", "http://localhost").pathname === "/__deployment_mode") {
        try {
          const raw = JSON.parse((await readBody(req, 64 * 1024)).toString("utf8") || "{}") as { topology?: string };
          const topo = normalizeDeploymentTopology(raw.topology);
          if (!topo) { res.statusCode = 400; res.end("invalid topology"); return; }
          saveDeploymentTopology(topo);
          syncRelayWithDeploymentMode();
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ok: true, ...getDeploymentModeView() }));
        } catch (e) {
          res.statusCode = 400;
          res.end(e instanceof Error ? e.message : "deployment mode update failed");
        }
        return;
      }
      if (req.method === "GET" && new URL(req.url || "/", "http://localhost").pathname === "/__life_autonomy") {
        try {
          const snap = await getLifeAutonomySnapshot();
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(snap));
        } catch (e) {
          res.statusCode = 500;
          res.end(e instanceof Error ? e.message : "life autonomy snapshot failed");
        }
        return;
      }
      if (req.method === "POST" && new URL(req.url || "/", "http://localhost").pathname === "/__life_autonomy_prefs") {
        try {
          const raw = JSON.parse((await readBody(req, 64 * 1024)).toString("utf8") || "{}") as Parameters<typeof patchLifeAutonomyPrefs>[0];
          patchLifeAutonomyPrefs(raw);
          const snap = await getLifeAutonomySnapshot();
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(snap));
        } catch (e) {
          res.statusCode = 400;
          res.end(e instanceof Error ? e.message : "life autonomy prefs rejected");
        }
        return;
      }
      if (req.method === "POST" && new URL(req.url || "/", "http://localhost").pathname === "/__life_autonomy_action") {
        try {
          const raw = JSON.parse((await readBody(req, 64 * 1024)).toString("utf8") || "{}") as {
            op?: string;
            id?: string;
            domain?: LifeDomainKey;
            kind?: string;
            title?: string;
            note?: string;
            placeHint?: string;
            dueDays?: number;
            status?: LifeItemStatus;
          };
          if (raw.op === "dismiss_card" && raw.id) {
            dismissLifeCareCard(raw.id, raw.domain);
          } else if (raw.op === "add_wish" && raw.title) {
            const k: LifeWishKind = raw.kind === "media" || raw.kind === "place" || raw.kind === "buy" ? raw.kind : "food";
            addLifeWish({ kind: k, title: raw.title, note: raw.note, source: "manual" });
          } else if (raw.op === "wish_status" && raw.id) {
            updateLifeWishStatus(raw.id, raw.status === "dismissed" ? "dismissed" : "done");
          } else if (raw.op === "add_recurring" && raw.title) {
            const k: LifeRecurringKind =
              raw.kind === "return_window" || raw.kind === "renewal" || raw.kind === "routine_care" ? raw.kind : "restock";
            const dueAtMs = typeof raw.dueDays === "number" && raw.dueDays > 0 ? Date.now() + raw.dueDays * 86_400_000 : null;
            addLifeRecurring({ kind: k, title: raw.title, placeHint: raw.placeHint, dueAtMs, source: "manual" });
          } else if (raw.op === "recurring_status" && raw.id) {
            updateLifeRecurringStatus(raw.id, raw.status === "dismissed" ? "dismissed" : "done");
          }
          const snap = await getLifeAutonomySnapshot();
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(snap));
        } catch (e) {
          res.statusCode = 400;
          res.end(e instanceof Error ? e.message : "life autonomy action rejected");
        }
        return;
      }
      if (req.method === "GET" && new URL(req.url || "/", "http://localhost").pathname === "/__spatial_continuity") {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ ok: true, continuity: getSpatialContinuitySnapshot() }));
        return;
      }
      if (req.method === "GET" && new URL(req.url || "/", "http://localhost").pathname === "/__memory_decay_stale") {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        if (privacyOn()) { res.end(JSON.stringify({ ok: true, privacyMasked: true, items: [] })); return; }
        res.end(JSON.stringify({ ok: true, items: listStaleTemporaryProfileFacts() }));
        return;
      }
      if (req.method === "GET" && new URL(req.url || "/", "http://localhost").pathname === "/__backup_core_zip") {
        if (privacyOn()) {
          res.statusCode = 403;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end("隐私模式已开启，已暂停导出核心个人数据库备份");
          return;
        }
        try {
          const snap = buildCorePersonalBackupZip();
          res.setHeader("Content-Type", "application/zip");
          res.setHeader("Content-Disposition", `attachment; filename="${snap.fileName}"`);
          res.setHeader("X-Partita-File-Count", String(snap.includedFiles.length));
          res.end(snap.zipBuffer);
        } catch (e) {
          res.statusCode = 500;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(e instanceof Error ? e.message : "backup failed");
        }
        return;
      }
      if (req.method === "POST" && new URL(req.url || "/", "http://localhost").pathname === "/__restore_core_zip") {
        try {
          const rawZip = await readBody(req, 64 * 1024 * 1024);
          const restored = restoreCorePersonalBackupZip(rawZip);
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(restored));
        } catch (e) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "restore failed" }));
        }
        return;
      }
      if (req.method === "GET" && new URL(req.url || "/", "http://localhost").pathname === "/__motion_learn_state") {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify(getMotionLearnState()));
        return;
      }
      if (req.method === "POST" && new URL(req.url || "/", "http://localhost").pathname === "/__motion_learn_prefs") {
        try {
          const raw = JSON.parse((await readBody(req, 64 * 1024)).toString("utf8") || "{}") as Record<string, unknown>;
          const prefs = patchMotionLearnPrefs({
            ...(typeof raw.enabled === "boolean" ? { enabled: raw.enabled } : {}),
            ...(typeof raw.fromRana === "boolean" ? { fromRana: raw.fromRana } : {}),
            ...(typeof raw.allow2dAiGen === "boolean" ? { allow2dAiGen: raw.allow2dAiGen } : {}),
            ...(typeof raw.dailyQuotaMax === "number" ? { dailyQuotaMax: raw.dailyQuotaMax } : {}),
          });
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ok: true, prefs, state: getMotionLearnState() }));
        } catch (e) {
          res.statusCode = 400;
          res.end(e instanceof Error ? e.message : "invalid prefs");
        }
        return;
      }
      if (req.method === "POST" && new URL(req.url || "/", "http://localhost").pathname === "/__motion_learn_scan") {
        const result = await scanRanaForMotionIdeas({ force: true });
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ ...result, state: getMotionLearnState() }));
        return;
      }
      if (req.method === "POST" && new URL(req.url || "/", "http://localhost").pathname === "/__motion_learn_decide") {
        try {
          const raw = JSON.parse((await readBody(req, 64 * 1024)).toString("utf8") || "{}") as { id?: string; decision?: "dismiss" | "learn"; characterDesc?: string };
          const dec = raw.decision === "dismiss" ? "dismiss" : "learn";
          const result = decideMotionIdea(String(raw.id ?? ""), dec, { characterDesc: raw.characterDesc });
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ...result, state: getMotionLearnState() }));
        } catch (e) {
          res.statusCode = 400;
          res.end(e instanceof Error ? e.message : "decide failed");
        }
        return;
      }
      if (req.method === "POST" && new URL(req.url || "/", "http://localhost").pathname === "/__live2d_motion_delete") {
        const id = new URL(req.url || "/", "http://localhost").searchParams.get("id")?.trim() ?? "";
        const deleted = id ? deleteLive2dMotion(id) : false;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ ok: deleted, id }));
        return;
      }
      if (req.method === "GET" && (req.url || "").startsWith("/__motion_catalog")) {
        const modelId = new URL(req.url || "/", "http://localhost").searchParams.get("modelId") || undefined;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ schemaVersion: 1, items: [...fbxMotionAssetStore.list(modelId), ...vrmaMotionAssetStore.list(modelId), ...vmdMotionAssetStore.list(modelId)] }));
        return;
      }
      if (req.method === "POST" && new URL(req.url || "/", "http://localhost").pathname === "/__motion_scope") {
        try {
          const query = new URL(req.url || "/", "http://localhost").searchParams;
          const assetId = query.get("assetId")?.trim() ?? "";
          const scope = query.get("scope") === "model" ? "model" as const : "global" as const;
          const semanticParam = query.getAll("semantic");
          const result = updateMotionAssetScope(ASSET_LIBRARY_DIR, assetId, {
            scope,
            ...(query.get("modelId")?.trim() ? { modelId: query.get("modelId")!.trim() } : {}),
            ...(semanticParam.length ? { semanticActions: semanticParam.flatMap((value) => value.split(",")).map((value) => value.trim()).filter(Boolean) } : {}),
          });
          const where = result.binding.globallyAvailable ? "所有模型" : `${result.binding.modelIds.length} 个模型`;
          console.log(`[动作库] 「${result.originalFileName}」适用范围改为：${where}`);
          announceMotionLibraryChange(result.format as "fbx" | "vrma" | "vmd", { source: { originalFileName: result.originalFileName } });
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ schemaVersion: 1, item: result }));
        } catch (e) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(e instanceof Error ? e.message : "motion scope update rejected");
        }
        return;
      }
      if (req.method === "POST" && new URL(req.url || "/", "http://localhost").pathname === "/__motion_delete") {
        try {
          const assetId = new URL(req.url || "/", "http://localhost").searchParams.get("assetId")?.trim() ?? "";
          const removed = deleteMotionAsset(ASSET_LIBRARY_DIR, assetId);
          const bound = removed.semanticActions.length ? `绑着 ${removed.semanticActions.join("、")}` : "未绑语义";
          console.log(`[动作库] 已删除「${removed.originalFileName}」（${removed.format}，${bound}`
            + `${removed.boundModels.length ? `，限 ${removed.boundModels.length} 个模型` : ""}`
            + `${removed.derivedRemoved ? `，连带清掉 ${removed.derivedRemoved} 份派生缓存` : ""}）`);
          announceMotionLibraryChange(removed.format as "fbx" | "vrma" | "vmd", { source: { originalFileName: removed.originalFileName } });
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ schemaVersion: 1, removed }));
        } catch (e) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(e instanceof Error ? e.message : "motion delete rejected");
        }
        return;
      }
      if (req.method === "POST" && new URL(req.url || "/", "http://localhost").pathname === "/__avatar_delete") {
        try {
          const query = new URL(req.url || "/", "http://localhost").searchParams;
          const rel = query.get("rel")?.trim() ?? "";
          const keep = query.getAll("keep").map((value) => value.trim()).filter(Boolean);
          const result = deleteImportedAvatar(AVATAR_DIR, rel, keep);
          console.log(result.keptForOthers
            ? `[形象] 「${rel}」已从列表移除；目录还被别的形象用着，文件保留`
            : `[形象] 已删除「${rel}」：目录 ${result.removedDir ?? "(已不存在)"}，${result.files} 个文件 `
              + `${(result.bytes / 1048576).toFixed(1)}MB`);
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ schemaVersion: 1, ...result }));
        } catch (e) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(e instanceof Error ? e.message : "avatar delete rejected");
        }
        return;
      }
      if (req.method === "POST" && new URL(req.url || "/", "http://localhost").pathname === "/__motion_scope_all_global") {
        try {
          const changed = makeAllMotionAssetsGlobal(ASSET_LIBRARY_DIR);
          console.log(`[动作库] 全部设为全局可用：改动 ${changed.length} 条${changed.length ? `（${changed.slice(0, 4).map((item) => item.originalFileName).join("、")}${changed.length > 4 ? "…" : ""}）` : ""}`);
          if (changed.length) broadcast({ type: "motion_library_changed", payload: { format: changed[0].format as "fbx" | "vrma" | "vmd", originalFileName: changed[0].originalFileName } });
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ schemaVersion: 1, changed: changed.length }));
        } catch (e) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(e instanceof Error ? e.message : "bulk scope update rejected");
        }
        return;
      }
      if (req.method === "GET" && new URL(req.url || "/", "http://localhost").pathname === "/__retargeted_motions") {
        const modelId = new URL(req.url || "/", "http://localhost").searchParams.get("modelId") || "";
        const items = modelId ? fbxMotionAssetStore.listRetargeted(modelId) : [];
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ schemaVersion: 1, items }));
        return;
      }
      if (req.method === "POST" && pathname === "/__cache_retargeted_motion") {
        try {
          const payload = JSON.parse((await readBody(req, 16 * 1024 * 1024)).toString("utf8")) as RetargetedMotionCachePayload;
          const cached = fbxMotionAssetStore.storeRetargeted(payload);
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(cached));
        } catch (e) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(e instanceof Error ? e.message : "retarget cache rejected");
        }
        return;
      }
      if (req.method === "GET" && pathname.startsWith("/__module_asset/")) {
        const sub = decodeURIComponent(pathname.slice("/__module_asset/".length)).replace(/^\/+/, "");
        const firstSlash = sub.indexOf("/");
        const isLive2dCore = sub === "live2dcubismcore.min.js";
        const pkgId = isLive2dCore ? "avatar-live2d-engine" : (firstSlash > 0 ? sub.slice(0, firstSlash) : "");
        const innerRel = isLive2dCore ? "live2dcubismcore.min.js" : (firstSlash > 0 ? sub.slice(firstSlash + 1) : "");
        if ((pkgId !== "avatar-live2d-engine" && pkgId !== "avatar-by107-full") || !innerRel || innerRel.includes("..")) {
          res.statusCode = 404; res.end("not found"); return;
        }
        const modBase = moduleInstallDir(pkgId);
        const modTarget = path.resolve(modBase, innerRel);
        if (!isPathInsideDir(modBase, modTarget)) { res.statusCode = 403; res.end("forbidden"); return; }
        let realModBase = modBase;
        let realModFull = modTarget;
        try {
          realModBase = fs.realpathSync(modBase);
          realModFull = fs.realpathSync(modTarget);
        } catch {
          res.statusCode = 404; res.end("not found"); return;
        }
        if (!isPathInsideDir(realModBase, realModFull)) { res.statusCode = 403; res.end("forbidden"); return; }
        fs.stat(realModFull, (err, st) => {
          if (err || !st.isFile()) { res.statusCode = 404; res.end("not found"); return; }
          res.setHeader("Content-Type", AVATAR_MIME[path.extname(realModFull).toLowerCase()] || "application/octet-stream");
          res.setHeader("Content-Length", String(st.size));
          const stream = fs.createReadStream(realModFull);
          stream.on("error", () => { if (!res.headersSent) res.statusCode = 500; res.end(); });
          stream.pipe(res);
        });
        return;
      }
      const rel = decodeURIComponent((req.url || "/").split("?")[0]).replace(/^\/+/, "");
      const full = path.resolve(AVATAR_DIR, rel);
      if (!isPathInsideDir(AVATAR_DIR, full)) { res.statusCode = 403; res.end("forbidden"); return; }
      let realBase = path.resolve(AVATAR_DIR);
      let realFull = full;
      try {
        realBase = fs.realpathSync(AVATAR_DIR);
        realFull = fs.realpathSync(full);
      } catch {
        console.warn(`[形象服务] 404: ${rel}`); res.statusCode = 404; res.end("not found"); return;
      }
      if (!isPathInsideDir(realBase, realFull)) { res.statusCode = 403; res.end("forbidden"); return; }
      fs.stat(realFull, (err, st) => {
        if (err || !st.isFile()) { console.warn(`[形象服务] 404: ${rel}`); res.statusCode = 404; res.end("not found"); return; }
        res.setHeader("Content-Type", AVATAR_MIME[path.extname(realFull).toLowerCase()] || "application/octet-stream");
        res.setHeader("Content-Length", String(st.size));
        const stream = fs.createReadStream(realFull);
        stream.on("error", () => { if (!res.headersSent) res.statusCode = 500; res.end(); });
        stream.pipe(res);
      });
    } catch { res.statusCode = 400; res.end("bad request"); }
  });
  const bindHost = process.env.PARTITA_REMOTE === "1" ? undefined : "127.0.0.1";
  srv.on("error", (e: any) => {
    if (e?.code === "EADDRINUSE") {
      avatarRetries++;
      if (avatarRetries >= 15) { console.error(`[形象服务] 端口 ${AVATAR_PORT_NOW} 连续 ${avatarRetries} 次占用，停止重试`); return; }
      console.warn(`[形象服务] 端口 ${AVATAR_PORT_NOW} 占用，1 秒后重试…（${avatarRetries}/15）`);
      setTimeout(() => srv.listen(AVATAR_PORT_NOW, bindHost), 1000);
    } else console.warn("[形象服务] 出错：", e?.message);
  });
  srv.listen(AVATAR_PORT_NOW, bindHost, () => { avatarRetries = 0; console.log(`[形象服务] 导入的模型经 http://localhost:${AVATAR_PORT_NOW}/ 提供（目录 ${AVATAR_DIR}）`); });
}
