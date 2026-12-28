import fs from "node:fs";
import type {
  ActivityTimelineSegment,
  ActivityTimelineView,
  PhoneBluetoothDevice,
  PhoneHealthActivityState,
  PhoneHealthLightEnv,
  PhoneHealthMotionHint,
  PhoneHealthSleep,
  PhoneHealthStressLevel,
  PhoneJournalEntry,
  PhoneToBrain,
} from "../../shared/protocol";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { getAppTimeZone } from "../timezone";
import { noteTrailBackfill, staysForDay, type Stay, type TrailFix } from "../whereTrail";
import { classifyLightEnv, mergeBackfillSleep, sleepSegmentsForDay } from "./health";

export interface StoredTimelineRecord extends PhoneJournalEntry {
  backfilled: boolean;
  receivedAt: number;
}

interface PersistedTimeline {
  records: StoredTimelineRecord[];
  lastSyncAt: number;
}

const KEEP_MS = 14 * 86_400_000;
const MAX_RECORDS = 3000;
const BACKFILL_AGE_MS = 3 * 60_000;
const MOTION_GAP_MS = 15 * 60_000;
const BT_GAP_MS = 20 * 60_000;
const WRIST_GAP_MS = 25 * 60_000;
const MIN_STAY_SHOW_MS = 10 * 60_000;
const MIN_SLEEP_SHOW_MS = 20 * 60_000;

let fileOverride = "";
let cache: PersistedTimeline | null = null;
let seenIds: Set<string> | null = null;
interface DayIndexCache {
  tz: string;
  lastSyncAt: number;
  len: number;
  days: string[];
  byDay: Map<string, StoredTimelineRecord[]>;
}
let dayIndexCache: DayIndexCache | null = null;
const dayFmtCache = new Map<string, Intl.DateTimeFormat>();
const hmFmtCache = new Map<string, Intl.DateTimeFormat>();
const changeListeners = new Set<() => void>();

function invalidateDayIndex(): void {
  dayIndexCache = null;
}

function getDayIndex(st: PersistedTimeline, tz: string, today: string): DayIndexCache {
  if (
    dayIndexCache
    && dayIndexCache.tz === tz
    && dayIndexCache.lastSyncAt === st.lastSyncAt
    && dayIndexCache.len === st.records.length
    && dayIndexCache.days.includes(today)
  ) {
    return dayIndexCache;
  }
  const byDay = new Map<string, StoredTimelineRecord[]>();
  const daySet = new Set<string>([today]);
  for (const r of st.records) {
    const d = dayKeyOf(r.at, tz);
    daySet.add(d);
    let arr = byDay.get(d);
    if (!arr) {
      arr = [];
      byDay.set(d, arr);
    }
    arr.push(r);
  }
  const days = [...daySet].sort((a, b) => b.localeCompare(a)).slice(0, 7);
  dayIndexCache = { tz, lastSyncAt: st.lastSyncAt, len: st.records.length, days, byDay };
  return dayIndexCache;
}

export function onTimelineChanged(fn: () => void): () => void {
  changeListeners.add(fn);
  return () => { changeListeners.delete(fn); };
}

function emitChanged(): void {
  for (const fn of changeListeners) {
    try { fn(); } catch {  }
  }
}

function storeFile(): string {
  return fileOverride || dataPath("activity-timeline.json");
}

function load(): PersistedTimeline {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(storeFile(), "utf8")) as Partial<PersistedTimeline>;
    const recs = Array.isArray(raw?.records)
      ? raw.records.filter((r) => r && typeof r.id === "string" && typeof r.kind === "string" && Number.isFinite(r.at))
      : [];
    cache = {
      records: recs.slice(-MAX_RECORDS),
      lastSyncAt: Number(raw?.lastSyncAt) || 0,
    };
  } catch {
    cache = { records: [], lastSyncAt: 0 };
  }
  seenIds = new Set(cache.records.map((r) => r.id));
  return cache;
}

function save(): void {
  if (!cache) return;
  const p = storeFile();
  try {
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache), "utf8");
    try { fs.renameSync(tmp, p); } catch { fs.copyFileSync(tmp, p); fs.rmSync(tmp, { force: true }); }
  } catch (e) {
    console.warn("[时间线] 存盘失败（不影响主流程）：", e instanceof Error ? e.message : e);
  }
}

export function resetTimelineForTest(pathOverride: string): void {
  fileOverride = pathOverride;
  cache = null;
  seenIds = null;
  invalidateDayIndex();
  lastLiveByKey.clear();
}

function dayKeyOf(ms: number, tz: string): string {
  let fmt = dayFmtCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("sv-SE", { timeZone: tz });
    dayFmtCache.set(tz, fmt);
  }
  return fmt.format(ms);
}

function hmOf(ms: number, tz: string): string {
  let fmt = hmFmtCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("zh-CN", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false });
    hmFmtCache.set(tz, fmt);
  }
  return fmt.format(ms);
}

function fmtDurCn(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min >= 60) {
    const h = Math.floor(min / 60);
    const r = min % 60;
    return r ? `${h} 小时 ${r} 分` : `${h} 小时`;
  }
  return `${min} 分钟`;
}

function cleanPlace(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[^\u4e00-\u9fa5A-Za-z0-9·\-（）() ]/g, "")
    .trim()
    .slice(0, 40);
}

function sanitizeEntry(
  raw: Partial<PhoneJournalEntry>,
  opts: { deviceKind: "phone" | "watch"; clockSkewMs: number; now: number },
): StoredTimelineRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const kind = raw.kind;
  if (kind !== "where" && kind !== "health" && kind !== "steps" && kind !== "bluetooth") return null;
  const rawAt = Number(raw.at);
  if (!Number.isFinite(rawAt) || rawAt <= 0) return null;
  const at = Math.min(rawAt - opts.clockSkewMs, opts.now);
  if (at < opts.now - KEEP_MS) return null;
  const id = typeof raw.id === "string" && raw.id.trim()
    ? raw.id.trim().slice(0, 64)
    : `${kind}-${Math.round(at)}-${opts.deviceKind}`;
  const dk: "phone" | "watch" = raw.deviceKind === "watch" || opts.deviceKind === "watch" ? "watch" : "phone";
  const rec: StoredTimelineRecord = {
    id,
    kind,
    at,
    deviceKind: dk,
    backfilled: opts.now - at > BACKFILL_AGE_MS,
    receivedAt: opts.now,
  };

  if (kind === "where") {
    const lat = Number(raw.lat), lon = Number(raw.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    rec.lat = lat;
    rec.lon = lon;
    if (typeof raw.accuracyM === "number" && Number.isFinite(raw.accuracyM)) rec.accuracyM = Math.round(raw.accuracyM);
    rec.datum = raw.datum === "gcj02" ? "gcj02" : "wgs84";
    const place = cleanPlace(raw.place);
    if (place) rec.place = place;
    if (typeof raw.speedMps === "number" && Number.isFinite(raw.speedMps) && raw.speedMps >= 0 && raw.speedMps < 100) {
      rec.speedMps = Math.round(raw.speedMps * 100) / 100;
    }
    return rec;
  }

  if (kind === "steps") {
    const delta = Math.round(Number(raw.stepsDelta));
    if (!Number.isFinite(delta) || delta <= 0 || delta > 60_000) return null;
    rec.stepsDelta = delta;
    if (typeof raw.stepsSinceMs === "number" && Number.isFinite(raw.stepsSinceMs)) {
      rec.stepsSinceMs = Math.min(raw.stepsSinceMs - opts.clockSkewMs, at);
    }
    return rec;
  }

  if (kind === "bluetooth") {
    const names = Array.isArray(raw.btNames)
      ? raw.btNames.map((x) => String(x || "").trim().slice(0, 32)).filter(Boolean).slice(0, 6)
      : [];
    const cats = Array.isArray(raw.btCategories)
      ? raw.btCategories.map((x) => String(x || "").trim().slice(0, 24)).filter(Boolean).slice(0, 6)
      : [];
    rec.btNames = names;
    rec.btCategories = cats;
    rec.audioPrivate = raw.audioPrivate === true;
    return rec;
  }

function normalizeStressLevel(v: unknown): PhoneHealthStressLevel | undefined {
  if (v === "放松" || v === "平稳" || v === "偏紧" || v === "偏高") return v;
  if (v === "relaxed") return "放松";
  if (v === "normal") return "平稳";
  if (v === "elevated") return "偏紧";
  if (v === "high") return "偏高";
  return undefined;
}

  if (typeof raw.bpm === "number" && Number.isFinite(raw.bpm) && raw.bpm >= 30 && raw.bpm <= 230) rec.bpm = Math.round(raw.bpm);
  if (typeof raw.rmssdMs === "number" && Number.isFinite(raw.rmssdMs) && raw.rmssdMs >= 3 && raw.rmssdMs <= 300) rec.rmssdMs = Math.round(raw.rmssdMs * 10) / 10;
  if (typeof raw.stressScore === "number" && Number.isFinite(raw.stressScore)) rec.stressScore = Math.round(raw.stressScore);
  const normStress = normalizeStressLevel(raw.stressLevel);
  if (normStress) rec.stressLevel = normStress;
  if (typeof raw.wristTempC === "number" && Number.isFinite(raw.wristTempC) && raw.wristTempC >= 20 && raw.wristTempC <= 45) rec.wristTempC = Math.round(raw.wristTempC * 10) / 10;
  if (typeof raw.onWrist === "boolean") rec.onWrist = raw.onWrist;
  if (typeof raw.charging === "boolean") rec.charging = raw.charging;
  if (typeof raw.activityState === "string") rec.activityState = raw.activityState as PhoneHealthActivityState;
  if (typeof raw.motionHint === "string") rec.motionHint = raw.motionHint as PhoneHealthMotionHint;
  if (typeof raw.cadenceSpm === "number" && Number.isFinite(raw.cadenceSpm) && raw.cadenceSpm > 0 && raw.cadenceSpm <= 260) rec.cadenceSpm = Math.round(raw.cadenceSpm);
  if (typeof raw.altitudeDeltaM === "number" && Number.isFinite(raw.altitudeDeltaM) && Math.abs(raw.altitudeDeltaM) <= 2000) rec.altitudeDeltaM = Math.round(raw.altitudeDeltaM * 10) / 10;
  if (typeof raw.ambientLux === "number" && Number.isFinite(raw.ambientLux) && raw.ambientLux >= 0) {
    rec.ambientLux = Math.round(raw.ambientLux);
    rec.lightEnv = raw.lightEnv ?? classifyLightEnv(raw.ambientLux) ?? undefined;
  } else if (raw.lightEnv === "dark" || raw.lightEnv === "indoor" || raw.lightEnv === "outdoor") {
    rec.lightEnv = raw.lightEnv;
  }
  if (Array.isArray(raw.sleep) && raw.sleep.length) {
    rec.sleep = raw.sleep
      .map((s) => ({
        startMs: Number(s.startMs) - opts.clockSkewMs,
        endMs: Number(s.endMs) - opts.clockSkewMs,
        ...(s.source ? { source: String(s.source).slice(0, 32) } : {}),
      }))
      .filter((s) => Number.isFinite(s.startMs) && Number.isFinite(s.endMs) && s.endMs > s.startMs && s.endMs <= opts.now + 60_000);
  }
  return rec;
}

function appendRecords(incoming: StoredTimelineRecord[], now: number): number {
  const st = load();
  if (!seenIds) seenIds = new Set(st.records.map((r) => r.id));
  let added = 0;
  for (const r of incoming) {
    if (seenIds.has(r.id)) continue;
    seenIds.add(r.id);
    st.records.push(r);
    added++;
  }
  if (!added) return 0;
  const cutoff = now - KEEP_MS;
  st.records = st.records.filter((r) => r.at >= cutoff).sort((a, b) => a.at - b.at).slice(-MAX_RECORDS);
  seenIds = new Set(st.records.map((r) => r.id));
  st.lastSyncAt = now;
  invalidateDayIndex();
  save();
  emitChanged();
  return added;
}

export function ingestJournalBatch(
  entries: readonly Partial<PhoneJournalEntry>[],
  opts: { deviceKind?: "phone" | "watch"; clockSkewMs?: number; now?: number } = {},
): { accepted: number; whereCount: number; sleepCount: number; backfilledCount: number; ignoredPrivacy?: boolean } {
  const now = opts.now ?? Date.now();
  if (privacyOn()) return { accepted: 0, whereCount: 0, sleepCount: 0, backfilledCount: 0, ignoredPrivacy: true };
  if (!Array.isArray(entries) || !entries.length) return { accepted: 0, whereCount: 0, sleepCount: 0, backfilledCount: 0 };

  const deviceKind = opts.deviceKind === "watch" ? "watch" : "phone";
  const clockSkewMs = Number.isFinite(opts.clockSkewMs) ? Number(opts.clockSkewMs) : 0;
  const clean: StoredTimelineRecord[] = [];
  for (const raw of entries.slice(0, 120)) {
    const rec = sanitizeEntry(raw, { deviceKind, clockSkewMs, now });
    if (rec) clean.push(rec);
  }
  if (!clean.length) return { accepted: 0, whereCount: 0, sleepCount: 0, backfilledCount: 0 };

  const st = load();
  if (!seenIds) seenIds = new Set(st.records.map((r) => r.id));
  const fresh = clean.filter((r) => !seenIds!.has(r.id));
  if (!fresh.length) return { accepted: 0, whereCount: 0, sleepCount: 0, backfilledCount: 0 };

  const whereFixes: TrailFix[] = [];
  const sleepSegs: PhoneHealthSleep[] = [];
  let backfilledCount = 0;

  for (const r of fresh) {
    if (r.backfilled) backfilledCount++;
    if (r.kind === "where" && typeof r.lat === "number" && typeof r.lon === "number") {
      whereFixes.push({
        lat: r.lat,
        lon: r.lon,
        atMs: r.at,
        ...(typeof r.accuracyM === "number" ? { accuracyM: r.accuracyM } : {}),
        ...(r.place ? { place: r.place } : {}),
      });
    }
    if (r.kind === "health" && r.sleep?.length) {
      sleepSegs.push(...r.sleep);
    }
  }

  const accepted = appendRecords(fresh, now);
  if (whereFixes.length) noteTrailBackfill(whereFixes, now);
  if (sleepSegs.length) mergeBackfillSleep(sleepSegs, now);

  console.log(
    `[时间线] 收到${deviceKind === "watch" ? "手表" : "手机"}补传变化批：入库 ${accepted} 条` +
    `${backfilledCount ? `（离线补传 ${backfilledCount}）` : ""}` +
    `${whereFixes.length ? ` · 定位 ${whereFixes.length}` : ""}` +
    `${sleepSegs.length ? ` · 睡眠 ${sleepSegs.length}` : ""}`,
  );
  return { accepted, whereCount: whereFixes.length, sleepCount: sleepSegs.length, backfilledCount };
}

const lastLiveByKey = new Map<string, { at: number; sig: string; bpm?: number; stepsAcc?: number }>();

export function recordLiveWhere(
  m: Pick<Extract<PhoneToBrain, { type: "where" }>, "lat" | "lon" | "accuracyM" | "datum" | "atMs" | "place" | "speedMps">,
  now = Date.now(),
): void {
  if (privacyOn()) return;
  const at = Number.isFinite(m.atMs) ? Math.min(Number(m.atMs), now) : now;
  const place = cleanPlace(m.place);
  const sig = `${place}|${Math.round(m.lat * 200)}:${Math.round(m.lon * 200)}`;
  const prev = lastLiveByKey.get("where");
  if (prev && prev.sig === sig && at - prev.at < 15 * 60_000 && !(typeof m.speedMps === "number" && m.speedMps >= 3.2)) return;
  lastLiveByKey.set("where", { at, sig });
  const rec = sanitizeEntry(
    {
      id: `live-where-${Math.round(at)}`,
      kind: "where",
      at,
      deviceKind: "phone",
      lat: m.lat,
      lon: m.lon,
      accuracyM: m.accuracyM,
      datum: m.datum,
      place,
      speedMps: m.speedMps,
    },
    { deviceKind: "phone", clockSkewMs: 0, now },
  );
  if (rec) {
    rec.backfilled = false;
    appendRecords([rec], now);
  }
}

export function recordLiveHealth(
  m: Extract<PhoneToBrain, { type: "health" }>,
  deviceKind: "phone" | "watch" = "watch",
  now = Date.now(),
): void {
  if (privacyOn()) return;
  const at = Number.isFinite(m.at) ? Math.min(Number(m.at), now) : now;
  const bpm = typeof m.heartRate?.bpm === "number" ? Math.round(m.heartRate.bpm) : undefined;
  const lightEnv = classifyLightEnv(m.ambientLux) ?? undefined;
  const sig = [
    m.motionHint ?? "",
    m.activityState ?? "",
    m.onWrist ?? "",
    m.charging ?? "",
    lightEnv ?? "",
    m.hrv ? "hrv" : "",
    m.sleep?.length ? `sleep:${m.sleep.length}` : "",
    typeof m.altitudeDeltaM === "number" && Math.abs(m.altitudeDeltaM) >= 5 ? "climb" : "",
  ].join("|");
  const key = `health:${deviceKind}`;
  const prev = lastLiveByKey.get(key);
  const hrDelta = bpm !== undefined && prev?.bpm !== undefined ? Math.abs(bpm - prev.bpm) >= 12 : bpm !== undefined && prev?.bpm === undefined;
  const hasImportantChange =
    !prev ||
    prev.sig !== sig ||
    hrDelta ||
    (m.sleep && m.sleep.length > 0) ||
    at - prev.at >= 20 * 60_000;
  if (!hasImportantChange) return;
  lastLiveByKey.set(key, { at, sig, bpm: bpm ?? prev?.bpm });

  const rec = sanitizeEntry(
    {
      id: `live-health-${deviceKind}-${Math.round(at)}`,
      kind: "health",
      at,
      deviceKind,
      bpm,
      rmssdMs: m.hrv?.rmssdMs,
      wristTempC: m.wristTempC,
      onWrist: typeof m.onWrist === "boolean" ? m.onWrist : undefined,
      charging: typeof m.charging === "boolean" ? m.charging : undefined,
      activityState: m.activityState,
      motionHint: m.motionHint,
      cadenceSpm: m.cadenceSpm,
      altitudeDeltaM: m.altitudeDeltaM,
      ambientLux: m.ambientLux,
      lightEnv,
      sleep: m.sleep,
    },
    { deviceKind, clockSkewMs: 0, now },
  );
  if (rec) {
    rec.backfilled = false;
    appendRecords([rec], now);
  }
}

export function recordLiveBluetooth(
  connected: readonly PhoneBluetoothDevice[],
  audioPrivate: boolean,
  atMs: number,
  now = Date.now(),
): void {
  if (privacyOn()) return;
  const at = Number.isFinite(atMs) ? Math.min(atMs, now) : now;
  const names = connected.map((d) => d.label).filter(Boolean).slice(0, 6);
  const cats = connected.map((d) => d.kind).filter(Boolean).slice(0, 6);
  const sig = `${cats.slice().sort().join(",")}|${names.slice().sort().join(",")}|${audioPrivate}`;
  const prev = lastLiveByKey.get("bluetooth");
  if (prev && prev.sig === sig) return;
  lastLiveByKey.set("bluetooth", { at, sig });
  const rec = sanitizeEntry(
    {
      id: `live-bt-${Math.round(at)}`,
      kind: "bluetooth",
      at,
      deviceKind: "phone",
      btNames: names,
      btCategories: cats,
      audioPrivate,
    },
    { deviceKind: "phone", clockSkewMs: 0, now },
  );
  if (rec) {
    rec.backfilled = false;
    appendRecords([rec], now);
  }
}

export function recordLiveSteps(
  delta: number,
  sinceMs: number,
  atMs: number,
  deviceKind: "phone" | "watch" = "phone",
  now = Date.now(),
): void {
  if (privacyOn() || !(delta > 0)) return;
  const at = Number.isFinite(atMs) ? Math.min(atMs, now) : now;
  const key = `steps:${deviceKind}`;
  const prev = lastLiveByKey.get(key);
  const acc = (prev?.stepsAcc ?? 0) + delta;
  if (prev && acc < 150 && at - prev.at < 15 * 60_000) {
    lastLiveByKey.set(key, { ...prev, stepsAcc: acc });
    return;
  }
  lastLiveByKey.set(key, { at, sig: "", stepsAcc: 0 });
  const rec = sanitizeEntry(
    {
      id: `live-steps-${deviceKind}-${Math.round(at)}`,
      kind: "steps",
      at,
      deviceKind,
      stepsDelta: acc,
      stepsSinceMs: sinceMs,
    },
    { deviceKind, clockSkewMs: 0, now },
  );
  if (rec) {
    rec.backfilled = false;
    appendRecords([rec], now);
  }
}

const MOTION_TITLES: Record<string, string> = {
  riding: "乘车出行",
  cycling_like: "骑行",
  running: "跑步",
  climbing: "爬楼/上下坡",
  walking: "走路",
  active: "活动中",
};

function mergeSource(a: "phone" | "watch" | "both", b: "phone" | "watch"): "phone" | "watch" | "both" {
  return a === b ? a : "both";
}

function coarsePlace(place: string): string {
  return place.replace(/\d+(?:号|弄|栋|幢|楼)?$/, "").trim();
}

export function buildTimelineSegments(input: {
  records: readonly StoredTimelineRecord[];
  stays: readonly Stay[];
  sleepSegs: readonly PhoneHealthSleep[];
  dayKey: string;
  tz: string;
  now: number;
}): ActivityTimelineSegment[] {
  const { records, stays, sleepSegs, dayKey, tz, now } = input;
  const dayRecs = records
    .filter((r) => dayKeyOf(r.at, tz) === dayKey)
    .slice()
    .sort((a, b) => a.at - b.at);
  const out: ActivityTimelineSegment[] = [];

  const allSleep: { startMs: number; endMs: number; backfilled: boolean; source: "phone" | "watch" | "both" }[] = [];
  for (const s of sleepSegs) {
    if (s.endMs - s.startMs < MIN_SLEEP_SHOW_MS) continue;
    allSleep.push({
      startMs: s.startMs,
      endMs: s.endMs,
      backfilled: false,
      source: s.source && /watch/i.test(s.source) ? "watch" : "phone",
    });
  }
  for (const r of dayRecs) {
    if (r.kind !== "health" || !r.sleep?.length) continue;
    for (const s of r.sleep) {
      if (s.endMs - s.startMs < MIN_SLEEP_SHOW_MS) continue;
      const dup = allSleep.find((x) => Math.abs(x.startMs - s.startMs) < 15 * 60_000 && Math.abs(x.endMs - s.endMs) < 15 * 60_000);
      if (dup) {
        if (r.backfilled) dup.backfilled = true;
      } else {
        allSleep.push({ startMs: s.startMs, endMs: s.endMs, backfilled: r.backfilled, source: r.deviceKind ?? "watch" });
      }
    }
  }
  for (const s of allSleep) {
    out.push({
      id: `sleep-${s.startMs}`,
      day: dayKey,
      fromMs: s.startMs,
      toMs: s.endMs,
      kind: "sleep",
      title: "睡眠",
      detail: `睡了 ${fmtDurCn(s.endMs - s.startMs)}`,
      source: s.source,
      ...(s.backfilled ? { backfilled: true } : {}),
    });
  }

  for (const s of stays) {
    const toMs = s.left ?? Math.min(now, Math.max(s.last, s.from));
    const durMs = Math.max(0, toMs - s.from);
    if (s.left && durMs < MIN_STAY_SHOW_MS) continue;
    const placeName = s.poi ? `${s.poi}一带` : s.place ? coarsePlace(s.place) : "某处（未解析地名）";
    const overlap = dayRecs.filter((r) => r.at >= s.from - 5 * 60_000 && r.at <= toMs + 5 * 60_000);
    const hrs = overlap.map((r) => r.bpm).filter((x): x is number => typeof x === "number");
    const backfilled = overlap.some((r) => r.kind === "where" && r.backfilled);
    const details: string[] = [];
    if (durMs >= 60_000) details.push(s.left ? `停留约 ${fmtDurCn(durMs)}` : `已停留约 ${fmtDurCn(durMs)}`);
    if (hrs.length) {
      const avg = Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length);
      details.push(`均心率 ${avg}`);
    }
    const btHit = overlap.find((r) => r.kind === "bluetooth" && r.btCategories?.includes("headphones"));
    if (btHit) details.push("期间连过耳机");
    out.push({
      id: `stay-${s.from}`,
      day: dayKey,
      fromMs: s.from,
      toMs,
      kind: "stay",
      title: `停留 · ${placeName}`,
      detail: details.join(" · ") || "位置记录",
      source: hrs.length ? "both" : "phone",
      ...(backfilled ? { backfilled: true } : {}),
      metrics: {
        place: placeName,
        ...(hrs.length ? { avgBpm: Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length), maxBpm: Math.max(...hrs) } : {}),
      },
    });
  }

  type MotionCluster = {
    fromMs: number;
    toMs: number;
    modes: Map<string, number>;
    hrs: number[];
    speeds: number[];
    steps: number;
    altDelta: number;
    source: "phone" | "watch" | "both";
    backfilled: boolean;
  };
  const motionClusters: MotionCluster[] = [];
  let curMotion: MotionCluster | null = null;

  const classifyPointMotion = (r: StoredTimelineRecord): string | null => {
    if (r.kind === "where" && typeof r.speedMps === "number") {
      if (r.speedMps >= 10) return "riding";
      if (r.speedMps >= 3.2) return "cycling_like";
      if (r.speedMps >= 1.2) return "walking";
      return null;
    }
    if (r.kind === "health") {
      if (r.motionHint && r.motionHint !== "still" && r.motionHint !== "light") return r.motionHint;
      if (r.activityState === "active") return "active";
      return null;
    }
    if (r.kind === "steps" && (r.stepsDelta ?? 0) >= 180) return "walking";
    return null;
  };

  for (const r of dayRecs) {
    const mode = classifyPointMotion(r);
    if (!mode) {
      if (r.kind === "health" && (r.motionHint === "still" || r.activityState === "still" || r.charging === true || r.onWrist === false)) {
        if (curMotion) {
          if (r.at - curMotion.toMs <= MOTION_GAP_MS) curMotion.toMs = Math.max(curMotion.toMs, r.at);
          motionClusters.push(curMotion);
          curMotion = null;
        }
      }
      continue;
    }

    const dk: "phone" | "watch" = r.deviceKind ?? "watch";
    if (!curMotion || r.at - curMotion.toMs > MOTION_GAP_MS) {
      if (curMotion) motionClusters.push(curMotion);
      curMotion = {
        fromMs: r.stepsSinceMs && r.stepsSinceMs < r.at ? Math.max(r.at - 20 * 60_000, r.stepsSinceMs) : r.at,
        toMs: r.at,
        modes: new Map([[mode, 1]]),
        hrs: typeof r.bpm === "number" ? [r.bpm] : [],
        speeds: typeof r.speedMps === "number" && r.speedMps >= 1 ? [r.speedMps] : [],
        steps: r.kind === "steps" ? (r.stepsDelta ?? 0) : 0,
        altDelta: typeof r.altitudeDeltaM === "number" ? r.altitudeDeltaM : 0,
        source: dk,
        backfilled: r.backfilled,
      };
    } else {
      curMotion.toMs = Math.max(curMotion.toMs, r.at);
      curMotion.modes.set(mode, (curMotion.modes.get(mode) ?? 0) + 1);
      if (typeof r.bpm === "number") curMotion.hrs.push(r.bpm);
      if (typeof r.speedMps === "number" && r.speedMps >= 1) curMotion.speeds.push(r.speedMps);
      if (r.kind === "steps") curMotion.steps += r.stepsDelta ?? 0;
      if (typeof r.altitudeDeltaM === "number" && Math.abs(r.altitudeDeltaM) > Math.abs(curMotion.altDelta)) {
        curMotion.altDelta = r.altitudeDeltaM;
      }
      curMotion.source = mergeSource(curMotion.source, dk);
      if (r.backfilled) curMotion.backfilled = true;
    }
  }
  if (curMotion) motionClusters.push(curMotion);

  const motionIntervals: { fromMs: number; toMs: number }[] = [];
  for (const c of motionClusters) {
    for (const r of dayRecs) {
      if (r.at < c.fromMs - 60_000 || r.at > c.toMs + 60_000) continue;
      if (r.kind === "health" && typeof r.bpm === "number" && !c.hrs.includes(r.bpm)) c.hrs.push(r.bpm);
      if (r.kind === "steps" && c.steps === 0) c.steps += r.stepsDelta ?? 0;
    }
    const priority = ["riding", "running", "cycling_like", "climbing", "walking", "active"];
    const topMode = [...c.modes.entries()].sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return priority.indexOf(a[0]) - priority.indexOf(b[0]);
    })[0]?.[0] ?? "active";
    const durMs = Math.max(60_000, c.toMs - c.fromMs);
    const details: string[] = [];
    if (c.toMs - c.fromMs >= 2 * 60_000) details.push(`约 ${fmtDurCn(durMs)}`);
    const avgBpm = c.hrs.length ? Math.round(c.hrs.reduce((a, b) => a + b, 0) / c.hrs.length) : undefined;
    const maxBpm = c.hrs.length ? Math.max(...c.hrs) : undefined;
    if (avgBpm !== undefined) {
      details.push(maxBpm && maxBpm - avgBpm >= 8 ? `均心率 ${avgBpm}（峰 ${maxBpm}）` : `心率 ${avgBpm}`);
    }
    if (c.steps >= 100) details.push(`约 ${c.steps} 步`);
    const avgSpeedKmh = c.speeds.length
      ? Math.round((c.speeds.reduce((a, b) => a + b, 0) / c.speeds.length) * 3.6 * 10) / 10
      : undefined;
    if (avgSpeedKmh && avgSpeedKmh >= 4) details.push(`均速 ${avgSpeedKmh} km/h`);
    if (Math.abs(c.altDelta) >= 5) details.push(`海拔 ${c.altDelta > 0 ? "+" : ""}${Math.round(c.altDelta)}m`);

    motionIntervals.push({ fromMs: c.fromMs, toMs: c.toMs });
    out.push({
      id: `motion-${c.fromMs}`,
      day: dayKey,
      fromMs: c.fromMs,
      toMs: c.toMs,
      kind: "motion",
      title: MOTION_TITLES[topMode] ?? "活动中",
      detail: details.join(" · ") || "检测到活动",
      source: c.source,
      ...(c.backfilled ? { backfilled: true } : {}),
      metrics: {
        ...(avgBpm !== undefined ? { avgBpm, maxBpm } : {}),
        ...(c.steps >= 100 ? { steps: c.steps } : {}),
        ...(avgSpeedKmh ? { speedKmh: avgSpeedKmh } : {}),
        ...(Math.abs(c.altDelta) >= 5 ? { altitudeDeltaM: Math.round(c.altDelta) } : {}),
        ...(topMode !== "riding" ? { motionHint: topMode as PhoneHealthMotionHint } : {}),
      },
    });
  }

  const inMotion = (at: number) => motionIntervals.some((m) => at >= m.fromMs - 2 * 60_000 && at <= m.toMs + 2 * 60_000);
  let lastHrPeakAt = 0;
  for (const r of dayRecs) {
    if (r.kind !== "health" || inMotion(r.at)) continue;
    const isHighHr = typeof r.bpm === "number" && r.bpm >= 115;
    const isHighStress = r.stressLevel === "偏高";
    if (!isHighHr && !isHighStress) continue;
    if (r.at - lastHrPeakAt < 20 * 60_000) continue;
    lastHrPeakAt = r.at;
    const parts: string[] = [];
    if (typeof r.bpm === "number") parts.push(`心率 ${r.bpm} bpm`);
    if (isHighStress) parts.push(r.stressScore ? `压力偏高 (${r.stressScore})` : "压力偏高");
    out.push({
      id: `hr-${r.at}`,
      day: dayKey,
      fromMs: r.at,
      toMs: r.at,
      kind: "hr_peak",
      title: isHighHr ? "心率偏高" : "压力偏高",
      detail: parts.join(" · "),
      source: r.deviceKind ?? "watch",
      ...(r.backfilled ? { backfilled: true } : {}),
      metrics: { ...(typeof r.bpm === "number" ? { maxBpm: r.bpm } : {}) },
    });
  }

  let btCur: { fromMs: number; toMs: number; kind: "car" | "headphones"; label: string; backfilled: boolean } | null = null;
  for (const r of dayRecs) {
    if (r.kind !== "bluetooth") continue;
    const isCar = Boolean(r.btCategories?.some((c) => c === "car" || c === "car_audio"));
    const isHead = !isCar && (Boolean(r.btCategories?.some((c) => c === "audio_headset" || c === "headphones")) || r.audioPrivate === true);
    const kind = isCar ? "car" : isHead ? "headphones" : null;
    if (!kind) {
      if (btCur) {
        btCur.toMs = Math.max(btCur.toMs, r.at);
        out.push({
          id: `bt-${btCur.fromMs}`,
          day: dayKey,
          fromMs: btCur.fromMs,
          toMs: btCur.toMs,
          kind: "bluetooth",
          title: btCur.kind === "car" ? "连接车机" : "佩戴耳机",
          detail: `${btCur.label}${btCur.toMs - btCur.fromMs >= 2 * 60_000 ? ` · 约 ${fmtDurCn(btCur.toMs - btCur.fromMs)}` : ""}`,
          source: "phone",
          ...(btCur.backfilled ? { backfilled: true } : {}),
        });
        btCur = null;
      }
      continue;
    }
    const label = r.btNames?.[0] || (kind === "car" ? "车载蓝牙" : "蓝牙耳机");
    if (!btCur || btCur.kind !== kind || r.at - btCur.toMs > BT_GAP_MS) {
      if (btCur) {
        out.push({
          id: `bt-${btCur.fromMs}`,
          day: dayKey,
          fromMs: btCur.fromMs,
          toMs: btCur.toMs,
          kind: "bluetooth",
          title: btCur.kind === "car" ? "连接车机" : "佩戴耳机",
          detail: `${btCur.label}${btCur.toMs - btCur.fromMs >= 2 * 60_000 ? ` · 约 ${fmtDurCn(btCur.toMs - btCur.fromMs)}` : ""}`,
          source: "phone",
          ...(btCur.backfilled ? { backfilled: true } : {}),
        });
      }
      btCur = { fromMs: r.at, toMs: r.at, kind, label, backfilled: r.backfilled };
    } else {
      btCur.toMs = r.at;
      if (r.backfilled) btCur.backfilled = true;
    }
  }
  if (btCur) {
    out.push({
      id: `bt-${btCur.fromMs}`,
      day: dayKey,
      fromMs: btCur.fromMs,
      toMs: btCur.toMs,
      kind: "bluetooth",
      title: btCur.kind === "car" ? "连接车机" : "佩戴耳机",
      detail: `${btCur.label}${btCur.toMs - btCur.fromMs >= 2 * 60_000 ? ` · 约 ${fmtDurCn(btCur.toMs - btCur.fromMs)}` : ""}`,
      source: "phone",
      ...(btCur.backfilled ? { backfilled: true } : {}),
    });
  }

  let wristCur: { fromMs: number; toMs: number; state: "charging" | "off_wrist"; backfilled: boolean } | null = null;
  for (const r of dayRecs) {
    if (r.kind !== "health") continue;
    const state = r.charging === true ? "charging" : r.onWrist === false ? "off_wrist" : null;
    if (!state) {
      if (wristCur) {
        wristCur.toMs = Math.max(wristCur.toMs, r.at);
        if (wristCur.toMs - wristCur.fromMs >= 10 * 60_000) {
          out.push({
            id: `wrist-${wristCur.fromMs}`,
            day: dayKey,
            fromMs: wristCur.fromMs,
            toMs: wristCur.toMs,
            kind: "wrist",
            title: wristCur.state === "charging" ? "手表充电" : "摘下手表",
            detail: `约 ${fmtDurCn(wristCur.toMs - wristCur.fromMs)}`,
            source: "watch",
            ...(wristCur.backfilled ? { backfilled: true } : {}),
          });
        }
        wristCur = null;
      }
      continue;
    }
    if (!wristCur || wristCur.state !== state || r.at - wristCur.toMs > WRIST_GAP_MS) {
      wristCur = { fromMs: r.at, toMs: r.at, state, backfilled: r.backfilled };
    } else {
      wristCur.toMs = r.at;
      if (r.backfilled) wristCur.backfilled = true;
    }
  }
  if (wristCur && wristCur.toMs - wristCur.fromMs >= 10 * 60_000) {
    out.push({
      id: `wrist-${wristCur.fromMs}`,
      day: dayKey,
      fromMs: wristCur.fromMs,
      toMs: wristCur.toMs,
      kind: "wrist",
      title: wristCur.state === "charging" ? "手表充电" : "摘下手表",
      detail: `约 ${fmtDurCn(wristCur.toMs - wristCur.fromMs)}`,
      source: "watch",
      ...(wristCur.backfilled ? { backfilled: true } : {}),
    });
  }

  return out.sort((a, b) => a.fromMs - b.fromMs);
}

export function activityTimelineView(day?: string, now = Date.now()): ActivityTimelineView {
  const tz = getAppTimeZone();
  const today = dayKeyOf(now, tz);
  const targetDay = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : today;
  if (privacyOn()) {
    return { day: targetDay, days: [today], segments: [], rawCount: 0, backfilledCount: 0, lastSyncAt: 0, privacyOn: true };
  }
  const st = load();
  const idx = getDayIndex(st, tz, today);
  const days = idx.days;
  const dayRecs = idx.byDay.get(targetDay) ?? [];
  const stays = staysForDay(targetDay, now);
  const sleepSegs = sleepSegmentsForDay(targetDay, tz);
  const segments = buildTimelineSegments({ records: dayRecs, stays, sleepSegs, dayKey: targetDay, tz, now });

  return {
    day: targetDay,
    days,
    segments,
    rawCount: dayRecs.length,
    backfilledCount: dayRecs.filter((r) => r.backfilled).length,
    lastSyncAt: st.lastSyncAt,
    privacyOn: false,
  };
}

export function clearActivityTimeline(day?: string, now = Date.now()): ActivityTimelineView {
  const st = load();
  const tz = getAppTimeZone();
  if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) {
    st.records = st.records.filter((r) => dayKeyOf(r.at, tz) !== day);
  } else {
    st.records = [];
  }
  seenIds = new Set(st.records.map((r) => r.id));
  invalidateDayIndex();
  save();
  emitChanged();
  return activityTimelineView(day, now);
}

const TIMELINE_ASK_RE = /(?:今天|昨天|刚才|白天|上午|下午|晚上|出门|关机|离线|这阵子).{0,8}(?:干了啥|做了什么|忙了啥|去过哪|去了哪|行程|轨迹|时间线|运动|活动|复盘|总结|回顾)|活动时间线|(?:我今天|今天我)(?:都在|干嘛|咋样)/;
const TIMELINE_SOFT_RE = /好累|累死|精疲力尽|腿酸|脚酸|刚回来|刚到家|跑完|骑完|练完|逛完|走了一天|折腾了一天|忙了一天|运动完/;

export function timelineContextLine(now = Date.now(), userText = ""): string {
  if (privacyOn()) return "";
  const askExplicit = TIMELINE_ASK_RE.test(userText);
  const askSoft = TIMELINE_SOFT_RE.test(userText);
  if (!askExplicit && !askSoft) return "";

  const tz = getAppTimeZone();
  const targetDay = /昨天/.test(userText) ? dayKeyOf(now - 86_400_000, tz) : dayKeyOf(now, tz);
  const view = activityTimelineView(targetDay, now);
  if (!view.segments.length) return "";
  const meaningful = view.segments.filter((s) => s.kind === "stay" || s.kind === "motion" || s.kind === "sleep" || s.kind === "hr_peak");
  if (!meaningful.length) return "";

  const items = meaningful.slice(-6).map((s) => {
    const t0 = hmOf(s.fromMs, tz);
    const t1 = s.toMs - s.fromMs >= 2 * 60_000 ? `–${hmOf(s.toMs, tz)}` : "";
    const tag = s.backfilled ? "(离线补传)" : "";
    return `${t0}${t1} ${s.title}${s.detail ? `（${s.detail}）` : ""}${tag}`;
  });
  const prefix = targetDay === dayKeyOf(now, tz) ? "今日" : "昨日";
  return `${prefix}设备活动时间线：${items.join("；")}`.slice(0, 280);
}

export function activityContextForRange(fromMs: number, toMs: number, now = Date.now()): string {
  if (privacyOn() || !(toMs >= fromMs)) return "";
  const tz = getAppTimeZone();
  const view = activityTimelineView(dayKeyOf(fromMs, tz), now);
  const hits = view.segments.filter((s) => s.toMs >= fromMs - 5 * 60_000 && s.fromMs <= toMs + 5 * 60_000);
  if (!hits.length) return "";
  return hits
    .filter((s) => s.kind === "stay" || s.kind === "motion" || s.kind === "bluetooth")
    .slice(0, 3)
    .map((s) => s.title)
    .join(" · ");
}
