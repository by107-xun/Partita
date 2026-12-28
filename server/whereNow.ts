import fs from "node:fs";
import { execFile } from "node:child_process";
import { dataPath } from "./paths";
import { privacyOn } from "./privacy";
import { type Observation, registerObservationSource } from "./perception/observations";
import { getAppOffsetMin } from "./timezone";
import { metersBetween, noteTrail, noteTrailBackfill, trailSince } from "./whereTrail";
import { recordWorldLocationTransition } from "./observed/ambientWorld";

export type WhereSource = "phone" | "watch" | "said" | "pc";
export interface WhereFix {
  source: WhereSource;
  place?: string;
  lat?: number;
  lon?: number;
  datum?: "wgs84" | "gcj02";
  accuracyM?: number;
  speedMps?: number;
  atMs: number;
}

export const WHERE_FRESH_MS: Record<WhereSource, number> = { phone: 30 * 60_000, watch: 30 * 60_000, said: 4 * 3600_000, pc: 30 * 60_000 };
export const PC_MAX_ACC_M = 100;
const ORDER: WhereSource[] = ["phone", "watch", "said", "pc"];

export function bestWhere(fixes: Partial<Record<WhereSource, WhereFix>>, now: number): WhereFix | null {
  for (const s of ORDER) {
    const f = fixes[s];
    if (!f || now - f.atMs > WHERE_FRESH_MS[s] || f.atMs > now + 60_000) continue;
    if (s === "pc" && !(typeof f.accuracyM === "number" && f.accuracyM <= PC_MAX_ACC_M)) continue;
    if (!f.place && !(Number.isFinite(f.lat) && Number.isFinite(f.lon))) continue;
    return f;
  }
  return null;
}

const PLACE_TAIL = "(?:校区|学校|大学|学院|宿舍|实验室|图书馆|食堂|教室|教学楼|公司|单位|办公室|小区|大道|路|街|地铁站|火车站|高铁站|站|广场|商场|医院|公园|酒店|宾馆|机场|中心|大厦|楼|馆|村|镇|县|区|市)";
const SAID_AT = new RegExp(`我(?:现在|这会儿|今天|目前|刚|已经)?人?(?:在|到了|到|回到|回)([\\u4e00-\\u9fa5A-Za-z0-9]{2,10}?${PLACE_TAIL})(?:了|呢|啦|这边|这儿|这里|那边|附近)*(?=[，。！？,.!?\\s]|$)`);
const NAMED_NEAR = new RegExp(`([\\u4e00-\\u9fa5A-Za-z0-9]{2,10}?${PLACE_TAIL})的?(?:附近|周围|周边|旁边|一带)`);
const NEAR_REF = /附近|周围|周边|旁边|离我近|就近|近一点|这边的|楼下/;

export function placeSaidIn(text: string): string {
  const m = SAID_AT.exec(String(text || "").trim());
  return m ? m[1] : "";
}

export function nearNamedPlace(text: string): boolean {
  const m = NAMED_NEAR.exec(String(text || ""));
  if (!m) return false;
  const head = m[1].replace(new RegExp(`${PLACE_TAIL}$`), "");
  return !/(我|我们|咱|咱们|你|你们|他|她|他们)$/.test(head);
}

export function placeFromAnswer(text: string): string {
  const t = String(text || "").trim();
  return placeSaidIn(t) || t.replace(/^(就按|按|就在|在|去)/, "").replace(/(这边|那边|这儿|那儿|这里|那里|附近|一带|周围|周边)?(找|找吧|吧|呀|啊|呗)?[。！!？?，,~～]*$/, "").trim() || t;
}

export const WHERE_ASK_LINE = "按哪儿找？你这会儿在哪一带？";

export function declinesWhereAsk(text: string): boolean {
  return /不用|算了|不找|别找|不要了|不弄|别弄|先不|不必|没事了/.test(String(text || ""));
}

export function saysNear(text: string): boolean { return NEAR_REF.test(String(text || "")); }

export function needWhereAsk(text: string, fix: WhereFix | null, ownWords = text): boolean {
  return saysNear(text) && !nearNamedPlace(ownWords) && !fix;
}

const A = 6378245.0, EE = 0.00669342162296594323;
function outOfChina(lat: number, lon: number): boolean { return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271; }
function tLat(x: number, y: number): number {
  let r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  r += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3;
  r += ((20 * Math.sin(y * Math.PI) + 40 * Math.sin((y / 3) * Math.PI)) * 2) / 3;
  r += ((160 * Math.sin((y / 12) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30)) * 2) / 3;
  return r;
}
function tLon(x: number, y: number): number {
  let r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  r += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3;
  r += ((20 * Math.sin(x * Math.PI) + 40 * Math.sin((x / 3) * Math.PI)) * 2) / 3;
  r += ((150 * Math.sin((x / 12) * Math.PI) + 300 * Math.sin((x / 30) * Math.PI)) * 2) / 3;
  return r;
}
export function wgs84ToGcj02(lat: number, lon: number): { lat: number; lon: number } {
  if (outOfChina(lat, lon)) return { lat, lon };
  let dLat = tLat(lon - 105, lat - 35), dLon = tLon(lon - 105, lat - 35);
  const rad = (lat / 180) * Math.PI;
  const magic = 1 - EE * Math.sin(rad) ** 2, sq = Math.sqrt(magic);
  dLat = (dLat * 180) / (((A * (1 - EE)) / (magic * sq)) * Math.PI);
  dLon = (dLon * 180) / ((A / sq) * Math.cos(rad) * Math.PI);
  return { lat: lat + dLat, lon: lon + dLon };
}

const SOURCE_LABEL: Record<WhereSource, string> = { phone: "手机定位", watch: "手表定位", said: "他自己说的", pc: "电脑定位" };

let cachedPoiResolver: ((lat: number, lon: number) => string) | null = null;
export function registerCachedPoiResolver(fn: (lat: number, lon: number) => string): void {
  cachedPoiResolver = fn;
}

export function bestPlaceLabelForFix(f: WhereFix | null | undefined): string {
  if (!f) return "";
  if (f.source === "said") return f.place?.trim() || "";
  if (Number.isFinite(f.lat) && Number.isFinite(f.lon) && cachedPoiResolver) {
    try {
      const poi = cachedPoiResolver(f.lat as number, f.lon as number).trim();
      if (poi) return poi;
    } catch {  }
  }
  return f.place?.trim() || "";
}

export function whereLine(f: WhereFix, now: number): string {
  const min = Math.max(0, Math.round((now - f.atMs) / 60_000));
  const age = min < 1 ? "刚刚" : min < 60 ? `${min} 分钟前` : `${Math.round(min / 60)} 小时前`;
  const place = bestPlaceLabelForFix(f);
  if (place) return `${SOURCE_LABEL[f.source]}（${age}）：他在「${place}」`;
  const g = f.datum === "gcj02" ? { lat: f.lat!, lon: f.lon! } : wgs84ToGcj02(f.lat!, f.lon!);
  const acc = typeof f.accuracyM === "number" ? `，误差约 ${Math.round(f.accuracyM)} 米` : "";
  return `${SOURCE_LABEL[f.source]}（${age}${acc}）：坐标 ${g.lat.toFixed(3)},${g.lon.toFixed(3)}`
    + "（GCJ-02，高德 / 腾讯地图直接用；百度地图要再转 BD-09；只精确到约百米）";
}

export function whereaboutsBlock(said: string, fix: WhereFix | null, now: number, ownWords = said): string {
  if (!saysNear(said)) return "";
  const guessed = "· 任务书里「你的理解」那行要是写了某个地方，那是猜的（从记忆 / 上文补的），不算他这会儿在哪。\n";
  const ip = "· ★ 别拿 IP 定位当他的位置：IP 只能定到城市，落在市中心，离他可能很远。\n";
  const head = "【他在哪（他说「附近 / 周围」时用）】\n";
  if (nearNamedPlace(ownWords)) return head + "· 他话里点了地方，就按他说的那个地方找。\n" + ip + "· 结果开头写明按哪里找的。";
  if (fix) return head + `· ${whereLine(fix, now)}\n` + guessed + ip + "· 按这个位置找；结果开头写明按哪里找的。";
  return head + guessed + ip + "· 不知道他这会儿在哪：结果开头写明按哪里找的，让他好纠正。";
}

export function privateWhereBlock(said: string): string {
  if (!saysNear(said)) return "";
  return "【他在哪】隐私模式开着：不给他的位置。★ 别自己去定位（IP 定位、浏览器定位都不行）；"
    + "他话里点了地方就按那个找，没点就别猜具体在哪 —— 结果开头写明「没按你的位置找」，请他说个地方。";
}

let cache: Partial<Record<WhereSource, WhereFix>> | null = null;
function file(): string { return dataPath("where-now.json"); }
function load(): Partial<Record<WhereSource, WhereFix>> {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(file(), "utf8")) || {}; } catch { cache = {}; }
  return cache!;
}

export function noteWhere(fix: WhereFix): void {
  const all = load();
  const prev = all[fix.source];
  all[fix.source] = fix;
  try { fs.writeFileSync(file(), JSON.stringify(all, null, 2)); } catch (e) { console.warn("[位置] 存不下：", (e as Error).message); }
  if (fix.source === "said" && fix.place && fix.place !== prev?.place) {
    try {
      recordWorldLocationTransition({
        prevPlace: prev?.place,
        nextPlace: fix.place,
        source: "said",
        atMs: fix.atMs,
      });
    } catch {  }
  }
}

export const STATIONARY_PHONE_MAX_AGE_MS = 6 * 3600_000;
export const STATIONARY_PHONE_MAX_ACC_M = 200;

export function latestPhoneFixFrom(
  fixes: Partial<Record<WhereSource, WhereFix>>,
  now: number,
  maxAgeMs = STATIONARY_PHONE_MAX_AGE_MS,
): WhereFix | null {
  const f = fixes.phone;
  if (!f || !Number.isFinite(f.lat) || !Number.isFinite(f.lon)) return null;
  if (f.atMs > now + 60_000 || now - f.atMs > maxAgeMs) return null;
  if (typeof f.accuracyM === "number" && f.accuracyM > STATIONARY_PHONE_MAX_ACC_M) return null;
  return f;
}

export function currentWhere(now = Date.now()): WhereFix | null { return bestWhere(load(), now); }

export function latestKnownPhoneFix(now = Date.now(), maxAgeMs = STATIONARY_PHONE_MAX_AGE_MS): WhereFix | null {
  if (privacyOn()) return null;
  return latestPhoneFixFrom(load(), now, maxAgeMs);
}

export interface RecentPhoneFix {
  lat: number;
  lon: number;
  accuracyM?: number;
  speedMps?: number;
  atMs: number;
}
const phoneFixRing: RecentPhoneFix[] = [];
const PHONE_FIX_RING_MAX = 8;

export function recentPhoneFixes(now = Date.now()): readonly RecentPhoneFix[] {
  if (privacyOn()) return [];
  return phoneFixRing.filter((f) => now - f.atMs <= 20 * 60_000);
}
export function _resetPhoneFixesForTest(): void { phoneFixRing.length = 0; }

export function acceptPhoneFix(
  p: { lat: number; lon: number; accuracyM?: number; datum?: "wgs84" | "gcj02"; atMs?: number; place?: string; speedMps?: number; speedAccMps?: number; backfill?: boolean; source?: "phone" | "watch" },
  now = Date.now(),
): boolean {
  const lat = Number(p?.lat), lon = Number(p?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return false;
  const atMs = Number.isFinite(p.atMs) ? Math.min(Number(p.atMs), now) : now;
  const src: "phone" | "watch" = p.source === "watch" ? "watch" : "phone";
  const place = String(p.place ?? "").replace(/[^\u4e00-\u9fa5A-Za-z0-9·\-（）() ]/g, "").trim().slice(0, 40);
  const acc = Number.isFinite(p.accuracyM) ? Number(p.accuracyM) : undefined;
  const speedRaw = Number(p.speedMps);
  const speedMps = Number.isFinite(speedRaw) && speedRaw >= 0 && speedRaw < 100 ? Math.round(speedRaw * 100) / 100 : undefined;
  const existing = load()[src];
  const prevCoarse = existing && Number.isFinite(existing.lat) && Number.isFinite(existing.lon)
    ? coarseCoordKey(existing.lat as number, existing.lon as number)
    : "";
  const isOlderThanLive = Boolean(existing && atMs < existing.atMs);
  if (!p.backfill || !isOlderThanLive) {
    noteWhere({
      source: src, lat, lon, datum: p.datum === "gcj02" ? "gcj02" : "wgs84",
      accuracyM: acc, ...(speedMps !== undefined ? { speedMps } : {}), atMs, ...(place ? { place } : {}),
    });
  }
  const trailFix = { lat, lon, accuracyM: acc, atMs, ...(place ? { place } : {}) };
  if (p.backfill) noteTrailBackfill([trailFix], now);
  else noteTrail(trailFix, now);
  if (!p.backfill && !privacyOn() && (acc === undefined || acc <= 300)) {
    phoneFixRing.push({ lat, lon, accuracyM: acc, ...(speedMps !== undefined ? { speedMps } : {}), atMs });
    if (phoneFixRing.length > PHONE_FIX_RING_MAX) phoneFixRing.splice(0, phoneFixRing.length - PHONE_FIX_RING_MAX);
  }
  const nextCoarse = coarseCoordKey(lat, lon);
  if (!p.backfill && !isOlderThanLive && (nextCoarse !== prevCoarse || (place && place !== existing?.place))) {
    try {
      recordWorldLocationTransition({
        prevPlace: existing?.place,
        nextPlace: place || undefined,
        prevCoarseKey: prevCoarse || undefined,
        nextCoarseKey: nextCoarse,
        source: src,
        atMs,
      });
    } catch {  }
  }
  if (!p.backfill && !isOlderThanLive && nextCoarse !== prevCoarse) {
    for (const cb of coarseChangeListeners) {
      try { cb(nextCoarse); } catch {  }
    }
  }
  return true;
}

export function localizeNearQuery(query: string, ownWords: string, fix: WhereFix | null): string {
  if (!fix?.place || !saysNear(`${ownWords} ${query}`) || nearNamedPlace(ownWords) || nearNamedPlace(query)) return query;
  if (query.includes(fix.place)) return query;
  return NEAR_REF.test(query) ? query.replace(NEAR_REF, `${fix.place}附近`) : `${fix.place}附近 ${query}`;
}

const PROBE_PS = [
  "Add-Type -AssemblyName System.Device",
  "$w = New-Object System.Device.Location.GeoCoordinateWatcher([System.Device.Location.GeoPositionAccuracy]::High)",
  "if (-not $w.TryStart($true, [TimeSpan]::FromSeconds(10))) { 'NONE'; exit }",
  "$i = 0; while ($w.Position.Location.IsUnknown -and $i -lt 20) { Start-Sleep -Milliseconds 500; $i++ }",
  "$l = $w.Position.Location; $w.Stop()",
  "$c = [System.Globalization.CultureInfo]::InvariantCulture",
  "if ($l.IsUnknown) { 'NONE' } else { 'FIX|' + $l.Latitude.ToString($c) + '|' + $l.Longitude.ToString($c) + '|' + $l.HorizontalAccuracy.ToString($c) }",
].join("\n");

export function parsePcProbe(out: string, now: number): WhereFix | null {
  const line = String(out || "").split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith("FIX|"));
  if (!line) return null;
  const [, a, b, c] = line.split("|");
  const lat = Number(a), lon = Number(b), acc = Number(c);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { source: "pc", lat, lon, datum: "wgs84", accuracyM: Number.isFinite(acc) ? acc : undefined, atMs: now };
}

export function probePc(): Promise<WhereFix | null> {
  const encoded = Buffer.from(PROBE_PS, "utf16le").toString("base64");
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
      { windowsHide: true, timeout: 30_000, encoding: "utf8" },
      (err, stdout) => resolve(err ? null : parsePcProbe(stdout, Date.now())));
  });
}

export function readWhereObservation(f: WhereFix | null, now: number): Observation[] {
  if (!f) return [];
  const place = bestPlaceLabelForFix(f);
  const g = place ? null : f.datum === "gcj02" ? { lat: f.lat!, lon: f.lon! } : wgs84ToGcj02(f.lat!, f.lon!);
  return [{
    source: SOURCE_LABEL[f.source], scope: f.source === "pc" ? "device" : "person", subject: "owner", kind: "place",
    value: place || `${g!.lat.toFixed(3)},${g!.lon.toFixed(3)}`,
    ...(typeof f.accuracyM === "number" ? { detail: `误差约 ${Math.round(f.accuracyM)} 米` } : {}),
    confidence: f.source === "said" ? 0.7 : f.source === "phone" ? 0.6 : 0.4, at: f.atMs,
    extra: { datum: "gcj02", where: f.source },
  }];
}
let whereObsRegistered = false;
export function registerWhereObservation(): void {
  if (whereObsRegistered) return;
  whereObsRegistered = true;
  registerObservationSource({ name: "位置", read: (now) => readWhereObservation(currentWhere(now), now) });
}

export const PC_WEATHER_MAX_ACC_M = 5000;

export function coarseCoordKey(lat: number, lon: number): string {
  return `${(Math.round(lat * 10) / 10).toFixed(1)},${(Math.round(lon * 10) / 10).toFixed(1)}`;
}

export function extractCityFromPlace(place?: string): string {
  const s = String(place ?? "").trim();
  if (!s) return "";
  const muni = /^(北京|上海|天津|重庆|香港|澳门)/.exec(s);
  if (muni) return muni[1] === "香港" || muni[1] === "澳门" ? muni[1] : `${muni[1]}市`;
  const noProv = s.replace(/^[\u4e00-\u9fff]{2,8}(?:省|自治区)/, "");
  const m = /^([\u4e00-\u9fff]{2,8}(?:市|自治州|地区|盟))/.exec(noProv);
  if (m) return m[1];
  return "";
}

export function isLongitudeConsistentWithTz(lon: number, appOffsetMin: number): boolean {
  if (!Number.isFinite(lon) || !Number.isFinite(appOffsetMin)) return true;
  const expectedLon = (appOffsetMin / 60) * 15;
  let diff = ((lon - expectedLon + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return Math.abs(diff) <= 50;
}

export interface LocationDeviceEntry {
  id: string;
  kind: "phone" | "watch" | "pc";
  name: string;
  lat: number;
  lon: number;
  accuracyM?: number;
  city?: string;
  place?: string;
  online?: boolean;
  updatedAt: number;
}

export interface LastMobileLocation {
  lat: number;
  lon: number;
  kind: "phone" | "watch" | "trail" | "weather_cell" | "semantic";
  city?: string;
  place?: string;
  updatedAt: number;
}

export interface LocationConsensus {
  lat: number;
  lon: number;
  coarseLat: number;
  coarseLon: number;
  coarseKey: string;
  city?: string;
  decidedBy: "phone_pair" | "majority" | "tie_break" | "last_mobile" | "pc_default";
  reason: string;
}

export const LOCATION_VOTE_CLUSTER_M = 30_000;
export const LOCATION_VOTE_FRESH_MS = 2 * 3600_000;
export const LAST_MOBILE_LOC_MAX_AGE_MS = 14 * 86_400_000;

const coarseChangeListeners = new Set<(coarseKey: string) => void>();
export function onCoarseLocationChange(cb: (coarseKey: string) => void): () => void {
  coarseChangeListeners.add(cb);
  return () => { coarseChangeListeners.delete(cb); };
}

function validCoord(lat: unknown, lon: unknown): boolean {
  return (
    typeof lat === "number" &&
    typeof lon === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180
  );
}

function toConsensus(
  lat: number,
  lon: number,
  cityRaw: string | undefined,
  placeRaw: string | undefined,
  decidedBy: LocationConsensus["decidedBy"],
  reason: string,
): LocationConsensus {
  const coarseLat = Math.round(lat * 10) / 10;
  const coarseLon = Math.round(lon * 10) / 10;
  const city = (cityRaw?.trim() || extractCityFromPlace(placeRaw) || "").slice(0, 20);
  return {
    lat,
    lon,
    coarseLat,
    coarseLon,
    coarseKey: `${coarseLat.toFixed(1)},${coarseLon.toFixed(1)}`,
    ...(city ? { city } : {}),
    decidedBy,
    reason,
  };
}

export function resolveLocationConsensus(
  devices: readonly LocationDeviceEntry[],
  opts: { now?: number; lastMobile?: LastMobileLocation | null; appOffsetMin?: number } = {},
): LocationConsensus | null {
  const now = opts.now ?? Date.now();
  const valid = devices.filter((d) => {
    if (!validCoord(d.lat, d.lon)) return false;
    if (d.updatedAt > now + 60_000) return false;
    const maxAge = d.online ? 6 * 3600_000 : LOCATION_VOTE_FRESH_MS;
    if (now - d.updatedAt > maxAge) return false;
    if (d.kind === "pc") {
      if (typeof d.accuracyM !== "number" || d.accuracyM > PC_WEATHER_MAX_ACC_M) return false;
      if (typeof opts.appOffsetMin === "number" && !isLongitudeConsistentWithTz(d.lon, opts.appOffsetMin)) return false;
    }
    return true;
  });

  const pc = valid.find((d) => d.kind === "pc");
  const external = valid.filter((d) => d.kind !== "pc");
  const lastMobile =
    opts.lastMobile &&
    validCoord(opts.lastMobile.lat, opts.lastMobile.lon) &&
    opts.lastMobile.updatedAt <= now + 60_000 &&
    now - opts.lastMobile.updatedAt <= LAST_MOBILE_LOC_MAX_AGE_MS
      ? opts.lastMobile
      : null;

  if (external.length === 0) {
    if (lastMobile) {
      const label =
        lastMobile.kind === "watch" ? "手表"
          : lastMobile.kind === "trail" ? "手机轨迹"
            : lastMobile.kind === "weather_cell" ? "上次手机定位区县"
              : lastMobile.kind === "semantic" ? "常用语义地点"
                : "手机";
      return toConsensus(
        lastMobile.lat,
        lastMobile.lon,
        lastMobile.city,
        lastMobile.place,
        "last_mobile",
        `手机/手表暂无实时坐标，沿用最近${label}位置`,
      );
    }
    if (pc) {
      return toConsensus(pc.lat, pc.lon, pc.city, pc.place, "pc_default", "无移动端位置记录，采用校验通过的电脑位置");
    }
    return null;
  }

  if (external.length === 1 && external[0].kind === "phone") {
    const phone = external[0];
    return toConsensus(
      phone.lat,
      phone.lon,
      phone.city,
      phone.place,
      "phone_pair",
      `手机定型：采用「${phone.name || "手机"}」定位`,
    );
  }

  const participants = pc ? [pc, ...external] : [...external];
  interface Cluster {
    anchor: LocationDeviceEntry;
    members: LocationDeviceEntry[];
    hasPhone: boolean;
    hasWatch: boolean;
    hasPc: boolean;
    latestAt: number;
  }
  const clusters: Cluster[] = [];
  const kindRank = { phone: 0, watch: 1, pc: 2 };
  const sorted = [...participants].sort((a, b) => kindRank[a.kind] - kindRank[b.kind] || b.updatedAt - a.updatedAt);
  for (const d of sorted) {
    let hit = clusters.find((c) => metersBetween(c.anchor, d) <= LOCATION_VOTE_CLUSTER_M);
    if (!hit) {
      hit = { anchor: d, members: [], hasPhone: false, hasWatch: false, hasPc: false, latestAt: 0 };
      clusters.push(hit);
    }
    hit.members.push(d);
    if (d.kind === "phone") hit.hasPhone = true;
    if (d.kind === "watch") hit.hasWatch = true;
    if (d.kind === "pc") hit.hasPc = true;
    if (d.updatedAt > hit.latestAt) hit.latestAt = d.updatedAt;
  }

  const ranked = clusters.sort((a, b) => {
    if (b.members.length !== a.members.length) return b.members.length - a.members.length;
    if (a.hasPhone !== b.hasPhone) return a.hasPhone ? -1 : 1;
    if (a.hasWatch !== b.hasWatch) return a.hasWatch ? -1 : 1;
    if (a.hasPc !== b.hasPc) return a.hasPc ? -1 : 1;
    return b.latestAt - a.latestAt;
  });

  const winner = ranked[0];
  const runnerUp = ranked[1];
  const isMajority = !runnerUp || winner.members.length > runnerUp.members.length;
  const rep = winner.anchor;
  const cityHit = winner.members.map((m) => m.city || extractCityFromPlace(m.place)).find(Boolean);
  const names = winner.members.map((m) => m.name || SOURCE_LABEL[m.kind]).join("、");
  if (isMajority) {
    return toConsensus(
      rep.lat,
      rep.lon,
      cityHit,
      rep.place,
      "majority",
      `多位置多数表决（${winner.members.length}/${participants.length}：${names}）`,
    );
  }
  const tieKind = winner.hasPhone ? "手机" : winner.hasWatch ? "手表" : "电脑";
  return toConsensus(
    rep.lat,
    rep.lon,
    cityHit,
    rep.place,
    "tie_break",
    `多位置票数持平（${winner.members.length}/${participants.length}），按手机优先采用含${tieKind}的位置`,
  );
}

export function resolveCurrentCoarseLocation(now = Date.now()): LocationConsensus | null {
  if (privacyOn()) return null;
  const fixes = load();
  const devices: LocationDeviceEntry[] = [];
  if (fixes.phone && validCoord(fixes.phone.lat, fixes.phone.lon)) {
    devices.push({
      id: "phone",
      kind: "phone",
      name: "手机",
      lat: fixes.phone.lat as number,
      lon: fixes.phone.lon as number,
      accuracyM: fixes.phone.accuracyM,
      place: fixes.phone.place,
      updatedAt: fixes.phone.atMs,
    });
  }
  if (fixes.watch && validCoord(fixes.watch.lat, fixes.watch.lon)) {
    devices.push({
      id: "watch",
      kind: "watch",
      name: "手表",
      lat: fixes.watch.lat as number,
      lon: fixes.watch.lon as number,
      accuracyM: fixes.watch.accuracyM,
      place: fixes.watch.place,
      updatedAt: fixes.watch.atMs,
    });
  }
  if (fixes.pc && validCoord(fixes.pc.lat, fixes.pc.lon)) {
    devices.push({
      id: "pc",
      kind: "pc",
      name: "本机电脑",
      lat: fixes.pc.lat as number,
      lon: fixes.pc.lon as number,
      accuracyM: fixes.pc.accuracyM,
      place: fixes.pc.place,
      updatedAt: fixes.pc.atMs,
    });
  }

  let lastMobile: LastMobileLocation | null = null;
  const pickNewer = (cand: LastMobileLocation | null) => {
    if (!cand || !validCoord(cand.lat, cand.lon)) return;
    if (!lastMobile || cand.updatedAt > lastMobile.updatedAt) lastMobile = cand;
  };
  if (fixes.phone && validCoord(fixes.phone.lat, fixes.phone.lon)) {
    pickNewer({ lat: fixes.phone.lat as number, lon: fixes.phone.lon as number, kind: "phone", place: fixes.phone.place, updatedAt: fixes.phone.atMs });
  }
  if (fixes.watch && validCoord(fixes.watch.lat, fixes.watch.lon)) {
    pickNewer({ lat: fixes.watch.lat as number, lon: fixes.watch.lon as number, kind: "watch", place: fixes.watch.place, updatedAt: fixes.watch.atMs });
  }
  if (!lastMobile || now - (lastMobile as LastMobileLocation).updatedAt > 24 * 3600_000) {
    try {
      const stays = trailSince(now - LAST_MOBILE_LOC_MAX_AGE_MS);
      for (let i = stays.length - 1; i >= 0; i--) {
        const s = stays[i];
        if (!validCoord(s.lat, s.lon) || (typeof s.acc === "number" && s.acc > 500)) continue;
        pickNewer({ lat: s.lat, lon: s.lon, kind: "trail", place: s.place, updatedAt: s.last });
        break;
      }
    } catch {  }
  }
  if (!lastMobile) {
    try {
      const wp = dataPath("where-weather.json");
      if (fs.existsSync(wp)) {
        const raw = JSON.parse(fs.readFileSync(wp, "utf8")) as { from?: string; cell?: string; fetchedAt?: number };
        if (raw.from === "phone" && typeof raw.cell === "string" && raw.cell.includes(",")) {
          const [la, lo] = raw.cell.split(",").map(Number);
          if (validCoord(la, lo)) {
            pickNewer({ lat: la, lon: lo, kind: "weather_cell", updatedAt: Number(raw.fetchedAt) || now });
          }
        }
      }
    } catch {  }
  }
  if (!lastMobile) {
    try {
      const sp = dataPath("where-semantic.json");
      if (fs.existsSync(sp)) {
        const raw = JSON.parse(fs.readFileSync(sp, "utf8")) as {
          places?: Array<{ lat?: number; lon?: number; category?: string; lastSeenAt?: number; updatedAt?: number }>;
        };
        const sorted = (raw.places ?? [])
          .filter((x) => validCoord(x.lat, x.lon))
          .sort((a, b) => (b.lastSeenAt ?? b.updatedAt ?? 0) - (a.lastSeenAt ?? a.updatedAt ?? 0));
        const hit = sorted[0];
        if (hit) {
          pickNewer({
            lat: hit.lat as number,
            lon: hit.lon as number,
            kind: "semantic",
            updatedAt: Number(hit.lastSeenAt ?? hit.updatedAt) || now,
          });
        }
      }
    } catch {  }
  }

  return resolveLocationConsensus(devices, { now, lastMobile, appOffsetMin: getAppOffsetMin(now) });
}

export function pcUsableForWeather(f: WhereFix | undefined, now: number, appOffsetMin?: number): { lat: number; lon: number } | null {
  if (!f || !Number.isFinite(f.lat) || !Number.isFinite(f.lon) || now - f.atMs > 2 * 3600_000) return null;
  if (typeof f.accuracyM !== "number" || f.accuracyM > PC_WEATHER_MAX_ACC_M) return null;
  if (typeof appOffsetMin === "number" && !isLongitudeConsistentWithTz(f.lon as number, appOffsetMin)) return null;
  return { lat: f.lat as number, lon: f.lon as number };
}

export function pcFixForWeather(now = Date.now()): { lat: number; lon: number } | null {
  return privacyOn() ? null : pcUsableForWeather(load().pc, now, getAppOffsetMin(now));
}

let pcTimer: ReturnType<typeof setInterval> | null = null;
export function startPcWhere(): void {
  if (pcTimer || process.platform !== "win32" || process.env.PARTITA_PC_LOCATION === "0") return;
  let said = false;
  const tick = async () => {
    if (privacyOn()) return;
    const f = await probePc();
    if (!f) return;
    noteWhere(f);
    const ok = typeof f.accuracyM === "number" && f.accuracyM <= PC_MAX_ACC_M;
    if (!said || ok) console.log(`[位置] 电脑定位：误差约 ${Math.round(f.accuracyM ?? -1)} 米${ok ? "，够准，可以当他的位置" : `，超过 ${PC_MAX_ACC_M} 米，不当位置用`}`);
    said = true;
  };
  setTimeout(() => { void tick(); }, 60_000).unref?.();
  pcTimer = setInterval(() => { void tick(); }, 30 * 60_000);
  pcTimer.unref?.();
}
