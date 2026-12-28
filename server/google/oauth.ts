import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { dataPath } from "../paths";

export const GOOGLE_SCOPES = {
  gmail: "https://www.googleapis.com/auth/gmail.readonly",
} as const;

export type GoogleSource = keyof typeof GOOGLE_SCOPES;
export interface DesktopClient { client_id: string; client_secret: string }
interface Grant extends DesktopClient { refresh_token: string }
interface Tokens { access_token: string; expires_in: number; refresh_token?: string }

const grantPath = (source: GoogleSource) => dataPath("google", `${source}.json`);

export function desktopClient(value: unknown): DesktopClient | null {
  const c = value as Partial<DesktopClient> | null | undefined;
  if (typeof c?.client_id !== "string" || !/^[a-z0-9.-]+\.apps\.googleusercontent\.com$/i.test(c.client_id)) return null;
  if (typeof c.client_secret !== "string" || !c.client_secret.trim()) return null;
  return { client_id: c.client_id, client_secret: c.client_secret };
}

export function readGrant(source: GoogleSource): Grant | null {
  try {
    const grant = JSON.parse(fs.readFileSync(grantPath(source), "utf8")) as Partial<Grant>;
    const client = desktopClient(grant);
    return client && typeof grant.refresh_token === "string" && grant.refresh_token ? { ...client, refresh_token: grant.refresh_token } : null;
  } catch { return null; }
}

export function saveGrant(source: GoogleSource, grant: Grant): void {
  const file = grantPath(source);
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(grant), { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export function removeGrant(source: GoogleSource): void {
  fs.rmSync(grantPath(source), { force: true });
}

export async function exchangeGoogleToken(source: GoogleSource, client: DesktopClient, form: Record<string, string>): Promise<Tokens> {
  let response: Response;
  try {
    response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({ ...client, ...form }),
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
    });
  } catch { throw new Error("连不上 Google 授权服务，请检查这台电脑的网络。"); }
  const body = await response.json() as Partial<Tokens> & { error?: string; scope?: string };
  if (body.error === "invalid_grant") throw new Error("Google 授权已过期或被撤销，请重新授权。");
  if (!response.ok || typeof body.access_token !== "string") throw new Error(`Google 换取令牌失败（HTTP ${response.status}）。`);
  if (typeof body.scope === "string") {
    const scopes = body.scope.trim().split(/\s+/);
    if (scopes.length !== 1 || scopes[0] !== GOOGLE_SCOPES[source]) throw new Error("Google 未返回请求的单项只读权限，请重新授权。");
  }
  return { access_token: body.access_token, expires_in: Number(body.expires_in) || 0, refresh_token: body.refresh_token };
}
