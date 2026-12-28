import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { ThreeTransitionStabilizerShadow } from "../../../src/embodiment/ThreeTransitionStabilizer";

function rig(modelId = "a.vrm") {
  const root = new THREE.Object3D();
  const hips = new THREE.Object3D();
  const chest = new THREE.Object3D();
  const leftUpperArm = new THREE.Object3D();
  const leftLowerArm = new THREE.Object3D();
  const leftHand = new THREE.Object3D();
  const rightUpperArm = new THREE.Object3D();
  const rightLowerArm = new THREE.Object3D();
  const rightHand = new THREE.Object3D();
  root.add(hips);
  hips.add(chest);
  chest.position.y = 0.5;
  chest.add(leftUpperArm, rightUpperArm);
  leftUpperArm.position.set(0.2, 0.3, 0);
  rightUpperArm.position.set(-0.2, 0.3, 0);
  leftUpperArm.add(leftLowerArm);
  rightUpperArm.add(rightLowerArm);
  leftLowerArm.position.x = 0.3;
  rightLowerArm.position.x = -0.3;
  leftLowerArm.add(leftHand);
  rightLowerArm.add(rightHand);
  leftHand.position.x = 0.25;
  rightHand.position.x = -0.25;
  root.updateMatrixWorld(true);
  const stabilizer = new ThreeTransitionStabilizerShadow({
    modelId,
    modelHeight: 1.8,
    nodes: { hips, chest, leftUpperArm, leftLowerArm, leftHand, rightUpperArm, rightLowerArm, rightHand },
  });
  return { root, hips, leftHand, rightHand, stabilizer };
}

const identity = { modelId: "a.vrm", actionId: "wave-1", actionToken: "token:wave-1" };

test("transition shadow observes mixer displacement without writing the pose", () => {
  const { root, leftHand, stabilizer } = rig();
  assert.equal(stabilizer.beginTransition(identity, 1), true);
  leftHand.position.x += 0.12;
  root.updateMatrixWorld(true);
  const mixerPose = leftHand.position.clone();

  assert.equal(stabilizer.sample("a.vrm", 1.05), true);
  assert.deepEqual(leftHand.position.toArray(), mixerPose.toArray());
  const diagnostics = stabilizer.diagnostics();
  assert.ok(diagnostics.regions.leftHand.currentDisplacement > 0.1);
  assert.equal(diagnostics.writesApplied, 0);
});

test("suggested correction is clamped by model-relative arm length", () => {
  const { root, leftHand, stabilizer } = rig();
  stabilizer.beginTransition(identity, 1);
  leftHand.position.x += 10;
  root.updateMatrixWorld(true);
  stabilizer.sample("a.vrm", 1.05);

  const left = stabilizer.diagnostics().regions.leftHand;
  const correctionLength = Math.hypot(left.suggestedCorrection.x, left.suggestedCorrection.y, left.suggestedCorrection.z);
  assert.ok(Math.abs(correctionLength - left.maxCorrection) < 1e-6);
  assert.equal(left.boundedSamples, 1);
});

test("region timing releases suggestions and expires the observation", () => {
  const { root, hips, stabilizer } = rig();
  stabilizer.beginTransition(identity, 1);
  hips.position.y += 0.1;
  root.updateMatrixWorld(true);

  stabilizer.sample("a.vrm", 1.30);
  const releasing = stabilizer.diagnostics().regions.hips.correctionWeight;
  assert.ok(releasing > 0 && releasing < 1);
  assert.equal(stabilizer.sample("a.vrm", 1.46), false);
  assert.equal(stabilizer.diagnostics().active, undefined);
});

test("a late terminal event cannot clear the newer transition", () => {
  const { stabilizer } = rig();
  stabilizer.beginTransition(identity, 1);
  stabilizer.beginTransition({ modelId: "a.vrm", actionId: "wave-2", actionToken: "token:wave-2" }, 1.1);

  assert.equal(stabilizer.endTransition(identity), false);
  assert.equal(stabilizer.diagnostics().active?.actionId, "wave-2");
  assert.equal(stabilizer.diagnostics().staleTerminalEventsIgnored, 1);
  assert.equal(stabilizer.endTransition({ actionId: "wave-2", actionToken: "token:wave-2" }), true);
});

test("model mismatch and disposal fail closed", () => {
  const { leftHand, stabilizer } = rig();
  const original = leftHand.position.clone();
  assert.equal(stabilizer.beginTransition({ ...identity, modelId: "old.vrm" }, 1), false);
  stabilizer.beginTransition(identity, 1);
  assert.equal(stabilizer.sample("new.vrm", 1.05), false);
  assert.equal(stabilizer.diagnostics().rejectedModelSamples, 1);
  stabilizer.dispose();
  assert.equal(stabilizer.sample("a.vrm", 1.06), false);
  assert.deepEqual(leftHand.position.toArray(), original.toArray());
  assert.equal(stabilizer.diagnostics().disposed, true);
});

test("a non-humanoid body remains an observable no-op", () => {
  const stabilizer = new ThreeTransitionStabilizerShadow({ modelId: "plain.glb", modelHeight: 2, nodes: {} });
  assert.equal(stabilizer.beginTransition({ modelId: "plain.glb", actionId: "a", actionToken: "t" }, 1), true);
  assert.equal(stabilizer.sample("plain.glb", 1.1), true);
  assert.deepEqual(stabilizer.diagnostics().availableRegions, []);
  assert.equal(stabilizer.diagnostics().writesApplied, 0);
});
