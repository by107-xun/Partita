import type { HaEntityState, SmartDomain } from "./smartHome";

export interface DecodedTelemetryItem {
  key: string;
  label: string;
  summary: string;
  active: boolean;
  sourceEntityIds: string[];
  voltageV?: number;
  currentA?: number;
  powerW?: number;
  protocol?: string;
}

export interface DeviceControlItem {
  entityId: string;
  domain: SmartDomain;
  label: string;
  state: string;
  options?: string[];
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  powerCutRisk?: boolean;
}

export interface DeviceTelemetryAnalysis {
  decoderName?: string;
  decoded: DecodedTelemetryItem[];
  consumedEntityIds: Set<string>;
  opaqueEntityIds: string[];
  opaqueLabels: string[];
  controls: DeviceControlItem[];
}

interface TelemetryDecoder {
  id: string;
  name: string;
  match: (states: readonly HaEntityState[]) => boolean;
  decode: (states: readonly HaEntityState[]) => {
    decoded: DecodedTelemetryItem[];
    consumedEntityIds: string[];
  };
}

const CUKTECH_PROTOCOL_MAP: Record<number, string> = {
  0x01: "PD",
  0x02: "DCP",
  0x03: "PD",
  0x05: "PD",
  0x06: "PD",
  0x08: "PD PPS",
  0x0a: "PD Fixed",
  0x30: "PD",
  0x60: "USB-A",
  0x70: "QC",
  0x80: "PD",
};

const CUKTECH_PORTS: ReadonlyArray<{ key: string; label: string; re: RegExp }> = [
  { key: "port_c1", label: "C1口", re: /port_one_info/i },
  { key: "port_c2", label: "C2口", re: /port_two_info/i },
  { key: "port_c3", label: "C3口", re: /port_three_info/i },
  { key: "port_a", label: "A口", re: /port_four_info/i },
];

export function decodeCuktechPortUint32(rawVal: number): {
  inUse: boolean;
  voltageV: number;
  currentA: number;
  powerW: number;
  protocolCode: number;
  protocol: string;
} {
  const u = rawVal >>> 0;
  const b0 = u & 0xff;
  const b1 = (u >>> 8) & 0xff;
  const b2 = (u >>> 16) & 0xff;
  const b3 = (u >>> 24) & 0xff;
  const voltageV = Math.round(b3) / 10;
  const currentA = Math.round(b2) / 10;
  const powerW = Math.round(voltageV * currentA * 10) / 10;
  const protocol = CUKTECH_PROTOCOL_MAP[b1] ?? "";
  return {
    inUse: b0 !== 0,
    voltageV,
    currentA,
    powerW,
    protocolCode: b1,
    protocol,
  };
}

const cuktechAp01Decoder: TelemetryDecoder = {
  id: "cuktech_ap01_ports",
  name: "CUKTECH AP01/TA1208 四口功率与协议解码器",
  match: (states) =>
    states.some((s) => /njcuk_.*_ap01_port_(?:one|two|three|four)_info/i.test(s.entity_id))
    || (states.some((s) => /port_one_info/i.test(s.entity_id))
      && states.some((s) => /model_type/i.test(s.entity_id) && /^(?:TA1208|TA1408)$/i.test(s.state))),
  decode: (states) => {
    const decoded: DecodedTelemetryItem[] = [];
    const consumedEntityIds: string[] = [];

    for (const p of CUKTECH_PORTS) {
      const ent = states.find((s) => s.entity_id.startsWith("sensor.") && p.re.test(s.entity_id));
      if (!ent) continue;
      consumedEntityIds.push(ent.entity_id);
      const raw = Number(ent.state);
      if (!Number.isFinite(raw) || raw < 0) {
        decoded.push({ key: p.key, label: p.label, summary: "未知", active: false, sourceEntityIds: [ent.entity_id] });
        continue;
      }
      const d = decodeCuktechPortUint32(raw);
      const active = d.currentA > 0 && d.powerW > 0;
      let summary = "空闲";
      if (active) {
        const protoSuffix = d.protocol ? ` (${d.protocol})` : "";
        summary = `${d.voltageV.toFixed(1)}V / ${d.currentA.toFixed(1)}A · ${d.powerW.toFixed(1)}W${protoSuffix}`;
      } else if (d.inUse && d.voltageV > 0) {
        summary = `已接入待机 (${d.voltageV.toFixed(1)}V · 0W)`;
      }
      decoded.push({
        key: p.key,
        label: p.label,
        summary,
        active,
        sourceEntityIds: [ent.entity_id],
        voltageV: d.voltageV,
        currentA: d.currentA,
        powerW: d.powerW,
        ...(d.protocol ? { protocol: d.protocol } : {}),
      });
    }

    for (const s of states) {
      if (/(?:port_one_two_ptl|port_thr_four_ptl)/i.test(s.entity_id)) {
        consumedEntityIds.push(s.entity_id);
      }
    }

    return { decoded, consumedEntityIds };
  },
};

const DECODERS: readonly TelemetryDecoder[] = [cuktechAp01Decoder];

const OPAQUE_ENTITY_ID_RE = /(?:_ptl_|protocol_ctl|slide_param|location_id|customize_param_two|bind_flag|weather_fault|port_(?:one|two|three|four)_info)/i;
const STANDARD_DEVICE_CLASSES = new Set([
  "temperature", "humidity", "illuminance", "battery", "power", "voltage", "current",
  "energy", "apparent_power", "reactive_power", "frequency", "pressure", "pm25", "pm10",
  "carbon_dioxide", "volatile_organic_compounds", "enum", "duration", "timestamp",
]);
const NON_POWER_SWITCH_RE = /(?:beep|buzzer|sound|tone|led|indicator|light|screen|display|night|mute|child_lock|lock|s_switch)/i;

export function cleanControlLabel(s: HaEntityState): string {
  const raw = String(s.attributes?.friendly_name || s.entity_id).trim();
  const afterStar = raw.includes("*") ? raw.split("*").slice(1).join(" ").trim() : raw;
  const cleaned = afterStar
    .replace(/^(?:Screen|Charger|Light|Switch|Sensor|Device)\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || raw;
}

export function isOpaqueVendorEntity(s: HaEntityState): boolean {
  const domain = s.entity_id.split(".")[0];
  if (domain !== "sensor" && domain !== "number") return false;
  const unit = String(s.attributes?.unit_of_measurement ?? "").trim();
  const devClass = String(s.attributes?.device_class ?? "").trim().toLowerCase();
  if (unit || (devClass && STANDARD_DEVICE_CLASSES.has(devClass))) return false;
  if (OPAQUE_ENTITY_ID_RE.test(s.entity_id)) return true;
  if (domain === "sensor") {
    const num = Number(s.state);
    if (Number.isInteger(num) && Math.abs(num) >= 10_000) return true;
  }
  return false;
}

export interface CompactMetricTile {
  label: string;
  value: string;
  sub?: string;
  active: boolean;
}

export interface CompactQuickSlider {
  entityId: string;
  domain: SmartDomain;
  label: string;
  value: number;
  min: number;
  max: number;
  unit: string;
}

export interface CompactQuickSelect {
  entityId: string;
  label: string;
  current: string;
  options: string[];
}

export interface CompactDeviceCardView {
  briefSummary: string;
  metrics: CompactMetricTile[];
  quickSlider?: CompactQuickSlider;
  quickSelect?: CompactQuickSelect;
}

const AUX_CONTROL_RE = /(?:beep|buzzer|led|indicator|child_lock|bind_flag|s_switch|安心充|提示音|蜂鸣器|童锁|指示灯)/i;

export function buildCompactDeviceCard(
  states: readonly HaEntityState[],
  analysis: DeviceTelemetryAnalysis,
): CompactDeviceCardView {
  const usable = states.filter((s) => s.state !== "unavailable" && s.state !== "unknown");
  if (!usable.length) {
    return { briefSummary: "离线", metrics: [] };
  }

  const light = usable.find((s) => s.entity_id.startsWith("light."));
  const climate = usable.find((s) => s.entity_id.startsWith("climate."));
  const fan = usable.find((s) => s.entity_id.startsWith("fan."));
  const primarySwitches = usable.filter(
    (s) => s.entity_id.startsWith("switch.") && !AUX_CONTROL_RE.test(s.entity_id) && !AUX_CONTROL_RE.test(String(s.attributes?.friendly_name ?? "")),
  );
  const opaqueSet = new Set(analysis.opaqueEntityIds);
  const physicalSensors = usable.filter((s) => {
    if (!s.entity_id.startsWith("sensor.")) return false;
    if (analysis.consumedEntityIds.has(s.entity_id) || opaqueSet.has(s.entity_id)) return false;
    const unit = String(s.attributes?.unit_of_measurement ?? "").trim();
    const dc = String(s.attributes?.device_class ?? "").trim();
    return Boolean(unit || dc);
  });

  const metrics: CompactMetricTile[] = [];
  if (analysis.decoded.length) {
    for (const d of analysis.decoded.slice(0, 4)) {
      metrics.push({
        label: d.label,
        value: typeof d.powerW === "number" ? (d.active ? `${d.powerW.toFixed(1)}W` : "空闲") : d.summary,
        ...(d.active && d.protocol ? { sub: d.protocol } : {}),
        active: d.active,
      });
    }
  } else if (physicalSensors.length) {
    for (const s of physicalSensors.slice(0, 4)) {
      const unit = String(s.attributes?.unit_of_measurement ?? "").trim();
      const num = Number(s.state);
      const val = Number.isFinite(num)
        ? `${Number.isInteger(num) ? num : Number(num.toFixed(1))}${unit}`
        : `${s.state}${unit}`;
      metrics.push({
        label: cleanControlLabel(s).slice(0, 6),
        value: val,
        active: Number.isFinite(num) ? num > 0 : s.state !== "off",
      });
    }
  } else if (primarySwitches.length >= 2) {
    for (const sw of primarySwitches.slice(0, 4)) {
      const on = sw.state === "on";
      metrics.push({
        label: cleanControlLabel(sw).replace(/开关$/, "").slice(0, 6) || "通道",
        value: on ? "开启" : "关闭",
        active: on,
      });
    }
  }

  let briefSummary = "在线";
  if (light) {
    if (light.state !== "on") {
      briefSummary = "已关闭";
    } else {
      const pct = typeof light.attributes?.brightness === "number" ? Math.round((light.attributes.brightness / 255) * 100) : null;
      const k = typeof light.attributes?.color_temp_kelvin === "number" ? Math.round(light.attributes.color_temp_kelvin) : null;
      briefSummary = ["已开启", pct !== null ? `亮度 ${pct}%` : "", k ? `${k}K` : ""].filter(Boolean).join(" · ");
    }
  } else if (climate) {
    if (climate.state === "off") {
      briefSummary = "已关闭";
    } else {
      const t = climate.attributes?.temperature;
      const cur = climate.attributes?.current_temperature;
      briefSummary = [
        climate.state,
        typeof t === "number" ? `目标 ${t}℃` : "",
        typeof cur === "number" ? `室内 ${cur}℃` : "",
      ].filter(Boolean).join(" · ");
    }
  } else if (fan) {
    const pct = fan.attributes?.percentage;
    briefSummary = fan.state === "on"
      ? (typeof pct === "number" ? `运行中 · ${pct}%` : "运行中")
      : "已关闭";
  } else if (analysis.decoded.length) {
    const activePorts = analysis.decoded.filter((d) => d.active);
    const totalW = analysis.decoded.reduce((sum, d) => sum + (typeof d.powerW === "number" ? d.powerW : 0), 0);
    briefSummary = activePorts.length
      ? `在线 · 输出 ${totalW.toFixed(1)}W（${activePorts.length}口供电）`
      : "在线 · 各口空闲";
  } else if (primarySwitches.length === 1) {
    const on = primarySwitches[0].state === "on";
    const m0 = metrics[0];
    briefSummary = on ? (m0 ? `已开启 · ${m0.label} ${m0.value}` : "已开启") : "已关闭";
  } else if (primarySwitches.length > 1) {
    const onCnt = primarySwitches.filter((s) => s.state === "on").length;
    briefSummary = `在线 · ${onCnt}/${primarySwitches.length} 路开启`;
  } else if (metrics.length) {
    briefSummary = metrics.slice(0, 2).map((m) => `${m.label} ${m.value}`).join(" · ");
  }

  let quickSlider: CompactQuickSlider | undefined;
  if (light && light.state === "on" && typeof light.attributes?.brightness === "number") {
    quickSlider = {
      entityId: light.entity_id,
      domain: "light",
      label: "亮度",
      value: Math.max(1, Math.min(100, Math.round((light.attributes.brightness / 255) * 100))),
      min: 1,
      max: 100,
      unit: "%",
    };
  } else if (climate && climate.state !== "off" && typeof climate.attributes?.temperature === "number") {
    quickSlider = {
      entityId: climate.entity_id,
      domain: "climate",
      label: "温度",
      value: Math.round(climate.attributes.temperature),
      min: typeof climate.attributes?.min_temp === "number" ? Math.round(climate.attributes.min_temp) : 16,
      max: typeof climate.attributes?.max_temp === "number" ? Math.round(climate.attributes.max_temp) : 30,
      unit: "℃",
    };
  } else {
    const primaryNum = analysis.controls.find(
      (c) => c.domain === "number" && typeof c.min === "number" && typeof c.max === "number" && !AUX_CONTROL_RE.test(c.entityId),
    );
    if (primaryNum && typeof primaryNum.min === "number" && typeof primaryNum.max === "number") {
      const curVal = Number(primaryNum.state);
      quickSlider = {
        entityId: primaryNum.entityId,
        domain: "number",
        label: primaryNum.label.slice(0, 8),
        value: Number.isFinite(curVal) ? curVal : primaryNum.min,
        min: primaryNum.min,
        max: primaryNum.max,
        unit: primaryNum.unit ?? "",
      };
    }
  }

  let quickSelect: CompactQuickSelect | undefined;
  const candidateSelects = analysis.controls.filter(
    (c) => c.domain === "select"
      && Array.isArray(c.options)
      && c.options.length >= 2
      && c.options.length <= 5
      && !AUX_CONTROL_RE.test(c.entityId)
      && c.options.every((o) => o.length <= 10),
  );
  const preferredSelect = candidateSelects.find((c) => /mode|scene|preset|speed|screenoff|模式|档位|休眠/i.test(c.entityId + c.label))
    ?? candidateSelects[0];
  if (preferredSelect && preferredSelect.options) {
    quickSelect = {
      entityId: preferredSelect.entityId,
      label: preferredSelect.label.slice(0, 8),
      current: preferredSelect.state,
      options: preferredSelect.options,
    };
  }

  return {
    briefSummary,
    metrics,
    ...(quickSlider ? { quickSlider } : {}),
    ...(quickSelect ? { quickSelect } : {}),
  };
}

export function analyzeDeviceTelemetry(states: readonly HaEntityState[]): DeviceTelemetryAnalysis {
  const consumed = new Set<string>();
  const decoded: DecodedTelemetryItem[] = [];
  let decoderName: string | undefined;

  for (const dec of DECODERS) {
    if (!dec.match(states)) continue;
    const r = dec.decode(states);
    if (r.decoded.length || r.consumedEntityIds.length) {
      decoderName = decoderName ? `${decoderName} + ${dec.name}` : dec.name;
      decoded.push(...r.decoded);
      for (const id of r.consumedEntityIds) consumed.add(id);
    }
  }

  const opaqueEntityIds: string[] = [];
  const opaqueLabels: string[] = [];
  const controls: DeviceControlItem[] = [];

  for (const s of states) {
    if (consumed.has(s.entity_id)) continue;
    const unavailable = s.state === "unavailable" || s.state === "unknown";
    if (isOpaqueVendorEntity(s)) {
      opaqueEntityIds.push(s.entity_id);
      opaqueLabels.push(cleanControlLabel(s));
      continue;
    }
    const domain = s.entity_id.split(".")[0] as SmartDomain;
    if (domain === "switch") {
      if (/bind_flag/i.test(s.entity_id)) continue;
      controls.push({
        entityId: s.entity_id,
        domain,
        label: cleanControlLabel(s),
        state: unavailable ? "离线" : s.state,
        powerCutRisk: !NON_POWER_SWITCH_RE.test(s.entity_id),
      });
    } else if (domain === "select") {
      const options = Array.isArray(s.attributes?.options) ? s.attributes.options.map(String) : [];
      if (!options.length) continue;
      controls.push({
        entityId: s.entity_id,
        domain,
        label: cleanControlLabel(s),
        state: unavailable ? "离线" : s.state,
        options,
      });
    } else if (domain === "number") {
      const min = typeof s.attributes?.min === "number" ? s.attributes.min : undefined;
      const max = typeof s.attributes?.max === "number" ? s.attributes.max : undefined;
      const step = typeof s.attributes?.step === "number" ? s.attributes.step : undefined;
      const unit = typeof s.attributes?.unit_of_measurement === "string" ? s.attributes.unit_of_measurement : undefined;
      controls.push({
        entityId: s.entity_id,
        domain,
        label: cleanControlLabel(s),
        state: unavailable ? "离线" : s.state,
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        ...(step !== undefined ? { step } : {}),
        ...(unit ? { unit } : {}),
      });
    }
  }

  return {
    ...(decoderName ? { decoderName } : {}),
    decoded,
    consumedEntityIds: consumed,
    opaqueEntityIds,
    opaqueLabels,
    controls,
  };
}
