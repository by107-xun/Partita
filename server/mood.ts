import fs from "node:fs";
import { dataPath } from "./paths";

const MOOD_PATH = dataPath("mood.json");

const BASELINE = 0.1;
const HALF_LIFE_H = 6;

let mood = BASELINE;
let updatedAt = Date.now();

(function load() {
  try {
    const j = JSON.parse(fs.readFileSync(MOOD_PATH, "utf8"));
    if (typeof j.mood === "number") mood = j.mood;
    if (typeof j.updatedAt === "number") updatedAt = j.updatedAt;
  } catch {  }
})();

function save() {
  try { fs.writeFileSync(MOOD_PATH, JSON.stringify({ mood, updatedAt }), "utf8"); } catch {  }
}

function decayed(): number {
  const hrs = (Date.now() - updatedAt) / 3600000;
  if (hrs <= 0) return mood;
  return BASELINE + (mood - BASELINE) * Math.pow(0.5, hrs / HALF_LIFE_H);
}

export function getMood(): number {
  mood = decayed();
  updatedAt = Date.now();
  return mood;
}

export function nudgeMood(delta: number): void {
  if (!delta) return;
  mood = Math.max(-1, Math.min(1, decayed() + delta));
  updatedAt = Date.now();
  save();
  console.log(`[心情] ${mood >= 0 ? "+" : ""}${mood.toFixed(2)}（这次${delta >= 0 ? "+" : ""}${delta.toFixed(2)}）`);
}

export function moodLabel(): string {
  const m = getMood();
  if (m >= 0.5) return "此刻心情很好、轻快雀跃";
  if (m >= 0.2) return "此刻心情不错、挺愉快";
  if (m > -0.2) return "此刻心情平和";
  if (m > -0.5) return "此刻有点低落、没太多兴致";
  return "此刻情绪明显低落、提不起劲";
}

export function moodDeltaFromMix(mix: Record<string, number>): number {
  const v = (mix.happy ?? 0) * 1 + (mix.curious ?? 0) * 0.3 - (mix.sad ?? 0) * 1;
  return v * 0.08;
}
