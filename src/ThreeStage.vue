<template>
  <canvas ref="canvas" class="three-stage" data-tauri-drag-region></canvas>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils, type VRM } from "@pixiv/three-vrm";
import type { AssetControlProfile, CapabilityManifest, ModelNativeCapability } from "../shared/embodiment/AssetCapabilities";
import type { BehaviorTakeoverCommandPayload, BehaviorTakeoverPolicy, BehaviorTakeoverResultPayload, TakeoverMode, TakeoverRenderer } from "../shared/behavior/RealTakeover";
import type { AvatarActionLifecycle } from "../shared/protocol";
import { scanAnimationClips } from "./embodiment/AnimationAssetScanner";
import { computeStageViewport, easeBust, stageClipHeight, stageClipPath, wantsBust } from "./embodiment/stageViewport";
import { cameraDistanceFor, computeStageFraming } from "./embodiment/stageFraming";
import { intensityScale, moodTint } from "./embodiment/faceMood";
import { FaceOnset, onsetWeight } from "./embodiment/faceOnset";
import { InertialChannels, transitionSecondsFor, type InertialDuration } from "./embodiment/inertialization";
import { BlinkReflex } from "./embodiment/faceBlink";
import { measureHeadWidth, measurePosedBounds } from "./embodiment/modelBounds";
import { loadExternalFbxGestures, type LoadedExternalGesture } from "./embodiment/ExternalFbxGesture";
import { loadExternalFbxPerformances } from "./embodiment/ExternalFbxPerformance";
import { loadExternalVrmaPerformances, VRMA_AUTHORED_PERFORMANCE_CLAIMS, type LoadedExternalAuthoredPerformance } from "./embodiment/ExternalVrmaPerformance";
import {
  createThreeMixerActionPort,
  ThreeActionController,
  requiresImmediateStop,
  toThreeActionRuntimeEvent,
} from "./embodiment/ThreeActionController";
import {
  THREE_BASELINE_BONES,
  ThreeNaturalBaselineRuntime,
  type ThreeBaselineBone,
} from "./embodiment/ThreeNaturalBaseline";
import { ThreeGestureCompositionRuntime } from "./embodiment/ThreeGestureComposition";
import { ThreeAuthoredPerformanceRuntime } from "./embodiment/ThreeAuthoredPerformance";
import { ThreeNaturalBaselineDriver } from "./embodiment/ThreeNaturalBaselineDriver";
import {
  createThreeProceduralTouchReaction,
  THREE_PROCEDURAL_TOUCH_REACTION_CLIP,
} from "./embodiment/ThreeProceduralTouchReaction";
import { decideGestureTakeover } from "./embodiment/GestureTakeoverDecision";
import { ThreeMouseLookDriver, ThreeMouseLookRuntime, calmFromFocus } from "./embodiment/ThreeMouseLook";
import { idleBaseRejection, IDLE_BASE_REJECTION_TEXT, idleBaseClipName, originalIdleBaseClipName, ThreeIdleRotation } from "./embodiment/ThreeIdleRotation";
import { ACTION_FADE_IN_SEC, ACTION_FADE_OUT_SEC, ACTION_INERTIA_IN_SEC, ACTION_INERTIA_OUT_SEC, actionFadeFor } from "./embodiment/ThreeActionFade";
import { deadZoneNudge, measureClipStillness, type ThreeClipStillness } from "./embodiment/ThreeClipStillness";
import { ThreeCrossfade } from "./embodiment/ThreeCrossfade";
import { ThreeInertialBlend } from "./embodiment/ThreeInertialization";
import { createThreeProceduralIdleClip } from "./embodiment/ThreeProceduralIdle";
import {
  ThreeTransitionStabilizerShadow,
  type ThreeTransitionBone,
} from "./embodiment/ThreeTransitionStabilizer";
import { EXPRESSION_PROTECTED_TARGETS } from "../shared/embodiment/ExpressionComposition";
import { ThreeExpressionCompositionRuntime, ThreeExpressionDriver } from "./embodiment/ThreeExpressionComposition";
import { ThreeHeadGazeDriver, ThreeHeadGazeRuntime } from "./embodiment/ThreeHeadGaze";
import { ThreeEyeGazeDriver, ThreeEyeGazeRuntime } from "./embodiment/ThreeEyeGaze";
import { ThreeBlinkDriver, ThreeBlinkRuntime } from "./embodiment/ThreeBlink";
import { isNoAuthoredAssetMode } from "./embodiment/AssetlessBodyMode";
import { touchVisualProfile, type TouchRegion } from "./embodiment/touchRegion";

const props = defineProps<{
  modelUrl: string;
  target: HTMLElement | null;
  bust?: boolean;
  fullH?: number;
  cropH?: number;
  mood?: number;
  emotion?: string;
  mix?: Record<string, number>;
  mouth?: number;
  mouthVisemes?: { aa: number; ih: number; ou: number; ee: number; oh: number };
  intensity?: number;
  energy?: number;
  ownerFocus?: number | null;
  lowPower?: boolean;
  familiarity?: number;
  pokeNonce?: number;
  pokeRegion?: TouchRegion;
  cursor?: { x: number; y: number } | null;
  tuning?: { zoom?: number; offsetX?: number; offsetY?: number; rotationY?: number; pitchDeg?: number; swayGain?: number; swaySpeed?: number; light?: number; exposure?: number } | null;
}>();
const emit = defineEmits<{
  capabilities: [report: {
    modelId: string;
    bodyKind: "vrm" | "gltf";
    expressions: string[];
    animations: string[];
    capabilityManifest: CapabilityManifest;
    animationProfiles: ReturnType<typeof scanAnimationClips>;
    loadMs?: number;
    idleBase?: { clip: string; durationSec: number; source: "library" | "procedural" | "none"; poolSize?: number };
  }];
  actionLifecycle: [payload: AvatarActionLifecycle["payload"]];
  bodyWarning: [payload: { modelId: string; bone: string; degrees: number; context: string }];
  takeoverResult: [payload: BehaviorTakeoverResultPayload];
}>();

const canvas = ref<HTMLCanvasElement | null>(null);
let bustT = 0;
let lastClipPath = "";
const noAuthoredAssetMode = isNoAuthoredAssetMode(window.location.search);
let renderer: THREE.WebGLRenderer | null = null;
let scene: THREE.Scene | null = null;
let camera: THREE.PerspectiveCamera | null = null;
let hemiLight: THREE.HemisphereLight | null = null;
let keyLight: THREE.DirectionalLight | null = null;
let fillLight: THREE.DirectionalLight | null = null;
let wrapper: THREE.Group | null = null;
let loadedRoot: THREE.Object3D | null = null;
let currentVrm: VRM | null = null;
let mixer: THREE.AnimationMixer | null = null;
let clips: THREE.AnimationClip[] = [];
let idleAction: THREE.AnimationAction | null = null;
let actionController: ThreeActionController | null = null;
let naturalBaseline: ThreeNaturalBaselineRuntime | null = null;
let naturalBaselineDriver: ThreeNaturalBaselineDriver | null = null;
let gestureComposition: ThreeGestureCompositionRuntime | null = null;
let performanceComposition: ThreeAuthoredPerformanceRuntime | null = null;
let transitionStabilizer: ThreeTransitionStabilizerShadow | null = null;
let expressionComposition: ThreeExpressionCompositionRuntime | null = null;
let expressionDriver: ThreeExpressionDriver | null = null;
let headGaze: ThreeHeadGazeRuntime | null = null;
let headGazeDriver: ThreeHeadGazeDriver | null = null;
let mouseLook: ThreeMouseLookRuntime | null = null;
let mouseLookDriver: ThreeMouseLookDriver | null = null;
let mouseLookTarget: { x: number; y: number } | null = null;
const mouseLookHeadPos = new THREE.Vector3();

function updateMouseLookTarget(rect: DOMRect): void {
  const cursor = props.cursor;
  const head = currentVrm?.humanoid.getNormalizedBoneNode("head");
  if (!cursor || !head || !camera || rect.width <= 0 || rect.height <= 0) {
    mouseLookTarget = null;
    return;
  }
  head.getWorldPosition(mouseLookHeadPos).project(camera);
  const headCssX = rect.left + (mouseLookHeadPos.x * 0.5 + 0.5) * rect.width;
  const headCssY = rect.top + (-mouseLookHeadPos.y * 0.5 + 0.5) * rect.height;
  const reachX = Math.max(240, window.screen.width * 0.35);
  const reachY = Math.max(180, window.screen.height * 0.35);
  mouseLookTarget = {
    x: (cursor.x - headCssX) / reachX,
    y: (cursor.y - headCssY) / reachY,
  };
}
let eyeGaze: ThreeEyeGazeRuntime | null = null;
let eyeGazeDriver: ThreeEyeGazeDriver | null = null;
let blinkRuntime: ThreeBlinkRuntime | null = null;
let blinkDriver: ThreeBlinkDriver | null = null;
const controlProfilesByClip = new Map<string, AssetControlProfile>();
let controllerModelId = "";
let controllerSessionId = "";
let runtimeGestureActive = false;
let runtimePerformanceActive = false;
const runtimeBaselineMask = new Set<ThreeBaselineBone>();
let naturalBaselineMode: TakeoverMode = "shadow";
let expressionMode: TakeoverMode = "shadow";
let headGazeMode: TakeoverMode = "shadow";
let eyeGazeMode: TakeoverMode = "shadow";
let blinkMode: TakeoverMode = "shadow";
let runtimeExclusiveHeadOwner: { actionId: string; actionToken: string } | null = null;
let latestTakeoverPolicy: BehaviorTakeoverPolicy | null = null;
let frame = 0;
let loadToken = 0;
let modelHeight = 1;
let modelWidth = 1;
let headWorldY: number | undefined;
let headWorldW: number | undefined;
let pokeAt = -10;
let startedAt = performance.now() / 1000;

const loader = new GLTFLoader();
loader.register((parser) => new VRMLoaderPlugin(parser));

function disposeMaterial(material: THREE.Material) {
  const values = material as unknown as Record<string, unknown>;
  for (const value of Object.values(values)) if (value instanceof THREE.Texture) value.dispose();
  material.dispose();
}

function clearModel() {
  blinkDriver?.dispose();
  blinkDriver = null;
  blinkRuntime?.dispose();
  blinkRuntime = null;
  eyeGazeDriver?.dispose();
  eyeGazeDriver = null;
  eyeGaze?.dispose();
  eyeGaze = null;
  headGazeDriver?.dispose();
  headGazeDriver = null;
  headGaze?.dispose();
  headGaze = null;
  mouseLookDriver?.dispose();
  mouseLookDriver = null;
  mouseLook?.dispose();
  mouseLook = null;
  idleRotation = null;
  idleBaseClips = [];
  baseCrossfade = null;
  activePerformance = null;
  pendingInertial = null;
  inertialBlend.cancel();
  animatedNodes = [];
  posePrev = new Map();
  posePrev2 = new Map();
  expressionDriver?.dispose();
  expressionDriver = null;
  expressionComposition?.dispose();
  expressionComposition = null;
  transitionStabilizer?.dispose();
  transitionStabilizer = null;
  naturalBaselineDriver?.dispose();
  naturalBaselineDriver = null;
  gestureComposition?.dispose();
  gestureComposition = null;
  performanceComposition?.dispose();
  performanceComposition = null;
  controlProfilesByClip.clear();
  naturalBaseline?.dispose();
  naturalBaseline = null;
  runtimeGestureActive = false;
  runtimePerformanceActive = false;
  runtimeBaselineMask.clear();
  runtimeExclusiveHeadOwner = null;
  actionController?.unload();
  actionController = null;
  controllerModelId = "";
  if (loadedRoot) {
    loadedRoot.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      mesh.geometry?.dispose?.();
      if (Array.isArray(mesh.material)) mesh.material.forEach(disposeMaterial);
      else if (mesh.material) disposeMaterial(mesh.material);
    });
  }
  mixer?.stopAllAction();
  if (wrapper) scene?.remove(wrapper);
  wrapper = null;
  loadedRoot = null;
  currentVrm = null;
  mixer = null;
  clips = [];
  idleAction = null;
}

function refreshRuntimeBaselineMask(): void {
  runtimeBaselineMask.clear();
  for (const bone of gestureComposition?.baselineMask() ?? []) runtimeBaselineMask.add(bone);
  for (const bone of performanceComposition?.baselineMask() ?? []) runtimeBaselineMask.add(bone);
}

function findIdleClip(all: THREE.AnimationClip[]): THREE.AnimationClip | undefined {
  return all.find((clip) => /idle|wait|stand|loop/i.test(clip.name));
}

function buildCapabilityManifest(
  gltf: GLTF,
  vrm: VRM | null,
  root: THREE.Object3D,
  external: readonly LoadedExternalGesture[],
  performances: readonly LoadedExternalAuthoredPerformance[],
): CapabilityManifest {
  const sourceFormat = vrm ? "vrm" : props.modelUrl.split(/[?#]/, 1)[0].toLowerCase().endsWith(".gltf") ? "gltf" : "glb";
  const expressions = vrm?.expressionManager?.expressions.map((expression) => expression.expressionName) ?? [];
  const animationProfiles = scanAnimationClips(gltf.animations, "embedded_animation");
  const derivedProfiles = [
    ...external.map((item) => item.profile),
    ...performances.filter((item) => item.sourceFormat === "fbx").map((item) => item.profile),
  ];
  const compatibleProfiles = performances.filter((item) => item.sourceFormat !== "fbx").map((item) => item.profile);
  const allProfiles = [...animationProfiles, ...derivedProfiles, ...compatibleProfiles];
  const capabilities: ModelNativeCapability[] = expressions.map((name) => ({
    id: `expression:${name}`,
    kind: "expression",
    name,
    namespace: vrm ? "vrm.expression" : "gltf.morph",
    renderer: vrm ? "vrm" : "gltf",
  }));
  root.traverse((object) => {
    if ((object as THREE.Bone).isBone) capabilities.push({
      id: `bone:${object.uuid}`,
      kind: "bone",
      name: object.name || object.uuid,
      namespace: vrm ? "vrm.skeleton" : "gltf.skeleton",
      renderer: vrm ? "vrm" : "gltf",
    });
    const morphs = (object as THREE.Mesh).morphTargetDictionary;
    for (const name of Object.keys(morphs ?? {})) capabilities.push({
      id: `morph:${object.uuid}:${name}`,
      kind: "morph_target",
      name,
      namespace: "gltf.morphTarget",
      renderer: vrm ? "vrm" : "gltf",
    });
  });
  for (const profile of animationProfiles) capabilities.push({
    id: `motion:${profile.profileId}`,
    kind: "embedded_motion",
    name: profile.clipName,
    namespace: "three.animationClip",
    renderer: vrm ? "vrm" : "gltf",
    metadata: { motionClass: profile.motionClass, durationSec: profile.durationSec },
  });
  const extensions = [...new Set(((gltf.parser.json as { extensionsUsed?: string[] }).extensionsUsed ?? []).filter(Boolean))];
  for (const name of extensions) capabilities.push({
    id: `extension:${name}`,
    kind: "extension",
    name,
    namespace: "gltf.extension",
    renderer: vrm ? "vrm" : "gltf",
  });
  const springBoneManager = (vrm as unknown as { springBoneManager?: unknown } | null)?.springBoneManager;
  if (springBoneManager) capabilities.push({
    id: "physics:vrm-spring-bone",
    kind: "physics",
    name: "VRM Spring Bone",
    namespace: "vrm.springBone",
    renderer: "vrm",
  });
  return {
    schemaVersion: 1,
    modelId: props.modelUrl,
    sourceFormat,
    semantic: {
      channels: {
        attention: { support: vrm ? "procedural" : "unsupported", implementations: vrm ? ["semantic_gaze_target"] : [] },
        gaze: { support: vrm?.lookAt ? "native" : vrm?.humanoid.getNormalizedBoneNode("head") ? "procedural" : "unsupported", implementations: [...(vrm?.humanoid.getNormalizedBoneNode("head") ? ["normalized_head_contribution"] : []), ...(vrm?.lookAt ? ["vrm_native_look_at"] : [])] },
        expression: { support: vrm && expressions.length ? "native" : "unsupported", implementations: expressions },
        gesture: { support: allProfiles.some((profile) => profile.motionClass === "gesture" || profile.motionClass === "authored_performance") ? "mapped" : "fallback", implementations: allProfiles.filter((profile) => profile.motionClass === "gesture" || profile.motionClass === "authored_performance").map((profile) => profile.clipName) },
        posture: { support: "procedural", implementations: ["wrapper_sway"] },
        speech: { support: vrm && expressions.includes("aa") ? "native" : "unsupported", implementations: expressions.includes("aa") ? ["aa"] : [] },
      },
    },
    native: {
      capabilities,
      animationProfiles,
      preservedUnknownExtensions: extensions.filter((name) => name !== "VRM" && !name.startsWith("VRMC_")),
    },
    ...(derivedProfiles.length ? {
      derived: {
        animationProfiles: derivedProfiles,
        retargetPlans: [
          ...external.map((item) => item.plan),
          ...performances.flatMap((item) => item.plan ? [item.plan] : []),
        ],
      },
    } : {}),
    ...(performances.length ? {
      motionAssets: performances.map((item) => ({
        sourceAssetId: item.sourceAssetId,
        format: item.sourceFormat,
        clipName: item.profile.clipName,
        motionClass: item.profile.motionClass,
        semanticActions: [...item.semanticActions],
        fidelity: item.fidelity,
        fingerCoverage: item.fingerCoverage,
      })),
    } : {}),
    adapters: [{
      id: vrm ? "vrm-native-three" : "gltf-native-three",
      kind: "native",
      status: "active",
      modelFormats: [sourceFormat],
      motionFormats: ["embedded_animation"],
    }, ...(derivedProfiles.length || performances.some((item) => item.sourceFormat === "fbx") ? [{
      id: "fbx-motion-retarget",
      kind: "derived" as const,
      status: "active" as const,
      modelFormats: [sourceFormat],
      motionFormats: ["fbx" as const],
    } as CapabilityManifest["adapters"][number]] : []), ...(performances.some((item) => item.sourceFormat === "vrma") ? [{
      id: "vrma-motion",
      kind: "native" as const,
      status: "active" as const,
      modelFormats: ["vrm" as const],
      motionFormats: ["vrma" as const],
    } as CapabilityManifest["adapters"][number]] : [])],
    generatedAt: new Date().toISOString(),
  };
}

function installActionController(modelId: string) {
  if (!mixer) return;
  controllerModelId = modelId;
  actionController = new ThreeActionController(createThreeMixerActionPort(mixer, clips), {
    onLifecycle(event) {
      if (event.type === "started") {
        lastFadeSummary = "";
        duckIdleBase(event.resolvedResource ?? event.requestedResource);
        trimPerformanceDeadEnds(event.resolvedResource ?? event.requestedResource);
      }
      if (event.type === "completed" || event.type === "interrupted" || event.type === "failed") {
        activePerformance = null;
        restoreIdleBase(event.resolvedResource ?? event.requestedResource, event.reason);
        openBodyTrace();
      }
      if (event.type === "started") {
        transitionStabilizer?.beginTransition({
          modelId: controllerModelId,
          actionId: event.actionId,
          actionToken: event.actionToken,
        }, performance.now() / 1000);
      } else if (event.type === "completed" || event.type === "interrupted" || event.type === "failed") {
        transitionStabilizer?.endTransition(event);
      }
      if (event.type === "completed" || event.type === "interrupted" || event.type === "failed") {
        if (runtimeExclusiveHeadOwner?.actionId === event.actionId && runtimeExclusiveHeadOwner.actionToken === event.actionToken) {
          runtimeExclusiveHeadOwner = null;
        }
        gestureComposition?.release(event.actionId);
        performanceComposition?.release(event.actionId, event.actionToken);
        runtimeGestureActive = gestureComposition?.hasActiveGesture() ?? false;
        runtimePerformanceActive = performanceComposition?.hasActivePerformance() ?? false;
        refreshRuntimeBaselineMask();
      }
      if (!controllerSessionId || !controllerModelId) return;
      const runtimeEvent = toThreeActionRuntimeEvent(event, { modelId: controllerModelId, sessionId: controllerSessionId });
      if (!runtimeEvent) return;
      const extra = event.type === "started" ? lastTrimSummary
        : event.type === "completed" ? lastFadeSummary
          : "";
      const payload = extra
        ? { ...runtimeEvent.payload, reason: `${runtimeEvent.payload.reason}；${extra}` }
        : runtimeEvent.payload;
      emit("actionLifecycle", { ...payload, eventType: runtimeEvent.type, capturedAt: runtimeEvent.capturedAt });
    },
  });
}

function placeModel(
  gltf: GLTF,
  external: readonly LoadedExternalGesture[],
  performances: readonly LoadedExternalAuthoredPerformance[],
) {
  clearModel();
  const vrm = (gltf.userData.vrm as VRM | undefined) ?? null;
  const root = vrm?.scene ?? gltf.scene;
  const group = new THREE.Group();
  group.add(root);
  scene?.add(group);

  root.updateMatrixWorld(true);
  const box = measurePosedBounds(root);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  modelHeight = Math.max(size.y, 0.01);
  modelWidth = Math.max(size.x, 0.01);
  faceOnset.reset();
  expressionInertia.reset();
  lastExpressionNative = "";
  blinkReflex.reset();
  lastExpressionAt = 0;
  root.position.x -= center.x;
  root.position.y -= box.min.y;
  root.position.z -= center.z;

  wrapper = group;
  loadedRoot = root;
  currentVrm = vrm;
  const headNode = vrm?.humanoid.getNormalizedBoneNode("head") ?? undefined;
  const headWorldRaw = headNode ? headNode.getWorldPosition(new THREE.Vector3()).y : undefined;
  headWorldY = headWorldRaw !== undefined ? headWorldRaw - box.min.y : undefined;
  const headMeasure = headWorldRaw !== undefined ? measureHeadWidth(root, headWorldRaw) : null;
  headWorldW = headMeasure && headMeasure.sampled > 0 ? headMeasure.width : undefined;
  console.log(`[取景] 头宽量测：${headMeasure?.sampled ?? 0} 个顶点`
    + `${headWorldW !== undefined ? ` → 宽 ${headWorldW.toFixed(3)}（身高 ${modelHeight.toFixed(3)}）` : "（没量到，退回「头是方的」近似）"}`);
  headGaze = vrm ? new ThreeHeadGazeRuntime(props.modelUrl) : null;
  headGazeDriver = vrm ? new ThreeHeadGazeDriver(props.modelUrl, headNode) : null;
  mouseLook = vrm ? new ThreeMouseLookRuntime(props.modelUrl) : null;
  mouseLookDriver = vrm ? new ThreeMouseLookDriver(props.modelUrl, {
    chest: vrm.humanoid.getNormalizedBoneNode("chest") ?? undefined,
    neck: vrm.humanoid.getNormalizedBoneNode("neck") ?? undefined,
    head: headNode,
  }) : null;
  eyeGaze = vrm ? new ThreeEyeGazeRuntime(props.modelUrl) : null;
  eyeGazeDriver = vrm ? new ThreeEyeGazeDriver(props.modelUrl, {
    available: () => Boolean(vrm.lookAt),
    autoUpdate: () => vrm.lookAt?.autoUpdate ?? false,
    setAutoUpdate: (value) => { if (vrm.lookAt) vrm.lookAt.autoUpdate = value; },
    setAngles: (yawDeg, pitchDeg) => {
      if (!vrm.lookAt) return;
      vrm.lookAt.yaw = yawDeg;
      vrm.lookAt.pitch = pitchDeg;
    },
    reset: () => vrm.lookAt?.reset(),
  }) : null;
  const requestedHeadGazeMode = latestTakeoverPolicy
    ? requestedTakeoverMode(latestTakeoverPolicy, "gaze")
    : "shadow";
  setHeadGazeMode(requestedHeadGazeMode === "active" ? "shadow" : requestedHeadGazeMode);
  const requestedEyeGazeMode = latestTakeoverPolicy
    ? requestedTakeoverMode(latestTakeoverPolicy, "eye")
    : "shadow";
  setEyeGazeMode(requestedEyeGazeMode === "active" ? "shadow" : requestedEyeGazeMode);
  expressionComposition = vrm?.expressionManager
    ? new ThreeExpressionCompositionRuntime(
        props.modelUrl,
        vrm.expressionManager.expressions.map((expression) => expression.expressionName),
        EXPRESSION_PROTECTED_TARGETS,
      )
    : null;
  expressionDriver = vrm?.expressionManager
    ? new ThreeExpressionDriver(props.modelUrl, {
        has: (nativeName) => Boolean(vrm.expressionManager?.getExpression(nativeName)),
        set: (nativeName, value) => vrm.expressionManager?.setValue(nativeName, value),
      }, ["happy", "sad", "surprised", "angry", "relaxed", "neutral"])
    : null;
  blinkRuntime = vrm?.expressionManager ? new ThreeBlinkRuntime(props.modelUrl) : null;
  blinkDriver = vrm?.expressionManager ? new ThreeBlinkDriver(props.modelUrl, {
    has: (name) => Boolean(vrm.expressionManager?.getExpression(name)),
    set: (name, value) => vrm.expressionManager?.setValue(name, value),
  }) : null;
  const requestedExpressionMode = latestTakeoverPolicy
    ? requestedTakeoverMode(latestTakeoverPolicy, "expression")
    : "shadow";
  setExpressionMode(requestedExpressionMode === "active" ? "shadow" : requestedExpressionMode);
  const requestedBlinkMode = latestTakeoverPolicy
    ? requestedTakeoverMode(latestTakeoverPolicy, "blink")
    : "shadow";
  setBlinkMode(requestedBlinkMode === "active" ? "shadow" : requestedBlinkMode);
  const baselineNodes: Partial<Record<ThreeBaselineBone, THREE.Object3D>> = {};
  if (vrm) {
    for (const bone of THREE_BASELINE_BONES) {
      const node = vrm.humanoid.getNormalizedBoneNode(bone);
      if (node) baselineNodes[bone] = node;
    }
  }
  const baselineBones = Object.keys(baselineNodes) as ThreeBaselineBone[];
  const transitionNodes: Partial<Record<ThreeTransitionBone, THREE.Object3D>> = {};
  if (vrm) {
    for (const bone of [
      "hips", "spine", "chest", "upperChest",
      "leftUpperArm", "leftLowerArm", "leftHand",
      "rightUpperArm", "rightLowerArm", "rightHand",
    ] as const) {
      const node = vrm.humanoid.getNormalizedBoneNode(bone);
      if (node) transitionNodes[bone] = node;
    }
  }
  naturalBaseline = new ThreeNaturalBaselineRuntime({
    modelId: props.modelUrl,
    availableBones: baselineBones as ThreeBaselineBone[],
    startedAtSec: performance.now() / 1000,
  });
  naturalBaselineDriver = new ThreeNaturalBaselineDriver(props.modelUrl, baselineNodes);
  setNaturalBaselineMode(latestTakeoverPolicy ? requestedTakeoverMode(latestTakeoverPolicy, "posture") : "shadow");
  const proceduralTouch = vrm ? createThreeProceduralTouchReaction(baselineNodes) : undefined;
  const proceduralIdle = vrm ? createThreeProceduralIdleClip(baselineNodes) : undefined;
  const authoredClips = noAuthoredAssetMode
    ? []
    : [...gltf.animations, ...external.map((item) => item.clip), ...performances.map((item) => item.clip)];
  clips = [...authoredClips, ...(proceduralTouch ? [proceduralTouch.clip] : []), ...(proceduralIdle ? [proceduralIdle.clip] : [])];
  const capabilityManifest = buildCapabilityManifest(gltf, vrm, root, external, performances);
  const allProfiles = [
    ...capabilityManifest.native.animationProfiles,
    ...(capabilityManifest.derived?.animationProfiles ?? []),
    ...performances.map((item) => item.profile),
  ];
  for (const profile of allProfiles) controlProfilesByClip.set(profile.clipName, profile);
  stillnessByClip.clear();
  for (const clip of clips) stillnessByClip.set(clip.name, measureClipStillness(clip));
  const nodeSet = new Set<THREE.Object3D>();
  for (const clip of clips) {
    for (const track of clip.tracks) {
      if (!(track instanceof THREE.QuaternionKeyframeTrack)) continue;
      const parsed = THREE.PropertyBinding.parseTrackName(track.name);
      const node = THREE.PropertyBinding.findNode(root, parsed.nodeName) as THREE.Object3D | null;
      if (node?.quaternion) nodeSet.add(node);
    }
  }
  animatedNodes = [...nodeSet];
  posePrev = new Map();
  posePrev2 = new Map();
  if (proceduralTouch) controlProfilesByClip.set(proceduralTouch.profile.clipName, proceduralTouch.profile);
  if (proceduralIdle) controlProfilesByClip.set(proceduralIdle.profile.clipName, proceduralIdle.profile);
  gestureComposition = new ThreeGestureCompositionRuntime(props.modelUrl, baselineBones as ThreeBaselineBone[]);
  performanceComposition = new ThreeAuthoredPerformanceRuntime(props.modelUrl, baselineBones as ThreeBaselineBone[]);
  transitionStabilizer = new ThreeTransitionStabilizerShadow({
    modelId: props.modelUrl,
    modelHeight,
    nodes: transitionNodes,
  });
  const libraryIdlePool = pickIdleBasePool(noAuthoredAssetMode ? [] : gltf.animations, performances);
  const idleBasePool = (libraryIdlePool.length
    ? libraryIdlePool
    : proceduralIdle ? [proceduralIdle.clip] : []
  ).map((clip) => {
    const copy = clip.clone();
    copy.name = idleBaseClipName(clip.name);
    return copy;
  });
  const idleBaseClip = idleBasePool[0];
  const idleBaseSource: "library" | "procedural" | "none" = !idleBaseClip
    ? "none"
    : libraryIdlePool.length ? "library" : "procedural";
  emit("capabilities", {
    modelId: props.modelUrl,
    bodyKind: vrm ? "vrm" : "gltf",
    loadMs: Math.round(performance.now() - loadStartedAtMs),
    expressions: vrm?.expressionManager?.expressions.map((expression) => expression.expressionName) ?? [],
    animations: authoredClips.map((clip) => clip.name).filter(Boolean),
    capabilityManifest,
    animationProfiles: allProfiles,
    idleBase: {
      clip: idleBaseClip ? originalIdleBaseClipName(idleBaseClip.name) : "",
      durationSec: idleBaseClip ? +idleBaseClip.duration.toFixed(2) : 0,
      source: idleBaseSource,
      poolSize: idleBasePool.length,
    },
  });
  if (clips.length) {
    mixer = new THREE.AnimationMixer(root);
    const idle = idleBaseClip;
    if (idle) {
      idleAction = mixer.clipAction(idle);
      idleAction.setLoop(THREE.LoopRepeat, Infinity);
      idleAction.clampWhenFinished = false;
      idleAction.play();
      idleBaseClips = idleBasePool;
      idleRotation = new ThreeIdleRotation(idleBasePool.map((clip) => clip.name), { fadeSec: IDLE_ROTATE_FADE_SEC });
      const kind = idleBaseSource === "procedural" ? "兜底合成" : "动作库";
      const rotating = idleRotation.canRotate ? `，${idleBasePool.length} 条轮换` : "，只有这一条不轮换";
      console.log(`[3D待机] 循环待机底座（${kind}）：${originalIdleBaseClipName(idle.name)}（${idle.duration.toFixed(1)}s）${rotating}`);
    } else {
      console.warn("[3D待机] 连兜底待机都合成不出来（没有可用的人形骨骼），只能退回叠加式自然站姿——这种情况下动作淡出可能露出绑定姿态");
    }
    installActionController(props.modelUrl);
  }
  startedAt = performance.now() / 1000;
}

function pickIdleBasePool(
  embedded: readonly THREE.AnimationClip[],
  performances: readonly LoadedExternalAuthoredPerformance[],
): THREE.AnimationClip[] {
  const pool: THREE.AnimationClip[] = [];
  const seen = new Set<THREE.AnimationClip>();
  const rejected: string[] = [];
  const push = (clip?: THREE.AnimationClip, profile?: AssetControlProfile, label?: string) => {
    if (!clip || seen.has(clip)) return;
    seen.add(clip);
    const rejection = idleBaseRejection(profile);
    if (rejection) { rejected.push(`${label ?? clip.name}（${IDLE_BASE_REJECTION_TEXT[rejection]}）`); return; }
    pool.push(clip);
  };
  for (const item of performances) {
    if (item.semanticActions.includes("idle")) push(item.baseClip ?? item.clip, item.profile, item.sourceLabel);
  }
  for (const item of performances
    .filter((item) => /idle|stand|relax|breath|待机|站/i.test(item.sourceLabel))
    .sort((a, b) => b.clip.duration - a.clip.duration)) {
    push(item.baseClip ?? item.clip, item.profile, item.sourceLabel);
  }
  const embeddedIdle = findIdleClip([...embedded]);
  if (embeddedIdle) push(embeddedIdle, controlProfilesByClip.get(embeddedIdle.name), embeddedIdle.name);
  if (rejected.length) {
    console.warn(`[3D待机] 这些待机片段不能当底座：${rejected.join("；")}`);
  }
  return pool;
}

async function loadModel() {
  const token = ++loadToken;
  loadStartedAtMs = performance.now();
  try {
    const gltf = await loader.loadAsync(props.modelUrl);
    if (token !== loadToken) {
      gltf.scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose?.();
      });
      return;
    }
    const vrm = (gltf.userData.vrm as VRM | undefined) ?? null;
    if (vrm?.meta.metaVersion === "0") VRMUtils.rotateVRM0(vrm);
    const external = vrm && !noAuthoredAssetMode
      ? await loadExternalFbxGestures(props.modelUrl, vrm).catch((error) => {
          console.warn("[3D动作绑定] 外部 FBX 绑定失败，保持原有 3D 表现", error);
          return [];
        })
      : [];
    const performances = vrm && !noAuthoredAssetMode
      ? (await Promise.all([
          loadExternalVrmaPerformances(props.modelUrl, vrm).catch((error) => {
            console.warn("[3D VRMA] external performance load failed; existing body behavior remains active", error);
            return [];
          }),
          loadExternalFbxPerformances(props.modelUrl, vrm).catch((error) => {
            console.warn("[3D FBX performance] external performance load failed; existing body behavior remains active", error);
            return [];
          }),
        ])).flat()
      : [];
    if (token !== loadToken) {
      gltf.scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose?.();
        if (Array.isArray(mesh.material)) mesh.material.forEach(disposeMaterial);
        else if (mesh.material) disposeMaterial(mesh.material);
      });
      return;
    }
    placeModel(gltf, external, performances);
  } catch (error) {
    if (token === loadToken) {
      clearModel();
      console.warn("[3D形象] 加载失败：", props.modelUrl, error);
    }
  }
}

const CALM_RELAXED_WEIGHT = 0.35;

const faceOnset = new FaceOnset();
const EXPRESSION_INERTIA_SEC = 0.22;
const expressionInertia = new InertialChannels();
let lastExpressionNative = "";
const blinkReflex = new BlinkReflex();
let lastExpressionAt = 0;

function dominantEmotion(): [string, number] {
  const mixed = Object.entries(props.mix ?? {}).filter(([name]) => name !== "neutral").sort((a, b) => b[1] - a[1])[0];
  if (mixed && mixed[1] >= 0.25) return mixed;
  if (props.emotion && props.emotion !== "neutral") {
    return [props.emotion, intensityScale(props.intensity)];
  }
  const tint = moodTint(props.mood);
  return tint ? [tint.key, tint.scale] : ["relaxed", CALM_RELAXED_WEIGHT];
}

function updateExpressions(now: number, wallNowMs: number) {
  const manager = currentVrm?.expressionManager;
  if (!manager) return;
  const dt = lastExpressionAt ? Math.max(0, now - lastExpressionAt) : 0;
  lastExpressionAt = now;
  const frame = expressionComposition?.sample(wallNowMs);
  if (expressionMode === "active") {
    expressionDriver?.apply(frame);
  } else {
    manager.resetValues();
    const [emotion, weight] = dominantEmotion();
    const aliases: Record<string, string> = {
      happy: "happy", sad: "sad", surprised: "surprised", angry: "angry",
      curious: "surprised", shy: "relaxed", neutral: "relaxed", relaxed: "relaxed",
    };
    const native = aliases[emotion] ?? emotion;
    const envelope = faceOnset.update(native, dt);
    const goals = new Map<string, number>();
    if (manager.getExpression(native)) {
      goals.set(native, THREE.MathUtils.clamp(onsetWeight(weight, envelope), 0, 1));
    }
    const switched = native !== lastExpressionNative;
    lastExpressionNative = native;
    for (const [key, value] of expressionInertia.step(goals, switched, EXPRESSION_INERTIA_SEC, now, dt)) {
      if (manager.getExpression(key)) manager.setValue(key, THREE.MathUtils.clamp(value, 0, 1));
    }
  }
  const vis = props.mouthVisemes;
  const hasMultiViseme = Boolean(
    vis && (manager.getExpression("ih") || manager.getExpression("ou") || manager.getExpression("ee") || manager.getExpression("oh")),
  );
  if (hasMultiViseme && vis) {
    const keys = ["aa", "ih", "ou", "ee", "oh"] as const;
    for (const k of keys) {
      if (manager.getExpression(k)) {
        manager.setValue(k, THREE.MathUtils.clamp(vis[k] ?? 0, 0, 1));
      }
    }
  } else if (manager.getExpression("aa")) {
    manager.setValue("aa", THREE.MathUtils.clamp(props.mouth ?? 0, 0, 1));
  }
  if (blinkMode !== "active") {
    const blink = blinkReflex.update(dt, props.energy);
    if (manager.getExpression("blink")) {
      manager.setValue("blink", THREE.MathUtils.clamp(Math.max(blink.closure, blink.drowsy), 0, 1));
    }
  }
}

function targetRect(): DOMRect | null {
  const rect = props.target?.getBoundingClientRect();
  return rect && rect.width > 2 && rect.height > 2 ? rect : null;
}

const THREE_MAX_FPS = 60;
const THREE_AWAY_FPS = 20;
let lastDrawAt = 0;
let drawW = 0, drawH = 0;
function draw() {
  frame = requestAnimationFrame(draw);
  if (!renderer || !scene || !camera) return;
  const tick = performance.now();
  if (tick - lastDrawAt < 1000 / (props.lowPower ? THREE_AWAY_FPS : THREE_MAX_FPS) - 2) return;
  lastDrawAt = tick;
  const rect = targetRect();
  if (window.innerWidth !== drawW || window.innerHeight !== drawH) {
    drawW = window.innerWidth; drawH = window.innerHeight;
    renderer.setSize(drawW, drawH, false);
  }
  renderer.setScissorTest(false);
  renderer.clear();
  if (!rect || !wrapper) return;

  bustT = easeBust(bustT, wantsBust(props.bust, rect.width));

  const now = performance.now() / 1000;
  const delta = Math.min(0.05, Math.max(0, now - (draw as unknown as { last?: number }).last! || 0.016));
  (draw as unknown as { last?: number }).last = now;
  naturalBaselineDriver?.beginFrame();
  headGazeDriver?.beginFrame();
  mouseLookDriver?.beginFrame();
  inertialBlend.release();
  mixer?.update(delta);
  if (pendingInertial) {
    inertialBlend.start(pendingInertial.snapshot, pendingInertial.duration, now);
    pendingInertial = null;
  }
  inertialBlend.apply(now);
  snapshotPose(delta);
  const wallNowMs = Date.now();
  transitionStabilizer?.sample(props.modelUrl, now);
  updateExpressions(now, wallNowMs);
  const posturePlayable = naturalBaselineMode === "active";
  const baselineFrame = naturalBaseline?.sample(now, {
    energy: props.energy,
    speaking: (props.mouth ?? 0) > 0.05,
    gestureActive: runtimeGestureActive || runtimePerformanceActive,
    maskedBones: idleAction ? ALL_BASELINE_BONES : runtimeBaselineMask,
    restOnly: !posturePlayable,
  });
  baselineWroteLastFrame = posturePlayable
    ? naturalBaselineDriver?.apply(baselineFrame) === true
    : naturalBaselineDriver?.applyRestShape(baselineFrame) === true;
  const gazeFrame = headGaze?.sample(wallNowMs, { exclusiveHeadOwner: runtimeExclusiveHeadOwner !== null });
  headGazeDriver?.apply(gazeFrame);
  const eyeFrame = eyeGaze?.sample(wallNowMs, runtimeExclusiveHeadOwner !== null);
  eyeGazeDriver?.apply(eyeFrame);
  const lookFrame = mouseLook?.sample(now, {
    calm: calmFromFocus(props.ownerFocus),
    ...(mouseLookTarget ? { target: mouseLookTarget } : {}),
    blocked: runtimeExclusiveHeadOwner !== null || headGazeMode === "active",
    enabled: mouseLookDriver?.supported === true,
  });
  mouseLookDriver?.apply(lookFrame);
  if (baseCrossfade && !baseCrossfade.tick(now)) baseCrossfade = null;
  tickPerformanceRestore();
  const nextIdleClip = idleRotation?.next(now, idleBaseDucked || baseCrossfade !== null);
  if (nextIdleClip) rotateIdleBase(nextIdleClip);
  if (lookFrame && eyeGazeMode !== "active" && currentVrm?.lookAt) {
    currentVrm.lookAt.yaw = lookFrame.eyeYawDeg;
    currentVrm.lookAt.pitch = lookFrame.eyePitchDeg;
  }
  const blinkFrame = blinkRuntime?.sample(wallNowMs);
  blinkDriver?.apply(blinkFrame);
  inspectBody(now);
  currentVrm?.update(delta);

  const energy = THREE.MathUtils.clamp(props.energy ?? 0.65, 0.15, 1);
  const cfg = props.tuning ?? {};
  const swayGain = THREE.MathUtils.clamp(cfg.swayGain ?? 1, 0, 3);
  const swaySpeed = THREE.MathUtils.clamp(cfg.swaySpeed ?? 1, 0.1, 3);
  const elapsed = (now - startedAt) * swaySpeed;
  const sway = Math.sin(elapsed * (0.75 + energy * 0.25));
  wrapper.rotation.y = THREE.MathUtils.degToRad(cfg.rotationY ?? 0) + sway * 0.025 * swayGain;
  wrapper.rotation.z = Math.sin(elapsed * 0.47) * 0.006 * swayGain;
  wrapper.position.x = 0;
  wrapper.position.y = Math.sin(elapsed * 1.05) * modelHeight * 0.004 * swayGain;
  if (naturalBaselineMode === "active") {
    const activeCfg = (props as typeof props & { tuning?: { rotationY?: number; offsetX?: number; offsetY?: number } | null }).tuning ?? {};
    wrapper.rotation.y = THREE.MathUtils.degToRad(activeCfg.rotationY ?? 0);
    wrapper.rotation.z = 0;
    wrapper.position.x = 0;
    wrapper.position.y = 0;
  }
  const pokeProgress = now - pokeAt;
  if (!clips.length && pokeProgress >= 0 && pokeProgress < 0.75) {
    const w = touchVisualProfile(props.pokeRegion).threeWobble;
    const decay = 1 - pokeProgress / 0.75;
    wrapper.rotation.z += Math.sin(pokeProgress * Math.PI * 2 * w.freqHz) * w.rollAmp * decay;
    wrapper.rotation.y += Math.sin(pokeProgress * Math.PI * 1.5 * w.freqHz) * w.yawAmp * decay;
    wrapper.position.y += Math.sin((pokeProgress / 0.75) * Math.PI) * modelHeight * w.liftAmp;
  }

  const aspect = rect.width / rect.height;
  const fov = THREE.MathUtils.degToRad(camera.fov);
  const framing = computeStageFraming({
    frameW: rect.width, frameH: rect.height, referenceH: props.fullH,
    charW: modelWidth, charH: modelHeight, headY: headWorldY, headW: headWorldW,
    bust: bustT, zoom: cfg.zoom,
  });
  const { visibleHeight, eyeY } = framing;
  camera.aspect = aspect;
  const distance = cameraDistanceFor(visibleHeight, fov);
  const panX = -THREE.MathUtils.clamp(cfg.offsetX ?? 0, -0.6, 0.6) * visibleHeight * aspect;
  const panY = THREE.MathUtils.clamp(cfg.offsetY ?? 0, -0.6, 0.6) * visibleHeight;
  const targetY = eyeY + panY;
  const pitch = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(cfg.pitchDeg ?? 0, -30, 40));
  camera.position.set(panX, targetY + Math.sin(pitch) * distance, Math.cos(pitch) * distance);
  camera.near = Math.max(0.001, distance / 100);
  camera.far = distance * 100;
  camera.lookAt(panX, targetY, 0);
  camera.updateProjectionMatrix();
  updateMouseLookTarget(rect);
  const light = THREE.MathUtils.clamp(cfg.light ?? 1, 0.15, 3);
  if (hemiLight) hemiLight.intensity = 2.2 * light;
  if (keyLight) keyLight.intensity = 2.4 * light;
  if (fillLight) fillLight.intensity = 1.1 * light;
  renderer.toneMappingExposure = THREE.MathUtils.clamp(cfg.exposure ?? 1.05, 0.2, 3);

  const view = computeStageViewport(rect, window.innerWidth, window.innerHeight);
  if (!view) return;
  renderer.setViewport(...view.viewport);
  renderer.setScissor(...view.scissor);
  renderer.setScissorTest(true);
  applyStageClip(rect);
  renderer.render(scene, camera);
}

function applyStageClip(rect: DOMRect): void {
  if (!canvas.value) return;
  const clipBottom = rect.top + stageClipHeight(rect.height, props.cropH, bustT);
  const next = stageClipPath(
    { top: rect.top, right: rect.right, bottom: clipBottom, left: rect.left },
    window.innerWidth, window.innerHeight, bustT,
  );
  if (next !== lastClipPath) { canvas.value.style.clipPath = next; lastClipPath = next; }
}

function hitAt(x: number, y: number): boolean {
  const rect = targetRect();
  if (!rect) return false;
  const padX = rect.width * 0.12;
  return x >= rect.left + padX && x <= rect.right - padX && y >= rect.top && y <= rect.bottom;
}

let previewActionSeq = 0;
function previewAction(name: string): boolean {
  if (naturalBaselineMode !== "active") return playAction(name);
  const clip = clips.find((it) => it.name === name) ?? clips.find((it) => it.name.toLowerCase().includes(name.toLowerCase()));
  const profile = clip ? controlProfilesByClip.get(clip.name) : undefined;
  if (!clip || !profile || !actionController) return false;

  const actionId = `preview:${clip.name}:${++previewActionSeq}`;
  const isPerformance = profile.motionClass === "authored_performance";
  const claims = VRMA_AUTHORED_PERFORMANCE_CLAIMS;
  const performancePlan = isPerformance ? performanceComposition?.plan(actionId, profile, claims) : undefined;
  const gesturePlan = isPerformance ? undefined : gestureComposition?.plan(actionId, profile, claims);
  if (!(performancePlan?.executable ?? gesturePlan?.executable ?? false)) return false;

  releaseBaselineBeforeMixer();
  const result = actionController.play({
    actionId,
    actionToken: actionId,
    resourceName: clip.name,
    claims,
    interrupt: "lower",
    issuedAt: performance.now(),
    fadeInSec: actionFadeFor(profile.durationSec).fadeIn,
    fadeOutSec: actionFadeFor(profile.durationSec).fadeOut,
  });
  if (result.status !== "started") return false;
  const activated = performancePlan
    ? performanceComposition!.activate(performancePlan, actionId)
    : gestureComposition!.activate(gesturePlan!);
  if (!activated) {
    actionController.interrupt(actionId, "preview_composition_activation_failed");
    return false;
  }
  runtimeGestureActive = gestureComposition?.hasActiveGesture() ?? false;
  runtimePerformanceActive = performanceComposition?.hasActivePerformance() ?? false;
  refreshRuntimeBaselineMask();
  return true;
}

function releaseBaselineBeforeMixer(): void {
  naturalBaselineDriver?.release();
  mouseLookDriver?.beginFrame();
  headGazeDriver?.release();
  inertialBlend.release();
}

function idleBaseFadeFor(resourceName?: string): { fadeIn: number; fadeOut: number } {
  return actionFadeFor(resourceName ? controlProfilesByClip.get(resourceName)?.durationSec : undefined);
}
const LEGACY_FADE_OUT_SEC = ACTION_FADE_OUT_SEC;
const IDLE_ROTATE_FADE_SEC = 3;
const IDLE_ROTATE_BLEND_SEC = 1.2;
const ALL_BASELINE_BONES = new Set<ThreeBaselineBone>(THREE_BASELINE_BONES);

function restPoseDiagnostics(): { leftUpperArmW: number; rightUpperArmW: number; atBindPose: boolean } | null {
  const left = currentVrm?.humanoid.getNormalizedBoneNode("leftUpperArm");
  const right = currentVrm?.humanoid.getNormalizedBoneNode("rightUpperArm");
  if (!left || !right) return null;
  const atBindPose = Math.abs(left.quaternion.w) > 0.9995 && Math.abs(right.quaternion.w) > 0.9995;
  return {
    leftUpperArmW: +left.quaternion.w.toFixed(4),
    rightUpperArmW: +right.quaternion.w.toFixed(4),
    atBindPose,
  };
}

const stillnessByClip = new Map<string, ThreeClipStillness>();
let activePerformance: { resourceName: string; restoreAtSec: number } | null = null;
const BODY_WATCH_BONES = ["head", "neck", "chest", "leftUpperArm", "rightUpperArm"] as const;
const BODY_WORLD_UP = new THREE.Vector3(0, 1, 0);
const bodyUpScratch = new THREE.Vector3();
let baselineWroteLastFrame = false;
const HEAD_VS_BODY_WARN_DEG = 55;
const BONE_WARN_DEG = 75;
const BODY_HEARTBEAT_SEC = 300;
let bodyWatchAt = 0;
let bodyHeartbeatAt = 0;
const BODY_TRACE_AFTER_ACTION_SEC = 12;
const BODY_TRACE_EVERY_SEC = 1;
let bodyTraceUntil = 0;
let bodyTraceAt = 0;
function openBodyTrace(): void {
  bodyTraceUntil = performance.now() / 1000 + BODY_TRACE_AFTER_ACTION_SEC;
  bodyTraceAt = 0;
}
let loadStartedAtMs = 0;
let bodyWarnedKey = "";

const bodyQuatA = new THREE.Quaternion();
const bodyQuatB = new THREE.Quaternion();

function localBoneDeg(bone: (typeof BODY_WATCH_BONES)[number]): number {
  const node = currentVrm?.humanoid.getNormalizedBoneNode(bone);
  if (!node) return 0;
  return THREE.MathUtils.radToDeg(2 * Math.acos(Math.min(1, Math.abs(node.quaternion.w))));
}

function headVsBodyDeg(): number {
  const head = currentVrm?.humanoid.getNormalizedBoneNode("head");
  const body = currentVrm?.humanoid.getNormalizedBoneNode("hips") ?? loadedRoot;
  if (!head || !body) return 0;
  head.getWorldQuaternion(bodyQuatA);
  body.getWorldQuaternion(bodyQuatB);
  return THREE.MathUtils.radToDeg(bodyQuatA.angleTo(bodyQuatB));
}

function bodyTiltDeg(): number {
  const spine = currentVrm?.humanoid.getNormalizedBoneNode("spine")
    ?? currentVrm?.humanoid.getNormalizedBoneNode("hips");
  if (!spine) return 0;
  spine.getWorldQuaternion(bodyQuatA);
  bodyUpScratch.set(0, 1, 0).applyQuaternion(bodyQuatA);
  return THREE.MathUtils.radToDeg(bodyUpScratch.angleTo(BODY_WORLD_UP));
}

function bodyContext(): string {
  const active = actionController?.snapshot().activeActions[0];
  return [
    `底座=${idleAction ? originalIdleBaseClipName(idleAction.getClip().name) : "无"}${idleBaseDucked ? "(已让位)" : ""}`,
    `动作=${active?.resolvedResource ?? "无"}`,
    `淡化=${baseCrossfade ? "进行中" : "无"}`,
    `惯性=${inertialBlend.isRunning ? "进行中" : "无"}`,
    `站姿=${naturalBaselineMode}${baselineWroteLastFrame ? "·在写" : "·没写"}${idleAction ? "(底座遮蔽全部)" : ""}`,
    `注视=${mouseLookDriver?.supported ? `开(头 ${mouseLookDriver.appliedDegrees("head").toFixed(1)}°)` : "关"}`,
    `光标=${props.cursor ? `${props.cursor.x.toFixed(0)},${props.cursor.y.toFixed(0)}` : "拿不到"}${mouseLookTarget ? "" : "(无目标)"}`,
  ].join(" ｜ ");
}

function inspectBody(nowSec: number): void {
  if (!currentVrm || nowSec - bodyWatchAt < 0.5) return;
  bodyWatchAt = nowSec;
  const headVsBody = headVsBodyDeg();
  let worstBone = { bone: "", deg: 0 };
  for (const bone of BODY_WATCH_BONES) {
    const deg = localBoneDeg(bone);
    if (deg > worstBone.deg) worstBone = { bone, deg };
  }

  if (nowSec < bodyTraceUntil && nowSec - bodyTraceAt >= BODY_TRACE_EVERY_SEC) {
    bodyTraceAt = nowSec;
    emit("bodyWarning", {
      modelId: props.modelUrl,
      bone: "收尾追踪",
      degrees: +bodyTiltDeg().toFixed(1),
      context: `+${(nowSec - (bodyTraceUntil - BODY_TRACE_AFTER_ACTION_SEC)).toFixed(0)}s ｜ 身体倾斜 ${bodyTiltDeg().toFixed(1)}° ｜ 头相对躯干 ${headVsBody.toFixed(1)}° ｜ 颈 ${localBoneDeg("neck").toFixed(1)}° 头 ${localBoneDeg("head").toFixed(1)}° 胸 ${localBoneDeg("chest").toFixed(1)}° ｜ ${bodyContext()}`,
    });
  }

  if (nowSec - bodyHeartbeatAt >= BODY_HEARTBEAT_SEC) {
    bodyHeartbeatAt = nowSec;
    emit("bodyWarning", {
      modelId: props.modelUrl,
      bone: "心跳",
      degrees: +headVsBody.toFixed(1),
      context: `头相对躯干 ${headVsBody.toFixed(1)}° ｜ 身体倾斜 ${bodyTiltDeg().toFixed(1)}° ｜ 颈 ${localBoneDeg("neck").toFixed(1)}° 头 ${localBoneDeg("head").toFixed(1)}° ｜ ${bodyContext()}`,
    });
  }

  const key = headVsBody >= HEAD_VS_BODY_WARN_DEG ? "head_vs_body"
    : worstBone.deg >= BONE_WARN_DEG ? worstBone.bone
      : "";
  if (!key) { bodyWarnedKey = ""; return; }
  if (bodyWarnedKey === key) return;
  bodyWarnedKey = key;
  emit("bodyWarning", {
    modelId: props.modelUrl,
    bone: key === "head_vs_body" ? "头相对躯干" : key,
    degrees: +(key === "head_vs_body" ? headVsBody : worstBone.deg).toFixed(1),
    context: `颈 ${localBoneDeg("neck").toFixed(1)}° 头 ${localBoneDeg("head").toFixed(1)}° ｜ ${bodyContext()}`,
  });
}

let lastTrimSummary = "";
let lastFadeSummary = "";
let baseCrossfade: ThreeCrossfade | null = null;
const inertialBlend = new ThreeInertialBlend();
let animatedNodes: THREE.Object3D[] = [];
let posePrev = new Map<THREE.Object3D, THREE.Quaternion>();
let posePrev2 = new Map<THREE.Object3D, THREE.Quaternion>();
let posePrevDeltaSec = 1 / 60;
let pendingInertial: { snapshot: { current: Map<THREE.Object3D, THREE.Quaternion>; previous: Map<THREE.Object3D, THREE.Quaternion>; deltaSec: number }; duration: InertialDuration } | null = null;

function actionInertialSec(cap: number): InertialDuration {
  return (gapDegrees: number) => transitionSecondsFor(gapDegrees, cap);
}

function requestInertialBlend(duration: InertialDuration): void {
  if (!animatedNodes.length || !posePrev.size) return;
  if (typeof duration === "number" && !(duration > 0)) return;
  pendingInertial = {
    snapshot: { current: posePrev, previous: posePrev2, deltaSec: posePrevDeltaSec },
    duration,
  };
}

function snapshotPose(deltaSec: number): void {
  const target = posePrev2;
  for (const node of animatedNodes) {
    const stored = target.get(node);
    if (stored) stored.copy(node.quaternion);
    else target.set(node, node.quaternion.clone());
  }
  posePrev2 = posePrev;
  posePrev = target;
  posePrevDeltaSec = deltaSec > 0 ? deltaSec : posePrevDeltaSec;
}

let idleBaseDucked = false;
let idleBaseClips: THREE.AnimationClip[] = [];
let idleRotation: ThreeIdleRotation | null = null;

function rotateIdleBase(clipName: string): void {
  if (!mixer || !idleAction || idleBaseDucked) return;
  const clip = idleBaseClips.find((item) => item.name === clipName);
  if (!clip || idleAction.getClip() === clip) return;
  const next = mixer.clipAction(clip);
  next.reset();
  next.setLoop(THREE.LoopRepeat, Infinity);
  next.clampWhenFinished = false;
  next.play();
  nudgeOutOfDeadZone(next);
  if (animatedNodes.length) {
    next.setEffectiveWeight(1);
    idleAction.setEffectiveWeight(0);
    baseCrossfade = null;
    requestInertialBlend(IDLE_ROTATE_BLEND_SEC);
  } else {
    next.crossFadeFrom(idleAction, IDLE_ROTATE_FADE_SEC, false);
  }
  idleAction = next;
}

function duckIdleBase(resourceName: string): void {
  if (!idleAction) return;
  if (controlProfilesByClip.get(resourceName)?.motionClass !== "authored_performance") return;
  idleBaseDucked = true;
  const incoming = findMixerAction(resourceName);
  if (incoming && animatedNodes.length) {
    incoming.setEffectiveWeight(1);
    idleAction.setEffectiveWeight(0);
    baseCrossfade = null;
    requestInertialBlend(actionInertialSec(ACTION_INERTIA_IN_SEC));
    lastFadeSummary = `进 惯性 ≤${ACTION_INERTIA_IN_SEC.toFixed(2)}s`;
  } else if (incoming) {
    baseCrossfade = new ThreeCrossfade(incoming, idleAction, ACTION_FADE_IN_SEC);
    lastFadeSummary = `进 淡化 ${ACTION_FADE_IN_SEC.toFixed(2)}s`;
  } else {
    idleAction.fadeOut(ACTION_FADE_IN_SEC);
    lastFadeSummary = "进 淡化(无动作对象)";
  }
}

function restoreIdleBase(resourceName?: string, reason = ""): void {
  if (!idleAction || !idleBaseDucked) return;
  idleBaseDucked = false;
  idleAction.enabled = true;
  idleAction.setEffectiveTimeScale(1);
  if (!idleAction.isRunning()) idleAction.play();
  nudgeOutOfDeadZone(idleAction);
  const outgoing = resourceName ? findMixerAction(resourceName) : null;
  if (outgoing && outgoing.isRunning()) {
    if (animatedNodes.length) {
      idleAction.setEffectiveWeight(1);
      outgoing.setEffectiveWeight(0);
      baseCrossfade = null;
      requestInertialBlend(actionInertialSec(ACTION_INERTIA_OUT_SEC));
      lastFadeSummary = `${lastFadeSummary} / 出 惯性 ≤${ACTION_INERTIA_OUT_SEC.toFixed(2)}s`;
    } else {
      const exitSec = idleBaseFadeFor(resourceName).fadeOut;
      baseCrossfade = new ThreeCrossfade(idleAction, outgoing, exitSec);
      lastFadeSummary = `${lastFadeSummary} / 出 淡化 ${exitSec.toFixed(2)}s`;
    }
    return;
  }
  baseCrossfade = null;
  idleAction.stopFading();
  idleAction.setEffectiveWeight(1);
  if (!requiresImmediateStop(reason)) {
    requestInertialBlend(actionInertialSec(ACTION_INERTIA_OUT_SEC));
    lastFadeSummary = `${lastFadeSummary} / 硬停后惯性 ≤${ACTION_INERTIA_OUT_SEC.toFixed(2)}s`;
  } else {
    lastFadeSummary = `${lastFadeSummary} / 硬停(交权:${reason})不补偿`;
  }
}

function trimPerformanceDeadEnds(resourceName: string): void {
  activePerformance = null;
  lastTrimSummary = "";
  const still = stillnessByClip.get(resourceName);
  const action = findMixerAction(resourceName);
  if (!still || !action) return;
  if (still.leadInSec > 0) action.time = still.leadInSec;
  const duration = action.getClip().duration;
  const fadeOut = idleBaseFadeFor(resourceName).fadeOut;
  const restoreAtSec = duration - still.tailSec - fadeOut;
  if (restoreAtSec > still.leadInSec) activePerformance = { resourceName, restoreAtSec };
  const readout = `${still.trackCount}轨/最静一帧 ${still.quietestStepDeg.toFixed(3)}°`;
  lastTrimSummary = still.leadInSec > 0 || still.tailSec > 0
    ? `掐头 ${still.leadInSec.toFixed(2)}s / 去尾 ${still.tailSec.toFixed(2)}s（${readout}）`
    : `头尾都在动，无需裁剪（${readout}）`;
}

function tickPerformanceRestore(): void {
  if (!activePerformance) return;
  const action = findMixerAction(activePerformance.resourceName);
  if (!action || !action.isRunning()) { activePerformance = null; return; }
  if (action.time < activePerformance.restoreAtSec) return;
  const resourceName = activePerformance.resourceName;
  activePerformance = null;
  restoreIdleBase(resourceName);
}

function nudgeOutOfDeadZone(action: THREE.AnimationAction | null): void {
  if (!action) return;
  const clip = action.getClip();
  const still = stillnessByClip.get(originalIdleBaseClipName(clip.name));
  if (!still) return;
  const to = deadZoneNudge(action.time, clip.duration, still);
  if (to !== null) action.time = to;
}

function findMixerAction(resourceName: string): THREE.AnimationAction | null {
  const clip = clips.find((it) => it.name === resourceName);
  return clip && mixer ? mixer.existingAction(clip) ?? null : null;
}

function playAction(name: string): boolean {
  if (!mixer) return false;
  const clip = clips.find((it) => it.name === name) ?? clips.find((it) => it.name.toLowerCase().includes(name.toLowerCase()));
  if (!clip) return false;
  const profile = controlProfilesByClip.get(clip.name);
  if (naturalBaselineMode === "active" && (!profile || profile.touchedRegions.some((region) => region !== "facial_expression"))) {
    console.warn("[3D body runtime] Legacy motion was blocked while the posture writer is active", clip.name);
    return false;
  }
  releaseBaselineBeforeMixer();
  const action = mixer.clipAction(clip);
  action.reset().setLoop(THREE.LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
  duckIdleBase(clip.name);
  scheduleLegacyFadeOut(action, clip);
  return true;
}

function scheduleLegacyFadeOut(action: THREE.AnimationAction, clip: THREE.AnimationClip): void {
  if (!mixer) return;
  const target = mixer;
  const onFinished = (event: { action?: THREE.AnimationAction }) => {
    if (event.action !== action) return;
    target.removeEventListener("finished", onFinished as never);
    action.fadeOut(LEGACY_FADE_OUT_SEC);
    restoreIdleBase(clip.name);
  };
  target.addEventListener("finished", onFinished as never);
  window.setTimeout(() => {
    target.removeEventListener("finished", onFinished as never);
  }, (clip.duration + LEGACY_FADE_OUT_SEC + 1) * 1000);
}

function requestedTakeoverMode(policy: BehaviorTakeoverPolicy, channel: "gesture" | "posture" | "expression" | "gaze" | "eye" | "blink"): TakeoverMode {
  const renderer: TakeoverRenderer = currentVrm ? "vrm" : "gltf";
  if (!policy.globalEnabled || !policy.rendererEnabled[renderer] || !policy.channelEnabled[channel]) return "legacy";
  const model = policy.modelModes[props.modelUrl];
  return model?.renderer === renderer && model.channels[channel]
    ? model.channels[channel]
    : policy.rendererModes[renderer][channel] ?? policy.defaultMode;
}

function setNaturalBaselineMode(mode: TakeoverMode): void {
  naturalBaselineMode = naturalBaselineDriver?.setMode(mode) === false ? "legacy" : mode;
}

function setExpressionMode(mode: TakeoverMode): void {
  expressionMode = expressionDriver?.setMode(mode) === false ? "legacy" : mode;
}

function setHeadGazeMode(mode: TakeoverMode): void {
  headGazeMode = headGazeDriver?.setMode(mode) === false ? "legacy" : mode;
}

function setEyeGazeMode(mode: TakeoverMode): void {
  eyeGazeMode = eyeGazeDriver?.setMode(mode) === false ? "legacy" : mode;
}

function setBlinkMode(mode: TakeoverMode): void {
  blinkMode = blinkDriver?.setMode(mode) === false ? "legacy" : mode;
}

function applyTakeoverPolicy(policy: BehaviorTakeoverPolicy): void {
  latestTakeoverPolicy = policy;
  setNaturalBaselineMode(requestedTakeoverMode(policy, "posture"));
  const requestedExpressionMode = requestedTakeoverMode(policy, "expression");
  if (requestedExpressionMode !== "active" || expressionMode === "active") setExpressionMode(requestedExpressionMode);
  const requestedGazeMode = requestedTakeoverMode(policy, "gaze");
  if (requestedGazeMode !== "active" || headGazeMode === "active") setHeadGazeMode(requestedGazeMode);
  const requestedEyeMode = requestedTakeoverMode(policy, "eye");
  if (requestedEyeMode !== "active" || eyeGazeMode === "active") setEyeGazeMode(requestedEyeMode);
  const requestedBlinkMode = requestedTakeoverMode(policy, "blink");
  if (requestedBlinkMode !== "active" || blinkMode === "active") setBlinkMode(requestedBlinkMode);
  if (requestedTakeoverMode(policy, "gesture") !== "active") actionController?.interruptAll("runtime_takeover_disabled");
}

const recentTakeovers: Array<{ channel: string; result: string; reason: string; target?: string; at: number }> = [];

function takeoverResult(payload: BehaviorTakeoverCommandPayload, result: BehaviorTakeoverResultPayload["result"], reason: string, actualTarget?: string) {
  recentTakeovers.push({ channel: payload.channel, result, reason, ...(actualTarget ? { target: actualTarget } : {}), at: Date.now() });
  if (recentTakeovers.length > 12) recentTakeovers.shift();
  emit("takeoverResult", {
    dispatchId: payload.dispatchId,
    sessionId: payload.sessionId,
    renderer: payload.renderer,
    modelId: payload.modelId,
    channel: payload.channel,
    result,
    ...(actualTarget ? { actualTarget } : {}),
    reason,
  });
}

function applyBehaviorTakeover(payload: BehaviorTakeoverCommandPayload): boolean {
  if ((payload.renderer !== "vrm" && payload.renderer !== "gltf") || (payload.channel !== "gesture" && payload.channel !== "expression" && payload.channel !== "posture" && payload.channel !== "gaze" && payload.channel !== "eye" && payload.channel !== "blink")) return false;
  if (payload.modelId !== props.modelUrl || payload.renderer !== (currentVrm ? "vrm" : "gltf")) {
    takeoverResult(payload, "stale", "3D renderer has already switched model or body kind");
    return false;
  }
  if (payload.channel === "posture") {
    const request = payload.command?.postureRequest;
    if (payload.effectiveMode === "shadow" && request && naturalBaseline?.replace(request)) {
      setNaturalBaselineMode("shadow");
      const sampled = naturalBaseline.sample(performance.now() / 1000);
      takeoverResult(payload, "shadow", "persistent posture observed without writing normalized humanoid bones", sampled?.stance);
      return true;
    }
    if (
      payload.effectiveMode === "active"
      && payload.writer === "runtime"
      && latestTakeoverPolicy !== null
      && requestedTakeoverMode(latestTakeoverPolicy, "posture") === "active"
      && payload.command?.operation === "three.baseline.compose_posture"
      && request
      && naturalBaseline?.replace(request)
      && naturalBaselineDriver?.setMode("active")
    ) {
      naturalBaselineMode = "active";
      const sampled = naturalBaseline.sample(performance.now() / 1000);
      naturalBaselineDriver.apply(sampled);
      takeoverResult(payload, "applied", "runtime natural baseline is the sole persistent posture writer", sampled?.stance);
      return true;
    }
    setNaturalBaselineMode("legacy");
    takeoverResult(payload, payload.requestedMode === "active" ? "fallback_legacy" : payload.effectiveMode === "shadow" ? "shadow" : "legacy", payload.requestedMode === "active" ? "persistent posture request is unavailable; legacy posture resumed" : "legacy posture retained");
    return true;
  }
  if (payload.channel === "expression") {
    const request = payload.command?.expressionComposition;
    if (payload.effectiveMode === "shadow" && request && expressionComposition?.replace(request, payload.generatedAt)) {
      setExpressionMode("shadow");
      const frame = expressionComposition.sample(payload.generatedAt);
      takeoverResult(payload, "shadow", "semantic expression composition observed without writing VRM values", frame?.values.map((item) => item.nativeName).join(","));
      return true;
    }
    if (
      payload.effectiveMode === "active"
      && payload.writer === "runtime"
      && latestTakeoverPolicy !== null
      && requestedTakeoverMode(latestTakeoverPolicy, "expression") === "active"
      && payload.command?.operation === "vrm.expression.compose"
      && request
      && expressionComposition?.replace(request, payload.generatedAt)
    ) {
      const resolved = expressionComposition.diagnostics().activeContributions.filter((item) => item.nativeName);
      if (resolved.length && expressionDriver?.setMode("active")) {
        expressionMode = "active";
        const frame = expressionComposition.sample(payload.generatedAt);
        expressionDriver.apply(frame);
        takeoverResult(payload, "applied", "runtime is the sole semantic expression writer; mouth and blink remain protected", resolved.map((item) => item.nativeName).join(","));
        return true;
      }
    }
    setExpressionMode("legacy");
    takeoverResult(
      payload,
      payload.requestedMode === "active" ? "fallback_legacy" : payload.effectiveMode === "shadow" ? "shadow" : "legacy",
      payload.requestedMode === "active"
        ? "controlled expression writer is not active yet; legacy expression writer retained"
        : "legacy expression writer retained",
    );
    return true;
  }
  if (payload.channel === "gaze") {
    const request = payload.command?.gazeRequest;
    if (payload.effectiveMode === "shadow" && request && headGaze?.replace(request)) {
      setHeadGazeMode("shadow");
      const sampled = headGaze.sample(payload.generatedAt, { exclusiveHeadOwner: runtimeExclusiveHeadOwner !== null });
      takeoverResult(payload, "shadow", "HeadLook contribution observed without writing the normalized head", sampled ? `yaw=${sampled.yaw.toFixed(3)},pitch=${sampled.pitch.toFixed(3)}` : undefined);
      return true;
    }
    if (
      payload.effectiveMode === "active"
      && payload.writer === "runtime"
      && latestTakeoverPolicy !== null
      && requestedTakeoverMode(latestTakeoverPolicy, "gaze") === "active"
      && payload.command?.operation === "vrm.head_gaze.compose"
      && request
      && headGaze?.replace(request)
      && headGazeDriver?.setMode("active")
    ) {
      headGazeMode = "active";
      const sampled = headGaze.sample(payload.generatedAt, { exclusiveHeadOwner: runtimeExclusiveHeadOwner !== null });
      headGazeDriver.apply(sampled);
      takeoverResult(payload, "applied", "runtime is the sole normalized-head gaze writer; eye direction remains legacy", sampled ? `yaw=${sampled.yaw.toFixed(3)},pitch=${sampled.pitch.toFixed(3)}` : undefined);
      return true;
    }
    setHeadGazeMode("legacy");
    takeoverResult(
      payload,
      payload.requestedMode === "active" ? "fallback_legacy" : payload.effectiveMode === "shadow" ? "shadow" : "legacy",
      payload.requestedMode === "active" ? "controlled HeadLook writer is unavailable; legacy head behavior retained" : "legacy head behavior retained",
    );
    return true;
  }
  if (payload.channel === "eye") {
    const request = payload.command?.gazeRequest;
    if (payload.effectiveMode === "shadow" && request && eyeGaze?.replace(request)) {
      setEyeGazeMode("shadow");
      const sampled = eyeGaze.sample(payload.generatedAt, runtimeExclusiveHeadOwner !== null);
      takeoverResult(payload, "shadow", "native EyeLook observed without writing VRM LookAt", sampled ? `yaw=${sampled.yawDeg.toFixed(2)},pitch=${sampled.pitchDeg.toFixed(2)}` : undefined);
      return true;
    }
    if (
      payload.effectiveMode === "active"
      && payload.writer === "runtime"
      && latestTakeoverPolicy !== null
      && requestedTakeoverMode(latestTakeoverPolicy, "eye") === "active"
      && payload.command?.operation === "vrm.eye_gaze.compose"
      && request
      && eyeGaze?.replace(request)
      && eyeGazeDriver?.setMode("active")
    ) {
      eyeGazeMode = "active";
      const sampled = eyeGaze.sample(payload.generatedAt, runtimeExclusiveHeadOwner !== null);
      eyeGazeDriver.apply(sampled);
      takeoverResult(payload, "applied", "runtime is the sole VRM LookAt writer; blink openness remains independent", sampled ? `yaw=${sampled.yawDeg.toFixed(2)},pitch=${sampled.pitchDeg.toFixed(2)}` : undefined);
      return true;
    }
    setEyeGazeMode("legacy");
    takeoverResult(payload, payload.requestedMode === "active" ? "fallback_legacy" : payload.effectiveMode === "shadow" ? "shadow" : "legacy", payload.requestedMode === "active" ? "native VRM LookAt is unavailable; legacy eye direction retained" : "legacy eye direction retained");
    return true;
  }
  if (payload.channel === "blink") {
    const request = payload.command?.blinkRequest;
    if (payload.effectiveMode === "shadow" && request && blinkRuntime?.replace(request)) {
      setBlinkMode("shadow");
      const sampled = blinkRuntime.sample(payload.generatedAt);
      takeoverResult(payload, "shadow", "blink envelope observed without replacing the legacy blink writer", sampled ? `closure=${sampled.closure.toFixed(3)}` : undefined);
      return true;
    }
    if (
      payload.effectiveMode === "active"
      && payload.writer === "runtime"
      && latestTakeoverPolicy !== null
      && requestedTakeoverMode(latestTakeoverPolicy, "blink") === "active"
      && payload.command?.operation === "vrm.blink.apply_envelope"
      && request
      && blinkRuntime?.replace(request)
      && blinkDriver?.setMode("active")
    ) {
      blinkMode = "active";
      const sampled = blinkRuntime.sample(payload.generatedAt);
      blinkDriver.apply(sampled);
      takeoverResult(payload, "applied", "runtime blink envelope is the sole eye-closure writer; expression and EyeLook remain independent", blinkDriver.diagnostics().ownedExpressions.join(","));
      return true;
    }
    setBlinkMode("legacy");
    takeoverResult(payload, payload.requestedMode === "active" ? "fallback_legacy" : payload.effectiveMode === "shadow" ? "shadow" : "legacy", payload.requestedMode === "active" ? "native blink target is unavailable; legacy blink writer retained" : "legacy blink writer retained");
    return true;
  }
  controllerSessionId = payload.sessionId;
  actionController?.setCurrentBaseline({ intentId: payload.intentId, stateRevision: payload.stateRevision, resourceName: idleAction?.getClip().name });
  const decision = decideGestureTakeover(payload);
  if (decision.kind === "shadow") {
    takeoverResult(payload, "shadow", "retargeted command observed without writing the mixer", payload.command?.resourceName);
    return true;
  }
  if (decision.kind === "idle_tick") {
    takeoverResult(payload, "safe_noop", "no gesture requested this tick; current action keeps playing");
    return true;
  }
  if (decision.kind === "handoff") {
    actionController?.interruptAll("legacy_writer_resumed");
    takeoverResult(
      payload,
      payload.requestedMode === "active" ? "fallback_legacy" : "legacy",
      decision.reason === "gate_closed"
        ? "gesture takeover gate is closed; legacy writer resumed"
        : "runtime gesture writer is inactive; legacy writer resumed",
    );
    return true;
  }
  if (!payload.command) {
    takeoverResult(payload, "safe_noop", "no gesture requested this tick; current action keeps playing");
    return true;
  }
  const isProceduralTouch = payload.command.operation === "three.wrapper.touch_reaction";
  const isGesture = payload.command.operation === "three.action_controller.play_once" || isProceduralTouch;
  const isPerformance = payload.command.operation === "three.action_controller.play_performance";
  const resourceName = isProceduralTouch
    ? THREE_PROCEDURAL_TOUCH_REACTION_CLIP
    : payload.command.resourceName;
  if ((!isGesture && !isPerformance) || !resourceName || !actionController) {
    actionController?.interruptAll("runtime_command_unsupported");
    takeoverResult(payload, "fallback_legacy", "runtime gesture command or controller is unavailable");
    return false;
  }
  const actionId = payload.command.commandId;
  const existing = actionController.snapshot().activeActions.find((item) => item.actionId === actionId);
  if (existing) {
    takeoverResult(payload, "applied", "matching runtime gesture is already active", existing.resolvedResource);
    return true;
  }
  const profile = controlProfilesByClip.get(resourceName);
  if (!profile || (isGesture && !gestureComposition) || (isPerformance && !performanceComposition)) {
    takeoverResult(payload, "fallback_legacy", "3D action asset has no control profile for safe composition");
    return false;
  }
  const performancePlan = isPerformance
    ? performanceComposition!.plan(actionId, profile, payload.command.claims)
    : undefined;
  const gesturePlan = isGesture
    ? gestureComposition!.plan(actionId, profile, payload.command.claims)
    : undefined;
  const compositionExecutable = performancePlan?.executable ?? gesturePlan?.executable ?? false;
  const compositionWarnings = performancePlan?.warnings ?? gesturePlan?.warnings ?? [];
  if (!compositionExecutable) {
    const active = actionController.snapshot().activeActions[0];
    if (active) {
      takeoverResult(payload, "applied", "unsafe incoming asset was rejected; current runtime action remains the sole writer", active.resolvedResource);
      return true;
    }
    takeoverResult(payload, "fallback_legacy", compositionWarnings.join("; ") || "3D action composition rejected the asset");
    return false;
  }
  const actionToken = payload.command.actionToken ?? actionId;
  releaseBaselineBeforeMixer();
  const result = actionController.play({
    actionId,
    actionToken,
    resourceName,
    claims: payload.command.claims,
    priority: payload.command.priority,
    interrupt: "lower",
    issuedAt: payload.generatedAt,
    ...(payload.command.expiresAt !== undefined ? { ttlMs: Math.max(0, payload.command.expiresAt - payload.generatedAt) } : {}),
    fadeInSec: actionFadeFor(profile.durationSec).fadeIn,
    fadeOutSec: actionFadeFor(profile.durationSec).fadeOut,
  });
  if (result.status === "started") {
    const activated = performancePlan
      ? performanceComposition!.activate(performancePlan, actionToken)
      : gestureComposition!.activate(gesturePlan!);
    if (!activated) {
      actionController.interrupt(actionId, "body_composition_activation_failed");
      takeoverResult(payload, "fallback_legacy", "3D action composition could not acquire the model-scoped contribution");
      return false;
    }
    runtimeGestureActive = gestureComposition?.hasActiveGesture() ?? false;
    runtimePerformanceActive = performanceComposition?.hasActivePerformance() ?? false;
    if (payload.command.claims?.gaze === "exclusive") runtimeExclusiveHeadOwner = { actionId, actionToken };
    refreshRuntimeBaselineMask();
    takeoverResult(payload, "applied", result.reason, result.resolvedResource);
    return true;
  }
  const active = actionController.snapshot().activeActions[0];
  if (active) {
    takeoverResult(
      payload,
      "applied",
      `${result.reason}; current runtime action remains the sole writer`,
      active.resolvedResource,
    );
    return true;
  }
  actionController.interruptAll("runtime_action_fallback");
  takeoverResult(payload, "fallback_legacy", result.reason);
  return false;
}

watch(() => props.modelUrl, loadModel);
watch(() => props.pokeNonce, () => {
  const gestureMode = latestTakeoverPolicy
    ? requestedTakeoverMode(latestTakeoverPolicy, "gesture")
    : "shadow";
  if (gestureMode !== "active") pokeAt = performance.now() / 1000;
});

onMounted(() => {
  if (!canvas.value) return;
  renderer = new THREE.WebGLRenderer({ canvas: canvas.value, alpha: true, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.setClearColor(0x000000, 0);
  scene = new THREE.Scene();
  hemiLight = new THREE.HemisphereLight(0xffffff, 0x576172, 2.2);
  scene.add(hemiLight);
  keyLight = new THREE.DirectionalLight(0xffffff, 2.4);
  keyLight.position.set(2, 3, 4);
  scene.add(keyLight);
  fillLight = new THREE.DirectionalLight(0xb9d5ff, 1.1);
  fillLight.position.set(-3, 1, 2);
  scene.add(fillLight);
  camera = new THREE.PerspectiveCamera(30, 1, 0.01, 100);
  canvas.value?.addEventListener("webglcontextlost", onWebglContextLost);
  canvas.value?.addEventListener("webglcontextrestored", onWebglContextRestored);
  loadModel();
  draw();
});

function onWebglContextLost(e: Event) {
  e.preventDefault();
  console.warn("[ThreeStage] WebGL 上下文丢失，等待恢复");
}
function onWebglContextRestored() {
  if (props.modelUrl) void loadModel();
}

onBeforeUnmount(() => {
  canvas.value?.removeEventListener("webglcontextlost", onWebglContextLost);
  canvas.value?.removeEventListener("webglcontextrestored", onWebglContextRestored);
  loadToken++;
  cancelAnimationFrame(frame);
  clearModel();
  renderer?.dispose();
  renderer = null;
  scene = null;
  camera = null;
  hemiLight = null;
  keyLight = null;
  fillLight = null;
});

function reloadMotions(): void {
  void loadModel();
}

import { cropTransparentCanvasToPngDataUrl } from "./utils/canvasPortrait";

function capturePortrait(): string | null {
  if (renderer && scene && camera) {
    try { renderer.render(scene, camera); } catch {  }
  }
  return cropTransparentCanvasToPngDataUrl(canvas.value);
}

defineExpose({
  hitAt,
  capturePortrait,
  playAction,
  previewAction,
  reloadMotions,
  applyBehaviorTakeover,
  applyTakeoverPolicy,
  bodyDiagnostics: () => ({
    noAuthoredAssetMode,
    naturalBaseline: naturalBaseline?.diagnostics(),
    naturalBaselineDriver: naturalBaselineDriver?.diagnostics(),
    gestureComposition: gestureComposition?.diagnostics(),
    performanceComposition: performanceComposition?.diagnostics(),
    expressionComposition: expressionComposition?.diagnostics(),
    expressionDriver: expressionDriver?.diagnostics(),
    headGaze: headGaze?.diagnostics(),
    headGazeDriver: headGazeDriver?.diagnostics(),
    eyeGaze: eyeGaze?.diagnostics(),
    eyeGazeDriver: eyeGazeDriver?.diagnostics(),
    blinkRuntime: blinkRuntime?.diagnostics(),
    blinkDriver: blinkDriver?.diagnostics(),
    runtimeExclusiveHeadOwner,
    transitionStabilizer: transitionStabilizer?.diagnostics(),
    actionController: actionController?.snapshot(),
    idleBase: idleAction
      ? { clip: idleAction.getClip().name, durationSec: +idleAction.getClip().duration.toFixed(2), weight: +idleAction.getEffectiveWeight().toFixed(3), running: idleAction.isRunning() }
      : null,
    restPose: restPoseDiagnostics(),
    recentTakeovers: [...recentTakeovers],
  }),
});
</script>

<style scoped>
.three-stage {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  pointer-events: none;
  z-index: 2;
}
</style>
