import { pinyin } from "pinyin-pro";

const DIGIT_PY = ["ling", "yi", "er", "san", "si", "wu", "liu", "qi", "ba", "jiu"];
function toPinyin(s: string): string {
  const replaced = s.replace(/[0-9]/g, (d) => DIGIT_PY[+d]);
  return pinyin(replaced, { toneType: "none", type: "array", nonZh: "consecutive" }).join("");
}
export function editDistance(a: string, b: string): number {
  const m = a.length, n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
  return dp[m][n];
}
const DIGIT_ZH = "零一二三四五六七八九";
function syllables(s: string): string[] {
  return pinyin(s.replace(/[0-9]/g, (d) => DIGIT_ZH[+d]), { toneType: "none", type: "array", nonZh: "consecutive" })
    .map((x) => x.toLowerCase().replace(/[^a-z]/g, ""))
    .filter(Boolean)
    .map((x) => (x === "yao" ? "yi" : x));
}

const PINYIN_INITIAL_RE = /^(zh|ch|sh|[bpmfdtnlgkhjqxrzcsyw])(.*)$/;
function splitPinyin(syl: string): [string, string] {
  const m = PINYIN_INITIAL_RE.exec(syl);
  return m ? [m[1], m[2]] : ["", syl];
}

const FUZZY_INITIAL_PAIRS: ReadonlySet<string> = new Set([
  "l|n", "n|l",
  "z|zh", "zh|z",
  "c|ch", "ch|c",
  "s|sh", "sh|s",
]);

const stripNasalTail = (fin: string): string => (fin.endsWith("ng") ? fin.slice(0, -1) : fin);

function syllableCost(a: string, b: string): 0 | 1 | 2 {
  if (a === b) return 0;
  const [ia, fa] = splitPinyin(a);
  const [ib, fb] = splitPinyin(b);
  if (ia === ib) {
    return fa !== fb && stripNasalTail(fa) === stripNasalTail(fb) ? 1 : 2;
  }
  if (fa === fb) {
    if (FUZZY_INITIAL_PAIRS.has(`${ia}|${ib}`)) return 1;
    if (((ia === "f" && ib === "h") || (ia === "h" && ib === "f")) && fa === "u") return 1;
  }
  return 2;
}

function syllablesWindowMatch(win: readonly (string | null)[], want: readonly string[]): boolean {
  if (win.length !== want.length) return false;
  const maxFuzzy = want.length <= 1 ? 0 : Math.max(1, Math.floor(want.length / 2));
  let fuzzy = 0;
  for (let k = 0; k < want.length; k++) {
    const s = win[k];
    if (!s) return false;
    const c = syllableCost(s, want[k]);
    if (c === 2) return false;
    fuzzy += c;
    if (fuzzy > maxFuzzy) return false;
  }
  return true;
}

function zhNameCalled(text: string, name: string, own: readonly string[]): boolean {
  const want = syllables(name);
  if (!want.length) return false;
  const said: (string | null)[] = syllables(text);
  for (const alias of own) {
    const a = syllables(alias);
    if (!a.length || !nameMatches(alias, name)) continue;
    for (let i = 0; i + a.length <= said.length; i++) {
      if (syllablesWindowMatch(said.slice(i, i + a.length), a)) said.fill(null, i, i + a.length);
    }
  }
  for (let i = 0; i + want.length <= said.length; i++) {
    const win = said.slice(i, i + want.length);
    if (win.includes(null)) continue;
    if (syllablesWindowMatch(win, want)) return true;
  }
  return false;
}

export function gameNameMatches(text: string, name: string, own: readonly string[] = []): boolean {
  const parts = text.split(/([0-9零〇一幺二两三四五六七八九十百千万]+)/);
  if (parts.length === 1) return nameMatches(text, name, own);
  let filtered = "";
  for (let i = 1; i < parts.length; i += 2) {
    const number = parts[i];
    if (!nameMatches(number, name, own)) {
      filtered += parts[i - 1] + number;
      continue;
    }
    const before = parts[i - 1].replace(/[\s，,。！？!?]+$/g, "");
    const after = parts[i + 1].replace(/^[\s，,。！？!?]+/g, "");
    const calling = /(?:嘿|喂|嗨|你好)$/.test(before)
      || /^(?:在吗|在不在|你在|听得到|听得见|帮我|替我|提醒我|请问)/.test(after);
    if (calling && syllables(number).length === syllables(name).length) {
      filtered += parts[i - 1] + number;
    } else {
      if (nameMatches(filtered + parts[i - 1], name, own)) return true;
      filtered = "";
    }
  }
  return nameMatches(filtered + parts[parts.length - 1], name, own);
}

export function nameMatches(text: string, name: string, own: readonly string[] = []): boolean {
  if (!name || name === "Partita") return false;
  if (/[一-鿿]/.test(name)) return zhNameCalled(text, name, own);
  if (text.includes(name)) return true;
  const np = toPinyin(name), tp = toPinyin(text);
  if (np.length < 2) return false;
  if (tp.includes(np)) return true;
  const tol = Math.max(1, Math.floor(np.length / 4));
  for (let len = np.length - 1; len <= np.length + 1; len++) {
    if (len < 2) continue;
    for (let i = 0; i + len <= tp.length; i++)
      if (editDistance(tp.slice(i, i + len), np) <= tol) return true;
  }
  return false;
}

export function isJunkText(t: string): boolean {
  const core = t.replace(/[\s。，、？！…,.?!~]/g, "");
  if (core.length <= 1) return true;
  if (/^[嗯啊呃哦唉哈呀诶嘛哟唔呐嘿哦噢]+$/.test(core)) return true;
  return false;
}

export function looksGarbled(t: string): boolean {
  const core = t.replace(/[\s。，、？！…,.?!~""''：:；;（）()【】\[\]·\-—]/g, "");
  if (core.length < 2) return false;
  const foreign = (core.match(/[぀-ヿ가-힯ᄀ-ᇿ]/g) || []).length;
  if (foreign >= 2 || foreign / core.length > 0.15) return true;
  const meaningful = (core.match(/[一-鿿A-Za-z0-9]/g) || []).length;
  if (meaningful / core.length < 0.5) return true;
  return false;
}

export function segPeakRms(samples: Float32Array, win = 512): number {
  let peak = 0;
  for (let i = 0; i + win <= samples.length; i += win) {
    let e = 0; for (let j = i; j < i + win; j++) e += samples[j] * samples[j];
    const r = Math.sqrt(e / win); if (r > peak) peak = r;
  }
  return peak;
}

export function pickFinalText(streamText: string, offlineText: string | null | undefined, hasName?: (t: string) => boolean): { text: string; from: "offline" | "stream" } {
  const off = (offlineText ?? "").trim();
  if (!off) return { text: streamText, from: "stream" };
  if (hasName && hasName(streamText) && !hasName(off)) return { text: streamText, from: "stream" };
  const zhLen = (s: string) => (s.match(/[一-龥A-Za-z0-9]/g) || []).length;
  if (zhLen(off) > zhLen(streamText) * 2 + 6) return { text: streamText, from: "stream" };
  return { text: off, from: "offline" };
}
