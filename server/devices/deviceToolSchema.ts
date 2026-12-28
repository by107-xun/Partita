import type http from "node:http";
import {
  listDeviceCapabilityProfiles,
  type CapabilityPrimitive,
  type DeviceCapabilityProfile,
  type ProfiledEntityCapability,
} from "./capabilityProfiler";

export interface FunctionToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface DeviceToolCallInput {
  name: "control_smart_device" | "query_smart_sensor";
  arguments: {
    deviceKey?: string;
    alias?: string;
    entityId: string;
    action?: "turn_on" | "turn_off" | "set_level" | "set_mode";
    value?: number | string;
    reason?: string;
  };
}

export interface ValidatedDeviceToolCall {
  ok: boolean;
  error?: string;
  deviceKey?: string;
  alias?: string;
  entity?: ProfiledEntityCapability;
  serviceDomain?: string;
  serviceName?: string;
  serviceData?: Record<string, unknown>;
}

const WRITABLE_PRIMITIVES = new Set<CapabilityPrimitive>(["power", "level", "mode", "display"]);

export function buildDeviceFunctionTools(profiles: readonly DeviceCapabilityProfile[]): FunctionToolDefinition[] {
  const writableEntities: Array<{ device: string; alias: string; e: ProfiledEntityCapability }> = [];
  const readableEntities: Array<{ device: string; alias: string; e: ProfiledEntityCapability }> = [];

  for (const p of profiles) {
    for (const e of p.entities) {
      if (e.primitive === "opaque") continue;
      if (e.writable && WRITABLE_PRIMITIVES.has(e.primitive)) {
        writableEntities.push({ device: p.deviceKey, alias: p.alias, e });
      } else {
        readableEntities.push({ device: p.deviceKey, alias: p.alias, e });
      }
    }
  }

  const controlCatalog = writableEntities.map(({ alias, e }) => {
    const sem = e.optionSemantics ? ` 选项语义=${JSON.stringify(e.optionSemantics)}` : "";
    const range = e.min !== undefined || e.max !== undefined ? ` 范围=[${e.min ?? "-"}..${e.max ?? "-"}${e.unit ?? ""}]` : "";
    return `${e.entityId} (${alias}·${e.label} [${e.primitive}]${range}${sem})`;
  });

  const sensorCatalog = readableEntities.map(({ alias, e }) =>
    `${e.entityId} (${alias}·${e.label} [${e.primitive}]${e.unit ? ` 单位=${e.unit}` : ""})`,
  );

  const tools: FunctionToolDefinition[] = [
    {
      type: "function",
      function: {
        name: "control_smart_device",
        description:
          "控制已建档的智能硬件实体。仅限使用下方已知可写实体，禁止猜测或操作 opaque 私有码。"
          + (controlCatalog.length ? `\n可用可写实体：\n- ${controlCatalog.slice(0, 60).join("\n- ")}` : "\n当前暂无可写设备实体。"),
        parameters: {
          type: "object",
          properties: {
            entityId: {
              type: "string",
              description: "目标实体 ID（必须来自已建档可写实体列表）",
              ...(writableEntities.length ? { enum: writableEntities.map((x) => x.e.entityId) } : {}),
            },
            action: {
              type: "string",
              enum: ["turn_on", "turn_off", "set_level", "set_mode"],
              description: "执行动作：开关(turn_on/turn_off)、设数值(set_level)、切模式(set_mode)",
            },
            value: {
              description: "set_level 时填数字；set_mode 时填对应选项键名（注意核对正反语义）",
            },
            reason: {
              type: "string",
              description: "一句话说明为什么要执行该操作，便于审计与气泡反馈",
            },
          },
          required: ["entityId", "action"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "query_smart_sensor",
        description:
          "只读查询智能硬件传感器状态（功率、人体感应、光照、电量、温湿度等）。"
          + (sensorCatalog.length ? `\n可用传感实体：\n- ${sensorCatalog.slice(0, 60).join("\n- ")}` : ""),
        parameters: {
          type: "object",
          properties: {
            entityId: {
              type: "string",
              description: "传感实体 ID",
              ...(readableEntities.length ? { enum: readableEntities.map((x) => x.e.entityId) } : {}),
            },
          },
          required: ["entityId"],
        },
      },
    },
  ];
  return tools;
}

export function validateDeviceToolCall(
  call: DeviceToolCallInput,
  profiles: readonly DeviceCapabilityProfile[],
): ValidatedDeviceToolCall {
  const targetId = String(call.arguments?.entityId ?? "").trim();
  if (!targetId) return { ok: false, error: "缺少 entityId" };

  let ownerProfile: DeviceCapabilityProfile | undefined;
  let entity: ProfiledEntityCapability | undefined;
  for (const p of profiles) {
    const hit = p.entities.find((e) => e.entityId === targetId);
    if (hit) {
      ownerProfile = p;
      entity = hit;
      break;
    }
  }
  if (!ownerProfile || !entity) return { ok: false, error: `未知实体：${targetId}` };
  if (entity.primitive === "opaque") return { ok: false, error: `实体 ${targetId} 为私有 opaque 码，禁止盲操` };

  if (call.name === "query_smart_sensor") {
    return { ok: true, deviceKey: ownerProfile.deviceKey, alias: ownerProfile.alias, entity };
  }

  if (!entity.writable || !WRITABLE_PRIMITIVES.has(entity.primitive)) {
    return { ok: false, error: `实体 ${targetId}（${entity.primitive}）为只读传感，不允许写入控制` };
  }

  const act = call.arguments.action;
  if (act === "turn_on" || act === "turn_off") {
    const domain = entity.domain === "light" || entity.domain === "switch" || entity.domain === "fan" || entity.domain === "climate"
      ? entity.domain
      : "homeassistant";
    return {
      ok: true,
      deviceKey: ownerProfile.deviceKey,
      alias: ownerProfile.alias,
      entity,
      serviceDomain: domain,
      serviceName: act,
      serviceData: { entity_id: entity.entityId },
    };
  }

  if (act === "set_level") {
    const num = Number(call.arguments.value);
    if (!Number.isFinite(num)) return { ok: false, error: "set_level 需要合法数值 value" };
    if (entity.min !== undefined && num < entity.min) {
      return { ok: false, error: `数值 ${num} 低于安全下限 ${entity.min}` };
    }
    if (entity.max !== undefined && num > entity.max) {
      return { ok: false, error: `数值 ${num} 超过安全上限 ${entity.max}` };
    }
    const domain = entity.domain === "light" ? "light" : "number";
    const serviceName = domain === "light" ? "turn_on" : "set_value";
    const serviceData = domain === "light"
      ? { entity_id: entity.entityId, brightness_pct: Math.max(0, Math.min(100, Math.round(num))) }
      : { entity_id: entity.entityId, value: num };
    return { ok: true, deviceKey: ownerProfile.deviceKey, alias: ownerProfile.alias, entity, serviceDomain: domain, serviceName, serviceData };
  }

  if (act === "set_mode") {
    const val = String(call.arguments.value ?? "").trim();
    if (!val) return { ok: false, error: "set_mode 需要目标模式 value" };
    if (entity.optionSemantics && Object.keys(entity.optionSemantics).length > 0 && !(val in entity.optionSemantics)) {
      return {
        ok: false,
        error: `模式「${val}」不在允许选项内（允许：${Object.keys(entity.optionSemantics).join(" / ")}）`,
      };
    }
    return {
      ok: true,
      deviceKey: ownerProfile.deviceKey,
      alias: ownerProfile.alias,
      entity,
      serviceDomain: "select",
      serviceName: "select_option",
      serviceData: { entity_id: entity.entityId, option: val },
    };
  }

  return { ok: false, error: `不支持的动作：${String(act)}` };
}

export function handleDeviceToolsSchemaHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): boolean {
  const url = (req.url ?? "").split("?")[0];
  if (url !== "/api/smarthome/tools-schema") return false;
  if (req.method === "OPTIONS") {
    res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS" });
    res.end();
    return true;
  }
  if (req.method !== "GET") return false;
  const profiles = listDeviceCapabilityProfiles();
  const tools = buildDeviceFunctionTools(profiles);
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" });
  res.end(JSON.stringify({ ok: true, profileCount: profiles.length, tools }));
  return true;
}
