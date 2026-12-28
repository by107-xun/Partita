import { privacyOn } from "../privacy";
import { appDayKey, getAppOffsetMin } from "../timezone";
import { observedReady, recordObserved } from "./store";

export const AMBIENT_DEDUP_MS = 10 * 60_000;
export const WORLD_PLACE_COOLDOWN_MS = 15 * 60_000;
export const WORLD_WEATHER_TEMP_DELTA_C = 4;

const FILLER_ONLY_RE = /^(?:[嗯啊哦呃哎诶哈呵嘿噢喂好行是对了嘛呢吧呀哇哟]+|好的|好吧|可以|知道了|没事|算了|行吧|拜拜|再见|\s|[，。！？、,.!?~～…])+$/;

let lastAmbientByKey = new Map<string, number>();
let lastWeatherStamp: { key: string; tempC: number; at: number } | null = null;
let lastWorldPlace: { place: string; coarseKey: string; at: number } | null = null;

export function _resetAmbientWorldForTest(): void {
  lastAmbientByKey = new Map();
  lastWeatherStamp = null;
  lastWorldPlace = null;
}

export function cleanAmbientText(raw: string): string {
  return String(raw || "").replace(/\s+/g, " ").trim().slice(0, 160);
}

export function isMeaningfulAmbientSpeech(raw: string): boolean {
  const s = cleanAmbientText(raw);
  if (s.length < 6) return false;
  if (FILLER_ONLY_RE.test(s)) return false;
  const meaningfulChars = s.replace(/[\s，。！？、,.!?~～…\-—()（）"']/g, "");
  return meaningfulChars.length >= 5;
}

export function recordAmbientBystanderSpeech(input: {
  text: string;
  speakerLabel?: string;
  addressedToPet?: boolean;
  blocked?: boolean;
  isOwner?: boolean;
  atMs?: number;
}): boolean {
  if (privacyOn() || !observedReady()) return false;
  if (input.blocked || input.addressedToPet || input.isOwner) return false;
  const text = cleanAmbientText(input.text);
  if (!isMeaningfulAmbientSpeech(text)) return false;

  const now = input.atMs ?? Date.now();
  const speaker = String(input.speakerLabel || "旁人").trim().slice(0, 24) || "旁人";
  const dedupKey = `${speaker}|${text.toLowerCase()}`;
  const prevAt = lastAmbientByKey.get(dedupKey);
  if (prevAt !== undefined && now - prevAt < AMBIENT_DEDUP_MS) return false;

  if (lastAmbientByKey.size > 120) {
    for (const [k, t] of lastAmbientByKey) {
      if (now - t >= AMBIENT_DEDUP_MS) lastAmbientByKey.delete(k);
    }
  }
  lastAmbientByKey.set(dedupKey, now);

  const dayKey = appDayKey(now);
  const point = `${speaker}提到：${text}`;
  const ids = recordObserved({
    channel: "ambient",
    points: [point],
    sourceLabel: speaker,
    doing: "现场旁听",
    fromMs: now,
    toMs: now,
    groupId: `ambient:${dayKey}:${Math.floor(now / 60_000)}`,
    localOnly: true,
  });
  return ids.length > 0;
}

function weatherPeriodOf(ms: number): "night" | "morning" | "afternoon" | "evening" {
  const local = new Date(ms + getAppOffsetMin(ms) * 60_000);
  const h = local.getUTCHours();
  if (h < 5) return "night";
  if (h < 12) return "morning";
  if (h < 18) return "afternoon";
  return "evening";
}

export interface WorldWeatherInput {
  tempC: number;
  lowC?: number;
  highC?: number;
  rainProbPct?: number;
  code: string;
  label: string;
  tomorrowLabel?: string;
  tomorrowLowC?: number;
  tomorrowHighC?: number;
  tomorrowRainProbPct?: number;
  city?: string;
  coarseKey?: string;
  updatedAt?: number;
}

export function recordWorldWeatherObserved(snap: WorldWeatherInput, now = snap.updatedAt ?? Date.now()): boolean {
  if (privacyOn() || !observedReady()) return false;
  if (typeof snap.tempC !== "number" || !Number.isFinite(snap.tempC)) return false;

  const dayKey = appDayKey(now);
  const period = weatherPeriodOf(now);
  const locKey = snap.coarseKey || snap.city || "local";
  const stampKey = `${dayKey}:${period}:${locKey}:${snap.code}`;
  if (
    lastWeatherStamp &&
    lastWeatherStamp.key === stampKey &&
    Math.abs(snap.tempC - lastWeatherStamp.tempC) < WORLD_WEATHER_TEMP_DELTA_C
  ) {
    return false;
  }

  const cityPrefix = snap.city ? `${snap.city}` : "当地";
  const range =
    typeof snap.lowC === "number" && typeof snap.highC === "number"
      ? `（${snap.lowC}~${snap.highC}°C${typeof snap.rainProbPct === "number" && snap.rainProbPct >= 30 ? `，降水概率 ${snap.rainProbPct}%` : ""}）`
      : "";
  const tomorrow =
    snap.tomorrowLabel && typeof snap.tomorrowLowC === "number" && typeof snap.tomorrowHighC === "number"
      ? `；明日${snap.tomorrowLabel} ${snap.tomorrowLowC}~${snap.tomorrowHighC}°C`
      : "";
  const point = `${cityPrefix}天气：${snap.label} ${snap.tempC}°C${range}${tomorrow}`;

  const ids = recordObserved({
    channel: "world",
    points: [point],
    sourceLabel: snap.city ? `天气·${snap.city}` : "天气",
    doing: "世界信息·天气",
    fromMs: now,
    toMs: now,
    groupId: `world:weather:${dayKey}:${period}`,
  });
  if (ids.length > 0) {
    lastWeatherStamp = { key: stampKey, tempC: snap.tempC, at: now };
    return true;
  }
  return false;
}

export function recordWorldLocationTransition(input: {
  prevPlace?: string;
  nextPlace?: string;
  prevCoarseKey?: string;
  nextCoarseKey?: string;
  source: string;
  atMs?: number;
}): boolean {
  if (privacyOn() || !observedReady()) return false;
  const now = input.atMs ?? Date.now();
  const nextPlace = String(input.nextPlace || "").trim().slice(0, 40);
  const prevPlace = String(input.prevPlace || "").trim().slice(0, 40);
  const nextCoarse = String(input.nextCoarseKey || "").trim();
  const prevCoarse = String(input.prevCoarseKey || "").trim();

  const coarseChanged = Boolean(nextCoarse && nextCoarse !== prevCoarse);
  const placeChanged = Boolean(nextPlace.length >= 2 && nextPlace !== prevPlace);
  if (!coarseChanged && !placeChanged) return false;

  const effectivePlace = nextPlace || nextCoarse;
  if (
    lastWorldPlace &&
    lastWorldPlace.place === effectivePlace &&
    lastWorldPlace.coarseKey === nextCoarse &&
    now - lastWorldPlace.at < WORLD_PLACE_COOLDOWN_MS
  ) {
    return false;
  }

  const point = nextPlace
    ? (prevPlace && prevPlace !== nextPlace
      ? `位置变更：从「${prevPlace}」到达「${nextPlace}」`
      : `当前位置到达「${nextPlace}」`)
    : `位置跨区域移动（粗粒度区域 ${nextCoarse}）`;

  const dayKey = appDayKey(now);
  const ids = recordObserved({
    channel: "world",
    points: [point],
    sourceLabel: `位置·${input.source}`,
    doing: "世界信息·位置变更",
    fromMs: now,
    toMs: now,
    groupId: `world:place:${dayKey}:${Math.floor(now / 60_000)}`,
    localOnly: true,
  });
  if (ids.length > 0) {
    lastWorldPlace = { place: effectivePlace, coarseKey: nextCoarse, at: now };
    return true;
  }
  return false;
}
