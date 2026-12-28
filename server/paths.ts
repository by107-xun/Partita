import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

for (const [k, v] of Object.entries(process.env)) {
  if (k.startsWith("SOUL_LINK_") && v !== undefined) {
    const next = "PARTITA_" + k.slice("SOUL_LINK_".length);
    if (process.env[next] === undefined) process.env[next] = v;
  }
}

const HERE = path.dirname(fileURLToPath(import.meta.url));

const PACKAGED = process.env.PARTITA_PACKAGED === "1";
if (PACKAGED && !process.env.PARTITA_DATA_DIR) {
  throw new Error(
    "打包版启动缺少 PARTITA_DATA_DIR：不知道用户数据在哪。" +
      "宁可起不来，也不能安静地新建一份空的记忆。",
  );
}

const UNDER_TEST = process.env.NODE_TEST_CONTEXT !== undefined
  || process.argv.slice(1).some((a) => /(\.test\.[cm]?[jt]s|runtime-tests\.[cm]?[jt]s)$/.test(a));
const TEST_DATA_DIR = UNDER_TEST && !PACKAGED ? fs.mkdtempSync(path.join(os.tmpdir(), "partita-test-data-")) : "";
if (TEST_DATA_DIR && !process.env.PARTITA_DATA_DIR) process.env.PARTITA_DATA_DIR = TEST_DATA_DIR;
export function underTest(): boolean { return UNDER_TEST; }

export function resDir(): string {
  return process.env.PARTITA_RES_DIR || HERE;
}

export function dataDir(): string {
  return process.env.PARTITA_DATA_DIR || TEST_DATA_DIR || HERE;
}

export function cacheDir(): string {
  return process.env.PARTITA_CACHE_DIR || HERE;
}

export function resPath(...parts: string[]): string {
  return path.join(resDir(), ...parts);
}

export function dataPath(...parts: string[]): string {
  const p = path.join(dataDir(), ...parts);
  ensureDirFor(p);
  return p;
}

export function cachePath(...parts: string[]): string {
  return path.join(cacheDir(), ...parts);
}

export function modelPath(...parts: string[]): string {
  return cachePath("models", ...parts);
}

export function enginesDir(): string {
  if (process.env.PARTITA_CACHE_DIR) return path.join(process.env.PARTITA_CACHE_DIR, "engines");
  return path.join(HERE, "..", "engines");
}

export const APP_IDENTIFIER = "com.partita.desktop";

const LEGACY_IDENTIFIER = "vue";

function roamingOf(id: string): string {
  return path.join(process.env.APPDATA || process.env.HOME || ".", id);
}

export function appDataRoot(): string {
  return process.env.PARTITA_APP_DATA || roamingOf(APP_IDENTIFIER);
}

export function avatarDir(): string {
  return path.join(appDataRoot(), "avatars");
}

export function migrateLegacyAppData(roamingOverride?: string): string | null {
  const base = roamingOverride;
  const from = base ? path.join(base, LEGACY_IDENTIFIER) : roamingOf(LEGACY_IDENTIFIER);
  const to = base ? path.join(base, APP_IDENTIFIER) : roamingOf(APP_IDENTIFIER);
  if (from === to) return null;
  try {
    if (fs.existsSync(to)) return null;
    if (!fs.existsSync(from)) return null;
    const looksLikeOurs =
      fs.existsSync(path.join(from, "avatars")) || fs.existsSync(path.join(from, "env-watch-off.flag"));
    if (!looksLikeOurs) return `⚠ ${from} 不像是桌宠的目录，没动它`;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
    return `形象库等已从旧目录搬过来：${from} → ${to}`;
  } catch (e) {
    return `⚠ 旧 AppData 搬迁失败（不影响启动，形象可能暂时看不到）：${(e as Error).message}`;
  }
}

export function ensureDirFor(filePath: string): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  } catch {
  }
}

export function describeDirs(): string {
  const same = resDir() === dataDir() && dataDir() === cacheDir();
  if (same && !PACKAGED) return `数据目录 ${dataDir()}（开发模式，资源/数据/缓存同一处）`;
  return `资源 ${resDir()}｜数据 ${dataDir()}｜缓存 ${cacheDir()}`;
}

export const NON_SYNCABLE_SQLITE_PATTERNS: readonly string[] = Object.freeze([
  "*.db",
  "*.db-wal",
  "*.db-shm",
  "*.sqlite*",
  "pc-instance.json",
  "logs/",
  "recordings/",
  "screenrec-data/",
  "ambient-frames/",
  ".dsh/",
]);

export function sharedDataDir(): string {
  return process.env.PARTITA_SHARED_DATA_DIR?.trim() || path.join(dataDir(), "shared");
}

export function sharedDataPath(...parts: string[]): string {
  const p = path.join(sharedDataDir(), ...parts);
  ensureDirFor(p);
  return p;
}

export function localDataDir(): string {
  return process.env.PARTITA_LOCAL_DATA_DIR?.trim() || path.join(dataDir(), "local");
}

export function localDataPath(...parts: string[]): string {
  const p = path.join(localDataDir(), ...parts);
  ensureDirFor(p);
  return p;
}

const PC_ID_RE = /^[A-Za-z0-9_-]{1,48}$/;
let cachedPcIdentity: { dir: string; pcId: string; pcName: string } | null = null;

function loadOrCreatePcIdentity(): { pcId: string; pcName: string } {
  const envId = (process.env.PARTITA_PC_ID ?? "").trim();
  const envName = (process.env.PARTITA_PC_NAME ?? "").trim();
  const d = dataDir();
  if (envId && PC_ID_RE.test(envId)) {
    return { pcId: envId, pcName: (envName || os.hostname() || envId).slice(0, 48) };
  }
  if (cachedPcIdentity && cachedPcIdentity.dir === d) {
    return { pcId: cachedPcIdentity.pcId, pcName: envName || cachedPcIdentity.pcName };
  }
  const file = path.join(d, "pc-instance.json");
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { pcId?: unknown; pcName?: unknown };
    const id = typeof raw.pcId === "string" ? raw.pcId.trim() : "";
    if (PC_ID_RE.test(id)) {
      const name = (envName || (typeof raw.pcName === "string" && raw.pcName.trim()) || os.hostname() || id).slice(0, 48);
      cachedPcIdentity = { dir: d, pcId: id, pcName: name };
      return { pcId: id, pcName: name };
    }
  } catch {  }
  const pcId = `pc_${crypto.randomBytes(6).toString("hex")}`;
  const pcName = (envName || os.hostname() || pcId).slice(0, 48);
  try {
    ensureDirFor(file);
    fs.writeFileSync(file, JSON.stringify({ pcId, pcName, createdAt: new Date().toISOString() }, null, 2), "utf8");
  } catch {  }
  cachedPcIdentity = { dir: d, pcId, pcName };
  return { pcId, pcName };
}

export function pcInstanceId(): string { return loadOrCreatePcIdentity().pcId; }

export function pcDisplayName(): string { return loadOrCreatePcIdentity().pcName; }

export function edgePriority(): number {
  const n = Number(process.env.PARTITA_PC_PRIORITY);
  return Number.isFinite(n) ? Math.max(1, Math.min(1000, Math.round(n))) : 100;
}
