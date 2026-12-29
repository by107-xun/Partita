import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { unzipSync } from "fflate";
import { importOptionalPackage, loadOptionalPackage } from "./system/optionalModules";
import {
  SHEET_LIMITS, docxText, extractOwnerSpreadsheetDigest, pptxSlideText, slideNo,
  xlsxSharedStrings, xlsxSheetNames, xlsxSheetRows, type SpreadsheetSheetRows,
} from "./officeText";

function getPath7za(): string | null {
  return loadOptionalPackage<{ path7za?: string }>("7zip-bin", "local-connectors")?.path7za ?? null;
}

function matchGlobPattern(relPath: string, pattern: string): boolean {
  const norm = relPath.replace(/\\/g, "/");
  const pat = pattern.replace(/\\/g, "/");
  if (!pat.includes("*")) return norm === pat;
  const re = new RegExp(`^${pat.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`, "i");
  return re.test(norm);
}

const execFileAsync = promisify(execFile);

const UNZIP_TIMEOUT_MS = 20_000;
const UNZIP_MAX_BUFFER = 64 * 1024 * 1024;

export const UNZIP_MAX_TOTAL = 64 * 1024 * 1024;
export function sumListedSizes(slt: string): number {
  let total = 0;
  for (const m of slt.matchAll(/^Size = (\d+)$/gm)) total += Number(m[1]);
  return total;
}
async function guardUnzipSize(archive: string, patterns: string[]): Promise<void> {
  const bin7za = getPath7za();
  if (!bin7za) return;
  let out = "";
  try {
    out = (await execFileAsync(bin7za, ["l", "-slt", archive, ...patterns],
      { timeout: UNZIP_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true })).stdout;
  } catch (e) {
    out = String((e as { stdout?: unknown })?.stdout ?? "");
  }
  if (sumListedSizes(out) > UNZIP_MAX_TOTAL) throw new Error("这个文件解开以后大得离谱（可能是故意做的），没读");
}

async function unzipMembers(archive: string, patterns: string[]): Promise<Map<string, string>> {
  const bin7za = getPath7za();
  if (!bin7za) {
    const raw = await fs.promises.readFile(archive);
    const out = new Map<string, string>();
    let files: Record<string, Uint8Array>;
    let plannedBytes = 0;
    try {
      files = unzipSync(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength), {
        filter: (file) => {
          if (file.name.endsWith("/")) return false;
          if (!patterns.some((p) => matchGlobPattern(file.name, p))) return false;
          plannedBytes += Math.max(0, Number(file.originalSize) || 0);
          if (plannedBytes > UNZIP_MAX_TOTAL) {
            throw new Error("__ZIP_BOMB_LIMIT__");
          }
          return true;
        },
      });
    } catch (err) {
      if (err instanceof Error && err.message === "__ZIP_BOMB_LIMIT__") {
        throw new Error("这个文件解开以后大得离谱（可能是故意做的），没读");
      }
      throw new Error("这个文件解不开，可能是老格式（.doc/.xls/.ppt）或已加密");
    }
    let totalBytes = 0;
    for (const [name, content] of Object.entries(files)) {
      if (name.endsWith("/")) continue;
      if (!patterns.some((p) => matchGlobPattern(name, p))) continue;
      totalBytes += content.byteLength;
      if (totalBytes > UNZIP_MAX_TOTAL) throw new Error("这个文件解开以后大得离谱（可能是故意做的），没读");
      out.set(name.replace(/\\/g, "/"), Buffer.from(content).toString("utf8"));
    }
    return out;
  }
  await guardUnzipSize(archive, patterns);
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "partita-doc-"));
  try {
    await execFileAsync(
      bin7za,
      ["x", archive, `-o${dir}`, ...patterns, "-y", "-bso0", "-bsp0"],
      { timeout: UNZIP_TIMEOUT_MS, maxBuffer: UNZIP_MAX_BUFFER, windowsHide: true },
    ).catch((e) => {
      const out = String(e?.stdout ?? "") + String(e?.message ?? "");
      if (/No files to process/i.test(out)) return;
      if (/Is not archive|Cannot open the file as/i.test(out)) {
        throw new Error("这个文件虽然叫这个扩展名，其实还是老格式（.doc/.xls/.ppt 那种），不是新版的包；用 Word 另存一次就能读了");
      }
      throw new Error("这个文件解不开，可能是坏了或者加了密");
    });
    const out = new Map<string, string>();
    const walk = async (d: string): Promise<void> => {
      for (const ent of await fs.promises.readdir(d, { withFileTypes: true })) {
        const full = path.join(d, ent.name);
        if (ent.isDirectory()) await walk(full);
        else out.set(path.relative(dir, full).replace(/\\/g, "/"), await fs.promises.readFile(full, "utf8"));
      }
    };
    await walk(dir);
    return out;
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {  });
  }
}

export async function readDocxParts(file: string): Promise<{ document: string; comments: string; commentsExtended: string }> {
  const m = await unzipMembers(file, ["word/document.xml", "word/comments.xml", "word/commentsExtended.xml"]);
  const document = m.get("word/document.xml");
  if (!document) throw new Error("这个 Word 文档里没找到正文");
  return { document, comments: m.get("word/comments.xml") ?? "", commentsExtended: m.get("word/commentsExtended.xml") ?? "" };
}

export async function readXlsxParts(file: string): Promise<Map<string, string>> {
  return unzipMembers(file, [
    "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/sharedStrings.xml",
    "xl/worksheets/sheet*.xml", "xl/worksheets/_rels/*.rels", "xl/threadedComments/*.xml",
  ]);
}

export async function readPptxParts(file: string): Promise<Map<string, string>> {
  return unzipMembers(file, [
    "ppt/presentation.xml", "ppt/_rels/presentation.xml.rels",
    "ppt/slides/slide*.xml", "ppt/slides/_rels/*.rels", "ppt/comments/*.xml",
  ]);
}

export async function readDocx(file: string): Promise<string> {
  const m = await unzipMembers(file, ["word/document.xml"]);
  const xml = m.get("word/document.xml");
  if (!xml) throw new Error("这个 Word 文档里没找到正文");
  const text = docxText(xml);
  if (!text.trim()) throw new Error("这个 Word 文档里没有可读的文字（可能整篇都是图片）");
  return text;
}

function cleanWordBinaryText(raw: string): string {
  let s = raw.replace(/\x13[^\x14\x15]*\x14([^\x15]*)\x15/g, "$1").replace(/\x13[^\x15]*\x15/g, "");
  s = s
    .replace(/\r\n|\r|\x0b|\x0c/g, "\n")
    .replace(/\x07+/g, "\t")
    .replace(/[\x00-\x08\x0e-\x1f\x7f\uFFFD]/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return s;
}

export function extractRtfText(rtf: string): string {
  const out: string[] = [];
  const skipGroups = new Set([
    "fonttbl", "colortbl", "stylesheet", "info", "pict", "object",
    "header", "footer", "themedata", "colorschememapping", "datastore",
    "latentstyles", "xmlnstbl", "listtable", "listoverridetable", "rsidtbl",
  ]);
  const stack: boolean[] = [];
  let skip = false;
  let hexBytes: number[] = [];
  const decoder = (() => {
    try { return new TextDecoder("gb18030"); } catch { return new TextDecoder("utf-8"); }
  })();
  const flushHex = () => {
    if (!hexBytes.length) return;
    out.push(decoder.decode(new Uint8Array(hexBytes)));
    hexBytes = [];
  };
  for (let i = 0; i < rtf.length; i++) {
    const ch = rtf[i];
    if (ch === "{") {
      flushHex();
      stack.push(skip);
      const ahead = /^\{\\\*\\([a-z]+)|\{\\([a-z]+)/i.exec(rtf.slice(i, i + 40));
      if (ahead) {
        const kw = (ahead[1] || ahead[2] || "").toLowerCase();
        if (ahead[1] || skipGroups.has(kw)) skip = true;
      }
      continue;
    }
    if (ch === "}") {
      flushHex();
      skip = stack.pop() ?? false;
      continue;
    }
    if (skip) continue;
    if (ch === "\\") {
      const next = rtf[i + 1];
      if (!next) break;
      if (next === "'" && /^[0-9a-fA-F]{2}/.test(rtf.slice(i + 2, i + 4))) {
        hexBytes.push(parseInt(rtf.slice(i + 2, i + 4), 16));
        i += 3;
        continue;
      }
      flushHex();
      if (next === "\\" || next === "{" || next === "}") {
        out.push(next);
        i++;
        continue;
      }
      if (next === "~") { out.push(" "); i++; continue; }
      if (next === "\n" || next === "\r") { out.push("\n"); i++; continue; }
      const u = /^u(-?\d+)\s?/.exec(rtf.slice(i + 1, i + 12));
      if (u) {
        let code = Number(u[1]);
        if (code < 0) code += 65536;
        if (code >= 32) out.push(String.fromCharCode(code));
        i += u[0].length;
        if (rtf[i + 1] === "\\" && rtf[i + 2] === "'") i += 4;
        else if (rtf[i + 1] && rtf[i + 1] !== "\\" && rtf[i + 1] !== "{" && rtf[i + 1] !== "}") i += 1;
        continue;
      }
      const ctrl = /^([a-zA-Z]+)(-?\d+)?\s?/.exec(rtf.slice(i + 1, i + 32));
      if (ctrl) {
        const word = ctrl[1].toLowerCase();
        if (word === "par" || word === "line") out.push("\n");
        else if (word === "tab") out.push("\t");
        i += ctrl[0].length;
      }
      continue;
    }
    if (ch === "\r" || ch === "\n") continue;
    flushHex();
    out.push(ch);
  }
  flushHex();
  return cleanWordBinaryText(out.join(""));
}

export function extractLegacyDocTextFromStreams(wordDoc: Buffer, tableBuf?: Buffer): string {
  if (wordDoc.length >= 0x1AA && tableBuf && tableBuf.length > 0) {
    const wIdent = wordDoc.readUInt16LE(0);
    if (wIdent === 0xA5EC || wIdent === 0xA5DC) {
      const fcClx = wordDoc.readUInt32LE(0x01A2);
      const lcbClx = wordDoc.readUInt32LE(0x01A6);
      if (lcbClx > 0 && fcClx + lcbClx <= tableBuf.length) {
        let pos = fcClx;
        const end = fcClx + lcbClx;
        while (pos < end) {
          const clxt = tableBuf[pos++];
          if (clxt === 1) {
            if (pos + 2 > end) break;
            const cbGrpprl = tableBuf.readUInt16LE(pos);
            pos += 2 + cbGrpprl;
          } else if (clxt === 2) {
            if (pos + 4 > end) break;
            const lcb = tableBuf.readUInt32LE(pos);
            pos += 4;
            if (lcb >= 12 && pos + lcb <= end) {
              const n = Math.floor((lcb - 4) / 12);
              if (n > 0 && (n + 1) * 4 + n * 8 === lcb) {
                const parts: string[] = [];
                for (let i = 0; i < n; i++) {
                  const cpStart = tableBuf.readUInt32LE(pos + i * 4);
                  const cpEnd = tableBuf.readUInt32LE(pos + (i + 1) * 4);
                  const charCount = cpEnd - cpStart;
                  if (charCount <= 0 || charCount > 2_000_000) continue;
                  const pcdOff = pos + (n + 1) * 4 + i * 8;
                  const fcVal = tableBuf.readUInt32LE(pcdOff + 2);
                  const compressed = (fcVal & 0x40000000) !== 0;
                  const byteOff = compressed ? ((fcVal & 0x3FFFFFFF) >>> 1) : (fcVal & 0x3FFFFFFF);
                  const byteLen = compressed ? charCount : charCount * 2;
                  if (byteOff >= wordDoc.length || byteOff + byteLen > wordDoc.length) continue;
                  if (compressed) {
                    parts.push(wordDoc.subarray(byteOff, byteOff + byteLen).toString("latin1"));
                  } else {
                    parts.push(wordDoc.subarray(byteOff, byteOff + byteLen).toString("utf16le"));
                  }
                }
                const joined = cleanWordBinaryText(parts.join(""));
                if (joined.length >= 2) return joined;
              }
            }
            break;
          } else {
            break;
          }
        }
      }
    }
  }
  const fallbackChunks: string[] = [];
  for (const offset of [0, 1]) {
    let run = "";
    const flush = () => {
      const cleaned = cleanWordBinaryText(run);
      if (cleaned.length >= 6 && /[\u4e00-\u9fffA-Za-z]{2,}/.test(cleaned)) fallbackChunks.push(cleaned);
      run = "";
    };
    for (let i = offset; i + 1 < wordDoc.length; i += 2) {
      const code = wordDoc.readUInt16LE(i);
      const ok =
        code === 0x0009 || code === 0x000a || code === 0x000d
        || (code >= 0x0020 && code <= 0x007e)
        || (code >= 0x3000 && code <= 0x303f)
        || (code >= 0x4e00 && code <= 0x9fff)
        || (code >= 0xff01 && code <= 0xff5e);
      if (ok) run += String.fromCharCode(code);
      else flush();
    }
    flush();
    if (fallbackChunks.join("\n").length >= 20) break;
  }
  return cleanWordBinaryText(fallbackChunks.join("\n"));
}

async function unzipBinaryMembers(archive: string, patterns: string[]): Promise<Map<string, Buffer>> {
  const bin7za = getPath7za();
  if (!bin7za) {
    throw new Error("读取旧版 .doc 需先在控制台「设置 → 模块与模型」安装「本机文件与文档索引」模块");
  }
  await guardUnzipSize(archive, patterns);
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "partita-docbin-"));
  try {
    await execFileAsync(
      bin7za,
      ["x", archive, `-o${dir}`, ...patterns, "-y", "-bso0", "-bsp0"],
      { timeout: UNZIP_TIMEOUT_MS, maxBuffer: UNZIP_MAX_BUFFER, windowsHide: true },
    ).catch((e) => {
      const out = String(e?.stdout ?? "") + String(e?.message ?? "");
      if (/No files to process/i.test(out)) return;
      throw new Error("这份 .doc 解不开，可能已损坏或加了密");
    });
    const out = new Map<string, Buffer>();
    const walk = async (d: string): Promise<void> => {
      for (const ent of await fs.promises.readdir(d, { withFileTypes: true })) {
        const full = path.join(d, ent.name);
        if (ent.isDirectory()) await walk(full);
        else out.set(path.relative(dir, full).replace(/\\/g, "/"), await fs.promises.readFile(full));
      }
    };
    await walk(dir);
    return out;
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function readLegacyDoc(file: string): Promise<string> {
  const head = await fs.promises.readFile(file);
  if (!head.length) throw new Error("这份 .doc 文件是空的");
  if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
    return readDocx(file);
  }
  const headAscii = head.subarray(0, Math.min(head.length, 256)).toString("utf8").trimStart();
  if (headAscii.startsWith("{\\rtf")) {
    const text = extractRtfText(head.toString("latin1"));
    if (!text.trim()) throw new Error("这份 .doc（RTF）里没有可读的文字");
    return text;
  }
  if (headAscii.startsWith("<?xml") || /<w:wordDocument/i.test(headAscii)) {
    const text = docxText(head.toString("utf8"));
    if (!text.trim()) throw new Error("这份 .doc（XML）里没有可读的文字");
    return text;
  }
  const isOle2 = head.length >= 8
    && head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0
    && head[4] === 0xa1 && head[5] === 0xb1 && head[6] === 0x1a && head[7] === 0xe1;
  if (!isOle2) {
    if (!head.subarray(0, 4096).includes(0)) {
      const plain = head.toString("utf8").trim();
      if (plain) return plain;
    }
    throw new Error("认不出这份 .doc 的内部格式");
  }
  const streams = await unzipBinaryMembers(file, ["WordDocument", "1Table", "0Table"]);
  const wordDoc = streams.get("WordDocument");
  if (!wordDoc) throw new Error("这份 .doc 里没找到正文流（可能已加密）");
  const flags = wordDoc.length >= 12 ? wordDoc.readUInt16LE(10) : 0;
  const fEncrypted = (flags & 0x0100) !== 0;
  if (fEncrypted) throw new Error("这份 .doc 加了密，读不了");
  const tableName = (flags & 0x0200) !== 0 ? "1Table" : "0Table";
  const tableBuf = streams.get(tableName) ?? streams.get("1Table") ?? streams.get("0Table");
  const text = extractLegacyDocTextFromStreams(wordDoc, tableBuf);
  if (!text.trim()) throw new Error("这份 .doc 里没有可读的文字（可能整篇都是图片）");
  return text;
}

export async function readPptx(file: string): Promise<string> {
  const m = await unzipMembers(file, ["ppt/slides/slide*.xml"]);
  const slides = [...m.entries()]
    .filter(([k]) => /ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => slideNo(a[0]) - slideNo(b[0]));
  if (!slides.length) throw new Error("这个 PPT 里没找到幻灯片");
  const parts = slides.map(([k, xml], i) => {
    const body = pptxSlideText(xml);
    return `【第 ${slideNo(k) || i + 1} 页】\n${body || "（这页没有文字）"}`;
  });
  return parts.join("\n\n");
}

export async function readXlsx(file: string): Promise<string> {
  const m = await unzipMembers(file, ["xl/sharedStrings.xml", "xl/workbook.xml", "xl/worksheets/sheet*.xml"]);
  const shared = xlsxSharedStrings(m.get("xl/sharedStrings.xml") ?? "");
  const names = xlsxSheetNames(m.get("xl/workbook.xml") ?? "");
  const sheets = [...m.entries()]
    .filter(([k]) => /xl\/worksheets\/sheet\d+\.xml$/.test(k))
    .sort((a, b) => slideNo(a[0]) - slideNo(b[0]));
  if (!sheets.length) throw new Error("这个表格里没找到工作表");
  const parts: string[] = [];
  for (const [k, xml] of sheets) {
    const idx = slideNo(k) - 1;
    const { rows, truncated } = xlsxSheetRows(xml, shared);
    const title = names[idx] || `表 ${idx + 1}`;
    parts.push(
      `【${title}】${truncated ? `（只列了前 ${SHEET_LIMITS.maxRows} 行）` : ""}\n`
      + (rows.length ? rows.join("\n") : "（这张表是空的）"),
    );
  }
  return parts.join("\n\n");
}

export async function readXlsxSmart(
  file: string,
  opts: { ownerAliases?: readonly string[]; maxScanRows?: number } = {},
): Promise<string> {
  const m = await unzipMembers(file, ["xl/sharedStrings.xml", "xl/workbook.xml", "xl/worksheets/sheet*.xml"]);
  const shared = xlsxSharedStrings(m.get("xl/sharedStrings.xml") ?? "");
  const names = xlsxSheetNames(m.get("xl/workbook.xml") ?? "");
  const sheets = [...m.entries()]
    .filter(([k]) => /xl\/worksheets\/sheet\d+\.xml$/.test(k))
    .sort((a, b) => slideNo(a[0]) - slideNo(b[0]));
  if (!sheets.length) throw new Error("这个表格里没找到工作表");

  const maxScanRows = opts.maxScanRows ?? 5000;
  const parsed: Array<SpreadsheetSheetRows & { truncatedDefault: boolean }> = [];
  for (const [k, xml] of sheets) {
    const idx = slideNo(k) - 1;
    const title = names[idx] || `表 ${idx + 1}`;
    const { rows } = xlsxSheetRows(xml, shared, { maxRows: maxScanRows, maxCols: SHEET_LIMITS.maxCols });
    parsed.push({ name: title, rows, truncatedDefault: rows.length > SHEET_LIMITS.maxRows });
  }

  if (opts.ownerAliases?.length) {
    const { digest } = extractOwnerSpreadsheetDigest(parsed, { ownerAliases: opts.ownerAliases });
    if (digest) return digest;
  }

  const parts = parsed.map((s) => {
    const shown = s.rows.slice(0, SHEET_LIMITS.maxRows);
    return `【${s.name}】${s.truncatedDefault ? `（只列了前 ${SHEET_LIMITS.maxRows} 行）` : ""}\n`
      + (shown.length ? shown.join("\n") : "（这张表是空的）");
  });
  return parts.join("\n\n");
}

export const PDF_TIMEOUT_MS = 60_000;

async function withTimeout<T>(job: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      job,
      new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`${what}超过 ${Math.round(ms / 1000)} 秒还没读完`)), ms); }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

export async function readPdf(file: string): Promise<string> {
  const unpdf = await importOptionalPackage<{
    extractText: (doc: unknown, opts: { mergePages: boolean }) => Promise<{ totalPages: number; text: string }>;
    getDocumentProxy: (buf: Uint8Array) => Promise<unknown>;
  }>("unpdf", "local-connectors");
  if (!unpdf?.extractText || !unpdf?.getDocumentProxy) {
    throw new Error("解析 PDF 文本需先在控制台「设置 → 模块与模型」安装「本机文件与文档索引」模块");
  }
  const { extractText, getDocumentProxy } = unpdf;
  const buf = new Uint8Array(await fs.promises.readFile(file));
  const doc = await withTimeout(getDocumentProxy(buf), PDF_TIMEOUT_MS, "这份 PDF ");
  const { totalPages, text } = await withTimeout(extractText(doc, { mergePages: true }), PDF_TIMEOUT_MS, "这份 PDF ");
  const body = String(text ?? "").trim();
  if (!body) {
    throw new Error(`这份 PDF 共 ${totalPages} 页，但一个字也抠不出来——多半是扫描件（整页都是图片）`);
  }
  return body;
}

export const FOLDER_MAX_ENTRIES = 200;
export const FOLDER_MAX_DEPTH = 3;
export const FOLDER_READ_FILES = 6;
export const FOLDER_READ_CHARS = 6000;

export interface FolderEntry { rel: string; dir: boolean; size: number }

export async function walkFolder(
  root: string, maxDepth = FOLDER_MAX_DEPTH, maxEntries = FOLDER_MAX_ENTRIES,
): Promise<{ entries: FolderEntry[]; truncated: boolean }> {
  const entries: FolderEntry[] = [];
  let truncated = false;
  const skip = /^(node_modules|\.git|\.venv|__pycache__|dist|build|target|\.next|\.cache)$/i;

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > maxDepth || truncated) return;
    let list: fs.Dirent[];
    try { list = await fs.promises.readdir(dir, { withFileTypes: true }); }
    catch { return; }
    list.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const ent of list) {
      if (entries.length >= maxEntries) { truncated = true; return; }
      if (ent.name.startsWith(".") || skip.test(ent.name)) continue;
      const full = path.join(dir, ent.name);
      const rel = path.relative(root, full).replace(/\\/g, "/");
      if (ent.isDirectory()) {
        entries.push({ rel, dir: true, size: 0 });
        await walk(full, depth + 1);
      } else {
        let size = 0;
        try { size = (await fs.promises.stat(full)).size; } catch {  }
        entries.push({ rel, dir: false, size });
      }
    }
  };
  await walk(root, 1);
  return { entries, truncated };
}

export function humanSize(n: number): string {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)}KB`;
  return `${(n / 1048576).toFixed(1)}MB`;
}

export function folderTree(entries: readonly FolderEntry[]): string {
  return entries.map((e) => {
    const depth = e.rel.split("/").length - 1;
    const name = e.rel.split("/").pop() || e.rel;
    return `${"  ".repeat(depth)}${e.dir ? "📁 " : ""}${name}${e.dir ? "/" : `  ${humanSize(e.size)}`}`;
  }).join("\n");
}
