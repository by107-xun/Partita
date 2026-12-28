import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { allowedOrigin, isLoopback } from "../access";
import { scheduleFaceSync } from "../faceSync";
import { importOptionalPackage } from "../system/optionalModules";
import { validateSingleFaceImage, type FaceExtractorFn } from "../ownerFace";
import { dataPath } from "../paths";
import {
  addVoiceprint,
  getPersonProfileCard,
  peopleDb,
  saveNearfieldVoiceprint,
  savePersonProfileCard,
  type PersonProfileCardRecord,
} from "../people";
import { createOfflinePerson } from "../peopleGraph";
import { setPersonAvatar, setPersonFace } from "../personFace";
import { invalidateStrangerCache } from "../phone/voiceBind";
import { resetVoiceNamesMemo } from "../phone/voiceNames";
import { privacyOn } from "../privacy";
import { embed, initSpeaker, loadOwner } from "../speaker";

export const EMPTY_PROFILE_CARD_MESSAGE = "对方还什么信息都没有填写哦";
export const PROFILE_CARD_PROTOCOL_PREFIX = "partita-card:v1:";
const SHARE_TTL_MS = 15 * 60_000;
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const MAX_FETCH_BYTES = 2 * 1024 * 1024;
const MAX_SHARES = 16;

export type ProfileCardModuleKey =
  | "nickname"
  | "preferredCalling"
  | "bio"
  | "likes"
  | "dislikes"
  | "basicInfo"
  | "avatar"
  | "face"
  | "voiceprint";

export const MODULE_LABEL_ZH: Record<ProfileCardModuleKey, string> = {
  nickname: "昵称",
  preferredCalling: "称呼",
  bio: "简介",
  likes: "喜好",
  dislikes: "避雷",
  basicInfo: "基本信息",
  avatar: "头像",
  face: "自拍",
  voiceprint: "声纹",
};

export interface ProfileCardBasicInfo {
  city?: string;
  role?: string;
  mbti?: string;
  birthday?: string;
  note?: string;
}

export interface ProfileCardShareFlags {
  info: boolean;
  avatar: boolean;
  face: boolean;
  voiceprint: boolean;
}

export interface OwnerProfileCardState {
  nickname: string;
  preferredCalling: string;
  bio: string;
  likes: string[];
  dislikes: string[];
  basicInfo: ProfileCardBasicInfo;
  shareFlags: ProfileCardShareFlags;
  hasAvatar: boolean;
  hasFace: boolean;
  hasVoiceprint: boolean;
  voiceprintSource: "card" | "owner" | "none";
  updatedAt: string;
}

export interface OwnerProfileCardPatch {
  nickname?: string;
  preferredCalling?: string;
  bio?: string;
  likes?: string[];
  dislikes?: string[];
  basicInfo?: ProfileCardBasicInfo;
  shareFlags?: Partial<ProfileCardShareFlags>;
}

export interface PartitaProfileCardPayload {
  v: 1;
  nickname?: string;
  preferredCalling?: string;
  bio?: string;
  likes?: string[];
  dislikes?: string[];
  basicInfo?: ProfileCardBasicInfo;
  avatarBase64?: string;
  faceBase64?: string;
  voiceprintVecs?: number[][];
  exportedAt?: string;
}

export interface ProfileCardInspection {
  isEmpty: boolean;
  modules: ProfileCardModuleKey[];
  moduleLabels: string[];
  displayModules: string[];
}

export interface ProfileCardPreviewResult {
  ok: boolean;
  empty: boolean;
  message: string;
  modules: ProfileCardModuleKey[];
  moduleLabels: string[];
  preview?: {
    nickname: string;
    preferredCalling: string;
    bio: string;
    likes: string[];
    dislikes: string[];
    basicInfo: ProfileCardBasicInfo;
    hasAvatar: boolean;
    hasFace: boolean;
    voiceprintCount: number;
    avatarDataUrl?: string;
    faceDataUrl?: string;
  };
  suggestedMatches?: { id: number; label: string; reason: string }[];
}

export interface ProfileCardCommitResult {
  ok: boolean;
  empty: boolean;
  message: string;
  personId?: number;
  personLabel?: string;
  created?: boolean;
  modules: ProfileCardModuleKey[];
  moduleLabels: string[];
}

interface StoredOwnerCardFile {
  nickname?: string;
  preferredCalling?: string;
  bio?: string;
  likes?: string[];
  dislikes?: string[];
  basicInfo?: ProfileCardBasicInfo;
  shareFlags?: Partial<ProfileCardShareFlags>;
  updatedAt?: string;
}

interface PublishedShareEntry {
  token: string;
  payload: PartitaProfileCardPayload;
  inspection: ProfileCardInspection;
  createdAt: number;
  expiresAt: number;
}

const publishedShares = new Map<string, PublishedShareEntry>();
let testDataDirOverride: string | null = null;

export function _setProfileCardDirForTest(dir: string | null): void {
  testDataDirOverride = dir;
  publishedShares.clear();
}

function cardDir(): string {
  return testDataDirOverride ? path.join(testDataDirOverride, "my-profile-card") : dataPath("my-profile-card");
}
function cardMetaFile(): string {
  return path.join(cardDir(), "card.json");
}
function cardImagePath(kind: "avatar" | "face"): string {
  return path.join(cardDir(), `${kind}.jpg`);
}
function cardVoiceprintPath(): string {
  return path.join(cardDir(), "voiceprint.json");
}

function cleanStr(v: unknown, max = 80): string {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function cleanList(v: unknown, maxItems = 12, maxLen = 24): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of v) {
    const s = cleanStr(raw, maxLen);
    if (!s) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function cleanBasicInfo(v: unknown): ProfileCardBasicInfo {
  if (!v || typeof v !== "object") return {};
  const obj = v as Record<string, unknown>;
  const out: ProfileCardBasicInfo = {};
  const city = cleanStr(obj.city, 30);
  const role = cleanStr(obj.role, 40);
  const mbti = cleanStr(obj.mbti, 12).toUpperCase();
  const birthday = cleanStr(obj.birthday, 20);
  const note = cleanStr(obj.note, 80);
  if (city) out.city = city;
  if (role) out.role = role;
  if (mbti) out.mbti = mbti;
  if (birthday) out.birthday = birthday;
  if (note) out.note = note;
  return out;
}

function normalizeUnitVec(raw: unknown): number[] | null {
  if (!Array.isArray(raw) || raw.length < 64 || raw.length > 1024) return null;
  let normSq = 0;
  const nums: number[] = [];
  for (const x of raw) {
    const n = Number(x);
    if (!Number.isFinite(n)) return null;
    nums.push(n);
    normSq += n * n;
  }
  if (normSq < 1e-8) return null;
  const norm = Math.sqrt(normSq);
  return nums.map((n) => Math.round((n / norm) * 10000) / 10000);
}

function loadCardVoiceprintVecs(): { vecs: number[][]; source: "card" | "owner" | "none" } {
  try {
    const f = cardVoiceprintPath();
    if (fs.existsSync(f)) {
      const parsed = JSON.parse(fs.readFileSync(f, "utf8")) as { vecs?: unknown[] };
      const vecs = (Array.isArray(parsed?.vecs) ? parsed.vecs : [])
        .map(normalizeUnitVec)
        .filter((v): v is number[] => v !== null)
        .slice(0, 3);
      if (vecs.length) return { vecs, source: "card" };
    }
  } catch {  }
  if (!testDataDirOverride) {
    try {
      const ownerVec = loadOwner();
      if (ownerVec && ownerVec.length >= 64) {
        const norm = normalizeUnitVec(Array.from(ownerVec));
        if (norm) return { vecs: [norm], source: "owner" };
      }
    } catch {  }
  }
  return { vecs: [], source: "none" };
}

export function ownerCardImageFile(kind: "avatar" | "face"): string | null {
  const f = cardImagePath(kind);
  return fs.existsSync(f) ? f : null;
}

export function loadOwnerProfileCard(): OwnerProfileCardState {
  let raw: StoredOwnerCardFile = {};
  try {
    if (fs.existsSync(cardMetaFile())) {
      raw = JSON.parse(fs.readFileSync(cardMetaFile(), "utf8")) as StoredOwnerCardFile;
    }
  } catch { raw = {}; }
  const vp = loadCardVoiceprintVecs();
  return {
    nickname: cleanStr(raw.nickname, 40),
    preferredCalling: cleanStr(raw.preferredCalling, 30),
    bio: cleanStr(raw.bio, 180),
    likes: cleanList(raw.likes),
    dislikes: cleanList(raw.dislikes),
    basicInfo: cleanBasicInfo(raw.basicInfo),
    shareFlags: {
      info: raw.shareFlags?.info !== false,
      avatar: raw.shareFlags?.avatar !== false,
      face: raw.shareFlags?.face !== false,
      voiceprint: raw.shareFlags?.voiceprint !== false,
    },
    hasAvatar: ownerCardImageFile("avatar") !== null,
    hasFace: ownerCardImageFile("face") !== null,
    hasVoiceprint: vp.vecs.length > 0,
    voiceprintSource: vp.source,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
  };
}

export function saveOwnerProfileCard(patch: OwnerProfileCardPatch): OwnerProfileCardState {
  const cur = loadOwnerProfileCard();
  const next: StoredOwnerCardFile = {
    nickname: patch.nickname !== undefined ? cleanStr(patch.nickname, 40) : cur.nickname,
    preferredCalling: patch.preferredCalling !== undefined ? cleanStr(patch.preferredCalling, 30) : cur.preferredCalling,
    bio: patch.bio !== undefined ? cleanStr(patch.bio, 180) : cur.bio,
    likes: patch.likes !== undefined ? cleanList(patch.likes) : cur.likes,
    dislikes: patch.dislikes !== undefined ? cleanList(patch.dislikes) : cur.dislikes,
    basicInfo: patch.basicInfo !== undefined ? cleanBasicInfo(patch.basicInfo) : cur.basicInfo,
    shareFlags: {
      info: patch.shareFlags?.info !== undefined ? Boolean(patch.shareFlags.info) : cur.shareFlags.info,
      avatar: patch.shareFlags?.avatar !== undefined ? Boolean(patch.shareFlags.avatar) : cur.shareFlags.avatar,
      face: patch.shareFlags?.face !== undefined ? Boolean(patch.shareFlags.face) : cur.shareFlags.face,
      voiceprint: patch.shareFlags?.voiceprint !== undefined ? Boolean(patch.shareFlags.voiceprint) : cur.shareFlags.voiceprint,
    },
    updatedAt: new Date().toISOString(),
  };
  fs.mkdirSync(cardDir(), { recursive: true });
  const tmp = `${cardMetaFile()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
  fs.renameSync(tmp, cardMetaFile());
  return loadOwnerProfileCard();
}

export async function setOwnerCardImage(
  kind: "avatar" | "face",
  image: Buffer,
  opts?: { skipFaceVerify?: boolean; faceExtractor?: FaceExtractorFn },
): Promise<{ ok: boolean; error?: string }> {
  if (!image.length || image.length > MAX_UPLOAD_BYTES) return { ok: false, error: "图片为空或超过体积上限" };
  try {
    const sharpMod = await importOptionalPackage<any>("sharp", "local-connectors");
    const sharp = sharpMod?.default ?? sharpMod;
    if (!sharp) return { ok: false, error: "未安装图像处理模块（local-connectors），请先在「设置 → 模块与模型」中安装后上传图片" };
    const jpeg = await sharp(image, { failOn: "none" })
      .rotate()
      .resize(512, 512, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 84 })
      .toBuffer();
    if (kind === "face" && !opts?.skipFaceVerify) {
      const check = await validateSingleFaceImage(jpeg, opts?.faceExtractor ? { extractor: opts.faceExtractor } : {});
      if (!check.ok) {
        return { ok: false, error: check.message };
      }
    }
    fs.mkdirSync(cardDir(), { recursive: true });
    const f = cardImagePath(kind);
    fs.writeFileSync(`${f}.part`, jpeg);
    fs.renameSync(`${f}.part`, f);
    saveOwnerProfileCard({});
    return { ok: true };
  } catch (e) {
    console.error(`[个人资料卡] 存 ${kind} 图片失败：`, e instanceof Error ? e.message : e);
    return { ok: false, error: "无法解析该图片，请换一张常见的 JPG / PNG 照片" };
  }
}

export function pcm16BufferToFloat32(buf: Buffer): Float32Array {
  let off = 0;
  let len = buf.length;
  if (buf.length >= 44 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WAVE") {
    let cur = 12;
    while (cur + 8 <= buf.length) {
      const id = buf.toString("ascii", cur, cur + 4);
      const size = buf.readUInt32LE(cur + 4);
      if (id === "data") {
        off = cur + 8;
        len = Math.min(size, buf.length - off);
        break;
      }
      cur += 8 + size + (size & 1);
    }
  }
  const n = Math.floor(Math.max(0, len) / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(off + i * 2) / 32768;
  return out;
}

export function clearOwnerCardImage(kind: "avatar" | "face"): boolean {
  const f = cardImagePath(kind);
  if (!fs.existsSync(f)) return false;
  try {
    fs.unlinkSync(f);
    saveOwnerProfileCard({});
    return true;
  } catch {
    return false;
  }
}

export function saveOwnerCardVoiceprintVecs(rawVecs: readonly number[][]): boolean {
  const vecs = rawVecs.map(normalizeUnitVec).filter((v): v is number[] => v !== null).slice(0, 3);
  if (!vecs.length) return false;
  fs.mkdirSync(cardDir(), { recursive: true });
  const tmp = `${cardVoiceprintPath()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ vecs, updatedAt: new Date().toISOString() }), "utf8");
  fs.renameSync(tmp, cardVoiceprintPath());
  saveOwnerProfileCard({});
  return true;
}

export function enrollOwnerCardVoiceprintFromPcm(pcm16k: Float32Array): { ok: boolean; error?: string } {
  if (!pcm16k || pcm16k.length < 16000) return { ok: false, error: "录音太短了，至少清晰读满 1.5 秒" };
  if (!initSpeaker()) return { ok: false, error: "本机声纹模型尚未就绪" };
  const vec = embed(pcm16k);
  if (!vec) return { ok: false, error: "未能提取到有效声纹，请靠近麦克风重录一句" };
  const norm = normalizeUnitVec(Array.from(vec));
  if (!norm) return { ok: false, error: "声纹向量异常" };
  const existing = loadCardVoiceprintVecs();
  const prev = existing.source === "card" ? existing.vecs : [];
  const merged = [...prev.slice(-2), norm];
  saveOwnerCardVoiceprintVecs(merged);
  return { ok: true };
}

export function clearOwnerCardVoiceprint(): boolean {
  const f = cardVoiceprintPath();
  if (!fs.existsSync(f)) return false;
  try { fs.unlinkSync(f); saveOwnerProfileCard({}); return true; } catch { return false; }
}

export function inspectProfileCard(raw: unknown): ProfileCardInspection & { sanitized: PartitaProfileCardPayload } {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const nickname = cleanStr(obj.nickname, 40);
  const preferredCalling = cleanStr(obj.preferredCalling, 30);
  const bio = cleanStr(obj.bio, 180);
  const likes = cleanList(obj.likes);
  const dislikes = cleanList(obj.dislikes);
  const basicInfo = cleanBasicInfo(obj.basicInfo);
  const avatarBase64 = typeof obj.avatarBase64 === "string" && obj.avatarBase64.length > 32 && obj.avatarBase64.length <= 1_400_000
    ? obj.avatarBase64.replace(/^data:image\/[a-z0-9+.-]+;base64,/i, "").trim()
    : "";
  const faceBase64 = typeof obj.faceBase64 === "string" && obj.faceBase64.length > 32 && obj.faceBase64.length <= 1_400_000
    ? obj.faceBase64.replace(/^data:image\/[a-z0-9+.-]+;base64,/i, "").trim()
    : "";
  const voiceprintVecs = (Array.isArray(obj.voiceprintVecs) ? obj.voiceprintVecs : [])
    .map(normalizeUnitVec)
    .filter((v): v is number[] => v !== null)
    .slice(0, 3);

  const modules: ProfileCardModuleKey[] = [];
  if (nickname) modules.push("nickname");
  if (preferredCalling) modules.push("preferredCalling");
  if (bio) modules.push("bio");
  if (likes.length) modules.push("likes");
  if (dislikes.length) modules.push("dislikes");
  if (Object.keys(basicInfo).length) modules.push("basicInfo");
  if (avatarBase64) modules.push("avatar");
  if (faceBase64) modules.push("face");
  if (voiceprintVecs.length) modules.push("voiceprint");

  const sanitized: PartitaProfileCardPayload = {
    v: 1,
    ...(nickname ? { nickname } : {}),
    ...(preferredCalling ? { preferredCalling } : {}),
    ...(bio ? { bio } : {}),
    ...(likes.length ? { likes } : {}),
    ...(dislikes.length ? { dislikes } : {}),
    ...(Object.keys(basicInfo).length ? { basicInfo } : {}),
    ...(avatarBase64 ? { avatarBase64 } : {}),
    ...(faceBase64 ? { faceBase64 } : {}),
    ...(voiceprintVecs.length ? { voiceprintVecs } : {}),
    ...(typeof obj.exportedAt === "string" ? { exportedAt: obj.exportedAt } : {}),
  };

  const moduleLabels = modules.map((m) => MODULE_LABEL_ZH[m]);
  const displaySet = new Set<string>();
  for (const m of modules) {
    if (m === "nickname" || m === "preferredCalling") displaySet.add("称呼");
    else displaySet.add(MODULE_LABEL_ZH[m]);
  }
  return {
    isEmpty: modules.length === 0,
    modules,
    moduleLabels,
    displayModules: [...displaySet],
    sanitized,
  };
}

export function buildShareableProfileCard(opts?: { includeMedia?: boolean }): PartitaProfileCardPayload {
  const st = loadOwnerProfileCard();
  const includeMedia = opts?.includeMedia !== false;
  const payload: PartitaProfileCardPayload = { v: 1, exportedAt: new Date().toISOString() };
  if (st.shareFlags.info) {
    if (st.nickname) payload.nickname = st.nickname;
    if (st.preferredCalling) payload.preferredCalling = st.preferredCalling;
    if (st.bio) payload.bio = st.bio;
    if (st.likes.length) payload.likes = st.likes;
    if (st.dislikes.length) payload.dislikes = st.dislikes;
    if (Object.keys(st.basicInfo).length) payload.basicInfo = st.basicInfo;
  }
  if (includeMedia && st.shareFlags.avatar) {
    const f = ownerCardImageFile("avatar");
    if (f) {
      try { payload.avatarBase64 = fs.readFileSync(f).toString("base64"); } catch {  }
    }
  }
  if (includeMedia && st.shareFlags.face) {
    const f = ownerCardImageFile("face");
    if (f) {
      try { payload.faceBase64 = fs.readFileSync(f).toString("base64"); } catch {  }
    }
  }
  if (st.shareFlags.voiceprint) {
    const vp = loadCardVoiceprintVecs();
    if (vp.vecs.length) payload.voiceprintVecs = vp.vecs;
  }
  return payload;
}

export function detectLanIpv4(): string {
  const ifaces = os.networkInterfaces();
  let fallback = "";
  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family !== "IPv4" || info.internal) continue;
      if (/^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(info.address)) {
        if (!/vEthernet|VirtualBox|VMware|Tailscale|Loopback|WSL/i.test(name)) return info.address;
        if (!fallback) fallback = info.address;
      }
    }
  }
  return fallback || "127.0.0.1";
}

function pruneExpiredShares(now = Date.now()): void {
  for (const [k, v] of publishedShares) {
    if (now >= v.expiresAt) publishedShares.delete(k);
  }
  while (publishedShares.size > MAX_SHARES) {
    const oldest = publishedShares.keys().next().value;
    if (oldest) publishedShares.delete(oldest);
    else break;
  }
}

export function publishOwnerProfileCardShare(opts?: {
  port?: number;
  baseUrl?: string;
  now?: number;
}): {
  token: string;
  expiresAt: number;
  shareUrl: string;
  inlineCode?: string;
  isEmpty: boolean;
  modules: ProfileCardModuleKey[];
  moduleLabels: string[];
  displayModules: string[];
  payload: PartitaProfileCardPayload;
} {
  const now = opts?.now ?? Date.now();
  pruneExpiredShares(now);
  const payload = buildShareableProfileCard({ includeMedia: true });
  const insp = inspectProfileCard(payload);
  const token = crypto.randomBytes(12).toString("base64url");
  const expiresAt = now + SHARE_TTL_MS;
  publishedShares.set(token, { token, payload: insp.sanitized, inspection: insp, createdAt: now, expiresAt });

  const base = opts?.baseUrl?.replace(/\/+$/, "") || `http://${detectLanIpv4()}:${opts?.port ?? (Number(process.env.PARTITA_PORT) || 18765)}`;
  const shareUrl = `${base}/__card_share/${token}`;
  const inlineCode = !insp.sanitized.avatarBase64 && !insp.sanitized.faceBase64 && !insp.sanitized.voiceprintVecs?.length
    ? encodeInlineProfileCard(insp.sanitized)
    : undefined;
  return {
    token,
    expiresAt,
    shareUrl,
    inlineCode,
    isEmpty: insp.isEmpty,
    modules: insp.modules,
    moduleLabels: insp.moduleLabels,
    displayModules: insp.displayModules,
    payload: insp.sanitized,
  };
}

export function getPublishedProfileCardShare(token: string, now = Date.now()): PublishedShareEntry | null {
  pruneExpiredShares(now);
  const entry = publishedShares.get(token);
  if (!entry || now >= entry.expiresAt) return null;
  return entry;
}

export function revokePublishedProfileCardShare(token: string): boolean {
  return publishedShares.delete(token);
}

export function encodeInlineProfileCard(payload: PartitaProfileCardPayload): string {
  return PROFILE_CARD_PROTOCOL_PREFIX + Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export async function resolveProfileCardInput(
  rawInput: string,
  opts?: { fetchFn?: typeof fetch },
): Promise<{ ok: true; payload: PartitaProfileCardPayload } | { ok: false; error: string }> {
  const raw = String(rawInput || "").trim();
  if (!raw) return { ok: false, error: "内容为空，请扫描有效二维码或粘贴资料卡链接" };

  if (raw.startsWith(PROFILE_CARD_PROTOCOL_PREFIX)) {
    try {
      const json = Buffer.from(raw.slice(PROFILE_CARD_PROTOCOL_PREFIX.length), "base64url").toString("utf8");
      const parsed = JSON.parse(json) as PartitaProfileCardPayload;
      return { ok: true, payload: inspectProfileCard(parsed).sanitized };
    } catch {
      return { ok: false, error: "资料卡二维码格式损坏，请让对方重新生成" };
    }
  }

  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as PartitaProfileCardPayload;
      return { ok: true, payload: inspectProfileCard(parsed).sanitized };
    } catch {
      return { ok: false, error: "资料卡 JSON 格式无法解析" };
    }
  }

  if (/^https?:\/\//i.test(raw)) {
    let url: URL;
    try { url = new URL(raw); } catch { return { ok: false, error: "链接格式不正确" }; }
    if (url.username || url.password) {
      return { ok: false, error: "资料卡链接不允许包含账号凭据" };
    }
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const blockedHost = !host
      || host === "localhost"
      || host === "::1"
      || host === "0.0.0.0"
      || host === "metadata.google.internal"
      || /^127\./.test(host)
      || /^169\.254\./.test(host);
    if (blockedHost) {
      return { ok: false, error: "拒绝访问本机回环或元数据地址" };
    }
    if (!/^\/(?:__card_share|card)\/[A-Za-z0-9_-]{6,64}$/.test(url.pathname)) {
      return { ok: false, error: "这不是 Partita 个人资料卡链接" };
    }
    url.searchParams.set("format", "json");
    const fn = opts?.fetchFn ?? fetch;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 8000);
    try {
      const resp = await fn(url.toString(), { headers: { Accept: "application/json" }, redirect: "error", signal: ac.signal });
      if (resp.status === 404 || resp.status === 410) {
        return { ok: false, error: "这张资料卡二维码已过期或被对方收回，请让对方重新亮码" };
      }
      if (!resp.ok) return { ok: false, error: `获取资料卡失败（HTTP ${resp.status}）` };
      const text = await resp.text();
      if (text.length > MAX_FETCH_BYTES) return { ok: false, error: "资料卡体积超限" };
      const parsed = JSON.parse(text) as { payload?: PartitaProfileCardPayload } & PartitaProfileCardPayload;
      const body = parsed?.payload && typeof parsed.payload === "object" ? parsed.payload : parsed;
      return { ok: true, payload: inspectProfileCard(body).sanitized };
    } catch (e) {
      return { ok: false, error: `连不上对方的资料卡地址：${e instanceof Error ? e.message : String(e)}` };
    } finally {
      clearTimeout(timer);
    }
  }

  return { ok: false, error: "未识别的资料卡内容，请扫 Partita 个人资料卡二维码" };
}

export function previewImportedProfileCard(rawPayload: unknown): ProfileCardPreviewResult {
  const insp = inspectProfileCard(rawPayload);
  if (insp.isEmpty) {
    return {
      ok: false,
      empty: true,
      message: EMPTY_PROFILE_CARD_MESSAGE,
      modules: [],
      moduleLabels: [],
    };
  }
  const p = insp.sanitized;
  const suggestedMatches: { id: number; label: string; reason: string }[] = [];
  const db = peopleDb();
  const namesToMatch = [p.nickname, p.preferredCalling].filter((x): x is string => Boolean(x && x.length >= 1));
  if (db && namesToMatch.length) {
    try {
      const seen = new Set<number>();
      for (const nm of namesToMatch) {
        const rows = db.prepare(
          "select id, label from people where is_owner = 0 and (label = ? or label like ?) limit 5",
        ).all(nm, `%${nm}%`) as { id: number; label: string }[];
        for (const r of rows) {
          if (seen.has(r.id)) continue;
          seen.add(r.id);
          suggestedMatches.push({ id: r.id, label: r.label, reason: r.label === nm ? "同名联系人" : "称呼相近" });
        }
      }
    } catch {  }
  }

  return {
    ok: true,
    empty: false,
    message: `识别到对方资料卡（含：${insp.displayModules.join("、")}）`,
    modules: insp.modules,
    moduleLabels: insp.moduleLabels,
    preview: {
      nickname: p.nickname || "",
      preferredCalling: p.preferredCalling || "",
      bio: p.bio || "",
      likes: p.likes || [],
      dislikes: p.dislikes || [],
      basicInfo: p.basicInfo || {},
      hasAvatar: Boolean(p.avatarBase64),
      hasFace: Boolean(p.faceBase64),
      voiceprintCount: p.voiceprintVecs?.length ?? 0,
      ...(p.avatarBase64 ? { avatarDataUrl: `data:image/jpeg;base64,${p.avatarBase64}` } : {}),
      ...(p.faceBase64 ? { faceDataUrl: `data:image/jpeg;base64,${p.faceBase64}` } : {}),
    },
    suggestedMatches,
  };
}

export async function commitImportedProfileCard(
  rawPayload: unknown,
  opts?: { targetPersonId?: number; label?: string; skipFaceVerify?: boolean; faceExtractor?: FaceExtractorFn },
): Promise<ProfileCardCommitResult> {
  const insp = inspectProfileCard(rawPayload);
  if (insp.isEmpty) {
    return {
      ok: false,
      empty: true,
      message: EMPTY_PROFILE_CARD_MESSAGE,
      modules: [],
      moduleLabels: [],
    };
  }
  if (privacyOn()) {
    return {
      ok: false,
      empty: false,
      message: "隐私模式开启中，已暂缓写入对方资料卡",
      modules: insp.modules,
      moduleLabels: insp.moduleLabels,
    };
  }
  const db = peopleDb();
  if (!db) {
    return {
      ok: false,
      empty: false,
      message: "人物库未就绪，暂时无法录入资料卡",
      modules: insp.modules,
      moduleLabels: insp.moduleLabels,
    };
  }

  const p = insp.sanitized;
  let personId = Number(opts?.targetPersonId) || 0;
  let personLabel = "";
  let created = false;

  if (personId > 0) {
    const existing = db.prepare("select id, label from people where id = ? and is_owner = 0").get(personId) as { id: number; label: string } | undefined;
    if (!existing) {
      return { ok: false, empty: false, message: "指定的目标联系人不存在", modules: insp.modules, moduleLabels: insp.moduleLabels };
    }
    personLabel = existing.label;
  } else {
    const newName = cleanStr(opts?.label, 30) || p.nickname || p.preferredCalling || "资料卡朋友";
    const id = createOfflinePerson(newName, p.preferredCalling && p.preferredCalling !== newName ? p.preferredCalling : undefined, "Partita 资料卡");
    if (!id) {
      return { ok: false, empty: false, message: "创建人物失败", modules: insp.modules, moduleLabels: insp.moduleLabels };
    }
    personId = id;
    personLabel = newName;
    created = true;
  }

  const recordedModules: ProfileCardModuleKey[] = [];
  const nowIso = new Date().toISOString();

  const callings = [p.preferredCalling, p.nickname].filter((x): x is string => Boolean(x && x !== personLabel));
  for (const c of callings) {
    try {
      db.prepare("insert or ignore into person_callings (person_id, calling, scene_hint, added_at) values (?, ?, '资料卡自填', ?)").run(personId, c, nowIso);
    } catch {  }
  }
  if (p.nickname) recordedModules.push("nickname");
  if (p.preferredCalling) recordedModules.push("preferredCalling");
  if (p.bio) recordedModules.push("bio");
  if (p.likes?.length) {
    recordedModules.push("likes");
    for (const tag of p.likes) {
      try {
        db.prepare("insert or ignore into person_tags (person_id, tag, source, confirmed, added_at) values (?, ?, 'self_card', 1, ?)").run(personId, tag, nowIso);
      } catch {  }
    }
  }
  if (p.dislikes?.length) recordedModules.push("dislikes");
  if (p.basicInfo && Object.keys(p.basicInfo).length) recordedModules.push("basicInfo");

  if (p.avatarBase64) {
    try {
      const ok = await setPersonAvatar(personId, Buffer.from(p.avatarBase64, "base64"));
      if (ok) recordedModules.push("avatar");
    } catch {  }
  }

  let faceSkipNotice = "";
  if (p.faceBase64) {
    try {
      const faceBuf = Buffer.from(p.faceBase64, "base64");
      let faceAllowed = true;
      if (!opts?.skipFaceVerify) {
        const check = await validateSingleFaceImage(faceBuf, opts?.faceExtractor ? { extractor: opts.faceExtractor } : {});
        if (!check.ok) {
          faceAllowed = false;
          faceSkipNotice = `（自拍未通过单人正脸核验，已跳过以防污染识别库：${check.message}）`;
        }
      }
      if (faceAllowed) {
        const ok = await setPersonFace(personId, faceBuf);
        if (ok) {
          recordedModules.push("face");
          scheduleFaceSync();
        }
      }
    } catch {  }
  }

  if (p.voiceprintVecs?.length) {
    let vpAdded = 0;
    for (const arr of p.voiceprintVecs) {
      const f32 = Float32Array.from(arr);
      if (saveNearfieldVoiceprint(personId, f32, 1, "profile_card", "对方资料卡导入")) vpAdded++;
      addVoiceprint(personId, f32, 0.95);
    }
    if (vpAdded > 0) {
      recordedModules.push("voiceprint");
      resetVoiceNamesMemo();
      invalidateStrangerCache();
    }
  }

  const prev = getPersonProfileCard(personId);
  const mergedModules = [...new Set([...(prev?.modules ?? []), ...recordedModules])];
  savePersonProfileCard(personId, {
    nickname: p.nickname ?? prev?.nickname,
    preferredCalling: p.preferredCalling ?? prev?.preferredCalling,
    bio: p.bio ?? prev?.bio,
    likes: p.likes?.length ? p.likes : prev?.likes,
    dislikes: p.dislikes?.length ? p.dislikes : prev?.dislikes,
    basicInfo: p.basicInfo && Object.keys(p.basicInfo).length ? { ...(prev?.basicInfo ?? {}), ...p.basicInfo } : prev?.basicInfo,
    modules: mergedModules,
    importedAt: nowIso,
  });

  const displaySet = new Set<string>();
  for (const m of recordedModules) {
    if (m === "nickname" || m === "preferredCalling") displaySet.add("称呼");
    else displaySet.add(MODULE_LABEL_ZH[m]);
  }
  const moduleLabels = recordedModules.map((m) => MODULE_LABEL_ZH[m]);
  const msg = displaySet.size
    ? `已为「${personLabel}」录入：${[...displaySet].join("、")}${faceSkipNotice}`
    : (faceSkipNotice ? `未录入任何有效模块${faceSkipNotice}` : EMPTY_PROFILE_CARD_MESSAGE);
  return {
    ok: displaySet.size > 0,
    empty: displaySet.size === 0 && !faceSkipNotice,
    message: msg,
    personId,
    personLabel,
    created,
    modules: recordedModules,
    moduleLabels,
  };
}

export function formatProfileCardForPrompt(card: PersonProfileCardRecord | null | undefined): string {
  if (!card) return "";
  const parts: string[] = [];
  if (card.preferredCalling) parts.push(`希望称呼：${card.preferredCalling}`);
  else if (card.nickname) parts.push(`自填昵称：${card.nickname}`);
  if (card.bio) parts.push(`简介：${card.bio}`);
  if (card.likes?.length) parts.push(`喜好/常聊：${card.likes.join("、")}`);
  if (card.dislikes?.length) parts.push(`不太聊/避雷：${card.dislikes.join("、")}`);
  if (card.basicInfo) {
    const bi = [
      card.basicInfo.city ? `城市:${card.basicInfo.city}` : "",
      card.basicInfo.role ? `身份:${card.basicInfo.role}` : "",
      card.basicInfo.mbti ? `MBTI:${card.basicInfo.mbti}` : "",
      card.basicInfo.birthday ? `生日:${card.basicInfo.birthday}` : "",
      card.basicInfo.note || "",
    ].filter(Boolean);
    if (bi.length) parts.push(`基本信息：${bi.join(" / ")}`);
  }
  return parts.join("；");
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c] || c));
}

export function renderCardShareHtml(entry: PublishedShareEntry, shareUrl: string): string {
  const { payload, inspection } = entry;
  if (inspection.isEmpty) {
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Partita 个人资料卡</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0e1117;color:#e6edf3;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;padding:24px}.card{max-width:380px;width:100%;background:#161b22;border:1px solid #2b323c;border-radius:20px;padding:28px 24px;text-align:center}h1{font-size:18px;margin:0 0 10px}p{font-size:14px;color:#8b949e;line-height:1.6;margin:0}</style></head><body><div class="card"><h1>Partita 个人资料卡</h1><p>${EMPTY_PROFILE_CARD_MESSAGE}</p></div></body></html>`;
  }
  const title = escapeHtml(payload.nickname || payload.preferredCalling || "Partita 好友");
  const bio = payload.bio ? `<p class="bio">${escapeHtml(payload.bio)}</p>` : "";
  const avatar = payload.avatarBase64 ? `<img class="ava" src="data:image/jpeg;base64,${payload.avatarBase64}" alt="avatar">` : `<div class="ava ph">${title.slice(0, 1)}</div>`;
  const badges = inspection.displayModules.map((m) => `<span class="tag">${escapeHtml(m)}</span>`).join("");
  const likes = payload.likes?.length ? `<div class="row"><b>喜好：</b>${escapeHtml(payload.likes.join("、"))}</div>` : "";
  const dislikes = payload.dislikes?.length ? `<div class="row"><b>不太聊：</b>${escapeHtml(payload.dislikes.join("、"))}</div>` : "";
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Partita 资料卡</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0e1117;color:#e6edf3;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;padding:20px}.card{max-width:400px;width:100%;background:#161b22;border:1px solid #2b323c;border-radius:22px;padding:24px;box-sizing:border-box}.top{display:flex;align-items:center;gap:14px}.ava{width:64px;height:64px;border-radius:16px;object-fit:cover;background:#222834;display:flex;align-items:center;justify-content:center;font-size:24px;font-weight:600}.name{font-size:20px;font-weight:700}.sub{font-size:12px;color:#8b949e;margin-top:4px}.bio{font-size:14px;color:#c9d1d9;line-height:1.55;margin:14px 0 10px}.tags{display:flex;flex-wrap:wrap;gap:6px;margin:12px 0}.tag{font-size:12px;background:#1f2a3a;color:#79c0ff;padding:3px 9px;border-radius:999px}.row{font-size:13px;color:#c9d1d9;margin:6px 0}.btn{margin-top:16px;width:100%;padding:11px;border-radius:12px;border:0;background:#2f81f7;color:#fff;font-size:14px;font-weight:600;cursor:pointer}.tip{font-size:12px;color:#8b949e;text-align:center;margin-top:10px}</style></head><body><div class="card"><div class="top">${avatar}<div><div class="name">${title}</div><div class="sub">Partita 个人资料卡</div></div></div>${bio}<div class="tags">${badges}</div>${likes}${dislikes}<button class="btn" onclick="navigator.clipboard&&navigator.clipboard.writeText(${JSON.stringify(shareUrl)}).then(()=>this.textContent='已复制，去 Partita 导入即可')">复制资料卡链接</button><div class="tip">用对方的 Partita 手机端或控制台扫码，可直接录入以上模块</div></div></body></html>`;
}

export function serveOwnerCardImage(req: http.IncomingMessage, res: http.ServerResponse, kind: "avatar" | "face"): void {
  if (!isLoopback(req.socket.remoteAddress)) { res.statusCode = 403; res.end("loopback only"); return; }
  const f = ownerCardImageFile(kind);
  if (!f) { res.statusCode = 404; res.end(); return; }
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Cache-Control", "no-cache");
  fs.createReadStream(f).pipe(res);
}

export async function handleOwnerCardImageUpload(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  kind: "avatar" | "face",
): Promise<void> {
  const reply = (code: number, body: object) => {
    res.statusCode = code;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(body));
  };
  if (!isLoopback(req.socket.remoteAddress) || !allowedOrigin(req.headers.origin)) {
    reply(403, { error: "仅允许本机控制台上传本人资料卡照片" });
    return;
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      req.on("data", (c: Buffer) => {
        bytes += c.length;
        if (bytes > MAX_UPLOAD_BYTES) { req.destroy(); reject(new Error("too_big")); }
        else chunks.push(c);
      });
      req.on("end", () => resolve());
      req.on("error", reject);
    });
  } catch (e) {
    reply(e instanceof Error && e.message === "too_big" ? 413 : 500, { error: "图片过大或上传中断" });
    return;
  }
  const saved = await setOwnerCardImage(kind, Buffer.concat(chunks));
  reply(saved.ok ? 200 : 400, saved.ok ? { ok: true, card: loadOwnerProfileCard() } : { error: saved.error || "无法解析该图片，请换 jpg / png / webp" });
}

export async function handleOwnerCardVoiceprintUpload(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  const reply = (code: number, body: object) => {
    res.statusCode = code;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(body));
  };
  if (!isLoopback(req.socket.remoteAddress) || !allowedOrigin(req.headers.origin)) {
    reply(403, { error: "仅允许本机控制台录制资料卡声纹" });
    return;
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      req.on("data", (c: Buffer) => {
        bytes += c.length;
        if (bytes > 4 * 1024 * 1024) { req.destroy(); reject(new Error("too_big")); }
        else chunks.push(c);
      });
      req.on("end", () => resolve());
      req.on("error", reject);
    });
  } catch {
    reply(413, { error: "录音片段过大或上传中断" });
    return;
  }
  const pcm = pcm16BufferToFloat32(Buffer.concat(chunks));
  const enrolled = enrollOwnerCardVoiceprintFromPcm(pcm);
  reply(
    enrolled.ok ? 200 : 400,
    enrolled.ok
      ? { ok: true, card: loadOwnerProfileCard(), message: "资料卡声纹已录入（原录音已即时销毁，仅留 192 维特征向量）" }
      : { ok: false, error: enrolled.error || "未能提取有效声纹" },
  );
}

export function servePublishedCardShare(req: http.IncomingMessage, res: http.ServerResponse): void {
  const u = new URL(req.url || "/", "http://x");
  const m = /^\/__card_share\/([A-Za-z0-9_-]{6,64})$/.exec(u.pathname);
  if (!m) { res.statusCode = 404; res.end("not found"); return; }
  const entry = getPublishedProfileCardShare(m[1]);
  if (!entry) {
    res.statusCode = 410;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ ok: false, error: "资料卡二维码已过期或被收回" }));
    return;
  }
  const wantsJson = u.searchParams.get("format") === "json" || String(req.headers.accept || "").includes("application/json");
  if (wantsJson) {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(JSON.stringify({
      ok: true,
      empty: entry.inspection.isEmpty,
      message: entry.inspection.isEmpty ? EMPTY_PROFILE_CARD_MESSAGE : `含：${entry.inspection.displayModules.join("、")}`,
      modules: entry.inspection.modules,
      moduleLabels: entry.inspection.moduleLabels,
      payload: entry.payload,
      expiresAt: entry.expiresAt,
    }));
    return;
  }
  const host = req.headers.host || `${detectLanIpv4()}:${Number(process.env.PARTITA_PORT) || 18765}`;
  const shareUrl = `http://${host}/__card_share/${entry.token}`;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(renderCardShareHtml(entry, shareUrl));
}
