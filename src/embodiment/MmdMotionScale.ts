export const MMD_REFERENCE_HEIGHT = 20;

const SCALE_DEADZONE = 0.02;

export interface TranslationScaleReport {
  scale: number;
  bones: number;
  maxBefore: number;
}

export function motionTranslationScale(modelHeight: number): number {
  if (!Number.isFinite(modelHeight) || modelHeight <= 0) return 1;
  const scale = modelHeight / MMD_REFERENCE_HEIGHT;
  return Math.abs(scale - 1) < SCALE_DEADZONE ? 1 : scale;
}

interface PackedBoneTrack { translations?: Float32Array }
interface AnimationLike { animation?: { boneTracks?: Record<string, PackedBoneTrack> }; boneTracks?: Record<string, PackedBoneTrack> }

const scaled = new WeakSet<object>();

export function scaleAnimationTranslations(animation: unknown, scale: number): TranslationScaleReport {
  const empty: TranslationScaleReport = { scale, bones: 0, maxBefore: 0 };
  if (!animation || typeof animation !== "object") return empty;
  const holder = animation as AnimationLike;
  const tracks = holder.boneTracks ?? holder.animation?.boneTracks;
  if (!tracks) return empty;

  let maxBefore = 0;
  let bones = 0;
  for (const track of Object.values(tracks)) {
    const t = track?.translations;
    if (!t || !t.length) continue;
    let touched = false;
    for (let i = 0; i < t.length; i++) {
      const v = t[i]!;
      const a = Math.abs(v);
      if (a > maxBefore) maxBefore = a;
      if (a > 0) touched = true;
    }
    if (!touched) continue;
    bones++;
    if (scale === 1 || scaled.has(animation as object)) continue;
    for (let i = 0; i < t.length; i++) t[i] = t[i]! * scale;
  }
  if (scale !== 1) scaled.add(animation as object);
  return { scale, bones, maxBefore };
}

export function scalePoseTranslations<T extends { readonly pos: readonly [number, number, number] }>(
  pose: Map<string, T>, scale: number,
): void {
  if (scale === 1) return;
  for (const [name, p] of pose) {
    pose.set(name, { ...p, pos: [p.pos[0] * scale, p.pos[1] * scale, p.pos[2] * scale] } as T);
  }
}
