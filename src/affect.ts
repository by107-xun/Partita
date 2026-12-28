import { EMOTION_VA } from "./expression";

function clamp(v: number, lo: number, hi: number): number { return Math.max(lo, Math.min(hi, v)); }

export interface AffectSnapshot { valence: number; arousal: number; }

export class AffectState {
  private valence = 0;
  private arousal = 0.35;
  private vTarget = 0;
  private aTarget = 0.35;
  private readonly vTau = 2.5;
  private readonly aRiseTau = 0.8;
  private readonly aFallTau = 3.2;

  setValenceTarget(v: number): void { this.vTarget = clamp(v, -1, 1); }
  setArousalTarget(a: number): void { this.aTarget = clamp(a, 0, 1); }

  update(dt: number): void {
    const d = clamp(dt, 0, 0.05);
    this.valence += (this.vTarget - this.valence) * (1 - Math.exp(-d / this.vTau));
    const aTau = this.aTarget > this.arousal ? this.aRiseTau : this.aFallTau;
    this.arousal += (this.aTarget - this.arousal) * (1 - Math.exp(-d / aTau));
  }

  get(): AffectSnapshot { return { valence: this.valence, arousal: this.arousal }; }
}

export function arousalFromMix(mix: Partial<Record<string, number>> | undefined, emotion: string, moodMag: number): number {
  const w: Partial<Record<string, number>> = (mix && Object.keys(mix).length) ? mix : (emotion ? { [emotion]: 1 } : {});
  const sum = Object.values(w).reduce<number>((s, x) => s + (x || 0), 0) || 1;
  const VA = EMOTION_VA as Record<string, [number, number]>;
  let a = 0;
  for (const [k, wt] of Object.entries(w)) a += ((wt || 0) / sum) * (VA[k] ? VA[k][1] : 0.35);
  return clamp(a * 0.92 + moodMag * 0.12, 0.12, 1);
}
