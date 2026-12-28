import { buildVRMA, type VrmaMotionSpec } from "../../src/embodiment/vrmaBuilder";
import { buildVMD, type VmdBoneKey, type VmdSpec } from "../../src/embodiment/vmdWriter";
import { MMD_NEUTRAL_Z } from "../motionGen";

export interface ExtractedPoseFrame {
  head: [number, number, number];
  spine: [number, number, number];
  leftUpperArm: [number, number, number];
  leftLowerArm: [number, number, number];
  rightUpperArm: [number, number, number];
  rightLowerArm: [number, number, number];
  hipsY: number;
}

export interface ExtractedFaceFrame {
  angleX: number;
  angleY: number;
  angleZ: number;
  bodyAngleX: number;
  bodyAngleY: number;
  bodyAngleZ: number;
  eyeLOpen: number;
  eyeROpen: number;
  mouthOpen: number;
  browLY: number;
  browRY: number;
  smile: number;
}

export interface ExtractedVideoMotionFrame {
  t: number;
  pose: ExtractedPoseFrame;
  face: ExtractedFaceFrame;
}

export interface Live2dMotion3Curve {
  Target: "Parameter";
  Id: string;
  Segments: number[];
}

export interface Live2dMotion3Json {
  Version: 3;
  Meta: {
    Duration: number;
    Fps: number;
    Loop: boolean;
    AreBeziersRestricted: boolean;
    CurveCount: number;
    TotalSegmentCount: number;
    TotalValueCount: number;
    UserDataCount: number;
    TotalUserDataSize: number;
  };
  Curves: Live2dMotion3Curve[];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

export function simplifyCurveRDP(points: readonly [number, number][], epsilon: number): [number, number][] {
  if (points.length <= 2) return points.map(([t, v]) => [round2(t), round2(v)]);
  const first = points[0];
  const last = points[points.length - 1];
  const dt = last[0] - first[0];
  let maxDist = -1;
  let splitIdx = 0;

  for (let i = 1; i < points.length - 1; i++) {
    const [t, v] = points[i];
    const ratio = dt > 1e-6 ? (t - first[0]) / dt : 0;
    const interp = first[1] + (last[1] - first[1]) * ratio;
    const dist = Math.abs(v - interp);
    if (dist > maxDist) {
      maxDist = dist;
      splitIdx = i;
    }
  }

  if (maxDist > epsilon) {
    const left = simplifyCurveRDP(points.slice(0, splitIdx + 1), epsilon);
    const right = simplifyCurveRDP(points.slice(splitIdx), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [
    [round2(first[0]), round2(first[1])],
    [round2(last[0]), round2(last[1])],
  ];
}

export function buildVrmaSpecFromFrames(
  frames: readonly ExtractedVideoMotionFrame[],
  opts?: { name?: string; loop?: boolean },
): VrmaMotionSpec {
  const leadIn = 0.35;
  const leadOut = 0.4;
  const rawDur = frames.length ? Math.max(0.8, frames[frames.length - 1].t) : 2.0;
  const duration = round2(leadIn + rawDur + leadOut);

  const bones = [
    "hips", "spine", "chest", "neck", "head",
    "leftUpperArm", "leftLowerArm", "rightUpperArm", "rightLowerArm",
  ] as const;
  const tracks: VrmaMotionSpec["tracks"] = {};
  for (const b of bones) tracks[b] = [];

  const neutralFor = (b: string): [number, number, number] => {
    if (b === "leftUpperArm") return [0, 0, -70];
    if (b === "rightUpperArm") return [0, 0, 70];
    return [0, 0, 0];
  };

  for (const b of bones) tracks[b].push({ t: 0, r: neutralFor(b) });

  const hips: Array<{ t: number; p: [number, number, number] }> = [{ t: 0, p: [0, 0, 0] }];
  const happyExpr: Array<{ t: number; w: number }> = [{ t: 0, w: 0 }];
  const blinkExpr: Array<{ t: number; w: number }> = [{ t: 0, w: 0 }];

  for (const f of frames) {
    const t = round2(leadIn + Math.max(0, f.t));
    const p = f.pose;
    tracks.hips.push({ t, r: [0, round2(p.spine[1] * 0.25), round2(-p.spine[2] * 0.2)] });
    tracks.spine.push({ t, r: [round2(p.spine[0] * 0.55), round2(p.spine[1] * 0.5), round2(p.spine[2] * 0.55)] });
    tracks.chest.push({ t, r: [round2(p.spine[0] * 0.45), round2(p.spine[1] * 0.45), round2(p.spine[2] * 0.45)] });
    tracks.neck.push({ t, r: [round2(p.head[0] * 0.35), round2(p.head[1] * 0.35), round2(p.head[2] * 0.35)] });
    tracks.head.push({ t, r: [round2(p.head[0] * 0.65), round2(p.head[1] * 0.65), round2(p.head[2] * 0.65)] });
    tracks.leftUpperArm.push({ t, r: p.leftUpperArm });
    tracks.leftLowerArm.push({ t, r: p.leftLowerArm });
    tracks.rightUpperArm.push({ t, r: p.rightUpperArm });
    tracks.rightLowerArm.push({ t, r: p.rightLowerArm });

    hips.push({ t, p: [0, round2(clamp(p.hipsY, -0.14, 0.14)), 0] });
    happyExpr.push({ t, w: round2(clamp(f.face.smile, 0, 1)) });
    const blink = 1 - Math.min(f.face.eyeLOpen, f.face.eyeROpen);
    blinkExpr.push({ t, w: round2(clamp(blink, 0, 1)) });
  }

  for (const b of bones) tracks[b].push({ t: duration, r: neutralFor(b) });
  hips.push({ t: duration, p: [0, 0, 0] });
  happyExpr.push({ t: duration, w: 0 });
  blinkExpr.push({ t: duration, w: 0 });

  return {
    name: (opts?.name || "learned_motion").slice(0, 32),
    duration,
    loop: opts?.loop === true,
    tracks,
    hips,
    expressions: { happy: happyExpr, blink: blinkExpr },
  };
}

export function compileVrmaFromFrames(
  frames: readonly ExtractedVideoMotionFrame[],
  opts?: { name?: string; loop?: boolean },
): Buffer {
  const spec = buildVrmaSpecFromFrames(frames, opts);
  const ab = buildVRMA(spec);
  return Buffer.from(ab);
}

export function buildVmdSpecFromFrames(
  frames: readonly ExtractedVideoMotionFrame[],
  opts?: { name?: string },
): VmdSpec {
  const FPS = 30;
  const leadInFrames = 10;
  const leadOutFrames = 12;
  const rawDur = frames.length ? Math.max(0.8, frames[frames.length - 1].t) : 2.0;
  const endFrame = leadInFrames + Math.round(rawDur * FPS) + leadOutFrames;

  const tracks: Record<string, VmdBoneKey[]> = {
    "センター": [{ frame: 0, position: [0, 0, 0], rotation: [0, 0, 0] }],
    "上半身": [{ frame: 0, rotation: [0, 0, 0] }],
    "上半身2": [{ frame: 0, rotation: [0, 0, 0] }],
    "首": [{ frame: 0, rotation: [0, 0, 0] }],
    "頭": [{ frame: 0, rotation: [0, 0, 0] }],
    "左腕": [{ frame: 0, rotation: [0, 0, MMD_NEUTRAL_Z["左腕"]] }],
    "右腕": [{ frame: 0, rotation: [0, 0, MMD_NEUTRAL_Z["右腕"]] }],
    "左ひじ": [{ frame: 0, rotation: [0, 0, MMD_NEUTRAL_Z["左ひじ"]] }],
    "右ひじ": [{ frame: 0, rotation: [0, 0, MMD_NEUTRAL_Z["右ひじ"]] }],
  };

  for (const f of frames) {
    const frame = leadInFrames + Math.round(Math.max(0, f.t) * FPS);
    const p = f.pose;
    tracks["センター"].push({ frame, position: [0, round2(clamp(p.hipsY * 1.4, -0.25, 0.25)), 0], rotation: [0, 0, 0] });
    tracks["上半身"].push({ frame, rotation: [round2(clamp(p.spine[0] * 0.5, -18, 18)), round2(clamp(p.spine[1] * 0.5, -24, 24)), round2(clamp(p.spine[2] * 0.5, -18, 18))] });
    tracks["上半身2"].push({ frame, rotation: [round2(clamp(p.spine[0] * 0.4, -15, 15)), round2(clamp(p.spine[1] * 0.4, -20, 20)), round2(clamp(p.spine[2] * 0.4, -15, 15))] });
    tracks["首"].push({ frame, rotation: [round2(clamp(p.head[0] * 0.35, -15, 15)), round2(clamp(p.head[1] * 0.35, -18, 18)), round2(clamp(p.head[2] * 0.35, -15, 15))] });
    tracks["頭"].push({ frame, rotation: [round2(clamp(p.head[0] * 0.65, -24, 24)), round2(clamp(p.head[1] * 0.65, -32, 32)), round2(clamp(p.head[2] * 0.65, -24, 24))] });

    const lArmZ = clamp((p.leftUpperArm[2] + 70) + MMD_NEUTRAL_Z["左腕"], -75, 55);
    const rArmZ = clamp((p.rightUpperArm[2] - 70) + MMD_NEUTRAL_Z["右腕"], -55, 75);
    tracks["左腕"].push({ frame, rotation: [round2(clamp(p.leftUpperArm[0] * 0.6, -55, 55)), round2(clamp(p.leftUpperArm[1] * 0.65, -60, 60)), round2(lArmZ)] });
    tracks["右腕"].push({ frame, rotation: [round2(clamp(p.rightUpperArm[0] * 0.6, -55, 55)), round2(clamp(p.rightUpperArm[1] * 0.65, -60, 60)), round2(rArmZ)] });
    tracks["左ひじ"].push({ frame, rotation: [0, round2(clamp(p.leftLowerArm[1] * 0.6, -65, 65)), round2(clamp(p.leftLowerArm[2] * 0.6 + MMD_NEUTRAL_Z["左ひじ"], -85, 85))] });
    tracks["右ひじ"].push({ frame, rotation: [0, round2(clamp(p.rightLowerArm[1] * 0.6, -65, 65)), round2(clamp(p.rightLowerArm[2] * 0.6 + MMD_NEUTRAL_Z["右ひじ"], -85, 85))] });
  }

  tracks["センター"].push({ frame: endFrame, position: [0, 0, 0], rotation: [0, 0, 0] });
  tracks["上半身"].push({ frame: endFrame, rotation: [0, 0, 0] });
  tracks["上半身2"].push({ frame: endFrame, rotation: [0, 0, 0] });
  tracks["首"].push({ frame: endFrame, rotation: [0, 0, 0] });
  tracks["頭"].push({ frame: endFrame, rotation: [0, 0, 0] });
  tracks["左腕"].push({ frame: endFrame, rotation: [0, 0, MMD_NEUTRAL_Z["左腕"]] });
  tracks["右腕"].push({ frame: endFrame, rotation: [0, 0, MMD_NEUTRAL_Z["右腕"]] });
  tracks["左ひじ"].push({ frame: endFrame, rotation: [0, 0, MMD_NEUTRAL_Z["左ひじ"]] });
  tracks["右ひじ"].push({ frame: endFrame, rotation: [0, 0, MMD_NEUTRAL_Z["右ひじ"]] });

  return { name: (opts?.name || "PartitaLearned").slice(0, 19), tracks };
}

export function compileVmdFromFrames(
  frames: readonly ExtractedVideoMotionFrame[],
  opts?: { name?: string },
): Buffer {
  const spec = buildVmdSpecFromFrames(frames, opts);
  return Buffer.from(buildVMD(spec));
}

export function compileLive2dMotion3FromFrames(
  frames: readonly ExtractedVideoMotionFrame[],
  opts?: { loop?: boolean; fps?: number },
): Live2dMotion3Json {
  const fps = opts?.fps ?? 30;
  const leadIn = 0.25;
  const leadOut = 0.35;
  const rawDur = frames.length ? Math.max(0.8, frames[frames.length - 1].t) : 2.0;
  const duration = round2(leadIn + rawDur + leadOut);

  const paramDefs: Array<{ id: string; neutral: number; eps: number; read: (f: ExtractedVideoMotionFrame) => number }> = [
    { id: "ParamAngleX", neutral: 0, eps: 0.7, read: (f) => clamp(f.face.angleX, -30, 30) },
    { id: "ParamAngleY", neutral: 0, eps: 0.7, read: (f) => clamp(f.face.angleY, -30, 30) },
    { id: "ParamAngleZ", neutral: 0, eps: 0.7, read: (f) => clamp(f.face.angleZ, -30, 30) },
    { id: "ParamBodyAngleX", neutral: 0, eps: 0.4, read: (f) => clamp(f.face.bodyAngleX, -10, 10) },
    { id: "ParamBodyAngleY", neutral: 0, eps: 0.4, read: (f) => clamp(f.face.bodyAngleY, -10, 10) },
    { id: "ParamBodyAngleZ", neutral: 0, eps: 0.4, read: (f) => clamp(f.face.bodyAngleZ, -10, 10) },
    { id: "ParamEyeLOpen", neutral: 1, eps: 0.04, read: (f) => clamp(f.face.eyeLOpen, 0, 1) },
    { id: "ParamEyeROpen", neutral: 1, eps: 0.04, read: (f) => clamp(f.face.eyeROpen, 0, 1) },
    { id: "ParamBrowLY", neutral: 0, eps: 0.05, read: (f) => clamp(f.face.browLY, -1, 1) },
    { id: "ParamBrowRY", neutral: 0, eps: 0.05, read: (f) => clamp(f.face.browRY, -1, 1) },
    { id: "ParamMouthOpenY", neutral: 0, eps: 0.05, read: (f) => clamp(f.face.mouthOpen, 0, 1) },
    { id: "ParamMouthForm", neutral: 0, eps: 0.05, read: (f) => clamp(f.face.smile, -1, 1) },
  ];

  const curves: Live2dMotion3Curve[] = [];
  let totalSegments = 0;
  let totalValues = 0;

  for (const def of paramDefs) {
    const pts: [number, number][] = [[0, def.neutral]];
    for (const f of frames) {
      pts.push([round2(leadIn + Math.max(0, f.t)), round2(def.read(f))]);
    }
    pts.push([duration, def.neutral]);

    const simplified = simplifyCurveRDP(pts, def.eps);
    const segs: number[] = [simplified[0][0], simplified[0][1]];
    for (let i = 1; i < simplified.length; i++) {
      segs.push(0, simplified[i][0], simplified[i][1]);
    }
    curves.push({ Target: "Parameter", Id: def.id, Segments: segs });
    totalSegments += simplified.length - 1;
    totalValues += segs.length;
  }

  return {
    Version: 3,
    Meta: {
      Duration: duration,
      Fps: fps,
      Loop: opts?.loop === true,
      AreBeziersRestricted: true,
      CurveCount: curves.length,
      TotalSegmentCount: totalSegments,
      TotalValueCount: totalValues,
      UserDataCount: 0,
      TotalUserDataSize: 0,
    },
    Curves: curves,
  };
}
