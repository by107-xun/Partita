import type { RetargetPlan } from "./AssetCapabilities";

export const MOTION_RETARGET_VERSION = "partita-humanoid-retarget-v2";

export interface RetargetCacheKeyInput {
  sourceSha256: string;
  sourceClipName: string;
  targetHumanoidSignature: string;
  retargetVersion?: string;
  trackPolicySignature: string;
}

export function retargetCacheKeyMaterial(input: RetargetCacheKeyInput): string {
  return [
    input.sourceSha256.trim().toLowerCase(),
    input.sourceClipName,
    input.targetHumanoidSignature,
    input.retargetVersion ?? MOTION_RETARGET_VERSION,
    input.trackPolicySignature,
  ].join("\u0000");
}

export function isRetargetPlanExecutable(plan: RetargetPlan): boolean {
  return plan.executable && plan.confidence !== "low" && plan.coverage.mappedTracks > 0;
}
