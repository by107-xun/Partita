import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { unzipSync } from "fflate";
import { loadOptionalPackage } from "../system/optionalModules";
import { xlsxSharedStrings, xlsxSheetNames, xlsxSheetRows } from "../officeText";
import { readXlsxParts } from "../readDoc";

const execFileAsync = promisify(execFile);

export const DATA_PROBE_EXTS = new Set([
  ".csv", ".tsv", ".xlsx", ".zip",
  ".rds", ".rdata", ".rda", ".dta", ".sav", ".sas7bdat", ".parquet",
]);

export const MAX_DATA_PROBE_BYTES = 64 * 1024 * 1024;
const TABULAR_HEAD_BYTES = 256 * 1024;

export interface MaterialChecklist {
  expectedExts?: string[];
  requiredColumns?: string[];
  minFiles?: number;
  requiredKeywords?: string[];
}

export interface DataFileProbe {
  fileName: string;
  ext: string;
  sizeBytes: number;
  format: string;
  validHeader: boolean;
  sheets?: { name: string; columns: string[]; rowCount: number }[];
  columns: string[];
  rowCount?: number;
  archiveEntries?: { name: string; sizeBytes: number; ext: string }[];
  sampleRows?: string[][];
  summaryText: string;
  opaqueBinary?: boolean;
}

export interface ProbedCandidate {
  source: string;
  kind: "text" | "file" | "photo";
  text: string;
  ext?: string;
  columns?: string[];
  rowCount?: number;
  archiveEntries?: string[];
  opaqueBinary?: boolean;
}

export interface ChecklistVerdict {
  status: "hard_pass" | "soft_match" | "incomplete";
  matchedSummary: string;
  missing: string[];
}

function normCol(s: string): string {
  return String(s ?? "").normalize("NFKC").toLowerCase().replace(/[\s_\-.（）()【】[\]]+/g, "");
}

export function parseDelimitedLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

async function countFileLines(filePath: string): Promise<number> {
  return new Promise((resolve) => {
    let lines = 0;
    let lastByte = 0;
    const stream = fs.createReadStream(filePath, { highWaterMark: 128 * 1024 });
    stream.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      for (let i = 0; i < buf.length; i++) {
        if (buf[i] === 0x0a) lines++;
      }
      if (buf.length > 0) lastByte = buf[buf.length - 1];
    });
    stream.on("end", () => resolve(lastByte === 0x0a || lastByte === 0 ? lines : lines + 1));
    stream.on("error", () => resolve(0));
  });
}

async function probeTabularText(filePath: string, ext: string, sizeBytes: number): Promise<DataFileProbe> {
  const fd = fs.openSync(filePath, "r");
  let headStr = "";
  try {
    const buf = Buffer.alloc(Math.min(sizeBytes, TABULAR_HEAD_BYTES));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    headStr = buf.subarray(0, n).toString("utf8").replace(/^\uFEFF/, "");
  } finally {
    fs.closeSync(fd);
  }
  const rawLines = headStr.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const firstLine = rawLines[0] ?? "";
  const delim = ext === ".tsv" || ((firstLine.match(/\t/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0)) ? "\t" : ",";
  const columns = firstLine ? parseDelimitedLine(firstLine, delim).filter(Boolean).slice(0, 120) : [];
  const sampleRows = rawLines.slice(1, 6).map((l) => parseDelimitedLine(l, delim).slice(0, 20));
  const totalLines = await countFileLines(filePath);
  const rowCount = Math.max(0, totalLines - (columns.length ? 1 : 0));
  const fileName = path.basename(filePath);
  const summaryLines = [
    `【结构探针 · ${ext.slice(1).toUpperCase()} 数据表】文件：${fileName}（${(sizeBytes / 1024).toFixed(1)} KB，数据约 ${rowCount} 行，共 ${columns.length} 列）`,
    `列名：${columns.slice(0, 40).join(", ")}${columns.length > 40 ? ` …（共 ${columns.length} 列）` : ""}`,
  ];
  if (sampleRows.length) {
    summaryLines.push("前几行样例：");
    for (const r of sampleRows.slice(0, 3)) {
      summaryLines.push("  " + r.slice(0, 12).join(" | "));
    }
  }
  return {
    fileName,
    ext,
    sizeBytes,
    format: ext === ".tsv" ? "TSV 表格" : "CSV 表格",
    validHeader: columns.length > 0,
    columns,
    rowCount,
    sampleRows,
    summaryText: summaryLines.join("\n"),
  };
}

async function probeXlsx(filePath: string, sizeBytes: number): Promise<DataFileProbe> {
  const fileName = path.basename(filePath);
  const parts = await readXlsxParts(filePath);
  const shared = xlsxSharedStrings(parts.get("xl/sharedStrings.xml") ?? "");
  const names = xlsxSheetNames(parts.get("xl/workbook.xml") ?? "");
  const sheetEntries = [...parts.entries()]
    .filter(([k]) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number(/\d+/.exec(a[0])?.[0] ?? 0);
      const nb = Number(/\d+/.exec(b[0])?.[0] ?? 0);
      return na - nb;
    });

  const sheets: { name: string; columns: string[]; rowCount: number }[] = [];
  const allCols: string[] = [];
  let totalRows = 0;
  let sampleRows: string[][] = [];

  for (let i = 0; i < sheetEntries.length; i++) {
    const sheetName = names[i] ?? `Sheet${i + 1}`;
    const sheetParsed = xlsxSheetRows(sheetEntries[i][1], shared);
    const rows: string[][] = sheetParsed.rows.map((line) => line.split("\t"));
    const headerRow = rows.find((r) => r.some((c) => c.trim().length > 0)) ?? [];
    const cols = headerRow.map((c) => c.trim()).filter(Boolean).slice(0, 120);
    const dataRows = Math.max(0, rows.length - (cols.length ? 1 : 0));
    sheets.push({ name: sheetName, columns: cols, rowCount: dataRows });
    for (const c of cols) if (!allCols.includes(c)) allCols.push(c);
    totalRows += dataRows;
    if (!sampleRows.length && rows.length > 1) {
      sampleRows = rows.slice(1, 4).map((r) => r.slice(0, 12));
    }
  }

  const lines = [
    `【结构探针 · XLSX 工作簿】文件：${fileName}（${(sizeBytes / 1024).toFixed(1)} KB，共 ${sheets.length} 个工作表，合计约 ${totalRows} 行）`,
    ...sheets.slice(0, 8).map(
      (s) => `  · Sheet「${s.name}」：${s.rowCount} 行，列=[${s.columns.slice(0, 25).join(", ")}${s.columns.length > 25 ? "…" : ""}]`,
    ),
  ];
  if (sampleRows.length) {
    lines.push("首表样例行：");
    for (const r of sampleRows) lines.push("  " + r.join(" | "));
  }
  return {
    fileName,
    ext: ".xlsx",
    sizeBytes,
    format: "Excel 工作簿",
    validHeader: sheets.length > 0,
    sheets,
    columns: allCols,
    rowCount: totalRows,
    sampleRows,
    summaryText: lines.join("\n"),
  };
}

async function probeZip(filePath: string, sizeBytes: number): Promise<DataFileProbe> {
  const fileName = path.basename(filePath);
  const entries: { name: string; sizeBytes: number; ext: string }[] = [];
  const sevenBin = loadOptionalPackage<{ path7za?: string }>("7zip-bin", "local-connectors");
  if (sevenBin?.path7za) {
    const { stdout } = await execFileAsync(sevenBin.path7za, ["l", "-slt", filePath], {
      timeout: 15_000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
    for (const block of stdout.split(/\r?\n\r?\n/)) {
      const p = /^Path = (.+)$/m.exec(block)?.[1]?.trim();
      const isFolder = /^Folder = \+/m.test(block);
      const sz = Number(/^Size = (\d+)$/m.exec(block)?.[1] ?? 0);
      if (!p || isFolder || p === filePath) continue;
      entries.push({ name: p, sizeBytes: Number.isFinite(sz) ? sz : 0, ext: path.extname(p).toLowerCase() });
    }
  } else {
    const raw = fs.readFileSync(filePath);
    const unzipped = unzipSync(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
    for (const [p, buf] of Object.entries(unzipped)) {
      if (p.endsWith("/")) continue;
      entries.push({ name: p, sizeBytes: buf.byteLength, ext: path.extname(p).toLowerCase() });
    }
  }
  const dataInside = entries.filter((e) => DATA_PROBE_EXTS.has(e.ext));
  const lines = [
    `【结构探针 · ZIP 压缩包】文件：${fileName}（${(sizeBytes / 1024).toFixed(1)} KB，内含 ${entries.length} 个文件，其中数据文件 ${dataInside.length} 个）`,
    ...entries.slice(0, 25).map((e) => `  · ${e.name}（${(e.sizeBytes / 1024).toFixed(1)} KB）`),
    ...(entries.length > 25 ? [`  … 其余 ${entries.length - 25} 个文件已省略`] : []),
  ];
  return {
    fileName,
    ext: ".zip",
    sizeBytes,
    format: "ZIP 归档包",
    validHeader: entries.length > 0,
    columns: [],
    archiveEntries: entries,
    summaryText: lines.join("\n"),
    opaqueBinary: true,
  };
}

function probeStatisticalBinary(filePath: string, ext: string, sizeBytes: number): DataFileProbe {
  const fileName = path.basename(filePath);
  const fd = fs.openSync(filePath, "r");
  let head = Buffer.alloc(0);
  try {
    const buf = Buffer.alloc(Math.min(sizeBytes, 512));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    head = buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
  const ascii = head.toString("latin1");
  let format = `${ext.slice(1).toUpperCase()} 统计数据文件`;
  let validHeader = head.length >= 4;
  if (ext === ".rds" || ext === ".rdata" || ext === ".rda") {
    const isGzip = head[0] === 0x1f && head[1] === 0x8b;
    const isBzip = ascii.startsWith("BZh");
    const isXz = head[0] === 0xfd && head[1] === 0x37 && head[2] === 0x7a;
    const isRMagic = /^(?:RDX[23]|RDA[23]|RDB[23]|X\n|A\n|B\n)/.test(ascii);
    validHeader = isGzip || isBzip || isXz || isRMagic;
    format = ext === ".rds" ? "R 序列化对象 (.rds)" : "R 工作空间数据 (.RData)";
  } else if (ext === ".dta") {
    validHeader = ascii.includes("<stata_dta>") || head[0] === 113 || head[0] === 114 || head[0] === 115;
    format = "Stata 数据集 (.dta)";
  } else if (ext === ".sav") {
    validHeader = ascii.startsWith("$FL2") || ascii.startsWith("$FL3");
    format = "SPSS 数据集 (.sav)";
  } else if (ext === ".sas7bdat") {
    validHeader = head.length >= 32 && head[0] === 0x00 && head[1] === 0x00 && head[2] === 0x00;
    format = "SAS 数据集 (.sas7bdat)";
  } else if (ext === ".parquet") {
    validHeader = ascii.startsWith("PAR1");
    format = "Apache Parquet 数据集 (.parquet)";
  }

  return {
    fileName,
    ext,
    sizeBytes,
    format,
    validHeader,
    columns: [],
    opaqueBinary: true,
    summaryText: [
      `【结构探针 · ${format}】文件：${fileName}（${(sizeBytes / 1024).toFixed(1)} KB，文件头校验：${validHeader ? "合法" : "格式异常"}）`,
      "注：二进制统计格式需交由 R/Python 执行器读入核验内部列名与样本量。",
    ].join("\n"),
  };
}

export async function probeDataFile(filePath: string): Promise<DataFileProbe | null> {
  const ext = path.extname(filePath).toLowerCase();
  if (!DATA_PROBE_EXTS.has(ext)) return null;
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_DATA_PROBE_BYTES) return null;
  try {
    if (ext === ".csv" || ext === ".tsv") return await probeTabularText(filePath, ext, stat.size);
    if (ext === ".xlsx") return await probeXlsx(filePath, stat.size);
    if (ext === ".zip") return await probeZip(filePath, stat.size);
    return probeStatisticalBinary(filePath, ext, stat.size);
  } catch {
    return null;
  }
}

export function inferChecklistFromSpec(spec: string, explicit?: MaterialChecklist): MaterialChecklist {
  const merged: MaterialChecklist = {
    ...(explicit?.expectedExts?.length ? { expectedExts: explicit.expectedExts.map((e) => (e.startsWith(".") ? e.toLowerCase() : `.${e.toLowerCase()}`)) } : {}),
    ...(explicit?.requiredColumns?.length ? { requiredColumns: [...explicit.requiredColumns] } : {}),
    ...(explicit?.minFiles && explicit.minFiles > 1 ? { minFiles: explicit.minFiles } : {}),
    ...(explicit?.requiredKeywords?.length ? { requiredKeywords: [...explicit.requiredKeywords] } : {}),
  };
  if (!merged.expectedExts?.length) {
    const extMatches = [...spec.matchAll(/(?:^|[\s/、，,(（])(\.(?:csv|tsv|xlsx|zip|rds|rdata|dta|sav|pdf|docx|pptx))\b/gi)].map((m) => m[1].toLowerCase());
    if (extMatches.length) merged.expectedExts = [...new Set(extMatches)];
  }
  return merged;
}

export function evaluateMaterialChecklist(
  spec: string,
  candidates: readonly ProbedCandidate[],
  explicit?: MaterialChecklist,
): ChecklistVerdict {
  if (!candidates.length) {
    return { status: "incomplete", matchedSummary: "", missing: ["尚未收到相关候选材料"] };
  }
  const cl = inferChecklistFromSpec(spec, explicit);
  const missing: string[] = [];

  const fileCandidates = candidates.filter((c) => c.kind === "file" || c.kind === "photo" || Boolean(c.ext));
  const minFiles = cl.minFiles ?? 0;
  if (minFiles > 0 && fileCandidates.length < minFiles) {
    missing.push(`文件数量不足（已收 ${fileCandidates.length}/${minFiles} 份）`);
  }

  const allExts = new Set<string>();
  for (const c of candidates) {
    if (c.ext) allExts.add(c.ext.toLowerCase());
    for (const ent of c.archiveEntries ?? []) {
      const e = path.extname(ent).toLowerCase();
      if (e) allExts.add(e);
    }
  }
  if (cl.expectedExts?.length) {
    const hasExpected = cl.expectedExts.some((e) => allExts.has(e));
    if (!hasExpected) {
      missing.push(`格式不符（期望 ${cl.expectedExts.join("/")}，已收 ${[...allExts].join("/") || "纯文本"}）`);
    }
  }

  const allNormCols = new Set<string>();
  let anyOpaque = false;
  let totalRows = 0;
  for (const c of candidates) {
    if (c.opaqueBinary) anyOpaque = true;
    if (typeof c.rowCount === "number") totalRows += c.rowCount;
    for (const col of c.columns ?? []) allNormCols.add(normCol(col));
  }

  if (cl.requiredColumns?.length) {
    if (anyOpaque && allNormCols.size === 0) {
      const summary = candidates.map((c) => c.source).join("、");
      return {
        status: "soft_match",
        matchedSummary: `已收到 ${summary}（二进制统计包/归档，需确认内部包含 ${cl.requiredColumns.join("、")} 字段）`,
        missing: [],
      };
    }
    const missingCols = cl.requiredColumns.filter((req) => {
      const n = normCol(req);
      if (allNormCols.has(n)) return false;
      for (const have of allNormCols) {
        if (have.includes(n) || n.includes(have)) return false;
      }
      return true;
    });
    if (missingCols.length) {
      missing.push(`缺少必需字段：${missingCols.join("、")}`);
    }
    if (allNormCols.size > 0 && totalRows === 0) {
      missing.push("数据表只有表头、样本行数为 0");
    }
  }

  if (cl.requiredKeywords?.length) {
    const joined = candidates.map((c) => c.text).join("\n").toLowerCase();
    const missingKw = cl.requiredKeywords.filter((k) => !joined.includes(k.toLowerCase()));
    if (missingKw.length) missing.push(`缺少关键信息：${missingKw.join("、")}`);
  }

  if (missing.length) {
    return {
      status: "incomplete",
      matchedSummary: candidates.map((c) => c.source).join("、"),
      missing,
    };
  }

  const hasHardCriteria = Boolean(cl.requiredColumns?.length || cl.requiredKeywords?.length || (cl.expectedExts?.length && minFiles > 0));
  const summaryParts = candidates.map((c) => {
    const rowNote = typeof c.rowCount === "number" ? `（${c.rowCount}行${c.columns?.length ? `，${c.columns.length}列` : ""}）` : "";
    return `${c.source}${rowNote}`;
  });
  return {
    status: hasHardCriteria && !anyOpaque ? "hard_pass" : "soft_match",
    matchedSummary: summaryParts.join(" + "),
    missing: [],
  };
}
