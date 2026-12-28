import type { ActionChannelClaims, ResolvedActionChannelClaims } from "../behavior/ActionChannelClaims";
import type { SemanticAction } from "../behavior/SemanticAction";
import type { ReleasePolicy } from "./BodyComposition";
import type { AssetControlProfile, MotionAssetFormat } from "./AssetCapabilities";

export interface AuthoredPerformanceRequest {
  semanticAction: SemanticAction;
  intensity?: number;
  target?: string;
  durationHintMs?: number;
  variationKey?: string;
}

export type PerformanceCapabilityTier =
  | "native_authored"
  | "compatible_authored"
  | "retargeted_derived"
  | "procedural"
  | "safe_noop";

export type PerformanceInterruptibility = "interruptible" | "higher_priority_only" | "protected";
export type PerformanceLoopMode = "once" | "repeat";
export type PerformanceFingerSupport = "full" | "partial" | "unmapped" | "absent" | "unknown";

export interface PerformanceCandidateDiagnostic {
  assetRef: string;
  format: MotionAssetFormat | "procedural";
  tier: PerformanceCapabilityTier;
  available: boolean;
  compatible: boolean;
  reason: string[];
  fingerSupport: PerformanceFingerSupport;
}

export interface ResolvedPerformanceAsset {
  assetRef: string;
  format: MotionAssetFormat | "procedural";
  tier: Exclude<PerformanceCapabilityTier, "safe_noop">;
  controlProfile?: AssetControlProfile;
  declaredClaims: ActionChannelClaims;
  channels: ResolvedActionChannelClaims;
  interruptibility: PerformanceInterruptibility;
  loopMode: PerformanceLoopMode;
  releasePolicy: ReleasePolicy;
  fingerSupport: PerformanceFingerSupport;
}

export interface ResolvedPerformance {
  status: "resolved" | "noop";
  request: AuthoredPerformanceRequest;
  selected?: ResolvedPerformanceAsset;
  fallback?: ResolvedPerformanceAsset;
  candidates: PerformanceCandidateDiagnostic[];
  reason: string[];
}
