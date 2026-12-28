import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { cancelDelaySec, deadZoneNudge, findCancelPoints, measureClipStillness } from "./ThreeClipStillness";

function track(angles: number[]): THREE.QuaternionKeyframeTrack {
  const times: number[] = [];
  const values: number[] = [];
  const q = new THREE.Quaternion();
  angles.forEach((angle, index) => {
    times.push(+(index / 30).toFixed(6));
    q.setFromEuler(new THREE.Euler(0, angle, 0));
    values.push(q.x, q.y, q.z, q.w);
  });
  return new THREE.QuaternionKeyframeTrack("Bone.quaternion", times, values);
}

function clipOf(angles: number[]): THREE.AnimationClip {
  return new THREE.AnimationClip("test", (angles.length - 1) / 30, [track(angles)]);
}

function still(n: number): number[] { return new Array(n).fill(0); }
function moving(n: number): number[] { return Array.from({ length: n }, (_, i) => (i + 1) * 0.05); }

test("a clip that starts and ends parked reports both dead spans", () => {
  const angles = [...still(9), ...moving(30), ...new Array(9).fill(30 * 0.05)];
  const { leadInSec, tailSec } = measureClipStillness(clipOf(angles));
  assert.ok(leadInSec > 0.15 && leadInSec < 0.45, `开头静止段应该被量出来，实际 ${leadInSec}`);
  assert.ok(tailSec > 0.15 && tailSec < 0.45, `结尾静止段应该被量出来，实际 ${tailSec}`);
});

test("a clip that moves the whole way through is never trimmed", () => {
  const { leadInSec, tailSec } = measureClipStillness(clipOf(moving(60)));
  assert.equal(leadInSec, 0);
  assert.equal(tailSec, 0);
});

test("a completely static clip is not treated as all dead space", () => {
  const { leadInSec, tailSec } = measureClipStillness(clipOf(still(60)));
  assert.equal(leadInSec, 0);
  assert.equal(tailSec, 0);
});

test("trimming is capped so a slow clip does not get gutted", () => {
  const angles = [...still(40), ...moving(10), ...still(40)];
  const clip = clipOf(angles);
  const { leadInSec, tailSec } = measureClipStillness(clip);
  assert.ok(leadInSec <= clip.duration * 0.3 + 1e-6, "开头裁剪要封顶");
  assert.ok(tailSec <= clip.duration * 0.3 + 1e-6, "结尾裁剪要封顶");
  assert.ok(leadInSec + tailSec < clip.duration, "无论如何不能把整条裁光");
});

test("clips without rotation tracks or too short to sample report nothing", () => {
  for (const clip of [new THREE.AnimationClip("empty", 3, []), clipOf(still(2))]) {
    const { leadInSec, tailSec } = measureClipStillness(clip);
    assert.equal(leadInSec, 0, clip.name);
    assert.equal(tailSec, 0, clip.name);
  }
});

function waveAngles(): number[] {
  const out: number[] = [];
  for (let cycle = 0; cycle < 2; cycle++) {
    for (let i = 0; i < 15; i++) out.push(Math.sin((i / 15) * Math.PI) * 1.2);
  }
  out.push(0);
  return out;
}

test("★★★ 挥手这种「走出去又回来」的片段，谷底就是可打断点", () => {
  const points = findCancelPoints(clipOf(waveAngles()));
  assert.ok(points.length >= 1, `该找到至少一个谷底，实际 ${JSON.stringify(points)}`);
  assert.ok(points.some((t) => Math.abs(t - 0.5) < 0.12),
    `0.5s 附近那次「手放下来」该被找出来，实际 ${JSON.stringify(points)}`);
});

test("★★★ 一路走不回头的片段没有可打断点 —— 宁可没有，也别给个假的", () => {
  assert.deepEqual(findCancelPoints(clipOf(moving(60))), []);
});

test("★★ 门槛从片段自己身上量 —— 不设常数", () => {
  const base = findCancelPoints(clipOf(waveAngles()));
  const scaled = findCancelPoints(clipOf(waveAngles().map((a) => a * 0.25)));
  assert.deepEqual(scaled, base, "缩放整条片段不该改变可打断点的位置");
});

test("★ 整条几乎不动的片段不给候选 —— 那不是「有谷底」，是这条没内容", () => {
  assert.deepEqual(findCancelPoints(clipOf(still(40))), []);
});

test("★ 太短/没有四元数轨道的一律空", () => {
  assert.deepEqual(findCancelPoints(new THREE.AnimationClip("empty", 1, [])), []);
  assert.deepEqual(findCancelPoints(clipOf([0, 0.1])), []);
});

test("★ 挨得太近的候选只留一个", () => {
  const points = findCancelPoints(clipOf(waveAngles()));
  for (let i = 1; i < points.length; i++) {
    assert.ok(points[i]! - points[i - 1]! >= 0.25 - 1e-9,
      `候选挨太近：${points[i - 1]} 和 ${points[i]}`);
  }
});

test("★★★ 等不到就【硬打断】—— 绝不能因为找不到好时机把主人晾着", () => {
  assert.equal(cancelDelaySec([5.0], 0.2, 0.4), 0, "下一个谷底在 4.8 秒后，超出愿意等的 0.4 秒 → 立刻打断");
  assert.equal(cancelDelaySec([], 0.2, 0.4), 0, "压根没有谷底 → 立刻打断");
  assert.equal(cancelDelaySec([1.0], 0.2, 0), 0, "不愿意等 → 立刻打断");
});

test("★★ 够得着就等到那个谷底", () => {
  assert.ok(Math.abs(cancelDelaySec([0.5, 1.0], 0.2, 0.4) - 0.3) < 1e-9);
});

test("★★ 已经过去的谷底不算数", () => {
  assert.ok(Math.abs(cancelDelaySec([0.1, 0.5], 0.2, 0.4) - 0.3) < 1e-9, "0.1 已经过去了，该看 0.5");
});

test("★ 第一个够不着，后面的更够不着（表是升序的）", () => {
  assert.equal(cancelDelaySec([2.0, 2.1], 0.2, 0.4), 0);
});

function multiBoneClip(angles: number[], bones: number, noiseDeg: number): THREE.AnimationClip {
  const tracks: THREE.QuaternionKeyframeTrack[] = [track(angles)];
  for (let b = 1; b < bones; b++) {
    const jitter = angles.map((_, i) => THREE.MathUtils.degToRad(noiseDeg) * Math.sin(i * 12.9898 + b));
    const times: number[] = [];
    const values: number[] = [];
    const q = new THREE.Quaternion();
    jitter.forEach((angle, index) => {
      times.push(+(index / 30).toFixed(6));
      q.setFromEuler(new THREE.Euler(0, angle, 0));
      values.push(q.x, q.y, q.z, q.w);
    });
    tracks.push(new THREE.QuaternionKeyframeTrack(`Bone${b}.quaternion`, times, values));
  }
  return new THREE.AnimationClip("multi", (angles.length - 1) / 30, tracks);
}

test("★★★ 55 根骨的全身片段，静止段照样量得出来 —— 求和会被骨头数量淹掉", () => {
  const angles = [...still(9), ...moving(30), ...new Array(9).fill(30 * 0.05)];
  const { leadInSec, tailSec } = measureClipStillness(multiBoneClip(angles, 55, 0.05));
  assert.ok(leadInSec > 0.15, `开头静止段必须量得出来，实际 ${leadInSec}（0 = 又被噪声淹了）`);
  assert.ok(tailSec > 0.15, `结尾静止段必须量得出来，实际 ${tailSec}`);
});

test("★★ 骨头数量【不许】影响判定 —— 同一段动作，1 根和 55 根要给同样的结论", () => {
  const angles = [...still(9), ...moving(30), ...new Array(9).fill(30 * 0.05)];
  const one = measureClipStillness(clipOf(angles));
  const many = measureClipStillness(multiBoneClip(angles, 55, 0.05));
  assert.equal(many.leadInSec, one.leadInSec, "开头：多骨和单骨结论必须一致");
  assert.equal(many.tailSec, one.tailSec, "结尾：多骨和单骨结论必须一致");
});

test("★★ 真有一根骨头在动，就不算静止 —— 别为了不被噪声淹而变得迟钝", () => {
  const angles = moving(60);
  const { leadInSec, tailSec } = measureClipStillness(multiBoneClip(angles, 55, 0));
  assert.equal(leadInSec, 0);
  assert.equal(tailSec, 0);
});

const STILL_SPAN = { leadInSec: 0.2, tailSec: 1.17, trackCount: 52, quietestStepDeg: 0.086 };

test("★★★ 落在开头死区里 → 挪到动的内容上", () => {
  assert.equal(deadZoneNudge(0, 10, STILL_SPAN), 0.2, "reset() 之后就是 0，正在死区正中间");
  assert.equal(deadZoneNudge(0.1, 10, STILL_SPAN), 0.2);
});

test("★★★ 落在结尾死区里 → 也挪回动的内容开头", () => {
  assert.equal(deadZoneNudge(9.5, 10, STILL_SPAN), 0.2, "结尾 1.17s 是不动的");
});

test("★★★ 已经在动的内容上 → 一个字都别动（返回 null）", () => {
  assert.equal(deadZoneNudge(0.2, 10, STILL_SPAN), null, "刚好在边界上算「动」");
  assert.equal(deadZoneNudge(5, 10, STILL_SPAN), null);
  assert.equal(deadZoneNudge(8.82, 10, STILL_SPAN), null, "结尾死区前一瞬");
});

test("★★ 循环播了很多圈：按周期取模，别把 37.5 当成越界", () => {
  assert.equal(deadZoneNudge(30, 10, STILL_SPAN), 0.2, "第 4 圈的 0 秒，还是死区");
  assert.equal(deadZoneNudge(35, 10, STILL_SPAN), null, "第 4 圈的 5 秒，在动");
});

test("★★ 动的内容比开头死区还短 → 不挪。挪过去也没东西可看", () => {
  const mostlyDead = { leadInSec: 3, tailSec: 8, trackCount: 52, quietestStepDeg: 0 };
  assert.equal(deadZoneNudge(0, 10, mostlyDead), null, "10−8=2 秒，还比不上开头那 3 秒");
  const noDead = { leadInSec: 0, tailSec: 0, trackCount: 52, quietestStepDeg: 0.5 };
  assert.equal(deadZoneNudge(0, 10, noDead), null, "根本没有死区");
});

test("★★★ 正好卡在 leadIn 边界上不许被误判 —— 归一化的浮点坑", () => {
  assert.equal(deadZoneNudge(STILL_SPAN.leadInSec, 10, STILL_SPAN), null);
});

test("★ 后面几圈的同一位置可能差一个浮点 epsilon —— 无害，但要说清楚", () => {
  const to = deadZoneNudge(10 + STILL_SPAN.leadInSec, 10, STILL_SPAN);
  if (to !== null) {
    assert.ok(Math.abs(to - STILL_SPAN.leadInSec) < 1e-9, `就算挪，也只挪到同一个位置，实际 ${to}`);
  }
});

test("★ 坏输入不许算飞", () => {
  assert.equal(deadZoneNudge(1, 0, STILL_SPAN), null);
  assert.equal(deadZoneNudge(NaN, 10, STILL_SPAN), null);
  assert.equal(deadZoneNudge(-3, 10, STILL_SPAN), null, "−3 补一个周期是 7，那儿正在动");
  assert.equal(deadZoneNudge(-0.5, 10, STILL_SPAN), 0.2, "−0.5 补一个周期是 9.5，落在结尾死区");
});
