export interface AttentionStats {
  beats: number;
  switches: number;
  holders: Record<string, number>;
  medianStay: number;
  habituatedPct: number;
  iorPct: number;
  medianStrength: number;
}

const median = (xs: readonly number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

const kindOf = (sig: string): string => sig.split("/")[0].trim() || "无";

export function attentionStats(texts: readonly string[]): AttentionStats {
  const holders: Record<string, number> = {};
  const stays: number[] = [];
  const strengths: number[] = [];
  let beats = 0, switches = 0, cands = 0, habit = 0, ior = 0, run = 0;
  for (const t of texts) {
    if (!t.startsWith("[注意力·影子] 在位 ")) continue;
    beats++;
    const inc = /在位 (（无）|.*?) (\d+\.\d+)→\d+\.\d+｜/.exec(t);
    const who = !inc || inc[1] === "（无）" ? "无" : kindOf(inc[1]);
    holders[who] = (holders[who] ?? 0) + 1;
    if (inc && inc[1] !== "（无）") strengths.push(Number(inc[2]));
    const body = /｜候选 (.*?)｜(?:换→|留 )/.exec(t)?.[1] ?? "";
    cands += (body.match(/=\d+\.\d+\(base/g) ?? []).length;
    habit += (body.match(/习惯-/g) ?? []).length;
    ior += (body.match(/IOR-/g) ?? []).length;
    if (t.includes("｜换→")) { switches++; if (run) stays.push(run); run = 1; } else run++;
  }
  if (run) stays.push(run);
  const pct = (n: number) => (cands ? Math.round((n / cands) * 100) : 0);
  return { beats, switches, holders, medianStay: median(stays), habituatedPct: pct(habit), iorPct: pct(ior), medianStrength: median(strengths) };
}
