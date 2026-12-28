import fs from "node:fs";
import type { JudgeChat } from "../judge/JudgeChat";
import { dataPath } from "../paths";
import { isOpaqueVendorEntity } from "./deviceDecoders";
import type { SmartHomeLiveDevice, SmartHomeLiveEntity } from "./smartHomeFuzzy";

export type CapabilityPrimitive = "power" | "level" | "mode" | "metric" | "presence" | "display" | "opaque";

export interface ProfiledEntityCapability {
  entityId: string;
  domain: string;
  primitive: CapabilityPrimitive;
  label: string;
  writable: boolean;
  optionSemantics?: Record<string, string>;
  unit?: string;
  min?: number;
  max?: number;
  note?: string;
}

export interface DeviceCapabilityProfile {
  deviceKey: string;
  alias: string;
  source: "deterministic" | "ai_profiled" | "user_verified";
  profiledAt: number;
  summary: string;
  primitivesPresent: CapabilityPrimitive[];
  entities: ProfiledEntityCapability[];
}

interface ProfileStore {
  version: 1;
  profiles: Record<string, DeviceCapabilityProfile>;
}

let testFileOverride: string | null = null;
let memStore: ProfileStore | null = null;

export function _setCapabilityProfilesFileForTest(file: string | null): void {
  testFileOverride = file;
  memStore = null;
}

function storePath(): string {
  return testFileOverride ?? dataPath("device-capability-profiles.json");
}

function loadStore(): ProfileStore {
  if (memStore) return memStore;
  try {
    const raw = fs.readFileSync(storePath(), "utf8");
    const parsed = JSON.parse(raw) as Partial<ProfileStore>;
    if (parsed && parsed.profiles && typeof parsed.profiles === "object") {
      memStore = { version: 1, profiles: parsed.profiles };
      return memStore;
    }
  } catch {  }
  memStore = { version: 1, profiles: {} };
  return memStore;
}

function saveStore(st: ProfileStore): void {
  memStore = st;
  try {
    const p = storePath();
    fs.writeFileSync(`${p}.tmp`, JSON.stringify(st, null, 2), "utf8");
    fs.renameSync(`${p}.tmp`, p);
  } catch {  }
}

const DISPLAY_CUE_RE = /screen|backlight|display|screensave|screenoff|indicator|led|屏幕|背光|息屏|熄屏|休眠|屏保|指示灯/i;
const PRESENCE_CUE_RE = /motion|occupancy|presence|pir|door|window|contact|leak|human|人体|移动|存在|门磁|窗磁|水浸/i;
const SCREEN_OFF_IDLE_RE = /screenoff|screen_off|idle|无操作休眠|自动熄屏|自动息屏|屏保时间|screen_save/i;

function inferOptionSemantics(e: SmartHomeLiveEntity): Record<string, string> | undefined {
  if (e.domain !== "select" || !e.options?.length) return undefined;
  const hay = `${e.entityId} ${e.friendlyName}`;
  const map: Record<string, string> = {};
  if (SCREEN_OFF_IDLE_RE.test(hay)) {
    for (const opt of e.options) {
      const low = opt.trim().toLowerCase();
      if (low === "off" || low === "never" || low === "0" || low === "关闭" || low === "常亮") {
        map[opt] = "屏幕常亮（关闭自动休眠）";
      } else if (/^\d+$/.test(low)) {
        map[opt] = `无操作 ${low} 分钟后自动熄屏`;
      } else {
        map[opt] = `休眠档位：${opt}`;
      }
    }
    return map;
  }
  for (const opt of e.options) {
    map[opt] = opt;
  }
  return map;
}

function classifyEntityDeterministic(e: SmartHomeLiveEntity): ProfiledEntityCapability {
  const hay = `${e.entityId} ${e.friendlyName}`;
  const cleanLabel = e.friendlyName.replace(/^[^\s]+\s+/, "").trim() || e.friendlyName || e.entityId;

  if (isOpaqueVendorEntity({ entity_id: e.entityId, state: e.state, attributes: { friendly_name: e.friendlyName, unit_of_measurement: e.unit } })) {
    return {
      entityId: e.entityId,
      domain: e.domain,
      primitive: "opaque",
      label: cleanLabel,
      writable: false,
      note: "厂商未公开私有协议码，保留原始态不盲猜",
    };
  }

  if (DISPLAY_CUE_RE.test(hay) && (e.domain === "select" || e.domain === "number" || e.domain === "switch" || e.domain === "light")) {
    return {
      entityId: e.entityId,
      domain: e.domain,
      primitive: "display",
      label: cleanLabel,
      writable: true,
      ...(e.domain === "select" ? { optionSemantics: inferOptionSemantics(e) } : {}),
      ...(e.unit ? { unit: e.unit } : {}),
      ...(typeof e.min === "number" ? { min: e.min } : {}),
      ...(typeof e.max === "number" ? { max: e.max } : {}),
    };
  }

  if (e.domain === "camera") {
    return {
      entityId: e.entityId,
      domain: e.domain,
      primitive: "presence",
      label: cleanLabel,
      writable: false,
      note: "本地摄像头画面，默认不开启人脸核验，可按需开启事件触发抓拍",
    };
  }

  if (e.domain === "binary_sensor" || (e.domain === "sensor" && PRESENCE_CUE_RE.test(hay))) {
    return {
      entityId: e.entityId,
      domain: e.domain,
      primitive: "presence",
      label: cleanLabel,
      writable: false,
    };
  }

  if (e.domain === "sensor") {
    return {
      entityId: e.entityId,
      domain: e.domain,
      primitive: "metric",
      label: cleanLabel,
      writable: false,
      ...(e.unit ? { unit: e.unit } : {}),
    };
  }

  if (e.domain === "select") {
    return {
      entityId: e.entityId,
      domain: e.domain,
      primitive: "mode",
      label: cleanLabel,
      writable: true,
      optionSemantics: inferOptionSemantics(e),
    };
  }

  if (e.domain === "number") {
    return {
      entityId: e.entityId,
      domain: e.domain,
      primitive: "level",
      label: cleanLabel,
      writable: true,
      ...(e.unit ? { unit: e.unit } : {}),
      ...(typeof e.min === "number" ? { min: e.min } : {}),
      ...(typeof e.max === "number" ? { max: e.max } : {}),
    };
  }

  if (e.domain === "light") {
    return {
      entityId: e.entityId,
      domain: e.domain,
      primitive: e.supportsColorTemp || typeof e.brightnessPct === "number" ? "level" : "power",
      label: cleanLabel,
      writable: true,
      note: e.supportsColorTemp ? "支持开关 + 亮度 + 色温调节" : "支持开关与亮度调节",
    };
  }

  return {
    entityId: e.entityId,
    domain: e.domain,
    primitive: "power",
    label: cleanLabel,
    writable: e.domain === "switch" || e.domain === "fan" || e.domain === "climate",
  };
}

const PRIMITIVE_LABEL_ZH: Record<CapabilityPrimitive, string> = {
  power: "开关供电",
  level: "连续数值/亮度调节",
  mode: "模式档位切换",
  metric: "传感监测读数",
  presence: "人体/状态存在感应",
  display: "屏幕/背光/休眠显示",
  opaque: "私有原始码",
};

function summarizeProfile(alias: string, entities: readonly ProfiledEntityCapability[]): { summary: string; primitivesPresent: CapabilityPrimitive[] } {
  const counts = new Map<CapabilityPrimitive, number>();
  for (const e of entities) counts.set(e.primitive, (counts.get(e.primitive) ?? 0) + 1);
  const ordered: CapabilityPrimitive[] = ["power", "level", "mode", "display", "metric", "presence", "opaque"];
  const present = ordered.filter((p) => (counts.get(p) ?? 0) > 0);
  const parts = present
    .filter((p) => p !== "opaque")
    .map((p) => `${PRIMITIVE_LABEL_ZH[p]}(${counts.get(p)})`);
  const opaqueCount = counts.get("opaque") ?? 0;
  if (opaqueCount > 0) parts.push(`未解码原始码(${opaqueCount})`);
  return {
    summary: parts.length ? `${alias}：${parts.join(" · ")}` : `${alias}：基础设备`,
    primitivesPresent: present,
  };
}

export function buildDeterministicCapabilityProfile(
  dev: SmartHomeLiveDevice,
  now = Date.now(),
): DeviceCapabilityProfile {
  const entities = dev.entities.map(classifyEntityDeterministic);
  const { summary, primitivesPresent } = summarizeProfile(dev.alias, entities);
  return {
    deviceKey: dev.deviceKey,
    alias: dev.alias,
    source: "deterministic",
    profiledAt: now,
    summary,
    primitivesPresent,
    entities,
  };
}

const PROFILER_SYSTEM = `你是智能硬件能力建档器。根据设备实体清单，将每个实体映射到 6 种统一能力原语之一（power/level/mode/metric/presence/display，无法解释的私有协议码标 opaque），并为 select 选项写明准确正反人话语义（例如无操作休眠 OFF=屏幕常亮、1=1分钟自动熄屏）。
绝不编造清单外的 entityId 或 option。只输出合法 JSON：
{"summary":"一句话说明这台设备能干什么","entities":[{"entityId":"...","primitive":"power|level|mode|metric|presence|display|opaque","label":"简短中文名","optionSemantics":{"原选项":"人话语义"},"note":"可选说明"}]}`;

const VALID_PRIMITIVES = new Set<CapabilityPrimitive>(["power", "level", "mode", "metric", "presence", "display", "opaque"]);

export async function profileSmartDeviceCapabilities(
  dev: SmartHomeLiveDevice,
  judge?: JudgeChat,
  now = Date.now(),
): Promise<DeviceCapabilityProfile> {
  const base = buildDeterministicCapabilityProfile(dev, now);
  if (!judge || !dev.entities.length) {
    saveDeviceCapabilityProfile(base);
    return base;
  }

  const lines = [
    `设备名：${dev.alias}（deviceKey=${dev.deviceKey}${dev.purpose ? `，用途=${dev.purpose}` : ""}）`,
    "实体清单：",
    ...dev.entities.slice(0, 40).map((e) => {
      const opt = e.options?.length ? ` options=${JSON.stringify(e.options)}` : "";
      const rng = typeof e.min === "number" && typeof e.max === "number" ? ` range=[${e.min},${e.max}]${e.unit || ""}` : e.unit ? ` unit=${e.unit}` : "";
      return `- ${e.entityId} [${e.domain}] "${e.friendlyName}" state=${e.state}${opt}${rng}`;
    }),
  ];

  try {
    const raw = await judge({
      system: PROFILER_SYSTEM,
      user: lines.join("\n"),
      maxTokens: 900,
      temperature: 0,
      json: true,
    });
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start >= 0 && end > start) {
      const parsed = JSON.parse(raw.slice(start, end + 1)) as { summary?: unknown; entities?: unknown };
      const byId = new Map(base.entities.map((e) => [e.entityId, { ...e }]));
      const rawEntMap = new Map(dev.entities.map((e) => [e.entityId, e]));
      if (Array.isArray(parsed.entities)) {
        for (const item of parsed.entities) {
          if (!item || typeof item !== "object") continue;
          const o = item as Record<string, unknown>;
          const eid = String(o.entityId ?? "").trim();
          const cur = byId.get(eid);
          const liveEnt = rawEntMap.get(eid);
          if (!cur || !liveEnt) continue;
          const prim = String(o.primitive ?? "").trim() as CapabilityPrimitive;
          if (VALID_PRIMITIVES.has(prim)) cur.primitive = prim;
          const lbl = String(o.label ?? "").trim();
          if (lbl && lbl.length <= 28) cur.label = lbl;
          const note = String(o.note ?? "").trim();
          if (note && note.length <= 60) cur.note = note;
          if (o.optionSemantics && typeof o.optionSemantics === "object" && liveEnt.options?.length) {
            const validOpts = new Set(liveEnt.options);
            const cleanSem: Record<string, string> = { ...(cur.optionSemantics ?? {}) };
            for (const [k, v] of Object.entries(o.optionSemantics as Record<string, unknown>)) {
              if (validOpts.has(k) && typeof v === "string" && v.trim()) {
                cleanSem[k] = v.trim().slice(0, 40);
              }
            }
            cur.optionSemantics = cleanSem;
          }
          byId.set(eid, cur);
        }
      }
      const mergedEntities = [...byId.values()];
      const { summary: autoSum, primitivesPresent } = summarizeProfile(dev.alias, mergedEntities);
      const aiSummary = typeof parsed.summary === "string" && parsed.summary.trim().length >= 4
        ? parsed.summary.trim().slice(0, 80)
        : autoSum;
      const profiled: DeviceCapabilityProfile = {
        deviceKey: dev.deviceKey,
        alias: dev.alias,
        source: "ai_profiled",
        profiledAt: now,
        summary: aiSummary,
        primitivesPresent,
        entities: mergedEntities,
      };
      saveDeviceCapabilityProfile(profiled);
      return profiled;
    }
  } catch {  }

  saveDeviceCapabilityProfile(base);
  return base;
}

export function getDeviceCapabilityProfile(deviceKey: string): DeviceCapabilityProfile | null {
  return loadStore().profiles[deviceKey] ?? null;
}

export function listDeviceCapabilityProfiles(): DeviceCapabilityProfile[] {
  return Object.values(loadStore().profiles).sort((a, b) => b.profiledAt - a.profiledAt);
}

export function saveDeviceCapabilityProfile(profile: DeviceCapabilityProfile): DeviceCapabilityProfile {
  const st = loadStore();
  st.profiles[profile.deviceKey] = profile;
  saveStore(st);
  return profile;
}

export function describeCapabilityProfileForVoice(p: DeviceCapabilityProfile): string {
  const writable = p.entities.filter((e) => e.writable && e.primitive !== "opaque");
  const readable = p.entities.filter((e) => !e.writable && e.primitive !== "opaque");
  const opaque = p.entities.filter((e) => e.primitive === "opaque");
  const parts: string[] = [];
  if (writable.length) parts.push(`可控项 ${writable.length} 个（${writable.slice(0, 3).map((e) => e.label).join("、")}${writable.length > 3 ? "等" : ""}）`);
  if (readable.length) parts.push(`传感读数 ${readable.length} 项`);
  if (opaque.length) parts.push(`另有 ${opaque.length} 个未公开私有码已标记保留`);
  return `「${p.alias}」已建好能力档案：${parts.join("，") || p.summary}。后续你可以直接口语控制或一句话建自动规则。`;
}

export function formatCapabilityProfileForPrompt(p: DeviceCapabilityProfile): string {
  const lines: string[] = [`[能力档案(${p.source})] ${p.summary}`];
  for (const e of p.entities) {
    if (e.primitive === "opaque") continue;
    const sem = e.optionSemantics
      ? ` 语义=${Object.entries(e.optionSemantics).map(([k, v]) => `${k}→${v}`).join(" / ")}`
      : "";
    lines.push(`  · [${e.primitive}] ${e.entityId} (${e.label})${sem}${e.note ? ` · ${e.note}` : ""}`);
  }
  return lines.join("\n");
}
