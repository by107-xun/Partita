import { MEDIA_ACTIVITIES } from "../shared/activity";
import type { PhoneAppDay } from "../shared/protocol";
import { dataPath } from "./paths";
import { stepsContextLine } from "./phone/steps";
import { privacyOn } from "./privacy";
import { appParts, getAppTimeZone } from "./timezone";
import Database from "better-sqlite3";

const DB_PATH = process.env.SOUL_SCREENTIME_DB || dataPath("screentime.db");
const IDLE_AWAY_SEC = 5 * 60;
const IDLE_AWAY_MEDIA_SEC = 30 * 60;
const MERGE_GAP_MS = 10 * 60000;
const SWEEP_STALE_MS = 90 * 1000;
const MAX_DT_SEC = 60;
const MEDIA_CATS = new Set<string>(MEDIA_ACTIVITIES);

let db: Database.Database | null = null;
let detailTitles = false;

type Cur = {
  id: number; process: string; category: string;
  startedAt: number; lastSeen: number; activeSec: number;
  titleSecs: Record<string, number>;
};
let cur: Cur | null = null;
let lastSampleAt = 0;
let lastPersistAt = 0;
let sweepTimer: ReturnType<typeof setInterval> | null = null;

function localDay(ms: number): string {
  return new Date(ms).toLocaleDateString("sv-SE", { timeZone: getAppTimeZone() });
}
function normProc(app: string): string {
  return (app || "").trim().toLowerCase().replace(/\.exe$/i, "").slice(0, 60);
}

export function initScreenTime(): void {
  db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 3000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      process    TEXT NOT NULL,
      category   TEXT NOT NULL DEFAULT '',
      day        TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at   TEXT NOT NULL,
      active_sec INTEGER NOT NULL DEFAULT 0,
      title_secs TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_day  ON sessions(day);
    CREATE INDEX IF NOT EXISTS idx_sessions_proc ON sessions(process, ended_at);
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    -- 📱 手机各 App 一天用了多久（手机按安卓使用记录算好报上来的整天数字，同一天整份覆盖）
    CREATE TABLE IF NOT EXISTS phone_app_time (
      day        TEXT NOT NULL,
      pkg        TEXT NOT NULL,
      name       TEXT NOT NULL,
      sec        INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (day, pkg)
    );
  `);
  const row = db.prepare("SELECT v FROM kv WHERE k='detailTitles'").get() as { v: string } | undefined;
  detailTitles = row?.v === "1";
  if (!sweepTimer) {
    sweepTimer = setInterval(() => {
      if (cur && Date.now() - cur.lastSeen > SWEEP_STALE_MS) closeCurrent();
    }, 60 * 1000);
  }
  console.log(`[屏幕时间] 已就绪（详细记录标题：${detailTitles ? "开" : "关"}）`);
}

export function screenTimeDb(): Database.Database | null { return db; }

export function pruneOldScreenTime(keepDays = 365, now = Date.now()): number {
  if (!db) return 0;
  const cutoffDay = localDay(now - Math.max(30, keepDays) * 86_400_000);
  try {
    const a = db.prepare("DELETE FROM sessions WHERE day < ?").run(cutoffDay).changes;
    const b = db.prepare("DELETE FROM phone_app_time WHERE day < ?").run(cutoffDay).changes;
    return a + b;
  } catch {
    return 0;
  }
}

export function getScreenTimeDetail(): boolean { return detailTitles; }
export function setScreenTimeDetail(on: boolean): void {
  detailTitles = !!on;
  db?.prepare("INSERT INTO kv(k,v) VALUES('detailTitles',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
    .run(detailTitles ? "1" : "0");
  console.log(`[屏幕时间] 详细记录标题：${detailTitles ? "开" : "关"}`);
}

function persistCur(): void {
  if (!db || !cur) return;
  db.prepare("UPDATE sessions SET ended_at=?, active_sec=?, category=?, title_secs=? WHERE id=?")
    .run(new Date(cur.lastSeen).toISOString(), Math.round(cur.activeSec), cur.category, JSON.stringify(cur.titleSecs), cur.id);
  lastPersistAt = Date.now();
}
function closeCurrent(): void {
  if (!cur) return;
  persistCur();
  cur = null;
}

function addTitle(c: Cur, title: string, dtSec: number): void {
  if (!detailTitles || !title.trim() || dtSec <= 0) return;
  const t = title.trim().slice(0, 60);
  c.titleSecs[t] = (c.titleSecs[t] || 0) + dtSec;
  const keys = Object.keys(c.titleSecs);
  if (keys.length > 24) {
    const sorted = keys.sort((a, b) => c.titleSecs[b] - c.titleSecs[a]).slice(0, 20);
    c.titleSecs = Object.fromEntries(sorted.map((k) => [k, c.titleSecs[k]]));
  }
}

export function screenTimeIngest(app: string, title: string, category: string, idleSec: number, atMs = Date.now()): void {
  if (!db) return;
  const now = atMs;
  const proc = normProc(app);
  const idleLimit = MEDIA_CATS.has(category || cur?.category || "") ? IDLE_AWAY_MEDIA_SEC : IDLE_AWAY_SEC;
  if (!proc || idleSec > idleLimit) { closeCurrent(); lastSampleAt = now; return; }
  const dtSec = lastSampleAt ? Math.min(MAX_DT_SEC, Math.max(0, (now - lastSampleAt) / 1000)) : 0;
  lastSampleAt = now;

  if (cur && cur.process === proc) {
    cur.activeSec += dtSec;
    cur.lastSeen = now;
    if (category && !cur.category) cur.category = category;
    addTitle(cur, title, dtSec);
    if (now - lastPersistAt > 45 * 1000) persistCur();
    return;
  }
  closeCurrent();

  const prev = db.prepare("SELECT id, ended_at, active_sec, category, title_secs, started_at FROM sessions WHERE process=? ORDER BY id DESC LIMIT 1")
    .get(proc) as { id: number; ended_at: string; active_sec: number; category: string; title_secs: string; started_at: string } | undefined;
  if (prev && now - new Date(prev.ended_at).getTime() <= MERGE_GAP_MS) {
    let titleSecs: Record<string, number> = {};
    try { titleSecs = JSON.parse(prev.title_secs) || {}; } catch {  }
    cur = { id: prev.id, process: proc, category: category || prev.category, startedAt: new Date(prev.started_at).getTime(), lastSeen: now, activeSec: prev.active_sec, titleSecs };
    addTitle(cur, title, dtSec);
    return;
  }
  const startedIso = new Date(now).toISOString();
  const info = db.prepare("INSERT INTO sessions(process, category, day, started_at, ended_at, active_sec, title_secs) VALUES(?,?,?,?,?,0,'{}')")
    .run(proc, category || "", localDay(now), startedIso, startedIso);
  cur = { id: Number(info.lastInsertRowid), process: proc, category: category || "", startedAt: now, lastSeen: now, activeSec: 0, titleSecs: {} };
  addTitle(cur, title, dtSec);
}

export function cleanPhoneDay(d: unknown): PhoneAppDay | null {
  const x = d as Partial<PhoneAppDay> | null;
  if (!x || typeof x.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(x.day) || !Array.isArray(x.apps)) return null;
  const apps = x.apps
    .map((a) => ({ pkg: String(a?.pkg ?? "").slice(0, 120), name: String(a?.name ?? a?.pkg ?? "").trim().slice(0, 40), sec: Math.round(Number(a?.sec)) }))
    .filter((a) => a.pkg && a.name && Number.isFinite(a.sec) && a.sec > 0 && a.sec <= 86_400);
  return { day: x.day, apps };
}

export function savePhoneAppDay(d: unknown): void {
  const c = cleanPhoneDay(d);
  if (!db || !c) return;
  if (c.apps.length === 0 && c.day < localDay(Date.now())) return;
  const now = new Date().toISOString();
  const del = db.prepare("DELETE FROM phone_app_time WHERE day=?");
  const ins = db.prepare("INSERT INTO phone_app_time (day, pkg, name, sec, updated_at) VALUES (?, ?, ?, ?, ?)");
  db.transaction(() => { del.run(c.day); for (const a of c.apps) ins.run(c.day, a.pkg, a.name, a.sec, now); })();
  ctxCache.at = 0;
}

function phoneDaysSince(since: string): PhoneAppDay[] {
  if (!db) return [];
  const rows = db.prepare("SELECT day, pkg, name, sec FROM phone_app_time WHERE day>=? ORDER BY day ASC, sec DESC").all(since) as { day: string; pkg: string; name: string; sec: number }[];
  const by = new Map<string, PhoneAppDay>();
  for (const r of rows) {
    const d = by.get(r.day) ?? { day: r.day, apps: [] };
    d.apps.push({ pkg: r.pkg, name: r.name, sec: r.sec });
    by.set(r.day, d);
  }
  return [...by.values()];
}

export interface ScreenDayStat { day: string; items: { process: string; category: string; sec: number; sessions: number }[] }
export interface ScreenSessionRow { process: string; category: string; startedAt: string; endedAt: string; activeSec: number }

export function screenTimeOverview(days = 7): {
  detailTitles: boolean;
  days: ScreenDayStat[];
  todaySessions: ScreenSessionRow[];
  todayTitles: { process: string; title: string; sec: number }[];
  phoneDays: PhoneAppDay[];
} {
  if (!db) return { detailTitles, days: [], todaySessions: [], todayTitles: [], phoneDays: [] };
  persistCur();
  const today = localDay(Date.now());
  const since = localDay(Date.now() - (days - 1) * 86400000);
  const rows = db.prepare("SELECT process, category, day, started_at, ended_at, active_sec, title_secs FROM sessions WHERE day>=? ORDER BY id ASC")
    .all(since) as { process: string; category: string; day: string; started_at: string; ended_at: string; active_sec: number; title_secs: string }[];

  const byDay = new Map<string, Map<string, { category: string; sec: number; sessions: number }>>();
  const todaySessions: ScreenSessionRow[] = [];
  const titleAgg = new Map<string, number>();
  for (const r of rows) {
    let m = byDay.get(r.day);
    if (!m) { m = new Map(); byDay.set(r.day, m); }
    const e = m.get(r.process) || { category: r.category, sec: 0, sessions: 0 };
    e.sec += r.active_sec; e.sessions++; if (!e.category && r.category) e.category = r.category;
    m.set(r.process, e);
    if (r.day === today) {
      if (r.active_sec >= 30) todaySessions.push({ process: r.process, category: r.category, startedAt: r.started_at, endedAt: r.ended_at, activeSec: r.active_sec });
      if (detailTitles) {
        try {
          const ts = JSON.parse(r.title_secs) as Record<string, number>;
          for (const [t, s] of Object.entries(ts)) {
            const k = `${r.process}||${t}`;
            titleAgg.set(k, (titleAgg.get(k) || 0) + s);
          }
        } catch {  }
      }
    }
  }
  const dayStats: ScreenDayStat[] = [...byDay.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([day, m]) => ({
      day,
      items: [...m.entries()].map(([process, e]) => ({ process, ...e })).sort((a, b) => b.sec - a.sec),
    }));
  const todayTitles = [...titleAgg.entries()]
    .map(([k, sec]) => { const i = k.indexOf("||"); return { process: k.slice(0, i), title: k.slice(i + 2), sec: Math.round(sec) }; })
    .filter((x) => x.sec >= 60)
    .sort((a, b) => b.sec - a.sec)
    .slice(0, 40);
  return { detailTitles, days: dayStats, todaySessions: todaySessions.slice(-60), todayTitles, phoneDays: phoneDaysSince(since) };
}

export function lateNightScreenMinutes(now = Date.now()): { activeMin: number; todayTotalMin: number } {
  if (!db) return { activeMin: 0, todayTotalMin: 0 };
  persistCur();
  const today = localDay(now);
  const yesterday = localDay(now - 86_400_000);
  const rows = db.prepare(
    "SELECT day, started_at, ended_at, active_sec FROM sessions WHERE day IN (?, ?) ORDER BY id ASC",
  ).all(yesterday, today) as { day: string; started_at: string; ended_at: string; active_sec: number }[];
  const p = appParts(now);
  const windowStartMs = p.hour < 5
    ? now - ((p.hour + 1) * 60 + p.minute) * 60_000
    : now - Math.max(0, (p.hour - 23) * 60 + p.minute) * 60_000;
  let lateSec = 0;
  let todaySec = 0;
  for (const r of rows) {
    if (r.day === today) todaySec += Math.max(0, r.active_sec);
    if (p.hour >= 23 || p.hour < 5) {
      const sMs = Date.parse(r.started_at);
      const eMs = Date.parse(r.ended_at);
      if (!Number.isFinite(sMs) || !Number.isFinite(eMs) || eMs <= windowStartMs) continue;
      const span = Math.max(1, eMs - sMs);
      const overlap = Math.max(0, Math.min(eMs, now) - Math.max(sMs, windowStartMs));
      lateSec += Math.round(r.active_sec * Math.min(1, overlap / span));
    }
  }
  return { activeMin: Math.round(lateSec / 60), todayTotalMin: Math.round(todaySec / 60) };
}

let habitCache = { at: 0, hour: -1, v: null as { category: string; days: number } | null };
export function screenTimeHabitAt(now = Date.now()): { category: string; days: number } | null {
  if (!db) return null;
  const hour = appParts(now).hour;
  if (now - habitCache.at < 10 * 60_000 && habitCache.hour === hour) return habitCache.v;
  let v: { category: string; days: number } | null = null;
  try {
    const today = localDay(now);
    const rows = db.prepare("SELECT category, day, started_at, ended_at, active_sec FROM sessions WHERE category != '' AND day < ? AND day >= ?")
      .all(today, localDay(now - 7 * 86_400_000)) as { category: string; day: string; started_at: string; ended_at: string; active_sec: number }[];
    const secBy = new Map<string, number>(), daysBy = new Map<string, Set<string>>();
    for (const r of rows) {
      const sh = appParts(Date.parse(r.started_at)).hour, eh = appParts(Date.parse(r.ended_at)).hour;
      if (!(sh <= hour && eh >= hour)) continue;
      secBy.set(r.category, (secBy.get(r.category) ?? 0) + r.active_sec);
      daysBy.set(r.category, (daysBy.get(r.category) ?? new Set()).add(r.day));
    }
    const top = [...secBy].sort((a, b) => b[1] - a[1])[0];
    if (top && top[1] >= 600) v = { category: top[0], days: daysBy.get(top[0])!.size };
  } catch { v = null; }
  habitCache = { at: now, hour, v };
  return v;
}

export const RECENT_ACT_LOOKBACK_MS = 3 * 3600_000;
export const RECENT_ACT_CHAIN_MS = 12 * 3600_000;
export const RECENT_ACT_MERGE_MS = 10 * 60_000;
export const RECENT_ACT_JUST_ENDED_MS = 2 * 3600_000;
export const RECENT_ACT_NOW_MS = 2 * 60_000;
export const RECENT_ACT_MIN_SEC = 15 * 60;

export interface RecentSession { process: string; category: string; startMs: number; endMs: number; activeSec: number }
interface ActGroup { key: string; category: string; process: string; from: number; to: number; activeSec: number; procSec: Map<string, number> }

function fmtSpan(ms: number): string {
  const min = ms / 60_000;
  if (min < 60) return `${Math.max(1, Math.round(min))}分钟`;
  const h = Math.round((min / 60) * 2) / 2;
  return `${Number.isInteger(h) ? h : h.toFixed(1)}小时`;
}

export function summarizeRecentActivity(sessions: readonly RecentSession[], now: number): string {
  const recent = sessions.filter((s) => s.endMs >= now - RECENT_ACT_CHAIN_MS && s.startMs <= now).sort((a, b) => a.startMs - b.startMs);
  let groups: ActGroup[] = [];
  const open = new Map<string, ActGroup>();
  for (const s of recent) {
    const key = s.category || `proc:${s.process}`;
    const g = open.get(key);
    if (g && s.startMs - g.to <= RECENT_ACT_MERGE_MS) {
      g.to = Math.max(g.to, s.endMs);
      g.activeSec += s.activeSec;
      g.procSec.set(s.process, (g.procSec.get(s.process) ?? 0) + s.activeSec);
      continue;
    }
    const ng: ActGroup = { key, category: s.category, process: s.process, from: s.startMs, to: s.endMs, activeSec: s.activeSec, procSec: new Map([[s.process, s.activeSec]]) };
    groups.push(ng);
    open.set(key, ng);
  }
  groups = groups.filter((g) => g.to >= now - RECENT_ACT_LOOKBACK_MS);
  for (const g of groups) g.process = [...g.procSec].sort((a, b) => b[1] - a[1])[0]?.[0] ?? g.process;
  const nowG = groups.filter((g) => now - g.to <= RECENT_ACT_NOW_MS).sort((a, b) => b.to - a.to)[0];
  const nowPart = nowG?.category
    ? `此刻在${nowG.category}${nowG.activeSec >= RECENT_ACT_MIN_SEC ? `（已经连着约${fmtSpan(now - nowG.from)}）` : ""}`
    : "";
  const ended = groups
    .filter((g) => g !== nowG && now - g.to <= RECENT_ACT_JUST_ENDED_MS && g.activeSec >= RECENT_ACT_MIN_SEC)
    .sort((a, b) => b.activeSec - a.activeSec)[0];
  const what = ended ? `${ended.category || "电脑上的事"}（${ended.process}）` : "";
  const endedPart = !ended ? ""
    : now - ended.to <= RECENT_ACT_NOW_MS
      ? `刚才还在${what}，连着约${fmtSpan(ended.to - ended.from)}`
      : `约${fmtSpan(now - ended.to)}前刚结束了约${fmtSpan(ended.to - ended.from)}的${what}`;
  return [endedPart, nowPart].filter(Boolean).join("；");
}

let recentActCache = { at: 0, line: "" };
export function recentActivityContextLine(now = Date.now()): string {
  if (!db || privacyOn()) return "";
  if (Math.abs(now - recentActCache.at) < 60 * 1000) return recentActCache.line;
  persistCur();
  let line = "";
  try {
    const rows = db.prepare("SELECT process, category, started_at, ended_at, active_sec FROM sessions WHERE ended_at >= ? ORDER BY id ASC")
      .all(new Date(now - RECENT_ACT_CHAIN_MS).toISOString()) as { process: string; category: string; started_at: string; ended_at: string; active_sec: number }[];
    line = summarizeRecentActivity(rows.map((r) => ({
      process: r.process, category: r.category, startMs: Date.parse(r.started_at), endMs: Date.parse(r.ended_at), activeSec: r.active_sec,
    })), now);
  } catch { line = ""; }
  recentActCache = { at: now, line };
  return line;
}

export function _resetRecentActivityCacheForTest(): void { recentActCache = { at: 0, line: "" }; }

let ctxCache = { at: 0, line: "" };
export function screenTimeContextLine(): string {
  if (!db || privacyOn()) return "";
  const now = Date.now();
  if (now - ctxCache.at < 60 * 1000) return ctxCache.line;
  persistCur();
  const today = localDay(now);
  const label = (p: { process: string; category: string }) => p.category ? `${p.category}(${p.process})` : p.process;
  const fmtH = (sec: number) => sec >= 3600 ? `${(sec / 3600).toFixed(1)}小时` : `${Math.round(sec / 60)}分钟`;
  const todayRows = db.prepare("SELECT process, category, SUM(active_sec) sec, COUNT(*) n FROM sessions WHERE day=? GROUP BY process ORDER BY sec DESC LIMIT 2")
    .all(today) as { process: string; category: string; sec: number; n: number }[];
  const parts = todayRows.filter((r) => r.sec >= 30 * 60)
    .map((r) => `${label(r)}累计约${fmtH(r.sec)}${r.n > 1 ? `、分${r.n}段` : ""}`);
  const since = localDay(now - 4 * 86400000);
  const streaks = db.prepare(`
    SELECT process, category, COUNT(*) d FROM (
      SELECT process, MAX(category) category, day, SUM(active_sec) s FROM sessions WHERE day>=? GROUP BY process, day HAVING s>=1800
    ) GROUP BY process HAVING d>=3 ORDER BY d DESC LIMIT 2
  `).all(since) as { process: string; category: string; d: number }[];
  const streakPart = streaks.map((s) => `最近${s.d}天他每天都花不少时间在${label(s)}上`);
  const phone = phoneDaysSince(today)[0];
  const phoneSec = phone ? phone.apps.reduce((n, a) => n + a.sec, 0) : 0;
  const phonePart = phone && phoneSec >= 30 * 60
    ? [`手机今天用了约${fmtH(phoneSec)}（${phone.apps.slice(0, 2).filter((a) => a.sec >= 10 * 60).map((a) => `${a.name}约${fmtH(a.sec)}`).join("、") || "比较分散"}；手机自己记的）`]
    : [];
  const steps = stepsContextLine(now);
  const line = [...(parts.length ? [`今天到现在：${parts.join("；")}`] : []), ...phonePart, ...(steps ? [steps] : []), ...streakPart].join("。");
  ctxCache = { at: now, line };
  return line;
}
