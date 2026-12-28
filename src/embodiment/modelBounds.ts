import * as THREE from "three";

type MeasurableMesh = THREE.Mesh & {
  isSkinnedMesh?: boolean;
  boundingBox?: THREE.Box3 | null;
  computeBoundingBox?: () => void;
};

export function measurePosedBounds(root: THREE.Object3D): THREE.Box3 {
  root.updateWorldMatrix(true, true);
  const box = new THREE.Box3().makeEmpty();
  const part = new THREE.Box3();
  let measured = false;

  root.traverse((node) => {
    const mesh = node as MeasurableMesh;
    if (!mesh.isMesh) return;
    if (mesh.isSkinnedMesh && typeof mesh.computeBoundingBox === "function") {
      mesh.boundingBox = null;
      mesh.computeBoundingBox();
      if (!mesh.boundingBox) return;
      part.copy(mesh.boundingBox);
    } else {
      const geometry = mesh.geometry;
      if (!geometry) return;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      if (!geometry.boundingBox) return;
      part.copy(geometry.boundingBox);
    }
    box.union(part.applyMatrix4(mesh.matrixWorld));
    measured = true;
  });

  return measured ? box : new THREE.Box3().setFromObject(root);
}

const HEAD_SAMPLE_BUDGET = 4000;

export interface HeadWidthMeasure {
  width: number;
  sampled: number;
}

type SkinnedLike = THREE.Mesh & {
  isSkinnedMesh?: boolean;
  boundingBox?: THREE.Box3 | null;
  applyBoneTransform?: (index: number, target: THREE.Vector3) => THREE.Vector3;
};

export function measureHeadWidth(root: THREE.Object3D, headWorldY: number): HeadWidthMeasure {
  if (!Number.isFinite(headWorldY)) return { width: 0, sampled: 0 };
  root.updateWorldMatrix(true, true);
  const v = new THREE.Vector3();
  let minX = Infinity;
  let maxX = -Infinity;
  let sampled = 0;

  root.traverse((node) => {
    const mesh = node as SkinnedLike;
    if (!mesh.isMesh || !mesh.visible) return;
    const position = mesh.geometry?.attributes?.position as THREE.BufferAttribute | undefined;
    if (!position || position.count <= 0) return;
    if (mesh.boundingBox) {
      const worldBox = mesh.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
      if (worldBox.max.y < headWorldY) return;
    }
    const stride = Math.max(1, Math.ceil(position.count / HEAD_SAMPLE_BUDGET));
    for (let i = 0; i < position.count; i += stride) {
      v.fromBufferAttribute(position, i);
      if (mesh.isSkinnedMesh && typeof mesh.applyBoneTransform === "function") mesh.applyBoneTransform(i, v);
      v.applyMatrix4(mesh.matrixWorld);
      if (v.y < headWorldY) continue;
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
      sampled++;
    }
  });

  return sampled > 0 ? { width: Math.max(0, maxX - minX), sampled } : { width: 0, sampled: 0 };
}
