import type { ActionClaimChannel } from "../../../../shared/behavior/ActionChannelClaims";
import type { ChannelOwnershipPlan } from "../../behavior/ownership/ChannelOwnershipPolicy";

export interface ParameterOwnershipDecision {
  safeToExecute: boolean;
  maskedChannels: string[];
  violations: string[];
  reason: string[];
}

export function assessParameterOwnership(
  plan: ChannelOwnershipPlan,
  options: { maskedChannels?: readonly string[]; maskUnknownParameters?: boolean } = {},
): ParameterOwnershipDecision {
  const profile = plan.motionProfile;
  const action = plan.action;
  if (!profile || !action) {
    return { safeToExecute: true, maskedChannels: [], violations: [], reason: ["no motion parameter writer is active"] };
  }

  const masked = new Set(options.maskedChannels ?? []);
  const maskedChannels: string[] = [];
  const violations: string[] = [];
  for (const channel of profile.affectedChannels) {
    if (channel === "blink") {
      if (masked.has(channel)) maskedChannels.push(channel);
      else violations.push("motion writes adapter-owned blink without a mask");
      continue;
    }
    const claim = action.claims[channel as ActionClaimChannel];
    if (claim !== "none") continue;
    if (masked.has(channel)) maskedChannels.push(channel);
    else violations.push(`motion writes ${channel} but the action has no ${channel} claim`);
  }
  const unclassifiedWrites = profile.parameterIds.length > 0
    && profile.affectedChannels.length === 0;
  if (unclassifiedWrites && !options.maskUnknownParameters) {
    violations.push("motion parameter writes are unclassified and cannot be granted ownership implicitly");
  }
  const scanRequired = profile.implementationKind === "embedded_clip"
    || profile.implementationKind === "live2d_motion"
    || profile.implementationKind === "live2d_expression";
  if (scanRequired && profile.parameterIds.length === 0 && profile.trackBindings.length === 0) {
    violations.push("motion parameter profile is unscanned; active takeover is blocked");
  }
  return {
    safeToExecute: violations.length === 0,
    maskedChannels,
    violations,
    reason: violations.length
      ? ["parameter ownership rejected", ...violations]
      : maskedChannels.length
        ? ["unclaimed parameter channels are masked", ...maskedChannels]
        : ["every detected motion parameter channel has an explicit claim"],
  };
}
