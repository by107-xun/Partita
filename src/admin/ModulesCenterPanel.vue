<script setup lang="ts">

import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";
import { useModulesOverview, type SharedModuleItemView as ModuleItemView, type SharedModulesOverview as ModulesOverview } from "./useModulesOverview";

const props = defineProps<{ active: boolean }>();
const emit = defineEmits<{
  navigate: [target: string];
  modulesChanged: [hiddenTabs: string[]];
  openOnboarding: [];
}>();

const API = `http://127.0.0.1:${BRAIN_PORT}`;
const { overview, loading, refresh: refreshShared, applySnapshot } = useModulesOverview();
const subLayer = ref<"connection" | "local_model">("connection");
const noticeText = ref("");
const noticeTone = ref<"ok" | "err" | "warn">("ok");
const busyId = ref("");
const importBusy = ref(false);

const repoDraft = ref("by107-xun/soul-link");
const tagDraft = ref("v0.2.0");
const mirrorDraft = ref("");
const updateChecking = ref(false);
const updateInfo = ref<{
  ok: boolean;
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  summary: string;
  offline?: boolean;
  error?: string;
} | null>(null);
let pollTimer: number | null = null;

async function checkUpdates() {
  updateChecking.value = true;
  try {
    const r = await fetch(`${API}/api/modules/update-check?force=1`);
    updateInfo.value = (await r.json()) as typeof updateInfo.value;
    if (updateInfo.value?.hasUpdate) {
      showNotice(`发现新版本 v${updateInfo.value.latestVersion}（当前 v${updateInfo.value.currentVersion}），可前往 GitHub Releases 更新。`, "warn");
    } else if (updateInfo.value?.ok) {
      showNotice(`当前 v${updateInfo.value.currentVersion} 已是最新发行版本。`, "ok");
    } else {
      showNotice(`版本检查未连通 GitHub（${updateInfo.value?.error || "离线"}），不影响本机使用。`, "warn");
    }
  } catch {
    showNotice("未能连接本机大脑执行更新检查。", "err");
  } finally {
    updateChecking.value = false;
  }
}

const MODEL_GROUPS: Array<{ key: "voice" | "judge_vec" | "vision" | "llm"; label: string; icon: string; desc: string }> = [
  { key: "voice", label: "本地语音模型（核人 / 听写 / 离线发音）", icon: "mic", desc: "未安装时自动使用云端语音识别或在线发音。" },
  { key: "judge_vec", label: "本地判断器与语义向量", icon: "cpu", desc: "按需启用本地语义检索；未安装时自动使用关键词检索。" },
  { key: "vision", label: "本地视觉与看图模型", icon: "eye", desc: "手势模型约 7.5 MB；本地看图模型对内存和显卡要求较高，默认推荐云端看图。" },
  { key: "llm", label: "本地大模型（高配独显可选）", icon: "sparkles", desc: "轻薄本建议使用云端模型，避免占用过多本机内存。" },
];

const hasActiveDownload = computed(() => {
  if (!overview.value) return false;
  return [...overview.value.connections, ...overview.value.localModels].some(
    (m) => m.installState.status === "downloading" || m.installState.status === "extracting",
  );
});

const buildModeLabel = computed(() => {
  const mode = overview.value?.buildMode;
  if (mode === "core") return "精简版";
  if (mode === "full") return "完整版";
  return "开发版";
});

function modelsByGroup(group: "voice" | "judge_vec" | "vision" | "llm"): ModuleItemView[] {
  return (overview.value?.localModels ?? []).filter((m) => m.modelGroup === group);
}

function tierBadge(tier?: "green" | "yellow" | "red"): { cls: string; text: string } {
  if (tier === "green") return { cls: "ok", text: "轻薄本友好" };
  if (tier === "yellow") return { cls: "warn", text: "建议 ≥8GB 内存" };
  return { cls: "err", text: "需高配独显" };
}

function showNotice(text: string, tone: "ok" | "err" | "warn" = "ok") {
  noticeText.value = text;
  noticeTone.value = tone;
}

function syncPolling() {
  if (hasActiveDownload.value && props.active) {
    if (!pollTimer) {
      pollTimer = window.setInterval(() => { void loadOverview(true); }, 1500);
    }
  } else if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function loadOverview(silent = false) {
  const ov = await refreshShared({ force: true, silent });
  if (ov) {
    if (!silent) {
      repoDraft.value = ov.githubRepo;
      tagDraft.value = ov.releaseTag;
      mirrorDraft.value = ov.mirrorPrefix;
    }
    emit("modulesChanged", ov.hiddenNavTabs);
    syncPolling();
  }
}

async function toggleConn(item: ModuleItemView) {
  busyId.value = item.id;
  try {
    const r = await fetch(`${API}/api/modules/toggle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: item.id, enabled: !item.enabled }),
    });
    const d = (await r.json()) as { ok?: boolean; overview?: ModulesOverview; error?: string };
    if (d.ok && d.overview) {
      applySnapshot(d.overview);
      emit("modulesChanged", d.overview.hiddenNavTabs);
      showNotice(`已${!item.enabled ? "启用" : "隐藏"}「${item.name}」，左侧控制台导航已实时同步。`, "ok");
    } else {
      showNotice(d.error || "切换失败", "err");
    }
  } catch {
    showNotice("无法连接本机大脑", "err");
  } finally {
    busyId.value = "";
  }
}

async function applyPreset(presetId: string) {
  busyId.value = `preset:${presetId}`;
  try {
    const r = await fetch(`${API}/api/modules/preset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: presetId }),
    });
    const d = (await r.json()) as { ok?: boolean; overview?: ModulesOverview; error?: string };
    if (d.ok && d.overview) {
      applySnapshot(d.overview);
      emit("modulesChanged", d.overview.hiddenNavTabs);
      showNotice("已套用档位预设，控制台连接模块与导航显示已同步。", "ok");
    } else {
      showNotice(d.error || "预设切换失败", "err");
    }
  } catch {
    showNotice("无法连接本机大脑", "err");
  } finally {
    busyId.value = "";
  }
}

async function saveMirror() {
  busyId.value = "mirror";
  try {
    const r = await fetch(`${API}/api/modules/mirror`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        githubRepo: repoDraft.value.trim(),
        releaseTag: tagDraft.value.trim(),
        mirrorPrefix: mirrorDraft.value.trim(),
      }),
    });
    const d = (await r.json()) as { ok?: boolean; overview?: ModulesOverview; error?: string };
    if (d.ok && d.overview) {
      applySnapshot(d.overview);
      showNotice("已保存 GitHub Releases 下载源与镜像配置。", "ok");
    } else {
      showNotice(d.error || "保存失败", "err");
    }
  } catch {
    showNotice("无法连接本机大脑", "err");
  } finally {
    busyId.value = "";
  }
}

async function installOnline(item: ModuleItemView) {
  busyId.value = item.id;
  try {
    const r = await fetch(`${API}/api/modules/install`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: item.id }),
    });
    const d = (await r.json()) as { ok?: boolean; overview?: ModulesOverview; error?: string };
    if (d.ok && d.overview) {
      applySnapshot(d.overview);
      showNotice(`已开始从 GitHub / 官方开源源拉取「${item.name}」…`, "ok");
      syncPolling();
    } else {
      showNotice(d.error || "启动下载失败", "err");
    }
  } catch {
    showNotice("无法连接本机大脑", "err");
  } finally {
    busyId.value = "";
  }
}

async function uninstallItem(item: ModuleItemView) {
  if (!confirm(`确定卸载「${item.name}」并释放本机空间？\n\n卸载仅删除可重下的扩展包/模型，绝不会删除你的记忆、待办或聊天记录。`)) return;
  busyId.value = item.id;
  try {
    const r = await fetch(`${API}/api/modules/uninstall`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: item.id }),
    });
    const d = (await r.json()) as { ok?: boolean; reclaimedMb?: number; overview?: ModulesOverview; error?: string };
    if (d.ok && d.overview) {
      applySnapshot(d.overview);
      emit("modulesChanged", d.overview.hiddenNavTabs);
      showNotice(`已卸载「${item.name}」${d.reclaimedMb ? `，释放约 ${d.reclaimedMb} MB` : ""}。`, "ok");
    } else {
      showNotice(d.error || "卸载失败", "err");
    }
  } catch {
    showNotice("无法连接本机大脑", "err");
  } finally {
    busyId.value = "";
  }
}

function pickOfflineZip() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".zip,.partita-mod.zip,application/zip";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    importBusy.value = true;
    showNotice(`正在导入离线模块包「${file.name}」…`, "warn");
    try {
      const r = await fetch(`${API}/api/modules/import-zip`, {
        method: "POST",
        headers: { "Content-Type": "application/zip" },
        body: file,
      });
      const d = (await r.json()) as { ok?: boolean; installed?: { pkgId: string; fileCount: number }; overview?: ModulesOverview; error?: string };
      if (!r.ok || !d.ok) {
        showNotice(`导入失败：${d.error || "无效模块包"}`, "err");
        return;
      }
      if (d.overview) {
        applySnapshot(d.overview);
        emit("modulesChanged", d.overview.hiddenNavTabs);
      }
      showNotice(`已导入模块「${d.installed?.pkgId}」（${d.installed?.fileCount ?? 0} 个文件），无需管理员权限即可生效。`, "ok");
    } catch {
      showNotice("离线模块包上传失败，请确认本机大脑运行中。", "err");
    } finally {
      importBusy.value = false;
    }
  };
  input.click();
}

watch(() => props.active, (on) => {
  if (on) void loadOverview();
  else syncPolling();
});
onMounted(() => {
  if (props.active) void loadOverview();
});
onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer);
});
</script>

<template>
  <div class="stg-tab-stack">
    <div v-if="noticeText" class="at-notice" :class="noticeTone">
      <UiIcon :name="noticeTone === 'ok' ? 'check-circle' : noticeTone === 'err' ? 'alert-triangle' : 'info'" :size="15" />
      <span>{{ noticeText }}</span>
    </div>

    <div v-if="overview" class="at-kpi-strip">
      <div class="at-kpi">
        <span class="at-kpi-label"><UiIcon name="layers" :size="13" /> 安装形态</span>
        <strong class="at-kpi-val">{{ buildModeLabel }}</strong>
        <span class="at-kpi-sub">已内置默认形象</span>
      </div>
      <div class="at-kpi">
        <span class="at-kpi-label"><UiIcon name="plug" :size="13" /> 已启用连接</span>
        <strong class="at-kpi-val ok">{{ overview.enabledConnectionCount }} / {{ overview.connections.length }}</strong>
        <span class="at-kpi-sub">未勾选连接自动隐藏左侧导航</span>
      </div>
      <div class="at-kpi">
        <span class="at-kpi-label"><UiIcon name="cpu" :size="13" /> 已部署本地模型</span>
        <strong class="at-kpi-val">{{ overview.installedModelCount }} / {{ overview.localModels.length }}</strong>
        <span class="at-kpi-sub">未部署模型自动回落云端 API</span>
      </div>
      <div class="at-kpi">
        <span class="at-kpi-label"><UiIcon name="database" :size="13" /> 扩展与模型占用</span>
        <strong class="at-kpi-val">{{ overview.totalDiskMb }} MB</strong>
        <span class="at-kpi-sub">存放在缓存区 · 不进换机备份</span>
      </div>
    </div>

    <section v-if="overview" class="at-card">
      <div class="at-card-head">
        <h3 class="at-card-title"><UiIcon name="sliders" :size="15" /> 预设方案与下载源</h3>
        <div class="mod-head-acts">
          <button class="wx-btn sm" @click="emit('openOnboarding')" title="重新打开首次安装选装引导">
            <UiIcon name="sparkles" :size="13" /> 首启向导
          </button>
          <button class="wx-btn sm" :disabled="updateChecking" @click="checkUpdates" title="向 GitHub Releases 查询是否有新版本">
            <UiIcon name="globe" :size="13" /> {{ updateChecking ? "检查中…" : "检查更新" }}
          </button>
          <button class="wx-btn sm" :disabled="importBusy" @click="pickOfflineZip" title="离线导入官方 .partita-mod.zip 扩展包">
            <UiIcon name="upload" :size="13" /> {{ importBusy ? "导入中…" : "导入离线模块包 (.zip)" }}
          </button>
          <button class="wx-btn sm" :disabled="loading" @click="loadOverview()">
            <UiIcon name="refresh" :size="13" /> 刷新状态
          </button>
        </div>
      </div>
      <div v-if="updateInfo && updateInfo.hasUpdate" class="at-notice warn" style="margin-bottom:12px;align-items:center">
        <UiIcon name="sparkles" :size="14" />
        <span>发现新发行版 <strong>v{{ updateInfo.latestVersion }}</strong>（当前 v{{ updateInfo.currentVersion }}）{{ updateInfo.summary ? ` · ${updateInfo.summary}` : "" }}</span>
        <a :href="updateInfo.releaseUrl" target="_blank" rel="noopener" class="wx-btn sm primary" style="margin-left:auto">
          <UiIcon name="external-link" :size="12" /> 前往下载
        </a>
      </div>
      <p class="at-card-desc">
        扩展与模型保存在用户缓存目录，无需管理员权限，升级主程序不会丢失，可随时卸载清理。
      </p>

      <div class="at-grid-3 mod-preset-grid">
        <button
          v-for="p in overview.presets"
          :key="p.id"
          type="button"
          class="mod-preset-card"
          :class="{ 'is-active': overview.preset === p.id }"
          :disabled="busyId === `preset:${p.id}`"
          @click="applyPreset(p.id)"
        >
          <div class="mod-preset-top">
            <strong>{{ p.label }}</strong>
            <span class="at-pill" :class="overview.preset === p.id ? 'accent' : ''">约 {{ p.approxTotalMb }} MB</span>
          </div>
          <p class="mod-preset-desc">{{ p.desc }}</p>
        </button>
      </div>

      <div class="mod-mirror-bar">
        <span class="mod-mirror-label"><UiIcon name="globe" :size="13" /> GitHub Releases 源</span>
        <input v-model="repoDraft" class="wx-text-in mod-in-repo" placeholder="owner/repo" />
        <input v-model="tagDraft" class="wx-text-in mod-in-tag" placeholder="v0.1.0" />
        <input v-model="mirrorDraft" class="wx-text-in mod-in-mirror" placeholder="可选国内加速前缀（留空直连 GitHub）" />
        <button class="wx-btn sm" :disabled="busyId === 'mirror'" @click="saveMirror">保存源配置</button>
      </div>
    </section>

    <nav class="at-seg" role="tablist">
      <button type="button" class="at-seg-btn" :class="{ on: subLayer === 'connection' }" @click="subLayer = 'connection'">
        <UiIcon name="plug" :size="13" /> 功能模块
        <span class="at-seg-count">{{ overview?.connections.length ?? 0 }}</span>
      </button>
      <button type="button" class="at-seg-btn" :class="{ on: subLayer === 'local_model' }" @click="subLayer = 'local_model'">
        <UiIcon name="cpu" :size="13" /> 本地模型
        <span class="at-seg-count">{{ overview?.localModels.length ?? 0 }}</span>
      </button>
    </nav>

    <section v-if="overview && subLayer === 'connection'" class="at-card">
      <div class="at-card-head">
        <h3 class="at-card-title"><UiIcon name="plug" :size="15" /> 控制台「连接与能力」模块</h3>
        <span class="at-pill">关闭后隐藏对应导航并停止后台运行</span>
      </div>
      <div class="at-list">
        <div v-for="item in overview.connections" :key="item.id" class="at-row mod-item-row">
          <div class="mod-item-main">
            <div class="mod-item-title-line">
              <strong class="mod-item-name">{{ item.name }}</strong>
              <span class="at-pill" :class="item.installed ? 'ok' : 'warn'">
                <span class="at-dot"></span>
                {{ item.installed ? "依赖就绪" : "待安装扩展包" }}
              </span>
              <span class="at-pill at-num">{{ item.diskMb > 0 ? `已占 ${item.diskMb} MB` : `约 ${item.approxMb} MB` }}</span>
              <span class="at-pill">{{ item.license }}</span>
            </div>
            <p class="mod-item-summary">{{ item.summary }}</p>
            <div v-if="item.installState.status !== 'idle'" class="mod-progress-line">
              <span class="at-pill" :class="item.installState.status === 'error' ? 'err' : item.installState.status === 'done' ? 'ok' : 'accent'">
                {{ item.installState.message }}
              </span>
              <div v-if="item.installState.status === 'downloading' || item.installState.status === 'extracting'" class="mod-bar">
                <i :style="{ width: `${item.installState.progress}%` }"></i>
              </div>
            </div>
          </div>

          <div class="mod-item-acts">
            <label v-if="item.navTabs && item.navTabs.length" class="mod-switch-label" title="控制左侧导航栏是否显示该模块">
              <input type="checkbox" :checked="item.enabled" :disabled="busyId === item.id" @change="toggleConn(item)" />
              <span>{{ item.enabled ? "已开启" : "已隐藏" }}</span>
            </label>
            <button
              v-if="item.canInstallOnline && !item.installed"
              class="wx-btn sm primary"
              :disabled="busyId === item.id || item.installState.status === 'downloading'"
              @click="installOnline(item)"
            >
              <UiIcon name="download" :size="12" /> 安装
            </button>
            <button
              v-if="item.canUninstall"
              class="wx-btn sm danger"
              :disabled="busyId === item.id"
              @click="uninstallItem(item)"
            >
              <UiIcon name="trash" :size="12" /> 卸载
            </button>
          </div>
        </div>
      </div>
    </section>

    <div v-if="overview && subLayer === 'local_model'" class="stg-tab-stack">
      <section v-for="grp in MODEL_GROUPS" :key="grp.key" class="at-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon :name="grp.icon" :size="15" /> {{ grp.label }}</h3>
        </div>
        <p class="at-card-desc">{{ grp.desc }}</p>

        <div class="at-list">
          <div v-for="item in modelsByGroup(grp.key)" :key="item.id" class="at-row mod-item-row">
            <div class="mod-item-main">
              <div class="mod-item-title-line">
                <strong class="mod-item-name">{{ item.name }}</strong>
                <span class="at-pill" :class="tierBadge(item.hardwareTier).cls">
                  <span class="at-dot"></span>
                  {{ tierBadge(item.hardwareTier).text }}
                </span>
                <span class="at-pill" :class="item.installed ? 'ok' : ''">
                  {{ item.installed ? `已部署 · ${item.diskMb} MB` : `未安装 · 约 ${item.approxMb} MB` }}
                </span>
                <span class="at-pill">{{ item.license }}</span>
              </div>
              <p class="mod-item-summary">{{ item.summary }}</p>
              <p class="mod-item-meta">
                <span v-if="item.hardwareHint">硬件建议：{{ item.hardwareHint }}</span>
                <span v-if="item.cloudFallback"> · 云端替代：{{ item.cloudFallback }}</span>
              </p>
              <div v-if="item.installState.status !== 'idle'" class="mod-progress-line">
                <span class="at-pill" :class="item.installState.status === 'error' ? 'err' : item.installState.status === 'done' ? 'ok' : 'accent'">
                  {{ item.installState.message }}
                </span>
                <div v-if="item.installState.status === 'downloading' || item.installState.status === 'extracting'" class="mod-bar">
                  <i :style="{ width: `${item.installState.progress}%` }"></i>
                </div>
              </div>
            </div>

            <div class="mod-item-acts">
              <button
                v-if="item.manageView"
                class="wx-btn sm"
                @click="emit('navigate', item.manageView)"
              >
                <UiIcon name="external-link" :size="12" /> 去对应页配置
              </button>
              <template v-else>
                <button
                  v-if="item.canInstallOnline && !item.installed"
                  class="wx-btn sm primary"
                  :disabled="busyId === item.id || item.installState.status === 'downloading'"
                  @click="installOnline(item)"
                >
                  <UiIcon name="download" :size="12" /> 安装模型
                </button>
                <button
                  v-if="item.canUninstall"
                  class="wx-btn sm danger"
                  :disabled="busyId === item.id"
                  @click="uninstallItem(item)"
                >
                  <UiIcon name="trash" :size="12" /> 卸载释放
                </button>
              </template>
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.mod-head-acts {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.mod-preset-grid {
  margin-bottom: 14px;
}

.mod-preset-card {
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 13px 14px;
  border-radius: 11px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font: inherit;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
}

.mod-preset-card:hover {
  border-color: var(--border-strong);
  background: var(--bg-hover);
}

.mod-preset-card.is-active {
  border-color: var(--accent-border);
  background: linear-gradient(135deg, var(--accent-soft) 0%, var(--bg-elevated) 92%);
  box-shadow: inset 2.5px 0 0 var(--accent);
}

.mod-preset-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 0.86rem;
}

.mod-preset-desc {
  margin: 0;
  font-size: 0.76rem;
  line-height: 1.5;
  color: var(--text-secondary);
}

.mod-mirror-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
}

.mod-mirror-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-secondary);
}

.mod-in-repo {
  flex: 0 1 180px;
  min-width: 140px;
}

.mod-in-tag {
  flex: 0 1 92px;
  min-width: 78px;
}

.mod-in-mirror {
  flex: 1 1 220px;
  min-width: 180px;
}

.mod-item-row {
  align-items: flex-start;
  gap: 14px;
  padding: 13px 4px;
}

.mod-item-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.mod-item-title-line {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.mod-item-name {
  font-size: 0.88rem;
  font-weight: 630;
  color: var(--text-primary);
}

.mod-item-summary {
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.5;
  color: var(--text-secondary);
}

.mod-item-meta {
  margin: 0;
  font-size: 0.74rem;
  line-height: 1.45;
  color: var(--text-muted);
}

.mod-item-acts {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  flex-wrap: wrap;
}

.mod-switch-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.78rem;
  color: var(--text-secondary);
  cursor: pointer;
  padding: 4px 8px;
  border-radius: 8px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}

.mod-progress-line {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 2px;
}

.mod-bar {
  flex: 1;
  max-width: 240px;
  height: 6px;
  border-radius: 999px;
  background: var(--bg-elevated);
  overflow: hidden;
}

.mod-bar i {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width 0.25s ease;
}
</style>
