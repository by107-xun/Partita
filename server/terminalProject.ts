import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOST_TZ_AT_BOOT } from "./hostTz";
import { appDayKey } from "./timezone";

export const TERMINAL_ACTIVE_MS = 5 * 60_000;
const CACHE_MS = 60_000;

export interface SessionSeen { mtimeMs: number; cwd: string }

export function lastCwdIn(text: string): string | undefined {
  const all = [...text.matchAll(/"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/g)];
  const raw = all[all.length - 1]?.[1];
  if (!raw) return undefined;
  try { return JSON.parse(`"${raw}"`) as string; } catch { return undefined; }
}

export function mainRepoFromGitFile(text: string): string | undefined {
  const m = text.match(/^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/m);
  return m ? path.basename(m[1].trim()) : undefined;
}

export function projectNameOf(cwd: string, repoName: (dir: string) => string | undefined): string {
  let dir = path.resolve(cwd);
  for (let i = 0; i < 6; i++) {
    const name = repoName(dir);
    if (name) return name;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return path.basename(path.resolve(cwd));
}

export function pickActive(sessions: readonly SessionSeen[], now: number): SessionSeen | undefined {
  return sessions.filter((s) => now - s.mtimeMs < TERMINAL_ACTIVE_MS).sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
}

function readTail(file: string, bytes: number): string {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(bytes, size);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString("utf8");
  } finally { fs.closeSync(fd); }
}

function readHead(file: string, bytes: number): string {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n).toString("utf8");
  } finally { fs.closeSync(fd); }
}

function recentJsonl(dirs: string[], now: number): { file: string; mtimeMs: number }[] {
  const out: { file: string; mtimeMs: number }[] = [];
  for (const d of dirs) {
    let names: string[] = [];
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const n of names) {
      if (!n.endsWith(".jsonl")) continue;
      const file = path.join(d, n);
      try { const m = fs.statSync(file).mtimeMs; if (now - m < TERMINAL_ACTIVE_MS) out.push({ file, mtimeMs: m }); } catch {  }
    }
  }
  return out;
}

function scan(now: number): SessionSeen[] {
  const home = os.homedir();
  const seen: SessionSeen[] = [];
  const claudeRoot = path.join(home, ".claude", "projects");
  let claudeDirs: string[] = [];
  try { claudeDirs = fs.readdirSync(claudeRoot).map((n) => path.join(claudeRoot, n)); } catch {  }
  for (const f of recentJsonl(claudeDirs, now)) {
    try { const cwd = lastCwdIn(readTail(f.file, 64 * 1024)); if (cwd) seen.push({ mtimeMs: f.mtimeMs, cwd }); } catch {  }
  }
  const day = (ms: number) => { const k = appDayKey(ms, HOST_TZ_AT_BOOT).split("-"); return path.join(home, ".codex", "sessions", k[0], k[1], k[2]); };
  for (const f of recentJsonl([day(now), day(now - 86_400_000)], now)) {
    try { const cwd = lastCwdIn(readHead(f.file, 8 * 1024)); if (cwd) seen.push({ mtimeMs: f.mtimeMs, cwd }); } catch {  }
  }
  return seen;
}

function repoName(dir: string): string | undefined {
  const g = path.join(dir, ".git");
  let st: fs.Stats;
  try { st = fs.statSync(g); } catch { return undefined; }
  if (st.isFile()) { try { return mainRepoFromGitFile(fs.readFileSync(g, "utf8")) ?? path.basename(dir); } catch { return path.basename(dir); } }
  return path.basename(dir);
}
export const AGENT_BUSY_MS = 20_000;
export function agentBusy(sessions: readonly SessionSeen[], now: number, windowMs = AGENT_BUSY_MS): boolean {
  return sessions.some((s) => now - s.mtimeMs < windowMs);
}
let busyCache: { at: number; busy: boolean } | null = null;
export function terminalAgentWorking(now = Date.now()): boolean {
  if (process.env.PARTITA_TERMINAL_PROJECT === "0") return false;
  if (busyCache && now - busyCache.at < 5_000) return busyCache.busy;
  let busy = false;
  try { busy = agentBusy(scan(now), now); } catch { busy = false; }
  busyCache = { at: now, busy };
  return busy;
}

export function repoRootOf(cwd: string, isRepo: (dir: string) => boolean): string | undefined {
  let dir = path.resolve(cwd);
  for (let i = 0; i < 6; i++) {
    if (isRepo(dir)) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return undefined;
}

export function terminalRepoDir(now = Date.now()): string {
  if (process.env.PARTITA_TERMINAL_PROJECT === "0") return "";
  try {
    const s = pickActive(scan(now), now);
    return s ? repoRootOf(s.cwd, (d) => fs.existsSync(path.join(d, ".git"))) ?? "" : "";
  } catch { return ""; }
}

let cache: { at: number; name: string } | null = null;

export function terminalProject(now = Date.now()): string {
  if (process.env.PARTITA_TERMINAL_PROJECT === "0") return "";
  if (cache && now - cache.at < CACHE_MS) return cache.name;
  let name = "";
  try {
    const s = pickActive(scan(now), now);
    if (s) name = projectNameOf(s.cwd, repoName);
  } catch { name = ""; }
  cache = { at: now, name };
  return name;
}
