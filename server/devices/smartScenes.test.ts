import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { estimateCameraLumaFromBuffer } from "./cameraLuma";
import {
  _resetEnvStateForTest,
  classifyLightBand,
  formatEnvStateLine,
  getAreaEnv,
  getEnvironmentState,
  inferAreaFromText,
  noteAreaIlluminance,
  noteAreaPresence,
  noteCameraAmbientLuma,
  noteHaIlluminance,
  noteHomePresence,
  noteInputActivity,
  noteSeatPresence,
  noteSeatProbeMiss,
  onEnvStateSignificantChange,
  onPresenceProbeHint,
  type PresenceProbeHint,
} from "./envState";
import {
  _resetSmartHomeForTest,
  _waitPendingAreaCameraProbesForTest,
  adoptSmartDevice,
  discoverSmartDevices,
  probeSmartCameraFace,
  resolveAdoptedDeviceArea,
  syncHaEnvSensorEntity,
  updateSmartDeviceArea,
  updateSmartDeviceFaceRecognition,
  type HaEntityState,
} from "./smartHome";
import {
  _setSmartHabitsFileForTest,
  discoverHabitProposals,
  isEntityManuallyOverridden,
  isPartitaEcho,
  lookupHabitParams,
  markPartitaDeviceAction,
  noteManualDeviceOverride,
  recordDeviceHabitEvent,
} from "./smartHabits";
import {
  _resetSceneEdgeStateForTest,
  _setSmartScenesFileForTest,
  markSceneTriggered,
  buildSceneFromHabitProposal,
  diagnoseSceneConditions,
  evaluateAutoScenes,
  evaluateSceneCondition,
  findSceneByPhrase,
  isBrightTurnOffBlockedBySelfLight,
  looksLikeCreateSceneIntent,
  matchScenesForManagement,
  noteLightTurnedOff,
  noteLightTurnedOn,
  parseCompiledScene,
  parseCompiledScenes,
  parseSceneManageIntent,
  resolveSceneActions,
  upsertSmartScene,
  upsertSmartSceneSmart,
} from "./smartScenes";
import { computeAntiBacklightAmbientLuma } from "../../shared/cameraAmbientLogic";
import {
  clearExternalSleepOnset,
  detectHealthAppSleepNotification,
  isLikelySleepingNow,
  noteExternalSleepOnset,
  type HealthSummaryView,
} from "./health";
import { isGenuineManualStateChange } from "./smartHome";
import type { SmartHomeLiveDevice } from "./smartHomeFuzzy";

const DESK_LAMP: SmartHomeLiveDevice = {
  deviceKey: "dev_desk_lamp",
  alias: "书桌灯",
  riskTier: "normal",
  entities: [
    {
      entityId: "light.desk_lamp",
      domain: "light",
      friendlyName: "书桌灯",
      state: "off",
      minKelvin: 2700,
      maxKelvin: 6500,
      supportsColorTemp: true,
    },
  ],
};

test("🌍 EnvironmentState：零视觉大模型用 sharp 估算背景亮度(避开正中反光区)，HA 硬件 lux 优先于相机估算", async () => {
  _resetEnvStateForTest();
  const darkJpeg = await sharp({
    create: { width: 64, height: 36, channels: 3, background: { r: 20, g: 20, b: 20 } },
  }).jpeg().toBuffer();
  const luma = await estimateCameraLumaFromBuffer(darkJpeg);
  assert.ok(typeof luma === "number" && luma <= 30, `暗图均值应 <= 30，实测 ${luma}`);

  const now = Date.parse("2026-12-10T20:00:00+08:00");
  noteCameraAmbientLuma(luma!, now);
  noteSeatPresence("owner", now - 60_000, "camera_face");
  noteHomePresence("at_home", "宿舍", now - 2 * 60_000);

  const s1 = getEnvironmentState(now);
  assert.equal(s1.ambientLight.band, "dark");
  assert.equal(s1.ambientLight.source, "camera");
  assert.match(formatEnvStateLine(s1), /在家\(宿舍\).*本人在座.*环境很暗/);

  noteHaIlluminance(320, now);
  const s2 = getEnvironmentState(now);
  assert.equal(s2.ambientLight.source, "ha_sensor");
  assert.equal(s2.ambientLight.band, "bright");
  assert.equal(classifyLightBand(15), "dark");
});

test("🧠 习惯学习 + 15 分钟人工覆盖防打架 + 跨 3 天晋升为自动场景", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-habits-"));
  _setSmartHabitsFileForTest(path.join(dir, "habits.json"));
  _setSmartScenesFileForTest(path.join(dir, "scenes.json"));
  _resetEnvStateForTest();
  try {
    const t0 = Date.parse("2026-12-08T19:30:00+08:00");
    markPartitaDeviceAction("light.desk_lamp", t0);
    assert.equal(isPartitaEcho("light.desk_lamp", t0 + 5_000), true);
    assert.equal(isPartitaEcho("light.desk_lamp", t0 + 15_000), false);

    const samples = [
      { day: "2026-12-08T19:30:00+08:00", bri: 70, k: 4000 },
      { day: "2026-12-09T19:45:00+08:00", bri: 75, k: 4200 },
      { day: "2026-12-10T20:00:00+08:00", bri: 72, k: 4100 },
    ];
    for (const s of samples) {
      const ts = Date.parse(s.day);
      noteCameraAmbientLuma(40, ts);
      noteSeatPresence("owner", ts - 60_000, "camera_face");
      noteHomePresence("at_home", "家", ts - 60_000);
      recordDeviceHabitEvent({
        deviceKey: "dev_desk_lamp",
        entityId: "light.desk_lamp",
        alias: "书桌灯",
        domain: "light",
        action: "turn_on",
        params: { brightness_pct: s.bri, color_temp_kelvin: s.k },
        env: getEnvironmentState(ts),
        now: ts,
        markManualOverride: false,
      });
    }

    const now = Date.parse("2026-12-10T20:10:00+08:00");
    const learned = lookupHabitParams("dev_desk_lamp", "light", { context: "seated_dark", now });
    assert.ok(learned);
    assert.equal(learned.params.brightness_pct, 72, "中位数收敛抗偶发波动");
    assert.equal(learned.params.color_temp_kelvin, 4100);
    assert.equal(learned.daysCount, 3);

    const props = discoverHabitProposals(now);
    assert.equal(props.length, 1);
    assert.equal(props[0].patternKey, "seated_dark");
    const rule = upsertSmartScene(buildSceneFromHabitProposal(props[0], now));

    noteCameraAmbientLuma(35, now - 30_000);
    noteSeatPresence("owner", now - 2 * 60_000, "camera_face");
    const haStates = new Map<string, HaEntityState>([
      ["light.desk_lamp", { entity_id: "light.desk_lamp", state: "off", attributes: {} }],
    ]);
    assert.equal(evaluateAutoScenes(getEnvironmentState(now - 30_000), [DESK_LAMP], haStates).length, 0, "单次偏暗采样应走防抖，先不开灯");
    noteCameraAmbientLuma(35, now);
    const triggers = evaluateAutoScenes(getEnvironmentState(now), [DESK_LAMP], haStates);
    assert.equal(triggers.length, 1);
    assert.equal(triggers[0].scene.id, rule.id);
    assert.equal(triggers[0].actions[0].serviceData.brightness_pct, 72);
    assert.equal(triggers[0].actions[0].serviceData.color_temp_kelvin, 4100);

    noteManualDeviceOverride("light.desk_lamp", now);
    assert.equal(isEntityManuallyOverridden("light.desk_lamp", now + 5 * 60_000), true);
    const blocked = evaluateAutoScenes(getEnvironmentState(now + 5 * 60_000), [DESK_LAMP], haStates);
    assert.equal(blocked.length, 0, "人工覆盖保护期内绝不反着开灯");
  } finally {
    _setSmartHabitsFileForTest(null);
    _setSmartScenesFileForTest(null);
    _resetEnvStateForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🎬 自然语言场景编译与运行：支持到家触发、自定义参数与按习惯参数混用、未接入设备诚实挂起", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-scenes-"));
  _setSmartScenesFileForTest(path.join(dir, "scenes.json"));
  _setSmartHabitsFileForTest(path.join(dir, "habits.json"));
  _resetEnvStateForTest();
  try {
    assert.equal(looksLikeCreateSceneIntent("以后我到家了就帮我开灯按我习惯，空调开26度"), true);
    assert.equal(looksLikeCreateSceneIntent("今天天气不错"), false);

    const compiled = parseCompiledScene(JSON.stringify({
      ok: true,
      name: "到家舒适模式",
      triggerMode: "both",
      phrases: ["我到家了", "回来了"],
      conditions: [{ type: "home_presence", value: "arrived_home" }],
      actions: [
        { deviceKey: "dev_desk_lamp", alias: "书桌灯", domain: "light", service: "turn_on", paramMode: "habit", habitContext: "arrived_home" },
        { deviceKey: "pending:climate", alias: "空调", domain: "climate", service: "set_temperature", paramMode: "custom", customParams: { temperature: 26 } },
      ],
      requireConfirm: false,
    }), [DESK_LAMP], "以后我到家了就帮我开灯按我习惯，空调开26度");

    assert.ok(compiled);
    upsertSmartScene(compiled);
    assert.equal(findSceneByPhrase("我到家了")?.id, compiled.id);

    const now = Date.parse("2026-12-10T20:30:00+08:00");
    noteHomePresence("at_home", "家", now - 60_000);
    const resolved = resolveSceneActions(compiled, [DESK_LAMP], getEnvironmentState(now), { ignoreManualOverride: true });
    assert.equal(resolved.actions.length, 1, "已接管的书桌灯直接可执行");
    assert.deepEqual(resolved.skippedPending, ["空调"], "未接入的空调诚实标明待接入，绝不假装成功");
  } finally {
    _setSmartScenesFileForTest(null);
    _setSmartHabitsFileForTest(null);
    _resetEnvStateForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🛡 防远程软件误判在座：纯键鼠活跃或远程桌面绝不触发物理在座开灯，必须摄像头/人体传感器核验", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-remote-seat-"));
  _setSmartScenesFileForTest(path.join(dir, "scenes.json"));
  _setSmartHabitsFileForTest(path.join(dir, "habits.json"));
  _resetEnvStateForTest();
  try {
    const now = Date.parse("2026-12-10T21:00:00+08:00");
    const scene = upsertSmartScene({
      id: "scene_desk_dark",
      name: "在座天暗自动开灯",
      description: "坐电脑前且屋里暗自动开灯",
      source: "voice",
      enabled: true,
      triggerMode: "auto",
      phrases: [],
      conditions: [
        { type: "seat_presence", value: "owner_seated", forMinutes: 0 },
        { type: "ambient_light", value: "dim_or_dark" },
      ],
      actions: [
        { deviceKey: "dev_desk_lamp", alias: "书桌灯", entityId: "light.desk_lamp", domain: "light", service: "turn_on", paramMode: "habit" },
      ],
      requireConfirm: false,
      cooldownMin: 20,
      respectManualOverrideMin: 15,
      createdAt: now,
    });

    const haStates = new Map<string, HaEntityState>([
      ["light.desk_lamp", { entity_id: "light.desk_lamp", state: "off", attributes: {} }],
    ]);

    noteCameraAmbientLuma(30, now - 30_000);
    noteCameraAmbientLuma(30, now);
    noteInputActivity(true, false, now);
    const envInputOnly = getEnvironmentState(now);
    assert.equal(envInputOnly.seat.verifiedPhysical, false);
    assert.match(formatEnvStateLine(envInputOnly), /仅键鼠活跃\(未核验物理在座\)/);
    assert.equal(evaluateAutoScenes(envInputOnly, [DESK_LAMP], haStates).length, 0);
    assert.equal(diagnoseSceneConditions(scene, envInputOnly)[0].met, false);

    noteSeatPresence("empty", now, "camera_desk");
    const envRemote = getEnvironmentState(now);
    assert.equal(envRemote.seat.remoteSuspected, true);
    assert.equal(evaluateAutoScenes(envRemote, [DESK_LAMP], haStates).length, 0);

    noteSeatPresence("owner", now, "camera_face");
    const envVerified = getEnvironmentState(now);
    assert.equal(envVerified.seat.verifiedPhysical, true);
    assert.match(formatEnvStateLine(envVerified), /本人在座·人脸核验/);
    assert.equal(evaluateAutoScenes(envVerified, [DESK_LAMP], haStates).length, 1);
    assert.equal(diagnoseSceneConditions(scene, envVerified).every((d) => d.met), true);

    _resetEnvStateForTest();
    noteSeatPresence("owner", now - 60_000, "camera_face");
    noteCameraAmbientLuma(77, now - 60_000);
    noteCameraAmbientLuma(77, now - 30_000);
    assert.equal(getEnvironmentState(now - 30_000).ambientLight.band, "normal");
    assert.equal(evaluateAutoScenes(getEnvironmentState(now - 30_000), [DESK_LAMP], haStates).length, 0);
    noteCameraAmbientLuma(45, now);
    assert.equal(getEnvironmentState(now).ambientLight.dimConfirmed, false);
    assert.equal(evaluateAutoScenes(getEnvironmentState(now), [DESK_LAMP], haStates).length, 0);

    const leaveScene = parseCompiledScene(
      JSON.stringify({
        ok: true,
        name: "离座十分钟关灯",
        triggerMode: "auto",
        phrases: [],
        conditions: [{ type: "seat_presence", value: "empty", forMinutes: 10 }],
        actions: [{ deviceKey: "dev_desk_lamp", alias: "书桌灯", domain: "light", service: "turn_off", paramMode: "habit" }],
        requireConfirm: true,
      }),
      [DESK_LAMP],
      "我离开桌面十分钟就自动关灯",
      now,
    )!;
    assert.equal(leaveScene.requireConfirm, false, "普通离座关灯（light.turn_off）绝不要求人工确认");
    _resetEnvStateForTest();
    noteSeatPresence("empty", now - 4 * 60_000, "camera_face");
    const d1 = diagnoseSceneConditions(leaveScene, getEnvironmentState(now))[0];
    assert.equal(d1.met, false);
    assert.match(d1.label, /座位已无人 4\.0\/10 分钟/, "离座期间必须用中文明确显示已计时的分钟进度");
    const d2 = diagnoseSceneConditions(leaveScene, getEnvironmentState(now + 7 * 60_000))[0];
    assert.equal(d2.met, true);
    assert.match(d2.label, /座位已无人 10\/10 分钟/);
  } finally {
    _setSmartScenesFileForTest(null);
    _setSmartHabitsFileForTest(null);
    _resetEnvStateForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🌞 HA 光感与人体存在传感器可判明暗和有人，不能认出本人", () => {
  _resetEnvStateForTest();
  const now = Date.parse("2026-12-10T22:00:00+08:00");
  syncHaEnvSensorEntity("sensor.mijia_light_01", {
    entity_id: "sensor.mijia_light_01",
    state: "14",
    attributes: { unit_of_measurement: "lx" },
  }, now);
  syncHaEnvSensorEntity("binary_sensor.desk_mmwave_presence", {
    entity_id: "binary_sensor.desk_mmwave_presence",
    state: "on",
    attributes: { device_class: "occupancy" },
  }, now);

  const env = getEnvironmentState(now);
  assert.equal(env.ambientLight.source, "ha_sensor");
  assert.equal(env.ambientLight.lux, 14);
  assert.equal(env.ambientLight.band, "dark");
  assert.equal(env.seat.verifiedPhysical, true);
  assert.equal(env.seat.source, "ha_presence");
  assert.equal(env.seat.state, "occupied");
  assert.match(formatEnvStateLine(env), /有人，身份未确认·传感器.*环境很暗\(14lux\)/);
  assert.equal(evaluateSceneCondition({ type: "seat_presence", value: "owner_seated" }, env, new Map()), false);
  _resetEnvStateForTest();
});

test("⚡ 状态跃变即时通知哨兵 + 1% 低亮度夜灯原样保留 + 10 秒滑条合并与分时段习惯隔离", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-instant-habit-"));
  _setSmartHabitsFileForTest(path.join(dir, "habits.json"));
  _setSmartScenesFileForTest(path.join(dir, "scenes.json"));
  _resetEnvStateForTest();
  let changeHits = 0;
  const unsub = onEnvStateSignificantChange(() => { changeHits++; });
  try {
    const now = Date.parse("2026-12-11T18:10:00+08:00");
    noteSeatPresence("owner", now - 60_000, "camera_face");
    const afterSeat = changeHits;
    assert.equal(afterSeat, 1, "首次确认物理在座应立刻通知哨兵");
    noteSeatPresence("owner", now - 40_000, "camera_face");
    assert.equal(changeHits, afterSeat, "重复同态在座不触发冗余回调");

    noteCameraAmbientLuma(25, now - 30_000);
    const afterFirstDark = changeHits;
    assert.equal(afterFirstDark, afterSeat + 1, "亮度档位跃变应通知哨兵");
    noteCameraAmbientLuma(22, now);
    assert.equal(changeHits, afterFirstDark + 1, "连续 2 次确认偏暗（dimConfirmed=true）必须立刻触发哨兵");
    noteCameraAmbientLuma(20, now + 10_000);
    assert.equal(changeHits, afterFirstDark + 1, "已确认暗态下再次暗帧不重复触发");

    _resetEnvStateForTest();
    const lateTs = Date.parse("2026-12-11T01:00:00+08:00");
    noteSeatPresence("owner", lateTs, "camera_face");
    noteCameraAmbientLuma(20, lateTs);
    recordDeviceHabitEvent({
      deviceKey: "dev_desk_lamp",
      entityId: "light.desk_lamp",
      alias: "书桌灯",
      domain: "light",
      action: "turn_on",
      params: { brightness_pct: 80, color_temp_kelvin: 4000 },
      env: getEnvironmentState(lateTs),
      now: lateTs,
      markManualOverride: false,
    });

    noteSeatPresence("owner", now, "camera_face");
    noteCameraAmbientLuma(20, now - 30_000);
    noteCameraAmbientLuma(20, now);
    recordDeviceHabitEvent({
      deviceKey: "dev_desk_lamp",
      entityId: "light.desk_lamp",
      alias: "书桌灯",
      domain: "light",
      action: "turn_on",
      params: { brightness_pct: 12, color_temp_kelvin: 3400 },
      env: getEnvironmentState(now),
      now,
      markManualOverride: false,
    });
    recordDeviceHabitEvent({
      deviceKey: "dev_desk_lamp",
      entityId: "light.desk_lamp",
      alias: "书桌灯",
      domain: "light",
      action: "turn_on",
      params: { brightness_pct: 1, color_temp_kelvin: 3400 },
      env: getEnvironmentState(now + 2_000),
      now: now + 2_000,
      markManualOverride: false,
    });

    const eveningProf = lookupHabitParams("dev_desk_lamp", "light", { context: "seated_dark", hourBucket: "evening", now: now + 5_000 });
    assert.ok(eveningProf);
    assert.equal(eveningProf.sampleCount, 1, "10 秒内连续滑条调节应合并为最终 1 条");
    assert.equal(eveningProf.params.brightness_pct, 1, "傍晚时段应命中傍晚 1% 习惯，不被凌晨 80% 污染");

    const scene = parseCompiledScene(
      JSON.stringify({
        ok: true,
        name: "在座天暗自动开灯",
        triggerMode: "auto",
        phrases: [],
        conditions: [
          { type: "seat_presence", value: "owner_seated" },
          { type: "ambient_light", value: "dim_or_dark" },
        ],
        actions: [{ deviceKey: "dev_desk_lamp", alias: "书桌灯", domain: "light", service: "turn_on", paramMode: "habit", habitContext: "seated_dark" }],
        requireConfirm: false,
      }),
      [DESK_LAMP],
      "我坐电脑前且屋里比较暗就帮我开灯按我习惯",
      now + 5_000,
    )!;
    const resolved = resolveSceneActions(scene, [DESK_LAMP], getEnvironmentState(now + 5_000));
    assert.equal(resolved.actions.length, 1);
    assert.equal(resolved.actions[0].serviceData.brightness_pct, 1, "1% 最低夜灯亮度必须原样保留");
    assert.equal(resolved.actions[0].serviceData.color_temp_kelvin, 3400);
  } finally {
    unsub();
    _setSmartScenesFileForTest(null);
    _setSmartHabitsFileForTest(null);
    _resetEnvStateForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🛡 防低头单帧误判非本人 + 人脸已核验本人在座时免 GPS 漂移误判远程操控（2026-12-11）", () => {
  _resetEnvStateForTest();
  const now = Date.parse("2026-12-11T18:30:00+08:00");

  noteSeatPresence("owner", now - 60_000, "camera_face");
  noteInputActivity(true, false, now - 5_000);
  noteHomePresence("away", "附近漂移点", now - 30_000);
  const s1 = getEnvironmentState(now);
  assert.equal(s1.seat.state, "owner");
  assert.equal(s1.seat.remoteSuspected, false, "摄像头人脸已核验本人坐桌前时，GPS 漂移绝不误判远程操控");

  noteSeatPresence("other", now + 10_000, "camera_face", "陌生人", { knownPerson: false });
  assert.equal(getEnvironmentState(now + 10_000).seat.state, "owner", "单帧低头/遮挡低分帧不立刻覆写 owner");

  noteSeatPresence("other", now + 25_000, "camera_face", "陌生人", { knownPerson: false });
  assert.equal(getEnvironmentState(now + 25_000).seat.state, "other", "连续 2 帧非本人立即生效防窥");

  noteSeatPresence("owner", now + 40_000, "camera_face");
  assert.equal(getEnvironmentState(now + 40_000).seat.state, "owner");
  noteSeatPresence("other", now + 50_000, "camera_face", "室友小陈", { knownPerson: true });
  assert.equal(getEnvironmentState(now + 50_000).seat.state, "other", "命中熟人非本人立即生效防窥");

  _resetEnvStateForTest();
  noteHomePresence("at_home", "家", now - 60_000);
  noteCameraAmbientLuma(12, now - 10_000);
  noteSeatPresence("empty", now - 5_000, "camera_face");
  noteInputActivity(true, false, now - 2_000);
  assert.equal(getEnvironmentState(now).seat.remoteSuspected, false, "人在家、未开远程软件且屋里极暗(luma=12)时，不把暗室漏检误标为远程操控");
  noteInputActivity(true, true, now);
  assert.equal(getEnvironmentState(now).seat.remoteSuspected, true, "检测到远程桌面软件必须判为远程操控");
  noteInputActivity(true, false, now + 1_000);
  noteCameraAmbientLuma(120, now + 1_000);
  assert.equal(getEnvironmentState(now + 1_000).seat.remoteSuspected, true, "亮室确认座位无人且键鼠活跃仍应判为远程操控");

  _resetEnvStateForTest();
});

test("🛡 防 xiaomi_home 周期重连假 state_changed 永久锁死自动关灯（2026-12-11）", () => {
  const mk = (entity_id: string, state: string, attributes: Record<string, unknown> = {}) => ({
    entity_id,
    state,
    attributes,
  });

  assert.equal(
    isGenuineManualStateChange("light", mk("light.lamp", "unavailable"), mk("light.lamp", "on")),
    false,
    "从 unavailable 恢复为 on 不是人工操作",
  );
  assert.equal(
    isGenuineManualStateChange(
      "light",
      mk("light.lamp", "on", {}),
      mk("light.lamp", "on", { brightness: 3, color_temp_kelvin: 3400 }),
      true,
    ),
    false,
    "重连后属性补全不是人工操作",
  );
  assert.equal(
    isGenuineManualStateChange(
      "light",
      mk("light.lamp", "on", { brightness: 3, color_temp_kelvin: 3400 }),
      mk("light.lamp", "on", { brightness: 3, color_temp_kelvin: 3400 }),
      false,
    ),
    false,
    "亮度色温未变的心跳刷新不是人工操作",
  );
  assert.equal(
    isGenuineManualStateChange("light", mk("light.lamp", "off"), mk("light.lamp", "on", { brightness: 3 })),
    true,
    "真实从 off 切到 on 应算人工操作",
  );
  assert.equal(
    isGenuineManualStateChange(
      "light",
      mk("light.lamp", "on", { brightness: 3, color_temp_kelvin: 3400 }),
      mk("light.lamp", "on", { brightness: 128, color_temp_kelvin: 3400 }),
      false,
    ),
    true,
    "真实调亮应算人工操作",
  );
  assert.equal(
    isGenuineManualStateChange("switch", mk("switch.c1", "unavailable"), mk("switch.c1", "on")),
    false,
    "插座从 unavailable 恢复不算人工操作",
  );
  assert.equal(
    isGenuineManualStateChange("switch", mk("switch.c1", "on"), mk("switch.c1", "off")),
    true,
    "真实手动断电插座应算人工操作",
  );
});

test("😴 实时入睡推断 isLikelySleepingNow：戴表静止≥20分钟即触发睡眠关灯（不要求暗室、防桌前/键鼠误判）", () => {
  const now = Date.parse("2026-12-11T22:30:00+08:00");
  const baseView: HealthSummaryView = {
    configured: true,
    lastSleepMin: 0,
    lastSleepRange: "",
    lastSleepEndAt: 0,
    heartRateBpm: 62,
    heartRateAt: now - 60_000,
    restingBpm: 60,
    spo2Pct: null,
    spo2At: 0,
    wristTempC: null,
    wristBodyTempC: null,
    wristAmbTempC: null,
    wristTempDeltaC: null,
    wristTempAt: 0,
    onWrist: true,
    onWristAt: now - 60_000,
    charging: false,
    plugged: "none",
    activityState: "still",
    motionHint: "still",
    cadenceSpm: 0,
    angleDeltaDeg: 0.5,
    walkRhythm: 0,
    stillMin: 22,
    hrvRmssdMs: null,
    hrvSdnnMs: null,
    hrvAt: 0,
    stressScore: null,
    stressLevel: null,
    baseline: {
      restingBpm: 60,
      typicalBpm: 72,
      typicalHighBpm: 92,
      rmssdMs: null,
      wristTempC: null,
      sampleDays: 5,
      hrSamples: 120,
      hrBaselineReady: true,
    },
    pressureHpa: null,
    altitudeDeltaM: null,
    altitudeAt: 0,
    pressureTrend3hHpa: null,
    ambientLux: 80,
    ambientLuxAt: now - 60_000,
    lightEnv: "indoor",
    darkMin: 0,
    lastWristTiltAt: 0,
    lastSigMotionAt: 0,
    watchBatteryPct: 75,
    source: "watch",
    at: now - 60_000,
  };

  assert.equal(
    isLikelySleepingNow(now, { privacyEnabled: false, pcInputActive: false, seatState: "empty", viewOverride: baseView }),
    true,
    "戴表静止≥20分钟、非桌前、键鼠无操作、心率平稳时（即便开着灯）应实时判为入睡",
  );
  assert.equal(
    isLikelySleepingNow(now, { privacyEnabled: false, pcInputActive: true, seatState: "empty", viewOverride: baseView }),
    false,
    "正在用键鼠时绝不误判入睡",
  );
  assert.equal(
    isLikelySleepingNow(now, { privacyEnabled: false, pcInputActive: false, seatState: "owner", viewOverride: baseView }),
    false,
    "物理核验正坐在书桌前时不误判入睡",
  );
  assert.equal(
    isLikelySleepingNow(now, { privacyEnabled: false, pcInputActive: false, seatState: "empty", viewOverride: { ...baseView, heartRateBpm: 88 } }),
    false,
    "心率明显高于静息基线时不误判入睡",
  );
  assert.equal(
    isLikelySleepingNow(now, { privacyEnabled: false, pcInputActive: false, seatState: "empty", viewOverride: { ...baseView, at: now - 40 * 60_000 } }),
    false,
    "手表遥测超过 25 分钟过期时不误判入睡",
  );
  assert.equal(
    isLikelySleepingNow(now, { privacyEnabled: false, pcInputActive: false, seatState: "empty", viewOverride: { ...baseView, onWrist: false } }),
    false,
    "摘表放桌上绝不误判入睡",
  );
  assert.equal(
    isLikelySleepingNow(now, { privacyEnabled: false, pcInputActive: false, phoneScreenOn: true, seatState: "empty", viewOverride: baseView }),
    false,
    "手机亮屏使用时绝不误判入睡",
  );
  assert.equal(
    isLikelySleepingNow(now, {
      privacyEnabled: false,
      pcInputActive: false,
      phoneScreenOn: false,
      seatState: "empty",
      viewOverride: { ...baseView, stillMin: 3, ongoingSleepMin: 21, activityState: "light" },
    }),
    true,
    "中途短翻身导致 stillMin 归零时，带翻身容错的 ongoingSleepMin≥20 仍应判为入睡",
  );
  assert.equal(
    detectHealthAppSleepNotification("com.heytap.health", "OPPO 健康", "睡眠监测", "检测到入睡，音乐已暂停播放").matched,
    true,
    "OPPO 健康检测到入睡推送应命中",
  );
  assert.equal(
    detectHealthAppSleepNotification("com.huawei.health", "运动健康", "", "已进入睡眠状态，暂停媒体播放").matched,
    true,
    "其他品牌运动健康入睡通知同样泛化命中",
  );
  assert.equal(
    detectHealthAppSleepNotification("com.heytap.health", "OPPO 健康", "昨晚睡眠报告", "睡眠评分 86 分").matched,
    false,
    "睡眠报告/评分通知绝不误判为正在入睡",
  );
  assert.equal(
    detectHealthAppSleepNotification("com.tencent.mm", "微信", "朋友", "检测到入睡了没").matched,
    false,
    "非健康类聊天通知绝不误触发入睡",
  );
  try {
    noteExternalSleepOnset("OPPO 健康", now - 2 * 60_000, "检测到入睡，音乐已暂停播放");
    const staleWatch: HealthSummaryView = { ...baseView, at: now - 4 * 3600_000, stillMin: 0, ongoingSleepMin: 0 };
    assert.equal(
      isLikelySleepingNow(now, { privacyEnabled: false, pcInputActive: false, phoneScreenOn: false, seatState: "empty", viewOverride: staleWatch }),
      true,
      "收到系统健康入睡通知后，即便表端遥测陈旧也能实时判入睡",
    );
    assert.equal(
      isLikelySleepingNow(now, { privacyEnabled: false, pcInputActive: false, phoneScreenOn: true, seatState: "empty", viewOverride: staleWatch }),
      false,
      "亮屏玩手机后立即解除系统健康入睡态",
    );
    assert.equal(
      isLikelySleepingNow(now, {
        privacyEnabled: false,
        pcInputActive: false,
        phoneScreenOn: false,
        seatState: "empty",
        viewOverride: { ...staleWatch, lastWristTiltAt: now - 30_000 },
      }),
      false,
      "入睡推送之后手表检测到抬腕则自动解除",
    );
  } finally {
    clearExternalSleepOnset();
  }
});

test("🖥 立即设置屏幕常亮不误建场景 + 场景精准绑定 select 子实体 + 离座五分钟关灯不被离座前开灯拦截", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-screen-away-"));
  _setSmartHabitsFileForTest(path.join(dir, "habits.json"));
  _setSmartScenesFileForTest(path.join(dir, "scenes.json"));
  _resetEnvStateForTest();
  try {
    assert.equal(looksLikeCreateSceneIntent("设置充电站屏幕常亮"), false);
    assert.equal(looksLikeCreateSceneIntent("把充电站屏幕设成常亮"), false);
    assert.equal(looksLikeCreateSceneIntent("设置床头灯亮度50%"), false);
    assert.equal(looksLikeCreateSceneIntent("我离座五分钟就熄灭充电站屏幕"), true);
    assert.equal(looksLikeCreateSceneIntent("以后我离开五分钟就自动关灯"), true);
    assert.equal(looksLikeCreateSceneIntent("创建一个观影模式"), true);

    const dockDev: SmartHomeLiveDevice = {
      deviceKey: "dev_dock",
      alias: "充电站",
      riskTier: "power_switch",
      entities: [
        { entityId: "switch.dock_port1", domain: "switch", friendlyName: "C1开关", state: "on" },
        { entityId: "select.dock_screenoff", domain: "select", friendlyName: "无操作休眠", state: "OFF", options: ["1", "10", "30", "OFF"] },
        { entityId: "number.dock_backlight", domain: "number", friendlyName: "背光亮度", state: "100", min: 10, max: 100, step: 10 },
      ],
    };
    const now = Date.parse("2026-12-12T02:00:00+08:00");
    const screenScene = parseCompiledScene(
      JSON.stringify({
        ok: true,
        name: "离座五分钟熄屏",
        triggerMode: "auto",
        phrases: [],
        conditions: [{ type: "seat_presence", value: "empty", forMinutes: 5 }],
        actions: [{
          deviceKey: "dev_dock",
          alias: "充电站",
          entityId: "select.dock_screenoff",
          domain: "select",
          service: "select_option",
          paramMode: "custom",
          customParams: { option: "1" },
        }],
        requireConfirm: false,
      }),
      [dockDev],
      "我离座五分钟就熄灭充电站屏幕",
      now,
    )!;
    assert.equal(screenScene.actions[0].entityId, "select.dock_screenoff");
    assert.equal(screenScene.actions[0].service, "select_option");
    assert.equal(screenScene.requireConfirm, false, "切 select 屏幕休眠不是断电，无需人工二次确认");
    upsertSmartScene(screenScene);

    const awayLamp = parseCompiledScene(
      JSON.stringify({
        ok: true,
        name: "离座五分钟关灯",
        triggerMode: "auto",
        phrases: [],
        conditions: [{ type: "seat_presence", value: "empty", forMinutes: 5 }],
        actions: [{ deviceKey: "dev_desk_lamp", alias: "书桌灯", entityId: "light.desk_lamp", domain: "light", service: "turn_off", paramMode: "custom" }],
        requireConfirm: false,
      }),
      [DESK_LAMP],
      "我离开五分钟关灯",
      now,
    )!;
    upsertSmartScene(awayLamp);

    noteManualDeviceOverride("light.desk_lamp", now, 15 * 60_000);
    noteSeatPresence("empty", now + 2 * 60_000, "camera_face");
    const haStates = new Map<string, HaEntityState>([
      ["light.desk_lamp", { entity_id: "light.desk_lamp", state: "on", attributes: {} }],
      ["select.dock_screenoff", { entity_id: "select.dock_screenoff", state: "OFF", attributes: {} }],
    ]);
    const triggers = evaluateAutoScenes(getEnvironmentState(now + 8 * 60_000), [DESK_LAMP, dockDev], haStates);
    assert.ok(triggers.some((t) => t.scene.id === awayLamp.id), "离座前手动开灯绝不拦截离座五分钟自动关灯");
    assert.ok(triggers.some((t) => t.scene.id === screenScene.id), "select_option 离座休眠场景应正常触发");

    noteManualDeviceOverride("light.desk_lamp", now + 5 * 60_000, 15 * 60_000);
    const triggersAfterRemoteOn = evaluateAutoScenes(getEnvironmentState(now + 8 * 60_000), [DESK_LAMP, dockDev], haStates);
    assert.equal(triggersAfterRemoteOn.some((t) => t.scene.id === awayLamp.id), false, "离座后主动手动操作仍受防打架保护");
  } finally {
    _setSmartScenesFileForTest(null);
    _setSmartHabitsFileForTest(null);
    _resetEnvStateForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🎯 自然口语一句话拆配对双规则 + 桌面回座纠偏 + 屏幕休眠反转防错 + 同义规则原地去重", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-paired-scenes-"));
  _setSmartHabitsFileForTest(path.join(dir, "habits.json"));
  _setSmartScenesFileForTest(path.join(dir, "scenes.json"));
  _resetEnvStateForTest();
  try {
    assert.equal(looksLikeCreateSceneIntent("我希望回来之后屏幕常亮走的时候屏幕熄灭"), true);
    assert.equal(looksLikeCreateSceneIntent("回来后屏幕常亮，走的时候屏幕自动熄灭"), true);

    const dockDev: SmartHomeLiveDevice = {
      deviceKey: "dev_dock",
      alias: "充电站",
      riskTier: "power_switch",
      entities: [
        { entityId: "select.njcuk_screenoff_while_idle_p_3_2", domain: "select", friendlyName: "无操作休眠", state: "1", options: ["1", "10", "30", "OFF"] },
      ],
    };
    const now = Date.parse("2026-12-12T02:20:00+08:00");
    const parsed = parseCompiledScenes(
      JSON.stringify({
        ok: true,
        scenes: [
          {
            name: "回到桌前开启充电站屏幕常亮",
            triggerMode: "auto",
            phrases: [],
            conditions: [{ type: "home_presence", value: "arrived_home" }],
            actions: [{
              deviceKey: "dev_dock",
              alias: "充电站",
              entityId: "select.njcuk_screenoff_while_idle_p_3_2",
              domain: "select",
              service: "select_option",
              paramMode: "custom",
              customParams: { option: "1" },
            }],
          },
          {
            name: "离座熄灭充电站屏幕",
            triggerMode: "auto",
            phrases: [],
            conditions: [{ type: "home_presence", value: "away" }],
            actions: [{
              deviceKey: "dev_dock",
              alias: "充电站",
              entityId: "select.njcuk_screenoff_while_idle_p_3_2",
              domain: "select",
              service: "select_option",
              paramMode: "custom",
              customParams: { option: "OFF" },
            }],
          },
        ],
      }),
      [dockDev],
      "我希望回来之后屏幕常亮走的时候屏幕熄灭",
      now,
    );
    assert.equal(parsed.length, 2, "一句话必须同时编译出两条配对规则");
    assert.equal(parsed[0].conditions[0].type, "seat_presence");
    assert.equal(parsed[0].conditions[0].value, "owner_seated");
    assert.equal(parsed[0].actions[0].customParams?.option, "OFF");
    assert.equal(parsed[1].conditions[0].type, "seat_presence");
    assert.equal(parsed[1].conditions[0].value, "empty");
    assert.equal(parsed[1].conditions[0].forMinutes, 5);
    assert.equal(parsed[1].actions[0].customParams?.option, "1");

    const r1 = upsertSmartSceneSmart(parsed[0]);
    assert.equal(r1.replaced, false);
    const r2 = upsertSmartSceneSmart({ ...parsed[0], id: "scene_dup_new", name: "更新后的回座常亮" });
    assert.equal(r2.replaced, true);
    assert.equal(r2.scene.id, r1.scene.id);

    const actions = (at: number) => evaluateAutoScenes(getEnvironmentState(at), [dockDev], new Map());
    noteSeatPresence("occupied", now, "camera_desk");
    assert.equal(actions(now).length, 0, "镜头看到有人不能触发充电站常亮");
    noteSeatPresence("owner", now + 1000, "camera_face");
    assert.equal(actions(now + 1000)[0]?.actions[0].serviceData.option, "OFF");
  } finally {
    _setSmartScenesFileForTest(null);
    _setSmartHabitsFileForTest(null);
    _resetEnvStateForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("本人回座只认新鲜人脸，弱信号不能续期，迟到的旧帧不能覆盖后来的座位状态", () => {
  _resetEnvStateForTest();
  const t = Date.now();
  const wake = (at: number) => evaluateSceneCondition(
    { type: "seat_presence", value: "owner_seated" }, getEnvironmentState(at), new Map(),
  );
  try {
    noteSeatPresence("empty", t, "camera_face");
    noteHomePresence("at_home", "家", t);
    noteInputActivity(true, false, t);
    noteSeatPresence("owner", t + 1000, "camera_desk");
    assert.equal(getEnvironmentState(t + 1000).seat.state, "occupied");
    assert.equal(wake(t + 1000), false);
    noteSeatPresence("owner", t + 2000, "ha_presence");
    assert.equal(wake(t + 2000), false);
    noteSeatPresence("owner", t + 3000, "camera_face");
    assert.equal(wake(t + 3000), true);
    noteSeatPresence("occupied", t + 30_000, "camera_desk");
    noteSeatPresence("empty", t + 50_000, "ha_presence");
    noteSeatPresence("occupied", t + 90_000, "ha_presence");
    assert.equal(wake(t + 90_000), true);
    assert.equal(getEnvironmentState(t + 90_000).seat.updatedAt, t + 3000);
    assert.equal(wake(t + 124_000), false);
    noteSeatPresence("owner", t + 130_000, "camera_face");
    assert.equal(getEnvironmentState(t + 130_000).seat.sinceAt, t + 130_000);
    noteSeatPresence("other", t + 140_000, "camera_face", "访客", { knownPerson: true });
    noteSeatPresence("owner", t + 135_000, "camera_face");
    noteSeatPresence("occupied", t + 141_000, "camera_desk");
    assert.equal(getEnvironmentState(t + 141_000).seat.state, "other");
    assert.equal(wake(t + 141_000), false);
  } finally { _resetEnvStateForTest(); }
});

test("单次漏检、过期漏检及中间重新识别到本人都不计作连续离座，旧离家定位不能跳过五分钟", () => {
  _resetEnvStateForTest();
  const t = Date.now();
  try {
    noteHomePresence("away", "外出", t - 600_000);
    noteSeatPresence("owner", t, "camera_face");
    noteSeatProbeMiss(t + 30_000);
    noteSeatPresence("owner", t + 40_000, "camera_face");
    noteSeatProbeMiss(t + 60_000);
    assert.equal(getEnvironmentState(t + 60_000).seat.state, "owner");
    noteSeatProbeMiss(t + 140_000);
    assert.equal(getEnvironmentState(t + 140_000).seat.state, "owner");
    noteSeatProbeMiss(t + 170_000);
    const off = (at: number) => evaluateSceneCondition(
      { type: "seat_presence", value: "empty", forMinutes: 5 }, getEnvironmentState(at), new Map(),
    );
    assert.equal(getEnvironmentState(t + 170_000).seat.state, "empty");
    assert.equal(off(t + 170_000), false);
    assert.equal(off(t + 469_999), false);
    assert.equal(off(t + 470_000), true);
  } finally { _resetEnvStateForTest(); }
});

test("环境明亮规则阈值与诊断标签对齐 + 口语删除/暂停场景规则不误触设备开关", async () => {
  _resetEnvStateForTest();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-scene-mgr-"));
  const scenesPath = path.join(tmpDir, "smart-scenes.json");
  _setSmartScenesFileForTest(scenesPath);
  const t = Date.now();
  try {
    noteCameraAmbientLuma(118, t);
    const envBright = getEnvironmentState(t);
    assert.equal(envBright.ambientLight.band, "bright");
    const brightScene = upsertSmartScene({
      id: "scene_bright_off_diag",
      name: "环境明亮时自动关灯",
      description: "环境比较亮的时候自动关灯",
      source: "voice",
      enabled: true,
      triggerMode: "auto",
      phrases: [],
      conditions: [{ type: "ambient_light", value: "bright" }],
      actions: [{
        deviceKey: "ha_dev:lamp",
        alias: "床头灯",
        entityId: "light.lamp",
        domain: "light",
        service: "turn_off",
        paramMode: "custom",
        customParams: {},
      }],
      requireConfirm: false,
      cooldownMin: 20,
      respectManualOverrideMin: 15,
      createdAt: t,
    });
    const diags = diagnoseSceneConditions(brightScene, envBright, new Map());
    assert.equal(diags[0].met, true);
    assert.ok(diags[0].label.includes("明亮≥110"), `expected 明亮≥110 in ${diags[0].label}`);
    assert.ok(!diags[0].label.includes("偏暗<60"), `should not hardcode 偏暗<60 in ${diags[0].label}`);

    assert.equal(parseSceneManageIntent("那个环境明亮是关闭充电站屏幕的那条规则删了吧"), "delete");
    assert.equal(parseSceneManageIntent("先暂停离座五分钟关灯那条规则"), "pause");
    assert.equal(parseSceneManageIntent("恢复离座五分钟关灯那条规则"), "resume");
    assert.equal(parseSceneManageIntent("关一下床头灯"), null);

    const chargerScene = upsertSmartScene({
      id: "scene_charger_bright_off",
      name: "环境明亮时关闭充电站屏幕",
      description: "环境亮时关充电站屏幕",
      source: "voice",
      enabled: true,
      triggerMode: "auto",
      phrases: [],
      conditions: [{ type: "ambient_light", value: "bright" }],
      actions: [{
        deviceKey: "ha_dev:charger",
        alias: "充电站",
        entityId: "select.charger_screen",
        domain: "select",
        service: "select_option",
        paramMode: "custom",
        customParams: { option: "1" },
      }],
      requireConfirm: false,
      cooldownMin: 20,
      respectManualOverrideMin: 15,
      createdAt: t,
    });
    const matched = await matchScenesForManagement("那个环境明亮是关闭充电站屏幕的那条规则删了吧", [brightScene, chargerScene]);
    assert.equal(matched.length, 1);
    assert.equal(matched[0].id, chargerScene.id);

    const unmatched = await matchScenesForManagement("那个环境明亮是关闭充电站屏幕的那条规则删了吧", [brightScene]);
    assert.equal(unmatched.length, 0);
  } finally {
    _setSmartScenesFileForTest(null);
    _resetEnvStateForTest();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("刚起身关大灯时最新帧无人脸：暂不判离座关灯，但也严禁触发「在座天暗自动开灯」；回座核验后恢复", () => {
  _resetEnvStateForTest();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-face-miss-gate-"));
  const scenesPath = path.join(tmpDir, "smart-scenes.json");
  _setSmartScenesFileForTest(scenesPath);
  const t = Date.now();
  try {
    const lightOnScene = upsertSmartScene({
      id: "scene_seated_dark_on",
      name: "在座天暗自动开灯",
      description: "在座且暗就开灯",
      source: "voice",
      enabled: true,
      triggerMode: "auto",
      phrases: [],
      conditions: [
        { type: "seat_presence", value: "owner_seated", forMinutes: 0 },
        { type: "ambient_light", value: "dim_or_dark" },
      ],
      actions: [{
        deviceKey: DESK_LAMP.deviceKey,
        alias: "床头灯",
        entityId: DESK_LAMP.entities[0].entityId,
        domain: "light",
        service: "turn_on",
        paramMode: "custom",
        customParams: { brightness_pct: 20 },
      }],
      requireConfirm: false,
      cooldownMin: 20,
      respectManualOverrideMin: 15,
      createdAt: t,
    });
    const haStates = new Map<string, HaEntityState>([
      [DESK_LAMP.entities[0].entityId, { entity_id: DESK_LAMP.entities[0].entityId, state: "off", attributes: {} }],
    ]);

    noteSeatPresence("owner", t, "camera_face");
    noteSeatProbeMiss(t + 10_000);
    noteCameraAmbientLuma(18, t + 10_000);
    noteCameraAmbientLuma(16, t + 12_000);
    const envAfterMiss = getEnvironmentState(t + 12_000);
    assert.equal(envAfterMiss.seat.state, "owner", "单次漏检不立刻翻 empty（防低头误关灯）");
    assert.equal(evaluateAutoScenes(envAfterMiss, [DESK_LAMP], haStates).length, 0, "最新帧未见本人人脸，绝不误开床头灯");
    const diag = diagnoseSceneConditions(lightOnScene, envAfterMiss, haStates);
    assert.equal(diag[0].met, false);
    assert.match(diag[0].label, /最新帧未见人脸/);

    noteSeatPresence("owner", t + 25_000, "camera_face");
    const envBack = getEnvironmentState(t + 26_000);
    assert.equal(evaluateAutoScenes(envBack, [DESK_LAMP], haStates).length, 1, "重新核验到本人在座后正常开灯");
  } finally {
    _setSmartScenesFileForTest(null);
    _resetEnvStateForTest();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("🔁 离座关充电站屏后 20 分钟内重新回座：新回座周期立即放行亮屏，不被上次旧周期冷却锁死（2026-12-15）", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-return-cd-"));
  const scenesFile = path.join(tmpDir, "smart-scenes.json");
  _setSmartScenesFileForTest(scenesFile);
  _resetEnvStateForTest();
  try {
    const t0 = Date.parse("2026-12-16T09:08:00+08:00");
    const screenEnt = "select.demo_station_screenoff_while_idle";
    const stationDev: SmartHomeLiveDevice = {
      deviceKey: "ha_dev:station_cd",
      alias: "充电站",
      riskTier: "normal",
      entities: [
        { entityId: screenEnt, domain: "select", friendlyName: "无操作休眠", state: "1", options: ["OFF", "1", "5"] },
      ],
    };
    const scene = upsertSmartScene({
      id: "scene_station_return",
      name: "回到桌前开启充电站屏幕常亮",
      description: "测试回座突破旧周期冷却",
      source: "voice",
      enabled: true,
      triggerMode: "auto",
      phrases: [],
      conditions: [{ type: "seat_presence", value: "owner_seated", forMinutes: 0 }],
      actions: [{
        deviceKey: stationDev.deviceKey,
        alias: "充电站",
        entityId: screenEnt,
        domain: "select",
        service: "select_option",
        paramMode: "custom",
        customParams: { option: "OFF" },
      }],
      requireConfirm: false,
      cooldownMin: 20,
      respectManualOverrideMin: 15,
      createdAt: t0 - 60_000,
      lastTriggeredAt: t0,
    });
    assert.ok(scene);
    const haStates = new Map<string, HaEntityState>([
      [screenEnt, { entity_id: screenEnt, state: "1", attributes: {} }],
    ]);

    noteSeatPresence("empty", t0 + 3 * 60_000, "camera_face");
    noteSeatPresence("owner", t0 + 14 * 60_000, "camera_face");
    const envBack = getEnvironmentState(t0 + 14 * 60_000 + 5_000);
    const triggers = evaluateAutoScenes(envBack, [stationDev], haStates);
    assert.equal(triggers.length, 1, "新回座周期必须立即放行充电站亮屏，不被 14 分钟前旧周期的 20 分钟冷却锁死");
  } finally {
    _setSmartScenesFileForTest(null);
    _resetEnvStateForTest();
    _resetSceneEdgeStateForTest();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("事件驱动快速在座核验：PIR 回座 / 离座刚动键鼠 / 首次 0 人脸快速复核，且已新鲜本人在座时零额外抓帧", () => {
  _resetEnvStateForTest();
  const hints: PresenceProbeHint[] = [];
  const off = onPresenceProbeHint((h) => hints.push(h));
  const t0 = Date.now();
  try {
    noteSeatPresence("empty", t0 - 10_000, "camera_face");
    syncHaEnvSensorEntity(
      "binary_sensor.desk_pir_motion",
      { entity_id: "binary_sensor.desk_pir_motion", state: "on", attributes: { device_class: "motion" } },
      t0,
    );
    assert.equal(hints.length, 1);
    assert.equal(hints[0].reason, "pir");
    assert.equal(hints[0].delayMs, 600);
    assert.equal(hints[0].followUpMs, 2200);

    noteSeatPresence("owner", t0 + 1_000, "camera_face");
    syncHaEnvSensorEntity(
      "binary_sensor.desk_pir_motion",
      { entity_id: "binary_sensor.desk_pir_motion", state: "on", attributes: { device_class: "motion" } },
      t0 + 10_000,
    );
    assert.equal(hints.length, 1, "已新鲜本人在座时 PIR 不得再触发额外人脸抓帧");

    noteSeatProbeMiss(t0 + 20_000);
    assert.equal(hints.length, 2);
    assert.equal(hints[1].reason, "miss_recheck");
    assert.equal(hints[1].delayMs, 5000);
    assert.equal(getEnvironmentState(t0 + 20_000).seat.state, "owner");

    noteSeatProbeMiss(t0 + 25_000);
    assert.equal(getEnvironmentState(t0 + 25_000).seat.state, "empty", "5 秒快速复核第 2 帧 0 人脸即确认离座");
    assert.equal(hints.length, 2, "确认离座后不再发 miss_recheck");

    noteInputActivity(true, true, t0 + 30_000);
    assert.equal(hints.length, 2, "远程桌面操作不得触发本地快速核验");
    noteInputActivity(false, false, t0 + 31_000);
    noteInputActivity(true, false, t0 + 35_000);
    assert.equal(hints.length, 3);
    assert.equal(hints[2].reason, "input");
    assert.equal(getEnvironmentState(t0 + 35_000).seat.state, "empty", "键鼠永不直接冒充物理在座");
  } finally {
    off();
    _resetEnvStateForTest();
  }
});

test("🔄 通用边沿跃变状态机 + 防乒乓滞回：非座位规则新边沿放行、稳态遵守冷却、45s 内相反规则不来回乒乓", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-edge-sm-"));
  const scenesFile = path.join(tmpDir, "smart-scenes.json");
  _setSmartScenesFileForTest(scenesFile);
  _resetEnvStateForTest();
  _resetSceneEdgeStateForTest();
  try {
    const t0 = Date.parse("2026-12-16T14:00:00+08:00");
    const lampEnt = "light.demo_lamp_edge";
    const lampDevOn: SmartHomeLiveDevice = {
      deviceKey: "ha_dev:lamp_edge",
      alias: "床头灯",
      riskTier: "normal",
      entities: [{ entityId: lampEnt, domain: "light", friendlyName: "床头灯", state: "on" }],
    };
    const lampDevOff: SmartHomeLiveDevice = {
      ...lampDevOn,
      entities: [{ entityId: lampEnt, domain: "light", friendlyName: "床头灯", state: "off" }],
    };
    const brightOff = upsertSmartScene({
      id: "scene_edge_bright_off",
      name: "环境明亮时关灯",
      description: "测试明暗通用边沿跃变",
      source: "voice",
      enabled: true,
      triggerMode: "auto",
      phrases: [],
      conditions: [{ type: "ambient_light", value: "bright" }],
      actions: [{ deviceKey: lampDevOn.deviceKey, alias: "床头灯", entityId: lampEnt, domain: "light", service: "turn_off", paramMode: "custom" }],
      requireConfirm: false,
      cooldownMin: 20,
      respectManualOverrideMin: 15,
      createdAt: t0 - 60_000,
    });
    const darkOn = upsertSmartScene({
      id: "scene_edge_dark_on",
      name: "环境变暗时开灯",
      description: "测试明暗成对防乒乓",
      source: "voice",
      enabled: true,
      triggerMode: "auto",
      phrases: [],
      conditions: [{ type: "ambient_light", value: "dark" }],
      actions: [{ deviceKey: lampDevOn.deviceKey, alias: "床头灯", entityId: lampEnt, domain: "light", service: "turn_on", paramMode: "custom" }],
      requireConfirm: false,
      cooldownMin: 20,
      respectManualOverrideMin: 15,
      createdAt: t0 - 60_000,
    });

    const haOn = new Map<string, HaEntityState>([[lampEnt, { entity_id: lampEnt, state: "on", attributes: {} }]]);
    const haOff = new Map<string, HaEntityState>([[lampEnt, { entity_id: lampEnt, state: "off", attributes: {} }]]);

    noteHaIlluminance(260, t0);
    const tr0 = evaluateAutoScenes(getEnvironmentState(t0), [lampDevOn], haOn);
    assert.equal(tr0.length, 1);
    assert.equal(tr0[0].scene.id, brightOff.id);
    markSceneTriggered(brightOff.id, t0, tr0[0].actions);

    noteHaIlluminance(10, t0 + 15_000);
    const trBounce = evaluateAutoScenes(getEnvironmentState(t0 + 15_000), [lampDevOff], haOff);
    assert.equal(trBounce.length, 0, "45 秒防乒乓窗口内相反场景不得把同一盏灯立刻反向打开");

    noteHaIlluminance(10, t0 + 55_000);
    const trDark = evaluateAutoScenes(getEnvironmentState(t0 + 55_000), [lampDevOff], haOff);
    assert.equal(trDark.length, 1);
    assert.equal(trDark[0].scene.id, darkOn.id);
    markSceneTriggered(darkOn.id, t0 + 55_000, trDark[0].actions);

    noteHaIlluminance(280, t0 + 4 * 60_000);
    const trBrightAgain = evaluateAutoScenes(getEnvironmentState(t0 + 4 * 60_000), [lampDevOn], haOn);
    assert.equal(trBrightAgain.length, 1, "非座位条件经历 false→true 真实新周期跃变后，必须突破旧周期 20 分钟冷却");
    assert.equal(trBrightAgain[0].scene.id, brightOff.id);
  } finally {
    _setSmartScenesFileForTest(null);
    _resetEnvStateForTest();
    _resetSceneEdgeStateForTest();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("事件驱动快速在座核验：PIR 回座 / 离座刚动键鼠 / 首次 0 人脸快速复核，且已新鲜本人在座时零额外抓帧", () => {
  _resetEnvStateForTest();
  const hints: PresenceProbeHint[] = [];
  const off = onPresenceProbeHint((h) => hints.push(h));
  const t0 = Date.now();
  try {
    noteSeatPresence("empty", t0 - 10_000, "camera_face");
    syncHaEnvSensorEntity(
      "binary_sensor.desk_pir_motion",
      { entity_id: "binary_sensor.desk_pir_motion", state: "on", attributes: { device_class: "motion" } },
      t0,
    );
    assert.equal(hints.length, 1);
    assert.equal(hints[0].reason, "pir");
    assert.equal(hints[0].delayMs, 600);
    assert.equal(hints[0].followUpMs, 2200);

    noteSeatPresence("owner", t0 + 1_000, "camera_face");
    syncHaEnvSensorEntity(
      "binary_sensor.desk_pir_motion",
      { entity_id: "binary_sensor.desk_pir_motion", state: "on", attributes: { device_class: "motion" } },
      t0 + 10_000,
    );
    assert.equal(hints.length, 1, "已新鲜本人在座时 PIR 不得再触发额外人脸抓帧");

    noteSeatProbeMiss(t0 + 20_000);
    assert.equal(hints.length, 2);
    assert.equal(hints[1].reason, "miss_recheck");
    assert.equal(hints[1].delayMs, 5000);
    assert.equal(getEnvironmentState(t0 + 20_000).seat.state, "owner");

    noteSeatProbeMiss(t0 + 25_000);
    assert.equal(getEnvironmentState(t0 + 25_000).seat.state, "empty", "5 秒快速复核第 2 帧 0 人脸即确认离座");
    assert.equal(hints.length, 2, "确认离座后不再发 miss_recheck");

    noteInputActivity(true, true, t0 + 30_000);
    assert.equal(hints.length, 2, "远程桌面操作不得触发本地快速核验");
    noteInputActivity(false, false, t0 + 31_000);
    noteInputActivity(true, false, t0 + 35_000);
    assert.equal(hints.length, 3);
    assert.equal(hints[2].reason, "input");
    assert.equal(getEnvironmentState(t0 + 35_000).seat.state, "empty", "键鼠永不直接冒充物理在座");
  } finally {
    off();
    _resetEnvStateForTest();
  }
});

test("🪟 抗身后开窗逆光亮度算法：背景 38% 亮窗不再把暗桌面拉成明亮，均匀亮堂房间仍判明亮", () => {
  const W = 32;
  const H = 18;
  const makeFrame = (windowRatio: number, winVal: number, roomVal: number) => {
    const rgba = new Uint8ClampedArray(W * H * 4);
    const bgCoords: number[] = [];
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = (y * W + x) * 4;
        rgba[idx] = roomVal;
        rgba[idx + 1] = roomVal;
        rgba[idx + 2] = roomVal;
        rgba[idx + 3] = 255;
        if (y < 6 || x < 8 || x >= W - 8) bgCoords.push(idx);
      }
    }
    const winCount = Math.round(bgCoords.length * windowRatio);
    for (let k = 0; k < winCount; k++) {
      const idx = bgCoords[k];
      rgba[idx] = winVal;
      rgba[idx + 1] = winVal;
      rgba[idx + 2] = winVal;
    }
    return rgba;
  };

  const backlit = computeAntiBacklightAmbientLuma(makeFrame(0.38, 235, 38), W, H)!;
  assert.equal(backlit.backlit, true);
  assert.ok(backlit.rawMean >= 110, "旧算术均值会被亮窗直接拉爆到 ≥110 误判明亮");
  assert.ok(backlit.luma <= 45, `抗逆光算法应还原真实偏暗桌面亮度，实得 ${backlit.luma}`);

  const brightRoom = computeAntiBacklightAmbientLuma(makeFrame(0.30, 240, 135), W, H)!;
  assert.ok(brightRoom.luma >= 120, `全屋真明亮时仍应 ≥110，实得 ${brightRoom.luma}`);
});

test("🔦 灯自照防自关保护：床头灯点亮后自己拉高亮度绝不把自己关掉，真正天亮额外增亮才关灯", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-selflight-"));
  try {
    _setSmartScenesFileForTest(path.join(dir, "scenes.json"));
    _resetEnvStateForTest();
    _resetSceneEdgeStateForTest();
    const t0 = Date.parse("2026-12-17T19:00:00+08:00");
    const lampEnt = "light.bedside_lamp";
    const lampOn: SmartHomeLiveDevice = {
      deviceKey: "dev_bedside",
      alias: "床头灯",
      riskTier: "normal",
      entities: [{ entityId: lampEnt, domain: "light", friendlyName: "床头灯", state: "on" }],
    };
    const haOn = new Map<string, HaEntityState>([[lampEnt, { entity_id: lampEnt, state: "on", attributes: {} }]]);

    const brightOff = upsertSmartScene({
      id: "scene_bright_off_self_guard",
      name: "环境明亮时自动关灯",
      description: "测试灯自照防死循环",
      source: "console",
      enabled: true,
      triggerMode: "auto",
      phrases: [],
      conditions: [{ type: "ambient_light", value: "bright" }],
      actions: [{ deviceKey: lampOn.deviceKey, alias: "床头灯", entityId: lampEnt, domain: "light", service: "turn_off", paramMode: "custom" }],
      requireConfirm: false,
      cooldownMin: 20,
      respectManualOverrideMin: 15,
      createdAt: t0 - 60_000,
    });

    noteCameraAmbientLuma(52, t0 - 20_000);
    noteCameraAmbientLuma(52, t0);
    noteLightTurnedOn(lampEnt, getEnvironmentState(t0), t0);

    noteCameraAmbientLuma(118, t0 + 15_000);
    noteCameraAmbientLuma(118, t0 + 30_000);
    const trSettle = evaluateAutoScenes(getEnvironmentState(t0 + 30_000), [lampOn], haOn);
    assert.equal(trSettle.length, 0, "开灯标定期内绝不能被自己照亮反杀");

    noteCameraAmbientLuma(118, t0 + 5 * 60_000);
    const env5m = getEnvironmentState(t0 + 5 * 60_000);
    const guard = isBrightTurnOffBlockedBySelfLight(lampEnt, env5m);
    assert.equal(guard.blocked, true);
    assert.equal(guard.selfLift, 66);
    const tr5m = evaluateAutoScenes(env5m, [lampOn], haOn);
    assert.equal(tr5m.length, 0, "5 分钟后仍只是灯自己照出来的 118，绝不能把自己关掉");
    const diag = diagnoseSceneConditions(brightOff, env5m, haOn);
    assert.match(diag[0].label, /扣灯自照66/);

    noteCameraAmbientLuma(180, t0 + 25 * 60_000);
    noteCameraAmbientLuma(180, t0 + 26 * 60_000);
    const trDay = evaluateAutoScenes(getEnvironmentState(t0 + 26 * 60_000), [lampOn], haOn);
    assert.equal(trDay.length, 1, "真正外部自然光变亮超过自照抬升后应正常关灯");
    assert.equal(trDay[0].scene.id, brightOff.id);
    noteLightTurnedOff(lampEnt);
  } finally {
    _setSmartScenesFileForTest(null);
    _resetEnvStateForTest();
    _resetSceneEdgeStateForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🛡 离座五分钟防误杀：HA有人在座/人脸2分钟窗口过期/手机GPS漂移离家绝不提前关灯熄屏 + 语音开灯免3秒反杀", () => {
  _resetEnvStateForTest();
  _resetSceneEdgeStateForTest();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-away-guard-"));
  _setSmartScenesFileForTest(path.join(dir, "scenes.json"));
  const t0 = Date.parse("2026-12-20T13:45:00+08:00");
  try {
    noteHomePresence("away", "附近漂移点", t0 - 10 * 60_000);
    noteSeatPresence("occupied", t0, "ha_presence");
    const envOcc = getEnvironmentState(t0 + 10_000);
    assert.equal(envOcc.seat.state, "occupied");
    assert.equal(
      evaluateSceneCondition({ type: "seat_presence", value: "empty", forMinutes: 5 }, envOcc, new Map()),
      false,
      "HA 人体存在确认 occupied 时，过期 GPS away 绝不得触发离座五分钟",
    );

    noteSeatPresence("owner", t0 + 20_000, "camera_face");
    assert.equal(getEnvironmentState(t0 + 25_000).home.state, "at_home", "桌前人脸确认本人应纠偏漂移的 away 状态");
    noteHomePresence("away", "漂移点2", t0 + 30_000);
    assert.equal(getEnvironmentState(t0 + 35_000).home.state, "at_home", "本人在座期间应忽略 GPS away 漂移");

    noteSeatPresence("occupied", t0 + 40_000, "ha_presence");
    const env2m10s = getEnvironmentState(t0 + 150_000);
    assert.equal(env2m10s.seat.state, "occupied");
    assert.equal(env2m10s.seat.verifiedPhysical, true);
    assert.equal(
      evaluateSceneCondition({ type: "seat_presence", value: "empty", forMinutes: 5 }, env2m10s, new Map()),
      false,
      "人脸 2 分钟过期但 HA 仍报有人时不得误判离座",
    );

    _resetEnvStateForTest();
    noteSeatPresence("owner", t0, "camera_face");
    noteHomePresence("away", "离家漂移", t0 + 130_000);
    const envAfter2m = getEnvironmentState(t0 + 140_000);
    assert.equal(envAfter2m.seat.state, "unknown");
    assert.equal(
      evaluateSceneCondition({ type: "seat_presence", value: "empty", forMinutes: 5 }, envAfter2m, new Map()),
      false,
      "仅离开 2 分钟（不足 5 分钟）即使人脸过期且 GPS=away 也绝不能触发离座五分钟",
    );

    _resetEnvStateForTest();
    const lampEnt = "light.bedside_guard_test";
    const lampOn: SmartHomeLiveDevice = {
      deviceKey: "ha_dev:bedside_guard",
      alias: "床头灯",
      riskTier: "normal",
      entities: [{ entityId: lampEnt, domain: "light", friendlyName: "床头灯", state: "on" }],
    };
    const awayLampOff = upsertSmartScene({
      id: "scene_away_manual_guard",
      name: "离座五分钟关灯",
      description: "离座五分钟关灯",
      source: "voice",
      enabled: true,
      triggerMode: "auto",
      phrases: [],
      conditions: [{ type: "seat_presence", value: "empty", forMinutes: 5 }],
      actions: [{
        deviceKey: lampOn.deviceKey,
        alias: "床头灯",
        entityId: lampEnt,
        domain: "light",
        service: "turn_off",
        paramMode: "custom",
        customParams: {},
        pending: false,
      }],
      requireConfirm: false,
      cooldownMin: 20,
      respectManualOverrideMin: 15,
      createdAt: t0 - 60_000,
    });
    noteHomePresence("away", "离家", t0 - 10 * 60_000);
    noteManualDeviceOverride(lampEnt, 15 * 60_000, t0);
    const env3s = getEnvironmentState(t0 + 3_000);
    assert.equal(env3s.seat.sinceAt, 0);
    const res3s = resolveSceneActions(awayLampOff, [lampOn], env3s);
    assert.equal(res3s.actions.length, 0, "语音/手动开灯 3 秒后（seat=unknown/sinceAt=0）绝不得绕过防打架反杀关灯");
    assert.deepEqual(res3s.blockedByManual, ["床头灯"]);
  } finally {
    _setSmartScenesFileForTest(null);
    _resetEnvStateForTest();
    _resetSceneEdgeStateForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🏠 统一空间区域模型：卫生间/客厅/书桌按区域完全隔离，不误唤醒电脑摄像头，且支持无摄像头开灯与独立房间摄像头人脸核验", () => {
  _resetEnvStateForTest();
  _resetSceneEdgeStateForTest();
  const t0 = Date.parse("2026-12-20T20:00:00+08:00");
  const hints: PresenceProbeHint[] = [];
  const offHint = onPresenceProbeHint((h) => hints.push(h));
  try {
    assert.equal(inferAreaFromText("卫生间人体存在传感器"), "卫生间");
    assert.equal(inferAreaFromText("binary_sensor.toilet_pir"), "卫生间");
    assert.equal(inferAreaFromText("客厅存在传感"), "客厅");
    assert.equal(inferAreaFromText("书桌人体感应"), "书桌");

    noteSeatPresence("empty", t0 - 60_000, "camera_face");
    syncHaEnvSensorEntity("sensor.desk_illuminance", { entity_id: "sensor.desk_illuminance", state: "320", attributes: { device_class: "illuminance", unit_of_measurement: "lx" } }, t0);
    syncHaEnvSensorEntity("binary_sensor.toilet_occupancy", { entity_id: "binary_sensor.toilet_occupancy", state: "on", attributes: { device_class: "occupancy", friendly_name: "卫生间人体存在" } }, t0 + 1_000);
    syncHaEnvSensorEntity("sensor.toilet_illuminance", { entity_id: "sensor.toilet_illuminance", state: "8", attributes: { device_class: "illuminance", unit_of_measurement: "lx", friendly_name: "卫生间光照" } }, t0 + 1_000);

    const env1 = getEnvironmentState(t0 + 2_000);
    assert.equal(env1.seat.state, "empty", "卫生间有人绝不能改变书桌在座状态");
    assert.equal(hints.length, 0, "卫生间传感器绝不能唤醒书桌电脑摄像头人脸核验");
    assert.equal(env1.ambientLight.lux, 320, "卫生间亮度绝不能覆盖书桌亮度");
    assert.equal(getAreaEnv(env1, "卫生间")?.presence.state, "occupied");
    assert.equal(getAreaEnv(env1, "卫生间")?.ambientLight.lux, 8);

    assert.equal(
      evaluateSceneCondition({ type: "area_presence", area: "卫生间", value: "occupied" }, env1, new Map()),
      true,
      "卫生间有人即触发，不卡人脸识别",
    );
    assert.equal(
      evaluateSceneCondition({ type: "ambient_light", area: "卫生间", value: "dim_or_dark" }, env1, new Map()),
      true,
    );
    assert.equal(
      evaluateSceneCondition({ type: "ambient_light", area: "书桌", value: "dim_or_dark" }, env1, new Map()),
      false,
    );

    noteSeatPresence("owner", t0 + 5_000, "camera_face");
    syncHaEnvSensorEntity("binary_sensor.toilet_occupancy", { entity_id: "binary_sensor.toilet_occupancy", state: "off", attributes: { device_class: "occupancy", friendly_name: "卫生间人体存在" } }, t0 + 10_000);
    assert.equal(getEnvironmentState(t0 + 20_000).seat.state, "owner", "卫生间无人绝不能把书桌清为空座");
    assert.equal(
      evaluateSceneCondition({ type: "area_presence", area: "卫生间", value: "empty", forMinutes: 5 }, getEnvironmentState(t0 + 200_000), new Map()),
      false,
      "卫生间无人未满 5 分钟不提前关灯",
    );
    assert.equal(
      evaluateSceneCondition({ type: "area_presence", area: "卫生间", value: "empty", forMinutes: 5 }, getEnvironmentState(t0 + 310_000), new Map()),
      true,
      "卫生间无人满 5 分钟正常关卫生间灯",
    );

    noteAreaPresence("客厅", "occupied", t0 + 320_000, "ha_presence");
    assert.equal(
      evaluateSceneCondition({ type: "area_presence", area: "客厅", value: "owner_seated" }, getEnvironmentState(t0 + 321_000), new Map()),
      false,
      "仅有存在传感未见客厅人脸时，owner_seated 不误放行",
    );
    noteAreaPresence("客厅", "owner", t0 + 322_000, "camera_face");
    assert.equal(
      evaluateSceneCondition({ type: "area_presence", area: "客厅", value: "owner_seated" }, getEnvironmentState(t0 + 323_000), new Map()),
      true,
      "客厅摄像头核验本人后，同标准立即命中客厅 owner_seated",
    );
    noteAreaIlluminance("客厅", 18, t0 + 323_000);
    assert.equal(getAreaEnv(getEnvironmentState(t0 + 324_000), "客厅")?.ambientLight.band, "dark");

    noteSeatPresence("empty", t0 + 400_000, "camera_face");
    syncHaEnvSensorEntity("binary_sensor.desk_pir", { entity_id: "binary_sensor.desk_pir", state: "on", attributes: { device_class: "motion", friendly_name: "书桌人体红外" } }, t0 + 405_000);
    assert.equal(hints.length, 1, "书桌区域 PIR 应正常唤醒书桌电脑摄像头快速核验");
    assert.equal(hints[0].reason, "pir");
  } finally {
    offHint();
    _resetEnvStateForTest();
    _resetSceneEdgeStateForTest();
  }
});

test("📷 家庭监控摄像头纳管与事件驱动人脸核验：默认关闭、未标房间不污染书桌、开启后按事件抓拍 1 帧复用统一离线人脸库", async () => {
  _resetEnvStateForTest();
  _resetSceneEdgeStateForTest();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-home-cam-"));
  const storePath = path.join(tmpDir, "smart-devices.json");
  const t0 = Date.parse("2026-12-20T21:00:00+08:00");
  const hints: PresenceProbeHint[] = [];
  const offHint = onPresenceProbeHint((h) => hints.push(h));
  const snapshotCalls: string[] = [];
  let nextFaceVerdict: {
    verdict: "owner" | "known" | "other" | "unknown";
    faceCount: number;
    matchedPersonName?: string;
    reason: string;
  } = { verdict: "owner", faceCount: 1, reason: "owner_matched" };

  const fakeStates: HaEntityState[] = [
    {
      entity_id: "camera.living_room_cam",
      state: "idle",
      attributes: { friendly_name: "客厅云台摄像机", device_id: "cam_living_1" },
    },
    {
      entity_id: "binary_sensor.living_room_cam_motion",
      state: "off",
      attributes: { friendly_name: "客厅云台摄像机 移动侦测", device_class: "motion", device_id: "cam_living_1" },
    },
    {
      entity_id: "camera.generic_ipc",
      state: "idle",
      attributes: { friendly_name: "小米摄像机", device_id: "cam_unnamed_2" },
    },
    {
      entity_id: "binary_sensor.generic_ipc_motion",
      state: "off",
      attributes: { friendly_name: "小米摄像机 移动侦测", device_class: "motion", device_id: "cam_unnamed_2" },
    },
  ];

  _resetSmartHomeForTest({
    storeFile: storePath,
    client: {
      listStates: async () => fakeStates,
      getState: async (id) => fakeStates.find((s) => s.entity_id === id) ?? null,
      callService: async () => true,
      getCameraSnapshot: async (entityId) => {
        snapshotCalls.push(entityId);
        return "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
      },
    },
    faceVerifier: async () => ({
      verdict: nextFaceVerdict.verdict,
      faceCount: nextFaceVerdict.faceCount,
      ...(nextFaceVerdict.matchedPersonName ? { matchedPersonName: nextFaceVerdict.matchedPersonName } : {}),
      reason: nextFaceVerdict.reason,
      score: nextFaceVerdict.verdict === "owner" ? 0.91 : 0.72,
    }),
  });

  try {
    const scan = await discoverSmartDevices(t0, { syncCloud: false });
    assert.equal(scan.ok, true);
    const livingGroup = scan.allGroups.find((g) => g.entities.some((e) => e.entityId === "camera.living_room_cam"));
    const unnamedGroup = scan.allGroups.find((g) => g.entities.some((e) => e.entityId === "camera.generic_ipc"));
    assert.ok(livingGroup, "应发现客厅摄像机");
    assert.ok(unnamedGroup, "应发现未标房间名的小米摄像机");
    assert.ok(livingGroup!.domains.includes("camera"));
    assert.ok(livingGroup!.capabilitiesSummary.includes("监控画面"));

    const adoptLiving = await adoptSmartDevice({ deviceKey: livingGroup!.deviceKey, alias: "客厅摄像机", now: t0 });
    const adoptUnnamed = await adoptSmartDevice({ deviceKey: unnamedGroup!.deviceKey, alias: "小米摄像机", now: t0 });
    assert.equal(adoptLiving.ok, true);
    assert.equal(adoptUnnamed.ok, true);
    assert.equal(resolveAdoptedDeviceArea(adoptLiving.device), "客厅");
    assert.equal(resolveAdoptedDeviceArea(adoptUnnamed.device), "未分配", "未标房间的监控绝不能默认归入书桌");
    assert.equal(Boolean(adoptLiving.device?.faceRecognitionEnabled), false, "家庭监控默认关闭人脸核验");

    noteSeatPresence("empty", t0 - 30_000, "camera_face");
    syncHaEnvSensorEntity("binary_sensor.generic_ipc_motion", {
      entity_id: "binary_sensor.generic_ipc_motion",
      state: "on",
      attributes: { device_class: "motion", friendly_name: "小米摄像机 移动侦测" },
    }, t0 + 1_000);
    await _waitPendingAreaCameraProbesForTest();
    assert.equal(getEnvironmentState(t0 + 1_500).seat.state, "empty", "未标房间监控移动绝不污染书桌在座");
    assert.equal(hints.length, 0, "未标房间监控移动绝不唤醒电脑摄像头");
    assert.equal(snapshotCalls.length, 0, "未开启开关时不拉取任何监控快照");

    const blockUnassigned = updateSmartDeviceFaceRecognition(unnamedGroup!.deviceKey, true);
    assert.equal(blockUnassigned.ok, false);

    syncHaEnvSensorEntity("binary_sensor.living_room_cam_motion", {
      entity_id: "binary_sensor.living_room_cam_motion",
      state: "on",
      attributes: { device_class: "motion", friendly_name: "客厅云台摄像机 移动侦测" },
    }, t0 + 2_000);
    await _waitPendingAreaCameraProbesForTest();
    assert.equal(snapshotCalls.length, 0, "人脸核验关闭时绝不抓拍快照");
    const envOff = getEnvironmentState(t0 + 2_500);
    assert.equal(getAreaEnv(envOff, "客厅")?.presence.state, "occupied");
    assert.equal(getAreaEnv(envOff, "客厅")?.hasCamera, false);
    assert.equal(evaluateSceneCondition({ type: "area_presence", area: "客厅", value: "occupied" }, envOff, new Map()), true);
    assert.equal(evaluateSceneCondition({ type: "area_presence", area: "客厅", value: "owner_seated" }, envOff, new Map()), false);

    const enableRes = updateSmartDeviceFaceRecognition(livingGroup!.deviceKey, true);
    assert.equal(enableRes.ok, true);
    assert.equal(getAreaEnv(getEnvironmentState(t0 + 3_000), "客厅")?.hasCamera, true);

    nextFaceVerdict = { verdict: "owner", faceCount: 1, reason: "owner_matched" };
    syncHaEnvSensorEntity("binary_sensor.living_room_cam_motion", {
      entity_id: "binary_sensor.living_room_cam_motion",
      state: "on",
      attributes: { device_class: "motion", friendly_name: "客厅云台摄像机 移动侦测" },
    }, t0 + 4_000);
    await _waitPendingAreaCameraProbesForTest();
    assert.equal(snapshotCalls.length, 1, "开启后移动事件应抓拍 1 帧快照");
    assert.equal(snapshotCalls[0], "camera.living_room_cam");
    const envOwner = getEnvironmentState(t0 + 4_500);
    assert.equal(getAreaEnv(envOwner, "客厅")?.presence.state, "owner");
    assert.equal(getAreaEnv(envOwner, "客厅")?.presence.source, "camera_face");
    assert.equal(evaluateSceneCondition({ type: "area_presence", area: "客厅", value: "owner_seated" }, envOwner, new Map()), true);
    assert.equal(envOwner.seat.state, "empty", "客厅识别到主人绝不误改书桌在座状态");

    syncHaEnvSensorEntity("binary_sensor.living_room_cam_motion", {
      entity_id: "binary_sensor.living_room_cam_motion",
      state: "on",
      attributes: { device_class: "motion", friendly_name: "客厅云台摄像机 移动侦测" },
    }, t0 + 7_000);
    await _waitPendingAreaCameraProbesForTest();
    assert.equal(snapshotCalls.length, 1, "8 秒冷却内不重复拉取快照");

    nextFaceVerdict = { verdict: "known", faceCount: 1, matchedPersonName: "测试好友", reason: "known_contact" };
    syncHaEnvSensorEntity("binary_sensor.living_room_cam_motion", {
      entity_id: "binary_sensor.living_room_cam_motion",
      state: "on",
      attributes: { device_class: "motion", friendly_name: "客厅云台摄像机 移动侦测" },
    }, t0 + 15_000);
    await _waitPendingAreaCameraProbesForTest();
    assert.equal(snapshotCalls.length, 2);
    const envFriend = getEnvironmentState(t0 + 15_500);
    assert.equal(getAreaEnv(envFriend, "客厅")?.presence.state, "other");
    assert.equal(getAreaEnv(envFriend, "客厅")?.presence.personLabel, "测试好友");
    assert.equal(getAreaEnv(envFriend, "客厅")?.presence.knownPerson, true);
    assert.equal(
      evaluateSceneCondition({ type: "area_presence", area: "客厅", value: "occupied" }, envFriend, new Map()),
      true,
      "客厅识别到好友时通用有人照明应照常生效",
    );
    assert.equal(
      evaluateSceneCondition({ type: "area_presence", area: "客厅", value: "owner_seated" }, envFriend, new Map()),
      false,
      "客厅识别到好友时仅限本人的规则不误触",
    );

    const manualRes = await probeSmartCameraFace(livingGroup!.deviceKey, t0 + 20_000, { trigger: "manual" });
    assert.equal(manualRes.ok, true);
    assert.equal(manualRes.matchedPersonName, "测试好友");

    const moveRes = updateSmartDeviceArea(livingGroup!.deviceKey, "玄关");
    assert.equal(moveRes.ok, true);
    assert.equal(getAreaEnv(getEnvironmentState(t0 + 21_000), "客厅")?.hasCamera, false);
    assert.equal(getAreaEnv(getEnvironmentState(t0 + 21_000), "玄关")?.hasCamera, true);

    const disableRes = updateSmartDeviceFaceRecognition(livingGroup!.deviceKey, false);
    assert.equal(disableRes.ok, true);
    assert.equal(getAreaEnv(getEnvironmentState(t0 + 22_000), "玄关")?.hasCamera, false);
  } finally {
    offHint();
    _resetSmartHomeForTest();
    _resetEnvStateForTest();
    _resetSceneEdgeStateForTest();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("🛡 空桌离座防抖：单帧背景误判非本人不打断 5 分钟离座计时，连续 2 帧或命中熟人仍立刻生效防窥", () => {
  _resetEnvStateForTest();
  const hints: PresenceProbeHint[] = [];
  const offHint = onPresenceProbeHint((h) => hints.push(h));
  const t0 = Date.parse("2026-12-27T09:10:00.000Z");
  try {
    noteSeatProbeMiss(t0 - 30_000);
    noteSeatProbeMiss(t0);
    const sEmpty = getEnvironmentState(t0);
    assert.equal(sEmpty.seat.state, "empty");
    assert.equal(sEmpty.seat.sinceAt, t0);
    hints.length = 0;

    noteSeatPresence("other", t0 + 120_000, "camera_face", "陌生人", { knownPerson: false });
    const sAfter1 = getEnvironmentState(t0 + 120_000);
    assert.equal(sAfter1.seat.state, "empty", "空桌态单帧背景误判不得把 empty 打断归零");
    assert.equal(sAfter1.seat.sinceAt, t0, "离座起始时间必须保持连续");
    assert.equal(hints.some((h) => h.reason === "miss_recheck"), true, "空桌态首帧疑似非本人应立即触发快速复核");

    noteSeatProbeMiss(t0 + 125_000);
    assert.equal(
      evaluateSceneCondition({ type: "seat_presence", value: "empty", forMinutes: 5 }, getEnvironmentState(t0 + 240_000), new Map()),
      false,
      "仅离座 4 分钟时不应提前触发",
    );
    const sConfirmedEmpty = getEnvironmentState(t0 + 305_000);
    assert.equal(sConfirmedEmpty.seat.state, "empty");
    assert.equal(sConfirmedEmpty.seat.sinceAt, t0);
    assert.equal(
      evaluateSceneCondition({ type: "seat_presence", value: "empty", forMinutes: 5 }, sConfirmedEmpty, new Map()),
      true,
      "单帧杂讯被过滤后，满 5 分钟应正常满足离座关灯条件",
    );

    noteSeatPresence("other", t0 + 310_000, "camera_face", "陌生人", { knownPerson: false });
    assert.equal(getEnvironmentState(t0 + 310_000).seat.state, "empty");
    noteSeatPresence("other", t0 + 316_000, "camera_face", "陌生人", { knownPerson: false });
    assert.equal(getEnvironmentState(t0 + 316_000).seat.state, "other", "连续 2 帧确认陌生人应立即生效防窥");

    noteSeatPresence("empty", t0 + 360_000, "camera_face");
    assert.equal(getEnvironmentState(t0 + 360_000).seat.state, "empty");
    noteSeatPresence("other", t0 + 370_000, "camera_face", "室友小陈", { knownPerson: true });
    assert.equal(getEnvironmentState(t0 + 370_000).seat.state, "other", "命中人物库熟人即使从空桌切入也应首帧立即防窥");
  } finally {
    offHint();
    _resetEnvStateForTest();
  }
});

test("🛡 PIR 保持态不覆盖更新鲜的摄像头离座 empty；PIR 转 off 主动加速复核离座", () => {
  _resetEnvStateForTest();
  const hints: PresenceProbeHint[] = [];
  const offHint = onPresenceProbeHint((h) => hints.push(h));
  const t0 = Date.parse("2026-12-27T09:20:00.000Z");
  try {
    noteSeatPresence("empty", t0, "camera_face");
    const staleChangedIso = new Date(t0 - 90_000).toISOString();
    syncHaEnvSensorEntity(
      "binary_sensor.pir_motion",
      {
        entity_id: "binary_sensor.pir_motion",
        state: "on",
        attributes: { device_class: "motion", friendly_name: "书桌人体移动" },
        last_changed: staleChangedIso,
      },
      t0 + 10_000,
    );
    const sAfterStalePir = getEnvironmentState(t0 + 10_000);
    assert.equal(sAfterStalePir.seat.state, "empty", "超过 60 秒且早于摄像头确认的旧 PIR 保持态不得把离座覆写回 occupied");
    assert.equal(sAfterStalePir.seat.sinceAt, t0);

    const freshChangedIso = new Date(t0 + 20_000).toISOString();
    hints.length = 0;
    syncHaEnvSensorEntity(
      "binary_sensor.pir_motion",
      {
        entity_id: "binary_sensor.pir_motion",
        state: "on",
        attributes: { device_class: "motion", friendly_name: "书桌人体移动" },
        last_changed: freshChangedIso,
      },
      t0 + 25_000,
    );
    const sAfterFreshPir = getEnvironmentState(t0 + 25_000);
    assert.equal(sAfterFreshPir.seat.state, "occupied", "新鲜 PIR 移动边沿必须立刻拉起 occupied");
    assert.equal(sAfterFreshPir.seat.source, "ha_presence");
    assert.equal(hints.some((h) => h.reason === "pir"), true);

    hints.length = 0;
    syncHaEnvSensorEntity(
      "binary_sensor.pir_motion",
      {
        entity_id: "binary_sensor.pir_motion",
        state: "off",
        attributes: { device_class: "motion", friendly_name: "书桌人体移动" },
        last_changed: new Date(t0 + 90_000).toISOString(),
      },
      t0 + 91_000,
    );
    assert.equal(hints.some((h) => h.reason === "miss_recheck"), true, "PIR 归零时应立即触发快速复核，加速确认离座");
  } finally {
    offHint();
    _resetEnvStateForTest();
  }
});

test("🧠 习惯抽取防重复：用户已自己定义过的同类自动规则（含 forMinutes 差异、上位睡眠规则与多动作场景）绝不再重复抽取", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-habit-dedup-"));
  _setSmartHabitsFileForTest(path.join(dir, "habits.json"));
  _setSmartScenesFileForTest(path.join(dir, "scenes.json"));
  _resetEnvStateForTest();
  try {
    const now = Date.parse("2026-12-27T21:30:00+08:00");
    upsertSmartScene({
      id: "scene_user_seated_dark",
      name: "在座天暗自动开灯",
      description: "用户自定",
      source: "voice",
      enabled: true,
      triggerMode: "auto",
      phrases: [],
      conditions: [
        { type: "seat_presence", value: "owner_seated", forMinutes: 0 },
        { type: "ambient_light", value: "dim_or_dark" },
      ],
      actions: [
        { deviceKey: "dev_desk_lamp", alias: "床头灯", entityId: "light.desk_lamp", domain: "light", service: "turn_on", paramMode: "habit" },
      ],
      requireConfirm: false,
      cooldownMin: 20,
      respectManualOverrideMin: 15,
      createdAt: now - 10 * 86_400_000,
    });
    upsertSmartScene({
      id: "scene_user_left_5m",
      name: "离座五分钟关灯",
      description: "用户自定",
      source: "voice",
      enabled: true,
      triggerMode: "auto",
      phrases: [],
      conditions: [{ type: "seat_presence", value: "empty", forMinutes: 5 }],
      actions: [
        { deviceKey: "dev_desk_lamp", alias: "床头灯", entityId: "light.desk_lamp", domain: "light", service: "turn_off", paramMode: "habit" },
      ],
      requireConfirm: false,
      cooldownMin: 20,
      respectManualOverrideMin: 15,
      createdAt: now - 9 * 86_400_000,
    });
    upsertSmartScene({
      id: "scene_user_sleep_off",
      name: "睡眠关灯",
      description: "用户自定",
      source: "voice",
      enabled: true,
      triggerMode: "auto",
      phrases: [],
      conditions: [{ type: "activity_mode", value: "sleep" }],
      actions: [
        { deviceKey: "dev_desk_lamp", alias: "床头灯", entityId: "light.desk_lamp", domain: "light", service: "turn_off", paramMode: "habit" },
      ],
      requireConfirm: false,
      cooldownMin: 20,
      respectManualOverrideMin: 15,
      createdAt: now - 8 * 86_400_000,
    });
    upsertSmartScene({
      id: "scene_phrase_only",
      name: "到家口令",
      description: "纯口令",
      source: "console",
      enabled: true,
      triggerMode: "phrase",
      phrases: ["到家啦"],
      conditions: [],
      actions: [
        { deviceKey: "dev_desk_lamp", alias: "床头灯", entityId: "light.desk_lamp", domain: "light", service: "turn_on", paramMode: "custom" },
      ],
      requireConfirm: false,
      cooldownMin: 20,
      respectManualOverrideMin: 15,
      createdAt: now - 7 * 86_400_000,
    });

    const days = ["2026-12-25", "2026-12-26", "2026-12-27"];
    for (const d of days) {
      const tSeated = Date.parse(`${d}T20:00:00+08:00`);
      noteCameraAmbientLuma(35, tSeated);
      noteSeatPresence("owner", tSeated - 60_000, "camera_face");
      noteHomePresence("at_home", "家", tSeated - 3600_000);
      recordDeviceHabitEvent({
        deviceKey: "dev_desk_lamp",
        entityId: "light.desk_lamp",
        alias: "床头灯",
        domain: "light",
        action: "turn_on",
        params: { brightness_pct: 25, color_temp_kelvin: 4000 },
        env: getEnvironmentState(tSeated),
        now: tSeated,
        markManualOverride: false,
      });
      recordDeviceHabitEvent({
        deviceKey: "dev_strip",
        entityId: "light.ambient_strip",
        alias: "氛围灯",
        domain: "light",
        action: "turn_on",
        params: { brightness_pct: 40 },
        env: getEnvironmentState(tSeated),
        now: tSeated,
        markManualOverride: false,
      });
      const tEve = Date.parse(`${d}T19:00:00+08:00`);
      noteCameraAmbientLuma(140, tEve);
      noteSeatPresence("owner", tEve - 60_000, "camera_face");
      recordDeviceHabitEvent({
        deviceKey: "dev_desk_lamp",
        entityId: "light.desk_lamp",
        alias: "床头灯",
        domain: "light",
        action: "turn_on",
        params: { brightness_pct: 30 },
        env: getEnvironmentState(tEve),
        now: tEve,
        markManualOverride: false,
      });
      const tLeft = Date.parse(`${d}T15:00:00+08:00`);
      noteSeatPresence("empty", tLeft - 60_000, "camera_face");
      recordDeviceHabitEvent({
        deviceKey: "dev_desk_lamp",
        entityId: "light.desk_lamp",
        alias: "床头灯",
        domain: "light",
        action: "turn_off",
        env: getEnvironmentState(tLeft),
        now: tLeft,
        markManualOverride: false,
      });
      const tLate = Date.parse(`${d}T23:50:00+08:00`);
      noteSeatPresence("owner", tLate - 60_000, "camera_face");
      recordDeviceHabitEvent({
        deviceKey: "dev_desk_lamp",
        entityId: "light.desk_lamp",
        alias: "床头灯",
        domain: "light",
        action: "turn_off",
        env: getEnvironmentState(tLate),
        now: tLate,
        markManualOverride: false,
      });
      const tArr = Date.parse(`${d}T18:10:00+08:00`);
      noteCameraAmbientLuma(140, tArr);
      noteSeatPresence("empty", tArr - 60_000, "camera_face");
      noteHomePresence("away", "外出", tArr - 10 * 60_000);
      noteHomePresence("at_home", "家", tArr - 2 * 60_000);
      recordDeviceHabitEvent({
        deviceKey: "dev_desk_lamp",
        entityId: "light.desk_lamp",
        alias: "床头灯",
        domain: "light",
        action: "turn_on",
        params: { brightness_pct: 50 },
        env: getEnvironmentState(tArr),
        now: tArr,
        markManualOverride: false,
      });
    }

    const props = discoverHabitProposals(now);
    const keys = props.map((p) => `${p.patternKey}:${p.deviceKey}`);
    assert.equal(keys.includes("seated_dark:dev_desk_lamp"), false, "已有「在座天暗自动开灯」不得再抽取 seated_dark");
    assert.equal(keys.includes("evening_on:dev_desk_lamp"), false, "已有「在座天暗自动开灯」不得再抽取冗余 evening_on");
    assert.equal(keys.includes("left_seat_off:dev_desk_lamp"), false, "已有「离座五分钟关灯」不得再抽取 left_seat_off");
    assert.equal(keys.includes("late_night_off:dev_desk_lamp"), false, "已有上位「睡眠关灯」不得再抽取 late_night_off");
    assert.equal(keys.includes("arrived_home_on:dev_desk_lamp"), true, "未建自动到家规则（仅有纯口令）时应正常抽取 arrived_home_on");
    assert.equal(keys.includes("seated_dark:dev_strip"), true, "未建规则的另一台设备应正常抽取");
    const learned = lookupHabitParams("dev_desk_lamp", "light", { context: "seated_dark", now });
    assert.equal(learned?.params.brightness_pct, 25);
  } finally {
    _setSmartHabitsFileForTest(null);
    _setSmartScenesFileForTest(null);
    _resetEnvStateForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
