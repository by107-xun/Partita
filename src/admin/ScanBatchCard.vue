<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { AVATAR_PORT, type ClientToServer, type ScanBatchView, type ServerToClient } from "../../shared/protocol";
import { appMdHm } from "../utils/time";
import UiIcon from "../components/UiIcon.vue";

const props = defineProps<{
  connected: boolean;
  questId?: string;
  questTitle?: string;
}>();
const emit = defineEmits<{ send: [msg: ClientToServer] }>();

const batches = ref<ScanBatchView[]>([]);
const activeBatchId = ref("");
const viewKind = ref<"enhanced" | "raw">("enhanced");
const finalizingId = ref("");

function send(m: ClientToServer): void {
  if (!props.connected) return;
  emit("send", m);
}

function load(): void {
  send({ type: "get_scan_batches" });
}

function handleMessage(m: ServerToClient): void {
  if (m.type === "scan_batches") {
    batches.value = m.payload.batches;
    activeBatchId.value = m.payload.activeBatchId;
    if (finalizingId.value) {
      const done = m.payload.batches.find((b) => b.batchId === finalizingId.value && b.status !== "capturing");
      if (done) finalizingId.value = "";
    }
  }
}

watch(
  () => props.connected,
  (on) => {
    if (on) load();
  },
  { immediate: true },
);

function startBatch(): void {
  send({
    type: "start_scan_batch",
    payload: {
      ...(props.questId ? { questId: props.questId } : {}),
      ...(props.questTitle ? { title: props.questTitle } : {}),
      windowSec: 90,
    },
  });
}

function deletePage(batchId: string, pageIndex: number): void {
  send({ type: "scan_batch_delete_page", payload: { batchId, pageIndex } });
}

function finalizeBatch(b: ScanBatchView, mergePdf: boolean): void {
  finalizingId.value = b.batchId;
  send({
    type: "scan_batch_finalize",
    payload: {
      batchId: b.batchId,
      mergePdf,
      ...(b.questId ? { questId: b.questId } : {}),
      ...(b.askId ? { askId: b.askId } : {}),
    },
  });
}

function discardBatch(batchId: string): void {
  send({ type: "scan_batch_discard", payload: { batchId } });
}

function pageUrl(batchId: string, pageIndex: number, at: number): string {
  return `http://localhost:${AVATAR_PORT}/__scan_page?batch=${encodeURIComponent(batchId)}&page=${pageIndex}&kind=${viewKind.value}&t=${at}`;
}

function pdfUrl(batchId: string): string {
  return `http://localhost:${AVATAR_PORT}/__scan_pdf?batch=${encodeURIComponent(batchId)}`;
}

const visibleBatches = computed(() => batches.value.filter((b) => b.status !== "discarded").slice(0, 6));

defineExpose({ handleMessage, load });
</script>

<template>
  <section class="at-card sb-wrap">
    <div class="at-card-head">
      <div>
        <h3 class="at-card-title"><UiIcon name="scan" :size="15" /> 线下多页材料连拍与精修</h3>
        <p class="sb-sub">
          调用手机连续拍摄多页纸质材料，自动纠偏去阴影并合并为 PDF。
        </p>
      </div>
      <div class="sb-actions">
        <button class="sb-btn primary" :disabled="!connected" @click="startBatch">
          <UiIcon name="camera" :size="13" />
          {{ questTitle ? `为「${questTitle.slice(0, 12)}」连拍` : "唤起手机 90s 连拍" }}
        </button>
        <button class="sb-btn" :disabled="!connected" @click="viewKind = viewKind === 'enhanced' ? 'raw' : 'enhanced'">
          {{ viewKind === "enhanced" ? "精修白底 · 切原图" : "拍摄原图 · 切精修" }}
        </button>
        <button class="sb-btn" :disabled="!connected" @click="load"><UiIcon name="refresh" :size="13" /></button>
      </div>
    </div>

    <p v-if="!visibleBatches.length" class="at-empty">
      暂无连拍记录。点击右上角唤起手机多页连拍，精修结果会实时同步到此处。
    </p>

    <div v-else class="at-list">
      <div v-for="b in visibleBatches" :key="b.batchId" class="at-row" style="flex-direction:column;align-items:stretch;gap:10px;padding:13px 2px">
        <div class="sb-card-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <b>{{ b.title }}</b>
            <span class="at-pill" :class="b.status === 'capturing' ? 'ok' : ''">{{ b.status === "capturing" ? "采集中" : "已归档" }}</span>
            <small class="sb-meta">{{ b.pages.length }} 页 · 更新于 {{ appMdHm(b.updatedAt) }}</small>
          </div>
          <div class="sb-card-btns">
            <template v-if="b.status === 'capturing' && b.pages.length">
              <button class="sb-btn primary" :disabled="!connected || finalizingId === b.batchId" @click="finalizeBatch(b, true)">
                {{ finalizingId === b.batchId ? "合并与核验中…" : "合并 PDF 并验收" }}
              </button>
              <button class="sb-btn" :disabled="!connected || finalizingId === b.batchId" @click="finalizeBatch(b, false)">仅存精修图</button>
            </template>
            <a v-if="b.pdfFile" class="sb-btn primary" :href="pdfUrl(b.batchId)" target="_blank" rel="noopener">
              <UiIcon name="download" :size="13" /> 下载合并 PDF
            </a>
            <button v-if="b.status === 'capturing'" class="sb-btn danger" @click="discardBatch(b.batchId)">放弃</button>
          </div>
        </div>

        <p v-if="b.verifySummary" class="sb-summary">{{ b.verifySummary }}</p>

        <div v-if="b.pages.length" class="sb-grid">
          <figure v-for="p in b.pages" :key="p.pageIndex" class="sb-page" :class="p.status">
            <a :href="pageUrl(b.batchId, p.pageIndex, p.at)" target="_blank" rel="noopener">
              <img :src="pageUrl(b.batchId, p.pageIndex, p.at)" :alt="`第 ${p.pageIndex} 页`" loading="lazy" />
            </a>
            <figcaption>
              <div class="sb-page-top">
                <b>第 {{ p.pageIndex }} 页</b>
                <span class="sb-qa" :class="p.status">
                  {{ p.status === "ok" ? "清晰" : p.status === "warn" ? "留意" : "建议重拍" }}
                </span>
                <button v-if="b.status === 'capturing'" class="sb-del" title="删除此页" @click="deletePage(b.batchId, p.pageIndex)">×</button>
              </div>
              <small>{{ p.issue }} · 清晰度 {{ p.blurScore }}{{ p.warped ? " · 已拉直" : "" }}</small>
            </figcaption>
          </figure>
        </div>
        <p v-else class="sb-empty">等待手机拍入第 1 页…</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.sb-wrap { border: 1px solid var(--border-subtle); border-radius: 14px; padding: 16px 18px; margin-top: 14px; display: flex; flex-direction: column; gap: 12px; background: var(--bg-elevated); }
.sb-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; }
.sb-head h3 { margin: 0; font-size: .9rem; font-weight: 600; color: var(--text-primary); }
.sb-sub { margin: 4px 0 0; font-size: .76rem; color: var(--text-secondary); max-width: 680px; line-height: 1.5; }
.sb-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.sb-empty { margin: 0; font-size: .78rem; color: var(--text-muted); }
.sb-card { border: 1px solid var(--border-subtle); border-radius: 12px; padding: 12px 14px; background: var(--bg-surface); display: flex; flex-direction: column; gap: 10px; }
.sb-card.active { border-color: color-mix(in srgb, var(--status-ok) 40%, transparent); }
.sb-card-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
.sb-card-btns { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.sb-pill { margin-left: 8px; padding: 2px 8px; border-radius: 999px; font-size: .71rem; background: var(--bg-elevated); color: var(--text-secondary); }
.sb-pill.capturing { background: color-mix(in srgb, var(--status-ok) 16%, transparent); color: var(--status-ok); }
.sb-meta { margin-left: 8px; font-size: .73rem; color: var(--text-muted); }
.sb-summary { margin: 0; font-size: .78rem; color: var(--status-ok); }
.sb-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(155px, 1fr)); gap: 10px; }
.sb-page { margin: 0; border: 1px solid var(--border-subtle); border-radius: 10px; overflow: hidden; background: var(--bg-elevated); display: flex; flex-direction: column; }
.sb-page.retake { border-color: color-mix(in srgb, var(--status-err) 55%, transparent); }
.sb-page img { width: 100%; height: 180px; object-fit: contain; background: var(--bg-input); display: block; }
.sb-page figcaption { padding: 7px 9px; display: flex; flex-direction: column; gap: 3px; font-size: .74rem; color: var(--text-primary); }
.sb-page figcaption small { color: var(--text-muted); font-size: .7rem; line-height: 1.35; }
.sb-page-top { display: flex; align-items: center; gap: 6px; }
.sb-qa { font-size: .69rem; padding: 1px 6px; border-radius: 999px; }
.sb-qa.ok { background: color-mix(in srgb, var(--status-ok) 15%, transparent); color: var(--status-ok); }
.sb-qa.warn { background: color-mix(in srgb, var(--status-warn) 16%, transparent); color: var(--status-warn); }
.sb-qa.retake { background: color-mix(in srgb, var(--status-err) 18%, transparent); color: var(--status-err); }
.sb-del { margin-left: auto; border: 0; background: transparent; color: var(--text-muted); cursor: pointer; font-size: .9rem; line-height: 1; padding: 0 3px; }
.sb-del:hover { color: var(--status-err); }
.sb-btn { border: 1px solid var(--border-subtle); background: var(--bg-surface); color: var(--text-primary); cursor: pointer; font: inherit; padding: 5px 12px; border-radius: 999px; font-size: .76rem; text-decoration: none; display: inline-flex; align-items: center; }
.sb-btn:hover { background: var(--bg-hover); }
.sb-btn.primary { background: var(--cta-bg); color: var(--cta-ink); border-color: transparent; font-weight: 600; }
.sb-btn.danger { color: var(--status-err); }
</style>
