import type { PostureRuntimeRequest } from "../../shared/embodiment/PostureRuntime";

export const THREE_BASELINE_BONES = [
  "hips",
  "spine",
  "chest",
  "upperChest",
  "neck",
  "head",
  "leftShoulder",
  "rightShoulder",
  "leftUpperArm",
  "rightUpperArm",
  "leftLowerArm",
  "rightLowerArm",
  "leftHand",
  "rightHand",
] as const;

export type ThreeBaselineBone = (typeof THREE_BASELINE_BONES)[number];

export interface ThreeBaselineBoneDelta {
  x: number;
  y: number;
  z: number;
}

export interface ThreeNaturalBaselineFrame {
  modelId: string;
  intentId?: string;
  stateRevision?: number;
  sampledAtSec: number;
  phaseSec: number;
  energy: number;
  stance: string;
  postureIntensity: number;
  speaking: boolean;
  gestureActive: boolean;
  bones: Partial<Record<ThreeBaselineBone, ThreeBaselineBoneDelta>>;
  rootTranslationProtected: true;
  rootRotationProtected: true;
}

export interface ThreeNaturalBaselineDiagnostics {
  mode: "shadow";
  modelId: string;
  availableBones: ThreeBaselineBone[];
  missingBones: ThreeBaselineBone[];
  tickCount: number;
  lastSampledAtSec?: number;
  rootMotionPolicy: "protected";
  writesApplied: 0;
  requestCount: number;
  staleRequests: number;
  currentPosture: {
    stance: string;
    intensity: number;
    movementEnergy: number;
  };
  continuity: {
    phaseSec: number;
    speakingPreservesPhase: true;
    gesturePreservesPhase: true;
  };
}

export interface ThreeNaturalBaselineOptions {
  modelId: string;
  availableBones: Iterable<ThreeBaselineBone>;
  startedAtSec?: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function zeroDelta(): ThreeBaselineBoneDelta {
  return { x: 0, y: 0, z: 0 };
}

function add(delta: ThreeBaselineBoneDelta | undefined, x = 0, y = 0, z = 0): void {
  if (!delta) return;
  delta.x += x;
  delta.y += y;
  delta.z += z;
}

export const ARM_REST = {
  elbowYaw: 0.22,
  elbowRoll: 0.14,
  wristYaw: 0.10,
  wristRoll: 0.16,
} as const;

export const IDLE_LIFE = {
  breath: 0.030,
  breathShoulder: 0.009,
  sway: 0.024,
  counter: 0.014,
  lag: 0.012,
  armDrift: 0.026,
} as const;

interface PostureShape {
  spinePitch: number;
  chestPitch: number;
  headPitch: number;
  headRoll: number;
  shoulderRoll: number;
}

function targetPostureShape(stance: string, intensity: number): PostureShape {
  const gain = clamp(intensity, 0, 1);
  if (stance === "attentive") return { spinePitch: -0.007 * gain, chestPitch: -0.004 * gain, headPitch: 0.004 * gain, headRoll: 0, shoulderRoll: 0.008 * gain };
  if (stance === "thinking") return { spinePitch: 0.002 * gain, chestPitch: 0.002 * gain, headPitch: 0.008 * gain, headRoll: 0.02 * gain, shoulderRoll: -0.004 * gain };
  if (stance === "engaged") return { spinePitch: -0.009 * gain, chestPitch: -0.006 * gain, headPitch: 0.002 * gain, headRoll: 0, shoulderRoll: 0.012 * gain };
  if (stance === "focused") return { spinePitch: -0.005 * gain, chestPitch: -0.003 * gain, headPitch: 0.006 * gain, headRoll: 0, shoulderRoll: 0.003 * gain };
  return { spinePitch: 0, chestPitch: 0, headPitch: 0, headRoll: 0, shoulderRoll: 0 };
}

function damp(current: number, target: number, alpha: number): number {
  return current + (target - current) * alpha;
}

export class ThreeNaturalBaselineRuntime {
  private readonly available = new Set<ThreeBaselineBone>();
  private readonly frame: ThreeNaturalBaselineFrame;
  private readonly startedAtSec: number;
  private request?: PostureRuntimeRequest;
  private readonly postureShape: PostureShape = targetPostureShape("relaxed", 0.6);
  private requestCount = 0;
  private staleRequests = 0;
  private tickCount = 0;
  private disposed = false;

  constructor(options: ThreeNaturalBaselineOptions) {
    for (const bone of options.availableBones) {
      if (THREE_BASELINE_BONES.includes(bone)) this.available.add(bone);
    }
    this.startedAtSec = options.startedAtSec ?? 0;
    const bones: ThreeNaturalBaselineFrame["bones"] = {};
    for (const bone of this.available) bones[bone] = zeroDelta();
    this.frame = {
      modelId: options.modelId,
      sampledAtSec: this.startedAtSec,
      phaseSec: 0,
      energy: 0.65,
      stance: "relaxed",
      postureIntensity: 0.6,
      speaking: false,
      gestureActive: false,
      bones,
      rootTranslationProtected: true,
      rootRotationProtected: true,
    };
  }

  replace(request: PostureRuntimeRequest): boolean {
    if (this.disposed || request.modelId !== this.frame.modelId) return false;
    if (this.request && (
      request.stateRevision < this.request.stateRevision
      || (request.stateRevision === this.request.stateRevision && request.generatedAt < this.request.generatedAt)
    )) {
      this.staleRequests++;
      return false;
    }
    this.request = { ...request };
    this.requestCount++;
    return true;
  }

  sample(
    nowSec: number,
    input: {
      energy?: number;
      speaking?: boolean;
      gestureActive?: boolean;
      maskedBones?: ReadonlySet<ThreeBaselineBone>;
      restOnly?: boolean;
    } = {},
  ): ThreeNaturalBaselineFrame | undefined {
    if (this.disposed) return undefined;
    const phaseSec = Math.max(0, nowSec - this.startedAtSec);
    const request = input.restOnly ? undefined : this.request;
    const targetEnergy = clamp(request?.movementEnergy ?? input.energy ?? 0.65, 0, 1);
    const deltaSec = this.tickCount ? clamp(nowSec - this.frame.sampledAtSec, 0, 0.1) : 1;
    const alpha = this.tickCount ? 1 - Math.exp(-deltaSec * 5) : 1;
    const energy = damp(this.frame.energy, targetEnergy, alpha);
    const targetShape = targetPostureShape(request?.stance ?? "relaxed", request?.intensity ?? 0.6);
    this.postureShape.spinePitch = damp(this.postureShape.spinePitch, targetShape.spinePitch, alpha);
    this.postureShape.chestPitch = damp(this.postureShape.chestPitch, targetShape.chestPitch, alpha);
    this.postureShape.headPitch = damp(this.postureShape.headPitch, targetShape.headPitch, alpha);
    this.postureShape.headRoll = damp(this.postureShape.headRoll, targetShape.headRoll, alpha);
    this.postureShape.shoulderRoll = damp(this.postureShape.shoulderRoll, targetShape.shoulderRoll, alpha);
    this.frame.sampledAtSec = nowSec;
    this.frame.phaseSec = phaseSec;
    this.frame.energy = energy;
    this.frame.stance = request?.stance ?? "relaxed";
    this.frame.postureIntensity = request?.intensity ?? 0.6;
    if (request) {
      this.frame.intentId = request.intentId;
      this.frame.stateRevision = request.stateRevision;
    }
    this.frame.speaking = input.speaking === true;
    this.frame.gestureActive = input.gestureActive === true;
    this.tickCount++;

    for (const bone of this.available) {
      const delta = this.frame.bones[bone];
      if (!delta) continue;
      delta.x = 0;
      delta.y = 0;
      delta.z = 0;
    }

    add(this.frame.bones.leftShoulder, 0, 0, 0.035);
    add(this.frame.bones.rightShoulder, 0, 0, -0.035);
    add(this.frame.bones.leftUpperArm, 0, 0, 1.12);
    add(this.frame.bones.rightUpperArm, 0, 0, -1.12);
    add(this.frame.bones.leftLowerArm, 0, ARM_REST.elbowYaw, ARM_REST.elbowRoll);
    add(this.frame.bones.rightLowerArm, 0, -ARM_REST.elbowYaw, -ARM_REST.elbowRoll);
    add(this.frame.bones.leftHand, 0, ARM_REST.wristYaw, ARM_REST.wristRoll);
    add(this.frame.bones.rightHand, 0, -ARM_REST.wristYaw, -ARM_REST.wristRoll);
    add(this.frame.bones.spine, 0.012, 0, 0);
    add(this.frame.bones.chest, -0.006, 0, 0);
    add(this.frame.bones.head, -0.012, 0.008, 0.006);
    add(this.frame.bones.leftShoulder, 0, 0, this.postureShape.shoulderRoll);
    add(this.frame.bones.rightShoulder, 0, 0, -this.postureShape.shoulderRoll);
    add(this.frame.bones.spine, this.postureShape.spinePitch, 0, 0);
    add(this.frame.bones.chest, this.postureShape.chestPitch, 0, 0);
    add(this.frame.bones.head, this.postureShape.headPitch, 0, this.postureShape.headRoll);

    const vitality = 0.82 + energy * 0.18;
    const breath = Math.sin(phaseSec * 1.18) * IDLE_LIFE.breath * vitality;
    const breathShoulder = Math.sin(phaseSec * 1.18 - 0.32) * IDLE_LIFE.breathShoulder * vitality;
    add(this.frame.bones.spine, breath * 0.45, 0, 0);
    add(this.frame.bones.chest, breath, 0, 0);
    add(this.frame.bones.upperChest, breath * 0.72, 0, 0);
    add(this.frame.bones.leftShoulder, breathShoulder, 0, 0);
    add(this.frame.bones.rightShoulder, breathShoulder, 0, 0);

    const sway = (Math.sin(phaseSec * 0.37) + Math.sin(phaseSec * 0.19 + 1.1) * 0.45) * IDLE_LIFE.sway * vitality;
    const counter = Math.sin(phaseSec * 0.29 + 0.6) * IDLE_LIFE.counter * vitality;
    const lag = Math.sin(phaseSec * 0.23 - 0.8) * IDLE_LIFE.lag * vitality;
    const armDrift = Math.sin(phaseSec * 0.31 + 0.45) * IDLE_LIFE.armDrift * vitality;
    add(this.frame.bones.hips, 0, counter * 0.35, sway * 0.65);
    add(this.frame.bones.spine, 0, -counter * 0.4, sway);
    add(this.frame.bones.chest, 0, counter * 0.7, sway * 0.55);
    add(this.frame.bones.neck, 0, lag, -sway * 0.28);
    add(this.frame.bones.head, 0, lag * 1.3, -sway * 0.42);
    add(this.frame.bones.leftUpperArm, 0, 0, armDrift);
    add(this.frame.bones.rightUpperArm, 0, 0, -armDrift * 0.85);

    for (const bone of input.maskedBones ?? []) {
      const delta = this.frame.bones[bone];
      if (!delta) continue;
      delta.x = 0;
      delta.y = 0;
      delta.z = 0;
    }

    return this.frame;
  }

  diagnostics(): ThreeNaturalBaselineDiagnostics {
    return {
      mode: "shadow",
      modelId: this.frame.modelId,
      availableBones: THREE_BASELINE_BONES.filter((bone) => this.available.has(bone)),
      missingBones: THREE_BASELINE_BONES.filter((bone) => !this.available.has(bone)),
      tickCount: this.tickCount,
      ...(this.tickCount ? { lastSampledAtSec: this.frame.sampledAtSec } : {}),
      rootMotionPolicy: "protected",
      writesApplied: 0,
      requestCount: this.requestCount,
      staleRequests: this.staleRequests,
      currentPosture: {
        stance: this.frame.stance,
        intensity: this.frame.postureIntensity,
        movementEnergy: this.frame.energy,
      },
      continuity: {
        phaseSec: this.frame.phaseSec,
        speakingPreservesPhase: true,
        gesturePreservesPhase: true,
      },
    };
  }

  dispose(): void {
    this.request = undefined;
    this.disposed = true;
  }
}
