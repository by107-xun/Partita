import { insufficientSessionEvidence } from "./resultReceipt";
import { currentReply } from "./ownLine";
import { sharesWords } from "../judge/listenJudge";
import { chatEvidence } from "../observed/store";
import { chatLabelFromSource } from "../channels/protocol";
import { isPeerAckDownstreamHandoff } from "./taskDivision";

const SELF_LINE = /^我（主人自己）[：:]?/;
const DONE_SAID = /(已经?|都|总算|终于)(交|提交|申请|报|发|弄好|做好|做完|写完|完成|办好|办完|办了|通过|录入|导入|传|改好|填好|填完|签好|签完|签了|签到|代签|投完|投好|投了|盖好|盖完|买好|买完|拿好|拿完|拿了|领好|领完|领了|取好|取完|取了|印好|寄出|寄了|送完|搬完|考完|考过|考好|测完|讲完|汇报完|答辩完|展示完|演完|开完会|散会|上完课|面完)|(交|提交|报|弄好|做好|做完|写完|办好|办完|搞定|通过|录好|录完|导好|导完|弄完|填完|填好|传完|传好|改好|改完|签好|签完|签到好|签到完|签到|代签好|代签完|投完|投好|盖好|盖完|买好|买完|拿好|拿完|领好|领完|取好|取完|印好|印完|寄好|寄完|寄出|送完|送到|搬完|搬好|考完|考过|考好|测完|讲完|汇报完|答辩完|展示完|演完|下台|开完会|散会|上完课|面完)(给你|给他|给她)?[了啦]|(?:签|投|盖|填|买|寄|交|拿|取|领)了|(?:导入|录入|处理|整理|提交|填写|上传|修改|签到)?完毕|发(?:在|到|进)?(?:给你|你|给他|给她|过去|群里?|群内)?[了啦]|(?:熬|挺|扛|度)过去[了啦]/;
const CONCRETE_VERB_DONE = /(?:(?:已经?|都|代|补|打)?(签|投|盖|填|买|拿|取|领|寄|印|搬|报|考)(?:个?[到名表票章书货单卡])?(?:完|好|过|掉|妥|齐|出|上)?了|(?:已经?|已)(?:代|补|打)?(签|投|盖|填|买|拿|取|领|寄|印|搬|报|考))/g;
const SENT_MEDIA = /^(发来文件|发了图片|转发了聊天记录)[：:]/;
const SELF_SENT_FILE = /^我（主人自己）[：:]?\s*发来文件[：:]\s*(.+?)(?:，正文：「.*|（已读取.*|\(已读取.*)?$/;
const ACK_WORD = "(?:收到|收到了|拿到了|好的?|好嘞|行|嗯+|谢谢|多谢|感谢|辛苦|已收|已收到|ok|okay|thx|thanks|🙏|👍|👌|🙆)";
const ACK_REPLY = new RegExp(`^${ACK_WORD}(?:[，,\\s啦了呀啊哈呢!！。.~]*${ACK_WORD})*[啦了呀啊哈呢!！。.~\\s]*$`, "i");
const ACK_NOT_DONE = /改|缺|不对|错|再|还|问题|不行|不是|麻烦|吗|[？?]/;
const PAST_ASK = /(?:昨晚|昨天|前天|刚才|刚刚|上回|上次|早些时候|之前).{0,14}(?:做啥|干啥|干嘛|干什么|做什么|弄了啥|搞了啥|去哪了)|(?:昨晚|昨天|前天|刚才|刚刚).{0,10}(?:做|干|弄|搞|忙)了?(?:啥|什么)/;
const GENERIC_TOPIC_WORDS = new Set(["老师", "同学", "师姐", "师兄", "好的", "一下", "可以", "需要", "明天", "今天", "昨天", "昨晚", "下午", "上午", "晚上", "中午", "周四", "周五", "周一", "周二", "周三", "周六", "周日", "时候", "什么", "这个", "那个", "我们", "你们", "他们", "要求", "依照", "按照", "答案", "微信", "群里", "聊天"]);
const CONTEXT_TAIL = /（当时前后在说：.*$/;
export const sharesLatin = (a: string, b: string): boolean => {
  const words = (s: string) => new Set((s.toLowerCase().match(/[a-z]{2,}/g) ?? []));
  const B = words(b);
  return [...words(a)].some((w) => B.has(w));
};
const NOT_DONE = /没|未|还差|还要|还得|快要|马上|一会|待会|等会|等下|明天|后天|下周|下次|回头|晚点|别|不要|不用|应该会|要去|[吗嘛]$|[？?]$/;
export function completionIsConditional(raw: string): boolean {
  const text = currentReply(raw).replace(SELF_LINE, "").replace(CONTEXT_TAIL, "").trim();
  if (SENT_MEDIA.test(text)) return false;
  const clause = text.replace(/\s+/g, "");
  if (/(?:完毕|[好完妥齐]了?|了)(?:之后|以后|后再|的话|再(?!见))/.test(clause)) return true;
  const m = DONE_SAID.exec(clause) ?? /(?:[完好]了|完毕|搞定|完成)/.exec(clause);
  if (!m) return false;
  const prefix = clause.slice(0, m.index).split(/[，,。；;！!]/).pop() ?? "";
  const suffix = clause.slice(m.index + m[0].length).replace(/^了/, "");
  return /(?:如果|假如|要是|等到|等我|等你|等他|等她|一旦|记得|打算|准备|麻烦你|请你|^等)/.test(prefix)
    || (/^(?:那|到时候|等)?(?:你|您|他|她)(?!的|们的)/.test(prefix) && !/我(?:已|刚|早|都)?$/.test(prefix))
    || /^(?:后|以后|之后|的话|[，,]?(?:就可以|才能|再去|再把))/.test(suffix);
}

function ownerReportedDone(body: string): boolean {
  return !SENT_MEDIA.test(body) && DONE_SAID.test(body) && !NOT_DONE.test(body) && !completionIsConditional(body);
}

const INFO_ASK_STUDENT_ID = /(?:姓名.{0,4}学号|学号)/;
const INFO_ASK_PHONE = /(?:手机号|手机号码|电话号(?:码)?)/;
const INFO_ASK_EMAIL = /(?:邮箱|邮件地址|e-?mail)/i;
const HEAVY_FILE_DELIVERABLE = /(?:交|提交|写|做|改|整理|汇总|补充|上传|发来).{0,8}(?:PPT|Word|Excel|PDF|表格|文档|论文|初稿|终稿|作业|报告|材料|附件|简历|清单)/i;
const INFO_DEFER_OR_ISSUE = /(?:一会|待会|等会|等下|明天|后天|下周|回头|晚点|还没|还要|还得|改完|需要改|还要改|有[点些]?问题|不对|先不发|等改|[？?]|[吗嘛]$)/;
const STUDENT_ID_VALUE = /(?<!\d)\d{6,16}(?!\d)/;
const NON_STUDENT_ID_CTX = /(?:会议号|腾讯会议|房间号|群号|qq|单号|快递|订单|验证码|校验码|密码|电话|手机|取件码)/i;
const MOBILE_PHONE_VALUE = /(?<!\d)1[3-9]\d{9}(?!\d)/;
const EMAIL_VALUE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;

const flat = (s: string) => s.replace(/[\s，。,.！？!?、：:「」“”"'（）()]/g, "");

function findQuoteOriginIndex(lines: readonly string[], q: string): number {
  if (q.length < 2) return -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = lines[i].trim();
    if (!flat(raw).includes(q)) continue;
    if (SELF_LINE.test(raw)) {
      const body = currentReply(raw).replace(SELF_LINE, "").replace(CONTEXT_TAIL, "").trim();
      if (ownerReportedDone(body)) continue;
    }
    return i;
  }
  return lines.findIndex((l) => flat(l).includes(q));
}

export function directInfoSubmissionLine(what: string, quote: string, lines: readonly string[]): string {
  const topic = `${what} ${quote}`;
  const asksId = INFO_ASK_STUDENT_ID.test(topic);
  const asksPhone = INFO_ASK_PHONE.test(topic);
  const asksEmail = INFO_ASK_EMAIL.test(topic);
  if (!asksId && !asksPhone && !asksEmail) return "";
  if (HEAVY_FILE_DELIVERABLE.test(what)) return "";
  const q = flat(quote);
  const at = findQuoteOriginIndex(lines, q);
  const start = at >= 0 ? at + 1 : 0;
  for (let i = start; i < lines.length; i++) {
    if (i === at) continue;
    const raw = lines[i].trim();
    if (!SELF_LINE.test(raw)) continue;
    const body = raw.replace(SELF_LINE, "").replace(CONTEXT_TAIL, "").trim();
    if (!body || body.length > 60 || SENT_MEDIA.test(body) || INFO_DEFER_OR_ISSUE.test(body)) continue;
    const isRealId = asksId && STUDENT_ID_VALUE.test(body) && !NON_STUDENT_ID_CTX.test(body);
    if (isRealId || (asksPhone && MOBILE_PHONE_VALUE.test(body)) || (asksEmail && EMAIL_VALUE.test(body))) {
      return body;
    }
  }
  return "";
}

function sharesConcreteTopic(a: string, b: string): boolean {
  if (sharesLatin(a, b)) return true;
  const bigrams = (s: string): Set<string> => {
    const out = new Set<string>();
    for (const seg of s.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
      for (let i = 0; i < seg.length - 1; i++) {
        const bg = seg.slice(i, i + 2);
        if (!GENERIC_TOPIC_WORDS.has(bg)) out.add(bg);
      }
    }
    return out;
  };
  const A = bigrams(a), B = bigrams(b);
  for (const x of A) if (B.has(x)) return true;
  return false;
}

const DOWNSTREAM_DELIVERY_ACTION = /(?:送去|送过去|送掉|送了|送达|交去|交到|交给|提交|上交|寄出|寄给|寄掉|签字|代签|盖章|用印|张贴|归还)/;
const DOWNSTREAM_DONE_IN_BODY = /(?:送|交|提交|寄|签|盖|贴|还|发)/;
const INTERMEDIATE_PICKUP_VERB = new Set(["拿", "取", "领"]);
const CONDITIONAL_AFTER_DONE = /(?:完|好)了?(?:之后|以后|后再|再去|再给|再发|再交|再把|就去|就发|就交)/;
const UNRELATED_CASUAL_OBJ = /(?:奶茶|咖啡|外卖|早饭|午饭|晚饭|夜宵|零食|饮料|烤鸭|火锅|烧烤|衣服|鞋子|游戏|门票|电影票|快递地址|收货地址)/;

export function sharesActionVerbDone(body: string, topic: string): boolean {
  const b = body.trim();
  if (!b || !ownerReportedDone(b) || CONDITIONAL_AFTER_DONE.test(b)) return false;
  const casualMatch = UNRELATED_CASUAL_OBJ.exec(b);
  if (casualMatch && !topic.includes(casualMatch[0])) return false;
  const requiresDownstream = DOWNSTREAM_DELIVERY_ACTION.test(topic);
  const hasDownstreamDone = DOWNSTREAM_DONE_IN_BODY.test(b);
  CONCRETE_VERB_DONE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CONCRETE_VERB_DONE.exec(b)) !== null) {
    const v = m[1] || m[2];
    if (!v || !topic.includes(v)) continue;
    if (requiresDownstream && INTERMEDIATE_PICKUP_VERB.has(v) && !hasDownstreamDone) continue;
    return true;
  }
  return false;
}

function isOnlyIntermediatePickup(body: string, topic: string): boolean {
  if (!DOWNSTREAM_DELIVERY_ACTION.test(topic)) return false;
  if (DOWNSTREAM_DONE_IN_BODY.test(body) || /(?:办完|办好|搞定|完成|弄完|弄好|处理完|做完|完毕)/.test(body)) return false;
  return /(?:拿|取|领)(?:到|好|完|回|走)?了|(?:已经?|已)(?:拿|取|领)/.test(body);
}

const ARRIVAL_LOCATION_TODO_RE = /(?:到达|到了)(?:后|之后|了)?(?:发|发个|发一下|给|告诉|报一下).{0,8}(?:定位|位置|地址|房间号?|包厢|包间|门牌)/;
const LOCATION_SHARE_CUE_RE = /(?:定位|位置|地址|\[位置\]|二楼|三楼|四楼|五楼|\d+\s*楼|旁边|对面|门口|入口|大厅|包厢|包间|房间|(?<![a-zA-Z0-9])[a-zA-Z]\d{1,3}(?![a-zA-Z0-9])|发了图片[：:].{0,120}(?:酒店|宾馆|KTV|影城|楼|广场|门口|店|馆|大厦|中心|火锅|餐厅))/i;
const SHORT_LOCATION_ACK_RE = /^(?:ok+|okay|好[的嘞]?|收到|行|嗯+|马上|来啦?|马上去|知道了?)[啦了呀啊哈呢!！。.~]*$/i;
const LOCATION_DEFER_RE = /(?:还没到|快到了|在路上|一会发|待会发|等会发|先别发|没找着|在哪呢|[？?]$)/;

export function collaborativeLocationFulfilled(what: string, quote: string, lines: readonly string[]): string {
  if (!ARRIVAL_LOCATION_TODO_RE.test(what)) return "";
  const q = flat(quote);
  const at = findQuoteOriginIndex(lines, q);
  if (at < 0) return "";
  const reqMatch = /^([^：:\n]{2,14})[：:]/.exec(quote.trim());
  const requester = reqMatch && !SELF_LINE.test(quote.trim()) ? reqMatch[1].trim() : "";

  let sawLocationShareAt = -1;
  let ownerLocationLine = "";
  let requesterAckLine = "";
  let downstreamLine = "";

  for (let i = at + 1; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw) continue;
    const isOwner = SELF_LINE.test(raw);
    const body = currentReply(raw).replace(/^[^：:\n]{1,22}[：:]?\s*/, "").replace(CONTEXT_TAIL, "").trim();
    if (!body || LOCATION_DEFER_RE.test(body)) continue;

    if (isOwner) {
      if (LOCATION_SHARE_CUE_RE.test(raw)) {
        sawLocationShareAt = sawLocationShareAt < 0 ? i : sawLocationShareAt;
        ownerLocationLine = body;
      }
      continue;
    }

    const spk = /^([^：:\n]{2,14})[：:]/.exec(raw)?.[1]?.trim() ?? "";
    const isRequester = Boolean(requester && spk && (spk === requester || spk.includes(requester) || requester.includes(spk)));
    if (!isRequester && LOCATION_SHARE_CUE_RE.test(raw)) {
      sawLocationShareAt = sawLocationShareAt < 0 ? i : sawLocationShareAt;
    }
    if (isRequester && sawLocationShareAt >= 0 && i > sawLocationShareAt && body.length <= 20 && SHORT_LOCATION_ACK_RE.test(body)) {
      requesterAckLine = `${spk}：${body}`;
    }
    if (isRequester && /(?:忘在|落在|好像在.{0,8}桌子上?|忘拿|帮我拿一下)/.test(body)) {
      downstreamLine = `${spk}：${body}`;
    }
  }

  if (ownerLocationLine) return ownerLocationLine;
  if (sawLocationShareAt >= 0 && requesterAckLine) return requesterAckLine;
  if (downstreamLine) return downstreamLine;
  return "";
}

export function ownDoneLine(what: string, quote: string, lines: readonly string[]): string {
  const q = flat(quote);
  const at = findQuoteOriginIndex(lines, q);
  const topic = `${what} ${quote}`;
  const start = at >= 0 ? at + 1 : 0;
  for (let i = start; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!SELF_LINE.test(raw)) continue;
    const body = currentReply(raw).replace(SELF_LINE, "").replace(CONTEXT_TAIL, "").trim();
    if (!ownerReportedDone(body) || CONDITIONAL_AFTER_DONE.test(body) || insufficientSessionEvidence({ what, quote }, body)) continue;
    if (isOnlyIntermediatePickup(body, topic)) continue;
    if (i === at) continue;
    const prefix = body.slice(0, body.search(DONE_SAID)).replace(/^(?:嗯+|好[的嘞]?|行|ok|我|刚刚?|都|已经?|[，,。\s])+/i, "");
    const rightAfter = at >= 0 && i > at && i - at <= 2 && !prefix;
    if (rightAfter || sharesWords(body, topic) || sharesLatin(body, topic) || sharesActionVerbDone(body, topic)) return body;
  }
  return directInfoSubmissionLine(what, quote, lines) || collaborativeLocationFulfilled(what, quote, lines);
}

const UNRELATED_INVOICE_FILE = /(?:发票|报销|水电|账单|车票|行程单)/;
const ACADEMIC_DOC_TOPIC = /(?:论文|汇报|报告|PPT|幻灯片|作业|综述|讲稿|简历|方案|设计)/i;

export function sentAndAckedDetail(
  quote: string,
  lines: readonly string[],
  opts: { requireQuote?: boolean; topic?: string } = {},
): { file: string; ack: string } | null {
  const q = flat(quote);
  const start = findQuoteOriginIndex(lines, q);
  if (opts.requireQuote && q.length >= 2 && start < 0) return null;
  const topic = opts.topic || quote;
  let sentName = "";
  for (let i = Math.max(0, start + 1); i < lines.length; i++) {
    const line = lines[i].trim();
    const sm = SELF_SENT_FILE.exec(line);
    if (sm) {
      const candidate = sm[1].trim();
      if (ACADEMIC_DOC_TOPIC.test(topic) && !UNRELATED_INVOICE_FILE.test(topic) && UNRELATED_INVOICE_FILE.test(candidate)) {
        continue;
      }
      sentName = candidate;
      continue;
    }
    if (!sentName || SELF_LINE.test(line)) continue;
    const reply = line.replace(/^[^：:]{1,30}[：:]\s*/, "").trim();
    if (!reply) continue;
    if (ACK_NOT_DONE.test(reply)) { sentName = ""; continue; }
    if ((reply.length <= 24 && ACK_REPLY.test(reply)) || isPeerAckDownstreamHandoff(line)) {
      return { file: sentName, ack: reply };
    }
  }
  return null;
}

export function sentAndAckedInChat(quote: string, lines: readonly string[], requireQuote = false): string {
  return sentAndAckedDetail(quote, lines, { requireQuote })?.file ?? "";
}

export function pastRecapInChat(what: string, quote: string, lines: readonly string[]): { reason: string; evidence: string } | null {
  const q = flat(quote);
  const at = q.length >= 2 ? lines.findIndex((l) => flat(l).includes(q)) : -1;
  const quoteLine = at >= 0 ? lines[at].trim() : "";
  const quoteIsOwn = quoteLine ? SELF_LINE.test(quoteLine) : false;

  const winStart = at >= 0 ? Math.max(0, at - 2) : 0;
  const winEnd = at >= 0 ? Math.min(lines.length, at + 7) : lines.length;
  for (let k = winStart; k < winEnd; k++) {
    const askLine = lines[k].trim();
    if (SELF_LINE.test(askLine) || !PAST_ASK.test(askLine)) continue;
    for (let j = k + 1; j < Math.min(lines.length, k + 4); j++) {
      const rep = lines[j].trim();
      if (!SELF_LINE.test(rep)) continue;
      const body = rep.replace(SELF_LINE, "").replace(CONTEXT_TAIL, "").trim();
      if (SENT_MEDIA.test(body)) continue;
      if ((j === at || quoteIsOwn || at < 0) && sharesConcreteTopic(body, what)) {
        return { reason: `回答对方问的过去已做事项（${askLine.slice(0, 28)}）`, evidence: body.slice(0, 60) };
      }
    }
  }

  if (at >= 0 && quoteIsOwn) {
    for (let d = 0; d < at; d++) {
      const raw = lines[d].trim();
      if (!SELF_LINE.test(raw)) continue;
      const body = currentReply(raw).replace(SELF_LINE, "").replace(CONTEXT_TAIL, "").trim();
      if (!ownerReportedDone(body)) continue;
      const ctxWindow = lines.slice(Math.max(0, d - 6), Math.min(lines.length, d + 2)).join(" ");
      if (sharesConcreteTopic(ctxWindow, what)) {
        return { reason: "此前已在本聊天确认完成，且后续无新的他人指派", evidence: body.slice(0, 60) };
      }
    }
  }
  return null;
}

export function offerDoneSince(o: { from: string; task: string; ask: string; at: number; deliver?: { todo: string } }, now = Date.now()): { chat: string; line: string } | null {
  if (!chatLabelOf(o.from)) return null;
  return ownDoneSince(o.from, `${o.deliver?.todo ?? ""} ${o.task} ${o.ask}`, "", o.at, now);
}

export function chatLabelOf(from: string): string {
  return chatLabelFromSource(from);
}

const SHOT = /^手机(截图|拍的照片|里的文件)?/;
const SHOT_LOOKBACK_MS = 14 * 24 * 3600_000, SHOT_SCAN = 3000;

function chatOfShot(quote: string, now: number): string {
  const q = flat(quote);
  if (q.length < 8) return "";
  const head = q.slice(0, 8), tail = q.slice(-8);
  const rows = chatEvidence("", now - SHOT_LOOKBACK_MS, now, SHOT_SCAN);
  for (let i = rows.length - 1; i >= 0; i--) {
    const s = flat(rows[i].text);
    if (s.includes(head) || s.includes(tail)) return rows[i].sourceLabel;
  }
  return "";
}

function resolveChat(source: string, quote: string, now: number): string {
  return chatLabelOf(source) || (SHOT.test(source) ? chatOfShot(quote, now) : "");
}

export function ownDoneSince(source: string, what: string, quote: string, atMs: number, now = Date.now()): { chat: string; line: string } | null {
  try {
    const chat = resolveChat(source, quote, now);
    if (!chat) return null;
    const lookback = quote.trim().length >= 2 ? 7 * 86_400_000 : 3600_000;
    const lines = chatEvidence(chat, atMs - lookback, now + 1, 300).map((x) => x.text);
    const line = ownDoneLine(what, quote, lines);
    return line ? { chat, line } : null;
  } catch { return null; }
}

const CONCRETE_OBJECT_NOUNS = /[表卷卡单票章书货件签码账]/g;
function sharesConcreteObjectWithVerb(context: string, topic: string): boolean {
  const ctxObjs = new Set(context.match(CONCRETE_OBJECT_NOUNS) ?? []);
  if (!ctxObjs.size) return false;
  for (const ch of ctxObjs) {
    if (topic.includes(ch)) return true;
  }
  return false;
}

export function matchCrossChatOwnDone(
  what: string,
  quote: string,
  rowsByChat: ReadonlyMap<string, readonly string[]>,
): { chat: string; line: string } | null {
  const topic = `${what} ${quote}`;
  for (const [chat, lines] of rowsByChat) {
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i].trim();
      if (!SELF_LINE.test(raw)) continue;
      const body = currentReply(raw).replace(SELF_LINE, "").replace(CONTEXT_TAIL, "").trim();
      if (!ownerReportedDone(body) || insufficientSessionEvidence({ what, quote }, body)) continue;
      if (sharesConcreteTopic(body, topic)) {
        return { chat, line: body };
      }
      if (sharesActionVerbDone(body, topic)) {
        const nearbyCtx = lines.slice(Math.max(0, i - 3), i + 1).join(" ");
        if (sharesConcreteTopic(nearbyCtx, topic) || sharesConcreteObjectWithVerb(nearbyCtx, topic)) {
          return { chat, line: body };
        }
      }
    }
  }
  return null;
}

export function ownDoneAcrossChatsSince(
  what: string,
  quote: string,
  atMs: number,
  now = Date.now(),
): { chat: string; line: string } | null {
  if (!Number.isFinite(atMs) || atMs <= 0 || now < atMs) return null;
  try {
    const rows = chatEvidence("", atMs, now + 1, 240);
    if (!rows.length) return null;
    const byChat = new Map<string, string[]>();
    for (const r of rows) {
      const label = r.sourceLabel || "微信";
      const list = byChat.get(label) ?? [];
      list.push(r.text);
      byChat.set(label, list);
    }
    return matchCrossChatOwnDone(what, quote, byChat);
  } catch {
    return null;
  }
}

export function sentAndAckedSince(source: string, quote: string, atMs: number, now = Date.now()): { chat: string; file: string; ack: string } | null {
  try {
    const chat = resolveChat(source, quote, now);
    if (!chat) return null;
    const lines = chatEvidence(chat, atMs - 7 * 86_400_000, now + 1, 300).map((x) => x.text);
    const hit = sentAndAckedDetail(quote, lines, { requireQuote: true });
    return hit ? { chat, ...hit } : null;
  } catch { return null; }
}

export function pastRecapSince(source: string, what: string, quote: string, atMs: number, now = Date.now()): { chat: string; reason: string; evidence: string } | null {
  try {
    const chat = resolveChat(source, quote, now);
    if (!chat) return null;
    const lines = chatEvidence(chat, atMs - 7 * 86_400_000, now + 1, 300).map((x) => x.text);
    const hit = pastRecapInChat(what, quote, lines);
    return hit ? { chat, ...hit } : null;
  } catch { return null; }
}
