import fs from "node:fs";
import path from "node:path";
import type { BackendLogs } from "../shared/protocol";
import { dataPath } from "./paths";
import { getAppTimeZone, initTimezone } from "./timezone";

let logFile = "";
let logStream: fs.WriteStream | null = null;
let initialized = false;

export function formatLogArg(a: unknown): string {
  if (typeof a === "string") return a;
  if (a instanceof Error) return `${a.name}: ${a.message}${a.stack ? `\n${a.stack}` : ""}`;
  try {
    return JSON.stringify(a) ?? String(a);
  } catch {
    return String(a);
  }
}

export function initBrainLogTee(): string {
  if (initialized) return logFile;
  initialized = true;
  const logDir = dataPath("logs");
  try { fs.mkdirSync(logDir, { recursive: true }); } catch {  }
  initTimezone();
  logFile = path.join(logDir, `brain-${new Date().toLocaleDateString("sv", { timeZone: getAppTimeZone() })}.log`);
  logStream = fs.createWriteStream(logFile, { flags: "a" });

  const tee = (orig: (...a: any[]) => void, args: any[]): void => {
    orig(...args);
    try {
      const ts = new Date().toLocaleTimeString("zh-CN", { hour12: false, timeZone: getAppTimeZone() });
      logStream?.write(`[${ts}] ${args.map(formatLogArg).join(" ")}\n`);
    } catch {  }
  };

  const origLog = console.log.bind(console);
  const origWarn = console.warn.bind(console);
  const origErr = console.error.bind(console);
  console.log = (...a: any[]) => tee(origLog, a);
  console.warn = (...a: any[]) => tee(origWarn, a);
  console.error = (...a: any[]) => tee(origErr, a);
  console.log(`[日志] 诊断日志落盘 → ${logFile}`);
  return logFile;
}

export function currentLogFile(): string {
  return logFile;
}

export function readBackendLogs(limit = 800): BackendLogs {
  const safeLimit = Math.max(50, Math.min(2000, Math.round(Number.isFinite(limit) ? limit : 800)));
  if (!logFile) {
    return { file: "", lines: [], energySpendLines: [], totalLines: 0, truncated: false, limit: safeLimit };
  }
  try {
    const text = fs.readFileSync(logFile, "utf8");
    const lines = text.split(/\r?\n/).filter((line) => line.length > 0);
    return {
      file: logFile,
      lines: lines.slice(-safeLimit),
      energySpendLines: lines.filter((line) => line.includes("[精力] 消耗 +")).slice(-50),
      totalLines: lines.length,
      truncated: lines.length > safeLimit,
      limit: safeLimit,
    };
  } catch {
    return { file: logFile, lines: [], energySpendLines: [], totalLines: 0, truncated: false, limit: safeLimit };
  }
}
