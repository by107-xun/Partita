<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";

const props = defineProps<{ active: boolean }>();
const emit = defineEmits<{ send: [msg: unknown]; navigate: [viewId: string] }>();

interface CampaignSummary {
  id: string;
  kind: "course" | "project";
  title: string;
  teachers: string[];
  rooms: string[];
  scheduleText: string;
  openTodoCount: number;
  doneRecentCount: number;
  nearestDueLabel: string;
  groupNames: string[];
  folderPaths: string[];
  sessionCount: number;
  ranaCount: number;
  myDivisionLabel: string;
  suggestedGoal: string;
  suggestedWorkspace: string;
}

interface CampaignDetail extends CampaignSummary {
  todos: Array<{ id: number; what: string; dueLabel: string; urgent: boolean; mySlots: string[]; teammates: string[] }>;
  recentChats: Array<{ from: string; atLabel: string; text: string }>;
  recentFiles: Array<{ name: string; dir: string; fullPath: string; mtimeLabel: string }>;
  sessions: Array<{ id: string; kind: string; atLabel: string; points: string[]; questionCount: number }>;
  ranaItems: Array<{ itemKey: string; title: string; platform: string; summary: string; url: string }>;
}

interface ContinuityCard {
  id: string;
  title: string;
  stageLabel: string;
  draftSnippet: string;
  workspace: string;
  status: string;
  notes: Array<{ id: string; fromDevice: string; instruction: string; atLabel: string }>;
}

const API = `http://127.0.0.1:${BRAIN_PORT}`;
const loading = ref(false);
const privacyMasked = ref(false);
const campaigns = ref<CampaignSummary[]>([]);
const selectedId = ref("");
const detail = ref<CampaignDetail | null>(null);
const detailLoading = ref(false);
const handoffGoal = ref("");
const handoffWorkspace = ref("");
const handoffMsg = ref("");
const query = ref("");

const continuityCards = ref<ContinuityCard[]>([]);
const revDrafts = reactive<Record<string, string>>({});
const contMsg = ref("");
const contErr = ref(false);

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return campaigns.value;
  return campaigns.value.filter(
    (c) =>
      c.title.toLowerCase().includes(q)
      || c.teachers.some((t) => t.toLowerCase().includes(q))
      || c.groupNames.some((g) => g.toLowerCase().includes(q)),
  );
});

const kpiStats = computed(() => {
  const openTodos = campaigns.value.reduce((acc, c) => acc + c.openTodoCount, 0);
  const groups = new Set(campaigns.value.flatMap((c) => c.groupNames)).size;
  const folders = new Set(campaigns.value.flatMap((c) => c.folderPaths)).size;
  return {
    total: campaigns.value.length,
    courses: campaigns.value.filter((c) => c.kind === "course").length,
    projects: campaigns.value.filter((c) => c.kind === "project").length,
    openTodos,
    groups,
    folders,
    continuity: continuityCards.value.length,
  };
});

async function loadCampaigns() {
  loading.value = true;
  try {
    const r = await fetch(`${API}/api/campaigns`);
    const d = (await r.json()) as { privacyMasked?: boolean; campaigns?: CampaignSummary[] };
    privacyMasked.value = Boolean(d.privacyMasked);
    campaigns.value = Array.isArray(d.campaigns) ? d.campaigns : [];
    if (!selectedId.value && campaigns.value.length) {
      void selectCampaign(campaigns.value[0].id);
    } else if (selectedId.value && !campaigns.value.some((c) => c.id === selectedId.value)) {
      selectedId.value = campaigns.value[0]?.id ?? "";
      if (selectedId.value) void selectCampaign(selectedId.value);
      else detail.value = null;
    }
  } catch {  } finally {
    loading.value = false;
  }
}

async function selectCampaign(id: string) {
  selectedId.value = id;
  detailLoading.value = true;
  handoffMsg.value = "";
  try {
    const r = await fetch(`${API}/api/campaigns/detail?id=${encodeURIComponent(id)}`);
    const d = (await r.json()) as { ok?: boolean; detail?: CampaignDetail };
    if (d.ok && d.detail) {
      detail.value = d.detail;
      handoffGoal.value = d.detail.suggestedGoal;
      handoffWorkspace.value = d.detail.suggestedWorkspace;
    }
  } catch {  } finally {
    detailLoading.value = false;
  }
}

async function sendToHelper() {
  const goal = handoffGoal.value.trim();
  if (!goal) return;
  const ws = handoffWorkspace.value.trim();
  const prompt = ws ? `帮我推进这个课题任务：${goal}（优先看目录：${ws}）` : `帮我推进这个课题任务：${goal}`;
  emit("send", { type: "user_message", payload: { text: prompt } });
  handoffMsg.value = "已提交助手处理，并同步到跨端续改列表。";
  try {
    await fetch(`${API}/api/continuity/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: detail.value?.title ? `${detail.value.title} · 帮办推进` : goal.slice(0, 32),
        stageLabel: "已从课程与课题页发起",
        draftSnippet: goal,
        workspace: ws,
      }),
    });
    void loadContinuity();
  } catch {  }
}

async function loadContinuity() {
  try {
    const r = await fetch(`${API}/api/continuity/cards`);
    const d = (await r.json()) as { cards?: ContinuityCard[] };
    continuityCards.value = Array.isArray(d.cards) ? d.cards : [];
  } catch {  }
}

async function submitRevision(cardId: string) {
  const text = (revDrafts[cardId] || "").trim();
  if (!text) return;
  contErr.value = false;
  try {
    const r = await fetch(`${API}/api/continuity/revise`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cardId, instruction: text, fromDevice: "pc" }),
    });
    const d = (await r.json()) as { ok?: boolean; error?: string };
    if (d.ok) {
      revDrafts[cardId] = "";
      contMsg.value = "已追加改稿批注，电脑与手机端同步可见。";
      void loadContinuity();
    } else {
      contErr.value = true;
      contMsg.value = d.error || "批注失败";
    }
  } catch {
    contErr.value = true;
    contMsg.value = "未能连接本机大脑，批注未保存。";
  }
}

async function resolveCard(cardId: string) {
  try {
    await fetch(`${API}/api/continuity/resolve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cardId }),
    });
    void loadContinuity();
  } catch {  }
}

function deviceLabel(dev: string): string {
  if (dev === "pc") return "电脑";
  if (dev === "phone") return "手机";
  if (dev === "watch") return "手表";
  return dev;
}

function folderBaseName(fullPath: string): string {
  return fullPath.split(/[\\/]/).filter(Boolean).pop() || fullPath;
}

function refreshAll() {
  void loadCampaigns();
  void loadContinuity();
}

watch(() => props.active, (on) => {
  if (on) refreshAll();
});
onMounted(() => {
  if (props.active) refreshAll();
});
</script>

<template>
  <div class="at-page" v-show="props.active">
    <header class="at-page-head">
      <div class="at-page-title-group">
        
        <h2 class="at-page-title">
          <span class="at-ic-badge accent"><UiIcon name="briefcase" :size="16" /></span>
          课程与课题
        </h2>
        <p class="at-page-sub">
          汇总每门课程与项目的待办、相关群聊、本地文件、课堂录音与收藏资料，支持手机和电脑接续修改。
        </p>
      </div>
      <div class="at-page-actions">
        <button class="wx-btn sm" @click="emit('navigate', 'taskdesk')">
          <UiIcon name="compass" :size="13" /> 任务工作台
        </button>
        <button class="wx-btn sm" @click="refreshAll" :disabled="loading">
          <UiIcon name="refresh" :size="13" /> {{ loading ? "刷新中…" : "刷新" }}
        </button>
      </div>
    </header>

    <div v-if="privacyMasked" class="at-notice warn">
      <UiIcon name="lock" :size="15" />
      <span>隐私模式已开启，已暂停读取课表、群聊与本地文件。</span>
    </div>

    <template v-else>
      <div class="at-kpi-strip">
        <div class="at-kpi">
          <span class="at-kpi-label"><UiIcon name="layers" :size="13" /> 进行中</span>
          <strong class="at-kpi-val">{{ kpiStats.total }}</strong>
          <span class="at-kpi-sub">课程 {{ kpiStats.courses }} · 课题 {{ kpiStats.projects }}</span>
        </div>
        <div class="at-kpi">
          <span class="at-kpi-label"><UiIcon name="check-circle" :size="13" /> 未完成待办</span>
          <strong class="at-kpi-val" :class="kpiStats.openTodos > 0 ? 'warn' : 'ok'">{{ kpiStats.openTodos }}</strong>
          <span class="at-kpi-sub">跨来源汇总</span>
        </div>
        <div class="at-kpi">
          <span class="at-kpi-label"><UiIcon name="folder" :size="13" /> 关联来源</span>
          <strong class="at-kpi-val">{{ kpiStats.groups + kpiStats.folders }}</strong>
          <span class="at-kpi-sub">微信群 {{ kpiStats.groups }} · 本地目录 {{ kpiStats.folders }}</span>
        </div>
        <div class="at-kpi">
          <span class="at-kpi-label"><UiIcon name="smartphone" :size="13" /> 跨端续改</span>
          <strong class="at-kpi-val">{{ kpiStats.continuity }}</strong>
          <span class="at-kpi-sub">电脑与手机同步修改</span>
        </div>
      </div>

      <div class="cmp-layout">

        <aside class="at-card cmp-rail">
          <div class="wx-search-wrap cmp-search">
            <UiIcon name="search" :size="14" />
            <input v-model="query" class="cmp-search-input" placeholder="筛课程 / 老师 / 群名…" />
          </div>

          <p v-if="!filtered.length" class="at-empty">暂无已索引的课程或课题。</p>
          <div v-else class="cmp-list" role="listbox" aria-label="课题与课程列表">
            <button
              v-for="c in filtered"
              :key="c.id"
              type="button"
              role="option"
              :aria-selected="selectedId === c.id"
              class="cmp-item"
              :class="{ 'is-active': selectedId === c.id }"
              @click="selectCampaign(c.id)"
            >
              <div class="cmp-item-top">
                <span class="at-pill" :class="c.kind === 'course' ? 'accent' : ''">{{ c.kind === "course" ? "课程" : "课题" }}</span>
                <span class="cmp-item-title">{{ c.title }}</span>
                <span v-if="c.openTodoCount > 0" class="cmp-item-count">{{ c.openTodoCount }}</span>
              </div>
              <div class="cmp-item-meta">
                <span>群 {{ c.groupNames.length }} · 目录 {{ c.folderPaths.length }}</span>
                <span v-if="c.nearestDueLabel" class="cmp-item-due">{{ c.nearestDueLabel }}</span>
              </div>
              <div v-if="c.myDivisionLabel" class="cmp-item-division">
                <UiIcon name="user" :size="11" />
                <span>我的分工：{{ c.myDivisionLabel }}</span>
              </div>
            </button>
          </div>
        </aside>

        <section class="cmp-main">
          <div v-if="detailLoading" class="at-card at-empty">正在聚合该课题全部线索…</div>
          <div v-else-if="!detail" class="at-card at-empty">从左侧选择一门课程或课题，查看单屏聚合面板。</div>

          <template v-else>

            <section class="at-card">
              <div class="cmp-hero">
                <div class="cmp-hero-info">
                  <div class="cmp-hero-title-row">
                    <span class="at-pill" :class="detail.kind === 'course' ? 'accent' : ''">{{ detail.kind === "course" ? "课程" : "课题" }}</span>
                    <h3 class="cmp-hero-title">{{ detail.title }}</h3>
                  </div>
                  <p class="cmp-hero-meta">
                    <span v-if="detail.teachers.length">任课 / 负责：{{ detail.teachers.join("、") }}</span>
                    <span v-if="detail.rooms.length">地点：{{ detail.rooms.join("、") }}</span>
                    <span v-if="detail.scheduleText">{{ detail.scheduleText }}</span>
                  </p>
                  <div v-if="detail.myDivisionLabel" class="cmp-hero-tags">
                    <span class="at-pill accent"><UiIcon name="user" :size="12" /> 我的分工：{{ detail.myDivisionLabel }}</span>
                  </div>
                </div>
                <div class="cmp-hero-sources" v-if="detail.groupNames.length || detail.folderPaths.length">
                  <span v-for="g in detail.groupNames" :key="g" class="at-pill">
                    <UiIcon name="message-circle" :size="11" /> {{ g }}
                  </span>
                  <span v-for="f in detail.folderPaths" :key="f" class="at-pill" :title="f">
                    <UiIcon name="folder" :size="11" /> {{ folderBaseName(f) }}
                  </span>
                </div>
              </div>

              <div class="cmp-handoff">
                <div class="cmp-handoff-head">
                  <span class="cmp-handoff-label"><UiIcon name="send" :size="13" /> 交给助手继续推进</span>
                  <span class="cmp-handoff-sub">外出时可在手机上继续补充修改</span>
                </div>
                <div class="cmp-handoff-form">
                  <input v-model="handoffGoal" class="wx-text-in" placeholder="推进目标说明…" />
                  <div class="cmp-handoff-row">
                    <input v-model="handoffWorkspace" class="wx-text-in" placeholder="关联本机工作目录（可选）" />
                    <button class="wx-btn sm primary" :disabled="!handoffGoal.trim()" @click="sendToHelper">
                      <UiIcon name="zap" :size="13" /> 交给帮办推进
                    </button>
                  </div>
                </div>
                <div v-if="handoffMsg" class="at-notice ok cmp-feedback">
                  <UiIcon name="check-circle" :size="14" />
                  <span>{{ handoffMsg }}</span>
                  <button class="wx-btn sm cmp-feedback-link" @click="emit('navigate', 'chat')">去聊天查看</button>
                </div>
              </div>
            </section>

            <div class="at-grid-2">

              <section class="at-card">
                <div class="at-card-head">
                  <h4 class="at-card-title"><UiIcon name="check-circle" :size="15" /> 未完成待办与分工</h4>
                  <span class="at-pill" :class="detail.todos.length ? 'warn' : 'ok'">
                    待办 {{ detail.todos.length }} · 近30天完成 {{ detail.doneRecentCount }}
                  </span>
                </div>
                <p v-if="!detail.todos.length" class="at-empty">当前无未完成待办。</p>
                <div v-else class="at-list">
                  <div v-for="t in detail.todos" :key="t.id" class="at-row cmp-clue-row">
                    <div class="cmp-clue-main">
                      <span class="cmp-clue-text" :class="{ 'is-urgent': t.urgent }">{{ t.what }}</span>
                      <span class="cmp-clue-meta">
                        {{ t.dueLabel }}
                        <template v-if="t.mySlots.length"> · 我负责：{{ t.mySlots.join("、") }}</template>
                      </span>
                    </div>
                    <span v-if="t.urgent" class="at-pill warn">临近</span>
                  </div>
                </div>
              </section>

              <!-- 关联目录近期文件 -->
              <section class="at-card">
                <div class="at-card-head">
                  <h4 class="at-card-title"><UiIcon name="folder" :size="15" /> 关联目录近期文件</h4>
                  <span class="at-pill">{{ detail.recentFiles.length }} 份</span>
                </div>
                <p v-if="!detail.recentFiles.length" class="at-empty">暂无命中文件，可在「文件」页扩扫对应目录。</p>
                <div v-else class="at-list">
                  <div v-for="f in detail.recentFiles.slice(0, 6)" :key="f.fullPath" class="at-row at-row-hover cmp-file-row" :title="f.fullPath">
                    <span class="cmp-file-name">
                      <UiIcon name="file-text" :size="13" />
                      <span class="cmp-ellipsis">{{ f.name }}</span>
                    </span>
                    <span class="cmp-clue-meta at-mono">{{ f.mtimeLabel }}</span>
                  </div>
                </div>
              </section>

              <!-- 关联微信群聊要点 -->
              <section class="at-card">
                <div class="at-card-head">
                  <h4 class="at-card-title"><UiIcon name="message-circle" :size="15" /> 关联群聊近期要点</h4>
                  <span class="at-pill">{{ detail.recentChats.length }} 条</span>
                </div>
                <p v-if="!detail.recentChats.length" class="at-empty">近 21 天暂无关联群聊要点。</p>
                <div v-else class="at-list">
                  <div v-for="(c, idx) in detail.recentChats.slice(0, 6)" :key="idx" class="at-row cmp-clue-row">
                    <div class="cmp-clue-main">
                      <span class="cmp-clue-meta">{{ c.atLabel }} · {{ c.from }}</span>
                      <span class="cmp-clue-text">{{ c.text }}</span>
                    </div>
                  </div>
                </div>
              </section>

              <!-- 课堂录音与 Rana 关联 -->
              <section class="at-card">
                <div class="at-card-head">
                  <h4 class="at-card-title"><UiIcon name="graduation" :size="15" /> 课堂录音与 Rana 资料</h4>
                  <span class="at-pill">录音 {{ detail.sessions.length }} · 收藏 {{ detail.ranaItems.length }}</span>
                </div>
                <p v-if="!detail.sessions.length && !detail.ranaItems.length" class="at-empty">暂无关联录音或 Rana 收藏。</p>
                <div v-else class="at-list">
                  <div v-for="s in detail.sessions.slice(0, 3)" :key="s.id" class="at-row cmp-clue-row">
                    <div class="cmp-clue-main">
                      <span class="cmp-clue-meta">{{ s.atLabel }} · {{ s.kind }} · 问题 {{ s.questionCount }}</span>
                      <span v-for="(p, pi) in s.points.slice(0, 2)" :key="pi" class="cmp-clue-text">{{ p }}</span>
                    </div>
                  </div>
                  <div v-for="r in detail.ranaItems.slice(0, 3)" :key="r.itemKey" class="at-row cmp-clue-row">
                    <div class="cmp-clue-main">
                      <a :href="r.url" target="_blank" rel="noopener" class="cmp-rana-link">
                        <span>{{ r.title }}</span>
                        <UiIcon name="external-link" :size="11" />
                      </a>
                      <span v-if="r.summary" class="cmp-clue-meta">{{ r.summary }}</span>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          </template>

          <!-- 跨端任务接力（PC ↔ 手机/手表无缝改稿） -->
          <section class="at-card">
            <div class="at-card-head">
              <h4 class="at-card-title"><UiIcon name="smartphone" :size="15" /> 跨端续改</h4>
              <span class="at-pill">{{ continuityCards.length }} 张进行中</span>
            </div>
            <p class="at-card-desc">外出时在手机发「继续改稿：…」会自动归入对应草稿，回到电脑可继续修改。</p>

            <div v-if="contMsg" class="at-notice cmp-cont-notice" :class="contErr ? 'err' : 'ok'">
              <UiIcon :name="contErr ? 'alert-triangle' : 'check-circle'" :size="14" />
              <span>{{ contMsg }}</span>
            </div>

            <p v-if="!continuityCards.length" class="at-empty">当前没有跨端续改草稿。</p>
            <div v-else class="at-list">
              <div v-for="card in continuityCards" :key="card.id" class="at-row cmp-cont-row">
                <div class="cmp-cont-top">
                  <div class="cmp-cont-title-wrap">
                    <strong class="cmp-cont-title">{{ card.title }}</strong>
                    <span class="at-pill accent">{{ card.stageLabel }}</span>
                  </div>
                  <button class="wx-btn sm" @click="resolveCard(card.id)">
                    <UiIcon name="check" :size="12" /> 标记完结
                  </button>
                </div>
                <p v-if="card.draftSnippet" class="cmp-cont-snippet">{{ card.draftSnippet }}</p>
                <div v-if="card.notes.length" class="cmp-notes">
                  <div v-for="n in card.notes" :key="n.id" class="cmp-note-line">
                    <span class="at-pill">{{ deviceLabel(n.fromDevice) }} · {{ n.atLabel }}</span>
                    <span class="cmp-note-text">{{ n.instruction }}</span>
                  </div>
                </div>
                <div class="cmp-rev-row">
                  <input
                    v-model="revDrafts[card.id]"
                    class="wx-text-in"
                    placeholder="补充改稿批注（例如：把第三段改短点）…"
                    @keyup.enter="submitRevision(card.id)"
                  />
                  <button class="wx-btn sm" :disabled="!(revDrafts[card.id] || '').trim()" @click="submitRevision(card.id)">
                    <UiIcon name="plus" :size="12" /> 追加批注
                  </button>
                </div>
              </div>
            </div>
          </section>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.cmp-layout {
  display: grid;
  grid-template-columns: 292px minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}

.cmp-rail {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  position: sticky;
  top: 12px;
}

.cmp-search {
  min-width: 0;
  width: 100%;
  box-sizing: border-box;
}

.cmp-search-input {
  flex: 1;
  min-width: 0;
  border: none !important;
  background: transparent !important;
  padding: 0 !important;
  box-shadow: none !important;
  color: var(--text-primary);
  font: inherit;
  font-size: 0.8rem;
}

.cmp-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: calc(100vh - 280px);
  overflow-y: auto;
  padding-right: 2px;
}

.cmp-item {
  width: 100%;
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 10px 11px;
  border-radius: 10px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
}

.cmp-item:hover {
  background: var(--bg-hover);
  border-color: var(--border-subtle);
}

.cmp-item.is-active {
  background: linear-gradient(90deg, var(--accent-soft) 0%, var(--bg-elevated) 92%);
  border-color: var(--accent-border);
  box-shadow: inset 2.5px 0 0 var(--accent);
}

.cmp-item-top {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-width: 0;
}

.cmp-item-title {
  flex: 1;
  min-width: 0;
  font-size: 0.86rem;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cmp-item-count {
  font-size: 0.72rem;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  padding: 1px 7px;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--status-warn) 14%, transparent);
  color: var(--status-warn);
  border: 1px solid color-mix(in srgb, var(--status-warn) 32%, transparent);
  flex-shrink: 0;
}

.cmp-item-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 0.74rem;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.cmp-item-due {
  color: var(--status-warn);
  font-weight: 550;
  white-space: nowrap;
}

.cmp-item-division {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 0.74rem;
  color: var(--accent);
  line-height: 1.35;
}

.cmp-main {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.cmp-hero {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.cmp-hero-info {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.cmp-hero-title-row {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
}

.cmp-hero-title {
  margin: 0;
  font-size: 1.12rem;
  font-weight: 660;
  letter-spacing: -0.02em;
  color: var(--text-primary);
}

.cmp-hero-meta {
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.cmp-hero-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 2px;
}

.cmp-hero-sources {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: flex-end;
  max-width: 420px;
}

.cmp-handoff {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.cmp-handoff-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.cmp-handoff-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.82rem;
  font-weight: 620;
  color: var(--text-primary);
}

.cmp-handoff-sub {
  font-size: 0.74rem;
  color: var(--text-muted);
}

.cmp-handoff-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cmp-handoff-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.cmp-feedback {
  align-items: center;
}

.cmp-feedback-link {
  margin-left: auto;
}

.cmp-clue-row {
  align-items: flex-start;
  padding: 10px 2px;
}

.cmp-clue-main {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1;
}

.cmp-clue-text {
  font-size: 0.83rem;
  line-height: 1.5;
  color: var(--text-primary);
  word-break: break-word;
}

.cmp-clue-text.is-urgent {
  color: var(--status-warn);
  font-weight: 600;
}

.cmp-clue-meta {
  font-size: 0.74rem;
  color: var(--text-muted);
  line-height: 1.45;
  font-variant-numeric: tabular-nums;
}

.cmp-file-row {
  padding: 9px 4px;
}

.cmp-file-name {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1;
  font-size: 0.82rem;
  color: var(--text-primary);
}

.cmp-ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cmp-rana-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 0.83rem;
  font-weight: 580;
  color: var(--accent);
  text-decoration: none;
}

.cmp-rana-link:hover {
  text-decoration: underline;
}

.cmp-cont-notice {
  margin-bottom: 10px;
  align-items: center;
}

.cmp-cont-row {
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  padding: 13px 2px;
}

.cmp-cont-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.cmp-cont-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.cmp-cont-title {
  font-size: 0.88rem;
  font-weight: 620;
  color: var(--text-primary);
}

.cmp-cont-snippet {
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.5;
  color: var(--text-secondary);
}

.cmp-notes {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-left: 10px;
  border-left: 2px solid var(--border-subtle);
}

.cmp-note-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.cmp-note-text {
  font-size: 0.81rem;
  color: var(--text-primary);
}

.cmp-rev-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

@media (max-width: 960px) {
  .cmp-layout {
    grid-template-columns: 1fr;
  }
  .cmp-rail {
    position: static;
  }
  .cmp-list {
    max-height: 260px;
  }
  .cmp-hero-sources {
    justify-content: flex-start;
    max-width: none;
  }
}
</style>
