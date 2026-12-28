export const HEADROOM_PX = 54;
export const BOTTOM_RESERVE_RATIO = 0.26;
export const BOTTOM_RESERVE_MAX_PX = 120;
export const WIDTH_FILL = 0.96;
export const BUST_HEAD_SPAN = 1.35;

export function bottomReservePx(referenceH: number): number {
  return Math.min(BOTTOM_RESERVE_MAX_PX, referenceH * BOTTOM_RESERVE_RATIO);
}

const HEADROOM_MAX_RATIO = 0.25;

export function headroomPx(frameH: number): number {
  return Math.min(HEADROOM_PX, frameH * HEADROOM_MAX_RATIO);
}

export interface StageFramingInput {
  frameW: number;
  frameH: number;
  referenceH?: number;
  charW: number;
  charH: number;
  headY?: number;
  headW?: number;
  bust?: number | boolean;
  zoom?: number;
}

export interface StageFraming {
  visibleHeight: number;
  eyeY: number;
  limitedBy: "width" | "height" | "bust";
}

export function computeStageFraming(input: StageFramingInput): StageFraming {
  const frameW = Math.max(1, input.frameW);
  const frameH = Math.max(1, input.frameH);
  const charH = Math.max(1e-6, input.charH);
  const charW = Math.max(1e-6, input.charW);
  const zoom = clamp(input.zoom ?? 1, 0.35, 3);

  const bustT = clamp(input.bust === true ? 1 : input.bust === false ? 0 : (input.bust ?? 0), 0, 1);

  const referenceH = Math.max(1, input.referenceH ?? frameH);
  const availPx = Math.max(1, referenceH - headroomPx(referenceH) - bottomReservePx(referenceH));

  const perPxByHeight = charH / availPx;
  const perPxByWidth = charW / Math.max(1, WIDTH_FILL * frameW);
  const limitedBy = perPxByWidth > perPxByHeight ? "width" : "height";
  const perPx = Math.max(perPxByHeight, perPxByWidth) / zoom;

  const fullVisibleHeight = perPx * frameH;
  const fullEyeY = charH - fullVisibleHeight * (0.5 - headroomPx(frameH) / frameH);
  const full: StageFraming = { visibleHeight: fullVisibleHeight, eyeY: fullEyeY, limitedBy };
  if (bustT <= 0) return full;

  const headBottom = input.headY !== undefined && input.headY > 0 && input.headY < charH
    ? input.headY
    : charH * 0.86;
  const headSpan = Math.max(1e-6, charH - headBottom);
  const headWidth = input.headW !== undefined && input.headW > 0 ? input.headW : headSpan;
  const aspect = frameW / frameH;
  const needH = headSpan * BUST_HEAD_SPAN;
  const needW = headWidth * BUST_HEAD_SPAN;
  const bust: StageFraming = {
    visibleHeight: Math.max(needH, needW / Math.max(1e-6, aspect)) / zoom,
    eyeY: (headBottom + charH) / 2,
    limitedBy: "bust",
  };
  if (bustT >= 1) return bust;

  return {
    visibleHeight: lerp(full.visibleHeight, bust.visibleHeight, bustT),
    eyeY: lerp(full.eyeY, bust.eyeY, bustT),
    limitedBy: bustT >= 0.5 ? "bust" : limitedBy,
  };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function cameraDistanceFor(visibleHeight: number, fovRad: number): number {
  return visibleHeight / (2 * Math.tan(fovRad / 2));
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
