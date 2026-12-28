import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { clampInertialDuration, clampInertialVelocity, inertialDecay, ThreeInertialBlend } from "./ThreeInertialization";

const derivative = (x0: number, v0: number, t: number, t1: number, h = 1e-6) =>
  (inertialDecay(x0, v0, t + h, t1) - inertialDecay(x0, v0, t, t1)) / h;

test("the decay curve honours both ends: it starts where the body is and lands dead still", () => {
  const x0 = 0.6;
  const v0 = -0.8;
  const t1 = 0.5;
  assert.ok(Math.abs(inertialDecay(x0, v0, 0, t1) - x0) < 1e-9, "起点必须等于当前偏移");
  assert.ok(Math.abs(derivative(x0, v0, 0, t1) - v0) < 1e-3, "起点速度必须等于身体当前的速度");
  assert.ok(inertialDecay(x0, v0, t1 * 0.999, t1) < x0 * 0.02, "接近终点时偏移应该几乎吸收干净");
  assert.equal(inertialDecay(x0, v0, t1, t1), 0, "终点偏移归零");
  assert.ok(Math.abs(derivative(x0, v0, t1 - 1e-4, t1)) < 1e-2, "终点速度也要归零，否则会过冲");
  assert.ok(Math.abs(derivative(x0, 0, 0, t1)) < 1e-3, "初速度为 0 时起点也该是静止起步");
});

test("zero-velocity decay is monotone — no wobble on the way in", () => {
  const values = Array.from({ length: 21 }, (_, i) => inertialDecay(1, 0, (i / 20) * 0.4, 0.4));
  for (let i = 1; i < values.length; i++) {
    assert.ok(values[i] <= values[i - 1] + 1e-9, `第 ${i} 步反弹了：${values[i - 1]} → ${values[i]}`);
  }
  assert.ok(values[values.length - 1] < 1e-9);
});

test("an offset that is already closing fast finishes early instead of overshooting", () => {
  assert.ok(clampInertialDuration(0.1, -5, 0.5) < 0.5);
  assert.equal(clampInertialDuration(0.5, 0, 0.5), 0.5, "不动的偏移用满时长");
  assert.equal(clampInertialDuration(0.5, 3, 0.5), 0.5, "偏移在扩大时不缩短，让曲线自己收住");
});

test("nothing to absorb means no transition happens at all", () => {
  assert.equal(inertialDecay(0, -1, 0.1, 0.5), 0);
  assert.equal(inertialDecay(1, 0, 0.1, 0), 0, "零时长 = 立即到位");
});

test("a pose that already matches produces no work", () => {
  const node = new THREE.Object3D();
  node.quaternion.setFromEuler(new THREE.Euler(0, 0.5, 0));
  const blend = new ThreeInertialBlend();
  const count = blend.start({
    current: new Map([[node, node.quaternion.clone()]]),
    previous: new Map(),
    deltaSec: 1 / 60,
  }, 0.4, 0);
  assert.equal(count, 0, "姿势一致就不该产生过渡");
  assert.equal(blend.apply(0.1), false);
});

test("the bone leaves from where it was and arrives at the target animation's pose", () => {
  const node = new THREE.Object3D();
  const before = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0));
  const target = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 1.2, 0));

  const snapshot = { current: new Map([[node, before.clone()]]), previous: new Map(), deltaSec: 1 / 60 };
  node.quaternion.copy(target);

  const blend = new ThreeInertialBlend();
  assert.equal(blend.start(snapshot, 0.4, 0), 1);

  node.quaternion.copy(target);
  blend.apply(0);
  assert.ok(node.quaternion.angleTo(before) < 1e-3, "起始帧必须看不出切换发生过");

  node.quaternion.copy(target);
  blend.apply(0.2);
  assert.ok(node.quaternion.angleTo(before) > 1e-2 && node.quaternion.angleTo(target) > 1e-2);

  node.quaternion.copy(target);
  assert.equal(blend.apply(0.4), false);
  assert.ok(node.quaternion.angleTo(target) < 1e-6, "结束后不该再有残留偏移");
});

test("far joints travel while near joints barely move — no per-part tuning needed", () => {
  const arm = new THREE.Object3D();
  const leg = new THREE.Object3D();
  const armBefore = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 1.5, 0));
  const legBefore = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.05, 0));
  const target = new THREE.Quaternion();

  const blend = new ThreeInertialBlend();
  arm.quaternion.copy(target);
  leg.quaternion.copy(target);
  blend.start({
    current: new Map([[arm, armBefore], [leg, legBefore]]),
    previous: new Map(),
    deltaSec: 1 / 60,
  }, 0.4, 0);

  arm.quaternion.copy(target);
  leg.quaternion.copy(target);
  blend.apply(0.2);
  const armTravel = arm.quaternion.angleTo(target);
  const legTravel = leg.quaternion.angleTo(target);
  assert.ok(armTravel > legTravel * 10, `手臂该走得远得多：手 ${armTravel} vs 腿 ${legTravel}`);
});

test("a difference too small to see is dropped entirely", () => {
  const node = new THREE.Object3D();
  const almost = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.002, 0));
  node.quaternion.identity();
  const blend = new ThreeInertialBlend();
  assert.equal(blend.start({
    current: new Map([[node, almost]]),
    previous: new Map(),
    deltaSec: 1 / 60,
  }, 0.4, 0), 0, "看不出来的差异不值得占用过渡");
});

test("a bogus velocity estimate can never fling the bone past its target", () => {
  const x0 = 0.3;
  const t1 = 0.35;
  for (const rawV0 of [80, -80, Number.NaN, Number.POSITIVE_INFINITY, 0]) {
    const v0 = clampInertialVelocity(x0, rawV0, t1);
    const duration = clampInertialDuration(x0, v0, t1);
    let peak = 0;
    for (let t = 0; t <= duration; t += duration / 200) peak = Math.max(peak, Math.abs(inertialDecay(x0, v0, t, duration)));
    assert.ok(peak <= x0 * 1.05, `v0=${rawV0} 时中途甩到了 ${peak}，超过初始偏移 ${x0}`);
  }
});

test("a widening offset is pinned rather than followed", () => {
  assert.equal(clampInertialVelocity(0.5, 3, 0.4), 0);
  assert.equal(clampInertialVelocity(0.5, -1, 0.4), -1);
  assert.ok(clampInertialVelocity(0.5, -999, 0.4) > -999);
});

test("release() puts the bone back to the pure animation value", () => {
  const node = new THREE.Object3D();
  const animationValue = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.7, 0));
  const before = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0));

  const blend = new ThreeInertialBlend();
  node.quaternion.copy(animationValue);
  blend.start({ current: new Map([[node, before]]), previous: new Map(), deltaSec: 1 / 60 }, 0.4, 0);

  node.quaternion.copy(animationValue);
  blend.apply(0.1);
  assert.ok(node.quaternion.angleTo(animationValue) > 1e-2, "应该确实叠了偏移上去");

  blend.release();
  assert.ok(node.quaternion.angleTo(animationValue) < 1e-6, "release 之后必须回到纯动画值");

  blend.release();
  assert.ok(node.quaternion.angleTo(animationValue) < 1e-6, "重复 release 必须幂等");
});

test("repeated play/release cycles never drift", () => {
  const node = new THREE.Object3D();
  const animationValue = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, 0.7, -0.1));
  const blend = new ThreeInertialBlend();
  for (let cycle = 0; cycle < 40; cycle++) {
    const before = node.quaternion.clone();
    node.quaternion.copy(animationValue);
    blend.start({ current: new Map([[node, before]]), previous: new Map(), deltaSec: 1 / 60 }, 0.4, 0);
    node.quaternion.copy(animationValue);
    blend.apply(0.1);
    blend.release();
    assert.ok(node.quaternion.angleTo(animationValue) < 1e-6, `第 ${cycle} 轮出现了漂移`);
  }
});

test("a bone the mixer never rewrites does not accumulate frame after frame", () => {
  const node = new THREE.Object3D();
  const parked = node.quaternion.clone();
  const before = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.9, 0));

  const blend = new ThreeInertialBlend();
  blend.start({ current: new Map([[node, before]]), previous: new Map(), deltaSec: 1 / 60 }, 0.4, 0);

  for (let t = 0; t <= 0.4; t += 1 / 60) {
    blend.release();
    assert.ok(node.quaternion.angleTo(parked) < 1e-6, `t=${t.toFixed(3)} 撤销后应回到未被驱动的原值`);
    blend.apply(t);
  }
  blend.release();
  assert.ok(node.quaternion.angleTo(parked) < 1e-6, "整段过渡结束后不留残余");
});

test("the quaternion stays unit length over thousands of apply/release cycles", () => {
  const node = new THREE.Object3D();
  const before = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 0.9, -0.4));
  const blend = new ThreeInertialBlend();

  for (let cycle = 0; cycle < 300; cycle++) {
    blend.start({ current: new Map([[node, before]]), previous: new Map(), deltaSec: 1 / 60 }, 0.4, 0);
    for (let t = 0; t <= 0.4; t += 1 / 60) {
      blend.release();
      blend.apply(t);
    }
  }
  blend.release();
  assert.ok(Math.abs(node.quaternion.length() - 1) < 1e-9, `|q| 漂到了 ${node.quaternion.length()}，会被当成缩放`);
});
