import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { allowedOrigin, checkAccess, isLoopback } from "../access";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { evaluateDeviceAction } from "./deviceActions";
import { recordDeviceSuccess } from "./deviceResilience";
import {
  type DeliveryChannel,
  type DeliveryReplyCapability,
  type DeviceActionSpec,
  type DeviceCard,
  type DeviceCategory,
  type DevicePairing,
  type DevicePowerTier,
  type DevicePresenceProof,
  type DeviceReachability,
  HARD_FLOOR_DEVICE_RE,
  inspectAllDeviceCards,
  registerDeviceCard,
} from "./deviceCards";

export type DeviceInputKind =
  | "presence"
  | "power"
  | "ambient_light"
  | "temperature"
  | "audio"
  | "visual"
  | "notification"
  | "state"
  | "custom";

export type OutputIntrusiveness = "silent" | "gentle" | "normal" | "loud";

export interface DeviceInputSpec {
  id: string;
  kind: DeviceInputKind;
  label: string;
  unit?: string;
  localOnly?: boolean;
}

export interface DeviceOutputSpec {
  channel: DeliveryChannel;
  intrusiveness: OutputIntrusiveness;
  maxChars?: number;
  note?: string;
}

export interface DeviceActionParamSpec {
  type: "string" | "number" | "boolean";
  min?: number;
  max?: number;
  enum?: readonly string[];
  required?: boolean;
  desc?: string;
}

export interface DeviceManifestAction {
  id: string;
  name: string;
  kind: "read" | "write";
  safety: "normal" | "hard_floor";
  readbackAction?: string;
  paramsSchema?: Record<string, DeviceActionParamSpec>;
  mcpToolId?: string;
}

export interface DeviceManifest {
  id: string;
  name: string;
  brand?: string;
  location?: string;
  category: DeviceCategory;
  reachability: DeviceReachability;
  powerTier: DevicePowerTier;
  pairing: DevicePairing;
  inputs: readonly DeviceInputSpec[];
  outputs: readonly DeviceOutputSpec[];
  actions: readonly DeviceManifestAction[];
  presenceProof: DevicePresenceProof;
  staleAfterMs: number;
  registeredAt: number;
}

export interface DeviceTelemetryState {
  deviceId: string;
  at: number;
  via?: string;
  readings: Record<string, string | number | boolean>;
  summary: string;
}

const VALID_CATEGORIES: readonly DeviceCategory[] = ["pc", "phone", "wearable", "glasses", "camera", "iot"];
const VALID_REACH: readonly DeviceReachability[] = ["local_pc", "lan_or_relay", "vendor_cloud", "home_hub"];
const VALID_PAIRING: readonly DevicePairing[] = ["local", "phone_envelope", "mcp", "external_script", "none"];
const VALID_INPUT_KINDS: readonly DeviceInputKind[] = ["presence", "power", "ambient_light", "temperature", "audio", "visual", "notification", "state", "custom"];
const VALID_DELIVERY: readonly DeliveryChannel[] = ["voice", "bubble", "notification", "vibrate", "hud_line", "card", "ambient_light"];
const VALID_INTRUSIVENESS: readonly OutputIntrusiveness[] = ["silent", "gentle", "normal", "loud"];

const DEFAULT_STALE_MS = 15 * 60_000;
const MAX_HTTP_BODY_BYTES = 512 * 1024;
const MAX_READINGS_PER_DEVICE = 24;

const manifests = new Map<string, DeviceManifest>();
const unregisterFns = new Map<string, () => void>();
const telemetry = new Map<string, DeviceTelemetryState>();
let customManifestFile: string | null = null;

const manifestFilePath = () => customManifestFile ?? dataPath("device-manifests.json");

function saveManifests(): void {
  try {
    const p = manifestFilePath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const data = [...manifests.values()].sort((a, b) => a.id.localeCompare(b.id));
    fs.writeFileSync(`${p}.tmp`, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(`${p}.tmp`, p);
  } catch (e) {
    console.warn("[设备清单] 持久化失败：", e instanceof Error ? e.message : e);
  }
}

export function normalizeDeviceManifest(raw: unknown, now = Date.now()): DeviceManifest | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = String(o.id ?? "").trim().replace(/[^a-zA-Z0-9._:-]+/g, "").slice(0, 80);
  const name = String(o.name ?? "").trim().slice(0, 80);
  if (!id || !name) return null;

  const rawCat = String(o.category ?? "iot") as DeviceCategory;
  const category: DeviceCategory = VALID_CATEGORIES.includes(rawCat) ? rawCat : "iot";
  const rawReach = String(o.reachability ?? "home_hub") as DeviceReachability;
  const reachability: DeviceReachability = VALID_REACH.includes(rawReach) ? rawReach : "home_hub";
  const rawPair = String(o.pairing ?? "external_script") as DevicePairing;
  const pairing: DevicePairing = VALID_PAIRING.includes(rawPair) ? rawPair : "external_script";
  const rawTier = Number(o.powerTier);
  const powerTier: DevicePowerTier = rawTier === 1 || rawTier === 2 || rawTier === 3 || rawTier === 4 ? rawTier : 4;

  const inputs: DeviceInputSpec[] = [];
  if (Array.isArray(o.inputs)) {
    for (const item of o.inputs.slice(0, 32)) {
      if (!item || typeof item !== "object") continue;
      const x = item as Record<string, unknown>;
      const iid = String(x.id ?? "").trim().slice(0, 48);
      const label = String(x.label ?? iid).trim().slice(0, 60);
      if (!iid || !label) continue;
      const k = String(x.kind ?? "state") as DeviceInputKind;
      inputs.push({
        id: iid,
        kind: VALID_INPUT_KINDS.includes(k) ? k : "state",
        label,
        ...(typeof x.unit === "string" && x.unit.trim() ? { unit: x.unit.trim().slice(0, 12) } : {}),
        ...(x.localOnly === true ? { localOnly: true } : {}),
      });
    }
  }

  const outputs: DeviceOutputSpec[] = [];
  if (Array.isArray(o.outputs)) {
    for (const item of o.outputs.slice(0, 16)) {
      if (!item || typeof item !== "object") continue;
      const x = item as Record<string, unknown>;
      const ch = String(x.channel ?? "") as DeliveryChannel;
      if (!VALID_DELIVERY.includes(ch)) continue;
      const intr = String(x.intrusiveness ?? (ch === "ambient_light" ? "silent" : ch === "vibrate" ? "gentle" : "normal")) as OutputIntrusiveness;
      const maxChars = Number(x.maxChars);
      outputs.push({
        channel: ch,
        intrusiveness: VALID_INTRUSIVENESS.includes(intr) ? intr : "normal",
        ...(Number.isFinite(maxChars) && maxChars > 0 ? { maxChars: Math.round(maxChars) } : {}),
        ...(typeof x.note === "string" && x.note.trim() ? { note: x.note.trim().slice(0, 80) } : {}),
      });
    }
  }

  const actions: DeviceManifestAction[] = [];
  if (Array.isArray(o.actions)) {
    for (const item of o.actions.slice(0, 32)) {
      if (!item || typeof item !== "object") continue;
      const x = item as Record<string, unknown>;
      const aid = String(x.id ?? "").trim().slice(0, 64);
      const aname = String(x.name ?? aid).trim().slice(0, 80);
      if (!aid || !aname) continue;
      const kind: "read" | "write" = x.kind === "write" ? "write" : "read";
      const isHardFloor = kind === "write" && (
        x.safety === "hard_floor"
        || HARD_FLOOR_DEVICE_RE.test(`${name} ${aid} ${aname}`)
      );
      let paramsSchema: Record<string, DeviceActionParamSpec> | undefined;
      if (x.paramsSchema && typeof x.paramsSchema === "object") {
        const cleanSchema: Record<string, DeviceActionParamSpec> = {};
        for (const [pk, pv] of Object.entries(x.paramsSchema as Record<string, unknown>).slice(0, 12)) {
          if (!pv || typeof pv !== "object") continue;
          const pvo = pv as Record<string, unknown>;
          const pt = pvo.type === "number" || pvo.type === "boolean" ? pvo.type : "string";
          cleanSchema[pk.slice(0, 40)] = {
            type: pt,
            ...(typeof pvo.min === "number" && Number.isFinite(pvo.min) ? { min: pvo.min } : {}),
            ...(typeof pvo.max === "number" && Number.isFinite(pvo.max) ? { max: pvo.max } : {}),
            ...(Array.isArray(pvo.enum) ? { enum: pvo.enum.map((v) => String(v)).slice(0, 20) } : {}),
            ...(pvo.required === true ? { required: true } : {}),
            ...(typeof pvo.desc === "string" && pvo.desc.trim() ? { desc: pvo.desc.trim().slice(0, 80) } : {}),
          };
        }
        if (Object.keys(cleanSchema).length) paramsSchema = cleanSchema;
      }
      actions.push({
        id: aid,
        name: aname,
        kind,
        safety: isHardFloor ? "hard_floor" : "normal",
        ...(kind === "write" && !isHardFloor && typeof x.readbackAction === "string" && x.readbackAction.trim()
          ? { readbackAction: x.readbackAction.trim().slice(0, 60) }
          : {}),
        ...(paramsSchema ? { paramsSchema } : {}),
        ...(typeof x.mcpToolId === "string" && x.mcpToolId.trim() ? { mcpToolId: x.mcpToolId.trim().slice(0, 120) } : {}),
      });
    }
  }

  const pp = o.presenceProof && typeof o.presenceProof === "object" ? (o.presenceProof as Record<string, unknown>) : null;
  const rawScope = String(pp?.scope ?? "");
  const scope: DevicePresenceProof["scope"] = rawScope === "person" || rawScope === "device" ? rawScope : (
    inputs.some((i) => i.kind === "presence" || i.kind === "power") ? "device" : "none"
  );
  const how = typeof pp?.how === "string" && pp.how.trim()
    ? pp.how.trim().slice(0, 80)
    : (scope === "device" ? "通过设备状态/功率变化佐证在场" : "不直接证明人在");

  const staleRaw = Number(o.staleAfterMs);
  const staleAfterMs = Number.isFinite(staleRaw) && staleRaw >= 10_000 && staleRaw <= 24 * 3600_000
    ? Math.round(staleRaw)
    : DEFAULT_STALE_MS;

  return {
    id,
    name,
    ...(typeof o.brand === "string" && o.brand.trim() ? { brand: o.brand.trim().slice(0, 40) } : {}),
    ...(typeof o.location === "string" && o.location.trim() ? { location: o.location.trim().slice(0, 40) } : {}),
    category,
    reachability,
    powerTier,
    pairing,
    inputs,
    outputs,
    actions,
    presenceProof: { how, scope },
    staleAfterMs,
    registeredAt: Number(o.registeredAt) > 0 ? Math.round(Number(o.registeredAt)) : now,
  };
}

function manifestToDeviceCard(m: DeviceManifest): DeviceCard {
  const actions: DeviceActionSpec[] = m.actions.map((a) => ({
    id: a.id,
    name: a.name,
    kind: a.kind,
    safety: a.safety,
    ...(a.readbackAction ? { readbackAction: a.readbackAction } : {}),
    ...(a.mcpToolId ? { mcpToolId: a.mcpToolId } : {}),
  }));
  const replyModes: DeliveryReplyCapability[] = m.outputs.some((o) => o.channel === "voice")
    ? ["voice"]
    : m.outputs.some((o) => o.channel === "card")
      ? ["tap"]
      : ["none"];

  return {
    id: m.id,
    name: m.name,
    category: m.category,
    powerTier: m.powerTier,
    pairing: m.pairing,
    reachability: m.reachability,
    sources: m.inputs.map((i) => `${m.id}.${i.id}`),
    delivery: {
      channels: [...new Set(m.outputs.map((o) => o.channel))],
      replyModes,
      supportsAmbient: m.category === "glasses",
    },
    actions,
    presenceProof: m.presenceProof,
    probe: (now) => {
      if (privacyOn() && m.reachability === "vendor_cloud") {
        return { state: "offline", detail: "隐私模式已暂停厂家云设备", lastAt: 0 };
      }
      const st = telemetry.get(m.id);
      if (!st) {
        return { state: "offline", detail: `已登记（${m.location || m.brand || "外设"}），等待首次心跳`, lastAt: 0 };
      }
      const ageMs = now - st.at;
      if (ageMs > m.staleAfterMs) {
        return {
          state: "offline",
          via: st.via,
          detail: `超过 ${Math.round(m.staleAfterMs / 60_000)} 分钟未收到心跳（上次：${st.summary || "在线"}）`,
          lastAt: st.at,
        };
      }
      return {
        state: "online",
        via: st.via || (m.reachability === "home_hub" ? "局域网桥接" : "外设接入"),
        detail: st.summary || `${m.inputs.length} 项输入 / ${m.actions.length} 项动作在线`,
        lastAt: st.at,
      };
    },
  };
}

export function registerDeviceManifest(
  raw: unknown,
  opts: { persist?: boolean; now?: number } = {},
): DeviceManifest | null {
  const m = normalizeDeviceManifest(raw, opts.now ?? Date.now());
  if (!m) return null;
  const prevUnreg = unregisterFns.get(m.id);
  if (prevUnreg) prevUnreg();
  manifests.set(m.id, m);
  unregisterFns.set(m.id, registerDeviceCard(manifestToDeviceCard(m)));
  if (opts.persist !== false) saveManifests();
  return m;
}

export function unregisterDeviceManifest(id: string, persist = true): boolean {
  const fn = unregisterFns.get(id);
  if (fn) { fn(); unregisterFns.delete(id); }
  telemetry.delete(id);
  const had = manifests.delete(id);
  if (had && persist) saveManifests();
  return had;
}

export function listDeviceManifests(): DeviceManifest[] {
  return [...manifests.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function getDeviceManifest(id: string): DeviceManifest | undefined {
  return manifests.get(id);
}

export function loadSavedDeviceManifests(): number {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(manifestFilePath(), "utf8"));
  } catch {
    return 0;
  }
  if (!Array.isArray(raw)) return 0;
  let loaded = 0;
  for (const item of raw) {
    if (registerDeviceManifest(item, { persist: false })) loaded++;
  }
  if (loaded > 0) console.log(`[设备清单] 已恢复 ${loaded} 台外部设备清单（待心跳上线）`);
  return loaded;
}

function formatTelemetrySummary(m: DeviceManifest, readings: Record<string, string | number | boolean>): string {
  const parts: string[] = [];
  for (const inp of m.inputs) {
    if (!(inp.id in readings)) continue;
    const val = readings[inp.id];
    const unit = inp.unit ? inp.unit : "";
    parts.push(`${inp.label} ${val}${unit}`);
  }
  if (!parts.length) {
    for (const [k, v] of Object.entries(readings).slice(0, 4)) parts.push(`${k}=${v}`);
  }
  return parts.join(" · ").slice(0, 140);
}

export function ingestDeviceTelemetry(input: {
  deviceId: string;
  readings?: Record<string, unknown>;
  via?: string;
  at?: number;
}, now = Date.now()): { ok: boolean; reason?: string; state?: DeviceTelemetryState } {
  const m = manifests.get(input.deviceId);
  if (!m) return { ok: false, reason: `未登记的设备「${input.deviceId}」` };
  if (privacyOn() && m.reachability === "vendor_cloud") {
    return { ok: false, reason: "隐私模式已开启，已拦截厂家云设备遥测" };
  }
  const clean: Record<string, string | number | boolean> = {};
  if (input.readings && typeof input.readings === "object") {
    for (const [k, v] of Object.entries(input.readings).slice(0, MAX_READINGS_PER_DEVICE)) {
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        clean[k.slice(0, 48)] = typeof v === "string" ? v.slice(0, 120) : v;
      }
    }
  }
  const at = typeof input.at === "number" && Number.isFinite(input.at) && input.at > 0
    ? (input.at < 1e12 ? Math.round(input.at * 1000) : Math.round(input.at))
    : now;
  const st: DeviceTelemetryState = {
    deviceId: m.id,
    at,
    ...(input.via ? { via: input.via.slice(0, 40) } : {}),
    readings: clean,
    summary: formatTelemetrySummary(m, clean) || "在线",
  };
  telemetry.set(m.id, st);
  recordDeviceSuccess(m.id, at);
  return { ok: true, state: st };
}

export function getFreshDeviceTelemetry(deviceId: string, now = Date.now()): DeviceTelemetryState | null {
  const m = manifests.get(deviceId);
  if (!m) return null;
  if (privacyOn() && m.reachability === "vendor_cloud") return null;
  const st = telemetry.get(m.id);
  if (!st || now - st.at > m.staleAfterMs) return null;
  return st;
}

export function deviceTelemetrySummary(now = Date.now()): string[] {
  const lines: string[] = [];
  for (const m of manifests.values()) {
    if (privacyOn() && m.reachability === "vendor_cloud") continue;
    const st = telemetry.get(m.id);
    if (!st || now - st.at > m.staleAfterMs) continue;
    const loc = m.location ? `（${m.location}）` : "";
    lines.push(`${m.name}${loc}：${st.summary}`);
  }
  return lines;
}

export interface CapabilityQuery {
  inputKind?: DeviceInputKind;
  outputChannel?: DeliveryChannel;
  actionKind?: "read" | "write";
  onlineOnly?: boolean;
}

export function findDevicesByCapability(query: CapabilityQuery, now = Date.now()): DeviceManifest[] {
  const cards = new Map(inspectAllDeviceCards(now).map((c) => [c.id, c]));
  return listDeviceManifests().filter((m) => {
    if (query.onlineOnly !== false && cards.get(m.id)?.state !== "online") return false;
    if (query.inputKind && !m.inputs.some((i) => i.kind === query.inputKind)) return false;
    if (query.outputChannel && !m.outputs.some((o) => o.channel === query.outputChannel)) return false;
    if (query.actionKind && !m.actions.some((a) => a.kind === query.actionKind)) return false;
    return true;
  });
}

export interface DeliveryRoutePick {
  deviceId: string;
  deviceName: string;
  channel: DeliveryChannel;
  reason: string;
}

export function pickDeliveryDevice(
  opts: { intrusiveness: "silent" | "gentle" | "normal"; atDesk?: boolean; now?: number },
): DeliveryRoutePick | null {
  const now = opts.now ?? Date.now();
  const online = inspectAllDeviceCards(now).filter((c) => c.state === "online");
  if (!online.length) return null;

  const order: DeliveryChannel[] = opts.intrusiveness === "silent"
    ? ["ambient_light", "hud_line", "bubble"]
    : opts.intrusiveness === "gentle"
      ? (opts.atDesk === false ? ["vibrate", "notification", "ambient_light", "bubble"] : ["bubble", "ambient_light", "vibrate", "notification"])
      : (opts.atDesk === false ? ["notification", "vibrate", "voice", "card"] : ["bubble", "card", "voice", "notification"]);

  for (const ch of order) {
    const hit = online.find((c) => c.deliveryChannels.includes(ch));
    if (hit) {
      return {
        deviceId: hit.id,
        deviceName: hit.name,
        channel: ch,
        reason: `当前档位 ${opts.intrusiveness}，在线设备「${hit.name}」支持 ${ch}`,
      };
    }
  }
  return null;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_HTTP_BODY_BYTES) { req.destroy(); reject(new Error("请求体超过 512KB 上限")); return; }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        resolve(text ? JSON.parse(text) : {});
      } catch { reject(new Error("请求体不是合法 JSON")); }
    });
    req.on("error", reject);
  });
}

export async function handleDeviceHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  now = Date.now(),
): Promise<boolean> {
  const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
  if (!pathname.startsWith("/api/devices/")) return false;

  const remote = req.socket?.remoteAddress;
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
  if (!isLoopback(remote) || !allowedOrigin(origin)) {
    sendJson(res, 403, { ok: false, error: "仅允许本机回环接入设备接口" });
    return true;
  }
  const gate = checkAccess({ remoteAddress: remote, origin, url: req.url, door: "http" });
  if (!gate.ok) {
    sendJson(res, 403, { ok: false, error: gate.why });
    return true;
  }

  if (req.method === "GET" && pathname === "/api/devices/status") {
    sendJson(res, 200, {
      ok: true,
      cards: inspectAllDeviceCards(now),
      manifests: listDeviceManifests(),
      telemetry: deviceTelemetrySummary(now),
    });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/devices/register") {
    try {
      const body = await readJsonBody(req);
      const m = registerDeviceManifest(body, { now });
      if (!m) { sendJson(res, 400, { ok: false, error: "无效的 DeviceManifest（缺少 id 或 name）" }); return true; }
      console.log(`[设备清单] 已登记外部设备「${m.name}」（${m.id}｜输入 ${m.inputs.length}｜输出 ${m.outputs.length}｜动作 ${m.actions.length}）`);
      sendJson(res, 200, { ok: true, manifest: m });
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/devices/telemetry") {
    try {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const deviceId = String(body.deviceId ?? body.id ?? "").trim();
      if (!deviceId) { sendJson(res, 400, { ok: false, error: "缺少 deviceId" }); return true; }
      const r = ingestDeviceTelemetry({
        deviceId,
        readings: body.readings && typeof body.readings === "object" ? (body.readings as Record<string, unknown>) : undefined,
        via: typeof body.via === "string" ? body.via : undefined,
        at: typeof body.at === "number" ? body.at : undefined,
      }, now);
      sendJson(res, r.ok ? 200 : 400, r);
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/devices/evaluate") {
    try {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const deviceId = String(body.deviceId ?? "").trim();
      const actionId = String(body.actionId ?? "").trim();
      const m = manifests.get(deviceId);
      if (!m || !actionId) { sendJson(res, 400, { ok: false, error: "缺少已登记的 deviceId 或 actionId" }); return true; }
      const decision = evaluateDeviceAction(manifestToDeviceCard(m), actionId, {
        allowAutoWrite: body.allowAutoWrite === true,
        ownerGrantedDevice: body.ownerGrantedDevice === true,
      });
      sendJson(res, 200, { ok: true, ...decision });
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return true;
  }

  sendJson(res, 404, { ok: false, error: "未知设备接口" });
  return true;
}

export function _resetDeviceManifestsForTest(manifestFile: string | null = null): void {
  for (const fn of unregisterFns.values()) fn();
  unregisterFns.clear();
  manifests.clear();
  telemetry.clear();
  customManifestFile = manifestFile;
}
