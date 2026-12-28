import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";

export type RanaPlatform = "bilibili" | "douyin";
export type RanaLoginMethod = "qrcode" | "browser" | "cookie" | "none";

export interface RanaPlatformAuthView {
  platform: RanaPlatform;
  loggedIn: boolean;
  accountName: string;
  accountId: string;
  loginMethod: RanaLoginMethod;
  updatedAt: number;
  verifiedAt: number;
  expiresHint: string;
  cookieCount: number;
}

interface StoredPlatformEntry {
  platform: RanaPlatform;
  accountName: string;
  accountId: string;
  loginMethod: RanaLoginMethod;
  updatedAt: number;
  verifiedAt: number;
  expiresHint: string;
  cookieCount: number;
  sealedCookies: string;
}

interface StoredAuthFile {
  version: 1;
  platforms: Partial<Record<RanaPlatform, StoredPlatformEntry>>;
}

let testDirOverride: string | null = null;
export function _setRanaAuthDirForTest(dir: string | null): void {
  testDirOverride = dir;
}

function authFilePath(): string {
  return testDirOverride ? path.join(testDirOverride, "rana-auth.json") : dataPath("rana-auth.json");
}

function sealKeyPath(): string {
  return testDirOverride ? path.join(testDirOverride, ".rana-seal.key") : dataPath(".rana-seal.key");
}

function loadOrCreateSealKey(): Buffer {
  const keyFile = sealKeyPath();
  try {
    const raw = fs.readFileSync(keyFile, "utf8").trim();
    const buf = Buffer.from(raw, "hex");
    if (buf.length === 32) return buf;
  } catch {  }
  const key = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  const tmp = `${keyFile}.tmp`;
  fs.writeFileSync(tmp, key.toString("hex"), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, keyFile);
  try { fs.chmodSync(keyFile, 0o600); } catch {  }
  return key;
}

function sealCookies(cookies: Record<string, string>): string {
  const key = loadOrCreateSealKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plain = Buffer.from(JSON.stringify(cookies), "utf8");
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64")}.${tag.toString("base64")}.${enc.toString("base64")}`;
}

function unsealCookies(sealed: string): Record<string, string> | null {
  if (!sealed || typeof sealed !== "string") return null;
  const parts = sealed.split(".");
  if (parts.length !== 3) return null;
  try {
    const key = loadOrCreateSealKey();
    const iv = Buffer.from(parts[0], "base64");
    const tag = Buffer.from(parts[1], "base64");
    const enc = Buffer.from(parts[2], "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
    const parsed = JSON.parse(plain) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && k.trim() && v.trim()) out[k.trim()] = v.trim();
    }
    return out;
  } catch {
    return null;
  }
}

function readAuthFile(): StoredAuthFile {
  try {
    const parsed = JSON.parse(fs.readFileSync(authFilePath(), "utf8")) as Partial<StoredAuthFile>;
    if (parsed && parsed.version === 1 && parsed.platforms && typeof parsed.platforms === "object") {
      return { version: 1, platforms: parsed.platforms };
    }
  } catch {  }
  return { version: 1, platforms: {} };
}

function writeAuthFile(data: StoredAuthFile): void {
  const file = authFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch {  }
}

export function parseCookieInput(raw: string): Record<string, string> {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return {};
  const out: Record<string, string> = {};

  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        for (const row of parsed) {
          if (row && typeof row === "object") {
            const name = String((row as { name?: unknown }).name ?? "").trim();
            const value = String((row as { value?: unknown }).value ?? "").trim();
            if (name && value && !/[\r\n;]/.test(name) && !/[\r\n]/.test(value)) {
              out[name] = value;
            }
          }
        }
        return out;
      }
      if (parsed && typeof parsed === "object") {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          const name = k.trim();
          const value = String(v ?? "").trim();
          if (name && value && !/[\r\n;]/.test(name) && !/[\r\n]/.test(value)) {
            out[name] = value;
          }
        }
        return out;
      }
    } catch {  }
  }

  const stripped = trimmed.replace(/^cookie\s*:\s*/i, "").replace(/[\r\n]+/g, "; ");
  for (const part of stripped.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!name || !value) continue;
    if (/^(?:path|domain|expires|max-age|samesite|secure|httponly|priority)$/i.test(name)) continue;
    out[name] = value;
  }
  return out;
}

export function validatePlatformCookies(
  platform: RanaPlatform,
  cookies: Record<string, string>,
): { ok: boolean; reason?: string } {
  const keys = Object.keys(cookies);
  if (!keys.length) return { ok: false, reason: "未解析到任何有效 Cookie 字段" };

  if (platform === "bilibili") {
    const sess = cookies.SESSDATA || "";
    if (sess.length < 8) {
      return { ok: false, reason: "缺少 B站核心登录态字段 SESSDATA，请重新扫码或在已登录 B站页面复制完整 Cookie" };
    }
    return { ok: true };
  }

  const hasLoginKey = Boolean(
    cookies.sessionid
    || cookies.sessionid_ss
    || cookies.sid_tt
    || cookies.uid_tt
    || cookies.sid_guard
    || (cookies.LOGIN_STATUS === "1" && (cookies.passport_csrf_token || cookies.ttwid)),
  );
  if (!hasLoginKey) {
    return { ok: false, reason: "尚未检测到抖音登录态（仅游客 Cookie），请先在登录窗口扫码登录抖音后再获取" };
  }
  return { ok: true };
}

export function savePlatformAuth(
  platform: RanaPlatform,
  cookies: Record<string, string>,
  meta: {
    accountName?: string;
    accountId?: string;
    loginMethod: RanaLoginMethod;
    expiresHint?: string;
    now?: number;
  },
): { ok: boolean; view: RanaPlatformAuthView; note: string } {
  const check = validatePlatformCookies(platform, cookies);
  if (!check.ok) {
    return { ok: false, view: getPlatformAuthView(platform), note: check.reason || "Cookie 校验失败" };
  }
  const now = meta.now ?? Date.now();
  const file = readAuthFile();
  const entry: StoredPlatformEntry = {
    platform,
    accountName: String(meta.accountName ?? "").trim().slice(0, 48),
    accountId: String(meta.accountId ?? "").trim().slice(0, 40),
    loginMethod: meta.loginMethod,
    updatedAt: now,
    verifiedAt: now,
    expiresHint: String(meta.expiresHint ?? "登录态有效").trim().slice(0, 60),
    cookieCount: Object.keys(cookies).length,
    sealedCookies: sealCookies(cookies),
  };
  file.platforms[platform] = entry;
  writeAuthFile(file);
  return {
    ok: true,
    view: toAuthView(platform, entry),
    note: `${platform === "bilibili" ? "B站" : "抖音"}登录态已加密保存至本机`,
  };
}

export function updatePlatformVerification(
  platform: RanaPlatform,
  patch: { accountName?: string; accountId?: string; expiresHint: string; valid: boolean; now?: number },
): RanaPlatformAuthView {
  const file = readAuthFile();
  const cur = file.platforms[platform];
  if (!cur) return emptyAuthView(platform);
  if (patch.accountName !== undefined) cur.accountName = patch.accountName.trim().slice(0, 48);
  if (patch.accountId !== undefined) cur.accountId = patch.accountId.trim().slice(0, 40);
  cur.expiresHint = patch.expiresHint.trim().slice(0, 60);
  cur.verifiedAt = patch.now ?? Date.now();
  writeAuthFile(file);
  return toAuthView(platform, cur);
}

export function clearPlatformAuth(platform: RanaPlatform): RanaPlatformAuthView {
  const file = readAuthFile();
  delete file.platforms[platform];
  writeAuthFile(file);
  return emptyAuthView(platform);
}

export function getPlatformCookies(platform: RanaPlatform): Record<string, string> | null {
  const file = readAuthFile();
  const entry = file.platforms[platform];
  if (!entry) return null;
  const cookies = unsealCookies(entry.sealedCookies);
  if (!cookies || !Object.keys(cookies).length) return null;
  return cookies;
}

export function getPlatformCookieHeader(platform: RanaPlatform): string {
  const cookies = getPlatformCookies(platform);
  if (!cookies) return "";
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

function emptyAuthView(platform: RanaPlatform): RanaPlatformAuthView {
  return {
    platform,
    loggedIn: false,
    accountName: "",
    accountId: "",
    loginMethod: "none",
    updatedAt: 0,
    verifiedAt: 0,
    expiresHint: "未登录",
    cookieCount: 0,
  };
}

function toAuthView(platform: RanaPlatform, entry?: StoredPlatformEntry): RanaPlatformAuthView {
  if (!entry || !entry.sealedCookies) return emptyAuthView(platform);
  return {
    platform,
    loggedIn: true,
    accountName: entry.accountName || (platform === "bilibili" ? "B站用户" : "抖音用户"),
    accountId: entry.accountId || "",
    loginMethod: entry.loginMethod || "cookie",
    updatedAt: entry.updatedAt || 0,
    verifiedAt: entry.verifiedAt || 0,
    expiresHint: entry.expiresHint || "已保存",
    cookieCount: entry.cookieCount || 0,
  };
}

export function getPlatformAuthView(platform: RanaPlatform): RanaPlatformAuthView {
  const file = readAuthFile();
  return toAuthView(platform, file.platforms[platform]);
}

export function getAllPlatformAuthViews(): { bilibili: RanaPlatformAuthView; douyin: RanaPlatformAuthView } {
  const file = readAuthFile();
  return {
    bilibili: toAuthView("bilibili", file.platforms.bilibili),
    douyin: toAuthView("douyin", file.platforms.douyin),
  };
}

export function hasAnyLoggedInPlatform(): boolean {
  const views = getAllPlatformAuthViews();
  return views.bilibili.loggedIn || views.douyin.loggedIn;
}
