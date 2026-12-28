<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import UiIcon from "../components/UiIcon.vue";
import type {
  ModelProviderView,
  ModelRoutingPresetId,
  ModelRoutingView,
  ModelSlotConfig,
  ModelSlotId,
  ModelSlotView,
  ServerToClient,
} from "../../shared/protocol";

const props = defineProps<{
  connected: boolean;
}>();

const emit = defineEmits<{
  (e: "send", msg: Record<string, unknown>): void;
}>();

const routing = ref<ModelRoutingView | null>(null);
const keyDrafts = reactive<Record<string, string>>({});
const urlDrafts = reactive<Record<string, string>>({});
const testNote = reactive<Record<string, { ok: boolean; text: string }>>({});
const busyProvider = ref<string>("");
const presetBanner = ref<string>("");

const showAddCustom = ref(false);
const customDraft = reactive({
  id: "",
  name: "",
  baseUrl: "",
  apiKey: "",
  modelsText: "",
});

const openPicker = ref<string>("");
const pickerQuery = ref<string>("");

function togglePicker(key: string) {
  if (openPicker.value === key) {
    openPicker.value = "";
    pickerQuery.value = "";
  } else {
    openPicker.value = key;
    pickerQuery.value = "";
  }
}

function closePicker() {
  openPicker.value = "";
  pickerQuery.value = "";
}

function onDocClick(ev: MouseEvent) {
  if (!openPicker.value) return;
  const el = ev.target as HTMLElement | null;
  if (el?.closest?.(".mr-combo")) return;
  closePicker();
}

function onDocKey(ev: KeyboardEvent) {
  if (ev.key === "Escape" && openPicker.value) closePicker();
}

onMounted(() => {
  document.addEventListener("click", onDocClick);
  document.addEventListener("keydown", onDocKey);
});

onBeforeUnmount(() => {
  document.removeEventListener("click", onDocClick);
  document.removeEventListener("keydown", onDocKey);
});

function filteredModels(mode: "local" | "cloud", providerId: string): string[] {
  const all = modelsForProvider(mode, providerId);
  const q = pickerQuery.value.trim().toLowerCase();
  if (!q) return all;
  return all.filter((m) => m.toLowerCase().includes(q));
}

function pickModel(slotId: ModelSlotId, which: "main" | "fb", model: string) {
  const d = slotDrafts[slotId];
  if (!d) return;
  if (which === "main") d.model = model;
  else if (d.fallback) d.fallback.model = model;
  closePicker();
  saveSlot(slotId);
}

function refreshProviderModels(mode: "local" | "cloud", providerId: string) {
  if (mode === "local") {
    refresh(true);
    return;
  }
  busyProvider.value = providerId;
  emit("send", { type: "test_model_provider", payload: { id: providerId } });
}

const slotDrafts = reactive<Record<string, ModelSlotConfig>>({});

function syncFromView(v: ModelRoutingView) {
  routing.value = v;
  for (const p of v.providers) {
    if (!(p.id in urlDrafts)) urlDrafts[p.id] = p.baseUrl;
  }
  for (const s of v.slots) {
    slotDrafts[s.id] = {
      id: s.id,
      mode: s.mode,
      providerId: s.providerId,
      model: s.model,
      fallback: s.fallback
        ? { ...s.fallback }
        : {
            enabled: false,
            mode: s.mode === "local" ? "cloud" : "local",
            providerId: s.mode === "local" ? "deepseek" : "ollama",
            model: s.mode === "local" ? "deepseek-chat" : (v.localModels[0] || "qwen3.5:4b"),
          },
    };
  }
}

function handleMessage(msg: ServerToClient) {
  if (msg.type === "model_routing") {
    syncFromView(msg.payload);
    busyProvider.value = "";
    return;
  }
  if (msg.type === "model_provider_test_result") {
    busyProvider.value = "";
    if (msg.payload.id === "__preset__") {
      presetBanner.value = msg.payload.note;
      setTimeout(() => { presetBanner.value = ""; }, 3500);
      return;
    }
    testNote[msg.payload.id] = { ok: msg.payload.ok, text: msg.payload.note };
    if (msg.payload.ok && msg.payload.id in keyDrafts) {
      if (msg.payload.note.startsWith("已保存") || msg.payload.note.startsWith("已清空")) {
        keyDrafts[msg.payload.id] = "";
      }
    }
  }
}

function refresh(refreshLocal = false) {
  emit("send", { type: "get_model_routing", payload: { refreshLocal } });
}

defineExpose({ handleMessage, refresh });

const recommendedProviders = computed(() =>
  (routing.value?.providers ?? []).filter((p) => p.recommended),
);
const extraProviders = computed(() =>
  (routing.value?.providers ?? []).filter((p) => !p.recommended),
);
const allCloudProviders = computed(() => routing.value?.providers ?? []);

function modelsForProvider(mode: "local" | "cloud", providerId: string): string[] {
  if (mode === "local") {
    const locals = routing.value?.localModels ?? [];
    return locals.length ? locals : ["qwen3.5:4b"];
  }
  const p = allCloudProviders.value.find((x) => x.id === providerId);
  return p?.suggestedModels ?? [];
}

function saveProviderCard(p: ModelProviderView) {
  busyProvider.value = p.id;
  emit("send", {
    type: "save_model_provider",
    payload: {
      id: p.id,
      baseUrl: urlDrafts[p.id]?.trim() || p.baseUrl,
      ...(keyDrafts[p.id]?.trim() ? { apiKey: keyDrafts[p.id].trim() } : {}),
    },
  });
}

function clearProviderKey(p: ModelProviderView) {
  busyProvider.value = p.id;
  emit("send", {
    type: "save_model_provider",
    payload: { id: p.id, clearKey: true },
  });
}

function testProviderCard(p: ModelProviderView) {
  busyProvider.value = p.id;
  testNote[p.id] = { ok: true, text: "测试连通性中…" };
  emit("send", {
    type: "test_model_provider",
    payload: {
      id: p.id,
      baseUrl: urlDrafts[p.id]?.trim() || p.baseUrl,
      ...(keyDrafts[p.id]?.trim() ? { apiKey: keyDrafts[p.id].trim() } : {}),
    },
  });
}

function removeCustom(id: string) {
  emit("send", { type: "delete_model_provider", payload: { id } });
}

function submitCustomProvider() {
  const id = (customDraft.id.trim() || customDraft.name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-")).replace(/^-|-$/g, "");
  if (!id || !customDraft.baseUrl.trim()) {
    testNote.__custom__ = { ok: false, text: "请填写标识/名称和 Base URL" };
    return;
  }
  const suggestedModels = customDraft.modelsText
    .split(/[\n,，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  emit("send", {
    type: "save_model_provider",
    payload: {
      id,
      kind: "custom",
      name: customDraft.name.trim() || id,
      baseUrl: customDraft.baseUrl.trim(),
      ...(customDraft.apiKey.trim() ? { apiKey: customDraft.apiKey.trim() } : {}),
      suggestedModels,
    },
  });
  customDraft.id = "";
  customDraft.name = "";
  customDraft.baseUrl = "";
  customDraft.apiKey = "";
  customDraft.modelsText = "";
  showAddCustom.value = false;
  delete testNote.__custom__;
}

function applyPreset(preset: ModelRoutingPresetId) {
  emit("send", { type: "apply_model_preset", payload: { preset } });
}

function onModeChange(slotId: ModelSlotId, mode: "local" | "cloud") {
  const d = slotDrafts[slotId];
  if (!d) return;
  d.mode = mode;
  if (mode === "local") {
    d.providerId = "ollama";
    d.model = routing.value?.localModels[0] || "qwen3.5:4b";
  } else {
    const firstCfg = allCloudProviders.value.find((p) => p.configured) ?? allCloudProviders.value[0];
    d.providerId = firstCfg?.id ?? "deepseek";
    d.model = firstCfg?.suggestedModels[0] ?? "deepseek-chat";
  }
  saveSlot(slotId);
}

function onProviderChange(slotId: ModelSlotId) {
  const d = slotDrafts[slotId];
  if (!d) return;
  const list = modelsForProvider(d.mode, d.providerId);
  if (list.length && !list.includes(d.model)) d.model = list[0];
  saveSlot(slotId);
}

function onFallbackModeChange(slotId: ModelSlotId) {
  const fb = slotDrafts[slotId]?.fallback;
  if (!fb) return;
  if (fb.mode === "local") {
    fb.providerId = "ollama";
    fb.model = routing.value?.localModels[0] || "qwen3.5:4b";
  } else {
    const firstCfg = allCloudProviders.value.find((p) => p.configured) ?? allCloudProviders.value[0];
    fb.providerId = firstCfg?.id ?? "deepseek";
    fb.model = firstCfg?.suggestedModels[0] ?? "deepseek-flash";
  }
  saveSlot(slotId);
}

function onFallbackProviderChange(slotId: ModelSlotId) {
  const fb = slotDrafts[slotId]?.fallback;
  if (!fb) return;
  const list = modelsForProvider(fb.mode, fb.providerId);
  if (list.length && !list.includes(fb.model)) fb.model = list[0];
  saveSlot(slotId);
}

function saveSlot(slotId: ModelSlotId) {
  const d = slotDrafts[slotId];
  if (!d || !d.model.trim()) return;
  emit("send", {
    type: "set_model_slot",
    payload: {
      id: slotId,
      mode: d.mode,
      providerId: d.mode === "local" ? "ollama" : d.providerId,
      model: d.model.trim(),
      ...(d.fallback ? { fallback: { ...d.fallback } } : {}),
    },
  });
}

function slotMetaOf(id: ModelSlotId): ModelSlotView | undefined {
  return routing.value?.slots.find((s) => s.id === id);
}

watch(() => props.connected, (on) => {
  if (on && !routing.value) refresh();
});
</script>

<template>
  <section class="at-card mr-panel">
    <div class="at-card-head">
      <h3 class="at-card-title"><UiIcon name="compass" :size="15" /> 模型与 API 路由</h3>
      <div class="wx-head-actions">
        <span class="at-pill">
          {{ routing ? (routing.privacyActive ? "隐私模式锁定本机" : `本机 Ollama ${routing.localRunning ? `在线 (${routing.localModels.length} 模型)` : "未运行"}`) : "读取中…" }}
        </span>
        <button class="wx-btn sm" :disabled="!connected" @click="refresh(true)"><UiIcon name="refresh" :size="12" /> 刷新配置</button>
      </div>
    </div>

    <p class="hint">
      先填写平台 API Key（通常 1～2 个平台即可），再为各功能分配本机或云端模型；
      <b>② 各功能独立选择本机或云端模型</b>。全局隐私模式开启或单条数据标为 <code>仅本机</code> 时，敏感槽位会在代码层强锁本机、绝不外发。
    </p>

    <div v-if="routing" class="mr-body">

      <div class="mr-presets">
        <div class="mr-subhead">
          <span><UiIcon name="zap" :size="13" /> 快捷方案</span>
          <span v-if="presetBanner" class="mr-ok">{{ presetBanner }}</span>
        </div>
        <div class="mr-preset-grid">
          <button
            v-for="p in routing.presets"
            :key="p.id"
            class="mr-preset-btn"
            :disabled="!connected"
            @click="applyPreset(p.id)"
          >
            <strong>{{ p.name }}</strong>
            <small class="mr-preset-plat">{{ p.platforms }}</small>
            <small>{{ p.desc }}</small>
          </button>
        </div>
      </div>

      <div class="mr-section">
        <div class="mr-subhead">
          <span><UiIcon name="key" :size="13" /> 1. 模型平台（API Key 仅存本机）</span>
        </div>
        <div class="mr-prov-grid">
          <div v-for="p in recommendedProviders" :key="p.id" class="mr-prov-card">
            <div class="mr-prov-top">
              <strong>{{ p.name }}</strong>
              <span class="mr-tag" :class="{ ok: p.configured }">
                {{ p.configured ? `已配置 ····${p.keyTail}` : "未配置" }}
              </span>
            </div>
            <p v-if="p.badge" class="mr-prov-badge">{{ p.badge }}</p>
            <div class="mr-prov-row">
              <input
                v-model="keyDrafts[p.id]"
                type="password"
                class="mr-input"
                :placeholder="p.configured ? '已配置；粘贴新 Key 可替换' : '粘贴 API Key'"
                @keyup.enter="saveProviderCard(p)"
              />
              <button class="kb mini primary" :disabled="!connected || busyProvider === p.id" @click="saveProviderCard(p)">保存</button>
              <button class="kb mini" :disabled="!connected || busyProvider === p.id" @click="testProviderCard(p)">测连通/拉模型</button>
              <button v-if="p.configured" class="kb mini ghost" :disabled="!connected || busyProvider === p.id" @click="clearProviderKey(p)">清空</button>
            </div>
            <p v-if="testNote[p.id]" class="mr-note" :class="testNote[p.id].ok ? 'mr-ok' : 'mr-bad'">
              {{ testNote[p.id].text }}
            </p>
          </div>
        </div>

        <details class="mr-more">
          <summary>更多供应商 / 自定义 OpenAI 兼容端点（{{ extraProviders.filter((x) => x.configured).length }} 个已配）</summary>
          <div class="mr-prov-grid" style="margin-top:8px">
            <div v-for="p in extraProviders" :key="p.id" class="mr-prov-card">
              <div class="mr-prov-top">
                <strong>{{ p.name }}</strong>
                <span class="mr-tag" :class="{ ok: p.configured }">
                  {{ p.configured ? `已配置 ····${p.keyTail}` : "未配置" }}
                </span>
                <button v-if="!p.builtin" class="kb mini ghost" @click="removeCustom(p.id)">删除</button>
              </div>
              <p v-if="p.badge" class="mr-prov-badge">{{ p.badge }}</p>
              <div class="mr-prov-row">
                <input v-model="urlDrafts[p.id]" type="text" class="mr-input" placeholder="Base URL（如 https://.../v1）" />
              </div>
              <div class="mr-prov-row">
                <input
                  v-model="keyDrafts[p.id]"
                  type="password"
                  class="mr-input"
                  :placeholder="p.configured ? '已配置；粘贴新 Key 可替换' : '粘贴 API Key'"
                  @keyup.enter="saveProviderCard(p)"
                />
                <button class="kb mini primary" :disabled="!connected || busyProvider === p.id" @click="saveProviderCard(p)">保存</button>
                <button class="kb mini" :disabled="!connected || busyProvider === p.id" @click="testProviderCard(p)">测连通</button>
                <button v-if="p.configured" class="kb mini ghost" :disabled="!connected || busyProvider === p.id" @click="clearProviderKey(p)">清空</button>
              </div>
              <p v-if="testNote[p.id]" class="mr-note" :class="testNote[p.id].ok ? 'mr-ok' : 'mr-bad'">
                {{ testNote[p.id].text }}
              </p>
            </div>
          </div>

          <div class="mr-custom-bar">
            <button class="kb mini" @click="showAddCustom = !showAddCustom">
              {{ showAddCustom ? "收起自定义端点" : "＋ 添加自定义 OpenAI 兼容端点" }}
            </button>
          </div>
          <div v-if="showAddCustom" class="mr-custom-form">
            <input v-model="customDraft.name" type="text" class="mr-input" placeholder="显示名称（如 我的中转 / 火山方舟）" />
            <input v-model="customDraft.id" type="text" class="mr-input" placeholder="英文标识（可选，如 my-proxy）" />
            <input v-model="customDraft.baseUrl" type="text" class="mr-input" placeholder="Base URL（必填，如 https://example.com/v1）" />
            <input v-model="customDraft.apiKey" type="password" class="mr-input" placeholder="API Key" />
            <input v-model="customDraft.modelsText" type="text" class="mr-input" placeholder="常用模型名（逗号分隔，可稍后测连通自动拉取）" />
            <div class="mr-prov-row">
              <button class="kb mini primary" :disabled="!connected" @click="submitCustomProvider">添加并保存</button>
              <span v-if="testNote.__custom__" class="mr-bad">{{ testNote.__custom__.text }}</span>
            </div>
          </div>
        </details>
      </div>

      <div class="mr-section">
        <div class="mr-subhead">
          <span><UiIcon name="sliders" :size="13" /> 2. 各功能模型分配</span>
        </div>
        <div class="mr-slot-list">
          <div v-for="s in routing.slots" :key="s.id" class="mr-slot-row">
            <div class="mr-slot-info">
              <div class="mr-slot-title">
                <strong>{{ s.label }}</strong>
                <span class="mr-eff">{{ slotMetaOf(s.id)?.effective }}</span>
              </div>
              <small class="mr-slot-desc">{{ s.desc }}</small>
              <small v-if="s.note" class="mr-slot-warn">{{ s.note }}</small>
            </div>

            <div v-if="slotDrafts[s.id]" class="mr-slot-controls">
              <div class="mr-mode-switch">
                <button
                  class="kb mini"
                  :class="{ primary: slotDrafts[s.id].mode === 'local' }"
                  @click="onModeChange(s.id, 'local')"
                >
                  本机
                </button>
                <button
                  class="kb mini"
                  :class="{ primary: slotDrafts[s.id].mode === 'cloud' }"
                  @click="onModeChange(s.id, 'cloud')"
                >
                  云端
                </button>
              </div>

              <select
                v-if="slotDrafts[s.id].mode === 'cloud'"
                v-model="slotDrafts[s.id].providerId"
                class="mr-select"
                @change="onProviderChange(s.id)"
              >
                <option v-for="p in allCloudProviders" :key="p.id" :value="p.id">
                  {{ p.name }}{{ p.configured ? "" : "（未配Key）" }}
                </option>
              </select>
              <span v-else class="mr-local-pill">Ollama</span>

              <div class="mr-combo">
                <input
                  v-model="slotDrafts[s.id].model"
                  class="mr-model-input"
                  placeholder="可直接打字输入模型 ID，或点右侧选列表"
                  @keyup.enter="saveSlot(s.id); closePicker()"
                  @change="saveSlot(s.id)"
                />
                <button
                  type="button"
                  class="kb mini mr-pick-btn"
                  :title="`展开该供应商全部 ${modelsForProvider(slotDrafts[s.id].mode, slotDrafts[s.id].providerId).length} 个可用模型`"
                  @click="togglePicker(`${s.id}:main`)"
                >
                  ▾ {{ modelsForProvider(slotDrafts[s.id].mode, slotDrafts[s.id].providerId).length }}
                </button>
                <div v-if="openPicker === `${s.id}:main`" class="mr-popover">
                  <div class="mr-pop-head">
                    <input
                      v-model="pickerQuery"
                      type="text"
                      class="mr-pop-search"
                      placeholder="搜模型名（如 v4 / vl / qwen / glm）…"
                    />
                    <button
                      type="button"
                      class="kb mini ghost"
                      :disabled="!connected"
                      title="重新向供应商拉取最新实时模型列表"
                      @click="refreshProviderModels(slotDrafts[s.id].mode, slotDrafts[s.id].providerId)"
                    >
                      ↻ 拉取
                    </button>
                    <button type="button" class="kb mini ghost" @click="closePicker">✕</button>
                  </div>
                  <div class="mr-pop-list">
                    <button
                      v-for="m in filteredModels(slotDrafts[s.id].mode, slotDrafts[s.id].providerId)"
                      :key="m"
                      type="button"
                      class="mr-pop-item"
                      :class="{ active: slotDrafts[s.id].model === m }"
                      @click="pickModel(s.id, 'main', m)"
                    >
                      {{ m }}
                    </button>
                    <div
                      v-if="!filteredModels(slotDrafts[s.id].mode, slotDrafts[s.id].providerId).length"
                      class="mr-pop-empty"
                    >
                      没找到匹配项 —— 也可以直接在左侧输入框手打任意模型 ID 后回车保存
                    </div>
                  </div>
                </div>
              </div>

              <label v-if="slotDrafts[s.id].fallback" class="mr-fb-toggle" title="主模型不可用时自动切换备用模型（隐私模式下不切云端）">
                <input
                  v-model="slotDrafts[s.id].fallback!.enabled"
                  type="checkbox"
                  @change="saveSlot(s.id)"
                />
                <span>兜底</span>
              </label>
              <template v-if="slotDrafts[s.id].fallback?.enabled">
                <select
                  v-model="slotDrafts[s.id].fallback!.mode"
                  class="mr-select sm"
                  @change="onFallbackModeChange(s.id)"
                >
                  <option value="local">本机</option>
                  <option value="cloud">云端</option>
                </select>
                <select
                  v-if="slotDrafts[s.id].fallback!.mode === 'cloud'"
                  v-model="slotDrafts[s.id].fallback!.providerId"
                  class="mr-select sm"
                  @change="onFallbackProviderChange(s.id)"
                >
                  <option v-for="p in allCloudProviders" :key="p.id" :value="p.id">{{ p.name }}</option>
                </select>
                <div class="mr-combo sm">
                  <input
                    v-model="slotDrafts[s.id].fallback!.model"
                    class="mr-model-input sm"
                    placeholder="手打或选兜底模型"
                    @keyup.enter="saveSlot(s.id); closePicker()"
                    @change="saveSlot(s.id)"
                  />
                  <button
                    type="button"
                    class="kb mini mr-pick-btn"
                    :title="`展开该供应商全部 ${modelsForProvider(slotDrafts[s.id].fallback!.mode, slotDrafts[s.id].fallback!.providerId).length} 个可用模型`"
                    @click="togglePicker(`${s.id}:fb`)"
                  >
                    ▾ {{ modelsForProvider(slotDrafts[s.id].fallback!.mode, slotDrafts[s.id].fallback!.providerId).length }}
                  </button>
                  <div v-if="openPicker === `${s.id}:fb`" class="mr-popover">
                    <div class="mr-pop-head">
                      <input
                        v-model="pickerQuery"
                        type="text"
                        class="mr-pop-search"
                        placeholder="搜兜底模型名…"
                      />
                      <button
                        type="button"
                        class="kb mini ghost"
                        :disabled="!connected"
                        title="重新向供应商拉取最新实时模型列表"
                        @click="refreshProviderModels(slotDrafts[s.id].fallback!.mode, slotDrafts[s.id].fallback!.providerId)"
                      >
                        ↻ 拉取
                      </button>
                      <button type="button" class="kb mini ghost" @click="closePicker">✕</button>
                    </div>
                    <div class="mr-pop-list">
                      <button
                        v-for="m in filteredModels(slotDrafts[s.id].fallback!.mode, slotDrafts[s.id].fallback!.providerId)"
                        :key="m"
                        type="button"
                        class="mr-pop-item"
                        :class="{ active: slotDrafts[s.id].fallback!.model === m }"
                        @click="pickModel(s.id, 'fb', m)"
                      >
                        {{ m }}
                      </button>
                      <div
                        v-if="!filteredModels(slotDrafts[s.id].fallback!.mode, slotDrafts[s.id].fallback!.providerId).length"
                        class="mr-pop-empty"
                      >
                        没找到匹配项 —— 也可以直接在左侧输入框手打任意模型 ID 后回车保存
                      </div>
                    </div>
                  </div>
                </div>
              </template>
            </div>
          </div>
        </div>
      </div>
    </div>
    <p v-else class="placeholder">正在读取模型路由配置…</p>
  </section>
</template>

<style scoped>
.mr-body { display: flex; flex-direction: column; gap: 16px; }
.mr-subhead { display: flex; align-items: center; justify-content: space-between; font-size: 13.5px; font-weight: 600; margin-bottom: 8px; color: var(--text-primary); }
.mr-preset-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; }
.mr-preset-btn {
  text-align: left; padding: 12px 14px; border-radius: 12px; border: 1px solid var(--border-subtle);
  background: var(--bg-elevated); color: var(--text-primary); cursor: pointer; display: flex; flex-direction: column; gap: 4px; transition: border-color .15s, background .15s;
}
.mr-preset-btn:hover:not(:disabled) { border-color: var(--accent-border); background: var(--accent-soft); }
.mr-preset-plat { color: var(--accent); font-weight: 600; }
.mr-preset-btn small { font-size: 11.5px; color: var(--text-secondary); line-height: 1.4; }

.mr-prov-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 10px; }
.mr-prov-card { padding: 12px 14px; border-radius: 12px; border: 1px solid var(--border-subtle); background: var(--bg-elevated); display: flex; flex-direction: column; gap: 7px; }
.mr-prov-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; color: var(--text-primary); }
.mr-tag { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: var(--bg-surface); border: 1px solid var(--border-subtle); color: var(--text-muted); }
.mr-tag.ok { background: color-mix(in srgb, var(--status-ok) 15%, transparent); border-color: color-mix(in srgb, var(--status-ok) 32%, transparent); color: var(--status-ok); }
.mr-prov-badge { margin: 0; font-size: 11.5px; color: var(--text-secondary); }
.mr-prov-row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.mr-input {
  flex: 1 1 160px; min-width: 120px; padding: 6px 9px; border-radius: 8px;
  border: 1px solid var(--border-subtle); background: var(--bg-input); color: var(--text-primary); font-size: 12px;
}
.mr-note { margin: 0; font-size: 11.5px; }
.mr-ok { color: var(--status-ok); }
.mr-bad { color: var(--status-err); }

.mr-more { margin-top: 8px; padding: 10px 12px; border-radius: 10px; border: 1px dashed var(--border-strong); background: var(--bg-elevated); }
.mr-more summary { cursor: pointer; font-size: 12.5px; color: var(--text-secondary); }
.mr-custom-bar { margin-top: 8px; }
.mr-custom-form { margin-top: 8px; display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 6px; }

.mr-slot-list { display: flex; flex-direction: column; gap: 10px; }
.mr-slot-row {
  padding: 12px 14px; border-radius: 12px; border: 1px solid var(--border-subtle);
  background: var(--bg-elevated); display: flex; flex-direction: column; gap: 8px;
}
.mr-slot-info { display: flex; flex-direction: column; gap: 3px; }
.mr-slot-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; color: var(--text-primary); }
.mr-eff { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); }
.mr-slot-desc { font-size: 11.5px; color: var(--text-secondary); }
.mr-slot-warn { font-size: 11.5px; color: var(--status-warn); }
.mr-slot-controls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.mr-mode-switch { display: inline-flex; gap: 3px; }
.mr-local-pill { font-size: 12px; padding: 4px 10px; border-radius: 999px; background: color-mix(in srgb, var(--status-ok) 14%, transparent); color: var(--status-ok); }
.mr-select, .mr-model-input {
  padding: 5px 9px; border-radius: 8px; border: 1px solid var(--border-subtle);
  background: var(--bg-input); color: var(--text-primary); font-size: 12px;
}
.mr-model-input { min-width: 190px; flex: 0 1 230px; }
.mr-model-input.sm { min-width: 130px; flex: 0 1 160px; }
.mr-select.sm { font-size: 11.5px; }
.mr-fb-toggle { display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; color: var(--text-secondary); cursor: pointer; margin-left: 4px; }
.mr-combo { position: relative; display: inline-flex; align-items: center; gap: 4px; }
.mr-pick-btn { padding: 4px 9px; font-size: 11.5px; white-space: nowrap; }
.mr-popover {
  position: absolute; top: calc(100% + 4px); left: 0; z-index: 40;
  width: 320px; max-width: 85vw; padding: 10px; border-radius: 12px;
  background: var(--bg-surface); border: 1px solid var(--accent-border); box-shadow: var(--shadow-pop);
  display: flex; flex-direction: column; gap: 6px;
}
.mr-pop-head { display: flex; gap: 4px; align-items: center; }
.mr-pop-search {
  flex: 1; min-width: 0; padding: 6px 9px; border-radius: 8px;
  border: 1px solid var(--border-subtle); background: var(--bg-input); color: var(--text-primary); font-size: 12px;
}
.mr-pop-list { max-height: 240px; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
.mr-pop-item {
  text-align: left; padding: 6px 9px; border-radius: 7px; border: none;
  background: transparent; color: var(--text-primary); font-size: 12px; cursor: pointer; word-break: break-all;
}
.mr-pop-item:hover { background: var(--bg-hover); }
.mr-pop-item.active { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.mr-pop-empty { padding: 10px 6px; font-size: 11.5px; color: var(--text-muted); text-align: center; }
</style>
