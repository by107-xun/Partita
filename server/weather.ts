import fs from "node:fs";
import path from "node:path";
import { dataPath } from "./paths";
import { privacyOn } from "./privacy";
import { coarseCoordKey, resolveCurrentCoarseLocation } from "./whereNow";
import { recordWorldWeatherObserved } from "./observed/ambientWorld";

export type WeatherCode = "clear" | "partly_cloudy" | "cloudy" | "rain" | "snow" | "fog" | "storm";

export interface WeatherSnapshot {
  tempC: number;
  lowC?: number;
  highC?: number;
  rainProbPct?: number;
  code: WeatherCode;
  label: string;
  tomorrowCode?: WeatherCode;
  tomorrowLabel?: string;
  tomorrowLowC?: number;
  tomorrowHighC?: number;
  tomorrowRainProbPct?: number;
  city?: string;
  coarseKey?: string;
  locationSource?: string;
  updatedAt: number;
}

const CACHE_TTL_MS = 30 * 60_000;
const FETCH_TIMEOUT_MS = 5_000;

let memCache: WeatherSnapshot | null = null;
let inFlight: Promise<WeatherSnapshot | null> | null = null;
let fileOverride: string | null = null;

const cacheFile = () => fileOverride ?? dataPath("weather-cache.json");

export function _resetWeatherForTest(p: string | null = null): void {
  memCache = null;
  inFlight = null;
  fileOverride = p;
}

export function mapWmoWeather(wmo: number): { code: WeatherCode; label: string } {
  const n = Math.round(Number(wmo));
  if (n === 0) return { code: "clear", label: "晴" };
  if (n === 1 || n === 2) return { code: "partly_cloudy", label: "多云" };
  if (n === 3) return { code: "cloudy", label: "阴" };
  if (n === 45 || n === 48) return { code: "fog", label: "雾" };
  if ((n >= 51 && n <= 67) || (n >= 80 && n <= 82)) return { code: "rain", label: n >= 63 || n >= 81 ? "中大雨" : "小雨" };
  if ((n >= 71 && n <= 77) || n === 85 || n === 86) return { code: "snow", label: "雪" };
  if (n >= 95 && n <= 99) return { code: "storm", label: "雷雨" };
  return { code: "cloudy", label: "多云" };
}

export function mapTextWeather(desc: string): { code: WeatherCode; label: string } {
  const s = String(desc || "").toLowerCase();
  if (/thunder|storm|雷/.test(s)) return { code: "storm", label: "雷雨" };
  if (/snow|sleet|blizzard|雪/.test(s)) return { code: "snow", label: "雪" };
  if (/rain|drizzle|shower|雨/.test(s)) return { code: "rain", label: "雨" };
  if (/fog|mist|haze|雾|霾/.test(s)) return { code: "fog", label: "雾" };
  if (/clear|sunny|晴/.test(s)) return { code: "clear", label: "晴" };
  if (/partly|few clouds|多云/.test(s)) return { code: "partly_cloudy", label: "多云" };
  if (/cloud|overcast|阴/.test(s)) return { code: "cloudy", label: "阴" };
  return { code: "partly_cloudy", label: "多云" };
}

function loadDiskCache(): WeatherSnapshot | null {
  if (memCache) return memCache;
  try {
    const raw = JSON.parse(fs.readFileSync(cacheFile(), "utf8")) as Partial<WeatherSnapshot>;
    if (typeof raw.tempC === "number" && Number.isFinite(raw.tempC) && typeof raw.updatedAt === "number") {
      memCache = {
        tempC: Math.round(raw.tempC),
        ...(typeof raw.lowC === "number" ? { lowC: Math.round(raw.lowC) } : {}),
        ...(typeof raw.highC === "number" ? { highC: Math.round(raw.highC) } : {}),
        ...(typeof raw.rainProbPct === "number" ? { rainProbPct: Math.round(raw.rainProbPct) } : {}),
        code: (raw.code as WeatherCode) || "partly_cloudy",
        label: String(raw.label || "多云").slice(0, 12),
        ...(typeof raw.tomorrowCode === "string" ? { tomorrowCode: raw.tomorrowCode as WeatherCode } : {}),
        ...(typeof raw.tomorrowLabel === "string" && raw.tomorrowLabel ? { tomorrowLabel: raw.tomorrowLabel.slice(0, 12) } : {}),
        ...(typeof raw.tomorrowLowC === "number" ? { tomorrowLowC: Math.round(raw.tomorrowLowC) } : {}),
        ...(typeof raw.tomorrowHighC === "number" ? { tomorrowHighC: Math.round(raw.tomorrowHighC) } : {}),
        ...(typeof raw.tomorrowRainProbPct === "number" ? { tomorrowRainProbPct: Math.round(raw.tomorrowRainProbPct) } : {}),
        ...(typeof raw.city === "string" && raw.city ? { city: raw.city.slice(0, 24) } : {}),
        ...(typeof raw.coarseKey === "string" && raw.coarseKey ? { coarseKey: raw.coarseKey.slice(0, 24) } : {}),
        ...(typeof raw.locationSource === "string" && raw.locationSource ? { locationSource: raw.locationSource.slice(0, 24) } : {}),
        updatedAt: raw.updatedAt,
      };
      return memCache;
    }
  } catch {  }
  return null;
}

function saveDiskCache(snap: WeatherSnapshot): void {
  memCache = snap;
  try {
    const p = cacheFile();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(snap, null, 2), "utf8");
    fs.renameSync(tmp, p);
  } catch {  }
  try { recordWorldWeatherObserved(snap, snap.updatedAt); } catch {  }
}

interface ResolvedWeatherCoords {
  lat: number;
  lon: number;
  coarseKey: string;
  city?: string;
  source: string;
}

function readCoarseCoords(now = Date.now()): ResolvedWeatherCoords | null {
  const envLat = Number(process.env.PARTITA_WEATHER_LAT);
  const envLon = Number(process.env.PARTITA_WEATHER_LON);
  if (Number.isFinite(envLat) && Number.isFinite(envLon) && Math.abs(envLat) <= 90 && Math.abs(envLon) <= 180) {
    const lat = Math.round(envLat * 10) / 10;
    const lon = Math.round(envLon * 10) / 10;
    return {
      lat,
      lon,
      coarseKey: coarseCoordKey(lat, lon),
      ...(process.env.PARTITA_WEATHER_CITY ? { city: process.env.PARTITA_WEATHER_CITY.trim().slice(0, 20) } : {}),
      source: "env",
    };
  }
  const consensus = resolveCurrentCoarseLocation(now);
  if (consensus) {
    return {
      lat: consensus.coarseLat,
      lon: consensus.coarseLon,
      coarseKey: consensus.coarseKey,
      ...(consensus.city ? { city: consensus.city } : {}),
      source: consensus.decidedBy,
    };
  }
  return null;
}

function normalizeExplicitCoords(
  c: { lat: number; lon: number; city?: string } | null,
): ResolvedWeatherCoords | null {
  if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lon)) return null;
  const lat = Math.round(c.lat * 10) / 10;
  const lon = Math.round(c.lon * 10) / 10;
  return {
    lat,
    lon,
    coarseKey: coarseCoordKey(lat, lon),
    ...(c.city ? { city: c.city.trim().slice(0, 20) } : {}),
    source: "explicit",
  };
}

export function isWeatherCacheValidForLocation(
  cached: WeatherSnapshot | null,
  expectedCoarseKey: string | undefined,
  now: number,
): boolean {
  if (!cached) return false;
  if (expectedCoarseKey) {
    if (!cached.coarseKey || cached.coarseKey !== expectedCoarseKey) return false;
  } else if (!cached.coarseKey && !cached.locationSource) {
    return false;
  }
  return now - cached.updatedAt < CACHE_TTL_MS;
}

async function fetchJsonWithTimeout(url: string, fetcher: typeof fetch): Promise<unknown> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetcher(url, {
      headers: { "User-Agent": "PartitaDesk/1.0" },
      signal: ctl.signal,
    });
    if (!res.ok) throw new Error(`http_${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchOpenMeteo(
  coords: ResolvedWeatherCoords,
  fetcher: typeof fetch,
  now: number,
): Promise<WeatherSnapshot | null> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat.toFixed(1)}&longitude=${coords.lon.toFixed(1)}` +
    `&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max&timezone=auto&forecast_days=2`;
  const data = (await fetchJsonWithTimeout(url, fetcher)) as {
    current?: { temperature_2m?: number; weather_code?: number };
    daily?: {
      temperature_2m_max?: number[];
      temperature_2m_min?: number[];
      weather_code?: number[];
      precipitation_probability_max?: number[];
    };
  };
  const temp = data?.current?.temperature_2m;
  if (typeof temp !== "number" || !Number.isFinite(temp)) return null;
  const mapped = mapWmoWeather(data?.current?.weather_code ?? 2);
  const high = data?.daily?.temperature_2m_max?.[0];
  const low = data?.daily?.temperature_2m_min?.[0];
  const rainProb = data?.daily?.precipitation_probability_max?.[0];
  const tomorrowHigh = data?.daily?.temperature_2m_max?.[1];
  const tomorrowLow = data?.daily?.temperature_2m_min?.[1];
  const tomorrowWmo = data?.daily?.weather_code?.[1];
  const tomorrowRainProb = data?.daily?.precipitation_probability_max?.[1];
  const tomorrowMapped = typeof tomorrowWmo === "number" && Number.isFinite(tomorrowWmo)
    ? mapWmoWeather(tomorrowWmo)
    : null;
  return {
    tempC: Math.round(temp),
    ...(typeof low === "number" && Number.isFinite(low) ? { lowC: Math.round(low) } : {}),
    ...(typeof high === "number" && Number.isFinite(high) ? { highC: Math.round(high) } : {}),
    ...(typeof rainProb === "number" && Number.isFinite(rainProb) ? { rainProbPct: Math.round(rainProb) } : {}),
    code: mapped.code,
    label: mapped.label,
    ...(tomorrowMapped ? { tomorrowCode: tomorrowMapped.code, tomorrowLabel: tomorrowMapped.label } : {}),
    ...(typeof tomorrowLow === "number" && Number.isFinite(tomorrowLow) ? { tomorrowLowC: Math.round(tomorrowLow) } : {}),
    ...(typeof tomorrowHigh === "number" && Number.isFinite(tomorrowHigh) ? { tomorrowHighC: Math.round(tomorrowHigh) } : {}),
    ...(typeof tomorrowRainProb === "number" && Number.isFinite(tomorrowRainProb)
      ? { tomorrowRainProbPct: Math.round(tomorrowRainProb) }
      : {}),
    ...(coords.city ? { city: coords.city } : {}),
    coarseKey: coords.coarseKey,
    locationSource: coords.source,
    updatedAt: now,
  };
}

async function fetchWttr(
  city: string,
  fetcher: typeof fetch,
  now: number,
  meta?: { coarseKey?: string; locationSource?: string },
): Promise<WeatherSnapshot | null> {
  const cleanCity = String(city || "").trim();
  if (!cleanCity) return null;
  const target = encodeURIComponent(cleanCity);
  const url = `https://wttr.in/${target}?format=j1`;
  const data = (await fetchJsonWithTimeout(url, fetcher)) as {
    current_condition?: Array<{ temp_C?: string; weatherDesc?: Array<{ value?: string }> }>;
    weather?: Array<{ mintempC?: string; maxtempC?: string }>;
    nearest_area?: Array<{ areaName?: Array<{ value?: string }> }>;
  };
  const cur = data?.current_condition?.[0];
  const temp = Number(cur?.temp_C);
  if (!Number.isFinite(temp)) return null;
  const desc = cur?.weatherDesc?.[0]?.value ?? "";
  const mapped = mapTextWeather(desc);
  const day = data?.weather?.[0];
  const low = Number(day?.mintempC);
  const high = Number(day?.maxtempC);
  const resolvedCity = cleanCity || data?.nearest_area?.[0]?.areaName?.[0]?.value?.trim() || "";
  return {
    tempC: Math.round(temp),
    ...(Number.isFinite(low) ? { lowC: Math.round(low) } : {}),
    ...(Number.isFinite(high) ? { highC: Math.round(high) } : {}),
    code: mapped.code,
    label: mapped.label,
    ...(resolvedCity ? { city: resolvedCity.slice(0, 20) } : {}),
    ...(meta?.coarseKey ? { coarseKey: meta.coarseKey } : {}),
    locationSource: meta?.locationSource ?? "city",
    updatedAt: now,
  };
}

export function getCachedWeather(now = Date.now()): WeatherSnapshot | null {
  const cached = loadDiskCache();
  const coords = readCoarseCoords(now);
  const locationMismatch = Boolean(
    cached && (
      (coords && (!cached.coarseKey || cached.coarseKey !== coords.coarseKey)) ||
      (!cached.coarseKey && !cached.locationSource)
    ),
  );
  if (!privacyOn() && (!cached || locationMismatch || now - cached.updatedAt >= CACHE_TTL_MS) && !inFlight) {
    void refreshWeatherSnapshot({ now, force: locationMismatch });
  }
  if (locationMismatch && !cached?.coarseKey) return null;
  return cached;
}

export async function refreshWeatherSnapshot(opts: {
  now?: number;
  force?: boolean;
  coords?: { lat: number; lon: number; city?: string } | null;
  city?: string;
  fetcher?: typeof fetch;
} = {}): Promise<WeatherSnapshot | null> {
  const now = opts.now ?? Date.now();
  const cached = loadDiskCache();
  if (privacyOn()) return cached;
  const coords = opts.coords !== undefined ? normalizeExplicitCoords(opts.coords) : readCoarseCoords(now);
  if (!opts.force && isWeatherCacheValidForLocation(cached, coords?.coarseKey, now)) return cached;
  if (inFlight && !opts.fetcher) return inFlight;

  const fetcher = opts.fetcher ?? fetch;
  const run = (async (): Promise<WeatherSnapshot | null> => {
    try {
      if (coords) {
        const snap = await fetchOpenMeteo(coords, fetcher, now).catch(() => null);
        if (snap) {
          saveDiskCache(snap);
          return snap;
        }
      }
      const city = (opts.city ?? coords?.city ?? process.env.PARTITA_WEATHER_CITY ?? "").trim();
      if (city) {
        const snap = await fetchWttr(city, fetcher, now, {
          coarseKey: coords?.coarseKey,
          locationSource: coords?.source ?? "city",
        }).catch(() => null);
        if (snap) {
          saveDiskCache(snap);
          return snap;
        }
      }
      if (cached && cached.coarseKey && (!coords || cached.coarseKey === coords.coarseKey)) {
        return cached;
      }
      return null;
    } finally {
      if (!opts.fetcher) inFlight = null;
    }
  })();

  if (!opts.fetcher) inFlight = run;
  return run;
}
