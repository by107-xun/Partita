import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import type { PhoneHealthStressLevel } from "../../shared/protocol";
import { isLoopback } from "../access";
import { healthSummaryView } from "../devices/health";
import { callSmartHomeServiceDirect, pickMetaAmbientLightCandidate } from "../devices/smartHome";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { lateNightScreenMinutes } from "../screentime";
import { appDayKey, appParts } from "../timezone";

export type WellnessGuardrailLevel = "normal" | "soft_quiet" | "late_overload";

export interface WellnessGuardrailPrefs {
  enabled: boolean;
  quietBubblesEnabled: boolean;
  gentleBriefingEnabled: boolean;
  haWarmLightEnabled: boolean;
  warmLightStartHour: number;
  warmLightKelvin: number;
  warmLightMaxBrightnessPct: number;
}

export interface WellnessGuardrailSignals {
  now: number;
  privacyOn: boolean;
  lastSleepMin: number | null;
  stressLevel: PhoneHealthStressLevel | "low" | "normal" | "elevated" | "high" | null;
  wristTempDeltaC: number | null;
  lateNightActiveMin: number;
  todayTotalScreenMin: number;
  hour?: number;
}

export interface WellnessGuardrailAssessment {
  level: WellnessGuardrailLevel;
  reasons: string[];
  quietBubbleMode: boolean;
  gentleBriefingTone: boolean;
  warmLightEligible: boolean;
  gentleNote: string;
}

interface GuardrailStoreFile {
  version: 1;
  prefs: WellnessGuardrailPrefs;
  lastWarmLightNightKey: string;
  lastWarmLightAt: number;
}

const DEFAULT_PREFS: WellnessGuardrailPrefs = {
  enabled: true,
  quietBubblesEnabled: true,
  gentleBriefingEnabled: true,
  haWarmLightEnabled: false,
  warmLightStartHour: 23,
  warmLightKelvin: 2700,
  warmLightMaxBrightnessPct: 35,
};

let fileOverride: string | null = null;
let cache: GuardrailStoreFile | null = null;

export function _setWellnessGuardrailFileForTest(p: string | null): void {
  fileOverride = p;
  cache = null;
}

function storePath(): string {
  return fileOverride ?? dataPath("wellness-guardrail.json");
}

function loadStore(): GuardrailStoreFile {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<GuardrailStoreFile>;
    const rp = raw.prefs ?? ({} as Partial<WellnessGuardrailPrefs>);
    cache = {
      version: 1,
      prefs: {
        enabled: rp.enabled !== false,
        quietBubblesEnabled: rp.quietBubblesEnabled !== false,
        gentleBriefingEnabled: rp.gentleBriefingEnabled !== false,
        haWarmLightEnabled: rp.haWarmLightEnabled === true || process.env.PARTITA_WELLNESS_HA_WARM_LIGHT === "1",
        warmLightStartHour: Number.isFinite(rp.warmLightStartHour) ? Math.max(21, Math.min(23, Math.round(Number(rp.warmLightStartHour)))) : DEFAULT_PREFS.warmLightStartHour,
        warmLightKelvin: Number.isFinite(rp.warmLightKelvin) ? Math.max(2200, Math.min(3500, Math.round(Number(rp.warmLightKelvin)))) : DEFAULT_PREFS.warmLightKelvin,
        warmLightMaxBrightnessPct: Number.isFinite(rp.warmLightMaxBrightnessPct) ? Math.max(15, Math.min(60, Math.round(Number(rp.warmLightMaxBrightnessPct)))) : DEFAULT_PREFS.warmLightMaxBrightnessPct,
      },
      lastWarmLightNightKey: typeof raw.lastWarmLightNightKey === "string" ? raw.lastWarmLightNightKey : "",
      lastWarmLightAt: Number(raw.lastWarmLightAt) || 0,
    };
    return cache;
  } catch {
    cache = {
      version: 1,
      prefs: {
        ...DEFAULT_PREFS,
        haWarmLightEnabled: process.env.PARTITA_WELLNESS_HA_WARM_LIGHT === "1",
      },
      lastWarmLightNightKey: "",
      lastWarmLightAt: 0,
    };
    return cache;
  }
}

function saveStore(st: GuardrailStoreFile): void {
  cache = st;
  try {
    const p = storePath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(st, null, 2), "utf8");
    fs.renameSync(tmp, p);
  } catch {  }
}

export function getWellnessGuardrailPrefs(): WellnessGuardrailPrefs {
  return { ...loadStore().prefs };
}

export function saveWellnessGuardrailPrefs(patch: Partial<WellnessGuardrailPrefs>): WellnessGuardrailPrefs {
  const st = loadStore();
  st.prefs = {
    ...st.prefs,
    ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}),
    ...(typeof patch.quietBubblesEnabled === "boolean" ? { quietBubblesEnabled: patch.quietBubblesEnabled } : {}),
    ...(typeof patch.gentleBriefingEnabled === "boolean" ? { gentleBriefingEnabled: patch.gentleBriefingEnabled } : {}),
    ...(typeof patch.haWarmLightEnabled === "boolean" ? { haWarmLightEnabled: patch.haWarmLightEnabled } : {}),
    ...(Number.isFinite(patch.warmLightStartHour) ? { warmLightStartHour: Math.max(21, Math.min(23, Math.round(Number(patch.warmLightStartHour)))) } : {}),
    ...(Number.isFinite(patch.warmLightKelvin) ? { warmLightKelvin: Math.max(2200, Math.min(3500, Math.round(Number(patch.warmLightKelvin)))) } : {}),
    ...(Number.isFinite(patch.warmLightMaxBrightnessPct) ? { warmLightMaxBrightnessPct: Math.max(15, Math.min(60, Math.round(Number(patch.warmLightMaxBrightnessPct)))) } : {}),
  };
  saveStore(st);
  return { ...st.prefs };
}

export function nightKeyAt(now: number): string {
  const p = appParts(now);
  return p.hour < 5 ? appDayKey(now - 86_400_000) : appDayKey(now);
}

export function assessWellnessGuardrail(
  signals: WellnessGuardrailSignals,
  prefs: WellnessGuardrailPrefs = getWellnessGuardrailPrefs(),
): WellnessGuardrailAssessment {
  const normal: WellnessGuardrailAssessment = {
    level: "normal",
    reasons: [],
    quietBubbleMode: false,
    gentleBriefingTone: false,
    warmLightEligible: false,
    gentleNote: "",
  };
  if (!prefs.enabled || signals.privacyOn) return normal;

  const hour = signals.hour ?? appParts(signals.now).hour;
  const isLateNight = hour >= prefs.warmLightStartHour || hour < 4;
  const lowSleep = typeof signals.lastSleepMin === "number" && signals.lastSleepMin > 0 && signals.lastSleepMin < 360;
  const severeLowSleep = typeof signals.lastSleepMin === "number" && signals.lastSleepMin > 0 && signals.lastSleepMin < 300;
  const highStress = signals.stressLevel === "偏高" || signals.stressLevel === "high";
  const elevatedStress = signals.stressLevel === "偏紧" || signals.stressLevel === "elevated" || highStress;
  const tempElevated = typeof signals.wristTempDeltaC === "number" && signals.wristTempDeltaC >= 0.6;
  const heavyTodayScreen = signals.todayTotalScreenMin >= 540;
  const sustainedLateScreen = isLateNight && signals.lateNightActiveMin >= 45;

  const reasons: string[] = [];
  if (lowSleep) reasons.push(`近期睡眠偏少（约 ${(signals.lastSleepMin! / 60).toFixed(1)} 小时）`);
  if (highStress) reasons.push("HRV 压力偏高");
  else if (elevatedStress) reasons.push("HRV 略有压力");
  if (tempElevated) reasons.push(`腕温偏高 +${signals.wristTempDeltaC!.toFixed(1)}°C`);
  if (sustainedLateScreen) reasons.push(`深夜持续用屏 ${signals.lateNightActiveMin} 分钟`);
  else if (heavyTodayScreen) reasons.push(`今日累计用屏 ${(signals.todayTotalScreenMin / 60).toFixed(1)} 小时`);

  let level: WellnessGuardrailLevel = "normal";
  if (sustainedLateScreen && (lowSleep || elevatedStress || signals.lateNightActiveMin >= 75)) {
    level = "late_overload";
  } else if (
    (lowSleep && (elevatedStress || heavyTodayScreen || tempElevated))
    || severeLowSleep
    || (highStress && heavyTodayScreen)
    || (highStress && isLateNight)
  ) {
    level = "soft_quiet";
  }

  if (level === "normal") return normal;

  const quietBubbleMode = prefs.quietBubblesEnabled;
  const gentleBriefingTone = prefs.gentleBriefingEnabled;
  const warmLightEligible = level === "late_overload" && prefs.haWarmLightEnabled;
  const gentleNote = level === "late_overload"
    ? "夜深了且身体有点吃力，忙完手头这点就早点歇着"
    : "最近睡眠或精力有点透支，今晚别太勉强自己";

  return {
    level,
    reasons,
    quietBubbleMode,
    gentleBriefingTone,
    warmLightEligible,
    gentleNote,
  };
}

export function evaluateLiveWellnessGuardrail(now = Date.now()): WellnessGuardrailAssessment {
  if (privacyOn()) {
    return {
      level: "normal",
      reasons: [],
      quietBubbleMode: false,
      gentleBriefingTone: false,
      warmLightEligible: false,
      gentleNote: "",
    };
  }
  const h = healthSummaryView(now, false);
  const st = lateNightScreenMinutes(now);
  return assessWellnessGuardrail({
    now,
    privacyOn: false,
    lastSleepMin: h.lastSleepMin > 0 ? h.lastSleepMin : null,
    stressLevel: h.stressLevel,
    wristTempDeltaC: h.wristTempDeltaC,
    lateNightActiveMin: st.activeMin,
    todayTotalScreenMin: st.todayTotalMin,
  });
}

export function isWellnessQuietNow(now = Date.now()): boolean {
  return evaluateLiveWellnessGuardrail(now).quietBubbleMode;
}

export function wellnessBriefingHint(now = Date.now()): string | null {
  const a = evaluateLiveWellnessGuardrail(now);
  return a.gentleBriefingTone && a.gentleNote ? a.gentleNote : null;
}

export function wellnessGuardrailContextLine(now = Date.now()): string {
  const a = evaluateLiveWellnessGuardrail(now);
  if (a.level === "normal") return "";
  return `【体征×用屏无感护栏】${a.reasons.slice(0, 2).join("、")}（保持温和简短，不要说教催睡）。`;
}

export interface WarmLightGuardrailDeps {
  now?: number;
  assessment?: WellnessGuardrailAssessment;
  pickLight?: typeof pickMetaAmbientLightCandidate;
  callService?: typeof callSmartHomeServiceDirect;
}

export async function maybeRunWarmLightGuardrail(
  deps: WarmLightGuardrailDeps = {},
): Promise<{ triggered: boolean; reason: string; alias?: string }> {
  const now = deps.now ?? Date.now();
  if (privacyOn()) return { triggered: false, reason: "privacy" };
  const st = loadStore();
  const assessment = deps.assessment ?? evaluateLiveWellnessGuardrail(now);
  if (!assessment.warmLightEligible) return { triggered: false, reason: "not_eligible" };

  const nk = nightKeyAt(now);
  if (st.lastWarmLightNightKey === nk) return { triggered: false, reason: "already_done_tonight" };

  const pickFn = deps.pickLight ?? pickMetaAmbientLightCandidate;
  const light = await pickFn(now);
  if (!light) return { triggered: false, reason: "no_eligible_light" };

  const targetBri = typeof light.brightnessPct === "number"
    ? Math.min(light.brightnessPct, st.prefs.warmLightMaxBrightnessPct)
    : st.prefs.warmLightMaxBrightnessPct;
  const data: Record<string, unknown> = {
    entity_id: light.entityId,
    brightness_pct: Math.max(15, targetBri),
    transition: 4,
  };
  if (light.supportsColorTemp) {
    const minK = light.minKelvin ?? 2200;
    const maxK = light.maxKelvin ?? 6500;
    data.color_temp_kelvin = Math.max(minK, Math.min(maxK, st.prefs.warmLightKelvin));
  }
  const callFn = deps.callService ?? callSmartHomeServiceDirect;
  const ok = await callFn("light", "turn_on", data, now);
  if (!ok) return { triggered: false, reason: "ha_call_failed" };

  st.lastWarmLightNightKey = nk;
  st.lastWarmLightAt = now;
  saveStore(st);
  console.log(`[无感生活护栏] 深夜过载柔和调暖「${light.alias}」(${targetBri}%${data.color_temp_kelvin ? ` / ${data.color_temp_kelvin}K` : ""})`);
  return { triggered: true, reason: "warmed", alias: light.alias };
}

export function startWellnessGuardrailWatcher(): () => void {
  const tick = () => {
    void maybeRunWarmLightGuardrail().catch(() => {  });
  };
  const timer = setInterval(tick, 15 * 60_000);
  timer.unref?.();
  return () => clearInterval(timer);
}

export function getWellnessGuardrailView(now = Date.now()): {
  privacyMasked: boolean;
  prefs: WellnessGuardrailPrefs;
  assessment: WellnessGuardrailAssessment;
  signals: {
    lastSleepMin: number | null;
    stressLevel: string | null;
    wristTempDeltaC: number | null;
    lateNightActiveMin: number;
    todayTotalScreenMin: number;
  };
  lastWarmLightNightKey: string;
  lastWarmLightAt: number;
} {
  const st = loadStore();
  if (privacyOn()) {
    return {
      privacyMasked: true,
      prefs: { ...st.prefs },
      assessment: {
        level: "normal",
        reasons: [],
        quietBubbleMode: false,
        gentleBriefingTone: false,
        warmLightEligible: false,
        gentleNote: "",
      },
      signals: {
        lastSleepMin: null,
        stressLevel: null,
        wristTempDeltaC: null,
        lateNightActiveMin: 0,
        todayTotalScreenMin: 0,
      },
      lastWarmLightNightKey: st.lastWarmLightNightKey,
      lastWarmLightAt: st.lastWarmLightAt,
    };
  }
  const h = healthSummaryView(now, false);
  const scr = lateNightScreenMinutes(now);
  const signals = {
    lastSleepMin: h.lastSleepMin > 0 ? h.lastSleepMin : null,
    stressLevel: h.stressLevel ?? null,
    wristTempDeltaC: h.wristTempDeltaC ?? null,
    lateNightActiveMin: scr.activeMin,
    todayTotalScreenMin: scr.todayTotalMin,
  };
  const assessment = assessWellnessGuardrail({ now, privacyOn: false, ...signals }, st.prefs);
  return {
    privacyMasked: false,
    prefs: { ...st.prefs },
    assessment,
    signals,
    lastWarmLightNightKey: st.lastWarmLightNightKey,
    lastWarmLightAt: st.lastWarmLightAt,
  };
}

export async function handleWellnessGuardrailHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const urlPath = (req.url || "").split("?")[0];
  if (urlPath !== "/api/wellness-guardrail") return false;

  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return true; }
  if (!isLoopback(req.socket?.remoteAddress)) {
    res.writeHead(403, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "仅允许本机回环访问无感生活护栏" }));
    return true;
  }

  const json = (status: number, body: unknown) => {
    res.writeHead(status, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };

  if (req.method === "GET") {
    json(200, { ok: true, ...getWellnessGuardrailView() });
    return true;
  }

  if (req.method === "POST") {
    let raw = "";
    for await (const chunk of req) {
      raw += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
      if (raw.length > 16_384) break;
    }
    let body: Partial<WellnessGuardrailPrefs> = {};
    try { body = raw ? JSON.parse(raw) as Partial<WellnessGuardrailPrefs> : {}; } catch {  }
    saveWellnessGuardrailPrefs(body);
    json(200, { ok: true, ...getWellnessGuardrailView() });
    return true;
  }

  return false;
}
