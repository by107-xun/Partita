import type { Observation } from "../perception/observations";
import type { LeftThing } from "./ownerGoals";

export const WORK_ACTIVITIES = new Set(["写代码", "敲命令行", "看文档/办公", "搞创作/设计"]);
export const RESIDUE_MIN_STRETCH_MS = 20 * 60_000;
export const DOC_MIN_STRETCH_MS = 30 * 60_000;

export interface ResidueEvidence {
  uncommitted?: number;
  stillOpen: boolean;
  openComments?: number;
  revisions?: number;
  unsaved?: boolean;
  weakMinMs?: number;
  empty?: { parts: number; unit: string; placeholders: number };
  planPending?: readonly string[];
}

export function residueFromLeft(l: LeftThing, ev: ResidueEvidence): { what: string; confidence: number } | null {
  if (!WORK_ACTIVITIES.has(l.activity) || l.stretchMs < RESIDUE_MIN_STRETCH_MS) return null;
  if ((ev.uncommitted ?? 0) > 0) return { what: `${l.detail} 改到一半（${ev.uncommitted} 个文件没提交）`, confidence: 0.8 };
  if (ev.unsaved && ev.stillOpen) return { what: `${l.detail} 改了还没保存`, confidence: 0.8 };
  if (ev.planPending?.length) {
    const p = ev.planPending;
    return { what: `${l.detail} 方案里同一批还有 ${p.length} 项没勾（${p.slice(0, 2).map((t) => `「${t}」`).join("")}${p.length > 2 ? "…" : ""}）`, confidence: 0.6 };
  }
  if ((ev.openComments ?? 0) > 0) return { what: `${l.detail} 还有 ${ev.openComments} 条批注没处理`, confidence: 0.8 };
  if ((ev.revisions ?? 0) > 0) return { what: `${l.detail} 还有 ${ev.revisions} 处修订没接受`, confidence: 0.6 };
  if (ev.empty?.parts) return { what: `${l.detail} 还有 ${ev.empty.parts} ${ev.empty.unit}空着`, confidence: 0.7 };
  if (ev.empty?.placeholders) return { what: `${l.detail} 还有 ${ev.empty.placeholders} 处标着待补`, confidence: 0.6 };
  if (ev.uncommitted === undefined && ev.stillOpen && l.stretchMs >= (ev.weakMinMs ?? DOC_MIN_STRETCH_MS)) return { what: `${l.detail} 做到一半（离开时还开着）`, confidence: 0.5 };
  return null;
}

export function offPcDoing(obs: readonly Pick<Observation, "basis" | "value" | "detail" | "subject" | "kind">[]): string {
  const mine = obs.filter((o) => o.subject === "owner" && o.kind === "activity");
  if (mine.some((o) => o.basis === "scene" && o.value === "上课")) return "上课";
  const phone = mine.find((o) => o.basis === "phone");
  return phone ? `在用手机${phone.detail ? `（${phone.detail}）` : ""}` : "";
}

export function interrupterOf(now: { away: boolean; activity?: string; detail?: string; offPc?: string }): string {
  if (now.away) return now.offPc || "休息";
  if (now.activity && now.detail) return `${now.activity}「${now.detail}」`;
  return now.activity || "别的事";
}

const MAX_REPO_DIRS = 200;
const repoDirs = new Map<string, string>();
export function rememberRepoDir(key: string, dir: string): void {
  if (repoDirs.has(key)) repoDirs.delete(key);
  else if (repoDirs.size >= MAX_REPO_DIRS) {
    const oldest = repoDirs.keys().next().value;
    if (oldest !== undefined) repoDirs.delete(oldest);
  }
  repoDirs.set(key, dir);
}
export function repoDirOf(key: string): string { return repoDirs.get(key) ?? ""; }

export function windowStillOpen(detail: string, windows: readonly { title: string }[]): boolean {
  const d = detail.trim().toLowerCase();
  return d.length >= 2 && windows.some((w) => w.title.toLowerCase().includes(d));
}
