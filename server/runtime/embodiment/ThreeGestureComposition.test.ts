import assert from "node:assert/strict";
import { test } from "node:test";
import type { AssetControlProfile, AssetBodyRegion } from "../../../shared/embodiment/AssetCapabilities";
import {
  ThreeGestureCompositionRuntime,
  planThreeGestureComposition,
} from "../../../src/embodiment/ThreeGestureComposition";
import { THREE_BASELINE_BONES, ThreeNaturalBaselineRuntime } from "../../../src/embodiment/ThreeNaturalBaseline";

function profile(regions: AssetBodyRegion[], patch: Partial<AssetControlProfile> = {}): AssetControlProfile {
  return {
    schemaVersion: 1,
    profileId: "wave-profile",
    sourceFormat: "fbx",
    clipName: "Wave",
    motionClass: "gesture",
    durationSec: 1.2,
    tracks: regions.map((region) => ({
      binding: `${region}.quaternion`,
      targetName: region,
      property: "quaternion",
      valueType: "quaternion",
      keyframeCount: 2,
      endpointDelta: 0.2,
      regions: [region],
    })),
    touchedBones: regions,
    touchedRegions: regions,
    writes: {
      rootTranslation: false,
      rootRotation: false,
      hips: regions.includes("hips"),
      torso: regions.includes("torso"),
      headNeck: regions.includes("head_neck"),
      armsHands: regions.includes("arms_hands"),
      legs: regions.includes("legs"),
      facialMorphExpression: regions.includes("facial_expression"),
    },
    loop: { likelyLooping: false, confidence: "low", reason: "fixture" },
    normalization: {
      skeletonNamespace: "vrm_humanoid",
      sourceUpAxis: "y",
      rootMotionPolicy: "preserve",
      trackBindingsNormalized: true,
    },
    scan: { scanner: "fixture", scannerVersion: "1", scannedAt: "2026-08-14T00:00:00.000Z" },
    ...patch,
  };
}

test("arms-only gesture masks arm baseline while breathing and head remain composed", () => {
  const plan = planThreeGestureComposition({
    modelId: "a.vrm",
    actionId: "wave-1",
    profile: profile(["arms_hands"]),
    claims: { gesture: "exclusive", posture: "none" },
    availableBaselineBones: THREE_BASELINE_BONES,
  });

  assert.equal(plan.executable, true);
  assert.deepEqual(plan.maskedBaselineBones, ["leftShoulder", "rightShoulder", "leftUpperArm", "rightUpperArm"]);
  assert.ok(plan.preservedBaselineBones.includes("chest"));
  assert.ok(plan.preservedBaselineBones.includes("head"));

  const baseline = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: THREE_BASELINE_BONES });
  const frame = baseline.sample(2, { gestureActive: true, maskedBones: new Set(plan.maskedBaselineBones) });
  assert.equal(frame?.bones.leftUpperArm?.z, 0);
  assert.notEqual(frame?.bones.chest?.x, 0);
});

test("normalized gesture deltas preserve an explicitly additive posture baseline", () => {
  const plan = planThreeGestureComposition({
    modelId: "a.vrm",
    actionId: "wave-additive",
    profile: profile(["arms_hands"]),
    claims: { gesture: "exclusive", posture: "additive" },
    availableBaselineBones: THREE_BASELINE_BONES,
  });

  assert.equal(plan.executable, true);
  assert.deepEqual(plan.maskedBaselineBones, []);
  assert.ok(plan.preservedBaselineBones.includes("leftUpperArm"));
  assert.ok(plan.warnings.includes("normalized gesture delta preserves the additive posture baseline"));

  const baseline = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: THREE_BASELINE_BONES });
  const frame = baseline.sample(2, { gestureActive: true, maskedBones: new Set(plan.maskedBaselineBones) });
  assert.ok((frame?.bones.leftUpperArm?.z ?? 0) > 1);
  assert.ok((frame?.bones.rightUpperArm?.z ?? 0) < -1);
});

test("asset facts never grant gaze, expression, or spatial ownership", () => {
  const unsafe = profile(["arms_hands", "head_neck", "facial_expression", "root"], {
    writes: {
      rootTranslation: true,
      rootRotation: true,
      hips: false,
      torso: false,
      headNeck: true,
      armsHands: true,
      legs: false,
      facialMorphExpression: true,
    },
  });
  const plan = planThreeGestureComposition({
    modelId: "a.vrm",
    actionId: "unsafe",
    profile: unsafe,
    claims: { gesture: "exclusive" },
    availableBaselineBones: THREE_BASELINE_BONES,
  });

  assert.equal(plan.executable, false);
  assert.deepEqual(plan.allowedRegions, ["arms_hands"]);
  assert.deepEqual(plan.blockedRegions, ["head_neck", "facial_expression", "root"]);
  assert.ok(plan.blockedTracks.includes("root.quaternion"));
  assert.ok(plan.warnings.includes("root motion is protected without a spatial claim"));
});

test("non-gesture assets are not silently treated as ordinary gestures", () => {
  const plan = planThreeGestureComposition({
    modelId: "a.vrm",
    actionId: "dance",
    profile: profile(["arms_hands"], { motionClass: "authored_performance" }),
    claims: { gesture: "exclusive" },
    availableBaselineBones: THREE_BASELINE_BONES,
  });

  assert.equal(plan.executable, false);
  assert.ok(plan.warnings.some((warning) => warning.includes("not a gesture")));
});

test("gesture release removes only its mask and keeps the latest baseline phase", () => {
  const composition = new ThreeGestureCompositionRuntime("a.vrm", THREE_BASELINE_BONES);
  const baseline = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: THREE_BASELINE_BONES });
  const plan = composition.plan("wave-1", profile(["arms_hands"]), { gesture: "exclusive", posture: "none" });
  assert.equal(composition.activate(plan), true);
  baseline.sample(2, { gestureActive: true, maskedBones: composition.baselineMask() });
  assert.equal(composition.release("wave-1"), true);
  const restored = baseline.sample(3, { gestureActive: false, maskedBones: composition.baselineMask() });

  assert.equal(restored?.phaseSec, 3);
  assert.notEqual(restored?.bones.leftUpperArm?.z, 0);
});

test("stale terminal events and model disposal cannot release a newer gesture", () => {
  const composition = new ThreeGestureCompositionRuntime("a.vrm", THREE_BASELINE_BONES);
  const wave = composition.plan("wave-2", profile(["arms_hands"]), { gesture: "exclusive", posture: "none" });
  composition.activate(wave);

  assert.equal(composition.release("wave-1"), false);
  assert.equal(composition.hasActiveGesture(), true);
  assert.equal(composition.diagnostics().staleReleaseCount, 1);
  composition.dispose();
  assert.equal(composition.hasActiveGesture(), false);
  assert.equal(composition.activate(wave), false);
});

test("unknown track regions fail closed instead of masking arbitrary bones", () => {
  const plan = planThreeGestureComposition({
    modelId: "partial.vrm",
    actionId: "custom",
    profile: profile(["other"]),
    claims: { gesture: "exclusive" },
    availableBaselineBones: ["spine", "head"],
  });

  assert.equal(plan.executable, false);
  assert.deepEqual(plan.maskedBaselineBones, []);
  assert.deepEqual(plan.preservedBaselineBones, ["spine", "head"]);
});
