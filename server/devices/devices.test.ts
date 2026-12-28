import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { BrainToPhone, RuntimeDeviceCardView } from "../../shared/protocol";
import { _resetSourceCardsForTest, listSourceCards, registerBuiltinSourceCards } from "../perception/sourceCards";
import { setPrivacy } from "../privacy";
import { judgeRest, silenceOpener } from "../restWindow";
import { _setLongrunFileForTest, activateStandingRule, getStandingRule, proposeStandingRule } from "../tickets/longrun";
import { clearFactsForTest, recentFacts } from "../factLedger";
import { clients } from "../state/clients";
import { phoneTalk } from "../state/phoneTalk";
import { handlePhoneChatText, phoneTalkClosed, talkSendTap } from "../phone/talk";
import { formatCameraLookReply, handlePhoneCameraLook } from "../phone/cameraLook";
import { pushPhoneNotice } from "../phone/notice";
import { onNoticeShown } from "../phone/timed";
import type { PhoneSession } from "../phone/session";
import {
  _resetBluetoothForTest,
  BLUETOOTH_FRESH_MS,
  handlePhoneBluetooth,
  phoneBluetoothView,
  sanitizeBluetoothLabel,
} from "./bluetooth";
import {
  _resetHealthForTest,
  _setHealthFileForTest,
  classifyLightEnv,
  handlePhoneHealth,
  healthContextLine,
  healthSummaryView,
  isHeartRateElevated,
  isLightsOutResting,
  judgeHealthRest,
  mergeSleepIntervals,
  readWatchObservation,
  readWatchPresence,
  startHealthRestSource,
  startHealthSignals,
  watchCareCue,
  watchCareCues,
  watchHealthEvidence,
} from "./health";
import { canEvaluateBanter } from "../companion/banterTiming";
import { clearPresenceSources, readPresence } from "../attention/signals";
import { readObservations } from "../perception/observations";
import { collectEvidence } from "../attention/situationRun";
import { readNowSnapshot } from "../perception/nowSnapshot";
import {
  _resetDeviceCardsForTest,
  buildMcpDeviceCards,
  canEnableAmbientMode,
  inspectAllDeviceCards,
  registerDeviceCard,
  type DeviceCard,
} from "./deviceCards";
import {
  _setDeviceHabitsFileForTest,
  applyStandingRuleVoiceEdit,
  buildDeviceOnboardingTemplate,
  detectDeviceHabitCandidates,
  evaluateDeviceAction,
  executeDeviceActionWithReadback,
  proposeDetectedDeviceHabits,
  recordDeviceControlEvent,
} from "./deviceActions";
import {
  _setOutboxFileForTest,
  enqueueDelivery,
  listOutboxEntries,
  markDeliveryReceipt,
  markDeliverySent,
  outboxSummaryView,
  pendingCatchupDeliveries,
  planDeliveryRoute,
  type RouteContext,
} from "./outbox";
import { buildRuntimeDevicesView } from "./index";

const T = Date.UTC(2026, 10, 22, 4, 0, 0);
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "sl-dev-"));

test("🎧 蓝牙感知：清洗 MAC 地址、识别耳机/车机/穿戴、过期标未知、隐私模式全拦", () => {
  _resetBluetoothForTest();
  setPrivacy(false);
  try {
    assert.equal(sanitizeBluetoothLabel("测试耳机 AA:BB:CC:11:22:33", "audio_headset"), "测试耳机");
    assert.equal(sanitizeBluetoothLabel("AA-BB-CC-11-22-33", "car"), "车载蓝牙");

    const st = handlePhoneBluetooth({
      connected: [
        { kind: "audio_headset", label: "耳塞 12:34:56:78:9A:BC" },
        { kind: "wearable", label: "示例手环" },
      ],
      audioPrivate: false,
      at: T,
    }, T);
    assert.ok(st);
    assert.equal(st.audioPrivate, true, "蓝牙耳机连接自动标 audioPrivate");
    assert.equal(st.wearableConnected, true);
    assert.equal(st.carConnected, false);
    assert.equal(st.devices[0].label, "耳塞", "MAC 地址必须被剥离");

    const fresh = phoneBluetoothView(T + 5 * 60_000, false);
    assert.equal(fresh.fresh, true);
    assert.equal(fresh.audioPrivate, true);
    assert.equal(fresh.wearableConnected, true);

    const stale = phoneBluetoothView(T + BLUETOOTH_FRESH_MS + 1000, false);
    assert.equal(stale.fresh, false);
    assert.equal(stale.audioPrivate, false);
    assert.equal(stale.wearableConnected, false);

    setPrivacy(true);
    assert.equal(handlePhoneBluetooth({ connected: [{ kind: "car", label: "座驾" }], at: T + 1000 }, T + 1000), null);
    assert.equal(phoneBluetoothView(T + 1000).fresh, false);

    setPrivacy(false);
    const phantomOnly = handlePhoneBluetooth({
      connected: [
        { kind: "audio_headset", label: "V9999A" },
        { kind: "wearable", label: "示例智能手表" },
      ],
      audioPrivate: true,
      at: T + 2000,
    }, T + 2000);
    assert.ok(phantomOnly);
    assert.equal(phantomOnly.audioPrivate, false, "仅本机型号伪 SCO + 手表绝不能标成私密耳机");
    assert.equal(phantomOnly.routeVerified, false, "旧版未带 audioRouteVerified 标记");
    assert.equal(phantomOnly.devices.some((d) => d.kind === "audio_headset"), false);
    assert.equal(phantomOnly.wearableConnected, true);

    const mislabeled = handlePhoneBluetooth({
      connected: [
        { kind: "audio_headset", label: "客厅蓝牙音箱" },
        { kind: "audio_headset", label: "Sample Watch 3" },
      ],
      audioPrivate: true,
      at: T + 3000,
    }, T + 3000);
    assert.ok(mislabeled);
    assert.equal(mislabeled.audioPrivate, false);
    assert.deepEqual(mislabeled.devices.map((d) => d.kind).sort(), ["audio_speaker", "wearable"]);

    const verifiedOff = handlePhoneBluetooth({
      connected: [{ kind: "audio_headset", label: "示例耳塞 Pro" }],
      audioPrivate: false,
      audioRouteVerified: true,
      phoneModel: "V9999A",
      at: T + 4000,
    }, T + 4000);
    assert.ok(verifiedOff);
    assert.equal(verifiedOff.routeVerified, true);
    assert.equal(verifiedOff.audioPrivate, false, "新版明确 audioPrivate=false 时绝不靠设备名反推成 true");

    const verifiedOn = handlePhoneBluetooth({
      connected: [{ kind: "audio_headset", label: "示例耳塞 Pro" }],
      audioPrivate: true,
      audioRouteVerified: true,
      phoneModel: "V9999A",
      at: T + 5000,
    }, T + 5000);
    assert.ok(verifiedOn);
    assert.equal(verifiedOn.routeVerified, true);
    assert.equal(verifiedOn.audioPrivate, true);
  } finally {
    setPrivacy(false);
    _resetBluetoothForTest();
  }
});

test("⌚ 手环/健康睡眠摘要：合并重叠区间 + 正式接通 restWindow（无记录绝不靠凌晨瞎猜）", () => {
  const dir = tmpDir();
  _resetHealthForTest();
  _setHealthFileForTest(path.join(dir, "device-health.json"));
  setPrivacy(false);
  try {
    const sleepStart = Date.UTC(2026, 10, 21, 15, 30, 0);
    const sleepMid = Date.UTC(2026, 10, 21, 19, 0, 0);
    const sleepEnd = Date.UTC(2026, 10, 21, 23, 10, 0);
    const merged = mergeSleepIntervals([
      { startMs: sleepStart, endMs: sleepMid },
      { startMs: sleepMid + 5 * 60_000, endMs: sleepEnd },
      { startMs: T, endMs: T + 60_000 },
    ], T);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].startMs, sleepStart);
    assert.equal(merged[0].endMs, sleepEnd);

    startHealthRestSource();
    const before = judgeRest(sleepStart + 30 * 60_000, sleepEnd - 30 * 60_000);
    assert.equal(before.verdict, "unknown");

    handlePhoneHealth({
      sleep: [{ startMs: sleepStart, endMs: sleepEnd }],
      heartRate: { bpm: 64, atMs: T - 30 * 60_000 },
      restingBpm: 58,
      source: "HealthConnect",
      at: T,
    }, T);

    const rest = judgeRest(sleepStart + 30 * 60_000, sleepEnd - 10 * 60_000);
    assert.equal(rest.verdict, "rest");
    assert.match(rest.note ?? "", /在睡觉/);
    const opener = silenceOpener({ silentMin: 400, envActive: true, rest });
    assert.match(opener, /休息/);
    assert.doesNotMatch(opener, /没搭理你/);

    const awakeWindow = judgeRest(T - 2 * 3_600_000, T);
    assert.equal(awakeWindow.verdict, "unknown");

    assert.equal(
      judgeHealthRest({ sleep: [{ startMs: sleepStart, endMs: sleepEnd }], heartRate: null, restingBpm: null, source: "测试手环", lastAt: T }, sleepEnd - 10 * 60_000, sleepEnd + 60 * 60_000),
      null,
    );

    const v = healthSummaryView(T, false);
    assert.equal(v.configured, true);
    assert.equal(v.heartRateBpm, 64);
    assert.equal(v.restingBpm, 58);
    assert.ok(v.lastSleepMin > 400);

    setPrivacy(true);
    assert.equal(healthSummaryView(T).configured, false);
    assert.equal(judgeRest(sleepStart + 30 * 60_000, sleepEnd - 10 * 60_000).verdict, "unknown");
    assert.equal(handlePhoneHealth({ heartRate: { bpm: 72, atMs: T + 1000 }, at: T + 1000 }, T + 1000), null);
  } finally {
    setPrivacy(false);
    _resetHealthForTest();
    _setHealthFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🔌 设备卡注册表 + MCP 动态映射 + 无感档硬件守卫", () => {
  _resetDeviceCardsForTest();
  _resetBluetoothForTest();
  try {
    const cards = inspectAllDeviceCards(T);
    const byId = new Map(cards.map((c) => [c.id, c]));
    assert.ok(byId.has("pc.local"));
    assert.ok(byId.has("phone.paired"));
    assert.ok(byId.has("wearable.band"));
    assert.ok(byId.has("camera.face_bridge"));
    assert.ok(byId.has("camera.ondemand"));
    assert.equal(byId.get("camera.ondemand")?.state, "standby", "按需摄像头默认关闭待命，绝不后台常开");
    assert.ok(byId.has("glasses.companion"));
    assert.equal(byId.get("glasses.companion")?.state, "unpaired");
    assert.equal(byId.get("glasses.companion")?.powerTier, 1);
    assert.equal(canEnableAmbientMode(cards), false, "仅有电脑和手机时不许开无感档");

    const fakeGlassesOnline: RuntimeDeviceCardView = { ...byId.get("glasses.companion")!, state: "online" };
    assert.equal(canEnableAmbientMode([...cards, fakeGlassesOnline]), true);

    const mcpCards = buildMcpDeviceCards(
      [{ id: "home-assistant", connected: true, serverName: "Home Assistant", toolCount: 3, note: "3 个工具" }],
      [
        { id: "mcp:home-assistant:get_temp", serverId: "home-assistant", toolName: "get_temp", name: "读室温", description: "读取客厅温度", risk: "read", destructive: false, trusted: false },
        { id: "mcp:home-assistant:set_ac", serverId: "home-assistant", toolName: "set_ac", name: "调空调温度", description: "设置客厅空调温度", risk: "act", destructive: false, trusted: false },
        { id: "mcp:home-assistant:unlock_door", serverId: "home-assistant", toolName: "unlock_door", name: "打开智能门锁", description: "解锁前门门锁", risk: "act", destructive: false, trusted: true },
      ],
    );
    assert.equal(mcpCards.length, 1);
    assert.equal(mcpCards[0].reachability, "home_hub");
    assert.equal(mcpCards[0].actions.find((a) => a.id === "get_temp")?.kind, "read");
    assert.equal(mcpCards[0].actions.find((a) => a.id === "set_ac")?.safety, "normal");
    assert.equal(mcpCards[0].actions.find((a) => a.id === "unlock_door")?.safety, "hard_floor", "门锁永远硬地板");
  } finally {
    _resetDeviceCardsForTest();
  }
});

test("🎛 设备动作守卫 + 读回闭环进事实账 + 许3 接入模板 / 习惯分主语 / 语音改常驻规则", async () => {
  const dir = tmpDir();
  _setLongrunFileForTest(path.join(dir, "longrun.json"));
  _setDeviceHabitsFileForTest(path.join(dir, "habits.json"));
  clearFactsForTest();
  setPrivacy(false);
  try {
    const mockDevice: Pick<DeviceCard, "id" | "name" | "reachability" | "actions"> = {
      id: "iot.ac",
      name: "客厅空调",
      reachability: "home_hub",
      actions: [
        { id: "read_temp", name: "读温度", kind: "read", safety: "normal" },
        { id: "set_temp", name: "调温度", kind: "write", safety: "normal", readbackAction: "device_control" },
        { id: "blind_write", name: "盲写模式", kind: "write", safety: "normal" },
        { id: "unlock_front", name: "打开智能门锁", kind: "write", safety: "normal", readbackAction: "device_control" },
      ],
    };

    assert.equal(evaluateDeviceAction(mockDevice, "read_temp").decision, "allow_auto");
    assert.equal(evaluateDeviceAction(mockDevice, "unlock_front", { allowAutoWrite: true, ownerGrantedDevice: true }).decision, "floor");
    assert.equal(evaluateDeviceAction(mockDevice, "blind_write", { allowAutoWrite: true, ownerGrantedDevice: true }).decision, "ask");
    assert.equal(evaluateDeviceAction(mockDevice, "set_temp", { allowAutoWrite: true, ownerGrantedDevice: true }).decision, "allow_auto");

    const okRes = await executeDeviceActionWithReadback({
      card: mockDevice,
      actionName: "调到 26 度",
      expectedDesc: "制冷 26℃",
      execute: async () => ({ ok: true }),
      readback: async () => ({ matched: true, observed: "制冷 26℃" }),
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.verified, true);

    const badRes = await executeDeviceActionWithReadback({
      card: mockDevice,
      actionName: "调到 24 度",
      expectedDesc: "制冷 24℃",
      execute: async () => ({ ok: true }),
      readback: async () => ({ matched: false, observed: "关机" }),
    });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.verified, false);

    const facts = recentFacts();
    assert.equal(facts.filter((f) => f.kind === "device_act" && f.ok).length, 1);
    assert.equal(facts.filter((f) => f.kind === "device_act" && !f.ok).length, 1);

    const tpl = buildDeviceOnboardingTemplate({ deviceName: "客厅空调", brand: "示例空调" });
    assert.equal(tpl.steps.length, 7);
    assert.equal(tpl.criteria.length, 3);
    assert.equal(tpl.steps.find((s) => s.step === 3)?.gate, "hard_floor_login");

    const dayMs = 86_400_000;
    const baseEve = Date.UTC(2026, 10, 15, 14, 15, 0);
    for (let i = 0; i < 5; i++) {
      const r = recordDeviceControlEvent({
        deviceId: "iot.ac",
        deviceName: "客厅空调",
        metric: "温度",
        value: "24度",
        actor: "rule",
        at: baseEve + i * dayMs,
      });
      assert.equal(r.countsForHabit, false);
    }
    assert.equal(proposeDetectedDeviceHabits(T, 4).length, 0, "规则自动调的绝不能算成主人习惯");

    for (let i = 0; i < 4; i++) {
      const r = recordDeviceControlEvent({
        deviceId: "iot.ac",
        deviceName: "客厅空调",
        metric: "温度",
        value: "25度",
        actor: "owner",
        at: baseEve + i * dayMs,
      });
      assert.equal(r.countsForHabit, true);
    }
    const proposed = proposeDetectedDeviceHabits(T, 4);
    assert.equal(proposed.length, 1);
    assert.equal(proposed[0].status, "proposed", "发现的习惯必须从提议中开始，不能绕过主人点头生效");
    assert.equal(detectDeviceHabitCandidates([], { minDays: 4 }).length, 0);

    proposeStandingRule({
      id: "rule.ac.night",
      title: "客厅空调·夜间",
      condition: "每天约 22:00 且你在家时",
      action: "将客厅空调温度设为25度",
      origin: "主人定",
    }, T);
    assert.equal(activateStandingRule("rule.ac.night", "owner", T).ok, true);

    const denied = applyStandingRuleVoiceEdit("以后晚上把客厅空调调到 26 度", "wechat", T);
    assert.equal(denied.ok, false);

    const edited = applyStandingRuleVoiceEdit("以后晚上 23:00 把客厅空调调到 26 度", "owner", T);
    assert.equal(edited.ok, true);
    if (edited.ok) {
      assert.match(edited.rule.action, /26度|26 度/);
      assert.match(edited.rule.condition, /23:00/);
      assert.match(edited.confirmation, /26/);
    }

    const paused = applyStandingRuleVoiceEdit("停用客厅空调那条规则", "owner", T);
    assert.equal(paused.ok, true);
    assert.equal(getStandingRule("rule.ac.night")?.status, "paused");

    const resumed = applyStandingRuleVoiceEdit("恢复客厅空调规则", "owner", T);
    assert.equal(resumed.ok, true);
    assert.equal(getStandingRule("rule.ac.night")?.status, "active");
  } finally {
    setPrivacy(false);
    clearFactsForTest();
    _setLongrunFileForTest(null);
    _setDeviceHabitsFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("📮 递话口与持久化发件箱：幂等去重、到点永不压掉、无感档硬守、离线补送与回执闭环", () => {
  const dir = tmpDir();
  const outboxFile = path.join(dir, "outbox.json");
  _setOutboxFileForTest(outboxFile);
  try {
    const pcCard: RuntimeDeviceCardView = {
      id: "pc.local", name: "本机电脑", category: "pc", state: "online", detail: "在线",
      powerTier: 4, pairing: "local", reachability: "local_pc", sources: [],
      deliveryChannels: ["voice", "bubble", "card"], replyModes: ["voice", "tap", "text"],
      supportsAmbient: false, readActions: 1, writeActions: 1, hardFloorActions: 0, presenceHow: "键鼠", lastAt: T,
    };
    const phoneCard: RuntimeDeviceCardView = {
      id: "phone.paired", name: "配对手机", category: "phone", state: "online", detail: "在线",
      powerTier: 3, pairing: "phone_envelope", reachability: "lan_or_relay", sources: [],
      deliveryChannels: ["notification", "voice", "card"], replyModes: ["voice", "tap", "text"],
      supportsAmbient: false, readActions: 1, writeActions: 1, hardFloorActions: 0, presenceHow: "亮屏", lastAt: T,
    };
    const glassesCard: RuntimeDeviceCardView = {
      id: "glasses.companion", name: "示例眼镜", category: "glasses", state: "online", detail: "佩戴中",
      powerTier: 1, pairing: "phone_envelope", reachability: "lan_or_relay", sources: [],
      deliveryChannels: ["hud_line", "voice"], replyModes: ["voice", "nod"],
      supportsAmbient: true, readActions: 0, writeActions: 0, hardFloorActions: 0, presenceHow: "佩戴", lastAt: T,
    };

    const baseCtx: RouteContext = {
      now: T,
      privacyOn: false,
      activeDevice: "手机",
      quietNow: false,
      audioPrivate: false,
      todayNonUrgentCount: 0,
      dailyNonUrgentCap: 12,
      cards: [pcCard, phoneCard],
    };

    const duePlan = planDeliveryRoute(
      { kind: "due_reminder", urgency: "high", expiresAt: T + 3_600_000 },
      { ...baseCtx, quietNow: true, todayNonUrgentCount: 99 },
    );
    assert.equal(duePlan.action, "send_now");
    assert.equal(duePlan.targetDevice, "phone.paired");
    assert.equal(duePlan.targetChannel, "notification");

    const quietInform = planDeliveryRoute(
      { kind: "inform", urgency: "normal", expiresAt: T + 3_600_000 },
      { ...baseCtx, quietNow: true },
    );
    assert.equal(quietInform.action, "defer_brief");

    const noAmbient = planDeliveryRoute(
      { kind: "ask_decision", urgency: "normal", expiresAt: T + 3_600_000, ambientRequested: true },
      baseCtx,
    );
    assert.equal(noAmbient.ambientEffective, false);
    const withGlasses = planDeliveryRoute(
      { kind: "ask_decision", urgency: "normal", expiresAt: T + 3_600_000, ambientRequested: true },
      { ...baseCtx, cards: [pcCard, phoneCard, glassesCard] },
    );
    assert.equal(withGlasses.action, "send_now");
    assert.equal(withGlasses.ambientEffective, true);
    assert.equal(withGlasses.targetDevice, "glasses.companion");
    assert.equal(withGlasses.targetChannel, "hud_line");

    const privInform = planDeliveryRoute(
      { kind: "inform", urgency: "normal", expiresAt: T + 3_600_000 },
      { ...baseCtx, privacyOn: true },
    );
    assert.equal(privInform.action, "blocked_privacy");
    const privDueAtPc = planDeliveryRoute(
      { kind: "due_reminder", urgency: "high", expiresAt: T + 3_600_000 },
      { ...baseCtx, privacyOn: true, activeDevice: "电脑" },
    );
    assert.equal(privDueAtPc.action, "send_now");
    assert.equal(privDueAtPc.targetDevice, "pc.local");
    assert.equal(privDueAtPc.targetChannel, "bubble");

    const first = enqueueDelivery({ id: "rem:demo:1", kind: "due_reminder", title: "读书会提醒", text: "15 分钟后开始", expiresAt: T + 2 * 3_600_000 }, T);
    const dup = enqueueDelivery({ id: "rem:demo:1", kind: "due_reminder", title: "重复", text: "重复", expiresAt: T + 2 * 3_600_000 }, T + 1000);
    assert.equal(first.created, true);
    assert.equal(dup.created, false);
    assert.equal(listOutboxEntries().length, 1);

    _setOutboxFileForTest(outboxFile);
    const catchup = pendingCatchupDeliveries(T + 25 * 60_000);
    assert.equal(catchup.length, 1);
    assert.equal(catchup[0].lateMin, 25);
    assert.match(catchup[0].lateText, /迟了 25 分钟/);

    markDeliverySent("rem:demo:1", "phone.paired", "notification", "手机直连", T + 25 * 60_000);
    markDeliveryReceipt("rem:demo:1", "已弹横幅", T + 25 * 60_000 + 500);
    const sum = outboxSummaryView(T + 26 * 60_000);
    assert.equal(sum.delivered, 1);
    assert.equal(sum.queued, 0);
  } finally {
    _setOutboxFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("💬 手机文字静音聊天 + 推通知入发件箱闭环 + 新增来源卡均守 local_only", () => {
  const dir = tmpDir();
  _setOutboxFileForTest(path.join(dir, "outbox.json"));
  _resetSourceCardsForTest();
  setPrivacy(false);
  const prevPet = clients.petSocket;
  try {
    registerBuiltinSourceCards();
    const cards = listSourceCards();
    const btCard = cards.find((c) => c.id === "phone.bluetooth");
    const healthCard = cards.find((c) => c.id === "wearable.health");
    const camCard = cards.find((c) => c.id === "camera.ondemand");
    assert.ok(btCard && btCard.cloudPolicy === "local_only", "蓝牙来源卡必须 local_only");
    assert.ok(healthCard && healthCard.cloudPolicy === "local_only", "健康来源卡必须 local_only");
    assert.ok(camCard && camCard.cloudPolicy === "local_only" && camCard.pauseInPrivacy === true, "按需摄像头来源卡必须 local_only 且受隐私模式管控");

    const sentToPhone: BrainToPhone[] = [];
    const fakeSession = {
      sid: "sid-chat-1",
      via: "lan",
      send: (m: BrainToPhone) => { sentToPhone.push(m); },
    } as unknown as PhoneSession;

    clients.petSocket = null;
    handlePhoneChatText(fakeSession, { type: "chat_text", text: "下午有什么安排", at: T });
    assert.equal(sentToPhone[0]?.type, "talk_state");
    assert.equal((sentToPhone[0] as Extract<BrainToPhone, { type: "talk_state" }>).state, "no_pet");

    sentToPhone.length = 0;
    const emitted: string[] = [];
    const fakePet = {
      OPEN: 1,
      readyState: 1,
      emit: (_ev: string, buf: Buffer) => { emitted.push(buf.toString("utf8")); },
    } as unknown as NonNullable<typeof clients.petSocket>;
    clients.petSocket = fakePet;

    handlePhoneChatText(fakeSession, { type: "chat_text", text: "课上悄声问一句", at: T });
    assert.equal(emitted.length, 1);
    assert.deepEqual(JSON.parse(emitted[0]), { type: "user_message", payload: { text: "课上悄声问一句" } });
    assert.equal(phoneTalk.silent, true);

    const keepText = talkSendTap(fakePet, { type: "assistant_chunk", payload: { text: "下午两点有读书会", done: true } });
    const keepAudio = talkSendTap(fakePet, { type: "audio", payload: { dataB64: "AAAA", format: "audio/mpeg" } });
    assert.equal(keepText, true);
    assert.equal(keepAudio, false, "静音文字模式下电脑端不播声音");
    assert.equal(sentToPhone.filter((m) => m.type === "talk_text").length, 1);
    assert.equal(sentToPhone.filter((m) => m.type === "talk_audio").length, 0, "静音文字模式下手机端也不播声音");
    phoneTalkClosed(fakeSession);

    const noticeId = "notice:demo:umbrella";
    const pushed = pushPhoneNotice("待会可能下雨，记得带伞", "桌宠", () => [{ send: (m) => sentToPhone.push(m) }], { id: noticeId, kind: "inform" });
    assert.equal(pushed, true);
    assert.equal(outboxSummaryView(T).sent, 1);
    onNoticeShown(noticeId, T + 500, "已弹横幅");
    assert.equal(outboxSummaryView(T + 1000).delivered, 1);

    const view = buildRuntimeDevicesView(T);
    assert.ok(view.cards.length >= 5);
    assert.equal(typeof view.ambientReady, "boolean");
  } finally {
    clients.petSocket = prevPet;
    phoneTalk.out = null;
    phoneTalk.sid = "";
    phoneTalk.until = 0;
    phoneTalk.silent = false;
    _resetSourceCardsForTest();
    _setOutboxFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("📷 按需手机摄像头看一眼：隐私模式硬拦截、空图/大图校验与正常单帧回复", async () => {
  setPrivacy(false);
  try {
    const replies: string[] = [];
    setPrivacy(true);
    const blocked = await handlePhoneCameraLook(
      { mime: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), prompt: "这是什么" },
      (t) => replies.push(t),
    );
    assert.equal(blocked.ok, false);
    assert.match(replies[0], /隐私模式/);

    setPrivacy(false);
    replies.length = 0;
    let capturedPrompt = "";
    const okRes = await handlePhoneCameraLook(
      { mime: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), prompt: "纸上写的日期" },
      (t) => replies.push(t),
      {
        analyze: async (_url, label, opts) => {
          assert.match(label, /手机摄像头/);
          assert.equal(opts.cameraVia, "phone");
          capturedPrompt = opts.prompt ?? "";
          return {
            summary: "桌面上有一张打印的通知单",
            activity: "",
            text: "截止时间：11月28日 18:00",
            facts: ["纸张上方印有通知标题"],
            uncertainties: ["右下角印章较模糊"],
            sensitive: false,
            sourceLabel: label,
            analyzedAt: new Date(T).toISOString(),
            expiresAt: new Date(T + 600_000).toISOString(),
          };
        },
      },
    );
    assert.equal(okRes.ok, true);
    assert.equal(capturedPrompt, "纸上写的日期");
    assert.match(replies[0], /打印的通知单/);
    assert.match(replies[0], /11月28日/);
    assert.match(replies[0], /拿不准/);
    assert.equal(formatCameraLookReply({ summary: "纯画面", text: "", uncertainties: [] }), "纯画面");
  } finally {
    setPrivacy(false);
  }
});

test("⌚ 独立手表直连穿戴传感摘要：心率/血氧/腕温/佩戴检测/气压/电量合入与隐私隐藏", () => {
  const dir = tmpDir();
  _resetHealthForTest();
  _setHealthFileForTest(path.join(dir, "watch-health.json"));
  setPrivacy(false);
  try {
    const res = handlePhoneHealth({
      heartRate: { bpm: 74, atMs: T },
      spo2Pct: 98,
      wristTempC: 35.6,
      onWrist: true,
      pressureHpa: 1012.4,
      batteryPct: 84,
      source: "Demo Watch",
      at: T,
    }, T);
    assert.ok(res);
    const v = healthSummaryView(T + 1000, false);
    assert.equal(v.configured, true);
    assert.equal(v.heartRateBpm, 74);
    assert.equal(v.spo2Pct, 98);
    assert.equal(v.wristTempC, 35.6);
    assert.equal(v.onWrist, true);
    assert.equal(v.pressureHpa, 1012.4);
    assert.equal(v.watchBatteryPct, 84);
    assert.equal(v.source, "Demo Watch");

    handlePhoneHealth({ spo2Pct: 120, wristTempC: 99, batteryPct: -5, at: T + 2000 }, T + 2000);
    const afterBad = healthSummaryView(T + 3000, false);
    assert.equal(afterBad.spo2Pct, 98);
    assert.equal(afterBad.wristTempC, 35.6);
    assert.equal(afterBad.watchBatteryPct, 84);

    setPrivacy(true);
    const hidden = healthSummaryView(T + 4000);
    assert.equal(hidden.configured, false);
    assert.equal(hidden.spo2Pct, null);
    assert.equal(hidden.onWrist, null);
  } finally {
    setPrivacy(false);
    _resetHealthForTest();
  }
});

test("⌚ 手表充电覆盖误佩戴 + 14 天个人基线 + HRV 压力分 + 体动睡眠接通 restWindow", () => {
  const dir = tmpDir();
  _resetHealthForTest();
  _setHealthFileForTest(path.join(dir, "watch-hrv-sleep.json"));
  setPrivacy(false);
  try {
    const d1 = T - 2 * 86_400_000;
    const d2 = T - 1 * 86_400_000;
    handlePhoneHealth({
      onWrist: true, charging: false, activityState: "still", stillMin: 8,
      heartRate: { bpm: 64, atMs: d1 }, hrv: { rmssdMs: 54, sdnnMs: 62, hrBpm: 64, quality: 0.85, validBeats: 32, atMs: d1 },
      wristTempC: 35.1, source: "Demo Watch", at: d1,
    }, d1);
    handlePhoneHealth({
      onWrist: true, charging: false, activityState: "still", stillMin: 10,
      heartRate: { bpm: 66, atMs: d2 }, hrv: { rmssdMs: 50, sdnnMs: 58, hrBpm: 66, quality: 0.88, validBeats: 35, atMs: d2 },
      wristTempC: 35.3, source: "Demo Watch", at: d2,
    }, d2);
    handlePhoneHealth({
      onWrist: true, charging: false, activityState: "still", stillMin: 12,
      heartRate: { bpm: 65, atMs: T - 3600_000 }, hrv: { rmssdMs: 52, sdnnMs: 60, hrBpm: 65, quality: 0.9, validBeats: 36, atMs: T - 3600_000 },
      wristTempC: 35.2, source: "Demo Watch", at: T - 3600_000,
    }, T - 3600_000);

    const calm = healthSummaryView(T - 3500_000, false);
    assert.equal(calm.baseline.sampleDays, 3);
    assert.equal(calm.baseline.rmssdMs, 52);
    assert.equal(calm.baseline.restingBpm, 65);
    assert.equal(calm.stressLevel, "平稳");

    handlePhoneHealth({
      onWrist: true, charging: false, activityState: "still", stillMin: 4,
      heartRate: { bpm: 92, atMs: T }, hrv: { rmssdMs: 18, sdnnMs: 24, hrBpm: 92, quality: 0.82, validBeats: 42, atMs: T },
      source: "Demo Watch", at: T,
    }, T);
    const stressed = healthSummaryView(T + 1000, false);
    assert.equal(stressed.stressLevel, "偏高");
    assert.ok((stressed.stressScore ?? 0) >= 75);

    handlePhoneHealth({
      onWrist: true, charging: true, plugged: "usb", batteryPct: 70,
      heartRate: { bpm: 120, atMs: T + 5000 }, at: T + 5000,
    }, T + 5000);
    const ch = healthSummaryView(T + 6000, false);
    assert.equal(ch.charging, true);
    assert.equal(ch.plugged, "usb");
    assert.equal(ch.onWrist, false);
    assert.equal(ch.activityState, "charging");
    assert.equal(ch.stillMin, 0);

    const sleepStart = T - 90 * 60_000;
    const sleepEnd = T - 40 * 60_000;
    const nextState = handlePhoneHealth({
      sleep: [{ startMs: sleepStart, endMs: sleepEnd, source: "watch_actigraphy" }],
      at: T + 7000,
    }, T + 7000);
    assert.ok(nextState);
    const j = judgeHealthRest(nextState, sleepStart + 5 * 60_000, sleepEnd - 5 * 60_000);
    assert.ok(j);
    assert.equal(j.verdict, "rest");
    assert.equal(j.source, "手表体动");

    setPrivacy(true);
    const priv = healthSummaryView(T + 8000);
    assert.equal(priv.configured, false);
    assert.equal(priv.charging, null);
    assert.equal(priv.hrvRmssdMs, null);
    assert.equal(priv.stressScore, null);
    assert.equal(priv.baseline.sampleDays, 0);
  } finally {
    setPrivacy(false);
    _resetHealthForTest();
  }
});

test("⌚ 手表体征接入多层级信号：在场(person)/观测层/处境证据/此刻快照/对话背景/主动关心，且严格守隐私与不猜不在", () => {
  const dir = tmpDir();
  _resetHealthForTest();
  clearPresenceSources();
  _setHealthFileForTest(path.join(dir, "watch-signals.json"));
  setPrivacy(false);
  try {
    startHealthSignals();

    const activeState = handlePhoneHealth({
      onWrist: true, charging: false, activityState: "active", stillMin: 0,
      heartRate: { bpm: 108, atMs: T }, restingBpm: 64,
      wristTempC: 35.4, batteryPct: 80, source: "Demo Watch", at: T,
    }, T)!;
    assert.equal(readWatchPresence(activeState, T + 5_000)?.presence, "active");
    assert.equal(readPresence(T + 5_000).presence, "active");
    assert.equal(readPresence(T + 5_000).source, "手表");
    const obs = readWatchObservation(activeState, T + 5_000);
    assert.equal(obs.length, 1);
    assert.equal(obs[0].basis, "watch");
    assert.equal(obs[0].value, "在活动");
    assert.ok(readObservations(T + 5_000, { subject: "owner", kind: "activity" }).some((o) => o.source === "手表"));

    const ev = collectEvidence(T + 5_000, "上网").evidence.find((e) => e.source === "手表体征");
    assert.ok(ev && ev.device === "手表" && ev.claim.includes("正在活动") && ev.claim.includes("108 bpm"));

    const snap = readNowSnapshot(T + 5_000, { privacyEnabled: false });
    assert.equal(snap.health?.fresh, true);
    assert.equal(snap.health?.heartRateBpm, 108);
    assert.equal(snap.health?.activityState, "active");

    const stillState = handlePhoneHealth({
      onWrist: true, charging: false, activityState: "still", stillMin: 95,
      heartRate: { bpm: 72, atMs: T + 60_000 }, batteryPct: 60,
      source: "Demo Watch", at: T + 60_000,
    }, T + 60_000)!;
    assert.equal(readWatchPresence(stillState, T + 65_000), null, "静止不强判 active/idle");
    assert.equal(readWatchObservation(stillState, T + 65_000).length, 0, "静坐不污染活动观测");
    assert.equal(watchCareCue(T + 65_000, false)?.kind, "sedentary");
    const ctxStill = healthContextLine(T + 65_000, "今天好累", false);
    assert.match(ctxStill, /连续静止约 95 分钟/);
    assert.match(ctxStill, /心率 72 bpm/);

    handlePhoneHealth({
      onWrist: true, charging: false, activityState: "still", stillMin: 95,
      heartRate: { bpm: 94, atMs: T + 120_000 },
      hrv: { rmssdMs: 16, sdnnMs: 22, hrBpm: 94, quality: 0.9, validBeats: 40, atMs: T + 120_000 },
      source: "Demo Watch", at: T + 120_000,
    }, T + 120_000);
    assert.equal(watchCareCue(T + 125_000, false)?.kind, "high_stress");
    assert.match(watchHealthEvidence(T + 125_000, false)[0]?.claim ?? "", /压力偏高/);

    const chargeState = handlePhoneHealth({
      onWrist: true, charging: true, plugged: "usb", batteryPct: 12,
      heartRate: { bpm: 100, atMs: T + 180_000 }, at: T + 180_000,
    }, T + 180_000)!;
    assert.equal(readWatchPresence(chargeState, T + 185_000), null, "充电中=不知道，绝不判不在");
    assert.equal(watchCareCue(T + 185_000, false), null, "充电中不弹低电量/久坐/高压关心");
    assert.match(watchHealthEvidence(T + 185_000, false)[0]?.claim ?? "", /充电/);

    handlePhoneHealth({
      onWrist: true, charging: false, plugged: "none", activityState: "light", stillMin: 0,
      batteryPct: 12, at: T + 240_000,
    }, T + 240_000);
    assert.deepEqual(watchCareCues(T + 245_000, false).map((c) => c.kind), ["high_stress", "low_battery"]);
    handlePhoneHealth({
      onWrist: true, charging: false, plugged: "none", activityState: "light", stillMin: 0,
      heartRate: { bpm: 68, atMs: T + 250_000 },
      hrv: { rmssdMs: 52, sdnnMs: 60, hrBpm: 68, quality: 0.9, validBeats: 36, atMs: T + 250_000 },
      batteryPct: 12, at: T + 250_000,
    }, T + 250_000);
    assert.equal(watchCareCue(T + 255_000, false)?.kind, "low_battery");

    setPrivacy(true);
    assert.equal(readPresence(T + 255_000).presence, "unknown");
    assert.equal(watchHealthEvidence(T + 255_000).length, 0);
    assert.equal(healthContextLine(T + 255_000, "我心率多少"), "");
    assert.equal(watchCareCue(T + 255_000), null);
    assert.equal(readNowSnapshot(T + 255_000, { privacyEnabled: true }).health, null);
  } finally {
    setPrivacy(false);
    clearPresenceSources();
    _resetHealthForTest();
  }
});

test("⌚ 个人日常心率基线：学习期不拿通用标准报警，5 天收敛后按本人偏高常态判定异常且同日 10 分钟节流防刷屏失真", () => {
  const dir = tmpDir();
  _resetHealthForTest();
  _setHealthFileForTest(path.join(dir, "watch-personal-hr-baseline.json"));
  setPrivacy(false);
  try {
    for (let day = 2; day >= 0; day--) {
      const base = T - day * 86_400_000 - 3 * 3_600_000;
      for (let i = 0; i < 4; i++) {
        const at = base + i * 20 * 60_000;
        const bpm = [92, 108, 118, 124][i];
        handlePhoneHealth({
          onWrist: true, charging: false, activityState: "light",
          heartRate: { bpm, atMs: at },
          hrv: { rmssdMs: 35, sdnnMs: 48, hrBpm: bpm, quality: 0.85, validBeats: 40, atMs: at },
          source: "Demo Watch", at,
        }, at);
      }
    }
    const learning = healthSummaryView(T - 10 * 60_000, false);
    assert.equal(learning.baseline.hrBaselineReady, false, "前 3 天仍在学习基线");
    assert.equal(isHeartRateElevated(learning), false, "基线学习期绝不判心率异常");
    assert.equal(learning.stressLevel, "平稳", "日常偏高心率配合正常个人 HRV 不应被强推成偏紧/偏高");
    const passiveLearning = healthContextLine(T - 10 * 60_000, "", false);
    assert.doesNotMatch(passiveLearning, /心率/, "非提问场景在基线学习期不主动塞裸心率数字");
    const askedLearning = healthContextLine(T - 10 * 60_000, "我心率高吗", false);
    assert.match(askedLearning, /心率 124 bpm.*基线还在收集/, "主人主动问心率时照实汇报并说明基线在收集中");

    const now5 = T + 2 * 86_400_000;
    for (let day = 1; day <= 2; day++) {
      const base = T + day * 86_400_000 - 5 * 3_600_000;
      for (let i = 0; i < 6; i++) {
        const at = base + i * 20 * 60_000;
        const bpm = [86, 102, 112, 118, 122, 124][i];
        handlePhoneHealth({
          onWrist: true, charging: false, activityState: "light",
          heartRate: { bpm, atMs: at },
          source: "Demo Watch", at,
        }, at);
      }
    }
    const beforeBurst = healthSummaryView(now5 - 60_000, false).baseline.hrSamples;
    for (let k = 1; k <= 5; k++) {
      const at = now5 - 50_000 + k * 10_000;
      handlePhoneHealth({ onWrist: true, charging: false, activityState: "still", heartRate: { bpm: 122, atMs: at }, at }, at);
    }
    const settled = healthSummaryView(now5 + 5_000, false);
    assert.equal(settled.baseline.hrBaselineReady, true);
    assert.ok(settled.baseline.hrSamples <= beforeBurst + 1, "同日 10 分钟内高频心率上报应节流");
    assert.equal(isHeartRateElevated(settled), false, "122 bpm 落在本人常态区间内，不报警");
    assert.doesNotMatch(healthContextLine(now5 + 5_000, "", false), /心率/, "本人常态心率不注入主动发言背景");

    handlePhoneHealth({
      onWrist: true, charging: false, activityState: "still",
      heartRate: { bpm: 144, atMs: now5 + 15 * 60_000 },
      at: now5 + 15 * 60_000,
    }, now5 + 15 * 60_000);
    const spiked = healthSummaryView(now5 + 15 * 60_000 + 5_000, false);
    assert.equal(isHeartRateElevated(spiked), true, "显著超出本人日常上沿才判定异常偏高");
    assert.match(healthContextLine(now5 + 15 * 60_000 + 5_000, "", false), /心率 144 bpm/);

    const climbAt = now5 + 30 * 60_000;
    handlePhoneHealth({
      onWrist: true, charging: false, activityState: "light",
      motionHint: "climbing", cadenceSpm: 72, altitudeDeltaM: 4.2,
      heartRate: { bpm: 144, atMs: climbAt },
      at: climbAt,
    }, climbAt);
    const climbing = healthSummaryView(climbAt + 5_000, false);
    assert.equal(isHeartRateElevated(climbing, climbAt + 5_000), false, "刚爬楼的心率升高不应误报异常");
    assert.match(watchHealthEvidence(climbAt + 5_000, false)[0]?.claim ?? "", /爬升/);

    assert.equal(classifyLightEnv(2), "dark");
    assert.equal(classifyLightEnv(120), "indoor");
    assert.equal(classifyLightEnv(4000), "outdoor");
    const darkAt = now5 + 60 * 60_000;
    handlePhoneHealth({
      onWrist: true, charging: false, activityState: "still", stillMin: 95,
      ambientLux: 2, ambientLuxAt: darkAt, batteryPct: 12,
      at: darkAt,
    }, darkAt);
    assert.equal(isLightsOutResting(darkAt + 10_000, false), true);
    assert.equal(watchCareCues(darkAt + 10_000, false).length, 0, "熄灯休息时不弹久坐和低电量打扰");

    const brightAt = now5 + 90 * 60_000;
    handlePhoneHealth({
      onWrist: true, charging: false, activityState: "still", stillMin: 95,
      ambientLux: 180, ambientLuxAt: brightAt, batteryPct: 80,
      lastSigMotionAt: brightAt - 30_000,
      lastWristTiltAt: brightAt - 20_000,
      at: brightAt,
    }, brightAt);
    assert.equal(watchCareCues(brightAt + 5_000, false).some((c) => c.kind === "sedentary"), false, "刚触发大幅移动应立刻解除久坐提醒");
    const tiltPresence = readWatchPresence({
      ...handlePhoneHealth({ onWrist: true, charging: false, activityState: "still", lastWristTiltAt: brightAt, at: brightAt }, brightAt)!,
    }, brightAt + 10_000);
    assert.equal(tiltPresence?.presence, "active");

    const tempAt = now5 + 120 * 60_000;
    for (let d = 0; d < 3; d++) {
      handlePhoneHealth({ onWrist: true, charging: false, wristTempC: 32.0, wristAmbTempC: 26.0, at: tempAt - (3 - d) * 30 * 60_000 }, tempAt - (3 - d) * 30 * 60_000);
    }
    handlePhoneHealth({ onWrist: true, charging: false, activityState: "still", wristTempC: 30.8, wristBodyTempC: 24.5, wristAmbTempC: 18.0, at: tempAt }, tempAt);
    const vTemp = healthSummaryView(tempAt + 5_000, false);
    assert.equal(vTemp.wristAmbTempC, 18.0);
    assert.equal(vTemp.wristTempDeltaC, 12.8);
    assert.doesNotMatch(healthContextLine(tempAt + 5_000, "", false), /腕温/, "冷环境降温不误报低温提醒");
    assert.match(healthContextLine(tempAt + 5_000, "我腕温多少", false), /环参 18/);

    const blocked = canEvaluateBanter({
      now: brightAt, latestAtMs: brightAt - 5_000, privacyOn: false,
      inGame: false, busyTalking: false, lastEvalAt: 0, history: [], bufferChars: 30,
      mode: "normal", motionQuiet: true,
    });
    assert.equal(blocked.ok, false);
  } finally {
    setPrivacy(false);
    clearPresenceSources();
    _resetHealthForTest();
  }
});

test("🧩 DeviceManifest 自描述接入：同步进统一设备卡、心跳上线与超时回落、高危自动硬地板、能力路由与回环 HTTP 安全", async () => {
  const http = await import("node:http");
  const {
    _resetDeviceManifestsForTest,
    deviceTelemetrySummary,
    findDevicesByCapability,
    handleDeviceHttpRequest,
    ingestDeviceTelemetry,
    loadSavedDeviceManifests,
    pickDeliveryDevice,
    registerDeviceManifest,
  } = await import("./manifest");

  const dir = tmpDir();
  const manifestPath = path.join(dir, "device-manifests.json");
  _resetDeviceManifestsForTest(manifestPath);
  setPrivacy(false);
  const t0 = Date.UTC(2026, 11, 9, 12, 0, 0);

  try {
    const lamp = registerDeviceManifest({
      id: "iot.demo.desk_lamp",
      name: "示例书桌台灯",
      brand: "DemoHome",
      location: "书桌",
      category: "iot",
      reachability: "home_hub",
      inputs: [
        { id: "power", kind: "state", label: "开关" },
        { id: "brightness", kind: "ambient_light", label: "亮度", unit: "%" },
      ],
      outputs: [{ channel: "ambient_light", intrusiveness: "silent", note: "暖光柔闪提示" }],
      actions: [
        { id: "read_state", name: "读取台灯状态", kind: "read" },
        { id: "set_brightness", name: "调节亮度", kind: "write", readbackAction: "device_control", paramsSchema: { level: { type: "number", min: 1, max: 100, required: true } } },
      ],
    }, { now: t0 });
    assert.ok(lamp);

    const dock = registerDeviceManifest({
      id: "iot.demo.power_dock",
      name: "示例桌面充电站",
      brand: "DemoPower",
      location: "书桌",
      category: "iot",
      reachability: "vendor_cloud",
      inputs: [{ id: "total_w", kind: "power", label: "总功率", unit: "W" }],
      outputs: [],
      actions: [{ id: "read_power", name: "读取实时功率", kind: "read" }],
      staleAfterMs: 60_000,
    }, { now: t0 });
    assert.ok(dock);

    const lock = registerDeviceManifest({
      id: "iot.demo.door_lock",
      name: "示例智能门锁",
      category: "iot",
      reachability: "home_hub",
      inputs: [],
      outputs: [],
      actions: [{ id: "unlock_door", name: "开锁", kind: "write", safety: "normal" }],
    }, { now: t0 });
    assert.ok(lock);
    assert.equal(lock!.actions[0].safety, "hard_floor", "高危门锁写动作必须自动升级为 hard_floor，忽略调用方传入的 normal");

    assert.equal(inspectAllDeviceCards(t0).find((c) => c.id === "iot.demo.desk_lamp")?.state, "offline");
    assert.deepEqual(findDevicesByCapability({ outputChannel: "ambient_light" }, t0), []);

    const tel1 = ingestDeviceTelemetry({ deviceId: "iot.demo.desk_lamp", readings: { power: "on", brightness: 65 }, via: "局域网", at: t0 }, t0);
    assert.equal(tel1.ok, true);
    const tel2 = ingestDeviceTelemetry({ deviceId: "iot.demo.power_dock", readings: { total_w: 68.5 }, at: t0 }, t0);
    assert.equal(tel2.ok, true);

    assert.equal(inspectAllDeviceCards(t0 + 5_000).find((c) => c.id === "iot.demo.desk_lamp")?.state, "online");
    assert.deepEqual(findDevicesByCapability({ inputKind: "power" }, t0 + 5_000).map((d) => d.id), ["iot.demo.power_dock"]);
    const silentPick = pickDeliveryDevice({ intrusiveness: "silent", atDesk: true, now: t0 + 5_000 });
    assert.equal(silentPick?.deviceId, "iot.demo.desk_lamp");
    assert.equal(silentPick?.channel, "ambient_light");
    assert.ok(deviceTelemetrySummary(t0 + 5_000).some((l) => l.includes("示例桌面充电站（书桌）：总功率 68.5W")));

    assert.equal(inspectAllDeviceCards(t0 + 65_000).find((c) => c.id === "iot.demo.power_dock")?.state, "offline");

    setPrivacy(true);
    assert.equal(ingestDeviceTelemetry({ deviceId: "iot.demo.power_dock", readings: { total_w: 50 } }, t0 + 10_000).ok, false);
    assert.equal(ingestDeviceTelemetry({ deviceId: "iot.demo.desk_lamp", readings: { brightness: 40 } }, t0 + 10_000).ok, true);
    setPrivacy(false);

    _resetDeviceManifestsForTest(manifestPath);
    assert.equal(loadSavedDeviceManifests(), 3);
    assert.equal(inspectAllDeviceCards(t0 + 10_000).find((c) => c.id === "iot.demo.desk_lamp")?.state, "offline");

    const srv = http.createServer((req, res) => {
      void handleDeviceHttpRequest(req, res, t0 + 20_000).then((handled) => {
        if (!handled && !res.writableEnded) { res.statusCode = 404; res.end(); }
      });
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const port = (srv.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;
    try {
      const rEval = await fetch(`${base}/api/devices/evaluate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId: "iot.demo.door_lock", actionId: "unlock_door", allowAutoWrite: true, ownerGrantedDevice: true }),
      });
      assert.equal(rEval.status, 200);
      const jEval = await rEval.json() as { ok: boolean; decision: string };
      assert.equal(jEval.decision, "floor", "门锁即使传 allowAutoWrite 也必须判为硬地板");

      const rSt = await fetch(`${base}/api/devices/status`);
      assert.equal(rSt.status, 200);
      const jSt = await rSt.json() as { ok: boolean; manifests: unknown[] };
      assert.equal(jSt.manifests.length, 3);

      const rEvil = await fetch(`${base}/api/devices/status`, { headers: { Origin: "https://evil.example" } });
      assert.equal(rEvil.status, 403);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  } finally {
    setPrivacy(false);
    _resetDeviceManifestsForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
