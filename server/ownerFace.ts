import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { cachePath, dataPath, resPath } from "./paths";
import { peopleDb } from "./people";
import { faceFile } from "./personFace";
import { privacyOn } from "./privacy";

export type OwnerFaceVerdict = "owner" | "known" | "other" | "unknown";

export interface KnownFaceCandidate {
  id: number;
  label: string;
  imagePath: string;
  mtimeMs: number;
  size: number;
}

export interface OwnerFacePersonOption {
  id: number;
  label: string;
  hasFace: boolean;
}

export interface OwnerFaceStatusView {
  enrolled: boolean;
  sampleCount: number;
  updatedAt: number | null;
  knownFaceCount: number;
  peopleOptions: OwnerFacePersonOption[];
  modelReady: boolean;
  modelHint?: string;
}

export interface OwnerFaceDiag {
  w: number;
  h: number;
  mean: number;
  p95: number;
  p99: number;
  max: number;
  stage: string;
  bestDet?: number;
  bestBox?: [number, number];
}

export interface OwnerFaceVerifyResult {
  verdict: OwnerFaceVerdict;
  score?: number;
  faceCount: number;
  matchedPersonId?: number;
  matchedPersonName?: string;
  reason: string;
  diag?: OwnerFaceDiag;
}

export interface OwnerFaceEnrollResult {
  ok: boolean;
  status: OwnerFaceStatusView;
  message: string;
}

export type FaceExtractorFn = (imageBase64: string) => Promise<ExtractedFace[]>;

export const OWNER_FACE_MATCH_THRESHOLD = 0.40;
export const KNOWN_FACE_MATCH_THRESHOLD = 0.42;
export const OWNER_FACE_OTHER_CEIL = 0.36;
export const OWNER_FACE_MIN_BOX_PX = 56;
export const SINGLE_FACE_MIN_SCORE = 0.72;
export const OWNER_FACE_MAX_SAMPLES = 5;

export interface SingleFaceValidationResult {
  ok: boolean;
  reason: "ok" | "invalid_image" | "model_missing" | "worker_failed" | "no_face" | "face_too_small_or_blurry" | "multiple_faces";
  message: string;
  faceCount: number;
  score?: number;
  box?: [number, number, number, number];
  vec?: number[];
}

export interface ExtractedFace {
  box: [number, number, number, number];
  score: number;
  vec: number[];
}

const WORKER_IDLE_MS = 5 * 60_000;
const WORKER_TIMEOUT_MS = 12_000;
const DET_NAME = "face_detection_yunet_2023mar.onnx";
const REC_NAME = "face_recognition_sface_2021dec.onnx";

interface StoredOwnerFace {
  version: 1;
  updatedAt: number;
  samples: number[][];
}

interface KnownFaceCacheEntry {
  mtimeMs: number;
  size: number;
  vec: number[] | null;
}

let cachedTemplate: StoredOwnerFace | null | undefined = undefined;
let cachedFile: string | null = null;
let cachedKnownMap: Record<string, KnownFaceCacheEntry> | null = null;
let cachedKnownFile: string | null = null;
let lastWorkerDiag: OwnerFaceDiag | null = null;

function storePath(): string {
  return dataPath("owner-face.json");
}

function knownCachePath(): string {
  return dataPath("known-faces-cache.json");
}

function loadKnownCache(): Record<string, KnownFaceCacheEntry> {
  const file = knownCachePath();
  if (cachedKnownFile === file && cachedKnownMap !== null) return cachedKnownMap;
  cachedKnownFile = file;
  try {
    if (!fs.existsSync(file)) {
      cachedKnownMap = {};
      return cachedKnownMap;
    }
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, KnownFaceCacheEntry>;
    cachedKnownMap = raw && typeof raw === "object" ? raw : {};
    return cachedKnownMap;
  } catch {
    cachedKnownMap = {};
    return cachedKnownMap;
  }
}

function saveKnownCache(map: Record<string, KnownFaceCacheEntry>): void {
  const file = knownCachePath();
  cachedKnownFile = file;
  cachedKnownMap = map;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(map), "utf8");
    fs.renameSync(tmp, file);
  } catch {  }
}

export function listKnownFaceCandidates(): KnownFaceCandidate[] {
  try {
    const db = peopleDb();
    if (!db) return [];
    const rows = db
      .prepare("SELECT id, label FROM people WHERE is_owner = 0 AND TRIM(label) != ''")
      .all() as { id: number; label: string }[];
    const out: KnownFaceCandidate[] = [];
    for (const r of rows) {
      const f = faceFile(r.id);
      if (!f) continue;
      const st = fs.statSync(f, { throwIfNoEntry: false });
      if (!st || !st.isFile() || st.size <= 0) continue;
      out.push({
        id: r.id,
        label: r.label.trim().slice(0, 32),
        imagePath: f,
        mtimeMs: Math.round(st.mtimeMs),
        size: st.size,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function resolveKnownVectors(
  candidates: readonly KnownFaceCandidate[],
  extractor: FaceExtractorFn,
): Promise<Array<{ id: number; label: string; vec: number[] }>> {
  if (!candidates.length) return [];
  const cache = loadKnownCache();
  const activeKeys = new Set<string>();
  let dirty = false;
  const out: Array<{ id: number; label: string; vec: number[] }> = [];

  for (const c of candidates) {
    const key = String(c.id);
    activeKeys.add(key);
    const hit = cache[key];
    if (hit && hit.mtimeMs === c.mtimeMs && hit.size === c.size) {
      if (Array.isArray(hit.vec) && hit.vec.length >= 64) {
        out.push({ id: c.id, label: c.label, vec: hit.vec });
      }
      continue;
    }
    try {
      const b64 = fs.readFileSync(c.imagePath).toString("base64");
      const faces = await extractor(b64);
      const clear = faces.filter((f) => Math.min(f.box[2], f.box[3]) >= 40);
      const vec = clear.length > 0 ? clear[0].vec : null;
      cache[key] = { mtimeMs: c.mtimeMs, size: c.size, vec };
      dirty = true;
      if (vec) out.push({ id: c.id, label: c.label, vec });
    } catch {
    }
  }

  for (const k of Object.keys(cache)) {
    if (!activeKeys.has(k)) {
      delete cache[k];
      dirty = true;
    }
  }
  if (dirty) saveKnownCache(cache);
  return out;
}

function loadTemplate(): StoredOwnerFace | null {
  const file = storePath();
  if (cachedFile === file && cachedTemplate !== undefined) return cachedTemplate;
  cachedFile = file;
  try {
    if (!fs.existsSync(file)) {
      cachedTemplate = null;
      return null;
    }
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<StoredOwnerFace>;
    const samples = Array.isArray(raw?.samples)
      ? raw.samples.filter((v): v is number[] => Array.isArray(v) && v.length >= 64 && v.every((x) => typeof x === "number" && Number.isFinite(x)))
      : [];
    if (!samples.length) {
      cachedTemplate = null;
      return null;
    }
    cachedTemplate = {
      version: 1,
      updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : Date.now(),
      samples: samples.slice(-OWNER_FACE_MAX_SAMPLES),
    };
    return cachedTemplate;
  } catch {
    cachedTemplate = null;
    return null;
  }
}

function saveTemplate(tpl: StoredOwnerFace): void {
  const file = storePath();
  cachedFile = file;
  cachedTemplate = tpl;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(tpl, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (!a.length || a.length !== b.length) return -1;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 1e-9 ? dot / denom : -1;
}

export function resolveOwnerFaceModels(): { ready: boolean; detPath?: string; recPath?: string; hint?: string } {
  const candidates = [
    process.env.PARTITA_OWNER_FACE_MODEL_DIR?.trim(),
    cachePath("models", "face"),
    process.env.PARTITA_FACE_SYNC_DIR?.trim() ? path.join(process.env.PARTITA_FACE_SYNC_DIR.trim(), "models") : "",
  ].filter((d): d is string => Boolean(d));

  for (const dir of candidates) {
    const det = path.join(dir, DET_NAME);
    const rec = path.join(dir, REC_NAME);
    if (fs.existsSync(det) && fs.existsSync(rec)) {
      return { ready: true, detPath: det, recPath: rec };
    }
  }
  return {
    ready: false,
    hint: `未找到本机 YuNet/SFace ONNX 模型（可放在 ${cachePath("models", "face")} 或配置 PARTITA_FACE_SYNC_DIR）`,
  };
}

export function invalidateKnownFacesCache(): void {
  cachedKnownMap = null;
  cachedKnownFile = null;
}

export function listPeopleFaceOptions(limit = 60): OwnerFacePersonOption[] {
  try {
    const db = peopleDb();
    if (!db) return [];
    const rows = db
      .prepare("SELECT id, label FROM people WHERE is_owner = 0 AND TRIM(label) != '' ORDER BY last_heard_at DESC, id DESC LIMIT ?")
      .all(limit) as { id: number; label: string }[];
    return rows
      .map((r) => ({ id: r.id, label: r.label.trim().slice(0, 32), hasFace: faceFile(r.id) !== null }))
      .sort((a, b) => Number(b.hasFace) - Number(a.hasFace));
  } catch {
    return [];
  }
}

export function getOwnerFaceStatus(knownCandidates?: readonly KnownFaceCandidate[]): OwnerFaceStatusView {
  const tpl = loadTemplate();
  const models = resolveOwnerFaceModels();
  const knownCount = knownCandidates ? knownCandidates.length : listKnownFaceCandidates().length;
  return {
    enrolled: Boolean(tpl && tpl.samples.length > 0),
    sampleCount: tpl?.samples.length ?? 0,
    updatedAt: tpl?.updatedAt ?? null,
    knownFaceCount: knownCount,
    peopleOptions: listPeopleFaceOptions(),
    modelReady: models.ready,
    ...(models.hint ? { modelHint: models.hint } : {}),
  };
}

export function clearOwnerFace(): OwnerFaceStatusView {
  const file = storePath();
  cachedFile = file;
  cachedTemplate = null;
  try { fs.rmSync(file, { force: true }); } catch {  }
  return getOwnerFaceStatus();
}

function stripDataUrlBase64(imageDataUrl: string): string | null {
  const m = /^data:image\/(?:jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(imageDataUrl.trim());
  if (m) return m[1].replace(/\s+/g, "");
  if (/^[A-Za-z0-9+/=]{64,}$/.test(imageDataUrl.trim())) return imageDataUrl.trim();
  return null;
}

interface PendingReq {
  resolve: (faces: ExtractedFace[]) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

let workerProc: ChildProcessWithoutNullStreams | null = null;
let workerReadyPromise: Promise<void> | null = null;
let workerIdleTimer: ReturnType<typeof setTimeout> | null = null;
let workerBuf = "";
let workerReqSeq = 0;
const workerPending = new Map<number, PendingReq>();

function failAllPending(reason: string): void {
  for (const [id, p] of [...workerPending.entries()]) {
    clearTimeout(p.timer);
    workerPending.delete(id);
    p.reject(new Error(reason));
  }
}

export function shutdownOwnerFaceWorker(): void {
  if (workerIdleTimer) {
    clearTimeout(workerIdleTimer);
    workerIdleTimer = null;
  }
  const proc = workerProc;
  workerProc = null;
  workerReadyPromise = null;
  workerBuf = "";
  failAllPending("owner_face_worker_closed");
  if (proc && !proc.killed) {
    try { proc.kill(); } catch {  }
  }
}

function bumpIdleTimer(): void {
  if (workerIdleTimer) clearTimeout(workerIdleTimer);
  workerIdleTimer = setTimeout(() => {
    if (workerPending.size === 0) shutdownOwnerFaceWorker();
  }, WORKER_IDLE_MS);
  workerIdleTimer.unref?.();
}

async function ensureWorker(): Promise<ChildProcessWithoutNullStreams> {
  if (workerProc && !workerProc.killed && workerReadyPromise) {
    await workerReadyPromise;
    if (workerProc && !workerProc.killed) return workerProc;
  }
  const models = resolveOwnerFaceModels();
  if (!models.ready || !models.detPath || !models.recPath) {
    throw new Error(models.hint || "本机人脸模型未就绪");
  }
  const script = resPath("scripts", "owner_face_worker.py");
  if (!fs.existsSync(script)) {
    throw new Error(`缺少本机人脸脚本：${script}`);
  }
  const python = process.env.PARTITA_FACE_SYNC_PYTHON || "python";

  const proc = spawn(python, ["-B", script], {
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONDONTWRITEBYTECODE: "1",
      PYTHONIOENCODING: "utf-8",
      PARTITA_FACE_DET_MODEL: models.detPath,
      PARTITA_FACE_REC_MODEL: models.recPath,
    },
  });
  workerProc = proc;
  workerBuf = "";

  let readyResolve: (() => void) | null = null;
  let readyReject: ((err: Error) => void) | null = null;
  workerReadyPromise = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });

  const readyTimer = setTimeout(() => {
    readyReject?.(new Error("本机人脸核验进程启动超时"));
    readyResolve = null;
    readyReject = null;
    shutdownOwnerFaceWorker();
  }, WORKER_TIMEOUT_MS);
  readyTimer.unref?.();

  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (chunk: string) => {
    workerBuf += chunk;
    let nl = workerBuf.indexOf("\n");
    while (nl >= 0) {
      const line = workerBuf.slice(0, nl).trim();
      workerBuf = workerBuf.slice(nl + 1);
      nl = workerBuf.indexOf("\n");
      if (!line) continue;
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
      if ("ready" in msg && readyResolve) {
        clearTimeout(readyTimer);
        if (msg.ready === true) readyResolve();
        else readyReject?.(new Error(String(msg.error || "本机人脸模型加载失败")));
        readyResolve = null;
        readyReject = null;
        continue;
      }
      const id = typeof msg.id === "number" ? msg.id : -1;
      const pending = workerPending.get(id);
      if (!pending) continue;
      clearTimeout(pending.timer);
      workerPending.delete(id);
      if (msg.ok === true && Array.isArray(msg.faces)) {
        if (msg.diag && typeof msg.diag === "object") {
          lastWorkerDiag = msg.diag as OwnerFaceDiag;
        }
        pending.resolve(msg.faces as ExtractedFace[]);
      } else {
        pending.reject(new Error(String(msg.error || "人脸特征提取失败")));
      }
    }
  });

  proc.on("error", (err) => {
    clearTimeout(readyTimer);
    readyReject?.(new Error(`${python} 启动失败：${err.message}`));
    readyResolve = null;
    readyReject = null;
    if (workerProc === proc) {
      workerProc = null;
      workerReadyPromise = null;
    }
    failAllPending(`worker_error:${err.message}`);
  });

  proc.on("close", () => {
    clearTimeout(readyTimer);
    readyReject?.(new Error("本机人脸核验进程已退出"));
    readyResolve = null;
    readyReject = null;
    if (workerProc === proc) {
      workerProc = null;
      workerReadyPromise = null;
    }
    failAllPending("worker_closed");
  });

  await workerReadyPromise;
  bumpIdleTimer();
  return proc;
}

async function defaultExtractFaces(imageBase64: string): Promise<ExtractedFace[]> {
  const proc = await ensureWorker();
  const id = ++workerReqSeq;
  return new Promise<ExtractedFace[]>((resolve, reject) => {
    const timer = setTimeout(() => {
      workerPending.delete(id);
      reject(new Error("本机人脸提取超时"));
    }, WORKER_TIMEOUT_MS);
    timer.unref?.();
    workerPending.set(id, { resolve, reject, timer });
    bumpIdleTimer();
    try {
      proc.stdin.write(`${JSON.stringify({ id, op: "extract", b64: imageBase64 })}\n`);
    } catch (e) {
      clearTimeout(timer);
      workerPending.delete(id);
      reject(e instanceof Error ? e : new Error(String(e)));
    }
  });
}

export async function enrollOwnerFace(
  imageDataUrl: string,
  opts: { extractor?: FaceExtractorFn; replace?: boolean; now?: number } = {},
): Promise<OwnerFaceEnrollResult> {
  if (privacyOn()) {
    return { ok: false, status: getOwnerFaceStatus(), message: "隐私模式开着，无法录入面部特征。" };
  }
  const b64 = stripDataUrlBase64(imageDataUrl);
  if (!b64) {
    return { ok: false, status: getOwnerFaceStatus(), message: "图片格式不支持（仅支持 JPEG/PNG/WebP）。" };
  }
  const extractor = opts.extractor ?? defaultExtractFaces;
  let faces: ExtractedFace[];
  try {
    faces = await extractor(b64);
  } catch (e) {
    return {
      ok: false,
      status: getOwnerFaceStatus(),
      message: `本机人脸核验引擎未就绪：${e instanceof Error ? e.message : String(e)}`,
    };
  }
  const clearFaces = faces.filter((f) => Math.min(f.box[2], f.box[3]) >= OWNER_FACE_MIN_BOX_PX);
  if (clearFaces.length === 0) {
    return { ok: false, status: getOwnerFaceStatus(), message: "画面里没检测到清晰正脸，请正对镜头、光线充足后再录入。" };
  }
  if (clearFaces.length > 1) {
    return { ok: false, status: getOwnerFaceStatus(), message: `检测到 ${clearFaces.length} 张脸，为防误录他人，请确保画面里只有你本人再录入。` };
  }

  const vec = clearFaces[0].vec;
  const prev = opts.replace ? null : loadTemplate();
  const existing = prev?.samples ?? [];

  if (existing.length > 0) {
    const bestExisting = Math.max(...existing.map((s) => cosineSimilarity(vec, s)));
    if (bestExisting < 0.25) {
      return {
        ok: false,
        status: getOwnerFaceStatus(),
        message: "这张脸与已录入的本人样本差异过大；若要重录请先点击「清除本人特征」。",
      };
    }
  }

  const nextSamples = [...existing, vec].slice(-OWNER_FACE_MAX_SAMPLES);
  saveTemplate({
    version: 1,
    updatedAt: opts.now ?? Date.now(),
    samples: nextSamples,
  });
  const status = getOwnerFaceStatus();
  return {
    ok: true,
    status,
    message: `已在本机离线录入本人面部特征（当前 ${status.sampleCount}/${OWNER_FACE_MAX_SAMPLES} 张样本，可再多录 1~2 个角度提升识别率）。`,
  };
}

export async function validateSingleFaceImage(
  image: Buffer | string,
  opts: { extractor?: FaceExtractorFn; minScore?: number } = {},
): Promise<SingleFaceValidationResult> {
  const b64 = Buffer.isBuffer(image)
    ? image.toString("base64")
    : (stripDataUrlBase64(image) ?? image.replace(/\s+/g, "").trim());
  if (!b64 || b64.length < 32) {
    return { ok: false, reason: "invalid_image", faceCount: 0, message: "图片内容无效或格式不支持，请换一张常见的 JPG / PNG 照片。" };
  }
  if (!opts.extractor && !resolveOwnerFaceModels().ready) {
    return {
      ok: false,
      reason: "model_missing",
      faceCount: 0,
      message: "本机人脸核验模型（YuNet/SFace）未就绪，为防污染人脸识别库暂不写入，请先确认模型已就位。",
    };
  }
  const extractor = opts.extractor ?? defaultExtractFaces;
  let faces: ExtractedFace[];
  try {
    faces = await extractor(b64);
  } catch (e) {
    return {
      ok: false,
      reason: "worker_failed",
      faceCount: 0,
      message: `人脸核验执行失败：${e instanceof Error ? e.message : String(e)}`,
    };
  }
  if (!faces.length) {
    return {
      ok: false,
      reason: "no_face",
      faceCount: 0,
      message: "照片里没检测到清晰正脸（不能用风景、物品、背影或卡通图作为自拍识别照；如仅作展示请传到「展示头像」）。",
    };
  }
  const minScore = opts.minScore ?? SINGLE_FACE_MIN_SCORE;
  const clearFaces = faces.filter(
    (f) => Math.min(f.box[2], f.box[3]) >= OWNER_FACE_MIN_BOX_PX && f.score >= minScore && Array.isArray(f.vec) && f.vec.length >= 64,
  );
  if (clearFaces.length === 0) {
    return {
      ok: false,
      reason: "face_too_small_or_blurry",
      faceCount: faces.length,
      message: "检测到人脸但画面太小、侧脸过偏或不够清晰，请换一张正面、光线充足的单人近照。",
    };
  }
  if (clearFaces.length > 1) {
    return {
      ok: false,
      reason: "multiple_faces",
      faceCount: clearFaces.length,
      message: `照片里检测到 ${clearFaces.length} 张人脸，为防认错人或污染识别库，上传的自拍只能包含单人正脸。`,
    };
  }
  const hit = clearFaces[0];
  return {
    ok: true,
    reason: "ok",
    faceCount: 1,
    score: Number(hit.score.toFixed(3)),
    box: hit.box,
    vec: hit.vec,
    message: "单人正脸核验通过",
  };
}

export async function verifyOwnerFace(
  imageDataUrl: string,
  opts: {
    extractor?: FaceExtractorFn;
    knownCandidates?: readonly KnownFaceCandidate[];
    includeKnownPeople?: boolean;
  } = {},
): Promise<OwnerFaceVerifyResult> {
  if (privacyOn()) return { verdict: "unknown", faceCount: 0, reason: "privacy_on" };
  const tpl = loadTemplate();
  const hasOwner = Boolean(tpl && tpl.samples.length > 0);
  const candidates =
    opts.includeKnownPeople === false
      ? []
      : (opts.knownCandidates ?? listKnownFaceCandidates());
  if (!hasOwner && candidates.length === 0) {
    return { verdict: "unknown", faceCount: 0, reason: "not_enrolled" };
  }
  const b64 = stripDataUrlBase64(imageDataUrl);
  if (!b64) return { verdict: "unknown", faceCount: 0, reason: "invalid_image" };

  if (!opts.extractor && !resolveOwnerFaceModels().ready) {
    return { verdict: "unknown", faceCount: 0, reason: "model_missing" };
  }

  const extractor = opts.extractor ?? defaultExtractFaces;
  const usingDefaultWorker = extractor === defaultExtractFaces;
  if (usingDefaultWorker) lastWorkerDiag = null;
  let faces: ExtractedFace[];
  try {
    faces = await extractor(b64);
  } catch (e) {
    return { verdict: "unknown", faceCount: 0, reason: `worker_failed:${e instanceof Error ? e.message : String(e)}` };
  }
  const diag = usingDefaultWorker && lastWorkerDiag ? lastWorkerDiag : undefined;

  const clearFaces = faces.filter((f) => Math.min(f.box[2], f.box[3]) >= OWNER_FACE_MIN_BOX_PX);
  if (clearFaces.length === 0) {
    return { verdict: "unknown", faceCount: faces.length, reason: "no_clear_face", ...(diag ? { diag } : {}) };
  }

  const primary = clearFaces[0];
  const ownerScore = hasOwner
    ? Math.max(...tpl!.samples.map((s) => cosineSimilarity(primary.vec, s)))
    : -1;

  let bestKnown: { id: number; label: string; score: number } | null = null;
  if (candidates.length > 0) {
    const knownVecs = await resolveKnownVectors(candidates, extractor);
    for (const k of knownVecs) {
      const s = cosineSimilarity(primary.vec, k.vec);
      if (!bestKnown || s > bestKnown.score) {
        bestKnown = { id: k.id, label: k.label, score: s };
      }
    }
  }

  if (hasOwner && ownerScore >= OWNER_FACE_MATCH_THRESHOLD && (!bestKnown || ownerScore >= bestKnown.score - 0.02)) {
    return {
      verdict: "owner",
      score: Math.round(ownerScore * 1000) / 1000,
      faceCount: clearFaces.length,
      reason: "matched_owner",
      ...(diag ? { diag } : {}),
    };
  }

  if (bestKnown && bestKnown.score >= KNOWN_FACE_MATCH_THRESHOLD) {
    return {
      verdict: "known",
      score: Math.round(bestKnown.score * 1000) / 1000,
      faceCount: clearFaces.length,
      matchedPersonId: bestKnown.id,
      matchedPersonName: bestKnown.label,
      reason: `matched_known:${bestKnown.label}`,
      ...(diag ? { diag } : {}),
    };
  }

  if (hasOwner && ownerScore < OWNER_FACE_OTHER_CEIL) {
    return {
      verdict: "other",
      score: Math.round(ownerScore * 1000) / 1000,
      faceCount: clearFaces.length,
      reason: "not_owner",
      ...(diag ? { diag } : {}),
    };
  }
  return {
    verdict: "unknown",
    ...(hasOwner ? { score: Math.round(ownerScore * 1000) / 1000 } : {}),
    faceCount: clearFaces.length,
    reason: hasOwner ? "borderline" : "no_known_match",
    ...(diag ? { diag } : {}),
  };
}

export function _resetOwnerFaceForTest(): void {
  cachedTemplate = undefined;
  cachedFile = null;
  cachedKnownMap = null;
  cachedKnownFile = null;
  shutdownOwnerFaceWorker();
}
