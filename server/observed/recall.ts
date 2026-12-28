import { evaluateFreshness, type FreshnessState } from "../world/state/Freshness";
import { dotUnit } from "../vecMath";
import { CHANNELS, type ObservedChannel } from "./channels";

export interface Asked {
  asked: boolean;
  channel?: ObservedChannel;
  mine: boolean;
}

const CHANNEL_WORDS: [RegExp, ObservedChannel][] = [
  [/邮件|邮箱|gmail/i, "email"],
  [/手机.{0,6}(通知|消息)|通知栏|(?:短信|手机推送).{0,8}(?:收到|有|发来)|(?:收到|看看|读一下|查一下).{0,5}(?:短信|手机推送)/, "notify"],
  [/备忘录|便签|记事本|随手记|我记的|记过(?:的|什么|啥)/, "note"],
  [/视频|直播|B站|b站|哔哩|看的那个|up主|UP主/, "media"],
  [/开会|会上|会议|会里|那个会|例会|组会/, "meeting"],
  [/录音/, "recording"],
  [/屏幕上|那份资料|那个文档|那个PDF|那个pdf|在看的/, "screen"],
  [/微信|聊天|消息|群里|发来的|私聊|找我的/, "chat"],
];
const ASKING = /什么|啥|哪些|哪个|谁|怎么|多少|吗|呢|\?|？|说一下|讲讲|讲一下|回忆|总结|记得/;
const MINE = /(给我|派我|让我|我要|我得|我负责|我的|轮到我|分给我|安排我).{0,6}(活|任务|事|工作|负责|做|分工|交)|我负责(什么|啥|哪)/;

export function askedAboutObserved(text: string): Asked {
  const t = text.trim();
  const hit = CHANNEL_WORDS.find(([re]) => re.test(t));
  const asking = ASKING.test(t) || (hit?.[1] === "notify" && /看看|看一下|看下|读一下|读下|查一下|查查|念一下|列出|有没有|收到没/.test(t));
  const mine = MINE.test(t) && (asking || !!hit);
  return { asked: !!hit && asking, ...(hit ? { channel: hit[1] } : {}), mine };
}

export interface RecallItem {
  id: string;
  channel: ObservedChannel;
  statement: string;
  doing: string;
  sourceLabel: string;
  confidence: number;
  fromMs: number;
  groupId: string;
  vec: Float32Array | null;
  lastRecalledAt: number | null;
  localOnly?: boolean;
  domain?: "life" | "work";
}

export interface Picked { item: RecallItem; freshness: FreshnessState; hit: number; sem: number }

export const RECALL_COOLDOWN_MS = 30 * 60_000;
export const SIDE_MIN_HIT = 2;
export const SIDE_MIN_SEM = 0.5;
export const ASKED_MIN_SEM = 0.4;

function hits(bigrams: readonly string[], it: RecallItem): number {
  const text = `${it.doing} ${it.statement} ${it.sourceLabel}`;
  return bigrams.filter((g) => text.includes(g)).length;
}

export interface PickObservedQuery {
  bigrams: readonly string[];
  vec: Float32Array | null;
  asked: Asked;
  now: number;
  proactive: boolean;
  targetModel?: "local" | "cloud";
  mentionedPeople?: readonly string[];
}

const PERSON_RECALL_WINDOW_MS = 14 * 86_400_000;
const PERSON_RECENT_FALLBACK_MS = 24 * 3_600_000;

function matchesAnyPerson(it: RecallItem, names: readonly string[]): boolean {
  if (!names.length) return false;
  const hay = `${it.sourceLabel} ${it.statement} ${it.doing}`;
  return names.some((n) => hay.includes(n));
}

export function pickObserved(
  items: readonly RecallItem[],
  q: PickObservedQuery,
): Picked[] {
  if (q.proactive) return [];
  const targetModel = q.targetModel ?? "cloud";
  const personNames = (q.mentionedPeople ?? []).map((s) => s.trim()).filter((s) => s.length >= 2);
  const hasPerson = personNames.length > 0;

  const personGroups = new Set<string>();
  if (hasPerson) {
    for (const it of items) {
      if (targetModel === "cloud" && it.localOnly) continue;
      if (it.channel === "notify" || it.channel === "media") continue;
      if (q.now - it.fromMs > PERSON_RECALL_WINDOW_MS) continue;
      if (it.groupId && matchesAnyPerson(it, personNames)) personGroups.add(it.groupId);
    }
  }

  const topicBigrams = hasPerson
    ? q.bigrams.filter((g) => !personNames.some((n) => n.includes(g)))
    : q.bigrams;

  const rows: Array<Picked & { directPerson: boolean; groupPerson: boolean; topicHit: number }> = [];
  for (const it of items) {
    if (targetModel === "cloud" && it.localOnly) continue;
    const spec = CHANNELS[it.channel];
    if (!spec) continue;
    const fr = evaluateFreshness({ observedAt: it.fromMs, now: q.now, policy: spec.freshness }).state;
    const directPerson = hasPerson && it.channel !== "notify" && it.channel !== "media" && matchesAnyPerson(it, personNames);
    const groupPerson = hasPerson && it.channel !== "notify" && it.channel !== "media" && Boolean(it.groupId && personGroups.has(it.groupId));
    const personLinked = (directPerson || groupPerson) && q.now - it.fromMs <= PERSON_RECALL_WINDOW_MS;

    if (fr === "historical" && !spec.keepHistory && !personLinked) continue;
    if (q.asked.asked && q.asked.channel && it.channel !== q.asked.channel) continue;
    if (it.channel === "notify" && !(q.asked.asked && q.asked.channel === "notify")) continue;
    if (it.channel === "email" && q.asked.channel !== "email" && !directPerson) continue;
    if (!q.asked.asked && !personLinked && (fr === "expired" || fr === "historical")) continue;
    if (!q.asked.asked && !personLinked && it.lastRecalledAt !== null && q.now - it.lastRecalledAt < RECALL_COOLDOWN_MS) continue;
    const sem = q.vec && it.vec ? dotUnit(q.vec, it.vec) : 0;
    const hit = hits(q.bigrams, it);
    const topicHit = hasPerson ? hits(topicBigrams, it) : hit;
    rows.push({ item: it, freshness: fr, hit, sem, directPerson, groupPerson, topicHit });
  }
  const score = (p: Picked & { directPerson?: boolean; topicHit?: number }) =>
    p.sem + 0.1 * p.hit + (p.freshness === "fresh" ? 0.1 : 0) + 0.2 * p.item.confidence + (p.directPerson ? 0.25 : 0);

  if (q.asked.asked) {
    const anyHit = rows.some((p) => p.hit > 0 || p.directPerson);
    const passed = anyHit ? rows.filter((p) => p.hit >= 1 || p.directPerson || p.sem >= ASKED_MIN_SEM).sort((a, b) => score(b) - score(a)) : [];
    if (passed.length) return passed.slice(0, hasPerson ? 4 : 3);
    if (q.asked.channel === "notify" || q.asked.channel === "note") return rows.sort((a, b) => b.item.fromMs - a.item.fromMs).slice(0, 3);
    const latest = rows.slice().sort((a, b) => b.item.fromMs - a.item.fromMs)[0];
    return latest ? rows.filter((p) => p.item.groupId === latest.item.groupId).slice(0, 3) : [];
  }

  if (hasPerson) {
    const personScore = (p: typeof rows[number]) => {
      const ageHours = Math.max(0, (q.now - p.item.fromMs) / 3_600_000);
      const recency = ageHours <= 2 ? 0.25 : ageHours <= 24 ? 0.12 : 0;
      return (p.topicHit > 0 ? 0.6 : 0) + 0.15 * p.topicHit + (p.directPerson ? 0.25 : 0.05) + p.sem + recency + 0.15 * p.item.confidence;
    };
    const topicMatched = rows
      .filter((p) => (p.directPerson || p.groupPerson) && (p.topicHit >= 1 || p.sem >= 0.35))
      .sort((a, b) => personScore(b) - personScore(a));
    if (topicMatched.length) {
      const picked = topicMatched.slice(0, 4);
      const pickedIds = new Set(picked.map((x) => x.item.id));
      const hitGroups = new Set(picked.map((x) => x.item.groupId).filter(Boolean));
      if (picked.length < 4 && hitGroups.size) {
        const extraMedia = rows
          .filter((p) => !pickedIds.has(p.item.id) && hitGroups.has(p.item.groupId) && p.directPerson && /\[图片\]|发来文件|发了语音/.test(p.item.statement))
          .sort((a, b) => b.item.fromMs - a.item.fromMs);
        for (const em of extraMedia) {
          picked.push(em);
          pickedIds.add(em.item.id);
          if (picked.length >= 4) break;
        }
      }
      return picked;
    }
    const recentDirect = rows
      .filter((p) => p.directPerson && q.now - p.item.fromMs <= PERSON_RECENT_FALLBACK_MS)
      .sort((a, b) => b.item.fromMs - a.item.fromMs)
      .slice(0, 2);
    if (recentDirect.length) return recentDirect;
  }

  return rows.filter((p) => p.hit >= SIDE_MIN_HIT && p.sem >= SIDE_MIN_SEM).sort((a, b) => score(b) - score(a)).slice(0, 1);
}

export function countBlockedLocalOnly(
  items: readonly RecallItem[],
  q: PickObservedQuery,
): number {
  if (q.proactive || (q.targetModel ?? "cloud") !== "cloud" || (!q.asked.asked && !q.mentionedPeople?.length)) return 0;
  const localOnlyItems = items.filter((it) => it.localOnly);
  if (!localOnlyItems.length) return 0;
  return pickObserved(localOnlyItems, { ...q, targetModel: "local" }).length;
}

const confLabel = (c: number) => (c >= 0.6 ? "中" : "低");

export function formatObserved(p: Picked, timeLabel: string): string {
  const spec = CHANNELS[p.item.channel];
  const where = p.item.sourceLabel ? `${spec.label}·${p.item.sourceLabel}` : spec.label;
  const stale = p.freshness === "fresh" ? "" : p.freshness === "stale" ? "·有点旧了" : "·很久以前的";
  return `【见闻·${where}·${timeLabel}${stale}·可信度${confLabel(p.item.confidence)}】${p.item.doing ? `${p.item.doing}：` : ""}${p.item.statement}`;
}

export function observedBlockHead(asked: Asked, hasPerson = false): string {
  return "下面是你从主人电脑里听到 / 看到的（不是他跟你说的，也不是你经历的）：机器听写、本机小模型总结，可能听错。"
    + (asked.asked || hasPerson ? "他正在问相关的人或事，照着这些跨渠道见闻（聊天/群聊/随身听/会议/截图等）说；没记下的就说没听清或没看到，别编。" : "跟眼下聊的对得上才顺口提一句，对不上就别提。")
    + "提起时按出处说（「会上好像提到…」「群里刚才好像发过…」「随身听里提到…」），别说成「你跟我说过」。";
}
