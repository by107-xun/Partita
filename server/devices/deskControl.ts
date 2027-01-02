import fs from "node:fs";
import path from "node:path";
import { BRAIN_PORT } from "../../shared/protocol";
import { dataPath } from "../paths";
import { registerDeviceManifest } from "./manifest";
import {
  closeDeskOnSecondaryDisplay,
  detectExtendedDisplayEnv,
  ensureVirtualDisplayHost,
  isDeskWindowRunning,
  launchDeskOnSecondaryDisplay,
  setWindowsDisplayMode,
  type ExtendedDisplayEnv,
  type PreferredDisplaySpec,
  type VirtualDisplayBootResult,
} from "./pcDeck";
import type { SmartHomeLiveDevice } from "./smartHomeFuzzy";

export type DeskDisplayMode = "normal" | "dim" | "blackout" | "hide_panel" | "display_off";
export type DeskThemeMode = "auto" | "dark" | "day";
export type DeskHeroWidget = "clock" | "life" | "countdown" | "pomodoro" | "pet" | "biometrics" | "now_playing" | "photo";
export type DeskAmbientWidget = "clock" | "countdown" | "whisper" | "blackout";

export const DESK_HERO_WIDGETS: ReadonlyArray<{ id: DeskHeroWidget; label: string; sub: string }> = [
  { id: "clock", label: "极简时钟", sub: "大字时间与遥测" },
  { id: "life", label: "暖心生活卡", sub: "问候、节气与生活关怀" },
  { id: "now_playing", label: "正在播放", sub: "实时媒体与切歌" },
  { id: "countdown", label: "下一件倒计时", sub: "紧迫待办倒数" },
  { id: "pomodoro", label: "专注番茄钟", sub: "25/45m 计时器" },
  { id: "pet", label: "桌宠陪伴卡", sub: "心情精力与念头" },
  { id: "biometrics", label: "体征环境仪", sub: "心率腕温与照度" },
  { id: "photo", label: "桌搭相框", sub: "自定义图与短句" },
];

export const DESK_AMBIENT_WIDGETS: ReadonlyArray<{ id: DeskAmbientWidget; label: string; sub: string }> = [
  { id: "clock", label: "极暗时钟", sub: "默认防烧屏大时钟" },
  { id: "whisper", label: "微光短句", sub: "桌宠悄悄话或座右铭" },
  { id: "countdown", label: "极暗倒计时", sub: "下个日程一眼看清" },
  { id: "blackout", label: "纯黑熄屏", sub: "AMOLED 物理全灭" },
];

export interface DeskWidgetPrefs {
  heroWidget: DeskHeroWidget;
  ambientWidget: DeskAmbientWidget;
  customQuote: string;
}

export interface DeskPinnedNotice {
  text: string;
  at: number;
  expiresAt: number;
}

export interface DeskPinnedQr {
  flowId: string;
  title: string;
  subtitle: string;
  qrDataUrl: string;
  at: number;
  expiresAt: number;
}

export interface DeskControlState {
  mode: DeskDisplayMode;
  theme: DeskThemeMode;
  heroWidget: DeskHeroWidget;
  ambientWidget: DeskAmbientWidget;
  customQuote: string;
  rev: number;
  updatedAt: number;
  pinnedNotice: DeskPinnedNotice | null;
  pinnedQr: DeskPinnedQr | null;
}

export const DESK_DEVICE_KEY = "builtin:desk_screen";
export const DESK_DEVICE_ALIAS = "桌面副屏";
export const DESK_MODE_ENTITY_ID = "select.partita_desk_mode";
export const DESK_POWER_ENTITY_ID = "switch.partita_desk_power";

export const DESK_MODE_OPTIONS: readonly DeskDisplayMode[] = [
  "normal",
  "dim",
  "blackout",
  "hide_panel",
  "display_off",
] as const;

export const DESK_MODE_LABELS: Record<DeskDisplayMode, string> = {
  normal: "常亮中控",
  dim: "极暗时钟",
  blackout: "纯黑熄屏",
  hide_panel: "收起面板",
  display_off: "断开副屏",
};

const DESK_MODE_REVERSE_MAP: Record<string, DeskDisplayMode> = {
  normal: "normal",
  常亮中控: "normal",
  常亮: "normal",
  打开: "normal",
  亮屏: "normal",
  dim: "dim",
  极暗时钟: "dim",
  暗屏: "dim",
  屏保: "dim",
  blackout: "blackout",
  纯黑熄屏: "blackout",
  熄屏: "blackout",
  黑屏: "blackout",
  hide_panel: "hide_panel",
  收起面板: "hide_panel",
  腾出副屏: "hide_panel",
  display_off: "display_off",
  断开副屏: "display_off",
  仅电脑屏: "display_off",
};

const VALID_HERO = new Set<DeskHeroWidget>(["clock", "life", "countdown", "pomodoro", "pet", "biometrics", "now_playing", "photo"]);
const VALID_AMBIENT = new Set<DeskAmbientWidget>(["clock", "countdown", "whisper", "blackout"]);
const PERSIST_MODES = new Set<DeskDisplayMode>(["normal", "dim", "blackout"]);
const VALID_THEMES = new Set<DeskThemeMode>(["auto", "dark", "day"]);

interface PersistedDeskPrefs extends DeskWidgetPrefs {
  lastMode?: DeskDisplayMode;
  theme?: DeskThemeMode;
  preferredDisplay?: PreferredDisplaySpec | null;
}

function deskPrefsPath(): string {
  return dataPath("desk-prefs.json");
}

function normalizePreferredDisplay(raw: unknown): PreferredDisplaySpec | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const deviceName = typeof o.deviceName === "string" ? o.deviceName.trim().slice(0, 64) : "";
  const width = typeof o.width === "number" && Number.isFinite(o.width) && o.width > 0 ? Math.round(o.width) : undefined;
  const height = typeof o.height === "number" && Number.isFinite(o.height) && o.height > 0 ? Math.round(o.height) : undefined;
  if (!deviceName && (!width || !height)) return null;
  return {
    ...(deviceName ? { deviceName } : {}),
    ...(width && height ? { width, height } : {}),
  };
}

function loadDeskPrefsFromDisk(): PersistedDeskPrefs {
  const def: PersistedDeskPrefs = { heroWidget: "clock", ambientWidget: "clock", customQuote: "", lastMode: "normal", theme: "auto", preferredDisplay: null };
  if (process.env.NODE_TEST_CONTEXT) return def;
  try {
    const raw = JSON.parse(fs.readFileSync(deskPrefsPath(), "utf8")) as Partial<PersistedDeskPrefs>;
    return {
      heroWidget: raw.heroWidget && VALID_HERO.has(raw.heroWidget) ? raw.heroWidget : "clock",
      ambientWidget: raw.ambientWidget && VALID_AMBIENT.has(raw.ambientWidget) ? raw.ambientWidget : "clock",
      customQuote: typeof raw.customQuote === "string" ? raw.customQuote.trim().slice(0, 80) : "",
      lastMode: raw.lastMode && PERSIST_MODES.has(raw.lastMode) ? raw.lastMode : "normal",
      theme: raw.theme && VALID_THEMES.has(raw.theme) ? raw.theme : "auto",
      preferredDisplay: normalizePreferredDisplay(raw.preferredDisplay),
    };
  } catch {
    return def;
  }
}

function saveDeskPrefsToDisk(prefs: PersistedDeskPrefs): void {
  if (process.env.NODE_TEST_CONTEXT) return;
  try {
    const p = deskPrefsPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(prefs, null, 2), "utf8");
  } catch {  }
}

const bootPrefs = loadDeskPrefsFromDisk();

let state: DeskControlState = {
  mode: bootPrefs.lastMode ?? "normal",
  theme: bootPrefs.theme ?? "auto",
  heroWidget: bootPrefs.heroWidget,
  ambientWidget: bootPrefs.ambientWidget,
  customQuote: bootPrefs.customQuote,
  rev: 1,
  updatedAt: Date.now(),
  pinnedNotice: null,
  pinnedQr: null,
};

let preferredDisplay: PreferredDisplaySpec | null = bootPrefs.preferredDisplay ?? null;

export function getPreferredDeskDisplay(): PreferredDisplaySpec | null {
  return preferredDisplay ? { ...preferredDisplay } : null;
}

export function setPreferredDeskDisplay(spec: PreferredDisplaySpec | null): PreferredDisplaySpec | null {
  preferredDisplay = normalizePreferredDisplay(spec);
  saveDeskPrefsToDisk({
    heroWidget: state.heroWidget,
    ambientWidget: state.ambientWidget,
    customQuote: state.customQuote,
    lastMode: PERSIST_MODES.has(state.mode) ? state.mode : "normal",
    theme: state.theme,
    preferredDisplay,
  });
  return getPreferredDeskDisplay();
}

let modeBeforeQr: DeskDisplayMode | null = null;

let lastDeskPollAt = 0;
let cachedAvailable = false;
let manifestRegistered = false;
const deskControlListeners = new Set<(st: DeskControlState) => void>();

export function onDeskControlChange(fn: (st: DeskControlState) => void): () => void {
  deskControlListeners.add(fn);
  return () => { deskControlListeners.delete(fn); };
}

function emitDeskControlChange(st: DeskControlState): void {
  for (const fn of deskControlListeners) {
    try { fn(st); } catch {  }
  }
}

export function noteDeskScreenHeartbeat(now = Date.now()): void {
  lastDeskPollAt = now;
  cachedAvailable = true;
}

export function isDeskScreenActive(now = Date.now()): boolean {
  return cachedAvailable || (lastDeskPollAt > 0 && now - lastDeskPollAt < 24 * 3600_000);
}

export function isDeskScreenLiveNow(now = Date.now()): boolean {
  return (
    state.mode !== "display_off"
    && state.mode !== "hide_panel"
    && lastDeskPollAt > 0
    && now - lastDeskPollAt <= 25_000
  );
}

export function registerDeskScreenManifest(now = Date.now()): void {
  if (manifestRegistered) return;
  manifestRegistered = true;
  registerDeviceManifest(
    {
      id: "builtin.desk_screen",
      name: DESK_DEVICE_ALIAS,
      category: "pc",
      reachability: "local_lan",
      powerTier: "mains",
      pairing: "local_loopback",
      inputs: [{ id: "desk_touch", kind: "screen", label: "副屏触控交互" }],
      outputs: [{ id: "desk_display", kind: "screen_card", label: "AMOLED 桌面中控显示" }],
      actions: [
        { id: "set_mode", name: "切换副屏模式（常亮/暗屏/熄屏/收起/断开）", kind: "write", safety: "normal", readbackAction: "device_control" },
        { id: "set_theme", name: "切换副屏日夜主题", kind: "write", safety: "normal", readbackAction: "device_control" },
        { id: "pin_notice", name: "在副屏置顶提醒", kind: "write", safety: "normal", readbackAction: "device_control" },
      ],
      presenceProof: "live_telemetry",
      staleAfterMs: 30 * 60_000,
    },
    { now, persist: false },
  );
}

export function normalizeDeskMode(raw: string): DeskDisplayMode | null {
  const key = String(raw || "").trim();
  if (!key) return null;
  return DESK_MODE_REVERSE_MAP[key] ?? DESK_MODE_REVERSE_MAP[key.toLowerCase()] ?? null;
}

export function getDeskControlState(now = Date.now()): DeskControlState {
  if (state.pinnedNotice && state.pinnedNotice.expiresAt > 0 && now >= state.pinnedNotice.expiresAt) {
    state = { ...state, pinnedNotice: null };
  }
  if (state.pinnedQr && state.pinnedQr.expiresAt > 0 && now >= state.pinnedQr.expiresAt) {
    state = { ...state, pinnedQr: null };
  }
  return {
    ...state,
    pinnedNotice: state.pinnedNotice ? { ...state.pinnedNotice } : null,
    pinnedQr: state.pinnedQr ? { ...state.pinnedQr } : null,
  };
}

export function showDeskQrOverlay(
  qr: { flowId: string; title: string; subtitle: string; qrDataUrl: string; ttlMin?: number },
  now = Date.now(),
): DeskControlState {
  const ttlMin = Math.max(2, Math.min(30, Math.round(qr.ttlMin ?? 10)));
  const next: DeskControlState = { ...state };
  if ((next.mode === "dim" || next.mode === "blackout") && !modeBeforeQr) {
    modeBeforeQr = next.mode;
    next.mode = "normal";
  }
  next.pinnedQr = {
    flowId: qr.flowId,
    title: qr.title.slice(0, 60),
    subtitle: qr.subtitle.slice(0, 160),
    qrDataUrl: qr.qrDataUrl,
    at: now,
    expiresAt: now + ttlMin * 60_000,
  };
  next.rev = state.rev + 1;
  next.updatedAt = now;
  state = next;
  const snap = getDeskControlState(now);
  emitDeskControlChange(snap);
  return snap;
}

export function clearDeskQrOverlay(flowId?: string, now = Date.now()): DeskControlState {
  if (!state.pinnedQr) return getDeskControlState(now);
  if (flowId && state.pinnedQr.flowId !== flowId) return getDeskControlState(now);
  const next: DeskControlState = { ...state, pinnedQr: null };
  if (modeBeforeQr && next.mode === "normal") {
    next.mode = modeBeforeQr;
  }
  modeBeforeQr = null;
  next.rev = state.rev + 1;
  next.updatedAt = now;
  state = next;
  const snap = getDeskControlState(now);
  emitDeskControlChange(snap);
  return snap;
}

export function syncDeskLocalState(patch: { mode?: DeskDisplayMode; theme?: DeskThemeMode; clearNotice?: boolean }, now = Date.now()): DeskControlState {
  let changed = false;
  const next: DeskControlState = { ...state };
  if (patch.mode && patch.mode !== next.mode) {
    next.mode = patch.mode;
    changed = true;
  }
  if (patch.theme && patch.theme !== next.theme) {
    next.theme = patch.theme;
    changed = true;
  }
  if (patch.clearNotice && next.pinnedNotice) {
    next.pinnedNotice = null;
    changed = true;
  }
  if (changed) {
    next.updatedAt = now;
    state = next;
  }
  return getDeskControlState(now);
}

function defaultLoopbackDeskUrl(): string {
  const port = Number(process.env.PARTITA_BRAIN_PORT) || BRAIN_PORT;
  return `http://127.0.0.1:${port}/desk`;
}

export interface DeskControlProbe {
  detectEnv: (force?: boolean) => Promise<ExtendedDisplayEnv>;
  ensureHost?: (env: ExtendedDisplayEnv, opts?: { pairNew?: boolean }) => Promise<VirtualDisplayBootResult>;
  setDisplayMode: (mode: "extend" | "internal") => Promise<{ ok: boolean; message: string }>;
  isWindowRunning: () => Promise<boolean>;
  launchWindow: (url: string, pref?: PreferredDisplaySpec | null) => Promise<{ ok: boolean; message: string }>;
  closeWindow: () => Promise<{ ok: boolean; message: string }>;
  pollWaitMs?: number;
}

const DEFAULT_DESK_PROBE: DeskControlProbe = {
  detectEnv: detectExtendedDisplayEnv,
  ensureHost: ensureVirtualDisplayHost,
  setDisplayMode: setWindowsDisplayMode,
  isWindowRunning: isDeskWindowRunning,
  launchWindow: launchDeskOnSecondaryDisplay,
  closeWindow: closeDeskOnSecondaryDisplay,
  pollWaitMs: 1500,
};

let pendingDeskOnboardingAt = 0;
const ONBOARDING_FOLLOWUP_TTL_MS = 10 * 60_000;

function buildDeskOfflineDiagnosis(
  env: ExtendedDisplayEnv,
  boot: VirtualDisplayBootResult | null,
): { label: string; message: string } {
  const prefix = boot?.note ? `${boot.note}，但` : "";
  if (boot?.adbUnauthorized) {
    if (boot.adbUnauthorizedWireless) {
      return {
        label: "需要授权",
        message: "已在局域网无线扫到平板，但平板正在等待确认调试授权：请点亮平板屏幕并点击「始终允许 USB 调试」，点完跟我说「好了」就能自动拉起副屏",
      };
    }
    return {
      label: "需要授权",
      message: "检测到新平板已经插上数据线了，请在平板屏幕上点一下「始终允许 USB 调试」，点完直接跟我说「好了」就能自动连上",
    };
  }
  if (boot?.usbPortableWithoutAdb) {
    return {
      label: "待接入副屏",
      message: "检测到新平板已通过数据线连到电脑，但还没开启 USB 调试（电脑暂时没法自动配对）：① 想要以后一句「连接副屏」全自动拉起，请在平板「设置 → 关于平板 → 连点 7 次版本号 → 开发者选项」打开「USB 调试」，开完说「好了」；② 或者不想开调试，直接在平板装 Spacedesk 点一下本机，或用平板浏览器扫控制台「连接 → 桌面副屏」二维码也能立刻用",
    };
  }
  if (!env.spacedeskInstalled && !env.superDisplayInstalled) {
    return {
      label: "待接入副屏",
      message: `${prefix}当前还没检测到新的外接屏幕或平板：① 如果是外接显示器/便携屏，插好 HDMI/Type-C 视频线后跟我说「插好了」就能立刻铺开；② 如果是新平板，用数据线插到电脑上（弹出「允许 USB 调试」点允许）后说「插好了」，我会自动帮你开无线通道并拉起副屏中控`,
    };
  }
  if (env.spacedeskInstalled && env.spacedeskServiceRunning === false) {
    return {
      label: "副屏未连接",
      message: `${prefix}电脑端 Spacedesk 服务未运行且自动启动失败（可能需要管理员权限启动 spacedeskService），当前只有 1 块主屏`,
    };
  }
  if (env.spacedeskInstalled && env.spacedeskListening === false) {
    return {
      label: "副屏未连接",
      message: `${prefix}电脑端 Spacedesk 服务在跑但未监听 28252 端口（驱动开关可能被关闭），请检查 Spacedesk 控制台开关`,
    };
  }
  if ((env.spacedeskClientCount ?? 0) > 0) {
    return {
      label: "副屏未连接",
      message: `${prefix}平板已连入 Spacedesk（28252 已连接），但 Windows 仍只识别到 1 块主屏，请检查 Windows 显示设置是否把第二屏设为了断开`,
    };
  }
  if (boot?.adbWokeDevice) {
    return {
      label: "副屏未连接",
      message: `${prefix}等待平板客户端连入超时，Windows 仍只检测到 1 块主屏；请在平板 Spacedesk 里点一下本机 IP 连接`,
    };
  }
  return {
    label: "待接入副屏",
    message: `${prefix}当前没检测到已连接的副屏或可唤醒的平板（电脑端 Spacedesk 已在后台就绪）：① 如果是便携屏/外接显示器，插好视频线后说「插好了」即可直接铺开；② 如果是新平板或重启过的平板，用数据线插一下电脑（若弹出「允许 USB 调试」点始终允许），插好后跟我说「插好了」，剩下的无线唤醒通道和副屏连接我全自动帮你配好`,
  };
}

export function _resetDeskControlForTest(): void {
  lastDeskPollAt = 0;
  cachedAvailable = false;
  pendingDeskOnboardingAt = 0;
  modeBeforeQr = null;
  preferredDisplay = null;
  state = { ...state, mode: "normal", rev: 1, pinnedNotice: null, pinnedQr: null };
}

export async function applyDeskControl(
  cmd: {
    mode?: DeskDisplayMode;
    theme?: DeskThemeMode;
    heroWidget?: DeskHeroWidget;
    ambientWidget?: DeskAmbientWidget;
    customQuote?: string;
    notice?: string | null;
    noticeMinutes?: number;
    deskUrl?: string;
    displayIndex?: number;
    pairNew?: boolean;
    fromAutoScene?: boolean;
  },
  now = Date.now(),
  probe: DeskControlProbe = DEFAULT_DESK_PROBE,
): Promise<{ ok: boolean; skippedOffline?: boolean; state: DeskControlState; message: string; label: string }> {
  registerDeskScreenManifest(now);
  const next: DeskControlState = { ...state };
  const notes: string[] = [];
  let prefsDirty = false;

  if (cmd.heroWidget && VALID_HERO.has(cmd.heroWidget)) {
    next.heroWidget = cmd.heroWidget;
    prefsDirty = true;
    const label = DESK_HERO_WIDGETS.find((w) => w.id === cmd.heroWidget)?.label ?? cmd.heroWidget;
    notes.push(`副屏主组件已切换为「${label}」`);
  }
  if (cmd.ambientWidget && VALID_AMBIENT.has(cmd.ambientWidget)) {
    next.ambientWidget = cmd.ambientWidget;
    prefsDirty = true;
    const label = DESK_AMBIENT_WIDGETS.find((w) => w.id === cmd.ambientWidget)?.label ?? cmd.ambientWidget;
    notes.push(`暗屏屏保已切换为「${label}」`);
  }
  if (cmd.customQuote !== undefined) {
    next.customQuote = String(cmd.customQuote || "").trim().slice(0, 80);
    prefsDirty = true;
    notes.push(next.customQuote ? `已更新微光短句「${next.customQuote}」` : "已恢复默认桌宠微光短句");
  }
  if (prefsDirty) {
    saveDeskPrefsToDisk({
      heroWidget: next.heroWidget,
      ambientWidget: next.ambientWidget,
      customQuote: next.customQuote,
      lastMode: PERSIST_MODES.has(next.mode) ? next.mode : "normal",
      theme: next.theme,
      preferredDisplay,
    });
  }

  if (cmd.theme && cmd.theme !== "auto") {
    next.theme = cmd.theme;
    notes.push(cmd.theme === "day" ? "已切到白天浅色主题" : "已切到暗夜 AMOLED 主题");
  }

  if (cmd.notice !== undefined) {
    if (cmd.notice === null || !cmd.notice.trim()) {
      next.pinnedNotice = null;
      notes.push("已清除副屏置顶提醒");
    } else {
      const clean = cmd.notice.trim().slice(0, 120);
      const ttlMin = Math.max(2, Math.min(240, Math.round(cmd.noticeMinutes ?? 45)));
      next.pinnedNotice = { text: clean, at: now, expiresAt: now + ttlMin * 60_000 };
      if (next.mode === "blackout" || next.mode === "dim") {
        next.mode = "normal";
      }
      notes.push(`已在副屏置顶提醒「${clean}」`);
    }
  }

  if (cmd.mode) {
    const targetMode = cmd.mode;
    const panelAlreadyLive =
      state.mode !== "display_off"
      && state.mode !== "hide_panel"
      && lastDeskPollAt > 0
      && now - lastDeskPollAt <= 15_000;

    if (targetMode === "display_off") {
      const env = await probe.detectEnv(true);
      const secondaries = env.displays.filter((d) => !d.primary);
      if (!panelAlreadyLive && !env.hasSecondary) {
        return {
          ok: false,
          state: getDeskControlState(now),
          label: "副屏未连接",
          message: "当前没有检测到已连接的扩展副屏，无需断开",
        };
      }
      if (secondaries.length >= 2) {
        await probe.closeWindow();
        next.mode = "hide_panel";
        notes.push(`检测到当前接了 ${secondaries.length} 块扩展副屏，为防误断其他显示器，已仅收起 Partita 副屏窗口（如需熄灭单块平板画面请说「把副屏熄屏」）`);
      } else {
        await probe.closeWindow();
        const sw = await probe.setDisplayMode("internal");
        if (!sw.ok) {
          return { ok: false, state: getDeskControlState(now), label: "断开失败", message: sw.message };
        }
        next.mode = "display_off";
        notes.push("已断开扩展副屏输出（平板已熄屏，鼠标不会再滑出右侧）");
      }
    } else if (targetMode === "hide_panel") {
      if (!panelAlreadyLive) {
        const env = await probe.detectEnv(true);
        if (!env.hasSecondary) {
          return {
            ok: false,
            state: getDeskControlState(now),
            label: "副屏未连接",
            message: "当前没有检测到已连接的扩展副屏",
          };
        }
      }
      const cl = await probe.closeWindow();
      next.mode = "hide_panel";
      notes.push(cl.ok ? "已收起副屏中控面板，平板保留为普通 Windows 扩展副屏" : cl.message);
    } else {
      let browserDeskBooted = false;
      if (!panelAlreadyLive && cmd.fromAutoScene && !cmd.pairNew) {
        const env = await probe.detectEnv(false);
        if (!env.hasSecondary) {
          next.mode = targetMode;
          next.rev = state.rev + 1;
          next.updatedAt = now;
          state = next;
          const snap = getDeskControlState(now);
          emitDeskControlChange(snap);
          return {
            ok: true,
            skippedOffline: true,
            state: snap,
            label: `已静默记下「${DESK_MODE_LABELS[targetMode]}」`,
            message: "副屏当前未连接，已静默同步目标模式（未唤醒离线平板）",
          };
        }
      }
      if (!panelAlreadyLive || cmd.pairNew) {
        let env = await probe.detectEnv(true);
        let boot: VirtualDisplayBootResult | null = null;
        if ((!env.hasSecondary || cmd.pairNew) && probe.ensureHost) {
          boot = await probe.ensureHost(env, { pairNew: cmd.pairNew === true });
          if (boot.serviceStarted || boot.launchedTray || boot.adbWokeDevice) {
            env = await probe.detectEnv(true);
          }
        }
        if (boot?.launchedBrowserDesk) {
          browserDeskBooted = true;
          pendingDeskOnboardingAt = 0;
          const devName = boot.adbDeviceModel ? `新平板「${boot.adbDeviceModel}」` : "新平板";
          notes.push(
            `已识别${devName}${boot.adbProvisionedWireless ? "并自动开启无线唤醒通道（现在可拔数据线）" : ""}，直接在平板浏览器打开了 Partita 副屏中控；以后如果想把它当成能拖窗口的 Windows 扩展副屏，在平板装个 Spacedesk 再说「连接副屏」就能自动切换`,
          );
        } else {
          const canTryExtend =
            !env.hasSecondary
            && !boot?.adbUnauthorized
            && !boot?.usbPortableWithoutAdb
            && (
              state.mode === "display_off"
              || cmd.pairNew === true
              || env.spacedeskInstalled
              || env.superDisplayInstalled
              || (env.spacedeskClientCount ?? 0) > 0
              || boot?.adbWokeDevice === true
              || boot?.serviceStarted === true
            );
          if (canTryExtend) {
            let extendedAfterClient = (env.spacedeskClientCount ?? 0) > 0;
            await probe.setDisplayMode("extend");
            env = await probe.detectEnv(false);
            const waitMs = probe.pollWaitMs ?? 1500;
            const maxPolls = (boot?.adbWokeDevice || boot?.serviceStarted || (env.spacedeskClientCount ?? 0) > 0) ? 6 : 0;
            for (let i = 0; !env.hasSecondary && i < maxPolls; i++) {
              if (waitMs > 0) await new Promise<void>((r) => setTimeout(r, waitMs));
              env = await probe.detectEnv(true);
              if (!env.hasSecondary && !extendedAfterClient && (env.spacedeskClientCount ?? 0) > 0) {
                extendedAfterClient = true;
                await probe.setDisplayMode("extend");
                env = await probe.detectEnv(false);
              }
            }
          }
          if (!env.hasSecondary) {
            const diag = buildDeskOfflineDiagnosis(env, boot);
            if (diag.label === "需要授权" || diag.label === "待接入副屏") {
              pendingDeskOnboardingAt = now;
            }
            return {
              ok: false,
              state: getDeskControlState(now),
              label: diag.label,
              message: diag.message,
            };
          }
          pendingDeskOnboardingAt = 0;
          if (boot?.note) notes.push(boot.note);
          const targetPref: PreferredDisplaySpec | null = cmd.displayIndex
            ? { ...(preferredDisplay ?? {}), displayIndex: cmd.displayIndex }
            : preferredDisplay;
          const running = await probe.isWindowRunning();
          if (!running || cmd.displayIndex) {
            if (running && cmd.displayIndex) await probe.closeWindow();
            const launched = await probe.launchWindow(cmd.deskUrl || defaultLoopbackDeskUrl(), targetPref);
            if (!launched.ok) {
              return {
                ok: false,
                state: getDeskControlState(now),
                label: "副屏启动失败",
                message: launched.message,
              };
            }
          }
        }
      }
      next.mode = targetMode;
      if (!browserDeskBooted) {
        if (targetMode === "normal") notes.push("已唤醒并恢复桌面副屏中控");
        else if (targetMode === "dim") notes.push("已把桌面副屏切到极暗 AMOLED 时钟屏保");
        else if (targetMode === "blackout") notes.push("已把桌面副屏切到纯黑熄屏（AMOLED 不发光，轻点或喊我秒醒）");
      }
    }
  }

  const prevMode = state.mode;
  const prevTheme = state.theme;
  next.rev = state.rev + 1;
  next.updatedAt = now;
  state = next;
  if ((next.mode !== prevMode && PERSIST_MODES.has(next.mode)) || next.theme !== prevTheme) {
    saveDeskPrefsToDisk({
      heroWidget: next.heroWidget,
      ambientWidget: next.ambientWidget,
      customQuote: next.customQuote,
      lastMode: PERSIST_MODES.has(next.mode) ? next.mode : "normal",
      theme: next.theme,
      preferredDisplay,
    });
  }
  cachedAvailable = true;
  const snap = getDeskControlState(now);
  emitDeskControlChange(snap);

  const label = cmd.mode
    ? `切换为「${DESK_MODE_LABELS[cmd.mode]}」`
    : cmd.theme && cmd.theme !== "auto"
      ? (cmd.theme === "day" ? "切到白天模式" : "切到暗夜模式")
      : cmd.notice
        ? "置顶提醒"
        : "更新状态";

  return {
    ok: true,
    state: snap,
    label,
    message: notes.join("；") || `桌面副屏当前为「${DESK_MODE_LABELS[next.mode]}」`,
  };
}

export async function buildDeskLiveDeviceSnapshot(now = Date.now()): Promise<SmartHomeLiveDevice | null> {
  const env = await detectExtendedDisplayEnv(false);
  const available = env.hasSecondary || env.spacedeskInstalled || env.superDisplayInstalled || isDeskScreenActive(now);
  if (!available) return null;
  cachedAvailable = true;
  registerDeskScreenManifest(now);

  const cur = getDeskControlState(now);
  const powerOn = cur.mode === "normal" || cur.mode === "dim" || cur.mode === "hide_panel";
  return {
    deviceKey: DESK_DEVICE_KEY,
    alias: DESK_DEVICE_ALIAS,
    purpose: "桌面 AMOLED 硬件副屏（支持常亮中控 normal、极暗时钟 dim、纯黑熄屏 blackout、收起面板当普通副屏 hide_panel、断开扩展屏 display_off）",
    riskTier: "normal",
    entities: [
      {
        entityId: DESK_MODE_ENTITY_ID,
        domain: "select",
        friendlyName: "桌面副屏 显示模式",
        state: cur.mode,
        options: [...DESK_MODE_OPTIONS],
      },
      {
        entityId: DESK_POWER_ENTITY_ID,
        domain: "switch",
        friendlyName: "桌面副屏 开关",
        state: powerOn ? "on" : "off",
      },
    ],
  };
}

export async function buildDeskDeviceSummary(now = Date.now()): Promise<{
  deviceKey: string;
  alias: string;
  domains: string[];
  online: boolean;
  powerState: string;
  summary: string;
  quickSelect: { entityId: string; label: string; current: string; options: string[] };
} | null> {
  const env = await detectExtendedDisplayEnv(false);
  const available = env.hasSecondary || env.spacedeskInstalled || env.superDisplayInstalled || isDeskScreenActive(now);
  if (!available) return null;
  cachedAvailable = true;
  const cur = getDeskControlState(now);
  const powerOn = cur.mode === "normal" || cur.mode === "dim";
  const currentLabel = DESK_MODE_LABELS[cur.mode];
  return {
    deviceKey: DESK_DEVICE_KEY,
    alias: DESK_DEVICE_ALIAS,
    domains: ["switch", "select"],
    online: true,
    powerState: powerOn ? "on" : "off",
    summary: env.hasSecondary ? `${currentLabel} · 扩展副屏已连` : `${currentLabel} · 待连接`,
    quickSelect: {
      entityId: DESK_MODE_ENTITY_ID,
      label: "显示模式",
      current: currentLabel,
      options: ["常亮中控", "极暗时钟", "纯黑熄屏", "收起面板", "断开副屏"],
    },
  };
}

export interface ParsedDeskDirectCmd {
  mode?: DeskDisplayMode;
  theme?: DeskThemeMode;
  heroWidget?: DeskHeroWidget;
  ambientWidget?: DeskAmbientWidget;
  customQuote?: string;
  notice?: string | null;
  queryOnly?: boolean;
  pairNew?: boolean;
  displayIndex?: number;
}

const DESK_NOUN_RE = /(?:桌面副屏|平板副屏|扩展副屏|扩展屏|便携屏|外接屏|副屏|小副屏)/;
const NEW_DISPLAY_RE = /(?:新副屏|新平板|新屏幕|便携屏|外接屏|换(?:一?块|一?个|台)新?(?:平板|屏幕|副屏)|重新配对|配对新)/;
const ONBOARDING_FOLLOWUP_RE = /^(?:我?(?:已经?)?(?:插好了?|接好了?|接上了?|连好了?|连上(?:平板|屏幕|电脑)?了?|链接(?:平板|屏幕)?了?|点(?:了|完)?(?:始终)?允许了?|允许了|授权了|开(?:好|了)?(?:USB)?调试了?|装好了?)|好了|再试(?:一下|一次)?)[。！!~～]*$/;
const SCENE_GUARD_RE = /(?:以后|每当|每次|只要|如果|回来|回座|离开|离座|走的时候|的时候|睡着|入睡|场景|规则|自动化|打开了?控制台|开了控制台|没开控制台|没有打开控制台)/;

export function parseDeskDirectUtterance(raw: string, now = Date.now()): ParsedDeskDirectCmd | null {
  const text = String(raw || "").trim();
  if (!text || text.length > 90) return null;

  if (pendingDeskOnboardingAt > 0 && now - pendingDeskOnboardingAt <= ONBOARDING_FOLLOWUP_TTL_MS && ONBOARDING_FOLLOWUP_RE.test(text)) {
    return { mode: "normal", pairNew: true };
  }

  const isNewDisplayConnect = NEW_DISPLAY_RE.test(text) && /(?:连接|链接|连上|连一下|接入|配对|绑定|当副屏|做副屏|用起来|打开|接上|接个)/.test(text);
  if (!DESK_NOUN_RE.test(text) && !isNewDisplayConnect) return null;
  if (SCENE_GUARD_RE.test(text)) return null;

  const pinMatch =
    /(?:在|往|给)?(?:桌面副屏|平板副屏|副屏)(?:上)?(?:提醒我|显示|写上|挂上|置顶|放一条|记一下)[：:\s]*(.{2,60})$/.exec(text)
    || /把[「"“]?(.{2,50}?)[」"”]?(?:挂到|放到|显示在|置顶到)(?:桌面副屏|平板副屏|副屏)/.exec(text);
  if (pinMatch) {
    const content = pinMatch[1].trim().replace(/[。！!]+$/, "");
    if (content && !/^(?:打开|关闭|熄屏|暗屏|亮屏|白天|暗夜)$/.test(content)) {
      return { notice: content };
    }
  }
  if (/(?:清掉|清除|去掉|关掉|取消).{0,6}(?:副屏).{0,6}(?:提醒|置顶|提示)/.test(text)
    || /(?:副屏).{0,6}(?:提醒|置顶|提示).{0,6}(?:清掉|清除|去掉|关掉|取消)/.test(text)) {
    return { notice: null };
  }

  const dispMatch = /(?:第?\s*([2-9]|二|三|四|五|六)\s*(?:号|块|个)?(?:副)?屏)/.exec(text);
  if (dispMatch && /(?:开|放|切|铺|挪|移|显示|启动)/.test(text)) {
    const cnMap: Record<string, number> = { 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
    const idx = cnMap[dispMatch[1]] ?? Number(dispMatch[1]);
    if (idx >= 2 && idx <= 9) {
      return { mode: "normal", displayIndex: idx };
    }
  }

  const wantAmbientWidget = /(?:暗屏|屏保|息屏样式|熄屏样式|待机界面)/.test(text);
  const wantSwitchWidget = /(?:换成|改成|切到|切换成|切换为|设为|设成|显示|用)/.test(text);
  if (wantSwitchWidget) {
    let heroWidget: DeskHeroWidget | undefined;
    let ambientWidget: DeskAmbientWidget | undefined;
    if (/(?:正在播放|播放器|音乐卡|媒体卡|歌曲)/.test(text)) heroWidget = "now_playing";
    else if (/(?:番茄钟|专注计时|番茄)/.test(text)) heroWidget = "pomodoro";
    else if (/(?:桌宠卡|桌宠陪伴|陪伴卡|桌宠小窗)/.test(text)) heroWidget = "pet";
    else if (/(?:生活卡|生活关怀|暖心卡|今日关怀|节气卡)/.test(text)) heroWidget = "life";
    else if (/(?:体征|环境仪|心率卡|身体状态)/.test(text)) heroWidget = "biometrics";
    else if (/(?:相框|壁纸|自定义图|照片)/.test(text)) heroWidget = "photo";
    else if (/(?:倒计时|下一件事)/.test(text)) {
      if (wantAmbientWidget) ambientWidget = "countdown";
      else heroWidget = "countdown";
    } else if (/(?:微光短句|微光|短句|悄悄话|座右铭)/.test(text)) {
      ambientWidget = "whisper";
    } else if (/(?:极简时钟|大时钟|时钟组件)/.test(text)) {
      if (wantAmbientWidget) ambientWidget = "clock";
      else heroWidget = "clock";
    }
    if (heroWidget || ambientWidget) {
      return { ...(heroWidget ? { heroWidget } : {}), ...(ambientWidget ? { ambientWidget } : {}) };
    }
  }

  if (/(?:白天|浅色|亮色|日间|白色)/.test(text) && /(?:切|换|调|改|设|变|模式|主题)/.test(text)) {
    return { theme: "day" };
  }
  if (/(?:暗夜|深色|夜间|黑夜|黑色主题)/.test(text) && /(?:切|换|调|改|设|变|模式|主题)/.test(text)) {
    return { theme: "dark" };
  }

  if (/(?:彻底关|断开|停用|切回仅电脑|仅电脑屏|别让鼠标滑过去|关掉扩展)/.test(text)) {
    return { mode: "display_off" };
  }

  if (/(?:腾出来|腾出|收起|退下|退出中控|关掉面板|关掉中控|当普通副屏|拖窗口)/.test(text)) {
    return { mode: "hide_panel" };
  }

  if (/(?:暗屏|时钟屏保|屏保|调暗|暗一点|切时钟|省电模式)/.test(text)) {
    return { mode: "dim" };
  }

  if (/(?:熄屏|息屏|黑屏|关掉|关闭|关了|关一下|熄灭|灭屏)/.test(text) && !/(?:打开|开启|亮屏|唤醒|常亮)/.test(text)) {
    return { mode: "blackout" };
  }

  if (/(?:打开|开启|亮屏|点亮|唤醒|恢复|铺开|常亮|开一下|连上|连接|链接|连一下|接入|配对|绑定|重连|重新连|接上|接个|换个|换块|用起来)/.test(text)) {
    const pairNew = NEW_DISPLAY_RE.test(text) || /(?:配对|绑定|重新连)/.test(text);
    return { mode: "normal", ...(pairNew ? { pairNew: true } : {}) };
  }

  if (/(?:什么状态|状态|开着吗|关着吗|连着吗|在线吗|亮着吗)/.test(text)) {
    return { queryOnly: true };
  }

  return null;
}
