import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { ThreeNaturalBaselineDriver } from "../../../src/embodiment/ThreeNaturalBaselineDriver";
import { ThreeNaturalBaselineRuntime } from "../../../src/embodiment/ThreeNaturalBaseline";

function angle(left: THREE.Quaternion, right: THREE.Quaternion): number {
  return left.angleTo(right);
}

test("active baseline applies a local delta without accumulating across frames", () => {
  const chest = new THREE.Object3D();
  const rest = chest.quaternion.clone();
  const runtime = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: ["chest"] });
  const driver = new ThreeNaturalBaselineDriver("a.vrm", { chest });
  assert.equal(driver.setMode("active"), true);

  driver.apply(runtime.sample(1));
  const first = chest.quaternion.clone();
  driver.beginFrame();
  assert.ok(angle(chest.quaternion, rest) < 1e-6);
  driver.apply(runtime.sample(1));

  assert.ok(angle(chest.quaternion, first) < 1e-6);
  assert.equal(driver.diagnostics().appliedFrameCount, 2);
});

test("mixer pose remains the source pose before the current baseline is composed", () => {
  const arm = new THREE.Object3D();
  const runtime = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: ["leftUpperArm"] });
  const driver = new ThreeNaturalBaselineDriver("a.vrm", { leftUpperArm: arm });
  driver.setMode("active");
  driver.apply(runtime.sample(1));
  driver.beginFrame();

  const mixerPose = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, -0.1, 0.4));
  arm.quaternion.copy(mixerPose);
  driver.apply(runtime.sample(2, { maskedBones: new Set(["leftUpperArm"]) }));

  assert.ok(angle(arm.quaternion, mixerPose) < 1e-6);
});

test("runtime kill switch removes the last delta and returns control to legacy", () => {
  const head = new THREE.Object3D();
  const rest = head.quaternion.clone();
  const runtime = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: ["head"] });
  const driver = new ThreeNaturalBaselineDriver("a.vrm", { head });
  driver.setMode("active");
  driver.apply(runtime.sample(1));
  assert.ok(angle(head.quaternion, rest) > 0.001);

  assert.equal(driver.setMode("legacy"), true);
  assert.ok(angle(head.quaternion, rest) < 1e-6);
  assert.equal(driver.diagnostics().mode, "legacy");
});

test("stale model frames and unsupported glTF bodies fail closed", () => {
  const spine = new THREE.Object3D();
  const runtime = new ThreeNaturalBaselineRuntime({ modelId: "old.vrm", availableBones: ["spine"] });
  const driver = new ThreeNaturalBaselineDriver("new.vrm", { spine });
  driver.setMode("active");

  assert.equal(driver.apply(runtime.sample(1)), false);
  const unsupported = new ThreeNaturalBaselineDriver("plain.glb", {});
  assert.equal(unsupported.setMode("active"), false);
  assert.equal(unsupported.diagnostics().mode, "legacy");
  assert.ok(unsupported.diagnostics().unsupportedReason);
});

test("model disposal reverts its own pose and rejects later frames", () => {
  const chest = new THREE.Object3D();
  const rest = chest.quaternion.clone();
  const runtime = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: ["chest"] });
  const driver = new ThreeNaturalBaselineDriver("a.vrm", { chest });
  driver.setMode("active");
  const frame = runtime.sample(1);
  driver.apply(frame);
  driver.dispose();

  assert.ok(angle(chest.quaternion, rest) < 1e-6);
  assert.equal(driver.apply(frame), false);
});

test("★闸门没放行 posture 时也要有默认形状：手臂不能停在 T-pose", () => {
  const arm = new THREE.Object3D();
  const rest = arm.quaternion.clone();
  const runtime = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: ["leftUpperArm"] });
  const driver = new ThreeNaturalBaselineDriver("a.vrm", { leftUpperArm: arm });
  driver.setMode("shadow");

  assert.equal(driver.apply(runtime.sample(1, { restOnly: true })), false);
  assert.ok(angle(arm.quaternion, rest) < 1e-6);

  assert.equal(driver.applyRestShape(runtime.sample(1, { restOnly: true })), true);
  assert.ok(angle(arm.quaternion, rest) > 0.5, "垂臂角度应当明显大于 0");
});

test("默认形状不夹带大脑下发的 stance：闸门该挡的还是挡住", () => {
  const withStance = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: ["chest"] });
  const restOnly = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: ["chest"] });
  const request = {
    schemaVersion: 1, modelId: "a.vrm", intentId: "i1", stateRevision: 1, generatedAt: 1,
    stance: "engaged", intensity: 1, movementEnergy: 1,
  } as never;
  withStance.replace(request);
  restOnly.replace(request);

  let a = 0, b = 0;
  for (let i = 1; i <= 60; i++) {
    a = withStance.sample(i * 0.05)!.bones.chest!.x;
    b = restOnly.sample(i * 0.05, { restOnly: true })!.bones.chest!.x;
  }
  assert.ok(Math.abs(a - b) > 1e-4, `stance 应当只在放行时生效（a=${a}, b=${b}）`);
});
