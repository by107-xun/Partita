import test from "node:test";
import assert from "node:assert/strict";
import type { DeviceCapabilityProfile } from "./capabilityProfiler";
import { buildDeviceFunctionTools, validateDeviceToolCall } from "./deviceToolSchema";

const SAMPLE_PROFILES: DeviceCapabilityProfile[] = [
  {
    deviceKey: "dev_lamp",
    alias: "书桌灯",
    source: "ai_profiled",
    profiledAt: 1,
    summary: "可调亮度护眼灯",
    primitivesPresent: ["power", "level"],
    entities: [
      { entityId: "light.desk_lamp", domain: "light", primitive: "power", label: "主灯开关与亮度", writable: true, min: 0, max: 100, unit: "%" },
      { entityId: "sensor.desk_lux", domain: "sensor", primitive: "metric", label: "桌面照度", writable: false, unit: "lx" },
      { entityId: "select.charger_sleep", domain: "select", primitive: "display", label: "屏幕无操作休眠", writable: true, optionSemantics: { OFF: "常亮（关闭休眠）", "1": "1分钟后息屏" } },
      { entityId: "sensor.vendor_raw_99", domain: "sensor", primitive: "opaque", label: "私有码99", writable: true },
    ],
  },
];

test("🧰🔌 智能硬件原生 Tool Schema：动态生成 Function Calling 定义并执行严格边界安全校验", () => {
  const tools = buildDeviceFunctionTools(SAMPLE_PROFILES);
  assert.equal(tools.length, 2);
  const ctrl = tools[0];
  assert.equal(ctrl.function.name, "control_smart_device");
  const props = ctrl.function.parameters.properties as Record<string, { enum?: string[] }>;
  assert.deepEqual(props.entityId.enum, ["light.desk_lamp", "select.charger_sleep"], "只读传感与 opaque 绝不进可写枚举");

  const okBright = validateDeviceToolCall(
    { name: "control_smart_device", arguments: { entityId: "light.desk_lamp", action: "set_level", value: 65 } },
    SAMPLE_PROFILES,
  );
  assert.equal(okBright.ok, true);
  assert.equal(okBright.serviceDomain, "light");
  assert.equal(okBright.serviceData?.brightness_pct, 65);

  const badBright = validateDeviceToolCall(
    { name: "control_smart_device", arguments: { entityId: "light.desk_lamp", action: "set_level", value: 180 } },
    SAMPLE_PROFILES,
  );
  assert.equal(badBright.ok, false);

  const badSensor = validateDeviceToolCall(
    { name: "control_smart_device", arguments: { entityId: "sensor.desk_lux", action: "turn_off" } },
    SAMPLE_PROFILES,
  );
  assert.equal(badSensor.ok, false);

  const badOpaque = validateDeviceToolCall(
    { name: "control_smart_device", arguments: { entityId: "sensor.vendor_raw_99", action: "turn_on" } },
    SAMPLE_PROFILES,
  );
  assert.equal(badOpaque.ok, false);

  assert.equal(
    validateDeviceToolCall(
      { name: "control_smart_device", arguments: { entityId: "select.charger_sleep", action: "set_mode", value: "OFF" } },
      SAMPLE_PROFILES,
    ).ok,
    true,
  );
  assert.equal(
    validateDeviceToolCall(
      { name: "control_smart_device", arguments: { entityId: "select.charger_sleep", action: "set_mode", value: "ALWAYS_ON" } },
      SAMPLE_PROFILES,
    ).ok,
    false,
  );
});
