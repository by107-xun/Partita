<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { ClientToServer, PhoneStatusView, ServerToClient } from "../../shared/protocol";
import { appDate, appMdHm } from "../utils/time";
import UiIcon from "../components/UiIcon.vue";
import ActivityTimelineCard from "./ActivityTimelineCard.vue";

const props = defineProps<{ connected: boolean; active: boolean }>();
const emit = defineEmits<{ send: [message: ClientToServer]; openPhone: [] }>();

const st = ref<PhoneStatusView | null>(null);
const timelineCard = ref<InstanceType<typeof ActivityTimelineCard> | null>(null);
const pairing = ref<{ id: string; name: string; svg: string; pairB64?: string } | null>(null);
const newName = ref("我的手表");
const revoking = ref("");
const clearingVp = ref(false);
const usbBusy = ref(false);
const usbResult = ref<{ ok: boolean; note: string } | null>(null);
const showQr = ref(false);
const copied = ref(false);
const notice = ref("");

const watches = computed(() => st.value?.phones.filter((p) => p.kind === "watch") ?? []);
const anyOnline = computed(() => watches.value.some((w) => w.online));
const adbCommand = computed(() =>
  pairing.value?.pairB64
    ? `adb shell am start -n com.partita.watch/.WatchMainActivity --es pair_b64 ${pairing.value.pairB64}`
    : "",
);

function send(m: ClientToServer): void {
  if (!props.connected) { notice.value = "大脑还没连上，稍等几秒再试。"; return; }
  emit("send", m);
}
function refresh(): void { if (props.connected) emit("send", { type: "get_phone" }); }

function handleMessage(m: ServerToClient): void {
  if (m.type === "activity_timeline" || m.type === "owner_day_state") {
    timelineCard.value?.handleMessage(m);
    return;
  }
  if (m.type === "phone_status") st.value = m.payload;
  if (m.type === "phone_pairing" && m.payload.kind === "watch") {
    pairing.value = { id: m.payload.id, name: m.payload.name, svg: m.payload.svg, pairB64: m.payload.pairB64 };
    usbResult.value = null;
    usbBusy.value = false;
    showQr.value = false;
    copied.value = false;
  }
  if (m.type === "watch_pair_usb_result") {
    usbBusy.value = false;
    usbResult.value = { ok: m.payload.ok, note: m.payload.note };
    if (m.payload.ok) refresh();
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
watch(() => props.active, (on) => {
  if (timer) { clearInterval(timer); timer = null; }
  if (on) { refresh(); timer = setInterval(refresh, 5000); }
  else { pairing.value = null; usbResult.value = null; usbBusy.value = false; showQr.value = false; clearingVp.value = false; }
}, { immediate: true });
watch(() => props.connected, (ok) => { if (ok && props.active) refresh(); });
onBeforeUnmount(() => { if (timer) clearInterval(timer); });

function toggle(on: boolean): void { send({ type: "set_phone", payload: { enabled: on } }); }

function pairNewWatch(): void {
  pairing.value = null;
  usbResult.value = null;
  notice.value = "";
  send({ type: "phone_pair_new", payload: { name: newName.value.trim() || "我的手表", kind: "watch" } });
}

function pushUsb(): void {
  if (!pairing.value) return;
  usbBusy.value = true;
  usbResult.value = null;
  send({ type: "watch_pair_usb", payload: { id: pairing.value.id } });
}

async function copyAdbCmd(): Promise<void> {
  if (!adbCommand.value) return;
  try {
    await navigator.clipboard.writeText(adbCommand.value);
    copied.value = true;
    setTimeout(() => { copied.value = false; }, 2200);
  } catch {
    notice.value = "浏览器未允许自动复制，请手动选中下方命令复制。";
  }
}

function closePairing(): void {
  pairing.value = null;
  usbResult.value = null;
  usbBusy.value = false;
  showQr.value = false;
}

function revoke(id: string): void {
  if (revoking.value !== id) { revoking.value = id; return; }
  revoking.value = "";
  if (pairing.value?.id === id) closePairing();
  send({ type: "phone_revoke", payload: { id } });
}

function clearWatchVoiceprint(): void {
  if (!clearingVp.value) { clearingVp.value = true; return; }
  clearingVp.value = false;
  notice.value = "已清空手表专属声纹，下次在手表「按键说话」说一句 ≥1.2 秒清晰话会自动重新学习。";
  send({ type: "clear_watch_voiceprint" });
}

function ago(ms?: number): string {
  if (!ms) return "暂无";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return "刚刚";
  if (s < 3600) return `${Math.round(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.round(s / 3600)} 小时前`;
  return appMdHm(ms);
}

const RELAY_WORD: Record<string, string> = {
  off: "未开启", "no-config": "未配置", connecting: "连接中", online: "在线",
  "bad-pin": "证书异常", denied: "口令不匹配", offline: "离线重连中",
};
const relayText = computed(() => st.value ? (RELAY_WORD[st.value.relay.state] ?? st.value.relay.state) : "");

const wristText = computed(() => {
  const h = st.value?.health;
  if (h?.charging === true) {
    const p = h.plugged === "usb" ? "USB" : h.plugged === "ac" ? "电源" : h.plugged === "wireless" ? "无线" : "";
    return p ? `充电中 · ${p}` : "充电中";
  }
  if (h?.onWrist === true) return "佩戴中";
  if (h?.onWrist === false) return "已摘表";
  return "未知";
});

const activityText = computed(() => {
  const h = st.value?.health;
  if (h?.activityState === "charging") return "充电暂停采样";
  if (h?.activityState === "off_wrist") return "已摘表";
  const motion = st.value?.steps?.motion;
  const hintMap: Record<string, string> = {
    running: "跑步中",
    cycling_like: "疑似骑行",
    climbing: "爬楼 / 上下坡",
    walking: "走路中",
    active: "活动中",
    light: "轻活动",
    still: h?.stillMin ? `静止 ${h.stillMin} 分钟` : "静止",
  };
  const base = (motion && motion !== "手机没怎么动")
    ? motion
    : (h?.motionHint && hintMap[h.motionHint]) || (
      h?.activityState === "active" ? "活动中"
      : h?.activityState === "light" ? "轻活动"
      : h?.activityState === "still" ? (h.stillMin ? `静止 ${h.stillMin} 分钟` : "静止")
      : "暂无"
    );
  const spm = typeof h?.cadenceSpm === "number" && h.cadenceSpm > 0 ? ` · ${h.cadenceSpm} 步/分` : "";
  return `${base}${spm}`;
});

const lightText = computed(() => {
  const h = st.value?.health;
  if (typeof h?.ambientLux !== "number") return "暂无";
  const envWord = h.lightEnv === "dark"
    ? (h.darkMin && h.darkMin >= 5 ? `暗室约 ${h.darkMin} 分钟` : "暗室")
    : h.lightEnv === "outdoor" ? "室外强光"
    : "室内";
  return `${h.ambientLux} lux · ${envWord}`;
});

defineExpose({ refresh, handleMessage });
</script>

<template>
  <div class="at-page watch-page">
    <header class="at-page-head">
      <div class="at-page-title-group">
        
        <h2 class="at-page-title">
          <span class="at-ic-badge accent"><UiIcon name="watch" :size="16" /></span>
          手表
        </h2>
        <p class="at-page-sub">独立安卓手表直连：穿戴体征、按键对话、静默随身听与远程视觉触发</p>
      </div>
      <div class="at-page-actions">
        <label v-if="st" class="watch-master-toggle" :class="{ dim: st.forced }">
          <input type="checkbox" :checked="st.enabled" :disabled="!!st.forced" @change="toggle(($event.target as HTMLInputElement).checked)" />
          <span>允许手机与手表接入</span>
        </label>
        <span class="at-pill" :class="anyOnline ? 'ok' : st?.enabled ? 'accent' : ''">
          <span class="at-dot"></span>
          {{ anyOnline ? "手表在线" : st?.enabled ? "等待连接" : "已关闭" }}
        </span>
      </div>
    </header>

    <div v-if="!st" class="at-card at-empty">{{ connected ? "正在读取手表状态…" : "大脑未连接" }}</div>

    <template v-else>
      <div v-if="st.privacy" class="at-notice warn">
        <UiIcon name="lock" :size="15" />
        <span>隐私模式已开启：手表体征、录音与推送暂不入库。</span>
      </div>
      <div v-if="notice" class="at-notice">
        <UiIcon name="info" :size="15" />
        <span>{{ notice }}</span>
      </div>

      <div class="at-kpi-strip">
        <div class="at-kpi">
          <span class="at-kpi-label"><UiIcon name="watch" :size="13" /> 佩戴状态</span>
          <strong class="at-kpi-val" :class="{ ok: st.health?.onWrist === true }">{{ wristText }}</strong>
          <span class="at-kpi-sub">{{ ago(st.health?.onWristAt) }}</span>
        </div>
        <div class="at-kpi">
          <span class="at-kpi-label"><UiIcon name="heart" :size="13" /> 光学心率</span>
          <strong class="at-kpi-val">{{ st.health?.heartRateBpm ? `${st.health.heartRateBpm} bpm` : "—" }}</strong>
          <span class="at-kpi-sub">{{ st.health?.baseline?.restingBpm ? `静息基线 ${st.health.baseline.restingBpm}` : ago(st.health?.heartRateAt) }}</span>
        </div>
        <div class="at-kpi">
          <span class="at-kpi-label"><UiIcon name="activity" :size="13" /> 压力 / HRV</span>
          <strong class="at-kpi-val">{{ typeof st.health?.stressScore === "number" ? `${st.health.stressScore} · ${st.health.stressLevel || ""}` : "—" }}</strong>
          <span class="at-kpi-sub">{{ typeof st.health?.hrvRmssdMs === "number" ? `心率变异性 ${st.health.hrvRmssdMs} ms` : "静止 35 秒自动采集" }}</span>
        </div>
        <div class="at-kpi">
          <span class="at-kpi-label"><UiIcon name="battery" :size="13" /> 手表电量</span>
          <strong class="at-kpi-val" :class="{ ok: st.health?.charging }">{{ typeof st.health?.watchBatteryPct === "number" ? `${st.health.watchBatteryPct}%` : "—" }}</strong>
          <span class="at-kpi-sub">{{ st.health?.charging ? "充电中" : ago(st.last.health) }}</span>
        </div>
      </div>

      <div class="at-grid-main-side">
        <div class="at-stack">
          <section class="at-card">
            <div class="at-card-head">
              <h3 class="at-card-title"><UiIcon name="plug" :size="15" /> 已配对的手表</h3>
              <span class="at-pill">{{ watches.length }} 台</span>
            </div>
            <div v-if="watches.length" class="at-list">
              <div v-for="w in watches" :key="w.id" class="at-row at-row-hover">
                <div class="watch-dev-meta">
                  <span class="dot" :class="{ on: w.online }"></span>
                  <b>{{ w.name }}</b>
                  <span class="at-pill" :class="{ ok: w.online }">
                    {{ w.online ? (w.via === "lan" ? "局域网直连" : "云端中转") : "离线" }}
                  </span>
                  <small class="watch-muted">配于 {{ appDate(w.pairedAt) }}</small>
                </div>
                <button class="watch-btn danger sm" @click="revoke(w.id)">
                  {{ revoking === w.id ? "确认作废" : "作废" }}
                </button>
              </div>
            </div>
            <p v-else class="at-empty">尚未配对手表。下方输入名称生成口令后，通过 USB 一键写入。</p>

            <div class="watch-pair-bar">
              <input v-model="newName" type="text" maxlength="20" placeholder="手表名称（如 我的手表）" />
              <button class="watch-btn primary" @click="pairNewWatch">
                <UiIcon name="plus" :size="14" /> 配对新手表
              </button>
            </div>

            <div v-if="pairing" class="watch-pair-drawer">
              <div class="watch-pair-title">
                <b>已生成「{{ pairing.name }}」配对口令</b>
                <small>手表连接 USB 并开启调试即可一键写入（同时插着手机也会自动只写入手表）。</small>
              </div>
              <div class="watch-pair-actions">
                <button class="watch-btn primary" :disabled="usbBusy" @click="pushUsb">
                  <UiIcon name="zap" :size="14" />
                  {{ usbBusy ? "正在写入手表…" : "一键 USB 写入" }}
                </button>
                <button v-if="adbCommand" class="watch-btn" @click="copyAdbCmd">
                  <UiIcon :name="copied ? 'check' : 'copy'" :size="14" />
                  {{ copied ? "已复制命令" : "复制 ADB 命令" }}
                </button>
                <button class="watch-btn" @click="showQr = !showQr">
                  <UiIcon name="qr-code" :size="14" /> {{ showQr ? "收起二维码" : "展开二维码" }}
                </button>
                <button class="watch-btn" @click="closePairing">关闭</button>
              </div>
              <p v-if="usbResult" :class="usbResult.ok ? 'watch-ok' : 'watch-warn'">{{ usbResult.note }}</p>
              <p v-if="!st.enabled" class="watch-warn">提示：请先勾选右上角「允许手机与手表接入」。</p>
              <p v-if="!st.relay.configured" class="watch-warn">未配置云端中转：当前仅支持局域网直连。</p>
              <details v-if="adbCommand" class="watch-cmd-box">
                <summary>查看手动 ADB 写入命令（含私钥，切勿外传）</summary>
                <code>{{ adbCommand }}</code>
              </details>
              <div v-if="showQr" class="watch-qr-wrap">
                <div class="qr" v-html="pairing.svg"></div>
                <p class="watch-muted">关闭本面板后临时配对口令即销毁。</p>
              </div>
            </div>
          </section>

          <section class="at-card">
            <div class="at-card-head">
              <h3 class="at-card-title"><UiIcon name="mic" :size="15" /> 手表专属声纹与能力</h3>
              <span class="at-pill" :class="{ ok: st.watchVoiceprint?.enrolled }">
                {{ st.watchVoiceprint?.enrolled ? "声纹已学习" : "未学习" }}
              </span>
            </div>
            <div class="at-list">
              <div class="at-row">
                <div class="cap-copy">
                  <b>针孔麦声纹（仅本机）</b>
                  <small v-if="st.watchVoiceprint?.enrolled">
                    更新于 {{ ago(st.watchVoiceprint.updatedAt) }}，独立于电脑声纹库
                  </small>
                  <small v-else>在手表「按键说话」说一句 ≥1.2 秒清晰语音即可自动学习</small>
                </div>
                <button class="watch-btn danger sm" :disabled="!st.watchVoiceprint?.enrolled" @click="clearWatchVoiceprint">
                  {{ clearingVp ? "再点确认清空" : "清空重置" }}
                </button>
              </div>
              <div class="at-row">
                <div class="cap-item"><UiIcon name="mic" :size="14" /> <span><b>按键说话</b> · 默认静默文字回表盘，可随时切换外放</span></div>
              </div>
              <div class="at-row">
                <div class="cap-item"><UiIcon name="pin" :size="14" /> <span><b>开始开会</b> · 一键开启随身听并标定会议态，散会本地出纪要</span></div>
              </div>
              <div class="at-row">
                <div class="cap-item"><UiIcon name="headphones" :size="14" /> <span><b>随身听与实时答题</b> · 息屏静默分段转写，不插嘴打断</span></div>
              </div>
              <div class="at-row">
                <div class="cap-item"><UiIcon name="camera" :size="14" /> <span><b>遥控手机看一眼</b> · 远端静默拍并把结论轻震回手腕</span></div>
              </div>
            </div>
            <div class="watch-chan-foot">
              <span>局域网：{{ st.lan.join("、") || "未检测到" }} · 中转：{{ st.relay.configured ? `${st.relay.url} (${relayText})` : "未配置" }}</span>
              <button class="watch-link" @click="emit('openPhone')">前往手机页调整网络通道</button>
            </div>
          </section>
        </div>

        <section class="at-card">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="activity" :size="15" /> 详细体征与环境传感</h3>
            <span class="at-pill">仅本机</span>
          </div>
          <dl class="watch-dl">
            <div class="watch-dl-row"><dt>当前活动</dt><dd>{{ activityText }}</dd></div>
            <div class="watch-dl-row">
              <dt>最近睡眠</dt>
              <dd>{{ st.health?.lastSleepRange ? `${st.health.lastSleepRange} (${Math.round((st.health.lastSleepMin ?? 0) / 6) / 10}h)` : "暂无" }}</dd>
            </div>
            <div class="watch-dl-row">
              <dt>腕部温度</dt>
              <dd>
                {{ typeof st.health?.wristTempC === "number" ? `${st.health.wristTempC.toFixed(1)} °C` : "暂无" }}
                <small v-if="typeof st.health?.wristAmbTempC === 'number'">· 环境 {{ st.health.wristAmbTempC.toFixed(1) }} °C</small>
                <small v-if="st.health?.baseline?.wristTempC">· 基线 {{ st.health.baseline.wristTempC.toFixed(1) }} °C</small>
              </dd>
            </div>
            <div class="watch-dl-row">
              <dt>环境光线</dt>
              <dd>{{ lightText }} <small v-if="st.health?.ambientLuxAt">({{ ago(st.health.ambientLuxAt) }})</small></dd>
            </div>
            <div class="watch-dl-row">
              <dt>气压 / 高度</dt>
              <dd>
                {{ typeof st.health?.pressureHpa === "number" ? `${st.health.pressureHpa.toFixed(1)} hPa` : "暂无" }}
                <small v-if="typeof st.health?.altitudeDeltaM === 'number' && Math.abs(st.health.altitudeDeltaM) >= 1.2">
                  · {{ st.health.altitudeDeltaM > 0 ? `+${st.health.altitudeDeltaM.toFixed(1)}m` : `${st.health.altitudeDeltaM.toFixed(1)}m` }}
                </small>
                <small v-if="typeof st.health?.pressureTrend3hHpa === 'number' && Math.abs(st.health.pressureTrend3hHpa) >= 1.0">
                  · 3h {{ st.health.pressureTrend3hHpa > 0 ? `+${st.health.pressureTrend3hHpa.toFixed(1)}` : st.health.pressureTrend3hHpa.toFixed(1) }} hPa
                </small>
              </dd>
            </div>
            <div class="watch-dl-row"><dt>最近抬腕</dt><dd>{{ ago(st.health?.lastWristTiltAt) }}</dd></div>
            <div class="watch-dl-row">
              <dt>最近同步</dt>
              <dd>{{ ago(st.last.health) }} <small v-if="st.health?.source">· {{ st.health.source }}</small></dd>
            </div>
          </dl>
        </section>
      </div>

      <ActivityTimelineCard
        ref="timelineCard"
        :connected="connected"
        :active="active"
        @send="emit('send', $event)"
      />
    </template>
  </div>
</template>

<style scoped>
.watch-master-toggle {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 0.8rem;
  color: var(--text-secondary);
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  cursor: pointer;
}
.watch-master-toggle.dim { opacity: 0.55; cursor: not-allowed; }

.watch-dev-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 0.84rem;
}
.dot { width: 7px; height: 7px; border-radius: 50%; background: var(--text-muted); flex-shrink: 0; }
.dot.on { background: var(--status-ok); box-shadow: 0 0 6px color-mix(in srgb, var(--status-ok) 60%, transparent); }
.watch-muted { color: var(--text-muted); font-size: 0.75rem; }
.watch-warn { margin: 8px 0 0; color: var(--status-warn); font-size: 0.78rem; line-height: 1.5; }
.watch-ok { margin: 8px 0 0; color: var(--status-ok); font-size: 0.78rem; line-height: 1.5; }

.watch-pair-bar {
  display: flex;
  gap: 8px;
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--border-subtle);
  flex-wrap: wrap;
}
.watch-pair-bar input {
  flex: 1;
  min-width: 180px;
  border: 1px solid var(--border-subtle);
  border-radius: 9px;
  background: var(--bg-input);
  color: var(--text-primary);
  padding: 7px 11px;
  font: inherit;
  font-size: 0.82rem;
}

.watch-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-primary);
  cursor: pointer;
  font: inherit;
  padding: 7px 13px;
  border-radius: 9px;
  font-size: 0.79rem;
  font-weight: 550;
  transition: background 0.15s, border-color 0.15s;
}
.watch-btn:hover:not(:disabled) { background: var(--bg-hover); border-color: var(--border-strong); }
.watch-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.watch-btn.primary { background: var(--cta-bg); color: var(--cta-ink); border-color: transparent; font-weight: 600; }
.watch-btn.danger { color: var(--status-err); border-color: color-mix(in srgb, var(--status-err) 30%, transparent); }
.watch-btn.sm { padding: 4px 10px; font-size: 0.75rem; }

.watch-pair-drawer {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px dashed var(--accent-border);
}
.watch-pair-title { display: flex; flex-direction: column; gap: 3px; margin-bottom: 10px; }
.watch-pair-title b { font-size: 0.86rem; color: var(--text-primary); }
.watch-pair-title small { font-size: 0.76rem; color: var(--text-secondary); line-height: 1.5; }
.watch-pair-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }

.watch-cmd-box { margin-top: 10px; font-size: 0.76rem; color: var(--text-secondary); }
.watch-cmd-box summary { cursor: pointer; user-select: none; }
.watch-cmd-box code {
  display: block;
  margin-top: 6px;
  padding: 9px 11px;
  border-radius: 8px;
  background: var(--bg-input);
  border: 1px solid var(--border-subtle);
  color: var(--accent);
  word-break: break-all;
  font-size: 0.73rem;
}

.watch-qr-wrap { display: flex; gap: 14px; align-items: center; margin-top: 12px; flex-wrap: wrap; }
.qr { width: 164px; height: 164px; background: #fff; padding: 8px; border-radius: 10px; flex: none; }
.qr :deep(svg) { width: 100%; height: 100%; display: block; }

.cap-copy { display: flex; flex-direction: column; gap: 2px; font-size: 0.82rem; }
.cap-copy small { color: var(--text-muted); font-size: 0.75rem; }
.cap-item { display: inline-flex; align-items: center; gap: 8px; font-size: 0.81rem; color: var(--text-secondary); line-height: 1.45; }
.cap-item b { color: var(--text-primary); font-weight: 600; }

.watch-chan-foot {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 0.75rem;
  color: var(--text-muted);
}
.watch-link {
  border: none;
  background: transparent;
  color: var(--accent);
  cursor: pointer;
  font: inherit;
  font-size: 0.76rem;
  text-decoration: underline;
  padding: 0;
}

.watch-dl { margin: 0; display: flex; flex-direction: column; }
.watch-dl-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border-subtle);
  font-size: 0.82rem;
}
.watch-dl-row:first-child { padding-top: 4px; }
.watch-dl-row:last-child { border-bottom: none; padding-bottom: 2px; }
.watch-dl-row dt { color: var(--text-muted); flex-shrink: 0; }
.watch-dl-row dd { margin: 0; text-align: right; color: var(--text-primary); font-variant-numeric: tabular-nums; }
.watch-dl-row dd small { color: var(--text-muted); font-size: 0.74rem; }
</style>
