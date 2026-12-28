<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";

type PlaceCategory = "home" | "work" | "study" | "fitness" | "dining" | "medical" | "shopping" | "other";

interface SemanticPlaceItem {
  id: string;
  lat: number;
  lon: number;
  radiusM: number;
  label: string;
  category: PlaceCategory;
  source: "auto_night" | "auto_work" | "auto_context" | "auto_poi" | "user";
  confidence: number;
  visits: number;
  totalHours: number;
  lastSeenAt: number;
  evidence: string;
}

const props = defineProps<{ active: boolean }>();

const CATEGORY_OPTIONS: Array<{ value: PlaceCategory; label: string }> = [
  { value: "home", label: "家 / 住处" },
  { value: "work", label: "工位 / 公司" },
  { value: "study", label: "教室 / 学习" },
  { value: "fitness", label: "运动 / 健身" },
  { value: "dining", label: "餐饮 / 咖啡" },
  { value: "medical", label: "医院 / 诊所" },
  { value: "shopping", label: "商圈 / 超市" },
  { value: "other", label: "常去地点" },
];

const API_BASE = `http://127.0.0.1:${BRAIN_PORT}/api/places/semantic`;
const places = ref<SemanticPlaceItem[]>([]);
const currentPlace = ref<SemanticPlaceItem | null>(null);
const currentFix = ref<{ lat: number; lon: number; place?: string; accuracyM?: number } | null>(null);
const loading = ref(false);
const notice = ref("");
const editingId = ref<string | null>(null);
const editLabel = ref("");
const editCategory = ref<PlaceCategory>("work");
const markLabel = ref("");
const markCategory = ref<PlaceCategory>("work");

function categoryLabel(cat: PlaceCategory): string {
  return CATEGORY_OPTIONS.find((c) => c.value === cat)?.label || cat;
}

function sourceTag(src: SemanticPlaceItem["source"]): string {
  if (src === "user") return "已手动锁定";
  if (src === "auto_night") return "夜间作息识别";
  if (src === "auto_work") return "白天长驻识别";
  if (src === "auto_context") return "上下文推断";
  return "地标/频次归类";
}

function applyResp(data: {
  places?: SemanticPlaceItem[];
  current?: SemanticPlaceItem | null;
  currentFix?: { lat: number; lon: number; place?: string; accuracyM?: number } | null;
}): void {
  places.value = Array.isArray(data.places) ? data.places : [];
  currentPlace.value = data.current ?? null;
  currentFix.value = data.currentFix ?? null;
}

async function fetchPlaces(force = false): Promise<void> {
  loading.value = true;
  try {
    const res = await fetch(force ? `${API_BASE}/refresh` : API_BASE, { method: force ? "POST" : "GET" });
    const data = await res.json();
    if (data?.ok) applyResp(data);
  } catch {
    notice.value = "读取语义地点失败，请确认大脑正在运行。";
  } finally {
    loading.value = false;
  }
}

function startEdit(p: SemanticPlaceItem): void {
  editingId.value = p.id;
  editLabel.value = p.label;
  editCategory.value = p.category;
  notice.value = "";
}

async function saveEdit(p: SemanticPlaceItem): Promise<void> {
  const label = editLabel.value.trim();
  if (!label) { notice.value = "请输入地点名称。"; return; }
  loading.value = true;
  try {
    const res = await fetch(`${API_BASE}/upsert`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: p.id, lat: p.lat, lon: p.lon, label, category: editCategory.value }),
    });
    const data = await res.json();
    if (data?.ok) {
      applyResp(data);
      editingId.value = null;
      notice.value = `已纠正为「${label}」（自动归类以后不会覆盖你的选择）。`;
    } else {
      notice.value = data?.message || "保存失败。";
    }
  } catch {
    notice.value = "保存纠正失败。";
  } finally {
    loading.value = false;
  }
}

async function markCurrentLocation(): Promise<void> {
  const label = markLabel.value.trim();
  if (!label) { notice.value = "请先填一个地点名字（如 公司工位 / 家 / 健身房）。"; return; }
  loading.value = true;
  try {
    const res = await fetch(`${API_BASE}/upsert`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ useCurrent: true, label, category: markCategory.value }),
    });
    const data = await res.json();
    if (data?.ok) {
      applyResp(data);
      markLabel.value = "";
      notice.value = `已将当前位置永久标记为「${label}」。`;
    } else {
      notice.value = data?.message || "标记当前位置失败。";
    }
  } catch {
    notice.value = "标记当前位置失败。";
  } finally {
    loading.value = false;
  }
}

async function removePlace(id: string): Promise<void> {
  loading.value = true;
  try {
    const res = await fetch(`${API_BASE}/delete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const data = await res.json();
    if (data?.ok) {
      applyResp(data);
      if (editingId.value === id) editingId.value = null;
      notice.value = "已移除该地点记录。";
    }
  } catch {
    notice.value = "删除失败。";
  } finally {
    loading.value = false;
  }
}

watch(() => props.active, (on) => { if (on) void fetchPlaces(false); });
onMounted(() => { if (props.active) void fetchPlaces(false); });
</script>

<template>
  <section class="at-card sp-card">
    <div class="at-card-head">
      <div>
        <h3 class="at-card-title"><UiIcon name="map-pin" :size="15" /> 常去地点</h3>
        <p class="sp-desc">
          按夜间过夜与白天长驻纯本机自动学习，手动纠正后永久锁定，也可直接语音说「这里标成公司工位」。
        </p>
      </div>
      <button class="sp-btn" :disabled="loading" @click="fetchPlaces(true)">
        <UiIcon name="refresh" :size="13" /> 重新整理
      </button>
    </div>

    <div class="sp-now">
      <span v-if="currentPlace" class="at-pill ok">
        <UiIcon name="map-pin" :size="12" />
        此刻命中：{{ categoryLabel(currentPlace.category) }} · <b>{{ currentPlace.label }}</b>（{{ sourceTag(currentPlace.source) }}）
      </span>
      <span v-else-if="currentFix" class="at-pill">
        <UiIcon name="map-pin" :size="12" />
        此刻位置：{{ currentFix.place || "已收到手机坐标" }}（尚未归类）
      </span>
      <span v-else class="at-pill">暂无最新手机定位</span>
    </div>

    <div v-if="currentFix" class="sp-mark-row">
      <input
        v-model="markLabel"
        class="sp-input"
        maxlength="24"
        placeholder="把此刻所在位置标为…（如 公司工位 / 家 / 图书馆）"
        @keydown.enter="markCurrentLocation"
      />
      <select v-model="markCategory" class="sp-select">
        <option v-for="c in CATEGORY_OPTIONS" :key="c.value" :value="c.value">{{ c.label }}</option>
      </select>
      <button class="sp-btn primary" :disabled="loading" @click="markCurrentLocation">标记此刻</button>
    </div>

    <p v-if="notice" class="sp-notice">{{ notice }}</p>

    <div v-if="places.length" class="at-list" style="margin-top:8px">
      <div v-for="p in places" :key="p.id" class="at-row sp-row">
        <template v-if="editingId === p.id">
          <div class="sp-edit-row">
            <input v-model="editLabel" class="sp-input" maxlength="24" @keydown.enter="saveEdit(p)" />
            <select v-model="editCategory" class="sp-select">
              <option v-for="c in CATEGORY_OPTIONS" :key="c.value" :value="c.value">{{ c.label }}</option>
            </select>
            <button class="sp-btn primary" :disabled="loading" @click="saveEdit(p)">保存</button>
            <button class="sp-btn" @click="editingId = null">取消</button>
          </div>
        </template>
        <template v-else>
          <div class="sp-item-main">
            <div class="sp-item-top">
              <span class="at-pill">{{ categoryLabel(p.category) }}</span>
              <b>{{ p.label }}</b>
              <span class="at-pill" :class="{ accent: p.source === 'user' }">{{ sourceTag(p.source) }}</span>
            </div>
            <small class="sp-ev">{{ p.evidence }}</small>
          </div>
          <div class="sp-item-acts">
            <button class="sp-btn sm" :disabled="loading" @click="startEdit(p)">纠正</button>
            <button class="sp-btn danger sm" :disabled="loading" @click="removePlace(p.id)">删除</button>
          </div>
        </template>
      </div>
    </div>
    <p v-else class="at-empty">暂无常去地点记录。携带手机出行两天后会自动归类，也可在上方直接标记此刻位置。</p>
  </section>
</template>

<style scoped>
.sp-desc { margin: 4px 0 0; font-size: 0.78rem; color: var(--text-secondary); line-height: 1.5; }
.sp-now { margin-bottom: 10px; }
.sp-mark-row, .sp-edit-row { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; align-items: center; width: 100%; }
.sp-input { flex: 1; min-width: 180px; padding: 7px 10px; border-radius: 9px; border: 1px solid var(--border-subtle); background: var(--bg-input); color: var(--text-primary); font: inherit; font-size: 0.79rem; }
.sp-select { padding: 7px 10px; border-radius: 9px; border: 1px solid var(--border-subtle); background: var(--bg-input); color: var(--text-primary); font: inherit; font-size: 0.79rem; }
.sp-btn {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 6px 12px; border-radius: 9px; border: 1px solid var(--border-subtle);
  background: var(--bg-elevated); color: var(--text-primary); cursor: pointer; font: inherit; font-size: 0.78rem; font-weight: 550;
}
.sp-btn:hover:not(:disabled) { background: var(--bg-hover); }
.sp-btn.primary { background: var(--cta-bg); color: var(--cta-ink); border-color: transparent; font-weight: 600; }
.sp-btn.danger { color: var(--status-err); border-color: color-mix(in srgb, var(--status-err) 30%, transparent); }
.sp-btn.sm { padding: 4px 10px; font-size: 0.74rem; }
.sp-btn:disabled { opacity: 0.45; cursor: default; }
.sp-notice { margin: 6px 0; font-size: 0.77rem; color: var(--status-ok); }
.sp-item-main { min-width: 0; flex: 1; }
.sp-item-top { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; font-size: 0.84rem; color: var(--text-primary); }
.sp-ev { display: block; margin-top: 3px; font-size: 0.74rem; color: var(--text-muted); }
.sp-item-acts { display: flex; gap: 6px; flex: none; }
</style>
