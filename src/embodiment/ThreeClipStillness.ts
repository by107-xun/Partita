import * as THREE from "three";

const SAMPLE_SEC = 1 / 30;
const STILL_EPSILON = 0.006;
const MAX_TRIM_RATIO = 0.3;

export interface ThreeClipStillness {
  leadInSec: number;
  tailSec: number;
  trackCount: number;
  quietestStepDeg: number;
}

const NONE: ThreeClipStillness = { leadInSec: 0, tailSec: 0, trackCount: 0, quietestStepDeg: 0 };

function sampleQuaternion(
  track: THREE.QuaternionKeyframeTrack,
  time: number,
  cursor: { index: number },
  out: THREE.Quaternion,
): void {
  const times = track.times;
  while (cursor.index + 1 < times.length && times[cursor.index + 1] <= time) cursor.index++;
  let index = cursor.index;
  if (index + 1 < times.length && Math.abs(times[index + 1] - time) < Math.abs(times[index] - time)) index++;
  const offset = index * 4;
  out.set(track.values[offset], track.values[offset + 1], track.values[offset + 2], track.values[offset + 3]);
}

export interface ThreeClipScan {
  times: number[];
  motion: number[];
  fromStart: number[];
  trackCount: number;
}

export function scanClip(clip: THREE.AnimationClip): ThreeClipScan | null {
  const tracks = clip.tracks.filter((track): track is THREE.QuaternionKeyframeTrack =>
    track instanceof THREE.QuaternionKeyframeTrack);
  if (!tracks.length || !Number.isFinite(clip.duration) || clip.duration <= SAMPLE_SEC * 4) return null;

  const count = Math.floor(clip.duration / SAMPLE_SEC) + 1;
  const times: number[] = [];
  for (let i = 0; i < count; i++) times.push(Math.min(i * SAMPLE_SEC, clip.duration));
  if (times[times.length - 1] < clip.duration) times.push(clip.duration);
  if (times.length < 4) return null;

  const motion = new Array<number>(times.length).fill(0);
  const fromStart = new Array<number>(times.length).fill(0);
  const previous = new THREE.Quaternion();
  const current = new THREE.Quaternion();
  const first = new THREE.Quaternion();
  for (const track of tracks) {
    const cursor = { index: 0 };
    sampleQuaternion(track, times[0], cursor, previous);
    first.copy(previous);
    for (let i = 1; i < times.length; i++) {
      sampleQuaternion(track, times[i], cursor, current);
      motion[i] = Math.max(motion[i], Math.abs(previous.angleTo(current)));
      fromStart[i] += Math.abs(first.angleTo(current));
      previous.copy(current);
    }
  }
  return { times, motion, fromStart, trackCount: tracks.length };
}

export function measureClipStillness(clip: THREE.AnimationClip): ThreeClipStillness {
  const scan = scanClip(clip);
  if (!scan) return NONE;
  const { times: samples, motion } = scan;

  const firstMoving = motion.findIndex((value, index) => index > 0 && value > STILL_EPSILON);
  if (firstMoving < 0) return NONE;
  let lastMoving = motion.length - 1;
  while (lastMoving > firstMoving && motion[lastMoving] <= STILL_EPSILON) lastMoving--;

  const cap = clip.duration * MAX_TRIM_RATIO;
  return {
    leadInSec: Math.min(cap, Math.max(0, samples[firstMoving] - SAMPLE_SEC)),
    tailSec: Math.min(cap, Math.max(0, clip.duration - samples[lastMoving])),
    ...stillnessReadout(scan),
  };
}

function stillnessReadout(scan: ThreeClipScan): Pick<ThreeClipStillness, "trackCount" | "quietestStepDeg"> {
  const steps = scan.motion.slice(1);
  return {
    trackCount: scan.trackCount,
    quietestStepDeg: steps.length ? THREE.MathUtils.radToDeg(Math.min(...steps)) : 0,
  };
}

export function deadZoneNudge(time: number, duration: number, still: ThreeClipStillness): number | null {
  if (!(duration > 0) || !Number.isFinite(time)) return null;
  const alive = duration - still.tailSec;
  if (!(alive > still.leadInSec)) return null;
  let t = time % duration;
  if (t < 0) t += duration;
  return t >= still.leadInSec && t < alive ? null : still.leadInSec;
}

const CANCEL_MIN_GAP_SEC = 0.25;

export function findCancelPoints(clip: THREE.AnimationClip): number[] {
  const scan = scanClip(clip);
  if (!scan) return [];
  const { times, fromStart } = scan;

  const sorted = [...fromStart].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  if (!(median > 0)) return [];

  const out: number[] = [];
  for (let i = 1; i < fromStart.length - 1; i++) {
    if (fromStart[i] > median) continue;
    if (fromStart[i] > fromStart[i - 1] || fromStart[i] > fromStart[i + 1]) continue;
    const t = times[i];
    if (out.length && t - out[out.length - 1] < CANCEL_MIN_GAP_SEC) continue;
    out.push(t);
  }
  return out;
}

export function cancelDelaySec(
  cancelPoints: readonly number[], clipTime: number, maxWaitSec: number,
): number {
  if (!(maxWaitSec > 0)) return 0;
  for (const point of cancelPoints) {
    if (point <= clipTime) continue;
    const wait = point - clipTime;
    return wait <= maxWaitSec ? wait : 0;
  }
  return 0;
}
