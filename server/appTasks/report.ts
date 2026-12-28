import fs from "node:fs";
import path from "node:path";
import { lastLine } from "../work";
import { parseMissing, readHandoff } from "./asks";
import { checkFolder } from "./check";
import { OUT_DIR_NAME } from "./folder";
import type { MaterialChecklist } from "./dataProbe";

export const REPORT_FILE_NAME = "收工报告.json";
export const REPORT_HISTORY_NAME = "收工记录.jsonl";

export const REPORT_STATUSES = [
  "done",
  "progress",
  "need_input",
  "waiting_external",
  "blocked",
  "failed",
] as const;
export type WorkReportStatus = (typeof REPORT_STATUSES)[number];

export interface WorkReportAsk {
  text: string;
  kind?: "text" | "file" | "photo";
  who?: string;
  checklist?: MaterialChecklist;
}

export interface WorkReportWaiting {
  who?: string;
  until?: number;
  reason: string;
}

export interface WorkReport {
  status: WorkReportStatus;
  summary: string;
  produced: string[];
  ask?: WorkReportAsk;
  missing?: WorkReportAsk[];
  waiting?: WorkReportWaiting;
  agent?: string;
  at: number;
}

const STATUS_SET = new Set<string>(REPORT_STATUSES);

function cleanChecklist(raw: unknown): MaterialChecklist | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const strList = (v: unknown, max: number) =>
    Array.isArray(v)
      ? [...new Set(v.map((x) => String(x ?? "").trim()).filter(Boolean))].slice(0, max)
      : undefined;
  const expectedExts = strList(o.expectedExts, 10)?.map((e) => (e.startsWith(".") ? e.toLowerCase() : `.${e.toLowerCase()}`));
  const requiredColumns = strList(o.requiredColumns, 30);
  const requiredKeywords = strList(o.requiredKeywords, 20);
  const minFiles = typeof o.minFiles === "number" && Number.isFinite(o.minFiles) && o.minFiles >= 1
    ? Math.min(20, Math.floor(o.minFiles))
    : undefined;
  if (!expectedExts?.length && !requiredColumns?.length && !requiredKeywords?.length && !minFiles) return undefined;
  return {
    ...(expectedExts?.length ? { expectedExts } : {}),
    ...(requiredColumns?.length ? { requiredColumns } : {}),
    ...(requiredKeywords?.length ? { requiredKeywords } : {}),
    ...(minFiles ? { minFiles } : {}),
  };
}

function cleanAsk(x: unknown): WorkReportAsk | null {
  if (typeof x === "string") {
    const text = x.trim().slice(0, 120);
    return text ? { text } : null;
  }
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  const text = String(o.text ?? o.question ?? "").trim().slice(0, 120);
  if (!text) return null;
  const who = String(o.who ?? "").trim().slice(0, 40);
  const kind = o.kind;
  const checklist = cleanChecklist(o.checklist);
  return {
    text,
    ...(who ? { who } : {}),
    ...(kind === "file" || kind === "photo" || kind === "text" ? { kind } : {}),
    ...(checklist ? { checklist } : {}),
  };
}

function cleanWaiting(x: unknown): WorkReportWaiting | undefined {
  if (!x || typeof x !== "object") return undefined;
  const o = x as Record<string, unknown>;
  const reason = String(o.reason ?? o.what ?? "").trim().slice(0, 120);
  if (!reason) return undefined;
  const who = String(o.who ?? "").trim().slice(0, 40);
  let until: number | undefined;
  if (typeof o.until === "number" && Number.isFinite(o.until) && o.until > 0) until = o.until;
  else if (typeof o.until === "string" && o.until.trim()) {
    const t = Date.parse(o.until.trim());
    if (Number.isFinite(t) && t > 0) until = t;
  }
  return { ...(who ? { who } : {}), ...(until ? { until } : {}), reason };
}

export function normalizeWorkReport(raw: unknown, now = Date.now()): WorkReport | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const status = String(o.status ?? "").trim();
  if (!STATUS_SET.has(status)) return null;
  const summary = String(o.summary ?? "").trim().slice(0, 300);
  const produced = Array.isArray(o.produced)
    ? [...new Set(o.produced.map((p) => String(p ?? "").trim()).filter(Boolean))].slice(0, 50)
    : [];
  const missing = Array.isArray(o.missing)
    ? o.missing.map(cleanAsk).filter((x): x is WorkReportAsk => !!x).slice(0, 20)
    : undefined;
  let ask = cleanAsk(o.ask) ?? undefined;
  if (!ask && missing?.length) ask = missing[0];
  const waiting = cleanWaiting(o.waiting);
  const agent = String(o.agent ?? "").trim().slice(0, 60) || undefined;
  const atRaw = typeof o.at === "number" && Number.isFinite(o.at) ? o.at
    : typeof o.at === "string" ? Date.parse(o.at) : NaN;
  const at = Number.isFinite(atRaw) && atRaw > 0 ? atRaw : now;
  return {
    status: status as WorkReportStatus,
    summary,
    produced,
    ...(ask ? { ask } : {}),
    ...(missing?.length ? { missing } : {}),
    ...(waiting ? { waiting } : {}),
    ...(agent ? { agent } : {}),
    at,
  };
}

export function parseReportFromOutput(output: string, now = Date.now()): WorkReport | null {
  const text = String(output || "").slice(-20_000);
  const fenced = /```work-report\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced?.[1]?.trim() || (() => {
    const m = /REPORT_JSON\s*:\s*(\{[^\r\n]+\})/i.exec(text);
    return m?.[1]?.trim() || "";
  })();
  if (!candidate) return null;
  try {
    return normalizeWorkReport(JSON.parse(candidate), now);
  } catch {
    return null;
  }
}

function readWorkReportWithMtime(folder: string): { report: WorkReport; mtimeMs: number } | null {
  if (!folder) return null;
  const p = path.join(folder, REPORT_FILE_NAME);
  try {
    const stat = fs.statSync(p);
    const raw = JSON.parse(fs.readFileSync(p, "utf8"));
    const report = normalizeWorkReport(raw, Math.round(stat.mtimeMs));
    return report ? { report, mtimeMs: Math.round(stat.mtimeMs) } : null;
  } catch {
    return null;
  }
}

export function readWorkReport(folder: string): WorkReport | null {
  return readWorkReportWithMtime(folder)?.report ?? null;
}

export function readFolderMissing(folder: string): WorkReportAsk[] {
  const rep = readWorkReport(folder);
  if (rep) {
    if (rep.missing?.length) return rep.missing;
    if (rep.ask) return [rep.ask];
    if (rep.status === "done") return [];
  }
  return parseMissing(readHandoff(folder));
}

export function readWorkReportHistory(folder: string, limit = 20): WorkReport[] {
  if (!folder) return [];
  try {
    const lines = fs.readFileSync(path.join(folder, REPORT_HISTORY_NAME), "utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim());
    const out: WorkReport[] = [];
    for (const l of lines.slice(-limit)) {
      try {
        const r = normalizeWorkReport(JSON.parse(l));
        if (r) out.push(r);
      } catch {  }
    }
    return out;
  } catch {
    return [];
  }
}

export function writeWorkReport(folder: string, report: WorkReport): void {
  if (!folder || !fs.existsSync(folder)) return;
  const file = path.join(folder, REPORT_FILE_NAME);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(report, null, 2), "utf8");
  try { fs.renameSync(tmp, file); } catch { fs.copyFileSync(tmp, file); fs.rmSync(tmp, { force: true }); }
  const hist = readWorkReportHistory(folder, 3);
  const last = hist[hist.length - 1];
  const dup = last && last.at === report.at && last.status === report.status && last.summary === report.summary;
  if (!dup) {
    fs.appendFileSync(path.join(folder, REPORT_HISTORY_NAME), `${JSON.stringify(report)}\n`, "utf8");
  }
}

export function listOutputNames(folder: string): string[] {
  try {
    return fs.readdirSync(path.join(folder, OUT_DIR_NAME), { withFileTypes: true })
      .filter((e) => !e.name.startsWith("_版本_v") && !e.name.startsWith("."))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

export function twoRunsWithoutProgress(history: readonly WorkReport[]): boolean {
  if (history.length < 2) return false;
  const a = history[history.length - 2];
  const b = history[history.length - 1];
  const noProg = (r: WorkReport) => r.status !== "done" && r.produced.length === 0;
  return noProg(a) && noProg(b);
}

export function finalizeWorkReport(
  folder: string,
  opts: {
    taskStatus: "done" | "failed" | "canceled";
    agent: string;
    output: string;
    startedAt?: number;
    prevOutMtime?: number;
    now?: number;
  },
): WorkReport {
  const now = opts.now ?? Date.now();
  const fromOut = parseReportFromOutput(opts.output, now);
  const disk = readWorkReportWithMtime(folder);
  const diskFreshByAt = Boolean(disk && opts.startedAt !== undefined && disk.report.at >= opts.startedAt);
  const diskFreshByMtime = Boolean(
    disk && opts.startedAt !== undefined
    && disk.mtimeMs >= opts.startedAt && disk.mtimeMs <= now + 5_000
    && (() => {
      const prev = readWorkReportHistory(folder, 1).at(-1);
      return !prev || prev.at !== disk.report.at || prev.summary !== disk.report.summary || prev.status !== disk.report.status;
    })(),
  );
  const freshDisk = disk && (diskFreshByAt || diskFreshByMtime)
    ? { ...disk.report, at: diskFreshByAt ? disk.report.at : now }
    : null;
  const chosen = freshDisk ?? fromOut;
  if (chosen) {
    const final: WorkReport = { ...chosen, agent: chosen.agent || opts.agent };
    writeWorkReport(folder, final);
    return final;
  }

  const outNames = listOutputNames(folder);
  const chk = checkFolder(folder);
  const changed = Boolean(chk && chk.files > 0 && (!opts.prevOutMtime || chk.mtime > opts.prevOutMtime));
  const missing = parseMissing(readHandoff(folder));
  const tail = lastLine(opts.output);

  let report: WorkReport;
  if (opts.taskStatus !== "done") {
    report = {
      status: "failed",
      summary: tail || (opts.taskStatus === "canceled" ? "任务已取消" : "执行失败"),
      produced: [],
      ...(missing.length ? { ask: missing[0], missing } : {}),
      agent: opts.agent,
      at: now,
    };
  } else if (missing.length && !changed) {
    report = {
      status: "need_input",
      summary: `还缺 ${missing.length} 项材料，先问最要紧的：${missing[0].text}`,
      produced: [],
      ask: missing[0],
      missing,
      agent: opts.agent,
      at: now,
    };
  } else if (changed) {
    report = {
      status: missing.length ? "progress" : "done",
      summary: missing.length
        ? `已交出 ${outNames.length} 份产出，但还缺：${missing[0].text}`
        : `已交出 ${outNames.length} 份产出`,
      produced: outNames,
      ...(missing.length ? { ask: missing[0], missing } : {}),
      agent: opts.agent,
      at: now,
    };
  } else {
    report = {
      status: "progress",
      summary: tail || "本趟未产生新的产出文件",
      produced: [],
      agent: opts.agent,
      at: now,
    };
  }
  writeWorkReport(folder, report);
  return report;
}
