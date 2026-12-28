import { appDayKey } from "../timezone";
import type { ParcelRecord, ParcelStationSpot } from "./types";

export const STATION_PLACE_RE = /驿站|菜鸟|丰巢|快递|近邻宝|兔喜|代收点|自提柜|妈妈驿站|极兔驿站/;

export const PARCEL_ASK_RE =
  /(?:取件码|取件号|提货码|取货码)|(?:菜鸟|驿站|丰巢|近邻宝|兔喜).{0,10}(?:码|快递|包裹|到了|到没|几个|有吗|在哪|多少|取|拿|签收)|(?:查|看|有|还有|到了|几个|哪些|什么|多少|报|念|发|给|告诉).{0,8}(?:快递|包裹|单号)|(?:快递|包裹).{0,10}(?:到了吗|到没|到了没|取件|在哪|单号|签收|取完|取了没|拿了没|几个|哪些|什么|多少|码)|(?:我?买的|订的|下的单|寄的|发货的).{1,16}(?:到了吗|到没|到了没|在哪|取件|签收|发货了吗)|(?:取了几个|拿了几个|签收了几个|还有几个没取|剩几个没取|都取完了吗|取完没)/;

const STATION_BRAND_RE = /菜鸟|丰巢|近邻宝|兔喜|妈妈驿站|快递柜|自提柜|驿站/;
const COORD_MAX_ACC_M = 150;

export function parcelMetersBetween(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const s1 = Math.sin(dLat / 2);
  const s2 = Math.sin(dLon / 2);
  const h = s1 * s1 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * s2 * s2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function stationNamesCompatible(parcelStation?: string, spotStation?: string): boolean {
  const ps = String(parcelStation ?? "").trim();
  const ss = String(spotStation ?? "").trim();
  if (!ps || !ss) return true;
  if (ps.includes(ss) || ss.includes(ps)) return true;
  const pb = STATION_BRAND_RE.exec(ps)?.[0] ?? "";
  const sb = STATION_BRAND_RE.exec(ss)?.[0] ?? "";
  if (pb && sb && pb === sb) return true;
  if (/^(?:驿站|快递|代收点|快递点)$/.test(ps) || /^(?:驿站|快递|代收点|快递点)$/.test(ss)) return true;
  return false;
}

export function stationSearchKeywordFor(readyParcels: readonly ParcelRecord[]): string {
  for (const p of readyParcels) {
    const st = String(p.station ?? "");
    if (/菜鸟/.test(st)) return "菜鸟驿站";
    if (/丰巢/.test(st)) return "丰巢";
    if (/近邻宝/.test(st)) return "近邻宝";
    if (/兔喜/.test(st)) return "兔喜";
  }
  return "菜鸟驿站";
}

export interface ParcelGeofenceInput {
  labels?: readonly (string | undefined | null)[];
  lat?: number;
  lon?: number;
  accuracyM?: number;
  semanticStations?: readonly { label: string; lat: number; lon: number; radiusM?: number }[];
}

export interface ParcelGeofenceMatch {
  matched: ParcelRecord[];
  matchedBy: "label" | "station_spot" | "semantic_station";
  spotLabel: string;
}

export function matchParcelGeofence(
  parcels: readonly ParcelRecord[],
  stations: readonly ParcelStationSpot[],
  input: string | ParcelGeofenceInput,
): ParcelGeofenceMatch | null {
  const ready = parcels.filter((p) => p.status === "ready_for_pickup");
  if (!ready.length) return null;

  const opts: ParcelGeofenceInput = typeof input === "string" ? { labels: [input] } : input;
  const labels = (opts.labels ?? [])
    .map((x) => String(x ?? "").trim())
    .filter(Boolean);
  const hasCoord =
    typeof opts.lat === "number" &&
    typeof opts.lon === "number" &&
    Number.isFinite(opts.lat) &&
    Number.isFinite(opts.lon) &&
    (opts.accuracyM === undefined || opts.accuracyM <= COORD_MAX_ACC_M);

  for (const lbl of labels) {
    const labelMatched = ready.filter(
      (p) =>
        STATION_PLACE_RE.test(lbl) ||
        Boolean(p.station && (lbl.includes(p.station) || p.station.includes(lbl))),
    );
    if (labelMatched.length) {
      return { matched: labelMatched, matchedBy: "label", spotLabel: lbl };
    }
  }

  if (hasCoord) {
    const pos = { lat: opts.lat as number, lon: opts.lon as number };
    const hitSpots = stations
      .map((s) => ({
        spot: s,
        dist: parcelMetersBetween(pos, s),
        radius: Math.max(120, Math.min(260, Number(s.radiusM) || 160)),
      }))
      .filter((x) => x.dist <= x.radius)
      .sort((a, b) => a.dist - b.dist);

    for (const h of hitSpots) {
      const matched = ready.filter((p) => stationNamesCompatible(p.station, h.spot.station));
      if (matched.length) {
        return { matched, matchedBy: "station_spot", spotLabel: h.spot.station || "驿站" };
      }
    }

    for (const sem of opts.semanticStations ?? []) {
      if (!STATION_PLACE_RE.test(sem.label)) continue;
      const radius = Math.max(160, Math.min(260, Number(sem.radiusM) || 160));
      if (parcelMetersBetween(pos, sem) <= radius) {
        const matched = ready.filter((p) => stationNamesCompatible(p.station, sem.label));
        if (matched.length) {
          return { matched, matchedBy: "semantic_station", spotLabel: sem.label };
        }
      }
    }
  }

  return null;
}

export function formatParcelGeofenceMessage(matched: readonly ParcelRecord[], spotLabel?: string): string {
  const items = matched
    .slice(0, 4)
    .map((p) => {
      const label = p.itemSummary || p.carrier || "包裹";
      const code = p.pickupCode ? `【${p.pickupCode}】` : "";
      const st = p.station ? `@${p.station}` : "";
      return `${label}${code}${st}`;
    })
    .join("、");
  const place = spotLabel && STATION_PLACE_RE.test(spotLabel) ? spotLabel : "驿站";
  return `📦 你到了${place}附近，有 ${matched.length} 个待取快递：${items}`;
}

export function mentionsKnownParcelItem(userText: string, parcels: readonly ParcelRecord[]): boolean {
  if (!/(?:到了吗|到没|到了没|在哪|取件|签收|取了没|拿了没|取件码|取件号)/.test(userText)) return false;
  for (const p of parcels) {
    const item = (p.itemSummary || "").replace(/\s+/g, "").trim();
    if (item.length < 2) continue;
    if (userText.includes(item)) return true;
    for (let i = 0; i + 2 <= item.length; i++) {
      const sub = item.slice(i, i + 2);
      if (/^[\u4e00-\u9fff]{2}$/.test(sub) && userText.includes(sub)) return true;
    }
  }
  return false;
}

export function isParcelQuery(userText: string, parcels: readonly ParcelRecord[] = []): boolean {
  const text = String(userText || "").trim();
  if (!text) return false;
  return PARCEL_ASK_RE.test(text) || mentionsKnownParcelItem(text, parcels);
}

export function formatParcelQueryContext(
  userText: string,
  all: readonly ParcelRecord[],
  now = Date.now(),
): string {
  const text = String(userText || "").trim();
  if (!text || !isParcelQuery(text, all)) return "";

  const ready = all.filter((p) => p.status === "ready_for_pickup");
  const waiting = all.filter((p) => p.status === "waiting_arrival");
  const picked = all.filter((p) => p.status === "picked_up");
  const todayKey = appDayKey(now);
  const pickedToday = picked.filter((p) => appDayKey(p.pickedUpAt ?? p.updatedAt) === todayKey);
  const pickedRecent = picked.filter((p) => now - (p.pickedUpAt ?? p.updatedAt) <= 7 * 86_400_000);

  if (!ready.length && !waiting.length && !pickedRecent.length) {
    return "（系统·快递取件管家：当前没有记录在册的待取、在途或近 7 天已取快递，如实告知，并可提醒他把菜鸟待取件页或订单物流页截图发来即可自动记单号和取件码。）";
  }

  const withCode = ready.filter((p) => Boolean(p.pickupCode)).length;
  const noCode = ready.length - withCode;
  const lines: string[] = [
    `（系统·快递取件管家实时台账，只照实答，绝不编造取件码或单号）：`,
    `· 总览：待取件 ${ready.length} 件（其中有取件码 ${withCode} 件${noCode > 0 ? `、暂无取件码 ${noCode} 件` : "，全都有取件码"}）；在途待到站 ${waiting.length} 件；今日已取 ${pickedToday.length} 件（近 7 天共已取 ${pickedRecent.length} 件）。`,
  ];

  const fmtOne = (p: ParcelRecord) => {
    const name = p.itemSummary ? `「${p.itemSummary}」` : "";
    const carrier = p.carrier || "快递";
    const code = p.pickupCode ? ` 取件码=${p.pickupCode}` : p.status === "ready_for_pickup" ? "（暂无取件码，可截菜鸟图补齐）" : "";
    const station = p.station ? ` @${p.station}` : "";
    const tail = p.trackingNo ? ` [单号${p.trackingNo.length > 6 ? `…${p.trackingNo.slice(-4)}` : p.trackingNo}]` : "";
    const trace = p.lastTrace ? ` 最新物流:${p.lastTrace.slice(0, 42)}` : "";
    return `${carrier}${name}${code}${station}${tail}${trace}`;
  };

  if (ready.length) {
    lines.push(`· 待取件明细（未取）：${ready.slice(0, 10).map(fmtOne).join("；")}`);
  }
  if (waiting.length) {
    lines.push(`· 在途待到站明细（未到）：${waiting.slice(0, 10).map(fmtOne).join("；")}`);
  }
  if (pickedRecent.length) {
    lines.push(
      `· 近 7 天已取/已签收明细：${pickedRecent
        .slice(0, 10)
        .map((p) => {
          const name = p.itemSummary ? `「${p.itemSummary}」` : p.carrier || "快递";
          const code = p.pickupCode ? ` 原取件码=${p.pickupCode}` : "";
          const station = p.station ? `@${p.station}` : "";
          const tail = p.trackingNo ? `[…${p.trackingNo.slice(-4)}]` : "";
          return `${name}${code}${station}${tail}`;
        })
        .join("、")}`,
    );
    if (!ready.length && pickedToday.length) {
      lines.push("· 说明：待取件已归零，若用户追问取件码，可报出今日已签收项的原取件码并说明系统已收到签收记录。");
    }
  }
  return lines.join("\n");
}

export function formatCloudParcelMemoryLine(all: readonly ParcelRecord[], now = Date.now()): string {
  const ready = all.filter((p) => p.status === "ready_for_pickup");
  const waiting = all.filter((p) => p.status === "waiting_arrival");
  const pickedRecent = all.filter(
    (p) => p.status === "picked_up" && now - (p.pickedUpAt ?? p.updatedAt) <= 7 * 86_400_000,
  );
  if (!ready.length && !waiting.length && !pickedRecent.length) {
    return "快递取件码实时台账：当前暂无待取或近7天已取快递记录。";
  }
  const parts: string[] = [];
  if (ready.length) {
    const items = ready.slice(0, 8).map((p) => {
      const label = p.itemSummary || p.carrier || "快递";
      return `${label}${p.pickupCode ? ` 取件码 ${p.pickupCode}` : "（暂无取件码）"}${p.station ? ` @${p.station}` : ""}`;
    });
    parts.push(`待取件(${ready.length})：${items.join("；")}`);
  } else {
    parts.push("待取件(0)");
  }
  if (waiting.length) {
    parts.push(`在途(${waiting.length})`);
  }
  if (pickedRecent.length) {
    const items = pickedRecent.slice(0, 5).map((p) => {
      const label = p.itemSummary || p.carrier || "快递";
      return `${label}${p.pickupCode ? ` 原取件码 ${p.pickupCode}` : ""}${p.station ? ` @${p.station}` : ""}`;
    });
    parts.push(`近7天已签收(${pickedRecent.length})：${items.join("；")}`);
  }
  return `快递取件码/菜鸟驿站实时台账：${parts.join("｜")}`.slice(0, 580);
}
