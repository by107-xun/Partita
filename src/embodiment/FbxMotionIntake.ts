import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import type { FbxMotionIntakePayload } from "../../shared/embodiment/AssetCapabilities";
import {
  ASSET_CONTROL_SCANNER,
  ASSET_CONTROL_SCANNER_VERSION,
  scanFbxAnimationClips,
} from "./AnimationAssetScanner";
import { snapshotSourceHumanoid } from "./HumanoidRetargeter";

function disposeParsedObject(root: THREE.Object3D): void {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    mesh.geometry?.dispose?.();
    const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const material of materials) {
      const values = material as unknown as Record<string, unknown>;
      for (const value of Object.values(values)) if (value instanceof THREE.Texture) value.dispose();
      material.dispose();
    }
  });
}

export async function inspectFbxMotion(file: File, modelId?: string): Promise<FbxMotionIntakePayload> {
  const buffer = await file.arrayBuffer();
  const parsed = new FBXLoader().parse(buffer, "");
  try {
    const clips = parsed.animations ?? [];
    const scannedAt = new Date().toISOString();
    const profiles = scanFbxAnimationClips(clips, scannedAt);
    if (!profiles.length) throw new Error("这个 FBX 中没有带动画轨道的 AnimationClip");
    return {
      schemaVersion: 1,
      ...(modelId ? { modelId } : {}),
      originalFileName: file.name,
      profiles,
      sourceSkeleton: snapshotSourceHumanoid(parsed),
      scanner: ASSET_CONTROL_SCANNER,
      scannerVersion: ASSET_CONTROL_SCANNER_VERSION,
    };
  } finally {
    disposeParsedObject(parsed);
  }
}
