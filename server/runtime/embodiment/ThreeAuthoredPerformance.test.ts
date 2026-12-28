import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import type { VRMAnimation } from "@pixiv/three-vrm-animation";
import type { AssetBodyRegion, AssetControlProfile } from "../../../shared/embodiment/AssetCapabilities";
import {
  planThreeAuthoredPerformance,
  prepareThreeAuthoredPerformanceClip,
  ThreeAuthoredPerformanceRuntime,
} from "../../../src/embodiment/ThreeAuthoredPerformance";
import { THREE_BASELINE_BONES, ThreeNaturalBaselineRuntime } from "../../../src/embodiment/ThreeNaturalBaseline";
import { fingerCoverageFromVrma } from "../../../src/embodiment/ExternalVrmaPerformance";

function profile(regions: AssetBodyRegion[], patch: Partial<AssetControlProfile> = {}): AssetControlProfile {
  return {
    schemaVersion: 1,
    profileId: "performance-profile",
    sourceFormat: "vrma",
    clipName: "Celebrate",
    motionClass: "authored_performance",
    durationSec: 2,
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
      rootTranslation: regions.includes("root"),
      rootRotation: regions.includes("root"),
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

test("performance filters unclaimed tracks instead of granting ownership from asset facts", () => {
  const plan = planThreeAuthoredPerformance({
    modelId: "a.vrm",
    actionId: "celebrate-1",
    profile: profile(["arms_hands", "torso", "head_neck", "facial_expression", "root"]),
    claims: { gesture: "exclusive", posture: "additive", gaze: "none", expression: "none", spatial: "none" },
    availableBaselineBones: THREE_BASELINE_BONES,
  });

  assert.equal(plan.executable, true);
  assert.deepEqual(plan.allowedTracks, ["arms_hands.quaternion", "torso.quaternion"]);
  assert.deepEqual(plan.protectedTracks, ["head_neck.quaternion", "facial_expression.quaternion", "root.quaternion"]);
  assert.equal(plan.rootMotionProtected, true);
  assert.ok(plan.preservedBaselineBones.includes("chest"));
  assert.ok(plan.maskedBaselineBones.includes("leftUpperArm"));
  assert.ok(plan.preservedBaselineBones.includes("head"));
});

test("unknown tracks fail closed and cannot become arbitrary body ownership", () => {
  const plan = planThreeAuthoredPerformance({
    modelId: "a.vrm",
    actionId: "unknown",
    profile: profile(["arms_hands", "other"]),
    claims: { gesture: "exclusive" },
    availableBaselineBones: THREE_BASELINE_BONES,
  });

  assert.equal(plan.executable, false);
  assert.deepEqual(plan.unknownTracks, ["other.quaternion"]);
  assert.ok(plan.warnings.includes("unknown asset tracks are protected"));
});

test("prepared performance clip contains only tracks authorized by the plan", () => {
  const source = new THREE.AnimationClip("Celebrate", 2, [
    new THREE.QuaternionKeyframeTrack("arms_hands.quaternion", [0, 2], [0, 0, 0, 1, 0, 0.2, 0, 0.98]),
    new THREE.QuaternionKeyframeTrack("head_neck.quaternion", [0, 2], [0, 0, 0, 1, 0.1, 0, 0, 0.99]),
  ]);
  const plan = planThreeAuthoredPerformance({
    modelId: "a.vrm",
    actionId: "filtered",
    profile: profile(["arms_hands", "head_neck"]),
    claims: { gesture: "exclusive", gaze: "none", posture: "none" },
    availableBaselineBones: THREE_BASELINE_BONES,
  });
  const prepared = prepareThreeAuthoredPerformanceClip(source, plan);

  assert.deepEqual(prepared.missingClipTracks, []);
  assert.deepEqual(prepared.clip?.tracks.map((track) => track.name), ["arms_hands.quaternion"]);
  assert.notEqual(prepared.clip?.tracks[0], source.tracks[0]);
});

test("performance release preserves the latest natural baseline phase", () => {
  const runtime = new ThreeAuthoredPerformanceRuntime("a.vrm", THREE_BASELINE_BONES);
  const baseline = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: THREE_BASELINE_BONES });
  const plan = runtime.plan("performance-1", profile(["arms_hands", "torso"]), {
    gesture: "exclusive",
    posture: "exclusive",
  });
  assert.equal(runtime.activate(plan, "token:performance-1"), true);
  baseline.sample(2, { gestureActive: true, maskedBones: runtime.baselineMask() });
  assert.equal(runtime.release("performance-1", "token:performance-1"), true);
  const restored = baseline.sample(3, { gestureActive: false, maskedBones: runtime.baselineMask() });

  assert.equal(restored?.phaseSec, 3);
  assert.notEqual(restored?.bones.chest?.x, 0);
});

test("additive torso performance keeps breathing alive while exclusive arms yield", () => {
  const runtime = new ThreeAuthoredPerformanceRuntime("a.vrm", THREE_BASELINE_BONES);
  const baseline = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: THREE_BASELINE_BONES });
  const plan = runtime.plan("performance-additive", profile(["arms_hands", "torso"]), {
    gesture: "exclusive",
    posture: "additive",
  });
  runtime.activate(plan, "token:additive");
  const frame = baseline.sample(2, { gestureActive: true, maskedBones: runtime.baselineMask() });

  assert.notEqual(frame?.bones.chest?.x, 0);
  assert.equal(frame?.bones.leftUpperArm?.z, 0);
  assert.equal(frame?.phaseSec, 2);
});

test("stale terminal identity cannot release a newer performance", () => {
  const runtime = new ThreeAuthoredPerformanceRuntime("a.vrm", THREE_BASELINE_BONES);
  const plan = runtime.plan("performance-b", profile(["arms_hands"]), { gesture: "exclusive", posture: "none" });
  runtime.activate(plan, "token:b");

  assert.equal(runtime.release("performance-a", "token:a"), false);
  assert.equal(runtime.release("performance-b", "token:a"), false);
  assert.equal(runtime.hasActivePerformance(), true);
  assert.equal(runtime.diagnostics().staleReleaseCount, 2);
  assert.equal(runtime.release("performance-b", "token:b"), true);
});

test("ordinary gestures are not silently promoted to authored performances", () => {
  const plan = planThreeAuthoredPerformance({
    modelId: "a.vrm",
    actionId: "wave",
    profile: profile(["arms_hands"], { motionClass: "gesture" }),
    claims: { gesture: "exclusive", posture: "none" },
    availableBaselineBones: THREE_BASELINE_BONES,
  });
  assert.equal(plan.executable, false);
});

test("VRMA finger coverage compares source semantics with the target mapping and remains partial", () => {
  const track = (name: string) => new THREE.QuaternionKeyframeTrack(name, [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]);
  const animation = {
    humanoidTracks: {
      translation: new Map(),
      rotation: new Map([
        ["leftIndexProximal", track("source-left-index")],
        ["leftIndexIntermediate", track("source-left-index-middle")],
      ]),
    },
  } as unknown as VRMAnimation;
  const nodes = new Map<string, THREE.Object3D>([
    ["leftIndexProximal", Object.assign(new THREE.Object3D(), { name: "Normalized_LeftIndex1" })],
  ]);
  const vrm = {
    humanoid: { getNormalizedBoneNode: (bone: string) => nodes.get(bone) ?? null },
  } as unknown as VRM;
  const clip = new THREE.AnimationClip("PartialFingerPerformance", 1, [track("Normalized_LeftIndex1.quaternion")]);

  const coverage = fingerCoverageFromVrma(animation, clip, vrm);
  assert.equal(coverage.left.state, "partial");
  assert.equal(coverage.left.authoredTracks, 2);
  assert.equal(coverage.left.mappedTracks, 1);
  assert.equal(coverage.right.state, "absent");
});
