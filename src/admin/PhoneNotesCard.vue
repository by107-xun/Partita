<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { ClientToServer, DataDomain, PhoneNote, ServerToClient } from "../../shared/protocol";
import { appMdHm } from "../utils/time";
import UiIcon from "../components/UiIcon.vue";

const props = defineProps<{ connected: boolean; active: boolean }>();
const emit = defineEmits<{ send: [message: ClientToServer] }>();

const items = ref<PhoneNote[]>([]);
const filter = ref<"all" | "local" | "work" | "life" | "archived">("all");
const search = ref("");
const editingId = ref<string | null>(null);
const titleDraft = ref("");
const bodyDraft = ref("");
const domainDraft = ref<DataDomain>("life");
const localOnlyDraft = ref(false);
const pinnedDraft = ref(false);
const showEditor = ref(false);
const confirmDeleteId = ref<string | null>(null);

function send(m: ClientToServer): void {
  if (props.connected) emit("send", m);
}

function load(): void {
  send({ type: "get_phone_notes", payload: { includeArchived: true } });
}

function handleMessage(m: ServerToClient): void {
  if (m.type === "phone_notes") {
    items.value = m.payload.items.filter((x) => !x.deleted);
  }
}

watch(
  () => [props.active, props.connected],
  ([act, conn]) => {
    if (act && conn) load();
  },
  { immediate: true },
);

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase();
  return items.value.filter((n) => {
    if (filter.value === "archived") {
      if (!n.archived) return false;
    } else {
      if (n.archived) return false;
      if (filter.value === "local" && !n.localOnly) return false;
      if (filter.value === "work" && n.domain !== "work") return false;
      if (filter.value === "life" && n.domain !== "life") return false;
    }
    if (q) {
      const hay = `${n.title ?? ""} ${n.body} ${(n.tags ?? []).join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
});

function openCreate(): void {
  editingId.value = null;
  titleDraft.value = "";
  bodyDraft.value = "";
  domainDraft.value = filter.value === "work" ? "work" : "life";
  localOnlyDraft.value = filter.value === "local" || filter.value === "work";
  pinnedDraft.value = false;
  showEditor.value = true;
}

function openEdit(n: PhoneNote): void {
  editingId.value = n.id;
  titleDraft.value = n.title ?? "";
  bodyDraft.value = n.body;
  domainDraft.value = n.domain;
  localOnlyDraft.value = n.localOnly;
  pinnedDraft.value = !!n.pinned;
  showEditor.value = true;
}

function saveDraft(): void {
  const body = bodyDraft.value.trim();
  const title = titleDraft.value.trim();
  if (!body && !title) return;
  send({
    type: "upsert_phone_note",
    payload: {
      ...(editingId.value ? { id: editingId.value } : {}),
      title,
      body: body || title,
      domain: domainDraft.value,
      localOnly: localOnlyDraft.value,
      pinned: pinnedDraft.value,
    },
  });
  showEditor.value = false;
  editingId.value = null;
}

function togglePin(n: PhoneNote): void {
  send({
    type: "upsert_phone_note",
    payload: { id: n.id, title: n.title, body: n.body, domain: n.domain, localOnly: n.localOnly, pinned: !n.pinned, archived: n.archived },
  });
}

function toggleArchive(n: PhoneNote): void {
  send({
    type: "upsert_phone_note",
    payload: { id: n.id, title: n.title, body: n.body, domain: n.domain, localOnly: n.localOnly, pinned: n.pinned, archived: !n.archived },
  });
}

function removeNote(id: string): void {
  if (confirmDeleteId.value !== id) {
    confirmDeleteId.value = id;
    return;
  }
  confirmDeleteId.value = null;
  send({ type: "delete_phone_note", payload: { id } });
}

function displayTitle(n: PhoneNote): string {
  if (n.title && n.title.trim()) return n.title.trim();
  const first = n.body.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
  return first.slice(0, 32) || "无标题便签";
}

defineExpose({ handleMessage, load });
</script>

<template>
  <section class="at-card pn-card">
    <div class="at-card-head">
      <div>
        <h3 class="at-card-title"><UiIcon name="file-text" :size="15" /> 手机快记便签</h3>
        <p class="pn-sub">
          电脑与手机离线同步；含密码或口令自动标为「仅本机」，待办项会自动关联待办列表。
        </p>
      </div>
      <div class="pn-actions">
        <button class="pn-btn primary" :disabled="!connected" @click="openCreate">
          <UiIcon name="plus" :size="13" /> 新建便签
        </button>
        <button class="pn-btn" :disabled="!connected" @click="load">
          <UiIcon name="refresh" :size="13" /> 刷新
        </button>
      </div>
    </div>

    <div v-if="showEditor" class="pn-editor">
      <input v-model="titleDraft" class="pn-input" maxlength="80" placeholder="标题（选填，留空自动取首行）" />
      <textarea v-model="bodyDraft" class="pn-textarea" rows="4" placeholder="写下备忘、资料、或 - [ ] 待办清单…" />
      <div class="pn-opts">
        <label class="pn-chk">
          <input v-model="localOnlyDraft" type="checkbox" />
          <UiIcon name="lock" :size="13" /> 仅本机（绝不发云端模型）
        </label>
        <label class="pn-chk">
          <input type="checkbox" :checked="domainDraft === 'work'" @change="domainDraft = ($event.target as HTMLInputElement).checked ? 'work' : 'life'" />
          <UiIcon name="briefcase" :size="13" /> 工作域（与私人微信隔离）
        </label>
        <label class="pn-chk">
          <input v-model="pinnedDraft" type="checkbox" />
          <UiIcon name="pin" :size="13" /> 置顶
        </label>
      </div>
      <div class="pn-editor-bar">
        <button class="pn-btn primary" :disabled="!bodyDraft.trim() && !titleDraft.trim()" @click="saveDraft">保存并同步手机</button>
        <button class="pn-btn" @click="showEditor = false">取消</button>
      </div>
    </div>

    <div class="pn-bar">
      <div class="at-seg">
        <button class="at-seg-btn" :class="{ on: filter === 'all' }" @click="filter = 'all'">全部</button>
        <button class="at-seg-btn" :class="{ on: filter === 'local' }" @click="filter = 'local'">仅本机</button>
        <button class="at-seg-btn" :class="{ on: filter === 'work' }" @click="filter = 'work'">工作</button>
        <button class="at-seg-btn" :class="{ on: filter === 'life' }" @click="filter = 'life'">生活</button>
        <button class="at-seg-btn" :class="{ on: filter === 'archived' }" @click="filter = 'archived'">已归档</button>
      </div>
      <input v-model="search" class="pn-search" placeholder="搜索标题或正文…" />
    </div>

    <p v-if="!connected" class="at-empty">大脑未连接。</p>
    <p v-else-if="!filtered.length" class="at-empty">
      暂无符合条件的便签。手机小组件、快捷瓷砖或任意应用分享的文字都会同步到这里。
    </p>
    <div v-else class="at-list">
      <div v-for="n in filtered" :key="n.id" class="at-row pn-row" :class="{ pinned: n.pinned }">
        <div class="pn-row-main">
          <div class="pn-title-row">
            <UiIcon v-if="n.pinned" name="pin" :size="13" class="pn-pin-ic" />
            <b>{{ displayTitle(n) }}</b>
            <span v-if="n.localOnly" class="at-pill warn"><UiIcon name="lock" :size="11" /> 仅本机</span>
            <span class="at-pill" :class="n.domain === 'work' ? 'accent' : 'ok'">
              {{ n.domain === "work" ? "工作" : "生活" }}
            </span>
            <span v-if="n.linkedTodoId" class="at-pill ok">
              <UiIcon name="check-circle" :size="11" /> 待办 #{{ n.linkedTodoId }}
            </span>
            <span class="pn-time">{{ appMdHm(n.updatedAt) }} · {{ n.source }}</span>
          </div>
          <pre class="pn-body">{{ n.body }}</pre>
        </div>
        <div class="pn-row-acts">
          <button class="pn-mini" @click="openEdit(n)">编辑</button>
          <button class="pn-mini" @click="togglePin(n)">{{ n.pinned ? "取消置顶" : "置顶" }}</button>
          <button class="pn-mini" @click="toggleArchive(n)">{{ n.archived ? "恢复" : "归档" }}</button>
          <button class="pn-mini danger" @click="removeNote(n.id)">{{ confirmDeleteId === n.id ? "确认删" : "删" }}</button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.pn-sub { margin: 4px 0 0; font-size: 0.78rem; color: var(--text-secondary); line-height: 1.5; max-width: 660px; }
.pn-actions { display: flex; gap: 6px; flex: none; }
.pn-btn {
  display: inline-flex; align-items: center; gap: 5px;
  border: 1px solid var(--border-subtle); background: var(--bg-elevated); color: var(--text-primary);
  cursor: pointer; font: inherit; padding: 6px 12px; border-radius: 9px; font-size: 0.78rem; font-weight: 550;
}
.pn-btn.primary { background: var(--cta-bg); border-color: transparent; color: var(--cta-ink); font-weight: 600; }
.pn-btn:hover:not(:disabled) { background: var(--bg-hover); }
.pn-btn:disabled { opacity: 0.45; cursor: default; }

.pn-editor {
  margin: 0 0 14px; padding: 14px 0; border-top: 1px dashed var(--accent-border); border-bottom: 1px dashed var(--accent-border);
  display: flex; flex-direction: column; gap: 9px;
}
.pn-input, .pn-textarea, .pn-search {
  border: 1px solid var(--border-subtle); background: var(--bg-input); color: var(--text-primary);
  border-radius: 9px; padding: 7px 10px; font-size: 0.8rem; font-family: inherit; outline: none;
}
.pn-textarea { resize: vertical; line-height: 1.55; }
.pn-opts { display: flex; flex-wrap: wrap; gap: 14px; font-size: 0.78rem; color: var(--text-secondary); }
.pn-chk { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; }
.pn-editor-bar { display: flex; gap: 8px; }

.pn-bar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; margin-bottom: 8px; }
.pn-search { width: 200px; }

.pn-row { align-items: flex-start; padding: 13px 4px; }
.pn-row.pinned { border-left: 2px solid var(--accent); padding-left: 10px; }
.pn-row-main { flex: 1; min-width: 0; }
.pn-title-row { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; font-size: 0.85rem; color: var(--text-primary); }
.pn-pin-ic { color: var(--accent); }
.pn-time { font-size: 0.73rem; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.pn-row-acts { display: flex; gap: 5px; flex: none; }
.pn-mini {
  border: 1px solid var(--border-subtle); background: var(--bg-elevated); color: var(--text-secondary);
  border-radius: 7px; padding: 4px 9px; font-size: 0.73rem; cursor: pointer;
}
.pn-mini:hover { background: var(--bg-hover); color: var(--text-primary); }
.pn-mini.danger { color: var(--status-err); }
.pn-body {
  margin: 6px 0 0; font-size: 0.8rem; color: var(--text-secondary);
  white-space: pre-wrap; word-break: break-word; font-family: var(--font-sans);
  line-height: 1.58; max-height: 180px; overflow-y: auto; background: transparent !important; border: none !important; padding: 0 !important;
}
</style>
