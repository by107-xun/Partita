import crypto from "node:crypto";
import fs from "node:fs";
import { dataPath } from "./paths";

export function isLoopback(addr: string | undefined): boolean {
  return !!addr && /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/.test(addr);
}

export function allowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  return /^(https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?|tauri:\/\/localhost|https?:\/\/tauri\.localhost)$/.test(origin);
}

export function remoteEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PARTITA_REMOTE === "1";
}

let phoneSwitch = false;
export function setPhoneSwitch(on: boolean): void { phoneSwitch = on === true; }

export function phoneEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.PARTITA_PHONE === "1") return true;
  if (env.PARTITA_PHONE === "0" || env !== process.env) return false;
  return phoneSwitch;
}

export function isPhonePath(url: string | undefined): boolean {
  try {
    return new URL(url || "/", "http://x").pathname === "/phone";
  } catch {
    return false;
  }
}

export function accessCheckOff(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PARTITA_ACCESS_CHECK === "0";
}

let cachedToken: string | null = null;
export function remoteToken(): string {
  if (cachedToken) return cachedToken;
  const p = dataPath("remote-token");
  try {
    const t = fs.readFileSync(p, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(t)) return (cachedToken = t);
  } catch {  }
  const t = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(p, t, "utf8");
  return (cachedToken = t);
}

export function tokenMatches(given: string | null | undefined, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export interface AccessRequest {
  remoteAddress: string | undefined;
  origin: string | undefined;
  url: string | undefined;
  door?: "ws" | "http";
}

export function checkAccess(req: AccessRequest, env: NodeJS.ProcessEnv = process.env, token?: () => string): { ok: boolean; why: string } {
  if (accessCheckOff(env)) return { ok: true, why: "门禁关着（PARTITA_ACCESS_CHECK=0）" };
  if (!allowedOrigin(req.origin)) return { ok: false, why: `来源不是自己的页面：${req.origin}` };
  if (isLoopback(req.remoteAddress)) return { ok: true, why: "本机" };
  if (req.door === "ws" && isPhonePath(req.url)) return phoneEnabled(env) ? { ok: true, why: "手机专线（身份由端到端加密验）" } : { ok: false, why: `手机专线；手机功能没开` };
  if (!remoteEnabled(env)) return { ok: false, why: `别的机器（${req.remoteAddress ?? "?"}）；远程没开` };
  let given: string | null = null;
  try {
    given = new URL(req.url || "/", "http://x").searchParams.get("token");
  } catch {
    return { ok: false, why: "非法请求 URL" };
  }
  if (!tokenMatches(given, (token ?? remoteToken)())) return { ok: false, why: `别的机器（${req.remoteAddress ?? "?"}）；口令不对` };
  return { ok: true, why: "远程 + 口令对" };
}
