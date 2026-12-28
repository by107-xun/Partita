import fs from "node:fs";
import { dataPath } from "./paths";
import { privacyOn } from "./privacy";
import { appAddDays, appDayKey, appDayKeyToMs, appHm, appParts, appWeekIndex } from "./timezone";

export interface Stay {
  lat: number;
  lon: number;
  place?: string;
  poi?: string;
  from: number;
  last: number;
  left?: number;
  acc?: number;
}
export interface Spot {
  lat: number;
  lon: number;
  days: number;
  check?: { word: string; n: number; names: string[] };
}
export interface TrailFix { lat: number; lon: number; accuracyM?: number; atMs: number; place?: string }
export interface SpotLabel { spot: Spot; what: string }

const DAY_MS = 86_400_000;
const KEEP_MS = 30 * DAY_MS;
const MAX_STAYS = 3000;
const SAME_SPOT_M = 75;
const MAX_ACC_M = 300;
const MIN_STAY_MS = 20 * 60_000;
const MAX_STAY_MS = 16 * 3600_000;
const LINE_WINDOW_MS = 8 * 3600_000;
const LINE_STALE_MS = 12 * 3600_000;
const LINE_MAX_STAYS = 3;
const NOW_TRUST_MS = 3 * 3600_000;
const SAY_BEFORE_MS = 60 * 60_000;
const SAY_DURING_MS = 30 * 60_000;
const SPOT_MIN_DAYS = 2;
const HOME_SHARE = 0.4;

const rad = (d: number) => (d * Math.PI) / 180;
export function metersBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}
const dayOf = (ms: number) => appDayKey(ms);
const weekOf = (ms: number) => appWeekIndex(ms);
const hm = (ms: number) => appHm(ms);
const WEEKDAY = "日一二三四五六";

export function addFix(stays: readonly Stay[], f: TrailFix): Stay[] {
  if (typeof f.accuracyM === "number" && f.accuracyM > MAX_ACC_M) return [...stays];
  const out = stays.map((s) => ({ ...s }));
  const prev = out[out.length - 1];
  if (prev && f.atMs <= prev.last) return out;
  const fresh: Stay = { lat: f.lat, lon: f.lon, from: f.atMs, last: f.atMs, ...(f.place ? { place: f.place } : {}), ...(typeof f.accuracyM === "number" ? { acc: f.accuracyM } : {}) };
  if (!prev) return [fresh];
  const near = Math.max(SAME_SPOT_M, Math.min(f.accuracyM ?? 0, 250));
  if (metersBetween(prev, f) > near) {
    prev.left = f.atMs;
    out.push(fresh);
    return out;
  }
  prev.last = f.atMs;
  if (f.place && !prev.place) prev.place = f.place;
  if (typeof f.accuracyM === "number" && (prev.acc === undefined || f.accuracyM < prev.acc)) Object.assign(prev, { lat: f.lat, lon: f.lon, acc: f.accuracyM, ...(f.place ? { place: f.place } : {}) });
  return out;
}

export const stayMs = (s: Stay, now: number) => Math.max(0, Math.min((s.left ?? now) - s.from, MAX_STAY_MS));

export function learnSpot(stays: readonly Stay[], lines: readonly { at: number; text: string; own: boolean }[], keywords: readonly string[], now: number): Spot | null {
  const real = stays.filter((s) => stayMs(s, now) >= MIN_STAY_MS);
  if (!real.length) return null;
  const said = lines.filter((l) => l.own && keywords.some((k) => l.text.includes(k)));
  if (!said.length) return null;
  const clusters: { lat: number; lon: number; days: Set<string> }[] = [];
  const saidDays = new Set<string>();
  for (const l of said) {
    saidDays.add(dayOf(l.at));
    const after = real.find((s) => s.from >= l.at && s.from - l.at <= SAY_BEFORE_MS);
    const during = real.find((s) => s.from < l.at && l.at - s.from <= SAY_DURING_MS && (s.left ?? now) > l.at);
    const s = after ?? during;
    if (!s) continue;
    const c = clusters.find((x) => metersBetween(x, s) <= SAME_SPOT_M);
    if (c) c.days.add(dayOf(l.at));
    else clusters.push({ lat: s.lat, lon: s.lon, days: new Set([dayOf(l.at)]) });
  }
  const total = real.reduce((n, s) => n + stayMs(s, now), 0);
  const ok = clusters
    .filter((c) => c.days.size >= SPOT_MIN_DAYS && c.days.size / saidDays.size >= 0.5)
    .filter((c) => real.filter((s) => metersBetween(s, c) <= SAME_SPOT_M).reduce((n, s) => n + stayMs(s, now), 0) / total < HOME_SHARE)
    .sort((a, b) => b.days.size - a.days.size)[0];
  return ok ? { lat: ok.lat, lon: ok.lon, days: ok.days.size } : null;
}

export function visitsAt(spot: Spot, stays: readonly Stay[], now: number): number[] {
  const byDay = new Map<string, number>();
  for (const s of stays) {
    if (metersBetween(s, spot) > SAME_SPOT_M || stayMs(s, now) < MIN_STAY_MS) continue;
    const d = dayOf(s.from);
    if (!byDay.has(d)) byDay.set(d, s.from);
  }
  return [...byDay.values()].sort((a, b) => a - b);
}

export function withVisitDays(days: readonly number[], visits: readonly number[]): number[] {
  const weeks = new Map<number, Set<number>>();
  for (const v of visits) {
    const d = appParts(v).weekday;
    if (!weeks.has(d)) weeks.set(d, new Set());
    weeks.get(d)!.add(weekOf(v));
  }
  const extra = [...weeks].filter(([d, w]) => !days.includes(d) && w.size >= 2).map(([d]) => d);
  return [...days, ...extra].sort((a, b) => a - b);
}

export function beenThereToday(spot: Spot, stays: readonly Stay[], now: number): boolean {
  const today = dayOf(now);
  return stays.some((s) => metersBetween(s, spot) <= SAME_SPOT_M && dayOf(s.from) === today && (s.left ? stayMs(s, now) >= MIN_STAY_MS : now - s.last <= NOW_TRUST_MS));
}

const coarse = (place: string) => place.replace(/\d+(?:号|弄|栋|幢|楼)?$/, "").trim();
const nameOf = (s: Stay, labels: readonly SpotLabel[]) => {
  const label = labels.find((l) => metersBetween(l.spot, s) <= SAME_SPOT_M);
  const name = s.poi ? `${s.poi}一带` : s.place ? coarse(s.place) : "";
  if (!label) return name;
  const did = label.what.replace(/^去/, "");
  const c = label.spot.check;
  const which = !c || !c.n ? "" : c.n === 1 ? `，应该是「${c.names[0]}」` : `，这一带有 ${c.n} 家这类店，不确定哪家`;
  return `${name || "那个地方"}（他常在这儿${did}${which}）`;
};

function stayRows(rows: readonly Stay[], now: number, labels: readonly SpotLabel[]): string[] {
  const out: string[] = [];
  let lastName = "";
  for (const s of rows) {
    const name = nameOf(s, labels);
    if (!name || name === lastName) { lastName = name || lastName; continue; }
    lastName = name;
    if (s.left) out.push(`${hm(s.from)}–${hm(s.left)} ${name}`);
    else {
      const ago = Math.round((now - s.last) / 60_000);
      out.push(`${hm(s.from)} 起在 ${name}（手机最后一次报是${ago < 1 ? "刚刚" : ago < 60 ? ` ${ago} 分钟前` : ` ${Math.round(ago / 60)} 小时前`}）`);
    }
  }
  return out;
}

export function trailLine(stays: readonly Stay[], now: number, labels: readonly SpotLabel[] = []): string {
  const newest = stays[stays.length - 1];
  if (!newest || now - newest.last > LINE_STALE_MS) return "";
  const rows = stays.filter((s) => (s.left ?? now) > now - LINE_WINDOW_MS && (!s.left || stayMs(s, now) >= MIN_STAY_MS));
  return stayRows(rows, now, labels).slice(-LINE_MAX_STAYS).join("；");
}

let cache: Stay[] | null = null;
let fileOverride = "";
const file = () => fileOverride || dataPath("where-trail.json");
function load(): Stay[] {
  if (cache) return cache;
  try {
    const j = JSON.parse(fs.readFileSync(file(), "utf8")) as Stay[];
    cache = Array.isArray(j) ? j.filter((s) => Number.isFinite(s?.lat) && Number.isFinite(s?.lon) && Number.isFinite(s?.from) && Number.isFinite(s?.last)) : [];
  } catch { cache = []; }
  return cache;
}
function save(): void {
  if (!cache) return;
  try { fs.writeFileSync(`${file()}.tmp`, JSON.stringify(cache), "utf8"); fs.renameSync(`${file()}.tmp`, file()); }
  catch (e) { console.warn("[行踪] 存不下（不影响别的）：", e instanceof Error ? e.message : e); }
}
export function resetTrailForTest(path: string): void { cache = null; fileOverride = path; }

export function mergeBackfillFixes(stays: readonly Stay[], fixes: readonly TrailFix[]): Stay[] {
  const validFixes = fixes.filter(
    (f) =>
      Number.isFinite(f?.lat) &&
      Number.isFinite(f?.lon) &&
      Number.isFinite(f?.atMs) &&
      (typeof f.accuracyM !== "number" || f.accuracyM <= MAX_ACC_M),
  );
  if (!validFixes.length) return stays.map((s) => ({ ...s }));

  const points: TrailFix[] = [];
  for (const s of stays) {
    points.push({
      lat: s.lat,
      lon: s.lon,
      atMs: s.from,
      ...(s.place ? { place: s.place } : {}),
      ...(typeof s.acc === "number" ? { accuracyM: s.acc } : {}),
    });
    if (s.last > s.from) {
      points.push({
        lat: s.lat,
        lon: s.lon,
        atMs: s.last,
        ...(s.place ? { place: s.place } : {}),
        ...(typeof s.acc === "number" ? { accuracyM: s.acc } : {}),
      });
    }
  }
  points.push(...validFixes);
  points.sort((a, b) => a.atMs - b.atMs);

  let merged: Stay[] = [];
  for (const pt of points) {
    merged = addFix(merged, pt);
  }
  for (const s of merged) {
    if (s.poi) continue;
    const hit = stays.find((old) => old.poi && metersBetween(old, s) <= SAME_SPOT_M);
    if (hit?.poi) s.poi = hit.poi;
  }
  return merged;
}

export function noteTrail(f: TrailFix, now = Date.now()): void {
  if (privacyOn() || process.env.PARTITA_TRAIL === "0") return;
  cache = addFix(load(), f).filter((s) => (s.left ?? s.last) > now - KEEP_MS).slice(-MAX_STAYS);
  save();
}

export function noteTrailBackfill(fixes: readonly TrailFix[], now = Date.now()): void {
  if (privacyOn() || process.env.PARTITA_TRAIL === "0" || !fixes.length) return;
  cache = mergeBackfillFixes(load(), fixes).filter((s) => (s.left ?? s.last) > now - KEEP_MS).slice(-MAX_STAYS);
  save();
}

export function staysForDay(dayKey: string, now = Date.now()): Stay[] {
  if (privacyOn() || process.env.PARTITA_TRAIL === "0") return [];
  const dayStart = appDayKeyToMs(dayKey);
  if (!Number.isFinite(dayStart)) {
    return load().filter((s) => appDayKey(s.from) === dayKey || appDayKey(s.left ?? Math.min(now, s.last)) === dayKey);
  }
  const dayEnd = appAddDays(dayStart, 1);
  return load().filter((s) => {
    const endMs = s.left ?? Math.min(now, s.last);
    return (s.from >= dayStart && s.from < dayEnd) || (endMs >= dayStart && endMs < dayEnd);
  });
}

let phoneContactAt = 0;
export function notePhoneContact(at = Date.now()): void { phoneContactAt = at; }
export const lastPhoneContact = () => phoneContactAt;

const FIX_FRESH_MS = 2 * 3600_000;
const CONTACT_FRESH_MS = 3600_000;
const STILL_MAX_MS = 72 * 3600_000;

export function stillThere(s: Stay | undefined, now: number, contactAt = phoneContactAt): boolean {
  if (!s || s.left || s.last > now) return false;
  if (now - s.last <= FIX_FRESH_MS) return true;
  return contactAt <= now && now - contactAt <= CONTACT_FRESH_MS && contactAt >= s.last && now - s.last <= STILL_MAX_MS;
}

const APPLY_POI_M = 60;
function isCoarsePoiName(name: string): boolean {
  const s = String(name ?? "").trim();
  if (!s) return false;
  if (/(?:楼|馆|堂|苑|栋|幢|座|大厦|食堂|餐厅|宿舍|公寓|实验室|医院|门诊|广场|商场|中心|体育场|礼堂|剧院|超市|站)[A-Za-z0-9号区期]*$/.test(s)) {
    return false;
  }
  return /(?:大学|校区|大学城|工业园|产业园|科技园|软件园|高新区|科学园|开发区|生态园|度假区|风景区|景区)(?:[（(][^）)]{1,14}[）)])?$/.test(s);
}

export function applyPlaceNames(places: readonly { lat: number; lon: number; name: string }[]): void {
  const all = load();
  let changed = false;
  for (const s of all) {
    const oldCoarse = !s.poi || isCoarsePoiName(s.poi);
    if (!oldCoarse) continue;
    let best: { name: string; specific: boolean; dist: number } | null = null;
    for (const x of places) {
      if (!x.name) continue;
      const dist = metersBetween(x, s);
      if (dist > APPLY_POI_M) continue;
      const specific = !isCoarsePoiName(x.name);
      if (
        !best ||
        (specific && !best.specific) ||
        (specific === best.specific && dist < best.dist)
      ) {
        best = { name: x.name, specific, dist };
      }
    }
    if (best && best.name !== s.poi && (!s.poi || best.specific)) {
      s.poi = best.name;
      changed = true;
    }
  }
  if (changed) save();
}

const clearedHooks: (() => void)[] = [];
export function onTrailCleared(fn: () => void): void { clearedHooks.push(fn); }

export const trailSince = (since: number): Stay[] => load().filter((s) => (s.left ?? Date.now()) > since);

export function trailContextLine(labels: readonly SpotLabel[] = [], now = Date.now()): string {
  if (privacyOn() || process.env.PARTITA_TRAIL === "0" || process.env.PARTITA_TRAIL_IN_REPLY === "0") return "";
  return trailLine(load(), now, labels);
}

const SAY_CLEAR = /(?:清|删|抹)[^，。？?]{0,6}(?:行踪|轨迹|定位记录|去过哪)|(?:行踪|轨迹|定位记录)[^，。？?]{0,4}(?:清|删|抹)/;
const SAY_ASK = /(?:我|今天|昨天)[^，。？?]{0,8}(?:去过哪|去了哪|到过哪)|我的?(?:行踪|轨迹)/;

export function trailSayLine(text: string, labels: readonly SpotLabel[] = [], now = Date.now()): string {
  if (SAY_CLEAR.test(text)) {
    cache = [];
    save();
    for (const fn of clearedHooks) fn();
    console.log("[行踪] 他说清掉，全删了");
    return "（系统：他的行踪记录刚才已经全删了，这件事办完了，没有要再做的。直接告诉他删好了；别说「这就去」，别追问原因。）";
  }
  if (!SAY_ASK.test(text)) return "";
  if (privacyOn()) return "（系统：隐私模式开着，不说他去过哪。）";
  const day = /昨天/.test(text) ? dayOf(now - DAY_MS) : dayOf(now);
  const rows = load().filter((s) => dayOf(s.from) === day && (!s.left || stayMs(s, now) >= MIN_STAY_MS));
  const said = stayRows(rows, now, labels);
  const unnamed = rows.filter((s) => !nameOf(s, labels)).length;
  const tail = unnamed ? `另外有 ${unnamed} 处待过但手机没换出地名，说不上是哪儿。` : "";
  if (!said.length) return unnamed ? `（系统：手机定位记到他这天待过 ${unnamed} 个地方，但都没换出地名，说不上是哪儿，照实说。）` : "（系统：这天手机定位没记到他停留过的地方，照实说不知道。）";
  return `（系统：手机定位记的${day === dayOf(now) ? "今天" : "昨天"}：${said.join("；")}。${tail}定位不一定准，只照这个答，别编。）`;
}

export function visitWordsThisWeek(spot: Spot, stays: readonly Stay[], now: number): string {
  const visits = visitsAt(spot, stays, now).filter((v) => weekOf(v) === weekOf(now));
  return visits.length ? visits.map((v) => `周${WEEKDAY[appParts(v).weekday]}`).join("、") : "";
}
