const SELF_LINE = /^我（主人自己）[：:]?/;
const TAKES_IT = /我(来|去|要|会|得|先|帮|把|负责|做|写|弄|改|交|发)/;
export const forwardedChat = (line: string) =>
  /^(?:我（主人自己）\s*[：:]?\s*|[^：:\n]{1,60}[：:]\s*)?转发了聊天记录[：:]/.test(line.trim());
export function currentReply(line: string): string {
  return line.replace(/^(?:[^：:\n]{1,60}[：:])?\s*（回复[\s\S]*?」）\s*\[引用\]\s*/, "");
}

const MEDIA_TAG_TAIL = /\s+(?:发了图片|发来文件|发了语音|发了视频|转发了聊天记录|分享了)$/;

export function lineSpeakerAndBody(line: string): { speaker: string; body: string } {
  const trimmed = line.trim();
  const m = /^([^：:\n]{1,60})[：:]/.exec(trimmed);
  const rawSpeaker = m?.[1]?.trim() ?? "";
  const speaker = rawSpeaker.replace(MEDIA_TAG_TAIL, "").trim();
  const fresh = currentReply(trimmed);
  const body = (fresh !== trimmed ? fresh : m ? trimmed.slice(m[0].length) : trimmed).trim();
  return { speaker, body };
}

export function sameSpeakerBurst(
  lines: readonly string[],
  index: number,
  maxRadius = 3,
): { start: number; end: number; speaker: string; bodies: string[]; joined: string } {
  if (index < 0 || index >= lines.length) {
    return { start: index, end: index, speaker: "", bodies: [], joined: "" };
  }
  const cur = lineSpeakerAndBody(lines[index]);
  if (!cur.speaker || forwardedChat(lines[index])) {
    return { start: index, end: index, speaker: cur.speaker, bodies: [cur.body], joined: cur.body };
  }
  let start = index;
  while (start > 0 && index - start < maxRadius) {
    const prev = lines[start - 1];
    if (forwardedChat(prev) || lineSpeakerAndBody(prev).speaker !== cur.speaker) break;
    start--;
  }
  let end = index;
  while (end + 1 < lines.length && end - index < maxRadius) {
    const next = lines[end + 1];
    if (forwardedChat(next) || lineSpeakerAndBody(next).speaker !== cur.speaker) break;
    end++;
  }
  const bodies = lines.slice(start, end + 1).map((l) => lineSpeakerAndBody(l).body);
  return { start, end, speaker: cur.speaker, bodies, joined: bodies.join(" ") };
}

export function findQuoteLineIndex(lines: readonly string[], flatQuote: string): number {
  if (!flatQuote) return -1;
  const single = lines.findIndex((p) => currentReply(p).replace(/\s+/g, "").includes(flatQuote));
  if (single >= 0) return single;
  if (lines.some((p) => currentReply(p) !== p && p.replace(/\s+/g, "").includes(flatQuote))) return -1;
  for (let i = 0; i < lines.length; i++) {
    const { speaker } = lineSpeakerAndBody(lines[i]);
    if (!speaker || forwardedChat(lines[i])) continue;
    let end = i;
    while (end + 1 < lines.length && end - i < 3) {
      const nxt = lines[end + 1];
      if (forwardedChat(nxt) || lineSpeakerAndBody(nxt).speaker !== speaker) break;
      end++;
    }
    if (end > i) {
      const bodies = lines.slice(i, end + 1).map((l) => lineSpeakerAndBody(l).body.replace(/\s+/g, ""));
      const runFlat = bodies.join("");
      const at = runFlat.indexOf(flatQuote);
      if (at >= 0) {
        let offset = 0;
        for (let k = 0; k < bodies.length; k++) {
          offset += bodies[k].length;
          if (offset > at) return i + k;
        }
        return i;
      }
      i = end;
    }
  }
  return -1;
}

const strip = (line: string) => currentReply(line.trim()).replace(SELF_LINE, "").replace(/^[：:\s]+/, "");

export const isOwnLine = (line: string): boolean => SELF_LINE.test(line.trim());

const TO_ALL = /大家|同学们|各位|各组|每组|每个组|小组|每个小组|全班|你们|每个人|所有人|全体|举手|课堂作业|课后作业|期末(?:论文|作业|汇报|报告)/;
export function unclaimedInvitation(text: string): boolean {
  if (/(?:我报名|我来参加|我愿意参加|我来负责|我确定参加)/.test(text) && !/(?:如果|假如|要是|不代表|不是说)我/.test(text)) return false;
  return /有(?:没有)?(?:哪位)?(?:同学|人|朋友|伙伴).{0,5}愿意|有(?:没有|哪位|哪几位|没有哪位).{0,10}(?:愿意|自愿|想要参加|想报名)|(?:感兴趣|有意向|有兴趣|愿意参加).{0,12}(?:可以|欢迎|报名|私聊|联系)|(?:招募(?:志愿者|成员|队员|参加者|参与者)|公开招募|自愿报名|欢迎.{0,8}报名|征集(?:志愿者|人选)|谁愿意|有意者)/.test(text);
}
export function explicitlyJoking(text: string): boolean {
  return /(?:开个玩笑|开玩笑的|逗你玩|逗你的|骗你的|纯属玩笑|说着玩的|别当真)/.test(text) && !/(?:不开玩笑|不是开玩笑|没开玩笑|不是说着玩的|不是骗你的)/.test(text);
}

export function prankBanterTodo(text: string): boolean {
  if (/请假|报备|解释|说明原因|旧(?:卡|手机|号码|账号)|银行卡|医保|社保|侵权|违规|骗子/.test(text)) return false;
  return (
    /(?:帮|替|用.{1,10}(?:号|账号|学习通|微信|手机).{0,6})(?:你|他|她)?[^\n，,。]{0,18}(?:(?:说|发(?:消息|一下)?|告诉(?:老师|导员|辅导员|领导|老板|家长)).{0,8}(?:要|在|去)?(?:旷课|逃课|翘课|翘班|摸鱼|不想干了)|告状|举报(?:你|他|她)(?!的?(?:侵权|骗子))|(?:把(?:你|他|她)的?号|给你|替你)(?:销了|注销)|退学|辞职|拉黑(?:你|他|她))/.test(text)
  );
}
export function heardForOwner(text: string, aliases: readonly string[], inClass: boolean): boolean {
  if (explicitlyJoking(text) || unclaimedInvitation(text)) return false;
  if (aliases.some((a) => a.length >= 2 && text.includes(a))) return true;
  if (!inClass) return false;
  return TO_ALL.test(text) && !generalTeaching(text);
}

const DIRECT_SECOND_PERSON_ASK = /(?:你|您)(?:到时候|下周|明天|今天|周[一二三四五六日天]|抽(?:个)?时间|抽空|帮我|帮忙|记得|顺便|有空|方便的话|先|去|来|看下|看一下|改一下|发我|发一下|核实|确认|处理|弄一下|带一下|取一下|拿一下|整理|提交|交一下|填一下)|(?:麻烦|拜托|辛苦|请|让|叫)(?:你|您)|(?:交给|发给|传给|带给|留给)(?:你|您)|等(?:你|您)/;
const IMPERATIVE_AFTER_NAMED = /帮我|帮忙|麻烦|拜托|辛苦|记得|抽(?:个)?时间|抽空|取一下|拿一下|发我|发一下|交一下|改一下|看一下|处理一下|确认一下/;

export function heardInOwnerDialogue(
  line: string,
  points: readonly string[],
  before: readonly string[],
  aliases: readonly string[],
  inClass: boolean,
): boolean {
  const body = line.replace(/^[^：:]*[：:]/, "").trim();
  if (explicitlyJoking(body) || unclaimedInvitation(body)) return false;
  if (heardForOwner(body, aliases, inClass)) return true;

  const lineIdx = points.indexOf(line);
  const priorLines = [...before.slice(-6), ...(lineIdx > 0 ? points.slice(0, lineIdx) : [])];
  const validAliases = aliases.filter((a) => a.trim().length >= 2);
  const calledEarlier = validAliases.length > 0 && priorLines.some((ln) => {
    if (isOwnLine(ln)) return false;
    const b = ln.replace(/^[^：:]*[：:]/, "");
    return validAliases.some((a) => b.includes(a));
  });
  if (calledEarlier && (DIRECT_SECOND_PERSON_ASK.test(body) || IMPERATIVE_AFTER_NAMED.test(body))) {
    return true;
  }

  const ownerSpokeEarlier = priorLines.some((ln) => isOwnLine(ln) && strip(ln).length >= 2);
  if (ownerSpokeEarlier && DIRECT_SECOND_PERSON_ASK.test(body)) {
    return true;
  }
  if (/^旁边的人（声音有点像我/.test(line.trim()) && lineIdx >= 0) {
    const start = Math.max(0, lineIdx - 3);
    const end = Math.min(points.length, lineIdx + 4);
    if (points.slice(start, end).some((ln, off) => start + off !== lineIdx && isOwnLine(ln) && strip(ln).length >= 2)) {
      return true;
    }
  }
  return false;
}

export function generalTeaching(text: string): boolean {
  const expectation = /(?:学完|学懂|理解|听懂|掌握|记住|弄懂|搞懂).{0,24}(?:提问|学完|听懂|理解|这个|这块)|(?:提问|考考).{0,40}(?:学完|弄懂|掌握)|(?:大家|你们|同学们).{0,8}(?:要|需要|应该|一定|务必|必须).{0,4}(?:理解|掌握|记住|听懂)/;
  return expectation.test(text) && !/提交|上交|作业|签到|截止|之前.{0,10}(?:学完|完成)|[周日天点].{0,4}前.{0,4}学完/.test(text);
}

const DISCOURSE_OPENER = /^(?:(?:嗯|哦|啊|唉|哎|那|好吧|行吧|确实|其实|不过|但是|也是)[，,、\s]*)?(?:你|您)(?:(?:说|讲)得?(?:挺|很|也|都)?(?:对|没错|有道理|在理|也是|是)|别说|知道(?:吗|不|吧)?|猜(?:猜)?|听我说|先别(?:急|慌|说|管)|别急|别慌|看(?=[，,、：:啊呀嘛吧])|想(?=[，,、：:啊呀嘛吧]))[，,、：:啊呀嘛吧\s]*/;
const PIVOT_CONJ = /(?:但是|不过|可是|然而|反正)/;
const SECOND_PERSON_IMPERATIVE = /别忘|记得|早点|快点|赶紧|注意|顺便|帮忙|发我|给我|带一下|拿一下|去一下/;
const EVENT_ANCHOR = /明天|后天|大后天|下周|周[一二三四五六日天]|星期|\d{1,2}[月号点]|(?<![\d.])(?:1[0-2]|0?[1-9])\.(?:3[01]|[12]\d|0?[1-9])(?![\d.])|考试|开会|答辩|汇报|面试|上课|截止|要交|集合|体检|出发/;

export function ownLineAboutOther(line: string): boolean {
  const t = strip(line);
  if (TAKES_IT.test(t)) return false;
  const body = t.replace(DISCOURSE_OPENER, "");
  const head = /^(.{0,6}?)(你|您)/.exec(body);
  if (!head || /[问叫让跟和给找帮告诉知催请求等]/.test(head[1])) return false;
  const pivot = PIVOT_CONJ.exec(body);
  if (pivot) {
    const after = body.slice(pivot.index + pivot[0].length).replace(/^[，,、\s]+/, "");
    if (after && !/[你您]/.test(after) && !SECOND_PERSON_IMPERATIVE.test(after) && EVENT_ANCHOR.test(after)) {
      return false;
    }
  }
  return true;
}

const CLAIM = /我报名|我愿意参加|我参加|我来(?!了)|我(弄|做|写|加|改|搞|接|帮|负责)|交给我|包在我|我把|我去(办|弄|做|交|拿|问|取)|我可以(做|弄|写|加|改|帮)|我(?:明天|今天|回头|待会|一会|稍后|晚上|下午|上午)?(?:跟|和|找|联系).{1,12}(?:说一声|确认|沟通|打招呼|联系一下)/;
const CANNOT = /我(来|弄|做|写|加|改|搞|接|帮)(不了|不来|不动)|不用我|别让我/;

export function ownLineClaims(line: string): boolean {
  if (!isOwnLine(line) || forwardedChat(line)) return false;
  const t = strip(line);
  return CLAIM.test(t) && !CANNOT.test(t);
}

const HEARSAY = /(说是|听说|据说)[。！!~～…\s]*$|^(听说|据说)/;
const BUSY_NOW = /^(我?(在|正在))[^，,。]{1,12}/;
const SELF_RHETORICAL_DOUBT = /^(?:[^，,。！？?!]{0,12}(?:能|能不能|来得及|来不及|搞得定|够不够|行不行)\s*(?:做完|弄完|写完|改完|修完|修好|完成|搞定|赶完|跑完|上线)?[吗么呢啊？?\s]*$|(?:这|这个|现在|到底)?(?:怎么|咋)(?:办|调|修|改|分类|弄|选)[呢啊？?\s]*$)/;
const SELF_ASKING_OTHER_PLAN = /(?:(?:打算|准备|计划|想好了?|决定|要).{0,12}(?:多久|几天|几周|几个月|几点|什么时候|啥时候|去哪|哪儿|哪里|干啥|干嘛|吃啥|吃什么|买啥|啥|什么)|(?:喝完|吃完|打完|玩完|考完|忙完).{0,8}(?:打算|准备|要|宣布).{0,10}(?:多久|几天|几周|几点|啥|什么))[^，,。！!]{0,4}[吗么呢啊呀吧？?！!。.\s]*$/;
const SELF_EXPLICIT_COMMIT = /我(?:打算|准备|计划|决定|答应|报名|提醒|安排)|提醒我|帮我记|记一下/;
const LATER = /明天|后天|下周|周[一二三四五六日天]|星期|\d+[月号点]|(?<![\d.])(?:1[0-2]|0?[1-9])\.(?:3[01]|[12]\d|0?[1-9])(?![\d.])|之前|要交|截止/;

export function ownLineNotTodo(line: string): boolean {
  const t = strip(line);
  if (TAKES_IT.test(t) || SELF_EXPLICIT_COMMIT.test(t)) return false;
  if (SELF_ASKING_OTHER_PLAN.test(t)) return true;
  if (LATER.test(t)) return false;
  return HEARSAY.test(t) || BUSY_NOW.test(t) || SELF_RHETORICAL_DOUBT.test(t);
}

const OTHER_PARTY_HEAD = /^(?:对方|别人|同学|室友|朋友|同事|队友)(?:说|问|要|打算|准备|计划|回应|表示|提议|试了|怀疑|想|得|会|把|在)/;
const DIRECTED_TO_OWNER = /(?:让|叫|请|催|提醒|安排|委托|交代|要求)主人|主人(?:要|会|得|答应|同意|负责|打算|准备)/;

export function otherPartySummaryQuote(quote: string): boolean {
  const t = quote.trim();
  if (!t || !OTHER_PARTY_HEAD.test(t)) return false;
  return !DIRECTED_TO_OWNER.test(t);
}

const SCHEDULED_COMMIT = /约|明天|后天|下周|周[一二三四五六日天]|星期|\d{1,2}[:：点]\d{0,2}|五排|开黑|组队|一起|截止|提交|上交/;
const EPHEMERAL_LEISURE_TODO = /^(?:先|直接|马上)?(?:开游戏|开一把|打一把|玩一把|来一把|等外卖)/;
const EPHEMERAL_LEISURE_QUOTE = /(?:直接|先|干脆|正好|趁着).{0,6}(?:开一把|打一把|玩一把|来一把)|(?:等外卖|外卖.{0,8}半.?小时).{0,16}(?:开一把|打一把|玩一把|开游戏)/;

export function ephemeralImmediateTodo(userTodo: string, quote: string): boolean {
  const todo = userTodo.trim();
  const q = quote.trim();
  if (!todo) return false;
  if (SCHEDULED_COMMIT.test(todo) || SCHEDULED_COMMIT.test(q)) return false;
  return EPHEMERAL_LEISURE_TODO.test(todo) || (EPHEMERAL_LEISURE_QUOTE.test(q) && /游戏|一把|外卖/.test(todo));
}
