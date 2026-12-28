<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from "vue";
import type {
  ClientToServer,
  McpCandidateView,
  McpServerView,
  McpToolView,
  ServerToClient,
} from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";
import type ExtensionsHubCardComp from "./ExtensionsHubCard.vue";

const ExtensionsHubCard = defineAsyncComponent(() => import("./ExtensionsHubCard.vue"));

const props = defineProps<{
  connected: boolean;
  active: boolean;
}>();
const emit = defineEmits<{
  send: [msg: ClientToServer];
}>();

function wsSend(msg: ClientToServer) {
  emit("send", msg);
}

const extensionsHubCard = ref<InstanceType<typeof ExtensionsHubCardComp> | null>(null);

const mcpServers = ref<McpServerView[]>([]);
const mcpCandidates = ref<McpCandidateView[]>([]);
const mcpInput = ref("");
const mcpNote = ref("");
const mcpBusy = ref(false);
const mcpBusyNote = ref("");
const mcpExtraArgs = ref<Record<string, string>>({});
const mcpConnected = computed(() => mcpServers.value.filter((s) => s.connected).length);
const mcpToolTotal = computed(() => mcpServers.value.reduce((n, s) => n + (s.connected ? s.toolCount : 0), 0));

function mcpResolve() {
  const input = mcpInput.value.trim();
  if (!input) return;
  mcpBusy.value = true;
  mcpBusyNote.value = "搜索中…";
  mcpCandidates.value = [];
  mcpNote.value = "";
  wsSend({ type: "mcp_resolve", payload: { input } });
}

function mcpInstall(c: McpCandidateView) {
  const extra = (mcpExtraArgs.value[c.id] || "").trim();
  const args = extra ? [...c.args, ...extra.split(/\s+/)] : [...c.args];
  mcpBusy.value = true;
  mcpBusyNote.value = c.transport === "http" ? "正在测试远程 MCP 连接…" : "正在安装，首次下载可能需要片刻…";
  wsSend({
    type: "mcp_install",
    payload: c.transport === "http"
      ? { id: c.id.trim(), transport: "http", url: c.url, ...(c.presetId ? { presetId: c.presetId } : {}) }
      : { id: c.id.trim(), transport: "stdio", command: c.command, args, ...(c.presetId ? { presetId: c.presetId } : {}) },
  });
}

function toolTip(t: McpToolView): string {
  if (t.risk !== "act") return t.description;
  const tail = t.trusted
    ? "\n\n【你说过别再问】它会直接做"
    : "\n\n会动手，会先问你一声（你刚点过头的，一小会儿内不重复问）";
  return t.description + tail;
}

function mcpTrust(t: McpToolView) {
  mcpBusy.value = true;
  mcpBusyNote.value = "更新中…";
  wsSend({ type: "mcp_trust", payload: { capId: t.id, trusted: !t.trusted } });
}

function mcpUninstall(id: string) {
  mcpBusy.value = true;
  mcpBusyNote.value = "卸载中…";
  wsSend({ type: "mcp_uninstall", payload: { id } });
}

function mcpReconnect(id: string) {
  mcpBusy.value = true;
  mcpBusyNote.value = "重连中…";
  wsSend({ type: "mcp_reconnect", payload: { id } });
}

type IntegrationTab = "mail" | "calendar" | "rana" | "mcp" | "skills" | "skydive";

function setSubTab(sub?: string) {
  if (sub === "mail" || sub === "calendar" || sub === "rana" || sub === "mcp" || sub === "skills" || sub === "skydive") {
    extensionsHubCard.value?.setTab(sub as IntegrationTab);
  }
}

function refresh() {
  if (!props.connected) return;
  wsSend({ type: "get_mcp" });
  wsSend({ type: "get_agent_skills" });
  wsSend({ type: "get_phone_calendar" });
  wsSend({ type: "get_mail_state" });
  wsSend({ type: "get_rana_state" });
  wsSend({ type: "get_miniskydive_state" });
}

function handleMessage(msg: ServerToClient) {
  if (msg.type === "mcp_resolved") {
    mcpCandidates.value = msg.payload.candidates;
    mcpNote.value = msg.payload.note || (msg.payload.candidates.length ? "" : "没找到能自动装的东西。");
    mcpBusy.value = false;
    mcpBusyNote.value = "";
  } else if (msg.type === "mcp") {
    mcpServers.value = msg.payload.servers;
    extensionsHubCard.value?.handleMessage(msg);
    if (msg.payload.note) {
      mcpNote.value = msg.payload.note;
      mcpCandidates.value = [];
      mcpInput.value = "";
    }
    mcpBusy.value = false;
    mcpBusyNote.value = "";
  } else if (
    msg.type === "agent_skills"
    || msg.type === "agent_skill_preview"
    || msg.type === "phone_calendar_state"
    || msg.type === "mail_state"
    || msg.type === "rana_state"
    || msg.type === "miniskydive_state"
    || msg.type === "write_action_result"
    || msg.type === "personal_source_result"
  ) {
    extensionsHubCard.value?.handleMessage(msg);
  }
}

defineExpose({ handleMessage, refresh, setSubTab });
</script>

<template>
  <div class="at-page integrations-page" v-show="props.active">
    <header class="at-page-head">
      <div class="at-page-title-group">
        
        <h2 class="at-page-title">
          <span class="at-ic-badge accent"><UiIcon name="plug" :size="16" /></span>
          邮箱 · 收藏与外部扩展
        </h2>
        <p class="at-page-sub">管理邮箱、手机日历、Rana 收藏、屏幕视觉操作、MCP 与扩展技能</p>
      </div>
      <div class="at-page-actions">
        <span class="at-pill" :class="{ ok: mcpConnected > 0 }">
          MCP {{ mcpServers.length ? `${mcpConnected}/${mcpServers.length} 在线 · ${mcpToolTotal} 项能力` : "未安装" }}
        </span>
        <button type="button" class="wx-btn sm" :disabled="!connected" @click="refresh">
          <UiIcon name="refresh" :size="13" /> 刷新状态
        </button>
      </div>
    </header>

    <div class="stg-tab-stack">
      <ExtensionsHubCard ref="extensionsHubCard" :connected="connected" @send="wsSend($event)" />

      <section class="at-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="plug" :size="15" /> 已安装 MCP 服务器与授权管理</h3>
          <span class="at-pill">{{ mcpServers.length ? `${mcpConnected} / ${mcpServers.length} 在线 · ${mcpToolTotal} 个能力` : "未安装" }}</span>
        </div>
        <p class="at-card-desc">
          输入 npm 包名、GitHub 链接、启动命令或一句自然需求，我帮你查找并列出权限与风险，你点头才安装。
        </p>

        <div class="wx-tool-row" style="margin-bottom:10px">
          <input
            class="wx-text-in"
            v-model="mcpInput"
            :disabled="mcpBusy"
            placeholder="@modelcontextprotocol/server-filesystem ／ GitHub 链接 ／ 装个能读文件的"
            @keyup.enter="mcpResolve()"
          />
          <button class="wx-btn sm primary" :disabled="mcpBusy || !mcpInput.trim()" @click="mcpResolve()">搜索</button>
          <span v-if="mcpBusy" class="hint" style="margin:0">{{ mcpBusyNote }}</span>
        </div>
        <p v-if="mcpNote" class="lm-note">{{ mcpNote }}</p>

        <div v-for="c in mcpCandidates" :key="c.id + c.command + c.args.join(' ')" class="mcp-cand">
          <div class="mcp-cand-head">
            <b>{{ c.packageName || c.id }}</b>
            <span v-if="c.version" class="mcp-tag">v{{ c.version }}</span>
            <span v-if="typeof c.weeklyDownloads === 'number'" class="mcp-tag">周下载 {{ c.weeklyDownloads.toLocaleString() }}</span>
          </div>
          <p class="mcp-desc">{{ c.description || "（这个包没写说明）" }}</p>
          <p class="mcp-meta">
            <span v-if="c.maintainers?.length">维护者 {{ c.maintainers.slice(0, 3).join("、") }}{{ c.maintainers.length > 3 ? " 等" : "" }}</span>
            <span v-if="c.firstPublished">首发 {{ c.firstPublished.slice(0, 10) }}</span>
            <span v-if="c.lastPublished">更新 {{ c.lastPublished.slice(0, 10) }}</span>
          </p>
          <p v-if="c.warnings.length" class="mcp-warn"><UiIcon name="alert-triangle" :size="13" /> {{ c.warnings.join("；") }}</p>
          <div class="mcp-cmd">{{ c.transport === "http" ? "远程端点：" : "要跑的命令：" }}<code>{{ c.transport === "http" ? c.url : `${c.command} ${c.args.join(" ")}` }}</code></div>
          <div class="mcp-cand-foot">
            <label class="tf-field" style="flex:1">
              <span class="tf-label">叫它</span>
              <input class="tf-input" v-model="c.id" placeholder="给它起个名字" />
            </label>
            <label class="tf-field" style="flex:2">
              <span class="tf-label">额外参数</span>
              <input class="tf-input" v-model="mcpExtraArgs[c.id]" placeholder="有的服务器要给个目录，比如 E:/某个文件夹" />
            </label>
            <button class="wx-btn sm primary" :disabled="mcpBusy || !c.id.trim()" @click="mcpInstall(c)">安装</button>
          </div>
        </div>

        <div v-if="mcpServers.length" class="mcp-list">
          <div v-for="sv in mcpServers" :key="sv.id" class="mcp-server">
            <div class="mcp-server-head">
              <span class="lm-v" :class="sv.connected ? 'ok' : 'no'">{{ sv.connected ? "● 在线" : "○ 离线" }}</span>
              <b>{{ sv.id }}</b>
              <span class="mcp-tag" v-if="sv.serverName">{{ sv.serverName }}</span>
              <span class="mcp-tag">{{ sv.transport === "http" ? "远程 HTTP" : "stdio" }}</span>
              <span class="mcp-tag">{{ sv.toolCount }} 个能力</span>
              <button class="wx-btn sm" style="margin-left:auto" :disabled="mcpBusy" @click="mcpReconnect(sv.id)">重连</button>
              <button class="wx-btn sm danger" :disabled="mcpBusy" @click="mcpUninstall(sv.id)">卸载</button>
            </div>
            <p v-if="!sv.connected" class="mcp-warn">{{ sv.note }}</p>
            <div v-else class="mcp-tools">
              <span v-for="t in sv.tools" :key="t.id" class="mcp-tool" :class="{ trusted: t.trusted }" :title="toolTip(t)">
                <UiIcon :name="t.risk === 'read' ? 'eye' : t.trusted ? 'zap' : 'hand'" :size="12" /> {{ t.name }}
                <button
                  v-if="t.risk === 'act'"
                  class="mcp-trust"
                  :disabled="mcpBusy"
                  :title="t.trusted ? '改回每次都问我' : '以后这个别再问我'"
                  @click="mcpTrust(t)"
                >{{ t.trusted ? "改回要问" : "别再问我" }}</button>
              </span>
            </div>
          </div>
          <p class="hint" style="margin:6px 0 0">
            只读查看直接执行，执行类先征求确认；破坏性操作始终会确认，免询问授权仅能手动开启。
          </p>
        </div>
      </section>
    </div>
  </div>
</template>
