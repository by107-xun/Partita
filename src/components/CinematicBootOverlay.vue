<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import gsap from "gsap";
import { BRAIN_PORT } from "../../shared/protocol";

export type BootStyle = "astrolabe" | "cyber" | "celestial";

const props = withDefaults(defineProps<{
  variant?: "console" | "launcher" | "pet";
  stylePreset?: BootStyle;
  gestureEnabled?: boolean;
  subtitle?: string;
}>(), {
  variant: "console",
  stylePreset: "astrolabe",
  gestureEnabled: false,
  subtitle: "正在启动",
});

const emit = defineEmits<{ (e: "done"): void }>();

const rootRef = ref<HTMLElement | null>(null);
const glCanvasRef = ref<HTMLCanvasElement | null>(null);
const ringOuterRef = ref<SVGGElement | null>(null);
const ringMidRef = ref<SVGGElement | null>(null);
const ringInnerRef = ref<SVGGElement | null>(null);
const starCoreRef = ref<SVGGElement | null>(null);
const titleRef = ref<HTMLElement | null>(null);
const subRef = ref<HTMLElement | null>(null);
const flareRef = ref<HTMLElement | null>(null);

const turboActive = ref(false);
const gestureBadge = ref("");
const skipping = ref(false);

let rafId = 0;
let glCtx: WebGL2RenderingContext | null = null;
let tl: gsap.core.Timeline | null = null;
let sse: EventSource | null = null;
let startedBootCam = false;
let finished = false;
let hardFailsafeTimer = 0;
let skipFailsafeTimer = 0;
let shaderState = { progress: 0, flare: 0, iris: 0, turbo: 0 };

const BRAIN_HTTP = `http://127.0.0.1:${BRAIN_PORT}`;

const PALETTE: Record<BootStyle, { primary: [number, number, number]; secondary: [number, number, number]; accentHex: string; secondaryHex: string }> = {
  astrolabe: { primary: [0.85, 0.66, 0.42], secondary: [0.39, 0.72, 0.65], accentHex: "#D9A86C", secondaryHex: "#63B8A6" },
  cyber:     { primary: [0.35, 0.85, 0.96], secondary: [0.85, 0.66, 0.42], accentHex: "#5AD8F5", secondaryHex: "#D9A86C" },
  celestial: { primary: [0.56, 0.86, 0.80], secondary: [0.86, 0.62, 0.74], accentHex: "#8EDBCC", secondaryHex: "#DB9EBC" },
};

const VERT_SRC = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform vec2 uRes;
uniform float uTime;
uniform float uProgress;
uniform float uFlare;
uniform float uIris;
uniform float uTurbo;
uniform vec3 uColA;
uniform vec3 uColB;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec2 uv = (vUv - 0.5) * vec2(uRes.x / max(1.0, uRes.y), 1.0);
  float r = length(uv);
  float ang = atan(uv.y, uv.x);

  // 1. 深黑曜石空间底色
  vec3 col = vec3(0.032, 0.036, 0.052);

  // 2. 变形宽银幕横向光缝（Anamorphic Flare）
  float seamY = exp(-abs(uv.y) * mix(95.0, 26.0, uFlare));
  float seamX = exp(-abs(uv.x) * mix(1.4, 0.55, uFlare));
  float anamorphic = seamY * seamX * uFlare * (1.25 + uTurbo * 0.6);
  col += uColA * anamorphic * 1.15;
  col += uColB * seamY * exp(-abs(uv.x) * 0.9) * uFlare * 0.35;

  // 3. 体积丁达尔星芒射线（Volumetric God-Rays）
  float rays = 0.0;
  rays += pow(max(0.0, cos(ang * 8.0 - uTime * 0.45)), 8.0) * 0.42;
  rays += pow(max(0.0, cos(ang * 12.0 + uTime * 0.32)), 12.0) * 0.28;
  rays += pow(max(0.0, cos(ang * 4.0)), 18.0) * 0.55;
  float radialFalloff = exp(-r * (2.6 - uTurbo * 0.5)) * smoothstep(0.02, 0.22, uProgress);
  col += mix(uColA, uColB, 0.35 + 0.35 * sin(ang * 2.0 + uTime)) * rays * radialFalloff * (0.9 + uTurbo * 0.45);

  // 4. 中心星核辉光 + 精准扩散能量波环
  float coreGlow = exp(-r * 6.8) * smoothstep(0.0, 0.35, uProgress) * 0.95;
  col += mix(vec3(1.0, 0.97, 0.90), uColA, 0.55) * coreGlow;

  float shockR = uProgress * 0.85;
  float shockRing = exp(-abs(r - shockR) * 48.0) * (1.0 - smoothstep(0.45, 1.0, uProgress));
  col += mix(uColA, uColB, 0.5) * shockRing * 0.9;

  // 5. 微妙浮游星尘粒子
  vec2 grid = uv * 18.0;
  vec2 id = floor(grid);
  vec2 gv = fract(grid) - 0.5;
  float n = hash21(id);
  vec2 offset = vec2(sin(uTime * 1.2 + n * 6.28), cos(uTime * 0.9 + n * 12.56)) * 0.28;
  float pt = smoothstep(0.08, 0.01, length(gv - offset)) * step(0.84, n);
  col += mix(uColA, vec3(1.0), 0.4) * pt * smoothstep(0.1, 0.4, uProgress) * exp(-r * 1.5);

  // 6. 轻微胶片颗粒消除渐变色带
  float grain = (hash21(vUv * uRes + fract(uTime)) - 0.5) * 0.022;
  col += grain;

  // 7. 虹膜光圈掀幕（uIris: 0 -> 1 中心向外透明化揭开真实界面）
  float alpha = 1.0;
  if (uIris > 0.001) {
    float holeR = uIris * 1.35;
    float edgeGlow = exp(-abs(r - holeR) * 28.0) * (1.0 - uIris);
    col += uColA * edgeGlow * 1.6;
    alpha = smoothstep(holeR - 0.06, holeR + 0.05, r) * (1.0 - smoothstep(0.75, 1.0, uIris));
  }

  fragColor = vec4(col, clamp(alpha, 0.0, 1.0));
}`;

function syncCanvasSize(canvas: HTMLCanvasElement): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  const w = Math.max(2, Math.floor((canvas.clientWidth || window.innerWidth || 340) * dpr));
  const h = Math.max(2, Math.floor((canvas.clientHeight || window.innerHeight || 580) * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
}

function initWebGL(): void {
  try {
    const canvas = glCanvasRef.value;
    if (!canvas) return;
    syncCanvasSize(canvas);
    const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, powerPreference: "low-power" });
    if (!gl) return;
    glCtx = gl;

    const compile = (type: number, src: string) => {
      const s = gl.createShader(type);
      if (!s) return null;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        gl.deleteShader(s);
        return null;
      }
      return s;
    };
    const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    const prog = gl.createProgram();
    if (!vs || !fs || !prog) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      glCtx = null;
      return;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      glCtx = null;
      return;
    }
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "aPos");
    if (loc < 0) { glCtx = null; return; }
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const uRes = gl.getUniformLocation(prog, "uRes");
    const uTime = gl.getUniformLocation(prog, "uTime");
    const uProgress = gl.getUniformLocation(prog, "uProgress");
    const uFlare = gl.getUniformLocation(prog, "uFlare");
    const uIris = gl.getUniformLocation(prog, "uIris");
    const uTurbo = gl.getUniformLocation(prog, "uTurbo");
    const uColA = gl.getUniformLocation(prog, "uColA");
    const uColB = gl.getUniformLocation(prog, "uColB");

    const pal = PALETTE[props.stylePreset] || PALETTE.astrolabe;
    const startT = performance.now();
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    const render = (now: number) => {
      if (finished || !glCtx) return;
      rafId = requestAnimationFrame(render);
      syncCanvasSize(canvas);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform1f(uTime, (now - startT) * 0.001);
      gl.uniform1f(uProgress, shaderState.progress);
      gl.uniform1f(uFlare, shaderState.flare);
      gl.uniform1f(uIris, shaderState.iris);
      gl.uniform1f(uTurbo, shaderState.turbo);
      gl.uniform3fv(uColA, pal.primary);
      gl.uniform3fv(uColB, pal.secondary);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    };
    rafId = requestAnimationFrame(render);
  } catch {
    glCtx = null;
  }
}

function cleanup(): void {
  if (finished) return;
  finished = true;
  if (hardFailsafeTimer) { window.clearTimeout(hardFailsafeTimer); hardFailsafeTimer = 0; }
  if (skipFailsafeTimer) { window.clearTimeout(skipFailsafeTimer); skipFailsafeTimer = 0; }
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
  if (tl) { tl.kill(); tl = null; }
  if (sse) { sse.close(); sse = null; }
  if (glCtx) {
    try { glCtx.getExtension("WEBGL_lose_context")?.loseContext(); } catch {  }
    glCtx = null;
  }
  if (startedBootCam) {
    startedBootCam = false;
    fetch(`${BRAIN_HTTP}/api/air-gesture/status`).then((r) => r.json()).then((st) => {
      if (st?.mode === "boot") {
        void fetch(`${BRAIN_HTTP}/api/air-gesture/stop`, { method: "POST" }).catch(() => {});
      }
    }).catch(() => {});
  }
  window.removeEventListener("keydown", onKeyDown);
}

function finishBoot(): void {
  cleanup();
  emit("done");
}

function triggerSkip(dir: "left" | "right" = "right"): void {
  if (skipping.value || finished) return;
  skipping.value = true;
  gestureBadge.value = dir === "left" ? "← 挥手跳过" : "挥手跳过 →";
  if (tl) tl.pause();
  const sign = dir === "left" ? -1 : 1;
  skipFailsafeTimer = window.setTimeout(finishBoot, 420);
  try {
    const skipTl = gsap.timeline({ onComplete: finishBoot });
    skipTl.to(shaderState, { iris: 1, flare: 1.4, turbo: 1, duration: 0.24, ease: "power3.in" }, 0);
    if (flareRef.value) {
      skipTl.to(flareRef.value, { x: sign * 380, scaleX: 3.4, opacity: 0, duration: 0.24, ease: "power3.in" }, 0);
    }
    if (rootRef.value) {
      skipTl.to(rootRef.value, { opacity: 0, duration: 0.24, ease: "power2.in" }, 0.04);
    }
  } catch {
    finishBoot();
  }
}

function setTurbo(on: boolean): void {
  if (finished || skipping.value) return;
  turboActive.value = on;
  gestureBadge.value = on ? "捏合快进 3.5×" : "";
  if (tl) gsap.to(tl, { timeScale: on ? 3.5 : 1.0, duration: 0.16, ease: "power2.out" });
  gsap.to(shaderState, { turbo: on ? 1 : 0, duration: 0.16 });
}

function onKeyDown(e: KeyboardEvent): void {
  if (e.key === "Escape" || e.key === " " || e.key === "Enter") {
    e.preventDefault();
    triggerSkip("right");
  }
}

function connectBootGestures(): void {
  if (!props.gestureEnabled || props.variant === "pet") return;
  fetch(`${BRAIN_HTTP}/api/air-gesture/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "boot", maxSec: 4.5, preview: false }),
  }).then(() => { startedBootCam = true; }).catch(() => {});

  try {
    const es = new EventSource(`${BRAIN_HTTP}/api/air-gesture/stream`);
    sse = es;
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.event === "boot_wave_skip" || msg.event === "swipe") {
          triggerSkip(msg.dir === "left" ? "left" : "right");
        } else if (msg.event === "boot_pinch") {
          setTurbo(Boolean(msg.active));
        }
      } catch {  }
    };
  } catch {  }
}

onMounted(() => {
  try { document.getElementById("preBootCur")?.remove(); } catch {  }
  window.addEventListener("keydown", onKeyDown);
  const durScale = props.variant === "pet" ? 0.72 : 1.0;
  hardFailsafeTimer = window.setTimeout(finishBoot, Math.round(3200 * durScale));
  initWebGL();
  connectBootGestures();

  try {
    const master = gsap.timeline({ onComplete: finishBoot });
    tl = master;

  master.to(shaderState, { flare: 1, progress: 0.25, duration: 0.42 * durScale, ease: "power3.out" }, 0);
  if (flareRef.value) {
    master.fromTo(flareRef.value, { scaleX: 0.02, opacity: 0 }, { scaleX: 1, opacity: 1, duration: 0.40 * durScale, ease: "expo.out" }, 0);
  }

  master.to(shaderState, { progress: 0.85, flare: 0.45, duration: 0.92 * durScale, ease: "power2.inOut" }, 0.32 * durScale);
  if (ringOuterRef.value) {
    master.fromTo(ringOuterRef.value, { scale: 0.62, opacity: 0, rotation: -38, transformOrigin: "50% 50%" }, { scale: 1, opacity: 0.92, rotation: 0, duration: 0.86 * durScale, ease: "expo.out" }, 0.28 * durScale);
  }
  if (ringMidRef.value) {
    master.fromTo(ringMidRef.value, { scale: 1.24, opacity: 0, rotation: 54, transformOrigin: "50% 50%" }, { scale: 1, opacity: 0.78, rotation: 0, duration: 0.88 * durScale, ease: "expo.out" }, 0.34 * durScale);
  }
  if (ringInnerRef.value) {
    master.fromTo(ringInnerRef.value, { scale: 0.4, opacity: 0, rotation: -90, transformOrigin: "50% 50%" }, { scale: 1, opacity: 0.95, rotation: 0, duration: 0.74 * durScale, ease: "back.out(1.4)" }, 0.42 * durScale);
  }
  if (starCoreRef.value) {
    master.fromTo(starCoreRef.value, { scale: 0.2, opacity: 0, transformOrigin: "50% 50%" }, { scale: 1, opacity: 1, duration: 0.62 * durScale, ease: "back.out(1.9)" }, 0.46 * durScale);
  }
  if (titleRef.value) {
    master.fromTo(titleRef.value, { opacity: 0, y: 12, letterSpacing: "0.62em", textIndent: "0.62em" }, { opacity: 1, y: 0, letterSpacing: "0.34em", textIndent: "0.34em", duration: 0.68 * durScale, ease: "power3.out" }, 0.56 * durScale);
  }
  if (subRef.value) {
    master.fromTo(subRef.value, { opacity: 0, y: 8 }, { opacity: 0.74, y: 0, duration: 0.50 * durScale, ease: "power2.out" }, 0.76 * durScale);
  }

  master.to(shaderState, { progress: 1, iris: 1, flare: 0.1, duration: 0.68 * durScale, ease: "power3.inOut" }, 1.48 * durScale);
  if (ringOuterRef.value) {
    master.to([ringOuterRef.value, ringMidRef.value, ringInnerRef.value, starCoreRef.value], { scale: 1.32, opacity: 0, duration: 0.52 * durScale, ease: "power2.in" }, 1.50 * durScale);
  }
  if (titleRef.value && subRef.value) {
    master.to([titleRef.value, subRef.value], { opacity: 0, y: -10, duration: 0.40 * durScale, ease: "power2.in" }, 1.50 * durScale);
  }
    if (rootRef.value) {
      master.to(rootRef.value, { opacity: 0, duration: 0.34 * durScale, ease: "power2.out" }, 1.82 * durScale);
    }
  } catch {
    finishBoot();
  }
});

onBeforeUnmount(cleanup);

const accentColor = (PALETTE[props.stylePreset] || PALETTE.astrolabe).accentHex;
const secondaryColor = (PALETTE[props.stylePreset] || PALETTE.astrolabe).secondaryHex;
const ticks = Array.from({ length: 72 }, (_, i) => i * 5);
</script>

<template>
  <div
    ref="rootRef"
    class="cboot-root"
    :class="[`v-${variant}`, `s-${stylePreset}`, { turbo: turboActive }]"
    :style="{ '--cb-accent': accentColor, '--cb-sec': secondaryColor }"
    @click="triggerSkip('right')"
  >
    <canvas ref="glCanvasRef" class="cboot-gl" />
    <div ref="flareRef" class="cboot-flare" />

    <div class="cboot-center">
      <svg class="cboot-astrolabe" viewBox="0 0 360 360" fill="none" aria-hidden="true">
        <defs>
          <radialGradient id="cbStarGrad" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stop-color="#FFF9EC" />
            <stop offset="55%" :stop-color="accentColor" />
            <stop offset="100%" :stop-color="secondaryColor" stop-opacity="0.15" />
          </radialGradient>
        </defs>

        <g ref="ringOuterRef">
          <circle cx="180" cy="180" r="152" :stroke="accentColor" stroke-opacity="0.34" stroke-width="0.9" />
          <circle cx="180" cy="180" r="144" :stroke="accentColor" stroke-opacity="0.22" stroke-width="0.6" stroke-dasharray="3 6" />
          <line
            v-for="deg in ticks"
            :key="deg"
            x1="180"
            :y1="deg % 30 === 0 ? 22 : 27"
            x2="180"
            y2="34"
            :stroke="deg % 90 === 0 ? secondaryColor : accentColor"
            :stroke-opacity="deg % 30 === 0 ? 0.78 : 0.30"
            :stroke-width="deg % 30 === 0 ? 1.3 : 0.7"
            :transform="`rotate(${deg} 180 180)`"
          />
          <circle cx="180" cy="28" r="3" :fill="accentColor" />
          <circle cx="332" cy="180" r="2.4" :fill="secondaryColor" />
          <circle cx="28" cy="180" r="2.4" :fill="secondaryColor" />
        </g>

        <g ref="ringMidRef">
          <circle cx="180" cy="180" r="112" :stroke="secondaryColor" stroke-opacity="0.42" stroke-width="1.0" stroke-dasharray="72 28 18 28" />
          <circle cx="180" cy="180" r="96" :stroke="accentColor" stroke-opacity="0.28" stroke-width="0.7" />
          <circle cx="259" cy="101" r="3.5" :fill="accentColor" />
          <circle cx="101" cy="259" r="2.8" :fill="secondaryColor" />
        </g>

        <g ref="ringInnerRef">
          <circle cx="180" cy="180" r="64" :stroke="accentColor" stroke-opacity="0.62" stroke-width="1.2" />
          <polygon points="180,124 190,170 236,180 190,190 180,236 170,190 124,180 170,170" :stroke="accentColor" stroke-opacity="0.45" stroke-width="0.8" fill="none" />
        </g>

        <g ref="starCoreRef">
          <path d="M180 144 C183 168 192 177 216 180 C192 183 183 192 180 216 C177 192 168 183 144 180 C168 177 177 168 180 144 Z" fill="url(#cbStarGrad)" />
          <circle cx="180" cy="180" r="5" fill="#FFFDF6" />
        </g>
      </svg>

      <div v-if="variant !== 'pet'" class="cboot-typo">
        <div ref="titleRef" class="cboot-title">PARTITA</div>
        <div ref="subRef" class="cboot-sub">{{ subtitle }}</div>
      </div>
    </div>

    <div v-if="variant !== 'pet'" class="cboot-hud-bottom">
      <span v-if="gestureBadge" class="cboot-pill active">{{ gestureBadge }}</span>
      <span class="cboot-pill">点击或按空格跳过<template v-if="gestureEnabled"> · 挥手跳过 · 捏合加速</template></span>
    </div>
  </div>
</template>

<style scoped>
.cboot-root {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: grid;
  place-items: center;
  background: #08090d;
  overflow: hidden;
  user-select: none;
  cursor: pointer;
}
.cboot-root.v-pet {
  background: transparent;
  pointer-events: none;
  border-radius: 22px;
}
.cboot-gl {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}
.cboot-flare {
  position: absolute;
  left: 8%;
  right: 8%;
  top: 50%;
  height: 2px;
  transform: translateY(-50%);
  background: linear-gradient(90deg, transparent, var(--cb-sec), #fff7e2 50%, var(--cb-accent), transparent);
  box-shadow: 0 0 28px 4px var(--cb-accent), 0 0 70px 10px rgba(217, 168, 108, 0.28);
  pointer-events: none;
}
.cboot-center {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  pointer-events: none;
}
.cboot-astrolabe {
  width: min(320px, 64vw);
  height: min(320px, 64vw);
  filter: drop-shadow(0 0 24px rgba(217, 168, 108, 0.32));
}
.v-pet .cboot-astrolabe {
  width: min(240px, 86vw);
  height: min(240px, 86vw);
}
.cboot-typo {
  text-align: center;
}
.cboot-title {
  font-size: clamp(1.35rem, 2.8vw, 2.05rem);
  font-weight: 600;
  color: #f8f1e3;
  letter-spacing: 0.34em;
  text-indent: 0.34em;
  text-shadow: 0 0 24px rgba(217, 168, 108, 0.45);
}
.cboot-sub {
  margin-top: 6px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.72rem;
  letter-spacing: 0.22em;
  color: var(--cb-accent);
  opacity: 0.72;
}
.cboot-hud-bottom {
  position: absolute;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 3;
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  pointer-events: none;
}
.cboot-pill {
  padding: 5px 12px;
  border-radius: 999px;
  font-size: 0.74rem;
  letter-spacing: 0.06em;
  color: rgba(244, 238, 226, 0.72);
  background: rgba(14, 16, 22, 0.65);
  border: 1px solid rgba(217, 168, 108, 0.24);
}
.cboot-pill.active {
  color: #fff6df;
  border-color: var(--cb-accent);
  background: rgba(217, 168, 108, 0.22);
}
</style>
