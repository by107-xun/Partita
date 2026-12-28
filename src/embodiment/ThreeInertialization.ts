import * as THREE from "three";
import { clampInertialDuration, clampInertialVelocity, inertialDecay, type InertialDuration } from "./inertialization";

export { clampInertialDuration, clampInertialVelocity, inertialDecay };
export type { InertialDuration };

interface InertialJoint {
  node: THREE.Object3D;
  axis: THREE.Vector3;
  x0: number;
  v0: number;
  duration: number;
  applied: THREE.Quaternion;
}

export interface InertialSnapshot {
  current: Map<THREE.Object3D, THREE.Quaternion>;
  previous: Map<THREE.Object3D, THREE.Quaternion>;
  deltaSec: number;
}

const NEGLIGIBLE_RAD = (0.4 * Math.PI) / 180;

export class ThreeInertialBlend {
  private joints: InertialJoint[] = [];
  private startedAtSec = 0;
  private readonly offset = new THREE.Quaternion();
  private readonly diff = new THREE.Quaternion();
  private readonly inverse = new THREE.Quaternion();

  start(snapshot: InertialSnapshot, duration: InertialDuration, nowSec: number): number {
    this.joints = [];
    this.startedAtSec = nowSec;
    let durationSec = typeof duration === "number" ? duration : 0;
    if (typeof duration === "function") {
      let maxRad = 0;
      for (const [node, before] of snapshot.current) {
        this.diff.copy(before).multiply(this.inverse.copy(node.quaternion).invert());
        const angle = 2 * Math.acos(Math.min(1, Math.abs(this.diff.w)));
        if (Number.isFinite(angle) && angle > maxRad) maxRad = angle;
      }
      durationSec = duration(THREE.MathUtils.radToDeg(maxRad));
    }
    if (!(durationSec > 0)) return 0;
    for (const [node, before] of snapshot.current) {
      this.diff.copy(before).multiply(this.inverse.copy(node.quaternion).invert());
      const angle = 2 * Math.acos(Math.min(1, Math.abs(this.diff.w)));
      if (!Number.isFinite(angle) || angle < NEGLIGIBLE_RAD) continue;
      const sin = Math.sqrt(Math.max(1e-12, 1 - this.diff.w * this.diff.w));
      const sign = this.diff.w < 0 ? -1 : 1;
      const axis = new THREE.Vector3(this.diff.x, this.diff.y, this.diff.z).multiplyScalar(sign / sin);

      let v0 = 0;
      const prior = snapshot.previous.get(node);
      if (prior && snapshot.deltaSec > 0) {
        this.diff.copy(prior).multiply(this.inverse.copy(node.quaternion).invert());
        const priorAngle = 2 * Math.acos(Math.min(1, Math.abs(this.diff.w)));
        if (Number.isFinite(priorAngle)) v0 = (angle - priorAngle) / snapshot.deltaSec;
      }
      v0 = clampInertialVelocity(angle, v0, durationSec);
      this.joints.push({
        node, axis, x0: angle, v0,
        duration: clampInertialDuration(angle, v0, durationSec),
        applied: new THREE.Quaternion(),
      });
    }
    return this.joints.length;
  }

  get isRunning(): boolean {
    return this.joints.length > 0;
  }

  apply(nowSec: number): boolean {
    if (!this.joints.length) return false;
    const elapsed = nowSec - this.startedAtSec;
    let active = false;
    for (const joint of this.joints) {
      const remaining = inertialDecay(joint.x0, joint.v0, elapsed, joint.duration);
      if (remaining === 0) continue;
      this.offset.setFromAxisAngle(joint.axis, remaining);
      joint.node.quaternion.premultiply(this.offset).normalize();
      joint.applied.copy(this.offset);
      active = true;
    }
    if (!active) this.joints = [];
    return active;
  }

  release(): void {
    for (const joint of this.joints) {
      if (joint.applied.w === 1 && joint.applied.x === 0 && joint.applied.y === 0 && joint.applied.z === 0) continue;
      joint.node.quaternion.premultiply(this.inverse.copy(joint.applied).invert()).normalize();
      joint.applied.identity();
    }
  }

  cancel(): void {
    this.release();
    this.joints = [];
  }
}
