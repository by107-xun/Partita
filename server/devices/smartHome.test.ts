import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { ChildProcess } from "node:child_process";
import {
  _resetSmartHomeForTest,
  _setSmartHomeHubInstallerForTest,
  _setSmartHomeHubSupervisorForTest,
  actSmartDeviceStructured,
  adoptSmartDevice,
  discoverSmartDevices,
  ensureLocalHomeAssistantRunning,
  getLocalHubInstallState,
  getSmartHomeHubRuntime,
  groupHaEntities,
  handleSmartHomeUtterance,
  listAdoptedSmartDevices,
  removeAdoptedSmartDevice,
  renameAdoptedSmartDevice,
  startLocalHubInstall,
  stopSmartHomeHub,
  type HaEntityState,
  type SmartHomeClient,
} from "./smartHome";
import { _resetDeviceManifestsForTest, listDeviceManifests } from "./manifest";
import { setPrivacy } from "../privacy";

function makeFakeHa(initial: HaEntityState[]): { states: Map<string, HaEntityState>; calls: Array<{ domain: string; service: string; data: Record<string, unknown> }>; client: SmartHomeClient } {
  const states = new Map<string, HaEntityState>(initial.map((s) => [s.entity_id, structuredClone(s)]));
  const calls: Array<{ domain: string; service: string; data: Record<string, unknown> }> = [];
  const client: SmartHomeClient = {
    listStates: async () => [...states.values()].map((s) => structuredClone(s)),
    getState: async (id) => {
      const s = states.get(id);
      return s ? structuredClone(s) : null;
    },
    callService: async (domain, service, data) => {
      calls.push({ domain, service, data });
      const eid = String(data.entity_id || "");
      const cur = states.get(eid);
      if (!cur || cur.state === "unavailable") return false;
      if (service === "turn_off") {
        cur.state = "off";
      } else if (service === "turn_on") {
        cur.state = "on";
        if (typeof data.brightness_pct === "number") {
          cur.attributes.brightness = Math.round((data.brightness_pct / 100) * 255);
        }
        if (typeof data.color_temp_kelvin === "number") {
          cur.attributes.color_temp_kelvin = data.color_temp_kelvin;
        }
        if (Array.isArray(data.rgb_color)) {
          cur.attributes.rgb_color = data.rgb_color;
        }
      }
      return true;
    },
  };
  return { states, calls, client };
}

test("🏠 智能家居通用底座：跨设备自主发现 → 人工闸门接管 → 多轮控灯回读 → 离线如实报错 → 插座断电先问再执行", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-smarthome-"));
  const storeFile = path.join(dir, "smart-devices.json");
  setPrivacy(false);
  _resetDeviceManifestsForTest(path.join(dir, "device-manifests.json"));

  const fake = makeFakeHa([
    {
      entity_id: "light.bedroom_lamp",
      state: "off",
      attributes: {
        friendly_name: "卧室柔和灯",
        supported_color_modes: ["color_temp", "rgb"],
        min_color_temp_kelvin: 1700,
        max_color_temp_kelvin: 6500,
        brightness: 153,
        color_temp_kelvin: 4000,
      },
    },
    {
      entity_id: "switch.desk_station_port1",
      state: "on",
      attributes: { friendly_name: "桌面电源站 接口1", device_id: "dev_station_01" },
    },
    {
      entity_id: "sensor.desk_station_power",
      state: "64.5",
      attributes: {
        friendly_name: "桌面电源站 总功率",
        device_id: "dev_station_01",
        device_class: "power",
        unit_of_measurement: "W",
      },
    },
    {
      entity_id: "sun.sun",
      state: "above_horizon",
      attributes: { friendly_name: "Sun" },
    },
    {
      entity_id: "sensor.sun_next_dawn",
      state: "2026-12-11T05:26:48+00:00",
      attributes: { friendly_name: "Sun Next dawn" },
    },
    {
      entity_id: "sensor.backup_backup_manager_state",
      state: "idle",
      attributes: { friendly_name: "Backup Backup Manager state" },
    },
  ]);

  _resetSmartHomeForTest({ storeFile, client: fake.client, delayMs: 0 });

  try {
    const groups = groupHaEntities(await fake.client.listStates());
    assert.equal(groups.length, 2);
    const stationGroup = groups.find((g) => g.deviceKey === "ha_dev:dev_station_01");
    assert.ok(stationGroup);
    assert.match(stationGroup.capabilitiesSummary, /通断开关/);
    assert.match(stationGroup.capabilitiesSummary, /实时功率监测/);

    const scanReply = await handleSmartHomeUtterance("看看有没有新设备");
    assert.ok(scanReply);
    assert.match(scanReply, /发现新设备（人工闸门）/);
    assert.equal(listAdoptedSmartDevices().length, 0);

    const adoptReply = await handleSmartHomeUtterance("好，叫床头灯吧");
    assert.ok(adoptReply);
    assert.match(adoptReply, /已接管「床头灯」/);
    assert.equal(listAdoptedSmartDevices().length, 1);
    assert.ok(listDeviceManifests().some((m) => m.name === "床头灯"));

    const rOn = await handleSmartHomeUtterance("把床头灯打开");
    assert.ok(rOn);
    assert.match(rOn, /已回读核实/);
    assert.equal(fake.states.get("light.bedroom_lamp")?.state, "on");

    const rDim = await handleSmartHomeUtterance("再暗一点");
    assert.ok(rDim);
    assert.match(rDim, /已回读核实/);
    assert.match(rDim, /40%/);

    const rWarm = await handleSmartHomeUtterance("调暖一点");
    assert.ok(rWarm);
    assert.match(rWarm, /已回读核实/);
    assert.match(rWarm, /3300K/);

    const rOff = await handleSmartHomeUtterance("把床头灯关掉");
    assert.ok(rOff);
    assert.match(rOff, /已回读核实/);
    assert.doesNotMatch(rOff, /实际读回状态|请简短自然地告诉用户真实读回结果/);
    assert.match(rOff, /严禁说出「读回来\/回读/);
    assert.equal(fake.states.get("light.bedroom_lamp")?.state, "off");

    fake.states.get("light.bedroom_lamp")!.state = "unavailable";
    const rOffline = await handleSmartHomeUtterance("把床头灯关掉");
    assert.ok(rOffline);
    assert.match(rOffline, /执行未成功/);
    assert.match(rOffline, /离线/);

    const disc2 = await discoverSmartDevices();
    assert.equal(disc2.newDevices.length, 1);
    const adoptedStation = await adoptSmartDevice({ deviceKey: "ha_dev:dev_station_01", alias: "桌充" });
    assert.equal(adoptedStation.ok, true);

    const rWatt = await handleSmartHomeUtterance("现在桌充输出多少瓦？");
    assert.ok(rWatt);
    assert.match(rWatt, /64\.5 W/);

    const rAskOff = await handleSmartHomeUtterance("把桌充断电");
    assert.ok(rAskOff);
    assert.match(rAskOff, /高危断电先确认/);
    assert.equal(fake.states.get("switch.desk_station_port1")?.state, "on", "未确认前绝不可断电");

    const rConfirmOff = await handleSmartHomeUtterance("确认");
    assert.ok(rConfirmOff);
    assert.match(rConfirmOff, /已回读核实/);
    assert.equal(fake.states.get("switch.desk_station_port1")?.state, "off");

    fake.states.get("light.bedroom_lamp")!.state = "on";
    const actRes = await actSmartDeviceStructured({
      deviceKey: "ha:bedroom_lamp",
      action: "set_brightness",
      brightnessPct: 75,
    });
    assert.equal(actRes.ok, true);
    assert.match(actRes.reply, /75%/);
    assert.doesNotMatch(actRes.reply, /主人|【智能家居|请简短自然地告诉|直接用一句简短自然的口语|严禁说出/);

    const renRes = renameAdoptedSmartDevice("ha:bedroom_lamp", "桌灯");
    assert.equal(renRes.ok, true);
    assert.equal(listAdoptedSmartDevices().find((d) => d.deviceKey === "ha:bedroom_lamp")?.alias, "桌灯");

    const remRes = removeAdoptedSmartDevice("ha:bedroom_lamp");
    assert.equal(remRes.ok, true);
    assert.equal(listAdoptedSmartDevices().length, 1);
  } finally {
    _resetSmartHomeForTest();
    _resetDeviceManifestsForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🔗 HA 设备注册表精确合并：同一物理灯具下的 light 与饱和度 sensor 合并为 1 台设备并使用原生设备名", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-smarthome-reg-"));
  const storeFile = path.join(dir, "smart-devices.json");
  setPrivacy(false);
  _resetDeviceManifestsForTest(path.join(dir, "device-manifests.json"));

  const fake = makeFakeHa([
    {
      entity_id: "light.demo_cn_1001_lamp_s_2_light",
      state: "off",
      attributes: { friendly_name: "桌灯  灯", supported_color_modes: ["color_temp", "rgb"] },
    },
    {
      entity_id: "sensor.demo_cn_1001_lamp_saturability_p_2_6",
      state: "45",
      attributes: { friendly_name: "桌灯  灯 饱和度", unit_of_measurement: "%" },
    },
  ]);
  fake.client.listRegistry = async () => ({
    entityToDevice: {
      "light.demo_cn_1001_lamp_s_2_light": "dev_lamp_xyz",
      "sensor.demo_cn_1001_lamp_saturability_p_2_6": "dev_lamp_xyz",
    },
    devices: {
      dev_lamp_xyz: { name: "桌灯", manufacturer: "DemoBrand", model: "demo.lamp2" },
    },
  });
  _resetSmartHomeForTest({ storeFile, client: fake.client, delayMs: 0 });

  try {
    const disc = await discoverSmartDevices();
    assert.equal(disc.ok, true);
    assert.equal(disc.newDevices.length, 1, "同一物理设备下的 light 与 sensor 必须合并成 1 台设备");
    assert.equal(disc.newDevices[0].deviceKey, "ha_dev:dev_lamp_xyz");
    assert.equal(disc.newDevices[0].suggestedName, "桌灯");
    assert.equal(disc.newDevices[0].entities.length, 2);
  } finally {
    _resetSmartHomeForTest();
    _resetDeviceManifestsForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🏠 本机智能家居中枢自动托管：已运行不重复拉起、未安装静默跳过、未运行自动拉起并在退出时回收", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-smarthome-sup-"));
  const storeFile = path.join(dir, "smart-devices.json");
  _resetSmartHomeForTest({ storeFile, delayMs: 0 });
  try {
    let spawns = 0;
    _setSmartHomeHubSupervisorForTest({
      probe: async () => true,
      hasWslHa: async () => true,
      spawnHub: () => { spawns++; return null; },
      waitStepMs: 5,
    });
    const rAlready = await ensureLocalHomeAssistantRunning({ waitReadyMs: 50 });
    assert.deepEqual(rAlready, { ok: true, state: "running" });
    assert.equal(spawns, 0);
    assert.equal(getSmartHomeHubRuntime().managed, false);

    _setSmartHomeHubSupervisorForTest({
      probe: async () => false,
      hasWslHa: async () => false,
      spawnHub: () => { spawns++; return null; },
      waitStepMs: 5,
    });
    const rMissing = await ensureLocalHomeAssistantRunning({ waitReadyMs: 50 });
    assert.deepEqual(rMissing, { ok: false, state: "not_installed" });
    assert.equal(spawns, 0);

    let probeCount = 0;
    let killed = false;
    const ee = new EventEmitter();
    const fakeChild = Object.assign(ee, {
      killed: false,
      exitCode: null as number | null,
      kill() {
        this.killed = true;
        killed = true;
        this.exitCode = 0;
        ee.emit("exit", 0, "SIGTERM");
        return true;
      },
    }) as unknown as ChildProcess;

    _setSmartHomeHubSupervisorForTest({
      probe: async () => {
        probeCount++;
        return probeCount >= 3;
      },
      hasWslHa: async () => true,
      spawnHub: () => { spawns++; return fakeChild; },
      waitStepMs: 5,
    });
    const rStarted = await ensureLocalHomeAssistantRunning({ waitReadyMs: 200 });
    assert.deepEqual(rStarted, { ok: true, state: "running" });
    assert.equal(spawns, 1);
    assert.deepEqual(getSmartHomeHubRuntime(), { managed: true, runtimeState: "running" });

    stopSmartHomeHub();
    assert.equal(killed, true);
    assert.deepEqual(getSmartHomeHubRuntime(), { managed: false, runtimeState: "stopped" });
  } finally {
    _resetSmartHomeForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🧩 一键安装状态机：无 WSL2 首次安装后提示重启；有 WSL2 时全自动装 HA + 集成 + 启动 + 无头初始化", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-smarthome-inst-"));
  const storeFile = path.join(dir, "smart-devices.json");
  _resetSmartHomeForTest({ storeFile, delayMs: 0 });
  try {
    _setSmartHomeHubInstallerForTest({
      detectEnv: async () => ({
        supported: true,
        wslAvailable: false,
        wslDistro: "",
        haInstalled: false,
        haRunning: false,
        xiaomiComponentInstalled: false,
      }),
      installWsl: async (log) => { log("wsl installed"); return { ok: true }; },
    });
    startLocalHubInstall();
    for (let i = 0; i < 30 && getLocalHubInstallState().running; i++) await new Promise((r) => setTimeout(r, 10));
    const stReboot = getLocalHubInstallState();
    assert.equal(stReboot.stage, "needs_reboot");
    assert.equal(stReboot.needsReboot, true);

    const steps: string[] = [];
    _setSmartHomeHubInstallerForTest({
      detectEnv: async () => ({
        supported: true,
        wslAvailable: true,
        wslDistro: "Ubuntu-24.04",
        haInstalled: false,
        haRunning: false,
        xiaomiComponentInstalled: false,
      }),
      installHaInWsl: async (distro, opts, log) => {
        steps.push(`ha:${distro}:${opts.installHa}:${opts.installXiaomi}`);
        log("installed ha + xiaomi");
        return { ok: true };
      },
      startHub: async () => { steps.push("start"); return { ok: true, state: "running" }; },
      bootstrapHub: async () => { steps.push("boot"); return { ok: true, message: "ok" }; },
    });
    startLocalHubInstall();
    for (let i = 0; i < 30 && getLocalHubInstallState().running; i++) await new Promise((r) => setTimeout(r, 10));
    const stDone = getLocalHubInstallState();
    assert.equal(stDone.stage, "done");
    assert.equal(stDone.percent, 100);
    assert.deepEqual(steps, ["ha:Ubuntu-24.04:true:true", "start", "boot"]);
  } finally {
    _resetSmartHomeForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🚧 一直听对象闸护航：对象闸判 NO 时绝不触发智能家居扫描/控灯，普通闲聊也不阻塞等闸", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-smarthome-gate-"));
  const storeFile = path.join(dir, "smart-devices.json");
  _resetSmartHomeForTest({ storeFile, delayMs: 0 });
  try {
    let gateCalls = 0;
    const deny = async () => { gateCalls++; return false; };
    assert.equal(await handleSmartHomeUtterance("今天午饭吃什么", Date.now(), deny), null);
    assert.equal(gateCalls, 0, "非智能家居语句不应阻塞等待对象闸");
    assert.equal(await handleSmartHomeUtterance("扫描一下新设备", Date.now(), deny), null);
    assert.equal(gateCalls, 1, "命中智能家居意图时必须先查对象闸，判 NO 即拦");
  } finally {
    _resetSmartHomeForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🔌 口语接入新设备意图 + 米家云端设备列表自动 Options Flow 同步（2026-12-11）", async () => {
  const http = await import("node:http");
  const { syncXiaomiHomeDevices } = await import("./smartHome");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-smarthome-sync-"));
  const storeFile = path.join(dir, "smart-devices.json");

  const fakeStates: HaEntityState[] = [
    {
      entity_id: "switch.demo_charger_c1",
      state: "on",
      attributes: { friendly_name: "桌面充电站 C1口开关", device_id: "dev_charger_1", _ha_device_name: "桌面充电站" },
    },
  ];
  _resetSmartHomeForTest({
    storeFile,
    delayMs: 0,
    client: {
      async listStates() { return fakeStates; },
      async getState(id) { return fakeStates.find((s) => s.entity_id === id) ?? null; },
      async callService() { return true; },
    },
  });
  try {
    const reply = await handleSmartHomeUtterance("帮我接入一下桌面充电站吧", Date.now());
    assert.ok(reply && reply.includes("桌面充电站"), "口语「帮我接入一下XX充电站」应触发新设备发现");
    assert.match(reply, /要接进来归我管吗/);
    const adoptReply = await handleSmartHomeUtterance("好啊，叫充电站就行了", Date.now());
    assert.ok(adoptReply && adoptReply.includes("已接管「充电站」"), "带尾部语气词的接管命名（好啊，叫充电站就行了）必须剥掉「就行了」");
    assert.ok(!adoptReply.includes("充电站就行了"), "设备名绝不能残留「就行了」");
  } finally {
    _resetSmartHomeForTest();
  }

  const seenSteps: string[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const bodyStr = Buffer.concat(chunks).toString("utf8");
      const body = bodyStr ? JSON.parse(bodyStr) as Record<string, unknown> : {};
      res.setHeader("Content-Type", "application/json");
      if (req.method === "GET" && req.url === "/api/config/config_entries/entry") {
        res.end(JSON.stringify([{ entry_id: "entry_mi_1", domain: "xiaomi_home", state: "loaded" }]));
        return;
      }
      if (req.method === "POST" && req.url === "/api/config/config_entries/options/flow") {
        seenSteps.push(`init:${String(body.handler)}`);
        res.end(JSON.stringify({
          flow_id: "flow_1",
          type: "form",
          step_id: "config_options",
          data_schema: [
            { name: "integration_language", type: "select", default: "zh-Hans", options: [["zh-Hans", "简体中文"]] },
            { name: "update_devices", type: "boolean", default: false },
          ],
        }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/config/config_entries/options/flow/flow_1") {
        if ("update_devices" in body) {
          assert.equal(body.update_devices, true, "必须自动勾选 update_devices 拉取米家云端最新设备");
          seenSteps.push("config_options");
          res.end(JSON.stringify({
            flow_id: "flow_1",
            type: "form",
            step_id: "homes_select",
            data_schema: [
              { name: "home_infos", type: "multi_select", options: { h1: "我的家 [2 设备]", h2: "办公室 [1 设备]" } },
              { name: "devices_filter", type: "boolean", default: false },
              { name: "ctrl_mode", type: "select", default: "auto", options: [["auto", "auto"]] },
            ],
          }));
          return;
        }
        if ("home_infos" in body) {
          assert.deepEqual(body.home_infos, ["h1", "h2"], "必须全选全部家庭防止遗漏新设备");
          seenSteps.push("homes_select");
          res.end(JSON.stringify({
            flow_id: "flow_1",
            type: "form",
            step_id: "config_confirm",
            description_placeholders: { devices_add: 1, devices_remove: 0 },
            data_schema: [{ name: "confirm", type: "boolean", default: false }],
          }));
          return;
        }
        if ("confirm" in body) {
          assert.equal(body.confirm, true);
          seenSteps.push("config_confirm");
          res.end(JSON.stringify({ flow_id: "flow_1", type: "create_entry" }));
          return;
        }
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not_found" }));
    });
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  try {
    const r = await syncXiaomiHomeDevices(`http://127.0.0.1:${port}`, "fake-tok", { force: true });
    assert.equal(r.ok, true);
    assert.equal(r.added, 1);
    assert.equal(r.changed, true);
    assert.deepEqual(seenSteps, ["init:entry_mi_1", "config_options", "homes_select", "config_confirm"]);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("⚡ 0ms 智能灯色温与亮度回退直控：覆盖「灯的色温调白一些」及复合句「白一些不是亮一些，亮度调回去，色温白一些」", async () => {
  const { isDeterministicSmartHomeFastCommand } = await import("./smartHome");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-smarthome-fastlight-"));
  const storeFile = path.join(dir, "smart-devices.json");
  let curBrightness = 54;
  let curK = 3600;
  const serviceCalls: Array<{ service: string; data: Record<string, unknown> }> = [];
  const makeState = (): HaEntityState => ({
    entity_id: "light.demo_bedside",
    state: "on",
    attributes: {
      friendly_name: "床头灯",
      brightness: curBrightness,
      color_temp_kelvin: curK,
      min_color_temp_kelvin: 2000,
      max_color_temp_kelvin: 6500,
    },
  });
  _resetSmartHomeForTest({
    storeFile,
    delayMs: 0,
    client: {
      async listStates() { return [makeState()]; },
      async getState(id) { return id === "light.demo_bedside" ? makeState() : null; },
      async callService(_d, service, data) {
        serviceCalls.push({ service, data: { ...data } });
        if (typeof data.brightness_pct === "number") curBrightness = Math.round((data.brightness_pct / 100) * 255);
        if (typeof data.color_temp_kelvin === "number") curK = data.color_temp_kelvin;
        return true;
      },
    },
  });
  try {
    await handleSmartHomeUtterance("看看有没有新设备", Date.now());
    await handleSmartHomeUtterance("好，叫床头灯吧", Date.now());

    assert.equal(isDeterministicSmartHomeFastCommand("灯的色温调白一些"), true);
    const r1 = await handleSmartHomeUtterance("灯的色温调白一些", Date.now());
    assert.ok(r1 && r1.includes("4300K"), `期望 0ms 调冷白到 4300K，实际：${r1}`);
    assert.equal(serviceCalls.length, 1);
    assert.equal(serviceCalls[0].data.brightness_pct, undefined);
    assert.equal(serviceCalls[0].data.color_temp_kelvin, 4300);

    await handleSmartHomeUtterance("亮度调到60%", Date.now());
    assert.equal(isDeterministicSmartHomeFastCommand("白一些不是亮一些，亮度调回去，色温白一些"), true);
    const r2 = await handleSmartHomeUtterance("白一些不是亮一些，亮度调回去，色温白一些", Date.now());
    assert.ok(r2 && r2.includes("21%") && r2.includes("5000K"), `应 0ms 一步复原亮度并调白色温，实际：${r2}`);
    const lastCall = serviceCalls[serviceCalls.length - 1];
    assert.equal(lastCall.data.brightness_pct, 21);
    assert.equal(lastCall.data.color_temp_kelvin, 5000);

    // 2026-12-31 回归：刚控过床头灯后，说「开一下那个第一个直播间」或「把网易云关掉」绝不能借 multi-turn 截胡床头灯
    const beforeHijackCalls = serviceCalls.length;
    assert.equal(isDeterministicSmartHomeFastCommand("开一下那个第一个直播间。"), false);
    assert.equal(isDeterministicSmartHomeFastCommand("把把网易云的那个界面关掉。"), false);
    assert.equal(await handleSmartHomeUtterance("开一下那个第一个直播间。", Date.now()), null);
    assert.equal(serviceCalls.length, beforeHijackCalls, "非家居对象指令绝不能触发床头灯开关");
    // 真正的无指代多轮续控仍应照常放行
    assert.equal(isDeterministicSmartHomeFastCommand("把它关掉"), true);
    assert.equal(isDeterministicSmartHomeFastCommand("开一下"), true);
    assert.equal(isDeterministicSmartHomeFastCommand("再暗一点"), true);
  } finally {
    _resetSmartHomeForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🛡 2026-12-31 回归：后台自动场景（fromAutoScene）执行后不得污染用户对话的 multi-turn 上下文", async () => {
  const { isDeterministicSmartHomeFastCommand } = await import("./smartHome");
  const { runConfirmedControl } = await import("./smartHome/runtimeWatcher");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-smarthome-autoscene-"));
  const storeFile = path.join(dir, "smart-devices.json");
  const makeState = (): HaEntityState => ({
    entity_id: "light.auto_lamp",
    state: "on",
    attributes: { friendly_name: "床头灯", brightness: 120, color_temp_kelvin: 4000 },
  });
  _resetSmartHomeForTest({
    storeFile,
    delayMs: 0,
    client: {
      async listStates() { return [makeState()]; },
      async getState(id) { return id === "light.auto_lamp" ? makeState() : null; },
      async callService() { return true; },
    },
  });
  try {
    await handleSmartHomeUtterance("看看有没有新设备", Date.now());
    await handleSmartHomeUtterance("好，叫床头灯吧", Date.now());
    await runConfirmedControl(
      {
        deviceKey: "ha:auto_lamp",
        alias: "床头灯",
        entityId: "light.auto_lamp",
        domain: "light",
        service: "turn_on",
        serviceData: {},
        actionLabel: "打开",
        expectedDesc: "开启",
        askedAt: Date.now(),
      },
      Date.now(),
      { fromAutoScene: true, recordHabit: false },
    );
    assert.equal(isDeterministicSmartHomeFastCommand("开一下"), false, "自动场景静默开灯不应让后续无主语「开一下」误判成多轮控灯");
    assert.equal(isDeterministicSmartHomeFastCommand("开一下那个第一个直播间。"), false);
  } finally {
    _resetSmartHomeForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
