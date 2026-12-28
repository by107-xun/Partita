import type { TouchRegion } from "./touchRegion";

export interface HeadRubConfig {
  minLegPx?: number;
  minTravelPx?: number;
  minReversals?: number;
  windowMs?: number;
  pauseResetMs?: number;
  cooldownMs?: number;
}

export class HeadRubDetector {
  private readonly minLegPx: number;
  private readonly minTravelPx: number;
  private readonly minReversals: number;
  private readonly windowMs: number;
  private readonly pauseResetMs: number;
  private readonly cooldownMs: number;

  private lastX: number | null = null;
  private lastT = 0;
  private windowStart = 0;
  private lastDir: -1 | 0 | 1 = 0;
  private legAccum = 0;
  private totalTravel = 0;
  private reversals = 0;
  private lastTriggerAt = 0;

  constructor(cfg: HeadRubConfig = {}) {
    this.minLegPx = cfg.minLegPx ?? 16;
    this.minTravelPx = cfg.minTravelPx ?? 72;
    this.minReversals = cfg.minReversals ?? 2;
    this.windowMs = cfg.windowMs ?? 1500;
    this.pauseResetMs = cfg.pauseResetMs ?? 650;
    this.cooldownMs = cfg.cooldownMs ?? 2000;
  }

  reset(): void {
    this.lastX = null;
    this.lastT = 0;
    this.windowStart = 0;
    this.lastDir = 0;
    this.legAccum = 0;
    this.totalTravel = 0;
    this.reversals = 0;
  }

  feed(x: number, region: TouchRegion, now = Date.now()): boolean {
    if (region !== "head") {
      this.reset();
      return false;
    }
    if (this.lastTriggerAt > 0 && now - this.lastTriggerAt < this.cooldownMs) {
      this.lastX = x;
      this.lastT = now;
      return false;
    }
    if (this.lastX === null || now - this.lastT > this.pauseResetMs || (this.windowStart > 0 && now - this.windowStart > this.windowMs)) {
      this.reset();
      this.lastX = x;
      this.lastT = now;
      this.windowStart = now;
      return false;
    }

    const dx = x - this.lastX;
    this.lastX = x;
    this.lastT = now;

    if (Math.abs(dx) < 1.5) return false;
    const dir: -1 | 1 = dx > 0 ? 1 : -1;

    if (this.lastDir === 0) {
      this.legAccum += Math.abs(dx);
      this.totalTravel += Math.abs(dx);
      if (this.legAccum >= this.minLegPx) {
        this.lastDir = dir;
        this.legAccum = 0;
      }
      return false;
    }

    if (dir === this.lastDir) {
      this.totalTravel += Math.abs(dx);
      this.legAccum = 0;
      return false;
    }

    this.legAccum += Math.abs(dx);
    this.totalTravel += Math.abs(dx);
    if (this.legAccum >= this.minLegPx) {
      this.reversals += 1;
      this.lastDir = dir;
      this.legAccum = 0;
      if (this.reversals >= this.minReversals && this.totalTravel >= this.minTravelPx) {
        this.lastTriggerAt = now;
        this.reset();
        return true;
      }
    }
    return false;
  }
}
