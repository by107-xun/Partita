import fs from "node:fs";
import path from "node:path";
import { LEGACY_SOURCES_MD, OUT_DIR_NAME, SOURCES_DIR_NAME } from "./folder";

export interface CheckResult {
  files: number;
  quotes: { total: number; missing: string[] };
  numbers: { total: number; missing: string[] };
  mtime: number;
}

const TEXT_EXT = /\.(md|txt|html?|csv)$/i;

export function htmlText(html: string): string {
  return html.replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/&#?\w+;/g, " ");
}

export const bare = (s: string) => s.replace(/[\s\p{P}\p{S}]+/gu, "");

export function quotesIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/[「『“]([^「」『』“”\n]{4,200})[」』”]/g)) {
    const q = m[1].trim();
    if (!/^【?待确认】?$/.test(q)) out.push(q);
  }
  return [...new Set(out)];
}

export function numbersIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?:\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.\d+)*%?/g)) {
    const n = m[0];
    if (n.length >= 2 || /[.%]/.test(n)) out.push(n);
  }
  return [...new Set(out)];
}

export function checkText(out: string, sources: string): Omit<CheckResult, "files" | "mtime"> {
  const src = bare(sources);
  const srcNums = new Set(numbersIn(sources).map((n) => n.replace(/,/g, "")));
  const quotes = quotesIn(out), numbers = numbersIn(out);
  return {
    quotes: { total: quotes.length, missing: quotes.filter((q) => !src.includes(bare(q))) },
    numbers: { total: numbers.length, missing: numbers.filter((n) => !srcNums.has(n.replace(/,/g, "")) && !src.includes(n.replace(/[,.%]/g, ""))) },
  };
}

const SOURCE_TEXT_EXT = /\.(md|txt|html?|csv|json|tsv|r|py|xml)$/i;
const SOURCE_MAX_BYTES = 5 * 1024 * 1024;
function sourceFilesUnder(dir: string, depth = 0): string[] {
  if (depth > 3) return [];
  let out: string[] = [];
  let names: fs.Dirent[] = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of names) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) out = out.concat(sourceFilesUnder(p, depth + 1));
    else if (SOURCE_TEXT_EXT.test(d.name) || /\.(docx|xlsx|pptx)$/i.test(d.name)) { try { if (fs.statSync(p).size <= SOURCE_MAX_BYTES) out.push(p); } catch {  } }
  }
  return out;
}

const OFFICE_EXT = /\.(docx|xlsx|pptx)$/i;
const MAX_OFFICE_CACHE = 60;
const MAX_FOLDER_CACHE = 200;
const officeCache = new Map<string, { mtime: number; text: string | null }>();
function setCapped<K, V>(map: Map<K, V>, key: K, val: V, max: number): void {
  if (map.has(key)) map.delete(key);
  else if (map.size >= max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, val);
}
function officeText(file: string): string | null {
  let mtime = 0;
  try { mtime = fs.statSync(file).mtimeMs; } catch { return ""; }
  const hit = officeCache.get(file);
  if (hit && hit.mtime === mtime) return hit.text;
  setCapped(officeCache, file, { mtime, text: null }, MAX_OFFICE_CACHE);
  void import("../readDoc")
    .then((r) => /\.docx$/i.test(file) ? r.readDocx(file) : /\.xlsx$/i.test(file) ? r.readXlsx(file) : r.readPptx(file))
    .then((text) => { setCapped(officeCache, file, { mtime, text }, MAX_OFFICE_CACHE); })
    .catch(() => { setCapped(officeCache, file, { mtime, text: "" }, MAX_OFFICE_CACHE); });
  return null;
}

function readAny(file: string): string | null {
  if (OFFICE_EXT.test(file)) return officeText(file);
  const raw = fs.readFileSync(file, "utf8");
  return /\.html?$/i.test(file) ? htmlText(raw) : raw;
}

const outFiles = (outDir: string): string[] => fs.readdirSync(outDir).filter((f) => TEXT_EXT.test(f) || OFFICE_EXT.test(f)).map((f) => path.join(outDir, f));

export function checkFolder(folder: string): (CheckResult & { pending?: boolean }) | null {
  const outDir = path.join(folder, OUT_DIR_NAME);
  let files: string[] = [];
  try { files = outFiles(outDir); } catch { return null; }
  if (!files.length) return null;
  let pending = false;
  const take = (f: string): string => { try { const t = readAny(f); if (t === null) pending = true; return t ?? ""; } catch { return ""; } };
  let sources = "";
  for (const f of [LEGACY_SOURCES_MD, "任务书.md"]) { try { sources += `\n${fs.readFileSync(path.join(folder, f), "utf8")}`; } catch {  } }
  for (const f of sourceFilesUnder(path.join(folder, SOURCES_DIR_NAME))) sources += `\n${take(f)}`;
  const r = checkText(files.map(take).join("\n"), sources);
  return { ...r, files: files.length, mtime: Math.max(...files.map((f) => fs.statSync(f).mtimeMs)), ...(pending ? { pending } : {}) };
}

const cache = new Map<string, CheckResult>();
export function checkFolderCached(folder: string): CheckResult | null {
  const hit = cache.get(folder);
  try {
    const m = Math.max(0, ...outFiles(path.join(folder, OUT_DIR_NAME)).map((f) => fs.statSync(f).mtimeMs));
    if (hit && hit.mtime === m) return hit;
  } catch { return null; }
  const r = checkFolder(folder);
  if (r && !r.pending) setCapped(cache, folder, r, MAX_FOLDER_CACHE); else cache.delete(folder);
  return r;
}
