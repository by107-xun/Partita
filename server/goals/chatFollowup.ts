import { cleanWhat, WHAT_MIN_OVERLAP, whatOverlap } from "../judge/todoJudge";
import { clearPendingIf } from "../state/askState";
import { closeTodo, editTodo, todoById, lastManualDecisionAt, lastTaskChangeAt, openTodos, reopenedSuppressesEvidence, setTodoTimeFromCard } from "../todos";
import { isAssumedOrPeriodEndPhrase, isFutureFixedScheduleBlockedFromDone } from "../todoLogic";
import { pendingOffers, resolveOfferItem } from "../screenrec/offers";
import { openEventOffers, otherTookIt, retireEventOffer } from "./eventOffers";
import { chatLabelOf, completionIsConditional, directInfoSubmissionLine, sentAndAckedSince, sharesActionVerbDone } from "./ownDone";
import { progressFor } from "./eventTracking";
import { taskConditions } from "./taskConditions";
import { conflictsWithResult, insufficientSessionEvidence, sessionClaim } from "./resultReceipt";
import { actionFits, auxiliaryStepCannotDischargeCore, combinedReport, nearEvent, ownAssertion, ownerCorrection, ownerScheduleChange, partialAttendance, reportedAction, resultFor, sessionFor, simpleAttendance, supportedParaphrase, uniqueReport } from "./taskEvidence";
import { currentReply, forwardedChat, ownLineClaims } from "./ownLine";
import { privacyOn } from "../privacy";
import { appAtDayKey, appHm, appMdHm } from "../timezone";
import { DEFAULT_HOUR, groundedDueAt, clockOnTodoDay, clockWithoutDay, quoteDayOnly, relativeDurationAt, resolveDay, splitWhen, dueFromBareClock, dueFromQuote, findTimeSpan } from "../judge/todoJudge";
import { hasExplicitClockTime } from "../context/groundingPacket";
import { sameChatAs } from "../todoMerge";
import { distinctRequesterConflict, distinctTimeWindowConflict, fromNote, resolveAuthoritativeLineSource, richFromNote } from "../todoSame";
import { sharesWords } from "../judge/listenJudge";
import { sharesCrossChatTopic } from "./crossChatContext";
import { chatEvidence } from "../observed/store";
import { eventCardState, type EventCard } from "../observed/eventCards";
import { ownerAliases } from "../ownerAliases";
import { textMentionsPersonAlias } from "../personAliasGraph";
import { isReceivedLine, noteReceived } from "../tickets/received";
import { logProof } from "../tickets/proofs";
import { DELIVERABLE_EXT, DRAFT_FILENAME_RE, deliverableMismatch, distinctiveAcronyms, distinctiveTokens, groupTopicMatches, ownSentFiles, peerSentFiles, scoreTodoForFile, sentDoneFor, sentFor } from "./sentDone";
import { sharedClue } from "../readyFiles";
import { resolveScheduleAnchorTime } from "../context/groundingPacket";
import { requestedByPeer, recipientAliases, deliveryMilestone, fileMilestoneUpdates, uniqueGroupId } from "./deliveryEvidence";
import { timetable } from "../schedule/store";
import { calendarEntries } from "../phone/calendarAgenda";
import {
  type DivisionLedger,
  extractNumberedDivisionSlots,
  extractPrimaryDivisionSlots,
  forbiddenPeerDivisionMutation,
  formatDivisionForPrompt,
  isPeerAckDownstreamHandoff,
  isPeerFirstPersonCommitment,
  ledgerFromTodo,
  stripPeerDownstreamClauseForNotYet,
} from "./taskDivision";

export interface FollowItem {
  ref: number;
  kind: "todo" | "offerItem" | "eventOffer";
  id: number | string;
  idx?: number;
  what: string;
  quote: string;
  hasDue: boolean;
  dayOnlyDue?: boolean;
  dueAt?: string;
  createdAt?: number;
  protectedUntil?: number;
  timeOnly?: boolean;
  presenceAt?: number;
  sessionEndedAt?: number;
  clue?: string;
  crossChat?: boolean;
  requesters?: string[];
  recipient?: string;
  destination?: boolean;
  division?: DivisionLedger;
  originNote?: string;
}
const MAX_ITEMS = 8, MAX_CROSS_TOPIC = 5, TODO_WINDOW_MS = 7 * 24 * 3600_000, SESSION_TODO_WINDOW_MS = 30 * 24 * 3600_000, CLUE_LOOKBACK_MS = 3 * 86_400_000;
const GENERIC_TOPIC_NOISE = /(?:明天|明早|后天|今天|今晚|昨晚|昨天|上午|下午|中午|晚上|早上|清晨|凌晨|本周|下周|这周|周[一二三四五六日天]|礼拜[一二三四五六日天]|星期[一二三四五六日天]|\d{1,2}月\d{1,2}[日号]|\d{1,2}[:：]\d{2}|[0-9零〇一二两三四五六七八九十]+(?:点半?|时|分|号|月|日)|参加|参与|进行|前往|过去|回来|通知|提醒|要求|安排|事情|任务|一下|记得|需要|可以|已经|大家|所有|同学|老师|师兄|师姐|师弟|师妹|老板|班委|群里|微信|回复|收到|好的|提前|按时)/g;
const DONE_REPLY_NOTICE = /(?:投|签|交|填|办|做|发|寄|考|测|核|看|改|报|领|取|还)完.{0,12}(?:回|扣|打|发|说|报|接龙|1)|已(?:投|签|交|填|办|完成).{0,10}(?:回|扣|打|接龙|1)|完成.{0,8}(?:回|扣|打|接龙|1)|接龙.{0,10}(?:完|已)/;
const SHORT_CONFIRM_REPLY = /^(?:[1１]|已.{0,6}|[√✓✔]|ok|好的|收到|投了|签了|去了|交了|填了|办了|搞定|完成)/i;
const EVENT_DONE_PAIRS: readonly { done: RegExp; target: RegExp }[] = [
  { done: /(?:考|测)(?:完|好|过|结束)/, target: /考试|期末|期中|测验|笔试|机试/ },
  {
    done: /(?:(?:汇报|答辩|演讲|展示|宣讲|路演|试讲|上台|讲演)(?:已经?|都|刚|总算|终于)?(?:做|讲|展|演|弄|搞)?(?:完|好|过|结束|搞定|(?:熬|挺|扛|度)过去)|(?:总算|终于|刚刚?|已经?|也|都)(?:讲|演|展|答辩|汇报)(?:完|好|过)(?:了|啦)|(?:讲|汇报|答辩|展示|上台)完(?:了|啦)|下台(?:了|啦)|把.{0,12}(?:汇报|答辩|演讲|展示|考试|面试|上台)(?:熬|挺|扛|度)过去(?:了|啦))/,
    target: /汇报|答辩|上台|演讲|展示|宣讲|路演|试讲|开题|预答辩|中期检查|\bpre\b|presentation/i,
  },
  { done: /开完(?:会|了)|散会了|会开完了/, target: /开会|会议|例会|周会|组会|研讨|讨论会|评审/ },
  { done: /上完(?:课|了)|下课了|课上完了/, target: /上课|课程|讲座|实验课/ },
  { done: /面完(?:试|了)|面试完/, target: /面试/ },
  { done: /签完(?:到|了)|补签完/, target: /签到|补签/ },
  { done: /投完(?:票|了)/, target: /投票/ },
  { done: /填完(?:表|了)/, target: /填表|填写|报名表|问卷|表格/ },
  { done: /(?:取|拿|领)(?:完|回|好|到|走)?(?:了)?(?:快递|包裹|取件)|(?:快递|包裹)(?:已经?|刚)?(?:取|拿|领)(?:完|回|好|到)?了|(?:快递|包裹)拿到手了/, target: /快递|包裹|驿站|取件|快递柜|丰巢/ },
  { done: /(?:寄|发)(?:完|出|走|掉)?(?:了)?(?:快递|包裹)|(?:快递|包裹)(?:已经?|刚)?寄(?:完|出|走|掉)了/, target: /寄快递|寄件|邮寄|寄出/ },
  { done: /(?:交|提交)(?:完|好|上|上去)?(?:了)?(?:作业|报告|材料|论文|ppt|课件)|(?:作业|报告|论文|材料)(?:已经?|刚)?(?:交|提交)(?:完|好|上|上去)?了/i, target: /作业|报告|论文|ppt|课件|雨课堂|学习通/i },
  { done: /打印(?:完|好|出来)了|(?:材料|文件|表|资料)(?:已经?|刚)?打印(?:完|好|出来)了/, target: /打印|复印|纸质/ },
  { done: /(?:盖|签)(?:完|好)?(?:章|字)了|(?:章|字)盖好了/, target: /盖章|签字|审批/ },
  { done: /(?:带去|改去|改吃|刚吃完|吃完了|在吃).{0,8}(?:海底捞|火锅|烧烤|烤肉|夜宵|宵夜|饭|餐|面|粉|菜)|(?:海底捞|火锅|烧烤|烤肉|夜宵|宵夜).{0,10}(?:吃饱|结账|买单|够吃)/, target: /(?:吃(?:饭|烧烤|火锅|海底捞|烤肉|夜宵|宵夜|早饭|午饭|晚饭|拉面|串|顿)|约饭|聚餐)/ },
];
const STEM_DUE_LEAD_MS = 30 * 60_000;
const STEM_DUE_PAST_MS = 24 * 3600_000;

export function isOwnerPhoneMaterial(from: string): boolean {
  return /^手机(?:拍的照片|相册分享|截图|递来的文件|分享的文件)/.test(from.trim());
}

export function isSessionSummarySource(from: string): boolean {
  return /^(?:课堂纪要|会议纪要)/.test(from.trim());
}

function isGroupSource(from: string): boolean {
  return /^(?:微信|飞书|钉钉|企微|企业微信)?群[「·]|群聊/.test(from.trim());
}

function privateChatName(from: string): string {
  const m = /^(?:微信|飞书|钉钉|企微|企业微信)·(.+)$/.exec(from.trim());
  return m?.[1]?.split(/[-—_（(\s]/)[0]?.replace(/[\d.]+$/, "") ?? "";
}

const NEXT_EVENT_CONTRAST_TAIL = /[，,。；;！!\s]+(?:(?:下周|明天|后天|本周|这周|周[一二三四五六日天]|星期[一二三四五六日天]|接下来|后面|剩下|之后)(?:就剩|只剩|还有|再应付|再准备|就是).{0,32})$/;

export function stripUnrelatedNextEventClause(text: string): string {
  const s = String(text || "").trim();
  if (!s) return s;
  const trimmed = s.replace(NEXT_EVENT_CONTRAST_TAIL, "").trim();
  if (trimmed && trimmed !== s && EVENT_DONE_PAIRS.some((p) => p.done.test(trimmed))) {
    return trimmed;
  }
  return s;
}

export function matchesEventCompletion(text: string, target: string, dueAt?: string, now?: number): boolean {
  const body = stripUnrelatedNextEventClause(text.replace(/^[^：:\n]{1,24}[：:]/gm, " "));
  if (NOT_YET.test(body)) return false;
  const hit = EVENT_DONE_PAIRS.some((p) => p.done.test(body) && p.target.test(target));
  if (!hit) return false;
  if (dueAt && now !== undefined) {
    const dueMs = Date.parse(dueAt);
    if (Number.isFinite(dueMs) && (dueMs > now + STEM_DUE_LEAD_MS || dueMs < now - STEM_DUE_PAST_MS)) return false;
  }
  return true;
}

function stripSpeaker(s: string): string {
  const m = /^([^：:\n]{1,20})([：:])/.exec(s);
  if (!m) return s;
  const head = m[1], rest = s.slice(m[0].length);
  if ((head.includes("（") && !head.includes("）")) || (head.includes("(") && !head.includes(")"))) return s;
  if (/(?:^|[^\p{L}\d.])(?:[01]?\d|2[0-3])$/u.test(head) && /^[0-5]\d(?:\D|$)/.test(rest)) return s;
  return rest;
}

export function sharesConcreteTopic(a: string, b: string): boolean {
  const clean = (s: string) => stripSpeaker(s).replace(GENERIC_TOPIC_NOISE, " ");
  return sharesWords(clean(a), clean(b)) || sharesCrossChatTopic(a, b);
}

export function namesChatPerson(from: string, text: string): boolean {
  const who = privateChatName(from);
  if (who.length < 2) return false;
  if (text.includes(who)) return true;
  const zh = who.match(/[\u4e00-\u9fff]{2,6}/g) ?? [];
  if (zh.some((part) => text.includes(part))) return true;
  const en = who.match(/[A-Za-z]{4,16}/g) ?? [];
  if (en.some((part) => text.toLowerCase().includes(part.toLowerCase()))) return true;
  return textMentionsPersonAlias(text, who);
}

export function originSourcesOf(originNote: string): string[] {
  const out: string[] = [];
  const add = (s?: string) => {
    const clean = String(s ?? "").trim();
    if (clean && !out.includes(clean)) out.push(clean);
  };
  const first = fromNote(originNote);
  add(resolveAuthoritativeLineSource(first.from, first.quote).authoritativeFrom);
  for (const line of String(originNote ?? "").split(/\r?\n/).slice(1)) {
    const trimmed = line.replace(/^又提到[：:]\s*/, "").trim();
    if (!trimmed) continue;
    const parsed = fromNote(trimmed);
    add(resolveAuthoritativeLineSource(parsed.from, parsed.quote).authoritativeFrom);
  }
  return out;
}

export function otherPersonCandidates(from: string, what: string): string[] {
  const who = privateChatName(from);
  if (who.length < 2) return [];
  const at = what.indexOf(who);
  if (at < 0) return [];
  const after = what.slice(at + who.length), before = what.slice(0, at);
  if (/^[和跟、]/.test(after)) return [after.slice(1, 4), after.slice(1, 3)];
  if (/[和跟、]$/.test(before)) return [before.slice(-4, -1), before.slice(-3, -1)];
  return [];
}

function restAsked(from: string, what: string, sinceMs: number, now: number): boolean {
  const cands = otherPersonCandidates(from, what);
  if (!cands.length) return true;
  return cands.some((c) => chatEvidence(c, sinceMs, now, 100).some((x) => x.text.startsWith("我（主人自己）") && sharesWords(x.text, what)));
}

function cardLinkForTodo(todoId: number, what: string, src: string, from: string, cards: readonly EventCard[]): { clue?: string; crossHere: boolean } {
  const key = `todo:${todoId}`;
  const card = cards.find((c) => !c.notMine && (
    c.sources.some((s) => s.key === key) ||
    (!!src && c.sources.some((s) => s.where === src) && whatOverlap(c.title, what) >= WHAT_MIN_OVERLAP)
  ));
  if (!card) return { crossHere: false };
  const others = card.sources.map((s) => s.title).filter((t) => t && t !== what).slice(0, 2);
  const parts = [`事项「${card.title}」`];
  if (others.length) parts.push(`关联：${others.join("；")}`);
  if (src && src !== from) parts.push(`原记于${src}`);
  const crossHere = !!from && !isGroupSource(from) && (
    card.sources.some((s) => s.where === from) ||
    (card.direct ?? []).some((d) => d.where === from)
  );
  return { clue: parts.join("，"), crossHere };
}

function recentTopicClue(from: string, what: string, quote: string, now: number): string | undefined {
  const label = chatLabelOf(from);
  if (!label) return undefined;
  const q = quote.replace(/\s+/g, "");
  try {
    const hits = chatEvidence(label, now - CLUE_LOOKBACK_MS, now, 80)
      .map((x) => x.text.replace(/\s+/g, " ").trim())
      .filter((t) => t && (!q || !t.replace(/\s+/g, "").includes(q)) && sharesWords(t.replace(/^[^：:]{1,20}[：:]/, ""), what));
    if (!hits.length) return undefined;
    return `前文提过：${[...new Set(hits)].slice(-2).map((t) => t.slice(0, 36)).join(" / ")}`;
  } catch { return undefined; }
}

export function openItemsFrom(from: string, now = Date.now(), material = "", recentLines: readonly string[] = [], groupId = "", batch: readonly string[] = recentLines, capturedAt = now): FollowItem[] {
  const aliases = recipientAliases(groupId);
  const out: Omit<FollowItem, "ref">[] = [];
  const cards = (() => { try { return eventCardState().cards; } catch { return []; } })();
  const mine = (src: string, what: string, quote: string) =>
    (!!src && (src === from || sameChatAs(from, material, { what, quote, from: src }))) || namesChatPerson(from, `${what} ${quote}`);
  const ownerLines = recentLines.filter((l) => l.trim().startsWith("我（主人自己）"));
  const ownerRepliedHere = ownerLines.length > 0;
  const phoneSubmitted = isOwnerPhoneMaterial(from);
  const sessionSource = isSessionSummarySource(from);
  const windowMs = sessionSource ? SESSION_TODO_WINDOW_MS : TODO_WINDOW_MS;
  const ownerText = ownerLines.join("\n");
  const recentText = recentLines.join("\n");
  const crossOwnerCands: Omit<FollowItem, "ref">[] = [];
  const timeline: Omit<FollowItem, "ref">[] = [];
  const assertions = batch.map(ownAssertion).filter(Boolean);
  const actions = batch.map(reportedAction).filter(Boolean);
  const exactEvidence = new Set<Omit<FollowItem, "ref">>();
  const crossOtherCands: Omit<FollowItem, "ref">[] = [];
  for (const t of openTodos(80)) {
    if (t.origin === "residue" || reopenedSuppressesEvidence(t, capturedAt) || t.originNote.includes("仅本机")) continue;
    const createdMs = Date.parse(t.createdAt);
    const dueMs = Date.parse(t.dueAt);
    if (now - createdMs > windowMs && !(dueMs >= now - TODO_WINDOW_MS)) continue;
    const parsed = fromNote(t.originNote);
    const rich = richFromNote(t.originNote);
    const src = rich.from ?? parsed.from ?? "";
    const allSources = originSourcesOf(t.originNote);
    const quote = rich.quote || parsed.quote;
    const recipient = allSources.map(source => aliases.get(source)).find(n => n && requestedByPeer(t.what, quote, n));
    const directMine = allSources.some((s) => mine(s, t.what, quote)) || (!!src && mine(src, t.what, quote)) || namesChatPerson(from, `${t.what} ${quote}`);
    const linked = cardLinkForTodo(t.id, t.what, src, from, cards);
    const targetText = `${t.what} ${quote}`;
    const originLabel = src || (t.origin === "told" ? "对话/口头记录" : "待办清单");
    const clue = linked.clue ?? (directMine ? recentTopicClue(from, t.what, quote, now) : `跨来源关联（原记于${originLabel}）`);
    const progress = progressFor(t, now);
    const COARSE_PLACEHOLDER_HMS = new Set([DEFAULT_HOUR, "10:00", "14:00", "18:00", "20:00", "23:59"]);
    const dayOnlyDue = !!t.dueAt
      && Number.isFinite(dueMs)
      && COARSE_PLACEHOLDER_HMS.has(appHm(dueMs))
      && !hasExplicitClockTime(`${t.what} ${t.originNote}`);
    const div = ledgerFromTodo(t.what, t.originNote);
    const hasDiv = div.ownerSlots.size > 0 || div.peerSlots.size > 0;
    const entry: Omit<FollowItem, "ref"> = {
      ...(progress?.presenceAt ? { presenceAt: progress.presenceAt } : {}),
      ...(progress?.sessionEndedAt ? { sessionEndedAt: progress.sessionEndedAt } : {}),
      kind: "todo", id: t.id, what: t.what, quote, hasDue: !!t.dueAt, ...(dayOnlyDue ? { dayOnlyDue: true } : {}), dueAt: t.dueAt, createdAt: createdMs, protectedUntil: lastTaskChangeAt(t.originNote),
      ...(rich.requesters.length ? { requesters: rich.requesters } : {}),
      ...(recipient ? { recipient, clue: "当前私聊对象即原群发布人「" + recipient + "」。核对实际收件人和交付要求。" } : { clue }),
      ...(allSources.includes(from) ? { destination: true } : {}),
      ...(!directMine ? { crossChat: true } : {}),
      ...(hasDiv ? { division: div } : {}),
      ...(t.originNote ? { originNote: t.originNote } : {}),
    };
    if (progress?.conflict && !directMine) continue;
    if (ownerRepliedHere && batch.some(line => resultFor([entry], line, capturedAt) || sessionFor([entry], line, capturedAt))) exactEvidence.add(entry);
    if (directMine || linked.crossHere || recipient) {
      out.push(entry);
      continue;
    }
    const peerName = privateChatName(src);
    const samePeerInGroup =
      !t.dueAt &&
      now - createdMs <= 24 * 3_600_000 &&
      isGroupSource(from) &&
      peerName.length >= 2 &&
      recentLines.some((l) => l.trim().startsWith(`${peerName}：`) || l.trim().startsWith(`${peerName}:`));
    const peerUploadedFiles = isGroupSource(from) ? peerSentFiles(recentLines) : [];
    const peerRelayedOwnerFile =
      peerUploadedFiles.length > 0
      && groupTopicMatches(t.what, chatLabelOf(from))
      && peerUploadedFiles.some((pf) => ownerPreviouslySentFile({ id: t.id, originNote: t.originNote }, pf.fileName, []));
    if (!from || (!ownerRepliedHere && !phoneSubmitted && !sessionSource && !samePeerInGroup && !peerRelayedOwnerFile)) continue;
    const groupPeerMatch = isGroupSource(from) && groupTopicMatches(t.what, chatLabelOf(from));
    if (peerRelayedOwnerFile) {
      crossOwnerCands.push(entry);
    } else if (ownerRepliedHere && (exactEvidence.has(entry) || actions.some(a => actionFits(entry, a)) || groupPeerMatch || sharesConcreteTopic(ownerText, t.what) || (quote && sharesConcreteTopic(ownerText, targetText)) || matchesEventCompletion(ownerText, targetText, t.dueAt, now))) {
      crossOwnerCands.push(entry);
    } else if (sharesConcreteTopic(recentText, t.what) || (quote && sharesConcreteTopic(recentText, targetText)) || (phoneSubmitted && matchesEventCompletion(recentText, targetText, t.dueAt, now))) {
      crossOtherCands.push(entry);
    } else if (assertions.some(l => l.length >= 3) && nearEvent(entry, capturedAt, 30, 180)) {
      timeline.push({ ...entry, timeOnly: true });
    }
  }
  const directAction = (x: Omit<FollowItem, "ref">) => exactEvidence.has(x)
    || (actions.some(a => actionFits(x, a)) && nearEvent(x, capturedAt));
  crossOwnerCands.sort((a, b) => Number(directAction(b)) - Number(directAction(a)));
  for (const entry of [...crossOwnerCands, ...crossOtherCands].slice(0, MAX_CROSS_TOPIC)) out.push(entry);
  const distance = (x: Omit<FollowItem, "ref">) => Math.abs(Date.parse(x.dueAt!) - capturedAt);
  out.push(...timeline.sort((a, b) => distance(a) - distance(b)).slice(0, 2));
  const MEAL_TARGET_RE = /(?:吃(?:饭|烧烤|火锅|海底捞|烤肉|夜宵|宵夜|早饭|午饭|晚饭|拉面|串|顿)|约饭|聚餐)/;
  const MEAL_EVIDENCE_RE = /(?:海底捞|火锅|烧烤|烤肉|夜宵|宵夜|吃完|改去|带去|改吃|在吃)/;
  for (const o of pendingOffers(now)) {
    const sameOffer = o.source === from || o.items.some((it) => mine(o.source, it.title, it.text));
    if (sameOffer) {
      o.items.forEach((it, idx) => out.push({
        kind: "offerItem",
        id: o.id,
        idx,
        what: it.title,
        quote: it.text,
        hasDue: !!it.when || !!it.dueAt || !!findTimeSpan(it.text, it.atMs),
        ...(it.dueAt ? { dueAt: it.dueAt } : {}),
        createdAt: it.atMs,
      }));
      continue;
    }
    if (!from || (!ownerRepliedHere && !phoneSubmitted && !sessionSource)) continue;
    const probeText = ownerRepliedHere ? ownerText : recentText;
    o.items.forEach((it, idx) => {
      const targetText = `${it.title} ${it.text}`;
      const topicHit = sharesConcreteTopic(probeText, it.title)
        || (it.text && sharesConcreteTopic(probeText, targetText))
        || matchesEventCompletion(probeText, targetText, it.dueAt, now);
      const sameWindowMealHit = MEAL_TARGET_RE.test(targetText)
        && MEAL_EVIDENCE_RE.test(probeText)
        && it.atMs > 0
        && capturedAt >= it.atMs
        && capturedAt - it.atMs <= 5 * 3600_000
        && (!it.dueAt || Math.abs(Date.parse(it.dueAt) - it.atMs) <= 4 * 3600_000);
      if (!topicHit && !sameWindowMealHit) return;
      out.push({
        kind: "offerItem",
        id: o.id,
        idx,
        what: it.title,
        quote: it.text,
        hasDue: !!it.when || !!it.dueAt || !!findTimeSpan(it.text, it.atMs),
        ...(it.dueAt ? { dueAt: it.dueAt } : {}),
        createdAt: it.atMs,
        crossChat: true,
        clue: `跨来源待确认（原记于${o.source}）`,
      });
    });
  }
  for (const e of openEventOffers(now)) {
    if (e.from !== from) continue;
    out.push({ kind: "eventOffer", id: e.id, what: e.task, quote: e.why, hasDue: true });
  }
  const relevance = (x: Omit<FollowItem, "ref">) =>
    (directAction(x) ? 32 : 0) + (x.timeOnly ? -16 : 0) + (x.kind === "todo" ? 16 : 0) + (x.recipient ? 8 : 0) +
    (recentText && sharesConcreteTopic(recentText, x.what) ? 4 : 0) + (x.destination ? 2 : 0) + Number(x.hasDue);
  return out.map(item => ({ item, rank: relevance(item) }))
    .sort((a, b) => b.rank - a.rank || (a.item.createdAt ?? 0) - (b.item.createdAt ?? 0) || Number(a.item.id) - Number(b.item.id))
    .map(r => r.item).slice(0, MAX_ITEMS).map((x, i) => ({ ...x, ref: i + 1 }));
}

export function followupPrompt(items: readonly FollowItem[], from = ""): string {
  const group = isGroupSource(from);
  if (!items.length) return "";
  return `
另外，下面是这个聊天里之前记下 / 问过、还没结的事：
${items.map((x) => {
  const divStr = x.division ? formatDivisionForPrompt(x.division) : "";
  const detail = [
    x.quote ? `当时的原话：${x.quote.replace(/\s+/g, " ").slice(0, 60)}` : "",
    divStr ? `分工归属：${divStr}` : "",
    x.clue ?? "",
  ].filter(Boolean).join("；");
  return `[${x.ref}] ${x.what}${detail ? `（${detail}）` : ""}${x.dueAt ? (x.dayOnlyDue ? `【原定 ${appMdHm(Date.parse(x.dueAt)).split(" ")[0]}（未定具体几点）】` : `【原定 ${appMdHm(Date.parse(x.dueAt))}】`) : x.hasDue ? "" : "【还没定时间】"}`;
}).join("\n")}
看这批新要点：哪件【已经办完 / 已经结了】、哪件【取消了 / 不用做了】、哪件【这回定了时间、补上了具体时段/几点、或明确改期】？原本「未定具体几点」的待办若新消息补充了时段或钟点（如「晚饭吃」「五点后再说」「下午三点」），也记 state="time"；已定具体钟点的待办只采纳已确定的新安排，when 只抄改后/补上的时间，quote 抄整句。试探、另一个活动、复述旧安排都跳过。延期但事情仍要办，不算取消。
· 严防跨聊/他人私事误判 cancelled：若待办原记于别的群或别的私聊，别人在无关私聊里说【他自己组里/他公司/他老板/他那边的汇报、开会、活动取消了】，绝不是取消主人的待办；群聊里别人说【他自己去不了/请假/撞时间】只是他个人缺席，也不算取消主人的待办；疑问句（「取消了吗？」）、否定句（「没取消」）或假设句（「要是取消就好了」）均不算 cancelled。
必须有【这批要点里】的原话为证。这些算办完：
· 对方说「收到了」「已经盖好了」「不用了」，或者他说「交了」「发你了」
· 他发了具体交付文件（或发了成品视频/交付说明，如「这边是试剪的作品」「这里是某某的表格/文档/报告」「麻烦查收」），且对方已确认收到/认可（如「OK」「差不多这样」「好 我知道了」），并完成了约定的报价/答复项 → 只把对得上的那一条标 done（不要连带把同聊天里另一项还没交的待办也标 done）；只发裸文件没有说明、或明确写了「草稿 / 先发一版看看 / 还没做完」的不算 done
· 对方要他查 / 回答 / 确认一件事，他已经把答案告诉对方了（查不到、不行也是答案）
· 这件事是去问某人、找某人，这批里他已经问了或者对方已经答了；要问几个人的，要都问到才算
· 这件事是他要看 / 算 / 研究某个东西，这批里他已经在说看完的结论和具体情况
· 对方让发具体信息（如「发下姓名学号」「报手机号 / 邮箱」），哪怕前面带一句「看下有没有问题，然后发下姓名学号」，只要「我（主人自己）」在聊天里直接把对应的姓名学号 / 手机号 / 邮箱发出来了（且没提出要修改或还没看），就算 done
· 跨聊天里「我（主人自己）」明确说到「给/帮某人干完活就回了 / 弄完了 / 办完了 / 调好了」，且该人名下只有这一条近期未结待办（不是还没干或打算以后去干），算 done
只是「好的」「嗯」「知道了」不算办完；只是还在商量、说「一会去」「我看看」也不算。
· 复合待办必须区分【核心义务】和【附属动作】：含「汇报 / 答辩 / 上台展示 / 考试 / 面试」等核心义务且附带「到场手签 / 签到 / PPT发群」的待办，只完成签到、代签（对方说「帮我签下」后他回「签了」）、到场或发稿不算 done；只有核心义务本身做完才算 done。
· 按组/按号轮流汇报或答辩时，对话里若提到「这周轮不到 / 今天只到第X组 / 还没轮到 / 下周再讲」，属于顺延未轮到，绝不能标 done。
这件事可能是别的聊天里记下的，只要说的是同一件事就算。${group ? `
这是群聊：
· 公共活被【别人】接下了（「我来吧」「我弄好发群里」「这个我加好了」）→ state 写 taken，quote 抄那个人那句。他自己接的不算 taken，就留着不写；别人只是在问、在说做不了，也不算。
· 小组分工交接：若主人已把负责的那部分文件发在群里，负责下游整合/排版的群友回「收到收到 我明天下午前整合好发群里」→ 这是主人分工部分已交付完毕，标 **done**，绝不能把群友自己的下游任务（「待整合格式」）或群友自己的时间写进 detail/time；明确归他人负责的分工，未经重新分工给主人且主人同意接受，绝不可改派给主人。
· 群里大家各自要做的事（签到、投票、填表等），别的群友单说他自己「签完了 / 已投 / 填好了」不算主人办完；只有「我（主人自己）」说的、点名对主人说的、或明确全员收齐结束了才算 done。
· 群里发了「投完 / 签完 / 办完后回复 1 或接龙」这类结项统计，且「我（主人自己）」回了「1」或接了龙，算 done；但若是未来活动的报名（「能参加的回复 1」/ 报名接龙），回「1」只是报名，不算办完。` : ""}
还没办完，但这批要点补上了这件事的具体内容（具体是哪份东西、交给谁、在哪）→ state 写 detail，what 写补上之后这件事的完整说法，只用这批要点和原来那件事里有的词。
在同一个 JSON 里加一项 "followups":[{"ref":编号,"state":"done 或 cancelled 或 time 或 detail${group ? " 或 taken" : ""}","what":"<state 是 detail 时写，否则空>","when":"<state 是 time 时，原话里说的那个时间，一字不改；否则空字符串>","quote":"<这批要点里的那句原话，一字不改照抄>"}]；都没有就 "followups":[]。`;
}

const CANCEL_SAID = /不用|不去|不来|不要|不做|不弄|不办|不考|不上|不参加|不需要|没必要|算了|取消|别弄|别做|不(?:太|是太|大|怎么)?方便|方便不了|过不去|去不了|来不了|赶不过去|赶不上|抽不开身|抽不出(?:时间|空)|走不开|腾不出(?:时间|空)|没(?:有)?(?:空|时间)|时间(?:冲突|不合适|对不上|排不开|撞了?)|撞时间|撞车|参加不了|参与不了|配合不了|婉拒|拒绝|这次先不|先不了|这次就不|就不(?:去|来|参加|过去)了?|改天再?|下次再?|以后有机会再?|只能线上|保持线上|倾向(?:于)?线上|还是走?线上/;
const CANCEL_RESCHEDULE = /改期|延期|推迟|顺延|改到|挪到/;
const CANCEL_NEGATED = /(?:没|没有|未|不会|不|别)(?:取消|停办|停开|停课|作废)|取消不了|还是照常|照旧|正常(?:进行|举行|开|上|办)/;
const CANCEL_QUESTION = /[?？]|(?:取消|停办|不办|不用去|不去了|不考|不上|不做了)(?:了)?(?:吗|嘛|没|了没|么)[。!！~]*$|是不是(?:取消|不用|不办|不去)|会不会取消/;
const CANCEL_HYPOTHETICAL = /(?:^|[，,。；;\s])(?:如果|要是|假如|万一|希望|但愿)|(?:差点|还)以为.{0,12}(?:取消|不用|不办)|(?:可能|大概|估计|也许|应该)会?(?:取消|停办|不办)/;
const GROUP_PEER_PERSONAL_EXCUSE = /(?:^|[，,。；;\s])我(?:这边|个人|明天|今天|今晚|下午|上午|晚上)?(?:实在|真|真的)?(?:去不了|来不了|过不去|赶不过去|赶不上|抽不开身|抽不出|走不开|腾不出|没空|没时间|时间冲突|撞时间|撞车|参加不了|参与不了|配合不了|不方便|不太方便|不是太方便|不去了|不来了|请假|先不了|就不(?:去|来|参加)了?)/;
const EVENT_WIDE_CANCEL = /(?:活动|会议|组会|例会|课|课程|汇报|答辩|考试|比赛|聚餐|安排|行程|通知|今天|明天|这周|本周|下周|全员|大家|全部|整体).{0,6}(?:取消|停办|停开|停课|作废|解散|不用(?:做|弄|办|交|来|去|参加)了)|(?:取消|停办|停开|停课|作废)了/;
const PEER_OWN_AFFAIR_RE = /(?:我|我们|咱|咱们)(?:组里|组内|小组|团队|课题组|部门|公司|实验室|老板|导师|领导|班里|班上|这边组|那边的?组)|(?:我自己的?|我的)(?:组|汇报|会|例会|组会|课|项目|任务|活|答辩|工作)|(?:他们|他|她)(?:组里|组内|小组|团队|部门|公司|那边)/;
const OWNER_ABOUT_OTHER_CANCEL = /(?:他|她|他们|她们|人家|对方|朋友|室友|同事)(?:那边|组里|组内|小组|公司|团队)?的?.{0,8}(?:取消|不办|不用|不去了)/;
const GENERIC_EVENT_CATEGORY_TOKENS = new Set([
  "汇报", "开会", "会议", "例会", "组会", "上课", "课程", "考试", "测验", "活动", "聚餐", "吃饭", "约饭",
  "面试", "答辩", "讲座", "任务", "作业", "报告", "比赛", "值班", "排班", "上班", "讨论", "演讲", "展示",
  "打卡", "签到", "投票", "填表", "表格", "文档", "文件", "材料", "项目", "方案", "计划", "安排", "事情",
  "通知", "小组", "同学", "老师", "工作", "实习", "兼职", "培训", "演出", "直播", "视频", "剪辑", "出差",
  "旅行", "聚会", "见面", "沟通", "对接", "本人", "负责", "上台", "组员", "学号", "姓名", "补全", "准备",
]);

export function specificCancelTokensOf(what: string): string[] {
  const out = new Set<string>();
  const raw = String(what ?? "");
  for (const m of raw.matchAll(/\d{1,2}\.\d{1,2}|\d{1,2}月\d{1,2}[日号]?|第?[0-9一二三四五六七八九十]+(?:组|章|节|期|轮|次|号楼?)|[A-Za-z0-9]{3,16}/g)) {
    const tok = m[0].toLowerCase();
    if (!/^\d{1,2}[:：]\d{2}$/.test(tok)) out.add(tok);
  }
  for (const ac of distinctiveAcronyms(raw)) out.add(ac.toLowerCase());
  const stripped = raw.replace(GENERIC_TOPIC_NOISE, " ");
  for (const seg of stripped.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    if (GENERIC_EVENT_CATEGORY_TOKENS.has(seg)) continue;
    for (let i = 0; i + 2 <= seg.length; i++) {
      const bi = seg.slice(i, i + 2);
      if (!GENERIC_EVENT_CATEGORY_TOKENS.has(bi)) out.add(bi);
    }
  }
  return [...out];
}

export function validCancelQuote(
  item: FollowItem,
  quote: string,
  points: readonly string[],
  before: readonly string[] = [],
  from = "",
  now?: number,
  aliases: readonly { alias: string }[] = (() => { try { return ownerAliases(); } catch { return []; } })(),
): boolean {
  const q = quote.trim();
  const body = stripSpeaker(q).trim();
  if (!body || !CANCEL_SAID.test(body)) return false;
  if (CANCEL_RESCHEDULE.test(body) || CANCEL_NEGATED.test(body) || CANCEL_QUESTION.test(body) || CANCEL_HYPOTHETICAL.test(body)) {
    return false;
  }

  const isOwner = q.startsWith("我（主人自己）");
  const speakerMatch = /^([^：:\n]{1,20})[：:]/.exec(q);
  const speaker = speakerMatch && !isOwner ? speakerMatch[1].trim() : "";
  const isPhoneOrSession = isOwnerPhoneMaterial(from) || isSessionSummarySource(from);
  const namesOwner = aliases.some((a) => a.alias.trim().length >= 2 && body.replace(/@所有人/g, "").includes(a.alias.trim()));

  if (isGroupSource(from) && !isOwner && !isPhoneOrSession) {
    if (GROUP_PEER_PERSONAL_EXCUSE.test(body) && !EVENT_WIDE_CANCEL.test(body) && !namesOwner) {
      return false;
    }
  }

  const sq = (s: string) => s.replace(/\s+/g, "");
  const qSq = sq(q);
  const idx = points.findIndex((p) => { const ps = sq(p); return ps.includes(qSq) || qSq.includes(ps); });
  const specTokens = specificCancelTokensOf(item.what);
  const hasSpecificMatch = (text: string): boolean => {
    const low = text.toLowerCase();
    return specTokens.some((tk) => low.includes(tk));
  };

  const priorPool = [...before.slice(-16), ...(idx >= 0 ? points.slice(Math.max(0, idx - 12), idx) : [])];
  const nonOwnerPrior = priorPool.filter((ln) => !ln.trim().startsWith("我（主人自己）"));
  const threadHasPeerOwnAffair = PEER_OWN_AFFAIR_RE.test(nonOwnerPrior.slice(-12).map(stripSpeaker).join(" "));

  if (!isOwner && !isPhoneOrSession) {
    const peerPrior = speaker
      ? priorPool.filter((ln) => ln.trim().startsWith(`${speaker}：`) || ln.trim().startsWith(`${speaker}:`))
      : nonOwnerPrior;
    const peerCtx = [...peerPrior.slice(-12).map(stripSpeaker), body].join(" ");
    if (PEER_OWN_AFFAIR_RE.test(peerCtx)) {
      const addressesOwnerTask = /(?:你们|你的|你那个|你负责的)/.test(body) || namesOwner;
      if (!addressesOwnerTask && !hasSpecificMatch(body)) return false;
    }
  } else if (isOwner) {
    if (OWNER_ABOUT_OTHER_CANCEL.test(body) && !/(?:我也|我们|我负责|我那个|我不用|不用去|不用做)/.test(body)) {
      return false;
    }
  }

  if (item.crossChat) {
    if (!isOwner && !isPhoneOrSession && !item.recipient) return false;
    const nearbyLines = idx >= 0
      ? points.slice(Math.max(0, idx - 2), Math.min(points.length, idx + 3))
      : [q];
    const sameSideLines = isOwner
      ? nearbyLines.filter((ln) => ln.trim().startsWith("我（主人自己）"))
      : isPhoneOrSession
        ? nearbyLines
        : nearbyLines.filter((ln) => !speaker || ln.trim().startsWith(`${speaker}：`) || ln.trim().startsWith(`${speaker}:`));
    const ctxText = (sameSideLines.length ? sameSideLines : [q]).map(stripSpeaker).join(" ");
    const target = `${item.what} ${item.quote}`;

    if (item.recipient && !isOwner && !isPhoneOrSession) {
      return hasSpecificMatch(ctxText) || sharesConcreteTopic(ctxText, target);
    }

    if (isOwner) {
      const topicHit = hasSpecificMatch(ctxText) || sharesConcreteTopic(ctxText, target);
      if (!topicHit) return false;
      if (threadHasPeerOwnAffair) {
        const ownerClaimsMine = /(?:我的|我那个|我这边|我负责的|我们课|咱那个)/.test(ctxText);
        if (!hasSpecificMatch(ctxText) && !ownerClaimsMine) return false;
      }
      return true;
    }

    if (specTokens.length > 0) {
      if (hasSpecificMatch(ctxText)) return true;
      if (item.dueAt && now !== undefined) {
        const dueMs = Date.parse(item.dueAt);
        const nearDue = Number.isFinite(dueMs) && dueMs >= now - 12 * 3600_000 && dueMs <= now + 48 * 3600_000;
        const mentionsDay = /(?:今天|今晚|今早|明天|明早|后天|周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|\d{1,2}[月.]\d{1,2})/.test(ctxText);
        if (nearDue && mentionsDay && sharesConcreteTopic(ctxText, target)) return true;
      }
      return false;
    }

    if (!sharesConcreteTopic(ctxText, target)) return false;
    if (item.dueAt && now !== undefined) {
      const dueMs = Date.parse(item.dueAt);
      const nearDue = Number.isFinite(dueMs) && dueMs >= now - 24 * 3600_000 && dueMs <= now + 48 * 3600_000;
      const mentionsDate = /\d{1,2}[月.]\d{1,2}|下周|周[一二三四五六日天]|星期[一二三四五六日天]|明天|后天|今天/.test(ctxText);
      if (Number.isFinite(dueMs) && !nearDue && !mentionsDate) return false;
    }
  }

  return true;
}
const NOT_YET = /一会|待会|等会|等下|明天|后天|下周|下次|回头|晚点|还没|还要|还得|要去|会记得|我看看|马上|快了/;
const OPENING_OR_START_ONLY_RE = /^(?:(?:我|那我|咱|咱们|马上|这就|现在|刚)?(?:来|来了|来啦|来吧|开|开吧|开搞|开打|开局|上号|上号了|上线|上线了|进队|进队了|进组|进组了|进房|进房了|走|走吧|走了|出发|出发了|在路上|在路上了|到楼下了|刚到|刚坐下))[啦了呀啊哈呢吧!！。.~]*$/i;
const OWNER_BARE_ACK_ONLY_RE = /^(?:好的?|好嘞|行|ok+|okay|嗯+|知道了?|明白|了解|收到|没问题|可以)[啦了呀啊哈呢吧!！。.~]*$/i;

export function isStartOrOpeningOnlyQuote(
  quote: string,
  before: readonly string[] = [],
  points: readonly string[] = [],
): boolean {
  const trimmed = quote.trim();
  const body = stripSpeaker(trimmed).trim();
  if (!body) return true;
  if (OPENING_OR_START_ONLY_RE.test(body)) return true;
  if (trimmed.startsWith("我（主人自己）") && OWNER_BARE_ACK_ONLY_RE.test(body)) {
    const hasDoneTally = [...before, ...points].some((ln) => !ln.trim().startsWith("我（主人自己）") && DONE_REPLY_NOTICE.test(ln));
    if (!hasDoneTally) return true;
  }
  return false;
}
const GROUP_ALL_DONE = /(都|全|全部|大家|全员).{0,6}((签|交|投|办|填|到|收).{0,2}(完|好|齐)|齐了|完了)|名单.{0,5}(齐|收齐|交上)|(已经?|都)?(交上去|报上去|汇总好|收齐了|结束了|截止了|不用再)/;
const GENERIC_DONE_CHARS = /[我你他她它咱们都已经完了好啦的吧呢呀哦嗯哈去来在把给是了过上着也还就再先各自己个人]/g;

const INDIVIDUAL_GROUP_OBLIGATION_RE = /签到|打卡|投票|填表|问卷|报名|作业|考试|测验|汇报|答辩|演讲|提交|论文|报告|PPT|材料/i;
const GROUP_COLLAB_LOCATION_RE = /(?:到达|到了).{0,6}(?:发|给|告诉|报一下).{0,8}(?:定位|位置|地址|房间号?|包厢|包间|门牌)/;

export function validGroupDoneQuote(
  quote: string,
  points: readonly string[],
  aliases: readonly { alias: string }[] = (() => { try { return ownerAliases(); } catch { return []; } })(),
  item?: Pick<FollowItem, "what" | "quote" | "requesters">,
  before: readonly string[] = [],
): boolean {
  const q = quote.trim();
  if (NOT_YET.test(stripUnrelatedNextEventClause(stripPeerDownstreamClauseForNotYet(q)))) return false;
  if (q.startsWith("我（主人自己）")) return true;
  const sq = (s: string) => s.replace(/\s+/g, "");
  const body = q.replace(/^[^：:]{1,20}[：:]/, "");
  const noAtAll = body.replace(/@所有人/g, "");
  if (aliases.some((a) => a.alias.trim().length >= 2 && noAtAll.includes(a.alias.trim()))) return true;
  if (GROUP_ALL_DONE.test(noAtAll)) return true;
  const qSq = sq(q);
  const idx = points.findIndex((p) => { const ps = sq(p); return ps.includes(qSq) || qSq.includes(ps); });
  if (idx > 0 && points.slice(Math.max(0, idx - 2), idx).some((p) => p.trim().startsWith("我（主人自己）"))) return true;
  if (isPeerAckDownstreamHandoff(q)) {
    const prior = [...before.slice(-8), ...(idx >= 0 ? points.slice(0, idx) : points)];
    if (ownSentFiles(prior).length > 0) return true;
  }
  if (item && !INDIVIDUAL_GROUP_OBLIGATION_RE.test(item.what)) {
    const spk = /^([^：:\n]{2,16})[：:]/.exec(q)?.[1]?.trim() ?? "";
    const reqs = new Set<string>(item.requesters ?? []);
    const quoteSpk = /^([^：:\n]{2,16})[：:]/.exec((item.quote ?? "").trim())?.[1]?.trim();
    if (quoteSpk && !quoteSpk.startsWith("我（")) reqs.add(quoteSpk);
    const isRequester = Boolean(spk && [...reqs].some((r) => r === spk || r.includes(spk) || spk.includes(r)));
    if (isRequester) {
      const ownerNearAfter = idx >= 0 && points.slice(idx + 1, Math.min(points.length, idx + 3)).some((p) => p.trim().startsWith("我（主人自己）"));
      const isCollabLoc = GROUP_COLLAB_LOCATION_RE.test(item.what);
      const hasPeerLocationBefore = isCollabLoc && idx > 0 && points.slice(0, idx).some((p) => /(?:二楼|三楼|\d+楼|旁边|对面|门口|定位|位置|发了图片)/.test(p));
      if (ownerNearAfter || hasPeerLocationBefore) return true;
    }
  }
  return false;
}

function actionCharsOf(quote: string): string[] {
  const body = quote.replace(/^[^：:]{1,20}[：:]/, "").replace(/[^\p{Script=Han}]/gu, "").replace(GENERIC_DONE_CHARS, "");
  return [...new Set([...body])];
}

export function ambiguousDoneTarget(item: FollowItem, items: readonly FollowItem[], quote: string, points: readonly string[], from = ""): boolean {
  if (items.length <= 1) return false;
  const peer = chatLabelOf(from) ?? "";
  const stripPeer = (s: string, isChatLine = true) => {
    let r = isChatLine ? stripSpeaker(s) : s;
    if (peer.length >= 2) r = r.split(peer).join(" ");
    return r;
  };
  const acts = actionCharsOf(quote);
  const textOf = (x: FollowItem) => stripPeer(`${x.what} ${x.quote} ${x.clue ?? ""}`, false);
  const myWhat = stripPeer(item.what, false);
  const siblings = items.filter((x) => {
    if (x.ref === item.ref || x.kind !== item.kind) return false;
    const ow = stripPeer(x.what, false);
    if (sharesWords(myWhat, ow)) return true;
    return acts.length > 0 && acts.some((c) => myWhat.includes(c)) && acts.some((c) => ow.includes(c));
  });
  if (!siblings.length) return false;
  const qClean = stripPeer(quote, true);
  const batchClean = points.map((p) => stripPeer(p, true)).join(" ");
  const evLow = `${qClean} ${batchClean}`.toLowerCase();
  const qToks = distinctiveTokens(qClean);
  const bToks = distinctiveTokens(batchClean);
  const myToks = distinctiveTokens(myWhat);
  const myAcronyms = distinctiveAcronyms(myWhat);
  const baseScore = (x: FollowItem): number => {
    const t = textOf(x);
    if (sharesWords(qClean, t)) return 2;
    if (sharesWords(batchClean, t)) return 1;
    return 0;
  };
  const myBase = baseScore(item);
  for (const sib of siblings) {
    const sibWhat = stripPeer(sib.what, false);
    const sibToks = distinctiveTokens(sibWhat);
    const sibAcronyms = distinctiveAcronyms(sibWhat);
    let myUniqScore = 0;
    let sibUniqScore = 0;
    for (const tk of myToks) {
      if (sibToks.has(tk)) continue;
      if (qToks.has(tk)) myUniqScore += 3;
      else if (bToks.has(tk)) myUniqScore += 1;
    }
    for (const tk of sibToks) {
      if (myToks.has(tk)) continue;
      if (qToks.has(tk)) sibUniqScore += 3;
      else if (bToks.has(tk)) sibUniqScore += 1;
    }
    for (const c of acts) {
      const inMy = myWhat.includes(c);
      const inSib = sibWhat.includes(c);
      if (inMy && !inSib) myUniqScore += 3;
      else if (inSib && !inMy) sibUniqScore += 3;
    }
    const myMissingAc = myAcronyms.filter((a) => !sibAcronyms.includes(a) && !evLow.includes(a)).length;
    const sibMissingAc = sibAcronyms.filter((a) => !myAcronyms.includes(a) && !evLow.includes(a)).length;
    const mySpec = myUniqScore - myMissingAc * 4;
    const sibSpec = sibUniqScore - sibMissingAc * 4;
    const clearByUnique = myUniqScore > 0 && mySpec > sibSpec;
    const clearByBase = myUniqScore === 0 && sibUniqScore === 0 && myMissingAc === 0 && myBase > baseScore(sib);
    if (!clearByUnique && !clearByBase) return true;
  }
  return false;
}

export interface Followup { deliveryVerified?: boolean; item: FollowItem; state: "done" | "cancelled" | "time" | "taken" | "detail"; quote: string; dueAt: string; evidenceAt?: number;  what?: string;  deliveredFiles?: string[] }

const FILE_DELIVERY_SAID = /(?:这里|这|附件|上面|刚发(?:过去)?的?|发来(?:的)?)(?:是|就是).{0,24}(?:表|表格|文档|文件|数据|分布|报告|PPT|幻灯片|材料|结果|代码|脚本|清单|方案|汇总|图|PDF|Excel|Word|压缩包)|(?:发|传|交|提交)(?:在|到|进|至)?(?:群里?|群内|给你|给您|你|您|过去|一下|出来|上去)?[了啦]|(?:整理|做|改|写|跑|汇|整|弄)好[了啦]|麻烦(?:大家|各位|你们|你|您)?(?:查收|看一下|看看|收一下|核对)|请(?:查收|审阅)|(?:大家|各位)(?:看一下|看看)/i;
const FILE_DELIVERY_DRAFT = /草稿|半成品|先看个大概|先发一半|还没(?:做完|弄完|改完|跑完|整理完)|未完成|未定稿|先发个框架|占位/;
const HANDOFF_AFTER_REVISION_RE = /(?:改一下|修改|重发|重做|不对|有(?:点|些)?问题|缺少|少了|漏了|打不开|乱码|发错|补一下)/;
const FUTURE_EVENT_HEAD_RE = /(?:汇报|答辩|展示|演讲|开会|例会|组会|会议|面试|考试|上课|考核)/;
const PURE_PREP_TAIL_RE = /^(?:基于[^，,；;。]{0,14})?(?:完成|制作|准备|整理|汇总|补充|写好?|做|发|提交).{0,36}(?:PPT|pptx?|幻灯片|课件|讲稿|文档|材料|表格|报告|封面|分工|第?[一二三四五六七八九十\d\-–—]+部分)/i;
const UNFINISHED_LIVE_IN_TAIL_RE = /(?:上台|主讲|演讲|答辩|到场|签到|参会|参加|出差|监考|巡考|带电脑|携带)/;

const OWNER_LIVE_ROLE_IN_NOTE_RE = /(?:本人|我)(?:负责|担任|来|要).{0,12}(?:上台|汇报|主讲|演讲|答辩|到场|手签)|(?:汇报人|主讲人|演讲人)[：:]\s*(?:本人|我)/;

export function ownerHasRemainingLiveObligation(
  item: Pick<FollowItem, "what" | "division" | "originNote">,
): boolean {
  if (!stripCompletedPrepClause(item.what)) return false;
  if (item.division?.ownerSlots.has("role:present")) return true;
  if (OWNER_LIVE_ROLE_IN_NOTE_RE.test(item.originNote ?? "")) return true;
  return false;
}

export function stripCompletedPrepClause(what: string): string | null {
  const m = /^([^：:]{3,28})[：:]\s*(.+)$/.exec(String(what || "").trim());
  if (!m) return null;
  const head = m[1].trim();
  const tail = m[2].trim();
  if (!FUTURE_EVENT_HEAD_RE.test(head) || /已提交/.test(head)) return null;
  if (!PURE_PREP_TAIL_RE.test(tail) || UNFINISHED_LIVE_IN_TAIL_RE.test(tail)) return null;
  const tag = /(?:ppt|pptx?|幻灯片|课件)/i.test(tail) ? "PPT 已提交" : "材料已提交";
  return `${head}（${tag}）`;
}

function sharesDivisionPart(a: string, b: string): boolean {
  const sa = extractPrimaryDivisionSlots(a);
  if (!sa.size) return false;
  const sb = extractPrimaryDivisionSlots(b);
  return [...sa].some((x) => sb.has(x));
}

function ownerPreviouslySentFile(
  item: { id: number | string; originNote?: string },
  fileName: string,
  before: readonly string[],
): boolean {
  const targetLow = fileName.trim().toLowerCase();
  if (!targetLow) return false;
  if (ownSentFiles(before).some((fn) => fn.toLowerCase() === targetLow)) return true;
  if (typeof item.id === "number" && sentDoneFor(item.id)?.name.toLowerCase() === targetLow) return true;
  const note = String(item.originNote ?? "");
  if (note && note.toLowerCase().includes(targetLow)) {
    const escaped = fileName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`我（主人自己）[：:]?\\s*发来文件[：:]\\s*${escaped}`, "i").test(note)) return true;
  }
  return false;
}

function matchDeliveredFileForHandoff(item: FollowItem, from: string, fileName: string): boolean {
  if (!DELIVERABLE_EXT.test(fileName)) return false;
  if (deliverableMismatch(item.what, fileName)) return false;
  if (sentFor(item.what, from, [fileName]) === fileName) return true;
  const itemParts = item.division?.ownerSlots.size
    ? new Set([...item.division.ownerSlots].filter((s) => s.startsWith("part:") || s.startsWith("mod:")))
    : extractNumberedDivisionSlots(item.what);
  const fileParts = extractNumberedDivisionSlots(fileName);
  return itemParts.size > 0 && fileParts.size > 0 && [...fileParts].some((p) => itemParts.has(p));
}
const POLITE_REVISE_TAIL = /[，,。；;、\s]*(?:如果|若|要是).{0,24}(?:遗漏|不对|问题|缺|错|调整|修改|改).{0,20}$/;

function isExplicitDeliveryLine(line: string): boolean {
  const raw = line.trim();
  if (!raw.startsWith("我（主人自己）")) return false;
  if (/^我（主人自己）[：:]?\s*(?:发来文件|发了图片|转发了聊天记录)[：:]/.test(raw)) return false;
  const body = raw.replace(/^我（主人自己）[：:]?\s*/, "").trim();
  if (!body || body.length > 200 || FILE_DELIVERY_DRAFT.test(body)) return false;
  const mainClause = body.replace(POLITE_REVISE_TAIL, "").trim() || body;
  if (NOT_YET.test(mainClause)) return false;
  return FILE_DELIVERY_SAID.test(body);
}

function ownClaimed(from: string, item: FollowItem, points: readonly string[], saidAt: number, now: number): boolean {
  if (points.some(ownLineClaims)) return true;
  const label = chatLabelOf(from);
  if (!label) return false;
  const q = item.quote.replace(/\s+/g, "");
  return chatEvidence(label, saidAt - TODO_WINDOW_MS, now + 1, 300).some((x) => x.text.startsWith("我（主人自己）") && ((q.length >= 2 && x.text.replace(/\s+/g, "").includes(q)) || (ownLineClaims(x.text) && sharesWords(x.text, item.what))));
}
export const PHONE_RECEIPT_DONE = /(?:已提交|提交成功|已缴费|缴费成功|支付成功|已签收|已盖章|已完成|已送达|已办理|办理完成|已归还|回执|收据|签收单)/;

const PEER_OWN_ERRAND_RE = /(?:帮我|替我|把我|麻烦把|我(?:桌子上?|办公桌上?|工位上?|这儿|这边|那份|这份).{0,10}(?:送|交|寄|取|拿|签|盖|办|发|打|填|改|弄)|(?:帮我|替我|麻烦)(?:送|交|寄|取|拿|签|盖|办|发|打|填|改))/;
const FORWARDED_SHOT_LINE = /\[图片\]|图上的字|聊天截图|转发了聊天记录/;

export function peerOwnSameCategoryConflict(
  item: FollowItem,
  ownerBody: string,
  recentCtx: readonly string[],
  from: string,
): boolean {
  const peer = privateChatName(from);
  if (!peer || peer.length < 2) return false;
  const target = `${item.what} ${item.quote}`;

  const peerRequests = recentCtx.filter((ln) => {
    const t = ln.trim();
    if (!t || t.startsWith("我（主人自己）") || FORWARDED_SHOT_LINE.test(t)) return false;
    const body = stripSpeaker(t);
    return PEER_OWN_ERRAND_RE.test(body) && sharesConcreteTopic(body, target);
  });
  if (!peerRequests.length) return false;

  if (item.requesters?.some((r) => r === peer || r.includes(peer) || peer.includes(r))) return false;
  if (item.what.includes(peer)) return false;

  const peerReqText = peerRequests.map(stripSpeaker).join(" ");
  if (item.requesters?.some((r) => r.length >= 2 && ownerBody.includes(r))) return false;
  const itemSpec = specificCancelTokensOf(item.what).filter((tk) => tk.length >= 2 && !peerReqText.toLowerCase().includes(tk));
  const bodyLow = ownerBody.toLowerCase();
  if (itemSpec.some((tk) => bodyLow.includes(tk))) return false;

  return true;
}

export function validCrossChatDone(
  item: FollowItem,
  quote: string,
  points: readonly string[],
  before: readonly string[] = [],
  now?: number,
  from = "",
): boolean {
  const q = quote.trim();
  const target = `${item.what} ${item.quote}`;
  if (!q.startsWith("我（主人自己）")) {
    return isOwnerPhoneMaterial(from) && !NOT_YET.test(q) && sharesConcreteTopic(q, target) && PHONE_RECEIPT_DONE.test(q);
  }
  const body = q.replace(/^我（主人自己）(?:\s*接龙了)?[：:]\s*/, "");
  const isSolitaire = q.includes("接龙了");
  if (NOT_YET.test(stripUnrelatedNextEventClause(body))) return false;
  const sq = (s: string) => s.replace(/\s+/g, "");
  const qSq = sq(q);
  const idx = points.findIndex((p) => { const ps = sq(p); return ps.includes(qSq) || qSq.includes(ps); });
  const recentForConflict = [...before.slice(-12), ...(idx >= 0 ? points.slice(0, idx + 1) : points)];
  if (peerOwnSameCategoryConflict(item, body, recentForConflict, from)) return false;
  if (now !== undefined && uniqueReport([item], q, now)) return true;
  if (item.timeOnly) return false;
  if (sharesConcreteTopic(body, target)) {
    if (isSolitaire && /(?:报名|能参加|能来|能去|意向|听众)/.test(body) && !/(?:完|已|结|交|签|投)/.test(body)) return false;
    return true;
  }
  if (!isSolitaire && matchesEventCompletion(body, target, item.dueAt, now)) return true;
  if (!isSolitaire && !NOT_YET.test(body) && !/[?？]|吗[。!！~]*$/.test(body)) {
    const clauses = body.split(/[，,。！!；;~～]+/).map((c) => c.trim()).filter(Boolean);
    const hasExplicitDone = matchesEventCompletion(body, target)
      || clauses.some((c) =>
        !NOT_YET.test(c) &&
        !/(?:没|未|不)(?:交|提交|签|投|填|发|传|寄|取|拿|买|报|改|写|做|弄|办|盖|打|审|核)/.test(c) &&
        /(?:交|提交|签|投|填|发|传|寄|取|拿|领|买|报|改|写|做|弄|办|盖|打|审|核|交上|报上|发过去|交上去)(?:完|好|掉|上|回|回来|过来|出去|过去)?了[啦呀哈呢吧]?$|^(?:已|已经|刚|刚刚)?(?:交|提交|签|投|填|取|拿|领|办|弄|做|搞定|完成|结束|发过去|交上去|取回来|拿回来)了?[啦呀哈呢吧]?$|搞定了?|完成了?|办完了?|弄好了?|结束了?|过去了?/.test(c),
      );
    if (idx >= 0) {
      const nearbyOwner = points
        .slice(Math.max(0, idx - 3), Math.min(points.length, idx + 4))
        .filter((p) => p.trim().startsWith("我（主人自己）"))
        .map((p) => p.trim().replace(/^我（主人自己）(?:\s*接龙了)?[：:]\s*/, ""))
        .join(" ");
      if (nearbyOwner && sharesConcreteTopic(nearbyOwner, target) && (matchesEventCompletion(body, target) || /(?:完|已|结|交|签|投|发|办|搞定|结束|过去)了?/.test(body))) {
        return true;
      }
      if (hasExplicitDone && before.length) {
        const recentCtx = [...before.slice(-12), ...points.slice(0, idx + 1)];
        const ownerInThread = recentCtx.slice(0, -1).some((p) => p.trim().startsWith("我（主人自己）"));
        if (ownerInThread && recentCtx.some((p) => sharesConcreteTopic(p, target))) {
          return true;
        }
      }
    }
  }
  if (!SHORT_CONFIRM_REPLY.test(body) && !isSolitaire) return false;
  const ctx = [...before, ...points];
  return ctx.some((ln) => !ln.trim().startsWith("我（主人自己）") && sharesConcreteTopic(ln, target) && DONE_REPLY_NOTICE.test(ln));
}

function validBareOneDone(quote: string, points: readonly string[], before: readonly string[]): boolean {
  const body = quote.trim().replace(/^[^：:]{1,20}[：:]\s*/, "");
  if (!/^[1１]$/.test(body)) return true;
  return [...before, ...points].some((ln) => !ln.trim().startsWith("我（主人自己）") && DONE_REPLY_NOTICE.test(ln));
}

function extractFollowupJson(raw: string): { followups?: unknown } {
  const cleaned = String(raw || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned) as { followups?: unknown };
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1)) as { followups?: unknown };
      } catch {
        return {};
      }
    }
    return {};
  }
}

export function parseFollowups(
  raw: string,
  points: readonly string[],
  items: readonly FollowItem[],
  saidAt: number,
  now: number,
  from = "",
  before: readonly string[] = [],
  pointTimes?: readonly number[],
  aliases?: readonly { alias: string }[],
): Followup[] {
  const j = extractFollowupJson(raw);
  const proposed = Array.isArray(j?.followups) ? j.followups : [];
  const sq = (s: string) => s.replace(/\s+/g, "");
  const hay = sq(points.join("\n"));
  const out: Followup[] = [];
  const seen = new Set<number>();
  const targets = items.filter(x => x.kind === "todo");
  const aliasList = (aliases ?? []).map((a) => a.alias).filter(Boolean);
  const divisionCtx = [...before.slice(-12), ...points];
  const ended = new Map<FollowItem, number>();
  for (const [i, line] of points.entries()) {
    const at = pointTimes?.[i] ?? saidAt;
    const session = sessionFor(targets, line, at);
    if (session?.stage === "ended" && !points.slice(i + 1).some(ownerCorrection)) ended.set(session.target, at);
  }
  const completePair = (item: FollowItem, line: string, at: number) => {
    const sessionAt = ended.get(item) ?? item.sessionEndedAt;
    return (!!sessionAt && sessionAt < at && resultFor(targets, line, at) === item)
      || combinedReport(targets, line, at) === item;
  };
  for (const f of proposed) {
    if (!f || typeof f !== "object") continue;
    const o = f as Record<string, unknown>;
    const item = items.find((x) => x.ref === Number(o.ref));
    const state = o.state === "done" || o.state === "cancelled" || o.state === "time" || o.state === "taken" || o.state === "detail" ? o.state : null;
    const rawQuote = currentReply(String(o.quote ?? "")).trim().slice(0, 200);
    if (!item || !state || seen.has(item.ref) || sq(rawQuote).length < 2 || !hay.includes(sq(rawQuote))) continue;
    if (item.timeOnly && state !== "done") continue;
    const sources = points.filter(line => sq(line).includes(sq(rawQuote)));
    if (sources.length && sources.every(line => forwardedChat(line) || !sq(currentReply(line)).includes(sq(rawQuote)))) continue;
    const quote = /^[^：:\n]{1,20}[：:]/.test(rawQuote)
      ? rawQuote
      : (sources.length === 1 ? currentReply(sources[0]).trim().slice(0, 200) : rawQuote);
    const body = sq(quote).replace(/^[^：:]{1,20}[：:]/, "");
    const original = sq(item.quote);
    if (original && (original.includes(body) || (state !== "time" && sq(quote).includes(original)))) continue;
    if (state === "taken" && (!otherTookIt(from, points, quote) || ownClaimed(from, item, points, saidAt, now))) continue;
    if (state === "cancelled" && !validCancelQuote(item, quote, points, before, from, now, aliases)) continue;
    if (state === "done") {
      if (NOT_YET.test(stripUnrelatedNextEventClause(stripPeerDownstreamClauseForNotYet(quote))) || completionIsConditional(quote) || isStartOrOpeningOnlyQuote(quote, before, points)
        || (sources.length && sources.every(line => completionIsConditional(line) || NOT_YET.test(stripUnrelatedNextEventClause(stripPeerDownstreamClauseForNotYet(currentReply(line))))))) continue;
    }
    if (state === "done" && item.kind === "todo") {
      const plan = taskConditions(item);
      const i = points.indexOf(sources[0]);
      const full = points[i] ?? quote;
      const at = pointTimes?.[i] ?? saidAt;
      if ((plan.session || plan.resultOnly) && (at < Math.max(item.createdAt ?? 0, item.protectedUntil ?? 0)
        || at > now + 60_000 || insufficientSessionEvidence(item, full))) continue;
      if (plan.remaining && !completePair(item, full, at)) continue;
      if (plan.resultOnly && (sessionClaim(ownAssertion(full)) || conflictsWithResult(item.what, full) ||
        (/^我（主人自己）[：:]/.test(full) && /还没|没交|没发|没有交|没有发|未交|未发|等我|我以为|我听说|别人|[？?]|开玩笑|其实没|取消提交|驳回|发错|准备提交|不打算/.test(full)))) continue;
      if (plan.session && plan.remote && (
        !ownAssertion(full) || /入会了|进会了|进会议室|在开会|在上课|进课堂|会议结束|会已经结束|会议已结束|正在|链接|会议号|回放|待会|刚开始|散场了|他人/.test(full)
        || (item.dueAt && !nearEvent(item, at, 0, 720))
        || (sessionClaim(ownAssertion(full)) && uniqueReport(targets, full, at) !== item)
      )) continue;
      if ((plan.session || plan.resultOnly) && (points.slice(i + 1).some(ownerCorrection)
        || /未完成|草稿|初稿|只交了|提交失败|发错|没提交|未提交|正在提交|已撤回|还差/.test(full))) continue;
    }
    if (state === "done" && item.kind === "todo" && item.dueAt && sources.length) {
      const i = points.indexOf(sources[0]);
      const originalLine = points[i];
      const action = reportedAction(originalLine);
      if (partialAttendance(item.what, action) || (action && points.slice(i + 1).some(ownerCorrection))) continue;
    }
    if (state === "done" && item.recipient && !quote.startsWith("我（主人自己）")) continue;
    const quotedFile = /^我（主人自己）[：:]?\s*发来文件[：:]\s*(.+?)(?:，正文：「.*|（已读取.*|\(已读取.*)?$/.exec(quote.trim())?.[1]?.trim() ?? "";
    const ownerComp = points.filter((p) => p.trim().startsWith("我（主人自己）") && !/^我（主人自己）[：:]?\s*发来文件[：:]/.test(p.trim())).join(" ");
    if (state === "done" && quotedFile && deliverableMismatch(item.what, quotedFile, ownerComp)) continue;
    if (state === "done" && isGroupSource(from) && !validGroupDoneQuote(quote, points, aliases, item, before)) continue;
    if (state === "done" && isGroupSource(from) && !validBareOneDone(quote, points, before)) continue;
    if (
      state === "done"
      && item.kind === "todo"
      && /(?:发了语音[：:]|\[语音\s*\d+\s*秒\])/.test(quote)
    ) {
      const voiceSpoken = quote
        .replace(/^.*?(?:说的是[：:]\s*[「"']?)/, "")
        .replace(/[」"']\s*$/, "")
        .trim();
      const dueMs = item.dueAt ? Date.parse(item.dueAt) : Number.NaN;
      const beforeDue = Number.isFinite(dueMs) && saidAt < dueMs - 5 * 60_000;
      const isExamOrSubmit = /(?:考试|当堂测试|随堂测验|结课测试|笔试|机考|答辩|邮箱|提交|上交|交卷)/.test(`${item.what} ${item.originNote ?? ""}`);
      const hasExplicitVoiceDone = /(?:交(?:完|好|上|上去|过去)?了|已(?:经)?(?:交|提交|考完|测完|发完|做完|写完|搞定|完成|结束)|提交(?:完|好|成功)?了|发(?:过去|邮箱|群里|完了|好了)|考完了|测完了|写完了|做完了|弄完了|搞定了|结束了|交卷了|传上去了|上传了)/.test(voiceSpoken);
      if ((beforeDue || isExamOrSubmit) && !hasExplicitVoiceDone) continue;
    }
    if (state === "done" && item.crossChat) {
      const index = points.findIndex(line => sq(line).startsWith(sq(quote)));
      const at = pointTimes?.[index] ?? saidAt;
      if (at < Math.max(item.createdAt ?? 0, item.protectedUntil ?? 0) || at > now + 60_000) continue;
      if (quote.startsWith("我（主人自己）") && index < 0) continue;
      const line = points[index] ?? quote;
      const report = reportedAction(line);
      if (item.dueAt && simpleAttendance(item.what) && !item.recipient && !isOwnerPhoneMaterial(from)
        && (/^我（主人自己）[：:]/.test(line) && /(?:结束了|散场了|到场了|在路上|出发了)$/.test(line) && !reportedAction(line)
          || !/^我（主人自己）/.test(line))) continue;
      if (item.dueAt && simpleAttendance(item.what) && (!nearEvent(item, at, 10, 24 * 60)
        || (/^我（主人自己）[：:]/.test(line) && !ownAssertion(line)))) continue;
      if (report && actionFits(item, report) && uniqueReport(items.filter(x => x.kind === "todo"), line, at) !== item) continue;
      const recentConflictCtx = [...before.slice(-12), ...(index >= 0 ? points.slice(0, index + 1) : points)];
      const ownerBodyForConflict = quote.replace(/^我（主人自己）(?:\s*接龙了)?[：:]\s*/, "");
      if (quote.startsWith("我（主人自己）") && peerOwnSameCategoryConflict(item, ownerBodyForConflict, recentConflictCtx, from)) continue;
      if (!validCrossChatDone(item, quote, points, before, at, from)) {
        const grounded = items.filter(x => x.kind === "todo" && x.presenceAt && simpleAttendance(x.what) && nearEvent(x, at));
        const unique = grounded.length === 1 && grounded[0] === item && o.sameEvent === true && o.complete === true
          && !items.some(x => x !== item && actionFits(x, report));
        const fits = items.filter(x => supportedParaphrase(x, line, at, o.subject, o.action, unique && x === item));
        if (fits.length !== 1 || fits[0] !== item) continue;
      }
    }
    const ambPool = state === "done"
      ? items.filter((x) => x.ref === item.ref || x.kind !== "todo" || !isFutureFixedScheduleBlockedFromDone({ what: x.what, dueAt: x.dueAt }, now, saidAt))
      : items;
    if ((state === "done" || state === "cancelled") && ambiguousDoneTarget(item, ambPool, quote, points, from)) continue;
    if (state === "done" && from && !restAsked(from, item.what, saidAt - TODO_WINDOW_MS, now)) continue;
    if (state === "detail") {
      const what = cleanWhat(o.what);
      const step = deliveryMilestone(item.what);
      if (step && ownSentFiles(points).length && !what.includes(step.remaining.replace(/^.*?[：:]/, ""))) continue;
      if (item.kind !== "todo" || !what || what === item.what || whatOverlap(what, `${item.what}${item.quote}${quote}${from}`) < WHAT_MIN_OVERLAP) continue;
      if (forbiddenPeerDivisionMutation({
        oldWhat: item.what,
        newWhat: what,
        quote,
        ledger: item.division ?? ledgerFromTodo(item.what, item.originNote ?? ""),
        contextLines: divisionCtx,
        aliases: aliasList,
      })) continue;
      const idx = points.findIndex((p) => sq(p).includes(sq(quote)));
      const at = (idx >= 0 ? pointTimes?.[idx] : undefined) ?? saidAt;
      let dueAt = !item.hasDue && !isPeerFirstPersonCommitment(quote) ? dueFromQuote(quote, at, now) : "";
      if (!item.hasDue && !dueAt) {
        try {
          const anchored = resolveScheduleAnchorTime(what, `${item.quote} ${quote}`, at, { timetable: timetable(), calendar: calendarEntries(now) }, now);
          if (anchored) dueAt = anchored.dueAt;
        } catch {  }
      }
      seen.add(item.ref);
      out.push({ item, state, quote, dueAt, what, ...(idx >= 0 ? { evidenceAt: at } : {}) });
      continue;
    }
    let dueAt = "";
    let evidenceAt: number | undefined;
    if (state === "time") {
      const when = String(o.when ?? "").trim();
      if (!when || !sq(quote).includes(sq(when))) continue;
      // 四维一致性防误覆盖：提出人/安排方不同或同日明确互不重叠时段（且无明确改期词）→ 属于独立事项或冲突，绝不静默改写旧待办时间
      const freshProbe = {
        what: String(o.what ?? quote),
        quote: `${points.slice(0, 4).join(" ")} ${quote}`,
        from,
        ...(item.dueAt ? { dueAt: item.dueAt } : {}),
      };
      const candProbe = {
        what: item.what,
        quote: item.quote,
        ...(item.dueAt ? { dueAt: item.dueAt, dayOnly: !!item.dayOnlyDue } : {}),
      };
      if (distinctRequesterConflict(freshProbe, candProbe) || distinctTimeWindowConflict(freshProbe, candProbe)) continue;
      if (forbiddenPeerDivisionMutation({
        oldWhat: item.what,
        quote,
        ledger: item.division ?? ledgerFromTodo(item.what, item.originNote ?? ""),
        contextLines: divisionCtx,
        aliases: aliasList,
      })) continue;
      const index = points.findIndex(p => sq(p).includes(sq(quote)));
      if (index < 0) continue;
      const line = currentReply(points[index]);
      const at = pointTimes?.[index] ?? saidAt;
      if (item.createdAt && at + 1000 < item.createdAt) continue;
      evidenceAt = at;
      if (item.hasDue) {
        const ownerSelfLine = /^我（主人自己）[：:]/.test(line.trim());
        const mayRefineCross = Boolean(item.dayOnlyDue && ownerSelfLine);
        if (item.kind !== "todo" || !item.dueAt || (item.crossChat && !isOwnerPhoneMaterial(from)
          && !isSessionSummarySource(from) && !ownerScheduleChange(line) && !mayRefineCross)) continue;
        const change = /(?:改(?:期)?[为成到]|调整[为到至]|(?:提前|推迟|延后|顺延|延期|挪|换)[至到])/.exec(line);
        const subject = typeof o.subject === "string" ? o.subject.trim() : "";
        const replacement = typeof o.replacement === "string" ? o.replacement.trim() : "";
        const explicit = o.confirmedChange === true && item.destination && subject.length >= 3 &&
          item.what.includes(subject) && line.includes(subject) && sharesConcreteTopic(line, item.what) &&
          line.includes(replacement) && replacement.includes(when) && replacement.length >= when.length + 2 &&
          findTimeSpan(replacement, at) === findTimeSpan(when, at);
        const tentative = /[？?]|要不|能否|可否|可以吗|行吗|好不好|如果|暂定|考虑|也许|可能|能不能|还没定|能改|行不行|怎么样|如何|建议|[吗么]|不确定|不改|不再改|不用改|别改|不要改|没改|是否|的话/.test(line);
        const relDur = relativeDurationAt(when, at);
        const ownerSpokenOrSent = !item.crossChat || isOwnerPhoneMaterial(from) || /^我（主人自己）[：:]/.test(line.trim());
        const refinesDefaultClock = Boolean(
          item.dayOnlyDue
          && ownerSpokenOrSent
          && !tentative
          && (Boolean(relDur) || !quoteDayOnly(when, at))
          && !!findTimeSpan(when, at),
        );
        if (tentative || (!change && !explicit && !refinesDefaultClock)) continue;
        if (!refinesDefaultClock) {
          const target = change ? line.slice(change.index + change[0].length).trim() : when;
          if (!target.startsWith(when) || findTimeSpan(target, at) !== findTimeSpan(when, at)) continue;
        }
        const siblings = items.filter(x => x.kind === "todo" && x.ref !== item.ref);
        const threadContext = refinesDefaultClock ? [...before.slice(-6), ...points].join(" ") : line;
        const mealRefinesMeal = refinesDefaultClock
          && /(?:早饭|早餐|午饭|午餐|中饭|晚饭|晚餐|宵夜|夜宵|吃饭)/.test(threadContext)
          && /(?:吃|饭|餐|聚餐|约饭|火锅|烧烤|烤肉|炖|面|菜)/.test(item.what);
        const speakerMatch = /^([^：:\n]{2,12})[：:]/.exec(line.trim())?.[1]?.trim() ?? "";
        const uniqueNamedSpeaker = refinesDefaultClock
          && !siblings.length
          && speakerMatch.length >= 2
          && !speakerMatch.startsWith("我（")
          && item.what.includes(speakerMatch);
        const topicAligned = sharesConcreteTopic(threadContext, item.what) || mealRefinesMeal || uniqueNamedSpeaker;
        if ((siblings.length || item.crossChat || refinesDefaultClock)
          && (!topicAligned
            || (siblings.length > 0 && siblings.some(x => sharesConcreteTopic(line, x.what) && !sharesConcreteTopic(line, item.what))))) continue;
        if (relDur) {
          dueAt = dueFromQuote(when, at, now);
        } else {
          const parts = splitWhen(when);
          const clock = clockWithoutDay(when, at);
          dueAt = clock ? clockOnTodoDay(item.dueAt, clock, now) : dueFromQuote(when, at, now);
          if (parts.day && !parts.time) {
            const day = resolveDay(parts.day, at);
            if (!day) continue;
            dueAt = new Date(appAtDayKey(day, appHm(Date.parse(item.dueAt)))).toISOString();
          }
        }
        if (!groundedDueAt(dueAt, now) || Date.parse(dueAt) <= now || Date.parse(dueAt) === Date.parse(item.dueAt)) continue;
      } else {
        dueAt = findTimeSpan(when, at) ? dueFromQuote(when, at, now) : dueFromBareClock(when, at, now);
      }
      if (!dueAt) continue;
    }
    seen.add(item.ref);
    const sentInBatch = state === "done" ? ownSentFiles(points) : [];
    let matchedFile = sentInBatch.length ? sentFor(item.what, from, sentInBatch, { companionText: ownerComp }) : "";
    let handoffVerified = false;
    if (state === "done" && isPeerAckDownstreamHandoff(quote) && !deliveryMilestone(item.what)) {
      const ackIdx = points.findIndex((p) => sq(p).includes(sq(quote)));
      const priorWindow = [...before.slice(-8), ...(ackIdx >= 0 ? points.slice(0, ackIdx) : points)];
      const priorSent = ownSentFiles(priorWindow);
      const hitFile = matchedFile || priorSent.find((fn) => matchDeliveredFileForHandoff(item, from, fn)) || "";
      const hasLaterRev = ackIdx >= 0 && points.slice(ackIdx + 1).some((ln) => HANDOFF_AFTER_REVISION_RE.test(ln));
      if (hitFile && !hasLaterRev) {
        matchedFile = hitFile;
        handoffVerified = true;
      }
    }
    out.push({
      item, state, quote, dueAt,
      ...(evidenceAt !== undefined ? { evidenceAt } : {}),
      ...(matchedFile ? { deliveredFiles: [matchedFile] } : {}),
      ...(handoffVerified ? { deliveryVerified: true } : {}),
    });
  }
  for (const [i, line] of points.entries()) {
    const at = pointTimes?.[i] ?? saidAt;
    const item = uniqueReport(targets, line, at) ?? targets.find(t =>
      taskConditions(t).remaining && completePair(t, line, at));
    if (!item || seen.has(item.ref) || at > now + 60_000 || completionIsConditional(line) || points.slice(i + 1).some(ownerCorrection)
      || (item.quote && sq(item.quote).includes(sq(stripSpeaker(line))))
      || (from && !restAsked(from, item.what, at - TODO_WINDOW_MS, now))) continue;
    seen.add(item.ref);
    out.push({ item, state: "done", quote: line.trim(), dueAt: "", evidenceAt: at });
  }
  for (const item of items) {
    if (seen.has(item.ref) || item.kind !== "todo" || item.crossChat) continue;
    const hitBody = directInfoSubmissionLine(item.what, item.quote, points);
    if (!hitBody) continue;
    const hitSq = sq(hitBody);
    const fullLine = points.find((p) => p.trim().startsWith("我（主人自己）") && sq(p).includes(hitSq));
    if (!fullLine) continue;
    if (ambiguousDoneTarget(item, items, fullLine, points, from)) continue;
    if (from && !restAsked(from, item.what, saidAt - TODO_WINDOW_MS, now)) continue;
    seen.add(item.ref);
    out.push({ item, state: "done", quote: fullLine.trim(), dueAt: "" });
  }
  const batchFiles = ownSentFiles(points).filter((n) => DELIVERABLE_EXT.test(n));
  const recentPrior = before.slice(-4);
  const priorFiles = ownSentFiles(recentPrior).filter((n) => DELIVERABLE_EXT.test(n));
  const batchDeliveryLines = points.filter(isExplicitDeliveryLine);
  const priorDeliveryLines = recentPrior.filter(isExplicitDeliveryLine);
  const ownerBatchDraft = points.some((p) => p.trim().startsWith("我（主人自己）") && FILE_DELIVERY_DRAFT.test(p));
  const deliverableFiles = batchFiles.length ? batchFiles : (batchDeliveryLines.length ? priorFiles : []);
  const deliveryLines = batchDeliveryLines.length ? batchDeliveryLines : (batchFiles.length ? priorDeliveryLines : []);
  const hasExplicitDeliveryText = deliveryLines.length > 0;
  const allowSilentGroupSubmit = !hasExplicitDeliveryText && batchFiles.length > 0 && isGroupSource(from);
  const isFutureCompoundPrep = (it: FollowItem): boolean => {
    if (!stripCompletedPrepClause(it.what)) return false;
    if (!ownerHasRemainingLiveObligation(it)) return false;
    if (isFutureFixedScheduleBlockedFromDone({ what: it.what, dueAt: it.dueAt }, now, saidAt)) return true;
    const dueMs = it.dueAt ? Date.parse(it.dueAt) : Number.NaN;
    return Number.isFinite(dueMs) && dueMs > now + 15 * 60_000;
  };
  if (deliverableFiles.length && (hasExplicitDeliveryText || allowSilentGroupSubmit) && !ownerBatchDraft) {
    const alreadyConsumed = new Set(out.flatMap((x) => (x.deliveredFiles ?? []).map((n) => n.toLowerCase())));
    const deliveryText = deliveryLines.map((l) => l.trim().replace(/^我（主人自己）[：:]?\s*/, "")).join(" ");
    const label = chatLabelOf(from);
    const matchesFileTarget = (it: FollowItem, fileName: string): boolean => {
      if (seen.has(it.ref) || it.kind !== "todo" || it.timeOnly) return false;
      const stem = fileName.replace(/\.[^.]+$/, "");
      if (!hasExplicitDeliveryText) {
        if (DRAFT_FILENAME_RE.test(fileName)) return false;
        const groupAligned = !it.crossChat || (Boolean(label) && groupTopicMatches(it.what, label));
        return groupAligned && !deliverableMismatch(it.what, fileName, "") && sharesDivisionPart(it.what, stem);
      }
      if (!it.crossChat) {
        if (sentFor(it.what, from, [fileName], { companionText: deliveryText }) === fileName) return true;
        return !deliverableMismatch(it.what, fileName, deliveryText)
          && (sharesDivisionPart(it.what, `${stem} ${deliveryText}`) || sharesConcreteTopic(deliveryText, it.what));
      }
      if (sentFor(it.what, from, [fileName], { crossChat: true, companionText: deliveryText }) !== fileName) return false;
      const groupAligned = isGroupSource(from) && Boolean(label) && groupTopicMatches(it.what, label);
      return Boolean(sharedClue(it.what, stem))
        || (groupAligned && (sharesDivisionPart(it.what, `${stem} ${deliveryText}`) || sharesConcreteTopic(deliveryText, it.what)));
    };
    for (const fileName of deliverableFiles) {
      if (alreadyConsumed.has(fileName.toLowerCase())) continue;
      const quoteFromBatch = batchDeliveryLines[0]?.trim()
        || points.find((p) => p.trim().startsWith("我（主人自己）") && p.includes(fileName))?.trim()
        || "";
      if (!quoteFromBatch) continue;
      const allMatched = items.filter((it) => matchesFileTarget(it, fileName));
      if (!allMatched.length) continue;

      const doneCands = allMatched.filter(
        (it) => !isFutureFixedScheduleBlockedFromDone({ what: it.what, dueAt: it.dueAt }, now, saidAt) && !isFutureCompoundPrep(it) && !deliveryMilestone(it.what),
      );
      const prepStripCands = allMatched.filter((it) => isFutureCompoundPrep(it));

      let used = false;
      if (doneCands.length) {
        let winner = doneCands[0];
        let tie = false;
        if (doneCands.length > 1) {
          const scored = doneCands
            .map((it) => ({
              it,
              score: scoreTodoForFile(it.what, doneCands.filter((x) => x.ref !== it.ref).map((x) => x.what), fileName, from, deliveryText),
            }))
            .sort((a, b) => b.score - a.score);
          if (scored[0].score <= scored[1].score) tie = true;
          else winner = scored[0].it;
        }
        const donePool = items.filter(
          (x) => x.ref === winner.ref || x.kind !== "todo" || (!isFutureFixedScheduleBlockedFromDone({ what: x.what, dueAt: x.dueAt }, now, saidAt) && !isFutureCompoundPrep(x)),
        );
        if (!tie && !ambiguousDoneTarget(winner, donePool, quoteFromBatch, [...recentPrior, ...points], from)
          && (!from || restAsked(from, winner.what, saidAt - TODO_WINDOW_MS, now))) {
          seen.add(winner.ref);
          used = true;
          out.push({ item: winner, state: "done", quote: quoteFromBatch, dueAt: "", deliveredFiles: [fileName], deliveryVerified: true });
        }
      }

      if (prepStripCands.length) {
        let prepWinner = prepStripCands[0];
        let prepTie = false;
        if (prepStripCands.length > 1) {
          const scored = prepStripCands
            .map((it) => ({
              it,
              score: scoreTodoForFile(it.what, prepStripCands.filter((x) => x.ref !== it.ref).map((x) => x.what), fileName, from, deliveryText),
            }))
            .sort((a, b) => b.score - a.score);
          if (scored[0].score <= scored[1].score) prepTie = true;
          else prepWinner = scored[0].it;
        }
        const stripped = !prepTie ? stripCompletedPrepClause(prepWinner.what) : null;
        if (stripped && stripped !== prepWinner.what && !seen.has(prepWinner.ref)) {
          seen.add(prepWinner.ref);
          used = true;
          out.push({ item: prepWinner, state: "detail", what: stripped, quote: quoteFromBatch, dueAt: "", deliveredFiles: [fileName], deliveryVerified: true });
        }
      }

      if (used) alreadyConsumed.add(fileName.toLowerCase());
    }
  }
  if (isGroupSource(from) && !points.some((ln) => HANDOFF_AFTER_REVISION_RE.test(ln))) {
    const peerUploads = peerSentFiles(points).filter((pf) => !DRAFT_FILENAME_RE.test(pf.fileName));
    if (peerUploads.length) {
      const label = chatLabelOf(from);
      const alreadyConsumed = new Set(out.flatMap((x) => (x.deliveredFiles ?? []).map((n) => n.toLowerCase())));
      for (const pf of peerUploads) {
        if (alreadyConsumed.has(pf.fileName.toLowerCase())) continue;
        const stem = pf.fileName.replace(/\.[^.]+$/, "");
        const allMatched = items.filter((it) => {
          if (seen.has(it.ref) || it.kind !== "todo" || it.timeOnly) return false;
          if (it.crossChat && !(label && groupTopicMatches(it.what, label))) return false;
          if (deliverableMismatch(it.what, pf.fileName, "")) return false;
          if (!sharesDivisionPart(it.what, stem) && !sharedClue(it.what, stem)) return false;
          return ownerPreviouslySentFile(it, pf.fileName, before);
        });
        if (!allMatched.length) continue;

        const doneCands = allMatched.filter(
          (it) => !isFutureFixedScheduleBlockedFromDone({ what: it.what, dueAt: it.dueAt }, now, saidAt) && !isFutureCompoundPrep(it) && !deliveryMilestone(it.what),
        );
        const prepStripCands = allMatched.filter((it) => isFutureCompoundPrep(it));
        let used = false;
        if (doneCands.length) {
          let winner = doneCands[0];
          let tie = false;
          if (doneCands.length > 1) {
            const scored = doneCands
              .map((it) => ({
                it,
                score: scoreTodoForFile(it.what, doneCands.filter((x) => x.ref !== it.ref).map((x) => x.what), pf.fileName, from, ""),
              }))
              .sort((a, b) => b.score - a.score);
            if (scored[0].score <= scored[1].score) tie = true;
            else winner = scored[0].it;
          }
          if (!tie && (!from || restAsked(from, winner.what, saidAt - TODO_WINDOW_MS, now))) {
            seen.add(winner.ref);
            used = true;
            out.push({ item: winner, state: "done", quote: pf.line, dueAt: "", deliveredFiles: [pf.fileName], deliveryVerified: true });
          }
        }
        if (prepStripCands.length) {
          let prepWinner = prepStripCands[0];
          let prepTie = false;
          if (prepStripCands.length > 1) {
            const scored = prepStripCands
              .map((it) => ({
                it,
                score: scoreTodoForFile(it.what, prepStripCands.filter((x) => x.ref !== it.ref).map((x) => x.what), pf.fileName, from, ""),
              }))
              .sort((a, b) => b.score - a.score);
            if (scored[0].score <= scored[1].score) prepTie = true;
            else prepWinner = scored[0].it;
          }
          const stripped = !prepTie ? stripCompletedPrepClause(prepWinner.what) : null;
          if (stripped && stripped !== prepWinner.what && !seen.has(prepWinner.ref)) {
            seen.add(prepWinner.ref);
            used = true;
            out.push({ item: prepWinner, state: "detail", what: stripped, quote: pf.line, dueAt: "", deliveredFiles: [pf.fileName], deliveryVerified: true });
          }
        }
        if (used) alreadyConsumed.add(pf.fileName.toLowerCase());
      }
    }
  }
  for (let ackIdx = 0; ackIdx < points.length; ackIdx++) {
    const ackLine = points[ackIdx];
    if (!isPeerAckDownstreamHandoff(ackLine)) continue;
    if (points.slice(ackIdx + 1).some((ln) => HANDOFF_AFTER_REVISION_RE.test(ln))) continue;
    const priorWindow = [...before.slice(-8), ...points.slice(0, ackIdx)];
    const sentCandidates = ownSentFiles(priorWindow).filter((fn) => DELIVERABLE_EXT.test(fn));
    if (!sentCandidates.length) continue;
    const alreadyConsumed = new Set(out.flatMap((x) => (x.deliveredFiles ?? []).map((n) => n.toLowerCase())));
    for (const fileName of [...sentCandidates].reverse()) {
      if (alreadyConsumed.has(fileName.toLowerCase())) continue;
      let filePos = -1;
      for (let k = priorWindow.length - 1; k >= 0; k--) {
        if (priorWindow[k].includes(fileName) && priorWindow[k].trim().startsWith("我（主人自己）")) {
          filePos = k;
          break;
        }
      }
      const ownerBetween = filePos >= 0
        ? priorWindow.slice(filePos + 1).filter((l) => l.trim().startsWith("我（主人自己）") && !/^我（主人自己）[：:]?\s*发来文件[：:]/.test(l.trim()))
        : [];
      if (ownerBetween.some((l) => FILE_DELIVERY_DRAFT.test(l))) continue;
      const cands = items.filter(
        (it) => !seen.has(it.ref) && it.kind === "todo" && !it.crossChat && !deliveryMilestone(it.what)
          && matchDeliveredFileForHandoff(it, from, fileName),
      );
      if (!cands.length) continue;
      let winner = cands[0];
      if (cands.length > 1) {
        const scored = cands
          .map((it) => ({
            it,
            score: scoreTodoForFile(it.what, cands.filter((x) => x.ref !== it.ref).map((x) => x.what), fileName, from, ""),
          }))
          .sort((a, b) => b.score - a.score);
        if (scored[0].score <= scored[1].score) continue;
        winner = scored[0].it;
      }
      if (ambiguousDoneTarget(winner, items, ackLine, [...points, `我（主人自己） 发来文件：${fileName}`], from)) continue;
      if (from && !restAsked(from, winner.what, saidAt - TODO_WINDOW_MS, now)) continue;
      seen.add(winner.ref);
      alreadyConsumed.add(fileName.toLowerCase());
      out.push({
        item: winner,
        state: "done",
        quote: ackLine.trim(),
        dueAt: "",
        deliveredFiles: [fileName],
        deliveryVerified: true,
        ...(pointTimes?.[ackIdx] !== undefined ? { evidenceAt: pointTimes[ackIdx] } : {}),
      });
    }
  }
  const ownerSelfLines = points.filter(
    (p) => p.trim().startsWith("我（主人自己）") && !/^我（主人自己）[：:]?\s*(?:发来文件|发了图片|转发了聊天记录)[：:]/.test(p.trim()),
  );
  if (ownerSelfLines.length) {
    for (const item of items) {
      if (seen.has(item.ref) || item.crossChat || (item.kind !== "todo" && item.kind !== "offerItem")) continue;
      const target = `${item.what} ${item.quote}`;
      const originalSq = sq(item.quote);
      const hitLine = ownerSelfLines.find((ln) => {
        const body = ln.trim().replace(/^我（主人自己）[：:]?\s*/, "").trim();
        if (!body || NOT_YET.test(stripUnrelatedNextEventClause(body))) return false;
        if (originalSq && (originalSq.includes(sq(body)) || sq(ln).includes(originalSq))) return false;
        return sharesActionVerbDone(body, target) || matchesEventCompletion(body, target, item.dueAt, now);
      });
      if (!hitLine) continue;
      const donePool = items.filter(
        (x) => x.ref === item.ref || x.kind !== "todo" || !isFutureFixedScheduleBlockedFromDone({ what: x.what, dueAt: x.dueAt }, now, saidAt),
      );
      if (ambiguousDoneTarget(item, donePool, hitLine, points, from)) continue;
      if (from && !restAsked(from, item.what, saidAt - TODO_WINDOW_MS, now)) continue;
      seen.add(item.ref);
      out.push({ item, state: "done", quote: hitLine.trim(), dueAt: "" });
    }
    const CROSS_PERSON_DONE = /(?:给|帮|替|找)\s*([\u4e00-\u9fff]{2,4}?)\s*(?:把活干完了|干完活(?:了|啦|就?回(?:来|去|家|寝室|宿舍)?了|就?(?:撤|走)了)|(?:干完|办完|弄完|搞完|搞定|调完|调好|改完|改好|处理完|做完)(?:了|啦))/g;
    const CROSS_PERSON_NOT_DONE = /还没|没干完|没办完|没弄完|未完成|打算|准备|计划|先给|先帮|等给|等帮|要是|如果|的话|再去|再走|再回|再吃|再玩|再说|才回|才能|[吗嘛？?]/;
    const GENERIC_PERSON_STOP = new Set([
      "同学", "老师", "大家", "自己", "别人", "他们", "我们", "你们", "朋友", "师姐", "师兄", "师弟", "师妹",
      "老板", "室友", "那边", "这边", "对方", "人家", "家长", "领导", "同事", "群里", "部门", "公司", "学校", "班里",
    ]);
    for (const ln of ownerSelfLines) {
      const body = ln.trim().replace(/^我（主人自己）[：:]?\s*/, "").trim();
      if (!body || NOT_YET.test(body) || completionIsConditional(body) || CROSS_PERSON_NOT_DONE.test(body)) continue;
      CROSS_PERSON_DONE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = CROSS_PERSON_DONE.exec(body)) !== null) {
        const who = m[1];
        if (!who || GENERIC_PERSON_STOP.has(who)) continue;
        const cands = items.filter(
          (it) => it.kind === "todo" && !it.timeOnly && (it.what.includes(who) || (it.clue ?? "").includes(who)),
        );
        if (cands.length !== 1) continue;
        const cand = cands[0];
        if (seen.has(cand.ref)) continue;
        if (cand.dueAt) {
          const dueMs = Date.parse(cand.dueAt);
          if (Number.isFinite(dueMs) && dueMs > now + 24 * 3600_000) continue;
        }
        const originalSq = sq(cand.quote);
        if (originalSq && (originalSq.includes(sq(body)) || sq(ln).includes(originalSq))) continue;
        if (from && !restAsked(from, cand.what, saidAt - TODO_WINDOW_MS, now)) continue;
        seen.add(cand.ref);
        out.push({ item: cand, state: "done", quote: ln.trim(), dueAt: "" });
      }
    }
  }
  const allCtx = [...before, ...points];
  return out.filter(f => {
    if (f.state !== "done") return true;
    if (isFutureFixedScheduleBlockedFromDone({ what: f.item.what, dueAt: f.item.dueAt }, now, f.evidenceAt ?? saidAt)) return false;
    if (isAssumedOrPeriodEndPhrase(f.quote)) return false;
    if (auxiliaryStepCannotDischargeCore(f.item.what, f.quote, allCtx)) return false;
    if (deliveryMilestone(f.item.what) && (ownSentFiles(points).length || isReceivedLine(f.quote))) return false;
    if (f.item.kind === "todo" && taskConditions(f.item).remaining) {
      const i = points.findIndex(p => sq(p).includes(sq(f.quote)));
      return i >= 0 && completePair(f.item, points[i], pointTimes?.[i] ?? saidAt);
    }
    return true;
  });
}

let onChange: (() => void) | null = null;
export function setOnFollowupChange(fn: (() => void) | null): void { onChange = fn; }

export interface AutoClosed { what: string; why: string }
let onClosed: ((text: string) => void) | null = null;
export function setOnFollowupClosed(fn: ((text: string) => void) | null): void { onClosed = fn; }

export function chatPlace(from: string): string {
  const g = /^(?:微信|飞书|钉钉|企微|企业微信)?群(「.+」)$/.exec(from)?.[1];
  if (g) return `群${g}`;
  const p = /^(?:微信|飞书|钉钉|企微|企业微信)·(.+)$/.exec(from)?.[1];
  return p ? `跟${p}的私聊` : from;
}

export function closedBubbleText(list: readonly AutoClosed[]): string {
  if (!list.length) return "";
  const what = list[0].what.length > 20 ? `${list[0].what.slice(0, 20)}…` : list[0].what;
  const more = list.length > 1 ? `，还有 ${list.length - 1} 条` : "";
  return `「${what}」划掉了：${list[0].why}${more}｜不对就去待办点恢复`;
}

export function emitAutoClosedBubble(what: string, why: string): void {
  const bubble = closedBubbleText([{ what, why }]);
  if (bubble) { try { onClosed?.(bubble); } catch {  } }
  try { onChange?.(); } catch {  }
}

export function applyFollowups(list: readonly Followup[], from: string): string[] {
  const lines: string[] = [];
  const closed: AutoClosed[] = [];
  for (const f of list) {
    const q = f.quote.replace(/\s+/g, " ").slice(0, 60);
    const it = f.item;
    if (it.kind === "todo") {
      const live = todoById(Number(it.id));
      if (!live || live.state !== "open" || live.what !== it.what || live.dueAt !== (it.dueAt ?? "") || reopenedSuppressesEvidence(live, f.evidenceAt ?? Date.now())) continue;
    }
    if (f.state === "time") {
      if (it.kind === "todo" && setTodoTimeFromCard(Number(it.id), f.dueAt, `${from}更新时间：「${q}」`, it.dueAt, f.evidenceAt)) {
        logProof(`todo:${it.id}`, { step: "他接了", at: Date.now(), kind: "原话", line: `改期为 ${appMdHm(Date.parse(f.dueAt))}：${q}`, ref: from });
        lines.push(`「${it.what}」时间更新为 ${appMdHm(Date.parse(f.dueAt))}`);
      }
      if (it.kind === "offerItem" && resolveOfferItem(Number(it.id), it.idx ?? -1, { when: f.dueAt })) lines.push(`「${it.what}」（还没记）安上了时间`);
      continue;
    }
    if (f.state === "detail") {
      if (it.kind === "todo" && f.what && editTodo(Number(it.id), { what: f.what, ...(f.dueAt ? { dueAt: f.dueAt } : {}) }, `${from}里后来补充：「${q}」`)) {
        void import("./watch").then(({ syncWatchWithTodo }) => syncWatchWithTodo({ id: Number(it.id), what: f.what!, ...((f.dueAt || it.dueAt) ? { dueAt: f.dueAt || it.dueAt } : {}) })).catch(() => {});
        logProof(`todo:${it.id}`, { step: "他接了", at: Date.now(), kind: "原话", line: `补充详情为「${f.what}」${f.dueAt ? `（到点 ${appMdHm(Date.parse(f.dueAt))}）` : ""}：${q}`, ref: from });
        lines.push(`「${it.what}」补上了内容：${f.what}${f.dueAt ? `（到点 ${appMdHm(Date.parse(f.dueAt))}）` : ""}`);
      }
      continue;
    }
    if (f.state === "done" && it.kind === "todo" && !f.deliveryVerified && isReceivedLine(f.quote)) {
      const id = Number(it.id);
      logProof(`todo:${id}`, { step: "对方收到了", at: Date.now(), kind: "原话", line: q, ref: from });
      const acked = sentAndAckedSince(from, it.quote, Date.now());
      if (acked) {
        const whyFileAck = `你在「${acked.chat}」发了「${acked.file}」，对方回了「${acked.ack}」`;
        closeTodo(id, "done", whyFileAck);
        closed.push({ what: it.what, why: whyFileAck });
        lines.push(`待办「${it.what}」已发文件且对方回收到 → 已结项`);
        continue;
      }
      if (noteReceived(id, f.quote, from)) lines.push(`待办「${it.what}」对方回了收到 → 先问他办完没有`);
      continue;
    }
    const how = f.state === "done" ? "办完了" : f.state === "taken" ? "别人接了" : "取消了";
    const handoffFile = f.state === "done" && f.deliveryVerified && f.deliveredFiles?.length ? f.deliveredFiles[0] : "";
    const relayedPeer = handoffFile ? peerSentFiles([f.quote])[0] : undefined;
    const why = handoffFile && isReceivedLine(f.quote)
      ? `你在${chatPlace(from)}发了「${handoffFile}」，对方确认收到并接手后续环节：「${q}」`
      : relayedPeer
        ? `${chatPlace(from)}里「${relayedPeer.sender}」已上传你发出的「${handoffFile}」`
        : `${from}里看着${how}：「${q}」`;
    if (it.kind === "todo") {
      const id = Number(it.id);
      logProof(`todo:${id}`, {
        step: f.state === "done" ? "结了" : f.state === "taken" ? "不是他的" : "不做了",
        at: f.evidenceAt ?? Date.now(),
        kind: "原话",
        line: q,
        ref: from,
      });
      closeTodo(id, f.state === "done" ? "done" : "dropped", why);
      clearPendingIf(p => p.kind === "todoDone" && p.todoId === id);
      closed.push({
        what: it.what,
        why: handoffFile && isReceivedLine(f.quote)
          ? `已发「${handoffFile}」且对方确认收到并接手后续`
          : relayedPeer
            ? `${chatPlace(from)}已由${relayedPeer.sender}上传「${handoffFile}」`
            : f.state === "taken" ? `${chatPlace(from)}里有人接了「${q}」` : `${chatPlace(from)}里说「${q}」`,
      });
      lines.push(`待办「${it.what}」${how}`);
    }
    if (it.kind === "offerItem" && resolveOfferItem(Number(it.id), it.idx ?? -1, { drop: why })) {
      const oid = Number(it.id);
      if (!pendingOffers().some((o) => o.id === oid)) {
        clearPendingIf((p) => p.kind === "meetingOffer" && (p.offerId === oid || !!p.more?.includes(oid)));
      }
      lines.push(`「${it.what}」${how}，不再问要不要记`);
    }
    if (it.kind === "eventOffer") {
      retireEventOffer(String(it.id));
      clearPendingIf((p) => p.kind === "workOffer" && p.goalId === it.id);
      lines.push(`「${it.what}」${how}，不再问要不要我做`);
    }
  }
  if (lines.length) { console.log(`[回头看] ${from}：${lines.join("；")}`); try { onChange?.(); } catch {  } }
  const bubble = closedBubbleText(closed);
  if (bubble) { try { onClosed?.(bubble); } catch {  } }
  return lines;
}

/** When a late cross-channel merge supplies the destination or a new task title, replay
 * the original group only. Do not treat files found on disk or received from peers as sent. */
export function reconcileDelivery(id: number, now = Date.now()) {
  if (privacyOn()) return;
  const task = todoById(id);
  if (!task || task.state !== "open" || !deliveryMilestone(task.what) || reopenedSuppressesEvidence(task, now)) return;
  const after = Math.max(Date.parse(task.createdAt), lastManualDecisionAt(task.originNote), now - TODO_WINDOW_MS);
  if (!Number.isFinite(after)) return;
  const candidates: { from: string; proof: Followup }[] = [];
  for (const from of originSourcesOf(task.originNote).filter(s => /^微信群「.+」$/.test(s))) {
    const group = uniqueGroupId(from.slice(4, -1));
    if (!group) continue;
    const history = chatEvidence("", after, now + 1, 300, group);
    const items = openTodos(-1).filter(t => originSourcesOf(t.originNote).includes(from)).map((t, i): FollowItem => ({
      ref: i + 1, id: t.id, kind: "todo", quote: "", what: t.what, destination: true, createdAt: Date.parse(t.createdAt),
      hasDue: !!t.dueAt, dueAt: t.dueAt,
    }));
    const sent = history.filter(p => ownSentFiles([p.text]).length);
    if (!sent.length) continue;
    const end = sent[sent.length - 1].atMs;
    const proofs = fileMilestoneUpdates(items.filter(t => t.createdAt! <= end),
      history.filter(p => p.atMs >= end).map(p => p.text), history.filter(p => p.atMs < end));
    for (const proof of proofs) if (proof.item.id === id) candidates.push({ from, proof });
  }
  if (candidates.length === 1) applyFollowups([candidates[0].proof], candidates[0].from);
}
