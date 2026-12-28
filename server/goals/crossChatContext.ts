import { sharesWords } from "../judge/listenJudge";
import { openTodos } from "../todos";
import { parseChatSource } from "../channels/protocol";
import { richFromNote } from "../todoSame";
import { buildKnownSubjects, conflictsWithExplicitScope, detectExplicitSubjectScope } from "../wechat/replyFlow";

export interface CrossChatTask {
  what: string;
  source: string;
  quote?: string;
}

const GENERIC_TOPIC_NOISE =
  /(?:明天|明早|后天|今天|今晚|昨晚|昨天|上午|下午|中午|晚上|早上|清晨|凌晨|本周|下周|这周|周[一二三四五六日天]|礼拜[一二三四五六日天]|星期[一二三四五六日天]|\d{1,2}月\d{1,2}[日号]|\d{1,2}[:：]\d{2}|[0-9零〇一二两三四五六七八九十]+(?:点半?|时|分|号|月|日)|参加|参与|进行|前往|过去|回来|通知|提醒|要求|安排|事情|任务|一下|记得|需要|可以|已经|大家|所有|同学|老师|师兄|师姐|师弟|师妹|老板|班委|群里|微信|回复|收到|好的|提前|按时|结果|文件|资料|东西|发过去|交过去|传过去|发给|交给|睡醒|醒了|睡一觉|晚点|一会|回头|之后|然后|弄完|做完|跑完|整理|处理|发送|提交)/g;

const LATIN_STOP_WORDS = new Set([
  "ok", "okay", "yes", "no", "hi", "hey", "hello", "haha", "hehe", "lol", "thx", "thanks",
  "sorry", "good", "nice", "well", "sure", "done", "wait", "test", "todo", "wx", "id", "am", "pm",
  "vs", "to", "of", "in", "on", "at", "is", "it", "we", "he", "me", "my", "do", "go", "up", "so",
  "by", "or", "if", "as", "be", "an", "the", "and", "for", "you", "are", "not", "but", "all",
  "pdf", "doc", "docx", "xls", "xlsx", "csv", "txt", "ppt", "pptx", "jpg", "jpeg", "png", "gif",
  "mp3", "mp4", "m4a", "zip", "rar", "7z", "exe", "apk", "http", "https", "www", "com", "cn",
]);

const SELF_PREFIX = /^我（主人自己）[：:\s]*/;
const OMITTED_RECIPIENT_DELIVER =
  /(?:发过去|交过去|传过去|寄过去|送过去|发一下|交一下|传一下|发掉|交掉|发出去|交出去|发完|交完)/;
const EXPLICIT_TO_YOU = /(?:发给你|交给你|传给你|寄给你|送给你|回复你|发你|给你|回你)/;
const DELIVER_TO_VERB = /(?:发给|交给|传给|寄给|送给|回复给?|给|发|交|转给)\s*/;
const PARTNER_ASKED_FOR_IT = /(?:发我|给我|发给我|交给我|传给我|发过来|传过来|也发|一份|分享一下|看下|看看|发一下给我|帮我|替我|把我|麻烦把|我(?:桌子上?|办公桌上?|工位上?|这儿|这边|那份|这份)|送了吧|交了吧|寄了吧|取一下|拿一下|送一下|交一下|签一下|盖一下)/;

const ACTIVE_WINDOW_MS = 14 * 86_400_000;

function stripSpeakerPrefix(s: string): string {
  return s.split("\n").map((ln) => {
    const m = /^([^：:\n]{1,24})([：:])/.exec(ln);
    if (!m) return ln;
    const head = m[1], rest = ln.slice(m[0].length);
    if ((head.includes("（") && !head.includes("）")) || (head.includes("(") && !head.includes(")"))) return ln;
    if (/(?:^|[^\p{L}\d.])(?:[01]?\d|2[0-3])$/u.test(head) && /^[0-5]\d(?:\D|$)/.test(rest)) return ln;
    return ` ${rest}`;
  }).join("\n");
}

function cleanTopicText(s: string): string {
  return stripSpeakerPrefix(s).replace(GENERIC_TOPIC_NOISE, " ");
}

export function substantiveLatinTokens(s: string): Set<string> {
  const out = new Set<string>();
  const matches = stripSpeakerPrefix(s).toLowerCase().match(/[a-z][a-z0-9]{1,19}/g) ?? [];
  for (const w of matches) {
    if (w.length < 2 || LATIN_STOP_WORDS.has(w)) continue;
    if (w.length === 2 && !/\d/.test(w)) continue;
    out.add(w);
  }
  return out;
}

export function sharesCrossChatTopic(a: string, b: string): boolean {
  const ca = cleanTopicText(a);
  const cb = cleanTopicText(b);
  if (sharesWords(ca, cb)) return true;
  const la = substantiveLatinTokens(ca);
  if (!la.size) return false;
  const lb = substantiveLatinTokens(cb);
  for (const w of la) if (lb.has(w)) return true;
  return false;
}

export function privateChatPartner(source: string): string {
  const parsed = parseChatSource(source);
  if (!parsed || parsed.conversationType !== "dm") return "";
  const base = parsed.label.split(/[-—_（(\s]/)[0]?.replace(/[\d.]+$/, "").trim() ?? "";
  return base.length >= 2 ? base : "";
}

function normalizedSourceKey(source: string): string {
  const parsed = parseChatSource(source);
  const raw = parsed ? parsed.label : source.trim();
  return raw.replace(/\s+/g, "").toLowerCase();
}

function sameSource(a: string, b: string): boolean {
  if (!a || !b) return false;
  return normalizedSourceKey(a) === normalizedSourceKey(b);
}

export function collectActiveCrossChatTasks(
  now = Date.now(),
  extra: readonly CrossChatTask[] = [],
): CrossChatTask[] {
  const out: CrossChatTask[] = [];
  const seen = new Set<string>();
  const push = (t: CrossChatTask) => {
    const what = t.what.trim();
    const source = t.source.trim();
    if (!what || !source) return;
    const key = `${normalizedSourceKey(source)}|${what.replace(/\s+/g, "").toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ what, source, ...(t.quote ? { quote: t.quote.trim().slice(0, 120) } : {}) });
  };
  try {
    for (const t of openTodos(80)) {
      if (t.origin === "residue") continue;
      const created = Date.parse(t.createdAt);
      const due = Date.parse(t.dueAt);
      if (Number.isFinite(created) && now - created > ACTIVE_WINDOW_MS && !(Number.isFinite(due) && due >= now - ACTIVE_WINDOW_MS)) continue;
      const parsed = richFromNote(t.originNote);
      const src = parsed.from || (t.origin === "told" ? "对话/口头记录" : "待办清单");
      push({ what: t.what, source: src, quote: parsed.quote });
    }
  } catch {  }
  for (const x of extra) push(x);
  return out;
}

export function pickCrossChatHints(
  text: string,
  currentSource: string,
  pool: readonly CrossChatTask[],
  max = 4,
  courseNames: readonly string[] = [],
): CrossChatTask[] {
  if (!text.trim() || !pool.length) return [];
  const poolGroups = pool.map((x) => /微信群「([^」]+)」/.exec(x.source)?.[1] ?? "").filter(Boolean);
  const knownSubjects = buildKnownSubjects({ groups: poolGroups, courseNames });
  const explicitScope = detectExplicitSubjectScope([text], knownSubjects);
  const out: CrossChatTask[] = [];
  const seen = new Set<string>();
  for (const item of pool) {
    if (sameSource(item.source, currentSource)) continue;
    const itemHay = `${item.source} ${item.what} ${item.quote ?? ""}`;
    if (conflictsWithExplicitScope(itemHay, explicitScope, knownSubjects)) continue;
    if (!sharesCrossChatTopic(text, `${item.what} ${item.quote ?? ""}`)) continue;
    const k = `${normalizedSourceKey(item.source)}|${item.what.replace(/\s+/g, "").toLowerCase()}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

export function formatCrossChatBlock(hints: readonly CrossChatTask[]): string {
  if (!hints.length) return "";
  const rows = hints.map((h) => {
    const q = h.quote ? `（原话：${h.quote.replace(/\s+/g, " ").slice(0, 48)}）` : "";
    return `  · 「${h.what}」—— 原记于 ${h.source}${q}`;
  });
  return `
【其他聊天里已挂着的关联事项（跨群上下文，仅供辨认真实对象，绝不当成当前聊天的新任务）】：
${rows.join("\n")}
★ 跨群对象规则：如果主人在当前聊天里只是顺口提起上面某件别处的活，且原话省略了交付对象（如「睡醒后把结果发过去」「弄完交过去」「晚点发一下」），绝不要把当前聊天对象误写成收件人！若当前聊天对象并未另要一份，只是主人随口聊进度，不要为当前对象新造一条「发给某某」的待办；若确有新安排，也必须保留原本的真实对象。
★ 同类独立差事规则（严防漏抽）：反之，如果【当前聊天对象自己明确新托办了一件同类差事】（如当前私聊对象说「帮我把桌子上报销单送了吧」「帮我取一下快递」「帮我交份表」），哪怕上面别处已挂着别人托办的同类待办，这是【两个人的两件独立待办】，必须单独列入 todos 并在 what 中写明当前托办人（如「帮某某送桌上的报销单」），绝不要误当成别处旧待办而漏抽！`;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function quoteIsFromOwner(quote: string, chatLines?: readonly string[]): boolean {
  const q = quote.trim();
  if (!q) return false;
  if (SELF_PREFIX.test(q)) return true;
  if (!chatLines?.length) return false;
  const flatQ = q.replace(/\s+/g, "");
  return chatLines.some((ln) => SELF_PREFIX.test(ln.trim()) && ln.replace(/\s+/g, "").includes(flatQ));
}

function partnerRequestedTopic(partner: string, topicText: string, chatLines?: readonly string[]): boolean {
  if (!partner || !chatLines?.length) return false;
  const partnerPrefix = new RegExp(`^${escapeRe(partner)}[^：:\\n]{0,12}[：:]`);
  for (let i = 0; i < chatLines.length; i++) {
    const ln = chatLines[i].trim();
    if (SELF_PREFIX.test(ln)) continue;
    if (!partnerPrefix.test(ln) && /^[^：:\n]{1,20}[：:]/.test(ln)) continue;
    if (!PARTNER_ASKED_FOR_IT.test(ln)) continue;
    const nearby = [chatLines[i - 1] ?? "", ln].join("\n");
    if (sharesCrossChatTopic(nearby, topicText)) return true;
  }
  return false;
}

export function misattributedCrossChatRecipient(
  todoText: string,
  quote: string,
  currentSource: string,
  hints: readonly CrossChatTask[],
  chatLines?: readonly string[],
): CrossChatTask | null {
  const partner = privateChatPartner(currentSource);
  if (!partner || !hints.length) return null;

  const addressedToPartner = new RegExp(
    `${DELIVER_TO_VERB.source}${escapeRe(partner)}|${escapeRe(partner)}要的`,
  );
  if (!addressedToPartner.test(todoText)) return null;

  if (!quoteIsFromOwner(quote, chatLines)) return null;
  if (!OMITTED_RECIPIENT_DELIVER.test(quote)) return null;
  const explicitPartner = new RegExp(`${EXPLICIT_TO_YOU.source}|(?:发给|交给|传给|寄给|送给|给)\\s*${escapeRe(partner)}`);
  if (explicitPartner.test(quote)) return null;

  const combined = `${todoText} ${quote}`;
  if (partnerRequestedTopic(partner, combined, chatLines)) return null;

  for (const h of hints) {
    if (sameSource(h.source, currentSource)) continue;
    if (privateChatPartner(h.source) === partner) continue;
    if (sharesCrossChatTopic(combined, `${h.what} ${h.quote ?? ""}`)) return h;
  }
  return null;
}
