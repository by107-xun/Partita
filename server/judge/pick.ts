export interface TokenProb { token: string; p: number }

export interface Pick<T extends string> {
  best: T;
  p: Readonly<Record<string, number>> | null;
  confidence: number | null;
  from: "logprobs" | "text";
  mass: number;
}

export const MIN_MASS = 0.5;

export function tally<T extends string>(tokens: readonly TokenProb[], options: readonly T[]): Map<T, number> {
  const norm = new Map<string, T>();
  for (const o of options) norm.set(o.trim().toUpperCase(), o);
  const out = new Map<T, number>();
  for (const o of options) out.set(o, 0);
  for (const { token, p } of tokens) {
    const key = norm.get(String(token).trim().toUpperCase());
    if (key === undefined) continue;
    out.set(key, (out.get(key) ?? 0) + p);
  }
  return out;
}

export function pickFrom<T extends string>(
  tokens: readonly TokenProb[], options: readonly T[], fallback: T,
): Pick<T> {
  const t = tally(tokens, options);
  const mass = [...t.values()].reduce((s, v) => s + v, 0);
  if (mass < MIN_MASS) {
    return { best: fallback, p: null, confidence: null, from: "text", mass };
  }
  const p: Record<string, number> = {};
  let best = fallback;
  let bestP = -1;
  for (const [o, v] of t) {
    const n = v / mass;
    p[o] = n;
    if (n > bestP) { bestP = n; best = o; }
  }
  return { best, p, confidence: bestP, from: "logprobs", mass };
}

export function textOnly<T extends string>(best: T): Pick<T> {
  return { best, p: null, confidence: null, from: "text", mass: 0 };
}

export function isConfident(pick: Pick<string>, threshold: number): boolean {
  return pick.confidence !== null && pick.confidence >= threshold;
}
