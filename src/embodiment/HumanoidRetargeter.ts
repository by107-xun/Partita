import * as THREE from "three";
import type {
  AssetBodyRegion,
  FingerCoverageDiagnostics,
  FingerSideCoverage,
  HumanoidBoneSemantic,
  HumanoidSkeletonSnapshot,
  RetargetPlan,
  SerializedRuntimeClip,
} from "../../shared/embodiment/AssetCapabilities";
import {
  MOTION_RETARGET_VERSION,
  retargetCacheKeyMaterial,
} from "../../shared/embodiment/MotionRetarget";

export interface VrmHumanoidLike {
  getNormalizedBoneNode(name: never): THREE.Object3D | null;
}

export interface RetargetTrackPolicy {
  allowedRegions: readonly AssetBodyRegion[];
  hipsRootPolicy: RetargetPlan["normalization"]["hipsRootPolicy"];
}

export interface BuildRetargetInput {
  sourceAssetId: string;
  sourceSha256: string;
  sourceClip: THREE.AnimationClip;
  sourceSkeleton: HumanoidSkeletonSnapshot;
  targetModelId: string;
  targetSkeleton: HumanoidSkeletonSnapshot;
  trackPolicy: RetargetTrackPolicy;
  clipIndex?: number;
}

export interface RetargetedRuntimeClip {
  plan: RetargetPlan;
  clip?: THREE.AnimationClip;
}

const BODY_BONES: readonly HumanoidBoneSemantic[] = [
  "hips", "spine", "chest", "upperChest", "neck", "head",
  "leftShoulder", "leftUpperArm", "leftLowerArm", "leftHand",
  "rightShoulder", "rightUpperArm", "rightLowerArm", "rightHand",
  "leftUpperLeg", "leftLowerLeg", "leftFoot", "leftToes",
  "rightUpperLeg", "rightLowerLeg", "rightFoot", "rightToes",
];

const FINGER_BONES: HumanoidBoneSemantic[] = [];
for (const side of ["left", "right"] as const) {
  for (const segment of ["Metacarpal", "Proximal", "Distal"] as const) FINGER_BONES.push(`${side}Thumb${segment}`);
  for (const finger of ["Index", "Middle", "Ring", "Little"] as const) {
    for (const segment of ["Proximal", "Intermediate", "Distal"] as const) FINGER_BONES.push(`${side}${finger}${segment}`);
  }
}

export const HUMANOID_BONES: readonly HumanoidBoneSemantic[] = Object.freeze([...BODY_BONES, ...FINGER_BONES]);

function normalizedName(name: string): string {
  return name.split(/[|/]/).pop()!.replace(/^mixamorig(?::|_)?/i, "").replace(/[^a-z0-9]/gi, "").toLowerCase();
}

function sidePrefix(suffix: string): "left" | "right" | undefined {
  if (/^(?:l|left)$/i.test(suffix)) return "left";
  if (/^(?:r|right)$/i.test(suffix)) return "right";
  return undefined;
}

function fingerSemantic(name: string): HumanoidBoneSemantic | undefined {
  const compact = normalizedName(name);
  const blender = /^f(index|middle|ring|pinky)(0?[1-3])([lr])$/.exec(compact);
  if (blender) {
    const side = sidePrefix(blender[3]);
    const finger = blender[1] === "pinky" ? "Little" : `${blender[1][0].toUpperCase()}${blender[1].slice(1)}`;
    const segment = ({ "1": "Proximal", "2": "Intermediate", "3": "Distal" } as const)[String(Number(blender[2])) as "1" | "2" | "3"];
    return side ? `${side}${finger}${segment}` as HumanoidBoneSemantic : undefined;
  }
  const blenderThumb = /^thumb(0?[1-3])([lr])$/.exec(compact);
  if (blenderThumb) {
    const side = sidePrefix(blenderThumb[2]);
    const segment = ({ "1": "Metacarpal", "2": "Proximal", "3": "Distal" } as const)[String(Number(blenderThumb[1])) as "1" | "2" | "3"];
    return side ? `${side}Thumb${segment}` as HumanoidBoneSemantic : undefined;
  }
  const mixamo = /^(left|right)hand(thumb|index|middle|ring|pinky|little)([1-4])$/.exec(compact);
  if (!mixamo) return undefined;
  const side = mixamo[1] as "left" | "right";
  const finger = mixamo[2] === "pinky" || mixamo[2] === "little"
    ? "Little"
    : `${mixamo[2][0].toUpperCase()}${mixamo[2].slice(1)}`;
  const index = Number(mixamo[3]);
  const segment = mixamo[2] === "thumb"
    ? index === 1 ? "Metacarpal" : index === 2 ? "Proximal" : "Distal"
    : index === 1 ? "Proximal" : index === 2 ? "Intermediate" : "Distal";
  return `${side}${finger}${segment}` as HumanoidBoneSemantic;
}

const EXACT_BONES: Readonly<Record<string, HumanoidBoneSemantic>> = Object.freeze({
  hips: "hips", pelvis: "hips",
  spine: "spine", spine1: "chest", spine2: "upperChest", chest: "chest", upperchest: "upperChest",
  neck: "neck", head: "head",
  leftshoulder: "leftShoulder", shoulderl: "leftShoulder",
  leftarm: "leftUpperArm", leftupperarm: "leftUpperArm", upperarml: "leftUpperArm",
  leftforearm: "leftLowerArm", leftlowerarm: "leftLowerArm", forearml: "leftLowerArm",
  lefthand: "leftHand", handl: "leftHand",
  rightshoulder: "rightShoulder", shoulderr: "rightShoulder",
  rightarm: "rightUpperArm", rightupperarm: "rightUpperArm", upperarmr: "rightUpperArm",
  rightforearm: "rightLowerArm", rightlowerarm: "rightLowerArm", forearmr: "rightLowerArm",
  righthand: "rightHand", handr: "rightHand",
  leftupleg: "leftUpperLeg", leftupperleg: "leftUpperLeg", thighl: "leftUpperLeg",
  leftleg: "leftLowerLeg", leftlowerleg: "leftLowerLeg", shinl: "leftLowerLeg",
  leftfoot: "leftFoot", footl: "leftFoot", lefttoebase: "leftToes", lefttoes: "leftToes", toel: "leftToes",
  rightupleg: "rightUpperLeg", rightupperleg: "rightUpperLeg", thighr: "rightUpperLeg",
  rightleg: "rightLowerLeg", rightlowerleg: "rightLowerLeg", shinr: "rightLowerLeg",
  rightfoot: "rightFoot", footr: "rightFoot", righttoebase: "rightToes", righttoes: "rightToes", toer: "rightToes",
});

export function humanoidSemanticForNode(name: string): HumanoidBoneSemantic | undefined {
  return fingerSemantic(name) ?? EXACT_BONES[normalizedName(name)];
}

function tuple3(vector: THREE.Vector3): [number, number, number] {
  return [vector.x, vector.y, vector.z];
}

function tuple4(quaternion: THREE.Quaternion): [number, number, number, number] {
  return [quaternion.x, quaternion.y, quaternion.z, quaternion.w];
}

function detectNamespace(names: readonly string[]): HumanoidSkeletonSnapshot["namespace"] {
  if (names.some((name) => /mixamorig/i.test(name))) return "mixamo";
  if (names.some((name) => /metarig|upper_arm|forearm|f_index/i.test(name))) return "blender_metarig";
  if (names.some((name) => /j_bip_|normalized/i.test(name))) return "vrm_humanoid";
  return names.length ? "generic" : "unknown";
}

export function snapshotSourceHumanoid(root: THREE.Object3D): HumanoidSkeletonSnapshot {
  root.updateMatrixWorld(true);
  const bySemantic = new Map<HumanoidBoneSemantic, THREE.Object3D>();
  const names: string[] = [];
  root.traverse((node) => {
    if (!(node as THREE.Bone).isBone) return;
    names.push(node.name);
    const semantic = humanoidSemanticForNode(node.name);
    if (semantic && !bySemantic.has(semantic)) bySemantic.set(semantic, node);
  });
  return skeletonSnapshot(bySemantic, detectNamespace(names));
}

export function snapshotTargetHumanoid(humanoid: VrmHumanoidLike): HumanoidSkeletonSnapshot {
  const bySemantic = new Map<HumanoidBoneSemantic, THREE.Object3D>();
  for (const semantic of HUMANOID_BONES) {
    const node = humanoid.getNormalizedBoneNode(semantic as never);
    if (node) bySemantic.set(semantic, node);
  }
  for (const node of bySemantic.values()) node.updateMatrixWorld(true);
  return skeletonSnapshot(bySemantic, "vrm_humanoid");
}

function skeletonSnapshot(
  bySemantic: ReadonlyMap<HumanoidBoneSemantic, THREE.Object3D>,
  namespace: HumanoidSkeletonSnapshot["namespace"],
): HumanoidSkeletonSnapshot {
  const worldPosition = new THREE.Vector3();
  const worldRotation = new THREE.Quaternion();
  return {
    schemaVersion: 1,
    namespace,
    coordinateSystem: { handedness: "right", upAxis: "y", unitScaleToMeters: 1 },
    bones: [...bySemantic.entries()].map(([semantic, node]) => ({
      semantic,
      nodeName: node.name,
      ...(node.parent?.name ? { parentNodeName: node.parent.name } : {}),
      localPosition: tuple3(node.position),
      localRotation: tuple4(node.quaternion),
      worldPosition: tuple3(node.getWorldPosition(worldPosition)),
      worldRotation: tuple4(node.getWorldQuaternion(worldRotation)),
    })),
  };
}

function regionForBone(semantic: HumanoidBoneSemantic): AssetBodyRegion {
  if (semantic === "hips") return "hips";
  if (semantic === "spine" || semantic === "chest" || semantic === "upperChest") return "torso";
  if (semantic === "neck" || semantic === "head") return "head_neck";
  if (/Arm|Shoulder|Hand|Thumb|Index|Middle|Ring|Little/.test(semantic)) return "arms_hands";
  if (/Leg|Foot|Toes/.test(semantic)) return "legs";
  return "other";
}

function isFingerSemantic(semantic: HumanoidBoneSemantic): boolean {
  return /^(?:left|right)(?:Thumb|Index|Middle|Ring|Little)/.test(semantic);
}

function fingerSide(semantic: HumanoidBoneSemantic): "left" | "right" | undefined {
  if (!isFingerSemantic(semantic)) return undefined;
  return semantic.startsWith("left") ? "left" : "right";
}

function fingerSideCoverage(
  side: "left" | "right",
  sourceSkeleton: HumanoidSkeletonSnapshot,
  targetSkeleton: HumanoidSkeletonSnapshot,
  bindings: RetargetPlan["tracks"],
): FingerSideCoverage {
  const sourceBones = sourceSkeleton.bones.filter((bone) => fingerSide(bone.semantic) === side);
  const targetBones = targetSkeleton.bones.filter((bone) => fingerSide(bone.semantic) === side);
  const tracks = bindings.filter((binding) => binding.semanticBone && fingerSide(binding.semanticBone) === side);
  const mappedTracks = tracks.filter((binding) => binding.status === "mapped");
  const mappedBones = new Set(mappedTracks.map((binding) => binding.semanticBone));
  const ratio = tracks.length ? mappedTracks.length / tracks.length : 0;
  const state = tracks.length === 0
    ? "absent"
    : mappedTracks.length === tracks.length
      ? "mapped"
      : mappedTracks.length > 0
        ? "partial"
        : "unmapped";
  return {
    sourceAvailableBones: sourceBones.length,
    targetAvailableBones: targetBones.length,
    authoredTracks: tracks.length,
    mappedTracks: mappedTracks.length,
    mappedBones: mappedBones.size,
    ratio,
    state,
  };
}

function fingerCoverageDiagnostics(
  sourceSkeleton: HumanoidSkeletonSnapshot,
  targetSkeleton: HumanoidSkeletonSnapshot,
  bindings: RetargetPlan["tracks"],
): FingerCoverageDiagnostics {
  const left = fingerSideCoverage("left", sourceSkeleton, targetSkeleton, bindings);
  const right = fingerSideCoverage("right", sourceSkeleton, targetSkeleton, bindings);
  return {
    left,
    right,
    clipHasFingerTracks: left.authoredTracks > 0 || right.authoredTracks > 0,
  };
}

function trackParts(trackName: string): { nodeName: string; property: string } {
  const dot = trackName.lastIndexOf(".");
  return dot < 0
    ? { nodeName: trackName, property: "" }
    : { nodeName: trackName.slice(0, dot).replace(/^\./, ""), property: trackName.slice(dot + 1) };
}

function stableSkeletonMaterial(snapshot: HumanoidSkeletonSnapshot): string {
  return snapshot.bones
    .slice()
    .sort((a, b) => a.semantic.localeCompare(b.semantic))
    .map((bone) => [bone.semantic, bone.nodeName, ...bone.localPosition, ...bone.localRotation].join(":"))
    .join("|");
}

async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function humanoidSignature(snapshot: HumanoidSkeletonSnapshot): Promise<string> {
  return `humanoid:sha256:${await sha256(stableSkeletonMaterial(snapshot))}`;
}

export function retargetTrackPolicySignature(policy: RetargetTrackPolicy): string {
  return `${[...new Set(policy.allowedRegions)].sort().join(",")}|${policy.hipsRootPolicy}`;
}

function quaternion(values: readonly number[], offset = 0): THREE.Quaternion {
  return new THREE.Quaternion(values[offset], values[offset + 1], values[offset + 2], values[offset + 3]).normalize();
}

function retargetQuaternionTrack(
  track: THREE.KeyframeTrack,
  targetNodeName: string,
  sourceBone: HumanoidSkeletonSnapshot["bones"][number],
  targetBone: HumanoidSkeletonSnapshot["bones"][number],
): THREE.QuaternionKeyframeTrack {
  const sourceRestLocalInv = quaternion(sourceBone.localRotation).invert();
  const sourceRestWorld = quaternion(sourceBone.worldRotation);
  const targetRestWorldInv = quaternion(targetBone.worldRotation).invert();
  const targetRestLocal = quaternion(targetBone.localRotation);
  const basis = targetRestWorldInv.multiply(sourceRestWorld);
  const basisInv = basis.clone().invert();
  const values: number[] = [];
  let previous: THREE.Quaternion | undefined;
  for (let offset = 0; offset < track.values.length; offset += 4) {
    const sourceAnimated = quaternion(track.values as unknown as number[], offset);
    const sourceDelta = sourceRestLocalInv.clone().multiply(sourceAnimated);
    const targetDelta = basis.clone().multiply(sourceDelta).multiply(basisInv);
    const targetAnimated = targetRestLocal.clone().multiply(targetDelta).normalize();
    if (previous && previous.dot(targetAnimated) < 0) targetAnimated.set(-targetAnimated.x, -targetAnimated.y, -targetAnimated.z, -targetAnimated.w);
    values.push(targetAnimated.x, targetAnimated.y, targetAnimated.z, targetAnimated.w);
    previous = targetAnimated;
  }
  return new THREE.QuaternionKeyframeTrack(`${targetNodeName}.quaternion`, Array.from(track.times), values);
}

export async function buildHumanoidRetarget(input: BuildRetargetInput): Promise<RetargetedRuntimeClip> {
  const targetSignature = await humanoidSignature(input.targetSkeleton);
  const trackPolicySignature = retargetTrackPolicySignature(input.trackPolicy);
  const cacheKey = `retarget:sha256:${await sha256(retargetCacheKeyMaterial({
    sourceSha256: input.sourceSha256,
    sourceClipName: input.sourceClip.name,
    targetHumanoidSignature: targetSignature,
    retargetVersion: MOTION_RETARGET_VERSION,
    trackPolicySignature,
  }))}`;
  const sourceByNode = new Map(input.sourceSkeleton.bones.map((bone) => [bone.nodeName, bone]));
  const targetBySemantic = new Map(input.targetSkeleton.bones.map((bone) => [bone.semantic, bone]));
  const allowed = new Set(input.trackPolicy.allowedRegions);
  const mappedTracks: THREE.KeyframeTrack[] = [];
  const bindings: RetargetPlan["tracks"] = [];
  const eligibleSemantics = new Set<HumanoidBoneSemantic>();
  const mappedSemantics = new Set<HumanoidBoneSemantic>();

  for (const track of input.sourceClip.tracks) {
    const { nodeName, property } = trackParts(track.name);
    const sourceBone = sourceByNode.get(nodeName);
    const semantic = sourceBone?.semantic ?? humanoidSemanticForNode(nodeName);
    const targetBone = semantic ? targetBySemantic.get(semantic) : undefined;
    const region = semantic ? regionForBone(semantic) : undefined;
    let status: "mapped" | "unmapped" | "blocked" = "unmapped";
    let reason = "source track has no humanoid semantic mapping";
    if (semantic && region && !allowed.has(region)) {
      status = "blocked";
      reason = `track region ${region} is outside the supplied binding policy`;
    } else if (property === "position") {
      status = "blocked";
      reason = semantic === "hips"
        ? `hips translation blocked by ${input.trackPolicy.hipsRootPolicy}`
        : "humanoid local translation is not enabled in retarget v1";
    } else if (property === "scale") {
      status = "blocked";
      reason = "scale tracks are excluded from humanoid retarget v1";
    } else if (property !== "quaternion") {
      reason = `unsupported track property ${property || "unknown"}`;
    } else if (!sourceBone) {
      reason = "semantic source bone is absent from the captured rest skeleton";
    } else if (!targetBone) {
      reason = `target humanoid does not provide ${semantic}`;
    } else {
      eligibleSemantics.add(semantic!);
      const mapped = retargetQuaternionTrack(track, targetBone.nodeName, sourceBone, targetBone);
      mappedTracks.push(mapped);
      mappedSemantics.add(semantic!);
      status = "mapped";
      reason = "source rest-pose delta mapped through world-rest orientation basis";
    }
    if (semantic && region && allowed.has(region) && property === "quaternion") eligibleSemantics.add(semantic);
    bindings.push({
      sourceTrack: track.name,
      sourceNodeName: nodeName,
      property,
      ...(semantic ? { semanticBone: semantic } : {}),
      ...(targetBone ? { targetNodeName: targetBone.nodeName } : {}),
      status,
      reason,
    });
  }

  const eligibleTracks = bindings.filter((binding) => binding.property === "quaternion"
    && binding.semanticBone
    && allowed.has(regionForBone(binding.semanticBone))).length;
  const ratio = eligibleTracks ? mappedTracks.length / eligibleTracks : 0;
  const armCoverage = ["leftUpperArm", "leftLowerArm", "leftHand", "rightUpperArm", "rightLowerArm", "rightHand"]
    .filter((bone) => mappedSemantics.has(bone as HumanoidBoneSemantic)).length;
  const confidence = ratio >= 0.9 && armCoverage >= 3 ? "high" : ratio >= 0.65 && armCoverage >= 2 ? "medium" : "low";
  const executable = confidence !== "low" && mappedTracks.length >= 2;
  const blockedTracks = bindings.filter((binding) => binding.status === "blocked").map((binding) => binding.sourceTrack);
  const unmappedTracks = bindings.filter((binding) => binding.status === "unmapped").map((binding) => binding.sourceTrack);
  const fingerCoverage = fingerCoverageDiagnostics(input.sourceSkeleton, input.targetSkeleton, bindings);
  const warnings = [
    ...(blockedTracks.length ? [`${blockedTracks.length} tracks were intentionally blocked by the binding policy`] : []),
    ...(unmappedTracks.length ? [`${unmappedTracks.length} tracks could not be mapped to the target humanoid`] : []),
    ...(["left", "right"] as const)
      .filter((side) => fingerCoverage[side].state === "partial" || fingerCoverage[side].state === "unmapped")
      .map((side) => `${side} authored finger tracks are not fully mapped to the target humanoid`),
    ...(confidence === "low" ? ["retarget coverage is too low for real playback"] : []),
  ];
  const mappedBones = [...mappedSemantics].map((semantic) => ({
    semantic,
    sourceNodeName: input.sourceSkeleton.bones.find((bone) => bone.semantic === semantic)!.nodeName,
    targetNodeName: targetBySemantic.get(semantic)!.nodeName,
  }));
  const plan: RetargetPlan = {
    schemaVersion: 1,
    retargetVersion: MOTION_RETARGET_VERSION,
    cacheKey,
    source: {
      assetId: input.sourceAssetId,
      sha256: input.sourceSha256,
      clipName: input.sourceClip.name,
      skeletonNamespace: input.sourceSkeleton.namespace,
    },
    target: {
      modelId: input.targetModelId,
      humanoidSignature: targetSignature,
      skeletonNamespace: input.targetSkeleton.namespace,
    },
    normalization: {
      restPose: "source_delta_to_target_rest",
      boneOrientation: "world_rest_basis",
      coordinateSystem: "loader_normalized_right_handed_y_up",
      modelScale: "semantic_rotation_only",
      hipsRootPolicy: input.trackPolicy.hipsRootPolicy,
      trackPolicySignature,
    },
    mappedBones,
    tracks: bindings,
    unmappedTracks,
    blockedTracks,
    coverage: {
      semanticBones: eligibleSemantics.size,
      mappedBones: mappedSemantics.size,
      eligibleTracks,
      mappedTracks: mappedTracks.length,
      ratio,
    },
    fingerCoverage,
    confidence,
    executable,
    warnings,
  };
  return {
    plan,
    ...(executable
      ? { clip: new THREE.AnimationClip(`fbx:${input.sourceSha256.slice(0, 12)}:${input.clipIndex ?? 0}`, input.sourceClip.duration, mappedTracks) }
      : {}),
  };
}

export function serializeRuntimeClip(clip: THREE.AnimationClip): SerializedRuntimeClip {
  return {
    name: clip.name,
    durationSec: clip.duration,
    tracks: clip.tracks.map((track) => ({
      name: track.name,
      kind: track instanceof THREE.QuaternionKeyframeTrack ? "quaternion" : track instanceof THREE.VectorKeyframeTrack ? "vector" : "number",
      times: Array.from(track.times),
      values: Array.from(track.values),
    })),
  };
}

export function deserializeRuntimeClip(serialized: SerializedRuntimeClip): THREE.AnimationClip {
  const tracks = serialized.tracks.map((track) => track.kind === "quaternion"
    ? new THREE.QuaternionKeyframeTrack(track.name, track.times, track.values)
    : track.kind === "vector"
      ? new THREE.VectorKeyframeTrack(track.name, track.times, track.values)
      : new THREE.NumberKeyframeTrack(track.name, track.times, track.values));
  return new THREE.AnimationClip(serialized.name, serialized.durationSec, tracks);
}
