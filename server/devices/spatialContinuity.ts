import { phoneBluetoothView } from "./bluetooth";
import { getEnvironmentState } from "./envState";
import { healthSummaryView } from "./health";
import { getNightlySafetyNetView } from "../goals/nightlySafetyNet";
import { privacyOn } from "../privacy";
import { envState } from "../state/envState";
import { openTodos } from "../todos";

export type SpatialMode = "desk_active" | "desk_copilot" | "mobile_away" | "returning_home";
export type PrimaryDevice = "pc" | "desk_screen" | "phone" | "watch";
export type DeskScreenRole = "companion" | "copilot" | "ambient" | "welcome";

export interface SpatialSignals {
  now: number;
  pcFullscreen: boolean;
  pcActivity: string;
  pcActiveApp: string;
  pcIdleSec: number;
  seatState: string;
  seatVerified: boolean;
  awaySec: number;
  homeState: string;
  homeLabel: string;
  sleeping: boolean;
  watchOnWrist: boolean | null;
  carConnected?: boolean;
  openTodosCount: number;
  topTodoTitle: string;
  safetyNetPendingCount: number;
  privacyOn: boolean;
}

export interface SpatialHandoffState {
  lastMode: SpatialMode;
  awaySinceAt: number;
  returningUntilAt: number;
  lastWelcomeAt: number;
}

export interface SpatialContinuitySnapshot {
  mode: SpatialMode;
  modeLabel: string;
  primaryDevice: PrimaryDevice;
  pcPetQuiet: boolean;
  deskScreenRole: DeskScreenRole;
  mobileLead: boolean;
  headline: string;
  subline: string;
  awayMinutes: number;
  updatedAt: number;
}

export interface SpatialEvaluationResult {
  snapshot: SpatialContinuitySnapshot;
  nextState: SpatialHandoffState;
}

export const INITIAL_SPATIAL_HANDOFF_STATE: SpatialHandoffState = {
  lastMode: "desk_active",
  awaySinceAt: 0,
  returningUntilAt: 0,
  lastWelcomeAt: 0,
};

const AWAY_DESK_SEC = 15 * 60;
const MIN_AWAY_FOR_WELCOME_MS = 15 * 60_000;
const WELCOME_DISPLAY_MS = 10 * 60_000;
const WELCOME_COOLDOWN_MS = 30 * 60_000;

function trimLabel(raw: string, max = 26): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function buildWelcomeSubline(signals: SpatialSignals): string {
  if (signals.privacyOn) return "隐私模式已开启，已隐藏待办与消息明细";
  const parts: string[] = [];
  if (signals.openTodosCount > 0) {
    const top = trimLabel(signals.topTodoTitle, 20);
    parts.push(top ? `待办 ${signals.openTodosCount} 项（首项：${top}）` : `当前待办 ${signals.openTodosCount} 项`);
  } else {
    parts.push("当前暂无挂起待办");
  }
  if (signals.safetyNetPendingCount > 0) {
    parts.push(`夜间兜底 ${signals.safetyNetPendingCount} 条待核对`);
  }
  return parts.join(" · ");
}

function buildCopilotSubline(signals: SpatialSignals): string {
  const app = trimLabel(signals.pcActiveApp, 20) || (signals.pcActivity === "game" ? "全屏游戏" : "全屏沉浸");
  if (signals.privacyOn) return `${app} · 副屏静默护航（隐私模式）`;
  if (signals.openTodosCount > 0) {
    return `${app} · 静音托管 ${signals.openTodosCount} 项待办，不弹主屏打扰`;
  }
  return `${app} · 主屏桌宠已休眠省电，无紧急打扰`;
}

export function evaluateSpatialContinuity(
  signals: SpatialSignals,
  prev: SpatialHandoffState = INITIAL_SPATIAL_HANDOFF_STATE,
): SpatialEvaluationResult {
  const now = signals.now;
  const isAwayFromHome = signals.homeState === "away";
  const isLongAwayFromDesk = !signals.sleeping && signals.seatVerified && signals.seatState === "empty" && signals.awaySec >= AWAY_DESK_SEC;
  const isAway = isAwayFromHome || isLongAwayFromDesk;

  if (isAway) {
    const awaySinceAt = prev.awaySinceAt > 0
      ? prev.awaySinceAt
      : (isLongAwayFromDesk && signals.awaySec > 0 ? now - signals.awaySec * 1000 : now);
    const awayMinutes = Math.max(0, Math.floor((now - awaySinceAt) / 60_000));
    const primaryDevice: PrimaryDevice = signals.watchOnWrist ? "watch" : "phone";
    const placeHint = trimLabel(signals.homeLabel, 16);
    const subline = signals.privacyOn
      ? "PC 桌宠已静默省电，随身端保持基础提醒"
      : signals.carConnected
        ? `连着车机蓝牙（驾车/乘车中，自动静默免打扰）${placeHint ? ` · ${placeHint}` : ""}`
        : `${primaryDevice === "watch" ? "手表 + 手机" : "手机"}接管随身提醒与听记${placeHint ? `（${placeHint}）` : ""}`;
    return {
      snapshot: {
        mode: "mobile_away",
        modeLabel: "随身接管",
        primaryDevice,
        pcPetQuiet: true,
        deskScreenRole: "ambient",
        mobileLead: true,
        headline: isAwayFromHome ? "外出随身接管中" : "离座休眠 · 随身接管",
        subline,
        awayMinutes,
        updatedAt: now,
      },
      nextState: {
        lastMode: "mobile_away",
        awaySinceAt,
        returningUntilAt: 0,
        lastWelcomeAt: prev.lastWelcomeAt,
      },
    };
  }

  const inFullscreenCopilot = !signals.sleeping && (
    signals.pcFullscreen
    || (signals.pcActivity === "game" && signals.pcIdleSec < 300)
  );
  if (inFullscreenCopilot) {
    return {
      snapshot: {
        mode: "desk_copilot",
        modeLabel: "全屏副驾驶",
        primaryDevice: "desk_screen",
        pcPetQuiet: true,
        deskScreenRole: "copilot",
        mobileLead: false,
        headline: "全屏副驾驶 · 主屏免打扰",
        subline: buildCopilotSubline(signals),
        awayMinutes: 0,
        updatedAt: now,
      },
      nextState: {
        lastMode: "desk_copilot",
        awaySinceAt: 0,
        returningUntilAt: 0,
        lastWelcomeAt: prev.lastWelcomeAt,
      },
    };
  }

  const wasLongAway = prev.lastMode === "mobile_away"
    && prev.awaySinceAt > 0
    && (now - prev.awaySinceAt) >= MIN_AWAY_FOR_WELCOME_MS;
  const canTriggerWelcome = wasLongAway
    && !signals.sleeping
    && (prev.lastWelcomeAt === 0 || now - prev.lastWelcomeAt >= WELCOME_COOLDOWN_MS);
  const stillShowingWelcome = !signals.sleeping && prev.returningUntilAt > now;

  if (canTriggerWelcome || stillShowingWelcome) {
    const returningUntilAt = canTriggerWelcome ? now + WELCOME_DISPLAY_MS : prev.returningUntilAt;
    const lastWelcomeAt = canTriggerWelcome ? now : prev.lastWelcomeAt;
    return {
      snapshot: {
        mode: "returning_home",
        modeLabel: "欢迎回来",
        primaryDevice: "pc",
        pcPetQuiet: false,
        deskScreenRole: "welcome",
        mobileLead: false,
        headline: "欢迎回来 · 桌面已接管",
        subline: buildWelcomeSubline(signals),
        awayMinutes: 0,
        updatedAt: now,
      },
      nextState: {
        lastMode: "returning_home",
        awaySinceAt: 0,
        returningUntilAt,
        lastWelcomeAt,
      },
    };
  }

  const headline = signals.sleeping ? "夜间静默值守" : "桌面陪伴在线";
  const subline = signals.sleeping
    ? "检测到休眠时段，自动调低打扰与亮度"
    : signals.privacyOn
      ? "隐私模式已开启"
      : signals.openTodosCount > 0
        ? `当前有 ${signals.openTodosCount} 项待办进行中`
        : "桌面一切平稳，随时可以叫我";

  return {
    snapshot: {
      mode: "desk_active",
      modeLabel: signals.sleeping ? "静默值守" : "桌面陪伴",
      primaryDevice: "pc",
      pcPetQuiet: signals.sleeping,
      deskScreenRole: signals.sleeping ? "ambient" : "companion",
      mobileLead: false,
      headline,
      subline,
      awayMinutes: 0,
      updatedAt: now,
    },
    nextState: {
      lastMode: "desk_active",
      awaySinceAt: 0,
      returningUntilAt: 0,
      lastWelcomeAt: prev.lastWelcomeAt,
    },
  };
}

let liveHandoffState: SpatialHandoffState = { ...INITIAL_SPATIAL_HANDOFF_STATE };

export function getSpatialContinuitySnapshot(now = Date.now()): SpatialContinuitySnapshot {
  const env = getEnvironmentState(now);
  const health = healthSummaryView(now);
  const priv = privacyOn();
  const awaySec = env.seat.verifiedPhysical && env.seat.state === "empty" && env.seat.sinceAt > 0
    ? Math.max(0, Math.floor((now - env.seat.sinceAt) / 1000))
    : 0;
  const sleeping = env.activity === "sleep" || (health.ongoingSleepMin ?? 0) >= 10;
  const todos = openTodos(8);
  const safetyNet = (() => {
    try { return getNightlySafetyNetView(now); } catch { return { pendingCount: 0 }; }
  })();
  const envFresh = envState.envUpdatedAt > 0 && now - envState.envUpdatedAt < 3 * 60_000;
  const pcActiveApp = envFresh ? (envState.envCategory || envState.envLastApp || "") : "";
  const bt = phoneBluetoothView(now, priv);

  const result = evaluateSpatialContinuity(
    {
      now,
      pcFullscreen: envFresh && Boolean(envState.envFullscreen),
      pcActivity: env.activity,
      pcActiveApp,
      pcIdleSec: envFresh ? Math.max(0, envState.envIdleSec || 0) : 0,
      seatState: env.seat.state,
      seatVerified: env.seat.verifiedPhysical,
      awaySec,
      homeState: env.home.state,
      homeLabel: env.home.label,
      sleeping,
      watchOnWrist: health.onWrist ?? null,
      carConnected: bt.fresh && bt.carConnected,
      openTodosCount: todos.length,
      topTodoTitle: todos[0]?.what || "",
      safetyNetPendingCount: safetyNet.pendingCount ?? 0,
      privacyOn: priv,
    },
    liveHandoffState,
  );
  liveHandoffState = result.nextState;
  return result.snapshot;
}
