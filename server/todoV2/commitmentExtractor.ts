import type { JudgeChat } from "../judge/JudgeChat";
import { parseJudgeJson } from "../judge/parseJudgeJson";
import { slotChat } from "../modelRouter";
import type { CallPriority } from "../budgetGuard";
import { CHAT_MODEL } from "../llm";
import { isGroupChatSource } from "../channels/protocol";
import {
  formatCrossChatBlock,
  misattributedCrossChatRecipient,
  type CrossChatTask,
} from "../goals/crossChatContext";
import {
  claimHints,
  explicitAtOtherInGroup,
  isCancelledNoticeTodo,
  otherTookIt,
  wrongClaimedGroupTodo,
} from "../goals/eventOffers";
import { isWechatQrBoilerplate } from "../phone/shotTimeline";
import {
  currentReply,
  explicitlyJoking,
  forwardedChat,
  heardInOwnerDialogue,
  isOwnLine,
  lineSpeakerAndBody,
  ownLineAboutOther,
  ownLineClaims,
  ownLineNotTodo,
  prankBanterTodo,
  unclaimedInvitation,
} from "../goals/ownLine";
import { isSubstantiveOfflineErrand } from "../goals/petCan";
import { wrongRosterSlotForOwner } from "../observed/threadTodo";
import { recordBorderlineTodoCandidate } from "../goals/nightlySafetyNet";
import { normalizeSpacedAcronyms } from "../context/groundingPacket";
import { appDayKey, appHm, appParts } from "../timezone";
import {
  ALL_HANDS_DIVISION_RE,
  extractAllDivisionSlots,
  extractNumberedDivisionSlots,
  formatDivisionForPrompt,
  formatDivisionLedger,
  hasOwnerAcceptedReassignment,
  inferDivisionLedgerFromChat,
  isPeerFirstPersonCommitment,
  ledgerFromTodo,
  mergeDivisionLedgers,
  parseDivisionLedger,
  slotDisplayLabel,
} from "../goals/taskDivision";
import { isLowValueCollectiveNoise } from "../goals/collectiveRelevance";

export type CommitmentSpeechAct =
  | "directive"
  | "commissive"
  | "schedule"
  | "completed"
  | "canceled"
  | "answered_qa"
  | "banter"
  | "peer_only"
  | "chatter";

export type CommitmentAssignee = "owner" | "all" | "other";
export type CommitmentBatchStatus = "open" | "done" | "canceled";

export interface RawCommitmentItem {
  action: string;
  details?: string;
  speech_act: CommitmentSpeechAct;
  assignee: CommitmentAssignee;
  requester: string;
  final_time: string;
  line_idx: number;
  quote: string;
  status_in_batch: CommitmentBatchStatus;
  immediate?: boolean;
  taken?: string;
}

export interface ExtractedCommitment {
  what: string;
  details?: string;
  speechAct: CommitmentSpeechAct;
  assignee: CommitmentAssignee;
  requester: string;
  finalTime: string;
  lineIdx: number;
  quote: string;
  file?: string;
  immediate?: boolean;
}

export interface SameChatTodoHint {
  what: string;
  quote?: string;
  clue?: string;
  originNote?: string;
}

export interface CommitmentExtractInput {
  from: string;
  points: readonly string[];
  pointTimes?: readonly number[];
  before?: readonly string[];
  beforeTimes?: readonly number[];
  aliases: readonly string[];
  people?: readonly string[];
  crossHints?: readonly CrossChatTask[];
  sameChatTodos?: readonly SameChatTodoHint[];
  grounding?: string;
  courseNames?: readonly string[];
  inClass?: boolean;
  atMs?: number;
}

const AMBIENT_MIC_RE = /^(?:手机随身听|电脑麦克风|手表麦克风|随身麦克风|随身实时麦)$/;
const ACTIVE_ACTS = new Set<CommitmentSpeechAct>(["directive", "commissive", "schedule"]);
const DELIVERABLE_ACTION_RE = /(?:做|写|起草|准备|整理|汇总|统计|交|提交|修改|改|完善|填|出|搞|画|编|核对|拟|标注|标记|标出|圈出|处理|合成|合并|拆分|转换|制作|排版|润色|翻译|校对)/;
const NON_PRODUCIBLE_FILE_RE = /(?:纸质|打印件|签字|盖章|用印|拍照|照片|视频|音频|录音|快递|包裹)/;
const SENT_ATTACHMENT_LINE_RE = /发来文件[：:]\s*([^\r\n]+)/;
const DELIVERABLE_FILE_MAP: readonly [RegExp, string][] = [
  [/(?:ppt|pptx|幻灯片|演示文稿)/i, "PPT"],
  [/(?:excel|xlsx|xls|csv|汇总表|统计表|数据表|表格)/i, "Excel表格"],
  [/(?:word|docx|doc\b|文档)/i, "Word文档"],
  [/(?:\.pdf\b|\bpdf\b)/i, "PDF"],
  [/(?:论文|综述|开题报告|调研报告|实验报告|分析报告|汇报材料|报告)/, "报告"],
  [/(?:方案|策划书|讲稿|发言稿|演讲稿|心得|体会|总结|简历|初稿|提纲|大纲)/, "文稿"],
  [/(?:代码|脚本|(?<!小)程序)/, "代码"],
];

export function inferDeliverableFile(
  what: string,
  quote: string,
  batchPoints?: readonly string[],
): string | undefined {
  const blob = `${what} ${quote}`;
  if (!DELIVERABLE_ACTION_RE.test(blob)) return undefined;
  if (NON_PRODUCIBLE_FILE_RE.test(what)) return undefined;
  for (const [re, label] of DELIVERABLE_FILE_MAP) {
    if (re.test(blob)) return label;
  }
  if (batchPoints?.length) {
    for (const line of batchPoints) {
      const m = SENT_ATTACHMENT_LINE_RE.exec(line);
      if (!m) continue;
      const fname = m[1].trim();
      for (const [re, label] of DELIVERABLE_FILE_MAP) {
        if (re.test(fname)) return label;
      }
    }
  }
  return undefined;
}

const AT_NICK_DATE_RE = /@[^\s@，,。！？!?：:]{1,24}[（(](\d{1,2}[./月-]\d{1,2}[日号]?)[）)]/g;
const LEADING_AT_NICK_RE = /^@[^\s@，,。！？!?：:]{1,28}(?:[（(][^）)\s]{1,16}[）)])?\s*/;
const STRIP_SPEAKER_PREFIX_RE = /^(?:\([^)]*\)\s*)?[^：:\r\n]{1,28}[：:]\s*/;
const TIME_TOKEN_PART = "(?:[0-2]?\\d|[一二三四五六七八九十两]{1,2})(?:[点时](?:半|[0-5]?\\d分?)?|[:：][0-5]\\d)";
const INCREDULOUS_PREFIX_TIME_Q_RE = new RegExp(
  `^(?:等[会儿一]+|卧槽|我擦|我草|不是|啥|不会吧|真的假的|凌晨|半夜|大清早|大早上)[，,、\\s]*(?:你|他|这|都|才)?(?:凌晨|半夜|大清早|大早上)?${TIME_TOKEN_PART}(?:还没睡|没睡|在干嘛|醒着|发的|发消息|呢|啊|呀|吗|嘛|吧)?[？?！!。\\s]*$`,
);
const INCREDULOUS_SUFFIX_TIME_Q_RE = new RegExp(
  `^(?:你|他|这|都|才|凌晨|半夜|大清早|大早上)?[，,、\\s]*${TIME_TOKEN_PART}(?:还没睡|没睡|在干嘛|醒着|发的|发消息)[呢啊呀吗嘛吧？?！!。\\s]*$`,
);
const SCHEDULING_INTENT_CUE_RE = /(?:几点|几号|什么时候|啥时候|约|一起|打[瓦把局排场]|开黑|五排|双排|上号|上车|吃[饭顿]|约饭|聚餐|见面|碰头|出发|集合|开会|上课|去[哪这那]|来吗|打吗|去吗|去不去|行不行|有空|能来|准时|改到|改成|推迟|顺延|提前|定在|安排|报名)/;

export function isIncredulousBareTimeQuestion(
  line: string,
  quote: string,
  batchPoints: readonly string[],
  before: readonly string[] = [],
): boolean {
  const candidates = [quote, line]
    .map((s) => String(s || "").trim().replace(STRIP_SPEAKER_PREFIX_RE, "").trim())
    .filter(Boolean);
  if (!candidates.length) return false;
  const bareMatch = candidates.some(
    (body) => body.length <= 20 && (INCREDULOUS_PREFIX_TIME_Q_RE.test(body) || INCREDULOUS_SUFFIX_TIME_Q_RE.test(body)),
  );
  if (!bareMatch) return false;
  const contextLines = [...before, ...batchPoints].filter((l) => {
    const clean = String(l || "").trim().replace(STRIP_SPEAKER_PREFIX_RE, "").trim();
    return clean && !INCREDULOUS_PREFIX_TIME_Q_RE.test(clean) && !INCREDULOUS_SUFFIX_TIME_Q_RE.test(clean);
  });
  return !contextLines.some((l) => SCHEDULING_INTENT_CUE_RE.test(l));
}

export function stripAtNicknameDateNoise(
  finalTime: string,
  batchPoints: readonly string[],
): string {
  const ft = String(finalTime || "").trim();
  if (!ft) return "";
  const joined = batchPoints.join("\n");
  const nickDates = new Set<string>();
  let m: RegExpExecArray | null;
  AT_NICK_DATE_RE.lastIndex = 0;
  while ((m = AT_NICK_DATE_RE.exec(joined)) !== null) {
    if (m[1]) nickDates.add(m[1]);
  }
  if (!nickDates.size) return ft;
  const bodyWithoutAtNicks = joined.replace(AT_NICK_DATE_RE, "");
  let cleaned = ft;
  for (const d of nickDates) {
    if (bodyWithoutAtNicks.includes(d)) continue;
    const esc = d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    cleaned = cleaned.replace(new RegExp(`(?:^|\\s)${esc}(?=\\s|$|[点:：])`, "g"), " ").trim();
  }
  return cleaned.replace(/\s+/g, " ").trim();
}

export const COMMITMENT_V2_SYSTEM = `你是个人「承诺与待办账本（Commitment Ledger）」精准抽取器。只负责一件事：从下方对话中找出【真正需要主人接下来去办、去赴约、去交或跟进】的事项。
不要考虑帮办或搜索，只专注判断「这件事是不是主人真实要做的待办」。

请逐条判断并只输出 JSON：
{"commitments":[{"action":"32字以内清晰行动（多要素正式通知可放宽至44字，写全主题+核心限制+动作）","details":"重要通知的关键规则/红线/日期范围/地点/查看入口等要点（普通短事留空，重要通知必填，120字以内）","speech_act":"directive|commissive|schedule|completed|canceled|answered_qa|banter|peer_only|chatter","assignee":"owner|all|other","requester":"谁提的/谁在等（没提留空）","final_time":"最终生效时间（同批改期/顺延必须填改后的时间，没说留空）","line_idx":1,"quote":"对应行里的原话（照抄）","status_in_batch":"open|done|canceled","immediate":false,"taken":""}]}

核心判定原则（简洁准确）：
1. 必须归属主人（assignee="owner" 或全员硬安排 "all"）：
   - **1对1私聊（来源为「微信·某某」，非群聊）**：对方发出的请求、交代、催办或商量（哪怕称呼「师弟/师兄/老板」或没写全名，如「还得再试一下做某分析」「那你拉一下」），默认就是交代给主人的（assignee="owner"）；
   - 对照【主人姓名与常用称呼】；遇多人排班表/考场表/分组名单，**只抽写有主人姓名/称呼的那一行**，绝不抽别人的房号或场次；
   - **分组报名与编号认领归属**：若群里列出多组选项（如 1️⃣文献资料 / 2️⃣PPT制作）且主人已明确选了其中某一组（如回「2」，或同期私聊上下文里已敲定「我们做PPT」），**只抽主人所选那一组对应的任务或进群安排**，绝不把其他已满组/未选组的二维码或任务算成主人待办；微信群二维码卡片上的系统固定文案「该二维码7天内(X月X日前)有效，重新进入将更新」（含 OCR 错字）只是二维码有效期说明，不是要主人“重新进群完成任务”的截止要求；
   - **同项目分工建账与严禁未经同意改派**：
     · 遇多人小组任务（抽签分工、编号认领、按模块/角色分工如 Part1/2/3、格式整理/整合、摘要、PPT制作、文献资料、汇报主讲等），**在任务最初就要理清分工并写进 details**：格式为「本人负责：…；他人负责：…」（只把主人负责的那部分抽为待办）；
     · 若【本会话主人已挂在案的待办与已知分工】或本批对话已明确主人负责特定部分（如 Part3），而群友讨论、自揽或交付的是同一项目的**其他互斥部分或他人下游角色**（如 Part1 / Part2 / 格式整理 / 整合格式 / 汇总排版 / 摘要 / 统一提交），**除非群里明确重新分工给主人且主人亲口回复同意接受**，一律判 assignee="other" / speech_act="peer_only"，绝不误抽或改派给主人！群里其他成员同批已直接发出某部分成品文件且未点名主人时同样属于他人分工（peer_only）；
   - 群聊里明确 @别人 的、或名单没主人的 → assignee="other"（但全员通知正文里的泛指用法如「有需要可以直接在群里@某组同学」不是点名他人，不要漏抽）；
   - **群聊「@所有人 / @全体成员 / 各位同学 / 全体成员 / 大家」归属判定（按群性质 × 行动性二维判断）**：
     · **课程群（尤其【跨渠道情境锚点】显示对应主人课表）、班级群、小组作业群、课题组、部门/工作群**：主人本身就是默认成员，无需单独点名主人、也无需主人在群里回复；凡要求全员执行的具体动作或课前/会前硬准备——包括**携带物品（携带电脑/校园卡/身份证/纸质稿/实验服等）、随堂作业/考核/小测/综述撰写、交作业/发群里、按时上课/到场、领取分工、填表核对、调课/换教室、放假购票报备**——均必须抽为 assignee="all"、speech_act="directive" 或 "schedule"，绝不以「对所有人说的/主人没说话」为由漏抽！若写「后面的课程中均携带电脑 / 以后每次课带…」这类跨多节的持续携带要求，同样抽为明确待办并在 details 中写明持续适用范围；
     · **兴趣/粉丝/水友/二手/推广/贴吧/游戏闲聊/物管大群**：即使带 @所有人/@全体成员，凡属求关注、广告促销、演唱会抢票、福利抽奖、生日/节日祝福、群内玩梗喊话、未应下的游戏约局（如「@所有人 打不打内战」），或物业/宿舍长期日常卫生安全常识提示（如「请勿将卫生纸冲入马桶」「注意用电安全」，无具体停水停电/缴费/截止事件），一律判 chatter（不建待办）；
     · **自愿招募与少数代表**：即使带 @所有人，凡「招募 N 名志愿者 / 有意向私聊 / 感兴趣的报名 / 每组派 1 人」，除非主人明确回复报名/认领，一律判 chatter / peer_only；
   - 别人说自己的进度、或主人远程口头给别人出主意（如教对方清C盘） → speech_act="peer_only"。
2. 严分真实承诺 vs 非待办：
   - 约饭、约游戏/五排、帮签到、帮忙打扫/跑腿/盖章/代签、明确交作业/做稿/数据分析/报销、主人发起带明确日期或需收齐推进的团队交付（如收齐学号姓名准备汇报）、主人回复「我报名/交给我/好的我去」 → 属于 directive / commissive / schedule（必须抽，不要漏！）；
   - **正式通知类消息泛化规范（放假/离校/返校/大组会/考试/活动规则/重要安排等，含 @所有人 与群公告）**：
     · **严禁尾部确认坍缩**：不要只抽末尾一句「回复收到 / 回复1 / 向某某确认 / 告知某人」而丢掉通知主题与关键约束！action 必须写全「通知主题 + 核心时间窗/红线约束（如切勿提前、勿迟到、午餐自理、大群查看等）+ 后续动作」，并把完整要点写进 details；
     · **严分报备与确认方向**：原文说「确定好/买好/办好后和我说一下 / 向负责人报备」是主人定好后**告知/报备对方**（写「定好……后告知/报备某某」），绝不要误写成语义相反的「向某某确认……」；
     · **多日程长通知按事项拆分**：若同一条正式通知同时包含多个不同日期的独立日程（如某日开会 + 放假购票报备 + 某日返校开会），应分别抽为各自带 final_time 的条目（最多 4 条），不要漏掉独立会议或把整份通知缩成末尾一句报备；
     · **表格排班/考务/巡考/值班多场次拆分（严禁坍缩成一条）**：当消息附带表格文件、**手机表格截图/在线表格（如金山文档、腾讯文档、Sheet1 电子表格）**或正文包含「与主人相关的排班/日程命中」并列出主人在多个不同日期/时间段的独立场次（如期末周巡考表、监考表、值班表里的 1月4日、1月12日、1月13日、1月15日 等多场）时，**必须按每一场写有主人姓名/称呼的独立日期/时间分别抽一条**（跳过不含主人姓名的别人场次，最多 10 条），每条 final_time 写清该场的**精确日期+开始钟点**——若表格单独列有「到达宿舍时间/到岗时间/集合时间」（如到达时间 13:30、考试时间 14:00-16:00），final_time 优先填更早的到达/到岗时刻（如 2027-01-04 13:30），action 写明该到岗时间+具体事项+考场/地点/岗位，details 写清完整考试时段、考场、到岗时间与搭档/职责，quote 照抄对应表格命中行片段！
   - **课程/工作/项目群或私聊发来的协作类小程序卡片**：当消息包含协作/教学/表单/投票/接龙类小程序（如金山文档、腾讯文档、腾讯收集表、问卷星、群投票、接龙管家、抽签帮手、群抽签、学习通、雨课堂、报名工具），且卡片标题/文件名或前后聊天表明涉及作业、分组、报名、填表、统计、投票、抽签或汇报，但正文细节藏在小程序里时 → 抽一条简洁的核查待办（如「查看某群的金山文档小程序：分组情况」），speech_act="directive"，assignee 群聊填 "all"、私聊填 "owner"（营销/咖啡/外卖/电商/抽奖/游戏/资讯类小程序一律判 chatter）；
   - **小程序分工/抽签/报名结果截图**：若截图或页面出现「已抽中」「中签」「已认领」「您已完成分工」等结果，其中「已完成分工/已抽中」只代表分组抽签完成，**标有「已抽中/中签/已认领」的那一项具体任务（例如 Part3（已抽中））仍是主人接下来必须完成的未完成待办**，请结合【前文背景】里的课程名/群名与作业主题抽为具体 commissive/directive（status_in_batch="open"），绝不要因为页面底部写着「您已完成分工」就误判成已完成或输出空数组；
   - 结合【前文背景】解指代：如果前文正在约饭/约开黑/商量任务或排练（哪怕前文是前两天发过排练分工/邀约），本次新消息虽只有短短一句敲定时间、确认同意或 @主人报点（如「周四去」「7:30」「今天下午吗 / 15:30？」「都行」「@主人 7:00」「ok」），应结合前文主题抽成具体 schedule（如「15:30参加《某曲》合唱排练」「今晚7:00和某某打无畏契约」）；
   - **昵称里的括号日期不是活动日期**：微信群昵称自带的日期后缀（如「@某昵称（11.22)」）只是昵称本身，绝不要把括号里的日期写进 final_time，也不要把原始「@昵称」照抄进 action 标题；
   - 同一段对话或随身听语音里如果**既有开玩笑/互损打趣、又夹了真实托办或明确约定**（如先互相调侃，接着说「哦 KTV 确定是明天，明天我和某某说一声」；或对方请拍PPT，主人回「行啊顺便跟老师说你旷课哈哈」）：把真实托办或约定抽为 directive/commissive/schedule，把玩笑判成 banter，**绝不要因为前面有玩笑就把后面的正事一并丢掉**；
   - **严禁把对发消息时间的惊讶脑补成预约**：如果前文只是分享截图/动态（无约局、无问几点、无邀请动词），对方隔了几小时回一句惊讶熬夜的反问（如「等会四点？」「四点还没睡？」），这是在惊讶凌晨发消息的时间，属于 banter / chatter，绝不要脑补成预约；
   - **群聊改字玩梗复读、冷面玩笑续演 & 休闲邀约下的排他性「我们」借口**：
     · 若群友发了一句开会/加班/吐槽原话，主人或群友紧接着照抄整句只改一两个字玩梗调侃（如把「没看懂你们改的意思」改成「没看懂你们打的意思」吐槽打游戏），或多人原样 +1 复读刷屏，整段属于 **banter（玩梗调侃）**，绝不是主人的真实待办；
     · **冷面玩笑/荒诞设定续演**：若【前文背景】或同批刚出现大笑/调侃气氛（如 😄😄😄、😂、🤣、哈哈哈、笑死、[狗头]）或荒诞反常铺垫（如在微信聊天里一本正经说「没微信，我都是留纸条/飞鸽传书/点狼烟/托梦联系的」），主人紧接着顺着同一个梗用第一人称继续演戏（如「我去放个纸条，看啥时候他看见了写完我再去拿」），即使表面带有「我去…/我再去拿」动作词，结合语境本质仍是延续玩笑段子，一律判 **banter**，绝不抽成真实待办；
     · 当主人在开黑/闲聊群发起游戏或娱乐邀约（如「开黑吗」「打游戏吗」「出来玩吗」），群友回复自己或自己所在另一团队的开会/加班安排（如「我们三点半开个线上会」「我们组待会答辩」）作为婉拒或贴出他处聊天原话，且未点名主人、主人也未回复确认参加时，该「我们」属于**排他性表达（对方自己的团队，不含主人）**，一律判 **peer_only / chatter**，绝不要抽成主人要参加的会议或任务；
   - **严禁把约见时的场地/时间背景障碍当成碰头主题**：例如对方先问「今天考研封教学楼了吗」或说「我先看会期末，晚上6点502见」，「考研」只是教室被占用的背景、「期末」只是对方自己的安排，**绝不要把它们写成「（考研/期末相关）」**！仅当下方跨渠道锚点里确有【与对方在共同群聊里留下的未定时间/地点碰头苗头】（如先前约好周末线下讨论某事、本次刚好敲定钟点与房间）且明显接续同一件事时才补全主题；否则绝不把群里日常活跃闲聊（如常聊的游戏）或背景词硬塞进标题，只写清时间、地点与人物（如「今晚18:00在502与某某碰头」），宁留白不硬编；
   - 主人调侃/反问别人（如「周末打算睡到几点」「晚上吃啥」）、纯客套（「改天再约」）、纯猜测吐槽（「下午估计要抓人搬东西」）、泛泛课堂期望（「大家回去理解掌握」）、未认领的自愿招募、长期安全纪律守则 → banter / chatter；
   - 仅追问旧事进度或单纯核实已发生情况且已当场回完、无新后续安排（「上次报销单下来没」「还没呢等通知」）→ answered_qa（不要造「回复某某进度」）；**但如果主人回答同学/同事打听课程或会议内容时，话里直接说出了接下来的明确安排或任务**（例如对方问「今天下午的课讲啥了 / 有说期末吗」，主人回「下节课汇报」「下周三交论文」「下节课小测」），这说明主人本人也有这项待办，**绝不要判成 answered_qa**！请结合【跨渠道情境锚点】里的「此刻日程/课表先验（正在进行/刚结束的课）」补全课程名，抽为 schedule 或 directive（assignee="owner"，status_in_batch="open"）；
   - 此刻马上顺手去做的日常过渡（如「那我开发去了」「帮开一下门」「我去洗个澡」「先开一把等外卖」「我下午去某地去了」）→ chatter；眼下几分钟内当场碰头/顺手递一下（如「楼下等我」「现在下来拿一下」）可标 immediate=true（收进 3 小时自动消退即时小卡）；但需要去某地盖章/签字/交材料等实质线下跑腿 → 必须保留为 directive 且 immediate=false。
3. 同批状态演进、改期与群活认领：
   - 同批内已发文件且对方回「收到/谢谢」、或明确说已办完、或过去式复述昨天干了啥 → status_in_batch="done" / speech_act="completed"；
   - 群里公共活若同批已有别的群友明确接手（「我来」「我弄好发群里」）且主人未认领 → taken 照抄对方接手原话（或标 status_in_batch="done"）；
   - 同批内明确取消/停办/暂停某活动且无新替代安排 → status_in_batch="canceled" / speech_act="canceled"；
   - 同批内先说了时间又改期/顺延（如先说两点又说顺延一小时改三点）→ **合并为一条**，final_time 与 action 必须写**最终改后的时间**！
4. 没有主人需要跟进的事项时，输出 {"commitments":[]}。普通对话最多输出 4 条；涉及表格多场次排班/考务/值班日程时最多输出 10 条。`;

export function buildCommitmentV2UserPrompt(input: CommitmentExtractInput): string {
  const timeHeader = input.atMs
    ? (() => {
        const p = appParts(input.atMs);
        return `对话时间：${p.year}-${p.month}-${p.day} ${appHm(input.atMs)}`;
      })()
    : "";
  const validAliases = [...new Set(input.aliases.map((a) => a.trim()).filter((a) => a.length >= 2))];
  const aliasLine = validAliases.length ? `主人姓名与常用称呼：${validAliases.join("、")}` : "主人姓名与常用称呼：（未登记）";
  const peopleLine = input.people?.length ? `出现人物：${input.people.slice(0, 8).join("；")}` : "";
  const isMic = AMBIENT_MIC_RE.test(input.from);
  const normLine = (l: string) => (isMic ? normalizeSpacedAcronyms(l) : l);
  const bTimes = input.beforeTimes && input.beforeTimes.length === input.before?.length ? input.beforeTimes : null;
  const refDayKey = input.atMs ? appDayKey(input.atMs) : "";
  const showBeforeTimes = !!bTimes && bTimes.length > 0 && (
    (refDayKey && bTimes.some((t) => appDayKey(t) !== refDayKey))
    || appDayKey(Math.min(...bTimes)) !== appDayKey(Math.max(...bTimes))
  );
  const beforeBlock = input.before?.length
    ? `【前文背景（仅用于补全上下文，不要单独把已聊完旧事重复抽成待办）】\n${input.before.map((l, i) => {
      const clean = normLine(l);
      if (!showBeforeTimes || !bTimes) return `  ${clean}`;
      const p = appParts(bTimes[i]);
      return `  (${p.month}-${p.day} ${appHm(bTimes[i])}) ${clean}`;
    }).join("\n")}\n`
    : "";
  const times = input.pointTimes && input.pointTimes.length === input.points.length ? input.pointTimes : null;
  const showTimes = !!times && times.length > 1 && (
    appDayKey(Math.min(...times)) !== appDayKey(Math.max(...times))
    || Math.max(...times) - Math.min(...times) >= 2 * 3_600_000
  );
  const linesBlock = input.points.map((l, i) => {
    const clean = normLine(l);
    if (!showTimes || !times) return `[${i + 1}] ${clean}`;
    const p = appParts(times[i]);
    return `[${i + 1}] (${p.month}-${p.day} ${appHm(times[i])}) ${clean}`;
  }).join("\n");
  const crossBlock = input.crossHints?.length ? formatCrossChatBlock(input.crossHints).trim() : "";
  const sameChatBlock = input.sameChatTodos?.length
    ? `【本会话主人已挂在案的待办与已知分工（严禁把同一项目里属于他人的其他部分/下游角色再抽给主人，除非明确重新分工给主人且主人同意接受）】\n${input.sameChatTodos.slice(0, 6).map((t) => {
      const divText = formatDivisionForPrompt(ledgerFromTodo(t.what, `${t.originNote ?? ""} ${t.clue ?? ""}`));
      return `  · ${t.what}${divText ? `（${divText}）` : ""}`;
    }).join("\n")}`
    : "";
  const claims = claimHints([...(input.before ?? []), ...input.points]);
  const claimBlock = claims.length ? `【代码对出来的编号认领（照此写 action）】\n${claims.map((x) => `  · ${x}`).join("\n")}` : "";
  return [
    `来源：${input.from}${input.inClass ? "（课堂/会议场景）" : ""}`,
    timeHeader,
    aliasLine,
    peopleLine,
    sameChatBlock,
    claimBlock,
    crossBlock,
    input.grounding ? input.grounding.trim() : "",
    beforeBlock.trim(),
    "【本次新消息（带行号）】",
    linesBlock,
  ].filter(Boolean).join("\n");
}

function normalizeFlat(s: string): string {
  return String(s || "").replace(/[\s，。！？、,.!?：:「」""''()（）]/g, "").toLowerCase();
}

function salvageTruncatedCommitments(cleaned: string): Record<string, unknown> | null {
  const keyIdx = cleaned.indexOf('"commitments"');
  if (keyIdx < 0) return null;
  const arrStart = cleaned.indexOf("[", keyIdx);
  if (arrStart < 0) return null;

  const items: unknown[] = [];
  let inStr = false;
  let escaped = false;
  let depth = 0;
  let objStart = -1;

  for (let i = arrStart + 1; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) objStart = i;
      depth++;
    } else if (ch === "}") {
      if (depth > 0) {
        depth--;
        if (depth === 0 && objStart >= 0) {
          try {
            items.push(JSON.parse(cleaned.slice(objStart, i + 1)));
          } catch {  }
          objStart = -1;
        }
      }
    } else if (ch === "]" && depth === 0) {
      break;
    }
  }
  return items.length ? { commitments: items } : null;
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = String(raw || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return parseJudgeJson<Record<string, unknown>>(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
      } catch {  }
    }
    return salvageTruncatedCommitments(cleaned);
  }
}

export interface DroppedCommitmentCandidate {
  what: string;
  quote: string;
  dueHint: string;
  reason: string;
}

const FORMAL_NOTICE_QUOTE_RE = /(?:@(?:所有人|全体成员)|(?:放假|寒假|暑假|收假|离校|返校|考试|开会|组会|活动|报备|返校)通知|各位同学|全体(?:同学|成员|研[一二三]|博士)|注意(?:在大群|在群里)?查看|请大家注意|切勿提前|严禁提前|务必准时|勿迟到|不得提前|请按时)/;
const COLLAPSED_TAIL_CONFIRM_RE = /^(?:向[^\s，,：:]{1,10}(?:确认|回复|汇报|报备|告知|说一下)|(?:回复|告知|报备)[^\s，,：:]{1,10}|回复(?:收到|1|\+1))$/;
const SELF_REPORT_BACK_RE = /(?:确定好?|定好?|买好?|办好?|填好?|交好?)[^，,。；;]{0,18}(?:后|之后|以后)\s*(?:和我说|告诉我|跟?我说|向[^，,。；;]{1,10}报备|报备|发我|私聊我)/;
const NOTICE_CONSTRAINT_CLAUSE_RE = /(?:[^，,。；;！？\n]{0,18}(?:可购买|购买|放假时间|开始放假|截至|切勿|严禁|禁止|不得|勿迟到|自带|自理|必须|务必|注意在大群查看|大群查看|在大群查看)[^。；;！？\n]{0,36})/g;
const NOTICE_SUBJECT_RE = /(放假通知|寒假安排|暑假安排|收假安排|离校通知|返校通知|考务通知|考试通知|会议通知|组会通知|活动通知|安全通知|缴费通知|报名通知)/;

export function enrichCollapsedNoticeCommitment(
  rawAction: string,
  quote: string,
  rawDetails = "",
): { action: string; details: string } {
  let action = rawAction.trim();
  let details = rawDetails.trim().slice(0, 160);
  const cleanQuote = String(quote || "")
    .replace(/^[^：:\n]{1,20}[：:]\s*/, "")
    .replace(/@(?:所有人|全体成员)\s*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleanQuote || !FORMAL_NOTICE_QUOTE_RE.test(quote)) {
    return { action: action.slice(0, 56), details };
  }

  if (SELF_REPORT_BACK_RE.test(cleanQuote)) {
    const rev = /^向([^\s，,：:]{1,10})确认(.+)$/.exec(action);
    if (rev) {
      action = `确定${rev[2].trim()}后告知${rev[1].trim()}`;
    }
  }

  if (!details && cleanQuote.length >= 28) {
    details = cleanQuote.slice(0, 140);
  }

  const subject = NOTICE_SUBJECT_RE.exec(cleanQuote)?.[1] ?? "";
  const constraints = [...cleanQuote.matchAll(NOTICE_CONSTRAINT_CLAUSE_RE)]
    .map((m) => m[0].replace(/^(?:大家|各位同学|请各位同学|请大家|注意)\s*/, "").trim())
    .filter((c) => c.length >= 4);
  const keyConstraint = constraints.find((c) => /(?:切勿|严禁|禁止|不得|勿迟到|自理|可购买|放假时间|开始放假|截至)/.test(c)) ?? constraints[0] ?? "";
  const lookBigGroup = /(?:在大群查看|大群查看|去大群看|大群里查看)/.test(cleanQuote);

  const missingSubject = Boolean(subject && !action.includes(subject.slice(0, 2)));
  const missingHardRule = Boolean(
    keyConstraint
    && /(?:切勿|严禁|禁止|不得|勿迟到|自理|可购买)/.test(keyConstraint)
    && !action.includes(keyConstraint.slice(0, Math.min(4, keyConstraint.length)))
    && !/(?:切勿|勿提前|勿迟到|自理|可买|购买)/.test(action),
  );
  const looksTailOnly = COLLAPSED_TAIL_CONFIRM_RE.test(action)
    || /^(?:确定.{1,18}后告知|向.{1,10}(?:确认|报备|告知|回复)|回复.{0,12})/.test(action);

  if (looksTailOnly && (missingSubject || missingHardRule)) {
    const headParts: string[] = [];
    if (subject) headParts.push(lookBigGroup ? `${subject}（大群查看）` : subject);
    else if (lookBigGroup) headParts.push("大群通知");
    if (keyConstraint && missingHardRule) {
      headParts.push(keyConstraint.replace(/各位同学/, "").replace(/，+$/, "").slice(0, 24));
    }
    const prefix = headParts.join("：");
    if (prefix) {
      action = /^(?:回复(?:收到|1|\+1|确认)|收到请回复)$/.test(action)
        ? `${prefix}（并回复确认）`
        : `${prefix}；${action}`;
    }
  }

  return { action: action.slice(0, 56), details };
}

export function fixPastYearDatePrefix(finalTime: string, quote: string, atMs?: number): string {
  const ft = String(finalTime || "").trim();
  if (!ft || !atMs || !Number.isFinite(atMs)) return ft;
  const m = /^(\d{4})-(\d{2})-(\d{2})(.*)$/.exec(ft);
  if (!m) return ft;
  const year = Number(m[1]);
  const quoteMentionsYear = quote.includes(m[1]);
  if (quoteMentionsYear) return ft;
  const parsed = Date.parse(`${m[1]}-${m[2]}-${m[3]}T12:00:00Z`);
  if (!Number.isFinite(parsed)) return ft;
  if (atMs - parsed > 30 * 86_400_000) {
    return `${year + 1}-${m[2]}-${m[3]}${m[4]}`;
  }
  return ft;
}

const PEER_SENT_FILE_RE = /^([^：:\n]{1,28})\s*发来文件[：:]\s*([^\r\n]+)/;

export function extractDivisionSlots(text: string): Set<string> {
  return extractNumberedDivisionSlots(text);
}

export function wrongExistingDivisionTodo(
  action: string,
  quote: string,
  sameChatTodos: readonly SameChatTodoHint[] | undefined,
  points: readonly string[],
  aliases: readonly string[],
  isGroup: boolean,
  before: readonly string[] = [],
): string {
  if (!isGroup || !sameChatTodos?.length) return "";
  const batchText = points.join("\n");
  if (ALL_HANDS_DIVISION_RE.test(quote) || ALL_HANDS_DIVISION_RE.test(batchText)) return "";
  const allLines = [...before, ...points];

  const candAllSlots = extractAllDivisionSlots(action);
  if (candAllSlots.size) {
    for (const existing of sameChatTodos) {
      const ledger = ledgerFromTodo(existing.what, `${existing.originNote ?? ""} ${existing.clue ?? ""}`);
      const hitPeerSlots = new Set([...candAllSlots].filter((s) => ledger.peerSlots.has(s) && !ledger.ownerSlots.has(s)));
      if (hitPeerSlots.size && !hasOwnerAcceptedReassignment(hitPeerSlots, allLines, aliases)) {
        return `已知分工归属明确「${[...hitPeerSlots].map(slotDisplayLabel).join("/")}」由他人负责，未经主人同意接受改派不建待办`;
      }
    }
  }

  const ownerSpokeOrNamed =
    points.some((p) => isOwnLine(p) && !forwardedChat(p))
    || aliases.some((a) => a.trim().length >= 2 && batchText.includes(a.trim()));
  if (ownerSpokeOrNamed) return "";

  const candSlots = extractDivisionSlots(action);
  if (!candSlots.size) return "";

  for (const existing of sameChatTodos) {
    const ownedSlots = extractDivisionSlots(existing.what);
    if (!ownedSlots.size) continue;
    if ([...candSlots].some((s) => ownedSlots.has(s))) return "";
    return `本群已有在案分工「${existing.what.slice(0, 24)}」（${[...ownedSlots].join("/")}），不误抽他人负责的 ${[...candSlots].join("/")}`;
  }
  return "";
}

export function peerClaimedDivisionInBatch(
  action: string,
  lineForChecks: string,
  quote: string,
  points: readonly string[],
  before: readonly string[],
  aliases: readonly string[],
  isGroup: boolean,
): string {
  if (!isGroup) return "";
  if (ALL_HANDS_DIVISION_RE.test(quote) || ALL_HANDS_DIVISION_RE.test(lineForChecks)) return "";
  const allLines = [...before, ...points];
  const inferred = inferDivisionLedgerFromChat(allLines, aliases);
  const candAllSlots = extractAllDivisionSlots(action);

  if (candAllSlots.size && inferred.peerSlots.size) {
    const hitPeerSlots = new Set([...candAllSlots].filter((s) => inferred.peerSlots.has(s) && !inferred.ownerSlots.has(s)));
    if (hitPeerSlots.size && !hasOwnerAcceptedReassignment(hitPeerSlots, allLines, aliases)) {
      return `群友已明确认领「${[...hitPeerSlots].map(slotDisplayLabel).join("/")}」，未经主人同意接受改派不误抽给主人`;
    }
  }
  if ((isPeerFirstPersonCommitment(lineForChecks) || isPeerFirstPersonCommitment(quote)) && !isOwnLine(lineForChecks)) {
    const checkSlots = candAllSlots.size ? candAllSlots : new Set(["role:format"]);
    if (!hasOwnerAcceptedReassignment(checkSlots, allLines, aliases)) {
      return "原话为群友第一人称自揽工作/下游安排，非主人待办";
    }
  }
  return "";
}

export function peerSubmittedDivisionInBatch(
  action: string,
  quote: string,
  points: readonly string[],
  aliases: readonly string[],
  isGroup: boolean,
): string {
  if (!isGroup) return "";
  const batchText = points.join("\n");
  if (ALL_HANDS_DIVISION_RE.test(quote) || ALL_HANDS_DIVISION_RE.test(batchText)) return "";
  const ownerSpokeOrNamed =
    points.some((p) => isOwnLine(p) && !forwardedChat(p))
    || aliases.some((a) => a.trim().length >= 2 && batchText.includes(a.trim()));
  if (ownerSpokeOrNamed) return "";

  const candSlots = [...extractDivisionSlots(action)];
  if (!candSlots.length) return "";
  const primarySlot = candSlots[0];

  const peerFileSlots = new Set<string>();
  for (const line of points) {
    if (isOwnLine(line)) continue;
    const m = PEER_SENT_FILE_RE.exec(line.trim());
    if (!m) continue;
    for (const s of extractDivisionSlots(m[2])) peerFileSlots.add(s);
  }
  if (peerFileSlots.has(primarySlot)) {
    return `同批已有其他群友提交 ${primarySlot} 对应文件，且未点名主人接手`;
  }
  return "";
}

const SOLITAIRE_LINE_RE = /^\s*(?:#接龙|接龙|\d{1,2}[.、)）]\s*\S)/;
const CONFIRM_AFFIX_RE = /^(?:好的?|收到|行啊?|可以|没问题|ok|准时|我去|我参加|记下了|明白|嗯嗯?)[，,、\s]*|[，,、\s]*(?:好的?|收到|行|可以|没问题|ok|准时|我去|我参加|记下了)$/gi;
const RESCHEDULE_DIFF_ONLY_RE = /^[0-9一二三四五六七八九十两半点分时号日月周礼拜星期早中晚上下午前后里楼室层栋排组]+$/;

function charEditDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 6) return Math.abs(m - n);
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

function extractDiffCore(a: string, b: string): string {
  let p = 0;
  const minLen = Math.min(a.length, b.length);
  while (p < minLen && a[p] === b[p]) p++;
  let s = 0;
  while (s < minLen - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return `${a.slice(p, a.length - s)}${b.slice(p, b.length - s)}`;
}

export function parodyOrMemeEchoTodo(
  lineForChecks: string,
  quote: string,
  points: readonly string[],
  isGroup: boolean,
): string {
  if (!isGroup) return "";
  if (FORMAL_NOTICE_QUOTE_RE.test(lineForChecks) || FORMAL_NOTICE_QUOTE_RE.test(quote)) return "";
  if (SOLITAIRE_LINE_RE.test(currentReply(lineForChecks))) return "";

  const parsed = points
    .map((raw, idx) => {
      if (forwardedChat(raw)) return null;
      const { speaker, body } = lineSpeakerAndBody(raw);
      const norm = normalizeFlat(body);
      return { idx, raw, isOwn: isOwnLine(raw), speaker: speaker || (isOwnLine(raw) ? "__owner__" : `__p${idx}`), body, norm };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null && x.norm.length > 0);

  const candNorm = normalizeFlat(lineSpeakerAndBody(lineForChecks).body || quote);
  if (candNorm.length < 10) return "";
  const cand = parsed.find((x) => x.norm === candNorm)
    ?? parsed.find((x) => x.norm.includes(candNorm.slice(0, Math.min(14, candNorm.length))) || candNorm.includes(x.norm.slice(0, Math.min(14, x.norm.length))));
  if (!cand || cand.norm.length < 10) return "";

  const isLexicalParodyPair = (a: typeof parsed[number], b: typeof parsed[number]): boolean => {
    if (a.speaker === b.speaker) return false;
    if (a.norm.length < 10 || b.norm.length < 10) return false;
    const dist = charEditDistance(a.norm, b.norm);
    const maxLen = Math.max(a.norm.length, b.norm.length);
    if (dist < 1 || dist > 4 || 1 - dist / maxLen < 0.72) return false;
    const aStrip = normalizeFlat(a.body.replace(CONFIRM_AFFIX_RE, ""));
    const bStrip = normalizeFlat(b.body.replace(CONFIRM_AFFIX_RE, ""));
    if (aStrip === bStrip) return false;
    const diffCore = extractDiffCore(a.norm, b.norm);
    if (!diffCore || RESCHEDULE_DIFF_ONLY_RE.test(diffCore)) return false;
    return true;
  };

  const parodyIdxs = new Set<number>();
  for (const other of parsed) {
    if (other.idx === cand.idx) continue;
    if (isLexicalParodyPair(cand, other)) parodyIdxs.add(other.idx);
  }
  const genuineOwnerClaim = parsed.some(
    (x) => x.isOwn && x.idx !== cand.idx && !parodyIdxs.has(x.idx) && x.norm !== cand.norm && ownLineClaims(x.raw),
  );
  if (genuineOwnerClaim) return "";

  for (const other of parsed) {
    if (!parodyIdxs.has(other.idx)) continue;
    if (cand.isOwn || other.isOwn) {
      return "群聊改字玩梗复读（非真实待办）";
    }
    const echoCount = new Set(parsed.filter((x) => x.norm === other.norm).map((x) => x.speaker)).size;
    if (echoCount >= 2) {
      return "群聊多人接力改字玩梗复读（非真实待办）";
    }
  }

  const exactSpeakers = new Set(parsed.filter((x) => x.norm === cand.norm).map((x) => x.speaker));
  if (exactSpeakers.size >= 3) {
    return "群聊多人原样复读玩梗（非真实待办）";
  }
  return "";
}

const LEISURE_CALL_RE = /(?:瓦瓦|打瓦|开黑|五排|双排|三排|四排|上号|打游戏|玩游戏|来一把|打一把|开一把|oopz|开麦|约饭|出去玩|唱k|ktv)/i;
const PEER_EXCLUSIVE_WORK_RE = /^(?:(?:抱歉|不好意思|不行|来不了|去不了|打不了|没空|有事|我这)?[，,、\s]*)?(?:我们(?:组|这边|那边|团队)?|我这边|我得|我要|咱组).{0,16}(?:开(?:个)?(?:线上|腾讯|视频|组|例)?会|组会|例会|答辩|加班|写报告|写论文|改论文|改方案|汇报|值班|上课)/;
const PEER_DECLINE_LEISURE_RE = /^(?:没时间|没空|去不了|打不了|来不了|有事|在忙|忙着呢|加班呢?|走不开|不打了|今天不行|算了)[。！!~～\s]*$/;
const OWNER_MEETING_ACCEPT_RE = /(?:好的?|收到|行啊?|可以|没问题|准时|我去|我参加|我进|我也进|我也去|发(?:个|下)?(?:链接|会议号)|腾讯会议|几点进|ok\b)/i;
const DIRECT_OWNER_MEETING_ASK_RE = /(?:你|您)(?:也?来|参加|进|开|改|看|发|记得)|叫你|喊你/;

export function peerBusyExcuseToLeisureInvite(
  lineForChecks: string,
  quote: string,
  points: readonly string[],
  aliases: readonly string[],
  isGroup: boolean,
): string {
  if (!isGroup || isOwnLine(lineForChecks) || forwardedChat(lineForChecks)) return "";
  const candBody = lineSpeakerAndBody(lineForChecks).body || quote;
  if (!PEER_EXCLUSIVE_WORK_RE.test(candBody)) return "";
  if (ALL_HANDS_DIVISION_RE.test(candBody) || FORMAL_NOTICE_QUOTE_RE.test(candBody)) return "";
  if (DIRECT_OWNER_MEETING_ASK_RE.test(candBody)) return "";
  if (aliases.some((a) => a.trim().length >= 2 && candBody.includes(a.trim()))) return "";

  const candIdx = points.indexOf(lineForChecks);
  const prior = candIdx > 0 ? points.slice(0, candIdx) : [];
  const ownerInvitedLeisure = prior.some((l) => isOwnLine(l) && LEISURE_CALL_RE.test(lineSpeakerAndBody(l).body));
  if (!ownerInvitedLeisure) return "";

  const after = candIdx >= 0 ? points.slice(candIdx + 1) : [];
  const ownerAccepted = after.some((l) => isOwnLine(l) && (ownLineClaims(l) || OWNER_MEETING_ACCEPT_RE.test(lineSpeakerAndBody(l).body)));
  if (ownerAccepted) return "";

  const anotherPeerDeclined = points.some((l, i) => i !== candIdx && !isOwnLine(l) && PEER_DECLINE_LEISURE_RE.test(lineSpeakerAndBody(l).body));
  if (anotherPeerDeclined) {
    return "休闲邀约上下文中对方搬出排他性「我们」工作安排作为婉拒/转述（非主人待办）";
  }
  return "";
}

const SERIOUS_OVERRIDE_RE = /(?:不开玩笑|不是开玩笑|没开玩笑|说真的|正经说|认真说|真要去|真得去|真要办)/;
const CONCRETE_SCHEDULE_OR_DELIVERABLE_RE = /(?:明天|后天|大后天|下周|周[一二三四五六日天]|星期[一二三四五六日天]|\d{1,2}[月号]|(?:\d{1,2}|[一二三四五六七八九十两]{1,2})[点时:]|截止|交作业|交表|提交|开会|组会|答辩|汇报|监考|考试|报销)/;
const LAUGH_ATMOSPHERE_RE = /(?:😄|😂|🤣|😆|😁|🤪|🙃|🤡|\[(?:捂脸|破涕为笑|偷笑|奸笑|狗头|旺柴|吃瓜)\]|哈哈+|笑死|乐死|绷不住|整活|玩梗|纯属虚构)/;
const ABSURD_CONTACT_PREMISE_RE = /(?:(?:没(?:有)?微信|不用微信|没(?:有)?手机|不玩手机).{0,22}(?:留纸条|放纸条|写纸条|传纸条|飞鸽|信鸽|写信|寄信|电报|发报|摩斯|狼烟|托梦|漂流瓶|心电感应)|(?:都是|一向|平时都|全靠).{0,12}(?:留纸条|放纸条|传纸条|飞鸽传书|点狼烟|发摩斯电码|托梦|漂流瓶|心电感应)|(?:飞鸽传书|点狼烟|发摩斯电码|漂流瓶联系|心电感应|靠意念联系|托梦(?:联系|告诉|通知)))/;
const ABSURD_CONTACT_MOTIF_RE = /(?:纸条|飞鸽|信鸽|鸽子|写信|寄信|回信|电报|发报|摩斯|狼烟|托梦|漂流瓶|意念)/;
const DEADPAN_PASSIVE_WAIT_RE = /(?:看(?:啥时候|什么时候|几时)他?看见|等他?看见了.{0,8}(?:写完|回复)|写完放那我再去拿|随缘看见|等他?托梦|等鸽子飞回来)/;

export function deadpanBanterContinuationTodo(
  lineForChecks: string,
  quote: string,
  points: readonly string[],
  before: readonly string[],
  isGroup: boolean,
): string {
  const candRaw = currentReply(lineForChecks || quote);
  const candBody = lineSpeakerAndBody(candRaw).body || currentReply(quote);
  if (!candBody) return "";
  if (FORMAL_NOTICE_QUOTE_RE.test(candBody) || SERIOUS_OVERRIDE_RE.test(candBody)) return "";
  if (CONCRETE_SCHEDULE_OR_DELIVERABLE_RE.test(candBody)) return "";

  const candIdx = points.indexOf(lineForChecks);
  const priorLines = [...before.slice(-8), ...(candIdx > 0 ? points.slice(0, candIdx) : [])];
  const priorBodies = priorLines.map((l) => lineSpeakerAndBody(currentReply(l)).body || currentReply(l)).filter(Boolean);
  const recentPrior = priorBodies.slice(-6);
  const priorBlob = recentPrior.join("\n");

  const hasAbsurdPremise = ABSURD_CONTACT_PREMISE_RE.test(priorBlob) || ABSURD_CONTACT_PREMISE_RE.test(candBody);
  if (hasAbsurdPremise && ABSURD_CONTACT_MOTIF_RE.test(candBody)) {
    return "顺着前文荒诞设定继续演戏的冷面玩笑（非真实待办）";
  }

  const own = isOwnLine(lineForChecks) && !forwardedChat(lineForChecks);
  if (isGroup && own && LAUGH_ATMOSPHERE_RE.test(priorBlob) && DEADPAN_PASSIVE_WAIT_RE.test(candBody)) {
    return "群聊笑点语境下的冷面玩笑续演（非真实待办）";
  }

  return "";
}

const MULTI_SLOT_DATE_TOKEN_RE = /(?:\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\d{4}-\d{2}-\d{2})/g;
const SCHEDULE_TABLE_CUE_RE = /(?:Sheet\d|kdocs\.cn|docs\.qq\.com|安排表|排班表|值班表|巡考表|监考表|考试安排|日程表|考场|到达宿舍|到岗时间|集合时间)/i;
const ROW_CLOCK_RE = /\d{1,2}[:：]\d{2}/;

export function isMultiSlotScheduleBatch(points: readonly string[]): boolean {
  const joined = points.join("\n");
  if (joined.includes("与主人相关的排班/日程命中")) return true;
  const dates = new Set((joined.match(MULTI_SLOT_DATE_TOKEN_RE) ?? []).map((s) => s.replace(/\s+/g, "")));
  if (dates.size < 3) return false;
  if (/发来文件[：:][^\r\n]*\.(?:xlsx|xls|csv)/i.test(joined)) return true;
  if (SCHEDULE_TABLE_CUE_RE.test(joined)) return true;
  const datedTimedRows = points.filter((p) => {
    MULTI_SLOT_DATE_TOKEN_RE.lastIndex = 0;
    return MULTI_SLOT_DATE_TOKEN_RE.test(p) && ROW_CLOCK_RE.test(p);
  });
  return datedTimedRows.length >= 3;
}

export function actionAlreadyHasFinalTime(action: string, finalTime: string): boolean {
  const normAct = String(action || "").replace(/\s+/g, "").replace(/：/g, ":");
  const normFt = String(finalTime || "").replace(/\s+/g, "").replace(/：/g, ":");
  if (!normFt) return true;
  if (normAct.includes(normFt)) return true;

  const isoM = /^(\d{4})-(\d{2})-(\d{2})(.*)$/.exec(normFt);
  let dateOk = true;
  let restFt = normFt;
  if (isoM) {
    const mNum = Number(isoM[2]);
    const dNum = Number(isoM[3]);
    dateOk = normAct.includes(`${mNum}月${dNum}日`)
      || normAct.includes(`${mNum}月${dNum}号`)
      || normAct.includes(`${isoM[2]}-${isoM[3]}`)
      || normAct.includes(`${mNum}.${dNum}`);
    restFt = isoM[4].trim();
  }
  if (!dateOk) return false;
  if (!restFt) return true;

  const timeTokens = restFt.match(/(?:\d{1,2}:\d{2}|\d{1,2}点\d{0,2}|[早上下晚][午上]?\d{1,2}点|[一二三四五六七八九十两]+点半?|周[一二三四五六日天]|明[天晚早]|后天|\d{1,2}[月号日])/g) ?? [];
  if (!timeTokens.length) return false;
  return timeTokens.every((tk) => {
    if (normAct.includes(tk)) return true;
    const clk = /^0?(\d{1,2}):(\d{2})$/.exec(tk);
    if (clk) {
      const h = Number(clk[1]);
      return normAct.includes(`${h}:${clk[2]}`) || normAct.includes(`${String(h).padStart(2, "0")}:${clk[2]}`);
    }
    const md = /^(\d{1,2})[日号]$/.exec(tk);
    if (md) return normAct.includes(`${md[1]}日`) || normAct.includes(`${md[1]}号`);
    return false;
  });
}

export function parseCommitmentV2Output(
  raw: string,
  input: CommitmentExtractInput,
  onDropped?: (item: DroppedCommitmentCandidate) => void,
): ExtractedCommitment[] {
  if (!raw || !raw.trim()) return [];
  const obj = extractJsonObject(raw);
  if (!obj || typeof obj !== "object") return [];
  const arr = Array.isArray(obj?.commitments) ? obj.commitments : [];
  if (!arr.length) return [];

  const isAmbientMic = AMBIENT_MIC_RE.test(input.from);
  const isGroup = isGroupChatSource(input.from) || /群聊/.test(input.from);
  const maxItems = isMultiSlotScheduleBatch(input.points) ? 12 : 5;
  const out: ExtractedCommitment[] = [];

  for (const rawItem of arr.slice(0, maxItems)) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const o = rawItem as Record<string, unknown>;
    const speechAct = String(o.speech_act || "").trim().toLowerCase() as CommitmentSpeechAct;
    const assignee = String(o.assignee || "").trim().toLowerCase() as CommitmentAssignee;
    const statusInBatch = String(o.status_in_batch || "open").trim().toLowerCase() as CommitmentBatchStatus;

    if (!ACTIVE_ACTS.has(speechAct)) continue;
    if (assignee !== "owner" && assignee !== "all") continue;
    if (statusInBatch !== "open") continue;

    let action = String(o.action || "").trim().replace(LEADING_AT_NICK_RE, "").trim().slice(0, 56);
    const rawDetails = String(o.details || "").trim().slice(0, 160);
    const rawFinalTime = String(o.final_time || "").trim().slice(0, 28);
    const requester = String(o.requester || "").trim().slice(0, 20);
    const quote = currentReply(String(o.quote || "")).trim().slice(0, 200);
    const finalTime = fixPastYearDatePrefix(stripAtNicknameDateNoise(rawFinalTime, input.points), quote, input.atMs);
    const lineIdxRaw = Math.round(Number(o.line_idx || 0));
    const lineIdx = lineIdxRaw >= 1 && lineIdxRaw <= input.points.length ? lineIdxRaw : 0;
    if (!action) continue;

    const fixedActionYear = fixPastYearDatePrefix(action, quote, input.atMs);
    if (fixedActionYear !== action) action = fixedActionYear.slice(0, 56);

    if (finalTime && !/^(无|没有|null|none)$/i.test(finalTime)) {
      if (!actionAlreadyHasFinalTime(action, finalTime)) {
        const isoPrefix = /^(\d{4})-(\d{2})-(\d{2})\s*(.*)$/.exec(finalTime);
        const prettyPrefix = isoPrefix
          ? `${Number(isoPrefix[2])}月${Number(isoPrefix[3])}日${isoPrefix[4] ? ` ${isoPrefix[4].trim()}` : ""}`
          : finalTime;
        const normAct = action.replace(/\s+/g, "");
        if (isoPrefix && (normAct.includes(`${Number(isoPrefix[2])}月${Number(isoPrefix[3])}日`) || normAct.includes(`${Number(isoPrefix[2])}月${Number(isoPrefix[3])}号`)) && isoPrefix[4]?.trim()) {
          action = `${isoPrefix[4].trim()} ${action}`.slice(0, 56);
        } else {
          action = `${prettyPrefix} ${action}`.slice(0, 56);
        }
      }
    }

    const anchoredLine = lineIdx > 0 ? input.points[lineIdx - 1] : "";
    const flatQuote = normalizeFlat(quote);
    const replyPointsFlat = normalizeFlat(input.points.map((p) => currentReply(p)).join(" "));
    const quoteInReplyBody = flatQuote.length >= 4
      && replyPointsFlat.includes(flatQuote.slice(0, Math.min(18, flatQuote.length)));
    const quoteGrounded =
      quoteInReplyBody
      || (anchoredLine.length > 0 && (!flatQuote || normalizeFlat(currentReply(anchoredLine)).includes(flatQuote.slice(0, Math.min(10, flatQuote.length)))));
    if (!quoteGrounded) continue;

    const lineForChecks = anchoredLine
      || input.points.find((p) => flatQuote && normalizeFlat(currentReply(p)).includes(flatQuote.slice(0, Math.min(12, flatQuote.length))))
      || input.points.find((p) => flatQuote && normalizeFlat(p).includes(flatQuote.slice(0, Math.min(12, flatQuote.length))))
      || quote;
    const replyLine = currentReply(lineForChecks);
    const own = isOwnLine(lineForChecks) && !forwardedChat(lineForChecks);
    const claimedAfter = !own && input.points.slice(Math.max(0, lineIdx)).some(ownLineClaims);

    const noteDrop = (reason: string) => {
      onDropped?.({ what: action, quote: quote || replyLine, dueHint: finalTime, reason });
    };
    if (isCancelledNoticeTodo(action, quote || replyLine)) continue;
    if (isWechatQrBoilerplate(quote) || isWechatQrBoilerplate(replyLine)) {
      noteDrop("微信二维码系统有效期文案（非任务要求）");
      continue;
    }
    if (wrongClaimedGroupTodo(action, quote || replyLine, [...(input.before ?? []), ...input.points])) {
      noteDrop("主人已认领其他编号分组（不归属该组任务）");
      continue;
    }
    const wrongDiv = wrongExistingDivisionTodo(action, quote || replyLine, input.sameChatTodos, input.points, input.aliases, isGroup, input.before ?? []);
    if (wrongDiv) {
      noteDrop(wrongDiv);
      continue;
    }
    const peerClaimDiv = peerClaimedDivisionInBatch(action, lineForChecks, quote || replyLine, input.points, input.before ?? [], input.aliases, isGroup);
    if (peerClaimDiv) {
      noteDrop(peerClaimDiv);
      continue;
    }
    const peerDiv = peerSubmittedDivisionInBatch(action, quote || replyLine, input.points, input.aliases, isGroup);
    if (peerDiv) {
      noteDrop(peerDiv);
      continue;
    }
    const parodyDrop = parodyOrMemeEchoTodo(lineForChecks, quote || replyLine, input.points, isGroup);
    if (parodyDrop) {
      noteDrop(parodyDrop);
      continue;
    }
    const excuseDrop = peerBusyExcuseToLeisureInvite(lineForChecks, quote || replyLine, input.points, input.aliases, isGroup);
    if (excuseDrop) {
      noteDrop(excuseDrop);
      continue;
    }
    const deadpanDrop = deadpanBanterContinuationTodo(lineForChecks, quote || replyLine, input.points, input.before ?? [], isGroup);
    if (deadpanDrop) {
      noteDrop(deadpanDrop);
      continue;
    }
    if (isGroup && !own && !claimedAfter && assignee === "all") {
      const collectiveNoise = isLowValueCollectiveNoise(input.from, `${replyLine} ${quote}`, input.courseNames);
      if (collectiveNoise) {
        noteDrop(collectiveNoise);
        continue;
      }
    }
    if (!own && !claimedAfter && o.taken && otherTookIt(input.from, input.points, String(o.taken))) continue;
    if (prankBanterTodo(action) || prankBanterTodo(replyLine) || explicitlyJoking(quote) || explicitlyJoking(replyLine)) continue;
    if (!own && !claimedAfter && isIncredulousBareTimeQuestion(replyLine, quote, input.points, input.before ?? [])) {
      noteDrop("疑似惊讶反问（未确认是否真有安排）");
      continue;
    }
    if (input.crossHints?.length && misattributedCrossChatRecipient(action, quote || replyLine, input.from, input.crossHints, input.points)) continue;
    if (own && !claimedAfter && ownLineAboutOther(replyLine)) continue;
    if (own && !claimedAfter && speechAct !== "schedule" && ownLineNotTodo(replyLine)) {
      noteDrop("口头随口提及（未确认是否要记待办）");
      continue;
    }
    if (unclaimedInvitation(replyLine) && !claimedAfter && !input.points.some(ownLineClaims)) {
      noteDrop("对方发出邀请但你尚未回复确认");
      continue;
    }

    const combinedText = `${replyLine} ${quote}`;
    if (wrongRosterSlotForOwner(action, input.points.join("\n"), input.aliases)) continue;
    if (isGroup && !own && !claimedAfter && explicitAtOtherInGroup(input.from, combinedText, input.aliases)) {
      const namedOwner = input.aliases.some((a) => a.length >= 2 && input.points.join(" ").includes(a));
      if (!namedOwner) {
        noteDrop("群聊中点名了其他人");
        continue;
      }
    }
    if (isAmbientMic && !own && !claimedAfter && !heardInOwnerDialogue(lineForChecks, input.points, input.before ?? [], input.aliases, Boolean(input.inClass))) {
      noteDrop("环境麦旁人对话（未确认与你相关）");
      continue;
    }

    const finalQuote = quote || replyLine || anchoredLine;
    const enrichedNotice = enrichCollapsedNoticeCommitment(action, finalQuote, rawDetails);
    action = enrichedNotice.action;
    let details = enrichedNotice.details;
    if (isGroup && !details.includes("[分工归属|")) {
      const mergedLedger = mergeDivisionLedgers(
        parseDivisionLedger(details),
        inferDivisionLedgerFromChat([...(input.before ?? []), ...input.points], input.aliases, action),
      );
      if (mergedLedger.peerSlots.size > 0 || mergedLedger.ownerSlots.size > 0) {
        const tag = formatDivisionLedger(mergedLedger);
        if (tag && (mergedLedger.peerSlots.size > 0 || extractAllDivisionSlots(action).size > 0)) {
          details = details ? `${details}｜${tag}` : tag;
        }
      }
    }

    if (out.some((x) => normalizeFlat(x.what) === normalizeFlat(action))) continue;

    const file = inferDeliverableFile(action, finalQuote, input.points);
    const immediate = o.immediate === true && !isSubstantiveOfflineErrand(action, finalQuote);
    out.push({
      what: action,
      ...(details ? { details } : {}),
      speechAct,
      assignee,
      requester,
      finalTime,
      lineIdx: lineIdx || 1,
      quote: finalQuote,
      ...(file ? { file } : {}),
      ...(immediate ? { immediate: true } : {}),
    });
  }

  return out;
}

export async function extractCommitmentsV2(
  input: CommitmentExtractInput,
  judge?: JudgeChat,
  opts?: { caller?: string; priority?: CallPriority },
): Promise<{ items: ExtractedCommitment[]; raw: string; latencyMs: number }> {
  const t0 = Date.now();
  const user = buildCommitmentV2UserPrompt(input);
  const maxTokens = isMultiSlotScheduleBatch(input.points) ? 2200 : 520;
  let raw = "";
  if (judge) {
    raw = await judge({ system: COMMITMENT_V2_SYSTEM, user, maxTokens, temperature: 0.15, json: true });
  } else {
    const r = await slotChat(
      "social_todo",
      {
        model: CHAT_MODEL,
        temperature: 0.15,
        max_tokens: maxTokens,
        messages: [
          { role: "system", content: COMMITMENT_V2_SYSTEM },
          { role: "user", content: user },
        ],
      },
      {
        caller: opts?.caller ?? "event_offers",
        priority: opts?.priority ?? "background_core",
      },
    );
    raw = String(r?.choices?.[0]?.message?.content ?? "");
  }
  const items = parseCommitmentV2Output(raw, input, judge ? undefined : (dropped) => {
    recordBorderlineTodoCandidate({
      what: dropped.what,
      quote: dropped.quote,
      source: input.from || "对话",
      dueHint: dropped.dueHint,
      dropReason: dropped.reason,
    });
  });
  return { items, raw, latencyMs: Date.now() - t0 };
}
