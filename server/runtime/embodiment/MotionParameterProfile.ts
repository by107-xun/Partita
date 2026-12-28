import {
  ACTION_CLAIM_CHANNELS,
  resolveActionChannelClaims,
  type ActionClaimChannel,
} from "../../../shared/behavior/ActionChannelClaims";
import type { ActionImplementationKind, ActionRegistration } from "../behavior/semantic/ActionRegistration";
import type { IdleClass } from "../../../shared/behavior/IdleBehavior";

export type MotionParameterChannel = ActionClaimChannel | "blink";
export type MotionParameterProfileConfidence = "declared" | "inferred" | "unknown";

export interface MotionParameterProfile {
  implementationKind?: ActionImplementationKind;
  resourceName?: string;
  idleClass?: IdleClass;
  confidence: MotionParameterProfileConfidence;
  affectedChannels: MotionParameterChannel[];
  protectedChannels: MotionParameterChannel[];
  parameterIds: string[];
  trackBindings: string[];
  reason: string[];
}

function inferredConfidence(registration: ActionRegistration | undefined): MotionParameterProfileConfidence {
  if (!registration) return "unknown";
  if (registration.claims) return "declared";
  if (
    registration.implementation.kind === "live2d_expression"
    || registration.implementation.kind === "vrm_expression"
    || registration.implementation.kind === "procedural"
  ) return "inferred";
  return "unknown";
}

export function buildMotionParameterProfile(
  registration?: ActionRegistration,
): MotionParameterProfile {
  const claims = resolveActionChannelClaims(registration?.claims);
  const controlProfile = registration?.controlProfile;
  const affected = new Set<MotionParameterChannel>();
  if (controlProfile?.writes.facialMorphExpression) affected.add("expression");
  if (controlProfile?.writes.headNeck) { affected.add("posture"); affected.add("gaze"); }
  if (controlProfile?.writes.torso || controlProfile?.writes.hips) affected.add("posture");
  if (controlProfile?.writes.armsHands) affected.add("gesture");
  if (controlProfile?.writes.legs || controlProfile?.writes.rootTranslation || controlProfile?.writes.rootRotation) affected.add("spatial");
  const affectedChannels = [...affected];
  const protectedChannels: MotionParameterChannel[] = [
    ...ACTION_CLAIM_CHANNELS.filter((channel) => claims[channel] === "none"),
    "blink",
  ];
  const confidence = controlProfile ? "declared" : inferredConfidence(registration);
  return {
    ...(registration ? { implementationKind: registration.implementation.kind } : {}),
    ...(registration?.implementation.resource
      ? { resourceName: registration.implementation.resource }
      : {}),
    ...(registration?.idleClass ? { idleClass: registration.idleClass } : {}),
    confidence,
    affectedChannels,
    protectedChannels,
    parameterIds: controlProfile?.touchedBones ?? [],
    trackBindings: controlProfile?.tracks.map((track) => track.binding) ?? [],
    reason: controlProfile
      ? ["asset control profile records observed track writes", "action claims remain a separate permission boundary", "blink remains adapter-owned"]
      : registration?.claims
      ? ["action registration declares permissions, not observed parameter writes", "blink remains adapter-owned"]
      : registration
        ? ["legacy action uses conservative channel claims", "motion parameters or tracks have not been scanned", "blink remains adapter-owned"]
        : ["unresolved or procedural fallback uses conservative channel claims", "blink remains adapter-owned"],
  };
}
