<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";

type MatterCategory = "duty" | "work" | "study" | "project" | "life" | "other";

interface MatterScheduleSlot {
  weekday?: number;
  startHm?: string;
  endHm?: string;
  period?: "morning" | "afternoon" | "evening";
  flexible?: boolean;
}

interface MatterCardItem {
  id: string;
  name: string;
  category: MatterCategory;
  aliases: string[];
  schedules: MatterScheduleSlot[];
  places: string[];
  people: string[];
  responsibilities: string[];
  outcomes: string[];
  source: "timetable_seed" | "auto_learned" | "user";
  evidence: string[];
  confidence: number;
}

const props = defineProps<{ active: boolean }>();

const API_BASE = `http://127.0.0.1:${BRAIN_PORT}/api/matters`;
const WEEKDAY = ["日", "一", "二", "三", "四", "五", "六"];
const CAT_OPTIONS: Array<{ value: MatterCategory; label: string }> = [
  { value: "duty", label: "值班 / 岗位" },
  { value: "work", label: "办公 / 科研" },
  { value: "study", label: "课程 / 学习" },
  { value: "project", label: "项目 / 例会" },
  { value: "life", label: "生活常驻" },
  { value: "other", label: "其他" },
];

const cards = ref<MatterCardItem[]>([]);
const loading = ref(false);
const notice = ref("");
const adding = ref(false);
const editingId = ref<string | null>(null);

const formName = ref("");
const formCategory = ref<MatterCategory>("duty");
const formAliases = ref("");
const formPlaces = ref("");
const formPeople = ref("");
const formResp = ref("");
const formOutcomes = ref("");
const formSchedules = ref<MatterScheduleSlot[]>([]);

function catLabel(cat: MatterCategory): string {
  return CAT_OPTIONS.find((c) => c.value === cat)?.label || cat;
}

function fmtSchedules(list: MatterScheduleSlot[]): string {
  if (!list.length) return "未设固定时间";
  return list
    .map((s) => (s.flexible ? "按需不固定" : `${typeof s.weekday === "number" ? `周${WEEKDAY[s.weekday % 7]}` : ""}${s.startHm || ""}${s.endHm ? `-${s.endHm}` : ""}`))
    .filter(Boolean)
    .join(" / ");
}

function splitCsv(s: string): string[] {
  return s.split(/[，,、/\s]+/).map((x) => x.trim()).filter((x) => x.length >= 2);
}

async function fetchCards(force = false): Promise<void> {
  loading.value = true;
  try {
    const res = await fetch(force ? `${API_BASE}/refresh` : API_BASE, { method: force ? "POST" : "GET" });
    const data = await res.json();
    if (data?.ok && Array.isArray(data.cards)) cards.value = data.cards;
  } catch {
    notice.value = "读取事项档案失败，请确认大脑正在运行。";
  } finally {
    loading.value = false;
  }
}

function openCreate(): void {
  editingId.value = null;
  adding.value = true;
  formName.value = "";
  formCategory.value = "duty";
  formAliases.value = "";
  formPlaces.value = "";
  formPeople.value = "";
  formResp.value = "";
  formOutcomes.value = "";
  formSchedules.value = [{ flexible: true }];
}

function startEdit(c: MatterCardItem): void {
  adding.value = false;
  editingId.value = c.id;
  formName.value = c.name;
  formCategory.value = c.category;
  formAliases.value = c.aliases.join("、");
  formPlaces.value = c.places.join("、");
  formPeople.value = c.people.join("、");
  formResp.value = c.responsibilities.join("、");
  formOutcomes.value = c.outcomes.join("、");
  formSchedules.value = c.schedules.map((s) => ({ ...s }));
}

function closeForm(): void {
  adding.value = false;
  editingId.value = null;
}

async function saveForm(): Promise<void> {
  const name = formName.value.trim();
  if (!name) return;
  loading.value = true;
  try {
    const res = await fetch(`${API_BASE}/upsert`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(editingId.value ? { id: editingId.value } : {}),
        name,
        category: formCategory.value,
        aliases: splitCsv(formAliases.value),
        places: splitCsv(formPlaces.value),
        people: splitCsv(formPeople.value),
        responsibilities: splitCsv(formResp.value),
        outcomes: splitCsv(formOutcomes.value),
        schedules: formSchedules.value,
      }),
    });
    const data = await res.json();
    if (data?.ok && Array.isArray(data.cards)) {
      cards.value = data.cards;
      notice.value = `已锁定事项档案「${name}」，自动刷新不会覆盖。`;
      closeForm();
    } else {
      notice.value = data?.message || "保存失败。";
    }
  } catch {
    notice.value = "保存事项档案失败。";
  } finally {
    loading.value = false;
  }
}

async function removeCard(id: string): Promise<void> {
  loading.value = true;
  try {
    const res = await fetch(`${API_BASE}/delete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const data = await res.json();
    if (data?.ok && Array.isArray(data.cards)) {
      cards.value = data.cards;
      if (editingId.value === id) editingId.value = null;
      notice.value = "已删除该事项档案。";
    }
  } catch {
    notice.value = "删除失败。";
  } finally {
    loading.value = false;
  }
}

watch(() => props.active, (on) => { if (on) void fetchCards(false); });
onMounted(() => { if (props.active) void fetchCards(false); });
</script>

<template>
  <section class="at-card mc-card">
    <div class="at-card-head">
      <div>
        <h3 class="at-card-title"><UiIcon name="layers" :size="15" /> 固定事项档案（区分同名不同事）</h3>
        <p class="mc-desc">
          区分名称相同但地点、时间或职责不同的固定事务，帮助准确归类待办。
        </p>
      </div>
      <div class="mc-head-acts">
        <button class="mc-btn" :disabled="loading" @click="fetchCards(true)">
          <UiIcon name="refresh" :size="13" /> 重新学习
        </button>
        <button class="mc-btn primary" :disabled="loading" @click="openCreate">+ 新增事项</button>
      </div>
    </div>

    <div v-if="adding || editingId" class="mc-form">
      <div class="mc-form-row">
        <input v-model="formName" class="mc-input" maxlength="28" placeholder="规范名称（如：辅导员学生助理 / 课题组工位值班）" />
        <select v-model="formCategory" class="mc-select">
          <option v-for="c in CAT_OPTIONS" :key="c.value" :value="c.value">{{ c.label }}</option>
        </select>
      </div>
      <div class="mc-form-row">
        <input v-model="formAliases" class="mc-input" placeholder="口语别名（逗号/顿号隔开，如：值班、坐班）" />
        <input v-model="formPlaces" class="mc-input" placeholder="地点/楼栋（如：东楼130、课题组工位）" />
      </div>
      <div class="mc-form-row">
        <input v-model="formPeople" class="mc-input" placeholder="关联人物/角色（如：导员、师兄、课题组）" />
        <input v-model="formOutcomes" class="mc-input" placeholder="成果/报酬/标志（如：240、勤工补贴、学分）" />
      </div>
      <div class="mc-form-row">
        <input v-model="formResp" class="mc-input" placeholder="职责/工作内容（如：处理日常事务、跑跑腿、支持师兄工作）" />
      </div>
      <div class="mc-form-acts">
        <button class="mc-btn primary" :disabled="loading" @click="saveForm">保存并锁定</button>
        <button class="mc-btn" @click="closeForm">取消</button>
      </div>
    </div>

    <div v-if="notice" class="at-notice ok mc-notice">
      <UiIcon name="check-circle" :size="14" />
      <span>{{ notice }}</span>
    </div>

    <div v-if="cards.length" class="at-list" style="margin-top:8px">
      <div v-for="c in cards" :key="c.id" class="at-row mc-row">
        <div class="mc-main">
          <div class="mc-top">
            <span class="at-pill">{{ catLabel(c.category) }}</span>
            <b>{{ c.name }}</b>
            <span class="at-pill" :class="{ accent: c.source === 'user' }">
              {{ c.source === "user" ? "已手动锁定" : c.source === "timetable_seed" ? "课表+聊天学习" : "跨源聚类" }}
            </span>
          </div>
          <div class="mc-facets">
            <span><b>时间</b> {{ fmtSchedules(c.schedules) }}</span>
            <span v-if="c.places.length"><b>地点</b> {{ c.places.join(" / ") }}</span>
            <span v-if="c.people.length"><b>人物</b> {{ c.people.join(" / ") }}</span>
            <span v-if="c.responsibilities.length"><b>内容</b> {{ c.responsibilities.slice(0, 4).join("、") }}</span>
            <span v-if="c.outcomes.length"><b>成果/报酬</b> {{ c.outcomes.join(" / ") }}</span>
          </div>
        </div>
        <div class="mc-acts">
          <button class="mc-btn sm" :disabled="loading" @click="startEdit(c)">编辑</button>
          <button class="mc-btn danger sm" :disabled="loading" @click="removeCard(c.id)">删除</button>
        </div>
      </div>
    </div>
    <p v-else class="at-empty">暂无事项档案。导入课表或正常聊天后会自动学习，也可点右上角「新增事项」直接定义。</p>
  </section>
</template>

<style scoped>
.mc-desc { margin: 4px 0 0; font-size: 0.78rem; color: var(--text-secondary); line-height: 1.5; }
.mc-head-acts { display: flex; gap: 6px; flex: none; }
.mc-form { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; margin: 8px 0; border-radius: 10px; border: 1px solid var(--border-subtle); background: var(--bg-elevated); }
.mc-form-row { display: flex; flex-wrap: wrap; gap: 8px; }
.mc-form-acts { display: flex; gap: 8px; justify-content: flex-end; }
.mc-input { flex: 1; min-width: 180px; padding: 7px 10px; border-radius: 9px; border: 1px solid var(--border-subtle); background: var(--bg-input); color: var(--text-primary); font: inherit; font-size: 0.78rem; }
.mc-select { padding: 7px 10px; border-radius: 9px; border: 1px solid var(--border-subtle); background: var(--bg-input); color: var(--text-primary); font: inherit; font-size: 0.78rem; }
.mc-btn {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 6px 12px; border-radius: 9px; border: 1px solid var(--border-subtle);
  background: var(--bg-elevated); color: var(--text-primary); cursor: pointer; font: inherit; font-size: 0.77rem; font-weight: 550;
}
.mc-btn:hover:not(:disabled) { background: var(--bg-hover); }
.mc-btn.primary { background: var(--cta-bg); color: var(--cta-ink); border-color: transparent; font-weight: 600; }
.mc-btn.danger { color: var(--status-err); border-color: color-mix(in srgb, var(--status-err) 30%, transparent); }
.mc-btn.sm { padding: 4px 10px; font-size: 0.73rem; }
.mc-btn:disabled { opacity: 0.45; cursor: default; }
.mc-notice { margin: 6px 0 8px; }
.mc-row { align-items: flex-start; gap: 10px; }
.mc-main { min-width: 0; flex: 1; }
.mc-top { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; font-size: 0.84rem; color: var(--text-primary); }
.mc-facets { display: flex; flex-wrap: wrap; gap: 6px 12px; margin-top: 5px; font-size: 0.74rem; color: var(--text-secondary); }
.mc-facets b { color: var(--text-muted); font-weight: 600; margin-right: 3px; }
.mc-acts { display: flex; gap: 6px; flex: none; }
</style>
