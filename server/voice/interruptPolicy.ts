import fs from "node:fs";
import path from "node:path";
import type { AmbientVoiceMode } from "./ambientPolicy";

export type InterruptFeedbackStyle = "lively" | "gentle" | "minimal";

export interface InterruptPolicyConfig {
  style: InterruptFeedbackStyle;
  customStopWords: string[];
}

export interface InterruptReactionInput {
  style?: InterruptFeedbackStyle;
  isQuietContext: boolean;
  explicit?: boolean;
  heard?: string;
  rng?: () => number;
}

export interface InterruptReaction {
  style: InterruptFeedbackStyle;
  emotion: "surprised" | "curious" | "neutral";
  semanticAction: "look_at_user";
  intensity: number;
  bubbleText: string | null;
  suppressBubble: boolean;
}

export interface InterjectGuardInput {
  ambientMode: AmbientVoiceMode;
  isQuietContext: boolean;
  othersPresent: boolean;
  groupMode: boolean;
}

const DEFAULT_STOP_WORDS_RE = /停|别说了|不用说了|等一下|等等|打住|闭嘴|安静|好了好了|行了行了/;

const LIVELY_BUBBLES = ["嗯？你说~", "好，你讲~", "我在听呢~"] as const;
const GENTLE_BUBBLES = ["嗯，你说", "我在听"] as const;

const POLICY_PATH = path.resolve(process.cwd(), "server", "interrupt-policy.json");

let cachedPolicy: InterruptPolicyConfig | null = null;

function sanitizePolicy(raw: unknown): InterruptPolicyConfig {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const style: InterruptFeedbackStyle =
    obj.style === "lively" || obj.style === "gentle" || obj.style === "minimal"
      ? obj.style
      : "gentle";
  const customStopWords = Array.isArray(obj.customStopWords)
    ? obj.customStopWords
        .map((x) => String(x || "").trim())
        .filter((x) => x.length >= 1 && x.length <= 16)
        .slice(0, 20)
    : [];
  return { style, customStopWords };
}

export function getInterruptPolicy(): InterruptPolicyConfig {
  if (cachedPolicy) return cachedPolicy;
  try {
    if (fs.existsSync(POLICY_PATH)) {
      cachedPolicy = sanitizePolicy(JSON.parse(fs.readFileSync(POLICY_PATH, "utf-8")));
      return cachedPolicy;
    }
  } catch {  }
  cachedPolicy = { style: "gentle", customStopWords: [] };
  return cachedPolicy;
}

export function setInterruptPolicy(patch: Partial<InterruptPolicyConfig>): InterruptPolicyConfig {
  const cur = getInterruptPolicy();
  const next = sanitizePolicy({
    ...cur,
    ...patch,
    customStopWords: patch.customStopWords ?? cur.customStopWords,
  });
  cachedPolicy = next;
  try {
    fs.writeFileSync(POLICY_PATH, JSON.stringify(next, null, 2), "utf-8");
  } catch {  }
  return next;
}

export function resetInterruptPolicyCacheForTest(): void {
  cachedPolicy = null;
}

export function matchesInterruptStopWord(heard: string, customStopWords: readonly string[] = []): boolean {
  const text = String(heard || "").trim();
  if (!text) return false;
  if (DEFAULT_STOP_WORDS_RE.test(text)) return true;
  for (const w of customStopWords) {
    const clean = String(w || "").trim();
    if (clean && text.includes(clean)) return true;
  }
  return false;
}

function pickLine(list: readonly string[], rng: () => number): string {
  const idx = Math.min(list.length - 1, Math.max(0, Math.floor(rng() * list.length)));
  return list[idx];
}

export function resolveInterruptReaction(input: InterruptReactionInput): InterruptReaction {
  const style = input.style ?? "gentle";
  const rng = input.rng ?? Math.random;

  if (input.isQuietContext || style === "minimal") {
    return {
      style: input.isQuietContext ? "minimal" : style,
      emotion: "neutral",
      semanticAction: "look_at_user",
      intensity: 0.22,
      bubbleText: null,
      suppressBubble: true,
    };
  }

  if (input.explicit) {
    return {
      style,
      emotion: style === "lively" ? "curious" : "neutral",
      semanticAction: "look_at_user",
      intensity: style === "lively" ? 0.55 : 0.35,
      bubbleText: null,
      suppressBubble: true,
    };
  }

  if (style === "lively") {
    return {
      style,
      emotion: "surprised",
      semanticAction: "look_at_user",
      intensity: 0.78,
      bubbleText: pickLine(LIVELY_BUBBLES, rng),
      suppressBubble: false,
    };
  }

  return {
    style: "gentle",
    emotion: "curious",
    semanticAction: "look_at_user",
    intensity: 0.48,
    bubbleText: pickLine(GENTLE_BUBBLES, rng),
    suppressBubble: false,
  };
}

export function shouldAllowMidSentenceInterject(input: InterjectGuardInput): boolean {
  if (input.isQuietContext || input.ambientMode === "quiet_office") return false;
  if ((input.ambientMode === "social" || input.othersPresent) && !input.groupMode) return false;
  return true;
}
