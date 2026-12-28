import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import { dataPath } from "./paths";
import { assertRelation, entityGraphReady } from "./memory/entityGraph";
import { listObserved, observedReady } from "./observed/store";
import { privacyOn } from "./privacy";
import { appDayKey, appParts } from "./timezone";
import { currentWhere, latestKnownPhoneFix } from "./whereNow";
import { coversNight } from "./wherePlace";
import { metersBetween, onTrailCleared, stayMs, trailSince, type Stay } from "./whereTrail";

export type PlaceCategory = "home" | "work" | "study" | "fitness" | "dining" | "medical" | "shopping" | "other";

export type PlaceSource = "auto_night" | "auto_work" | "auto_context" | "auto_poi" | "user";

export interface SemanticPlace {
  id: string;
  lat: number;
  lon: number;
  radiusM: number;
  label: string;
  category: PlaceCategory;
  source: PlaceSource;
  confidence: number;
  visits: number;
  totalHours: number;
  lastSeenAt: number;
  evidence: string;
  updatedAt: number;
}

export interface ContextSignal {
  atMs: number;
  text: string;
}

interface SemanticPlaceFile {
  version: 1;
  places: SemanticPlace[];
  lastRefreshedAt: number;
}

export const PLACE_CATEGORY_LABEL: Record<PlaceCategory, string> = {
  home: "家 / 住处",
  work: "工位 / 公司 / 办公",
  study: "教室 / 学习场所",
  fitness: "运动 / 健身",
  dining: "餐饮 / 咖啡",
  medical: "医院 / 诊所",
  shopping: "商圈 / 超市",
  other: "常去地点",
};

const CLUSTER_RADIUS_M = 75;
const MATCH_MAX_ACC_M = 180;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const CONTEXT_WINDOW_MS = 45 * 60_000;
const AUTO_REFRESH_INTERVAL_MS = 10 * 60_000;

const CONTEXT_CATEGORY_RULES: ReadonlyArray<{
  category: PlaceCategory;
  defaultLabel: string;
  re: RegExp;
}> = [
  { category: "home", defaultLabel: "家 / 住处", re: /回家|在家|回宿舍|回寝室|在宿舍|在寝室|回住处|在公寓|回租房/ },
  { category: "work", defaultLabel: "常驻工位 / 办公点", re: /(?:去|在|到|来|回)(?:公司|工位|办公室|实验室|写字楼)|(?:在|去|到)[^\s，,。]{0,8}(?:值(?:早|晚|夜)?班|坐班|当助理)|正在(?:上班|值班|坐班)|在加班|来上班/ },
  { category: "study", defaultLabel: "教室 / 学习点", re: /(?:去|在|到)(?:教学楼|教室|图书馆|自习室|培训班|讲座厅)|去上课|在教室里|阶梯教室/ },
  { category: "fitness", defaultLabel: "运动 / 健身点", re: /(?:去|在|到)(?:健身房|游泳馆|羽毛球馆|篮球场|瑜伽馆)|去健身|去撸铁|去攀岩/ },
  { category: "medical", defaultLabel: "医院 / 诊所", re: /(?:去|在|到)(?:医院|门诊|诊所|体检中心|牙科)|来看病|去挂号|去做体检|去复查/ },
  { category: "dining", defaultLabel: "餐饮 / 食堂", re: /(?:去|在|到)(?:食堂|咖啡馆|奶茶店|餐厅)|吃早饭|吃午饭|吃晚饭|去吃火锅|去吃烧烤/ },
  { category: "shopping", defaultLabel: "商圈 / 超市", re: /(?:去|在|逛)(?:商场|购物中心|超市|便利店)|去逛街/ },
];

const POI_CATEGORY_RULES: ReadonlyArray<{ category: PlaceCategory; re: RegExp }> = [
  { category: "medical", re: /医院|诊所|门诊|卫生院|医疗中心|康复中心/ },
  { category: "study", re: /教学楼|图书馆|自习|书院|报告厅|学院楼|培训中心/ },
  { category: "work", re: /大厦|科技园|产业园|软件园|写字楼|研发中心|实验楼|办公楼|研究院/ },
  { category: "fitness", re: /健身|体育馆|游泳馆|球馆|运动中心|瑜伽/ },
  { category: "shopping", re: /广场|商场|购物中心|商业街|银座|超市|百货|奥莱|万达|印象城/ },
  { category: "dining", re: /食堂|餐厅|饭店|咖啡|茶室|美食城|小吃|火锅/ },
  { category: "home", re: /公寓|小区|家园|雅苑|花园|组团|宿舍|公馆|四季|华府|苑$/ },
];

const VALID_CATEGORIES = new Set<PlaceCategory>(["home", "work", "study", "fitness", "dining", "medical", "shopping", "other"]);

let cache: SemanticPlaceFile | null = null;
let fileOverride = "";

function storePath(): string {
  return fileOverride || dataPath("where-semantic.json");
}

function emptyFile(): SemanticPlaceFile {
  return { version: 1, places: [], lastRefreshedAt: 0 };
}

function loadStore(): SemanticPlaceFile {
  if (cache) return cache;
  cache = emptyFile();
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<SemanticPlaceFile>;
    if (Array.isArray(raw.places)) {
      cache.places = raw.places.filter(
        (p): p is SemanticPlace =>
          !!p &&
          typeof p.id === "string" &&
          Number.isFinite(p.lat) &&
          Number.isFinite(p.lon) &&
          VALID_CATEGORIES.has(p.category),
      );
    }
    if (typeof raw.lastRefreshedAt === "number") cache.lastRefreshedAt = raw.lastRefreshedAt;
  } catch {  }
  return cache;
}

function saveStore(): void {
  if (!cache || privacyOn()) return;
  try {
    const p = storePath();
    fs.writeFileSync(`${p}.tmp`, JSON.stringify(cache, null, 2), "utf8");
    fs.renameSync(`${p}.tmp`, p);
  } catch (e) {
    console.warn("[地点画像] 存盘失败（不影响主流程）：", e instanceof Error ? e.message : e);
  }
}

export function _setSemanticPlacesFileForTest(p: string | null): void {
  fileOverride = p ?? "";
  cache = null;
}

onTrailCleared(() => {
  cache = emptyFile();
  try { fs.rmSync(storePath(), { force: true }); } catch {  }
});

interface StayCluster {
  lat: number;
  lon: number;
  bestAcc: number;
  stays: Stay[];
  nightDays: Set<string>;
  distinctDays: Set<string>;
  maxDayMs: number;
  totalMs: number;
  daytimeMs: number;
  lastSeenAt: number;
  poiNames: Map<string, number>;
  placeNames: Map<string, number>;
}

function daytimeOverlapMs(s: Stay, now: number): number {
  const dur = stayMs(s, now);
  if (dur <= 0) return 0;
  const h = appParts(s.from).hour;
  const endH = appParts(s.from + dur).hour;
  if ((h >= 8 && h < 21) || (endH >= 8 && endH <= 21)) {
    return coversNight(s, now) ? Math.min(dur, 4 * HOUR_MS) : dur;
  }
  return 0;
}

function clusterStays(stays: readonly Stay[], now: number): StayCluster[] {
  const clusters: StayCluster[] = [];
  for (const s of stays) {
    if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) continue;
    const dur = stayMs(s, now);
    if (dur < 10 * 60_000) continue;
    let hit = clusters.find((c) => metersBetween(c, s) <= CLUSTER_RADIUS_M);
    if (!hit) {
      hit = {
        lat: s.lat,
        lon: s.lon,
        bestAcc: typeof s.acc === "number" ? s.acc : 999,
        stays: [],
        nightDays: new Set(),
        distinctDays: new Set(),
        maxDayMs: 0,
        totalMs: 0,
        daytimeMs: 0,
        lastSeenAt: 0,
        poiNames: new Map(),
        placeNames: new Map(),
      };
      clusters.push(hit);
    }
    hit.stays.push(s);
    if (typeof s.acc === "number" && s.acc < hit.bestAcc) {
      hit.lat = s.lat;
      hit.lon = s.lon;
      hit.bestAcc = s.acc;
    }
    const day = appDayKey(s.from);
    hit.distinctDays.add(day);
    if (coversNight(s, now)) hit.nightDays.add(day);
    hit.totalMs += dur;
    hit.daytimeMs += daytimeOverlapMs(s, now);
    if (s.last > hit.lastSeenAt) hit.lastSeenAt = s.last;
    if (s.poi?.trim()) hit.poiNames.set(s.poi.trim(), (hit.poiNames.get(s.poi.trim()) ?? 0) + 1);
    if (s.place?.trim()) hit.placeNames.set(s.place.trim(), (hit.placeNames.get(s.place.trim()) ?? 0) + 1);
  }
  for (const c of clusters) {
    const perDay = new Map<string, number>();
    for (const s of c.stays) {
      const d = appDayKey(s.from);
      perDay.set(d, (perDay.get(d) ?? 0) + stayMs(s, now));
    }
    c.maxDayMs = Math.max(0, ...perDay.values());
  }
  return clusters;
}

function topKey(m: Map<string, number>): string {
  let best = "";
  let bestN = 0;
  for (const [k, n] of m.entries()) {
    if (n > bestN) { best = k; bestN = n; }
  }
  return best;
}

function contextVoteForCluster(
  c: StayCluster,
  signals: readonly ContextSignal[],
  now: number,
): { category: PlaceCategory; defaultLabel: string; hits: number; sample: string } | null {
  if (!signals.length) return null;
  const counts = new Map<PlaceCategory, { hits: number; defaultLabel: string; sample: string }>();
  for (const sig of signals) {
    if (!sig.text?.trim()) continue;
    const nearStay = c.stays.some((s) => {
      const end = s.from + stayMs(s, now);
      return sig.atMs >= s.from - CONTEXT_WINDOW_MS && sig.atMs <= end + 15 * 60_000;
    });
    if (!nearStay) continue;
    for (const rule of CONTEXT_CATEGORY_RULES) {
      const m = rule.re.exec(sig.text);
      if (!m) continue;
      const cur = counts.get(rule.category) ?? { hits: 0, defaultLabel: rule.defaultLabel, sample: m[0] };
      cur.hits += 1;
      counts.set(rule.category, cur);
    }
  }
  let bestCat: PlaceCategory | null = null;
  let best: { hits: number; defaultLabel: string; sample: string } | null = null;
  for (const [cat, v] of counts.entries()) {
    if (!best || v.hits > best.hits) { bestCat = cat; best = v; }
  }
  return bestCat && best ? { category: bestCat, ...best } : null;
}

function poiCategoryOf(name: string): PlaceCategory | null {
  if (!name) return null;
  for (const rule of POI_CATEGORY_RULES) {
    if (rule.re.test(name)) return rule.category;
  }
  return null;
}

export function inferSemanticPlaces(
  stays: readonly Stay[],
  existing: readonly SemanticPlace[],
  signals: readonly ContextSignal[],
  now = Date.now(),
): SemanticPlace[] {
  const clusters = clusterStays(stays, now);
  const out: SemanticPlace[] = existing.map((p) => ({ ...p }));

  const homeCenters: Array<{ lat: number; lon: number }> = [
    ...out.filter((p) => p.category === "home" && (p.source === "user" || p.source === "auto_night")).map((p) => ({ lat: p.lat, lon: p.lon })),
    ...clusters
      .filter((c) => c.nightDays.size >= 2 || (c.nightDays.size === 1 && c.totalMs >= 5 * HOUR_MS))
      .map((c) => ({ lat: c.lat, lon: c.lon })),
  ];
  const homePoiSet = new Set<string>([
    ...out
      .filter((p) => p.category === "home" && (p.source === "user" || p.source === "auto_night" || p.source === "auto_poi"))
      .map((p) => p.label.replace(/（[^）]*）/g, "").trim())
      .filter((s) => s.length >= 3 && s !== "家 / 住处" && s !== "寝室 / 住处"),
    ...clusters
      .filter((c) => c.nightDays.size >= 2 || (c.nightDays.size === 1 && c.totalMs >= 5 * HOUR_MS))
      .map((c) => topKey(c.poiNames))
      .filter((s) => s.length >= 3),
  ]);
  const isNearHomeDrift = (c: StayCluster, poi: string, poiCat: PlaceCategory | null): boolean => {
    if (poi && homePoiSet.has(poi)) return true;
    const closeToHome = homeCenters.some((h) => metersBetween(h, c) <= 300);
    if (!closeToHome) return false;
    const avgStayMs = c.stays.length ? c.totalMs / c.stays.length : 0;
    if ((poiCat === "work" || poiCat === "study") && c.maxDayMs >= 2 * HOUR_MS && avgStayMs >= 45 * 60_000 && c.nightDays.size === 0) {
      return false;
    }
    return true;
  };

  for (const c of clusters) {
    const visits = c.stays.length;
    const totalHours = Math.round((c.totalMs / HOUR_MS) * 10) / 10;
    const poi = topKey(c.poiNames);
    const rawPlace = topKey(c.placeNames);
    const matched = out.find((p) => metersBetween(p, c) <= Math.max(p.radiusM || CLUSTER_RADIUS_M, CLUSTER_RADIUS_M));

    if (matched) {
      matched.visits = Math.max(matched.visits, visits);
      matched.totalHours = Math.max(matched.totalHours, totalHours);
      if (c.lastSeenAt > matched.lastSeenAt) matched.lastSeenAt = c.lastSeenAt;
      if (matched.source === "user") continue;
    }

    let category: PlaceCategory | null = null;
    let label = "";
    let source: PlaceSource = "auto_poi";
    let confidence = 0.6;
    let evidence = "";

    const ctxVote = contextVoteForCluster(c, signals, now);
    const poiCat = poiCategoryOf(poi);
    const nearConfirmedHome = homeCenters.some((h) => metersBetween(h, c) <= 300);
    const ctxBlockedByPoi = Boolean(
      ctxVote?.category === "medical"
      && poiCat !== "medical"
      && c.distinctDays.size >= 3
      && c.totalMs >= 8 * HOUR_MS,
    );
    const ctxBlockedHome = Boolean(
      ctxVote?.category === "home"
      && c.nightDays.size === 0
      && !nearConfirmedHome,
    );
    const usableCtxVote = ctxBlockedByPoi || ctxBlockedHome ? null : ctxVote;
    const usablePoiCat: PlaceCategory | null =
      poiCat === "home" && c.nightDays.size === 0 && !nearConfirmedHome ? null : poiCat;

    if (c.nightDays.size >= 2 || (c.nightDays.size === 1 && c.totalMs >= 5 * HOUR_MS)) {
      category = "home";
      label = usableCtxVote?.category === "home" && /寝室|宿舍/.test(usableCtxVote.sample) ? "寝室 / 住处" : "家 / 住处";
      source = "auto_night";
      confidence = Math.min(0.95, 0.72 + c.nightDays.size * 0.06);
      evidence = `近30天过夜 ${c.nightDays.size} 晚 · 累计 ${totalHours} 小时`;
    } else if (usableCtxVote && usableCtxVote.hits >= 2) {
      category = usableCtxVote.category;
      label = poi && category !== "work" && category !== "home" ? poi : usableCtxVote.defaultLabel;
      source = "auto_context";
      confidence = Math.min(0.88, 0.62 + usableCtxVote.hits * 0.08);
      evidence = `停留上下文命中「${usableCtxVote.sample}」${usableCtxVote.hits} 次 · 累计 ${totalHours} 小时`;
    } else if (
      c.distinctDays.size >= 2
      && (c.maxDayMs >= 3 * HOUR_MS || c.daytimeMs >= 6 * HOUR_MS)
      && poiCat !== "home"
      && poiCat !== "study"
      && poiCat !== "shopping"
      && poiCat !== "medical"
      && !isNearHomeDrift(c, poi, poiCat)
    ) {
      category = "work";
      label = poi ? `${poi}（常驻办公/工位）` : "常驻工位 / 办公点";
      source = "auto_work";
      confidence = Math.min(0.86, 0.65 + c.distinctDays.size * 0.04);
      evidence = `白天跨 ${c.distinctDays.size} 天长时停留（累计 ${totalHours} 小时）`;
    } else if (
      usableCtxVote
      && usableCtxVote.hits >= 1
      && visits >= 1
      && (usableCtxVote.category !== "work" && usableCtxVote.category !== "medical" || poiCat === usableCtxVote.category)
    ) {
      category = usableCtxVote.category;
      label = poi && category !== "work" && category !== "home" ? poi : usableCtxVote.defaultLabel;
      source = "auto_context";
      confidence = 0.6;
      evidence = `停留上下文提到「${usableCtxVote.sample}」· 到访 ${visits} 次`;
    } else if (poi && (visits >= 2 || totalHours >= 1)) {
      category = usablePoiCat ?? "other";
      label = poi;
      source = "auto_poi";
      confidence = usablePoiCat ? 0.65 : 0.5;
      evidence = `地图地标归类 · 到访 ${visits} 次（${totalHours} 小时）`;
    } else if (visits >= 2 && totalHours >= 1.5) {
      category = "other";
      label = rawPlace ? `${rawPlace}一带` : "常去地点";
      source = "auto_poi";
      confidence = 0.45;
      evidence = `近30天到访 ${visits} 次（${totalHours} 小时，待你纠正名称）`;
    }

    if (!category) continue;

    if (matched) {
      matched.lat = c.lat;
      matched.lon = c.lon;
      matched.category = category;
      matched.label = label;
      matched.source = source;
      matched.confidence = confidence;
      matched.evidence = evidence;
      matched.updatedAt = now;
    } else {
      out.push({
        id: `sp_${crypto.createHash("sha1").update(`${c.lat.toFixed(4)},${c.lon.toFixed(4)}`).digest("hex").slice(0, 10)}`,
        lat: c.lat,
        lon: c.lon,
        radiusM: CLUSTER_RADIUS_M,
        label,
        category,
        source,
        confidence,
        visits,
        totalHours,
        lastSeenAt: c.lastSeenAt || now,
        evidence,
        updatedAt: now,
      });
    }
  }

  const confirmedHomes = out.filter((p) => p.category === "home" && (p.source === "user" || p.source === "auto_night"));
  if (confirmedHomes.length) {
    for (const p of out) {
      if (p.category !== "home") continue;
      if (p.source === "user" || p.source === "auto_night") continue;
      const nearReal = confirmedHomes.some((h) => metersBetween(h, p) <= 350);
      if (!nearReal) {
        p.category = "other";
        if (p.label === "家 / 住处" || p.label === "寝室 / 住处") p.label = "常去地点";
        p.confidence = Math.min(p.confidence, 0.5);
      }
    }
  }

  return out
    .sort((a, b) => (b.source === "user" ? 1 : 0) - (a.source === "user" ? 1 : 0) || b.totalHours - a.totalHours || b.lastSeenAt - a.lastSeenAt)
    .slice(0, 30);
}

function syncSemanticPlaceToGraph(place: Pick<SemanticPlace, "label" | "category">, confidence: number, now: number): void {
  if (!entityGraphReady() || (place.category !== "home" && place.category !== "work") || !place.label) return;
  try {
    assertRelation({
      subject: { kind: "owner", name: "主人" },
      predicate: place.category === "home" ? "lives_in" : "works_at",
      object: { kind: "place", name: place.label },
      sourceChannel: "semantic_place",
      confidence,
      nowMs: now,
    });
  } catch {  }
}

function collectRecentContextSignals(now: number): ContextSignal[] {
  if (privacyOn() || !observedReady()) return [];
  try {
    const rows = listObserved({ sinceMs: now - 30 * DAY_MS, limit: 400 });
    const out: ContextSignal[] = [];
    for (const r of rows) {
      if (now - r.fromMs > 30 * DAY_MS) continue;
      if (r.statement?.trim()) out.push({ atMs: r.fromMs, text: r.statement });
    }
    return out;
  } catch {
    return [];
  }
}

export function refreshSemanticPlaces(now = Date.now(), force = false): SemanticPlace[] {
  const st = loadStore();
  if (!force && st.lastRefreshedAt > 0 && now - st.lastRefreshedAt < AUTO_REFRESH_INTERVAL_MS) {
    return st.places;
  }
  if (privacyOn()) return st.places;
  const stays = trailSince(now - 30 * DAY_MS);
  const signals = collectRecentContextSignals(now);
  st.places = inferSemanticPlaces(stays, st.places, signals, now);
  st.lastRefreshedAt = now;
  saveStore();
  for (const cat of ["home", "work"] as const) {
    const top = st.places.find((p) => p.category === cat && p.confidence >= 0.7);
    if (top) syncSemanticPlaceToGraph(top, Math.min(0.95, top.confidence), now);
  }
  return st.places;
}

export function listSemanticPlaces(now = Date.now(), forceRefresh = false): SemanticPlace[] {
  return refreshSemanticPlaces(now, forceRefresh).map((p) => ({ ...p }));
}

export function resolveSemanticPlace(
  fix: { lat?: number; lon?: number; accuracyM?: number } | null | undefined,
  now = Date.now(),
): SemanticPlace | null {
  if (!fix || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lon)) return null;
  if (typeof fix.accuracyM === "number" && fix.accuracyM > MATCH_MAX_ACC_M) return null;
  const places = refreshSemanticPlaces(now, false);
  let best: { p: SemanticPlace; dist: number; radius: number } | null = null;
  for (const p of places) {
    const radius = p.radiusM || CLUSTER_RADIUS_M;
    const dist = metersBetween({ lat: fix.lat as number, lon: fix.lon as number }, p);
    if (dist <= radius) {
      const better =
        !best ||
        (p.source === "user" && best.p.source !== "user") ||
        (p.source === best.p.source && (radius < best.radius || (radius === best.radius && dist < best.dist)));
      if (better) {
        best = { p, dist, radius };
      }
    }
  }
  return best ? { ...best.p } : null;
}

export function hasKnownHomePlace(now = Date.now()): boolean {
  return refreshSemanticPlaces(now, false).some((p) => p.category === "home");
}

export function upsertUserSemanticPlace(input: {
  id?: string;
  lat?: number;
  lon?: number;
  label: string;
  category: PlaceCategory;
  radiusM?: number;
  now?: number;
}): SemanticPlace | null {
  const now = input.now ?? Date.now();
  const label = String(input.label || "").trim().slice(0, 28);
  const category = VALID_CATEGORIES.has(input.category) ? input.category : "other";
  if (!label) return null;
  const st = loadStore();

  let target = input.id ? st.places.find((p) => p.id === input.id) : undefined;
  if (!target && Number.isFinite(input.lat) && Number.isFinite(input.lon)) {
    target = st.places.find((p) => metersBetween(p, { lat: input.lat as number, lon: input.lon as number }) <= CLUSTER_RADIUS_M);
  }
  if (target) {
    target.label = label;
    target.category = category;
    if (typeof input.radiusM === "number" && Number.isFinite(input.radiusM)) {
      target.radiusM = Math.max(40, Math.min(500, Math.round(input.radiusM)));
    }
    target.source = "user";
    target.confidence = 1;
    target.evidence = "主人手动纠正/标记";
    target.updatedAt = now;
    saveStore();
    syncSemanticPlaceToGraph(target, 0.95, now);
    return { ...target };
  }
  if (!Number.isFinite(input.lat) || !Number.isFinite(input.lon)) return null;
  const created: SemanticPlace = {
    id: `sp_${crypto.randomBytes(5).toString("hex")}`,
    lat: input.lat as number,
    lon: input.lon as number,
    radiusM: Math.max(40, Math.min(500, Math.round(input.radiusM ?? CLUSTER_RADIUS_M))),
    label,
    category,
    source: "user",
    confidence: 1,
    visits: 1,
    totalHours: 0,
    lastSeenAt: now,
    evidence: "主人手动标记",
    updatedAt: now,
  };
  st.places.unshift(created);
  saveStore();
  syncSemanticPlaceToGraph(created, 0.95, now);
  return { ...created };
}

export function deleteSemanticPlace(id: string): boolean {
  const st = loadStore();
  const next = st.places.filter((p) => p.id !== id);
  if (next.length === st.places.length) return false;
  st.places = next;
  saveStore();
  return true;
}

export function parsePlaceCorrectionIntent(raw: string): { label: string; category: PlaceCategory } | null {
  const t = String(raw || "").trim();
  if (!t || t.length > 42) return null;
  const m = /(?:(?:我这儿?|我这里|这里|这儿|这地方|当前位置|这个地方|我现在在的地方)(?:不是[^，,。]{1,8}[，,]?\s*)?(?:其实|就|算)?(?:是|叫|标成|标记成|记成|改成|设为)|把(?:这里|这儿|当前位置|这个地方)(?:标成|标记成|记成|改成|设为))\s*([^，,。！？!?\s]{2,16})/.exec(t);
  if (!m) return null;
  const label = m[1].replace(/^(?:我的|一个|常去的)/, "").trim();
  if (!label || /^(?:什么|哪里|哪儿|这儿|这里|那边|外面|空的|没人)$/.test(label)) return null;

  let category: PlaceCategory = "other";
  if (/家|宿舍|寝室|住处|公寓|租房/.test(label)) category = "home";
  else if (/工位|公司|办公|实验室|课题组|工作室|单位|厂|写字楼/.test(label)) category = "work";
  else if (/教室|教学楼|图书馆|自习|学校|培训|考场/.test(label)) category = "study";
  else if (/健身|球馆|泳池|游泳|运动|瑜伽|拳馆/.test(label)) category = "fitness";
  else if (/食堂|餐厅|饭店|咖啡|茶|奶茶|小吃/.test(label)) category = "dining";
  else if (/医院|诊所|门诊|卫生院/.test(label)) category = "medical";
  else if (/商场|超市|广场|购物/.test(label)) category = "shopping";
  return { label, category };
}

function sendPlaceJson(res: http.ServerResponse, status: number, body: unknown, origin?: string): void {
  const headers: Record<string, string> = { "Content-Type": "application/json; charset=utf-8" };
  if (origin && /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Headers"] = "Content-Type";
    headers["Access-Control-Allow-Methods"] = "GET,POST,OPTIONS";
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

function readPlaceBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total > 64 * 1024) { reject(new Error("payload too large")); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown> : {}); }
      catch { reject(new Error("invalid json")); }
    });
    req.on("error", reject);
  });
}

export async function handleSemanticPlaceHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const rawUrl = req.url || "";
  const pathname = rawUrl.split("?")[0];
  if (!pathname.startsWith("/api/places/semantic")) return false;
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;

  if (req.method === "OPTIONS") {
    sendPlaceJson(res, 204, {}, origin);
    return true;
  }

  const now = Date.now();
  const buildView = (force = false) => {
    const places = listSemanticPlaces(now, force);
    const fix = currentWhere(now) ?? latestKnownPhoneFix(now);
    const current = resolveSemanticPlace(fix, now);
    return {
      ok: true,
      places,
      current,
      currentFix: fix && Number.isFinite(fix.lat) && Number.isFinite(fix.lon)
        ? { lat: fix.lat, lon: fix.lon, place: fix.place, accuracyM: fix.accuracyM }
        : null,
      categories: PLACE_CATEGORY_LABEL,
    };
  };

  if (req.method === "GET" && pathname === "/api/places/semantic") {
    sendPlaceJson(res, 200, buildView(false), origin);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/places/semantic/refresh") {
    sendPlaceJson(res, 200, buildView(true), origin);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/places/semantic/upsert") {
    try {
      const body = await readPlaceBody(req);
      const fix = currentWhere(now) ?? latestKnownPhoneFix(now);
      const lat = typeof body.lat === "number" ? body.lat : (body.useCurrent === true ? fix?.lat : undefined);
      const lon = typeof body.lon === "number" ? body.lon : (body.useCurrent === true ? fix?.lon : undefined);
      const saved = upsertUserSemanticPlace({
        id: typeof body.id === "string" ? body.id : undefined,
        lat,
        lon,
        label: String(body.label || ""),
        category: String(body.category || "other") as PlaceCategory,
        radiusM: typeof body.radiusM === "number" ? body.radiusM : undefined,
        now,
      });
      if (!saved) {
        sendPlaceJson(res, 400, { ok: false, message: "缺少名称或当前暂无手机定位坐标" }, origin);
        return true;
      }
      sendPlaceJson(res, 200, { ...buildView(false), saved }, origin);
    } catch (e) {
      sendPlaceJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }
  if (req.method === "POST" && pathname === "/api/places/semantic/delete") {
    try {
      const body = await readPlaceBody(req);
      const id = String(body.id || "").trim();
      const deleted = id ? deleteSemanticPlace(id) : false;
      sendPlaceJson(res, 200, { ...buildView(false), deleted }, origin);
    } catch (e) {
      sendPlaceJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }
  return false;
}
