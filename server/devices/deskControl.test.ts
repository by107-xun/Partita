import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { deskPointerSignal } from "./deskPointer";
import {
  DESK_DEVICE_KEY,
  DESK_MODE_ENTITY_ID,
  normalizeDeskMode,
  parseDeskDirectUtterance,
} from "./deskControl";
import { _resetEnvStateForTest, getEnvironmentState, noteConsoleOpen, noteSeatPresence } from "./envState";
import {
  _setSmartScenesFileForTest,
  evaluateAutoScenes,
  looksLikeCreateSceneIntent,
  parseCompiledScenes,
  upsertSmartSceneSmart,
} from "./smartScenes";
import type { SmartHomeLiveDevice } from "./smartHomeFuzzy";

test("🖥️ 桌面副屏 0ms 口令解析：覆盖熄屏/暗屏/亮屏/收起面板/断开副屏/主题/置顶提醒，且绝不误拦自动场景句", () => {
  assert.deepEqual(parseDeskDirectUtterance("把副屏熄屏"), { mode: "blackout" });
  assert.deepEqual(parseDeskDirectUtterance("帮我把桌面副屏关掉"), { mode: "blackout" });
  assert.deepEqual(parseDeskDirectUtterance("副屏切暗屏"), { mode: "dim" });
  assert.deepEqual(parseDeskDirectUtterance("副屏调成时钟屏保"), { mode: "dim" });
  assert.deepEqual(parseDeskDirectUtterance("把副屏打开"), { mode: "normal" });
  assert.deepEqual(parseDeskDirectUtterance("唤醒副屏"), { mode: "normal" });
  assert.deepEqual(parseDeskDirectUtterance("把副屏腾出来我拖个窗口"), { mode: "hide_panel" });
  assert.deepEqual(parseDeskDirectUtterance("收起副屏面板"), { mode: "hide_panel" });
  assert.deepEqual(parseDeskDirectUtterance("彻底关掉副屏，别让鼠标滑过去"), { mode: "display_off" });
  assert.deepEqual(parseDeskDirectUtterance("副屏切白天模式"), { theme: "day" });
  assert.deepEqual(parseDeskDirectUtterance("副屏换暗夜主题"), { theme: "dark" });
  assert.deepEqual(parseDeskDirectUtterance("在副屏上提醒我十点交项目管理PPT"), { notice: "十点交项目管理PPT" });
  assert.deepEqual(parseDeskDirectUtterance("把副屏提醒清掉"), { notice: null });
  assert.deepEqual(parseDeskDirectUtterance("副屏现在什么状态"), { queryOnly: true });
  assert.deepEqual(parseDeskDirectUtterance("副屏换成正在播放"), { heroWidget: "now_playing" });
  assert.deepEqual(parseDeskDirectUtterance("副屏主卡换成番茄钟"), { heroWidget: "pomodoro" });
  assert.deepEqual(parseDeskDirectUtterance("副屏换成暖心生活卡"), { heroWidget: "life" });
  assert.deepEqual(parseDeskDirectUtterance("副屏暗屏换成微光短句"), { ambientWidget: "whisper" });
  assert.deepEqual(parseDeskDirectUtterance("副屏暗屏换成倒计时"), { ambientWidget: "countdown" });

  assert.equal(parseDeskDirectUtterance("以后离座五分钟把副屏熄屏，回来再打开"), null);
  assert.equal(parseDeskDirectUtterance("睡着了把床头灯和副屏都关了"), null);
  assert.equal(looksLikeCreateSceneIntent("以后离座五分钟把副屏熄屏，回来再打开"), true);
  assert.equal(looksLikeCreateSceneIntent("睡着了把床头灯和副屏都黑屏"), true);

  assert.equal(normalizeDeskMode("纯黑熄屏"), "blackout");
  assert.equal(normalizeDeskMode("极暗时钟"), "dim");
  assert.equal(normalizeDeskMode("常亮中控"), "normal");
  assert.equal(normalizeDeskMode("收起面板"), "hide_panel");
  assert.equal(normalizeDeskMode("断开副屏"), "display_off");
});

test("🎬 智能场景编译器原生支持桌面副屏（switch/select 均免高危断电确认、回座/离座自动纠偏）", () => {
  const liveDevices: SmartHomeLiveDevice[] = [
    {
      deviceKey: DESK_DEVICE_KEY,
      alias: "桌面副屏",
      riskTier: "normal",
      entities: [
        {
          entityId: DESK_MODE_ENTITY_ID,
          domain: "select",
          friendlyName: "桌面副屏 显示模式",
          state: "normal",
          options: ["normal", "dim", "blackout", "hide_panel", "display_off"],
        },
        {
          entityId: "switch.partita_desk_power",
          domain: "switch",
          friendlyName: "桌面副屏 开关",
          state: "on",
        },
      ],
    },
  ];
  const rawJson = JSON.stringify({
    ok: true,
    scenes: [
      {
        name: "离座五分钟副屏熄屏",
        triggerMode: "auto",
        conditions: [{ type: "home_presence", value: "away", forMinutes: 5 }],
        actions: [
          {
            deviceKey: DESK_DEVICE_KEY,
            alias: "桌面副屏",
            entityId: DESK_MODE_ENTITY_ID,
            domain: "select",
            service: "select_option",
            paramMode: "custom",
            customParams: { option: "blackout" },
          },
        ],
      },
      {
        name: "睡着了关闭副屏",
        triggerMode: "auto",
        conditions: [{ type: "activity_mode", value: "sleep" }],
        actions: [
          {
            deviceKey: DESK_DEVICE_KEY,
            alias: "桌面副屏",
            entityId: "switch.partita_desk_power",
            domain: "switch",
            service: "turn_off",
            paramMode: "custom",
          },
        ],
      },
    ],
  });
  const parsed = parseCompiledScenes(rawJson, liveDevices, "离开五分钟把副屏熄屏，睡着了也关闭副屏");
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].conditions[0].type, "seat_presence");
  assert.equal(parsed[0].conditions[0].value, "empty");
  assert.equal(parsed[0].requireConfirm, false);
  assert.equal(parsed[1].requireConfirm, false);
});

test("🖥️ console_open 条件与副屏实时联动：开控制台秒熄屏、关控制台秒恢复、同态不重复触发", () => {
  const tmp = path.join(os.tmpdir(), `partita-desk-console-${Date.now()}.json`);
  _setSmartScenesFileForTest(tmp);
  _resetEnvStateForTest();
  try {
    const sentence = "副屏的全部页面的话在我没有打开控制台的时候显示，如果我离开了桌面或者打开了控制台就进入熄屏模式";
    assert.equal(parseDeskDirectUtterance(sentence), null);
    assert.equal(looksLikeCreateSceneIntent(sentence), true);

    const makeDesk = (mode: string): SmartHomeLiveDevice[] => [{
      deviceKey: DESK_DEVICE_KEY,
      alias: "桌面副屏",
      riskTier: "normal",
      entities: [{
        entityId: DESK_MODE_ENTITY_ID,
        domain: "select",
        friendlyName: "桌面副屏 显示模式",
        state: mode,
        options: ["normal", "dim", "blackout", "hide_panel", "display_off"],
      }],
    }];
    const raw = JSON.stringify({
      ok: true,
      scenes: [
        {
          name: "未开控制台且在座时副屏显示",
          triggerMode: "auto",
          conditions: [
            { type: "seat_presence", value: "owner_seated", forMinutes: 0 },
            { type: "console_open", value: false },
          ],
          actions: [{ deviceKey: DESK_DEVICE_KEY, alias: "桌面副屏", entityId: DESK_MODE_ENTITY_ID, domain: "select", service: "select_option", paramMode: "custom", customParams: { option: "normal" } }],
        },
        {
          name: "打开控制台时副屏熄屏",
          triggerMode: "auto",
          conditions: [{ type: "console_open", value: true }],
          actions: [{ deviceKey: DESK_DEVICE_KEY, alias: "桌面副屏", entityId: DESK_MODE_ENTITY_ID, domain: "select", service: "select_option", paramMode: "custom", customParams: { option: "blackout" } }],
        },
      ],
    });
    const scenes = parseCompiledScenes(raw, makeDesk("normal"), sentence);
    assert.equal(scenes.length, 2);
    for (const s of scenes) {
      assert.equal(s.cooldownMin, 0);
      upsertSmartSceneSmart(s);
    }

    const t0 = Date.now();
    noteSeatPresence("occupied", t0 - 1000, "ha_presence");
    const beforeMatch = evaluateAutoScenes(getEnvironmentState(t0 - 1000), makeDesk("dim"), new Map());
    assert.equal(beforeMatch.length, 0, "控制台关闭时，人体传感器也不能单独唤醒副屏");
    noteSeatPresence("owner", t0, "camera_face");
    noteConsoleOpen(true, t0);
    const tOpen = evaluateAutoScenes(getEnvironmentState(t0 + 2000), makeDesk("normal"), new Map());
    assert.equal(tOpen.length, 1);
    assert.equal(tOpen[0].actions[0].serviceData.option, "blackout");
    assert.equal(evaluateAutoScenes(getEnvironmentState(t0 + 4000), makeDesk("blackout"), new Map()).length, 0);

    noteConsoleOpen(false, t0 + 6000);
    const tClose = evaluateAutoScenes(getEnvironmentState(t0 + 8000), makeDesk("blackout"), new Map());
    assert.equal(tClose.length, 1);
    assert.equal(tClose[0].actions[0].serviceData.option, "normal");
  } finally {
    try { fs.unlinkSync(tmp); } catch {  }
  }
});

test("副屏回位只接受本机专用面板发来的同源触控信号，不接收鼠标事件或目标坐标", () => {
  const host = "127.0.0.1:18765", origin = "http://" + host;
  const headers = { host, origin, referer: origin + "/desk?display=1", "sec-fetch-site": "same-origin", "x-desk-pointer": "touch" };
  const check = (patch: Record<string,string> = {}, address = "127.0.0.1", method = "POST") =>
    deskPointerSignal({ method, headers: { ...headers, ...patch } }, address, 18765);
  assert.equal(check(), "touch");
  assert.equal(check({ "x-desk-pointer": "pen" }, "::ffff:127.0.0.1"), "pen");
  for (const value of ["mouse", "up", "100,50", ""]) assert.equal(check({ "x-desk-pointer": value }), null);
  assert.equal(check({ referer: origin + "/desk" }), null);
  assert.equal(check({ origin: "https://example.org" }), null);
  assert.equal(check({ "sec-fetch-site": "cross-site" }), null);
  assert.equal(check({}, "192.0.2.1"), null);
  assert.equal(check({}, "127.0.0.1", "GET"), null);
});

test("🖥️ 副屏未连接时诚实返回 ok=false，绝不假报唤醒成功；有活跃心跳或真实扩展屏时正常执行", async () => {
  const { applyDeskControl, noteDeskScreenHeartbeat, _resetDeskControlForTest } = await import("./deskControl");
  _resetDeskControlForTest();
  const offlineProbe = {
    detectEnv: async () => ({
      displays: [],
      hasSecondary: false,
      spacedeskInstalled: true,
      spacedeskServiceRunning: true,
      spacedeskListening: true,
      spacedeskClientCount: 0,
      superDisplayInstalled: false,
    }),
    setDisplayMode: async () => ({ ok: true, message: "ok" }),
    isWindowRunning: async () => false,
    launchWindow: async () => ({ ok: true, message: "ok" }),
    closeWindow: async () => ({ ok: true, message: "ok" }),
    pollWaitMs: 0,
  };
  const now = Date.now();
  const rOff = await applyDeskControl({ mode: "normal" }, now, offlineProbe);
  assert.equal(rOff.ok, false, "既无扩展屏又无在线心跳时必须返回 ok=false");
  assert.match(rOff.message, /Spacedesk|没有连进来|未检测/);

  noteDeskScreenHeartbeat(now);
  const rLive = await applyDeskControl({ mode: "normal" }, now + 2_000, offlineProbe);
  assert.equal(rLive.ok, true);
  assert.match(rLive.message, /已唤醒/);
  _resetDeskControlForTest();
});

test("🚀 副屏开机全链路拉起：自动启动 Spacedesk + 唤醒平板客户端 + 等待握手扩展屏 + 拉起全屏中控窗口", async () => {
  const { applyDeskControl, _resetDeskControlForTest } = await import("./deskControl");
  _resetDeskControlForTest();
  let calls = 0;
  let extendCalls = 0;
  let launchCalls = 0;
  const bootProbe = {
    detectEnv: async () => {
      calls++;
      const hasClient = calls >= 4;
      const hasSecond = hasClient && extendCalls >= 2;
      return {
        displays: hasSecond ? [{ index: 1, deviceName: "\\\\.\\DISPLAY1", primary: true, x: 0, y: 0, width: 1707, height: 1067 }, { index: 2, deviceName: "\\\\.\\DISPLAY2", primary: false, x: 1707, y: 0, width: 2560, height: 1600 }] : [],
        hasSecondary: hasSecond,
        spacedeskInstalled: true,
        spacedeskServiceRunning: calls >= 2,
        spacedeskListening: calls >= 2,
        spacedeskClientCount: hasClient ? 1 : 0,
        superDisplayInstalled: false,
      };
    },
    ensureHost: async () => ({
      attemptedStartService: true,
      serviceStarted: true,
      launchedTray: true,
      launchedConsole: false,
      adbWakeAttempted: true,
      adbWokeDevice: true,
      adbDeviceLabel: "192.0.2.10:5555",
      adbLaunchedApp: "ph.spacedesk.beta",
      note: "已自动启动 Spacedesk 服务；已通过 ADB 唤醒平板并拉起 ph.spacedesk.beta",
    }),
    setDisplayMode: async () => {
      extendCalls++;
      return { ok: true, message: "ok" };
    },
    isWindowRunning: async () => false,
    launchWindow: async () => {
      launchCalls++;
      return { ok: true, message: "launched" };
    },
    closeWindow: async () => ({ ok: true, message: "ok" }),
    pollWaitMs: 0,
  };

  const res = await applyDeskControl({ mode: "normal" }, Date.now(), bootProbe);
  assert.equal(res.ok, true, "全链路拉起后应成功进入常亮中控态");
  assert.equal(launchCalls, 1, "扩展屏出现后应自动拉起 Partita Desk 窗口");
  assert.ok(extendCalls >= 2, "客户端连入后应补发一次 DisplaySwitch /extend");
  assert.match(res.message, /ADB 唤醒平板/);
  assert.match(res.message, /已唤醒并恢复桌面副屏中控/);
  _resetDeskControlForTest();
});

test("🆕 泛化新屏幕/新平板接入引导：口令解析、插线续接、USB 授权提示与免 Spacedesk 浏览器直连兜底", async () => {
  const { applyDeskControl, parseDeskDirectUtterance, _resetDeskControlForTest } = await import("./deskControl");
  _resetDeskControlForTest();

  assert.deepEqual(parseDeskDirectUtterance("连接副屏"), { mode: "normal" });
  assert.deepEqual(parseDeskDirectUtterance("链接副屏"), { mode: "normal" });
  assert.deepEqual(parseDeskDirectUtterance("换块新平板当副屏"), { mode: "normal", pairNew: true });
  assert.deepEqual(parseDeskDirectUtterance("连接便携屏"), { mode: "normal", pairNew: true });
  assert.equal(parseDeskDirectUtterance("插好了"), null, "未进入副屏引导态时不应误拦普通「插好了」");

  const t0 = Date.now();
  const baseEnv = {
    displays: [],
    hasSecondary: false,
    spacedeskInstalled: false,
    superDisplayInstalled: false,
  };

  const rGuide = await applyDeskControl(
    { mode: "normal" },
    t0,
    {
      detectEnv: async () => baseEnv,
      ensureHost: async () => ({
        attemptedStartService: false,
        serviceStarted: false,
        launchedTray: false,
        launchedConsole: false,
        adbWakeAttempted: true,
        adbWokeDevice: false,
        note: "",
      }),
      setDisplayMode: async () => ({ ok: true, message: "ok" }),
      isWindowRunning: async () => false,
      launchWindow: async () => ({ ok: true, message: "ok" }),
      closeWindow: async () => ({ ok: true, message: "ok" }),
      pollWaitMs: 0,
    },
  );
  assert.equal(rGuide.ok, false);
  assert.equal(rGuide.label, "待接入副屏");
  assert.match(rGuide.message, /数据线|视频线/);
  assert.deepEqual(parseDeskDirectUtterance("插好了", t0 + 30_000), { mode: "normal", pairNew: true });

  const rAuth = await applyDeskControl(
    { mode: "normal", pairNew: true },
    t0 + 40_000,
    {
      detectEnv: async () => baseEnv,
      ensureHost: async () => ({
        attemptedStartService: false,
        serviceStarted: false,
        launchedTray: false,
        launchedConsole: false,
        adbWakeAttempted: true,
        adbWokeDevice: false,
        adbUnauthorized: true,
        note: "",
      }),
      setDisplayMode: async () => ({ ok: true, message: "ok" }),
      isWindowRunning: async () => false,
      launchWindow: async () => ({ ok: true, message: "ok" }),
      closeWindow: async () => ({ ok: true, message: "ok" }),
      pollWaitMs: 0,
    },
  );
  assert.equal(rAuth.ok, false);
  assert.equal(rAuth.label, "需要授权");
  assert.match(rAuth.message, /始终允许 USB 调试/);
  assert.deepEqual(parseDeskDirectUtterance("点允许了", t0 + 50_000), { mode: "normal", pairNew: true });

  const rBrowser = await applyDeskControl(
    { mode: "normal", pairNew: true },
    t0 + 60_000,
    {
      detectEnv: async () => baseEnv,
      ensureHost: async () => ({
        attemptedStartService: false,
        serviceStarted: false,
        launchedTray: false,
        launchedConsole: false,
        adbWakeAttempted: true,
        adbWokeDevice: true,
        adbDeviceModel: "NewTab Pro",
        adbProvisionedWireless: true,
        launchedBrowserDesk: true,
        deskLanUrl: "http://192.0.2.1:18765/desk?token=test",
        note: "",
      }),
      setDisplayMode: async () => ({ ok: true, message: "ok" }),
      isWindowRunning: async () => false,
      launchWindow: async () => ({ ok: true, message: "ok" }),
      closeWindow: async () => ({ ok: true, message: "ok" }),
      pollWaitMs: 0,
    },
  );
  assert.equal(rBrowser.ok, true);
  assert.match(rBrowser.message, /NewTab Pro/);
  assert.match(rBrowser.message, /无线唤醒通道/);
  assert.match(rBrowser.message, /浏览器打开了 Partita 副屏中控/);
  assert.equal(parseDeskDirectUtterance("插好了", t0 + 70_000), null, "连接成功后应立即退出引导续接态");
  _resetDeskControlForTest();
});

test("📲 副屏扫码浮层：暗屏态弹出二维码自动临时亮屏，扫完/取消后自动收起并恢复原暗屏模式", async () => {
  const {
    clearDeskQrOverlay,
    getDeskControlState,
    showDeskQrOverlay,
    syncDeskLocalState,
    _resetDeskControlForTest,
  } = await import("./deskControl");
  _resetDeskControlForTest();
  syncDeskLocalState({ mode: "dim" });
  assert.equal(getDeskControlState().mode, "dim");

  const st1 = showDeskQrOverlay({
    flowId: "qr-flow-1",
    title: "涂鸦智能扫码授权",
    subtitle: "用涂鸦 App 扫一扫",
    qrDataUrl: "data:image/png;base64,iVBORw0KGgo=",
  });
  assert.equal(st1.mode, "normal", "弹出扫码浮层时应临时从暗屏唤醒");
  assert.equal(st1.pinnedQr?.flowId, "qr-flow-1");

  const st2 = clearDeskQrOverlay("qr-flow-1");
  assert.equal(st2.pinnedQr, null, "扫完后应立即清除二维码浮层");
  assert.equal(st2.mode, "dim", "关闭二维码后应平滑恢复之前的暗屏模式");
  _resetDeskControlForTest();
});

test("🔇 自动场景遇副屏离线：静默同步目标模式，绝不调用 ensureHost 唤醒离线平板或死循环重触发", async () => {
  const { applyDeskControl, _resetDeskControlForTest } = await import("./deskControl");
  _resetDeskControlForTest();
  let woke = 0;
  let extended = 0;
  const r = await applyDeskControl(
    { mode: "dim", fromAutoScene: true },
    Date.now(),
    {
      detectEnv: async () => ({
        displays: [{ index: 0, deviceName: "\\\\.\\DISPLAY1", primary: true, x: 0, y: 0, width: 1920, height: 1080 }],
        hasSecondary: false,
        spacedeskInstalled: true,
        superDisplayInstalled: false,
        adbConnected: true,
      }),
      ensureHost: async () => {
        woke++;
        return { attemptedStartService: false, serviceStarted: false, launchedTray: false, launchedConsole: false, adbWakeAttempted: false, adbWokeDevice: false, note: "" };
      },
      setDisplayMode: async () => {
        extended++;
        return { ok: true, message: "ok" };
      },
      isWindowRunning: async () => false,
      launchWindow: async () => ({ ok: true, message: "ok" }),
      closeWindow: async () => ({ ok: true, message: "ok" }),
      pollWaitMs: 0,
    },
  );
  assert.equal(r.ok, true);
  assert.equal(r.skippedOffline, true, "离线自动场景应标记为静默同步");
  assert.equal(r.state.mode, "dim", "应落盘目标模式，让后续自动场景收敛不再反复触发");
  assert.equal(woke, 0, "自动场景遇离线副屏绝不能走 ADB 唤醒平板");
  assert.equal(extended, 0, "自动场景遇离线副屏绝不能反复切换 Windows 扩展屏");
  _resetDeskControlForTest();
});

test("🖥 真多副屏加固：多屏默认选最小副屏、支持专属屏记忆/语音点名，且断开副屏绝不误断其余显示器", async () => {
  const { pickTargetSecondaryDisplay } = await import("./pcDeck");
  const { applyDeskControl, _resetDeskControlForTest, setPreferredDeskDisplay } = await import("./deskControl");
  _resetDeskControlForTest();

  const fiveDisplays = [
    { index: 1, deviceName: "\\\\.\\DISPLAY1", primary: true, x: 0, y: 0, width: 2560, height: 1440 },
    { index: 2, deviceName: "\\\\.\\DISPLAY2", primary: false, x: 2560, y: 0, width: 3840, height: 2160 },
    { index: 3, deviceName: "\\\\.\\DISPLAY3", primary: false, x: -1920, y: 0, width: 1920, height: 1080 },
    { index: 4, deviceName: "\\\\.\\DISPLAY4", primary: false, x: 0, y: 1440, width: 1280, height: 800 },
    { index: 5, deviceName: "\\\\.\\DISPLAY5", primary: false, x: 1280, y: 1440, width: 2560, height: 1440 },
  ];

  assert.equal(pickTargetSecondaryDisplay(fiveDisplays)?.index, 4);
  assert.deepEqual(parseDeskDirectUtterance("把副屏开在3号屏"), { mode: "normal", displayIndex: 3 });
  assert.equal(pickTargetSecondaryDisplay(fiveDisplays, { displayIndex: 3 })?.index, 3);
  assert.equal(pickTargetSecondaryDisplay(fiveDisplays, { deviceName: "\\\\.\\DISPLAY5" })?.index, 5);
  assert.equal(pickTargetSecondaryDisplay(fiveDisplays, { deviceName: "\\\\.\\DISPLAY99", width: 1920, height: 1080 })?.index, 3);

  setPreferredDeskDisplay({ deviceName: "\\\\.\\DISPLAY4", width: 1280, height: 800 });
  let switchedInternal = 0;
  let closedWin = 0;
  const offRes = await applyDeskControl(
    { mode: "display_off" },
    Date.now(),
    {
      detectEnv: async () => ({
        displays: fiveDisplays,
        hasSecondary: true,
        spacedeskInstalled: true,
        superDisplayInstalled: false,
      }),
      setDisplayMode: async () => { switchedInternal++; return { ok: true, message: "ok" }; },
      isWindowRunning: async () => true,
      launchWindow: async () => ({ ok: true, message: "ok" }),
      closeWindow: async () => { closedWin++; return { ok: true, message: "ok" }; },
      pollWaitMs: 0,
    },
  );
  assert.equal(offRes.ok, true);
  assert.equal(switchedInternal, 0, "多副屏时绝不允许调 DisplaySwitch /internal 误断其余工作屏");
  assert.equal(closedWin, 1);
  assert.equal(offRes.state.mode, "hide_panel");
  assert.match(offRes.message, /4 块扩展副屏/);
  _resetDeskControlForTest();
});

test("📡 无线 ADB /24 局域网主动扫描生成 + 无线待授权诊断不误报插数据线", async () => {
  const { buildLanSubnetScanIps } = await import("./pcDeck");
  const { applyDeskControl, _resetDeskControlForTest } = await import("./deskControl");
  _resetDeskControlForTest();

  const scan = buildLanSubnetScanIps(["192.168.50.10"], new Set(["192.168.50.11", "192.168.50.12"]));
  assert.equal(scan.includes("192.168.50.13"), true, "不在被动 ARP 缓存里的新 DHCP IP 必须被纳入扫描");
  assert.equal(scan.includes("192.168.50.10"), false, "本机 IP 应排除");
  assert.equal(scan.includes("192.168.50.1"), false, "网关 .1 应排除");
  assert.equal(scan.includes("192.168.50.11"), false, "已探测过的 IP 不重复扫");
  assert.equal(scan.length, 250);

  const rWirelessAuth = await applyDeskControl(
    { mode: "normal" },
    Date.now(),
    {
      detectEnv: async () => ({
        displays: [{ index: 1, deviceName: "\\\\.\\DISPLAY1", primary: true, x: 0, y: 0, width: 1707, height: 1067 }],
        hasSecondary: false,
        spacedeskInstalled: true,
        superDisplayInstalled: false,
      }),
      ensureHost: async () => ({
        attemptedStartService: false,
        serviceStarted: false,
        launchedTray: false,
        launchedConsole: false,
        adbWakeAttempted: true,
        adbWokeDevice: false,
        adbUnauthorized: true,
        adbUnauthorizedWireless: true,
        note: "",
      }),
      setDisplayMode: async () => ({ ok: true, message: "ok" }),
      isWindowRunning: async () => false,
      launchWindow: async () => ({ ok: true, message: "ok" }),
      closeWindow: async () => ({ ok: true, message: "ok" }),
      pollWaitMs: 0,
    },
  );
  assert.equal(rWirelessAuth.ok, false);
  assert.equal(rWirelessAuth.label, "需要授权");
  assert.match(rWirelessAuth.message, /无线扫到平板/);
  assert.doesNotMatch(rWirelessAuth.message, /已经插上数据线/, "无线 ADB 待授权不应误称插上了数据线");
  _resetDeskControlForTest();
});
