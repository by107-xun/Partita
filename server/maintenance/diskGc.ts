import fs from "node:fs";
import path from "node:path";
import { pruneDshSessions } from "../dshAcp";
import { pruneOldUnlinkedObserved } from "../observed/store";
import { dataPath } from "../paths";
import { pruneOldGuestUtterances } from "../people";
import { pruneOldPhoneRecordings, pruneOrphanPhoneTranscriptsAsync, retryStrandedPhoneAudioDrops } from "../recordings";
import { pruneOldScreenTime } from "../screentime";
import { checkpointAllSqliteDbs } from "../system/selfHeal";
import { pruneWorklog } from "../worklog";
import { scheduleWechatSyncView } from "../wechat/syncView";

export const DISK_GC_DEFAULTS = {
  ambientFramesKeepMs: 7 * 86_400_000,
  wechatFilesKeepMs: 14 * 86_400_000,
  logsKeepMs: 14 * 86_400_000,
  phoneRecordingsKeepMs: 30 * 86_400_000,
  phoneAudioStrandedKeepMs: 7 * 86_400_000,
  workbenchOutboxKeepMs: 30 * 86_400_000,
  momentsTmpKeepMs: 3600_000,
  backupsKeepCount: 5,
  memoryBackupsKeepCount: 8,
  shadowLogMaxBytes: 5 * 1024 * 1024,
} as const;

export interface PruneDirResult {
  removedFiles: number;
  removedDirs: number;
  freedBytes: number;
}

export function pruneDirByAge(
  rootDir: string,
  keepMs: number,
  opts: { now?: number; recursive?: boolean; keepNames?: ReadonlySet<string>; removeEmptySubdirs?: boolean } = {},
): PruneDirResult {
  const now = opts.now ?? Date.now();
  const recursive = opts.recursive ?? true;
  const keepNames = opts.keepNames ?? new Set<string>();
  const removeEmptySubdirs = opts.removeEmptySubdirs ?? true;
  const res: PruneDirResult = { removedFiles: 0, removedDirs: 0, freedBytes: 0 };
  if (!rootDir || !fs.existsSync(rootDir)) return res;

  function walk(dir: string, isRoot: boolean): boolean {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return false; }
    let remaining = 0;
    for (const e of entries) {
      if (keepNames.has(e.name)) { remaining++; continue; }
      const full = path.join(dir, e.name);
      let st: fs.Stats;
      try { st = fs.lstatSync(full); } catch { continue; }
      if (st.isSymbolicLink()) { remaining++; continue; }
      if (st.isDirectory()) {
        if (recursive) {
          const empty = walk(full, false);
          if (empty && removeEmptySubdirs && now - st.mtimeMs > keepMs) {
            try { fs.rmSync(full, { recursive: true, force: true }); res.removedDirs++; continue; } catch {  }
          }
          remaining++;
        } else if (now - st.mtimeMs > keepMs) {
          try { fs.rmSync(full, { recursive: true, force: true }); res.removedDirs++; continue; } catch { remaining++; }
        } else {
          remaining++;
        }
        continue;
      }
      if (now - st.mtimeMs > keepMs) {
        try {
          fs.rmSync(full, { force: true });
          res.removedFiles++;
          res.freedBytes += st.size || 0;
        } catch { remaining++; }
      } else {
        remaining++;
      }
    }
    return !isRoot && remaining === 0;
  }

  walk(rootDir, true);
  return res;
}

export function pruneKeepNewest(
  rootDir: string,
  keepCount: number,
  opts: { match?: RegExp } = {},
): PruneDirResult {
  const res: PruneDirResult = { removedFiles: 0, removedDirs: 0, freedBytes: 0 };
  if (!rootDir || !fs.existsSync(rootDir)) return res;
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(rootDir, { withFileTypes: true }); } catch { return res; }
  const items: Array<{ name: string; full: string; isDir: boolean; mtimeMs: number; size: number }> = [];
  for (const e of entries) {
    if (opts.match && !opts.match.test(e.name)) continue;
    const full = path.join(rootDir, e.name);
    try {
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) continue;
      items.push({ name: e.name, full, isDir: st.isDirectory(), mtimeMs: st.mtimeMs, size: st.size || 0 });
    } catch {  }
  }
  items.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const old of items.slice(Math.max(1, keepCount))) {
    try {
      fs.rmSync(old.full, { recursive: old.isDir, force: true });
      if (old.isDir) res.removedDirs++;
      else { res.removedFiles++; res.freedBytes += old.size; }
    } catch {  }
  }
  return res;
}

export function pruneChromiumProfileCaches(profileDirs: readonly string[]): PruneDirResult {
  const res: PruneDirResult = { removedFiles: 0, removedDirs: 0, freedBytes: 0 };
  const CACHE_SUBDIRS = [
    ["Default", "Cache"],
    ["Default", "Code Cache"],
    ["Default", "GPUCache"],
    ["Default", "DawnGraphiteCache"],
    ["Default", "DawnWebGPUCache"],
    ["Default", "Service Worker", "CacheStorage"],
    ["GrShaderCache"],
    ["ShaderCache"],
    ["GraphiteDawnCache"],
  ];
  for (const root of profileDirs) {
    if (!root || !fs.existsSync(root)) continue;
    for (const segs of CACHE_SUBDIRS) {
      const target = path.join(root, ...segs);
      if (!fs.existsSync(target)) continue;
      const sub = pruneDirByAge(target, 24 * 3600_000, { recursive: true, removeEmptySubdirs: false });
      res.removedFiles += sub.removedFiles;
      res.removedDirs += sub.removedDirs;
      res.freedBytes += sub.freedBytes;
    }
  }
  return res;
}

function pruneOrphanScanBatches(now: number): PruneDirResult {
  const res: PruneDirResult = { removedFiles: 0, removedDirs: 0, freedBytes: 0 };
  const root = dataPath("scan-batches");
  if (!fs.existsSync(root)) return res;
  const keepIds = new Set<string>();
  try {
    const idx = JSON.parse(fs.readFileSync(path.join(root, "batches.json"), "utf8")) as { batches?: Array<{ batchId?: string }> };
    for (const b of idx?.batches ?? []) if (b?.batchId) keepIds.add(String(b.batchId));
  } catch {  }
  try {
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      if (!e.isDirectory() || keepIds.has(e.name)) continue;
      const full = path.join(root, e.name);
      try {
        const st = fs.lstatSync(full);
        if (now - st.mtimeMs > 24 * 3600_000) {
          fs.rmSync(full, { recursive: true, force: true });
          res.removedDirs++;
        }
      } catch {  }
    }
  } catch {  }
  return res;
}

function pruneOrphanItemThumbs(now: number): PruneDirResult {
  const res: PruneDirResult = { removedFiles: 0, removedDirs: 0, freedBytes: 0 };
  const thumbDir = dataPath("item-thumbs");
  if (!fs.existsSync(thumbDir)) return res;
  const keep = new Set<string>();
  try {
    const raw = JSON.parse(fs.readFileSync(dataPath("item-locations.json"), "utf8")) as { items?: Array<{ thumbFile?: string }> };
    for (const it of raw?.items ?? []) if (it?.thumbFile) keep.add(String(it.thumbFile));
  } catch {  }
  try {
    for (const e of fs.readdirSync(thumbDir, { withFileTypes: true })) {
      if (!e.isFile() || keep.has(e.name)) continue;
      const full = path.join(thumbDir, e.name);
      try {
        const st = fs.lstatSync(full);
        if (now - st.mtimeMs > 24 * 3600_000) {
          fs.rmSync(full, { force: true });
          res.removedFiles++;
          res.freedBytes += st.size || 0;
        }
      } catch {  }
    }
  } catch {  }
  return res;
}

function rotateLargeJsonl(filePath: string, maxBytes: number, keepBytes = 512 * 1024): number {
  try {
    if (!fs.existsSync(filePath)) return 0;
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size <= maxBytes) return 0;
    const len = Math.min(st.size, keepBytes);
    const fd = fs.openSync(filePath, "r");
    let tail = "";
    try {
      const buf = Buffer.allocUnsafe(len);
      const n = fs.readSync(fd, buf, 0, len, st.size - len);
      tail = buf.subarray(0, n).toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
    const firstNl = tail.indexOf("\n");
    const clean = firstNl >= 0 ? tail.slice(firstNl + 1) : tail;
    fs.writeFileSync(`${filePath}.tmp`, clean, "utf8");
    try { fs.renameSync(`${filePath}.tmp`, filePath); }
    catch { fs.copyFileSync(`${filePath}.tmp`, filePath); try { fs.rmSync(`${filePath}.tmp`, { force: true }); } catch {  } }
    return st.size - Buffer.byteLength(clean, "utf8");
  } catch {
    return 0;
  }
}

export interface DiskGcSummary {
  ambientFrames: PruneDirResult;
  wechatFiles: PruneDirResult;
  logs: PruneDirResult;
  phoneRecordings: number;
  strandedAudioFreed: number;
  dshSessions: number;
  dbRowsPruned: number;
  extraFreedBytes: number;
}

export function runDiskGcOnce(now = Date.now()): DiskGcSummary {
  const ambientFrames = pruneDirByAge(dataPath("ambient-frames"), DISK_GC_DEFAULTS.ambientFramesKeepMs, { now });
  const wechatFiles = pruneDirByAge(dataPath("wechat-files"), DISK_GC_DEFAULTS.wechatFilesKeepMs, { now });
  const logs = pruneDirByAge(dataPath("logs"), DISK_GC_DEFAULTS.logsKeepMs, { now, recursive: false });
  const strandedAudioFreed = retryStrandedPhoneAudioDrops(DISK_GC_DEFAULTS.phoneAudioStrandedKeepMs, now);
  const phoneRecordings = pruneOldPhoneRecordings(DISK_GC_DEFAULTS.phoneRecordingsKeepMs, now);
  const dshSessions = pruneDshSessions(now);

  const momentsTmp = pruneDirByAge(dataPath("wechat-moments"), DISK_GC_DEFAULTS.momentsTmpKeepMs, {
    now,
    recursive: false,
    keepNames: new Set(["sns.db", "sns.db-wal", "sns.db-shm", "index.json", "last-run.json"]),
  });
  const workbenchOutbox = pruneDirByAge(dataPath("wechat-workbench-outbox"), DISK_GC_DEFAULTS.workbenchOutboxKeepMs, { now });
  const oldBackups = pruneKeepNewest(dataPath("backups"), DISK_GC_DEFAULTS.backupsKeepCount);
  const oldMemBackups = pruneKeepNewest(dataPath("memory-backups"), DISK_GC_DEFAULTS.memoryBackupsKeepCount);
  const orphanScans = pruneOrphanScanBatches(now);
  const orphanThumbs = pruneOrphanItemThumbs(now);
  const browserCaches = pruneChromiumProfileCaches([
    dataPath(".dsh", "browser-profile"),
    dataPath("desk-browser-profile"),
  ]);
  const rotatedShadowBytes = rotateLargeJsonl(dataPath("ticket-route-shadow.jsonl"), DISK_GC_DEFAULTS.shadowLogMaxBytes);

  let dbRowsPruned = 0;
  try { dbRowsPruned += pruneWorklog(); } catch {  }
  try { dbRowsPruned += pruneOldScreenTime(365, now); } catch {  }
  try { dbRowsPruned += pruneOldGuestUtterances(180, now); } catch {  }
  try { dbRowsPruned += pruneOldUnlinkedObserved(180, now, 500); } catch {  }
  try { checkpointAllSqliteDbs("TRUNCATE"); } catch {  }

  scheduleWechatSyncView(1_000);

  const extraFreedBytes =
    momentsTmp.freedBytes + workbenchOutbox.freedBytes + oldBackups.freedBytes
    + oldMemBackups.freedBytes + orphanThumbs.freedBytes + browserCaches.freedBytes + rotatedShadowBytes;
  const totalFiles =
    ambientFrames.removedFiles + wechatFiles.removedFiles + logs.removedFiles
    + momentsTmp.removedFiles + workbenchOutbox.removedFiles + oldBackups.removedFiles
    + oldMemBackups.removedFiles + orphanThumbs.removedFiles + browserCaches.removedFiles + strandedAudioFreed;
  const totalDirs =
    ambientFrames.removedDirs + wechatFiles.removedDirs + logs.removedDirs
    + oldBackups.removedDirs + oldMemBackups.removedDirs + orphanScans.removedDirs + browserCaches.removedDirs;
  const freedMb = ((ambientFrames.freedBytes + wechatFiles.freedBytes + logs.freedBytes + extraFreedBytes) / 1024 / 1024).toFixed(1);
  if (totalFiles || totalDirs || phoneRecordings || dshSessions || dbRowsPruned || rotatedShadowBytes) {
    console.log(
      `[磁盘GC] 本轮回收：文件 ${totalFiles}（约 ${freedMb} MB）、目录 ${totalDirs}、旧随身听 ${phoneRecordings} 条、库陈旧记录 ${dbRowsPruned} 行、dsh 旧缓存 ${dshSessions} 项`,
    );
  }
  return { ambientFrames, wechatFiles, logs, phoneRecordings, strandedAudioFreed, dshSessions, dbRowsPruned, extraFreedBytes };
}

const yieldTick = () => new Promise<void>((r) => setImmediate(r));

export async function runDiskGcAsync(now = Date.now()): Promise<DiskGcSummary> {
  const ambientFrames = pruneDirByAge(dataPath("ambient-frames"), DISK_GC_DEFAULTS.ambientFramesKeepMs, { now });
  await yieldTick();
  const wechatFiles = pruneDirByAge(dataPath("wechat-files"), DISK_GC_DEFAULTS.wechatFilesKeepMs, { now });
  await yieldTick();
  const logs = pruneDirByAge(dataPath("logs"), DISK_GC_DEFAULTS.logsKeepMs, { now, recursive: false });
  await yieldTick();
  const strandedAudioFreed = retryStrandedPhoneAudioDrops(DISK_GC_DEFAULTS.phoneAudioStrandedKeepMs, now);
  await yieldTick();
  const phoneRecordings = pruneOldPhoneRecordings(DISK_GC_DEFAULTS.phoneRecordingsKeepMs, now);
  await yieldTick();
  const dshSessions = pruneDshSessions(now);
  await yieldTick();

  const momentsTmp = pruneDirByAge(dataPath("wechat-moments"), DISK_GC_DEFAULTS.momentsTmpKeepMs, {
    now,
    recursive: false,
    keepNames: new Set(["sns.db", "sns.db-wal", "sns.db-shm", "index.json", "last-run.json"]),
  });
  await yieldTick();
  const workbenchOutbox = pruneDirByAge(dataPath("wechat-workbench-outbox"), DISK_GC_DEFAULTS.workbenchOutboxKeepMs, { now });
  const oldBackups = pruneKeepNewest(dataPath("backups"), DISK_GC_DEFAULTS.backupsKeepCount);
  const oldMemBackups = pruneKeepNewest(dataPath("memory-backups"), DISK_GC_DEFAULTS.memoryBackupsKeepCount);
  await yieldTick();
  const orphanScans = pruneOrphanScanBatches(now);
  const orphanThumbs = pruneOrphanItemThumbs(now);
  await yieldTick();
  const browserCaches = pruneChromiumProfileCaches([
    dataPath(".dsh", "browser-profile"),
    dataPath("desk-browser-profile"),
  ]);
  await yieldTick();
  const rotatedShadowBytes = rotateLargeJsonl(dataPath("ticket-route-shadow.jsonl"), DISK_GC_DEFAULTS.shadowLogMaxBytes);
  await yieldTick();

  let dbRowsPruned = 0;
  try { dbRowsPruned += pruneWorklog(); } catch {  }
  await yieldTick();
  try { dbRowsPruned += pruneOldScreenTime(365, now); } catch {  }
  await yieldTick();
  try { dbRowsPruned += pruneOldGuestUtterances(180, now); } catch {  }
  await yieldTick();
  try { dbRowsPruned += pruneOldUnlinkedObserved(180, now, 500); } catch {  }
  await yieldTick();
  try { checkpointAllSqliteDbs("TRUNCATE"); } catch {  }

  scheduleWechatSyncView(1_000);

  const extraFreedBytes =
    momentsTmp.freedBytes + workbenchOutbox.freedBytes + oldBackups.freedBytes
    + oldMemBackups.freedBytes + orphanThumbs.freedBytes + browserCaches.freedBytes + rotatedShadowBytes;
  const totalFiles =
    ambientFrames.removedFiles + wechatFiles.removedFiles + logs.removedFiles
    + momentsTmp.removedFiles + workbenchOutbox.removedFiles + oldBackups.removedFiles
    + oldMemBackups.removedFiles + orphanThumbs.removedFiles + browserCaches.removedFiles + strandedAudioFreed;
  const totalDirs =
    ambientFrames.removedDirs + wechatFiles.removedDirs + logs.removedDirs
    + oldBackups.removedDirs + oldMemBackups.removedDirs + orphanScans.removedDirs + browserCaches.removedDirs;
  const freedMb = ((ambientFrames.freedBytes + wechatFiles.freedBytes + logs.freedBytes + extraFreedBytes) / 1024 / 1024).toFixed(1);
  if (totalFiles || totalDirs || phoneRecordings || dshSessions || dbRowsPruned || rotatedShadowBytes) {
    console.log(
      `[磁盘GC] 本轮回收：文件 ${totalFiles}（约 ${freedMb} MB）、目录 ${totalDirs}、旧随身听 ${phoneRecordings} 条、库陈旧记录 ${dbRowsPruned} 行、dsh 旧缓存 ${dshSessions} 项`,
    );
  }
  return { ambientFrames, wechatFiles, logs, phoneRecordings, strandedAudioFreed, dshSessions, dbRowsPruned, extraFreedBytes };
}

let gcStarted = false;
export function startDiskGc(): void {
  if (gcStarted) return;
  gcStarted = true;
  const runAll = () => {
    void runDiskGcAsync().catch((e) => console.warn("[磁盘GC] 清理异常：", e instanceof Error ? e.message : e));
    void pruneOrphanPhoneTranscriptsAsync(DISK_GC_DEFAULTS.phoneRecordingsKeepMs).catch(() => {});
  };
  const first = setTimeout(runAll, 90_000);
  first.unref();
  const loop = setInterval(runAll, 6 * 3600_000);
  loop.unref();
}
