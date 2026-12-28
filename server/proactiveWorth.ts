export type TopicKind = "meeting" | "promise" | "offer" | "care" | "goal" | "inner" | "callback" | "checkin";

export const TOPIC_LABEL: Readonly<Record<TopicKind, string>> = Object.freeze({
  meeting: "会后问一句", promise: "它答应你的事", offer: "提议帮忙", care: "体征关心", goal: "你在推进的事", inner: "它自己的念头", callback: "一件旧事", checkin: "想你了",
});

export interface Topic {
  kind: TopicKind;
  value: number;
  note: string;
  goalId?: string;
}

export const TOPIC_VALUE: Readonly<Record<Exclude<TopicKind, "checkin">, number>> = Object.freeze({
  meeting: 0.9, promise: 0.62, offer: 0.6, care: 0.56, goal: 0.55, inner: 0.5, callback: 0.4,
});
export const CHECKIN = { BASE: 0.25, STEP: 0.1, MAX: 0.45 } as const;
export const COST = { FOCUS: 0.7, ANNOYED: 0.3, ANNOYED_MS: 3 * 3600_000, MISS: 0.05 } as const;
export const FOLLOWUP_VALUE = 0.35;
export const MARGIN = 0.1;

export function proactiveWorthOn(): boolean {
  return process.env.PARTITA_PROACTIVE_WORTH !== "0";
}

export function checkinValue(silentMs: number, gapMs: number): number {
  if (!(gapMs > 0)) return CHECKIN.BASE;
  const extra = Math.max(0, silentMs / gapMs - 1);
  return Math.min(CHECKIN.MAX, CHECKIN.BASE + CHECKIN.STEP * Math.floor(extra));
}

export function interruptCost(i: { focus: number; lastAnnoyedAt: number; misses: number; now: number }): number {
  const annoyed = i.lastAnnoyedAt > 0 && i.now - i.lastAnnoyedAt < COST.ANNOYED_MS ? COST.ANNOYED : 0;
  return Math.max(0, Math.min(1, i.focus)) * COST.FOCUS + annoyed + COST.MISS * Math.max(0, i.misses);
}

export interface SpeakDecision {
  speak: boolean;
  topic: Topic | null;
  cost: number;
  why: string;
}

export function topicsFromAttention(input: {
  winnerSource: "" | "EVENT" | "STATE" | "GOAL" | "OBLIGATION";
  winnerLabel: string;
  winnerScore: number;
  topObligations?: readonly { id: string; label: string; score: number }[];
}): Topic[] {
  const out: Topic[] = [];
  for (const ob of (input.topObligations ?? []).slice(0, 2)) {
    if (!ob.label || ob.id === "follow-up") continue;
    out.push({
      kind: "goal",
      value: Math.min(0.88, Math.max(TOPIC_VALUE.goal, ob.score)),
      note: `临近要办：${ob.label.slice(0, 32)}`,
      goalId: ob.id,
    });
  }
  if (input.winnerSource === "EVENT" && input.winnerLabel && input.winnerScore >= 0.55) {
    out.push({
      kind: "callback",
      value: Math.min(0.75, Math.max(TOPIC_VALUE.callback, input.winnerScore)),
      note: `刚注意到的动态：${input.winnerLabel.slice(0, 32)}`,
    });
  }
  return out;
}

export function decideSpeak(topics: readonly Topic[], cost: number): SpeakDecision {
  const best = [...topics].sort((a, b) => b.value - a.value)[0] ?? null;
  if (!best) return { speak: false, topic: null, cost, why: "没有可说的" };
  const net = best.value - cost;
  const why = `最想说的是「${best.note}」（分量 ${best.value.toFixed(2)}），打扰代价 ${cost.toFixed(2)}`;
  return net >= MARGIN
    ? { speak: true, topic: best, cost, why: `${why} → 值得说` }
    : { speak: false, topic: best, cost, why: `${why} → 还不值得打扰他` };
}
