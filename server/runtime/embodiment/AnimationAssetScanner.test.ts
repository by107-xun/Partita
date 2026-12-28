import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { scanAnimationClip, scanFbxAnimationClips } from "../../../src/embodiment/AnimationAssetScanner";

test("scanner distinguishes a Mixamo upper-body gesture from locomotion", () => {
  const wave = new THREE.AnimationClip("Mixamo Wave", 1, [
    new THREE.QuaternionKeyframeTrack("mixamorigRightArm.quaternion", [0, 1], [0, 0, 0, 1, 0.2, 0, 0, 0.98]),
    new THREE.QuaternionKeyframeTrack("mixamorigHead.quaternion", [0, 1], [0, 0, 0, 1, 0, 0.1, 0, 0.99]),
  ]);
  const walk = new THREE.AnimationClip("Walk Forward", 1, [
    new THREE.VectorKeyframeTrack("mixamorigHips.position", [0, 1], [0, 0, 0, 0, 0, 2]),
    new THREE.QuaternionKeyframeTrack("mixamorigLeftUpLeg.quaternion", [0, 1], [0, 0, 0, 1, 0.2, 0, 0, 0.98]),
  ]);

  const waveProfile = scanAnimationClip(wave, "fbx", "2026-08-12T00:00:00.000Z");
  const walkProfile = scanAnimationClip(walk, "fbx", "2026-08-12T00:00:00.000Z");

  assert.equal(waveProfile.motionClass, "gesture");
  assert.equal(waveProfile.writes.armsHands, true);
  assert.equal(waveProfile.writes.rootTranslation, false);
  assert.equal(waveProfile.normalization.skeletonNamespace, "mixamo");
  assert.equal(walkProfile.motionClass, "locomotion");
  assert.equal(walkProfile.writes.rootTranslation, true);
  assert.equal(walkProfile.writes.legs, true);
});

test("scanner preserves facial tracks and classifies full-body clips as authored performances", () => {
  const clip = new THREE.AnimationClip("Hero Performance", 2, [
    new THREE.QuaternionKeyframeTrack("Spine.quaternion", [0, 2], [0, 0, 0, 1, 0.2, 0, 0, 0.98]),
    new THREE.QuaternionKeyframeTrack("LeftHand.quaternion", [0, 2], [0, 0, 0, 1, 0.1, 0, 0, 0.99]),
    new THREE.QuaternionKeyframeTrack("LeftLeg.quaternion", [0, 2], [0, 0, 0, 1, 0.1, 0, 0, 0.99]),
    new THREE.NumberKeyframeTrack("Face.morphTargetInfluences[Smile]", [0, 2], [0, 1]),
  ]);
  const profile = scanAnimationClip(clip, "embedded_animation", "2026-08-12T00:00:00.000Z");

  assert.equal(profile.motionClass, "authored_performance");
  assert.equal(profile.writes.facialMorphExpression, true);
  assert.equal(profile.touchedRegions.includes("facial_expression"), true);
  assert.equal(profile.tracks.find((track) => track.property.includes("Smile"))?.valueType, "number");
});

test("scanner records loop evidence without changing the asset's control permissions", () => {
  const clip = new THREE.AnimationClip("Breathing Idle", 2, [
    new THREE.QuaternionKeyframeTrack("Chest.quaternion", [0, 1, 2], [0, 0, 0, 1, 0.1, 0, 0, 0.99, 0, 0, 0, 1]),
  ]);
  const profile = scanAnimationClip(clip, "embedded_animation", "2026-08-12T00:00:00.000Z");

  assert.equal(profile.motionClass, "micro_modifier");
  assert.equal(profile.loop.likelyLooping, true);
  assert.equal("claims" in profile, false);
});

test("FBX intake ignores empty placeholder takes without dropping real clips", () => {
  const empty = new THREE.AnimationClip("Take 001", 0, []);
  const real = new THREE.AnimationClip("mixamo.com", 1, [
    new THREE.QuaternionKeyframeTrack("mixamorigRightArm.quaternion", [0, 1], [0, 0, 0, 1, 0.2, 0, 0, 0.98]),
  ]);

  assert.deepEqual(scanFbxAnimationClips([empty, real], "2026-08-12T00:00:00.000Z").map((profile) => profile.clipName), ["mixamo.com"]);
});

test("scanner recognizes VRM semantic finger node names as arms and hands", () => {
  const clip = new THREE.AnimationClip("VRMA Fingers", 1, [
    new THREE.QuaternionKeyframeTrack("Normalized_J_Bip_L_Index1.quaternion", [0, 1], [0, 0, 0, 1, 0, 0.1, 0, 0.99]),
    new THREE.QuaternionKeyframeTrack("Normalized_J_Bip_R_Little3.quaternion", [0, 1], [0, 0, 0, 1, 0.1, 0, 0, 0.99]),
  ]);
  const profile = scanAnimationClip(clip, "vrma", "2026-08-14T00:00:00.000Z");

  assert.deepEqual(profile.touchedRegions, ["arms_hands"]);
  assert.equal(profile.tracks.some((track) => track.regions.includes("other")), false);
});
