<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { ActivityTimelineSegment, ActivityTimelineView, ClientToServer, OwnerDayStateView, OwnerMoodTone, ServerToClient } from "../../shared/protocol";
import { appDayKey, appHm, appMdHm } from "../utils/time";
import UiIcon from "../components/UiIcon.vue";

const props = defineProps<{ connected: boolean; active: boolean }>();
const emit = defineEmits<{ send: [message: ClientToServer] }>();

const view = ref<ActivityTimelineView | null>(null);
const dayState = ref<OwnerDayStateView | null>(null);
const noteInput = ref("");
const selectedDay = ref<string>("");
const clearing = ref(false);
const loading = ref(false);

const MOOD_META: Record<OwnerMoodTone, { label: string; cls: string }> = {
  bright: { label: "轻松愉悦", cls: "tone-bright" },
  steady: { label: "平稳正常", cls: "tone-steady" },
  tired: { label: "偏疲惫", cls: "tone-tired" },
  frustrated: { label: "略烦闷", cls: "tone-frustrated" },
  stressed: { label: "偏紧绷", cls: "tone-stressed" },
  mixed: { label: "有起有伏", cls: "tone-mixed" },
  unknown: { label: "待观察", cls: "tone-unknown" },
};

function send(m: ClientToServer): void {
  if (props.connected) emit("send", m);
}

function load(day?: string): void {
  loading.value = true;
  if (day) selectedDay.value = day;
  send({ type: "get_activity_timeline", payload: selectedDay.value ? { day: selectedDay.value } : undefined });
  send({ type: "get_owner_day_state" });
}

function refreshDayState(): void {
  send({ type: "refresh_owner_day_state" });
}

function submitDayNote(): void {
  const t = noteInput.value.trim();
  if (!t) return;
  noteInput.value = "";
  send({ type: "add_owner_day_note", payload: { text: t } });
}

function clearNotes(): void {
  send({ type: "clear_owner_day_notes" });
}

function handleMessage(m: ServerToClient): void {
  if (m.type === "owner_day_state") {
    dayState.value = m.payload;
    return;
  }
  if (m.type === "activity_timeline") {
    if (selectedDay.value && selectedDay.value !== m.payload.day && m.payload.day === appDayKey()) {
      return;
    }
    view.value = m.payload;
    if (!selectedDay.value) selectedDay.value = m.payload.day;
    loading.value = false;
  }
}

watch(
  () => [props.active, props.connected],
  ([act, conn]) => {
    if (act && conn) load(selectedDay.value || undefined);
  },
  { immediate: true },
);

function pickDay(d: string): void {
  clearing.value = false;
  selectedDay.value = d;
  load(d);
}

function clearDay(): void {
  if (!clearing.value) {
    clearing.value = true;
    return;
  }
  clearing.value = false;
  send({ type: "clear_activity_timeline", payload: { day: view.value?.day || selectedDay.value || undefined } });
}

function dayLabel(day: string): string {
  const today = appDayKey();
  const yesterday = appDayKey(Date.now() - 86_400_000);
  if (day === today) return "今天";
  if (day === yesterday) return "昨天";
  return day.slice(5);
}

function kindIcon(s: ActivityTimelineSegment): string {
  switch (s.kind) {
    case "stay": return "map-pin";
    case "sleep": return "moon";
    case "hr_peak": return "heart";
    case "bluetooth": return s.title.includes("车机") ? "car" : "headphones";
    case "wrist": return s.title.includes("充电") ? "battery" : "watch";
    case "motion": return "activity";
    default: return "clock";
  }
}

function timeRange(s: ActivityTimelineSegment): string {
  const t0 = appHm(s.fromMs);
  if (s.toMs - s.fromMs < 2 * 60_000) return t0;
  return `${t0} – ${appHm(s.toMs)}`;
}

function sourceText(src: ActivityTimelineSegment["source"]): string {
  if (src === "both") return "手机 + 手表";
  return src === "watch" ? "手表" : "手机";
}

const orderedSegments = computed(() => {
  const list = view.value?.segments ?? [];
  return [...list].reverse();
});

defineExpose({ handleMessage, load });
</script>

<template>
  <div class="at-stack">
    <section v-if="connected && dayState && !dayState.privacyOn" class="at-card ds-card">
      <div class="at-card-head">
        <div class="ds-title-row">
          <h3 class="at-card-title"><UiIcon name="sparkles" :size="15" /> 今日状态</h3>
          <span class="at-pill" :class="MOOD_META[dayState.moodTone].cls">
            {{ MOOD_META[dayState.moodTone].label }}
          </span>
          <span v-if="dayState.updatedAt" class="ds-meta">
            {{ appMdHm(dayState.updatedAt) }} · {{ dayState.via === "cloud" ? "云端" : dayState.via === "local" ? "本机" : "基础规则" }}
          </span>
        </div>
        <button class="tl-btn" :disabled="!connected || dayState.refreshing" @click="refreshDayState">
          <UiIcon name="refresh" :size="13" />
          {{ dayState.refreshing ? "更新中…" : "重新生成" }}
        </button>
      </div>
      <template v-if="dayState.summary || dayState.moodRead">
        <p v-if="dayState.summary" class="ds-line"><b>今日概况：</b>{{ dayState.summary }}</p>
        <p v-if="dayState.moodRead" class="ds-line"><b>状态：</b>{{ dayState.moodRead }}</p>
        <div v-if="dayState.personalThreads.length" class="ds-chips">
          <span v-for="(th, i) in dayState.personalThreads" :key="i" class="at-pill">
            <UiIcon name="pin" :size="11" /> {{ th }}
          </span>
        </div>
      </template>
      <p v-else class="at-empty">今天尚未生成状态总结，点击右上角「重新生成」汇总今日记录。</p>
      <div v-if="dayState.ownerNotes.length" class="ds-notes">
        <span v-for="(n, i) in dayState.ownerNotes" :key="i" class="at-pill accent">
          <UiIcon name="edit" :size="11" /> {{ n.text }}
        </span>
        <button class="ds-clear" @click="clearNotes">清空补充</button>
      </div>
      <form class="ds-form" @submit.prevent="submitDayNote">
        <input
          v-model="noteInput"
          class="ds-input"
          maxlength="120"
          placeholder="顺手补一句今天的事或打算（如：验光准备配智能眼镜）…"
        />
        <button class="tl-btn" type="submit" :disabled="!noteInput.trim() || dayState.refreshing">补充并更新</button>
      </form>
    </section>

    <section class="at-card">
      <div class="at-card-head">
        <div>
          <h3 class="at-card-title"><UiIcon name="calendar" :size="15" /> 活动时间线</h3>
          <p class="tl-sub">
            电脑关机期间，手机与手表会暂存移动、运动、心率与睡眠记录，开机后自动同步。
          </p>
        </div>
        <div class="tl-actions">
          <button class="tl-btn" :disabled="!connected" @click="load(selectedDay || undefined)">
            <UiIcon name="refresh" :size="13" /> {{ loading ? "刷新中…" : "刷新" }}
          </button>
          <button class="tl-btn danger" :disabled="!connected || !view?.rawCount" @click="clearDay">
            {{ clearing ? "确认清空当天" : "清空当天" }}
          </button>
        </div>
      </div>

      <p v-if="!connected" class="at-empty">大脑未连接。</p>
      <div v-else-if="view?.privacyOn" class="at-notice warn">
        <UiIcon name="lock" :size="15" />
        <span>隐私模式开启中：暂停接收与展示活动时间线。</span>
      </div>
      <template v-else-if="view">
        <div class="tl-bar">
          <div class="at-seg">
            <button v-for="d in view.days" :key="d" class="at-seg-btn" :class="{ on: d === view.day }" @click="pickDay(d)">
              {{ dayLabel(d) }}
            </button>
          </div>
          <span class="tl-meta">
            {{ view.segments.length }} 段 · {{ view.rawCount }} 个变化点
            <template v-if="view.backfilledCount"> · <b>{{ view.backfilledCount }}</b> 离线补传</template>
            <template v-if="view.lastSyncAt"> · 更新于 {{ appMdHm(view.lastSyncAt) }}</template>
          </span>
        </div>

        <p v-if="!orderedSegments.length" class="at-empty">
          {{ dayLabel(view.day) }}暂无停留、运动或体征变化记录。
        </p>
        <div v-else class="at-list">
          <div v-for="s in orderedSegments" :key="s.id" class="at-row tl-row">
            <span class="tl-time">{{ timeRange(s) }}</span>
            <span class="at-ic-badge tl-ic" :class="`kind-${s.kind}`">
              <UiIcon :name="kindIcon(s)" :size="14" />
            </span>
            <div class="tl-body">
              <div class="tl-title-row">
                <b>{{ s.title }}</b>
                <span class="at-pill">{{ sourceText(s.source) }}</span>
                <span v-if="s.backfilled" class="at-pill warn" title="电脑关机期间记录，开机后由设备补传">离线补传</span>
              </div>
              <div v-if="s.detail" class="tl-detail">{{ s.detail }}</div>
            </div>
          </div>
        </div>
      </template>
    </section>
  </div>
</template>

<style scoped>
.tl-sub { margin: 4px 0 0; font-size: 0.78rem; color: var(--text-secondary); line-height: 1.5; max-width: 640px; }
.tl-actions { display: flex; gap: 6px; flex: none; }
.tl-btn {
  display: inline-flex; align-items: center; gap: 5px;
  border: 1px solid var(--border-subtle); background: var(--bg-elevated); color: var(--text-primary);
  cursor: pointer; font: inherit; padding: 6px 12px; border-radius: 9px; font-size: 0.78rem; font-weight: 550;
}
.tl-btn:hover:not(:disabled) { background: var(--bg-hover); }
.tl-btn:disabled { opacity: 0.45; cursor: default; }
.tl-btn.danger { color: var(--status-err); border-color: color-mix(in srgb, var(--status-err) 30%, transparent); }

.tl-bar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; margin-bottom: 8px; }
.tl-meta { font-size: 0.75rem; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.tl-meta b { color: var(--accent); }

.tl-row { display: grid; grid-template-columns: 96px 30px 1fr; align-items: start; gap: 12px; padding: 11px 4px; }
.tl-time { font-size: 0.77rem; color: var(--text-muted); font-variant-numeric: tabular-nums; padding-top: 5px; font-family: var(--font-mono); }
.tl-ic.kind-stay { color: var(--accent); border-color: var(--accent-border); background: var(--accent-soft); }
.tl-ic.kind-motion { color: var(--status-ok); }
.tl-ic.kind-hr_peak { color: var(--status-err); }
.tl-body { min-width: 0; }
.tl-title-row { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; font-size: 0.84rem; color: var(--text-primary); }
.tl-detail { margin-top: 3px; font-size: 0.77rem; color: var(--text-secondary); line-height: 1.5; }

.ds-card { border-color: var(--accent-border); }
.ds-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ds-meta { font-size: 0.73rem; color: var(--text-muted); }
.ds-line { margin: 6px 0 0; font-size: 0.82rem; color: var(--text-secondary); line-height: 1.58; }
.ds-line b { color: var(--text-primary); font-weight: 600; }
.ds-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.ds-notes { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 10px; }
.ds-clear { border: none; background: transparent; color: var(--text-muted); font-size: 0.73rem; cursor: pointer; text-decoration: underline; padding: 0 4px; }
.ds-form { display: flex; gap: 8px; margin-top: 12px; }
.ds-input { flex: 1; min-width: 0; border: 1px solid var(--border-subtle); background: var(--bg-input); color: var(--text-primary); border-radius: 9px; padding: 7px 11px; font-size: 0.8rem; outline: none; }
</style>
