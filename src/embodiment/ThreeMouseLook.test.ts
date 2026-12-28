import assert from "node:assert/strict";
import * as THREE from "three";
import { test } from "node:test";
import {
  distributeMouseLook,
  ThreeMouseLookDriver,
  mouseLookAngles,
  THREE_MOUSE_LOOK_BONES,
  ThreeMouseLookRuntime,
} from "./ThreeMouseLook";

function settle(runtime: ThreeMouseLookRuntime, input: Parameters<ThreeMouseLookRuntime["sample"]>[1], seconds = 3) {
  let frame = runtime.sample(0, input);
  for (let t = 1 / 60; t <= seconds; t += 1 / 60) frame = runtime.sample(t, input);
  return frame!;
}

test("screen direction maps to yaw/pitch with the driver's sign convention", () => {
  assert.ok(mouseLookAngles({ x: 1, y: 0 }).yaw > 0);
  assert.ok(mouseLookAngles({ x: -1, y: 0 }).yaw < 0);
  assert.ok(mouseLookAngles({ x: 0, y: 1 }).pitch > 0);
  assert.deepEqual(mouseLookAngles({ x: 0, y: 0 }), { yaw: 0, pitch: 0 });
  assert.equal(mouseLookAngles({ x: 5, y: 0 }).yaw, mouseLookAngles({ x: 1, y: 0 }).yaw);
});

test("the turn is shared across chest, neck and head instead of only the neck", () => {
  const bones = distributeMouseLook(1, 1);
  const total = THREE_MOUSE_LOOK_BONES.reduce((sum, bone) => sum + bones[bone].y, 0);
  assert.ok(Math.abs(total - 1) < 1e-9, "三段分摊之和应该等于总角度");
  assert.ok(bones.head.y > bones.neck.y && bones.neck.y > bones.chest.y);
  assert.ok(bones.head.z !== 0 && Math.sign(bones.head.z) !== Math.sign(bones.head.y));
  assert.equal(bones.chest.z, 0);
});

test("eyes lead the body toward a new target", () => {
  const runtime = new ThreeMouseLookRuntime("a.vrm");
  runtime.sample(0, { target: { x: 1, y: 0 } });
  let frame = runtime.sample(0, { target: { x: 1, y: 0 } });
  for (let t = 1 / 60; t <= 0.1; t += 1 / 60) frame = runtime.sample(t, { target: { x: 1, y: 0 } })!;
  const eyeProgress = frame!.eyeYawDeg / 16;
  const bodyProgress = frame!.yaw / mouseLookAngles({ x: 1, y: 0 }).yaw;
  assert.ok(eyeProgress > bodyProgress, `眼睛应该先到：眼 ${eyeProgress} vs 身 ${bodyProgress}`);
});

test("losing the cursor returns to neutral instead of freezing mid-turn", () => {
  const runtime = new ThreeMouseLookRuntime("a.vrm");
  const turned = settle(runtime, { target: { x: 1, y: 1 } });
  assert.ok(turned.yaw > 0.3 && turned.pitch > 0.2, "先真的转过去");

  let frame = turned;
  for (let t = 3; t <= 6; t += 1 / 60) frame = runtime.sample(t, {})!;
  assert.ok(Math.abs(frame.yaw) < 0.01 && Math.abs(frame.pitch) < 0.01, "应该回正");
  assert.equal(frame.weight, 0);
});

test("an exclusive head owner takes the body back and the look layer yields", () => {
  const runtime = new ThreeMouseLookRuntime("a.vrm");
  settle(runtime, { target: { x: -1, y: 0 } });

  const first = runtime.sample(3 + 1 / 60, { target: { x: -1, y: 0 }, blocked: true })!;
  assert.ok(first.weight > 0 && first.weight < 1, "让位要平滑，不能一帧归零");

  let frame = first;
  for (let t = 3; t <= 6; t += 1 / 60) frame = runtime.sample(t, { target: { x: -1, y: 0 }, blocked: true })!;
  assert.equal(frame.weight, 0);
  assert.equal(frame.yaw, 0);
  for (const bone of THREE_MOUSE_LOOK_BONES) {
    assert.equal(frame.bones[bone].y, 0, `${bone} 必须完全让出`);
  }
});

test("the driver rotates bones about world axes whatever way the rig faces", () => {
  const frame = new ThreeMouseLookRuntime("a.vrm").sample(0, { target: { x: 0.8, y: 0.6 } })!;
  const wanted = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(frame.bones.head.x, frame.bones.head.y, frame.bones.head.z, "YXZ"),
  );

  for (const parentYawDeg of [0, 180, 37]) {
    const parent = new THREE.Object3D();
    parent.quaternion.setFromEuler(new THREE.Euler(0, THREE.MathUtils.degToRad(parentYawDeg), 0));
    const head = new THREE.Object3D();
    head.quaternion.setFromEuler(new THREE.Euler(0.11, -0.23, 0.07));
    parent.add(head);

    const before = head.getWorldQuaternion(new THREE.Quaternion());
    const expected = wanted.clone().multiply(before);
    const driver = new ThreeMouseLookDriver("a.vrm", { head });
    driver.apply(frame);

    const after = head.getWorldQuaternion(new THREE.Quaternion());
    assert.ok(Math.abs(after.dot(expected)) > 0.99999, `父骨骼转了 ${parentYawDeg}° 时世界朝向应该一致`);
  }
});

test("beginFrame puts the bone back exactly where the animation left it", () => {
  const runtime = new ThreeMouseLookRuntime("a.vrm");
  const parent = new THREE.Object3D();
  parent.quaternion.setFromEuler(new THREE.Euler(0, Math.PI, 0));
  const head = new THREE.Object3D();
  head.quaternion.setFromEuler(new THREE.Euler(0.11, -0.23, 0.07));
  parent.add(head);
  const original = head.quaternion.clone();

  const driver = new ThreeMouseLookDriver("a.vrm", { head });
  for (let t = 0; t <= 1; t += 1 / 60) {
    driver.beginFrame();
    driver.apply(runtime.sample(t, { target: { x: -0.7, y: 0.4 } }));
  }
  driver.beginFrame();
  assert.ok(Math.abs(head.quaternion.dot(original)) > 0.99999, "撤销之后应该回到动作留下的姿态");
});

test("🎯 主人专注时她平静一点：同一个光标，转得更小；跟过去也更慢（2026-10-02）", async () => {
  const { calmFromFocus } = await import("./ThreeMouseLook");
  const target = { x: 0.8, y: 0.3 };
  const relaxed = settle(new ThreeMouseLookRuntime("m"), { target });
  const calm = settle(new ThreeMouseLookRuntime("m"), { target, calm: 1 });
  assert.ok(Math.abs(calm.yaw) < Math.abs(relaxed.yaw) * 0.7, "幅度小一截");
  const r1 = new ThreeMouseLookRuntime("m"), r2 = new ThreeMouseLookRuntime("m");
  let a, b;
  for (let t = 0; t <= 0.2; t += 1 / 60) { a = r1.sample(t, { target }); b = r2.sample(t, { target, calm: 1 }); }
  assert.ok(Math.abs(b!.yaw) / Math.abs(calm.yaw) < Math.abs(a!.yaw) / Math.abs(relaxed.yaw), "按比例也更慢");
  assert.equal(calmFromFocus(0.4), 0);
  assert.equal(calmFromFocus(0.95), 1);
  assert.ok(calmFromFocus(0.8) > 0.8);
  assert.equal(calmFromFocus(null), 0);
  assert.equal(calmFromFocus(undefined), 0);
});
