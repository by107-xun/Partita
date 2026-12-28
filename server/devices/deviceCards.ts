import type { RuntimeDeviceCardView } from "../../shared/protocol";
import { mcpCapabilities, mcpServerStates, type McpCapability, type McpServerState } from "../mcp/McpRegistry";
import { PROBED_FRESH_MS } from "../ownerState";
import { pairedPhones } from "../phone/pairing";
import { relayState } from "../phone/relayLink";
import { livePhoneSessions, liveWatchSessions } from "../phone/session";
import { privacyOn } from "../privacy";
import { envState } from "../state/envState";
import { getActiveEdgeBridge } from "../edge/bridge";
import { lastCameraLook } from "../vision";
import { phoneBluetoothView } from "./bluetooth";
import { HEALTH_FRESH_MS, healthSummaryView } from "./health";

export type DeviceCategory = "pc" | "phone" | "wearable" | "glasses" | "camera" | "iot";
export type DevicePowerTier = 1 | 2 | 3 | 4;
export type DevicePairing = "local" | "phone_envelope" | "mcp" | "external_script" | "none";
export type DeviceReachability = "local_pc" | "lan_or_relay" | "vendor_cloud" | "home_hub";
export type DeviceOnlineState = "online" | "standby" | "offline" | "unpaired";
export type DeliveryChannel = "voice" | "bubble" | "notification" | "vibrate" | "hud_line" | "card" | "ambient_light";
export type DeliveryReplyCapability = "voice" | "tap" | "nod" | "text" | "none";

export const HARD_FLOOR_DEVICE_RE = /(门锁|智能锁|开锁|解锁|lock|unlock|燃气|煤气|阀门|gas|valve|总闸|断路器|breaker|安防|布防|撤防|alarm|security|摄像头|camera|付款|支付|转账|pay|payment)/i;

export interface DeviceActionSpec {
  id: string;
  name: string;
  kind: "read" | "write";
  safety: "normal" | "hard_floor";
  readbackAction?: string;
  mcpToolId?: string;
}

export interface DeviceDeliverySpec {
  channels: readonly DeliveryChannel[];
  replyModes: readonly DeliveryReplyCapability[];
  supportsAmbient: boolean;
}

export interface DevicePresenceProof {
  how: string;
  scope: "device" | "person" | "none";
}

export interface DeviceProbeResult {
  state: DeviceOnlineState;
  via?: string;
  detail: string;
  lastAt?: number;
}

export interface DeviceCard {
  id: string;
  name: string;
  category: DeviceCategory;
  powerTier: DevicePowerTier;
  pairing: DevicePairing;
  reachability: DeviceReachability;
  sources: readonly string[];
  delivery: DeviceDeliverySpec;
  actions: readonly DeviceActionSpec[];
  presenceProof: DevicePresenceProof;
  probe: (now: number) => DeviceProbeResult;
}

const staticCards = new Map<string, DeviceCard>();

export function registerDeviceCard(card: DeviceCard): () => void {
  if (!card.id.trim()) throw new Error("设备卡 id 不能为空");
  staticCards.set(card.id, card);
  return () => {
    if (staticCards.get(card.id) === card) staticCards.delete(card.id);
  };
}

export function getDeviceCard(id: string): DeviceCard | undefined {
  return staticCards.get(id) ?? buildMcpDeviceCards().find((c) => c.id === id);
}

export function buildMcpDeviceCards(
  servers: readonly McpServerState[] = mcpServerStates(),
  caps: readonly McpCapability[] = mcpCapabilities(),
): DeviceCard[] {
  const byServer = new Map<string, McpCapability[]>();
  for (const c of caps) {
    const arr = byServer.get(c.serverId) ?? [];
    arr.push(c);
    byServer.set(c.serverId, arr);
  }
  return servers.map((sv) => {
    const tools = byServer.get(sv.id) ?? [];
    const actions: DeviceActionSpec[] = tools.map((t) => {
      const isWrite = t.risk === "act";
      const isHardFloor = isWrite && (t.destructive || HARD_FLOOR_DEVICE_RE.test(`${sv.id} ${sv.serverName} ${t.toolName} ${t.name} ${t.description}`));
      return {
        id: t.toolName,
        name: t.name,
        kind: isWrite ? "write" : "read",
        safety: isHardFloor ? "hard_floor" : "normal",
        ...(isWrite ? { readbackAction: isHardFloor ? undefined : "device_control" } : {}),
        mcpToolId: t.id,
      };
    });
    const isHub = /home.?assistant|hass|mihome|mijia|iot|mqtt|hue|smart/i.test(`${sv.id} ${sv.serverName}`);
    return {
      id: `mcp:${sv.id}`,
      name: sv.serverName || `MCP 设备 (${sv.id})`,
      category: "iot",
      powerTier: 4,
      pairing: "mcp",
      reachability: isHub ? "home_hub" : "local_pc",
      sources: [],
      delivery: { channels: [], replyModes: ["none"], supportsAmbient: false },
      actions,
      presenceProof: { how: "不直接证明人在", scope: "none" },
      probe: (now) => ({
        state: sv.connected ? "online" : "offline",
        via: "MCP",
        detail: sv.connected ? `${sv.toolCount} 个能力（${sv.note || "已连"}）` : (sv.note || "未连接"),
        lastAt: sv.connected ? now : 0,
      }),
    };
  });
}

export function listDeviceCards(): DeviceCard[] {
  return [...staticCards.values(), ...buildMcpDeviceCards()];
}

export function evaluateDeviceCard(card: DeviceCard, now = Date.now()): RuntimeDeviceCardView {
  let probed: DeviceProbeResult;
  try {
    probed = card.probe(now);
  } catch {
    probed = { state: "offline", detail: "状态探针异常", lastAt: 0 };
  }
  let readActions = 0;
  let writeActions = 0;
  let hardFloorActions = 0;
  for (const a of card.actions) {
    if (a.kind === "read") readActions++;
    else {
      writeActions++;
      if (a.safety === "hard_floor") hardFloorActions++;
    }
  }
  return {
    id: card.id,
    name: card.name,
    category: card.category,
    state: probed.state,
    ...(probed.via ? { via: probed.via } : {}),
    detail: probed.detail,
    powerTier: card.powerTier,
    pairing: card.pairing,
    reachability: card.reachability,
    sources: [...card.sources],
    deliveryChannels: [...card.delivery.channels],
    replyModes: [...card.delivery.replyModes],
    supportsAmbient: card.delivery.supportsAmbient,
    readActions,
    writeActions,
    hardFloorActions,
    presenceHow: card.presenceProof.how,
    lastAt: Number(probed.lastAt) || 0,
  };
}

export function inspectAllDeviceCards(now = Date.now()): RuntimeDeviceCardView[] {
  registerBuiltinDeviceCards();
  return listDeviceCards().map((c) => evaluateDeviceCard(c, now));
}

export function canEnableAmbientMode(cards: readonly Pick<RuntimeDeviceCardView, "supportsAmbient" | "state">[]): boolean {
  return cards.some((c) => c.supportsAmbient && c.state === "online");
}

let builtinsRegistered = false;

export function registerBuiltinDeviceCards(): void {
  if (builtinsRegistered) return;
  builtinsRegistered = true;

  registerDeviceCard({
    id: "pc.local",
    name: "本机电脑",
    category: "pc",
    powerTier: 4,
    pairing: "local",
    reachability: "local_pc",
    sources: ["pc.window", "pc.audio", "pc.mic", "pc.screen", "wechat.chat"],
    delivery: {
      channels: ["voice", "bubble", "card"],
      replyModes: ["voice", "tap", "text"],
      supportsAmbient: false,
    },
    actions: [
      { id: "files_read", name: "查本机文件索引", kind: "read", safety: "normal" },
      { id: "look_screen", name: "看此刻屏幕", kind: "read", safety: "normal" },
      { id: "deliver_folder", name: "任务文件夹产出文件", kind: "write", safety: "normal", readbackAction: "deliver_folder" },
      { id: "open_app", name: "打开应用或网站", kind: "write", safety: "normal", readbackAction: "file_write" },
    ],
    presenceProof: { how: "键鼠活动与前台窗口", scope: "device" },
    probe: (now) => {
      const fresh = envState.envUpdatedAt > 0 && now - envState.envUpdatedAt <= PROBED_FRESH_MS;
      return {
        state: "online",
        via: "本机",
        detail: fresh ? `键鼠空闲 ${Math.round(envState.envIdleSec)} 秒` : "大脑运行中（前台未刷新）",
        lastAt: envState.envUpdatedAt || now,
      };
    },
  });

  registerDeviceCard({
    id: "phone.paired",
    name: "配对手机",
    category: "phone",
    powerTier: 3,
    pairing: "phone_envelope",
    reachability: "lan_or_relay",
    sources: ["phone.usage", "phone.where", "phone.steps", "phone.calendar", "phone.mic", "phone.notify", "phone.bluetooth"],
    delivery: {
      channels: ["notification", "voice", "card"],
      replyModes: ["voice", "tap", "text"],
      supportsAmbient: false,
    },
    actions: [
      { id: "read_calendar", name: "读取手机系统日历（只读）", kind: "read", safety: "normal" },
      { id: "push_notice", name: "推送手机提醒通知", kind: "write", safety: "normal", readbackAction: "send_reminder" },
    ],
    presenceProof: { how: "亮屏与前台 App（灭屏说不知道）", scope: "person" },
    probe: () => {
      const phones = pairedPhones();
      if (!phones.length) return { state: "unpaired", detail: "尚未配对手机", lastAt: 0 };
      const live = livePhoneSessions().filter((s) => !s.closed);
      if (live.length) {
        const latest = live.reduce((a, b) => (b.lastSeenAt > a.lastSeenAt ? b : a));
        const via = latest.via === "lan" ? "家里直连" : "经服务器中转";
        return {
          state: "online",
          via,
          detail: `${latest.phone.name} 在线（${via}）`,
          lastAt: latest.lastSeenAt,
        };
      }
      const cloudPhones = getActiveEdgeBridge()?.cloudOnlinePhones() ?? [];
      if (cloudPhones.length) {
        const latest = cloudPhones.reduce((a, b) => (b.lastSeenAt > a.lastSeenAt ? b : a));
        return {
          state: "online",
          via: "经云端核心",
          detail: `${latest.name} 在线（经云端核心实时协同）`,
          lastAt: latest.lastSeenAt,
        };
      }
      const rState = relayState().state;
      if (rState === "online") {
        return {
          state: "standby",
          via: "中转待命",
          detail: `已配 ${phones.length} 台，当前离线（定时提醒可经中转补达）`,
          lastAt: 0,
        };
      }
      return { state: "offline", detail: `已配 ${phones.length} 台，当前未连接`, lastAt: 0 };
    },
  });

  registerDeviceCard({
    id: "wearable.band",
    name: "手表 / 手环",
    category: "wearable",
    powerTier: 2,
    pairing: "phone_envelope",
    reachability: "lan_or_relay",
    sources: ["wearable.health", "rest.window"],
    delivery: {
      channels: ["vibrate", "hud_line", "card", "voice"],
      replyModes: ["tap", "voice"],
      supportsAmbient: false,
    },
    actions: [
      { id: "read_health", name: "读取佩戴/充电/心率/压力(HRV)/腕温/睡眠摘要（只读）", kind: "read", safety: "normal" },
    ],
    presenceProof: { how: "手表佩戴检测(LLOB)+充电/体动与生理连接", scope: "person" },
    probe: (now) => {
      if (privacyOn()) return { state: "standby", detail: "隐私模式暂停同步", lastAt: 0 };
      const watches = liveWatchSessions();
      const bt = phoneBluetoothView(now);
      const h = healthSummaryView(now);
      const healthFresh = h.configured && h.at > 0 && now - h.at <= HEALTH_FRESH_MS;
      const wearTag = h.charging === true
        ? "充电中"
        : typeof h.onWrist === "boolean"
          ? (h.onWrist ? "佩戴中" : "已摘表")
          : "";
      const metrics = [
        wearTag,
        h.heartRateBpm ? `心率 ${h.heartRateBpm} bpm` : "",
        h.stressScore != null && h.stressLevel ? `压力 ${h.stressScore}(${h.stressLevel})` : (h.hrvRmssdMs ? `HRV ${h.hrvRmssdMs}ms` : ""),
        h.wristTempC ? `腕温 ${h.wristTempC}°C` : "",
        h.watchBatteryPct != null ? `电量 ${h.watchBatteryPct}%` : "",
      ].filter(Boolean).join(" · ");
      if (watches.length) {
        const latest = watches.reduce((a, b) => (b.lastSeenAt > a.lastSeenAt ? b : a));
        const via = latest.via === "lan" ? "手表直连" : "手表经中转";
        return {
          state: "online",
          via,
          detail: `${latest.phone.name} 在线${metrics ? `（${metrics}）` : ""}`,
          lastAt: Math.max(latest.lastSeenAt, h.at),
        };
      }
      if (bt.wearableConnected) {
        const label = bt.devices.find((d) => d.kind === "wearable")?.label || "手表/手环";
        const extra = metrics ? ` · ${metrics}` : (h.lastSleepMin ? ` · 睡眠 ${Math.round(h.lastSleepMin / 6) / 10}h` : "");
        return { state: "online", via: "手机蓝牙", detail: `已连 ${label}${extra}`, lastAt: Math.max(bt.at, h.at) };
      }
      if (healthFresh) {
        const extra = metrics || (h.lastSleepRange ? `最近睡眠 ${h.lastSleepRange}` : "已同步健康摘要");
        return { state: "standby", via: h.source || "HealthConnect", detail: extra, lastAt: h.at };
      }
      return { state: "unpaired", detail: "未检测到手表端连接、手环蓝牙或健康同步", lastAt: h.at };
    },
  });

  registerDeviceCard({
    id: "camera.face_bridge",
    name: "外部人脸库 / 摄像头桥接",
    category: "camera",
    powerTier: 4,
    pairing: "external_script",
    reachability: "local_pc",
    sources: [],
    delivery: { channels: [], replyModes: ["none"], supportsAmbient: false },
    actions: [
      { id: "sync_person_faces", name: "同步主人选定形象照片清单", kind: "write", safety: "hard_floor" },
    ],
    presenceProof: { how: "暂不启用摄像头看画面（守隐私暂放约定）", scope: "none" },
    probe: () => {
      const dir = (process.env.PARTITA_FACE_SYNC_DIR ?? "").trim();
      if (!dir) return { state: "unpaired", detail: "未启用 PARTITA_FACE_SYNC_DIR（桌宠自身不认脸）", lastAt: 0 };
      return { state: "standby", via: "本机脚本桥接", detail: "仅向外同步用户手选的人物形象照，桌宠自身不认脸", lastAt: 0 };
    },
  });

  registerDeviceCard({
    id: "camera.ondemand",
    name: "按需摄像头（电脑 / 手机）",
    category: "camera",
    powerTier: 3,
    pairing: "local",
    reachability: "lan_or_relay",
    sources: ["camera.ondemand"],
    delivery: { channels: [], replyModes: ["none"], supportsAmbient: false },
    actions: [
      { id: "camera_look", name: "按需拍单帧看一眼（不认脸、不后台录制）", kind: "read", safety: "normal" },
    ],
    presenceProof: { how: "仅主人主动拍单帧（拍完立刻关镜头，10 分钟自动清）", scope: "none" },
    probe: (now) => {
      if (privacyOn()) return { state: "standby", detail: "隐私模式已硬拦截摄像头画面", lastAt: 0 };
      const look = lastCameraLook(now);
      if (look) {
        return {
          state: "online",
          via: look.via === "phone" ? "手机镜头" : "电脑摄像头",
          detail: "刚按需看了一帧（10 分钟临时上下文，不落盘不认脸）",
          lastAt: look.at,
        };
      }
      return {
        state: "standby",
        via: "按需单帧",
        detail: "默认关闭镜头（可在控制台「👁 视觉」或手机点「给桌宠看一眼」手动拍一帧）",
        lastAt: 0,
      };
    },
  });

  registerDeviceCard({
    id: "glasses.companion",
    name: "智能眼镜（预留接入位）",
    category: "glasses",
    powerTier: 1,
    pairing: "phone_envelope",
    reachability: "lan_or_relay",
    sources: [],
    delivery: {
      channels: ["hud_line", "voice"],
      replyModes: ["voice", "nod"],
      supportsAmbient: true,
    },
    actions: [],
    presenceProof: { how: "佩戴状态（硬件未接入）", scope: "person" },
    probe: () => ({ state: "unpaired", detail: "未配对眼镜硬件（已按低功耗转发端预留设备卡与无感档契约）", lastAt: 0 }),
  });
}

export function _resetDeviceCardsForTest(): void {
  staticCards.clear();
  builtinsRegistered = false;
}
