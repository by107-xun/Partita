import { recordLiveWhere } from "../devices/activityTimeline";
import { noteHomePresence } from "../devices/envState";
import { evaluateParcelGeofenceOnWhere, wireRegeoStationDiscovery } from "../parcels/geofence";
import { acceptPhoneFix, bestPlaceLabelForFix, currentWhere } from "../whereNow";
import { hasKnownHomePlace, resolveSemanticPlace } from "../whereSemantic";
import { livePhoneSessions } from "./session";
import { refreshMotionEvidence } from "./steps";

export interface IncomingWherePayload {
  lat: number;
  lon: number;
  accuracyM?: number;
  datum?: "wgs84" | "gcj02";
  atMs?: number;
  place?: string;
  speedMps?: number;
  speedAccMps?: number;
  backfill?: boolean;
  source?: "phone" | "watch";
}

export function handleIncomingPhoneWhere(m: IncomingWherePayload, now = Date.now()): boolean {
  wireRegeoStationDiscovery();
  if (!acceptPhoneFix(m, now)) return false;
  recordLiveWhere({ ...m, atMs: Number.isFinite(m.atMs) ? (m.atMs as number) : now }, now);
  refreshMotionEvidence();
  if (m.backfill) return true;

  try {
    const lat = Number(m.lat);
    const lon = Number(m.lon);
    const acc = typeof m.accuracyM === "number" ? m.accuracyM : undefined;
    const sem = Number.isFinite(lat) && Number.isFinite(lon)
      ? resolveSemanticPlace({ lat, lon, accuracyM: acc }, now)
      : null;

    const phoneOnPcLan = livePhoneSessions().some(
      (sess) => !sess.closed && sess.via === "lan" && sess.deviceKind !== "watch" && (sess.lastSeenAt === 0 || now - sess.lastSeenAt <= 90_000),
    );
    let isAtHome = false;
    if (phoneOnPcLan) {
      isAtHome = true;
      noteHomePresence("at_home", sem?.label || m.place || "电脑局域网", now);
    } else if (sem?.category === "home") {
      isAtHome = true;
      noteHomePresence("at_home", sem.label, now);
    } else if (sem) {
      noteHomePresence("away", sem.label, now);
    } else if (m.place) {
      const isHomeLike = /(?:家|宿舍|寝室|卧室|住处|公寓|租房)/.test(m.place);
      isAtHome = isHomeLike;
      if (isHomeLike || hasKnownHomePlace(now)) {
        noteHomePresence(isHomeLike ? "at_home" : "away", m.place, now);
      }
    } else if (Number.isFinite(lat) && Number.isFinite(lon) && (acc == null || acc <= 180) && hasKnownHomePlace(now)) {
      noteHomePresence("away", "外出", now);
    }

    const curLabel = bestPlaceLabelForFix(currentWhere(now));
    evaluateParcelGeofenceOnWhere({
      labels: [curLabel, sem?.label, m.place],
      lat: Number.isFinite(lat) ? lat : undefined,
      lon: Number.isFinite(lon) ? lon : undefined,
      accuracyM: acc,
      isAtHome,
      now,
    });
  } catch {  }

  return true;
}
