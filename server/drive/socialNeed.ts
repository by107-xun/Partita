import fs from "node:fs";
import { dataPath } from "../paths";

export const NEED_TO_TALK = 0.5;
export const NEED_DRAIN_PER_UTTERANCE = 0.35;
export const NEED_MAX_STEP_MS = 6 * 3600_000;
export const NEED_QUIET_AFTER_OWNER = 0.5;

export interface NeedState { value: number; at: number }

export function petNeedOn(): boolean {
  return process.env.PARTITA_PET_NEED !== "0";
}

export function energyFactor(energy: number): number {
  return 0.4 + 0.6 * Math.max(0, Math.min(1, energy));
}

export function stepNeed(s: NeedState, now: number, energy: number, gapMs: number): NeedState {
  if (!(gapMs > 0)) return { value: s.value, at: now };
  const dt = Math.max(0, Math.min(NEED_MAX_STEP_MS, now - s.at));
  const value = Math.min(1, s.value + (dt * NEED_TO_TALK / gapMs) * energyFactor(energy));
  return { value, at: now };
}

export function drainNeed(s: NeedState, now: number): NeedState {
  return { value: Math.max(0, s.value - NEED_DRAIN_PER_UTTERANCE), at: now };
}

export function checkinFromNeed(value: number): number {
  return Math.min(0.45, 0.5 * Math.max(0, value));
}

export function wantsToTalk(value: number, now: number, lastOwnerSpokeAt: number, gapMs: number): boolean {
  if (value < NEED_TO_TALK) return false;
  return !(lastOwnerSpokeAt > 0 && now - lastOwnerSpokeAt < gapMs * NEED_QUIET_AFTER_OWNER);
}

export function needLine(value: number): string {
  if (value >= 0.7) return "你这会儿挺想跟他说说话的（但他忙就别硬凑）";
  if (value <= 0.1) return "你刚跟他聊得挺够，不急着找话";
  return "";
}

const file = () => dataPath("pet-need.json");
let cache: NeedState | null = null;
let persist = true;
let dirty = 0;

function load(now: number): NeedState {
  if (cache) return cache;
  try {
    const j = JSON.parse(fs.readFileSync(file(), "utf8")) as NeedState;
    cache = Number.isFinite(j.value) && Number.isFinite(j.at) ? j : { value: 0, at: now };
  } catch { cache = { value: 0, at: now }; }
  return cache;
}
function save(): void {
  if (!persist || !cache) return;
  try { fs.writeFileSync(`${file()}.tmp`, JSON.stringify(cache), "utf8"); fs.renameSync(`${file()}.tmp`, file()); }
  catch (e) { console.warn("[想说话的劲] 没存成（不影响别的）：", e instanceof Error ? e.message : e); }
}

export function tickNeed(now: number, energy: number, gapMs: number): number {
  cache = stepNeed(load(now), now, energy, gapMs);
  if (++dirty >= 10) { dirty = 0; save(); }
  return cache.value;
}

export function noteOwnerTalked(now = Date.now()): void {
  cache = drainNeed(load(now), now);
  save();
}

export function needNow(now = Date.now()): number { return load(now).value; }

export function resetNeedForTest(s: NeedState = { value: 0, at: 0 }): void { cache = { ...s }; persist = false; dirty = 0; }
