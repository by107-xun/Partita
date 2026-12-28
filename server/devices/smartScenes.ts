import fs from "node:fs";
import path from "node:path";
import type { JudgeChat } from "../judge/JudgeChat";
import { dataPath } from "../paths";
import { appParts } from "../timezone";
import {
  CAMERA_DARK_MAX,
  CAMERA_DIM_MAX,
  CAMERA_NORMAL_MAX,
  DEFAULT_DESK_AREA,
  getAreaEnv,
  isOwnerSeated,
  type EnvironmentStateSnapshot,
  type LightBand,
} from "./envState";
import { watchSleepDiagHint } from "./health";
import { getManualOverrideSetAt, isEntityManuallyOverridden, lookupHabitParams, registerExistingScenesReader, type HabitProposal } from "./smartHabits";
import type { HaEntityState, SmartDomain } from "./smartHome";
import type { FuzzyPlannedAction, SmartHomeLiveDevice } from "./smartHomeFuzzy";
import { getDeviceManifest, getFreshDeviceTelemetry, listDeviceManifests } from "./manifest";

export type SceneConditionOp = "<" | "<=" | ">" | ">=" | "==";

export interface SmartSceneCondition {
  type: "ambient_light" | "seat_presence" | "area_presence" | "home_presence" | "ha_sensor" | "device_reading" | "time_window" | "activity_mode" | "console_open";
  area?: string;
  op?: SceneConditionOp;
  value?: number | string | boolean;
  forMinutes?: number;
  entityId?: string;
  deviceId?: string;
  readingKey?: string;
  fromHHMM?: string;
  toHHMM?: string;
}

export interface SmartSceneAction {
  deviceKey: string;
  alias: string;
  entityId?: string;
  domain: SmartDomain;
  service: string;
  paramMode: "custom" | "habit";
  customParams?: Record<string, unknown>;
  habitContext?: string;
  fallbackParams?: Record<string, unknown>;
  pending?: boolean;
}

export interface SmartSceneRule {
  id: string;
  name: string;
  description: string;
  source: "voice" | "console" | "habit_promoted";
  enabled: boolean;
  triggerMode: "auto" | "phrase" | "both";
  phrases: string[];
  conditions: SmartSceneCondition[];
  actions: SmartSceneAction[];
  requireConfirm: boolean;
  cooldownMin: number;
  respectManualOverrideMin: number;
  lastTriggeredAt?: number;
  createdAt: number;
}

interface ScenesStoreFile {
  version: 1;
  scenes: SmartSceneRule[];
}

let fileOverride: string | null = null;
function storePath(): string {
  return fileOverride ?? dataPath("smart-scenes.json");
}

export function _setSmartScenesFileForTest(p: string | null): void {
  fileOverride = p;
}

function loadStore(): ScenesStoreFile {
  const p = storePath();
  try {
    if (fs.existsSync(p)) {
      const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<ScenesStoreFile>;
      if (Array.isArray(raw.scenes)) return { version: 1, scenes: raw.scenes };
    }
  } catch {  }
  return { version: 1, scenes: [] };
}

function saveStore(st: ScenesStoreFile): void {
  const p = storePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(st, null, 2), "utf8");
  fs.renameSync(tmp, p);
}

export function listSmartScenes(): SmartSceneRule[] {
  return loadStore().scenes;
}

registerExistingScenesReader(listSmartScenes);

export function upsertSmartScene(rule: SmartSceneRule): SmartSceneRule {
  const st = loadStore();
  const idx = st.scenes.findIndex((s) => s.id === rule.id);
  if (idx >= 0) st.scenes[idx] = rule;
  else st.scenes.unshift(rule);
  saveStore(st);
  return rule;
}

function sceneSemanticSignature(rule: SmartSceneRule): string {
  const condKey = rule.conditions
    .map((c) => `${c.type}:${c.area ?? ""}:${c.deviceId ?? c.entityId ?? ""}:${c.readingKey ?? ""}:${String(c.value ?? "")}:${c.op ?? ""}:${c.fromHHMM ?? ""}-${c.toHHMM ?? ""}`)
    .sort()
    .join("|");
  const actKey = rule.actions
    .map((a) => `${a.deviceKey}:${a.entityId ?? a.domain}`)
    .sort()
    .join("|");
  return `${rule.triggerMode}::${condKey}::${actKey}`;
}

export function upsertSmartSceneSmart(rule: SmartSceneRule): { scene: SmartSceneRule; replaced: boolean } {
  const st = loadStore();
  const byId = st.scenes.findIndex((s) => s.id === rule.id);
  if (byId >= 0) {
    st.scenes[byId] = rule;
    saveStore(st);
    return { scene: rule, replaced: true };
  }
  const sig = sceneSemanticSignature(rule);
  const dupIdx = rule.conditions.length > 0
    ? st.scenes.findIndex((s) => s.conditions.length > 0 && sceneSemanticSignature(s) === sig)
    : -1;
  if (dupIdx >= 0) {
    const prev = st.scenes[dupIdx];
    const merged: SmartSceneRule = {
      ...rule,
      id: prev.id,
      createdAt: prev.createdAt,
    };
    st.scenes[dupIdx] = merged;
    saveStore(st);
    return { scene: merged, replaced: true };
  }
  st.scenes.unshift(rule);
  saveStore(st);
  return { scene: rule, replaced: false };
}

export function setSmartSceneEnabled(id: string, enabled: boolean): SmartSceneRule | null {
  const st = loadStore();
  const hit = st.scenes.find((s) => s.id === id);
  if (!hit) return null;
  hit.enabled = enabled;
  saveStore(st);
  return hit;
}

export function deleteSmartScene(id: string): boolean {
  const st = loadStore();
  const next = st.scenes.filter((s) => s.id !== id);
  if (next.length === st.scenes.length) return false;
  st.scenes = next;
  saveStore(st);
  return true;
}

export function markSceneTriggered(
  id: string,
  now = Date.now(),
  executedActions?: readonly FuzzyPlannedAction[],
  envBefore?: EnvironmentStateSnapshot,
): void {
  const st = loadStore();
  const hit = st.scenes.find((s) => s.id === id);
  if (!hit) return;
  hit.lastTriggeredAt = now;
  saveStore(st);
  if (executedActions?.length) {
    for (const act of executedActions) {
      if (act.deviceKey === "builtin:desk_screen") continue;
      recordAutoEntityTransition(act.entityId, actionTargetKey(act), id, now);
      if (act.domain === "light" && act.service === "turn_on" && envBefore) {
        noteLightTurnedOn(act.entityId, envBefore, now);
      } else if (act.domain === "light" && act.service === "turn_off") {
        noteLightTurnedOff(act.entityId);
      }
    }
  }
}

export function findSceneByPhrase(text: string): SmartSceneRule | null {
  const t = String(text || "").trim().toLowerCase();
  if (!t || t.length > 40) return null;
  for (const s of loadStore().scenes) {
    if (!s.enabled || s.triggerMode === "auto") continue;
    const candidates = [s.name, ...(s.phrases ?? [])].map((p) => p.trim().toLowerCase()).filter((p) => p.length >= 2);
    if (candidates.some((p) => t === p || t.includes(p))) return s;
  }
  return null;
}

export function buildSceneFromHabitProposal(prop: HabitProposal, now = Date.now()): SmartSceneRule {
  const conditions: SmartSceneCondition[] = [];
  if (prop.patternKey === "seated_dark") {
    conditions.push({ type: "seat_presence", value: "owner_seated" });
    conditions.push({ type: "ambient_light", value: "dim_or_dark" });
  } else if (prop.patternKey === "left_seat_off") {
    conditions.push({ type: "seat_presence", value: "empty", forMinutes: 10 });
  } else if (prop.patternKey === "arrived_home_on") {
    conditions.push({ type: "home_presence", value: "arrived_home" });
  } else if (prop.patternKey === "evening_on") {
    conditions.push({ type: "time_window", fromHHMM: "18:00", toHHMM: "22:30" });
    conditions.push({ type: "seat_presence", value: "owner_seated" });
  } else if (prop.patternKey === "late_night_off") {
    conditions.push({ type: "time_window", fromHHMM: "23:30", toHHMM: "04:00" });
    conditions.push({ type: "activity_mode", value: "sleep" });
  }

  return {
    id: `scene_habit_${now}_${Math.random().toString(36).slice(2, 6)}`,
    name: prop.suggestedSceneName,
    description: prop.summary,
    source: "habit_promoted",
    enabled: true,
    triggerMode: "auto",
    phrases: [],
    conditions,
    actions: [
      {
        deviceKey: prop.deviceKey,
        alias: prop.alias,
        entityId: prop.entityId,
        domain: prop.domain,
        service: prop.action,
        paramMode: prop.action === "turn_off" ? "custom" : "habit",
        habitContext: prop.patternKey,
        fallbackParams: { ...prop.params },
      },
    ],
    requireConfirm: prop.domain === "switch" && prop.action === "turn_off",
    cooldownMin: 25,
    respectManualOverrideMin: 15,
    createdAt: now,
  };
}

const SMART_SCENES_BOOT_AT = Date.now();

function compareNumeric(actual: number, op: SceneConditionOp, target: number): boolean {
  switch (op) {
    case "<": return actual < target;
    case "<=": return actual <= target;
    case ">": return actual > target;
    case ">=": return actual >= target;
    case "==": return Math.abs(actual - target) < 0.001;
  }
}

function parseHHMM(hhmm?: string): number | null {
  if (!hhmm) return null;
  const m = hhmm.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function evaluateSceneCondition(
  cond: SmartSceneCondition,
  env: EnvironmentStateSnapshot,
  haStates: ReadonlyMap<string, HaEntityState>,
): boolean {
  const now = env.now;
  switch (cond.type) {
    case "ambient_light": {
      const areaLight = cond.area ? getAreaEnv(env, cond.area)?.ambientLight : env.ambientLight;
      if (!areaLight) return false;
      const cameraDimReady = areaLight.source !== "camera" || areaLight.dimConfirmed === true;
      if (typeof cond.value === "number" && cond.op) {
        if (typeof areaLight.lux === "number") {
          return compareNumeric(areaLight.lux, cond.op, cond.value);
        }
        if ((cond.op === "<" || cond.op === "<=") && cond.value <= 65) {
          return cameraDimReady && (areaLight.band === "dark" || areaLight.band === "dim");
        }
        if ((cond.op === ">" || cond.op === ">=") && cond.value >= 150) {
          return areaLight.band === "bright";
        }
        return false;
      }
      const target = String(cond.value || "dim_or_dark");
      const band: LightBand = areaLight.band;
      if (target === "dim_or_dark") return cameraDimReady && (band === "dark" || band === "dim");
      if (target === "dark" || target === "dim") return cameraDimReady && band === target;
      return band === target;
    }
    case "area_presence": {
      const areaKey = (cond.area ?? "").trim() || DEFAULT_DESK_AREA;
      const target = String(cond.value || "occupied");
      const neededMs = Math.max(0, Number(cond.forMinutes ?? 0)) * 60_000;
      const areaEnv = getAreaEnv(env, areaKey);
      if (!areaEnv || !areaEnv.presence.verifiedPhysical) return false;
      const p = areaEnv.presence;
      const heldMs = p.sinceAt > 0 ? Math.max(0, now - p.sinceAt) : 0;
      if (target === "occupied" || target === "anyone") {
        return (p.state === "occupied" || p.state === "owner" || p.state === "other") && heldMs >= neededMs;
      }
      if (target === "owner_seated" || target === "owner") {
        if (areaKey === DEFAULT_DESK_AREA) return isOwnerSeated(env.seat, now) && heldMs >= neededMs;
        return p.state === "owner" && p.source === "camera_face" && heldMs >= neededMs;
      }
      if (target === "empty") {
        return p.state === "empty" && heldMs >= neededMs;
      }
      return false;
    }
    case "seat_presence": {
      const target = String(cond.value || "owner_seated");
      const neededMs = Math.max(0, Number(cond.forMinutes ?? 0)) * 60_000;
      const heldMs = env.seat.sinceAt > 0 ? Math.max(0, now - env.seat.sinceAt) : 0;
      if (target === "empty") {
        if (env.seat.verifiedPhysical) {
          return env.seat.state === "empty" && heldMs >= neededMs;
        }
        const rawAwayMs = env.home.changedAt > 0 ? Math.max(0, now - env.home.changedAt) : 0;
        const sinceLastPhysicalMs = env.seat.lastPhysicalPresentAt && env.seat.lastPhysicalPresentAt > 0
          ? Math.max(0, now - env.seat.lastPhysicalPresentAt)
          : rawAwayMs;
        const effectiveAwayMs = Math.min(rawAwayMs, sinceLastPhysicalMs);
        const bootSettled = process.env.NODE_TEST_CONTEXT ? true : (now - SMART_SCENES_BOOT_AT >= 60_000);
        const localInputActive = env.seat.inputActive && !env.seat.remoteSuspected;
        if (
          bootSettled &&
          !localInputActive &&
          env.home.state === "away" &&
          effectiveAwayMs >= neededMs
        ) {
          return true;
        }
        return false;
      }
      if (!env.seat.verifiedPhysical) return false;
      if (target === "owner_seated") return isOwnerSeated(env.seat, now) && heldMs >= neededMs;
      return false;
    }
    case "home_presence": {
      const target = String(cond.value || "at_home");
      if (target === "at_home") return env.home.state === "at_home";
      if (target === "away") return env.home.state === "away";
      if (target === "arrived_home") {
        return env.home.state === "at_home" && env.home.changedAt > 0 && now - env.home.changedAt <= 10 * 60_000;
      }
      if (target === "left_home") {
        return env.home.state === "away" && env.home.changedAt > 0 && now - env.home.changedAt <= 10 * 60_000;
      }
      return false;
    }
    case "ha_sensor": {
      if (!cond.entityId) return false;
      const st = haStates.get(cond.entityId);
      if (!st || st.state === "unavailable" || st.state === "unknown") return false;
      if (typeof cond.value === "number" && cond.op) {
        const num = Number(st.state);
        return Number.isFinite(num) && compareNumeric(num, cond.op, cond.value);
      }
      return String(st.state).toLowerCase() === String(cond.value ?? "").toLowerCase();
    }
    case "device_reading": {
      if (!cond.deviceId || !cond.readingKey) return false;
      const st = getFreshDeviceTelemetry(cond.deviceId, now);
      if (!st) return false;
      const rawVal = st.readings[cond.readingKey];
      if (rawVal === undefined) return false;
      if (typeof cond.value === "number" && cond.op) {
        const num = typeof rawVal === "number" ? rawVal : Number(rawVal);
        return Number.isFinite(num) && compareNumeric(num, cond.op, cond.value);
      }
      if (typeof cond.value === "boolean") {
        const actualBool = typeof rawVal === "boolean" ? rawVal : String(rawVal).toLowerCase() === "true" || String(rawVal).toLowerCase() === "on";
        return actualBool === cond.value;
      }
      return String(rawVal).toLowerCase() === String(cond.value ?? "").toLowerCase();
    }
    case "time_window": {
      const fromMin = parseHHMM(cond.fromHHMM);
      const toMin = parseHHMM(cond.toHHMM);
      if (fromMin === null || toMin === null) return false;
      const p = appParts(now);
      const cur = p.hour * 60 + p.minute;
      return fromMin <= toMin ? (cur >= fromMin && cur <= toMin) : (cur >= fromMin || cur <= toMin);
    }
    case "activity_mode":
      return env.activity === String(cond.value || "");
    case "console_open": {
      const wantOpen = cond.value === true || String(cond.value).toLowerCase() === "true" || String(cond.value) === "open";
      return Boolean(env.consoleOpen) === wantOpen;
    }
  }
}

export interface SceneConditionDiag {
  met: boolean;
  label: string;
}

export function diagnoseSceneConditions(
  scene: SmartSceneRule,
  env: EnvironmentStateSnapshot,
  haStates: ReadonlyMap<string, HaEntityState> = new Map(),
): SceneConditionDiag[] {
  return scene.conditions.map((c) => {
    const met = evaluateSceneCondition(c, env, haStates);
    let label = c.type as string;
    if (c.type === "seat_presence") {
      const wantEmpty = String(c.value) === "empty";
      const needMin = Math.max(0, Number(c.forMinutes ?? 0));
      const heldMin = env.seat.sinceAt > 0 ? Math.max(0, (env.now - env.seat.sinceAt) / 60_000) : 0;
      const heldText = heldMin >= 10 ? `${Math.floor(heldMin)}` : heldMin.toFixed(1);
      const seatCn = isOwnerSeated(env.seat, env.now)
        ? "本人在座"
        : env.seat.state === "empty"
          ? "座位无人"
          : env.seat.state === "other"
            ? "他人占座"
            : env.seat.state === "occupied" ? "有人，身份未确认" : "未知";
      if (!env.seat.verifiedPhysical) {
        if (wantEmpty && env.home.state === "away" && env.home.changedAt > 0) {
          const awayMin = Math.max(0, (env.now - env.home.changedAt) / 60_000);
          const awayText = awayMin >= 10 ? `${Math.floor(awayMin)}` : awayMin.toFixed(1);
          label = needMin > 0
            ? (met ? `已离家 ${needMin}/${needMin} 分钟（视为离座）` : `已离家 ${awayText}/${needMin} 分钟（视为离座）`)
            : "已离家（视为离座）";
        } else {
          label = wantEmpty
            ? "座位无人（未开摄像头/人体传感器，离家时亦可自动触发）"
            : (env.seat.remoteSuspected ? "本人物理在座（当前疑为远程操控）" : "等待摄像头核验本人回座");
        }
      } else if (wantEmpty) {
        if (env.seat.state === "empty") {
          label = needMin > 0
            ? (met ? `座位已无人 ${needMin}/${needMin} 分钟` : `座位已无人 ${heldText}/${needMin} 分钟`)
            : "座位无人（已确认）";
        } else {
          label = `座位无人（当前=${seatCn}）`;
        }
      } else {
        if (isOwnerSeated(env.seat, env.now)) {
          label = needMin > 0 && !met
            ? `本人物理在座 ${heldText}/${needMin} 分钟（人脸核验）`
            : "本人物理在座（人脸核验）";
        } else if (env.seat.state === "owner" && env.seat.lastFaceMissAt && env.seat.lastFaceMissAt >= env.seat.updatedAt) {
          label = "最新帧未见人脸（暂不触发开灯，待重新核验本人）";
        } else {
          label = `等待本人回座（${seatCn}）`;
        }
      }
    } else if (c.type === "area_presence") {
      const areaKey = (c.area ?? "").trim() || DEFAULT_DESK_AREA;
      const want = String(c.value || "occupied");
      const needMin = Math.max(0, Number(c.forMinutes ?? 0));
      const areaEnv = getAreaEnv(env, areaKey);
      const p = areaEnv?.presence;
      const heldMin = p && p.sinceAt > 0 ? Math.max(0, (env.now - p.sinceAt) / 60_000) : 0;
      const heldText = heldMin >= 10 ? `${Math.floor(heldMin)}` : heldMin.toFixed(1);
      if (!p || !p.verifiedPhysical) {
        label = `${areaKey}在场（等待本区域传感器读数）`;
      } else if (want === "empty") {
        label = p.state === "empty"
          ? (needMin > 0 ? `${areaKey}已无人 ${met ? needMin : heldText}/${needMin} 分钟` : `${areaKey}无人`)
          : `${areaKey}无人（当前有人）`;
      } else if (want === "owner_seated" || want === "owner") {
        label = p.state === "owner"
          ? `${areaKey}本人在场（人脸核验）`
          : p.state === "other"
            ? `等待${areaKey}核验本人（当前为${p.personLabel || "其他人"}）`
            : `等待${areaKey}核验本人`;
      } else {
        label = p.state === "occupied" || p.state === "owner" || p.state === "other"
          ? `${areaKey}有人${p.personLabel ? `·${p.personLabel}` : ""}（已命中）`
          : `${areaKey}有人（当前无人）`;
      }
    } else if (c.type === "ambient_light") {
      const areaLight = c.area ? getAreaEnv(env, c.area)?.ambientLight : env.ambientLight;
      const lightPrefix = c.area ? `${c.area}亮度` : "环境亮度";
      const want = String(c.value ?? "dim_or_dark");
      const wantNum = typeof c.value === "number" && c.op ? `${c.op}${c.value}` : "";
      let cur: string;
      if (!areaLight || areaLight.band === "unknown") {
        cur = "未收到亮度";
      } else if (areaLight.source === "ha_sensor") {
        const targetHint = wantNum
          ? ` / 目标${wantNum}lux`
          : want === "bright"
            ? " / 明亮≥260lux"
            : want === "dark"
              ? " / 很暗<20lux"
              : want === "normal"
                ? " / 正常65–260lux"
                : " / 偏暗<65lux";
        cur = `${areaLight.lux}lux${targetHint}`;
      } else {
        const luma = areaLight.cameraLuma;
        if (wantNum) {
          cur = `相机亮度${luma} / 目标${wantNum}`;
        } else if (want === "bright") {
          const lightOffAct = scene.actions.find((a) => a.domain === "light" && a.service === "turn_off" && a.entityId);
          const selfGuard = lightOffAct?.entityId ? isBrightTurnOffBlockedBySelfLight(lightOffAct.entityId, env) : null;
          cur = selfGuard?.blocked && selfGuard.selfLift > 0
            ? `相机亮度${luma}(扣灯自照${selfGuard.selfLift}→${selfGuard.effectiveReading}) / 明亮≥${CAMERA_NORMAL_MAX}`
            : `相机亮度${luma} / 明亮≥${CAMERA_NORMAL_MAX}`;
        } else if (want === "normal") {
          cur = `相机亮度${luma} / 正常${CAMERA_DIM_MAX}–${CAMERA_NORMAL_MAX}`;
        } else if (want === "dark") {
          cur = !areaLight.dimConfirmed && areaLight.band === "dark"
            ? `相机亮度${luma}·防抖确认中(需连测2次<${CAMERA_DARK_MAX})`
            : `相机亮度${luma} / 很暗<${CAMERA_DARK_MAX}`;
        } else {
          cur = (areaLight.band === "dark" || areaLight.band === "dim") && !areaLight.dimConfirmed
            ? `相机亮度${luma}·防抖确认中(需连测2次<${CAMERA_DIM_MAX})`
            : `相机亮度${luma} / 偏暗<${CAMERA_DIM_MAX}`;
        }
      }
      label = `${lightPrefix}(${cur})`;
    } else if (c.type === "home_presence") {
      const want = String(c.value || "at_home");
      const curCn = env.home.state === "at_home" ? "在家" : env.home.state === "away" ? "离家" : "未知";
      if (want === "arrived_home") {
        label = met
          ? "刚到家(10分钟内·已命中)"
          : `刚到家(手机定位10分钟内)（当前=${curCn === "在家" ? "已在家，非刚进门" : curCn}）`;
      } else if (want === "left_home") {
        label = met
          ? "刚离家(10分钟内·已命中)"
          : `刚离家(手机定位10分钟内)（当前=${curCn}）`;
      } else if (want === "away") {
        label = `离家状态(当前=${curCn})`;
      } else {
        label = `在家状态(当前=${curCn})`;
      }
    } else if (c.type === "time_window") {
      label = `时段 ${c.fromHHMM || ""}~${c.toHHMM || ""}`;
    } else if (c.type === "activity_mode") {
      if (String(c.value) === "sleep" && !met) {
        const wHint = watchSleepDiagHint(env.now);
        label = `活动=sleep（当前=${env.activity}${wHint ? ` · ${wHint}` : ""}）`;
      } else {
        label = `活动=${c.value}（当前=${env.activity}）`;
      }
    } else if (c.type === "ha_sensor") {
      label = `${c.entityId || "传感器"} ${c.op || ""} ${c.value ?? ""}`;
    } else if (c.type === "device_reading") {
      const m = c.deviceId ? getDeviceManifest(c.deviceId) : undefined;
      const st = c.deviceId ? getFreshDeviceTelemetry(c.deviceId, env.now) : null;
      const inp = m?.inputs.find((x) => x.id === c.readingKey);
      const devName = m?.name || c.deviceId || "通用设备";
      const keyName = inp?.label || c.readingKey || "读数";
      const unit = inp?.unit || "";
      const curVal = st && c.readingKey && st.readings[c.readingKey] !== undefined
        ? `${st.readings[c.readingKey]}${unit}`
        : "离线/无读数";
      label = `${devName}·${keyName}（当前=${curVal} / 目标${c.op || "="}${c.value ?? ""}${unit}）`;
    } else if (c.type === "console_open") {
      const wantOpen = c.value === true || String(c.value).toLowerCase() === "true" || String(c.value) === "open";
      const curCn = env.consoleOpen ? "已打开" : "未打开";
      label = wantOpen ? `控制台已打开（当前=${curCn}）` : `控制台未打开（当前=${curCn}）`;
    }
    return { met, label };
  });
}

export function resolveSceneActions(
  scene: SmartSceneRule,
  liveDevices: readonly SmartHomeLiveDevice[],
  env: EnvironmentStateSnapshot,
  opts: { ignoreManualOverride?: boolean } = {},
): { actions: FuzzyPlannedAction[]; skippedPending: string[]; blockedByManual: string[] } {
  const actions: FuzzyPlannedAction[] = [];
  const skippedPending: string[] = [];
  const blockedByManual: string[] = [];

  for (const a of scene.actions) {
    if (a.pending || a.deviceKey.startsWith("pending:")) {
      const autoDev = liveDevices.find((d) => d.entities.some((e) => e.domain === a.domain));
      if (!autoDev) {
        skippedPending.push(a.alias || a.domain);
        continue;
      }
      const ent = autoDev.entities.find((e) => e.domain === a.domain)!;
      if (!opts.ignoreManualOverride && isEntityManuallyOverridden(ent.entityId, env.now)) {
        blockedByManual.push(autoDev.alias);
        continue;
      }
      actions.push(buildResolvedAction(autoDev, ent.entityId, a, env));
      continue;
    }

    const dev = liveDevices.find((d) => d.deviceKey === a.deviceKey);
    if (!dev) {
      skippedPending.push(a.alias || a.deviceKey);
      continue;
    }
    const ent = (a.entityId ? dev.entities.find((e) => e.entityId === a.entityId) : null)
      ?? dev.entities.find((e) => e.domain === a.domain);
    if (!ent) {
      skippedPending.push(a.alias || dev.alias);
      continue;
    }
    const isAwayTurnOff = a.service === "turn_off" && scene.conditions.some((c) => c.type === "seat_presence" && String(c.value) === "empty");
    const manualSetAt = getManualOverrideSetAt(ent.entityId);
    const manualBeforeVerifiedEmpty = Boolean(
      isAwayTurnOff
      && env.seat.verifiedPhysical
      && env.seat.state === "empty"
      && env.seat.sinceAt > 0
      && manualSetAt > 0
      && manualSetAt < env.seat.sinceAt,
    );
    const blockedByThisManual = isEntityManuallyOverridden(ent.entityId, env.now) && !manualBeforeVerifiedEmpty;
    if (!opts.ignoreManualOverride && blockedByThisManual) {
      blockedByManual.push(dev.alias);
      continue;
    }
    actions.push(buildResolvedAction(dev, ent.entityId, a, env));
  }
  return { actions, skippedPending, blockedByManual };
}

function buildResolvedAction(
  dev: SmartHomeLiveDevice,
  entityId: string,
  a: SmartSceneAction,
  env: EnvironmentStateSnapshot,
): FuzzyPlannedAction {
  const ent = dev.entities.find((e) => e.entityId === entityId);
  let rawParams: Record<string, unknown> = {};
  if (a.paramMode === "habit" && a.service !== "turn_off") {
    const learned = lookupHabitParams(dev.deviceKey, a.domain, {
      context: a.habitContext,
      hourBucket: env.hourBucket,
      now: env.now,
    });
    rawParams = learned && Object.keys(learned.params).length
      ? { ...learned.params }
      : { ...(a.fallbackParams ?? {}) };
  } else {
    rawParams = { ...(a.customParams ?? {}) };
  }

  const serviceData: Record<string, unknown> = { entity_id: entityId };
  if (a.domain === "light" && a.service === "turn_on") {
    if (typeof rawParams.brightness_pct === "number") {
      serviceData.brightness_pct = Math.max(1, Math.min(100, Math.round(rawParams.brightness_pct)));
    }
    if (typeof rawParams.color_temp_kelvin === "number" && ent?.supportsColorTemp) {
      const minK = ent.minKelvin ?? 2700;
      const maxK = ent.maxKelvin ?? 6500;
      serviceData.color_temp_kelvin = Math.max(minK, Math.min(maxK, Math.round(rawParams.color_temp_kelvin)));
    }
  } else if (a.domain === "climate" && typeof rawParams.temperature === "number") {
    serviceData.temperature = Math.max(16, Math.min(30, Math.round(rawParams.temperature)));
  } else if (a.domain === "select" && typeof rawParams.option === "string" && (!ent?.options || ent.options.includes(rawParams.option))) {
    serviceData.option = rawParams.option;
  } else if (a.domain === "number" && typeof rawParams.value === "number") {
    const min = ent?.min ?? rawParams.value;
    const max = ent?.max ?? rawParams.value;
    serviceData.value = Math.max(min, Math.min(max, rawParams.value));
  }

  const label = a.service === "turn_off"
    ? "关闭"
    : a.paramMode === "habit"
      ? "按习惯打开/调节"
      : "按场景设定调节";
  return {
    deviceKey: dev.deviceKey,
    alias: dev.alias,
    entityId,
    domain: a.domain,
    service: a.service,
    serviceData,
    actionLabel: label,
    expectedDesc: a.service === "turn_off" ? "已关闭" : "已开启/调节",
  };
}

export interface SceneSentinelTrigger {
  scene: SmartSceneRule;
  actions: FuzzyPlannedAction[];
  requireConfirm: boolean;
}

interface SceneEdgeMemory {
  met: boolean;
  lastBecameTrueAt: number;
  lastBecameFalseAt: number;
}
interface EntityAutoTransition {
  targetKey: string;
  sceneId: string;
  at: number;
}
export const ENTITY_PING_PONG_HOLD_MS = 45_000;
export const LIGHT_SELF_ILLUM_SETTLE_MS = 90_000;
interface LightSelfIllumRecord {
  turnedOnAt: number;
  source: "ha_sensor" | "camera";
  baselineBeforeOn: number;
  settledAfterOn?: number;
  selfLift: number;
}
const sceneEdgeMap = new Map<string, SceneEdgeMemory>();
const entityAutoTransitionMap = new Map<string, EntityAutoTransition>();
const lightSelfIllumMap = new Map<string, LightSelfIllumRecord>();

export function _resetSceneEdgeStateForTest(): void {
  sceneEdgeMap.clear();
  entityAutoTransitionMap.clear();
  lightSelfIllumMap.clear();
}

function currentAmbientReading(env: EnvironmentStateSnapshot): { source: "ha_sensor" | "camera"; value: number } | null {
  if (env.ambientLight.source === "ha_sensor" && typeof env.ambientLight.lux === "number") {
    return { source: "ha_sensor", value: env.ambientLight.lux };
  }
  if (env.ambientLight.source === "camera" && typeof env.ambientLight.cameraLuma === "number") {
    return { source: "camera", value: env.ambientLight.cameraLuma };
  }
  return null;
}

export function noteLightTurnedOn(entityId: string, env: EnvironmentStateSnapshot, now = env.now): void {
  if (!entityId) return;
  const reading = currentAmbientReading(env);
  if (!reading) return;
  lightSelfIllumMap.set(entityId, {
    turnedOnAt: now,
    source: reading.source,
    baselineBeforeOn: reading.value,
    selfLift: 0,
  });
}

export function noteLightTurnedOff(entityId: string): void {
  if (!entityId) return;
  lightSelfIllumMap.delete(entityId);
}

function syncLightSelfIllum(
  env: EnvironmentStateSnapshot,
  liveStateById: ReadonlyMap<string, string>,
  haStates: ReadonlyMap<string, HaEntityState>,
): void {
  const reading = currentAmbientReading(env);
  for (const [eid, rec] of [...lightSelfIllumMap.entries()]) {
    const curState = haStates.get(eid)?.state ?? liveStateById.get(eid);
    if (curState === "off") {
      lightSelfIllumMap.delete(eid);
      continue;
    }
    if (!reading || reading.source !== rec.source) continue;
    const elapsed = env.now - rec.turnedOnAt;
    if (elapsed >= 1_000 && elapsed <= LIGHT_SELF_ILLUM_SETTLE_MS) {
      const lift = Math.max(0, reading.value - rec.baselineBeforeOn);
      if (lift > rec.selfLift) {
        rec.settledAfterOn = reading.value;
        rec.selfLift = lift;
      }
    }
  }
}

export function isBrightTurnOffBlockedBySelfLight(
  entityId: string,
  env: EnvironmentStateSnapshot,
): { blocked: boolean; selfLift: number; effectiveReading?: number } {
  const rec = lightSelfIllumMap.get(entityId);
  if (!rec) return { blocked: false, selfLift: 0 };
  const reading = currentAmbientReading(env);
  if (!reading || reading.source !== rec.source) return { blocked: false, selfLift: 0 };
  const elapsed = env.now - rec.turnedOnAt;
  if (elapsed >= 0 && elapsed < LIGHT_SELF_ILLUM_SETTLE_MS) {
    return { blocked: true, selfLift: rec.selfLift, effectiveReading: Math.round(reading.value - rec.selfLift * 0.9) };
  }
  if (rec.selfLift <= 0) return { blocked: false, selfLift: 0 };
  const effective = reading.value - rec.selfLift * 0.9;
  const brightThreshold = rec.source === "ha_sensor" ? 260 : CAMERA_NORMAL_MAX;
  return {
    blocked: effective < brightThreshold,
    selfLift: Math.round(rec.selfLift),
    effectiveReading: Math.round(effective),
  };
}

function actionTargetKey(act: Pick<FuzzyPlannedAction, "service" | "serviceData">): string {
  if (act.service === "turn_on" || act.service === "turn_off") return act.service;
  if (act.service === "select_option") return `opt:${String(act.serviceData?.option ?? "")}`;
  if (act.service === "set_value") return `val:${String(act.serviceData?.value ?? "")}`;
  return act.service;
}

export function recordAutoEntityTransition(entityId: string, targetKey: string, sceneId: string, now = Date.now()): void {
  if (!entityId) return;
  entityAutoTransitionMap.set(entityId, { targetKey, sceneId, at: now });
}

export function isEntityInPingPongHold(
  entityId: string,
  nextTargetKey: string,
  nextSceneId: string,
  now: number,
): boolean {
  const prev = entityAutoTransitionMap.get(entityId);
  if (!prev) return false;
  if (now - prev.at >= ENTITY_PING_PONG_HOLD_MS) return false;
  if (prev.sceneId === nextSceneId) return false;
  return prev.targetKey !== nextTargetKey;
}

export function computeEffectiveSceneCooldown(
  scene: SmartSceneRule,
  env: EnvironmentStateSnapshot,
): { cooldownMs: number; effectiveCooldownMs: number; isFreshEdge: boolean } {
  const isInstantDeskScene = scene.cooldownMin === 0
    || scene.conditions.some((c) => c.type === "console_open")
    || scene.actions.every((a) => a.deviceKey === "builtin:desk_screen");
  const cooldownMs = isInstantDeskScene ? 400 : Math.max(1, scene.cooldownMin || 20) * 60_000;
  if (isInstantDeskScene) {
    return { cooldownMs, effectiveCooldownMs: cooldownMs, isFreshEdge: false };
  }
  const edge = sceneEdgeMap.get(scene.id);
  const isSeatTransitionScene = scene.conditions.some(
    (c) => c.type === "seat_presence" && (String(c.value) === "empty" || String(c.value) === "owner_seated"),
  );
  const isAwayEmptyScene = scene.conditions.some((c) => c.type === "seat_presence" && String(c.value) === "empty");
  const freshByEdge = !!(edge && edge.lastBecameTrueAt > 0 && scene.lastTriggeredAt && edge.lastBecameTrueAt > scene.lastTriggeredAt);
  const freshBySeatClock = !!(isSeatTransitionScene && env.seat.sinceAt > 0 && scene.lastTriggeredAt && env.seat.sinceAt > scene.lastTriggeredAt);
  const isFreshEdge = freshByEdge || freshBySeatClock;
  const effectiveCooldownMs = isFreshEdge
    ? Math.min(cooldownMs, isAwayEmptyScene ? 2 * 60_000 : 15_000)
    : cooldownMs;
  return { cooldownMs, effectiveCooldownMs, isFreshEdge };
}

export function evaluateAutoScenes(
  env: EnvironmentStateSnapshot,
  liveDevices: readonly SmartHomeLiveDevice[],
  haStates: ReadonlyMap<string, HaEntityState>,
): SceneSentinelTrigger[] {
  const out: SceneSentinelTrigger[] = [];
  const liveStateById = new Map<string, string>();
  for (const d of liveDevices) {
    for (const e of d.entities) liveStateById.set(e.entityId, e.state);
  }
  syncLightSelfIllum(env, liveStateById, haStates);
  for (const scene of loadStore().scenes) {
    if (!scene.enabled || scene.triggerMode === "phrase" || !scene.conditions.length) continue;

    const allMet = scene.conditions.every((c) => evaluateSceneCondition(c, env, haStates));
    const prevEdge = sceneEdgeMap.get(scene.id);
    if (!prevEdge) {
      sceneEdgeMap.set(scene.id, {
        met: allMet,
        lastBecameTrueAt: 0,
        lastBecameFalseAt: allMet ? 0 : env.now,
      });
    } else if (allMet && !prevEdge.met) {
      prevEdge.met = true;
      prevEdge.lastBecameTrueAt = env.now;
    } else if (!allMet && prevEdge.met) {
      prevEdge.met = false;
      prevEdge.lastBecameFalseAt = env.now;
    }
    if (!allMet) continue;

    const { effectiveCooldownMs, isFreshEdge } = computeEffectiveSceneCooldown(scene, env);
    if (scene.lastTriggeredAt && env.now - scene.lastTriggeredAt < effectiveCooldownMs) continue;

    const resolved = resolveSceneActions(scene, liveDevices, env);
    if (!resolved.actions.length) continue;

    const isFreshSeatEdge = isFreshEdge && scene.conditions.some((c) => c.type === "seat_presence");
    const isBrightConditionScene = scene.conditions.some(
      (c) => c.type === "ambient_light" && String(c.value ?? "").toLowerCase() === "bright",
    );
    const nonPingPongActions = resolved.actions.filter((act) => {
      if (
        isBrightConditionScene
        && act.domain === "light"
        && act.service === "turn_off"
        && isBrightTurnOffBlockedBySelfLight(act.entityId, env).blocked
      ) {
        return false;
      }
      if (act.deviceKey === "builtin:desk_screen" || isFreshSeatEdge) return true;
      return !isEntityInPingPongHold(act.entityId, actionTargetKey(act), scene.id, env.now);
    });
    if (!nonPingPongActions.length) continue;

    const anyNeeded = nonPingPongActions.some((act) => {
      const cur = haStates.get(act.entityId)?.state ?? liveStateById.get(act.entityId);
      if (act.deviceKey !== "builtin:desk_screen" && (cur === "unavailable" || cur === "unknown")) {
        return false;
      }
      if (act.service === "turn_off") return cur !== "off";
      if (act.service === "select_option") {
        const want = String(act.serviceData.option ?? "");
        return want !== "" && cur !== want;
      }
      if (act.service === "set_value") {
        const want = Number(act.serviceData.value);
        return Number.isFinite(want) && Math.abs(Number(cur) - want) > 0.01;
      }
      if (act.service === "turn_on" && Object.keys(act.serviceData).length <= 1) return cur !== "on";
      return cur !== "on";
    });
    if (!anyNeeded) continue;

    const needsConfirm = scene.requireConfirm || nonPingPongActions.some((a) => a.domain === "switch" && a.service === "turn_off" && a.deviceKey !== "builtin:desk_screen");
    out.push({ scene, actions: nonPingPongActions, requireConfirm: needsConfirm });
  }
  return out;
}

const EXPLICIT_SCENE_NOUN_CUE = /(?:创建|新建|建一个|设置一个|设一个|加一个|添加).{0,20}(?:模式|场景|规则|自动化)/;
const CONDITIONAL_SCENE_CUE = /(?:以后(?:只要|如果|每当)?|每当|每次(?:我)?|当我|只要(?:我)?|如果(?:我)?|(?:没有|没|未)打开(?:网页)?控制台(?:的时候|时)|(?:我希望|我想|帮我(?:设|弄|搞)成?)?.{0,8}(?:回来|回座|坐回来|坐下|回到桌前|在座|离开|离座|走的时候|走了|起身|到家|回家|进门|出门|离家|睡着|入睡|天暗|天黑|屋里暗|环境暗|打开了?控制台)(?:后|之后|的时候|时|了)?(?:\d+|[一二三四五六七八九十两半]+)?(?:分钟|小时)?).{0,42}(?:就|帮我|自动|显示|常亮|亮屏|熄屏|息屏|暗屏|黑屏|熄灭|关屏幕|开灯|关灯|开空调|关空调|断电|通电|开启|打开|关闭|关掉|收起|断开|调亮|调暗)/;
const ONE_SHOT_DIRECT_RE = /^(?:帮我|请|给我)?(?:设置|设成|设为|调成|调到|把)?[^，,。]{0,16}(?:屏幕常亮|亮度\s*\d+|背光\s*\d+|关灯|开灯)$/;

export function looksLikeCreateSceneIntent(text: string): boolean {
  const t = String(text || "").trim();
  if (t.length < 6 || t.length > 160) return false;
  if (ONE_SHOT_DIRECT_RE.test(t) && !/(?:回来|离开|离座|走的时候|走了|到家|回家|睡着|入睡|以后|每当|每次|如果|只要)/.test(t)) {
    return false;
  }
  return EXPLICIT_SCENE_NOUN_CUE.test(t) || CONDITIONAL_SCENE_CUE.test(t);
}

export const SCENE_COMPILE_SYSTEM = `你是用户的智能家居「一句话自动化规则编译器」。用户会用非常自然的口语直接对桌宠说想要什么自动联动（可能一句话同时包含两条配对规则，例如「我希望回来之后屏幕常亮，走的时候屏幕熄灭」「离开五分钟关灯，回来天暗就开灯」）。

请准确理解意图，把用户的话编译为严格 JSON（不要输出任何多余文字）。支持一次输出 1～3 条独立场景规则：
{
  "ok": true|false,
  "scenes": [
    {
      "name": "<简短清晰的规则名，如：回到桌前开启充电站屏幕常亮>",
      "triggerMode": "auto"|"phrase"|"both",
      "phrases": ["<若支持口令触发，填1-2个自然口令，否则空数组>"],
      "conditions": [
        {"type":"ambient_light","area":"<可选区域如书桌/卫生间>","op":"<","value":30} 或 {"type":"ambient_light","area":"<可选区域>","value":"dim_or_dark"|"dark"|"dim"|"bright"}
        {"type":"seat_presence","value":"owner_seated"|"empty","forMinutes":0}
        {"type":"area_presence","area":"<房间名如卫生间/玄关/客厅/卧室/书桌>","value":"occupied"|"empty"|"owner_seated","forMinutes":0}
        {"type":"home_presence","value":"arrived_home"|"left_home"|"at_home"|"away"}
        {"type":"time_window","fromHHMM":"18:00","toHHMM":"23:00"}
        {"type":"activity_mode","value":"game"|"focus"|"sleep"|"relax"}
        {"type":"console_open","value":true|false}  (true=Partita网页控制台已打开, false=控制台未打开)
        {"type":"device_reading","deviceId":"<下方通用协议设备的deviceId>","readingKey":"<如powerW/tempC/on>","op":"<|<=|>|>=|==","value":28}
      ],
      "actions": [
        {
          "deviceKey": "<必须填下方已接管设备清单里的真实 deviceKey；设备尚未接入时填 pending:climate / pending:light / pending:fan / pending:switch>",
          "alias": "<设备名>",
          "entityId": "<必须从下方真实子实体清单中精确挑选匹配功能的 entityId；绝不瞎选无关开关>",
          "domain": "light|switch|climate|fan|select|number",
          "service": "turn_on|turn_off|set_temperature|select_option|set_value",
          "paramMode": "custom"|"habit",
          "customParams": {"brightness_pct":60,"temperature":26,"option":"...","value":10},
          "habitContext": "seated_dark|arrived_home|evening_on|default"
        }
      ],
      "requireConfirm": false
    }
  ]
}
核心准确性规则（务必全部遵守）：
1. 【一句话含配对双规则必须拆成 2 条】：例如「回来之后屏幕常亮，走的时候屏幕熄灭」必须拆成两条独立规则放进 scenes 数组：
   - 规则 1：seat_presence = owner_seated (forMinutes: 0) → 屏幕常亮（screenoff_while_idle = "OFF"）
   - 规则 2：seat_presence = empty (forMinutes: 5) → 屏幕自动休眠熄屏（screenoff_while_idle = "1"）
2. 【精准区分「桌前本人」「独立房间通用感应」与「手机定位回家/离家」】：
   - 说「卫生间/厕所/玄关/走廊/客厅/厨房/阳台 有人就开灯、无人N分钟关灯」等独立房间规则时，一律用 area_presence（area 填房间名，value 填 "occupied" 或 "empty"，不强求摄像头人脸识别；如同时看该房间亮度，ambient_light 也带上同一 area），并只控制该房间的目标灯具！
   - 说「回来 / 回来之后 / 坐回来 / 回到桌前 / 走的时候 / 离开 / 离座」，尤其是操控桌面设备（桌灯、床头灯、充电站屏幕）或与离座规则配对时，一律用 seat_presence（owner_seated / empty），不要误用手机 GPS 的 arrived_home / away！
   - 说「走的时候 / 离开时」没提具体分钟数，默认填 forMinutes: 5（防止起身倒水几秒钟误关）。
   - 只有明确说「回家 / 到家 / 进门 / 出门 / 离家」时，才用 home_presence（arrived_home / away）。
3. 【精准理解子实体选项语义】：
   - screenoff_while_idle（无操作休眠）："OFF" 表示【关闭休眠 = 屏幕常亮】；"1" 表示【1 分钟无操作自动熄屏】！切勿把常亮和熄屏填反！
   - 绝不用供电口开关（port_switch）代替屏幕休眠。
4. 【参数模式与安全确认】：
   - 灯光没报具体亮度/色温或说「按习惯」时 paramMode="habit"；select_option / set_value 一律 paramMode="custom" 且提供白名单内的准确 option / value。
   - 仅涉及供电端口/插座断电（switch.turn_off）或用户明确要求「先问我再关」时 requireConfirm 才为 true；普通关灯（light.turn_off）、屏幕休眠（select_option）及桌面副屏（builtin:desk_screen）requireConfirm 必须为 false。
5. 【多条件「或者(OR)」必须拆成多条独立规则】：每条规则的 conditions 数组是「且(AND)」关系。例如用户说「副屏在没打开控制台时显示全部页面，离开桌面或者打开控制台就熄屏」，必须拆成 3 条独立规则放进 scenes 数组：
   - 规则 1：seat_presence=owner_seated(forMinutes:0) + console_open=false → select.partita_desk_mode="normal"
   - 规则 2：console_open=true → select.partita_desk_mode="blackout"
   - 规则 3：seat_presence=empty(forMinutes:5) → select.partita_desk_mode="blackout"`;

function parseSingleSceneObject(
  obj: Record<string, unknown>,
  liveDevices: readonly SmartHomeLiveDevice[],
  originalText: string,
  now: number,
  idxSeed = 0,
): SmartSceneRule | null {
  if (!Array.isArray(obj.actions) || !obj.actions.length) return null;

  const devMap = new Map(liveDevices.map((d) => [d.deviceKey, d]));
  const VALID_DOMAINS = new Set<SmartDomain>(["light", "switch", "climate", "fan", "select", "number"]);
  const sceneName = String(obj.name || "自定义场景").trim().slice(0, 32);
  const actions: SmartSceneAction[] = [];

  for (const item of obj.actions.slice(0, 6)) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const domain = String(r.domain || "") as SmartDomain;
    if (!VALID_DOMAINS.has(domain)) continue;
    const service = String(r.service || (domain === "climate" ? "set_temperature" : "turn_on"));
    const rawKey = String(r.deviceKey || "");
    const rawEntityId = typeof r.entityId === "string" ? r.entityId.trim() : "";
    const dev = devMap.get(rawKey) ?? liveDevices.find((d) => d.entities.some((e) => e.domain === domain));
    const pending = !dev;
    const entity = dev
      ? ((rawEntityId ? dev.entities.find((e) => e.entityId === rawEntityId && e.domain === domain) : null)
        ?? dev.entities.find((e) => e.domain === domain && !/(?:bind_flag|beep|buzzer|indicator)/i.test(e.entityId))
        ?? dev.entities.find((e) => e.domain === domain))
      : undefined;
    if (dev && !entity) continue;
    const customParams = r.customParams && typeof r.customParams === "object" ? { ...(r.customParams as Record<string, unknown>) } : undefined;
    if (domain === "select" && entity) {
      let opt = typeof customParams?.option === "string" ? customParams.option : "";
      if (/screenoff_while_idle/i.test(entity.entityId) && entity.options?.length) {
        const wantAlwaysOn = /(?:常亮|亮屏|不息屏|不熄屏|保持亮|开启.*屏幕)/.test(sceneName) && !/(?:熄|息|关)/.test(sceneName);
        const wantScreenOff = /(?:熄屏|息屏|熄灭|关.*屏|休眠)/.test(sceneName) && !/常亮/.test(sceneName);
        if (wantAlwaysOn && entity.options.includes("OFF")) opt = "OFF";
        else if (wantScreenOff && opt === "OFF") {
          const shortest = entity.options.find((o) => /^\d+$/.test(o)) ?? entity.options.find((o) => o !== "OFF");
          if (shortest) opt = shortest;
        }
        if (customParams) customParams.option = opt;
      }
      if (!opt || (entity.options && !entity.options.includes(opt))) continue;
    }
    if (domain === "number" && entity) {
      const v = Number(customParams?.value);
      if (!Number.isFinite(v)) continue;
    }
    const paramMode = (r.paramMode === "custom" || domain === "select" || domain === "number") ? "custom" : "habit";
    actions.push({
      deviceKey: dev ? dev.deviceKey : `pending:${domain}`,
      alias: dev ? dev.alias : String(r.alias || domain),
      entityId: entity?.entityId,
      domain,
      service: domain === "select" ? "select_option" : domain === "number" ? "set_value" : service,
      paramMode,
      customParams,
      habitContext: typeof r.habitContext === "string" ? r.habitContext : "default",
      pending,
    });
  }
  if (!actions.length) return null;

  const VALID_COND_TYPES = new Set(["ambient_light", "seat_presence", "home_presence", "ha_sensor", "device_reading", "time_window", "activity_mode", "console_open"]);
  const conditions: SmartSceneCondition[] = [];
  if (Array.isArray(obj.conditions)) {
    for (const c of obj.conditions.slice(0, 5)) {
      if (!c || typeof c !== "object") continue;
      const rc = c as Record<string, unknown>;
      if (!VALID_COND_TYPES.has(String(rc.type || ""))) continue;
      let type = rc.type as SmartSceneCondition["type"];
      let value = typeof rc.value === "number" || typeof rc.value === "string" || typeof rc.value === "boolean" ? rc.value : undefined;
      let forMinutes = typeof rc.forMinutes === "number" ? Math.max(0, Math.min(180, Math.round(rc.forMinutes))) : undefined;
      const explicitHomeWord = /(?:回家|到家|进门|出门|离家|在外|返家)/.test(originalText);
      const desktopTarget = actions.some((a) => /(?:充电站|屏幕|副屏|桌灯|床头灯|台灯)/.test(a.alias) || /screen|desk|backlight|bslamp/i.test(a.entityId ?? ""));
      if (type === "home_presence" && !explicitHomeWord && desktopTarget) {
        type = "seat_presence";
        if (value === "arrived_home" || value === "at_home") {
          value = "owner_seated";
          forMinutes = 0;
        } else {
          value = "empty";
          forMinutes = forMinutes && forMinutes > 0 ? forMinutes : 5;
        }
      }
      conditions.push({
        type,
        op: typeof rc.op === "string" ? (rc.op as SceneConditionOp) : undefined,
        value,
        forMinutes,
        entityId: typeof rc.entityId === "string" ? rc.entityId : undefined,
        deviceId: typeof rc.deviceId === "string" ? rc.deviceId : undefined,
        readingKey: typeof rc.readingKey === "string" ? rc.readingKey : undefined,
        fromHHMM: typeof rc.fromHHMM === "string" ? rc.fromHHMM : undefined,
        toHHMM: typeof rc.toHHMM === "string" ? rc.toHHMM : undefined,
      });
    }
  }

  const triggerMode: SmartSceneRule["triggerMode"] =
    obj.triggerMode === "auto" || obj.triggerMode === "phrase" || obj.triggerMode === "both"
      ? obj.triggerMode
      : (conditions.length ? "auto" : "phrase");

  const hasPowerCutSwitch = actions.some((a) => a.domain === "switch" && a.service === "turn_off" && a.deviceKey !== "builtin:desk_screen");
  const userAskedConfirm = /先问|确认再|提醒我再/.test(originalText);

  const isInstantDesk = conditions.some((c) => c.type === "console_open")
    || actions.every((a) => a.deviceKey === "builtin:desk_screen");

  return {
    id: `scene_${now + idxSeed}_${Math.random().toString(36).slice(2, 6)}`,
    name: sceneName,
    description: originalText.trim().slice(0, 120),
    source: "voice",
    enabled: true,
    triggerMode,
    phrases: Array.isArray(obj.phrases) ? obj.phrases.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 4) : [],
    conditions,
    actions,
    requireConfirm: hasPowerCutSwitch || (userAskedConfirm && obj.requireConfirm === true),
    cooldownMin: isInstantDesk ? 0 : 20,
    respectManualOverrideMin: 15,
    createdAt: now + idxSeed,
  };
}

export function parseCompiledScenes(
  raw: string,
  liveDevices: readonly SmartHomeLiveDevice[],
  originalText: string,
  now = Date.now(),
): SmartSceneRule[] {
  let obj: Record<string, unknown>;
  try {
    const s = raw.indexOf("{");
    const e = raw.lastIndexOf("}");
    if (s < 0 || e <= s) return [];
    obj = JSON.parse(raw.slice(s, e + 1)) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (obj.ok !== true) return [];

  if (Array.isArray(obj.scenes)) {
    const out: SmartSceneRule[] = [];
    for (let i = 0; i < Math.min(4, obj.scenes.length); i++) {
      const item = obj.scenes[i];
      if (!item || typeof item !== "object") continue;
      const parsed = parseSingleSceneObject(item as Record<string, unknown>, liveDevices, originalText, now, i);
      if (parsed) out.push(parsed);
    }
    return out;
  }

  const single = parseSingleSceneObject(obj, liveDevices, originalText, now, 0);
  return single ? [single] : [];
}

export function parseCompiledScene(
  raw: string,
  liveDevices: readonly SmartHomeLiveDevice[],
  originalText: string,
  now = Date.now(),
): SmartSceneRule | null {
  return parseCompiledScenes(raw, liveDevices, originalText, now)[0] ?? null;
}

export function describeSceneAction(
  a: SmartSceneAction,
  entityLabel?: string,
): string {
  if (a.pending) return `${a.alias}(待接入)`;
  const sub = entityLabel ? ` · ${entityLabel}` : "";
  if (a.domain === "select" || a.service === "select_option") {
    const opt = typeof a.customParams?.option === "string" ? a.customParams.option : "";
    return `${a.alias}${sub} → ${opt || "切换选项"}`;
  }
  if (a.domain === "number" || a.service === "set_value") {
    const val = a.customParams?.value;
    return `${a.alias}${sub} → ${val ?? "设值"}`;
  }
  if (a.service === "turn_off") return `${a.alias}${sub} · 关闭`;
  if (a.service === "turn_on") {
    if (a.paramMode === "habit") return `${a.alias}${sub} · 打开(按习惯)`;
    const pct = a.customParams?.brightness_pct;
    return pct !== undefined ? `${a.alias}${sub} · 打开(${pct}%)` : `${a.alias}${sub} · 打开`;
  }
  if (a.service === "set_temperature" && a.customParams?.temperature !== undefined) {
    return `${a.alias}${sub} · ${a.customParams.temperature}℃`;
  }
  return `${a.alias}${sub}(${a.paramMode === "habit" ? "按习惯" : "自定义"})`;
}

export function sanitizeSceneInput(
  raw: Record<string, unknown>,
  liveDevices: readonly SmartHomeLiveDevice[],
  existing?: SmartSceneRule | null,
  now = Date.now(),
): SmartSceneRule | null {
  const devMap = new Map(liveDevices.map((d) => [d.deviceKey, d]));
  const VALID_DOMAINS = new Set<SmartDomain>(["light", "switch", "climate", "fan", "select", "number"]);
  const rawActions = Array.isArray(raw.actions) ? raw.actions : [];
  const actions: SmartSceneAction[] = [];
  for (const item of rawActions.slice(0, 6)) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const domain = String(r.domain || "") as SmartDomain;
    if (!VALID_DOMAINS.has(domain)) continue;
    const rawKey = String(r.deviceKey || "");
    const rawEntityId = typeof r.entityId === "string" ? r.entityId.trim() : "";
    const dev = devMap.get(rawKey) ?? liveDevices.find((d) => d.entities.some((e) => e.domain === domain));
    const pending = !dev;
    const entity = dev
      ? ((rawEntityId ? dev.entities.find((e) => e.entityId === rawEntityId && e.domain === domain) : null)
        ?? dev.entities.find((e) => e.domain === domain && !/(?:bind_flag|beep|buzzer|indicator)/i.test(e.entityId))
        ?? dev.entities.find((e) => e.domain === domain))
      : undefined;
    if (dev && !entity) continue;
    const customParams = r.customParams && typeof r.customParams === "object" ? { ...(r.customParams as Record<string, unknown>) } : undefined;
    if (domain === "select" && entity) {
      const opt = typeof customParams?.option === "string" ? customParams.option : "";
      if (!opt || (entity.options && !entity.options.includes(opt))) continue;
    }
    if (domain === "number" && entity) {
      const v = Number(customParams?.value);
      if (!Number.isFinite(v)) continue;
    }
    const service = domain === "select"
      ? "select_option"
      : domain === "number"
        ? "set_value"
        : String(r.service || (domain === "climate" ? "set_temperature" : "turn_on"));
    const paramMode: "custom" | "habit" = (r.paramMode === "custom" || domain === "select" || domain === "number" || service === "turn_off") ? "custom" : "habit";
    actions.push({
      deviceKey: dev ? dev.deviceKey : `pending:${domain}`,
      alias: dev ? dev.alias : String(r.alias || domain),
      entityId: entity?.entityId,
      domain,
      service,
      paramMode,
      ...(customParams ? { customParams } : {}),
      habitContext: typeof r.habitContext === "string" ? r.habitContext : "default",
      pending,
    });
  }
  if (!actions.length) return null;

  const VALID_COND_TYPES = new Set(["ambient_light", "seat_presence", "area_presence", "home_presence", "ha_sensor", "device_reading", "time_window", "activity_mode", "console_open"]);
  const conditions: SmartSceneCondition[] = [];
  if (Array.isArray(raw.conditions)) {
    for (const c of raw.conditions.slice(0, 5)) {
      if (!c || typeof c !== "object") continue;
      const rc = c as Record<string, unknown>;
      if (!VALID_COND_TYPES.has(String(rc.type || ""))) continue;
      const areaStr = typeof rc.area === "string" && rc.area.trim() ? rc.area.trim().slice(0, 16) : undefined;
      conditions.push({
        type: rc.type as SmartSceneCondition["type"],
        ...(areaStr ? { area: areaStr } : {}),
        op: typeof rc.op === "string" ? (rc.op as SceneConditionOp) : undefined,
        value: typeof rc.value === "number" || typeof rc.value === "string" || typeof rc.value === "boolean" ? rc.value : undefined,
        forMinutes: typeof rc.forMinutes === "number" ? Math.max(0, Math.min(180, Math.round(rc.forMinutes))) : undefined,
        entityId: typeof rc.entityId === "string" ? rc.entityId : undefined,
        deviceId: typeof rc.deviceId === "string" ? rc.deviceId : undefined,
        readingKey: typeof rc.readingKey === "string" ? rc.readingKey : undefined,
        fromHHMM: typeof rc.fromHHMM === "string" ? rc.fromHHMM : undefined,
        toHHMM: typeof rc.toHHMM === "string" ? rc.toHHMM : undefined,
      });
    }
  }

  const triggerMode: SmartSceneRule["triggerMode"] =
    raw.triggerMode === "auto" || raw.triggerMode === "phrase" || raw.triggerMode === "both"
      ? raw.triggerMode
      : (conditions.length ? "auto" : "phrase");
  const hasPowerCutSwitch = actions.some((a) => a.domain === "switch" && a.service === "turn_off" && a.deviceKey !== "builtin:desk_screen");

  return {
    id: existing?.id || (typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `scene_${now}_${Math.random().toString(36).slice(2, 6)}`),
    name: String(raw.name || existing?.name || "自定义场景").trim().slice(0, 32),
    description: String(raw.description ?? existing?.description ?? "").trim().slice(0, 120),
    source: existing?.source ?? "console",
    enabled: raw.enabled !== false,
    triggerMode,
    phrases: Array.isArray(raw.phrases) ? raw.phrases.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 4) : (existing?.phrases ?? []),
    conditions,
    actions,
    requireConfirm: hasPowerCutSwitch || raw.requireConfirm === true,
    cooldownMin: typeof raw.cooldownMin === "number" && Number.isFinite(raw.cooldownMin) ? Math.max(0, Math.min(120, Math.round(raw.cooldownMin))) : (existing?.cooldownMin ?? 20),
    respectManualOverrideMin: existing?.respectManualOverrideMin ?? 15,
    ...(existing?.lastTriggeredAt ? { lastTriggeredAt: existing.lastTriggeredAt } : {}),
    createdAt: existing?.createdAt ?? now,
  };
}

function describeEntityForCompiler(e: SmartHomeLiveDevice["entities"][number]): string {
  if (e.domain === "select" && e.options?.length) {
    const annotated = e.options.slice(0, 12).map((o) => {
      if (/screenoff_while_idle/i.test(e.entityId)) {
        return o === "OFF" ? "OFF(关闭休眠=屏幕常亮)" : /^\d+$/.test(o) ? `${o}(${o}分钟无操作自动熄屏)` : o;
      }
      if (/screen_save_time/i.test(e.entityId) && o === "OFF") return "OFF(关闭屏保)";
      if (e.entityId === "select.partita_desk_mode") {
        const map: Record<string, string> = {
          normal: "normal(常亮中控面板)",
          dim: "dim(AMOLED极暗时钟屏保)",
          blackout: "blackout(AMOLED纯黑熄屏)",
          hide_panel: "hide_panel(收起中控腾出普通扩展副屏)",
          display_off: "display_off(切回仅电脑屏、彻底断开副屏输出)",
        };
        return map[o] ?? o;
      }
      return o;
    });
    return `    * ${e.entityId} (${e.domain}, 名称="${e.friendlyName}", 当前=${e.state}, options=[${annotated.join(", ")}])`;
  }
  const extra = e.domain === "number" && (e.min !== undefined || e.max !== undefined)
    ? `, range=[${e.min ?? "?"}..${e.max ?? "?"}]`
    : "";
  return `    * ${e.entityId} (${e.domain}, 名称="${e.friendlyName}", 当前=${e.state}${extra})`;
}

export async function compileNaturalScenes(
  judge: JudgeChat,
  userText: string,
  liveDevices: readonly SmartHomeLiveDevice[],
  now = Date.now(),
): Promise<SmartSceneRule[]> {
  const devSummary = liveDevices.length
    ? liveDevices.map((d) => {
      const entLines = d.entities
        .filter((e) => e.domain !== "sensor")
        .map(describeEntityForCompiler)
        .join("\n");
      return `- ${d.alias} (deviceKey=${d.deviceKey}${d.purpose ? `, 用途=${d.purpose}` : ""})\n${entLines}`;
    }).join("\n")
    : "（当前尚未接管任何智能设备，请用 pending:<domain> 占位）";
  const manifestDevices = listDeviceManifests().filter((m) => m.inputs.length > 0);
  const manifestSensorHint = manifestDevices.length
    ? `\n\n通用协议 / 自定义传感器读数清单（可用于 device_reading 条件）：\n`
      + manifestDevices.map((m) => {
        const st = getFreshDeviceTelemetry(m.id, now);
        const inpText = m.inputs
          .map((i) => {
            const cur = st?.readings[i.id] !== undefined ? `当前=${st.readings[i.id]}${i.unit ?? ""}` : "暂未上报";
            return `${i.id}(${i.label}${i.unit ? `/${i.unit}` : ""}, ${cur})`;
          })
          .join(", ");
        return `- ${m.name} (deviceId=${m.id}): ${inpText}`;
      }).join("\n")
    : "";
  const existingScenes = loadStore().scenes.slice(0, 8);
  const existingHint = existingScenes.length
    ? `\n\n用户已有的相关场景（用于理解配对意图，例如已有「离座…关闭」时，「我回来就打开」应配对为 seat_presence=owner_seated）：\n`
      + existingScenes.map((s) => `- ${s.name}：条件=${s.conditions.map((c) => `${c.type}:${c.value ?? ""}`).join("+")}`).join("\n")
    : "";
  const prompt = `用户描述的场景：\n${userText}\n\n当前已接管设备清单：\n${devSummary}${manifestSensorHint}${existingHint}`;
  const raw = await judge({
    system: SCENE_COMPILE_SYSTEM,
    user: prompt,
    maxTokens: 680,
    temperature: 0,
    json: true,
  }).catch(() => "");
  return parseCompiledScenes(raw, liveDevices, userText, now);
}

export async function compileNaturalScene(
  judge: JudgeChat,
  userText: string,
  liveDevices: readonly SmartHomeLiveDevice[],
  now = Date.now(),
): Promise<SmartSceneRule | null> {
  const list = await compileNaturalScenes(judge, userText, liveDevices, now);
  return list[0] ?? null;
}

export type SceneManageOp = "delete" | "pause" | "resume";

export function parseSceneManageIntent(text: string): SceneManageOp | null {
  const t = text.trim();
  if (!t || t.length > 100) return null;
  const mentionsRule = /(?:规则|场景|自动化|联动|那条|这条)/.test(t);
  if (!mentionsRule) return null;
  if (/(?:新建|建一条|加一条|设一条|以后.*就|下次.*就)/.test(t) && !/(?:删|移除|去掉|取消|停用|暂停|恢复|重新启用)/.test(t)) {
    return null;
  }
  if (/(?:删掉|删除|删了|删了吧|移除|去掉|清除|撤销|取消掉|取消这|取消那|不要这|不要那)/.test(t)) return "delete";
  if (/(?:暂停|停用|禁用|先关掉|先关闭|暂时关)/.test(t)) return "pause";
  if (/(?:恢复|重新启用|重新开启|启用这|启用那|打开这|打开那)/.test(t)) return "resume";
  return null;
}

function bigramOverlap(a: string, b: string): number {
  const norm = (s: string) => s.toLowerCase().replace(/[\s，,。！!？?「」"“”'’、：:（）()·—-]+/g, "");
  const sa = norm(a);
  const sb = norm(b);
  if (sa.length < 2 || sb.length < 2) return 0;
  const gramsA = new Set<string>();
  for (let i = 0; i < sa.length - 1; i++) gramsA.add(sa.slice(i, i + 2));
  let hit = 0;
  const seen = new Set<string>();
  for (let i = 0; i < sb.length - 1; i++) {
    const g = sb.slice(i, i + 2);
    if (gramsA.has(g) && !seen.has(g)) { seen.add(g); hit++; }
  }
  return hit / Math.max(1, Math.min(gramsA.size, sb.length - 1));
}

export async function matchScenesForManagement(
  userText: string,
  scenes: readonly SmartSceneRule[],
  judge?: JudgeChat,
): Promise<SmartSceneRule[]> {
  if (!scenes.length) return [];
  if (judge) {
    const catalog = scenes
      .map((s) => `- id=${s.id} | 名称=${s.name} | 状态=${s.enabled ? "启用" : "暂停"} | 动作=${s.actions.map((a) => `${a.alias}·${a.service}`).join("、")} | 说明=${s.description || ""}`)
      .join("\n");
    const raw = await judge({
      system: [
        "你是智能家居场景管理路由器。用户想删除、暂停或恢复已保存的自动化规则。",
        "根据用户的话，从下方已保存规则清单里挑出**明确指代**的那条（或几条）规则的 id。",
        "严格约束：",
        "1. 只能返回清单里真实存在的 id；",
        "2. 如果用户的描述（例如目标设备或触发条件）和清单里任何一条都不相符，必须返回 {\"ids\": []}，绝不要张冠李戴选错设备（例如用户说删「关充电站屏幕」的规则，绝对不能选「自动关床头灯」的规则！）；",
        "3. 只输出 JSON：{\"ids\": [\"scene_xxx\"]}",
      ].join("\n"),
      user: `用户的话：${userText}\n\n已保存规则清单：\n${catalog}`,
      maxTokens: 180,
      temperature: 0,
      json: true,
    }).catch(() => "");
    try {
      const m = raw.match(/\{[\s\S]*\}/);
      if (m) {
        const parsed = JSON.parse(m[0]) as { ids?: unknown };
        if (Array.isArray(parsed.ids)) {
          const idSet = new Set(parsed.ids.map((x) => String(x)));
          return scenes.filter((s) => idSet.has(s.id));
        }
      }
    } catch {  }
  }
  const scored = scenes
    .map((s) => {
      const targetText = `${s.name} ${s.actions.map((a) => a.alias).join(" ")}`;
      const score = Math.max(bigramOverlap(userText, s.name), bigramOverlap(userText, targetText));
      const devHints = ["充电站", "床头灯", "台灯", "副屏", "空调", "风扇", "人体感应"];
      const mentioned = devHints.filter((d) => userText.includes(d));
      const devConflict = mentioned.length > 0 && !mentioned.some((d) => targetText.includes(d) || (s.description || "").includes(d));
      return { scene: s, score: devConflict ? 0 : score };
    })
    .filter((x) => x.score >= 0.45)
    .sort((a, b) => b.score - a.score);
  return scored.length ? [scored[0].scene] : [];
}
