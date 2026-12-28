<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from "vue";
import type {
  ActionPolicyMode,
  AutonomyView,
  BudgetModuleKey,
  BudgetModulePolicies,
  BudgetModulePolicy,
  LocalModelStatus,
  LoreView,
  OwnerGoalView,
  PetGoalView,
  ProactiveReactionView,
  QuotaViewMsg,
  ScreenrecStatus,
  ServerToClient,
  TimezoneMode,
  TimezoneStateView,
  ToolRunView,
  UsageBudgetView,
  UsageDay,
  UsageGateStats,
  UsageModuleItem,
} from "../../shared/protocol";
import {
  avatarSettings,
  pushActionPolicy,
  pushInnerThought,
  pushNudges,
  pushProactiveSpeech,
} from "../avatarSettings";
import { AVATAR_BASE } from "../avatars";
import { appDateTime, appMmDd, appMmDdHm } from "../utils/time";
import type { BootStyle } from "../components/CinematicBootOverlay.vue";
import UiIcon from "../components/UiIcon.vue";
import type ModelRoutingCardComp from "./ModelRoutingCard.vue";

const ModelRoutingCard = defineAsyncComponent(() => import("./ModelRoutingCard.vue"));
const ModulesCenterPanel = defineAsyncComponent(() => import("./ModulesCenterPanel.vue"));
const AirGesturePanel = defineAsyncComponent(() => import("../components/AirGesturePanel.vue"));

const props = defineProps<{
  connected: boolean;
  active: boolean;
  timezoneState: TimezoneStateView | null;
  sr: ScreenrecStatus | null;
}>();
const emit = defineEmits<{
  send: [msg: unknown];
  navigate: [viewId: string];
  setTimezoneMode: [mode: TimezoneMode, tz?: string];
  replayBoot: [style: BootStyle, gestureOn: boolean];
  modulesChanged: [hiddenTabs: string[]];
  openOnboarding: [];
}>();
function wsSend(msg: unknown) { emit("send", msg); }

const tzManualDraft = ref("Asia/Shanghai");
const TZ_BASE_PRESETS: { id: string; label: string }[] = [
  { id: "Asia/Shanghai", label: "中国标准时间 · 北京/上海 (UTC+08:00)" },
  { id: "Asia/Hong_Kong", label: "香港 (UTC+08:00)" },
  { id: "Asia/Taipei", label: "台北 (UTC+08:00)" },
  { id: "Asia/Singapore", label: "新加坡 (UTC+08:00)" },
  { id: "Asia/Tokyo", label: "东京 (UTC+09:00)" },
  { id: "Asia/Seoul", label: "首尔 (UTC+09:00)" },
  { id: "America/New_York", label: "北美东部 · 纽约 (UTC-05:00 / 夏令 -04:00)" },
  { id: "America/Chicago", label: "北美中部 · 芝加哥 (UTC-06:00 / 夏令 -05:00)" },
  { id: "America/Los_Angeles", label: "北美太平洋 · 洛杉矶 (UTC-08:00 / 夏令 -07:00)" },
  { id: "Europe/London", label: "伦敦 (UTC+00:00 / 夏令 +01:00)" },
  { id: "Europe/Paris", label: "巴黎 / 柏林 (UTC+01:00 / 夏令 +02:00)" },
  { id: "Australia/Sydney", label: "悉尼 (UTC+10:00 / 夏令 +11:00)" },
  { id: "UTC", label: "协调世界时 (UTC+00:00)" },
];
const tzOptions = computed(() => {
  const seen = new Set(TZ_BASE_PRESETS.map((x) => x.id));
  const extra: { id: string; label: string }[] = [];
  const addExtra = (tz?: string) => {
    if (!tz || seen.has(tz)) return;
    seen.add(tz);
    extra.push({ id: tz, label: `${tz}（设备上报）` });
  };
  addExtra(props.timezoneState?.effectiveTz);
  addExtra(props.timezoneState?.manualTz);
  for (const d of props.timezoneState?.devices ?? []) addExtra(d.tz);
  return [...TZ_BASE_PRESETS, ...extra];
});
watch(() => props.timezoneState, (st) => {
  if (!st) return;
  if (st.manualTz) tzManualDraft.value = st.manualTz;
  else if (!tzManualDraft.value) tzManualDraft.value = st.effectiveTz;
}, { immediate: true });

const settingsSubTab = ref<"models" | "modules" | "rhythm" | "ledger">("models");
const modelRoutingCard = ref<InstanceType<typeof ModelRoutingCardComp> | null>(null);

function setSubTab(sub: "models" | "modules" | "rhythm" | "ledger") {
  settingsSubTab.value = sub;
}

const toolRuns = ref<ToolRunView[]>([]);
function rateRun(r: ToolRunView, fb: "good" | "bad") {
  wsSend({ type: "set_tool_feedback", payload: { id: r.id, feedback: r.feedback === fb ? "" : fb } });
}

const loreNotes = ref<LoreView[]>([]);
const loreAutonomy = ref<AutonomyView[]>([]);
const loreQuota = ref<QuotaViewMsg | null>(null);

function deleteLore(id: number) {
  wsSend({ type: "delete_lore", payload: { id } });
}

const localModel = ref<LocalModelStatus>({
  installed: false, running: false, modelReady: false, onGpu: null,
  model: "", judgeOn: false, privateViaCloud: false, privacyBlocksCloud: false, autostart: false, note: "",
});
const lmBusy = ref(false);
const lmBusyNote = ref("");
function lmSet(payload: { judgeOn?: boolean; privateViaCloud?: boolean; autostart?: boolean; action?: "start" | "stop" }) {
  lmBusy.value = true;
  lmBusyNote.value = payload.action === "start" ? "正在启动，要几秒…" : payload.action === "stop" ? "正在关闭…" : "保存中…";
  wsSend({ type: "set_local_model", payload });
}
function togglePrivateViaCloud(ev: Event) {
  const on = !localModel.value.privateViaCloud;
  if (on && !window.confirm(
    "打开后，下面这些会发到云端处理（有没有本机模型都一样）：\n"
    + "· 屏幕和录屏画面、微信里的图片和表情包\n"
    + "· 身边其他人说的话\n"
    + "· 录屏里会议、视频的转写内容\n\n"
    + "⚠ 这个开关和隐私模式不兼容：隐私模式开着的时候它不生效，这些照旧只在这台电脑上处理。\n\n"
    + "确定打开吗？",
  )) {
    (ev.target as HTMLInputElement).checked = false;
    return;
  }
  lmSet({ privateViaCloud: on });
}
function lmRefresh() { lmBusy.value = true; lmBusyNote.value = "刷新中…"; wsSend({ type: "get_local_model" }); wsSend({ type: "get_model_setup" }); }

const asrSetup = ref<import("../../shared/protocol").ModelSetupView["asr"]>({
  finalize: "local",
  cloudModel: "XingChenAGI/XingChenASR-V3.2",
  models: [
    { id: "XingChenAGI/XingChenASR-V3.2", name: "XingChenASR（免费）", note: "免费；听不清时少编字" },
    { id: "Qwen/Qwen3-ASR-1.7B", name: "Qwen3-ASR（按秒计费）", note: "听得清时最准最快" },
  ],
  effective: "local",
  why: "",
});
function setAsrMode(p: { finalize?: "local" | "cloud"; cloudModel?: string }) {
  wsSend({ type: "set_asr_mode", payload: p });
}

const lmHeadline = computed(() => {
  const m = localModel.value;
  if (!m.judgeOn) return "判断走云端";
  if (!m.installed) return "说好走本机，但没装";
  if (!m.running) return "说好走本机，但没跑";
  if (!m.modelReady) return "说好走本机，但模型没拉";
  return m.onGpu === false ? "在跑，但没上显卡" : "判断走本机";
});
const lmDotClass = computed(() => {
  const m = localModel.value;
  if (!m.judgeOn) return "lm-dot idle";
  if (!m.installed || !m.running || !m.modelReady) return "lm-dot bad";
  return m.onGpu === false ? "lm-dot warn" : "lm-dot ok";
});
const lmGpuText = computed(() => {
  const m = localModel.value;
  if (!m.running || !m.modelReady) return "—";
  return m.onGpu === null ? "不确定" : m.onGpu ? "显卡" : "CPU（慢十倍）";
});
const lmGpuClass = computed(() => (localModel.value.onGpu === false ? "no" : localModel.value.onGpu ? "ok" : ""));

const reactions = ref<ProactiveReactionView[] | null>(null);
const REACTION_LABEL: Record<ProactiveReactionView["outcome"], string> = { pending: "等你回", replied: "回了", annoyed: "嫌烦", ignored: "没回" };
const reactionStats = computed(() => {
  const m = new Map<string, { n: number; replied: number; annoyed: number }>();
  for (const r of reactions.value ?? []) {
    if (r.outcome === "pending") continue;
    const k = r.activity || "不知道";
    const s = m.get(k) ?? { n: 0, replied: 0, annoyed: 0 };
    s.n++; if (r.outcome === "replied") s.replied++; if (r.outcome === "annoyed") s.annoyed++;
    m.set(k, s);
  }
  return [...m.entries()].sort((a, b) => b[1].n - a[1].n);
});
const ownerGoals = ref<OwnerGoalView[] | null>(null);
const petGoals = ref<PetGoalView[]>([]);

const usageDays = ref<UsageDay[]>([]);
const usageTotal = ref<UsageDay | null>(null);
const usageByModule = ref<UsageModuleItem[]>([]);
const usageBudget = ref<UsageBudgetView | null>(null);
const usageGateStats = ref<UsageGateStats | null>(null);
const budgetSoftDraft = ref(1.5);
const budgetHardDraft = ref(3.0);
const priceIn = ref(0);
const priceOut = ref(0);
function rowCost(r: UsageDay): number {
  if (typeof r.cost_cny === "number" && Number.isFinite(r.cost_cny)) return r.cost_cny;
  return (r.prompt_tokens / 1e6) * priceIn.value + (r.completion_tokens / 1e6) * priceOut.value;
}
function cachePct(prompt: number, cached?: number): string {
  if (!prompt || !cached) return "—";
  return `${Math.round((cached / prompt) * 100)}%`;
}
const CALLER_LABELS: Record<string, string> = {
  user_chat: "用户对话",
  proactive_chat: "主动开口",
  event_offers: "微信/随身听新待办",
  event_todos: "事件待办抽取",
  reply_suggest: "微信回复建议",
  people_guess: "人物角色猜测",
  idle_thought: "独处念头",
  idle_thought_env: "环境小念头",
  pet_life: "虚拟生活日记",
  routines: "习惯规律分析",
  arrival: "出门去向判断",
  bg_fast_judge: "后台免费判断(4B)",
  "gate:event_offers": "门卫初筛·微信",
  "gate:event_todos": "门卫初筛·事件",
  cloud_judge: "云端辅助裁判",
  fast_judge: "快速判断",
  extract: "信息抽取",
  social_todo: "社交与待办",
};
function callerLabel(c: string): string {
  return CALLER_LABELS[c] || c;
}
const BUDGET_MODULE_ITEMS: { key: BudgetModuleKey; label: string; desc: string }[] = [
  { key: "todo_extract", label: "微信 / 随身听待办抽取", desc: "实时待办、消账与帮办" },
  { key: "event_timeline", label: "事件线与要点整理", desc: "后台事件待办、事件卡、摘要" },
  { key: "ambient_life", label: "独处念头 / 主动闲聊", desc: "待机自言自语、虚拟生活" },
  { key: "people_and_reply", label: "人物猜测 / 回复建议 / 梗库", desc: "关系角色推断、话术建议" },
  { key: "vision_ambient", label: "常驻视觉巡检", desc: "摄像头无感巡检与屏视分析" },
];
const BUDGET_POLICY_OPTIONS: { value: BudgetModulePolicy; label: string }[] = [
  { value: "always", label: "永不停" },
  { value: "hard", label: "硬上限停" },
  { value: "soft", label: "软上限停" },
];
function budgetModulePolicyOf(key: BudgetModuleKey): BudgetModulePolicy {
  const m = usageBudget.value?.modules;
  if (m && m[key]) return m[key];
  return key === "todo_extract" ? "always" : key === "event_timeline" || key === "vision_ambient" ? "hard" : "soft";
}
function saveBudgetGuard(patch?: Partial<{ enabled: boolean; softCapCny: number; hardCapCny: number; modules: Partial<BudgetModulePolicies> }>) {
  wsSend({
    type: "set_budget_guard",
    payload: patch ?? {
      enabled: usageBudget.value?.enabled ?? false,
      softCapCny: Number(budgetSoftDraft.value) || 4.0,
      hardCapCny: Number(budgetHardDraft.value) || 10.0,
    },
  });
}
function saveBudgetModulePolicy(key: BudgetModuleKey, policy: BudgetModulePolicy) {
  saveBudgetGuard({ modules: { [key]: policy } });
}
function yuan(n: number): string { return "¥" + n.toFixed(n < 1 ? 4 : 2); }
function ktok(n: number): string { return n.toLocaleString(); }

const ACTION_MODES: { v: ActionPolicyMode; label: string; sec: number }[] = [
  { v: "calm", label: "克制", sec: 60 },
  { v: "normal", label: "正常", sec: 30 },
  { v: "active", label: "活跃", sec: 12 },
  { v: "custom", label: "自定义", sec: 30 },
];
const actionMode = computed(() => avatarSettings.actionPolicy?.mode ?? "normal");
const actionCooldownSec = computed(() => avatarSettings.actionPolicy?.cooldownSec ?? 30);
const proactiveSpeech = computed(() => avatarSettings.proactiveSpeech ?? { enabled: true, intervalMin: 20, maxMisses: 2 });
const proactiveEnabled = computed(() => proactiveSpeech.value.enabled !== false);
const proactiveIntervalMin = computed(() => proactiveSpeech.value.intervalMin ?? 20);
const proactiveMaxMisses = computed(() => proactiveSpeech.value.maxMisses ?? 2);
const innerThought = computed(() => avatarSettings.innerThought ?? { enabled: true, intervalMin: 90, maxPerIdle: 3 });
const innerThoughtEnabled = computed(() => innerThought.value.enabled !== false);
const innerThoughtIntervalMin = computed(() => innerThought.value.intervalMin ?? 90);
const innerThoughtMaxPerIdle = computed(() => innerThought.value.maxPerIdle ?? 3);
const nudgesEnabled = computed(() => avatarSettings.nudges?.enabled !== false);
const metaState = ref<Extract<ServerToClient, { type: "meta_state" }>["payload"] | null>(null);
function patchMeta(patch: Partial<NonNullable<typeof metaState.value>["settings"]>) {
  wsSend({ type: "set_meta_settings", payload: patch });
}
function restoreMeta(target: "all" | "light" | "position" = "all") {
  wsSend({ type: "meta_restore", payload: { target } });
}
const nudgesBreakMin = computed(() => avatarSettings.nudges?.breakMin ?? 60);
function setActionMode(mode: ActionPolicyMode) {
  const preset = ACTION_MODES.find((m) => m.v === mode);
  pushActionPolicy({ mode, cooldownSec: mode === "custom" ? actionCooldownSec.value : (preset?.sec ?? 30) });
}
function setActionCooldown(v: number) {
  pushActionPolicy({ mode: "custom", cooldownSec: Math.max(0, Math.min(600, Math.round(Number.isFinite(v) ? v : 30))) });
}
function setProactiveEnabled(on: boolean) {
  pushProactiveSpeech({ enabled: on });
}
function setProactiveInterval(v: number) {
  pushProactiveSpeech({ intervalMin: Math.max(1, Math.min(180, Math.round(Number.isFinite(v) ? v : 20))) });
}
function setProactiveMaxMisses(v: number) {
  pushProactiveSpeech({ maxMisses: Math.max(1, Math.min(20, Math.round(Number.isFinite(v) ? v : 2))) });
}
function setInnerThoughtEnabled(on: boolean) {
  pushInnerThought({ enabled: on });
}
function setInnerThoughtInterval(v: number) {
  pushInnerThought({ intervalMin: Math.max(10, Math.min(240, Math.round(Number.isFinite(v) ? v : 90))) });
}
function setInnerThoughtMaxPerIdle(v: number) {
  pushInnerThought({ maxPerIdle: Math.max(1, Math.min(20, Math.round(Number.isFinite(v) ? v : 3))) });
}

function refreshUsage() {
  wsSend({ type: "get_usage" });
}

function refresh() {
  wsSend({ type: "get_usage" });
  wsSend({ type: "get_tool_runs" });
  wsSend({ type: "get_local_model" });
  wsSend({ type: "get_model_setup" });
  wsSend({ type: "get_model_routing" });
  wsSend({ type: "get_lore" });
  wsSend({ type: "get_proactive_reactions" });
  wsSend({ type: "get_owner_goals" });
  wsSend({ type: "get_meta_state" });
}

function handleMessage(msg: ServerToClient) {
  if (msg.type === "meta_state") {
    metaState.value = msg.payload;
  } else if (msg.type === "local_model") {
    localModel.value = msg.payload;
    lmBusy.value = false;
    lmBusyNote.value = "";
  } else if (msg.type === "model_setup") {
    asrSetup.value = msg.payload.asr;
  } else if (msg.type === "model_routing" || msg.type === "model_provider_test_result") {
    modelRoutingCard.value?.handleMessage(msg);
  } else if (msg.type === "tool_runs") {
    toolRuns.value = msg.payload.runs;
  } else if (msg.type === "proactive_reactions") {
    reactions.value = msg.payload.items;
  } else if (msg.type === "owner_goals") {
    ownerGoals.value = msg.payload.items;
    petGoals.value = msg.payload.pet ?? [];
  } else if (msg.type === "lore") {
    loreNotes.value = msg.payload.notes;
    loreAutonomy.value = msg.payload.autonomy;
    loreQuota.value = msg.payload.quota;
  } else if (msg.type === "usage_stats") {
    usageDays.value = msg.payload.days;
    usageTotal.value = msg.payload.total;
    priceIn.value = msg.payload.priceInPerM;
    priceOut.value = msg.payload.priceOutPerM;
    usageByModule.value = msg.payload.byModule ?? [];
    usageBudget.value = msg.payload.budget ?? null;
    usageGateStats.value = msg.payload.gateStats ?? null;
    if (msg.payload.budget) {
      budgetSoftDraft.value = msg.payload.budget.softCapCny;
      budgetHardDraft.value = msg.payload.budget.hardCapCny;
    }
  }
}

defineExpose({ handleMessage, refresh, setSubTab });
</script>

<template>
      <div class="at-page settings-page" v-show="props.active">
        <header class="at-page-head">
          <div class="at-page-title-group">
            
            <h2 class="at-page-title">
              <span class="at-ic-badge accent"><UiIcon name="settings" :size="16" /></span>
              模型与系统设置
            </h2>
            <p class="at-page-sub">配置模型、扩展模块、互动节奏与费用统计（邮箱、日历、Rana 与 MCP 请见「连接 → 邮箱与扩展」）</p>
          </div>
          <nav class="at-seg" role="tablist">
            <button type="button" class="at-seg-btn" :class="{ on: settingsSubTab === 'models' }" @click="settingsSubTab = 'models'"><UiIcon name="cpu" :size="13" /> 模型与基础</button>
            <button type="button" class="at-seg-btn" :class="{ on: settingsSubTab === 'modules' }" @click="settingsSubTab = 'modules'"><UiIcon name="layers" :size="13" /> 模块与模型</button>
            <button type="button" class="at-seg-btn" :class="{ on: settingsSubTab === 'rhythm' }" @click="settingsSubTab = 'rhythm'"><UiIcon name="sliders" :size="13" /> 节奏与偏好</button>
            <button type="button" class="at-seg-btn" :class="{ on: settingsSubTab === 'ledger' }" @click="settingsSubTab = 'ledger'"><UiIcon name="wallet" :size="13" /> 用量与账本</button>
            <a class="at-seg-btn" :href="`${AVATAR_BASE}/__backup_core_zip`" download title="一键打包导出记忆库、待办、人物、课表、形象与学成动作库（不含大体积录音与本地大模型）"><UiIcon name="archive" :size="13" /> 一键备份 (.zip)</a>
          </nav>
        </header>

        <div v-show="settingsSubTab === 'models'" class="stg-tab-stack">
          <ModelRoutingCard ref="modelRoutingCard" :connected="connected" @send="wsSend($event)" />

          <div class="at-grid-2">
            <section class="at-card">
              <div class="at-card-head">
                <h3 class="at-card-title"><UiIcon name="cpu" :size="15" /> 本机小模型与转写</h3>
                <span class="at-pill" :class="lmDotClass">{{ lmHeadline }}</span>
              </div>
              <p class="at-card-desc">
                判断走本机小模型不花钱且更快；本机未运行时自动回退云端。
              </p>

              <div class="toggle-panel">
                <div class="toggle-row">
                  <label class="toggle-switch">
                    <input type="checkbox" :checked="localModel.judgeOn" :disabled="lmBusy" @change="lmSet({ judgeOn: !localModel.judgeOn })" />
                    <span class="toggle-slider"></span>
                  </label>
                  <span class="toggle-label">判断走本机小模型</span>
                  <span class="toggle-hint">{{ localModel.judgeOn ? '本机优先，兜底云端' : '全部走云端' }}</span>
                </div>
                <div class="toggle-row">
                  <label class="toggle-switch">
                    <input type="checkbox" :checked="localModel.privateViaCloud" :disabled="lmBusy" @change="togglePrivateViaCloud($event)" />
                    <span class="toggle-slider"></span>
                  </label>
                  <span class="toggle-label">隐私判断与看图也走云端</span>
                  <span class="toggle-hint">{{ localModel.privacyBlocksCloud
                    ? '隐私模式开启中，强制仅本机'
                    : localModel.privateViaCloud
                      ? '开着（屏幕/图片/录屏整理走云端）'
                      : '关着（仅在本机处理）' }}</span>
                </div>
                <div class="toggle-row">
                  <label class="toggle-switch">
                    <input type="checkbox" :checked="asrSetup.finalize === 'cloud'" @change="setAsrMode({ finalize: asrSetup.finalize === 'cloud' ? 'local' : 'cloud' })" />
                    <span class="toggle-slider"></span>
                  </label>
                  <span class="toggle-label">语音识别与随身听走云端</span>
                  <select v-if="asrSetup.finalize === 'cloud'" class="copy-sel" :value="asrSetup.cloudModel" @change="setAsrMode({ cloudModel: ($event.target as HTMLSelectElement).value })">
                    <option v-for="m in asrSetup.models" :key="m.id" :value="m.id">{{ m.name }}</option>
                  </select>
                  <span class="toggle-hint">{{ asrSetup.effective === 'cloud'
                    ? '云端优先（隐私模式切回本机，声纹永不出本机）'
                    : asrSetup.finalize === 'cloud' && asrSetup.why
                      ? `${asrSetup.why}（自动回退本机 SenseVoice）`
                      : '本机 SenseVoice 离线转写' }}</span>
                </div>
              </div>

              <div class="lm-grid" style="margin-top:12px">
                <div class="lm-cell"><span class="lm-k">ollama</span><span class="lm-v" :class="localModel.installed ? 'ok' : 'no'">{{ localModel.installed ? '已安装' : '没装' }}</span></div>
                <div class="lm-cell"><span class="lm-k">服务</span><span class="lm-v" :class="localModel.running ? 'ok' : 'no'">{{ localModel.running ? '在跑' : '没跑' }}</span></div>
                <div class="lm-cell"><span class="lm-k">模型</span><span class="lm-v" :class="localModel.modelReady ? 'ok' : 'no'">{{ localModel.modelReady ? localModel.model : '没拉' }}</span></div>
                <div class="lm-cell"><span class="lm-k">跑在</span><span class="lm-v" :class="lmGpuClass">{{ lmGpuText }}</span></div>
              </div>
              <p class="lm-note" :class="{ warn: localModel.onGpu === false }">{{ localModel.note || '还没查过' }}</p>

              <div class="stg-inline-foot">
                <label class="toggle-switch">
                  <input type="checkbox" :checked="localModel.autostart" :disabled="lmBusy || !localModel.installed" @change="lmSet({ autostart: !localModel.autostart })" />
                  <span class="toggle-slider"></span>
                </label>
                <span class="toggle-label" style="margin-right:auto">开机自启</span>
                <button class="wx-btn sm" :disabled="lmBusy || !localModel.installed || localModel.running" @click="lmSet({ action: 'start' })">启动</button>
                <button class="wx-btn sm" :disabled="lmBusy || !localModel.running" @click="lmSet({ action: 'stop' })">关闭</button>
                <button class="wx-btn sm" :disabled="lmBusy" @click="lmRefresh()">刷新</button>
              </div>
              <p v-if="lmBusy" class="hint" style="margin:6px 0 0">{{ lmBusyNote }}</p>
              <p class="hint" style="margin:6px 0 0" v-if="!localModel.installed">
                还没装 ollama；装好后点「刷新」，模型用 <code>ollama pull {{ localModel.model }}</code> 拉取。
              </p>
            </section>

            <section class="at-card">
              <div class="at-card-head">
                <h3 class="at-card-title"><UiIcon name="globe" :size="15" /> 时区设置</h3>
                <span class="at-pill">{{ timezoneState ? timezoneState.effectiveLabel : "读取中…" }}</span>
              </div>
              <p class="at-card-desc">
                默认按本机与接入设备自动判别（仅手机+电脑时以手机优先）；手动锁定后不受设备投票影响。
              </p>
              <div v-if="timezoneState" class="tz-box">
                <div class="tz-mode-row">
                  <button class="wx-btn sm" :class="{ primary: timezoneState.mode === 'auto' }" @click="emit('setTimezoneMode', 'auto')">
                    <UiIcon name="compass" :size="12" /> 自动判断
                  </button>
                  <button class="wx-btn sm" :class="{ primary: timezoneState.mode === 'manual' }" @click="emit('setTimezoneMode', 'manual', tzManualDraft)">
                    <UiIcon name="lock" :size="12" /> 手动锁定
                  </button>
                </div>
                <div class="tz-pick-row">
                  <select v-model="tzManualDraft" class="wx-text-in" aria-label="选择时区">
                    <option v-for="opt in tzOptions" :key="opt.id" :value="opt.id">{{ opt.label }}</option>
                  </select>
                  <button class="wx-btn sm primary" @click="emit('setTimezoneMode', 'manual', tzManualDraft)">
                    {{ timezoneState.mode === "manual" && timezoneState.manualTz === tzManualDraft ? "已锁定" : "锁定此时区" }}
                  </button>
                </div>
                <p class="hint" style="margin:8px 0 6px">当前依据：<b>{{ timezoneState.reason }}</b></p>
                <div v-if="timezoneState.devices.length" class="tz-dev-chips">
                  <span v-for="d in timezoneState.devices" :key="d.id" class="tz-dev-chip" :class="{ off: !d.online }">
                    <UiIcon :name="d.kind === 'pc' ? 'monitor' : d.kind === 'phone' ? 'smartphone' : 'watch'" :size="12" />
                    {{ d.name }}：<b>{{ d.tz }}</b>
                    <small v-if="!d.online">（离线）</small>
                  </span>
                </div>
              </div>
            </section>
          </div>
        </div>

        <div v-show="settingsSubTab === 'rhythm'" class="stg-tab-stack">
          <AirGesturePanel section="boot" @replay-boot="(s, g) => emit('replayBoot', s, g)" />
          <div class="at-grid-2">

            <section class="at-card stg-group-card">
              <div class="stg-block">
                <div class="at-card-head" style="margin-bottom:8px">
                  <h3 class="at-card-title"><UiIcon name="sliders" :size="15" /> 动作频率</h3>
                  <span class="at-pill">冷却 {{ actionCooldownSec }}s</span>
                </div>
                <p class="at-card-desc" style="margin-bottom:10px">控制大脑主动挑动作的最短间隔；克制更安静，活跃更常配动作。</p>
                <div class="policy-panel">
                  <button v-for="m in ACTION_MODES" :key="m.v" class="policy-btn" :class="{ on: actionMode === m.v }" @click="setActionMode(m.v)">
                    {{ m.label }}<small>{{ m.v === 'custom' ? actionCooldownSec : m.sec }}s</small>
                  </button>
                  <label class="policy-custom">
                    自定义
                    <input type="number" min="0" max="600" step="1" :value="actionCooldownSec" @change="setActionCooldown(+($event.target as HTMLInputElement).value)" />
                    秒
                  </label>
                </div>
              </div>

              <div class="stg-block">
                <div class="at-card-head" style="margin-bottom:8px">
                  <h3 class="at-card-title"><UiIcon name="message-circle" :size="15" /> 主动发言</h3>
                  <span class="at-pill">{{ proactiveEnabled ? `每 ${proactiveIntervalMin} 分钟` : '已关闭' }}</span>
                </div>
                <p class="at-card-desc" style="margin-bottom:10px">空闲时是否主动开口搭话，及没人回应时最多尝试几次。</p>
                <div class="proactive-panel">
                  <label class="proactive-switch" :class="{ on: proactiveEnabled }">
                    <input type="checkbox" :checked="proactiveEnabled" @change="setProactiveEnabled(($event.target as HTMLInputElement).checked)" />
                    <span class="switch-track"><span></span></span>
                    <b>{{ proactiveEnabled ? '主动发言开' : '主动发言关' }}</b>
                  </label>
                  <label class="proactive-field">
                    <span>最短间隔</span>
                    <input type="number" min="1" max="180" step="1" :value="proactiveIntervalMin" @change="setProactiveInterval(+($event.target as HTMLInputElement).value)" />
                    <em>分钟</em>
                  </label>
                  <label class="proactive-field">
                    <span>未回复停止</span>
                    <input type="number" min="1" max="20" step="1" :value="proactiveMaxMisses" @change="setProactiveMaxMisses(+($event.target as HTMLInputElement).value)" />
                    <em>次</em>
                  </label>
                </div>
              </div>
            </section>

            <section class="at-card stg-group-card">
              <div class="stg-block">
                <div class="at-card-head" style="margin-bottom:8px">
                  <h3 class="at-card-title"><UiIcon name="cloud" :size="15" /> 无声念头</h3>
                  <span class="at-pill">{{ innerThoughtEnabled ? `每 ${innerThoughtIntervalMin} 分钟` : '已关闭' }}</span>
                </div>
                <p class="at-card-desc" style="margin-bottom:10px">闲着时飘出的无声小念头，不出声、收录进聊天「念头」分栏。</p>
                <div class="proactive-panel">
                  <label class="proactive-switch" :class="{ on: innerThoughtEnabled }">
                    <input type="checkbox" :checked="innerThoughtEnabled" @change="setInnerThoughtEnabled(($event.target as HTMLInputElement).checked)" />
                    <span class="switch-track"><span></span></span>
                    <b>{{ innerThoughtEnabled ? '念头开' : '念头关' }}</b>
                  </label>
                  <label class="proactive-field">
                    <span>最短间隔</span>
                    <input type="number" min="10" max="240" step="5" :value="innerThoughtIntervalMin" @change="setInnerThoughtInterval(+($event.target as HTMLInputElement).value)" />
                    <em>分钟</em>
                  </label>
                  <label class="proactive-field">
                    <span>独处上限</span>
                    <input type="number" min="1" max="20" step="1" :value="innerThoughtMaxPerIdle" @change="setInnerThoughtMaxPerIdle(+($event.target as HTMLInputElement).value)" />
                    <em>条</em>
                  </label>
                </div>
              </div>

              <div class="stg-block">
                <div class="at-card-head" style="margin-bottom:8px">
                  <h3 class="at-card-title"><UiIcon name="bell" :size="15" /> 无声提醒</h3>
                  <span class="at-pill">{{ nudgesEnabled ? '已开启' : '只留待办' }}</span>
                </div>
                <p class="at-card-desc" style="margin-bottom:10px">专注时也只飘小气泡不打断：待办临近、久坐、饭点、熬夜提醒。</p>
                <div class="proactive-panel">
                  <label class="proactive-switch" :class="{ on: nudgesEnabled }">
                    <input type="checkbox" :checked="nudgesEnabled" @change="pushNudges({ enabled: ($event.target as HTMLInputElement).checked })" />
                    <span class="switch-track"><span></span></span>
                    <b>{{ nudgesEnabled ? '提醒开' : '只留待办' }}</b>
                  </label>
                  <label class="proactive-field">
                    <span>连坐电脑前</span>
                    <input type="number" min="15" max="240" step="5" :value="nudgesBreakMin" @change="pushNudges({ breakMin: Math.max(15, Math.min(240, Math.round(+($event.target as HTMLInputElement).value || 60))) })" />
                    <em>分钟歇一下</em>
                  </label>
                </div>
              </div>
            </section>
          </div>

          <section class="at-card">
            <div class="at-card-head">
              <h3 class="at-card-title"><UiIcon name="sparkles" :size="15" /> 自由互动模式</h3>
              <div class="wx-head-actions">
                <span class="at-pill">
                  {{ metaState?.settings.enabled ? `开启 · 今日 ${metaState.todayCount}/${metaState.settings.dailyCap}` : '默认关闭' }}
                </span>
                <button v-if="metaState?.canRestoreLight || metaState?.canRestorePosition" class="wx-btn sm" @click="restoreMeta('all')">
                  <UiIcon name="rotate-ccw" :size="12" /> 一键恢复灯光 / 原位
                </button>
              </div>
            </div>
            <p class="at-card-desc">
              空闲时允许桌宠做些轻互动（屏幕边缘走动、偶尔俏皮回复、柔和微调已开灯光），随时可一键恢复。
            </p>
            <div class="proactive-panel" v-if="metaState">
              <label class="proactive-switch" :class="{ on: metaState.settings.enabled }">
                <input type="checkbox" :checked="metaState.settings.enabled" @change="patchMeta({ enabled: ($event.target as HTMLInputElement).checked })" />
                <span class="switch-track"><span></span></span>
                <b>{{ metaState.settings.enabled ? '自由互动：开' : '自由互动：关' }}</b>
              </label>
              <label class="proactive-field">
                <span>节奏档位</span>
                <select :value="metaState.settings.intensity" @change="patchMeta({ intensity: ($event.target as HTMLSelectElement).value as 'gentle' | 'standard' | 'lively' })">
                  <option value="gentle">克制（90分钟 / 每日3次）</option>
                  <option value="standard">标准（45分钟 / 每日6次）</option>
                  <option value="lively">活泼（25分钟 / 每日10次）</option>
                </select>
              </label>
              <label class="proactive-field">
                <input type="checkbox" :checked="metaState.settings.allowEdgeMove" @change="patchMeta({ allowEdgeMove: ($event.target as HTMLInputElement).checked })" />
                <span>允许屏幕边缘挪动</span>
              </label>
              <label class="proactive-field">
                <input type="checkbox" :checked="metaState.settings.allowAmbientLight" @change="patchMeta({ allowAmbientLight: ($event.target as HTMLInputElement).checked })" />
                <span>柔和微调氛围灯（不关灯/不断电）</span>
              </label>
              <label class="proactive-field">
                <input type="checkbox" :checked="metaState.settings.allowBoundedRefusal" @change="patchMeta({ allowBoundedRefusal: ($event.target as HTMLInputElement).checked })" />
                <span>最多 2 次小脾气拒绝（第3次必照办）</span>
              </label>
            </div>
            <ul v-if="metaState?.recent.length" class="list" style="margin-top:10px">
              <li v-for="r in metaState.recent.slice(0, 6)" :key="r.id">
                <small class="at-mono">{{ new Date(r.at).toLocaleTimeString('zh-CN', { hour12: false }) }}</small>
                · <b>{{ r.summary }}</b>
                <small v-if="r.restoredAt">（已还原）</small>
              </li>
            </ul>
          </section>

          <details class="at-card stg-fold">
            <summary>
              <span><UiIcon name="compass" :size="14" /> 目标感知与主动开口观测</span>
              <small>你正在忙 {{ ownerGoals?.length ?? 0 }} 项 · 它惦记 {{ petGoals.length }} 项 · 反应 {{ reactions?.length ?? 0 }} 条</small>
            </summary>
            <div class="stg-fold-body">
              <div class="at-grid-2">
                <div>
                  <div class="at-card-head" style="margin-bottom:8px">
                    <h4 class="ppl-sec-title" style="margin:0"><UiIcon name="compass" :size="14" /> 它觉得你在朝什么使劲</h4>
                    <button class="wx-btn sm" @click="wsSend({ type: 'get_owner_goals' })">刷新</button>
                  </div>
                  <ul v-if="ownerGoals && ownerGoals.length" class="sr-notes">
                    <li v-for="g in ownerGoals" :key="g.id">
                      <span class="sr-tag">{{ g.source }}</span>
                      <strong>{{ g.statement }}</strong>
                      <span class="hint"> · 把握 {{ Math.round(g.confidence * 100) }}%<template v-if="g.dueAt"> · 截止 {{ appDateTime(g.dueAt) }}</template></span>
                      <button v-if="g.source !== '待办'" class="wx-btn sm" @click="wsSend({ type: 'dismiss_owner_goal', payload: { id: g.id } })">划掉</button>
                      <div class="hint">凭什么：{{ g.evidence }}</div>
                    </li>
                  </ul>
                  <p v-else class="at-empty" style="padding:12px 0">还没有识别到持续推进目标。</p>
                </div>

                <div>
                  <div class="at-card-head" style="margin-bottom:8px">
                    <h4 class="ppl-sec-title" style="margin:0"><UiIcon name="heart" :size="14" /> 它自己惦记着的事</h4>
                    <button class="wx-btn sm" @click="wsSend({ type: 'get_owner_goals' })">刷新</button>
                  </div>
                  <ul v-if="petGoals.length" class="sr-notes">
                    <li v-for="g in petGoals" :key="g.id">
                      <span class="sr-tag">{{ g.source === "答应他的" ? "答应你的" : "它好奇的" }}</span>
                      <strong>{{ g.statement }}</strong>
                      <span class="hint"> · {{ appDateTime(g.at) }}</span>
                      <button v-if="g.source === '答应他的'" class="wx-btn sm primary" @click="wsSend({ type: 'close_pet_goal', payload: { id: g.id, how: 'done' } })">办了</button>
                      <button class="wx-btn sm" @click="wsSend({ type: 'close_pet_goal', payload: { id: g.id, how: 'dropped' } })">不用了</button>
                      <div class="hint">当时：{{ g.evidence }}</div>
                    </li>
                  </ul>
                  <p v-else class="at-empty" style="padding:12px 0">现在没有惦记中的事项。</p>
                </div>
              </div>

              <div class="stg-block" style="margin-top:14px;padding-top:14px;border-top:1px solid var(--border-subtle)">
                <div class="at-card-head" style="margin-bottom:8px">
                  <h4 class="ppl-sec-title" style="margin:0"><UiIcon name="message-circle" :size="14" /> 主动开口后你的反应</h4>
                  <button class="wx-btn sm" @click="wsSend({ type: 'get_proactive_reactions' })">刷新</button>
                </div>
                <table class="alias-table" v-if="reactionStats.length">
                  <thead><tr><th>当时你在</th><th>次数</th><th>回了</th><th>嫌烦</th></tr></thead>
                  <tbody>
                    <tr v-for="[k, s] in reactionStats" :key="k">
                      <td>{{ k }}</td><td>{{ s.n }}</td><td>{{ Math.round((100 * s.replied) / s.n) }}%</td><td>{{ s.annoyed }}</td>
                    </tr>
                  </tbody>
                </table>
                <ul v-if="reactions && reactions.length" class="sr-notes" style="margin-top:8px">
                  <li v-for="r in reactions.slice(0, 20)" :key="r.at">
                    <span class="hint">{{ appDateTime(r.at) }} · {{ r.activity || "未知活动" }} · 专注 {{ Math.round(r.focus * 100) }}%<template v-if="r.topic"> · {{ r.topic }}</template></span>
                    <span class="sr-tag" :class="{ warn: r.outcome === 'annoyed' }">{{ REACTION_LABEL[r.outcome] }}</span>
                    <div>它：{{ r.said }}</div>
                    <div v-if="r.reply" class="hint">你：{{ r.reply }}</div>
                  </li>
                </ul>
                <p v-else class="at-empty" style="padding:10px 0">还没有主动开口反应记录。</p>
              </div>
            </div>
          </details>
        </div>

        <!-- 子页 4：用量与账本 -->
        <div v-show="settingsSubTab === 'ledger'" class="stg-tab-stack">
          <section class="at-card">
            <div class="at-card-head">
              <h3 class="at-card-title"><UiIcon name="wallet" :size="15" /> Token 用量账本</h3>
              <div class="wx-head-actions">
                <span class="at-pill" v-if="usageTotal">累计 {{ usageTotal.calls }} 次 · {{ yuan(rowCost(usageTotal)) }}</span>
                <button class="wx-btn sm" @click="refreshUsage"><UiIcon name="refresh" :size="12" /> 刷新</button>
              </div>
            </div>
            <p class="at-card-desc">
              按实际模型与缓存命中率估算费用，可在「模型与基础」中切换推荐方案。
            </p>
            <div v-if="usageBudget" class="budget-guard-bar">
              <div class="bgb-top">
                <label class="bgb-toggle">
                  <input type="checkbox" :checked="usageBudget.enabled" @change="saveBudgetGuard({ enabled: !usageBudget.enabled })" />
                  <span>每日费用上限</span>
                </label>
                <span class="at-pill" :class="{ ok: !usageBudget.enabled || usageBudget.level === 'ok', warn: usageBudget.enabled && usageBudget.level === 'soft', err: usageBudget.enabled && usageBudget.level === 'hard' }">
                  今日 {{ yuan(usageBudget.todayCostCny) }} · {{ !usageBudget.enabled ? '已关闭（不拦截）' : usageBudget.level === 'ok' ? '正常' : usageBudget.level === 'soft' ? '已触软上限' : '已触硬上限' }}
                </span>
                <span v-if="usageGateStats && (usageGateStats.l0Skipped + usageGateStats.l1Skipped) > 0" class="at-pill">
                  门卫今日免烧 {{ usageGateStats.l0Skipped + usageGateStats.l1Skipped }} 次（规则 {{ usageGateStats.l0Skipped }} + 免费4B {{ usageGateStats.l1Skipped }}）
                </span>
              </div>
              <div class="bgb-controls">
                <label>软上限 ¥<input v-model.number="budgetSoftDraft" type="number" step="0.5" min="0.2" max="200" /></label>
                <label>硬上限 ¥<input v-model.number="budgetHardDraft" type="number" step="0.5" min="0.5" max="500" /></label>
                <button class="wx-btn sm" @click="saveBudgetGuard()">保存上限</button>
              </div>
              <div class="bgb-modules" :class="{ disabled: !usageBudget.enabled }">
                <div class="bgb-mod-head">
                  <span>分模块自定义策略</span>
                  <small>主对话与手动操作永远放行；开启护栏时按以下规则逐项控制</small>
                </div>
                <div v-for="item in BUDGET_MODULE_ITEMS" :key="item.key" class="bgb-mod-row">
                  <div class="bgb-mod-info">
                    <b>{{ item.label }}</b>
                    <span>{{ item.desc }}</span>
                  </div>
                  <div class="bgb-seg">
                    <button
                      v-for="opt in BUDGET_POLICY_OPTIONS"
                      :key="opt.value"
                      type="button"
                      class="bgb-seg-btn"
                      :class="{ on: budgetModulePolicyOf(item.key) === opt.value, exempt: opt.value === 'always' && budgetModulePolicyOf(item.key) === 'always' }"
                      @click="saveBudgetModulePolicy(item.key, opt.value)"
                    >{{ opt.label }}</button>
                  </div>
                </div>
              </div>
            </div>
            <div v-if="usageByModule.length" class="usage-mod-box">
              <div class="usage-mod-title">今日各功能花费明细</div>
              <div class="usage-table">
                <div class="usage-row usage-head usage-mod-row">
                  <span class="u-day">模块 / 模型</span>
                  <span class="u-num">调用</span>
                  <span class="u-num">输入</span>
                  <span class="u-num">缓存命中</span>
                  <span class="u-num">花费</span>
                </div>
                <div v-for="m in usageByModule" :key="`${m.slot}:${m.caller}:${m.model}`" class="usage-row usage-mod-row">
                  <span class="u-day">{{ callerLabel(m.caller) }} <code>{{ m.model.split('/').pop() }}</code></span>
                  <span class="u-num">{{ m.calls }}</span>
                  <span class="u-num">{{ ktok(m.prompt_tokens) }}</span>
                  <span class="u-num">{{ cachePct(m.prompt_tokens, m.cached_tokens) }}</span>
                  <span class="u-num u-cost">{{ m.cost_cny === 0 ? '¥0 免费' : yuan(m.cost_cny) }}</span>
                </div>
              </div>
            </div>
            <div class="usage-table">
              <div class="usage-row usage-head">
                <span class="u-day">日期</span>
                <span class="u-num">调用</span>
                <span class="u-num">输入(缓存率)</span>
                <span class="u-num">输出 token</span>
                <span class="u-num">精确花费</span>
              </div>
              <p v-if="usageDays.length === 0" class="at-empty">还没有调用记录，和它聊几句就会出现。</p>
              <div v-for="d in usageDays" :key="d.day" class="usage-row">
                <span class="u-day">{{ d.day }}</span>
                <span class="u-num">{{ d.calls }}</span>
                <span class="u-num">{{ ktok(d.prompt_tokens) }}<small v-if="d.cached_tokens" class="u-cache"> ({{ cachePct(d.prompt_tokens, d.cached_tokens) }})</small></span>
                <span class="u-num">{{ ktok(d.completion_tokens) }}</span>
                <span class="u-num u-cost">{{ yuan(rowCost(d)) }}</span>
              </div>
              <div v-if="usageTotal && usageDays.length" class="usage-row usage-total">
                <span class="u-day">{{ usageTotal.day }}</span>
                <span class="u-num">{{ usageTotal.calls }}</span>
                <span class="u-num">{{ ktok(usageTotal.prompt_tokens) }}</span>
                <span class="u-num">{{ ktok(usageTotal.completion_tokens) }}</span>
                <span class="u-num u-cost">{{ yuan(rowCost(usageTotal)) }}</span>
              </div>
            </div>
          </section>

          <div class="at-grid-2">
            <section class="at-card">
              <div class="at-card-head">
                <h3 class="at-card-title"><UiIcon name="file-text" :size="15" /> 执行记录</h3>
                <div class="wx-head-actions">
                  <span class="at-pill">{{ toolRuns.length }} 次</span>
                  <button class="wx-btn sm" @click="wsSend({ type: 'get_tool_runs' })">刷新</button>
                </div>
              </div>
              <p class="at-card-desc">
                每次动手执行都会记账；标「不对」会自动绕开并收回对应外部工具的免询问授权。
              </p>
              <p v-if="!toolRuns.length" class="at-empty">还没动过手，让它办件事就会有记录。</p>
              <div v-else class="run-list">
                <div v-for="r in toolRuns" :key="r.id" class="run-item" :class="{ bad: r.feedback === 'bad', good: r.feedback === 'good' }">
                  <span class="run-ok" :class="r.ok ? 'ok' : 'no'">{{ r.ok ? '✓' : '✗' }}</span>
                  <span class="run-tool">{{ r.tool }}</span>
                  <span class="run-arg" :title="r.arg">{{ r.arg || '—' }}</span>
                  <span class="run-sum" :title="r.summary">{{ r.summary || '—' }}</span>
                  <span class="run-at">{{ appMmDdHm(r.at) }}</span>
                  <span class="run-fb">
                    <button :class="{ on: r.feedback === 'good' }" title="干得对" @click="rateRun(r, 'good')"><UiIcon name="check" :size="13" /></button>
                    <button :class="{ on: r.feedback === 'bad' }" title="干得不对" @click="rateRun(r, 'bad')"><UiIcon name="x" :size="13" /></button>
                  </span>
                </div>
              </div>
            </section>

            <section class="at-card">
              <div class="at-card-head">
                <h3 class="at-card-title"><UiIcon name="book" :size="15" /> 操作经验与授权规则</h3>
                <div class="wx-head-actions">
                  <span class="at-pill">{{ loreNotes.length }} 条</span>
                  <button class="wx-btn sm" @click="wsSend({ type: 'get_lore' })">刷新</button>
                </div>
              </div>
              <p class="at-card-desc">
                办砸或绕路时总结出的工具使用经验，觉得学歪了可以直接删掉。
              </p>
              <p v-if="!loreNotes.length" class="at-empty" style="padding:12px 0">暂无操作经验记录。</p>
              <div v-else class="lore-list">
                <div v-for="n in loreNotes" :key="n.id" class="lore-item">
                  <span class="lore-cap" :title="n.capId">{{ n.capName }}</span>
                  <span class="lore-note">{{ n.note }}</span>
                  <span class="lore-hits" v-if="n.hits > 1" :title="`这个坑撞过 ${n.hits} 次`">×{{ n.hits }}</span>
                  <span class="lore-at">{{ appMmDd(n.at) }}</span>
                  <button class="wx-btn sm danger" title="这条学歪了，删掉" @click="deleteLore(n.id)">删</button>
                </div>
              </div>

              <template v-if="loreAutonomy.length">
                <div class="stg-block" style="margin-top:14px;padding-top:14px;border-top:1px solid var(--border-subtle)">
                  <div class="at-card-head" style="margin-bottom:8px">
                    <h4 class="ppl-sec-title" style="margin:0"><UiIcon name="shield" :size="14" /> 现在哪些还要问你</h4>
                    <span class="at-pill" v-if="loreQuota">今日 {{ loreQuota.used }}/{{ loreQuota.cap }}</span>
                  </div>
                  <p class="hint" v-if="loreQuota?.over" style="margin:0 0 8px;color:var(--status-warn)">
                    今日动手次数已达上限，以下能力暂时一律先询问。
                  </p>
                  <div class="lore-list">
                    <div v-for="a in loreAutonomy" :key="a.capId" class="lore-item">
                      <span class="lore-cap" :title="a.capId">{{ a.capName }}</span>
                      <span class="auto-badge" :class="a.verdict">
                        {{ a.verdict === 'run' ? '直接做' : a.verdict === 'offer' ? '问并顺带问授权' : '先问你' }}
                      </span>
                      <span class="lore-note">{{ a.why }}</span>
                      <span class="lore-hits" v-if="a.grantsLeft">剩 {{ a.grantsLeft }} 次</span>
                      <span class="lore-at">成 {{ a.ok }} / 砸 {{ a.fail }}{{ a.bad ? ` / 不对 ${a.bad}` : '' }}</span>
                    </div>
                  </div>
                </div>
              </template>
            </section>
          </div>
        </div>

        <!-- 子页 5：模块与本地模型中心（两层用户视角） -->
        <ModulesCenterPanel
          v-if="settingsSubTab === 'modules'"
          :active="active && settingsSubTab === 'modules'"
          @navigate="emit('navigate', $event)"
          @modules-changed="emit('modulesChanged', $event)"
          @open-onboarding="emit('openOnboarding')"
        />
      </div>
</template>
