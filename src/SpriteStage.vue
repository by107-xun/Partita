<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from "vue";
import { HEADROOM_PX, bottomReservePx } from "./embodiment/stageFraming";
import type { BehaviorTakeoverCommandPayload, BehaviorTakeoverResultPayload } from "../shared/behavior/RealTakeover";
import { selectSpriteState } from "./embodiment/SpriteStateTakeover";
import { touchVisualProfile, type TouchRegion } from "./embodiment/touchRegion";
import { SPRITE_DAILY_ACTION_KEYS, SPRITE_STATE_KEYS } from "../shared/embodiment/SpriteStates";
import { BUILTIN_MOCHI_URL } from "./avatars";
import MochiMascot from "./components/MochiMascot.vue";
import { DragPendulum } from "./embodiment/dragPendulum";

type SpriteSheetSpec = {
  file: string;
  frames: number;
  fps?: number;
  cols?: number;
};
type SpriteAssetEntry = string | string[] | SpriteSheetSpec;

const props = withDefaults(
  defineProps<{
    modelUrl: string;
    target: HTMLElement | null;
    bust: boolean;
    emotion: string;
    mix?: Record<string, number>;
    thinking: boolean;
    speaking: boolean;
    mouth?: number;
    speechCadence?: number;
    listening: boolean;
    working: boolean;
    waiting?: boolean;
    outcomeNonce?: number;
    outcomeOk?: boolean;
    thoughtBubble?: boolean;
    dragging?: boolean;
    falling?: boolean;
    energy?: number;
    pokeNonce?: number;
    pokeRegion?: TouchRegion;
    rubbing?: boolean;
    perching?: boolean;
    cursor?: { x: number; y: number } | null;
    typingBeat?: number;
    walking?: boolean;
    walkDir?: -1 | 0 | 1;
    autoFlip?: boolean;
    fxOn?: boolean;
    manualState?: string;
    takeover?: BehaviorTakeoverCommandPayload;
    frameCfg?: { zoom?: number; offsetX?: number; offsetY?: number } | null;
  }>(),
  {
    mouth: 0,
    speechCadence: 0,
    pokeRegion: "head",
    autoFlip: true,
    fxOn: true,
    manualState: "",
    walking: false,
    walkDir: 0,
    typingBeat: 0,
  },
);

const emit = defineEmits<{
  capabilities: [report: { modelId: string; bodyKind: "sprite"; states: string[] }];
  takeoverResult: [result: BehaviorTakeoverResultPayload];
}>();

const isBuiltinMochi = computed(() => props.modelUrl === BUILTIN_MOCHI_URL);

const states = ref<Record<string, SpriteAssetEntry>>({});
const variants = ref<Record<string, SpriteAssetEntry[]>>({});
const customActions = ref<Record<string, { label: string; file: SpriteAssetEntry; triggers?: string[] }>>({});
const bustCrop = ref<{ zoom: number; x: number; y: number } | null>(null);
const variantPickByKey = ref<Record<string, number>>({});
const idleDailyKey = ref("");
let idleDailyTimer: ReturnType<typeof setInterval> | undefined;
const imgEl = ref<HTMLImageElement | null>(null);
const mochiWrapEl = ref<HTMLElement | null>(null);
const baseUrl = computed(() => props.modelUrl.slice(0, props.modelUrl.lastIndexOf("/") + 1));

function measureBustFromUrl(url: string, token: number) {
  if (!url || typeof Image === "undefined" || typeof document === "undefined") return;
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    if (token !== bustMeasureToken) return;
    try {
      const cw = 128;
      const ch = Math.max(32, Math.round((img.naturalHeight / Math.max(1, img.naturalWidth)) * cw));
      const canvas = document.createElement("canvas");
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, cw, ch);
      const data = ctx.getImageData(0, 0, cw, ch).data;
      let minX = cw, maxX = -1, minY = ch, maxY = -1;
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
          if (data[(y * cw + x) * 4 + 3] > 28) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX <= minX || maxY <= minY) return;
      const charH = maxY - minY;
      const headEnd = Math.min(ch - 1, Math.round(minY + charH * 0.34));
      let hMinX = cw, hMaxX = -1, sumX = 0, cnt = 0;
      for (let y = minY; y <= headEnd; y++) {
        for (let x = minX; x <= maxX; x++) {
          if (data[(y * cw + x) * 4 + 3] > 28) {
            if (x < hMinX) hMinX = x;
            if (x > hMaxX) hMaxX = x;
            sumX += x;
            cnt++;
          }
        }
      }
      const headCx = cnt > 0 ? (sumX / cnt) / cw : ((minX + maxX) * 0.5) / cw;
      const headWFrac = Math.max(0.22, (hMaxX - hMinX) / cw);
      const aspect = ch / cw;
      const isChibiLike = aspect <= 1.12 || ((hMaxX - hMinX) / Math.max(1, charH) >= 0.44);
      const headCy = (minY + charH * (isChibiLike ? 0.33 : 0.22)) / ch;
      const zoom = isChibiLike
        ? Math.max(1.42, Math.min(2.05, 0.94 / headWFrac))
        : Math.max(2.15, Math.min(2.75, 0.88 / Math.max(headWFrac, 0.34)));
      bustCrop.value = { zoom, x: Math.max(0.25, Math.min(0.75, headCx)), y: Math.max(0.12, Math.min(0.55, headCy)) };
    } catch {  }
  };
  img.src = url;
}
let bustMeasureToken = 0;

async function load() {
  bustMeasureToken++;
  const myToken = bustMeasureToken;
  states.value = {};
  variants.value = {};
  customActions.value = {};
  bustCrop.value = null;
  variantPickByKey.value = {};
  idleDailyKey.value = "";
  if (isBuiltinMochi.value) {
    const map: Record<string, string> = {};
    for (const k of SPRITE_STATE_KEYS) map[k] = k;
    states.value = map;
    emit("capabilities", { modelId: props.modelUrl, bodyKind: "sprite", states: [...SPRITE_STATE_KEYS] });
    return;
  }
  try {
    const j = await (await fetch(props.modelUrl)).json();
    if (j?.states?.default) {
      states.value = j.states;
      if (j.variants && typeof j.variants === "object") variants.value = j.variants;
      if (j.actions && typeof j.actions === "object") customActions.value = j.actions;
      if (j.bust && typeof j.bust === "object") {
        const bz = Number(j.bust.zoom);
        const bx = Number(j.bust.x);
        const by = Number(j.bust.y);
        if (Number.isFinite(bz) && bz > 0.5) {
          bustCrop.value = {
            zoom: bz,
            x: Number.isFinite(bx) ? bx : 0.5,
            y: Number.isFinite(by) ? by : 0.26,
          };
        }
      }
      if (!bustCrop.value) {
        const defEntry = j.states.default as SpriteAssetEntry;
        const defFile = typeof defEntry === "string" ? defEntry : Array.isArray(defEntry) ? defEntry[0] : "";
        if (defFile) measureBustFromUrl(baseUrl.value + encodeURIComponent(defFile), myToken);
      }
      const allKeys = [...new Set([...Object.keys(j.states), ...Object.keys(j.actions ?? {})])];
      emit("capabilities", { modelId: props.modelUrl, bodyKind: "sprite", states: allKeys });
    } else {
      console.warn("[差分形象] 清单里没有默认立绘：", props.modelUrl);
    }
  } catch (e) {
    console.warn("[差分形象] 清单加载失败：", props.modelUrl, e);
  }
}
watch(() => props.modelUrl, load, { immediate: true });

const dominantEmotion = computed(() => {
  if (props.mix) {
    const top = Object.entries(props.mix).filter(([k]) => k !== "neutral").sort((a, b) => b[1] - a[1])[0];
    if (top && top[1] >= 0.3) return top[0];
  }
  return props.emotion !== "neutral" ? props.emotion : "";
});

const petting = ref(false);
const squishPulse = ref(false);
const squishRegionClass = computed(() => (squishPulse.value ? touchVisualProfile(props.pokeRegion).cssClass : ""));
let pettingTimer: ReturnType<typeof setTimeout> | undefined;
let squishTimer: ReturnType<typeof setTimeout> | undefined;
watch(() => props.pokeNonce, (n) => {
  if (!n) return;
  petting.value = true;
  squishPulse.value = false;
  requestAnimationFrame(() => { squishPulse.value = true; });
  clearTimeout(pettingTimer);
  clearTimeout(squishTimer);
  pettingTimer = setTimeout(() => { petting.value = false; }, 1500);
  squishTimer = setTimeout(() => { squishPulse.value = false; }, 380);
});

const landingPulse = ref(false);
let landTimer: ReturnType<typeof setTimeout> | undefined;
const dragPendulum = new DragPendulum();
const dragTiltDeg = ref(0);
let dragRaf = 0;
let dragLastTs = 0;
let dragLastX: number | null = null;

function stopDragPendulumLoop() {
  if (dragRaf) {
    cancelAnimationFrame(dragRaf);
    dragRaf = 0;
  }
}

function sampleDragX(): number | null {
  if (typeof window !== "undefined" && Number.isFinite(window.screenX)) {
    return window.screenX;
  }
  return props.cursor ? props.cursor.x : null;
}

function startDragPendulumLoop() {
  if (dragRaf) return;
  dragLastTs = performance.now();
  dragLastX = sampleDragX();
  const tickPendulum = (now: number) => {
    const dt = Math.max(0.001, Math.min(0.05, (now - dragLastTs) / 1000));
    dragLastTs = now;
    let vx = 0;
    if (props.dragging) {
      const x = sampleDragX();
      if (x !== null && dragLastX !== null) {
        vx = (x - dragLastX) / dt;
      }
      dragLastX = x;
    } else {
      dragLastX = null;
    }
    dragTiltDeg.value = dragPendulum.step(dt, vx);
    if (props.dragging || !dragPendulum.isSettled()) {
      dragRaf = requestAnimationFrame(tickPendulum);
    } else {
      dragTiltDeg.value = 0;
      dragRaf = 0;
    }
  };
  dragRaf = requestAnimationFrame(tickPendulum);
}

watch(() => props.dragging, (now, prev) => {
  if (now) {
    startDragPendulumLoop();
  }
  if (prev && !now) {
    startDragPendulumLoop();
    landingPulse.value = true;
    clearTimeout(landTimer);
    landTimer = setTimeout(() => { landingPulse.value = false; }, 420);
  }
});

watch(() => props.falling, (now, prev) => {
  if (prev && !now) {
    landingPulse.value = true;
    clearTimeout(landTimer);
    landTimer = setTimeout(() => { landingPulse.value = false; }, 420);
  }
});

const tapping = ref(false);
const tapSide = ref<"" | "left" | "right">("");
const tapBump = ref(false);
let lastTapSwitchAt = 0;
let tapDecayTimer: ReturnType<typeof setTimeout> | undefined;
let tapLiftTimer: ReturnType<typeof setTimeout> | undefined;
let tapBumpTimer: ReturnType<typeof setTimeout> | undefined;
watch(() => props.typingBeat, (n) => {
  if (!n) return;
  const now = performance.now();
  const hasTapSprites = Boolean(states.value.tapleft || states.value.tapright);
  if (!isBuiltinMochi.value && !hasTapSprites) return;
  tapping.value = true;
  if (isBuiltinMochi.value) {
    tapSide.value = n % 2 === 1 ? "left" : "right";
    tapBump.value = true;
    clearTimeout(tapBumpTimer);
    tapBumpTimer = setTimeout(() => { tapBump.value = false; }, 85);
    clearTimeout(tapLiftTimer);
    tapLiftTimer = setTimeout(() => { tapSide.value = ""; }, 135);
  } else {
    if (now - lastTapSwitchAt >= 180) {
      lastTapSwitchAt = now;
      tapSide.value = tapSide.value === "left" ? "right" : "left";
    }
    tapBump.value = false;
    clearTimeout(tapLiftTimer);
    tapLiftTimer = setTimeout(() => { tapSide.value = ""; }, 260);
  }
  clearTimeout(tapDecayTimer);
  tapDecayTimer = setTimeout(() => {
    tapping.value = false;
    tapSide.value = "";
    tapBump.value = false;
  }, 800);
});

const outcome = ref<"" | "done" | "failed">("");
let outcomeTimer: ReturnType<typeof setTimeout> | undefined;
watch(() => props.outcomeNonce, (n) => {
  if (!n) return;
  outcome.value = props.outcomeOk === false ? "failed" : "done";
  clearTimeout(outcomeTimer);
  outcomeTimer = setTimeout(() => { outcome.value = ""; }, outcome.value === "failed" ? 3500 : 2200);
});

const sleepy = computed(() => props.energy != null && props.energy < 0.3);
const anyActive = computed(() =>
  props.working || !!props.waiting || !!outcome.value || !!props.thoughtBubble || props.thinking || props.speaking ||
  !!dominantEmotion.value || props.listening || !!props.dragging || petting.value || !!props.rubbing || tapping.value || !!props.walking);
const idleLife = ref(false);
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function idleLifePool(): string[] {
  const pool: string[] = [];
  if (states.value.idle) pool.push("idle");
  for (const k of SPRITE_DAILY_ACTION_KEYS) {
    if (states.value[k]) pool.push(k);
  }
  for (const k of Object.keys(customActions.value)) {
    if (customActions.value[k]?.file) pool.push(k);
  }
  return pool;
}

function pickNextIdleAction() {
  const pool = idleLifePool();
  if (!pool.length) { idleDailyKey.value = ""; return; }
  const choices = pool.length > 1 ? pool.filter((k) => k !== idleDailyKey.value) : pool;
  const chosen = choices[Math.floor(Math.random() * choices.length)] || pool[0];
  idleDailyKey.value = chosen;
  const extra = variants.value[chosen];
  if (extra?.length) {
    variantPickByKey.value = { ...variantPickByKey.value, [chosen]: Math.floor(Math.random() * (extra.length + 1)) };
  }
}

watch(anyActive, (active) => {
  clearTimeout(idleTimer);
  if (idleDailyTimer) { clearInterval(idleDailyTimer); idleDailyTimer = undefined; }
  if (active) {
    idleLife.value = false;
    idleDailyKey.value = "";
  } else {
    idleTimer = setTimeout(() => {
      idleLife.value = true;
      pickNextIdleAction();
      idleDailyTimer = setInterval(pickNextIdleAction, 45_000);
    }, 55_000);
  }
}, { immediate: true });

onUnmounted(() => {
  clearTimeout(pettingTimer);
  clearTimeout(squishTimer);
  clearTimeout(landTimer);
  clearTimeout(tapDecayTimer);
  clearTimeout(tapLiftTimer);
  clearTimeout(tapBumpTimer);
  clearTimeout(idleTimer);
  if (idleDailyTimer) { clearInterval(idleDailyTimer); idleDailyTimer = undefined; }
  clearTimeout(outcomeTimer);
  clearTimeout(fadeTimer);
  stopAnimLoop();
  stopDragPendulumLoop();
});

const mouthFlapOpen = computed(() => {
  if (!props.speaking) return false;
  if (props.mouth > 0.01) return props.mouth >= 0.1;
  return true;
});

const legacyStateKey = computed(() => {
  const has = (k: string) => !!states.value[k] || !!customActions.value[k]?.file;
  if (props.dragging && has("dragging")) return "dragging";
  if (props.rubbing && has("rubhead")) return "rubhead";
  if (petting.value && has("petting")) return "petting";
  if (tapping.value) {
    if (tapSide.value === "left" && has("tapleft")) return "tapleft";
    if (tapSide.value === "right" && has("tapright")) return "tapright";
    if (has("tapleft")) return "tapleft";
  }
  if (outcome.value && has(outcome.value)) return outcome.value;
  if (props.thoughtBubble && dominantEmotion.value && has(dominantEmotion.value)) return dominantEmotion.value;
  if (props.waiting && has("waiting")) return "waiting";
  if (props.working && has("working")) return "working";
  if (props.thinking && has("thinking")) return "thinking";
  if (mouthFlapOpen.value && has("speaking")) return "speaking";
  if (dominantEmotion.value && has(dominantEmotion.value)) return dominantEmotion.value;
  if (props.listening && has("listening")) return "listening";
  if (props.perching && has("sit")) return "sit";
  if (props.perching && has("peek")) return "peek";
  if (sleepy.value && has("nap")) return "nap";
  if (sleepy.value && has("sleepy")) return "sleepy";
  if (props.walking && has("walk")) return "walk";
  if (idleLife.value && idleDailyKey.value && has(idleDailyKey.value)) return idleDailyKey.value;
  if (idleLife.value && has("idle")) return "idle";
  return "default";
});

const heldStateKey = ref("default");
const stateSelection = computed(() => selectSpriteState({
  modelId: props.modelUrl,
  availableStates: [...new Set([...Object.keys(states.value), ...Object.keys(customActions.value)])],
  legacyState: legacyStateKey.value,
  heldState: heldStateKey.value,
  takeover: props.takeover,
}));
const stateKey = computed(() => {
  const manual = (props.manualState || "").trim();
  if (manual && (states.value[manual] || customActions.value[manual]?.file)) {
    return manual;
  }
  return stateSelection.value.state;
});
watch(stateKey, (k, prev) => {
  if (!k || k === prev) return;
  const extra = variants.value[k];
  if (extra?.length) {
    variantPickByKey.value = { ...variantPickByKey.value, [k]: Math.floor(Math.random() * (extra.length + 1)) };
  }
});
watch(stateSelection, (selection) => {
  if (selection.writer !== "none") heldStateKey.value = selection.state;
}, { immediate: true });

let lastTakeoverReceipt = "";
watch([() => props.takeover, states, stateSelection], () => {
  const takeover = props.takeover;
  if (!takeover || !Object.keys(states.value).length || takeover.dispatchId === lastTakeoverReceipt) return;
  lastTakeoverReceipt = takeover.dispatchId;
  emit("takeoverResult", {
    dispatchId: takeover.dispatchId,
    sessionId: takeover.sessionId,
    renderer: "sprite",
    modelId: props.modelUrl,
    channel: "sprite_state",
    result: stateSelection.value.result,
    actualTarget: stateKey.value,
    reason: stateSelection.value.reason,
  });
}, { immediate: true });

const animFrameIdx = ref(0);
let animTimer: ReturnType<typeof setInterval> | undefined;
function stopAnimLoop() {
  if (animTimer) { clearInterval(animTimer); animTimer = undefined; }
}
const currentAsset = computed<SpriteAssetEntry | undefined>(() => {
  const k = stateKey.value;
  const base = states.value[k] ?? customActions.value[k]?.file;
  if (!base) return undefined;
  const extra = variants.value[k];
  if (!extra?.length) return base;
  const pool = [base, ...extra];
  const idx = variantPickByKey.value[k] ?? 0;
  return pool[idx % pool.length] ?? base;
});
const isSheetAsset = computed(() => {
  const a = currentAsset.value;
  return !!a && typeof a === "object" && !Array.isArray(a) && typeof a.file === "string" && a.frames > 1;
});
const isAnimatedAsset = computed(() => {
  if (isBuiltinMochi.value) return false;
  const a = currentAsset.value;
  if (!a) return false;
  if (isSheetAsset.value || Array.isArray(a)) return true;
  return typeof a === "string" && /\.(?:webp|gif|apng)(?:\?|#|$)/i.test(a);
});
const bustImgStyle = computed((): Record<string, string> => {
  if (!props.bust) return {};
  const b = bustCrop.value ?? { zoom: 2.3, x: 0.5, y: 0.25 };
  return {
    width: `${(b.zoom * 100).toFixed(1)}%`,
    height: "auto",
    left: "50%",
    top: "50%",
    transform: `translate(${(-b.x * 100).toFixed(1)}%, ${(-b.y * 100).toFixed(1)}%)`,
  };
});
watch([currentAsset, isBuiltinMochi], ([asset, mochi]) => {
  stopAnimLoop();
  animFrameIdx.value = 0;
  if (mochi || !asset || typeof asset === "string") return;
  const total = Array.isArray(asset) ? asset.length : Math.max(1, asset.frames);
  const fps = Array.isArray(asset) ? 8 : Math.max(1, Math.min(30, asset.fps ?? 8));
  if (total <= 1) return;
  animTimer = setInterval(() => {
    animFrameIdx.value = (animFrameIdx.value + 1) % total;
  }, Math.round(1000 / fps));
}, { immediate: true });

function resolveFileUrl(f: string): string {
  return f ? baseUrl.value + encodeURIComponent(f) : "";
}
const imgUrl = computed(() => {
  if (isBuiltinMochi.value) return "";
  const a = currentAsset.value;
  if (!a) return "";
  if (typeof a === "string") return resolveFileUrl(a);
  if (Array.isArray(a)) return resolveFileUrl(a[animFrameIdx.value % a.length] || "");
  return "";
});

const sheetStyle = computed(() => {
  if (!isSheetAsset.value) return {};
  const spec = currentAsset.value as SpriteSheetSpec;
  const cols = Math.max(1, spec.cols ?? spec.frames);
  const rows = Math.max(1, Math.ceil(spec.frames / cols));
  const idx = animFrameIdx.value % spec.frames;
  const col = idx % cols;
  const row = Math.floor(idx / cols);
  const posX = cols > 1 ? (col / (cols - 1)) * 100 : 0;
  const posY = rows > 1 ? (row / (rows - 1)) * 100 : 0;
  return {
    backgroundImage: `url("${resolveFileUrl(spec.file)}")`,
    backgroundSize: `${cols * 100}% ${rows * 100}%`,
    backgroundPosition: `${posX}% ${posY}%`,
  };
});

const ghostUrl = ref("");
let fadeTimer: ReturnType<typeof setTimeout> | undefined;
watch(imgUrl, (next, prev) => {
  if (!prev || prev === next) return;
  const snappy = props.speaking || tapping.value || props.walking;
  if (snappy) {
    ghostUrl.value = "";
    return;
  }
  ghostUrl.value = prev;
  clearTimeout(fadeTimer);
  fadeTimer = setTimeout(() => { ghostUrl.value = ""; }, 190);
});

const stageEl = ref<HTMLElement | null>(null);
const isEmbedded = ref(false);
const targetRect = ref<{ left: number; top: number; width: number; height: number } | null>(null);
let ro: ResizeObserver | null = null;
let trackRaf = 0;
let trackUntil = 0;

function syncTargetRect() {
  const host = props.target;
  const el = stageEl.value;
  if (!host) {
    isEmbedded.value = false;
    targetRect.value = null;
    return;
  }
  const embedded = !!el && el.parentElement === host;
  isEmbedded.value = embedded;
  const r = host.getBoundingClientRect();
  if (r.width > 0 && r.height > 0) {
    targetRect.value = { left: r.left, top: r.top, width: r.width, height: r.height };
  }
}

function startTransitionTrack(ms = 450) {
  trackUntil = Math.max(trackUntil, performance.now() + ms);
  if (trackRaf) return;
  const step = () => {
    syncTargetRect();
    if (performance.now() < trackUntil) {
      trackRaf = requestAnimationFrame(step);
    } else {
      trackRaf = 0;
    }
  };
  trackRaf = requestAnimationFrame(step);
}

function bindTargetObserver(host: HTMLElement | null) {
  ro?.disconnect();
  ro = null;
  if (!host) {
    syncTargetRect();
    return;
  }
  syncTargetRect();
  ro = new ResizeObserver(() => { syncTargetRect(); });
  ro.observe(host);
  startTransitionTrack(420);
}

onMounted(() => {
  bindTargetObserver(props.target);
  window.addEventListener("resize", syncTargetRect);
});
watch(() => props.target, (t) => bindTargetObserver(t));
watch(() => props.bust, () => startTransitionTrack(460));
onUnmounted(() => {
  ro?.disconnect();
  ro = null;
  if (trackRaf) cancelAnimationFrame(trackRaf);
  window.removeEventListener("resize", syncTargetRect);
});

const boxH = computed(() => targetRect.value?.height || stageEl.value?.clientHeight || 480);

const stageStyle = computed((): Record<string, string> => {
  if (isEmbedded.value) {
    if (props.bust) return {};
    return {
      paddingTop: `${HEADROOM_PX}px`,
      paddingBottom: `${Math.round(bottomReservePx(boxH.value))}px`,
      paddingLeft: "8px",
      paddingRight: "8px",
    };
  }
  const tr = targetRect.value;
  if (!tr) {
    if (props.bust) return { inset: "4px" };
    return {
      top: `${HEADROOM_PX}px`,
      bottom: `${Math.round(bottomReservePx(boxH.value))}px`,
      left: "8px",
      right: "8px",
    };
  }
  if (props.bust) {
    return {
      left: `${tr.left}px`,
      top: `${tr.top}px`,
      width: `${tr.width}px`,
      height: `${tr.height}px`,
      right: "auto",
      bottom: "auto",
      padding: "0px",
    };
  }
  return {
    left: `${tr.left}px`,
    top: `${tr.top}px`,
    width: `${tr.width}px`,
    height: `${tr.height}px`,
    right: "auto",
    bottom: "auto",
    paddingTop: `${HEADROOM_PX}px`,
    paddingBottom: `${Math.round(bottomReservePx(tr.height))}px`,
    paddingLeft: "8px",
    paddingRight: "8px",
  };
});

const lookVec = computed(() => {
  if (!props.cursor || !stageEl.value) return { x: 0, y: 0 };
  const rect = stageEl.value.getBoundingClientRect();
  if (!rect.width || !rect.height) return { x: 0, y: 0 };
  const cx = rect.left + rect.width * 0.5;
  const cy = rect.top + rect.height * 0.45;
  const nx = Math.max(-1, Math.min(1, (props.cursor.x - cx) / Math.max(140, rect.width * 0.9)));
  const ny = Math.max(-1, Math.min(1, (props.cursor.y - cy) / Math.max(140, rect.height * 0.9)));
  return { x: nx, y: ny };
});

const facingDir = ref<1 | -1>(1);
watch([() => props.walkDir, () => props.autoFlip], ([wdir]) => {
  if (wdir === -1) { facingDir.value = -1; return; }
  if (wdir === 1) { facingDir.value = 1; return; }
  facingDir.value = 1;
});

const cameraStyle = computed(() => {
  if (props.bust) return {};
  const z = props.frameCfg?.zoom ?? 1;
  const dx = (props.frameCfg?.offsetX ?? 0) * 100;
  const dy = (props.frameCfg?.offsetY ?? 0) * 100;
  if (z === 1 && !dx && !dy) return {};
  return { transform: `translate(${dx}%, ${-dy}%) scale(${z})` };
});

const facingStyle = computed(() => {
  if (props.bust) return {};
  const leanDeg = props.autoFlip && !props.dragging ? lookVec.value.x * 1.15 : 0;
  const parallaxX = props.autoFlip && !props.dragging ? lookVec.value.x * 1.8 : 0;
  const sx = facingDir.value;
  return { transform: `translateX(${parallaxX.toFixed(1)}px) rotate(${leanDeg.toFixed(2)}deg) scaleX(${sx})` };
});

const physicsStyle = computed(() => {
  if (props.bust) return {};
  if (props.falling) {
    return {
      transformOrigin: "50% 85%",
      transition: "transform 80ms linear",
      transform: "scale(0.96, 1.05)",
    };
  }
  if (props.dragging || Math.abs(dragTiltDeg.value) > 0.05) {
    return {
      transformOrigin: "50% 16%",
      transition: "none",
      transform: `rotate(${dragTiltDeg.value.toFixed(2)}deg)`,
    };
  }
  const voiceAmp = isAnimatedAsset.value ? 0.35 : 1.0;
  const voiceLift = props.speaking ? Math.min(1, Math.max(props.mouth * 0.85, props.speechCadence ?? 0)) * voiceAmp : 0;
  const bounce = tapBump.value && !isAnimatedAsset.value;
  const ty = -(voiceLift * 4.5) + (bounce ? 3.5 : 0);
  const sy = 1 + voiceLift * 0.02 - (bounce ? 0.032 : 0);
  const sx = 1 - voiceLift * 0.01 + (bounce ? 0.026 : 0);
  if (Math.abs(ty) < 0.05 && Math.abs(sy - 1) < 0.002) return {};
  return { transform: `translateY(${ty.toFixed(2)}px) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})` };
});

const showCustomFxZzz = computed(() => !isBuiltinMochi.value && !isAnimatedAsset.value && props.fxOn && !props.bust && stateKey.value === "sleepy");
const showCustomFxSpark = computed(() => !isBuiltinMochi.value && !isAnimatedAsset.value && props.fxOn && !props.bust && (petting.value || outcome.value === "done"));
const showCustomFxTap = computed(() => !isBuiltinMochi.value && !isAnimatedAsset.value && props.fxOn && !props.bust && tapBump.value);

function hitAt(cssX: number, cssY: number): boolean {
  if (props.bust) {
    const el = stageEl.value;
    if (!el) return false;
    const box = el.getBoundingClientRect();
    const cx = box.left + box.width * 0.5;
    const cy = box.top + box.height * 0.5;
    const r = Math.max(box.width, box.height) * 0.52;
    return Math.hypot(cssX - cx, cssY - cy) <= r;
  }
  if (isBuiltinMochi.value) {
    const el = mochiWrapEl.value;
    if (!el) return false;
    const box = el.getBoundingClientRect();
    const padX = box.width * 0.14;
    const padY = box.height * 0.12;
    return cssX >= box.left + padX && cssX <= box.right - padX && cssY >= box.top + padY && cssY <= box.bottom - padY;
  }
  const el = imgEl.value;
  if (!el || !el.naturalWidth) return false;
  const box = el.getBoundingClientRect();
  const s = Math.min(box.width / el.naturalWidth, box.height / el.naturalHeight);
  const w = el.naturalWidth * s;
  const h = el.naturalHeight * s;
  const x0 = box.left + (box.width - w) / 2;
  const y0 = box.top + box.height - h;
  return cssX >= x0 && cssX <= x0 + w && cssY >= y0 && cssY <= y0 + h;
}

function getDockAnchorY(): number | null {
  if (props.bust) return null;
  if (isBuiltinMochi.value) {
    const el = mochiWrapEl.value;
    if (!el) return null;
    const box = el.getBoundingClientRect();
    if (box.height <= 0) return null;
    return box.top + box.height * 0.56;
  }
  const el = imgEl.value;
  if (!el || !el.naturalWidth || !el.naturalHeight) return null;
  const box = el.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return null;
  const s = Math.min(box.width / el.naturalWidth, box.height / el.naturalHeight);
  const h = el.naturalHeight * s;
  const y0 = box.top + box.height - h;
  const aspect = el.naturalWidth / el.naturalHeight;
  const fallbackHeadY = aspect <= 1.12 ? 0.46 : 0.24;
  const headY = bustCrop.value ? bustCrop.value.y : fallbackHeadY;
  const chestShift = aspect <= 1.12 ? 0.10 : 0.09;
  const anchorFrac = Math.min(0.72, Math.max(0.26, headY + chestShift));
  return y0 + h * anchorFrac;
}
defineExpose({ hitAt, getDockAnchorY });
</script>

<template>
  <div
    ref="stageEl"
    class="sprite-stage"
    :class="{ bust, embedded: isEmbedded }"
    :style="stageStyle"
    :data-state="stateKey"
    :data-writer="stateSelection.writer"
  >
    <div class="sprite-camera" :style="cameraStyle">
      <div class="sprite-facing" :style="facingStyle">
        <div class="sprite-physics" :class="[squishRegionClass, { squish: squishPulse, landing: landingPulse }]" :style="physicsStyle">
          <div class="sprite-idle" :class="{ 'animated-asset': isAnimatedAsset, speaking: speaking && !mouth, thinking, dragging: props.dragging, sleepy, walking: props.walking }">

            <div v-if="isBuiltinMochi" ref="mochiWrapEl" class="mochi-wrap">
              <MochiMascot
                :state="stateKey"
                :mouth="mouth"
                :energy="energy"
                :look-x="autoFlip ? lookVec.x : 0"
                :look-y="autoFlip ? lookVec.y : 0"
                :tap-side="tapSide"
                :tapping="tapping"
                :walking="walking"
                :dragging="dragging"
                :listening="listening"
                :bust="bust"
                :fx-on="fxOn"
              />
            </div>

            <div v-else-if="isSheetAsset" class="sprite-sheet" :style="sheetStyle" />

            <div v-else class="sprite-img-stack">
              <img v-if="ghostUrl" class="sprite-img ghost" :style="bustImgStyle" :src="ghostUrl" alt="" draggable="false" />
              <img v-if="imgUrl" ref="imgEl" class="sprite-img main" :style="bustImgStyle" :src="imgUrl" alt="" draggable="false" />
            </div>
          </div>
        </div>
      </div>

      <svg v-if="showCustomFxZzz" class="sprite-fx fx-zzz" viewBox="0 0 60 60" fill="none" aria-hidden="true">
        <text x="12" y="42" fill="#e6cfa8" font-size="14" font-weight="700" font-family="ui-sans-serif, system-ui">z</text>
        <text x="28" y="24" fill="#f3dfc0" font-size="19" font-weight="700" font-family="ui-sans-serif, system-ui">Z</text>
      </svg>
      <svg v-if="showCustomFxSpark" class="sprite-fx fx-spark" viewBox="0 0 80 80" fill="none" aria-hidden="true">
        <path d="M22 14 L25 22 L33 25 L25 28 L22 36 L19 28 L11 25 L19 22 Z" fill="#f0c57c" />
        <path d="M58 26 L60 31 L65 33 L60 35 L58 40 L56 35 L51 33 L56 31 Z" fill="#f6b2b2" />
      </svg>
      <span v-if="showCustomFxTap" class="sprite-tap-ring" :class="tapSide" />
    </div>
  </div>
</template>

<style scoped>
.sprite-stage {
  position: fixed;
  box-sizing: border-box;

  inset: 54px 8px 120px 8px;
  z-index: 2;
  pointer-events: none;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  overflow: hidden;
  border-radius: 16px;
}
.sprite-stage.embedded {
  position: absolute;
  inset: 0;
  z-index: 30;
  border-radius: inherit;
}
.sprite-stage.bust {
  align-items: center;
  border-radius: 50%;
  background: radial-gradient(circle at 50% 35%, rgba(34, 36, 46, 0.88), rgba(15, 16, 22, 0.94));
  border: 1.5px solid rgba(217, 168, 108, 0.45);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.14);
}
.sprite-stage.bust.embedded {
  width: 68px;
  height: 68px;
  inset: auto;
  top: 16px;
  right: 16px;
}
.sprite-camera,
.sprite-facing,
.sprite-physics,
.sprite-idle {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  transform-origin: bottom center;
}
.sprite-stage.bust .sprite-camera,
.sprite-stage.bust .sprite-facing,
.sprite-stage.bust .sprite-physics,
.sprite-stage.bust .sprite-idle {
  align-items: center;
}
.sprite-facing {
  transition: transform 0.72s cubic-bezier(0.22, 1, 0.36, 1);
  will-change: transform;
}
.sprite-physics {
  transition: transform 0.08s ease-out;
  will-change: transform;
}
.sprite-physics.squish {
  animation: spriteSquish 0.36s cubic-bezier(0.22, 1, 0.36, 1);
}
.sprite-physics.squish-head {
  animation: spriteSquishHead 0.38s cubic-bezier(0.22, 1, 0.36, 1);
}
.sprite-physics.squish-cheek {
  animation: spriteSquishCheek 0.42s cubic-bezier(0.22, 1, 0.36, 1);
}
.sprite-physics.squish-hand {
  animation: spriteSquishHand 0.38s cubic-bezier(0.22, 1, 0.36, 1);
}
.sprite-physics.squish-body {
  animation: spriteSquishBody 0.38s cubic-bezier(0.22, 1, 0.36, 1);
}
.sprite-physics.landing {
  animation: spriteLand 0.4s cubic-bezier(0.22, 1, 0.36, 1);
}
@keyframes spriteSquish {
  0%   { transform: scale(1, 1); }
  28%  { transform: scale(1.09, 0.91); }
  62%  { transform: scale(0.96, 1.045) translateY(-4px); }
  100% { transform: scale(1, 1); }
}
@keyframes spriteSquishHead {
  0%   { transform: scale(1, 1) rotate(0deg); }
  30%  { transform: scale(1.08, 0.91) translateY(3px) rotate(2.5deg); }
  66%  { transform: scale(0.97, 1.03) translateY(-2px) rotate(-1.5deg); }
  100% { transform: scale(1, 1) rotate(0deg); }
}
@keyframes spriteSquishCheek {
  0%   { transform: scale(1, 1) rotate(0deg); filter: saturate(1); }
  30%  { transform: scale(1.04, 0.96) rotate(-5.5deg) translateX(-2px); filter: saturate(1.14); }
  65%  { transform: scale(0.98, 1.02) rotate(3.2deg) translateX(2px); filter: saturate(1.08); }
  100% { transform: scale(1, 1) rotate(0deg); filter: saturate(1); }
}
@keyframes spriteSquishHand {
  0%   { transform: translateY(0) rotate(0deg); }
  32%  { transform: translateY(-7px) rotate(4.2deg) scale(1.03, 1.02); }
  68%  { transform: translateY(-2px) rotate(-2.4deg) scale(0.99, 1.01); }
  100% { transform: translateY(0) rotate(0deg); }
}
@keyframes spriteSquishBody {
  0%   { transform: scale(1, 1) rotate(0deg); }
  22%  { transform: scale(1.11, 0.89) rotate(-3deg); }
  52%  { transform: scale(0.94, 1.06) translateY(-6px) rotate(3.5deg); }
  78%  { transform: scale(1.03, 0.98) rotate(-1.5deg); }
  100% { transform: scale(1, 1) rotate(0deg); }
}
@keyframes spriteLand {
  0%   { transform: translateY(-6px) scale(0.96, 1.04); }
  35%  { transform: translateY(2px) scale(1.08, 0.92); }
  70%  { transform: translateY(-2px) scale(0.98, 1.02); }
  100% { transform: translateY(0) scale(1, 1); }
}

.sprite-idle {
  animation: spriteBreath 4.2s ease-in-out infinite;
}
.sprite-idle.animated-asset {
  animation: none !important;
}
.sprite-idle.speaking {
  animation: spriteTalk 0.42s ease-in-out infinite;
}
.sprite-idle.sleepy {
  animation: spriteSleepy 5.8s ease-in-out infinite;
}
.sprite-idle.walking {
  animation: spriteWalkHop 0.36s ease-in-out infinite;
}
.sprite-idle.thinking {
  filter: brightness(0.97);
}
.sprite-idle.dragging {
  animation: none;
  transform-origin: 50% 16%;
}
@keyframes spriteBreath {
  0%, 100% { transform: translateY(0) scale(1, 1); }
  50%      { transform: translateY(-3.5px) scale(0.996, 1.012); }
}
@keyframes spriteSleepy {
  0%, 100% { transform: translateY(0) rotate(-1.2deg) scaleY(0.99); }
  50%      { transform: translateY(2px) rotate(1.2deg) scaleY(0.975); }
}
@keyframes spriteTalk {
  0%, 100% { transform: translateY(0); }
  50%      { transform: translateY(-3px); }
}
@keyframes spriteWalkHop {
  0%, 100% { transform: translateY(0) rotate(-1.6deg); }
  50%      { transform: translateY(-7px) rotate(1.6deg); }
}
@keyframes spriteSwing {
  0%, 100% { transform: rotate(-4.5deg); }
  50%      { transform: rotate(4.5deg); }
}

.mochi-wrap {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: flex-end;
  justify-content: center;
}
.sprite-stage.bust .mochi-wrap {
  align-items: center;
}

.sprite-img-stack {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: flex-end;
  justify-content: center;
}
.sprite-stage.bust .sprite-img-stack {
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: 50%;
}
.sprite-img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  object-position: bottom center;
  user-select: none;
  -webkit-user-drag: none;
}
.sprite-stage.bust .sprite-img {
  position: absolute;
  max-width: none;
  max-height: none;
  object-fit: initial;
  object-position: initial;
}
.sprite-img.ghost {
  position: absolute;
  bottom: 0;
  left: 50%;
  transform: translateX(-50%);
  animation: spriteGhostOut 0.19s ease-out forwards;
}
.sprite-stage.bust .sprite-img.ghost {
  bottom: auto;
  top: 50%;
}
@keyframes spriteGhostOut {
  from { opacity: 0.9; }
  to   { opacity: 0; }
}

.sprite-sheet {
  width: 100%;
  height: 100%;
  max-width: 260px;
  max-height: 260px;
  background-repeat: no-repeat;
  image-rendering: auto;
}

.sprite-fx {
  position: absolute;
  pointer-events: none;
  width: 56px;
  height: 56px;
}
.fx-zzz {
  top: 6px;
  right: 12%;
  animation: fxFloatUp 2.2s ease-in-out infinite;
}
.fx-spark {
  top: 4px;
  left: 50%;
  transform: translateX(-50%);
  width: 84px;
  height: 84px;
  animation: fxSparkPop 0.9s ease-out forwards;
}
@keyframes fxFloatUp {
  0%, 100% { opacity: 0.35; transform: translateY(4px); }
  50%      { opacity: 0.95; transform: translateY(-6px); }
}
@keyframes fxSparkPop {
  0%   { opacity: 0; transform: translateX(-50%) scale(0.6); }
  25%  { opacity: 1; transform: translateX(-50%) scale(1.05); }
  100% { opacity: 0; transform: translateX(-50%) translateY(-16px) scale(1.1); }
}
.sprite-tap-ring {
  position: absolute;
  bottom: 10px;
  left: 50%;
  width: 28px;
  height: 10px;
  border-radius: 50%;
  border: 1.5px solid rgba(228, 183, 119, 0.72);
  pointer-events: none;
  animation: tapPulseOut 0.22s ease-out forwards;
}
.sprite-tap-ring.left  { margin-left: -38px; }
.sprite-tap-ring.right { margin-left: 10px; }
@keyframes tapPulseOut {
  0%   { opacity: 0.9; transform: scale(0.5); }
  100% { opacity: 0; transform: scale(1.4); }
}
</style>
