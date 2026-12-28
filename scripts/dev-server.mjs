import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = path.join(REPO, "server", "index.ts");
const WATCH_LOG = path.join(REPO, "server", "logs", "dev-server.log");

const CODE_EXTS = new Set([".ts", ".mts", ".mjs", ".cjs"]);
const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".dsh",
  ".hand-mcp",
  "logs",
  "models",
  "recordings",
  "screenrec-data",
  "ambient-frames",
  "phone-data",
  "phone-inbox",
  "desk-browser-profile",
  "wechat-files",
  "wechat-media",
  "wechat-moments",
  "avatar-portraits",
  "live-voice-clips",
  "people-faces",
  "backups",
  "memory-backups",
  "session-texts",
  "skills-store",
  "motion-library",
  "pet-stickers",
  "tts-refs",
  "edge-tts-py",
  "evalset",
  "data",
  "persona",
  "__pycache__",
]);

export function shouldReloadForPath(relPath) {
  if (!relPath) return false;
  const norm = String(relPath).replace(/\\/g, "/").replace(/^\.?\//, "");
  if (!norm) return false;
  const parts = norm.split("/");
  for (const seg of parts.slice(0, -1)) {
    if (IGNORED_DIRS.has(seg) || seg.startsWith(".")) return false;
  }
  const base = parts[parts.length - 1] || "";
  if (base.endsWith(".test.ts") || base.endsWith(".d.ts")) return false;
  const ext = path.extname(base).toLowerCase();
  return CODE_EXTS.has(ext);
}

export function hashFileSafe(absPath) {
  try {
    const buf = fs.readFileSync(absPath);
    return crypto.createHash("sha1").update(buf).digest("hex");
  } catch {
    return null;
  }
}

function hashKey(absPath) {
  const resolved = path.resolve(absPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function hasRealContentChanged(absPath, hashMap) {
  const next = hashFileSafe(absPath);
  if (next === null) return false;
  const key = hashKey(absPath);
  const prev = hashMap.get(key);
  if (prev === next) return false;
  hashMap.set(key, next);
  return prev !== undefined;
}

function seedHashes(rootName, hashMap) {
  const base = path.join(REPO, rootName);
  if (!fs.existsSync(base)) return;
  const walk = (dir, relPrefix) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      const rel = `${relPrefix}/${ent.name}`;
      if (ent.isDirectory()) {
        if (IGNORED_DIRS.has(ent.name) || ent.name.startsWith(".")) continue;
        walk(path.join(dir, ent.name), rel);
      } else if (shouldReloadForPath(rel)) {
        const abs = path.join(dir, ent.name);
        const h = hashFileSafe(abs);
        if (h) hashMap.set(hashKey(abs), h);
      }
    }
  };
  walk(base, rootName);
}

function noteGuard(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(msg);
  try {
    fs.mkdirSync(path.dirname(WATCH_LOG), { recursive: true });
    fs.appendFileSync(WATCH_LOG, `${line}\n`, "utf8");
  } catch {  }
}

let child = null;
let shuttingDown = false;
let restarting = false;
let pendingRestart = false;
let debounceTimer = null;
let lastTriggerFile = "";
const fileHashes = new Map();

function spawnBrain() {
  if (shuttingDown) return;
  child = spawn(process.execPath, ["--import", "tsx", ENTRY], {
    cwd: REPO,
    stdio: "inherit",
    windowsHide: true,
    env: process.env,
  });
  const current = child;
  current.on("exit", (code, signal) => {
    if (child === current) child = null;
    if (shuttingDown) return;
    if (restarting) {
      restarting = false;
      const shouldRunAgain = pendingRestart;
      pendingRestart = false;
      spawnBrain();
      if (shouldRunAgain) scheduleRestart(lastTriggerFile);
      return;
    }
    if (code && code !== 0) {
      noteGuard(`[大脑守护] 进程异常退出（code=${code}, signal=${signal ?? "none"}），等待源码修改后自动重启…`);
    }
  });
}

function restartBrain(reasonFile) {
  if (shuttingDown) return;
  if (restarting) {
    pendingRestart = true;
    return;
  }
  noteGuard(`[大脑守护] 检测到源码内容变更（${reasonFile}），重启大脑…`);
  if (!child) {
    spawnBrain();
    return;
  }
  restarting = true;
  const old = child;
  try {
    old.kill("SIGTERM");
  } catch {
  }
  const forceTimer = setTimeout(() => {
    if (old.exitCode === null && old.signalCode === null) {
      try { old.kill("SIGKILL"); } catch {  }
    }
  }, 4000);
  forceTimer.unref?.();
  old.once("exit", () => clearTimeout(forceTimer));
}

function scheduleRestart(relFile) {
  lastTriggerFile = relFile;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    restartBrain(lastTriggerFile);
  }, 500);
}

function attachWatcher(rootName) {
  const dir = path.join(REPO, rootName);
  if (!fs.existsSync(dir)) return null;
  try {
    const watcher = fs.watch(dir, { recursive: true }, (_eventType, filename) => {
      if (!filename) return;
      const rel = `${rootName}/${String(filename).replace(/\\/g, "/")}`;
      if (!shouldReloadForPath(rel)) return;
      const abs = path.join(REPO, rel);
      if (!hasRealContentChanged(abs, fileHashes)) return;
      scheduleRestart(rel);
    });
    watcher.on("error", (err) => {
      console.warn(`[大脑守护] 目录监听告警（${rootName}）：`, err?.message ?? err);
    });
    return watcher;
  } catch (err) {
    console.warn(`[大脑守护] 无法监听 ${rootName}（热重载降级，不影响大脑运行）：`, err?.message ?? err);
    return null;
  }
}

function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (debounceTimer) clearTimeout(debounceTimer);
  for (const w of watchers) {
    try { w?.close(); } catch {  }
  }
  if (!child) {
    process.exit(0);
    return;
  }
  const c = child;
  c.once("exit", (code) => process.exit(code ?? 0));
  try { c.kill(sig); } catch {  }
  setTimeout(() => {
    try { c.kill("SIGKILL"); } catch {  }
    process.exit(0);
  }, 3000).unref?.();
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const watchers = [];
if (isMain) {
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  if (process.env.PARTITA_DEV_WATCH !== "0") {
    seedHashes("server", fileHashes);
    seedHashes("shared", fileHashes);
    watchers.push(attachWatcher("server"), attachWatcher("shared"));
  }
  spawnBrain();
}
