import fs from "node:fs";
import { dataPath } from "./paths";
import { privacyOn } from "./privacy";
import { registerCachedPoiResolver, wgs84ToGcj02 } from "./whereNow";
import { applyPlaceNames, metersBetween, onTrailCleared, stayMs, trailSince, type Spot, type Stay } from "./whereTrail";
import { appDayKey, appStartOfDay } from "./timezone";

export interface PlaceName { lat: number; lon: number; name: string; at: number;  refined?: boolean }
interface PlaceFile { places: PlaceName[]; day: string; regeo: number; search: number; pausedUntil: number }
export interface SpotCheckAsk { id: string; spot: Spot; word: string }
export interface PlaceDeps {
  get?: (path: string, query: Record<string, string>) => Promise<unknown>;
  spotChecks?: () => SpotCheckAsk[];
  noteCheck?: (id: string, check: { word: string; n: number; names: string[] }) => void;
}

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const KEEP_MS = 30 * DAY_MS;
const LOOKUP_MIN_MS = 4 * 60_000;
const PRIVATE_DAY_MS = 6 * HOUR_MS;
const WARMUP_MS = 48 * HOUR_MS;
const NEAR_M = 55;
const OPEN_TRUST_MS = 3 * HOUR_MS;
const RECENT_MS = 24 * HOUR_MS;
const MAX_ACC_M = 150;
const MAX_REGEO_PER_DAY = 30;
const MAX_SEARCH_PER_DAY = 15;
const SEARCH_RADIUS_M = 100;
const PAUSE_LIMITED_MS = HOUR_MS;
const PAUSE_ERROR_MS = 6 * HOUR_MS;
const NIGHT_END_H = 5;

const shanghaiDay = (ms: number) => appDayKey(ms);
const midnightOf = (ms: number) => appStartOfDay(ms);

export function coversNight(s: Stay, now: number): boolean {
  const end = s.from + stayMs(s, now);
  for (let t = midnightOf(s.from); t < end; t += DAY_MS) if (s.from < t + NIGHT_END_H * HOUR_MS && end > t) return true;
  return false;
}

export function isPrivateSpot(s: Stay, stays: readonly Stay[], now: number): boolean {
  const here = [...stays.filter((x) => metersBetween(x, s) <= NEAR_M), s];
  if (here.some((x) => coversNight(x, now))) return true;
  const perDay = new Map<string, number>();
  for (const x of new Set(here)) perDay.set(shanghaiDay(x.from), (perDay.get(shanghaiDay(x.from)) ?? 0) + stayMs(x, now));
  return [...perDay.values()].some((ms) => ms > PRIVATE_DAY_MS);
}

export function readyToLook(stays: readonly Stay[], now: number): boolean {
  return !!stays[0] && now - stays[0].from >= WARMUP_MS && stays.some((s) => coversNight(s, now));
}

export function isCoarseAreaName(name: string): boolean {
  const s = String(name ?? "").trim();
  if (!s) return false;
  if (/(?:楼|馆|堂|苑|栋|幢|座|大厦|食堂|餐厅|宿舍|公寓|实验室|医院|门诊|广场|商场|中心|体育场|礼堂|剧院|超市|站)[A-Za-z0-9号区期]*$/.test(s)) {
    return false;
  }
  return /(?:大学|校区|大学城|工业园|产业园|科技园|软件园|高新区|科学园|开发区|生态园|度假区|风景区|景区)(?:[（(][^）)]{1,14}[）)])?$/.test(s);
}

export function dueForLookup(stays: readonly Stay[], places: readonly PlaceName[], now: number): Stay | null {
  if (!readyToLook(stays, now)) return null;
  for (let i = stays.length - 1; i >= 0; i--) {
    const s = stays[i];
    if (stayMs(s, now) < LOOKUP_MIN_MS) continue;
    if (s.left ? now - s.left > RECENT_MS : now - s.last > OPEN_TRUST_MS) continue;
    if (typeof s.acc === "number" && s.acc > MAX_ACC_M) continue;
    if (isPrivateSpot(s, stays, now)) continue;
    const nearbyPlaces = places.filter((p) => metersBetween(p, s) <= NEAR_M);
    if (s.poi && !isCoarseAreaName(s.poi)) continue;
    if (nearbyPlaces.some((p) => p.refined || (p.name ? !isCoarseAreaName(p.name) : true))) continue;
    return s;
  }
  return null;
}

export function cleanPlaceName(raw: unknown): string {
  const s = String(raw ?? "").replace(/[^一-龥A-Za-z0-9·\-（）() ]/g, "").trim().slice(0, 30);
  return s.length >= 2 ? s : "";
}

type Reply = { ok: true; body: Record<string, unknown> } | { ok: false; limited: boolean; status: number };
function readReply(raw: unknown): Reply {
  const j = (raw ?? {}) as Record<string, unknown>;
  if (j.status === 0) return { ok: true, body: j };
  return { ok: false, limited: j.status === 120 || j.status === 121, status: Number(j.status) };
}

const BUILDING_POI_MAX_M = 65;
const MAJOR_BUILDING_NAME_RE = /(?:楼|馆|堂|苑|栋|幢|座|大厦|食堂|宿舍|公寓|实验楼|教学楼|办公楼|图书馆|体育馆|医院|门诊部|礼堂|剧场)[A-Za-z0-9号区期]*$/;
const FACILITY_POI_NAME_RE = /(?:楼|馆|堂|苑|栋|幢|座|大厦|食堂|宿舍|公寓|中心|学院|研究院|实验室|研究所|医院|门诊|广场|商场|体育场|办公)[A-Za-z0-9号区期]*$/;
const BUILDING_POI_CAT_RE = /教育学校附属|写字楼|办公楼|科研机构|综合体育场馆|图书馆|博物馆|展览馆|文化场馆|宿舍|食堂|综合医院|专科医院|诊所/;
const NOISE_SUB_POI_CAT_RE = /美食|小吃|快餐|奶茶|饮品|咖啡|便利店|超市|ATM|银行|公交车站|地铁站|充电站|停车场|公共厕所|快递|菜鸟|丰巢|门卫|保安|药店|美发|美容|理发|图文|打印/;

interface RegeoPoi {
  title?: unknown;
  _distance?: unknown;
  category?: unknown;
  location?: { lat?: unknown; lng?: unknown };
}

const REGEO_STATION_RE = /驿站|菜鸟|丰巢|快递|近邻宝|兔喜|代收点|自提柜|妈妈驿站/;
const regeoStationListeners = new Set<(pois: { name: string; lat: number; lon: number; distM: number }[], now: number) => void>();

export function onRegeoStationDiscovered(
  cb: (pois: { name: string; lat: number; lon: number; distM: number }[], now: number) => void,
): () => void {
  regeoStationListeners.add(cb);
  return () => { regeoStationListeners.delete(cb); };
}

export function stationPoisFromRegeo(
  body: Record<string, unknown>,
  fallbackAt: { lat: number; lon: number },
  maxDistM = 160,
): { name: string; lat: number; lon: number; distM: number }[] {
  const r = (body.result ?? {}) as { pois?: RegeoPoi[] };
  const pois = Array.isArray(r.pois) ? r.pois : [];
  const out: { name: string; lat: number; lon: number; distM: number }[] = [];
  for (const p of pois) {
    const title = cleanPlaceName(p?.title);
    if (!title || !REGEO_STATION_RE.test(title)) continue;
    const dist = Number(p?._distance);
    if (Number.isFinite(dist) && dist > maxDistM) continue;
    const glat = Number(p?.location?.lat);
    const glon = Number(p?.location?.lng);
    const w = Number.isFinite(glat) && Number.isFinite(glon) ? gcj02ToWgs84(glat, glon) : fallbackAt;
    out.push({ name: title, lat: w.lat, lon: w.lon, distM: Number.isFinite(dist) ? Math.round(dist) : 0 });
  }
  return out.sort((a, b) => a.distM - b.distM);
}

export function nameFromRegeo(body: Record<string, unknown>): string {
  const r = (body.result ?? {}) as {
    formatted_addresses?: { recommend?: unknown; standard_address?: unknown };
    address_reference?: { landmark_l2?: { title?: unknown }; landmark_l1?: { title?: unknown } };
    pois?: RegeoPoi[];
  };
  const base =
    cleanPlaceName(r.formatted_addresses?.recommend) ||
    cleanPlaceName(r.address_reference?.landmark_l2?.title) ||
    cleanPlaceName(r.address_reference?.landmark_l1?.title);

  if (base && !isCoarseAreaName(base)) return base;

  const pois = Array.isArray(r.pois) ? r.pois : [];
  let best: { name: string; score: number } | null = null;
  for (let i = 0; i < pois.length; i++) {
    const p = pois[i];
    const title = cleanPlaceName(p?.title);
    if (!title || title === base || isCoarseAreaName(title)) continue;
    const dist = Number(p?._distance);
    if (!Number.isFinite(dist) || dist > BUILDING_POI_MAX_M) continue;
    const cat = String(p?.category ?? "");
    const isMajorBuilding = MAJOR_BUILDING_NAME_RE.test(title);
    const isFacility = isMajorBuilding || FACILITY_POI_NAME_RE.test(title) || BUILDING_POI_CAT_RE.test(cat);
    if (!isFacility) continue;
    if (!isMajorBuilding && NOISE_SUB_POI_CAT_RE.test(cat)) continue;

    let score = (isMajorBuilding ? 40 : 18) + (BUILDING_POI_CAT_RE.test(cat) ? 10 : 0);
    score += Math.max(0, 12 - i * 2);
    score += Math.max(0, (BUILDING_POI_MAX_M - dist) / 5);
    if (base && title.includes(base.replace(/[（(][^）)]*[）)]/g, ""))) score += 6;
    if (!best || score > best.score) best = { name: title, score };
  }
  if (best) return best.name;

  const std = cleanPlaceName(r.formatted_addresses?.standard_address);
  if (std && MAJOR_BUILDING_NAME_RE.test(std) && (!base || std.length > base.length)) {
    return std;
  }
  return base;
}

export function nearbyFromSearch(body: Record<string, unknown>, at: { lat: number; lon: number }): { n: number; names: string[] } {
  const rows = Array.isArray(body.data) ? (body.data as { title?: unknown; location?: { lat?: unknown; lng?: unknown } }[]) : [];
  const near = rows.filter((p) => {
    const lat = Number(p.location?.lat), lon = Number(p.location?.lng);
    return Number.isFinite(lat) && Number.isFinite(lon) && metersBetween(at, { lat, lon }) <= SEARCH_RADIUS_M * 1.5;
  });
  const names = near.map((p) => cleanPlaceName(p.title)).filter(Boolean);
  return { n: names.length, names: names.slice(0, 3) };
}

const SPORT_WORDS: readonly [RegExp, string][] = [[/健身|撸铁|练胸|练腿|练背/, "健身"], [/游泳|泳池/, "游泳"], [/瑜伽/, "瑜伽"], [/羽毛球/, "羽毛球"], [/篮球/, "篮球"], [/乒乓球/, "乒乓球"], [/网球/, "网球"], [/攀岩/, "攀岩"]];
export function searchWordOf(text: string): string {
  return SPORT_WORDS.find(([re]) => re.test(text))?.[1] ?? "";
}

let cache: PlaceFile | null = null;
let fileOverride = "";
const file = () => fileOverride || dataPath("where-place.json");
const emptyFile = (): PlaceFile => ({ places: [], day: "", regeo: 0, search: 0, pausedUntil: 0 });
function load(): PlaceFile {
  if (cache) return cache;
  cache = emptyFile();
  try {
    const j = JSON.parse(fs.readFileSync(file(), "utf8")) as Partial<PlaceFile>;
    cache = { ...cache, ...j, places: Array.isArray(j.places) ? j.places.filter((p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lon)) : [] };
  } catch {  }
  return cache;
}
function save(): void {
  if (!cache) return;
  try { fs.writeFileSync(`${file()}.tmp`, JSON.stringify(cache), "utf8"); fs.renameSync(`${file()}.tmp`, file()); }
  catch (e) { console.warn("[地点] 存不下（不影响别的）：", e instanceof Error ? e.message : e); }
}
export function resetPlacesForTest(path: string): void { cache = null; fileOverride = path; }

export function lookupCachedPlaceName(lat: number, lon: number, maxDistM = 60): string {
  if (privacyOn() || !Number.isFinite(lat) || !Number.isFinite(lon)) return "";
  const f = load();
  let best: { name: string; specific: boolean; dist: number } | null = null;
  for (const p of f.places) {
    if (!p.name) continue;
    const dist = metersBetween({ lat, lon }, p);
    if (dist > maxDistM) continue;
    const specific = !isCoarseAreaName(p.name);
    if (
      !best ||
      (specific && !best.specific) ||
      (specific === best.specific && dist < best.dist)
    ) {
      best = { name: p.name, specific, dist };
    }
  }
  return best?.name ?? "";
}

registerCachedPoiResolver((lat, lon) => lookupCachedPlaceName(lat, lon, 60));
onTrailCleared(() => { cache = emptyFile(); try { fs.rmSync(file(), { force: true }); } catch {  } });

async function askTencent(path: string, query: Record<string, string>): Promise<unknown> {
  const u = new URL(`https://apis.map.qq.com${path}`);
  for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
  u.searchParams.set("key", process.env.TENCENT_MAP_KEY ?? "");
  const res = await fetch(u, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const gcj = (p: { lat: number; lon: number }) => { const g = wgs84ToGcj02(p.lat, p.lon); return `${g.lat.toFixed(5)},${g.lon.toFixed(5)}`; };

export function gcj02ToWgs84(lat: number, lon: number): { lat: number; lon: number } {
  let w = { lat, lon };
  for (let i = 0; i < 2; i++) {
    const g = wgs84ToGcj02(w.lat, w.lon);
    w = { lat: w.lat - (g.lat - lat), lon: w.lon - (g.lon - lon) };
  }
  return w;
}

export interface Poi { name: string; distM: number; category: string; lat: number; lon: number }

export function poisFromSearch(body: Record<string, unknown>, at: { lat: number; lon: number }, radiusM: number): Poi[] {
  const rows = Array.isArray(body.data) ? (body.data as { title?: unknown; category?: unknown; location?: { lat?: unknown; lng?: unknown } }[]) : [];
  const out: Poi[] = [];
  for (const p of rows) {
    const glat = Number(p.location?.lat), glon = Number(p.location?.lng);
    const name = cleanPlaceName(p.title);
    if (!name || !Number.isFinite(glat) || !Number.isFinite(glon)) continue;
    const w = gcj02ToWgs84(glat, glon);
    const distM = Math.round(metersBetween(at, w));
    if (distM > radiusM * 1.5) continue;
    const category = String(p.category ?? "").split(":").pop()?.replace(/[^一-龥A-Za-z]/g, "").slice(0, 8) ?? "";
    out.push({ name, distM, category, lat: w.lat, lon: w.lon });
  }
  return out.sort((a, b) => a.distM - b.distM);
}

function canSearch(f: PlaceFile, now: number): boolean {
  const today = shanghaiDay(now);
  if (f.day !== today) Object.assign(f, { day: today, regeo: 0, search: 0 });
  return now >= f.pausedUntil && f.search < MAX_SEARCH_PER_DAY;
}
function placeLookupOff(deps: PlaceDeps): boolean {
  return privacyOn() || process.env.PARTITA_PLACE_LOOKUP === "0" || process.env.PARTITA_TRAIL === "0" || (!deps.get && !process.env.TENCENT_MAP_KEY);
}
async function searchCall(f: PlaceFile, deps: PlaceDeps, path: string, query: Record<string, string>, now: number): Promise<Record<string, unknown> | null> {
  f.search++;
  try {
    const r = readReply(await (deps.get ?? askTencent)(path, query));
    if (r.ok) return r.body;
    f.pausedUntil = now + (r.limited ? PAUSE_LIMITED_MS : PAUSE_ERROR_MS);
    console.log(`[地点] 腾讯这回没答（状态 ${r.status}），${r.limited ? "1 小时" : "6 小时"}后再试`);
    return null;
  } catch (e) {
    f.pausedUntil = now + PAUSE_LIMITED_MS;
    console.log(`[地点] 这回没查成，1 小时后再试：${e instanceof Error ? e.name : "出错"}`);
    return null;
  } finally { save(); }
}

export async function searchNearbyPois(at: { lat: number; lon: number }, keyword: string, radiusM: number, deps: PlaceDeps = {}, now = Date.now()): Promise<Poi[] | null> {
  if (placeLookupOff(deps)) return null;
  const f = load();
  if (!canSearch(f, now)) return null;
  const body = await searchCall(f, deps, "/ws/place/v1/search", { boundary: `nearby(${gcj(at)},${Math.round(radiusM)},0)`, keyword, page_size: "10", orderby: "_distance" }, now);
  return body ? poisFromSearch(body, at, radiusM) : null;
}

export async function locatePlaceName(name: string, near: { lat: number; lon: number }, deps: PlaceDeps = {}, now = Date.now()): Promise<{ lat: number; lon: number; name: string } | null> {
  const word = cleanPlaceName(name);
  if (!word || placeLookupOff(deps)) return null;
  const f = load();
  if (!canSearch(f, now)) return null;
  const body = await searchCall(f, deps, "/ws/place/v1/suggestion", { keyword: word, location: gcj(near), page_size: "5" }, now);
  const best = body ? poisFromSearch(body, near, 50_000)[0] : undefined;
  return best ? { lat: best.lat, lon: best.lon, name: best.name } : null;
}

export async function placeTick(deps: PlaceDeps = {}, now = Date.now()): Promise<void> {
  if (privacyOn() || process.env.PARTITA_PLACE_LOOKUP === "0" || process.env.PARTITA_TRAIL === "0") return;
  const f = load();
  applyPlaceNames(f.places);
  if (!deps.get && !process.env.TENCENT_MAP_KEY) return;
  if (now < f.pausedUntil) return;
  const get = deps.get ?? askTencent;
  const today = shanghaiDay(now);
  if (f.day !== today) Object.assign(f, { day: today, regeo: 0, search: 0, places: f.places.filter((p) => now - p.at < KEEP_MS) });
  const stays = trailSince(now - KEEP_MS);
  let dirty = false;

  const stop = (r: Extract<Reply, { ok: false }>) => {
    f.pausedUntil = now + (r.limited ? PAUSE_LIMITED_MS : PAUSE_ERROR_MS);
    dirty = true;
    console.log(`[地点] 腾讯这回没答（状态 ${r.status}），${r.limited ? "1 小时" : "6 小时"}后再试`);
  };
  try {
    const s = f.regeo < MAX_REGEO_PER_DAY ? dueForLookup(stays, f.places, now) : null;
    if (s) {
      const r = readReply(await get("/ws/geocoder/v1/", {
        location: gcj(s),
        get_poi: "1",
        poi_options: "policy=5;radius=150;page_size=6",
      }));
      f.regeo++;
      dirty = true;
      if (r.ok) {
        const name = nameFromRegeo(r.body);
        const existing = f.places.find((p) => metersBetween(p, s) <= NEAR_M);
        if (existing) {
          existing.lat = s.lat;
          existing.lon = s.lon;
          existing.name = name || existing.name;
          existing.at = now;
          existing.refined = true;
        } else {
          f.places.push({ lat: s.lat, lon: s.lon, name, at: now, refined: true });
        }
        applyPlaceNames(f.places);
        console.log(`[地点] 查了一个新地方：${name ? "换出了楼栋/地标名" : "没有名字"}`);
        const stationPois = stationPoisFromRegeo(r.body, { lat: s.lat, lon: s.lon }, 160);
        if (stationPois.length) {
          for (const cb of regeoStationListeners) {
            try { cb(stationPois, now); } catch {  }
          }
        }
      } else stop(r);
    }
    const ask = f.search < MAX_SEARCH_PER_DAY && now >= f.pausedUntil
      ? (deps.spotChecks?.() ?? []).find((c) => !isPrivateSpot({ lat: c.spot.lat, lon: c.spot.lon, from: now, last: now }, stays, now))
      : undefined;
    if (ask) {
      const r = readReply(await get("/ws/place/v1/search", { boundary: `nearby(${gcj(ask.spot)},${SEARCH_RADIUS_M},0)`, keyword: ask.word, page_size: "5" }));
      f.search++;
      dirty = true;
      if (r.ok) {
        const g = wgs84ToGcj02(ask.spot.lat, ask.spot.lon);
        const found = nearbyFromSearch(r.body, { lat: g.lat, lon: g.lon });
        deps.noteCheck?.(ask.id, { word: ask.word, ...found });
        console.log(`[地点] 核对习惯的地点：这一带有 ${found.n} 家「${ask.word}」`);
      } else stop(r);
    }
  } catch (e) {
    f.pausedUntil = now + PAUSE_LIMITED_MS;
    dirty = true;
    console.log(`[地点] 这回没查成，1 小时后再试：${e instanceof Error ? e.name : "出错"}`);
  }
  if (dirty) save();
}
