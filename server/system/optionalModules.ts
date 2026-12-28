import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { cachePath } from "../paths";

const hostRequire = createRequire(import.meta.url);
const cjsCache = new Map<string, unknown>();
const esmCache = new Map<string, unknown>();

export function modulesRootDir(): string {
  return cachePath("modules");
}

export function moduleInstallDir(moduleId: string): string {
  const safe = moduleId.replace(/[^a-z0-9_-]/gi, "");
  return path.join(modulesRootDir(), safe);
}

export function listModuleNodeModulesDirs(preferredModuleId?: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (dir: string) => {
    const norm = path.normalize(dir);
    if (seen.has(norm)) return;
    if (fs.existsSync(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  };
  if (preferredModuleId) {
    add(path.join(moduleInstallDir(preferredModuleId), "node_modules"));
  }
  const root = modulesRootDir();
  if (fs.existsSync(root)) {
    try {
      for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
        add(path.join(root, ent.name, "node_modules"));
      }
    } catch {  }
  }
  return out;
}

export function resolveOptionalPackage(pkgName: string, preferredModuleId?: string): string | null {
  try {
    return hostRequire.resolve(pkgName);
  } catch {  }

  for (const nmDir of listModuleNodeModulesDirs(preferredModuleId)) {
    try {
      const modReq = createRequire(path.join(nmDir, "_partita_module_anchor.cjs"));
      return modReq.resolve(pkgName);
    } catch {  }
  }
  return null;
}

export function loadOptionalPackage<T = any>(pkgName: string, preferredModuleId?: string): T | null {
  const key = `${preferredModuleId || "*"}::${pkgName}`;
  if (cjsCache.has(key)) return cjsCache.get(key) as T | null;

  const resolved = resolveOptionalPackage(pkgName, preferredModuleId);
  if (!resolved) return null;

  try {
    const req = createRequire(resolved);
    const loaded = req(resolved) as T;
    cjsCache.set(key, loaded);
    return loaded;
  } catch (err) {
    console.warn(`[可选模块] 加载 ${pkgName} 失败（自动降级）：`, err instanceof Error ? err.message : err);
    return null;
  }
}

export async function importOptionalPackage<T = any>(pkgName: string, preferredModuleId?: string): Promise<T | null> {
  const key = `${preferredModuleId || "*"}::${pkgName}`;
  if (esmCache.has(key)) return esmCache.get(key) as T | null;

  const resolved = resolveOptionalPackage(pkgName, preferredModuleId);
  if (!resolved) return null;

  try {
    const loaded = (await import(pathToFileURL(resolved).href)) as T;
    esmCache.set(key, loaded);
    return loaded;
  } catch {
    const fallback = loadOptionalPackage<T>(pkgName, preferredModuleId);
    if (fallback !== null) esmCache.set(key, fallback);
    return fallback;
  }
}

export function isOptionalPackageAvailable(pkgName: string, preferredModuleId?: string): boolean {
  return resolveOptionalPackage(pkgName, preferredModuleId) !== null;
}

export function clearOptionalModuleCache(): void {
  cjsCache.clear();
  esmCache.clear();
}
