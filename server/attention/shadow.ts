import type { AttentionTargetRef } from "../../shared/behavior/BehaviorTypes";

export const ACTR_D = 0.5;
export const MAX_HISTORY = 8;
export const LN_FLOOR = -8;
export const LN_CEIL = 2;
export const RENT = 0.12;
export const RENT_FLOOR = 0.05;
export const FOCUS_FOLLOW = 0.5;
export const SWITCH_COST = 0.15;
export const INTERRUPT_AT = 0.7;
export const HABITUATE_WINDOW_MS = 10 * 60_000;
export const HABITUATE_FLOOR = 0.2;
export const IOR_MS = 60_000;
export const IOR_MAX = 0.6;
export const UNFINISHED_FLOOR = 0.25;

export type CandidateSource = "EVENT" | "STATE" | "GOAL" | "OBLIGATION";

export interface AttentionCandidate {
  target: AttentionTargetRef;
  source: CandidateSource;
  signature: string;
  stimulation: number;
  urgency: number;
  history?: readonly number[];
  validity?: number;
  interrupt?: number;
}

export interface ScoredCandidate extends AttentionCandidate {
  own: number;
  baseActivation: number;
  habituationPenalty: number;
  iorPenalty: number;
  unfinishedFloor: number;
  finalScore: number;
}

export interface Incumbent {
  target: AttentionTargetRef;
  signature: string;
  focusStrength: number;
  depth?: number;
  since: number;
}

export interface AttentionInput {
  now: number;
  candidates: readonly AttentionCandidate[];
  incumbent: Incumbent | null;
  seen: ReadonlyMap<string, readonly number[]>;
  leftAt: ReadonlyMap<string, number>;
}

export interface AttentionDecision {
  scored: ScoredCandidate[];
  winner: ScoredCandidate | null;
  incumbentAfterRent: number;
  switched: boolean;
  why: string;
}

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

const key = (t: AttentionTargetRef) => `${t.kind}:${t.id ?? t.label ?? ""}`;

export function baseActivation(history: readonly number[] | undefined, now: number): number {
  if (!history?.length) return 0;
  let sum = 0;
  for (const t of history.slice(-MAX_HISTORY)) {
    const dtSec = Math.max(1, (now - t) / 1000);
    sum += Math.pow(dtSec, -ACTR_D);
  }
  if (sum <= 0) return 0;
  return clamp01((Math.log(sum) - LN_FLOOR) / (LN_CEIL - LN_FLOOR));
}

export function habituation(signature: string, seen: ReadonlyMap<string, readonly number[]>, now: number): number {
  const times = seen.get(signature) ?? [];
  const n = times.filter((t) => now - t < HABITUATE_WINDOW_MS).length;
  if (n <= 1) return 1;
  return Math.max(HABITUATE_FLOOR, 1 / Math.sqrt(n));
}

export function iorFactor(
  source: CandidateSource, signature: string, leftAt: ReadonlyMap<string, number>, now: number,
): number {
  if (source !== "EVENT") return 1;
  const t = leftAt.get(signature);
  if (t === undefined) return 1;
  const age = now - t;
  if (age >= IOR_MS) return 1;
  return IOR_MAX + (1 - IOR_MAX) * (age / IOR_MS);
}

export function rentOf(focusStrength: number): number {
  if (focusStrength <= RENT_FLOOR) return 0;
  return RENT * Math.log(1 + focusStrength / RENT_FLOOR);
}

export function decideAttention(input: AttentionInput): AttentionDecision {
  const { now, candidates, incumbent, seen, leftAt } = input;

  const scored: ScoredCandidate[] = candidates.map((c) => {
    const base = baseActivation(c.history, now);
    const hab = habituation(c.signature, seen, now);
    const ior = iorFactor(c.source, c.signature, leftAt, now);
    const own = c.source === "EVENT" ? c.stimulation * hab * ior : c.stimulation;
    const raw = base * 0.35 + own * 0.45 + c.urgency * 0.20;
    const floor = c.source === "OBLIGATION" ? UNFINISHED_FLOOR : 0;
    const finalScore = c.source === "OBLIGATION"
      ? clamp01(Math.max(floor, raw) * clamp01(c.validity ?? 1))
      : clamp01(raw);
    return {
      ...c,
      own,
      baseActivation: base,
      habituationPenalty: c.source === "EVENT" ? 1 - hab : 0,
      iorPenalty: c.source === "EVENT" ? 1 - ior : 0,
      unfinishedFloor: floor,
      finalScore,
    };
  }).sort((a, b) => b.finalScore - a.finalScore);

  const mine = incumbent ? scored.find((c) => key(c.target) === key(incumbent.target)) : undefined;
  const after = !incumbent ? 0
    : mine ? clamp01(incumbent.focusStrength + FOCUS_FOLLOW * (mine.finalScore - incumbent.focusStrength))
    : clamp01(incumbent.focusStrength - rentOf(incumbent.focusStrength));
  const hold = mine ? mine.finalScore : after;
  const top = scored[0] ?? null;

  if (!top) return { scored, winner: null, incumbentAfterRent: after, switched: false, why: "没有候选" };

  const breaker = scored.find((c) => (c.interrupt ?? 0) >= INTERRUPT_AT
    && (!incumbent || key(c.target) !== key(incumbent.target)));
  if (breaker) {
    return { scored, winner: breaker, incumbentAfterRent: after, switched: true, why: "打断通道" };
  }

  if (incumbent && key(top.target) === key(incumbent.target)) {
    return { scored, winner: top, incumbentAfterRent: after, switched: false, why: "在位者继续" };
  }
  if (!incumbent) {
    return { scored, winner: top, incumbentAfterRent: 0, switched: true, why: "原来没有焦点" };
  }
  if (top.finalScore > hold + SWITCH_COST) {
    return { scored, winner: top, incumbentAfterRent: after, switched: true, why: "挑战者胜出" };
  }
  return { scored, winner: null, incumbentAfterRent: after, switched: false, why: "没过切换代价" };
}

export function traceLine(d: AttentionDecision, incumbent: Incumbent | null): string {
  const one = (c: ScoredCandidate) =>
    `${c.source}/${c.signature}=${c.finalScore.toFixed(2)}`
    + `(base ${c.baseActivation.toFixed(2)}`
    + (c.habituationPenalty > 0.01 ? ` 习惯-${c.habituationPenalty.toFixed(2)}` : "")
    + (c.iorPenalty > 0.01 ? ` IOR-${c.iorPenalty.toFixed(2)}` : "")
    + (c.unfinishedFloor > 0 ? ` 地板${c.unfinishedFloor.toFixed(2)}` : "")
    + ")";
  const inc = incumbent
    ? `${incumbent.signature} ${incumbent.focusStrength.toFixed(2)}→${d.incumbentAfterRent.toFixed(2)}`
    : "（无）";
  const win = d.winner ? `${d.winner.source}/${d.winner.signature}` : "（不换）";
  return `[注意力·影子] 在位 ${inc}｜候选 ${d.scored.map(one).join(" ") || "（无）"}`
    + `｜${d.switched ? "换→" : "留 "} ${win}｜${d.why}`;
}
