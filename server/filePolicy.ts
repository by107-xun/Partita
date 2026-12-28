import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dataPath } from "./paths";

export const FORBIDDEN_DIRS = (_home = os.homedir()): string[] => [
  path.join(process.env.SystemRoot || String.raw`C:\Windows`),
  String.raw`C:\Program Files`, String.raw`C:\Program Files (x86)`, String.raw`C:\ProgramData`,
  String.raw`C:\$Recycle.Bin`, String.raw`C:\System Volume Information`,
];

export function desktopDirs(home = os.homedir()): string[] {
  return [path.join(home, "Desktop"), path.join(home, "桌面")];
}

export function allowedRoots(extra: readonly string[] = [], home = os.homedir()): string[] {
  const roots = [
    ...desktopDirs(home),
    ...extra,
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of roots) {
    const t = (r || "").trim();
    if (!t) continue;
    const norm = path.resolve(t);
    if (seen.has(norm.toLowerCase())) continue;
    seen.add(norm.toLowerCase());
    if (fs.existsSync(norm)) out.push(norm);
  }
  return out;
}

export type AutoLevel = "ask_each" | "per_job" | "hands_off";

export const DEFAULT_AUTO_LEVEL: AutoLevel = "hands_off";

export function isAutoLevel(v: unknown): v is AutoLevel {
  return v === "ask_each" || v === "per_job" || v === "hands_off";
}

export const EXECUTABLE_EXT = new Set([
  ".exe", ".bat", ".cmd", ".com", ".scr", ".msi", ".ps1", ".psm1", ".vbs", ".vbe",
  ".js", ".jse", ".wsf", ".wsh", ".hta", ".reg", ".lnk", ".url", ".pif", ".cpl",
  ".dll", ".sys", ".jar", ".sh",
]);

export const WORKSPACE_SOURCE_EXT = new Set([".js", ".sh"]);

export function isExecutable(abs: string): boolean {
  return EXECUTABLE_EXT.has(path.extname(abs).toLowerCase());
}

export interface BackupConfig {
  on: boolean;
  dir: string;
  auto: AutoLevel;
  outDir: string;
  outShortcut: boolean;
  outLnk: string;
  outboundAsk: boolean;
}

const CFG_PATH = dataPath("file-policy.json");
let cfg: BackupConfig | null = null;

export function defaultBackupDir(home = os.homedir()): string {
  return path.join(home, "Documents", "partita-备份");
}

export function backupConfig(home = os.homedir()): BackupConfig {
  if (cfg) return cfg;
  try {
    const raw = JSON.parse(fs.readFileSync(CFG_PATH, "utf8")) as Partial<BackupConfig>;
    cfg = {
      on: raw.on !== false,
      dir: String(raw.dir || "") || defaultBackupDir(home),
      auto: isAutoLevel(raw.auto) ? raw.auto : DEFAULT_AUTO_LEVEL,
      outDir: typeof raw.outDir === "string" ? raw.outDir.trim() : "",
      outShortcut: raw.outShortcut === true,
      outLnk: typeof raw.outLnk === "string" ? raw.outLnk : "",
      outboundAsk: raw.outboundAsk === true,
    };
  } catch { cfg = { on: true, dir: defaultBackupDir(home), auto: DEFAULT_AUTO_LEVEL, outDir: "", outShortcut: false, outLnk: "", outboundAsk: false }; }
  return cfg;
}

export function autoLevel(home = os.homedir()): AutoLevel {
  return backupConfig(home).auto;
}

export function outputDir(home = os.homedir()): string {
  return backupConfig(home).outDir || desktopDirs(home)[0];
}

export function saveBackupConfig(next: Partial<BackupConfig>, home = os.homedir()): BackupConfig {
  const cur = backupConfig(home);
  const out: BackupConfig = {
    on: typeof next.on === "boolean" ? next.on : cur.on,
    dir: typeof next.dir === "string" && next.dir.trim() ? path.resolve(next.dir.trim()) : cur.dir,
    auto: isAutoLevel(next.auto) ? next.auto : cur.auto,
    outDir: typeof next.outDir === "string" ? (next.outDir.trim() ? path.resolve(next.outDir.trim()) : "") : cur.outDir,
    outShortcut: typeof next.outShortcut === "boolean" ? next.outShortcut : cur.outShortcut,
    outLnk: typeof next.outLnk === "string" ? next.outLnk : cur.outLnk,
    outboundAsk: typeof next.outboundAsk === "boolean" ? next.outboundAsk : cur.outboundAsk,
  };
  try {
    const tmp = `${CFG_PATH}.tmp`;
    if (fs.existsSync(CFG_PATH)) fs.copyFileSync(CFG_PATH, `${CFG_PATH}.bak`);
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2), "utf8");
    fs.renameSync(tmp, CFG_PATH);
  } catch {  }
  cfg = out;
  return out;
}