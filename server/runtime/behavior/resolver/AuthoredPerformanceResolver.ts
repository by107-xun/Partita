import { resolveActionChannelClaims } from "../../../../shared/behavior/ActionChannelClaims";
import type {
  AuthoredPerformanceRequest,
  PerformanceCandidateDiagnostic,
  PerformanceCapabilityTier,
  PerformanceFingerSupport,
  ResolvedPerformance,
  ResolvedPerformanceAsset,
} from "../../../../shared/embodiment/AuthoredPerformance";
import type { MotionAssetFormat } from "../../../../shared/embodiment/AssetCapabilities";
import type { RuntimeAvatarBodyKind } from "../../../../shared/protocol";
import type { ActionRegistry } from "../semantic/ActionRegistry";
import type { ActionProvenance, ActionRegistration } from "../semantic/ActionRegistration";
import { stableHash } from "./ActionResolver";

const TIER_PRIORITY: Readonly<Record<PerformanceCapabilityTier, number>> = Object.freeze({
  native_authored: 5,
  compatible_authored: 4,
  retargeted_derived: 3,
  procedural: 2,
  safe_noop: 1,
});

const PROVENANCE_PRIORITY: Readonly<Record<ActionProvenance, number>> = Object.freeze({
  user_mapped: 4,
  builtin: 3,
  ai_classified: 2,
  procedural: 1,
});

function formatOf(registration: ActionRegistration): MotionAssetFormat | "procedural" {
  if (registration.implementation.kind === "procedural") return "procedural";
  if (registration.implementation.kind === "vrma_clip") return "vrma";
  if (registration.implementation.kind === "fbx_retargeted_clip") return "fbx";
  return registration.controlProfile?.sourceFormat ?? "embedded_animation";
}

function tierOf(registration: ActionRegistration): PerformanceCapabilityTier {
  switch (registration.implementation.kind) {
    case "embedded_clip": return "native_authored";
    case "vrma_clip":
    case "compatible_clip": return "compatible_authored";
    case "fbx_retargeted_clip": return "retargeted_derived";
    case "procedural": return "procedural";
    default: return "safe_noop";
  }
}

function fingerSupport(registration: ActionRegistration): PerformanceFingerSupport {
  const coverage = registration.performance?.fingerCoverage;
  if (!coverage) return "unknown";
  const states = [coverage.left.state, coverage.right.state];
  if (states.includes("partial")) return "partial";
  if (states.includes("unmapped")) return "unmapped";
  if (states.includes("mapped")) return "full";
  return "absent";
}

function compatibility(registration: ActionRegistration, bodyKind: RuntimeAvatarBodyKind): string[] {
  const reasons: string[] = [];
  const tier = tierOf(registration);
  if (tier === "safe_noop") reasons.push("implementation is not an authored-performance backend");
  if (registration.implementation.kind === "vrma_clip" && bodyKind !== "vrm") {
    reasons.push("VRMA requires a VRM target humanoid");
  }
  if (registration.implementation.kind === "fbx_retargeted_clip" && bodyKind !== "vrm") {
    reasons.push("the current FBX derived runtime clip targets VRM humanoids");
  }
  if (registration.implementation.kind !== "procedural"
    && registration.controlProfile?.motionClass !== "authored_performance") {
    reasons.push("asset is not classified as authored_performance");
  }
  if (registration.controlProfile?.touchedRegions.includes("other")
    || registration.controlProfile?.tracks.some((track) => track.regions.includes("other"))) {
    reasons.push("unknown asset tracks remain protected");
  }
  if (!registration.implementation.resource?.trim()) reasons.push("asset reference is missing");
  return reasons;
}

function resolvedAsset(registration: ActionRegistration): ResolvedPerformanceAsset {
  const declaredClaims = { ...(registration.claims ?? {}) };
  return {
    assetRef: registration.implementation.resource!,
    format: formatOf(registration),
    tier: tierOf(registration) as ResolvedPerformanceAsset["tier"],
    ...(registration.controlProfile ? { controlProfile: registration.controlProfile } : {}),
    declaredClaims,
    channels: resolveActionChannelClaims(declaredClaims),
    interruptibility: registration.performance?.interruptibility ?? "higher_priority_only",
    loopMode: registration.loop ? "repeat" : "once",
    releasePolicy: registration.performance?.releasePolicy ?? { mode: "fade_to_latest_baseline", fadeOutMs: 220 },
    fingerSupport: fingerSupport(registration),
  };
}

function compare(left: ActionRegistration, right: ActionRegistration): number {
  return TIER_PRIORITY[tierOf(right)] - TIER_PRIORITY[tierOf(left)]
    || PROVENANCE_PRIORITY[right.provenance] - PROVENANCE_PRIORITY[left.provenance]
    || right.confidence - left.confidence
    || (left.implementation.resource ?? "").localeCompare(right.implementation.resource ?? "");
}

function pickWithVariation(
  candidates: readonly ActionRegistration[],
  variationKey?: string,
): ActionRegistration | undefined {
  const first = candidates[0];
  if (!first || !variationKey || candidates.length < 2) return first;
  const sameRank = candidates.filter((item) =>
    tierOf(item) === tierOf(first)
    && item.provenance === first.provenance
    && Math.abs(item.confidence - first.confidence) < 0.001);
  if (sameRank.length < 2) return first;
  return sameRank[stableHash(variationKey) % sameRank.length];
}

export function resolveAuthoredPerformance(
  registry: ActionRegistry,
  avatarId: string,
  bodyKind: RuntimeAvatarBodyKind,
  request: AuthoredPerformanceRequest,
): ResolvedPerformance {
  const registrations = registry.resolveCandidates(avatarId, request.semanticAction).slice().sort(compare);
  const diagnostics: PerformanceCandidateDiagnostic[] = registrations.map((registration) => {
    const reason = compatibility(registration, bodyKind);
    return {
      assetRef: registration.implementation.resource ?? "missing",
      format: formatOf(registration),
      tier: tierOf(registration),
      available: Boolean(registration.implementation.resource),
      compatible: reason.length === 0,
      reason: reason.length ? reason : ["candidate is compatible with the current body"],
      fingerSupport: fingerSupport(registration),
    };
  });
  const compatible = registrations.filter((registration) => compatibility(registration, bodyKind).length === 0);
  const selected = pickWithVariation(compatible, request.variationKey);
  if (!selected) {
    return {
      status: "noop",
      request: { ...request },
      candidates: diagnostics,
      reason: [registrations.length ? "no compatible authored-performance capability" : "no performance candidates registered"],
    };
  }
  return {
    status: "resolved",
    request: { ...request },
    selected: resolvedAsset(selected),
    ...((compatible.find((item) => item !== selected)) ? { fallback: resolvedAsset(compatible.find((item) => item !== selected)!) } : {}),
    candidates: diagnostics,
    reason: [
      `selected ${tierOf(selected)} capability`,
      "selection is below semantic behavior and above renderer-specific execution",
    ],
  };
}
