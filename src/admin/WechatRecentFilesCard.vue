<script setup lang="ts">
import { ref, watch } from "vue";
import { AVATAR_PORT, type ClientToServer, type ServerToClient, type WechatRecentFileItem } from "../../shared/protocol";
import { appMdHm } from "../utils/time";
import UiIcon from "../components/UiIcon.vue";

const props = defineProps<{ connected: boolean; active: boolean }>();
const emit = defineEmits<{ send: [message: ClientToServer] }>();

const items = ref<WechatRecentFileItem[]>([]);
const wechatReady = ref(false);
const days = ref(14);
const query = ref("");
const loading = ref(false);
const stagingKey = ref("");
const statusNote = ref("");
const uploadChat = ref("");
const uploading = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);

function send(m: ClientToServer): void {
  if (props.connected) emit("send", m);
}

function load(): void {
  loading.value = true;
  statusNote.value = "";
  send({ type: "get_wechat_recent_files", payload: { days: days.value, query: query.value.trim() || undefined } });
}

function triggerDownload(url: string, filename: string): void {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function downloadFile(it: WechatRecentFileItem): void {
  statusNote.value = "";
  if (it.stagedName) {
    const url = `http://localhost:${AVATAR_PORT}/__wechat_file?name=${encodeURIComponent(it.stagedName)}`;
    triggerDownload(url, it.name);
    statusNote.value = `已开始下载「${it.name}」`;
    return;
  }
  stagingKey.value = it.id;
  send({ type: "stage_wechat_file", payload: { chatId: it.chatId, name: it.name } });
}

async function onPickUpload(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement;
  const f = input.files?.[0];
  if (!f) return;
  uploading.value = true;
  statusNote.value = "";
  try {
    const q = `?name=${encodeURIComponent(f.name)}${uploadChat.value.trim() ? `&chat=${encodeURIComponent(uploadChat.value.trim())}` : ""}`;
    const r = await fetch(`http://localhost:${AVATAR_PORT}/__workbench_upload${q}`, {
      method: "POST",
      body: f,
    });
    const j = await r.json() as { ok?: boolean; savedName?: string; error?: string };
    if (j.ok) statusNote.value = `已回传到主力机待发盒：${j.savedName}`;
    else statusNote.value = `回传失败：${j.error || r.status}`;
  } catch (e) {
    statusNote.value = `回传失败：${e instanceof Error ? e.message : String(e)}`;
  } finally {
    uploading.value = false;
    input.value = "";
  }
}

function handleMessage(m: ServerToClient): void {
  if (m.type === "wechat_recent_files") {
    items.value = m.payload.items;
    wechatReady.value = m.payload.wechatReady;
    loading.value = false;
  }
  if (m.type === "wechat_file_staged") {
    stagingKey.value = "";
    if (m.payload.ok && m.payload.downloadUrl) {
      triggerDownload(m.payload.downloadUrl, m.payload.name);
      statusNote.value = `已拉取并开始下载「${m.payload.name}」`;
      load();
    } else {
      statusNote.value = m.payload.error || "拉取文件失败";
    }
  }
}

watch(
  () => [props.active, props.connected],
  ([act, conn]) => {
    if (act && conn) load();
  },
  { immediate: true },
);

defineExpose({ handleMessage, load });
</script>

<template>
  <section class="at-card">
    <div class="at-card-head">
      <div>
        <h3 class="at-card-title"><UiIcon name="paperclip" :size="15" /> 微信近期文件与回传中转</h3>
        <p class="wf-sub">
          显示发送人、上下文与关联待办，可直接下载或回传修改后的文件。
        </p>
      </div>
      <div class="wf-controls">
        <select v-model.number="days" class="wf-select" @change="load">
          <option :value="7">近 7 天</option>
          <option :value="14">近 14 天</option>
          <option :value="30">近 30 天</option>
        </select>
        <input v-model="query" class="wf-input" placeholder="按文件名 / 群名 / 语境筛选…" @keyup.enter="load" />
        <button class="wf-btn" :disabled="!connected || loading" @click="load">
          <UiIcon name="refresh" :size="13" /> {{ loading ? "加载中…" : "刷新" }}
        </button>
      </div>
    </div>

    <div class="wf-upload">
      <span class="wf-upload-lbl"><UiIcon name="upload" :size="14" /> 文件回传中转</span>
      <input v-model="uploadChat" class="wf-input small" placeholder="目标联系人 / 群备注（选填）" />
      <input ref="fileInput" type="file" style="display:none" @change="onPickUpload" />
      <button class="wf-btn primary" :disabled="!connected || uploading" @click="fileInput?.click()">
        {{ uploading ? "回传中…" : "选择文件回传" }}
      </button>
    </div>

    <p v-if="statusNote" class="wf-status">{{ statusNote }}</p>
    <p v-if="!connected" class="at-empty">大脑未连接。</p>
    <p v-else-if="!items.length" class="at-empty">
      近 {{ days }} 天见闻里暂未找到匹配的微信文件{{ wechatReady ? "" : "（微信接入当前未开启）" }}。
    </p>
    <div v-else class="at-list">
      <div v-for="it in items" :key="it.id" class="at-row wf-row">
        <div class="wf-info">
          <div class="wf-title-row">
            <UiIcon name="file" :size="14" class="wf-file-ic" />
            <b>{{ it.name }}</b>
            <span class="at-pill">{{ it.chatName }}</span>
            <span class="at-pill">{{ it.self ? "我发出" : it.sender }}</span>
            <span class="wf-time">{{ appMdHm(it.atMs) }}</span>
            <span v-if="it.stagedName" class="at-pill ok">已缓存</span>
          </div>
          <div v-if="it.relatedTodo || it.relatedCardTitle" class="wf-links">
            <span v-if="it.relatedTodo" class="at-pill warn"><UiIcon name="check-circle" :size="11" /> 待办：{{ it.relatedTodo }}</span>
            <span v-if="it.relatedCardTitle" class="at-pill accent"><UiIcon name="layers" :size="11" /> 事件：{{ it.relatedCardTitle }}</span>
          </div>
          <div v-if="it.contextLines.length" class="wf-ctx">
            <div v-for="(ln, idx) in it.contextLines" :key="idx">· {{ ln }}</div>
          </div>
        </div>
        <button class="wf-btn primary sm" :disabled="!connected || stagingKey === it.id" @click="downloadFile(it)">
          <UiIcon name="download" :size="13" /> {{ stagingKey === it.id ? "拉取中…" : "下载" }}
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.wf-sub { margin: 4px 0 0; font-size: 0.78rem; color: var(--text-secondary); line-height: 1.5; max-width: 620px; }
.wf-controls { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.wf-select, .wf-input { border: 1px solid var(--border-subtle); background: var(--bg-input); color: var(--text-primary); border-radius: 9px; padding: 6px 10px; font-size: 0.78rem; outline: none; }
.wf-input { width: 190px; }
.wf-input.small { width: 180px; }
.wf-btn {
  display: inline-flex; align-items: center; gap: 5px;
  border: 1px solid var(--border-subtle); background: var(--bg-elevated); color: var(--text-primary);
  cursor: pointer; font: inherit; padding: 6px 12px; border-radius: 9px; font-size: 0.77rem; font-weight: 550; white-space: nowrap;
}
.wf-btn.primary { background: var(--cta-bg); border-color: transparent; color: var(--cta-ink); font-weight: 600; }
.wf-btn.sm { padding: 5px 10px; font-size: 0.74rem; }
.wf-btn:hover:not(:disabled) { background: var(--bg-hover); }
.wf-btn:disabled { opacity: 0.45; cursor: default; }

.wf-upload {
  padding: 10px 0 12px; margin-bottom: 6px;
  border-top: 1px solid var(--border-subtle); border-bottom: 1px solid var(--border-subtle);
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 0.79rem; color: var(--text-secondary);
}
.wf-upload-lbl { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; color: var(--text-primary); }
.wf-status { margin: 6px 0; font-size: 0.77rem; color: var(--status-ok); }
.wf-row { align-items: flex-start; padding: 12px 2px; }
.wf-info { min-width: 0; flex: 1; }
.wf-title-row { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; font-size: 0.84rem; color: var(--text-primary); }
.wf-file-ic { color: var(--accent); }
.wf-time { font-size: 0.73rem; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.wf-links { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.wf-ctx { margin-top: 5px; font-size: 0.76rem; color: var(--text-secondary); line-height: 1.5; }
</style>
