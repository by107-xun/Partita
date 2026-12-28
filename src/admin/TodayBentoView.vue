<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { AVATAR_PORT, BRAIN_PORT, type MemoryEpisode, type MemoryFact, type TodoView, type UsageDay, type WatchView } from "../../shared/protocol";
import { bentoWidgets, moveBentoWidget, resetBento, saveBento, type BentoWidgetId } from "./theme";
import { appMdHm } from "../utils/time";
import UiIcon from "../components/UiIcon.vue";

interface SmartHomeBriefDevice {
  deviceKey: string;
  alias: string;
  domains: string[];
  live?: {
    online: boolean;
    powerState?: string;
    brightnessPct?: number;
    decodedReadings?: Array<{ label: string; active: boolean; powerW?: number; protocol?: string }>;
  };
}

const props = defineProps<{
  active: boolean;
  connected: boolean;
  statusText: string;
  privacyOn: boolean;
  activePersonaName: string;
  todoOpen: TodoView[];
  watches: WatchView[];
  inboxCount: number;
  inboxBreakdown: { todos: number; habits: number; people: number; events: number };
  facts: MemoryFact[];
  episodes: MemoryEpisode[];
  usageDays: UsageDay[];
  todayCostCny: number;
}>();

const emit = defineEmits<{
  navigate: [targetView: string];
  openGuide: [];
  completeTodo: [id: number];
  addTodo: [what: string];
}>();

const GUIDE_DISMISS_KEY = "partita_today_guide_dismissed_v1";
const guideDismissed = ref<boolean>(localStorage.getItem(GUIDE_DISMISS_KEY) === "1");
function dismissGuideStrip() {
  guideDismissed.value = true;
  try { localStorage.setItem(GUIDE_DISMISS_KEY, "1"); } catch {  }
}

const editLayout = ref(false);
const quickTodoText = ref("");
const shDevices = ref<SmartHomeBriefDevice[]>([]);
const shLoading = ref(false);
const shActing = ref<string>("");
const lampBrightness = ref<number>(30);
const relStage = ref<{ stageName: string; daysKnown: number } | null>(null);

type LifeDomainKey =
  | "culturalFestivals"
  | "weatherCare"
  | "homeSafety"
  | "errandBundle"
  | "bodyRhythm"
  | "socialCare"
  | "lifeWishlist"
  | "scheduleConflicts"
  | "tripPrep"
  | "subscriptionGuard"
  | "goalPlans";

interface LifeCareCardView {
  id: string;
  domain: LifeDomainKey;
  delivery: "card" | "nudge";
  priority: number;
  badge: string;
  title: string;
  detail: string;
  action?: { kind: string; label: string; targetId?: string };
}

interface LifeWishView {
  id: string;
  kind: "food" | "media" | "place" | "buy";
  title: string;
  tags: string[];
}

interface LifeRecurringView {
  id: string;
  kind: "restock" | "return_window" | "renewal" | "routine_care";
  title: string;
  dueAtMs: number | null;
}

interface LifeAutonomyView {
  prefs: {
    enabled: boolean;
    domains: Record<LifeDomainKey, boolean>;
    dailyNudgeCap: number;
  };
  nudgedToday: number;
  cards: LifeCareCardView[];
  wishes: LifeWishView[];
  recurring: LifeRecurringView[];
  domainMeta: Record<LifeDomainKey, { label: string; desc: string }>;
}

const lifeView = ref<LifeAutonomyView | null>(null);
const lifePanelMode = ref<"cards" | "wishlist" | "prefs">("cards");
const lifeWishKind = ref<"food" | "media" | "place" | "restock" | "return_window">("food");
const lifeWishInput = ref("");
const lifeBusy = ref(false);

interface TodayCampaignBrief {
  id: string;
  kind: "course" | "project";
  title: string;
  openTodoCount: number;
  nearestDueLabel: string;
}
interface TodayRhythmBrief {
  privacyMasked: boolean;
  currentHour: number;
  currentBand: string;
  currentAdvice: string;
  sleepDebtHint: string;
}
interface TodayLeaveBrief {
  privacyMasked: boolean;
  hasAny: boolean;
  headline: string;
  items: Array<{ badge: string; text: string }>;
}

const topCampaigns = ref<TodayCampaignBrief[]>([]);
const rhythmBrief = ref<TodayRhythmBrief | null>(null);
const leaveBrief = ref<TodayLeaveBrief | null>(null);

function rhythmBandMeta(band?: string): { cls: string; label: string } {
  if (band === "peak") return { cls: "ok", label: "高精力时段" };
  if (band === "dip") return { cls: "warn", label: "精力低谷" };
  if (band === "late_night_guard") return { cls: "warn", label: "深夜保护" };
  return { cls: "accent", label: "平稳推进" };
}

const visibleWidgets = computed(() => bentoWidgets.filter((w) => editLayout.value || w.visible));

const primaryLamp = computed(() =>
  shDevices.value.find((d) => d.domains.includes("light")),
);

const powerStation = computed(() =>
  shDevices.value.find((d) => d.live?.decodedReadings && d.live.decodedReadings.length > 0),
);

const powerStationPorts = computed(() =>
  (powerStation.value?.live?.decodedReadings ?? []).map((r) => ({
    label: r.label,
    powerW: typeof r.powerW === "number" ? r.powerW : 0,
    protocol: typeof r.protocol === "string" ? r.protocol : "",
    active: r.active,
  })),
);

const powerStationTotalW = computed(() =>
  powerStationPorts.value.reduce((s, p) => s + p.powerW, 0),
);

const activeWatches = computed(() => props.watches.filter((w) => w.active));
const otherInboxCount = computed(() =>
  props.inboxBreakdown.habits + props.inboxBreakdown.people + props.inboxBreakdown.events,
);

const recentFacts = computed(() => props.facts.slice(0, 4));
const latestEpisode = computed(() => props.episodes[0] ?? null);
const todayUsage = computed(() => props.usageDays[0] ?? null);

let bentoLastFetchAt = 0;
let bentoFetchInFlight: Promise<void> | null = null;
const BENTO_LIVE_TTL_MS = 15_000;

async function fetchBentoLive(force = false) {
  if (!force && bentoLastFetchAt > 0 && Date.now() - bentoLastFetchAt < BENTO_LIVE_TTL_MS) return;
  if (bentoFetchInFlight) return bentoFetchInFlight;
  shLoading.value = true;
  bentoFetchInFlight = (async () => {
  try {
    const [shRes, soulRes, lifeRes, cmpRes, rhyRes, leaveRes] = await Promise.all([
      fetch(`http://127.0.0.1:${BRAIN_PORT}/api/smarthome/status`).then((r) => r.json()).catch(() => null),
      fetch(`http://127.0.0.1:${BRAIN_PORT}/api/pet/soul`).then((r) => r.json()).catch(() => null),
      fetch(`http://127.0.0.1:${AVATAR_PORT}/__life_autonomy`).then((r) => r.json()).catch(() => null),
      fetch(`http://127.0.0.1:${BRAIN_PORT}/api/campaigns`).then((r) => r.json()).catch(() => null),
      fetch(`http://127.0.0.1:${BRAIN_PORT}/api/energy-rhythm`).then((r) => r.json()).catch(() => null),
      fetch(`http://127.0.0.1:${BRAIN_PORT}/api/life/leave-home-check`).then((r) => r.json()).catch(() => null),
    ]);
    if (shRes?.ok && Array.isArray(shRes.adopted)) {
      shDevices.value = shRes.adopted;
      const lamp = shRes.adopted.find((d: SmartHomeBriefDevice) => d.domains.includes("light"));
      if (typeof lamp?.live?.brightnessPct === "number") lampBrightness.value = lamp.live.brightnessPct;
    }
    if (soulRes?.ok && soulRes.relationship) {
      relStage.value = {
        stageName: soulRes.relationship.stageName,
        daysKnown: soulRes.relationship.daysKnown,
      };
    }
    if (lifeRes?.ok) {
      lifeView.value = lifeRes as LifeAutonomyView;
    }
    if (cmpRes?.ok && Array.isArray(cmpRes.campaigns)) {
      topCampaigns.value = (cmpRes.campaigns as TodayCampaignBrief[]).slice(0, 3);
    }
    if (rhyRes?.ok && rhyRes.profile) {
      rhythmBrief.value = rhyRes.profile as TodayRhythmBrief;
    }
    if (leaveRes?.ok && leaveRes.checklist) {
      leaveBrief.value = leaveRes.checklist as TodayLeaveBrief;
    }
    bentoLastFetchAt = Date.now();
  } finally {
    shLoading.value = false;
    bentoFetchInFlight = null;
  }
  })();
  return bentoFetchInFlight;
}

async function lifeToggleMaster() {
  if (!lifeView.value || lifeBusy.value) return;
  lifeBusy.value = true;
  try {
    const res = await fetch(`http://127.0.0.1:${AVATAR_PORT}/__life_autonomy_prefs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !lifeView.value.prefs.enabled }),
    }).then((r) => r.json()).catch(() => null);
    if (res?.ok) lifeView.value = res;
  } finally {
    lifeBusy.value = false;
  }
}

async function lifeToggleDomain(key: LifeDomainKey) {
  if (!lifeView.value || lifeBusy.value) return;
  lifeBusy.value = true;
  try {
    const nextVal = !lifeView.value.prefs.domains[key];
    const res = await fetch(`http://127.0.0.1:${AVATAR_PORT}/__life_autonomy_prefs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ domains: { [key]: nextVal } }),
    }).then((r) => r.json()).catch(() => null);
    if (res?.ok) lifeView.value = res;
  } finally {
    lifeBusy.value = false;
  }
}

async function lifeDismissCard(card: LifeCareCardView) {
  lifeBusy.value = true;
  try {
    const res = await fetch(`http://127.0.0.1:${AVATAR_PORT}/__life_autonomy_action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op: "dismiss_card", id: card.id, domain: card.domain }),
    }).then((r) => r.json()).catch(() => null);
    if (res?.ok) lifeView.value = res;
  } finally {
    lifeBusy.value = false;
  }
}

async function lifeRunCardAction(card: LifeCareCardView) {
  const act = card.action;
  if (!act || act.kind === "none") {
    await lifeDismissCard(card);
    return;
  }
  lifeBusy.value = true;
  try {
    if (act.kind === "smarthome_off" && act.targetId) {
      await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/smarthome/act`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceKey: act.targetId, action: "turn_off" }),
      });
      await fetchBentoLive(true);
    } else if (act.kind === "complete_wish" && act.targetId) {
      const res = await fetch(`http://127.0.0.1:${AVATAR_PORT}/__life_autonomy_action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "wish_status", id: act.targetId, status: "done" }),
      }).then((r) => r.json()).catch(() => null);
      if (res?.ok) lifeView.value = res;
    } else if (act.kind === "complete_recurring" && act.targetId) {
      const res = await fetch(`http://127.0.0.1:${AVATAR_PORT}/__life_autonomy_action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "recurring_status", id: act.targetId, status: "done" }),
      }).then((r) => r.json()).catch(() => null);
      if (res?.ok) lifeView.value = res;
    } else if (act.kind === "complete_goal_step" && act.targetId && act.targetId.includes(":")) {
      const [planId, stepId] = act.targetId.split(":", 2);
      await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/life-goals/${encodeURIComponent(planId)}/steps/${encodeURIComponent(stepId)}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "done", reason: "控制台一键确认" }),
      });
      await fetchBentoLive(true);
    } else if (act.kind === "open_parcels") {
      emit("navigate", "phone:life:parcel");
    }
  } finally {
    lifeBusy.value = false;
  }
}

async function lifeSubmitQuickWish() {
  const title = lifeWishInput.value.trim();
  if (!title || lifeBusy.value) return;
  lifeBusy.value = true;
  try {
    const isRecurring = lifeWishKind.value === "restock" || lifeWishKind.value === "return_window";
    const body = isRecurring
      ? {
          op: "add_recurring",
          kind: lifeWishKind.value,
          title,
          placeHint: lifeWishKind.value === "restock" ? "超市" : "快递",
          dueDays: lifeWishKind.value === "return_window" ? 6 : undefined,
        }
      : { op: "add_wish", kind: lifeWishKind.value, title };
    const res = await fetch(`http://127.0.0.1:${AVATAR_PORT}/__life_autonomy_action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => r.json()).catch(() => null);
    if (res?.ok) {
      lifeView.value = res;
      lifeWishInput.value = "";
    }
  } finally {
    lifeBusy.value = false;
  }
}

async function lifeCompleteItem(op: "wish_status" | "recurring_status", id: string) {
  lifeBusy.value = true;
  try {
    const res = await fetch(`http://127.0.0.1:${AVATAR_PORT}/__life_autonomy_action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op, id, status: "done" }),
    }).then((r) => r.json()).catch(() => null);
    if (res?.ok) lifeView.value = res;
  } finally {
    lifeBusy.value = false;
  }
}

async function toggleDevicePower(dev: SmartHomeBriefDevice) {
  shActing.value = dev.deviceKey;
  try {
    const isOn = dev.live?.powerState === "on";
    await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/smarthome/act`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceKey: dev.deviceKey, action: isOn ? "turn_off" : "turn_on" }),
    });
    await fetchBentoLive();
  } finally {
    shActing.value = "";
  }
}

async function applyLampBrightness() {
  const lamp = primaryLamp.value;
  if (!lamp) return;
  shActing.value = lamp.deviceKey;
  try {
    await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/smarthome/act`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceKey: lamp.deviceKey,
        action: "turn_on",
        brightnessPct: lampBrightness.value,
      }),
    });
    await fetchBentoLive();
  } finally {
    shActing.value = "";
  }
}

function submitQuickTodo() {
  const t = quickTodoText.value.trim();
  if (!t) return;
  emit("addTodo", t);
  quickTodoText.value = "";
}

function toggleWidgetVisible(id: BentoWidgetId) {
  const w = bentoWidgets.find((x) => x.id === id);
  if (w) { w.visible = !w.visible; saveBento(); }
}

function toggleWidgetWide(id: BentoWidgetId) {
  const w = bentoWidgets.find((x) => x.id === id);
  if (w) { w.wide = !w.wide; saveBento(); }
}

function openRainWindow() {
  window.open("/rain.html", "_blank", "noopener");
}

watch(() => props.active, (on) => { if (on) void fetchBentoLive(); });
onMounted(() => { if (props.active) void fetchBentoLive(); });
</script>

<template>
  <section class="at-page bento-root">
    <header class="at-page-head">
      <div class="at-page-title-group">
        
        <h2 class="at-page-title">
          <span class="at-ic-badge accent"><UiIcon name="sparkles" :size="16" /></span>
          今日总览
        </h2>
        <p class="at-page-sub">按你的使用习惯自由拼装个人桌面：隐藏、排序、调整卡片宽窄都会自动记住。</p>
      </div>
      <div class="at-page-actions">
        <button class="wx-btn sm" type="button" :disabled="shLoading" @click="fetchBentoLive(true)">
          <UiIcon name="refresh" :size="13" /> 刷新状态
        </button>
        <button class="wx-btn sm" :class="{ active: editLayout }" type="button" @click="editLayout = !editLayout">
          <UiIcon :name="editLayout ? 'check' : 'edit'" :size="13" />
          {{ editLayout ? "完成布局" : "编辑布局" }}
        </button>
        <button v-if="editLayout" class="wx-btn sm" type="button" @click="resetBento">恢复默认</button>
      </div>
    </header>

    <div v-if="!guideDismissed" class="quick-guide-strip">
      <div class="qg-lead">
        <span class="qg-dot" aria-hidden="true"></span>
        <span>常用引导</span>
      </div>
      <div class="qg-chips">
        <button type="button" class="qg-chip" @click="emit('navigate', 'phone:hear:voices')">
          <UiIcon name="mic" :size="13" /> 认领随身听声纹
        </button>
        <button type="button" class="qg-chip" @click="emit('navigate', 'phone:life:places')">
          <UiIcon name="compass" :size="13" /> 确认宿舍 / 工位地点
        </button>
        <button type="button" class="qg-chip" @click="emit('navigate', 'sessions')">
          <UiIcon name="graduation" :size="13" /> 导入课表与日程
        </button>
        <button type="button" class="qg-chip" @click="emit('navigate', 'people:graph')">
          <UiIcon name="users" :size="13" /> 人物关系图
        </button>
        <button type="button" class="qg-chip" @click="emit('navigate', 'settings:modules')">
          <UiIcon name="layers" :size="13" /> 模块与本地模型
        </button>
        <button type="button" class="qg-chip accent" @click="emit('openGuide')">
          <UiIcon name="sparkles" :size="13" /> 全部功能导览
        </button>
      </div>
      <button type="button" class="qg-close" title="收起（随时可在右上角「功能导览」打开）" @click="dismissGuideStrip">收起</button>
    </div>

    <div v-if="rhythmBrief || leaveBrief || topCampaigns.length" class="at-grid-3 today-depth-strip">
      <section class="at-card today-depth-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="activity" :size="14" /> 此刻精力节律</h3>
          <span v-if="rhythmBrief && !rhythmBrief.privacyMasked" class="at-pill" :class="rhythmBandMeta(rhythmBrief.currentBand).cls">
            {{ rhythmBandMeta(rhythmBrief.currentBand).label }}
          </span>
        </div>
        <p v-if="!rhythmBrief || rhythmBrief.privacyMasked" class="card-note">隐私模式或暂未生成个人节律画像。</p>
        <template v-else>
          <p class="card-note">{{ rhythmBrief.currentAdvice }}</p>
          <span v-if="rhythmBrief.sleepDebtHint" class="at-pill warn" style="width:fit-content">{{ rhythmBrief.sleepDebtHint }}</span>
        </template>
        <div class="card-foot">
          <button class="bento-link" type="button" @click="emit('navigate', 'companion_depth')">陪伴风格与 24h 节律 →</button>
        </div>
      </section>

      <section class="at-card today-depth-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="compass" :size="14" /> 出门检查</h3>
          <span v-if="leaveBrief && !leaveBrief.privacyMasked" class="at-pill" :class="leaveBrief.hasAny ? 'accent' : 'ok'">
            {{ leaveBrief.hasAny ? `${leaveBrief.items.length} 项提醒` : "轻松出发" }}
          </span>
        </div>
        <p v-if="!leaveBrief || leaveBrief.privacyMasked" class="card-note">暂未读取行前清单。</p>
        <p v-else-if="!leaveBrief.hasAny" class="card-note">{{ leaveBrief.headline }}</p>
        <div v-else class="at-list">
          <div v-for="(it, idx) in leaveBrief.items.slice(0, 2)" :key="idx" class="at-row today-mini-row">
            <span class="at-pill accent">{{ it.badge }}</span>
            <span class="today-mini-text">{{ it.text }}</span>
          </div>
        </div>
        <div class="card-foot">
          <button class="bento-link" type="button" @click="emit('navigate', 'companion_depth')">查看完整行前清单 →</button>
        </div>
      </section>

      <section class="at-card today-depth-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="briefcase" :size="14" /> 焦点课题与课程</h3>
          <span class="at-pill">{{ topCampaigns.length }} 项</span>
        </div>
        <p v-if="!topCampaigns.length" class="card-note">暂无活跃课题或课程聚合。</p>
        <div v-else class="at-list">
          <div v-for="c in topCampaigns.slice(0, 2)" :key="c.id" class="at-row today-camp-row">
            <span class="today-camp-title">{{ c.title }}</span>
            <span class="at-pill" :class="c.openTodoCount > 0 ? 'warn' : ''">
              {{ c.nearestDueLabel || `待办 ${c.openTodoCount}` }}
            </span>
          </div>
        </div>
        <div class="card-foot">
          <button class="bento-link" type="button" @click="emit('navigate', 'campaigns')">查看全部课程与课题 →</button>
        </div>
      </section>
    </div>

    <div class="bento-grid">
      <article
        v-for="w in visibleWidgets"
        :key="w.id"
        class="bento-card"
        :class="{ wide: w.wide, hiddenCard: !w.visible }"
      >
        <div v-if="editLayout" class="bento-edit-bar">
          <span class="bento-edit-name">{{ w.label }}</span>
          <div class="bento-edit-btns">
            <button type="button" title="上移" @click="moveBentoWidget(w.id, -1)">↑</button>
            <button type="button" title="下移" @click="moveBentoWidget(w.id, 1)">↓</button>
            <button type="button" @click="toggleWidgetWide(w.id)">{{ w.wide ? "缩窄" : "加宽" }}</button>
            <button type="button" @click="toggleWidgetVisible(w.id)">{{ w.visible ? "隐藏" : "显示" }}</button>
          </div>
        </div>

        <!-- 1. 桌宠状态 -->
        <template v-if="w.id === 'pet'">
          <div class="card-top">
            <span class="card-kicker">桌宠状态</span>
            <span class="status-pill" :class="{ ok: connected, priv: privacyOn }">
              <UiIcon v-if="privacyOn" name="lock" :size="12" />
              {{ privacyOn ? "隐私模式" : (connected ? "● 在线运行" : "○ 未连大脑") }}
            </span>
          </div>
          <div class="pet-hero-name">Partita</div>
          <div class="pet-meta-row">
            <span class="meta-chip">人格：{{ activePersonaName || "默认" }}</span>
            <span v-if="relStage" class="meta-chip">{{ relStage.stageName }} · 第 {{ relStage.daysKnown }} 天</span>
          </div>
          <p class="card-note">{{ statusText }}</p>
          <div class="card-foot">
            <button class="bento-cta" type="button" @click="emit('navigate', 'chat')">去聊天</button>
            <button class="bento-link" type="button" @click="emit('navigate', 'persona')">人格与内心 →</button>
          </div>
        </template>

        <!-- 2. 智能家居速控 -->
        <template v-else-if="w.id === 'smarthome'">
          <div class="card-top">
            <span class="card-kicker">智能家居速控</span>
            <button class="bento-link" type="button" @click="emit('navigate', 'smarthome')">全部设备 →</button>
          </div>

          <div v-if="primaryLamp" class="sh-quick-box">
            <div class="sh-quick-head">
              <div>
                <strong>{{ primaryLamp.alias }}</strong>
                <span class="sh-sub">{{ primaryLamp.live?.powerState === "on" ? `已亮 · ${lampBrightness}%` : "已关灯" }}</span>
              </div>
              <button
                class="bento-cta small"
                :class="{ off: primaryLamp.live?.powerState !== 'on' }"
                type="button"
                :disabled="shActing === primaryLamp.deviceKey"
                @click="toggleDevicePower(primaryLamp)"
              >
                {{ primaryLamp.live?.powerState === "on" ? "关灯" : "开灯" }}
              </button>
            </div>
            <div class="dimmer-row">
              <span>亮度</span>
              <input
                type="range"
                min="1"
                max="100"
                v-model.number="lampBrightness"
                @change="applyLampBrightness"
              />
              <span class="mono">{{ lampBrightness }}%</span>
            </div>
          </div>

          <div v-if="powerStation" class="sh-ports-box">
            <div class="sh-ports-head">
              <span style="display:inline-flex;align-items:center;gap:5px"><UiIcon name="zap" :size="13" /> {{ powerStation.alias }}</span>
              <span class="mono">{{ powerStationTotalW.toFixed(1) }} W</span>
            </div>
            <div class="sh-ports-pills">
              <span
                v-for="p in powerStationPorts"
                :key="p.label"
                class="port-pill"
                :class="{ active: p.active }"
              >
                {{ p.label }} {{ p.powerW.toFixed(1) }}W<template v-if="p.protocol"> · {{ p.protocol }}</template>
              </span>
            </div>
          </div>

          <p v-if="!primaryLamp && !powerStation" class="card-note">
            暂未接入家居设备，可前往「连接 → 智能家居」扫描米家或其它生态设备。
          </p>
        </template>

        <!-- 2.5 生活提醒（节气饮食 / 天气骤变 / 离家巡检 / 顺路合单 / 精力护航 / 生活愿望单） -->
        <template v-else-if="w.id === 'life'">
          <div class="card-top">
            <span class="card-kicker">生活提醒</span>
            <nav class="at-seg life-seg" role="tablist">
              <button type="button" class="at-seg-btn" :class="{ on: lifePanelMode === 'cards' }" @click="lifePanelMode = 'cards'">
                关怀 <span class="at-seg-count">{{ lifeView?.cards.length ?? 0 }}</span>
              </button>
              <button type="button" class="at-seg-btn" :class="{ on: lifePanelMode === 'wishlist' }" @click="lifePanelMode = 'wishlist'">
                愿望与补给 <span class="at-seg-count">{{ (lifeView?.wishes.length ?? 0) + (lifeView?.recurring.length ?? 0) }}</span>
              </button>
              <button type="button" class="at-seg-btn" :class="{ on: lifePanelMode === 'prefs' }" @click="lifePanelMode = 'prefs'">
                开关
              </button>
            </nav>
          </div>

          <template v-if="lifePanelMode === 'cards'">
            <div v-if="lifeView && lifeView.cards.length" class="life-card-list">
              <div v-for="c in lifeView.cards.slice(0, 4)" :key="c.id" class="life-item">
                <div class="life-item-main">
                  <div class="life-item-head">
                    <span class="life-badge">{{ c.badge }}</span>
                    <strong>{{ c.title }}</strong>
                  </div>
                  <p class="life-item-desc">{{ c.detail }}</p>
                </div>
                <div class="life-item-acts">
                  <button
                    v-if="c.action && c.action.kind !== 'none'"
                    type="button"
                    class="bento-cta small"
                    :disabled="lifeBusy"
                    @click="lifeRunCardAction(c)"
                  >
                    {{ c.action.label }}
                  </button>
                  <button type="button" class="bento-btn ghost small" :disabled="lifeBusy" @click="lifeDismissCard(c)">
                    知道了
                  </button>
                </div>
              </div>
            </div>
            <p v-else class="card-note">
              {{ lifeView?.prefs.enabled === false ? "生活主动关怀已暂停，可在右侧「开关」随时恢复。" : "此刻生活节奏平稳，没有需要打扰你的生活提醒；也可以切到「愿望与补给」随手记下想吃的店或日用品。" }}
            </p>
          </template>

          <template v-else-if="lifePanelMode === 'wishlist'">
            <form class="life-wish-form" @submit.prevent="lifeSubmitQuickWish">
              <select v-model="lifeWishKind" class="life-select">
                <option value="food">想吃</option>
                <option value="media">想看/玩</option>
                <option value="place">想去逛</option>
                <option value="restock">补货</option>
                <option value="return_window">7天退货</option>
              </select>
              <input
                v-model="lifeWishInput"
                type="text"
                class="life-input"
                placeholder="记下想吃的店、电影或快用完的日用品（不进严肃待办）"
              />
              <button type="submit" class="bento-cta small" :disabled="lifeBusy || !lifeWishInput.trim()">记下</button>
            </form>
            <div v-if="lifeView && (lifeView.wishes.length || lifeView.recurring.length)" class="life-chips">
              <span v-for="r in lifeView.recurring.slice(0, 6)" :key="r.id" class="life-chip care">
                {{ r.title }}
                <button type="button" title="标为已办" @click="lifeCompleteItem('recurring_status', r.id)">✓</button>
              </span>
              <span v-for="wi in lifeView.wishes.slice(0, 8)" :key="wi.id" class="life-chip">
                {{ wi.title }}
                <button type="button" title="已完成" @click="lifeCompleteItem('wish_status', wi.id)">✓</button>
              </span>
            </div>
            <p v-else class="card-note">平时聊天里说“改天想吃…”或“牙膏快没了”也会自动收进这里。</p>
          </template>

          <template v-else>
            <div v-if="lifeView" class="life-prefs-wrap">
              <div class="life-pref-top">
                <span class="card-note">今日已主动轻提示 {{ lifeView.nudgedToday }}/{{ lifeView.prefs.dailyNudgeCap }} 次（开会/游戏/隐私模式自动静默）</span>
                <button type="button" class="bento-cta small" :class="{ off: !lifeView.prefs.enabled }" :disabled="lifeBusy" @click="lifeToggleMaster">
                  {{ lifeView.prefs.enabled ? "总开关：开" : "总开关：关" }}
                </button>
              </div>
              <div class="life-domain-grid">
                <button
                  v-for="(meta, key) in lifeView.domainMeta"
                  :key="key"
                  type="button"
                  class="life-dom-btn"
                  :class="{ on: lifeView.prefs.domains[key as LifeDomainKey] }"
                  :title="meta.desc"
                  :disabled="lifeBusy || !lifeView.prefs.enabled"
                  @click="lifeToggleDomain(key as LifeDomainKey)"
                >
                  {{ meta.label }}
                </button>
              </div>
            </div>
          </template>
        </template>

        <!-- 3. 今日待办 -->
        <template v-else-if="w.id === 'todos'">
          <div class="card-top">
            <span class="card-kicker">今日待办与一直盯</span>
            <div class="card-top-right">
              <span v-if="activeWatches.length" class="watch-pill"><UiIcon name="eye" :size="12" /> 在盯 {{ activeWatches.length }} 项</span>
              <button class="bento-link" type="button" @click="emit('navigate', 'todo')">全部 {{ todoOpen.length }} 条 →</button>
            </div>
          </div>

          <form class="quick-todo-form" @submit.prevent="submitQuickTodo">
            <input v-model="quickTodoText" placeholder="随手记一条待办，回车即存…" />
            <button type="submit" class="bento-cta small" :disabled="!quickTodoText.trim()">记下</button>
          </form>

          <div v-if="todoOpen.length" class="todo-mini-list">
            <div v-for="t in todoOpen.slice(0, 6)" :key="t.id" class="todo-mini-row">
              <button class="todo-check" type="button" title="标为做完了" @click="emit('completeTodo', t.id)">✓</button>
              <div class="todo-mini-body">
                <div class="todo-mini-what">{{ t.what }}</div>
                <div class="todo-mini-meta">
                  <span v-if="t.dueAt">{{ appMdHm(t.dueAt) }}</span>
                  <span v-else>未定时间</span>
                  <span>· {{ t.origin === "told" ? "你交代的" : t.origin === "residue" ? "半途被打断" : "自动抽取" }}</span>
                </div>
              </div>
            </div>
          </div>
          <p v-else class="card-note">当前没有挂着的待办，轻松得很。</p>
        </template>

        <!-- 4. 待你处理摘要 -->
        <template v-else-if="w.id === 'inbox'">
          <div class="card-top">
            <span class="card-kicker">待你处理</span>
            <span class="inbox-num" :class="{ zero: inboxCount === 0 }">
              {{ inboxCount }} 条急办待确认<template v-if="otherInboxCount > 0"> · 另有 {{ otherInboxCount }} 项待查看</template>
            </span>
          </div>
          <div class="inbox-breakdown">
            <div class="ib-row"><span><UiIcon name="check-circle" :size="13" /> 批准待办 / 回复草稿</span><b>{{ inboxBreakdown.todos }}</b></div>
            <div class="ib-row"><span><UiIcon name="sparkles" :size="13" /> 习惯 / 盘符 / 新设备</span><b>{{ inboxBreakdown.habits }}</b></div>
            <div class="ib-row"><span><UiIcon name="users" :size="13" /> 认人 / 新声音</span><b>{{ inboxBreakdown.people }}</b></div>
            <div class="ib-row muted"><span><UiIcon name="layers" :size="13" /> 事件核对（默认收起）</span><b>{{ inboxBreakdown.events }}</b></div>
          </div>
          <div class="card-foot">
            <button class="bento-cta" type="button" @click="emit('navigate', 'inbox')">一口气处理</button>
          </div>
        </template>

        <!-- 5. 近期记忆与数据雨 -->
        <template v-else-if="w.id === 'memory'">
          <div class="card-top">
            <span class="card-kicker">近期记忆</span>
            <button class="bento-link" type="button" @click="openRainWindow"><UiIcon name="sparkles" :size="13" /> 回忆全屏 ↗</button>
          </div>
          <div v-if="latestEpisode" class="mem-ep">
            <div class="mem-ep-tag">最近经历</div>
            <div class="mem-ep-txt">{{ latestEpisode.content }}</div>
          </div>
          <div v-if="recentFacts.length" class="mem-tags">
            <span v-for="f in recentFacts" :key="f.id" class="mem-chip">{{ f.content }}</span>
          </div>
          <p v-else class="card-note">聊过一段时间后，这里会浮现它记住的画像与经历碎片。</p>
          <div class="card-foot">
            <button class="bento-link" type="button" @click="emit('navigate', 'memory')">打开记忆本（{{ facts.length }} 条事实）→</button>
          </div>
        </template>

        <!-- 6. 今日用量与设备 -->
        <template v-else-if="w.id === 'pulse'">
          <div class="card-top">
            <span class="card-kicker">今日用量与设备</span>
            <button class="bento-link" type="button" @click="emit('navigate', 'status')">状态与日志 →</button>
          </div>
          <div class="pulse-grid">
            <div class="pulse-stat">
              <span>今日调用</span>
              <strong>{{ todayUsage ? `${todayUsage.calls} 次` : "暂无统计" }}</strong>
            </div>
            <div class="pulse-stat">
              <span>今日估算</span>
              <strong>{{ todayUsage ? `¥${todayCostCny.toFixed(2)}` : "¥0.00" }}</strong>
            </div>
            <div class="pulse-stat">
              <span>已接管家居</span>
              <strong>{{ shDevices.length }} 台</strong>
            </div>
          </div>
        </template>
      </article>
    </div>
  </section>
</template>

<style scoped>
.bento-root {
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.bento-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}
.bento-head h2 {
  margin: 0;
  font-size: 22px;
  letter-spacing: -0.3px;
  color: var(--text-primary);
}
.bento-sub {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--text-secondary);
}
.bento-head-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.bento-btn {
  padding: 7px 13px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.16s ease;
}
.bento-btn:hover {
  background: var(--bg-hover);
}
.bento-btn.on {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent);
}
.bento-btn.ghost {
  color: var(--text-secondary);
}

.today-depth-strip {
  margin-top: -2px;
}
.today-depth-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 15px 17px;
}
.today-depth-card .at-card-head {
  flex-wrap: nowrap;
  gap: 6px;
  margin-bottom: 4px;
}
.today-depth-card .at-card-title {
  font-size: 0.88rem;
  white-space: nowrap;
  min-width: 0;
}
.today-mini-row {
  padding: 6px 0;
  gap: 8px;
  justify-content: flex-start;
}
.today-mini-text {
  font-size: 0.79rem;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}
.today-camp-row {
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
  padding: 7px 0;
}
.today-camp-title {
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
  word-break: break-word;
}

.bento-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
@media (max-width: 960px) {
  .bento-grid { grid-template-columns: 1fr; }
}
.bento-card {
  padding: 18px 20px;
  border-radius: 18px;
  background: var(--glass-surface);
  border: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-card);
  backdrop-filter: blur(14px);
  display: flex;
  flex-direction: column;
  gap: 12px;
  transition: border-color 0.18s ease, transform 0.18s ease;
}
.bento-card:hover {
  border-color: var(--border-strong);
}
.bento-card.wide {
  grid-column: span 2;
}
@media (max-width: 960px) {
  .bento-card.wide { grid-column: span 1; }
}
.bento-card.hiddenCard {
  opacity: 0.45;
  border-style: dashed;
}

.bento-edit-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 10px;
  border-bottom: 1px dashed var(--border-strong);
}
.bento-edit-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--accent);
}
.bento-edit-btns {
  display: flex;
  gap: 5px;
}
.bento-edit-btns button {
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-strong);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-size: 11px;
  cursor: pointer;
}

.card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.card-top-right {
  display: flex;
  align-items: center;
  gap: 10px;
}
.card-kicker {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.3px;
  color: var(--text-secondary);
}
.status-pill {
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 11px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
}
.status-pill.ok {
  color: var(--status-ok);
  background: color-mix(in srgb, var(--status-ok) 12%, transparent);
}
.status-pill.priv {
  color: var(--status-warn);
  background: color-mix(in srgb, var(--status-warn) 14%, transparent);
}
.pet-hero-name {
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.4px;
  color: var(--text-primary);
}
.pet-meta-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.meta-chip {
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--text-primary);
}
.card-note {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.5;
}
.card-foot {
  margin-top: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 4px;
}
.bento-cta {
  padding: 7px 14px;
  border-radius: 999px;
  border: 0;
  background: var(--cta-bg);
  color: var(--cta-ink);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.15s ease, transform 0.12s ease;
}
.bento-cta:hover { opacity: 0.9; transform: translateY(-1px); }
.bento-cta.small { padding: 5px 12px; }
.bento-cta.off {
  background: var(--bg-elevated);
  color: var(--text-primary);
  border: 1px solid var(--border-strong);
}
.bento-link {
  border: 0;
  background: transparent;
  color: var(--accent);
  font-size: 12px;
  cursor: pointer;
  padding: 0;
}
.bento-link:hover { text-decoration: underline; }

.life-seg {
  padding: 2px;
  border-radius: 9px;
}
.life-seg .at-seg-btn {
  padding: 3px 9px;
  font-size: 0.74rem;
}
.life-card-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.life-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}
.life-item-main {
  min-width: 0;
  flex: 1;
}
.life-item-head {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  font-size: 13px;
  color: var(--text-primary);
}
.life-badge {
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: var(--accent-soft);
  color: var(--accent);
  white-space: nowrap;
}
.life-item-desc {
  margin: 4px 0 0;
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.45;
}
.life-item-acts {
  display: flex;
  gap: 6px;
  flex-shrink: 0;
}
.bento-btn.small {
  padding: 4px 9px;
  font-size: 11px;
}
.life-wish-form {
  display: flex;
  gap: 8px;
  align-items: center;
}
.life-select {
  padding: 6px 8px;
  border-radius: 10px;
  border: 1px solid var(--border-strong);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-size: 12px;
}
.life-input {
  flex: 1;
  min-width: 0;
  padding: 6px 10px;
  border-radius: 10px;
  border: 1px solid var(--border-strong);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-size: 12px;
}
.life-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}
.life-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--text-primary);
}
.life-chip.care {
  border-color: var(--accent-border);
}
.life-chip button {
  border: 0;
  background: transparent;
  color: var(--accent);
  cursor: pointer;
  padding: 0;
  font-size: 12px;
}
.life-prefs-wrap {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.life-pref-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.life-domain-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}
.life-dom-btn {
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
}
.life-dom-btn.on {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}

.sh-quick-box {
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sh-quick-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.sh-quick-head strong {
  font-size: 14px;
  color: var(--text-primary);
  display: block;
}
.sh-sub {
  font-size: 11px;
  color: var(--text-secondary);
}
.dimmer-row {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  color: var(--text-secondary);
}
.dimmer-row input[type="range"] {
  flex: 1;
  accent-color: var(--accent);
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: var(--text-primary);
}
.sh-ports-box {
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sh-ports-head {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-secondary);
}
.sh-ports-pills {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.port-pill {
  padding: 3px 8px;
  border-radius: 8px;
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  color: var(--text-muted);
}
.port-pill.active {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--text-primary);
}

.watch-pill {
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11px;
  background: var(--accent-soft);
  color: var(--accent);
}
.quick-todo-form {
  display: flex;
  gap: 8px;
}
.quick-todo-form input {
  flex: 1;
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px solid var(--border-strong);
  background: var(--bg-input);
  color: var(--text-primary);
  font-size: 13px;
}
.todo-mini-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.todo-mini-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 11px;
  border-radius: 11px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}
.todo-check {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 1px solid var(--border-strong);
  background: var(--bg-surface);
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
  flex-shrink: 0;
  transition: all 0.15s ease;
}
.todo-check:hover {
  border-color: var(--status-ok);
  color: var(--status-ok);
  background: color-mix(in srgb, var(--status-ok) 12%, transparent);
}
.todo-mini-body {
  min-width: 0;
  flex: 1;
}
.todo-mini-what {
  font-size: 13px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.todo-mini-meta {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
}

.inbox-num {
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: var(--accent-soft);
  color: var(--accent);
}
.inbox-num.zero {
  background: var(--bg-elevated);
  color: var(--text-muted);
}
.inbox-breakdown {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ib-row {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  padding: 6px 10px;
  border-radius: 9px;
  background: var(--bg-elevated);
  color: var(--text-primary);
}
.ib-row.muted {
  color: var(--text-secondary);
}

.mem-ep {
  padding: 10px 12px;
  border-radius: 11px;
  background: var(--bg-elevated);
  border-left: 3px solid var(--accent);
}
.mem-ep-tag {
  font-size: 10px;
  color: var(--accent);
  margin-bottom: 3px;
}
.mem-ep-txt {
  font-size: 13px;
  color: var(--text-primary);
  line-height: 1.5;
}
.mem-tags {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.mem-chip {
  padding: 4px 9px;
  border-radius: 8px;
  font-size: 11px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pulse-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.pulse-stat {
  padding: 12px;
  border-radius: 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.pulse-stat span {
  font-size: 11px;
  color: var(--text-secondary);
}
.pulse-stat strong {
  font-size: 18px;
  color: var(--text-primary);
}

.quick-guide-strip {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 10px 14px;
  margin-bottom: 14px;
  border-radius: 13px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}
.qg-lead {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  white-space: nowrap;
}
.qg-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
}
.qg-chips {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  flex: 1;
}
.qg-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  font-size: 12px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-primary);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.qg-chip:hover {
  border-color: var(--accent-border);
  background: var(--bg-hover);
}
.qg-chip.accent {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}
.qg-close {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 11.5px;
  cursor: pointer;
  padding: 4px 6px;
}
.qg-close:hover {
  color: var(--text-primary);
}
</style>
