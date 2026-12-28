import { execFileSync } from "node:child_process";
import { overlap } from "../observed/revise";
import { planClause, repoPlan } from "./planDoc";
import type { SwitchIn } from "./ownerGoals";
import { appDayKey, appHm } from "../timezone";

export const RESUME_GAP_MS = 30 * 60_000;
export const RESUME_COOLDOWN_MS = 3 * 3600_000;

export function resumeOn(): boolean { return process.env.PARTITA_RESUME === "1"; }

export interface RepoTrail { lastCommit?: { subject: string; at: number }; uncommitted: number }

export function todoAbout(what: string, detail: string): boolean {
  const d = detail.trim();
  if (d.length >= 2 && what.toLowerCase().includes(d.toLowerCase())) return true;
  return overlap(what, d) >= 0.5;
}

const hm = (ms: number, now: number) => {
  const day = (t: number) => appDayKey(t);
  const clock = appHm(ms);
  if (day(ms) === day(now)) return `今天 ${clock}`;
  if (day(ms) === day(now - 86_400_000)) return `昨天 ${clock}`;
  return `${Math.round((now - ms) / 86_400_000)} 天前`;
};

export function resumeLine(i: { sw: SwitchIn; todos: readonly string[]; trail: RepoTrail | null; lastTold?: number; doc?: string; plan?: string }, now: number): string {
  const { sw } = i;
  if (sw.gapMs === null || sw.gapMs < RESUME_GAP_MS) return "";
  if (i.lastTold && now - i.lastTold < RESUME_COOLDOWN_MS) return "";
  const halfway = i.todos.length > 0 || (i.trail?.uncommitted ?? 0) > 0 || !!i.doc || !!i.plan;
  if (!halfway) return "";
  const parts: string[] = [i.doc ? `回到「${sw.detail}」了，${i.doc}` : `回到「${sw.detail}」了，上次是${hm(now - sw.gapMs, now)}`];
  const subject = i.trail?.lastCommit?.subject ?? "";
  if (subject) parts.push(`最后一个提交是「${subject.length > 30 ? `${subject.slice(0, 30)}…` : subject}」`);
  if (i.trail?.uncommitted) parts.push(`还有 ${i.trail.uncommitted} 个文件改了没提交`);
  if (i.plan) parts.push(i.plan);
  let line = parts.join("，");
  if (i.todos.length) line += `；还挂着：${i.todos.slice(0, 2).map((t) => `「${t.slice(0, 24)}」`).join("、")}${i.todos.length > 2 ? ` 等 ${i.todos.length} 件` : ""}`;
  return `${line}。`;
}

export function repoTrail(dir: string): RepoTrail | null {
  if (!dir) return null;
  try {
    const opt = { cwd: dir, encoding: "utf8" as const, timeout: 2000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] as ["ignore", "pipe", "ignore"] };
    const log = execFileSync("git", ["-c", "core.quotepath=off", "log", "-1", "--format=%ct%x09%s"], opt).trim();
    const status = execFileSync("git", ["status", "--porcelain"], opt);
    const tab = log.indexOf("\t");
    const lastCommit = tab > 0 ? { subject: log.slice(tab + 1), at: Number(log.slice(0, tab)) * 1000 } : undefined;
    return { ...(lastCommit ? { lastCommit } : {}), uncommitted: status.split(/\r?\n/).filter((l) => l.trim()).length };
  } catch { return null; }
}

const told = new Map<string, number>();

export function resumeFor(sw: SwitchIn, todos: readonly { what: string }[], repoDir: string, now = Date.now(), doc = ""): string {
  if (!resumeOn()) return "";
  if (sw.gapMs === null || sw.gapMs < RESUME_GAP_MS) return "";
  const mine = todos.map((t) => t.what).filter((w) => todoAbout(w, sw.detail));
  const trail = sw.activity === "敲命令行" || sw.activity === "写代码" ? repoTrail(repoDir) : null;
  const plan = trail ? planClause(repoPlan(repoDir, now - 86_400_000)) : "";
  const line = resumeLine({ sw, todos: mine, trail, lastTold: told.get(sw.key), doc, plan }, now);
  if (line) told.set(sw.key, now);
  else console.log(`[接着办] 回到「${sw.detail}」（隔了 ${Math.round(sw.gapMs / 60_000)} 分钟），没找到半路的痕迹，不说`);
  return line;
}

export function _resetResumeForTest(): void { told.clear(); }
