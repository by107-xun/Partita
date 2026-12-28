import { HOST_OFFSET_MIN_AT_BOOT, HOST_TZ_AT_BOOT } from "./hostTz";
import fs from "node:fs";
import path from "node:path";
import { config } from "dotenv";
import { dataDir } from "./paths";

const CANDIDATES = [path.join(dataDir(), ".env"), path.join(process.cwd(), ".env")];

export const ENV_FILES: string[] = [];

for (const p of CANDIDATES) {
  try {
    if (!fs.existsSync(p)) continue;
    config({ path: p });
    ENV_FILES.push(p);
  } catch {
  }
}

for (const [k, v] of Object.entries(process.env)) {
  if (k.startsWith("SOUL_LINK_") && v !== undefined) {
    const next = "PARTITA_" + k.slice("SOUL_LINK_".length);
    if (process.env[next] === undefined) process.env[next] = v;
  }
}

export { HOST_OFFSET_MIN_AT_BOOT, HOST_TZ_AT_BOOT };

const EXPLICIT_TZ = (process.env.PARTITA_TZ || "").trim();
if (!process.env.TZ && EXPLICIT_TZ) {
  process.env.TZ = EXPLICIT_TZ;
}

export const APP_TZ: string = process.env.TZ || HOST_TZ_AT_BOOT;
export const APP_OFFSET_MIN: number = -new Date().getTimezoneOffset();

export function envHint(): string {
  return `把 DEEPSEEK_API_KEY=… 写进 ${path.join(dataDir(), ".env")}`;
}
