export interface SpriteGravityConfig {
  gravityPxPerSec2?: number;
  restitution?: number;
  maxFallSpeed?: number;
  settleSpeed?: number;
}

export interface SpriteGravityStepResult {
  y: number;
  vy: number;
  bounced: boolean;
  settled: boolean;
  fallIntensity: number;
}

export class SpriteGravityDrop {
  private y = 0;
  private vy = 0;
  private floorY = 0;
  private active = false;
  private readonly gravity: number;
  private readonly restitution: number;
  private readonly maxFallSpeed: number;
  private readonly settleSpeed: number;

  constructor(cfg: SpriteGravityConfig = {}) {
    this.gravity = cfg.gravityPxPerSec2 ?? 2100;
    this.restitution = Math.max(0, Math.min(0.6, cfg.restitution ?? 0.28));
    this.maxFallSpeed = cfg.maxFallSpeed ?? 2400;
    this.settleSpeed = cfg.settleSpeed ?? 95;
  }

  start(startY: number, floorY: number, initialVy = 0): boolean {
    this.floorY = floorY;
    this.y = startY;
    this.vy = initialVy;
    if (startY >= floorY - 3) {
      this.y = floorY;
      this.vy = 0;
      this.active = false;
      return false;
    }
    this.active = true;
    return true;
  }

  step(dtSec: number): SpriteGravityStepResult {
    if (!this.active) {
      return { y: this.y, vy: 0, bounced: false, settled: true, fallIntensity: 0 };
    }
    const dt = Math.max(0, Math.min(0.05, Number.isFinite(dtSec) ? dtSec : 0));
    if (dt === 0) {
      return {
        y: this.y,
        vy: this.vy,
        bounced: false,
        settled: false,
        fallIntensity: Math.min(1, Math.abs(this.vy) / 1400),
      };
    }

    this.vy = Math.min(this.maxFallSpeed, this.vy + this.gravity * dt);
    this.y += this.vy * dt;

    let bounced = false;
    if (this.y >= this.floorY) {
      this.y = this.floorY;
      const impactSpeed = Math.abs(this.vy);
      if (impactSpeed * this.restitution > this.settleSpeed) {
        this.vy = -impactSpeed * this.restitution;
        bounced = true;
      } else {
        this.vy = 0;
        this.active = false;
        bounced = impactSpeed > 140;
      }
    }

    return {
      y: this.y,
      vy: this.vy,
      bounced,
      settled: !this.active,
      fallIntensity: this.active ? Math.min(1, Math.abs(this.vy) / 1400) : 0,
    };
  }

  isActive(): boolean {
    return this.active;
  }

  stop(): void {
    this.active = false;
    this.vy = 0;
  }
}
