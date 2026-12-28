export function inertialDecay(x0: number, v0: number, t: number, t1: number): number {
  if (!(t1 > 0) || x0 === 0) return 0;
  if (t <= 0) return x0;
  if (t >= t1) return 0;
  const a0 = (-8 * v0 * t1 - 20 * x0) / (t1 * t1);
  const t2 = t1 * t1;
  const c3 = -(3 * a0 * t2 + 12 * v0 * t1 + 20 * x0) / (2 * t1 * t2);
  const c4 = (3 * a0 * t2 + 16 * v0 * t1 + 30 * x0) / (2 * t2 * t2);
  const c5 = -(a0 * t2 + 6 * v0 * t1 + 12 * x0) / (2 * t2 * t2 * t1);
  const tt = t * t;
  return x0 + v0 * t + 0.5 * a0 * tt + c3 * tt * t + c4 * tt * tt + c5 * tt * tt * t;
}

export function clampInertialDuration(x0: number, v0: number, durationSec: number): number {
  if (!(durationSec > 0) || x0 === 0) return 0;
  if (v0 >= 0) return durationSec;
  return Math.min(durationSec, (-5 * x0) / v0);
}

export function clampInertialVelocity(x0: number, v0: number, durationSec: number): number {
  if (!Number.isFinite(v0) || v0 >= 0) return 0;
  if (!(durationSec > 0)) return 0;
  const fastest = (-4 * x0) / durationSec;
  return Math.max(v0, fastest);
}

export const TRANSITION_DEGREES_PER_SECOND = 170;
export const TRANSITION_MIN_SECONDS = 0.18;
export const TRANSITION_MAX_SECONDS = 0.75;

export function transitionSecondsFor(gapDegrees: number, maxSec = TRANSITION_MAX_SECONDS): number {
  const cap = Math.max(TRANSITION_MIN_SECONDS, maxSec);
  if (!Number.isFinite(gapDegrees) || gapDegrees <= 0) return TRANSITION_MIN_SECONDS;
  const wanted = gapDegrees / TRANSITION_DEGREES_PER_SECOND;
  return Math.min(cap, Math.max(TRANSITION_MIN_SECONDS, wanted));
}

export type InertialDuration = number | ((maxGapDegrees: number) => number);

export class ScalarInertia {
  private x0 = 0;
  private v0 = 0;
  private t1 = 0;
  private startedAt = 0;

  get isRunning(): boolean { return this.t1 > 0; }

  start(offset: number, rate: number, durationSec: number, now: number): void {
    if (!Number.isFinite(offset) || offset === 0 || !(durationSec > 0)) { this.cancel(); return; }
    const v = clampInertialVelocity(offset, rate, durationSec);
    const t1 = clampInertialDuration(offset, v, durationSec);
    if (!(t1 > 0)) { this.cancel(); return; }
    this.x0 = offset;
    this.v0 = v;
    this.t1 = t1;
    this.startedAt = now;
  }

  offsetAt(now: number): number {
    if (!(this.t1 > 0)) return 0;
    const t = now - this.startedAt;
    if (t >= this.t1) { this.cancel(); return 0; }
    return inertialDecay(this.x0, this.v0, t, this.t1);
  }

  cancel(): void { this.x0 = 0; this.v0 = 0; this.t1 = 0; this.startedAt = 0; }
}

export class InertialChannels {
  private prev = new Map<string, number>();
  private rate = new Map<string, number>();
  private offs = new Map<string, ScalarInertia>();

  step(
    goals: ReadonlyMap<string, number>, switched: boolean,
    durationSec: number, now: number, dt: number,
  ): Map<string, number> {
    const keys = new Set<string>([...this.prev.keys(), ...goals.keys()]);
    if (switched) {
      for (const key of keys) {
        const from = this.prev.get(key) ?? 0;
        const to = goals.get(key) ?? 0;
        const off = from - to;
        if (off === 0) { this.offs.delete(key); continue; }
        const inertia = this.offs.get(key) ?? new ScalarInertia();
        inertia.start(off, this.rate.get(key) ?? 0, durationSec, now);
        this.offs.set(key, inertia);
      }
    }
    const out = new Map<string, number>();
    for (const key of keys) {
      const goal = goals.get(key) ?? 0;
      const inertia = this.offs.get(key);
      const off = inertia ? inertia.offsetAt(now) : 0;
      if (inertia && !inertia.isRunning) this.offs.delete(key);
      const value = goal + off;
      const before = this.prev.get(key) ?? 0;
      if (dt > 0) this.rate.set(key, (value - before) / dt);
      if (value === 0 && goal === 0) { this.prev.delete(key); this.rate.delete(key); out.set(key, 0); continue; }
      this.prev.set(key, value);
      out.set(key, value);
    }
    return out;
  }

  reset(): void {
    this.prev.clear();
    this.rate.clear();
    this.offs.clear();
  }
}
