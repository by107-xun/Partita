import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelOwnershipPlan } from "../../behavior/ownership/ChannelOwnershipPolicy";
import { assessParameterOwnership } from "./ParameterOwnershipGuard";

function plan(): ChannelOwnershipPlan {
  return {
    schemaVersion: 1,
    mode: "dark",
    generatedAt: 1_000,
    intentId: "intent-1",
    action: {
      token: "token-1",
      requested: "nod",
      claims: { gaze: "none", expression: "none", posture: "additive", gesture: "exclusive", spatial: "none" },
      claimSource: "declared",
    },
    motionProfile: {
      confidence: "declared",
      affectedChannels: ["gesture", "gaze"],
      protectedChannels: ["gaze", "expression", "spatial", "blink"],
      parameterIds: ["ParamAngleX", "ParamEyeBallX"],
      trackBindings: [],
      reason: [],
    },
    channels: Object.fromEntries(["gaze", "expression", "posture", "gesture", "spatial", "blink"].map((channel) => [
      channel,
      { owner: "action", mode: "exclusive", reason: [] },
    ])) as unknown as ChannelOwnershipPlan["channels"],
  };
}

test("asset parameter writes never grant an undeclared semantic claim", () => {
  const rejected = assessParameterOwnership(plan());
  assert.equal(rejected.safeToExecute, false);
  assert.match(rejected.violations[0] ?? "", /no gaze claim/);

  const masked = assessParameterOwnership(plan(), { maskedChannels: ["gaze"] });
  assert.equal(masked.safeToExecute, true);
  assert.deepEqual(masked.maskedChannels, ["gaze"]);
});

test("unclassified parameter writes require an explicit mask strategy", () => {
  const input = plan();
  input.motionProfile!.affectedChannels = [];
  assert.equal(assessParameterOwnership(input).safeToExecute, false);
  assert.equal(assessParameterOwnership(input, { maskUnknownParameters: true }).safeToExecute, true);
});

test("unscanned motion assets stay blocked until their real tracks are known", () => {
  const input = plan();
  input.motionProfile!.implementationKind = "embedded_clip";
  input.motionProfile!.affectedChannels = [];
  input.motionProfile!.parameterIds = [];
  assert.equal(assessParameterOwnership(input).safeToExecute, false);
  assert.match(assessParameterOwnership(input).violations[0] ?? "", /unscanned/);

  input.motionProfile!.implementationKind = "sprite_state";
  assert.equal(assessParameterOwnership(input).safeToExecute, true);
});
