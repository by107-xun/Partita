import * as THREE from "three";

export const THREE_TRANSITION_REGIONS = ["hips", "leftHand", "rightHand"] as const;

export type ThreeTransitionRegion = (typeof THREE_TRANSITION_REGIONS)[number];

export type ThreeTransitionBone =
  | "hips"
  | "spine"
  | "chest"
  | "upperChest"
  | "leftUpperArm"
  | "leftLowerArm"
  | "leftHand"
  | "rightUpperArm"
  | "rightLowerArm"
  | "rightHand";

export interface ThreeTransitionIdentity {
  modelId: string;
  actionId: string;
  actionToken: string;
}

export interface ThreeTransitionRegionDiagnostics {
  available: boolean;
  referenceLength: number;
  maxCorrection: number;
  currentDisplacement: number;
  peakDisplacement: number;
  normalizedDisplacement: number;
  suggestedCorrection: { x: number; y: number; z: number };
  correctionWeight: number;
  boundedSamples: number;
}

export interface ThreeTransitionStabilizerDiagnostics {
  mode: "shadow";
  modelId: string;
  active?: ThreeTransitionIdentity & { startedAtSec: number };
  availableRegions: ThreeTransitionRegion[];
  sampleCount: number;
  staleTerminalEventsIgnored: number;
  rejectedModelSamples: number;
  regions: Record<ThreeTransitionRegion, ThreeTransitionRegionDiagnostics>;
  writesApplied: 0;
  disposed: boolean;
}

export interface ThreeTransitionStabilizerOptions {
  modelId: string;
  modelHeight: number;
  nodes: Partial<Record<ThreeTransitionBone, THREE.Object3D>>;
}

interface RegionRuntime {
  node?: THREE.Object3D;
  referenceLength: number;
  maxCorrectionFraction: number;
  lockSec: number;
  releaseSec: number;
  target: THREE.Vector3;
  currentDisplacement: number;
  peakDisplacement: number;
  normalizedDisplacement: number;
  suggestedCorrection: THREE.Vector3;
  correctionWeight: number;
  boundedSamples: number;
}

const MIN_REFERENCE_LENGTH = 0.001;

function distance(left: THREE.Object3D | undefined, right: THREE.Object3D | undefined): number {
  if (!left || !right) return 0;
  const leftPosition = new THREE.Vector3();
  const rightPosition = new THREE.Vector3();
  left.updateWorldMatrix(true, false);
  right.updateWorldMatrix(true, false);
  left.getWorldPosition(leftPosition);
  right.getWorldPosition(rightPosition);
  return leftPosition.distanceTo(rightPosition);
}

function firstPositive(values: number[], fallback: number): number {
  return Math.max(MIN_REFERENCE_LENGTH, values.find((value) => value > MIN_REFERENCE_LENGTH) ?? fallback);
}

function armLength(
  upperArm: THREE.Object3D | undefined,
  lowerArm: THREE.Object3D | undefined,
  hand: THREE.Object3D | undefined,
  fallback: number,
): number {
  const segmented = distance(upperArm, lowerArm) + distance(lowerArm, hand);
  return firstPositive([segmented, distance(upperArm, hand)], fallback);
}

function region(
  node: THREE.Object3D | undefined,
  referenceLength: number,
  maxCorrectionFraction: number,
  lockSec: number,
  releaseSec: number,
): RegionRuntime {
  return {
    node,
    referenceLength,
    maxCorrectionFraction,
    lockSec,
    releaseSec,
    target: new THREE.Vector3(),
    currentDisplacement: 0,
    peakDisplacement: 0,
    normalizedDisplacement: 0,
    suggestedCorrection: new THREE.Vector3(),
    correctionWeight: 0,
    boundedSamples: 0,
  };
}

function correctionWeight(ageSec: number, lockSec: number, releaseSec: number): number {
  if (ageSec < 0) return 0;
  if (ageSec <= lockSec) return 1;
  if (releaseSec <= 0) return 0;
  return THREE.MathUtils.clamp(1 - (ageSec - lockSec) / releaseSec, 0, 1);
}

/**
 * Observes mixer transition discontinuities without writing model transforms.
 * A later controlled driver may consume these bounded suggestions after visual validation.
 */
export class ThreeTransitionStabilizerShadow {
  readonly modelId: string;
  private readonly regions: Record<ThreeTransitionRegion, RegionRuntime>;
  private readonly currentPosition = new THREE.Vector3();
  private active?: ThreeTransitionIdentity & { startedAtSec: number };
  private sampleCount = 0;
  private staleTerminalEventsIgnored = 0;
  private rejectedModelSamples = 0;
  private disposed = false;

  constructor(options: ThreeTransitionStabilizerOptions) {
    this.modelId = options.modelId;
    const fallbackHeight = Math.max(MIN_REFERENCE_LENGTH, options.modelHeight);
    const nodes = options.nodes;
    const torsoLength = firstPositive([
      distance(nodes.hips, nodes.upperChest),
      distance(nodes.hips, nodes.chest),
      distance(nodes.hips, nodes.spine),
    ], fallbackHeight * 0.28);
    this.regions = {
      hips: region(nodes.hips, torsoLength, 0.22, 0.25, 0.20),
      leftHand: region(
        nodes.leftHand,
        armLength(nodes.leftUpperArm, nodes.leftLowerArm, nodes.leftHand, fallbackHeight * 0.30),
        0.45,
        0.15,
        0.25,
      ),
      rightHand: region(
        nodes.rightHand,
        armLength(nodes.rightUpperArm, nodes.rightLowerArm, nodes.rightHand, fallbackHeight * 0.30),
        0.45,
        0.15,
        0.25,
      ),
    };
  }

  beginTransition(identity: ThreeTransitionIdentity, nowSec: number): boolean {
    if (this.disposed || identity.modelId !== this.modelId) return false;
    this.active = { ...identity, startedAtSec: nowSec };
    for (const name of THREE_TRANSITION_REGIONS) {
      const state = this.regions[name];
      state.currentDisplacement = 0;
      state.peakDisplacement = 0;
      state.normalizedDisplacement = 0;
      state.suggestedCorrection.set(0, 0, 0);
      state.correctionWeight = 0;
      state.boundedSamples = 0;
      if (!state.node) continue;
      state.node.updateWorldMatrix(true, false);
      state.node.getWorldPosition(state.target);
    }
    return true;
  }

  endTransition(identity: Pick<ThreeTransitionIdentity, "actionId" | "actionToken">): boolean {
    if (this.disposed || !this.active) return false;
    if (this.active.actionId !== identity.actionId || this.active.actionToken !== identity.actionToken) {
      this.staleTerminalEventsIgnored++;
      return false;
    }
    this.active = undefined;
    this.clearSuggestions();
    return true;
  }

  sample(modelId: string, nowSec: number): boolean {
    if (this.disposed || !this.active) return false;
    if (modelId !== this.modelId || this.active.modelId !== modelId) {
      this.rejectedModelSamples++;
      return false;
    }
    const ageSec = nowSec - this.active.startedAtSec;
    const maxDuration = Math.max(...THREE_TRANSITION_REGIONS.map((name) => {
      const state = this.regions[name];
      return state.lockSec + state.releaseSec;
    }));
    if (ageSec > maxDuration) {
      this.active = undefined;
      this.clearSuggestions();
      return false;
    }

    for (const name of THREE_TRANSITION_REGIONS) {
      const state = this.regions[name];
      if (!state.node) continue;
      state.node.updateWorldMatrix(true, false);
      state.node.getWorldPosition(this.currentPosition);
      state.currentDisplacement = this.currentPosition.distanceTo(state.target);
      state.peakDisplacement = Math.max(state.peakDisplacement, state.currentDisplacement);
      state.normalizedDisplacement = state.currentDisplacement / state.referenceLength;
      state.correctionWeight = correctionWeight(ageSec, state.lockSec, state.releaseSec);
      state.suggestedCorrection.copy(state.target).sub(this.currentPosition).multiplyScalar(state.correctionWeight);
      const maxCorrection = state.referenceLength * state.maxCorrectionFraction;
      if (state.suggestedCorrection.length() > maxCorrection) {
        state.suggestedCorrection.setLength(maxCorrection);
        state.boundedSamples++;
      }
    }
    this.sampleCount++;
    return true;
  }

  diagnostics(): ThreeTransitionStabilizerDiagnostics {
    const diagnostics = {} as Record<ThreeTransitionRegion, ThreeTransitionRegionDiagnostics>;
    for (const name of THREE_TRANSITION_REGIONS) {
      const state = this.regions[name];
      diagnostics[name] = {
        available: Boolean(state.node),
        referenceLength: state.referenceLength,
        maxCorrection: state.referenceLength * state.maxCorrectionFraction,
        currentDisplacement: state.currentDisplacement,
        peakDisplacement: state.peakDisplacement,
        normalizedDisplacement: state.normalizedDisplacement,
        suggestedCorrection: {
          x: state.suggestedCorrection.x,
          y: state.suggestedCorrection.y,
          z: state.suggestedCorrection.z,
        },
        correctionWeight: state.correctionWeight,
        boundedSamples: state.boundedSamples,
      };
    }
    return {
      mode: "shadow",
      modelId: this.modelId,
      ...(this.active ? { active: { ...this.active } } : {}),
      availableRegions: THREE_TRANSITION_REGIONS.filter((name) => Boolean(this.regions[name].node)),
      sampleCount: this.sampleCount,
      staleTerminalEventsIgnored: this.staleTerminalEventsIgnored,
      rejectedModelSamples: this.rejectedModelSamples,
      regions: diagnostics,
      writesApplied: 0,
      disposed: this.disposed,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.active = undefined;
    this.clearSuggestions();
    this.disposed = true;
  }

  private clearSuggestions(): void {
    for (const name of THREE_TRANSITION_REGIONS) {
      const state = this.regions[name];
      state.currentDisplacement = 0;
      state.normalizedDisplacement = 0;
      state.suggestedCorrection.set(0, 0, 0);
      state.correctionWeight = 0;
    }
  }
}
