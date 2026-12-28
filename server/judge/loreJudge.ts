import type { JudgeChat } from "./JudgeChat";

export interface LoreInput {
  capId: string;
  capName: string;
  description?: string;
  task: string;
  usedArgs?: string;
  ok: boolean;
  outcome: string;
  known?: readonly string[];
}

export type LoreResult =
  | { kind: "none" }
  | { kind: "new"; note: string }
  | { kind: "same"; index: number };

export async function distillLore(chat: JudgeChat, input: LoreInput): Promise<LoreResult> {
  try {
    const raw = await chat({
      maxTokens: 120, temperature: 0,
      system: `桌宠刚用完一个工具。你要从这次经历里提炼一条【下次还用得上】的用法心得。

只输出下面三种之一：
· 这条心得本身（一句话，40 字以内）—— 学到了新东西
· SAME:<编号> —— 这次撞的就是"已经知道的"里的第几条，一个字都不用改
· NONE —— 没什么下次用得上的

【什么算心得·必须是换个场景还成立的】
· 参数该怎么填才对（"路径要用绝对路径，相对路径它不认"）
· 什么情况下会失败／超时（"文件超过几 MB 就会超时，先看大小"）
· 该先做什么再做什么（"得先列目录拿到真实文件名，直接猜名字读不到"）
· 这个工具的能力边界（"它只能读文本，图片得换另一个"）

【什么不算·这些一律 NONE】
· 一次性事实：那个文件不存在／今天网断了／主人的合同在 D 盘
· 这次任务本身的结论：找到了三个文件／那份文档说了什么
· 空话：要仔细检查参数／要注意错误处理
· 已经知道的（下面列了），**别换个说法再说一遍**——那种情况输出 SAME:<编号>

拿不准就 NONE。**心得表里多一条废话，判断器以后每次都要读一遍。**`,
      user: [
        `工具：「${input.capName}」（${input.capId}）`,
        input.description ? `它的说明：${input.description}` : "",
        `这次想办：${input.task}`,
        input.usedArgs ? `实际传的参数：${input.usedArgs}` : "",
        `结果：${input.ok ? "成了" : "没成"}——${(input.outcome || "（没说什么）").slice(0, 500)}`,
        input.known?.length ? `已经知道的心得（意思一样就回 SAME:编号）：\n${input.known.map((k, i) => `${i}. ${k}`).join("\n")}` : "",
      ].filter(Boolean).join("\n"),
    });
    const t = raw.trim().replace(/^[·\-*\s]+/, "").replace(/^["'「『]+|["'」』]+$/g, "");
    const same = t.match(/^SAME\s*[:：]\s*(\d+)/i);
    if (same) {
      const i = Number(same[1]);
      return i >= 0 && i < (input.known?.length ?? 0) ? { kind: "same", index: i } : { kind: "none" };
    }
    if (!t || /^NONE$/i.test(t) || t.length > 80) return { kind: "none" };
    if (/^(无|没有|暂无|没什么|不需要|N\/?A)$/i.test(t)) return { kind: "none" };
    return { kind: "new", note: t };
  } catch { return { kind: "none" }; }
}

export function worthDistilling(opts: { ok: boolean; badFeedback?: boolean; retries?: number }): boolean {
  if (!opts.ok) return true;
  if (opts.badFeedback) return true;
  return (opts.retries ?? 0) >= 2;
}
