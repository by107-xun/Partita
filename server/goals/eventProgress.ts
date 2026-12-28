import { timeSpanAt } from "../judge/todoJudge";
import { extractTodoVenues } from "./attended";
import { currentReply, forwardedChat } from "./ownLine";
import { remoteTask, sameMeetingPlatform, taskConditions } from "./taskConditions";
import { nearEvent, ownAssertion, ownerCorrection, resultFor, sessionFor, simpleAttendance, uniqueReport, type EventTarget } from "./taskEvidence";
import type { Stay } from "../whereTrail";

const MIN = 60_000;
export interface EventLine { text: string; atMs: number; channelId: string; receivedAt?: number }
export interface ScheduledTarget extends EventTarget { id: number; dueAt: string; createdAt: number; original?: string }
export interface EventLink {
  noticeAt?: number;
  originalAt?: number;
  venue: string;
  inherited: boolean;
  conflict?: boolean;
  remote?: boolean;
}
export interface EventProgress extends EventLink {
  id: number;
  what: string;
  dueAt: string;
  stage: "scheduled" | "heading" | "nearby" | "present" | "awaiting" | "joined" | "awaitingResult" | "reported";
  sessionEndedAt?: number;
  reason: string;
  holdUntil: number;
  presenceAt?: number;
  report?: EventLine;
}

const compact = (s: string) => s.replace(/[\s·（()），,。!！:：]/g, "");
const noSpeaker = (s: string) => s.replace(/^[^：:\n]{1,48}[：:]/, "").trim();
const BODY_NOISE = /参加|参与|提前到场|准时到场|准时参加|按时|通知|今天|明天|下午|上午|晚上|所有人|活动|安排|地点|时间|集合|出席|举行|调整|开始|结束|\d+[年月日点时分号]|\d+[:：]\d+/g;

function sameSubject(title: string, body: string): boolean {
  const clean = (s: string) => s.replace(BODY_NOISE, " ").replace(/[^\p{Script=Han}a-zA-Z0-9]+/gu, " ");
  const b = clean(body);
  for (const token of clean(title).split(" ")) {
    if (token.length < 2) continue;
    const size = Math.min(3, token.length);
    for (let i = 0; i <= token.length - size; i++) {
      const part = token.slice(i, i + size);
      if (!/^\d+$/.test(part) && b.includes(part)) return true;
    }
  }
  return false;
}

function venueField(text: string): string {
  const field = /(?:地点|地址|场地|会场|位置|集合点|场馆)(?:调整|变更|更改|改)?(?:为|至|到|[：:])\s*([^，,。；;！!‼\n📌📍@]{2,64})/.exec(text)?.[1];
  if (field) return field.trim();
  return extractTodoVenues(text)[0] ?? "";
}

function scheduleTime(body: string, at: number): number {
  const current = body.replace(/[（(](?:本周|星期|周|礼拜)[一二三四五六日天][)）]/g, "").replace(/：(?=\d{2})/g, ":");
  return Date.parse(timeSpanAt(current, at).at);
}

function quotedOriginal(line: EventLine, lines: readonly EventLine[]): EventLine | undefined {
  const fragment = /（回复[^「\n]*「([\s\S]+?)」）\s*\[引用\]/.exec(line.text)?.[1];
  if (!fragment || !line.channelId) return;
  const prefix = compact(fragment.replace(/[…\.]+$/, ""));
  if (prefix.length < 12) return;
  const originals = lines.filter(x => x.atMs < line.atMs && x.channelId === line.channelId && !forwardedChat(x.text)
    && compact(noSpeaker(x.text)).startsWith(prefix));
  if (new Set(originals.map(x => compact(x.text))).size === 1) return originals.at(-1);
}

export function linkEvent(t: ScheduledTarget, lines: readonly EventLine[]): EventLink {
  const direct = venueField(t.what);
  const original = venueField(currentReply(t.original ?? ""));
  const fallback: EventLink = remoteTask(t) ? { venue: "", inherited: false, remote: true }
    : { venue: direct || original, inherited: !direct && !!original };
  const due = Date.parse(t.dueAt);
  const possible = lines.filter(x => {
    if (x.atMs > due || forwardedChat(x.text)) return false;
    const body = currentReply(x.text);
    return !/[?？]|暂定|如果|取消|不举办|听说|可能/.test(body)
      && sameSubject(t.what, body) && scheduleTime(body, x.atMs) === due;
  }).sort((a, b) => b.atMs - a.atMs);
  const notice = possible[0];
  if (!notice) return fallback;
  const current = currentReply(notice.text);
  if (possible.some(x => x.channelId !== notice.channelId && compact(currentReply(x.text)) !== compact(current))) {
    return { venue: direct, inherited: false, conflict: true };
  }
  const revocation = lines.some(x => x.channelId === notice.channelId && x.atMs > notice.atMs
    && sameSubject(t.what, currentReply(x.text)) && /取消|停办|作废|延期|改期|改到|调整至|地点变更/.test(currentReply(x.text))
    && !/[?？]/.test(currentReply(x.text)));
  if (revocation) return { venue: "", inherited: false, conflict: true };
  if (remoteTask({ what: t.what, original: current }) || (remoteTask(t) && !/线下|现场参加|改到现场/.test(current))) {
    return { noticeAt: notice.atMs, remote: true, venue: "", inherited: false };
  }
  const explicit = venueField(current);
  const link = { noticeAt: notice.atMs };
  if (explicit || direct) return { ...link, venue: direct || explicit, inherited: false };
  if (/地点待定|另行通知|地点有变|地点另定/.test(current)) return { ...link, venue: "", inherited: false };
  const origin = quotedOriginal(notice, lines);
  if (origin && remoteTask({ what: t.what, original: currentReply(origin.text) })) {
    return { ...link, originalAt: origin.atMs, venue: "", inherited: true, remote: true };
  }
  const venue = origin && venueField(currentReply(origin.text));
  if (origin && venue) return { ...link, originalAt: origin.atMs, venue, inherited: true };
  return { ...link, ...fallback };
}

function nearby(venue: string, stay: Stay): boolean {
  if (!venue || (stay.acc ?? 50) > 120) return false;
  const poiOnly = compact(stay.poi ?? "");
  const at = compact((stay.poi ?? "") + " " + (stay.place ?? ""));
  if (at.length < 2) return false;
  for (const word of venue.split(/[（()）/、，,]/).map(compact)) {
    if (word.length === 2 && /[楼馆座栋]$/.test(word)) {
      if (poiOnly.includes(word)) return true;
      continue;
    }
    for (let n = Math.min(word.length, 12); n >= 3; n--) {
      const key = word.slice(0, n);
      if (at.includes(key) && !/^(?:校区|学校|大学|教学楼|办公楼|小区|楼下|门口|大门|路口|广场|附近|\d+)$/.test(key)
        && (n === word.length || /^(?:大?门|正门|东门|西门|南门|北门|楼|大?阶梯|大?楼梯|前|后|旁|内|外|附近|入口|出口)/.test(word.slice(n)))) return true;
    }
  }
  return false;
}

export function eventProgress(
  t: ScheduledTarget, peers: readonly ScheduledTarget[], link: EventLink, lines: readonly EventLine[],
  stays: readonly Stay[], now: number, meetingSource = "",
): EventProgress {
  const due = Date.parse(t.dueAt);
  const event: EventProgress = { id: t.id, what: t.what, dueAt: t.dueAt, ...link, stage: "scheduled", reason: "", holdUntil: 0 };
  if (!nearEvent(t, now, 90, 720) || link.conflict) return event;
  const plan = taskConditions(t);
  if (link.remote || plan.remote) {
    event.remote = true;
    event.venue = "";
    event.inherited = false;
  }
  const active = lines.filter(x => x.atMs <= now && (x.receivedAt ?? x.atMs) <= now && nearEvent(t, x.atMs, 90, 720))
    .sort((a, b) => b.atMs - a.atMs);
  let contradicted = false;
  let result: EventLine | undefined;
  let joined: EventLine | undefined;
  const corrections = new Set<string>();
  for (const line of active) {
    if (!/^我（主人自己）[：:]/.test(line.text) || forwardedChat(line.text)) continue;
    if (ownerCorrection(line.text)) corrections.add(line.channelId);
    const body = currentReply(line.text);
    if (/还没|没去|没参加|没有去|没来得及|没赶上|没完成/.test(body) && sameSubject(t.what, body)) contradicted = true;
    if (corrections.has(line.channelId)) continue;
    if (plan.remaining && !result && resultFor(peers, line.text, line.atMs)?.id === t.id) result = line;
    const session = plan.session && sessionFor(peers, line.text, line.atMs);
    if (!contradicted && session?.target.id === t.id) {
      if (session.stage === "joined" && !joined) joined = line;
      if (session.stage === "ended" && plan.remaining) {
        if (result && result.atMs > line.atMs) {
          return { ...event, stage: "reported", reason: "出席和后续交付均已确认", report: result, sessionEndedAt: line.atMs };
        }
        const attended = plan.session === "class" ? "已上完课" : "已参会";
        const pending = plan.remaining === t.what ? "还有后续事项" : "待" + plan.remaining;
        return { ...event, stage: "awaitingResult", reason: attended + "，" + pending, sessionEndedAt: line.atMs };
      }
    }
    if (uniqueReport(peers, line.text, line.atMs)?.id === t.id) {
      if (contradicted || corrections.has(line.channelId) || (t.original && compact(t.original).includes(compact(noSpeaker(line.text))))) return event;
      return { ...event, stage: "reported", reason: "本人在聊天中确认完成", report: line };
    }
  }
  if (!contradicted && joined && event.remote && now - joined.atMs < 90 * MIN) {
    return { ...event, stage: "joined", reason: plan.session === "class" ? "本人已进入线上课堂" : "本人已入会",
      holdUntil: joined.atMs + 90 * MIN };
  }
  if (!contradicted && event.remote && plan.session === "meeting" && meetingSource
      && nearEvent(t, now, 30, 180) && sameMeetingPlatform(t, meetingSource)
      && peers.filter(x => nearEvent(x, now, 30, 180) && taskConditions(x).session === "meeting").length === 1) {
    return { ...event, stage: "joined", reason: "检测到相符的会议音频", holdUntil: (Math.floor(now / (5 * MIN)) + 2) * 5 * MIN };
  }
  if (contradicted || event.remote || !simpleAttendance(t.what)) return event;
  const venueKey = compact(link.venue);
  const movement = active.find(x => {
    if (now - x.atMs > 45 * MIN) return false;
    const own = ownAssertion(x.text);
    if (!own || /还没|没去|没到|准备去|一会去|等会去|明天|晚上去|[?？]/.test(own)) return false;
    const matchesTarget = sameSubject(t.what, own) || (venueKey.length >= 2 && compact(own).includes(venueKey));
    if (!matchesTarget) return false;
    return /(?:出发了|在路上|正赶往|正在去|已经到|到现场了|到场了|到了|我在.{0,10}(?:这边|这里|这儿|里|门口|值班|当助理|开会|上课|排练)|正在.{0,8}(?:值班|当助理|开会|参会|排练))/.test(own);
  });
  const stay = stays.filter(s => s.last >= Math.max(t.createdAt, t.protectedUntil ?? 0, due - 45 * MIN) &&
    s.from <= now && s.last <= Math.min(now, due + 90 * MIN) && nearby(link.venue, s)).sort((a, b) => b.last - a.last)[0];
  if (stay && (!movement || stay.last >= movement.atMs)) {
    const left = stay.left && stay.left <= now;
    const observed = Math.min(stay.last, now) - Math.max(stay.from, due - 45 * MIN);
    const fresh = now - stay.last <= 25 * MIN;
    if (left || !fresh) {
      if (stay.last >= due - 12 * MIN || observed >= 5 * MIN) {
        return { ...event, ...(observed >= 5 * MIN ? { presenceAt: stay.last } : {}), stage: "awaiting", reason: "到过附近，等本人完成凭据", holdUntil: due + 90 * MIN };
      }
    } else {
      return { ...event, ...(observed >= 5 * MIN ? { presenceAt: stay.last } : {}), stage: observed >= 5 * MIN ? "present" : "nearby",
        reason: observed >= 5 * MIN ? "在目标附近停留中" : "定位在目标附近", holdUntil: Math.min(stay.last + 25 * MIN, due + 120 * MIN) };
    }
  }
  if (movement) {
    const own = ownAssertion(movement.text);
    const arrived = /(?:已经到|到现场了|到场了|到了|我在.{0,10}(?:这边|这里|这儿|里|门口|值班|当助理|开会|上课|排练)|正在.{0,8}(?:值班|当助理|开会|参会|排练))/.test(own);
    return { ...event, ...(arrived ? { presenceAt: movement.atMs } : {}), stage: arrived ? "present" : "heading", reason: arrived ? "本人说已到场" : "本人说正在前往",
      holdUntil: Math.min(movement.atMs + 45 * MIN, due + (arrived ? 240 : 90) * MIN) };
  }
  if (link.venue && now >= due && now < due + 20 * MIN &&
    stays.some(s => s.from >= due - 12 * MIN && s.from <= now && !s.poi && (!s.left || s.left > now) && (s.acc ?? 50) <= 120)) {
    return { ...event, reason: "等待地点核对", holdUntil: due + 20 * MIN };
  }
  return event;
}
