import * as THREE from "three";
import type {
  AssetBodyRegion,
  AssetControlProfile,
  AssetTrackProfile,
  MotionAssetClass,
  MotionAssetFormat,
} from "../../shared/embodiment/AssetCapabilities";

export const ASSET_CONTROL_SCANNER = "partita-three-track-scanner";
export const ASSET_CONTROL_SCANNER_VERSION = "1";

const ROOT_NAMES = /^(?:root|armature|scene|mixamorign?root)$/i;
const HIPS_NAMES = /(?:hips?|pelvis|j_bip_c_hips|mixamorig:?hips)/i;
const TORSO_NAMES = /(?:spine|chest|upperchest|torso|waist)/i;
const HEAD_NECK_NAMES = /(?:head|neck)/i;
const ARM_HAND_NAMES = /(?:shoulder|clavicle|arm|elbow|wrist|hand|finger|thumb|index|middle|ring|little|pinky)/i;
const LEG_NAMES = /(?:upleg|thigh|leg|knee|calf|ankle|foot|toe)/i;
const MORPH_BINDING = /(?:morphtargetinfluences|expression|blendshape)/i;

function rounded(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function bindingParts(binding: string): { targetName?: string; property: string } {
  const bone = /\.bones\[([^\]]+)\]/i.exec(binding)?.[1];
  const morph = /\.morphTargetInfluences\[([^\]]+)\]/i.exec(binding)?.[1];
  const dot = binding.lastIndexOf(".");
  const property = morph ? `morphTargetInfluences[${morph}]` : dot >= 0 ? binding.slice(dot + 1) : binding;
  const rawTarget = bone ?? (dot >= 0 ? binding.slice(0, dot) : binding);
  const targetName = rawTarget.replace(/^\./, "").split(/[\/|]/).pop()?.trim();
  return { ...(targetName ? { targetName } : {}), property };
}

function regionsFor(binding: string, targetName: string | undefined): AssetBodyRegion[] {
  const haystack = `${targetName ?? ""} ${binding}`;
  const regions = new Set<AssetBodyRegion>();
  if (MORPH_BINDING.test(binding)) regions.add("facial_expression");
  if (targetName && ROOT_NAMES.test(targetName)) regions.add("root");
  if (HIPS_NAMES.test(haystack)) regions.add("hips");
  if (TORSO_NAMES.test(haystack)) regions.add("torso");
  if (HEAD_NECK_NAMES.test(haystack)) regions.add("head_neck");
  if (ARM_HAND_NAMES.test(haystack)) regions.add("arms_hands");
  if (LEG_NAMES.test(haystack)) regions.add("legs");
  if (!regions.size) regions.add("other");
  return [...regions];
}

function valueSize(track: THREE.KeyframeTrack): number {
  return Math.max(1, track.getValueSize());
}

function endpointDelta(track: THREE.KeyframeTrack): number {
  const size = valueSize(track);
  if (track.values.length < size * 2) return 0;
  const last = track.values.length - size;
  let squared = 0;
  for (let index = 0; index < size; index++) {
    const delta = Number(track.values[last + index]) - Number(track.values[index]);
    squared += delta * delta;
  }
  return rounded(Math.sqrt(squared));
}

function valueType(track: THREE.KeyframeTrack): AssetTrackProfile["valueType"] {
  if (track instanceof THREE.VectorKeyframeTrack) return "vector";
  if (track instanceof THREE.QuaternionKeyframeTrack) return "quaternion";
  if (track instanceof THREE.NumberKeyframeTrack) return "number";
  if (track instanceof THREE.BooleanKeyframeTrack) return "boolean";
  if (track instanceof THREE.StringKeyframeTrack) return "string";
  return "unknown";
}

function classifyMotion(name: string, regions: ReadonlySet<AssetBodyRegion>, rootTranslation: boolean): MotionAssetClass {
  const normalized = name.trim().toLowerCase().replace(/[\s_-]+/g, " ");
  if (rootTranslation || /(?:^| )(?:walk|run|jog|sprint|crawl|locomotion|strafe)(?: |$)/.test(normalized)) return "locomotion";
  if (/(?:dance|performance|cinematic|cutscene|combo|attack|jump|fall|sit|lie|full body)/.test(normalized)) return "authored_performance";
  if (/(?:idle|breath|sway|micro|blink|look around)/.test(normalized)) return "micro_modifier";
  if (regions.has("legs") && (regions.has("arms_hands") || regions.has("torso"))) return "authored_performance";
  if (regions.has("arms_hands") || /(?:wave|greet|nod|shake head|point|clap|agree|disagree)/.test(normalized)) return "gesture";
  return "micro_modifier";
}

function skeletonNamespace(bones: readonly string[]): AssetControlProfile["normalization"]["skeletonNamespace"] {
  if (bones.some((name) => /mixamorig/i.test(name))) return "mixamo";
  if (bones.some((name) => /j_bip_|normalized/i.test(name))) return "vrm_humanoid";
  return bones.length ? "generic" : "unknown";
}

export function scanAnimationClip(
  clip: THREE.AnimationClip,
  sourceFormat: MotionAssetFormat = "embedded_animation",
  scannedAt = new Date().toISOString(),
): AssetControlProfile {
  const tracks: AssetTrackProfile[] = clip.tracks.map((track) => {
    const binding = bindingParts(track.name);
    return {
      binding: track.name,
      ...binding,
      valueType: valueType(track),
      keyframeCount: track.times.length,
      endpointDelta: endpointDelta(track),
      regions: regionsFor(track.name, binding.targetName),
    };
  });
  const touchedBones = [...new Set(tracks
    .filter((track) => !track.regions.includes("facial_expression"))
    .map((track) => track.targetName)
    .filter((name): name is string => Boolean(name)))];
  const touchedRegions = [...new Set(tracks.flatMap((track) => track.regions))];
  const rootTracks = tracks.filter((track) => track.regions.includes("root") || track.regions.includes("hips"));
  const rootTranslation = rootTracks.some((track) => /(?:position|translation)$/i.test(track.property) && track.endpointDelta > 0.01);
  const rootRotation = rootTracks.some((track) => /(?:quaternion|rotation)$/i.test(track.property) && track.endpointDelta > 0.001);
  const endpointMatched = tracks.length > 0 && tracks.every((track) => track.endpointDelta <= (track.valueType === "quaternion" ? 0.01 : 0.001));
  const nameSuggestsLoop = /(?:idle|loop|cycle|breath|sway)/i.test(clip.name);
  const likelyLooping = endpointMatched || nameSuggestsLoop;
  const regionSet = new Set(touchedRegions);
  const profileSeed = `${sourceFormat}:${clip.name}:${clip.duration}:${tracks.map((track) => `${track.binding}:${track.keyframeCount}`).join("|")}`;
  let hash = 2166136261;
  for (let index = 0; index < profileSeed.length; index++) hash = Math.imul(hash ^ profileSeed.charCodeAt(index), 16777619);
  return {
    schemaVersion: 1,
    profileId: `acp:${(hash >>> 0).toString(16).padStart(8, "0")}`,
    sourceFormat,
    clipName: clip.name || "unnamed",
    motionClass: classifyMotion(clip.name, regionSet, rootTranslation),
    durationSec: rounded(Math.max(0, clip.duration)),
    tracks,
    touchedBones,
    touchedRegions,
    writes: {
      rootTranslation,
      rootRotation,
      hips: regionSet.has("hips"),
      torso: regionSet.has("torso"),
      headNeck: regionSet.has("head_neck"),
      armsHands: regionSet.has("arms_hands"),
      legs: regionSet.has("legs"),
      facialMorphExpression: regionSet.has("facial_expression"),
    },
    loop: {
      likelyLooping,
      confidence: endpointMatched ? "high" : nameSuggestsLoop ? "medium" : "low",
      reason: endpointMatched ? "all scanned tracks return to their first value" : nameSuggestsLoop ? "clip name declares an idle or loop cycle" : "clip endpoints do not form a detected loop",
    },
    normalization: {
      skeletonNamespace: skeletonNamespace(touchedBones),
      sourceUpAxis: "unknown",
      rootMotionPolicy: "preserve",
      trackBindingsNormalized: true,
    },
    scan: {
      scanner: ASSET_CONTROL_SCANNER,
      scannerVersion: ASSET_CONTROL_SCANNER_VERSION,
      scannedAt,
    },
  };
}

export function scanAnimationClips(
  clips: readonly THREE.AnimationClip[],
  sourceFormat: MotionAssetFormat = "embedded_animation",
  scannedAt = new Date().toISOString(),
): AssetControlProfile[] {
  return clips.map((clip) => scanAnimationClip(clip, sourceFormat, scannedAt));
}

export function scanFbxAnimationClips(
  clips: readonly THREE.AnimationClip[],
  scannedAt = new Date().toISOString(),
): AssetControlProfile[] {
  return scanAnimationClips(clips.filter((clip) => clip.tracks.length > 0), "fbx", scannedAt);
}
