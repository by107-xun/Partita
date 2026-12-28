export type ModelAssetFormat = "vrm" | "glb" | "gltf" | "pmx" | "live2d" | "sprite" | "unknown";
export type MotionAssetFormat = "embedded_animation" | "fbx" | "vrma" | "vmd" | "bvh" | "unknown";
export type SourceAssetRole = "model" | "motion";
export type MotionAssetClass = "micro_modifier" | "gesture" | "authored_performance" | "locomotion";
export type AssetBodyRegion = "root" | "hips" | "torso" | "head_neck" | "arms_hands" | "legs" | "facial_expression" | "other";
export type SemanticCapabilityChannel = "attention" | "gaze" | "expression" | "posture" | "gesture" | "speech" | "spatial";

export interface SourceAsset {
  schemaVersion: 1;
  assetId: string;
  role: SourceAssetRole;
  format: ModelAssetFormat | MotionAssetFormat;
  originalFileName: string;
  mediaType: string;
  byteLength: number;
  sha256: string;
  importedAt: string;
  storage: {
    kind: "managed_source";
    relativePath: string;
  };
}

export type DerivedAssetKind = "asset_control_profile" | "runtime_normalization" | "retargeted_motion" | "optimized_render_asset";

export interface DerivedAsset {
  schemaVersion: 1;
  cacheId: string;
  kind: DerivedAssetKind;
  sourceAssetId: string;
  sourceSha256: string;
  generator: string;
  generatorVersion: string;
  generatedAt: string;
  rebuildable: true;
  dependencies?: {
    targetModelId?: string;
    targetHumanoidSignature?: string;
    retargetVersion?: string;
  };
  storage: {
    kind: "derived_cache";
    relativePath: string;
  };
}

export type HumanoidBoneSemantic =
  | "hips" | "spine" | "chest" | "upperChest" | "neck" | "head"
  | "leftShoulder" | "leftUpperArm" | "leftLowerArm" | "leftHand"
  | "rightShoulder" | "rightUpperArm" | "rightLowerArm" | "rightHand"
  | "leftUpperLeg" | "leftLowerLeg" | "leftFoot" | "leftToes"
  | "rightUpperLeg" | "rightLowerLeg" | "rightFoot" | "rightToes"
  | `${"left" | "right"}Thumb${"Metacarpal" | "Proximal" | "Distal"}`
  | `${"left" | "right"}${"Index" | "Middle" | "Ring" | "Little"}${"Proximal" | "Intermediate" | "Distal"}`;

export interface HumanoidBoneSnapshot {
  semantic: HumanoidBoneSemantic;
  nodeName: string;
  parentNodeName?: string;
  localPosition: [number, number, number];
  localRotation: [number, number, number, number];
  worldPosition: [number, number, number];
  worldRotation: [number, number, number, number];
}

export interface HumanoidSkeletonSnapshot {
  schemaVersion: 1;
  namespace: "mixamo" | "vrm_humanoid" | "blender_metarig" | "generic" | "unknown";
  coordinateSystem: {
    handedness: "right" | "left" | "unknown";
    upAxis: "x" | "y" | "z" | "unknown";
    unitScaleToMeters?: number;
  };
  bones: HumanoidBoneSnapshot[];
}

export type RetargetTrackStatus = "mapped" | "unmapped" | "blocked";

export interface RetargetTrackBinding {
  sourceTrack: string;
  sourceNodeName: string;
  property: string;
  semanticBone?: HumanoidBoneSemantic;
  targetNodeName?: string;
  status: RetargetTrackStatus;
  reason: string;
}

export interface FingerSideCoverage {
  sourceAvailableBones: number;
  targetAvailableBones: number;
  authoredTracks: number;
  mappedTracks: number;
  mappedBones: number;
  ratio: number;
  state: "absent" | "mapped" | "partial" | "unmapped";
}

export interface FingerCoverageDiagnostics {
  left: FingerSideCoverage;
  right: FingerSideCoverage;
  clipHasFingerTracks: boolean;
}

export interface RetargetPlan {
  schemaVersion: 1;
  retargetVersion: string;
  cacheKey: string;
  source: {
    assetId: string;
    sha256: string;
    clipName: string;
    skeletonNamespace: HumanoidSkeletonSnapshot["namespace"];
  };
  target: {
    modelId: string;
    humanoidSignature: string;
    skeletonNamespace: HumanoidSkeletonSnapshot["namespace"];
  };
  normalization: {
    restPose: "source_delta_to_target_rest";
    boneOrientation: "world_rest_basis";
    coordinateSystem: "loader_normalized_right_handed_y_up";
    modelScale: "semantic_rotation_only" | "hips_height_ratio";
    hipsRootPolicy: "block_translation_and_root_rotation" | "scaled_hips_vertical_only" | "preserve";
    trackPolicySignature: string;
  };
  mappedBones: Array<{ semantic: HumanoidBoneSemantic; sourceNodeName: string; targetNodeName: string }>;
  tracks: RetargetTrackBinding[];
  unmappedTracks: string[];
  blockedTracks: string[];
  coverage: {
    semanticBones: number;
    mappedBones: number;
    eligibleTracks: number;
    mappedTracks: number;
    ratio: number;
  };
  fingerCoverage?: FingerCoverageDiagnostics;
  confidence: "high" | "medium" | "low";
  executable: boolean;
  warnings: string[];
}

export interface SerializedRuntimeTrack {
  name: string;
  kind: "quaternion" | "vector" | "number";
  times: number[];
  values: number[];
}

export interface SerializedRuntimeClip {
  name: string;
  durationSec: number;
  tracks: SerializedRuntimeTrack[];
}

export interface RetargetedMotionCachePayload {
  schemaVersion: 1;
  sourceAssetId: string;
  sourceSha256: string;
  targetModelId: string;
  targetHumanoidSignature: string;
  retargetVersion: string;
  plan: RetargetPlan;
  clip: SerializedRuntimeClip;
  controlProfile: AssetControlProfile;
}

export interface RetargetedMotionCacheResult {
  derived: DerivedAsset;
  plan: RetargetPlan;
  clip: SerializedRuntimeClip;
  controlProfile: AssetControlProfile;
}

export interface MotionAssetCatalogEntry {
  source: SourceAsset;
  sourceUrl: string;
  profiles: AssetControlProfile[];
  sourceSkeleton?: HumanoidSkeletonSnapshot;
  binding: MotionAssetBinding;
}

export interface MotionAssetBinding {
  schemaVersion: 1;
  sourceAssetId: string;
  modelIds: string[];
  globallyAvailable: boolean;
  semanticActions?: SemanticAction[];
  updatedAt: string;
}

export interface MotionAssetCapabilityReference {
  sourceAssetId: string;
  format: MotionAssetFormat;
  clipName: string;
  motionClass: MotionAssetClass;
  semanticActions: SemanticAction[];
  fidelity: "native_authored" | "compatible_authored" | "retargeted_derived";
  fingerCoverage?: FingerCoverageDiagnostics;
}

export interface AssetTrackProfile {
  binding: string;
  targetName?: string;
  property: string;
  valueType: "vector" | "quaternion" | "number" | "boolean" | "string" | "unknown";
  keyframeCount: number;
  endpointDelta: number;
  regions: AssetBodyRegion[];
}

export interface AssetControlProfile {
  schemaVersion: 1;
  profileId: string;
  sourceAssetId?: string;
  sourceFormat: MotionAssetFormat;
  clipName: string;
  sourceLabel?: string;
  motionClass: MotionAssetClass;
  durationSec: number;
  tracks: AssetTrackProfile[];
  touchedBones: string[];
  touchedRegions: AssetBodyRegion[];
  writes: {
    rootTranslation: boolean;
    rootRotation: boolean;
    hips: boolean;
    torso: boolean;
    headNeck: boolean;
    armsHands: boolean;
    legs: boolean;
    facialMorphExpression: boolean;
  };
  loop: {
    likelyLooping: boolean;
    confidence: "high" | "medium" | "low";
    reason: string;
  };
  normalization: {
    skeletonNamespace: "mixamo" | "vrm_humanoid" | "generic" | "unknown";
    sourceUpAxis: "x" | "y" | "z" | "unknown";
    sourceUnitScaleToMeters?: number;
    rootMotionPolicy: "preserve";
    trackBindingsNormalized: true;
  };
  scan: {
    scanner: string;
    scannerVersion: string;
    scannedAt: string;
  };
}

export type NativeCapabilityKind = "expression" | "bone" | "physics" | "embedded_motion" | "extension" | "renderer_feature" | "morph_target";

export interface ModelNativeCapability {
  id: string;
  kind: NativeCapabilityKind;
  name: string;
  namespace: string;
  renderer?: "live2d" | "sprite" | "vrm" | "gltf" | "pmx";
  metadata?: Record<string, string | number | boolean | string[]>;
}

export interface FormatAdapterDescriptor {
  id: string;
  kind: "native" | "derived";
  status: "active" | "planned";
  modelFormats: ModelAssetFormat[];
  motionFormats: MotionAssetFormat[];
}

export const FORMAT_ADAPTER_DIRECTIONS: readonly FormatAdapterDescriptor[] = Object.freeze([
  { id: "vrm-native-three", kind: "native", status: "active", modelFormats: ["vrm"], motionFormats: ["embedded_animation"] },
  { id: "gltf-native-three", kind: "native", status: "active", modelFormats: ["glb", "gltf"], motionFormats: ["embedded_animation"] },
  { id: "fbx-motion-intake", kind: "derived", status: "active", modelFormats: [], motionFormats: ["fbx"] },
  { id: "vrma-motion", kind: "native", status: "active", modelFormats: ["vrm"], motionFormats: ["vrma"] },
  { id: "pmx-mmd-native", kind: "native", status: "planned", modelFormats: ["pmx"], motionFormats: ["vmd"] },
  { id: "bvh-motion", kind: "derived", status: "planned", modelFormats: [], motionFormats: ["bvh"] },
]);

export interface CapabilityManifest {
  schemaVersion: 1;
  modelId: string;
  sourceFormat: ModelAssetFormat;
  semantic: {
    channels: Partial<Record<SemanticCapabilityChannel, {
      support: "native" | "mapped" | "procedural" | "fallback" | "unsupported";
      implementations?: string[];
    }>>;
  };
  native: {
    capabilities: ModelNativeCapability[];
    animationProfiles: AssetControlProfile[];
    preservedUnknownExtensions: string[];
  };
  derived?: {
    animationProfiles: AssetControlProfile[];
    retargetPlans: RetargetPlan[];
  };
  motionAssets?: MotionAssetCapabilityReference[];
  adapters: FormatAdapterDescriptor[];
  generatedAt: string;
}

export interface VmdMotionIntakePayload {
  schemaVersion: 1;
  modelId?: string;
  originalFileName: string;
  semanticActions?: SemanticAction[];
}

export interface VmdMotionIntakeResult {
  source: SourceAsset;
  binding: MotionAssetBinding;
}

export interface VrmaMotionIntakePayload {
  schemaVersion: 1;
  modelId?: string;
  originalFileName: string;
  semanticActions?: SemanticAction[];
}

export interface VrmaMotionIntakeResult {
  source: SourceAsset;
  binding: MotionAssetBinding;
}

export interface FbxMotionIntakePayload {
  schemaVersion: 1;
  modelId?: string;
  originalFileName: string;
  semanticActions?: SemanticAction[];
  profiles: AssetControlProfile[];
  sourceSkeleton?: HumanoidSkeletonSnapshot;
  scanner: string;
  scannerVersion: string;
}

export interface FbxMotionIntakeResult {
  source: SourceAsset;
  derived: DerivedAsset;
  profiles: AssetControlProfile[];
}
import type { SemanticAction } from "../behavior/SemanticAction";
