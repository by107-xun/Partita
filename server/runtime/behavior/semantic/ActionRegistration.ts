import type { RuntimeAvatarBodyKind } from "../../../../shared/protocol";
import type { ActionChannelClaims } from "../../../../shared/behavior/ActionChannelClaims";
import type { IdleClass } from "../../../../shared/behavior/IdleBehavior";
import type { SemanticAction } from "../../../../shared/behavior/SemanticAction";
import type { AssetControlProfile } from "../../../../shared/embodiment/AssetCapabilities";
import type { FingerCoverageDiagnostics } from "../../../../shared/embodiment/AssetCapabilities";
import type { PerformanceInterruptibility } from "../../../../shared/embodiment/AuthoredPerformance";
import type { ReleasePolicy } from "../../../../shared/embodiment/BodyComposition";

export type ActionImplementationKind =
  | "embedded_clip"
  | "vrma_clip"
  | "fbx_retargeted_clip"
  | "compatible_clip"
  | "mmd_motion"
  | "live2d_motion"
  | "live2d_expression"
  | "vrm_expression"
  | "sprite_state"
  | "procedural";

export type ActionProvenance = "builtin" | "ai_classified" | "user_mapped" | "procedural";

export interface ActionRegistration {
  avatarId: string;
  avatarKind: RuntimeAvatarBodyKind;
  semantic: SemanticAction;
  implementation: {
    kind: ActionImplementationKind;
    resource?: string;
  };
  loop: boolean;
  idleClass?: IdleClass;
  controlProfile?: AssetControlProfile;
  claims?: ActionChannelClaims;
  performance?: {
    interruptibility?: PerformanceInterruptibility;
    releasePolicy?: ReleasePolicy;
    fingerCoverage?: FingerCoverageDiagnostics;
  };
  fallback?: SemanticAction;
  confidence: number;
  provenance: ActionProvenance;
}

export function actionRegistrationKey(registration: ActionRegistration): string {
  return [
    registration.avatarId,
    registration.semantic,
    registration.implementation.kind,
    registration.implementation.resource ?? "",
    registration.controlProfile?.profileId ?? "",
    registration.provenance,
  ].join("\u0000");
}
