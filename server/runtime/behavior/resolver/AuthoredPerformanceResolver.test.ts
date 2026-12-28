import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionChannelClaims } from "../../../../shared/behavior/ActionChannelClaims";
import type { AssetControlProfile } from "../../../../shared/embodiment/AssetCapabilities";
import { ActionRegistry } from "../semantic/ActionRegistry";
import type { ActionImplementationKind, ActionRegistration } from "../semantic/ActionRegistration";
import { resolveAuthoredPerformance } from "./AuthoredPerformanceResolver";

function profile(sourceFormat: AssetControlProfile["sourceFormat"], other = false): AssetControlProfile {
  return {
    schemaVersion: 1,
    profileId: `profile:${sourceFormat}:${other}`,
    sourceFormat,
    clipName: "Celebration",
    motionClass: "authored_performance",
    durationSec: 3,
    tracks: [{
      binding: other ? "VendorMystery.value" : "NormalizedChest.quaternion",
      targetName: other ? "VendorMystery" : "NormalizedChest",
      property: other ? "value" : "quaternion",
      valueType: other ? "number" : "quaternion",
      keyframeCount: 2,
      endpointDelta: 0.2,
      regions: [other ? "other" : "torso"],
    }],
    touchedBones: [other ? "VendorMystery" : "NormalizedChest"],
    touchedRegions: [other ? "other" : "torso"],
    writes: { rootTranslation: false, rootRotation: false, hips: false, torso: !other, headNeck: false, armsHands: false, legs: false, facialMorphExpression: false },
    loop: { likelyLooping: false, confidence: "low", reason: "fixture" },
    normalization: { skeletonNamespace: "vrm_humanoid", sourceUpAxis: "y", rootMotionPolicy: "preserve", trackBindingsNormalized: true },
    scan: { scanner: "fixture", scannerVersion: "1", scannedAt: "2026-08-14T00:00:00.000Z" },
  };
}

function registration(kind: ActionImplementationKind, resource: string, claims: ActionChannelClaims, overrides: Partial<ActionRegistration> = {}): ActionRegistration {
  const format = kind === "vrma_clip" ? "vrma" : kind === "fbx_retargeted_clip" ? "fbx" : "embedded_animation";
  return {
    avatarId: "avatar.vrm",
    avatarKind: "vrm",
    semantic: "happy",
    implementation: { kind, resource },
    loop: false,
    controlProfile: kind === "procedural" ? undefined : profile(format),
    claims,
    confidence: 0.8,
    provenance: kind === "procedural" ? "procedural" : "builtin",
    ...overrides,
  };
}

test("native authored capability wins before VRMA, retargeted FBX, and procedural fallback", () => {
  const registry = new ActionRegistry();
  registry.registerMany([
    registration("procedural", "procedural:celebrate", { gesture: "additive" }, { confidence: 1 }),
    registration("fbx_retargeted_clip", "FBX/Rumba", { posture: "exclusive", gesture: "exclusive" }, { provenance: "user_mapped", confidence: 1 }),
    registration("vrma_clip", "vrma/celebrate.vrma", { posture: "exclusive", gesture: "exclusive" }),
    registration("embedded_clip", "NativeCelebration", { posture: "exclusive", gesture: "exclusive" }, { confidence: 0.1 }),
  ]);

  const result = resolveAuthoredPerformance(registry, "avatar.vrm", "vrm", { semanticAction: "happy", intensity: 0.8 });
  assert.equal(result.selected?.assetRef, "NativeCelebration");
  assert.equal(result.selected?.tier, "native_authored");
  assert.equal(result.fallback?.tier, "compatible_authored");
  assert.deepEqual(result.candidates.map((candidate) => candidate.tier), ["native_authored", "compatible_authored", "retargeted_derived", "procedural"]);
});

test("unsupported native candidates degrade to the next compatible capability", () => {
  const registry = new ActionRegistry();
  registry.registerMany([
    registration("vrma_clip", "vrma/celebrate.vrma", { posture: "exclusive", gesture: "exclusive" }),
    registration("procedural", "procedural:celebrate", { gesture: "additive" }),
  ]);

  const result = resolveAuthoredPerformance(registry, "avatar.vrm", "gltf", { semanticAction: "happy" });
  assert.equal(result.selected?.tier, "procedural");
  assert.equal(result.candidates[0].compatible, false);
  assert.match(result.candidates[0].reason.join(" "), /requires a VRM/i);
});

test("asset writes never invent ownership and unknown tracks stay protected", () => {
  const registry = new ActionRegistry();
  registry.register(registration("embedded_clip", "UnsafeNative", { gesture: "exclusive" }, {
    controlProfile: profile("embedded_animation", true),
  }));
  registry.register(registration("procedural", "procedural:celebrate", { gesture: "additive" }));

  const result = resolveAuthoredPerformance(registry, "avatar.vrm", "vrm", { semanticAction: "happy" });
  assert.equal(result.selected?.tier, "procedural");
  assert.equal(result.selected?.channels.posture, "additive");
  assert.equal(result.selected?.channels.gaze, "none");
  assert.match(result.candidates[0].reason.join(" "), /unknown asset tracks/i);
});

test("partial finger diagnostics remain partial instead of claiming full support", () => {
  const registry = new ActionRegistry();
  registry.register(registration("fbx_retargeted_clip", "FBX/Performance", { posture: "exclusive", gesture: "exclusive" }, {
    performance: {
      fingerCoverage: {
        clipHasFingerTracks: true,
        left: { sourceAvailableBones: 3, targetAvailableBones: 3, authoredTracks: 3, mappedTracks: 2, mappedBones: 2, ratio: 2 / 3, state: "partial" },
        right: { sourceAvailableBones: 0, targetAvailableBones: 3, authoredTracks: 0, mappedTracks: 0, mappedBones: 0, ratio: 0, state: "absent" },
      },
    },
  }));

  const result = resolveAuthoredPerformance(registry, "avatar.vrm", "vrm", { semanticAction: "happy" });
  assert.equal(result.selected?.fingerSupport, "partial");
  assert.equal(result.candidates[0].fingerSupport, "partial");
});

test("idle variants rotate on the variation key instead of always picking the same clip", () => {
  const registry = new ActionRegistry();
  registry.registerMany(["vrma/idle-a.vrma", "vrma/idle-b.vrma", "vrma/idle-c.vrma"].map((resource) =>
    registration("vrma_clip", resource, { posture: "exclusive", gesture: "exclusive" }, { semantic: "idle" })));

  const pick = (variationKey?: string) => resolveAuthoredPerformance(
    registry, "avatar.vrm", "vrm",
    { semanticAction: "idle", ...(variationKey ? { variationKey } : {}) },
  ).selected?.assetRef;

  assert.equal(pick(), pick());

  const picked = new Set(["idle:1", "idle:2", "idle:3", "idle:4", "idle:5", "idle:6"].map(pick));
  assert.ok(picked.size > 1, `变体键该轮换，实际只挑出 ${[...picked].join()}`);

  assert.equal(pick("idle:42"), pick("idle:42"));
});

test("rotation never crosses rank, so an explicit user binding stays the one that plays", () => {
  const registry = new ActionRegistry();
  registry.registerMany([
    registration("vrma_clip", "vrma/user-picked.vrma", { posture: "exclusive", gesture: "exclusive" }, { semantic: "idle", provenance: "user_mapped", confidence: 1 }),
    registration("vrma_clip", "vrma/guessed-a.vrma", { posture: "exclusive", gesture: "exclusive" }, { semantic: "idle" }),
    registration("vrma_clip", "vrma/guessed-b.vrma", { posture: "exclusive", gesture: "exclusive" }, { semantic: "idle" }),
  ]);
  for (const key of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
    assert.equal(
      resolveAuthoredPerformance(registry, "avatar.vrm", "vrm", { semanticAction: "idle", variationKey: key }).selected?.assetRef,
      "vrma/user-picked.vrma",
    );
  }
});
