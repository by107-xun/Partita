<script setup lang="ts">

import { computed, reactive, ref } from "vue";
import type { ClientToServer, ServerToClient, WechatStatusView } from "../../shared/protocol";
import { appDate, appDateTime, appDayDiff, appHm, appHms } from "../utils/time";
import UiIcon from "../components/UiIcon.vue";
import WechatRecentFilesCard from "./WechatRecentFilesCard.vue";

const props = defineProps<{ connected: boolean; active: boolean }>();
const emit = defineEmits<{ send: [msg: ClientToServer] }>();

const wechatFilesCard = ref<InstanceType<typeof WechatRecentFilesCard> | null>(null);
const wechat = ref<WechatStatusView>({
  enabled: false,
  pullUrl: "http://127.0.0.1:8765/api/v1",
  dashboardUrl: "http://127.0.0.1:5000",
  reachable: false,
  privacyBlocking: false,
  groups: [],
  autoGroups: false,
  activeDays: 14,
  lastPollAt: null,
  lastPollTotal: 0,
  lookbackDays: 30,
  lookupLines: 40,
  backupDbDirs: [],
  backupOutputDir: "",
  imageCloud: false,
  tool: { path: "", autoStart: true, running: false, ours: false, launchable: false, candidates: [], ffmpeg: "" },
});

const wechatSubTab = ref<"sync" | "groups" | "tools">("sync");
const wechatGroupQuery = ref("");
const wechatGroupFilter = ref<"all" | "on" | "off">("all");
const wechatGroupsSelectedCount = computed(() => wechat.value.groups.filter((g) => g.on).length);
const filteredWechatGroups = computed(() => {
  const q = wechatGroupQuery.value.trim().toLowerCase();
  const mode = wechatGroupFilter.value;
  return wechat.value.groups.filter((g) => {
    if (mode === "on" && !g.on) return false;
    if (mode === "off" && g.on) return false;
    if (q && !g.name.toLowerCase().includes(q)) return false;
    return true;
  });
});
const cleanWechatReason = (s?: string) => (s || "").replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/gu, "").trim();

const wechatUrlDraft = ref("");
const wechatToolDraft = ref("");
const wechatToolBusy = ref(false);
const wechatToolMsg = ref("");
const watchDraft = reactive({ dingQuietSec: 20, dingMaxSec: 45, walMinMin: 10, walMaxMin: 60, hourlyMax: 20 });
const ffmpegList = ref<{ path: string; mb: number; version: string; hevc: boolean }[]>([]);
const ffmpegScanning = ref(false);
const ffmpegNoneUsable = ref(false);
const wechatDashDraft = ref("");
const wechatReading = ref(false);
const wechatReadMsg = ref("");
let wechatReadStartedAt = 0;
const lookDaysDraft = ref(30);
const activeDaysDraft = ref(14);
const lookLinesDraft = ref(40);
const wechatDetected = ref<{ path: string; lastAt: number | null; bytes: number }[]>([]);
const wechatDetecting = ref(false);
const backupPick = ref<string[]>([]);
const backupOutDraft = ref("");
const dashOpen = ref(false);
const dashSrc = ref("");

function wsSend(msg: ClientToServer) { emit("send", msg); }
function wechatToolSwitch() {
  const stop = wechat.value.tool.running;
  wechatToolBusy.value = true;
  wechatToolMsg.value = stop ? "正在停……" : "正在启动微信工具，等它的仪表盘答话（第一次可能要十几秒）……";
  wsSend({ type: "wechat_tool", payload: { action: stop ? "stop" : "start" } });
}
function wechatSaveWatch() { wsSend({ type: "set_wechat", payload: { ...watchDraft } }); }
function wechatSaveTool(path = wechatToolDraft.value) { wsSend({ type: "set_wechat", payload: { toolPath: path.trim() } }); }
function wechatFfmpegScan() { ffmpegScanning.value = true; ffmpegList.value = []; wsSend({ type: "wechat_ffmpeg", payload: { action: "scan" } }); }
function wechatFfmpegUse(path: string) { wechatToolMsg.value = "正在复制……"; wsSend({ type: "wechat_ffmpeg", payload: { action: "use", path } }); ffmpegList.value = []; }
function wechatFfmpegDownload() {
  ffmpegNoneUsable.value = false;
  wechatToolBusy.value = true;
  wechatToolMsg.value = "正在下载图片解码器（约 100 MB），请稍候…";
  wsSend({ type: "wechat_ffmpeg", payload: { action: "download" } });
}
function wechatSetAutoStart(on: boolean) { wsSend({ type: "set_wechat", payload: { toolAutoStart: on } }); }
function wechatSetImageCloud(on: boolean) { wsSend({ type: "set_wechat", payload: { imageCloud: on } }); }
function wechatRefresh() { if (props.connected) wsSend({ type: "get_wechat" }); }
function wechatReadNow() {
  wechatReading.value = true;
  wechatReadStartedAt = Date.now();
  wechatReadMsg.value = "正在读取最新微信消息，首次或增量同步可能需要 1～2 分钟，可先进行其他操作。";
  wsSend({ type: "wechat_read_now" });
}
function wechatSetEnabled(on: boolean) { wsSend({ type: "set_wechat", payload: { enabled: on } }); }
function wechatSaveUrl() {
  const payload: { pullUrl?: string; dashboardUrl?: string } = {};
  if (wechatUrlDraft.value.trim()) payload.pullUrl = wechatUrlDraft.value.trim();
  if (wechatDashDraft.value.trim()) payload.dashboardUrl = wechatDashDraft.value.trim();
  wsSend({ type: "set_wechat", payload });
}
function wechatToggleGroup(g: { id: string; on: boolean }) { wsSend({ type: "set_wechat", payload: g.on ? { removeGroup: g.id } : { addGroup: g.id } }); }
function wechatSetAutoGroups(on: boolean) { wsSend({ type: "set_wechat", payload: { autoGroups: on } }); }
function wechatScanGroups() { wsSend({ type: "set_wechat", payload: { scanGroups: true } }); }
function wechatSaveActiveDays() { wsSend({ type: "set_wechat", payload: { activeDays: Math.min(365, Math.max(1, Math.round(Number(activeDaysDraft.value) || 14))) } }); }
function wechatSaveLookup() { wsSend({ type: "set_wechat", payload: { lookbackDays: Number(lookDaysDraft.value) || 30, lookupLines: Number(lookLinesDraft.value) || 40 } }); }
function wechatDetectDbs() { wechatDetecting.value = true; wsSend({ type: "wechat_detect_dbs" }); }
function wechatSaveBackup() {
  wsSend({ type: "set_wechat", payload: { backupDbDirs: [...backupPick.value], backupOutputDir: backupOutDraft.value.trim() } });
}
function shortDbDir(p: string) { const m = /(wxid_[^\\/]+)/.exec(p); return m ? m[1] : p.slice(-40); }
function fmtBytes(n: number) { return n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n > 0 ? `${Math.round(n / 1e3)} KB` : "—"; }
function fmtLastUsed(ms: number | null) {
  if (!ms) return "没读到";
  const days = appDayDiff(ms);
  const hm = appHm(ms);
  return days === 0 ? `今天 ${hm}` : days === 1 ? `昨天 ${hm}` : days < 60 ? `${days} 天前` : appDate(ms);
}
function dashBase() { return (wechat.value.dashboardUrl || "http://127.0.0.1:5000").replace(/\/+$/, ""); }
function dashGo(path: string) { dashOpen.value = true; dashSrc.value = dashBase() + path; }

function handleDisconnect() {
  if (wechatReading.value) { wechatReading.value = false; wechatReadMsg.value = "大脑中途重启，本次读取未完成，重连后可再试。"; }
  if (wechatToolBusy.value) { wechatToolBusy.value = false; wechatToolMsg.value = "大脑中途重启，请刷新确认工具运行状态。"; }
}

function handleMessage(msg: ServerToClient) {
  if (msg.type === "wechat_recent_files" || msg.type === "wechat_file_staged") {
    wechatFilesCard.value?.handleMessage(msg);
    return;
  }
  if (msg.type === "wechat_status") {
    wechat.value = msg.payload;
    wechatToolDraft.value = msg.payload.tool.path;
    if (msg.payload.watch) {
      const w = msg.payload.watch;
      Object.assign(watchDraft, { dingQuietSec: w.dingQuietSec, dingMaxSec: w.dingMaxSec, walMinMin: w.walMinMin, walMaxMin: w.walMaxMin, hourlyMax: w.hourlyMax });
    }
    wechatUrlDraft.value = msg.payload.pullUrl;
    wechatDashDraft.value = msg.payload.dashboardUrl;
    lookDaysDraft.value = msg.payload.lookbackDays;
    activeDaysDraft.value = msg.payload.activeDays ?? 14;
    lookLinesDraft.value = msg.payload.lookupLines;
    backupPick.value = [...msg.payload.backupDbDirs];
    backupOutDraft.value = msg.payload.backupOutputDir;
    return;
  }
  if (msg.type === "wechat_db_dirs") {
    wechatDetecting.value = false;
    const seen = new Set(msg.payload.dirs.map((d) => d.path));
    wechatDetected.value = [...msg.payload.dirs, ...backupPick.value.filter((p) => !seen.has(p)).map((p) => ({ path: p, lastAt: null, bytes: 0 }))];
    if (!backupPick.value.length && msg.payload.dirs.length) backupPick.value = [msg.payload.dirs[0].path];
    return;
  }
  if (msg.type === "wechat_read_progress") {
    if (wechatReading.value) wechatReadMsg.value = `${msg.payload.text}（已过 ${Math.round((Date.now() - wechatReadStartedAt) / 1000)} 秒）`;
    return;
  }
  if (msg.type === "wechat_ffmpeg_list") {
    ffmpegScanning.value = false;
    ffmpegList.value = msg.payload.items;
    ffmpegNoneUsable.value = !msg.payload.items.some((f) => f.hevc);
    if (ffmpegNoneUsable.value) wechatToolMsg.value = msg.payload.items.length ? "本机找到的 ffmpeg 均不支持 H.265 解码，可点击下载。" : "本机未找到可用的 ffmpeg，可点击下载。";
    return;
  }
  if (msg.type === "wechat_ffmpeg_progress") {
    if (wechatToolBusy.value) wechatToolMsg.value = `正在下载：${msg.payload.text}`;
    return;
  }
  if (msg.type === "wechat_tool_result") {
    wechatToolBusy.value = false;
    wechatToolMsg.value = msg.payload.msg;
    return;
  }
  if (msg.type === "wechat_read_result") {
    wechatReading.value = false;
    const { total, primed, sessions } = msg.payload;
    if (total > 0) wechatReadMsg.value = `读取完成：共入库 ${total} 条（来自 ${sessions} 个会话），可前往「见闻」页查看「聊天」频道。`;
    else if (primed > 0) wechatReadMsg.value = `已就位：记下了当前 ${primed} 个会话的位置。按设计不倒灌历史——给自己发条新消息，再点一次「立即读取」就能读到了。`;
    else wechatReadMsg.value = "没有新消息（也没有新会话需要定位）。";
  }
}

defineExpose({ handleMessage, handleDisconnect, refresh: wechatRefresh });
</script>

<template>
  <div class="at-page wx-page">
    <header class="at-page-head">
      <div class="at-page-title-group">
        
        <h2 class="at-page-title">
          <span class="at-ic-badge accent"><UiIcon name="message-circle" :size="16" /></span>
          微信聊天
        </h2>
        <p class="at-page-sub">读取私聊与群聊作为见闻与待办线索；隐私模式开启时自动暂停</p>
      </div>
      <div class="at-page-actions">
        <span class="at-pill" :class="wechat.reachable ? 'ok' : 'err'">
          <span class="at-dot"></span>
          {{ wechat.reachable ? "工具已连接" : "工具未连接" }}
        </span>
        <button class="wx-btn" :class="{ active: wechat.enabled }" @click="wechatSetEnabled(!wechat.enabled)">
          <UiIcon :name="wechat.enabled ? 'check' : 'power'" :size="13" />
          {{ wechat.enabled ? "读取已开启" : "开启读取" }}
        </button>
        <button class="wx-btn" @click="wechatRefresh"><UiIcon name="refresh" :size="13" /> 刷新</button>
        <button class="wx-btn primary" :disabled="!wechat.enabled || !wechat.reachable || wechatReading" @click="wechatReadNow">
          <UiIcon name="download" :size="13" />
          {{ wechatReading ? "读取中…" : "立即读取" }}
        </button>
      </div>
    </header>

    <div v-if="wechat.privacyBlocking" class="at-notice warn">
      <UiIcon name="lock" :size="15" />
      <span>隐私模式开启中，微信同步已暂停。</span>
    </div>
    <div v-else-if="!wechat.reachable" class="at-notice warn">
      <UiIcon name="alert-triangle" :size="15" />
      <span>暂未连接工具仪表盘，可前往「工具与备份」一键启动。</span>
    </div>
    <div v-if="wechatReadMsg" class="at-notice">
      <UiIcon name="activity" :size="15" />
      <span>{{ wechatReadMsg }}</span>
    </div>

    <nav class="at-seg" role="tablist">
      <button type="button" class="at-seg-btn" :class="{ on: wechatSubTab === 'sync' }" @click="wechatSubTab = 'sync'">
        <UiIcon name="paperclip" :size="13" /> 同步与文件
      </button>
      <button type="button" class="at-seg-btn" :class="{ on: wechatSubTab === 'groups' }" @click="wechatSubTab = 'groups'">
        <UiIcon name="users" :size="13" /> 群聊与察觉
        <span v-if="wechatGroupsSelectedCount" class="at-seg-count">{{ wechatGroupsSelectedCount }}</span>
      </button>
      <button type="button" class="at-seg-btn" :class="{ on: wechatSubTab === 'tools' }" @click="wechatSubTab = 'tools'">
        <UiIcon name="wrench" :size="13" /> 工具与备份
      </button>
    </nav>

    <div v-show="wechatSubTab === 'sync'" class="at-stack">
      <section class="at-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="sliders" :size="15" /> 同步概览与看图策略</h3>
          <span v-if="wechat.lastPollAt" class="at-pill">上次读取 {{ appDateTime(wechat.lastPollAt) }} · 共 {{ wechat.lastPollTotal }} 条</span>
        </div>
        <div class="at-list">
          <div class="at-row">
            <div>
              <b>聊天图片识别</b>
              <div class="hint" style="margin:2px 0 0">{{ wechat.imageCloud ? "云端快速识图；隐私模式开启时自动回落本机" : "仅在本机识图，图片绝不出电脑" }}</div>
            </div>
            <label class="wx-check-pill" :class="{ on: wechat.imageCloud }">
              <input type="checkbox" :checked="wechat.imageCloud" @change="wechatSetImageCloud(!wechat.imageCloud)" />
              <span>交给云端看</span>
            </label>
          </div>
        </div>
      </section>

      <WechatRecentFilesCard
        ref="wechatFilesCard"
        :connected="connected"
        :active="active"
        @send="wsSend($event)"
      />
    </div>

    <div v-show="wechatSubTab === 'groups'" class="at-grid-main-side">
      <section class="at-card">
        <div class="at-card-head">
          <div class="wx-head-title-wrap">
            <h3 class="at-card-title"><UiIcon name="users" :size="15" /> 群聊监听列表</h3>
            <span v-if="wechat.reachable" class="at-pill">已勾 {{ wechatGroupsSelectedCount }} / {{ wechat.groups.length }}</span>
          </div>
          <div class="wx-head-actions">
            <button class="wx-btn sm" :class="{ active: wechat.autoGroups }" @click="wechatSetAutoGroups(!wechat.autoGroups)">
              {{ wechat.autoGroups ? "发言自动勾选：开" : "发言自动勾选：关" }}
            </button>
            <button v-if="wechat.autoGroups" class="wx-btn sm" :disabled="wechat.scanningGroups" @click="wechatScanGroups">
              <UiIcon name="rotate-ccw" :size="12" />
              {{ wechat.scanningGroups ? "扫描中…" : "回溯近两周" }}
            </button>
          </div>
        </div>
        <template v-if="wechat.reachable">
          <div class="wx-group-toolbar">
            <div class="wx-search-wrap">
              <UiIcon name="search" :size="14" />
              <input v-model="wechatGroupQuery" type="text" class="wx-search-input" placeholder="搜索群名称快速勾选…" />
              <button v-if="wechatGroupQuery" type="button" class="wx-search-clear" @click="wechatGroupQuery = ''">
                <UiIcon name="x" :size="12" />
              </button>
            </div>
            <div class="at-seg wx-mini-seg">
              <button type="button" class="at-seg-btn" :class="{ on: wechatGroupFilter === 'all' }" @click="wechatGroupFilter = 'all'">全部</button>
              <button type="button" class="at-seg-btn" :class="{ on: wechatGroupFilter === 'on' }" @click="wechatGroupFilter = 'on'">已勾 {{ wechatGroupsSelectedCount }}</button>
              <button type="button" class="at-seg-btn" :class="{ on: wechatGroupFilter === 'off' }" @click="wechatGroupFilter = 'off'">未勾</button>
            </div>
          </div>

          <p v-if="!wechat.groups.length" class="at-empty">未发现群聊。</p>
          <p v-else-if="!filteredWechatGroups.length" class="at-empty">没有匹配「{{ wechatGroupQuery }}」的群聊。</p>
          <div v-else class="wechat-group-grid">
            <label
              v-for="g in filteredWechatGroups"
              :key="g.id"
              class="wx-group-tile"
              :class="{ on: g.on }"
              :title="g.name + (g.auto ? `（自动 · ${appDate(g.auto)}）` : g.off && wechat.autoGroups ? '（已手动取消）' : '')"
            >
              <input type="checkbox" :checked="g.on" @change="wechatToggleGroup(g)" />
              <span class="wx-group-name">{{ g.name }}</span>
              <span v-if="g.auto" class="wx-group-tag">自动</span>
              <span v-else-if="g.off && wechat.autoGroups" class="wx-group-tag muted">已取消</span>
            </label>
          </div>
        </template>
        <p v-else class="at-empty">连接工具仪表盘后可管理群聊列表。</p>
      </section>

      <section class="at-card wx-sense-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="radar" :size="15" /> 私聊范围与消息察觉</h3>
        </div>
        <div class="at-list">
          <div class="at-row wx-setting-row">
            <div class="wx-setting-meta">
              <b>常聊私聊回看</b>
              <small>自动跟踪近 N 天活跃私聊</small>
            </div>
            <div class="wx-inline-ctrl">
              <input type="number" min="1" max="365" class="wx-num-in" v-model.number="activeDaysDraft" @keyup.enter="wechatSaveActiveDays" />
              <span class="wx-unit">天</span>
              <button class="wx-btn sm" @click="wechatSaveActiveDays">保存</button>
            </div>
          </div>
          <div class="at-row wx-setting-row">
            <div class="wx-setting-meta">
              <b>按需查询范围</b>
              <small>主动回溯的时长与条数上限</small>
            </div>
            <div class="wx-inline-ctrl">
              <input type="number" min="1" max="365" class="wx-num-in" v-model.number="lookDaysDraft" @keyup.enter="wechatSaveLookup" />
              <span class="wx-unit">天</span>
              <input type="number" min="5" max="200" class="wx-num-in" v-model.number="lookLinesDraft" @keyup.enter="wechatSaveLookup" />
              <span class="wx-unit">条</span>
              <button class="wx-btn sm" @click="wechatSaveLookup">保存</button>
            </div>
          </div>
        </div>

        <div class="wx-watch-sec" v-if="wechat.watch">
          <div class="at-card-head" style="margin-bottom:10px">
            <h4 class="at-card-title" style="font-size:0.86rem"><UiIcon name="bell" :size="14" /> 提示音与增量察觉</h4>
            <button class="wx-btn sm primary" @click="wechatSaveWatch">保存参数</button>
          </div>
          <div class="wx-watch-grid">
            <label class="wx-watch-field">
              <span>消息后等待</span>
              <div class="wx-inline-ctrl">
                <input type="number" min="5" max="300" class="wx-num-in" v-model.number="watchDraft.dingQuietSec" />
                <span class="wx-unit">秒</span>
              </div>
            </label>
            <label class="wx-watch-field">
              <span>最长等待</span>
              <div class="wx-inline-ctrl">
                <input type="number" min="15" max="600" class="wx-num-in" v-model.number="watchDraft.dingMaxSec" />
                <span class="wx-unit">秒</span>
              </div>
            </label>
            <label class="wx-watch-field">
              <span>定时同步间隔</span>
              <div class="wx-inline-ctrl">
                <input type="number" min="2" max="120" class="wx-num-in sm" v-model.number="watchDraft.walMinMin" />
                <span class="wx-unit">–</span>
                <input type="number" min="10" max="360" class="wx-num-in sm" v-model.number="watchDraft.walMaxMin" />
                <span class="wx-unit">分</span>
              </div>
            </label>
            <label class="wx-watch-field">
              <span>每小时上限</span>
              <div class="wx-inline-ctrl">
                <input type="number" min="1" max="120" class="wx-num-in" v-model.number="watchDraft.hourlyMax" />
                <span class="wx-unit">次/h</span>
              </div>
            </label>
          </div>
          <div class="wx-watch-stats">
            <span>今日提示 <b>{{ wechat.watch.dingsToday }}</b> 次</span>
            <span>本小时读取 <b>{{ wechat.watch.decryptsHour }}</b> 次</span>
            <span>当前间隔 <b>{{ wechat.watch.walBackoffMin }}</b> 分</span>
            <span v-if="wechat.watch.lastReadAt" class="wx-watch-last">
              上次 {{ appHms(wechat.watch.lastReadAt) }}（{{ cleanWechatReason(wechat.watch.lastReason) }}）
            </span>
          </div>
        </div>
      </section>
    </div>

    <div v-show="wechatSubTab === 'tools'" class="at-stack">
      <div class="at-grid-2">
        <section class="at-card">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="wrench" :size="15" /> 工具托管与解码</h3>
          </div>
          <div class="wx-tool-form">
            <div class="wx-tool-row">
              <label class="wx-tool-lbl">仪表盘地址</label>
              <input class="wx-text-in" v-model="wechatDashDraft" placeholder="http://127.0.0.1:5000" @keyup.enter="wechatSaveUrl" />
              <button class="wx-btn sm" @click="wechatSaveUrl">测试</button>
            </div>
            <div class="wx-tool-row">
              <label class="wx-tool-lbl">进程状态</label>
              <button class="wx-btn sm" :class="{ active: wechat.tool.running }"
                      :disabled="wechatToolBusy || (wechat.tool.running && !wechat.tool.ours) || (!wechat.tool.running && !wechat.tool.launchable)"
                      @click="wechatToolSwitch">
                {{ wechatToolBusy ? '处理中…' : wechat.tool.running ? (wechat.tool.ours ? '运行中（停止）' : '外部运行中') : '一键启动' }}
              </button>
              <label class="wx-check-pill" :class="{ on: wechat.tool.autoStart }">
                <input type="checkbox" :checked="wechat.tool.autoStart" @change="wechatSetAutoStart(!wechat.tool.autoStart)" />
                <span>随桌宠自启</span>
              </label>
            </div>
            <div class="wx-tool-row">
              <label class="wx-tool-lbl">工具路径</label>
              <input class="wx-text-in" v-model="wechatToolDraft" placeholder="含 wechat_exp.exe 或 src/main.py" @keyup.enter="wechatSaveTool()" />
              <button class="wx-btn sm" @click="wechatSaveTool()">保存</button>
            </div>
            <div class="wx-tool-row" v-if="!wechat.tool.path && wechat.tool.candidates.length">
              <label class="wx-tool-lbl">候选路径</label>
              <button class="wx-btn sm" v-for="c in wechat.tool.candidates" :key="c" @click="wechatSaveTool(c)" :title="c">{{ c }}</button>
            </div>
            <div class="wx-tool-row">
              <label class="wx-tool-lbl">图片解码</label>
              <span class="at-pill" :class="wechat.tool.ffmpeg ? 'ok' : 'warn'">
                {{ wechat.tool.ffmpeg ? "ffmpeg 就绪（可看原图）" : "缺少 ffmpeg（仅缩略图）" }}
              </span>
              <button class="wx-btn sm" :disabled="ffmpegScanning || !wechat.tool.path" @click="wechatFfmpegScan">
                {{ ffmpegScanning ? "查找中…" : (wechat.tool.ffmpeg ? "更换" : "扫描本机") }}
              </button>
              <button class="wx-btn sm primary" v-if="ffmpegNoneUsable && !wechat.tool.ffmpeg" :disabled="wechatToolBusy || !wechat.tool.running" @click="wechatFfmpegDownload">
                下载 (~100MB)
              </button>
            </div>
          </div>
          <div v-if="ffmpegList.length" class="ffmpeg-list">
            <div v-for="(f, i) in ffmpegList" :key="f.path" class="wx-tool-row">
              <button class="wx-btn sm" :disabled="!f.hevc" @click="wechatFfmpegUse(f.path)">{{ i === 0 && f.hevc ? '推荐' : '选用' }}</button>
              <span :title="f.path">{{ f.path }}</span>
              <span class="hint">{{ f.version || '未知' }} · {{ f.mb }}MB</span>
            </div>
          </div>
          <p v-if="wechatToolMsg" class="wechat-readmsg" :class="{ busy: wechatToolBusy }">{{ wechatToolMsg }}</p>
        </section>

        <section class="at-card">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="database" :size="15" /> 自动备份账号与目录</h3>
            <button class="wx-btn sm" :disabled="wechatDetecting" @click="wechatDetectDbs">{{ wechatDetecting ? '探测中…' : '探测账号' }}</button>
          </div>
          <p class="hint" v-if="!wechatDetected.length && !backupPick.length">点击右上角探测本机微信账号目录。</p>
          <div class="at-list">
            <label v-for="(d, i) in (wechatDetected.length ? wechatDetected : backupPick.map((p) => ({ path: p, lastAt: null, bytes: 0 })))" :key="d.path" class="at-row" :title="d.path" style="cursor:pointer">
              <span style="display:inline-flex;align-items:center;gap:8px">
                <input type="checkbox" :value="d.path" v-model="backupPick" />
                <span class="at-mono">{{ shortDbDir(d.path) }}</span>
              </span>
              <span class="hint" style="margin:0">
                <template v-if="d.lastAt">{{ fmtLastUsed(d.lastAt) }} · {{ fmtBytes(d.bytes) }}</template>
                <template v-if="i === 0 && d.lastAt && wechatDetected.length > 1"> · 推荐</template>
              </span>
            </label>
          </div>
          <div class="wx-tool-row" style="margin-top:12px">
            <label class="wx-tool-lbl">输出目录</label>
            <input class="wx-text-in" v-model="backupOutDraft" placeholder="留空使用工具默认路径" />
            <button class="wx-btn sm" @click="wechatSaveBackup">保存</button>
          </div>
        </section>
      </div>

      <section class="at-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="terminal" :size="15" /> 内嵌工具仪表盘 <span class="at-mono" style="font-size:0.74rem;color:var(--text-muted)">{{ dashBase() }}</span></h3>
          <div class="wx-head-actions dash-tabs">
            <button class="wx-btn sm" @click="dashGo('/backup')"><UiIcon name="database" :size="13" /> 一键备份</button>
            <button class="wx-btn sm" @click="dashGo('/keyscan')"><UiIcon name="key" :size="13" /> 提取密钥</button>
            <button class="wx-btn sm" @click="dashGo('/')"><UiIcon name="home" :size="13" /> 仪表盘首页</button>
            <a :href="dashBase() + '/'" target="_blank" rel="noopener" class="wx-btn sm"><UiIcon name="external-link" :size="13" /> 浏览器打开</a>
          </div>
        </div>
        <div v-if="dashOpen" class="dash-frame-wrap">
          <iframe :src="dashSrc" class="dash-frame" title="WeChat EXP 仪表盘"></iframe>
        </div>
        <p v-else class="at-empty">点击上方按钮在此展开内嵌工具仪表盘。</p>
      </section>
    </div>
  </div>
</template>
