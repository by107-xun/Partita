export interface QuotePiece {
  atMs: number; text: string; unsure?: boolean;
  self?: boolean;
}
export type QuoteWhy = "named" | "afterNamed" | "everyone" | "self";
export interface OwnerQuote {
  atMs: number;
  text: string;
  why: QuoteWhy;
  unsure: boolean;
}

export const AFTER_NAMED_MS = 60_000;
const TAIL_FRAC = 0.6;
const HEAD_FRAC = 0.4;
const NEIGHBOR_CHARS = 60;
const MAX_QUOTE = 220;

const YOU = /你们两个|你们俩|你俩|你们这边|你这边|你那边|你去|你跟|你和|你先|你负责|你们负责|你帮/;
const ALL = /大家|所有人|每个人|各位|全体/;
const TAKE_ON = /我来|我去|我做|我负责|交给我|我这边|我先|我试试|我看一下|我看看|我弄|我跟进|好的|好嘞|没问题|可以的|收到|行的|明白/;
const SELF_CTX_CHARS = 60;
const TODO = /[0-9一二三四五六七八九十廿]+号|之前|以前|之内|截止|尽快|明天|后天|周[一二三四五六日天]|不要|不允许|不能|禁止|务必|必须|记得|一定要/;

export function stripFillers(s: string): string {
  return s.replace(/[呃嗯额]+/g, "").replace(/(然后)(然后)+/g, "$1").replace(/(就是)(就是)+/g, "$1").trim();
}

function clip(s: string): string {
  return s.length > MAX_QUOTE ? `${s.slice(0, MAX_QUOTE)}…` : s;
}

export function ownerQuotes(pieces: readonly QuotePiece[], names: readonly string[]): OwnerQuote[] {
  const ns = names.filter((n) => n.trim().length >= 2);
  const out: OwnerQuote[] = [];
  const used = new Set<number>();
  let lastNamedAt = -Infinity;
  let lastEveryone = -2;
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    if (p.self) {
      lastNamedAt = p.atMs;
      if (!TAKE_ON.test(p.text)) continue;
      const prev = [...pieces.slice(0, i)].reverse().find((x) => !x.self);
      const ctx = prev ? (prev.text.length > SELF_CTX_CHARS ? `…${prev.text.slice(-SELF_CTX_CHARS)}` : prev.text) : "";
      out.push({ atMs: p.atMs, text: clip(stripFillers(`${ctx}${ctx ? "【你】" : ""}${p.text}`)), why: "self", unsure: false });
      continue;
    }
    const hit = ns.map((n) => p.text.lastIndexOf(n)).filter((k) => k >= 0);
    if (hit.length) {
      lastNamedAt = p.atMs;
      if (used.has(i)) continue;
      used.add(i);
      let text = p.text;
      if (Math.min(...hit) < p.text.length * HEAD_FRAC && i > 0) {
        const prev = pieces[i - 1].text;
        text = (prev.length > NEIGHBOR_CHARS ? `…${prev.slice(-NEIGHBOR_CHARS)}` : prev) + text;
      }
      if (Math.max(...hit) >= p.text.length * TAIL_FRAC && i + 1 < pieces.length && !used.has(i + 1)) {
        const next = pieces[i + 1].text;
        text += next.length > NEIGHBOR_CHARS ? `${next.slice(0, NEIGHBOR_CHARS)}…` : next;
        used.add(i + 1);
      }
      out.push({ atMs: p.atMs, text: clip(stripFillers(text)), why: "named", unsure: !!p.unsure });
      continue;
    }
    if (used.has(i)) continue;
    if (p.atMs - lastNamedAt <= AFTER_NAMED_MS && YOU.test(p.text)) {
      used.add(i);
      out.push({ atMs: p.atMs, text: clip(stripFillers(p.text)), why: "afterNamed", unsure: false });
      continue;
    }
    if (ALL.test(p.text) && TODO.test(p.text)) {
      used.add(i);
      const prev = out[out.length - 1];
      if (prev?.why === "everyone" && lastEveryone === i - 1) prev.text = clip(stripFillers(`${prev.text}${p.text}`));
      else out.push({ atMs: p.atMs, text: clip(stripFillers(p.text)), why: "everyone", unsure: false });
      lastEveryone = i;
    }
  }
  return out;
}

export const WHY_LABEL: Record<QuoteWhy, string> = {
  named: "叫到你", afterNamed: "刚叫过你，接着说的", everyone: "对所有人说的", self: "你自己说的",
};
