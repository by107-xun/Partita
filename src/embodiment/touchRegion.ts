export type TouchRegion = "head" | "cheek" | "body" | "hand";

export interface TouchClassifyInput {
  rx: number;
  ry: number;
  cropLevel?: string;
  docked?: boolean;
}

export interface TouchVisualProfile {
  cssClass: "squish-head" | "squish-cheek" | "squish-body" | "squish-hand";
  backendEmotion: "happy" | "shy" | "surprised";
  intensity: number;
  live2dOverlay: {
    angleX: number;
    angleY: number;
    angleZ: number;
    cheek: number;
    eyeSmile: number;
  };
  threeWobble: {
    rollAmp: number;
    yawAmp: number;
    liftAmp: number;
    freqHz: number;
  };
  particleTone: "warm" | "blush" | "spark" | "playful";
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0.5;
  return Math.max(0, Math.min(1, v));
}

export function classifyTouchRegion(input: TouchClassifyInput): TouchRegion {
  const rx = clamp01(input.rx);
  const ry = clamp01(input.ry);
  const crop = input.docked ? "head" : (input.cropLevel || "full");

  if (crop === "head") {
    if (ry < 0.42) return "head";
    if (ry <= 0.78) return "cheek";
    return "body";
  }

  if (crop === "half") {
    if (ry < 0.28) return "head";
    if (ry < 0.48) return "cheek";
    if (ry >= 0.48 && (rx < 0.28 || rx > 0.72)) return "hand";
    return "body";
  }

  if (ry < 0.22) return "head";
  if (ry < 0.35) return "cheek";
  if (ry >= 0.36 && ry <= 0.68 && (rx < 0.28 || rx > 0.72)) return "hand";
  return "body";
}

const REGION_LINES: Readonly<Record<TouchRegion, readonly string[]>> = {
  head: [
    "摸摸头好舒服~",
    "嘿嘿，再多摸两下嘛~",
    "在呢在呢，乖乖待着呢~",
    "唔…头发要被揉乱啦",
  ],
  cheek: [
    "再戳脸要害羞了//",
    "别捏脸啦，软乎乎的才不好玩呢😳",
    "呜哇，脸上要变红了//",
    "干嘛一直戳人家脸呀~",
  ],
  hand: [
    "击个掌！✨",
    "拉住你啦，随时听候差遣~",
    "嘿嘿，牵一下手沾沾好运~",
    "握手握手，一起加油呀！",
  ],
  body: [
    "嘿嘿，好痒呀~",
    "呀！吓我一跳😝",
    "别戳肚子啦，会笑场的~",
    "戳够了没呀，在呢在呢！",
  ],
};

const HEAD_RUB_LINES: readonly string[] = [
  "唔嗯…揉头好舒服，像小猫一样要眯眼啦~",
  "呼噜呼噜…再顺毛两下嘛，电量瞬间满格✨",
  "头发要被你揉成软乎乎的小鸡窝啦~",
  "被你这样揉揉头，感觉整个人都变乖了//",
];

export function pickHeadRubBubbleLine(rng: () => number = Math.random): string {
  const idx = Math.min(HEAD_RUB_LINES.length - 1, Math.max(0, Math.floor(rng() * HEAD_RUB_LINES.length)));
  return HEAD_RUB_LINES[idx];
}

export function pickTouchBubbleLine(region: TouchRegion, rng: () => number = Math.random): string {
  const pool = REGION_LINES[region] ?? REGION_LINES.head;
  const idx = Math.min(pool.length - 1, Math.max(0, Math.floor(rng() * pool.length)));
  return pool[idx];
}

const VISUAL_PROFILES: Readonly<Record<TouchRegion, TouchVisualProfile>> = {
  head: {
    cssClass: "squish-head",
    backendEmotion: "happy",
    intensity: 0.8,
    live2dOverlay: { angleX: 2, angleY: -6, angleZ: 7, cheek: 0.32, eyeSmile: 0.55 },
    threeWobble: { rollAmp: 0.036, yawAmp: 0.015, liftAmp: 0.014, freqHz: 1.6 },
    particleTone: "warm",
  },
  cheek: {
    cssClass: "squish-cheek",
    backendEmotion: "shy",
    intensity: 0.85,
    live2dOverlay: { angleX: -9, angleY: 2, angleZ: -11, cheek: 0.78, eyeSmile: 0.4 },
    threeWobble: { rollAmp: 0.052, yawAmp: 0.065, liftAmp: 0.012, freqHz: 2.1 },
    particleTone: "blush",
  },
  hand: {
    cssClass: "squish-hand",
    backendEmotion: "happy",
    intensity: 0.75,
    live2dOverlay: { angleX: 6, angleY: 4, angleZ: -6, cheek: 0.25, eyeSmile: 0.65 },
    threeWobble: { rollAmp: 0.042, yawAmp: 0.03, liftAmp: 0.026, freqHz: 2.4 },
    particleTone: "spark",
  },
  body: {
    cssClass: "squish-body",
    backendEmotion: "surprised",
    intensity: 0.82,
    live2dOverlay: { angleX: -4, angleY: 5, angleZ: 9, cheek: 0.35, eyeSmile: 0.3 },
    threeWobble: { rollAmp: 0.06, yawAmp: 0.025, liftAmp: 0.03, freqHz: 3.1 },
    particleTone: "playful",
  },
};

export function touchVisualProfile(region?: TouchRegion | null): TouchVisualProfile {
  if (!region) return VISUAL_PROFILES.head;
  return VISUAL_PROFILES[region] ?? VISUAL_PROFILES.head;
}
