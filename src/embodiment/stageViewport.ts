export interface StageTargetRect {
  left: number;
  bottom: number;
  width: number;
  height: number;
}

export interface StageViewport {
  viewport: [number, number, number, number];
  scissor: [number, number, number, number];
}

export function computeStageViewport(rect: StageTargetRect, viewW: number, viewH: number): StageViewport | null {
  const left = Math.round(rect.left);
  const bottom = Math.round(viewH - rect.bottom);
  const width = Math.round(rect.width);
  const height = Math.round(rect.height);
  if (width <= 0 || height <= 0) return null;

  const x = Math.max(0, left);
  const y = Math.max(0, bottom);
  const w = Math.min(viewW, left + width) - x;
  const h = Math.min(viewH, bottom + height) - y;
  if (w <= 0 || h <= 0) return null;

  return { viewport: [left, bottom, width, height], scissor: [x, y, w, h] };
}

export const CARD_RADIUS_PX = 18;
export const BUST_CARD_WIDTH_PX = 150;
export const BUST_EASE_PER_FRAME = 0.12;

export function wantsBust(bust: boolean | undefined, cardWidth: number): boolean {
  return bust === true || cardWidth < BUST_CARD_WIDTH_PX;
}

export function easeBust(current: number, want: boolean): number {
  const target = want ? 1 : 0;
  return current + (target - current) * BUST_EASE_PER_FRAME;
}

const BUST_CLIP_FULL_T = 0.02;

export function stageClipHeight(
  frameH: number, cropH: number | undefined, bustT: number, stretch = false,
): number {
  if (stretch) return frameH;
  if (bustT >= BUST_CLIP_FULL_T) return frameH;
  if (!cropH || !(cropH > 0) || cropH >= frameH) return frameH;
  return cropH;
}

export interface StageClipRect {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export function stageClipPath(clip: StageClipRect, viewW: number, viewH: number, t: number): string {
  const w = Math.max(0, clip.right - clip.left);
  const h = Math.max(0, clip.bottom - clip.top);
  const k = Math.min(1, Math.max(0, t));
  const radius = CARD_RADIUS_PX + (Math.min(w, h) / 2 - CARD_RADIUS_PX) * k;
  return `inset(${clip.top}px ${viewW - clip.right}px ${viewH - clip.bottom}px ${clip.left}px round ${radius}px)`;
}
