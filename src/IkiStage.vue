<!--
  @ikijs/engine 舞台：在透明窗口里渲染开源单文件 `.iki` 2D 骨骼模型。
  ★ 架构原则：
    1. 按需异步加载（App.vue / ShapeStudioPanel.vue 均通过 defineAsyncComponent + v-else-if 互斥挂载），
       不使用 .iki 形象时 0 JS 执行、0 WebGL 上下文、0 CPU/GPU 占用。
    2. 与 Live2DStage / ThreeStage 共享完全一致的【整窗固定画布 + CSS clip-path + computeStageFraming】契约，
       展开 ↔ 贴边圆框平滑插值、绝不闪烁形变、完全透明底穿透。
    3. 实时接入 IkiMotion（待机呼吸/眨眼/头发物理链/伴生小物弹簧）、口型同步、视线跟随、情绪表情、
       摸头微反应与动作播控。
-->
<template>
  <canvas ref="canvas" class="iki-stage" :class="{ perching: !!props.perching }" data-tauri-drag-region></canvas>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { IkiMotion, IkiPlayer, type IkiView } from "@ikijs/engine";
import { parseIkiModel, type IkiModel } from "@ikijs/format";
import { computeStageFraming } from "./embodiment/stageFraming";
import { easeBust, stageClipHeight, stageClipPath, wantsBust } from "./embodiment/stageViewport";
import { cropTransparentCanvasToPngDataUrl } from "./utils/canvasPortrait";
import type { EmotionMix } from "./expression";
import type { TouchRegion } from "./embodiment/touchRegion";
import type { BehaviorTakeoverCommandPayload, BehaviorTakeoverResultPayload } from "../shared/behavior/RealTakeover";
import type { AvatarCapabilityReportPayload } from "../shared/protocol";

const props = defineProps<{
  modelUrl: string;
  target: HTMLElement | null;
  bust?: boolean;
  mouth?: number;
  mouthForm?: number;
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
  cursor?: { x: number; y: number } | null;
  lowPower?: boolean;
  frameCfg?: { zoom?: number; offsetX?: number; offsetY?: number } | null;
  swayCfg?: { gain?: number; speed?: number; headPitch?: number; bodyPitch?: number; source?: string } | null;
}>();

const emit = defineEmits<{
  capabilities: [report: AvatarCapabilityReportPayload];
  "takeover-result": [result: BehaviorTakeoverResultPayload];
  "load-error": [url: string, error: string];
}>();

const canvas = ref<HTMLCanvasElement | null>(null);

let player: IkiPlayer | null = null;
let motion: IkiMotion | null = null;
let loadedModel: IkiModel | null = null;
let currentUrl = "";
let loadToken = 0;
let raf = 0;
let lastRenderMs = 0;
let bustT = 0;
let lastClipPath = "";
let mouthSmooth = 0;
let mouthFormSmooth = 0;
let lastHitMs = 0;
let lastHitX = -9999;
let lastHitY = -9999;
let lastHitVal = false;
let lastAppliedExpr = "";
let lastAppliedLoop = "Idle";
let swayPhase = 0;
let lastTickMs = 0;
let ambientW = 1;
let wasOneShot = false;
let enterBlend = 1;
let enterPose: Record<string, number> | null = null;
let resumePose: Record<string, number> | null = null;
const SWAY_AXES = [
  "ParamAngleX",
  "ParamAngleY",
  "ParamAngleZ",
  "ParamBodyAngleX",
  "ParamBodyAngleY",
  "ParamBodyAngleZ",
  "ParamArmL",
  "ParamArmR",
] as const;
const livePose: Record<string, number> = {};

interface IkiSwayCurve {
  duration: number;
  samples: Record<string, number[]>;
}
let swayCurve: IkiSwayCurve | null = null;
let swayScale = 0.48;

let frameSink = {
  mode: "idle" as "idle" | "oneshot",
  idleKeep: 0.45,
  enterMix: 1,
  targets: {} as Record<string, number>,
};
let catBlinkTimer = 0;
let catBlinkNextAt = 2800;
let catBlinkDur = 145;
let catBlinkInProgress = false;
let hasParamSet = new Set<string>();

interface ModelMetrics {
  centerX: number;
  bottomY: number;
  topY: number;
  width: number;
  height: number;
  headCenterX: number;
  headBottomFromFeet: number;
  headWidth: number;
  headEyeY: number;
  dockAnchorY: number;
}

let metrics: ModelMetrics = {
  centerX: 0,
  bottomY: -800,
  topY: 800,
  width: 700,
  height: 1600,
  headCenterX: 0,
  headBottomFromFeet: 1260,
  headWidth: 320,
  headEyeY: 560,
  dockAnchorY: 450,
};

interface LastViewState {
  winW: number;
  winH: number;
  viewX: number;
  viewY: number;
  unitsPerPx: number;
  rectLeft: number;
  rectTop: number;
  rectRight: number;
  rectBottom: number;
  clipBottom: number;
}
let lastView: LastViewState | null = null;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function buildSwayCurveFromModel(model: IkiModel): IkiSwayCurve | null {
  const motions = model.motions ?? {};
  let clip = motions.Kaixin?.[0] ?? motions.HappyHop?.[0] ?? motions.Sway?.[0] ?? motions.Idle?.[0];
  if (!clip) {
    for (const arr of Object.values(motions)) {
      const hit = Array.isArray(arr)
        ? arr.find((c) => c && Array.isArray(c.curves) && c.duration > 0.5 && c.curves.some((cv) => cv.parameter === "ParamAngleX"))
        : undefined;
      if (hit) {
        clip = hit;
        break;
      }
    }
  }
  if (!clip || !Array.isArray(clip.curves) || !clip.duration || clip.duration <= 0.5) return null;
  const dur = clip.duration;
  const N = 128;
  const samples: Record<string, number[]> = {};
  for (const ax of ["ParamAngleX", "ParamAngleY", "ParamAngleZ", "ParamBodyAngleX", "ParamBodyAngleY", "ParamBodyAngleZ"]) {
    const cv = clip.curves.find((c) => c.parameter === ax);
    if (!cv || !cv.keys?.length) continue;
    const keys = cv.keys;
    const arr = new Array<number>(N);
    for (let i = 0; i < N; i++) {
      const t = (i / N) * dur;
      if (t <= keys[0][0]) {
        arr[i] = keys[0][1];
      } else if (t >= keys[keys.length - 1][0]) {
        arr[i] = keys[keys.length - 1][1];
      } else {
        let lo = 0;
        let hi = keys.length - 1;
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (keys[mid][0] <= t) lo = mid;
          else hi = mid;
        }
        const [t0, v0] = keys[lo];
        const [t1, v1] = keys[hi];
        const u = t1 > t0 ? (t - t0) / (t1 - t0) : 0;
        arr[i] = v0 + (v1 - v0) * u;
      }
    }
    samples[ax] = arr;
  }
  if (!samples.ParamAngleX?.length) return null;
  const maxHeadX = Math.max(1, ...samples.ParamAngleX.map((v) => Math.abs(v)));
  swayScale = clamp(7.2 / maxHeadX, 0.35, 0.65);
  return { duration: dur, samples };
}

function sampleLoopArray(arr: number[], pos: number): number {
  const n = arr.length;
  const p = ((pos % n) + n) % n;
  const i0 = Math.floor(p);
  const i1 = (i0 + 1) % n;
  const f = p - i0;
  return arr[i0] + (arr[i1] - arr[i0]) * f;
}

function seekSwayPhase(headX: number, speed: number): number {
  const arr = swayCurve?.samples.ParamAngleX;
  if (!arr || !arr.length || !swayCurve) return 0;
  const target = headX / Math.max(0.1, swayScale * 0.88);
  let bestI = 0;
  let bestD = Infinity;
  for (let i = 0; i < arr.length; i++) {
    const d = Math.abs(arr[i] - target);
    if (d < bestD) {
      bestD = d;
      bestI = i;
    }
  }
  return ((bestI / arr.length) * swayCurve.duration) / Math.max(0.08, speed);
}

function measureModelMetrics(model: IkiModel, contentBounds: IkiView | undefined): ModelMetrics {
  const cw = model.canvas.width;
  const ch = model.canvas.height;
  const b = contentBounds ?? { x: 0, y: 0, width: cw * 0.72, height: ch * 0.96 };
  const bottomY = b.y - b.height / 2;
  const topY = b.y + b.height / 2;

  const face = model.parts.find((p) => p.id === "face")
    ?? model.parts.find((p) => /(?:^|[_-])(face|head)(?:$|[_-])/i.test(p.id));
  const hairFront = model.parts.find((p) => p.id === "hair_front")
    ?? model.parts.find((p) => /(?:hair.*front|front.*hair|bangs|fringe)/i.test(p.id));
  const eyeL = model.parts.find((p) => p.id === "eye_L")
    ?? model.parts.find((p) => /(?:eye.*l|l.*eye|left.*eye)/i.test(p.id));
  const eyeR = model.parts.find((p) => p.id === "eye_R")
    ?? model.parts.find((p) => /(?:eye.*r|r.*eye|right.*eye)/i.test(p.id));

  const headCenterX = face ? face.transform.x : b.x;
  const chinY = face ? face.transform.y - face.height / 2 : topY - b.height * 0.22;
  const rawHeadSpan = Math.max(80, topY - chinY);
  const bustBottomY = chinY - rawHeadSpan * 0.26;
  const headBottomFromFeet = clamp(bustBottomY - bottomY, b.height * 0.45, b.height * 0.92);

  let headWidth = rawHeadSpan * 1.08;
  if (face && hairFront) {
    headWidth = Math.max(face.width * 1.45, hairFront.width * 1.25, rawHeadSpan * 1.05);
  }
  const headEyeY = eyeL && eyeR
    ? (eyeL.transform.y + eyeR.transform.y) / 2
    : chinY + rawHeadSpan * 0.36;
  const dockAnchorY = chinY - rawHeadSpan * 0.22;

  return {
    centerX: b.x,
    bottomY,
    topY,
    width: Math.max(1, b.width),
    height: Math.max(1, b.height),
    headCenterX,
    headBottomFromFeet,
    headWidth,
    headEyeY,
    dockAnchorY,
  };
}

function modelToScreen(mx: number, my: number): { x: number; y: number } | null {
  if (!lastView || lastView.unitsPerPx <= 0) return null;
  const x = lastView.winW / 2 + (mx - lastView.viewX) / lastView.unitsPerPx;
  const y = lastView.winH / 2 - (my - lastView.viewY) / lastView.unitsPerPx;
  return { x, y };
}

function availableExpressions(): Set<string> {
  return new Set((loadedModel?.expressions ?? []).map((e) => e.id));
}

function availableMotions(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, arr] of Object.entries(loadedModel?.motions ?? {})) {
    if (Array.isArray(arr) && arr.length > 0) out[k] = arr.length;
  }
  return out;
}

function availableLoops(): Set<string> {
  return new Set(Object.keys(loadedModel?.loops ?? {}));
}

function pickExpressionId(): string {
  const avail = availableExpressions();
  if (!avail.size) return "";

  let dom = (props.emotion || "neutral").toLowerCase();
  let weight = clamp(props.intensity ?? 0.65, 0, 1);

  if (props.mix && Object.keys(props.mix).length) {
    let bestK = "";
    let bestV = 0;
    for (const [k, v] of Object.entries(props.mix)) {
      if (typeof v === "number" && v > bestV) {
        bestV = v;
        bestK = k.toLowerCase();
      }
    }
    if (bestK && bestV >= 0.24) {
      dom = bestK;
      weight = Math.max(weight, bestV);
    }
  }

  const pickFirst = (...ids: string[]) => ids.find((id) => avail.has(id)) ?? "";

  switch (dom) {
    case "happy":
    case "joy":
      return weight >= 0.78 ? pickFirst("sparkle", "laugh", "smile") : pickFirst("smile", "relieved");
    case "excited":
      return pickFirst("sparkle", "laugh", "smile");
    case "surprised":
    case "shock":
      return pickFirst("surprised");
    case "sad":
    case "cry":
    case "kuku":
    case "down":
    case "lonely":
      return pickFirst("kuku", "sad", "relieved");
    case "angry":
    case "annoyed":
    case "shengqi":
    case "frustrated":
      return pickFirst("shengqi", "angry", "unimpressed");
    case "gloom":
    case "heilian":
    case "awkward":
    case "speechless":
      return pickFirst("heilian", "unimpressed");
    case "love":
    case "affection":
    case "axy":
      return pickFirst("axy", "lianhong", "shy", "smile");
    case "shy":
    case "blush":
    case "lianhong":
      return pickFirst("lianhong", "shy", "smile");
    case "sleepy":
    case "tired":
    case "drowsy":
      return pickFirst("sleepy", "relieved");
    case "nervous":
    case "anxious":
    case "worried":
      return pickFirst("nervous", "kuku", "sad");
    case "playful":
    case "smug":
    case "teasing":
      return pickFirst("smug", "wink", "smile");
    case "wink":
      return pickFirst("wink", "smile");
    case "curious":
    case "thinking":
      return weight >= 0.6 ? pickFirst("unimpressed", "relieved") : "";
    case "calm":
    case "relieved":
    case "relaxed":
      return weight >= 0.5 ? pickFirst("relieved") : "";
    default: {
      const mood = props.mood ?? 0;
      if (mood >= 0.48) return pickFirst("smile");
      if (mood <= -0.55) return pickFirst("sad");
      return "";
    }
  }
}

function syncExpressionAndLoop() {
  if (!motion) return;
  const targetExpr = pickExpressionId();
  if (targetExpr !== lastAppliedExpr) {
    if (targetExpr) motion.playExpression(targetExpr);
    else motion.stopExpression();
    lastAppliedExpr = targetExpr;
  }

  const loops = availableLoops();
  const gm = (props.gazeMode || "").toLowerCase();
  let wantLoop = "Idle";
  if (gm === "thinking" && loops.has("Thinking")) wantLoop = "Thinking";
  else if (gm === "listening" && loops.has("Listening")) wantLoop = "Listening";
  if (wantLoop !== lastAppliedLoop) {
    motion.setLoop(wantLoop);
    lastAppliedLoop = wantLoop;
  }
}

function triggerMotionGroup(candidates: string[]): boolean {
  if (!motion) return false;
  const groups = availableMotions();
  for (const name of candidates) {
    const count = groups[name];
    if (count && count > 0) {
      return motion.playMotion(name, Math.floor(Math.random() * count));
    }
  }
  return false;
}

function playAction(name: string): boolean {
  if (!motion || !loadedModel || !name) return false;
  const clean = name.trim();
  const low = clean.toLowerCase();

  for (const [grp, arr] of Object.entries(loadedModel.motions ?? {})) {
    if (grp.toLowerCase() === low && arr.length > 0) {
      return motion.playMotion(grp, Math.floor(Math.random() * arr.length));
    }
  }
  for (const expr of loadedModel.expressions ?? []) {
    if (expr.id.toLowerCase() === low) {
      lastAppliedExpr = expr.id;
      return motion.playExpression(expr.id);
    }
  }
  for (const loop of Object.keys(loadedModel.loops ?? {})) {
    if (loop.toLowerCase() === low) {
      lastAppliedLoop = loop;
      return motion.setLoop(loop);
    }
  }
  if (low.includes("wink")) return triggerMotionGroup(["Wink", "Giggle"]);
  if (low.includes("kaixin") || low.includes("happy") || low.includes("hop") || low.includes("bounce")) return triggerMotionGroup(["Kaixin", "HappyHop", "Bounce", "Giggle"]);
  if (low.includes("jingya") || low.includes("surpris")) return triggerMotionGroup(["Jingya", "Flinch"]);
  if (low.includes("shengqi") || low.includes("angry")) return triggerMotionGroup(["Shengqi", "TurnAway"]);
  if (low.includes("shuijiao") || low.includes("sleep")) return triggerMotionGroup(["Shuijiao", "Droop"]);
  if (low.includes("yaotou") || low.includes("shake") || low.includes("no")) return triggerMotionGroup(["Yaotou", "Shake"]);
  if (low.includes("wave") || low.includes("greet") || low.includes("hello")) return triggerMotionGroup(["Wave", "Bow", "Nod"]);
  if (low.includes("nod") || low.includes("yes")) return triggerMotionGroup(["Nod"]);
  if (low.includes("pat") || low.includes("head") || low.includes("shy")) return triggerMotionGroup(["CatPat", "Tilt", "Nod"]);
  if (low.includes("bow")) return triggerMotionGroup(["Bow", "Nod"]);
  if (low.includes("tilt") || low.includes("curious")) return triggerMotionGroup(["Tilt"]);
  return false;
}

async function loadModel(url: string): Promise<boolean> {
  if (!player || !url) return false;
  const token = ++loadToken;
  const t0 = performance.now();
  try {
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.json();
    if (token !== loadToken) return false;
    const parsed = parseIkiModel(raw);
    const outcome = await player.load(parsed);
    if (token !== loadToken || outcome.superseded) return false;
    loadedModel = parsed;
    currentUrl = url;
    hasParamSet = new Set((parsed.parameters ?? []).map((p) => p.id));
    swayCurve = buildSwayCurveFromModel(parsed);
    wasOneShot = false;
    enterPose = null;
    resumePose = null;
    ambientW = 1;
    enterBlend = 1;
    for (const ax of SWAY_AXES) livePose[ax] = 0;
    lastAppliedExpr = "";
    lastAppliedLoop = "Idle";
    motion = new IkiMotion(
      parsed,
      (id) => player!.getParameter(id),
      (id, value) => {
        let out = value;
        if (frameSink.mode === "oneshot") {
          if (enterPose && frameSink.enterMix < 0.999 && id in enterPose) {
            out = lerp(enterPose[id], value, frameSink.enterMix);
          }
        } else if (id in frameSink.targets) {
          const tgt = frameSink.targets[id];
          if (id === "ParamAngleX" || id === "ParamAngleY" || id === "ParamAngleZ") {
            const baseIdle = value * frameSink.idleKeep;
            const swayGoal = clamp(baseIdle + tgt, -24, 24);
            out = resumePose && id in resumePose
              ? lerp(resumePose[id], swayGoal, ambientW)
              : lerp(value, swayGoal, ambientW);
          } else if (id === "ParamArmL" || id === "ParamArmR") {
            out = resumePose && id in resumePose
              ? lerp(resumePose[id], tgt, ambientW)
              : lerp(value, tgt, ambientW);
          }
        }
        if (id === "ParamCatBlink") {
          out = out >= 0.5 ? 1 : 0;
        }
        if (id in livePose) livePose[id] = out;
        player!.setParameter(id, out);
      },
    );
    const bounds = player.getContentBounds();
    metrics = measureModelMetrics(parsed, bounds);
    syncExpressionAndLoop();
    emit("capabilities", {
      modelId: url,
      bodyKind: "live2d",
      expressions: (parsed.expressions ?? []).map((e) => e.id).filter(Boolean),
      animations: Object.keys(parsed.motions ?? {}).filter((k) => (parsed.motions?.[k]?.length ?? 0) > 0),
      loadMs: Math.max(1, Math.round(performance.now() - t0)),
    });
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn("[IkiStage] 加载模型失败:", url, err);
    emit("load-error", url, msg);
    return false;
  }
}

function updateGaze(rect: DOMRect) {
  if (!motion) return;
  const cur = props.cursor;
  if (cur && Number.isFinite(cur.x) && Number.isFinite(cur.y)) {
    const headPt = modelToScreen(metrics.headCenterX, metrics.headEyeY);
    const hx = headPt ? headPt.x : rect.left + rect.width * 0.5;
    const hy = headPt ? headPt.y : rect.top + rect.height * 0.24;
    const reachX = Math.max(220, window.screen.width * 0.3);
    const reachY = Math.max(180, window.screen.height * 0.28);
    const gx = clamp((cur.x - hx) / reachX, -1, 1);
    const gy = clamp((hy - cur.y) / reachY, -1, 1);
    motion.setGazeTarget(gx, gy);
    return;
  }

  const gm = (props.gazeMode || "").toLowerCase();
  if (gm === "thinking") {
    motion.setGazeTarget(-0.35, 0.3);
  } else if (gm === "listening" || gm === "speaking") {
    motion.setGazeTarget(0, 0.05);
  } else {
    motion.clearGazeTarget();
  }
}

function tick(now: number) {
  raf = requestAnimationFrame(tick);
  if (document.hidden) return;
  if (!player || !canvas.value || !loadedModel) return;

  if (props.lowPower && now - lastRenderMs < 66) return;
  lastRenderMs = now;

  const target = props.target;
  if (!target) return;
  const rect = target.getBoundingClientRect();
  if (rect.width <= 1 || rect.height <= 1) return;

  const winW = Math.max(1, window.innerWidth);
  const winH = Math.max(1, window.innerHeight);

  bustT = easeBust(bustT, wantsBust(props.bust, rect.width));
  const clipH = stageClipHeight(rect.height, props.cropH, bustT, !!props.stretch);
  const clipBottom = rect.top + clipH;
  const nextClip = stageClipPath(
    { top: rect.top, right: rect.right, bottom: clipBottom, left: rect.left },
    winW,
    winH,
    bustT,
  );
  if (nextClip !== lastClipPath) {
    canvas.value.style.clipPath = nextClip;
    lastClipPath = nextClip;
  }

  const zoom = clamp(props.frameCfg?.zoom ?? 1, 0.35, 3);
  const framing = computeStageFraming({
    frameW: rect.width,
    frameH: rect.height,
    referenceH: props.fullH ?? rect.height,
    charW: metrics.width,
    charH: metrics.height,
    headY: metrics.headBottomFromFeet,
    headW: metrics.headWidth,
    bust: bustT,
    zoom,
  });

  const focusModelX = lerp(metrics.centerX, metrics.headCenterX, bustT);
  const focusModelY = metrics.bottomY + framing.eyeY;
  const unitsPerPx = framing.visibleHeight / Math.max(1, rect.height);

  const offsetXUnits = ((props.frameCfg?.offsetX ?? 0) * rect.width) * unitsPerPx;
  const offsetYUnits = ((props.frameCfg?.offsetY ?? 0) * rect.height) * unitsPerPx;

  const rectCx = rect.left + rect.width / 2;
  const rectCy = rect.top + rect.height / 2;
  const viewX = focusModelX + (winW / 2 - rectCx) * unitsPerPx - offsetXUnits;
  const viewY = focusModelY - (winH / 2 - rectCy) * unitsPerPx + offsetYUnits;

  player.setView({
    x: viewX,
    y: viewY,
    width: winW * unitsPerPx,
    height: winH * unitsPerPx,
  });

  lastView = {
    winW,
    winH,
    viewX,
    viewY,
    unitsPerPx,
    rectLeft: rect.left,
    rectTop: rect.top,
    rectRight: rect.right,
    rectBottom: rect.bottom,
    clipBottom,
  };

  const dtSec = lastTickMs > 0 ? clamp((now - lastTickMs) / 1000, 0.001, 0.034) : 0.016;
  lastTickMs = now;
  const activeOneShotBefore = motion?.activeMotion() != null;
  const gain = clamp(props.swayCfg?.gain ?? 1, 0, 2.2);
  const speed = clamp(props.swayCfg?.speed ?? 0.4, 0.08, 1.5);
  const headPitch = clamp(props.swayCfg?.headPitch ?? 0.22, 0, 1);
  const bodyPitch = clamp(props.swayCfg?.bodyPitch ?? 0.32, 0, 1);
  const energyFactor = typeof props.energy === "number" ? 0.7 + 0.3 * clamp(props.energy, 0, 1) : 1;

  if (activeOneShotBefore && !wasOneShot) {
    enterPose = { ...livePose };
    enterBlend = 0;
    resumePose = null;
  } else if (!activeOneShotBefore && wasOneShot) {
    resumePose = { ...livePose };
    ambientW = 0;
    swayPhase = swayCurve ? seekSwayPhase(resumePose.ParamAngleX ?? 0, speed) : swayPhase;
    enterPose = null;
  }
  wasOneShot = activeOneShotBefore;

  const wTarget = activeOneShotBefore ? 0 : 1;
  ambientW += (wTarget - ambientW) * (1 - Math.exp(-dtSec / (wTarget < ambientW ? 0.08 : 0.65)));
  if (!activeOneShotBefore && resumePose && ambientW > 0.992) resumePose = null;
  if (activeOneShotBefore) {
    enterBlend = Math.min(1, enterBlend + dtSec / 0.28);
  }
  swayPhase += dtSec * ambientW;
  const tt = swayPhase;
  const TAU = Math.PI * 2;
  const env = 0.76 + ((Math.sin(tt * 0.21) * 0.5 + Math.sin(tt * 0.13 + 1.3) * 0.5) * 0.5 + 0.5) * 0.24;
  const hasCursorGaze = !!(props.cursor && Number.isFinite(props.cursor.x) && Number.isFinite(props.cursor.y));

  if (!activeOneShotBefore) {
    let tAngX = 0, tAngY = 0, tAngZ = 0, tBodyX = 0, tBodyY = 0, tBodyZ = 0;
    if (swayCurve) {
      const dur = swayCurve.duration;
      const lt = (((tt * speed) % dur) + dur) % dur;
      const pos = (lt / dur) * swayCurve.samples.ParamAngleX.length;
      const k = swayScale * env * gain * energyFactor;
      const samp = (id: string) => (swayCurve!.samples[id] ? sampleLoopArray(swayCurve!.samples[id], pos) : 0);
      tAngX = samp("ParamAngleX") * k;
      tAngY = samp("ParamAngleY") * k * headPitch;
      tAngZ = samp("ParamAngleZ") * k;
      tBodyX = samp("ParamBodyAngleX") * k;
      tBodyY = samp("ParamBodyAngleY") * k * bodyPitch;
      tBodyZ = samp("ParamBodyAngleZ") * k;
    } else {
      const dwell = (s: number) => Math.sign(s) * Math.pow(Math.abs(s), 0.8);
      const bodyPh = (TAU / 11.5) * tt * (speed / 0.4);
      const k = env * gain * energyFactor;
      tAngX = dwell(Math.sin(bodyPh)) * 7.5 * k;
      tAngZ = dwell(Math.sin(bodyPh + 0.6)) * 6.5 * k;
      tAngY = Math.sin((TAU / 8.5) * tt + 0.5) * 3.0 * k * headPitch;
      tBodyX = Math.sin(bodyPh + Math.PI / 2) * 2.4 * k;
      tBodyZ = Math.sin(bodyPh + 1.1) * 2.4 * k;
      tBodyY = Math.sin(bodyPh + 4.0) * 0.8 * k * bodyPitch;
    }
    const tArmL = clamp((1.15 + tBodyZ * 0.28) * gain * energyFactor, 0, 8);
    const tArmR = clamp((1.15 - tBodyZ * 0.28) * gain * energyFactor, 0, 8);

    const setBody = (id: string, tgt: number, lo: number, hi: number) => {
      if (!hasParamSet.has(id)) return;
      const start = resumePose && id in resumePose ? resumePose[id] : (livePose[id] ?? 0);
      const val = clamp(lerp(start, tgt, ambientW), lo, hi);
      livePose[id] = val;
      player!.setParameter(id, val);
    };
    setBody("ParamBodyAngleX", tBodyX, -6.5, 6.5);
    setBody("ParamBodyAngleY", tBodyY, -4.5, 4.5);
    setBody("ParamBodyAngleZ", tBodyZ, -6.5, 6.5);

    frameSink.mode = "idle";
    frameSink.idleKeep = hasCursorGaze ? 0.78 : 0.35;
    frameSink.enterMix = 1;
    frameSink.targets = {
      ParamAngleX: tAngX,
      ParamAngleY: tAngY,
      ParamAngleZ: tAngZ,
      ParamArmL: tArmL,
      ParamArmR: tArmR,
    };
  } else {
    frameSink.mode = "oneshot";
    frameSink.enterMix = smoothstep01(enterBlend);
    frameSink.targets = {};
  }

  updateGaze(rect);
  motion?.update(now);

  const activeOneShot = motion?.activeMotion() != null;

  if (hasParamSet.has("ParamCatTail") && !activeOneShot) {
    const moodBoost = props.mood && props.mood > 0.25 ? 1.3 : 1;
    const speakBoost = mouthSmooth > 0.08 ? 1.35 : 1;
    const wag = Math.sin(now * 0.0028 * moodBoost * speakBoost) * 0.52 + Math.sin(now * 0.0061) * 0.22;
    player.setParameter("ParamCatTail", clamp(wag, -1, 1));
  }
  if (hasParamSet.has("ParamCatBlink")) {
    if (activeOneShot) {
      catBlinkInProgress = false;
    } else {
      const exprHoldingBlink = !catBlinkInProgress && player.getParameter("ParamCatBlink") >= 0.5;
      if (!exprHoldingBlink) {
        catBlinkTimer += dtSec * 1000;
        if (catBlinkTimer >= catBlinkNextAt) {
          const el = catBlinkTimer - catBlinkNextAt;
          if (el < catBlinkDur) {
            catBlinkInProgress = true;
            player.setParameter("ParamCatBlink", 1);
          } else {
            catBlinkInProgress = false;
            player.setParameter("ParamCatBlink", 0);
            catBlinkTimer = 0;
            catBlinkNextAt = 2600 + Math.random() * 3400;
            catBlinkDur = 135 + Math.random() * 45;
          }
        }
      }
    }
  }

  const energy = props.energy;
  if (typeof energy === "number" && energy < 0.35) {
    const drowsy = clamp((0.35 - energy) / 0.35, 0, 1) * 0.32;
    const curL = player.getParameter("ParamEyeLOpen");
    const curR = player.getParameter("ParamEyeROpen");
    player.setParameter("ParamEyeLOpen", Math.max(0.15, curL * (1 - drowsy)));
    player.setParameter("ParamEyeROpen", Math.max(0.15, curR * (1 - drowsy)));
  }

  const targetMouth = clamp(props.mouth ?? 0, 0, 1);
  mouthSmooth += (targetMouth - mouthSmooth) * (targetMouth > mouthSmooth ? 0.5 : 0.32);
  if (mouthSmooth > 0.015) {
    player.setParameter("ParamMouthOpenY", clamp(mouthSmooth, 0, 1));
    const targetForm = clamp(props.mouthForm ?? 0, -0.3, 0.5);
    mouthFormSmooth += (targetForm - mouthFormSmooth) * 0.28;
    const baseForm = player.getParameter("ParamMouthForm");
    player.setParameter("ParamMouthForm", clamp(baseForm + mouthFormSmooth, -1, 1));
  } else {
    mouthFormSmooth *= 0.85;
  }

  player.renderFrame();
}

function hitAt(x: number, y: number): boolean {
  if (!player || !loadedModel || !lastView) return false;
  if (x < lastView.rectLeft || x > lastView.rectRight || y < lastView.rectTop || y > lastView.clipBottom) {
    return false;
  }
  const now = performance.now();
  if (now - lastHitMs < 18 && Math.abs(x - lastHitX) < 2 && Math.abs(y - lastHitY) < 2) {
    return lastHitVal;
  }
  lastHitMs = now;
  lastHitX = x;
  lastHitY = y;
  try {
    lastHitVal = player.hitTest(x, y) !== undefined;
  } catch {
    lastHitVal = false;
  }
  return lastHitVal;
}

function getHeadScreenPoint(): { x: number; y: number } | null {
  const pt = modelToScreen(metrics.headCenterX, metrics.topY);
  return pt ? { x: Math.round(pt.x), y: Math.round(pt.y) } : null;
}

function getDockAnchorY(): number | null {
  const pt = modelToScreen(metrics.headCenterX, metrics.dockAnchorY);
  return pt ? Math.round(pt.y) : null;
}

function capturePortrait(): string | null {
  if (!canvas.value) return null;
  try {
    player?.renderFrame();
    return cropTransparentCanvasToPngDataUrl(canvas.value);
  } catch {
    return null;
  }
}

function applyBehaviorTakeover(payload: BehaviorTakeoverCommandPayload): boolean {
  let applied = false;
  const candidate = payload.command?.resourceName || payload.command?.target || "";
  if (candidate && (payload.channel === "gesture" || payload.channel === "expression")) {
    applied = playAction(candidate);
  }
  emit("takeover-result", {
    dispatchId: payload.dispatchId,
    sessionId: payload.sessionId,
    renderer: payload.renderer,
    modelId: payload.modelId,
    channel: payload.channel,
    result: applied ? "applied" : "fallback_legacy",
    ...(applied && candidate ? { actualTarget: candidate } : {}),
    reason: applied ? "iki native motion/expression applied" : "iki fallback",
  });
  return applied;
}

watch(() => props.modelUrl, (url) => {
  if (url && url !== currentUrl) void loadModel(url);
});

watch(
  [() => props.emotion, () => props.mix, () => props.intensity, () => props.mood, () => props.gazeMode],
  () => syncExpressionAndLoop(),
  { deep: true },
);

watch(() => props.pokeNonce, (n, prev) => {
  if (!n || n === prev || !motion) return;
  const region = props.pokeRegion || "head";
  let triggered = false;
  if (region === "head") {
    triggered = triggerMotionGroup(["CatPat", "Kaixin", "Wink", "TapHead", "Pat"]);
  } else if (region === "cheek") {
    triggered = triggerMotionGroup(["Wink", "CatPat", "Kaixin", "TapCheek", "Blush"]);
  } else if (region === "hand") {
    triggered = triggerMotionGroup(["Wave", "Kaixin", "Wink", "TapHand"]);
  } else {
    triggered = triggerMotionGroup(["Kaixin", "Wink", "Wave", "Jingya", "TapBody"]);
  }
  if (!triggered) {
    const anyGroups = Object.keys(availableMotions());
    if (anyGroups.length) triggerMotionGroup([anyGroups[Math.floor(Math.random() * anyGroups.length)]]);
  }
});

watch(() => props.idleAct, (n, prev) => {
  if (!n || n === prev || !motion) return;
  const preferred = ["Wave", "Wink", "Yaotou", "CatPat", "Kaixin", "Shuijiao", "Tilt", "Nod", "Giggle", "Bounce"].filter(
    (g) => (loadedModel?.motions?.[g]?.length ?? 0) > 0,
  );
  const pool = preferred.length ? preferred : Object.keys(availableMotions());
  if (pool.length) {
    const picked = pool[Math.floor(Math.random() * pool.length)];
    triggerMotionGroup([picked]);
  }
});

function onContextLost(e: Event) {
  e.preventDefault();
  console.warn("[IkiStage] WebGL 上下文丢失，暂停渲染等待恢复");
}
function onContextRestored() {
  if (!canvas.value) return;
  try { player?.destroy(); } catch {  }
  player = new IkiPlayer(canvas.value);
  if (props.modelUrl) void loadModel(props.modelUrl);
}

onMounted(() => {
  if (!canvas.value) return;
  canvas.value.addEventListener("webglcontextlost", onContextLost);
  canvas.value.addEventListener("webglcontextrestored", onContextRestored);
  player = new IkiPlayer(canvas.value);
  if (props.modelUrl) void loadModel(props.modelUrl);
  raf = requestAnimationFrame(tick);
});

onBeforeUnmount(() => {
  if (canvas.value) {
    canvas.value.removeEventListener("webglcontextlost", onContextLost);
    canvas.value.removeEventListener("webglcontextrestored", onContextRestored);
  }
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  motion = null;
  loadedModel = null;
  try {
    player?.destroy();
  } catch {  }
  player = null;
});

defineExpose({
  hitAt,
  getHeadScreenPoint,
  getDockAnchorY,
  capturePortrait,
  playAction,
  applyBehaviorTakeover,
  switchModel: (url: string) => loadModel(url),
  getModelUrl: () => currentUrl,
  listParts: async () => (loadedModel?.parts ?? []).map((p) => ({ id: p.id, name: p.id })),
  listMotions: () => Object.keys(loadedModel?.motions ?? {}),
  listExpressions: () => (loadedModel?.expressions ?? []).map((e) => e.id),
});
</script>

<style scoped>
.iki-stage {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  display: block;
  pointer-events: none;
  z-index: 2;
  transition: transform 0.36s cubic-bezier(0.22, 1, 0.36, 1);
}
.iki-stage.perching {
  transform: translateY(-6px) rotate(-3.5deg);
}
</style>
