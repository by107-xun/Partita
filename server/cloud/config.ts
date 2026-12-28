import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";

export interface CloudPhoneCredential {
  id: string;
  name: string;
  tokenSha256: string;
  key?: string;
}

export interface CloudCoreConfig {
  host: string;
  port: number;
  healthPort: number;
  certPath?: string;
  keyPath?: string;
  allowPlainWsForTest?: boolean;
  brainTokenSha256: string;
  phones: CloudPhoneCredential[];
  cloudVoiceEnabled: boolean;
  cloudImageEnabled: boolean;
  cloudGmailEnabled: boolean;
  cloudPublicWatchEnabled: boolean;
  publicNoticeUrls: { name: string; url: string; keywords?: string[] }[];
}

export const CLOUD_CORE_VERSION = "0.2.0";

const HEX64_RE = /^[0-9a-f]{64}$/;

export function isOffPeakMaintenanceWindow(nowMs = Date.now()): boolean {
  // tz-ok: fixed CST window for upstream sync off-peak scheduling
  const bj = new Date(nowMs + 8 * 3_600_000);
  const mins = bj.getUTCHours() * 60 + bj.getUTCMinutes();
  return mins >= 1 * 60 + 50 && mins <= 2 * 60 + 40;
}

export function validateCloudConfig(raw: Partial<CloudCoreConfig>): CloudCoreConfig {
  const brainHash = String(raw.brainTokenSha256 ?? "").trim().toLowerCase();
  if (!HEX64_RE.test(brainHash)) {
    throw new Error("cloud-config: brainTokenSha256 必须是 64 位小写 hex");
  }
  const port = Number(raw.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("cloud-config: port 非法");
  }
  const healthPort = Number(raw.healthPort ?? 0);
  if (!Number.isInteger(healthPort) || healthPort < 0 || healthPort > 65535) {
    throw new Error("cloud-config: healthPort 非法");
  }
  if (!raw.allowPlainWsForTest) {
    if (!raw.certPath || !raw.keyPath) {
      throw new Error("cloud-config: 生产模式必须配置 certPath 与 keyPath（TLS 加密）");
    }
  }
  const phones: CloudPhoneCredential[] = [];
  for (const p of Array.isArray(raw.phones) ? raw.phones : []) {
    if (!p || typeof p.id !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(p.id)) continue;
    const h = String(p.tokenSha256 ?? "").trim().toLowerCase();
    if (!HEX64_RE.test(h)) continue;
    phones.push({
      id: p.id,
      name: String(p.name || "手机").slice(0, 40),
      tokenSha256: h,
      ...(typeof p.key === "string" && Buffer.from(p.key, "base64").length === 32 ? { key: p.key } : {}),
    });
  }
  const publicNoticeUrls = (Array.isArray(raw.publicNoticeUrls) ? raw.publicNoticeUrls : [])
    .filter((u) => u && typeof u.url === "string" && /^https?:\/\//i.test(u.url))
    .slice(0, 20)
    .map((u) => ({
      name: String(u.name || "公开通知").slice(0, 40),
      url: u.url.trim(),
      ...(Array.isArray(u.keywords) ? { keywords: u.keywords.map((k) => String(k).trim()).filter(Boolean).slice(0, 12) } : {}),
    }));

  return {
    host: String(raw.host || "0.0.0.0"),
    port,
    healthPort,
    ...(raw.certPath ? { certPath: raw.certPath } : {}),
    ...(raw.keyPath ? { keyPath: raw.keyPath } : {}),
    ...(raw.allowPlainWsForTest ? { allowPlainWsForTest: true } : {}),
    brainTokenSha256: brainHash,
    phones,
    cloudVoiceEnabled: raw.cloudVoiceEnabled !== false,
    cloudImageEnabled: raw.cloudImageEnabled === true,
    cloudGmailEnabled: raw.cloudGmailEnabled !== false,
    cloudPublicWatchEnabled: raw.cloudPublicWatchEnabled !== false,
    publicNoticeUrls,
  };
}

export function loadCloudConfig(filePath = dataPath("cloud-config.json")): CloudCoreConfig {
  const txt = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  return validateCloudConfig(JSON.parse(txt) as Partial<CloudCoreConfig>);
}

export function saveCloudPhones(filePath: string, phones: readonly CloudPhoneCredential[]): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(phones, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, filePath);
}
