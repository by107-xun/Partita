import * as THREE from "three";
import {
  TRANSITION_DEGREES_PER_SECOND, TRANSITION_MAX_SECONDS, TRANSITION_MIN_SECONDS,
  inertialDecay, transitionSecondsFor,
} from "./inertialization";

export interface MmdBonePose {
  pos: readonly [number, number, number];
  quat: readonly [number, number, number, number];
}

export const MMD_REST_POSE: MmdBonePose = Object.freeze({
  pos: Object.freeze([0, 0, 0]) as readonly [number, number, number],
  quat: Object.freeze([0, 0, 0, 1]) as readonly [number, number, number, number],
});

type Vec3 = readonly [number, number, number];

export function localRestPosition(absolute: Vec3 | undefined, parentAbsolute: Vec3 | undefined): Vec3 {
  const [ax, ay, az] = absolute ?? [0, 0, 0];
  const [px, py, pz] = parentAbsolute ?? [0, 0, 0];
  return [ax - px, ay - py, -(az - pz)];
}

export function vmdPoseFromThreeBone(
  position: { x: number; y: number; z: number },
  quaternion: { x: number; y: number; z: number; w: number },
  restLocal: Vec3,
): MmdBonePose {
  return {
    pos: [position.x - restLocal[0], position.y - restLocal[1], -(position.z - restLocal[2])],
    quat: [-quaternion.x, -quaternion.y, quaternion.z, quaternion.w],
  };
}

const VMD_HEADER_BYTES = 30;
const VMD_MODEL_NAME_BYTES = 20;
const VMD_BONE_COUNT_OFFSET = VMD_HEADER_BYTES + VMD_MODEL_NAME_BYTES;
const VMD_BONE_FRAME_BYTES = 111;
const VMD_BONE_NAME_BYTES = 15;
const DEFAULT_INTERPOLATION = [
  20, 20, 20, 20, 20, 20, 20, 20, 107, 107, 107, 107, 107, 107, 107, 107,
  20, 20, 20, 20, 20, 20, 20, 107, 107, 107, 107, 107, 107, 107, 107, 0,
  20, 20, 20, 20, 20, 20, 107, 107, 107, 107, 107, 107, 107, 107, 0, 0,
  20, 20, 20, 20, 20, 107, 107, 107, 107, 107, 107, 107, 107, 0, 0, 0,
];

export {
  TRANSITION_DEGREES_PER_SECOND as BRIDGE_DEGREES_PER_SECOND,
  TRANSITION_MIN_SECONDS as BRIDGE_MIN_SECONDS,
  TRANSITION_MAX_SECONDS as BRIDGE_MAX_SECONDS,
  transitionSecondsFor as bridgeSecondsFor,
};

export const MMD_FPS = 30;

export const VMD_DEFAULT_INTERPOLATION: readonly number[] = Object.freeze(DEFAULT_INTERPOLATION);

function decodeName(field: Uint8Array): string {
  const end = field.indexOf(0);
  const slice = field.subarray(0, end < 0 ? field.length : end);
  try {
    return new TextDecoder("shift_jis").decode(slice);
  } catch {
    return new TextDecoder("utf-8").decode(slice);
  }
}

function forEachBoneFrame(
  bytes: Uint8Array,
  visit: (name: string, frame: number, offset: number, view: DataView) => void,
): void {
  if (bytes.length < VMD_BONE_COUNT_OFFSET + 4) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(VMD_BONE_COUNT_OFFSET, true);
  let offset = VMD_BONE_COUNT_OFFSET + 4;
  for (let index = 0; index < count; index++) {
    if (offset + VMD_BONE_FRAME_BYTES > bytes.length) break;
    const name = decodeName(bytes.subarray(offset, offset + VMD_BONE_NAME_BYTES));
    visit(name, view.getUint32(offset + VMD_BONE_NAME_BYTES, true), offset, view);
    offset += VMD_BONE_FRAME_BYTES;
  }
}

export function readVmdFirstPose(bytes: Uint8Array): Map<string, MmdBonePose> {
  const earliest = new Map<string, number>();
  const pose = new Map<string, MmdBonePose>();
  forEachBoneFrame(bytes, (name, frame, offset, view) => {
    const seen = earliest.get(name);
    if (seen !== undefined && seen <= frame) return;
    earliest.set(name, frame);
    pose.set(name, {
      pos: [view.getFloat32(offset + 19, true), view.getFloat32(offset + 23, true), view.getFloat32(offset + 27, true)],
      quat: [
        view.getFloat32(offset + 31, true), view.getFloat32(offset + 35, true),
        view.getFloat32(offset + 39, true), view.getFloat32(offset + 43, true),
      ],
    });
  });
  return pose;
}

export function readVmdBoneNameBytes(bytes: Uint8Array): Map<string, Uint8Array> {
  const names = new Map<string, Uint8Array>();
  forEachBoneFrame(bytes, (name, _frame, offset) => {
    if (!name || names.has(name)) return;
    names.set(name, bytes.slice(offset, offset + VMD_BONE_NAME_BYTES));
  });
  return names;
}

export interface MmdBoneGap {
  bone: string;
  degrees: number;
}

export function posePositionGaps(
  from: ReadonlyMap<string, MmdBonePose>,
  to: ReadonlyMap<string, MmdBonePose>,
): MmdBoneGap[] {
  const gaps: MmdBoneGap[] = [];
  for (const name of new Set([...from.keys(), ...to.keys()])) {
    const one = from.get(name) ?? MMD_REST_POSE;
    const other = to.get(name) ?? MMD_REST_POSE;
    const dx = one.pos[0] - other.pos[0], dy = one.pos[1] - other.pos[1], dz = one.pos[2] - other.pos[2];
    gaps.push({ bone: name, degrees: Math.sqrt(dx * dx + dy * dy + dz * dz) });
  }
  return gaps.sort((x, y) => y.degrees - x.degrees);
}

export function poseGaps(
  from: ReadonlyMap<string, MmdBonePose>,
  to: ReadonlyMap<string, MmdBonePose>,
): MmdBoneGap[] {
  const a = new THREE.Quaternion();
  const b = new THREE.Quaternion();
  const gaps: MmdBoneGap[] = [];
  for (const name of new Set([...from.keys(), ...to.keys()])) {
    const one = from.get(name) ?? MMD_REST_POSE;
    const other = to.get(name) ?? MMD_REST_POSE;
    a.set(one.quat[0], one.quat[1], one.quat[2], one.quat[3]).normalize();
    b.set(other.quat[0], other.quat[1], other.quat[2], other.quat[3]).normalize();
    gaps.push({ bone: name, degrees: THREE.MathUtils.radToDeg(a.angleTo(b)) });
  }
  return gaps.sort((x, y) => y.degrees - x.degrees);
}

export function poseGapDegrees(
  from: ReadonlyMap<string, MmdBonePose>,
  to: ReadonlyMap<string, MmdBonePose>,
): number {
  return poseGaps(from, to)[0]?.degrees ?? 0;
}

function bridgeProgress(t: number): number {
  return 1 - inertialDecay(1, 0, t, 1);
}

export function buildBridgeVmd(
  nameBytes: ReadonlyMap<string, Uint8Array>,
  from: ReadonlyMap<string, MmdBonePose>,
  to: ReadonlyMap<string, MmdBonePose>,
  frames: number,
): Uint8Array {
  const span = Math.max(1, Math.round(frames));
  const bones = [...nameBytes.keys()];
  const total = VMD_BONE_COUNT_OFFSET + 4 + bones.length * (span + 1) * VMD_BONE_FRAME_BYTES + 4 * 5;
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  let offset = 0;

  const ascii = (text: string, width: number) => {
    for (let i = 0; i < width; i++) bytes[offset + i] = i < text.length ? text.charCodeAt(i) : 0;
    offset += width;
  };
  ascii("Vocaloid Motion Data 0002", VMD_HEADER_BYTES);
  ascii("PartitaBridge", VMD_MODEL_NAME_BYTES);
  view.setUint32(offset, bones.length * (span + 1), true); offset += 4;

  const a = new THREE.Quaternion();
  const b = new THREE.Quaternion();
  const mixed = new THREE.Quaternion();
  for (const name of bones) {
    const start = from.get(name) ?? MMD_REST_POSE;
    const end = to.get(name) ?? MMD_REST_POSE;
    a.set(start.quat[0], start.quat[1], start.quat[2], start.quat[3]).normalize();
    b.set(end.quat[0], end.quat[1], end.quat[2], end.quat[3]).normalize();
    for (let frame = 0; frame <= span; frame++) {
      const k = frame === 0 ? 0 : frame === span ? 1 : bridgeProgress(frame / span);
      bytes.set(nameBytes.get(name)!, offset); offset += VMD_BONE_NAME_BYTES;
      view.setUint32(offset, frame, true); offset += 4;
      for (let axis = 0; axis < 3; axis++) {
        view.setFloat32(offset, start.pos[axis] + (end.pos[axis] - start.pos[axis]) * k, true);
        offset += 4;
      }
      mixed.copy(a).slerp(b, k);
      for (const v of [mixed.x, mixed.y, mixed.z, mixed.w]) { view.setFloat32(offset, v, true); offset += 4; }
      bytes.set(DEFAULT_INTERPOLATION, offset);
      offset += 64;
    }
  }
  for (let i = 0; i < 5; i++) { view.setUint32(offset, 0, true); offset += 4; }
  return bytes;
}
