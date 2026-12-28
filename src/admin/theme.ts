import { computed, reactive, watch } from "vue";

export type ThemeMode = "dark" | "light" | "auto";

export interface AccentPreset {
  id: string;
  label: string;
  dark: string;
  light: string;
}

export const ACCENT_PRESETS: AccentPreset[] = [
  { id: "brass", label: "暖铜", dark: "#D9A86C", light: "#B87D3B" },
  { id: "celadon", label: "青瓷", dark: "#63B8A6", light: "#2D8A78" },
  { id: "sakura", label: "樱雾", dark: "#D98C9F", light: "#B85B74" },
  { id: "mist", label: "雾蓝", dark: "#7DA6D9", light: "#3D6FA8" },
  { id: "sage", label: "鼠尾草", dark: "#8DB584", light: "#4E7F47" },
  { id: "stone", label: "暖石", dark: "#C5B9A8", light: "#6E655A" },
];

export type BentoWidgetId = "pet" | "smarthome" | "life" | "todos" | "inbox" | "memory" | "pulse";

export interface BentoWidgetPref {
  id: BentoWidgetId;
  label: string;
  visible: boolean;
  wide: boolean;
}

const DEFAULT_BENTO: BentoWidgetPref[] = [
  { id: "pet", label: "桌宠状态", visible: true, wide: false },
  { id: "smarthome", label: "智能家居速控", visible: true, wide: false },
  { id: "life", label: "生活提醒", visible: true, wide: true },
  { id: "todos", label: "今日待办", visible: true, wide: true },
  { id: "inbox", label: "待你处理摘要", visible: true, wide: false },
  { id: "memory", label: "近期记忆", visible: true, wide: false },
  { id: "pulse", label: "今日用量与设备", visible: false, wide: true },
];

const THEME_KEY = "partita.console.appearance.v1";
const BENTO_KEY = "partita.console.bento.v1";

interface AppearanceState {
  mode: ThemeMode;
  accentId: string;
  customAccent: string;
  bgImage: string;
  bgOpacity: number;
  bgBlur: number;
  showRedDot: boolean;
}

function loadAppearance(): AppearanceState {
  try {
    const raw = localStorage.getItem(THEME_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<AppearanceState>;
      return {
        mode: p.mode === "light" || p.mode === "auto" ? p.mode : "dark",
        accentId: typeof p.accentId === "string" ? p.accentId : "brass",
        customAccent: typeof p.customAccent === "string" && /^#[0-9a-fA-F]{6}$/.test(p.customAccent) ? p.customAccent : "#D9A86C",
        bgImage: typeof p.bgImage === "string" ? p.bgImage : "",
        bgOpacity: typeof p.bgOpacity === "number" ? Math.min(0.45, Math.max(0.04, p.bgOpacity)) : 0.16,
        bgBlur: typeof p.bgBlur === "number" ? Math.min(24, Math.max(0, p.bgBlur)) : 8,
        showRedDot: p.showRedDot !== false,
      };
    }
  } catch {  }
  return {
    mode: "dark",
    accentId: "brass",
    customAccent: "#D9A86C",
    bgImage: "",
    bgOpacity: 0.16,
    bgBlur: 8,
    showRedDot: true,
  };
}

function loadBento(): BentoWidgetPref[] {
  try {
    const raw = localStorage.getItem(BENTO_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as BentoWidgetPref[];
      if (Array.isArray(parsed) && parsed.length) {
        const byId = new Map(parsed.map((w) => [w.id, w]));
        const merged: BentoWidgetPref[] = [];
        for (const w of parsed) {
          const def = DEFAULT_BENTO.find((d) => d.id === w.id);
          if (def) merged.push({ id: def.id, label: def.label, visible: w.visible !== false, wide: !!w.wide });
        }
        for (const def of DEFAULT_BENTO) {
          if (!byId.has(def.id)) merged.push({ ...def });
        }
        return merged;
      }
    }
  } catch {  }
  return DEFAULT_BENTO.map((w) => ({ ...w }));
}

export const appearance = reactive<AppearanceState>(loadAppearance());
export const bentoWidgets = reactive<BentoWidgetPref[]>(loadBento());

const mediaDark = typeof window !== "undefined" && window.matchMedia
  ? window.matchMedia("(prefers-color-scheme: dark)")
  : null;

const systemPrefersDark = reactive({ value: mediaDark ? mediaDark.matches : true });
if (mediaDark) {
  mediaDark.addEventListener?.("change", (ev) => { systemPrefersDark.value = ev.matches; });
}

export const resolvedTheme = computed<"dark" | "light">(() => {
  if (appearance.mode === "auto") return systemPrefersDark.value ? "dark" : "light";
  return appearance.mode;
});

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  const n = parseInt(clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean, 16);
  if (Number.isNaN(n)) return [217, 168, 108];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export const resolvedAccent = computed<string>(() => {
  if (appearance.accentId === "custom") return appearance.customAccent;
  const preset = ACCENT_PRESETS.find((p) => p.id === appearance.accentId) ?? ACCENT_PRESETS[0];
  return resolvedTheme.value === "light" ? preset.light : preset.dark;
});

export function applyAppearanceToDom(): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const theme = resolvedTheme.value;
  const accent = resolvedAccent.value;
  const [r, g, b] = hexToRgb(accent);
  const prevTheme = root.getAttribute("data-theme");
  if (prevTheme && prevTheme !== theme) {
    root.classList.add("theme-animating");
    window.setTimeout(() => root.classList.remove("theme-animating"), 420);
  }
  root.setAttribute("data-theme", theme);
  root.style.setProperty("--accent", accent);
  root.style.setProperty("--accent-rgb", `${r}, ${g}, ${b}`);
  root.style.setProperty("--accent-soft", `rgba(${r}, ${g}, ${b}, ${theme === "light" ? 0.14 : 0.20})`);
  root.style.setProperty("--accent-border", `rgba(${r}, ${g}, ${b}, ${theme === "light" ? 0.42 : 0.50})`);
  root.style.setProperty("--accent-glow", `rgba(${r}, ${g}, ${b}, ${theme === "light" ? 0.10 : 0.14})`);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  root.style.setProperty("--accent-ink", lum > 0.60 ? "#141518" : "#FAF9F6");
  root.style.setProperty("--cta-bg", accent);
  root.style.setProperty("--cta-ink", lum > 0.60 ? "#141518" : "#FAF9F6");
}

export function saveAppearance(): void {
  try {
    localStorage.setItem(THEME_KEY, JSON.stringify({
      mode: appearance.mode,
      accentId: appearance.accentId,
      customAccent: appearance.customAccent,
      bgImage: appearance.bgImage,
      bgOpacity: appearance.bgOpacity,
      bgBlur: appearance.bgBlur,
      showRedDot: appearance.showRedDot,
    }));
  } catch {
    try {
      localStorage.setItem(THEME_KEY, JSON.stringify({
        mode: appearance.mode,
        accentId: appearance.accentId,
        customAccent: appearance.customAccent,
        bgImage: "",
        bgOpacity: appearance.bgOpacity,
        bgBlur: appearance.bgBlur,
        showRedDot: appearance.showRedDot,
      }));
    } catch {  }
  }
}

export function saveBento(): void {
  try { localStorage.setItem(BENTO_KEY, JSON.stringify(bentoWidgets)); } catch {  }
}

export function resetBento(): void {
  bentoWidgets.splice(0, bentoWidgets.length, ...DEFAULT_BENTO.map((w) => ({ ...w })));
  saveBento();
}

export function moveBentoWidget(id: BentoWidgetId, delta: -1 | 1): void {
  const idx = bentoWidgets.findIndex((w) => w.id === id);
  if (idx < 0) return;
  const next = idx + delta;
  if (next < 0 || next >= bentoWidgets.length) return;
  const [item] = bentoWidgets.splice(idx, 1);
  bentoWidgets.splice(next, 0, item);
  saveBento();
}

export function toggleQuickTheme(): void {
  appearance.mode = resolvedTheme.value === "dark" ? "light" : "dark";
}

export async function compressImageFileToDataUrl(file: File, maxEdge = 1600, quality = 0.82): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas 不可用");
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL("image/jpeg", quality);
  } finally {
    URL.revokeObjectURL(url);
  }
}

watch(
  () => [appearance.mode, appearance.accentId, appearance.customAccent, appearance.bgImage, appearance.bgOpacity, appearance.bgBlur, appearance.showRedDot, systemPrefersDark.value],
  () => {
    applyAppearanceToDom();
    saveAppearance();
  },
  { immediate: true },
);
