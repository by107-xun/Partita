import { parseJudgeJson } from "./parseJudgeJson";
import type { JudgeChat } from "./JudgeChat";

export interface LoopCapability {
  id: string; name: string; description: string;
  lore?: string;
}

export interface LoopStep {
  capId: string;
  task: string;
  ok: boolean;
  summary: string;
}

export interface LoopDecision {
  done: boolean;
  capId?: string;
  task?: string;
  why: string;
}

export interface LoopJudgeInput {
  goal: string;
  caps: readonly LoopCapability[];
  steps: readonly LoopStep[];
  stepsLeft: number;
}

export function stepsDigest(steps: readonly LoopStep[]): string {
  if (!steps.length) return "（还没查过任何东西）";
  return steps.map((s, i) =>
    `${i + 1}. 用「${s.capId}」去办「${s.task}」→ ${s.ok ? "拿到：" : "没成："}${(s.summary || "（空）").slice(0, 300)}`,
  ).join("\n");
}

export async function decideNextStep(chat: JudgeChat, input: LoopJudgeInput): Promise<LoopDecision> {
  const caps = input.caps;
  if (!caps.length || input.stepsLeft <= 0) return { done: true, why: "没得查了" };

  try {
    const raw = await chat({
      maxTokens: 120, temperature: 0, json: true,
      system: `你在帮桌宠决定「这件事查够了没有」。只输出一行 JSON。

{"done":true,"why":"<一句话说明为什么够了>"} —— 已经拿到足够回答主人的东西了
{"done":false,"cap":"<能力id>","task":"<下一步去办什么，一句话>","why":"<为什么还要再查>"} —— 还差点东西

能用的能力（都只是查看，不会改动任何东西）：
${caps.map((c) => `- id:${c.id}｜「${c.name}」：${c.description || "（没写说明）"}${c.lore ? `　【经验】${c.lore}` : ""}`).join("\n")}

规矩：
· **拿不准就 done。** 多查一步要花钱花时间，少查一步只是答得糙一点——后者划算得多。
· 已经查过的别再查一遍。上面写了"没成"的，换个思路或者换个能力，**别拿同样的办法再试**。
· 还剩 ${input.stepsLeft} 步。快到头时别再铺垫了，有什么说什么。
· cap 只能从上面的清单里挑，别自己编。
· 标了【经验】的是以前实打实撞出来的，比说明靠谱——**别去撞已经知道会撞的墙**。`,
      user: `【主人要办的事】${input.goal}\n\n【已经查过的】\n${stepsDigest(input.steps)}`,
    });
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return { done: true, why: "看不懂它想干嘛，收工" };
    const j = parseJudgeJson(m[0]) as { done?: unknown; cap?: unknown; task?: unknown; why?: unknown };
    const why = typeof j.why === "string" ? j.why.trim().slice(0, 120) : "";
    if (j.done === true) return { done: true, why: why || "够了" };

    const capId = typeof j.cap === "string" ? j.cap : "";
    const task = typeof j.task === "string" ? j.task.trim().slice(0, 300) : "";
    if (!caps.some((c) => c.id === capId) || !task) return { done: true, why: "下一步没说清楚，收工" };
    return { done: false, capId, task, why: why || "还差点东西" };
  } catch {
    return { done: true, why: "问不动了，就用手上这些答" };
  }
}
