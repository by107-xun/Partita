import type { AssetBodyRegion, AssetControlProfile } from "../../shared/embodiment/AssetCapabilities";
import {
  resolveActionChannelClaims,
  type ActionChannelClaims,
  type ResolvedActionChannelClaims,
} from "../../shared/behavior/ActionChannelClaims";
import { THREE_BASELINE_BONES, type ThreeBaselineBone } from "./ThreeNaturalBaseline";
import {
  assetRegionAllowed,
  assetRegionExclusive,
  assetTrackAllowed,
  baselineBonesForAssetRegions,
} from "./ThreeAssetChannelPolicy";

export interface ThreeGestureCompositionPlan {
  modelId: string;
  actionId: string;
  clipName: string;
  profileId: string;
  motionClass: AssetControlProfile["motionClass"];
  executable: boolean;
  claims: ResolvedActionChannelClaims;
  allowedRegions: AssetBodyRegion[];
  blockedRegions: AssetBodyRegion[];
  blockedTracks: string[];
  maskedBaselineBones: ThreeBaselineBone[];
  preservedBaselineBones: ThreeBaselineBone[];
  rootMotionProtected: true;
  warnings: string[];
}

export interface ThreeGestureCompositionDiagnostics {
  mode: "shadow";
  modelId: string;
  activeActionId?: string;
  activePlan?: ThreeGestureCompositionPlan;
  staleReleaseCount: number;
  writesApplied: 0;
}

function unique<T>(values: Iterable<T>): T[] {
  return [...new Set(values)];
}

export function planThreeGestureComposition(input: {
  modelId: string;
  actionId: string;
  profile: AssetControlProfile;
  claims?: ActionChannelClaims;
  availableBaselineBones: Iterable<ThreeBaselineBone>;
}): ThreeGestureCompositionPlan {
  const claims = resolveActionChannelClaims(input.claims);
  const available = new Set(input.availableBaselineBones);
  const touchedRegions = unique(input.profile.touchedRegions);
  const allowedRegions = touchedRegions.filter((region) => assetRegionAllowed(region, claims));
  const blockedRegions = touchedRegions.filter((region) => !assetRegionAllowed(region, claims));
  const blockedTracks = input.profile.tracks
    .filter((track) => !assetTrackAllowed(track, claims))
    .map((track) => track.binding);
  const normalizedGestureDelta = input.profile.normalization?.trackBindingsNormalized === true
    && input.profile.normalization.skeletonNamespace === "vrm_humanoid";
  const composesWithPostureBaseline = normalizedGestureDelta && claims.posture === "additive";
  const maskedBaselineBones = composesWithPostureBaseline
    ? []
    : baselineBonesForAssetRegions(
        allowedRegions.filter((region) => assetRegionExclusive(region, claims)),
        available,
      );
  const masked = new Set(maskedBaselineBones);
  const rootMotionBlocked = input.profile.writes.rootTranslation || input.profile.writes.rootRotation;
  const warnings: string[] = [];
  if (claims.gesture === "none") warnings.push("gesture channel is not claimed");
  if (blockedTracks.length) warnings.push("asset touches tracks outside its granted channels");
  if (rootMotionBlocked && claims.spatial === "none") warnings.push("root motion is protected without a spatial claim");
  if (input.profile.motionClass !== "gesture") warnings.push(`asset class ${input.profile.motionClass} is not a gesture`);
  if (composesWithPostureBaseline) warnings.push("normalized gesture delta preserves the additive posture baseline");
  const executable = claims.gesture !== "none"
    && input.profile.motionClass === "gesture"
    && blockedTracks.length === 0
    && !(rootMotionBlocked && claims.spatial === "none");

  return {
    modelId: input.modelId,
    actionId: input.actionId,
    clipName: input.profile.clipName,
    profileId: input.profile.profileId,
    motionClass: input.profile.motionClass,
    executable,
    claims,
    allowedRegions,
    blockedRegions,
    blockedTracks,
    maskedBaselineBones,
    preservedBaselineBones: THREE_BASELINE_BONES.filter((bone) => available.has(bone) && !masked.has(bone)),
    rootMotionProtected: true,
    warnings,
  };
}

export class ThreeGestureCompositionRuntime {
  private activePlan?: ThreeGestureCompositionPlan;
  private readonly maskedBones = new Set<ThreeBaselineBone>();
  private staleReleaseCount = 0;
  private disposed = false;

  constructor(
    private readonly modelId: string,
    private readonly availableBaselineBones: readonly ThreeBaselineBone[],
  ) {}

  plan(actionId: string, profile: AssetControlProfile, claims?: ActionChannelClaims): ThreeGestureCompositionPlan {
    return planThreeGestureComposition({
      modelId: this.modelId,
      actionId,
      profile,
      claims,
      availableBaselineBones: this.availableBaselineBones,
    });
  }

  activate(plan: ThreeGestureCompositionPlan): boolean {
    if (this.disposed || plan.modelId !== this.modelId || !plan.executable) return false;
    this.activePlan = plan;
    this.maskedBones.clear();
    for (const bone of plan.maskedBaselineBones) this.maskedBones.add(bone);
    return true;
  }

  release(actionId: string): boolean {
    if (!this.activePlan) return false;
    if (this.activePlan.actionId !== actionId) {
      this.staleReleaseCount++;
      return false;
    }
    this.activePlan = undefined;
    this.maskedBones.clear();
    return true;
  }

  baselineMask(): ReadonlySet<ThreeBaselineBone> {
    return this.maskedBones;
  }

  hasActiveGesture(): boolean {
    return this.activePlan !== undefined;
  }

  diagnostics(): ThreeGestureCompositionDiagnostics {
    return {
      mode: "shadow",
      modelId: this.modelId,
      ...(this.activePlan ? { activeActionId: this.activePlan.actionId, activePlan: this.activePlan } : {}),
      staleReleaseCount: this.staleReleaseCount,
      writesApplied: 0,
    };
  }

  dispose(): void {
    this.activePlan = undefined;
    this.maskedBones.clear();
    this.disposed = true;
  }
}
