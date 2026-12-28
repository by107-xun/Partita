import { SCENE_FRESH_MS } from "../attention/scene";
import { BLUETOOTH_FRESH_MS, phoneBluetoothView } from "../devices/bluetooth";
import { HEALTH_FRESH_MS, healthSummaryView } from "../devices/health";
import { getActiveEdgeBridge } from "../edge/bridge";
import { gmailSnapshotAt } from "../google/inbox";
import { CHANNELS } from "../observed/channels";
import { PROBED_FRESH_MS } from "../ownerState";
import { calendarLatestSyncAt } from "../phone/calendarAgenda";
import { livePhoneSessions } from "../phone/session";
import { phoneStepsView } from "../phone/steps";
import { phoneUsageNow, SCREEN_FRESH_MS } from "../phone/usage";
import { privacyOn } from "../privacy";
import { judgeRest } from "../restWindow";
import { timetable } from "../schedule/store";
import { heardInput } from "../screenrec/recorder";
import { attentionNow } from "../state/attentionNow";
import { envState } from "../state/envState";
import { lastCameraLook } from "../vision";
import { lastWechatPoll, wechatOn } from "../wechat/source";
import { currentWhere, WHERE_FRESH_MS } from "../whereNow";
import { readRoomPresence } from "./roomPresence";

export type SourceShape = "utterance" | "reading" | "artifact";

export type SourceCloudPolicy = "local_only" | "privacy_gated" | "allowed";

export type SourceDevice = "电脑" | "手机" | "穿戴" | "云端" | "—";

export type SourceScope = "device" | "person" | "world";

export type SourceHealthState = "fresh" | "stale" | "unknown" | "paused_privacy";

export interface SourceProbeReading {
  lastAt?: number;
  configured?: boolean;
  detail?: string;
}

export interface SourceCard {
  id: string;
  name: string;
  device: SourceDevice;
  shapes: readonly SourceShape[];
  scope: SourceScope;
  staleAfterMs: number;
  cloudPolicy: SourceCloudPolicy;
  pauseInPrivacy: boolean;
  retention: string;
  probe: (now: number) => SourceProbeReading;
}

export interface SourceHealthView {
  id: string;
  name: string;
  device: SourceDevice;
  shapes: SourceShape[];
  scope: SourceScope;
  cloudPolicy: SourceCloudPolicy;
  retention: string;
  state: SourceHealthState;
  lastAt: number;
  ageSec: number | null;
  detail: string;
}

export interface IngressRecord {
  sourceId: string;
  sourceName: string;
  device: SourceDevice;
  subject: "owner" | "pet" | "other" | "world";
  shape: SourceShape;
  happenedAt: number;
  receivedAt: number;
  cloudAllowed: boolean;
  confidence: number;
  summary: string;
  originRef?: string;
  ticketId?: string;
}

const cards = new Map<string, SourceCard>();

export function registerSourceCard(card: SourceCard): () => void {
  if (!card.id.trim()) throw new Error("来源卡 id 不能为空");
  if (!(card.staleAfterMs > 0) || !Number.isFinite(card.staleAfterMs)) {
    throw new Error(`来源卡 ${card.id} 的 staleAfterMs 必须为正数`);
  }
  cards.set(card.id, card);
  return () => {
    if (cards.get(card.id) === card) cards.delete(card.id);
  };
}

export function getSourceCard(id: string): SourceCard | undefined {
  return cards.get(id);
}

export function listSourceCards(): SourceCard[] {
  return [...cards.values()];
}

export function isSourceCloudAllowed(card: Pick<SourceCard, "cloudPolicy">, privacyEnabled = privacyOn()): boolean {
  if (card.cloudPolicy === "local_only") return false;
  if (privacyEnabled) return false;
  return true;
}

export function evaluateSourceHealth(
  card: SourceCard,
  now = Date.now(),
  privacyEnabled = privacyOn(),
): SourceHealthView {
  const base = {
    id: card.id,
    name: card.name,
    device: card.device,
    shapes: [...card.shapes],
    scope: card.scope,
    cloudPolicy: card.cloudPolicy,
    retention: card.retention,
  };
  if (privacyEnabled && card.pauseInPrivacy) {
    return { ...base, state: "paused_privacy", lastAt: 0, ageSec: null, detail: "隐私模式已暂停" };
  }
  let reading: SourceProbeReading;
  try {
    reading = card.probe(now) ?? {};
  } catch {
    return { ...base, state: "unknown", lastAt: 0, ageSec: null, detail: "读取探针异常（按不知道处理）" };
  }
  if (reading.configured === false) {
    return { ...base, state: "unknown", lastAt: 0, ageSec: null, detail: reading.detail || "未开启或未接入" };
  }
  const lastAt = Number(reading.lastAt) || 0;
  if (lastAt <= 0 || lastAt > now + 60_000) {
    return { ...base, state: "unknown", lastAt: 0, ageSec: null, detail: reading.detail || "暂无读数（不知道）" };
  }
  const ageMs = Math.max(0, now - lastAt);
  const ageSec = Math.round(ageMs / 1000);
  if (ageMs > card.staleAfterMs) {
    return {
      ...base,
      state: "stale",
      lastAt,
      ageSec,
      detail: reading.detail ? `${reading.detail}（已过期，按不知道处理）` : "读数已过期（按不知道处理）",
    };
  }
  return {
    ...base,
    state: "fresh",
    lastAt,
    ageSec,
    detail: reading.detail || "正常",
  };
}

export function inspectAllSources(now = Date.now(), privacyEnabled = privacyOn()): SourceHealthView[] {
  return listSourceCards().map((c) => evaluateSourceHealth(c, now, privacyEnabled));
}

export function makeIngressRecord(
  sourceId: string,
  input: {
    subject: IngressRecord["subject"];
    shape: SourceShape;
    happenedAt?: number;
    receivedAt?: number;
    confidence: number;
    summary: string;
    originRef?: string;
    ticketId?: string;
  },
  opts: { now?: number; privacyEnabled?: boolean } = {},
): IngressRecord | null {
  const card = cards.get(sourceId);
  if (!card) return null;
  if (!card.shapes.includes(input.shape)) return null;
  const now = opts.now ?? Date.now();
  const receivedAt = Number.isFinite(input.receivedAt) ? Number(input.receivedAt) : now;
  const happenedAt = Number.isFinite(input.happenedAt) ? Number(input.happenedAt) : receivedAt;
  const confidence = Math.max(0, Math.min(1, Number(input.confidence) || 0));
  const summary = String(input.summary ?? "").trim();
  if (!summary) return null;
  return {
    sourceId: card.id,
    sourceName: card.name,
    device: card.device,
    subject: input.subject,
    shape: input.shape,
    happenedAt,
    receivedAt,
    cloudAllowed: isSourceCloudAllowed(card, opts.privacyEnabled ?? privacyOn()),
    confidence,
    summary,
    ...(input.originRef ? { originRef: input.originRef } : {}),
    ...(input.ticketId ? { ticketId: input.ticketId } : {}),
  };
}

let builtinsRegistered = false;

export function registerBuiltinSourceCards(): void {
  if (builtinsRegistered) return;
  builtinsRegistered = true;

  const H = 3_600_000;

  registerSourceCard({
    id: "pc.window",
    name: "前台窗口",
    device: "电脑",
    shapes: ["reading"],
    scope: "device",
    staleAfterMs: PROBED_FRESH_MS,
    cloudPolicy: "local_only",
    pauseInPrivacy: true,
    retention: "仅内存",
    probe: () => ({
      lastAt: envState.envUpdatedAt,
      detail: envState.envCategory ? `当前归类「${envState.envCategory}」` : (envState.envLastApp ? `前台 ${envState.envLastApp}` : ""),
    }),
  });

  registerSourceCard({
    id: "pc.audio",
    name: "电脑声音",
    device: "电脑",
    shapes: ["reading", "utterance"],
    scope: "device",
    staleAfterMs: 3 * 60_000,
    cloudPolicy: "local_only",
    pauseInPrivacy: true,
    retention: "音频滚动 6 小时，转写留本机 90 天",
    probe: (now) => {
      const h = heardInput(now);
      return h ? { lastAt: h.updatedAt, detail: h.label } : { lastAt: 0, detail: "此刻无持续出声程序" };
    },
  });

  registerSourceCard({
    id: "pc.mic",
    name: "电脑麦克风",
    device: "电脑",
    shapes: ["utterance"],
    scope: "person",
    staleAfterMs: 10 * 60_000,
    cloudPolicy: "local_only",
    pauseInPrivacy: true,
    retention: "旁人句留 people.db，隐私模式零写入",
    probe: (now) => {
      const room = readRoomPresence(now);
      return {
        lastAt: room.updatedAt,
        detail: room.participants.length
          ? `屋里有 ${room.participants.length} 位旁人`
          : (room.othersPresent ? "刚听见旁边有人说话" : "安静"),
      };
    },
  });

  registerSourceCard({
    id: "pc.screen",
    name: "屏幕画面",
    device: "电脑",
    shapes: ["artifact"],
    scope: "device",
    staleAfterMs: CHANNELS.screen.freshness.staleAfterMs,
    cloudPolicy: "local_only",
    pauseInPrivacy: true,
    retention: "关键帧滚动 6 小时，要点留见闻库",
    probe: () => ({ lastAt: envState.envUpdatedAt, detail: "按需截屏 / 关键帧" }),
  });

  registerSourceCard({
    id: "phone.usage",
    name: "手机前台",
    device: "手机",
    shapes: ["reading"],
    scope: "person",
    staleAfterMs: SCREEN_FRESH_MS,
    cloudPolicy: "local_only",
    pauseInPrivacy: true,
    retention: "仅内存（只记 App 名）",
    probe: () => {
      const u = phoneUsageNow();
      if (!u.at) return { lastAt: 0, detail: "手机未报亮灭屏" };
      if (!u.screenOn) return { lastAt: 0, detail: "手机灭屏（按不知道处理）" };
      return { lastAt: u.at, detail: u.app ? `在用 ${u.app}` : "亮屏" };
    },
  });

  registerSourceCard({
    id: "phone.where",
    name: "位置",
    device: "手机",
    shapes: ["reading"],
    scope: "person",
    staleAfterMs: WHERE_FRESH_MS.phone,
    cloudPolicy: "local_only",
    pauseInPrivacy: true,
    retention: "本机 where-now.json（仅说「附近」时用）",
    probe: (now) => {
      const w = currentWhere(now);
      if (!w) return { lastAt: 0, detail: "暂无有效位置" };
      return { lastAt: w.atMs, detail: w.place ? `来源 ${w.source}` : `来源 ${w.source}（坐标）` };
    },
  });

  registerSourceCard({
    id: "phone.steps",
    name: "手机计步",
    device: "手机",
    shapes: ["reading"],
    scope: "person",
    staleAfterMs: 15 * 60_000,
    cloudPolicy: "local_only",
    pauseInPrivacy: true,
    retention: "本机 phone-steps.json（60 天汇总）",
    probe: (now) => {
      const v = phoneStepsView(now);
      return { lastAt: v.at, detail: v.motion ? `${v.motion}·今日 ${v.today} 步` : (v.today ? `今日 ${v.today} 步` : "") };
    },
  });

  registerSourceCard({
    id: "phone.calendar",
    name: "手机日历",
    device: "手机",
    shapes: ["reading"],
    scope: "person",
    staleAfterMs: 6 * H,
    cloudPolicy: "local_only",
    pauseInPrivacy: true,
    retention: "本机 phone-calendar.json 快照",
    probe: () => {
      const at = calendarLatestSyncAt();
      return { lastAt: at, detail: at ? "已同步系统日程" : "未同步" };
    },
  });

  registerSourceCard({
    id: "phone.mic",
    name: "手机随身听",
    device: "手机",
    shapes: ["utterance", "artifact"],
    scope: "person",
    staleAfterMs: 10 * 60_000,
    cloudPolicy: "local_only",
    pauseInPrivacy: true,
    retention: "本机转写，要点进见闻库",
    probe: () => {
      const live = livePhoneSessions().filter((s) => !s.closed);
      if (live.length) {
        const latest = Math.max(...live.map((s) => s.lastSeenAt));
        return { lastAt: latest, detail: `已连 ${live.length} 台手机` };
      }
      const cloudPhones = getActiveEdgeBridge()?.cloudOnlinePhones() ?? [];
      if (cloudPhones.length) {
        const latest = Math.max(...cloudPhones.map((p) => p.lastSeenAt));
        return { lastAt: latest, detail: `已连 ${cloudPhones.length} 台手机（经云端核心）` };
      }
      return { configured: false, detail: "手机未连上" };
    },
  });

  registerSourceCard({
    id: "phone.notify",
    name: "手机通知",
    device: "手机",
    shapes: ["utterance"],
    scope: "person",
    staleAfterMs: CHANNELS.notify.freshness.staleAfterMs,
    cloudPolicy: "local_only",
    pauseInPrivacy: true,
    retention: "本机见闻库（不存验证码，7 天过期）",
    probe: () => {
      const live = livePhoneSessions().filter((s) => !s.closed);
      if (live.length) {
        return { lastAt: Math.max(...live.map((s) => s.lastSeenAt)), detail: "手机在线监听通知" };
      }
      const cloudPhones = getActiveEdgeBridge()?.cloudOnlinePhones() ?? [];
      if (cloudPhones.length) {
        return { lastAt: Math.max(...cloudPhones.map((p) => p.lastSeenAt)), detail: "手机在线监听通知（经云端核心）" };
      }
      return { configured: false, detail: "手机未连上" };
    },
  });

  registerSourceCard({
    id: "wechat.chat",
    name: "微信聊天",
    device: "电脑",
    shapes: ["utterance", "artifact"],
    scope: "person",
    staleAfterMs: CHANNELS.chat.freshness.staleAfterMs,
    cloudPolicy: "local_only",
    pauseInPrivacy: true,
    retention: "只读本地导出库，要点留见闻库",
    probe: () => {
      if (!wechatOn()) return { configured: false, detail: "微信读取开关已关闭" };
      const p = lastWechatPoll();
      return { lastAt: p?.at ?? 0, detail: p ? `最近同步 ${p.total} 条` : "已开启，等待首轮同步" };
    },
  });

  registerSourceCard({
    id: "gmail.inbox",
    name: "Gmail 邮件",
    device: "云端",
    shapes: ["utterance"],
    scope: "person",
    staleAfterMs: CHANNELS.email.freshness.staleAfterMs,
    cloudPolicy: "privacy_gated",
    pauseInPrivacy: true,
    retention: "只读近 14 天主题与摘要，要点进见闻库",
    probe: () => {
      const at = gmailSnapshotAt();
      return at ? { lastAt: at, detail: "只读快照就绪" } : { configured: false, detail: "未授权或无快照" };
    },
  });

  registerSourceCard({
    id: "schedule.timetable",
    name: "课表",
    device: "—",
    shapes: ["reading"],
    scope: "person",
    staleAfterMs: 365 * 24 * H,
    cloudPolicy: "local_only",
    pauseInPrivacy: false,
    retention: "本机课表（仅作计划，不代表真去了）",
    probe: (now) => {
      try {
        const list = timetable();
        return list.length ? { lastAt: now, detail: `已录 ${list.length} 节` } : { configured: false, detail: "未录入课表" };
      } catch {
        return { configured: false, detail: "未录入课表" };
      }
    },
  });

  registerSourceCard({
    id: "scene.detector",
    name: "场合",
    device: "—",
    shapes: ["reading"],
    scope: "person",
    staleAfterMs: SCENE_FRESH_MS,
    cloudPolicy: "local_only",
    pauseInPrivacy: true,
    retention: "本机 scene-state.json（不存原话）",
    probe: () => {
      const sc = attentionNow.scene;
      if (!sc) return { lastAt: 0, detail: "尚未计算" };
      return { lastAt: sc.at, detail: sc.scene ? `像在${sc.scene}` : "无特定场合" };
    },
  });

  registerSourceCard({
    id: "phone.bluetooth",
    name: "手机蓝牙外设",
    device: "手机",
    shapes: ["reading"],
    scope: "person",
    staleAfterMs: BLUETOOTH_FRESH_MS,
    cloudPolicy: "local_only",
    pauseInPrivacy: true,
    retention: "仅内存（不存 MAC，仅类别与简称）",
    probe: (now) => {
      const bt = phoneBluetoothView(now, false);
      if (!bt.at) return { configured: false, detail: "手机未报蓝牙状态" };
      const tags = [
        bt.audioPrivate ? "戴着耳机" : "",
        bt.carConnected ? "连着车机" : "",
        bt.wearableConnected ? "连着手环/手表" : "",
      ].filter(Boolean);
      return { lastAt: bt.at, detail: tags.length ? tags.join(" · ") : `已连 ${bt.devices.length} 台蓝牙外设` };
    },
  });

  registerSourceCard({
    id: "wearable.health",
    name: "手环 / 健康摘要",
    device: "穿戴",
    shapes: ["reading"],
    scope: "person",
    staleAfterMs: HEALTH_FRESH_MS,
    cloudPolicy: "local_only",
    pauseInPrivacy: true,
    retention: "本机 device-health.json（14 天睡眠区间、个人基线、心率与 HRV 压力，永不上云）",
    probe: (now) => {
      const h = healthSummaryView(now, false);
      if (!h.configured) return { configured: false, detail: "尚未同步健康/手环数据" };
      const parts = [
        h.charging === true ? "手表充电中" : "",
        h.lastSleepRange ? `睡眠 ${h.lastSleepRange}` : "",
        h.heartRateBpm ? `心率 ${h.heartRateBpm} bpm` : "",
        h.stressScore != null && h.stressLevel ? `压力 ${h.stressScore}(${h.stressLevel})` : "",
      ].filter(Boolean);
      return { lastAt: h.at, detail: parts.length ? parts.join(" · ") : `来源 ${h.source}` };
    },
  });

  registerSourceCard({
    id: "camera.ondemand",
    name: "按需镜头画面",
    device: "电脑",
    shapes: ["artifact"],
    scope: "world",
    staleAfterMs: 10 * 60_000,
    cloudPolicy: "local_only",
    pauseInPrivacy: true,
    retention: "仅内存 10 分钟临时上下文，不落盘、不进长期记忆、不做人脸识别",
    probe: (now) => {
      const look = lastCameraLook(now);
      if (!look) return { lastAt: 0, detail: "默认关闭（仅用户手动按需拍单帧）" };
      return { lastAt: look.at, detail: `${look.via === "phone" ? "手机镜头" : "电脑摄像头"}按需单帧` };
    },
  });

  registerSourceCard({
    id: "rest.window",
    name: "常规休息",
    device: "—",
    shapes: ["reading"],
    scope: "person",
    staleAfterMs: 12 * H,
    cloudPolicy: "local_only",
    pauseInPrivacy: false,
    retention: "由手环/健康睡眠记录接通 restWindow（无记录一律 unknown）",
    probe: (now) => {
      const r = judgeRest(now - 60_000, now);
      if (r.verdict === "unknown") return { configured: false, detail: "此刻无重叠睡眠记录或未同步" };
      return { lastAt: now, detail: r.note || r.verdict };
    },
  });
}

export function _resetSourceCardsForTest(): void {
  cards.clear();
  builtinsRegistered = false;
}
