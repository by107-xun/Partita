import { parseJudgeJson } from "./parseJudgeJson";
import type { JudgeChat } from "./JudgeChat";

export interface RunningJob {
  goal: string;
  place: string;
}

export type FollowUp =
  | { kind: "revise"; job: number }
  | { kind: "another" };

export async function decideFollowUp(
  chat: JudgeChat, input: { jobs: readonly RunningJob[]; said: string },
): Promise<FollowUp> {
  const jobs = input.jobs;
  if (!jobs.length) return { kind: "another" };
  try {
    const raw = await chat({
      maxTokens: 24, temperature: 0, json: true,
      system: `桌宠手上有活在办，主人又说了一句要它办事的话。判断这句是在【改手上某一件】，还是【另一件事】。只输出一行 JSON。

{"do":"revise","job":编号} —— 他在改手上那件的做法：说原来那样不对，要换内容/换名字/换地方/换办法。
　　离开手上那件就看不懂的话（"换成hello吧""不对，放D盘""名字改一下"）也是这一种。
{"do":"another"} —— 另起一件事，或者在那件之外【再加】一件：
　　自己就能看懂的新交代（"在D盘下个7zip"）
　　"顺便/另外/再/也"加点别的（"顺便把b.txt也建了"）

⚠ 拿不准就选 another。选错 revise 会把主人正在跑的那件活停掉；选 another 最多是多跑一件。`,
      user: `手上在办：\n${jobs.map((j, i) => `${i + 1}. 在 ${j.place}：${j.goal.slice(0, 120)}`).join("\n")}\n主人刚说：${input.said}`,
    });
    const j = parseJudgeJson<{ do?: unknown; job?: unknown }>(raw);
    if (String(j?.do ?? "") !== "revise") return { kind: "another" };
    const n = Number(j?.job);
    if (Number.isInteger(n) && n >= 1 && n <= jobs.length) return { kind: "revise", job: n - 1 };
    return jobs.length === 1 ? { kind: "revise", job: 0 } : { kind: "another" };
  } catch {
    return { kind: "another" };
  }
}
