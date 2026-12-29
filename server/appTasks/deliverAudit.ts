import { TaskLimit } from "./questBudget";
import fs from "node:fs";
import path from "node:path";
import type { JudgeChat } from "../judge/JudgeChat";
import { parseJudgeJson } from "../judge/parseJudgeJson";
import { readHandoff } from "./asks";
import { checkFolder, htmlText } from "./check";
import { LEGACY_SOURCES_MD, OUT_DIR_NAME, SOURCES_DIR_NAME, SOURCES_INDEX_NAME } from "./folder";
import { listOutputNames, readWorkReport } from "./report";

export const AUDIT_FILE_NAME = "自查报告.json";

export type AuditSeverity = "high" | "medium" | "low";
export type AuditVerdict = "pass" | "needs_fix" | "incomplete";

export interface AuditIssue {
  severity: AuditSeverity;
  source: "code" | "model";
  item: string;
  detail: string;
}

export interface CodeAuditReport {
  verdict: AuditVerdict;
  files: string[];
  issues: AuditIssue[];
  unverifiedQuotes: string[];
  unverifiedNumbers: string[];
  todoConfirmCount: number;
  pendingOffice?: boolean;
  checkedAt: number;
}

export interface DeliverAuditReport extends CodeAuditReport {
  reviewer?: {
    name: string;
    family: string;
    distinctFromDoer: boolean;
    warning?: string;
  };
  skippedModelReason?: string;
}

export type ModelFamily = "deepseek" | "claude" | "openai" | "gemini" | "qwen" | "glm" | "kimi" | "doubao" | "other";

export function modelFamilyOf(agentOrModel: string): ModelFamily {
  const s = String(agentOrModel || "").toLowerCase().trim();
  if (!s || s === "dsh" || s === "builtin:dsh" || s === "自己动手" || s === "builtin:self" || s === "低成本起草" || s.includes("deepseek")) return "deepseek";
  if (s.includes("claude") || s.includes("anthropic")) return "claude";
  if (s.includes("codex") || s.includes("openai") || s.includes("gpt") || s.includes("o1") || s.includes("o3")) return "openai";
  if (s.includes("gemini") || s.includes("google") || s.includes("antigravity") || /(?:^|[\s:_\-/])agy(?:$|[\s:_\-/.])/.test(s)) return "gemini";
  if (s.includes("qwen") || s.includes("silicon")) return "qwen";
  if (s.includes("glm") || s.includes("zhipu") || s.includes("zai-org")) return "glm";
  if (s.includes("kimi") || s.includes("moonshot")) return "kimi";
  if (s.includes("doubao") || s.includes("seed-oss") || s.includes("bytedance")) return "doubao";
  return "other";
}

export interface ReviewerCandidate {
  id: string;
  name: string;
  family: ModelFamily;
}

export function pickDistinctReviewer(
  doerAgentOrModel: string,
  candidates: readonly ReviewerCandidate[],
): { picked: ReviewerCandidate | null; distinctFromDoer: boolean; warning?: string } {
  if (!candidates.length) return { picked: null, distinctFromDoer: false, warning: "当前没有可用的复核模型" };
  const doerFam = modelFamilyOf(doerAgentOrModel);
  const diff = candidates.find((c) => c.family !== doerFam);
  if (diff) return { picked: diff, distinctFromDoer: true };
  return {
    picked: candidates[0],
    distinctFromDoer: false,
    warning: `当前可用复核模型与执行方同属 ${doerFam} 家族，未实现跨模型复核`,
  };
}

const FORMAT_EXPECTS: readonly { label: string; hintRe: RegExp; extRe: RegExp }[] = [
  { label: "PPT（.pptx/.ppt）", hintRe: /\b(pptx?|slides?)\b|演示|汇报|课件/i, extRe: /\.pptx?$/i },
  { label: "Word（.docx/.doc）", hintRe: /\b(docx?|word)\b/i, extRe: /\.docx?$/i },
  { label: "Excel（.xlsx/.xls/.csv）", hintRe: /\b(xlsx?|excel)\b|表格/i, extRe: /\.(xlsx?|csv)$/i },
  { label: "PDF（.pdf）", hintRe: /\bpdf\b/i, extRe: /\.pdf$/i },
];

const TEXT_OUT_EXT = /\.(md|txt|html?|csv|json|py|ts|js|mjs|sql|r)$/i;

export function readOutputPlainTexts(folder: string, maxChars = 16_000): { name: string; text: string }[] {
  const outDir = path.join(folder, OUT_DIR_NAME);
  const names = listOutputNames(folder);
  const res: { name: string; text: string }[] = [];
  let left = maxChars;
  for (const name of names) {
    if (left <= 0) break;
    if (!TEXT_OUT_EXT.test(name)) continue;
    try {
      const raw = fs.readFileSync(path.join(outDir, name), "utf8");
      const text = (/\.html?$/i.test(name) ? htmlText(raw) : raw).slice(0, left);
      left -= text.length;
      res.push({ name, text });
    } catch {  }
  }
  return res;
}

const MOCK_RE = /(模拟数据|模拟结果|示例数据|mock\s*data|dummy\s*data|虚拟数据)/i;

export function auditFolderCode(
  folder: string,
  opts: { expectedFiles?: string; extraOutputText?: string; now?: number } = {},
): CodeAuditReport {
  const now = opts.now ?? Date.now();
  const files = listOutputNames(folder);
  const issues: AuditIssue[] = [];

  if (!files.length) {
    issues.push({ severity: "high", source: "code", item: "缺少产出文件", detail: "产出/ 目录里还没有任何可交付文件" });
    return {
      verdict: "incomplete",
      files,
      issues,
      unverifiedQuotes: [],
      unverifiedNumbers: [],
      todoConfirmCount: 0,
      checkedAt: now,
    };
  }

  const expected = String(opts.expectedFiles || "").trim();
  if (expected) {
    for (const f of FORMAT_EXPECTS) {
      if (f.hintRe.test(expected) && !files.some((name) => f.extRe.test(name))) {
        issues.push({
          severity: "high",
          source: "code",
          item: `缺少要求的格式：${f.label}`,
          detail: `任务要求交「${expected}」，但 产出/ 里目前只有：${files.join("、")}`,
        });
      }
    }
  }

  const chk = checkFolder(folder);
  const unverifiedQuotes = chk?.quotes.missing ?? [];
  const unverifiedNumbers = chk?.numbers.missing ?? [];
  if (unverifiedQuotes.length) {
    issues.push({
      severity: unverifiedQuotes.length >= 3 ? "high" : "medium",
      source: "code",
      item: "有引号原话在素材里找不到出处",
      detail: `${unverifiedQuotes.length} 处未核到：${unverifiedQuotes.slice(0, 3).map((q) => `「${q.slice(0, 24)}」`).join("、")}`,
    });
  }
  if (unverifiedNumbers.length) {
    issues.push({
      severity: unverifiedNumbers.length >= 5 ? "high" : "medium",
      source: "code",
      item: "有数字在素材里找不到出处",
      detail: `${unverifiedNumbers.length} 个未核到：${unverifiedNumbers.slice(0, 5).join("、")}`,
    });
  }

  const plains = readOutputPlainTexts(folder);
  const joined = [plains.map((p) => p.text).join("\n"), opts.extraOutputText || ""].join("\n");
  const todoConfirmCount = (joined.match(/【待确认】/g) ?? []).length;
  const hasMock = files.some((n) => /模拟/.test(n)) || MOCK_RE.test(joined);
  if (hasMock) {
    const handoff = readHandoff(folder);
    const rep = readWorkReport(folder);
    const disclosed = /模拟/.test(handoff) || /模拟/.test(rep?.summary || "");
    if (!disclosed) {
      issues.push({
        severity: "high",
        source: "code",
        item: "模拟数据未在交接或收工报告中明示",
        detail: "产出里出现了模拟/示例数据，但 交接.md 与 收工报告.json 都未说明哪些是模拟的",
      });
    }
  }

  const hasHigh = issues.some((i) => i.severity === "high");
  const hasMed = issues.some((i) => i.severity === "medium");
  const verdict: AuditVerdict = hasHigh ? "needs_fix" : hasMed ? "needs_fix" : "pass";

  return {
    verdict,
    files,
    issues,
    unverifiedQuotes,
    unverifiedNumbers,
    todoConfirmCount,
    ...(chk?.pending ? { pendingOffice: true } : {}),
    checkedAt: now,
  };
}

function readSourcesSummary(folder: string, maxChars = 4_000): string {
  for (const rel of [path.join(SOURCES_DIR_NAME, SOURCES_INDEX_NAME), LEGACY_SOURCES_MD]) {
    const p = path.join(folder, rel);
    if (fs.existsSync(p)) {
      try { return fs.readFileSync(p, "utf8").slice(0, maxChars); } catch {  }
    }
  }
  return "";
}

export function writeAuditReport(folder: string, report: DeliverAuditReport): void {
  if (!folder || !fs.existsSync(folder)) return;
  const file = path.join(folder, AUDIT_FILE_NAME);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(report, null, 2), "utf8");
  try { fs.renameSync(tmp, file); } catch { fs.copyFileSync(tmp, file); fs.rmSync(tmp, { force: true }); }
}

export function readAuditReport(folder: string): DeliverAuditReport | null {
  if (!folder) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(folder, AUDIT_FILE_NAME), "utf8")) as DeliverAuditReport;
  } catch {
    return null;
  }
}

export async function auditFolderCrossModel(
  folder: string,
  opts: {
    doerAgentId: string;
    expectedFiles?: string;
    criteria?: readonly string[];
    reviewer?: JudgeChat;
    reviewerName?: string;
    reviewerFamily?: ModelFamily;
    budgetExhausted?: boolean;
    extraOutputText?: string;
    now?: number;
  },
): Promise<DeliverAuditReport> {
  const code = auditFolderCode(folder, {
    expectedFiles: opts.expectedFiles,
    extraOutputText: opts.extraOutputText,
    now: opts.now,
  });

  if (opts.budgetExhausted) {
    const rep: DeliverAuditReport = { ...code, skippedModelReason: "已达授权预算上限，仅完成代码硬核" };
    writeAuditReport(folder, rep);
    return rep;
  }
  if (!opts.reviewer || !code.files.length) {
    const rep: DeliverAuditReport = {
      ...code,
      ...(code.files.length ? { skippedModelReason: "未提供复核模型，仅完成代码硬核" } : {}),
    };
    writeAuditReport(folder, rep);
    return rep;
  }

  const doerFam = modelFamilyOf(opts.doerAgentId);
  const revFam = opts.reviewerFamily ?? modelFamilyOf(opts.reviewerName ?? "");
  const distinctFromDoer = revFam !== doerFam;
  const reviewerInfo = {
    name: opts.reviewerName || "复核模型",
    family: revFam,
    distinctFromDoer,
    ...(!distinctFromDoer ? { warning: `复核模型与执行方同属 ${doerFam} 家族` } : {}),
  };

  const plains = readOutputPlainTexts(folder, 6_000);
  const outputPreview = [
    ...plains.map((p) => `### ${p.name}\n${p.text.slice(0, 2_500)}`),
    ...(opts.extraOutputText ? [`### 提取正文\n${opts.extraOutputText.slice(0, 2_500)}`] : []),
  ].join("\n\n") || `（产出文件：${code.files.join("、")}）`;
  const criteriaText = opts.criteria?.length ? opts.criteria.map((c, i) => `${i + 1}. ${c}`).join("\n") : "（无额外细则，按任务要求与素材真实性复核）";
  const srcText = readSourcesSummary(folder, 3_000);

  const system = "你是严格的交付复核员（与制作人分开）。只核对交付是否满足标准、有无编造、有无遗漏，不重写全文。只输出 JSON：{\"verdict\":\"pass|needs_fix|incomplete\",\"issues\":[{\"severity\":\"high|medium|low\",\"item\":\"简短问题名\",\"detail\":\"具体指出哪里不对\"}]}。";
  const user = `【做成标准】\n${criteriaText}\n\n【素材清单节选】\n${srcText || "（空）"}\n\n【待复核产出】\n${outputPreview}\n\n【代码硬核已发现的问题】\n${code.issues.map((i) => `- [${i.severity}] ${i.item}：${i.detail}`).join("\n") || "（无）"}`;

  let mergedIssues = [...code.issues];
  let modelVerdict: AuditVerdict | null = null;
  try {
    const raw = await opts.reviewer({ system, user, temperature: 0, maxTokens: 500 });
    const parsed = parseJudgeJson<{ verdict?: unknown; issues?: unknown[] }>(raw);
    const v = String(parsed?.verdict ?? "").trim();
    if (v === "pass" || v === "needs_fix" || v === "incomplete") modelVerdict = v;
    if (!modelVerdict) throw new Error("复核未返回有效结论");
    if (Array.isArray(parsed?.issues)) {
      for (const it of parsed.issues.slice(0, 12)) {
        if (!it || typeof it !== "object") continue;
        const o = it as Record<string, unknown>;
        const sev = o.severity === "high" || o.severity === "medium" || o.severity === "low" ? o.severity : "medium";
        const item = String(o.item ?? "").trim().slice(0, 80);
        const detail = String(o.detail ?? "").trim().slice(0, 200);
        if (item) mergedIssues.push({ severity: sev, source: "model", item, detail });
      }
    }
  } catch (e) {
    if (e instanceof TaskLimit) throw e;
    const rep: DeliverAuditReport = {
      ...code,
      reviewer: reviewerInfo,
      skippedModelReason: `复核模型调用失败（保留代码硬核结果）：${e instanceof Error ? e.message : String(e)}`,
    };
    writeAuditReport(folder, rep);
    return rep;
  }

  const anyHigh = mergedIssues.some((i) => i.severity === "high");
  const anyMed = mergedIssues.some((i) => i.severity === "medium");
  let verdict: AuditVerdict = code.verdict;
  if (modelVerdict === "incomplete" || verdict === "incomplete") verdict = "incomplete";
  else if (anyHigh || anyMed || modelVerdict === "needs_fix") verdict = "needs_fix";
  else verdict = "pass";

  const final: DeliverAuditReport = { ...code, verdict, issues: mergedIssues, reviewer: reviewerInfo };
  writeAuditReport(folder, final);
  return final;
}
