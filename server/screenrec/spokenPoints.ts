import { chunksOf, whatFits } from "../sessions/logic";
import type { JudgeChat } from "../judge/JudgeChat";

export async function meetingNoteExcerpts(judge: JudgeChat, source: string, maySplit = true): Promise<{ topic: string; summary: string; quote: string }[]> {
  const raw = await judge({
    system: '从这段现场会议听写中整理值得以后查的决定、注意事项或约定。每个主题挑一句最有用的原话，同一主题只选一次。quote 只取5到40个字，逐字摘录原文里的一句短话，切勿逐段复制，包含完整意思及其条件、否定，去掉开头寒暄；不要拼接不同原句，不要改写同音字。topic 用最多8字概括主题。summary 用一句短话概括原句，保留原句的条件和否定；不能确定意思就略过。纯广告、叫号、闲聊、乱码、指代不清都跳过。返回 JSON 对象 {"notes":[{"topic":"主题","summary":"概括的要点","quote":"原文里连续的短句"}]}，每段最多4条，可以为空。',
    user: source, json: true, temperature: 0, maxTokens: 1050,
  });
  let result: { notes?: { topic?: unknown; summary?: unknown; quote?: unknown }[] };
  try {
    result = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ""));
    if (!Array.isArray(result?.notes)) throw new Error();
  } catch {
    const parts = maySplit ? chunksOf(source, Math.ceil(source.length / 2)) : [];
    if (parts.length < 2) throw new Error("会议摘要未完整返回 notes");
    const recovered: { topic: string; summary: string; quote: string }[] = [];
    for (const part of parts) recovered.push(...await meetingNoteExcerpts(judge, part, false));
    return recovered;
  }
  const skip = /[\s，。、！？；,:;!?“”「」]/;
  const lines = source.split("\n").map(l => {
    const text = l.replace(/^\[\d\d:\d\d\]\s*(?:我：|\[[^\]]+\]\s*)?/, "");
    const offsets: number[] = [];
    for (let i = 0; i < text.length; i++) if (!skip.test(text[i])) offsets.push(i);
    return { text, offsets, normalized: offsets.map(i => text[i]).join("") };
  });
  return result.notes.slice(0, 6).flatMap(note => {
    if (typeof note?.topic !== "string" || typeof note.quote !== "string") return [];
    const search = note.quote.split("").filter(c => !skip.test(c)).join("");
    if (search.length < 5 || search.length > 64) return [];
    for (const line of lines) {
      const at = line.normalized.indexOf(search);
      if (at < 0) continue;
      const quote = line.text.slice(line.offsets[at], line.offsets[at + search.length - 1] + 1);
      const topic = note.topic.trim();
      const summary = typeof note.summary === "string" ? note.summary.trim() : "";
      return [{ topic: topic.length <= 8 ? topic : "", summary: summary.length <= 40 && whatFits(summary, quote) ? summary : "", quote }];
    }
    return [];
  });
}

export async function reviewSpokenPoints(judge: JudgeChat, points: readonly string[], source: string, purpose: "要点" | "可能的事" = "要点"): Promise<{ point: string; quote: string }[]> {
  if (!points.length) return [];
  const raw = await judge({
    system: "你是现场听写校对员。逐条检查候选要点：在原文内找出一段语义连贯、足以支持该事实的原话。按输入数组的编号返回，可同时复制对应的 point 字段供核对。原句必须支持每个分句、肯定或否定、对象与条件。不同话题拼接、意思反转、只支持半句的删掉。若检查「可能的事」，额外给 object 字段，逐字抄出任务涉及的具体事物或约定名称，无法指出就略过；未落实可以保留，代词指什么仍不清楚就删掉。普通错别字或术语不影响理解时保留；只靠猜测补全、机械播报/广告、重复叫号、无关背景声和前言不搭后语的内容略过。场合标签和候选都可能猜错。现场真正讨论了播报或引用一句广告时，仅保留讨论本身。输出 JSON {\"kept\":[{\"index\":0,\"quote\":\"逐字原话片段\"}]}，可以为空。编号从 0 开始。",
    user: JSON.stringify({ purpose, source, points }), json: true, temperature: 0, maxTokens: 550,
  });
  const parsed = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "")) as { kept?: unknown[] };
  if (!Array.isArray(parsed?.kept)) throw new Error("录音要点核对结果缺少 kept");
  const quotes = new Map<number, string>();
  for (const row of parsed.kept) {
    const item = row as { index?: number | string; point?: string; quote?: string; object?: string } | null;
    if (!item || typeof item.quote !== "string") continue;
    const quote = item.quote.trim();
    const index = typeof item.point === "string" && points.includes(item.point) ? points.indexOf(item.point)
      : typeof item.index === "number" || (typeof item.index === "string" && /^\d+$/.test(item.index)) ? Number(item.index) : -1;
    if (!Number.isInteger(index) || !points[index] || quote.length < 2 || !source.includes(quote) || !whatFits(points[index], quote)) continue;
    if (purpose === "可能的事" && (typeof item.object !== "string" || !item.object.trim() || !quote.includes(item.object)
      || /^(?:这|那|什么|某|它|他|她|该|上述|前述)(?:个|些|件|项)?(?:事情?|东西|任务|内容|材料)?$/.test(item.object))) continue;
    quotes.set(index, quote);

  }
  return points.flatMap((point, i) => quotes.has(i) ? [{ point, quote: quotes.get(i)! }] : []);
}
