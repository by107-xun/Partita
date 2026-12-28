import { explicitlyJoking, generalTeaching, ownLineClaims, unclaimedInvitation } from "./ownLine";
import type { JudgeChat } from "../judge/JudgeChat";
import { whatFits } from "../sessions/logic";
import type { OwnerQuote, QuotePiece } from "../screenrec/ownerQuotes";

export function offlineSpokenTodos(lines: readonly QuotePiece[], names: readonly string[]) {
  return lines.flatMap(line => {
    if (line.unsure || explicitlyJoking(line.text) || unclaimedInvitation(line.text)) return [];
    let text = line.text.trim().replace(/[。！!]+$/, "");
    if (line.self) {
      const own = /^(?:(?:好的?|行|没问题)[，,\s]*)?我(?:会|来|负责|打算|准备|之后要)/.exec(text);
      if (!own) return [];
      text = text.slice(own[0].length);
    } else {
      const name = names.find(n => n.length >= 2 && text.startsWith(n));
      if (!name) return [];
      const assignment = /^[，,\s]*(?:请你|麻烦你|你负责|你去|你帮忙)/.exec(text.slice(name.length));
      if (!assignment) return [];
      text = text.slice(name.length + assignment[0].length);
    }
    if (text.length < 3 || text.length > 32 || /[?？。；;…�]|已经|不用|不必|不要|可能|如果|看情况/.test(text)) return [];
    const action = /(?:联系|预约|整理|确认|提交|领取|归还|修订|寄送|发送|采购|申请|核对|校对|参加|准备|完成|检查|更新|打印|购买|取回)([\p{L}\d]{2,})/u.exec(text);
    if (!action || /^(?:这个|那个|这件事|那件事|一下|好了|东西|事情|一下子)+$/.test(action[1])) return [];
    const q: OwnerQuote = { atMs: line.atMs, text: line.text, why: line.self ? "self" : "named", unsure: false };
    return [{ ...q, what: text, quote: line.text }];
  });
}

export async function reviewSpokenTodos<T extends { what: string; quote: string; atMs?: number }>(
  judge: JudgeChat,
  picks: readonly T[],
  context: (p: T) => readonly string[],
  opts: { grounding?: string } = {},
): Promise<T[]> {
  if (!picks.length) return [];
  if (picks.length > 6) {
    const kept: T[] = [];
    for (let i = 0; i < picks.length; i += 6) {
      const batch = await reviewSpokenTodos(judge, picks.slice(i, i + 6), context, opts);
      for (const row of batch) if (!kept.some(p => p.what === row.what)) kept.push(row);
    }
    return kept;
  }
  const grounding = String(opts.grounding ?? "").trim().slice(0, 1200);
  const candidates = picks.map((p, i) => ({ id: i, title: p.what, quote: p.quote, context: context(p).map(line => line.slice(0, 260)) }));
  const payload = grounding ? { grounding, candidates } : candidates;
  const raw = await judge({
    system: "核对机器听写里的个人待办。标题只是猜测，原话和邻句才是证据。逐项先判断引文的时间状态（pending 待完成、completed 已经办完、unclear 不确定）。即使一段话含有动作和对象，若只在回顾结果，也应归 completed。已经办完一部分又明确接了下一步时，只提取剩下那步。只保留有证据说明主人本人有尚待完成的具体行动的编号；指派给包含主人在内的每个人、本人接下分工或已约好到场也算，无需一定有日期。面向全班的教学期望、征集志愿者、玩笑和假设只留纪要。全体成员确有具体义务（含老师布置给全班或各小组的课堂作业、小组作业/汇报、期末论文等课程交付）或主人亲口接下自愿分工时才保留，凭据选派工或认领那句。长期规范、背景说明和使用方法留给纪要。不要把现场广播、无关人的话、否定或过去完成的事改成主人的任务。遇到省略指代先通读整段 context 前后邻句，并结合 grounding（已有待办、课表日程、近48小时任务交付物）补清具体课程/项目名与动作去向（如前文提到某课下周汇报、本句说周六发PPT和讲稿，应补清课程汇报名）；线索冲突或仍说不清具体做什么、归谁就略过。机器听写常有拆字母（如 p p t）或同音错字（如把「讲稿发群里/发出去」误写成生僻词），标题应整理为通顺中文，严禁把听写错字硬编成不存在的人名。相同任务只留一次。每个保留项写一个简明完整的动作标题（32 字内）并逐字引用能支撑标题的原句片段。返回 JSON {\"items\":[{\"id\":0,\"state\":\"pending\",\"title\":\"…\",\"evidence\":\"…\"}]}；允许空数组。",
    user: JSON.stringify(payload), json: true, temperature: 0, maxTokens: 850,
  });
  const result = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "")) as { items?: unknown[] };
  if (!Array.isArray(result?.items)) throw new Error("待办核对结果缺少 items");
  const kept: T[] = [];
  const used = new Set<number>();
  for (const row of result.items) {
    const item = row as { id?: number; state?: string; title?: string; evidence?: string } | null;
    if (!item || item.state !== "pending" || typeof item.id !== "number" || !Number.isInteger(item.id) || used.has(item.id)) continue;
    const candidate = candidates[item.id];
    const title = typeof item.title === "string" ? item.title.trim() : "";
    const evidence = typeof item.evidence === "string" ? item.evidence.trim() : "";
    if (!candidate || !title || title.length > 32 || /[\r\n…�]/.test(title) || evidence.length < 2) continue;
    if (![candidate.quote, ...candidate.context].some(line => line.includes(evidence))) continue;
    if (explicitlyJoking(candidate.quote) || explicitlyJoking(evidence) || unclaimedInvitation(evidence)) continue;
    if ((unclaimedInvitation(candidate.quote) || generalTeaching(candidate.quote)) &&
        !candidate.context.some(line => line.includes(evidence) && ownLineClaims(line.replace(/^主人：/, "我（主人自己）：")))) continue;
    const fitPool = `${evidence} ${candidate.quote} ${candidate.context.join(" ")} ${grounding}`;
    if (!whatFits(title, fitPool) || kept.some(p => p.what === title)) continue;
    used.add(item.id);
    kept.push({ ...picks[item.id], what: title });
  }
  return kept;
}

export function nearbySpeech(lines: readonly { atMs: number; text: string; self?: boolean }[], atMs: number, quote = ""): string[] {
  if (!lines.length) return [];
  const nearest = lines.reduce((best, line, i) => Math.abs(line.atMs - atMs) < Math.abs(lines[best].atMs - atMs) ? i : best, 0);
  const prefix = quote.trim().slice(0, 12);
  const matched = prefix ? lines.findIndex(l => Math.abs(l.atMs - atMs) <= 60_000 && l.text.includes(prefix)) : -1;
  const at = matched >= 0 ? matched : nearest;
  return lines.slice(Math.max(0, at - 8), at + 4).filter(l => Math.abs(l.atMs - atMs) < 180_000)
    .map(l => (l.self ? "主人：" : "现场：") + l.text);
}
