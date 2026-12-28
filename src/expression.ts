import type { EmotionName } from "../shared/embodiment/Emotions";

export type Emotion = EmotionName;

export const RECIPES: Record<Emotion, Record<string, number>> = {
  neutral: {},
  happy: {
    ParamMouthForm: 1, ParamEyeLSmile: 1, ParamEyeRSmile: 1,
    ParamCheek: 1, ParamBrowLY: 0.5, ParamBrowRY: 0.5,
    ParamHairAhoge: 10, ParamShoulder: 7,
    ParamArmLA: 4, ParamArmRA: 4, ParamArmLB: 8, ParamArmRB: 8,
    ParamHandL: 4, ParamHandR: 4,
  },
  surprised: {
    ParamBrowLY: 1, ParamBrowRY: 1, ParamBrowLForm: 1, ParamBrowRForm: 1,
    ParamMouthForm: -0.3,
    ParamHairAhoge: 10, ParamShoulder: 8.6,
    ParamArmLA: 6, ParamArmRA: 6, ParamArmLB: 9, ParamArmRB: 9,
    ParamHandL: 5, ParamHandR: 5,
  },
  curious: {
    ParamBrowRY: 0.7, ParamBrowLY: -0.2, ParamBrowLForm: 0.6, ParamMouthForm: 0.2,
    ParamHairAhoge: 4, ParamArmLA: 2, ParamArmLB: 6, ParamHandL: 3,
  },
  sad: {
    ParamMouthForm: -0.8, ParamBrowLAngle: 1, ParamBrowRAngle: 1,
    ParamBrowLY: -0.5, ParamBrowRY: -0.5,
    ParamHairAhoge: -10, ParamShoulder: -1,
  },

  excited: {
    ParamMouthForm: 1, ParamEyeLSmile: 0.7, ParamEyeRSmile: 0.7,
    ParamCheek: 0.6, ParamBrowLY: 0.8, ParamBrowRY: 0.8,
    ParamHairAhoge: 12, ParamShoulder: 8,
    ParamArmLA: 5, ParamArmRA: 5, ParamArmLB: 9, ParamArmRB: 9, ParamHandL: 5, ParamHandR: 5,
  },
  proud: {
    ParamMouthForm: 0.55, ParamEyeLSmile: 0.4, ParamEyeRSmile: 0.4,
    ParamBrowLY: 0.25, ParamBrowRY: 0.25, ParamShoulder: 4, ParamHairAhoge: 6,
  },
  content: {
    ParamMouthForm: 0.5, ParamEyeLSmile: 0.5, ParamEyeRSmile: 0.5, ParamCheek: 0.3,
  },
  tender: {
    ParamMouthForm: 0.55, ParamEyeLSmile: 0.55, ParamEyeRSmile: 0.55,
    ParamCheek: 0.35, ParamBrowLY: 0.1, ParamBrowRY: 0.1,
  },
  shy: {
    ParamMouthForm: 0.3, ParamEyeLSmile: 0.3, ParamEyeRSmile: 0.3,
    ParamCheek: 1, ParamBrowLY: 0.2,
  },
  angry: {
    ParamMouthForm: -1, ParamBrowLY: -1, ParamBrowRY: -1,
    ParamBrowLAngle: -1, ParamBrowRAngle: -1, ParamShoulder: 3,
  },
  afraid: {
    ParamBrowLY: 0.6, ParamBrowRY: 0.6, ParamBrowLForm: 0.5, ParamBrowRForm: 0.5,
    ParamMouthForm: -0.4, ParamShoulder: -2,
  },
  nervous: {
    ParamBrowLY: 0.3, ParamBrowRY: 0.3, ParamBrowLAngle: 0.5, ParamBrowRAngle: 0.5,
    ParamMouthForm: -0.2, ParamCheek: 0.2,
  },
  speechless: {
    ParamMouthForm: -0.1, ParamBrowLY: -0.25, ParamBrowRY: -0.25,
  },
  aggrieved: {
    ParamMouthForm: -0.5, ParamBrowLAngle: 1, ParamBrowRAngle: 1,
    ParamBrowLY: -0.2, ParamBrowRY: -0.2,
  },
  sleepy: {
    ParamMouthForm: 0.1, ParamBrowLY: -0.3, ParamBrowRY: -0.3,
  },

  wry: {
    ParamMouthForm: 0.5, ParamCheek: 0.15,
    ParamBrowLAngle: 0.5, ParamBrowRAngle: 0.5,
  },
  delighted: {
    ParamMouthForm: 1, ParamEyeLSmile: 0.25, ParamEyeRSmile: 0.25,
    ParamCheek: 0.7, ParamBrowLY: 0.9, ParamBrowRY: 0.9,
    ParamHairAhoge: 12, ParamShoulder: 7,
    ParamArmLA: 4, ParamArmRA: 4, ParamArmLB: 8, ParamArmRB: 8, ParamHandL: 4, ParamHandR: 4,
  },
  coy: {
    ParamMouthForm: 0.4, ParamCheek: 0.8,
  },
};

const REST: Record<string, number> = {
  ParamArmLA: -10, ParamArmRA: -10,
};

export const ADDITIVE_KEYS = new Set([
  "ParamAngleX", "ParamAngleY", "ParamAngleZ",
  "ParamBodyAngleX", "ParamBodyAngleY", "ParamBodyAngleZ",
]);

export type RecipeTable = Partial<Record<string, Record<string, number>>>;

export const POSTURE_UNIVERSAL: RecipeTable = {
  neutral: {},
  happy:     { ParamAngleY: 18, ParamBodyAngleX: 10 },
  surprised: { ParamAngleY: 22, ParamAngleX: -8, ParamBodyAngleX: -10 },
  curious:   { ParamAngleZ: 28, ParamAngleX: 8, ParamBodyAngleZ: 10 },
  sad:       { ParamAngleY: -25, ParamAngleX: -6, ParamBodyAngleX: -8 },
  excited:   { ParamAngleY: 16, ParamBodyAngleX: 12 },
  proud:     { ParamAngleY: 12, ParamAngleZ: 7, ParamBodyAngleX: 5 },
  content:   { ParamAngleY: 3, ParamBodyAngleX: 2 },
  tender:    { ParamAngleY: -2, ParamAngleZ: 6, ParamBodyAngleZ: 3 },
  shy:       { ParamAngleX: 6, ParamAngleY: -4, ParamAngleZ: 8, ParamBodyAngleZ: 5 },
  angry:     { ParamAngleY: -7, ParamBodyAngleX: 7 },
  afraid:    { ParamAngleX: -6, ParamAngleY: -3, ParamBodyAngleX: -8 },
  nervous:   { ParamAngleX: 4, ParamBodyAngleX: -3 },
  speechless:{ ParamAngleZ: 5, ParamAngleY: -2 },
  aggrieved: { ParamAngleY: -8, ParamAngleX: 5, ParamBodyAngleX: -4 },
  sleepy:    { ParamAngleY: -10, ParamAngleZ: 6, ParamBodyAngleX: -3 },
  wry:       { ParamAngleY: -3, ParamAngleZ: 3 },
  delighted: { ParamAngleY: 14, ParamBodyAngleX: 10 },
  coy:       { ParamAngleZ: 12, ParamAngleY: 4, ParamBodyAngleZ: 6 },
};

export const EMOTION_VA: Record<Emotion, [number, number]> = {
  neutral:    [0.0, 0.35],
  happy:      [0.75, 0.70],
  excited:    [0.70, 0.92],
  proud:      [0.65, 0.62],
  content:    [0.60, 0.28],
  tender:     [0.65, 0.30],
  shy:        [0.30, 0.50],
  curious:    [0.35, 0.60],
  surprised:  [0.15, 0.85],
  nervous:    [-0.30, 0.75],
  afraid:     [-0.55, 0.88],
  angry:      [-0.55, 0.85],
  speechless: [-0.20, 0.40],
  aggrieved:  [-0.55, 0.45],
  sad:        [-0.70, 0.30],
  sleepy:     [-0.05, 0.12],
  wry:        [-0.15, 0.35],
  delighted:  [0.80, 0.90],
  coy:        [0.50, 0.55],
};

export const EMOTION_EYE: Partial<Record<string, { open?: number; gazeX?: number; gazeY?: number }>> = {
  happy:      { open: 0.9 },
  surprised:  { open: 1.3, gazeY: 0.2 },
  curious:    { gazeX: 0.45 },
  sad:        { open: 0.5, gazeY: -0.5 },
  excited:    { open: 1.05 },
  proud:      { open: 0.82, gazeY: 0.12 },
  content:    { open: 0.85 },
  tender:     { open: 0.8 },
  shy:        { open: 0.75, gazeX: 0.4, gazeY: 0.08 },
  angry:      { open: 0.5, gazeY: -0.18 },
  afraid:     { open: 1.25 },
  nervous:    { gazeX: 0.32 },
  speechless: { open: 0.9, gazeY: 0.15 },
  aggrieved:  { open: 1.1, gazeY: 0.22 },
  sleepy:     { open: 0.28 },
  wry:        { open: 0.62, gazeY: -0.12 },
  delighted:  { open: 1.2 },
  coy:        { open: 1.05, gazeY: 0.1 },
};

function keysOf(recipes: RecipeTable, rest: Record<string, number>): string[] {
  return Array.from(new Set([
    ...Object.values(recipes).flatMap((o) => Object.keys(o || {})),
    ...Object.keys(rest),
  ]));
}

export function targetForWith(e: string, recipes: RecipeTable, rest: Record<string, number> = {}): Record<string, number> {
  const recipe = recipes[e] ?? {};
  const out: Record<string, number> = {};
  for (const k of keysOf(recipes, rest)) out[k] = recipe[k] ?? rest[k] ?? 0;
  return out;
}

export function targetFor(e: Emotion): Record<string, number> {
  return targetForWith(e, RECIPES, REST);
}

export type EmotionMix = Partial<Record<string, number>>;

export function blendTargetWith(mix: EmotionMix, recipes: RecipeTable, rest: Record<string, number> = {}): Record<string, number> {
  const parts = (Object.entries(mix) as [string, number][])
    .filter(([e, w]) => recipes[e] && (w ?? 0) > 0);
  const sum = parts.reduce((s, [, w]) => s + w, 0);
  if (sum <= 0) return targetForWith("neutral", recipes, rest);
  const out: Record<string, number> = {};
  for (const k of keysOf(recipes, rest)) {
    let v = 0;
    for (const [e, w] of parts) {
      v += (w / sum) * (recipes[e]![k] ?? rest[k] ?? 0);
    }
    out[k] = v;
  }
  return out;
}

export function blendTarget(mix: EmotionMix): Record<string, number> {
  return blendTargetWith(mix, RECIPES, REST);
}
