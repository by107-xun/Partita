export const ACTION_CLAIM_CHANNELS = [
  "gaze",
  "expression",
  "posture",
  "gesture",
  "spatial",
] as const;

export type ActionClaimChannel = (typeof ACTION_CLAIM_CHANNELS)[number];
export type ActionChannelClaim = "none" | "additive" | "exclusive";

export type ActionChannelClaims = Partial<Record<ActionClaimChannel, ActionChannelClaim>>;
export type ResolvedActionChannelClaims = Record<ActionClaimChannel, ActionChannelClaim>;

export const CONSERVATIVE_LEGACY_ACTION_CLAIMS: Readonly<ResolvedActionChannelClaims> = Object.freeze({
  gaze: "none",
  expression: "none",
  posture: "additive",
  gesture: "exclusive",
  spatial: "none",
});

export const EXPRESSION_ACTION_CLAIMS: Readonly<ResolvedActionChannelClaims> = Object.freeze({
  gaze: "none",
  expression: "exclusive",
  posture: "none",
  gesture: "none",
  spatial: "none",
});

export function resolveActionChannelClaims(
  claims?: ActionChannelClaims,
): ResolvedActionChannelClaims {
  const resolved = { ...CONSERVATIVE_LEGACY_ACTION_CLAIMS };
  for (const channel of ACTION_CLAIM_CHANNELS) {
    const claim = claims?.[channel];
    if (claim === "none" || claim === "additive" || claim === "exclusive") {
      resolved[channel] = claim;
    }
  }
  return resolved;
}
