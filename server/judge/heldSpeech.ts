export interface HeldSpeech {
  parts: string[];
  who: string;
  heldAt: number;
  expiresAt: number;
}

export const HOLD_WINDOW_MS = 6000;

export const MAX_PARTS = 3;

export const FRAGMENT_MAX_CHARS = 25;

const TERMINAL_RE = /[。．.！!？?]\s*$/;

export function worthHolding(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (t.length > FRAGMENT_MAX_CHARS) return false;
  if (TERMINAL_RE.test(t)) return false;
  return true;
}

export function openHold(text: string, who: string, now: number): HeldSpeech {
  return { parts: [text.trim()], who, heldAt: now, expiresAt: now + HOLD_WINDOW_MS };
}

export function appendHold(held: HeldSpeech, text: string, now: number): HeldSpeech {
  return { ...held, parts: [...held.parts, text.trim()], heldAt: now, expiresAt: now + HOLD_WINDOW_MS };
}

export function holdAlive(held: HeldSpeech | null, now: number): boolean {
  return Boolean(held) && now < held!.expiresAt;
}

export function canStitch(held: HeldSpeech | null, who: string, now: number): boolean {
  if (!holdAlive(held, now)) return false;
  if (held!.who !== who) return false;
  return held!.parts.length < MAX_PARTS;
}

export function canHoldMore(held: HeldSpeech | null, now: number): boolean {
  return !holdAlive(held, now) || held!.parts.length < MAX_PARTS;
}

export type HoldAction =
  | { act: "reply" }
  | { act: "drop"; why: string }
  | { act: "hold"; next: HeldSpeech; why: string };

export interface HoldInput {
  noiseOk: boolean;
  verdict: "YES" | "NO" | "WAIT";
  rawSeg: string;
  carried: HeldSpeech | null;
  who: string;
  now: number;
  on: boolean;
}

export function decideHold(input: HoldInput): HoldAction {
  const { noiseOk, verdict, rawSeg, carried, who, now, on } = input;
  if (!noiseOk) return { act: "drop", why: "噪音闸拦下" };
  if (verdict === "YES") return { act: "reply" };
  if (verdict === "NO") return { act: "drop", why: "不是在跟我说" };
  if (!on) return { act: "drop", why: "半句攒着·开关关了" };
  if (!worthHolding(rawSeg)) return { act: "drop", why: "判了没说完，但结构上不像半句" };
  if (!canHoldMore(carried, now)) return { act: "drop", why: "已经攒满，必须当场表态" };
  const next = carried ? appendHold(carried, rawSeg, now) : openHold(rawSeg, who, now);
  return { act: "hold", next, why: "话没说完" };
}

export function stitchSpeech(held: HeldSpeech, next: string): string {
  return [...held.parts, next]
    .map((p) => p.trim())
    .filter(Boolean)
    .reduce((acc, part) => {
      if (!acc) return part;
      const left = acc.replace(/[，,、…~～\s]+$/, "");
      const needSpace = /[A-Za-z0-9]$/.test(left) && /^[A-Za-z0-9]/.test(part);
      return left + (needSpace ? " " : "") + part;
    }, "");
}
