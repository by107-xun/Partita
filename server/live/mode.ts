import type { Scene } from "../attention/scene";

export interface LiveMode {
  on: boolean;
  by: "auto" | "manual" | null;
  scene: Scene | null;
  since: number;
  muted: Scene | "（无）" | null;
}

export const LIVE_OFF: LiveMode = { on: false, by: null, scene: null, since: 0, muted: null };

export type ModeEvent = "auto_on" | "auto_off" | null;

export function stepMode(m: LiveMode, scene: Scene | null, now: number): { next: LiveMode; event: ModeEvent } {
  if (scene === "考试") scene = null;
  let next = m;
  if (next.muted && next.muted !== (scene ?? "（无）")) next = { ...next, muted: null };
  if (next.on && next.by === "auto" && next.scene !== scene) return { next: { ...LIVE_OFF, muted: next.muted }, event: "auto_off" };
  if (!next.on && scene && next.muted !== scene) return { next: { on: true, by: "auto", scene, since: now, muted: null }, event: "auto_on" };
  return { next, event: null };
}

export const LIVE_SETTLE_MS = 3 * 60_000;
export const SCENE_JUST_STARTED_MS = LIVE_SETTLE_MS + 60_000;
export function sceneSettled(sceneSince: number | undefined, now: number): boolean {
  return sceneSince === undefined || now - sceneSince >= LIVE_SETTLE_MS;
}
export function shouldTellAutoOn(sceneSince: number | undefined, now: number): boolean {
  return sceneSince === undefined || now - sceneSince <= SCENE_JUST_STARTED_MS;
}

export function setManual(m: LiveMode, on: boolean, scene: Scene | null, now: number): LiveMode {
  if (on) return { on: true, by: "manual", scene, since: now, muted: null };
  return { ...LIVE_OFF, muted: scene ?? "（无）" };
}

export function liveCommandOf(text: string): boolean | null {
  const t = text.replace(/[\s，,。！!？?~～]/g, "");
  if (t.length > 20 || !/实时(答题|模式|回答)|答题(模式|条)/.test(t)) return null;
  if (/(关|停|别|不用|不要)/.test(t)) return false;
  if (/(开|打开|启动|启用|帮我)/.test(t)) return true;
  return null;
}
