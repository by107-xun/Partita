<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import type { MemoryEpisode, StarFieldStar } from "../../shared/protocol";
import { appDayKey, appParts, appYmdCn } from "../utils/time";

export interface SkyHighlightRange {
  startMs: number;
  endMs: number;
  label: string;
}

const props = withDefaults(defineProps<{
  stars: StarFieldStar[];
  episodes?: MemoryEpisode[];
  selectedEpisode?: MemoryEpisode | null;
  relatedIds?: { id: number; shared: string }[];
  highlightRange?: SkyHighlightRange | null;
  fullscreen?: boolean;
  connected?: boolean;
}>(), {
  episodes: () => [],
  selectedEpisode: null,
  relatedIds: () => [],
  highlightRange: null,
  fullscreen: false,
  connected: true,
});

const emit = defineEmits<{
  (e: "select-star", id: number): void;
  (e: "clear-highlight"): void;
  (e: "open-fullscreen"): void;
  (e: "delete-episode", id: number): void;
}>();

type ZoomKey = "7d" | "30d" | "90d" | "1y" | "all";

const zoom = ref<ZoomKey>("all");
const showRain = ref(true);
const drawerOpen = ref(false);
const letterHidden = ref(false);
const activeEntity = ref("");
const entityQuery = ref("");
const selectedId = ref<number | null>(null);
const viewMs = ref<number | null>(null);

const canvasRef = ref<HTMLCanvasElement | null>(null);
const stageRef = ref<HTMLDivElement | null>(null);

const reducedMotion = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function hash01(n: number): number {
  let x = (n | 0) + 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x21f0aaad);
  x = Math.imul(x ^ (x >>> 15), 0x735a2d97);
  x = x ^ (x >>> 15);
  return (x >>> 0) / 4294967296;
}

const COLD_NOISE_RE = /^\[屏幕画面\]|屏幕抓拍|窗口切换|前台窗口|screen_glance|系统状态/i;
const DRY_OPS_RE = /(home\s*assistant|spacedesk|adb|二维码|扫码|连接设备|接入设备|重启服务|排查|调试|日志|报错|端口|熄屏|常亮|开关灯|极暗时钟|副屏|充电站|刷新页面)/i;
const PET_INTERACT_KINDS = new Set(["互动", "自我事件", "自我念想"]);
const HIGH_EMOTION_SET = new Set([
  "excited", "happy", "sad", "angry", "anxious", "tired",
  "moved", "touched", "lonely", "frustrated", "relieved",
  "upset", "stressed", "proud", "grateful", "joy", "fear", "warm",
]);

function isHighEmotionMoment(emotion?: string, valence = 0, type?: string): boolean {
  if (Math.abs(valence) >= 0.35) return true;
  if (type === "情绪") return true;
  const e = String(emotion || "").trim().toLowerCase();
  return Boolean(e && HIGH_EMOTION_SET.has(e));
}

function isPetInteractionKind(kind?: string, selfGist?: string): boolean {
  if (kind && PET_INTERACT_KINDS.has(kind)) return true;
  if ((selfGist || "").trim().length >= 4) return true;
  return false;
}

function poeticFocusScore(item: {
  text: string;
  kind?: string;
  type?: string;
  emotion?: string;
  valence?: number;
  importance?: number;
  selfGist?: string;
}): number {
  const s = (item.text || "").trim();
  if (s.length < 4 || COLD_NOISE_RE.test(s)) return -1;

  const highEmo = isHighEmotionMoment(item.emotion, item.valence ?? 0, item.type);
  const petInt = isPetInteractionKind(item.kind, item.selfGist);
  const dryOps = DRY_OPS_RE.test(s);

  if (!petInt && !highEmo) return 0;
  if (dryOps && !highEmo) return 0;

  let score = 0;
  if (petInt && highEmo) score = 120;
  else if (highEmo) score = 88;
  else if (petInt) score = 72;

  if ((item.selfGist || "").trim().length >= 4) score += 16;
  if (item.kind === "自我事件" || item.kind === "自我念想") score += 10;
  score += Math.min(25, (item.importance || 2) * 5);
  score += Math.round(Math.abs(item.valence ?? 0) * 24);
  return score;
}

function isWarmMemoryText(text: string): boolean {
  const s = (text || "").trim();
  if (s.length < 4) return false;
  if (COLD_NOISE_RE.test(s)) return false;
  return true;
}

function cleanSnippet(raw: string): string {
  return (raw || "")
    .replace(/^\[[^\]]{1,12}\]\s*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function starPalette(valence: number, kind: string): { core: string; glow: string; rgb: [number, number, number] } {
  if (valence >= 0.35) return { core: "#fff7e6", glow: "#ffcf8b", rgb: [255, 207, 139] };
  if (valence >= 0.1) return { core: "#fff5ec", glow: "#f3b996", rgb: [243, 185, 150] };
  if (valence <= -0.35) return { core: "#eef0ff", glow: "#b39cff", rgb: [179, 156, 255] };
  if (valence <= -0.1) return { core: "#edf4ff", glow: "#9bbaf2", rgb: [155, 186, 242] };
  if (kind === "自我念想") return { core: "#ebfff8", glow: "#8ee6ce", rgb: [142, 230, 206] };
  if (kind === "自我事件") return { core: "#f5efff", glow: "#c9afff", rgb: [201, 175, 255] };
  return { core: "#f6f9ff", glow: "#d2e2fa", rgb: [210, 226, 250] };
}

function moodWord(emotion?: string, valence = 0): string {
  const e = String(emotion || "").toLowerCase();
  if (e === "excited") return "雀跃";
  if (e === "happy") return "暖意";
  if (e === "content") return "安稳";
  if (e === "curious") return "微光";
  if (e === "calm") return "宁静";
  if (e === "tired") return "疲惫";
  if (e === "anxious") return "挂心";
  if (e === "sad") return "低回";
  if (e === "angry") return "微澜";
  if (valence >= 0.18) return "偏暖";
  if (valence <= -0.18) return "沉思";
  return "静谧";
}

function periodWord(hour: number): string {
  if (hour >= 0 && hour < 5) return "深夜";
  if (hour < 8) return "清晨";
  if (hour < 12) return "上午";
  if (hour < 14) return "午间";
  if (hour < 18) return "午后";
  if (hour < 20) return "黄昏";
  if (hour < 23) return "夜晚";
  return "深夜";
}

function formatStarDateShort(tMs: number): string {
  const nowDay = appDayKey(Date.now());
  if (appDayKey(tMs) === nowDay) return "今夜";
  const p = appParts(tMs);
  if (!p) return "";
  const n = appParts(Date.now());
  if (n && p.year !== n.year) return `${p.year}.${String(p.month).padStart(2, "0")}.${String(p.day).padStart(2, "0")}`;
  return `${p.month}月${String(p.day).padStart(2, "0")}日`;
}

function formatLetterHeader(iso?: string, emotion?: string, valence = 0): string {
  const tMs = iso ? Date.parse(iso) : 0;
  const p = tMs ? appParts(tMs) : null;
  if (!p) return moodWord(emotion, valence);
  const hh = String(p.hour).padStart(2, "0");
  const mm = String(p.minute).padStart(2, "0");
  return `${p.year}年${p.month}月${p.day}日 · ${periodWord(p.hour)} ${hh}:${mm} · ${moodWord(emotion, valence)}`;
}

function annivOf(tMs: number): "" | "年" | "月" {
  if (!Number.isFinite(tMs)) return "";
  const age = Date.now() - tMs;
  if (age < 25 * 86_400_000) return "";
  const d = appParts(tMs);
  const n = appParts();
  if (!d || !n || d.day !== n.day) return "";
  if (d.month === n.month && d.year !== n.year) return "年";
  return age < 46 * 86_400_000 ? "月" : "";
}

interface ParsedStar extends StarFieldStar {
  tMs: number;
  valence: number;
  entities: string[];
  annivRaw: "" | "年" | "月";
}

const parsedStars = computed<ParsedStar[]>(() =>
  props.stars
    .map((s) => {
      const tMs = Date.parse(s.created_at) || 0;
      return {
        ...s,
        tMs,
        valence: typeof s.valence === "number" ? s.valence : 0,
        entities: Array.isArray(s.entities) ? s.entities : [],
        annivRaw: annivOf(tMs),
      };
    })
    .filter((s) => s.tMs > 0)
    .sort((a, b) => a.tMs - b.tMs),
);

const starById = computed(() => {
  const m = new Map<number, ParsedStar>();
  for (const s of parsedStars.value) m.set(s.id, s);
  return m;
});

const episodeById = computed(() => {
  const m = new Map<number, MemoryEpisode>();
  for (const e of props.episodes) m.set(e.id, e);
  return m;
});

const timeWindow = computed<{ minMs: number; maxMs: number }>(() => {
  const all = parsedStars.value;
  const now = Date.now();
  if (props.highlightRange) {
    const span = Math.max(86_400_000, props.highlightRange.endMs - props.highlightRange.startMs);
    const pad = Math.min(span * 0.25, 3 * 86_400_000);
    return { minMs: props.highlightRange.startMs - pad, maxMs: props.highlightRange.endMs + pad };
  }
  if (!all.length) return { minMs: now - 30 * 86_400_000, maxMs: now };
  const latest = Math.max(now, all[all.length - 1].tMs);
  if (zoom.value === "7d") return { minMs: latest - 7 * 86_400_000, maxMs: latest };
  if (zoom.value === "30d") return { minMs: latest - 30 * 86_400_000, maxMs: latest };
  if (zoom.value === "90d") return { minMs: latest - 90 * 86_400_000, maxMs: latest };
  if (zoom.value === "1y") return { minMs: latest - 365 * 86_400_000, maxMs: latest };
  return { minMs: all[0].tMs, maxMs: latest };
});

const visibleStars = computed(() => {
  const { minMs, maxMs } = timeWindow.value;
  return parsedStars.value.filter((s) => s.tMs >= minMs && s.tMs <= maxMs);
});

const topEntities = computed(() => {
  const counts = new Map<string, number>();
  for (const s of visibleStars.value) {
    for (const ent of s.entities) {
      if (ent.length < 2) continue;
      counts.set(ent, (counts.get(ent) ?? 0) + 1);
    }
  }
  const q = entityQuery.value.trim().toLowerCase();
  return [...counts.entries()]
    .filter(([name]) => !q || name.toLowerCase().includes(q))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([name, count]) => ({ name, count }));
});

const activeCountAtView = computed(() => {
  const list = visibleStars.value;
  if (viewMs.value === null) return list.length;
  return list.filter((s) => s.tMs <= viewMs.value!).length;
});

const timelineCaption = computed(() => {
  const list = visibleStars.value;
  if (!list.length) return "等待第一颗星亮起";
  if (viewMs.value !== null) {
    const cnt = activeCountAtView.value;
    return cnt <= 1
      ? `${appYmdCn(viewMs.value)} · 那天，第 1 颗星亮了起来`
      : `${appYmdCn(viewMs.value)} · 第 ${cnt} 颗星`;
  }
  const first = appParts(list[0].tMs);
  const startTxt = first ? `${first.year}.${String(first.month).padStart(2, "0")}` : "";
  return `${startTxt} — 今夜 · ${list.length} 颗星`;
});

const timelineProgress = computed(() => {
  const { minMs, maxMs } = timeWindow.value;
  if (viewMs.value === null || maxMs <= minMs) return 1;
  return Math.max(0, Math.min(1, (viewMs.value - minMs) / (maxMs - minMs)));
});

const activeStarMeta = computed(() => (selectedId.value !== null ? starById.value.get(selectedId.value) ?? null : null));

const activeLetterText = computed(() => {
  const ep = props.selectedEpisode;
  if (ep && ep.id === selectedId.value && ep.content) return cleanSnippet(ep.content);
  if (selectedId.value !== null) {
    const cached = episodeById.value.get(selectedId.value);
    if (cached?.content) return cleanSnippet(cached.content);
  }
  return cleanSnippet(activeStarMeta.value?.snippet || "");
});

const activeSelfGist = computed(() => {
  const ep = props.selectedEpisode;
  if (ep && ep.id === selectedId.value && ep.self_gist) return ep.self_gist.trim();
  if (selectedId.value !== null) {
    return episodeById.value.get(selectedId.value)?.self_gist?.trim() || "";
  }
  return "";
});

const activeLetterHeader = computed(() => {
  const ep = props.selectedEpisode && props.selectedEpisode.id === selectedId.value ? props.selectedEpisode : null;
  const st = activeStarMeta.value;
  return formatLetterHeader(ep?.created_at || st?.created_at, ep?.emotion || st?.emotion, st?.valence ?? 0);
});

const activeEchoItems = computed(() => {
  if (selectedId.value === null) return [];
  const items: Array<{ id: number; dateLabel: string; text: string; shared: string; tMs: number }> = [];
  const seen = new Set<number>([selectedId.value]);

  for (const rel of props.relatedIds) {
    if (seen.has(rel.id)) continue;
    const st = starById.value.get(rel.id);
    if (!st) continue;
    seen.add(rel.id);
    const ep = episodeById.value.get(rel.id);
    items.push({
      id: rel.id,
      dateLabel: formatStarDateShort(st.tMs),
      text: cleanSnippet(ep?.content || st.snippet || rel.shared).slice(0, 34),
      shared: rel.shared,
      tMs: st.tMs,
    });
  }

  if (items.length < 2 && activeStarMeta.value?.entities.length) {
    const ents = new Set(activeStarMeta.value.entities);
    for (const s of visibleStars.value) {
      if (seen.has(s.id)) continue;
      const hit = s.entities.find((e) => ents.has(e));
      if (!hit) continue;
      seen.add(s.id);
      const ep = episodeById.value.get(s.id);
      items.push({
        id: s.id,
        dateLabel: formatStarDateShort(s.tMs),
        text: cleanSnippet(ep?.content || s.snippet || hit).slice(0, 34),
        shared: hit,
        tMs: s.tMs,
      });
      if (items.length >= 4) break;
    }
  }

  return items.sort((a, b) => a.tMs - b.tMs).slice(0, 4);
});

interface LayoutStar {
  star: ParsedStar;
  x: number;
  y: number;
  r: number;
  baseAlpha: number;
  tier: 0 | 1 | 2 | 3;
  palette: { core: string; glow: string; rgb: [number, number, number] };
  phase: number;
  anniv: "" | "年" | "月";
  isHero: boolean;
  inHighlight: boolean;
  matchedTheme: boolean;
  flareBornAt?: number;
}

interface RainStream {
  x: number;
  y: number;
  speed: number;
  chars: string;
  alpha: number;
  epiId: number;
  warm: boolean;
}

interface Crystal {
  text: string;
  dateHint: string;
  x: number;
  y: number;
  w: number;
  born: number;
  hold: number;
  starId: number;
  warm: boolean;
}

interface Riser {
  x0: number;
  y0: number;
  cx: number;
  cy: number;
  x1: number;
  y1: number;
  start: number;
  dur: number;
  starId: number;
}

interface Meteor {
  x0: number;
  y0: number;
  dx: number;
  dy: number;
  start: number;
  dur: number;
}

let layoutStars: LayoutStar[] = [];
let layoutById = new Map<number, LayoutStar>();
let nebulaCanvas: HTMLCanvasElement | null = null;
let nebulaKey = "";
let stageW = 960;
let stageH = 560;
let rafId = 0;

let rainStreams: RainStream[] = [];
let crystals: Crystal[] = [];
let risers: Riser[] = [];
let meteors: Meteor[] = [];
let chainAnimStart = 0;
let nextCrystalAt = 0;
let nextMeteorAt = 0;
let seenMaxStarId = 0;
let inauguralRiserDone = false;
const recentCrystalIds: number[] = [];

const hovered = ref<{ star: LayoutStar; px: number; py: number } | null>(null);
const hoverCrystalHit = ref(false);
const draggingTimeline = ref(false);

function gauss(seedA: number, seedB: number): number {
  const u1 = Math.max(1e-6, hash01(seedA));
  const u2 = hash01(seedB);
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function milkyWayY(t: number, h: number): number {
  return h * (0.76 - 0.60 * t - Math.sin(t * Math.PI) * 0.055);
}

function rebuildNebulaBackdrop(w: number, h: number, list: ParsedStar[]) {
  const key = `${Math.round(w)}x${Math.round(h)}:${list.length}:${zoom.value}:${props.highlightRange?.startMs || 0}`;
  if (nebulaCanvas && nebulaKey === key) return;
  nebulaKey = key;

  const off = document.createElement("canvas");
  off.width = Math.max(1, Math.round(w));
  off.height = Math.max(1, Math.round(h));
  const c = off.getContext("2d");
  if (!c) return;

  const bg = c.createLinearGradient(w * 0.15, 0, w * 0.72, h);
  bg.addColorStop(0, "#030611");
  bg.addColorStop(0.42, "#071024");
  bg.addColorStop(0.76, "#0c1934");
  bg.addColorStop(1, "#050916");
  c.fillStyle = bg;
  c.fillRect(0, 0, w, h);

  let avgValence = 0.12;
  if (list.length) {
    let sum = 0;
    for (const s of list) sum += s.valence;
    avgValence = sum / list.length;
  }
  const warmBoost = Math.max(0.75, Math.min(1.35, 1 + avgValence * 0.55));
  const riverAngle = Math.atan2(milkyWayY(1, h) - milkyWayY(0, h), w);

  const drawSoftEllipse = (
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    rot: number,
    r: number,
    g: number,
    b: number,
    peakAlpha: number,
  ) => {
    c.save();
    c.translate(cx, cy);
    c.rotate(rot);
    c.scale(1, ry / Math.max(1, rx));
    const gr = c.createRadialGradient(0, 0, 0, 0, 0, rx);
    gr.addColorStop(0, `rgba(${r},${g},${b},${peakAlpha.toFixed(4)})`);
    gr.addColorStop(0.38, `rgba(${r},${g},${b},${(peakAlpha * 0.52).toFixed(4)})`);
    gr.addColorStop(0.72, `rgba(${r},${g},${b},${(peakAlpha * 0.14).toFixed(4)})`);
    gr.addColorStop(1, `rgba(${r},${g},${b},0)`);
    c.fillStyle = gr;
    c.beginPath();
    c.arc(0, 0, rx, 0, Math.PI * 2);
    c.fill();
    c.restore();
  };

  c.save();
  c.globalCompositeOperation = "screen";

  for (let i = 0; i < 12; i++) {
    const t = -0.05 + (i / 11) * 1.1;
    const cx = t * w;
    const cy = milkyWayY(t, h) + Math.sin(i * 1.4) * h * 0.025;
    const rx = Math.max(180, w * 0.28);
    const ry = Math.max(85, h * 0.17);
    const isPurple = i % 3 === 1;
    drawSoftEllipse(
      cx, cy, rx, ry, riverAngle,
      isPurple ? 118 : 78,
      isPurple ? 96 : 112,
      isPurple ? 188 : 204,
      isPurple ? 0.085 : 0.105,
    );
  }

  const clouds: Array<{ t: number; dy: number; rx: number; ry: number; rgb: [number, number, number]; a: number }> = [
    { t: 0.18, dy: 0.02, rx: 0.24, ry: 0.11, rgb: [132, 162, 224], a: 0.11 },
    { t: 0.34, dy: -0.01, rx: 0.24, ry: 0.105, rgb: [222, 168, 166], a: 0.095 * warmBoost },
    { t: 0.48, dy: 0.00, rx: 0.26, ry: 0.115, rgb: [255, 206, 148], a: 0.135 * warmBoost },
    { t: 0.62, dy: -0.015, rx: 0.23, ry: 0.10, rgb: [188, 174, 232], a: 0.105 },
    { t: 0.78, dy: 0.01, rx: 0.25, ry: 0.105, rgb: [142, 176, 234], a: 0.11 },
    { t: 0.44, dy: 0.01, rx: 0.15, ry: 0.068, rgb: [255, 226, 178], a: 0.115 * warmBoost },
  ];
  for (const cl of clouds) {
    drawSoftEllipse(
      cl.t * w,
      milkyWayY(cl.t, h) + cl.dy * h,
      Math.max(120, w * cl.rx),
      Math.max(48, h * cl.ry),
      riverAngle,
      cl.rgb[0], cl.rgb[1], cl.rgb[2],
      cl.a,
    );
  }

  drawSoftEllipse(w * 0.5, h * 0.90, w * 0.42, h * 0.16, 0, 108, 144, 218, 0.085);
  c.restore();

  c.save();
  for (let i = 0; i < 5; i++) {
    const t = 0.22 + i * 0.14;
    const cx = t * w;
    const cy = milkyWayY(t, h) + (i % 2 === 0 ? -0.012 : 0.014) * h;
    drawSoftEllipse(cx, cy, Math.max(90, w * 0.15), Math.max(20, h * 0.036), riverAngle, 3, 6, 16, 0.28);
  }
  c.restore();

  for (let i = 0; i < 65; i++) {
    const t = hash01(i * 113 + 3);
    const x = t * w;
    const y = hash01(i * 157 + 11) * h * 0.86;
    if (y < 8 || y > h - 18) continue;
    const r = 0.3 + Math.pow(hash01(i * 173 + 5), 2.5) * 0.5;
    const a = 0.08 + hash01(i * 191 + 29) * 0.18;
    c.fillStyle = `rgba(218, 230, 252, ${a.toFixed(3)})`;
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fill();
  }

  const mist = c.createLinearGradient(0, h * 0.64, 0, h);
  mist.addColorStop(0, "rgba(4, 8, 18, 0)");
  mist.addColorStop(0.58, "rgba(4, 8, 18, 0.32)");
  mist.addColorStop(1, "rgba(3, 6, 14, 0.78)");
  c.fillStyle = mist;
  c.fillRect(0, h * 0.64, w, h * 0.36);

  nebulaCanvas = off;
}

function recomputeLayout() {
  const w = stageW;
  const h = stageH;
  const list = visibleStars.value;

  const annivByDay = new Map<string, ParsedStar>();
  for (const s of list) {
    if (!s.annivRaw) continue;
    const dk = appDayKey(s.tMs);
    const prev = annivByDay.get(dk);
    if (!prev || (s.importance || 1) > (prev.importance || 1)) annivByDay.set(dk, s);
  }
  const annivChosen = new Set(
    [...annivByDay.values()]
      .sort((a, b) => (a.annivRaw !== b.annivRaw ? (a.annivRaw === "年" ? -1 : 1) : (b.importance || 1) - (a.importance || 1)))
      .slice(0, 3)
      .map((s) => s.id),
  );

  const prevIds = new Set(layoutStars.map((ls) => ls.star.id));
  const next: LayoutStar[] = [];
  const byId = new Map<number, LayoutStar>();

  const riverAngle = Math.atan2(milkyWayY(1, h) - milkyWayY(0, h), w);
  const nx = -Math.sin(riverAngle);
  const ny = Math.cos(riverAngle);

  for (const s of list) {
    const inBand = hash01(s.id * 53 + 17) < 0.64;
    let x = 0;
    let y = 0;

    if (inBand) {
      const uRaw = hash01(s.id * 17 + 5) * 0.68 + hash01(s.id * 31 + 19) * 0.32;
      const u = 0.03 + uRaw * 0.94;
      const bx = u * w;
      const by = milkyWayY(u, h);
      const spread = gauss(s.id * 29 + 11, s.id * 43 + 7) * Math.min(w, h) * 0.145;
      x = bx + nx * spread;
      y = by + ny * spread;
    } else {
      x = (0.04 + hash01(s.id * 67 + 9) * 0.92) * w;
      y = (0.06 + Math.pow(hash01(s.id * 83 + 23), 0.92) * 0.76) * h;
    }

    if (x < 24 || x > w - 24) x = 28 + hash01(s.id * 101 + 3) * (w - 56);
    if (y < 24 || y > h * 0.84) y = 30 + hash01(s.id * 107 + 7) * (h * 0.76);

    if (x < 168 && y < 74) {
      x += 120 + hash01(s.id * 113) * 140;
      y += 42 + hash01(s.id * 127) * 60;
    }
    if (x > w - 82 && y < 78) {
      x -= 76 + hash01(s.id * 131) * 90;
    }

    const inHighlight = Boolean(props.highlightRange && s.tMs >= props.highlightRange.startMs && s.tMs <= props.highlightRange.endMs);
    const matchedTheme = Boolean(activeEntity.value && s.entities.includes(activeEntity.value));

    const ls: LayoutStar = {
      star: s,
      x,
      y,
      r: 0.75,
      baseAlpha: 0.32,
      tier: 0,
      palette: starPalette(s.valence, s.kind),
      phase: hash01(s.id * 13 + 3) * Math.PI * 2,
      anniv: annivChosen.has(s.id) ? s.annivRaw : "",
      isHero: false,
      inHighlight,
      matchedTheme,
    };
    next.push(ls);
    byId.set(s.id, ls);
  }

  const ranked = next
    .map((ls) => ({
      ls,
      score: poeticFocusScore({
        text: ls.star.snippet || "",
        kind: ls.star.kind,
        type: ls.star.type,
        emotion: ls.star.emotion,
        valence: ls.star.valence,
        importance: ls.star.importance,
        selfGist: episodeById.value.get(ls.star.id)?.self_gist,
      }),
    }))
    .sort((a, b) => b.score - a.score || (b.ls.star.importance || 1) - (a.ls.star.importance || 1));

  const pickedHeroes: LayoutStar[] = [];
  const minHeroDist = Math.max(90, Math.min(w, h) * 0.16);
  for (const item of ranked) {
    if (pickedHeroes.length >= 10) break;
    if (pickedHeroes.every((p) => Math.hypot(p.x - item.ls.x, p.y - item.ls.y) >= minHeroDist)) {
      item.ls.tier = 3;
      item.ls.isHero = true;
      item.ls.r = 2.25 + hash01(item.ls.star.id * 19) * 0.55;
      item.ls.baseAlpha = 0.96;
      pickedHeroes.push(item.ls);
    }
  }

  const pickedBright: LayoutStar[] = [...pickedHeroes];
  let brightCount = 0;
  for (const item of ranked) {
    if (item.ls.tier === 3) continue;
    if (brightCount >= 38) break;
    if (pickedBright.every((p) => Math.hypot(p.x - item.ls.x, p.y - item.ls.y) >= 34)) {
      item.ls.tier = 2;
      item.ls.r = 1.45 + hash01(item.ls.star.id * 23) * 0.45;
      item.ls.baseAlpha = 0.80;
      pickedBright.push(item.ls);
      brightCount++;
    }
  }

  let medCount = 0;
  for (const item of ranked) {
    if (item.ls.tier >= 2) continue;
    if (medCount < 110) {
      item.ls.tier = 1;
      item.ls.r = 0.95 + hash01(item.ls.star.id * 37) * 0.35;
      item.ls.baseAlpha = 0.48 + hash01(item.ls.star.id * 41) * 0.22;
      medCount++;
    } else {
      item.ls.tier = 0;
      item.ls.r = 0.45 + Math.pow(hash01(item.ls.star.id * 47), 1.6) * 0.48;
      item.ls.baseAlpha = 0.16 + hash01(item.ls.star.id * 59) * 0.26;
    }
  }

  const nowPerf = performance.now();
  if (seenMaxStarId > 0 && !reducedMotion) {
    for (const ls of next) {
      if (ls.star.id > seenMaxStarId && !prevIds.has(ls.star.id)) {
        spawnRiserFor(ls, nowPerf);
      }
    }
  }
  const maxId = next.reduce((m, ls) => Math.max(m, ls.star.id), 0);
  if (maxId > seenMaxStarId) seenMaxStarId = maxId;

  layoutStars = next;
  layoutById = byId;
  rebuildNebulaBackdrop(w, h, list);
  initRainStreams();

  if (!inauguralRiserDone && next.length > 0 && !reducedMotion) {
    inauguralRiserDone = true;
    const latestWarm = [...next].reverse().find((ls) => poeticFocusScore({
      text: ls.star.snippet || "",
      kind: ls.star.kind,
      type: ls.star.type,
      emotion: ls.star.emotion,
      valence: ls.star.valence,
      importance: ls.star.importance,
      selfGist: episodeById.value.get(ls.star.id)?.self_gist,
    }) > 0) ?? [...next].reverse().find((ls) => isWarmMemoryText(ls.star.snippet || "")) ?? next[next.length - 1];
    if (latestWarm) {
      window.setTimeout(() => {
        if (layoutById.has(latestWarm.star.id)) {
          spawnRiserFor(latestWarm, performance.now());
        }
      }, 1400);
    }
  }
}

interface WarmPoolItem {
  id: number;
  text: string;
  dateHint: string;
  warm: boolean;
  imp: number;
  score: number;
}

function warmPool(): WarmPoolItem[] {
  const focused: WarmPoolItem[] = [];
  const fallback: WarmPoolItem[] = [];
  const seen = new Set<number>();

  for (const e of props.episodes) {
    const text = cleanSnippet(e.content);
    if (text.length < 5 || !isWarmMemoryText(e.content)) continue;
    seen.add(e.id);
    const st = starById.value.get(e.id);
    const valence = st?.valence ?? 0;
    const score = poeticFocusScore({
      text: e.content,
      kind: e.kind,
      type: e.type,
      emotion: e.emotion,
      valence,
      importance: e.importance,
      selfGist: e.self_gist,
    });
    const tMs = Date.parse(e.created_at) || Date.now();
    const item: WarmPoolItem = {
      id: e.id,
      text: text.slice(0, 32),
      dateHint: formatStarDateShort(tMs),
      warm: valence >= 0.15 || e.emotion === "happy" || e.emotion === "excited" || e.emotion === "content" || Boolean(e.self_gist?.trim()),
      imp: e.importance || 2,
      score,
    };
    if (score > 0) focused.push(item);
    else if (score === 0) fallback.push(item);
  }

  for (let i = layoutStars.length - 1; i >= 0; i--) {
    const s = layoutStars[i].star;
    if (seen.has(s.id)) continue;
    const raw = s.snippet || "";
    const text = cleanSnippet(raw);
    if (text.length < 5 || !isWarmMemoryText(raw)) continue;
    seen.add(s.id);
    const score = poeticFocusScore({
      text: raw,
      kind: s.kind,
      type: s.type,
      emotion: s.emotion,
      valence: s.valence,
      importance: s.importance,
    });
    const item: WarmPoolItem = {
      id: s.id,
      text: text.slice(0, 32),
      dateHint: formatStarDateShort(s.tMs),
      warm: s.valence >= 0.15 || (s.importance || 1) >= 4,
      imp: s.importance || 2,
      score,
    };
    if (score > 0) focused.push(item);
    else if (score === 0) fallback.push(item);
  }

  focused.sort((a, b) => b.score - a.score);
  if (focused.length >= 6) return focused;
  fallback.sort((a, b) => b.imp - a.imp);
  return [...focused, ...fallback.slice(0, Math.max(0, 8 - focused.length))];
}

function initRainStreams() {
  const pool = warmPool();
  if (!pool.length || stageW < 100) {
    rainStreams = [];
    return;
  }
  const cols = Math.max(10, Math.min(20, Math.floor(stageW / 72)));
  rainStreams = Array.from({ length: cols }, (_, i) => {
    const pick = pool[Math.floor(hash01(i * 41 + 9) * pool.length)];
    const x = ((i + 0.5) / cols) * stageW + (hash01(i * 19) - 0.5) * 18;
    return {
      x,
      y: stageH * 0.48 + hash01(i * 67 + 13) * stageH * 0.52,
      speed: 12 + hash01(i * 89 + 5) * 16,
      chars: pick.text.replace(/\s+/g, ""),
      alpha: 0.055 + hash01(i * 53 + 3) * 0.065,
      epiId: pick.id,
      warm: pick.warm,
    };
  });
}

function spawnCrystal(nowPerf: number) {
  const pool = warmPool();
  if (!pool.length) return;
  const fresh = pool.filter((p) => !recentCrystalIds.includes(p.id));
  const bag = fresh.length ? fresh : pool;
  const weighted = [...bag].sort((a, b) => b.score - a.score || b.imp - a.imp).slice(0, Math.max(8, Math.ceil(bag.length * 0.55)));
  const pick = weighted[Math.floor(Math.random() * weighted.length)];
  recentCrystalIds.push(pick.id);
  if (recentCrystalIds.length > Math.min(18, Math.floor(pool.length / 2))) recentCrystalIds.shift();

  const text = pick.text.length > 26 ? `${pick.text.slice(0, 25)}…` : pick.text;
  const slot = crystals.length % 2;
  const x = slot === 0
    ? stageW * (0.28 + Math.random() * 0.18)
    : stageW * (0.48 + Math.random() * 0.18);
  const y = slot === 0
    ? stageH * (0.76 + Math.random() * 0.04)
    : stageH * (0.835 + Math.random() * 0.035);

  crystals.push({
    text,
    dateHint: pick.dateHint,
    x,
    y,
    w: text.length * 20,
    born: nowPerf,
    hold: 5400,
    starId: pick.id,
    warm: pick.warm,
  });
  if (crystals.length > 2) crystals.shift();
}

function spawnRiserFor(ls: LayoutStar, nowPerf: number) {
  const fromRight = ls.x < stageW * 0.65;
  const horiz = 120 + Math.random() * 110;
  const x0 = ls.x + (fromRight ? horiz : -horiz);
  const drop = Math.max(95, Math.min(stageH * 0.34, ls.y + 36));
  const y0 = ls.y - drop;
  const cx = (x0 + ls.x) * 0.5;
  const cy = y0 + drop * 0.38;
  risers.push({ x0, y0, cx, cy, x1: ls.x, y1: ls.y, start: nowPerf, dur: 1650, starId: ls.star.id });
}

function spawnMeteor(nowPerf: number) {
  const fromRight = Math.random() > 0.3;
  const x0 = fromRight ? stageW * (0.58 + Math.random() * 0.34) : stageW * (0.12 + Math.random() * 0.34);
  const y0 = stageH * (0.04 + Math.random() * 0.18);
  const dx = (fromRight ? -1 : 1) * (160 + Math.random() * 150);
  const dy = Math.max(85, Math.abs(dx) * (0.42 + Math.random() * 0.24));
  meteors.push({ x0, y0, dx, dy, start: nowPerf, dur: 1050 + Math.random() * 380 });
}

function drawStarFlare(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  palette: { core: string; glow: string; rgb: [number, number, number] },
  alpha: number,
  spikeScale: number,
) {
  const [cr, cg, cb] = palette.rgb;
  const haloR = spikeScale > 0.05 ? r * (3.2 + spikeScale * 1.35) : r * 2.15;
  const grad = ctx.createRadialGradient(x, y, 0, x, y, haloR);
  grad.addColorStop(0, `rgba(255, 250, 240, ${(alpha * 0.92).toFixed(3)})`);
  grad.addColorStop(0.28, `rgba(${cr}, ${cg}, ${cb}, ${(alpha * (spikeScale > 0.05 ? 0.5 : 0.34)).toFixed(3)})`);
  grad.addColorStop(0.65, `rgba(${cr}, ${cg}, ${cb}, ${(alpha * 0.09).toFixed(3)})`);
  grad.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, haloR, 0, Math.PI * 2);
  ctx.fill();

  if (spikeScale > 0.05) {
    const len = r * (3.2 + spikeScale * 4.2);
    const thick = Math.max(0.7, r * 0.34);
    ctx.save();
    ctx.translate(x, y);
    const drawNeedle = (angle: number, l: number, t: number, a: number) => {
      ctx.save();
      ctx.rotate(angle);
      const ng = ctx.createLinearGradient(-l, 0, l, 0);
      ng.addColorStop(0, `rgba(${cr}, ${cg}, ${cb}, 0)`);
      ng.addColorStop(0.42, `rgba(${cr}, ${cg}, ${cb}, ${(a * 0.65).toFixed(3)})`);
      ng.addColorStop(0.5, `rgba(255, 252, 244, ${a.toFixed(3)})`);
      ng.addColorStop(0.58, `rgba(${cr}, ${cg}, ${cb}, ${(a * 0.65).toFixed(3)})`);
      ng.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`);
      ctx.fillStyle = ng;
      ctx.beginPath();
      ctx.moveTo(-l, 0);
      ctx.quadraticCurveTo(0, -t, l, 0);
      ctx.quadraticCurveTo(0, t, -l, 0);
      ctx.fill();
      ctx.restore();
    };
    drawNeedle(0, len, thick, alpha * 0.92);
    drawNeedle(Math.PI / 2, len, thick, alpha * 0.92);
    if (spikeScale > 0.9) {
      drawNeedle(Math.PI / 4, len * 0.48, thick * 0.65, alpha * 0.45);
      drawNeedle(-Math.PI / 4, len * 0.48, thick * 0.65, alpha * 0.45);
    }
    ctx.restore();
  }

  ctx.fillStyle = `rgba(255, 252, 246, ${Math.min(1, alpha * 1.05).toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0.95, r * 0.52), 0, Math.PI * 2);
  ctx.fill();
}

function drawFrame(nowPerf: number) {
  const canvas = canvasRef.value;
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = stageW;
  const h = stageH;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  ctx.save();
  ctx.scale(dpr, dpr);

  if (nebulaCanvas) {
    ctx.drawImage(nebulaCanvas, 0, 0, w, h);
  } else {
    ctx.fillStyle = "#040814";
    ctx.fillRect(0, 0, w, h);
  }

  const cutoffMs = viewMs.value;
  const hasSelection = selectedId.value !== null;
  const hasThemeFilter = Boolean(activeEntity.value);

  const linkedSet = new Set<number>();
  let chainOrdered: LayoutStar[] = [];
  if (hasSelection && selectedId.value !== null) {
    linkedSet.add(selectedId.value);
    for (const item of activeEchoItems.value) linkedSet.add(item.id);
    chainOrdered = [...linkedSet]
      .map((id) => layoutById.get(id))
      .filter((ls): ls is LayoutStar => Boolean(ls && (cutoffMs === null || ls.star.tMs <= cutoffMs)))
      .sort((a, b) => a.star.tMs - b.star.tMs);
  } else if (hasThemeFilter) {
    chainOrdered = layoutStars.filter(
      (ls) => ls.matchedTheme && (cutoffMs === null || ls.star.tMs <= cutoffMs),
    );
    for (const ls of chainOrdered) linkedSet.add(ls.star.id);
  }

  const focusDimActive = (hasSelection && chainOrdered.length > 0) || hasThemeFilter;

  if (!reducedMotion) {
    if (nowPerf >= nextMeteorAt) {
      if (nextMeteorAt > 0) spawnMeteor(nowPerf);
      nextMeteorAt = nowPerf + 13_000 + Math.random() * 11_000;
    }
    for (let i = meteors.length - 1; i >= 0; i--) {
      const m = meteors[i];
      const p = (nowPerf - m.start) / m.dur;
      if (p >= 1) { meteors.splice(i, 1); continue; }
      const ease = 1 - Math.pow(1 - p, 2);
      const hx = m.x0 + m.dx * ease;
      const hy = m.y0 + m.dy * ease;
      const tailP = Math.max(0, ease - 0.36);
      const tx = m.x0 + m.dx * tailP;
      const ty = m.y0 + m.dy * tailP;
      const fade = Math.sin(p * Math.PI);
      const mg = ctx.createLinearGradient(tx, ty, hx, hy);
      mg.addColorStop(0, "rgba(255, 245, 226, 0)");
      mg.addColorStop(0.7, `rgba(218, 234, 255, ${(fade * 0.45).toFixed(3)})`);
      mg.addColorStop(1, `rgba(255, 252, 245, ${(fade * 0.95).toFixed(3)})`);
      ctx.strokeStyle = mg;
      ctx.lineWidth = 1.6;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(hx, hy);
      ctx.stroke();

      ctx.fillStyle = `rgba(255, 252, 245, ${(fade * 0.95).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(hx, hy, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  if (showRain.value && rainStreams.length) {
    const rainMul = hasSelection ? (letterHidden.value ? 0.62 : 0.45) : 1;
    ctx.save();
    ctx.font = '12.5px "Songti SC", "STSong", "PingFang SC", "Microsoft YaHei", serif';
    ctx.textAlign = "center";
    const cell = 17;
    const minRainY = h * 0.44;
    for (const st of rainStreams) {
      if (!reducedMotion) {
        st.y += st.speed * 0.016;
        if (st.y - st.chars.length * cell > h + 30) {
          st.y = minRainY - Math.random() * 40;
        }
      }
      const centerDist = Math.abs(st.x - w * 0.5) / (w * 0.5);
      const centerSoft = 0.48 + Math.min(1, centerDist * 1.1) * 0.52;
      const len = Math.min(13, st.chars.length);
      for (let j = 0; j < len; j++) {
        const cy = st.y - j * cell;
        if (cy < minRainY || cy > h - 38) continue;
        const topFade = Math.min(1, (cy - minRainY) / (h * 0.14));
        const botFade = Math.min(1, (h - 36 - cy) / 48);
        const trailFade = 1 - j / len;
        const alpha = st.alpha * rainMul * centerSoft * topFade * botFade * (0.35 + trailFade * 0.65);
        if (alpha < 0.015) continue;
        ctx.fillStyle = j === 0
          ? `rgba(${st.warm ? "255,232,198" : "220,236,255"}, ${Math.min(0.42, alpha * 2.1).toFixed(3)})`
          : `rgba(${st.warm ? "232,208,180" : "178,200,232"}, ${alpha.toFixed(3)})`;
        ctx.fillText(st.chars[j], st.x, cy);
      }
    }
    ctx.restore();
  }

  if (chainOrdered.length >= 2) {
    const progress = reducedMotion ? 1 : Math.min(1, (nowPerf - chainAnimStart) / 950);
    const totalSegs = chainOrdered.length - 1;
    const drawnFloat = progress * totalSegs;

    ctx.save();
    for (let i = 0; i < totalSegs; i++) {
      const segP = Math.max(0, Math.min(1, drawnFloat - i));
      if (segP <= 0) break;
      const a = chainOrdered[i];
      const b = chainOrdered[i + 1];
      const ex = a.x + (b.x - a.x) * segP;
      const ey = a.y + (b.y - a.y) * segP;

      ctx.strokeStyle = "rgba(255, 209, 145, 0.24)";
      ctx.lineWidth = 4.5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(ex, ey);
      ctx.stroke();

      const lg = ctx.createLinearGradient(a.x, a.y, ex, ey);
      lg.addColorStop(0, "rgba(255, 224, 174, 0.65)");
      lg.addColorStop(0.5, "rgba(255, 246, 224, 0.92)");
      lg.addColorStop(1, "rgba(255, 224, 174, 0.72)");
      ctx.strokeStyle = lg;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(ex, ey);
      ctx.stroke();
    }
    ctx.restore();
  }

  const tSec = nowPerf * 0.001;
  for (const ls of layoutStars) {
    if (cutoffMs !== null && ls.star.tMs > cutoffMs) continue;
    const isSel = ls.star.id === selectedId.value;
    const isHov = hovered.value?.star.star.id === ls.star.id;
    const isLinked = linkedSet.has(ls.star.id);
    const isHighlighted = Boolean(props.highlightRange && ls.inHighlight);

    const twinkle = reducedMotion ? 0.94 : 0.78 + 0.22 * Math.sin(tSec * (1.1 + ls.tier * 0.25) + ls.phase);
    let alpha = ls.baseAlpha * twinkle;
    if (focusDimActive && !isLinked) alpha *= letterHidden.value ? 0.46 : 0.36;
    if (props.highlightRange && !ls.inHighlight && !isSel) alpha *= 0.22;
    if (isHighlighted) alpha = Math.max(alpha, 0.9);
    if (isSel || isHov || isLinked) alpha = 1;

    const hasBornFlare = Boolean(ls.flareBornAt && nowPerf - ls.flareBornAt < 1800);
    if (ls.tier === 0 && !isSel && !isHov && !isLinked && !ls.anniv && !isHighlighted && !hasBornFlare) {
      const [cr, cg, cb] = ls.palette.rgb;
      ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(ls.x, ls.y, ls.r, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }

    let spikeScale = ls.isHero ? 0.78 : 0;
    if (ls.anniv) spikeScale = Math.max(spikeScale, 1.0);
    if (isHighlighted) spikeScale = Math.max(spikeScale, 0.45);
    if (isLinked) spikeScale = Math.max(spikeScale, 1.15);
    if (isHov) spikeScale = Math.max(spikeScale, 1.25);
    if (isSel) spikeScale = 1.65;

    if (ls.flareBornAt && nowPerf - ls.flareBornAt < 1800) {
      const fp = 1 - (nowPerf - ls.flareBornAt) / 1800;
      spikeScale += fp * 1.4;
    }

    const radius = Math.max(1.2, ls.r) * (isSel ? 1.55 : isLinked ? 1.28 : isHov ? 1.32 : 1);
    const pal = (isSel || isLinked || ls.anniv)
      ? { core: "#fffaf0", glow: "#ffd591", rgb: [255, 213, 145] as [number, number, number] }
      : ls.palette;

    if (ls.anniv && (!focusDimActive || isLinked)) {
      const pulse = reducedMotion ? 0.65 : 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(tSec * 1.3 + ls.phase));
      ctx.save();
      ctx.strokeStyle = `rgba(255, 214, 150, ${(pulse * 0.48).toFixed(3)})`;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(ls.x, ls.y, radius * (3.6 + pulse * 1.2), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (isSel) {
      ctx.save();
      const breath = reducedMotion ? 0 : Math.sin(tSec * 1.6) * 3;
      const rings = [
        { rad: 22 + breath * 0.5, a: 0.48, lw: 1.2 },
        { rad: 38 + breath, a: 0.28, lw: 1 },
        { rad: 56 + breath * 1.4, a: 0.14, lw: 0.8 },
      ];
      for (const rg of rings) {
        ctx.strokeStyle = `rgba(255, 216, 158, ${rg.a})`;
        ctx.lineWidth = rg.lw;
        ctx.beginPath();
        ctx.arc(ls.x, ls.y, rg.rad, 0, Math.PI * 2);
        ctx.stroke();
      }
      const bokeh = ctx.createRadialGradient(ls.x + 18, ls.y + 16, 2, ls.x + 18, ls.y + 16, 22);
      bokeh.addColorStop(0, "rgba(255, 232, 194, 0.18)");
      bokeh.addColorStop(0.75, "rgba(255, 218, 168, 0.08)");
      bokeh.addColorStop(1, "rgba(255, 218, 168, 0)");
      ctx.fillStyle = bokeh;
      ctx.beginPath();
      ctx.arc(ls.x + 18, ls.y + 16, 22, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    drawStarFlare(ctx, ls.x, ls.y, radius, pal, alpha, spikeScale);

    if (isLinked && (hasSelection || (hasThemeFilter && chainOrdered.length <= 8))) {
      const label = formatStarDateShort(ls.star.tMs);
      if (label) {
        ctx.save();
        ctx.font = `${isSel ? "600 13.5px" : "500 12px"} "Songti SC", "STSong", "PingFang SC", serif`;
        ctx.fillStyle = isSel ? "rgba(255, 245, 224, 0.96)" : "rgba(232, 224, 210, 0.82)";
        ctx.shadowColor = "rgba(4, 8, 18, 0.85)";
        ctx.shadowBlur = 8;
        const offsetX = ls.x > w * 0.78 ? -16 : 16;
        ctx.textAlign = offsetX < 0 ? "right" : "left";
        ctx.textBaseline = "middle";
        ctx.fillText(label, ls.x + offsetX, ls.y);
        ctx.restore();
      }
    }
  }

  for (let i = risers.length - 1; i >= 0; i--) {
    const rs = risers[i];
    const p = (nowPerf - rs.start) / rs.dur;
    if (p >= 1) {
      const target = layoutById.get(rs.starId);
      if (target) target.flareBornAt = nowPerf;
      risers.splice(i, 1);
      continue;
    }
    const ease = 1 - Math.pow(1 - p, 2.4);
    const pt = (u: number) => {
      const inv = 1 - u;
      return {
        x: inv * inv * rs.x0 + 2 * inv * u * rs.cx + u * u * rs.x1,
        y: inv * inv * rs.y0 + 2 * inv * u * rs.cy + u * u * rs.y1,
      };
    };
    const head = pt(ease);
    ctx.save();
    ctx.lineCap = "round";
    const steps = 22;
    const tailStart = Math.max(0, ease - 0.42);
    for (let k = 0; k < steps; k++) {
      const u1 = tailStart + ((ease - tailStart) * k) / steps;
      const u2 = tailStart + ((ease - tailStart) * (k + 1)) / steps;
      const p1 = pt(u1);
      const p2 = pt(u2);
      const ratio = (k + 1) / steps;
      ctx.strokeStyle = `rgba(255, 220, 156, ${(ratio * ratio * 0.82).toFixed(3)})`;
      ctx.lineWidth = 0.6 + ratio * 2.1;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }
    drawStarFlare(ctx, head.x, head.y, 2.8, { core: "#fffdf6", glow: "#ffd694", rgb: [255, 214, 148] }, 0.96, 1.35);
    ctx.restore();
  }

  if (showRain.value && !hasSelection) {
    if (nowPerf >= nextCrystalAt && !reducedMotion) {
      if (nextCrystalAt > 0) spawnCrystal(nowPerf);
      nextCrystalAt = nowPerf + 4800 + Math.random() * 2600;
    }
    ctx.save();
    ctx.font = '500 19px "Songti SC", "STSong", "Noto Serif SC", "SimSun", Georgia, serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let i = crystals.length - 1; i >= 0; i--) {
      const cr = crystals[i];
      const age = nowPerf - cr.born;
      const fadeIn = 1200;
      const fadeOut = 1500;
      const totalLife = fadeIn + cr.hold + fadeOut;
      if (age >= totalLife) {
        crystals.splice(i, 1);
        continue;
      }
      let a = 1;
      if (age < fadeIn) a = age / fadeIn;
      else if (age > fadeIn + cr.hold) a = 1 - (age - fadeIn - cr.hold) / fadeOut;
      a = Math.max(0, Math.min(1, a));

      const floatY = Math.max(56, Math.min(h - 76, cr.y - (age / totalLife) * 8));
      cr.w = ctx.measureText(cr.text).width;
      const halfW = cr.w * 0.5;
      const drawX = Math.max(halfW + 24, Math.min(w - halfW - 24, cr.x));
      cr.x = drawX;
      ctx.shadowColor = cr.warm ? `rgba(255, 208, 148, ${(a * 0.55).toFixed(3)})` : `rgba(182, 212, 255, ${(a * 0.48).toFixed(3)})`;
      ctx.shadowBlur = 18;
      ctx.fillStyle = `rgba(252, 246, 236, ${(a * 0.92).toFixed(3)})`;
      ctx.fillText(cr.text, drawX, floatY);
    }
    ctx.restore();
  }

  ctx.restore();
  if (!document.hidden) {
    rafId = requestAnimationFrame(drawFrame);
  } else {
    rafId = 0;
  }
}

function onSkyVisibilityChange() {
  if (!document.hidden && !rafId) {
    rafId = requestAnimationFrame(drawFrame);
  }
}

function pickStarAt(px: number, py: number): LayoutStar | null {
  const cutoffMs = viewMs.value;
  let best: LayoutStar | null = null;
  let bestScore = Infinity;
  for (const ls of layoutStars) {
    if (cutoffMs !== null && ls.star.tMs > cutoffMs) continue;
    const d = Math.hypot(ls.x - px, ls.y - py);
    if (d > 18) continue;
    const effective = d - ls.tier * 3.5;
    if (effective < bestScore) {
      bestScore = effective;
      best = ls;
    }
  }
  return best;
}

function pickCrystalAt(px: number, py: number): Crystal | null {
  if (!showRain.value || selectedId.value !== null) return null;
  for (const cr of crystals) {
    if (Math.abs(px - cr.x) <= Math.max(90, cr.w * 0.55) && Math.abs(py - cr.y) <= 22) {
      return cr;
    }
  }
  return null;
}

function onPointerMove(e: MouseEvent) {
  const rect = canvasRef.value?.getBoundingClientRect();
  if (!rect) return;
  const px = e.clientX - rect.left;
  const py = e.clientY - rect.top;
  const hit = pickStarAt(px, py);
  hovered.value = hit ? { star: hit, px, py } : null;
  hoverCrystalHit.value = !hit && Boolean(pickCrystalAt(px, py));
}

function onPointerLeave() {
  hovered.value = null;
  hoverCrystalHit.value = false;
}

function selectStarById(id: number, revealCard = false) {
  selectedId.value = id;
  if (revealCard) letterHidden.value = false;
  chainAnimStart = performance.now();
  emit("select-star", id);
}

function onCanvasClick(e: MouseEvent) {
  if (drawerOpen.value) {
    drawerOpen.value = false;
    return;
  }
  const rect = canvasRef.value?.getBoundingClientRect();
  if (!rect) return;
  const px = e.clientX - rect.left;
  const py = e.clientY - rect.top;

  const hit = pickStarAt(px, py);
  if (hit) {
    selectStarById(hit.star.id);
    return;
  }
  const hitCr = pickCrystalAt(px, py);
  if (hitCr) {
    selectStarById(hitCr.starId);
    return;
  }
  if (selectedId.value !== null) {
    selectedId.value = null;
    letterHidden.value = false;
  }
}

function onWheel(e: WheelEvent) {
  if (drawerOpen.value || (selectedId.value !== null && !letterHidden.value)) return;
  const list = visibleStars.value;
  if (list.length < 2) return;
  e.preventDefault();
  const { minMs, maxMs } = timeWindow.value;
  const span = Math.max(86_400_000, maxMs - minMs);
  const step = (e.deltaY > 0 ? 1 : -1) * span * 0.045;
  const cur = viewMs.value ?? maxMs;
  const next = cur + step;
  if (next >= maxMs - span * 0.015) viewMs.value = null;
  else viewMs.value = Math.max(minMs, next);
}

function updateTimelineFromClientX(clientX: number, barEl: HTMLElement) {
  const rect = barEl.getBoundingClientRect();
  if (rect.width <= 0) return;
  const p = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const { minMs, maxMs } = timeWindow.value;
  if (p >= 0.985) viewMs.value = null;
  else viewMs.value = minMs + (maxMs - minMs) * p;
}

function onTimelinePointerDown(e: PointerEvent) {
  const bar = e.currentTarget as HTMLElement;
  draggingTimeline.value = true;
  updateTimelineFromClientX(e.clientX, bar);
  const move = (ev: PointerEvent) => updateTimelineFromClientX(ev.clientX, bar);
  const up = () => {
    draggingTimeline.value = false;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

function selectTheme(name: string) {
  activeEntity.value = activeEntity.value === name ? "" : name;
  selectedId.value = null;
  chainAnimStart = performance.now();
  recomputeLayout();
}

function closeLetter() {
  selectedId.value = null;
  letterHidden.value = false;
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key === "Escape") {
    if (selectedId.value !== null && !letterHidden.value) letterHidden.value = true;
    else if (selectedId.value !== null) closeLetter();
    else if (drawerOpen.value) drawerOpen.value = false;
  }
}

let ro: ResizeObserver | null = null;

function syncSize() {
  const el = stageRef.value;
  if (!el) return;
  stageW = Math.max(320, el.clientWidth);
  stageH = Math.max(420, el.clientHeight);
  nebulaKey = "";
  recomputeLayout();
}

watch(
  [() => props.stars, () => props.episodes, zoom, () => props.highlightRange],
  () => {
    recomputeLayout();
  },
  { deep: false },
);

watch(
  () => props.relatedIds,
  () => {
    if (selectedId.value !== null) chainAnimStart = performance.now();
  },
);

onMounted(() => {
  syncSize();
  if (stageRef.value && typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(syncSize);
    ro.observe(stageRef.value);
  }
  window.addEventListener("keydown", onKeyDown);
  document.addEventListener("visibilitychange", onSkyVisibilityChange);
  nextCrystalAt = performance.now() + 900;
  nextMeteorAt = performance.now() + 5500;
  if (!document.hidden) rafId = requestAnimationFrame(drawFrame);
});

onUnmounted(() => {
  cancelAnimationFrame(rafId);
  rafId = 0;
  ro?.disconnect();
  window.removeEventListener("keydown", onKeyDown);
  document.removeEventListener("visibilitychange", onSkyVisibilityChange);
});
</script>

<template>
  <div
    ref="stageRef"
    class="sky-theater"
    :class="{ fullscreen: props.fullscreen }"
    @wheel="onWheel"
  >
    <canvas
      ref="canvasRef"
      class="sky-canvas"
      :class="{ pointer: Boolean(hovered) || hoverCrystalHit }"
      @mousemove="onPointerMove"
      @mouseleave="onPointerLeave"
      @click="onCanvasClick"
    />

    <div class="sky-brand">
      <h1 class="sky-title">回忆星空</h1>
      <div v-if="props.highlightRange" class="sky-active-pill">
        <span>✦ {{ props.highlightRange.label }}</span>
        <button class="pill-x" title="清除高亮" @click="emit('clear-highlight')">×</button>
      </div>
      <div v-else-if="activeEntity" class="sky-active-pill">
        <span>主题 · {{ activeEntity }}</span>
        <button class="pill-x" title="清除筛选" @click="selectTheme(activeEntity)">×</button>
      </div>
      <span v-if="!props.connected" class="sky-offline">连接中…</span>
    </div>

    <button
      class="sky-star-btn"
      :class="{ open: drawerOpen }"
      title="调整星空与主题"
      @click.stop="drawerOpen = !drawerOpen"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 2.5 L14.1 9.9 L21.5 12 L14.1 14.1 L12 21.5 L9.9 14.1 L2.5 12 L9.9 9.9 Z" />
      </svg>
    </button>

    <Transition name="drawer-fade">
      <aside v-if="drawerOpen" class="sky-drawer" @click.stop>
        <div class="drawer-sec">
          <div class="drawer-lbl">时间范围</div>
          <div class="drawer-row">
            <button
              v-for="z in ([['7d','近 7 天'],['30d','30 天'],['90d','90 天'],['1y','一年'],['all','全部']] as const)"
              :key="z[0]"
              class="drawer-chip"
              :class="{ on: zoom === z[0] }"
              @click="zoom = z[0]; viewMs = null"
            >{{ z[1] }}</button>
          </div>
        </div>

        <div class="drawer-sec">
          <div class="drawer-lbl">按主题筛选</div>
          <input
            v-model="entityQuery"
            type="text"
            class="drawer-input"
            placeholder="搜人名、地点或事件…"
          />
          <div v-if="topEntities.length" class="drawer-row">
            <button
              v-for="ent in topEntities"
              :key="ent.name"
              class="drawer-chip"
              :class="{ on: activeEntity === ent.name }"
              @click="selectTheme(ent.name)"
            >{{ ent.name }} <em>{{ ent.count }}</em></button>
          </div>
        </div>

        <div class="drawer-foot">
          <label class="drawer-toggle">
            <input v-model="showRain" type="checkbox" />
            <span>回忆摘录</span>
          </label>
          <button v-if="!props.fullscreen" class="drawer-link" @click="emit('open-fullscreen')">
            全屏查看 ↗
          </button>
        </div>
      </aside>
    </Transition>

    <div
      v-if="hovered && hovered.star.star.id !== selectedId"
      class="sky-tooltip"
      :style="{ left: `${Math.min(stageW - 260, Math.max(16, hovered.px + 14))}px`, top: `${Math.max(18, hovered.py - 38)}px` }"
    >
      <div class="tt-meta">
        <span>{{ formatStarDateShort(hovered.star.star.tMs) }}</span>
        <span v-if="hovered.star.anniv" class="tt-anniv">{{ hovered.star.anniv === "年" ? "那年今日" : "上月今日" }}</span>
        <span>· {{ moodWord(hovered.star.star.emotion, hovered.star.star.valence) }}</span>
      </div>
      <div class="tt-text">{{ cleanSnippet(hovered.star.star.snippet || "点击重读这一刻") }}</div>
    </div>

    <Transition name="letter-slide">
      <article v-if="selectedId !== null && !letterHidden" class="midnight-letter" @click.stop>
        <div class="letter-sheen" aria-hidden="true" />
        <header class="letter-head">
          <span class="letter-meta">{{ activeLetterHeader }}</span>
          <div class="letter-head-actions">
            <button
              class="letter-hide"
              title="收起侧边卡片，完整看星座连线"
              @click="letterHidden = true"
            >
              收起卡片
            </button>
            <button class="letter-close" title="取消选星与连线" @click="closeLetter">×</button>
          </div>
        </header>

        <div v-if="activeStarMeta?.annivRaw" class="letter-anniv-tag">
          {{ activeStarMeta.annivRaw === "年" ? "那年今日" : "上月今日" }}
        </div>

        <p class="letter-quote">
          {{ activeLetterText || "正在加载…" }}
        </p>

        <div v-if="activeSelfGist" class="letter-block">
          <div class="letter-sub">悄悄记下的话</div>
          <p class="letter-whisper">{{ activeSelfGist }}</p>
        </div>

        <div v-if="activeEchoItems.length" class="letter-block">
          <div class="letter-sub">相关回忆</div>
          <ul class="letter-echoes">
            <li v-for="item in activeEchoItems" :key="item.id">
              <button class="echo-btn" @click="selectStarById(item.id)">
                <span class="echo-star">✦</span>
                <span class="echo-date">{{ item.dateLabel }}</span>
                <span class="echo-sep">·</span>
                <span class="echo-txt">{{ item.text }}</span>
              </button>
            </li>
          </ul>
        </div>

        <footer class="letter-foot">
          <span v-if="activeStarMeta?.entities.length" class="letter-tags">
            {{ activeStarMeta.entities.slice(0, 3).join(" · ") }}
          </span>
          <span v-else />
          <button
            v-if="!props.fullscreen && selectedId !== null"
            class="letter-forget"
            @click="emit('delete-episode', selectedId); closeLetter()"
          >
            忘掉这条
          </button>
        </footer>
      </article>
    </Transition>

    <Transition name="drawer-fade">
      <div v-if="selectedId !== null && letterHidden" class="letter-dock-pill" @click.stop>
        <button type="button" class="dock-open" @click="letterHidden = false">
          <span>✦</span>
          <span>展开手记</span>
          <em v-if="activeEchoItems.length">{{ activeEchoItems.length + 1 }} 星连线</em>
        </button>
        <button type="button" class="dock-x" title="退出选星连线" @click="closeLetter">×</button>
      </div>
    </Transition>

    <div class="sky-timeline-wrap">
      <div
        class="sky-hairline-track"
        title="拖动或滚动滚轮，让星空倒流回那一天"
        @pointerdown="onTimelinePointerDown"
      >
        <div class="sky-hairline-fill" :style="{ width: `${(timelineProgress * 100).toFixed(2)}%` }" />
        <div
          v-if="viewMs !== null || draggingTimeline"
          class="sky-hairline-dot"
          :style="{ left: `${(timelineProgress * 100).toFixed(2)}%` }"
        />
      </div>
      <div class="sky-timeline-caption">
        <span>{{ timelineCaption }}</span>
        <button v-if="viewMs !== null" class="sky-return-now" @click="viewMs = null">回到今夜</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sky-theater {
  position: relative;
  width: 100%;
  height: clamp(560px, 76vh, 740px);
  min-height: 540px;
  border-radius: 18px;
  overflow: hidden;
  background: #030611;
  user-select: none;
  box-shadow: 0 22px 60px rgba(0, 0, 0, 0.55), inset 0 0 0 1px rgba(255, 224, 180, 0.08);
}

.sky-theater.fullscreen {
  height: 100vh;
  min-height: 100vh;
  border-radius: 0;
  box-shadow: none;
}

.sky-canvas {
  display: block;
  width: 100%;
  height: 100%;
}
.sky-canvas.pointer {
  cursor: pointer;
}

.sky-brand {
  position: absolute;
  top: 22px;
  left: 26px;
  display: flex;
  align-items: center;
  gap: 12px;
  pointer-events: none;
  z-index: 4;
}

.sky-title {
  margin: 0;
  font-family: "Songti SC", "STSong", "Noto Serif SC", "SimSun", Georgia, serif;
  font-size: 1.32rem;
  font-weight: 500;
  letter-spacing: 0.14em;
  color: rgba(252, 234, 200, 0.86);
  text-shadow: 0 0 22px rgba(255, 206, 140, 0.35);
}

.sky-active-pill {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(16, 23, 40, 0.65);
  border: 1px solid rgba(255, 214, 156, 0.28);
  backdrop-filter: blur(12px);
  color: #f8e5c5;
  font-size: 0.74rem;
}

.pill-x {
  background: none;
  border: none;
  color: rgba(255, 230, 194, 0.7);
  cursor: pointer;
  font-size: 0.9rem;
  line-height: 1;
  padding: 0 2px;
}
.pill-x:hover { color: #fff; }

.sky-offline {
  font-size: 0.72rem;
  color: rgba(190, 204, 230, 0.6);
}

.sky-star-btn {
  position: absolute;
  top: 20px;
  right: 22px;
  z-index: 8;
  width: 38px;
  height: 38px;
  border-radius: 50%;
  border: 1px solid rgba(255, 232, 198, 0.22);
  background: rgba(16, 22, 38, 0.45);
  backdrop-filter: blur(14px);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  color: rgba(250, 232, 202, 0.82);
  transition: transform 0.25s ease, border-color 0.25s ease, background 0.25s ease, box-shadow 0.25s ease;
}
.sky-star-btn svg {
  width: 16px;
  height: 16px;
  fill: currentColor;
}
.sky-star-btn:hover,
.sky-star-btn.open {
  border-color: rgba(255, 218, 162, 0.52);
  background: rgba(28, 38, 62, 0.72);
  box-shadow: 0 0 20px rgba(255, 210, 146, 0.24);
  transform: rotate(45deg);
}

.sky-drawer {
  position: absolute;
  top: 68px;
  right: 22px;
  z-index: 9;
  width: 300px;
  max-width: calc(100vw - 44px);
  padding: 16px 18px;
  border-radius: 16px;
  background: rgba(12, 17, 31, 0.84);
  border: 1px solid rgba(255, 224, 180, 0.16);
  backdrop-filter: blur(22px);
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55);
  display: flex;
  flex-direction: column;
  gap: 14px;
  color: #ebe6dc;
}
.drawer-sec { display: flex; flex-direction: column; gap: 8px; }
.drawer-lbl { font-size: 0.72rem; letter-spacing: 0.06em; color: rgba(210, 216, 232, 0.66); }
.drawer-row { display: flex; flex-wrap: wrap; gap: 6px; }
.drawer-chip {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.11);
  background: rgba(255, 255, 255, 0.04);
  color: rgba(235, 232, 242, 0.82);
  font-size: 0.72rem;
  cursor: pointer;
  transition: all 0.18s ease;
}
.drawer-chip em { font-style: normal; opacity: 0.55; margin-left: 3px; font-size: 0.66rem; }
.drawer-chip:hover { border-color: rgba(255, 218, 166, 0.38); color: #fff; }
.drawer-chip.on {
  border-color: rgba(255, 214, 152, 0.55);
  background: rgba(255, 206, 138, 0.16);
  color: #ffe6bf;
}
.drawer-input {
  width: 100%;
  box-sizing: border-box;
  padding: 7px 11px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(4, 7, 15, 0.55);
  color: #f4efe6;
  font-size: 0.76rem;
  outline: none;
}
.drawer-input:focus { border-color: rgba(255, 214, 152, 0.45); }
.drawer-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 0.74rem;
}
.drawer-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: rgba(226, 224, 236, 0.82);
  cursor: pointer;
}
.drawer-toggle input { accent-color: #f3c485; }
.drawer-link {
  background: none;
  border: none;
  color: #f5ce96;
  font-size: 0.74rem;
  cursor: pointer;
  padding: 2px 4px;
}
.drawer-link:hover { text-decoration: underline; }

.sky-tooltip {
  position: absolute;
  z-index: 6;
  max-width: 248px;
  padding: 9px 12px;
  border-radius: 12px;
  background: rgba(10, 15, 28, 0.82);
  border: 1px solid rgba(255, 224, 178, 0.22);
  backdrop-filter: blur(16px);
  pointer-events: none;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.48);
}
.tt-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 0.68rem;
  color: rgba(220, 212, 198, 0.72);
  margin-bottom: 4px;
}
.tt-anniv {
  color: #ffd694;
  font-weight: 600;
}
.tt-text {
  font-family: "Songti SC", "STSong", "PingFang SC", serif;
  font-size: 0.8rem;
  line-height: 1.5;
  color: #f8f2e8;
}

.midnight-letter {
  position: absolute;
  top: 50%;
  right: 34px;
  transform: translateY(-50%);
  z-index: 7;
  width: 372px;
  max-width: calc(100% - 48px);
  max-height: calc(100% - 110px);
  overflow-y: auto;
  padding: 24px 26px 20px;
  border-radius: 20px;
  background: linear-gradient(165deg, rgba(22, 30, 48, 0.76), rgba(12, 17, 30, 0.84));
  border: 1px solid rgba(255, 232, 196, 0.18);
  backdrop-filter: blur(24px);
  box-shadow: 0 28px 70px rgba(0, 0, 0, 0.62), inset 0 1px 0 rgba(255, 236, 206, 0.22);
  user-select: text;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.letter-sheen {
  position: absolute;
  top: -1px;
  left: 18%;
  right: 18%;
  height: 2px;
  background: linear-gradient(90deg, transparent, rgba(255, 224, 168, 0.88), transparent);
  filter: blur(0.6px);
  pointer-events: none;
}

.letter-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.letter-meta {
  font-size: 0.76rem;
  letter-spacing: 0.04em;
  color: rgba(206, 214, 230, 0.72);
}
.letter-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.letter-hide {
  background: rgba(255, 224, 174, 0.1);
  border: 1px solid rgba(255, 224, 174, 0.24);
  border-radius: 999px;
  color: rgba(255, 236, 204, 0.88);
  font-size: 0.72rem;
  padding: 3px 10px;
  cursor: pointer;
  transition: background 0.18s ease, border-color 0.18s ease, color 0.18s ease;
}
.letter-hide:hover {
  background: rgba(255, 224, 174, 0.2);
  border-color: rgba(255, 224, 174, 0.48);
  color: #fff;
}
.letter-close {
  background: none;
  border: none;
  color: rgba(224, 224, 234, 0.56);
  font-size: 1.25rem;
  line-height: 1;
  cursor: pointer;
  padding: 2px 4px;
}
.letter-close:hover { color: #fff; }

.letter-dock-pill {
  position: absolute;
  right: 22px;
  bottom: 52px;
  z-index: 7;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px 6px 4px 12px;
  border-radius: 999px;
  background: rgba(14, 20, 36, 0.76);
  border: 1px solid rgba(255, 224, 174, 0.26);
  backdrop-filter: blur(16px);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
}
.dock-open {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: none;
  border: none;
  color: #fbead0;
  font-size: 0.76rem;
  cursor: pointer;
  padding: 2px 4px;
}
.dock-open em {
  font-style: normal;
  font-size: 0.68rem;
  color: rgba(255, 218, 162, 0.72);
}
.dock-open:hover { color: #fff; }
.dock-x {
  background: none;
  border: none;
  color: rgba(214, 222, 238, 0.55);
  font-size: 0.95rem;
  line-height: 1;
  cursor: pointer;
  padding: 2px 6px;
}
.dock-x:hover { color: #fff; }

.letter-anniv-tag {
  font-size: 0.72rem;
  color: #ffd79a;
  letter-spacing: 0.06em;
  margin-top: -6px;
}

.letter-quote {
  margin: 0;
  font-family: "Songti SC", "STSong", "Noto Serif SC", "SimSun", Georgia, serif;
  font-size: 1.14rem;
  line-height: 1.85;
  color: #fcf7ee;
  text-shadow: 0 0 18px rgba(255, 232, 194, 0.14);
}

.letter-block {
  padding-top: 13px;
  border-top: 1px solid rgba(255, 232, 198, 0.1);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.letter-sub {
  font-size: 0.72rem;
  letter-spacing: 0.08em;
  color: rgba(206, 214, 230, 0.58);
}
.letter-whisper {
  margin: 0;
  font-size: 0.88rem;
  line-height: 1.75;
  color: #f0d5aa;
}

.letter-echoes {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.echo-btn {
  width: 100%;
  display: flex;
  align-items: baseline;
  gap: 6px;
  text-align: left;
  background: rgba(255, 255, 255, 0.025);
  border: 1px solid transparent;
  border-radius: 10px;
  padding: 7px 9px;
  color: rgba(235, 232, 240, 0.86);
  font-size: 0.8rem;
  cursor: pointer;
  transition: background 0.18s ease, border-color 0.18s ease;
}
.echo-btn:hover {
  background: rgba(255, 214, 152, 0.1);
  border-color: rgba(255, 214, 152, 0.24);
  color: #fff8eb;
}
.echo-star { color: #ffd492; font-size: 0.74rem; flex: none; }
.echo-date { color: rgba(255, 230, 192, 0.85); white-space: nowrap; flex: none; }
.echo-sep { opacity: 0.4; flex: none; }
.echo-txt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.letter-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 6px;
  font-size: 0.7rem;
  color: rgba(192, 200, 218, 0.52);
}
.letter-forget {
  background: none;
  border: none;
  color: rgba(214, 160, 160, 0.58);
  font-size: 0.7rem;
  cursor: pointer;
  padding: 2px 4px;
}
.letter-forget:hover { color: #f5aaaa; }

.sky-timeline-wrap {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 5;
  padding: 14px 28px 14px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  pointer-events: none;
}

.sky-hairline-track {
  pointer-events: auto;
  position: relative;
  width: min(86%, 920px);
  height: 14px;
  display: flex;
  align-items: center;
  cursor: ew-resize;
}
.sky-hairline-track::before {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(216, 228, 248, 0.24) 10%, rgba(216, 228, 248, 0.24) 90%, transparent);
}
.sky-hairline-fill {
  position: relative;
  height: 1px;
  background: linear-gradient(90deg, rgba(164, 190, 236, 0.28), rgba(255, 224, 174, 0.72));
  box-shadow: 0 0 8px rgba(255, 218, 158, 0.45);
}
.sky-hairline-dot {
  position: absolute;
  top: 50%;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  transform: translate(-50%, -50%);
  background: #fff4de;
  box-shadow: 0 0 12px rgba(255, 216, 152, 0.9);
}

.sky-timeline-caption {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 0.72rem;
  letter-spacing: 0.1em;
  color: rgba(216, 224, 240, 0.64);
  pointer-events: auto;
}
.sky-return-now {
  background: none;
  border: 1px solid rgba(255, 220, 168, 0.32);
  border-radius: 999px;
  padding: 1px 9px;
  color: #ffe2b4;
  font-size: 0.68rem;
  cursor: pointer;
}
.sky-return-now:hover { background: rgba(255, 214, 150, 0.14); }

.letter-slide-enter-active,
.letter-slide-leave-active {
  transition: opacity 0.28s ease, transform 0.32s cubic-bezier(0.22, 1, 0.36, 1);
}
.letter-slide-enter-from,
.letter-slide-leave-to {
  opacity: 0;
  transform: translate(18px, -50%);
}

.drawer-fade-enter-active,
.drawer-fade-leave-active {
  transition: opacity 0.2s ease, transform 0.22s ease;
}
.drawer-fade-enter-from,
.drawer-fade-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}
</style>
