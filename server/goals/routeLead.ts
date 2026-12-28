import fs from "node:fs";
import { remoteTask } from "./taskConditions";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { wgs84ToGcj02 } from "../whereNow";
import { metersBetween, onTrailCleared, stillThere, trailSince, type Stay } from "../whereTrail";
import { cleanPlaceName } from "../wherePlace";
import { appDayKey } from "../timezone";

export type RouteMode = "driving" | "transit" | "walking";
export interface RouteItem {
  key: string;
  dueMs: number;
  name?: string;
  at?: { lat: number; lon: number };
  lead: number;
  text: string;
  apply: (leadMin: number, minutes: number, mode: RouteMode) => void;
}
export interface RouteDeps {
  get?: (path: string, query: Record<string, string>) => Promise<unknown>;
  items: () => RouteItem[];
  facts: () => string[];
}
interface ItemState { first: number; set?: number; minutes?: number; mode?: RouteMode; campuses?: boolean; at: number; lat: number; lon: number; n: number; failedAt?: number; owner?: boolean }
interface Dest { lat: number; lon: number; ok: boolean; at: number; campuses?: boolean }
interface RouteFile { items: Record<string, ItemState>; dests: Record<string, Dest>; day: string; route: number; search: number; pausedUntil: number }

const MIN = 60_000;
const DAY_MS = 86_400_000;
const KEEP_MS = 30 * DAY_MS;
const LOOKAHEAD_MS = 180 * MIN;
const RECHECK_BEFORE_MS = 15 * MIN;
const MOVED_M = 1000;
const MOVED_WAIT_MS = 20 * MIN;
const MAX_ROUNDS = 3;
const RETRY_FAILED_MS = 30 * MIN;
const WALK_M = 1200;
const ALREADY_THERE_M = 200;
const SAME_PLACE_M = 1000;
const FAR_CAMPUS_M = 5000;
const TOO_LATE_MS = 5 * MIN;
const MAX_LEAD = 240;
const MAX_ROUTE_PER_DAY = 60;
const MAX_SEARCH_PER_DAY = 20;
const PAUSE_LIMITED_MS = 3600_000;
const PAUSE_KEY_MS = 6 * 3600_000;

const TAIL = "医院|诊所|卫生院|小学|中学|幼儿园|大学|学院|学校|校区|机场|火车站|高铁站|汽车站|地铁站|酒店|宾馆|广场|商场|公园|大厦|体育馆|图书馆|博物馆|电影院|影院|银行|法院|民政局|车管所|派出所|公司|中心";
const PLACE_CHARS = "[一-龥A-Za-z0-9·]";
const AFTER_VERB = new RegExp(`(?:去|到|在|赶到|赶去|前往|回)\\s*(${PLACE_CHARS}{2,14}?(?:${TAIL}))`);
const AT_START = new RegExp(`^(${PLACE_CHARS}{2,14}?(?:${TAIL}))`);
const IN_BRACKET = new RegExp(`[（(](${PLACE_CHARS}{2,14}?(?:${TAIL}))[）)]`);
const NOT_A_NAME = /^(?:我|我们|咱|咱们|他|她|你|你们|孩子|这|那|本|贵|对方|家里|附近)/;
const ONLINE = /网上|钉钉|飞书|远程|在家/;

export function destinationOf(text: string, originNote?: string): string {
  const t = String(text || "").trim();
  if (ONLINE.test(t) || remoteTask({ what: t, originNote })) return "";
  const name = IN_BRACKET.exec(t)?.[1] || AFTER_VERB.exec(t)?.[1] || (/^(?:去|到|在|回)/.test(t) ? "" : AT_START.exec(t)?.[1]) || "";
  return NOT_A_NAME.test(name) ? "" : name;
}

export function pickMode(text: string, facts: readonly string[], straightM: number): RouteMode {
  if (/步行|走路|走过去/.test(text)) return "walking";
  if (/开车|自驾|打车|滴滴/.test(text)) return "driving";
  if (/地铁|公交/.test(text)) return "transit";
  if (straightM <= WALK_M) return "walking";
  return facts.some((f) => /开车|自驾|我的车|有车|驾照/.test(f) && !/没有?车|不会开/.test(f)) ? "driving" : "transit";
}

export function leadFromRoute(minutes: number, name = ""): number {
  const margin = Math.max(5, Math.ceil(minutes * 0.15));
  const extra = /机场/.test(name) ? 90 : /火车站|高铁站/.test(name) ? 30 : 0;
  return Math.min(MAX_LEAD, Math.ceil((minutes + margin + extra) / 5) * 5);
}

interface Row { title?: unknown; category?: unknown; _distance?: unknown; location?: { lat?: unknown; lng?: unknown } }
const SUB_PLACE = /附属|出入口|公交车站|地铁站|停车场/;
export const unitNameOf = (title: string) => title.replace(/[（(\[].*$/, "").replace(/-.*$/, "").trim();

export function pickDestination(body: Record<string, unknown>, name: string): { lat: number; lon: number; campuses: boolean } | null {
  const rows = Array.isArray(body.data) ? (body.data as Row[]) : [];
  const hits = rows
    .map((p) => ({ title: String(p.title ?? ""), sub: SUB_PLACE.test(String(p.category ?? "")) || String(p.title ?? "").includes("["), far: Number(p._distance), lat: Number(p.location?.lat), lon: Number(p.location?.lng) }))
    .filter((p) => p.title.includes(name) && Number.isFinite(p.lat) && Number.isFinite(p.lon));
  if (!hits.length) return null;
  const mains = hits.some((p) => !p.sub) ? hits.filter((p) => !p.sub) : hits;
  const spread = Math.max(...mains.flatMap((a) => mains.map((b) => metersBetween(a, b))));
  const oneUnit = new Set(mains.map((p) => unitNameOf(p.title))).size === 1;
  if (!oneUnit && spread > SAME_PLACE_M) return null;
  const best = [...mains].sort((a, b) => (Number.isFinite(a.far) ? a.far : Infinity) - (Number.isFinite(b.far) ? b.far : Infinity))[0];
  return { lat: best.lat, lon: best.lon, campuses: spread > FAR_CAMPUS_M };
}

export function minutesOfRoute(body: Record<string, unknown>): number | null {
  const r = (body.result as { routes?: { duration?: unknown }[] } | undefined)?.routes?.[0];
  const n = Number(r?.duration);
  return Number.isFinite(n) && n > 0 && n <= 1440 ? Math.round(n) : null;
}

export function cityOf(place: string | undefined): string {
  return /^([一-龥]{2,8}?市)/.exec(place ?? "")?.[1] ?? "";
}

export function shouldEstimate(it: Pick<RouteItem, "dueMs" | "lead">, st: ItemState | undefined, origin: { lat: number; lon: number }, now: number): boolean {
  if (it.dueMs - now < TOO_LATE_MS || it.dueMs - now > Math.max(LOOKAHEAD_MS, (it.lead + 30) * MIN)) return false;
  if (!st) return true;
  if (st.owner || st.n >= MAX_ROUNDS) return false;
  if (st.failedAt && now - st.failedAt < RETRY_FAILED_MS) return false;
  if (st.failedAt) return true;
  if (st.n === 1 && now >= it.dueMs - (st.set ?? it.lead) * MIN - RECHECK_BEFORE_MS) return true;
  return metersBetween(st, origin) >= MOVED_M && now - st.at >= MOVED_WAIT_MS;
}

let cache: RouteFile | null = null;
let fileOverride = "";
const file = () => fileOverride || dataPath("where-route.json");
const emptyFile = (): RouteFile => ({ items: {}, dests: {}, day: "", route: 0, search: 0, pausedUntil: 0 });
function load(): RouteFile {
  if (cache) return cache;
  cache = emptyFile();
  try { cache = { ...cache, ...(JSON.parse(fs.readFileSync(file(), "utf8")) as Partial<RouteFile>) }; } catch {  }
  return cache;
}
function save(): void {
  if (!cache) return;
  try { fs.writeFileSync(`${file()}.tmp`, JSON.stringify(cache), "utf8"); fs.renameSync(`${file()}.tmp`, file()); }
  catch (e) { console.warn("[路程] 存不下（不影响别的）：", e instanceof Error ? e.message : e); }
}
export function resetRoutesForTest(path: string): void { cache = null; fileOverride = path; }
onTrailCleared(() => { cache = emptyFile(); try { fs.rmSync(file(), { force: true }); } catch {  } });

const MODE_WORD: Record<RouteMode, string> = { driving: "开车", transit: "公交地铁", walking: "走路" };
export function routeNote(key: string): string {
  const st = load().items[key];
  if (!st?.minutes || !st.mode || st.owner) return "";
  return `按他现在的位置算，${MODE_WORD[st.mode]}路上大概 ${st.minutes} 分钟（地图估的${st.campuses ? "，同名有几个院区，按最近的算" : ""}）。`;
}

async function askTencent(path: string, query: Record<string, string>): Promise<unknown> {
  const u = new URL(`https://apis.map.qq.com${path}`);
  for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
  u.searchParams.set("key", process.env.TENCENT_MAP_KEY ?? "");
  const res = await fetch(u, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function originNow(now: number): Stay | null {
  const stays = trailSince(now - 3 * DAY_MS);
  const s = stays[stays.length - 1];
  return stillThere(s, now) ? s : null;
}

type Status = "ok" | "limited" | "key" | "other";
function statusOf(raw: unknown): Status {
  const s = (raw as { status?: unknown } | null)?.status;
  if (s === 0) return "ok";
  if (s === 120 || s === 121) return "limited";
  return s === 110 || s === 111 || s === 112 || s === 113 || s === 199 ? "key" : "other";
}

export async function routeTick(deps: RouteDeps, now = Date.now()): Promise<void> {
  if (privacyOn() || process.env.PARTITA_ROUTE_LEAD === "0" || process.env.PARTITA_TRAIL === "0") return;
  if (!deps.get && !process.env.TENCENT_MAP_KEY) return;
  const f = load();
  if (now < f.pausedUntil) return;
  const origin = originNow(now);
  if (!origin) return;
  const get = deps.get ?? askTencent;
  const today = appDayKey(now);
  if (f.day !== today) {
    Object.assign(f, { day: today, route: 0, search: 0 });
    for (const [k, v] of Object.entries(f.items)) if (now - v.at > KEEP_MS) delete f.items[k];
    for (const [k, v] of Object.entries(f.dests)) if (now - v.at > KEEP_MS) delete f.dests[k];
  }
  const g = wgs84ToGcj02(origin.lat, origin.lon);
  const fromRough = `${g.lat.toFixed(3)},${g.lon.toFixed(3)}`;

  for (const it of deps.items()) {
    let st = f.items[it.key];
    if (st && !st.owner && it.lead !== (st.set ?? st.first)) { st.owner = true; save(); console.log("[路程] 提前量他亲手改过，这件不再算"); }
    if (!shouldEstimate(it, st, origin, now)) continue;

    let to: { lat: number; lon: number; campuses?: boolean } | null = null;
    if (it.at) to = wgs84ToGcj02(it.at.lat, it.at.lon);
    else if (it.name) {
      const known = f.dests[it.name];
      if (known) { if (!known.ok) continue; to = { lat: known.lat, lon: known.lon, campuses: known.campuses }; }
      else {
        if (f.search >= MAX_SEARCH_PER_DAY) continue;
        const city = cityOf(origin.place);
        if (!city) { console.log("[路程] 手机的地名里看不出城市，这件用固定提前量"); f.dests[it.name] = { lat: 0, lon: 0, ok: false, at: now }; save(); continue; }
        let raw: unknown;
        try { raw = await get("/ws/place/v1/search", { boundary: `region(${city},0,${fromRough})`, keyword: it.name, page_size: "5" }); }
        catch { f.pausedUntil = now + PAUSE_LIMITED_MS; save(); return; }
        f.search++;
        const status = statusOf(raw);
        if (status !== "ok") { f.pausedUntil = now + (status === "key" ? PAUSE_KEY_MS : PAUSE_LIMITED_MS); save(); console.log("[路程] 搜目的地没成，等会儿再试"); return; }
        to = pickDestination(raw as Record<string, unknown>, it.name);
        f.dests[it.name] = to ? { ...to, ok: true, at: now } : { lat: 0, lon: 0, ok: false, at: now };
        if (!to) { save(); console.log("[路程] 目的地说不清是哪儿，这件用原来的提前量"); continue; }
      }
    } else continue;
    if (!to) continue;

    const straight = metersBetween(g, to);
    if (straight <= ALREADY_THERE_M) continue;
    if (f.route >= MAX_ROUTE_PER_DAY) return;

    const mode = pickMode(it.text, deps.facts(), straight);
    const tries: RouteMode[] = mode === "transit" ? ["transit", "driving"] : [mode];
    let minutes: number | null = null, used: RouteMode = mode;
    try {
      for (const m of tries) {
        const raw = await get(`/ws/direction/v1/${m}/`, { from: fromRough, to: `${to.lat.toFixed(5)},${to.lon.toFixed(5)}` });
        f.route++;
        const status = statusOf(raw);
        if (status === "limited" || status === "key") { f.pausedUntil = now + (status === "key" ? PAUSE_KEY_MS : PAUSE_LIMITED_MS); save(); return; }
        minutes = status === "ok" ? minutesOfRoute(raw as Record<string, unknown>) : null;
        used = m;
        if (minutes) break;
      }
    } catch { f.pausedUntil = now + PAUSE_LIMITED_MS; save(); return; }

    st ??= { first: it.lead, at: now, lat: origin.lat, lon: origin.lon, n: 0 };
    f.items[it.key] = st;
    Object.assign(st, { at: now, lat: origin.lat, lon: origin.lon, n: st.n + 1 });
    if (!minutes) {
      st.failedAt = now;
      save();
      console.log("[路程] 没算出路线，这件先用原来的提前量");
      continue;
    }
    st.failedAt = undefined;
    const lead = leadFromRoute(minutes, it.name ?? "");
    Object.assign(st, { set: lead, minutes, mode: used, campuses: !!to.campuses });
    it.apply(lead, minutes, used);
    save();
    console.log(`[路程] 算好了：${MODE_WORD[used]} ${minutes} 分钟 → 提前 ${lead} 分钟提醒`);
    return;
  }
}
