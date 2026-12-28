import * as THREE from "three";
import {
  resolveActionChannelClaims,
  type ActionChannelClaims,
  type ResolvedActionChannelClaims,
} from "../../shared/behavior/ActionChannelClaims";
import type { AssetBodyRegion, AssetControlProfile } from "../../shared/embodiment/AssetCapabilities";
import { THREE_BASELINE_BONES, type ThreeBaselineBone } from "./ThreeNaturalBaseline";
import {
  assetTrackAllowed,
  assetRegionExclusive,
  baselineBonesForAssetRegions,
} from "./ThreeAssetChannelPolicy";

export interface ThreeAuthoredPerformancePlan {
  modelId: string;
  actionId: string;
  clipName: string;
  profileId: string;
  executable: boolean;
  claims: ResolvedActionChannelClaims;
  allowedRegions: AssetBodyRegion[];
  protectedRegions: AssetBodyRegion[];
  allowedTracks: string[];
  protectedTracks: string[];
  unknownTracks: string[];
  maskedBaselineBones: ThreeBaselineBone[];
  preservedBaselineBones: ThreeBaselineBone[];
  rootMotionProtected: boolean;
  warnings: string[];
}

export interface PreparedThreeAuthoredPerformance {
  plan: ThreeAuthoredPerformancePlan;
  clip?: THREE.AnimationClip;
  missingClipTracks: string[];
}

export interface ThreeAuthoredPerformanceDiagnostics {
  mode: "shadow";
  modelId: string;
  activeActionId?: string;
  activeActionToken?: string;
  activePlan?: ThreeAuthoredPerformancePlan;
  staleReleaseCount: number;
  writesApplied: 0;
}

function unique<T>(values: Iterable<T>): T[] {
  return [...new Set(values)];
}

export function planThreeAuthoredPerformance(input: {
  modelId: string;
  actionId: string;
  profile: AssetControlProfile;
  claims?: ActionChannelClaims;
  availableBaselineBones: Iterable<ThreeBaselineBone>;
}): ThreeAuthoredPerformancePlan {
  const claims = resolveActionChannelClaims(input.claims);
  const available = new Set(input.availableBaselineBones);
  const allowedTracks = input.profile.tracks.filter((track) => assetTrackAllowed(track, claims));
  const protectedTracks = input.profile.tracks.filter((track) => !assetTrackAllowed(track, claims));
  const unknownTracks = input.profile.tracks
    .filter((track) => track.regions.length === 0 || track.regions.includes("other"))
    .map((track) => track.binding);
  const allowedRegions = unique(allowedTracks.flatMap((track) => track.regions));
  const protectedRegions = unique(protectedTracks.flatMap((track) => track.regions));
  const maskedBaselineBones = baselineBonesForAssetRegions(
    allowedRegions.filter((region) => assetRegionExclusive(region, claims)),
    available,
  );
  const masked = new Set(maskedBaselineBones);
  const rootMotionProtected = (input.profile.writes.rootTranslation || input.profile.writes.rootRotation)
    && claims.spatial === "none";
  const warnings: string[] = [];
  if (input.profile.motionClass !== "authored_performance") {
    warnings.push(`asset class ${input.profile.motionClass} is not an authored performance`);
  }
  if (protectedTracks.length) warnings.push("unclaimed asset tracks are protected");
  if (unknownTracks.length) warnings.push("unknown asset tracks are protected");
  if (rootMotionProtected) warnings.push("root motion is protected without a spatial claim");
  if (!allowedTracks.length) warnings.push("no asset tracks remain after channel protection");

  return {
    modelId: input.modelId,
    actionId: input.actionId,
    clipName: input.profile.clipName,
    profileId: input.profile.profileId,
    executable: input.profile.motionClass === "authored_performance"
      && unknownTracks.length === 0
      && allowedTracks.length > 0,
    claims,
    allowedRegions,
    protectedRegions,
    allowedTracks: allowedTracks.map((track) => track.binding),
    protectedTracks: protectedTracks.map((track) => track.binding),
    unknownTracks,
    maskedBaselineBones,
    preservedBaselineBones: THREE_BASELINE_BONES.filter((bone) => available.has(bone) && !masked.has(bone)),
    rootMotionProtected,
    warnings,
  };
}

export function prepareThreeAuthoredPerformanceClip(
  sourceClip: THREE.AnimationClip,
  plan: ThreeAuthoredPerformancePlan,
): PreparedThreeAuthoredPerformance {
  if (!plan.executable) return { plan, missingClipTracks: [] };
  const allowed = new Set(plan.allowedTracks);
  const tracks = sourceClip.tracks.filter((track) => allowed.has(track.name)).map((track) => track.clone());
  const available = new Set(sourceClip.tracks.map((track) => track.name));
  const missingClipTracks = plan.allowedTracks.filter((track) => !available.has(track));
  if (!tracks.length || missingClipTracks.length) return { plan, missingClipTracks };
  return {
    plan,
    clip: new THREE.AnimationClip(sourceClip.name, sourceClip.duration, tracks),
    missingClipTracks,
  };
}

export class ThreeAuthoredPerformanceRuntime {
  private active?: { actionId: string; actionToken: string; plan: ThreeAuthoredPerformancePlan };
  private readonly maskedBones = new Set<ThreeBaselineBone>();
  private staleReleaseCount = 0;
  private disposed = false;

  constructor(
    private readonly modelId: string,
    private readonly availableBaselineBones: readonly ThreeBaselineBone[],
  ) {}

  plan(actionId: string, profile: AssetControlProfile, claims?: ActionChannelClaims): ThreeAuthoredPerformancePlan {
    return planThreeAuthoredPerformance({
      modelId: this.modelId,
      actionId,
      profile,
      claims,
      availableBaselineBones: this.availableBaselineBones,
    });
  }

  activate(plan: ThreeAuthoredPerformancePlan, actionToken: string): boolean {
    if (this.disposed || plan.modelId !== this.modelId || !plan.executable || !actionToken) return false;
    this.active = { actionId: plan.actionId, actionToken, plan };
    this.maskedBones.clear();
    for (const bone of plan.maskedBaselineBones) this.maskedBones.add(bone);
    return true;
  }

  release(actionId: string, actionToken: string): boolean {
    if (!this.active) return false;
    if (this.active.actionId !== actionId || this.active.actionToken !== actionToken) {
      this.staleReleaseCount++;
      return false;
    }
    this.active = undefined;
    this.maskedBones.clear();
    return true;
  }

  baselineMask(): ReadonlySet<ThreeBaselineBone> {
    return this.maskedBones;
  }

  hasActivePerformance(): boolean {
    return this.active !== undefined;
  }

  diagnostics(): ThreeAuthoredPerformanceDiagnostics {
    return {
      mode: "shadow",
      modelId: this.modelId,
      ...(this.active ? {
        activeActionId: this.active.actionId,
        activeActionToken: this.active.actionToken,
        activePlan: this.active.plan,
      } : {}),
      staleReleaseCount: this.staleReleaseCount,
      writesApplied: 0,
    };
  }

  dispose(): void {
    this.active = undefined;
    this.maskedBones.clear();
    this.disposed = true;
  }
}
