<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";

const props = defineProps<{ active: boolean }>();

interface DbItemView {
  name: string;
  label: string;
  mainBytes: number;
  walBytes: number;
  totalBytes: number;
  totalMb: number;
  status: "ok" | "warn" | "bloated";
  canCompact: boolean;
  canPruneObserved: boolean;
}

interface StorageOverview {
  totalBytes: number;
  totalMb: number;
  bloatedCount: number;
  warnCount: number;
  dbs: DbItemView[];
  checkedAt: string;
}

const API = `http://127.0.0.1:${BRAIN_PORT}/api/system/db-storage`;
const overview = ref<StorageOverview | null>(null);
const busyDb = ref("");
const note = ref("");

async function refresh() {
  try {
    const r = await fetch(API);
    const d = (await r.json()) as StorageOverview & { ok?: boolean };
    if (d.ok) overview.value = d;
  } catch {  }
}

async function compactAllWal() {
  busyDb.value = "__all__";
  note.value = "";
  try {
    const r = await fetch(`${API}/compact`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const d = (await r.json()) as { ok?: boolean; note?: string; storage?: StorageOverview };
    if (d.storage) overview.value = d.storage;
    note.value = d.note || (d.ok ? "日志同步完成" : "整理失败");
  } catch {
    note.value = "请求失败，请确认大脑在线";
  } finally {
    busyDb.value = "";
  }
}

async function compactOne(db: DbItemView, pruneObservedDays?: number) {
  if (pruneObservedDays && !window.confirm(`清理 ${db.name} 中超过 ${pruneObservedDays} 天且未关联事件的陈旧见闻，并压缩空间？（不影响核心记忆和待办）`)) {
    return;
  }
  busyDb.value = db.name;
  note.value = "";
  try {
    const r = await fetch(`${API}/compact`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dbName: db.name, ...(pruneObservedDays ? { pruneObservedDays } : {}) }),
    });
    const d = (await r.json()) as { ok?: boolean; note?: string; storage?: StorageOverview };
    if (d.storage) overview.value = d.storage;
    note.value = d.note || (d.ok ? "瘦身完成" : "瘦身失败");
  } catch {
    note.value = "请求失败，请确认大脑在线";
  } finally {
    busyDb.value = "";
  }
}

function fmtMb(bytes: number): string {
  return `${(bytes / 1_048_576).toFixed(2)} MB`;
}

watch(() => props.active, (on) => {
  if (on) void refresh();
});
onMounted(() => {
  if (props.active) void refresh();
});
defineExpose({ refresh });
</script>

<template>
  <section class="at-card">
    <div class="at-card-head">
      <div>
        <h3 class="at-card-title"><UiIcon name="database" :size="15" /> 本机存储清理</h3>
        <p class="at-card-desc" style="margin:3px 0 0">
          查看本机各数据文件占用，可按需整理释放空闲空间，或清理过期见闻记录。
        </p>
      </div>
      <div class="dbgov-actions">
        <span v-if="overview" class="at-pill" :class="overview.bloatedCount > 0 ? 'warn' : 'ok'">
          合计 {{ overview.totalMb.toFixed(1) }} MB
          <template v-if="overview.bloatedCount > 0"> · {{ overview.bloatedCount }} 库偏大</template>
        </span>
        <button type="button" class="wx-btn sm" :disabled="Boolean(busyDb)" @click="compactAllWal">
          {{ busyDb === "__all__" ? "整理中…" : "整理临时日志" }}
        </button>
        <button type="button" class="wx-btn sm" :disabled="Boolean(busyDb)" @click="refresh">
          <UiIcon name="refresh" :size="12" /> 刷新
        </button>
      </div>
    </div>

    <div v-if="note" class="at-notice ok dbgov-note">
      <UiIcon name="check" :size="13" />
      <span>{{ note }}</span>
    </div>

    <div v-if="!overview" class="at-empty">正在读取本机数据库占用…</div>
    <div v-else-if="!overview.dbs.length" class="at-empty">暂无数据库文件。</div>
    <div v-else class="energy-event-table-wrap">
      <table class="energy-event-table">
        <thead>
          <tr>
            <th>数据库</th>
            <th>主数据</th>
            <th>临时日志</th>
            <th>总计</th>
            <th>状态</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="db in overview.dbs" :key="db.name">
            <td>
              <strong class="at-mono">{{ db.name }}</strong>
              <div class="dbgov-label">{{ db.label }}</div>
            </td>
            <td class="at-num">{{ fmtMb(db.mainBytes) }}</td>
            <td class="at-num">{{ fmtMb(db.walBytes) }}</td>
            <td class="at-num"><strong>{{ db.totalMb.toFixed(2) }} MB</strong></td>
            <td>
              <span class="at-pill" :class="db.status === 'bloated' ? 'warn' : db.status === 'warn' ? 'accent' : 'ok'">
                {{ db.status === "bloated" ? "偏大，建议整理" : db.status === "warn" ? "中等" : "健康" }}
              </span>
            </td>
            <td class="dbgov-ops">
              <button
                type="button"
                class="wx-btn sm"
                :disabled="Boolean(busyDb)"
                @click="compactOne(db)"
              >{{ busyDb === db.name ? "整理中…" : "压缩空间" }}</button>
              <button
                v-if="db.canPruneObserved"
                type="button"
                class="wx-btn sm"
                :disabled="Boolean(busyDb)"
                @click="compactOne(db, 90)"
              >清90天旧见闻</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.dbgov-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.dbgov-note {
  margin-bottom: 10px;
}

.dbgov-label {
  font-size: 0.72rem;
  color: var(--text-muted);
}

.dbgov-ops {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
</style>
