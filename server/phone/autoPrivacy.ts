import crypto from "node:crypto";
import fs from "node:fs";
import type {
  AutoPrivacyCandidate,
  AutoPrivacyConfig,
  AutoPrivacyPlace,
  AutoPrivacyStateView,
} from "../../shared/protocol";
import { dataPath } from "../paths";
import { privacyOn, setPrivacy } from "../privacy";
import { appDayKey } from "../timezone";
import { metersBetween, stayMs, trailSince, type Stay } from "../whereTrail";
import { livePhoneSessions, liveWatchSessions, type PhoneSession } from "./session";
import { flushWorkWechatBatch } from "../wechat/workBatch";

const CLUSTER_RADIUS_M = 180;
const MIN_CANDIDATE_STAY_MS = 20 * 60_000;
const EXIT_REMINDER_COOLDOWN_MS = 60 * 60_000;

interface ZoneRuntimeState {
  active: boolean;
  placeId: string;
  reason: "" | "enter" | "exit" | "temp_override";
  updatedAt: number;
  lastExitReminderAt: number;
  pcSyncedByZone: boolean;
}

const DEFAULT_CONFIG: AutoPrivacyConfig = {
  places: [],
  syncPcPrivacyOnZone: false,
  silentBatchWechatOnZone: false,
};

let fileOverride: string | null = null;
let cfgCache: AutoPrivacyConfig | null = null;
let zoneState: ZoneRuntimeState = {
  active: false,
  placeId: "",
  reason: "",
  updatedAt: 0,
  lastExitReminderAt: 0,
  pcSyncedByZone: false,
};
const listeners: Array<() => void> = [];

const cfgFile = () => fileOverride ?? dataPath("auto-privacy.json");

export function onAutoPrivacyChanged(fn: () => void): () => void {
  listeners.push(fn);
  return () => {
    const i = listeners.indexOf(fn);
    if (i >= 0) listeners.splice(i, 1);
  };
}

function emitChanged(): void {
  for (const fn of listeners) {
    try { fn(); } catch {  }
  }
}

export function _resetAutoPrivacyForTest(pathOverride: string | null = null): void {
  fileOverride = pathOverride;
  cfgCache = null;
  zoneState = {
    active: false,
    placeId: "",
    reason: "",
    updatedAt: 0,
    lastExitReminderAt: 0,
    pcSyncedByZone: false,
  };
}

export function normalizePlace(p: Partial<AutoPrivacyPlace>): AutoPrivacyPlace | null {
  const lat = Number(p.lat);
  const lon = Number(p.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const id = String(p.id ?? "").trim().slice(0, 48) || `ap_${crypto.randomBytes(4).toString("hex")}`;
  const name = String(p.name ?? "").trim().slice(0, 32) || "隐私地点";
  const radiusM = Math.max(80, Math.min(2000, Math.round(Number(p.radiusM) || 200)));
  const wifiHashes = Array.isArray(p.wifiHashes)
    ? p.wifiHashes.map((x) => String(x ?? "").trim().slice(0, 64)).filter(Boolean).slice(0, 6)
    : undefined;
  let schedule: AutoPrivacyPlace["schedule"] | undefined;
  if (p.schedule && Array.isArray(p.schedule.days) && p.schedule.days.length) {
    const days = [...new Set(p.schedule.days.map(Number).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7))].sort();
    const startHHMM = /^\d{2}:\d{2}$/.test(String(p.schedule.startHHMM ?? "")) ? String(p.schedule.startHHMM) : "08:30";
    const endHHMM = /^\d{2}:\d{2}$/.test(String(p.schedule.endHHMM ?? "")) ? String(p.schedule.endHHMM) : "19:30";
    if (days.length) schedule = { days, startHHMM, endHHMM };
  }
  return {
    id,
    name,
    enabled: p.enabled !== false,
    lat: Math.round(lat * 1e6) / 1e6,
    lon: Math.round(lon * 1e6) / 1e6,
    radiusM,
    ...(wifiHashes?.length ? { wifiHashes } : {}),
    ...(schedule ? { schedule } : {}),
    exitNoteReminder: p.exitNoteReminder === true,
  };
}

export function getAutoPrivacyConfig(): AutoPrivacyConfig {
  if (cfgCache) return cfgCache;
  try {
    const raw = JSON.parse(fs.readFileSync(cfgFile(), "utf8")) as Partial<AutoPrivacyConfig>;
    const places = Array.isArray(raw.places)
      ? raw.places.map((p) => normalizePlace(p)).filter((x): x is AutoPrivacyPlace => x !== null).slice(0, 20)
      : [];
    cfgCache = {
      places,
      syncPcPrivacyOnZone: raw.syncPcPrivacyOnZone === true,
      silentBatchWechatOnZone: raw.silentBatchWechatOnZone === true,
    };
  } catch {
    cfgCache = { ...DEFAULT_CONFIG, places: [] };
  }
  return cfgCache;
}

export function saveAutoPrivacyConfig(input: AutoPrivacyConfig, now = Date.now()): AutoPrivacyConfig {
  const places = Array.isArray(input.places)
    ? input.places.map((p) => normalizePlace(p)).filter((x): x is AutoPrivacyPlace => x !== null).slice(0, 20)
    : [];
  const next: AutoPrivacyConfig = {
    places,
    syncPcPrivacyOnZone: input.syncPcPrivacyOnZone === true,
    silentBatchWechatOnZone: input.silentBatchWechatOnZone === true,
  };
  cfgCache = next;
  try {
    const tmp = `${cfgFile()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
    fs.renameSync(tmp, cfgFile());
  } catch (e) {
    console.warn("[自动隐私地点] 配置保存失败：", e instanceof Error ? e.message : e);
  }
  if (zoneState.active && zoneState.placeId && !next.places.some((p) => p.id === zoneState.placeId && p.enabled)) {
    const releasePc = zoneState.pcSyncedByZone;
    zoneState = { ...zoneState, active: false, placeId: "", pcSyncedByZone: false, reason: "temp_override", updatedAt: now };
    syncWatchPrivacy();
    if (releasePc && privacyOn()) setPrivacy(false);
    flushWorkWechatBatch();
  }
  pushPrivacyPlacesToPhones(undefined, now);
  emitChanged();
  console.log(`[自动隐私地点] 已更新（共 ${next.places.length} 处，启用 ${next.places.filter((p) => p.enabled).length} 处）`);
  return next;
}

export function clusterFrequentPlaces(
  stays: readonly Stay[],
  existing: readonly AutoPrivacyPlace[] = [],
  now = Date.now(),
  maxOut = 8,
): AutoPrivacyCandidate[] {
  interface Cluster {
    latSum: number;
    lonSum: number;
    lat: number;
    lon: number;
    visits: number;
    totalMs: number;
    days: Set<string>;
    poiCounts: Map<string, number>;
    placeCounts: Map<string, number>;
  }
  const clusters: Cluster[] = [];
  for (const s of stays) {
    const dur = stayMs(s, now);
    if (dur < MIN_CANDIDATE_STAY_MS) continue;
    const hit = clusters.find((c) => metersBetween(c, s) <= CLUSTER_RADIUS_M);
    const day = appDayKey(s.from);
    if (hit) {
      hit.visits++;
      hit.latSum += s.lat;
      hit.lonSum += s.lon;
      hit.lat = hit.latSum / hit.visits;
      hit.lon = hit.lonSum / hit.visits;
      hit.totalMs += dur;
      hit.days.add(day);
      if (s.poi) hit.poiCounts.set(s.poi, (hit.poiCounts.get(s.poi) ?? 0) + 1);
      if (s.place) hit.placeCounts.set(s.place, (hit.placeCounts.get(s.place) ?? 0) + 1);
    } else {
      const poiCounts = new Map<string, number>();
      const placeCounts = new Map<string, number>();
      if (s.poi) poiCounts.set(s.poi, 1);
      if (s.place) placeCounts.set(s.place, 1);
      clusters.push({
        latSum: s.lat,
        lonSum: s.lon,
        lat: s.lat,
        lon: s.lon,
        visits: 1,
        totalMs: dur,
        days: new Set([day]),
        poiCounts,
        placeCounts,
      });
    }
  }

  const topKey = (m: Map<string, number>): string => {
    let best = "";
    let bestN = 0;
    for (const [k, n] of m) {
      if (n > bestN) { best = k; bestN = n; }
    }
    return best;
  };

  return clusters
    .filter((c) => !existing.some((p) => metersBetween(c, p) <= Math.max(CLUSTER_RADIUS_M, p.radiusM)))
    .sort((a, b) => b.days.size - a.days.size || b.visits - a.visits || b.totalMs - a.totalMs)
    .slice(0, maxOut)
    .map((c) => ({
      lat: Math.round(c.lat * 1e6) / 1e6,
      lon: Math.round(c.lon * 1e6) / 1e6,
      name: (topKey(c.poiCounts) || topKey(c.placeCounts) || "常去停留点").slice(0, 28),
      visits: c.visits,
      days: c.days.size,
      avgMin: Math.max(1, Math.round(c.totalMs / c.visits / 60_000)),
    }));
}

export function isZonePrivacyActive(): boolean {
  return zoneState.active;
}

export function watchEffectivePrivacy(): boolean {
  return privacyOn() || zoneState.active;
}

export function pushPrivacyPlacesToPhones(target?: PhoneSession, now = Date.now()): void {
  const cfg = getAutoPrivacyConfig();
  const list = target ? [target] : livePhoneSessions().filter((s) => s.deviceKind !== "watch");
  for (const s of list) {
    if (s.closed || s.deviceKind === "watch") continue;
    try {
      s.send({ type: "privacy_places", places: cfg.places, at: now });
    } catch {  }
  }
}

export function syncWatchPrivacy(): void {
  const on = watchEffectivePrivacy();
  for (const w of liveWatchSessions()) {
    try { w.send({ type: "privacy", on }); } catch {  }
  }
}

export function isWechatWorkSilentBatchActive(): boolean {
  return zoneState.active && getAutoPrivacyConfig().silentBatchWechatOnZone === true;
}

export function handleZonePrivacyState(
  m: { active: boolean; placeId?: string; reason: "enter" | "exit" | "temp_override"; at: number },
  session?: PhoneSession,
  now = Date.now(),
): void {
  const cfg = getAutoPrivacyConfig();
  const prevActive = zoneState.active;
  const prevPlaceId = zoneState.placeId;
  const placeId = String(m.placeId ?? "").trim().slice(0, 48);
  const nextActive = m.active === true;

  zoneState = {
    ...zoneState,
    active: nextActive,
    placeId: nextActive ? placeId : "",
    reason: m.reason,
    updatedAt: Number.isFinite(m.at) && m.at > 0 ? m.at : now,
  };

  if (prevActive !== nextActive) {
    syncWatchPrivacy();
    if (cfg.syncPcPrivacyOnZone) {
      if (nextActive && !privacyOn()) {
        setPrivacy(true);
        zoneState.pcSyncedByZone = true;
      } else if (!nextActive && zoneState.pcSyncedByZone) {
        setPrivacy(false);
        zoneState.pcSyncedByZone = false;
      }
    }
    console.log(`[自动隐私地点] ${nextActive ? "已进入" : "已离开"}（reason=${m.reason}，手表联动=${watchEffectivePrivacy() ? "暂停" : "恢复"}）`);
    if (prevActive && !nextActive) {
      flushWorkWechatBatch();
    }
  }

  if (prevActive && !nextActive && m.reason === "exit") {
    const exited = cfg.places.find((p) => p.id === (placeId || prevPlaceId));
    if (exited?.exitNoteReminder && now - zoneState.lastExitReminderAt >= EXIT_REMINDER_COOLDOWN_MS) {
      zoneState.lastExitReminderAt = now;
      const targets = session ? [session] : livePhoneSessions().filter((s) => s.deviceKind !== "watch");
      for (const s of targets) {
        try {
          s.send({
            type: "notice",
            id: `zone-exit:${now}`,
            title: "已离开自动隐私地点",
            text: "随身听已恢复。有明天不能忘的工作尾巴吗？点开桌宠便签顺手记一条",
          });
        } catch {  }
      }
    }
  }

  emitChanged();
}

export function overrideZonePrivacyFromConsole(now = Date.now()): AutoPrivacyStateView {
  const placeId = zoneState.placeId;
  zoneState = {
    ...zoneState,
    active: false,
    placeId: "",
    reason: "temp_override",
    updatedAt: now,
  };
  syncWatchPrivacy();
  if (zoneState.pcSyncedByZone) {
    setPrivacy(false);
    zoneState.pcSyncedByZone = false;
  }
  flushWorkWechatBatch();
  for (const s of livePhoneSessions()) {
    if (s.closed || s.deviceKind === "watch") continue;
    try {
      s.send({ type: "zone_privacy_override", ...(placeId ? { placeId } : {}), at: now });
    } catch {  }
  }
  console.log("[自动隐私地点] 控制台已解除本次自动隐私（本次停留不再自动拉起）");
  emitChanged();
  return autoPrivacyStateView(now);
}

export function autoPrivacyStateView(now = Date.now()): AutoPrivacyStateView {
  const config = getAutoPrivacyConfig();
  let candidates: AutoPrivacyCandidate[] = [];
  if (!privacyOn()) {
    try {
      candidates = clusterFrequentPlaces(trailSince(now - 30 * 86_400_000), config.places, now);
    } catch {  }
  }
  const activePlace = zoneState.active ? config.places.find((p) => p.id === zoneState.placeId) : undefined;
  return {
    config,
    candidates,
    zoneActive: zoneState.active,
    activePlaceId: zoneState.active ? zoneState.placeId : "",
    activePlaceName: activePlace?.name ?? "",
    lastReason: zoneState.reason,
    updatedAt: zoneState.updatedAt,
  };
}
