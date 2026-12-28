import { energyPresentation } from "../../shared/behavior/EnergyPresentation";

export const BLINK_DURATION_SECONDS = 0.14;
export const BLINK_INTERVAL_BASE = 2.2;
export const BLINK_INTERVAL_SPREAD = 2.6;

export interface BlinkFrame {
  closure: number;
  drowsy: number;
}

export class BlinkReflex {
  private phase = 0;
  private interval: number;
  private closure = 0;

  constructor(private readonly random: () => number = Math.random) {
    this.interval = this.nextInterval(1);
  }

  private nextInterval(intervalScale: number): number {
    return (BLINK_INTERVAL_BASE + this.random() * BLINK_INTERVAL_SPREAD) * intervalScale;
  }

  update(dt: number, energy: number | undefined): BlinkFrame {
    const eye = energyPresentation(energy);
    this.phase += Math.max(0, dt);
    const duration = BLINK_DURATION_SECONDS * eye.blinkDurationScale;
    if (this.phase >= this.interval) {
      const t = (this.phase - this.interval) / duration;
      this.closure = t >= 1 ? 0 : t < 0.5 ? t * 2 : (1 - t) * 2;
      if (t >= 1) {
        this.phase = 0;
        this.interval = this.nextInterval(eye.blinkIntervalScale);
      }
    } else {
      this.closure = 0;
    }
    return { closure: this.closure, drowsy: 1 - eye.baseOpenness };
  }

  reset(): void {
    this.phase = 0;
    this.closure = 0;
    this.interval = this.nextInterval(1);
  }
}
