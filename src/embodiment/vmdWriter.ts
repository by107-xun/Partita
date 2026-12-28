export const VMD_BONE_BYTES: Record<string, number[]> = {
  "センター": [0x83, 0x5a, 0x83, 0x93, 0x83, 0x5e, 0x81, 0x5b],
  "グルーブ": [0x83, 0x4f, 0x83, 0x8b, 0x81, 0x5b, 0x83, 0x75],
  "上半身": [0x8f, 0xe3, 0x94, 0xbc, 0x90, 0x67],
  "上半身2": [0x8f, 0xe3, 0x94, 0xbc, 0x90, 0x67, 0x32],
  "下半身": [0x89, 0xba, 0x94, 0xbc, 0x90, 0x67],
  "首": [0x8e, 0xf1],
  "頭": [0x93, 0xaa],
  "左肩": [0x8d, 0xb6, 0x8c, 0xa8],
  "右肩": [0x89, 0x45, 0x8c, 0xa8],
  "左腕": [0x8d, 0xb6, 0x98, 0x72],
  "右腕": [0x89, 0x45, 0x98, 0x72],
  "左ひじ": [0x8d, 0xb6, 0x82, 0xd0, 0x82, 0xb6],
  "右ひじ": [0x89, 0x45, 0x82, 0xd0, 0x82, 0xb6],
  "左手首": [0x8d, 0xb6, 0x8e, 0xe8, 0x8e, 0xf1],
  "右手首": [0x89, 0x45, 0x8e, 0xe8, 0x8e, 0xf1],
};

export const VMD_BONE_NAMES = Object.keys(VMD_BONE_BYTES);

const LINEAR_INTERPOLATION = [20, 20, 0, 0, 20, 20, 20, 20, 107, 107, 107, 107, 107, 107, 107, 107];

export interface VmdBoneKey {
  frame: number;
  position?: [number, number, number];
  rotation?: [number, number, number];
}

export interface VmdSpec {
  name?: string;
  tracks: Record<string, VmdBoneKey[]>;
}

function eulerToQuaternion([x, y, z]: [number, number, number]): [number, number, number, number] {
  const rad = Math.PI / 180 / 2;
  const cx = Math.cos(x * rad), sx = Math.sin(x * rad);
  const cy = Math.cos(y * rad), sy = Math.sin(y * rad);
  const cz = Math.cos(z * rad), sz = Math.sin(z * rad);
  return [
    sx * cy * cz + cx * sy * sz,
    cx * sy * cz - sx * cy * sz,
    cx * cy * sz + sx * sy * cz,
    cx * cy * cz - sx * sy * sz,
  ];
}

export function buildVMD(spec: VmdSpec): Uint8Array {
  const entries: Array<{ bytes: number[]; key: VmdBoneKey }> = [];
  for (const [bone, keys] of Object.entries(spec.tracks)) {
    const bytes = VMD_BONE_BYTES[bone];
    if (!bytes || !keys?.length) continue;
    for (const key of [...keys].sort((a, b) => a.frame - b.frame)) entries.push({ bytes, key });
  }

  const HEADER = 30, MODEL_NAME = 20, KEY_SIZE = 111;
  const total = HEADER + MODEL_NAME + 4 + entries.length * KEY_SIZE + 4 * 5;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let offset = 0;

  const ascii = (text: string, width: number) => {
    for (let i = 0; i < width; i++) out[offset + i] = i < text.length ? text.charCodeAt(i) : 0;
    offset += width;
  };
  ascii("Vocaloid Motion Data 0002", HEADER);
  ascii((spec.name ?? "Partita").slice(0, 19), MODEL_NAME);
  view.setUint32(offset, entries.length, true); offset += 4;

  for (const { bytes, key } of entries) {
    for (let i = 0; i < 15; i++) out[offset + i] = i < bytes.length ? bytes[i] : 0;
    offset += 15;
    view.setUint32(offset, Math.max(0, Math.round(key.frame)), true); offset += 4;
    const p = key.position ?? [0, 0, 0];
    for (const v of p) { view.setFloat32(offset, v, true); offset += 4; }
    const q = eulerToQuaternion(key.rotation ?? [0, 0, 0]);
    for (const v of q) { view.setFloat32(offset, v, true); offset += 4; }
    for (let i = 0; i < 64; i++) out[offset + i] = LINEAR_INTERPOLATION[i % LINEAR_INTERPOLATION.length];
    offset += 64;
  }
  for (let i = 0; i < 5; i++) { view.setUint32(offset, 0, true); offset += 4; }
  return out;
}
