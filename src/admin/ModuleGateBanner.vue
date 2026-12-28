<script setup lang="ts">

import { computed, onMounted, ref, watch } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";
import { useModulesOverview } from "./useModulesOverview";

const props = defineProps<{
  moduleId: string;
  active?: boolean;
}>();
const emit = defineEmits<{ navigate: [target: string] }>();

const API = `http://127.0.0.1:${BRAIN_PORT}`;
const { overview, refresh: refreshShared, applySnapshot } = useModulesOverview();
const busy = ref(false);
const localErr = ref("");

const item = computed(() => {
  if (!overview.value) return null;
  const all = [...(overview.value.connections ?? []), ...(overview.value.localModels ?? [])];
  return all.find((x) => x.id === props.moduleId) ?? null;
});

const shouldShow = computed(() => {
  if (!item.value) return false;
  if (item.value.installed) return false;
  return item.value.canInstallOnline;
});

async function refresh(force = false) {
  await refreshShared({ force, silent: true });
}

async function installNow() {
  if (!item.value || busy.value) return;
  busy.value = true;
  localErr.value = "";
  try {
    const r = await fetch(`${API}/api/modules/install`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: item.value.id }),
    });
    const d = (await r.json()) as { ok?: boolean; error?: string; overview?: any };
    if (!d.ok) {
      localErr.value = d.error || "启动安装失败";
    } else if (d.overview) {
      applySnapshot(d.overview);
    } else {
      await refresh(true);
    }
  } catch {
    localErr.value = "未能连接本机大脑";
  } finally {
    busy.value = false;
  }
}

watch(() => props.active, (on) => {
  if (on !== false) void refresh();
});
onMounted(() => {
  if (props.active !== false) void refresh();
});
</script>

<template>
  <div v-if="shouldShow && item" class="at-notice warn mgb-banner">
    <UiIcon name="layers" :size="15" />
    <div class="mgb-copy">
      <div class="mgb-head">
        <strong>尚未安装「{{ item.name }}」扩展</strong>
        <span class="at-pill at-num">约 {{ item.approxMb }} MB</span>
      </div>
      <span class="mgb-sub">
        {{ localErr || (item.installState.status !== "idle" ? item.installState.message : item.summary) }}
      </span>
    </div>
    <div class="mgb-acts">
      <button
        type="button"
        class="wx-btn sm primary"
        :disabled="busy || item.installState.status === 'downloading' || item.installState.status === 'extracting'"
        @click="installNow"
      >
        <UiIcon name="download" :size="12" />
        {{ item.installState.status === "downloading" ? `下载中 ${item.installState.progress}%` : "安装" }}
      </button>
      <button type="button" class="wx-btn sm" @click="emit('navigate', 'settings:modules')">
        模块中心
      </button>
    </div>
  </div>
</template>

<style scoped>
.mgb-banner {
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}

.mgb-copy {
  flex: 1;
  min-width: 220px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.mgb-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 0.84rem;
}

.mgb-sub {
  font-size: 0.77rem;
  color: var(--text-secondary);
  line-height: 1.45;
}

.mgb-acts {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
</style>
