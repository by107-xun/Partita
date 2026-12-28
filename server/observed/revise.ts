import { cnToNum } from "../judge/todoJudge";
import { numbersIn } from "../screenrec/logic";

export interface Correction {
  wrong: boolean;
  notMine: boolean;
  givesFix: boolean;
}

const WRONG = /不对|不是这样|听错|搞错|弄错|记错|没这回事|没有这回事|瞎说|胡说|错了|不是的|不准确|乱讲/;
const NOT_MINE = /不是我的|不归我|没派给我|不是派给我|不是给我的|跟我没关系|跟我无关|不关我的事|不是我负责|我不负责/;
const FIX = /(不是.{1,20}[，,、 ]?(?:而)?是|应该是|其实是|实际上是|改成|改到|换成).{2,}/;
const ASKING_BACK = /对不对|是不是|对吗|是吗/;

export function looksLikeCorrection(text: string): Correction {
  const t = text.trim();
  const notMine = NOT_MINE.test(t);
  const wrong = notMine || (WRONG.test(t) && !ASKING_BACK.test(t));
  return { wrong, notMine, givesFix: wrong && FIX.test(t) };
}

function bigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (const run of s.match(/[一-龥]+/g) ?? []) for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2));
  return out;
}

export function overlap(a: string, b: string): number {
  const A = bigrams(a), B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const g of A) if (B.has(g)) n++;
  return n / Math.min(A.size, B.size);
}

const FILLER = /[不是的了对吧呢啊呀嘛就也还都把被给跟和那这个吗你我他]/;
function contentBigrams(text: string): Set<string> {
  const out = new Set<string>();
  const rest = text.replace(new RegExp(WRONG.source, "g"), " ").replace(new RegExp(NOT_MINE.source, "g"), " ");
  for (const g of bigrams(rest)) if (!FILLER.test(g)) out.add(g);
  return out;
}
function hitRatio(words: Set<string>, statement: string): number {
  const S = bigrams(statement);
  let n = 0;
  for (const g of words) if (S.has(g)) n++;
  return words.size ? n / words.size : 0;
}
export const TARGET_MIN_HIT = 0.3;

export function pickCorrectionTarget(
  text: string, surfaced: readonly { id: string; statement: string }[],
  nearby: readonly { id: string; statement: string }[] = [],
): string[] {
  const words = contentBigrams(text);
  if (!words.size) return surfaced.length === 1 ? [surfaced[0].id] : [];
  const scored = [...surfaced, ...nearby].map((s) => ({ id: s.id, o: hitRatio(words, s.statement) })).sort((a, b) => b.o - a.o);
  if (scored.length && scored[0].o >= TARGET_MIN_HIT && scored[0].o > (scored[1]?.o ?? 0)) return [scored[0].id];
  return [];
}

export const SAME_THING_OVERLAP = 0.6;

export function relateObserved(prev: string, next: string): "separate" | "merge" | "supersede" {
  if (overlap(prev, next) < SAME_THING_OVERLAP) return "separate";
  const a = [...numbersIn(prev, cnToNum)].sort().join(","), b = [...numbersIn(next, cnToNum)].sort().join(",");
  return a === b ? "merge" : "supersede";
}

export const MERGE_BOOST = 0.1;
export const MERGE_CAP = 0.9;
