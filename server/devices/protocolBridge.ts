import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { allowedOrigin, checkAccess, isLoopback } from "../access";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { evaluateDeviceAction } from "./deviceActions";
import {
  listDeviceResilienceSnapshot,
  recordDeviceFailure,
  recordDeviceOffline,
  recordDeviceSuccess,
  shouldSuppressAutoAction,
} from "./deviceResilience";
import {
  type DeviceInputKind,
  type DeviceInputSpec,
  type DeviceManifestAction,
  getDeviceManifest,
  getFreshDeviceTelemetry,
  ingestDeviceTelemetry,
  registerDeviceManifest,
  unregisterDeviceManifest,
} from "./manifest";
import type { DeviceCard } from "./deviceCards";

export type ProtocolBridgeMode = "webhook_push" | "http_poll";

export interface BridgeActionRoute {
  id: string;
  name: string;
  method: "GET" | "POST" | "PUT";
  url: string;
  bodyTemplate?: string;
  headers?: Record<string, string>;
  safety?: "normal" | "hard_floor";
}

export interface ProtocolBridgeConfig {
  id: string;
  name: string;
  preset: string;
  brand?: string;
  location?: string;
  mode: ProtocolBridgeMode;
  enabled: boolean;
  pollUrl?: string;
  pollIntervalSec: number;
  extractors: Record<string, string>;
  inputs: DeviceInputSpec[];
  actions: BridgeActionRoute[];
  createdAt: number;
  updatedAt: number;
}

export interface ProtocolPresetSpec {
  id: string;
  name: string;
  subtitle: string;
  mode: ProtocolBridgeMode;
  defaultPollPath?: string;
  pollIntervalSec: number;
  extractors: Record<string, string>;
  inputs: DeviceInputSpec[];
  sampleActions: Array<Omit<BridgeActionRoute, "url"> & { urlSuffix: string }>;
}

export const PROTOCOL_PRESETS: readonly ProtocolPresetSpec[] = [
  {
    id: "shelly_gen2",
    name: "Shelly Gen2 / Plus 局域网插座",
    subtitle: "局域网直连 RPC，无需云端与 HA，自动采集开关与实时功率",
    mode: "http_poll",
    defaultPollPath: "/rpc/Switch.GetStatus?id=0",
    pollIntervalSec: 30,
    extractors: { on: "output", powerW: "apower", voltageV: "voltage", tempC: "temperature.tC" },
    inputs: [
      { id: "on", kind: "state", label: "开关状态" },
      { id: "powerW", kind: "power", label: "实时功率", unit: "W" },
      { id: "voltageV", kind: "power", label: "电压", unit: "V" },
      { id: "tempC", kind: "temperature", label: "内部温度", unit: "℃" },
    ],
    sampleActions: [
      { id: "turn_on", name: "打开开关", method: "GET", urlSuffix: "/rpc/Switch.Set?id=0&on=true" },
      { id: "turn_off", name: "关闭开关", method: "GET", urlSuffix: "/rpc/Switch.Set?id=0&on=false" },
    ],
  },
  {
    id: "tasmota_http",
    name: "Tasmota 开源固件设备",
    subtitle: "局域网 HTTP Cmnd 协议，兼容大部分改装插座/继电器/温湿度传感器",
    mode: "http_poll",
    defaultPollPath: "/cm?cmnd=Status%2010",
    pollIntervalSec: 45,
    extractors: { tempC: "StatusSNS.DHT11.Temperature", humidity: "StatusSNS.DHT11.Humidity", powerW: "StatusSNS.ENERGY.Power" },
    inputs: [
      { id: "tempC", kind: "temperature", label: "温度", unit: "℃" },
      { id: "humidity", kind: "custom", label: "湿度", unit: "%" },
      { id: "powerW", kind: "power", label: "功率", unit: "W" },
    ],
    sampleActions: [
      { id: "turn_on", name: "打开电源", method: "GET", urlSuffix: "/cm?cmnd=Power%20On" },
      { id: "turn_off", name: "关闭电源", method: "GET", urlSuffix: "/cm?cmnd=Power%20Off" },
    ],
  },
  {
    id: "esphome_rest",
    name: "ESPHome / ESP32 局域网传感器",
    subtitle: "刷了 ESPHome 的自定义传感器（温湿度/毫米波/二氧化碳/光线等）",
    mode: "http_poll",
    defaultPollPath: "/sensor/temperature",
    pollIntervalSec: 30,
    extractors: { value: "value", state: "state" },
    inputs: [
      { id: "value", kind: "custom", label: "传感器读数" },
      { id: "state", kind: "state", label: "状态文本" },
    ],
    sampleActions: [],
  },
  {
    id: "wled_light",
    name: "WLED 局域网灯带",
    subtitle: "本地 JSON API 控制开关与亮度，零云端依赖",
    mode: "http_poll",
    defaultPollPath: "/json/state",
    pollIntervalSec: 45,
    extractors: { on: "on", brightness: "bri" },
    inputs: [
      { id: "on", kind: "state", label: "开关" },
      { id: "brightness", kind: "ambient_light", label: "亮度" },
    ],
    sampleActions: [
      { id: "turn_on", name: "开灯带", method: "POST", urlSuffix: "/json/state", bodyTemplate: "{\"on\":true,\"bri\":180}" },
      { id: "turn_off", name: "关灯带", method: "POST", urlSuffix: "/json/state", bodyTemplate: "{\"on\":false}" },
    ],
  },
  {
    id: "custom_webhook",
    name: "通用 Webhook / 脚本 / MQTT 桥接",
    subtitle: "任何能发 HTTP POST 的脚本、快捷指令、Tasker、MQTT 转发器或 BLE 扫描器",
    mode: "webhook_push",
    pollIntervalSec: 60,
    extractors: {},
    inputs: [
      { id: "state", kind: "state", label: "状态" },
      { id: "value", kind: "custom", label: "数值" },
    ],
    sampleActions: [],
  },
];

interface BridgeStoreFile {
  version: 1;
  bridges: ProtocolBridgeConfig[];
}

const VALID_INPUT_KINDS = new Set<DeviceInputKind>([
  "presence", "power", "ambient_light", "temperature", "audio", "visual", "notification", "state", "custom",
]);
const POLL_TIMEOUT_MS = 4500;
const ACTION_TIMEOUT_MS = 5000;

let fileOverride: string | null = null;
let bridgesCache: Map<string, ProtocolBridgeConfig> | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
const lastPollAt = new Map<string, number>();

const storePath = () => fileOverride ?? dataPath("protocol-bridges.json");

export function _resetProtocolBridgesForTest(p: string | null = null): void {
  fileOverride = p;
  bridgesCache = null;
  lastPollAt.clear();
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

export function isSafeLocalNetworkUrl(rawUrl: string): boolean {
  let u: URL;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "0.0.0.0" || host === "metadata.google.internal") return false;
  const port = u.port || (u.protocol === "https:" ? "443" : "80");
  const isLoop = host === "localhost" || host === "127.0.0.1" || host === "::1" || /^127\./.test(host);
  if (isLoop && (port === "18765" || port === "18766")) return false;
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local") || host.endsWith(".lan")) {
    return true;
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b, c, d] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if ([a, b, c, d].some((n) => n < 0 || n > 255)) return false;
  if (a === 169 && b === 254) return false;
  if (a === 127) return true;
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

export function extractJsonPath(data: unknown, dotPath: string): string | number | boolean | undefined {
  const parts = String(dotPath || "")
    .trim()
    .split(".")
    .filter(Boolean);
  let cur: unknown = data;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    const arrMatch = /^([^[\]]+)\[(\d+)\]$/.exec(part);
    if (arrMatch) {
      const next = (cur as Record<string, unknown>)[arrMatch[1]];
      if (!Array.isArray(next)) return undefined;
      cur = next[Number(arrMatch[2])];
    } else {
      cur = (cur as Record<string, unknown>)[part];
    }
  }
  if (typeof cur === "string" || typeof cur === "number" || typeof cur === "boolean") {
    return typeof cur === "number" && !Number.isFinite(cur) ? undefined : cur;
  }
  return undefined;
}

export function extractReadingsFromPayload(
  payload: unknown,
  extractors: Readonly<Record<string, string>>,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  const entries = Object.entries(extractors);
  if (entries.length) {
    for (const [key, dotPath] of entries) {
      const v = extractJsonPath(payload, dotPath);
      if (v !== undefined) out[key] = v;
    }
    return out;
  }
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    for (const [k, v] of Object.entries(payload as Record<string, unknown>).slice(0, 16)) {
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        if (typeof v === "number" && !Number.isFinite(v)) continue;
        out[k.slice(0, 40)] = v;
      }
    }
  }
  return out;
}

function loadMap(): Map<string, ProtocolBridgeConfig> {
  if (bridgesCache) return bridgesCache;
  bridgesCache = new Map();
  try {
    if (fs.existsSync(storePath())) {
      const raw = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<BridgeStoreFile>;
      if (Array.isArray(raw.bridges)) {
        for (const b of raw.bridges) {
          if (b && typeof b.id === "string" && b.id.trim()) {
            bridgesCache.set(b.id, b);
          }
        }
      }
    }
  } catch {  }
  return bridgesCache;
}

function saveMap(): void {
  const map = loadMap();
  const p = storePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, bridges: [...map.values()] }, null, 2), "utf8");
  fs.renameSync(tmp, p);
}

function syncBridgeToManifest(cfg: ProtocolBridgeConfig, now = Date.now()): void {
  const actions: DeviceManifestAction[] = cfg.actions.map((a) => ({
    id: a.id,
    name: a.name,
    kind: "write",
    safety: a.safety === "hard_floor" ? "hard_floor" : "normal",
  }));
  registerDeviceManifest(
    {
      id: cfg.id,
      name: cfg.name,
      brand: cfg.brand || cfg.preset,
      location: cfg.location,
      category: "iot",
      reachability: "lan_or_relay",
      powerTier: 4,
      pairing: "external_script",
      inputs: cfg.inputs,
      outputs: [],
      actions,
      presenceProof: "none",
      staleAfterMs: Math.max(3 * 60_000, cfg.pollIntervalSec * 1000 * 6),
    },
    { persist: true, now },
  );
}

export function listProtocolBridges(): ProtocolBridgeConfig[] {
  return [...loadMap().values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getProtocolBridge(id: string): ProtocolBridgeConfig | undefined {
  return loadMap().get(id);
}

export function upsertProtocolBridge(
  raw: Record<string, unknown>,
  now = Date.now(),
): { ok: true; bridge: ProtocolBridgeConfig } | { ok: false; error: string } {
  const name = String(raw.name ?? "").trim().slice(0, 60);
  if (!name) return { ok: false, error: "请填写设备名称" };

  const presetId = String(raw.preset ?? "custom_webhook").trim() || "custom_webhook";
  const preset = PROTOCOL_PRESETS.find((p) => p.id === presetId);
  const mode: ProtocolBridgeMode = raw.mode === "http_poll" || raw.mode === "webhook_push"
    ? raw.mode
    : (preset?.mode ?? "webhook_push");

  const baseHost = String(raw.baseUrl ?? "").trim().replace(/\/+$/, "");
  let pollUrl = String(raw.pollUrl ?? "").trim();
  if (!pollUrl && mode === "http_poll" && baseHost && preset?.defaultPollPath) {
    pollUrl = `${/^https?:\/\//i.test(baseHost) ? baseHost : `http://${baseHost}`}${preset.defaultPollPath}`;
  }
  if (mode === "http_poll") {
    if (!pollUrl) return { ok: false, error: "局域网轮询模式需要填写 pollUrl 或设备局域网 IP" };
    if (!isSafeLocalNetworkUrl(pollUrl)) {
      return { ok: false, error: "仅允许访问本机回环或 RFC1918 局域网地址（192.168.x.x / 10.x.x.x / 172.16-31.x.x / .local）" };
    }
  }

  const rawId = String(raw.id ?? "").trim().replace(/[^a-zA-Z0-9._:-]+/g, "").slice(0, 64);
  const id = rawId || `bridge:${presetId}_${now.toString(36)}`;
  const existing = loadMap().get(id);

  const rawExtractors = raw.extractors && typeof raw.extractors === "object"
    ? (raw.extractors as Record<string, unknown>)
    : (preset?.extractors ?? {});
  const extractors: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawExtractors).slice(0, 20)) {
    const ck = k.trim().replace(/[^a-zA-Z0-9_.-]+/g, "").slice(0, 40);
    const cv = String(v ?? "").trim().slice(0, 120);
    if (ck && cv) extractors[ck] = cv;
  }

  const inputs: DeviceInputSpec[] = Array.isArray(raw.inputs) && raw.inputs.length
    ? (raw.inputs as Array<Record<string, unknown>>)
        .map((x) => {
          const iid = String(x.id ?? "").trim().slice(0, 40);
          const label = String(x.label ?? iid).trim().slice(0, 40);
          const kindRaw = String(x.kind ?? "custom") as DeviceInputKind;
          const kind: DeviceInputKind = VALID_INPUT_KINDS.has(kindRaw) ? kindRaw : "custom";
          const unit = typeof x.unit === "string" && x.unit.trim() ? x.unit.trim().slice(0, 16) : undefined;
          return iid ? { id: iid, kind, label, ...(unit ? { unit } : {}) } : null;
        })
        .filter((x): x is DeviceInputSpec => x !== null)
        .slice(0, 16)
    : (preset?.inputs.map((x) => ({ ...x })) ?? [{ id: "state", kind: "state", label: "状态" }]);

  const actions: BridgeActionRoute[] = [];
  if (Array.isArray(raw.actions)) {
    for (const a of raw.actions.slice(0, 12)) {
      if (!a || typeof a !== "object") continue;
      const o = a as Record<string, unknown>;
      const aid = String(o.id ?? "").trim().replace(/[^a-zA-Z0-9_.-]+/g, "").slice(0, 40);
      const aname = String(o.name ?? aid).trim().slice(0, 40);
      const aurl = String(o.url ?? "").trim();
      const method = o.method === "POST" || o.method === "PUT" ? o.method : "GET";
      if (!aid || !aurl) continue;
      if (!isSafeLocalNetworkUrl(aurl)) {
        return { ok: false, error: `动作「${aname}」的目标地址不是合法局域网地址` };
      }
      actions.push({
        id: aid,
        name: aname,
        method,
        url: aurl,
        ...(typeof o.bodyTemplate === "string" && o.bodyTemplate.trim() ? { bodyTemplate: o.bodyTemplate.slice(0, 500) } : {}),
        ...(o.safety === "hard_floor" ? { safety: "hard_floor" } : {}),
      });
    }
  } else if (baseHost && preset?.sampleActions.length) {
    const normalizedBase = /^https?:\/\//i.test(baseHost) ? baseHost : `http://${baseHost}`;
    if (isSafeLocalNetworkUrl(normalizedBase)) {
      for (const sa of preset.sampleActions) {
        actions.push({
          id: sa.id,
          name: sa.name,
          method: sa.method,
          url: `${normalizedBase}${sa.urlSuffix}`,
          ...(sa.bodyTemplate ? { bodyTemplate: sa.bodyTemplate } : {}),
        });
      }
    }
  }

  const pollIntervalSec = Math.max(10, Math.min(3600, Math.round(Number(raw.pollIntervalSec ?? preset?.pollIntervalSec ?? 30) || 30)));

  const bridge: ProtocolBridgeConfig = {
    id,
    name,
    preset: presetId,
    ...(typeof raw.brand === "string" && raw.brand.trim() ? { brand: raw.brand.trim().slice(0, 40) } : {}),
    ...(typeof raw.location === "string" && raw.location.trim() ? { location: raw.location.trim().slice(0, 40) } : {}),
    mode,
    enabled: raw.enabled !== false,
    ...(pollUrl ? { pollUrl } : {}),
    pollIntervalSec,
    extractors,
    inputs,
    actions,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  loadMap().set(id, bridge);
  saveMap();
  syncBridgeToManifest(bridge, now);
  return { ok: true, bridge };
}

export function deleteProtocolBridge(id: string): boolean {
  const map = loadMap();
  if (!map.delete(id)) return false;
  saveMap();
  unregisterDeviceManifest(id, true);
  return true;
}

export async function pollProtocolBridge(
  bridge: ProtocolBridgeConfig,
  opts: { now?: number; fetcher?: typeof fetch; manual?: boolean } = {},
): Promise<{ ok: boolean; readings?: Record<string, string | number | boolean>; error?: string; skippedBackoff?: boolean }> {
  const now = opts.now ?? Date.now();
  if (bridge.mode !== "http_poll" || !bridge.pollUrl) {
    return { ok: false, error: "非 HTTP 轮询设备" };
  }
  if (!isSafeLocalNetworkUrl(bridge.pollUrl)) {
    return { ok: false, error: "目标地址不满足局域网安全白名单" };
  }
  if (!opts.manual) {
    const guard = shouldSuppressAutoAction(bridge.id, now);
    if (guard.suppress) return { ok: false, skippedBackoff: true, error: guard.reason };
  }

  const fetchImpl = opts.fetcher ?? fetch;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), POLL_TIMEOUT_MS);
  try {
    const res = await fetchImpl(bridge.pollUrl, { signal: ctl.signal });
    if (!res.ok) {
      const err = `HTTP ${res.status}`;
      recordDeviceFailure(bridge.id, err, now);
      return { ok: false, error: err };
    }
    const json = (await res.json()) as unknown;
    const readings = extractReadingsFromPayload(json, bridge.extractors);
    ingestDeviceTelemetry({ deviceId: bridge.id, readings, via: "http_poll", at: now }, now);
    recordDeviceSuccess(bridge.id, now);
    return { ok: true, readings };
  } catch (e) {
    const err = e instanceof Error ? e.message : "轮询失败";
    recordDeviceFailure(bridge.id, err, now);
    return { ok: false, error: err };
  } finally {
    clearTimeout(t);
  }
}

export async function executeBridgeAction(
  deviceId: string,
  actionId: string,
  params: Record<string, unknown> = {},
  opts: { now?: number; fromAutoScene?: boolean; fetcher?: typeof fetch } = {},
): Promise<{ ok: boolean; message: string; skippedOffline?: boolean }> {
  const now = opts.now ?? Date.now();
  if (privacyOn()) return { ok: false, message: "隐私模式开启中，已跳过设备控制" };

  const bridge = getProtocolBridge(deviceId);
  const manifest = getDeviceManifest(deviceId);
  if (!bridge || !manifest) return { ok: false, message: "未找到该通用协议设备" };

  const route = bridge.actions.find((a) => a.id === actionId);
  if (!route) return { ok: false, message: `设备「${bridge.name}」不支持动作 ${actionId}` };
  if (!isSafeLocalNetworkUrl(route.url)) return { ok: false, message: "目标动作地址不在局域网白名单内" };

  if (opts.fromAutoScene) {
    const guard = shouldSuppressAutoAction(bridge.id, now);
    if (guard.suppress) {
      return { ok: false, skippedOffline: true, message: `设备「${bridge.name}」${guard.reason ?? "离线冷却中"}` };
    }
  }

  const fakeCard: DeviceCard = {
    id: manifest.id,
    name: manifest.name,
    category: manifest.category,
    reachability: manifest.reachability,
    powerTier: manifest.powerTier,
    pairing: manifest.pairing,
    sources: [],
    delivery: { channels: [], replyModes: [], supportsAmbient: false },
    presenceProof: { how: "none", scope: "none" },
    actions: manifest.actions.map((a) => ({ id: a.id, name: a.name, kind: a.kind, safety: a.safety })),
    probe: () => ({ state: "online", detail: "", lastAt: now }),
  };
  const evalRes = evaluateDeviceAction(fakeCard, actionId, {
    allowAutoWrite: opts.fromAutoScene === true,
    ownerGrantedDevice: true,
  });
  if (opts.fromAutoScene && (evalRes.decision === "floor" || evalRes.decision === "deny")) {
    return { ok: false, message: evalRes.reason };
  }

  let body: string | undefined;
  if (route.bodyTemplate && route.method !== "GET") {
    body = route.bodyTemplate.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(params[k] ?? ""));
  }

  const fetchImpl = opts.fetcher ?? fetch;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ACTION_TIMEOUT_MS);
  try {
    const res = await fetchImpl(route.url, {
      method: route.method,
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(route.headers ?? {}),
      },
      ...(body ? { body } : {}),
      signal: ctl.signal,
    });
    if (!res.ok) {
      const err = `HTTP ${res.status}`;
      recordDeviceFailure(bridge.id, err, now);
      return { ok: false, message: `执行「${bridge.name}·${route.name}」失败（${err}）` };
    }
    recordDeviceSuccess(bridge.id, now);
    return { ok: true, message: `已执行「${bridge.name} · ${route.name}」` };
  } catch (e) {
    const err = e instanceof Error ? e.message : "网络异常";
    recordDeviceOffline(bridge.id, err, now);
    return { ok: false, skippedOffline: opts.fromAutoScene === true, message: `执行「${bridge.name}·${route.name}」失败（${err}）` };
  } finally {
    clearTimeout(t);
  }
}

export function startProtocolBridges(): void {
  const map = loadMap();
  const now = Date.now();
  for (const b of map.values()) {
    if (b.enabled) syncBridgeToManifest(b, now);
  }
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    if (privacyOn()) return;
    const t = Date.now();
    for (const b of loadMap().values()) {
      if (!b.enabled || b.mode !== "http_poll" || !b.pollUrl) continue;
      const last = lastPollAt.get(b.id) ?? 0;
      if (t - last < b.pollIntervalSec * 1000) continue;
      lastPollAt.set(b.id, t);
      void pollProtocolBridge(b, { now: t }).catch(() => {});
    }
  }, 15_000);
  pollTimer.unref?.();
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(body));
}

function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total > 128 * 1024) {
        reject(new Error("body_too_large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        const s = Buffer.concat(chunks).toString("utf8").trim();
        resolve(s ? (JSON.parse(s) as Record<string, unknown>) : {});
      } catch {
        reject(new Error("bad_json"));
      }
    });
    req.on("error", reject);
  });
}

export async function handleProtocolBridgeHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
  if (!pathname.startsWith("/api/devices/bridges")) return false;

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return true;
  }

  const remote = req.socket?.remoteAddress;
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
  if (!isLoopback(remote) || !allowedOrigin(origin)) {
    sendJson(res, 403, { ok: false, error: "仅允许本机回环或局域网信任源访问协议桥接接口" });
    return true;
  }
  const gate = checkAccess({ remoteAddress: remote, origin, url: req.url, door: "http" });
  if (!gate.ok) {
    sendJson(res, 403, { ok: false, error: gate.why });
    return true;
  }

  const now = Date.now();

  if (req.method === "GET" && pathname === "/api/devices/bridges") {
    const bridges = listProtocolBridges().map((b) => ({
      ...b,
      telemetry: getFreshDeviceTelemetry(b.id, now),
    }));
    sendJson(res, 200, {
      ok: true,
      presets: PROTOCOL_PRESETS,
      bridges,
      resilience: listDeviceResilienceSnapshot(now).slice(0, 24),
    });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/devices/bridges") {
    try {
      const body = await readJson(req);
      const r = upsertProtocolBridge(body, now);
      sendJson(res, r.ok ? 200 : 400, r);
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : "bad_request" });
    }
    return true;
  }

  const idPush = /^\/api\/devices\/bridges\/([^/]+)\/push$/.exec(pathname);
  if (req.method === "POST" && idPush) {
    const id = decodeURIComponent(idPush[1]);
    const b = getProtocolBridge(id);
    if (!b) { sendJson(res, 404, { ok: false, error: "未找到该桥接设备" }); return true; }
    try {
      const body = await readJson(req);
      const readings = extractReadingsFromPayload(body.readings ?? body, b.extractors);
      const r = ingestDeviceTelemetry({ deviceId: b.id, readings, via: "webhook_push", at: now }, now);
      sendJson(res, r.ok ? 200 : 400, r);
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : "push_failed" });
    }
    return true;
  }

  const idTest = /^\/api\/devices\/bridges\/([^/]+)\/test$/.exec(pathname);
  if (req.method === "POST" && idTest) {
    const id = decodeURIComponent(idTest[1]);
    const b = getProtocolBridge(id);
    if (!b) { sendJson(res, 404, { ok: false, error: "未找到该桥接设备" }); return true; }
    if (b.mode === "http_poll") {
      const r = await pollProtocolBridge(b, { now, manual: true });
      sendJson(res, r.ok ? 200 : 502, r);
    } else {
      const st = getFreshDeviceTelemetry(b.id, now);
      sendJson(res, 200, { ok: true, mode: "webhook_push", telemetry: st, pushEndpoint: `/api/devices/bridges/${encodeURIComponent(b.id)}/push` });
    }
    return true;
  }

  const idAction = /^\/api\/devices\/bridges\/([^/]+)\/action$/.exec(pathname);
  if (req.method === "POST" && idAction) {
    const id = decodeURIComponent(idAction[1]);
    try {
      const body = await readJson(req);
      const actionId = String(body.actionId ?? "").trim();
      const params = body.params && typeof body.params === "object" ? (body.params as Record<string, unknown>) : {};
      const r = await executeBridgeAction(id, actionId, params, { now });
      sendJson(res, r.ok ? 200 : 400, r);
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : "action_failed" });
    }
    return true;
  }

  const idDel = /^\/api\/devices\/bridges\/([^/]+)$/.exec(pathname);
  if (req.method === "DELETE" && idDel) {
    const id = decodeURIComponent(idDel[1]);
    sendJson(res, 200, { ok: deleteProtocolBridge(id) });
    return true;
  }

  sendJson(res, 404, { ok: false, error: "not_found" });
  return true;
}
