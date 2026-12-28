import { isSpriteState } from "./SpriteStates";

const SHIMEJI_NUM_TO_SLOT: Readonly<Record<number, string>> = {
  1: "default",
  2: "walk",
  3: "walk",
  4: "dragging",
  5: "dragging",
  6: "dragging",
  7: "dragging",
  8: "dragging",
  9: "dragging",
  10: "dragging",
  11: "sit",
  12: "peek",
  13: "peek",
  14: "peek",
  15: "idle",
  16: "idle",
  17: "idle",
  18: "sigh",
  19: "sigh",
  20: "nap",
  21: "nap",
  22: "stretch",
  23: "peek",
  24: "peek",
  25: "peek",
  26: "wave",
  27: "wave",
  28: "dance",
  29: "dance",
  30: "sit",
  31: "sit",
  32: "happy",
  33: "happy",
  34: "petting",
  35: "rubhead",
  36: "thinking",
  37: "speaking",
  38: "excited",
  39: "shy",
  40: "sleepy",
  41: "eat",
  42: "drink",
  43: "phone",
  44: "heart",
  45: "working",
  46: "done",
};

const SHIMEJI_NUM_RE = /^(?:shime|shimeji|pet|frame|img)[_-]?(\d{1,2})$/i;

const SEMANTIC_RULES: readonly [RegExp, string][] = [
  [/^(?:stand|neutral|base|normal|main|idle0|default)/i, "default"],
  [/^(?:walk|run|move|step)/i, "walk"],
  [/^(?:drag|pinch|grab|dangle|fall|drop|resist)/i, "dragging"],
  [/^(?:sit|chair|ledge|perch)/i, "sit"],
  [/^(?:climb|wall|ceiling|peek|edge)/i, "peek"],
  [/^(?:sleep|nap|doze|zzz)/i, "nap"],
  [/^(?:sleepy|tired|yawn)/i, "sleepy"],
  [/^(?:pet|pat|touch|poke)/i, "petting"],
  [/^(?:rub|headpat|purr)/i, "rubhead"],
  [/^(?:happy|smile|joy|laugh)/i, "happy"],
  [/^(?:excited|cheer|jump)/i, "excited"],
  [/^(?:shy|blush|embarrass)/i, "shy"],
  [/^(?:angry|mad|pout)/i, "angry"],
  [/^(?:sad|cry|weep)/i, "sad"],
  [/^(?:surprised|shock|wow)/i, "surprised"],
  [/^(?:think|ponder|wonder)/i, "thinking"],
  [/^(?:talk|speak|chat)/i, "speaking"],
  [/^(?:wave|hello|hi|greet)/i, "wave"],
  [/^(?:stretch|relax)/i, "stretch"],
  [/^(?:eat|snack|food)/i, "eat"],
  [/^(?:drink|tea|coffee|milk)/i, "drink"],
  [/^(?:dance|spin|groove)/i, "dance"],
  [/^(?:phone|scroll)/i, "phone"],
  [/^(?:heart|love)/i, "heart"],
  [/^(?:sigh|flop|sprawl|trip)/i, "sigh"],
  [/^(?:work|type|study)/i, "working"],
];

export interface ShimejiMappedEntry {
  originalName: string;
  slotKey: string;
  variantIdx: number | null;
  shimejiNum?: number;
}

export function mapShimejiFileNameToSlot(fileName: string): { slotKey: string; shimejiNum?: number } | null {
  const base = fileName.replace(/\\/g, "/").split("/").pop() || "";
  const stem = base.replace(/\.[a-z0-9]+$/i, "").trim();
  if (!stem) return null;

  const numMatch = SHIMEJI_NUM_RE.exec(stem);
  if (numMatch) {
    const num = Number(numMatch[1]);
    const mapped = SHIMEJI_NUM_TO_SLOT[num];
    if (mapped && isSpriteState(mapped)) return { slotKey: mapped, shimejiNum: num };
    if (num >= 1 && num <= 99) return { slotKey: "idle", shimejiNum: num };
  }

  for (const [re, slotKey] of SEMANTIC_RULES) {
    if (re.test(stem) && isSpriteState(slotKey)) return { slotKey };
  }
  return null;
}

export function isShimejiPackFileNames(fileNames: readonly string[]): boolean {
  let numHits = 0;
  for (const name of fileNames) {
    const base = name.replace(/\\/g, "/").split("/").pop() || "";
    const stem = base.replace(/\.[a-z0-9]+$/i, "").trim();
    if (SHIMEJI_NUM_RE.test(stem)) numHits++;
  }
  return numHits >= 3;
}

export function planShimejiPackMapping(fileNames: readonly string[]): {
  isShimeji: boolean;
  mapped: ShimejiMappedEntry[];
  skipped: string[];
} {
  const isShimeji = isShimejiPackFileNames(fileNames);
  const candidates: Array<{ name: string; slotKey: string; shimejiNum?: number }> = [];
  const skipped: string[] = [];

  for (const name of fileNames) {
    const m = mapShimejiFileNameToSlot(name);
    if (m) candidates.push({ name, slotKey: m.slotKey, shimejiNum: m.shimejiNum });
    else skipped.push(name);
  }

  candidates.sort((a, b) => (a.shimejiNum ?? 999) - (b.shimejiNum ?? 999) || a.name.localeCompare(b.name));

  const counts = new Map<string, number>();
  const mapped: ShimejiMappedEntry[] = [];
  for (const c of candidates) {
    const cur = counts.get(c.slotKey) ?? 0;
    if (cur >= 4) continue;
    counts.set(c.slotKey, cur + 1);
    mapped.push({
      originalName: c.name,
      slotKey: c.slotKey,
      variantIdx: cur === 0 ? null : cur + 1,
      ...(c.shimejiNum !== undefined ? { shimejiNum: c.shimejiNum } : {}),
    });
  }

  if (mapped.length > 0 && !mapped.some((m) => m.slotKey === "default")) {
    mapped[0] = { ...mapped[0], slotKey: "default", variantIdx: null };
  }

  return { isShimeji, mapped, skipped };
}
