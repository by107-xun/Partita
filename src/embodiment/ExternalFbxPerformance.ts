import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import type { VRM } from "@pixiv/three-vrm";
import { AVATAR_PORT } from "../../shared/protocol";
import type {
  AssetControlProfile,
  MotionAssetCatalogEntry,
  RetargetedMotionCachePayload,
} from "../../shared/embodiment/AssetCapabilities";
import { MOTION_RETARGET_VERSION } from "../../shared/embodiment/MotionRetarget";
import { scanAnimationClip } from "./AnimationAssetScanner";
import {
  deserializeRuntimeClip,
  buildHumanoidRetarget,
  serializeRuntimeClip,
  snapshotSourceHumanoid,
  snapshotTargetHumanoid,
} from "./HumanoidRetargeter";
import { loadMotionAssetCatalog } from "./MotionAssetCatalog";
import {
  type LoadedExternalAuthoredPerformance,
  IDLE_BASE_CLAIMS,
  VRMA_AUTHORED_PERFORMANCE_CLAIMS,
} from "./ExternalVrmaPerformance";
import {
  planThreeAuthoredPerformance,
  prepareThreeAuthoredPerformanceClip,
} from "./ThreeAuthoredPerformance";
import { THREE_BASELINE_BONES } from "./ThreeNaturalBaseline";

function disposeParsedObject(root: THREE.Object3D): void {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    mesh.geometry?.dispose?.();
    const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const material of materials) material.dispose();
  });
}

async function cacheDerivedMotion(payload: RetargetedMotionCachePayload): Promise<void> {
  const response = await fetch(`http://localhost:${AVATAR_PORT}/__cache_retargeted_motion`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(await response.text());
}

async function loadRetargetCache(modelId: string): Promise<Map<string, RetargetedMotionCachePayload[]>> {
  const byAsset = new Map<string, RetargetedMotionCachePayload[]>();
  try {
    const response = await fetch(`http://localhost:${AVATAR_PORT}/__retargeted_motions?modelId=${encodeURIComponent(modelId)}`);
    if (!response.ok) return byAsset;
    const payload = await response.json() as { items?: RetargetedMotionCachePayload[] };
    for (const item of payload.items ?? []) {
      const list = byAsset.get(item.sourceSha256) ?? [];
      list.push(item);
      byAsset.set(item.sourceSha256, list);
    }
  } catch (error) {
    console.warn("[3D FBX performance] retarget cache unavailable; rebuilding", error);
  }
  return byAsset;
}

function performancesFromCache(
  entry: MotionAssetCatalogEntry,
  modelId: string,
  cached: readonly RetargetedMotionCachePayload[],
): LoadedExternalAuthoredPerformance[] {
  const loaded: LoadedExternalAuthoredPerformance[] = [];
  for (const item of cached) {
    if (item.retargetVersion !== MOTION_RETARGET_VERSION) continue;
    const clip = deserializeRuntimeClip(item.clip);
    const profile = item.controlProfile;
    const prepared = prepareThreeAuthoredPerformanceClip(clip, planThreeAuthoredPerformance({
      modelId, actionId: `prepare:${profile.profileId}`, profile,
      claims: VRMA_AUTHORED_PERFORMANCE_CLAIMS,
      availableBaselineBones: THREE_BASELINE_BONES,
    }));
    if (!prepared.clip) continue;
    const basePrepared = prepareThreeAuthoredPerformanceClip(clip, planThreeAuthoredPerformance({
      modelId, actionId: `prepare-base:${profile.profileId}`, profile,
      claims: IDLE_BASE_CLAIMS,
      availableBaselineBones: THREE_BASELINE_BONES,
    }));
    loaded.push({
      clip: prepared.clip,
      ...(basePrepared.clip ? { baseClip: basePrepared.clip } : {}),
      profile,
      plan: item.plan,
      sourceAssetId: entry.source.assetId,
      sourceLabel: entry.source.originalFileName,
      sourceFormat: "fbx",
      fidelity: "retargeted_derived",
      semanticActions: [...(entry.binding.semanticActions ?? [])],
      fingerCoverage: item.plan.fingerCoverage ?? {
        left: { sourceAvailableBones: 0, targetAvailableBones: 0, authoredTracks: 0, mappedTracks: 0, mappedBones: 0, ratio: 0, state: "absent" },
        right: { sourceAvailableBones: 0, targetAvailableBones: 0, authoredTracks: 0, mappedTracks: 0, mappedBones: 0, ratio: 0, state: "absent" },
        clipHasFingerTracks: false,
      },
      diagnostics: {
        sourceTrackCount: item.clip.tracks.length,
        runtimeTrackCount: prepared.clip.tracks.length,
        protectedTracks: [],
        warnings: ["从重定向缓存还原，未重跑重定向"],
      },
    });
  }
  return loaded;
}

async function loadEntry(
  entry: MotionAssetCatalogEntry,
  modelId: string,
  vrm: VRM,
): Promise<LoadedExternalAuthoredPerformance[]> {
  const response = await fetch(entry.sourceUrl.startsWith("http")
    ? entry.sourceUrl
    : `http://localhost:${AVATAR_PORT}${entry.sourceUrl}`);
  if (!response.ok) throw new Error(`FBX source request failed (${response.status})`);
  const parsed = new FBXLoader().parse(await response.arrayBuffer(), "");
  const loaded: LoadedExternalAuthoredPerformance[] = [];
  try {
    const targetSkeleton = snapshotTargetHumanoid(vrm.humanoid);
    const sourceSkeleton = entry.sourceSkeleton ?? snapshotSourceHumanoid(parsed);
    const performanceProfiles = entry.profiles.filter((profile) => profile.motionClass === "authored_performance");
    for (let clipIndex = 0; clipIndex < performanceProfiles.length; clipIndex++) {
      const catalogProfile = performanceProfiles[clipIndex];
      const sourceClip = parsed.animations.find((clip) => clip.name === catalogProfile.clipName);
      if (!sourceClip) continue;
      const result = await buildHumanoidRetarget({
        sourceAssetId: entry.source.assetId,
        sourceSha256: entry.source.sha256,
        clipIndex,
        sourceClip,
        sourceSkeleton,
        targetModelId: modelId,
        targetSkeleton,
        trackPolicy: {
          allowedRegions: ["hips", "torso", "head_neck", "arms_hands", "legs"],
          hipsRootPolicy: "block_translation_and_root_rotation",
        },
      });
      if (!result.clip || !result.plan.executable) {
        console.warn("[3D FBX performance] low-coverage retarget rejected", result.plan);
        continue;
      }
      const profile: AssetControlProfile = {
        ...scanAnimationClip(result.clip, "fbx"),
        sourceAssetId: entry.source.assetId,
        sourceLabel: entry.source.originalFileName,
        motionClass: "authored_performance",
        normalization: {
          skeletonNamespace: "vrm_humanoid",
          sourceUpAxis: "y",
          sourceUnitScaleToMeters: 1,
          rootMotionPolicy: "preserve",
          trackBindingsNormalized: true,
        },
      };
      const plan = planThreeAuthoredPerformance({
        modelId,
        actionId: `prepare:${profile.profileId}`,
        profile,
        claims: VRMA_AUTHORED_PERFORMANCE_CLAIMS,
        availableBaselineBones: THREE_BASELINE_BONES,
      });
      const prepared = prepareThreeAuthoredPerformanceClip(result.clip, plan);
      if (!prepared.clip) {
        console.warn("[3D FBX performance] protected preparation rejected the retargeted clip", plan.warnings);
        continue;
      }
      const basePrepared = prepareThreeAuthoredPerformanceClip(result.clip, planThreeAuthoredPerformance({
        modelId,
        actionId: `prepare-base:${profile.profileId}`,
        profile,
        claims: IDLE_BASE_CLAIMS,
        availableBaselineBones: THREE_BASELINE_BONES,
      }));
      loaded.push({
        clip: prepared.clip,
        ...(basePrepared.clip ? { baseClip: basePrepared.clip } : {}),
        profile,
        plan: result.plan,
        sourceAssetId: entry.source.assetId,
        sourceLabel: entry.source.originalFileName,
        sourceFormat: "fbx",
        fidelity: "retargeted_derived",
        semanticActions: [...(entry.binding.semanticActions ?? [])],
        fingerCoverage: result.plan.fingerCoverage ?? {
          left: { sourceAvailableBones: 0, targetAvailableBones: 0, authoredTracks: 0, mappedTracks: 0, mappedBones: 0, ratio: 0, state: "absent" },
          right: { sourceAvailableBones: 0, targetAvailableBones: 0, authoredTracks: 0, mappedTracks: 0, mappedBones: 0, ratio: 0, state: "absent" },
          clipHasFingerTracks: false,
        },
        diagnostics: {
          sourceTrackCount: sourceClip.tracks.length,
          runtimeTrackCount: prepared.clip.tracks.length,
          protectedTracks: [...plan.protectedTracks],
          warnings: [...result.plan.warnings, ...plan.warnings],
        },
      });
      void cacheDerivedMotion({
        schemaVersion: 1,
        sourceAssetId: entry.source.assetId,
        sourceSha256: entry.source.sha256,
        targetModelId: modelId,
        targetHumanoidSignature: result.plan.target.humanoidSignature,
        retargetVersion: result.plan.retargetVersion,
        plan: result.plan,
        clip: serializeRuntimeClip(prepared.clip),
        controlProfile: profile,
      }).catch((error) => console.warn("[3D FBX performance] derived cache write failed and can be rebuilt", error));
    }
  } finally {
    disposeParsedObject(parsed);
  }
  return loaded;
}

export async function loadExternalFbxPerformances(
  modelId: string,
  vrm: VRM,
): Promise<LoadedExternalAuthoredPerformance[]> {
  const entries = (await loadMotionAssetCatalog(modelId)).filter((entry) =>
    entry.source.format === "fbx"
      && entry.profiles.some((profile) => profile.motionClass === "authored_performance"));
  const cache = await loadRetargetCache(modelId);
  let hits = 0;
  const settled = await Promise.allSettled(entries.map((entry) => {
    const cached = cache.get(entry.source.sha256);
    if (cached?.length) {
      const fromCache = performancesFromCache(entry, modelId, cached);
      if (fromCache.length) { hits++; return Promise.resolve(fromCache); }
    }
    return loadEntry(entry, modelId, vrm);
  }));
  if (entries.length) console.log(`[3D FBX performance] ${hits}/${entries.length} 条命中重定向缓存，其余现算`);
  const loaded: LoadedExternalAuthoredPerformance[] = [];
  for (let index = 0; index < settled.length; index++) {
    const result = settled[index];
    if (result.status === "fulfilled") loaded.push(...result.value);
    else console.warn("[3D FBX performance] source load failed; capability will fall back safely", entries[index]?.source.assetId, result.reason);
  }
  return loaded;
}
