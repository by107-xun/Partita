<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import { appDateTime } from "../utils/time";
import UiIcon from "../components/UiIcon.vue";

const props = defineProps<{ connected: boolean; active: boolean }>();

const API = `http://127.0.0.1:${BRAIN_PORT}/api/qq`;
const subTab = ref<"connect" | "groups" | "import">("connect");

interface QqGroupRow {
  id: string;
  name: string;
  memberCount?: number;
  enabled: boolean;
}

interface QqRecentConv {
  key: string;
  name: string;
  type: "dm" | "group";
  via: "onebot" | "notify_bridge" | "import";
  lastAt: number;
  count: number;
}

interface QqStatusPayload {
  config: {
    enabled: boolean;
    mode: "notify_only" | "onebot";
    localOnly: boolean;
    notifyBridgeEnabled: boolean;
    onebotHttpUrl: string;
    onebotWsUrl: string;
    hasOnebotToken: boolean;
    watchPrivateChats: boolean;
    groupMode: "selected" | "all";
    groups: QqGroupRow[];
    notifyAllowGroups: string[];
    notifyBlockKeywords: string[];
    selfUin?: string;
    selfNickname?: string;
  };
  stats: {
    totalMessages: number;
    onebotMessages: number;
    notifyMessages: number;
    importedMessages: number;
    lastMessageAt: number | null;
    lastSyncAt: number | null;
    lastError: string;
    wsState: "disabled" | "idle" | "connecting" | "connected" | "error";
    recentConversations: QqRecentConv[];
  };
  webhookEndpoint: string;
  inboxFile: string;
  privacyBlocking: boolean;
}

const loading = ref(false);
const busyMsg = ref("");
const noticeMsg = ref("");
const errorMsg = ref("");
const status = ref<QqStatusPayload | null>(null);

const form = reactive({
  enabled: true,
  mode: "notify_only" as "notify_only" | "onebot",
  localOnly: false,
  notifyBridgeEnabled: true,
  watchPrivateChats: true,
  groupMode: "selected" as "selected" | "all",
  onebotHttpUrl: "http://127.0.0.1:3000",
  onebotWsUrl: "",
  onebotTokenDraft: "",
  notifyAllowDraft: "",
  notifyBlockDraft: "",
});

const groupQuery = ref("");
const importDraft = reactive({
  content: "",
  selfName: "",
  conversationName: "",
  isGroup: false,
});

const webhookFullUrl = computed(() => `http://127.0.0.1:${BRAIN_PORT}${status.value?.webhookEndpoint || "/api/qq/onebot-event"}`);
const enabledGroupCount = computed(() => (status.value?.config.groups ?? []).filter((g) => g.enabled).length);
const filteredGroups = computed(() => {
  const list = status.value?.config.groups ?? [];
  const q = groupQuery.value.trim().toLowerCase();
  if (!q) return list;
  return list.filter((g) => g.name.toLowerCase().includes(q) || g.id.includes(q));
});

const wsStateLabel = computed(() => {
  const s = status.value?.stats.wsState;
  if (s === "connected") return "OneBot 实时已连";
  if (s === "connecting") return "OneBot 连接中…";
  if (s === "error") return "OneBot 连接异常";
  if (s === "idle") return "OneBot 待命（HTTP/Webhook）";
  return "手机通知模式";
});

function syncFormFromStatus(d: QqStatusPayload) {
  status.value = d;
  form.enabled = d.config.enabled;
  form.mode = d.config.mode;
  form.localOnly = d.config.localOnly;
  form.notifyBridgeEnabled = d.config.notifyBridgeEnabled;
  form.watchPrivateChats = d.config.watchPrivateChats;
  form.groupMode = d.config.groupMode;
  form.onebotHttpUrl = d.config.onebotHttpUrl || "http://127.0.0.1:3000";
  form.onebotWsUrl = d.config.onebotWsUrl || "";
  form.notifyAllowDraft = (d.config.notifyAllowGroups || []).join("、");
  form.notifyBlockDraft = (d.config.notifyBlockKeywords || []).join("、");
}

async function fetchStatus() {
  loading.value = true;
  errorMsg.value = "";
  try {
    const res = await fetch(`${API}/status`);
    const j = await res.json();
    if (j.ok) syncFormFromStatus(j as QqStatusPayload);
    else errorMsg.value = j.error || "读取 QQ 状态失败";
  } catch (e) {
    errorMsg.value = e instanceof Error ? e.message : "无法连接本机大脑";
  } finally {
    loading.value = false;
  }
}

async function saveConfig(patch?: Record<string, unknown>, okText = "QQ 配置已保存") {
  busyMsg.value = "保存中…";
  errorMsg.value = "";
  noticeMsg.value = "";
  try {
    const splitTags = (s: string) => s.split(/[,，、\n]+/).map((x) => x.trim()).filter(Boolean);
    const body = patch ?? {
      enabled: form.enabled,
      mode: form.mode,
      localOnly: form.localOnly,
      notifyBridgeEnabled: form.notifyBridgeEnabled,
      watchPrivateChats: form.watchPrivateChats,
      groupMode: form.groupMode,
      onebotHttpUrl: form.onebotHttpUrl.trim(),
      onebotWsUrl: form.onebotWsUrl.trim(),
      ...(form.onebotTokenDraft.trim() ? { onebotToken: form.onebotTokenDraft.trim() } : {}),
      notifyAllowGroups: splitTags(form.notifyAllowDraft),
      notifyBlockKeywords: splitTags(form.notifyBlockDraft),
    };
    const res = await fetch(`${API}/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const j = await res.json();
    if (j.ok) {
      form.onebotTokenDraft = "";
      syncFormFromStatus(j as QqStatusPayload);
      noticeMsg.value = okText;
    } else {
      errorMsg.value = j.error || "保存失败";
    }
  } catch (e) {
    errorMsg.value = e instanceof Error ? e.message : "保存失败";
  } finally {
    busyMsg.value = "";
  }
}

async function testOneBot() {
  busyMsg.value = "正在探测 OneBot 11 并拉取群列表…";
  errorMsg.value = "";
  noticeMsg.value = "";
  try {
    await saveConfig(undefined, "");
    if (errorMsg.value) return;
    const res = await fetch(`${API}/test`, { method: "POST" });
    const j = await res.json();
    if (j.config) syncFormFromStatus(j as QqStatusPayload);
    if (j.ok) {
      noticeMsg.value = `OneBot 11 连通成功（${j.selfNickname || j.selfUin || "已登录"} · 同步到 ${j.groupCount ?? 0} 个群）`;
    } else {
      errorMsg.value = j.error || "OneBot 11 暂未连通，请确认 NapCat / Lagrange 已开启 HTTP 服务";
    }
  } catch (e) {
    errorMsg.value = e instanceof Error ? e.message : "探测失败";
  } finally {
    busyMsg.value = "";
  }
}

async function syncHistoryNow() {
  busyMsg.value = "正在只读拉取已勾选 QQ 群的近期消息…";
  errorMsg.value = "";
  noticeMsg.value = "";
  try {
    const res = await fetch(`${API}/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ count: 30 }),
    });
    const j = await res.json();
    if (j.config) syncFormFromStatus(j as QqStatusPayload);
    if (j.ok) {
      noticeMsg.value = `已同步 ${j.groupsPolled ?? 0} 个群：新增 ${j.accepted ?? 0} 条，去重 ${j.deduped ?? 0} 条${j.errors?.length ? `（${j.errors[0]}）` : ""}`;
    } else {
      errorMsg.value = (j.errors && j.errors[0]) || j.error || "同步失败";
    }
  } catch (e) {
    errorMsg.value = e instanceof Error ? e.message : "同步失败";
  } finally {
    busyMsg.value = "";
  }
}

async function toggleGroup(g: QqGroupRow) {
  await saveConfig({ toggleGroupId: g.id, groupEnabled: !g.enabled }, `${!g.enabled ? "已开启" : "已关闭"}群「${g.name}」监听`);
}

function onPickExportFile(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const f = input.files?.[0];
  if (!f) return;
  const reader = new FileReader();
  reader.onload = () => {
    importDraft.content = String(reader.result || "");
    if (!importDraft.conversationName) {
      importDraft.conversationName = f.name.replace(/\.(?:txt|jsonl)$/i, "");
    }
  };
  reader.readAsText(f, "utf-8");
  input.value = "";
}

async function runImport() {
  if (!importDraft.content.trim()) return;
  busyMsg.value = "正在导入并去重解析 QQ 聊天记录…";
  errorMsg.value = "";
  noticeMsg.value = "";
  try {
    const res = await fetch(`${API}/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: importDraft.content,
        selfName: importDraft.selfName.trim(),
        conversationName: importDraft.conversationName.trim(),
        isGroup: importDraft.isGroup,
      }),
    });
    const j = await res.json();
    if (j.config) syncFormFromStatus(j as QqStatusPayload);
    if (j.ok) {
      const r = j.result || {};
      noticeMsg.value = `导入完成：识别 ${r.parsedCount ?? 0} 条，新入库 ${r.accepted ?? 0} 条（${r.conversations ?? 0} 个会话｜去重 ${r.deduped ?? 0} 条）`;
      importDraft.content = "";
    } else {
      errorMsg.value = j.error || "导入失败";
    }
  } catch (e) {
    errorMsg.value = e instanceof Error ? e.message : "导入失败";
  } finally {
    busyMsg.value = "";
  }
}

async function copyText(val: string, label: string) {
  try {
    await navigator.clipboard.writeText(val);
    noticeMsg.value = `已复制${label}`;
  } catch {
    noticeMsg.value = val;
  }
}

watch(() => props.active, (on) => {
  if (on) void fetchStatus();
});

onMounted(() => {
  if (props.active) void fetchStatus();
});
</script>

<template>
  <div class="at-page qq-page">
    <header class="at-page-head">
      <div class="at-page-title-group">
        
        <h2 class="at-page-title">
          <span class="at-ic-badge accent"><UiIcon name="chat" :size="16" /></span>
          QQ 只读接入
        </h2>
        <p class="at-page-sub">
          统一接入手机 QQ/TIM 通知桥、PC 端 OneBot 11（NapCat / Lagrange 只读）与官方 .txt 导出；仅支持只读同步，不会自动发送消息。
        </p>
      </div>
      <div class="at-page-actions">
        <span class="at-pill" :class="{ ok: status?.config.enabled && !status?.privacyBlocking, warn: status?.privacyBlocking }">
          {{ status?.privacyBlocking ? "隐私模式暂停" : status?.config.enabled ? wsStateLabel : "已暂停" }}
        </span>
        <span class="at-pill">已收 {{ status?.stats.totalMessages ?? 0 }} 条</span>
        <button type="button" class="wx-btn sm" :disabled="loading" @click="fetchStatus">
          <UiIcon name="refresh" :size="13" /> 刷新
        </button>
      </div>
    </header>

    <nav class="at-seg" role="tablist" aria-label="QQ 只读接入分区">
      <button type="button" class="at-seg-btn" :class="{ on: subTab === 'connect' }" @click="subTab = 'connect'">接入与配置</button>
      <button type="button" class="at-seg-btn" :class="{ on: subTab === 'groups' }" @click="subTab = 'groups'">
        群聊与过滤
        <span class="at-seg-count">{{ enabledGroupCount }}/{{ status?.config.groups.length ?? 0 }}</span>
      </button>
      <button type="button" class="at-seg-btn" :class="{ on: subTab === 'import' }" @click="subTab = 'import'">离线记录导入</button>
    </nav>

    <div v-if="busyMsg" class="at-notice">
      <UiIcon name="info" :size="14" />
      <span>{{ busyMsg }}</span>
    </div>
    <div v-if="noticeMsg" class="at-notice ok">
      <UiIcon name="check-circle" :size="14" />
      <span>{{ noticeMsg }}</span>
    </div>
    <div v-if="errorMsg" class="at-notice err">
      <UiIcon name="alert-triangle" :size="14" />
      <span>{{ errorMsg }}</span>
    </div>

    <div v-show="subTab === 'connect'" class="stg-tab-stack">
      <section class="at-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="plug" :size="15" /> 基础开关与安全边界</h3>
          <span class="at-pill ok">仅只读 · 不发消息</span>
        </div>
        <div class="qq-toggle-grid">
          <label class="qq-check">
            <input type="checkbox" v-model="form.enabled" @change="saveConfig()" />
            <span><b>启用 QQ 接入</b><small>关闭后暂停手机通知桥与 OneBot 拉取</small></span>
          </label>
          <label class="qq-check">
            <input type="checkbox" v-model="form.notifyBridgeEnabled" @change="saveConfig()" />
            <span><b>手机 QQ / TIM 通知自动桥接</b><small>开启手机通知权限即可使用，手机收到 QQ 消息自动进待办与见闻</small></span>
          </label>
          <label class="qq-check">
            <input type="checkbox" v-model="form.watchPrivateChats" @change="saveConfig()" />
            <span><b>监听 QQ 私聊</b><small>自动识别私聊托办与约时间，跳过「我的电脑」自传</small></span>
          </label>
          <label class="qq-check">
            <input type="checkbox" v-model="form.localOnly" @change="saveConfig()" />
            <span><b>仅本机保存（不上云）</b><small>开启后仅写本地见闻库，不发往云端待办/帮办模型</small></span>
          </label>
        </div>

        <div class="qq-mode-row">
          <span class="qq-label">电脑端接入方式</span>
          <label class="wechat-group" style="margin:0">
            <input type="radio" value="notify_only" v-model="form.mode" @change="saveConfig()" />
            仅通过手机通知同步（推荐，免配置）
          </label>
          <label class="wechat-group" style="margin:0">
            <input type="radio" value="onebot" v-model="form.mode" @change="saveConfig()" />
            PC OneBot 11 只读直连（NapCat / Lagrange · 支持自己发的消息与历史群记录）
          </label>
        </div>
      </section>

      <section v-if="form.mode === 'onebot'" class="at-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="cpu" :size="15" /> OneBot 11 只读连接（本机 / 局域网）</h3>
          <span v-if="status?.config.selfUin" class="at-pill ok">
            {{ status.config.selfNickname || "已登录" }} ({{ status.config.selfUin }})
          </span>
        </div>
        <p class="at-card-desc">
          若电脑已运行 NapCatQQ / Lagrange.OneBot / LLOneBot，填写其本机 HTTP / 正向 WebSocket 地址即可只读接管群聊与私聊；也可在 OneBot 里配置反向 HTTP 推送到下方本机 Webhook。
        </p>

        <div class="qq-form-grid">
          <label class="qq-field">
            <span>HTTP 接口地址（仅只读拉取群列表与消息）</span>
            <input class="tf-input" v-model="form.onebotHttpUrl" placeholder="http://127.0.0.1:3000" />
          </label>
          <label class="qq-field">
            <span>正向 WebSocket 地址（可选，实时监听收发消息）</span>
            <input class="tf-input" v-model="form.onebotWsUrl" placeholder="ws://127.0.0.1:3001（留空则仅走 Webhook / 手动同步）" />
          </label>
          <label class="qq-field">
            <span>访问令牌 Token（选填{{ status?.config.hasOnebotToken ? " · 已保存，留空不改" : "" }}）</span>
            <input class="tf-input" type="password" v-model="form.onebotTokenDraft" placeholder="与 NapCat / Lagrange 配置一致的 Token" />
          </label>
          <div class="qq-field">
            <span>反向 HTTP Webhook 地址（可直接填进 OneBot 上报地址）</span>
            <div class="qq-copy-row">
              <code class="at-mono">{{ webhookFullUrl }}</code>
              <button type="button" class="wx-btn sm" @click="copyText(webhookFullUrl, ' Webhook 地址')">复制</button>
            </div>
          </div>
        </div>

        <div class="wx-tool-row" style="margin-top:12px">
          <button type="button" class="wx-btn sm primary" :disabled="!!busyMsg" @click="testOneBot">测试连接并拉取群列表</button>
          <button type="button" class="wx-btn sm" :disabled="!!busyMsg" @click="syncHistoryNow">立即拉取勾选群消息</button>
          <button type="button" class="wx-btn sm" :disabled="!!busyMsg" @click="saveConfig()">保存配置</button>
        </div>
        <p v-if="status?.stats.lastError" class="at-notice warn qq-err-note">
          <UiIcon name="alert-triangle" :size="14" />
          <span>最近提示：{{ status.stats.lastError }}</span>
        </p>
      </section>

      <section class="at-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="activity" :size="15" /> 最近收到的 QQ 会话</h3>
          <span class="at-pill">
            通知桥 {{ status?.stats.notifyMessages ?? 0 }} · OneBot {{ status?.stats.onebotMessages ?? 0 }} · 导入 {{ status?.stats.importedMessages ?? 0 }}
          </span>
        </div>
        <div v-if="status?.stats.recentConversations.length" class="at-list">
          <div v-for="c in status.stats.recentConversations" :key="c.key" class="at-row">
            <div>
              <b>{{ c.type === "group" ? `QQ群「${c.name}」` : `QQ·${c.name}` }}</b>
              <span class="at-pill" style="margin-left:8px">{{ c.via === "onebot" ? "OneBot" : c.via === "import" ? "离线导入" : "手机通知" }}</span>
            </div>
            <span class="hint" style="margin:0">{{ c.count }} 条 · {{ appDateTime(c.lastAt) }}</span>
          </div>
        </div>
        <p v-else class="at-empty">
          本轮启动后暂无新 QQ 消息进入。手机已连接时收到 QQ/TIM 通知会自动归入这里，或可切换到「离线记录导入」直接导入 QQ 聊天记录。
        </p>
      </section>
    </div>

    <div v-show="subTab === 'groups'" class="stg-tab-stack">
      <section class="at-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="users" :size="15" /> PC 端 QQ 群监听范围（OneBot 11）</h3>
          <button type="button" class="wx-btn sm" :disabled="!!busyMsg" @click="testOneBot">刷新群列表</button>
        </div>
        <div class="qq-mode-row" style="margin-bottom:10px">
          <label class="wechat-group" style="margin:0">
            <input type="radio" value="selected" v-model="form.groupMode" @change="saveConfig()" />
            仅监听勾选的群（推荐，避免大群刷屏）
          </label>
          <label class="wechat-group" style="margin:0">
            <input type="radio" value="all" v-model="form.groupMode" @change="saveConfig()" />
            监听全部群
          </label>
        </div>
        <div class="wx-tool-row" style="margin-bottom:10px">
          <input class="wx-text-in" v-model="groupQuery" placeholder="按群名或群号搜索…" />
        </div>
        <div v-if="filteredGroups.length" class="qq-group-list">
          <label v-for="g in filteredGroups" :key="g.id" class="qq-group-item">
            <input type="checkbox" :checked="g.enabled" @change="toggleGroup(g)" />
            <span class="qq-group-name">{{ g.name }}</span>
            <span class="hint" style="margin:0">{{ g.id }}{{ g.memberCount ? ` · ${g.memberCount}人` : "" }}</span>
          </label>
        </div>
        <p v-else class="at-empty">暂未同步到 QQ 群列表（启用 OneBot 11 并点击「测试连接并拉取群列表」后显示）。</p>
      </section>

      <section class="at-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="sliders" :size="15" /> 手机 QQ 通知桥过滤规则</h3>
        </div>
        <div class="qq-form-grid">
          <label class="qq-field">
            <span>仅桥接包含这些关键词的 QQ 群（顿号/逗号分隔，留空 = 全部允许）</span>
            <input class="tf-input" v-model="form.notifyAllowDraft" placeholder="例如：课题组、课程群、班群" />
          </label>
          <label class="qq-field">
            <span>忽略包含这些关键词的会话/推送（屏蔽空间动态、安全中心、刷屏群）</span>
            <input class="tf-input" v-model="form.notifyBlockDraft" placeholder="QQ空间、腾讯新闻、刷屏群名" />
          </label>
        </div>
        <div class="wx-tool-row" style="margin-top:10px">
          <button type="button" class="wx-btn sm primary" :disabled="!!busyMsg" @click="saveConfig()">保存过滤规则</button>
        </div>
      </section>
    </div>

    <div v-show="subTab === 'import'" class="stg-tab-stack">
      <section class="at-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="folder" :size="15" /> 导入 QQ 聊天记录（.txt / .jsonl）</h3>
          <span class="at-pill">自动去重</span>
        </div>
        <p class="at-card-desc">
          在电脑 QQ「消息管理器 → 导出消息记录（文本格式 .txt）」即可导出，上传或粘贴到这里后自动解析并入见闻库与待办引擎；也支持往离线投递箱
          <code class="at-mono">{{ status?.inboxFile || "channel-inbox/qq.jsonl" }}</code> 导入。
        </p>

        <div class="qq-form-grid" style="margin-bottom:10px">
          <label class="qq-field">
            <span>你的 QQ 昵称或 QQ 号（用于识别哪些消息是你自己发的）</span>
            <input class="tf-input" v-model="importDraft.selfName" placeholder="例如：你的QQ昵称（多个用逗号隔开）" />
          </label>
          <label class="qq-field">
            <span>默认会话名（若文本头自带「消息对象:」可留空）</span>
            <input class="tf-input" v-model="importDraft.conversationName" placeholder="例如：课题讨论群" />
          </label>
        </div>

        <div class="wx-tool-row" style="margin-bottom:10px">
          <label class="wx-btn sm" style="cursor:pointer">
            选择 .txt / .jsonl 文件
            <input type="file" accept=".txt,.jsonl,text/plain" style="display:none" @change="onPickExportFile" />
          </label>
          <label class="wechat-group" style="margin:0">
            <input type="checkbox" v-model="importDraft.isGroup" /> 当作群聊导入
          </label>
        </div>

        <textarea
          class="tf-input qq-textarea"
          v-model="importDraft.content"
          rows="8"
          placeholder="粘贴 QQ 导出的 .txt 聊天记录…"
        />

        <div class="wx-tool-row" style="margin-top:10px">
          <button type="button" class="wx-btn sm primary" :disabled="!!busyMsg || !importDraft.content.trim()" @click="runImport">
            立即导入并解析待办
          </button>
          <button type="button" class="wx-btn sm" :disabled="!importDraft.content" @click="importDraft.content = ''">清空</button>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.qq-err-note {
  margin-top: 10px;
}
.qq-toggle-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 10px;
  margin-bottom: 12px;
}
.qq-check {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 10px 12px;
  border-radius: var(--radius-ctl);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.qq-check:hover {
  border-color: var(--border-strong);
  background: var(--bg-hover);
}
.qq-check span {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 0.84rem;
  color: var(--text-primary);
}
.qq-check small {
  color: var(--text-secondary);
  font-size: 0.76rem;
  line-height: 1.45;
}
.qq-mode-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
  font-size: 0.84rem;
  color: var(--text-primary);
}
.qq-label {
  font-weight: 600;
  color: var(--text-secondary);
}
.qq-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 14px 18px;
}
.qq-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 0.8rem;
  color: var(--text-secondary);
  min-width: 0;
}
.qq-field .tf-input {
  width: 100%;
  box-sizing: border-box;
}
.qq-copy-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: var(--radius-ctl);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  justify-content: space-between;
  min-width: 0;
}
.qq-copy-row code {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.78rem;
  color: var(--text-primary);
}
.qq-group-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 8px;
  max-height: 320px;
  overflow-y: auto;
}
.qq-group-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--radius-ctl);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  cursor: pointer;
  font-size: 0.83rem;
  color: var(--text-primary);
  transition: border-color 0.15s ease, background 0.15s ease;
}
.qq-group-item:hover {
  border-color: var(--border-strong);
  background: var(--bg-hover);
}
.qq-group-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}
.qq-textarea {
  width: 100%;
  resize: vertical;
  font-family: var(--font-mono);
  font-size: 0.8rem;
  line-height: 1.5;
}
</style>
