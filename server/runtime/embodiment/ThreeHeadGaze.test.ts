import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import type { GazeRuntimeRequest } from "../../../shared/embodiment/GazeRuntime";
import { ThreeHeadGazeDriver, ThreeHeadGazeRuntime } from "../../../src/embodiment/ThreeHeadGaze";

function request(overrides: Partial<GazeRuntimeRequest> = {}): GazeRuntimeRequest {
  return {
    schemaVersion: 1,
    modelId: "avatar.vrm",
    intentId: "intent-1",
    stateRevision: 1,
    generatedAt: 1_000,
    target: { kind: "screen", confidence: 1 },
    intensity: 1,
    priority: 60,
    holdHintMs: 300,
    spatialTarget: { space: "angular", x: Math.PI, y: -Math.PI },
    ...overrides,
  };
}

test("head gaze clamps extreme targets and damps toward them", () => {
  const runtime = new ThreeHeadGazeRuntime("avatar.vrm");
  assert.equal(runtime.replace(request()), true);
  let frame = runtime.sample(1_000)!;
  for (let now = 1_016; now <= 2_000; now += 16) frame = runtime.sample(now)!;
  assert.ok(frame.yaw > 0);
  assert.ok(frame.yaw <= THREE.MathUtils.degToRad(22) + 1e-6);
  assert.ok(frame.pitch < 0);
  assert.ok(frame.pitch >= -THREE.MathUtils.degToRad(14) - 1e-6);
});

test("head gaze releases smoothly when confidence exits hysteresis", () => {
  const runtime = new ThreeHeadGazeRuntime("avatar.vrm");
  runtime.replace(request({ spatialTarget: { space: "angular", x: 0.25, y: 0 } }));
  for (let now = 1_000; now <= 1_500; now += 25) runtime.sample(now);
  const held = runtime.sample(1_500)!;
  runtime.replace(request({ intentId: "intent-2", stateRevision: 2, generatedAt: 1_600, target: { kind: "none", confidence: 0 } }));
  const releasing = runtime.sample(1_700)!;
  const released = runtime.sample(2_400)!;
  assert.ok(Math.abs(releasing.yaw) < Math.abs(held.yaw));
  assert.ok(Math.abs(releasing.yaw) > 0);
  assert.ok(Math.abs(released.yaw) < Math.abs(releasing.yaw));
});

test("exclusive performance gaze claim blocks HeadLook but no claim composes", () => {
  const runtime = new ThreeHeadGazeRuntime("avatar.vrm");
  runtime.replace(request({ spatialTarget: { space: "angular", x: 0.2, y: 0 } }));
  for (let now = 1_000; now <= 1_500; now += 25) runtime.sample(now);
  const free = runtime.sample(1_525, { exclusiveHeadOwner: false })!;
  const blocked = runtime.sample(1_625, { exclusiveHeadOwner: true })!;
  assert.ok(Math.abs(free.yaw) > 0);
  assert.ok(Math.abs(blocked.yaw) < Math.abs(free.yaw));
  assert.equal(blocked.blocked, true);
});

test("head gaze driver releases on kill switch and rejects another model", () => {
  const head = new THREE.Object3D();
  const driver = new ThreeHeadGazeDriver("avatar.vrm", head);
  driver.setMode("active");
  assert.equal(driver.apply({ modelId: "old.vrm", intentId: "old", stateRevision: 1, sampledAt: 1, yaw: 0.2, pitch: 0, weight: 1, blocked: false }), false);
  assert.equal(driver.apply({ modelId: "avatar.vrm", intentId: "new", stateRevision: 2, sampledAt: 2, yaw: 0.2, pitch: 0.1, weight: 1, blocked: false }), true);
  assert.notEqual(head.quaternion.y, 0);
  driver.setMode("legacy");
  assert.ok(Math.abs(head.quaternion.x) < 1e-8);
  assert.ok(Math.abs(head.quaternion.y) < 1e-8);
  assert.equal(driver.diagnostics().staleFrames, 1);
});

test("older head gaze request cannot replace a newer model request", () => {
  const runtime = new ThreeHeadGazeRuntime("avatar.vrm");
  runtime.replace(request({ intentId: "new", stateRevision: 3, generatedAt: 2_000 }));
  assert.equal(runtime.replace(request({ intentId: "old", stateRevision: 2, generatedAt: 2_100 })), false);
  assert.equal(runtime.diagnostics().staleRequests, 1);
});

test("the gaze driver rotates the head about world axes whatever way the rig faces", () => {
  const frame = {
    modelId: "a.vrm", intentId: "i", stateRevision: 1, sampledAt: 0,
    yaw: 0.3, pitch: 0.2, weight: 1, blocked: false,
  };
  const wanted = new THREE.Quaternion().setFromEuler(new THREE.Euler(frame.pitch, frame.yaw, 0, "YXZ"));

  for (const parentYawDeg of [0, 180, 37]) {
    const parent = new THREE.Object3D();
    parent.quaternion.setFromEuler(new THREE.Euler(0, THREE.MathUtils.degToRad(parentYawDeg), 0));
    const head = new THREE.Object3D();
    head.quaternion.setFromEuler(new THREE.Euler(0.11, -0.23, 0.07));
    parent.add(head);

    const before = head.getWorldQuaternion(new THREE.Quaternion());
    const expected = wanted.clone().multiply(before);
    const driver = new ThreeHeadGazeDriver("a.vrm", head);
    driver.setMode("active");
    assert.equal(driver.apply(frame), true);

    const after = head.getWorldQuaternion(new THREE.Quaternion());
    assert.ok(Math.abs(after.dot(expected)) > 0.99999, `父骨骼转了 ${parentYawDeg}° 时世界朝向应该一致`);
  }
});

test("releasing the gaze delta puts the head back exactly", () => {
  const parent = new THREE.Object3D();
  parent.quaternion.setFromEuler(new THREE.Euler(0, Math.PI, 0));
  const head = new THREE.Object3D();
  head.quaternion.setFromEuler(new THREE.Euler(0.11, -0.23, 0.07));
  parent.add(head);
  const original = head.quaternion.clone();

  const driver = new ThreeHeadGazeDriver("a.vrm", head);
  driver.setMode("active");
  for (let i = 0; i < 200; i++) {
    driver.beginFrame();
    driver.apply({ modelId: "a.vrm", intentId: "i", stateRevision: 1, sampledAt: i, yaw: 0.2, pitch: -0.15, weight: 1, blocked: false });
  }
  driver.beginFrame();
  assert.ok(head.quaternion.angleTo(original) < 1e-6, "撤销之后应该回到动作留下的姿态");
  assert.ok(Math.abs(head.quaternion.length() - 1) < 1e-9, "|q| 不能漂——漂了会被当成缩放");
});
