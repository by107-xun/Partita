<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  AVATAR_PORT,
  BRAIN_PORT,
  type ActionDecisionLog,
  type BackendLogs,
  type RuntimeStatus,
  type ServerToClient,
  type TimezoneStateView,
} from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";
import DbStorageGovernanceCard from "./DbStorageGovernanceCard.vue";
import { emotionDisplay, fmtDateTime, fmtTime } from "./adminFormatters";

const props = defineProps<{
  active: boolean;
  runtime: RuntimeStatus | null;
  timezoneState: TimezoneStateView | null;
}>();
const emit = defineEmits<{ send: [msg: unknown] }>();
function wsSend(msg: unknown) { emit("send", msg); }

const statusSubTab = ref<"overview" | "diagnostics" | "logs">("overview");

const backendLogs = ref<BackendLogs | null>(null);
interface EnergySpendEvent {
  id: string;
  at: string;
  reason: string;
  fatigueAdded: number;
  energyAfter: number;
  fatigueAfter: number;
  baseline: number;
}
const energySpendEvents = computed<EnergySpendEvent[]>(() => {
  const events: EnergySpendEvent[] = [];
  const sourceLines = backendLogs.value?.energySpendLines ?? backendLogs.value?.lines ?? [];
  for (const [index, line] of sourceLines.entries()) {
    const match = line.match(/^\[([^\]]+)] \[精力] 消耗 \+([\d.]+)(?:（([^）]+)）)? → .*?（energy ([\d.]+)｜疲劳 ([\d.]+)｜基线 ([\d.]+)｜vigor -?[\d.]+）/);
    if (!match) continue;
    events.push({
      id: `${index}-${match[1]}-${match[3] ?? "unknown"}`,
      at: match[1],
      reason: match[3] || "未注明原因",
      fatigueAdded: Number(match[2]),
      energyAfter: Number(match[4]),
      fatigueAfter: Number(match[5]),
      baseline: Number(match[6]),
    });
  }
  return events.reverse().slice(0, 30);
});
const localNow = ref(new Date());
const energyValue = ref<number | null>(null);
const energyUpdatedAt = ref("");
const energyPercent = computed(() => Math.round((energyValue.value ?? 0) * 100));
const energyBand = computed(() => {
  const value = energyValue.value;
  if (value == null) return { key: "unknown", label: "等待精力数据" };
  if (value >= 0.75) return { key: "high", label: "精神很好" };
  if (value >= 0.55) return { key: "normal", label: "精神正常" };
  if (value >= 0.38) return { key: "soft", label: "有点乏" };
  if (value >= 0.22) return { key: "tired", label: "挺累的" };
  return { key: "exhausted", label: "精疲力尽" };
});
const BACKEND_LOG_LIMIT = 800;
const coreBackupUrl = `http://127.0.0.1:${AVATAR_PORT}/__backup_core_zip`;
const diagnosticsZipUrl = `http://127.0.0.1:${BRAIN_PORT}/api/diagnostics/bundle.zip`;
const HEALTH_API = `http://127.0.0.1:${BRAIN_PORT}/api/system`;
const BACKUP_API = `http://127.0.0.1:${BRAIN_PORT}/api/system/backup`;
interface BackupSnapshotView { id: string; createdAt: string; note: string; totalBytes: number; files: Array<{ name: string }> }
const restoreNote = ref("");
const restoreTone = ref<"ok" | "err" | "info">("info");
const restoreBusy = ref(false);
const healthBusy = ref(false);
const healthSummary = ref("");
const backupList = ref<BackupSnapshotView[]>([]);
const backupBusy = ref(false);
const backupNote = ref("");
const dbStorageCardRef = ref<InstanceType<typeof DbStorageGovernanceCard> | null>(null);

async function runSelfHealNow() {
  healthBusy.value = true;
  try {
    const res = await fetch(`${HEALTH_API}/self-heal`, { method: "POST" });
    const data = (await res.json()) as { ok?: boolean; beforeRssMb?: number; afterRssMb?: number; actions?: string[] };
    if (data.ok) {
      healthSummary.value = `内存清理完成：${data.beforeRssMb ?? "?"} → ${data.afterRssMb ?? "?"} MB${data.actions?.length ? ` · ${data.actions[0]}` : ""}`;
    } else {
      healthSummary.value = "体检未返回有效结果，请稍后重试。";
    }
  } catch {
    healthSummary.value = "未能连接本机大脑执行自检。";
  } finally {
    healthBusy.value = false;
  }
}

async function refreshBackups() {
  try {
    const res = await fetch(`${BACKUP_API}/list`);
    const data = (await res.json()) as { ok?: boolean; backups?: BackupSnapshotView[] };
    if (data.ok) backupList.value = data.backups ?? [];
  } catch {  }
}

async function createBackupNow() {
  backupBusy.value = true;
  backupNote.value = "";
  try {
    const res = await fetch(`${BACKUP_API}/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note: "控制台一键快照" }),
    });
    const data = (await res.json()) as { ok?: boolean; backup?: BackupSnapshotView; backups?: BackupSnapshotView[] };
    if (data.ok && data.backup) {
      backupList.value = data.backups ?? backupList.value;
      const kb = Math.max(1, Math.round(data.backup.totalBytes / 1024));
      backupNote.value = `已备份 ${data.backup.files.length} 份个人核心数据（${kb} KB · 含完整性校验，不含密钥）`;
    }
  } catch {
    backupNote.value = "备份失败，请确认大脑运行中。";
  } finally {
    backupBusy.value = false;
  }
}

async function restoreBackupById(id: string) {
  if (!window.confirm(`确认恢复快照 ${id}？（恢复前会自动拍一份当前数据保护快照，不丢失现有数据）`)) return;
  backupBusy.value = true;
  try {
    const res = await fetch(`${BACKUP_API}/restore`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const data = (await res.json()) as { ok?: boolean; note?: string; backups?: BackupSnapshotView[] };
    backupNote.value = data.note ?? (data.ok ? "恢复完成" : "恢复失败");
    if (data.backups) backupList.value = data.backups;
  } catch {
    backupNote.value = "恢复失败，请确认大脑运行中。";
  } finally {
    backupBusy.value = false;
  }
}

function pickCoreBackupRestore() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".zip,application/zip";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    if (!confirm(`确定从「${file.name}」恢复核心个人数据？\n\n恢复前会自动给当前数据拍一份保护快照（backups/pre-restore-*.zip），绝不覆盖 .env 密钥。`)) return;
    restoreBusy.value = true;
    restoreTone.value = "info";
    restoreNote.value = "正在校验白名单并拍保护快照…";
    try {
      const r = await fetch(`http://127.0.0.1:${AVATAR_PORT}/__restore_core_zip`, {
        method: "POST",
        headers: { "Content-Type": "application/zip" },
        body: file,
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; restoredFiles?: string[]; restartRequired?: boolean; error?: string };
      if (!r.ok || !j.ok) {
        restoreTone.value = "err";
        restoreNote.value = `恢复失败：${j.error || "无效备份包"}`;
        return;
      }
      restoreTone.value = "ok";
      restoreNote.value = `已恢复 ${j.restoredFiles?.length ?? 0} 个核心文件${j.restartRequired ? "（含数据库，重启大脑后完全生效）" : "，已自动留存恢复前快照"}。`;
    } catch {
      restoreTone.value = "err";
      restoreNote.value = "上传失败，请确认本机大脑正在运行。";
    } finally {
      restoreBusy.value = false;
    }
  };
  input.click();
}

const actionLogs = ref<ActionDecisionLog[]>([]);
function actionReasonLabel(r: ActionDecisionLog): string {
  if (r.reason === "sent") return "已触发";
  if (r.reason === "cooldown") return `冷却中 ${r.cooldownLeftSec ?? 0}s`;
  return "未挑动作";
}
function mixLabel(mix: Record<string, number>): string {
  return Object.entries(mix).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${emotionDisplay(k)} ${Math.round(v * 100)}%`).join(" / ");
}

function fmtDuration(sec: number) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h) return `${h}小时 ${m}分`;
  if (m) return `${m}分 ${r}秒`;
  return `${r}秒`;
}
function fmtWait(sec: number) {
  if (sec <= 0) return "现在可触发";
  return fmtDuration(sec);
}
function proactiveStateLabel(s?: RuntimeStatus["proactive"]["state"]) {
  if (s === "off") return "已关闭";
  if (s === "stopped") return "未回复已达上限";
  if (s === "ready") return "可主动发言";
  return "等待间隔";
}
function innerThoughtStateLabel(s?: RuntimeStatus["innerThought"]["state"]) {
  if (s === "off") return "已关闭";
  if (s === "capped") return "本次已达上限";
  if (s === "ready") return "可冒念头";
  return "等待间隔";
}
function continuityModeLabel(m?: RuntimeStatus["continuity"]["mode"]) {
  if (m === "follow_live") return "动态跟进";
  if (m === "play_along") return "一起参与";
  if (m === "listen_along") return "共同观看/聆听";
  if (m === "relationship_context") return "关系语境";
  if (m === "task_watch") return "看顾提醒";
  return "无持续姿态";
}
function continuityStateText(c?: RuntimeStatus["continuity"]) {
  if (!c || c.state === "none") return "未激活";
  return `${c.state === "stale" ? "可能已弱化" : "活跃"} · ${fmtDuration(c.ageSec)}`;
}
function shortPath(p: string) {
  return p.replace(/^.*server[\\/]/, "server/");
}

function refresh() {
  localNow.value = new Date();
  wsSend({ type: "get_runtime_status" });
  void refreshBackups();
  void dbStorageCardRef.value?.refresh();
  if (props.active && statusSubTab.value === "logs") {
    wsSend({ type: "get_backend_logs", payload: { limit: BACKEND_LOG_LIMIT } });
  }
}

watch(() => props.active, (on) => {
  if (on) void refreshBackups();
}, { immediate: true });

watch(statusSubTab, (tab) => {
  if (props.active && tab === "logs") {
    wsSend({ type: "get_backend_logs", payload: { limit: BACKEND_LOG_LIMIT } });
  }
});

function handleMessage(msg: ServerToClient) {
  if (msg.type === "action_logs") {
    actionLogs.value = msg.payload.items;
  } else if (msg.type === "action_log") {
    actionLogs.value = [msg.payload, ...actionLogs.value.filter((x) => x.id !== msg.payload.id)].slice(0, 80);
  } else if (msg.type === "energy") {
    energyValue.value = Math.max(0, Math.min(1, msg.payload.value));
    energyUpdatedAt.value = new Date().toISOString();
  } else if (msg.type === "backend_logs") {
    backendLogs.value = msg.payload;
  }
}

defineExpose({ handleMessage, refresh });
</script>

<template>
      <div class="at-page" v-show="props.active">
        <header class="at-page-head">
          <div class="at-page-title-group">
            
            <h2 class="at-page-title">
              <span class="at-ic-badge accent"><UiIcon name="activity" :size="16" /></span>
              运行状态
            </h2>
            <p class="at-page-sub">大脑进程、精力节律、多端感知源与实时日志监控</p>
          </div>
          <div class="at-page-actions">
            <a :href="diagnosticsZipUrl" download class="wx-btn sm" title="导出已自动擦除密钥/手机号/用户名路径的脱敏诊断包">
              <UiIcon name="download" :size="13" /> 导出脱敏诊断包
            </a>
            <a :href="coreBackupUrl" download class="wx-btn sm" title="打包记忆、人物与核心配置，方便换机迁移">
              <UiIcon name="archive" :size="13" /> 导出换机备份
            </a>
            <button class="wx-btn sm" :disabled="restoreBusy" @click="pickCoreBackupRestore" title="从核心备份 ZIP 安全恢复（恢复前自动拍保护快照）">
              <UiIcon name="upload" :size="13" /> {{ restoreBusy ? "恢复中…" : "导入换机恢复" }}
            </button>
            <span class="at-pill">{{ runtime ? `刷新于 ${fmtTime(runtime.now)}` : '等待大脑回传' }}</span>
            <button class="reflect-btn" @click="refresh"><UiIcon name="refresh" :size="13" /> 刷新</button>
          </div>
        </header>
        <div v-if="restoreNote" class="at-notice" :class="restoreTone === 'ok' ? 'ok' : restoreTone === 'err' ? 'err' : ''">
          <UiIcon :name="restoreTone === 'ok' ? 'check-circle' : restoreTone === 'err' ? 'alert-triangle' : 'info'" :size="15" />
          <span>{{ restoreNote }}</span>
        </div>

        <nav class="at-seg" role="tablist">
          <button type="button" class="at-seg-btn" :class="{ on: statusSubTab === 'overview' }" @click="statusSubTab = 'overview'">
            <UiIcon name="activity" :size="13" /> 运行概览
          </button>
          <button type="button" class="at-seg-btn" :class="{ on: statusSubTab === 'logs' }" @click="statusSubTab = 'logs'">
            <UiIcon name="terminal" :size="13" /> 精力与实时日志
          </button>
        </nav>

        <div v-show="statusSubTab === 'overview'" class="at-stack">
          <p v-if="!runtime" class="at-card at-empty">尚未收到运行状态快照。</p>
          <template v-else>
            <div class="at-kpi-strip">
              <div class="at-kpi">
                <span class="at-kpi-label"><UiIcon name="clock" :size="13" /> 控制台时间</span>
                <strong class="at-kpi-val">{{ fmtDateTime(localNow.toISOString()) }}</strong>
                <span class="at-kpi-sub">{{ (timezoneState ?? runtime.timezone)?.effectiveLabel || "按电脑时区" }}</span>
              </div>
              <div class="at-kpi">
                <span class="at-kpi-label"><UiIcon name="cpu" :size="13" /> 大脑运行时长</span>
                <strong class="at-kpi-val ok">{{ fmtDuration(runtime.uptimeSec) }}</strong>
                <span class="at-kpi-sub">{{ runtime.clients }} 个活跃连接</span>
              </div>
              <div class="at-kpi">
                <span class="at-kpi-label"><UiIcon name="zap" :size="13" /> 当前精力</span>
                <strong class="at-kpi-val">{{ energyValue == null ? '同步中' : `${energyPercent}% · ${energyBand.label}` }}</strong>
                <span class="at-kpi-sub">{{ energyUpdatedAt ? `更新于 ${fmtTime(energyUpdatedAt)}` : '等待推送' }}</span>
              </div>
              <div class="at-kpi">
                <span class="at-kpi-label"><UiIcon name="plug" :size="13" /> 设备通道</span>
                <strong class="at-kpi-val">{{ runtime.devices ? `${runtime.devices.cards.filter((c) => c.state === 'online').length} / ${runtime.devices.cards.length} 在线` : '—' }}</strong>
                <span class="at-kpi-sub">{{ runtime.devices?.ambientReady ? '后台通道就绪' : '无感通道关闭' }}</span>
              </div>
            </div>

            <div v-if="runtime.clock && runtime.clock.status !== 'ok'" class="at-notice warn">
              <UiIcon name="alert-triangle" :size="15" />
              <span>{{ runtime.clock.note }}</span>
            </div>

            <section class="at-card">
              <div class="at-card-head">
                <h3 class="at-card-title"><UiIcon name="sliders" :size="15" /> 运行态明细</h3>
                <span class="at-pill" v-if="timezoneState ?? runtime.timezone">
                  <UiIcon :name="(timezoneState ?? runtime.timezone)?.mode === 'manual' ? 'lock' : 'compass'" :size="12" />
                  {{ (timezoneState ?? runtime.timezone)?.mode === 'manual' ? '手动锁定' : '自动判断' }} · {{ (timezoneState ?? runtime.timezone)?.reason }}
                </span>
              </div>
              <div class="status-grid">
                <div class="status-card energy-card" :class="`energy-${energyBand.key}`">
                  <span class="status-label">精力曲线</span>
                  <b>{{ energyValue == null ? '等待同步' : `${energyPercent}% · ${energyBand.label}` }}</b>
                  <div class="energy-meter" role="progressbar" aria-label="当前精力" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="energyPercent">
                    <span class="energy-fill" :style="{ width: `${energyPercent}%` }"></span>
                    <i class="energy-sleep-threshold" title="低于 38% 开始呈现困倦"></i>
                  </div>
                  <small>大脑时间 {{ fmtDateTime(runtime.now) }}</small>
                </div>
                <div class="status-card" :class="`state-${runtime.proactive.state}`">
                  <span class="status-label">主动发言</span>
                  <b>{{ proactiveStateLabel(runtime.proactive.state) }}</b>
                  <small>未回复 {{ runtime.proactive.misses }}/{{ runtime.proactive.maxMisses }} · {{ fmtWait(runtime.proactive.waitSec) }}</small>
                </div>
                <div class="status-card" :class="`state-${runtime.innerThought.state}`">
                  <span class="status-label">无声念头</span>
                  <b>{{ innerThoughtStateLabel(runtime.innerThought.state) }}</b>
                  <small>本次 {{ runtime.innerThought.countThisIdle }}/{{ runtime.innerThought.maxPerIdle }} · {{ fmtWait(runtime.innerThought.waitSec) }}</small>
                </div>
                <div class="status-card">
                  <span class="status-label">动作池</span>
                  <b>{{ runtime.action.pickPoolSize }} 可挑动作</b>
                  <small>总池 {{ runtime.action.poolSize }} · 冷却 {{ fmtWait(runtime.action.cooldownLeftSec) }}</small>
                </div>
                <div class="status-card wide">
                  <span class="status-label">环境察觉</span>
                  <b>{{ runtime.environment.fresh ? (runtime.environment.category || '未归类') : '信号过期' }}</b>
                  <small>{{ runtime.environment.title || '无窗口标题' }} · 空闲 {{ fmtDuration(runtime.environment.idleSec) }}</small>
                </div>
                <div class="status-card wide" :class="`state-${runtime.continuity.state}`">
                  <span class="status-label">持续状态</span>
                  <b>{{ continuityModeLabel(runtime.continuity.mode) }}</b>
                  <small>{{ runtime.continuity.focus || '无焦点' }} · {{ continuityStateText(runtime.continuity) }}</small>
                  <small v-if="runtime.continuity.rules">规则：{{ runtime.continuity.rules }}</small>
                </div>
                <div class="status-card wide">
                  <span class="status-label">形象 / 日志</span>
                  <b>{{ runtime.avatar.current || '未同步当前形象' }}</b>
                  <small>{{ runtime.avatar.importedCount }} 个导入模型 · {{ shortPath(runtime.logFile) }}</small>
                </div>
                <div v-if="runtime.perception" class="status-card wide">
                  <span class="status-label">此刻感知</span>
                  <b>{{ runtime.perception.presence.state === 'active' ? '在忙' : runtime.perception.presence.state === 'idle' ? '静置' : '未知' }} · 设备 {{ runtime.perception.activeDevice === 'unknown' ? '未知' : runtime.perception.activeDevice }}</b>
                  <small>
                    {{ runtime.perception.activity || '活动未知' }}
                    <template v-if="runtime.perception.scene"> · 场合：{{ runtime.perception.scene }}</template>
                    <template v-if="runtime.perception.situation"> · 处境：{{ runtime.perception.situation }}</template>
                    <template v-if="runtime.perception.groupMode || runtime.perception.nearbyCount > 0"> · 屋里旁人 {{ runtime.perception.nearbyCount }} 位</template>
                  </small>
                  <small>来源卡：新鲜 {{ runtime.perception.sourceSummary.fresh }} / 过期 {{ runtime.perception.sourceSummary.stale }} / 未知 {{ runtime.perception.sourceSummary.unknown }}<template v-if="runtime.perception.sourceSummary.paused > 0"> / 隐私暂停 {{ runtime.perception.sourceSummary.paused }}</template></small>
                </div>
                <div v-if="runtime.devices" class="status-card wide">
                  <span class="status-label">设备与递话</span>
                  <b>在线 {{ runtime.devices.cards.filter((c) => c.state === 'online').length }} / 共 {{ runtime.devices.cards.length }} 张卡 · 静默通道{{ runtime.devices.ambientReady ? '可用' : '关闭' }}</b>
                  <small>
                    蓝牙：{{ runtime.devices.bluetooth.fresh ? ([runtime.devices.bluetooth.audioPrivate ? '戴耳机' : '', runtime.devices.bluetooth.carConnected ? '车机' : '', runtime.devices.bluetooth.wearableConnected ? '手环/手表' : ''].filter(Boolean).join('·') || `${runtime.devices.bluetooth.devices.length}台`) : '未知' }}
                    · 健康：{{ runtime.devices.health.configured ? ([runtime.devices.health.lastSleepRange ? `睡眠 ${runtime.devices.health.lastSleepRange}` : '', runtime.devices.health.heartRateBpm ? `${runtime.devices.health.heartRateBpm} bpm` : ''].filter(Boolean).join('·') || runtime.devices.health.source) : '未接入' }}
                  </small>
                  <small>发件箱：待送 {{ runtime.devices.outbox.queued }} · 已发 {{ runtime.devices.outbox.sent }} · 已回执 {{ runtime.devices.outbox.delivered }} · 攒小结 {{ runtime.devices.outbox.deferred }} · 今日非紧急 {{ runtime.devices.outbox.todayNonUrgent }}</small>
                </div>
                <div v-if="runtime.cloudSplit" class="status-card wide">
                  <span class="status-label">云端 / 本机协同</span>
                  <b>{{ runtime.cloudSplit.mode === 'edge_connected' ? '云端常在线已连' : runtime.cloudSplit.mode === 'edge_offline' ? '云端未连（本机独立）' : '纯本机模式' }}</b>
                  <small>
                    <template v-if="runtime.cloudSplit.cloudCapabilities.length">云端能力：{{ runtime.cloudSplit.cloudCapabilities.join(' / ') }}</template>
                    <template v-else>未接云端常在线核心（沿用本机或基础中转）</template>
                    <template v-if="runtime.cloudSplit.cloudRssMb != null"> · 云端内存 {{ runtime.cloudSplit.cloudRssMb }} MB</template>
                  </small>
                  <small>云端待办 {{ runtime.cloudSplit.cloudOpenTodos }} 条 · 离线电脑干活队列 {{ runtime.cloudSplit.pendingWorkJobs }} 件</small>
                </div>
              </div>
            </section>

            <section class="at-card">
              <div class="at-card-head">
                <h3 class="at-card-title"><UiIcon name="shield" :size="15" /> 系统维护与本地快照</h3>
                <div class="wx-head-actions">
                  <button type="button" class="wx-btn sm" :disabled="healthBusy" @click="runSelfHealNow">
                    <UiIcon name="activity" :size="12" /> {{ healthBusy ? "自检中…" : "清理内存" }}
                  </button>
                  <button type="button" class="wx-btn sm primary" :disabled="backupBusy" @click="createBackupNow">
                    <UiIcon name="archive" :size="12" /> {{ backupBusy ? "备份中…" : "一键拍本地快照" }}
                  </button>
                </div>
              </div>
              <p class="at-card-desc">
                定期或升级前可在此做内存清理与本地数据快照（不含 .env 密钥），恢复前自动留存保护快照。
              </p>
              <p v-if="healthSummary" class="hint" style="margin:6px 0">{{ healthSummary }}</p>
              <p v-if="backupNote" class="hint" style="margin:6px 0">{{ backupNote }}</p>
              <div v-if="backupList.length" class="at-list" style="margin-top:8px">
                <div v-for="b in backupList.slice(0, 6)" :key="b.id" class="at-row">
                  <div style="min-width:0;flex:1">
                    <b>{{ b.note }}</b>
                    <small class="hint" style="margin-left:8px">{{ b.files.length }} 份文件 · {{ Math.max(1, Math.round(b.totalBytes / 1024)) }} KB · {{ b.id }}</small>
                  </div>
                  <button type="button" class="wx-btn sm" :disabled="backupBusy" @click="restoreBackupById(b.id)">校验恢复</button>
                </div>
              </div>
              <p v-else class="at-empty" style="padding:10px 0">暂无本地快照，点击右上角「一键拍本地快照」即可创建。</p>
            </section>

            <section v-if="runtime.devices?.cards?.length || runtime.perception?.sources?.length || runtime.scheduler?.tasks?.length" class="at-card">
              <details v-if="runtime?.devices?.cards?.length" class="energy-event-panel" style="margin-top:0;border:none;padding:0;background:transparent">
                <summary style="cursor:pointer;font-weight:600;padding:6px 0;display:flex;align-items:center;gap:6px">
                  <UiIcon name="plug" :size="14" /> 设备与消息队列（{{ runtime.devices.cards.length }} 张设备卡，只读）
                </summary>
                <div class="energy-event-table-wrap">
                  <table class="energy-event-table">
                    <thead><tr><th>设备</th><th>状态</th><th>可达路径</th><th>功耗档</th><th>递话能力</th><th>动作（只读/写入/需确认）</th><th>说明</th></tr></thead>
                    <tbody>
                      <tr v-for="d in runtime.devices.cards" :key="d.id">
                        <td>{{ d.name }}</td>
                        <td>{{ d.state === 'online' ? '在线' : d.state === 'standby' ? '待命' : d.state === 'offline' ? '离线' : '未接入' }}<template v-if="d.via">（{{ d.via }}）</template></td>
                        <td>{{ d.reachability === 'local_pc' ? '本机' : d.reachability === 'lan_or_relay' ? '直连/中转' : d.reachability === 'home_hub' ? '局域网中枢' : '厂家云' }}</td>
                        <td>{{ d.powerTier }} 档</td>
                        <td>{{ d.deliveryChannels.length ? d.deliveryChannels.join(' / ') : '无' }}<template v-if="d.supportsAmbient"> · 支持无感</template></td>
                        <td>读 {{ d.readActions }} / 写 {{ d.writeActions }}<template v-if="d.hardFloorActions > 0">（需确认 {{ d.hardFloorActions }}）</template></td>
                        <td>{{ d.detail }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <div v-if="runtime.devices.outbox.recent.length" class="energy-event-table-wrap" style="margin-top:8px">
                  <table class="energy-event-table">
                    <thead><tr><th>递话标题</th><th>类型</th><th>状态</th><th>目标</th><th>说明</th></tr></thead>
                    <tbody>
                      <tr v-for="o in runtime.devices.outbox.recent" :key="o.id">
                        <td>{{ o.title }}</td>
                        <td>{{ o.kind === 'due_reminder' ? '到点提醒' : o.kind === 'ask_decision' ? '等你定' : o.kind === 'inform' ? '告知' : '闲聊' }}</td>
                        <td>{{ o.status === 'delivered' ? '已回执' : o.status === 'sent' ? '已发' : o.status === 'queued' ? '待送' : o.status === 'deferred_brief' ? '攒小结' : o.status === 'expired' ? '已过期' : o.status }}</td>
                        <td>{{ o.targetDevice ? `${o.targetDevice}${o.targetChannel ? ` (${o.targetChannel})` : ''}` : '—' }}</td>
                        <td>{{ o.reason || '—' }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </details>
              <details v-if="runtime?.perception?.sources?.length" class="energy-event-panel" style="border:none;border-top:1px solid var(--border-subtle);border-radius:0;padding:10px 0 0;background:transparent">
                <summary style="cursor:pointer;font-weight:600;padding:6px 0;display:flex;align-items:center;gap:6px">
                  <UiIcon name="radar" :size="14" /> 感知来源卡总览（{{ runtime.perception.sources.length }} 路，只读）
                </summary>
                <div class="energy-event-table-wrap">
                  <table class="energy-event-table">
                    <thead><tr><th>来源</th><th>设备</th><th>状态</th><th>上云策略</th><th>说明</th></tr></thead>
                    <tbody>
                      <tr v-for="s in runtime.perception.sources" :key="s.id">
                        <td>{{ s.name }}</td>
                        <td>{{ s.device }}</td>
                        <td>{{ s.state === 'fresh' ? '新鲜' : s.state === 'stale' ? '已过期' : s.state === 'paused_privacy' ? '隐私暂停' : '未知' }}</td>
                        <td>{{ s.cloudPolicy === 'local_only' ? '仅本机' : s.cloudPolicy === 'privacy_gated' ? '随隐私开关' : '允许' }}</td>
                        <td>{{ s.detail }}<template v-if="s.ageSec != null">（{{ s.ageSec }}s 前）</template></td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </details>
              <details v-if="runtime?.scheduler?.tasks?.length" class="energy-event-panel" style="border:none;border-top:1px solid var(--border-subtle);border-radius:0;padding:10px 0 0;background:transparent">
                <summary style="cursor:pointer;font-weight:600;padding:6px 0;display:flex;align-items:center;gap:6px">
                  <UiIcon name="clock" :size="14" /> 后台定时任务（{{ runtime.scheduler.taskCount }} 项任务 · 累计 {{ runtime.scheduler.totalRuns }} 次 · 异常 {{ runtime.scheduler.totalErrors }}）<template v-if="runtime.stateStore"> · 状态库 {{ runtime.stateStore.totalKeys }} 键</template>
                </summary>
                <div class="energy-event-table-wrap">
                  <table class="energy-event-table">
                    <thead><tr><th>任务</th><th>间隔</th><th>状态</th><th>次数 / 异常</th><th>上次耗时</th><th>峰值耗时</th><th>下次触发</th></tr></thead>
                    <tbody>
                      <tr v-for="t in runtime.scheduler.tasks" :key="t.id">
                        <td>{{ t.label }} <small class="at-mono" style="opacity:0.65">({{ t.id }})</small></td>
                        <td>{{ fmtDuration(Math.round(t.intervalMs / 1000)) }}</td>
                        <td>{{ t.running ? '运行中' : (t.lastError ? `异常：${t.lastError}` : '就绪') }}</td>
                        <td>{{ t.runs }} / {{ t.errors }}</td>
                        <td>{{ t.lastRunAt ? `${t.lastDurationMs}ms` : '未跑' }}</td>
                        <td>{{ t.lastRunAt ? `${t.maxDurationMs}ms` : '—' }}</td>
                        <td>{{ t.nextRunInSec }}s 后</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </details>
            </section>
            <DbStorageGovernanceCard ref="dbStorageCardRef" :active="props.active && statusSubTab === 'overview'" />
          </template>
        </div>

        <div v-show="statusSubTab === 'logs'" class="at-stack">
          <section class="at-card">
            <div class="at-card-head">
              <h3 class="at-card-title"><UiIcon name="zap" :size="15" /> 精力扣除事件</h3>
              <span class="at-pill">最近 {{ energySpendEvents.length }} 条</span>
            </div>
            <div class="energy-event-table-wrap">
              <p v-if="!backendLogs" class="at-empty">正在读取精力事件…</p>
              <p v-else-if="energySpendEvents.length === 0" class="at-empty">最近后端日志里暂无精力扣除记录。</p>
              <table v-else class="energy-event-table">
                <thead><tr><th>时间</th><th>原因</th><th>消耗（疲劳）</th><th>扣除后精力</th><th>当时状态</th></tr></thead>
                <tbody>
                  <tr v-for="event in energySpendEvents" :key="event.id">
                    <td class="energy-event-time">{{ event.at }}</td>
                    <td>{{ event.reason }}</td>
                    <td class="energy-event-cost">+{{ event.fatigueAdded.toFixed(2) }}</td>
                    <td>{{ Math.round(event.energyAfter * 100) }}%</td>
                    <td>疲劳 {{ Math.round(event.fatigueAfter * 100) }}% · 基线 {{ Math.round(event.baseline * 100) }}%</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section class="at-card">
            <div class="at-card-head">
              <div>
                <h3 class="at-card-title"><UiIcon name="activity" :size="15" /> 动作触发日志</h3>
                <p class="at-card-desc" style="margin:3px 0 0">记录每次回复收尾时大脑判出的情绪、挑选动作及冷却跳过情况，最新在前。</p>
              </div>
              <span class="at-pill">{{ actionLogs.length }} 条</span>
            </div>
            <div class="action-log-list">
              <p v-if="actionLogs.length === 0" class="at-empty">还没有动作判定记录，聊几句或等一次主动开口后这里会出现。</p>
              <div v-for="log in actionLogs" :key="log.id" class="action-log-row" :class="{ sent: log.accepted, muted: log.reason !== 'sent' }">
                <span class="log-time">{{ fmtTime(log.at) }}</span>
                <span class="log-emo">{{ emotionDisplay(log.emotion) }}</span>
                <span class="log-mix" :title="mixLabel(log.mix)">{{ mixLabel(log.mix) }}</span>
                <span class="log-action" :title="log.action || '无动作'">{{ log.action || '—' }}</span>
                <span class="log-result">{{ actionReasonLabel(log) }}</span>
                <span class="log-text" :title="log.text">{{ log.text }}</span>
              </div>
            </div>
          </section>

          <section class="at-card">
            <div class="at-card-head">
              <div>
                <h3 class="at-card-title"><UiIcon name="terminal" :size="15" /> 后端实时日志</h3>
                <span class="hint" style="margin:2px 0 0;display:block" v-if="backendLogs">{{ backendLogs.truncated ? `最近 ${backendLogs.lines.length} / 共 ${backendLogs.totalLines} 行` : `共 ${backendLogs.totalLines} 行` }}</span>
              </div>
              <button class="reflect-btn" @click="refresh"><UiIcon name="refresh" :size="13" /> 刷新</button>
            </div>
            <div class="backend-log-box">
              <p v-if="!backendLogs || backendLogs.lines.length === 0" class="at-empty">暂无后端日志。</p>
              <pre v-else><code>{{ backendLogs.lines.join('\n') }}</code></pre>
            </div>
            <p v-if="backendLogs" class="log-path">{{ backendLogs.file }}</p>
          </section>
        </div>
      </div>
</template>
