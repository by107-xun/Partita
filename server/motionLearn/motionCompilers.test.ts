import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildVmdSpecFromFrames,
  buildVrmaSpecFromFrames,
  compileLive2dMotion3FromFrames,
  compileVmdFromFrames,
  compileVrmaFromFrames,
  simplifyCurveRDP,
  type ExtractedVideoMotionFrame,
} from "./motionCompilers";
import { MMD_NEUTRAL_Z } from "../motionGen";

function makeSampleFrames(count = 20): ExtractedVideoMotionFrame[] {
  const frames: ExtractedVideoMotionFrame[] = [];
  for (let i = 0; i < count; i++) {
    const t = i * 0.15;
    const wave = Math.sin(t * 3.0);
    frames.push({
      t,
      pose: {
        head: [wave * 6, wave * 12, wave * 8],
        spine: [wave * 3, wave * 5, wave * 4],
        leftUpperArm: [0, 0, -70],
        leftLowerArm: [0, 0, 8],
        rightUpperArm: [10, 20, -45 + wave * 25],
        rightLowerArm: [0, -25, -55 + wave * 18],
        hipsY: wave * 0.03,
      },
      face: {
        angleX: wave * 15,
        angleY: wave * 5,
        angleZ: wave * 10,
        bodyAngleX: wave * 4,
        bodyAngleY: wave * 2,
        bodyAngleZ: wave * 5,
        eyeLOpen: i === 6 ? 0.1 : 1.0,
        eyeROpen: i === 6 ? 0.1 : 1.0,
        mouthOpen: Math.max(0, wave * 0.4),
        browLY: wave * 0.3,
        browRY: wave * 0.3,
        smile: 0.7,
      },
    });
  }
  return frames;
}

test("🎬 VRMA 编译器：生成合法 glTF/VRMA 二进制且首尾回归自然垂手", () => {
  const frames = makeSampleFrames(18);
  const spec = buildVrmaSpecFromFrames(frames, { name: "test_wave" });
  assert.ok(spec.duration > 2.5);
  assert.deepEqual(spec.tracks.leftUpperArm[0].r, [0, 0, -70]);
  assert.deepEqual(spec.tracks.rightUpperArm[0].r, [0, 0, 70]);
  assert.deepEqual(spec.tracks.rightUpperArm.at(-1)?.r, [0, 0, 70]);

  const buf = compileVrmaFromFrames(frames, { name: "test_wave" });
  assert.ok(buf.length > 500, "VRMA 二进制不能为空");
  assert.equal(buf.subarray(0, 4).toString("ascii"), "glTF");
});

test("🎎 VMD 编译器：生成合法 Vocaloid Motion Data 且严格对齐 MMD_NEUTRAL_Z 垂手零点", () => {
  const frames = makeSampleFrames(16);
  const spec = buildVmdSpecFromFrames(frames, { name: "TestWave" });
  assert.deepEqual(spec.tracks["左腕"][0].rotation, [0, 0, MMD_NEUTRAL_Z["左腕"]]);
  assert.deepEqual(spec.tracks["右腕"][0].rotation, [0, 0, MMD_NEUTRAL_Z["右腕"]]);
  assert.deepEqual(spec.tracks["右腕"].at(-1)?.rotation, [0, 0, MMD_NEUTRAL_Z["右腕"]]);

  const buf = compileVmdFromFrames(frames, { name: "TestWave" });
  assert.ok(buf.length > 200);
  assert.equal(buf.subarray(0, 25).toString("ascii"), "Vocaloid Motion Data 0002");
});

test("🎭 Live2D motion3 编译器 + RDP 曲线压缩：输出标准 Cubism3 JSON 且压缩率显著", () => {
  const flatPts: [number, number][] = Array.from({ length: 30 }, (_, i) => [i * 0.1, i * 0.2]);
  const compressed = simplifyCurveRDP(flatPts, 0.1);
  assert.equal(compressed.length, 2);

  const frames = makeSampleFrames(22);
  const motion = compileLive2dMotion3FromFrames(frames);
  assert.equal(motion.Version, 3);
  assert.equal(motion.Meta.CurveCount, motion.Curves.length);
  assert.ok(motion.Curves.some((c) => c.Id === "ParamAngleX"));
  assert.ok(motion.Curves.some((c) => c.Id === "ParamBodyAngleZ"));
  assert.ok(motion.Curves.some((c) => c.Id === "ParamEyeLOpen"));
  for (const c of motion.Curves) {
    assert.equal((c.Segments.length - 2) % 3, 0, `${c.Id} 段长度应符合 Cubism 线性段契约`);
  }
});
