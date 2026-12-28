import { privacyOn } from "../privacy";
import { appDayKey } from "../timezone";
import { pushPhoneNotice } from "../phone/notice";
import { latestKnownPhoneFix } from "../whereNow";
import { onRegeoStationDiscovered, searchNearbyPois, type Poi } from "../wherePlace";
import { listSemanticPlaces } from "../whereSemantic";
import { parcelMetersBetween, STATION_PLACE_RE, stationSearchKeywordFor } from "./query";
import { learnParcelStationLocation, parcelGeofenceHint, readyParcels } from "./store";

const ACTIVE_PROBE_RADIUS_M = 160;
const ACTIVE_PROBE_MIN_MOVE_M = 120;
const ACTIVE_PROBE_MIN_INTERVAL_MS = 2 * 60_000;
const ACTIVE_PROBE_MAX_ACC_M = 85;
const ACTIVE_PROBE_MAX_PER_DAY = 6;
const PICKUP_LEARN_MAX_AGE_MS = 10 * 60_000;
const PICKUP_LEARN_MAX_ACC_M = 100;

let lastProbePos: { lat: number; lon: number } | null = null;
let lastProbeAt = 0;
let probeDay = "";
let probeCountToday = 0;
let probeInFlight = false;

export function _resetParcelGeofenceProbeForTest(): void {
  lastProbePos = null;
  lastProbeAt = 0;
  probeDay = "";
  probeCountToday = 0;
  probeInFlight = false;
}

export interface EvaluateGeofenceOptions {
  labels: readonly (string | undefined | null)[];
  lat?: number;
  lon?: number;
  accuracyM?: number;
  isAtHome?: boolean;
  now?: number;
  searchPois?: (at: { lat: number; lon: number }, keyword: string, radiusM: number) => Promise<Poi[] | null>;
  pushNotice?: (text: string, title?: string) => unknown;
}

export function evaluateParcelGeofenceOnWhere(opts: EvaluateGeofenceOptions): {
  pushedSync: boolean;
  probedAsync: boolean;
  hint: string;
} {
  if (privacyOn()) return { pushedSync: false, probedAsync: false, hint: "" };
  const now = opts.now ?? Date.now();
  const ready = readyParcels(now);
  if (!ready.length) return { pushedSync: false, probedAsync: false, hint: "" };

  const push = opts.pushNotice ?? ((text: string, title = "快递取件管家") => pushPhoneNotice(text, title));
  let semanticStations: { label: string; lat: number; lon: number; radiusM?: number }[] = [];
  try {
    semanticStations = listSemanticPlaces(now)
      .filter((p) => STATION_PLACE_RE.test(p.label))
      .map((p) => ({ label: p.label, lat: p.lat, lon: p.lon, radiusM: p.radiusM }));
  } catch {  }

  const hint = parcelGeofenceHint(
    {
      labels: opts.labels,
      lat: opts.lat,
      lon: opts.lon,
      accuracyM: opts.accuracyM,
      semanticStations,
    },
    now,
  );
  if (hint) {
    push(hint, "快递取件管家");
    console.log(`[快递管家] 围栏命中（本地）→ 已推送取件码提醒`);
    return { pushedSync: true, probedAsync: false, hint };
  }

  const lat = opts.lat;
  const lon = opts.lon;
  if (
    opts.isAtHome ||
    typeof lat !== "number" ||
    typeof lon !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    (typeof opts.accuracyM === "number" && opts.accuracyM > ACTIVE_PROBE_MAX_ACC_M) ||
    probeInFlight
  ) {
    return { pushedSync: false, probedAsync: false, hint: "" };
  }

  const today = appDayKey(now);
  if (probeDay !== today) {
    probeDay = today;
    probeCountToday = 0;
  }
  if (probeCountToday >= ACTIVE_PROBE_MAX_PER_DAY) {
    return { pushedSync: false, probedAsync: false, hint: "" };
  }
  if (lastProbeAt && now - lastProbeAt < ACTIVE_PROBE_MIN_INTERVAL_MS) {
    return { pushedSync: false, probedAsync: false, hint: "" };
  }
  if (lastProbePos && parcelMetersBetween(lastProbePos, { lat, lon }) < ACTIVE_PROBE_MIN_MOVE_M && now - lastProbeAt < 10 * 60_000) {
    return { pushedSync: false, probedAsync: false, hint: "" };
  }

  const keyword = stationSearchKeywordFor(ready);
  const searchFn = opts.searchPois ?? ((at, kw, rad) => searchNearbyPois(at, kw, rad));
  probeInFlight = true;
  lastProbeAt = now;
  lastProbePos = { lat, lon };
  probeCountToday++;

  void searchFn({ lat, lon }, keyword, ACTIVE_PROBE_RADIUS_M)
    .then((pois) => {
      if (!pois?.length) return;
      const hit = pois.find((p) => p.distM <= ACTIVE_PROBE_RADIUS_M && (STATION_PLACE_RE.test(p.name) || p.name.includes(keyword)));
      if (!hit) return;
      learnParcelStationLocation({
        station: hit.name,
        lat: hit.lat,
        lon: hit.lon,
        radiusM: ACTIVE_PROBE_RADIUS_M,
        learnedFrom: "poi_search",
        now: Date.now(),
      });
      const asyncHint = parcelGeofenceHint(
        { labels: [hit.name], lat, lon, accuracyM: opts.accuracyM },
        Date.now(),
      );
      if (asyncHint) {
        push(asyncHint, "快递取件管家");
        console.log(`[快递管家] 附近发现驿站（${hit.distM}m）→ 已记住坐标并推送取件码提醒`);
      }
    })
    .catch(() => {  })
    .finally(() => { probeInFlight = false; });

  return { pushedSync: false, probedAsync: true, hint: "" };
}

export function learnStationFromPickup(input: {
  station?: string;
  appLabel?: string;
  atMs?: number;
  fix?: { lat?: number; lon?: number; accuracyM?: number } | null;
}): boolean {
  if (privacyOn()) return false;
  const atMs = input.atMs ?? Date.now();
  const fix = input.fix !== undefined ? input.fix : latestKnownPhoneFix(atMs, PICKUP_LEARN_MAX_AGE_MS);
  if (!fix || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lon)) return false;
  if (typeof fix.accuracyM === "number" && fix.accuracyM > PICKUP_LEARN_MAX_ACC_M) return false;
  const candidateStation = [input.station, input.appLabel]
    .map((x) => String(x ?? "").trim())
    .find((x) => x && STATION_PLACE_RE.test(x)) || "菜鸟驿站";
  const spot = learnParcelStationLocation({
    station: candidateStation,
    lat: fix.lat as number,
    lon: fix.lon as number,
    radiusM: ACTIVE_PROBE_RADIUS_M,
    learnedFrom: "pickup_notify",
    now: atMs,
  });
  if (spot) {
    console.log(`[快递管家] 签收联动：已记住「${spot.station}」位置（下次路过 ${spot.radiusM}m 内自动推取件码）`);
    return true;
  }
  return false;
}

let regeoWired = false;
export function wireRegeoStationDiscovery(): void {
  if (regeoWired) return;
  regeoWired = true;
  onRegeoStationDiscovered((pois, now) => {
    if (privacyOn() || !pois.length) return;
    for (const p of pois.slice(0, 3)) {
      learnParcelStationLocation({
        station: p.name,
        lat: p.lat,
        lon: p.lon,
        radiusM: ACTIVE_PROBE_RADIUS_M,
        learnedFrom: "regeo_poi",
        now,
      });
    }
    const hint = parcelGeofenceHint({ labels: pois.map((p) => p.name) }, now);
    if (hint) {
      pushPhoneNotice(hint, "快递取件管家");
      console.log("[快递管家] 逆地理子 POI 命中驿站 → 已补推取件码提醒");
    }
  });
}
