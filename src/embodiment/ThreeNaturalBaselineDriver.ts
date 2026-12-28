import * as THREE from "three";
import type { TakeoverMode } from "../../shared/behavior/RealTakeover";
import {
  THREE_BASELINE_BONES,
  type ThreeBaselineBone,
  type ThreeNaturalBaselineFrame,
} from "./ThreeNaturalBaseline";

export interface ThreeNaturalBaselineDriverDiagnostics {
  modelId: string;
  mode: TakeoverMode;
  availableBones: ThreeBaselineBone[];
  appliedFrameCount: number;
  revertedFrameCount: number;
  writesApplied: number;
  unsupportedReason?: string;
}

export class ThreeNaturalBaselineDriver {
  private readonly nodes = new Map<ThreeBaselineBone, THREE.Object3D>();
  private readonly appliedDeltas = new Map<ThreeBaselineBone, THREE.Quaternion>();
  private readonly deltaEuler = new THREE.Euler(0, 0, 0, "XYZ");
  private readonly deltaQuaternion = new THREE.Quaternion();
  private readonly inverseQuaternion = new THREE.Quaternion();
  private mode: TakeoverMode = "shadow";
  private appliedFrameCount = 0;
  private revertedFrameCount = 0;
  private writesApplied = 0;
  private disposed = false;

  constructor(modelId: string, nodes: Partial<Record<ThreeBaselineBone, THREE.Object3D>>) {
    this.modelId = modelId;
    for (const bone of THREE_BASELINE_BONES) {
      const node = nodes[bone];
      if (!node) continue;
      this.nodes.set(bone, node);
      this.appliedDeltas.set(bone, new THREE.Quaternion());
    }
  }

  readonly modelId: string;

  setMode(mode: TakeoverMode): boolean {
    if (this.disposed) return false;
    if (mode === "active" && this.nodes.size === 0) {
      this.release();
      this.mode = "legacy";
      return false;
    }
    if (mode !== "active") this.release();
    this.mode = mode;
    return true;
  }

  beginFrame(): void {
    this.removeAppliedDeltas();
  }

  applyRestShape(frame: ThreeNaturalBaselineFrame | undefined): boolean {
    if (this.disposed || this.mode === "active") return false;
    return this.write(frame);
  }

  apply(frame: ThreeNaturalBaselineFrame | undefined): boolean {
    if (this.disposed || this.mode !== "active") return false;
    return this.write(frame);
  }

  private write(frame: ThreeNaturalBaselineFrame | undefined): boolean {
    if (!frame || frame.modelId !== this.modelId) return false;
    for (const bone of THREE_BASELINE_BONES) {
      const node = this.nodes.get(bone);
      const delta = frame.bones[bone];
      const applied = this.appliedDeltas.get(bone);
      if (!node || !delta || !applied) continue;
      this.deltaEuler.set(delta.x, delta.y, delta.z);
      this.deltaQuaternion.setFromEuler(this.deltaEuler);
      node.quaternion.multiply(this.deltaQuaternion).normalize();
      applied.copy(this.deltaQuaternion);
      this.writesApplied++;
    }
    this.appliedFrameCount++;
    return true;
  }

  release(): void {
    this.removeAppliedDeltas();
  }

  diagnostics(): ThreeNaturalBaselineDriverDiagnostics {
    return {
      modelId: this.modelId,
      mode: this.mode,
      availableBones: THREE_BASELINE_BONES.filter((bone) => this.nodes.has(bone)),
      appliedFrameCount: this.appliedFrameCount,
      revertedFrameCount: this.revertedFrameCount,
      writesApplied: this.writesApplied,
      ...(this.nodes.size === 0 ? { unsupportedReason: "target model has no normalized humanoid baseline bones" } : {}),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.release();
    this.nodes.clear();
    this.appliedDeltas.clear();
    this.disposed = true;
  }

  private removeAppliedDeltas(): void {
    let reverted = false;
    for (const bone of THREE_BASELINE_BONES) {
      const node = this.nodes.get(bone);
      const applied = this.appliedDeltas.get(bone);
      if (!node || !applied || (applied.x === 0 && applied.y === 0 && applied.z === 0 && applied.w === 1)) continue;
      this.inverseQuaternion.copy(applied).invert();
      node.quaternion.multiply(this.inverseQuaternion);
      applied.identity();
      reverted = true;
    }
    if (reverted) this.revertedFrameCount++;
  }
}
