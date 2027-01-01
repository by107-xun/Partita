import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { zipSync } from "fflate";
import { isLoopback } from "../access";
import { dataDir, dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { filterSecrets } from "../secretFilter";
import { appDayKey, appIsoLocal } from "../timezone";
import { resolveDeploymentTopology } from "./deploymentMode";

export interface DiagnosticsBundleResult {
  fileName: string;
  zipBuffer: Buffer;
  fileList: string[];
}

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\b(?:(?:sk|pk)-[A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._-]{16,})\b/g, "【密钥已脱敏】"],
  [/\b(?:SESSDATA|bili_jct|sessionid_ss|sessionid|sid_tt|sid_guard|passport_csrf_token)\s*=\s*[^\s;"'`,]+/gi, "【登录态已脱敏】"],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "【邮箱已脱敏】"],
  [/(?<!\d)1[3-9]\d{9}(?!\d)/g, "【手机号已脱敏】"],
  [/[A-Za-z]:\\Users\\[^\\\s"']+/gi, "<USER_HOME>"],
  [/\/(?:home|Users)\/[^/\s"']+/g, "<USER_HOME>"],
];

export function sanitizeDiagnosticText(raw: string): string {
  let out = filterSecrets(String(raw || ""));
  for (const [re, rep] of SECRET_PATTERNS) {
    out = out.replace(re, rep);
  }
  return out;
}

function safeFileSizeMb(absPath: string): number | null {
  try {
    if (!fs.existsSync(absPath)) return null;
    return Math.round((fs.statSync(absPath).size / 1024 / 1024) * 100) / 100;
  } catch {
    return null;
  }
}

function readTailLines(absPath: string, maxLines: number, maxTailBytes = 64 * 1024): string {
  try {
    if (!fs.existsSync(absPath)) return "";
    const st = fs.statSync(absPath);
    if (!st.isFile() || st.size <= 0) return "";
    const len = Math.min(st.size, maxTailBytes);
    const start = Math.max(0, st.size - len);
    const fd = fs.openSync(absPath, "r");
    try {
      const buf = Buffer.allocUnsafe(len);
      const read = fs.readSync(fd, buf, 0, len, start);
      const text = buf.subarray(0, read).toString("utf8");
      const lines = text.split(/\r?\n/);
      const cleanLines = start > 0 && lines.length > 1 ? lines.slice(1) : lines;
      return cleanLines.slice(-maxLines).join("\n");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}

export function buildDesensitizedDiagnosticsZip(opts?: {
  customDataDir?: string;
  nowMs?: number;
}): DiagnosticsBundleResult {
  const nowMs = opts?.nowMs ?? Date.now();
  const root = opts?.customDataDir ?? dataDir();
  const day = appDayKey(nowMs);
  const mem = process.memoryUsage();

  const dbSizesMb: Record<string, number | null> = {
    "memory.db": safeFileSizeMb(path.join(root, "memory.db")),
    "people.db": safeFileSizeMb(path.join(root, "people.db")),
    "observed.db": safeFileSizeMb(path.join(root, "observed.db")),
    "files.db": safeFileSizeMb(path.join(root, "files.db")),
    "entity-graph.db": safeFileSizeMb(path.join(root, "entity-graph.db")),
    "memes.db": safeFileSizeMb(path.join(root, "memes.db")),
    "rana-knowledge.db": safeFileSizeMb(path.join(root, "rana-knowledge.db")),
    "rana-local.db": safeFileSizeMb(path.join(root, "rana-local.db")),
    "worklog.db": safeFileSizeMb(path.join(root, "worklog.db")),
  };

  const summary = {
    exportedAt: appIsoLocal(nowMs),
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    cpus: os.cpus().length,
    totalMemMb: Math.round(os.totalmem() / 1024 / 1024),
    freeMemMb: Math.round(os.freemem() / 1024 / 1024),
    uptimeSec: Math.round(process.uptime()),
    processRssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
    heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
    deploymentTopology: resolveDeploymentTopology(),
    packaged: process.env.PARTITA_PACKAGED === "1",
    privacyOn: privacyOn(),
    dbSizesMb,
  };

  const files: Record<string, Uint8Array> = {
    "system-summary.json": new Uint8Array(Buffer.from(JSON.stringify(summary, null, 2), "utf8")),
  };

  const stallPath = opts?.customDataDir
    ? path.join(root, "stall-diagnostics.jsonl")
    : dataPath("stall-diagnostics.jsonl");
  const stallTail = readTailLines(stallPath, 100);
  if (stallTail.trim()) {
    files["stall-diagnostics-sanitized.jsonl"] = new Uint8Array(
      Buffer.from(sanitizeDiagnosticText(stallTail), "utf8"),
    );
  }

  const logsDir = path.join(root, "logs");
  try {
    if (fs.existsSync(logsDir) && fs.statSync(logsDir).isDirectory()) {
      const latest = fs.readdirSync(logsDir)
        .filter((n) => n.endsWith(".log") || n.endsWith(".txt"))
        .map((n) => ({ name: n, full: path.join(logsDir, n), mt: fs.statSync(path.join(logsDir, n)).mtimeMs }))
        .sort((a, b) => b.mt - a.mt)[0];
      if (latest) {
        const tail = readTailLines(latest.full, 200);
        if (tail.trim()) {
          files["recent-log-sanitized.txt"] = new Uint8Array(
            Buffer.from(sanitizeDiagnosticText(tail), "utf8"),
          );
        }
      }
    }
  } catch {  }

  const zipped = zipSync(files, { level: 6 });
  const zipBuffer = Buffer.from(zipped.buffer, zipped.byteOffset, zipped.byteLength);
  return {
    fileName: `partita-diagnostics-${day}.zip`,
    zipBuffer,
    fileList: Object.keys(files).sort(),
  };
}

export function handleDiagnosticsExportHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): boolean {
  const pathname = (req.url || "").split("?")[0];
  if (pathname !== "/api/diagnostics/bundle.zip") return false;

  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
  };
  if (req.method === "OPTIONS") {
    res.writeHead(204, cors);
    res.end();
    return true;
  }
  if (!isLoopback(req.socket?.remoteAddress)) {
    res.writeHead(403, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "仅允许本机回环导出诊断包" }));
    return true;
  }
  if (req.method !== "GET") return false;

  try {
    const out = buildDesensitizedDiagnosticsZip();
    res.writeHead(200, {
      ...cors,
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${out.fileName}"`,
    });
    res.end(out.zipBuffer);
  } catch (err) {
    res.writeHead(500, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  }
  return true;
}
