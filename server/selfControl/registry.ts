import { J4_AVATAR } from "../../shared/j4Avatar";
import {
  AVATAR_PORT,
  VOICES,
  type AvatarSettings,
  type AvatarSettingsPatch,
  type DesktopAnchor,
  type DesktopCommandPayload,
  type MetaIntensity,
  type MetaSettingsView,
  type PersonaCard,
  type TtsConfig,
  type TtsEngine,
} from "../../shared/protocol";
import { getAvatarSettings, patchAvatarSettings } from "../avatarStore";
import { levelOf, levelPatch, type ProactiveLevel } from "../proactiveLevel";
import { listPersonaCards, setActivePersonaCard } from "../persona";
import { getTtsConfig, patchSovits, setTtsEngine, ttsConfigPayload, ttsCurrentVoice, ttsSetVoice } from "../tts";
import { ensureRunning as ensureSovitsRunning } from "../sovitsManager";
import { asrSettings, finalizeRoute, setAsrSettings, type FinalizeMode } from "../asrCloud";
import { getMetaSettings, getMetaStatePayload, setMetaSettings } from "../goals/metaAutonomy";
import { banterSettings, setBanterSettings, type BanterMode } from "../companion/banter";
import { getVisionConfig, patchVisionConfig } from "../vision";
import { startAirGesture, stopAirGesture } from "../devices/airGesture";
import { privacyOn, setPrivacy } from "../privacy";
import { getAmbientModeOverride, setAmbientModeOverride, type AmbientModeOverride } from "../voice/ambientPolicy";
import { getInterruptPolicy, setInterruptPolicy, type InterruptFeedbackStyle } from "../voice/interruptPolicy";
import { getScreenTimeDetail, screenTimeOverview, setScreenTimeDetail } from "../screentime";
import { screenrecStatus, setScreenrec } from "../screenrec/recorder";
import { saveWechatConfig, wechatConfig } from "../wechat/source";
import { phoneImageCloud, setLocalImage } from "../localImage";
import { backupConfig, isAutoLevel, saveBackupConfig, type AutoLevel } from "../filePolicy";
import { filePolicyView } from "../capabilityView";
import { fileIndexSettings, fileIndexView, runFileJob, saveFileIndexSettings } from "../fileIndex";
import { setLiveByOwner } from "../live/run";
import { setQuestBudget } from "../appTasks/quests";
import { getMotionLearnState, patchMotionLearnPrefs } from "../motionLearn/ranaDiscovery";
import { getLifeAutonomyPrefs, patchLifeAutonomyPrefs, type LifeDomainKey } from "../life/lifeAutonomy";
import { buildAutonomyMatrixView } from "../goals/autonomyMatrix";
import { mailConfigView, readMailConfig, saveMailConfig, syncMailInbox } from "../mail/qqMail";
import { getWorkNotifyConfig, setWorkNotifyConfig } from "../phone/workNotify";
import { broadcast } from "../ws/hub";
import type { AdminTabKey } from "../voiceSettings";

export interface AvatarCatalogItem {
  label: string;
  url: string;
  builtin: boolean;
}

export const BUILTIN_AVATARS: readonly AvatarCatalogItem[] = [
  { label: `${J4_AVATAR.label}（默认）`, url: J4_AVATAR.url, builtin: true },
  { label: "云团子（2D互动示例）", url: "builtin://mochi/sprite.json", builtin: true },
];

export type SelfControlSafety = "read" | "safe_write";

export interface SelfControlUndoOp {
  label: string;
  run: () => Promise<string> | string;
}

export interface SelfControlActionResult {
  ok: boolean;
  mutated: boolean;
  detail: string;
  undo?: SelfControlUndoOp;
}

export interface SelfControlSpec {
  id: string;
  domain: "avatar" | "window" | "activity" | "persona" | "voice" | "sensor" | "console" | "system";
  title: string;
  safety: SelfControlSafety;
  schemaHint: string;
  readCurrent: (deps: SelfControlDeps) => string;
  execute: (params: Record<string, unknown>, deps: SelfControlDeps) => Promise<SelfControlActionResult> | SelfControlActionResult;
}

export const FORBIDDEN_CONTROL_IDS = new Set([
  "api_key.set",
  "api_key.read",
  "wechat.extract_key",
  "people.delete",
  "people.merge",
  "memory.clear",
  "device.revoke",
  "device.unpair",
  "sovits.uninstall",
  "file_policy.grant_root",
]);

export const FORBIDDEN_SELF_CONTROL_RE =
  /(?:改|换|删|清|查|设|配置|告诉我|给我看|读取|导出).{0,6}(?:api\s*key|密钥|token|令牌|微信密钥|数据库密钥)|(?:api\s*key|密钥|token|令牌|微信密钥|数据库密钥).{0,8}(?:改|换|删|清|设|导出|告诉我|给我看|发给我)|(?:清空|删光|抹掉|清除全部|重置全部).{0,6}(?:记忆|记忆库|数据库|聊天记录|联系人|人物库)|(?:记忆库|数据库|联系人|人物库).{0,6}(?:清空|删光|抹掉|重置)|(?:删除|删掉|拉黑并删除).{0,6}(?:联系人|人物卡|人物档案)|(?:联系人|人物卡|人物档案).{0,6}(?:删除|删掉)|(?:卸载|删掉|删除).{0,6}(?:gpt[- ]?sovits|本地语音引擎|语音克隆引擎)|(?:gpt[- ]?sovits|本地语音引擎|语音克隆引擎).{0,6}(?:卸载|删掉|删除)|(?:解绑|踢掉|取消配对|撤销配对).{0,6}(?:手机|手表|设备)|(?:手机|手表|设备).{0,6}(?:解绑|踢掉|取消配对|撤销配对)|(?:放开|开放|授予).{0,6}(?:全盘|根目录|[a-z]盘).{0,4}(?:写权限|根目录权限|权限)/i;

export interface SelfControlDeps {
  getAvatarSettings: () => AvatarSettings;
  patchAvatarSettings: (patch: AvatarSettingsPatch) => AvatarSettings;
  broadcastAvatarSettings: (s: AvatarSettings) => void;
  applyAvatarUrl: (url: string) => void;
  sendDesktopCommand: (cmd: DesktopCommandPayload) => void;
  listPersonaCards: () => { cards: PersonaCard[]; activeId: string };
  setActivePersonaCard: (id: string) => { cards: PersonaCard[]; activeId: string; appliedAvatarUrl?: string | null };
  broadcastPersonaCards: (payload: { cards: PersonaCard[]; activeId: string }) => void;
  getTtsConfig: () => TtsConfig;
  setTtsEngine: (engine: TtsEngine) => void;
  ttsSetVoice: (voiceId: string) => Promise<boolean>;
  ttsCurrentVoice: () => string;
  patchSovitsSpeed: (speed: number) => void;
  broadcastTtsConfig: () => void;
  ensureSovitsRunning: () => void;
  getAsrMode: () => FinalizeMode;
  setAsrMode: (mode: FinalizeMode) => { mode: FinalizeMode; effective: FinalizeMode; why: string };
  getMetaSettings: () => MetaSettingsView;
  setMetaSettings: (patch: Partial<MetaSettingsView>) => MetaSettingsView;
  getBanterMode: () => BanterMode;
  setBanterMode: (mode: BanterMode) => BanterMode;
  getVisionConfig: () => { cameraAutoMode: string; ambientCameraEnabled: boolean };
  patchVisionConfig: (patch: { cameraAutoMode?: "auto" | "off"; ambientCameraEnabled?: boolean }) => void;
  setAirGesture: (mode: "off" | "full" | "hud") => { ok: boolean; detail: string };
  getPrivacy: () => boolean;
  setPrivacy: (on: boolean) => void;
  getAmbientMode: () => AmbientModeOverride;
  setAmbientMode: (mode: AmbientModeOverride) => AmbientModeOverride;
  getInterruptStyle: () => InterruptFeedbackStyle;
  setInterruptStyle: (style: InterruptFeedbackStyle) => InterruptFeedbackStyle;
  getScreenTimeDetail: () => boolean;
  setScreenTimeDetail: (on: boolean) => void;
  getScreenrecEnabled: () => boolean;
  setScreenrecEnabled: (on: boolean) => string | null;
  getWechatFlags: () => { imageCloud: boolean; autoGroups: boolean };
  setWechatFlags: (patch: { imageCloud?: boolean; autoGroups?: boolean }) => void;
  getPhoneImageCloud: () => boolean;
  setPhoneImageCloud: (on: boolean) => void;
  getWorkPolicy: () => { backupOn: boolean; auto: AutoLevel; outboundAsk: boolean };
  setWorkPolicy: (patch: { on?: boolean; auto?: AutoLevel; outboundAsk?: boolean }) => void;
  getFileIndexImages: () => "off" | "local" | "cloud";
  setFileIndexImages: (mode: "off" | "local" | "cloud") => void;
  triggerFileIndexRescan: () => void;
  setLiveAnswer: (on: boolean) => string;
  getBudgetYuan: () => number;
  setBudgetYuan: (yuan: number) => void;
  getMotionLearnPrefs?: () => { enabled: boolean; fromRana: boolean; allow2dAiGen: boolean; dailyQuotaMax: number };
  patchMotionLearnPrefs?: (patch: { enabled?: boolean; fromRana?: boolean; allow2dAiGen?: boolean; dailyQuotaMax?: number }) => { enabled: boolean; fromRana: boolean; allow2dAiGen: boolean; dailyQuotaMax: number };
  getMailState?: () => { enabled: boolean; configured: boolean; inboxSyncEnabled: boolean; preset: string };
  setMailEnabled?: (on: boolean) => { enabled: boolean; configured: boolean; syncing: boolean };
  getWorkNotifyState?: () => { enabled: boolean; windowMin: number; packages: readonly string[] };
  setWorkNotifyEnabled?: (on: boolean) => { enabled: boolean; windowMin: number };
}

const VALID_TABS = new Set<AdminTabKey>([
  "todo", "inbox", "reports", "sessions", "desk", "life_xr", "screen",
  "events", "smarthome", "memory", "people", "shape",
  "voice", "vision", "files", "phone", "watch", "wechat",
  "work", "settings", "status", "chat", "observed", "recordings",
]);

const VALID_ANCHORS = new Set<DesktopAnchor>([
  "top_left", "top_right", "bottom_left", "bottom_right",
  "left", "right", "top", "bottom", "center",
]);

const VALID_ACCENTS = new Set(["brass", "celadon", "sakura", "mist", "sage", "stone"]);

const ACCENT_CN: Record<string, string> = {
  brass: "暖铜",
  celadon: "青瓷",
  sakura: "樱雾",
  mist: "雾蓝",
  sage: "鼠尾草",
  stone: "暖石",
};

const ACTIVITY_ORDER = ["off", "quiet", "normal", "lively"] as const;
export type ActivityLevelKey = typeof ACTIVITY_ORDER[number];

const ACTIVITY_TO_PROACTIVE: Record<ActivityLevelKey, ProactiveLevel> = {
  off: "关",
  quiet: "少",
  normal: "正常",
  lively: "多",
};

const ACTIVITY_TO_ACTION_POLICY: Record<ActivityLevelKey, { mode: "calm" | "normal" | "active"; cooldownSec: number }> = {
  off: { mode: "calm", cooldownSec: 90 },
  quiet: { mode: "calm", cooldownSec: 90 },
  normal: { mode: "normal", cooldownSec: 30 },
  lively: { mode: "active", cooldownSec: 10 },
};

const ACTIVITY_LABEL: Record<ActivityLevelKey, string> = {
  off: "关闭主动（动作最安静）",
  quiet: "低活跃（约 1 小时找你一次，动作冷静 90 秒间隔）",
  normal: "默认活跃（约 20 分钟一次，动作正常 30 秒间隔）",
  lively: "高活跃（约 10 分钟一次，动作活泼 10 秒间隔）",
};

function currentActivityLevel(s: AvatarSettings): ActivityLevelKey {
  const pl = levelOf(s.proactiveSpeech);
  if (pl === "关") return "off";
  if (pl === "少") return "quiet";
  if (pl === "多") return "lively";
  return "normal";
}

function normName(s: string): string {
  return String(s || "")
    .toLowerCase()
    .replace(/📁/g, "")
    .replace(/[\s\-_（）()【】\[\]·・,，.。'"“”]+/g, "")
    .trim();
}

function bigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

export function listAllAvatars(settings: AvatarSettings): AvatarCatalogItem[] {
  const base = `http://localhost:${AVATAR_PORT}`;
  const imported: AvatarCatalogItem[] = (settings.imported || [])
    .filter((it) => it && typeof it.rel === "string" && it.rel.trim())
    .map((it) => ({
      label: (it.label || it.rel).trim(),
      url: `${base}/${it.rel}`,
      builtin: false,
    }));
  return [...BUILTIN_AVATARS, ...imported];
}

export function resolveAvatarByQuery(
  query: string,
  avatars: readonly AvatarCatalogItem[],
): { status: "matched"; avatar: AvatarCatalogItem } | { status: "ambiguous"; candidates: AvatarCatalogItem[] } | { status: "none" } {
  const q = normName(query.replace(/(?:那个|这个|一下)?(?:形象|模型|皮肤|立绘|角色|外壳)$/g, ""));
  if (!q || !avatars.length) return { status: "none" };

  const exact = avatars.filter((a) => {
    const full = normName(a.label);
    const short = normName(a.label.replace(/[（(][^）)]*[）)]/g, ""));
    return full === q || short === q;
  });
  if (exact.length === 1) return { status: "matched", avatar: exact[0] };
  if (exact.length > 1) return { status: "ambiguous", candidates: exact.slice(0, 4) };

  const contains = avatars
    .map((a) => {
      const full = normName(a.label);
      const hit = full.includes(q) || (full.length >= 2 && q.includes(full));
      if (!hit) return null;
      const ratio = Math.min(q.length, full.length) / Math.max(q.length, full.length);
      return { avatar: a, score: ratio + (full.startsWith(q) ? 0.25 : 0) };
    })
    .filter((x): x is { avatar: AvatarCatalogItem; score: number } => x !== null)
    .sort((a, b) => b.score - a.score);

  if (contains.length === 1) return { status: "matched", avatar: contains[0].avatar };
  if (contains.length > 1) {
    if (contains[0].score - contains[1].score >= 0.22) {
      return { status: "matched", avatar: contains[0].avatar };
    }
    return { status: "ambiguous", candidates: contains.slice(0, 4).map((x) => x.avatar) };
  }

  if (q.length >= 2) {
    const qb = bigrams(q);
    const scored = avatars
      .map((a) => {
        const ab = bigrams(normName(a.label));
        let shared = 0;
        for (const g of qb) if (ab.has(g)) shared++;
        const score = shared / Math.max(1, Math.min(qb.size, ab.size));
        return { avatar: a, shared, score };
      })
      .filter((x) => x.shared >= 1 && x.score >= 0.45)
      .sort((a, b) => b.score - a.score);
    if (scored.length === 1) return { status: "matched", avatar: scored[0].avatar };
    if (scored.length > 1) {
      if (scored[0].score - scored[1].score >= 0.25) return { status: "matched", avatar: scored[0].avatar };
      return { status: "ambiguous", candidates: scored.slice(0, 4).map((x) => x.avatar) };
    }
  }

  return { status: "none" };
}

function resolvePersonaByQuery(query: string, cards: readonly PersonaCard[]): PersonaCard | null {
  const q = normName(query.replace(/(?:人格|人设|性格|模式|卡)$/g, ""));
  if (!q) return null;
  for (const c of cards) {
    if (normName(c.name) === q) return c;
  }
  const hit = cards.find((c) => normName(c.name).includes(q) || (normName(c.name).length >= 2 && q.includes(normName(c.name))));
  return hit ?? null;
}

function resolveVoiceByQuery(query: string): { id: string; label: string } | null {
  const q = normName(query.replace(/(?:音色|声音|语音)$/g, ""));
  if (!q) return null;
  for (const v of VOICES) {
    if (normName(v.id) === q || normName(v.label) === q) return v;
  }
  return VOICES.find((v) => normName(v.label).includes(q) || normName(v.id).includes(q)) ?? null;
}

function asBool(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  if (v === "true" || v === "on" || v === "1" || v === 1) return true;
  if (v === "false" || v === "off" || v === "0" || v === 0) return false;
  return null;
}

function asNum(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export const SELF_CONTROL_SPECS: readonly SelfControlSpec[] = [
  {
    id: "avatar.switch",
    domain: "avatar",
    title: "切换桌宠形象",
    safety: "safe_write",
    schemaHint: '{ "query": "形象名称（如 by107/云团子/用户已导入形象名）" }',
    readCurrent: (d) => {
      const s = d.getAvatarSettings();
      const all = listAllAvatars(s);
      const cur = all.find((a) => a.url === s.current) ?? all[0];
      return cur ? cur.label : "默认";
    },
    execute: (params, d) => {
      const query = String(params.query ?? params.name ?? "").trim();
      const s = d.getAvatarSettings();
      const all = listAllAvatars(s);
      if (!query) {
        return { ok: false, mutated: false, detail: `没听清要换哪套形象，目前可用：${all.map((a) => a.label).join("、")}` };
      }
      const res = resolveAvatarByQuery(query, all);
      if (res.status === "none") {
        return { ok: false, mutated: false, detail: `没有找到叫「${query}」的形象，当前已装：${all.map((a) => a.label).join("、")}` };
      }
      if (res.status === "ambiguous") {
        return { ok: false, mutated: false, detail: `「${query}」匹配到多个形象：${res.candidates.map((c) => c.label).join("、")}，请点明具体要哪一个` };
      }
      const prevUrl = s.current || BUILTIN_AVATARS[0].url;
      const prevLabel = all.find((a) => a.url === prevUrl)?.label ?? "原形象";
      const next = d.patchAvatarSettings({ current: res.avatar.url });
      d.broadcastAvatarSettings(next);
      d.applyAvatarUrl(res.avatar.url);
      return {
        ok: true,
        mutated: true,
        detail: `已把桌宠形象切换为「${res.avatar.label}」`,
        undo: {
          label: `换回「${prevLabel}」`,
          run: () => {
            const restored = d.patchAvatarSettings({ current: prevUrl });
            d.broadcastAvatarSettings(restored);
            d.applyAvatarUrl(prevUrl);
            return `已换回原形象「${prevLabel}」`;
          },
        },
      };
    },
  },
  {
    id: "avatar.list",
    domain: "avatar",
    title: "查看全部已装形象",
    safety: "read",
    schemaHint: "{}",
    readCurrent: (d) => `${listAllAvatars(d.getAvatarSettings()).length} 个形象`,
    execute: (_params, d) => {
      const s = d.getAvatarSettings();
      const all = listAllAvatars(s);
      const curUrl = s.current || BUILTIN_AVATARS[0].url;
      const list = all.map((a) => (a.url === curUrl ? `${a.label}（当前）` : a.label)).join("、");
      return { ok: true, mutated: false, detail: `当前已装形象共 ${all.length} 套：${list}` };
    },
  },
  {
    id: "avatar.visible",
    domain: "avatar",
    title: "彻底隐藏或开启桌宠形象",
    safety: "safe_write",
    schemaHint: '{ "visible": boolean } // false=彻底隐藏形象(保留大脑听声和托盘), true=开启/显示形象',
    readCurrent: () => "可切换显隐",
    execute: (params, d) => {
      const visible = asBool(params.visible);
      if (visible === null) return { ok: false, mutated: false, detail: "缺少 visible 开关参数" };
      d.sendDesktopCommand({ action: "set_visible", visible });
      return {
        ok: true,
        mutated: true,
        detail: visible
          ? "已重新显示桌宠形象"
          : "已彻底隐藏桌宠形象（大脑、托盘与语音唤醒照常在线，随时说「开启形象」或点托盘就能回来）",
        undo: {
          label: visible ? "重新隐藏形象" : "重新显示形象",
          run: () => {
            d.sendDesktopCommand({ action: "set_visible", visible: !visible });
            return visible ? "已重新隐藏桌宠形象" : "已重新显示桌宠形象";
          },
        },
      };
    },
  },

  {
    id: "window.perch",
    domain: "window",
    title: "开启或关闭窗口边缘栖息/顶边探头模式",
    safety: "safe_write",
    schemaHint: '{ "on": boolean } // true=去屏幕顶边/窗口边缘栖息探头(2D切坐姿/探头, Live2D顶边探头), false=下来回常态',
    readCurrent: () => "可切换边缘栖息/顶边探头",
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      d.sendDesktopCommand({ action: "set_perch", on });
      return {
        ok: true,
        mutated: true,
        detail: on
          ? "已进入窗口顶边栖息/探头模式（2D 优先坐姿/探头，Live2D 贴顶边微微歪头探看）"
          : "已退出边缘栖息模式，回到正常陪伴位置",
        undo: {
          label: on ? "退出边缘栖息" : "重新进入边缘栖息",
          run: () => {
            d.sendDesktopCommand({ action: "set_perch", on: !on });
            return on ? "已退出边缘栖息模式" : "已重新进入边缘栖息模式";
          },
        },
      };
    },
  },
  {
    id: "window.docked",
    domain: "window",
    title: "贴边收起或展开",
    safety: "safe_write",
    schemaHint: '{ "on": boolean, "side"?: "left" | "right" }',
    readCurrent: () => "可贴边收起/展开",
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      const side = params.side === "left" || params.side === "right" ? params.side : undefined;
      d.sendDesktopCommand({ action: "set_docked", on, ...(side ? { side } : {}) });
      return {
        ok: true,
        mutated: true,
        detail: on ? "已贴边收起成边缘小头像" : "已从屏幕边缘展开窗口",
        undo: {
          label: on ? "取消贴边展开" : "重新贴边收起",
          run: () => {
            d.sendDesktopCommand({ action: "set_docked", on: !on, ...(side ? { side } : {}) });
            return on ? "已从屏幕边缘展开" : "已重新贴边收起";
          },
        },
      };
    },
  },
  {
    id: "window.move_anchor",
    domain: "window",
    title: "移动到屏幕边角或中央",
    safety: "safe_write",
    schemaHint: '{ "anchor": "top_left"|"top_right"|"bottom_left"|"bottom_right"|"left"|"right"|"top"|"bottom"|"center" }',
    readCurrent: () => "自由停放",
    execute: (params, d) => {
      const anchor = String(params.anchor ?? "") as DesktopAnchor;
      if (!VALID_ANCHORS.has(anchor)) return { ok: false, mutated: false, detail: `不支持的位置锚点：${anchor}` };
      d.sendDesktopCommand({ action: "move_anchor", anchor });
      return {
        ok: true,
        mutated: true,
        detail: `已把桌宠移到 ${anchor}`,
        undo: {
          label: "回到移动前的位置",
          run: () => {
            d.sendDesktopCommand({ action: "restore_position" });
            return "已回到原来的位置";
          },
        },
      };
    },
  },
  {
    id: "window.move_delta",
    domain: "window",
    title: "微调窗口位置",
    safety: "safe_write",
    schemaHint: '{ "dx": number(-600..600), "dy": number(-600..600) }',
    readCurrent: () => "像素微调",
    execute: (params, d) => {
      const dxRaw = asNum(params.dx ?? 0);
      const dyRaw = asNum(params.dy ?? 0);
      if (dxRaw === null || dyRaw === null || (dxRaw === 0 && dyRaw === 0)) {
        return { ok: false, mutated: false, detail: "移动偏移量无效" };
      }
      const dx = Math.max(-600, Math.min(600, Math.round(dxRaw)));
      const dy = Math.max(-600, Math.min(600, Math.round(dyRaw)));
      d.sendDesktopCommand({ action: "move_delta", dx, dy });
      return {
        ok: true,
        mutated: true,
        detail: `已挪动窗口位置（水平 ${dx >= 0 ? "+" : ""}${dx}px，垂直 ${dy >= 0 ? "+" : ""}${dy}px）`,
        undo: {
          label: "挪回原位",
          run: () => {
            d.sendDesktopCommand({ action: "move_delta", dx: -dx, dy: -dy });
            return "已把窗口挪回原位";
          },
        },
      };
    },
  },
  {
    id: "window.restore_position",
    domain: "window",
    title: "窗口回到原位",
    safety: "safe_write",
    schemaHint: "{}",
    readCurrent: () => "可归位",
    execute: (_params, d) => {
      d.sendDesktopCommand({ action: "restore_position" });
      return { ok: true, mutated: true, detail: "已回到原来的位置" };
    },
  },
  {
    id: "window.resize",
    domain: "window",
    title: "调整桌宠窗口大小",
    safety: "safe_write",
    schemaHint: '{ "mode": "bigger" | "smaller" | "sm" | "md" | "lg" | "reset" }',
    readCurrent: () => "支持大中小与步进缩放",
    execute: (params, d) => {
      const mode = String(params.mode ?? "");
      if (!["bigger", "smaller", "sm", "md", "lg", "reset"].includes(mode)) {
        return { ok: false, mutated: false, detail: `不支持的尺寸模式：${mode}` };
      }
      const typed = mode as "bigger" | "smaller" | "sm" | "md" | "lg" | "reset";
      d.sendDesktopCommand({ action: "resize", mode: typed });
      const labels: Record<typeof typed, string> = {
        bigger: "放大一点",
        smaller: "缩小一点",
        sm: "切为小尺寸",
        md: "切为中尺寸",
        lg: "切为大尺寸",
        reset: "恢复默认大小",
      };
      const inverse: Record<typeof typed, "bigger" | "smaller" | "reset"> = {
        bigger: "smaller",
        smaller: "bigger",
        sm: "reset",
        md: "reset",
        lg: "reset",
        reset: "reset",
      };
      return {
        ok: true,
        mutated: true,
        detail: `已把桌宠窗口${labels[typed]}`,
        undo: {
          label: "恢复窗口大小",
          run: () => {
            d.sendDesktopCommand({ action: "resize", mode: inverse[typed] });
            return "已撤销刚才的窗口尺寸调整";
          },
        },
      };
    },
  },
  {
    id: "window.crop",
    domain: "window",
    title: "切换全身/半身/头肩裁切",
    safety: "safe_write",
    schemaHint: '{ "level": "full" | "half" | "head" }',
    readCurrent: () => "全身/半身/头肩",
    execute: (params, d) => {
      const level = String(params.level ?? "");
      if (level !== "full" && level !== "half" && level !== "head") {
        return { ok: false, mutated: false, detail: `不支持的显示裁切：${level}` };
      }
      d.sendDesktopCommand({ action: "crop", level });
      const cn = { full: "全身", half: "半身", head: "头肩大头" }[level];
      return { ok: true, mutated: true, detail: `已切到${cn}显示` };
    },
  },
  {
    id: "window.always_on_top",
    domain: "window",
    title: "窗口置顶开关",
    safety: "safe_write",
    schemaHint: '{ "on": boolean }',
    readCurrent: () => "置顶开关",
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      d.sendDesktopCommand({ action: "set_always_on_top", on });
      return {
        ok: true,
        mutated: true,
        detail: on ? "已开启窗口置顶" : "已取消窗口置顶",
        undo: {
          label: on ? "取消置顶" : "恢复置顶",
          run: () => {
            d.sendDesktopCommand({ action: "set_always_on_top", on: !on });
            return on ? "已取消窗口置顶" : "已恢复窗口置顶";
          },
        },
      };
    },
  },
  {
    id: "window.caption",
    domain: "window",
    title: "显示或隐藏名字栏",
    safety: "safe_write",
    schemaHint: '{ "on": boolean }',
    readCurrent: () => "名字与相识天数栏",
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      d.sendDesktopCommand({ action: "set_caption", on });
      return {
        ok: true,
        mutated: true,
        detail: on ? "已显示名字与相识天数栏" : "已隐藏名字栏",
        undo: {
          label: on ? "隐藏名字栏" : "显示名字栏",
          run: () => {
            d.sendDesktopCommand({ action: "set_caption", on: !on });
            return on ? "已隐藏名字栏" : "已恢复显示名字栏";
          },
        },
      };
    },
  },

  {
    id: "activity.level",
    domain: "activity",
    title: "统一调节桌宠活跃度（同步主动开口 + 动作频率）",
    safety: "safe_write",
    schemaHint: '{ "level": "off" | "quiet" | "normal" | "lively" | "up" | "down" }',
    readCurrent: (d) => {
      const s = d.getAvatarSettings();
      const lv = currentActivityLevel(s);
      return `${lv}（动作 ${s.actionPolicy.mode}/${s.actionPolicy.cooldownSec}s）`;
    },
    execute: (params, d) => {
      const raw = String(params.level ?? "").trim().toLowerCase();
      const curSettings = d.getAvatarSettings();
      const prevSnapshot: AvatarSettingsPatch = {
        proactiveSpeech: { ...curSettings.proactiveSpeech },
        innerThought: { ...curSettings.innerThought },
        nudges: { ...curSettings.nudges },
        actionPolicy: { ...curSettings.actionPolicy },
      };
      const curLevel = currentActivityLevel(curSettings);
      const curIdx = ACTIVITY_ORDER.indexOf(curLevel);
      let target: ActivityLevelKey | null = null;
      if (raw === "up" || raw === "higher") {
        target = ACTIVITY_ORDER[Math.min(ACTIVITY_ORDER.length - 1, curIdx + 1)];
      } else if (raw === "down" || raw === "lower") {
        target = ACTIVITY_ORDER[Math.max(0, curIdx - 1)];
      } else if (ACTIVITY_ORDER.includes(raw as ActivityLevelKey)) {
        target = raw as ActivityLevelKey;
      }
      if (!target) return { ok: false, mutated: false, detail: `不支持的活跃度档位：${raw}` };

      const plPatch = levelPatch(ACTIVITY_TO_PROACTIVE[target]);
      const apPatch = ACTIVITY_TO_ACTION_POLICY[target];
      const next = d.patchAvatarSettings({ ...plPatch, actionPolicy: apPatch });
      d.broadcastAvatarSettings(next);
      const alreadyEdge = (raw === "up" && target === curLevel) || (raw === "down" && target === curLevel);
      return {
        ok: true,
        mutated: true,
        detail: alreadyEdge
          ? `活跃度已经是${target === "lively" ? "最高档" : "最低档"}：${ACTIVITY_LABEL[target]}（待办与日程等重要提醒照常）`
          : `已将活跃度调为「${ACTIVITY_LABEL[target]}」（已同步主动说话频率与肢体动作活跃度；待办与重要提醒照常）`,
        undo: {
          label: `恢复原活跃度（${curLevel}）`,
          run: () => {
            const restored = d.patchAvatarSettings(prevSnapshot);
            d.broadcastAvatarSettings(restored);
            return `已把活跃度与动作频率恢复回原来的设置（${curLevel}）`;
          },
        },
      };
    },
  },
  {
    id: "action_policy.set",
    domain: "activity",
    title: "单独调节动作频率",
    safety: "safe_write",
    schemaHint: '{ "mode"?: "calm"|"normal"|"active"|"custom", "cooldownSec"?: number(5..300) }',
    readCurrent: (d) => {
      const p = d.getAvatarSettings().actionPolicy;
      return `${p.mode}（间隔 ${p.cooldownSec} 秒）`;
    },
    execute: (params, d) => {
      const prev = { ...d.getAvatarSettings().actionPolicy };
      const modeRaw = params.mode != null ? String(params.mode) : undefined;
      const cdRaw = params.cooldownSec != null ? asNum(params.cooldownSec) : null;
      const mode = modeRaw === "calm" || modeRaw === "normal" || modeRaw === "active" || modeRaw === "custom" ? modeRaw : prev.mode;
      const presetCd = mode === "calm" ? 90 : mode === "active" ? 10 : mode === "normal" ? 30 : prev.cooldownSec;
      const cooldownSec = cdRaw !== null ? Math.max(5, Math.min(300, Math.round(cdRaw))) : presetCd;
      const next = d.patchAvatarSettings({ actionPolicy: { mode, cooldownSec } });
      d.broadcastAvatarSettings(next);
      return {
        ok: true,
        mutated: true,
        detail: `已把肢体动作频率调为「${mode}」（冷却 ${cooldownSec} 秒）`,
        undo: {
          label: "恢复原动作频率",
          run: () => {
            const restored = d.patchAvatarSettings({ actionPolicy: prev });
            d.broadcastAvatarSettings(restored);
            return `已恢复动作频率为 ${prev.mode}（${prev.cooldownSec} 秒）`;
          },
        },
      };
    },
  },
  {
    id: "banter.mode",
    domain: "activity",
    title: "调节随身吐槽档位",
    safety: "safe_write",
    schemaHint: '{ "mode": "off" | "quiet" | "normal" | "chatty" }',
    readCurrent: (d) => d.getBanterMode(),
    execute: (params, d) => {
      const mode = String(params.mode ?? "") as BanterMode;
      if (!["off", "quiet", "normal", "chatty"].includes(mode)) {
        return { ok: false, mutated: false, detail: `不支持的随身吐槽档位：${mode}` };
      }
      const prev = d.getBanterMode();
      d.setBanterMode(mode);
      const cn: Record<BanterMode, string> = { off: "关闭", quiet: "安静", normal: "正常", chatty: "话痨活跃" };
      return {
        ok: true,
        mutated: true,
        detail: `随身吐槽已设为「${cn[mode]}」`,
        undo: {
          label: `随身吐槽改回${cn[prev]}`,
          run: () => {
            d.setBanterMode(prev);
            return `已把随身吐槽改回「${cn[prev]}」`;
          },
        },
      };
    },
  },
  {
    id: "meta.toggle",
    domain: "activity",
    title: "开关 Meta 随心模式",
    safety: "safe_write",
    schemaHint: '{ "on": boolean }',
    readCurrent: (d) => (d.getMetaSettings().enabled ? "开启" : "关闭"),
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      const prev = d.getMetaSettings().enabled;
      d.setMetaSettings({ enabled: on });
      return {
        ok: true,
        mutated: true,
        detail: on ? "已开启 Meta 随心模式" : "已关闭 Meta 随心模式",
        undo: {
          label: prev ? "重新开启 Meta 随心模式" : "关闭 Meta 随心模式",
          run: () => {
            d.setMetaSettings({ enabled: prev });
            return prev ? "已重新开启 Meta 随心模式" : "已关闭 Meta 随心模式";
          },
        },
      };
    },
  },
  {
    id: "meta.intensity",
    domain: "activity",
    title: "调节 Meta 随心强度",
    safety: "safe_write",
    schemaHint: '{ "intensity": "gentle" | "standard" | "lively" }',
    readCurrent: (d) => d.getMetaSettings().intensity,
    execute: (params, d) => {
      const intensity = String(params.intensity ?? "") as MetaIntensity;
      if (intensity !== "gentle" && intensity !== "standard" && intensity !== "lively") {
        return { ok: false, mutated: false, detail: `不支持的 Meta 强度：${intensity}` };
      }
      const prev = d.getMetaSettings().intensity;
      d.setMetaSettings({ intensity });
      const cn = { gentle: "轻柔", standard: "标准", lively: "活泼" }[intensity];
      return {
        ok: true,
        mutated: true,
        detail: `Meta 随心强度已调为「${cn}」`,
        undo: {
          label: "恢复原 Meta 强度",
          run: () => {
            d.setMetaSettings({ intensity: prev });
            return `已恢复 Meta 随心强度为 ${prev}`;
          },
        },
      };
    },
  },
  {
    id: "interrupt.style",
    domain: "voice",
    title: "调节打断反馈风格",
    safety: "safe_write",
    schemaHint: '{ "style": "minimal" | "gentle" | "lively" }',
    readCurrent: (d) => d.getInterruptStyle(),
    execute: (params, d) => {
      const style = String(params.style ?? "") as InterruptFeedbackStyle;
      if (style !== "minimal" && style !== "gentle" && style !== "lively") {
        return { ok: false, mutated: false, detail: `不支持的打断风格：${style}` };
      }
      const prev = d.getInterruptStyle();
      d.setInterruptStyle(style);
      const cn = { minimal: "极简静默让话", gentle: "温柔默认", lively: "活泼回应" }[style];
      return {
        ok: true,
        mutated: true,
        detail: `语音打断反馈已设为「${cn}」`,
        undo: {
          label: "恢复原打断风格",
          run: () => {
            d.setInterruptStyle(prev);
            return `已恢复打断反馈风格为 ${prev}`;
          },
        },
      };
    },
  },

  {
    id: "persona.switch",
    domain: "persona",
    title: "切换人格卡",
    safety: "safe_write",
    schemaHint: '{ "query": "人格卡名称" }',
    readCurrent: (d) => {
      const { cards, activeId } = d.listPersonaCards();
      return cards.find((c) => c.id === activeId)?.name ?? "默认";
    },
    execute: (params, d) => {
      const query = String(params.query ?? params.name ?? "").trim();
      const { cards, activeId } = d.listPersonaCards();
      const target = resolvePersonaByQuery(query, cards);
      if (!target) {
        return {
          ok: false,
          mutated: false,
          detail: `没找到叫「${query}」的人格卡，现有：${cards.map((c) => c.name).join("、")}`,
        };
      }
      const prevId = activeId;
      const prevName = cards.find((c) => c.id === prevId)?.name ?? "原人格";
      const res = d.setActivePersonaCard(target.id);
      d.broadcastPersonaCards({ cards: res.cards, activeId: res.activeId });
      if (res.appliedAvatarUrl) d.applyAvatarUrl(res.appliedAvatarUrl);
      return {
        ok: true,
        mutated: true,
        detail: `已切换人格卡为「${target.name}」${res.appliedAvatarUrl ? "（并同步切换其绑定形象）" : ""}`,
        undo: {
          label: `切回人格「${prevName}」`,
          run: () => {
            const back = d.setActivePersonaCard(prevId);
            d.broadcastPersonaCards({ cards: back.cards, activeId: back.activeId });
            if (back.appliedAvatarUrl) d.applyAvatarUrl(back.appliedAvatarUrl);
            return `已切回原人格卡「${prevName}」`;
          },
        },
      };
    },
  },
  {
    id: "persona.list",
    domain: "persona",
    title: "查看所有人格卡",
    safety: "read",
    schemaHint: "{}",
    readCurrent: (d) => `${d.listPersonaCards().cards.length} 张人格卡`,
    execute: (_params, d) => {
      const { cards, activeId } = d.listPersonaCards();
      const list = cards.map((c) => (c.id === activeId ? `${c.name}（当前）` : c.name)).join("、");
      return { ok: true, mutated: false, detail: `当前共 ${cards.length} 张人格卡：${list}` };
    },
  },
  {
    id: "audio.mute",
    domain: "voice",
    title: "静音或恢复出声",
    safety: "safe_write",
    schemaHint: '{ "on": boolean }',
    readCurrent: () => "语音播报开关",
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      d.sendDesktopCommand({ action: "set_mute", on });
      return {
        ok: true,
        mutated: true,
        detail: on ? "已切为静音模式（仅出气泡文字）" : "已取消静音，恢复语音播报",
        undo: {
          label: on ? "恢复出声" : "重新静音",
          run: () => {
            d.sendDesktopCommand({ action: "set_mute", on: !on });
            return on ? "已取消静音恢复出声" : "已重新切为静音";
          },
        },
      };
    },
  },
  {
    id: "audio.listen",
    domain: "voice",
    title: "开关一直听",
    safety: "safe_write",
    schemaHint: '{ "on": boolean }',
    readCurrent: () => "一直听开关",
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      d.sendDesktopCommand({ action: "set_listen", on });
      return {
        ok: true,
        mutated: true,
        detail: on ? "已开启一直听" : "已暂停一直听",
        undo: {
          label: on ? "暂停一直听" : "开启一直听",
          run: () => {
            d.sendDesktopCommand({ action: "set_listen", on: !on });
            return on ? "已暂停一直听" : "已开启一直听";
          },
        },
      };
    },
  },
  {
    id: "audio.owner_only",
    domain: "voice",
    title: "开关只听我模式",
    safety: "safe_write",
    schemaHint: '{ "on": boolean }',
    readCurrent: () => "只听我开关",
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      d.sendDesktopCommand({ action: "set_owner_only", on });
      return {
        ok: true,
        mutated: true,
        detail: on ? "已开启只听我模式" : "已关闭只听我模式",
        undo: {
          label: on ? "关闭只听我" : "开启只听我",
          run: () => {
            d.sendDesktopCommand({ action: "set_owner_only", on: !on });
            return on ? "已关闭只听我模式" : "已开启只听我模式";
          },
        },
      };
    },
  },
  {
    id: "audio.ambient_mode",
    domain: "voice",
    title: "切换一直听环境档位",
    safety: "safe_write",
    schemaHint: '{ "mode": "auto" | "quiet_office" | "social" }',
    readCurrent: (d) => d.getAmbientMode(),
    execute: (params, d) => {
      const mode = String(params.mode ?? "") as AmbientModeOverride;
      if (mode !== "auto" && mode !== "quiet_office" && mode !== "social") {
        return { ok: false, mutated: false, detail: `不支持的环境档位：${mode}` };
      }
      const prev = d.getAmbientMode();
      d.setAmbientMode(mode);
      const cn = { auto: "三境自动感应", quiet_office: "办公/上课极静档", social: "多人在场克制档" }[mode];
      return {
        ok: true,
        mutated: true,
        detail: `一直听环境模式已切到「${cn}」`,
        undo: {
          label: "恢复原环境档位",
          run: () => {
            d.setAmbientMode(prev);
            return `已恢复一直听环境档位为 ${prev}`;
          },
        },
      };
    },
  },
  {
    id: "tts.engine",
    domain: "voice",
    title: "切换语音合成引擎",
    safety: "safe_write",
    schemaHint: '{ "engine": "msedge" | "gptsovits" | "cloud" }',
    readCurrent: (d) => d.getTtsConfig().engine,
    execute: (params, d) => {
      const engine = String(params.engine ?? "") as TtsEngine;
      if (engine !== "msedge" && engine !== "gptsovits" && engine !== "cloud") {
        return { ok: false, mutated: false, detail: `不支持的语音引擎：${engine}` };
      }
      const prev = d.getTtsConfig().engine;
      d.setTtsEngine(engine);
      d.broadcastTtsConfig();
      if (engine === "gptsovits") d.ensureSovitsRunning();
      const cn = { msedge: "微软在线语音", gptsovits: "本地克隆（GPT-SoVITS）", cloud: "云端克隆语音" }[engine];
      return {
        ok: true,
        mutated: true,
        detail: `已把语音引擎切换为「${cn}」`,
        undo: {
          label: "切回原语音引擎",
          run: () => {
            d.setTtsEngine(prev);
            d.broadcastTtsConfig();
            return `已把语音引擎切回 ${prev}`;
          },
        },
      };
    },
  },
  {
    id: "tts.voice",
    domain: "voice",
    title: "切换微软内置音色",
    safety: "safe_write",
    schemaHint: '{ "query": "音色名（如晓晓/晓伊/云希/云扬等）" }',
    readCurrent: (d) => {
      const cur = d.ttsCurrentVoice();
      return VOICES.find((v) => v.id === cur)?.label ?? cur;
    },
    execute: async (params, d) => {
      const query = String(params.query ?? params.name ?? "").trim();
      const picked = resolveVoiceByQuery(query);
      if (!picked) {
        return {
          ok: false,
          mutated: false,
          detail: `没找到叫「${query}」的微软音色，可选：${VOICES.map((v) => v.label).join("、")}`,
        };
      }
      const prevId = d.ttsCurrentVoice();
      const ok = await d.ttsSetVoice(picked.id);
      if (!ok) {
        return { ok: false, mutated: false, detail: `切换音色「${picked.label}」未成功（可能当前处于隐私或离线状态）` };
      }
      d.broadcastTtsConfig();
      return {
        ok: true,
        mutated: true,
        detail: `已将微软音色切换为「${picked.label}」`,
        undo: {
          label: "换回原音色",
          run: async () => {
            await d.ttsSetVoice(prevId);
            d.broadcastTtsConfig();
            return "已换回原来的音色";
          },
        },
      };
    },
  },
  {
    id: "tts.speed",
    domain: "voice",
    title: "调节本地克隆语速",
    safety: "safe_write",
    schemaHint: '{ "speed"?: number(0.5..2.0), "delta"?: "faster"|"slower"|"reset" }',
    readCurrent: (d) => `${d.getTtsConfig().sovits.speed.toFixed(2)}x`,
    execute: (params, d) => {
      const prev = d.getTtsConfig().sovits.speed;
      let next = prev;
      const num = asNum(params.speed);
      if (num !== null) next = Math.max(0.5, Math.min(2.0, Math.round(num * 20) / 20));
      else if (params.delta === "faster") next = Math.min(2.0, Math.round((prev + 0.15) * 20) / 20);
      else if (params.delta === "slower") next = Math.max(0.5, Math.round((prev - 0.15) * 20) / 20);
      else if (params.delta === "reset") next = 1.0;
      else return { ok: false, mutated: false, detail: "缺少语速参数" };

      d.patchSovitsSpeed(next);
      d.broadcastTtsConfig();
      return {
        ok: true,
        mutated: true,
        detail: `已将本地语音语速调为 ${next.toFixed(2)}x`,
        undo: {
          label: `语速恢复为 ${prev.toFixed(2)}x`,
          run: () => {
            d.patchSovitsSpeed(prev);
            d.broadcastTtsConfig();
            return `已将语速恢复为 ${prev.toFixed(2)}x`;
          },
        },
      };
    },
  },
  {
    id: "asr.mode",
    domain: "voice",
    title: "切换语音识别定稿引擎（本机/云端）",
    safety: "safe_write",
    schemaHint: '{ "mode": "local" | "cloud" }',
    readCurrent: (d) => (d.getAsrMode() === "cloud" ? "云端定稿" : "本机定稿"),
    execute: (params, d) => {
      const mode = String(params.mode ?? "") as FinalizeMode;
      if (mode !== "local" && mode !== "cloud") return { ok: false, mutated: false, detail: `不支持的语音识别模式：${mode}` };
      const prev = d.getAsrMode();
      const res = d.setAsrMode(mode);
      return {
        ok: true,
        mutated: true,
        detail: res.mode === "cloud"
          ? (res.effective === "cloud" ? "语音识别定稿已切换为云端模式" : `已设为云端定稿（当前暂走本机：${res.why}）`)
          : "语音识别定稿已切换为本机模式",
        undo: {
          label: `语音识别切回${prev === "cloud" ? "云端" : "本机"}`,
          run: () => {
            d.setAsrMode(prev);
            return `已把语音识别定稿切回${prev === "cloud" ? "云端" : "本机"}`;
          },
        },
      };
    },
  },

  {
    id: "privacy.toggle",
    domain: "sensor",
    title: "开关隐私模式",
    safety: "safe_write",
    schemaHint: '{ "on": boolean }',
    readCurrent: (d) => (d.getPrivacy() ? "开启" : "关闭"),
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      const prev = d.getPrivacy();
      d.setPrivacy(on);
      return {
        ok: true,
        mutated: true,
        detail: on ? "隐私模式已开启（摄像头、录屏与云端链路已停住）" : "隐私模式已关闭，正常感知已恢复",
        undo: {
          label: prev ? "恢复隐私模式开启" : "恢复关闭隐私模式",
          run: () => {
            d.setPrivacy(prev);
            return prev ? "已恢复开启隐私模式" : "已恢复关闭隐私模式";
          },
        },
      };
    },
  },
  {
    id: "camera.auto",
    domain: "sensor",
    title: "开关自主拍照",
    safety: "safe_write",
    schemaHint: '{ "on": boolean }',
    readCurrent: (d) => (d.getVisionConfig().cameraAutoMode === "auto" ? "开启" : "关闭"),
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      const prev = d.getVisionConfig().cameraAutoMode === "auto";
      d.patchVisionConfig({ cameraAutoMode: on ? "auto" : "off" });
      return {
        ok: true,
        mutated: true,
        detail: on ? "已开启自主拍照观察" : "已关闭自主拍照",
        undo: {
          label: prev ? "恢复开启自主拍照" : "关闭自主拍照",
          run: () => {
            d.patchVisionConfig({ cameraAutoMode: prev ? "auto" : "off" });
            return prev ? "已恢复开启自主拍照" : "已关闭自主拍照";
          },
        },
      };
    },
  },
  {
    id: "camera.ambient",
    domain: "sensor",
    title: "开关常驻桌前视觉",
    safety: "safe_write",
    schemaHint: '{ "on": boolean }',
    readCurrent: (d) => (d.getVisionConfig().ambientCameraEnabled ? "开启" : "关闭"),
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      const prev = d.getVisionConfig().ambientCameraEnabled;
      d.patchVisionConfig({ ambientCameraEnabled: on });
      return {
        ok: true,
        mutated: true,
        detail: on ? "已开启常驻桌前视觉" : "已关闭常驻桌前视觉并释放摄像头",
        undo: {
          label: prev ? "恢复常驻桌前视觉" : "关闭常驻桌前视觉",
          run: () => {
            d.patchVisionConfig({ ambientCameraEnabled: prev });
            return prev ? "已恢复开启常驻桌前视觉" : "已关闭常驻桌前视觉";
          },
        },
      };
    },
  },
  {
    id: "air_gesture.mode",
    domain: "sensor",
    title: "开关隔空手势遥控",
    safety: "safe_write",
    schemaHint: '{ "mode": "off" | "full" | "hud" }',
    readCurrent: () => "支持关闭/全功能/仅预览",
    execute: (params, d) => {
      const mode = String(params.mode ?? "");
      if (mode !== "off" && mode !== "full" && mode !== "hud") {
        return { ok: false, mutated: false, detail: `不支持的隔空手势模式：${mode}` };
      }
      const res = d.setAirGesture(mode);
      return {
        ok: res.ok,
        mutated: res.ok,
        detail: res.detail,
        ...(res.ok && mode !== "off"
          ? {
              undo: {
                label: "关闭隔空手势",
                run: () => d.setAirGesture("off").detail,
              },
            }
          : {}),
      };
    },
  },
  {
    id: "live_answer.toggle",
    domain: "system",
    title: "开关实时答题模式",
    safety: "safe_write",
    schemaHint: '{ "on": boolean }',
    readCurrent: () => "实时答题开关",
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      const detail = d.setLiveAnswer(on);
      return {
        ok: true,
        mutated: true,
        detail,
        undo: {
          label: on ? "关闭实时答题" : "开启实时答题",
          run: () => d.setLiveAnswer(!on),
        },
      };
    },
  },
  {
    id: "budget.set",
    domain: "system",
    title: "设置每日 AI 预算上限",
    safety: "safe_write",
    schemaHint: '{ "yuan": number(0..500) }',
    readCurrent: (d) => `${d.getBudgetYuan()} 元/天`,
    execute: (params, d) => {
      const yuan = asNum(params.yuan);
      if (yuan === null || yuan < 0 || yuan > 500) {
        return { ok: false, mutated: false, detail: "每日预算需在 0 到 500 元之间" };
      }
      const prev = d.getBudgetYuan();
      const clamped = Math.round(yuan * 100) / 100;
      d.setBudgetYuan(clamped);
      return {
        ok: true,
        mutated: true,
        detail: `已将每日 AI 预算上限设为 ${clamped} 元`,
        undo: {
          label: `每日预算改回 ${prev} 元`,
          run: () => {
            d.setBudgetYuan(prev);
            return `已将每日 AI 预算改回 ${prev} 元`;
          },
        },
      };
    },
  },

  {
    id: "console.open_tab",
    domain: "console",
    title: "打开控制台或直达指定页面",
    safety: "safe_write",
    schemaHint: '{ "tab"?: "todo"|"inbox"|"reports"|"sessions"|"desk"|"life_xr"|"screen"|"events"|"smarthome"|"memory"|"people"|"shape"|"voice"|"vision"|"files"|"phone"|"watch"|"wechat"|"work"|"settings"|"status" }',
    readCurrent: () => "控制台导航",
    execute: (params, d) => {
      const rawTab = params.tab ? String(params.tab) as AdminTabKey : undefined;
      const tab = rawTab && VALID_TABS.has(rawTab) ? rawTab : undefined;
      d.sendDesktopCommand({ action: "open_admin", ...(tab ? { tab } : {}) });
      return { ok: true, mutated: true, detail: tab ? `已打开控制台并跳到 ${tab} 页` : "已打开控制台" };
    },
  },
  {
    id: "console.theme",
    domain: "console",
    title: "切换控制台深色/浅色主题与强调色",
    safety: "safe_write",
    schemaHint: '{ "mode"?: "dark"|"light"|"auto", "accentId"?: "brass"|"celadon"|"sakura"|"mist"|"sage"|"stone" }',
    readCurrent: () => "支持深色/浅色/跟随系统与 6 套强调色",
    execute: (params, d) => {
      const mode = params.mode === "dark" || params.mode === "light" || params.mode === "auto" ? params.mode : undefined;
      const accentId = typeof params.accentId === "string" && VALID_ACCENTS.has(params.accentId) ? params.accentId : undefined;
      if (!mode && !accentId) return { ok: false, mutated: false, detail: "请说明要切换深色/浅色模式或强调色" };
      d.sendDesktopCommand({ action: "set_console_theme", ...(mode ? { mode } : {}), ...(accentId ? { accentId } : {}) });
      const parts: string[] = [];
      if (mode) parts.push({ dark: "深色模式", light: "浅色模式", auto: "跟随系统主题" }[mode]);
      if (accentId) parts.push(`「${ACCENT_CN[accentId] ?? accentId}」强调色`);
      return { ok: true, mutated: true, detail: `已将控制台外观切换为${parts.join(" + ")}` };
    },
  },
  {
    id: "screen_time.detail_titles",
    domain: "console",
    title: "开关屏幕时间详细窗口标题记录",
    safety: "safe_write",
    schemaHint: '{ "on": boolean }',
    readCurrent: (d) => (d.getScreenTimeDetail() ? "开启" : "关闭"),
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      const prev = d.getScreenTimeDetail();
      d.setScreenTimeDetail(on);
      return {
        ok: true,
        mutated: true,
        detail: on ? "已开启屏幕时间详细窗口标题记录" : "已关闭屏幕时间详细窗口标题记录（仅统计应用大类）",
        undo: {
          label: prev ? "恢复开启详细标题记录" : "关闭详细标题记录",
          run: () => {
            d.setScreenTimeDetail(prev);
            return prev ? "已恢复开启屏幕时间详细记录" : "已恢复关闭屏幕时间详细记录";
          },
        },
      };
    },
  },
  {
    id: "screenrec.toggle",
    domain: "console",
    title: "开关后台录屏记录",
    safety: "safe_write",
    schemaHint: '{ "on": boolean }',
    readCurrent: (d) => (d.getScreenrecEnabled() ? "开启" : "关闭"),
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      const prev = d.getScreenrecEnabled();
      const err = d.setScreenrecEnabled(on);
      if (err) return { ok: false, mutated: false, detail: `录屏设置未生效：${err}` };
      return {
        ok: true,
        mutated: true,
        detail: on ? "已开启后台录屏功能" : "已关闭后台录屏功能",
        undo: {
          label: prev ? "恢复开启录屏" : "关闭录屏",
          run: () => {
            d.setScreenrecEnabled(prev);
            return prev ? "已恢复开启录屏" : "已恢复关闭录屏";
          },
        },
      };
    },
  },
  {
    id: "wechat.image_cloud",
    domain: "console",
    title: "开关微信图片云端识别",
    safety: "safe_write",
    schemaHint: '{ "on": boolean }',
    readCurrent: (d) => (d.getWechatFlags().imageCloud ? "开启" : "关闭"),
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      const prev = d.getWechatFlags().imageCloud;
      d.setWechatFlags({ imageCloud: on });
      return {
        ok: true,
        mutated: true,
        detail: on ? "已开启微信图片云端识别" : "已关闭微信图片云端识别（仅本机看图）",
        undo: {
          label: "恢复微信看图设置",
          run: () => {
            d.setWechatFlags({ imageCloud: prev });
            return prev ? "已恢复开启微信图片云端识别" : "已恢复关闭微信图片云端识别";
          },
        },
      };
    },
  },
  {
    id: "wechat.auto_groups",
    domain: "console",
    title: "开关微信发言自动勾选群聊",
    safety: "safe_write",
    schemaHint: '{ "on": boolean }',
    readCurrent: (d) => (d.getWechatFlags().autoGroups ? "开启" : "关闭"),
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      const prev = d.getWechatFlags().autoGroups;
      d.setWechatFlags({ autoGroups: on });
      return {
        ok: true,
        mutated: true,
        detail: on ? "已开启微信「发过言就自动加入关注群」" : "已关闭微信自动勾选群聊",
        undo: {
          label: "恢复微信自动勾群设置",
          run: () => {
            d.setWechatFlags({ autoGroups: prev });
            return prev ? "已恢复开启微信自动勾群" : "已恢复关闭微信自动勾群";
          },
        },
      };
    },
  },
  {
    id: "phone.image_cloud",
    domain: "console",
    title: "开关手机图片云端识别",
    safety: "safe_write",
    schemaHint: '{ "on": boolean }',
    readCurrent: (d) => (d.getPhoneImageCloud() ? "开启" : "关闭"),
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      const prev = d.getPhoneImageCloud();
      d.setPhoneImageCloud(on);
      return {
        ok: true,
        mutated: true,
        detail: on ? "已开启手机图片云端识别" : "已关闭手机图片云端识别",
        undo: {
          label: "恢复手机看图设置",
          run: () => {
            d.setPhoneImageCloud(prev);
            return prev ? "已恢复开启手机图片云端识别" : "已恢复关闭手机图片云端识别";
          },
        },
      };
    },
  },
  {
    id: "work.auto_backup",
    domain: "system",
    title: "开关干活前自动备份",
    safety: "safe_write",
    schemaHint: '{ "on": boolean }',
    readCurrent: (d) => (d.getWorkPolicy().backupOn ? "开启" : "关闭"),
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      const prev = d.getWorkPolicy().backupOn;
      d.setWorkPolicy({ on });
      return {
        ok: true,
        mutated: true,
        detail: on ? "已开启改文件前自动备份" : "已关闭改文件前自动备份",
        undo: {
          label: "恢复自动备份设置",
          run: () => {
            d.setWorkPolicy({ on: prev });
            return prev ? "已恢复开启自动备份" : "已恢复关闭自动备份";
          },
        },
      };
    },
  },
  {
    id: "work.auto_level",
    domain: "system",
    title: "调节干活放手档",
    safety: "safe_write",
    schemaHint: '{ "level": "ask_each" | "per_job" | "hands_off" }',
    readCurrent: (d) => d.getWorkPolicy().auto,
    execute: (params, d) => {
      const raw = String(params.level ?? "");
      if (!isAutoLevel(raw)) return { ok: false, mutated: false, detail: `不支持的放手档：${raw}` };
      const prev = d.getWorkPolicy().auto;
      d.setWorkPolicy({ auto: raw });
      const cn: Record<AutoLevel, string> = { ask_each: "每步都问我", per_job: "每件事问一次", hands_off: "充分放手" };
      return {
        ok: true,
        mutated: true,
        detail: `已把干活放手档设为「${cn[raw]}」`,
        undo: {
          label: `放手档改回${cn[prev]}`,
          run: () => {
            d.setWorkPolicy({ auto: prev });
            return `已把干活放手档改回「${cn[prev]}」`;
          },
        },
      };
    },
  },
  {
    id: "work.outbound_ask",
    domain: "system",
    title: "开关外发前先问我",
    safety: "safe_write",
    schemaHint: '{ "on": boolean }',
    readCurrent: (d) => (d.getWorkPolicy().outboundAsk ? "开启" : "关闭"),
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "缺少 on 参数" };
      const prev = d.getWorkPolicy().outboundAsk;
      d.setWorkPolicy({ outboundAsk: on });
      return {
        ok: true,
        mutated: true,
        detail: on ? "已开启外发前先问我" : "已关闭外发前逐次询问",
        undo: {
          label: "恢复外发询问设置",
          run: () => {
            d.setWorkPolicy({ outboundAsk: prev });
            return prev ? "已恢复开启外发询问" : "已恢复关闭外发询问";
          },
        },
      };
    },
  },
  {
    id: "file_index.images",
    domain: "console",
    title: "设置文件索引看图模式",
    safety: "safe_write",
    schemaHint: '{ "mode": "off" | "local" | "cloud" }',
    readCurrent: (d) => d.getFileIndexImages(),
    execute: (params, d) => {
      const mode = String(params.mode ?? "");
      if (mode !== "off" && mode !== "local" && mode !== "cloud") {
        return { ok: false, mutated: false, detail: `不支持的文件看图模式：${mode}` };
      }
      const prev = d.getFileIndexImages();
      d.setFileIndexImages(mode);
      const cn = { off: "关闭看图", local: "仅本机看图", cloud: "云端看图" }[mode];
      return {
        ok: true,
        mutated: true,
        detail: `文件索引看图已设为「${cn}」`,
        undo: {
          label: "恢复文件索引看图设置",
          run: () => {
            d.setFileIndexImages(prev);
            return `已把文件索引看图恢复为 ${prev}`;
          },
        },
      };
    },
  },
  {
    id: "file_index.rescan",
    domain: "console",
    title: "立刻重新扫描本机文件索引",
    safety: "safe_write",
    schemaHint: "{}",
    readCurrent: () => "可触发重扫",
    execute: (_params, d) => {
      d.triggerFileIndexRescan();
      return { ok: true, mutated: true, detail: "已在后台触发一次本机文件索引重新扫描" };
    },
  },
  {
    id: "motion_learn.prefs",
    domain: "activity",
    title: "开关自主学动作与 rana 收藏灵感/2D额度学习",
    safety: "safe_write",
    schemaHint: '{ "enabled"?: boolean, "fromRana"?: boolean, "allow2dAiGen"?: boolean, "dailyQuotaMax"?: number(1..5) }',
    readCurrent: (d) => {
      const p = d.getMotionLearnPrefs?.() ?? getMotionLearnState().prefs;
      return `总开关:${p.enabled ? "开" : "关"} / rana灵感:${p.fromRana ? "开" : "关"} / 2D额度:${p.allow2dAiGen ? "开" : "关"} (${p.dailyQuotaMax}次/天)`;
    },
    execute: (params, d) => {
      const getP = d.getMotionLearnPrefs ?? (() => getMotionLearnState().prefs);
      const setP = d.patchMotionLearnPrefs ?? ((p) => patchMotionLearnPrefs(p));
      const prev = { ...getP() };
      const patch: { enabled?: boolean; fromRana?: boolean; allow2dAiGen?: boolean; dailyQuotaMax?: number } = {};
      if (params.enabled !== undefined) { const v = asBool(params.enabled); if (v !== null) patch.enabled = v; }
      if (params.fromRana !== undefined) { const v = asBool(params.fromRana); if (v !== null) patch.fromRana = v; }
      if (params.allow2dAiGen !== undefined) { const v = asBool(params.allow2dAiGen); if (v !== null) patch.allow2dAiGen = v; }
      if (params.dailyQuotaMax !== undefined) { const n = asNum(params.dailyQuotaMax); if (n !== null) patch.dailyQuotaMax = Math.max(1, Math.min(5, Math.round(n))); }
      if (!Object.keys(patch).length) return { ok: false, mutated: false, detail: "缺少要修改的自主学动作开关参数" };
      const next = setP(patch);
      return {
        ok: true,
        mutated: true,
        detail: `已更新自主学动作开关（总开关：${next.enabled ? "开" : "关"}，从收藏发现：${next.fromRana ? "开" : "关"}，2D 额度学习：${next.allow2dAiGen ? "开" : "关"}，每日上限 ${next.dailyQuotaMax} 次）`,
        undo: {
          label: "恢复原自主学动作开关",
          run: () => {
            setP(prev);
            return "已恢复原来的自主学动作开关设置";
          },
        },
      };
    },
  },
  {
    id: "life.autonomy",
    domain: "activity",
    title: "开关生活主动关怀（节假日饮食/天气带伞/离家巡检/顺路合单/精力护航/愿望单）",
    safety: "safe_write",
    schemaHint: '{ "enabled"?: boolean, "culturalFestivals"?: boolean, "weatherCare"?: boolean, "homeSafety"?: boolean, "errandBundle"?: boolean, "bodyRhythm"?: boolean, "socialCare"?: boolean, "lifeWishlist"?: boolean, "scheduleConflicts"?: boolean, "tripPrep"?: boolean, "subscriptionGuard"?: boolean, "goalPlans"?: boolean, "dailyNudgeCap"?: number(0..12) }',
    readCurrent: () => {
      const p = getLifeAutonomyPrefs();
      const onCount = Object.values(p.domains).filter(Boolean).length;
      return `总开关:${p.enabled ? "开" : "关"} / 已开 ${onCount}/7 个生活域 / 上限 ${p.dailyNudgeCap}次/天`;
    },
    execute: (params) => {
      const prev = getLifeAutonomyPrefs();
      const patch: Parameters<typeof patchLifeAutonomyPrefs>[0] = {};
      const domPatch: Partial<Record<LifeDomainKey, boolean>> = {};
      if (params.enabled !== undefined) { const v = asBool(params.enabled); if (v !== null) patch.enabled = v; }
      if (params.dailyNudgeCap !== undefined) {
        const n = asNum(params.dailyNudgeCap);
        if (n !== null) patch.dailyNudgeCap = Math.max(0, Math.min(12, Math.round(n)));
      }
      const domKeys: LifeDomainKey[] = ["culturalFestivals", "weatherCare", "homeSafety", "errandBundle", "bodyRhythm", "socialCare", "lifeWishlist", "scheduleConflicts", "tripPrep", "subscriptionGuard", "goalPlans"];
      for (const k of domKeys) {
        if (params[k] !== undefined) {
          const v = asBool(params[k]);
          if (v !== null) domPatch[k] = v;
        }
      }
      if (Object.keys(domPatch).length) patch.domains = domPatch;
      if (patch.enabled === undefined && patch.dailyNudgeCap === undefined && !Object.keys(domPatch).length) {
        return { ok: false, mutated: false, detail: "缺少要调整的生活主动关怀参数" };
      }
      const next = patchLifeAutonomyPrefs(patch);
      const onCount = Object.values(next.domains).filter(Boolean).length;
      return {
        ok: true,
        mutated: true,
        detail: `已更新生活主动关怀设置（总开关：${next.enabled ? "开" : "关"}，已开启 ${onCount}/7 个生活域，每日触达上限 ${next.dailyNudgeCap} 次）`,
        undo: {
          label: "恢复原生活主动关怀设置",
          run: () => {
            patchLifeAutonomyPrefs({
              enabled: prev.enabled,
              domains: prev.domains,
              dailyNudgeCap: prev.dailyNudgeCap,
            });
            return "已恢复原来的生活主动关怀设置";
          },
        },
      };
    },
  },
  {
    id: "mail.enabled",
    domain: "console",
    title: "开启或关闭 QQ/IMAP 邮箱同步",
    safety: "safe_write",
    schemaHint: '{"on": true|false}',
    readCurrent: (d) => {
      const st = d.getMailState?.() ?? { enabled: false, configured: false, inboxSyncEnabled: false, preset: "qq" };
      if (!st.configured) return "未填写邮箱或授权码";
      return st.enabled ? `已开启（收件箱抓取：${st.inboxSyncEnabled ? "开" : "关"}）` : "已配置但总开关关闭";
    },
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "请明确说明开启或关闭邮箱同步" };
      const prev = d.getMailState?.();
      if (on && prev && !prev.configured) {
        d.sendDesktopCommand({ action: "open_admin", tab: "settings" });
        return {
          ok: true,
          mutated: false,
          detail: "还没填好邮箱地址或授权码，已帮你打开控制台「设置 → 扩展中心 → QQ 邮箱」页，填好授权码保存后就能一键开启",
        };
      }
      const next = d.setMailEnabled?.(on);
      if (!next) return { ok: false, mutated: false, detail: "当前运行环境不支持直接切换邮箱开关" };
      return {
        ok: true,
        mutated: true,
        detail: on
          ? `已开启 QQ/IMAP 邮箱收件箱同步${next.syncing ? "，正在后台拉取近期邮件并自动识别待办" : ""}`
          : "已关闭 QQ/IMAP 邮箱自动同步",
        undo: {
          label: "恢复原邮箱开关",
          run: () => {
            d.setMailEnabled?.(Boolean(prev?.enabled));
            return `已恢复 QQ/IMAP 邮箱为${prev?.enabled ? "开启" : "关闭"}`;
          },
        },
      };
    },
  },
  {
    id: "work_notify.enabled",
    domain: "console",
    title: "开启或关闭办公通知保护（企业微信/飞书/钉钉，仅本机）",
    safety: "safe_write",
    schemaHint: '{"on": true|false}',
    readCurrent: (d) => {
      const st = d.getWorkNotifyState?.() ?? { enabled: false, windowMin: 5, packages: [] };
      return st.enabled ? `开（仅本机，截图保护 ${st.windowMin} 分钟）` : "关";
    },
    execute: (params, d) => {
      const on = asBool(params.on);
      if (on === null) return { ok: false, mutated: false, detail: "请明确说明开启或关闭办公通知保护" };
      const prev = d.getWorkNotifyState?.();
      const next = d.setWorkNotifyEnabled?.(on);
      if (!next) return { ok: false, mutated: false, detail: "当前运行环境不支持切换办公通知开关" };
      return {
        ok: true,
        mutated: true,
        detail: on
          ? `已开启办公通知保护（企业微信/飞书/钉钉全程仅本机识别待办、绝不上云，截屏自动保护 ${next.windowMin} 分钟）`
          : "已关闭办公通知保护",
        undo: {
          label: "恢复原办公通知保护开关",
          run: () => {
            d.setWorkNotifyEnabled?.(Boolean(prev?.enabled));
            return `已恢复办公通知保护为${prev?.enabled ? "开启" : "关闭"}`;
          },
        },
      };
    },
  },
  {
    id: "settings.status",
    domain: "system",
    title: "查看当前核心设置总览",
    safety: "read",
    schemaHint: "{}",
    readCurrent: () => "总览",
    execute: (_params, d) => {
      const av = d.getAvatarSettings();
      const all = listAllAvatars(av);
      const curAvatar = all.find((a) => a.url === av.current)?.label ?? all[0]?.label ?? "默认";
      const act = currentActivityLevel(av);
      const { cards, activeId } = d.listPersonaCards();
      const curPersona = cards.find((c) => c.id === activeId)?.name ?? "默认";
      const tts = d.getTtsConfig();
      const voiceLabel = VOICES.find((v) => v.id === d.ttsCurrentVoice())?.label ?? d.ttsCurrentVoice();
      const meta = d.getMetaSettings();
      const vis = d.getVisionConfig();
      const work = d.getWorkPolicy();
      const summary = [
        `形象：${curAvatar}（共 ${all.length} 套可用）`,
        `活跃度：${act}（动作 ${av.actionPolicy.mode}/${av.actionPolicy.cooldownSec}秒）`,
        `人格：${curPersona}`,
        `语音：${tts.engine}（微软音色 ${voiceLabel}，本地语速 ${tts.sovits.speed}x）`,
        `语音识别定稿：${d.getAsrMode() === "cloud" ? "云端" : "本机"}`,
        `隐私模式：${d.getPrivacy() ? "开" : "关"}`,
        `Meta 随心：${meta.enabled ? `开（${meta.intensity}）` : "关"}`,
        `随身吐槽：${d.getBanterMode()}`,
        `桌前常驻视觉：${vis.ambientCameraEnabled ? "开" : "关"}｜自主拍照：${vis.cameraAutoMode === "auto" ? "开" : "关"}`,
        `干活放手档：${work.auto}｜自动备份：${work.backupOn ? "开" : "关"}｜每日预算：${d.getBudgetYuan()} 元`,
      ].join("；");
      return { ok: true, mutated: false, detail: summary };
    },
  },
];

export const SELF_CONTROL_MAP = new Map<string, SelfControlSpec>(
  SELF_CONTROL_SPECS.map((spec) => [spec.id, spec]),
);

export function createLiveSelfControlDeps(): SelfControlDeps {
  return {
    getAvatarSettings,
    patchAvatarSettings,
    broadcastAvatarSettings: (s) => broadcast({ type: "avatar_settings", payload: s }),
    applyAvatarUrl: (url) => broadcast({ type: "apply_avatar", payload: { url } }),
    sendDesktopCommand: (cmd) => broadcast({ type: "desktop_command", payload: cmd }),
    listPersonaCards,
    setActivePersonaCard,
    broadcastPersonaCards: (payload) => broadcast({ type: "persona_cards", payload }),
    getTtsConfig,
    setTtsEngine,
    ttsSetVoice,
    ttsCurrentVoice,
    patchSovitsSpeed: (speed) => patchSovits({ speed }),
    broadcastTtsConfig: () => broadcast({ type: "tts_config", payload: ttsConfigPayload() }),
    ensureSovitsRunning: () => { void ensureSovitsRunning(); },
    getAsrMode: () => asrSettings().finalize,
    setAsrMode: (mode) => {
      const s = setAsrSettings({ finalize: mode });
      const r = finalizeRoute();
      return { mode: s.finalize, effective: r.mode, why: r.why };
    },
    getMetaSettings: () => getMetaSettings(),
    setMetaSettings: (patch) => {
      const payload = setMetaSettings(patch);
      broadcast({ type: "meta_state", payload });
      return payload.settings;
    },
    getBanterMode: () => banterSettings().mode,
    setBanterMode: (mode) => setBanterSettings({ mode }).mode,
    getVisionConfig: () => {
      const v = getVisionConfig();
      return { cameraAutoMode: v.cameraAutoMode, ambientCameraEnabled: v.ambientCameraEnabled };
    },
    patchVisionConfig: (patch) => {
      const next = patchVisionConfig(patch);
      broadcast({ type: "vision_config", payload: next });
    },
    setAirGesture: (mode) => {
      if (mode === "off") {
        stopAirGesture();
        return { ok: true, detail: "已关闭隔空手势操控并释放摄像头" };
      }
      const st = startAirGesture({ mode, preview: mode === "hud" });
      if (!st.running) return { ok: false, detail: st.lastError || "未能开启隔空手势（请检查隐私模式或摄像头状态）" };
      return { ok: true, detail: mode === "hud" ? "已开启隔空手势仅预览模式" : "已开启隔空手势遥控模式" };
    },
    getPrivacy: () => privacyOn(),
    setPrivacy: (on) => {
      setPrivacy(on);
      broadcast({ type: "privacy_state", payload: { on } });
    },
    getAmbientMode: () => getAmbientModeOverride(),
    setAmbientMode: (mode) => setAmbientModeOverride(mode),
    getInterruptStyle: () => getInterruptPolicy().style,
    setInterruptStyle: (style) => setInterruptPolicy({ style }).style,
    getScreenTimeDetail: () => getScreenTimeDetail(),
    setScreenTimeDetail: (on) => {
      setScreenTimeDetail(on);
      broadcast({ type: "screen_time", payload: screenTimeOverview(7) });
    },
    getScreenrecEnabled: () => screenrecStatus().enabled,
    setScreenrecEnabled: (on) => {
      const err = setScreenrec({ enabled: on });
      broadcast({ type: "screenrec_status", payload: screenrecStatus() });
      return err ?? null;
    },
    getWechatFlags: () => {
      const c = wechatConfig();
      return { imageCloud: c.imageCloud, autoGroups: c.autoGroups };
    },
    setWechatFlags: (patch) => {
      saveWechatConfig(patch);
    },
    getPhoneImageCloud: () => phoneImageCloud(),
    setPhoneImageCloud: (on) => setLocalImage({ phoneCloud: on }),
    getWorkPolicy: () => {
      const c = backupConfig();
      return { backupOn: c.on, auto: c.auto, outboundAsk: c.outboundAsk };
    },
    setWorkPolicy: (patch) => {
      saveBackupConfig(patch);
      broadcast({ type: "file_policy", payload: filePolicyView() });
    },
    getFileIndexImages: () => fileIndexSettings().images,
    setFileIndexImages: (mode) => {
      saveFileIndexSettings({ images: mode });
      broadcast({ type: "file_index", payload: { ...fileIndexView(), habits: null, makingHabits: false } });
    },
    triggerFileIndexRescan: () => { void runFileJob("force"); },
    setLiveAnswer: (on) => setLiveByOwner(on, "口头"),
    getBudgetYuan: () => buildAutonomyMatrixView().cost.questBudgetYuan,
    setBudgetYuan: (yuan) => setQuestBudget(yuan),
    getMotionLearnPrefs: () => getMotionLearnState().prefs,
    patchMotionLearnPrefs: (patch) => patchMotionLearnPrefs(patch),
    getMailState: () => {
      const c = readMailConfig();
      return {
        enabled: c.enabled,
        configured: Boolean(c.email && c.authCode),
        inboxSyncEnabled: c.inboxSyncEnabled,
        preset: c.preset,
      };
    },
    setMailEnabled: (on) => {
      const cur = readMailConfig();
      const configured = Boolean(cur.email && cur.authCode);
      if (!configured) return { enabled: false, configured: false, syncing: false };
      const saved = saveMailConfig({ enabled: on, ...(on ? { inboxSyncEnabled: true } : {}) });
      broadcast({ type: "mail_state", payload: mailConfigView() });
      const syncing = Boolean(on && saved.enabled && saved.inboxSyncEnabled && !privacyOn());
      if (syncing) {
        void syncMailInbox({ cfg: saved, ingest: true }).catch(() => {});
      }
      return { enabled: saved.enabled, configured: true, syncing };
    },
    getWorkNotifyState: () => {
      const c = getWorkNotifyConfig();
      return { enabled: c.enabled, windowMin: c.windowMin, packages: c.packages };
    },
    setWorkNotifyEnabled: (on) => {
      const saved = setWorkNotifyConfig({ enabled: on });
      return { enabled: saved.enabled, windowMin: saved.windowMin };
    },
  };
}

export function buildRegistryPromptCatalog(deps: SelfControlDeps): string {
  const s = deps.getAvatarSettings();
  const avatars = listAllAvatars(s).map((a) => a.label);
  const personas = deps.listPersonaCards().cards.map((c) => c.name);
  const voices = VOICES.map((v) => v.label);

  const lines = SELF_CONTROL_SPECS.map(
    (spec) => `- ${spec.id} | ${spec.title} | 参数: ${spec.schemaHint} | 当前: ${spec.readCurrent(deps)}`,
  );
  return [
    `【当前已装形象】${avatars.join("、")}`,
    `【当前人格卡】${personas.join("、")}`,
    `【微软音色】${voices.join("、")}`,
    `【可用控制项】`,
    ...lines,
  ].join("\n");
}
