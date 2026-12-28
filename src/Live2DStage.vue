<!--
  Live2D 舞台：在透明窗口里渲染一个 Live2D 模型。
  这是"表现层"——只管把模型画出来、暴露几个控制口（嘴型/表情/视线），
  不含任何业务逻辑。将来换 3D 也是换掉这个组件，对外接口不变。

  ★关键架构（去卡顿）：画布是【整窗固定】的，不随会动画的卡片缩放重建。
  模型每帧读取目标卡片的实时矩形(CSS 过渡中是插值值，天然同步)，把自己摆进去、
  并用遮罩裁剪成卡片形状。贴边收起时随卡片变窄，在"全身↔头肩特写"间平滑插值——
  全程只改模型 transform 和遮罩，不重建帧缓冲、不按变化宽高比重新适配，所以不闪不形变。

  技术栈：Live2D 官方 CubismWebFramework(5-r.5) + 自管 WebGL2 渲染循环（见 live2d/officialModel.ts）。
  Cubism 核心运行时由 index.html 里的 <script src="/live2dcubismcore.min.js">
 全局加载。
  (历史：曾用 pixi8 + 第三方引擎，但它不支持 Cubism6 离屏/高级混合——莲的嘴会丢、全息会在透明桌面刷白斑，
   只能靠自写离屏渲染器+垫片近似。官方框架原生渲染对，那些近似代码已全部删除。)
-->
<template>

  <canvas ref="canvas" class="live2d" :class="{ perching: !!props.perching }" data-tauri-drag-region></canvas>
</template>

<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, watch } from "vue";
import { HEADROOM_PX, bottomReservePx } from "./embodiment/stageFraming";
import { easeBust, stageClipHeight, stageClipPath, wantsBust } from "./embodiment/stageViewport";
import { FaceOnset } from "./embodiment/faceOnset";
import { touchVisualProfile, type TouchRegion } from "./embodiment/touchRegion";
import { OfficialModel, beginFrame, endFrame } from "./live2d/officialModel";
import { RECIPES, POSTURE_UNIVERSAL, EMOTION_VA, EMOTION_EYE, targetForWith, blendTargetWith, ADDITIVE_KEYS, type Emotion, type EmotionMix, type RecipeTable } from "./expression";
import { overrideFor, type HideRule } from "./avatarOverrides";
import { appHour } from "./utils/time";
import { AVATAR_PORT } from "../shared/protocol";
import { extractAvatarAssets, type AvatarMotion } from "./avatarAssets";
import { sampleMotionCurves, type MotionSamples } from "./motionCurve";
import { SWAY_SOURCE_PROCEDURAL } from "./avatarTuning";
import { AffectState, arousalFromMix } from "./affect";
import { GazeEngine, type GazeMode } from "./behavior";
import { energyPresentation } from "../shared/behavior/EnergyPresentation";
import type { BehaviorTakeoverCommandPayload, BehaviorTakeoverResultPayload } from "../shared/behavior/RealTakeover";
import { decideLive2dTakeover, Live2dExpressionOverrideRamp } from "./embodiment/Live2dContinuityComposer";

const props = defineProps<{
  modelUrl?: string;
  mouth?: number;
  mouthForm?: number;
  target?: HTMLElement | null;
  bust?: boolean;
  emotion?: string;
  gazeMode?: string;
  intensity?: number;
  mix?: EmotionMix;
  pokeNonce?: number;
  pokeRegion?: TouchRegion;
  perching?: boolean;
  mood?: number;
  energy?: number;
  familiarity?: number;
  idleAct?: number;
  stretch?: boolean;
  cropH?: number;
  fullH?: number;
  avatarMap?: { name: string; kind: string; emotion?: string; intensity?: "low" | "mid" | "high"; triggers?: string[]; pair?: string }[] | null;
  swayCfg?: { gain?: number; speed?: number; headPitch?: number; bodyPitch?: number; source?: string } | null;
  frameCfg?: { zoom?: number; offsetX?: number; offsetY?: number } | null;
  postureCfg?: Record<string, Record<string, number>> | null;
  hideParts?: string[] | null;
  flashPartId?: string | null;
  excludeMotions?: string[] | null;
}>();
const emit = defineEmits<{
  "takeover-result": [result: BehaviorTakeoverResultPayload];
}>();

const runtimeExprRamp = new Live2dExpressionOverrideRamp();
let runtimeExprLastMs = 0;

let tapWeight = 0;
let motionActive = false;
let motionStartAt = 0;
let motionPending = false;
let motionDurMs = 0;
let idleTimer: number | undefined;
let motionWatchdog: number | undefined;
const HOME_SKIP = new Set(["ParamMouthOpenY", "ParamEyeLOpen", "ParamEyeROpen", "ParamAngleX", "ParamAngleY", "ParamAngleZ", "ParamBodyAngleX", "ParamBodyAngleY", "ParamBodyAngleZ", "ParamBreath", "ParamBodyCenter", "ParamBodyPosition", "ParamWaistAngleZ", "ParamAllRotate"]);
const homeDrivers: Record<string, { cur: number; tgt: number }> = {};
function playTakeoverMotion(group: string, index?: number) {
  if (!model) return;
  try {
    const md = modelMotions.find((m) => m.group === group && (index == null || m.index === index));
    if (!md?.file) return;
    for (const k in homeDrivers) delete homeDrivers[k];
    motionPending = true;
    void model.playMotion(md.file).finally(() => { motionPending = false; });
    motionActive = true; motionStartAt = performance.now();
    motionDurMs = md.dur ? md.dur * 1000 : 0;
  } catch {  }
}
let externalLive2dMotions: Array<{ id: string; label: string; url: string; duration: number; triggers: string[] }> = [];
async function refreshExternalMotions() {
  try {
    const r = await fetch(`http://localhost:${AVATAR_PORT}/__live2d_motions`);
    if (!r.ok) return;
    const data = await r.json() as { items?: typeof externalLive2dMotions };
    externalLive2dMotions = Array.isArray(data.items) ? data.items : [];
  } catch {  }
}
function playExternalMotion(url: string, durationSec?: number) {
  if (!model || !url) return;
  try {
    for (const k in homeDrivers) delete homeDrivers[k];
    motionPending = true;
    void model.playMotion(url).finally(() => { motionPending = false; });
    motionActive = true;
    motionStartAt = performance.now();
    motionDurMs = durationSec && Number.isFinite(durationSec) ? Math.max(1200, durationSec * 1000) : 6000;
  } catch {  }
}
void refreshExternalMotions();
let toggleOn = false;
let toggleHold: Record<string, number> | null = null;
let togglePhase: "enter" | "exit" | null = null;
function toggleAssetOf(): { name: string; pair?: string } | null {
  const map = props.avatarMap || [];
  const t = map.find((it) => it.kind === "toggle" && modelMotions.some((m) => m.name === it.name));
  return t ? { name: t.name, ...(t.pair ? { pair: t.pair } : {}) } : null;
}
function triggerToggle() {
  const t = toggleAssetOf();
  if (!t || !model || motionActive) return;
  if (!toggleOn) {
    const md = modelMotions.find((m) => m.name === t.name);
    if (!md) return;
    playTakeoverMotion(md.group, md.index);
    togglePhase = "enter";
  } else {
    const pairMd = t.pair ? modelMotions.find((m) => m.name === t.pair) : undefined;
    if (pairMd) {
      playTakeoverMotion(pairMd.group, pairMd.index);
      togglePhase = "exit";
    } else {
      toggleHold = null; toggleOn = false;
    }
  }
}
function seekSwayPhase(headX: number): number {
  const arr = swayCurve?.samples["ParamAngleX"];
  if (!arr || !arr.length) return 0;
  const target = headX / (swayScale * 0.875);
  let bestI = 0, bestD = Infinity;
  for (let i = 0; i < arr.length; i++) { const dd = Math.abs(arr[i] - target); if (dd < bestD) { bestD = dd; bestI = i; } }
  return (bestI / arr.length) * swayCurve!.duration / swaySpeed();
}
function capStuckMotion() {
  if (!model || !motionActive) return;
  const elapsed = performance.now() - motionStartAt;
  if (elapsed < 250) return;
  if (motionPending) {
    if (elapsed < 2000) return;
    motionPending = false;
    motionActive = false;
    return;
  }
  const fin = model.isMotionFinished();
  const capped = (motionDurMs > 0 && elapsed > motionDurMs + 120) || elapsed > 15000;
  if (fin || capped) {
    if (togglePhase === "enter") {
      toggleHold = {};
      try {
        const c = model.core;
        const ids = new Set<string>();
        for (const e of modelExpr) for (const p of e.params) ids.add(p.id);
        for (const m of modelMotions) for (const id of (m.paramIds || m.moved?.map((x) => x.id) || [])) ids.add(id);
        for (const id of ids) {
          if (HOME_SKIP.has(id)) continue;
          const cur = c.getParameterValueById(id);
          const def = switchDefaults[id] ?? 0;
          if (typeof cur === "number" && isFinite(cur) && Math.abs(cur - def) > 0.35) toggleHold[id] = cur;
        }
      } catch {  }
      if (!Object.keys(toggleHold).length) toggleHold = null;
      else toggleOn = true;
      togglePhase = null;
    } else if (togglePhase === "exit") {
      toggleHold = null; toggleOn = false; togglePhase = null;
    }
    let endHeadX = 0;
    try {
      const c = model.core;
      resumePose = {};
      for (const id of ["ParamAngleX", "ParamAngleY", "ParamAngleZ", "ParamBodyAngleX", "ParamBodyAngleY", "ParamBodyAngleZ"]) resumePose[id] = c.getParameterValueById(id);
      endHeadX = resumePose["ParamAngleX"] ?? 0;
    } catch { resumePose = null; }
    if (capped) model.stopAllMotions();
    motionActive = false;
    swayPhase = swayCurve ? seekSwayPhase(endHeadX) : 0;
    lastSwayT = 0;
  }
}
let pokeAccentAt = -10000;
function reactToPoke() {
  pokeAccentAt = performance.now();
  if (toggleAssetOf()) { triggerToggle(); return; }
  if (modelMotions.some((m) => m.group === "TapBody")) { playTakeoverMotion("TapBody", 0); return; }
  const map = props.avatarMap || [];
  const byName = new Map(modelMotions.map((m) => [m.name, m] as const));
  const taps = map.filter((it) => it.kind === "tap" && byName.has(it.name)).map((it) => it.name);
  if (taps.length) { const p = byName.get(taps[Math.floor(Math.random() * taps.length)]); if (p) { playTakeoverMotion(p.group, p.index); return; } }
  const neg = /黑脸|黑|生气|怒|愤|晕|哭|泪|伤心|难过|heilian|shengqi|nu|yun|ku|sad|angry|cry|mad|摇头|yaotou|变身|transform|henshin|睡|sleep/i;
  const TAP_MAX_DUR = 6;
  const reactItems = map.filter((it) => byName.has(it.name) && it.kind !== "other" && it.kind !== "idle" && it.kind !== "toggle" && !neg.test(it.name));
  let react = reactItems.filter((it) => { const d = byName.get(it.name)?.dur; return d == null || d <= TAP_MAX_DUR; }).map((it) => it.name);
  if (!react.length) react = reactItems.map((it) => it.name);
  if (react.length) { const p = byName.get(react[Math.floor(Math.random() * react.length)]); if (p) { playTakeoverMotion(p.group, p.index); return; } }
  if (modelMotions.length) { playLifeAct("happy"); return; }
  const pool = lifeActPool();
  if (pool.length) playAction(pool[Math.floor(Math.random() * pool.length)]);
}
watch(() => props.pokeNonce, reactToPoke);

const IDLE_BY_EMOTION: Record<string, number[]> = {
  happy:     [1, 4, 6],
  curious:   [3],
  surprised: [5],
  sad:       [7, 8],
  neutral:   [0, 2],
};
function idleIndexFor(emo?: string): number | undefined {
  const pool = IDLE_BY_EMOTION[emo || "neutral"];
  return pool && pool.length ? pool[Math.floor(Math.random() * pool.length)] : undefined;
}

function playAction(name: string): boolean {
  if (!model) return false;
  const t = toggleAssetOf();
  if (t && name === t.name) { triggerToggle(); return true; }
  if (t && t.pair && name === t.pair) { if (toggleOn) triggerToggle(); return true; }
  const mot = modelMotions.find((m) => m.name === name);
  if (mot) { if (!motionActive) playTakeoverMotion(mot.group, mot.index); return true; }
  const ex = modelExpr.find((e) => e.name === name);
  if (ex) {
    const pose: Record<string, number> = {};
    for (const p of ex.params) if (!EXPR_SKIP.has(p.id)) pose[p.id] = p.value;
    actionPose = pose; actionPoseUntil = performance.now() + 4500;
    return true;
  }
  return false;
}
function lifeActPool(): string[] {
  const map = props.avatarMap; if (!map) return [];
  const poses = new Set(modelExpr.map((e) => e.name));
  const motions = new Set(modelMotions.map((m) => m.name));
  const negative = /黑脸|黑|生气|怒|愤|晕|哭|泪|伤心|难过|heilian|shengqi|nu|yun|ku|sad|angry|cry|mad/i;
  const ex = new Set(props.excludeMotions || []);
  return map.filter((it) => (it.kind === "action" || it.kind === "idle") && poses.has(it.name) && !motions.has(it.name) && !negative.test(it.name) && !ex.has(it.name)).map((it) => it.name);
}
function playLifeAct(emo?: string) {
  if (motionActive) return;
  if (!modelMotions.length) { const pool = lifeActPool(); if (pool.length) playAction(pool[Math.floor(Math.random() * pool.length)]); return; }
  const idleGroup = modelMotions.filter((m) => m.group === "Idle");
  if (idleGroup.length >= 9) { playTakeoverMotion("Idle", idleIndexFor(emo) ?? 0); return; }
  const map = props.avatarMap || [];
  const byName = new Map(modelMotions.map((m) => [m.name, m] as const));
  const negative = /黑脸|黑|生气|怒|愤|晕|哭|泪|伤心|难过|heilian|shengqi|nu|yun|ku|sad|angry|cry|mad|摇头|yaotou|变身|transform|henshin|睡|sleep/i;
  const noRandom = (it: { name: string; kind: string }) => it.kind === "other" || it.kind === "tap" || it.kind === "toggle" || negative.test(it.name);
  let names = map.filter((it) => byName.has(it.name) && it.kind === "idle" && !negative.test(it.name)).map((it) => it.name);
  if (!names.length) names = idleGroup.filter((m) => !negative.test(m.name)).map((m) => m.name);
  if (!names.length) {
    const safe = map.filter((it) => byName.has(it.name) && !noRandom(it));
    names = safe.filter((it) => it.kind === "emotion" && it.emotion === emo).map((it) => it.name);
    if (!names.length) names = safe.map((it) => it.name);
  }
  if (!names.length) names = modelMotions.map((m) => m.name).filter((n) => !negative.test(n));
  if (!names.length) names = modelMotions.map((m) => m.name);
  const ex = new Set(props.excludeMotions || []);
  if (ex.size) names = names.filter((n) => !ex.has(n));
  if (externalLive2dMotions.length && (!names.length || Math.random() < 0.3)) {
    const ext = externalLive2dMotions[Math.floor(Math.random() * externalLive2dMotions.length)];
    if (ext) { playExternalMotion(ext.url, ext.duration); return; }
  }
  if (!names.length) return;
  const pick = byName.get(names[Math.floor(Math.random() * names.length)]);
  if (pick) playTakeoverMotion(pick.group, pick.index);
}

function playPassiveLifeAct(emo?: string) {
  if (motionActive) return;
  const idleGroup = modelMotions.filter((m) => m.group === "Idle");
  if (idleGroup.length >= 9) { playTakeoverMotion("Idle", idleIndexFor(emo) ?? 0); return; }
  const pool = lifeActPool();
  if (pool.length) playAction(pool[Math.floor(Math.random() * pool.length)]);
}
function scheduleIdleAct() {
  idleTimer = window.setTimeout(() => {
    scheduleIdleAct();
    if (!model || motionActive) return;
    if ((props.mouth ?? 0) > 0.06) return;
    const mood = props.mood ?? 0.1;
    let actProb = 0.5 + mood * 0.3;
    const hr = appHour();
    if (hr >= 0 && hr < 6) actProb *= 0.5;
    actProb = Math.max(0.1, Math.min(0.85, actProb));
    if (Math.random() > actProb) return;
    const baseEmo = mood > 0.45 ? "happy" : mood < -0.3 ? "sad" : (Math.random() < 0.5 ? "neutral" : "curious");
    playPassiveLifeAct(baseEmo);
  }, 16000 + Math.random() * 22000);
}

const LIVE2D_ONSET_OVERSHOOT = 0.28;
const faceOnset = new FaceOnset();
const LIVE2D_EXPR_TAU = -(1 / 60) / Math.log(0.9);
let lastExprAt = performance.now();

watch(() => props.idleAct, () => playLifeAct(props.emotion));

watch(() => props.modelUrl, (u) => { if (u && u !== currentUrl) loadModel(u); });
watch(() => props.swayCfg?.source, () => {
  if (assetsUrl === currentUrl && modelMotions.length) rebuildSwayCurve(currentUrl);
});

const exprCur: Record<string, number> = {};

const POSTURE_JIT_KEYS = ["ParamAngleX", "ParamAngleY", "ParamAngleZ", "ParamBodyAngleX", "ParamBodyAngleZ"];
const FACE_LIVELY: Record<string, number> = {
  ParamMouthForm: 0.06, ParamBrowLY: 0.1, ParamBrowRY: 0.1, ParamBrowLAngle: 0.1, ParamBrowRAngle: 0.1,
  ParamCheek: 0.07, ParamEyeLSmile: 0.07, ParamEyeRSmile: 0.07,
};
const FACE_LIVELY_KEYS = Object.keys(FACE_LIVELY);
let postureJit: Record<string, number> = {};
let faceJit: Record<string, number> = {};
function rollLively() {
  const pj: Record<string, number> = {}; for (const k of POSTURE_JIT_KEYS) pj[k] = (Math.random() * 2 - 1) * 2.4;
  postureJit = pj;
  const fj: Record<string, number> = {}; for (const k of FACE_LIVELY_KEYS) fj[k] = (Math.random() * 2 - 1) * FACE_LIVELY[k] * 0.7;
  faceJit = fj;
}
rollLively();
watch(() => [props.emotion, props.mix] as const, rollLively, { deep: true });
function applyLively(tgt: Record<string, number>, t: number, faceOK: boolean): void {
  for (const k of POSTURE_JIT_KEYS) tgt[k] = (tgt[k] ?? 0) + (postureJit[k] ?? 0);
  if (!faceOK) return;
  for (let i = 0; i < FACE_LIVELY_KEYS.length; i++) {
    const k = FACE_LIVELY_KEYS[i], amp = FACE_LIVELY[k];
    const micro = (Math.sin(t * 0.9 + i * 1.7) * 0.6 + Math.sin(t * 0.6 + i * 2.9) * 0.4) * amp * 0.45;
    tgt[k] = (tgt[k] ?? 0) + (faceJit[k] ?? 0) + micro;
  }
}

let modelExpr: { name: string; params: { id: string; value: number }[] }[] = [];
let modelMotions: AvatarMotion[] = [];
let switchDefaults: Record<string, number> = {};
let assetsUrl = "";
let useBuiltinRecipes = false;
let swayCurve: MotionSamples | null = null;
let swayScale = 0.6;
const swaySpeed = () => props.swayCfg?.speed ?? 0.26;
const headPitch = () => props.swayCfg?.headPitch ?? 0;
const bodyPitch = () => props.swayCfg?.bodyPitch ?? 0;
const swayGain = () => props.swayCfg?.gain ?? 1;
const SWAY_PARAMS = ["ParamAngleX", "ParamAngleY", "ParamAngleZ", "ParamBodyAngleX", "ParamBodyAngleY", "ParamBodyAngleZ", "ParamBreath", "ParamBodyCenter", "ParamBodyPosition", "ParamWaistAngleZ", "ParamAllRotate"];
function pickSwaySource(mots: AvatarMotion[]): AvatarMotion | undefined {
  const manual = props.swayCfg?.source?.trim();
  if (manual === SWAY_SOURCE_PROCEDURAL) return undefined;
  if (manual) {
    const hit = mots.find((m) => m.name === manual);
    if (hit) return hit;
  }
  const peak = (m: AvatarMotion, id: string) => m.moved?.find((x) => x.id === id)?.peak ?? 0;
  const bad = /shengqi|生气|怒|shuijiao|睡|sleep|yaotou|摇头|变身|transform|henshin/i;
  const score = (m: AvatarMotion) => {
    if (bad.test(m.name)) return -1;
    return peak(m, "ParamAngleX")
      + peak(m, "ParamAngleZ") * 0.9
      + peak(m, "ParamBodyAngleX") * 1.3
      + peak(m, "ParamBodyAngleZ") * 1.1
      + peak(m, "ParamBodyCenter") * 0.8
      + peak(m, "ParamBodyPosition") * 0.8
      + peak(m, "ParamWaistAngleZ") * 1.0
      + peak(m, "ParamAllRotate") * 0.8
      + (peak(m, "ParamAngleY") + peak(m, "ParamBodyAngleY")) * 0.12;
  };
  const bestOf = (list: AvatarMotion[]) => list.map((m) => ({ m, s: score(m) })).sort((a, b) => b.s - a.s)[0];
  for (const re of [/kaixin|开心|happy/i, /wink|眨/i]) {
    const hit = bestOf(mots.filter((m) => re.test(m.name)));
    if (hit && hit.s > 6) return hit.m;
  }
  const idle = bestOf(mots.filter((m) => m.group === "Idle" || /idle|待机/i.test(m.name)));
  if (idle && idle.s > 6) return idle.m;
  const any = bestOf(mots.filter((m) => !bad.test(m.name)));
  if (any && any.s > 1) return any.m;
  return undefined;
}
function extractSeamlessLoop(sc: MotionSamples): MotionSamples {
  const ids = Object.keys(sc.samples);
  const n = sc.samples[ids[0]]?.length || 0; if (n < 8) return sc;
  const angIds = ids.filter((id) => /Angle/.test(id));
  const energy = (k: number) => angIds.reduce((s, id) => { const v = sc.samples[id][k] || 0; return s + v * v; }, 0);
  let maxE = 0; for (let k = 0; k < n; k++) maxE = Math.max(maxE, energy(k)); if (maxE <= 0) return sc;
  const thr = 0.12 * maxE;
  let a0 = 0; while (a0 < n && energy(a0) < thr) a0++;
  let a1 = n - 1; while (a1 > a0 && energy(a1) < thr) a1--; a1++;
  const span = a1 - a0; if (span < 6) return sc;
  const dist = (i: number, j: number) => angIds.reduce((s, id) => { const d = (sc.samples[id][i] || 0) - (sc.samples[id][j] || 0); return s + d * d; }, 0);
  const minP = Math.max(3, Math.floor(span * 0.25)), maxP = Math.floor(span * 0.9);
  let bestP = span, best = Infinity;
  for (let P = minP; P <= maxP; P++) {
    let sum = 0, cnt = 0; for (let k = a0; k + P < a1; k++) { sum += dist(k, k + P); cnt++; }
    if (cnt > 0 && sum / cnt < best) { best = sum / cnt; bestP = P; }
  }
  const avail = (a1 - a0) - bestP;
  const W = Math.max(0, Math.min(Math.floor(bestP / 2), avail));
  const out: MotionSamples = { duration: bestP / sc.hz, hz: sc.hz, samples: {} };
  for (const id of ids) {
    const src = sc.samples[id]; const a = new Array(bestP);
    for (let k = 0; k < bestP; k++) {
      const base = src[a0 + k] ?? 0;
      a[k] = k < W ? base * (k / W) + (src[a0 + k + bestP] ?? base) * (1 - k / W) : base;
    }
    out.samples[id] = a;
  }
  return out;
}
function smoothLoop(arr: number[], passes: number): number[] {
  let a = arr.slice(); const n = a.length; if (n < 4) return a;
  for (let p = 0; p < passes; p++) {
    const b = a; a = new Array(n);
    for (let i = 0; i < n; i++) a[i] = b[(i - 1 + n) % n] * 0.25 + b[i] * 0.5 + b[(i + 1) % n] * 0.25;
  }
  return a;
}
function monotoneInterp(arr: number[], fp: number): number {
  const n = arr.length; if (n < 2) return arr[0] ?? 0;
  const i = Math.floor(fp), f = fp - i;
  const at = (k: number) => arr[((k % n) + n) % n];
  const p1 = at(i), p2 = at(i + 1);
  const d1 = p1 - at(i - 1), d2 = p2 - p1, d3 = at(i + 2) - p2;
  const m1 = d1 * d2 <= 0 ? 0 : (d1 + d2) / 2;
  const m2 = d2 * d3 <= 0 ? 0 : (d2 + d3) / 2;
  const f2 = f * f, f3 = f2 * f;
  return (2 * f3 - 3 * f2 + 1) * p1 + (f3 - 2 * f2 + f) * m1 + (-2 * f3 + 3 * f2) * p2 + (f3 - f2) * m2;
}
let modelBaseRecipes: RecipeTable | null = null;
let modelExprKeys: Record<string, Record<string, number>> | null = null;
let modelExprKeySet = new Set<string>();
let actionPose: Record<string, number> | null = null;
const actionPoseCur: Record<string, number> = {};
let actionPoseW = 0;
let actionPoseUntil = 0;
const USE_DEFAULT_BREATH = false;
let ambientW = 1;
let resumePose: Record<string, number> | null = null;
let swayPhase = 0;
let lastSwayT = 0;
const EXPR_SKIP = new Set(["ParamEyeLOpen", "ParamEyeROpen", "ParamMouthOpenY"]);
const EXPR_OWNS_EYES = ["ParamEyeLSmile", "ParamEyeRSmile", "ParamEyeLSquint", "ParamEyeRSquint"];
const EMOTIONS = Object.keys(EMOTION_VA) as Emotion[];
function domEmotion(mix: EmotionMix): Emotion {
  let best: Emotion = "neutral", bw = -1;
  for (const [e, w] of Object.entries(mix) as [Emotion, number][]) if ((w ?? 0) > bw) { bw = w; best = e; }
  return best;
}

function composeRecipes(face: RecipeTable): RecipeTable {
  const cfg = props.postureCfg ?? {};
  const PU = POSTURE_UNIVERSAL as Record<string, Record<string, number>>;
  const emos = new Set<string>([...Object.keys(PU), ...Object.keys(face), ...Object.keys(cfg)]);
  const out: RecipeTable = {};
  for (const emo of emos) out[emo] = { ...(PU[emo] ?? {}), ...(face[emo] ?? {}), ...(cfg[emo] ?? {}) };
  return out;
}

function intensityLayer(v = props.intensity ?? 0.5): "low" | "mid" | "high" {
  if (v >= 0.75) return "high";
  if (v <= 0.4) return "low";
  return "mid";
}
function pickExprForEmotion(map: NonNullable<typeof props.avatarMap>, emo: Emotion): string | null {
  const cands = map.filter((it) => it.kind === "emotion" && it.emotion === emo);
  if (!cands.length) return null;
  const layer = intensityLayer();
  const layered = cands.filter((it) => it.intensity === layer);
  const pool = layered.length ? layered : cands;
  const score = (n: string) => {
    let s = 0;
    if (/开心|微笑|笑(?!哭)|smile|happy|kaixin|普通|默认|normal/i.test(n)) s -= 2;
    if (/脸红|lianhong|blush|爱心|aixin|love|heart|❤/i.test(n)) s += 3;
    if (/星|star|wink|眨眼/i.test(n)) s += 1;
    return s;
  };
  return [...pool].sort((a, b) => score(a.name) - score(b.name))[0].name;
}

function rebuildPalette() {
  modelBaseRecipes = null; modelExprKeys = null; modelExprKeySet = new Set();
  const map = props.avatarMap;
  if (!map || !modelExpr.length) return;
  const byName = new Map(modelExpr.map((e) => [e.name, e.params]));
  let hasEmotionExpr = false;
  const base: Record<string, Record<string, number>> = {};
  const keys: Record<string, Record<string, number>> = {};
  const keySet = new Set<string>();
  const composed = composeRecipes(useBuiltinRecipes ? (RECIPES as RecipeTable) : {}) as Record<string, Record<string, number>>;
  const mapEmos = map.filter((it) => it.kind === "emotion" && it.emotion).map((it) => it.emotion as string);
  for (const emo of new Set<string>([...EMOTIONS, ...mapEmos])) {
    base[emo] = { ...(composed[emo] ?? {}) };
    keys[emo] = {};
    if (emo !== "neutral") {
      const name = pickExprForEmotion(map, emo as Emotion);
      const params = name ? byName.get(name) : null;
      if (params) {
        for (const k of EXPR_OWNS_EYES) delete base[emo][k];
        for (const p of params) if (!EXPR_SKIP.has(p.id)) { keys[emo][p.id] = p.value; keySet.add(p.id); }
        hasEmotionExpr = true;
      }
    }
  }
  if (hasEmotionExpr) { modelBaseRecipes = base; modelExprKeys = keys; modelExprKeySet = keySet; }
}
watch(() => props.postureCfg, rebuildPalette, { deep: true });
watch(() => props.avatarMap, rebuildPalette, { deep: true });
watch(() => props.intensity, rebuildPalette);
watch(() => props.energy, (e) => { if (model) model.setBlinkInterval(blinkIntervalForEnergy(e ?? 0.6)); });
let eyeOpenCur = 1, gazeEmoXCur = 0, gazeEmoYCur = 0;
let energyCur = 0.6;
let armLA = 0, armRA = 0;

const canvas = ref<HTMLCanvasElement | null>(null);
let gl: WebGL2RenderingContext | null = null;
let raf = 0;
let lastFrameT = 0;
let screenW = 0, screenH = 0;
let model: OfficialModel | null = null;
const t0 = performance.now();
const affect = new AffectState();
const gaze = new GazeEngine();

let tCur = 0;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

type FrameBox = {
  cxF: number; topF: number; botF: number; wF: number; hF: number;
  headCxF: number; headCyF: number; headWF: number; headHF: number;
};
let frameBox: FrameBox | null = null;
let needMeasure = false;

let facePartIds: string[] = [];
let hideRule: HideRule = { parts: [], params: [] };
let lastFlashIdx = -1;
async function fetchFacePartIds(modelUrl: string): Promise<string[]> {
  try {
    const m3: any = await (await fetch(modelUrl)).json();
    const cdiRef = m3?.FileReferences?.DisplayInfo;
    if (!cdiRef) return [];
    const base = modelUrl.slice(0, modelUrl.lastIndexOf("/") + 1);
    const cdi: any = await (await fetch(base + cdiRef)).json();
    const parts: any[] = cdi?.Parts || [];
    const want = /脸|顔|face|眼|目|eye|hitomi/i;
    const skip = /镜|glass|泪|tear|扶|手|hand|眉|brow|口|嘴|mouth/i;
    return parts.filter((p) => want.test(p.Name || "") && !skip.test(p.Name || "")).map((p) => p.Id).filter(Boolean);
  } catch { return []; }
}

function faceBoxFromParts(m: OfficialModel, mw: number, mh: number): { cx: number; cy: number; w: number; h: number } | null {
  try {
    const core = m.core;
    const idset = new Set(facePartIds);
    let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity, ok = false;
    for (let pi = 0; pi < core.partIds.length; pi++) {
      if (!idset.has(core.partIds[pi])) continue;
      for (const di of core.partChildren[pi]) {
        if (core.getDrawableOpacity(di) < 0.05) continue;
        if (!core.getDrawableDynamicFlagIsVisible(di)) continue;
        const bd = m.getDrawableBounds(di);
        if (!bd || !isFinite(bd.x) || !(bd.width > 0) || !(bd.height > 0)) continue;
        if (bd.width > mw * 0.5 || bd.height > mh * 0.5) continue;
        l = Math.min(l, bd.x); t = Math.min(t, bd.y); r = Math.max(r, bd.x + bd.width); b = Math.max(b, bd.y + bd.height); ok = true;
      }
    }
    if (!ok || r <= l || b <= t) return null;
    return { cx: (l + r) / 2 / mw, cy: (t + b) / 2 / mh, w: (r - l) / mw, h: (b - t) / mh };
  } catch { return null; }
}

const DEBUG_FRAME = false;
let dbgEls: HTMLDivElement[] | null = null;
function ensureDbgEls(): HTMLDivElement[] {
  if (dbgEls) return dbgEls;
  const mk = (css: string) => {
    const d = document.createElement("div");
    d.style.cssText = "position:fixed;pointer-events:none;z-index:99999;box-sizing:border-box;" + css;
    document.body.appendChild(d); return d;
  };
  dbgEls = [mk("border:2px solid lime"), mk("border:2px solid red"), mk("width:8px;height:8px;background:red;border-radius:50%;transform:translate(-50%,-50%)")];
  return dbgEls;
}
function clearDbgEls() { if (dbgEls) { dbgEls.forEach((d) => d.remove()); dbgEls = null; } }

function resizeCanvas() {
  const c = canvas.value;
  if (!c || !gl) return;
  const dpr = window.devicePixelRatio || 1;
  screenW = window.innerWidth;
  screenH = window.innerHeight;
  const bw = Math.max(1, Math.round(screenW * dpr));
  const bh = Math.max(1, Math.round(screenH * dpr));
  if (c.width !== bw || c.height !== bh) {
    c.width = bw; c.height = bh;
    c.style.width = screenW + "px";
    c.style.height = screenH + "px";
    model?.resize(screenW, screenH);
  }
}
function onWinResize() { resizeCanvas(); }

const DEFAULT_MODEL_URL = "";
let currentUrl = DEFAULT_MODEL_URL;

let useModelIdle = false;
function applyModelTuning() {
  if (!model) return;
  useModelIdle = false;
  model.stopAllMotions();
  model.setBlinkInterval(blinkIntervalForEnergy(props.energy ?? 0.6));
}
function blinkIntervalForEnergy(e: number): number { return 2.2 * energyPresentation(e).blinkIntervalScale; }

function resetModelState() {
  for (const k in exprCur) delete exprCur[k];
  eyeOpenCur = 1; gazeEmoXCur = 0; gazeEmoYCur = 0;
  gaze.reset();
  armLA = 0; armRA = 0;
  tapWeight = 0; motionActive = false; motionStartAt = 0;
  for (const k in homeDrivers) delete homeDrivers[k];
  frameBox = null; needMeasure = false; facePartIds = []; hideRule = { parts: [], params: [] }; lastFlashIdx = -1;
  modelExpr = []; modelMotions = []; assetsUrl = ""; modelBaseRecipes = null; modelExprKeys = null; modelExprKeySet = new Set();
  switchDefaults = {};
  toggleOn = false; toggleHold = null; togglePhase = null; motionPending = false;
  swayCurve = null; swayScale = 0.6;
  actionPose = null; actionPoseW = 0; for (const k in actionPoseCur) delete actionPoseCur[k];
  runtimeExprRamp.clear(); runtimeExprLastMs = 0;
}

function disposeModel() {
  try { model?.dispose(); } catch {  }
  model = null;
}

function logSway(url: string, srcName: string) {
  try {
    const who = url.split("/").pop() || "";
    if (swayCurve) console.log(`[悠摆] ${who} 曲线驱动·源=${srcName} 周期=${swayCurve.duration.toFixed(2)}s 缩放=${swayScale.toFixed(2)}`);
    else console.log(`[悠摆] ${who} 程序正弦(无可用源动作)`);
  } catch {  }
}
async function rebuildSwayCurve(url: string, expectedModel: any = model): Promise<void> {
  swayCurve = null;
  swayScale = 0.6;
  try {
    const src = pickSwaySource(modelMotions);
    if (!src) { logSway(url, ""); return; }
    const base = url.slice(0, url.lastIndexOf("/") + 1);
    let sc = await sampleMotionCurves(base + src.file, SWAY_PARAMS, 30);
    if (sc && model === expectedModel) {
      sc = extractSeamlessLoop(sc);
      for (const id of Object.keys(sc.samples)) sc.samples[id] = smoothLoop(sc.samples[id], 2);
      let maxHead = 0;
      for (const id of ["ParamAngleX", "ParamAngleZ"]) { const arr = sc.samples[id]; if (arr) for (const v of arr) maxHead = Math.max(maxHead, Math.abs(v)); }
      swayScale = maxHead > 1 ? Math.min(1.2, 14.5 / maxHead) : 0.8;
      swayCurve = sc;
    }
    logSway(url, src.name);
  } catch { swayCurve = null; }
}

let loadGen = 0;
async function loadModel(url: string): Promise<boolean> {
  if (!gl) return false;
  const gen = ++loadGen;
  try {
    const t0 = performance.now();
    const m = await OfficialModel.load(url, gl, screenW, screenH);
    console.info(`[Live2D] 模型主体加载完成 ${Math.round(performance.now() - t0)}ms：`, url);
    if (!gl || gen !== loadGen) { m.dispose(); return false; }
    disposeModel();
    resetModelState();
    m.onFeedPhysics = feedPhysicsSway;
    m.onFace = updateFace;
    model = m;
    currentUrl = url;
    useBuiltinRecipes = false;
    applyModelTuning();
    facePartIds = await fetchFacePartIds(url);
    hideRule = { parts: [], params: [], ...overrideFor(url).hide };
    try { const a = await extractAvatarAssets(url); modelExpr = a.expressions; modelMotions = a.motions; } catch { modelExpr = []; modelMotions = []; }
    switchDefaults = {};
    try {
      const pinned = new Set(hideRule.params.map((p) => p.id));
      const grab = (id: string) => {
        if (EXPR_SKIP.has(id) || HOME_SKIP.has(id) || pinned.has(id) || id in switchDefaults) return;
        const v = m.core.getParameterValueById(id);
        if (typeof v === "number" && isFinite(v)) switchDefaults[id] = v;
      };
      for (const e of modelExpr) for (const p of e.params) grab(p.id);
      for (const mot of modelMotions) for (const id of (mot.paramIds || mot.moved?.map((x) => x.id) || [])) grab(id);
    } catch { switchDefaults = {}; }
    assetsUrl = url;
    await rebuildSwayCurve(url, m);
    rebuildPalette();
    if (model !== m) return false;
    needMeasure = true;
    return true;
  } catch (e) {
    console.error("[Live2D] 模型加载失败：", url, e);
    return false;
  }
}

let highFpsUntil = 0;
watch([() => props.bust, () => props.pokeNonce, () => props.idleAct], () => {
  highFpsUntil = performance.now() + 1400;
});
function frame(now: number) {
  raf = requestAnimationFrame(frame);
  if (!gl || document.hidden) return;
  const wantBust = props.bust ? 1 : 0;
  const transitioning = Math.abs(tCur - wantBust) > 0.005 || now < highFpsUntil;
  const speakingNow = (props.mouth ?? 0) > 0.01;
  const needFull60 = !props.bust || transitioning || speakingNow || motionActive || now < actionPoseUntil || (props.gazeMode && props.gazeMode !== "idle");
  const minIntervalMs = needFull60 ? 13 : 30;
  if (lastFrameT && now - lastFrameT < minIntervalMs) return;
  const dtMs = lastFrameT ? Math.min(100, now - lastFrameT) : 16.7;
  lastFrameT = now;
  affect.setValenceTarget(props.mood ?? 0.1);
  affect.setArousalTarget(arousalFromMix(props.mix, props.emotion ?? "neutral", Math.abs(props.mood ?? 0)));
  affect.update(dtMs / 1000);
  gaze.setEmotion(props.mix ? domEmotion(props.mix) : (props.emotion ?? "neutral"));
  gaze.setGazeMode((props.gazeMode as GazeMode) || "idle");
  gaze.setFamiliarity(props.familiarity ?? 0.6);
  gaze.update(dtMs / 1000);
  energyCur += ((props.energy ?? 0.6) - energyCur) * 0.05;
  resizeCanvas();

  gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
  gl.clearColor(0, 0, 0, 0);
  gl.clearDepth(1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  if (model) {
    follow();
    beginFrame(gl);
    model.update(dtMs);
    model.draw(screenW, screenH);
    endFrame(gl);
  }
}

onMounted(async () => {
  if (!canvas.value) return;
  canvas.value.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    console.error("[Live2D] WebGL 上下文丢失（显卡压力/驱动重置）——角色会消失，等恢复后自愈");
  });
  canvas.value.addEventListener("webglcontextrestored", () => {
    const last = Number(sessionStorage.getItem("l2d-ctx-reload") || 0);
    if (Date.now() - last < 60_000) { console.error("[Live2D] 上下文 60 秒内再次丢失又恢复，不再自动重载（显卡持续吃紧？）"); return; }
    sessionStorage.setItem("l2d-ctx-reload", String(Date.now()));
    console.error("[Live2D] WebGL 上下文已恢复 → 整页重载重建渲染");
    location.reload();
  });
  gl = canvas.value.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: true,
    preserveDrawingBuffer: true,
    powerPreference: "low-power",
  }) as WebGL2RenderingContext | null;
  if (!gl) { console.error("[Live2D] 拿不到 WebGL2 上下文，无法渲染"); return; }
  resizeCanvas();
  window.addEventListener("resize", onWinResize);
  lastFrameT = 0;
  raf = requestAnimationFrame(frame);

  scheduleIdleAct();
  motionWatchdog = window.setInterval(capStuckMotion, 500);

  await loadModel(props.modelUrl || DEFAULT_MODEL_URL);
});

function updateFace() {
      if (!model) return;
      const core = model.core;
      const partIdx = (pid: string): number => core.getPartIndex(pid);
      const curFlashIdx = props.flashPartId ? partIdx(props.flashPartId) : -1;
      if (curFlashIdx !== lastFlashIdx) {
        if (lastFlashIdx >= 0) { try { core.setPartOpacityByIndex(lastFlashIdx, 1); } catch {  } }
        lastFlashIdx = curFlashIdx;
      }
      const activeHide = props.hideParts ?? hideRule.parts;
      for (const pid of activeHide) {
        try { const idx = partIdx(pid); if (idx >= 0) core.setPartOpacityByIndex(idx, 0); } catch {  }
      }
      for (const prm of hideRule.params) {
        try { core.setParameterValueById(prm.id, prm.value); } catch {  }
      }
      if (toggleHold) for (const id in toggleHold) { try { core.setParameterValueById(id, toggleHold[id]); } catch {  } }
      if (curFlashIdx >= 0) { try { core.setPartOpacityByIndex(curFlashIdx, 0); } catch {  } }
      if (props.mouth != null && (!useModelIdle || props.mouth > 0.02)) {
        try { core.setParameterValueById("ParamMouthOpenY", Math.max(0, Math.min(1, props.mouth))); } catch {  }
        if (props.mouth > 0.08 && props.mouthForm && (useBuiltinRecipes || modelBaseRecipes)) {
          try { core.addParameterValueById("ParamMouthForm", props.mouthForm * 0.85); } catch {  }
        }
      }
      try {
        const laTgt = core.getParameterValueById("ParamArmLA");
        const raTgt = core.getParameterValueById("ParamArmRA");
        armLA += (laTgt - armLA) * 0.07;
        armRA += (raTgt - armRA) * 0.07;
        core.setParameterValueById("ParamArmLA", armLA);
        core.setParameterValueById("ParamArmRA", armRA);
      } catch {  }
      capStuckMotion();
      const tapTarget = motionActive ? 1 : 0;
      tapWeight += (tapTarget - tapWeight) * (tapTarget > tapWeight ? 0.03 : 0.05);
      const life = 1 - tapWeight;
      const emo = (props.emotion as Emotion) || "neutral";
      let tgt: Record<string, number>;
      let tgtTable: RecipeTable;
      if (modelBaseRecipes && modelExprKeys) {
        tgtTable = modelBaseRecipes;
        tgt = props.mix ? blendTargetWith(props.mix, modelBaseRecipes) : targetForWith(emo, modelBaseRecipes);
        const dom = props.mix ? domEmotion(props.mix) : emo;
        const eyeR = modelExprKeys[dom] || {};
        for (const k of modelExprKeySet) tgt[k] = eyeR[k] ?? switchDefaults[k] ?? 0;
      } else if (useBuiltinRecipes) {
        const recipes = composeRecipes(RECIPES as RecipeTable);
        tgtTable = recipes;
        tgt = props.mix ? blendTargetWith(props.mix, recipes) : targetForWith(emo, recipes);
      } else {
        const posture = composeRecipes({});
        tgtTable = posture;
        tgt = props.mix ? blendTargetWith(props.mix, posture) : targetForWith(emo, posture);
      }
      const onsetKey = props.mix ? domEmotion(props.mix) : emo;
      const exprDt = Math.min(0.1, (performance.now() - lastExprAt) / 1000);
      const onsetGain = 1 + LIVE2D_ONSET_OVERSHOOT * faceOnset.update(onsetKey, exprDt);
      lastExprAt = performance.now();
      const exprK = 1 - Math.exp(-exprDt / LIVE2D_EXPR_TAU);
      const restTgt = targetForWith("neutral", tgtTable);
      applyLively(tgt, (performance.now() - t0) / 1000, useBuiltinRecipes);
      for (const k in tgt) {
        if (actionPose && k in actionPose) continue;
        if (toggleHold && k in toggleHold) continue;
        const cur = exprCur[k] ?? 0;
        const rest = restTgt[k] ?? 0;
        const goal = modelExprKeySet.has(k) ? tgt[k] : rest + ((tgt[k] ?? rest) - rest) * onsetGain;
        const next = modelExprKeySet.has(k) ? goal : cur + (goal - cur) * exprK;
        exprCur[k] = next;
        try {
          if (ADDITIVE_KEYS.has(k)) core.addParameterValueById(k, next * life);
          else { const cv = core.getParameterValueById(k); core.setParameterValueById(k, cv + (next - cv) * life); }
        } catch {  }
      }
      if (!motionActive) {
        for (const k in switchDefaults) {
          const managed = (k in tgt) || (actionPose && k in actionPose) || (toggleHold && k in toggleHold);
          if (managed) { delete homeDrivers[k]; continue; }
          const d = switchDefaults[k];
          let drv = homeDrivers[k];
          if (!drv) {
            try { drv = homeDrivers[k] = { cur: core.getParameterValueById(k), tgt: d }; } catch { continue; }
            if (typeof drv.cur !== "number" || !isFinite(drv.cur)) { delete homeDrivers[k]; continue; }
          }
          drv.cur += (drv.tgt - drv.cur) * 0.18;
          if (Math.abs(drv.cur - drv.tgt) < 0.004) drv.cur = drv.tgt;
          try { core.setParameterValueById(k, drv.cur); } catch {  }
        }
      }
      const pokeElapsed = (performance.now() - pokeAccentAt) / 1000;
      if (pokeElapsed >= 0 && pokeElapsed < 1.1 && life > 0.05) {
        const bell = Math.sin((pokeElapsed / 1.1) * Math.PI) * life;
        const ov = touchVisualProfile(props.pokeRegion).live2dOverlay;
        try {
          core.addParameterValueById("ParamAngleX", ov.angleX * bell);
          core.addParameterValueById("ParamAngleY", ov.angleY * bell);
          core.addParameterValueById("ParamAngleZ", ov.angleZ * bell);
          if (useBuiltinRecipes || modelBaseRecipes) {
            core.addParameterValueById("ParamCheek", ov.cheek * bell);
            core.addParameterValueById("ParamEyeLSmile", ov.eyeSmile * bell);
            core.addParameterValueById("ParamEyeRSmile", ov.eyeSmile * bell);
          }
        } catch {  }
      }
      {
        const nowMs = performance.now();
        const dtSec = runtimeExprLastMs > 0 ? Math.min(0.08, (nowMs - runtimeExprLastMs) / 1000) : 1 / 60;
        runtimeExprLastMs = nowMs;
        const ov = runtimeExprRamp.step(dtSec, nowMs);
        if (ov.emotion && ov.weight > 0.01 && life > 0.05) {
          const ovTgt = targetForWith(ov.emotion as Emotion, tgtTable);
          for (const k in ovTgt) {
            if (toggleHold && k in toggleHold) continue;
            const val = ovTgt[k];
            if (typeof val !== "number" || !Number.isFinite(val)) continue;
            try {
              if (ADDITIVE_KEYS.has(k)) core.addParameterValueById(k, val * ov.weight * life * 0.6);
              else {
                const cv = core.getParameterValueById(k);
                core.setParameterValueById(k, cv + (val - cv) * ov.weight * life);
              }
            } catch {  }
          }
        }
      }
      {
        const expired = !actionPose || performance.now() >= actionPoseUntil;
        actionPoseW += ((expired ? 0 : 1) - actionPoseW) * 0.05;
        if (actionPose && actionPoseW > 0.01) {
          for (const k in actionPose) {
            const tgtP = expired ? (switchDefaults[k] ?? 0) : actionPose[k];
            const c = actionPoseCur[k] ?? 0;
            actionPoseCur[k] = c + (tgtP - c) * 0.14;
            try {
              if (ADDITIVE_KEYS.has(k)) core.addParameterValueById(k, actionPoseCur[k] * actionPoseW * life);
              else { const cv = core.getParameterValueById(k); core.setParameterValueById(k, cv + (actionPoseCur[k] - cv) * actionPoseW * life); }
            } catch {  }
          }
        } else if (expired) { actionPose = null; }
      }
      const tt = (performance.now() - t0) / 1000;
      if (!useModelIdle) try {
        const gazeX = Math.sin(tt * 0.33 + 0.5) * 0.5 + Math.sin(tt * 0.12) * 0.25;
        const gazeY = Math.sin(tt * 0.20 + 1.0) * 0.18;
        const mx: any = props.mix || (props.emotion ? { [props.emotion as string]: 1 } : {});
        const wsum = (Object.values(mx) as number[]).reduce((s: number, w: number) => s + (w || 0), 0) || 1;
        let openTgt = 1, gxTgt = 0, gyTgt = 0;
        for (const [k, wRaw] of Object.entries(mx)) {
          const w = ((wRaw as number) || 0) / wsum;
          const e = w ? EMOTION_EYE[k] : undefined;
          if (!e) continue;
          openTgt += w * ((e.open ?? 1) - 1);
          gxTgt += w * (e.gazeX ?? 0);
          gyTgt += w * (e.gazeY ?? 0);
        }
        eyeOpenCur += (openTgt - eyeOpenCur) * 0.12;
        gazeEmoXCur += (gxTgt - gazeEmoXCur) * 0.12;
        gazeEmoYCur += (gyTgt - gazeEmoYCur) * 0.12;
        const gz = gaze.get();
        const emoX = gazeEmoXCur + (gz.gx - gazeEmoXCur) * gz.w;
        const emoY = gazeEmoYCur + (gz.gy - gazeEmoYCur) * gz.w;
        const energyVisual = energyPresentation(energyCur);
        const eOpen = energyVisual.baseOpenness;
        const eWander = energyVisual.gazeResponseScale;
        const openF = (eyeOpenCur + (gz.openMul - eyeOpenCur) * gz.w) * eOpen;
        const wander = (1 + (gz.wander - 1) * gz.w) * eWander;
        const ebx = core.getParameterValueById("ParamEyeBallX");
        const eby = core.getParameterValueById("ParamEyeBallY");
        core.setParameterValueById("ParamEyeBallX", ebx + (Math.max(-1, Math.min(1, gazeX * wander + emoX)) - ebx) * life);
        core.setParameterValueById("ParamEyeBallY", eby + (Math.max(-1, Math.min(1, gazeY * wander + emoY)) - eby) * life);
        const lo = core.getParameterValueById("ParamEyeLOpen");
        const ro = core.getParameterValueById("ParamEyeROpen");
        core.setParameterValueById("ParamEyeLOpen", Math.max(0, lo + (lo * openF - lo) * life));
        core.setParameterValueById("ParamEyeROpen", Math.max(0, ro + (ro * openF - ro) * life));
      } catch {  }
}

function feedPhysicsSway() {
    if (!model || USE_DEFAULT_BREATH || useModelIdle) return;
    const core = model.core;
    const now = performance.now();
    const dt = lastSwayT ? Math.min(0.034, (now - lastSwayT) / 1000) : 0;
    lastSwayT = now;
    const wTarget = motionActive ? 0 : 1;
    ambientW += (wTarget - ambientW) * (1 - Math.exp(-dt / (wTarget < ambientW ? 0.08 : 0.6)));
    if (motionActive) resumePose = null;
    else if (resumePose && ambientW > 0.995) resumePose = null;
    swayPhase += dt * ambientW;
    if (ambientW < 0.005 && !resumePose) return;
    const tt = swayPhase;
    const TAU = Math.PI * 2;
    const headEnv = 0.75 + ((Math.sin(tt * 0.21) * 0.5 + Math.sin(tt * 0.13 + 1.3) * 0.5) * 0.5 + 0.5) * 0.25;
    const { valence: afVal, arousal: afAro } = affect.get();
    const arousalAmp = 0.85 + afAro * 0.35;
    const headCarry = afVal * 3.0;
    const set = (id: string, target: number) => {
      try {
        if (resumePose && id in resumePose) { core.setParameterValueById(id, resumePose[id] * (1 - ambientW) + target * ambientW); }
        else { const cur = core.getParameterValueById(id); core.setParameterValueById(id, cur + (target - cur) * ambientW); }
      } catch {  }
    };
    if (swayCurve) {
      const dur = swayCurve.duration;
      const lt = (((swayPhase * swaySpeed()) % dur) + dur) % dur;
      const sampleAt = (id: string): number => {
        const arr = swayCurve!.samples[id]; if (!arr || !arr.length) return 0;
        return monotoneInterp(arr, lt / dur * arr.length);
      };
      const k = swayScale * headEnv * swayGain() * arousalAmp;
      set("ParamAngleX",     sampleAt("ParamAngleX")     * k);
      set("ParamAngleY",     sampleAt("ParamAngleY")     * k * headPitch() + headCarry);
      set("ParamAngleZ",     sampleAt("ParamAngleZ")     * k);
      set("ParamBodyAngleX", sampleAt("ParamBodyAngleX") * k);
      set("ParamBodyAngleY", sampleAt("ParamBodyAngleY") * k * bodyPitch());
      set("ParamBodyAngleZ", sampleAt("ParamBodyAngleZ") * k);
      for (const id of ["ParamBodyCenter", "ParamBodyPosition", "ParamWaistAngleZ", "ParamAllRotate"]) {
        const arr = swayCurve.samples[id];
        if (arr && arr.length) set(id, sampleAt(id) * k);
      }
      const br = swayCurve.samples["ParamBreath"];
      set("ParamBreath", (br && br.length) ? sampleAt("ParamBreath") : 0.5 + 0.5 * Math.sin(TAU / 3.23 * tt));
    } else {
      const dwell = (s: number) => Math.sign(s) * Math.pow(Math.abs(s), 0.8);
      const g = swayGain() * arousalAmp;
      set("ParamAngleX", dwell(Math.sin(TAU / 11.5 * tt))        * 9.5 * headEnv * g);
      set("ParamAngleZ", dwell(Math.sin(TAU / 11.5 * tt + 0.6)) * 7.0 * headEnv * g);
      set("ParamAngleY", Math.sin(TAU / 8.5 * tt + 0.5)  * 4.5 * headEnv * headPitch() + headCarry);
      const bodyPh = TAU / 11.5 * tt;
      set("ParamBodyAngleX", Math.sin(bodyPh + Math.PI / 2) * 3.2 * headEnv * g);
      set("ParamBodyAngleZ", Math.sin(bodyPh + 1.1)         * 3.2 * headEnv * g);
      set("ParamBodyAngleY", Math.sin(bodyPh + 4.0)         * 0.9 * bodyPitch());
      const extraK = props.swayCfg?.source === SWAY_SOURCE_PROCEDURAL ? 1 : 0.45;
      set("ParamBodyCenter",   Math.sin(bodyPh + 0.3) * 2.6 * headEnv * g * extraK);
      set("ParamBodyPosition", Math.sin(bodyPh + 0.3) * 2.2 * headEnv * g * extraK);
      set("ParamWaistAngleZ",  Math.sin(bodyPh + 1.4) * 3.2 * headEnv * g * extraK);
      set("ParamAllRotate",    Math.sin(bodyPh + 1.1) * 1.6 * headEnv * g * extraK);
      set("ParamBreath",     0.5 + 0.5 * Math.sin(TAU / 3.23 * tt));
    }
}

function measureModel(): boolean {
  if (!model || !gl) return false;
  const m = model;
  const mw = m.width, mh = m.height;
  if (!(mw > 0) || !(mh > 0)) return false;
  const sax = m.anchor.x, say = m.anchor.y;
  const spx = m.position.x, spy = m.position.y;
  const ssx = m.scale.x, ssy = m.scale.y;
  try {
    const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight, dpr = window.devicePixelRatio || 1;
    if (!(W > 0) || !(H > 0)) return false;
    const cssW = W / dpr, cssH = H / dpr;
    const S = Math.min(cssW / mw, cssH / mh) * 0.9;
    const PX = cssW / 2, PY = cssH / 2;
    m.anchor.set(0.5, 0.5); m.position.set(PX, PY); m.scale.set(S);
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    beginFrame(gl);
    m.draw(cssW, cssH);
    endFrame(gl);
    const buf = new Uint8Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9, found = false;
    const STEP = 2, ALPHA = 24;
    for (let fy = 0; fy < H; fy += STEP) {
      const row = fy * W;
      for (let fx = 0; fx < W; fx += STEP) {
        if (buf[(row + fx) * 4 + 3] > ALPHA) {
          if (fx < minX) minX = fx; if (fx > maxX) maxX = fx;
          if (fy < minY) minY = fy; if (fy > maxY) maxY = fy;
          found = true;
        }
      }
    }
    if (!found) return false;
    const fx2cx = (fx: number) => ((fx / dpr) - PX) / S + 0.5 * mw;
    const fy2cy = (fy: number) => (((H - fy) / dpr) - PY) / S + 0.5 * mh;
    const cL = fx2cx(minX), cR = fx2cx(maxX), cT = fy2cy(maxY), cB = fy2cy(minY);
    const wF0 = (cR - cL) / mw, hF0 = (cB - cT) / mh;
    if (wF0 < 0.04 || hF0 < 0.06) return false;
    const cxF = clamp((cL + cR) / 2 / mw, 0, 1);
    const topF = clamp(cT / mh, 0, 1), botF = clamp(cB / mh, 0, 1);
    const charH = maxY - minY;
    let headCxF: number, headCyF: number, headWF: number, headHF: number, headSrc: string;
    const fp = facePartIds.length ? faceBoxFromParts(m, mw, mh) : null;
    if (fp) {
      headSrc = "脸部件";
      headCxF = clamp(fp.cx, 0.05, 0.95);
      headCyF = clamp(fp.cy, 0.05, 0.92);
      headWF = clamp(fp.w * 1.5, 0.08, 1);
      headHF = clamp(fp.h * 1.7, 0.08, 0.95);
    } else {
      headSrc = "估算";
      headCyF = clamp(topF + hF0 * 0.38, 0.05, 0.80);
      headHF = clamp(hF0 * 0.40, 0.12, 0.58);
      headWF = clamp(wF0 * 0.52, 0.12, 0.85);
      let tMinX = 1e9, tMaxX = -1e9, tok = false;
      const topLo = maxY - 0.16 * charH;
      for (let fy = Math.max(0, Math.floor(topLo)); fy <= maxY; fy += STEP) {
        const row = fy * W;
        for (let fx = minX; fx <= maxX; fx += STEP) {
          if (buf[(row + fx) * 4 + 3] > ALPHA) { if (fx < tMinX) tMinX = fx; if (fx > tMaxX) tMaxX = fx; tok = true; }
        }
      }
      headCxF = clamp(tok && tMaxX > tMinX ? fx2cx((tMinX + tMaxX) / 2) / mw : cxF, 0.1, 0.9);
    }
    frameBox = { cxF, topF, botF, wF: clamp(wF0, 0.04, 1), hF: clamp(hF0, 0.04, 1), headCxF, headCyF, headWF, headHF };
    try {
      console.log("[取景px] " + (currentUrl.split("/").pop() || "") + " 头=" + headSrc, JSON.stringify({
        topF: +topF.toFixed(2), botF: +botF.toFixed(2), wF: +frameBox.wF.toFixed(2),
        headCxF: +headCxF.toFixed(2), headCyF: +headCyF.toFixed(2), headWF: +headWF.toFixed(2), headHF: +headHF.toFixed(2),
      }));
    } catch {  }
    return true;
  } catch (e) {
    console.warn("[取景] 像素测量出错（用兜底）", e);
    return false;
  } finally {
    m.anchor.set(sax, say); m.position.set(spx, spy); m.scale.set(ssx, ssy);
  }
}

function follow() {
  if (!model) return;
  const el = props.target ?? (document.querySelector(".card-ui") as HTMLElement | null);
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return;
  if (needMeasure && measureModel()) needMeasure = false;
  tCur = easeBust(tCur, wantsBust(props.bust, r.width));
  const t = tCur;
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const mw = model.width, mh = model.height;
  const headroom = HEADROOM_PX;
  if (props.stretch && t < 0.02) {
    model.anchor.set(0.5, 0.5); model.position.set(cx, cy);
    model.scale.set(r.width / mw, r.height / mh);
  } else if (frameBox) {
    const fb = frameBox;
    const charWpx = Math.max(1, fb.wF * mw), charHpx = Math.max(1, fb.hF * mh);
    const bottomReserve = bottomReservePx(r.height);
    const refH = props.fullH ?? r.height;
    const fullAvailH = Math.max(10, refH - headroom - bottomReserve);
    const fillW = (r.width * 0.96) / charWpx;
    const sFull = Math.min(fillW, fullAvailH / charHpx);
    const fullTopY = r.top + headroom;
    const fZoom = props.frameCfg?.zoom ?? 1;
    const fOffX = (props.frameCfg?.offsetX ?? 0) * r.width;
    const fOffY = (props.frameCfg?.offsetY ?? 0) * r.height;
    const sBust = Math.min(r.width / Math.max(0.04, fb.headWF * mw), r.height / Math.max(0.04, fb.headHF * mh)) * 0.92;
    model.anchor.set(lerp(fb.cxF, fb.headCxF, t), lerp(fb.topF, fb.headCyF, t));
    model.position.set(cx + fOffX * (1 - t), lerp(fullTopY + fOffY, cy, t));
    model.scale.set(lerp(sFull * fZoom, sBust, t));
    if (DEBUG_FRAME && t < 0.5) {
      const [boxEl, headEl, dotEl] = ensureDbgEls();
      const bl = cx - (fb.wF / 2) * mw * sFull, bt = fullTopY;
      Object.assign(boxEl.style, { left: bl + "px", top: bt + "px", width: (fb.wF * mw * sFull) + "px", height: ((fb.botF - fb.topF) * mh * sFull) + "px" });
      const hx = cx + (fb.headCxF - fb.cxF) * mw * sFull, hy = bt + (fb.headCyF - fb.topF) * mh * sFull;
      const hw = fb.headWF * mw * sFull, hh = fb.headHF * mh * sFull;
      Object.assign(headEl.style, { left: (hx - hw / 2) + "px", top: (hy - hh / 2) + "px", width: hw + "px", height: hh + "px" });
      Object.assign(dotEl.style, { left: hx + "px", top: hy + "px" });
    } else if (dbgEls) clearDbgEls();
  } else {
    const contain = Math.min(r.width / mw, r.height / mh);
    const fitW = r.width / mw;
    if (t < 0.02) {
      model.anchor.set(0.5, 0); model.position.set(cx, r.top + headroom);
      model.scale.set(fitW);
    } else {
      model.anchor.set(0.5, lerp(0.5, 0.16, t)); model.position.set(cx, cy);
      model.scale.set(contain * lerp(1.0, 2.6, t));
    }
  }
  const W = screenW, H = screenH;
  const clipH = stageClipHeight(r.height, props.cropH, t, props.stretch);
  const clipBottomY = r.top + clipH;
  canvas.value!.style.clipPath = stageClipPath(
    { top: r.top, right: r.right, bottom: clipBottomY, left: r.left }, W, H, t,
  );
}

function hitAt(cssX: number, cssY: number): boolean {
  if (!gl) return false;
  try {
    const dpr = window.devicePixelRatio || 1;
    const px = Math.round(cssX * dpr), py = Math.round(cssY * dpr);
    if (px < 0 || py < 0 || px >= gl.drawingBufferWidth || py >= gl.drawingBufferHeight) return false;
    const buf = new Uint8Array(4);
    gl.readPixels(px, gl.drawingBufferHeight - py - 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return buf[3] > 12;
  } catch { return false; }
}
async function listParts(): Promise<{ id: string; name: string }[]> {
  const ids: string[] = model?.core.partIds ?? [];
  const names: Record<string, string> = {};
  try {
    const m3: any = await (await fetch(currentUrl)).json();
    const cdiRef = m3?.FileReferences?.DisplayInfo;
    if (cdiRef) {
      const base = currentUrl.slice(0, currentUrl.lastIndexOf("/") + 1);
      const cdi: any = await (await fetch(base + cdiRef)).json();
      for (const p of (cdi?.Parts || [])) if (p.Id) names[p.Id] = p.Name || "";
    }
  } catch {  }
  return ids.map((id) => ({ id, name: names[id] || "" }));
}

function listMotions(): { name: string; group?: string }[] {
  return modelMotions.map((m) => ({ name: m.name, group: m.group }));
}
function listExpressions(): string[] {
  return modelExpr.map((e) => e.name);
}

const PROBE_PARAMS = [
  "ParamMouthForm", "ParamBrowLY", "ParamBrowRY",
  "ParamBrowLForm", "ParamBrowRForm", "ParamBrowLAngle", "ParamBrowRAngle",
  "ParamCheek", "ParamEyeLSmile", "ParamEyeRSmile", "ParamEyeLOpen", "ParamEyeROpen",
];
interface ParamProbe { id: string; alive: boolean; score: number; cx: number; cy: number; }
function probeParams(ids: string[] = PROBE_PARAMS): ParamProbe[] {
  const m = model;
  if (!m || !gl) return [];
  const has = ids.filter((id) => m.core.hasParameter(id));
  if (!has.length) return [];
  const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight, dpr = window.devicePixelRatio || 1;
  const cssW = W / dpr, cssH = H / dpr;
  if (!(W > 0) || !(H > 0) || !(m.width > 0)) return [];
  const sax = m.anchor.x, say = m.anchor.y, spx = m.position.x, spy = m.position.y, ssx = m.scale.x, ssy = m.scale.y;
  if (!frameBox) measureModel();
  let aX = 0.5, aY = 0.5, sc = Math.min(cssW / m.width, cssH / m.height) * 0.9;
  if (frameBox) {
    aX = frameBox.headCxF; aY = frameBox.headCyF;
    sc = Math.min(cssW / Math.max(1, frameBox.headWF * m.width), cssH / Math.max(1, frameBox.headHF * m.height)) * 0.8;
  }
  const g = gl;
  const renderTo = (buf: Uint8Array) => {
    m.anchor.set(aX, aY); m.position.set(cssW / 2, cssH / 2); m.scale.set(sc);
    g.viewport(0, 0, W, H); g.clearColor(0, 0, 0, 0); g.clear(g.COLOR_BUFFER_BIT | g.DEPTH_BUFFER_BIT);
    beginFrame(g); m.draw(cssW, cssH); endFrame(g);
    g.readPixels(0, 0, W, H, g.RGBA, g.UNSIGNED_BYTE, buf);
  };
  const results: ParamProbe[] = [];
  try {
    const core = m.core;
    const saved: Record<string, number> = {}, def: Record<string, number> = {}, ext: Record<string, number> = {};
    for (const id of has) {
      saved[id] = core.getParameterValueById(id);
      const r = core.paramRange(id);
      def[id] = r ? r.def : 0;
      ext[id] = r ? (Math.abs(r.max - r.def) >= Math.abs(r.def - r.min) ? r.max : r.min) : 1;
      core.setParameterValueById(id, def[id]);
    }
    m.applyParams();
    const base = new Uint8Array(W * H * 4); renderTo(base);
    const test = new Uint8Array(W * H * 4);
    const STEP = 3, THR = 24;
    const sampled = Math.ceil(W / STEP) * Math.ceil(H / STEP);
    for (const id of has) {
      core.setParameterValueById(id, ext[id]); m.applyParams(); renderTo(test);
      core.setParameterValueById(id, def[id]); m.applyParams();
      let mag = 0, hit = 0, sx = 0, sy = 0;
      for (let y = 0; y < H; y += STEP) {
        const row = y * W;
        for (let x = 0; x < W; x += STEP) {
          const i = (row + x) * 4;
          const d = Math.abs(base[i] - test[i]) + Math.abs(base[i + 1] - test[i + 1]) + Math.abs(base[i + 2] - test[i + 2]) + Math.abs(base[i + 3] - test[i + 3]);
          mag += d;
          if (d > THR) { hit++; sx += x; sy += y; }
        }
      }
      const score = mag / (sampled * 255);
      const cx = hit ? +((sx / hit) / W).toFixed(2) : 0;
      const cy = hit ? +(1 - (sy / hit) / H).toFixed(2) : 0;
      results.push({ id, alive: score > 0.003, score: +score.toFixed(4), cx, cy });
    }
    for (const id of has) core.setParameterValueById(id, saved[id]);
    m.applyParams();
  } catch (e) { console.warn("[探针] 出错", e); }
  finally { m.anchor.set(sax, say); m.position.set(spx, spy); m.scale.set(ssx, ssy); }
  return results;
}

import { cropTransparentCanvasToPngDataUrl } from "./utils/canvasPortrait";

type ArPoseKey = "idle" | "happy" | "cheek" | "peek" | "blink" | "talk";
const AR_POSE_PRESETS: Record<ArPoseKey, Record<string, number>> = {
  idle:  { ParamAngleX: 0, ParamAngleY: 2, ParamAngleZ: 0, ParamBodyAngleX: 0, ParamBodyAngleZ: 0, ParamEyeLOpen: 1, ParamEyeROpen: 1, ParamEyeBallX: 0, ParamEyeBallY: 0, ParamEyeLSmile: 0.25, ParamEyeRSmile: 0.25, ParamCheek: 0.15, ParamMouthForm: 0.55, ParamMouthOpenY: 0.05 },
  happy: { ParamAngleX: 8, ParamAngleY: 6, ParamAngleZ: -10, ParamBodyAngleX: 5, ParamBodyAngleZ: -5, ParamEyeLOpen: 0.85, ParamEyeROpen: 0.85, ParamEyeBallX: 0, ParamEyeBallY: 0, ParamEyeLSmile: 1.0, ParamEyeRSmile: 1.0, ParamCheek: 0.72, ParamMouthForm: 1.0, ParamMouthOpenY: 0.42 },
  cheek: { ParamAngleX: -14, ParamAngleY: 3, ParamAngleZ: -18, ParamBodyAngleX: -7, ParamBodyAngleZ: -8, ParamEyeLOpen: 0.9, ParamEyeROpen: 0.9, ParamEyeBallX: 0.16, ParamEyeBallY: 0.05, ParamEyeLSmile: 0.95, ParamEyeRSmile: 0.95, ParamCheek: 1.0, ParamMouthForm: 0.92, ParamMouthOpenY: 0.14 },
  peek:  { ParamAngleX: -18, ParamAngleY: 8, ParamAngleZ: -24, ParamBodyAngleX: -10, ParamBodyAngleZ: -12, ParamEyeLOpen: 1.0, ParamEyeROpen: 1.0, ParamEyeBallX: 0.24, ParamEyeBallY: 0.10, ParamEyeLSmile: 0.55, ParamEyeRSmile: 0.55, ParamCheek: 0.45, ParamMouthForm: 0.82, ParamMouthOpenY: 0.22 },
  blink: { ParamAngleX: 0, ParamAngleY: 2, ParamAngleZ: 0, ParamBodyAngleX: 0, ParamBodyAngleZ: 0, ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamEyeBallX: 0, ParamEyeBallY: 0, ParamEyeLSmile: 0.35, ParamEyeRSmile: 0.35, ParamCheek: 0.15, ParamMouthForm: 0.55, ParamMouthOpenY: 0.05 },
  talk:  { ParamAngleX: 0, ParamAngleY: 2, ParamAngleZ: 0, ParamBodyAngleX: 0, ParamBodyAngleZ: 0, ParamEyeLOpen: 1, ParamEyeROpen: 1, ParamEyeBallX: 0, ParamEyeBallY: 0, ParamEyeLSmile: 0.38, ParamEyeRSmile: 0.38, ParamCheek: 0.22, ParamMouthForm: 0.78, ParamMouthOpenY: 0.58 },
};

function capturePosePack(): Partial<Record<ArPoseKey, string>> {
  const out: Partial<Record<ArPoseKey, string>> = {};
  if (!model || !gl || !canvas.value) return out;
  const g = gl;
  const m = model;
  const core = m.core;
  const prevBufW = canvas.value.width;
  const prevBufH = canvas.value.height;
  if (!(prevBufW > 0) || !(prevBufH > 0)) return out;
  const dpr = window.devicePixelRatio || 1;
  if (!frameBox) measureModel();

  const sax = m.anchor.x, say = m.anchor.y, spx = m.position.x, spy = m.position.y, ssx = m.scale.x, ssy = m.scale.y;
  const prevClip = canvas.value.style.clipPath;
  const paramKeys = Object.keys(AR_POSE_PRESETS.idle);
  const savedParams: Record<string, number> = {};
  for (const id of paramKeys) {
    try { savedParams[id] = core.getParameterValueById(id); } catch {  }
  }
  const HD_SIZE = 1440;
  const drawAt = (bufW: number, bufH: number, logicW: number, logicH: number) => {
    g.viewport(0, 0, bufW, bufH);
    g.clearColor(0, 0, 0, 0);
    g.clearDepth(1);
    g.clear(g.COLOR_BUFFER_BIT | g.DEPTH_BUFFER_BIT);
    beginFrame(g);
    m.draw(logicW, logicH);
    endFrame(g);
    g.finish();
  };
  try {
    canvas.value.style.clipPath = "none";
    canvas.value.width = HD_SIZE;
    canvas.value.height = HD_SIZE;
    const mw = m.width;
    const mh = m.height;
    if (!(mw > 0) || !(mh > 0)) return out;
    if (frameBox) {
      const cw = Math.max(1, frameBox.wF * mw);
      const ch = Math.max(1, frameBox.hF * mh);
      const fullScale = Math.min((HD_SIZE * 0.90) / cw, (HD_SIZE * 0.92) / ch);
      m.anchor.set(frameBox.cxF, frameBox.topF);
      m.position.set(HD_SIZE * 0.5, HD_SIZE * 0.04);
      m.scale.set(fullScale);
    } else {
      const fullScale = Math.min((HD_SIZE * 0.90) / mw, (HD_SIZE * 0.92) / mh);
      m.anchor.set(0.5, 0);
      m.position.set(HD_SIZE * 0.5, HD_SIZE * 0.04);
      m.scale.set(fullScale);
    }
    for (const pose of ["idle", "happy", "cheek", "peek", "blink", "talk"] as ArPoseKey[]) {
      const preset = AR_POSE_PRESETS[pose];
      for (const [id, val] of Object.entries(preset)) {
        try { core.setParameterValueById(id, val); } catch {  }
      }
      m.applyParams();
      drawAt(HD_SIZE, HD_SIZE, HD_SIZE, HD_SIZE);
      const maxEdge = pose === "blink" || pose === "talk" ? 960 : 1280;
      const imgDataUrl = cropTransparentCanvasToPngDataUrl(canvas.value, maxEdge);
      if (imgDataUrl) out[pose] = imgDataUrl;
    }
  } catch (e) {
    console.warn("[AR全身Pose抓拍] 失败：", e);
  } finally {
    canvas.value.width = prevBufW;
    canvas.value.height = prevBufH;
    for (const [id, val] of Object.entries(savedParams)) {
      try { core.setParameterValueById(id, val); } catch {  }
    }
    m.anchor.set(sax, say);
    m.position.set(spx, spy);
    m.scale.set(ssx, ssy);
    m.applyParams();
    canvas.value.style.clipPath = prevClip;
    try { drawAt(prevBufW, prevBufH, prevBufW / dpr, prevBufH / dpr); } catch {  }
  }
  return out;
}

function applyBehaviorTakeover(payload: BehaviorTakeoverCommandPayload): boolean {
  const decision = decideLive2dTakeover(payload, {
    modelId: currentUrl,
    hasAction: (name) =>
      modelMotions.some((m) => m.name === name)
      || modelExpr.some((e) => e.name === name)
      || externalLive2dMotions.some((e) => e.label === name || e.id === name),
    hasExpression: (name) =>
      modelExpr.some((e) => e.name === name)
      || Boolean(modelBaseRecipes && name in modelBaseRecipes)
      || Boolean(useBuiltinRecipes && name in RECIPES),
    activeGestureLocked: motionActive,
    nowMs: Date.now(),
  });
  let applied = false;
  if (decision.action.kind === "play_action") {
    applied = playAction(decision.action.name);
  } else if (decision.action.kind === "touch_pulse") {
    pokeAccentAt = performance.now();
    applied = true;
  } else if (decision.action.kind === "expression_override") {
    runtimeExprRamp.trigger(decision.action.emotion, performance.now(), decision.action.durationMs);
    applied = true;
  }
  emit("takeover-result", {
    dispatchId: payload.dispatchId,
    sessionId: payload.sessionId,
    renderer: payload.renderer,
    modelId: payload.modelId,
    channel: payload.channel,
    result: decision.result === "applied" && !applied ? "fallback_legacy" : decision.result,
    ...(decision.actualTarget ? { actualTarget: decision.actualTarget } : {}),
    reason: decision.reason,
  });
  return applied;
}

function getHeadScreenPoint(): { x: number; y: number } | null {
  if (!model) return null;
  if (!frameBox) measureModel();
  const mw = model.width * model.scale.x;
  const mh = model.height * model.scale.y;
  if (!(mw > 0) || !(mh > 0)) return null;
  const left = model.position.x - model.anchor.x * mw;
  const top = model.position.y - model.anchor.y * mh;
  const headCx = frameBox ? left + frameBox.headCxF * mw : left + mw * 0.5;
  const headTop = frameBox ? top + frameBox.topF * mh : top + mh * 0.08;
  return { x: Math.round(headCx), y: Math.round(headTop) };
}

defineExpose({
  hitAt,
  getHeadScreenPoint,
  applyBehaviorTakeover,
  capturePortrait: () => capturePosePack().idle ?? cropTransparentCanvasToPngDataUrl(canvas.value, 760),
  capturePosePack,
  switchModel: (url: string) => loadModel(url),
  getModelUrl: () => currentUrl,
  assetsReady: () => assetsUrl === currentUrl,
  playAction,
  playExternalMotion,
  refreshExternalMotions,
  listParts,
  listMotions,
  listExpressions,
  probeParams,
  getParams: (ids: string[]): Record<string, number> => {
    const out: Record<string, number> = {};
    if (!model) return out;
    for (const id of ids) { try { out[id] = model.core.getParameterValueById(id); } catch {  } }
    return out;
  },
  isTransformed: () => toggleOn,
});

onBeforeUnmount(() => {
  window.removeEventListener("resize", onWinResize);
  if (raf) cancelAnimationFrame(raf);
  if (idleTimer) clearTimeout(idleTimer);
  if (motionWatchdog) clearInterval(motionWatchdog);
  clearDbgEls();
  disposeModel();
  gl = null;
});
</script>

<style scoped>
.live2d {
  display: block;
  transition: transform 0.36s cubic-bezier(0.22, 1, 0.36, 1);
}
.live2d.perching {
  transform: translateY(-6px) rotate(-3.5deg);
}
</style>
