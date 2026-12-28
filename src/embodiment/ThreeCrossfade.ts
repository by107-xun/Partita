export function smoothstep(t: number): number {
  const clamped = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return clamped * clamped * (3 - 2 * clamped);
}

export interface CrossfadeTarget {
  setEffectiveWeight(weight: number): unknown;
}

export interface CrossfadeStep {
  incoming: number;
  done: boolean;
}

export function crossfadeAt(elapsedSec: number, durationSec: number): CrossfadeStep {
  if (!(durationSec > 0)) return { incoming: 1, done: true };
  const t = elapsedSec / durationSec;
  return { incoming: smoothstep(t), done: t >= 1 };
}

export class ThreeCrossfade {
  private startedAtSec?: number;

  constructor(
    private readonly incoming: CrossfadeTarget,
    private readonly outgoing: CrossfadeTarget | undefined,
    private readonly durationSec: number,
  ) {}

  tick(nowSec: number): boolean {
    if (this.startedAtSec === undefined) this.startedAtSec = nowSec;
    const { incoming, done } = crossfadeAt(nowSec - this.startedAtSec, this.durationSec);
    this.incoming.setEffectiveWeight(incoming);
    this.outgoing?.setEffectiveWeight(1 - incoming);
    return !done;
  }

  finish(): void {
    this.incoming.setEffectiveWeight(1);
    this.outgoing?.setEffectiveWeight(0);
  }
}
