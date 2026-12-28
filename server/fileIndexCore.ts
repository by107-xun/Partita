import path from "node:path";
import Database from "better-sqlite3";

export const SCHEMA_VERSION = 4;
export const BODY_MAX = 3000;
export const BATCH_MIN = 50;
export const BATCH_SAMPLES = 3;
export const DOC_EXTS = ["docx", "xlsx", "pptx", "pdf", "txt", "md", "csv"] as const;
export const IMAGE_EXTS = ["png", "jpg", "jpeg", "webp", "bmp"] as const;
export const READ_MAX_BYTES = 20 * 1024 * 1024;
export const IMAGE_MIN_BYTES = 10 * 1024;

export const SKIP_DIRS = /^(node_modules|\.git|\.svn|\.venv|venv|env|__pycache__|\.cache|\.idea|\.vs|target|dist|build|site-packages|\$recycle\.bin|system volume information|windows|program files|program files \(x86\)|programdata|steamlibrary|steamapps|appdata|msocache|recovery|perflogs|cache_data|code cache|gpucache|shadercache|dawnwebgpucache|dawngraphitecache|nt_qq|qqguild|nt_data|qtcef|xwechat_files|recordings|screenrec-data|ambient-frames|live-voice-clips|thumb|thumbnails|crashdumps|packagecache)$/i;

export function hasSkippedPathSegment(folderPath: string): boolean {
  const segs = String(folderPath || "").split(/[\\/]+/).filter(Boolean);
  for (let i = 1; i < segs.length; i++) {
    const seg = segs[i];
    if (SKIP_DIRS.test(seg) || seg.startsWith(".") || seg.startsWith("$")) return true;
  }
  return false;
}

export function pruneSkippedFoldersFromIndex(
  db: Database.Database,
  opts: { vacuum?: boolean; extraMatcher?: (folderPath: string) => boolean } = {},
): { foldersDeleted: number; filesDeleted: number; contentsDeleted: number; vacuumed: boolean } {
  const rows = db.prepare("SELECT id, path FROM folders").all() as { id: number; path: string }[];
  const victimIds: number[] = [];
  for (const r of rows) {
    if (hasSkippedPathSegment(r.path) || opts.extraMatcher?.(r.path)) {
      victimIds.push(r.id);
    }
  }
  if (!victimIds.length) {
    return { foldersDeleted: 0, filesDeleted: 0, contentsDeleted: 0, vacuumed: false };
  }
  let foldersDeleted = 0;
  let filesDeleted = 0;
  let contentsDeleted = 0;
  const CHUNK = 400;
  const runChunk = db.transaction((ids: number[]) => {
    const qs = ids.map(() => "?").join(",");
    contentsDeleted += db.prepare(`DELETE FROM contents WHERE file_id IN (SELECT id FROM files WHERE folder_id IN (${qs}))`).run(...ids).changes;
    filesDeleted += db.prepare(`DELETE FROM files WHERE folder_id IN (${qs})`).run(...ids).changes;
    foldersDeleted += db.prepare(`DELETE FROM folders WHERE id IN (${qs})`).run(...ids).changes;
  });
  for (let i = 0; i < victimIds.length; i += CHUNK) {
    runChunk(victimIds.slice(i, i + CHUNK));
  }
  let vacuumed = false;
  if (opts.vacuum) {
    db.exec("VACUUM");
    vacuumed = true;
  }
  return { foldersDeleted, filesDeleted, contentsDeleted, vacuumed };
}
export const SOFTWARE_FILE = /\.(exe|dll)$/i;

export function openIndexDb(file: string): Database.Database {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.function("grams", { deterministic: true }, (t: unknown) => gramsOf(String(t ?? "")));
  const ver = db.pragma("user_version", { simple: true }) as number;
  if (ver === 3) {
    db.exec(`ALTER TABLE folders ADD COLUMN owner TEXT NOT NULL DEFAULT ''; ALTER TABLE folders ADD COLUMN owner_by TEXT NOT NULL DEFAULT '';
      ALTER TABLE folders ADD COLUMN owner_reason TEXT NOT NULL DEFAULT ''; PRAGMA user_version = ${SCHEMA_VERSION};`);
  } else if (ver < SCHEMA_VERSION) {
    db.exec(`DROP TABLE IF EXISTS files; DROP TABLE IF EXISTS folders; DROP TABLE IF EXISTS contents; DROP TABLE IF EXISTS content_fts;
      DROP TABLE IF EXISTS name_grams; DROP TABLE IF EXISTS body_grams;
      DROP TABLE IF EXISTS roots; DROP TABLE IF EXISTS meta;`);
    db.exec(`
      CREATE TABLE folders (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, root TEXT NOT NULL,
        batch_exts TEXT NOT NULL DEFAULT '', first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
        -- 谁建的：mine 你的 / likely 多半是你的 / app 软件的 / dsh 桌宠干活建的；owner_by = 怎么知道的（new 看着它出现 / guess 猜的 / owner 你说的）
        owner TEXT NOT NULL DEFAULT '', owner_by TEXT NOT NULL DEFAULT '', owner_reason TEXT NOT NULL DEFAULT '');
      CREATE TABLE files (id INTEGER PRIMARY KEY, folder_id INTEGER NOT NULL, name TEXT NOT NULL, ext TEXT NOT NULL,
        size INTEGER NOT NULL, mtime INTEGER NOT NULL, opened_at INTEGER, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
        UNIQUE(folder_id, name));
      CREATE INDEX idx_files_mtime ON files(mtime);
      CREATE INDEX idx_files_opened ON files(opened_at);
      CREATE INDEX idx_files_ext ON files(ext);
      -- 读出来的东西：文档正文（前 3000 字）/ 图片看出来的；note = 没读成的原因
      CREATE TABLE contents (file_id INTEGER PRIMARY KEY, kind TEXT NOT NULL, read_mtime INTEGER NOT NULL, read_at INTEGER NOT NULL,
        body TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', via TEXT NOT NULL DEFAULT '');
      -- ★ 检索用自己切的词（gramsOf：中文两个字一组、英文按词），不用 SQLite 自带的 trigram ——
      --   中文词大多两个字，trigram 至少要三个字才走得了索引，两个字的只能整表比，51 万个文件查一次半秒（2026-10-21 实测）
      CREATE VIRTUAL TABLE name_grams USING fts5(g, content='', contentless_delete=1, tokenize='unicode61');
      CREATE VIRTUAL TABLE body_grams USING fts5(g, content='', contentless_delete=1, tokenize='unicode61');
      CREATE TRIGGER files_ai AFTER INSERT ON files BEGIN INSERT INTO name_grams(rowid, g) VALUES (new.id, grams(new.name)); END;
      CREATE TRIGGER files_ad AFTER DELETE ON files BEGIN DELETE FROM name_grams WHERE rowid = old.id; END;
      CREATE TRIGGER contents_ai AFTER INSERT ON contents BEGIN INSERT INTO body_grams(rowid, g) VALUES (new.file_id, grams(new.body)); END;
      CREATE TRIGGER contents_ad AFTER DELETE ON contents BEGIN DELETE FROM body_grams WHERE rowid = old.file_id; END;
      CREATE TRIGGER contents_au AFTER UPDATE OF body ON contents BEGIN
        DELETE FROM body_grams WHERE rowid = old.file_id;
        INSERT INTO body_grams(rowid, g) VALUES (new.file_id, grams(new.body)); END;
      -- 扫的根（桌面 / 文档 / 下载 / 各个盘）：为什么扫它、常用还是存放、上次扫和读到哪
      CREATE TABLE roots (path TEXT PRIMARY KEY, label TEXT NOT NULL, role TEXT NOT NULL, decision TEXT NOT NULL, reason TEXT NOT NULL,
        docs INTEGER NOT NULL DEFAULT 0, recent INTEGER NOT NULL DEFAULT 0, files INTEGER NOT NULL DEFAULT 0, last_scan INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      PRAGMA user_version = ${SCHEMA_VERSION};`);
  }
  return db;
}

export type FolderOwner = "mine" | "likely" | "app" | "dsh" | "not" | "";
const APP_DIR = /^(wechat files|xwechat_files|tencent files|wxwork|wemeet.*|dingtalk.*|feishu.*|lark.*|baidunetdisk.*|steam|epic games|riot games|my games|anaconda\d*|miniconda\d*|python\d*|jdk.*|\.?vscode.*|jetbrains|android|sdk|cache|caches|temp|tmp|logs?|crashdumps|thumbnails?)$/i;
const HAS_CJK = /[\u3400-\u9fff]/;
export function guessOwner(f: { path: string; docs: number; opened: boolean; fileOpened?: boolean; insideOpened?: string }): { owner: FolderOwner; reason: string } {
  const app = appSegment(f.path);
  if (app) return { owner: "app", reason: `在「${app}」底下，像是软件自己的文件夹` };
  if (f.opened) return { owner: "likely", reason: "你在资源管理器里打开过它" };
  if (f.fileOpened) return { owner: "likely", reason: "你在这里面打开过文件" };
  if (f.insideOpened) return { owner: "likely", reason: `在你打开过的「${f.insideOpened}」里面` };
  const name = f.path.split(/[\\/]/).filter(Boolean).pop() ?? "";
  if (HAS_CJK.test(name) && f.docs > 0) return { owner: "likely", reason: `中文名，里面放着 ${f.docs} 份文档` };
  return { owner: "", reason: "" };
}
export function folderShapeKey(p: string): string {
  return p.toLowerCase().replace(/[\\/]+$/, "").replace(/\d+(\.\d+)*/g, "#");
}
export function nameStyle(name: string): string {
  return name.toLowerCase()
    .replace(/[0-9a-z]*\d[0-9a-z]*[a-z][0-9a-z]*|[0-9a-z]*[a-z][0-9a-z]*\d[0-9a-z]*/g, (m) => (m.length >= 8 ? "\u0001" : m))
    .replace(/[\u3400-\u9fff]+/g, "字").replace(/\d+/g, "#").replace(/[a-z]+/g, "x").replace(/\u0001/g, "h");
}
export function shapeKeys(p: string): { shape: string; sibling: string; specific: boolean } {
  const shape = folderShapeKey(p);
  const style = nameStyle(path.basename(p));
  return { shape, sibling: `${path.dirname(shape)}|${style}`, specific: !/^(字|x|#|h)$/.test(style) };
}
export function appSegment(p: string): string {
  return p.split(/[\\/]/).find((seg) => APP_DIR.test(seg)) ?? "";
}

export type DriveDecision = "in" | "ask" | "out";
export function decideDrive(docs: number, recentOpens: number, choice?: boolean): { decision: DriveDecision; role: "active" | "storage"; reason: string } {
  const role = recentOpens >= 3 ? "active" : "storage";
  const roleText = role === "active" ? `最近打开过 ${recentOpens} 次，算常用盘，每天读改过的` : `最近几乎没在这儿打开东西，算存放盘，一周读一次`;
  if (choice === true) return { decision: "in", role, reason: `你选了要扫；${roleText}` };
  if (choice === false) return { decision: "out", role, reason: "你选了不扫" };
  if (docs >= 200 || recentOpens >= 3) return { decision: "in", role, reason: `有 ${docs} 份文档（不算程序文件夹）；${roleText}` };
  if (docs >= 20) return { decision: "ask", role, reason: `只有 ${docs} 份文档、也没怎么打开过，拿不准是不是你放东西的地方` };
  return { decision: "out", role, reason: `只有 ${docs} 份文档，多半不是放你东西的地方` };
}

export function batchExts(names: readonly string[]): Set<string> {
  const n = new Map<string, number>();
  for (const name of names) { const e = extOf(name); if (e) n.set(e, (n.get(e) ?? 0) + 1); }
  return new Set([...n].filter(([, c]) => c > BATCH_MIN).map(([e]) => e));
}
export function batchSamples(names: readonly string[], ext: string): Set<string> {
  return new Set(names.filter((x) => extOf(x) === ext).sort().slice(0, BATCH_SAMPLES));
}

export function extOf(name: string): string { return (/\.([A-Za-z0-9]{1,6})$/.exec(name)?.[1] ?? "").toLowerCase(); }

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
export function gramsOf(text: string): string {
  const out: string[] = [];
  for (const run of (text || "").toLowerCase().match(/[\u3400-\u9fff\uf900-\ufaff]+|[a-z0-9]+/g) ?? []) {
    if (!CJK.test(run)) { out.push(run); continue; }
    if (run.length === 1) { out.push(run); continue; }
    for (let i = 0; i + 1 < run.length; i++) out.push(run.slice(i, i + 2));
  }
  return out.join(" ");
}
export function gramQuery(token: string): string | null {
  const parts: string[] = [];
  for (const run of (token || "").toLowerCase().match(/[\u3400-\u9fff\uf900-\ufaff]+|[a-z0-9]+/g) ?? []) {
    if (!CJK.test(run)) { parts.push(`"${run}"*`); continue; }
    if (run.length === 1) return null;
    parts.push(`"${gramsOf(run)}"`);
  }
  return parts.length ? parts.join(" AND ") : null;
}

export function decodeText(buf: Buffer): string {
  const head = buf.subarray(0, 64 * 1024);
  if (head.includes(0)) return "";
  const utf8 = head.toString("utf8");
  const bad = (utf8.match(/�/g) ?? []).length;
  if (bad <= 2) return utf8.replace(/^﻿/, "");
  try { return new TextDecoder("gbk").decode(head); } catch { return utf8; }
}

export function bodyOf(text: string): string {
  return (text || "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replace(/\s+/g, " ").trim().slice(0, BODY_MAX);
}

export function snippetOf(body: string, tokens: readonly string[], width = 50): string {
  const lower = body.toLowerCase();
  let at = -1;
  for (const t of tokens) { const i = lower.indexOf(t.toLowerCase()); if (i >= 0 && (at < 0 || i < at)) at = i; }
  if (at < 0) return body.slice(0, width * 2) + (body.length > width * 2 ? "……" : "");
  const from = Math.max(0, at - width), to = Math.min(body.length, at + width);
  return `${from > 0 ? "……" : ""}${body.slice(from, to)}${to < body.length ? "……" : ""}`;
}
