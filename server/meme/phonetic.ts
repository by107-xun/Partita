import { pinyin } from "pinyin-pro";

const DIGIT_ZH = "零一二三四五六七八九";
const PINYIN_INITIAL_RE = /^(zh|ch|sh|[bpmfdtnlgkhjqxrzcsyw])(.*)$/;
const FUZZY_INITIAL_PAIRS: ReadonlySet<string> = new Set([
  "l|n", "n|l",
  "z|zh", "zh|z",
  "c|ch", "ch|c",
  "s|sh", "sh|s",
]);

function splitPinyin(syl: string): [string, string] {
  const m = PINYIN_INITIAL_RE.exec(syl);
  return m ? [m[1], m[2]] : ["", syl];
}

function stripNasalTail(fin: string): string {
  return fin.endsWith("ng") ? fin.slice(0, -1) : fin;
}

export function textToSyllables(text: string): string[] {
  const clean = text.replace(/[0-9]/g, (d) => DIGIT_ZH[+d]);
  return pinyin(clean, { toneType: "none", type: "array", nonZh: "consecutive" })
    .map((x) => x.toLowerCase().replace(/[^a-z]/g, ""))
    .filter(Boolean);
}

export function buildPhoneticKey(term: string): string {
  const zhCount = (term.match(/[\u4e00-\u9fff]/g) ?? []).length;
  if (zhCount < 2) return "";
  const syls = textToSyllables(term);
  if (syls.length < 2) return "";
  return syls.join("|");
}

function syllableFuzzyEqual(a: string, b: string): 0 | 1 | 2 {
  if (a === b) return 0;
  const [ia, fa] = splitPinyin(a);
  const [ib, fb] = splitPinyin(b);
  if (ia === ib && fa !== fb && stripNasalTail(fa) === stripNasalTail(fb)) return 1;
  if (fa === fb && FUZZY_INITIAL_PAIRS.has(`${ia}|${ib}`)) return 1;
  return 2;
}

export function matchSyllableSequence(
  textSyllables: readonly string[],
  termSyllables: readonly string[],
): boolean {
  const n = termSyllables.length;
  if (n < 2 || textSyllables.length < n) return false;
  const maxFuzzy = n >= 3 ? 1 : 0;
  for (let i = 0; i + n <= textSyllables.length; i++) {
    let fuzzy = 0;
    let ok = true;
    for (let k = 0; k < n; k++) {
      const a = textSyllables[i + k];
      const b = termSyllables[k];
      if (a === b) continue;
      if (maxFuzzy === 0) { ok = false; break; }
      const c = syllableFuzzyEqual(a, b);
      if (c === 2) { ok = false; break; }
      fuzzy += c;
      if (fuzzy > maxFuzzy) { ok = false; break; }
    }
    if (ok) return true;
  }
  return false;
}

export function charBigrams(text: string): Set<string> {
  const norm = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const out = new Set<string>();
  if (norm.length < 2) {
    if (norm) out.add(norm);
    return out;
  }
  for (let i = 0; i < norm.length - 1; i++) out.add(norm.slice(i, i + 2));
  return out;
}

export function bigramOverlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size || !b.size) return 0;
  let hit = 0;
  for (const g of a) if (b.has(g)) hit++;
  return hit / Math.sqrt(a.size * b.size);
}
