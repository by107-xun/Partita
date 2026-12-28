import type { JudgeChat } from "./JudgeChat";

export type ReplyExpect = "WAIT" | "CURIOUS" | "CASUAL" | "NONE";

export const FOLLOW_UP_WINDOW: Record<ReplyExpect, readonly [number, number]> = {
  WAIT: [30_000, 2 * 60_000],
  CURIOUS: [3 * 60_000, 10 * 60_000],
  CASUAL: [20 * 60_000, 60 * 60_000],
  NONE: [0, 0],
};

export function followUpDelayMs(level: ReplyExpect, rand: () => number = Math.random): number {
  const [lo, hi] = FOLLOW_UP_WINDOW[level];
  if (hi <= 0) return 0;
  return Math.round(lo + rand() * (hi - lo));
}

const SYS = (name: string) =>
  `你是桌面虚拟伙伴"${name}"。下面是你刚对主人说完的话。
判一件事：**你有多希望他回答你**。只回一个词。

WAIT —— 你在等他回答才能往下做
· 让他二选一、要他确认、问他要一个具体信息（"哪个文件""几点""要我现在弄吗"）
· 你提出要做某件事，等他点头

CURIOUS —— 你是真想知道，但他晚点说也行
· 追问某件事的后续（"那个报错后来解决了吗"）
· 问他的感受/看法，而且你接下来会接着这个聊

CASUAL —— 随口一句，答不答都行
· 寒暄式的关心（"今天还顺利吧""吃了没"）
· 顺口带出的问句，重点其实在你前面说的内容上

NONE —— 根本不用他答
· 你只是在陈述、汇报、附和、道别（"那我先不打扰你了""好的，我记下了"）
· 你自己已经把话说完、没留问题
· 你刚才说的是让他去休息、别熬夜这类——**追着问反而打扰**

只回 WAIT 或 CURIOUS 或 CASUAL 或 NONE。`;

export async function decideReplyExpect(
  chat: JudgeChat, input: { name: string; petLine: string },
): Promise<ReplyExpect> {
  const line = input.petLine.trim();
  if (!line) return "NONE";
  try {
    const out = await chat({
      maxTokens: 4, temperature: 0,
      system: SYS(input.name),
      user: line.slice(0, 300),
    });
    const v = out.toUpperCase();
    if (v.includes("WAIT")) return "WAIT";
    if (v.includes("CURIOUS")) return "CURIOUS";
    if (v.includes("CASUAL")) return "CASUAL";
    return "NONE";
  } catch { return "NONE"; }
}
