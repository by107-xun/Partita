import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { VRM } from "@pixiv/three-vrm";
import {
  createVRMAnimationClip,
  VRMAnimationLoaderPlugin,
  type VRMAnimation,
} from "@pixiv/three-vrm-animation";
import type { ActionChannelClaims } from "../../shared/behavior/ActionChannelClaims";
import type { SemanticAction } from "../../shared/behavior/SemanticAction";
import { AVATAR_PORT } from "../../shared/protocol";
import type {
  AssetControlProfile,
  FingerCoverageDiagnostics,
  MotionAssetCatalogEntry,
} from "../../shared/embodiment/AssetCapabilities";
import { scanAnimationClip } from "./AnimationAssetScanner";
import {
  planThreeAuthoredPerformance,
  prepareThreeAuthoredPerformanceClip,
} from "./ThreeAuthoredPerformance";
import { THREE_BASELINE_BONES, type ThreeBaselineBone } from "./ThreeNaturalBaseline";
import { loadMotionAssetCatalog } from "./MotionAssetCatalog";

export const VRMA_AUTHORED_PERFORMANCE_CLAIMS: Readonly<ActionChannelClaims> = Object.freeze({
  gaze: "additive",
  expression: "none",
  posture: "additive",
  gesture: "exclusive",
  spatial: "none",
});

export const IDLE_BASE_CLAIMS: Readonly<ActionChannelClaims> = Object.freeze({
  gaze: "exclusive",
  expression: "none",
  posture: "exclusive",
  gesture: "exclusive",
  spatial: "none",
});

export interface LoadedExternalAuthoredPerformance {
  clip: THREE.AnimationClip;
  baseClip?: THREE.AnimationClip;
  profile: AssetControlProfile;
  sourceAssetId: string;
  sourceLabel: string;
  sourceFormat: "embedded_animation" | "fbx" | "vrma";
  fidelity: "native_authored" | "compatible_authored" | "retargeted_derived";
  semanticActions: SemanticAction[];
  fingerCoverage: FingerCoverageDiagnostics;
  plan?: import("../../shared/embodiment/AssetCapabilities").RetargetPlan;
  diagnostics: {
    sourceTrackCount: number;
    runtimeTrackCount: number;
    protectedTracks: string[];
    warnings: string[];
  };
}

export type LoadedExternalVrmaPerformance = LoadedExternalAuthoredPerformance;

function sideFingerCoverage(
  animation: VRMAnimation,
  clip: THREE.AnimationClip,
  vrm: VRM,
  side: "left" | "right",
): FingerCoverageDiagnostics["left"] {
  const sourceBones = [...animation.humanoidTracks.rotation.keys()].filter((bone) =>
    bone.startsWith(side) && /(?:thumb|index|middle|ring|little)/i.test(bone));
  const targetBones = [
    `${side}ThumbMetacarpal`, `${side}ThumbProximal`, `${side}ThumbDistal`,
    ...["Index", "Middle", "Ring", "Little"].flatMap((finger) => [
      `${side}${finger}Proximal`, `${side}${finger}Intermediate`, `${side}${finger}Distal`,
    ]),
  ].filter((bone) => vrm.humanoid.getNormalizedBoneNode(bone as Parameters<typeof vrm.humanoid.getNormalizedBoneNode>[0]));
  const runtimeTracks = new Set(clip.tracks.map((track) => track.name));
  const mappedBones = sourceBones.filter((bone) => {
    const node = vrm.humanoid.getNormalizedBoneNode(bone);
    return node ? [...runtimeTracks].some((track) => track.startsWith(`${node.name}.`)) : false;
  }).length;
  const ratio = sourceBones.length ? Math.min(1, mappedBones / sourceBones.length) : 0;
  return {
    sourceAvailableBones: sourceBones.length,
    targetAvailableBones: targetBones.length,
    authoredTracks: sourceBones.length,
    mappedTracks: mappedBones,
    mappedBones,
    ratio,
    state: !sourceBones.length ? "absent" : mappedBones === sourceBones.length ? "mapped" : mappedBones ? "partial" : "unmapped",
  };
}

export function fingerCoverageFromVrma(animation: VRMAnimation, clip: THREE.AnimationClip, vrm: VRM): FingerCoverageDiagnostics {
  const left = sideFingerCoverage(animation, clip, vrm, "left");
  const right = sideFingerCoverage(animation, clip, vrm, "right");
  return { left, right, clipHasFingerTracks: left.authoredTracks + right.authoredTracks > 0 };
}

export async function parseVrmaAnimations(buffer: ArrayBuffer): Promise<VRMAnimation[]> {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
  const gltf = await loader.parseAsync(buffer, "");
  return (gltf.userData.vrmAnimations as VRMAnimation[] | undefined) ?? [];
}

async function loadEntry(entry: MotionAssetCatalogEntry, modelId: string, vrm: VRM): Promise<LoadedExternalVrmaPerformance[]> {
  const response = await fetch(entry.sourceUrl.startsWith("http")
    ? entry.sourceUrl
    : `http://localhost:${AVATAR_PORT}${entry.sourceUrl}`);
  if (!response.ok) throw new Error(`VRMA source request failed (${response.status})`);
  const animations = await parseVrmaAnimations(await response.arrayBuffer());
  const semantics = entry.binding.semanticActions ?? [];
  const loaded: LoadedExternalVrmaPerformance[] = [];
  for (let index = 0; index < animations.length; index++) {
    const sourceClip = createVRMAnimationClip(animations[index], vrm);
    sourceClip.name = `vrma:${entry.source.sha256.slice(0, 12)}:${index}`;
    const profile: AssetControlProfile = {
      ...scanAnimationClip(sourceClip, "vrma"),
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
      availableBaselineBones: THREE_BASELINE_BONES as readonly ThreeBaselineBone[],
    });
    const prepared = prepareThreeAuthoredPerformanceClip(sourceClip, plan);
    if (!prepared.clip) {
      console.warn("[3D VRMA] authored performance rejected during protected preparation", JSON.stringify({
        sourceAssetId: entry.source.assetId,
        sourceLabel: entry.source.originalFileName,
        warnings: plan.warnings,
        unknownTracks: plan.unknownTracks,
        protectedTracks: plan.protectedTracks,
        missingClipTracks: prepared.missingClipTracks,
      }));
      continue;
    }
    const basePrepared = prepareThreeAuthoredPerformanceClip(sourceClip, planThreeAuthoredPerformance({
      modelId,
      actionId: `prepare-base:${profile.profileId}`,
      profile,
      claims: IDLE_BASE_CLAIMS,
      availableBaselineBones: THREE_BASELINE_BONES as readonly ThreeBaselineBone[],
    }));
    loaded.push({
      clip: prepared.clip,
      ...(basePrepared.clip ? { baseClip: basePrepared.clip } : {}),
      profile,
      sourceAssetId: entry.source.assetId,
      sourceLabel: entry.source.originalFileName,
      sourceFormat: "vrma",
      fidelity: "compatible_authored",
      semanticActions: [...semantics],
      fingerCoverage: fingerCoverageFromVrma(animations[index], sourceClip, vrm),
      diagnostics: {
        sourceTrackCount: sourceClip.tracks.length,
        runtimeTrackCount: prepared.clip.tracks.length,
        protectedTracks: [...plan.protectedTracks],
        warnings: [...plan.warnings],
      },
    });
  }
  return loaded;
}

export async function loadExternalVrmaPerformances(modelId: string, vrm: VRM): Promise<LoadedExternalVrmaPerformance[]> {
  const entries = (await loadMotionAssetCatalog(modelId)).filter((entry) => entry.source.format === "vrma");
  const settled = await Promise.allSettled(entries.map((entry) => loadEntry(entry, modelId, vrm)));
  const loaded: LoadedExternalVrmaPerformance[] = [];
  for (let index = 0; index < settled.length; index++) {
    const result = settled[index];
    if (result.status === "fulfilled") loaded.push(...result.value);
    else console.warn("[3D VRMA] source load failed; capability will fall back safely", entries[index]?.source.assetId, result.reason);
  }
  return loaded;
}
