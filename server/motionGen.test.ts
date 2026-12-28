import assert from "node:assert/strict";
import { test } from "node:test";
import { validateMotionSpec, validateVmdIdleSpec } from "./motionGen";

function armsOnly(extra: Record<string, Array<{ t: number; r: [number, number, number] }>> = {}) {
  return {
    name: "wave",
    duration: 3,
    tracks: {
      leftUpperArm: [{ t: 0, r: [0, 0, -70] }, { t: 3, r: [0, 0, -70] }],
      rightUpperArm: [{ t: 0, r: [0, 0, 70] }, { t: 3, r: [0, 0, 70] }],
      ...extra,
    },
  };
}

test("a clip that only animates the arms is flagged for torso and lower body", () => {
  const { spec, issues } = validateMotionSpec(armsOnly());
  assert.ok(spec, "只写手臂仍然是可用的动作，不该整条否掉");
  const text = issues.map((item) => item.message).join(" / ");
  assert.match(text, /躯干/);
  assert.match(text, /下半身/);
  assert.ok(issues.every((item) => item.level === "warn"), "这是提醒不是拒绝");
});

test("a whole-body clip passes without those warnings", () => {
  const { spec, issues } = validateMotionSpec(armsOnly({
    chest: [{ t: 0, r: [0, 0, 0] }, { t: 1.5, r: [2, 0, 1] }, { t: 3, r: [0, 0, 0] }],
    hips: [{ t: 0, r: [0, 0, 0] }, { t: 1.5, r: [0, 3, 2] }, { t: 3, r: [0, 0, 0] }],
  }));
  assert.ok(spec);
  const text = issues.map((item) => item.message).join(" / ");
  assert.doesNotMatch(text, /躯干|下半身/);
});

test("missing coverage is reported, never silently backfilled", () => {
  const { spec } = validateMotionSpec(armsOnly());
  assert.ok(spec);
  assert.equal(Object.keys(spec.tracks).sort().join(), "leftUpperArm,rightUpperArm");
});

test("obviously broken specs are rejected rather than warned", () => {
  assert.equal(validateMotionSpec(null).spec, undefined);
  assert.equal(validateMotionSpec({ duration: 3 }).spec, undefined, "缺 tracks");
  assert.equal(validateMotionSpec({ duration: 999, tracks: {} }).spec, undefined, "时长离谱");
  assert.equal(validateMotionSpec({ duration: 3, tracks: { nonsense: [{ t: 0, r: [0, 0, 0] }] } }).spec, undefined,
    "全是未知骨骼 = 没有有效轨道");
});

test("MMD arm neutral of zero is corrected — zero means arms held out in a T", () => {
  const { spec, issues } = validateVmdIdleSpec({
    name: "idle",
    durationFrames: 60,
    tracks: {
      "左腕": [{ frame: 0, r: [0, 0, 0] }, { frame: 30, r: [0, 0, -40] }, { frame: 60, r: [0, 0, 0] }],
      "右腕": [{ frame: 0, r: [0, 0, 0] }, { frame: 30, r: [0, 0, 40] }, { frame: 60, r: [0, 0, 0] }],
    },
  });
  assert.ok(spec, "动作本身是好的，坏的只是中性值，不该整条否掉");
  assert.equal(spec.tracks["左腕"]![0].r![2], -32, "首帧要补成自然垂手，不是 0");
  assert.equal(spec.tracks["左腕"]![2].r![2], -32, "尾帧同样");
  assert.equal(spec.tracks["右腕"]![0].r![2], 32, "右臂反号");
  assert.equal(spec.tracks["左腕"]![1].r![2], -40, "中性附近的幅度不该被钳");
  assert.match(issues.map((item) => item.message).join(" "), /不是中性/);
});

test("MMD idle amplitude is capped around the bone neutral, not around zero", () => {
  const { spec } = validateVmdIdleSpec({
    name: "idle", durationFrames: 60,
    tracks: { "左腕": [{ frame: 0, r: [0, 0, -32] }, { frame: 30, r: [0, 0, -99] }, { frame: 60, r: [0, 0, -32] }] },
  });
  assert.ok(spec);
  assert.equal(spec.tracks["左腕"]![1].r![2], -47, "应该钳到中性 -32 减去 15，而不是 -15");
});
