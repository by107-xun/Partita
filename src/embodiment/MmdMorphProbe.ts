import * as THREE from "three";

export interface MmdRuntimeMorph {
  name?: string;
  englishName?: string;
  type?: string;
  groupOffsets?: ReadonlyArray<{ morphIndex: number; weight: number }>;
  flipOffsets?: ReadonlyArray<{ morphIndex: number; weight: number }>;
}

export interface MorphLeaf {
  name: string;
  factor: number;
}

const WRITABLE_TYPES = new Set(["vertex", "uv", "uv1", "uv2", "uv3", "uv4", "material"]);

export function expandGroupMorphs(morphs: ReadonlyArray<MmdRuntimeMorph>): Map<string, MorphLeaf[]> {
  const out = new Map<string, MorphLeaf[]>();
  const nameOf = (index: number) => morphs[index]?.name || morphs[index]?.englishName || "";

  const walk = (index: number, factor: number, acc: Map<string, number>, seen: Set<number>): void => {
    const morph = morphs[index];
    if (!morph) return;
    const children = morph.type === "group" ? morph.groupOffsets
      : morph.type === "flip" ? morph.flipOffsets : undefined;
    if (!children) {
      if (!WRITABLE_TYPES.has(morph.type ?? "")) return;
      const name = nameOf(index);
      if (name) acc.set(name, (acc.get(name) ?? 0) + factor);
      return;
    }
    if (seen.has(index)) return;
    seen.add(index);
    for (const child of children) walk(child.morphIndex, factor * child.weight, acc, seen);
    seen.delete(index);
  };

  morphs.forEach((morph, index) => {
    if (morph.type !== "group" && morph.type !== "flip") return;
    const acc = new Map<string, number>();
    walk(index, 1, acc, new Set());
    const name = nameOf(index);
    if (name && acc.size) out.set(name, [...acc].map(([leaf, factor]) => ({ name: leaf, factor })));
  });
  return out;
}

export function readRuntimeMorphs(root: { traverse(fn: (node: any) => void): void }): MmdRuntimeMorph[] {
  let found: MmdRuntimeMorph[] = [];
  root.traverse((node: any) => {
    const morphs = node?.userData?.mmdMorphs;
    if (Array.isArray(morphs) && morphs.length > found.length) found = morphs;
  });
  return found;
}

interface UvTarget { index: number; verts: Uint32Array; du: Float32Array; dv: Float32Array }
interface UvMesh {
  attr: { array: ArrayLike<number> & { [i: number]: number }; needsUpdate: boolean };
  base: Float32Array;
  targets: UvTarget[];
  influences: number[];
}

const UV_SNAP = 0.5;

function sparseUvTarget(index: number, attr: { array: ArrayLike<number>; count: number }): UvTarget | undefined {
  const verts: number[] = [], du: number[] = [], dv: number[] = [];
  for (let j = 0; j < attr.count; j++) {
    const a = attr.array[j * 2] ?? 0, b = attr.array[j * 2 + 1] ?? 0;
    if (a === 0 && b === 0) continue;
    verts.push(j); du.push(a); dv.push(b);
  }
  return verts.length ? { index, verts: Uint32Array.from(verts), du: Float32Array.from(du), dv: Float32Array.from(dv) } : undefined;
}

export class MmdMorphWriter {
  private readonly slots = new Map<string, Array<{ influences: number[]; index: number }>>();
  private readonly expansion: Map<string, MorphLeaf[]>;
  private pending = new Map<string, number>();
  private touched = new Set<string>();
  private readonly uvMeshes: UvMesh[] = [];
  private uvSignature = "";
  readonly total: number;
  readonly uvTargets: number;

  constructor(root: { traverse(fn: (node: any) => void): void }, expansion?: Map<string, MorphLeaf[]>) {
    this.expansion = expansion ?? new Map();
    let total = 0;
    let uvTargets = 0;
    const seenGeometry = new Set<unknown>();
    root.traverse((node: any) => {
      const dict: Record<string, number> | undefined = node.morphTargetDictionary;
      const influences: number[] | undefined = node.morphTargetInfluences;
      if (!dict || !influences) return;
      for (const [name, index] of Object.entries(dict)) {
        total++;
        const targets = this.slots.get(name) ?? [];
        targets.push({ influences, index });
        this.slots.set(name, targets);
      }
      const geometry = node.geometry;
      const attr = geometry?.attributes?.uv;
      const morphUv = geometry?.morphAttributes?.uv;
      if (!attr || !morphUv?.length || seenGeometry.has(geometry)) return;
      seenGeometry.add(geometry);
      const sparse: UvTarget[] = [];
      for (let i = 0; i < morphUv.length; i++) {
        const t = sparseUvTarget(i, morphUv[i]);
        if (t) sparse.push(t);
      }
      if (!sparse.length) return;
      uvTargets += sparse.length;
      this.uvMeshes.push({ attr, base: Float32Array.from(attr.array), targets: sparse, influences });
    });
    this.total = total;
    this.uvTargets = uvTargets;
  }

  has(name: string): boolean { return this.slots.has(name); }
  names(): string[] { return [...this.slots.keys()]; }

  leaves(name: string): MorphLeaf[] {
    return this.expansion.get(name) ?? [{ name, factor: 1 }];
  }

  add(name: string, value: number): boolean {
    if (!this.slots.has(name)) return false;
    for (const leaf of this.leaves(name)) {
      if (!this.slots.has(leaf.name)) continue;
      this.pending.set(leaf.name, (this.pending.get(leaf.name) ?? 0) + leaf.factor * value);
    }
    return true;
  }

  flush(): void {
    for (const [name, value] of this.pending) this.set(name, value);
    for (const name of this.touched) if (!this.pending.has(name)) this.set(name, 0);
    this.touched = new Set(this.pending.keys());
    this.pending.clear();
    this.applyUv();
  }

  clear(): void { this.pending.clear(); this.flush(); }

  private applyUv(): void {
    if (!this.uvMeshes.length) return;
    let signature = "";
    for (const mesh of this.uvMeshes) {
      for (const target of mesh.targets) {
        if ((mesh.influences[target.index] ?? 0) >= UV_SNAP) signature += `${target.index},`;
      }
      signature += "|";
    }
    if (signature === this.uvSignature) return;
    this.uvSignature = signature;
    for (const mesh of this.uvMeshes) {
      const uv = mesh.attr.array as unknown as Float32Array;
      uv.set(mesh.base);
      for (const target of mesh.targets) {
        if ((mesh.influences[target.index] ?? 0) < UV_SNAP) continue;
        for (let k = 0; k < target.verts.length; k++) {
          const v = target.verts[k]! * 2;
          uv[v] = (uv[v] ?? 0) + (target.du[k] ?? 0);
          uv[v + 1] = (uv[v + 1] ?? 0) + (target.dv[k] ?? 0);
        }
      }
      mesh.attr.needsUpdate = true;
    }
  }

  private set(name: string, value: number): void {
    const v = Math.max(0, Math.min(1, value));
    for (const target of this.slots.get(name) ?? []) target.influences[target.index] = v;
  }
}

export const VISIBLE_MIN_PIXELS = 4;
const BLINK_CONTROL = ["まばたき", "またたき", "blink", "Blink"];
const HEALTHY_CONTROL_PIXELS = 200;

export interface MorphRegion { minX: number; minY: number; maxX: number; maxY: number }

export interface MorphProbeResult {
  scores: Map<string, number>;
  regions: Map<string, MorphRegion>;
  invisible: Set<string>;
  trusted: boolean;
  reason: string;
  preview?: { pixels: Uint8Array; size: number };
}

export function probeMorphVisibility(options: {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  root: THREE.Object3D;
  writer: MmdMorphWriter;
  names: readonly string[];
  size?: number;
  keepPreview?: boolean;
}): MorphProbeResult {
  const { renderer, scene, root, writer, names } = options;
  const size = options.size ?? 512;
  const scores = new Map<string, number>();
  const regions = new Map<string, MorphRegion>();
  const invisible = new Set<string>();
  const candidates = names.filter((name) => writer.has(name));
  if (!candidates.length) return { scores, regions, invisible, trusted: false, reason: "模型里一个候选 morph 都没有" };

  const target = new THREE.WebGLRenderTarget(size, size);
  const previousTarget = renderer.getRenderTarget();
  const previousScissorTest = renderer.getScissorTest();
  const previousScissor = renderer.getScissor(new THREE.Vector4());
  const previousViewport = renderer.getViewport(new THREE.Vector4());
  const camera = wholeModelCamera(root);
  const buffer = new Uint8Array(size * size * 4);
  const baseline = new Uint8Array(size * size * 4);

  const shoot = (into: Uint8Array): void => {
    renderer.setRenderTarget(target);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, size, size);
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, size, size, into);
  };

  try {
    writer.clear();
    shoot(baseline);
    frameToModel(camera, baseline, size);
    shoot(baseline);
    for (const name of candidates) {
      writer.add(name, 1);
      writer.flush();
      shoot(buffer);
      const changed = changedBounds(baseline, buffer, size);
      scores.set(name, changed.count);
      if (changed.count) regions.set(name, changed);
      writer.flush();
    }
  } catch (error) {
    return { scores, regions, invisible, trusted: false, reason: error instanceof Error ? error.message : String(error) };
  } finally {
    writer.clear();
    renderer.setRenderTarget(previousTarget);
    renderer.setViewport(previousViewport);
    renderer.setScissor(previousScissor);
    renderer.setScissorTest(previousScissorTest);
    target.dispose();
  }

  const blink = BLINK_CONTROL.find((name) => writer.has(name));
  const control = blink ? scores.get(blink) ?? 0 : Math.max(0, ...scores.values());
  const trusted = control >= HEALTHY_CONTROL_PIXELS;
  if (trusted) for (const [name, score] of scores) if (score < VISIBLE_MIN_PIXELS) invisible.add(name);
  return {
    scores, regions, invisible, trusted,
    preview: options.keepPreview ? { pixels: baseline, size } : undefined,
    reason: trusted
      ? `对照组改动 ${control} 像素，量得准`
      : `对照组只改动 ${control} 像素，这一发多半没渲染出东西，结果不采信`,
  };
}

function wholeModelCamera(root: THREE.Object3D): THREE.PerspectiveCamera {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const center = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
  const size = box.isEmpty() ? new THREE.Vector3(1, 1, 1) : box.getSize(new THREE.Vector3());
  const span = Math.max(size.x, size.y, 1e-3) * 2.4;
  const camera = new THREE.PerspectiveCamera(30, 1, span * 0.001, span * 50);
  camera.position.set(center.x, center.y, center.z + span / (2 * Math.tan((30 * Math.PI) / 180 / 2)) + size.z);
  camera.lookAt(center);
  camera.updateMatrixWorld(true);
  return camera;
}

function frameToModel(camera: THREE.PerspectiveCamera, pixels: Uint8Array, size: number): boolean {
  const opaque = pixels[3]! > 8
    ? (i: number) => pixels[i]! !== pixels[0]! || pixels[i + 1]! !== pixels[1]! || pixels[i + 2]! !== pixels[2]!
    : (i: number) => pixels[i + 3]! > 8;
  let minX = size, minY = size, maxX = -1, maxY = -1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!opaque((y * size + x) * 4)) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < minX || maxY < minY) return false;
  const side = Math.min(Math.max(maxX - minX, maxY - minY) * 1.06, size);
  const clamp = (v: number) => Math.max(0, Math.min(size - side, v));
  const x = clamp((minX + maxX) / 2 - side / 2);
  const bottom = clamp((minY + maxY) / 2 - side / 2);
  camera.setViewOffset(size, size, x, size - bottom - side, side, side);
  camera.updateMatrixWorld(true);
  return true;
}

function changedBounds(a: Uint8Array, b: Uint8Array, size: number): MorphRegion & { count: number } {
  let minX = size, minY = size, maxX = -1, maxY = -1, count = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const d = Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!);
      if (d <= 8) continue;
      count++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return { minX, minY, maxX, maxY, count };
}

export function regionOverlap(a: MorphRegion | undefined, b: MorphRegion | undefined): number {
  if (!a || !b) return 0;
  const w = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX) + 1;
  const h = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY) + 1;
  if (w <= 0 || h <= 0) return 0;
  const areaA = (a.maxX - a.minX + 1) * (a.maxY - a.minY + 1);
  const areaB = (b.maxX - b.minX + 1) * (b.maxY - b.minY + 1);
  return (w * h) / Math.max(1, Math.min(areaA, areaB));
}
