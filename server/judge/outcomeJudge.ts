import { parseJudgeJson } from "./parseJudgeJson";
import type { JudgeChat } from "./JudgeChat";

export type WorkOutcomeKind =
  | "done"
  | "asked_back"
  | "refused"
  | "unclear";

export interface WorkOutcome {
  kind: WorkOutcomeKind;
  why: string;
}

export function outcomeIsDone(o: WorkOutcome): boolean { return o.kind === "done"; }

const SYSTEM = [
  "你在读一个命令行智能体跑完之后留下的输出，判断它【到底有没有把活干了】。",
  "",
  "只输出 JSON：{\"kind\":\"done|asked_back|refused|unclear\",\"why\":\"一句话依据\"}",
  "",
  "done      = 输出里明确说它做了、并且做完了（建了文件、改了内容、跑完了流程）。",
  "asked_back= 它在反问、要更多信息、请你补充，没有动手。",
  "refused   = 它说自己做不了：没权限、超出范围、环境不允许、工具缺失。",
  "unclear   = 输出是空的、只有警告、或者看不出到底做没做。",
  "",
  "★ 判 done 要谨慎：**只有输出里真的说了「做完了」才算**。",
  "  它说「我马上建」「我这就去做」「告诉我之后我就建」——那都是没做，算 asked_back。",
  "  拿不准就填 unclear，不许往 done 上靠。",
  "  ⚠ 长输出（如网页正文、列表或表格）中间可能因摘要窗省略了一段（标注「中间长内容省略」），只要首尾已经明确汇报完成了读取/操作并展示了实际结果，仍判 done，绝不因省略号或长表格而误判成 asked_back。",
  "why 用中文，直接引它自己的话最好（比如：它说被权限挡住了，够不到桌面）。",
  "",
  "★ 有时还会给你「它这一趟实际写下的文件」—— 那是代码查过磁盘的（这一趟里新写的、现在还在），比它嘴上说的可靠。",
  "  交代的活要的就是这样一份东西、而这里有对得上的 → 算 done，就算它最后一句话只是过程叙述、甚至是英文；",
  "  why 就写「它写好了 某文件」。对不上（比如只有临时脚本）就照上面的规矩判。",
].join("\n");

export function prepareOutcomeOutput(raw: string, maxChars = 3600): string {
  const s = (raw || "").trim();
  if (s.length <= maxChars) return s;
  const head = Math.floor(maxChars * 0.52);
  const tail = maxChars - head;
  return `${s.slice(0, head).trimEnd()}\n\n……（中间长内容省略，共 ${s.length} 字，非输出中断）……\n\n${s.slice(-tail).trimStart()}`;
}

export async function judgeWorkOutcome(
  chat: JudgeChat, input: { task: string; output: string; written?: readonly string[] },
): Promise<WorkOutcome> {
  const output = (input.output || "").trim();
  const written = (input.written ?? []).filter(Boolean).slice(0, 8);
  if (!output && !written.length) return { kind: "unclear", why: "它一个字都没输出" };
  try {
    const snippet = prepareOutcomeOutput(output);
    const raw = await chat({
      maxTokens: 160, temperature: 0, json: true,
      system: SYSTEM,
      user: `交代它的活：${(input.task || "（没写）").slice(0, 300)}\n\n它的输出：\n${snippet || "（没说话）"}`
        + (written.length ? `\n\n它这一趟实际写下的文件（代码查过磁盘）：\n${written.map((w) => `· ${w}`).join("\n")}` : ""),
    });
    const j = parseJudgeJson(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as Partial<WorkOutcome>;
    const kind = j.kind === "done" || j.kind === "asked_back" || j.kind === "refused" ? j.kind : "unclear";
    return { kind, why: String(j.why || "").trim().slice(0, 160) || "看不出它做没做" };
  } catch {
    return { kind: "unclear", why: "这次没看明白它的输出" };
  }
}
