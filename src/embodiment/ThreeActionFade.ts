export const ACTION_FADE_IN_SEC = 0.35;
export const ACTION_FADE_OUT_SEC = 0.55;

export const ACTION_INERTIA_IN_SEC = 0.55;
export const ACTION_INERTIA_OUT_SEC = 0.85;

const FADE_IN_RATIO = 0.25;
const FADE_OUT_RATIO = 0.35;

export interface ThreeActionFade {
  fadeIn: number;
  fadeOut: number;
}

export function actionFadeFor(durationSec?: number): ThreeActionFade {
  if (!Number.isFinite(durationSec) || (durationSec as number) <= 0) {
    return { fadeIn: ACTION_FADE_IN_SEC, fadeOut: ACTION_FADE_OUT_SEC };
  }
  const duration = durationSec as number;
  return {
    fadeIn: Math.min(ACTION_FADE_IN_SEC, duration * FADE_IN_RATIO),
    fadeOut: Math.min(ACTION_FADE_OUT_SEC, duration * FADE_OUT_RATIO),
  };
}
