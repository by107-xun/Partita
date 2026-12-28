export const ATTENTION_FRESH_MS = 90_000;

import { OWNER_FOCUS_BLOCK_AT } from "../runtime/behavior/IdleBehaviorPolicy";
import { ALLOW, type Allow, type WorkMode } from "../attention/interruption";
import { type Situation, situationAllow, stricter } from "../attention/situation";
import type { SceneState } from "../attention/scene";
export { OWNER_FOCUS_BLOCK_AT as FOCUS_BLOCK_AT };

export const attentionNow = {
  ownerFocus: 0,
  depth: 0,
  signature: "",
  label: "",
  at: 0,
  mode: "" as WorkMode | "",
  situation: null as Situation | null,
  scene: null as SceneState | null,
  winnerSource: "" as "" | "EVENT" | "STATE" | "GOAL" | "OBLIGATION",
  winnerScore: 0,
  topObligations: [] as { id: string; label: string; score: number }[],
  presence: "unknown" as "active" | "idle" | "unknown",
  presenceWhy: "",
};

const SCENE_FRESH_MS = 60_000;
export function sceneNow(now = Date.now()): SceneState | null {
  const s = attentionNow.scene;
  return s && now - s.at <= SCENE_FRESH_MS ? s : null;
}
const SCENE_ALLOW: Allow = { speak: "no", bubble: "urgent", idleAct: "light" };

const SITUATION_FRESH_MS = 4 * 60_000;
export function allowNow(now = Date.now()): Allow | null {
  if (!attentionSpeechOn()) return null;
  const base = attentionNow.mode && attentionNow.at && now - attentionNow.at <= ATTENTION_FRESH_MS ? ALLOW[attentionNow.mode] : null;
  const s = attentionNow.situation;
  const withSituation = stricter(base, s && now - s.at <= SITUATION_FRESH_MS ? situationAllow(s) : null);
  return stricter(withSituation, sceneNow(now)?.scene ? SCENE_ALLOW : null);
}
export function bubbleUrgentOnly(now = Date.now()): boolean {
  return allowNow(now)?.bubble === "urgent";
}

export function attentionIdleOn(): boolean {
  return process.env.PARTITA_ATTENTION_IDLE !== "0";
}

export function attentionSpeechOn(): boolean {
  return process.env.PARTITA_ATTENTION_SPEECH !== "0";
}

export function holdSpeechForFocus(now = Date.now()): boolean {
  if (!attentionSpeechOn() || !attentionNow.at || now - attentionNow.at > ATTENTION_FRESH_MS) return false;
  const a = allowNow(now);
  if (a) return a.speak === "no";
  return attentionNow.ownerFocus >= OWNER_FOCUS_BLOCK_AT;
}
export function speakShortOnly(now = Date.now()): boolean {
  return allowNow(now)?.speak === "short";
}

export function attentionGazeOn(): boolean {
  return process.env.PARTITA_ATTENTION_GAZE !== "0";
}

export function focusForRenderer(now = Date.now()): number | null {
  if (!attentionGazeOn() || !attentionNow.at || now - attentionNow.at > ATTENTION_FRESH_MS) return null;
  return Math.round(attentionNow.ownerFocus * 100) / 100;
}

export function petFocusWords(now = Date.now()): string {
  if (!attentionNow.at || now - attentionNow.at > ATTENTION_FRESH_MS || !attentionNow.signature) return "";
  return describeFocus(attentionNow.signature, attentionNow.label);
}

export function describeFocus(signature: string, label: string): string {
  const l = label.trim();
  if (signature === "user/spoke") return "主人刚跟你说的话";
  if (signature.startsWith("owner-doing/")) return l ? `主人在做的事（${l}）` : "主人在做的事";
  if (signature.startsWith("env-changed/")) return l ? `主人刚换去做别的（${l}）` : "主人刚换去做别的";
  if (signature.startsWith("task/")) return l ? `你手上那件活「${l}」` : "你手上那件活";
  if (signature.startsWith("goal/")) return l ? `主人这阵子在推进的「${l}」` : "";
  if (signature === "obligation/follow-up") return "你问了他、他还没回的那句";
  if (signature.startsWith("pet-promise/")) return l ? `你答应过他的「${l}」` : "";
  if (signature.startsWith("pet-curious/")) return l ? `你自己好奇的「${l}」` : "";
  return "";
}

export function freshFocus(now = Date.now()): number | undefined {
  if (!(attentionIdleOn() || attentionGazeOn()) || !attentionNow.at || now - attentionNow.at > ATTENTION_FRESH_MS) return undefined;
  return attentionNow.ownerFocus;
}
