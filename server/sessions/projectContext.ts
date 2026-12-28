import path from "node:path";
import { fileIndexDb } from "../fileIndex";
import { dataDir, resDir } from "../paths";
import { privacyOn } from "../privacy";
import { dirTail } from "../readyFiles";
import { cjkBigrams } from "../screenrec/logic";
import { joinSpacedAscii } from "./logic";

export interface ProjectFolderHint {
  dir: string;
  tail: string;
  files: string[];
  mtime: number;
  clues: string[];
}

export interface FolderCandidate {
  dir: string;
  mtime: number;
  fileCount: number;
  files: { name: string; mtime: number }[];
}

export const PROJECT_LOOKBACK_MS = 14 * 86_400_000;
export const MAX_PROJECT_FOLDERS = 2;
export const MAX_FILES_PER_FOLDER = 5;
export const MAX_PROJECT_BLOCK_CHARS = 380;

const SKIP_PATH = /\\AppData\\|\\桌宠任务(\\|$)|\\\$recycle\.bin|\\node_modules\\|\\\.git(\\|$)|\\backup\\|\\server\\(logs|screenrec-data|recordings|wechat-)/i;
const CHAT_CACHE = /\\(xwechat_files|WeChat Files|Tencent Files|pc_wechat_exp)\\/i;
const PET_NAME = /_转写_/;
const DOC_EXTS = new Set(["docx", "doc", "xlsx", "xls", "xlsm", "pptx", "ppt", "pdf", "wps", "csv", "md", "txt", "r", "py", "ipynb", "zip"]);
const STOP_CN = new Set([
  "我们", "你们", "他们", "这个", "那个", "什么", "就是", "然后", "可以", "需要", "已经", "现在", "今天", "明天", "一下", "一个", "一些",
  "文件", "文档", "资料", "材料", "数据", "工作", "内容", "问题", "结果", "情况", "方法", "部分", "信息", "分析", "处理", "说明", "汇总",
  "输出", "中间", "产物", "最终", "代码", "整理", "备份", "新建", "文件夹", "桌面", "下载", "附件", "截图", "录音", "转录", "转写",
]);
const STOP_EN = new Set([
  "pdf", "doc", "docx", "xls", "xlsx", "xlsm", "ppt", "pptx", "csv", "txt", "md", "zip", "rar", "png", "jpg", "jpeg", "mp3", "mp4", "m4a", "wav",
  "the", "and", "for", "with", "from", "new", "copy", "final", "output", "input", "data", "file", "files", "code", "readme", "gemini", "gpt", "claude",
]);

const selfRoots = (): string[] => [
  process.env.PARTITA_PACKAGED === "1" ? path.dirname(resDir()) : path.dirname(path.dirname(resDir())),
  dataDir(),
].map((d) => `${path.resolve(d).toLowerCase()}\\`);

function corpusTokens(corpus: string): { cn: Set<string>; en: Set<string> } {
  const norm = joinSpacedAscii(corpus).toLowerCase();
  const cn = new Set(cjkBigrams(norm).filter((g) => !STOP_CN.has(g)));
  const en = new Set((norm.match(/[a-z][a-z0-9]{2,}/g) ?? []).filter((w) => !STOP_EN.has(w)));
  return { cn, en };
}

function looksLikeBulkDump(c: FolderCandidate): boolean {
  if (c.fileCount <= 60) return false;
  const numNames = c.files.filter((f) => /^\d+\.(txt|json|jpg|png|wav)$/i.test(f.name)).length;
  return c.files.length > 0 && numNames / c.files.length >= 0.6;
}

export function rankProjectFolders(
  candidates: readonly FolderCandidate[],
  corpus: string,
  refMs: number,
  maxFolders = MAX_PROJECT_FOLDERS,
): ProjectFolderHint[] {
  const { cn, en } = corpusTokens(corpus);
  if (!cn.size && !en.size) return [];

  const scored: { hint: ProjectFolderHint; score: number }[] = [];
  for (const c of candidates) {
    if (!c.files.length || looksLikeBulkDump(c)) continue;
    const tail = dirTail(c.dir, 3);
    const labelText = `${tail} ${c.files.map((f) => f.name.replace(/\.[^.]+$/, "")).join(" ")}`.toLowerCase();
    const folderCn = [...new Set(cjkBigrams(labelText).filter((g) => !STOP_CN.has(g)))];
    const folderEn = [...new Set((labelText.match(/[a-z][a-z0-9]{2,}/g) ?? []).filter((w) => !STOP_EN.has(w)))];

    const hitCn = folderCn.filter((g) => cn.has(g));
    const hitEn = folderEn.filter((w) => en.has(w));
    const strongHit = hitCn.length >= 3 || (hitEn.length >= 1 && hitCn.length >= 1) || hitEn.length >= 2;
    if (!strongHit) continue;

    const ageHours = Math.abs(refMs - c.mtime) / 3_600_000;
    const recency = ageHours <= 6 ? 6 : ageHours <= 24 ? 3.5 : ageHours <= 96 ? 1.5 : 0;
    const matBonus = /材料|资料|需求|答复|参考|模型/.test(tail) ? 1.5 : 0;
    const score = hitCn.length * 1.1 + hitEn.length * 2.5 + recency + matBonus;

    const pickFiles = [...c.files]
      .filter((f) => !/^\d+\.[a-z0-9]+$/i.test(f.name))
      .sort((a, b) => b.mtime - a.mtime)
      .map((f) => f.name)
      .filter((n, i, arr) => arr.indexOf(n) === i)
      .slice(0, MAX_FILES_PER_FOLDER);
    if (!pickFiles.length) continue;

    scored.push({
      score,
      hint: {
        dir: c.dir,
        tail,
        files: pickFiles,
        mtime: c.mtime,
        clues: [...hitEn.slice(0, 3), ...hitCn.slice(0, 4)],
      },
    });
  }

  scored.sort((a, b) => b.score - a.score || b.hint.mtime - a.hint.mtime);
  return scored.slice(0, maxFolders).map((x) => x.hint);
}

export function findMeetingProjectContext(
  corpus: string,
  refMs = Date.now(),
  opts?: { lookbackMs?: number; upperMs?: number; maxFolders?: number },
): ProjectFolderHint[] {
  if (privacyOn() || !corpus.trim()) return [];
  const db = fileIndexDb();
  if (!db) return [];
  const lookback = opts?.lookbackMs ?? PROJECT_LOOKBACK_MS;
  const upper = opts?.upperMs ?? (refMs + 60_000);
  const lower = refMs - lookback;
  type DirRow = { fid: number; dir: string; mt: number; cnt: number };
  type FileRow = { name: string; ext: string; mtime: number };
  let dirRows: DirRow[];
  try {
    dirRows = db.prepare(`
      SELECT f.folder_id fid, fo.path dir, MAX(f.mtime) mt, COUNT(*) cnt
      FROM files f INDEXED BY idx_files_mtime
      JOIN folders fo ON fo.id = f.folder_id
      WHERE f.mtime >= ? AND f.mtime <= ?
        AND fo.owner NOT IN ('app', 'not', 'dsh')
        AND fo.root != '干活时改过'
      GROUP BY f.folder_id
      ORDER BY mt DESC
      LIMIT 150
    `).all(lower, upper) as DirRow[];
  } catch {
    return [];
  }
  const self = selfRoots();
  const fileStmt = db.prepare(`
    SELECT name, ext, mtime FROM files
    WHERE folder_id = ? AND mtime <= ?
    ORDER BY mtime DESC LIMIT 12
  `);
  const candidates: FolderCandidate[] = [];
  for (const d of dirRows) {
    const dSlash = `${d.dir}\\`;
    if (SKIP_PATH.test(dSlash) || CHAT_CACHE.test(dSlash)) continue;
    if (self.some((s) => dSlash.toLowerCase().startsWith(s))) continue;
    let rows: FileRow[];
    try { rows = fileStmt.all(d.fid, upper) as FileRow[]; } catch { continue; }
    const docs = rows.filter((r) => DOC_EXTS.has((r.ext || "").toLowerCase()) && !PET_NAME.test(r.name));
    if (!docs.length) continue;
    candidates.push({
      dir: d.dir,
      mtime: d.mt,
      fileCount: d.cnt,
      files: docs.map((r) => ({ name: r.name, mtime: r.mtime })),
    });
  }
  const maxF = opts?.maxFolders ?? MAX_PROJECT_FOLDERS;
  const ranked = rankProjectFolders(candidates, corpus, refMs, maxF);
  if (ranked.length > 0 && maxF >= 2) {
    try {
      const topDir = ranked[0].dir;
      const prefix = `${topDir}\\`;
      const childFolders = db.prepare(`
        SELECT id fid, path dir FROM folders WHERE path LIKE ? LIMIT 30
      `).all(`${prefix}%`) as { fid: number; dir: string }[];
      const seenDirs = new Set([topDir.toLowerCase()]);
      const directKids: ProjectFolderHint[] = [];
      for (const ch of childFolders) {
        if (directKids.length >= maxF - 1) break;
        if (seenDirs.has(ch.dir.toLowerCase())) continue;
        if (ch.dir.slice(prefix.length).includes("\\")) continue;
        const rows = fileStmt.all(ch.fid, upper) as FileRow[];
        const docs = rows.filter((r) => DOC_EXTS.has((r.ext || "").toLowerCase()) && !PET_NAME.test(r.name));
        if (!docs.length || looksLikeBulkDump({ dir: ch.dir, mtime: docs[0].mtime, fileCount: rows.length, files: docs })) continue;
        const files = docs.filter((f) => !/^\d+\.[a-z0-9]+$/i.test(f.name)).map((f) => f.name).slice(0, MAX_FILES_PER_FOLDER);
        if (!files.length) continue;
        directKids.push({ dir: ch.dir, tail: dirTail(ch.dir, 3), files, mtime: docs[0].mtime, clues: ["子目录"] });
        seenDirs.add(ch.dir.toLowerCase());
      }
      if (directKids.length) {
        const rest = ranked.slice(1).filter((r) => !seenDirs.has(r.dir.toLowerCase()));
        return [ranked[0], ...directKids, ...rest].slice(0, maxF);
      }
    } catch {  }
  }
  return ranked;
}

export function formatProjectContextBlock(hits: readonly ProjectFolderHint[]): string {
  if (!hits.length) return "";
  const lines = ["【主人电脑里近期相关项目文件（仅目录与文件名，可用于校正语音转写的专业术语/药名/模型名并辅助判断归属）】"];
  let used = lines[0].length;
  for (const h of hits) {
    const row = `- ${h.tail}：${h.files.join(" / ")}`;
    if (used + row.length + 1 > MAX_PROJECT_BLOCK_CHARS) {
      const remain = MAX_PROJECT_BLOCK_CHARS - used - 2;
      if (remain > 24) lines.push(`${row.slice(0, remain)}…`);
      break;
    }
    lines.push(row);
    used += row.length + 1;
  }
  return lines.join("\n");
}
