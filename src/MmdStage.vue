<template>
  <canvas ref="canvas" class="mmd-stage" data-tauri-drag-region></canvas>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import * as THREE from "three";
import { ThreeMmdLoader, initCore } from "@yohawing/three-mmd-loader";
import {
  createCustomBulletMmdPhysicsBackend,
  loadCustomBulletMmdModule,
  type MmdPhysicsBackend,
} from "@yohawing/three-mmd-loader/physics";
import type { AvatarCapabilityReportPayload } from "../shared/protocol";
import { AVATAR_PORT } from "../shared/protocol";
import type { BehaviorTakeoverCommandPayload, BehaviorTakeoverResultPayload } from "../shared/behavior/RealTakeover";
import { loadMotionAssetCatalog } from "./embodiment/MotionAssetCatalog";
import { decideGestureTakeover } from "./embodiment/GestureTakeoverDecision";
import { ThreeMouseLookDriver, ThreeMouseLookRuntime, calmFromFocus } from "./embodiment/ThreeMouseLook";
import { createMmdIdleBootstrapVmd, MMD_IDLE_BOOTSTRAP_SECONDS } from "./embodiment/MmdIdleBootstrap";
import { expressionMorphCandidates, MmdExpressionRuntime, type MmdExpressionDiagnostics } from "./embodiment/MmdExpression";
import type { MouthVisemes } from "./embodiment/mouthEnvelope";
import { expandGroupMorphs, MmdMorphWriter, probeMorphVisibility, readRuntimeMorphs } from "./embodiment/MmdMorphProbe";
import { keepPhysicsContinuous, observeMmdPhysics, setAnimationKeepingPhysics } from "./embodiment/MmdPhysicsContinuity";
import {
  bridgeSecondsFor, buildBridgeVmd, localRestPosition, MMD_FPS, MMD_REST_POSE, poseGaps, readVmdBoneNameBytes,
  posePositionGaps, readVmdFirstPose, vmdPoseFromThreeBone, type MmdBoneGap, type MmdBonePose,
} from "./embodiment/MmdPoseBridge";

const MMD_MIN_EVAL_SECONDS = 1 / 240;
import { computeStageViewport, easeBust, stageClipHeight, stageClipPath, wantsBust } from "./embodiment/stageViewport";
import { cameraDistanceFor, computeStageFraming } from "./embodiment/stageFraming";
import { touchVisualProfile, type TouchRegion } from "./embodiment/touchRegion";
import { measureHeadWidth, measurePosedBounds } from "./embodiment/modelBounds";
import { motionTranslationScale, scaleAnimationTranslations, scalePoseTranslations } from "./embodiment/MmdMotionScale";

const props = defineProps<{
  modelUrl: string;
  target: HTMLElement | null;
  bust: boolean;
  fullH?: number;
  cropH?: number;
  mouth?: number;
  mouthVisemes?: MouthVisemes | null;
  emotion?: string;
  energy?: number;
  ownerFocus?: number | null;
  lowPower?: boolean;
  mood?: number;
  intensity?: number;
  pokeNonce?: number;
  pokeRegion?: TouchRegion;
  cursor?: { x: number; y: number } | null;
  avatarMap?: { name: string; kind: string; emotion?: string; faces?: string[] }[] | null;
  tuning?: { zoom?: number; offsetX?: number; offsetY?: number; rotationY?: number; pitchDeg?: number; light?: number; exposure?: number } | null;
}>();
const emit = defineEmits<{
  capabilities: [report: AvatarCapabilityReportPayload];
  "takeover-result": [result: BehaviorTakeoverResultPayload];
  bodyWarning: [payload: { modelId: string; bone: string; degrees: number; context: string }];
}>();

const canvas = ref<HTMLCanvasElement | null>(null);
let bustT = 0;
let lastClipPath = "";
let renderer: THREE.WebGLRenderer | null = null;
let scene: THREE.Scene | null = null;
let camera: THREE.PerspectiveCamera | null = null;
let hemiLight: THREE.HemisphereLight | null = null;
let keyLight: THREE.DirectionalLight | null = null;
let wrapper: THREE.Group | null = null;
let model: any = null;
let modelHeight = 1;
let modelWidth = 1;
let headWorldY: number | undefined;
let headWorldW: number | undefined;
let frame = 0;
let loadToken = 0;
let startedAt = performance.now() / 1000;
let pokeAt = -10;
let physicsBackend: MmdPhysicsBackend | null = null;
let loaderPromise: Promise<ThreeMmdLoader> | null = null;
let currentLoader: ThreeMmdLoader | null = null;
let idleAnimation: any = null;
let pendingIdleScale: unknown = null;
let translationScale = 1;
const libraryMotions = new Map<string, any>();
const libraryMotionSemantics = new Map<string, string[]>();
let activeMotion: string | null = null;
let motionStartedAt = 0;
let motionDuration = 0;
let expression: MmdExpressionRuntime | null = null;
let lastFrameAt = performance.now() / 1000;

const CORE_WASM_URL = "/mmd/mmd_anim_wasm_bg.wasm";
const BULLET_SCRIPT_URL = "/mmd/mmd_bullet.js";

async function mmdLoader(): Promise<ThreeMmdLoader> {
  if (loaderPromise) return loaderPromise;
  loaderPromise = (async () => {
    const core = await initCore({ wasmUrl: CORE_WASM_URL });
    try {
      const bullet = await loadCustomBulletMmdModule({ scriptUrl: BULLET_SCRIPT_URL });
      physicsBackend = createCustomBulletMmdPhysicsBackend(bullet, { fixedTimeStep: 1 / 60, maxSubSteps: 3 });
      return new ThreeMmdLoader({ core, runtime: { physics: "external", physicsBackend } });
    } catch (error) {
      console.warn("[MMD] 物理起不来，降级为无物理表现：", error);
      return new ThreeMmdLoader({ core });
    }
  })().catch((err) => {
    loaderPromise = null;
    throw err;
  });
  return loaderPromise;
}

function clearModel() {
  if (wrapper && scene) scene.remove(wrapper);
  wrapper?.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    for (const material of (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).filter(Boolean)) {
      const values = material as unknown as Record<string, unknown>;
      for (const v of Object.values(values)) {
        if (v instanceof THREE.Texture) v.dispose();
      }
      (material as THREE.Material).dispose();
    }
  });
  wrapper = null;
  model = null;
  idleAnimation = null;
  idleVmdBytes = null;
  libraryMotions.clear();
  libraryMotionBytes.clear();
  bridgeToken++;
  bridging = null;
  swapping = false;
  mouseLookDriver?.dispose(); mouseLookDriver = null;
  mouseLook?.dispose(); mouseLook = null;
  mouseLookHead = null;
  mouseLookTarget = null;
  jerkPrevious.clear();
  activeMotion = null;
  expression?.reset();
  expression = null;
}

async function loadModel() {
  const token = ++loadToken;
  clearModel();
  if (!scene || !props.modelUrl) return;
  try {
    const loader = await mmdLoader();
    currentLoader = loader;
    const loaded: any = await loader.loadModel(props.modelUrl);
    if (token !== loadToken || !scene) return;

    const root: THREE.Object3D = loaded.root;
    wrapper = new THREE.Group();
    wrapper.add(root);
    scene.add(wrapper);

    collectMmdBones(root);

    idleAnimation = null;
    try {
      idleVmdBytes = createMmdIdleBootstrapVmd();
      const { animation } = await loader.loadAnimation(idleVmdBytes);
      pendingIdleScale = animation;
      if (token !== loadToken) return;
      idleAnimation = animation;
      loaded.setAnimation(animation);
      loaded.update(0);
      settlePhysics(loaded);
    } catch (error) {
      console.warn("[MMD] 引导待机动作载入失败，物理不会启动：", error);
    }

    const box = measurePosedBounds(root);
    const size = new THREE.Vector3();
    box.getSize(size);
    modelHeight = Math.max(0.001, size.y);
    modelWidth = Math.max(0.001, size.x);
    root.position.y = -box.min.y;
    translationScale = motionTranslationScale(modelHeight);
    if (pendingIdleScale) {
      const idleShift = scaleAnimationTranslations(pendingIdleScale, translationScale);
      if (idleShift.bones && translationScale !== 1) setAnimationKeepingPhysics(loaded, pendingIdleScale, MMD_MIN_EVAL_SECONDS);
      pendingIdleScale = null;
    }
    headWorldY = undefined;
    headWorldW = undefined;
    let headWorldRaw: number | undefined;
    root.traverse((node) => {
      if (node.name === "頭" || node.name === "head" || node.name === "Head") {
        headWorldRaw = node.getWorldPosition(new THREE.Vector3()).y;
        headWorldY = headWorldRaw - box.min.y;
      }
    });
    const headMeasure = headWorldRaw !== undefined ? measureHeadWidth(root, headWorldRaw) : null;
    headWorldW = headMeasure && headMeasure.sampled > 0 ? headMeasure.width : undefined;
    console.log(`[取景] 头宽量测：${headMeasure?.sampled ?? 0} 个顶点`
      + `${headWorldW !== undefined ? ` → 宽 ${headWorldW.toFixed(3)}（身高 ${modelHeight.toFixed(3)}）` : "（没量到，退回「头是方的」近似）"}`);

    model = loaded;
    startedAt = performance.now() / 1000;
    expression = new MmdExpressionRuntime(root, buildMorphIntel(root));
    expression.setEmotionOverrides(emotionOverrides());
    await loadLibraryMotions(loader, token);
    reportCapabilities(root);
    let bones = 0;
    root.traverse((node) => { if ((node as THREE.Bone).isBone) bones++; });
    console.log(`[MMD] 已加载 ${props.modelUrl}：${bones} 骨骼，高 ${modelHeight.toFixed(2)}，物理 ${physicsBackend ? "开" : "关"}，核心 ${loaded?.diagnostics?.core?.kind ?? "?"}`);
    const ex = expression.diagnostics();
    console.log(`[MMD] 表情层：morph 共 ${ex.totalMorphs}｜眨眼 ${ex.blink ? "有" : "无"}｜口型 ${ex.vowels}/5｜可用情绪 ${ex.emotions.length} 种`);
    emit("bodyWarning", {
      modelId: props.modelUrl,
      bone: "MMD表情",
      degrees: ex.totalMorphs,
      context: `morph 共 ${ex.totalMorphs}｜眨眼 ${ex.blink ? "有" : "无"}｜口型 ${ex.vowels}/5`
        + `｜能演的情绪 ${ex.emotions.length} 种${ex.emotions.length ? `（${ex.emotions.slice(0, 8).join("、")}）` : ""}`
        + `｜实测无效已跳过 ${ex.deadMorphs.length} 个${ex.deadMorphs.length ? `（${ex.deadMorphs.join("、")}）` : ""}`
        + `｜实际 morph 名前 24 个 = ${expression.morphNames().slice(0, 24).join("、") || "(一个都没有)"}`,
    });
  } catch (error) {
    if (token === loadToken) {
      clearModel();
      console.warn("[MMD] 模型加载失败：", props.modelUrl, error);
    }
  }
}

async function loadLibraryMotions(loader: ThreeMmdLoader, token: number) {
  libraryMotions.clear();
  libraryMotionBytes.clear();
  libraryMotionSemantics.clear();
  let entries: Awaited<ReturnType<typeof loadMotionAssetCatalog>> = [];
  try {
    entries = (await loadMotionAssetCatalog(props.modelUrl)).filter((entry) => entry.source.format === "vmd");
  } catch (error) {
    console.warn("[MMD] 动作素材库读取失败，只保留待机：", error);
    return;
  }
  for (const entry of entries) {
    if (token !== loadToken) return;
    try {
      const url = entry.sourceUrl.startsWith("http") ? entry.sourceUrl : `http://localhost:${AVATAR_PORT}${entry.sourceUrl}`;
      const raw = new Uint8Array(await (await fetch(url)).arrayBuffer());
      const { animation } = await loader.loadAnimation(raw);
      const shift = scaleAnimationTranslations(animation, translationScale);
      if (shift.bones && translationScale !== 1) {
        console.log(`[MMD] 「${entry.source.originalFileName}」位移按身高归一 ×${translationScale.toFixed(2)}（${shift.bones} 根骨，最大 ${shift.maxBefore.toFixed(2)} 单位）`);
      }
      const clipName = `vmd:${entry.source.sha256.slice(0, 12)}:0`;
      libraryMotions.set(clipName, animation);
      libraryMotionBytes.set(clipName, raw);
      libraryMotionSemantics.set(clipName, [...(entry.binding.semanticActions ?? [])]);
    } catch (error) {
      console.warn("[MMD] 这条动作加载失败，跳过：", entry.source.originalFileName, error);
    }
  }
  if (libraryMotions.size) console.log(`[MMD] 动作素材库：${libraryMotions.size} 个可用动作`);
}

const BRIDGE_MIN_GAP_DEGREES = 5;

let idleVmdBytes: Uint8Array | null = null;
const libraryMotionBytes = new Map<string, Uint8Array>();
let bridging: { startedAt: number; seconds: number; then: () => void } | null = null;
let swapping = false;
let swappingSince = 0;
const SWAP_WATCHDOG_SECONDS = 1.5;
let bridgeToken = 0;

let bridgeReports = 0;
function reportBridge(
  gaps: readonly MmdBoneGap[], shifts: readonly MmdBoneGap[], bridged: boolean,
  missing: readonly string[], authored: boolean, seconds: number,
): void {
  if (bridgeReports++ >= 4 && !missing.length) return;
  const gap = gaps[0]?.degrees ?? 0;
  const worst = gaps.slice(0, 5).map((item) => `${item.bone} ${item.degrees.toFixed(0)}°`).join("、");
  const moved = shifts.filter((item) => item.degrees > 0.05).slice(0, 4)
    .map((item) => `${item.bone} ${item.degrees.toFixed(2)}`).join("、");
  emit("bodyWarning", {
    modelId: props.modelUrl,
    bone: "MMD过渡",
    degrees: Math.round(gap * 10) / 10,
    context: (bridged
      ? `姿势落差 ${gap.toFixed(1)}°（${worst}），已插入 ${seconds.toFixed(2)}s 过渡`
      : `姿势落差 ${gap.toFixed(1)}°（${worst}），在 ${BRIDGE_MIN_GAP_DEGREES}° 以内，直接切`)
      + (moved ? `｜位移 ${moved}` : "｜无位移")
      + (authored ? "" : "｜⚠ 读不到 preAppendTransforms，退回读渲染后的骨头（付与/IK/物理会被当成作者写的值算进去）")
      + (missing.length
        ? `｜⚠ ${missing.length} 根骨头读不到当前姿势（${missing.slice(0, 6).join("、")}），它们会被当成静止姿势掰回去`
        : ""),
  });
}

function authoredTransforms(): Array<{ position: THREE.Vector3; quaternion: THREE.Quaternion }> | null {
  const list = (model as { runtime?: { preAppendTransforms?: unknown } } | null)?.runtime?.preAppendTransforms;
  return Array.isArray(list) && list.length ? list : null;
}

function readAuthoredPose(names: Iterable<string>): { pose: Map<string, MmdBonePose>; authored: boolean } {
  const wanted = new Set(names);
  const pose = new Map<string, MmdBonePose>();
  const bones = mmdSkeletonBones.length ? mmdSkeletonBones : mmdAllBones;
  const raw = mmdSkeletonBones.length ? authoredTransforms() : null;
  const snapshots = raw && raw.length === bones.length ? raw : null;
  for (let index = 0; index < bones.length; index++) {
    const node = bones[index]!;
    const name = mmdBoneName(node);
    if (!wanted.has(name) || pose.has(name)) continue;
    const snapshot = snapshots?.[index];
    const position = snapshot?.position ?? node.position;
    const quaternion = snapshot?.quaternion ?? node.quaternion;
    const restLocal = localRestPosition(
      node.userData?.mmdRestPosition as [number, number, number] | undefined,
      node.parent?.userData?.mmdRestPosition as [number, number, number] | undefined,
    );
    pose.set(name, vmdPoseFromThreeBone(position, quaternion, restLocal));
  }
  return { pose, authored: snapshots !== null };
}

async function swapAnimation(targetBytes: Uint8Array | null, apply: () => void): Promise<void> {
  const token = ++bridgeToken;
  bridging = null;
  swapping = true;
  swappingSince = performance.now() / 1000;
  const settle = (run: boolean) => {
    if (token !== bridgeToken) return;
    swapping = false;
    if (run) apply();
  };
  if (!model || !targetBytes || !mmdAllBones.length) { settle(true); return; }

  const names = new Map(readVmdBoneNameBytes(targetBytes));
  const outgoing = activeMotion ? libraryMotionBytes.get(activeMotion) : idleVmdBytes;
  if (outgoing) for (const [name, bytes] of readVmdBoneNameBytes(outgoing)) if (!names.has(name)) names.set(name, bytes);

  const { pose: from, authored } = readAuthoredPose(names.keys());
  const missing = [...names.keys()].filter((name) => !from.has(name));
  const to = readVmdFirstPose(targetBytes);
  scalePoseTranslations(to, translationScale);
  for (const name of names.keys()) if (!to.has(name)) to.set(name, MMD_REST_POSE);

  const gaps = poseGaps(from, to);
  const shifts = posePositionGaps(from, to);
  const gap = gaps[0]?.degrees ?? 0;
  if (gap < BRIDGE_MIN_GAP_DEGREES) { reportBridge(gaps, shifts, false, missing, authored, 0); settle(true); return; }

  const bridgeSeconds = bridgeSecondsFor(gap);
  let bridgeAnimation: unknown;
  try {
    const frames = Math.max(2, Math.round(bridgeSeconds * MMD_FPS));
    const loaded = await currentLoader?.loadAnimation(buildBridgeVmd(names, from, to, frames));
    bridgeAnimation = loaded?.animation;
  } catch (error) {
    console.warn("[MMD] 过渡桥合成失败，退回硬切：", error);
  }
  if (token !== bridgeToken || !model) { settle(false); return; }
  if (!bridgeAnimation) { settle(true); return; }

  reportBridge(gaps, shifts, true, missing, authored, bridgeSeconds);
  lastSwapAt = performance.now() / 1000;
  notePhysicsPatch(setAnimationKeepingPhysics(model, bridgeAnimation, MMD_MIN_EVAL_SECONDS));
  swapping = false;
  bridging = {
    startedAt: performance.now() / 1000,
    seconds: bridgeSeconds,
    then: () => { if (token === bridgeToken) apply(); },
  };
}

function facesOf(action: string): string[] {
  return props.avatarMap?.find((it) => it.name === action)?.faces ?? [];
}

function playAction(name: string): boolean {
  const animation = libraryMotions.get(name);
  if (!animation) return expression?.playAccent([name]) ?? false;
  if (!model) return false;
  const faces = facesOf(name);
  if (faces.length) {
    const ok = expression?.playAccent(faces) ?? false;
    console.log(`[MMD] 动作「${name}」配的表情：${faces.join("、")}${ok ? "" : " —— ⚠没推上去（模型里找不到这些 morph）"}`);
  }
  void swapAnimation(libraryMotionBytes.get(name) ?? null, () => {
    if (!model) return;
    lastSwapAt = performance.now() / 1000;
    activeMotion = name;
    motionStartedAt = performance.now() / 1000;
    notePhysicsPatch(setAnimationKeepingPhysics(model, animation, MMD_MIN_EVAL_SECONDS));
    motionDuration = Math.max(0.5, (animation.metadata?.maxFrame ?? 60) / 30 + 0.2);
  });
  return true;
}

function returnToIdle() {
  if (!model || !idleAnimation) return;
  void swapAnimation(idleVmdBytes, () => {
    if (!model) return;
    lastSwapAt = performance.now() / 1000;
    activeMotion = null;
    startedAt = performance.now() / 1000;
    notePhysicsPatch(setAnimationKeepingPhysics(model, idleAnimation, MMD_MIN_EVAL_SECONDS));
  });
}

let physicsPatchWarned = false;
let physicsRewinds = 0;
let physicsResetCount = 0;
let physicsWasPending = false;

const MMD_REST_DEG = 1.5;
const MMD_REST_RATIO = 0.04;
let mmdRestSince = 0;
let mmdRestWarned = false;
let mmdBones: THREE.Object3D[] = [];
let mmdAllBones: THREE.Object3D[] = [];
let mmdSkeletonBones: THREE.Object3D[] = [];

let mouseLook: ThreeMouseLookRuntime | null = null;
let mouseLookDriver: ThreeMouseLookDriver | null = null;
let mouseLookTarget: { x: number; y: number } | null = null;
let mouseLookHead: THREE.Object3D | null = null;
const mouseLookHeadPos = new THREE.Vector3();

function findLookBones(): Partial<Record<"chest" | "neck" | "head", THREE.Object3D>> {
  const want: Record<string, "chest" | "neck" | "head"> = { "上半身2": "chest", "首": "neck", "頭": "head" };
  const out: Partial<Record<"chest" | "neck" | "head", THREE.Object3D>> = {};
  for (const node of mmdAllBones) {
    const slot = want[mmdBoneName(node)];
    if (slot && !out[slot]) out[slot] = node;
  }
  return out;
}

function updateMouseLookTarget(rect: DOMRect): void {
  const cursor = props.cursor;
  if (!cursor || !mouseLookHead || !camera || rect.width <= 0 || rect.height <= 0) {
    mouseLookTarget = null;
    return;
  }
  mouseLookHead.getWorldPosition(mouseLookHeadPos).project(camera);
  const headCssX = rect.left + (mouseLookHeadPos.x * 0.5 + 0.5) * rect.width;
  const headCssY = rect.top + (-mouseLookHeadPos.y * 0.5 + 0.5) * rect.height;
  const reachX = Math.max(240, window.screen.width * 0.35);
  const reachY = Math.max(180, window.screen.height * 0.35);
  mouseLookTarget = { x: (cursor.x - headCssX) / reachX, y: (cursor.y - headCssY) / reachY };
}

const MMD_TRUNK_BONES = [
  "センター", "上半身", "上半身2", "首", "頭",
  "左肩", "右肩", "左腕", "右腕", "左ひじ", "右ひじ", "左手首", "右手首",
];

function mmdBoneName(node: THREE.Object3D): string {
  const japanese = node.userData?.mmdBoneName;
  return typeof japanese === "string" && japanese ? japanese : node.name;
}

function collectMmdBones(root: THREE.Object3D | undefined): void {
  mmdBones = [];
  root?.traverse((node) => { if ((node as THREE.Bone).isBone) mmdBones.push(node); });
  if (!mmdBones.length) {
    root?.traverse((node) => {
      const skeleton = (node as THREE.SkinnedMesh).skeleton;
      if (skeleton?.bones?.length) for (const bone of skeleton.bones) if (!mmdBones.includes(bone)) mmdBones.push(bone);
    });
  }
  mmdAllBones = mmdBones;
  mouseLookDriver?.dispose();
  mouseLook?.dispose();
  const lookBones = findLookBones();
  mouseLookHead = lookBones.head ?? null;
  mouseLook = new ThreeMouseLookRuntime(props.modelUrl);
  mouseLookDriver = new ThreeMouseLookDriver(props.modelUrl, lookBones);
  mmdSkeletonBones = [];
  root?.traverse((node) => {
    const skeleton = (node as THREE.SkinnedMesh).skeleton;
    if (!mmdSkeletonBones.length && skeleton?.bones?.length) mmdSkeletonBones = [...skeleton.bones];
  });
  const total = mmdBones.length;
  const trunk = mmdBones.filter((node) => MMD_TRUNK_BONES.includes(mmdBoneName(node)));
  if (trunk.length >= 4) mmdBones = trunk;
  const look = mouseLookDriver?.diagnostics();
  emit("bodyWarning", {
    modelId: props.modelUrl,
    bone: "MMD注视",
    degrees: look?.bones.length ?? 0,
    context: look?.supported
      ? `头部跟随光标已就绪：${look.bones.join("、")}（对应 上半身2/首/頭）`
      : "⚠ 头部跟随光标【没装上】：这个模型缺少 上半身2/首/頭 里可用的骨头，注视整层跳过",
  });
  emit("bodyWarning", {
    modelId: props.modelUrl,
    bone: "MMD巡检",
    degrees: mmdBones.length,
    context: !total
      ? "⚠ 一根骨头都没找到，静止姿势巡检【没装上】——它会一直沉默，别把沉默当正常"
      : trunk.length >= 4
        ? `巡检就绪：盯 ${trunk.length} 根主干骨（整副骨架 ${total} 根）`
        : `⚠ 退回整副骨架 ${total} 根：没认出标准主干骨。实际骨名前 16 个 = ${mmdBones.slice(0, 16).map((n) => mmdBoneName(n) || "(无名)").join(" | ")}`,
  });
}

function mmdActiveBoneRatio(): number {
  if (!mmdBones.length) return 1;
  let active = 0;
  for (const node of mmdBones) {
    const deg = THREE.MathUtils.radToDeg(2 * Math.acos(Math.min(1, Math.abs(node.quaternion.w))));
    if (deg > MMD_REST_DEG) active++;
  }
  return active / mmdBones.length;
}

const MMD_JERK_DEGREES = 12;
const jerkPrevious = new Map<THREE.Object3D, THREE.Quaternion>();
let jerkReports = 0;
function reportPoseJerk(nowSec: number): void {
  if (!model || jerkReports >= 12) return;
  let worst = 0;
  let worstBone = "";
  let jumped = 0;
  let jumpedTrunk = 0;
  const trunk = new Set(mmdBones);
  for (const node of mmdAllBones) {
    const before = jerkPrevious.get(node);
    if (!before) { jerkPrevious.set(node, node.quaternion.clone()); continue; }
    const moved = THREE.MathUtils.radToDeg(before.angleTo(node.quaternion));
    before.copy(node.quaternion);
    if (moved > worst) { worst = moved; worstBone = mmdBoneName(node); }
    if (moved >= MMD_JERK_DEGREES) { jumped++; if (trunk.has(node)) jumpedTrunk++; }
  }
  if (!jumped) return;
  jerkReports++;
  const phase = bridging ? "过渡桥" : swapping ? "等过渡合成" : activeMotion ? "动作中" : "待机";
  emit("bodyWarning", {
    modelId: props.modelUrl,
    bone: "MMD跳变",
    degrees: Math.round(worst),
    context: `一帧内 ${jumped} 根骨头跳超 ${MMD_JERK_DEGREES}°（其中主干 ${jumpedTrunk} 根，`
      + `最大 ${worstBone} ${worst.toFixed(0)}°）｜当时=${phase}`
      + `｜在播=${activeMotion ?? "待机底噪"}｜距上次切换 ${(nowSec - lastSwapAt).toFixed(2)}s`,
  });
}
let lastSwapAt = 0;

function buildMorphIntel(root: THREE.Object3D) {
  const expansion = expandGroupMorphs(readRuntimeMorphs(root));
  if (!renderer || !scene) return { expansion };
  const writer = new MmdMorphWriter(root, expansion);
  const probe = probeMorphVisibility({
    renderer, scene, root, writer, names: expressionMorphCandidates(),
  });
  console.log(`[MMD] morph 探针：${probe.trusted ? "可信" : "不采信"}——${probe.reason}`
    + `｜组表情 ${expansion.size} 个已展开｜实测无效 ${probe.invisible.size} 个`
    + (probe.invisible.size ? `（${[...probe.invisible].join("、")}）` : "")
    + `｜UV 表情 ${writer.uvTargets} 条`);
  return { expansion, invisible: probe.trusted ? probe.invisible : undefined, regions: probe.trusted ? probe.regions : undefined };
}

let faceSignature = "";
function reportFaceState(): void {
  if (!expression) return;
  const active = expression.activeMorphs();
  const signature = `${props.emotion ?? "neutral"}|` + active.map((m) => `${m.name}:${m.value.toFixed(1)}`).join(",");
  if (signature === faceSignature) return;
  faceSignature = signature;
  emit("bodyWarning", {
    modelId: props.modelUrl,
    bone: "MMD脸",
    degrees: active.length,
    context: `情绪=${props.emotion ?? "neutral"}｜精力=${(props.energy ?? -1).toFixed(2)}`
      + `｜生效 morph=${active.map((m) => `${m.name} ${m.value.toFixed(2)}`).join("、") || "（无，脸是模型的默认状态）"}`,
  });
}

function reportRestPose(nowSec: number): void {
  if (!model) return;
  const ratio = mmdActiveBoneRatio();
  if (ratio > MMD_REST_RATIO) { mmdRestSince = 0; mmdRestWarned = false; return; }
  if (!mmdRestSince) { mmdRestSince = nowSec; return; }
  if (mmdRestWarned || nowSec - mmdRestSince < 0.4) return;
  mmdRestWarned = true;
  emit("bodyWarning", {
    modelId: props.modelUrl,
    bone: "MMD静止姿势",
    degrees: +(nowSec - mmdRestSince).toFixed(2),
    context: `整副骨架停在静止姿态已 ${(nowSec - mmdRestSince).toFixed(2)}s`
      + `（${mmdBones.length} 根骨头里只有 ${(ratio * 100).toFixed(1)}% 在动）`
      + ` ｜ 在播=${activeMotion ?? "待机底噪"}`
      + ` ｜ 底噪片段=${idleAnimation ? "有" : "没有"}`
      + ` ｜ 动作已播 ${activeMotion ? (nowSec - motionStartedAt).toFixed(2) : "-"}s / 预期 ${activeMotion ? motionDuration.toFixed(2) : "-"}s`,
  });
}

function reportPhysicsReset(seconds: number): void {
  if (!model) return;
  const state = observeMmdPhysics(model);
  if (!state.readable) return;
  if (!state.pendingReset) { physicsWasPending = false; return; }
  if (physicsWasPending) return;
  physicsWasPending = true;
  physicsResetCount++;
  emit("bodyWarning", {
    modelId: props.modelUrl,
    bone: "MMD物理",
    degrees: physicsResetCount,
    context: `第 ${physicsResetCount} 次整世界重置（裙摆头发会归位）｜`
      + `喂入 ${seconds.toFixed(3)}s ｜ 运行时记的上次 ${state.previousEvaluateSeconds?.toFixed(3) ?? "未设"}s`
      + ` ｜ 在播=${activeMotion ?? "待机底噪"}`,
  });
}
function notePhysicsPatch(result: { kept: boolean; patched: boolean }): void {
  const broken = [
    result.patched ? "" : "时间倒流/整世界重置（previousEvaluateSeconds、pendingReset）",
    result.kept ? "" : "物理世界重建（externalPhysicsData 的对象身份）",
  ].filter(Boolean);
  if (!broken.length || physicsPatchWarned) return;
  physicsPatchWarned = true;
  emit("bodyWarning", {
    modelId: props.modelUrl,
    bone: "MMD物理",
    degrees: broken.length,
    context: `⚠ 物理保活失效（${broken.join(" / ")}）：库的内部结构可能变了。`
      + "后果是每次切动作裙摆头发都会整体归位重来",
  });
}

const PHYSICS_SETTLE_STEPS = 30;
function settlePhysics(loaded: { update: (seconds: number) => void }): void {
  try {
    for (let step = 1; step <= PHYSICS_SETTLE_STEPS; step++) loaded.update(MMD_MIN_EVAL_SECONDS + step / 60);
  } catch (error) {
    console.warn("[MMD] 物理预沉降失败，改为显示后自行沉降：", error);
  }
}

function reportCapabilities(root: THREE.Object3D) {
  const expressions = new Set<string>();
  root.traverse((node) => {
    const mesh = node as THREE.Mesh & { morphTargetDictionary?: Record<string, number> };
    if (mesh.morphTargetDictionary) for (const name of Object.keys(mesh.morphTargetDictionary)) expressions.add(name);
  });
  emit("capabilities", {
    modelId: props.modelUrl,
    bodyKind: "pmx",
    expressions: [...expressions],
    animations: [...libraryMotions.keys()],
    capabilityManifest: {
      schemaVersion: 1,
      modelId: props.modelUrl,
      sourceFormat: "pmx",
      semantic: { channels: {} },
      native: { capabilities: [], animationProfiles: [], preservedUnknownExtensions: [] },
      motionAssets: [...libraryMotionSemantics.entries()].map(([clipName, semanticActions]) => ({
        sourceAssetId: clipName,
        format: "vmd" as const,
        clipName,
        motionClass: "gesture" as const,
        semanticActions: semanticActions as never,
        fidelity: "native_authored" as const,
      })),
      adapters: [],
      generatedAt: new Date().toISOString(),
    },
  });
}

function targetRect(): DOMRect | null {
  const rect = props.target?.getBoundingClientRect();
  return rect && rect.width > 2 && rect.height > 2 ? rect : null;
}

const MMD_MAX_FPS = 60;
const MMD_AWAY_FPS = 20;
let lastDrawAt = 0;
let drawW = 0, drawH = 0;
function draw() {
  frame = requestAnimationFrame(draw);
  if (!renderer || !scene || !camera) return;
  const tick = performance.now();
  if (tick - lastDrawAt < 1000 / (props.lowPower ? MMD_AWAY_FPS : MMD_MAX_FPS) - 2) return;
  lastDrawAt = tick;
  if (window.innerWidth !== drawW || window.innerHeight !== drawH) {
    drawW = window.innerWidth; drawH = window.innerHeight;
    renderer.setSize(drawW, drawH, false);
  }
  renderer.setScissorTest(false);
  renderer.clear();
  const rect = targetRect();
  if (!rect || !wrapper) return;

  bustT = easeBust(bustT, wantsBust(props.bust, rect.width));

  const now = performance.now() / 1000;
  if (model) {
    if (bridging && now - bridging.startedAt >= bridging.seconds) {
      const done = bridging;
      bridging = null;
      done.then();
    }
    if (swapping && now - swappingSince > SWAP_WATCHDOG_SECONDS) {
      swapping = false;
      emit("bodyWarning", {
        modelId: props.modelUrl, bone: "MMD过渡", degrees: 0,
        context: `⚠ 过渡片段合成超过 ${SWAP_WATCHDOG_SECONDS}s 没回来，放弃这次过渡（否则会一直卡着不回待机）`,
      });
    }
    if (!bridging && !swapping && activeMotion && now - motionStartedAt >= motionDuration) returnToIdle();
    const raw = bridging
      ? now - bridging.startedAt
      : activeMotion ? now - motionStartedAt : (now - startedAt) % MMD_IDLE_BOOTSTRAP_SECONDS;
    const seconds = Math.max(MMD_MIN_EVAL_SECONDS, raw);
    if (keepPhysicsContinuous(model, seconds) && physicsRewinds++ === 0) {
      console.log("[MMD] 拦下了一次时间倒流（否则整个物理世界会重置、裙摆头发归位）。之后同类不再刷屏。");
    }
    reportPhysicsReset(seconds);
    reportRestPose(now);
    try { model.update(seconds); }
    catch (error) { console.warn("[MMD] 更新失败，停止驱动：", error); model = null; }
    const dt = Math.min(0.1, Math.max(0, now - lastFrameAt));
    expression?.update(dt, props.emotion, props.mouth ?? 0, props.energy, props.mood, props.intensity, props.mouthVisemes);
    updateMouseLookTarget(rect);
    const lookFrame = mouseLook?.sample(now, {
    calm: calmFromFocus(props.ownerFocus),
      ...(mouseLookTarget ? { target: mouseLookTarget } : {}),
      blocked: activeMotion !== null || bridging !== null,
    });
    mouseLookDriver?.apply(lookFrame);
    reportPoseJerk(now);
    reportFaceState();
  }
  lastFrameAt = now;

  const cfg = props.tuning ?? {};
  wrapper.rotation.y = THREE.MathUtils.degToRad(cfg.rotationY ?? 0);
  wrapper.position.x = 0;
  wrapper.position.y = 0;
  const pokeProgress = now - pokeAt;
  if (!libraryMotions.size && pokeProgress >= 0 && pokeProgress < 0.75) {
    const w = touchVisualProfile(props.pokeRegion).threeWobble;
    const decay = 1 - pokeProgress / 0.75;
    wrapper.rotation.z = Math.sin(pokeProgress * Math.PI * 2 * w.freqHz) * w.rollAmp * decay;
    wrapper.rotation.y += Math.sin(pokeProgress * Math.PI * 1.5 * w.freqHz) * w.yawAmp * decay;
    wrapper.position.y += Math.sin((pokeProgress / 0.75) * Math.PI) * modelHeight * w.liftAmp;
  } else {
    wrapper.rotation.z = 0;
  }

  const fov = THREE.MathUtils.degToRad(camera.fov);
  const framing = computeStageFraming({
    frameW: rect.width, frameH: rect.height, referenceH: props.fullH,
    charW: modelWidth, charH: modelHeight, headY: headWorldY, headW: headWorldW,
    bust: bustT, zoom: cfg.zoom,
  });
  const { visibleHeight, eyeY } = framing;
  const aspect = rect.width / rect.height;
  camera.aspect = aspect;
  const distance = cameraDistanceFor(visibleHeight, fov);
  const panX = -THREE.MathUtils.clamp(cfg.offsetX ?? 0, -0.6, 0.6) * visibleHeight * aspect;
  const panY = THREE.MathUtils.clamp(cfg.offsetY ?? 0, -0.6, 0.6) * visibleHeight;
  const targetY = eyeY + panY;
  const pitch = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(cfg.pitchDeg ?? 0, -30, 40));
  camera.position.set(panX, targetY + Math.sin(pitch) * distance, Math.cos(pitch) * distance);
  camera.near = Math.max(0.01, distance / 100);
  camera.far = distance * 100;
  camera.lookAt(panX, targetY, 0);
  camera.updateProjectionMatrix();

  const light = THREE.MathUtils.clamp(cfg.light ?? 1, 0.15, 3);
  if (hemiLight) hemiLight.intensity = 2.4 * light;
  if (keyLight) keyLight.intensity = 1.6 * light;
  renderer.toneMappingExposure = THREE.MathUtils.clamp(cfg.exposure ?? 1.0, 0.2, 3);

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

watch(() => props.modelUrl, () => { void loadModel(); });
watch(() => props.pokeNonce, () => { pokeAt = performance.now() / 1000; });

onMounted(() => {
  if (!canvas.value) return;
  renderer = new THREE.WebGLRenderer({ canvas: canvas.value, alpha: true, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);
  scene = new THREE.Scene();
  hemiLight = new THREE.HemisphereLight(0xffffff, 0x8a90a0, 2.4);
  scene.add(hemiLight);
  keyLight = new THREE.DirectionalLight(0xffffff, 1.6);
  keyLight.position.set(1, 2, 3);
  scene.add(keyLight);
  camera = new THREE.PerspectiveCamera(30, 1, 0.01, 100);
  canvas.value.addEventListener("webglcontextlost", onMmdContextLost);
  canvas.value.addEventListener("webglcontextrestored", onMmdContextRestored);
  void loadModel();
  draw();
});

function onMmdContextLost(e: Event) {
  e.preventDefault();
  console.warn("[MMD] WebGL 上下文丢失，等待恢复");
}
function onMmdContextRestored() {
  if (props.modelUrl) void loadModel();
}

onBeforeUnmount(() => {
  canvas.value?.removeEventListener("webglcontextlost", onMmdContextLost);
  canvas.value?.removeEventListener("webglcontextrestored", onMmdContextRestored);
  loadToken++;
  cancelAnimationFrame(frame);
  clearModel();
  renderer?.dispose();
  renderer = null;
  scene = null;
  camera = null;
  hemiLight = null;
  keyLight = null;
});

function applyBehaviorTakeover(payload: BehaviorTakeoverCommandPayload): boolean {
  const done = (result: BehaviorTakeoverResultPayload["result"], reason: string, actualTarget?: string) => {
    emit("takeover-result", {
      dispatchId: payload.dispatchId,
      sessionId: payload.sessionId,
      renderer: payload.renderer,
      modelId: payload.modelId,
      channel: payload.channel,
      result,
      ...(actualTarget ? { actualTarget } : {}),
      reason,
    });
    return result === "applied";
  };
  if (payload.modelId !== props.modelUrl) return done("stale", "命令属于另一个模型");
  if (payload.channel !== "gesture") return done("safe_noop", "MMD 只接管 gesture；其余通道在渲染器本地合成");
  const decision = decideGestureTakeover(payload);
  if (decision.kind === "shadow") return done("shadow", "只观察，未写入");
  if (decision.kind === "idle_tick") return done("legacy", "这一拍没有动作要下发（接管仍然生效）");
  if (decision.kind === "handoff") {
    return done("legacy", decision.reason === "gate_closed" ? "闸门未放行，身体交给老链" : "别的写手正在驱动身体");
  }

  const target = payload.command?.resourceName ?? payload.command?.target;
  if (!target) return done("fallback_legacy", "命令里没有可播的片段");
  if (!libraryMotions.has(target)) {
    if (expression?.playAccent([target])) return done("applied", "已作为表情点睛演出", target);
    return done("fallback_legacy", `动作素材库里没有「${target}」`, target);
  }
  return playAction(target)
    ? done("applied", "已按行为意图播放这条动作", target)
    : done("fallback_legacy", "渲染器拒绝了这条动作", target);
}

async function reloadMotions(): Promise<void> {
  if (!model) return;
  const loader = await mmdLoader();
  const token = loadToken;
  await loadLibraryMotions(loader, token);
  if (token !== loadToken) return;
  const root = model.root as THREE.Object3D | undefined;
  if (root) reportCapabilities(root);
}

const TRUNK_BONES = ["センター", "上半身", "首", "頭",
  "左腕", "左ひじ", "左手首", "右腕", "右ひじ", "右手首",
  "左足", "左ひざ", "左足首", "右足", "右ひざ", "右足首"] as const;
function bodyFit(): { missing: string[]; fingers: number; headRatio: number; hint: string } | null {
  const root = model?.root as THREE.Object3D | undefined;
  if (!root) return null;
  const names = new Set<string>();
  let fingers = 0;
  let headY: number | undefined;
  root.traverse((node) => {
    if (!(node as THREE.Bone).isBone) return;
    const name = mmdBoneName(node);
    names.add(name);
    if (/親指|人指|中指|薬指|小指/.test(name)) fingers++;
    if (name === "頭") headY = node.getWorldPosition(new THREE.Vector3()).y;
  });
  const missing = TRUNK_BONES.filter((name) => !names.has(name));
  const headRatio = headY !== undefined && modelHeight > 0 ? headY / modelHeight : 0;
  const parts: string[] = [];
  if (missing.length) parts.push(`缺 ${missing.length} 根主干骨（${missing.slice(0, 6).join("、")}${missing.length > 6 ? "…" : ""}）`);
  if (!fingers) parts.push("没有手指骨");
  if (headRatio > 0 && headRatio < 0.6) parts.push(`头在 ${(headRatio * 100).toFixed(0)}% 身高处（正常人形约 80%）`);
  return { missing: [...missing], fingers, headRatio,
    hint: parts.length ? `${parts.join("；")}——人形动作在它身上多半会穿模或手飘在空中，建议只用为它做的动作。` : "" };
}

function faceDiagnostics(): (MmdExpressionDiagnostics & { active: Array<{ name: string; value: number }> }) | null {
  if (!expression) return null;
  return { ...expression.diagnostics(), active: expression.activeMorphs() };
}

function listFaceMorphs(): Array<{ name: string; composite: boolean; pixels: number }> {
  const root = model?.root as THREE.Object3D | undefined;
  if (!root || !renderer || !scene) return [];
  const expansion = expandGroupMorphs(readRuntimeMorphs(root));
  const writer = new MmdMorphWriter(root, expansion);
  const composites = new Set(expansion.keys());
  const standard = new Set(expressionMorphCandidates());
  const names = [...new Set([...composites, ...standard, ...writer.names()])].filter((name) => writer.has(name));
  if (!names.length) return [];
  const probe = probeMorphVisibility({ renderer, scene, root, writer, names });
  const rank = (name: string) => (composites.has(name) ? 0 : standard.has(name) ? 1 : 2);
  return names
    .map((name) => ({ name, composite: composites.has(name), pixels: probe.scores.get(name) ?? 0 }))
    .sort((a, b) => (rank(a.name) - rank(b.name)) || (b.pixels - a.pixels));
}

function emotionOverrides(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const item of props.avatarMap ?? []) {
    if (item.kind !== "emotion" || !item.emotion) continue;
    (out[item.emotion] ??= []).push(item.name);
  }
  return out;
}
watch(() => props.avatarMap, () => expression?.setEmotionOverrides(emotionOverrides()), { deep: true });

import { cropTransparentCanvasToPngDataUrl } from "./utils/canvasPortrait";

function capturePortrait(): string | null {
  if (renderer && scene && camera) {
    try { renderer.render(scene, camera); } catch {  }
  }
  return cropTransparentCanvasToPngDataUrl(canvas.value);
}

defineExpose({ hitAt, capturePortrait, playAction, applyBehaviorTakeover, reloadMotions, faceDiagnostics, listFaceMorphs, bodyFit });
</script>

<style scoped>
.mmd-stage {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  pointer-events: none;
  z-index: 2;
}
</style>
