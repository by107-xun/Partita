import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";

export type HabitPolarity = "on" | "off" | "up" | "down" | "max" | "min" | "reset" | "mute" | "unmute" | "query" | "none";

export interface RouteHabitEntry {
  id: string;
  normText: string;
  rawSample: string;
  domainId: string;
  polarity: HabitPolarity;
  paramHint?: string;
  hits: number;
  rejected: number;
  createdAt: number;
  lastUsedAt: number;
  vecB64?: string;
}

export interface HabitMatchResult {
  entry: RouteHabitEntry;
  score: number;
  via: "exact" | "semantic";
}

export const CACHEABLE_HABIT_DOMAINS: ReadonlySet<string> = new Set([
  "pc.volume",
  "pc.brightness",
  "pc.media",
  "pc.window",
  "avatar.dock",
  "avatar.visible",
  "avatar.scale",
  "avatar.perch",
  "avatar.position",
  "pet.activity",
  "pet.mute",
  "pet.console",
]);

const DEFAULT_STORE_FILE = dataPath("route-habits.json");
const MAX_HABITS = 200;
const SEMANTIC_HABIT_THRESHOLD = 0.935;

let storeFilePath = DEFAULT_STORE_FILE;
let loaded = false;
let entries: RouteHabitEntry[] = [];
const vecCache = new Map<string, Float32Array>();

export function normalizeHabitText(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[\s，。！？、：；,.!?~～“”"'（）()【】\[\]]+/g, "")
    .replace(/(?:呀|啊|哦|啦|嘛|呗|呐|吧|哈)+$/g, "");
}

function encodeVecB64(v: Float32Array): string {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64");
}

function decodeVecB64(b64: string): Float32Array | null {
  try {
    const buf = Buffer.from(b64, "base64");
    if (buf.byteLength % 4 !== 0 || buf.byteLength < 64) return null;
    const dim = buf.byteLength / 4;
    const out = new Float32Array(dim);
    for (let i = 0; i < dim; i++) out[i] = buf.readFloatLE(i * 4);
    return out;
  } catch {
    return null;
  }
}

function dot(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function ensureLoaded(): void {
  if (loaded) return;
  loaded = true;
  entries = [];
  vecCache.clear();
  try {
    if (!fs.existsSync(storeFilePath)) return;
    const raw = fs.readFileSync(storeFilePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const e = item as RouteHabitEntry;
      if (typeof e.id !== "string" || typeof e.normText !== "string" || typeof e.domainId !== "string") continue;
      if (!CACHEABLE_HABIT_DOMAINS.has(e.domainId)) continue;
      entries.push(e);
      if (e.vecB64) {
        const v = decodeVecB64(e.vecB64);
        if (v) vecCache.set(e.id, v);
      }
    }
  } catch {
    entries = [];
  }
}

function persist(): void {
  try {
    const dir = path.dirname(storeFilePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${storeFilePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(entries.slice(0, MAX_HABITS), null, 2), "utf8");
    fs.renameSync(tmp, storeFilePath);
  } catch {  }
}

export function setHabitCachePathForTest(filePath: string | null): void {
  storeFilePath = filePath || DEFAULT_STORE_FILE;
  loaded = false;
  entries = [];
  vecCache.clear();
}

export function listRouteHabits(): readonly RouteHabitEntry[] {
  ensureLoaded();
  return entries;
}

function isTrustworthy(e: RouteHabitEntry): boolean {
  if (e.rejected === 0) return e.hits >= 1;
  return e.hits >= e.rejected * 4;
}

export function matchRouteHabit(rawText: string, qvec?: Float32Array | null): HabitMatchResult | null {
  ensureLoaded();
  const norm = normalizeHabitText(rawText);
  if (norm.length < 2 || norm.length > 26 || !entries.length) return null;

  const exact = entries.find((e) => e.normText === norm && isTrustworthy(e));
  if (exact) {
    return { entry: exact, score: 1.0, via: "exact" };
  }

  if (!qvec) return null;
  let best: RouteHabitEntry | null = null;
  let bestScore = 0;
  let secondScore = 0;

  for (const e of entries) {
    if (!isTrustworthy(e)) continue;
    const v = vecCache.get(e.id);
    if (!v) continue;
    const sc = dot(qvec, v);
    if (sc > bestScore) {
      if (best && (best.domainId !== e.domainId || best.polarity !== e.polarity)) {
        secondScore = bestScore;
      }
      bestScore = sc;
      best = e;
    } else if (sc > secondScore && (!best || best.domainId !== e.domainId || best.polarity !== e.polarity)) {
      secondScore = sc;
    }
  }

  if (best && bestScore >= SEMANTIC_HABIT_THRESHOLD && bestScore - secondScore >= 0.04) {
    return { entry: best, score: bestScore, via: "semantic" };
  }
  return null;
}

export function learnRouteHabit(params: {
  rawText: string;
  domainId: string;
  polarity: HabitPolarity;
  paramHint?: string;
  vec?: Float32Array | null;
  now?: number;
}): RouteHabitEntry | null {
  ensureLoaded();
  if (!CACHEABLE_HABIT_DOMAINS.has(params.domainId)) return null;
  const norm = normalizeHabitText(params.rawText);
  if (norm.length < 2 || norm.length > 26) return null;
  if (/\d/.test(norm)) return null;

  const now = params.now ?? Date.now();
  const existing = entries.find((e) => e.normText === norm);
  if (existing) {
    if (existing.domainId === params.domainId && existing.polarity === params.polarity) {
      existing.hits += 1;
      existing.lastUsedAt = now;
      if (params.paramHint !== undefined) existing.paramHint = params.paramHint;
      if (params.vec && !existing.vecB64) {
        existing.vecB64 = encodeVecB64(params.vec);
        vecCache.set(existing.id, params.vec);
      }
      persist();
      return existing;
    }
    existing.domainId = params.domainId;
    existing.polarity = params.polarity;
    existing.paramHint = params.paramHint;
    existing.hits = 1;
    existing.rejected = 0;
    existing.lastUsedAt = now;
    if (params.vec) {
      existing.vecB64 = encodeVecB64(params.vec);
      vecCache.set(existing.id, params.vec);
    }
    persist();
    return existing;
  }

  const id = `hb_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const created: RouteHabitEntry = {
    id,
    normText: norm,
    rawSample: params.rawText.trim().slice(0, 40),
    domainId: params.domainId,
    polarity: params.polarity,
    ...(params.paramHint ? { paramHint: params.paramHint } : {}),
    hits: 1,
    rejected: 0,
    createdAt: now,
    lastUsedAt: now,
    ...(params.vec ? { vecB64: encodeVecB64(params.vec) } : {}),
  };
  entries.unshift(created);
  if (params.vec) vecCache.set(id, params.vec);
  if (entries.length > MAX_HABITS) {
    const removed = entries.splice(MAX_HABITS);
    for (const r of removed) vecCache.delete(r.id);
  }
  persist();
  return created;
}

export function rejectRouteHabit(habitId: string): boolean {
  ensureLoaded();
  const idx = entries.findIndex((e) => e.id === habitId);
  if (idx < 0) return false;
  const e = entries[idx];
  e.rejected += 1;
  if (!isTrustworthy(e)) {
    entries.splice(idx, 1);
    vecCache.delete(e.id);
  }
  persist();
  return true;
}
