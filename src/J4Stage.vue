<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { computeStageFraming } from "./embodiment/stageFraming";
import { easeBust, stageClipHeight, wantsBust } from "./embodiment/stageViewport";
import { cropTransparentCanvasToPngDataUrl } from "./utils/canvasPortrait";
import { createStage, loadArt, fallback } from "./j4/renderer.js";

const props = defineProps<{
  target: HTMLElement | null;
  bust?: boolean;
  cropH?: number;
  fullH?: number;
  frameCfg?: { zoom?: number; offsetX?: number; offsetY?: number };
  listening?: boolean;
  recording?: boolean;
  thinking?: boolean;
  speaking?: boolean;
  mouth?: number;
  mouthForm?: number;
  speechCadence?: number;
  muted?: boolean;
  interruption?: number;
  working?: boolean;
  emotion?: string;
  pokeNonce?: number;
  idleAct?: number;
  typingBeat?: number;
  lowPower?: boolean;
  perching?: boolean;
  preview?: boolean;
}>();

const canvas = ref<HTMLCanvasElement | null>(null);
const failed = ref(false);
const painted = ref(false);
const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
let stage: ReturnType<typeof createStage> | undefined;
let raf = 0, last = 0, bust = 0, anchorY = 0, serial = 0, disposed = false;
let blending = false;
let poke = false, idleAct = false, typing = false, interrupted = false;
let lastTyping = -Infinity;
watch(() => props.pokeNonce, () => { poke = true; });
watch(() => props.idleAct, () => { idleAct = true; });
watch(() => props.interruption, () => { interrupted = true; });
watch(() => props.typingBeat, () => {
  const now = performance.now();
  if (now - lastTyping > 12000) { typing = true; lastTyping = now; }
});

function frame(now: number) {
  if (disposed) return;
  raf = requestAnimationFrame(frame);
  const el = canvas.value;
  const target = props.target;
  if (!el || !target || document.hidden) {
    if (el) el.style.visibility = "hidden";
    last = 0;
    return;
  }
  const talking = !!props.speaking || (props.mouth ?? 0) > .045;
  const fps = props.lowPower && !blending && !talking && !props.recording && !props.listening ? 8 : 30;
  if (last && now - last < 1000 / fps - 1) return;
  // A slow dual-pass frame must not skip the handover on the next draw.
  const dt = last ? Math.min(blending ? .05 : .16, (now - last) / 1000) : 0;
  last = now;
  const rect = target.getBoundingClientRect();
  const w = rect.width, h = rect.height;
  if (w < 2 || h < 2 || rect.bottom < 0 || rect.top >= window.innerHeight) {
    el.style.visibility = "hidden";
    return;
  }
  const want = wantsBust(props.bust, w);
  bust = reduced.matches ? Number(want) : easeBust(bust, want);
  if (Math.abs(bust - Number(want)) < .002) bust = Number(want);
  const clip = stageClipHeight(h, props.cropH, bust);
  Object.assign(el.style, {
    visibility: "visible", left: rect.left + "px", top: rect.top + "px",
    width: w + "px", height: h + "px", clipPath: "inset(0 0 " + (h - clip) + "px 0 round 16px)",
  });
  if (!stage || failed.value) return;
  // J4 drawing coordinates with the head at (8,0) and the soles near -1315.
  const view = computeStageFraming({
    frameW: w, frameH: h, referenceH: props.fullH ?? h, charW: 555, charH: 1520,
    headY: 1190, headW: 310, bust, zoom: props.frameCfg?.zoom,
  });
  const units = view.visibleHeight / h;
  const x = 8 - (props.frameCfg?.offsetX ?? 0) * w * units;
  const y = -1315 + view.eyeY + (props.frameCfg?.offsetY ?? 0) * h * units;
  anchorY = rect.top + h / 2 + y / units;
  const dpr = Math.min(2, Math.max(1.35, window.devicePixelRatio), 1450 / Math.max(w, h));
  try {
    stage.view(w, h, dpr, x, y, units);
    const test = props.preview && props.speaking;
    const result = stage.render(dt, {
      speaking: !!props.speaking, recording: !!props.recording, listening: !!props.listening,
      thinking: !!props.thinking, working: !!props.working, muted: !!props.muted,
      emotion: props.emotion ?? "neutral", simplify: reduced.matches || !!props.lowPower || want,
      mouth: test ? .59 * Math.sin(now * .012) ** 2 : props.mouth ?? 0,
      form: test ? .17 * Math.cos(now * .01) : props.mouthForm ?? 0,
      cadence: props.speechCadence ?? 0, poke, typing, idleAct, interrupted,
    });
    blending = result.blending;
    painted.value = true;
    poke = typing = idleAct = interrupted = false;
    if (el.dataset.phase !== result.phase) el.dataset.phase = result.phase;
    if (el.dataset.gesture !== result.gesture) el.dataset.gesture = result.gesture;
  } catch (error) { useStill(error); }
}

function useStill(error: unknown) {
  console.warn("[J4] 暂时显示原立绘", error);
  failed.value = true;
  painted.value = false;
  stage?.dispose();
  stage = undefined;
}
async function load() {
  const ticket = ++serial;
  try {
    const art = await loadArt();
    if (disposed || ticket !== serial || !canvas.value) return;
    stage = createStage(canvas.value, art);
    failed.value = false;
  } catch (error) {
    if (!disposed && ticket === serial) useStill(error);
  }
}
function lost(e: Event) {
  e.preventDefault();
  failed.value = true;
  painted.value = false;
}
function restored() {
  stage?.dispose(false);
  stage = undefined;
  void load();
}
onMounted(() => {
  canvas.value?.addEventListener("webglcontextlost", lost);
  canvas.value?.addEventListener("webglcontextrestored", restored);
  raf = requestAnimationFrame(frame);
  void load();
});
onBeforeUnmount(() => {
  disposed = true;
  cancelAnimationFrame(raf);
  canvas.value?.removeEventListener("webglcontextlost", lost);
  canvas.value?.removeEventListener("webglcontextrestored", restored);
  stage?.dispose();
  stage = undefined;
});

// Only sample alpha at the pointer, never read the whole card on every frame.
const probe = document.createElement("canvas");
probe.width = probe.height = 1;
const ctx = probe.getContext("2d", { willReadFrequently: true });
function hitAt(x: number, y: number) {
  const el = canvas.value;
  if (!el || !props.target || el.style.visibility === "hidden") return false;
  const r = el.getBoundingClientRect();
  if (x < r.left || y < r.top || x >= r.right || y >= r.top + stageClipHeight(r.height, props.cropH, bust)) return false;
  if (!stage || !ctx || failed.value) return true;
  ctx.clearRect(0, 0, 1, 1);
  ctx.drawImage(el, (x-r.left)*el.width/r.width, (y-r.top)*el.height/r.height, 1, 1, 0, 0, 1, 1);
  return ctx.getImageData(0,0,1,1).data[3] > 18;
}
defineExpose({
  hitAt,
  getDockAnchorY: () => anchorY || null,
  capturePortrait: () => stage && !failed.value ? cropTransparentCanvasToPngDataUrl(canvas.value) : null,
  playAction: (name: string) => stage?.playAction(name) ?? false,
});
</script>

<template>
  <canvas ref="canvas" class="j4-stage" :class="{ perched: perching, preview, still: !painted }"
          :style="{ backgroundImage: !painted ? 'url(' + fallback + ')' : undefined }" aria-label="by107 · 冬装 J4" />
</template>

<style scoped>
.j4-stage { position: fixed; z-index: 2; pointer-events: none; display: block; transition: transform .35s ease; }
.preview { z-index: 40; }
.perched { transform: translateY(-6px) rotate(-2deg); }
.still { background-size: contain; background-position: center; background-repeat: no-repeat; }
</style>
