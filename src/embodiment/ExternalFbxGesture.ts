import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import type { VRM } from "@pixiv/three-vrm";
import { AVATAR_PORT } from "../../shared/protocol";
import type {
  AssetControlProfile,
  MotionAssetCatalogEntry,
  RetargetPlan,
  RetargetedMotionCachePayload,
} from "../../shared/embodiment/AssetCapabilities";
import { scanAnimationClip } from "./AnimationAssetScanner";
import {
  buildHumanoidRetarget,
  serializeRuntimeClip,
  snapshotSourceHumanoid,
  snapshotTargetHumanoid,
} from "./HumanoidRetargeter";
import { loadMotionAssetCatalog } from "./MotionAssetCatalog";

export interface LoadedExternalGesture {
  clip: THREE.AnimationClip;
  profile: AssetControlProfile;
  plan: RetargetPlan;
  sourceAssetId: string;
}

function disposeParsedObject(root: THREE.Object3D): void {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    mesh.geometry?.dispose?.();
    const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const material of materials) material.dispose();
  });
}

function gestureCandidate(entry: MotionAssetCatalogEntry): { entry: MotionAssetCatalogEntry; clipName: string; score: number } | undefined {
  if (!entry.sourceSkeleton?.bones.length) return undefined;
  if (/rumba|dance|performance/i.test(entry.source.originalFileName)) return undefined;
  const candidates = entry.profiles
    .filter((profile) => profile.tracks.length > 0)
    .map((profile) => ({
      profile,
      score: /(?:^|[\s|/_-])(?:small[\s_-]?)?wave(?:$|[\s|/_-])/i.test(profile.clipName) ? 100
        : /greet|hello|salute/i.test(profile.clipName) ? 80
          : profile.motionClass === "gesture" ? 60 : 0,
    }))
    .sort((left, right) => right.score - left.score)[0];
  return candidates?.score ? { entry, clipName: candidates.profile.clipName, score: candidates.score } : undefined;
}

async function cacheDerivedMotion(payload: RetargetedMotionCachePayload): Promise<void> {
  const response = await fetch(`http://localhost:${AVATAR_PORT}/__cache_retargeted_motion`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(await response.text());
}

export async function loadExternalFbxGestures(modelId: string, vrm: VRM): Promise<LoadedExternalGesture[]> {
  const selected = (await loadMotionAssetCatalog(modelId))
    .map(gestureCandidate)
    .filter((candidate): candidate is NonNullable<typeof candidate> => Boolean(candidate))
    .sort((left, right) => right.score - left.score)
    .slice(0, 1);
  if (!selected.length) return [];

  const targetSkeleton = snapshotTargetHumanoid(vrm.humanoid);
  const loaded: LoadedExternalGesture[] = [];
  for (const candidate of selected) {
    const sourceResponse = await fetch(`http://localhost:${AVATAR_PORT}${candidate.entry.sourceUrl}`);
    if (!sourceResponse.ok) continue;
    const parsed = new FBXLoader().parse(await sourceResponse.arrayBuffer(), "");
    try {
      const sourceClip = parsed.animations.find((clip) => clip.name === candidate.clipName);
      if (!sourceClip) continue;
      const result = await buildHumanoidRetarget({
        sourceAssetId: candidate.entry.source.assetId,
        sourceSha256: candidate.entry.source.sha256,
        clipIndex: Math.max(0, parsed.animations.indexOf(sourceClip)),
        sourceClip,
        sourceSkeleton: candidate.entry.sourceSkeleton ?? snapshotSourceHumanoid(parsed),
        targetModelId: modelId,
        targetSkeleton,
        trackPolicy: {
          allowedRegions: ["arms_hands"],
          hipsRootPolicy: "block_translation_and_root_rotation",
        },
      });
      if (!result.clip || !result.plan.executable) {
        console.warn("[3D motion binding] Rejected a low-coverage retarget plan", result.plan);
        continue;
      }
      const profile: AssetControlProfile = {
        ...scanAnimationClip(result.clip, "fbx"),
        sourceAssetId: candidate.entry.source.assetId,
        sourceLabel: candidate.entry.source.originalFileName,
        motionClass: "gesture",
        normalization: {
          skeletonNamespace: "vrm_humanoid",
          sourceUpAxis: "y",
          sourceUnitScaleToMeters: 1,
          rootMotionPolicy: "preserve",
          trackBindingsNormalized: true,
        },
      };
      loaded.push({ clip: result.clip, profile, plan: result.plan, sourceAssetId: candidate.entry.source.assetId });
      void cacheDerivedMotion({
        schemaVersion: 1,
        sourceAssetId: candidate.entry.source.assetId,
        sourceSha256: candidate.entry.source.sha256,
        targetModelId: modelId,
        targetHumanoidSignature: result.plan.target.humanoidSignature,
        retargetVersion: result.plan.retargetVersion,
        plan: result.plan,
        clip: serializeRuntimeClip(result.clip),
        controlProfile: profile,
      }).catch((error) => console.warn("[3D motion binding] Derived cache write failed and can be rebuilt", error));
    } finally {
      disposeParsedObject(parsed);
    }
  }
  return loaded;
}
