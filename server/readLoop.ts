import type { JudgeChat } from "./judge/JudgeChat";
import { decideNextStep, type LoopCapability, type LoopStep } from "./judge/loopJudge";

export const MAX_STEPS = 6;
export const MAX_MS = 20000;

export type LoopStopReason =
  | "done"
  | "steps"
  | "time"
  | "aborted"
  | "empty";

export interface ReadLoopDeps {
  chat: JudgeChat;
  caps: readonly LoopCapability[];
  call: (capId: string, task: string) => Promise<{ ok: boolean; text: string }>;
  aborted?: () => boolean;
  now?: () => number;
}

export interface ReadLoopResult {
  steps: LoopStep[];
  stoppedBy: LoopStopReason;
  why: string;
}

export async function runReadLoop(
  goal: string,
  deps: ReadLoopDeps,
  seed: readonly LoopStep[] = [],
): Promise<ReadLoopResult> {
  const now = deps.now ?? (() => Date.now());
  const startedAt = now();
  const steps: LoopStep[] = [...seed];
  if (!deps.caps.length) return { steps, stoppedBy: "empty", why: "没有可用的查看能力" };

  let why = "";
  for (let i = steps.length; i < MAX_STEPS; i++) {
    if (deps.aborted?.()) return { steps, stoppedBy: "aborted", why: "主人开口了" };
    if (now() - startedAt >= MAX_MS) return { steps, stoppedBy: "time", why: "查太久了，先说手上这些" };

    const d = await decideNextStep(deps.chat, {
      goal, caps: deps.caps, steps, stepsLeft: MAX_STEPS - i,
    });
    why = d.why;
    if (d.done || !d.capId || !d.task) return { steps, stoppedBy: "done", why };

    let out: { ok: boolean; text: string };
    try {
      out = await deps.call(d.capId, d.task);
    } catch (e) {
      out = { ok: false, text: e instanceof Error ? e.message : String(e) };
    }
    steps.push({ capId: d.capId, task: d.task, ok: out.ok, summary: (out.text || "").slice(0, 600) });
    if (deps.aborted?.()) return { steps, stoppedBy: "aborted", why: "主人开口了" };
  }
  return { steps, stoppedBy: "steps", why: why || "查了几步，先到这儿" };
}

export function loopInjection(goal: string, r: ReadLoopResult): string {
  if (r.stoppedBy === "aborted") return "";
  if (!r.steps.length) return `【查了一圈】主人想让你${goal}，但你没查出什么。老实说没找到，别编。`;
  const body = r.steps
    .map((s, i) => `${i + 1}. ${s.task}${s.ok ? "" : "（没成）"}：${s.summary || "（空）"}`)
    .join("\n");
  const tail = r.stoppedBy === "steps" || r.stoppedBy === "time"
    ? "\n⚠ 你只查到这儿就停了（查了几步还没查透）。跟主人说清楚这是目前查到的，**别说得像已经查完了**——不够的话可以问他要不要接着查。"
    : "";
  return `【查了几步】主人想让你${goal}。你依次查了：\n${body}${tail}\n` +
    `用你自己的话把【对主人有用的结论】讲出来，别把过程一步步念一遍，也别编里面没有的东西。`;
}
