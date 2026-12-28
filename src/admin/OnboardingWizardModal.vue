<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";
import { useModulesOverview, type SharedModuleItemView } from "./useModulesOverview";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{
  close: [];
  navigate: [target: string];
  modulesChanged: [hiddenTabs: string[]];
}>();

const API = `http://127.0.0.1:${BRAIN_PORT}`;
const step = ref<1 | 2 | 3>(1);
const { overview, refresh: refreshShared, applySnapshot } = useModulesOverview();
const busy = ref(false);
const statusNote = ref("");
const quickProvider = ref<"deepseek" | "siliconflow" | "dashscope">("deepseek");
const quickApiKey = ref("");
const quickKeySaved = ref(false);
const quickKeyNote = ref("");
const quickKeyBusy = ref(false);

async function probeQuickKey() {
  try {
    const r = await fetch(`${API}/api/setup/quick-key`);
    const d = (await r.json()) as { ok?: boolean; hasAnyChatKey?: boolean };
    if (d.ok && d.hasAnyChatKey) quickKeySaved.value = true;
  } catch {  }
}

async function saveQuickKey() {
  const key = quickApiKey.value.trim();
  if (key.length < 16) {
    quickKeyNote.value = "请粘贴完整 API Key（至少 16 个字符）";
    return;
  }
  quickKeyBusy.value = true;
  quickKeyNote.value = "";
  try {
    const r = await fetch(`${API}/api/setup/quick-key`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: quickProvider.value, apiKey: key }),
    });
    const d = (await r.json()) as { ok?: boolean; note?: string };
    if (d.ok) {
      quickKeySaved.value = true;
      quickApiKey.value = "";
      quickKeyNote.value = d.note || "已保存并激活，现在就可以直接开聊！";
    } else {
      quickKeyNote.value = d.note || "保存失败，请检查 Key 格式";
    }
  } catch {
    quickKeyNote.value = "连接大脑失败，请确认后端正在运行";
  } finally {
    quickKeyBusy.value = false;
  }
}

const missingEnabledConns = computed(() =>
  (overview.value?.connections ?? []).filter((c) => c.enabled && !c.installed && c.canInstallOnline),
);

async function load() {
  const ov = await refreshShared({ force: true, silent: true });
  if (ov) emit("modulesChanged", ov.hiddenNavTabs);
  await probeQuickKey();
}

async function selectPreset(presetId: string) {
  busy.value = true;
  try {
    const r = await fetch(`${API}/api/modules/preset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: presetId }),
    });
    const d = (await r.json()) as { ok?: boolean; overview?: any };
    if (d.ok && d.overview) {
      applySnapshot(d.overview);
      emit("modulesChanged", d.overview.hiddenNavTabs);
    }
  } catch {
    statusNote.value = "保存硬件档位失败，请确认本机大脑正在运行。";
  } finally {
    busy.value = false;
  }
}

async function toggleConn(c: SharedModuleItemView) {
  busy.value = true;
  try {
    const r = await fetch(`${API}/api/modules/toggle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: c.id, enabled: !c.enabled }),
    });
    const d = (await r.json()) as { ok?: boolean; overview?: any };
    if (d.ok && d.overview) {
      applySnapshot(d.overview);
      emit("modulesChanged", d.overview.hiddenNavTabs);
    }
  } catch {
    statusNote.value = "切换连接模块失败，请稍后重试。";
  } finally {
    busy.value = false;
  }
}

async function installMissingChecked() {
  busy.value = true;
  statusNote.value = "正在后台触发所需扩展包下载…";
  try {
    for (const c of missingEnabledConns.value) {
      const r = await fetch(`${API}/api/modules/install`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: c.id }),
      });
      const d = (await r.json()) as { overview?: any };
      if (d?.overview) applySnapshot(d.overview);
    }
    statusNote.value = "已开始在后台拉取所选扩展包，可随时在「设置 → 模块与模型」查看进度。";
  } catch {
    statusNote.value = "触发扩展包下载失败，请确认网络连接与本机大脑状态。";
  } finally {
    busy.value = false;
  }
}

async function finish(targetTab?: string) {
  busy.value = true;
  try {
    await fetch(`${API}/api/modules/onboarding`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ completed: true }),
    });
  } catch {  } finally {
    busy.value = false;
    emit("close");
    if (targetTab) emit("navigate", targetTab);
  }
}

watch(() => props.open, (on) => {
  if (on) {
    step.value = 1;
    statusNote.value = "";
    void load();
  }
});
onMounted(() => {
  if (props.open) void load();
});
</script>

<template>
  <Teleport to="body">
    <div v-if="props.open" class="ow-backdrop" role="dialog" aria-modal="true" aria-label="Partita 首次配置向导" tabindex="-1" @keydown.esc="finish()" @click.self="finish()">
      <div class="at-card ow-modal">
        <header class="ow-head">
          <div>
            
            <h2 class="ow-title">
              <span class="at-ic-badge accent"><UiIcon name="sparkles" :size="16" /></span>
              按你的电脑与习惯，定制 Partita 模块
            </h2>
          </div>
          <button type="button" class="wx-btn sm" @click="finish()">稍后再说</button>
        </header>

        <div class="ow-steps">
          <button type="button" class="ow-step-pill" :class="{ on: step === 1 }" @click="step = 1">1. 选择硬件档位</button>
          <button type="button" class="ow-step-pill" :class="{ on: step === 2 }" @click="step = 2">2. 勾选控制台连接</button>
          <button type="button" class="ow-step-pill" :class="{ on: step === 3 }" @click="step = 3">3. 填写 API Key</button>
        </div>

        <section v-if="step === 1 && overview" class="ow-body">
          <p class="at-card-desc">
            精简版已内置默认形象与云端模型配置；本地大模型默认不安装，减少内存占用。
          </p>
          <div class="at-grid-3">
            <button
              v-for="p in overview.presets"
              :key="p.id"
              type="button"
              class="ow-preset"
              :class="{ 'is-active': overview.preset === p.id }"
              :disabled="busy"
              @click="selectPreset(p.id)"
            >
              <div class="ow-preset-top">
                <strong>{{ p.label }}</strong>
                <span class="at-pill" :class="overview.preset === p.id ? 'accent' : ''">约 {{ p.approxTotalMb }} MB</span>
              </div>
              <p class="ow-preset-desc">{{ p.desc }}</p>
            </button>
          </div>
        </section>

        <section v-else-if="step === 2 && overview" class="ow-body">
          <p class="at-card-desc">
            取消勾选的模块会隐藏对应导航并停止后台同步，之后可随时在「设置 → 模块与模型」重新开启。
          </p>
          <div class="at-list ow-conn-list">
            <label v-for="c in overview.connections" :key="c.id" class="at-row ow-conn-row">
              <div class="ow-conn-copy">
                <div class="ow-conn-top">
                  <strong>{{ c.name }}</strong>
                  <span class="at-pill" :class="c.installed ? 'ok' : 'warn'">{{ c.installed ? "已就绪" : `需拉取 ~${c.approxMb} MB` }}</span>
                </div>
                <span class="ow-conn-sub">{{ c.summary }}</span>
              </div>
              <input type="checkbox" :checked="c.enabled" :disabled="busy" @change="toggleConn(c)" />
            </label>
          </div>
          <div v-if="missingEnabledConns.length" class="at-notice ow-missing-bar">
            <UiIcon name="download" :size="14" />
            <span>已勾选的模块中有 {{ missingEnabledConns.length }} 项待拉取扩展依赖。</span>
            <button type="button" class="wx-btn sm primary" :disabled="busy" @click="installMissingChecked">
              立即后台下载
            </button>
          </div>
          <p v-if="statusNote" class="hint" style="margin:6px 0 0">{{ statusNote }}</p>
        </section>

        <section v-else-if="step === 3" class="ow-body">
          <div class="at-notice" :class="quickKeySaved ? 'ok' : ''">
            <UiIcon :name="quickKeySaved ? 'check-circle' : 'key'" :size="15" />
            <div>
              <strong>{{ quickKeySaved ? "云端对话 Key 已就绪，随时可以开聊！" : "填写 1 个 API Key 即可开始使用" }}</strong>
              <p style="margin:4px 0 0;font-size:0.79rem;color:var(--text-secondary)">
                其余语音/看图/本地模型都可以后按需配置，密钥仅存你本机数据目录，绝不上传。
              </p>
            </div>
          </div>

          <div class="ow-quick-key">
            <select v-model="quickProvider" aria-label="选择云端模型服务商" class="wx-text-in ow-qk-prov" :disabled="quickKeyBusy">
              <option value="deepseek">DeepSeek（推荐，性价比最高）</option>
              <option value="siliconflow">硅基流动 SiliconFlow</option>
              <option value="dashscope">阿里通义千问 DashScope</option>
            </select>
            <input
              v-model="quickApiKey"
              type="password"
              aria-label="输入 API Key"
              autocomplete="off"
              class="wx-text-in ow-qk-in"
              placeholder="粘贴 sk-... API Key"
              :disabled="quickKeyBusy"
              @keyup.enter="saveQuickKey"
            />
            <button type="button" class="wx-btn primary" :disabled="quickKeyBusy || quickApiKey.trim().length < 16" @click="saveQuickKey">
              {{ quickKeyBusy ? "校验中…" : "保存并生效" }}
            </button>
          </div>
          <p v-if="quickKeyNote" class="hint" style="margin:6px 0 0">{{ quickKeyNote }}</p>

          <div class="at-grid-2" style="margin-top:12px">
            <div class="ow-tip-box">
              <strong><UiIcon name="shield" :size="14" /> 数据仅保存在本机</strong>
              <p>记忆、人物、文件索引与聊天记录均保存在本机；换机时可导出备份压缩包迁移。</p>
            </div>
            <div class="ow-tip-box">
              <strong><UiIcon name="cpu" :size="14" /> 随时按需增删本地模型</strong>
              <p>语音识别、声纹、语义检索等扩展均可随时在「模块与模型」中按需安装或卸载。</p>
            </div>
          </div>
        </section>

        <section v-else class="ow-body">
          <div class="at-notice">
            <UiIcon name="refresh" :size="15" />
            <span>正在连接本机大脑加载模块配置…</span>
            <button type="button" class="wx-btn sm" :disabled="busy" @click="load()">重试</button>
          </div>
        </section>

        <footer class="ow-foot">
          <button v-if="step > 1" type="button" class="wx-btn sm" @click="step = (step - 1) as 1 | 2">上一步</button>
          <span class="ow-spacer"></span>
          <button v-if="step < 3" type="button" class="wx-btn primary" @click="step = (step + 1) as 2 | 3">下一步</button>
          <template v-else>
            <button type="button" class="wx-btn" :disabled="busy" @click="finish('settings:models')">高级模型路由</button>
            <button type="button" class="wx-btn primary" :disabled="busy" @click="finish(quickKeySaved ? 'chat' : 'today')">
              <UiIcon :name="quickKeySaved ? 'chat' : 'sparkles'" :size="13" /> {{ quickKeySaved ? "立刻开始聊天" : "进入今日总览" }}
            </button>
          </template>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.ow-backdrop {
  position: fixed;
  inset: 0;
  z-index: 950;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(8, 10, 15, 0.68);
  backdrop-filter: blur(8px);
}

.ow-modal {
  width: min(760px, 100%);
  max-height: 88vh;
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 22px 24px;
  box-shadow: var(--shadow-pop);
}

.ow-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
}

.ow-title {
  margin: 4px 0 0;
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 1.15rem;
  font-weight: 660;
  color: var(--text-primary);
}

.ow-steps {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.ow-step-pill {
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font: inherit;
  font-size: 0.77rem;
  font-weight: 550;
  cursor: pointer;
}

.ow-step-pill.on {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 630;
}

.ow-body {
  overflow-y: auto;
  min-height: 220px;
  padding-right: 2px;
}

.ow-preset {
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 13px;
  border-radius: 11px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font: inherit;
  cursor: pointer;
}

.ow-preset.is-active {
  border-color: var(--accent-border);
  background: linear-gradient(135deg, var(--accent-soft) 0%, var(--bg-elevated) 92%);
  box-shadow: inset 2.5px 0 0 var(--accent);
}

.ow-preset-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 0.85rem;
}

.ow-preset-desc {
  margin: 0;
  font-size: 0.75rem;
  line-height: 1.5;
  color: var(--text-secondary);
}

.ow-conn-list {
  max-height: 260px;
  overflow-y: auto;
}

.ow-conn-row {
  cursor: pointer;
  padding: 9px 4px;
}

.ow-conn-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.ow-conn-top {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 0.84rem;
}

.ow-conn-sub {
  font-size: 0.75rem;
  color: var(--text-muted);
}

.ow-missing-bar {
  margin-top: 10px;
  align-items: center;
}

.ow-missing-bar button {
  margin-left: auto;
}

.ow-quick-key {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 12px;
}

.ow-qk-prov {
  flex: 0 1 220px;
}

.ow-qk-in {
  flex: 1 1 200px;
}

.ow-tip-box {
  padding: 13px 14px;
  border-radius: 11px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}

.ow-tip-box strong {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.84rem;
  color: var(--text-primary);
}

.ow-tip-box p {
  margin: 6px 0 0;
  font-size: 0.77rem;
  line-height: 1.55;
  color: var(--text-secondary);
}

.ow-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
}

.ow-spacer {
  flex: 1;
}
</style>
