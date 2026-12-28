import type { ActionClaimChannel, ResolvedActionChannelClaims } from "../../shared/behavior/ActionChannelClaims";
import type { AssetBodyRegion, AssetTrackProfile } from "../../shared/embodiment/AssetCapabilities";
import { THREE_BASELINE_BONES, type ThreeBaselineBone } from "./ThreeNaturalBaseline";

const REGION_CHANNEL: Readonly<Partial<Record<AssetBodyRegion, ActionClaimChannel>>> = Object.freeze({
  root: "spatial",
  hips: "posture",
  torso: "posture",
  head_neck: "gaze",
  arms_hands: "gesture",
  legs: "posture",
  facial_expression: "expression",
});

const REGION_BASELINE_BONES: Readonly<Partial<Record<AssetBodyRegion, readonly ThreeBaselineBone[]>>> = Object.freeze({
  hips: ["hips"],
  torso: ["spine", "chest", "upperChest"],
  head_neck: ["neck", "head"],
  arms_hands: ["leftShoulder", "rightShoulder", "leftUpperArm", "rightUpperArm"],
});

export function channelForAssetRegion(region: AssetBodyRegion): ActionClaimChannel | undefined {
  return REGION_CHANNEL[region];
}

export function assetRegionAllowed(region: AssetBodyRegion, claims: ResolvedActionChannelClaims): boolean {
  const channel = channelForAssetRegion(region);
  return channel !== undefined && claims[channel] !== "none";
}

export function assetRegionExclusive(region: AssetBodyRegion, claims: ResolvedActionChannelClaims): boolean {
  const channel = channelForAssetRegion(region);
  return channel !== undefined && claims[channel] === "exclusive";
}

export function assetTrackAllowed(track: AssetTrackProfile, claims: ResolvedActionChannelClaims): boolean {
  return track.regions.length > 0 && track.regions.every((region) => assetRegionAllowed(region, claims));
}

export function baselineBonesForAssetRegions(
  regions: Iterable<AssetBodyRegion>,
  availableBones: Iterable<ThreeBaselineBone>,
): ThreeBaselineBone[] {
  const available = new Set(availableBones);
  const masked = new Set<ThreeBaselineBone>();
  for (const region of regions) {
    for (const bone of REGION_BASELINE_BONES[region] ?? []) {
      if (available.has(bone)) masked.add(bone);
    }
  }
  return THREE_BASELINE_BONES.filter((bone) => masked.has(bone));
}
