import * as THREE from "three";
import type { ThreeBaselineBoneDelta } from "./ThreeNaturalBaseline";

export const THREE_MOUSE_LOOK_BONES = ["chest", "neck", "head"] as const;
export type ThreeMouseLookBone = (typeof THREE_MOUSE_LOOK_BONES)[number];

const MAX_YAW = (34 * Math.PI) / 180;
const MAX_PITCH = (22 * Math.PI) / 180;
const MAX_EYE_YAW_DEG = 16;
const MAX_EYE_PITCH_DEG = 11;

const SHARE: Readonly<Record<ThreeMouseLookBone, number>> = Object.freeze({
  chest: 0.16,
  neck: 0.30,
  head: 0.54,
});

const HEAD_ROLL_RATIO = -0.16;

const BODY_LAMBDA = 7.5;
const EYE_LAMBDA = 22;
const WEIGHT_LAMBDA = 9;

const DEAD_ZONE = (0.4 * Math.PI) / 180;

export interface ThreeMouseLookTarget {
  x: number;
  y: number;
}

export interface ThreeMouseLookSampleInput {
  target?: ThreeMouseLookTarget;
  blocked?: boolean;
  enabled?: boolean;
  calm?: number;
}

const CALM_AMP = 0.45;
const CALM_SPEED = 0.55;

export function calmFromFocus(focus: number | null | undefined): number {
  if (focus === null || focus === undefined || !Number.isFinite(focus)) return 0;
  return clamp((focus - 0.45) / 0.4, 0, 1);
}

export interface ThreeMouseLookFrame {
  modelId: string;
  sampledAtSec: number;
  yaw: number;
  pitch: number;
  weight: number;
  bones: Record<ThreeMouseLookBone, ThreeBaselineBoneDelta>;
  eyeYawDeg: number;
  eyePitchDeg: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function damp(current: number, target: number, deltaSec: number, lambda: number): number {
  return current + (target - current) * (1 - Math.exp(-Math.max(0, deltaSec) * lambda));
}

export function mouseLookAngles(target: ThreeMouseLookTarget): { yaw: number; pitch: number } {
  return {
    yaw: clamp(target.x, -1, 1) * MAX_YAW,
    pitch: clamp(target.y, -1, 1) * MAX_PITCH,
  };
}

export function distributeMouseLook(yaw: number, pitch: number): Record<ThreeMouseLookBone, ThreeBaselineBoneDelta> {
  return {
    chest: { x: pitch * SHARE.chest || 0, y: yaw * SHARE.chest || 0, z: 0 },
    neck: { x: pitch * SHARE.neck || 0, y: yaw * SHARE.neck || 0, z: 0 },
    head: { x: pitch * SHARE.head || 0, y: yaw * SHARE.head || 0, z: yaw * HEAD_ROLL_RATIO || 0 },
  };
}

export class ThreeMouseLookRuntime {
  private yaw = 0;
  private pitch = 0;
  private eyeYaw = 0;
  private eyePitch = 0;
  private weight = 0;
  private lastSampledAtSec = 0;
  private disposed = false;

  constructor(readonly modelId: string) {}

  sample(nowSec: number, input: ThreeMouseLookSampleInput = {}): ThreeMouseLookFrame | undefined {
    if (this.disposed) return undefined;
    const deltaSec = this.lastSampledAtSec ? clamp(nowSec - this.lastSampledAtSec, 0, 0.1) : 1 / 60;
    this.lastSampledAtSec = nowSec;

    const live = input.enabled !== false && !input.blocked && Boolean(input.target);
    this.weight = damp(this.weight, live ? 1 : 0, deltaSec, WEIGHT_LAMBDA);
    if (this.weight < 0.0005) this.weight = 0;

    const calm = clamp(input.calm ?? 0, 0, 1);
    const raw = live && input.target ? mouseLookAngles(input.target) : { yaw: 0, pitch: 0 };
    const amp = 1 - CALM_AMP * calm;
    const desired = { yaw: raw.yaw * amp, pitch: raw.pitch * amp };
    const bodyLambda = BODY_LAMBDA * (1 - CALM_SPEED * calm);
    const targetYaw = Math.abs(desired.yaw - this.yaw) < DEAD_ZONE ? this.yaw : desired.yaw;
    const targetPitch = Math.abs(desired.pitch - this.pitch) < DEAD_ZONE ? this.pitch : desired.pitch;
    this.yaw = damp(this.yaw, targetYaw, deltaSec, bodyLambda);
    this.pitch = damp(this.pitch, targetPitch, deltaSec, bodyLambda);

    this.eyeYaw = damp(this.eyeYaw, desired.yaw, deltaSec, EYE_LAMBDA);
    this.eyePitch = damp(this.eyePitch, desired.pitch, deltaSec, EYE_LAMBDA);

    const yaw = this.yaw * this.weight || 0;
    const pitch = this.pitch * this.weight || 0;
    return {
      modelId: this.modelId,
      sampledAtSec: nowSec,
      yaw,
      pitch,
      weight: this.weight,
      bones: distributeMouseLook(yaw, pitch),
      eyeYawDeg: clamp((this.eyeYaw * this.weight * 180) / Math.PI, -MAX_EYE_YAW_DEG, MAX_EYE_YAW_DEG) || 0,
      eyePitchDeg: clamp((this.eyePitch * this.weight * 180) / Math.PI, -MAX_EYE_PITCH_DEG, MAX_EYE_PITCH_DEG) || 0,
    };
  }

  dispose(): void {
    this.disposed = true;
  }
}

export class ThreeMouseLookDriver {
  private readonly nodes = new Map<ThreeMouseLookBone, THREE.Object3D>();
  private readonly deltas = new Map<ThreeMouseLookBone, THREE.Quaternion>();
  private readonly euler = new THREE.Euler(0, 0, 0, "YXZ");
  private readonly world = new THREE.Quaternion();
  private readonly parentWorld = new THREE.Quaternion();
  private readonly scratch = new THREE.Quaternion();
  private readonly inverse = new THREE.Quaternion();
  private writesApplied = 0;
  private disposed = false;

  constructor(readonly modelId: string, nodes: Partial<Record<ThreeMouseLookBone, THREE.Object3D | undefined>>) {
    for (const bone of THREE_MOUSE_LOOK_BONES) {
      const node = nodes[bone];
      if (node) {
        this.nodes.set(bone, node);
        this.deltas.set(bone, new THREE.Quaternion());
      }
    }
  }

  get supported(): boolean {
    return this.nodes.size > 0;
  }

  beginFrame(): void {
    if (this.disposed) return;
    for (const [bone, node] of this.nodes) {
      const delta = this.deltas.get(bone)!;
      if (delta.x === 0 && delta.y === 0 && delta.z === 0 && delta.w === 1) continue;
      node.quaternion.premultiply(this.inverse.copy(delta).invert()).normalize();
      delta.identity();
    }
  }

  apply(frame: ThreeMouseLookFrame | undefined): boolean {
    if (this.disposed || !frame || frame.modelId !== this.modelId || frame.weight === 0) return false;
    for (const [bone, node] of this.nodes) {
      const offset = frame.bones[bone];
      this.euler.set(offset.x, offset.y, offset.z);
      this.world.setFromEuler(this.euler);
      if (node.parent) node.parent.getWorldQuaternion(this.parentWorld);
      else this.parentWorld.identity();
      this.scratch.copy(this.parentWorld).invert().multiply(this.world).multiply(this.parentWorld);
      node.quaternion.premultiply(this.scratch).normalize();
      this.deltas.get(bone)!.copy(this.scratch);
    }
    this.writesApplied++;
    return true;
  }

  appliedDegrees(bone: ThreeMouseLookBone): number {
    const delta = this.deltas.get(bone);
    if (!delta) return 0;
    return (2 * Math.acos(Math.min(1, Math.abs(delta.w))) * 180) / Math.PI;
  }

  diagnostics(): { modelId: string; supported: boolean; bones: ThreeMouseLookBone[]; writesApplied: number } {
    return {
      modelId: this.modelId,
      supported: this.supported,
      bones: [...this.nodes.keys()],
      writesApplied: this.writesApplied,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.beginFrame();
    this.disposed = true;
  }
}
