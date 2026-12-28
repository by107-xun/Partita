import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import Database from "better-sqlite3";
import { listObserved, observedReady, type ObservedItem } from "../observed/store";
import { privacyOn } from "../privacy";
import { appDayKey } from "../timezone";
import { cleanWechatFileName } from "./files";
import { toolContactDb } from "./groupNotice";
import { wechatConfig, wechatDbDirs } from "./source";

export const DEFAULT_WECHAT_SYNC_DAYS = 30;
export const DEFAULT_WECHAT_SYNC_DIR = "E:\\SoulLink-Sync\\微信收件";

const FILE_LINE_RE = /^(.*?)\s*发来文件[：:]\s*(.+)$/;
const WIN_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const DUP_SUFFIX_RE = /\s*\(\d+\)(?=\.[^.]+$|$)/;
const PROTECTED_ROOT_NAMES = new Set([".stfolder", ".stignore"]);

const EXCLUDED_EXTS = new Set([
  ".mp4", ".mov", ".mkv", ".avi", ".flv", ".wmv", ".webm", ".rmvb",
  ".wav", ".iso", ".exe", ".msi", ".dmg", ".apk",
  ".tmp", ".temp", ".part", ".crdownload",
  ".db-wal", ".db-shm", ".db-journal",
]);

export interface ChatFileMeta {
  fileName: string;
  chatName: string;
  atMs: number;
  localOnly: boolean;
}

export interface SyncWechatViewOpts {
  sourceDir?: string;
  outDir?: string;
  keepDays?: number;
  now?: number;
  observedItems?: readonly ObservedItem[];
  backupRoot?: string | null;
}

export interface SyncWechatViewResult {
  enabled: boolean;
  sourceDir: string;
  outDir: string;
  linked: number;
  copied: number;
  kept: number;
  classified: number;
  unclassified: number;
  removedFiles: number;
  removedDirs: number;
  skippedLocalOnly: number;
  skippedExcluded: number;
}

export function sanitizePathSegment(raw: string, fallback = "未归类"): string {
  const cleaned = String(raw ?? "")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .replace(/^\.+/g, "")
    .trim()
    .slice(0, 48)
    .replace(/[. ]+$/g, "");
  if (!cleaned || WIN_RESERVED_RE.test(cleaned)) return fallback;
  return cleaned;
}

export function stripWechatDupSuffix(fileName: string): string {
  return String(fileName ?? "").replace(DUP_SUFFIX_RE, "").trim();
}

export function buildFileChatIndex(items: readonly ObservedItem[]): Map<string, ChatFileMeta[]> {
  const index = new Map<string, ChatFileMeta[]>();
  const push = (key: string, meta: ChatFileMeta) => {
    if (!key) return;
    let list = index.get(key);
    if (!list) { list = []; index.set(key, list); }
    list.push(meta);
  };

  for (const it of items) {
    if (it.channel !== "chat") continue;
    const m = FILE_LINE_RE.exec((it.statement || "").trim());
    if (!m) continue;
    const fileName = cleanWechatFileName(m[2]);
    if (!fileName) continue;
    const chatName = sanitizePathSegment(it.sourceLabel || "", "未归类");
    const meta: ChatFileMeta = {
      fileName,
      chatName,
      atMs: Number(it.fromMs) || 0,
      localOnly: !!it.localOnly,
    };
    const exactKey = fileName.toLowerCase();
    push(exactKey, meta);
    const strippedKey = stripWechatDupSuffix(fileName).toLowerCase();
    if (strippedKey && strippedKey !== exactKey) push(strippedKey, meta);
  }
  return index;
}

const WX4_FILE_LOCAL_TYPE = 25769803825;

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;|&#39;/g, "'");
}

function decodeWechatMsgContent(raw: string | Buffer | null | undefined): string {
  if (!raw) return "";
  if (typeof raw === "string") return raw;
  if (!Buffer.isBuffer(raw) || raw.length === 0) return "";
  if (raw.length >= 4 && raw[0] === 0x28 && raw[1] === 0xb5 && raw[2] === 0x2f && raw[3] === 0xfd) {
    const zstd = (zlib as unknown as { zstdDecompressSync?: (b: Buffer) => Buffer }).zstdDecompressSync;
    if (typeof zstd === "function") {
      try { return zstd(raw).toString("utf8"); } catch { return ""; }
    }
    return "";
  }
  return raw.toString("utf8");
}

export function readBackupFileMetas(backupRoot: string, cutoffMs: number): ChatFileMeta[] {
  if (!backupRoot || !fs.existsSync(backupRoot)) return [];
  const contactPath = path.join(backupRoot, "contact", "contact.db");
  const msgDir = path.join(backupRoot, "message");
  if (!fs.existsSync(contactPath) || !fs.existsSync(msgDir)) return [];

  const nameMap = new Map<string, string>();
  let cdb: Database.Database | null = null;
  try {
    cdb = new Database(contactPath, { readonly: true, fileMustExist: true });
    const rows = cdb.prepare(
      "SELECT username, COALESCE(NULLIF(remark,''), NULLIF(nick_name,''), username) AS n FROM contact",
    ).all() as { username: string; n: string }[];
    for (const r of rows) {
      if (r.username) nameMap.set(r.username, String(r.n || r.username).trim());
    }
  } catch {
    return [];
  } finally {
    try { cdb?.close(); } catch {  }
  }

  let msgDbs: string[];
  try {
    msgDbs = fs.readdirSync(msgDir).filter((f) => /^message_\d+\.db$/i.test(f));
  } catch {
    return [];
  }

  const cutoffSec = Math.floor((cutoffMs - 3 * 86_400_000) / 1000);
  const out: ChatFileMeta[] = [];

  for (const file of msgDbs) {
    let mdb: Database.Database | null = null;
    try {
      mdb = new Database(path.join(msgDir, file), { readonly: true, fileMustExist: true });
      const tbls = new Set(
        (mdb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'Msg_%'").all() as { name: string }[])
          .map((r) => r.name),
      );
      const users = mdb.prepare("SELECT user_name FROM Name2Id").all() as { user_name: string }[];
      for (const u of users) {
        if (!u.user_name) continue;
        const hash = crypto.createHash("md5").update(u.user_name, "utf8").digest("hex");
        const tName = `Msg_${hash}`;
        if (!tbls.has(tName)) continue;
        const rows = mdb.prepare(
          `SELECT create_time, message_content FROM "${tName}" WHERE create_time >= ? AND local_type = ?`,
        ).all(cutoffSec, WX4_FILE_LOCAL_TYPE) as { create_time: number; message_content: string | Buffer | null }[];
        if (!rows.length) continue;
        const rawChatName = u.user_name === "filehelper"
          ? (nameMap.get(u.user_name) || "文件传输助手")
          : (nameMap.get(u.user_name) || u.user_name);
        const chatName = sanitizePathSegment(rawChatName, "未归类");
        for (const r of rows) {
          const text = decodeWechatMsgContent(r.message_content);
          if (!text) continue;
          const tm = /<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i.exec(text);
          const title = tm ? decodeXmlEntities(tm[1]).trim() : "";
          if (!title) continue;
          out.push({
            fileName: title,
            chatName,
            atMs: (Number(r.create_time) || 0) * 1000,
            localOnly: false,
          });
        }
      }
    } catch {  } finally {
      try { mdb?.close(); } catch {  }
    }
  }
  return out;
}

export function mergeFileChatMetas(
  index: Map<string, ChatFileMeta[]>,
  extra: readonly ChatFileMeta[],
): void {
  const push = (key: string, meta: ChatFileMeta) => {
    if (!key) return;
    let list = index.get(key);
    if (!list) { list = []; index.set(key, list); }
    list.push(meta);
  };
  for (const m of extra) {
    const exactKey = m.fileName.toLowerCase();
    const existing = index.get(exactKey);
    if (existing?.some((e) => e.localOnly)) continue;
    push(exactKey, m);
    const strippedKey = stripWechatDupSuffix(m.fileName).toLowerCase();
    if (strippedKey && strippedKey !== exactKey) {
      const existingStripped = index.get(strippedKey);
      if (!existingStripped?.some((e) => e.localOnly)) push(strippedKey, m);
    }
  }
}

function detectBackupRoot(): string | null {
  try {
    const cdb = toolContactDb(wechatConfig().toolPath);
    if (cdb && fs.existsSync(cdb)) return path.dirname(path.dirname(cdb));
  } catch {  }
  return null;
}

export function matchChatFileMeta(
  fileName: string,
  mtimeMs: number,
  index: ReadonlyMap<string, ChatFileMeta[]>,
): ChatFileMeta | null {
  const exact = index.get(fileName.toLowerCase());
  const candidates = exact?.length ? exact : index.get(stripWechatDupSuffix(fileName).toLowerCase());
  if (!candidates?.length) return null;
  let best = candidates[0];
  let bestDiff = Math.abs((best.atMs || 0) - mtimeMs);
  for (let i = 1; i < candidates.length; i++) {
    const d = Math.abs((candidates[i].atMs || 0) - mtimeMs);
    if (d < bestDiff) { best = candidates[i]; bestDiff = d; }
  }
  return best;
}

function isExcludedFileName(name: string): boolean {
  if (!name || name.startsWith("~$") || PROTECTED_ROOT_NAMES.has(name)) return true;
  if (name === "desktop.ini" || name === "Thumbs.db" || name === "pc-instance.json") return true;
  const lower = name.toLowerCase();
  for (const ext of EXCLUDED_EXTS) {
    if (lower.endsWith(ext)) return true;
  }
  return false;
}

export function detectWechatFileSourceDir(): string | null {
  const envRoot = (process.env.PARTITA_WECHAT_FILE_ROOT || "").trim();
  if (envRoot && fs.existsSync(envRoot)) return envRoot;

  try {
    for (const dbDir of wechatDbDirs()) {
      const parent = path.dirname(dbDir);
      for (const rel of [path.join("msg", "file"), path.join("FileStorage", "File")]) {
        const cand = path.join(parent, rel);
        if (fs.existsSync(cand)) return cand;
      }
    }
  } catch {  }

  const home = os.homedir();
  const roots = [
    "E:\\xwechat_files",
    "D:\\xwechat_files",
    path.join(home, "Documents", "xwechat_files"),
    path.join(home, "Documents", "WeChat Files"),
    "E:\\WeChat Files",
    "D:\\WeChat Files",
  ];
  let bestPath: string | null = null;
  let bestLatest = "";
  for (const r of roots) {
    if (!fs.existsSync(r)) continue;
    let subs: fs.Dirent[];
    try { subs = fs.readdirSync(r, { withFileTypes: true }); } catch { continue; }
    for (const s of subs) {
      if (!s.isDirectory()) continue;
      for (const rel of [path.join("msg", "file"), path.join("FileStorage", "File")]) {
        const cand = path.join(r, s.name, rel);
        if (!fs.existsSync(cand)) continue;
        try {
          const months = fs.readdirSync(cand, { withFileTypes: true })
            .filter((d) => d.isDirectory() && /^\d{4}-\d{2}$/.test(d.name))
            .map((d) => d.name)
            .sort();
          const latest = months[months.length - 1] ?? "";
          if (latest && latest >= bestLatest) {
            bestLatest = latest;
            bestPath = cand;
          }
        } catch {  }
      }
    }
  }
  return bestPath;
}

export function resolveWechatSyncOutDir(explicit?: string): string | null {
  if (explicit) return explicit;
  const envOut = (process.env.PARTITA_WECHAT_SYNC_DIR || "").trim();
  if (envOut) return envOut;
  const dataEnv = (process.env.PARTITA_DATA_DIR || "").trim();
  if (process.env.NODE_TEST_CONTEXT || (dataEnv && dataEnv.toLowerCase().startsWith(os.tmpdir().toLowerCase()))) {
    return null;
  }
  return fs.existsSync(DEFAULT_WECHAT_SYNC_DIR) ? DEFAULT_WECHAT_SYNC_DIR : null;
}

interface SourceFileEntry {
  srcPath: string;
  fileName: string;
  st: fs.Stats;
}

function collectRecentSourceFiles(sourceDir: string, cutoffMs: number): {
  files: SourceFileEntry[];
  skippedExcluded: number;
} {
  const files: SourceFileEntry[] = [];
  let skippedExcluded = 0;

  function walk(dir: string, depth: number): void {
    if (depth > 4) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (PROTECTED_ROOT_NAMES.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth === 0 && /^\d{4}-\d{2}$/.test(e.name)) {
          const [y, m] = e.name.split("-").map(Number);
          const monthEndMs = Date.UTC(y, m, 2);
          if (monthEndMs < cutoffMs) continue;
        }
        walk(full, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      if (isExcludedFileName(e.name)) { skippedExcluded++; continue; }
      let st: fs.Stats;
      try { st = fs.statSync(full); } catch { continue; }
      if (st.size <= 0) continue;
      if (st.mtimeMs < cutoffMs) continue;
      files.push({ srcPath: full, fileName: e.name, st });
    }
  }

  walk(sourceDir, 0);
  files.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
  return { files, skippedExcluded };
}

export function syncWechatFileView(opts: SyncWechatViewOpts = {}): SyncWechatViewResult {
  const outDir = resolveWechatSyncOutDir(opts.outDir);
  const sourceDir = opts.sourceDir ?? (outDir ? detectWechatFileSourceDir() : null);
  const empty: SyncWechatViewResult = {
    enabled: false,
    sourceDir: sourceDir ?? "",
    outDir: outDir ?? "",
    linked: 0,
    copied: 0,
    kept: 0,
    classified: 0,
    unclassified: 0,
    removedFiles: 0,
    removedDirs: 0,
    skippedLocalOnly: 0,
    skippedExcluded: 0,
  };
  if (!outDir || !sourceDir || !fs.existsSync(sourceDir)) return empty;

  const now = opts.now ?? Date.now();
  const envDays = Number(process.env.PARTITA_WECHAT_SYNC_DAYS);
  const keepDays = Math.max(1, Math.min(365, Math.round(
    opts.keepDays ?? (Number.isFinite(envDays) && envDays > 0 ? envDays : DEFAULT_WECHAT_SYNC_DAYS),
  )));
  const cutoffMs = now - keepDays * 86_400_000;

  let observedItems: readonly ObservedItem[] = opts.observedItems ?? [];
  if (!opts.observedItems && observedReady()) {
    try { observedItems = listObserved({ channel: "chat", limit: 8000 }); } catch { observedItems = []; }
  }
  const index = buildFileChatIndex(observedItems);
  const backupRoot = opts.backupRoot !== undefined
    ? opts.backupRoot
    : (opts.observedItems ? null : detectBackupRoot());
  if (backupRoot) {
    mergeFileChatMetas(index, readBackupFileMetas(backupRoot, cutoffMs));
  }
  const { files, skippedExcluded } = collectRecentSourceFiles(sourceDir, cutoffMs);

  fs.mkdirSync(outDir, { recursive: true });

  const desiredPaths = new Set<string>();
  const res: SyncWechatViewResult = {
    ...empty,
    enabled: true,
    sourceDir,
    outDir,
    skippedExcluded,
  };

  for (const f of files) {
    const meta = matchChatFileMeta(f.fileName, f.st.mtimeMs, index);
    if (meta?.localOnly) {
      res.skippedLocalOnly++;
      continue;
    }
    const chatDir = meta ? sanitizePathSegment(meta.chatName, "未归类") : "未归类";
    const dateKey = appDayKey(meta && meta.atMs > 0 && Math.abs(meta.atMs - f.st.mtimeMs) < 14 * 86_400_000 ? meta.atMs : f.st.mtimeMs);
    const safeName = sanitizePathSegment(f.fileName, "文件");
    const targetDir = path.join(outDir, chatDir, dateKey);
    const destPath = path.join(targetDir, safeName);
    const normKey = destPath.toLowerCase();
    if (desiredPaths.has(normKey)) continue;
    desiredPaths.add(normKey);

    if (chatDir === "未归类") res.unclassified++;
    else res.classified++;

    let alreadyOk = false;
    try {
      const dstSt = fs.statSync(destPath);
      if (
        (dstSt.dev === f.st.dev && dstSt.ino === f.st.ino && f.st.ino !== 0)
        || (dstSt.size === f.st.size && Math.abs(dstSt.mtimeMs - f.st.mtimeMs) < 2000)
      ) {
        alreadyOk = true;
      }
    } catch {  }

    if (alreadyOk) {
      res.kept++;
      continue;
    }

    fs.mkdirSync(targetDir, { recursive: true });
    try { fs.rmSync(destPath, { force: true }); } catch {  }
    try {
      fs.linkSync(f.srcPath, destPath);
      res.linked++;
    } catch {
      try {
        fs.copyFileSync(f.srcPath, destPath);
        res.copied++;
      } catch {  }
    }
  }

  function prune(dir: string, isRoot: boolean): boolean {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return false; }
    let remaining = 0;
    for (const e of entries) {
      if (isRoot && PROTECTED_ROOT_NAMES.has(e.name)) { remaining++; continue; }
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        const emptyChild = prune(full, false);
        if (emptyChild) {
          try { fs.rmSync(full, { recursive: true, force: true }); res.removedDirs++; continue; } catch {  }
        }
        remaining++;
        continue;
      }
      if (!desiredPaths.has(full.toLowerCase())) {
        try { fs.rmSync(full, { force: true }); res.removedFiles++; continue; } catch {  }
      }
      remaining++;
    }
    return !isRoot && remaining === 0;
  }
  prune(outDir, true);

  return res;
}

let pendingTimer: NodeJS.Timeout | null = null;
export function scheduleWechatSyncView(delayMs = 5_000): void {
  if (privacyOn()) return;
  if (!resolveWechatSyncOutDir()) return;
  if (pendingTimer) clearTimeout(pendingTimer);
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    if (privacyOn()) return;
    try {
      const r = syncWechatFileView();
      if (r.enabled && (r.linked || r.copied || r.removedFiles)) {
        console.log(
          `[微信收件视图] 已同步：新增硬链 ${r.linked} / 复制 ${r.copied} / 保留 ${r.kept} / 清理旧档 ${r.removedFiles}（归入对话 ${r.classified}，未归类 ${r.unclassified}）`,
        );
      }
    } catch (e) {
      console.warn("[微信收件视图] 整理失败（不影响主流程）：", e instanceof Error ? e.message : e);
    }
  }, delayMs);
  pendingTimer.unref();
}
