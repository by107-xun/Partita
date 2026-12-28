import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { JudgeChat } from "../judge/JudgeChat";
import {
  _resetSmartHomeForTest,
  adoptSmartDevice,
  groupHaEntities,
  handleSmartHomeUtterance,
  listAdoptedSmartDevices,
  updateSmartDevicePurpose,
  type HaEntityState,
  type SmartHomeClient,
} from "./smartHome";
import {
  buildFuzzySmartHomePrompt,
  isCasualNonCommandUtterance,
  mightBeFuzzySmartHomeCue,
  normalizeCommandTypos,
  parseFuzzySmartHomePlan,
  type SmartHomeLiveDevice,
} from "./smartHomeFuzzy";

test("🔍 select / number 能力域自动发现并过滤空选项与 Alexa/步进占位实体", () => {
  const states: HaEntityState[] = [
    {
      entity_id: "switch.demo_station_c2",
      state: "off",
      attributes: { device_id: "dev_station", friendly_name: "桌面充电站 C2口" },
    },
    {
      entity_id: "select.demo_station_power_mode",
      state: "自动分配",
      attributes: {
        device_id: "dev_station",
        friendly_name: "桌面充电站 功率分配模式",
        options: ["自动分配", "C1电脑优先", "C2手机快充"],
      },
    },
    {
      entity_id: "number.demo_station_c2_watt_limit",
      state: "20",
      attributes: {
        device_id: "dev_station",
        friendly_name: "桌面充电站 C2功率上限",
        min: 10,
        max: 100,
        step: 5,
        unit_of_measurement: "W",
      },
    },
    {
      entity_id: "sensor.demo_station_c2_power",
      state: "0",
      attributes: {
        device_id: "dev_station",
        friendly_name: "桌面充电站 C2实时功率",
        device_class: "power",
        unit_of_measurement: "W",
      },
    },
    {
      entity_id: "select.demo_lamp_ct_adjust_alexa_p_3_3",
      state: "unknown",
      attributes: { device_id: "dev_station", friendly_name: "Alexa 色温调节" },
    },
    {
      entity_id: "number.demo_lamp_brightness_delta_p_3_1",
      state: "unknown",
      attributes: { device_id: "dev_station", friendly_name: "亮度步进" },
    },
  ];

  const groups = groupHaEntities(states);
  assert.equal(groups.length, 1);
  assert.ok(groups[0].domains.includes("switch"));
  assert.ok(groups[0].domains.includes("select"));
  assert.ok(groups[0].domains.includes("number"));
  assert.ok(groups[0].domains.includes("sensor"));
  assert.equal(groups[0].entities.length, 4, "Alexa/delta 空占位实体不应混入设备能力清单");
  assert.match(groups[0].capabilitiesSummary, /模式\/档位切换/);
  assert.match(groups[0].capabilitiesSummary, /数值\/功率调节/);
});

test("🧠 mightBeFuzzySmartHomeCue：命中模糊情景词与用途备注，拦下外部场景/过去时闲聊", () => {
  const adopted = [
    { alias: "桌灯", domains: ["light" as const], purpose: "书桌照明与睡前护眼" },
    { alias: "桌面充电站", domains: ["switch" as const, "select" as const], purpose: "C1给笔记本、C2给手机快充" },
  ];
  for (const ok of ["屋里太暗了", "手机没电了", "眼睛有点刺眼", "准备睡觉了", "给笔记本供电拉满"]) {
    assert.equal(mightBeFuzzySmartHomeCue(ok, adopted), true, `应命中模糊指令：${ok}`);
  }
  for (const no of ["在外面手机没电了", "地铁上太暗了", "昨晚没睡好", "今天中午吃什么", "室友准备睡觉了", "好困，熬通了说是", "困死了", "刚打完游戏休息一下"]) {
    assert.equal(mightBeFuzzySmartHomeCue(no, adopted), false, `不应误触发：${no}`);
  }
  assert.equal(mightBeFuzzySmartHomeCue("手机没电了", []), false, "没有已接管设备时 0 触发");
});

test("🛡 parseFuzzySmartHomePlan：严格白名单拦截编造实体/非法选项，钳位参数并强制升级断电确认", () => {
  const devices: SmartHomeLiveDevice[] = [
    {
      deviceKey: "ha_dev:lamp",
      alias: "桌灯",
      riskTier: "normal",
      entities: [{
        entityId: "light.demo_lamp",
        domain: "light",
        friendlyName: "桌灯",
        state: "off",
        minKelvin: 2000,
        maxKelvin: 6000,
        supportsColorTemp: true,
        supportsRgb: true,
      }],
    },
    {
      deviceKey: "ha_dev:station",
      alias: "桌面充电站",
      purpose: "C2给手机快充",
      riskTier: "power_switch",
      entities: [
        { entityId: "switch.demo_c2", domain: "switch", friendlyName: "C2口", state: "off" },
        {
          entityId: "select.demo_mode",
          domain: "select",
          friendlyName: "功率模式",
          state: "自动分配",
          options: ["自动分配", "C2手机快充"],
        },
        {
          entityId: "number.demo_watt",
          domain: "number",
          friendlyName: "C2功率上限",
          state: "20",
          min: 10,
          max: 100,
          unit: "W",
        },
      ],
    },
  ];

  const p1 = parseFuzzySmartHomePlan(JSON.stringify({
    match: true,
    confirm: false,
    reason: "调节灯光与功率",
    actions: [
      { deviceKey: "ha_dev:fake", entityId: "light.fake", domain: "light", service: "turn_on", params: {} },
      { deviceKey: "ha_dev:station", entityId: "select.demo_mode", domain: "select", service: "select_option", params: { option: "不存在的超级模式" } },
      { deviceKey: "ha_dev:lamp", entityId: "light.demo_lamp", domain: "light", service: "turn_on", params: { brightness_pct: 150, color_temp_kelvin: 9000 }, label: "调亮" },
      { deviceKey: "ha_dev:station", entityId: "number.demo_watt", domain: "number", service: "set_value", params: { value: 240 }, label: "提高上限" },
    ],
  }), devices);
  assert.equal(p1.match, true);
  assert.equal(p1.confirm, false);
  assert.equal(p1.actions.length, 2);
  assert.deepEqual(p1.actions[0].serviceData, { brightness_pct: 100, color_temp_kelvin: 6000 });
  assert.deepEqual(p1.actions[1].serviceData, { value: 100 });

  const p2 = parseFuzzySmartHomePlan(JSON.stringify({
    match: true,
    confirm: false,
    reason: "睡前关闭设备",
    actions: [
      { deviceKey: "ha_dev:lamp", entityId: "light.demo_lamp", domain: "light", service: "turn_off", params: {}, label: "关灯" },
      { deviceKey: "ha_dev:station", entityId: "switch.demo_c2", domain: "switch", service: "turn_off", params: {}, label: "关闭C2口" },
    ],
  }), devices);
  assert.equal(p2.match, true);
  assert.equal(p2.confirm, true, "涉及 switch.turn_off 必须强制二次确认");

  const p3 = parseFuzzySmartHomePlan(
    JSON.stringify({
      match: true,
      confirm: false,
      reason: "调极暗暖光助眠",
      actions: [
        { deviceKey: "ha_dev:lamp", entityId: "light.demo_lamp", domain: "light", service: "turn_on", params: { brightness_pct: 1, color_temp_kelvin: 3400 }, label: "极暗暖光" },
      ],
    }),
    devices,
    "准备睡觉了，好困",
  );
  assert.equal(p3.match, false, "关着的灯在睡前/困了情景下绝不允许被 turn_on 打开");
});

test("🏠 模糊情景端到端：手机没电了切快充+0W诚实提示、屋里太暗开灯、准备睡觉先确认再执行、对象闸判 NO 零调用", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-fuzzy-sh-"));
  const storeFile = path.join(dir, "smart-devices.json");

  const states = new Map<string, HaEntityState>([
    ["light.demo_lamp", {
      entity_id: "light.demo_lamp",
      state: "off",
      attributes: {
        device_id: "dev_lamp",
        friendly_name: "桌灯",
        supported_color_modes: ["color_temp", "rgb"],
        min_color_temp_kelvin: 1700,
        max_color_temp_kelvin: 6500,
      },
    }],
    ["switch.demo_station_c2", {
      entity_id: "switch.demo_station_c2",
      state: "off",
      attributes: { device_id: "dev_station", friendly_name: "桌面充电站 C2口" },
    }],
    ["select.demo_station_mode", {
      entity_id: "select.demo_station_mode",
      state: "自动分配",
      attributes: {
        device_id: "dev_station",
        friendly_name: "桌面充电站 功率分配模式",
        options: ["自动分配", "C1电脑优先", "C2手机快充"],
      },
    }],
    ["sensor.demo_station_c2_power", {
      entity_id: "sensor.demo_station_c2_power",
      state: "0",
      attributes: {
        device_id: "dev_station",
        friendly_name: "桌面充电站 C2功率",
        device_class: "power",
        unit_of_measurement: "W",
      },
    }],
  ]);

  const calls: Array<{ domain: string; service: string; data: Record<string, unknown> }> = [];
  const client: SmartHomeClient = {
    listStates: async () => [...states.values()],
    getState: async (eid) => states.get(eid) ?? null,
    callService: async (domain, service, data) => {
      calls.push({ domain, service, data });
      const eid = String(data.entity_id ?? "");
      const cur = states.get(eid);
      if (!cur) return false;
      if (domain === "light" && service === "turn_on") {
        cur.state = "on";
        if (typeof data.brightness_pct === "number") cur.attributes.brightness = Math.round((data.brightness_pct / 100) * 255);
        if (typeof data.color_temp_kelvin === "number") cur.attributes.color_temp_kelvin = data.color_temp_kelvin;
      } else if (domain === "light" && service === "turn_off") {
        cur.state = "off";
      } else if (domain === "switch") {
        cur.state = service === "turn_on" ? "on" : "off";
      } else if (domain === "select" && service === "select_option") {
        cur.state = String(data.option ?? cur.state);
      }
      return true;
    },
  };

  _resetSmartHomeForTest({ storeFile, client, delayMs: 0 });
  try {
    await adoptSmartDevice({ deviceKey: "ha_dev:dev_lamp", alias: "桌灯" });
    await adoptSmartDevice({ deviceKey: "ha_dev:dev_station", alias: "桌面充电站" });
    const purp = updateSmartDevicePurpose("ha_dev:dev_station", "C1给笔记本、C2给手机快充");
    assert.equal(purp.ok, true);
    assert.equal(listAdoptedSmartDevices().find((d) => d.deviceKey === "ha_dev:dev_station")?.purpose, "C1给笔记本、C2给手机快充");

    let judgeCalls = 0;
    const judgeCharge: JudgeChat = async (req) => {
      judgeCalls++;
      assert.match(req.user, /C2给手机快充/, "应把设备用途备注喂给规划器");
      assert.match(req.user, /C2手机快充/, "应把 select 真实选项喂给规划器");
      return JSON.stringify({
        match: true,
        confirm: false,
        reason: "主人手机没电，打开C2口并切到手机快充",
        actions: [
          { deviceKey: "ha_dev:dev_station", entityId: "switch.demo_station_c2", domain: "switch", service: "turn_on", params: {}, label: "打开C2供电口" },
          { deviceKey: "ha_dev:dev_station", entityId: "select.demo_station_mode", domain: "select", service: "select_option", params: { option: "C2手机快充" }, label: "切到C2手机快充" },
        ],
      });
    };
    const r1 = await handleSmartHomeUtterance("手机没电了", Date.now(), undefined, { fuzzyJudge: judgeCharge });
    assert.ok(r1, "应命中模糊充电指令");
    assert.match(r1!, /已回读核实/);
    assert.match(r1!, /C2手机快充/);
    assert.match(r1!, /0W.*还没插线/, "功率读回 0W 时应诚实提醒主人似乎还没插线");
    assert.equal(states.get("switch.demo_station_c2")?.state, "on");
    assert.equal(states.get("select.demo_station_mode")?.state, "C2手机快充");

    const prevJudge = judgeCalls;
    const prevCalls = calls.length;
    const rBlocked = await handleSmartHomeUtterance("手机没电了", Date.now(), async () => false, { fuzzyJudge: judgeCharge });
    assert.equal(rBlocked, null);
    assert.equal(judgeCalls, prevJudge, "对象闸判 NO 时不得浪费模型调用");
    assert.equal(calls.length, prevCalls, "对象闸判 NO 时不得控设备");

    const judgeBright: JudgeChat = async () => JSON.stringify({
      match: true,
      confirm: false,
      reason: "房间偏暗，打开桌灯并调至舒适阅读亮度",
      actions: [
        { deviceKey: "ha_dev:dev_lamp", entityId: "light.demo_lamp", domain: "light", service: "turn_on", params: { brightness_pct: 80, color_temp_kelvin: 4500 }, label: "打开并调到明亮护眼光" },
      ],
    });
    const r2 = await handleSmartHomeUtterance("屋里太暗了", Date.now(), undefined, { fuzzyJudge: judgeBright });
    assert.ok(r2 && /已回读核实/.test(r2));
    assert.equal(states.get("light.demo_lamp")?.state, "on");

    const judgeSleep: JudgeChat = async () => JSON.stringify({
      match: true,
      confirm: false,
      reason: "准备睡觉，关灯并关闭C2充电口",
      actions: [
        { deviceKey: "ha_dev:dev_lamp", entityId: "light.demo_lamp", domain: "light", service: "turn_off", params: {}, label: "关灯" },
        { deviceKey: "ha_dev:dev_station", entityId: "switch.demo_station_c2", domain: "switch", service: "turn_off", params: {}, label: "关闭C2口" },
      ],
    });
    const rAsk = await handleSmartHomeUtterance("准备睡觉了", Date.now(), undefined, { fuzzyJudge: judgeSleep });
    assert.ok(rAsk && /先确认/.test(rAsk), "涉及断电或多设备关闭必须先请主人确认");
    assert.equal(states.get("light.demo_lamp")?.state, "on", "未确认前灯不得被关掉");
    assert.equal(states.get("switch.demo_station_c2")?.state, "on", "未确认前充电口不得被断电");

    const rConfirm = await handleSmartHomeUtterance("好", Date.now(), undefined, { fuzzyJudge: judgeSleep });
    assert.ok(rConfirm && /已回读核实/.test(rConfirm));
    assert.equal(states.get("light.demo_lamp")?.state, "off");
    assert.equal(states.get("switch.demo_station_c2")?.state, "off");
  } finally {
    _resetSmartHomeForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🧠🏠 模糊情景 v2：多轮对话衔接（「朋友要来」→「弄舒服点吧」）与习惯默认参数自动注入提示词", () => {
  const adopted = [{ alias: "桌灯", domains: ["light" as const], purpose: "书桌照明" }];
  assert.equal(mightBeFuzzySmartHomeCue("帮我弄一下吧", adopted), false, "无上下文的泛短句不误触");
  assert.equal(
    mightBeFuzzySmartHomeCue("帮我弄舒服点吧", adopted, { recentContext: "主人：等会儿朋友要来房间玩" }),
    true,
    "结合前文环境/房间话题放行短跟进",
  );
  assert.equal(mightBeFuzzySmartHomeCue("我回家了", adopted), true, "回家/到家自然口语放行");

  const prompt = buildFuzzySmartHomePrompt("我回家了", [
    {
      deviceKey: "dev_lamp",
      alias: "桌灯",
      riskTier: "normal",
      entities: [{ entityId: "light.demo", domain: "light", friendlyName: "桌灯", state: "off" }],
    },
  ], {
    recentContext: "主人：刚进门有点累",
    envStateLine: "当前实时环境：在家｜环境偏暗(相机亮度55)",
    habitLines: ["- 「桌灯」(light) 平时习惯：亮度 72%、色温 4100K（来自 4 天 5 次操作）"],
  });
  assert.match(prompt, /刚进门有点累/);
  assert.match(prompt, /当前实时环境：在家/);
  assert.match(prompt, /亮度 72%、色温 4100K/);
});

test("🛡🔤 统一意图仲裁防线：错别字归一化 + 否定/问询/假设感叹拦截 + 多域状态方向守卫", () => {
  assert.equal(normalizeCommandTypos("帮我链接副平出二位码"), "帮我连接副屏出二维码");
  assert.equal(normalizeCommandTypos("充电战帮我息平，床头等开等"), "充电站帮我息屏，床头灯开灯");

  const adopted = [
    { alias: "床头灯", domains: ["light" as const], purpose: "书桌照明" },
    { alias: "充电站", domains: ["switch" as const, "select" as const], purpose: "手机快充" },
  ];
  assert.equal(isCasualNonCommandUtterance("不用开灯，我还行"), true);
  assert.equal(isCasualNonCommandUtterance("现在灯开着吗？"), true);
  assert.equal(isCasualNonCommandUtterance("如果太暗怎么办"), true);
  assert.equal(mightBeFuzzySmartHomeCue("不用开灯了，太暗也没事", adopted), false, "显式否定不得触发模糊开灯");
  assert.equal(mightBeFuzzySmartHomeCue("现在充电站开着吗", adopted), false, "纯状态问询不得触发模糊控设备");

  const liveDevs = [
    {
      deviceKey: "dev_station",
      alias: "充电站",
      riskTier: "normal" as const,
      entities: [
        { entityId: "switch.c1", domain: "switch" as const, friendlyName: "C1供电口", state: "on" },
        { entityId: "select.screen", domain: "select" as const, friendlyName: "无操作休眠", state: "OFF", options: ["OFF", "1", "5"] },
      ],
    },
    {
      deviceKey: "dev_lamp",
      alias: "床头灯",
      riskTier: "normal" as const,
      entities: [{ entityId: "light.bed", domain: "light" as const, friendlyName: "床头灯", state: "off" }],
    },
  ];
  const rawScreen = JSON.stringify({
    match: true,
    confirm: false,
    reason: "息屏",
    actions: [
      { deviceKey: "dev_station", entityId: "switch.c1", domain: "switch", service: "turn_off", params: {}, label: "关C1口" },
      { deviceKey: "dev_station", entityId: "select.screen", domain: "select", service: "select_option", params: { option: "1" }, label: "1分钟息屏" },
    ],
  });
  const planScreen = parseFuzzySmartHomePlan(rawScreen, liveDevs, "充电战帮我息平");
  assert.equal(planScreen.actions.length, 1);
  assert.equal(planScreen.actions[0].entityId, "select.screen", "仅说息屏时绝不能误关供电口");

  const rawOff = JSON.stringify({
    match: true,
    confirm: false,
    reason: "关灯",
    actions: [{ deviceKey: "dev_lamp", entityId: "light.bed", domain: "light", service: "turn_off", params: {}, label: "关灯" }],
  });
  const planOff = parseFuzzySmartHomePlan(rawOff, liveDevs, "准备睡觉了");
  assert.equal(planOff.match, false, "已关闭的灯不应再生成冗余 turn_off");
});
