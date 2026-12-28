import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import {
  bridgeSecondsFor, BRIDGE_MAX_SECONDS, BRIDGE_MIN_SECONDS,
  buildBridgeVmd, localRestPosition, VMD_DEFAULT_INTERPOLATION, MMD_REST_POSE, poseGapDegrees, readVmdBoneNameBytes, readVmdFirstPose,
  vmdPoseFromThreeBone, type MmdBonePose,
} from "./MmdPoseBridge";

function libraryApplies(pose: MmdBonePose, restLocal: readonly [number, number, number]) {
  return {
    position: {
      x: restLocal[0] + pose.pos[0], y: restLocal[1] + pose.pos[1], z: restLocal[2] - pose.pos[2],
    },
    quaternion: { x: -pose.quat[0], y: -pose.quat[1], z: pose.quat[2], w: pose.quat[3] },
  };
}

test("reading a bone back out of three space undoes exactly what the loader did to it", () => {
  const restLocal = [1, 2, 3] as const;
  const original: MmdBonePose = { pos: [0.5, -1.5, 2.5], quat: [0.3, -0.4, 0.5, Math.sqrt(1 - 0.5)] };
  const inThree = libraryApplies(original, restLocal);
  const back = vmdPoseFromThreeBone(inThree.position, inThree.quaternion, restLocal);
  back.pos.forEach((v, i) => assert.ok(Math.abs(v - original.pos[i]!) < 1e-9, `位移第 ${i} 位对不上`));
  back.quat.forEach((v, i) => assert.ok(Math.abs(v - original.quat[i]!) < 1e-9, `旋转第 ${i} 位对不上`));
});

test("a rotation purely about Z survives unchanged, which is why this bug hid for so long", () => {
  const spin = vmdPoseFromThreeBone({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0.5, w: 0.866 }, [0, 0, 0]);
  assert.deepEqual(spin.quat.slice(2), [0.5, 0.866]);
  const tilt = vmdPoseFromThreeBone({ x: 0, y: 0, z: 0 }, { x: 0.5, y: 0, z: 0, w: 0.866 }, [0, 0, 0]);
  assert.equal(tilt.quat[0], -0.5, "绕 X 的分量必须变号");
});

test("rest position is taken relative to the parent bone, not in absolute PMX space", () => {
  assert.deepEqual(localRestPosition([1, 5, 9], [1, 2, 3]), [0, 3, -6], "Z 同样要取反");
  assert.deepEqual(localRestPosition([1, 5, 9], undefined), [1, 5, -9], "没有父骨就相对原点");
  assert.deepEqual(localRestPosition(undefined, undefined).map((v) => v + 0), [0, 0, 0]);
});

const QUAT_EPS = 1e-3;

const ASCII_NAME = (text: string): Uint8Array => {
  const field = new Uint8Array(15);
  for (let i = 0; i < Math.min(text.length, 15); i++) field[i] = text.charCodeAt(i);
  return field;
};

function zQuat(degrees: number): [number, number, number, number] {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(degrees));
  return [q.x, q.y, q.z, q.w];
}

function makeVmd(frames: Array<{ name: string; frame: number; quat: [number, number, number, number]; y?: number }>): Uint8Array {
  const bytes = new Uint8Array(54 + frames.length * 111 + 20);
  const view = new DataView(bytes.buffer);
  view.setUint32(50, frames.length, true);
  frames.forEach((item, index) => {
    let offset = 54 + index * 111;
    bytes.set(ASCII_NAME(item.name), offset); offset += 15;
    view.setUint32(offset, item.frame, true); offset += 4;
    view.setFloat32(offset + 4, item.y ?? 0, true); offset += 12;
    item.quat.forEach((v, axis) => view.setFloat32(offset + axis * 4, v, true));
  });
  return bytes;
}

test("the starting pose comes from each bone's earliest keyframe, not from frame zero", () => {
  const vmd = makeVmd([
    { name: "armL", frame: 40, quat: zQuat(-10) },
    { name: "armL", frame: 12, quat: zQuat(-32) },
    { name: "armL", frame: 90, quat: zQuat(0) },
    { name: "head", frame: 0, quat: zQuat(5) },
  ]);
  const pose = readVmdFirstPose(vmd);
  assert.equal(pose.size, 2);
  const armL = new THREE.Quaternion(...pose.get("armL")!.quat);
  assert.ok(armL.angleTo(new THREE.Quaternion(...zQuat(-32))) < QUAT_EPS, "应取 frame 12 那一帧");
});

test("the two motions in the log really do start from poses far enough apart to matter", () => {
  const calm = new Map<string, MmdBonePose>([["armL", { pos: [0, 0, 0], quat: zQuat(-43.2) }]]);
  const alert = new Map<string, MmdBonePose>([["armL", { pos: [0, 0, 0], quat: zQuat(12.9) }]]);
  assert.ok(Math.abs(poseGapDegrees(calm, alert) - 56.1) < 0.5);
  assert.equal(poseGapDegrees(calm, calm), 0, "一样的姿势没有落差，调用方据此跳过搭桥");
});

test("a bone the target motion never touches is treated as returning to rest", () => {
  const from = new Map<string, MmdBonePose>([["armL", { pos: [0, 0, 0], quat: zQuat(-40) }]]);
  assert.ok(Math.abs(poseGapDegrees(from, new Map()) - 40) < 0.01);
  assert.deepEqual(MMD_REST_POSE.quat, [0, 0, 0, 1]);
});

test("the bridge starts exactly at the current pose and ends exactly at the target", () => {
  const names = readVmdBoneNameBytes(makeVmd([{ name: "armL", frame: 0, quat: zQuat(0) }]));
  const from = new Map<string, MmdBonePose>([["armL", { pos: [0, 1, 0], quat: zQuat(-40) }]]);
  const to = new Map<string, MmdBonePose>([["armL", { pos: [0, 3, 0], quat: zQuat(10) }]]);
  const bridge = buildBridgeVmd(names, from, to, 10);

  const first = readVmdFirstPose(bridge).get("armL")!;
  assert.ok(new THREE.Quaternion(...first.quat).angleTo(new THREE.Quaternion(...zQuat(-40))) < QUAT_EPS);
  assert.ok(Math.abs(first.pos[1] - 1) < 1e-5);

  const view = new DataView(bridge.buffer);
  const count = view.getUint32(50, true);
  let lastOffset = 0, lastFrame = -1;
  for (let i = 0; i < count; i++) {
    const offset = 54 + i * 111;
    const frame = view.getUint32(offset + 15, true);
    if (frame > lastFrame) { lastFrame = frame; lastOffset = offset; }
  }
  assert.equal(lastFrame, 10);
  const tail = new THREE.Quaternion(
    view.getFloat32(lastOffset + 31, true), view.getFloat32(lastOffset + 35, true),
    view.getFloat32(lastOffset + 39, true), view.getFloat32(lastOffset + 43, true));
  assert.ok(tail.angleTo(new THREE.Quaternion(...zQuat(10))) < QUAT_EPS, "尾帧必须正好是目标首帧姿势");
  assert.ok(Math.abs(view.getFloat32(lastOffset + 23, true) - 3) < 1e-5);
});

test("the bridge moves monotonically and eases in and out", () => {
  const names = readVmdBoneNameBytes(makeVmd([{ name: "armL", frame: 0, quat: zQuat(0) }]));
  const from = new Map<string, MmdBonePose>([["armL", { pos: [0, 0, 0], quat: zQuat(0) }]]);
  const to = new Map<string, MmdBonePose>([["armL", { pos: [0, 0, 0], quat: zQuat(60) }]]);
  const bridge = buildBridgeVmd(names, from, to, 10);
  const view = new DataView(bridge.buffer);
  const angles: number[] = [];
  for (let i = 0; i < view.getUint32(50, true); i++) {
    const offset = 54 + i * 111;
    const q = new THREE.Quaternion(
      view.getFloat32(offset + 31, true), view.getFloat32(offset + 35, true),
      view.getFloat32(offset + 39, true), view.getFloat32(offset + 43, true));
    angles.push(THREE.MathUtils.radToDeg(new THREE.Quaternion().angleTo(q)));
  }
  for (let i = 1; i < angles.length; i++) assert.ok(angles[i]! >= angles[i - 1]! - 1e-6, "不许来回摆");
  const total = angles[angles.length - 1]! - angles[0]!;
  const even = total / (angles.length - 1);
  const firstStep = angles[1]! - angles[0]!;
  const lastStep = angles[angles.length - 1]! - angles[angles.length - 2]!;

  assert.ok(firstStep > even * 0.3,
    `进桥那一下身体本来在动，不该先停死（起步 ${firstStep.toFixed(2)}° vs 匀速 ${even.toFixed(2)}°）`);

  assert.ok(lastStep < even * 0.3,
    `收尾要滑进去（收尾 ${lastStep.toFixed(2)}° vs 匀速 ${even.toFixed(2)}°）`);

  const half = Math.floor((angles.length - 1) / 2);
  assert.ok(angles[half]! - angles[0]! > total * 0.5,
    `前半程该走过一半以上（实际 ${((angles[half]! - angles[0]!) / total * 100).toFixed(1)}%）`);
});

test("bone names are carried over as raw bytes so nothing has to be re-encoded", () => {
  const japanese = new Uint8Array(15);
  japanese.set([0x8d, 0xb6, 0x98, 0x72]);
  const vmd = new Uint8Array(54 + 111 + 20);
  new DataView(vmd.buffer).setUint32(50, 1, true);
  vmd.set(japanese, 54);
  new DataView(vmd.buffer).setFloat32(54 + 43, 1, true);

  const names = readVmdBoneNameBytes(vmd);
  assert.deepEqual([...names.keys()], ["左腕"]);
  const bridge = buildBridgeVmd(names, new Map(), new Map(), 4);
  assert.deepEqual([...readVmdBoneNameBytes(bridge).keys()], ["左腕"], "搭出来的桥仍认得这根骨头");
});

test("a truncated file yields what it can instead of throwing", () => {
  const vmd = makeVmd([{ name: "armL", frame: 0, quat: zQuat(-10) }, { name: "head", frame: 0, quat: zQuat(5) }]);
  const cut = vmd.subarray(0, 54 + 111 + 40);
  assert.deepEqual([...readVmdFirstPose(cut).keys()], ["armL"]);
  assert.deepEqual([...readVmdFirstPose(new Uint8Array(8)).keys()], [], "连头都不全就当空的");
});

test("the interpolation block matches real VMD byte for byte, so the curve is truly linear", () => {
  const b = VMD_DEFAULT_INTERPOLATION;
  assert.equal(b.length, 64);
  for (let channel = 0; channel < 4; channel++) {
    assert.deepEqual(
      [b[channel]!, b[channel + 4]!, b[channel + 8]!, b[channel + 12]!],
      [20, 20, 107, 107],
      `第 ${channel} 个通道的控制点不在对角线上，插值就不是线性的`,
    );
  }
  assert.notEqual(b[3], 0, "旋转通道的 x1 是 0 的话就是那个颤动 bug");
  assert.equal(((b[2]! << 8) | b[3]!), 0x1414);
});

test("every bridge keyframe carries that exact interpolation block", () => {
  const names = readVmdBoneNameBytes(makeVmd([{ name: "armL", frame: 0, quat: zQuat(0) }]));
  const bridge = buildBridgeVmd(names, new Map(), new Map(), 3);
  const count = new DataView(bridge.buffer).getUint32(50, true);
  for (let i = 0; i < count; i++) {
    assert.deepEqual([...bridge.subarray(54 + i * 111 + 47, 54 + i * 111 + 111)], [...VMD_DEFAULT_INTERPOLATION]);
  }
});

test("the transition takes longer when the pose has further to travel", () => {
  const big = bridgeSecondsFor(121);
  const small = bridgeSecondsFor(33);
  assert.ok(big > small * 2, `121° 该明显比 33° 慢（${big.toFixed(2)}s vs ${small.toFixed(2)}s）`);
  assert.ok(big <= BRIDGE_MAX_SECONDS, "但再大也不能让桌宠显得迟钝");
  assert.ok(121 / big < 250, `${(121 / big).toFixed(0)}°/s 还是太快`);
});

test("tiny or nonsense gaps still get one clean beat, never zero", () => {
  assert.equal(bridgeSecondsFor(0.4), BRIDGE_MIN_SECONDS);
  assert.equal(bridgeSecondsFor(0), BRIDGE_MIN_SECONDS);
  assert.equal(bridgeSecondsFor(-5), BRIDGE_MIN_SECONDS);
  assert.equal(bridgeSecondsFor(Number.NaN), BRIDGE_MIN_SECONDS);
  assert.equal(bridgeSecondsFor(Number.POSITIVE_INFINITY), BRIDGE_MIN_SECONDS, "无穷大按坏输入处理");
});
