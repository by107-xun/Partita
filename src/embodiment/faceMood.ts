export const MOOD_DEADZONE = 0.05;
export const MOOD_TINT_GAIN = 0.7;
export const INTENSITY_FLOOR = 0.3;

export type MoodTintKey = "happy" | "sad";

export function moodTint(mood: number | undefined): { key: MoodTintKey; scale: number } | undefined {
  if (mood === undefined || !Number.isFinite(mood)) return undefined;
  if (mood >= MOOD_DEADZONE) return { key: "happy", scale: Math.min(1, mood) * MOOD_TINT_GAIN };
  if (mood <= -MOOD_DEADZONE) return { key: "sad", scale: Math.min(1, -mood) * MOOD_TINT_GAIN };
  return undefined;
}

export function intensityScale(intensity: number | undefined): number {
  if (intensity === undefined || !Number.isFinite(intensity)) return 1;
  return INTENSITY_FLOOR + (1 - INTENSITY_FLOOR) * Math.min(1, Math.max(0, intensity));
}
