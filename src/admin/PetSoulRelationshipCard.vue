<script setup lang="ts">

import { computed, onMounted, ref, watch } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";

interface RelationshipSnap {
  firstMetLabel: string;
  daysKnown: number;
  realHours: number;
  effectiveHours: number;
  speed: number;
  stageName: string;
  stageBrief: string;
  familiarity: number;
  nextStage: { name: string; hoursNeeded: number; remainingHours: number } | null;
  stages: Array<{ h: number; name: string; brief: string }>;
}

const props = defineProps<{ active: boolean }>();

const loading = ref(false);
const saving = ref(false);
const err = ref("");
const soulMarkdown = ref("");
const rel = ref<RelationshipSnap | null>(null);
const hoursDraft = ref(0);
watch(rel, (r) => {
  if (r) hoursDraft.value = Math.round(r.effectiveHours);
});

const SPEED_PRESETS = [
  { val: 0.5, label: "0.5× 慢热" },
  { val: 1, label: "1× 自然" },
  { val: 1.5, label: "1.5× 较快" },
  { val: 2, label: "2× 加速" },
  { val: 3, label: "3× 很快" },
];

const soulSections = computed(() => {
  const md = soulMarkdown.value.trim();
  if (!md) return [];
  const parts = md.split(/^##\s+/m).filter((p) => p.trim());
  const out: Array<{ title: string; body: string }> = [];
  for (const part of parts) {
    const lines = part.split(/\r?\n/);
    const title = (lines.shift() || "").trim();
    const body = lines.join("\n").trim();
    if (title && body) out.push({ title, body });
  }
  return out;
});

const progressPct = computed(() => {
  if (!rel.value) return 0;
  const maxH = rel.value.stages[rel.value.stages.length - 1]?.h || 200;
  return Math.min(100, Math.max(2, Math.round((rel.value.effectiveHours / maxH) * 100)));
});

async function refresh() {
  loading.value = true;
  err.value = "";
  try {
    const r = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/pet/soul`);
    const j = (await r.json()) as { ok?: boolean; soulMarkdown?: string; relationship?: RelationshipSnap; message?: string };
    if (!j.ok) throw new Error(j.message || "读取失败");
    soulMarkdown.value = j.soulMarkdown || "";
    rel.value = j.relationship ?? null;
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

async function setSpeed(speed: number) {
  saving.value = true;
  err.value = "";
  try {
    const r = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/pet/relationship`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ speed }),
    });
    const j = (await r.json()) as { ok?: boolean; relationship?: RelationshipSnap; message?: string };
    if (!j.ok) throw new Error(j.message || "更新失败");
    if (j.relationship) rel.value = j.relationship;
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e);
  } finally {
    saving.value = false;
  }
}

async function setEffectiveHours(effectiveHours: number) {
  saving.value = true;
  err.value = "";
  try {
    const r = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/pet/relationship`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ effectiveHours }),
    });
    const j = (await r.json()) as { ok?: boolean; relationship?: RelationshipSnap; message?: string };
    if (!j.ok) throw new Error(j.message || "更新失败");
    if (j.relationship) rel.value = j.relationship;
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e);
  } finally {
    saving.value = false;
  }
}

watch(() => props.active, (on) => { if (on) void refresh(); });
onMounted(() => { if (props.active) void refresh(); });
</script>

<template>
  <div class="soul-rel-wrap">

    <div class="sr-card">
      <div class="sr-head">
        <div>
          <h3><UiIcon name="heart" :size="15" /> 相处节奏与熟稔度</h3>
          <p class="sr-sub">按真实互动累计的熟悉程度，自然影响说话分寸与语气；你可以调整熟悉得快慢。</p>
        </div>
        <button class="sr-refresh" type="button" :disabled="loading" @click="refresh">
          {{ loading ? "读取中…" : "刷新" }}
        </button>
      </div>

      <p v-if="err" class="sr-err">{{ err }}</p>

      <template v-if="rel">
        <div class="rel-hero">
          <div class="rel-stage">
            <span class="rel-badge">{{ rel.stageName }}</span>
            <span class="rel-days">相识第 {{ rel.daysKnown }} 天（始于 {{ rel.firstMetLabel }}）</span>
          </div>
          <p class="rel-brief">{{ rel.stageBrief }}</p>

          <div class="rel-bar-track">
            <div class="rel-bar-fill" :style="{ width: progressPct + '%' }"></div>
          </div>
          <div class="rel-bar-meta">
            <span>累计真实互动 {{ rel.realHours }}h（折算 {{ rel.effectiveHours }}h · ×{{ rel.speed }}）</span>
            <span v-if="rel.nextStage">距「{{ rel.nextStage.name }}」还需 {{ rel.nextStage.remainingHours }}h</span>
            <span v-else>已达最高熟稔阶段</span>
          </div>

          <div class="rel-stages-row">
            <button
              v-for="s in rel.stages"
              :key="s.name"
              type="button"
              class="rel-step"
              :class="{ done: rel.effectiveHours >= s.h, now: rel.stageName === s.name }"
              :disabled="saving"
              :title="`点击直接切到「${s.name}」阶段（${s.h}h）`"
              @click="setEffectiveHours(s.h)"
            >
              <b>{{ s.name }}</b>
              <span>{{ s.h }}h</span>
            </button>
          </div>
        </div>

        <div class="rel-tune-row">
          <span class="rel-speed-lbl">手动调整熟稔度：</span>
          <input
            v-model.number="hoursDraft"
            type="range"
            min="0"
            max="240"
            step="5"
            class="rel-range"
            :disabled="saving"
          />
          <span class="rel-tune-val">{{ hoursDraft }}h</span>
          <button
            type="button"
            class="speed-chip on"
            :disabled="saving || Math.abs(hoursDraft - Math.round(rel.effectiveHours)) < 1"
            @click="setEffectiveHours(hoursDraft)"
          >
            应用
          </button>
        </div>

        <div class="rel-speed-row">
          <span class="rel-speed-lbl">熟悉速度：</span>
          <div class="rel-speed-chips">
            <button
              v-for="p in SPEED_PRESETS"
              :key="p.val"
              type="button"
              class="speed-chip"
              :class="{ on: Math.abs(rel.speed - p.val) < 0.05 }"
              :disabled="saving"
              @click="setSpeed(p.val)"
            >
              {{ p.label }}
            </button>
          </div>
        </div>
      </template>
    </div>

    <!-- 只读 Soul 内心档案 -->
    <div class="sr-card">
      <div class="sr-head">
        <div>
          <h3><UiIcon name="lock" :size="15" /> 当前状态（只读）</h3>
          <p class="sr-sub">由桌宠在日常反思中自行生长更新；由日常互动自动更新，此处仅作只读展示。</p>
        </div>
        <span class="ro-pill">只读</span>
      </div>

      <div v-if="soulSections.length" class="soul-grid">
        <article v-for="sec in soulSections" :key="sec.title" class="soul-tile">
          <div class="soul-tile-title">{{ sec.title }}</div>
          <div class="soul-tile-body">{{ sec.body }}</div>
        </article>
      </div>
      <p v-else class="sr-sub">暂无内心档案内容。</p>
    </div>
  </div>
</template>

<style scoped>
.soul-rel-wrap {
  display: flex;
  flex-direction: column;
  gap: 16px;
  margin-top: 18px;
}
.sr-card {
  padding: 18px 20px;
  border-radius: 16px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.sr-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.sr-head h3 {
  margin: 0;
  font-size: 15px;
  color: var(--text-primary);
}
.sr-sub {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
}
.sr-refresh {
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-size: 12px;
  cursor: pointer;
}
.ro-pill {
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 11px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  white-space: nowrap;
}
.sr-err {
  margin: 0;
  font-size: 12px;
  color: var(--status-err);
}
.rel-hero {
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.rel-stage {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.rel-badge {
  padding: 3px 11px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent);
}
.rel-days {
  font-size: 12px;
  color: var(--text-secondary);
}
.rel-brief {
  margin: 0;
  font-size: 13px;
  color: var(--text-primary);
  line-height: 1.5;
}
.rel-bar-track {
  height: 6px;
  border-radius: 999px;
  background: var(--border-subtle);
  overflow: hidden;
}
.rel-bar-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--accent);
  transition: width 0.35s cubic-bezier(0.22, 1, 0.36, 1);
}
.rel-bar-meta {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text-muted);
}
.rel-stages-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}
.rel-step {
  padding: 7px 10px;
  border-radius: 8px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  display: flex;
  justify-content: space-between;
  align-items: center;
  font: inherit;
  font-size: 11px;
  color: var(--text-muted);
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s, color 0.15s;
}
.rel-step:hover:not(:disabled) {
  border-color: var(--accent-border);
  background: var(--bg-hover);
  color: var(--text-primary);
}
.rel-step:disabled {
  opacity: 0.55;
  cursor: default;
}
.rel-tune-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.rel-range {
  flex: 1;
  min-width: 140px;
  accent-color: var(--accent);
  cursor: pointer;
}
.rel-tune-val {
  min-width: 42px;
  text-align: right;
  font-family: var(--font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
}
.rel-step.done {
  color: var(--text-secondary);
}
.rel-step.now {
  border-color: var(--accent-border);
  color: var(--text-primary);
  background: var(--accent-soft);
}
.rel-speed-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.rel-speed-lbl {
  font-size: 12px;
  color: var(--text-secondary);
}
.rel-speed-chips {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.speed-chip {
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.speed-chip:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}
.speed-chip.on {
  background: var(--cta-bg);
  color: var(--cta-ink);
  border-color: transparent;
  font-weight: 600;
}
.soul-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}
.soul-tile {
  padding: 13px 15px;
  border-radius: 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.soul-tile-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--accent);
}
.soul-tile-body {
  font-size: 13px;
  line-height: 1.55;
  color: var(--text-primary);
  white-space: pre-wrap;
}
</style>
