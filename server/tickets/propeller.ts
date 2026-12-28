import fs from "node:fs";
import { type WorkReport, type WorkReportAsk, twoRunsWithoutProgress } from "../appTasks/report";
import { dataPath } from "../paths";
import type { TicketAuth, TicketLongrun } from "./longrun";
import type { IncomingRouteKind } from "./routeShadow";
import type { TicketOwner, TicketWaitingFor } from "./stage";

export type PropellerTrigger =
  | { kind: "clock"; now: number }
  | {
      kind: "incoming";
      now: number;
      event: IncomingRouteKind;
      lowConfidence?: boolean;
      revisionAccepted?: boolean;
      summary?: string;
    }
  | { kind: "report"; now: number; report: WorkReport; history: readonly WorkReport[] };

export type PropellerAction =
  | "run_again"
  | "verify_output"
  | "ask_owner"
  | "wait"
  | "pause_fuse"
  | "stop_cancelled"
  | "noop";

export interface PropellerDecision {
  action: PropellerAction;
  reason: string;
  nextOwner?: TicketOwner;
  nextWaitingFor?: TicketWaitingFor;
  ask?: WorkReportAsk;
  fuse?: "budget" | "no_progress";
}

export interface PropellerLogRow {
  at: number;
  ticketId: string;
  trigger: PropellerTrigger["kind"];
  action: PropellerAction;
  reason: string;
  fuse?: "budget" | "no_progress";
}

export function checkBudgetFuse(auth: TicketAuth | undefined, now: number): string | null {
  if (!auth) return null;
  if (auth.runsUsed >= auth.maxRuns) {
    return `已达到授权上限（${auth.runsUsed}/${auth.maxRuns} 趟），推进器已自动停下`;
  }
  if (auth.maxSpendYuan !== undefined && auth.maxSpendYuan > 0 && (auth.spendYuan ?? 0) >= auth.maxSpendYuan) {
    return `已达到授权预算上限（¥${auth.spendYuan ?? 0}/¥${auth.maxSpendYuan}），推进器已自动停下`;
  }
  if (auth.until !== undefined && now > auth.until) {
    return "授权有效期已过，推进器已自动停下";
  }
  return null;
}

export function decidePropellerStep(
  state: Pick<TicketLongrun, "auth" | "waitingFor" | "pendingApproval">,
  trigger: PropellerTrigger,
): PropellerDecision {
  const auth = state.auth;

  if (state.pendingApproval && trigger.kind !== "incoming") {
    return {
      action: "ask_owner",
      reason: state.pendingApproval.reason,
      nextOwner: "我",
      nextWaitingFor: { who: "我", reason: state.pendingApproval.reason },
    };
  }

  if (trigger.kind === "incoming") {
    if (trigger.event === "unrelated") return { action: "noop", reason: "消息与本单无关" };
    if (trigger.lowConfidence) {
      const reason = `收到可能相关的消息（把握低，未自动处理）：${trigger.summary || trigger.event}`;
      return { action: "ask_owner", reason, nextOwner: "我", nextWaitingFor: { who: "我", reason } };
    }
    if (trigger.event === "cancel") {
      return {
        action: "stop_cancelled",
        reason: `收到取消通知（${trigger.summary || "对方说不用做了"}），已自动停下并保留已有产出，待你确认销账`,
        nextOwner: "我",
        nextWaitingFor: { who: "我", reason: "对方说不用做了，等你确认销账" },
      };
    }
    if (state.pendingApproval) {
      return { action: "ask_owner", reason: state.pendingApproval.reason, nextOwner: "我", nextWaitingFor: { who: "我", reason: state.pendingApproval.reason } };
    }
    if (trigger.event === "revise_criteria" && !trigger.revisionAccepted) {
      const reason = "交办人改要求未通过安全校验，转你确认";
      return { action: "ask_owner", reason, nextOwner: "我", nextWaitingFor: { who: "我", reason } };
    }
    const fuseWhy = checkBudgetFuse(auth, trigger.now);
    if (fuseWhy) {
      return { action: "pause_fuse", fuse: "budget", reason: fuseWhy, nextOwner: "我", nextWaitingFor: { who: "我", reason: fuseWhy } };
    }
    if (auth?.allowAutoContinue) {
      const label = trigger.event === "revise_criteria" ? "交办人已按四条限制更新要求"
        : trigger.event === "answer_waiting" ? "等到的回复已到位"
        : "新材料已放进任务文件夹";
      return { action: "run_again", reason: `${label}，在授权范围内自动继续下一趟`, nextOwner: "它" };
    }
    const reason = `收到${trigger.event === "revise_criteria" ? "要求变更" : "新进展"}（未开自动续跑，等你点接着做）`;
    return { action: "ask_owner", reason, nextOwner: "我", nextWaitingFor: { who: "我", reason } };
  }

  if (trigger.kind === "clock") {
    const wf = state.waitingFor;
    if (!wf?.until || wf.until > trigger.now) return { action: "noop", reason: "还没到等待时刻" };
    const fuseWhy = checkBudgetFuse(auth, trigger.now);
    if (fuseWhy) {
      return { action: "pause_fuse", fuse: "budget", reason: fuseWhy, nextOwner: "我", nextWaitingFor: { who: "我", reason: fuseWhy } };
    }
    if (auth?.allowAutoContinue && wf.who === "它") {
      return { action: "run_again", reason: `等待时刻已到（${wf.reason}），在授权范围内自动继续`, nextOwner: "它" };
    }
    const reason = `已到约定时间（${wf.reason}），提醒你推进或确认`;
    return { action: "ask_owner", reason, nextOwner: "我", nextWaitingFor: { who: "我", reason } };
  }

  const { report, history, now } = trigger;
  if (report.status === "done") {
    return {
      action: "verify_output",
      reason: `本趟已交出产出（${report.produced.join("、") || "见产出目录"}），转入交付自查与核对`,
      nextOwner: "我",
      nextWaitingFor: { who: "我", reason: "产出待自查与核对后交出" },
    };
  }
  if (report.status === "need_input") {
    const q = report.ask ?? report.missing?.[0];
    const reason = q ? `需要你补一项：${q.text}${q.who ? `（可找 ${q.who}）` : ""}` : (report.summary || "需要你补充信息");
    return {
      action: "ask_owner",
      reason,
      ...(q ? { ask: q } : {}),
      nextOwner: "我",
      nextWaitingFor: { who: "我", reason },
    };
  }
  if (report.status === "waiting_external") {
    const reason = report.waiting?.reason || report.summary || "等对方反馈";
    return {
      action: "wait",
      reason,
      nextOwner: "对方",
      nextWaitingFor: { who: "对方", reason, ...(report.waiting?.until ? { until: report.waiting.until } : {}) },
    };
  }
  if (report.status === "blocked" || report.status === "failed") {
    const reason = `${report.status === "blocked" ? "被卡住了" : "执行失败"}：${report.summary || "无详情"}，退回给你处理`;
    return { action: "ask_owner", reason, nextOwner: "我", nextWaitingFor: { who: "我", reason } };
  }

  const fuseWhy = checkBudgetFuse(auth, now);
  if (fuseWhy) {
    return { action: "pause_fuse", fuse: "budget", reason: fuseWhy, nextOwner: "我", nextWaitingFor: { who: "我", reason: fuseWhy } };
  }
  const withLatest = history.length && history[history.length - 1].at === report.at ? history : [...history, report];
  if (twoRunsWithoutProgress(withLatest)) {
    const reason = "连续两趟收工报告均无实质产出进展，触发防空转保险丝，交回给你确认";
    return { action: "pause_fuse", fuse: "no_progress", reason, nextOwner: "我", nextWaitingFor: { who: "我", reason } };
  }
  if (auth?.allowAutoContinue) {
    return { action: "run_again", reason: `本趟有进展（${report.produced.join("、") || report.summary}），继续下一趟`, nextOwner: "它" };
  }
  const reason = `本趟已完成阶段进展（${report.summary || "见交接"}），未开自动续跑，等你决定是否继续`;
  return { action: "ask_owner", reason, nextOwner: "我", nextWaitingFor: { who: "我", reason } };
}

let logFileOverride: string | null = null;
export function _setPropellerLogFileForTest(p: string | null): void { logFileOverride = p; }
const logFile = () => logFileOverride ?? dataPath("propeller-log.jsonl");

export function evaluateAndLogPropeller(
  ticketId: string,
  state: Pick<TicketLongrun, "auth" | "waitingFor" | "pendingApproval">,
  trigger: PropellerTrigger,
): PropellerDecision {
  const decision = decidePropellerStep(state, trigger);
  const row: PropellerLogRow = {
    at: trigger.now,
    ticketId,
    trigger: trigger.kind,
    action: decision.action,
    reason: decision.reason,
    ...(decision.fuse ? { fuse: decision.fuse } : {}),
  };
  try {
    fs.appendFileSync(logFile(), `${JSON.stringify(row)}\n`, "utf8");
  } catch (e) {
    console.warn("[推进器] 日志没写上（不影响运行）：", e instanceof Error ? e.message : e);
  }
  return decision;
}

export function readPropellerLog(limit = 50): PropellerLogRow[] {
  try {
    const lines = fs.readFileSync(logFile(), "utf8").split(/\r?\n/).filter((l) => l.trim());
    return lines.slice(-limit).flatMap((l) => {
      try { return [JSON.parse(l) as PropellerLogRow]; } catch { return []; }
    });
  } catch {
    return [];
  }
}
