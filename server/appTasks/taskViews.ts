import fs from "node:fs";
import type { TaskDeliverAuditView, TaskWorkReportView } from "../../shared/protocol";
import { type DeliverAuditReport, auditFolderCode, readAuditReport, writeAuditReport } from "./deliverAudit";
import { type WorkReport, readWorkReport } from "./report";

export function toWorkReportView(r: WorkReport): TaskWorkReportView {
  return {
    status: r.status,
    summary: r.summary,
    produced: r.produced.slice(0, 20),
    ...(r.ask ? { ask: r.ask } : {}),
    ...(r.waiting ? { waiting: r.waiting } : {}),
    ...(r.agent ? { agent: r.agent } : {}),
    at: r.at,
  };
}

export function toDeliverAuditView(a: DeliverAuditReport): TaskDeliverAuditView {
  const highCount = a.issues.filter((i) => i.severity === "high").length;
  return {
    verdict: a.verdict,
    files: a.files.slice(0, 20),
    issueCount: a.issues.length,
    highCount,
    issues: a.issues.slice(0, 10).map(({ severity, source, item, detail }) => ({ severity, source, item, detail })),
    unverifiedNumbers: a.unverifiedNumbers.length,
    unverifiedQuotes: a.unverifiedQuotes.length,
    todoConfirmCount: a.todoConfirmCount,
    ...(a.reviewer ? { reviewer: a.reviewer } : {}),
    ...(a.skippedModelReason ? { skippedModelReason: a.skippedModelReason } : {}),
    checkedAt: a.checkedAt,
  };
}

export function readTaskSummary(folder: string | undefined): { report?: TaskWorkReportView; audit?: TaskDeliverAuditView } {
  if (!folder) return {};
  const rep = readWorkReport(folder);
  const aud = readAuditReport(folder);
  return {
    ...(rep ? { report: toWorkReportView(rep) } : {}),
    ...(aud ? { audit: toDeliverAuditView(aud) } : {}),
  };
}

export function runCodeAuditForFolder(folder: string | undefined, expectedFiles?: string, now = Date.now()): TaskDeliverAuditView | null {
  if (!folder || !fs.existsSync(folder)) return null;
  const code = auditFolderCode(folder, { expectedFiles, now });
  const report: DeliverAuditReport = {
    ...code,
    ...(code.files.length ? { skippedModelReason: "控制台代码硬核复查（零模型费）" } : {}),
  };
  writeAuditReport(folder, report);
  return toDeliverAuditView(report);
}
