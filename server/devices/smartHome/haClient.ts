import { dataPath } from "../../paths";
import { privacyOn } from "../../privacy";
import { buildDeskDeviceSummary } from "../deskControl";
import { analyzeDeviceTelemetry, buildCompactDeviceCard, type CompactDeviceCardView } from "../deviceDecoders";
import { resolveDeviceHandoffTodos } from "../deviceHandoff";
import { DEFAULT_DESK_AREA, inferAreaFromText, setAreaHasCamera } from "../envState";
import { type DeviceInputSpec, type DeviceManifestAction, type DeviceOutputSpec, ingestDeviceTelemetry, registerDeviceManifest } from "../manifest";
import fs from "node:fs";
import path from "node:path";
import { WebSocket } from "ws";
import { CAMERA_SNAPSHOT_MAX_BYTES, CAMERA_TEXT_CUE_RE, NOISE_ENTITY_RE, PENDING_TTL_MS, SUPPORTED_DOMAINS, lastCameraDeviceProbeDiag, sh } from "./state";
import type { AdoptedDeviceLiveView, AdoptedSmartDevice, DiscoveredDeviceGroup, HaEntityState, PendingDiscoveryOffer, SmartDevicesStoreFile, SmartDomain, SmartHomeClient } from "./types";
import { syncXiaomiHomeDevices } from "./xiaomiOAuth";

function storePath(): string {
  return sh.customStoreFile ?? dataPath("smart-devices.json");
}

export function loadStore(): SmartDevicesStoreFile {
  if (sh.storeCache) return sh.storeCache;
  const p = storePath();
  try {
    if (fs.existsSync(p)) {
      const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<SmartDevicesStoreFile>;
      sh.storeCache = {
        version: 1,
        ...(typeof raw.hubUrl === "string" && raw.hubUrl.trim() ? { hubUrl: raw.hubUrl.trim() } : {}),
        ...(typeof raw.hubToken === "string" && raw.hubToken.trim() ? { hubToken: raw.hubToken.trim() } : {}),
        adopted: Array.isArray(raw.adopted) ? raw.adopted : [],
        ignored: Array.isArray(raw.ignored) ? raw.ignored.filter((x): x is string => typeof x === "string") : [],
      };
      return sh.storeCache;
    }
  } catch {  }
  sh.storeCache = { version: 1, adopted: [], ignored: [] };
  return sh.storeCache;
}

function saveStore(): void {
  const s = loadStore();
  const p = storePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2), "utf8");
  fs.renameSync(tmp, p);
}

export function getSmartHomeHubConfig(): { url: string; tokenSet: boolean; token: string } {
  const s = loadStore();
  const url = (process.env.PARTITA_HA_URL?.trim() || s.hubUrl || "http://127.0.0.1:8123").replace(/\/+$/, "");
  const token = process.env.PARTITA_HA_TOKEN?.trim() || s.hubToken || "";
  return { url, tokenSet: Boolean(token), token };
}

export function setSmartHomeHubConfig(cfg: { url?: string; token?: string }): { url: string; tokenSet: boolean } {
  const s = loadStore();
  if (typeof cfg.url === "string" && cfg.url.trim()) {
    const cleanUrl = cfg.url.trim().replace(/\/+$/, "");
    let parsed: URL;
    try { parsed = new URL(cleanUrl); } catch { throw new Error("Home Assistant 地址格式不正确"); }
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) {
      throw new Error("Home Assistant 地址仅支持标准 HTTP/HTTPS 地址");
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
    if (host === "metadata.google.internal" || /^169\.254\./.test(host) || host === "0.0.0.0") {
      throw new Error("拒绝指向本机元数据或无效地址");
    }
    const isSelfLoopback = host === "localhost" || host === "::1" || /^127\./.test(host);
    if (isSelfLoopback && (port === "18765" || port === "18766")) {
      throw new Error("Home Assistant 地址不能指向 Partita 自身端口");
    }
    s.hubUrl = cleanUrl;
  }
  if (typeof cfg.token === "string") {
    const clean = cfg.token.trim();
    if (clean) s.hubToken = clean;
    else delete s.hubToken;
  }
  saveStore();
  const out = getSmartHomeHubConfig();
  return { url: out.url, tokenSet: out.tokenSet };
}

async function fetchHaRegistriesWs(haHttpUrl: string, token: string): Promise<{
  entityToDevice: Record<string, string>;
  devices: Record<string, { name: string; manufacturer?: string; model?: string }>;
}> {
  const wsUrl = haHttpUrl.replace(/^http/i, "ws") + "/api/websocket";
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => { ws.close(); reject(new Error("HA registry ws timeout")); }, 6000);
    let devices: Record<string, { name: string; manufacturer?: string; model?: string }> | null = null;
    let entityToDevice: Record<string, string> | null = null;
    const maybeDone = () => {
      if (devices && entityToDevice) {
        clearTimeout(timer);
        ws.close();
        resolve({ entityToDevice, devices });
      }
    };
    ws.on("message", (raw) => {
      try {
        const m = JSON.parse(String(raw)) as { type?: string; id?: number; success?: boolean; result?: unknown };
        if (m.type === "auth_required") {
          ws.send(JSON.stringify({ type: "auth", access_token: token }));
        } else if (m.type === "auth_ok") {
          ws.send(JSON.stringify({ id: 1, type: "config/device_registry/list" }));
          ws.send(JSON.stringify({ id: 2, type: "config/entity_registry/list" }));
        } else if (m.type === "auth_invalid") {
          clearTimeout(timer); ws.close(); reject(new Error("auth_invalid"));
        } else if (m.id === 1) {
          devices = {};
          if (m.success && Array.isArray(m.result)) {
            for (const d of m.result as Array<Record<string, unknown>>) {
              const id = typeof d.id === "string" ? d.id : "";
              if (!id) continue;
              const name = (typeof d.name_by_user === "string" && d.name_by_user.trim())
                || (typeof d.name === "string" && d.name.trim())
                || "";
              devices[id] = {
                name,
                ...(typeof d.manufacturer === "string" ? { manufacturer: d.manufacturer } : {}),
                ...(typeof d.model === "string" ? { model: d.model } : {}),
              };
            }
          }
          maybeDone();
        } else if (m.id === 2) {
          entityToDevice = {};
          if (m.success && Array.isArray(m.result)) {
            for (const e of m.result as Array<Record<string, unknown>>) {
              const eid = typeof e.entity_id === "string" ? e.entity_id : "";
              const did = typeof e.device_id === "string" ? e.device_id : "";
              if (eid && did) entityToDevice[eid] = did;
            }
          }
          maybeDone();
        }
      } catch (e) {
        clearTimeout(timer); ws.close(); reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
    ws.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
}

function createHttpClient(): SmartHomeClient {
  const getHeaders = () => {
    const { token } = getSmartHomeHubConfig();
    if (!token) throw new Error("还没配置 Home Assistant 访问令牌（PARTITA_HA_TOKEN）");
    return {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };
  };
  return {
    listRegistry: async () => {
      const { url, token } = getSmartHomeHubConfig();
      if (!token) return { entityToDevice: {}, devices: {} };
      try {
        return await fetchHaRegistriesWs(url, token);
      } catch {
        return { entityToDevice: {}, devices: {} };
      }
    },
    listStates: async () => {
      const { url } = getSmartHomeHubConfig();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      try {
        const res = await fetch(`${url}/api/states`, { headers: getHeaders(), signal: ctrl.signal });
        if (!res.ok) throw new Error(`中枢返回 HTTP ${res.status}`);
        const json = await res.json();
        return Array.isArray(json) ? (json as HaEntityState[]) : [];
      } finally {
        clearTimeout(timer);
      }
    },
    getState: async (entityId: string) => {
      const { url } = getSmartHomeHubConfig();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 6000);
      try {
        const res = await fetch(`${url}/api/states/${encodeURIComponent(entityId)}`, { headers: getHeaders(), signal: ctrl.signal });
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`中枢返回 HTTP ${res.status}`);
        return (await res.json()) as HaEntityState;
      } finally {
        clearTimeout(timer);
      }
    },
    callService: async (domain: string, service: string, data: Record<string, unknown>) => {
      const { url } = getSmartHomeHubConfig();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      try {
        const res = await fetch(`${url}/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`, {
          method: "POST",
          headers: getHeaders(),
          body: JSON.stringify(data),
          signal: ctrl.signal,
        });
        if (!res.ok) throw new Error(`中枢执行服务返回 HTTP ${res.status}`);
        return true;
      } finally {
        clearTimeout(timer);
      }
    },
    getCameraSnapshot: async (entityId: string) => {
      const { url, token } = getSmartHomeHubConfig();
      if (!entityId.startsWith("camera.")) return null;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 6000);
      try {
        const headers: Record<string, string> = {};
        if (token) headers.Authorization = `Bearer ${token}`;
        const res = await fetch(`${url}/api/camera_proxy/${encodeURIComponent(entityId)}`, {
          headers,
          signal: ctrl.signal,
        });
        if (!res.ok) return null;
        const ct = (res.headers.get("content-type") || "image/jpeg").split(";")[0].trim().toLowerCase();
        if (!ct.startsWith("image/")) return null;
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length === 0 || buf.length > CAMERA_SNAPSHOT_MAX_BYTES) return null;
        return `data:${ct};base64,${buf.toString("base64")}`;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function activeClient(): SmartHomeClient {
  return sh.customClient ?? createHttpClient();
}

export function isLocalHubUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return h === "127.0.0.1" || h === "localhost" || h === "::1" || h.startsWith("192.168.") || h.startsWith("10.") || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
  } catch {
    return false;
  }
}

export function inferDeviceGroupKey(entity: HaEntityState): string {
  const attrs = entity.attributes || {};
  const explicitDev = typeof attrs.device_id === "string" && attrs.device_id.trim();
  if (explicitDev) return `ha_dev:${explicitDev}`;

  const [domain, rawObj = ""] = entity.entity_id.split(".");
  const stem = rawObj
    .replace(/_(?:power|watt|watts|current|voltage|energy|temperature|humidity|illuminance|lux|brightness|battery|status|indicator|led|night_light|child_lock|switch|light|outlet|port_?\d*|usb_?\d*|c\d+|a\d+|ac\d+)$/i, "")
    .replace(/_+$/, "");
  return `ha:${stem || rawObj || domain}`;
}

function summarizeCapabilities(entities: DiscoveredDeviceGroup["entities"]): string {
  const caps: string[] = [];
  const hasLight = entities.some((e) => e.domain === "light");
  if (hasLight) {
    const light = entities.find((e) => e.domain === "light")!;
    const modes = Array.isArray(light.attributes.supported_color_modes)
      ? light.attributes.supported_color_modes.map(String)
      : [];
    const lightCaps = ["开关"];
    if (modes.some((m) => m !== "onoff") || typeof light.attributes.brightness === "number") lightCaps.push("亮度调节");
    if (modes.includes("color_temp") || typeof light.attributes.color_temp_kelvin === "number" || typeof light.attributes.min_color_temp_kelvin === "number") {
      lightCaps.push("冷暖色温");
    }
    if (modes.some((m) => /rgb|hs|xy/.test(m))) lightCaps.push("彩光");
    caps.push(`灯光（${lightCaps.join("/")}）`);
  }
  const switches = entities.filter((e) => e.domain === "switch");
  if (switches.length === 1) caps.push("通断开关");
  else if (switches.length > 1) caps.push(`${switches.length} 路分口开关`);

  const powerSensors = entities.filter((e) => e.domain === "sensor" && (e.deviceClass === "power" || /^(?:w|kw|瓦)$/i.test(e.unit || "") || /power|watt|功率/i.test(e.entityId + e.friendlyName)));
  if (powerSensors.length) caps.push("实时功率监测");

  const tempHum = entities.filter((e) => e.domain === "sensor" && (e.deviceClass === "temperature" || e.deviceClass === "humidity"));
  if (tempHum.length) caps.push("温湿度监测");

  const otherSensors = entities.filter((e) => e.domain === "sensor" && !powerSensors.includes(e) && !tempHum.includes(e));
  if (otherSensors.length) caps.push(`${otherSensors.length} 项传感读数`);

  if (entities.some((e) => e.domain === "binary_sensor")) caps.push("状态/人体感应");
  if (entities.some((e) => e.domain === "camera")) caps.push("监控画面（可按需开启事件人脸核验）");
  if (entities.some((e) => e.domain === "select")) caps.push("模式/档位切换");
  if (entities.some((e) => e.domain === "number")) caps.push("数值/功率调节");
  if (entities.some((e) => e.domain === "climate")) caps.push("空调温控");
  if (entities.some((e) => e.domain === "fan")) caps.push("风扇风速");

  return caps.length ? caps.join("、") : "标准设备控制";
}

function cleanSuggestedName(entities: DiscoveredDeviceGroup["entities"], fallbackKey: string): string {
  const regName = entities.map((e) => (typeof e.attributes._ha_device_name === "string" ? e.attributes._ha_device_name.trim() : "")).find(Boolean);
  if (regName) return regName.slice(0, 28);

  const primary =
    entities.find((e) => e.domain === "light") ??
    entities.find((e) => e.domain === "camera") ??
    entities.find((e) => e.domain === "climate") ??
    entities.find((e) => e.domain === "fan") ??
    entities.find((e) => e.domain === "switch") ??
    entities[0];
  const raw = (primary?.friendlyName || fallbackKey.replace(/^ha(?:_dev)?:/, "")).trim();
  if (entities.length > 1) {
    const names = entities.map((e) => e.friendlyName.trim()).filter(Boolean);
    if (names.length >= 2) {
      let prefix = names[0];
      for (const n of names.slice(1)) {
        while (prefix.length > 0 && !n.startsWith(prefix)) prefix = prefix.slice(0, -1);
      }
      prefix = prefix.replace(/[\s\-_·:：]+$/, "").trim();
      if (prefix.length >= 2) return prefix.slice(0, 28);
    }
  }
  return raw.slice(0, 28) || "新设备";
}

async function fetchEnrichedStates(client: SmartHomeClient): Promise<HaEntityState[]> {
  const emptyReg: { entityToDevice: Record<string, string>; devices: Record<string, { name: string; manufacturer?: string; model?: string }> } = {
    entityToDevice: {},
    devices: {},
  };
  const [states, reg] = await Promise.all([
    client.listStates(),
    client.listRegistry ? client.listRegistry().catch(() => emptyReg) : Promise.resolve(emptyReg),
  ]);
  if (!Object.keys(reg.entityToDevice).length) return states;
  return states.map((s) => {
    const did = reg.entityToDevice[s.entity_id];
    if (!did) return s;
    const devMeta = reg.devices[did];
    return {
      ...s,
      attributes: {
        ...(s.attributes || {}),
        device_id: did,
        ...(devMeta?.name ? { _ha_device_name: devMeta.name } : {}),
        ...(devMeta?.manufacturer ? { _ha_manufacturer: devMeta.manufacturer } : {}),
        ...(devMeta?.model ? { _ha_model: devMeta.model } : {}),
      },
    };
  });
}

export function groupHaEntities(states: readonly HaEntityState[]): DiscoveredDeviceGroup[] {
  const buckets = new Map<string, DiscoveredDeviceGroup["entities"]>();
  for (const s of states) {
    if (!s?.entity_id || NOISE_ENTITY_RE.test(s.entity_id)) continue;
    const domain = s.entity_id.split(".")[0] as SmartDomain;
    if (!SUPPORTED_DOMAINS.has(domain)) continue;
    const attrs = s.attributes || {};
    if (domain === "select" && (!Array.isArray(attrs.options) || attrs.options.length < 2)) continue;
    if (domain === "number" && (typeof attrs.min !== "number" || typeof attrs.max !== "number")) continue;
    const key = inferDeviceGroupKey(s);
    const list = buckets.get(key) ?? [];
    list.push({
      entityId: s.entity_id,
      domain,
      friendlyName: typeof attrs.friendly_name === "string" && attrs.friendly_name.trim() ? attrs.friendly_name.trim() : s.entity_id,
      state: String(s.state ?? "unknown"),
      deviceClass: typeof attrs.device_class === "string" ? attrs.device_class : undefined,
      unit: typeof attrs.unit_of_measurement === "string" ? attrs.unit_of_measurement : undefined,
      attributes: attrs,
    });
    buckets.set(key, list);
  }

  const out: DiscoveredDeviceGroup[] = [];
  for (const [deviceKey, entities] of buckets.entries()) {
    const domains = [...new Set(entities.map((e) => e.domain))];
    out.push({
      deviceKey,
      suggestedName: cleanSuggestedName(entities, deviceKey),
      domains,
      entities,
      capabilitiesSummary: summarizeCapabilities(entities),
    });
  }
  return out;
}

export function syncAdoptedToManifest(dev: AdoptedSmartDevice, liveStates?: readonly HaEntityState[], now = Date.now()): void {
  const inputs: DeviceInputSpec[] = [];
  const outputs: DeviceOutputSpec[] = [];
  const actions: DeviceManifestAction[] = [{ id: "read_state", name: "读取设备状态", kind: "read", safety: "normal" }];

  if (dev.domains.includes("light")) {
    inputs.push({ id: "power", kind: "state", label: "灯光开关" });
    inputs.push({ id: "brightness", kind: "ambient_light", label: "亮度", unit: "%" });
    outputs.push({ channel: "ambient_light", intrusiveness: "silent", note: "柔和环境光免打扰提示" });
    actions.push(
      { id: "turn_on", name: "开灯", kind: "write", safety: "normal", readbackAction: "device_control" },
      { id: "turn_off", name: "关灯", kind: "write", safety: "normal", readbackAction: "device_control" },
      { id: "set_brightness", name: "调亮度", kind: "write", safety: "normal", readbackAction: "device_control" },
      { id: "set_color_temp", name: "调冷暖色温", kind: "write", safety: "normal", readbackAction: "device_control" },
    );
  }
  if (dev.domains.includes("switch")) {
    inputs.push({ id: "switch_state", kind: "state", label: "开关状态" });
    actions.push(
      { id: "turn_on", name: "开启电源", kind: "write", safety: "normal", readbackAction: "device_control" },
      { id: "turn_off", name: "关闭/断电", kind: "write", safety: "hard_floor", readbackAction: "device_control" },
    );
  }
  if (dev.domains.includes("sensor")) {
    inputs.push({ id: "sensor_value", kind: "power", label: "传感读数" });
  }
  if (dev.domains.includes("binary_sensor")) {
    inputs.push({ id: "presence", kind: "presence", label: "状态感应" });
  }
  if (dev.domains.includes("camera")) {
    inputs.push({
      id: "camera_face",
      kind: "presence",
      label: dev.faceRecognitionEnabled ? "事件抓拍人脸核验（已开启）" : "监控画面（人脸核验默认关闭）",
    });
  }

  const manifestId = `smarthome.${dev.deviceKey.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
  const { url } = getSmartHomeHubConfig();
  registerDeviceManifest(
    {
      id: manifestId,
      name: dev.alias,
      category: "iot",
      reachability: isLocalHubUrl(url) ? "home_hub" : "vendor_cloud",
      powerTier: "mains",
      pairing: "mcp",
      inputs,
      outputs,
      actions,
      presenceProof: "live_telemetry",
      staleAfterMs: 20 * 60_000,
    },
    { now, persist: false },
  );

  if (liveStates) {
    const matched = liveStates.filter((s) => dev.entityIds.includes(s.entity_id));
    const available = matched.some((s) => s.state !== "unavailable" && s.state !== "unknown");
    if (available) {
      const readings: Record<string, string | number | boolean> = {};
      for (const s of matched) {
        const key = s.entity_id.split(".")[1] || s.entity_id;
        const num = Number(s.state);
        readings[key] = Number.isFinite(num) && s.state.trim() !== "" ? num : s.state;
        if (typeof s.attributes.brightness === "number") {
          readings.brightness_pct = Math.round((s.attributes.brightness / 255) * 100);
        }
      }
      ingestDeviceTelemetry({ deviceId: manifestId, readings, via: "Home Assistant 本地局域网", at: now }, now);
    }
  }
}

export function listAdoptedSmartDevices(): AdoptedSmartDevice[] {
  return [...loadStore().adopted];
}

export async function listAdoptedSmartDeviceSummaries(): Promise<Array<{
  deviceKey: string;
  alias: string;
  domains: string[];
  online: boolean;
  powerState?: string;
  brightnessPct?: number;
  totalPowerW?: number;
  summary: string;
  metrics?: CompactDeviceCardView["metrics"];
  quickSlider?: CompactDeviceCardView["quickSlider"];
  quickSelect?: CompactDeviceCardView["quickSelect"];
  ports?: Array<{ label: string; powerW: number; protocol?: string; active: boolean }>;
}>> {
  const adopted = loadStore().adopted;
  const statesById = new Map<string, HaEntityState>();
  if (adopted.length) {
    try {
      const all = await activeClient().listStates();
      for (const st of all) statesById.set(st.entity_id, st);
    } catch {  }
  }
  const items: Array<{
    deviceKey: string;
    alias: string;
    domains: string[];
    online: boolean;
    powerState?: string;
    brightnessPct?: number;
    totalPowerW?: number;
    summary: string;
    metrics?: CompactDeviceCardView["metrics"];
    quickSlider?: CompactDeviceCardView["quickSlider"];
    quickSelect?: CompactDeviceCardView["quickSelect"];
    ports?: Array<{ label: string; powerW: number; protocol?: string; active: boolean }>;
  }> = adopted.map((dev) => {
    const matched = dev.entityIds.map((id) => statesById.get(id)).filter((s): s is HaEntityState => Boolean(s));
    const live = buildDeviceLiveView(dev, statesById);
    const analysis = analyzeDeviceTelemetry(matched);
    const compact = buildCompactDeviceCard(matched, analysis);
    const ports = (live.decodedReadings ?? []).map((r) => ({
      label: r.label,
      powerW: typeof r.powerW === "number" ? r.powerW : 0,
      ...(typeof r.protocol === "string" && r.protocol ? { protocol: r.protocol } : {}),
      active: r.active,
    }));
    const totalPowerW = ports.length ? Number(ports.reduce((sum, p) => sum + p.powerW, 0).toFixed(1)) : undefined;
    return {
      deviceKey: dev.deviceKey,
      alias: dev.alias,
      domains: dev.domains,
      online: live.online,
      ...(live.powerState ? { powerState: live.powerState } : {}),
      ...(typeof live.brightnessPct === "number" ? { brightnessPct: live.brightnessPct } : {}),
      ...(totalPowerW !== undefined ? { totalPowerW } : {}),
      summary: compact.briefSummary,
      ...(compact.metrics.length ? { metrics: compact.metrics } : {}),
      ...(compact.quickSlider ? { quickSlider: compact.quickSlider } : {}),
      ...(compact.quickSelect ? { quickSelect: compact.quickSelect } : {}),
      ...(ports.length ? { ports } : {}),
    };
  });
  if (!sh.customClient) {
    const deskSummary = await buildDeskDeviceSummary().catch(() => null);
    if (deskSummary) items.push(deskSummary);
  }
  return items;
}

export function getPendingSmartHomeOffer(now = Date.now()): PendingDiscoveryOffer | null {
  if (sh.pendingDiscovery && now - sh.pendingDiscovery.offeredAt > PENDING_TTL_MS) {
    sh.pendingDiscovery = null;
  }
  return sh.pendingDiscovery;
}

export async function discoverSmartDevices(now = Date.now(), opts: { syncCloud?: boolean } = {}): Promise<{
  ok: boolean;
  newDevices: DiscoveredDeviceGroup[];
  adoptedCount: number;
  allGroups: DiscoveredDeviceGroup[];
  cloudSyncedAdded?: number;
  resolvedHandoffs?: { todoId: number; what: string; deviceName: string }[];
  error?: string;
}> {
  const { url, token, tokenSet } = getSmartHomeHubConfig();
  if (privacyOn() && !isLocalHubUrl(url)) {
    return { ok: false, newDevices: [], adoptedCount: loadStore().adopted.length, allGroups: [], error: "隐私模式已开启，禁止访问外网中枢" };
  }
  if (!sh.customClient && !tokenSet) {
    return { ok: false, newDevices: [], adoptedCount: loadStore().adopted.length, allGroups: [], error: "尚未配置 Home Assistant 访问令牌（PARTITA_HA_TOKEN）" };
  }
  try {
    let cloudSyncedAdded = 0;
    if (!sh.customClient && opts.syncCloud !== false && tokenSet) {
      const prevCount = (await activeClient().listStates().catch(() => [] as HaEntityState[])).length;
      const synced = await syncXiaomiHomeDevices(url, token, { now });
      cloudSyncedAdded = synced.added;
      if (synced.changed) {
        const deadline = Date.now() + 8_000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 1_000));
          const curCount = (await activeClient().listStates().catch(() => [] as HaEntityState[])).length;
          if (curCount > prevCount) break;
        }
      }
    }
    const states = await fetchEnrichedStates(activeClient());
    const groups = groupHaEntities(states);
    const s = loadStore();
    const adoptedKeys = new Set(s.adopted.map((d) => d.deviceKey));
    const adoptedEntities = new Set(s.adopted.flatMap((d) => d.entityIds));
    const ignoredKeys = new Set(s.ignored);

    for (const dev of s.adopted) {
      syncAdoptedToManifest(dev, states, now);
    }

    const newDevices = groups.filter(
      (g) =>
        !adoptedKeys.has(g.deviceKey) &&
        !ignoredKeys.has(g.deviceKey) &&
        !g.entities.every((e) => adoptedEntities.has(e.entityId)),
    );

    let resolvedHandoffs: { todoId: number; what: string; deviceName: string }[] = [];
    if (newDevices.length > 0) {
      const first = newDevices[0];
      sh.pendingDiscovery = {
        deviceKey: first.deviceKey,
        suggestedName: first.suggestedName,
        capabilitiesSummary: first.capabilitiesSummary,
        domains: first.domains,
        entityIds: first.entities.map((e) => e.entityId),
        offeredAt: now,
      };
      resolvedHandoffs = resolveDeviceHandoffTodos(newDevices);
      if (resolvedHandoffs.length > 0) {
        for (const h of resolvedHandoffs) {
          console.log(`[设备交接] 发现新设备「${h.deviceName}」→ 已自动核销交接待办 #${h.todoId}「${h.what}」`);
        }
      }
    }

    return {
      ok: true,
      newDevices,
      adoptedCount: s.adopted.length,
      allGroups: groups,
      ...(cloudSyncedAdded > 0 ? { cloudSyncedAdded } : {}),
      ...(resolvedHandoffs.length > 0 ? { resolvedHandoffs } : {}),
    };
  } catch (e) {
    return {
      ok: false,
      newDevices: [],
      adoptedCount: loadStore().adopted.length,
      allGroups: [],
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export function formatEntityReading(s: HaEntityState): string {
  const domain = s.entity_id.split(".")[0];
  const label = typeof s.attributes.friendly_name === "string" ? s.attributes.friendly_name : s.entity_id;
  if (s.state === "unavailable" || s.state === "unknown") return `${label}：离线（${s.state}）`;
  if (domain === "light") {
    if (s.state === "off") return "关闭";
    const parts = ["开启"];
    if (typeof s.attributes.brightness === "number") {
      parts.push(`亮度 ${Math.round((s.attributes.brightness / 255) * 100)}%`);
    }
    if (typeof s.attributes.color_temp_kelvin === "number") {
      parts.push(`色温 ${Math.round(s.attributes.color_temp_kelvin)}K`);
    }
    return parts.join("，");
  }
  if (domain === "switch") return `${label}：${s.state === "on" ? "开启" : "关闭"}`;
  if (domain === "binary_sensor") {
    const dc = String(s.attributes?.device_class ?? "").toLowerCase();
    const isOn = s.state === "on";
    if (dc === "motion" || dc === "occupancy" || dc === "presence" || /motion|occupancy|presence|pir/i.test(s.entity_id)) {
      return `${label}：${isOn ? "检测到有人" : "无人"}`;
    }
    if (dc === "door" || dc === "window" || dc === "opening" || dc === "garage_door") {
      return `${label}：${isOn ? "已打开" : "已关闭"}`;
    }
    if (dc === "battery") {
      return `${label}：${isOn ? "电量偏低" : "电量正常"}`;
    }
    if (dc === "plug" || dc === "power") {
      return `${label}：${isOn ? "已通电" : "未通电"}`;
    }
    return `${label}：${isOn ? "触发" : "正常"}`;
  }
  if (domain === "camera") {
    const stateZh = s.state === "recording" ? "录像中" : s.state === "streaming" ? "推流中" : s.state === "idle" ? "待机就绪" : s.state;
    return `${label}：${stateZh}`;
  }
  if (domain === "select") return `${label}：${s.state}`;
  if (domain === "number") {
    const unit = typeof s.attributes.unit_of_measurement === "string" ? s.attributes.unit_of_measurement : "";
    return `${label}：${s.state}${unit ? ` ${unit}` : ""}`;
  }
  const unit = typeof s.attributes.unit_of_measurement === "string" ? s.attributes.unit_of_measurement : "";
  return `${label}：${s.state}${unit ? ` ${unit}` : ""}`;
}

export async function readSmartDeviceState(dev: AdoptedSmartDevice, now = Date.now()): Promise<{
  ok: boolean;
  online: boolean;
  summary: string;
  states: HaEntityState[];
}> {
  const states: HaEntityState[] = [];
  try {
    if (dev.entityIds.length > 3) {
      const wanted = new Set(dev.entityIds);
      const all = await activeClient().listStates();
      for (const st of all) {
        if (wanted.has(st.entity_id)) states.push(st);
      }
    } else {
      for (const eid of dev.entityIds) {
        const st = await activeClient().getState(eid);
        if (st) states.push(st);
      }
    }
  } catch (e) {
    return { ok: false, online: false, summary: `连接本地中枢失败：${e instanceof Error ? e.message : String(e)}`, states: [] };
  }
  if (!states.length) {
    return { ok: false, online: false, summary: `「${dev.alias}」在中枢里找不到了（可能已移除）`, states: [] };
  }
  const online = states.some((s) => s.state !== "unavailable" && s.state !== "unknown");
  syncAdoptedToManifest(dev, states, now);
  if (!online) {
    return { ok: true, online: false, summary: `「${dev.alias}」当前离线（可能断电或掉网了）`, states };
  }
  const desc = summarizeDeviceReadings(states);
  return { ok: true, online: true, summary: `「${dev.alias}」当前在线：${desc}`, states };
}

export const INTERNAL_ENTITY_SUMMARY_RE = /(?:location_id|slide_param|protocol_ctl|weather_fault|model_type|_ptl_|bind_flag|port_(?:one|two|three|four)_info)/i;

function summarizeDeviceReadings(states: HaEntityState[]): string {
  const usable = states.filter((s) => s.state !== "unavailable" && s.state !== "unknown");
  const pool = usable.length ? usable : states;
  const analysis = analyzeDeviceTelemetry(pool);
  const decodedParts: string[] = [];
  if (analysis.decoded.length) {
    const activePorts = analysis.decoded.filter((d) => d.active);
    const standbyPorts = analysis.decoded.filter((d) => !d.active && d.summary !== "空闲");
    for (const d of activePorts) decodedParts.push(`${d.label} ${d.summary}`);
    for (const d of standbyPorts) decodedParts.push(`${d.label} ${d.summary}`);
    const idleCount = analysis.decoded.length - activePorts.length - standbyPorts.length;
    if (idleCount > 0 && (activePorts.length > 0 || standbyPorts.length > 0)) {
      decodedParts.push(`其余 ${idleCount} 口空闲`);
    } else if (activePorts.length === 0 && standbyPorts.length === 0) {
      decodedParts.push(`各口空闲`);
    }
  }
  const opaqueSet = new Set(analysis.opaqueEntityIds);
  const clean = pool.filter(
    (s) =>
      !analysis.consumedEntityIds.has(s.entity_id)
      && !opaqueSet.has(s.entity_id)
      && !INTERNAL_ENTITY_SUMMARY_RE.test(s.entity_id),
  );
  if (pool.length <= 6 && !decodedParts.length && !opaqueSet.size) {
    return pool.map(formatEntityReading).join("；");
  }
  const picked = clean.length ? clean : pool.filter((s) => !analysis.consumedEntityIds.has(s.entity_id));
  const rank = (s: HaEntityState): number => {
    if (s.entity_id.startsWith("light.")) return 0;
    if (s.entity_id.startsWith("sensor.") && (s.attributes?.unit_of_measurement || /power|watt|功率|temp|hum/i.test(s.entity_id))) return 1;
    if (s.entity_id.startsWith("number.") && /backlight|bright|亮度/i.test(s.entity_id)) return 2;
    if (s.entity_id.startsWith("select.") && /scene|mode|模式|saver/i.test(s.entity_id)) return 3;
    if (s.entity_id.startsWith("switch.") && !/beep|led|indicator/i.test(s.entity_id)) return 4;
    return 5;
  };
  const sorted = [...picked].sort((a, b) => rank(a) - rank(b));
  const maxRest = Math.max(2, 8 - decodedParts.length);
  const restParts = sorted.slice(0, maxRest).map(formatEntityReading);
  const combined = [...restParts.filter((x) => /总功率|功率|W\b/.test(x)), ...decodedParts, ...restParts.filter((x) => !/总功率|功率|W\b/.test(x))];
  const summary = combined.join("；");
  return sorted.length > maxRest ? `${summary}（共 ${pool.length} 项实体）` : summary;
}

export async function adoptSmartDevice(
  params: { deviceKey: string; alias?: string; now?: number },
): Promise<{ ok: boolean; device?: AdoptedSmartDevice; message: string }> {
  const now = params.now ?? Date.now();
  const disc = await discoverSmartDevices(now, { syncCloud: false });
  if (!disc.ok) return { ok: false, message: `接管失败：${disc.error}` };
  const group = disc.allGroups.find((g) => g.deviceKey === params.deviceKey);
  if (!group) return { ok: false, message: `中枢里没找到设备 ${params.deviceKey}` };

  const alias = (params.alias || group.suggestedName).trim().slice(0, 24) || group.suggestedName;
  const aliases = [...new Set([alias, group.suggestedName].filter(Boolean))];
  const dev: AdoptedSmartDevice = {
    deviceKey: group.deviceKey,
    alias,
    aliases,
    domains: group.domains,
    entityIds: group.entities.map((e) => e.entityId),
    capabilitiesSummary: group.capabilitiesSummary,
    riskTier: group.domains.includes("switch") && !group.domains.includes("light") ? "power_switch" : "normal",
    adoptedAt: now,
  };

  const s = loadStore();
  s.adopted = [dev, ...s.adopted.filter((d) => d.deviceKey !== dev.deviceKey)];
  s.ignored = s.ignored.filter((k) => k !== dev.deviceKey);
  saveStore();
  if (sh.pendingDiscovery?.deviceKey === dev.deviceKey) sh.pendingDiscovery = null;

  const check = await readSmartDeviceState(dev, now);
  return {
    ok: true,
    device: dev,
    message: `已接管「${dev.alias}」（${dev.capabilitiesSummary}）。自检结果：${check.summary}`,
  };
}

export function ignoreSmartDevice(deviceKey: string): { ok: boolean; message: string } {
  const s = loadStore();
  if (!s.ignored.includes(deviceKey)) {
    s.ignored.push(deviceKey);
    saveStore();
  }
  if (sh.pendingDiscovery?.deviceKey === deviceKey) sh.pendingDiscovery = null;
  return { ok: true, message: "好，已忽略这台设备，不再反复提醒你接管。" };
}

export function renameAdoptedSmartDevice(deviceKey: string, nextAlias: string): { ok: boolean; message: string; device?: AdoptedSmartDevice } {
  const clean = nextAlias.trim().slice(0, 24);
  if (!clean) return { ok: false, message: "名称不能为空。" };
  const s = loadStore();
  const dev = s.adopted.find((d) => d.deviceKey === deviceKey);
  if (!dev) return { ok: false, message: "未找到该已接管设备。" };
  dev.alias = clean;
  dev.aliases = [...new Set([clean, ...dev.aliases])].slice(0, 6);
  saveStore();
  syncAdoptedToManifest(dev);
  return { ok: true, message: `已改名为「${clean}」。`, device: dev };
}

function isCameraDeviceLike(
  dev?: Pick<AdoptedSmartDevice, "domains" | "alias" | "aliases" | "entityIds" | "purpose"> | null,
  fallbackName = "",
): boolean {
  if (dev?.domains?.includes("camera")) return true;
  if (dev?.entityIds?.some((id) => id.startsWith("camera."))) return true;
  const text = [dev?.alias, ...(dev?.aliases ?? []), dev?.purpose, ...(dev?.entityIds ?? []), fallbackName]
    .filter(Boolean)
    .join(" ");
  return CAMERA_TEXT_CUE_RE.test(text);
}

export function resolveAdoptedDeviceArea(
  dev?: Pick<AdoptedSmartDevice, "area" | "alias" | "aliases" | "entityIds" | "purpose" | "domains"> | null,
  fallbackName = "",
): string {
  const explicit = dev?.area?.trim();
  if (explicit) return explicit;
  const inferred = inferAreaFromText(
    [dev?.alias, ...(dev?.aliases ?? []), dev?.purpose, ...(dev?.entityIds ?? []), fallbackName]
      .filter(Boolean)
      .join(" "),
  );
  if (inferred) return inferred;
  return isCameraDeviceLike(dev, fallbackName) ? "未分配" : DEFAULT_DESK_AREA;
}

export function syncConfiguredAreaCameras(): void {
  const s = loadStore();
  const enabledAreas = new Set<string>();
  const allCameraAreas = new Set<string>();
  for (const d of s.adopted) {
    if (!d.domains.includes("camera")) continue;
    const area = resolveAdoptedDeviceArea(d);
    if (!area || area === "未分配" || area === DEFAULT_DESK_AREA) continue;
    allCameraAreas.add(area);
    if (d.faceRecognitionEnabled) enabledAreas.add(area);
  }
  for (const area of allCameraAreas) {
    setAreaHasCamera(area, enabledAreas.has(area));
  }
}

export function updateSmartDeviceArea(deviceKey: string, area: string): { ok: boolean; message: string; device?: AdoptedSmartDevice } {
  const clean = area.trim().slice(0, 16);
  const s = loadStore();
  const dev = s.adopted.find((d) => d.deviceKey === deviceKey);
  if (!dev) return { ok: false, message: "未找到该已接管设备。" };
  const prevArea = resolveAdoptedDeviceArea(dev);
  if (clean) dev.area = clean;
  else delete dev.area;
  saveStore();
  const resolved = resolveAdoptedDeviceArea(dev);
  if (dev.domains.includes("camera") && prevArea && prevArea !== resolved && prevArea !== DEFAULT_DESK_AREA && prevArea !== "未分配") {
    setAreaHasCamera(prevArea, false);
  }
  syncConfiguredAreaCameras();
  return { ok: true, message: `已将「${dev.alias}」归属区域设为「${resolved}」。`, device: { ...dev, area: resolved } };
}

export function updateSmartDeviceFaceRecognition(
  deviceKey: string,
  enabled: boolean,
): { ok: boolean; message: string; device?: AdoptedSmartDevice } {
  const s = loadStore();
  const dev = s.adopted.find((d) => d.deviceKey === deviceKey);
  if (!dev) return { ok: false, message: "未找到该已接管设备。" };
  if (!dev.domains.includes("camera")) {
    return { ok: false, message: `「${dev.alias}」不是摄像头设备，无需配置人脸核验。` };
  }
  const area = resolveAdoptedDeviceArea(dev);
  if (enabled && area === "未分配") {
    return { ok: false, message: `请先为「${dev.alias}」指定所属房间区域（如客厅/玄关），再开启人脸核验。` };
  }
  dev.faceRecognitionEnabled = Boolean(enabled);
  saveStore();
  syncAdoptedToManifest(dev);
  syncConfiguredAreaCameras();
  return {
    ok: true,
    message: enabled
      ? `已为「${dev.alias}」（${area}）开启事件触发离线人脸核验（仅本区域有人/移动时抓拍 1 帧，不落盘、不上云）。`
      : `已关闭「${dev.alias}」（${area}）的人脸核验（本区域仍可按普通传感器有人开灯）。`,
    device: { ...dev, area },
  };
}

export function updateSmartDevicePurpose(deviceKey: string, purpose: string): { ok: boolean; message: string; device?: AdoptedSmartDevice } {
  const clean = purpose.trim().slice(0, 120);
  const s = loadStore();
  const dev = s.adopted.find((d) => d.deviceKey === deviceKey);
  if (!dev) return { ok: false, message: "未找到该已接管设备。" };
  if (clean) dev.purpose = clean;
  else delete dev.purpose;
  saveStore();
  return { ok: true, message: clean ? `已更新「${dev.alias}」用途备注。` : `已清空「${dev.alias}」用途备注。`, device: dev };
}

export function removeAdoptedSmartDevice(deviceKey: string): { ok: boolean; message: string } {
  const s = loadStore();
  const target = s.adopted.find((d) => d.deviceKey === deviceKey);
  const before = s.adopted.length;
  s.adopted = s.adopted.filter((d) => d.deviceKey !== deviceKey);
  if (s.adopted.length === before) return { ok: false, message: "未找到该已接管设备。" };
  saveStore();
  if (target?.domains.includes("camera")) {
    const area = resolveAdoptedDeviceArea(target);
    if (area && area !== DEFAULT_DESK_AREA && area !== "未分配") setAreaHasCamera(area, false);
    lastCameraDeviceProbeDiag.delete(deviceKey);
    syncConfiguredAreaCameras();
  }
  return { ok: true, message: "已移除该设备（可随时重新扫描接管）。" };
}

export function buildDeviceLiveView(dev: AdoptedSmartDevice, statesById: Map<string, HaEntityState>): AdoptedDeviceLiveView {
  const matched = dev.entityIds.map((id) => statesById.get(id)).filter((s): s is HaEntityState => Boolean(s));
  if (!matched.length) return { online: false, summary: "中枢里暂未读到实体" };
  const online = matched.some((s) => s.state !== "unavailable" && s.state !== "unknown");
  if (!online) return { online: false, summary: "离线（可能断电）" };
  const light = matched.find((s) => s.entity_id.startsWith("light."));
  const modes = Array.isArray(light?.attributes?.supported_color_modes)
    ? light!.attributes.supported_color_modes.map(String)
    : [];
  const brightnessPct = typeof light?.attributes?.brightness === "number"
    ? Math.round((light.attributes.brightness / 255) * 100)
    : undefined;
  const colorTempKelvin = typeof light?.attributes?.color_temp_kelvin === "number"
    ? Math.round(light.attributes.color_temp_kelvin)
    : undefined;
  const minKelvin = typeof light?.attributes?.min_color_temp_kelvin === "number" ? light.attributes.min_color_temp_kelvin : 2000;
  const maxKelvin = typeof light?.attributes?.max_color_temp_kelvin === "number" ? light.attributes.max_color_temp_kelvin : 6500;
  const primarySwitch =
    matched.find((s) => s.entity_id.startsWith("switch.") && !INTERNAL_ENTITY_SUMMARY_RE.test(s.entity_id) && !/(?:beep|buzzer|led|indicator|s_switch)/i.test(s.entity_id))
    ?? matched.find((s) => s.entity_id.startsWith("switch.") && !INTERNAL_ENTITY_SUMMARY_RE.test(s.entity_id));
  const analysis = analyzeDeviceTelemetry(matched);
  return {
    online: true,
    powerState: light?.state ?? primarySwitch?.state ?? matched[0].state,
    ...(brightnessPct !== undefined ? { brightnessPct } : {}),
    ...(colorTempKelvin !== undefined ? { colorTempKelvin } : {}),
    ...(light ? {
      minKelvin,
      maxKelvin,
      supportsBrightness: modes.some((m) => m !== "onoff") || brightnessPct !== undefined,
      supportsColorTemp: modes.includes("color_temp") || colorTempKelvin !== undefined,
      supportsRgb: modes.some((m) => /rgb|hs|xy/.test(m)),
    } : {}),
    summary: summarizeDeviceReadings(matched),
    ...(analysis.decoderName ? { decoderName: analysis.decoderName } : {}),
    ...(analysis.decoded.length ? { decodedReadings: analysis.decoded } : {}),
    ...(analysis.controls.length ? { controls: analysis.controls } : {}),
    ...(analysis.opaqueEntityIds.length ? { opaqueCount: analysis.opaqueEntityIds.length, opaqueLabels: analysis.opaqueLabels } : {}),
  };
}

export function formatSmartHomeUserNotice(raw: string): string {
  let s = String(raw || "").trim();
  if (!s) return "";
  s = s.replace(/^【[^】]+】\s*/, "");
  s = s.replace(/[。！]?\s*直接用一句简短自然的口语[\s\S]*$/g, "");
  s = s.replace(/[。！]?\s*请(?:简短自然地|如实)?告诉(?:主人|用户)[^。！]*[。！]?/g, "");
  s = s.replace(/[，,]?\s*绝不假装成功[。！]?/g, "");
  s = s.replace(/^已(?:帮(?:主人|用户))?把「([^」]+)」/, "已把「$1」");
  s = s.replace(/^尝试把「([^」]+)」([^失败]+)失败[:：]\s*/, "未能把「$1」$2：");
  s = s.replace(/[，,]\s*实际(?:读回)?状态[:：]\s*([^。]+)[。]?/, "（$1）");
  s = s.replace(/[。]+$/, "").trim();
  return s;
}
