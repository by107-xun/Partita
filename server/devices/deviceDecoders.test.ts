import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeDeviceTelemetry, buildCompactDeviceCard, decodeCuktechPortUint32, isOpaqueVendorEntity } from "./deviceDecoders";
import type { HaEntityState } from "./smartHome";

function ent(entity_id: string, state: string, attributes: Record<string, unknown> = {}): HaEntityState {
  return { entity_id, state, attributes };
}

test("🔌 酷态科 AP01/TA1208 四口 uint32 解码：精确还原电压/电流/瓦数/协议与待机状态", () => {
  const active = decodeCuktechPortUint32(0x34120203);
  assert.equal(active.inUse, true);
  assert.equal(active.voltageV, 5.2);
  assert.equal(active.currentA, 1.8);
  assert.equal(active.powerW, 9.4);
  assert.equal(active.protocol, "DCP");

  const standby = decodeCuktechPortUint32(0x33001303);
  assert.equal(standby.inUse, true);
  assert.equal(standby.voltageV, 5.1);
  assert.equal(standby.currentA, 0);
  assert.equal(standby.powerW, 0);

  const states: HaEntityState[] = [
    ent("sensor.njcuk_cn_1001_ap01_port_one_info_p_4_4", String(0x33001303), { friendly_name: "充电站 * Charger C1口信息" }),
    ent("sensor.njcuk_cn_1001_ap01_port_two_info_p_4_7", String(0x00001100), { friendly_name: "充电站 * Charger C2口信息" }),
    ent("sensor.njcuk_cn_1001_ap01_port_three_info_p_4_9", String(0xc81e0801), { friendly_name: "充电站 * Charger C3口信息" }),
    ent("sensor.njcuk_cn_1001_ap01_port_four_info_p_4_11", String(0x34120203), { friendly_name: "充电站 * Charger A口信息" }),
    ent("sensor.njcuk_cn_1001_ap01_port_one_two_ptl_p_4_12", "17760271", { friendly_name: "C1/C2握手协议" }),
    ent("sensor.njcuk_cn_1001_ap01_total_power_p_4_16", "69", { unit_of_measurement: "W", friendly_name: "总功率" }),
    ent("number.njcuk_cn_1001_ap01_backlight_p_3_1", "100", { min: 10, max: 100, step: 10, friendly_name: "充电站 * Screen 背光亮度" }),
    ent("number.njcuk_cn_1001_ap01_protocol_ctl_extend_p_4_14", "3851", { min: 2056, max: 3855, friendly_name: "扩展协议控制" }),
    ent("select.njcuk_cn_1001_ap01_screen_saver_mode_p_3_10", "Coolbot", { options: ["Power", "Coolbot", "Slide"], friendly_name: "充电站 * Screen 屏保模式" }),
    ent("switch.njcuk_cn_1001_ap01_beep_switch_p_3_9", "off", { friendly_name: "充电站 * Screen 蜂鸣器开关" }),
    ent("switch.njcuk_cn_1001_ap01_port_one_switch_p_4_2", "on", { friendly_name: "充电站 * Charger C1开关" }),
  ];

  const analysis = analyzeDeviceTelemetry(states);
  assert.match(analysis.decoderName ?? "", /CUKTECH/);
  assert.equal(analysis.decoded.length, 4);
  assert.equal(analysis.decoded[0].summary, "已接入待机 (5.1V · 0W)");
  assert.equal(analysis.decoded[1].summary, "空闲");
  assert.equal(analysis.decoded[2].summary, "20.0V / 3.0A · 60.0W (PD PPS)");
  assert.equal(analysis.decoded[2].active, true);
  assert.equal(analysis.decoded[3].summary, "5.2V / 1.8A · 9.4W (DCP)");
  assert.equal(analysis.decoded[3].active, true);

  assert.ok(analysis.consumedEntityIds.has("sensor.njcuk_cn_1001_ap01_port_one_two_ptl_p_4_12"));
  assert.ok(analysis.opaqueEntityIds.includes("number.njcuk_cn_1001_ap01_protocol_ctl_extend_p_4_14"));

  const beep = analysis.controls.find((c) => c.entityId.includes("beep_switch"));
  const c1Sw = analysis.controls.find((c) => c.entityId.includes("port_one_switch"));
  const bl = analysis.controls.find((c) => c.entityId.includes("backlight"));
  assert.equal(beep?.powerCutRisk, false);
  assert.equal(c1Sw?.powerCutRisk, true);
  assert.equal(bl?.min, 10);
  assert.equal(bl?.max, 100);
});

test("🛡 未知厂商未知设备：标准带单位传感自动放行，无单位大整数位域自动标为未解码原始码不误报", () => {
  const stdTemp = ent("sensor.brandx_room_temp", "24.5", { unit_of_measurement: "°C", device_class: "temperature" });
  const stdLux = ent("sensor.brandx_lux", "12000", { unit_of_measurement: "lx", device_class: "illuminance" });
  const unknownPacked = ent("sensor.brandx_dock_raw_status", "987654321", { friendly_name: "未知充电坞原始状态" });
  const modeSelect = ent("select.brandx_fan_mode", "Sleep", { options: ["Auto", "Sleep", "Turbo"], friendly_name: "风扇模式" });

  assert.equal(isOpaqueVendorEntity(stdTemp), false);
  assert.equal(isOpaqueVendorEntity(stdLux), false);
  assert.equal(isOpaqueVendorEntity(unknownPacked), true);

  const analysis = analyzeDeviceTelemetry([stdTemp, stdLux, unknownPacked, modeSelect]);
  assert.equal(analysis.decoderName, undefined);
  assert.deepEqual(analysis.opaqueEntityIds, ["sensor.brandx_dock_raw_status"]);
  assert.deepEqual(analysis.opaqueLabels, ["未知充电坞原始状态"]);
  assert.equal(analysis.controls.length, 1);
  assert.deepEqual(analysis.controls[0].options, ["Auto", "Sleep", "Turbo"]);
});

test("📱 buildCompactDeviceCard 跨设备泛化：净化器/空调/多路排插均自动生成精简1行摘要+4格指标+通用滑条/模式芯片", () => {
  const purifierStates: HaEntityState[] = [
    ent("fan.mi_purifier", "on", { friendly_name: "空气净化器", percentage: 60 }),
    ent("sensor.mi_purifier_pm25", "14", { friendly_name: "PM2.5", unit_of_measurement: "µg/m³", device_class: "pm25" }),
    ent("sensor.mi_purifier_temp", "24.3", { friendly_name: "室内温度", unit_of_measurement: "°C", device_class: "temperature" }),
    ent("sensor.mi_purifier_hum", "51", { friendly_name: "湿度", unit_of_measurement: "%", device_class: "humidity" }),
    ent("select.mi_purifier_mode", "Auto", { friendly_name: "工作模式", options: ["Auto", "Silent", "Favorite"] }),
    ent("switch.mi_purifier_buzzer", "off", { friendly_name: "蜂鸣器" }),
  ];
  const pCard = buildCompactDeviceCard(purifierStates, analyzeDeviceTelemetry(purifierStates));
  assert.equal(pCard.briefSummary, "运行中 · 60%");
  assert.equal(pCard.metrics.length, 3);
  assert.equal(pCard.quickSelect?.entityId, "select.mi_purifier_mode");
  assert.deepEqual(pCard.quickSelect?.options, ["Auto", "Silent", "Favorite"]);

  const acStates: HaEntityState[] = [
    ent("climate.bedroom_ac", "cool", { friendly_name: "卧室空调", temperature: 26, current_temperature: 28, min_temp: 16, max_temp: 30 }),
  ];
  const acCard = buildCompactDeviceCard(acStates, analyzeDeviceTelemetry(acStates));
  assert.match(acCard.briefSummary, /cool.*26℃.*28℃/);
  assert.equal(acCard.quickSlider?.label, "温度");
  assert.equal(acCard.quickSlider?.value, 26);

  const stripStates: HaEntityState[] = [
    ent("switch.strip_slot1", "on", { friendly_name: "插孔1开关" }),
    ent("switch.strip_slot2", "off", { friendly_name: "插孔2开关" }),
    ent("switch.strip_slot3", "on", { friendly_name: "插孔3开关" }),
    ent("switch.strip_led", "off", { friendly_name: "指示灯" }),
  ];
  const sCard = buildCompactDeviceCard(stripStates, analyzeDeviceTelemetry(stripStates));
  assert.equal(sCard.briefSummary, "在线 · 2/3 路开启");
  assert.equal(sCard.metrics.length, 3);
});
