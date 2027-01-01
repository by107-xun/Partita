import fs from "node:fs";
import path from "node:path";
import { CHAT_MODEL, cloudJudge, slotChat } from "../llm";
import { mentionBriefs } from "../peopleGraph";
import { openTodos } from "../todos";
import { isLightweightMiniProgramTodo, isUnclaimedDivisionPlaceholderTodo } from "../todoLogic";
import { parseNumberedClaims, type ParsedNumberedClaim } from "./taskDivision";
export { parseNumberedClaims, type ParsedNumberedClaim };
import { broadcast } from "../ws/hub";
import { shouldRunStrongExtract } from "../judge/contentGate";
import { isDeepResearchTask, judgeOfferWorth, offerWorthOn, routeOffer } from "./offerWorth";
import { answerNow } from "./prepared";
import { sharesWords } from "../judge/listenJudge";
import { overlap } from "../observed/revise";
import { reviewSpokenTodos } from "./spokenTodo";
import { saidLabel, splitByWorth } from "./todoWorth";
import { dataPath } from "../paths";
import { type OwnerDecision, readDecisions } from "../ownerDecisions";
import { privacyOn } from "../privacy";
import { clockAnswer, isSchedulingAnchor, needsExtendedThreadContext, threadBefore, threadBeforeWithTimes, timeThread } from "./threadContext";
import { type WorkOffer, QUICK_MARK, isDraftTask, offerSafeReason, parseOffer, quickTask, reachOrDraft, workOfferOn } from "./workOffer";
import { classifyDelegableTodo, isNonDeliverableWorkTodo, NON_DELEGABLE_TODO_RE } from "../appTasks/todoTasks";
import {
  collectActiveCrossChatTasks,
  type CrossChatTask,
  formatCrossChatBlock,
  misattributedCrossChatRecipient,
  pickCrossChatHints,
} from "./crossChatContext";
import { chatLabelOf, ownDoneLine, pastRecapInChat, sentAndAckedDetail, sentAndAckedInChat } from "./ownDone";
export { sentAndAckedInChat };
import { isDmChatSource, isGroupChatSource, isSelfTransferSource, parseChatGroupId } from "../channels/protocol";
import { type ReadyFile, dirTail, findReadyFiles, looksDone } from "../readyFiles";
import { explicitForOwner, meetsQuietBar, quietChat } from "./chatHabit";
import { claimedInThread, groupAttendance, groupContext, type AttendancePick } from "./groupContext";
import { currentReply, forwardedChat, explicitlyJoking, findQuoteLineIndex, unclaimedInvitation, heardInOwnerDialogue, ownLineAboutOther, ownLineClaims, ownLineNotTodo, prankBanterTodo, sameSpeakerBurst } from "./ownLine";
import { effectiveOwnerAliases, ownerAliases } from "../ownerAliases";
import { extractCommitmentsV2 } from "../todoV2/commitmentExtractor";
import { recordBorderlineTodoCandidate } from "./nightlySafetyNet";
import { wrongRosterSlotForOwner } from "../observed/threadTodo";
export { ownLineAboutOther, ownLineNotTodo };
import { chatEvidence } from "../observed/store";
import { OWN_WORK_NOTE, PET_CANNOT, canProduceFile, isSubstantiveOfflineErrand, offlineErrandOfferBlocked, petCanList } from "./petCan";
import { appDayKey, appHm, appStartOfDay } from "../timezone";
import { assignedToOthers } from "./othersAssigned";
import { describeGroupMembershipContext, isMandatoryCollectiveAction } from "./collectiveRelevance";

export const EVENT_OFFER_TTL_MS = 12 * 3600_000;
export const GATED_EVENT_OFFER_TTL_MS = 72 * 3600_000;
export const TODO_OFFER_TTL_MS = 72 * 3600_000;
export const EVENT_OFFER_GAP_MS = 3 * 3600_000;

export function isTodoBackedOffer(o: Pick<EventOffer, "id">): boolean {
  return o.id.startsWith("event:todo-prep:") || o.id.startsWith("todo-offer:");
}

export function offerTtlMs(o: Pick<EventOffer, "id" | "gatedByTodoOfferId">): number {
  if (o.gatedByTodoOfferId !== undefined) return GATED_EVENT_OFFER_TTL_MS;
  if (isTodoBackedOffer(o)) return TODO_OFFER_TTL_MS;
  return EVENT_OFFER_TTL_MS;
}

export interface EventOffer extends WorkOffer {
  id: string;
  from: string;
  why: string;
  at: number;
  used?: boolean;
  retiredByTodoId?: number;
  spokenAt?: number;
  weight?: number;
  need?: HelpNeed;
  use?: string;
  deliver?: { files: string; todo: string };
  ready?: { files: ReadyFile[]; done: boolean };
  material?: string[];
  origin?: "goal";
  gatedByTodoOfferId?: number;
}

const PURE_SEND_EXISTING = /(转发|转给|拍照.{0,4}(?:发|给|分享|传)|把.*?(上次|之前|那份|这份|原件|已有).*?(发|传|交)|把[^，,；]{1,24}(?:汇报|报告|课件|老师|同学|原件|已有)[^，,；]{0,12}(?:分享|传)给)/;
const TIME_HEAD = /^(?:(?:\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}[日号]?\s*)|(?:今|明|后|大后|昨)(?:天|日|晚|早|上午|下午|中午)|(?:这|本|下)(?:周|星期|礼拜)[一二三四五六日天末]?|(?:周|星期|礼拜)[一二三四五六日天末]|\d{1,2}\s*月\s*\d{1,2}\s*[日号]?|\d{1,2}\s*[日号]|月底|年底|下课|散会|开完会|放学|睡前|午休|傍晚)(?:\s*(?:上午|下午|晚上|中午|早上|晚|早|\d{1,2}[:：]\d{2}))*(?:\s*(?:之?[前后内]|左右|以前|之前|为止))?[，,\s]*/;
function stripDeliverNoise(s: string): string {
  let cur = s.trim();
  for (let i = 0; i < 3; i++) {
    const next = cur.replace(TIME_HEAD, "").trim();
    if (next === cur) break;
    cur = next;
  }
  cur = cur
    .replace(/\s*(?:至|到|发至|发到|发送至|发送给|提交至|提交到)\s*[a-z0-9._%+-]+@[a-z0-9.-]+[\s\S]*$/i, "")
    .replace(/[（(【\[]+[^）)】\]]*$/, "")
    .replace(/[…]+$/, "")
    .trim();
  return cur;
}
function unwrapSendDeliver(raw: string): { text: string; wrapped: boolean } {
  const s = raw.replace(/[（(][^）)]*[）)]/g, "").split(/[，,；]/)[0].trim();
  const body = stripDeliverNoise(s) || s;
  if (/^(?:发送给|发给|交给|发她|发他)[^\s，,；:：]{0,4}$/.test(body)) return { text: "", wrapped: true };
  const patterns: [RegExp, number][] = [
    [/^把(.+?)(?:发送给|发给|发到|发她|发他|发过去|发出去|交到|交给)[^，,；]*$/, 1],
    [/^给[^\s，,；:：]{1,6}(?:发送|发|交)(?:一份|一个|这?份|那?份)?(.+)$/, 1],
    [/^(?:发她|发他)(?:一份|一个|这?份|那?份)?(.+)$/, 1],
    [/^(?:发送给|发给|交给)(?:[^\s，,；:：的]{1,3}(?:老师|同学|教授|组长|助教|师兄|师姐|学长|学姐|主任|经理)|[^\s，,；:：的]{2,3})(?:\s+|的)?(?:一份|一个|这?份|那?份)?(.+)$/, 1],
  ];
  for (const [re, idx] of patterns) {
    const m = re.exec(body);
    if (m) {
      const inner = m[idx].replace(/^(一下|一份|一个|那份|这份)/, "").replace(/(一下|发过去|发出去)$/, "").trim();
      return { text: inner.slice(0, 20), wrapped: true };
    }
  }
  const core = body.replace(/^(?:完成|提交|上交|撰写|写完?|起草|整理|准备|制作|发送|发到|发至|发送至)\s*/, "").trim() || body;
  return { text: core.slice(0, 20) || raw.slice(0, 20), wrapped: false };
}

const ANY_SENT_FILE = /发来文件[：:]\s*([^\r\n，,]+)/;
const MEDIA_TRANSCRIBE_RE = /(?:转成?文字|转文字|转写|语音转|录音转|音频转|视频转|提取字幕|整理成?文字稿|出文字稿|转文本)/;
const MEDIA_FILE_NAME_RE = /([^\s「」"'，,：:（）()把将给让对的]{1,40}\.(?:mp4|mp3|m4a|wav|aac|ogg|flac|amr|silk|mov|mkv|webm))/i;

const WRITTEN_ASSIGNMENT_TODO = /(?:作业|论文|报告|论述|分析题|思考题|调研|综述|总结|心得|体会|感想|书评|案例分析|策论|方案)/;
const NON_WRITING_TASK = /(?:签到|打卡|看视频|刷课|选课|缴费|填表|投票|问卷|接龙|报名|点名|订餐|取快递|寄快递)/;
const WRITTEN_PROMPT_EVIDENCE = /(?:(?:1|①)[.、)）]\s*[^0-9①-⑨\n]{2,40}(?:2|②)[.、)）]|为什么|为何|如何|怎么看待|分析.{0,12}(?:因素|原因|影响|机制|对策)|(?:要有|需要|结合).{0,12}(?:文献|数据|依据|案例|框架|逻辑|体系)|字数|不少于\s*\d+\s*字|论点|论据)/;

export function deliverOfferFor(
  picks: readonly ChatTodoPick[],
  chatLines: readonly string[] = [],
): (WorkOffer & { deliver: { files: string; todo: string } }) | null {
  const tr = picks.find((x) => x.mine && !PURE_SEND_EXISTING.test(x.what) && MEDIA_TRANSCRIBE_RE.test(`${x.what} ${x.quote}`));
  if (tr) {
    const fn = MEDIA_FILE_NAME_RE.exec(tr.what)?.[1] ?? MEDIA_FILE_NAME_RE.exec(tr.quote)?.[1] ?? "";
    const targetLabel = fn ? `「${fn}」` : "这段音视频";
    return {
      ask: `要我先帮你把${targetLabel}转成文字吗？`,
      task: `从微信或电脑里找到${fn ? `「${fn}」` : "对方发来的音视频文件"}，用桌宠自带的转写工具转成文字稿并放到任务目录（只产出文字稿，不替他发送）`,
      deliver: { files: "文字稿", todo: tr.what },
    };
  }
  const p = picks.find((x) => x.mine && x.file && canProduceFile(x.file) && !isLightweightMiniProgramTodo(x.what, x.quote) && !isUnclaimedDivisionPlaceholderTodo(x.what) && !isNonDeliverableWorkTodo(x.what, x.quote));
  if (p?.file) {
    if (PURE_SEND_EXISTING.test(p.what)) return null;
    const { text: what, wrapped } = unwrapSendDeliver(p.what);
    if (wrapped) {
      if (what.length < 2) return null;
      return {
        ask: `要我先帮你准备「${what}」吗？`,
        task: `准备「${what}」，要交的是${p.file}（只准备文件，不替他发送）`,
        deliver: { files: p.file, todo: p.what },
      };
    }
    const isEditOrAnnotate = /(?:标注|标记|标出|圈出|修改|改|处理|核对|转换|合并|拆分|排版|润色|翻译|校对)/.test(p.what);
    if (isEditOrAnnotate) {
      return {
        ask: `要我先帮你处理「${what}」吗？`,
        task: `结合聊天里的${p.file}文件，先完成「${p.what}」，把处理后的成品放到任务目录（只产出文件，不替他发送）`,
        deliver: { files: p.file, todo: p.what },
      };
    }
    if (p.file === "数据与表格") {
      return {
        ask: `要我先帮你做「${what}」的数据处理并整理成表格吗？`,
        task: `结合聊天和电脑里的相关数据，完成「${p.what}」的数据处理/统计分析，把结果表格和说明文档放到任务目录（只产出文件，不替他发送）`,
        deliver: { files: p.file, todo: p.what },
      };
    }
    if (p.file === "调研文档") {
      return {
        ask: `要我先帮你检索资料并整理「${what}」吗？`,
        task: `检索公开文献与资料，完成「${p.what}」的整理与对比分析并放到任务目录（只产出文件，不替他发送）`,
        deliver: { files: p.file, todo: p.what },
      };
    }
    if (p.file === "PPT 和讲稿") {
      return {
        ask: `要我先帮你准备「${what}」的 PPT 和讲稿吗？`,
        task: `为「${p.what}」准备 PPT、讲稿和相关材料放到任务目录（只产出文件，不替他发送）`,
        deliver: { files: p.file, todo: p.what },
      };
    }
    return { ask: `要我先帮你起草「${what}」吗？`, task: `起草「${p.what}」，要交的是${p.file}`, deliver: { files: p.file, todo: p.what } };
  }
  const hw = picks.find((x) => x.mine && !PURE_SEND_EXISTING.test(x.what) && WRITTEN_ASSIGNMENT_TODO.test(x.what) && !NON_WRITING_TASK.test(x.what) && !isNonDeliverableWorkTodo(x.what, x.quote));
  if (hw) {
    const contextBlob = [hw.what, hw.quote, ...chatLines.slice(-12)].join("\n");
    if (WRITTEN_PROMPT_EVIDENCE.test(contextBlob)) {
      const label = hw.what.slice(0, 20);
      return {
        ask: `要我先帮你查资料并起草「${label}」吗？`,
        task: `根据聊天里的题目与作答要求，先检索文献和公开数据，再按框架逻辑起草「${hw.what}」的初稿放到任务目录（只出初稿，不替他提交）`,
        deliver: { files: "文稿初稿", todo: hw.what },
      };
    }
  }
  return null;
}

const byWeight = (a: EventOffer, b: EventOffer) => (b.weight ?? 2) - (a.weight ?? 2) || b.at - a.at;

interface OfferFile { items: EventOffer[]; lastOfferAt: number }

export function eventOfferOn(): boolean {
  return process.env.PARTITA_EVENT_OFFER !== "0" && workOfferOn();
}

export function pickEventOffer(f: OfferFile, now: number): EventOffer | null {
  if (now - f.lastOfferAt < EVENT_OFFER_GAP_MS) return null;
  return f.items.filter((o) => !o.used && o.gatedByTodoOfferId === undefined && !o.spokenAt && now - o.at < offerTtlMs(o) && (o.weight ?? 2) >= 2).sort(byWeight)[0] ?? null;
}

export function askedBefore(items: readonly EventOffer[], id: string): boolean {
  return items.some((x) => x.id === id && x.used);
}

export function pruneOffers(items: readonly EventOffer[], now: number): EventOffer[] {
  const gated = items.filter((o) => o.gatedByTodoOfferId !== undefined && now - o.at < GATED_EVENT_OFFER_TTL_MS).slice(-30);
  const todoBacked = items.filter((o) => o.gatedByTodoOfferId === undefined && isTodoBackedOffer(o) && now - o.at < TODO_OFFER_TTL_MS).slice(-30);
  const normal = items.filter((o) => o.gatedByTodoOfferId === undefined && !isTodoBackedOffer(o) && now - o.at < EVENT_OFFER_TTL_MS).slice(-20);
  return [...gated, ...todoBacked, ...normal];
}

export const DECLINED_LOOKBACK_MS = 30 * 86400_000;
export function declinedAsks(decisions: readonly OwnerDecision[], from: string, now: number): string[] {
  const seen = new Set<string>();
  for (const d of decisions) {
    if (d.kind !== "work_offer" || d.choice !== "no" || !d.ask || d.from !== from) continue;
    if (now - Date.parse(d.at) > DECLINED_LOOKBACK_MS) continue;
    seen.add(d.ask.trim());
  }
  return [...seen].slice(-8);
}

export const ASKED_LOOKBACK_MS = 3 * 86400_000;
export function askedRecently(
  decisions: readonly OwnerDecision[],
  items: readonly EventOffer[],
  now: number,
  opts: { includeGated?: boolean; excludeId?: string } = {},
): { asks: string[]; tasks: string[] } {
  const includeGated = opts.includeGated ?? false;
  const asks = new Set<string>(), tasks = new Set<string>();
  for (const d of decisions) {
    if (d.kind !== "work_offer" || !d.ask || now - Date.parse(d.at) > ASKED_LOOKBACK_MS) continue;
    asks.add(d.ask.trim());
    if (d.task) tasks.add(d.task.trim());
  }
  for (const o of items) {
    if (opts.excludeId && o.id === opts.excludeId) continue;
    const isGated = o.gatedByTodoOfferId !== undefined;
    if (isGated && !includeGated) continue;
    const ttl = offerTtlMs(o);
    if (now - o.at > ttl) continue;
    asks.add(o.ask.trim());
    tasks.add(o.task.trim());
  }
  return { asks: [...asks].slice(-14), tasks: [...tasks].slice(-14) };
}

const DELIVER_BOILERPLATE_RE = /(?:要我先?|要不要|需要我|帮你|给你|替你|起草|撰写|准备|整理好?|初稿|并|提交|发送至指定邮箱|按组号命名|要交的是[^\s，。]+|只准备文件|不替他发送|吗|么|一下|这份|那份|一份)/g;

export function duplicateOfferReason(
  cand: { ask: string; task: string; deliverTodo?: string },
  asked: { asks: readonly string[]; tasks: readonly string[] },
): string {
  const hitAsk = sameAsDeclined(cand.ask, asked.asks);
  if (hitAsk) return hitAsk;
  const hitTask = sameAsDeclined(cand.task, asked.tasks);
  if (hitTask) return hitTask;
  const cleanDeliver = (s: string) =>
    stripDeliverNoise(s)
      .replace(/[（(][^）)]*[）)]/g, "")
      .replace(DELIVER_BOILERPLATE_RE, "")
      .replace(/[\s，。？！?!、：:“”"「」\-—/\\]+/g, "");
  const candCore = cleanDeliver(cand.deliverTodo || cand.ask);
  if (candCore.length < 4) return "";
  const candGrams = bigrams(candCore);
  if (candGrams.size < 3) return "";
  for (const prev of [...asked.asks, ...asked.tasks]) {
    const prevCore = cleanDeliver(prev);
    if (prevCore.length < 4) continue;
    if (prevCore.includes(candCore) || candCore.includes(prevCore)) return prev;
    const prevGrams = bigrams(prevCore);
    if (prevGrams.size < 3) continue;
    const small = candGrams.size <= prevGrams.size ? candGrams : prevGrams;
    const big = small === candGrams ? prevGrams : candGrams;
    let hit = 0;
    for (const g of small) if (big.has(g)) hit++;
    if (hit >= 3 && hit / small.size >= 0.75 && hit / big.size >= 0.45) return prev;
  }
  return "";
}

function askCore(ask: string): string {
  return ask.replace(/[\s，。？！?!、：:“”"「」]/g, "").replace(/^要不要|^要我|^需要我|帮你|给你|替你|先|一下|吗$|么$/g, "");
}
function bigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + 1 < s.length; i++) out.add(s.slice(i, i + 2));
  return out;
}
export function sameAsDeclined(ask: string, declined: readonly string[]): string {
  const a = bigrams(askCore(ask));
  for (const d of declined) {
    const b = bigrams(askCore(d));
    const small = a.size <= b.size ? a : b, big = small === a ? b : a;
    if (small.size < 4) continue;
    let hit = 0;
    for (const g of small) if (big.has(g)) hit++;
    if (small.size - hit <= 1 && hit / big.size >= 0.5) return d;
  }
  return "";
}

export type HelpNeed = "有人等他" | "他自己要" | "挂着的事要用";

const DIRECTIVE = /帮|麻烦|请|记得|能不能|可不可以|要交|交一下|发(我|给我|一下)|你(去|来|把|查|找|看|问|回|交|发|弄|准备)|大家(回去|下去|课后|下课)|回去(查|看|找|准备)|作业|确认(一)?下|核对(一)?下|核实(一)?下|查(一)?下|整理(一)?下|汇总(一)?下|统计(一)?下|算(一)?下|跑(一)?下|尝试(一)?下|试(一)?下|还得(再)?|需要(再|重新)?(做|查|确认|核对|核实|整理|补|改|发|交)/;
const QUESTION = /可以.{0,12}吗|吗[？?。]?$|[？?]|是不是|有没有|还是|怎么|为啥|为什么|什么时[候间]|啥时候|哪[个些里儿]|多少/;
const SHORT_ASK = /(先|快|赶紧|顺便|顺手)[一-龥]{1,4}?(一)?下|(?<![等一])[转看改填弄搞发听查找整读写算拍传修](一)?下(吧|呗|嘛|啊|呀)?[。!！~]*$/;
const DM_COLLAB_WORK_CUE = /(?:作业|汇报|报告|PPT|讲稿|初稿|材料|案例|数据|表格|提纲|论文|综述|文献|分工|修改|补上|加上|要加|得加|得改|要改|要补|得补|截止|ddl|周[一二三四五六日天]|下周)/i;
const VAGUE_USE = /^(了解|参考|学习|备用|以防|方便|以后|可能|也许|看看|知道一下)|以备不时之需|多了解|拓展|扩展知识|丰富|加深理解|有个印象/;
const SELF_LINE = /^我（主人自己）/;

export function checkNeed(
  raw: string,
  seg: { from: string; points: readonly string[]; before?: readonly string[] },
  goals: readonly string[],
  opts?: { allowBeforeQuote?: boolean },
): { need: HelpNeed; weight: number; use: string; goal?: string } | { blocked: string } {
  let j: { need?: unknown; goal?: unknown; use?: unknown; quote?: unknown };
  try { j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as typeof j; } catch { return { blocked: "回的不是 JSON" }; }
  const need = String(j.need ?? "").trim();
  const use = String(j.use ?? "").trim().slice(0, 60);
  if (use.length < 2 || VAGUE_USE.test(use)) return { blocked: `说不出具体用在哪（「${use || "空"}」）` };
  const flat = (s: string) => s.replace(/\s+/g, "");
  const quote = flat(String(j.quote ?? ""));
  const searchPool = opts?.allowBeforeQuote && seg.before?.length ? [...seg.points, ...seg.before] : seg.points;
  if (need === "有人等他" || need === "他自己要") {
    const idx = quote.length >= 2 ? findQuoteLineIndex(searchPool, quote) : -1;
    const line = idx >= 0 ? searchPool[idx] : undefined;
    if (!line) return { blocked: "照抄的那句在原文里找不到" };
    const own = SELF_LINE.test(line.trim());
    const isDm = isDmChatSource(seg.from);
    const burstBodies = sameSpeakerBurst(searchPool, idx).bodies.map((b) => flat(b));
    const someoneWaitingOk = !own
      && !explicitlyJoking(line)
      && !unclaimedInvitation(line)
      && !/^(视频|音乐)/.test(seg.from)
      && [quote, ...burstBodies].some((q) => DIRECTIVE.test(q) || (isDm && (QUESTION.test(q) || SHORT_ASK.test(q) || DM_COLLAB_WORK_CUE.test(q))));
    if (need === "他自己要") {
      if (own) return { need, weight: 2, use };
      if (someoneWaitingOk) return { need: "有人等他", weight: 3, use };
      return { blocked: "说是他自己要的，可那句不是他说的" };
    }
    if (explicitlyJoking(line) || unclaimedInvitation(line)) return { blocked: "只有玩笑或自愿招募，没人等他交付" };
    if (own) return { blocked: "说有人等他，可那句是他自己说的" };
    if (/^(视频|音乐)/.test(seg.from)) return { blocked: "视频里的人不会等他" };
    if (!someoneWaitingOk) return { blocked: "那句只是在讲 / 提到，没人请他做什么" };
    return { need, weight: 3, use };
  }
  if (need === "挂着的事要用") {
    const n = Math.round(Number(j.goal));
    const goal = n >= 1 && n <= goals.length ? goals[n - 1] : "";
    const matchedLine = quote.length >= 2 ? searchPool.find((p) => flat(p).includes(quote)) : undefined;
    if (!goal) return { blocked: "说是挂着的事要用，可编号对不上" };
    if (!matchedLine) return { blocked: "说不出是这段里哪句碰到了那件事" };
    if (SELF_LINE.test(matchedLine.trim()) && ANY_SENT_FILE.test(matchedLine)) {
      return { blocked: "那份文件是他自己刚发出去的成品，无需再替他整理" };
    }
    if (unclaimedInvitation(matchedLine) && !sharesWords(goal, matchedLine)) return { blocked: "招募与当前目标缺少具体关联" };
    return { need, weight: 1, use, goal };
  }
  return { blocked: "说不出谁需要" };
}

const GROUP_LABEL_STOP = new Set(["任务组", "工作组", "小组", "分组", "制作和汇报", "资料和", "负责", "包括", "同学"]);
function extractGroupDistinctiveTerms(itemText: string): string[] {
  const clean = itemText.replace(/^(?:[①-⑨]|[1-9](?:\uFE0F?\u20E3|[.、)）]))\s*/g, "").trim();
  const head = clean.split(/[：:（(]|负责|包括|要求|\d+\s*人/)[0]?.trim() || clean.slice(0, 16);
  const terms = new Set<string>();
  for (const m of head.matchAll(/[A-Za-z][A-Za-z0-9]{1,8}|[\u4e00-\u9fff]{2,6}/g)) {
    const w = m[0].trim();
    const low = w.toLowerCase();
    if (w.length < 2 || GROUP_LABEL_STOP.has(w)) continue;
    terms.add(low);
    if (/^[\u4e00-\u9fff]{4,6}$/.test(w)) {
      terms.add(w.slice(0, 2));
      terms.add(w.slice(-2));
    }
  }
  return [...terms];
}

function latestEffectiveClaims(claims: readonly ParsedNumberedClaim[]): { latest: ParsedNumberedClaim; superseded?: ParsedNumberedClaim }[] {
  const byList = new Map<number, { latest: ParsedNumberedClaim; superseded?: ParsedNumberedClaim }>();
  claims.forEach((c, idx) => {
    const key = c.listLineIdx ?? -(idx + 1);
    const cur = byList.get(key);
    if (!cur) {
      byList.set(key, { latest: c });
    } else if (cur.latest.num !== c.num) {
      byList.set(key, { latest: c, superseded: cur.latest });
    } else {
      byList.set(key, { latest: c, superseded: cur.superseded });
    }
  });
  return [...byList.values()];
}

export function wrongClaimedGroupTodo(what: string, quote: string, lines: readonly string[]): boolean {
  const effective = latestEffectiveClaims(parseNumberedClaims(lines));
  if (!effective.length) return false;
  const todoBlob = `${what}`.toLowerCase();
  const fullBlob = `${what} ${quote}`.toLowerCase();
  for (const { latest: c } of effective) {
    if (!c.unclaimedItems.length) continue;
    const claimedTerms = new Set(extractGroupDistinctiveTerms(c.claimedItem));
    if (!claimedTerms.size) continue;
    const mentionsClaimed = [...claimedTerms].some((t) => todoBlob.includes(t));
    if (mentionsClaimed) continue;
    for (const u of c.unclaimedItems) {
      const uTerms = extractGroupDistinctiveTerms(u).filter((t) => !claimedTerms.has(t));
      const hitsUnclaimed = uTerms.some((t) => todoBlob.includes(t) || (/(?:进群|入群|群聊|组任务|分工)/.test(what) && fullBlob.includes(`${t}组`)));
      if (hitsUnclaimed) return true;
    }
  }
  return false;
}

export function claimHints(lines: readonly string[]): string[] {
  return latestEffectiveClaims(parseNumberedClaims(lines)).map(({ latest: c, superseded }) => {
    const others = c.unclaimedItems.length
      ? `；同列表其他未选组「${c.unclaimedItems.map((x) => x.slice(0, 24)).join(" / ")}」不是主人选的组，绝不要把其他组的进群/任务算给主人`
      : "";
    if (superseded) {
      const tag = c.via === "lottery" ? `最新抽签结果「${c.rawMark}」` : `最新回复「${c.rawMark}」`;
      return `${tag}已覆盖先前认领「${superseded.rawMark}」，最终领了列表里的「${c.claimedItem.slice(0, 64)}」（必须按最新这一项写，不再沿用之前的「${superseded.claimedItem.slice(0, 32)}」，也不是「第${c.num}部分」${others}）`;
    }
    if (c.via === "lottery") {
      return `抽签中签「${c.rawMark}」= 领了列表里的「${c.claimedItem.slice(0, 64)}」（照这一项写，不是「第${c.num}部分」${others}）`;
    }
    return `他回的「${c.rawMark}」= 领了列表里的「${c.claimedItem.slice(0, 60)}」（照这一项写，不是「第${c.num}部分」${others}）`;
  });
}

const claimLines = (lines: readonly string[]): string => {
  const h = claimHints(lines);
  return h.length ? `\n代码对出来的认领（照这个写 what）：\n${h.map((x) => `  · ${x}`).join("\n")}` : "";
};

function chatMaterial(seg: { from: string; points: readonly string[]; before?: readonly string[] }, now: number): string {
  let past: string[] = [];
  try { const chat = chatLabelOf(seg.from); if (chat) past = chatEvidence(chat, now - 7 * 24 * 3600_000, now, 200).map((x) => x.text); } catch {  }
  return [...past, ...(seg.before ?? []), ...seg.points].join("\n");
}

function formatPointWithTime(line: string, atMs?: number): string {
  if (!atMs || !Number.isFinite(atMs)) return line;
  return `[${appDayKey(atMs).slice(5)} ${appHm(atMs)}] ${line}`;
}

export function saidWhenLine(times: readonly number[] | null, atMs?: number): string {
  const ok = (times ?? []).filter((t) => Number.isFinite(t) && t > 0);
  const from = ok.length ? Math.min(...ok) : atMs, to = ok.length ? Math.max(...ok) : atMs;
  if (!from || !to) return "";
  if (appDayKey(from) !== appDayKey(to)) return "消息跨天，明天、下周等相对时间分别按每行标出的原始日期算，不能统一按最后一行算。\n";
  const span = to - from >= 60_000 ? `${saidLabel(from)}–${appHm(to)}` : saidLabel(to);
  return `这段话是 ${span}${/）$/.test(span) ? "" : " "}说的（原话里的「明天」「下周三」「12点」都按这个算）。\n`;
}

function helpStaticSystem(includeTodos: boolean): string {
  const base = `你是主人的桌面伙伴，会用电脑帮他干活。
群聊先按说话人、引用及问答关系分清并行话题。简短报时优先接回同一个人的邀约和主人追问，旁人图片或识图描述不能证明集合地点。缺少依据时不补活动、出行或硬截止。课堂上同一交付的步骤和展示要求合成一件，可选练习只作参考。
判断要点里有没有【他需要、你能先替他做掉】的一件小事？先回答三个问题，有一个答不上来就说没有：
① 谁需要？只认三种 ——
   "有人等他"：要点里有人明确【请他 / 叫他 / 问他】去查、去找、去交、去回（例：群里让他交上次的报销单）；
   "他自己要"：标「我（主人自己）」的那句里，他自己说了要去查 / 要去做；
   "挂着的事要用"：上面编号里的某一件，下一步真的缺这个。★ 严禁跨题拉郎配：原话或前文必须真实提到同一课程/项目/文档/主题，绝不能把聊游戏免费领取、旁人讨论无关名单或学号，凭「领/送/学号/资料」等泛词硬套到挂着的汇报或 PPT 上！
   旁边的人在讲、在介绍、提到了一个东西 —— 哪种都不算。
② 用在哪：查到 / 做完之后，他拿它去干什么（回复谁、填进哪份东西、决定哪件事）。说不出具体用处 = 没用。
③ 不做会怎样：他会被问住、交不上、定不下来？答案是「也没什么」→ 没有。
★ 看起来合理、正确、「可能用得上」的事最多，那正是要拦的。课上/聊天里顺嘴提到的概念 / 标准 / 规范，他本来就懂、要用时自己会查 —— 不算；但如果是明确布置/催交的【具体作业题 / 思考论述题 / 文献调研题】（带有具体题目、作答要点、文献/数据/框架要求，哪怕交在雨课堂等在线平台、没说交 Word/PPT），属于他确实要交付的活，应提议帮他查文献数据并搭框架起草初稿（how="deliver"）或先速查核心依据（how="quick"）。
能先做的只许是这几类：
${petCanList()}
${PET_CANNOT}
${OWN_WORK_NOTE}
★ 纯线下实物跑腿（去办公桌拿纸质件、盖章 / 用印 / 骑缝章、签字、贴到公示栏、放桌上、现场拍照反馈、寄取快递等）：桌宠没有这双手，绝不要硬凑「翻微信查在哪 / 整理说明 / 核对要求」当帮办，这类事一律只放进 todos 待办，ask 和 task 留空。
★ 纯注意事项、礼仪、纪律、操作须知和背景材料只留见闻，不提议帮办、也不生成待办。逐项判断是否有主人能独立完成、可验收的动作。规则附带具体任务时只抽任务，勿拆出规则。时间以各行原消息的日期为准。
★ 面向全员的具体安排和自愿招募要区分。主人适用的统一安排可进待办。未认领的招募或玩笑不输出待办；仅当招募与主人已有明确目标或他表示过的意愿相符，才在 ask 中提议帮他核对参与条件，说明依据；不要代报名。没有依据就不推荐。
★ 只是纯闲聊、无安排的娱乐吐槽、跟他没关系、或者拿不准他要不要 → ask/task 就说没有。宁可没有，别硬凑。
★ 有人请他做、他嘴上嫌麻烦、跟熟人开玩笑（如「不在」「转一份收费50」等打趣）或往后拖（嫌文件大、说懒得弄、说晚点 / 明天再说）—— 不算推掉，这正是你能先替他做掉的时候；只有他认真明说不做、让对方去找别人，才说没有。
★ 看得出这件事【已经办完了】→ 就说没有：对方说「搞定了」「收到了」「好了」「不用了」，或者他已经把东西发过去 / 交了。
★ 如果提供了「前面刚聊过」：前面已聊完且新来没动静的旧事不重抽；但如果前文还在零散商量活动/未定时间（如约饭、约球、约开黑打游戏、看电影、碰头等）、而【新来的】要点刚刚敲定了时间、或主人点头应下/核对具体钟点（如「明晚六点」「ok」「八点四十是吧」「七点半见」），必须把敲定的事项结合前文主题列入 todos（actor="owner", mine=true，quote 抄新来那句）。
★ 编号认领/抽签查表铁律：群里列了编号清单（①② / 1️⃣2️⃣ / 1.2.3.）且主人回序号或截图抽中某项时，选项序号 ≠ 第几部分；若下方给出了「代码对出来的认领」，ask/task 必须严格按对应项写，绝不能把选项序号误当成「第N部分」，较晚的抽签/改选覆盖较早认领。

how：只是【上网查个事实 / 概念 / 标准条款 / 政策 / 数据】、查完几句话就说得清的 → "quick"（点头后直接搜一下说给他听，不出文档），q 写搜索词；
只是找文件 → "deliver"，task 写「找到后复制到工作目录，不用总结」，q 留空；
要从他的微信里找消息、要把几处合起来、要把对方发来的音视频 / 录音转成文字（桌宠自带本机转写工具）、或者别人要他交 / 要用一份材料 → "deliver"（交出一份文档 / 文字稿），q 留空。拿不准就 "quick"。

只输出 JSON：{"need":"有人等他 / 他自己要 / 挂着的事要用 三选一","goal":<挂着的事要用时写编号，否则 0>,"use":"<用在哪：他拿它去干什么，一句话>","ask":"<问他的那句，20字左右，以问号结尾>","task":"<他点头后你要做的事，一句话>","how":"quick或deliver","q":"<搜索词>","why":"<凭哪条要点，一句话>","quote":"<凭的那条要点原话，一字不改照抄；挂着的事要用时照抄触发它的那条要点>"}
没有就输出 {"ask":"","task":"","why":"","quote":""}`;
  if (!includeTodos) return base;
  return `${base}
另外，在同一个 JSON 里再加一项 "todos"：这段聊天里有没有【要他做 / 要他交 / 定了时间点】的事（比如「周三前交初稿」「@他 把提纲发我」「下周五做PPT」「1.8 上午九点考英语」）？
★ 重要：哪怕上面桌宠自己帮不上忙（ask 和 task 留空，例如纯线下考试、开会、签到、约饭、约球、约开黑打游戏、看电影、全体通知），只要有主人要参加或已敲定时间的事，仍必须在 todos 里如实列出，绝不要因为 ask 为空就顺手把 todos 也留空！
最多 3 条，每条 {"actor":"owner（本人）或all（全员）或peer（别人自己）或subset（部分人）","reference":<只有注意事项且没有独立动作就填 true，其余 false>,"what":"<给待办用的短标题，带上是谁要的（用下面「这段里出现的人」里的名字）；聊天里真说了时间才写时间，没说就不写，别拿发消息的时间凑；后面又改了时间（往后推 / 提前）写改后的，20字左右>","quote":"<上面要点里的原话，一字不改照抄>","mine":true或false,"now":true或false,"done":true或false,"file":"<要他交出去的文件：PPT / Word / Excel / 代码 / 表格；不用交文件就空>","taken":"<这批里别人接下这件事的那句原话，一字不改；没人接就空>"}。
mine：点名叫他、或明显是他负责的、或者他在这批里接了（「我来」）为 true；对全群说的为 false。只是闲聊、别人自己的事、拿不准 → 不列。没有就 "todos":[]。
★ 别人说他【自己】的进度和打算不是他的事，不列（「我这边还差一点」「我晚点去弄」）；他自己那句里的「你」是对方（「那你周五讲」是对方周五讲），也不列；主人自己向身边人随口发问、打趣或调侃（即使省略主语「你」，如「周末打算睡到几点」「晚上打算吃啥」），既非他人托办也非本人承诺，一律不列。
★ 对方发来一个文件、让他处理一下（转一下、看一下、改一下、填一下），也算要他做的事，what 写清是哪个文件、要做成什么。看他怎么回的：
  · 嫌麻烦、开玩笑、往后拖（嫌文件大、说懒得弄、说晚点 / 明天再说）→ 原先对方托办的那件正事照样列，但绝不要把嘴上打趣、损友互坑/恶搞/反讽的玩笑话本身当成待办（例如帮熟人办事时顺口逗对方「我帮你跟老师说你要旷课了 / 帮你把号销了 / 转一份收费500」，这类坑人拆台的玩笑一律不列）；
  · 说了弄不了、不做、让对方去找别人 → 他推掉了，不列。
★ what 要让他【不看聊天也知道要做什么】：做什么 + 关于哪份东西 / 哪件事。别写「做第二部分」「按某某说的做」这种离开聊天就看不懂的。
★ 同一人紧接着连发的几条消息（如先发题目/要求、再单发一行「@他」、再发「交作业」/截止时间）属于同一件事：what 要结合题目和要求写完整，quote 优先照抄带核心内容的那一行。
★ 区分「牵线 / 转达人」与「真正需求方」：若对话里 A 只是帮第三人牵线、引荐或转达需求，绝不要把 A 写成需求方，而应写清真正的需求方与牵线关系。
★ 数字与报价口径严格保真：若原话提到具体金额、数量或计价单位，按原话准确写出，严禁把不同任务类型或不同计价单位的数字拼成一个区间。
★ 跨源消歧与名称补全：若原话没写清具体课程 / 项目 / 行程，可结合【挂着的事】与【跨渠道情境锚点】补清具体名称；严守优先级「当前对话显式指代 > 同期跨会话交叉印证 > 此刻日程/近期交付先验 > 历史旧印象」。
★ 语音转写错字/拆字母纠偏：当来源是随身听/会议且原话存在明显 ASR 拆字母或同音错字时，待办标题应整理成通顺自然的中文，绝不要把明显吞字乱码硬当成不存在的人名。
★ 严禁张冠李戴硬拼两件事：绝不要把两句不同主语/不同地点的事拼接成一条混合待办；只是提醒对方或谈论别人可能要做的事，不要列成主人的待办。
★ 不同人各自托办的同类差事必须独立抽出：若当前聊天对象亲自开口托办同类物件或跑腿（如甲之前托办了一份报销单/快递/签字，乙在当前聊天另说「帮我把桌子上报销单送了吧」），这是两件独立待办，绝不互相覆盖；主人回「拿到了，一会去送 / 刚拿到，稍后去交」属于刚拿到物件、核心交付动作尚未完成，仍必须列入 todos（mine=true, done=false, now=false）并在 what 里写明托办人。
★ 筹备动作与远期节点拆开：若同一段话同时包含【眼下要收尾的筹备 / 收集动作】与【明确远期日期 / 场次的正式节点】，请拆成两条独立待办。
★ 认领 / 接龙：有人列了编号的几份活，他只回了一个编号或「我来某某」→ 他领的是【那一项写的内容】，quote 照抄列活的那句。
now：仅限【眼下当场碰头 / 随手递一下】→ true；需要去办具体事务的线下跑腿 → false；要过一阵、改天、到某个时间点才办的 → false。
done：这批里已经看得出办完了，或者只是回忆/交代过去已经做过的事 → true；没说办完 → false。
★ 取消 / 停办 / 暂停通知不是新待办：若消息只是通知某活动 / 会议 / 课程取消、停开、暂停且待后续通知，绝不要列入 todos。
标「我（主人自己）」的是他自己发的：他自己约好的时间、自己答应要做的、或亲口说到自己接下来要做的分工/DDL也算，mine=true；针对前文已商量好的活动确认或核对具体钟点（如「八点四十是吧」「七点半见」）属于敲定行程，同样列入 todos（mine=true）；但他随口自问、焦虑感叹或估量工期的反问句（如「一周能做完吗」「这怎么调」），既非承诺也非他人托办，不列。
★ 逐项定位行动人。转发记录里的发言人按内层署名判断，转发本身不能算认领。多人约时间时，每个人陈述的时间冲突、个人去向和忙到几点不列入主人的 todos。
★ 同一句里有不同目标、时间或分别能完成的行动就拆开，各自引用对应片段。条件句里的完成词只说明先后顺序，不能据此把后续行动标成 done。
★ 群内协作改期 / 敲定时间：若前文或本批里主人已明确参与某项多人协作事务，随后队友敲定或改期了具体时间，请按 mine=true 抽出且写清具体动作与改后的时间。
★ 群里「@所有人 / 全体成员 / 大家」明确要求完成后提交、发在群里或签到时（哪怕只写「把上次的任务完成后发在群里」而没展开细节、桌宠帮不上忙只能把 ask/task 留空），仍必须列入 todos（actor="all", mine=false），绝不因原话简称而漏记全体催交。
★ 群里明确「@某位具体同事/同学」（并非「@所有人」也不是主人）布置的个人任务，绝不要列入主人的 todos。
what 里写清去哪 / 做什么（看前面的上下文补），补不出来就照原话。`;
}

export function helpMessages(
  seg: Parameters<typeof helpPrompt>[0],
  goals: readonly string[],
): [{ role: "system"; content: string }, { role: "user"; content: string }] {
  const before = seg.before?.length ? `前面刚聊过（只当上下文，别从这几句里挑）：\n${seg.before.map((p) => `  ${p}`).join("\n")}\n新来的` : "你听到的";
  const times = seg.pointTimes && seg.pointTimes.length === seg.points.length ? seg.pointTimes : null;
  const showTimes = !!times && times.length > 1 && (appDayKey(Math.min(...times)) !== appDayKey(Math.max(...times)) ||
    Math.max(...times) - Math.min(...times) >= 2 * 3_600_000);
  const rawAliases = seg.ownerAliases ?? ownerAliases().map((a) => a.alias);
  const ownerNames = seg.todos
    ? [...new Set(rawAliases.map((a) => a.trim()).filter((a) => a.length >= 2))]
    : [];
  const ownerNameLine = ownerNames.length
    ? `主人姓名与常用称呼：${ownerNames.join("、")}（多人排班表/考场表/分组名单里，只抽写有主人姓名或称呼的那一行安排）\n`
    : "";
  const userContent = `刚才${seg.from.startsWith("手机") || seg.from.includes("随身听") ? "他随身的手机录到" : "他电脑里有"}一段「${seg.from}」${seg.doing ? `（在${seg.doing}）` : ""}，${before}要点：
${seg.points.map((p, i) => `· ${showTimes ? formatPointWithTime(p, times![i]) : p}`).join("\n")}
${saidWhenLine(times, seg.atMs)}${ownerNameLine}${goals.length ? `他心里挂着的事（引用时写编号）：\n${goals.map((g, i) => `  [${i + 1}] ${g}`).join("\n")}\n` : "他心里挂着的事：目前一件也不知道。\n"}${seg.people?.length ? `这段里出现的人（他的人物库里记着的）：${seg.people.join("；")}\n` : ""}${seg.declined?.length ? `这个聊天里你之前问过、他说了「不用」的：\n${seg.declined.map((d) => `  · ${d}`).join("\n")}\n` : ""}${seg.asked?.length ? `这几天你已经问过他的：\n${seg.asked.map((d) => `  · ${d}`).join("\n")}\n` : ""}${claimLines([...(seg.before ?? []), ...seg.points])}${seg.todos && seg.from.includes("会议") ? "\n★ 这是口头会议记录（不是微信文字）：请抽出明确工作安排或阶段性任务列入 todos。\n" : ""}${seg.grounding ?? ""}${seg.crossHints?.length ? formatCrossChatBlock(seg.crossHints) : ""}${seg.followups ?? ""}`;
  return [
    { role: "system", content: helpStaticSystem(!!seg.todos) },
    { role: "user", content: userContent },
  ];
}

export function helpPrompt(seg: { from: string; doing: string; points: readonly string[]; pointTimes?: readonly number[]; atMs?: number; todos?: boolean; before?: readonly string[]; people?: readonly string[]; followups?: string; crossHints?: readonly CrossChatTask[]; grounding?: string; declined?: readonly string[]; asked?: readonly string[]; ownerAliases?: readonly string[] }, goals: readonly string[]): string {
  const before = seg.before?.length ? `前面刚聊过（只当上下文，别从这几句里挑）：\n${seg.before.map((p) => `  ${p}`).join("\n")}\n新来的` : "你听到的";
  const times = seg.pointTimes && seg.pointTimes.length === seg.points.length ? seg.pointTimes : null;
  const showTimes = !!times && times.length > 1 && (appDayKey(Math.min(...times)) !== appDayKey(Math.max(...times)) ||
    Math.max(...times) - Math.min(...times) >= 2 * 3_600_000);
  return `你是主人的桌面伙伴，会用电脑帮他干活。刚才${seg.from.startsWith("手机") || seg.from.includes("随身听") ? "他随身的手机录到" : "他电脑里有"}一段「${seg.from}」${seg.doing ? `（在${seg.doing}）` : ""}，${before}要点：
${seg.points.map((p, i) => `· ${showTimes ? formatPointWithTime(p, times![i]) : p}`).join("\n")}
${saidWhenLine(times, seg.atMs)}${goals.length ? `他心里挂着的事（引用时写编号）：\n${goals.map((g, i) => `  [${i + 1}] ${g}`).join("\n")}\n` : "他心里挂着的事：目前一件也不知道。\n"}${seg.people?.length ? `这段里出现的人（他的人物库里记着的）：${seg.people.join("；")}\n` : ""}
群聊先按说话人、引用及问答关系分清并行话题。简短报时优先接回同一个人的邀约和主人追问，旁人图片或识图描述不能证明集合地点。缺少依据时不补活动、出行或硬截止。课堂上同一交付的步骤和展示要求合成一件，可选练习只作参考。
这里面有没有【他需要、你能先替他做掉】的一件小事？先回答三个问题，有一个答不上来就说没有：
① 谁需要？只认三种 ——
   "有人等他"：要点里有人明确【请他 / 叫他 / 问他】去查、去找、去交、去回（例：群里让他交上次的报销单）；
   "他自己要"：标「我（主人自己）」的那句里，他自己说了要去查 / 要去做；
   "挂着的事要用"：上面编号里的某一件，下一步真的缺这个。★ 严禁跨题拉郎配：原话或前文必须真实提到同一课程/项目/文档/主题，绝不能把聊游戏免费领取、旁人讨论无关名单或学号，凭「领/送/学号/资料」等泛词硬套到挂着的汇报或 PPT 上！
   旁边的人在讲、在介绍、提到了一个东西 —— 哪种都不算。
② 用在哪：查到 / 做完之后，他拿它去干什么（回复谁、填进哪份东西、决定哪件事）。说不出具体用处 = 没用。
③ 不做会怎样：他会被问住、交不上、定不下来？答案是「也没什么」→ 没有。
★ 看起来合理、正确、「可能用得上」的事最多，那正是要拦的。课上/聊天里顺嘴提到的概念 / 标准 / 规范，他本来就懂、要用时自己会查 —— 不算；但如果是明确布置/催交的【具体作业题 / 思考论述题 / 文献调研题】（带有具体题目、作答要点、文献/数据/框架要求，哪怕交在雨课堂等在线平台、没说交 Word/PPT），属于他确实要交付的活，应提议帮他查文献数据并搭框架起草初稿（how="deliver"）或先速查核心依据（how="quick"）。
能先做的只许是这几类：
${petCanList()}
${PET_CANNOT}
${OWN_WORK_NOTE}
★ 纯线下实物跑腿（去办公桌拿纸质件、盖章 / 用印 / 骑缝章、签字、贴到公示栏、放桌上、现场拍照反馈、寄取快递等）：桌宠没有这双手，绝不要硬凑「翻微信查在哪 / 整理说明 / 核对要求」当帮办，这类事一律只放进 todos 待办，ask 和 task 留空。
★ 纯注意事项、礼仪、纪律、操作须知和背景材料只留见闻，不提议帮办、也不生成待办。逐项判断是否有主人能独立完成、可验收的动作。规则附带具体任务时只抽任务，勿拆出规则。时间以各行原消息的日期为准。
★ 面向全员的具体安排和自愿招募要区分。主人适用的统一安排可进待办。未认领的招募或玩笑不输出待办；仅当招募与主人已有明确目标或他表示过的意愿相符，才在 ask 中提议帮他核对参与条件，说明依据；不要代报名。没有依据就不推荐。
★ 只是纯闲聊、无安排的娱乐吐槽、跟他没关系、或者拿不准他要不要 → ask/task 就说没有。宁可没有，别硬凑。
★ 有人请他做、他嘴上嫌麻烦、跟熟人开玩笑（如「不在」「转一份收费50」等打趣）或往后拖（嫌文件大、说懒得弄、说晚点 / 明天再说）—— 不算推掉，这正是你能先替他做掉的时候；只有他认真明说不做、让对方去找别人，才说没有。
★ 看得出这件事【已经办完了】→ 就说没有：对方说「搞定了」「收到了」「好了」「不用了」，或者他已经把东西发过去 / 交了。${seg.before?.length ? `
★ 只能从【新来的】要点里挑。前面已聊完的旧事不重抽；但如果前文还在商量/未定时间、新来的要点刚刚敲定了时间或主人应下（如前文约吃火锅，新来「明晚六点」「ok」），应结合前文主题列入 todos（quote 抄新来那句）。` : ""}${seg.declined?.length ? `
★ 这个聊天里你之前问过、他说了「不用」的（同一件事换个说法也别再问，就说没有）：
${seg.declined.map((d) => `  · ${d}`).join("\n")}` : ""}${seg.asked?.length ? `
★ 这几天你已经问过他的（他点了去办的、还挂着没答的都算；同一件事换个说法也别再问，就说没有）：
${seg.asked.map((d) => `  · ${d}`).join("\n")}` : ""}${!seg.todos ? claimLines([...(seg.before ?? []), ...seg.points]) : ""}

how：只是【上网查个事实 / 概念 / 标准条款 / 政策 / 数据】、查完几句话就说得清的 → "quick"（点头后直接搜一下说给他听，不出文档），q 写搜索词；
只是找文件 → "deliver"，task 写「找到后复制到工作目录，不用总结」，q 留空；
要从他的微信里找消息、要把几处合起来、要把对方发来的音视频 / 录音转成文字（桌宠自带本机转写工具）、或者别人要他交 / 要用一份材料 → "deliver"（交出一份文档 / 文字稿），q 留空。拿不准就 "quick"。

只输出 JSON：{"need":"有人等他 / 他自己要 / 挂着的事要用 三选一","goal":<挂着的事要用时写编号，否则 0>,"use":"<用在哪：他拿它去干什么，一句话>","ask":"<问他的那句，20字左右，以问号结尾>","task":"<他点头后你要做的事，一句话>","how":"quick或deliver","q":"<搜索词>","why":"<凭哪条要点，一句话>","quote":"<凭的那条要点原话，一字不改照抄；挂着的事要用时照抄触发它的那条要点>"}
没有就输出 {"ask":"","task":"","why":"","quote":""}${seg.todos ? `
另外，在同一个 JSON 里再加一项 "todos"：这段聊天里有没有【要他做 / 要他交 / 定了时间点】的事（比如「周三前交初稿」「@他 把提纲发我」「下周五做PPT」）？
最多 3 条，每条 {"actor":"owner（本人）或all（全员）或peer（别人自己）或subset（部分人）","reference":<只有注意事项且没有独立动作就填 true，其余 false>,"what":"<给待办用的短标题，带上是谁要的（用上面「这段里出现的人」里的名字）；聊天里真说了时间才写时间，没说就不写，别拿发消息的时间凑；后面又改了时间（往后推 / 提前）写改后的，20字左右>","quote":"<上面要点里的原话，一字不改照抄>","mine":true或false,"now":true或false,"done":true或false,"file":"<要他交出去的文件：PPT / Word / Excel / 代码 / 表格；不用交文件就空>","taken":"<这批里别人接下这件事的那句原话，一字不改；没人接就空>"}。
mine：点名叫他、或明显是他负责的、或者他在这批里接了（「我来」）为 true；对全群说的为 false。只是闲聊、别人自己的事、拿不准 → 不列。没有就 "todos":[]。
★ 别人说他【自己】的进度和打算不是他的事，不列（「我这边还差一点」「我晚点去弄」）；他自己那句里的「你」是对方（「那你周五讲」是对方周五讲），也不列；主人自己向身边人随口发问、打趣或调侃（即使省略主语「你」，如「周末打算睡到几点」「晚上打算吃啥」），既非他人托办也非本人承诺，一律不列。
★ 对方发来一个文件、让他处理一下（转一下、看一下、改一下、填一下），也算要他做的事，what 写清是哪个文件、要做成什么。看他怎么回的：
  · 嫌麻烦、开玩笑、往后拖（嫌文件大、说懒得弄、说晚点 / 明天再说）→ 原先对方托办的那件正事照样列，但绝不要把嘴上打趣、损友互坑/恶搞/反讽的玩笑话本身当成待办（例如帮熟人办事时顺口逗对方「我帮你跟老师说你要旷课了 / 帮你把号销了 / 转一份收费500」，这类坑人拆台的玩笑一律不列）；
  · 说了弄不了、不做、让对方去找别人 → 他推掉了，不列。
★ what 要让他【不看聊天也知道要做什么】：做什么 + 关于哪份东西 / 哪件事。别写「做第二部分」「按某某说的做」这种离开聊天就看不懂的。
★ 同一人紧接着连发的几条消息（如先发题目/要求、再单发一行「@他」、再发「交作业」/截止时间）属于同一件事：what 要结合题目和要求写完整，quote 优先照抄带核心内容的那一行。
★ 区分「牵线 / 转达人」与「真正需求方」：若对话里 A 只是帮第三人牵线、引荐或转达需求（如「我有个朋友要做个PPT，能帮忙吗」「帮我同学看一下简历」「XX那边要找人做…」），绝不要把 A 写成需求方（「A要：做PPT」），而应写清真正的需求方与牵线关系（如「帮朋友的朋友做PPT（A牵线）」「帮A的同学看简历」）。
★ 数字与报价口径严格保真：若原话提到具体金额、数量或计价单位，按原话准确写出（如口语「两百一」= 210元，不四舍五入），严禁把不同任务类型或不同计价单位的数字拼成一个区间。
★ 跨源消歧与名称补全：若原话没写清具体课程 / 项目 / 行程（如「下周开始汇报」「周六把 PPT 和讲稿发出去」「提前一小时出发」），可结合上方【挂着的事】与下方【跨渠道情境锚点】（含近期日程到期先后、近 48h 刚完成/修改的任务工作台交付物）补清具体名称；但严守优先级「当前对话显式指代 > 同期跨会话交叉印证 > 此刻日程/近期交付先验 > 历史旧印象」，线索冲突或拿不准时保留原意、绝不硬套。
★ 语音转写错字/拆字母纠偏：当来源是随身听/会议且原话存在明显 ASR 拆字母或同音错字（如「p p t」= PPT、「讲老发开」≈ 讲稿发过去/发出去）时，待办标题应整理成通顺自然的中文，绝不要把明显吞字乱码硬当成不存在的人名（如「发给老发开」）照抄进标题（人物库与上下文里没有此人时写成「发出去」即可）。
★ 严禁张冠李戴硬拼两件事：若同一段聊天里主人先顺口交代自己的既定去向/班次（如结合课表/近48h线索可见是某处的兼职/值班/报酬数字，而非房间号），下一句又提醒对方或聊到另一处可能要干的活，绝不要把两句不同主语/不同地点的事拼接成一条混合待办；只是提醒对方或谈论别人可能要做的事，不要列成主人的待办。
★ 不同人各自托办的同类差事必须独立抽出：若当前聊天对象亲自开口托办同类物件或跑腿（如甲之前托办了一份报销单/快递/签字，乙在当前聊天另说「帮我把桌子上报销单送了吧」），这是两件独立待办，绝不互相覆盖；主人回「拿到了，一会去送 / 刚拿到，稍后去交」属于刚拿到物件、核心交付动作尚未完成，仍必须列入 todos（mine=true, done=false, now=false）并在 what 里写明托办人。
★ 筹备动作与远期节点拆开：若同一段话同时包含【眼下要收尾的筹备 / 收集动作】（如收集成员学号/编号/信息整理进文档、统计名单、订票前收资料）与【明确远期日期 / 场次的正式节点】（如某日汇报、某日客户提案、某日出发），请拆成两条独立待办，避免远期节点拖死近期筹备的自动销账。
★ 认领 / 接龙：有人列了编号的几份活（①…②…③…），他只回了一个编号或「我来某某」→ 他领的是【那一项写的内容】，what 照那一项写
  （例：列的是「①写引言 ②画流程图和数据表」，他回「2」→ what 写「画流程图和数据表」，不是「做第2部分」）；quote 照抄列活的那句。
  编号是第几项，不等于第几部分 —— 那一项里写了几部分就写几部分。${claimLines([...(seg.before ?? []), ...seg.points])}
now：仅限【眼下当场碰头 / 随手递一下】（「楼下等我」「你来 512 吧」「现在下来拿一下」「顺路帮我带过去」），他正在聊天里跟人实时碰头 → true；
需要去办具体事务的线下跑腿（去拿纸质件、盖章 / 用印、签字、贴公示栏、交表、打印、现场拍照反馈、寄取快递等），哪怕对方希望尽快办，也是要记进待办的事 → false；要过一阵、改天、到某个时间点才办的 → false。
done：这批里已经看得出办完了 → true（代码会扔掉）：这批里他自己说了「已经交了 / 已经报上了 / 导入完毕 / 弄好了」，或者他把要交的文件发过去了且对方回了「收到 / 好的 / 谢谢 / 🙆」—— 那件就不是待办了（别人催的截止日期还在后面也一样）；另外回忆或交代**过去已经做过的事**（例如回答对方问的「昨晚 / 昨天 / 之前做啥了」），那是过去已发生的，不是待办，也标 done=true 或不列；没说办完 → false。
★ 取消 / 停办 / 暂停通知不是新待办：若消息只是通知某活动 / 会议 / 课程 / 仪式取消、停开、暂停且待后续通知（没有明确给出新的替代行动或新时间安排），绝不要列入 todos（已有旧待办的由随访环节自动标 cancelled）。但如果是要求主人主动去取消某预约/退订/退票，则仍算待办。
标「我（主人自己）」的是他自己发的：他自己约好的时间、自己答应要做的、或亲口说到自己接下来要做的分工/DDL（「我周六上午去取」「明天我把表发群里」「我负责找那部分数据，两周截止」）也算，mine=true；但他随口自问、焦虑感叹或估量工期的反问句（如「一周能做完吗」「这怎么调」），既非承诺也非他人托办，不列；
★ 逐项定位行动人。转发记录里的发言人按内层署名判断，转发本身不能算认领。多人约时间时，每个人陈述的时间冲突、个人去向和忙到几点都是此人的背景，不列入主人的 todos。主人在群里接过话不代表接下别人的事。各单位产生少数代表时，须有主人被选中、被指派或认领的原话。全员必须执行的一次具体行动要列出，以引用块外最新有效的安排为准。
★ 同一句里有不同目标、时间或分别能完成的行动就拆开，各自引用对应片段。条件句里的完成词只说明先后顺序，不能据此把后续行动或整组事项标成 done。
★ 群内协作改期 / 敲定时间：若前文或本批里主人已明确参与某项多人协作事务（如表明自己在场、算上自己或正在商量人手与分工），随后队友在本批里敲定或改期了具体时间（如改到中午某点 / 下午某点），请按 mine=true 抽出，且 what 必须写清具体动作与改后的时间（如「中午12点一起搬东西」），不要漏抽也不要只写笼统去向。
what 里写清去哪 / 做什么（看前面的上下文补），补不出来就照原话。${seg.from.includes("会议") ? `
★ 这是口头会议记录（不是微信文字）：会上布置活往往不直呼姓名、也没有具体到几点的截止时间；只要出现明确的工作安排或阶段性任务（如找文献资料、提取数据、整理表格/文档、搭模型、做某项分析）或分工，即使口语零碎或有转写错字/拆字母（如 b i a = BIA、d d l = DDL），也请抽出列入 todos（主人认领或明确派给主人的 mine=true，布置给参会团队共同推进的 mine=false；明确只派给别人的活不列）。` : ""}` : ""}${seg.grounding ?? ""}${seg.crossHints?.length ? formatCrossChatBlock(seg.crossHints) : ""}${seg.followups ?? ""}`;
}

const POINTS_CLOSURE_CUE = /搞定了|弄好了|做好了|完成了|已经交了|已经发了|收到了|不用了|先不用|取消了|算了不/;
const POINTS_CONTINUATION_CUE = /得给我|前给我|前发我|前交|前要|截止|来不及|要汇报|得汇报|好的.*(?:师兄|师姐|老师|组长|学长|学姐)|我来(?:做|弄|改|查|整理|试)|收到我来|没问题我/;

export function isActiveBeforeContinuation(
  points: readonly string[],
  before: readonly string[] | undefined,
  quote: string,
  updatedActiveTodo = false,
): boolean {
  if (!before?.length || quote.length < 2) return false;
  const flatPoints = points.join("\n").replace(/\s+/g, "");
  if (POINTS_CLOSURE_CUE.test(flatPoints)) return false;
  const flatBefore = before.join("\n").replace(/\s+/g, "");
  if (!flatBefore.includes(quote)) return false;
  return updatedActiveTodo || POINTS_CONTINUATION_CUE.test(flatPoints);
}

export function chatOfferBlocked(
  seg: { from: string; points: readonly string[]; before?: readonly string[]; atMs?: number },
  raw: string,
  now: number,
  opts?: { updatedActiveTodo?: boolean },
): string {
  if (isSelfTransferSource(seg.from)) return "文件传输助手是他自己倒文件，没人要他做什么";
  if (seg.atMs && now - seg.atMs > EVENT_OFFER_TTL_MS) return "这批消息已经过去半天多了，多半早办了";
  if (!seg.before?.length) return "";
  let quote = "";
  try { quote = String((JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { quote?: unknown }).quote ?? "").replace(/\s+/g, ""); } catch {  }
  if (quote.length < 2) return "凭的不是新来的那几句（前文里的事、或者对不上原话）";
  if (seg.points.join("\n").replace(/\s+/g, "").includes(quote) || findQuoteLineIndex(seg.points, quote) >= 0) return "";
  if (isActiveBeforeContinuation(seg.points, seg.before, quote, opts?.updatedActiveTodo)) return "";
  return "凭的不是新来的那几句（前文里的事、或者对不上原话）";
}

const NOTICE_SHAPE = /大家|各位|全体|所有人|同学|麻烦|务必|记得|截止|报名|通知|活动时间|时间[:：]|地点/;
const LOOKING_FOR_SOMEONE = /谁有空|谁来|谁能|谁可以|谁方便|谁有时间|有没有人|有人(能|可以|愿意)|哪位/;
const GROUP_AT_ALL_RE = /^(?:所有人|全体成员|全体|大家|各位)$/;
const INSTRUCTIONAL_AT_PREFIX_RE = /(?:可以在?群里|在群里|直接|随时|可以|或者|去群里|请向|群里)\s*$/;
const COLLECTIVE_ROLE_AT_RE = /^(?:[\u4e00-\u9fffA-Za-z]{1,6}(?:组|小组|团队|部门|班)(?:的?(?:同学|同事|老师|成员|小伙伴))?|(?:相关|对应|各组|各班)?(?:负责人|组长|班长|管理员|助教|老师|同学)(?:$|找|问|要|说|聊|联系|对接|沟通|确认|发|给|补|查))/;
export function explicitAtOtherInGroup(from: string, text: string, aliases: readonly string[]): boolean {
  if (!isGroupChatSource(from)) return false;
  const raw = String(text ?? "");
  const mentions: string[] = [];
  for (const m of raw.matchAll(/@([^\s@，,。：:；;！!？?、]{1,16})/g)) {
    const token = m[1].trim();
    if (!token) continue;
    const idx = m.index ?? 0;
    const before = raw.slice(Math.max(0, idx - 8), idx);
    if (INSTRUCTIONAL_AT_PREFIX_RE.test(before) && COLLECTIVE_ROLE_AT_RE.test(token)) continue;
    if (/^[\u4e00-\u9fffA-Za-z]{1,6}(?:组的|小组的|团队的|部门的)(?:同学|同事|老师|成员|小伙伴)/.test(token)) continue;
    mentions.push(token);
  }
  if (!mentions.length) return false;
  if (mentions.some((m) => GROUP_AT_ALL_RE.test(m))) return false;
  const normAliases = aliases.map((a) => a.trim().toLowerCase()).filter((a) => a.length >= 2);
  if (normAliases.length && mentions.some((m) => {
    const ml = m.toLowerCase();
    return normAliases.some((a) => ml === a || ml.includes(a) || a.includes(ml));
  })) return false;
  return true;
}

export function notForOwner(from: string, quote: string): string {
  if (isDmChatSource(from)) return "私聊里不是他的事";
  if (isGroupChatSource(from) && LOOKING_FOR_SOMEONE.test(quote)) return "群里在找人接，没叫他";
  if (isGroupChatSource(from) && !NOTICE_SHAPE.test(quote)) return "群里这句不像在对大家说";
  return "";
}

const TAKEN_SHAPE = /我|好了|完了|发了|加了|做了|搞定/;
export function otherTookIt(from: string, points: readonly string[], quote: string): string {
  if (!isGroupChatSource(from)) return "";
  const q = quote.replace(/\s+/g, "");
  if (q.length < 2) return "";
  const line = points.find((p) => p.replace(/\s+/g, "").includes(q)) ?? "";
  return line && !SELF_LINE.test(line.trim()) && TAKEN_SHAPE.test(line) ? line : "";
}

const CANCEL_NOTICE_CUE = /(?:(?:先|已|暂时|暂|本次|今天|今日|明天|明日|本周|下周|原定|这周).{0,10}(?:取消|停办|停开|停课|暂停|作废|不再举行|不用去了|不用来了|不开了))|(?:(?:取消|停办|停开|停课|暂停|作废)(?:了|一次)?[，,。！!～~\s]*(?:具体|后续|另行|重新|大家|请|再|暂不))|(?:(?:仪式|活动|会议|例会|课程|讲座|比赛|排练|集合|答疑|考试|安排|日程|演出|团建|体检|班会).{0,14}(?:取消|停办|停开|停课|暂停|作废|不开了|不用去))/;
const CANCEL_REPLACEMENT_ACTION = /(?:改为|改成|改到|改在|调整为|改期到|改期至|顺延至|顺延到|推迟到|推迟至|延后到|延后至|另行安排在|换到|改由)|(?:请大家|请各位|请于|麻烦大家|大家记得).{0,10}(?:到|去|交|填|发|签|参加|集合|提交|打卡|上传|核对|准备)|(?:重新|另行)(?:提交|填写|报名|上交|预约|打卡)/;
const CANCEL_IMPERATIVE_TASK = /(?:记得|帮我|帮忙|麻烦|需要|得去|要去|先去|赶紧|顺便|联系|打电话|发消息|请把|把.{1,14})(?:去)?(?:取消|退订|退票|撤销|作废)/;
const CANCEL_WHAT_ONLY = /(?:取消|停办|停开|停课|暂停|作废)(?:了|通知)?$/;

export function isCancelledNoticeTodo(what: string, quote: string): boolean {
  const q = quote.replace(/\s+/g, "");
  const w = what.replace(/\s+/g, "");
  const combined = `${w}\n${q}`;
  if (!CANCEL_NOTICE_CUE.test(combined) && !(CANCEL_WHAT_ONLY.test(w) && /(?:取消|停办|停开|停课|暂停|作废)/.test(q))) return false;
  if (CANCEL_IMPERATIVE_TASK.test(q) || CANCEL_IMPERATIVE_TASK.test(w)) return false;
  if (CANCEL_REPLACEMENT_ACTION.test(q) || CANCEL_REPLACEMENT_ACTION.test(w)) return false;
  return true;
}

export interface ChatTodoPick { attendance?: AttendancePick; what: string; quote: string; mine: boolean;  details?: string;  file?: string;  claimed?: boolean;  when?: string }
const OWNER_DECLINE_RE = /(?:我不去|我去不了|我没空|我来不了|我参加不了|算了我不|我不参与|我就不去了|我不在)/;
const OWNER_CHITCHAT_ONLY_RE = /^(?:哈哈+|ok|好的|收到|嗯+|哦+|好吧|牛逼|666|\?\?+|\[表情\]|\[图片\])$/i;
export function ownerParticipatedInGroupThread(points: readonly string[], before: readonly string[] = []): boolean {
  const recent = [...before.slice(-8), ...points];
  let participated = false;
  for (const rawLine of recent) {
    const line = rawLine.trim();
    if (!SELF_LINE.test(line)) continue;
    if (forwardedChat(line)) continue;
    const body = currentReply(line).replace(SELF_LINE, "").replace(/^[：:]/, "").trim();
    if (!body || OWNER_CHITCHAT_ONLY_RE.test(body)) continue;
    if (OWNER_DECLINE_RE.test(body)) {
      participated = false;
      continue;
    }
    participated = true;
  }
  return participated;
}

export function parseChatTodos(
  raw: string,
  points: readonly string[],
  skipped?: { now: number; done?: number; other?: number; taken?: number; immediateItems?: ChatTodoPick[] },
  from = "",
  heard: { aliases: readonly string[]; inClass: boolean; before?: readonly string[] } = { aliases: [], inClass: false },
): ChatTodoPick[] {
  let j: { todos?: unknown };
  try { j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { todos?: unknown }; } catch { return []; }
  if (!Array.isArray(j.todos)) return [];
  const hay = points.join("\n").replace(/\s+/g, "");
  const out: ChatTodoPick[] = [];
  for (const t of j.todos.slice(0, 3)) {
    if (!t || typeof t !== "object") continue;
    const o = t as Record<string, unknown>;
    const what = String(o.what ?? "").trim().slice(0, 40);
    const quote = currentReply(String(o.quote ?? "")).trim().slice(0, 200);
    const flatQuote = quote.replace(/\s+/g, "");
    const index = findQuoteLineIndex(points, flatQuote);
    const burst = index >= 0 ? sameSpeakerBurst(points, index) : null;
    const burstFlat = burst ? burst.joined.replace(/\s+/g, "") : "";
    const quoteOk = quote.length >= 4
      ? (hay.includes(flatQuote) || (index >= 0 && burstFlat.includes(flatQuote)))
      : (quote.length >= 2 && index >= 0 && !!burst && burst.bodies.length >= 2 && burstFlat.length >= 8 && burst.bodies.some((b) => b.replace(/\s+/g, "") === flatQuote));
    if (!what || !quoteOk) continue;
    if (o.reference === true || o.kind === "reference") continue;
    const isNowImmediate = o.now === true && !isSubstantiveOfflineErrand(what, quote);
    if (o.done === true) { if (skipped) skipped.done = (skipped.done ?? 0) + 1; continue; }
    if (isCancelledNoticeTodo(what, quote)) { if (skipped) skipped.done = (skipped.done ?? 0) + 1; continue; }
    if (index < 0 && points.some(p => currentReply(p) !== p && p.replace(/\s+/g, "").includes(flatQuote))) continue;
    const line = points[index] ?? "";
    const own = SELF_LINE.test(line.trim()) && !forwardedChat(line);
    const group = !own && isGroupChatSource(from);
    const claimed = !own && (group ? claimedInThread(points, index, what) : points.slice(index + 1).some(ownLineClaims));
    if (explicitlyJoking(currentReply(line)) || prankBanterTodo(currentReply(line)) || prankBanterTodo(what)) continue;
    if (unclaimedInvitation(currentReply(line))) {
      const replies = points.slice(points.indexOf(line) + 1, points.indexOf(line) + 4);
      if (!replies.some((s, i) => ownLineClaims(s) && (sharesWords(s, what) || i === 0))) continue;
    }
    if (!claimed && otherTookIt(from, points, String(o.taken ?? ""))) { if (skipped) skipped.taken = (skipped.taken ?? 0) + 1; continue; }
    const isAmbientMic = /^(?:手机随身听|电脑麦克风|手表麦克风|随身麦克风|随身实时麦)$/.test(from);
    if (isAmbientMic && !own && !claimed && !heardInOwnerDialogue(line, points, heard.before ?? [], heard.aliases, heard.inClass)) { if (skipped) skipped.other = (skipped.other ?? 0) + 1; continue; }
    const prior = heard.before?.slice(-8) ?? [];
    const context = group && !claimed && index >= 0
      ? groupContext([...prior, ...points], prior.length + index, what, heard.aliases, o.actor, quote) : null;
    if (context?.exclude) { if (skipped) skipped.other = (skipped.other ?? 0) + 1; continue; }
    const groupJoined = !!context?.joined && ownerParticipatedInGroupThread(points.slice(0, index), prior);
    const burstText = burst && burst.bodies.length > 1 ? burst.joined : quote;
    const burstNamedOwner = !own && !!burst && heard.aliases.some((a) => a.length >= 2 && burstFlat.includes(a));
    if (!own && !claimed && !burstNamedOwner && !groupJoined && explicitAtOtherInGroup(from, burstText, heard.aliases)) {
      if (skipped) skipped.other = (skipped.other ?? 0) + 1;
      continue;
    }
    if (wrongRosterSlotForOwner(what, burstText, heard.aliases)) {
      if (skipped) skipped.other = (skipped.other ?? 0) + 1;
      continue;
    }
    if (own ? ownLineAboutOther(line.trim()) || ownLineNotTodo(line.trim()) : !claimed && o.mine !== true && !burstNamedOwner && !groupJoined && !!notForOwner(from, burstText)) { if (skipped) skipped.other = (skipped.other ?? 0) + 1; continue; }
    const file = String(o.file ?? "").replace(/\s+/g, "").slice(0, 20);
    const pick: ChatTodoPick = { what, quote, mine: o.mine === true || claimed || groupJoined || burstNamedOwner, ...(claimed ? { claimed } : {}), ...(file && !/^(无|没有|不用|空)$/.test(file) ? { file } : {}) };
    if (isNowImmediate) {
      if (skipped) {
        skipped.now++;
        skipped.immediateItems?.push(pick);
      }
      continue;
    }
    out.push(pick);
  }
  return out;
}

export function supplementAttendance(picks: ChatTodoPick[], points: readonly string[], times: readonly number[] | undefined,
  said: number, now: number, immediate: ChatTodoPick[] = []): ChatTodoPick[] {
  const result = [...picks];
  for (const { pick: a, withdrawn } of groupAttendance(points, times, said, now)) {
    const matches = (p: ChatTodoPick) => {
      if (p.file || p.attendance) return false;
      const q = p.quote.replace(/\s+/g, ""), source = a.quote.replace(/\s+/g, "");
      return (source.includes(q) || q.includes(source)) && (p.what.includes(a.what.slice(2)) || /到场|参加|出席|集合|签到/.test(p.what));
    };
    for (const list of [result, immediate]) {
      for (let i = list.length - 1; i >= 0; i--) if (matches(list[i])) list.splice(i, 1);
    }
    if (!withdrawn && !result.some(p => p.what === a.what && p.attendance?.dueAt === a.dueAt)) {
      result.push({ what: a.what, quote: a.quote, mine: false, attendance: a });
    }
  }
  return result;
}

export type AskKind = "help" | "todo";
export interface AskRef { eventId?: string; source?: string }
type OnNewAsk = (text: string, kind: AskKind, ref?: AskRef) => void;
export function offerMeta(raw: string): { why: string; weight: number; quick: string } {
  try {
    const j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { why?: unknown; weight?: unknown; how?: unknown; q?: unknown };
    const w = Math.round(Number(j.weight));
    const q = String(j.q ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    return {
      why: String(j.why ?? "").trim().slice(0, 80),
      weight: w >= 1 && w <= 3 ? w : 2,
      quick: j.how === "quick" && q.length >= 2 ? q : "",
    };
  } catch { return { why: "", weight: 2, quick: "" }; }
}

let onNewAsk: OnNewAsk | null = null;
export function setOnNewAsk(fn: OnNewAsk | null): void {
  onNewAsk = fn;
  if (fn) {
    ensureRetriesLoaded();
    if (pendingHelpRetries.length) {
      ensureRetryTimer();
      setTimeout(() => { void flushPendingHelpRetries(); }, 10_000).unref?.();
    }
  }
}
export function notifyNewAsk(text: string, kind: AskKind, ref?: AskRef): void { try { onNewAsk?.(text, kind, ref); } catch {  } }

const file = () => dataPath("event-offers.json");
let cache: OfferFile | null = null;
let persist = true;

type HelpSegInput = {
  groupId: string; from: string; doing: string; points: readonly string[]; pointTimes?: readonly number[];
  todos?: boolean; atMs?: number; before?: readonly string[]; beforeTimes?: readonly number[]; inClass?: boolean; present?: readonly string[];
};
interface PendingHelpRetry {
  seg: HelpSegInput;
  goals: string[];
  enqueuedAt: number;
  attempts: number;
  nextAt: number;
}
interface InflightHelpEntry {
  seg: HelpSegInput;
  goals: string[];
  startedAt: number;
}
const RETRY_QUEUE_MAX = 40;
const RETRY_TTL_MS = 36 * 3600_000;
const RETRY_MAX_ATTEMPTS = 24;
const retryFile = () => dataPath("pending-help-retries.json");
let inflightFileOverride: string | null = null;
const inflightFile = () => inflightFileOverride ?? dataPath("pending-help-inflight.json");
const pendingHelpRetries: PendingHelpRetry[] = [];
const inflightHelpMap = new Map<string, InflightHelpEntry>();
let retriesLoaded = false;
let retryDraining = false;

export function _setInflightFileForTest(p: string | null): void {
  inflightFileOverride = p;
  inflightHelpMap.clear();
}

function saveInflightWal(): void {
  if (!persist && !inflightFileOverride) return;
  try {
    const f = inflightFile();
    const list = [...inflightHelpMap.values()].slice(-RETRY_QUEUE_MAX);
    if (!list.length) {
      try { fs.rmSync(f, { force: true }); } catch {  }
      return;
    }
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = `${f}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), "utf8");
    fs.renameSync(tmp, f);
  } catch (e) {
    console.warn("[新待办·在途WAL] 写盘失败：", e instanceof Error ? e.message : e);
  }
}

export function beginInflightHelpWal(seg: HelpSegInput, goals: readonly string[], now = Date.now()): void {
  if (!seg.todos || (!persist && !inflightFileOverride)) return;
  inflightHelpMap.set(seg.groupId, {
    seg: {
      ...seg,
      points: [...seg.points],
      ...(seg.pointTimes ? { pointTimes: [...seg.pointTimes] } : {}),
      ...(seg.before ? { before: [...seg.before] } : {}),
      ...(seg.beforeTimes ? { beforeTimes: [...seg.beforeTimes] } : {}),
      ...(seg.present ? { present: [...seg.present] } : {}),
    },
    goals: [...goals],
    startedAt: now,
  });
  saveInflightWal();
}

export function finishInflightHelpWal(groupId: string): void {
  if (!inflightHelpMap.delete(groupId)) return;
  saveInflightWal();
}

export function recoverInflightHelpWal(now = Date.now()): number {
  if (!persist && !inflightFileOverride) return 0;
  const f = inflightFile();
  let recovered = 0;
  try {
    const raw = JSON.parse(fs.readFileSync(f, "utf8")) as InflightHelpEntry[];
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (!item?.seg?.groupId || !Array.isArray(item.seg.points) || !item.seg.points.length) continue;
        if (now - (item.startedAt || 0) > RETRY_TTL_MS) continue;
        if (pendingHelpRetries.some((x) => x.seg.groupId === item.seg.groupId)) continue;
        pendingHelpRetries.push({
          seg: item.seg,
          goals: Array.isArray(item.goals) ? item.goals : [],
          enqueuedAt: item.startedAt || now,
          attempts: 1,
          nextAt: now + 8_000,
        });
        recovered++;
      }
    }
    try { fs.rmSync(f, { force: true }); } catch {  }
    if (recovered > 0) {
      saveRetries();
      console.log(`[新待办·重启续抽] 恢复上次重启中断的 ${recovered} 条在途批次，稍后自动补抽`);
    }
  } catch {  }
  return recovered;
}

function ensureRetriesLoaded(): void {
  if (retriesLoaded || (!persist && !inflightFileOverride)) return;
  retriesLoaded = true;
  try {
    const raw = JSON.parse(fs.readFileSync(retryFile(), "utf8")) as PendingHelpRetry[];
    if (Array.isArray(raw)) {
      const now = Date.now();
      for (const item of raw) {
        if (item?.seg?.groupId && Array.isArray(item.seg.points) && now - (item.enqueuedAt || 0) <= RETRY_TTL_MS) {
          if (!pendingHelpRetries.some((x) => x.seg.groupId === item.seg.groupId)) {
            pendingHelpRetries.push(item);
          }
        }
      }
      if (pendingHelpRetries.length) {
        console.log(`[新待办·补抽队列] 启动恢复 ${pendingHelpRetries.length} 条待补抽批次`);
      }
    }
  } catch {  }
  recoverInflightHelpWal();
}

function saveRetries(): void {
  if (!persist) return;
  try {
    const f = retryFile();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = `${f}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(pendingHelpRetries.slice(-RETRY_QUEUE_MAX), null, 2), "utf8");
    fs.renameSync(tmp, f);
  } catch (e) {
    console.warn("[新待办·补抽队列] 写盘失败：", e instanceof Error ? e.message : e);
  }
}

export function isTransientHelpError(err: unknown): boolean {
  const msg = String(err instanceof Error ? err.message : err ?? "").toLowerCase();
  const name = err instanceof Error ? err.name.toLowerCase() : "";
  return /401|402|403|unauthorized|invalid api key|insufficient balance|408|429|rate limit|50[0234]|529|overloaded|timeout|timed out|fetch failed|connection error|apiconnectionerror|econnreset|econnrefused|econnaborted|etimedout|enotfound|eai_again|socket|network|aborted|temporarily unavailable|预算护栏|暂停非交互|budget/.test(`${name} ${msg}`);
}

const inflightRetryMeta = new Map<string, { attempts: number; enqueuedAt: number }>();

export function pendingHelpRetryCount(): number { ensureRetriesLoaded(); return pendingHelpRetries.length; }
export function _clearPendingHelpRetriesForTest(): void { pendingHelpRetries.length = 0; inflightRetryMeta.clear(); retriesLoaded = true; retryDraining = false; }

export function enqueueHelpRetry(seg: HelpSegInput, goals: readonly string[], now: number, minDelayMs?: number): number {
  ensureRetriesLoaded();
  const existing = pendingHelpRetries.find((x) => x.seg.groupId === seg.groupId);
  if (existing) {
    existing.attempts += 1;
    if (existing.attempts >= RETRY_MAX_ATTEMPTS) {
      const idx = pendingHelpRetries.indexOf(existing);
      if (idx >= 0) pendingHelpRetries.splice(idx, 1);
      saveRetries();
      return pendingHelpRetries.length;
    }
    const backoffMs = Math.max(minDelayMs ?? 0, Math.min(15 * 60_000, 60_000 * Math.pow(2, Math.min(4, existing.attempts - 1))));
    existing.nextAt = now + backoffMs;
    saveRetries();
    return pendingHelpRetries.length;
  }
  const prevMeta = inflightRetryMeta.get(seg.groupId);
  const attempts = prevMeta ? prevMeta.attempts + 1 : 1;
  const enqueuedAt = prevMeta ? prevMeta.enqueuedAt : now;
  if (attempts >= RETRY_MAX_ATTEMPTS || now - enqueuedAt > RETRY_TTL_MS) {
    saveRetries();
    return pendingHelpRetries.length;
  }
  const backoffMs = Math.max(minDelayMs ?? 0, Math.min(15 * 60_000, 60_000 * Math.pow(2, Math.min(4, attempts - 1))));
  while (pendingHelpRetries.length >= RETRY_QUEUE_MAX) pendingHelpRetries.shift();
  pendingHelpRetries.push({
    seg: {
      ...seg,
      points: [...seg.points],
      ...(seg.pointTimes ? { pointTimes: [...seg.pointTimes] } : {}),
      ...(seg.before ? { before: [...seg.before] } : {}),
      ...(seg.beforeTimes ? { beforeTimes: [...seg.beforeTimes] } : {}),
      ...(seg.present ? { present: [...seg.present] } : {}),
    },
    goals: [...goals],
    enqueuedAt,
    attempts,
    nextAt: now + Math.max(60_000, backoffMs),
  });
  saveRetries();
  return pendingHelpRetries.length;
}

export async function flushPendingHelpRetries(
  now = Date.now(),
  runner: (seg: HelpSegInput, goals: readonly string[], now: number) => Promise<EventOffer | null> = considerHelpFrom,
): Promise<number> {
  ensureRetriesLoaded();
  if (retryDraining || !pendingHelpRetries.length || privacyOn()) return 0;
  retryDraining = true;
  let ran = 0;
  try {
    let changed = false;
    for (let i = pendingHelpRetries.length - 1; i >= 0; i--) {
      if (now - pendingHelpRetries[i].enqueuedAt > RETRY_TTL_MS) { pendingHelpRetries.splice(i, 1); changed = true; }
    }
    const due = pendingHelpRetries.filter((x) => x.nextAt <= now).slice(0, 2);
    for (const entry of due) {
      const idx = pendingHelpRetries.indexOf(entry);
      if (idx >= 0) { pendingHelpRetries.splice(idx, 1); changed = true; }
      ran++;
      const prevLen = pendingHelpRetries.length;
      inflightRetryMeta.set(entry.seg.groupId, { attempts: entry.attempts, enqueuedAt: entry.enqueuedAt });
      try {
        await runner(entry.seg, entry.goals, now);
      } finally {
        inflightRetryMeta.delete(entry.seg.groupId);
      }
      if (pendingHelpRetries.length > prevLen) break;
    }
    if (changed) saveRetries();
  } finally {
    retryDraining = false;
  }
  return ran;
}

let retryTimerStarted = false;
function ensureRetryTimer(): void {
  if (retryTimerStarted) return;
  retryTimerStarted = true;
  setInterval(() => { void flushPendingHelpRetries(); }, 60_000).unref?.();
}

function load(): OfferFile {
  if (cache) return cache;
  try {
    const j = JSON.parse(fs.readFileSync(file(), "utf8")) as OfferFile;
    cache = { items: Array.isArray(j.items) ? j.items : [], lastOfferAt: Number(j.lastOfferAt) || 0 };
  } catch { cache = { items: [], lastOfferAt: 0 }; }
  return cache;
}
function save(): void {
  if (!persist || !cache) return;
  try { fs.writeFileSync(`${file()}.tmp`, JSON.stringify(cache, null, 1), "utf8"); fs.renameSync(`${file()}.tmp`, file()); }
  catch (e) { console.warn("[提议·事情里来的] 没存成（不影响别的）：", e instanceof Error ? e.message : e); }
}

const AMBIENT_MIC_SOURCE_RE = /^(?:手机随身听|电脑麦克风|手表麦克风|随身麦克风|随身实时麦)$/;

function stripSpeakerPrefix(line: string): string {
  return String(line || "")
    .replace(/^(?:我[（(]主人自己[）)]|我|主人|用户|本人|旁人[^：:]*|旁边[^：:]*)[:：]\s*/, "")
    .trim();
}

function normEchoText(text: string): string {
  return stripSpeakerPrefix(text).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

export function filterAmbientPetDialogueEchoes(
  points: readonly string[],
  petLines: readonly { atMs: number; text: string }[],
  atMs: number,
  windowMs = 3 * 60_000,
): string[] {
  if (!points.length || !petLines.length) return [...points];
  const recent = petLines
    .filter((p) => Math.abs(atMs - p.atMs) <= windowMs)
    .map((p) => ({ raw: p.text, norm: normEchoText(p.text) }))
    .filter((p) => p.norm.length >= 4);
  if (!recent.length) return [...points];
  return points.filter((line) => {
    const clean = normEchoText(line);
    if (clean.length < 4) return true;
    for (const p of recent) {
      if (clean === p.norm) return false;
      if (clean.length >= 6 && p.norm.length >= 6 && (clean.includes(p.norm) || p.norm.includes(clean))) return false;
      if (overlap(stripSpeakerPrefix(line), p.raw) >= 0.45) return false;
    }
    return true;
  });
}

const HELP_GOAL_STOP = new Set([
  "今天", "明天", "昨天", "现在", "刚才", "以后", "最近", "这个", "那个", "一个", "一下", "我们", "大家", "你们", "他们", "可以", "需要", "完成", "准备", "一下儿", "已经", "没有", "还是", "或者", "相关", "进行", "工作", "时间", "本人", "负责", "汇报", "讲稿", "文档", "作业", "小组", "同学", "老师", "截止", "部分", "内容",
]);
const HELP_GOAL_ASCII_STOP = new Set([
  "ppt", "pptx", "doc", "docx", "pdf", "xls", "xlsx", "csv", "txt", "mp4", "mp3", "m4a", "wav", "png", "jpg", "jpeg", "webp", "zip", "rar", "http", "https", "www", "com", "url",
]);
const NON_WORK_HELP_SOURCE_RE = /^(?:视频|音乐|游戏|直播)|文件传输助手/;

function helpGoalTokens(s: string): Set<string> {
  const out = new Set<string>();
  const raw = String(s || "").toLowerCase();
  for (const m of raw.matchAll(/[\u4e00-\u9fff]+|[a-z0-9]+/g)) {
    const seg = m[0];
    if (/^[a-z0-9]+$/.test(seg)) {
      if (seg.length >= 2 && !HELP_GOAL_ASCII_STOP.has(seg)) out.add(seg);
    } else if (seg.length >= 2) {
      for (let i = 0; i + 1 < seg.length; i++) {
        const g = seg.slice(i, i + 2);
        if (!HELP_GOAL_STOP.has(g)) out.add(g);
      }
    }
  }
  return out;
}

export function filterRelevantGoalsForHelp(
  seg: { from?: string; points: readonly string[]; before?: readonly string[] },
  goals: readonly string[],
): string[] {
  if (!goals.length) return [];
  if (NON_WORK_HELP_SOURCE_RE.test(String(seg.from ?? "").trim())) return [];
  const segTokens = helpGoalTokens(`${seg.from ?? ""} ${(seg.before ?? []).join(" ")} ${seg.points.join(" ")}`);
  if (!segTokens.size) return [];
  return goals.filter((g) => {
    const gTokens = helpGoalTokens(g);
    let hit = 0;
    for (const t of gTokens) {
      if (!segTokens.has(t)) continue;
      if (/^[a-z0-9]{3,}$/.test(t)) return true;
      hit++;
      if (hit >= 2) return true;
    }
    return false;
  });
}

let todoOfferCommitTail: Promise<void> = Promise.resolve();
export async function withTodoOfferCommitLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = todoOfferCommitTail;
  let release!: () => void;
  todoOfferCommitTail = new Promise<void>((resolve) => { release = resolve; });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

export async function considerHelpFrom(
  seg: { groupId: string; from: string; doing: string; points: readonly string[]; pointTimes?: readonly number[]; todos?: boolean; atMs?: number; before?: readonly string[]; beforeTimes?: readonly number[];  inClass?: boolean;  present?: readonly string[] },
  goals: readonly string[] = [],
  now = Date.now(),
): Promise<EventOffer | null> {
  if (!eventOfferOn() || privacyOn() || !seg.points.length) return null;
  if (AMBIENT_MIC_SOURCE_RE.test(seg.from || "")) {
    try {
      const { recentPetLines } = await import("../phone/mic");
      const segAt = seg.atMs ?? (seg.pointTimes?.length ? Math.max(...seg.pointTimes) : now);
      const kept = filterAmbientPetDialogueEchoes(seg.points, recentPetLines(segAt - 3 * 60_000), segAt);
      if (kept.length !== seg.points.length) {
        console.log(`[提议·事情里来的] 剔除「${seg.from}」里 ${seg.points.length - kept.length} 条与电脑桌宠直说重复的回声`);
        if (!kept.length) return null;
        seg = { ...seg, points: kept };
      }
    } catch {  }
  }
  const gid = parseChatGroupId(seg.groupId);
  const wxGroup = gid?.platform === "wechat" && isGroupChatSource(seg.from) ? gid.conversationId : undefined;
  const convId = gid?.platform === "wechat" ? gid.conversationId : undefined;
  if (seg.todos && seg.from && needsExtendedThreadContext(seg.points)) {
    try {
      const first = seg.pointTimes?.length ? Math.min(...seg.pointTimes) : seg.atMs ?? now;
      const sameDayStart = Math.max(appStartOfDay(first), first - 6 * 3600_000);
      let history = chatEvidence(chatLabelOf(seg.from), sameDayStart, first, 260, convId);
      const hasTopicAnchor = history.some((r) => isSchedulingAnchor(r.text) && /发来文件|排练|合唱|约|开黑|五排|聚餐|吃饭|开会|汇报|打球|爬山|电影|ktv/i.test(r.text));
      if (history.length < 12 || !hasTopicAnchor) {
        const weekHistory = chatEvidence(chatLabelOf(seg.from), first - 7 * 86_400_000, first, 260, convId);
        if (weekHistory.length > history.length) history = weekHistory;
      }
      if (history.length) {
        const picked = threadBeforeWithTimes(history, seg.points);
        seg = { ...seg, before: picked.lines, beforeTimes: picked.times };
      }
    } catch {  }
  }
  let walActive = false;
  try {
    let people: string[] = [];
    try {
      const sid = gid?.platform === "wechat" ? gid.conversationId : "";
      const scope = sid.endsWith("@chatroom") ? { groupId: sid } : sid ? { wxid: sid } : {};
      people = mentionBriefs([...(seg.before ?? []), ...seg.points].join("\n"), 5, scope);
    } catch {  }
    const { openItemsFrom, applyFollowups } = await import("./chatFollowup");
    const { runFollowupReferee, disambiguateSentFiles } = await import("./followupReferee");
    const open = seg.todos ? openItemsFrom(seg.from, now, chatMaterial(seg, now), [...(seg.before ?? []), ...seg.points], seg.groupId, seg.points, seg.atMs ?? now) : [];
    let crossHints: CrossChatTask[] = [];
    let courseNames: string[] = [];
    if (seg.todos && seg.from) {
      let eventExtras: CrossChatTask[] = [];
      try {
        const { eventTodoState } = await import("../observed/eventTodos");
        eventExtras = eventTodoState().todos
          .filter((t) => !t.done && t.verdict !== "no" && now - t.endAt < 14 * 86_400_000)
          .map((t) => ({ what: t.userTodo, source: t.where, ...(t.quote ? { quote: t.quote } : {}) }));
      } catch {  }
      try {
        const { timetable } = await import("../schedule/store");
        courseNames = [...new Set(timetable().map((e) => e.course).filter(Boolean))];
      } catch {  }
      crossHints = pickCrossChatHints(
        [...(seg.before ?? []), ...seg.points].join("\n"),
        seg.from,
        collectActiveCrossChatTasks(now, eventExtras),
        4,
        courseNames,
      );
    }
    const decisions = readDecisions();
    const declined = declinedAsks(decisions, seg.from, now);
    const asked = askedRecently(decisions, load().items, now);
    let groundingTodo = "";
    let groundingFollowup = "";
    try {
      const { buildGroundingPacket, formatGroundingForPrompt } = await import("../context/groundingPacket");
      const pkt = buildGroundingPacket({
        from: seg.from,
        text: [seg.from, ...(seg.before ?? []), ...seg.points].join("\n"),
        atMs: seg.atMs ?? now,
        now,
      });
      groundingTodo = formatGroundingForPrompt(pkt, "todo");
      groundingFollowup = formatGroundingForPrompt(pkt, "followup");
    } catch {  }
    if (!open.length && !(await shouldRunStrongExtract(seg.points, { tag: "event_offers", hasContext: Boolean(seg.before?.length) }))) {
      return null;
    }
    walActive = Boolean(seg.todos);
    if (walActive) beginInflightHelpWal(seg, goals, now);
    const mergedAliases = await effectiveOwnerAliases();
    const relevantGoals = filterRelevantGoalsForHelp(seg, goals);
    const HELP_CUE_RE = /[？?]|查一下|查查|搜一下|找一下|帮忙|帮我|发来文件|发了图片|发了语音|转成?文字|转写|PPT|Word|Excel|PDF|文档|表格|报告|作业|论文|材料|整理|起草|总结|汇总|统计|核对|检索|调研|数据|方案|初稿|代码|脚本|链接|对比|翻译|纪要|清单|海报|问卷|简历|标注|标记|处理|修改|汇报|答辩|演讲|讲稿|提纲|大纲|综述|文献|亚组|图表|画图|润色|校对|降重|排版|建模|分析|案例|初版|草稿/i;
    const needHelpCall = !seg.todos || relevantGoals.length > 0 || seg.points.some((p) => HELP_CUE_RE.test(p));
    const currentChatLbl = chatLabelOf(seg.from);
    const sameChatTodos = open
      .filter((x) => x.kind === "todo" && (!x.crossChat || (currentChatLbl.length >= 2 && `${x.what} ${x.clue ?? ""}`.includes(currentChatLbl))))
      .map((x) => ({
        what: x.what,
        ...(x.quote ? { quote: x.quote } : {}),
        ...(x.clue ? { clue: x.clue } : {}),
        ...(x.originNote ? { originNote: x.originNote } : {}),
      }));
    let todoChatErr: unknown = null;
    const [v2Res, helpRes, refRes] = await Promise.all([
      seg.todos
        ? extractCommitmentsV2(
            {
              from: seg.from,
              points: seg.points,
              pointTimes: seg.pointTimes,
              before: seg.before,
              beforeTimes: seg.beforeTimes,
              aliases: mergedAliases,
              people,
              crossHints,
              ...(sameChatTodos.length ? { sameChatTodos } : {}),
              grounding: groundingTodo,
              ...(courseNames.length ? { courseNames } : {}),
              inClass: !!seg.inClass,
              atMs: seg.atMs ?? now,
            },
            undefined,
            { caller: "event_offers", priority: "background_core" },
          ).catch((error) => {
            todoChatErr = error;
            console.warn("[新待办·V2] 抽取失败，仍核对旧待办", error instanceof Error ? error.message : error);
            return null;
          })
        : Promise.resolve(null),
      needHelpCall
        ? slotChat("social_todo", {
            model: CHAT_MODEL,
            temperature: 0.3,
            max_tokens: 240,
            messages: helpMessages({ ...seg, todos: false, people, crossHints, grounding: groundingTodo, followups: "", declined, asked: asked.asks, ownerAliases: mergedAliases }, relevantGoals),
          }, { caller: "event_offers_help", priority: "background_core" }).catch((error) => {
            if (!seg.todos) todoChatErr = error;
            console.warn("[帮办] 独立评估失败（不影响待办主链）", error instanceof Error ? error.message : error);
            return null;
          })
        : Promise.resolve(null),
      open.length
        ? runFollowupReferee({
            from: seg.from,
            points: seg.points,
            pointTimes: seg.pointTimes,
            before: seg.before,
            people,
            aliases: mergedAliases,
            items: open,
            groupId: seg.groupId,
            grounding: groundingFollowup,
            saidAt: seg.atMs ?? now,
            now,
          })
        : Promise.resolve({ followups: [], slot: "skipped" as const, raw: "" }),
    ]);
    const raw = String(helpRes?.choices?.[0]?.message?.content ?? "");
    const consumedFiles: string[] = [];
    const updatedTodoItems: { what: string; crossChat?: boolean }[] = [];
    let updatedActiveTodo = false;
    if (open.length && refRes.followups.length) {
      applyFollowups(refRes.followups, seg.from);
      for (const f of refRes.followups) {
        if (f.item.kind === "todo") {
          updatedTodoItems.push({ what: f.item.what, crossChat: f.item.crossChat });
          if (f.state === "time" || f.state === "detail") updatedActiveTodo = true;
        }
        if (f.deliveredFiles?.length) consumedFiles.push(...f.deliveredFiles);
      }
    }
    if (seg.todos) {
      try {
        const { sweepResolvedOffers } = await import("../screenrec/offers");
        sweepResolvedOffers(now);
      } catch {  }
    }
    if (seg.todos || open.some((x) => x.kind === "todo")) {
      try {
        const { noteSentFiles, ownSentFiles, sentDoneFor } = await import("./sentDone");
        const sentAll = ownSentFiles(seg.points);
        if (sentAll.length) {
          const allOpen = openTodos(200);
          const still = new Map(allOpen.map((t) => [t.id, t]));
          const sameIds = new Set<number>();
          const sameTodos = open.filter((x) => x.kind === "todo" && still.has(Number(x.id)))
            .map((x) => { const id = Number(x.id); sameIds.add(id); return { id, what: x.what, createdAt: Date.parse(still.get(id)!.createdAt) }; });
          const consumedSet = new Set(consumedFiles.map((n) => n.toLowerCase()));
          const remainFiles = sentAll.filter((n) => !consumedSet.has(n.toLowerCase()));
          const crossExclude = [...consumedFiles];
          if (sameTodos.length && remainFiles.length) {
            const refereePicks = sameTodos.length >= 2
              ? await disambiguateSentFiles({
                  from: seg.from,
                  files: remainFiles,
                  candidates: sameTodos.map((t) => ({
                    id: t.id,
                    what: t.what,
                    dueAt: still.get(t.id)?.dueAt,
                    originNote: still.get(t.id)?.originNote,
                  })),
                  points: seg.points,
                  before: seg.before,
                  now,
                })
              : undefined;
            noteSentFiles(seg.points, seg.from, sameTodos, now, { excludeNames: consumedFiles, refereePicks });
            for (const t of sameTodos) {
              const s = sentDoneFor(t.id);
              if (s && s.at === now) crossExclude.push(s.name);
            }
          }
          if (seg.todos && seg.from) {
            const CROSS_WINDOW_MS = 7 * 24 * 3600_000;
            const crossTodos = allOpen
              .filter((t) => !sameIds.has(t.id) && t.origin !== "residue" && (now - Date.parse(t.createdAt) <= CROSS_WINDOW_MS || Date.parse(t.dueAt) >= now - CROSS_WINDOW_MS))
              .map((t) => ({ id: t.id, what: t.what, createdAt: Date.parse(t.createdAt) }));
            if (crossTodos.length) noteSentFiles(seg.points, seg.from, crossTodos, now, { crossChat: true, excludeNames: crossExclude });
          }
        }
      } catch (e) { console.warn("[待办] 看他发没发文件时出错（不影响别的）：", e instanceof Error ? e.message : e); }
    }
    if (todoChatErr) {
      if (seg.todos && isTransientHelpError(todoChatErr)) {
        const errMsg = todoChatErr instanceof Error ? todoChatErr.message : String(todoChatErr);
        const isSlowRetry = /401|403|unauthorized|invalid api key|预算护栏|暂停非交互|budget/i.test(errMsg);
        const n = enqueueHelpRetry(seg, goals, now, isSlowRetry ? 15 * 60_000 : undefined);
        ensureRetryTimer();
        console.warn(`[新待办·补抽入队] 临时故障（${errMsg}），已持久化暂存「${seg.from}」待恢复后自动补抽（队列 ${n} 条）`);
      }
      return null;
    }
    if (seg.todos) {
      const said = seg.atMs ?? now;
      const { findTimeSpan, whenFromTitle, dropUnsaidTitleTime, shiftedWhen, dueFromQuote } = await import("../judge/todoJudge");
      const skipped = { now: 0, done: 0, other: 0, taken: 0, quiet: 0, immediateItems: [] as ChatTodoPick[] };
      const chatLines = [...(seg.before ?? []), ...seg.points];
      let fullHistoryLines = chatLines;
      try {
        const chat = chatLabelOf(seg.from);
        if (chat) {
          const hist = chatEvidence(chat, now - 7 * 86_400_000, now + 1, 300, wxGroup).map((x) => x.text);
          if (hist.length) fullHistoryLines = [...hist, ...seg.points];
        }
      } catch {  }
      const quiet = quietChat(decisions, seg.from, now);
      const mergedAliasObjs = mergedAliases.map((alias) => ({ alias }));
      const extracted: ChatTodoPick[] = [];
      for (const c of v2Res?.items ?? []) {
        const pick: ChatTodoPick = {
          what: c.what,
          quote: c.quote,
          mine: c.assignee === "owner",
          ...(c.details ? { details: c.details } : {}),
          ...(c.speechAct === "commissive" ? { claimed: true } : {}),
          ...(c.file ? { file: c.file } : {}),
          ...(c.finalTime && !/^(无|没有|null|none)$/i.test(c.finalTime) ? { when: c.finalTime } : {}),
        };
        if (c.immediate) {
          skipped.now++;
          skipped.immediateItems.push(pick);
          continue;
        }
        extracted.push(pick);
      }
      if (wxGroup) for (const pick of extracted) {
        const thread = timeThread(chatLines, pick.quote);
        if (thread) pick.what = thread.title;
      }
      const candidates = isGroupChatSource(seg.from)
        ? supplementAttendance(extracted, seg.points, seg.pointTimes, said, now, skipped.immediateItems) : extracted;
      const unsaid = candidates.filter((p) => {
        const mandatoryAll = !p.mine && isMandatoryCollectiveAction(p.quote, seg.from, courseNames);
        if (quiet && !explicitForOwner(p, seg.points, mergedAliasObjs) && !meetsQuietBar({ ...p, mandatoryAll }, !!(p.when || findTimeSpan(p.quote, seg.atMs ?? now)))) { skipped.quiet++; return false; }
        const others = p.claimed ? "" : assignedToOthers(p.quote, chatLines, mergedAliases, isGroupChatSource(seg.from) || /群聊/.test(seg.from));
        if (others) { skipped.other++; console.log(`[待办·微信里的] 「${p.what.slice(0, 24)}」${others}，不进待办`); return false; }
        const badCross = misattributedCrossChatRecipient(p.what, p.quote, seg.from, crossHints, chatLines);
        if (badCross) { skipped.other++; console.log(`[待办·微信里的] 「${p.what.slice(0, 24)}」疑似把别处任务（${badCross.source}：${badCross.what}）的省略对象错归给当前聊天对象，不进待办`); return false; }
        const saidDone = ownDoneLine(p.what, p.quote, fullHistoryLines);
        if (saidDone) { skipped.done++; console.log(`[待办·微信里的] 「${p.what.slice(0, 24)}」他说过办完了：「${saidDone.slice(0, 40)}」，不问了`); return false; }
        const acked = sentAndAckedDetail(p.quote, fullHistoryLines, { requireQuote: true, topic: `${p.what} ${p.quote}` });
        if (acked) { skipped.done++; console.log(`[待办·微信里的] 「${p.what.slice(0, 24)}」已发「${acked.file}」且对方回「${acked.ack}」，不问了`); return false; }
        const recap = pastRecapInChat(p.what, p.quote, fullHistoryLines);
        if (recap) { skipped.done++; console.log(`[待办·微信里的] 「${p.what.slice(0, 24)}」${recap.reason}（「${recap.evidence.slice(0, 30)}」），不问了`); return false; }
        return true;
      });
      const { isPullGroupTask, pulledGroupBeforeAsk } = await import("./groupPulled");
      const notPulled: typeof unsaid = [];
      for (const p of unsaid) {
        const g = isPullGroupTask(p.what, p.quote) ? await pulledGroupBeforeAsk((await import("../chatCardRun")).liveCardDeps().client, { from: seg.from, what: p.what, quote: p.quote, atMs: said }) : "";
        if (g) { skipped.done++; console.log(`[待办·微信里的] 「${p.what.slice(0, 24)}」群已经拉了（「${g}」），不问了`); } else notPulled.push(p);
      }
      const flatQ = (s: string) => s.replace(/\s+/g, "");
      const quoteTimeOf = (quote: string): number => {
        if (!seg.pointTimes || seg.pointTimes.length !== seg.points.length) return said;
        const fq = flatQ(quote);
        let idx = seg.points.findIndex((ln) => flatQ(ln).includes(fq));
        if (idx < 0 && fq) {
          const offset = seg.points.map(flatQ).join("").indexOf(fq);
          let end = 0;
          if (offset >= 0) idx = seg.points.findIndex(ln => (end += flatQ(ln).length) > offset);
        }
        return idx >= 0 && Number.isFinite(seg.pointTimes[idx]) ? seg.pointTimes[idx] : said;
      };
      let schedTimetable: Awaited<ReturnType<typeof import("../schedule/store")["timetable"]>> = [];
      let schedCalendar: Awaited<ReturnType<typeof import("../phone/calendarAgenda")["calendarEntries"]>> = [];
      let resolveSchedAnchor: typeof import("../context/groundingPacket")["resolveScheduleAnchorTime"] | null = null;
      let hasClockTime: typeof import("../context/groundingPacket")["hasExplicitClockTime"] | null = null;
      try {
        const [{ timetable }, { calendarEntries }, { resolveScheduleAnchorTime, hasExplicitClockTime }] = await Promise.all([
          import("../schedule/store"),
          import("../phone/calendarAgenda"),
          import("../context/groundingPacket"),
        ]);
        schedTimetable = timetable();
        schedCalendar = calendarEntries(now);
        resolveSchedAnchor = resolveScheduleAnchorTime;
        hasClockTime = hasExplicitClockTime;
      } catch {  }
      const parsed = notPulled.map((p) => {
        const msgAt = p.attendance?.atMs ?? quoteTimeOf(p.quote);
        const thread = wxGroup && !p.attendance ? timeThread(chatLines, p.quote) : undefined;
        if (thread) {
          const mergedDetails = [p.details, thread.detail].filter(Boolean).join("｜") || undefined;
          return { ...p, what: thread.title, atMs: msgAt, ...(mergedDetails ? { details: mergedDetails } : {}), dueAt: dueFromQuote(p.quote, msgAt, now) || undefined };
        }
        const shifted = shiftedWhen(p.what, p.quote, chatLines);
        if (shifted) {
          const dueAt = dueFromQuote(shifted.when, msgAt, now);
          console.log(`[待办·微信里的] 「${p.what.slice(0, 24)}」后面说了改时间 → ${shifted.when}${dueAt ? "" : "（算出来已经过了，不安时间）"}`);
          if (dueAt) return { ...p, what: shifted.what, atMs: msgAt, when: shifted.when, dueAt };
        }
        if (p.attendance && !shifted) return { ...p, ...p.attendance };
        const timePool = p.when ? [p.when, p.quote, ...chatLines] : [p.quote, ...chatLines];
        const what = shifted ? shifted.what : dropUnsaidTitleTime(p.what, timePool);
        if (!shifted && what !== p.what) console.log(`[待办·微信里的] 标题里的时间聊天里没人说过，删掉：「${p.what}」→「${what}」`);
        const spanInQuote = findTimeSpan(p.quote, msgAt);
        const when = p.when || (spanInQuote ? "" : whenFromTitle(what, chatLines, msgAt));
        const resolvedDue = dueFromQuote(p.when || spanInQuote || when, msgAt, now);
        const vagueClock = !resolvedDue || !(hasClockTime?.(`${what} ${p.quote} ${p.when ?? ""}`) ?? false);
        if (vagueClock && resolveSchedAnchor && (schedTimetable.length || schedCalendar.length)) {
          const anchored = resolveSchedAnchor(what, p.quote, msgAt, { timetable: schedTimetable, calendar: schedCalendar }, now, { source: seg.from, contextTexts: seg.points.slice(0, 6) });
          if (anchored) {
            const finalWhat = anchored.enrichedWhat || what;
            console.log(`[待办·微信里的] 「${what.slice(0, 24)}」按日程锚点落定时间 → ${anchored.reason}`);
            return { ...p, what: finalWhat, atMs: msgAt, ...(when ? { when } : {}), dueAt: anchored.dueAt };
          }
        }
        return { ...p, what, atMs: msgAt, ...(when ? { when } : {}), ...(resolvedDue ? { dueAt: resolvedDue } : {}) };
      });
      const { sharesConcreteTopic } = await import("./chatFollowup");
      const { WHAT_MIN_OVERLAP, whatOverlap } = await import("../judge/todoJudge");
      const PERSONAL_ERRAND_PICK = /(?:帮我|替我|把我|我(?:桌子上?|办公桌上?|工位上?|这儿|这边|那份|这份))/;
      const afterUpdated = updatedTodoItems.length
        ? parsed.filter((p) => !updatedTodoItems.some((u) => {
            if (u.crossChat && isDmChatSource(seg.from) && PERSONAL_ERRAND_PICK.test(p.quote)) return false;
            return whatOverlap(p.what, u.what) >= WHAT_MIN_OVERLAP || sharesConcreteTopic(p.what, u.what);
          }))
        : parsed;
      const { keepNewChatPicks } = await import("../todoMerge");
      const { addChatTodoOffer, latestPendingOfferId, offersView } = await import("../screenrec/offers");
      const rawMaterial = [...(seg.before ?? []), ...seg.points].join("\n");
      if (skipped.other) console.log(`[待办·微信里的] 「${seg.from}」里 ${skipped.other} 件是别人自己的事，不进待办`);
      if (skipped.taken) console.log(`[待办·微信里的] 「${seg.from}」里 ${skipped.taken} 件别人接了，不进待办`);
      if (skipped.quiet) console.log(`[待办·微信里的] 「${seg.from}」这里你大多说不要，${skipped.quiet} 件没叫到你，又没有明确时间或要交的文件，先不问`);
      if (skipped.done) console.log(`[待办·微信里的] 「${seg.from}」里 ${skipped.done} 件这批里已经说了办完，不进待办`);

      const committed = await withTodoOfferCommitLock(async () => {
        let mergedIntoOfferId: number | undefined;
        let picks = afterUpdated.length
          ? await keepNewChatPicks(seg.from, afterUpdated, said, undefined, rawMaterial, {
              onDroppedToOffer: (offerId) => { if (mergedIntoOfferId === undefined) mergedIntoOfferId = offerId; },
            })
          : afterUpdated;

        const droppedRef: typeof picks = [];
        const { keep, doubt } = seg.groupId.startsWith("phone-mic:")
          ? await reviewSpokenTodos(cloudJudge, picks, p => {
            const at = chatLines.findIndex(l => l.includes(p.quote));
            return at < 0 ? [] : chatLines.slice(Math.max(0, at - 10), at + 6);
          }, { grounding: groundingTodo })
            .then((kept) => ({
              keep: kept,
              doubt: picks.filter((p) => !kept.some((k) => k.quote === p.quote)),
            }))
            .catch((err) => {
              console.warn("[待办·随身听复核] 复核异常，降级放控制台保底：", err instanceof Error ? err.message : err);
              return { keep: [], doubt: picks };
            })
          : await splitByWorth(cloudJudge, picks.filter(p => !p.attendance), seg.from, chatLines, {
            groupContext: describeGroupMembershipContext(seg.from, schedTimetable, seg.points),
            onReference: (item) => {
              droppedRef.push(item);
              recordBorderlineTodoCandidate({
                what: item.what,
                quote: item.quote,
                source: seg.from,
                dueHint: item.when || "",
                dropReason: "复核判为群聊背景参考（未确认是否需要你办）",
              }, now);
            },
          });
        if (droppedRef.length) {
          console.log(`[待办·微信里的] 「${seg.from}」里 ${droppedRef.length} 件被复核判为背景参考（已收入睡前兜底池，白天不打扰）：${droppedRef.map((p) => p.what).join("；")}`);
        }
        keep.push(...picks.filter(p => p.attendance));
        if (doubt.length) {
          addChatTodoOffer(seg.from, doubt, said, true, undefined, seg.present, { wxGroup });
          console.log(`[待办·微信里的] 「${seg.from}」里 ${doubt.length} 件不像他要办的，只放控制台不问：${doubt.map((p) => p.what).join("；")}`);
        }
        picks = keep;
        let addedMain = 0;
        let todoOfferId: number | undefined;
        let visibleOffers: ReturnType<typeof offersView> | null = null;
        if (picks.length) {
          addedMain = addChatTodoOffer(seg.from, picks, said, false, undefined, seg.present, { wxGroup });
          if (addedMain) {
            todoOfferId = latestPendingOfferId(seg.from);
            visibleOffers = offersView();
          }
        }

        if (skipped.immediateItems.length) {
          const immCandidates = skipped.immediateItems
            .filter((p) =>
              !ownDoneLine(p.what, p.quote, fullHistoryLines)
              && !sentAndAckedDetail(p.quote, fullHistoryLines, { requireQuote: true })
              && !pastRecapInChat(p.what, p.quote, fullHistoryLines),
            )
            .filter((p) => !updatedTodoItems.some((u) => {
              if (u.crossChat && isDmChatSource(seg.from) && PERSONAL_ERRAND_PICK.test(p.quote)) return false;
              return whatOverlap(p.what, u.what) >= WHAT_MIN_OVERLAP || sharesConcreteTopic(p.what, u.what);
            }))
            .map((p) => {
              const msgAt = quoteTimeOf(p.quote);
              const spanInQuote = findTimeSpan(p.quote, msgAt);
              const immDue = dueFromQuote(p.when || spanInQuote, msgAt, now);
              return { ...p, atMs: msgAt, ...(immDue ? { dueAt: immDue } : {}) };
            });
          const immKept = immCandidates.length
            ? await keepNewChatPicks(seg.from, immCandidates, said, undefined, rawMaterial, { immediate: true })
            : [];
          if (immKept.length) {
            const addedImm = addChatTodoOffer(seg.from, immKept, said, true, undefined, seg.present, { immediate: true });
            if (addedImm > 0) {
              try { broadcast({ type: "meeting_offers", payload: { offers: offersView() } }); } catch {  }
            }
            console.log(`[待办·即时小卡] 「${seg.from}」里 ${immKept.length} 件是眼下要办的，已收进即时小卡（新入 ${addedImm} 条，3 小时自动消退，不打扰）：${immKept.map((p) => p.what).join("；")}`);
          } else if (immCandidates.length > 0) {
            console.log(`[待办·即时小卡] 「${seg.from}」里 ${immCandidates.length} 件眼下要办的事与已有待办/卡片重复，已合并去重`);
          } else {
            console.log(`[待办·微信里的] 「${seg.from}」里 ${skipped.now} 件是当场就办掉的（碰头 / 顺手带一下），不进待办`);
          }
        }
        return { picks, addedMain, todoOfferId, mergedIntoOfferId, visibleOffers };
      });

      if (committed.addedMain) {
        const { picks, todoOfferId, visibleOffers } = committed;
        const visible = visibleOffers ?? offersView();
        if (todoOfferId !== undefined && !visible.some(o => o.id === todoOfferId)) {
          try { broadcast({ type: "meeting_offers", payload: { offers: visible } }); } catch {  }
          return null;
        }
        console.log(`[待办·微信里的] 「${seg.from}」里有 ${picks.length} 件像是要你做的：${picks.map((p) => `${p.what}${p.file ? `（要交${p.file}）` : ""}`).join("；")}（等你点头才记）`);
        const help = await deliverHelpOffer(seg, picks, now, todoOfferId) ?? await offerFromRaw(raw, seg, relevantGoals, declined, asked, now, updatedActiveTodo, todoOfferId);
        const helpLine = !help ? "（控制台待办页里看）"
          : help.gatedByTodoOfferId !== undefined ? "（你点头记进待办后，我会顺手把帮办挂出来）"
          : help.ready?.done ? `电脑里「${dirTail(help.ready.files[0].dir)}」的「${help.ready.files[0].name}」像是已经做好了，要我核对的话控制台待办页点「去办」。`
          : help.deliver ? `我也可以先帮你起草「${help.deliver.todo}」，控制台待办页点「去办」就行。`
          : `另外${help.ask.replace(/^要我(先)?/, "我可以").replace(/[吗？?]+$/, "")}，控制台待办页点「去办」就行。`;
        notifyNewAsk(`${seg.from}里有 ${picks.length} 件像是要你做的事，要记进待办吗？${helpLine}`, "todo", { source: seg.from });
        return help;
      }
      if (committed.mergedIntoOfferId !== undefined) {
        const freshAsked = askedRecently(decisions, load().items, now, { includeGated: true });
        return await offerFromRaw(raw, seg, relevantGoals, declined, freshAsked, now, updatedActiveTodo, committed.mergedIntoOfferId);
      }
    }
    const freshAsked = askedRecently(decisions, load().items, now);
    const item = await offerFromRaw(raw, seg, relevantGoals, declined, freshAsked, now, updatedActiveTodo);
    if (item && (item.weight ?? 2) >= 2) notifyNewAsk(`想问你一件事：${item.ask}（控制台待办页里能直接点「去办」）`, "help", { eventId: item.id });
    if (pendingHelpRetries.length) void flushPendingHelpRetries(now);
    return item;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (seg.todos && isTransientHelpError(e)) {
      const n = enqueueHelpRetry(seg, goals, now);
      ensureRetryTimer();
      console.warn(`[提议·事情里来的] 临时故障（${msg}），已暂存「${seg.from}」待恢复后自动补抽（队列 ${n} 条）`);
    } else {
      console.warn("[提议·事情里来的] 想的时候出错了（这段就算了）：", msg);
    }
    return null;
  } finally {
    if (walActive) finishInflightHelpWal(seg.groupId);
  }
}

async function offerFromRaw(
  raw: string,
  seg: { groupId: string; from: string; points: readonly string[]; todos?: boolean; atMs?: number; before?: readonly string[] },
  goals: readonly string[], declined: readonly string[], asked: { asks: string[]; tasks: string[] }, now: number,
  updatedActiveTodo = false,
  gatedByTodoOfferId?: number,
): Promise<EventOffer | null> {
  {
    const parsed = parseOffer(raw);
    if (!parsed) {
      let rejectedNote = "";
      try {
        const j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { ask?: unknown; task?: unknown };
        const a = String(j?.ask ?? "").trim(), t = String(j?.task ?? "").trim();
        if (a && t) {
          const whyBad = offerSafeReason({ ask: a, task: t });
          if (whyBad) rejectedNote = `（安全闸门拦截「${a.slice(0, 32)}」：${whyBad}）`;
        }
      } catch {  }
      console.log(`[提议·事情里来的] 「${seg.from}」那段没有能先替他做的事${rejectedNote}`);
      return null;
    }
    const meta = offerMeta(raw);
    const metaQuick = meta.quick;
    const o = metaQuick ? { ...parsed, task: quickTask(metaQuick) } : parsed;
    const dup = sameAsDeclined(o.ask, declined);
    const again = dup ? "" : duplicateOfferReason({ ask: o.ask, task: parsed.task }, asked);
    const stagedDup = dup || again ? "" : duplicateOfferReason(
      { ask: o.ask, task: parsed.task },
      {
        asks: load().items.filter((x) => x.gatedByTodoOfferId !== undefined && !x.used && now - x.at < EVENT_OFFER_TTL_MS).map((x) => x.ask),
        tasks: load().items.filter((x) => x.gatedByTodoOfferId !== undefined && !x.used && now - x.at < EVENT_OFFER_TTL_MS).map((x) => x.task),
      },
    );
    const blocked = dup ? `跟你说过不用的「${dup}」是同一件事`
      : again ? `这几天问过「${again}」，是同一件事`
      : stagedDup ? `同件事已有待确认待办的暂存帮办「${stagedDup}」，等待确认待办后再放`
      : seg.todos ? chatOfferBlocked(seg, raw, now, { updatedActiveTodo }) : "";
    if (blocked) { console.log(`[提议·事情里来的] 「${seg.from}」想到「${o.ask}」，没提：${blocked}`); return null; }
    let rawQuote = "";
    try { rawQuote = String((JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { quote?: unknown }).quote ?? "").trim(); } catch {  }
    const allowBeforeQuote = !!seg.todos && isActiveBeforeContinuation(seg.points, seg.before, rawQuote.replace(/\s+/g, ""), updatedActiveTodo);
    const need = checkNeed(raw, seg, goals, { allowBeforeQuote });
    if ("blocked" in need) { console.log(`[提议·事情里来的] 「${seg.from}」想到「${o.ask}」，没提（他不需要）：${need.blocked}`); return null; }
    const offlineBlocked = offlineErrandOfferBlocked(o, need.use, rawQuote);
    if (offlineBlocked) { console.log(`[提议·事情里来的] 「${seg.from}」想到「${o.ask}」，没提（纯线下事务）：${offlineBlocked}`); return null; }
    const why = need.goal ? `${need.need}「${need.goal}」：${need.use}` : `${need.need}：${need.use}`;
    const deepResearch = (need.need === "有人等他" || need.need === "他自己要")
      && isDeepResearchTask({ ask: o.ask, task: parsed.task, why, from: seg.from }, rawQuote);
    if (offerWorthOn()) {
      const worthContext = [...(seg.before ?? []).slice(-4), ...seg.points.slice(-6)];
      const worth = await judgeOfferWorth(cloudJudge, {
        ask: o.ask,
        task: parsed.task,
        why,
        from: seg.from,
        quote: rawQuote,
        context: worthContext,
        ...(need.goal ? { goal: need.goal } : {}),
      }).catch(() => null);
      const route = routeOffer(worth, metaQuick, o.ask);
      if (route.do === "search") {
        void answerNow(route.q, seg.from, "顺手查的", now, true);
        if (!deepResearch) {
          console.log(`[提议·事情里来的] 「${seg.from}」想到「${o.ask}」，不问，转去后台查：${route.q}`);
          return null;
        }
        console.log(`[提议·事情里来的] 「${seg.from}」想到「${o.ask}」，先顺手后台快查预览（${route.q}），同时因属深度检索交付活保留为帮办`);
      }
      if (route.do === "drop") { console.log(`[提议·事情里来的] 「${seg.from}」想到「${o.ask}」，没提（判的是${worth ?? "判不出来"}）`); return null; }
    }
    const finalOffer = deepResearch
      ? { ...parsed, task: parsed.task.startsWith("【快查】") ? `系统检索并整理「${metaQuick || parsed.task.replace(/^【快查】/, "")}」的关键数据、指标与公开出处` : parsed.task }
      : o;
    const gateId = gatedByTodoOfferId !== undefined && shouldGateOfferByTodo(finalOffer)
      ? gatedByTodoOfferId
      : undefined;
    const first: EventOffer = {
      ...finalOffer, id: `event:${seg.groupId}`, from: seg.from, why, at: now, weight: need.weight, need: need.need, use: need.use,
      ...(gateId !== undefined ? { gatedByTodoOfferId: gateId } : {}),
    };
    const f = load();
    if (askedBefore(f.items, first.id)) { console.log(`[提议·事情里来的] 「${seg.from}」那段已经问过你了，不再问`); return null; }
    const item = await reachOrDraft(first, "提议·事情里来的", [...(seg.before ?? []), ...seg.points]);
    if (!item) return null;
    f.items = pruneOffers([...f.items.filter((x) => x.id !== item.id), item], now);
    save();
    console.log(`[提议·事情里来的] 从「${seg.from}」想到一件：${item.ask}（点头后做：${item.task}｜要紧 ${item.weight ?? 2}｜凭：${why || "—"}）`);
    return item;
  }
}

function codeOfferBlocked(o: WorkOffer & { deliver?: { files: string; todo: string } }, from: string, id: string, now: number): boolean {
  const decisions = readDecisions();
  const f = load();
  const dup = sameAsDeclined(o.ask, declinedAsks(decisions, from, now));
  const asked = askedRecently(decisions, f.items, now);
  const again = dup ? "" : duplicateOfferReason({ ask: o.ask, task: o.task, deliverTodo: o.deliver?.todo }, asked);
  const blocked = dup ? `跟你说过不用的「${dup}」是同一件事` : again ? `这几天问过「${again}」，是同一件事` : askedBefore(f.items, id) ? "那段已经问过你了" : "";
  if (blocked) console.log(`[提议·事情里来的] 「${from}」想到「${o.ask}」，没提：${blocked}`);
  return !!blocked;
}

async function deliverHelpOffer(
  seg: { groupId: string; from: string; points: readonly string[]; before?: readonly string[] },
  picks: readonly ChatTodoPick[], now: number,
  gatedByTodoOfferId?: number,
): Promise<EventOffer | null> {
  const chatLines = [...(seg.before ?? []), ...seg.points];
  const o = deliverOfferFor(picks, chatLines);
  if (!o) return null;
  const matchedPick = picks.find((x) => x.mine && x.what === o.deliver.todo);
  const deliveredFile = matchedPick ? sentAndAckedInChat(matchedPick.quote, chatLines) : "";
  if (deliveredFile) {
    console.log(`[提议·事情里来的] 「${seg.from}」里他已经发了「${deliveredFile}」且对方已回收到，不再提「帮你起草」`);
    return null;
  }
  const f = load();
  const id = `event:${seg.groupId}`;
  if (codeOfferBlocked(o, seg.from, id, now)) return null;
  const askAt = askAtOfGroup(seg.groupId, now);
  const prevOwnerSent = ownerSentFileNames(seg.before ?? []);
  const searchMaterial = [
    ...(seg.before ?? []).filter((line) => !OWNER_SENT_FILE.test(line.trim())),
    ...seg.points,
  ];
  const found = findReadyFiles(deliverSearchTopic(o.deliver.todo, seg.from, searchMaterial), askAt, now);
  const doneCheckText = matchedPick?.quote ? `${o.deliver.todo} ${matchedPick.quote}` : o.deliver.todo;
  const ready = found.length ? resolveDeliverReady(found, askAt, doneCheckText, prevOwnerSent) : undefined;
  const item: EventOffer = {
    ...o, ...(ready?.done ? readyOfferFor(o.deliver.todo, ready.files[0]) : {}), id, from: seg.from, at: now, weight: 2, need: "他自己要", use: `交「${o.deliver.todo}」`,
    why: `他要交的：${o.deliver.todo}（${o.deliver.files}）`,
    material: chatLines.slice(-40),
    ...(ready ? { ready } : {}),
    ...(gatedByTodoOfferId !== undefined ? { gatedByTodoOfferId } : {}),
  };
  f.items = pruneOffers([...f.items.filter((x) => x.id !== id), item], now);
  save();
  console.log(`[提议·事情里来的] 从「${seg.from}」想到一件：${item.ask}（要交文件，点头后建任务文件夹交给「要交文件的事默认交给」的智能体${found.length ? `；电脑里对得上的 ${found.length} 份：${found.map((x) => x.name).join("、")}` : ""}）`);
  return item;
}

export function askAtOfGroup(groupId: string, now: number): number {
  const t = Number(groupId.split(":").pop());
  if (!Number.isFinite(t) || t <= 0) return now;
  return Math.min(t > 1e12 ? t : t * 1000, now);
}

export function deliverTopic(todo: string, from: string): string {
  const label = chatLabelOf(from);
  return (label ? todo.split(label).join(" ") : todo).replace(/[（(][^）)]*[）)]/g, " ").trim();
}

export function deliverSearchTopic(todo: string, from: string, material?: readonly string[]): string {
  const base = deliverTopic(todo, from);
  if (!material?.length) return base;
  const fileNames = [...new Set(material
    .map((line) => ANY_SENT_FILE.exec(line)?.[1]?.replace(/，正文：「.*$/, "").trim() ?? "")
    .filter(Boolean)
    .map((n) => n.replace(/\.[^.]+$/, "").trim())
    .filter((n) => n.length >= 3))].slice(-4);
  return fileNames.length ? `${base} ${fileNames.join(" ")}`.trim() : base;
}

const OWNER_SENT_FILE = /^我（主人自己）\s*发来文件[：:]\s*([^\r\n，,]+)/;

export function ownerSentFileNames(lines: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const line of lines) {
    const m = OWNER_SENT_FILE.exec(line.trim());
    if (!m) continue;
    const name = m[1].replace(/，正文：「.*$/, "").trim().toLowerCase();
    if (!name) continue;
    out.add(name);
    const stem = name.replace(/\.[^.]+$/, "").trim();
    if (stem.length >= 3) out.add(stem);
  }
  return out;
}

export function resolveDeliverReady(
  files: readonly ReadyFile[],
  askAt: number,
  todo: string,
  prevOwnerSent: ReadonlySet<string>,
): { files: ReadyFile[]; done: boolean } {
  const isStaleAlreadySent = (f: ReadyFile): boolean => {
    if (f.mtime >= askAt) return false;
    const lower = f.name.toLowerCase();
    const stem = lower.replace(/\.[^.]+$/, "").trim();
    return prevOwnerSent.has(lower) || (stem.length >= 3 && prevOwnerSent.has(stem));
  };
  const doneIdx = files.findIndex((f) => !isStaleAlreadySent(f) && looksDone(f, askAt, todo));
  if (doneIdx >= 0) {
    const ordered = doneIdx === 0 ? [...files] : [files[doneIdx], ...files.slice(0, doneIdx), ...files.slice(doneIdx + 1)];
    return { files: ordered, done: true };
  }
  return { files: [...files], done: false };
}

export function readyOfferFor(todo: string, f: ReadyFile): { ask: string; task: string } {
  return {
    ask: `「${f.name}」像是已经做好了，要我核对一下是不是就交这份吗？`,
    task: `核对「${todo}」：电脑里「${dirTail(f.dir)}」的「${f.name}」像是已经做好了，先核对是不是就是要交的，对得上就不重做`,
  };
}

export function shouldGateOfferByTodo(o: Pick<EventOffer, "task" | "deliver">): boolean {
  if (o.deliver) return true;
  const t = String(o.task || "").trim();
  if (t.startsWith(QUICK_MARK) || isDraftTask(t)) return false;
  if (/^(?:帮我|先)?(?:查(?:一?下)?|搜(?:一?下)?|核对(?:一?下)?|找(?:一?下)?|看看)/.test(t)
    && !/(?:整理成|写成|生成|起草|制作|转写|转成?文字|文字稿|PPT|Word|Excel|文档|报告|表格|方案|初稿|代码)/i.test(t)) {
    return false;
  }
  return true;
}

export function openEventOffers(now = Date.now()): EventOffer[] {
  if (!eventOfferOn()) return [];
  return load().items.filter((o) => !o.used && o.gatedByTodoOfferId === undefined && now - o.at < offerTtlMs(o)).sort(byWeight);
}

const INFER_DELIVER_FILE: ReadonlyArray<[RegExp, string]> = [
  [/PPT|演示文稿|幻灯片/i, "PPT"],
  [/Excel|表格|xlsx|csv/i, "Excel"],
  [/\.pdf\b|\bpdf\b|对比图/i, "PDF"],
  [/Word|文档|报告|初稿|方案|提纲|讲稿|总结|docx/i, "Word"],
  [/(?:写|编|跑|调试|开发|实现)?(?:代码|脚本|python|sql|r语言|stata|spss|matlab|爬虫|程序代码)/i, "代码"],
];

export function settleTodoOfferHelp(params: {
  todoOfferId: number;
  accepted: boolean;
  source: string;
  acceptedItems?: readonly { title: string; quote: string }[];
  now?: number;
}): number {
  const now = params.now ?? Date.now();
  const f = load();
  const staged = f.items.filter((o) => o.gatedByTodoOfferId === params.todoOfferId && !o.used);

  if (!params.accepted) {
    if (!staged.length) return 0;
    f.items = f.items.filter((o) => o.gatedByTodoOfferId !== params.todoOfferId);
    save();
    console.log(`[帮办·待办联动] 待办候选 #${params.todoOfferId} 未记录（已拒绝/撤掉）→ 同步取消 ${staged.length} 条暂存帮办`);
    return 0;
  }

  const decisions = readDecisions();
  const acceptedItems = params.acceptedItems ?? [];
  let unlocked = 0;
  const dropIds = new Set<string>();
  for (const o of staged) {
    if (o.deliver && !o.ready?.done && acceptedItems.length === 1 && acceptedItems[0].title) {
      const refreshed = deliverOfferFor([{ what: acceptedItems[0].title, quote: acceptedItems[0].quote, mine: true, file: o.deliver.files }]);
      if (refreshed) {
        o.ask = refreshed.ask;
        o.task = refreshed.task;
        o.deliver = refreshed.deliver;
        o.use = `交「${refreshed.deliver.todo}」`;
        o.why = `他要交的：${refreshed.deliver.todo}（${refreshed.deliver.files}）`;
      }
    }
    const existingAsked = askedRecently(
      decisions,
      f.items.filter((x) => x.id !== o.id && !dropIds.has(x.id) && x.gatedByTodoOfferId === undefined),
      now,
      { includeGated: false },
    );
    const dup = duplicateOfferReason({ ask: o.ask, task: o.task, deliverTodo: o.deliver?.todo }, existingAsked);
    if (dup) {
      dropIds.add(o.id);
      console.log(`[帮办·待办联动] 待办候选 #${params.todoOfferId} 暂存帮办「${o.ask.slice(0, 32)}」与已有帮办「${dup.slice(0, 32)}」重复 → 跳过放出`);
      continue;
    }
    delete o.gatedByTodoOfferId;
    o.at = now;
    unlocked++;
    console.log(`[帮办·待办联动] 待办候选 #${params.todoOfferId} 已记录在案 → 放出帮办「${o.ask.slice(0, 36)}」`);
  }
  if (dropIds.size > 0) {
    f.items = f.items.filter((x) => !dropIds.has(x.id));
  }
  if (unlocked > 0 || dropIds.size > 0) {
    save();
    return unlocked;
  }

  if (!acceptedItems.length) return 0;
  let created = 0;
  for (let idx = 0; idx < acceptedItems.length; idx++) {
    const it = acceptedItems[idx];
    if (!it.title || isLightweightMiniProgramTodo(it.title, it.quote) || isUnclaimedDivisionPlaceholderTodo(it.title) || isNonDeliverableWorkTodo(it.title, it.quote) || NON_DELEGABLE_TODO_RE.test(it.title)) continue;
    const titleWithoutParen = it.title.replace(/[（(][^）)]*[）)]/g, "");
    const classified = classifyDelegableTodo(it.title, it.quote);
    const explicitFile = classified?.kind === "writing" && /(?:文字版|小论文|书面报告|纸质版报告)/.test(it.title) && !/PPT|演示文稿|幻灯片/i.test(titleWithoutParen)
      ? "Word"
      : INFER_DELIVER_FILE.find(([re]) => re.test(`${titleWithoutParen} ${it.quote}`))?.[1]
        ?? INFER_DELIVER_FILE.find(([re]) => re.test(`${it.title} ${it.quote}`))?.[1];
    const inferredFile = explicitFile ?? classified?.files;
    const pick: ChatTodoPick = {
      what: it.title,
      quote: it.quote,
      mine: true,
      ...(inferredFile ? { file: inferredFile } : {}),
    };
    const o = deliverOfferFor([pick]);
    if (!o) continue;
    const id = created === 0 ? `todo-offer:${params.todoOfferId}` : `todo-offer:${params.todoOfferId}:${idx}`;
    if (codeOfferBlocked(o, params.source, id, now)) continue;
    const item: EventOffer = {
      ...o,
      id,
      from: params.source,
      at: now,
      weight: 2,
      need: "他自己要",
      use: `完成已记待办「${o.deliver.todo}」`,
      why: `主人已记录待办：${o.deliver.todo}（${o.deliver.files}）`,
    };
    f.items = pruneOffers([...f.items.filter((x) => x.id !== id), item], now);
    created++;
    console.log(`[帮办·待办联动] 待办候选 #${params.todoOfferId} 已记录在案 → 自动补出帮办「${item.ask.slice(0, 36)}」`);
  }
  if (created > 0) save();
  return created;
}

export function eventOfferNow(now = Date.now()): EventOffer | null {
  if (!eventOfferOn()) return null;
  return pickEventOffer(load(), now);
}

export function eventOfferById(id: string): EventOffer | null {
  return load().items.find((o) => o.id === id) ?? null;
}

export function markEventOfferSpoken(id: string, now = Date.now()): void {
  const f = load();
  const o = f.items.find((x) => x.id === id);
  if (o) o.spokenAt = now;
  f.lastOfferAt = now;
  save();
}

export function markEventOfferUsed(id: string, now = Date.now()): void {
  const f = load();
  const o = f.items.find((x) => x.id === id);
  if (o) o.used = true;
  f.lastOfferAt = now;
  save();
}

export function retireEventOffer(id: string, byTodoId?: number): void {
  const o = load().items.find((x) => x.id === id);
  if (!o) return;
  o.used = true;
  if (byTodoId !== undefined) o.retiredByTodoId = byTodoId;
  save();
}

export function restoreRetiredOffersForTodo(todoId: number, now = Date.now()): number {
  const f = load();
  let restored = 0;
  for (const o of f.items) {
    if (!o.used || o.retiredByTodoId !== todoId) continue;
    if (now - o.at > 7 * 86_400_000) continue;
    delete o.used;
    delete o.retiredByTodoId;
    restored++;
    console.log(`[一张单] 待办 #${todoId} 已恢复 → 放回挂着的帮办「${o.ask.slice(0, 30)}」`);
  }
  if (restored) save();
  return restored;
}

export function addEventOffer(o: EventOffer, now = Date.now()): boolean {
  const f = load();
  if (f.items.some((x) => x.id === o.id)) return false;
  const decisions = readDecisions();
  const alreadyDeclinedById = decisions.some((d) =>
    d.kind === "work_offer" && d.choice === "no" && d.id === o.id && now - Date.parse(d.at) < 30 * 86_400_000,
  );
  if (alreadyDeclinedById) return false;
  const declined = declinedAsks(decisions, o.from, now);
  if (declined.length && sameAsDeclined(o.ask, declined)) return false;
  const existingAsked = askedRecently(decisions, f.items, now, { includeGated: false });
  if (duplicateOfferReason({ ask: o.ask, task: o.task, deliverTodo: o.deliver?.todo }, existingAsked)) return false;
  f.items.push(o);
  save();
  return true;
}

export function addGoalOffer(o: Omit<EventOffer, "origin" | "weight">, now = Date.now()): void {
  const f = load();
  f.items = pruneOffers(f.items.filter((x) => x.id !== o.id), now);
  f.items.push({ ...o, origin: "goal", weight: 1 });
  save();
}

export function answeredEventOffer(id: string, now = Date.now()): boolean {
  const f = load();
  const target = f.items.find((x) => x.id === id);
  let changed = false;
  if (id.startsWith("event:") || id.startsWith("todo-offer:")) {
    if (target) target.used = true;
    f.lastOfferAt = now;
    changed = true;
  } else if (target && !target.used) {
    target.used = true;
    changed = true;
  }
  if (target) {
    const siblingAsked = { asks: [target.ask], tasks: [target.task] };
    for (const o of f.items) {
      if (o.id === id || o.used) continue;
      if (duplicateOfferReason({ ask: o.ask, task: o.task, deliverTodo: o.deliver?.todo }, siblingAsked)) {
        o.used = true;
        console.log(`[提议·联动去重] 「${target.ask.slice(0, 28)}」已处理 → 同步收掉重复帮办「${o.ask.slice(0, 28)}」`);
      }
    }
    save();
  } else if (changed) {
    save();
  }
  return changed;
}

export function sweepDuplicateOpenEventOffers(now = Date.now()): number {
  const f = load();
  const usedRecent = f.items.filter((o) => o.used && now - o.at < offerTtlMs(o));
  const open = f.items
    .filter((o) => !o.used && o.gatedByTodoOfferId === undefined && now - o.at < offerTtlMs(o))
    .sort((a, b) => (b.weight ?? 2) - (a.weight ?? 2) || b.at - a.at);
  let retired = 0;
  const kept: EventOffer[] = [];
  for (const o of open) {
    const refPool = [...usedRecent, ...kept];
    const asked = { asks: refPool.map((x) => x.ask), tasks: refPool.map((x) => x.task) };
    const dup = duplicateOfferReason({ ask: o.ask, task: o.task, deliverTodo: o.deliver?.todo }, asked);
    if (dup) {
      o.used = true;
      retired++;
      console.log(`[提议·去重巡检] 「${o.ask.slice(0, 28)}」与已有/已处理帮办「${dup.slice(0, 28)}」重复 → 自动收掉`);
    } else {
      kept.push(o);
    }
  }
  if (retired > 0) save();
  return retired;
}

export function resetEventOffersForTest(f: OfferFile = { items: [], lastOfferAt: 0 }): void { cache = { items: [...f.items], lastOfferAt: f.lastOfferAt }; persist = false; }
