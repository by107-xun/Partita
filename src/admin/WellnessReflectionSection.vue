<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";
import { appDateTime } from "../utils/time";

const props = defineProps<{ active: boolean }>();

interface WellnessPrefs {
  enabled: boolean;
  quietBubblesEnabled: boolean;
  gentleBriefingEnabled: boolean;
  haWarmLightEnabled: boolean;
  warmLightStartHour: number;
  warmLightKelvin: number;
  warmLightMaxBrightnessPct: number;
}

interface WellnessAssessment {
  level: "normal" | "soft_quiet" | "late_overload";
  reasons: string[];
  quietBubbleMode: boolean;
  gentleBriefingTone: boolean;
  warmLightEligible: boolean;
  gentleNote: string;
}

interface WellnessSignals {
  lastSleepMin: number | null;
  stressLevel: string | null;
  wristTempDeltaC: number | null;
  lateNightActiveMin: number;
  todayTotalScreenMin: number;
}

interface SleepReflectionView {
  dayKey: string;
  generatedAt: number;
  windowDays: number;
  moodTrajectory: "rising" | "steady" | "strained" | "recovering";
  moodAvg: number | null;
  avgSleepMinutes: number | null;
  recurringStressors: string[];
  warmMoments: string[];
  unspokenFollowUps: string[];
  continuitySummary: string;
}

const API = `http://127.0.0.1:${BRAIN_PORT}`;
const wellnessPrivacy = ref(false);
const wellnessBusy = ref(false);
const wellnessNote = ref("");
const wellnessPrefs = ref<WellnessPrefs>({
  enabled: true,
  quietBubblesEnabled: true,
  gentleBriefingEnabled: true,
  haWarmLightEnabled: false,
  warmLightStartHour: 23,
  warmLightKelvin: 2700,
  warmLightMaxBrightnessPct: 35,
});
const wellnessAssessment = ref<WellnessAssessment | null>(null);
const wellnessSignals = ref<WellnessSignals | null>(null);
const lastWarmLightAt = ref(0);

const reflection = ref<SleepReflectionView | null>(null);
const reflectionRunning = ref(false);
const reflectionNote = ref("");

const LEVEL_META: Record<WellnessAssessment["level"], { label: string; cls: string }> = {
  normal: { label: "状态平稳", cls: "ok" },
  soft_quiet: { label: "轻柔降噪中", cls: "accent" },
  late_overload: { label: "深夜过载保护", cls: "warn" },
};

const TRAJ_META: Record<SleepReflectionView["moodTrajectory"], { label: string; cls: string }> = {
  rising: { label: "回暖上升", cls: "ok" },
  steady: { label: "整体平稳", cls: "" },
  recovering: { label: "正在缓过来", cls: "accent" },
  strained: { label: "近期偏紧绷", cls: "warn" },
};

const levelBadge = computed(() => LEVEL_META[wellnessAssessment.value?.level ?? "normal"]);
const trajBadge = computed(() =>
  reflection.value ? TRAJ_META[reflection.value.moodTrajectory] : null,
);

async function loadWellness() {
  try {
    const r = await fetch(`${API}/api/wellness-guardrail`);
    const d = (await r.json()) as {
      ok?: boolean;
      privacyMasked?: boolean;
      prefs?: WellnessPrefs;
      assessment?: WellnessAssessment;
      signals?: WellnessSignals;
      lastWarmLightAt?: number;
    };
    if (d.ok) {
      wellnessPrivacy.value = Boolean(d.privacyMasked);
      if (d.prefs) wellnessPrefs.value = d.prefs;
      wellnessAssessment.value = d.assessment ?? null;
      wellnessSignals.value = d.signals ?? null;
      lastWarmLightAt.value = Number(d.lastWarmLightAt) || 0;
    }
  } catch {  }
}

async function saveWellness(patch: Partial<WellnessPrefs>) {
  wellnessBusy.value = true;
  try {
    const r = await fetch(`${API}/api/wellness-guardrail`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const d = (await r.json()) as {
      ok?: boolean;
      prefs?: WellnessPrefs;
      assessment?: WellnessAssessment;
      signals?: WellnessSignals;
      lastWarmLightAt?: number;
    };
    if (d.ok) {
      if (d.prefs) wellnessPrefs.value = d.prefs;
      wellnessAssessment.value = d.assessment ?? null;
      wellnessSignals.value = d.signals ?? null;
      lastWarmLightAt.value = Number(d.lastWarmLightAt) || 0;
      wellnessNote.value = "已保存";
      setTimeout(() => { wellnessNote.value = ""; }, 1800);
    }
  } catch {  } finally {
    wellnessBusy.value = false;
  }
}

async function loadReflection() {
  try {
    const r = await fetch(`${API}/api/memory/sleep-reflection`);
    const d = (await r.json()) as { ok?: boolean; reflection?: SleepReflectionView | null };
    if (d.ok) reflection.value = d.reflection ?? null;
  } catch {  }
}

async function runReflectionNow() {
  reflectionRunning.value = true;
  reflectionNote.value = "";
  try {
    const r = await fetch(`${API}/api/memory/sleep-reflection/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const d = (await r.json()) as { ok?: boolean; reflection?: SleepReflectionView | null };
    if (d.ok && d.reflection) {
      reflection.value = d.reflection;
      reflectionNote.value = "已完成近 7 天沉淀";
      setTimeout(() => { reflectionNote.value = ""; }, 2400);
    }
  } catch {
    reflectionNote.value = "触发失败，请确认大脑在线";
  } finally {
    reflectionRunning.value = false;
  }
}

async function refreshAll() {
  await Promise.all([loadWellness(), loadReflection()]);
}

watch(() => props.active, (on) => {
  if (on) void refreshAll();
});
onMounted(() => {
  if (props.active) void refreshAll();
});
defineExpose({ refreshAll });
</script>

<template>
  <div class="at-grid-main-side wrs-wrap">

    <section class="at-card">
      <div class="at-card-head">
        <h3 class="at-card-title"><UiIcon name="shield" :size="15" /> 作息与疲劳护栏</h3>
        <div class="wrs-head-pills">
          <span v-if="wellnessNote" class="at-pill ok">{{ wellnessNote }}</span>
          <span class="at-pill" :class="levelBadge.cls">
            <span class="at-dot"></span> {{ levelBadge.label }}
          </span>
        </div>
      </div>
      <p class="at-card-desc">
        融合手表睡眠/HRV/腕温与本机用屏时长，疲劳时静默降噪、柔化晚间简报，绝不说教催睡。
      </p>

      <div v-if="wellnessPrivacy" class="at-notice warn">
        <UiIcon name="lock" :size="14" />
        <span>隐私模式已开启，护栏实时体征与屏幕信号读取已暂停。</span>
      </div>
      <div v-else-if="wellnessSignals" class="wrs-signal-bar">
        <span class="at-pill">
          睡眠 {{ wellnessSignals.lastSleepMin ? `${(wellnessSignals.lastSleepMin / 60).toFixed(1)}h` : "暂无" }}
        </span>
        <span class="at-pill">
          HRV 压力 {{ wellnessSignals.stressLevel || "暂无" }}
        </span>
        <span class="at-pill">
          今日用屏 {{ (wellnessSignals.todayTotalScreenMin / 60).toFixed(1) }}h
        </span>
        <span v-if="wellnessSignals.lateNightActiveMin > 0" class="at-pill warn">
          深夜用屏 {{ wellnessSignals.lateNightActiveMin }}m
        </span>
      </div>

      <div v-if="wellnessAssessment?.reasons.length" class="at-notice wrs-reason-box">
        <UiIcon name="heart" :size="14" />
        <div>
          <strong>{{ wellnessAssessment.gentleNote || "已进入轻柔守护" }}</strong>
          <div class="wrs-sub-line">触发依据：{{ wellnessAssessment.reasons.join(" · ") }}</div>
        </div>
      </div>

      <div class="at-list wrs-toggles">
        <label class="at-row wrs-toggle-row">
          <div class="wrs-toggle-copy">
            <span class="wrs-toggle-title">启用作息护栏</span>
            <span class="wrs-toggle-sub">关闭后不再结合体征与深夜用屏调整冒泡节奏</span>
          </div>
          <input
            type="checkbox"
            :checked="wellnessPrefs.enabled"
            :disabled="wellnessBusy"
            @change="saveWellness({ enabled: ($event.target as HTMLInputElement).checked })"
          />
        </label>
        <label class="at-row wrs-toggle-row">
          <div class="wrs-toggle-copy">
            <span class="wrs-toggle-title">疲劳时自动压低非紧急气泡</span>
            <span class="wrs-toggle-sub">低睡眠或高压时不打扰，只保留紧急截止与提醒</span>
          </div>
          <input
            type="checkbox"
            :checked="wellnessPrefs.quietBubblesEnabled"
            :disabled="wellnessBusy || !wellnessPrefs.enabled"
            @change="saveWellness({ quietBubblesEnabled: ($event.target as HTMLInputElement).checked })"
          />
        </label>
        <label class="at-row wrs-toggle-row">
          <div class="wrs-toggle-copy">
            <span class="wrs-toggle-title">疲劳时晚间简报自动切轻柔短版</span>
            <span class="wrs-toggle-sub">收尾语气温和精简，不堆长清单制造焦虑</span>
          </div>
          <input
            type="checkbox"
            :checked="wellnessPrefs.gentleBriefingEnabled"
            :disabled="wellnessBusy || !wellnessPrefs.enabled"
            @change="saveWellness({ gentleBriefingEnabled: ($event.target as HTMLInputElement).checked })"
          />
        </label>
        <label class="at-row wrs-toggle-row">
          <div class="wrs-toggle-copy">
            <span class="wrs-toggle-title">深夜疲劳时调暖室内灯光</span>
            <span class="wrs-toggle-sub">每晚最多一次，绝不关灯；手动调灯后 15 分钟内不覆盖</span>
          </div>
          <input
            type="checkbox"
            :checked="wellnessPrefs.haWarmLightEnabled"
            :disabled="wellnessBusy || !wellnessPrefs.enabled"
            @change="saveWellness({ haWarmLightEnabled: ($event.target as HTMLInputElement).checked })"
          />
        </label>
      </div>

      <div v-if="wellnessPrefs.enabled && wellnessPrefs.haWarmLightEnabled" class="wrs-light-params">
        <label class="wrs-param">
          <span>最早触发</span>
          <select
            class="wx-text-in"
            :value="wellnessPrefs.warmLightStartHour"
            :disabled="wellnessBusy"
            @change="saveWellness({ warmLightStartHour: Number(($event.target as HTMLSelectElement).value) })"
          >
            <option :value="21">21:00</option>
            <option :value="22">22:00</option>
            <option :value="23">23:00（推荐）</option>
          </select>
        </label>
        <label class="wrs-param">
          <span>暖光色温</span>
          <select
            class="wx-text-in"
            :value="wellnessPrefs.warmLightKelvin"
            :disabled="wellnessBusy"
            @change="saveWellness({ warmLightKelvin: Number(($event.target as HTMLSelectElement).value) })"
          >
            <option :value="2400">2400K（烛暖）</option>
            <option :value="2700">2700K（柔和暖白）</option>
            <option :value="3000">3000K（轻暖白）</option>
          </select>
        </label>
        <label class="wrs-param">
          <span>亮度上限</span>
          <select
            class="wx-text-in"
            :value="wellnessPrefs.warmLightMaxBrightnessPct"
            :disabled="wellnessBusy"
            @change="saveWellness({ warmLightMaxBrightnessPct: Number(($event.target as HTMLSelectElement).value) })"
          >
            <option :value="25">≤ 25%</option>
            <option :value="35">≤ 35%（推荐）</option>
            <option :value="50">≤ 50%</option>
          </select>
        </label>
      </div>
      <div v-if="lastWarmLightAt > 0" class="wrs-footnote">
        最近一次自动柔和调暖：{{ appDateTime(lastWarmLightAt) }}
      </div>
    </section>

    <section class="at-card">
      <div class="at-card-head">
        <h3 class="at-card-title"><UiIcon name="sparkles" :size="15" /> 近期状态复盘</h3>
        <div class="wrs-head-pills">
          <span v-if="trajBadge" class="at-pill" :class="trajBadge.cls">{{ trajBadge.label }}</span>
          <button type="button" class="wx-btn sm" :disabled="reflectionRunning" @click="runReflectionNow">
            <UiIcon name="refresh" :size="12" /> {{ reflectionRunning ? "沉淀中…" : "立即反思" }}
          </button>
        </div>
      </div>
      <p class="at-card-desc">
        夜间自动汇总近 7 天的记忆、情绪与睡眠情况，供白天对话参考，不影响回复速度。
      </p>

      <div v-if="reflectionNote" class="at-notice ok wrs-mini-note">
        <UiIcon name="check" :size="13" />
        <span>{{ reflectionNote }}</span>
      </div>

      <template v-if="reflection">
        <div class="at-notice wrs-summary-card">
          <UiIcon name="book-heart" :size="14" />
          <div class="wrs-summary-copy">
            <strong>{{ reflection.continuitySummary }}</strong>
            <span class="wrs-sub-line">
              沉淀于 {{ appDateTime(reflection.generatedAt) }}
              <template v-if="reflection.avgSleepMinutes"> · 日均睡眠 {{ (reflection.avgSleepMinutes / 60).toFixed(1) }}h</template>
              <template v-if="reflection.moodAvg !== null"> · 情绪均值 {{ reflection.moodAvg }}</template>
            </span>
          </div>
        </div>

        <div class="wrs-blocks">
          <div v-if="reflection.recurringStressors.length" class="wrs-block">
            <div class="wrs-block-label">近期持续消耗源</div>
            <div class="wrs-tag-row">
              <span v-for="s in reflection.recurringStressors" :key="s" class="at-pill warn">{{ s }}</span>
            </div>
          </div>
          <div v-if="reflection.warmMoments.length" class="wrs-block">
            <div class="wrs-block-label">近 7 天开心片段</div>
            <div class="at-list">
              <div v-for="(w, idx) in reflection.warmMoments" :key="idx" class="at-row wrs-moment-row">
                <UiIcon name="star" :size="13" />
                <span>{{ w }}</span>
              </div>
            </div>
          </div>
          <div v-if="reflection.unspokenFollowUps.length" class="wrs-block">
            <div class="wrs-block-label">你念叨过的小事</div>
            <div class="wrs-tag-row">
              <span v-for="(u, idx) in reflection.unspokenFollowUps" :key="idx" class="at-pill">{{ u }}</span>
            </div>
          </div>
        </div>
      </template>
      <div v-else class="at-empty">
        还没有离线反思记录。平时会在深夜静默沉淀，也可以点右上角「立即反思」立刻生成近 7 天快照。
      </div>
    </section>
  </div>
</template>

<style scoped>
.wrs-wrap {
  margin-top: 14px;
}

.wrs-head-pills {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.wrs-signal-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}

.wrs-reason-box,
.wrs-summary-card,
.wrs-mini-note {
  margin-bottom: 10px;
}

.wrs-sub-line {
  font-size: 0.75rem;
  color: var(--text-muted);
  margin-top: 3px;
}

.wrs-toggles {
  margin-top: 4px;
}

.wrs-toggle-row {
  cursor: pointer;
  padding: 9px 2px;
}

.wrs-toggle-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.wrs-toggle-title {
  font-size: 0.83rem;
  font-weight: 580;
  color: var(--text-primary);
}

.wrs-toggle-sub {
  font-size: 0.74rem;
  color: var(--text-muted);
  line-height: 1.45;
}

.wrs-light-params {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}

.wrs-param {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 0.74rem;
  color: var(--text-secondary);
}

.wrs-footnote {
  margin-top: 8px;
  font-size: 0.73rem;
  color: var(--text-muted);
}

.wrs-summary-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.wrs-summary-copy strong {
  font-size: 0.82rem;
  font-weight: 590;
  color: var(--text-primary);
  line-height: 1.5;
}

.wrs-blocks {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.wrs-block-label {
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--text-secondary);
  margin-bottom: 6px;
}

.wrs-tag-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.wrs-moment-row {
  justify-content: flex-start;
  gap: 8px;
  padding: 7px 2px;
  font-size: 0.8rem;
  color: var(--text-primary);
}

@media (max-width: 720px) {
  .wrs-light-params {
    grid-template-columns: 1fr;
  }
}
</style>
