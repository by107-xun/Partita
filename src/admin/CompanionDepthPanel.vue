<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";
import WellnessReflectionSection from "./WellnessReflectionSection.vue";

const props = defineProps<{ active: boolean }>();

interface StyleAxes {
  chattiness: number;
  teasing: number;
  ddlStrictness: number;
  empathyFirst: number;
  lateNightFirmness: number;
}
interface StyleConfig {
  sceneMode: string;
  axes: StyleAxes;
  outfitWeatherNudge: boolean;
  independentLifeBeats: boolean;
}
interface PresetItem {
  id: string;
  label: string;
  desc: string;
  sceneMode: string;
  axes: StyleAxes;
}
interface HourlyBucket {
  hour: number;
  workSamples: number;
  mediaSamples: number;
  chatSamples: number;
  focusScore: number;
  band: "peak" | "steady" | "dip" | "late_night_guard";
}
interface RhythmProfile {
  privacyMasked: boolean;
  totalSamples: number;
  hourly: HourlyBucket[];
  peakHours: number[];
  procrastinationHours: number[];
  sleepDebtHint: string;
  currentHour: number;
  currentBand: string;
  currentAdvice: string;
}
interface LeaveChecklist {
  privacyMasked: boolean;
  hasAny: boolean;
  headline: string;
  items: Array<{ category: string; badge: string; text: string }>;
}

const API = `http://127.0.0.1:${BRAIN_PORT}`;
const loading = ref(false);
const config = ref<StyleConfig>({
  sceneMode: "auto",
  axes: { chattiness: 55, teasing: 38, ddlStrictness: 60, empathyFirst: 68, lateNightFirmness: 70 },
  outfitWeatherNudge: true,
  independentLifeBeats: true,
});
const sceneView = ref<{ label: string; reason: string; suppressNonUrgent: boolean } | null>(null);
const presets = ref<PresetItem[]>([]);
const outfitHint = ref<{ seasonTag: string; suggestion: string; reason: string } | null>(null);
const lifeBeat = ref<{ label: string; detail: string; source: string } | null>(null);
const promptPreview = ref("");
const saveNote = ref("");

const rhythm = ref<RhythmProfile | null>(null);
const leaveCheck = ref<LeaveChecklist | null>(null);
const wellnessReflectionRef = ref<InstanceType<typeof WellnessReflectionSection> | null>(null);

const AXES_META: Array<{ key: keyof StyleAxes; label: string; low: string; high: string }> = [
  { key: "chattiness", label: "话密程度", low: "惜字如金", high: "活泼健谈" },
  { key: "teasing", label: "吐槽调侃度", low: "温和顺从", high: "熟人轻吐槽" },
  { key: "ddlStrictness", label: "催办力度", low: "轻声提醒", high: "严格督促" },
  { key: "empathyFirst", label: "共情优先度", low: "先给结论步骤", high: "先接住情绪" },
  { key: "lateNightFirmness", label: "深夜提醒力度", low: "轻声提一句", high: "认真催睡降噪" },
];

const SCENE_OPTIONS = [
  { id: "auto", label: "自动感知（推荐）" },
  { id: "balanced", label: "日常均衡" },
  { id: "class_meeting", label: "上课/开会静默" },
  { id: "deep_focus", label: "专注工作" },
  { id: "late_night", label: "深夜安静" },
  { id: "relaxed_weekend", label: "周末轻松" },
];

const activePresetId = computed(() => {
  const cur = config.value.axes;
  const hit = presets.value.find(
    (p) =>
      p.axes.chattiness === cur.chattiness
      && p.axes.teasing === cur.teasing
      && p.axes.ddlStrictness === cur.ddlStrictness
      && p.axes.empathyFirst === cur.empathyFirst
      && p.axes.lateNightFirmness === cur.lateNightFirmness,
  );
  return hit?.id ?? "";
});

function formatHours(hours: number[]): string {
  if (!hours.length) return "采集中";
  return hours.map((h) => `${String(h).padStart(2, "0")}:00`).join("、");
}

function bandLabel(band: HourlyBucket["band"]): string {
  if (band === "peak") return "高精力时段";
  if (band === "dip") return "精力低谷";
  if (band === "late_night_guard") return "深夜安静";
  return "平稳";
}

async function loadStyle() {
  try {
    const r = await fetch(`${API}/api/companion-style`);
    const d = (await r.json()) as {
      ok?: boolean;
      config?: StyleConfig;
      scene?: { label: string; reason: string; suppressNonUrgent: boolean };
      presets?: PresetItem[];
      outfitHint?: { seasonTag: string; suggestion: string; reason: string } | null;
      lifeBeat?: { label: string; detail: string; source: string } | null;
      promptPreview?: string;
    };
    if (d.ok && d.config) {
      config.value = d.config;
      sceneView.value = d.scene ?? null;
      presets.value = d.presets ?? [];
      outfitHint.value = d.outfitHint ?? null;
      lifeBeat.value = d.lifeBeat ?? null;
      promptPreview.value = d.promptPreview ?? "";
    }
  } catch {  }
}

async function saveStyle(patch: Record<string, unknown>) {
  try {
    const r = await fetch(`${API}/api/companion-style`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const d = (await r.json()) as {
      ok?: boolean;
      config?: StyleConfig;
      scene?: { label: string; reason: string; suppressNonUrgent: boolean };
      outfitHint?: { seasonTag: string; suggestion: string; reason: string } | null;
      lifeBeat?: { label: string; detail: string; source: string } | null;
      promptPreview?: string;
    };
    if (d.ok && d.config) {
      config.value = d.config;
      sceneView.value = d.scene ?? null;
      outfitHint.value = d.outfitHint ?? null;
      lifeBeat.value = d.lifeBeat ?? null;
      promptPreview.value = d.promptPreview ?? "";
      saveNote.value = "已保存并生效";
      setTimeout(() => { saveNote.value = ""; }, 2000);
    }
  } catch {  }
}

async function loadRhythmAndLeave() {
  try {
    const [r1, r2] = await Promise.all([
      fetch(`${API}/api/energy-rhythm`).then((r) => r.json()) as Promise<{ profile?: RhythmProfile }>,
      fetch(`${API}/api/life/leave-home-check`).then((r) => r.json()) as Promise<{ checklist?: LeaveChecklist }>,
    ]);
    rhythm.value = r1.profile ?? null;
    leaveCheck.value = r2.checklist ?? null;
  } catch {  }
}

async function refreshAll() {
  loading.value = true;
  try {
    await Promise.all([loadStyle(), loadRhythmAndLeave(), wellnessReflectionRef.value?.refreshAll()]);
  } finally {
    loading.value = false;
  }
}

watch(() => props.active, (on) => {
  if (on) void refreshAll();
});
onMounted(() => {
  if (props.active) void refreshAll();
});
</script>

<template>
  <div class="at-page" v-show="props.active">
    <header class="at-page-head">
      <div class="at-page-title-group">
        
        <h2 class="at-page-title">
          <span class="at-ic-badge accent"><UiIcon name="sliders" :size="16" /></span>
          陪伴风格与作息节律
        </h2>
        <p class="at-page-sub">
          调整互动风格、场景模式、桌宠日常、24 小时精力分布与出门检查清单。
        </p>
      </div>
      <div class="at-page-actions">
        <span v-if="saveNote" class="at-pill ok"><span class="at-dot"></span> {{ saveNote }}</span>
        <span v-if="sceneView" class="at-pill accent">{{ sceneView.label }}</span>
        <button class="wx-btn sm" @click="refreshAll" :disabled="loading">
          <UiIcon name="refresh" :size="13" /> {{ loading ? "刷新中…" : "刷新" }}
        </button>
      </div>
    </header>

    <div class="at-grid-main-side">

      <section class="at-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="sliders" :size="15" /> 陪伴风格设置</h3>
          <span v-if="sceneView" class="at-pill">
            <span class="at-dot"></span>
            {{ sceneView.suppressNonUrgent ? "已开启非紧急降噪" : "常规开口节奏" }}
          </span>
        </div>
        <p class="at-card-desc">选择预设或微调各项参数，调整回复语气、提醒力度与深夜策略。</p>

        <div v-if="presets.length" class="cdp-presets">
          <button
            v-for="p in presets"
            :key="p.id"
            type="button"
            class="wx-btn sm"
            :class="{ active: activePresetId === p.id }"
            :title="p.desc"
            @click="saveStyle({ preset: p.id })"
          >{{ p.label }}</button>
        </div>

        <div class="at-list cdp-axes">
          <div v-for="ax in AXES_META" :key="ax.key" class="at-row cdp-axis-row">
            <div class="cdp-axis-head">
              <span class="cdp-axis-name">{{ ax.label }}</span>
              <span class="at-pill at-num">{{ config.axes[ax.key] }} / 100</span>
            </div>
            <div class="cdp-slider-wrap">
              <span class="cdp-pole">{{ ax.low }}</span>
              <input
                type="range"
                min="0"
                max="100"
                class="cdp-range"
                :aria-label="ax.label"
                :value="config.axes[ax.key]"
                @change="saveStyle({ axes: { [ax.key]: Number(($event.target as HTMLInputElement).value) } })"
              />
              <span class="cdp-pole cdp-pole-right">{{ ax.high }}</span>
            </div>
          </div>
        </div>

        <div class="cdp-scene-bar">
          <label class="cdp-scene-label" for="cdp-scene-select">场景档位</label>
          <select
            id="cdp-scene-select"
            class="wx-text-in cdp-scene-select"
            :value="config.sceneMode"
            @change="saveStyle({ sceneMode: ($event.target as HTMLSelectElement).value })"
          >
            <option v-for="o in SCENE_OPTIONS" :key="o.id" :value="o.id">{{ o.label }}</option>
          </select>
          <span v-if="sceneView" class="cdp-scene-reason">依据：{{ sceneView.reason }}</span>
        </div>

        <div v-if="promptPreview" class="at-notice cdp-preview">
          <UiIcon name="sparkles" :size="14" />
          <div class="cdp-preview-body">{{ promptPreview }}</div>
        </div>
      </section>

      <div class="at-stack">
        <section class="at-card">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="heart" :size="15" /> 桌宠独立生活与天气换装</h3>
            <span class="at-pill" :class="config.independentLifeBeats ? 'ok' : ''">
              {{ config.independentLifeBeats ? "独立生活已开启" : "已暂停" }}
            </span>
          </div>

          <div class="at-list">
            <label class="at-row cdp-toggle-row">
              <div class="cdp-toggle-copy">
                <span class="cdp-toggle-title">桌宠自主日常</span>
                <span class="cdp-toggle-sub">不依赖你的操作，桌宠会按时间自行看书、休息</span>
              </div>
              <input
                type="checkbox"
                :checked="config.independentLifeBeats"
                @change="saveStyle({ independentLifeBeats: ($event.target as HTMLInputElement).checked })"
              />
            </label>
            <label class="at-row cdp-toggle-row">
              <div class="cdp-toggle-copy">
                <span class="cdp-toggle-title">气温换装灵感提示</span>
                <span class="cdp-toggle-sub">随本机天气温度变化提示春夏 / 秋冬穿搭切换</span>
              </div>
              <input
                type="checkbox"
                :checked="config.outfitWeatherNudge"
                @change="saveStyle({ outfitWeatherNudge: ($event.target as HTMLInputElement).checked })"
              />
            </label>
          </div>

          <div v-if="lifeBeat || outfitHint" class="cdp-beats-stack">
            <div v-if="lifeBeat" class="at-notice">
              <UiIcon name="coffee" :size="14" />
              <div class="cdp-beat-copy">
                <strong>此刻在：{{ lifeBeat.label }}</strong>
                <span>{{ lifeBeat.detail }}</span>
              </div>
            </div>
            <div v-if="outfitHint" class="at-notice ok">
              <UiIcon name="sun" :size="14" />
              <div class="cdp-beat-copy">
                <strong>换装灵感：{{ outfitHint.suggestion }}</strong>
                <span>{{ outfitHint.reason }}</span>
              </div>
            </div>
          </div>
        </section>

        <section class="at-card">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="compass" :size="15" /> 出门检查清单</h3>
            <span v-if="leaveCheck && !leaveCheck.privacyMasked" class="at-pill" :class="leaveCheck.hasAny ? 'accent' : 'ok'">
              {{ leaveCheck.hasAny ? `${leaveCheck.items.length} 项提醒` : "轻松出发" }}
            </span>
          </div>
          <p class="at-card-desc">在聊天里直接说「我要出门了」，桌宠也会立刻给出同一份行前清单。</p>

          <template v-if="leaveCheck">
            <div v-if="leaveCheck.privacyMasked" class="at-notice warn">
              <UiIcon name="lock" :size="14" />
              <span>隐私模式已开启，出门检查已暂停读取日程与包裹。</span>
            </div>
            <p v-else-if="!leaveCheck.hasAny" class="at-empty">{{ leaveCheck.headline }}</p>
            <div v-else class="at-list">
              <div v-for="(it, idx) in leaveCheck.items" :key="idx" class="at-row cdp-leave-row">
                <span class="at-pill accent">{{ it.badge }}</span>
                <span class="cdp-leave-text">{{ it.text }}</span>
              </div>
            </div>
          </template>
          <p v-else class="at-empty">正在读取天气、待取包裹与近期日程…</p>
        </section>
      </div>
    </div>

    <!-- 3. 24 小时精力分布 -->
    <section class="at-card">
      <div class="at-card-head">
        <div>
          <h3 class="at-card-title"><UiIcon name="activity" :size="15" /> 24 小时精力分布</h3>
          <p v-if="rhythm && !rhythm.privacyMasked" class="cdp-rhythm-sub">
            近 21 天本地样本 <span class="at-num">{{ rhythm.totalSamples }}</span> 条 ·
            高效时段：{{ formatHours(rhythm.peakHours) }}
            <template v-if="rhythm.procrastinationHours.length"> · 分心时段：{{ formatHours(rhythm.procrastinationHours) }}</template>
          </p>
        </div>
        <div class="cdp-rhythm-badges">
          <span v-if="rhythm && !rhythm.privacyMasked" class="at-pill at-mono">
            当前 {{ String(rhythm.currentHour).padStart(2, "0") }}:00
          </span>
          <span v-if="rhythm && rhythm.sleepDebtHint" class="at-pill warn">{{ rhythm.sleepDebtHint }}</span>
        </div>
      </div>

      <div v-if="!rhythm" class="at-empty">暂未加载精力节律曲线。</div>
      <div v-else-if="rhythm.privacyMasked" class="at-notice warn">
        <UiIcon name="lock" :size="14" />
        <span>隐私模式已开启，精力节律统计已自动隐藏。</span>
      </div>
      <template v-else>
        <div class="at-notice cdp-advice">
          <UiIcon name="zap" :size="14" />
          <span>{{ rhythm.currentAdvice }}</span>
        </div>

        <div class="cdp-chart" role="img" aria-label="24 小时精力节律柱状图">
          <div
            v-for="b in rhythm.hourly"
            :key="b.hour"
            class="cdp-col"
            :class="{ 'is-now': b.hour === rhythm.currentHour }"
            :title="`${String(b.hour).padStart(2, '0')}:00 · ${bandLabel(b.band)} · 活力分 ${b.focusScore} · 专注 ${b.workSamples} / 媒体 ${b.mediaSamples}`"
          >
            <div class="cdp-bar-track">
              <div
                class="cdp-bar"
                :class="`band-${b.band}`"
                :style="{ height: `${Math.max(8, b.focusScore)}%` }"
              ></div>
            </div>
            <span class="cdp-hour at-mono">{{ b.hour % 3 === 0 || b.hour === rhythm.currentHour ? String(b.hour).padStart(2, "0") : "" }}</span>
          </div>
        </div>

        <div class="cdp-legend">
          <span class="cdp-legend-item"><i class="cdp-swatch band-peak"></i> 高精力</span>
          <span class="cdp-legend-item"><i class="cdp-swatch band-steady"></i> 平稳推进</span>
          <span class="cdp-legend-item"><i class="cdp-swatch band-dip"></i> 精力低谷</span>
          <span class="cdp-legend-item"><i class="cdp-swatch band-late_night_guard"></i> 深夜保护</span>
          <span class="cdp-legend-item cdp-legend-now"><i class="cdp-now-mark"></i> 当前时段</span>
        </div>
      </template>
    </section>

    <!-- 4. 作息护栏与近期状态复盘 -->
    <WellnessReflectionSection ref="wellnessReflectionRef" :active="props.active" />
  </div>
</template>

<style scoped>
.cdp-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 12px;
}

.cdp-axes {
  margin-bottom: 12px;
}

.cdp-axis-row {
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  padding: 10px 2px;
}

.cdp-axis-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.cdp-axis-name {
  font-size: 0.84rem;
  font-weight: 600;
  color: var(--text-primary);
}

.cdp-slider-wrap {
  display: grid;
  grid-template-columns: 76px minmax(0, 1fr) 76px;
  align-items: center;
  gap: 10px;
}

.cdp-pole {
  font-size: 0.73rem;
  color: var(--text-muted);
  white-space: nowrap;
}

.cdp-pole-right {
  text-align: right;
}

.cdp-range {
  width: 100%;
  margin: 0;
  cursor: pointer;
}

.cdp-scene-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
}

.cdp-scene-label {
  font-size: 0.81rem;
  font-weight: 600;
  color: var(--text-primary);
}

.cdp-scene-select {
  flex: 0 1 190px;
  min-width: 150px;
}

.cdp-scene-reason {
  font-size: 0.76rem;
  color: var(--text-muted);
}

.cdp-preview {
  margin-top: 12px;
}

.cdp-preview-body {
  font-size: 0.78rem;
  line-height: 1.55;
  color: var(--text-secondary);
  white-space: pre-wrap;
  word-break: break-word;
}

.cdp-toggle-row {
  cursor: pointer;
  padding: 10px 2px;
}

.cdp-toggle-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.cdp-toggle-title {
  font-size: 0.84rem;
  font-weight: 580;
  color: var(--text-primary);
}

.cdp-toggle-sub {
  font-size: 0.75rem;
  color: var(--text-muted);
  line-height: 1.45;
}

.cdp-beats-stack {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cdp-beat-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.cdp-beat-copy strong {
  font-size: 0.82rem;
  font-weight: 620;
  color: var(--text-primary);
}

.cdp-beat-copy span {
  font-size: 0.77rem;
  color: var(--text-secondary);
  line-height: 1.48;
}

.cdp-leave-row {
  justify-content: flex-start;
  gap: 10px;
  padding: 9px 2px;
}

.cdp-leave-text {
  font-size: 0.83rem;
  color: var(--text-primary);
  line-height: 1.48;
}

.cdp-rhythm-sub {
  margin: 4px 0 0;
  font-size: 0.78rem;
  color: var(--text-secondary);
}

.cdp-rhythm-badges {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.cdp-advice {
  margin-bottom: 14px;
  align-items: center;
}

.cdp-chart {
  display: grid;
  grid-template-columns: repeat(24, minmax(0, 1fr));
  gap: 5px;
  padding: 10px 4px 4px;
  border-top: 1px solid var(--border-subtle);
}

.cdp-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.cdp-bar-track {
  width: 100%;
  height: 112px;
  display: flex;
  align-items: flex-end;
  padding: 2px 0 0;
  border-radius: 6px;
  background: color-mix(in srgb, var(--bg-elevated) 55%, transparent);
  transition: background 0.15s ease;
}

.cdp-col.is-now .cdp-bar-track {
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1px var(--accent-border);
}

.cdp-bar {
  width: 100%;
  border-radius: 5px 5px 2px 2px;
  opacity: 0.84;
  transition: opacity 0.15s ease, transform 0.15s ease;
}

.cdp-col:hover .cdp-bar,
.cdp-col.is-now .cdp-bar {
  opacity: 1;
}

.cdp-bar.band-peak,
.cdp-swatch.band-peak {
  background: var(--status-ok);
}

.cdp-bar.band-steady,
.cdp-swatch.band-steady {
  background: var(--accent);
}

.cdp-bar.band-dip,
.cdp-swatch.band-dip {
  background: var(--status-warn);
}

.cdp-bar.band-late_night_guard,
.cdp-swatch.band-late_night_guard {
  background: color-mix(in srgb, var(--text-muted) 56%, transparent);
}

.cdp-hour {
  font-size: 0.67rem;
  color: var(--text-muted);
  height: 14px;
  line-height: 14px;
}

.cdp-col.is-now .cdp-hour {
  color: var(--accent);
  font-weight: 700;
}

.cdp-legend {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
  font-size: 0.75rem;
  color: var(--text-secondary);
}

.cdp-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.cdp-swatch {
  width: 9px;
  height: 9px;
  border-radius: 3px;
  display: inline-block;
}

.cdp-now-mark {
  width: 9px;
  height: 9px;
  border-radius: 3px;
  display: inline-block;
  background: var(--accent-soft);
  border: 1.5px solid var(--accent);
}

.cdp-legend-now {
  margin-left: auto;
}

@media (max-width: 720px) {
  .cdp-slider-wrap {
    grid-template-columns: 62px minmax(0, 1fr) 62px;
    gap: 6px;
  }
  .cdp-chart {
    gap: 3px;
  }
  .cdp-legend-now {
    margin-left: 0;
  }
}
</style>
