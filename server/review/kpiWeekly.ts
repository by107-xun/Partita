import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { estimateCostCny } from "../budgetGuard";
import { readCorrectionStats } from "./feedbackCapture";
import { summarizeJudgeCalibration } from "../judge/calibration";
import { dataPath } from "../paths";

export interface WeeklyKpiPaths {
  memoryDbPath?: string;
  worklogDbPath?: string;
  reactionsPath?: string;
  decisionsPath?: string;
  logDir?: string;
  feedbackFile?: string;
}

export interface ProactiveAcceptanceKpi {
  replied: number;
  annoyed: number;
  ignored: number;
  settled: number;
  reactionAcceptanceRate: number | null;
  annoyedRate: number | null;
  offerYes: number;
  offerNo: number;
  offerAcceptanceRate: number | null;
  headlineRate: number | null;
}

export interface TodoAccuracyKpi {
  done: number;
  dropped: number;
  invalid: number;
  open: number;
  closedTotal: number;
  accuracyRate: number | null;
}

export interface HelpFirstPassKpi {
  totalGroups: number;
  firstPassDone: number;
  firstPassRate: number | null;
  totalTaskRuns: number;
  taskDoneRuns: number;
  toolRunsTotal: number;
  toolRunsOk: number;
  toolSuccessRate: number | null;
}

export interface LatencyKpi {
  sampleCount: number;
  p50Ms: number | null;
  p95Ms: number | null;
  avgMs: number | null;
  toolSampleCount: number;
  logSampleCount: number;
}

export interface TokenDailyCostKpi {
  windowDays: number;
  activeDays: number;
  totalCalls: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalCachedTokens: number;
  cacheHitRate: number | null;
  totalCostCny: number;
  avgDailyCostCny: number;
  avgActiveDayCostCny: number;
}

export interface WeeklyKpiReport {
  generatedAt: string;
  windowDays: number;
  sinceDay: string;
  untilDay: string;
  proactiveAcceptance: ProactiveAcceptanceKpi;
  todoAccuracy: TodoAccuracyKpi;
  helpFirstPass: HelpFirstPassKpi;
  latency: LatencyKpi;
  tokenDailyCost: TokenDailyCostKpi;
  feedbackEvalCount: number;
  judgeCalibrationSamples: number;
}

function shanghaiDay(ms: number): string {
  return new Date(ms).toLocaleDateString("sv", { timeZone: "Asia/Shanghai" });
}

export function percentile(sorted: readonly number[], p: number): number | null {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return Math.round(sorted[idx]);
}

function roundRate(num: number, den: number): number | null {
  if (den <= 0) return null;
  return Number((num / den).toFixed(4));
}

export function extractLatencySamplesFromLogs(lines: readonly string[]): number[] {
  const out: number[] = [];
  const msRe = /(?:耗时|延迟|首字|首包|ttfb|latency)\s*[:：=]?\s*(\d+(?:\.\d+)?)\s*ms\b/i;
  const secRe = /(?:耗时|延迟|首字|首包|加载耗时)\s*[:：=]?\s*(\d+(?:\.\d+)?)\s*s\b/i;
  for (const line of lines) {
    const mMs = msRe.exec(line);
    if (mMs) {
      const v = Number(mMs[1]);
      if (Number.isFinite(v) && v > 0 && v <= 300_000) out.push(v);
      continue;
    }
    const mSec = secRe.exec(line);
    if (mSec) {
      const v = Number(mSec[1]) * 1000;
      if (Number.isFinite(v) && v > 0 && v <= 300_000) out.push(v);
    }
  }
  return out;
}

export function computeWeeklyHealthKpis(opts: {
  days?: number;
  nowMs?: number;
  paths?: WeeklyKpiPaths;
} = {}): WeeklyKpiReport {
  const windowDays = Math.max(1, Math.min(90, Math.round(opts.days ?? 7)));
  const nowMs = opts.nowMs ?? Date.now();
  const untilDay = shanghaiDay(nowMs);
  const sinceMs = Date.parse(`${untilDay}T00:00:00+08:00`) - (windowDays - 1) * 86_400_000;
  const sinceDay = shanghaiDay(sinceMs);
  const sinceIso = new Date(sinceMs).toISOString();

  const p = {
    memoryDbPath: opts.paths?.memoryDbPath ?? dataPath("memory.db"),
    worklogDbPath: opts.paths?.worklogDbPath ?? dataPath("worklog.db"),
    reactionsPath: opts.paths?.reactionsPath ?? dataPath("proactive-reactions.json"),
    decisionsPath: opts.paths?.decisionsPath ?? dataPath("owner-decisions.jsonl"),
    logDir: opts.paths?.logDir ?? dataPath("logs"),
    feedbackFile: opts.paths?.feedbackFile,
  };

  let replied = 0, annoyed = 0, ignored = 0;
  try {
    if (fs.existsSync(p.reactionsPath)) {
      const arr = JSON.parse(fs.readFileSync(p.reactionsPath, "utf8")) as Array<{ at?: number; outcome?: string }>;
      if (Array.isArray(arr)) {
        for (const r of arr) {
          if (typeof r?.at !== "number" || r.at < sinceMs || r.at > nowMs) continue;
          if (r.outcome === "replied") replied++;
          else if (r.outcome === "annoyed") annoyed++;
          else if (r.outcome === "ignored") ignored++;
        }
      }
    }
  } catch {  }

  let offerYes = 0, offerNo = 0;
  try {
    if (fs.existsSync(p.decisionsPath)) {
      for (const line of fs.readFileSync(p.decisionsPath, "utf8").split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const d = JSON.parse(line) as { at?: string; kind?: string; choice?: string; dryRun?: boolean };
          if (!d.at || d.at < sinceIso) continue;
          if (d.kind === "work_offer" || d.kind === "todo_offer") {
            if (d.choice === "yes" && !d.dryRun) offerYes++;
            else if (d.choice === "no") offerNo++;
          }
        } catch {  }
      }
    }
  } catch {  }

  const settled = replied + annoyed + ignored;
  const reactionAcceptanceRate = roundRate(replied, settled);
  const offerAcceptanceRate = roundRate(offerYes, offerYes + offerNo);
  const proactiveAcceptance: ProactiveAcceptanceKpi = {
    replied,
    annoyed,
    ignored,
    settled,
    reactionAcceptanceRate,
    annoyedRate: roundRate(annoyed, settled),
    offerYes,
    offerNo,
    offerAcceptanceRate,
    headlineRate: reactionAcceptanceRate ?? offerAcceptanceRate,
  };

  let done = 0, dropped = 0, invalid = 0, open = 0;
  let totalCalls = 0, totalPromptTokens = 0, totalCompletionTokens = 0, totalCachedTokens = 0;
  let totalCostCny = 0;
  const activeDaySet = new Set<string>();

  try {
    if (fs.existsSync(p.memoryDbPath)) {
      const db = new Database(p.memoryDbPath, { readonly: true, fileMustExist: true });
      try {
        const todoRows = db.prepare(
          `SELECT state, origin FROM todos WHERE (created_at >= ? OR (closed_at IS NOT NULL AND closed_at >= ?))`,
        ).all(sinceIso, sinceIso) as Array<{ state: string; origin: string }>;
        for (const row of todoRows) {
          if (row.origin === "told") continue;
          if (row.state === "done") done++;
          else if (row.state === "dropped") dropped++;
          else if (row.state === "invalid") invalid++;
          else if (row.state === "open") open++;
        }
      } catch {  }

      try {
        const usageRows = db.prepare(
          `SELECT day, model, calls, prompt_tokens, completion_tokens, cached_tokens FROM usage_daily WHERE day >= ? AND day <= ?`,
        ).all(sinceDay, untilDay) as Array<{
          day: string;
          model: string;
          calls: number;
          prompt_tokens: number;
          completion_tokens: number;
          cached_tokens: number;
        }>;
        for (const r of usageRows) {
          activeDaySet.add(r.day);
          totalCalls += Number(r.calls || 0);
          totalPromptTokens += Number(r.prompt_tokens || 0);
          totalCompletionTokens += Number(r.completion_tokens || 0);
          totalCachedTokens += Number(r.cached_tokens || 0);
          totalCostCny += estimateCostCny(
            Number(r.prompt_tokens || 0),
            Number(r.completion_tokens || 0),
            Number(r.cached_tokens || 0),
            r.model || "deepseek-chat",
          );
        }
      } catch {  }
      db.close();
    }
  } catch {  }

  const closedTotal = done + dropped + invalid;
  const todoAccuracy: TodoAccuracyKpi = {
    done,
    dropped,
    invalid,
    open,
    closedTotal,
    accuracyRate: roundRate(done, closedTotal),
  };

  const activeDays = activeDaySet.size;
  const tokenDailyCost: TokenDailyCostKpi = {
    windowDays,
    activeDays,
    totalCalls,
    totalPromptTokens,
    totalCompletionTokens,
    totalCachedTokens,
    cacheHitRate: roundRate(totalCachedTokens, totalPromptTokens),
    totalCostCny: Number(totalCostCny.toFixed(4)),
    avgDailyCostCny: Number((totalCostCny / windowDays).toFixed(4)),
    avgActiveDayCostCny: activeDays > 0 ? Number((totalCostCny / activeDays).toFixed(4)) : 0,
  };

  const toolLatencies: number[] = [];
  let totalTaskRuns = 0, taskDoneRuns = 0;
  let totalGroups = 0, firstPassDone = 0;
  let toolRunsTotal = 0, toolRunsOk = 0;

  try {
    if (fs.existsSync(p.worklogDbPath)) {
      const wdb = new Database(p.worklogDbPath, { readonly: true, fileMustExist: true });
      try {
        const tasks = wdb.prepare(
          `SELECT id, skill_id, input, status, route_id, started_at FROM work_tasks WHERE started_at >= ? ORDER BY id ASC`,
        ).all(sinceIso) as Array<{
          id: number;
          skill_id: string;
          input: string;
          status: string;
          route_id?: string;
          started_at: string;
        }>;
        const groups = new Map<string, Array<{ status: string }>>();
        for (const t of tasks) {
          if (t.status === "running" || t.status === "queued") continue;
          totalTaskRuns++;
          if (t.status === "done") taskDoneRuns++;
          const gKey = (t.route_id && t.route_id.trim())
            ? `route:${t.route_id.trim()}`
            : `task:${t.skill_id}:${String(t.input || "").trim().slice(0, 60).toLowerCase()}`;
          const arr = groups.get(gKey) ?? [];
          arr.push({ status: t.status });
          groups.set(gKey, arr);
        }
        totalGroups = groups.size;
        for (const runs of groups.values()) {
          if (runs.length > 0 && runs[0].status === "done") firstPassDone++;
        }
      } catch {  }

      try {
        const trs = wdb.prepare(
          `SELECT ok, ms FROM tool_runs WHERE at >= ?`,
        ).all(sinceMs) as Array<{ ok: number; ms: number }>;
        for (const r of trs) {
          toolRunsTotal++;
          if (r.ok === 1) toolRunsOk++;
          if (typeof r.ms === "number" && Number.isFinite(r.ms) && r.ms > 0 && r.ms <= 300_000) {
            toolLatencies.push(r.ms);
          }
        }
      } catch {  }
      wdb.close();
    }
  } catch {  }

  const logLines: string[] = [];
  try {
    if (fs.existsSync(p.logDir)) {
      const files = fs.readdirSync(p.logDir).filter((f) => /^brain-\d{4}-\d{2}-\d{2}\.log$/.test(f)).sort();
      for (const f of files) {
        const day = f.slice("brain-".length, -".log".length);
        if (day < sinceDay || day > untilDay) continue;
        try {
          logLines.push(...fs.readFileSync(path.join(p.logDir, f), "utf8").split(/\r?\n/));
        } catch {  }
      }
    }
  } catch {  }
  const logLatencies = extractLatencySamplesFromLogs(logLines);
  const allLatencies = [...toolLatencies, ...logLatencies].sort((a, b) => a - b);

  const helpFirstPass: HelpFirstPassKpi = {
    totalGroups,
    firstPassDone,
    firstPassRate: roundRate(firstPassDone, totalGroups),
    totalTaskRuns,
    taskDoneRuns,
    toolRunsTotal,
    toolRunsOk,
    toolSuccessRate: roundRate(toolRunsOk, toolRunsTotal),
  };

  const latency: LatencyKpi = {
    sampleCount: allLatencies.length,
    p50Ms: percentile(allLatencies, 0.5),
    p95Ms: percentile(allLatencies, 0.95),
    avgMs: allLatencies.length ? Math.round(allLatencies.reduce((s, v) => s + v, 0) / allLatencies.length) : null,
    toolSampleCount: toolLatencies.length,
    logSampleCount: logLatencies.length,
  };

  const feedbackStats = readCorrectionStats(p.feedbackFile);
  const calibSummary = summarizeJudgeCalibration();

  return {
    generatedAt: new Date(nowMs).toISOString(),
    windowDays,
    sinceDay,
    untilDay,
    proactiveAcceptance,
    todoAccuracy,
    helpFirstPass,
    latency,
    tokenDailyCost,
    feedbackEvalCount: feedbackStats.total,
    judgeCalibrationSamples: calibSummary.totalSamples,
  };
}

const pct = (v: number | null): string => (v === null ? "样本不足" : `${(v * 100).toFixed(1)}%`);

export function formatWeeklyKpiLines(r: WeeklyKpiReport): string[] {
  const pa = r.proactiveAcceptance;
  const td = r.todoAccuracy;
  const hp = r.helpFirstPass;
  const lt = r.latency;
  const tk = r.tokenDailyCost;
  return [
    `  1) 主动打扰接纳率：${pct(pa.headlineRate)}`
      + `（主动开口 回了 ${pa.replied} / 嫌烦 ${pa.annoyed} / 未回 ${pa.ignored}；提议接受 ${pa.offerYes}/${pa.offerYes + pa.offerNo} = ${pct(pa.offerAcceptanceRate)}）`,
    `  2) 待办核销准确率：${pct(td.accuracyRate)}`
      + `（自动待办 完成 ${td.done} / 放弃 ${td.dropped} / 无效 ${td.invalid}，另在办 ${td.open}）`,
    `  3) 帮办一次通过率：${pct(hp.firstPassRate)}`
      + `（首跑即成 ${hp.firstPassDone}/${hp.totalGroups} 组；工具执行成功 ${hp.toolRunsOk}/${hp.toolRunsTotal} = ${pct(hp.toolSuccessRate)}）`,
    `  4) 延迟 P50 / P95：${lt.p50Ms !== null ? `${lt.p50Ms}ms / ${lt.p95Ms}ms` : "样本不足"}`
      + `（均值 ${lt.avgMs !== null ? `${lt.avgMs}ms` : "—"}，共 ${lt.sampleCount} 样本：工具 ${lt.toolSampleCount} + 日志 ${lt.logSampleCount}）`,
    `  5) Token 日均成本：¥${tk.avgDailyCostCny.toFixed(3)}/天`
      + `（窗口 ${tk.windowDays} 天总计 ¥${tk.totalCostCny.toFixed(3)}，活跃 ${tk.activeDays} 天均 ¥${tk.avgActiveDayCostCny.toFixed(3)}/天，调用 ${tk.totalCalls} 次，缓存命中 ${pct(tk.cacheHitRate)}）`,
    `  · 配套观测：匿名纠偏样例 ${r.feedbackEvalCount} 条｜本地判断分布样本 ${r.judgeCalibrationSamples} 条`,
  ];
}
