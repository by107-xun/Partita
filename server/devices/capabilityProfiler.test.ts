import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  _setCapabilityProfilesFileForTest,
  buildDeterministicCapabilityProfile,
  describeCapabilityProfileForVoice,
  formatCapabilityProfileForPrompt,
  getDeviceCapabilityProfile,
  profileSmartDeviceCapabilities,
} from "./capabilityProfiler";
import type { SmartHomeLiveDevice } from "./smartHomeFuzzy";

test("🧠🔌 硬件一次性 AI 六原语能力建档：自动映射原语+正反语义+诚实标记opaque+严格白名单校验", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-cap-prof-"));
  _setCapabilityProfilesFileForTest(path.join(dir, "profiles.json"));
  try {
    const dev: SmartHomeLiveDevice = {
      deviceKey: "ha_dev:brandx_hub",
      alias: "新桌面拓展坞",
      riskTier: "normal",
      entities: [
        { entityId: "switch.brandx_usb1", domain: "switch", friendlyName: "新桌面拓展坞 USB1供电", state: "on" },
        { entityId: "select.brandx_screenoff_while_idle", domain: "select", friendlyName: "新桌面拓展坞 无操作休眠", state: "OFF", options: ["OFF", "1", "5"] },
        { entityId: "number.brandx_power_limit", domain: "number", friendlyName: "新桌面拓展坞 功率上限", state: "100", min: 20, max: 140, unit: "W" },
        { entityId: "sensor.brandx_total_power", domain: "sensor", friendlyName: "新桌面拓展坞 总功率", state: "45", unit: "W" },
        { entityId: "binary_sensor.brandx_pir_motion", domain: "binary_sensor", friendlyName: "新桌面拓展坞 人体感应", state: "on" },
        { entityId: "sensor.brandx_raw_protocol_code", domain: "sensor", friendlyName: "新桌面拓展坞 protocol_ctl_extend", state: "16777216" },
      ],
    };

    const det = buildDeterministicCapabilityProfile(dev);
    assert.equal(det.entities.find((e) => e.entityId === "switch.brandx_usb1")?.primitive, "power");
    assert.equal(det.entities.find((e) => e.entityId === "select.brandx_screenoff_while_idle")?.primitive, "display");
    assert.match(det.entities.find((e) => e.entityId === "select.brandx_screenoff_while_idle")?.optionSemantics?.OFF || "", /常亮/);
    assert.equal(det.entities.find((e) => e.entityId === "number.brandx_power_limit")?.primitive, "level");
    assert.equal(det.entities.find((e) => e.entityId === "sensor.brandx_total_power")?.primitive, "metric");
    assert.equal(det.entities.find((e) => e.entityId === "binary_sensor.brandx_pir_motion")?.primitive, "presence");
    assert.equal(det.entities.find((e) => e.entityId === "sensor.brandx_raw_protocol_code")?.primitive, "opaque");

    const profiled = await profileSmartDeviceCapabilities(dev, async () => JSON.stringify({
      summary: "桌面供电与屏幕控制拓展坞，支持功率限流与人体感应",
      entities: [
        {
          entityId: "select.brandx_screenoff_while_idle",
          primitive: "display",
          label: "屏幕自动休眠",
          optionSemantics: { OFF: "屏幕常亮", "1": "1分钟息屏", FAKE_OPT: "非法编造项" },
        },
        {
          entityId: "switch.fake_entity_not_exist",
          primitive: "power",
          label: "编造开关",
        },
      ],
    }));

    assert.equal(profiled.source, "ai_profiled");
    assert.equal(profiled.entities.some((e) => e.entityId === "switch.fake_entity_not_exist"), false, "绝不收编造实体");
    const scr = profiled.entities.find((e) => e.entityId === "select.brandx_screenoff_while_idle")!;
    assert.equal(scr.label, "屏幕自动休眠");
    assert.equal(scr.optionSemantics?.OFF, "屏幕常亮");
    assert.equal(scr.optionSemantics?.FAKE_OPT, undefined, "绝不收编造选项");
    assert.ok(getDeviceCapabilityProfile(dev.deviceKey), "应持久化到能力档案库");

    const voice = describeCapabilityProfileForVoice(profiled);
    assert.match(voice, /新桌面拓展坞/);
    assert.match(voice, /可控项/);
    const promptBlock = formatCapabilityProfileForPrompt(profiled);
    assert.match(promptBlock, /OFF→屏幕常亮/);
    assert.equal(promptBlock.includes("raw_protocol_code"), false, "opaque 原始码不污染控制提示词");
  } finally {
    _setCapabilityProfilesFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
