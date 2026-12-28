export const ONSET_HOLD_SECONDS = 0.35;
export const ONSET_FALL_SECONDS = 1.15;
export const ONSET_TOTAL_SECONDS = ONSET_HOLD_SECONDS + ONSET_FALL_SECONDS;

export const ONSET_PEAK_HEADROOM = 0.55;

export function onsetEnvelope(remaining: number): number {
  if (remaining <= 0) return 0;
  if (remaining >= ONSET_FALL_SECONDS) return 1;
  return 0.5 - 0.5 * Math.cos((remaining / ONSET_FALL_SECONDS) * Math.PI);
}

export function onsetWeight(sustained: number, envelope: number): number {
  const s = Math.min(1, Math.max(0, sustained));
  const peak = s + (1 - s) * ONSET_PEAK_HEADROOM;
  return s + (peak - s) * Math.min(1, Math.max(0, envelope));
}

export class FaceOnset {
  private key = "";
  private left = 0;

  update(emotionKey: string, dt: number): number {
    if (emotionKey !== this.key) {
      this.key = emotionKey;
      this.left = ONSET_TOTAL_SECONDS;
    } else if (this.left > 0) {
      this.left = Math.max(0, this.left - Math.max(0, dt));
    }
    return onsetEnvelope(this.left);
  }

  reset(): void {
    this.key = "";
    this.left = 0;
  }

  get remaining(): number { return this.left; }
}
