import { cjkBigrams, englishMissing, groundPoint, type Piece } from "../screenrec/logic";
import { gameCallSpeech } from "../screenrec/callPurpose";
import { lectureCues, meetingCues } from "../attention/scene";
import { dedupeMultiMic, dedupeOwnerAgainstPc, type AmbientDevice } from "../phone/multiMic";
import { getAppTimeZone } from "../timezone";

export type SessionKind = "上课" | "开会";

export interface SessionLine { atMs: number; text: string; self: boolean; speaker?: string; device?: AmbientDevice }

export interface MaybeItem { what: string; quote: string; atMs?: number }

export interface SessionQuestion {
  kind: "ask" | "heard";
  question: string;
  quote: string;
  atMs: number;
  answer?: string;
  basis?: string;
}

export function groundedQuestions(raw: string, chunk: string, lines: readonly SessionLine[]): SessionQuestion[] {
  const out: SessionQuestion[] = [];
  try {
    const rows = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1))?.questions;
    if (!Array.isArray(rows)) return out;
    for (const row of rows.slice(0, 4)) {
      if (!row || !["ask", "heard"].includes(row.kind)) continue;
      const { kind, question, quote, answer, basis } = row;
      if (typeof question !== "string" || question.length < 5 || question.length > 120 ||
          typeof quote !== "string" || quote.length < 6 || quote.length > 180 || !chunk.includes(quote)) continue;
      if (kind === "heard" && !quote.includes(question.replace(/[?？]$/, ""))) continue;
      const supported = kind === "heard" && typeof answer === "string" && answer.trim() && answer.length <= 200 &&
        typeof basis === "string" && basis.length >= 6 && basis.length <= 180 && chunk.includes(basis) && basis !== quote;
      out.push({ kind, question, quote, atMs: quoteTime(quote, lines) ?? 0, ...(supported ? { answer, basis } : {}) });
    }
  } catch {  }
  return out;
}

export interface SessionSummary {
  questions?: SessionQuestion[];
  topic: string;
  outline: string[];
  outlineEvidence?: { point: string; atMs: number; quote: string }[];
  maybe: MaybeItem[];
  dropped: { text: string; why: string }[];
}

export function sessionRange(since: number, endAt: number, lookbackMs: number): { fromMs: number; toMs: number } {
  return { fromMs: since - lookbackMs, toMs: endAt };
}

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: getAppTimeZone() });

export function assemble(phone: readonly SessionLine[], pc: readonly SessionLine[], dropEcho: (w: Piece[], pc: Piece[]) => Piece[]): { lines: SessionLine[]; text: string } {
  const uniquePhone = dedupeOwnerAgainstPc(dedupeMultiMic(phone), pc);
  const spkByKey = new Map<string, string>();
  for (const l of uniquePhone) if (l.speaker && !l.self) spkByKey.set(`${l.atMs}|${l.text.trim()}`, l.speaker);
  const toPiece = (l: SessionLine): Piece => ({ atMs: l.atMs, text: l.text, event: "", ...(l.self ? { self: true } : {}), ...(l.device ? { device: l.device } : {}) });
  const kept = dropEcho(uniquePhone.map(toPiece), pc.map(toPiece));
  const lines: SessionLine[] = [
    ...kept.map((p) => {
      const spk = !p.self ? spkByKey.get(`${p.atMs}|${p.text.trim()}`) : undefined;
      return { atMs: p.atMs, text: p.text, self: !!p.self, ...(spk ? { speaker: spk } : {}), ...(p.device ? { device: p.device } : {}) };
    }),
    ...pc,
  ]
    .filter((l) => l.text.trim())
    .sort((a, b) => a.atMs - b.atMs);
  return {
    lines,
    text: lines.map((l) => `[${hhmm(l.atMs)}] ${l.self ? "我：" : l.speaker ? `[${l.speaker}] ` : ""}${l.text.trim()}`).join("\n"),
  };
}

export function chunksOf(text: string, maxChars = 2500): string[] {
  const out: string[] = [];
  let cur = "";
  for (const line of text.split("\n")) {
    if (cur && cur.length + line.length + 1 > maxChars) { out.push(cur); cur = ""; }
    cur += (cur ? "\n" : "") + line;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

const bare = (s: string) => s.replace(/[\s，。、！？,.!?：:；;“”"「」…—\-[\]]/g, "");

export function joinSpacedAscii(s: string): string {
  return s.replace(/\b([A-Za-z])(?:\s+([A-Za-z]))+\b/g, (m) => m.replace(/\s+/g, ""));
}

export function quoteIn(quote: string, source: string): boolean {
  const q = bare(quote);
  return q.length >= 6 && bare(source).includes(q);
}

export const QUOTE_COVER = 0.6;
export function findQuote(quote: string, chunk: string): string | null {
  const rows = chunk.split("\n").map((l) => l.replace(/^\[\d\d:\d\d\]\s*(?:我：|\[[^\]]+\]\s*)?/, "").trim()).filter(Boolean);
  const q = bare(quote);
  if (q.length >= 6) { const hit = rows.find((r) => bare(r).includes(q)); if (hit) return hit.slice(0, 160); }
  const qb = [...new Set(cjkBigrams(quote))];
  if (qb.length < 4) return null;
  let best: { text: string; cover: number } | null = null;
  rows.forEach((r, i) => {
    for (const cand of [r, i + 1 < rows.length ? `${r}${rows[i + 1]}` : ""]) {
      if (!cand) continue;
      const cover = qb.filter((g) => cand.includes(g)).length / qb.length;
      if (!best || cover > best.cover + 0.05) best = { text: cand, cover };
    }
  });
  const b = best as { text: string; cover: number } | null;
  return b && b.cover >= QUOTE_COVER ? cropAround(b.text, qb) : null;
}

const QUOTE_WINDOW = 70;
function cropAround(text: string, qb: readonly string[]): string {
  if (text.length <= QUOTE_WINDOW) return text;
  let best = 0, at = 0;
  for (let i = 0; i + QUOTE_WINDOW <= text.length; i += 5) {
    const w = text.slice(i, i + QUOTE_WINDOW);
    const n = qb.filter((g) => w.includes(g)).length;
    if (n > best) { best = n; at = i; }
  }
  return text.slice(at, at + QUOTE_WINDOW);
}

const ACTION_CUE = /汇报|分享|展示|上台|讲一讲|演讲|答辩|报告|准备|预习|复习|交|提交|作业|练习|考|测验|小测|抽(人|签|查|问|到|几|两|一|同学|小组)|随机|点名|分组|小组|讨论|带上|截止|ddl|发到|发给|传到|传给|给我(?!们)|找(材料|资料|文献|数据|一下)|查(资料|文献|数据)|收集|提取|整理|汇总|归档|搭(建|一下)?模型|建模型|做(一个|一份|好)?(表|表格|excel|ppt|文档|报告|综述|分析|模型|bia|cea|maic)|分\s*sheet|负责|跟进|对接|落实|推进|核对|提供|梳理|分工/i;
const NOT_A_TASK = /(未来|今后|后续|将来).{0,10}(研究|评价|探索|完善|验证)|(每组|每人|每个人|每个组).{0,10}(\d+|[一二三四五六七八九十]+)分钟/;
const GROUP_TASK = /(各|每个?|这个|按|以)小?组|组长|小组/;
export const GROUP_NOTE = "（布置给各组，是不是你负责还没查）";
export const isGroupTask = (quote: string) => GROUP_TASK.test(quote);
const STRONG_CUE = /汇报|分享|展示|上台|讲一讲|演讲|答辩|报告|提交|交上来|作业/;
export const strongMaybe = (m: { quote: string }) => STRONG_CUE.test(m.quote);
export const WHAT_MAX = 24;
export function actionable(m: { what: string; quote: string }): boolean {
  return ACTION_CUE.test(m.quote) && !NOT_A_TASK.test(m.quote);
}

function placeMaybe(item: { what: string; quote: string }, real: string): { keep: { what: string; quote: string } } | { why: string } {
  if (isSettled(real) && isGroupTask(real)) return { keep: { ...item, what: `${item.what}${GROUP_NOTE}` } };
  if (isSettled(real)) return { why: "定下来的（有截止），走待办那条" };
  return { keep: item };
}

const DEADLINE = /截止|之前|以前|前交|前提交|下周[一二三四五六日天]|周[一二三四五六日天](交|前|之前)|\d{1,2}[号日]|\d{1,2}月\d{1,2}|明天|后天|今晚|这周|本周|下节课|下次课|下次上课/;
const TASK_VERB = /交|提交|完成|做好|写好|带来|上传|发给|发到|传到|传给|给我(?!们)/;
const TENTATIVE = /可能|也许|大概|到时候|看情况|或许|说不定|待定|再说|再通知|应该会|考虑/;
export function isSettled(quote: string): boolean {
  return DEADLINE.test(quote) && TASK_VERB.test(quote) && !TENTATIVE.test(quote);
}

const VAGUE = /可能|也许|大概|需要|要求|要|会|进行|相关|一下|什么/g;
export const WHAT_COVER = 0.3;
export function whatFits(what: string, quote: string): boolean {
  const normQuote = joinSpacedAscii(quote).toLowerCase();
  const wb = [...new Set(cjkBigrams(what.replace(VAGUE, " ")))];
  const en = [...new Set((what.toLowerCase().match(/[a-z]{2,}/g) ?? []))];
  const total = wb.length + en.length;
  if (!total) return false;
  const hit = wb.filter((g) => normQuote.includes(g)).length + en.filter((w) => normQuote.includes(w)).length;
  return hit / total >= WHAT_COVER;
}

const CANDIDATE_CUE = /汇报|分享|展示|上台|讲一讲|答辩|作业|考试|测验|小测|期末|论文|报告|提交|交上来|分组|小组|预习|复习|截止|抽(人|签|查|问|到|几|两|一|同学|小组)|随机|发到|发给|传到|传给|交给我|把.{0,12}给我(?!们)/;
const ASSIGN_CUE = /发到|发给|传到|传给|交给我|给我(?!们)|提交|交上来|作业|小组作业|课堂作业|课后作业|期末论文|截止|下次课|下次上课|下节课/;
export function cueLines(lines: readonly SessionLine[], already: readonly { quote: string }[], max = 12): { n: number; atMs: number; text: string }[] {
  const found: { atMs: number; text: string; task: boolean; at: number }[] = [];
  lines.forEach((l, i) => {
    if (l.self || !CANDIDATE_CUE.test(l.text)) return;
    if (already.some((a) => { const q = bare(a.quote).slice(0, 10); return q.length >= 6 && bare(l.text).includes(q); })) return;
    let text = l.text;
    for (let k = 1; k <= 2; k++) {
      const nxt = lines[i + k];
      if (!nxt || nxt.self || nxt.atMs - l.atMs > 90_000) break;
      text += nxt.text;
    }
    found.push({ atMs: l.atMs, text: text.slice(0, 360), task: ASSIGN_CUE.test(text), at: i });
  });
  const kept = found.length <= max ? found : [...found.filter((f) => f.task), ...found.filter((f) => !f.task)].slice(0, max).sort((a, b) => a.at - b.at);
  return kept.map((f, i) => ({ n: i + 1, atMs: f.atMs, text: f.text }));
}

export function groundCues(raw: string, cands: readonly { n: number; atMs: number; text: string }[]): { maybe: MaybeItem[]; dropped: { text: string; why: string }[] } {
  const maybe: MaybeItem[] = [], dropped: { text: string; why: string }[] = [];
  let items: unknown[] = [];
  try { const j = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "")) as { items?: unknown }; items = Array.isArray(j.items) ? j.items : []; } catch {  }
  for (const it of items) {
    const n = Number((it as { n?: unknown })?.n), what = String((it as { what?: unknown })?.what ?? "").trim();
    const c = cands.find((x) => x.n === n);
    if (!c || !what) continue;
    const quote = cropAround(c.text, [...new Set(cjkBigrams(what))]);
    if (what.length > WHAT_MAX) { dropped.push({ text: what.slice(0, 30), why: "说法太长，像是把原话抄了一遍" }); continue; }
    if (!whatFits(what, c.text)) { dropped.push({ text: what, why: "说法跟原文对不上" }); continue; }
    if (!actionable({ what, quote: c.text })) { dropped.push({ text: what, why: "不像是要他做 / 准备的事" }); continue; }
    const placed = placeMaybe({ what, quote }, c.text);
    if ("why" in placed) { dropped.push({ text: what, why: placed.why }); continue; }
    maybe.push({ ...placed.keep, atMs: c.atMs });
  }
  return { maybe, dropped };
}

export const CUE_SYSTEM = [
  "下面每条是课堂或会议转写里的一小段（有编号，识别可能有错字）。",
  "逐条判断：讲话的人是不是提到了要听的人以后去做或准备的事（还没定下来的；已经定了截止的作业不算，那些另有地方记；布置给各组、大家要交或要发的东西算）。台上的人讲自己研究的结论和展望不算，现场的规矩（这一轮讲多久）不算。只是在讲知识、讲例子、闲聊的不算。",
  '输出 JSON：{"items":[{"n":编号,"what":"用这条原话里的词说成十几个字"}]}，不算的不写；都不算就 {"items":[]}。',
].join("\n");

export function quoteTime(quote: string, lines: readonly SessionLine[]): number | undefined {
  const head = bare(quote).slice(0, 8);
  return lines.find((l) => bare(l.text).includes(head))?.atMs;
}

export interface ChunkResult { points: string[]; maybe: { what: string; quote: string }[] }

export function parseChunk(raw: string): ChunkResult {
  try {
    const j = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "")) as { points?: unknown; maybe?: unknown };
    const points = Array.isArray(j.points) ? j.points.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim()).slice(0, 8) : [];
    const maybe = Array.isArray(j.maybe)
      ? j.maybe.flatMap((m) => (m && typeof m === "object" && typeof (m as { what?: unknown }).what === "string" && typeof (m as { quote?: unknown }).quote === "string"
        ? [{ what: (m as { what: string }).what.trim(), quote: (m as { quote: string }).quote.trim() }] : [])).slice(0, 4)
      : [];
    return { points, maybe };
  } catch { return { points: [], maybe: [] }; }
}

export function groundChunk(r: ChunkResult, chunk: string, cnToNum: (s: string) => number): { points: string[]; maybe: { what: string; quote: string }[]; dropped: { text: string; why: string }[] } {
  const dropped: { text: string; why: string }[] = [];
  const normChunk = joinSpacedAscii(chunk);
  const points = r.points.flatMap((p) => {
    const g = groundPoint(p, normChunk, cnToNum);
    if (g.ok) return [p];
    const lost = g.english ? englishMissing(p, normChunk) : [];
    const rest = lost.reduce((s, w) => s.replaceAll(w, " "), p);
    if (lost.length && groundPoint(rest, normChunk, cnToNum).ok) return [`${p}（转写里没对上：${lost.join("、")}）`];
    dropped.push({ text: p, why: g.why });
    return [];
  });
  const maybe: { what: string; quote: string }[] = [];
  for (const m of r.maybe) {
    const real = m.what ? findQuote(m.quote, chunk) : null;
    if (!real) { dropped.push({ text: m.what || m.quote, why: "原话在全文里找不到" }); continue; }
    const item = { what: m.what, quote: real };
    if (m.what.length > WHAT_MAX) { dropped.push({ text: m.what.slice(0, 30), why: "说法太长，像是把原话抄了一遍" }); continue; }
    if (!whatFits(m.what, real)) { dropped.push({ text: m.what, why: "说法跟原文对不上" }); continue; }
    if (!actionable({ what: m.what, quote: joinSpacedAscii(real) })) { dropped.push({ text: m.what, why: "不像是要他做 / 准备的事" }); continue; }
    const placed = placeMaybe(item, real);
    if ("why" in placed) { dropped.push({ text: m.what, why: placed.why }); continue; }
    maybe.push(placed.keep);
  }
  return { points, maybe, dropped };
}

export const TOPIC_MAX = 40;
export function clipTopic(topic: string): string {
  if (topic.length <= TOPIC_MAX) return topic;
  const head = topic.slice(0, TOPIC_MAX);
  const stop = Math.max(head.lastIndexOf("，"), head.lastIndexOf("、"), head.lastIndexOf("；"), head.lastIndexOf(","));
  return stop >= 10 ? `${head.slice(0, stop)}等` : `${head}…`;
}

export function parseMerge(
  raw: string,
  allPoints: readonly string[],
  cnToNum: (s: string) => number,
  fullText = "",
  projectContext = "",
): { topic: string; outline: string[]; dropped: { text: string; why: string }[] } {
  const src = joinSpacedAscii(`${allPoints.join("\n")}${projectContext ? `\n${projectContext}` : ""}`);
  const full = joinSpacedAscii(`${allPoints.join("\n")}\n${fullText}${projectContext ? `\n${projectContext}` : ""}`);
  const dropped: { text: string; why: string }[] = [];
  const checkWithEnglishFallback = (text: string, ref: string, minCover: number): { ok: boolean; why: string } => {
    const g = groundPoint(text, ref, cnToNum, minCover);
    if (g.ok) return g;
    if (g.english) {
      const lost = englishMissing(text, full);
      const rest = lost.reduce((s, w) => s.replaceAll(w, " "), text);
      if (lost.length && groundPoint(rest, ref, cnToNum, minCover).ok) return { ok: true, why: "" };
    }
    return g;
  };
  try {
    const j = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "")) as { topic?: unknown; outline?: unknown };
    const topic = typeof j.topic === "string" ? clipTopic(j.topic.trim()) : "";
    const outline = (Array.isArray(j.outline) ? j.outline : []).filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim())
      .filter((o) => { const g = checkWithEnglishFallback(o, src, 0.35); if (!g.ok) dropped.push({ text: o, why: `提纲${g.why}` }); return g.ok; }).slice(0, 10);
    return { topic: topic && checkWithEnglishFallback(topic, full, 0.3).ok ? topic : "", outline, dropped };
  } catch { return { topic: "", outline: [], dropped }; }
}

export const SAME_EVENT_MS = 90_000;

export function dedupeMaybe(items: readonly MaybeItem[]): MaybeItem[] {
  const out: MaybeItem[] = [];
  for (const m of items) {
    const q = bare(m.quote);
    const i = out.findIndex((o) => { const p = bare(o.quote); return p.includes(q) || q.includes(p); });
    if (i < 0) out.push(m);
    else if (q.length > bare(out[i].quote).length) out[i] = m;
  }
  const byTime = [...out].sort((a, b) => (a.atMs ?? 0) - (b.atMs ?? 0));
  const merged: MaybeItem[] = [];
  for (const m of byTime) {
    const prev = merged[merged.length - 1];
    if (prev && m.atMs !== undefined && prev.atMs !== undefined && m.atMs - prev.atMs <= SAME_EVENT_MS) {
      if (!strongMaybe(prev) && strongMaybe(m)) merged[merged.length - 1] = m;
      continue;
    }
    merged.push(m);
  }
  return merged;
}

export function afterLine(kind: SessionKind, fromMs: number, toMs: number, s: Pick<SessionSummary, "topic" | "maybe">): string {
  const strong = s.maybe.filter(strongMaybe);
  if (!strong.length) return "";
  const what = strong.slice(0, 2).map((m) => `「${m.what.replace(GROUP_NOTE, "").slice(0, WHAT_MAX)}」`).join("、");
  return `刚才那${kind === "上课" ? "节课" : "场会"}（${hhmm(fromMs)}–${hhmm(toMs)}）记下来了${s.topic ? `，讲的是「${s.topic}」` : ""}。里面提到${what}，还没定，先记着，没当成待办。`;
}

export const CHUNK_SYSTEM = [
  "你在整理一段课堂或会议的转写（识别可能有错字，没有标点）。只根据这段原文，输出 JSON：",
  '{"points":["要点",…],"maybe":[{"what":"短说法","quote":"原话"}],"questions":[{"kind":"ask或heard","question":"问题","quote":"原话","answer":"参考回答","basis":"回答依据原话"}]}',
  "questions 可空。ask 最多一个能向主讲人追问的具体问题，quote 引用启发它的连续原话。heard 最多两个现场真实提出或留给听众思考的问题，question 逐字摘自 quote，排除寒暄、反问和设备调试。仅依据本段另给一句参考回答，basis 摘录支持回答的另一处原话。没有依据则保留问题、回答和依据留空。两类原话均至少六字。",
  "points：这段讲了哪些内容，每条一句、尽量用原文里的词，最多 6 条。日常规范和注意事项按主题概括，重复内容合并。背景广播、叫号、语义无法从连续原话还原的片段略过；允许空数组。",
  "maybe：原文里讲话的人提到、以后要听的人去做或准备、但还没定下来的事（像以后可能要大家做汇报 / 分享、交东西、考试测验、分组这一类）。",
  "  台上的人讲自己研究的结论和展望不算，现场的规矩（这一轮讲多久）不算。",
  "  原文没提到就空数组 —— 大多数段落都没有，别硬凑。",
  "  quote 必须是原文里连续的一段原话（至少十个字），照抄，不许改写；what 用原话里的词说成十几个字，不要用上面括号里的词。",
  "  已经定下来、有截止的作业不算（那些走待办，别处会记）。",
  "不要编原文里没有的东西。",
].join("\n");

export const MERGE_SYSTEM = [
  "下面是一场课或会议分段整理出来的要点（可能附带主人电脑里近期相关项目的文件名，仅用来校正语音转写听歪的专业术语/药名/模型名）。合成一份总结，输出 JSON：",
  '{"topic":"一句话说这场主要讲什么，不超过 30 字","outline":["提纲第一条",…]}',
  "outline 按主题合并同类注意事项及重复要求，每条一句，只保留有依据的主题，最多 8 条；只能用下面要点里有的内容，可用附带的文件名纠偏同音错字，不许补充要点里没讲的事。",
].join("\n");

export interface MeetingTodoPick {
  what: string;
  quote: string;
  mine: boolean;
  when?: string;
  details?: string;
  atMs: number;
}

export const MEETING_TODO_SYSTEM = [
  "你在帮主人复盘一场刚结束的会议录音转写（机器听写，可能有错别字或把英文拆成空格字母，如 b i a = BIA、d d l = DDL）。",
  "下面给了【整场会议提纲】、可能附带的【主人电脑近期相关项目文件】和【带时间戳的关键原话】（标「我：」的是声纹认出的主人本人发言）。",
  "从各段原话找主人尚待完成的具体行动。行动可以是交付成果、赴约到场、联系或办理日常事务。会议有并行分工时分别核对归属；没有项目分工也可能有明确约定。不得从单纯出席会议推断个人任务。",
  '只输出 JSON：{"todos":[{"what":"24字以内具体待办（说清做什么+对象，可用项目文件名纠偏错字）","details":"80字以内的关键交付要求/指标/格式口径（如整理成Excel不填模型、需提取哪些数据与缺口核对；没有就空串）","quote":"原话摘录里真实出现的一句连续原话（至少8个字，照抄原话里的字）","when":"该任务对应的截止或时间点（如两周/明天，别串成别人模块的截止；没有就空串）","mine":true或false}]}',
  "归属与精简规则：",
  "1. 线下会常不直呼姓名：看「我：」在哪一段任务讲解里**追问细节/确认口径**、或亲口**认领/复述自己的分工**，再结合主人电脑里近期刚备好的项目资料文件名，锁定主人的主任务（mine=true）。",
  "2. **严格排除明确只属于别人的并行模块**：若会议分了多块活（例如别人负责 A 模块、主人负责 B 模块），别人负责的 A 模块和它的截止时间（如 12 月底）一律**不要**列入待办，也不要把 A 模块的截止时间串挂到主人的 B 模块上。",
  "3. 同一主任务下的具体子指标/格式要求合并进这一条的 details（≤ 80 字），不要拆成一堆零碎小待办；只有在确实拿不准是否也归主人的并行后续项时才用 mine=false 补列 1~2 条。",
  "4. 持续规范、操作说明、广播和残缺听写留在原文。有归属和可验证完成结果的全员任务可以列。已经做完的、纯科普、闲聊玩笑、离场道别一律不列。最多 5 条，保持精炼；没有明确待办就返回 {\"todos\":[]}，绝不编造。",
].join("\n");

export const CLASS_TODO_SYSTEM = [
  "你在帮主人复盘一节刚结束的课堂录音转写（机器听写，可能有同音错别字或把英文拆成空格字母，如 p p t = PPT、d d l = DDL）。",
  "下面给了【整堂课提纲】和【带时间戳的关键原话】（标「我：」的是声纹认出的主人本人发言）。",
  "从原话里找出老师布置给全班、各小组或主人的具体课程任务与交付物（课堂作业/随堂练习、小组作业/小组汇报展示、课后作业、实验/案例报告、期末论文/考核交付等）。",
  '只输出 JSON：{"todos":[{"what":"24字以内具体任务（尽量用原话里的词，说清做什么+主题/形式）","details":"80字以内的具体要求/选题口径/汇报周次/说明（如任选主题分析要点、具体要求下周公布等；没有就空串）","quote":"原话摘录里真实出现的一句连续原话（至少8个字，照抄单行原话里的字）","when":"截止时间或汇报周次（如今天下课前/第18周/下周；没有就空串）","mine":true或false}]}',
  "抽取与精简规则：",
  "1. 同一项课程任务（例如小组作业的选题范围、分析维度、上台汇报周次跨几句说完）合并成一条待办，把细节要点放进 details（≤ 80 字），不要拆成多条零碎待办。",
  "2. 老师已明确布置的课堂作业、小组作业/汇报、期末论文（即使细则说下周再发）都应列出；布置给全班或各小组的设 mine=false，单独点名主人或主人亲口认领的设 mine=true。",
  "3. 严格排除：纯知识讲解与课堂举例、只提要求大家回去「理解/掌握/记住」的泛泛教学期望、课堂现场规矩（如每组讲几分钟）、已经当场做完的、闲聊玩笑。最多 5 条；这节课确实没布置任务就返回 {\"todos\":[]}，绝不编造。",
].join("\n");

const MEETING_TODO_LINE_CUE = /负责|分工|任务|待办|截止|ddl|两周|礼拜|下周|明天|后天|周[一二三四五六日天]|\d+号|找(材料|资料|文献|数据)|查(资料|文献|数据)|提取|整理|汇总|excel|sheet|ppt|搭(建|一下)?模型|建模型|提交|发给|发我|传给|发任务|复工|先以|为主|接下来|下一步|跟进|安排|统筹|综述|新材料|重新搞|停药|基线|个体|换算|主要终点|次要/i;
const CLASS_STRONG_CUE = /作业|小组|各组|每组|每个组|分组|汇报|答辩|期末|论文|提交|上交|交上来|发到|发给|传到|传给|截止|ddl|下课前|下课之前|布置|练习|实践/i;
const CLASS_TODO_LINE_CUE = /作业|小组|各组|每组|每个组|分组|汇报|展示|答辩|演讲|上台|期末|期中|论文|报告|实验|练习|实践|考试|测验|小测|提交|上交|交上来|发到|发给|传到|传给|截止|ddl|下课前|下课之前|下节课|下次课|下次上课|下周|第[一二三四五六七八九十\d]+周|周[一二三四五六日天]|\d+号|要求|布置|任务|ppt|word|pdf/i;

export function buildMeetingTodoInput(
  outline: readonly string[],
  lines: readonly SessionLine[],
  maxChars = 6500,
  projectBlock = "",
  kind: SessionKind = "开会",
): string {
  const isClass = kind === "上课";
  const fmt = (l: SessionLine) => `[${hhmm(l.atMs)}] ${l.self ? "我：" : l.speaker ? `[${l.speaker}] ` : ""}${l.text.trim()}`;
  const headParts: string[] = [];
  if (outline.length) headParts.push(`${isClass ? "【整堂课提纲（全局上下文）】" : "【整场会议提纲（全局上下文）】"}\n${outline.map((o, i) => `${i + 1}. ${o}`).join("\n")}`);
  if (projectBlock.trim()) headParts.push(projectBlock.trim());
  const head = headParts.length ? `${headParts.join("\n\n")}\n\n` : "";
  const budget = Math.max(1200, maxChars - head.length);
  const allRows = lines.map(fmt);
  const fullJoined = allRows.join("\n");
  if (fullJoined.length <= budget) {
    return `${head}${isClass ? "【课堂原话（带时间戳，「我：」为主人发言）】" : "【会议原话（带时间戳，「我：」为主人发言）】"}\n${fullJoined}`;
  }
  if (isClass) {
    const tier1 = new Set<number>();
    const tier2 = new Set<number>();
    lines.forEach((l, i) => {
      const norm = joinSpacedAscii(l.text);
      if (l.self) {
        for (let d = -1; d <= 1; d++) if (i + d >= 0 && i + d < lines.length) tier1.add(i + d);
      }
      if (CLASS_STRONG_CUE.test(norm)) {
        for (let d = -2; d <= 2; d++) if (i + d >= 0 && i + d < lines.length) tier1.add(i + d);
      } else if (CLASS_TODO_LINE_CUE.test(norm)) {
        for (let d = -1; d <= 1; d++) if (i + d >= 0 && i + d < lines.length) tier2.add(i + d);
      }
    });
    const tailStart = Math.floor(lines.length * 0.7);
    const headEnd = Math.ceil(lines.length * 0.1);
    const orderedCandidates = [
      ...[...tier1].filter((i) => i >= tailStart).sort((a, b) => a - b),
      ...[...tier1].filter((i) => i < headEnd).sort((a, b) => a - b),
      ...[...tier1].filter((i) => i >= headEnd && i < tailStart).sort((a, b) => a - b),
      ...[...tier2].filter((i) => i >= tailStart).sort((a, b) => a - b),
      ...[...tier2].filter((i) => i < tailStart).sort((a, b) => a - b),
    ];
    const chosen = new Set<number>();
    let used = 0;
    for (const idx of orderedCandidates) {
      if (chosen.has(idx)) continue;
      const addLen = allRows[idx].length + 4;
      if (used + addLen > budget) continue;
      chosen.add(idx);
      used += addLen;
    }
    const sorted = [...chosen].sort((a, b) => a - b);
    const out: string[] = [];
    let prev = -2;
    for (const idx of sorted) {
      if (prev >= 0 && idx > prev + 1) out.push("……");
      out.push(allRows[idx]);
      prev = idx;
    }
    return `${head}【课堂关键原话摘录（带时间戳，「我：」为主人发言）】\n${out.join("\n")}`;
  }
  const picked = new Set<number>();
  lines.forEach((l, i) => {
    if (!l.self) return;
    for (let d = -2; d <= 2; d++) if (i + d >= 0 && i + d < lines.length) picked.add(i + d);
  });
  lines.forEach((l, i) => {
    if (!MEETING_TODO_LINE_CUE.test(joinSpacedAscii(l.text))) return;
    if (i > 0) picked.add(i - 1);
    picked.add(i);
    if (i + 1 < lines.length) picked.add(i + 1);
  });
  const sorted = [...picked].sort((a, b) => a - b);
  const out: string[] = [];
  let used = 0;
  let prev = -2;
  for (const idx of sorted) {
    const row = allRows[idx];
    const sep = prev >= 0 && idx > prev + 1 ? "……" : "";
    const addLen = row.length + (sep ? sep.length + 1 : 0) + 1;
    if (used + addLen > budget) {
      if (!lines[idx].self || used + row.length + 1 > budget + 600) continue;
    }
    if (sep) { out.push(sep); used += sep.length + 1; }
    out.push(row);
    used += row.length + 1;
    prev = idx;
  }
  return `${head}【会议关键原话摘录（带时间戳，「我：」为主人发言）】\n${out.join("\n")}`;
}

export function parseMeetingTodos(raw: string, fullText: string, lines: readonly SessionLine[]): MeetingTodoPick[] {
  let todos: unknown[] = [];
  try {
    const s = raw.indexOf("{"), e = raw.lastIndexOf("}");
    const j = JSON.parse(s >= 0 && e > s ? raw.slice(s, e + 1) : raw.replace(/^```(?:json)?\s*|\s*```$/g, "")) as { todos?: unknown };
    if (!Array.isArray(j?.todos)) throw new Error();
    todos = j.todos;
  } catch { throw new Error("会议待办抽取结果缺少 todos 数组"); }
  const normFull = joinSpacedAscii(fullText);
  const out: MeetingTodoPick[] = [];
  const seenWhat = new Set<string>();
  const seenQuotes: string[] = [];
  for (const item of todos) {
    if (!item || typeof item !== "object") continue;
    const o = item as { what?: unknown; details?: unknown; quote?: unknown; when?: unknown; mine?: unknown };
    const what = String(o.what ?? "").trim().replace(/[。；;，,\s]+$/, "").slice(0, 32);
    const details = String(o.details ?? "").trim().replace(/\s+/g, " ").slice(0, 100);
    const rawQ = String(o.quote ?? "").trim();
    const when = String(o.when ?? "").trim().slice(0, 24);
    if (!what || rawQ.length < 6) continue;
    const real = lines.some(l => l.text.includes(rawQ)) ? rawQ
      : findQuote(rawQ, fullText) ?? findQuote(joinSpacedAscii(rawQ), normFull);
    if (!real) continue;
    const bWhat = bare(what);
    const bQ = bare(real);
    if (!bWhat || seenWhat.has(bWhat) || seenQuotes.some((q) => q === bQ)) continue;
    seenWhat.add(bWhat);
    seenQuotes.push(bQ);
    const atMs = quoteTime(real, lines) ?? quoteTime(rawQ, lines) ?? lines[0]?.atMs ?? Date.now();
    out.push({
      what,
      quote: real.slice(0, 160),
      mine: o.mine === true,
      ...(when && !/^(无|没有|空|暂无)$/i.test(when) ? { when } : {}),
      ...(details && !/^(无|没有|空|暂无)$/i.test(details) ? { details } : {}),
      atMs,
    });
  }
  return out.sort((a, b) => Number(b.mine) - Number(a.mine) || a.atMs - b.atMs).slice(0, 5);
}

export function sessionContentGate(kind: SessionKind, text: string): { ok: boolean; ambiguous: boolean; why?: string } {
  const plain = String(text || "").replace(/^\[\d\d:\d\d\]\s*(?:我：|\[[^\]]+\]\s*)?/gm, "").trim();
  if (!plain) return { ok: false, ambiguous: false, why: "整场无有效正文" };
  const gaming = gameCallSpeech(plain);
  if (kind === "开会") {
    const c = meetingCues(plain);
    if (gaming && c.coord === 0 && c.strong < 2) {
      return { ok: false, ambiguous: false, why: "整场内容像游戏开黑，不是正式会议" };
    }
    if (c.casual >= 6 && c.coord === 0 && c.strong < 2) {
      return { ok: false, ambiguous: false, why: "整场内容像日常闲聊，不是正式会议" };
    }
    return { ok: true, ambiguous: c.coord < 2 && c.strong < 4 };
  }
  const lc = lectureCues(plain);
  if (gaming && lc.strong === 0 && lc.teach < 3) {
    return { ok: false, ambiguous: false, why: "整场内容像游戏语音，不是上课" };
  }
  return { ok: true, ambiguous: false };
}

export function sampleSessionExcerpt(text: string, maxChars = 1200): string {
  const t = String(text || "").trim();
  if (t.length <= maxChars) return t;
  const part = Math.floor(maxChars / 3);
  const midStart = Math.max(part, Math.floor((t.length - part) / 2));
  return `${t.slice(0, part)}\n...\n${t.slice(midStart, midStart + part)}\n...\n${t.slice(-part)}`;
}
