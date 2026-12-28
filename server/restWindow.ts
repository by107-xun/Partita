export type RestVerdict = "rest" | "awake" | "unknown";

export interface RestJudgement {
  verdict: RestVerdict;
  source: string;
  note?: string;
}

export interface RestSource {
  name: string;
  judge(fromMs: number, toMs: number): RestJudgement | null;
}

const sources: RestSource[] = [];

export function registerRestSource(s: RestSource): () => void {
  sources.unshift(s);
  return () => {
    const i = sources.indexOf(s);
    if (i >= 0) sources.splice(i, 1);
  };
}

const UNKNOWN: RestJudgement = { verdict: "unknown", source: "none" };

export function judgeRest(fromMs: number, toMs: number): RestJudgement {
  if (!(toMs > fromMs)) return UNKNOWN;
  for (const s of sources) {
    try {
      const j = s.judge(fromMs, toMs);
      if (j && (j.verdict === "rest" || j.verdict === "awake")) return { ...j, source: j.source || s.name };
    } catch {  }
  }
  return UNKNOWN;
}

export function restWords(j: RestJudgement): string {
  if (j.verdict === "rest") return `多半在休息（${j.source}）`;
  if (j.verdict === "awake") return `醒着（${j.source}）`;
  return "不知道是不是在休息";
}

export function silenceOpener(o: { silentMin: number; envActive: boolean; rest: RestJudgement }): string {
  const { silentMin, envActive, rest } = o;
  if (rest.verdict === "rest") {
    const why = rest.note ? `（${rest.note}）` : "";
    return `中间隔了 ${silentMin} 分钟——那段他多半是在休息${why}，不是不理你。`
      + (envActive ? "这会儿他回到电脑前了、刚还动过键鼠。" : "")
      + `别说"你冷落我""半天不理我"这种话，像他刚休息回来那样自然地打个招呼、关心一句。`;
  }
  const noDebt = `他没跟你说话很正常，他不欠你回应——别提他没理你、没吭声、没动静，也别让他觉得该回你一句。`;
  return envActive
    ? `你们有 ${silentMin} 分钟没说话了，他在电脑前忙他自己的（刚还动过键鼠，醒着、没走开）。${noDebt}`
    : `你们有 ${silentMin} 分钟没说话了。${noDebt}`;
}
