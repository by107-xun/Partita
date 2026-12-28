import type { JudgeChat } from "./judge/JudgeChat";
import { distillLore, worthDistilling, type LoreInput } from "./judge/loreJudge";
import { addLore, bumpLore, loreFor, loreLine } from "./worklog";

export { loreLine, loreFor };

export interface RunOutcome extends Omit<LoreInput, "known"> {
  badFeedback?: boolean;
  retries?: number;
}

export async function learnFromRun(chat: JudgeChat, run: RunOutcome): Promise<string> {
  try {
    if (!run.capId) return "";
    if (!worthDistilling({ ok: run.ok, badFeedback: run.badFeedback, retries: run.retries })) return "";

    const known = loreFor(run.capId);
    const r = await distillLore(chat, { ...run, known: known.map((k) => k.note) });
    if (r.kind === "same") {
      const hit = known[r.index];
      if (hit) bumpLore(hit.id);
      return hit?.note ?? "";
    }
    if (r.kind === "new") { addLore(run.capId, r.note); return r.note; }
    return "";
  } catch { return ""; }
}

export function topLore(capId: string): string {
  return loreFor(capId)[0]?.note ?? "";
}

let learnQueue: Promise<unknown> = Promise.resolve();
export function learnLater(chat: JudgeChat, run: RunOutcome): void {
  learnQueue = learnQueue
    .then(() => learnFromRun(chat, run))
    .then((note) => { if (note) console.log(`[心得]「${run.capName}」→ ${note}`); })
    .catch(() => {  });
}

export function skillLoreId(skillId: string): string {
  return `work:${skillId}`;
}

export type DeliverKind = "ppt" | "word" | "excel" | "code" | "general";

export function deliverKindOf(hint: string): DeliverKind {
  const s = String(hint || "").toLowerCase();
  if (/\b(pptx?|slides?)\b|演示|汇报|课件|答辩/.test(s)) return "ppt";
  if (/\b(xlsx?|csv)\b|表格|汇总表|统计表|清单|数据表/.test(s)) return "excel";
  if (/\b(docx?|pdf)\b|报告|文档|总结|纪要|方案|论文|说明书/.test(s)) return "word";
  if (/\b(py|ts|js|mjs|sql|sh|ps1|ipynb)\b|代码|脚本|程序|爬虫|分析脚本/.test(s)) return "code";
  return "general";
}

export function deliverLoreId(kind: DeliverKind): string {
  return `deliver:${kind}`;
}

export function deliverLoreNotes(hint: string, limit = 3): string[] {
  const kind = deliverKindOf(hint);
  const specific = loreFor(deliverLoreId(kind)).map((x) => x.note);
  const general = kind === "general" ? [] : loreFor(deliverLoreId("general")).map((x) => x.note);
  return [...new Set([...specific, ...general])].slice(0, limit);
}
