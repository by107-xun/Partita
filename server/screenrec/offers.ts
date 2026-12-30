import fs from "node:fs";
import type { MeetingOfferView } from "../../shared/protocol";
import { mentionsClassEnd, GUESSED_NEXT_DAY, dueFromBareClock, dueFromQuote } from "../judge/todoJudge";
import { localLongJudge } from "../judge/privateLong";
import { nearbySpeech, offlineSpokenTodos, reviewSpokenTodos } from "../goals/spokenTodo";
import { localJudgeOn } from "../localModel";
import { ownerAliases } from "../ownerAliases";
import { dataPath } from "../paths";
import { noteDecision } from "../ownerDecisions";
import { addTodo, closeTodo } from "../todos";
import { isLightweightMiniProgramTodo } from "../todoLogic";
import { fromNote, hardMergeConflict } from "../todoSame";
import { ownDoneAcrossChatsSince, ownDoneSince, pastRecapSince, sentAndAckedSince } from "../goals/ownDone";
import { settleTodoOfferHelp } from "../goals/eventOffers";
import { chatLabelFromSource, isChatSource, parseChatSource } from "../channels/protocol";
import { mailProgress, type MailSource } from "../google/progress";
import { findNameCandidates, sameSounding } from "../nameCandidates";
import { peopleAliasTable } from "../people";
import { ownerQuotes, WHY_LABEL, type OwnerQuote, type QuotePiece } from "./ownerQuotes";
import { getAppTimeZone } from "../timezone";
import { chatEvidence, listObserved } from "../observed/store";
import { metersBetween, trailSince, type Stay } from "../whereTrail";
import { timetable } from "../schedule/store";
import { hasExplicitClockTime, resolveScheduleAnchorLive } from "../context/groundingPacket";
import { resolveMatterLive } from "../matters/store";
import { privacyOn } from "../privacy";
import { reviewList, type ReviewOffer } from "./courseOffers";

export const isMailSource = (s: string): boolean => /^(?:Gmail|QQ邮箱|163邮箱|邮箱)(?:\s*·|\b)/.test(s);

export interface OfferItem extends OwnerQuote {
  title: string;
  when?: string;
  dueAt?: string;
  details?: string;
  projectDir?: string;
}
export interface Offer {
  wxGroup?: string;
  mailSource?: MailSource;
  present?: string[];
  id: number;
  fromMs: number;
  toMs: number;
  source: string;
  items: OfferItem[];
  state: "pending" | "done";
  quiet?: boolean;
  immediate?: boolean;
  decidedAt?: string;
  todoIds?: number[];
}

let offersFileOverride = "";
const file = () => offersFileOverride || dataPath("screenrec-offers.json");
export function _setOffersFileForTest(p: string | null): void { offersFileOverride = p ?? ""; }
const OFFER_KEEP_MS = 3 * 24 * 3600_000;
export const IMMEDIATE_OFFER_TTL_MS = 3 * 3600_000;
export const EPHEMERAL_PAST_DUE_GRACE_MS = 2 * 3600_000;
const EPHEMERAL_SOCIAL_RE = /(?:去吃|吃(?:饭|烧烤|火锅|海底捞|烤肉|夜宵|宵夜|早饭|午饭|晚饭|拉面|串|顿)|约饭|聚餐|喝(?:酒|咖啡|奶茶)|打瓦|无畏契约|开黑|五排|双排|打游戏|上号|看电影|逛街|散步)/;
const MEAL_OFFER_RE = /(?:去吃|吃(?:饭|烧烤|火锅|海底捞|烤肉|夜宵|宵夜|早饭|午饭|晚饭|拉面|串|顿)|约饭|聚餐|夜宵|宵夜)/;
const HARD_DELIVERABLE_RE = /(?:交|提交|报告|作业|报销|签字|盖章|审批|监考|面试|考试|答辩|PPT|论文|合同|发票|材料|表格|汇报|值班)/i;
const MEAL_SUBSTITUTION_RE = /(?:(?:带去|改去|改吃|去了|已在|正在吃|刚吃完|吃完了|吃了|在吃).{0,10}(?:海底捞|火锅|烧烤|烤肉|夜宵|宵夜|饭|餐|面|粉|菜|餐厅|食堂)|(?:海底捞|火锅|烧烤|烤肉|夜宵|宵夜).{0,16}(?:够吃|好吃|吃饱|结账|买单|排队|上菜|等位|两人|几个人|块|元))/;
const OWNER_SPEAKER_LINE_RE = /^(?:我（主人自己）|主人说|我说)[：:]/;

export function isEphemeralPastDueOfferItem(
  it: Pick<OfferItem, "title" | "text" | "atMs" | "dueAt" | "when">,
  offerToMs: number,
  now = Date.now(),
): boolean {
  if (!it.dueAt) return false;
  const dueMs = Date.parse(it.dueAt);
  if (!Number.isFinite(dueMs)) return false;
  if (HARD_DELIVERABLE_RE.test(it.title)) return false;
  const isEphemeralTopic = EPHEMERAL_SOCIAL_RE.test(`${it.title} ${it.text}`);
  const isImmediateProposal = Math.abs(dueMs - Math.max(it.atMs || 0, offerToMs)) <= 45 * 60_000;
  if (!isEphemeralTopic && !isImmediateProposal) return false;
  const grace = isImmediateProposal ? 90 * 60_000 : EPHEMERAL_PAST_DUE_GRACE_MS;
  return now >= dueMs + grace;
}

export function detectMealOrOutingResolved(
  it: Pick<OfferItem, "title" | "text" | "atMs" | "dueAt">,
  evidence: readonly { capturedAt: number; text: string; channel?: string }[],
  trail: readonly Pick<Stay, "lat" | "lon" | "from" | "last" | "left">[],
  now = Date.now(),
): string | null {
  if (!MEAL_OFFER_RE.test(`${it.title} ${it.text}`)) return null;
  if (HARD_DELIVERABLE_RE.test(it.title)) return null;
  const baseMs = it.atMs || 0;
  const dueMs = it.dueAt ? Date.parse(it.dueAt) : NaN;
  if (Number.isFinite(dueMs) && dueMs - baseMs > 3 * 3600_000) return null;

  const winEnd = Math.min(now, baseMs + 5 * 3600_000);
  for (const ev of evidence) {
    if (ev.capturedAt <= baseMs + 60_000 || ev.capturedAt > winEnd) continue;
    const trimmed = ev.text.trim();
    const isMicChannel = ev.channel === "recording" || ev.channel === "ambient";
    if (!isMicChannel && !OWNER_SPEAKER_LINE_RE.test(trimmed)) continue;
    if (/(?:明天|后天|下周|周末|周[一二三四五六日天]|改天|下次)/.test(trimmed)) continue;
    if (MEAL_SUBSTITUTION_RE.test(trimmed)) {
      return `后续动态显示已就餐/改换去处（「${trimmed.replace(OWNER_SPEAKER_LINE_RE, "").trim().slice(0, 36)}」）`;
    }
  }

  if (trail.length >= 2) {
    const endOf = (p: Pick<Stay, "last" | "left">) => p.left ?? p.last;
    const anchor = trail.find((p) => p.from <= baseMs + 15 * 60_000 && endOf(p) >= baseMs - 60 * 60_000)
      ?? trail.filter((p) => p.from <= baseMs + 10 * 60_000).at(-1);
    if (anchor) {
      const after = trail.filter((p) => endOf(p) > baseMs && p.from <= baseMs + 5 * 3600_000);
      let wentOutAt = 0;
      let awayMs = 0;
      let returnedAfterOut = false;
      for (const p of after) {
        const dist = metersBetween(anchor, p);
        const pEnd = endOf(p);
        if (dist >= 350) {
          if (!wentOutAt) wentOutAt = p.from;
          awayMs += Math.max(60_000, pEnd - p.from);
        } else if (wentOutAt && dist <= 300 && p.from >= wentOutAt + 20 * 60_000) {
          returnedAfterOut = true;
        }
      }
      const lastEnd = after.length ? endOf(after[after.length - 1]) : now;
      const spanAway = wentOutAt ? lastEnd - wentOutAt : 0;
      if (wentOutAt && (awayMs >= 20 * 60_000 || spanAway >= 30 * 60_000) && (returnedAfterOut || now >= baseMs + 3 * 3600_000)) {
        return returnedAfterOut ? "定位轨迹显示该时段已外出并返程，原即刻约饭提议已过时" : "定位轨迹显示该时段已外出，原即刻约饭提议已过时";
      }
    }
  }
  return null;
}

function isOfferExpired(o: Offer, now = Date.now()): boolean {
  const ttl = o.immediate ? IMMEDIATE_OFFER_TTL_MS : OFFER_KEEP_MS;
  if (now - o.toMs >= ttl) return true;
  if (o.state === "pending" && o.items.length > 0 && o.items.every((it) => isEphemeralPastDueOfferItem(it, o.toMs, now))) {
    return true;
  }
  return false;
}

function load(): Offer[] {
  try { return JSON.parse(fs.readFileSync(file(), "utf8")) as Offer[]; } catch { return []; }
}
function save(list: Offer[], now = Date.now()): void {
  const keep = list.filter((o) => !isOfferExpired(o, now));
  fs.writeFileSync(`${file()}.tmp`, JSON.stringify(keep, null, 2), "utf8");
  fs.renameSync(`${file()}.tmp`, file());
}

export function offerFor(meetingSince: number): Offer | undefined { return load().find((o) => o.id === meetingSince); }
export function pendingOffers(now = Date.now()): Offer[] { return load().filter((o) => o.state === "pending" && !isOfferExpired(o, now)); }
function forReview(pending: Offer[]): ReviewOffer[] {
  if (!pending.length || privacyOn()) return pending;
  try {
    let photos: ReturnType<typeof listObserved> | undefined;
    return reviewList(pending, {
      entries: timetable(),
      photos: () => photos ??= listObserved({ channel: "phone", doing: "拍照", limit: 80 }),
      chat: (o, start, end) => {
        const label = chatLabelFromSource(o.source);
        return label ? chatEvidence(label, start, end, 160, o.wxGroup).map(r => r.text) : [];
      },
    });
  } catch { return pending; }
}
export function reviewOffers(now = Date.now()): ReviewOffer[] { return forReview(pendingOffers(now)); }
export function reviewOfferFor(id: number): ReviewOffer | undefined { return reviewOffers().find(o => o.id === id); }

export function latestPendingOfferId(source: string): number | undefined {
  const hits = load().filter((o) => o.state === "pending" && !o.immediate && o.source === source);
  return hits.length ? hits[hits.length - 1].id : undefined;
}

export function selfTitle(q: OwnerQuote): string {
  const own = q.text.split("【你】").pop() ?? q.text;
  const s = own.replace(/^(好的?|好嘞|嗯+|行|可以|没问题|收到|那|那个|对)[，,、\s]*/g, "").trim() || own;
  return `${s.length > 26 ? `${s.slice(0, 26)}…` : s}（你说的）`;
}

export function fallbackTitle(q: OwnerQuote, names: readonly string[]): string {
  const t = q.text.replace(/^…|…$/g, "");
  const cap = (s: string) => (s.length > 30 ? `${s.slice(0, 30)}…` : s);
  if (q.why === "everyone") {
    const m = /[0-9一二三四五六七八九十廿]+号|之前|截止|尽快|不要|不允许|不能|禁止|务必|必须|记得|一定要/.exec(t);
    return cap(m ? t.slice(Math.max(0, m.index - 10), m.index + 20) : t.slice(0, 24));
  }
  let k = -1, len = 0;
  for (const n of names) { const i = t.lastIndexOf(n); if (i > k) { k = i; len = n.length; } }
  if (k < 0) return cap(t.slice(0, 24));
  const before = t.slice(Math.max(0, k - 24), k);
  const cut = Math.max(...["然后", "就是", "接下来", "关于", "那么"].map((w) => { const i = before.lastIndexOf(w); return i < 0 ? -1 : i + w.length; }));
  const start = cut >= 0 ? k - before.length + cut : Math.max(0, k - 12);
  return cap(t.slice(start, k + len + 16));
}

export async function buildOffer(meeting: { since: number; until: number; source: string }, pieces: readonly QuotePiece[], useModel = localJudgeOn()): Promise<Offer | null> {
  if (offerFor(meeting.since)) return offerFor(meeting.since) ?? null;
  const names = ownerAliases().map((a) => a.alias);
  const inMeeting = pieces.filter((p) => p.atMs >= meeting.since - 30_000 && p.atMs <= meeting.until + 30_000);
  const quotes = ownerQuotes(inMeeting, names);
  const candidates = quotes.map(q => ({
    ...q, what: q.why === "self" ? selfTitle(q) : fallbackTitle(q, names), quote: q.text,
  }));
  const offline = () => offlineSpokenTodos(inMeeting, names);
  for (const p of offline()) if (!candidates.some(c => c.atMs === p.atMs && c.quote.includes(p.quote))) candidates.push(p);
  const reviewed = useModel
    ? await reviewSpokenTodos(localLongJudge, candidates, p => nearbySpeech(inMeeting, p.atMs, p.quote)).catch(() => offline())
    : offline();
  const items: OfferItem[] = [];
  for (const { what: title, quote: _quote, ...q } of reviewed) {
    const others = [...findNameCandidates(q.text).filter(c => c.strong).map(c => c.name), ...peopleAliasTable().flatMap(r => [r.alias, r.to])]
      .filter(n => !names.some(mine => sameSounding(mine, n) || mine.includes(n) || n.includes(mine)));
    if (!others.some(n => title.includes(n))) items.push({ ...q, title });
  }
  const existing = offerFor(meeting.since);
  if (existing) return existing;
  if (!items.length) return null;
  const offer: Offer = { id: meeting.since, fromMs: meeting.since, toMs: meeting.until, source: meeting.source, items, state: "pending" };
  save([...load().filter((o) => o.id !== offer.id), offer]);
  console.log(`[录屏·会后清单] ${meeting.source}：跟主人有关的 ${items.filter((i) => i.why !== "everyone").length} 条、对所有人的 ${items.filter((i) => i.why === "everyone").length} 条`);
  return offer;
}

export function addChatTodoOffer(
  source: string,
  picks: readonly { what: string; quote: string; mine: boolean; when?: string; dueAt?: string; details?: string; projectDir?: string; atMs?: number }[],
  atMs: number,
  quiet = false,
  mailSource?: MailSource,
  present?: readonly string[],
  opts: { immediate?: boolean; wxGroup?: string } = {},
): number {
  const list = load();
  const nowMs = Date.now();
  const pendingTitles = new Set(list.filter((o) => o.state === "pending" && !isOfferExpired(o, nowMs) && o.source === source).flatMap((o) => o.items.map((it) => it.title)));
  const sameSourceItems = list.filter((o) => o.source === source).flatMap((o) => o.items);
  const askedQuotes = new Set(sameSourceItems.map((it) => `${it.atMs}|${it.text.replace(/\s+/g, "")}`));
  const CROSS_DONE_COOLDOWN_MS = 12 * 3600_000;
  const isMail = isMailSource(source);
  const crossPendingEntries = list
    .filter((o) => o.state === "pending" && !isOfferExpired(o, nowMs) && o.source !== source && (!o.quiet || o.immediate) && !(isMail && isMailSource(o.source)))
    .flatMap((o) => o.items.map((it, idx) => ({ offer: o, item: it, idx })));
  const crossRecentDoneEntries = list
    .filter((o) => o.state === "done" && o.source !== source && !(isMail && isMailSource(o.source)) && (Math.abs(nowMs - o.toMs) <= CROSS_DONE_COOLDOWN_MS || Math.abs(atMs - o.toMs) <= CROSS_DONE_COOLDOWN_MS))
    .flatMap((o) => o.items.map((it) => ({ offer: o, item: it })));
  const acoustic = (s: string) => /随身听|会议纪要|课堂纪要|会议|一直听/.test(s) && !isChatSource(s);
  const priorAudio = acoustic(source) ? list.filter(o => acoustic(o.source)).flatMap(o => o.items) : [];
  const isAudioSrc = acoustic(source);
  let mutatedExisting = false;
  const items: OfferItem[] = picks.filter((p) => {
    const itemAt = p.atMs ?? atMs;
    const flatQ = p.quote.replace(/\s+/g, "");
    if (priorAudio.some(i => Math.abs(i.atMs - itemAt) <= 60_000 && (i.title === p.what ||
      (flatQ.length >= 6 && i.text.replace(/\s+/g, "").includes(flatQ)) ||
      (i.text.length >= 6 && flatQ.includes(i.text.replace(/\s+/g, "")))))) return false;
    const pCore = compactQuoteCore(p.quote);
    if (pCore.length >= 6 && sameSourceItems.some((i) => Math.abs(i.atMs - itemAt) <= 5 * 60_000 && compactQuoteCore(i.text) === pCore)) {
      return false;
    }
    if (pendingTitles.has(p.what) || askedQuotes.has(`${itemAt}|${flatQ}`) || askedQuotes.has(`${atMs}|${flatQ}`)) {
      return false;
    }
    const incomingForConflict = {
      what: p.what,
      quote: p.quote,
      from: source,
      ...(p.dueAt ? { dueAt: p.dueAt } : {}),
    };
    const hitPending = crossPendingEntries.find(({ offer, item }) =>
      quotesMatchAcrossSources(item.text, p.quote)
      && !hardMergeConflict(incomingForConflict, {
        what: item.title,
        quote: item.text,
        from: offer.source,
        ...(item.dueAt ? { dueAt: item.dueAt } : {}),
      }),
    );
    if (hitPending) {
      const { offer, item } = hitPending;
      const promoted = offer.items.length === 1 && shouldPromoteOfferSource({ source: offer.source, text: item.text }, { source, quote: p.quote });
      if (promoted) {
        console.log(`[待确认·来源校正] 转发/截图来源「${offer.source}」→ 一手文字来源「${source}」`);
        offer.source = source;
        mutatedExisting = true;
      }
      const nextTitle = p.what.trim().slice(0, 60);
      if (nextTitle && nextTitle !== item.title && (promoted || nextTitle.length >= item.title.length)) {
        item.title = nextTitle;
        mutatedExisting = true;
      }
      const nextQuote = p.quote.trim().slice(0, 200);
      if (nextQuote && !item.text.includes(nextQuote)) {
        item.text = promoted ? `${nextQuote}｜${item.text}`.slice(0, 260) : `${item.text}｜${nextQuote}`.slice(0, 260);
        mutatedExisting = true;
      }
      if (!opts.immediate && !quiet && offer.immediate && offer.items.length === 1) {
        delete offer.immediate;
        delete offer.quiet;
        mutatedExisting = true;
      }
      console.log(`[待确认·跨会话同原话合并] 「${p.what.slice(0, 24)}」（${source}）已并入「${offer.source}」现有卡片，不再重复建卡`);
      return false;
    }
    const hitDone = crossRecentDoneEntries.find(({ offer, item }) =>
      quotesMatchAcrossSources(item.text, p.quote)
      && !hardMergeConflict(incomingForConflict, {
        what: item.title,
        quote: item.text,
        from: offer.source,
        ...(item.dueAt ? { dueAt: item.dueAt } : {}),
      }),
    );
    if (hitDone) {
      console.log(`[待确认·跨会话已处理跳过] 「${p.what.slice(0, 24)}」（${source}）与近 12h 已处理的「${hitDone.offer.source}」同原话，不再重复打扰`);
      return false;
    }
    if (isAudioSrc) {
      const alreadyDone = ownDoneAcrossChatsSince(p.what, p.quote, itemAt, nowMs);
      if (alreadyDone) {
        console.log(`[待确认·跨源已办过滤] 「${p.what.slice(0, 28)}」（${source}）→ 主人已在「${alreadyDone.chat}」说过：「${alreadyDone.line.slice(0, 50)}」`);
        return false;
      }
    }
    return true;
  }).map((p) => {
    const itemAt = p.atMs ?? atMs;
    const matterHit = resolveMatterLive({ what: p.what, quote: p.quote, atMs: itemAt, now: nowMs });
    const vagueTimeOnly = !p.dueAt || !hasExplicitClockTime(`${p.what} ${p.quote} ${p.when ?? ""}`);
    const anchorHit = !matterHit && vagueTimeOnly ? resolveScheduleAnchorLive(p.what, p.quote, itemAt, nowMs) : null;
    const enrichedTitle = matterHit?.suggestedTitle || anchorHit?.enrichedWhat || p.what;
    const resolvedDue = (matterHit?.dueAt && vagueTimeOnly ? matterHit.dueAt : "") || anchorHit?.dueAt || p.dueAt;
    const anchorReason = matterHit?.reason || anchorHit?.reason || "";
    const mergedDetails = anchorReason
      ? [p.details, anchorReason].filter(Boolean).join("｜")
      : p.details;
    return {
      atMs: itemAt,
      text: p.quote,
      why: p.mine ? "named" : "everyone",
      unsure: false,
      title: enrichedTitle,
      ...(p.when ? { when: p.when } : {}),
      ...(resolvedDue ? { dueAt: resolvedDue } : {}),
      ...(mergedDetails ? { details: mergedDetails } : {}),
      ...(p.projectDir ? { projectDir: p.projectDir } : {}),
    };
  });
  if (!items.length) {
    if (mutatedExisting) save(list, nowMs);
    return 0;
  }
  const immediate = opts.immediate === true;
  if (immediate) {
    const existingImm = list.find((o) => o.state === "pending" && o.immediate && o.source === source && !isOfferExpired(o));
    if (existingImm) {
      existingImm.items.push(...items);
      existingImm.fromMs = Math.min(existingImm.fromMs, ...items.map((it) => it.atMs));
      existingImm.toMs = Math.max(existingImm.toMs, ...items.map((it) => it.atMs), atMs);
      if (present?.length) existingImm.present = [...new Set([...(existingImm.present ?? []), ...present])];
      save(list);
      return items.length;
    }
  }
  let id = atMs;
  while (list.some((o) => o.id === id)) id++;
  const fromMs = Math.min(...items.map((it) => it.atMs));
  const toMs = Math.max(...items.map((it) => it.atMs), atMs);
  list.push({
    id, fromMs, toMs, source, items, state: "pending",
    ...(quiet || immediate ? { quiet: true } : {}),
    ...(immediate ? { immediate: true } : {}),
    ...(mailSource ? { mailSource } : {}),
    ...(opts.wxGroup ? { wxGroup: opts.wxGroup } : {}),
    ...(present?.length ? { present: [...present] } : {}),
  });
  save(list);
  return items.length;
}

export function answerOffer(id: number, picks: readonly { i: number; title?: string }[], via: "console" | "voice" = "console"): number[] {
  const list = load();
  const now = Date.now();
  const o = forReview(list.filter(x => x.state === "pending" && !isOfferExpired(x, now))).find(x => x.id === id);
  if (!o || picks.some(p => !Number.isInteger(p.i) || !o.items[p.i])) return [];
  picks = [...new Map(picks.map(p => [p.i, p])).values()];
  const hm = (ms: number) => new Date(ms).toLocaleString("zh-CN", { timeZone: getAppTimeZone(), hour12: false }).slice(0, -3);
  const ids: number[] = [];
  const answeredAt = new Date().toISOString();
  const picked = new Map(picks.map((p) => [p.i, p]));
  const voiceYes = via === "voice" && picks.length > 0;
  const noted: { i: number; todoId?: number }[] = [];
  for (const p of picks) {
    const it = o.items[p.i];
    if (!it) continue;
    const rawWhat = (p.title ?? it.title).trim().slice(0, 60);
    const nowAnswer = Date.now();
    const later = it.dueAt && Date.parse(it.dueAt) > nowAnswer ? it.dueAt : "";
    const known = later || dueFromQuote(it.text, it.atMs, nowAnswer) || (it.when && !mentionsClassEnd(it.text) ? dueFromQuote(it.when, it.atMs, nowAnswer) : "");
    const matterMatch = resolveMatterLive({ what: rawWhat, quote: it.text, atMs: it.atMs, now: nowAnswer });
    const vagueClock = !known || !hasExplicitClockTime(`${rawWhat} ${it.text} ${it.when ?? ""}`);
    const anchorMatch = !matterMatch && vagueClock ? resolveScheduleAnchorLive(rawWhat, it.text, it.atMs, nowAnswer) : null;
    const what = (matterMatch?.suggestedTitle || anchorMatch?.enrichedWhat || rawWhat).slice(0, 60);
    const guessed = known || matterMatch?.dueAt || anchorMatch || it.dueAt || o.memberIds ? "" : dueFromBareClock(it.text, it.atMs, nowAnswer);
    const dueAt = (matterMatch?.dueAt && vagueClock ? matterMatch.dueAt : "") || anchorMatch?.dueAt || known || guessed;
    const extraNote = [
      matterMatch ? `事项档案：${matterMatch.reason}` : "",
      anchorMatch ? `日程联动：${anchorMatch.reason}` : "",
      it.details ? `关键口径：${it.details}` : "",
      it.projectDir ? `相关目录：${it.projectDir}` : "",
      o.present?.length ? `当时在场（声纹认的）：${o.present.join("、")}` : "",
    ].filter(Boolean).join("｜");
    const chatMeta = parseChatSource(o.source);
    const originLead = isMailSource(o.source)
      ? "邮件主题和摘要"
      : chatMeta
        ? `${chatMeta.platformLabel}原话`
        : o.source.startsWith("一直听")
          ? "一直听原话"
          : o.source.startsWith("课堂纪要")
            ? "课堂原话"
            : "会上原话";
    const tid = addTodo({
      what,
      ...(dueAt ? { dueAt } : {}),
      origin: "extracted",
      discharge: dueAt ? "at_time" : "on_say_done",
      confidence: null,
      originNote: `${originLead}（${o.source}，${hm(it.atMs)}，${isMailSource(o.source) ? "已确认的邮件请求" : WHY_LABEL[it.why]}）：${it.text}${guessed ? GUESSED_NEXT_DAY : ""}${extraNote ? `\n${extraNote}` : ""}`,
    });
    if (tid) {
      ids.push(tid);
      if (isMailSource(o.source)) {
        const oldId = /https:\/\/mail\.google\.com\/mail\/#all\/([a-z\d]+)$/i.exec(o.source)?.[1];
        const source = o.mailSource ?? (oldId ? { messageId: oldId, at: o.fromMs } : null);
        if (source) mailProgress()?.link(tid, source);
      }
      const isNonChat = !isChatSource(o.source);
      const said = isNonChat
        ? (isMailSource(o.source) ? null : ownDoneAcrossChatsSince(what, it.text, it.atMs, now))
        : ownDoneSince(o.source, what, it.text, it.atMs, now);
      if (said) closeTodo(tid, "done", `你在「${said.chat}」说过：「${said.line.slice(0, 60)}」`);
      else if (!isNonChat) {
        const acked = sentAndAckedSince(o.source, it.text, it.atMs);
        if (acked) closeTodo(tid, "done", `你在「${acked.chat}」发了「${acked.file}」，对方回了「${acked.ack}」`);
      }
    }
    noted.push({ i: p.i, ...(tid ? { todoId: tid } : {}) });
  }
  if (picks.length && !ids.length && o.memberIds) return [];
  const members = new Set(o.memberIds ?? [o.id]);
  for (const raw of list) if (members.has(raw.id)) {
    raw.state = "done"; raw.decidedAt = answeredAt; raw.todoIds = ids;
  }
  save(list);
  try {
    const acceptedItems = picks
      .map((p) => {
        const it = o.items[p.i];
        return it ? { title: (p.title ?? it.title).trim().slice(0, 60), quote: it.text } : null;
      })
      .filter((x): x is { title: string; quote: string } => x !== null);
    for (const member of o.memberIds ?? []) settleTodoOfferHelp({ todoOfferId: member, accepted: false, source: o.source });
    settleTodoOfferHelp({
      todoOfferId: id,
      accepted: ids.length > 0,
      source: o.source,
      acceptedItems,
    });
  } catch {  }
  o.items.forEach((it, i) => {
    const got = noted.find((x) => x.i === i);
    noteDecision({
      at: answeredAt, kind: "todo_offer", via,
      choice: picked.has(i) ? "yes" : voiceYes && it.why === "everyone" ? "not_asked" : "no",
      from: o.source, offeredAt: new Date(o.toMs).toISOString(), id: String(o.id),
      title: (picked.get(i)?.title ?? it.title).trim().slice(0, 60), quote: it.text.slice(0, 200), reason: WHY_LABEL[it.why],
      ...(got?.todoId ? { todoId: got.todoId } : {}),
    });
  });
  console.log(`[录屏·会后清单] 主人${picks.length ? `挑了 ${picks.length} 条，记下 ${ids.length} 条` : "说都不用"}`);
  return ids;
}

export function resolveOfferItem(offerId: number, idx: number, how: { drop: string } | { when: string }): boolean {
  const list = load();
  const o = list.find((x) => x.id === offerId && x.state === "pending");
  const it = o?.items[idx];
  if (!o || !it) return false;
  if ("when" in how) it.dueAt = how.when;
  else {
    o.items.splice(idx, 1);
    if (!o.items.length) {
      o.state = "done"; o.decidedAt = new Date().toISOString();
      try { settleTodoOfferHelp({ todoOfferId: o.id, accepted: false, source: o.source }); } catch {  }
    }
    console.log(`[录屏·会后清单] 划掉一条（${how.drop}）`);
  }
  save(list);
  return true;
}

export function sweepResolvedOffers(now = Date.now()): { dropped: number; items: { offerId: number; source: string; title: string; why: string }[] } {
  const list = load();
  const dropped: { offerId: number; source: string; title: string; why: string }[] = [];
  let recentEvidenceCache: { capturedAt: number; text: string; channel?: string }[] | null = null;
  let recentTrailCache: Stay[] | null = null;
  const getEvidence = () => {
    if (recentEvidenceCache !== null) return recentEvidenceCache;
    try {
      const chatEv = chatEvidence("", now - 24 * 3600_000, now + 60_000, 200)
        .map((r) => ({ capturedAt: r.atMs, text: r.text, channel: "chat" }));
      const recEv = listObserved({ channel: "recording", limit: 100 })
        .map((r) => ({ capturedAt: r.fromMs, text: r.statement, channel: "recording" }));
      const ambEv = listObserved({ channel: "ambient", limit: 100 })
        .map((r) => ({ capturedAt: r.fromMs, text: r.statement, channel: "ambient" }));
      recentEvidenceCache = [...chatEv, ...recEv, ...ambEv];
    } catch { recentEvidenceCache = []; }
    return recentEvidenceCache;
  };
  const getTrail = () => {
    if (recentTrailCache !== null) return recentTrailCache;
    try { recentTrailCache = trailSince(now - 24 * 3600_000); } catch { recentTrailCache = []; }
    return recentTrailCache;
  };

  for (const o of list) {
    if (o.state !== "pending") continue;
    if (isMailSource(o.source)) continue;
    const isNonChat = !isChatSource(o.source);
    for (let i = o.items.length - 1; i >= 0; i--) {
      const it = o.items[i];
      let why = "";
      if (isEphemeralPastDueOfferItem(it, o.toMs, now)) {
        why = `短期活动/约饭已过约定时间（${it.when || it.dueAt}）`;
      }
      if (!why && MEAL_OFFER_RE.test(`${it.title} ${it.text}`)) {
        const sub = detectMealOrOutingResolved(it, getEvidence(), getTrail(), now);
        if (sub) why = sub;
      }
      const said = !why ? (isNonChat
        ? ownDoneAcrossChatsSince(it.title, it.text, it.atMs, now)
        : ownDoneSince(o.source, it.title, it.text, it.atMs, now)) : null;
      if (!why && said) {
        why = `你在「${said.chat}」说过：「${said.line.slice(0, 60)}」`;
      } else if (!why && !isNonChat) {
        const acked = sentAndAckedSince(o.source, it.text, it.atMs, now);
        if (acked) {
          why = `你在「${acked.chat}」发了「${acked.file}」，对方回了「${acked.ack}」`;
        } else {
          const recap = pastRecapSince(o.source, it.title, it.text, it.atMs, now);
          if (recap) why = `${recap.reason}（「${recap.evidence.slice(0, 40)}」）`;
        }
      }
      if (!why) continue;
      o.items.splice(i, 1);
      dropped.push({ offerId: o.id, source: o.source, title: it.title, why });
      console.log(`[待确认·上下文消除] 「${it.title.slice(0, 28)}」（${o.source}）→ ${why}`);
    }
    if (!o.items.length) {
      o.state = "done";
      o.decidedAt = new Date(now).toISOString();
      try { settleTodoOfferHelp({ todoOfferId: o.id, accepted: false, source: o.source, now }); } catch {  }
    }
  }
  if (dropped.length) save(list);
  return { dropped: dropped.length, items: dropped };
}

export function retireOffersForClosedTodo(todo: { what: string; originNote: string }, now = Date.now()): number {
  const parsed = fromNote(todo.originNote);
  const src = parsed.from ?? "";
  const quote = parsed.quote;
  const flat = (s: string) => s.replace(/[\s，。,.！？!?、：:「」“”"'（）()]/g, "");
  const fq = flat(quote), fw = flat(todo.what);
  const list = load();
  let removed = 0;
  for (const o of list) {
    if (o.state !== "pending") continue;
    const sameSrc = !src || o.source === src;
    for (let i = o.items.length - 1; i >= 0; i--) {
      const it = o.items[i];
      const sameQuote = sameSrc
        ? (fq.length >= 6 && (flat(it.text).includes(fq) || fq.includes(flat(it.text))))
        : (fq.length >= 10 && quotesMatchAcrossSources(it.text, quote));
      const sameTitle = sameSrc && fw.length >= 4 && flat(it.title) === fw;
      if (!sameQuote && !sameTitle) continue;
      o.items.splice(i, 1);
      removed++;
      console.log(`[待确认·联动消除] 对应正式待办「${todo.what.slice(0, 24)}」已办完 → 同步划掉「${it.title.slice(0, 24)}」`);
    }
    if (!o.items.length) { o.state = "done"; o.decidedAt = new Date(now).toISOString(); }
  }
  if (removed) save(list);
  return removed;
}

const SCREENSHOT_SOURCE_RE = /^手机(截图|拍的照片|里的文件)?/;
const SCREENSHOT_QUOTE_RE = /\[图片\]|图上的字|聊天截图|转发的截图|画面：一张聊天截图|^\s*\d{1,2}[:：]\d{2}\s*\/\s*[^/\n]{1,16}\s*\//;

export function stripQuoteChrome(text: string): string {
  let s = String(text ?? "").trim();
  s = s
    .replace(/我（主人自己）\s*发了图片[：:]\s*/g, "")
    .replace(/\[图片(?:·[^\]]+)?\]\s*/g, "")
    .replace(/(?:图上的字|聊天截图|画面)[：:]\s*/g, "")
    .replace(/^[「『"']+|[」』"']+$/g, "")
    .trim();
  for (let round = 0; round < 3; round++) {
    const next = s
      .replace(/^\d{1,2}[:：]\d{2}\s*[/｜|]\s*/, "")
      .replace(/^[^\s：:/｜|\n]{1,16}\s*[:：/｜|]\s*/, (m, offset, whole) => {
        const rest = String(whole).slice(offset + m.length).trim();
        return rest.length >= 6 ? "" : m;
      })
      .replace(/^@[^\s@，,。！？!?：:]{1,28}(?:[（(][^）)\s]{1,16}[）)])?\s*/, "")
      .trim();
    if (next === s) break;
    s = next;
  }
  return s;
}

export function compactQuoteCore(text: string): string {
  return stripQuoteChrome(text)
    .toLowerCase()
    .replace(/[\s\u3000，。,.！？!?、：:「」『』“”"'（）()【】\[\]/｜|\-—~～…]+/g, "");
}

function charBigrams(s: string): Set<string> {
  const g = new Set<string>();
  for (let i = 0; i + 1 < s.length; i++) g.add(s.slice(i, i + 2));
  return g;
}

export function quotesMatchAcrossSources(aText: string, bText: string): boolean {
  const segsA = String(aText ?? "").split(/[｜|]/).map((x) => x.trim()).filter(Boolean);
  const segsB = String(bText ?? "").split(/[｜|]/).map((x) => x.trim()).filter(Boolean);
  const listA = segsA.length ? segsA : [aText];
  const listB = segsB.length ? segsB : [bText];
  const shotLike = SCREENSHOT_QUOTE_RE.test(aText) || SCREENSHOT_QUOTE_RE.test(bText);
  const minLen = shotLike ? 8 : 10;
  for (const sa of listA) {
    const ca = compactQuoteCore(sa);
    if (ca.length < minLen) continue;
    for (const sb of listB) {
      const cb = compactQuoteCore(sb);
      if (cb.length < minLen) continue;
      if (ca === cb || ca.includes(cb) || cb.includes(ca)) return true;
      if (ca.length >= 10 && cb.length >= 10) {
        const ga = charBigrams(ca);
        const gb = charBigrams(cb);
        let hits = 0;
        for (const x of ga) if (gb.has(x)) hits++;
        const dice = (2 * hits) / (ga.size + gb.size);
        if (dice >= 0.72) return true;
      }
    }
  }
  return false;
}

export function isScreenshotLikeSource(source: string, text: string): boolean {
  if (SCREENSHOT_SOURCE_RE.test(source.trim())) return true;
  if (SCREENSHOT_QUOTE_RE.test(text)) return true;
  return false;
}

export function shouldPromoteOfferSource(
  existing: { source: string; text: string },
  incoming: { source: string; quote: string },
): boolean {
  const incSrc = incoming.source.trim();
  const extSrc = existing.source.trim();
  if (!incSrc || incSrc === extSrc) return false;
  if (!isChatSource(incSrc)) return false;
  if (isScreenshotLikeSource(incSrc, incoming.quote)) return false;

  if (isScreenshotLikeSource(extSrc, existing.text)) return true;

  const incName = chatLabelFromSource(incSrc);
  const extName = chatLabelFromSource(extSrc);
  const incHasOwnSpeaker = Boolean(incName && new RegExp(`(?:^|\\n|｜)${incName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[：:]`).test(incoming.quote));
  const extHasOwnSpeaker = Boolean(extName && new RegExp(`(?:^|\\n|｜)${extName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[：:]`).test(existing.text));
  if (incHasOwnSpeaker && !extHasOwnSpeaker && !incSrc.includes("群「")) return true;

  return false;
}

export function upgradePendingOfferItem(
  offerId: number,
  itemIdx: number,
  patch: { source?: string; title?: string; quote?: string; when?: string; dueAt?: string; promoteFromImmediate?: boolean },
): boolean {
  const list = load();
  const o = list.find((x) => x.id === offerId && x.state === "pending");
  const it = o?.items[itemIdx];
  if (!o || !it) return false;
  let changed = false;

  if (patch.promoteFromImmediate && o.immediate && o.items.length === 1) {
    delete o.immediate;
    delete o.quiet;
    changed = true;
  }

  const promotedSource = Boolean(
    patch.source
    && o.items.length === 1
    && shouldPromoteOfferSource({ source: o.source, text: it.text }, { source: patch.source, quote: patch.quote ?? "" }),
  );
  if (promotedSource && patch.source) {
    console.log(`[待确认·来源校正] 转发/截图来源「${o.source}」→ 一手文字来源「${patch.source}」`);
    o.source = patch.source;
    changed = true;
  }

  const nextTitle = patch.title?.trim().slice(0, 60);
  const upgradingPlaceholder = Boolean(
    nextTitle
    && isLightweightMiniProgramTodo(it.title, it.text)
    && !isLightweightMiniProgramTodo(nextTitle),
  );
  if (nextTitle && nextTitle !== it.title && (promotedSource || upgradingPlaceholder || nextTitle.length >= it.title.length)) {
    it.title = nextTitle;
    changed = true;
  }
  const nextQuote = patch.quote?.trim().slice(0, 200);
  if (nextQuote && !it.text.includes(nextQuote)) {
    it.text = promotedSource
      ? `${nextQuote}｜${it.text}`.slice(0, 260)
      : `${it.text}｜${nextQuote}`.slice(0, 260);
    changed = true;
  }
  if (patch.when && !it.when) {
    it.when = patch.when;
    changed = true;
  }
  if (patch.dueAt && !it.dueAt) {
    it.dueAt = patch.dueAt;
    changed = true;
  }
  if (changed) save(list);
  return changed;
}

export function offersView(): MeetingOfferView[] {
  return reviewOffers().map((o) => ({
    id: o.id, from: new Date(o.fromMs).toISOString(), to: new Date(o.toMs).toISOString(), source: o.source,
    ...(o.quiet ? { quiet: true } : {}),
    ...(o.immediate ? { immediate: true } : {}),
    items: o.items.map((it) => ({
      at: new Date(it.atMs).toISOString(),
      why: isMailSource(o.source) ? "邮件摘要中的请求（待确认）" : WHY_LABEL[it.why],
      mine: it.why !== "everyone",
      unsure: it.unsure,
      quote: it.details ? `${it.details}\n原话 · ${it.text}` : it.text,
      title: it.title,
    })),
  }));
}
