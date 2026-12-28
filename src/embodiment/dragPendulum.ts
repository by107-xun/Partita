export interface DragPendulumConfig {
  stiffness?: number;
  damping?: number;
  velocityGain?: number;
  maxAngleDeg?: number;
}

export class DragPendulum {
  private angle = 0;
  private angularVel = 0;
  private readonly stiffness: number;
  private readonly damping: number;
  private readonly velocityGain: number;
  private readonly maxAngleDeg: number;

  constructor(cfg: DragPendulumConfig = {}) {
    this.stiffness = cfg.stiffness ?? 92;
    this.damping = cfg.damping ?? 10.5;
    this.velocityGain = cfg.velocityGain ?? 0.36;
    this.maxAngleDeg = cfg.maxAngleDeg ?? 16;
  }

  step(dtSec: number, horizontalVelPxPerSec = 0): number {
    const dt = Math.max(0, Math.min(0.05, Number.isFinite(dtSec) ? dtSec : 0));
    if (dt === 0) return this.angle;
    const vx = Number.isFinite(horizontalVelPxPerSec)
      ? Math.max(-2400, Math.min(2400, horizontalVelPxPerSec))
      : 0;
    const driveAccel = -vx * this.velocityGain;
    const springAccel = -this.stiffness * this.angle - this.damping * this.angularVel;
    this.angularVel += (springAccel + driveAccel) * dt;
    this.angle += this.angularVel * dt;

    if (this.angle > this.maxAngleDeg) {
      this.angle = this.maxAngleDeg;
      if (this.angularVel > 0) this.angularVel *= -0.25;
    } else if (this.angle < -this.maxAngleDeg) {
      this.angle = -this.maxAngleDeg;
      if (this.angularVel < 0) this.angularVel *= -0.25;
    }

    if (Math.abs(vx) < 1 && Math.abs(this.angle) < 0.04 && Math.abs(this.angularVel) < 0.08) {
      this.angle = 0;
      this.angularVel = 0;
    }
    return this.angle;
  }

  getAngle(): number {
    return this.angle;
  }

  isSettled(): boolean {
    return Math.abs(this.angle) < 0.05 && Math.abs(this.angularVel) < 0.1;
  }

  reset(): void {
    this.angle = 0;
    this.angularVel = 0;
  }
}
