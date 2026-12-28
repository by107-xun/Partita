import type { OwnerStateView } from "../../shared/behavior/BehaviorTypes";
import type { Allow } from "../attention/interruption";
import type { Scene } from "../attention/scene";
import { readPresence, type PresenceVerdict } from "../attention/signals";
import type { Situation } from "../attention/situation";
import { ownerStateNow } from "../ownerNow";
import { PROBED_FRESH_MS } from "../ownerState";
import { phoneUsageNow, SCREEN_FRESH_MS } from "../phone/usage";
import { privacyOn } from "../privacy";
import { allowNow, attentionNow, sceneNow } from "../state/attentionNow";
import { envState } from "../state/envState";
import { currentWhere, type WhereSource } from "../whereNow";
import { healthSummaryView, WATCH_LIVE_FRESH_MS } from "../devices/health";
import { readRoomPresence, type RoomPresenceSnapshot } from "./roomPresence";
import { inspectAllSources, registerBuiltinSourceCards, type SourceHealthView } from "./sourceCards";

export type ActiveDevice = "电脑" | "手机" | "电脑+手机" | "unknown";

export interface NowHealthView {
  fresh: boolean;
  onWrist: boolean | null;
  charging: boolean | null;
  activityState: string | null;
  stillMin: number;
  heartRateBpm: number | null;
  stressScore: number | null;
  stressLevel: string | null;
  watchBatteryPct: number | null;
  at: number;
}

export interface NowWhereView {
  source: WhereSource;
  place: string;
  hasCoords: boolean;
  accuracyM?: number;
  atMs: number;
}

export interface NowSnapshot {
  at: number;
  privacyOn: boolean;
  presence: PresenceVerdict;
  activeDevice: ActiveDevice;
  owner: OwnerStateView;
  scene: { scene: Scene | null; basis: string[]; since: number } | null;
  situation: Pick<Situation, "verdict" | "doing" | "basis" | "why" | "at"> | null;
  allow: Allow | null;
  where: NowWhereView | null;
  health: NowHealthView | null;
  nearby: RoomPresenceSnapshot;
  sources: {
    fresh: number;
    stale: number;
    unknown: number;
    paused: number;
    cards: SourceHealthView[];
  };
}

export const PC_ACTIVE_IDLE_SEC = 180;

export function deriveActiveDevice(input: {
  pcUpdatedAt: number;
  pcIdleSec: number;
  phoneScreenOn: boolean;
  phoneAt: number;
}, now: number): ActiveDevice {
  const pcFresh = input.pcUpdatedAt > 0 && now - input.pcUpdatedAt <= PROBED_FRESH_MS;
  const pcActive = pcFresh && input.pcIdleSec >= 0 && input.pcIdleSec <= PC_ACTIVE_IDLE_SEC;
  const phoneActive = input.phoneScreenOn && input.phoneAt > 0 && now - input.phoneAt <= SCREEN_FRESH_MS;
  if (pcActive && phoneActive) return "电脑+手机";
  if (pcActive) return "电脑";
  if (phoneActive) return "手机";
  return "unknown";
}

const SITUATION_FRESH_MS = 4 * 60_000;

export function readNowSnapshot(now = Date.now(), opts?: { privacyEnabled?: boolean }): NowSnapshot {
  registerBuiltinSourceCards();
  const priv = opts?.privacyEnabled ?? privacyOn();
  const presence = readPresence(now);
  const owner = ownerStateNow(now);
  const sc = sceneNow(now);
  const rawSit = attentionNow.situation;
  const situation = rawSit && now - rawSit.at <= SITUATION_FRESH_MS
    ? { verdict: rawSit.verdict, doing: rawSit.doing, basis: [...rawSit.basis], why: rawSit.why, at: rawSit.at }
    : null;
  const allow = allowNow(now);

  const phone = phoneUsageNow();
  const activeDevice = priv
    ? "unknown"
    : deriveActiveDevice({
      pcUpdatedAt: envState.envUpdatedAt,
      pcIdleSec: envState.envIdleSec,
      phoneScreenOn: phone.screenOn,
      phoneAt: phone.at,
    }, now);

  const rawWhere = priv ? null : currentWhere(now);
  const where: NowWhereView | null = rawWhere
    ? {
      source: rawWhere.source,
      place: rawWhere.place ?? "",
      hasCoords: Number.isFinite(rawWhere.lat) && Number.isFinite(rawWhere.lon),
      ...(typeof rawWhere.accuracyM === "number" ? { accuracyM: Math.round(rawWhere.accuracyM) } : {}),
      atMs: rawWhere.atMs,
    }
    : null;

  const rawHealth = priv ? null : healthSummaryView(now, false);
  const health: NowHealthView | null = rawHealth && rawHealth.configured
    ? {
      fresh: rawHealth.at > 0 && now - rawHealth.at <= WATCH_LIVE_FRESH_MS,
      onWrist: rawHealth.onWrist,
      charging: rawHealth.charging,
      activityState: rawHealth.activityState,
      stillMin: rawHealth.stillMin,
      heartRateBpm: rawHealth.heartRateBpm,
      stressScore: rawHealth.stressScore,
      stressLevel: rawHealth.stressLevel,
      watchBatteryPct: rawHealth.watchBatteryPct,
      at: rawHealth.at,
    }
    : null;

  const rawNearby = readRoomPresence(now);
  const nearby: RoomPresenceSnapshot = priv
    ? { othersPresent: false, cameraOthersPresent: false, groupMode: false, participants: [], guestCount: 0, strangerCount: 0, updatedAt: 0 }
    : rawNearby;

  const cards = inspectAllSources(now, priv);
  let fresh = 0, stale = 0, unknown = 0, paused = 0;
  for (const c of cards) {
    if (c.state === "fresh") fresh++;
    else if (c.state === "stale") stale++;
    else if (c.state === "paused_privacy") paused++;
    else unknown++;
  }

  return {
    at: now,
    privacyOn: priv,
    presence,
    activeDevice,
    owner,
    scene: sc ? { scene: sc.scene, basis: [...sc.basis], since: sc.since } : null,
    situation,
    allow,
    where,
    health,
    nearby,
    sources: { fresh, stale, unknown, paused, cards },
  };
}

export interface RuntimePerceptionView {
  presence: { state: PresenceVerdict["presence"]; source: string; why: string };
  activeDevice: ActiveDevice;
  activity: string;
  scene: string;
  situation: string;
  whereSource: string;
  nearbyCount: number;
  groupMode: boolean;
  sourceSummary: { fresh: number; stale: number; unknown: number; paused: number };
  sources: {
    id: string;
    name: string;
    device: string;
    shapes: string[];
    cloudPolicy: string;
    state: SourceHealthView["state"];
    ageSec: number | null;
    detail: string;
  }[];
}

export function buildRuntimePerceptionView(now = Date.now()): RuntimePerceptionView {
  const s = readNowSnapshot(now);
  const sitLabel = !s.situation
    ? ""
    : s.situation.verdict === "quiet"
      ? `先别出声${s.situation.doing ? `（${s.situation.doing}）` : ""}`
      : s.situation.verdict === "hold"
        ? `拿不准先静音${s.situation.doing ? `（${s.situation.doing}）` : ""}`
        : `未拦截${s.situation.doing ? `（${s.situation.doing}）` : ""}`;

  return {
    presence: { state: s.presence.presence, source: s.presence.source, why: s.presence.why },
    activeDevice: s.activeDevice,
    activity: s.owner.label || s.owner.activity || "",
    scene: s.scene?.scene ?? "",
    situation: sitLabel,
    whereSource: s.where ? (s.where.place ? `${s.where.source}·地名` : `${s.where.source}·坐标`) : "",
    nearbyCount: s.nearby.participants.length,
    groupMode: s.nearby.groupMode,
    sourceSummary: {
      fresh: s.sources.fresh,
      stale: s.sources.stale,
      unknown: s.sources.unknown,
      paused: s.sources.paused,
    },
    sources: s.sources.cards.map((c) => ({
      id: c.id,
      name: c.name,
      device: c.device,
      shapes: c.shapes,
      cloudPolicy: c.cloudPolicy,
      state: c.state,
      ageSec: c.ageSec,
      detail: c.detail,
    })),
  };
}
