import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { createMmdIdleBootstrapVmd, MMD_IDLE_BOOTSTRAP_SECONDS } from "./MmdIdleBootstrap";
import { readVmdBoneNameBytes, readVmdFirstPose, type MmdBonePose } from "./MmdPoseBridge";

function tracks(bytes: Uint8Array): Map<string, Array<{ frame: number; pose: MmdBonePose }>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(50, true);
  const out = new Map<string, Array<{ frame: number; pose: MmdBonePose }>>();
  for (let i = 0; i < count; i++) {
    const o = 54 + i * 111;
    const field = bytes.subarray(o, o + 15);
    const end = field.indexOf(0);
    const name = new TextDecoder("shift_jis").decode(field.subarray(0, end < 0 ? field.length : end));
    const list = out.get(name) ?? [];
    list.push({
      frame: view.getUint32(o + 15, true),
      pose: {
        pos: [view.getFloat32(o + 19, true), view.getFloat32(o + 23, true), view.getFloat32(o + 27, true)],
        quat: [view.getFloat32(o + 31, true), view.getFloat32(o + 35, true),
               view.getFloat32(o + 39, true), view.getFloat32(o + 43, true)],
      },
    });
    out.set(name, list);
  }
  for (const list of out.values()) list.sort((a, b) => a.frame - b.frame);
  return out;
}

const VMD = createMmdIdleBootstrapVmd();
const TRACKS = tracks(VMD);
const degOf = (pose: MmdBonePose) =>
  THREE.MathUtils.radToDeg(new THREE.Quaternion().angleTo(new THREE.Quaternion(...pose.quat).normalize()));

test("it drives the whole standing body with standard MMD bone names only", () => {
  assert.deepEqual([...TRACKS.keys()].sort(),
    ["センター", "上半身", "上半身2", "右ひじ", "右腕", "左ひじ", "左腕", "ำ".replace("ำ", "頭"), "首"].sort());
});

test("the arms hang down the whole time, never drifting toward a T", () => {
  for (const bone of ["左腕", "右腕"]) {
    const angles = TRACKS.get(bone)!.map((k) => degOf(k.pose));
    assert.ok(Math.min(...angles) > 25, `${bone} 最小只有 ${Math.min(...angles).toFixed(1)}°，手臂抬起来了`);
    assert.ok(Math.max(...angles) < 45, `${bone} 最大到了 ${Math.max(...angles).toFixed(1)}°，垂手过头了`);
  }
});

test("the body actually moves enough to be seen and to stir the physics", () => {
  const center = TRACKS.get("センター")!.map((k) => k.pose.pos[0]);
  assert.ok(Math.max(...center) - Math.min(...center) > 0.4, "重心左右转移的幅度太小，看不出来");
  const chest = TRACKS.get("上半身2")!.map((k) => degOf(k.pose));
  assert.ok(Math.max(...chest) > 0.8, "呼吸幅度太小");
  const head = TRACKS.get("頭")!.map((k) => degOf(k.pose));
  assert.ok(Math.max(...head) > 2.5, `转头幅度只有 ${Math.max(...head).toFixed(1)}°，看不出在张望`);
});

test("looking around is occasional, not a metronome", () => {
  const angles = TRACKS.get("頭")!.map((k) => degOf(k.pose));
  const peak = Math.max(...angles);
  const quiet = angles.filter((a) => a < peak * 0.25).length / angles.length;
  assert.ok(quiet > 0.5, `只有 ${(quiet * 100).toFixed(0)}% 的时间头是基本不动的，太闹腾`);
});

test("the last frame matches the first, so the long loop wraps without a jump", () => {
  const first = readVmdFirstPose(VMD);
  for (const [bone, list] of TRACKS) {
    const tail = list[list.length - 1]!.pose;
    const head = first.get(bone)!;
    const gap = THREE.MathUtils.radToDeg(
      new THREE.Quaternion(...head.quat).normalize().angleTo(new THREE.Quaternion(...tail.quat).normalize()));
    assert.ok(gap < 0.5, `${bone} 首尾差 ${gap.toFixed(2)}°`);
    assert.ok(Math.abs(head.pos[0] - tail.pos[0]) < 0.01, `${bone} 首尾位移对不上`);
  }
});

test("every keyframe carries a valid unit quaternion", () => {
  for (const [bone, list] of TRACKS) {
    for (const key of list) {
      const len = Math.hypot(...key.pose.quat);
      assert.ok(Math.abs(len - 1) < 1e-3, `${bone} 第 ${key.frame} 帧的四元数长度是 ${len}`);
    }
  }
});

test("the loop is long enough not to read as a repeat, without bloating the file", () => {
  assert.ok(MMD_IDLE_BOOTSTRAP_SECONDS >= 180, "太短会听出循环节");
  assert.ok(VMD.byteLength < 3 * 1024 * 1024, `${(VMD.byteLength / 1048576).toFixed(1)}MB 太大了，装载会变慢`);
  assert.equal(readVmdBoneNameBytes(VMD).size, TRACKS.size);
});

test("the body never goes still, not even at the seam", () => {
  const chest = TRACKS.get("上半身2")!;
  const window = Math.ceil(chest.length / 60);
  for (let start = 0; start + window < chest.length; start += window) {
    const slice = chest.slice(start, start + window).map((k) => degOf(k.pose));
    const span = Math.max(...slice) - Math.min(...slice);
    assert.ok(span > 0.2, `第 ${start} 帧附近呼吸几乎停了（幅度 ${span.toFixed(2)}°）`);
  }
});

test("the two arms never move in perfect lockstep", () => {
  const left = TRACKS.get("左腕")!.map((k) => degOf(k.pose));
  const right = TRACKS.get("右腕")!.map((k) => degOf(k.pose));
  const diffs = left.map((v, i) => Math.abs(v - right[i]!));
  assert.ok(Math.max(...diffs) > 1, `左右腕最大只差 ${Math.max(...diffs).toFixed(2)}°，等于在镜像`);
});

test("weight shifts happen occasionally on top of the slow drift", () => {
  const x = TRACKS.get("センター")!.map((k) => k.pose.pos[0]);
  const peak = Math.max(...x.map(Math.abs));
  const typical = [...x.map(Math.abs)].sort((a, b) => a - b)[Math.floor(x.length / 2)]!;
  assert.ok(peak > typical * 2.2, `换脚幅度 ${peak.toFixed(2)} 相对日常漂移 ${typical.toFixed(2)} 不够突出`);
});

test("nothing in the idle moves faster than a person standing still", () => {
  for (const [bone, list] of TRACKS) {
    let worst = 0;
    for (let i = 1; i < list.length; i++) {
      const dt = (list[i]!.frame - list[i - 1]!.frame) / 30;
      const moved = THREE.MathUtils.radToDeg(
        new THREE.Quaternion(...list[i - 1]!.pose.quat).normalize()
          .angleTo(new THREE.Quaternion(...list[i]!.pose.quat).normalize()));
      worst = Math.max(worst, moved / dt);
    }
    assert.ok(worst < 12, `${bone} 最快 ${worst.toFixed(1)}°/s，待机不该这么急`);
  }
});
