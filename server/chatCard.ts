import { REL_KINDS } from "../shared/protocol";
import type { JudgeChat } from "./judge/JudgeChat";
import { WX_TYPE, type WxMessage } from "./wechat/pullClient";
import { readableWxContent, spokenOrTextContent } from "./wechat/voiceText";
import { appDayKey, appHm } from "./timezone";
import { parseShared, SHARED_ASK, type SharedMemory } from "./sharedMemories";

export { REL_KINDS };
export type RelKind = (typeof REL_KINDS)[number];
export type Lens = "work" | "peer" | "friend" | "family" | "crush" | "partner" | "other";

export function isRelKind(x: unknown): x is RelKind { return typeof x === "string" && (REL_KINDS as readonly string[]).includes(x); }

export function lensOf(kind: RelKind): Lens {
  if (kind === "客户" || kind === "合作方" || kind === "上级/导师" || kind === "同事") return "work";
  if (kind === "同学/同门") return "peer";
  if (kind === "朋友") return "friend";
  if (kind === "家人") return "family";
  if (kind === "暧昧") return "crush";
  if (kind === "恋人") return "partner";
  return "other";
}

export interface CardSection {
  key: string;
  title: string;
  hint: string;
  quoted?: boolean;
}

const TONE: CardSection = { key: "tone", title: "措辞", hint: "【你自己】平时发给他时的说话风格：句子多长、标点和表情 / 语气词用不用、怎么称呼他；只看「我」发的那些，一两条" };

export const LENS_SECTIONS: Record<Lens, readonly CardSection[]> = {
  work: [
    { key: "progress", title: "事情到哪了", hint: "你们在弄的事，各自进展到哪一步" },
    { key: "theyWait", title: "他在等你的", hint: "他问了 / 要了、你还没给的" },
    { key: "youWait", title: "你在等他的", hint: "你问了 / 要了、他还没给的" },
    { key: "prefs", title: "他在意什么", hint: "他的偏好：在意的细节、喜欢的沟通时间与办事方式、雷区（口头禅、表情或开场叫法不算）", quoted: true },
    { key: "push", title: "怎么往前推", hint: "下一步具体做什么、怎么开口，能让事情往前走" },
    TONE,
  ],
  peer: [
    { key: "together", title: "一起在弄的", hint: "你们一起在做的事（课、实验、项目），进展到哪" },
    { key: "theyWait", title: "还挂着的", hint: "谁答应了谁、谁问了还没回" },
    { key: "likes", title: "他喜欢什么", hint: "从他自己说的话里看出来的真实喜好（爱玩的游戏/平台、吃的、运动、追的剧/比赛、常买的东西等；「笑死了」「哈哈」这类口头禅不算喜好）", quoted: true },
    { key: "common", title: "你们的共同点", hint: "他的喜好里跟你对得上的（对照下面「你的喜好」；别写「都爱发表情/短句」这类说话习惯）" },
    TONE,
  ],
  friend: [
    { key: "recent", title: "他最近", hint: "他最近在忙什么、过得怎么样", quoted: true },
    { key: "likes", title: "他喜欢什么", hint: "从他自己说的话里看出来的真实喜好（爱玩的游戏/平台、吃的、玩的、看的、追的比赛等；口头禅不算喜好）", quoted: true },
    { key: "common", title: "你们的共同爱好", hint: "他的喜好里跟你对得上的（对照下面「你的喜好」；别写「都爱发表情/短句」这类说话习惯）；没有就说没看出来" },
    { key: "topics", title: "下次可以聊", hint: "接得上的话题：他上次提到、还没聊完的，或你们共同的爱好" },
    { key: "plans", title: "约过还没成的", hint: "说过一起去 / 一起做、还没成的" },
    TONE,
  ],
  family: [
    { key: "recent", title: "近况", hint: "他的身体、情绪、在忙的事", quoted: true },
    { key: "promises", title: "答应过的", hint: "你答应他的、他交代你的" },
    { key: "care", title: "可以关心的", hint: "下次可以问一句、帮一把的地方" },
    TONE,
  ],
  crush: [
    { key: "signals", title: "他的态度", hint: "从他的话和回复节奏里看得出的真实态度，热络和冷淡的迹象都如实写，别往好里说", quoted: true },
    { key: "likes", title: "他喜欢什么", hint: "从他自己说的话里看出来的真实喜好（爱玩的游戏/平台、吃的、运动、追的剧/比赛、常买的东西等；「笑死了」「哈哈」这类口头禅不算喜好）", quoted: true },
    { key: "goodTopics", title: "聊得来的", hint: "他回得又快又长、主动接话的话题" },
    { key: "avoid", title: "最好别碰的", hint: "他回避、冷淡或明说不喜欢的", quoted: true },
    { key: "next", title: "下一步", hint: "真诚、不越界的下一步（约什么、聊什么）；他明显没兴趣就直说该放慢" },
    TONE,
  ],
  partner: [
    { key: "mood", title: "他最近的状态", hint: "情绪、压力、在忙的事", quoted: true },
    { key: "needs", title: "他在意的", hint: "他说过在意、想要、不喜欢的", quoted: true },
    { key: "promises", title: "答应过的", hint: "你们互相答应、约好的事" },
    { key: "dates", title: "提到的日子", hint: "纪念日、生日、约会、他要忙的日子", quoted: true },
    { key: "care", title: "可以做的小事", hint: "接得上他最近状态的小关心" },
    TONE,
  ],
  other: [
    { key: "recent", title: "最近聊到", hint: "最近聊的是什么" },
    { key: "open", title: "还挂着的", hint: "谁问了还没回、谁答应了什么" },
    TONE,
  ],
};

export interface ChatRhythm {
  total: number;
  mine: number;
  theirs: number;
  firstAt: number;
  lastAt: number;
  activeDays30: number;
  youStart: number;
  theyStart: number;
  yourReplyMin: number | null;
  theirReplyMin: number | null;
  youOwe: { text: string; at: number } | null;
  theyOwe: { text: string; at: number } | null;
}

const START_GAP_S = 6 * 3600;
const REPLY_MAX_S = 24 * 3600;
const OWE_MAX_S = 14 * 86400;
export const ASKS = /[?？]|吗|呢$|怎么|什么|几点|几号|哪|能不能|可不可以|好不好|行不行|要不要|有没有/;

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function talkOf(msgs: readonly WxMessage[]): WxMessage[] {
  return msgs.filter((m) => m.type !== WX_TYPE.SYSTEM && m.type !== WX_TYPE.RECALL && (m.content || "").trim()).sort((a, b) => a.ts - b.ts);
}

export function chatRhythm(msgs: readonly WxMessage[], nowSec: number): ChatRhythm | null {
  const t = talkOf(msgs);
  if (!t.length) return null;
  let youStart = 0, theyStart = 0;
  const yours: number[] = [], theirs: number[] = [];
  const days = new Set<string>();
  for (let i = 0; i < t.length; i++) {
    const m = t[i], prev = t[i - 1];
    if (!prev || m.ts - prev.ts >= START_GAP_S) { if (m.self) youStart++; else theyStart++; }
    else if (prev.self !== m.self && m.ts - prev.ts <= REPLY_MAX_S) (m.self ? yours : theirs).push((m.ts - prev.ts) / 60);
    if (nowSec - m.ts <= 30 * 86400) days.add(appDayKey(m.ts * 1000));
  }
  const last = t[t.length - 1];
  const askedText = (m: WxMessage) => (m.type === WX_TYPE.TEXT ? m.content : m.type === WX_TYPE.VOICE ? spokenOrTextContent(m) : "").trim();
  const asked = (m: WxMessage) => { const s = askedText(m); return !!s && ASKS.test(s) && nowSec - m.ts <= OWE_MAX_S; };
  const r = (x: number | null) => (x === null ? null : Math.round(x));
  return {
    total: t.length, mine: t.filter((m) => m.self).length, theirs: t.filter((m) => !m.self).length,
    firstAt: t[0].ts, lastAt: last.ts, activeDays30: days.size, youStart, theyStart,
    yourReplyMin: r(median(yours)), theirReplyMin: r(median(theirs)),
    youOwe: !last.self && asked(last) ? { text: askedText(last).slice(0, 60), at: last.ts } : null,
    theyOwe: last.self && asked(last) ? { text: askedText(last).slice(0, 60), at: last.ts } : null,
  };
}

function ago(sec: number, nowSec: number): string {
  const d = Math.floor((nowSec - sec) / 86400);
  if (d <= 0) return "今天";
  if (d === 1) return "昨天";
  if (d < 30) return `${d} 天前`;
  return `${Math.floor(d / 30)} 个月前`;
}
function mins(m: number): string { return m < 60 ? `${Math.max(1, m)} 分钟` : m < 24 * 60 ? `${Math.round(m / 60)} 小时` : `${Math.round(m / 1440)} 天`; }

export function rhythmLines(r: ChatRhythm, nowSec: number): string[] {
  const out = [`最近一次：${ago(r.lastAt, nowSec)}；近 30 天聊过 ${r.activeDays30} 天（这次取到 ${r.total} 条，你 ${r.mine} / 他 ${r.theirs}）`];
  if (r.youStart + r.theyStart >= 3) {
    const who = r.youStart > r.theyStart * 1.5 ? "多是你先开口" : r.theyStart > r.youStart * 1.5 ? "多是他先开口" : "两边差不多";
    out.push(`谁起头：${who}（你 ${r.youStart} 次 / 他 ${r.theyStart} 次）`);
  }
  const rep: string[] = [];
  if (r.yourReplyMin !== null) rep.push(`你回他一般 ${mins(r.yourReplyMin)}`);
  if (r.theirReplyMin !== null) rep.push(`他回你一般 ${mins(r.theirReplyMin)}`);
  if (rep.length) out.push(rep.join("，"));
  if (r.youOwe) out.push(`★ 他${ago(r.youOwe.at, nowSec)}问你「${r.youOwe.text}」，你还没回`);
  if (r.theyOwe) out.push(`你${ago(r.theyOwe.at, nowSec)}问他「${r.theyOwe.text}」，他还没回`);
  return out;
}

const norm = (s: string) => s.replace(/\s+/g, "");

export function chatLines(msgs: readonly WxMessage[], max = 200): string[] {
  return talkOf(msgs).slice(-max).map((m) => {
    const at = m.ts * 1000;
    return `${m.self ? "我" : "他"} [${appDayKey(at).slice(5)} ${appHm(at)}]：${readableWxContent(m).replace(/\s+/g, " ").slice(0, 200)}`;
  });
}

export const EXCHANGE_GAP_SEC = 10 * 60;
export const CARD_RENEW_AT = 50;
export interface Exchange { other: string; otherName: string; msgs: WxMessage[] }
export function groupExchanges(msgs: readonly WxMessage[], isOwner: (wxid: string) => boolean, gapSec = EXCHANGE_GAP_SEC): Exchange[] {
  const t = talkOf(msgs);
  const mine = (m: WxMessage) => m.self || isOwner(m.sender);
  const out: Exchange[] = [];
  for (let i = 1; i < t.length; i++) {
    const a = t[i - 1], b = t[i];
    if (b.ts - a.ts > gapSec || mine(a) === mine(b)) continue;
    if (b.replyTo && !(b.replyTo.wxid ? b.replyTo.wxid === a.sender || (mine(a) && isOwner(b.replyTo.wxid)) : b.replyTo.name === a.name)) continue;
    const him = mine(a) ? b : a;
    out.push({ other: him.sender, otherName: him.name, msgs: [a, b] });
  }
  for (const m of t) {
    if (!m.replyTo) continue;
    const toOwner = !!m.replyTo.wxid && isOwner(m.replyTo.wxid);
    if (mine(m) && !toOwner) out.push({ other: m.replyTo.wxid ?? "", otherName: m.replyTo.name, msgs: [m] });
    else if (!mine(m) && toOwner) out.push({ other: m.sender, otherName: m.name, msgs: [m] });
  }
  return out;
}
export function exchangesWith(ex: readonly Exchange[], isHim: (wxid: string, name: string) => boolean): WxMessage[] {
  const set = new Set<WxMessage>();
  for (const e of ex) if (isHim(e.other, e.otherName)) for (const m of e.msgs) set.add(m);
  return [...set].sort((a, b) => a.ts - b.ts);
}
export function mixedLines(priv: readonly WxMessage[], groups: readonly { name: string; msgs: readonly WxMessage[] }[], max = 200): string[] {
  const all = [...talkOf(priv).map((m) => ({ m, where: "" })), ...groups.flatMap((g) => talkOf(g.msgs).map((m) => ({ m, where: g.name })))]
    .sort((a, b) => a.m.ts - b.m.ts).slice(-max);
  return all.map(({ m, where }) => {
    const at = m.ts * 1000;
    return `${m.self ? "我" : "他"}${where ? `（群「${where}」）` : ""} [${appDayKey(at).slice(5)} ${appHm(at)}]：${readableWxContent(m).replace(/\s+/g, " ").slice(0, 200)}`;
  });
}

export const REL_GUESS_SYSTEM = `你在帮主人整理他的微信联系人。下面是主人（「我」）和一个人（「他」）的聊天：私聊为主，标了「群」的是群里你们俩一来一回的几句。
判断「他」跟主人是什么关系，只能从这几种里选一个：${REL_KINDS.join(" / ")}。
★ 要有聊天里看得出来的依据（称呼、聊的事、口气），给出最能说明问题的那一句原话（照抄）；看不出来就选「其他」。
★ 如果给了「共同的群」：群名能说明你们在哪个圈子，也可以当依据（quote 照抄群名）；但同一个群里可能有老师也有学生，辈分要看聊天。
★ 「暧昧」「恋人」要有明确的迹象（亲昵称呼、表白、约会、明说在一起）才选，拿不准宁可选「朋友」。
只输出 JSON：{"kind":"<上面之一>","quote":"<原话>"}`;

export function parseRelGuess(raw: string, lines: readonly string[]): { kind: RelKind; quote: string } | null {
  let j: { kind?: unknown; quote?: unknown };
  try { j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)); } catch { return null; }
  if (!isRelKind(j.kind)) return null;
  const quote = typeof j.quote === "string" ? j.quote.trim() : "";
  if (j.kind === "其他") return { kind: "其他", quote: "" };
  if (!quote || !norm(lines.join("\n")).includes(norm(quote))) return null;
  return { kind: j.kind, quote: quote.slice(0, 80) };
}

export function cardSystem(kind: RelKind, label: string): string {
  const sections = LENS_SECTIONS[lensOf(kind)];
  const crushy = kind === "暧昧" || kind === "恋人";
  return `你在帮主人准备下一次跟「${label}」聊天。他们的关系：${kind}。下面有你们俩聊天的节奏统计、主人自己的喜好、最近的聊天（「我」是主人，「他」是对方；标了「群」的是群里你们俩一来一回的几句）。
★ 卡是写给主人自己看的：称主人为「你」（别写「主人」），称对方为「他」或他的名字。
按这几栏写，每栏 0~3 条，每条一句、具体（有名有姓有事），没有就留空数组，不许编：
${sections.map((s) => `- ${s.key}「${s.title}」：${s.hint}${s.quoted ? "【每条必须附一句能看出这一点的原话 quote，照抄聊天里的】" : ""}`).join("\n")}
★ 只根据聊天里有的；对方的喜好、态度、近况都是推测，必须有原话撑着。
★ 只给建议，主人自己决定发不发；建议为了说清楚、不失礼、关系更好，不教操控人的套路。
★ tone「措辞」那栏只描述【你自己】（「我」发的消息）的说话风格：只根据「我」发的那些话总结（优先看下方单独列出的【仅你（主人）发给对方的原话样本】）；「他」发的消息里的口头禅、语气词、表情或对方对你的称呼绝不能写成你的风格（他常说的词你一次没说过，就不许出现在这一栏），也严禁写「像他实际说的」「照他实际的」「他爱用…你跟着接」「他叫你…你可以顺着叫」这类模仿对方的描述；你发的太少看不出就留空数组 []。${crushy ? "\n★ 尊重对方的意愿：他冷淡、回避就如实说，建议放慢，别鼓励纠缠。" : ""}
另外，聊天里【明说了】的别人跟「他」的关系（「我导师」「我对象」「我们组的小李」）放进 links：name 是那个人在聊天里的名字，rel 是「这人是他的什么」，2 到 8 个字，附原话；没有就空数组，最多 3 条。
再挑 0~6 个你们常聊的【具体领域 / 平台 / 游戏 / 课程 / 项目关键词】放进 keywords（每个 2~10 字，必须在聊天里真出现过；「笑死了」「哈哈」「今天」这类口头禅或泛词不算）。
最后，${SHARED_ASK}
只输出 JSON：{"sections":{${sections.map((s) => `"${s.key}":[{"text":"…"${s.quoted ? ',"quote":"…"' : ""}}]`).join(",")}},"links":[{"name":"…","rel":"…","quote":"…"}],"keywords":["…"],"shared":[{"category":"…","summary":"…","anchors":["…"],"quote":"…"}]}`;
}

export function cardLinksOf(raw: string): { a: string; b: string; rel: string; quote: string }[] {
  try {
    const j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { links?: unknown };
    if (!Array.isArray(j.links)) return [];
    return j.links.slice(0, 3).map((x) => {
      const o = (x ?? {}) as Record<string, unknown>;
      return { a: String(o.name ?? ""), b: SELF, rel: String(o.rel ?? ""), quote: String(o.quote ?? "") };
    });
  } catch { return []; }
}
export const SELF = "\u0000他";

export interface CardItem { text: string; quote?: string }
export interface CardSectionOut { key: string; title: string; items: CardItem[] }

export function parseCard(raw: string, kind: RelKind, lines: readonly string[]): CardSectionOut[] | null {
  let j: { sections?: Record<string, unknown> };
  try { j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)); } catch { return null; }
  if (!j || typeof j.sections !== "object" || !j.sections) return null;
  const all = norm(lines.join("\n"));
  const ok = (q: string) => !!q && all.includes(norm(q));
  return LENS_SECTIONS[lensOf(kind)].map((s) => {
    const arr = Array.isArray(j.sections![s.key]) ? (j.sections![s.key] as unknown[]) : [];
    const items: CardItem[] = [];
    for (const it of arr.slice(0, 3)) {
      const o = (it && typeof it === "object" ? it : {}) as { text?: unknown; quote?: unknown };
      const text = typeof o.text === "string" ? o.text.trim().slice(0, 160) : typeof it === "string" ? it.trim().slice(0, 160) : "";
      const quote = typeof o.quote === "string" ? o.quote.trim().slice(0, 80) : "";
      if (!text) continue;
      if (s.quoted && !ok(quote)) continue;
      items.push(ok(quote) ? { text, quote } : { text });
    }
    return { key: s.key, title: s.title, items };
  });
}

export async function guessRelation(chat: JudgeChat, label: string, tags: readonly string[], lines: readonly string[], circles: readonly { name: string; size: number }[] = []): Promise<{ kind: RelKind; quote: string } | null> {
  const groups = circles.length ? `\n共同的群：${circles.slice(0, 8).map((c) => `「${c.name}」（${c.size} 人）`).join("、")}` : "";
  const user = `这人：${label}${tags.length ? `（主人给他的标签：${tags.join("、")}）` : ""}${groups}\n聊天：\n${lines.slice(-120).join("\n")}`;
  try { return parseRelGuess(await chat({ system: REL_GUESS_SYSTEM, user, maxTokens: 120, temperature: 0, json: true }), [...lines, ...circles.map((c) => c.name)]); }
  catch { return null; }
}

export function ownerSays(msgs: readonly WxMessage[], n = 6): string[] {
  return talkOf(msgs).filter((m) => m.self && m.type === WX_TYPE.TEXT).slice(-n).map((m) => m.content.replace(/\s+/g, " ").trim().slice(0, 60)).filter(Boolean);
}

const PLACEHOLDER_MSG_RE = /^(?:\[[^\]]{1,12}\]\s*)+$/;
const BARE_URL_RE = /^https?:\/\/\S+$/i;
const SHORT_ACK_RE = /^(?:[0-9]{1,3}|ok|okay|好的?|行|嗯+|哦+|好滴|好嘞|收到|可以|谢了|谢谢|哈哈+|笑死)[!！。.~～]*$/i;

export function ownerStyleSamples(msgs: readonly WxMessage[], n = 16): string[] {
  const raw = talkOf(msgs)
    .filter((m) => m.self && m.type === WX_TYPE.TEXT)
    .map((m) => m.content.replace(/\s+/g, " ").trim().slice(0, 60))
    .filter((s) => s && !PLACEHOLDER_MSG_RE.test(s) && !BARE_URL_RE.test(s));
  if (!raw.length) return [];
  const seen = new Set<string>();
  const uniqRev: { idx: number; text: string; short: boolean }[] = [];
  for (let i = raw.length - 1; i >= 0; i--) {
    const text = raw[i];
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const short = text.length <= 3 || SHORT_ACK_RE.test(text);
    uniqRev.push({ idx: i, text, short });
  }
  const maxShort = Math.min(3, Math.max(1, Math.floor(n / 4)));
  const rich = uniqRev.filter((x) => !x.short);
  const acks = uniqRev.filter((x) => x.short);
  const picked: { idx: number; text: string }[] = [];
  picked.push(...acks.slice(0, maxShort));
  picked.push(...rich.slice(0, Math.max(0, n - picked.length)));
  if (picked.length < n) {
    picked.push(...acks.slice(maxShort, maxShort + (n - picked.length)));
  }
  return picked.sort((a, b) => a.idx - b.idx).map((x) => x.text);
}

export function toneFollowup(prevTone: readonly string[], prevAtSec: number, msgs: readonly WxMessage[]): string {
  if (!prevTone.length) return "";
  const sent = ownerSays(msgs.filter((m) => m.ts > prevAtSec), 12);
  if (!sent.length) return "";
  return `【上次建议的口气 vs 你（主人）之后实际发给对方的】\n上次建议：${prevTone.map((t) => `「${t}」`).join("")}\n你（主人）之后实际发的：${sent.map((s) => `「${s}」`).join("")}\n`
    + "→ 这次「措辞」那栏只照你（主人）自己实际发的说法来（你没照做的地方说明那条不像你），绝不照搬对方的话，也别照搬上次不合拍的建议。";
}

const QUIRK_GENERIC = new Set([
  "好的", "收到", "可以", "谢谢", "没问题", "是的", "对的", "不是", "知道", "明白", "嗯嗯", "好吧", "行吧", "然后", "这个", "那个", "没事", "不用",
]);
const QUIRK_SPLIT = /[\s,，.。!！?？~～、;；:：…()（）【】「」“”"'‘’[\]<>《》/\\|-]+/;
const ASCII_QUIRK_RE = /^(?:omg|okok|okk+|hh+|ha(?:ha)+|he(?:he)+|emm+|umm+|lol|lmao|xd|qwq|qaq|awa|uwu|owo|orz|tat|tvt|tql|yyds|xswl|nsdd|awsl|btw|wt[fh]|woc|nb+|666+)$/i;
const TRAILING_PARTICLES = new Set(["喵", "捏", "哒", "惹", "嗷", "咩", "呐", "哟", "噢", "奥", "滴", "嘞", "咯", "呀", "啦", "哦", "哇", "诶", "欸"]);
const PEER_CALLING_PREFIX_RE = /^(老大|少爷|大爷|大哥|老板|宝子|宝宝|家人们)(?!(?:不小|娘|哥大))/;
const NON_EMOJI_BRACKET = new Set([
  "[图片]", "[语音]", "[视频]", "[文件]", "[表情]", "[动画表情]", "[链接]", "[引用]", "[位置]", "[转账]", "[红包]", "[通话]", "[名片]", "[小程序]",
]);
const EMOJI_TOKEN_RE = /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/gu;
const WX_FACE_RE = /\[[\u4e00-\u9fa5A-Za-z]{1,6}\]/g;

export const PEER_TONE_LEAK_RE = /(?:(?:像|照|按|学|模仿)他(?:实际|平时|常用|习惯|说话|发)?|他(?:实际(?:说|发|就回)|爱(?:用|说)|常(?:用|说|这么)|习惯(?:用|先|发)|的口头禅|的短句节奏|叫你.{0,12}(?:顺着|跟着|也可以|回叫|喊回去))|(?:你|可以)(?:(?:顺着|直接)(?:叫|喊)回去|顺着接|跟着(?:接|用|发|说)|(?:也)?(?:这么回|用类似语气|用类似的节奏)))/;

function escRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isEmojiOrFace(q: string): boolean {
  return (q.startsWith("[") && q.endsWith("]")) || /^\p{Extended_Pictographic}/u.test(q);
}

function quirkSegments(text: string): string[] {
  const cleaned = text.replace(WX_FACE_RE, " ");
  const out: string[] = [];
  for (const raw of cleaned.split(QUIRK_SPLIT)) {
    const s = raw.trim();
    if (!s) continue;
    if (/^[一-鿿]{2,5}$/.test(s) && !QUIRK_GENERIC.has(s)) out.push(s);
    else if (ASCII_QUIRK_RE.test(s)) out.push(s.toLowerCase());
  }
  const trimmed = cleaned.trim();
  const call = PEER_CALLING_PREFIX_RE.exec(trimmed);
  if (call?.[1]) out.push(call[1]);
  return out;
}

function trailingParticlesOf(text: string): string[] {
  const out = new Set<string>();
  const chunks = text
    .replace(EMOJI_TOKEN_RE, "\n")
    .replace(WX_FACE_RE, "\n")
    .split(/[\n,，.。!！?？~～;；:：…]+/);
  for (const raw of chunks) {
    const s = raw.replace(/[\s()（）【】「」“”"'‘’]+$/g, "").trim();
    if (s.length < 2) continue;
    const last = s[s.length - 1];
    if (TRAILING_PARTICLES.has(last)) out.add(last);
  }
  return [...out];
}

function emojiTokensOf(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(EMOJI_TOKEN_RE)) out.push(m[0]);
  for (const m of text.matchAll(WX_FACE_RE)) {
    if (!NON_EMOJI_BRACKET.has(m[0])) out.push(m[0]);
  }
  return out;
}

export function peerQuirks(msgs: readonly WxMessage[], minPeer = 3, minOwn = 5): string[] {
  const t = talkOf(msgs).filter((m) => m.type === WX_TYPE.TEXT);
  const own = t.filter((m) => m.self);
  if (own.length < minOwn) return [];
  const ownText = own.map((m) => m.content).join("\n");
  const ownTextLower = ownText.toLowerCase();
  const ownEndParticles = new Set(own.flatMap((m) => trailingParticlesOf(m.content)));
  const ownEmojis = new Set(own.flatMap((m) => emojiTokensOf(m.content)));

  const count = new Map<string, number>();
  const bump = (k: string) => count.set(k, (count.get(k) ?? 0) + 1);

  for (const m of t) {
    if (m.self) continue;
    for (const s of new Set(quirkSegments(m.content))) bump(s);
    for (const tail of new Set(trailingParticlesOf(m.content))) bump(`…${tail}`);
    for (const em of new Set(emojiTokensOf(m.content))) bump(em);
  }

  return [...count]
    .filter(([k, n]) => {
      if (n < minPeer) return false;
      if (k.startsWith("…")) return !ownEndParticles.has(k.slice(1));
      if (isEmojiOrFace(k)) return !ownEmojis.has(k);
      if (/^[a-z0-9]+$/.test(k)) return !new RegExp(`(^|[^a-z0-9])${escRe(k)}($|[^a-z0-9])`, "i").test(ownTextLower);
      return !ownText.includes(k);
    })
    .sort((a, b) => b[1] - a[1])
    .map(([s]) => s)
    .slice(0, 24);
}

function quotedSpokenByOwner(rawQuote: string, ownNorm: string, hasOwnSticker: boolean): boolean {
  const q = rawQuote.trim();
  if (!q) return true;
  if (q === "[表情]" || q === "[动画表情]") return hasOwnSticker;
  if (/[/／]/.test(q)) {
    const m = /^(.*?)([^\s,，。！!？?、/／]{1,10})[/／]([^\s,，。！!？?、/／]{1,10})(.*)$/.exec(q);
    if (m) {
      const a = norm(`${m[1]}${m[2]}${m[4]}`).toLowerCase();
      const b = norm(`${m[1]}${m[3]}${m[4]}`).toLowerCase();
      if ((a && ownNorm.includes(a)) || (b && ownNorm.includes(b))) return true;
    }
    const parts = q.split(/[/／]/).map((x) => norm(x).toLowerCase()).filter(Boolean);
    return parts.length > 0 && parts.some((p) => ownNorm.includes(p));
  }
  const nq = norm(q).toLowerCase();
  if (!nq) return true;
  return ownNorm.includes(nq);
}

export function scrubToneItems(
  items: readonly CardItem[],
  msgs: readonly WxMessage[],
  opts: { requireOwn?: boolean } = {},
): CardItem[] {
  const noLeak = items.filter((it) => !PEER_TONE_LEAK_RE.test(it.text));
  const allTalk = talkOf(msgs);
  const t = allTalk.filter((m) => m.type === WX_TYPE.TEXT);
  if (!t.length) return opts.requireOwn ? [] : noLeak;
  const own = t.filter((m) => m.self);
  if (opts.requireOwn && !own.length) return [];
  const ownNorm = norm(own.map((m) => m.content).join("\n")).toLowerCase();
  const hasOwnSticker = allTalk.some((m) => m.self && m.type === WX_TYPE.STICKER);
  const quirks = peerQuirks(msgs);
  const out: CardItem[] = [];
  for (const it of noLeak) {
    const named = [...it.text.matchAll(/[「“"‘『]([^」”"’』]{1,60})[」”"’』]/g)].map((x) => x[1]).filter(Boolean);
    if (named.some((q) => !quotedSpokenByOwner(q, ownNorm, hasOwnSticker))) continue;
    const hitQuirk = quirks.some((q) => {
      if (q.startsWith("…")) {
        const ch = escRe(q.slice(1));
        return new RegExp(`[「“"‘『][^」”"’』]{0,16}${ch}[」”"’』]`).test(it.text)
          || new RegExp(`${ch}[^，。；]{0,4}(?:结尾|收尾|后缀)`).test(it.text);
      }
      if (/^[a-z0-9]+$/.test(q)) return new RegExp(`(^|[^a-z0-9])${escRe(q)}($|[^a-z0-9])`, "i").test(it.text);
      return it.text.includes(q);
    });
    if (hitQuirk) continue;
    out.push(it.quote && !ownNorm.includes(norm(it.quote).toLowerCase()) ? { text: it.text } : it);
  }
  return out;
}

export function stripPeerQuirks(drafts: readonly string[], quirks: readonly string[]): string[] {
  if (!quirks.length) return [...drafts];
  const emojis = quirks.filter((q) => q && isEmojiOrFace(q));
  const phrases = quirks.filter((q) => q && !q.startsWith("…") && !isEmojiOrFace(q));
  const tails = quirks.filter((q) => q.startsWith("…") && q.length > 1);
  const out: string[] = [];
  for (const d of drafts) {
    let s = d;
    for (const q of emojis) {
      s = s.replace(new RegExp(escRe(q), "g"), "");
    }
    for (const q of phrases) {
      const eq = escRe(q);
      if (/^[a-z0-9]+$/i.test(q)) {
        s = s.replace(new RegExp(`(^|[，,。.！!？?~～、\\s])${eq}(?=$|[，,。.！!？?~～、\\s])[，,。.！!？?~～、\\s]*`, "gi"), "$1");
      } else {
        s = s.replace(new RegExp(`(^|[，,。.！!？?~～、\\s])${eq}(?=$|[，,。.！!？?~～、\\s])[，,。.！!？?~～、\\s]*`, "g"), "$1");
        if (s.startsWith(q)) s = s.slice(q.length);
      }
    }
    for (const q of tails) {
      const ch = q.slice(1);
      const next = s.replace(new RegExp(`${escRe(ch)}(?=[！!？?。.~～\\s]*$)`, "g"), "");
      if (next.replace(/[！!？?。.~～\s]+/g, "").length > 0) s = next;
    }
    s = s.replace(/^[，,。.！!？?~～、\s]+/, "").replace(/\s{2,}/g, " ").trim();
    if (s) out.push(s);
  }
  return out;
}

export function peerAskedSinceOwner(msgs: readonly WxMessage[]): boolean {
  const t = talkOf(msgs);
  let i = t.length - 1;
  while (i >= 0 && !t[i].self) i--;
  return t.slice(i + 1).some((m) => {
    const s = m.type === WX_TYPE.TEXT ? m.content : m.type === WX_TYPE.VOICE ? spokenOrTextContent(m) : "";
    return !!s && ASKS.test(s);
  });
}

export const ASCII_TOPIC_STOP = new Set([
  "http", "https", "www", "com", "cn", "net", "org", "html", "php", "jpg", "jpeg", "png", "gif", "mp4", "pdf",
  "the", "and", "for", "with", "that", "this", "from", "have", "you", "are", "not", "but", "was", "were",
  "yes", "yep", "nah", "lol", "haha", "hehe", "wow", "omg", "ok", "okay", "good", "nice", "thanks", "thank",
  "true", "false", "null", "undefined", "image", "video", "audio", "file", "link", "app", "msg",
]);
const KEYWORD_STOP = new Set([
  "笑死了", "笑死", "哈哈", "哈哈哈", "好的", "收到", "今天", "昨天", "明天", "周末", "最近", "可以", "没问题", "谢谢", "微信", "消息",
]);

export function extractFrequentTopics(msgs: readonly WxMessage[], max = 10): string[] {
  const freq = new Map<string, { count: number; display: string }>();
  for (const m of msgs) {
    if (m.type !== WX_TYPE.TEXT || !m.content || m.content.trim().length < 2) continue;
    const seenInMsg = new Set<string>();
    for (const match of m.content.matchAll(/[A-Za-z][A-Za-z0-9_+-]{2,20}/g)) {
      const raw = match[0];
      const lower = raw.toLowerCase();
      if (ASCII_TOPIC_STOP.has(lower) || seenInMsg.has(lower)) continue;
      seenInMsg.add(lower);
      const cur = freq.get(lower);
      if (cur) cur.count += 1;
      else freq.set(lower, { count: 1, display: raw });
    }
  }
  return [...freq.values()]
    .filter((v) => v.count >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, max)
    .map((v) => v.display);
}

export function mergeTopics(primary?: readonly string[], secondary?: readonly string[], max = 12): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...(primary ?? []), ...(secondary ?? [])]) {
    const s = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 16);
    if (s.length < 2 || KEYWORD_STOP.has(s) || ASCII_TOPIC_STOP.has(s.toLowerCase())) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

export function parseCardTopics(raw: string, lines: readonly string[]): string[] {
  try {
    const j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { keywords?: unknown };
    if (!Array.isArray(j.keywords)) return [];
    const hay = norm(lines.join("\n")).toLowerCase();
    const valid = j.keywords
      .map((x) => String(x ?? "").trim().slice(0, 16))
      .filter((s) => s.length >= 2 && !KEYWORD_STOP.has(s) && !ASCII_TOPIC_STOP.has(s.toLowerCase()) && hay.includes(norm(s).toLowerCase()));
    return mergeTopics(valid, [], 6);
  } catch { return []; }
}

export async function draftCard(chat: JudgeChat, input: { kind: RelKind; label: string; tags: readonly string[]; rhythm: readonly string[]; ownerLikes: readonly string[]; lines: readonly string[]; followup?: string; msgs?: readonly WxMessage[] }): Promise<{ sections: CardSectionOut[]; links: ReturnType<typeof cardLinksOf>; topics: string[]; shared: SharedMemory[] } | null> {
  const ownSamples = input.msgs ? ownerStyleSamples(input.msgs, 24) : [];
  const user = [
    `【你们俩】\n${input.rhythm.map((l) => `· ${l}`).join("\n")}`,
    input.tags.length ? `【主人给他的标签】${input.tags.join("、")}` : "",
    input.ownerLikes.length ? `【主人自己的喜好（对照找共同点用）】\n${input.ownerLikes.map((l) => `· ${l}`).join("\n")}` : "",
    input.followup ?? "",
    ownSamples.length ? `【仅你（主人）发给对方的原话样本（tone「措辞」栏只看这一段，绝不参考下面对方的原话）】\n${ownSamples.map((s) => `· ${s}`).join("\n")}` : "",
    `【最近的聊天】\n${input.lines.join("\n")}`,
  ].filter(Boolean).join("\n\n");
  try {
    const raw = await chat({ system: cardSystem(input.kind, input.label), user, maxTokens: 1400, temperature: 0.3, json: true });
    const parsed = parseCard(raw, input.kind, input.lines);
    const sections = parsed && input.msgs ? parsed.map((s) => (s.key === "tone" ? { ...s, items: scrubToneItems(s.items, input.msgs!, { requireOwn: true }) } : s)) : parsed;
    return sections ? { sections, links: cardLinksOf(raw), topics: parseCardTopics(raw, input.lines), shared: parseShared(raw, input.msgs ?? [], Date.now()) } : null;
  } catch { return null; }
}
