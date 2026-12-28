import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const RANA_PATHS: readonly string[] = [
  "/api/v1/library/contract", "/api/v1/library/search", "/api/v1/library/item", "/api/digests", "/api/digest",
];
export const RANA_BODY_MAX = 400_000;

export interface RanaResult { ok: boolean; status: number; body?: unknown; error?: string }

function configPath(): string {
  return (process.env.RANA_CONFIG || "").trim() || path.join(os.homedir(), ".rana", "config.json");
}
export function ranaConfig(): { port: number; token: string } | null {
  try {
    const c = JSON.parse(fs.readFileSync(configPath(), "utf8")) as { port?: unknown; token?: unknown };
    const token = typeof c.token === "string" ? c.token : "";
    return token ? { port: Number(c.port) || 8765, token } : null;
  } catch { return null; }
}

export function ranaPathAllowed(p: string): boolean {
  return typeof p === "string" && RANA_PATHS.includes(p);
}

export async function ranaGet(p: string, query: Record<string, string>, fetchImpl: typeof fetch = fetch, cfg = ranaConfig()): Promise<RanaResult> {
  if (!ranaPathAllowed(p)) return { ok: false, status: 0, error: "这个接口不放行" };
  if (!cfg) return { ok: false, status: 0, error: "云端没找到 rana 的配置" };
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) if (typeof v === "string" && k.length <= 20) qs.set(k, v.slice(0, 400));
  try {
    const r = await fetchImpl(`http://127.0.0.1:${cfg.port}${p}${qs.size ? `?${qs}` : ""}`, { headers: { "X-Token": cfg.token }, signal: AbortSignal.timeout(15_000) });
    const text = await r.text();
    if (text.length > RANA_BODY_MAX) return { ok: false, status: r.status, error: "结果太大，换成只要预览" };
    let body: unknown = text;
    try { body = JSON.parse(text); } catch {  }
    return { ok: r.ok, status: r.status, body };
  } catch (e) {
    return { ok: false, status: 0, error: e instanceof Error && e.name === "TimeoutError" ? "rana 没答上来（超时）" : "连不上 rana" };
  }
}
