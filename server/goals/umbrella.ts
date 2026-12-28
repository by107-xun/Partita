import fs from "node:fs";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { wgs84ToGcj02 } from "../whereNow";
import { coversNight } from "../wherePlace";
import { lastPhoneContact, metersBetween, onTrailCleared, stayMs, stillThere, trailSince, type Stay } from "../whereTrail";
import { holidayOf } from "./cnHolidays";
import { appDayKey, appMd, appParts, appWeekIndex } from "../timezone";

export interface HourRain { at: number; weather: string }
export interface UmbrellaPlan { what: string; fromMs: number; toMs: number }
export interface UmbrellaDeps {
  get?: (path: string, query: Record<string, string>) => Promise<unknown>;
  plans: (now: number) => UmbrellaPlan[];
  notify: (text: string) => boolean;
  pc?: (now: number) => { lat: number; lon: number } | null;
}
interface WeatherFile { from: "" | "phone" | "pc"; cell: string; adcode: string; hours: HourRain[]; nowWeather: string; tomorrow: string; fetchedAt: number; day: string; calls: number; said: string; off: boolean; pausedUntil: number }

const MIN = 60_000;
const HOUR = 3600_000;
const DAY = 86_400_000;
const REFRESH_MS = 3 * HOUR;
const FIRST_HOUR = 6;
const LAST_HOUR = 22;
const MAX_CALLS_PER_DAY = 16;
const SETTLED_MS = 20 * MIN;
const PC_MOVED_M = 5000;
const LEAVE_BEFORE_MS = 25 * MIN;
const LEAVE_MIN_DAYS = 4;
const LEAVE_MIN_WEEKS = 2;
const LEAVE_SPREAD_MIN = 45;
const LEAVE_IN_SPREAD = 0.7;
const HOME_M = 100;
const MORNING_FROM_MIN = 7 * 60 + 30;
const MORNING_TO_MIN = 11 * 60;
const OUT_LONG_MS = 10 * HOUR;
const PLAN_AFTER_MS = 3 * HOUR;

const RAINY = /雨|雪/;
const dayOf = (ms: number) => appDayKey(ms);
const minuteOf = (ms: number) => { const d = appParts(ms); return d.hour * 60 + d.minute; };
const weekOf = (ms: number) => appWeekIndex(ms);
const hourOf = (ms: number) => appParts(ms).hour;

function isWorkday(ms: number): boolean {
  const h = holidayOf(dayOf(ms));
  if (h) return h.kind === "班";
  const w = appParts(ms).weekday;
  return w >= 1 && w <= 5;
}

export function rainyHours(body: Record<string, unknown>): HourRain[] {
  const f = (body.result as { forecast_hours?: { infos?: { hour?: unknown; info?: { weather?: unknown } }[] }[] } | undefined)?.forecast_hours?.[0];
  const out: HourRain[] = [];
  for (const row of f?.infos ?? []) {
    // tz-ok: upstream weather API returns CST timestamps
    const at = Date.parse(`${String(row.hour ?? "").replace(" ", "T")}+08:00`);
    const weather = String(row.info?.weather ?? "");
    if (Number.isFinite(at) && RAINY.test(weather) && weather.length <= 8) out.push({ at, weather });
  }
  return out;
}

export function firstRain(hours: readonly HourRain[], fromMs: number, toMs: number): HourRain | null {
  return [...hours].sort((a, b) => a.at - b.at).find((h) => h.at + HOUR > fromMs && h.at < toMs) ?? null;
}

export function rainWords(nowWeather: string, rain: HourRain | null, now: number): string {
  if (RAINY.test(nowWeather)) return `外面正在下${nowWeather.replace(/^下/, "")}`;
  if (!rain) return "";
  const when = rain.at <= now ? "这会儿" : `${hourOf(rain.at)} 点前后`;
  return `${dayOf(rain.at) === dayOf(now) ? "" : "明天 "}${when}有${rain.weather}`;
}

export function homeOf(stays: readonly Stay[], now: number): { lat: number; lon: number } | null {
  const nights = stays.filter((s) => coversNight(s, now));
  let best: { lat: number; lon: number } | null = null, most = 0;
  for (const s of nights) {
    const n = nights.filter((x) => metersBetween(x, s) <= HOME_M).length;
    if (n > most) { most = n; best = { lat: s.lat, lon: s.lon }; }
  }
  return best;
}

export function usualLeave(stays: readonly Stay[], now: number): number | null {
  const home = homeOf(stays, now);
  if (!home) return null;
  const firstByDay = new Map<string, number>();
  for (const s of stays) {
    if (!s.left || metersBetween(s, home) > HOME_M || dayOf(s.left) === dayOf(now)) continue;
    if (isWorkday(s.left) !== isWorkday(now)) continue;
    const d = dayOf(s.left);
    if (!firstByDay.has(d) || s.left < (firstByDay.get(d) as number)) firstByDay.set(d, s.left);
  }
  const lefts = [...firstByDay.values()];
  if (lefts.length < LEAVE_MIN_DAYS) return null;
  const mins = lefts.map(minuteOf).sort((a, b) => a - b);
  const median = mins[Math.floor(mins.length / 2)];
  const close = lefts.filter((t) => Math.abs(minuteOf(t) - median) <= LEAVE_SPREAD_MIN);
  if (close.length < LEAVE_MIN_DAYS || close.length / lefts.length < LEAVE_IN_SPREAD) return null;
  return new Set(close.map(weekOf)).size >= LEAVE_MIN_WEEKS ? median : null;
}

export function stillHome(stays: readonly Stay[], now: number, contactAt = lastPhoneContact()): boolean | null {
  const home = homeOf(stays, now);
  const last = stays[stays.length - 1];
  if (!home || !last || !stillThere(last, now, contactAt)) return null;
  return metersBetween(last, home) <= HOME_M;
}

export function umbrellaLine(p: { stays: readonly Stay[]; plans: readonly UmbrellaPlan[]; hours: readonly HourRain[]; nowWeather: string; now: number; contactAt?: number }): string {
  const { stays, plans, hours, nowWeather, now, contactAt } = p;
  const plan = plans[0];
  if (plan) {
    const w = rainWords(nowWeather, firstRain(hours, plan.fromMs, plan.toMs), now);
    return w ? `等会儿要「${plan.what}」，${w}，带把伞` : "";
  }
  const home = stillHome(stays, now, contactAt);
  if (home === false) return "";
  const leave = usualLeave(stays, now);
  const m = minuteOf(now);
  if (leave !== null && home === true) {
    if (m < leave - LEAVE_BEFORE_MS / MIN || m >= leave) return "";
    const w = rainWords(nowWeather, firstRain(hours, now, now + OUT_LONG_MS), now);
    return w ? `这个点你一般要出门了，${w}，带把伞` : "";
  }
  if (m < MORNING_FROM_MIN || m >= MORNING_TO_MIN) return "";
  const w = rainWords(nowWeather, firstRain(hours, now, now + OUT_LONG_MS), now);
  return w ? `今天${w.startsWith("外面") ? w.replace(/^外面/, "") : ` ${w}`}，出门的话带把伞` : "";
}

let cache: WeatherFile | null = null;
let fileOverride = "";
const file = () => fileOverride || dataPath("where-weather.json");
const emptyFile = (): WeatherFile => ({ from: "", cell: "", adcode: "", hours: [], nowWeather: "", tomorrow: "", fetchedAt: 0, day: "", calls: 0, said: "", off: false, pausedUntil: 0 });
function load(): WeatherFile {
  if (cache) return cache;
  cache = emptyFile();
  try { cache = { ...cache, ...(JSON.parse(fs.readFileSync(file(), "utf8")) as Partial<WeatherFile>) }; } catch {  }
  return cache;
}
function save(): void {
  if (!cache) return;
  try { fs.writeFileSync(`${file()}.tmp`, JSON.stringify(cache), "utf8"); fs.renameSync(`${file()}.tmp`, file()); }
  catch (e) { console.warn("[天气] 存不下（不影响别的）：", e instanceof Error ? e.message : e); }
}
export function resetUmbrellaForTest(path: string): void { cache = null; fileOverride = path; }

const BRIEF_FORECAST_MS = 12 * HOUR;
export function rainPhrase(hours: readonly HourRain[], fromMs: number, toMs: number, viewAt: number): string | null {
  const r = firstRain(hours, fromMs, toMs);
  if (!r) return null;
  const at = Math.max(r.at, fromMs);
  const day = dayOf(at) === dayOf(viewAt) ? "今天" : dayOf(at) === dayOf(viewAt + DAY) ? "明天" : appMd(at);
  return `${day} ${hourOf(at)} 点前后有${r.weather}`;
}
export function rainForBrief(fromMs: number, toMs: number, viewAt: number, now = Date.now()): string | null {
  if (privacyOn() || process.env.PARTITA_WEATHER === "0") return null;
  const f = load();
  if (f.off || !f.fetchedAt || now - f.fetchedAt > BRIEF_FORECAST_MS) return null;
  return rainPhrase(f.hours, fromMs, toMs, viewAt);
}
export function noteUmbrellaSaid(now = Date.now()): void { const f = load(); f.said = dayOf(now); save(); }
onTrailCleared(() => { if (load()) { Object.assign(cache as WeatherFile, { from: "", cell: "", adcode: "" }); save(); } });

async function askTencent(path: string, query: Record<string, string>): Promise<unknown> {
  const u = new URL(`https://apis.map.qq.com${path}`);
  for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
  u.searchParams.set("key", process.env.TENCENT_MAP_KEY ?? "");
  const res = await fetch(u, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export const validAdcode = (code: string) => /^\d{6}$/.test(code) && code !== "999999";

export function cellOf(s: { lat: number; lon: number }): string {
  const g = wgs84ToGcj02(s.lat, s.lon);
  return `${g.lat.toFixed(2)},${g.lon.toFixed(2)}`;
}

const statusOf = (raw: unknown) => (raw as { status?: unknown } | null)?.status;

export function whereForWeather(f: Pick<WeatherFile, "from" | "cell" | "adcode">, stays: readonly Stay[], pc: { lat: number; lon: number } | null, now: number): { at: { lat: number; lon: number }; from: "phone" | "pc" } | null {
  const last = stays[stays.length - 1];
  if (last && stillThere(last, now)) return f.from !== "phone" || !f.adcode || stayMs(last, now) >= SETTLED_MS ? { at: last, from: "phone" } : null;
  if (pc) {
    const was = f.cell.split(",").map(Number);
    const near = f.from === "pc" && was.length === 2 && metersBetween({ lat: was[0], lon: was[1] }, wgs84ToGcj02(pc.lat, pc.lon)) <= PC_MOVED_M;
    return near ? null : { at: pc, from: "pc" };
  }
  return last && !f.adcode ? { at: last, from: "phone" } : null;
}

async function refresh(f: WeatherFile, get: NonNullable<UmbrellaDeps["get"]>, stays: readonly Stay[], pc: { lat: number; lon: number } | null, now: number): Promise<void> {
  const where = whereForWeather(f, stays, pc, now);
  if (where) {
    const cell = cellOf(where.at);
    if (cell === f.cell) f.from = where.from;
    else {
      if (f.calls >= MAX_CALLS_PER_DAY) return;
      f.calls++;
      const r = await get("/ws/geocoder/v1/", { location: cell }) as { status?: unknown; result?: { ad_info?: { adcode?: unknown } } };
      if (r?.status !== 0) { f.pausedUntil = now + HOUR; console.log(`[天气] 换区县没成（状态 ${String(statusOf(r))}），1 小时后再试`); return; }
      const adcode = String(r.result?.ad_info?.adcode ?? "");
      if (validAdcode(adcode)) { Object.assign(f, { from: where.from, cell, adcode, fetchedAt: 0 }); console.log(`[天气] 按${where.from === "phone" ? "手机" : "电脑"}定位看天气`); }
      else { Object.assign(f, { from: where.from, cell, adcode: "", hours: [], nowWeather: "", fetchedAt: 0 }); console.log("[天气] 这个位置查不了天气（国外或海上），先不提醒"); }
    }
  }
  if (!f.adcode || now - f.fetchedAt < REFRESH_MS || f.calls + 2 > MAX_CALLS_PER_DAY) return;
  f.calls += 2;
  const [hoursRaw, nowRaw] = [await get("/ws/weather/v1/", { adcode: f.adcode, type: "hours" }), await get("/ws/weather/v1/", { adcode: f.adcode, type: "now" })];
  if (statusOf(hoursRaw) !== 0) { f.pausedUntil = now + HOUR; console.log(`[天气] 没取到预报（状态 ${String(statusOf(hoursRaw))}），1 小时后再试`); return; }
  f.hours = rainyHours(hoursRaw as Record<string, unknown>);
  const realtime = (nowRaw as { status?: unknown; result?: { realtime?: { infos?: { weather?: unknown } }[] } })?.result?.realtime?.[0];
  f.nowWeather = statusOf(nowRaw) === 0 ? String(realtime?.infos?.weather ?? "").slice(0, 8) : "";
  f.fetchedAt = now;
  console.log(`[天气] 更新了：接下来 ${f.hours.length} 个小时有雨雪`);
}

let whyNotLogged = "";
export async function umbrellaTick(deps: UmbrellaDeps, now = Date.now()): Promise<void> {
  if (privacyOn() || process.env.PARTITA_WEATHER === "0") return;
  if (!deps.get && !process.env.TENCENT_MAP_KEY) return;
  const f = load();
  if (f.off) return;
  const today = dayOf(now);
  if (f.day !== today) Object.assign(f, { day: today, calls: 0 });
  const stays = trailSince(now - 30 * DAY);
  const hour = hourOf(now);
  if (now >= f.pausedUntil && hour >= FIRST_HOUR && hour < LAST_HOUR) {
    try { await refresh(f, deps.get ?? askTencent, stays, deps.pc?.(now) ?? null, now); }
    catch (e) { f.pausedUntil = now + HOUR; console.log(`[天气] 这回没取到，1 小时后再试：${e instanceof Error ? e.name : "出错"}`); }
    save();
  }
  if (f.said === today || !f.fetchedAt || now - f.fetchedAt > 2 * REFRESH_MS) return;
  const plans = deps.plans(now);
  const text = umbrellaLine({ stays, plans, hours: f.hours, nowWeather: f.nowWeather, now });
  const sent = !!text && deps.notify(text);
  if (!sent && whyNotLogged !== today && (RAINY.test(f.nowWeather) || firstRain(f.hours, now, now + OUT_LONG_MS))) {
    whyNotLogged = today;
    const home = stillHome(stays, now), leave = usualLeave(stays, now), m = minuteOf(now);
    const why = text ? "想说了，但桌宠窗口和手机都没送到"
      : plans.length ? `有要动身的安排「${plans[0].what}」，那段时间没雨`
      : home === false ? "手机定位说他已经不在家了（当成伞够不着）"
      : leave !== null && home === true ? `摸到他平时 ${Math.floor(leave / 60)}:${String(leave % 60).padStart(2, "0")} 出门，现在不在出门前那 25 分钟里`
      : m < MORNING_FROM_MIN || m >= MORNING_TO_MIN ? "不在早上 7:30~11:00 那段（早晚的雨交给小结说）" : "（说不清）";
    console.log(`[天气] 接下来有雨，这会儿没提醒带伞：${why}`);
  }
  if (!sent) return;
  f.said = today;
  save();
  console.log(`[天气] 提醒带伞了`);
}

export function planWindow(what: string, dueMs: number): UmbrellaPlan {
  return { what, fromMs: dueMs - HOUR, toMs: dueMs + PLAN_AFTER_MS };
}

const SAY_STOP = /(?:别|不用|不要|甭|不必)(?:再)?(?:提醒)?(?:我)?(?:带伞|提醒.{0,4}(?:带伞|下雨))(?!吗|么|\?|？)/;
const SAY_ON = /(?:还是|继续|重新|又要)[^，。]{0,4}提醒[^，。]{0,4}(?:带伞|下雨)/;
const SAY_ASK = /(?:下雨|带伞|有雨|下雪|天气)[^，。]{0,6}(?:吗|么|没|怎么样|如何|\?|？)|要不要带伞|(?:会|要)下雨/;
export function umbrellaSayLine(text: string, now = Date.now()): string {
  const f = load();
  if (SAY_STOP.test(text)) { f.off = true; save(); return "（系统：已经不再提醒带伞了，告诉他一声就行。）"; }
  if (SAY_ON.test(text)) { f.off = false; save(); return "（系统：又开始提醒带伞了，告诉他一声就行。）"; }
  if (!SAY_ASK.test(text) || privacyOn()) return "";
  if (!f.fetchedAt || now - f.fetchedAt > 2 * REFRESH_MS) return "（系统：现在不知道他在哪一带，也没有他那儿的预报。搜到的天气不知道是哪儿的，除非他说了地方，否则别报具体的雨，照实说不确定、问他在哪个城市。）";
  const rain = rainWords(f.nowWeather, firstRain(f.hours, now, now + 12 * HOUR), now);
  const age = Math.round((now - f.fetchedAt) / MIN);
  const by = f.from === "pc" ? "按电脑定位，只知道大概哪片地方，" : "";
  return `（系统：他那一带的预报（${by}${age} 分钟前取的）：${rain || `接下来 12 小时没有雨，现在是${f.nowWeather || "没有实时数据"}`}。问今明两天以外的另查，只照这个答。）`;
}
