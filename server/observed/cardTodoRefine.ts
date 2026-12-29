import { hasFurtherWork } from "../goals/attended";
import { insufficientSessionEvidence } from "../goals/resultReceipt";
import type { JudgeChat } from "../judge/JudgeChat";
import { clockOnTodoDay, clockWithoutDay, dueFromQuote, groundedDueAt } from "../judge/todoJudge";
import type { ReadyFile } from "../readyFiles";
import { appDayKey, appHm } from "../timezone";
import { lastManualDecisionAt, reopenedByOwner, type TodoRow } from "../todos";
import { isAssumedOrPeriodEndPhrase, isFutureFixedScheduleBlockedFromDone } from "../todoLogic";
import { claimHints } from "../goals/eventOffers";
import { expandChatEvidenceLines, forbiddenPeerDivisionMutation, formatDivisionForPrompt, ledgerFromTodo } from "../goals/taskDivision";
import type { FoundMaterial } from "./materialsRun";
import { courseNamesOf, coursesConflict } from "./materials";
import { timetable } from "../schedule/store";
import type { TimetableEntry } from "../schedule/logic";

export interface RefineCardSource {
  key: string;
  kind: "ask" | "event" | "todo";
  title: string;
  quote: string;
  where: string;
  atMs: number;
  said: "yes" | "no" | "open";
}

export interface CardForRefine {
  id: string;
  title: string;
  at: number;
  endAt: number;
  sources: readonly RefineCardSource[];
  direct?: readonly FoundMaterial[];
  files?: readonly ReadyFile[];
  filesDone?: boolean;
  notMine?: number;
  todoRefinedSigs?: Record<string, string>;
}

export interface RefineEvidence {
  key: string;
  atMs: number;
  where: string;
  title?: string;
  text: string;
  kind: "source" | "material" | "segment" | "file";
}

export interface NextWatchSpec {
  what: string;
  lookFor: string;
  keywords: string[];
}

export type CardRefineDecision =
  | { action: "keep" }
  | {
    action: "refine";
    what: string;
    dueAt?: string;
    summary: string;
    quote: string;
    evidenceKeys: string[];
  }
  | {
    action: "close";
    closeState: "done" | "cancelled";
    summary: string;
    quote: string;
    evidenceKeys: string[];
    nextWatch?: NextWatchSpec;
  };

const MAX_EVIDENCE_ITEMS = 18;
const MAX_REFINE_PER_RUN = 5;
const OPAQUE_IMAGE_ONLY = /^(?:[^：:]{1,20}(?:发了图片|发送了图片)[：:]\s*)?\[图片·还没看\]$/;
const CHITCHAT_NOISE_RE = /^(?:[^：:]{1,20}[：:]\s*)?(?:瓦[？?！!]*|上号|来不来|来耍|别罐|三排|五排|双排|开黑|打一把|打瓦|👌|ok|嗯ok|好的|好哒|行|收到|谢谢|哈哈+|牛逼|卧槽|666|\?\?+)$/i;
const CANCEL_SAID = /不用|不去|不来|不要|不做|不弄|不办|不考|不上|不参加|不需要|没必要|算了|取消|停办|停开|停课|暂停|作废|别弄|别做/;
const CANCEL_INVALID_RE = /改期|延期|推迟|顺延|改到|挪到|(?:没|没有|未|不会|不|别)(?:取消|停办|停开|停课|作废)|取消不了|还是照常|照旧|正常(?:进行|举行|开|上|办)|[?？]|(?:取消|停办|不办|不用去|不去了)(?:了)?(?:吗|嘛|没|了没|么)[。!！~]*$|(?:如果|要是|假如|万一|希望|但愿)|(?:差点|还)以为.{0,12}(?:取消|不用|不办)/;
const THIRD_PARTY_OWN_CANCEL_RE = /(?:我|我们|咱|咱们)(?:组里|组内|小组|团队|课题组|部门|公司|实验室|老板|导师|领导|班里|班上)|(?:我自己的?|我的)(?:组|汇报|会|例会|组会|课|项目|任务|活|答辩|工作)|(?:他们|他|她)(?:组里|组内|小组|团队|部门|公司|那边)/;
const FUTURE_ONLY = /一会|待会|等会|等下|明天|后天|下周|下次|回头|晚点|还没|还要|还得|要去|会记得|我看看|马上|快了|等确定|等主题/;
const DONE_STRONG = /办完了|做完了|弄好了|搞定了|完成了|已经交了|已经发了|发你了|发过去了|交完了|收到了|已收到|签完了|交上去了|已(?:经)?提交|结项了|不用再|结束了|已交付|这边是.{0,8}(?:作品|初稿|终稿|成片|报告|表格|文件|方案)|OK\s*差不多|差不多这样|好[，,\s]?我知道了|确认好了|通过了/i;
const ATTENDANCE_TODO_RE = /(?:去|到|来|回)(?:上(?:早|中|晚|夜|全|半)?班|值(?:早|晚|夜)?班|坐班|上课|开会|工位|公司|办公室|教室|实验室|见|找|吃饭|聚餐|参加)|(?:上(?:早|中|晚|夜|全|半)?班|值(?:早|晚|夜)?班|坐班|上课|开会)(?!前|后|时|期间|路上|顺路|表|名单|安排|群)/;
const OWNER_ARRIVAL_STRONG = /(?<![不没别未])(?:已经?来了|来了|已经?到了|到了|已到|到[^\n，,。]{0,6}门口了?|在[^\n，,。]{0,6}门口|[\u4e00-\u9fffA-Za-z0-9]{1,6}门口(?:了)?$|在工位|在办公室|坐着了)/;
const EVENT_ENDED_STRONG = /(?<![不没别未])(?:下班了|下课了|散会了|开完了|上完了|值完班了?)/;
const ARRIVAL_NEGATED = /没来|没到|不来|不去|取消|算了|改天|请假|快递|外卖/;
const LATER_NOSHOW_RE = /你人呢|怎么还没来|还没到吗|没来吗|怎么没来|不来了吗|没去|不去了|请假了|鸽了|取消了/;
const ARRIVAL_FUTURE_BLOCK = /明天|后天|下周|下次|回头|晚点|还没|还要|还得|要去|一会|待会|等会|等下|再说/;

function quotedFromOwner(itemText: string, fQuote: string): boolean {
  const parts = itemText.split(/\s*\/\s*/).map((s) => s.trim()).filter(Boolean);
  const hitPart = parts.find((p) => flat(p).includes(fQuote)) ?? itemText;
  return /^(?:我（主人自己）|主人(?:说|问)?)[：:]/.test(hitPart.trim());
}
const GENERIC_TOKENS = new Set([
  "主人", "自己", "对方", "这边", "那边", "这个", "那个", "什么", "怎么", "可以", "应该", "可能",
  "一下", "一个", "一些", "已经", "还没", "需要", "准备", "确定", "安排", "通知", "消息", "微信",
  "知道", "好的", "没有", "不是", "还是", "或者", "因为", "所以", "然后", "就是", "进行", "相关",
]);

function flat(s: string): string {
  return s.replace(/\s+/g, "");
}

function normWhat(s: string): string {
  return s.replace(/[\s，,。；;：:（）()【】\[\]「」"'·\-—_、]/g, "").toLowerCase();
}

function concreteTokens(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9_-]{1,15}|[\u4e00-\u9fff]{2,8}/g)) {
    const w = m[0];
    if (w.length < 2) continue;
    if (/^[\u4e00-\u9fff]+$/.test(w)) {
      if (w.length <= 4 && !GENERIC_TOKENS.has(w)) out.add(w);
      for (let i = 0; i + 2 <= w.length; i++) {
        const bi = w.slice(i, i + 2);
        if (!GENERIC_TOKENS.has(bi)) out.add(bi);
      }
    } else {
      out.add(w.toLowerCase());
    }
  }
  return [...out];
}

const INFORMAL_SKIP = new Set([
  "小时", "小心", "小学", "小组", "小事", "小孩", "小伙", "小姐", "小号", "小群", "小课",
  "小票", "小费", "小样", "小片", "小段", "小块", "小件", "小包", "小点", "小吃", "小店",
  "小区", "小雨", "小声", "小字", "小图", "小测", "小考", "小节", "小钱", "小气", "小看",
  "老板", "老总", "老师", "老是", "老家", "老实", "老早", "老远", "老久", "老妈", "老爸",
  "老婆", "老公", "老外", "老乡", "老友", "老铁", "老哥", "老姐", "老弟", "老妹", "老旧",
  "老年", "老人", "老天", "阿姨", "微信", "名片", "好友", "一下", "一个", "这个", "那个",
  "自己", "别人", "大家", "朋友", "同学", "同事", "室友", "客户", "甲方", "对方", "这边",
  "那边", "直接", "一会", "等会", "稍后", "待会", "回头", "晚点", "联系", "对接", "私聊",
]);

export function extractBridgedEntities(texts: readonly string[], exclude: readonly string[] = []): string[] {
  const skip = new Set([
    ...GENERIC_TOKENS,
    ...INFORMAL_SKIP,
    ...exclude.map((s) => s.trim()),
    "这个", "那个", "公司", "老师", "朋友", "视频", "项目", "工作", "这边", "那边", "客户", "老板",
    "方案", "初稿", "内容", "消息", "图片", "语音", "文件", "一下", "我们", "你们", "他们", "收到",
    "后续", "多多", "指教", "老总", "副总", "汇总", "大老", "各位", "大家", "所有", "两个", "两家",
    "一起", "今天", "明天", "下周", "时间", "通知", "活动", "仪式", "同学", "群里", "帮忙", "做事",
  ]);
  const out = new Set<string>();
  const add = (raw: string, allowLatin = false) => {
    const s = raw.trim().replace(/^[的把跟和给让叫请帮加推发转]+/, "").replace(/[的了呢吧啊呀哦哈]+$/, "");
    if (s.length < 2 || s.length > 12 || skip.has(s) || /^\d+$/.test(s)) return;
    if (!allowLatin && /^[a-z0-9_.-]+$/i.test(s)) return;
    if (allowLatin && /^(?:wechat|group|chat|test|file|image|video|audio|voice|admin|user|owner|null|none|true|false)$/i.test(s)) return;
    out.add(s);
  };
  for (const t of texts) {
    for (const m of t.matchAll(/(?:这个是|这是|对接|联系)([\u4e00-\u9fffA-Za-z]{2,6}?)(?:的|那边|这边|公司|项目)/g)) add(m[1]);
    for (const m of t.matchAll(/([\u4e00-\u9fff](?:总|老师|经理|主任|博士|教授|医生))/g)) {
      if (!/^(?:汇|副|老|请|找|跟|给|和|向|对|让|帮|是|的|有|无|各|全|每|一|两|多|这|那|个)/.test(m[1])) add(m[1]);
    }
    for (const m of t.matchAll(/([\u4e00-\u9fff]{2,6})(?:公司|集团|药业|医院|机构|平台|团队|代理)/g)) add(m[1]);
    for (const m of t.matchAll(/把([\u4e00-\u9fff]{2,4}?)(?:的)?(?:微信|微信号|名片|联系方式|电话|QQ|企微)?(?:推|发|转|分享)(?:给)?你/gi)) add(m[1]);
    for (const m of t.matchAll(/(?:推|发|转)(?:给)?你(?:一个|一下)?([\u4e00-\u9fff]{2,4}?)(?:的)?(?:微信|微信号|名片|联系方式)/g)) add(m[1]);
    for (const m of t.matchAll(/(?:^|[，,。！!？?\s你麻烦去先])加(?:一?下)?([\u4e00-\u9fff]{2,4}?)(?:的?(?:微信|好友)|一下|吧|呗|哦|呀|[，,。！!？?\s]|$)/g)) add(m[1]);
    for (const m of t.matchAll(/(?:让|叫|请)([\u4e00-\u9fff]{2,4}?)(?:直接|一会|等会|稍后|待会|回头|晚点)?(?:加你|联系你|找你|私聊你|私你|对接你|发你|问你)/g)) add(m[1]);
    for (const m of t.matchAll(/帮([\u4e00-\u9fff]{2,4}?)(?:做|改|写|看|弄|修|画|剪|整|查|填|设计|制作|整理)/g)) add(m[1]);
    for (const m of t.matchAll(/(?:把|推|加|找|跟|和|给|让|叫|帮|问|对接|联系|发给|转给|是|、|，|,)((?:小|老|阿)[\u4e00-\u9fff])(?![月周天年号点分秒个件条张份次])/g)) add(m[1]);
  }
  return [...out].slice(0, 12);
}

const TOPIC_STOPWORDS = new Set([
  ...GENERIC_TOKENS,
  ...INFORMAL_SKIP,
  "今天", "明天", "后天", "昨天", "上午", "下午", "晚上", "中午", "早上", "本周", "下周", "这周",
  "周一", "周二", "周三", "周四", "周五", "周六", "周日", "周天", "周末", "下月", "本月", "月初", "月底",
  "主题", "初稿", "终稿", "推进", "跟进", "沟通", "准备", "处理", "安排", "待办", "事项", "回复",
  "确认", "核对", "整理", "汇总", "提交", "发送", "完成", "牵线", "引荐", "帮忙", "开始", "继续",
  "项目", "工作", "任务", "内容", "时间", "问题", "情况", "东西", "方面", "计划", "方案", "两个",
  "两方", "合作", "一分", "分钟", "一条", "一份", "一个", "具体", "最新", "那版", "这份", "那份",
  "ok", "no", "yes", "dm", "id", "am", "pm", "vs", "to", "for", "the", "and",
]);

export function extractTopicKeywords(texts: readonly string[], exclude: readonly string[] = []): string[] {
  const skip = new Set([...TOPIC_STOPWORDS, ...exclude.map((s) => s.trim().toLowerCase())]);
  const out = new Set<string>();
  const add = (tok: string) => {
    const low = tok.trim().toLowerCase();
    if (low.length < 2 || low.length > 14 || skip.has(low) || /^\d+$/.test(low)) return;
    out.add(low);
  };
  for (const raw of texts) {
    const t = raw.replace(/[（(][^）)]{0,24}(?:牵线|引荐|转达|通知|等主题|待定)[^）)]*[）)]/g, " ");
    for (const m of t.matchAll(/[A-Za-z][A-Za-z0-9_-]{1,13}/g)) add(m[0]);
    for (const m of t.matchAll(/[\u4e00-\u9fff]{2,6}/g)) {
      const w = m[0];
      for (const seg of w.split(/[帮给让找做改写看弄修画发交去来到的和与跟把对为]/)) {
        const clean = seg.trim();
        if (clean.length >= 2 && clean.length <= 6) add(clean);
        if (clean.length >= 4) {
          add(clean.slice(0, 2));
          add(clean.slice(-2));
        }
      }
    }
  }
  return [...out].slice(0, 10);
}

const TOPIC_GROUP_TASK_CUE = /改|版|发|传|交|定|稿|做|弄|页|片|图|表|价|钱|时间|截止|联系|对接|思路|大纲|需求|素材|要求|模板|进度|ddl|ppt|pdf|doc|xls/i;
const EXAM_TODO_TOPIC_RE = /(?:考试|测验|小测|笔试|机考|口试|监考)/;
const EXAM_GIST_ANCHOR_RE = /(?:考试|考场|笔试|机考|口试|监考|开考|交卷|收卷|改卷|几号考|考[\u4e00-\u9fff]{1,4}|准考证|补考|缓考|[A-Z]\d{2,4})/i;

function fmtYmdHm(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "时间未知";
  return `${appDayKey(ms)} ${appHm(ms)}`;
}

export interface RawCrossSegment {
  id: string;
  at: number;
  channel: string;
  label: string;
  people: readonly string[];
  gist: string;
}

const CH_LABEL_MAP: Record<string, string> = {
  chat: "微信",
  phone: "手机截图",
  recording: "手机录音",
  ambient: "环境旁听",
  screen: "电脑屏幕",
  media: "视频",
  meeting: "会议",
  notify: "手机通知",
  email: "邮件",
};

function isLowSignalSegment(gist: string): boolean {
  const parts = gist.split(/\s*\/\s*/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return true;
  if (parts.every((p) => OPAQUE_IMAGE_ONLY.test(p) || CHITCHAT_NOISE_RE.test(p))) return true;
  return flat(gist).length < 4;
}

const REFINE_LIVE_OBLIGATION_RE = /(?:上台|汇报|答辩|演讲|到场|纸质手签|手签|监考|巡考|考试|面试)/;
const REFINE_WRITTEN_REPORT_RE = /(?:文字版报告|书面报告|研究报告|课程论文|小论文|实验报告|课程报告|纸质版报告)/;
const REFINE_CANCEL_OR_SWAP_RE = /(?:取消|不用|改为只|只需|不再|改由他人|别人汇报|换成.{0,6}汇报|换人)/;
const REFINE_RESCHEDULE_CUE_RE = /(?:改到|改成|改在|改为|改期|推迟|顺延|延后|延到|提前到|挪到|换到|调到|调整到)/;
const UNRELATED_SMS_NOISE_RE = /(?:汽车报废|补贴政策|营商环境评价|流量包|话费|信用卡|账单|验证码)/;

function todoPrimaryCourses(
  todo: Pick<TodoRow, "what"> & { originNote?: string },
  entries?: readonly TimetableEntry[],
): string[] {
  const tt = entries ?? (() => { try { return timetable(); } catch { return []; } })();
  if (!tt.length) return [];
  const fromWhat = courseNamesOf(todo.what, tt);
  if (fromWhat.length) return fromWhat;
  const firstLine = String(todo.originNote ?? "").split(/\r?\n/)[0] ?? "";
  return courseNamesOf(firstLine, tt);
}

export function selectCrossChannelEvidence(params: {
  card: Pick<CardForRefine, "title" | "sources" | "direct">;
  todo: Pick<TodoRow, "what" | "createdAt" | "originNote">;
  segments: readonly RawCrossSegment[];
  skipIds?: ReadonlySet<string>;
  chatNameOf: (where: string) => string;
  matcher: (seg: { channel: string; label: string; people: string[]; text: string }, chats: readonly string[], entities: readonly string[]) => boolean;
  maxTotal?: number;
  entries?: readonly TimetableEntry[];
}): RefineEvidence[] {
  const { card, todo, segments, skipIds, chatNameOf, matcher } = params;
  const maxTotal = params.maxTotal ?? 12;
  const tt = params.entries ?? (() => { try { return timetable(); } catch { return []; } })();
  const todoCourses = todoPrimaryCourses(todo, tt);
  const createdMs = Date.parse(todo.createdAt || "") || 0;
  const activeCutoff = createdMs > 0 ? createdMs - 3 * 86_400_000 : 0;

  const noteHeader = (todo.originNote || "").match(/^[^\r\n（(]{0,20}[（(]([^，,）)\r\n]{2,40})/)?.[1] ?? "";
  const originChat = noteHeader ? chatNameOf(noteHeader) : "";
  const activeChatsSet = new Set<string>();
  if (originChat) activeChatsSet.add(originChat);
  for (const s of card.sources) {
    if (OPAQUE_IMAGE_ONLY.test((s.quote || "").trim())) continue;
    if (activeCutoff > 0 && s.atMs > 0 && s.atMs < activeCutoff) continue;
    const ch = chatNameOf(s.where);
    if (ch) activeChatsSet.add(ch);
  }
  for (const d of card.direct ?? []) {
    if (activeCutoff > 0 && d.atMs > 0 && d.atMs < activeCutoff) continue;
    const ch = chatNameOf(d.where);
    if (ch) activeChatsSet.add(ch);
  }
  const activeChats = [...activeChatsSet];
  const baseEntitiesSet = new Set<string>();
  for (const ch of activeChats) {
    for (const part of ch.split(/[、,，\s/]+/)) {
      const clean = part.trim();
      if (clean.length >= 2 && clean.length <= 16 && !/^(我|主人|微信|群聊|手机录音|手机截图)$/.test(clean)) {
        baseEntitiesSet.add(clean);
      }
    }
  }
  const baseEntities = [...baseEntitiesSet];
  if (!activeChats.length && !baseEntities.length) return [];

  const pool = segments.filter((s) =>
    (!skipIds || !skipIds.has(s.id))
    && s.channel !== "media"
    && (createdMs === 0 || s.at >= createdMs - 3_600_000)
    && !isLowSignalSegment(s.gist)
    && !(todoCourses.length > 0 && coursesConflict(todoCourses, courseNamesOf(`${s.label} ${s.gist}`, tt)))
    && !(todoCourses.length > 0 && s.channel === "notify" && UNRELATED_SMS_NOISE_RE.test(s.gist)),
  );

  const primaryOrigin = pool
    .filter((s) => s.channel === "chat" && (originChat ? s.label === originChat : activeChats.includes(s.label)))
    .sort((a, b) => b.at - a.at)
    .slice(0, 6);
  const pickedIds = new Set(primaryOrigin.map((s) => s.id));

  const newGroupsAndOther = pool
    .filter((s) => !pickedIds.has(s.id) && s.channel !== "notify")
    .filter((s) => {
      if (s.channel === "chat") {
        const parts = s.label.split(/[、,，\s/]+/).map((x) => x.trim());
        return baseEntities.some((e) => parts.includes(e));
      }
      return matcher({ channel: s.channel, label: s.label, people: [...s.people], text: s.gist }, activeChats, baseEntities);
    })
    .sort((a, b) => b.at - a.at)
    .slice(0, 4);
  for (const s of newGroupsAndOther) pickedIds.add(s.id);

  const hop1 = [...primaryOrigin, ...newGroupsAndOther];

  const hop1GroupMembers: string[] = [];
  for (const s of hop1) {
    if (s.channel !== "chat" || !/[、,，/]/.test(s.label)) continue;
    for (const part of s.label.split(/[、,，/]+/)) {
      const clean = part.trim();
      if (clean.length >= 2 && clean.length <= 12 && !/^(我|主人|微信|群聊)$/.test(clean)
        && !activeChats.includes(clean) && !baseEntities.includes(clean)) {
        hop1GroupMembers.push(clean);
      }
    }
  }
  const bridged = [...new Set([
    ...extractBridgedEntities(hop1.map((s) => `${s.label} ${s.gist}`), [...activeChats, ...baseEntities]),
    ...hop1GroupMembers,
  ])].slice(0, 12);

  const hop2: RawCrossSegment[] = [];
  const hop1MinAt = hop1.length ? Math.min(...hop1.map((s) => s.at)) : createdMs;
  if (bridged.length) {
    const hop2Raw = pool
      .filter((s) => !pickedIds.has(s.id) && s.channel !== "notify" && s.at >= hop1MinAt - 2 * 3_600_000)
      .filter((s) => matcher({ channel: s.channel, label: s.label, people: [...s.people], text: s.gist }, [], bridged));
    for (const s of [...hop2Raw].sort((a, b) => b.at - a.at)) {
      hop2.push(s);
      pickedIds.add(s.id);
      if (hop2.length >= 5) break;
    }
  }

  const topicKeywords = extractTopicKeywords([todo.what, card.title], [...activeChats, ...baseEntities]);
  const isExamTodo = EXAM_TODO_TOPIC_RE.test(todo.what);
  if (topicKeywords.length && hop2.length < 5) {
    const topicCutoff = createdMs > 0 ? createdMs - 30 * 60_000 : hop1MinAt - 2 * 3_600_000;
    const topicGroups = pool
      .filter((s) => !pickedIds.has(s.id) && s.channel === "chat" && s.at >= topicCutoff)
      .filter((s) => {
        const labelLow = s.label.toLowerCase();
        const hitLong = topicKeywords.some((kw) => kw.length >= 3 && labelLow.includes(kw));
        if (hitLong) return !isExamTodo || EXAM_GIST_ANCHOR_RE.test(`${s.label} ${s.gist}`);
        const hitShort = topicKeywords.some((kw) => kw.length === 2 && labelLow.includes(kw));
        if (!hitShort) return false;
        if (isExamTodo) return EXAM_GIST_ANCHOR_RE.test(s.gist);
        const gistLow = s.gist.toLowerCase();
        return topicKeywords.some((kw) => gistLow.includes(kw)) || TOPIC_GROUP_TASK_CUE.test(s.gist);
      })
      .sort((a, b) => b.at - a.at)
      .slice(0, Math.min(2, 5 - hop2.length));
    for (const s of topicGroups) {
      hop2.push(s);
      pickedIds.add(s.id);
    }
  }

  return [...hop1, ...hop2]
    .sort((a, b) => a.at - b.at)
    .slice(-maxTotal)
    .map((s) => ({
      key: `seg:${s.id}`,
      atMs: s.at,
      where: `${CH_LABEL_MAP[s.channel] ?? s.channel}${s.label ? `·${s.label}` : ""}`,
      text: s.gist,
      kind: "segment" as const,
    }));
}

export function collectRefineEvidence(
  card: Pick<CardForRefine, "sources" | "direct" | "files" | "filesDone">,
  extra: readonly RefineEvidence[] = [],
  excludeSourceKeys?: ReadonlySet<string>,
  courseFilter?: { todoCourses: readonly string[]; entries: readonly TimetableEntry[] },
): RefineEvidence[] {
  const conflictsCourse = (where: string, text: string): boolean => {
    if (!courseFilter || !courseFilter.todoCourses.length) return false;
    if (coursesConflict(courseFilter.todoCourses, courseNamesOf(`${where} ${text}`, courseFilter.entries))) return true;
    if (/^(?:notify[·:]|手机通知|通知)/i.test(where) && UNRELATED_SMS_NOISE_RE.test(text)) return true;
    return false;
  };
  const raw: RefineEvidence[] = [];
  for (const s of card.sources) {
    if (s.said === "no" || excludeSourceKeys?.has(s.key)) continue;
    const q = (s.quote || "").trim();
    if (q && OPAQUE_IMAGE_ONLY.test(q)) continue;
    const text = [s.title, q && q !== s.title ? `原话：${q}` : ""].filter(Boolean).join("｜");
    if (!text) continue;
    if (conflictsCourse(s.where || "", text)) continue;
    raw.push({
      key: `src:${s.key}`,
      atMs: s.atMs || 0,
      where: s.where || "事件来源",
      title: s.title,
      text: text.slice(0, 260),
      kind: "source",
    });
  }
  for (const d of card.direct ?? []) {
    const q = (d.quote || "").trim();
    if (q && OPAQUE_IMAGE_ONLY.test(q)) continue;
    const text = [d.use ? `用途/变化：${d.use}` : "", q ? `原话：${q}` : ""].filter(Boolean).join("｜");
    if (!text) continue;
    if (conflictsCourse(d.where || "", text)) continue;
    raw.push({
      key: `mat:${d.segId}`,
      atMs: d.atMs || 0,
      where: d.where || "关联材料",
      text: text.slice(0, 260),
      kind: "material",
    });
  }
  for (const e of extra) {
    const t = (e.text || "").trim();
    if (!t || OPAQUE_IMAGE_ONLY.test(t)) continue;
    if (conflictsCourse(e.where || "", t)) continue;
    raw.push({ ...e, text: t.slice(0, 460) });
  }
  for (const f of (card.files ?? []).slice(0, 3)) {
    raw.push({
      key: `file:${f.path}|${f.mtime}`,
      atMs: f.mtime || 0,
      where: "电脑文件",
      text: `本地文件「${f.name}」${card.filesDone ? "（看起来已有成品）" : ""}`,
      kind: "file",
    });
  }
  const seenKey = new Set<string>();
  const seenFlat = new Set<string>();
  const dedup: RefineEvidence[] = [];
  for (const item of [...raw].sort((a, b) => b.atMs - a.atMs)) {
    if (seenKey.has(item.key)) continue;
    const sig = `${item.where}|${flat(item.text).slice(0, 80)}`;
    if (seenFlat.has(sig)) continue;
    seenKey.add(item.key);
    seenFlat.add(sig);
    dedup.push(item);
  }
  return dedup.slice(0, MAX_EVIDENCE_ITEMS).sort((a, b) => a.atMs - b.atMs);
}

export function evidenceSignature(todo: Pick<TodoRow, "what" | "dueAt">, items: readonly RefineEvidence[]): string {
  const parts = items.map((i) => `${i.key}@${i.atMs}`).sort();
  return `${todo.what}|${todo.dueAt}|${parts.join(";")}`;
}

export function needsRefine(
  todo: Pick<TodoRow, "state" | "origin" | "what" | "dueAt" | "createdAt" | "originNote">,
  items: readonly RefineEvidence[],
  lastSig?: string,
): { run: boolean; sig: string; reason: string } {
  const sig = evidenceSignature(todo, items);
  if (todo.state !== "open") return { run: false, sig, reason: "已关闭" };
  if (todo.origin === "residue") return { run: false, sig, reason: "残留型不改写" };
  if (items.length < 2) return { run: false, sig, reason: "证据不足两条" };
  if (lastSig && lastSig === sig) return { run: false, sig, reason: "无新增证据" };
  const createdMs = Date.parse(todo.createdAt || "") || 0;
  const manualAt = lastManualDecisionAt(todo.originNote || "");
  if (manualAt > 0 && !items.some((i) => i.atMs > manualAt)) {
    return { run: false, sig, reason: "尊重主人手动修改或还原（尚无更新的外部线索）" };
  }
  const hasNewer = items.some((i) => i.atMs > createdMs + 60_000);
  const channels = new Set(items.map((i) => i.where).filter(Boolean));
  if (!hasNewer && channels.size < 2) {
    return { run: false, sig, reason: "无跨来源或后续演进线索" };
  }
  return { run: true, sig, reason: "有跨源或后续新增线索" };
}

export const CARD_REFINE_SYSTEM = `你是主人的跨渠道事项综合裁判。主人早期有一条挂着的待办，现在围绕同一件事的事件卡从多个来源（不同聊天、新拉的群、新联系人、环境旁听/语音、邮件、通知、电脑文件）陆续攒出了新线索。
请综合全部时间线上的证据，判断这条待办现在应该如何处理，只输出 JSON：
{"action":"keep|refine|close","what":"<refine 时填写精炼后的新待办标题，12~45字；否则空>","dueWhen":"<仅当新证据明确新定了或改定了具体时间，原话照抄时间表达；否则空>","closeState":"<close 时填 done 或 cancelled；否则空>","nextWatch":null,"summary":"<一句话说明结合哪条新线索更新了什么，不超过50字；keep 时空>","evidenceIdx":[<用到的新证据编号数组>],"quote":"<最能支撑本次更新或销账的那句证据原话，一字不改照抄；keep 时空>"}

判断原则（适用于工作、学习、外包/客户项目、出行、生活等一切场景）：
1. 何时 refine（原地综合精炼待办）：
   · 原待办表述滞后、模糊或停留在早期占位说法（例如「等主题做初稿」「下周汇报」「查一下方案」），而后续跨渠道线索已经明确了：
     - 实际对接方 / 参与对象变化（例如从 1 个联系人演变成 2 个客户/新项目群）；
     - 实际任务形态 / 范围 / 交付方式变化（例如从「等主题做生成视频」演变成「对接两方做视频剪辑与测试」）；
     - 关键前提、具体文件/地点、报价/规格或新的明确下一步。
   · 如果原本一条模糊待办演变成两个并行的紧密子方向（例如两位客户、两个子环节），请用一条清晰紧凑的标题概括当前真实全貌与下一步（12~45字），不要丢掉关键主体。
   · ★ 区分「牵线 / 引荐 / 转达人」与「真正甲方 / 需求方 / 实际对接对象」（极其重要）：
     - 若跨渠道线索显示 A 只是在帮你介绍渠道、转达第三方需求（「我有个朋友要做个PPT」「帮我同学弄一下」）、拉群牵线、发来别家公司的信息、用第三人称指代需求方（「他们说…」「这是两个公司」「这个是XX的」「他咋说」「反正他俩都是长期做」）或提醒你怎么报价（「钱别说差了」「该要多少要多少」），而主人已在另一会话/新群直接对接 B（或 C），则 **A 是牵线/中间联系人，绝不是甲方或需求方**；
     - 新待办标题必须以**真正的甲方 / 需求方 / 实际对接对象**为主体（若需注明渠道来源最多括号写「某人牵线」，绝不写成「对接 A 与 B 两方」把牵线人当成甲方，也不写成「给 A 做…」）；
     - 若跨源证据中有一方已直接建联推进、另一方尚在意向/待确认阶段，优先把已确定的甲方和具体事务写准确。
   · ★ 时间线覆盖原则（极其重要）：同一事项的报价/金额、数量、截止时间、对接对象或交付形态，若在【较晚时间点】出现了明确更新或改口（例如早期讨论 300、后来确认时明确说了 400，或早期说做一分钟样片、后来演变为两家客户拍好发来剪辑/测试），必须以【时间最晚、最具体】的新事实为准，绝不倒退沿用已被覆盖的早期旧数字或旧说法！若不同合作方/环节有各自明确报价或形式，请按最新事实分别写清。
   · ★ 严禁混拼不同计价口径与篡改原数（极其重要）：
     - 不同任务形态或不同计价单位的数字绝不能合并成一个区间（例如「生成视频 400元/分钟」与「拍好素材发来剪辑 210元/条」属于不同计价单位/任务范围，绝不能拼成「一条200-400元」）；
     - 口语具体数字必须如实保真（例如「两百一」= 210元、「三千五」= 3500元，绝不能擅自四舍五入成 200 或 3000）；
     - 若存在多种报价口径，只写当前已确认任务对应的那一笔报价（带准确单位），或分别标清各自任务与单位。
   · ★ 文字原话优先于语音转写（极其重要）：
     - 【微信/聊天文字、邮件、文档】里主人或对方亲手打出的数字、报价、专名与计价单位，可信度严格高于【环境旁听 / 手机录音 / 语音转写】（ASR 易吞字或同音误听，例如把「两百以上 / 两百一分钟」听成「两百一」）；
     - 当文字聊天已给出明确报价或规格时，绝不用语音转写里疑似听岔的数字覆盖文字原话！
   · ★ 严守小组分工边界（极其重要）：
     - 若待办或已知分工归属已明确主人负责某项目的特定部分/角色（如 Part3 / 第三部分 / 模块B），**严禁**把群友讨论或发出的其他部分（如 Part1 / Part2 的主题、案例对比描述或文案）混写进主人标题，也**严禁**把明确由他人负责的下游环节（如「格式整理 / 整合格式 / 汇总排版 / 摘要」）或他人第一人称安排的截止时间（「我明天下午前整合好」）嫁接到主人待办上，除非证据中明确重新分工给主人【且】主人亲口回复同意接受！
   · ★ 编号认领与抽签改派覆盖原则（极其重要）：
     - 群里列了编号清单（①② / 1️⃣2️⃣ / 1.2.3.）且主人回复序号或通过抽签小程序中签（如「抽签助手：1 / ×1 我抽中该项」）时，**选项序号 ≠ 第几部分**！必须严格对照「代码对出来的编号认领与抽签结果」或原编号清单写出真实负责范围（例如选项 1 写的是「负责 1、2、3 部分、封面、标明分工」，标题必须写清第 1-3 部分与封面/标明分工，绝不能误写成「第 1 部分」或「第 3 部分」）；
     - 若团队后来改用抽签/重新认领并产生更新的中签截图或认领记录（例如先口头说「3吧」，后改抽签抽中选项 1），**以时间最晚的抽签/认领结果为准覆盖早期分工**！
   · 新标题里的每一个实体、范围、状态都必须来自【原待办 + 给定证据】，绝不编造未出现的信息。
2. 何时 keep（保持不动）：
   · 新线索只是闲聊、情绪吐槽、重复旧话，或没有改变原待办的核心范围/对象/状态；
   · 原待办本身已经准确完整，不需要为了换措辞而改动。
3. 何时 close（办完或取消）：
   · 仅当跨源证据**明确证明**当前阶段的待办事项已经办完（done）或明确取消不再需要做（cancelled）；
   · 对于「去上班 / 去值班 / 去开会 / 去某处见面」等纯到场类待办（不含提交/发文件/汇报等独立交付）：若主人已在到点前后明确发消息表示已出发/到场（「来了」「到了」「在某楼门口」「已坐着了」「下班了」），且事后无对方催问未到或取消记录，可判为 closeState="done"；
   · 若当前阶段交付/报价/确认已经全部完成，但对话明确转入「等待对方下一次派单、发正式素材、下月通知或审批结果」的长线等待状态：请对当前已完成阶段返回 action="close", closeState="done"，并在 nextWatch 里填 {"what":"等待……（10~32字）","lookFor":"对方发来……（10~45字）","keywords":["具体词1","具体词2","具体词3"]}，让系统收掉已完成待办并把「一直盯」切到下一阶段继续守候；没有后续要等的消息时 nextWatch 填 null；
   · 考试、监考、上课、开会、答辩、面试、就诊、出行、值班等尚未到点的未来日程（当前时间早于到点时间），绝不能标为 closeState="done"（仅在明确通知取消时才可标 cancelled）；严禁混淆跨年月份（如 2027-01-08 绝不是 2026-12-08），也严禁把「默认那周就结束了 / 本来以为这周结束」这类假设或周期推算误判成已完成；
   · 还在推进中、只是商量、延期、改范围、只完成了一部分，或对方在无关私聊里只是说**他自己组内/公司/那边的同类事情取消**（并非主人这条待办），绝不能标 close，应按 refine 更新或 keep。`;

export function cardRefineUser(
  todo: Pick<TodoRow, "what" | "dueAt" | "createdAt" | "originNote">,
  cardTitle: string,
  items: readonly RefineEvidence[],
  now = Date.now(),
): string {
  const created = Date.parse(todo.createdAt || "");
  const dueMs = todo.dueAt ? Date.parse(todo.dueAt) : Number.NaN;
  const dueStatus = Number.isFinite(dueMs) && dueMs > now + 15 * 60_000
    ? `（尚未到点，距今约 ${Math.max(1, Math.round((dueMs - now) / 86_400_000))} 天；未到点的固定日程严禁标 done）`
    : "";
  const dueText = Number.isFinite(dueMs) ? `${fmtYmdHm(dueMs)}${dueStatus}` : "未定时间";
  const origLines = (todo.originNote || "").split(/\r?\n/).slice(0, 3).join(" / ").slice(0, 220);
  const divStr = formatDivisionForPrompt(ledgerFromTodo(todo.what, todo.originNote || ""));
  const decodedClaims = claimHints(items.map((it) => it.text));
  return [
    `当前时间：${fmtYmdHm(now)}`,
    `当前挂着的待办：${todo.what}`,
    divStr ? `已知分工归属：${divStr}（未经主人同意接受或最新抽签改派，严禁把他人部分内容、他人下游环节或他人截止时间混入主人待办）` : "",
    decodedClaims.length ? `代码对出来的编号认领与抽签结果（严格按最新这一项更新负责范围，选项号 ≠ 第几部分）：\n${decodedClaims.map((c) => `  · ${c}`).join("\n")}` : "",
    "若交付已经完成、还有后续环节，保留剩下的环节。已完成的步骤不得因旧通知或历史标题重新写回。",
    `当前到点时间：${dueText}${Number.isFinite(created) ? `｜建于 ${fmtYmdHm(created)}` : ""}`,
    origLines ? `原始出处：${origLines}` : "",
    `所属事件卡：${cardTitle}`,
    "",
    "按时间排序的跨来源证据：",
    ...items.map((it, idx) => `[${idx + 1}] [${it.atMs ? fmtYmdHm(it.atMs) : "时间未知"}] (${it.where}) ${it.text}`),
  ].filter(Boolean).join("\n");
}

export function parseCardRefine(
  raw: string,
  todo: Pick<TodoRow, "id" | "what" | "dueAt" | "createdAt"> & { originNote?: string },
  items: readonly RefineEvidence[],
  now: number,
  isReopened: (id: number) => boolean = reopenedByOwner,
  aliases: readonly string[] = [],
  entries?: readonly TimetableEntry[],
): CardRefineDecision {
  let j: {
    action?: unknown;
    what?: unknown;
    dueWhen?: unknown;
    closeState?: unknown;
    nextWatch?: unknown;
    summary?: unknown;
    evidenceIdx?: unknown;
    quote?: unknown;
  };
  try {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start < 0 || end <= start) return { action: "keep" };
    j = JSON.parse(raw.slice(start, end + 1)) as typeof j;
  } catch {
    return { action: "keep" };
  }
  const action = j.action === "refine" || j.action === "close" ? j.action : "keep";
  if (action === "keep") return { action: "keep" };

  const quote = String(j.quote ?? "").trim().slice(0, 180);
  const fQuote = flat(quote);
  if (fQuote.length < 2) return { action: "keep" };

  const matchedItem = items.find((it) => flat(it.text).includes(fQuote) || (it.title ? flat(it.title).includes(fQuote) : false));
  if (!matchedItem) return { action: "keep" };

  const idxList = Array.isArray(j.evidenceIdx)
    ? j.evidenceIdx.map((n) => Number(n) - 1).filter((k) => Number.isInteger(k) && k >= 0 && k < items.length)
    : [];
  const citedItems = idxList.length ? idxList.map((k) => items[k]) : [matchedItem];
  if (!citedItems.includes(matchedItem)) citedItems.push(matchedItem);
  const evidenceKeys = [...new Set(citedItems.map((it) => it.key))];
  const summary = String(j.summary ?? "").trim().slice(0, 80);

  if (action === "close") {
    if (isReopened(todo.id)) return { action: "keep" };
    const closeState = j.closeState === "done" || j.closeState === "cancelled" ? j.closeState : null;
    if (!closeState) return { action: "keep" };
    if (closeState === "cancelled") {
      if (!CANCEL_SAID.test(quote) || CANCEL_INVALID_RE.test(quote)) return { action: "keep" };
      if (!quotedFromOwner(matchedItem.text, fQuote) && THIRD_PARTY_OWN_CANCEL_RE.test(matchedItem.text) && !/(?:你们|你的|你那个|你负责的)/.test(quote)) {
        return { action: "keep" };
      }
    }
    if (closeState === "done" && insufficientSessionEvidence(todo, quote)) return { action: "keep" };
    if (closeState === "done" && isFutureFixedScheduleBlockedFromDone(todo, now, matchedItem.atMs)) {
      return { action: "keep" };
    }
    if (closeState === "done" && isAssumedOrPeriodEndPhrase(quote)) {
      return { action: "keep" };
    }
    const dueMs = todo.dueAt ? Date.parse(todo.dueAt) : Number.NaN;
    const msgAt = matchedItem.atMs || 0;
    const pastArrivalWindow = Number.isFinite(dueMs)
      ? now >= dueMs + 30 * 60_000 && (!msgAt || (msgAt >= dueMs - 45 * 60_000 && now >= msgAt + 30 * 60_000))
      : msgAt > 0 && now >= msgAt + 45 * 60_000;
    const ownerSaidArrival = OWNER_ARRIVAL_STRONG.test(quote) && quotedFromOwner(matchedItem.text, fQuote);
    const eventEnded = EVENT_ENDED_STRONG.test(quote);
    const hasLaterNoShow = msgAt > 0 && items.some((it) => it.atMs > msgAt && LATER_NOSHOW_RE.test(it.text));
    const attendanceArrivalDone =
      closeState === "done" &&
      !hasFurtherWork(todo.what) &&
      ATTENDANCE_TODO_RE.test(todo.what) &&
      (ownerSaidArrival || eventEnded) &&
      !ARRIVAL_NEGATED.test(quote) &&
      !ARRIVAL_FUTURE_BLOCK.test(quote) &&
      !hasLaterNoShow &&
      pastArrivalWindow;
    if (
      closeState === "done" &&
      !attendanceArrivalDone &&
      (!DONE_STRONG.test(quote) || (FUTURE_ONLY.test(quote) && !/已经|已交|已发|已提交|已收到|收到了|搞定了|做完了|办完了|这边是/.test(quote)))
    ) {
      return { action: "keep" };
    }
    let nextWatch: NextWatchSpec | undefined;
    if (closeState === "done" && j.nextWatch && typeof j.nextWatch === "object") {
      const nw = j.nextWatch as Record<string, unknown>;
      const nwWhat = String(nw.what ?? "").replace(/\s+/g, " ").trim().slice(0, 48);
      const nwLook = String(nw.lookFor ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
      const nwKws = Array.isArray(nw.keywords)
        ? nw.keywords.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter((x) => x.length >= 2 && x.length <= 10).slice(0, 5)
        : [];
      if (nwWhat.length >= 4 && nwLook.length >= 4) {
        nextWatch = { what: nwWhat, lookFor: nwLook, keywords: nwKws };
      }
    }
    return {
      action: "close",
      closeState,
      summary: summary || (closeState === "done" ? "事件跨源线索显示已办完" : "事件跨源线索显示已取消"),
      quote,
      evidenceKeys,
      ...(nextWatch ? { nextWatch } : {}),
    };
  }

  const what = String(j.what ?? "").replace(/\s+/g, " ").trim().slice(0, 55);
  if (what.length < 6) return { action: "keep" };
  const tt = entries ?? (() => { try { return timetable(); } catch { return []; } })();
  const oldCourses = todoPrimaryCourses(todo, tt);
  const newCourses = tt.length ? courseNamesOf(what, tt) : [];
  if (oldCourses.length > 0 && newCourses.length > 0 && coursesConflict(oldCourses, newCourses)) {
    return { action: "keep" };
  }
  if (REFINE_LIVE_OBLIGATION_RE.test(todo.what) && !REFINE_LIVE_OBLIGATION_RE.test(what) && !REFINE_CANCEL_OR_SWAP_RE.test(quote)) {
    return { action: "keep" };
  }
  if (REFINE_WRITTEN_REPORT_RE.test(todo.what) && !REFINE_WRITTEN_REPORT_RE.test(what) && !REFINE_CANCEL_OR_SWAP_RE.test(quote)) {
    return { action: "keep" };
  }
  const divBlock = forbiddenPeerDivisionMutation({
    oldWhat: todo.what,
    newWhat: what,
    quote,
    evidenceText: matchedItem.text,
    ledger: ledgerFromTodo(todo.what, todo.originNote ?? ""),
    contextLines: expandChatEvidenceLines(items.map((it) => it.text)),
    aliases,
  });
  if (divBlock) return { action: "keep" };
  const dueWhen = String(j.dueWhen ?? "").trim().slice(0, 40);
  let dueAt: string | undefined;
  const resolveRefinedDue = (src: string, refAt: number): string => {
    const direct = dueFromQuote(src, refAt, now);
    if (direct && groundedDueAt(direct, now)) return direct;
    if (todo.dueAt) {
      const clk = clockWithoutDay(src, refAt);
      if (clk) {
        const onDay = clockOnTodoDay(todo.dueAt, clk, now);
        if (onDay && groundedDueAt(onDay, now)) return onDay;
      }
    }
    return "";
  };
  if (dueWhen) {
    const parsedDue = resolveRefinedDue(dueWhen, matchedItem.atMs || now);
    if (parsedDue && parsedDue !== todo.dueAt) {
      dueAt = parsedDue;
    }
  }
  if (!dueAt && /(?:\d{1,2}\s*[:：]\s*\d{2}|[零一两二三四五六七八九十\d]+\s*[点时])/.test(what)) {
    const fromWhat = resolveRefinedDue(what, now);
    if (fromWhat && fromWhat !== todo.dueAt) {
      dueAt = fromWhat;
    }
  }
  if (dueAt && todo.dueAt) {
    const oldMs = Date.parse(todo.dueAt);
    const newMs = Date.parse(dueAt);
    if (
      Number.isFinite(oldMs)
      && Number.isFinite(newMs)
      && Math.abs(newMs - oldMs) >= 2 * 86_400_000
      && !REFINE_RESCHEDULE_CUE_RE.test(quote)
      && !REFINE_RESCHEDULE_CUE_RE.test(matchedItem.text)
    ) {
      dueAt = undefined;
    }
  }
  const sameMeaning = normWhat(what) === normWhat(todo.what);
  if (sameMeaning && !dueAt) return { action: "keep" };

  const oldNorm = todo.what.toLowerCase();
  const newBlob = `${what} ${summary}`.toLowerCase();
  const evTokens = concreteTokens(citedItems.map((it) => `${it.where} ${it.text}`).join(" "));
  const absorbedNew = evTokens.some((tok) => newBlob.includes(tok) && !oldNorm.includes(tok));
  if (!absorbedNew && !dueAt) return { action: "keep" };

  return {
    action: "refine",
    what,
    ...(dueAt ? { dueAt } : {}),
    summary: summary || "结合多渠道新进展更新了任务范围",
    quote,
    evidenceKeys,
  };
}

export interface RefineDeps {
  todos: readonly TodoRow[];
  cards: readonly CardForRefine[];
  askKeysOf: (todoId: number) => string[];
  judge: JudgeChat;
  extraEvidence?: (card: CardForRefine, todo: TodoRow) => readonly RefineEvidence[];
  invalidSourceKeys?: ReadonlySet<string>;
  applyRefine: (id: number, patch: { what: string; dueAt?: string; cardTitle: string; summary: string; quote: string; now: number }) => boolean;
  applyClose: (id: number, state: "done" | "cancelled", why: string, nextWatch?: NextWatchSpec) => void;
  isReopened?: (id: number) => boolean;
  now: number;
  maxPerRun?: number;
}

export async function refineTodosFromCards(d: RefineDeps): Promise<{ refined: number; closed: number; checked: number }> {
  if (process.env.PARTITA_CARD_TODO_REFINE === "0") return { refined: 0, closed: 0, checked: 0 };
  let refined = 0;
  let closed = 0;
  let checked = 0;
  const maxRun = d.maxPerRun ?? MAX_REFINE_PER_RUN;

  for (const todo of d.todos) {
    if (checked >= maxRun) break;
    if (todo.state !== "open" || todo.origin === "residue") continue;
    const own = new Set([`todo:${todo.id}`, ...d.askKeysOf(todo.id)]);
    const card = d.cards.find((c) => !c.notMine && c.sources.some((s) => own.has(s.key)));
    if (!card) continue;

    const extra = d.extraEvidence ? d.extraEvidence(card, todo) : [];
    const ttEntries = (() => { try { return timetable(); } catch { return []; } })();
    const tCourses = todoPrimaryCourses(todo, ttEntries);
    const items = collectRefineEvidence(
      card,
      extra,
      d.invalidSourceKeys,
      tCourses.length ? { todoCourses: tCourses, entries: ttEntries } : undefined,
    );
    const prevSig = card.todoRefinedSigs?.[String(todo.id)];
    const check = needsRefine(todo, items, prevSig);
    if (!check.run) continue;

    checked++;
    const raw = await d.judge({
      system: CARD_REFINE_SYSTEM,
      user: cardRefineUser(todo, card.title, items, d.now),
      maxTokens: 240,
      temperature: 0,
      json: true,
    }).catch(() => "");
    if (!raw) continue;

    const decision = parseCardRefine(raw, todo, items, d.now, d.isReopened ?? reopenedByOwner);
    if (!card.todoRefinedSigs) card.todoRefinedSigs = {};

    if (decision.action === "refine") {
      const ok = d.applyRefine(todo.id, {
        what: decision.what,
        ...(decision.dueAt ? { dueAt: decision.dueAt } : {}),
        cardTitle: card.title,
        summary: decision.summary,
        quote: decision.quote,
        now: d.now,
      });
      if (ok) {
        refined++;
        const nextTodo = { what: decision.what, dueAt: decision.dueAt ?? todo.dueAt };
        card.todoRefinedSigs[String(todo.id)] = evidenceSignature(nextTodo, items);
      } else {
        card.todoRefinedSigs[String(todo.id)] = check.sig;
      }
      continue;
    }

    if (decision.action === "close") {
      d.applyClose(
        todo.id,
        decision.closeState,
        `事件「${card.title.slice(0, 24)}」跨源线索确认：${decision.summary}（依据：${decision.quote.slice(0, 40)}）`,
        decision.nextWatch,
      );
      closed++;
      card.todoRefinedSigs[String(todo.id)] = check.sig;
      continue;
    }

    card.todoRefinedSigs[String(todo.id)] = check.sig;
  }

  return { refined, closed, checked };
}
