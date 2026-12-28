export interface ThreeIdleRotationOptions {
  dwellSec?: number;
  fadeSec?: number;
  jitter?: number;
  random?: () => number;
}

const DEFAULT_DWELL_SEC = 12;
const DEFAULT_FADE_SEC = 3;
const DEFAULT_JITTER = 0.25;

export class ThreeIdleRotation {
  private readonly pool: string[];
  private readonly dwellSec: number;
  private readonly jitter: number;
  private readonly random: () => number;
  private currentClip?: string;
  private nextAtSec = 0;

  readonly fadeSec: number;

  constructor(pool: readonly string[], options: ThreeIdleRotationOptions = {}) {
    this.pool = [...new Set(pool.filter((name) => Boolean(name)))];
    this.dwellSec = Math.max(1, options.dwellSec ?? DEFAULT_DWELL_SEC);
    this.fadeSec = Math.max(0, options.fadeSec ?? DEFAULT_FADE_SEC);
    this.jitter = Math.min(0.9, Math.max(0, options.jitter ?? DEFAULT_JITTER));
    this.random = options.random ?? Math.random;
    this.currentClip = this.pool[0];
  }

  get current(): string | undefined {
    return this.currentClip;
  }

  get size(): number {
    return this.pool.length;
  }

  get canRotate(): boolean {
    return this.pool.length >= 2;
  }

  next(nowSec: number, blocked = false): string | undefined {
    if (!this.canRotate) return undefined;
    if (!this.nextAtSec) {
      this.nextAtSec = nowSec + this.dwell();
      return undefined;
    }
    if (blocked) {
      this.nextAtSec = nowSec + this.dwell();
      return undefined;
    }
    if (nowSec < this.nextAtSec) return undefined;
    this.nextAtSec = nowSec + this.dwell();
    const picked = this.pick();
    this.currentClip = picked;
    return picked;
  }

  private dwell(): number {
    return this.dwellSec * (1 - this.jitter + this.random() * this.jitter * 2);
  }

  private pick(): string {
    const candidates = this.pool.filter((name) => name !== this.currentClip);
    if (!candidates.length) return this.pool[0];
    return candidates[Math.min(candidates.length - 1, Math.floor(this.random() * candidates.length))];
  }
}

export const IDLE_BASE_CLIP_SUFFIX = "#idle-base";

export interface IdleBaseCandidateProfile {
  writes: { torso: boolean; armsHands: boolean; legs: boolean };
  loop: { likelyLooping: boolean };
}

export type IdleBaseRejection = "no_profile" | "partial_body" | "not_loopable";

export function idleBaseRejection(profile: IdleBaseCandidateProfile | undefined): IdleBaseRejection | undefined {
  if (!profile) return "no_profile";
  const { torso, armsHands, legs } = profile.writes;
  if (!(torso && armsHands && legs)) return "partial_body";
  if (!profile.loop.likelyLooping) return "not_loopable";
  return undefined;
}

export function canCarryIdleBase(profile: IdleBaseCandidateProfile | undefined): boolean {
  return idleBaseRejection(profile) === undefined;
}

export const IDLE_BASE_REJECTION_TEXT: Readonly<Record<IdleBaseRejection, string>> = Object.freeze({
  no_profile: "没有控制档，判不出来",
  partial_body: "没驱动全身，缺的部位会回落到 T-pose",
  not_loopable: "首尾姿势接不上，循环时会瞬移",
});

export function idleBaseClipName(clipName: string): string {
  return clipName.endsWith(IDLE_BASE_CLIP_SUFFIX) ? clipName : `${clipName}${IDLE_BASE_CLIP_SUFFIX}`;
}

export function originalIdleBaseClipName(clipName: string): string {
  return clipName.endsWith(IDLE_BASE_CLIP_SUFFIX)
    ? clipName.slice(0, -IDLE_BASE_CLIP_SUFFIX.length)
    : clipName;
}
