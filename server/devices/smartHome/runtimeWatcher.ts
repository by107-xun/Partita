import type { MetaAmbientLightCandidate } from "../../goals/metaAutonomy";
import type { JudgeChat } from "../../judge/JudgeChat";
import { verifyOwnerFace } from "../../ownerFace";
import { privacyOn } from "../../privacy";
import { applyDeskControl, buildDeskLiveDeviceSnapshot, DESK_DEVICE_KEY, DESK_MODE_LABELS, normalizeDeskMode } from "../deskControl";
import { executeDeviceActionWithReadback } from "../deviceActions";
import { analyzeDeviceTelemetry } from "../deviceDecoders";
import { recordDeviceFailure, recordDeviceOffline, recordDeviceSuccess, shouldSuppressAutoAction } from "../deviceResilience";
import { DEFAULT_DESK_AREA, formatEnvStateLine, getEnvironmentState, inferAreaFromText, noteAreaIlluminance, noteAreaPresence, noteCameraAmbientLuma, noteHomePresence, noteSeatPresence, noteSeatProbeMiss, onEnvStateSignificantChange, requestFastPresenceProbe } from "../envState";
import { getFreshDeviceTelemetry } from "../manifest";
import { executeBridgeAction, listProtocolBridges } from "../protocolBridge";
import { discoverHabitProposals, isEntityManuallyOverridden, isPartitaEcho, markPartitaDeviceAction, noteManualDeviceOverride, recordDeviceHabitEvent } from "../smartHabits";
import type { FuzzyPlannedAction, SmartHomeLiveDevice, SmartHomeLiveEntity } from "../smartHomeFuzzy";
import { evaluateAutoScenes, markSceneTriggered, noteLightTurnedOff, noteLightTurnedOn } from "../smartScenes";
import os from "node:os";
import { WebSocket } from "ws";
import { INTERNAL_ENTITY_SUMMARY_RE, activeClient, formatEntityReading, formatSmartHomeUserNotice, getSmartHomeHubConfig, isLocalHubUrl, loadStore, resolveAdoptedDeviceArea } from "./haClient";
import { AREA_CAMERA_PROBE_COOLDOWN_MS, CAMERA_TEXT_CUE_RE, MULTI_TURN_TTL_MS, READBACK_DELAY_MS, SUPPORTED_DOMAINS, inFlightAreaCameraProbes, lastAreaCameraProbeAt, lastCameraDeviceProbeDiag, sh, sleep } from "./state";
import type { AdoptedSmartDevice, CameraFaceProbeDiag, HaEntityState, PendingControlConfirm, SmartDomain } from "./types";

export async function actSmartDeviceStructured(params: {
  deviceKey: string;
  action: "turn_on" | "turn_off" | "set_brightness" | "set_color_temp" | "set_rgb" | "set_number" | "select_option" | "toggle_switch";
  entityId?: string;
  brightnessPct?: number;
  colorTempKelvin?: number;
  rgbColor?: [number, number, number];
  value?: number;
  option?: string;
  on?: boolean;
  now?: number;
}): Promise<{ ok: boolean; reply: string }> {
  const now = params.now ?? Date.now();
  if (params.deviceKey === DESK_DEVICE_KEY) {
    const targetMode =
      params.action === "select_option" && params.option
        ? normalizeDeskMode(params.option)
        : params.action === "turn_off" || (params.action === "toggle_switch" && params.on === false)
          ? "blackout"
          : "normal";
    if (!targetMode) return { ok: false, reply: "不支持的副屏显示模式。" };
    const r = await applyDeskControl({ mode: targetMode }, now);
    return { ok: r.ok, reply: formatSmartHomeUserNotice(`已把「桌面副屏」${r.label}（${r.message}）`) };
  }
  const dev = loadStore().adopted.find((d) => d.deviceKey === params.deviceKey);
  if (!dev) return { ok: false, reply: "未找到已接管的设备。" };

  if (params.action === "set_number" || params.action === "select_option" || params.action === "toggle_switch") {
    const targetEid = String(params.entityId ?? "").trim();
    if (!targetEid || !dev.entityIds.includes(targetEid)) {
      return { ok: false, reply: "未找到该设备下对应的可控制子实体。" };
    }
    const domain = targetEid.split(".")[0] as SmartDomain;
    if (params.action === "set_number" && domain === "number" && typeof params.value === "number" && Number.isFinite(params.value)) {
      const reply = await runConfirmedControl({
        deviceKey: dev.deviceKey,
        alias: dev.alias,
        entityId: targetEid,
        domain: "number",
        service: "set_value",
        serviceData: { value: params.value },
        actionLabel: `数值调到 ${params.value}`,
        expectedDesc: `${params.value}`,
        askedAt: now,
      }, now);
      return { ok: reply.includes("已回读核实"), reply: formatSmartHomeUserNotice(reply) };
    }
    if (params.action === "select_option" && domain === "select" && typeof params.option === "string" && params.option.trim()) {
      const opt = params.option.trim();
      const reply = await runConfirmedControl({
        deviceKey: dev.deviceKey,
        alias: dev.alias,
        entityId: targetEid,
        domain: "select",
        service: "select_option",
        serviceData: { option: opt },
        actionLabel: `切换为「${opt}」`,
        expectedDesc: opt,
        askedAt: now,
      }, now);
      return { ok: reply.includes("已回读核实"), reply: formatSmartHomeUserNotice(reply) };
    }
    if (params.action === "toggle_switch" && domain === "switch" && typeof params.on === "boolean") {
      const service = params.on ? "turn_on" : "turn_off";
      const reply = await runConfirmedControl({
        deviceKey: dev.deviceKey,
        alias: dev.alias,
        entityId: targetEid,
        domain: "switch",
        service,
        serviceData: {},
        actionLabel: params.on ? "打开开关" : "关闭开关",
        expectedDesc: params.on ? "开启" : "关闭",
        askedAt: now,
      }, now);
      return { ok: reply.includes("已回读核实"), reply: formatSmartHomeUserNotice(reply) };
    }
    return { ok: false, reply: "控制参数与子实体类型不匹配。" };
  }

  const entityId = pickPrimaryEntity(dev, dev.domains.includes("light") ? "light" : dev.domains.includes("switch") ? "switch" : undefined);
  const domain = entityId.split(".")[0] as SmartDomain;
  const service = params.action === "turn_off" ? "turn_off" : "turn_on";
  const serviceData: Record<string, unknown> = {};
  let actionLabel = service === "turn_off" ? "关闭" : "打开";
  let expectedDesc = service === "turn_off" ? "关闭" : "开启";
  if (params.action === "set_brightness" && typeof params.brightnessPct === "number") {
    const pct = Math.max(1, Math.min(100, Math.round(params.brightnessPct)));
    serviceData.brightness_pct = pct;
    actionLabel = `亮度调到 ${pct}%`;
    expectedDesc = `亮度 ${pct}%`;
  } else if (params.action === "set_color_temp" && typeof params.colorTempKelvin === "number") {
    const k = Math.max(1500, Math.min(7000, Math.round(params.colorTempKelvin)));
    serviceData.color_temp_kelvin = k;
    actionLabel = `色温调到 ${k}K`;
    expectedDesc = `色温 ${k}K`;
  } else if (params.action === "set_rgb" && Array.isArray(params.rgbColor) && params.rgbColor.length === 3) {
    serviceData.rgb_color = params.rgbColor.map((n) => Math.max(0, Math.min(255, Math.round(n))));
    actionLabel = "切换彩光";
    expectedDesc = "彩光模式";
  }
  const reply = await runConfirmedControl({
    deviceKey: dev.deviceKey,
    alias: dev.alias,
    entityId,
    domain,
    service,
    serviceData,
    actionLabel,
    expectedDesc,
    askedAt: now,
  }, now);
  return { ok: reply.includes("已回读核实"), reply: formatSmartHomeUserNotice(reply) };
}

export function findAdoptedDevice(text: string, now: number): { dev: AdoptedSmartDevice; fromMultiTurn: boolean } | null {
  const adopted = loadStore().adopted;
  if (!adopted.length) return null;
  const lower = text.toLowerCase();

  let best: { dev: AdoptedSmartDevice; score: number } | null = null;
  for (const d of adopted) {
    for (const a of [d.alias, ...d.aliases]) {
      const k = a.trim().toLowerCase();
      if (k && lower.includes(k) && (!best || k.length > best.score)) {
        best = { dev: d, score: k.length };
      }
    }
  }
  if (best) return { dev: best.dev, fromMultiTurn: false };

  if (/灯|亮度|色温|暖光|冷光|白光|彩光/.test(text)) {
    const lights = adopted.filter((d) => d.domains.includes("light"));
    if (lights.length === 1) return { dev: lights[0], fromMultiTurn: false };
  }
  if (/功率|多少瓦|几瓦|电流|电压|用电/.test(text)) {
    const sensors = adopted.filter((d) => d.domains.includes("sensor"));
    if (sensors.length === 1) return { dev: sensors[0], fromMultiTurn: false };
  }
  if (/插座|开关|充电站|桌充|断电/.test(text)) {
    const switches = adopted.filter((d) => d.domains.includes("switch"));
    if (switches.length === 1) return { dev: switches[0], fromMultiTurn: false };
  }

  if (sh.lastControlled && now - sh.lastControlled.at <= MULTI_TURN_TTL_MS) {
    const hit = adopted.find((d) => d.deviceKey === sh.lastControlled!.deviceKey);
    if (hit) return { dev: hit, fromMultiTurn: true };
  }
  return null;
}

export function pickPrimaryEntity(dev: AdoptedSmartDevice, preferDomain?: SmartDomain): string {
  if (preferDomain) {
    const hit = dev.entityIds.find((e) => e.startsWith(`${preferDomain}.`));
    if (hit) return hit;
  }
  return (
    dev.entityIds.find((e) => e.startsWith("light.")) ??
    dev.entityIds.find((e) => e.startsWith("switch.")) ??
    dev.entityIds.find((e) => e.startsWith("climate.")) ??
    dev.entityIds.find((e) => e.startsWith("fan.")) ??
    dev.entityIds[0]
  );
}

const SMART_HOME_NATURAL_REPLY_HINT =
  "直接用一句简短自然的口语应一声办好了（如「关好了」「灯开了」「调暗到40%了」）；严禁说出「读回来/回读/实际状态/读回结果」等系统词，也不要重复说两遍开着或关着。";
const SMART_HOME_POWER_WARN_REPLY_HINT =
  "直接用一句简短自然的口语应一声办好了，并顺口提醒一句目前功率为 0W 可能还没插线；严禁说出「读回来/回读/实际状态/读回结果」等系统词，也不要重复说两遍开着或关着。";
const SMART_HOME_BATCH_REPLY_HINT =
  "直接用一句简短自然的口语汇总办好了（如有功率 0W 疑似未插线或某项未成功，顺口如实提醒一句）；严禁说出「读回来/回读/实际状态/读回结果」等系统词，也不要逐个重复说开着或关着。";

function extractExtraObservedDetail(
  cmd: Pick<PendingControlConfirm, "actionLabel" | "expectedDesc" | "service" | "domain">,
  observedRaw?: string,
): string {
  const obs = String(observedRaw || "").trim();
  if (!obs) return "";
  if (cmd.service === "turn_off") {
    if (/^(?:关闭|已关闭|off)$/i.test(obs) || /[：:]\s*(?:关闭|已关闭|off)$/i.test(obs)) return "";
  }
  if (cmd.service === "turn_on") {
    if (/^(?:开启|已开启|打开|on)$/i.test(obs) || /[：:]\s*(?:开启|已开启|打开|on)$/i.test(obs)) return "";
  }
  if (obs === cmd.actionLabel || obs === cmd.expectedDesc || cmd.actionLabel.includes(obs)) return "";
  if (cmd.domain === "light" && cmd.service === "turn_on") {
    const parts = obs
      .split(/[，,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((p) => !/^(?:开启|已开启|打开)$/i.test(p))
      .filter((p) => !cmd.actionLabel.includes(p))
      .filter((p) => {
        const numToken = /(\d+(?:\.\d+)?\s*(?:%|K))/.exec(p)?.[1];
        return !numToken || (!cmd.actionLabel.includes(numToken.replace(/\s+/g, "")) && !cmd.actionLabel.includes(numToken));
      });
    if (/%/.test(cmd.actionLabel)) {
      return parts.filter((p) => /亮度|%/.test(p)).join("，");
    }
    if (/K\b/.test(cmd.actionLabel)) {
      return parts.filter((p) => /色温|K\b/.test(p)).join("，");
    }
    return parts.join("，");
  }
  return obs;
}

export async function runConfirmedControl(
  cmd: PendingControlConfirm,
  now: number,
  opts: { recordHabit?: boolean; fromAutoScene?: boolean; includeReplyHint?: boolean } = {},
): Promise<string> {
  const withHint = opts.includeReplyHint !== false && !opts.fromAutoScene;
  if (opts.fromAutoScene && cmd.deviceKey !== DESK_DEVICE_KEY) {
    const guard = shouldSuppressAutoAction(cmd.deviceKey, now);
    if (guard.suppress) {
      return `【智能家居·设备离线冷却已静默跳过】「${cmd.alias}」（${guard.reason ?? "退避中"}）。`;
    }
  }
  if (cmd.deviceKey.startsWith("bridge:")) {
    const actionId = cmd.service === "select_option" ? String(cmd.serviceData.option ?? "") : cmd.service;
    const r = await executeBridgeAction(cmd.deviceKey, actionId, cmd.serviceData, { now, fromAutoScene: opts.fromAutoScene === true });
    if (r.skippedOffline) return `【智能家居·设备离线冷却已静默跳过】「${cmd.alias}」（${r.message}）。`;
    if (!r.ok) return `【智能家居·执行未成功】尝试操作「${cmd.alias}」失败：${r.message}。`;
    return `【智能家居·已回读核实】${r.message}。${withHint ? SMART_HOME_NATURAL_REPLY_HINT : ""}`;
  }
  if (cmd.deviceKey === DESK_DEVICE_KEY) {
    const optMode = cmd.service === "select_option" ? normalizeDeskMode(String(cmd.serviceData.option ?? "")) : null;
    const mode = optMode ?? (cmd.service === "turn_off" ? "blackout" : "normal");
    const r = await applyDeskControl({ mode, fromAutoScene: opts.fromAutoScene === true }, now);
    if (!r.ok) {
      recordDeviceFailure(DESK_DEVICE_KEY, r.message, now);
      return `【智能家居·执行未成功】尝试把「桌面副屏」${r.label}失败：${r.message}。请如实告诉用户没控成及原因，绝不假装成功。`;
    }
    if (r.skippedOffline) {
      recordDeviceOffline(DESK_DEVICE_KEY, "副屏未连接", now, 60_000);
      return `【智能家居·副屏未连已静默同步】「桌面副屏」${r.label}。`;
    }
    recordDeviceSuccess(DESK_DEVICE_KEY, now);
    const deskDetail = r.message && !r.message.includes(DESK_MODE_LABELS[r.state.mode]) ? `（${DESK_MODE_LABELS[r.state.mode]}，${r.message}）` : r.message ? `（${r.message}）` : "";
    return `【智能家居·已回读核实】已把「桌面副屏」${r.label}${deskDetail}。${withHint ? SMART_HOME_NATURAL_REPLY_HINT : ""}`;
  }
  const client = activeClient();
  const delay = sh.customDelayMs ?? READBACK_DELAY_MS;
  markPartitaDeviceAction(cmd.entityId, now);
  const res = await executeDeviceActionWithReadback({
    card: { id: `smarthome.${cmd.deviceKey}`, name: cmd.alias },
    actionName: cmd.actionLabel,
    expectedDesc: cmd.expectedDesc,
    execute: async () => {
      const before = await client.getState(cmd.entityId);
      if (before && (before.state === "unavailable" || before.state === "unknown")) {
        return { ok: false, detail: `设备「${cmd.alias}」当前离线（${before.state}，可能断电了）` };
      }
      const ok = await client.callService(cmd.domain, cmd.service, { entity_id: cmd.entityId, ...cmd.serviceData });
      return { ok, detail: ok ? "ok" : "中枢返回失败" };
    },
    readback: async () => {
      if (delay > 0) await sleep(delay);
      const after = await client.getState(cmd.entityId);
      if (!after || after.state === "unavailable" || after.state === "unknown") {
        return { matched: false, observed: "离线（unavailable）" };
      }
      const observed = formatEntityReading(after);
      if (cmd.service === "select_option") {
        const want = String(cmd.serviceData.option ?? "");
        return { matched: Boolean(want) && after.state === want, observed };
      }
      if (cmd.service === "set_value") {
        const want = Number(cmd.serviceData.value);
        const got = Number(after.state);
        return { matched: Number.isFinite(want) && Number.isFinite(got) && Math.abs(got - want) <= 1, observed };
      }
      if (cmd.service === "turn_off") {
        return { matched: after.state === "off", observed };
      }
      if (cmd.service === "turn_on") {
        if (after.state !== "on") return { matched: false, observed };
        if (typeof cmd.serviceData.brightness_pct === "number" && typeof after.attributes.brightness === "number") {
          const gotPct = Math.round((after.attributes.brightness / 255) * 100);
          return { matched: Math.abs(gotPct - cmd.serviceData.brightness_pct) <= 10, observed };
        }
        if (typeof cmd.serviceData.color_temp_kelvin === "number" && typeof after.attributes.color_temp_kelvin === "number") {
          const gotK = Math.round(after.attributes.color_temp_kelvin);
          return { matched: Math.abs(gotK - cmd.serviceData.color_temp_kelvin) <= 400, observed };
        }
        return { matched: true, observed };
      }
      return { matched: true, observed };
    },
  });

  if (res.ok) {
    recordDeviceSuccess(cmd.deviceKey, now);
    if (!opts.fromAutoScene) {
      sh.lastControlled = { deviceKey: cmd.deviceKey, at: now };
    }
    let powerHint = "";
    const isPowerAct = (cmd.domain === "switch" && cmd.service === "turn_on")
      || cmd.domain === "select"
      || cmd.domain === "number";
    if (isPowerAct) {
      const dev = loadStore().adopted.find((d) => d.deviceKey === cmd.deviceKey);
      const powerSensorIds = (dev?.entityIds ?? []).filter((e) => e.startsWith("sensor.") && /power|watt|功率/i.test(e));
      if (powerSensorIds.length) {
        try {
          const readings: Array<{ name: string; val: number; unit: string }> = [];
          for (const pid of powerSensorIds.slice(0, 3)) {
            const st = await client.getState(pid);
            if (!st || st.state === "unavailable" || st.state === "unknown") continue;
            const val = Number(st.state);
            if (!Number.isFinite(val)) continue;
            const unit = typeof st.attributes.unit_of_measurement === "string" ? st.attributes.unit_of_measurement : "W";
            const name = typeof st.attributes.friendly_name === "string" ? st.attributes.friendly_name : pid;
            readings.push({ name, val, unit });
          }
          if (readings.length) {
            const maxW = Math.max(...readings.map((r) => r.val));
            if (maxW <= 0.5) {
              powerHint = `（当前功率 ${readings.map((r) => `${r.val}${r.unit}`).join("/")}，目前似乎还没插线或设备未取电）`;
            } else {
              powerHint = `（当前实时功率 ${readings.map((r) => `${r.val}${r.unit}`).join("/")}）`;
            }
          }
        } catch {  }
      }
    }
    if (opts.recordHabit !== false) {
      recordDeviceHabitEvent({
        deviceKey: cmd.deviceKey,
        entityId: cmd.entityId,
        alias: cmd.alias,
        domain: cmd.domain,
        action: cmd.service,
        params: cmd.serviceData,
        env: getEnvironmentState(now),
        now,
      });
    }
    const extraDetail = extractExtraObservedDetail(cmd, res.observedState);
    const detailPart = extraDetail ? `（当前${extraDetail}）` : "";
    const replyHint = withHint
      ? (powerHint.includes("还没插线") ? SMART_HOME_POWER_WARN_REPLY_HINT : SMART_HOME_NATURAL_REPLY_HINT)
      : "";
    return `【智能家居·已回读核实】已把「${cmd.alias}」${cmd.actionLabel}${detailPart}${powerHint}。${replyHint}`;
  }
  if (/离线|unavailable/i.test(res.detail || "")) {
    recordDeviceOffline(cmd.deviceKey, res.detail || "设备离线", now);
  } else {
    recordDeviceFailure(cmd.deviceKey, res.detail || "执行未成功", now);
  }
  return `【智能家居·执行未成功】尝试把「${cmd.alias}」${cmd.actionLabel}失败：${res.detail}。请如实告诉用户没控成及原因，绝不假装成功。`;
}

let lastGoodSnapshotsByKey = new Map<string, SmartHomeLiveDevice>();

export async function buildLiveDeviceSnapshots(adopted: readonly AdoptedSmartDevice[]): Promise<SmartHomeLiveDevice[]> {
  const buildBridgeSnaps = (): SmartHomeLiveDevice[] => {
    if (sh.customClient) return [];
    const now = Date.now();
    const snaps: SmartHomeLiveDevice[] = [];
    for (const b of listProtocolBridges()) {
      if (!b.enabled || !b.actions.length) continue;
      const telem = getFreshDeviceTelemetry(b.id, now);
      const safeId = b.id.replace(/[^a-zA-Z0-9_]+/g, "_");
      const entities: SmartHomeLiveEntity[] = [
        {
          entityId: `select.bridge_${safeId}`,
          domain: "select",
          friendlyName: `${b.name} 动作（${b.actions.map((a) => `${a.id}=${a.name}`).join(" / ")}）`,
          state: telem ? String(telem.readings.on ?? telem.readings.state ?? "ready") : "offline",
          options: b.actions.map((a) => a.id),
        },
      ];
      for (const inp of b.inputs) {
        entities.push({
          entityId: `sensor.bridge_${safeId}_${inp.id}`,
          domain: "sensor",
          friendlyName: inp.label,
          state: telem && telem.readings[inp.id] !== undefined ? String(telem.readings[inp.id]) : "unknown",
          ...(inp.unit ? { unit: inp.unit } : {}),
        });
      }
      snaps.push({
        deviceKey: b.id,
        alias: b.name,
        ...(b.location ? { purpose: `${b.location} · 通用协议设备` } : { purpose: "通用协议设备" }),
        riskTier: "normal",
        entities,
      });
    }
    return snaps;
  };
  const deskOnly = async (): Promise<SmartHomeLiveDevice[]> => {
    if (sh.customClient) return [];
    const deskSnap = await buildDeskLiveDeviceSnapshot().catch(() => null);
    return [...(deskSnap ? [deskSnap] : []), ...buildBridgeSnaps()];
  };
  if (!adopted.length) return deskOnly();
  const { url, tokenSet } = getSmartHomeHubConfig();
  if (privacyOn() && !isLocalHubUrl(url)) return deskOnly();
  if (!sh.customClient && !tokenSet) return deskOnly();
  const client = activeClient();
  let allStates: HaEntityState[] = [];
  try {
    allStates = await client.listStates();
  } catch {
    return adopted
      .map((d) => lastGoodSnapshotsByKey.get(d.deviceKey) ?? ({
        deviceKey: d.deviceKey,
        alias: d.alias,
        ...(d.purpose ? { purpose: d.purpose } : {}),
        riskTier: d.riskTier,
        entities: d.entityIds
          .filter((eid) => !INTERNAL_ENTITY_SUMMARY_RE.test(eid))
          .map((eid) => ({ entityId: eid, domain: eid.split(".")[0] as SmartDomain, friendlyName: eid, state: "unknown" }))
          .filter((e) => SUPPORTED_DOMAINS.has(e.domain)),
      }))
      .filter((d) => d.entities.length > 0);
  }
  const byId = new Map(allStates.map((s) => [s.entity_id, s]));
  const out: SmartHomeLiveDevice[] = [];
  for (const dev of adopted) {
    const matchedStates = dev.entityIds.map((id) => byId.get(id)).filter((s): s is HaEntityState => Boolean(s));
    const analysis = analyzeDeviceTelemetry(matchedStates);
    const hiddenIds = new Set([...analysis.consumedEntityIds, ...analysis.opaqueEntityIds]);
    const entities: SmartHomeLiveEntity[] = [];
    for (const eid of dev.entityIds) {
      if (hiddenIds.has(eid) || INTERNAL_ENTITY_SUMMARY_RE.test(eid)) continue;
      const st = byId.get(eid);
      if (!st) continue;
      const domain = eid.split(".")[0] as SmartDomain;
      if (!SUPPORTED_DOMAINS.has(domain)) continue;
      const a = st.attributes || {};
      const friendlyName = typeof a.friendly_name === "string" && a.friendly_name.trim() ? a.friendly_name.trim() : eid;
      const item: SmartHomeLiveEntity = {
        entityId: eid,
        domain,
        friendlyName,
        state: String(st.state ?? "unknown"),
      };
      if (domain === "light") {
        const modes = Array.isArray(a.supported_color_modes) ? a.supported_color_modes.map(String) : [];
        if (typeof a.brightness === "number") item.brightnessPct = Math.round((a.brightness / 255) * 100);
        if (typeof a.color_temp_kelvin === "number") item.colorTempKelvin = Math.round(a.color_temp_kelvin);
        item.minKelvin = typeof a.min_color_temp_kelvin === "number" ? Math.round(a.min_color_temp_kelvin) : 1700;
        item.maxKelvin = typeof a.max_color_temp_kelvin === "number" ? Math.round(a.max_color_temp_kelvin) : 6500;
        item.supportsColorTemp = modes.includes("color_temp") || typeof a.color_temp_kelvin === "number" || typeof a.min_color_temp_kelvin === "number";
        item.supportsRgb = modes.some((m) => /rgb|hs|xy/.test(m));
      } else if (domain === "select" && Array.isArray(a.options)) {
        item.options = a.options.map(String);
      } else if (domain === "number") {
        if (typeof a.min === "number") item.min = a.min;
        if (typeof a.max === "number") item.max = a.max;
        if (typeof a.step === "number") item.step = a.step;
        if (typeof a.unit_of_measurement === "string") item.unit = a.unit_of_measurement;
      } else if (domain === "sensor" && typeof a.unit_of_measurement === "string") {
        item.unit = a.unit_of_measurement;
      }
      entities.push(item);
    }
    const decodedSummary = analysis.decoded.length
      ? analysis.decoded.map((d) => `${d.label}:${d.summary}`).join("；")
      : undefined;
    if (entities.length) {
      const snap: SmartHomeLiveDevice = {
        deviceKey: dev.deviceKey,
        alias: dev.alias,
        ...(dev.purpose ? { purpose: dev.purpose } : {}),
        riskTier: dev.riskTier,
        ...(decodedSummary ? { decodedSummary } : {}),
        entities,
      };
      lastGoodSnapshotsByKey.set(dev.deviceKey, snap);
      out.push(snap);
    }
  }
  if (!sh.customClient) {
    const deskSnap = await buildDeskLiveDeviceSnapshot().catch(() => null);
    if (deskSnap) out.push(deskSnap);
    out.push(...buildBridgeSnaps());
  }
  return out;
}

export async function runBatchControls(
  actions: readonly FuzzyPlannedAction[],
  now: number,
  opts: { recordHabit?: boolean; fromAutoScene?: boolean; includeReplyHint?: boolean } = {},
): Promise<string> {
  const results: string[] = [];
  for (const act of actions) {
    const line = await runConfirmedControl({ ...act, askedAt: now }, now, {
      includeReplyHint: false,
      recordHabit: opts.recordHabit,
      fromAutoScene: opts.fromAutoScene,
    });
    results.push(line);
  }
  if (opts.includeReplyHint !== false && !opts.fromAutoScene && results.some((r) => r.includes("已回读核实"))) {
    results.push(SMART_HOME_BATCH_REPLY_HINT);
  }
  return results.join("\n");
}

export async function pickMetaAmbientLightCandidate(now = Date.now()): Promise<MetaAmbientLightCandidate | null> {
  const adopted = loadStore().adopted.filter((d) => d.domains.includes("light"));
  if (!adopted.length) return null;
  const snapshots = await buildLiveDeviceSnapshots(adopted);
  for (const dev of snapshots) {
    for (const e of dev.entities) {
      if (e.domain !== "light" || e.state !== "on") continue;
      if (isEntityManuallyOverridden(e.entityId, now)) continue;
      return {
        deviceKey: dev.deviceKey,
        entityId: e.entityId,
        alias: dev.alias,
        state: e.state,
        brightnessPct: e.brightnessPct,
        colorTempKelvin: e.colorTempKelvin,
        minKelvin: e.minKelvin,
        maxKelvin: e.maxKelvin,
        supportsColorTemp: e.supportsColorTemp,
        manuallyTouchedRecently: false,
      };
    }
  }
  return null;
}

export async function callSmartHomeServiceDirect(
  domain: string,
  service: string,
  data: Record<string, unknown>,
  now = Date.now(),
): Promise<boolean> {
  const eid = typeof data.entity_id === "string" ? data.entity_id : "";
  if (eid) markPartitaDeviceAction(eid, now);
  try {
    return await activeClient().callService(domain, service, data);
  } catch {
    return false;
  }
}

let watcherTimer: ReturnType<typeof setInterval> | null = null;
let watcherSoonTimer: ReturnType<typeof setTimeout> | null = null;
let unsubEnvChange: (() => void) | null = null;
let watcherInFlight = false;
let lastWatcherPollAt = 0;
let haEventWs: WebSocket | null = null;
let haWsReconnectTimer: ReturnType<typeof setTimeout> | null = null;

const STALE_PROBE_MAX_AGE_MS = 25_000;

export async function handleOfflinePresenceProbe(
  luma: number,
  imageDataUrl: string,
  now: number,
  capturedAt?: number,
): Promise<{
  envSummary: string;
  band: string;
  seatState: string;
}> {
  const sampleAt = typeof capturedAt === "number" && Number.isFinite(capturedAt)
    && capturedAt > now - 10 * 60_000 && capturedAt <= now + 5_000
    ? Math.min(capturedAt, now)
    : now;
  const staleBacklog = now - sampleAt > STALE_PROBE_MAX_AGE_MS;

  if (!privacyOn() && !staleBacklog) {
    if (imageDataUrl && imageDataUrl.startsWith("data:image/")) {
      const face = await verifyOwnerFace(imageDataUrl).catch(() => null);
      if (face && !privacyOn() && (!sh.lastProbeDiag || sampleAt >= sh.lastProbeDiag.at)) {
        sh.lastProbeDiag = {
          at: sampleAt,
          luma,
          verdict: face.verdict,
          faceCount: face.faceCount,
          ...(typeof face.score === "number" ? { score: face.score } : {}),
          reason: face.reason,
          ...(face.diag ? { diag: { ...face.diag } } : {}),
        };
        if (face.verdict === "owner") {
          noteSeatPresence("owner", sampleAt, "camera_face");
        } else if (face.verdict === "other" || face.verdict === "known") {
          noteSeatPresence("other", sampleAt, "camera_face", face.matchedPersonName || "陌生人", { knownPerson: face.verdict === "known" });
        } else if (face.faceCount === 0 && face.reason === "no_clear_face") {
          noteSeatProbeMiss(sampleAt);
        }
      }
    }
    if (Number.isFinite(luma) && !privacyOn()) {
      noteCameraAmbientLuma(luma, sampleAt);
    }
  }
  const env = getEnvironmentState(now);
  return {
    envSummary: formatEnvStateLine(env),
    band: env.ambientLight.band,
    seatState: env.seat.state,
  };
}

function activeFaceVerifier(): typeof verifyOwnerFace {
  return sh.customFaceVerifier ?? verifyOwnerFace;
}

export async function probeSmartCameraFace(
  deviceKey: string,
  now = Date.now(),
  opts: { trigger?: "event" | "manual" } = {},
): Promise<{
  ok: boolean;
  message: string;
  area?: string;
  verdict?: string;
  faceCount?: number;
  matchedPersonName?: string;
  reason?: string;
}> {
  const trigger = opts.trigger ?? "manual";
  if (privacyOn()) {
    return { ok: false, message: "当前处于隐私模式，已暂停摄像头抓拍核验。", reason: "privacy_on" };
  }
  const s = loadStore();
  const dev = s.adopted.find((d) => d.deviceKey === deviceKey);
  if (!dev) return { ok: false, message: "未找到该已接管设备。", reason: "not_found" };
  const cameraEid = dev.entityIds.find((id) => id.startsWith("camera."));
  if (!cameraEid) return { ok: false, message: `「${dev.alias}」没有可用的摄像头画面实体。`, reason: "no_camera_entity" };
  const area = resolveAdoptedDeviceArea(dev);
  if (area === "未分配") {
    return { ok: false, message: `请先为「${dev.alias}」指定所属房间区域，再进行人脸核验。`, area, reason: "area_unassigned" };
  }
  if (trigger === "event" && !dev.faceRecognitionEnabled) {
    return { ok: false, message: "该摄像头未开启事件人脸核验。", area, reason: "disabled" };
  }
  const client = activeClient();
  if (!client.getCameraSnapshot) {
    return { ok: false, message: "当前智能家居连接不支持快照抓取。", area, reason: "no_snapshot_client" };
  }
  const dataUrl = await client.getCameraSnapshot(cameraEid).catch(() => null);
  if (!dataUrl || !dataUrl.startsWith("data:image/")) {
    const diag: CameraFaceProbeDiag = {
      at: now,
      area,
      verdict: "error",
      faceCount: 0,
      reason: "snapshot_failed",
      trigger,
    };
    lastCameraDeviceProbeDiag.set(dev.deviceKey, diag);
    return { ok: false, message: `未能从「${dev.alias}」拉取实时快照（请检查摄像头是否在线）。`, area, verdict: "error", reason: "snapshot_failed" };
  }
  const face = await activeFaceVerifier()(dataUrl).catch(() => null);
  if (!face || privacyOn()) {
    return { ok: false, message: "离线人脸核验未返回结果。", area, reason: "verify_failed" };
  }
  const diag: CameraFaceProbeDiag = {
    at: now,
    area,
    verdict: face.verdict,
    faceCount: face.faceCount,
    ...(face.matchedPersonName ? { matchedPersonName: face.matchedPersonName } : {}),
    reason: face.reason,
    trigger,
  };
  lastCameraDeviceProbeDiag.set(dev.deviceKey, diag);
  if (face.verdict === "owner") {
    noteAreaPresence(area, "owner", now, "camera_face", "主人", { knownPerson: true, hasCamera: true });
    return {
      ok: true,
      message: `「${dev.alias}」（${area}）识别到主人本人，已更新本区域状态。`,
      area,
      verdict: face.verdict,
      faceCount: face.faceCount,
      matchedPersonName: "主人",
      reason: face.reason,
    };
  }
  if (face.verdict === "known" || face.verdict === "other") {
    const label = face.matchedPersonName || (face.verdict === "known" ? "已知好友" : "访客");
    noteAreaPresence(area, "other", now, "camera_face", label, { knownPerson: face.verdict === "known", hasCamera: true });
    return {
      ok: true,
      message: face.verdict === "known"
        ? `「${dev.alias}」（${area}）识别到好友「${label}」，已更新本区域状态。`
        : `「${dev.alias}」（${area}）检测到画面有人（未匹配本人或资料卡好友）。`,
      area,
      verdict: face.verdict,
      faceCount: face.faceCount,
      matchedPersonName: label,
      reason: face.reason,
    };
  }
  return {
    ok: true,
    message: `「${dev.alias}」（${area}）已抓拍成功，画面中暂未检测到清晰正脸（保留原传感器在场状态）。`,
    area,
    verdict: face.verdict,
    faceCount: face.faceCount,
    reason: face.reason,
  };
}

function triggerAreaCameraFaceProbe(area: string, now: number): void {
  if (!area || area === "未分配" || privacyOn()) return;
  const s = loadStore();
  const cam = s.adopted.find(
    (d) =>
      d.faceRecognitionEnabled === true
      && d.domains.includes("camera")
      && d.entityIds.some((id) => id.startsWith("camera."))
      && resolveAdoptedDeviceArea(d) === area,
  );
  if (!cam) return;
  const lastAt = lastAreaCameraProbeAt.get(area) ?? 0;
  if (now - lastAt < AREA_CAMERA_PROBE_COOLDOWN_MS) return;
  if (inFlightAreaCameraProbes.has(area)) return;
  lastAreaCameraProbeAt.set(area, now);
  const p = probeSmartCameraFace(cam.deviceKey, now, { trigger: "event" })
    .catch(() => null)
    .finally(() => {
      if (inFlightAreaCameraProbes.get(area) === p) inFlightAreaCameraProbes.delete(area);
    });
  inFlightAreaCameraProbes.set(area, p);
}

function resolveHaEntityArea(eid: string, ns: HaEntityState): string {
  const adopted = loadStore().adopted;
  const dev = adopted.find((d) => d.entityIds.includes(eid));
  const friendly = String(ns.attributes?.friendly_name ?? "");
  if (dev) return resolveAdoptedDeviceArea(dev, `${friendly} ${eid}`);
  const inferred = inferAreaFromText(`${friendly} ${eid}`);
  if (inferred) return inferred;
  if (eid.startsWith("camera.") || CAMERA_TEXT_CUE_RE.test(`${friendly} ${eid}`)) return "未分配";
  const hasExplicitDeskSensor = adopted.some(
    (d) => d.area === DEFAULT_DESK_AREA && (d.domains.includes("binary_sensor") || d.domains.includes("sensor")),
  );
  return hasExplicitDeskSensor ? "未分配" : DEFAULT_DESK_AREA;
}

export function syncHaEnvSensorEntity(eid: string, ns: HaEntityState, now: number, explicitArea?: string): void {
  if (!eid || !ns || ns.state === "unavailable" || ns.state === "unknown") return;
  const domain = eid.split(".")[0] as SmartDomain;
  const devClass = String(ns.attributes?.device_class ?? "").toLowerCase();
  const unit = String(ns.attributes?.unit_of_measurement ?? "").trim().toLowerCase();
  const area = (explicitArea ?? "").trim() || resolveHaEntityArea(eid, ns);
  if (
    domain === "sensor"
    && (devClass === "illuminance" || unit === "lx" || unit === "lux" || /illuminance|illumination|lux|light_level/i.test(eid))
  ) {
    const lux = Number(ns.state);
    if (Number.isFinite(lux) && lux >= 0) noteAreaIlluminance(area, lux, now);
  } else if (
    domain === "binary_sensor"
    && (devClass === "occupancy" || devClass === "presence" || /occupancy|presence/i.test(eid))
  ) {
    if (ns.state === "on") {
      noteAreaPresence(area, "occupied", now, "ha_presence");
      if (area === DEFAULT_DESK_AREA) requestFastPresenceProbe("pir", now);
      triggerAreaCameraFaceProbe(area, now);
    } else if (ns.state === "off") {
      noteAreaPresence(area, "empty", now, "ha_presence");
    }
  } else if (
    domain === "binary_sensor"
    && (devClass === "motion" || /motion|pir/i.test(eid))
  ) {
    if (ns.state === "on") {
      const lastChangedMs = ns.last_changed ? Date.parse(ns.last_changed) : NaN;
      const curSeat = area === DEFAULT_DESK_AREA ? getEnvironmentState(now).seat : null;
      const stalePirHoldAfterCameraEmpty = Boolean(
        curSeat
        && curSeat.verifiedPhysical
        && curSeat.state === "empty"
        && (curSeat.source === "camera_face" || curSeat.source === "camera_desk")
        && Number.isFinite(lastChangedMs)
        && now - lastChangedMs > 60_000
        && curSeat.updatedAt > lastChangedMs,
      );
      if (!stalePirHoldAfterCameraEmpty) {
        noteAreaPresence(area, "occupied", now, "ha_presence");
        if (area === DEFAULT_DESK_AREA) requestFastPresenceProbe("pir", now);
        triggerAreaCameraFaceProbe(area, now);
      }
    } else if (ns.state === "off" && area === DEFAULT_DESK_AREA) {
      const curSeat = getEnvironmentState(now).seat;
      if (curSeat.verifiedPhysical && curSeat.state === "occupied" && curSeat.source === "ha_presence") {
        requestFastPresenceProbe("miss_recheck", now);
      }
    }
  } else if (eid.startsWith("person.")) {
    if (ns.state === "home") noteHomePresence("at_home", "HA在家", now);
    else if (ns.state === "not_home") noteHomePresence("away", "离家", now);
  }
}

const HA_UNAVAILABLE_STATES = new Set(["unavailable", "unknown", ""]);
const RECONNECT_HYDRATION_MS = 20_000;

export function isGenuineManualStateChange(
  domain: SmartDomain,
  oldState: HaEntityState | null | undefined,
  newState: HaEntityState,
  recentlyUnavailable = false,
): boolean {
  const nsVal = String(newState.state ?? "").trim().toLowerCase();
  if (HA_UNAVAILABLE_STATES.has(nsVal)) return false;
  if (!oldState) return false;
  const osVal = String(oldState.state ?? "").trim().toLowerCase();
  if (HA_UNAVAILABLE_STATES.has(osVal)) return false;
  if (osVal !== nsVal) return true;
  if (recentlyUnavailable) return false;

  const oa = oldState.attributes || {};
  const na = newState.attributes || {};
  if (domain === "light" && nsVal === "on") {
    const ob = typeof oa.brightness === "number" ? Math.round((oa.brightness / 255) * 100) : null;
    const nb = typeof na.brightness === "number" ? Math.round((na.brightness / 255) * 100) : null;
    if (ob !== null && nb !== null && Math.abs(nb - ob) >= 1) return true;
    const ok = typeof oa.color_temp_kelvin === "number" ? Math.round(oa.color_temp_kelvin) : null;
    const nk = typeof na.color_temp_kelvin === "number" ? Math.round(na.color_temp_kelvin) : null;
    if (ok !== null && nk !== null && Math.abs(nk - ok) >= 50) return true;
    return false;
  }
  if (domain === "climate") {
    const ot = typeof oa.temperature === "number" ? oa.temperature : null;
    const nt = typeof na.temperature === "number" ? na.temperature : null;
    return ot !== null && nt !== null && Math.abs(nt - ot) >= 0.5;
  }
  return false;
}

let watcherStopped = false;

export function startSmartHomeWatcher(callbacks: {
  onSceneExecuted?: (sceneName: string, notice: string) => void;
  onHabitProposal?: (summary: string) => void;
  judge?: JudgeChat;
} = {}): void {
  if (callbacks.judge) sh.watcherJudge = callbacks.judge;
  if (watcherTimer) return;
  watcherStopped = false;
  let lastProposalNotifyAt = 0;
  const lastUnavailableAt = new Map<string, number>();

  const connectHaEvents = () => {
    if (watcherStopped) return;
    const cfg = getSmartHomeHubConfig();
    if (!cfg.tokenSet || !cfg.url) return;
    if (privacyOn() && !isLocalHubUrl(cfg.url)) return;
    try {
      const wsUrl = cfg.url.replace(/^http/i, "ws") + "/api/websocket";
      const ws = new WebSocket(wsUrl);
      haEventWs = ws;
      ws.on("message", (raw) => {
        try {
          const msg = JSON.parse(String(raw)) as Record<string, unknown>;
          if (msg.type === "auth_required") {
            ws.send(JSON.stringify({ type: "auth", access_token: cfg.token }));
          } else if (msg.type === "auth_ok") {
            ws.send(JSON.stringify({ id: 1, type: "subscribe_events", event_type: "state_changed" }));
          } else if (msg.type === "event") {
            const ev = msg.event as { data?: { entity_id?: string; new_state?: HaEntityState; old_state?: HaEntityState } } | undefined;
            const eid = ev?.data?.entity_id;
            const ns = ev?.data?.new_state;
            const os = ev?.data?.old_state;
            if (!eid || !ns) return;
            const now = Date.now();
            const domain = eid.split(".")[0] as SmartDomain;
            syncHaEnvSensorEntity(eid, ns, now);
            const nsLow = String(ns.state ?? "").trim().toLowerCase();
            const osLow = String(os?.state ?? "").trim().toLowerCase();
            if (HA_UNAVAILABLE_STATES.has(nsLow) || HA_UNAVAILABLE_STATES.has(osLow)) {
              lastUnavailableAt.set(eid, now);
            }
            const adopted = loadStore().adopted;
            const dev = adopted.find((d) => d.entityIds.includes(eid));
            if (!dev || isPartitaEcho(eid, now)) return;
            const recentlyUnavailable = (now - (lastUnavailableAt.get(eid) ?? 0)) <= RECONNECT_HYDRATION_MS;
            if (domain === "light" || domain === "switch" || domain === "climate" || domain === "fan" || domain === "select" || domain === "number") {
              if (!isGenuineManualStateChange(domain, os, ns, recentlyUnavailable)) return;
              noteManualDeviceOverride(eid, now);
              const params: Record<string, unknown> = {};
              if (domain === "light" && ns.state === "on") {
                if (typeof ns.attributes?.brightness === "number") params.brightness_pct = Math.round((ns.attributes.brightness / 255) * 100);
                if (typeof ns.attributes?.color_temp_kelvin === "number") params.color_temp_kelvin = Math.round(ns.attributes.color_temp_kelvin);
              } else if (domain === "climate" && typeof ns.attributes?.temperature === "number") {
                params.temperature = Math.round(ns.attributes.temperature);
              } else if (domain === "select") {
                params.option = ns.state;
              } else if (domain === "number") {
                const v = Number(ns.state);
                if (Number.isFinite(v)) params.value = v;
              }
              const action = ns.state === "off" ? "turn_off" : (domain === "select" ? "select_option" : domain === "number" ? "set_value" : "turn_on");
              if (domain === "light") {
                if (action === "turn_on") noteLightTurnedOn(eid, getEnvironmentState(now), now);
                else if (action === "turn_off") noteLightTurnedOff(eid);
              }
              recordDeviceHabitEvent({
                deviceKey: dev.deviceKey,
                entityId: eid,
                alias: dev.alias,
                domain,
                action,
                params,
                env: getEnvironmentState(now),
                now,
              });
            }
          }
        } catch {  }
      });
      ws.on("close", () => {
        if (haEventWs === ws) haEventWs = null;
        if (watcherStopped) return;
        haEventWs = null;
        if (!haWsReconnectTimer) {
          haWsReconnectTimer = setTimeout(() => { haWsReconnectTimer = null; connectHaEvents(); }, 30_000);
          haWsReconnectTimer.unref?.();
        }
      });
      ws.on("error", () => {  });
    } catch {  }
  };

  connectHaEvents();

  let watcherPendingRerun = false;

  const runWatcherPoll = async () => {
    if (watcherInFlight) {
      watcherPendingRerun = true;
      return;
    }
    watcherInFlight = true;
    watcherPendingRerun = false;
    lastWatcherPollAt = Date.now();
    try {
      const now = Date.now();
      const cfg = getSmartHomeHubConfig();
      const adopted = loadStore().adopted;
      const haReady = Boolean(cfg.tokenSet && (!privacyOn() || isLocalHubUrl(cfg.url)));
      const allStates = haReady
        ? await activeClient().listStates().catch(() => [] as HaEntityState[])
        : [];
      for (const st of allStates) syncHaEnvSensorEntity(st.entity_id, st, now);
      const byId = new Map(allStates.map((s) => [s.entity_id, s]));
      const snapshots = await buildLiveDeviceSnapshots(adopted);
      if (!snapshots.length) return;
      const env = getEnvironmentState(now);

      const triggers = evaluateAutoScenes(env, snapshots, byId);
      for (const tr of triggers) {
        if (tr.requireConfirm) {
          sh.pendingConfirmBatch = { actions: tr.actions, reason: `自动场景「${tr.scene.name}」`, askedAt: now };
          markSceneTriggered(tr.scene.id, now);
          const desc = tr.actions.map((a) => `把「${a.alias}」${a.actionLabel}`).join("、");
          callbacks.onSceneExecuted?.(tr.scene.name, `🏠 场景「${tr.scene.name}」条件已满足，涉及断电/敏感操作，要我帮你${desc}吗？`);
          continue;
        }
        const batchOut = await runBatchControls(tr.actions, now, { recordHabit: false, fromAutoScene: true });
        if ((batchOut.includes("副屏未连已静默同步") || batchOut.includes("设备离线冷却已静默跳过")) && !batchOut.includes("已回读核实")) {
          continue;
        }
        if (!batchOut.includes("已回读核实")) {
          console.warn(`[智能场景] 「${tr.scene.name}」本次执行未核实成功，不进入冷却以便稍后自动重试：${batchOut.slice(0, 120)}`);
          continue;
        }
        markSceneTriggered(tr.scene.id, now, tr.actions, env);
        if (tr.scene.conditions.some(c => c.type === "seat_presence")) {
          const age = env.seat.updatedAt ? Math.floor((env.now - env.seat.updatedAt) / 1000) : null;
          console.log(`[智能场景] 「${tr.scene.name}」已核实，座位=${env.seat.state}，来源=${env.seat.source}，采样距触发=${age ?? "-"}秒`);
        }
        const desc = tr.actions.map((a) => `${a.alias}${a.actionLabel}`).join("、");
        callbacks.onSceneExecuted?.(tr.scene.name, `🎬 已按场景「${tr.scene.name}」自动执行：${desc}`);
      }

      if (now - lastProposalNotifyAt >= 6 * 3600_000) {
        const props = discoverHabitProposals(now);
        if (props.length) {
          lastProposalNotifyAt = now;
          callbacks.onHabitProposal?.(props[0].summary);
        }
      }
    } catch (e) {
      if (!process.env.NODE_TEST_CONTEXT) {
        console.warn(`[智能场景·哨兵异常] ${e instanceof Error ? e.message : String(e)}`);
      }
    } finally {
      watcherInFlight = false;
      if (watcherPendingRerun) {
        watcherPendingRerun = false;
        scheduleWatcherSoon(150);
      }
    }
  };

  const scheduleWatcherSoon = (delayMs = 200) => {
    if (watcherSoonTimer) return;
    const elapsed = Date.now() - lastWatcherPollAt;
    const wait = Math.max(delayMs, elapsed < 600 ? 600 - elapsed : 0);
    watcherSoonTimer = setTimeout(() => {
      watcherSoonTimer = null;
      void runWatcherPoll();
    }, wait);
    watcherSoonTimer.unref?.();
  };
  unsubEnvChange = onEnvStateSignificantChange(() => scheduleWatcherSoon(150));

  const initTimer = setTimeout(() => { void runWatcherPoll(); }, 5_000);
  initTimer.unref?.();
  watcherTimer = setInterval(() => { void runWatcherPoll(); }, 60_000);
  watcherTimer.unref?.();
}

export function stopSmartHomeWatcher(): void {
  watcherStopped = true;
  if (watcherTimer) { clearInterval(watcherTimer); watcherTimer = null; }
  if (watcherSoonTimer) { clearTimeout(watcherSoonTimer); watcherSoonTimer = null; }
  if (unsubEnvChange) { unsubEnvChange(); unsubEnvChange = null; }
  if (haWsReconnectTimer) { clearTimeout(haWsReconnectTimer); haWsReconnectTimer = null; }
  try { haEventWs?.close(); } catch {  }
  haEventWs = null;
}
