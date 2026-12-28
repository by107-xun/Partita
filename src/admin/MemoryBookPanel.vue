<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from "vue";
import { BRAIN_PORT, type MemoryEpisode, type MemoryFact, type MemoryRule, type ServerToClient, type StarFieldStar } from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";
import type { SkyHighlightRange } from "./MemorySkyView.vue";
import { emoIcon, fmtDateTime, fmtTime } from "./adminFormatters";

const MemorySkyView = defineAsyncComponent(() => import("./MemorySkyView.vue"));

const props = defineProps<{
  connected: boolean;
  active: boolean;
  memoryFacts: MemoryFact[];
  episodes: MemoryEpisode[];
  memoryRules: MemoryRule[];
}>();
const emit = defineEmits<{ send: [msg: unknown] }>();
function wsSend(msg: unknown) { emit("send", msg); }

const starFieldStars = ref<StarFieldStar[]>([]);
const skySelectedEpisode = ref<MemoryEpisode | null>(null);
const skyRelatedStars = ref<{ id: number; shared: string }[]>([]);
const skyHighlightRange = ref<SkyHighlightRange | null>(null);

function loadStarField() {
  wsSend({ type: "get_star_field" });
}
function handleSkySelectStar(id: number) {
  skySelectedEpisode.value = props.episodes.find((e) => e.id === id) ?? null;
  skyRelatedStars.value = [];
  wsSend({ type: "get_episode_brief", payload: { id } });
  wsSend({ type: "get_related_stars", payload: { id } });
}
function openSkyRange(range: SkyHighlightRange) {
  skyHighlightRange.value = range;
  loadStarField();
}
function openSkyFullscreen() {
  window.open("/rain.html", "_blank", "noopener");
}

const memArchiveTab = ref<"facts" | "episodes" | "rules" | "graph">("facts");
const memArchiveOpen = ref(false);
const memArchiveQuery = ref("");

const memCtrlMap = ref<Record<string, { mode: "pinned" | "normal" | "faded"; why: string }>>({});
const memCtrlBusy = ref(false);
function memCtrlKey(kind: "fact" | "episode", id: number): string { return `${kind}:${id}`; }
function memCtrlMode(kind: "fact" | "episode", id: number): "pinned" | "normal" | "faded" {
  return memCtrlMap.value[memCtrlKey(kind, id)]?.mode ?? "normal";
}
function memCtrlWhy(kind: "fact" | "episode", id: number): string {
  return memCtrlMap.value[memCtrlKey(kind, id)]?.why ?? "";
}
async function loadMemoryTransparency() {
  try {
    const r = await fetch(`${GRAPH_API}/api/memory/transparency`);
    const d = (await r.json()) as {
      ok?: boolean;
      facts?: Array<{ id: number; control: "pinned" | "normal" | "faded"; whyRemembered: string }>;
      episodes?: Array<{ id: number; control: "pinned" | "normal" | "faded"; whyRemembered: string }>;
    };
    if (!d.ok) return;
    const next: Record<string, { mode: "pinned" | "normal" | "faded"; why: string }> = {};
    for (const f of d.facts ?? []) next[memCtrlKey("fact", f.id)] = { mode: f.control, why: f.whyRemembered };
    for (const e of d.episodes ?? []) next[memCtrlKey("episode", e.id)] = { mode: e.control, why: e.whyRemembered };
    memCtrlMap.value = next;
  } catch {  }
}
async function setMemoryControlMode(kind: "fact" | "episode", id: number, mode: "pinned" | "normal" | "faded") {
  memCtrlBusy.value = true;
  try {
    const r = await fetch(`${GRAPH_API}/api/memory/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, id, mode }),
    });
    const d = (await r.json()) as {
      ok?: boolean;
      facts?: Array<{ id: number; control: "pinned" | "normal" | "faded"; whyRemembered: string }>;
      episodes?: Array<{ id: number; control: "pinned" | "normal" | "faded"; whyRemembered: string }>;
    };
    if (d.ok) {
      const next: Record<string, { mode: "pinned" | "normal" | "faded"; why: string }> = {};
      for (const f of d.facts ?? []) next[memCtrlKey("fact", f.id)] = { mode: f.control, why: f.whyRemembered };
      for (const e of d.episodes ?? []) next[memCtrlKey("episode", e.id)] = { mode: e.control, why: e.whyRemembered };
      memCtrlMap.value = next;
    }
  } catch {  } finally {
    memCtrlBusy.value = false;
  }
}
const secondBrainExportUrl = `http://127.0.0.1:${BRAIN_PORT}/api/export/second-brain.zip`;
const soulSnapshotMdUrl = `http://127.0.0.1:${BRAIN_PORT}/api/memory/soul-snapshot?format=md&download=1`;
const soulSnapshotJsonUrl = `http://127.0.0.1:${BRAIN_PORT}/api/memory/soul-snapshot?format=json&download=1`;

interface GraphEntityView {
  id: number;
  kind: string;
  canonicalName: string;
  aliases: string[];
}
interface GraphEdgeView {
  id: number;
  subjectName: string;
  subjectKind: string;
  predicate: string;
  objectName: string;
  validFrom: number;
  validTo: number | null;
  invalidatedAt: number | null;
  sourceChannel: string;
  confidence: number;
}
const GRAPH_API = `http://127.0.0.1:${BRAIN_PORT}`;
const graphLoading = ref(false);
const graphPrivacyMasked = ref(false);
const graphCounts = ref({ entities: 0, active: 0, historical: 0 });
const graphEntities = ref<GraphEntityView[]>([]);
const graphEdges = ref<GraphEdgeView[]>([]);
const graphShowHistory = ref(true);
const newGraphSubj = ref("主人");
const newGraphPred = ref("lives_in");
const newGraphObj = ref("");
const graphNotice = ref("");

const GRAPH_PRED_LABELS: Record<string, string> = {
  lives_in: "住在",
  works_at: "就职于",
  studies_at: "就读于",
  major_in: "专业是",
  relationship_to_owner: "关系",
  likes: "喜欢",
  dislikes: "不喜欢/避雷",
  allergic_to: "过敏/忌口",
  works_on: "推进项目",
  related_to: "关联",
};

async function loadEntityGraph() {
  graphLoading.value = true;
  try {
    const r = await fetch(`${GRAPH_API}/api/memory/entity-graph`);
    const d = (await r.json()) as {
      ok?: boolean;
      privacyMasked?: boolean;
      entityCount?: number;
      activeEdgeCount?: number;
      historicalEdgeCount?: number;
      entities?: GraphEntityView[];
      recentEdges?: GraphEdgeView[];
    };
    if (d.ok) {
      graphPrivacyMasked.value = Boolean(d.privacyMasked);
      graphCounts.value = {
        entities: d.entityCount ?? 0,
        active: d.activeEdgeCount ?? 0,
        historical: d.historicalEdgeCount ?? 0,
      };
      graphEntities.value = d.entities ?? [];
      graphEdges.value = d.recentEdges ?? [];
    }
  } catch {  } finally {
    graphLoading.value = false;
  }
}

async function addGraphFact() {
  const obj = newGraphObj.value.trim();
  if (!obj) return;
  const subj = newGraphSubj.value.trim() || "主人";
  graphNotice.value = "";
  try {
    const r = await fetch(`${GRAPH_API}/api/memory/entity-graph/assert`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        subjectKind: subj === "主人" ? "owner" : "person",
        subjectName: subj,
        predicate: newGraphPred.value,
        objectName: obj,
      }),
    });
    const d = (await r.json()) as {
      ok?: boolean;
      result?: { supersededEdgeIds?: number[]; deduplicated?: boolean };
      entityCount?: number;
      activeEdgeCount?: number;
      historicalEdgeCount?: number;
      entities?: GraphEntityView[];
      recentEdges?: GraphEdgeView[];
    };
    if (d.ok) {
      newGraphObj.value = "";
      graphCounts.value = {
        entities: d.entityCount ?? graphCounts.value.entities,
        active: d.activeEdgeCount ?? graphCounts.value.active,
        historical: d.historicalEdgeCount ?? graphCounts.value.historical,
      };
      if (d.entities) graphEntities.value = d.entities;
      if (d.recentEdges) graphEdges.value = d.recentEdges;
      const sup = d.result?.supersededEdgeIds?.length ?? 0;
      graphNotice.value = sup > 0 ? `已写入新事实并自动将 ${sup} 条旧冲突事实归入历史时间线` : d.result?.deduplicated ? "已有相同事实，已提升置信度" : "已写入实体图谱";
    }
  } catch {  }
}

async function revokeGraphEdge(edgeId: number) {
  try {
    const r = await fetch(`${GRAPH_API}/api/memory/entity-graph/invalidate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ edgeId }),
    });
    const d = (await r.json()) as {
      ok?: boolean;
      entityCount?: number;
      activeEdgeCount?: number;
      historicalEdgeCount?: number;
      entities?: GraphEntityView[];
      recentEdges?: GraphEdgeView[];
    };
    if (d.ok) {
      graphCounts.value = {
        entities: d.entityCount ?? graphCounts.value.entities,
        active: d.activeEdgeCount ?? graphCounts.value.active,
        historical: d.historicalEdgeCount ?? graphCounts.value.historical,
      };
      if (d.entities) graphEntities.value = d.entities;
      if (d.recentEdges) graphEdges.value = d.recentEdges;
    }
  } catch {  }
}

const filteredGraphEdges = computed(() => {
  const q = memArchiveQuery.value.trim().toLowerCase();
  return graphEdges.value.filter((e) => {
    if (!graphShowHistory.value && e.invalidatedAt) return false;
    if (!q) return true;
    const predText = GRAPH_PRED_LABELS[e.predicate] || e.predicate;
    return `${e.subjectName} ${predText} ${e.objectName} ${e.sourceChannel}`.toLowerCase().includes(q);
  });
});

watch(memArchiveTab, (tab) => {
  if (tab === "graph") void loadEntityGraph();
});
const filteredMemFacts = computed(() => {
  const q = memArchiveQuery.value.trim().toLowerCase();
  if (!q) return props.memoryFacts;
  return props.memoryFacts.filter((f) => f.content.toLowerCase().includes(q) || f.category.toLowerCase().includes(q));
});
const filteredMemEpisodes = computed(() => {
  const q = memArchiveQuery.value.trim().toLowerCase();
  if (!q) return props.episodes;
  return props.episodes.filter((e) =>
    e.content.toLowerCase().includes(q)
    || (e.self_gist || "").toLowerCase().includes(q)
    || (e.entities || "").toLowerCase().includes(q),
  );
});
const filteredMemRules = computed(() => {
  const q = memArchiveQuery.value.trim().toLowerCase();
  if (!q) return props.memoryRules;
  return props.memoryRules.filter((r) => r.topic.toLowerCase().includes(q) || r.content.toLowerCase().includes(q));
});

const newMemCat = ref("喜好");
const newMemText = ref("");
const newRuleTopic = ref("");
const newRuleContent = ref("");
const newRuleScope = ref<"long" | "short">("long");

function deleteMemory(id: number) { wsSend({ type: "delete_memory", payload: { id } }); }
function addMemory() {
  const content = newMemText.value.trim();
  if (!content) return;
  wsSend({ type: "add_memory", payload: { category: newMemCat.value.trim() || "其他", content } });
  newMemText.value = "";
}
function saveMemoryEdit(f: MemoryFact) {
  wsSend({ type: "edit_memory", payload: { id: f.id, category: f.category.trim() || "其他", content: f.content.trim() } });
}

function deleteEpisode(id: number) { wsSend({ type: "delete_episode", payload: { id } }); }
function deleteRule(id: number) { wsSend({ type: "delete_rule", payload: { id } }); }
function addRule() {
  const topic = newRuleTopic.value.trim();
  const content = newRuleContent.value.trim();
  if (!topic || !content) return;
  wsSend({ type: "add_rule", payload: { topic, content, source: "manual", scope: newRuleScope.value } });
  newRuleTopic.value = "";
  newRuleContent.value = "";
}
function saveRuleEdit(r: MemoryRule) {
  const topic = r.topic.trim();
  const content = r.content.trim();
  if (!topic || !content) return;
  wsSend({ type: "edit_rule", payload: { id: r.id, topic, content, source: r.source || "manual", scope: r.scope === "short" ? "short" : "long" } });
}
function toggleRuleScope(r: MemoryRule) {
  const nextScope: "long" | "short" = r.scope === "short" ? "long" : "short";
  r.scope = nextScope;
  saveRuleEdit(r);
}
function ruleScopeLabel(r: MemoryRule): string {
  if (r.scope !== "short") return "长期";
  if (!r.expires_at) return "短期";
  const leftMs = Date.parse(r.expires_at) - Date.now();
  if (!Number.isFinite(leftMs) || leftMs <= 0) return "短期 · 将过期";
  const hrs = Math.max(1, Math.ceil(leftMs / 3600_000));
  return `短期 · 剩${hrs}h`;
}
function reflectNow() { wsSend({ type: "reflect_now" }); }
function episodeTimeTitle(e: MemoryEpisode) {
  const parts = [`记录于 ${fmtDateTime(e.created_at)}`];
  if (e.happened_at) parts.unshift(`实际发生于 ${fmtDateTime(e.happened_at)}`);
  if (e.time_note) parts.push(e.time_note);
  return parts.join("｜");
}
function episodeTimeText(e: MemoryEpisode) {
  if (e.happened_at) return `发生 ${fmtTime(e.happened_at)}`;
  if (e.time_note) return e.time_note;
  return fmtTime(e.created_at);
}

watch(() => props.active, (on) => {
  if (on) {
    loadStarField();
    void loadMemoryTransparency();
  }
});

function handleMessage(msg: ServerToClient) {
  if (msg.type === "episode_list") {
    if (props.active) loadStarField();
  } else if (msg.type === "star_field") {
    starFieldStars.value = msg.payload.stars;
  } else if (msg.type === "episode_brief") {
    skySelectedEpisode.value = msg.payload.episode;
  } else if (msg.type === "related_stars") {
    skyRelatedStars.value = msg.payload.related;
  }
}

defineExpose({ handleMessage, loadStarField, openSkyRange });
</script>

<template>

      <MemorySkyView
        v-if="props.active"
        :stars="starFieldStars"
        :episodes="episodes"
        :selected-episode="skySelectedEpisode"
        :related-ids="skyRelatedStars"
        :highlight-range="skyHighlightRange"
        :connected="connected"
        @select-star="handleSkySelectStar"
        @clear-highlight="skyHighlightRange = null"
        @open-fullscreen="openSkyFullscreen"
        @delete-episode="deleteEpisode"
      />

      <section class="at-card mem-archive" v-show="props.active">
        <div class="mem-archive-bar">
          <button type="button" class="mem-archive-toggle" @click="memArchiveOpen = !memArchiveOpen">
            <span class="mem-archive-title"><UiIcon name="archive" :size="14" /> 记忆档案柜</span>
            <span class="mem-archive-sum">画像 {{ memoryFacts.length }} · 经历 {{ episodes.length }} · 规则 {{ memoryRules.length }}</span>
            <span class="mem-archive-chev">
              {{ memArchiveOpen ? "收起" : "展开查看 / 编辑" }}
              <UiIcon :name="memArchiveOpen ? 'chevron-down' : 'chevron-right'" :size="13" />
            </span>
          </button>
          <div class="mem-archive-actions">
            <a :href="soulSnapshotMdUrl" download class="wx-btn sm" title="导出人设、关系、图谱与近期记录（Markdown，自动剔除密钥）">
              <UiIcon name="sparkles" :size="13" /> 导出记忆文档 (.md)
            </a>
            <a :href="soulSnapshotJsonUrl" download class="wx-btn sm" title="导出完整记忆备份（JSON），方便迁移">
              <UiIcon name="download" :size="13" /> 导出记忆备份 (.json)
            </a>
            <a :href="secondBrainExportUrl" download class="wx-btn sm" title="导出 Markdown 笔记包，可直接导入 Obsidian">
              <UiIcon name="download" :size="13" /> 导出 Obsidian 笔记
            </a>
            <a href="/rain.html" target="_blank" rel="noopener" class="mem-sky-link"><UiIcon name="sparkles" :size="13" /> 打开全屏回忆星空 <UiIcon name="external-link" :size="12" /></a>
          </div>
        </div>

        <div v-if="memArchiveOpen" class="mem-archive-body">
          <div class="mem-archive-tabs">
            <nav class="at-seg" role="tablist">
              <button type="button" class="at-seg-btn" :class="{ on: memArchiveTab === 'facts' }" @click="memArchiveTab = 'facts'">
                它记住的你 <span class="at-seg-count">{{ memoryFacts.length }}</span>
              </button>
              <button type="button" class="at-seg-btn" :class="{ on: memArchiveTab === 'episodes' }" @click="memArchiveTab = 'episodes'">
                发生过的事 <span class="at-seg-count">{{ episodes.length }}</span>
              </button>
              <button type="button" class="at-seg-btn" :class="{ on: memArchiveTab === 'rules' }" @click="memArchiveTab = 'rules'">
                规则库 <span class="at-seg-count">{{ memoryRules.length }}</span>
              </button>
              <button type="button" class="at-seg-btn" :class="{ on: memArchiveTab === 'graph' }" @click="memArchiveTab = 'graph'">
                实体图谱 <span class="at-seg-count">{{ graphCounts.active }}</span>
              </button>
            </nav>
            <div class="mem-archive-tools">
              <input v-model="memArchiveQuery" class="mem-search-in" placeholder="搜索记忆内容…" />
              <button v-if="memArchiveTab === 'episodes'" class="reflect-btn" @click="reflectNow" title="把在不同日子反复提到的升成长期画像"><UiIcon name="sparkles" :size="13" /> 整理归档</button>
            </div>
          </div>

          <div v-if="memArchiveTab === 'facts'">
            <p class="hint">关于你的稳定事实，点内容可直接修改，回车或失焦自动保存。</p>
            <div class="mem-list">
              <p v-if="filteredMemFacts.length === 0" class="placeholder">暂无匹配记录</p>
              <div
                v-for="f in filteredMemFacts"
                :key="f.id"
                class="mem-item"
                :class="{ 'is-faded': memCtrlMode('fact', f.id) === 'faded', 'is-pinned': memCtrlMode('fact', f.id) === 'pinned' }"
                :title="memCtrlWhy('fact', f.id)"
              >
                <input class="mem-cat" v-model="f.category" @change="saveMemoryEdit(f)" title="分类" />
                <input class="mem-content" v-model="f.content" @change="saveMemoryEdit(f)" title="点这里直接改，改完回车或点别处保存" />
                <span class="mem-time" :title="memCtrlWhy('fact', f.id) || ('记于 ' + f.created_at)">{{ f.updated_at?.slice(0, 10) }}</span>
                <div class="mem-ctrl-group">
                  <button
                    class="wx-btn sm"
                    :class="{ active: memCtrlMode('fact', f.id) === 'pinned' }"
                    :disabled="memCtrlBusy"
                    :title="memCtrlMode('fact', f.id) === 'pinned' ? '已置顶保留（点击取消）' : '置顶保留（不会淡化）'"
                    @click="setMemoryControlMode('fact', f.id, memCtrlMode('fact', f.id) === 'pinned' ? 'normal' : 'pinned')"
                  >
                    <UiIcon name="pin" :size="12" />
                    <span v-if="memCtrlMode('fact', f.id) === 'pinned'">已锁</span>
                  </button>
                  <button
                    class="wx-btn sm"
                    :disabled="memCtrlBusy"
                    :title="memCtrlMode('fact', f.id) === 'faded' ? '已淡化（点击恢复正常召回）' : '降低提及频率（仍保留记录）'"
                    @click="setMemoryControlMode('fact', f.id, memCtrlMode('fact', f.id) === 'faded' ? 'normal' : 'faded')"
                  >
                    <UiIcon :name="memCtrlMode('fact', f.id) === 'faded' ? 'rotate-ccw' : 'eye-off'" :size="12" />
                    {{ memCtrlMode('fact', f.id) === 'faded' ? '恢复' : '淡化' }}
                  </button>
                  <button class="mem-del" @click="deleteMemory(f.id)" title="删掉这条"><UiIcon name="trash" :size="13" /></button>
                </div>
              </div>
            </div>
            <div class="mem-add">
              <input class="add-cat" v-model="newMemCat" placeholder="分类" />
              <input class="add-content" v-model="newMemText" @keyup.enter="addMemory" placeholder="手动加一条关于你的事，回车或点＋…" />
              <button class="add-btn" @click="addMemory" title="加进去">＋ 加一条</button>
            </div>
          </div>

          <div v-else-if="memArchiveTab === 'episodes'">
            <p class="hint">按时间倒序记录的情景记忆，重要的会经整理归档进入长期画像，判错的可直接删除。</p>
            <div class="epi-list">
              <p v-if="filteredMemEpisodes.length === 0" class="placeholder">暂无匹配记录</p>
              <div
                v-for="e in filteredMemEpisodes"
                :key="e.id"
                class="epi-item"
                :class="{ 'is-faded': memCtrlMode('episode', e.id) === 'faded', 'is-pinned': memCtrlMode('episode', e.id) === 'pinned' }"
              >
                <span class="epi-emo" :title="e.emotion">{{ emoIcon(e.emotion) }}</span>
                <div class="epi-mid">
                  <div class="epi-content">
                    <span v-if="e.kind && e.kind.startsWith('自我')" class="epi-self" :title="e.kind === '自我念想' ? '它一闪而过的闲想/感想' : '它自己值得记的事/牵挂/承诺'">{{ e.kind === '自我念想' ? '念想' : '自我' }}</span>{{ e.content }}
                  </div>
                  <div v-if="e.self_gist" class="epi-gist" title="它当时的表态/承诺/推荐">我：{{ e.self_gist }}</div>
                  <div class="epi-meta">
                    <span class="epi-type">{{ e.type }}</span>
                    <span class="epi-star" :title="'重要性 ' + e.importance">{{ '★'.repeat(e.importance) }}</span>
                    <span v-if="e.entities" class="epi-ent">{{ e.entities }}</span>
                    <span class="epi-time" :title="episodeTimeTitle(e)">{{ episodeTimeText(e) }}</span>
                    <span v-if="memCtrlWhy('episode', e.id)" class="epi-ent" :title="memCtrlWhy('episode', e.id)">{{ memCtrlWhy('episode', e.id) }}</span>
                  </div>
                </div>
                <div class="mem-ctrl-group">
                  <button
                    class="wx-btn sm"
                    :class="{ active: memCtrlMode('episode', e.id) === 'pinned' }"
                    :disabled="memCtrlBusy"
                    :title="memCtrlMode('episode', e.id) === 'pinned' ? '取消锁死' : '锁死永不遗忘'"
                    @click="setMemoryControlMode('episode', e.id, memCtrlMode('episode', e.id) === 'pinned' ? 'normal' : 'pinned')"
                  >
                    <UiIcon name="pin" :size="12" />
                    <span v-if="memCtrlMode('episode', e.id) === 'pinned'">已锁</span>
                  </button>
                  <button
                    class="wx-btn sm"
                    :disabled="memCtrlBusy"
                    :title="memCtrlMode('episode', e.id) === 'faded' ? '恢复正常召回' : '一键淡化'"
                    @click="setMemoryControlMode('episode', e.id, memCtrlMode('episode', e.id) === 'faded' ? 'normal' : 'faded')"
                  >
                    <UiIcon :name="memCtrlMode('episode', e.id) === 'faded' ? 'rotate-ccw' : 'eye-off'" :size="12" />
                    {{ memCtrlMode('episode', e.id) === 'faded' ? '恢复' : '淡化' }}
                  </button>
                  <button class="mem-del" @click="deleteEpisode(e.id)" title="删掉这条"><UiIcon name="trash" :size="13" /></button>
                </div>
              </div>
            </div>
          </div>

          <div v-else-if="memArchiveTab === 'rules'">
            <p class="hint">长期规则保存游戏玩法、赛制、相处原则等稳定规矩；短期规则（默认 24 小时过期）用于当前阶段性任务的操作约定，按主题严格召回且自动去重。</p>
            <div class="rule-list">
              <p v-if="filteredMemRules.length === 0" class="placeholder">还没有规则。</p>
              <div class="rule-row rule-head">
                <span>对象</span><span>规则</span><span>时效 / 来源</span><span></span>
              </div>
              <div v-for="r in filteredMemRules" :key="r.id" class="rule-row" :class="{ 'is-short': r.scope === 'short' }">
                <input v-model="r.topic" @change="saveRuleEdit(r)" title="规则对应的游戏/比赛/任务场景" />
                <textarea v-model="r.content" rows="2" @change="saveRuleEdit(r)" title="规则内容"></textarea>
                <div class="rule-meta">
                  <button
                    type="button"
                    class="rule-scope-btn"
                    :class="r.scope === 'short' ? 'short' : 'long'"
                    @click="toggleRuleScope(r)"
                    :title="r.scope === 'short' ? '点击转为长期规则（不再过期）' : '点击设为短期规则（24h 后自动清理）'"
                  >{{ ruleScopeLabel(r) }}</button>
                  <span>{{ r.source }} · 更新 {{ fmtTime(r.updated_at) }}</span>
                  <span :title="'最近召回 ' + fmtDateTime(r.last_used)">最近使用 {{ fmtTime(r.last_used) }}</span>
                </div>
                <button class="mem-del" @click="deleteRule(r.id)" title="删掉这条规则"><UiIcon name="trash" :size="13" /></button>
              </div>
              <div class="rule-row rule-add">
                <input v-model="newRuleTopic" placeholder="例如：无畏契约 / 我的世界 / 当前表格整理" />
                <textarea v-model="newRuleContent" rows="2" placeholder="写下这套玩法、赛制或短期操作约定" @keyup.ctrl.enter="addRule"></textarea>
                <select v-model="newRuleScope" class="rule-scope-sel" title="选择长期或短期规则">
                  <option value="long">长期规则</option>
                  <option value="short">短期规则（24h）</option>
                </select>
                <button class="add-btn" @click="addRule" title="加入规则库">加入</button>
              </div>
            </div>
          </div>

          <div v-else>
            <div class="mem-graph-head">
              <p class="hint" style="margin:0">
                关系图谱：{{ graphCounts.entities }} 个对象 · {{ graphCounts.active }} 条有效记录 · {{ graphCounts.historical }} 条历史记录。
              </p>
              <div class="mem-graph-tools">
                <label class="mem-graph-check">
                  <input type="checkbox" v-model="graphShowHistory" /> 显示历史更替
                </label>
                <button type="button" class="wx-btn sm" @click="loadEntityGraph" :disabled="graphLoading">
                  <UiIcon name="refresh" :size="12" /> {{ graphLoading ? "加载中…" : "刷新图谱" }}
                </button>
              </div>
            </div>
            <div v-if="graphPrivacyMasked" class="at-notice warn">
              <UiIcon name="lock" :size="14" />
              <span>隐私模式开启中，实体图谱已自动遮蔽。</span>
            </div>
            <template v-else>
              <div v-if="graphEntities.length" class="mem-graph-entities">
                <span
                  v-for="ent in graphEntities.slice(0, 24)"
                  :key="ent.id"
                  class="at-pill accent"
                  :title="ent.aliases.length ? '别名：' + ent.aliases.join(' / ') : ent.kind"
                >
                  {{ ent.canonicalName }}<small v-if="ent.aliases.length" class="mem-graph-alias"> ({{ ent.aliases.slice(0, 2).join("/") }})</small>
                </span>
              </div>
              <div class="mem-list">
                <p v-if="filteredGraphEdges.length === 0" class="placeholder">暂无匹配实体事实，可在下方手动添加或通过日常对话/地点标记自动沉淀。</p>
                <div
                  v-for="e in filteredGraphEdges"
                  :key="e.id"
                  class="mem-item"
                  :class="{ 'is-superseded': Boolean(e.invalidatedAt) }"
                >
                  <span class="mem-graph-subj">{{ e.subjectName }}</span>
                  <span class="at-pill">{{ GRAPH_PRED_LABELS[e.predicate] || e.predicate }}</span>
                  <span class="mem-graph-obj">{{ e.objectName }}</span>
                  <span class="mem-time" :title="'来源：' + e.sourceChannel">{{ e.invalidatedAt ? "已更替" : "有效" }} · {{ new Date(e.validFrom).toISOString().slice(0, 10) }}</span>
                  <button v-if="!e.invalidatedAt" class="mem-del" @click="revokeGraphEdge(e.id)" title="撤回此事实（保留历史轨迹）">撤回</button>
                </div>
              </div>
              <div v-if="graphNotice" class="at-notice ok mem-graph-notice">
                <UiIcon name="check-circle" :size="14" />
                <span>{{ graphNotice }}</span>
              </div>
              <div class="mem-add" style="margin-top:8px">
                <input class="add-cat" v-model="newGraphSubj" placeholder="主体（默认主人）" />
                <select v-model="newGraphPred" class="rule-scope-sel" style="max-width:130px">
                  <option value="lives_in">住在</option>
                  <option value="works_at">就职于</option>
                  <option value="studies_at">就读于</option>
                  <option value="major_in">专业是</option>
                  <option value="relationship_to_owner">与你的关系</option>
                  <option value="likes">喜欢</option>
                  <option value="dislikes">不喜欢/避雷</option>
                  <option value="allergic_to">过敏/忌口</option>
                  <option value="works_on">正在推进</option>
                </select>
                <input class="add-content" v-model="newGraphObj" @keyup.enter="addGraphFact" placeholder="目标值/实体名，回车写入图谱…" />
                <button class="add-btn" @click="addGraphFact">＋ 写入</button>
              </div>
            </template>
          </div>
        </div>
      </section>
</template>

<style scoped>
.mem-archive-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.mem-ctrl-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.mem-item.is-faded,
.epi-item.is-faded {
  opacity: 0.54;
}

.mem-item.is-pinned {
  border-left: 2px solid var(--accent);
  padding-left: 8px;
}

.epi-item.is-pinned {
  box-shadow: inset 2.5px 0 0 var(--accent);
}

.mem-graph-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.mem-graph-tools {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
}

.mem-graph-check {
  font-size: 0.78rem;
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
}

.mem-graph-entities {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}

.mem-graph-alias {
  opacity: 0.72;
}

.mem-item.is-superseded {
  opacity: 0.52;
  text-decoration: line-through;
}

.mem-graph-subj {
  font-size: 0.81rem;
  font-weight: 600;
  min-width: 58px;
  color: var(--text-primary);
}

.mem-graph-obj {
  flex: 1;
  min-width: 0;
  font-size: 0.81rem;
  color: var(--text-primary);
}

.mem-graph-notice {
  margin: 8px 0;
  align-items: center;
}
</style>
