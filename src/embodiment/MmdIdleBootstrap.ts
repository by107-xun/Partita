import { VMD_DEFAULT_INTERPOLATION } from "./MmdPoseBridge";

const BONE_BYTES = {
  center:    [0x83, 0x5a, 0x83, 0x93, 0x83, 0x5e, 0x81, 0x5b],
  upperBody: [0x8f, 0xe3, 0x94, 0xbc, 0x90, 0x67],
  chest:     [0x8f, 0xe3, 0x94, 0xbc, 0x90, 0x67, 0x32],
  neck:      [0x8e, 0xf1],
  head:      [0x93, 0xaa],
  leftArm:   [0x8d, 0xb6, 0x98, 0x72],
  rightArm:  [0x89, 0x45, 0x98, 0x72],
  leftElbow: [0x8d, 0xb6, 0x82, 0xd0, 0x82, 0xb6],
  rightElbow:[0x89, 0x45, 0x82, 0xd0, 0x82, 0xb6],
} as const;

interface BoneKey {
  bone: keyof typeof BONE_BYTES;
  frame: number;
  position: [number, number, number];
  rotation: [number, number, number, number];
}

const IDENTITY: [number, number, number, number] = [0, 0, 0, 1];

function eulerQuat(xDeg: number, yDeg: number, zDeg: number): [number, number, number, number] {
  const hx = (xDeg * Math.PI) / 360, hy = (yDeg * Math.PI) / 360, hz = (zDeg * Math.PI) / 360;
  const cx = Math.cos(hx), sx = Math.sin(hx);
  const cy = Math.cos(hy), sy = Math.sin(hy);
  const cz = Math.cos(hz), sz = Math.sin(hz);
  return [
    sx * cy * cz + cx * sy * sz,
    cx * sy * cz - sx * cy * sz,
    cx * cy * sz - sx * sy * cz,
    cx * cy * cz + sx * sy * sz,
  ];
}

function wave(t: number, cycles: number, phase: number): number {
  return Math.sin((t / TOTAL_SECONDS) * cycles * Math.PI * 2 + phase);
}

function burst(t: number, cycles: number, phase: number): number {
  const w = wave(t, cycles, phase);
  return w <= 0 ? 0 : w * w * w;
}

const FPS = 30;
const KEY_STEP = 5;
const TOTAL_SECONDS = 5 * 60;

const ARM_REST_Z = 32;
const ELBOW_REST_Z = 6;

function idleKeys(): BoneKey[] {
  const keys: BoneKey[] = [];
  const lastFrame = TOTAL_SECONDS * FPS;
  for (let frame = 0; frame <= lastFrame; frame += KEY_STEP) {
    const t = frame / FPS;

    const breath = wave(t, 74, 0);
    const shift = wave(t, 9, 0.7) * 0.75 + wave(t, 5, 2.1) * 0.25;
    const settle = burst(t, 7, 0.3) - burst(t, 4, 1.9);

    keys.push({
      bone: "center", frame,
      position: [shift * 0.36 + settle * 0.34, breath * 0.16, 0],
      rotation: IDENTITY,
    });
    keys.push({
      bone: "upperBody", frame,
      position: [0, 0, 0],
      rotation: eulerQuat(breath * 1.7, settle * 1.0, -(shift * 1.0 + settle * 0.8)),
    });
    keys.push({
      bone: "chest", frame,
      position: [0, 0, 0],
      rotation: eulerQuat(wave(t, 74, 0.5) * 1.6, 0, -shift * 0.6),
    });

    const glanceY = (burst(t, 17, 0.0) - burst(t, 13, 2.4)) * 9.0;
    const glanceX = (burst(t, 11, 1.2) - 0.35) * 2.2;
    keys.push({ bone: "neck", frame, position: [0, 0, 0], rotation: eulerQuat(glanceX * 0.4, glanceY * 0.45, 0) });
    keys.push({ bone: "head", frame, position: [0, 0, 0], rotation: eulerQuat(glanceX * 0.6, glanceY * 0.55, 0) });

    const armSway = wave(t, 22, 0.9) * 2.6 + wave(t, 9, 2.0) * 1.4 + shift * 1.2;
    keys.push({ bone: "leftArm", frame, position: [0, 0, 0], rotation: eulerQuat(0, 0, -(ARM_REST_Z + armSway + wave(t, 11, 0.4) * 1.1)) });
    keys.push({ bone: "rightArm", frame, position: [0, 0, 0], rotation: eulerQuat(0, 0, ARM_REST_Z + armSway + wave(t, 15, 2.6) * 1.1) });
    keys.push({ bone: "leftElbow", frame, position: [0, 0, 0], rotation: eulerQuat(0, 0, -(ELBOW_REST_Z + wave(t, 17, 1.7) * 2.0)) });
    keys.push({ bone: "rightElbow", frame, position: [0, 0, 0], rotation: eulerQuat(0, 0, ELBOW_REST_Z + wave(t, 20, 0.2) * 2.0) });
  }
  return keys;
}

export function createMmdIdleBootstrapVmd(): Uint8Array {
  const keys = idleKeys();
  const HEADER = 30, MODEL_NAME = 20, KEY_SIZE = 111;
  const total = HEADER + MODEL_NAME + 4 + keys.length * KEY_SIZE + 4 * 5;
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  let offset = 0;

  const ascii = (text: string, width: number) => {
    for (let i = 0; i < width; i++) bytes[offset + i] = i < text.length ? text.charCodeAt(i) : 0;
    offset += width;
  };

  ascii("Vocaloid Motion Data 0002", HEADER);
  ascii("PartitaIdle", MODEL_NAME);
  view.setUint32(offset, keys.length, true); offset += 4;

  for (const key of keys) {
    const name: readonly number[] = BONE_BYTES[key.bone];
    for (let i = 0; i < 15; i++) bytes[offset + i] = i < name.length ? name[i] : 0;
    offset += 15;
    view.setUint32(offset, key.frame, true); offset += 4;
    for (const v of key.position) { view.setFloat32(offset, v, true); offset += 4; }
    for (const v of key.rotation) { view.setFloat32(offset, v, true); offset += 4; }
    bytes.set(VMD_DEFAULT_INTERPOLATION, offset);
    offset += 64;
  }

  for (let i = 0; i < 5; i++) { view.setUint32(offset, 0, true); offset += 4; }
  return bytes;
}

export const MMD_IDLE_BOOTSTRAP_SECONDS = TOTAL_SECONDS;
