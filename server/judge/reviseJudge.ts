import { parseJudgeJson } from "./parseJudgeJson";
import type { JudgeChat } from "./JudgeChat";

export type ReviseVerdict =
  | "reject"
  | "revise"
  | "unrelated";

export interface ReviseInput {
  asked: string;
  said: string;
}

export async function decideRevise(chat: JudgeChat, input: ReviseInput): Promise<ReviseVerdict> {
  try {
    const raw = await chat({
      maxTokens: 24, temperature: 0, json: true,
      system: `桌宠刚问主人要一个许可，主人回了一句话。判断这句话是三种里的哪一种，只输出一行 JSON。

{"do":"reject"} —— 他在【不同意这件事】：算了 / 不用了 / 别弄 / 先别 / 停 / 不要
{"do":"revise"} —— 他在【改要求】：不同意原来那样，但说了应该怎么做
　　例：「不对，下到 D 盘」「换个名字」「先备份再改」「用另一个链接」
{"do":"unrelated"} —— 他说的**根本不是这件事**：换话题、闲聊、问别的、自言自语
　　例：「今天好冷」「你几点睡」「刚才那个视频挺好笑」

判别法（按顺序看）：
1. 这句话里有没有【怎么做】的新交代？有 → revise
2. 没有新交代，但明显冲着这件事说"不" → reject
3. 跟这件事对不上 → unrelated

⚠ 拿不准就选 unrelated。选错 revise 会把主人正在跑的活取消掉。`,
      user: `桌宠问的：${input.asked}\n主人回的：${input.said}`,
    });
    const v = String(parseJudgeJson<{ do?: unknown }>(raw)?.do ?? "");
    return v === "reject" || v === "revise" ? v : "unrelated";
  } catch {
    return "unrelated";
  }
}
