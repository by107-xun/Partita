import fs from "node:fs";
import path from "node:path";
import { registerPresenceSource, type PresenceReading } from "../attention/signals";
import { dataPath } from "../paths";
import { clearCameraOthersPresent, clearRoomPresence, updateRoomPresence } from "../perception/roomPresence";
import { privacyOn } from "../privacy";
import { appParts } from "../timezone";

export type LightBand = "dark" | "dim" | "normal" | "bright" | "unknown";
export type SeatState = "owner" | "occupied" | "other" | "empty" | "unknown";
export type SeatSource = "camera_face" | "camera_desk" | "ha_presence" | "none";
export type HomeState = "at_home" | "away" | "unknown";
export type EnvActivityMode = "focus" | "game" | "meeting" | "class" | "relax" | "sleep" | "idle";
export type HourBucket = "morning" | "afternoon" | "evening" | "late_night";

export interface AmbientLightSnapshot {
  lux?: number;
  cameraLuma?: number;
  band: LightBand;
  source: "ha_sensor" | "camera" | "none";
  dimConfirmed?: boolean;
  cameraSamples?: number;
  updatedAt: number;
}

export interface SeatPresenceSnapshot {
  state: SeatState;
  source: SeatSource;
  verifiedPhysical: boolean;
  inputActive: boolean;
  remoteSuspected: boolean;
  lastFaceMissAt?: number;
  lastPhysicalPresentAt?: number;
  otherPersonLabel?: string;
  otherPersonKnown?: boolean;
  sinceAt: number;
  updatedAt: number;
}

export interface HomePresenceSnapshot {
  state: HomeState;
  changedAt: number;
  updatedAt: number;
  label: string;
}

export const DEFAULT_DESK_AREA = "书桌";
export const PRESET_DEVICE_AREAS = ["书桌", "卧室", "卫生间", "客厅", "玄关", "走廊", "厨房", "阳台"] as const;

export interface AreaPresenceSnapshot {
  state: SeatState;
  source: SeatSource;
  verifiedPhysical: boolean;
  sinceAt: number;
  updatedAt: number;
  lastPhysicalPresentAt?: number;
  personLabel?: string;
  knownPerson?: boolean;
}

export interface AreaEnvSnapshot {
  area: string;
  presence: AreaPresenceSnapshot;
  ambientLight: AmbientLightSnapshot;
  hasCamera: boolean;
}

export interface EnvironmentStateSnapshot {
  ambientLight: AmbientLightSnapshot;
  seat: SeatPresenceSnapshot;
  home: HomePresenceSnapshot;
  areas: Record<string, AreaEnvSnapshot>;
  activity: EnvActivityMode;
  consoleOpen: boolean;
  consoleChangedAt: number;
  phoneBatteryPct: number | null;
  audioPrivate: boolean;
  hourBucket: HourBucket;
  now: number;
}

export function inferAreaFromText(text: string): string {
  const s = String(text ?? "").trim();
  if (!s) return "";
  if (/(?:卫生间|厕所|洗手间|浴室|淋浴|马桶|卫浴|toilet|bathroom|restroom|washroom)/i.test(s)) return "卫生间";
  if (/(?:玄关|入户|门厅|进门|大门|entryway|foyer)/i.test(s)) return "玄关";
  if (/(?:走廊|过道|楼道|hallway|corridor)/i.test(s)) return "走廊";
  if (/(?:客厅|沙发|电视墙|living_?room)/i.test(s)) return "客厅";
  if (/(?:厨房|灶台|kitchen)/i.test(s)) return "厨房";
  if (/(?:阳台|晾衣|balcony)/i.test(s)) return "阳台";
  if (/(?:书桌|桌前|电脑桌|电脑位|工位|桌面|书房|desk|study|office)/i.test(s)) return "书桌";
  if (/(?:卧室|主卧|次卧|bedroom)/i.test(s)) return "卧室";
  return "";
}

export function getAreaEnv(env: EnvironmentStateSnapshot, area?: string): AreaEnvSnapshot | null {
  const key = (area ?? "").trim() || DEFAULT_DESK_AREA;
  return env.areas?.[key] ?? null;
}

const LIGHT_FRESH_MS = 15 * 60_000;
const SEAT_FRESH_MS = 20 * 60_000;
const OWNER_FRESH_MS = 2 * 60_000;
function isOwnerWindowFresh(seat: SeatPresenceSnapshot, now: number): boolean {
  return seat.verifiedPhysical && seat.state === "owner" && seat.source === "camera_face"
    && seat.updatedAt > 0 && now >= seat.updatedAt && now - seat.updatedAt <= OWNER_FRESH_MS;
}
export function isOwnerSeated(seat: SeatPresenceSnapshot, now: number): boolean {
  if (!isOwnerWindowFresh(seat, now)) return false;
  if (seat.lastFaceMissAt && seat.lastFaceMissAt >= seat.updatedAt) return false;
  return true;
}
const HOME_FRESH_MS = 60 * 60_000;
const CAMERA_LUMA_GAP_RESET_MS = 5 * 60_000;

export const CAMERA_DARK_MAX = 40;
export const CAMERA_DIM_MAX = 60;
export const CAMERA_RECOVER_NORMAL = 64;
export const CAMERA_NORMAL_MAX = 110;

let lightState: {
  lux?: number;
  luxAt: number;
  cameraLuma?: number;
  lumaRing: number[];
  dimStreak: number;
  cameraDimConfirmed: boolean;
  lumaAt: number;
} = { luxAt: 0, lumaRing: [], dimStreak: 0, cameraDimConfirmed: false, lumaAt: 0 };

let seatState: SeatPresenceSnapshot = {
  state: "unknown",
  source: "none",
  verifiedPhysical: false,
  inputActive: false,
  remoteSuspected: false,
  sinceAt: 0,
  updatedAt: 0,
};
let persistSeatEnabled = !process.env.NODE_TEST_CONTEXT;
const SEAT_PERSIST_MAX_AGE_MS = 25 * 60_000;

function seatStateFile(): string {
  return dataPath("env-seat-state.json");
}

function saveSeatStateToDisk(): void {
  if (!persistSeatEnabled) return;
  try {
    const p = seatStateFile();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify({
      state: seatState.state,
      source: seatState.source,
      verifiedPhysical: seatState.verifiedPhysical,
      sinceAt: seatState.sinceAt,
      updatedAt: seatState.updatedAt,
    }), "utf8");
  } catch {  }
}

(function restoreSeatStateFromDisk() {
  if (!persistSeatEnabled) return;
  try {
    const p = seatStateFile();
    if (!fs.existsSync(p)) return;
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<SeatPresenceSnapshot>;
    const now = Date.now();
    if (
      (raw.state === "occupied" || raw.state === "empty" || raw.state === "other")
      && typeof raw.updatedAt === "number"
      && raw.updatedAt > 0
      && raw.updatedAt <= now && now - raw.updatedAt <= SEAT_PERSIST_MAX_AGE_MS
      && typeof raw.sinceAt === "number"
      && raw.sinceAt > 0 && raw.sinceAt <= raw.updatedAt
    ) {
      seatState = {
        ...seatState,
        state: raw.state,
        source: raw.source === "camera_face" || raw.source === "camera_desk" || raw.source === "ha_presence" ? raw.source : "none",
        verifiedPhysical: raw.verifiedPhysical === true,
        sinceAt: raw.sinceAt,
        updatedAt: raw.updatedAt,
      };
    }
  } catch {  }
})();
let inputActiveState = { active: false, remoteApp: false, updatedAt: 0 };
let noFaceAt = 0;
let lastPhysicalPresentAt = 0;
let lastHaOccupiedAt = 0;
let consecutiveUnidentifiedOther = 0;
let lastUnidentifiedOtherAt = 0;
interface InternalAreaState {
  presence: AreaPresenceSnapshot;
  lux?: number;
  luxAt: number;
  hasCamera: boolean;
}
const areaStates = new Map<string, InternalAreaState>();
let homeState: HomePresenceSnapshot = { state: "unknown", changedAt: 0, updatedAt: 0, label: "" };
let activityMode: EnvActivityMode = "idle";
let consoleOpenState = false;
let consoleChangedAt = 0;
let phoneBatteryPct: number | null = null;
let audioPrivateState = false;
export type PresenceProbeReason = "pir" | "input" | "miss_recheck";
export interface PresenceProbeHint {
  reason: PresenceProbeReason;
  delayMs: number;
  followUpMs?: number;
}
const envChangeListeners = new Set<(now: number) => void>();
const presenceProbeListeners = new Set<(hint: PresenceProbeHint) => void>();
let lastProbeHintGlobalAt = 0;
let lastProbeHintByReason: Record<PresenceProbeReason, number> = { pir: 0, input: 0, miss_recheck: 0 };

export function onEnvStateSignificantChange(fn: (now: number) => void): () => void {
  envChangeListeners.add(fn);
  return () => { envChangeListeners.delete(fn); };
}

export function onPresenceProbeHint(fn: (hint: PresenceProbeHint) => void): () => void {
  presenceProbeListeners.add(fn);
  return () => { presenceProbeListeners.delete(fn); };
}

export function requestFastPresenceProbe(
  reason: PresenceProbeReason,
  now = Date.now(),
  opts?: { minCooldownMs?: number },
): boolean {
  if (privacyOn()) return false;
  if (presenceProbeListeners.size === 0) return false;
  if ((reason === "pir" || reason === "input") && isOwnerSeated(seatState, now)) {
    return false;
  }
  const defaultCooldown = reason === "input" ? 6_000 : 4_000;
  const reasonCooldown = Math.max(defaultCooldown, opts?.minCooldownMs ?? 0);
  if (lastProbeHintGlobalAt > 0 && now - lastProbeHintGlobalAt < 2_000) return false;
  if (lastProbeHintByReason[reason] > 0 && now - lastProbeHintByReason[reason] < reasonCooldown) return false;
  lastProbeHintGlobalAt = now;
  lastProbeHintByReason[reason] = now;
  const hint: PresenceProbeHint = reason === "pir"
    ? { reason, delayMs: 600, followUpMs: 2200 }
    : reason === "input"
      ? { reason, delayMs: 300, followUpMs: 2000 }
      : { reason, delayMs: 5000 };
  for (const fn of presenceProbeListeners) {
    try { fn(hint); } catch {  }
  }
  return true;
}

function emitEnvSignificantChange(now: number): void {
  for (const fn of envChangeListeners) {
    try { fn(now); } catch {  }
  }
}

export function _resetEnvStateForTest(): void {
  persistSeatEnabled = false;
  noFaceAt = 0;
  lastPhysicalPresentAt = 0;
  lastHaOccupiedAt = 0;
  areaStates.clear();
  lightState = { luxAt: 0, lumaRing: [], dimStreak: 0, cameraDimConfirmed: false, lumaAt: 0 };
  seatState = {
    state: "unknown",
    source: "none",
    verifiedPhysical: false,
    inputActive: false,
    remoteSuspected: false,
    sinceAt: 0,
    updatedAt: 0,
  };
  inputActiveState = { active: false, remoteApp: false, updatedAt: 0 };
  consecutiveUnidentifiedOther = 0;
  lastUnidentifiedOtherAt = 0;
  homeState = { state: "unknown", changedAt: 0, updatedAt: 0, label: "" };
  activityMode = "idle";
  consoleOpenState = false;
  consoleChangedAt = 0;
  phoneBatteryPct = null;
  audioPrivateState = false;
  lastProbeHintGlobalAt = 0;
  lastProbeHintByReason = { pir: 0, input: 0, miss_recheck: 0 };
  clearRoomPresence("camera_vision");
  clearCameraOthersPresent();
}

export function hourBucketOf(now = Date.now()): HourBucket {
  const h = appParts(now).hour;
  if (h >= 6 && h < 12) return "morning";
  if (h >= 12 && h < 18) return "afternoon";
  if (h >= 18 && h < 23) return "evening";
  return "late_night";
}

export function classifyLightBand(lux?: number, cameraLuma?: number): LightBand {
  if (typeof lux === "number" && Number.isFinite(lux)) {
    if (lux < 20) return "dark";
    if (lux < 65) return "dim";
    if (lux < 260) return "normal";
    return "bright";
  }
  if (typeof cameraLuma === "number" && Number.isFinite(cameraLuma)) {
    if (cameraLuma < CAMERA_DARK_MAX) return "dark";
    if (cameraLuma < CAMERA_DIM_MAX) return "dim";
    if (cameraLuma < CAMERA_NORMAL_MAX) return "normal";
    return "bright";
  }
  return "unknown";
}

function medianOf(nums: number[]): number {
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

export function noteCameraAmbientLuma(luma: number, now = Date.now()): void {
  if (!Number.isFinite(luma)) return;
  const prevDimConfirmed = lightState.cameraDimConfirmed;
  const prevBand = classifyLightBand(undefined, lightState.cameraLuma);
  const clamped = Math.max(0, Math.min(255, Math.round(luma)));
  if (lightState.lumaAt > 0 && now - lightState.lumaAt > CAMERA_LUMA_GAP_RESET_MS) {
    lightState.lumaRing = [];
    lightState.dimStreak = 0;
    lightState.cameraDimConfirmed = false;
  }
  lightState.lumaRing = [...lightState.lumaRing.slice(-2), clamped];
  const median = medianOf(lightState.lumaRing);
  lightState.cameraLuma = median;
  lightState.lumaAt = now;

  if (clamped < CAMERA_DIM_MAX) {
    lightState.dimStreak += 1;
  } else if (clamped >= CAMERA_RECOVER_NORMAL) {
    lightState.dimStreak = 0;
  }

  if (lightState.cameraDimConfirmed) {
    if (median >= CAMERA_RECOVER_NORMAL && lightState.dimStreak === 0) {
      lightState.cameraDimConfirmed = false;
    }
  } else if (median < CAMERA_DIM_MAX && lightState.dimStreak >= 2) {
    lightState.cameraDimConfirmed = true;
  }

  const nextBand = classifyLightBand(undefined, median);
  if (lightState.cameraDimConfirmed !== prevDimConfirmed || nextBand !== prevBand) {
    emitEnvSignificantChange(now);
  }
}

export function noteHaIlluminance(lux: number, now = Date.now()): void {
  if (!Number.isFinite(lux) || lux < 0) return;
  const prevBand = classifyLightBand(lightState.lux, undefined);
  lightState.lux = Math.round(lux * 10) / 10;
  lightState.luxAt = now;
  const nextBand = classifyLightBand(lightState.lux, undefined);
  if (nextBand !== prevBand) emitEnvSignificantChange(now);
}

function ensureAreaState(area: string): InternalAreaState {
  let st = areaStates.get(area);
  if (!st) {
    st = {
      presence: { state: "unknown", source: "none", verifiedPhysical: false, sinceAt: 0, updatedAt: 0 },
      luxAt: 0,
      hasCamera: area === DEFAULT_DESK_AREA,
    };
    areaStates.set(area, st);
  }
  return st;
}

export function setAreaHasCamera(area: string, hasCamera: boolean): void {
  const key = area.trim() || DEFAULT_DESK_AREA;
  if (key === DEFAULT_DESK_AREA) return;
  const st = ensureAreaState(key);
  st.hasCamera = Boolean(hasCamera);
}

export function noteAreaIlluminance(area: string, lux: number, now = Date.now()): void {
  if (!Number.isFinite(lux) || lux < 0) return;
  const key = area.trim() || DEFAULT_DESK_AREA;
  if (key === DEFAULT_DESK_AREA) {
    noteHaIlluminance(lux, now);
    return;
  }
  const st = ensureAreaState(key);
  const prevBand = classifyLightBand(st.lux, undefined);
  st.lux = Math.round(lux * 10) / 10;
  st.luxAt = now;
  const nextBand = classifyLightBand(st.lux, undefined);
  if (nextBand !== prevBand) emitEnvSignificantChange(now);
}

export function noteAreaPresence(
  area: string,
  next: SeatState,
  now = Date.now(),
  source: SeatSource = "ha_presence",
  personLabel = "",
  opts?: { knownPerson?: boolean; hasCamera?: boolean },
): void {
  if (!Number.isFinite(now)) return;
  const key = area.trim() || DEFAULT_DESK_AREA;
  if (key === DEFAULT_DESK_AREA) {
    noteSeatPresence(next, now, source, personLabel, opts);
    return;
  }
  const st = ensureAreaState(key);
  if (opts?.hasCamera || source === "camera_face") st.hasCamera = true;
  if (now < st.presence.updatedAt) return;
  const effectiveNext: SeatState = next === "owner" && source !== "camera_face"
    ? (source === "none" ? "unknown" : "occupied")
    : next;
  const verifiedPhysical = source !== "none" && effectiveNext !== "unknown";
  const areaOwnerFresh = st.presence.verifiedPhysical && st.presence.state === "owner"
    && st.presence.source === "camera_face" && now - st.presence.updatedAt <= OWNER_FRESH_MS;
  const areaOtherFresh = st.presence.verifiedPhysical && st.presence.state === "other"
    && st.presence.source === "camera_face" && now - st.presence.updatedAt <= OWNER_FRESH_MS;
  if (source !== "camera_face" && (areaOwnerFresh || areaOtherFresh)) {
    if (verifiedPhysical && effectiveNext === "occupied") {
      st.presence.lastPhysicalPresentAt = Math.max(st.presence.lastPhysicalPresentAt ?? 0, now);
    }
    return;
  }
  const prevState = st.presence.state;
  const prevVerified = st.presence.verifiedPhysical;
  if (verifiedPhysical && (effectiveNext === "owner" || effectiveNext === "occupied" || effectiveNext === "other")) {
    st.presence.lastPhysicalPresentAt = Math.max(st.presence.lastPhysicalPresentAt ?? 0, now);
  }
  const cleanLabel = personLabel.trim();
  const nextLabel = effectiveNext === "owner"
    ? (cleanLabel || "主人")
    : effectiveNext === "other"
      ? (cleanLabel || "访客")
      : undefined;
  const nextKnown = effectiveNext === "owner"
    ? true
    : effectiveNext === "other"
      ? Boolean(opts?.knownPerson)
      : undefined;
  if (st.presence.state !== effectiveNext) {
    st.presence = {
      ...st.presence,
      state: effectiveNext,
      source: verifiedPhysical ? source : "none",
      verifiedPhysical,
      sinceAt: now,
      updatedAt: now,
      ...(nextLabel ? { personLabel: nextLabel } : { personLabel: undefined }),
      ...(nextKnown !== undefined ? { knownPerson: nextKnown } : { knownPerson: undefined }),
    };
  } else {
    st.presence.updatedAt = now;
    if (verifiedPhysical) {
      if (source === "camera_face" || st.presence.source !== "camera_face") st.presence.source = source;
      st.presence.verifiedPhysical = true;
    }
    if (nextLabel) st.presence.personLabel = nextLabel;
    if (nextKnown !== undefined) st.presence.knownPerson = nextKnown;
    if (!st.presence.sinceAt) st.presence.sinceAt = now;
  }
  if (st.presence.state !== prevState || st.presence.verifiedPhysical !== prevVerified) {
    emitEnvSignificantChange(now);
  }
}

export function noteSeatProbeMiss(now: number): void {
  if (!Number.isFinite(now) || now <= noFaceAt || now <= seatState.updatedAt) return;
  const confirmed = noFaceAt > 0 && now - noFaceAt <= 75_000;
  noFaceAt = now;
  if (confirmed) {
    noteSeatPresence("empty", now, "camera_face");
  } else if (seatState.state !== "empty") {
    requestFastPresenceProbe("miss_recheck", now);
  }
}

export function noteSeatPresence(
  next: SeatState,
  now = Date.now(),
  source: SeatSource = "camera_desk",
  personLabel = "",
  opts?: { knownPerson?: boolean },
): void {
  if (!Number.isFinite(now) || now < seatState.updatedAt) return;
  if (next === "owner" && source !== "camera_face") next = source === "none" ? "unknown" : "occupied";
  if (source === "ha_presence") {
    if (next === "occupied") {
      lastHaOccupiedAt = Math.max(lastHaOccupiedAt, now);
      lastPhysicalPresentAt = Math.max(lastPhysicalPresentAt, now);
    } else if (next === "empty") {
      lastHaOccupiedAt = 0;
    }
  } else if (source !== "none" && (next === "owner" || next === "occupied")) {
    lastPhysicalPresentAt = Math.max(lastPhysicalPresentAt, now);
  }
  const hadPendingMiss = noFaceAt > 0 && noFaceAt >= seatState.updatedAt;
  if (source === "camera_face" && next === "owner" && homeState.state === "away" && now >= homeState.updatedAt) {
    homeState = { state: "at_home", changedAt: now, updatedAt: now, label: "桌前人脸确认在家" };
  }
  const ownerFresh = isOwnerWindowFresh(seatState, now);
  const emptyConfirmed = seatState.verifiedPhysical
    && seatState.state === "empty"
    && seatState.updatedAt > 0
    && now >= seatState.updatedAt
    && now - seatState.updatedAt <= SEAT_FRESH_MS;
  if (source !== "camera_face" && (ownerFresh ||
      (seatState.state === "other" && seatState.source === "camera_face" && now - seatState.updatedAt <= OWNER_FRESH_MS))) {
    return;
  }
  if (
    next === "other"
    && source === "camera_face"
    && !opts?.knownPerson
    && (ownerFresh || emptyConfirmed)
  ) {
    if (lastUnidentifiedOtherAt > 0 && now - lastUnidentifiedOtherAt <= 3 * 60_000) {
      consecutiveUnidentifiedOther += 1;
    } else {
      consecutiveUnidentifiedOther = 1;
    }
    lastUnidentifiedOtherAt = now;
    if (consecutiveUnidentifiedOther < 2) {
      if (emptyConfirmed) requestFastPresenceProbe("miss_recheck", now);
      return;
    }
  } else {
    consecutiveUnidentifiedOther = 0;
    lastUnidentifiedOtherAt = 0;
  }
  if (source === "camera_face" && next !== "empty" && now >= noFaceAt) noFaceAt = 0;

  const prevState = seatState.state;
  const prevVerified = seatState.verifiedPhysical;
  const verifiedPhysical = source !== "none" && next !== "unknown";
  const renewed = next === "owner" && (!ownerFresh || hadPendingMiss);
  if (seatState.state !== next || renewed) {
    seatState = {
      ...seatState,
      state: next,
      source: verifiedPhysical ? source : "none",
      verifiedPhysical,
      sinceAt: now,
      updatedAt: now,
    };
  } else {
    seatState.updatedAt = now;
    if (verifiedPhysical) {
      if (source === "camera_face" || seatState.source !== "camera_face") seatState.source = source;
      seatState.verifiedPhysical = true;
    }
    if (!seatState.sinceAt) seatState.sinceAt = now;
  }

  if (verifiedPhysical && next === "other") {
    updateRoomPresence("camera_vision", {
      participants: [{ role: "stranger", personId: 0, label: personLabel || "镜头前非本人", lastActive: now }],
      groupMode: false,
      othersPresentUntil: now + 90_000,
      updatedAt: now,
    });
  } else if (verifiedPhysical && (next === "owner" || next === "empty")) {
    clearRoomPresence("camera_vision");
    clearCameraOthersPresent();
  }

  if (renewed || seatState.state !== prevState || seatState.verifiedPhysical !== prevVerified) {
    if (seatState.state !== prevState && !process.env.NODE_TEST_CONTEXT) {
      console.log(`[桌前在座] ${prevState} → ${seatState.state}（来源=${seatState.source}）`);
    }
    saveSeatStateToDisk();
    emitEnvSignificantChange(now);
  } else if (verifiedPhysical && now - seatState.sinceAt >= 60_000) {
    saveSeatStateToDisk();
  }
}

let physicalPresenceRegistered = false;

export function registerPhysicalSeatPresenceSource(): void {
  if (physicalPresenceRegistered) return;
  physicalPresenceRegistered = true;
  registerPresenceSource({
    name: "桌前视觉/传感",
    scope: "person",
    read: (now): PresenceReading | null => {
      if (privacyOn()) return null;
      const snap = getEnvironmentState(now);
      if (!snap.seat.verifiedPhysical) return null;
      if (snap.seat.state === "owner") {
        return { presence: "active", note: `桌前物理核验本人在座（${snap.seat.source}）` };
      }
      if (snap.seat.state === "empty") {
        return {
          presence: "idle",
          note: snap.seat.remoteSuspected ? "镜头确认座位无人（远程操控中）" : "镜头/传感器确认座位无人",
        };
      }
      if (snap.seat.state === "other") {
        return { presence: "idle", note: "镜头前为非本人，防窥视为本人不在座" };
      }
      return null;
    },
  });
}

export function noteInputActivity(active: boolean, remoteApp = false, now = Date.now()): void {
  const prevActive = inputActiveState.active && inputActiveState.updatedAt > 0 && now - inputActiveState.updatedAt <= 5 * 60_000;
  inputActiveState = { active, remoteApp, updatedAt: now };
  if (active && !remoteApp && !isOwnerSeated(seatState, now)) {
    requestFastPresenceProbe("input", now, { minCooldownMs: prevActive ? 20_000 : 6_000 });
  }
}

export function noteHomePresence(next: HomeState, label = "", now = Date.now()): void {
  if (next === "away" && isOwnerSeated(seatState, now)) {
    return;
  }
  const prevState = homeState.state;
  if (homeState.state !== next) {
    homeState = { state: next, changedAt: now, updatedAt: now, label };
  } else {
    homeState.updatedAt = now;
    if (label) homeState.label = label;
    if (!homeState.changedAt) homeState.changedAt = now;
  }
  if (homeState.state !== prevState) emitEnvSignificantChange(now);
}

export function noteEnvActivityMode(mode: EnvActivityMode, now = Date.now()): void {
  const prev = activityMode;
  activityMode = mode;
  if (mode !== prev && (mode === "sleep" || prev === "sleep")) {
    emitEnvSignificantChange(now);
  }
}

export function noteConsoleOpen(open: boolean, now = Date.now()): void {
  const next = Boolean(open);
  if (next === consoleOpenState) return;
  consoleOpenState = next;
  consoleChangedAt = now;
  emitEnvSignificantChange(now);
}

export function noteEnvPhoneTelemetry(opts: { batteryPct?: number | null; audioPrivate?: boolean }): void {
  if (typeof opts.batteryPct === "number" && Number.isFinite(opts.batteryPct)) {
    phoneBatteryPct = Math.max(0, Math.min(100, Math.round(opts.batteryPct)));
  }
  if (typeof opts.audioPrivate === "boolean") {
    audioPrivateState = opts.audioPrivate;
  }
}

export function getEnvironmentState(now = Date.now()): EnvironmentStateSnapshot {
  const haFresh = typeof lightState.lux === "number" && now - lightState.luxAt <= LIGHT_FRESH_MS;
  const camFresh = typeof lightState.cameraLuma === "number" && now - lightState.lumaAt <= LIGHT_FRESH_MS;
  const haBand = haFresh ? classifyLightBand(lightState.lux, undefined) : "unknown";
  const camBand = camFresh ? classifyLightBand(undefined, lightState.cameraLuma) : "unknown";
  const ambientLight: AmbientLightSnapshot = haFresh
    ? {
        lux: lightState.lux,
        cameraLuma: camFresh ? lightState.cameraLuma : undefined,
        band: haBand,
        source: "ha_sensor",
        dimConfirmed: haBand === "dark" || haBand === "dim",
        updatedAt: lightState.luxAt,
      }
    : camFresh
      ? {
          cameraLuma: lightState.cameraLuma,
          band: camBand,
          source: "camera",
          dimConfirmed: lightState.cameraDimConfirmed,
          cameraSamples: lightState.lumaRing.length,
          updatedAt: lightState.lumaAt,
        }
      : { band: "unknown", source: "none", dimConfirmed: false, updatedAt: 0 };

  const inputFresh = inputActiveState.updatedAt > 0 && now - inputActiveState.updatedAt <= 5 * 60_000;
  const inputActive = inputFresh && inputActiveState.active;
  const remoteApp = inputFresh && inputActiveState.remoteApp;

  const home: HomePresenceSnapshot = homeState.updatedAt > 0 && now - homeState.updatedAt <= HOME_FRESH_MS
    ? { ...homeState }
    : { state: "unknown", changedAt: 0, updatedAt: 0, label: "" };

  const ownerWindowFresh = isOwnerWindowFresh(seatState, now);
  const ownerFaceVerified = ownerWindowFresh && !(noFaceAt > 0 && noFaceAt >= seatState.updatedAt);
  const physicalFresh = seatState.state === "owner" ? ownerWindowFresh
    : seatState.verifiedPhysical && seatState.updatedAt > 0 && now >= seatState.updatedAt && now - seatState.updatedAt <= SEAT_FRESH_MS;
  const haOccupiedFallback = !physicalFresh
    && seatState.state === "owner"
    && lastHaOccupiedAt > 0
    && now >= lastHaOccupiedAt
    && now - lastHaOccupiedAt <= 5 * 60_000;
  const pitchDarkCameraBlind =
    ambientLight.source === "camera"
    && typeof ambientLight.cameraLuma === "number"
    && ambientLight.cameraLuma <= 20
    && seatState.source !== "ha_presence";
  const remoteSuspected = Boolean(
    remoteApp
    || (inputActive && home.state === "away" && !ownerFaceVerified && !haOccupiedFallback)
    || (inputActive && physicalFresh && seatState.state === "empty" && !(home.state === "at_home" && pitchDarkCameraBlind)),
  );
  const presentMeta = lastPhysicalPresentAt > 0 ? { lastPhysicalPresentAt } : {};
  const seat: SeatPresenceSnapshot = physicalFresh
    ? { ...seatState, inputActive, remoteSuspected, ...(noFaceAt > 0 ? { lastFaceMissAt: noFaceAt } : {}), ...presentMeta }
    : haOccupiedFallback
      ? {
          state: "occupied",
          source: "ha_presence",
          verifiedPhysical: true,
          inputActive,
          remoteSuspected,
          ...(noFaceAt > 0 ? { lastFaceMissAt: noFaceAt } : {}),
          ...presentMeta,
          sinceAt: seatState.sinceAt || lastHaOccupiedAt,
          updatedAt: lastHaOccupiedAt,
        }
      : {
          state: "unknown",
          source: "none",
          verifiedPhysical: false,
          inputActive,
          remoteSuspected,
          ...presentMeta,
          sinceAt: 0,
          updatedAt: 0,
        };

  const areas: Record<string, AreaEnvSnapshot> = {
    [DEFAULT_DESK_AREA]: {
      area: DEFAULT_DESK_AREA,
      presence: {
        state: seat.state,
        source: seat.source,
        verifiedPhysical: seat.verifiedPhysical,
        sinceAt: seat.sinceAt,
        updatedAt: seat.updatedAt,
        ...(seat.lastPhysicalPresentAt ? { lastPhysicalPresentAt: seat.lastPhysicalPresentAt } : {}),
        ...(seat.otherPersonLabel ? { personLabel: seat.otherPersonLabel, knownPerson: seat.otherPersonKnown } : {}),
      },
      ambientLight,
      hasCamera: true,
    },
  };
  for (const [areaKey, st] of areaStates) {
    if (areaKey === DEFAULT_DESK_AREA) continue;
    const areaLuxFresh = typeof st.lux === "number" && now - st.luxAt <= LIGHT_FRESH_MS;
    const areaBand = areaLuxFresh ? classifyLightBand(st.lux, undefined) : "unknown";
    const areaPresFresh = st.presence.verifiedPhysical
      && st.presence.updatedAt > 0
      && now >= st.presence.updatedAt
      && (st.presence.state === "owner" ? now - st.presence.updatedAt <= OWNER_FRESH_MS : now - st.presence.updatedAt <= SEAT_FRESH_MS);
    areas[areaKey] = {
      area: areaKey,
      presence: areaPresFresh
        ? { ...st.presence }
        : {
            state: "unknown",
            source: "none",
            verifiedPhysical: false,
            sinceAt: 0,
            updatedAt: 0,
            ...(st.presence.lastPhysicalPresentAt ? { lastPhysicalPresentAt: st.presence.lastPhysicalPresentAt } : {}),
          },
      ambientLight: areaLuxFresh
        ? {
            lux: st.lux,
            band: areaBand,
            source: "ha_sensor",
            dimConfirmed: areaBand === "dark" || areaBand === "dim",
            updatedAt: st.luxAt,
          }
        : { band: "unknown", source: "none", dimConfirmed: false, updatedAt: 0 },
      hasCamera: st.hasCamera,
    };
  }

  return {
    ambientLight,
    seat,
    home,
    areas,
    activity: activityMode,
    consoleOpen: consoleOpenState,
    consoleChangedAt,
    phoneBatteryPct,
    audioPrivate: audioPrivateState,
    hourBucket: hourBucketOf(now),
    now,
  };
}

const BAND_ZH: Record<LightBand, string> = {
  dark: "很暗",
  dim: "偏暗",
  normal: "正常",
  bright: "明亮",
  unknown: "未知",
};

const SEAT_ZH: Record<SeatState, string> = {
  owner: "本人在座",
  occupied: "有人，身份未确认",
  other: "他人在座",
  empty: "座位无人",
  unknown: "未知",
};

const SEAT_SOURCE_ZH: Record<SeatSource, string> = {
  camera_face: "人脸核验",
  camera_desk: "镜头确认",
  ha_presence: "传感器",
  none: "",
};

export function formatEnvStateLine(snap: EnvironmentStateSnapshot): string {
  const parts: string[] = [];
  if (snap.home.state === "at_home") parts.push(snap.home.label ? `在家(${snap.home.label})` : "在家");
  else if (snap.home.state === "away") parts.push("离家/在外");
  if (snap.seat.verifiedPhysical && snap.seat.state !== "unknown") {
    const mins = snap.seat.sinceAt > 0 ? Math.max(0, Math.floor((snap.now - snap.seat.sinceAt) / 60_000)) : 0;
    const via = SEAT_SOURCE_ZH[snap.seat.source];
    const base = `${SEAT_ZH[snap.seat.state]}${via ? `·${via}` : ""}`;
    parts.push(mins >= 1 ? `${base}(已${mins}分钟)` : base);
    if (snap.seat.remoteSuspected) parts.push("检测到远程操控");
  } else if (snap.seat.remoteSuspected) {
    parts.push("远程操控中(非物理在座)");
  } else if (snap.seat.inputActive) {
    parts.push("仅键鼠活跃(未核验物理在座)");
  }
  if (snap.ambientLight.band !== "unknown") {
    const detail = snap.ambientLight.source === "ha_sensor"
      ? `${snap.ambientLight.lux}lux`
      : `相机亮度${snap.ambientLight.cameraLuma}`;
    parts.push(`环境${BAND_ZH[snap.ambientLight.band]}(${detail})`);
  }
  if (snap.activity && snap.activity !== "idle") parts.push(`活动=${snap.activity}`);
  if (typeof snap.phoneBatteryPct === "number") parts.push(`手机电量${snap.phoneBatteryPct}%`);
  return parts.length ? `当前实时环境：${parts.join("｜")}` : "";
}
