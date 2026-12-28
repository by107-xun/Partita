import fs from "node:fs";
import path from "node:path";
import { fileIndexDb, refreshFilePaths } from "./fileIndex";
import { gramQuery } from "./fileIndexCore";
import { ownerAliases } from "./ownerAliases";
import { dataDir, resDir } from "./paths";
import { privacyOn } from "./privacy";
import { appDayKey, appHm, appMd } from "./timezone";

export interface ReadyFile {
  path: string; name: string; dir: string; mtime: number; size: number;
  clue: string;
  where: "name" | "folder" | "body";
  final: boolean;
}

export interface FindReadyOptions {
  probeFresh?: boolean;
  desktopDir?: string;
  extraHotDirs?: readonly string[];
  syncIndex?: boolean;
  allowRootForTest?: string;
}

export const FRESH_PROBE_MAX_DIRS = 16;
export const FRESH_PROBE_MAX_ENTRIES = 240;
export const FRESH_PROBE_BUDGET_MS = 35;
const FRESH_PROBE_RECENT_FOLDER_MS = 6 * 3600_000;
const FRESH_PROBE_SKIP_DIR = /^(?:node_modules|\.git|\.venv|__pycache__|中间产物|_中间数据|PDF文本|asr依赖|代码|code|dist|build|cache|temp|tmp|\.partita-tmp|桌宠任务|AppData|xwechat_files|WeChat Files|Tencent Files|pc_wechat_exp)$/i;
const COMPANION_EXTS = new Set(["xlsx", "xls", "docx", "doc", "pptx", "ppt", "pdf", "csv", "zip"]);
const COMPANION_WINDOW_MS = 10 * 60_000;
const GENERIC_CN_2 = new Set([
  "数据", "报告", "汇总", "表格", "文档", "文件", "提取", "分析", "方案", "清单", "记录", "结果",
  "资料", "材料", "整理", "内容", "说明", "总结", "版本", "最终", "草稿", "对比", "对照", "研究",
  "项目", "任务", "问题", "情况", "信息", "时间", "工作", "一下", "这个", "那个", "他们", "我们",
  "你们", "已经", "可以", "需要", "准备", "补充", "修改", "更新", "核对", "交付", "成品", "输出",
]);

export const READY_WINDOW_MS = 14 * 86400_000;
const SCAN_MAX = 60_000;
const FINAL = /最终|终稿|定稿|成品|交付|提交版|发送版|final/i;
const SKIP_PATH = /\\AppData\\|\\桌宠任务(\\|$)|\\\$recycle\.bin|\\node_modules\\|\\\.git(\\|$)/i;
const CHAT_CACHE = /\\(xwechat_files|WeChat Files|Tencent Files|pc_wechat_exp)\\/i;
const PET_NAME = /_转写_/;
const selfRoots = (): string[] => [process.env.PARTITA_PACKAGED === "1" ? path.dirname(resDir()) : path.dirname(path.dirname(resDir())), dataDir()]
  .map((d) => `${path.resolve(d).toLowerCase()}\\`);
const BODY_CN_MIN = 5;
const EXTS = new Set(["docx", "doc", "xlsx", "xls", "pptx", "ppt", "pdf", "wps", "zip", "rar", "7z", "csv", "r", "py", "ipynb", "sas", "do", "m", "sav", "dta", "md", "txt", "png", "jpg", "jpeg"]);
const GENERIC_LATIN = new Set(["ppt", "pptx", "doc", "docx", "xls", "xlsx", "pdf", "word", "excel", "csv", "zip", "txt", "png", "jpg", "jpeg", "the", "and", "new", "copy", "final", "file", "data",
  "m4a", "mp3", "mp4", "wav", "mov", "aac", "flac", "json", "html", "http", "https", "www", "com"]);
const CN_JOINT = /[把和与及的给发后前在要了跟让帮请将再并或、，。；：\s]/;

const LATIN = /[a-z][a-z0-9]{2,}/g;
const CN_MIN = 4;
const CJK_RUN = /[㐀-鿿]{4,}/g;

function compileTopicMatcher(topic: string): (s: string, preLower?: string) => string {
  const t = topic.toLowerCase();
  const tw = new Set((t.match(LATIN) ?? []).filter((w) => !GENERIC_LATIN.has(w)));
  const hasLatin = tw.size > 0;
  const nt = t.replace(/[与及]/g, "和");
  const runs = (nt.match(CJK_RUN) ?? []).map((run) => {
    const grams: string[] = [];
    for (let i = 0; i + CN_MIN <= run.length; i++) grams.push(run.slice(i, i + CN_MIN));
    return { run, grams };
  });
  const hasRuns = runs.length > 0;
  if (!hasLatin && !hasRuns) return () => "";

  return (s: string, preLower?: string): string => {
    const x = preLower ?? s.toLowerCase();
    let latin = "";
    if (hasLatin) {
      const ms = x.match(LATIN);
      if (ms) {
        for (const w of ms) {
          if (tw.has(w) && w.length > latin.length) latin = w;
        }
      }
    }
    let cn = "";
    if (hasRuns) {
      const nx = x.includes("与") || x.includes("及") ? x.replace(/[与及]/g, "和") : x;
      for (const { run, grams } of runs) {
        if (run.length <= cn.length) continue;
        for (let i = 0; i < grams.length; i++) {
          if (run.length - i <= cn.length) break;
          if (nx.indexOf(grams[i]) < 0) continue;
          const minLen = Math.max(CN_MIN, cn.length + 1);
          for (let j = run.length; j - i >= minLen; j--) {
            const pos = nx.indexOf(run.slice(i, j));
            if (pos >= 0) {
              cn = s.slice(pos, pos + (j - i));
              break;
            }
          }
        }
      }
    }
    return cn.length >= latin.length ? cn : latin;
  };
}

export function sharedClue(topic: string, s: string): string {
  return compileTopicMatcher(topic)(s);
}

function ownerNames(): string[] {
  try { return ownerAliases().flatMap((a) => [a.alias, a.to ?? ""]).filter((x) => x.trim().length >= 2); } catch { return []; }
}

export function withoutNames(topic: string, names: readonly string[]): string {
  return [...names].sort((a, b) => b.length - a.length).reduce((t, n) => t.split(n).join(" "), topic);
}

export function bodyTokens(topic: string): string[] {
  const t = topic.toLowerCase();
  const latin = (t.match(LATIN) ?? []).filter((w) => !GENERIC_LATIN.has(w));
  const cn = (t.match(/[㐀-鿿]+/g) ?? []).flatMap((run) => run.split(CN_JOINT)).filter((w) => w.length >= 3);
  return [...new Set([...latin, ...cn])].sort((a, b) => b.length - a.length).slice(0, 6);
}

export function dirTail(dir: string, n = 3): string {
  return dir.split(/[\\/]+/).filter(Boolean).slice(-n).join("\\");
}

const SLIDE_TOPIC = /ppt|汇报|演示|答辩|课件|幻灯片/i;
const SLIDE_EXT = /\.pptx?$/i;

export function rankReady(files: readonly ReadyFile[], askAt: number, topic = ""): ReadyFile[] {
  const at = { name: 0, folder: 1, body: 2 } as const;
  const wantSlide = SLIDE_TOPIC.test(topic);
  return [...files].sort((a, b) => Number(looksDone(b, askAt, topic)) - Number(looksDone(a, askAt, topic))
    || Number(b.final) - Number(a.final)
    || Number(b.mtime >= askAt) - Number(a.mtime >= askAt)
    || b.clue.length - a.clue.length
    || at[a.where] - at[b.where]
    || (wantSlide ? Number(SLIDE_EXT.test(b.name)) - Number(SLIDE_EXT.test(a.name)) : 0)
    || b.mtime - a.mtime);
}

function companionSubjectToken(topic: string, stem: string): string {
  const cleanStem = stem.replace(/[与及]/g, "和");
  const runs = topic.replace(/[与及]/g, "和").match(/[㐀-鿿]+/g) ?? [];
  const segs = runs.flatMap((r) => r.split(CN_JOINT)).filter((w) => w.length >= 2);
  let best = "";
  for (const seg of segs) {
    for (let i = 0; i + 2 <= seg.length; i++) {
      for (let len = Math.min(6, seg.length - i); len >= 2; len--) {
        if (len <= best.length) break;
        const sub = seg.slice(i, i + len);
        if (GENERIC_CN_2.has(sub)) continue;
        if (cleanStem.includes(sub)) { best = sub; break; }
      }
    }
  }
  return best;
}

function isShallowRoot(dir: string): boolean {
  const segs = path.resolve(dir).split(/[\\/]+/).filter(Boolean);
  if (segs.length <= 3) return true;
  const tail = segs[segs.length - 1].toLowerCase();
  return segs.length === 4 && (tail === "desktop" || tail === "documents" || tail === "downloads");
}

function normalizeRootPrefix(root?: string): string {
  return root ? `${path.resolve(root).toLowerCase()}\\` : "";
}

function isSkippedDirPath(dirWithSlash: string, self: readonly string[], allowRootLower: string): boolean {
  const lower = dirWithSlash.toLowerCase();
  if (allowRootLower && lower.startsWith(allowRootLower)) {
    return /\\桌宠任务(\\|$)|\\\$recycle\.bin|\\node_modules\\|\\\.git(\\|$)/i.test(dirWithSlash) || CHAT_CACHE.test(dirWithSlash);
  }
  return SKIP_PATH.test(dirWithSlash) || CHAT_CACHE.test(dirWithSlash) || self.some((s) => lower.startsWith(s));
}

export interface FreshProbeStats {
  dirsVisited: number;
  entriesChecked: number;
  elapsedMs: number;
  capped: boolean;
}

export function probeFreshReadyFiles(
  topic: string,
  askAt: number,
  now: number,
  seeds: readonly { dir: string; maxDepth: number }[],
  knownPathsLower: ReadonlySet<string>,
  limits?: { maxDirs?: number; maxEntries?: number; budgetMs?: number; allowRootForTest?: string },
): { files: ReadyFile[]; stats: FreshProbeStats } {
  const maxDirs = limits?.maxDirs ?? FRESH_PROBE_MAX_DIRS;
  const maxEntries = limits?.maxEntries ?? FRESH_PROBE_MAX_ENTRIES;
  const budgetMs = limits?.budgetMs ?? FRESH_PROBE_BUDGET_MS;
  const allowRootLower = normalizeRootPrefix(limits?.allowRootForTest);
  const t0 = Date.now();
  const deadline = t0 + budgetMs;
  const self = selfRoots();

  const seenDir = new Set<string>();
  const queue: { dir: string; maxDepth: number }[] = [];
  const pushDir = (rawDir: string, maxDepth: number) => {
    const clean = rawDir.trim();
    if (!clean) return;
    const norm = path.resolve(clean);
    const key = norm.toLowerCase();
    if (seenDir.has(key)) return;
    const withSlash = `${norm}\\`;
    if (isSkippedDirPath(withSlash, self, allowRootLower)) return;
    if (FRESH_PROBE_SKIP_DIR.test(path.basename(norm))) return;
    seenDir.add(key);
    queue.push({ dir: norm, maxDepth });
  };
  for (const s of seeds) pushDir(s.dir, s.maxDepth);

  let dirsVisited = 0;
  let entriesChecked = 0;
  let capped = false;
  const found: ReadyFile[] = [];

  while (queue.length) {
    if (dirsVisited >= maxDirs || entriesChecked >= maxEntries || Date.now() >= deadline) {
      capped = true;
      break;
    }
    const cur = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    dirsVisited++;

    type LocalFile = { full: string; name: string; stem: string; ext: string; size: number; mtime: number; matched: boolean };
    const localFiles: LocalFile[] = [];
    const strictAnchors: { clue: string; mtime: number }[] = [];
    const childDirs: { full: string; mtime: number; prio: number }[] = [];

    for (const ent of entries) {
      entriesChecked++;
      if (entriesChecked > maxEntries || Date.now() >= deadline) {
        capped = true;
        break;
      }
      const name = ent.name;
      if (ent.isDirectory()) {
        if (cur.maxDepth > 0 && !FRESH_PROBE_SKIP_DIR.test(name)) {
          const sub = path.join(cur.dir, name);
          try {
            const st = fs.statSync(sub);
            if (st.mtimeMs >= askAt - READY_WINDOW_MS) {
              const prio = FINAL.test(name) || /output|输出|结果|产物/i.test(name) ? 1 : 0;
              childDirs.push({ full: sub, mtime: st.mtimeMs, prio });
            }
          } catch {  }
        }
        continue;
      }
      if (!ent.isFile() || PET_NAME.test(name)) continue;
      const ext = path.extname(name).slice(1).toLowerCase();
      if (!EXTS.has(ext)) continue;
      const full = path.join(cur.dir, name);
      if (knownPathsLower.has(full.toLowerCase())) continue;

      let st: fs.Stats;
      try { st = fs.statSync(full); } catch { continue; }
      const mtime = st.mtimeMs;
      if (mtime < askAt - READY_WINDOW_MS || mtime > now + 60_000) continue;

      const stem = name.replace(/\.[^.]+$/, "");
      const nameClue = sharedClue(topic, stem);
      const folderClue = nameClue ? "" : sharedClue(topic, dirTail(cur.dir));
      const clue = nameClue || folderClue;
      if (clue) {
        const rf: ReadyFile = {
          path: full, name, dir: cur.dir, mtime, size: st.size, clue,
          where: nameClue ? "name" : "folder",
          final: FINAL.test(dirTail(cur.dir)) || FINAL.test(name),
        };
        found.push(rf);
        if (mtime >= askAt) strictAnchors.push({ clue, mtime });
        localFiles.push({ full, name, stem, ext, size: st.size, mtime, matched: true });
      } else {
        localFiles.push({ full, name, stem, ext, size: st.size, mtime, matched: false });
      }
    }

    if (strictAnchors.length) {
      for (const lf of localFiles) {
        if (lf.matched || !COMPANION_EXTS.has(lf.ext)) continue;
        const near = strictAnchors.find((a) => Math.abs(lf.mtime - a.mtime) <= COMPANION_WINDOW_MS);
        if (!near) continue;
        const tok = companionSubjectToken(topic, lf.stem);
        if (!tok) continue;
        found.push({
          path: lf.full, name: lf.name, dir: cur.dir, mtime: lf.mtime, size: lf.size,
          clue: `${near.clue}+${tok}`,
          where: "name",
          final: FINAL.test(dirTail(cur.dir)) || FINAL.test(lf.name),
        });
      }
    }

    if (cur.maxDepth > 0 && childDirs.length && !capped) {
      childDirs.sort((a, b) => b.prio - a.prio || b.mtime - a.mtime);
      for (const cd of childDirs.slice(0, 6)) {
        if (dirsVisited + queue.length >= maxDirs) break;
        pushDir(cd.full, cur.maxDepth - 1);
      }
    }
  }

  return {
    files: found,
    stats: { dirsVisited, entriesChecked, elapsedMs: Date.now() - t0, capped },
  };
}

type CachedRow = {
  id: number;
  name: string;
  stem: string;
  stemLower: string;
  ext: string;
  size: number;
  mtime: number;
  dir: string;
  tail: string;
  tailLower: string;
};
const ROW_CACHE_TTL_MS = 15_000;
let rowCache: {
  dbRef: unknown;
  minMtime: number;
  maxMtime: number;
  allowRoot: string;
  at: number;
  rows: CachedRow[];
} | null = null;
let ownerNamesCache: { at: number; names: string[] } | null = null;

function cachedOwnerNames(now: number): string[] {
  if (ownerNamesCache && now - ownerNamesCache.at < ROW_CACHE_TTL_MS) return ownerNamesCache.names;
  const names = ownerNames();
  ownerNamesCache = { at: now, names };
  return names;
}

function loadCandidateRows(
  db: NonNullable<ReturnType<typeof fileIndexDb>>,
  minMtime: number,
  maxMtime: number,
  now: number,
  allowRootLower: string,
): CachedRow[] {
  if (
    !allowRootLower
    && rowCache
    && rowCache.dbRef === db
    && now - rowCache.at < ROW_CACHE_TTL_MS
    && rowCache.minMtime <= minMtime
    && rowCache.maxMtime >= maxMtime
  ) {
    return rowCache.rows.filter((r) => r.mtime >= minMtime && r.mtime <= maxMtime);
  }
  type RawRow = { id: number; name: string; ext: string; size: number; mtime: number; dir: string };
  const queryMin = allowRootLower ? minMtime : Math.min(minMtime, now - 45 * 86400_000);
  const queryMax = Math.max(maxMtime, now + 60_000);
  let raw: RawRow[];
  try {
    raw = db.prepare(`SELECT f.id, f.name, f.ext, f.size, f.mtime, fo.path dir FROM files f INDEXED BY idx_files_mtime JOIN folders fo ON fo.id = f.folder_id
      WHERE f.mtime >= ? AND f.mtime <= ? AND fo.owner NOT IN ('app', 'not', 'dsh') AND fo.root != '干活时改过' ORDER BY f.mtime DESC LIMIT ?`)
      .all(queryMin, queryMax, SCAN_MAX) as RawRow[];
  } catch { return []; }
  const self = selfRoots();
  const filtered: CachedRow[] = [];
  for (const r of raw) {
    if (!EXTS.has(r.ext) || PET_NAME.test(r.name)) continue;
    const d = `${r.dir}\\`;
    if (isSkippedDirPath(d, self, allowRootLower)) continue;
    const stem = r.name.replace(/\.[^.]+$/, "");
    const tail = dirTail(r.dir);
    filtered.push({
      ...r,
      stem,
      stemLower: stem.toLowerCase(),
      tail,
      tailLower: tail.toLowerCase(),
    });
  }
  if (!allowRootLower) {
    rowCache = { dbRef: db, minMtime: queryMin, maxMtime: queryMax, allowRoot: allowRootLower, at: now, rows: filtered };
  }
  return filtered.filter((r) => r.mtime >= minMtime && r.mtime <= maxMtime);
}

export function findReadyFiles(
  rawTopic: string,
  askAt: number,
  now = Date.now(),
  limit = 3,
  opts?: FindReadyOptions,
): ReadyFile[] {
  const db = fileIndexDb();
  const topic = withoutNames(rawTopic, cachedOwnerNames(now));
  if (!db || privacyOn() || !topic.trim()) return [];
  const allowRootLower = normalizeRootPrefix(opts?.allowRootForTest);
  const rows = loadCandidateRows(db, askAt - READY_WINDOW_MS, now + 60_000, now, allowRootLower);
  const out = new Map<number, ReadyFile>();
  const put = (r: CachedRow, clue: string, where: ReadyFile["where"]) => {
    if (!clue || out.has(r.id)) return;
    out.set(r.id, { path: `${r.dir}\\${r.name}`, name: r.name, dir: r.dir, mtime: r.mtime, size: r.size, clue, where, final: FINAL.test(r.tail) || FINAL.test(r.name) });
  };
  const matchTopic = compileTopicMatcher(topic);
  for (const r of rows) {
    const nameClue = matchTopic(r.stem, r.stemLower);
    if (nameClue) { put(r, nameClue, "name"); continue; }
    put(r, matchTopic(r.tail, r.tailLower), "folder");
  }
  const recent = new Map(rows.map((r) => [r.id, r]));
  for (const tok of bodyTokens(topic).filter((t) => !/[㐀-鿿]/.test(t) || t.length >= BODY_CN_MIN)) {
    const q = gramQuery(tok);
    if (!q) continue;
    try {
      for (const { id } of db.prepare("SELECT rowid id FROM body_grams WHERE body_grams MATCH ? LIMIT 2000").all(q) as { id: number }[]) {
        const r = recent.get(id);
        if (r) put(r, tok, "body");
      }
    } catch {  }
  }

  const allMatches: ReadyFile[] = [...out.values()];
  if (opts?.probeFresh) {
    const knownPathsLower = new Set(allMatches.map((f) => path.resolve(f.path).toLowerCase()));
    const seeds: { dir: string; maxDepth: number }[] = [];
    for (const hit of allMatches.slice(0, 4)) {
      seeds.push({ dir: hit.dir, maxDepth: 0 });
      const p1 = path.dirname(hit.dir);
      if (p1 && p1 !== hit.dir && !isShallowRoot(p1)) {
        seeds.push({ dir: p1, maxDepth: 1 });
        const p2 = path.dirname(p1);
        if (p2 && p2 !== p1 && !isShallowRoot(p2)) seeds.push({ dir: p2, maxDepth: 2 });
      }
    }
    const recentDirs = new Set<string>();
    for (const r of rows) {
      if (r.mtime < now - FRESH_PROBE_RECENT_FOLDER_MS) break;
      const dl = r.dir.toLowerCase();
      if (recentDirs.has(dl)) continue;
      recentDirs.add(dl);
      seeds.push({ dir: r.dir, maxDepth: 1 });
      if (recentDirs.size >= 3) break;
    }
    const desk = opts.desktopDir !== undefined ? opts.desktopDir : (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, "Desktop") : "");
    if (desk && fs.existsSync(desk)) seeds.push({ dir: desk, maxDepth: 1 });
    for (const d of opts.extraHotDirs ?? []) seeds.push({ dir: d, maxDepth: 2 });

    const { files: freshHits, stats } = probeFreshReadyFiles(topic, askAt, now, seeds, knownPathsLower, {
      allowRootForTest: opts.allowRootForTest,
    });
    if (freshHits.length) {
      allMatches.push(...freshHits);
      console.log(`[任务找文件·热刷] ${stats.elapsedMs}ms 扫 ${stats.dirsVisited} 个热点目录(${stats.entriesChecked} 项)，补找到 ${freshHits.length} 份未入索引的新文件`);
      if (opts.syncIndex !== false) {
        try { refreshFilePaths(freshHits.slice(0, 5).map((f) => f.path)); rowCache = null; } catch {  }
      }
    }
  }

  const seen = new Set<string>();
  return rankReady(allMatches, askAt, topic).filter((f) => { const k = `${f.name.toLowerCase()}|${f.size}`; return !seen.has(k) && !!seen.add(k); }).slice(0, limit);
}

const when = (ms: number, now: number): string => {
  const hm = appHm(ms);
  return appDayKey(ms) === appDayKey(now) ? `今天 ${hm}` : `${appMd(ms)} ${hm}`;
};

export function readyLine(f: ReadyFile, now = Date.now()): string {
  return `「${dirTail(f.dir)}」里的「${f.name}」（${when(f.mtime, now)}改的）`;
}

export function readyBrief(files: readonly ReadyFile[], now = Date.now()): string[] {
  const why = { name: "名字里有", folder: "文件夹名里有", body: "正文里有" } as const;
  return files.map((f) => `- ${f.path}\n  ${when(f.mtime, now)}改的${f.final ? "，在「最终 / 终稿」那种地方" : ""}；${why[f.where]}「${f.clue}」`);
}

const EDIT_TASK = /改|加|补|添|修订|调整|更新|完善|润色|增加|重做|重跑|重新|再试|再尝试|再做|再跑|另做|新做|换用|换成/;

export function looksDone(f: ReadyFile, askAt: number, todo: string): boolean {
  return f.mtime >= askAt || (f.final && !EDIT_TASK.test(todo));
}
