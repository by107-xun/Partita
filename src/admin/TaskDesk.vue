<script setup lang="ts">

import { computed, onMounted, onBeforeUnmount, ref, watch } from "vue";
import type { ClientToServer, DeskTask, ServerToClient, TaskDeskResponse } from "../../shared/protocol";
import ScanBatchCard from "./ScanBatchCard.vue";
import UiIcon from "../components/UiIcon.vue";

const props = defineProps<{ connected: boolean; initialId: string }>();
const emit = defineEmits<{
  select: [id: string];
  send: [msg: ClientToServer];
}>();
const scanCard = ref<InstanceType<typeof ScanBatchCard> | null>(null);
type Reply = TaskDeskResponse["payload"];
const tasks = ref<DeskTask[]>([]),
  id = ref(""),
  detail = ref<Reply>(),
  error = ref(""),
  loaded = ref(false);
const loading = ref(false),
  submitting = ref(false),
  filter = ref("");
const drafts = ref<Record<string, string>>({});
const task = computed(() => tasks.value.find((t) => t.id === id.value));
const visible = computed(() =>
  tasks.value.filter((t) => t.title.toLowerCase().includes(filter.value.trim().toLowerCase())),
);
const baseKey = computed(() => JSON.stringify([id.value, detail.value?.file]));
const prompt = computed({
  get: () => drafts.value[baseKey.value] || "",
  set: (s: string) => {
    drafts.value[baseKey.value] = s;
  },
});
const pending = computed(() => detail.value?.turns?.some((t) => ["queued", "running"].includes(t.state)));
const canSend = computed(
  () =>
    props.connected &&
    !loading.value &&
    !submitting.value &&
    !pending.value &&
    !detail.value?.hold &&
    !!detail.value?.digest &&
    !!detail.value.preview &&
    !!prompt.value.trim(),
);
const stages: Record<string, string> = {
  assigned: "已交办",
  closed: "已完结",
  ready: "待交付",
  review: "待核对",
  waiting: "等材料",
  queued: "起草中",
  paused: "已暂停",
  audit: "复核中",
  followup: "等回复",
};
const states = { queued: "已排队", running: "修改中", done: "已生成", failed: "未完成" };
let catalogReq = "",
  detailReq = "",
  historyReq = "",
  submitReq = "",
  followToken = "",
  submittedKey = "",
  submittedText = "",
  timer: ReturnType<typeof setInterval>;
const stamp = (at: number) =>
  new Date(at).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
function catalog() {
  if (!props.connected) return;
  catalogReq = crypto.randomUUID();
  emit("send", { type: "task_desk", payload: { request: catalogReq } });
}
function read(file?: string, background = false) {
  if (!id.value || !props.connected) return;
  detailReq = crypto.randomUUID();
  historyReq = background ? detailReq : "";
  if (!background) loading.value = true;
  emit("send", {
    type: "task_desk",
    payload: { request: detailReq, id: id.value, file, historyOnly: background },
  });
}
function pick(next: string) {
  id.value = next;
  emit("select", next);
  detail.value = undefined;
  error.value = "";
  followToken = "";
  loading.value = false;
  if (next) read();
}
function choose(file: string) {
  followToken = "";
  error.value = "";
  read(file);
}
function submit() {
  if (!canSend.value || !detail.value) return;
  submittedKey = baseKey.value;
  submittedText = prompt.value;
  submitting.value = true;
  error.value = "";
  followToken = crypto.randomUUID();
  submitReq = crypto.randomUUID();
  emit("send", {
    type: "task_desk",
    payload: {
      request: submitReq,
      id: id.value,
      file: detail.value.file,
      revise: { token: followToken, instruction: submittedText, digest: detail.value.digest! },
    },
  });
}
function resume() {
  const hold = detail.value?.hold;
  if (!props.connected || !hold || loading.value) return;
  detailReq = crypto.randomUUID();
  loading.value = true;
  emit("send", {type:"task_desk",payload:{request:detailReq,id:id.value,resume:hold.token}});
}
function receive(r: Reply) {
  if (r.request === catalogReq) {
    if (r.error) {
      error.value = r.error;
      return;
    }
    tasks.value = r.tasks || [];
    loaded.value = true;
    const next = tasks.value.find((t) => t.id === (id.value || props.initialId))?.id || tasks.value[0]?.id || "";
    if (next !== id.value) pick(next);
    else if (next && !detail.value) read();
    return;
  }
  const ack = r.request === submitReq;
  if (ack) {
    submitting.value = false;
    submitReq = "";
    if (!r.error && drafts.value[submittedKey] === submittedText) delete drafts.value[submittedKey];
  }
  if (r.id !== id.value || (!ack && r.request !== detailReq)) return;
  loading.value = false;
  if (r.error) {
    error.value = r.error;
    if (ack) followToken = "";
    return;
  }
  error.value = "";
  if (r.request === historyReq && r.file && detail.value?.file !== r.file) {
    read(r.file);
    return;
  }
  detail.value =
    r.request === historyReq && r.file === detail.value?.file && r.file
      ? { ...detail.value, ...r, hold: r.hold }
      : r;
  const done = r.turns?.find((t) => t.token === followToken && t.state === "done");
  if (done) {
    followToken = "";
    if (done.result !== r.file) read(done.result);
  }
}
function handleScanMessage(m: ServerToClient) {
  scanCard.value?.handleMessage(m);
}
defineExpose({ receive, handleScanMessage });
function refresh() {
  error.value = "";
  catalog();
  if (id.value) read();
}
watch(
  () => props.connected,
  (on) => {
    if (on) refresh();
    else {
      submitting.value = false;
      loading.value = false;
    }
  },
);
onMounted(() => {
  catalog();
  let ticks = 0;
  timer = setInterval(() => {
    if (!props.connected || loading.value || submitting.value) return;
    if (++ticks % 5 === 0) catalog();
    if (id.value && ((pending.value && !detail.value?.hold) || ticks % 5 === 0)) read(detail.value?.file, true);
  }, 2000);
});
onBeforeUnmount(() => clearInterval(timer));
</script>
<template>
  <div class="at-page td-page" aria-label="任务工作台">
    <header class="at-page-head">
      <div class="at-page-title-group">
        
        <h2 class="at-page-title">
          <span class="at-ic-badge accent"><UiIcon name="briefcase" :size="16" /></span>
          任务工作台
        </h2>
        <p class="at-page-sub">集中审阅任务产出、提出逐轮修订意见，并联动线下多页材料连拍精修</p>
      </div>
      <div class="at-page-actions">
        <span v-if="!connected" class="at-pill warn" role="status">正在等待大脑连接…</span>
        <span v-else class="at-pill">{{ tasks.length }} 个任务</span>
        <button type="button" class="td-btn" @click="refresh" :disabled="!connected">
          <UiIcon name="refresh" :size="13" /> 刷新
        </button>
      </div>
    </header>

    <div v-if="error" class="td-alert" role="alert">
      <UiIcon name="alert-triangle" :size="15" />
      <span>{{ error }}</span>
    </div>

    <div class="td-layout">
      <aside class="at-card td-rail" aria-label="任务列表">
        <div class="td-search-wrap">
          <UiIcon name="search" :size="14" class="td-search-ic" />
          <input v-model="filter" type="search" class="td-search-in" placeholder="查找任务名称…" aria-label="查找任务" />
        </div>
        <div class="td-rail-list">
          <button
            v-for="t in visible"
            :key="t.id"
            type="button"
            class="td-item"
            :aria-current="id === t.id ? 'true' : undefined"
            @click="pick(t.id)"
          >
            <span class="td-item-title">{{ t.title }}</span>
            <small class="td-item-stage" :class="{ hold: !!t.holdKind }">
              {{ t.holdKind ? (t.holdKind === "budget" ? "等你确认预算" : "智能体额度已用完") : stages[t.stage] || t.stage }}
            </small>
          </button>
          <p v-if="loaded && !visible.length" class="at-empty td-rail-empty">
            {{ tasks.length ? "没有匹配的任务" : "有任务开始制作后，会出现在这里。" }}
          </p>
        </div>
      </aside>

      <main class="at-card td-workspace">
        <template v-if="task">
          <div class="at-card-head td-task-head">
            <div class="td-task-title-wrap">
              <h3 class="at-card-title">{{ task.title }}</h3>
              <span class="at-pill" :class="{ warn: !!task.holdKind }">
                {{ task.holdKind ? (task.holdKind === "budget" ? "待确认预算" : "额度已用完") : stages[task.stage] || task.stage }}
              </span>
            </div>
            <button
              type="button"
              class="td-btn"
              @click="
                emit('send', { type: 'open_event_todo_folder', payload: { id: id.replace(/^eventTodo:/, '') } })
              "
              :disabled="!connected"
            >
              <UiIcon name="folder" :size="13" /> 打开文件夹
            </button>
          </div>

          <p v-if="loading" role="status" class="td-muted">读取产出中…</p>

          <template v-if="detail">
            <div v-if="detail.hold" class="td-hold" role="status">
              <p>{{ detail.hold.message }}</p>
              <small v-if="detail.hold.overBudget">按实际用量记账。今天的其他自动任务仍需逐项确认。</small>
              <button type="button" class="td-btn primary" :disabled="loading || !connected" @click="resume">
                {{ detail.hold.overBudget ? "仅放行本次任务并继续" : detail.hold.kind === "quota" ? "额度已恢复，重试" : "按今日预算继续" }}
              </button>
            </div>

            <div v-if="detail.files?.length" class="td-output">
              <div class="td-file-bar">
                <label class="td-file-label">
                  <UiIcon name="file-text" :size="13" /> 当前产出
                  <select
                    :value="detail.file"
                    :disabled="loading || submitting"
                    @change="choose(($event.target as HTMLSelectElement).value)"
                  >
                    <option v-for="f in detail.files" :key="f.name" :value="f.name">{{ f.name }}</option>
                  </select>
                </label>
                <small v-if="detail.truncated" class="td-muted">仅展示部分正文，修改会保留完整原件</small>
              </div>
              <pre v-if="detail.preview" class="td-preview">{{ detail.preview }}</pre>
              <p v-else-if="detail.previewError" class="td-err">{{ detail.previewError }}</p>
              <p v-else class="at-empty">
                {{ detail.digest ? "文件没有可编辑正文。" : "请在任务文件夹中查看这个格式的原件。" }}
              </p>
            </div>
            <p v-else class="at-empty td-blank">还没有产出文件。首稿生成后，可以在这里查看并提出修改。</p>

            <div v-if="detail.turns?.length" class="td-history">
              <h4 class="td-sec-title"><UiIcon name="clock" :size="13" /> 修改记录</h4>
              <article v-for="turn in detail.turns" :key="turn.token" class="td-turn">
                <div class="td-turn-head">
                  <time>{{ stamp(turn.at) }}</time>
                  <span class="td-turn-state" :class="`st-${turn.state}`">{{ states[turn.state] }}</span>
                  <small class="td-muted">依据 {{ turn.base }}</small>
                </div>
                <p class="td-owner">{{ turn.instruction }}</p>
                <p v-if="turn.note && turn.note !== detail.hold?.message" :class="{ 'td-err': turn.state === 'failed' }">{{ turn.note }}</p>
                <div v-if="turn.result || turn.state === 'failed'" class="td-turn-acts">
                  <button v-if="turn.result" type="button" class="td-btn sm" @click="choose(turn.result)">查看这一版</button>
                  <button
                    v-if="turn.state === 'failed'"
                    type="button"
                    class="td-btn sm"
                    @click="
                      choose(turn.base);
                      drafts[JSON.stringify([id, turn.base])] = turn.instruction;
                    "
                  >
                    重新编辑指令
                  </button>
                </div>
              </article>
            </div>

            <form v-if="detail.digest" class="td-form" @submit.prevent="submit">
              <label for="task-command" class="td-sec-title"><UiIcon name="edit" :size="13" /> 给这一版提修改</label>
              <textarea
                id="task-command"
                v-model="prompt"
                maxlength="4000"
                rows="3"
                placeholder="例如：保留原始数据，把结论放到开头。（Ctrl + Enter 发送）"
                @keydown.ctrl.enter.prevent="submit"
                @keydown.meta.enter.prevent="submit"
              ></textarea>
              <div class="td-actions">
                <small class="td-muted">{{ pending ? "正在处理上一条指令…" : "生成新版本，保留原件" }}</small>
                <button class="td-btn primary" :disabled="!canSend" type="submit">
                  <UiIcon name="send" :size="13" /> {{ submitting ? "提交中…" : "提交修改" }}
                </button>
              </div>
            </form>
          </template>
        </template>
        <div v-else class="at-empty td-blank">
          {{ loaded ? "从左侧选择一个任务即可查看产出与修订历史。" : "正在读取任务目录…" }}
        </div>
      </main>
    </div>

    <ScanBatchCard
      ref="scanCard"
      :connected="connected"
      :quest-id="task?.id"
      :quest-title="task?.title"
      @send="emit('send', $event)"
    />
  </div>
</template>

<style scoped>
.td-page {
  color: var(--text-primary);
}
.td-alert {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--status-err) 12%, var(--bg-surface));
  border: 1px solid color-mix(in srgb, var(--status-err) 35%, transparent);
  color: var(--status-err);
  font-size: 0.83rem;
}
.td-layout {
  display: grid;
  grid-template-columns: minmax(230px, 280px) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
.td-rail {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  position: sticky;
  top: 12px;
  max-height: calc(100vh - 140px);
}
.td-search-wrap {
  position: relative;
  display: flex;
  align-items: center;
}
.td-search-ic {
  position: absolute;
  left: 10px;
  color: var(--text-muted);
  pointer-events: none;
}
.td-search-in {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--border-subtle);
  border-radius: 9px;
  background: var(--bg-input);
  color: var(--text-primary);
  padding: 7px 10px 7px 31px;
  font: inherit;
  font-size: 0.82rem;
}
.td-search-in:focus {
  outline: none;
  border-color: var(--accent-border);
}
.td-rail-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  overflow: auto;
  min-height: 180px;
}
.td-item {
  width: 100%;
  display: grid;
  gap: 3px;
  text-align: left;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  cursor: pointer;
  overflow-wrap: anywhere;
  transition: all 0.14s ease;
}
.td-item:hover {
  background: var(--bg-elevated);
  border-color: var(--border-subtle);
}
.td-item[aria-current="true"] {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  box-shadow: inset 3px 0 0 var(--accent);
}
.td-item-title {
  font-size: 0.85rem;
  font-weight: 500;
  color: var(--text-primary);
}
.td-item-stage {
  font-size: 0.72rem;
  color: var(--text-muted);
}
.td-item-stage.hold {
  color: var(--status-warn);
  font-weight: 600;
}
.td-rail-empty {
  padding: 20px 8px;
}
.td-workspace {
  min-width: 0;
  min-height: 360px;
  padding: 20px 22px;
}
.td-task-head {
  padding-bottom: 14px;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--border-subtle);
}
.td-task-title-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  min-width: 0;
}
.td-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--border-subtle);
  border-radius: 9px;
  background: var(--bg-elevated);
  color: var(--text-primary);
  padding: 6px 12px;
  font: inherit;
  font-size: 0.8rem;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition: all 0.15s ease;
}
.td-btn.sm {
  padding: 4px 10px;
  font-size: 0.74rem;
}
.td-btn:hover:not(:disabled) {
  border-color: var(--accent-border);
  background: var(--bg-hover);
}
.td-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.td-btn.primary {
  background: var(--cta-bg);
  color: var(--cta-ink);
  border-color: transparent;
  font-weight: 600;
  padding: 7px 16px;
}
.td-btn.primary:hover:not(:disabled) {
  filter: brightness(1.06);
  background: var(--cta-bg);
  border-color: transparent;
}
.td-muted {
  color: var(--text-muted);
  font-size: 0.78rem;
}
.td-err {
  color: var(--status-err);
  font-size: 0.82rem;
}
.td-hold {
  margin: 0 0 16px;
  padding: 13px 16px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--status-warn) 36%, transparent);
  border-left: 3px solid var(--status-warn);
  background: color-mix(in srgb, var(--status-warn) 10%, var(--bg-elevated));
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}
.td-hold p {
  margin: 0;
  font-size: 0.85rem;
}
.td-hold small {
  color: var(--text-muted);
  font-size: 0.76rem;
}
.td-output {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.td-file-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.td-file-label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 0.8rem;
  color: var(--text-secondary);
}
.td-file-label select {
  border: 1px solid var(--border-subtle);
  border-radius: 9px;
  background: var(--bg-input);
  color: var(--text-primary);
  padding: 6px 10px;
  font: inherit;
  font-size: 0.82rem;
  max-width: 380px;
}
.td-preview {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 440px;
  overflow: auto;
  line-height: 1.72;
  padding: 16px 18px;
  border-radius: 12px;
  background: var(--bg-input);
  border: 1px solid var(--border-subtle);
  border-left: 3px solid var(--accent);
  font-family: inherit;
  font-size: 0.85rem;
  color: var(--text-primary);
}
.td-sec-title {
  margin: 0 0 8px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.84rem;
  font-weight: 600;
  color: var(--text-secondary);
}
.td-history {
  margin-top: 22px;
  padding-top: 16px;
  border-top: 1px solid var(--border-subtle);
}
.td-turn {
  border-left: 2px solid var(--accent-border);
  padding: 10px 14px;
  margin-top: 10px;
  background: var(--bg-elevated);
  border-radius: 0 10px 10px 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.td-turn-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 0.74rem;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
.td-turn-state {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 0.7rem;
  font-weight: 600;
  background: var(--bg-surface);
  color: var(--text-secondary);
}
.td-turn-state.st-done {
  background: color-mix(in srgb, var(--status-ok) 16%, transparent);
  color: var(--status-ok);
}
.td-turn-state.st-failed {
  background: color-mix(in srgb, var(--status-err) 16%, transparent);
  color: var(--status-err);
}
.td-turn-state.st-running,
.td-turn-state.st-queued {
  background: var(--accent-soft);
  color: var(--accent);
}
.td-owner {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 0.85rem;
  font-weight: 500;
  color: var(--text-primary);
}
.td-turn-acts {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 4px;
}
.td-form {
  border-top: 1px solid var(--border-subtle);
  padding-top: 16px;
  margin-top: 20px;
}
.td-form textarea {
  display: block;
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  background: var(--bg-input);
  color: var(--text-primary);
  padding: 10px 12px;
  font: inherit;
  font-size: 0.85rem;
  line-height: 1.55;
  resize: vertical;
}
.td-form textarea:focus {
  outline: none;
  border-color: var(--accent-border);
}
.td-actions {
  margin-top: 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.td-blank {
  padding: 48px 16px;
}
.td-page :focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
@media (max-width: 820px) {
  .td-layout {
    grid-template-columns: 1fr;
  }
  .td-rail {
    position: static;
    max-height: 240px;
  }
  .td-workspace {
    padding: 16px;
  }
}
</style>
