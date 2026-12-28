import { addTodo, closeTodo, listTodos } from "../todos";
import type { DiscoveredDeviceGroup } from "./smartHome";

export const DEVICE_HANDOFF_PREFIX = "设备接入交接·";

export interface DeviceHandoffSpec {
  deviceLabel: string;
  ecosystem: string;
  appName: string;
  handler: string;
}

const ECOSYSTEM_APPS: { handler: string; ecosystem: string; appName: string; re: RegExp }[] = [
  { handler: "xiaomi_home", ecosystem: "米家", appName: "米家 App", re: /米家|小米|小爱|xiaomi|redmi|yeelight|易来|aqara|绿米/i },
  { handler: "tuya", ecosystem: "涂鸦", appName: "涂鸦智能 App", re: /涂鸦|tuya|smart\s*life|智能生活/i },
  { handler: "homekit_controller", ecosystem: "HomeKit", appName: "苹果家庭 / HomeKit", re: /homekit|苹果家庭/i },
  { handler: "matter", ecosystem: "Matter", appName: "Matter 配网 App", re: /matter/i },
  { handler: "hue", ecosystem: "飞利浦 Hue", appName: "Philips Hue App", re: /hue|飞利浦/i },
  { handler: "switchbot", ecosystem: "SwitchBot", appName: "SwitchBot App", re: /switchbot/i },
];

const DEVICE_NOUN_RE = /(?:小爱)?(?:音箱|音响|喇叭|台灯|床头灯|吸顶灯|氛围灯|灯带|灯泡|传感器|感应器|人体感应|门磁|温湿度计?|插座|排插|开关|空调|风扇|加湿器|净化器|窗帘|扫地机|摄像头|门锁|网关|充电站|显示器|电视|投影仪|净水器|pir)/i;

export function extractDeviceHandoffTarget(text: string, fallbackHandler?: string): DeviceHandoffSpec | null {
  const t = String(text ?? "").trim();
  if (!t) return null;
  const nounMatch = DEVICE_NOUN_RE.exec(t);
  const ecoMatch = ECOSYSTEM_APPS.find((e) => e.re.test(t))
    ?? (fallbackHandler ? ECOSYSTEM_APPS.find((e) => e.handler === fallbackHandler) : undefined);
  if (!nounMatch && !ecoMatch) return null;

  const noun = nounMatch ? nounMatch[0] : "智能设备";
  const eco = ecoMatch ?? { handler: "generic", ecosystem: "对应品牌", appName: "对应品牌 App（如米家/涂鸦）" };
  const deviceLabel = ecoMatch && !noun.includes(eco.ecosystem) && noun === "智能设备"
    ? `${eco.ecosystem}新设备`
    : noun;
  return {
    deviceLabel,
    ecosystem: eco.ecosystem,
    appName: eco.appName,
    handler: eco.handler,
  };
}

export function registerDeviceHandoffTodo(spec: DeviceHandoffSpec): { todoId: number; created: boolean; what: string } | null {
  try {
    const open = listTodos(200).filter((t) => t.state === "open" && (t.originNote ?? "").startsWith(DEVICE_HANDOFF_PREFIX));
    const existing = open.find((t) => {
      const note = t.originNote ?? "";
      return (spec.handler !== "generic" && note.includes(`·${spec.handler}·`) && t.what.includes(spec.deviceLabel))
        || t.what.includes(`添加「${spec.deviceLabel}」`);
    });
    if (existing) {
      return { todoId: existing.id, created: false, what: existing.what };
    }
    const what = `先在 ${spec.appName} 添加「${spec.deviceLabel}」，加好后自动接入 Partita`;
    const originNote = `${DEVICE_HANDOFF_PREFIX}${spec.handler}·${spec.deviceLabel}`;
    const todoId = addTodo({
      what,
      origin: "extracted",
      discharge: "on_say_done",
      originNote,
    });
    if (!todoId) return null;
    return { todoId, created: true, what };
  } catch {
    return null;
  }
}

export function resolveDeviceHandoffTodos(
  newDevices: readonly Pick<DiscoveredDeviceGroup, "deviceKey" | "suggestedName" | "domains" | "capabilitiesSummary">[],
): { todoId: number; what: string; deviceName: string }[] {
  if (!newDevices.length) return [];
  try {
    const openHandoffs = listTodos(200).filter(
      (t) => t.state === "open" && (t.originNote ?? "").startsWith(DEVICE_HANDOFF_PREFIX),
    );
    if (!openHandoffs.length) return [];

    const resolved: { todoId: number; what: string; deviceName: string }[] = [];
    for (const todo of openHandoffs) {
      const note = todo.originNote ?? "";
      const parts = note.slice(DEVICE_HANDOFF_PREFIX.length).split("·");
      const handler = (parts[0] ?? "").toLowerCase();
      const deviceLabel = (parts[1] ?? "").toLowerCase();

      const matched = newDevices.find((d) => {
        const hay = `${d.deviceKey} ${d.suggestedName} ${d.domains.join(" ")} ${d.capabilitiesSummary}`.toLowerCase();
        if (deviceLabel && deviceLabel !== "智能设备" && hay.includes(deviceLabel)) return true;
        if (handler === "xiaomi_home" && /xiaomi|mi_|mijia|lumi|yeelight|xiaoai|米家|小米|小爱/.test(hay)) return true;
        if (handler === "tuya" && /tuya|smartlife|涂鸦/.test(hay)) return true;
        if (/音箱|音响|喇叭/.test(deviceLabel) && d.domains.includes("media_player")) return true;
        if (/灯/.test(deviceLabel) && d.domains.includes("light")) return true;
        if (/传感器|感应器|pir|门磁|温湿度/.test(deviceLabel) && (d.domains.includes("binary_sensor") || d.domains.includes("sensor"))) return true;
        if (/插座|排插|开关/.test(deviceLabel) && d.domains.includes("switch")) return true;
        return false;
      }) ?? (openHandoffs.length === 1 && newDevices.length === 1 ? newDevices[0] : undefined);

      if (matched) {
        closeTodo(todo.id, "done", `已在 Home Assistant 发现新设备「${matched.suggestedName}」`);
        resolved.push({ todoId: todo.id, what: todo.what, deviceName: matched.suggestedName });
      }
    }
    return resolved;
  } catch {
    return [];
  }
}
