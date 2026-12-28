<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import UiIcon from "../components/UiIcon.vue";
import {
  BRAIN_PORT,
  type AutoPrivacyCandidate,
  type AutoPrivacyConfig,
  type AutoPrivacyPlace,
  type AutoPrivacyStateView,
  type ClientToServer,
  type ServerToClient,
  type WorkNotifyConfig,
  type WorkNotifyStateView,
} from "../../shared/protocol";

const props = defineProps<{ connected: boolean; active: boolean }>();
const emit = defineEmits<{ send: [message: ClientToServer] }>();

const ap = ref<AutoPrivacyStateView | null>(null);
const wn = ref<WorkNotifyStateView | null>(null);
const nowMs = ref(Date.now());
let tickTimer: ReturnType<typeof setInterval> | null = null;

const showManualAdd = ref(false);
const draftName = ref("");
const draftLat = ref("");
const draftLon = ref("");
const draftRadius = ref(200);
const draftExitReminder = ref(true);
const draftWeekdayOnly = ref(false);
const draftStart = ref("08:30");
const draftEnd = ref("18:30");
const confirmDelId = ref("");
const formErr = ref("");

const briefingPrefs = ref({
  morningEnabled: true,
  eveningEnabled: true,
  voiceSpeakMorning: false,
  includeNewsDigest: false,
});
const freeBusyUrl = `http://127.0.0.1:${BRAIN_PORT}/api/schedule/freebusy.ics`;
const copiedFreeBusy = ref(false);
const tunnelInfo = ref<{ serverless: boolean; host: string; ips: string[]; state: string; alertCount: number } | null>(null);

async function loadS34Status(): Promise<void> {
  try {
    const [bRes, tRes] = await Promise.all([
      fetch(`http://127.0.0.1:${BRAIN_PORT}/api/briefing/prefs`),
      fetch(`http://127.0.0.1:${BRAIN_PORT}/api/relay/tunnel-status`),
    ]);
    if (bRes.ok) {
      const bj = await bRes.json() as { prefs?: typeof briefingPrefs.value };
      if (bj.prefs) briefingPrefs.value = { ...briefingPrefs.value, ...bj.prefs };
    }
    if (tRes.ok) {
      const tj = await tRes.json() as { serverless?: boolean; status?: { host: string; resolvedIps: string[]; relayState: string; recentAlerts: unknown[] } };
      if (tj.status) {
        tunnelInfo.value = {
          serverless: Boolean(tj.serverless),
          host: tj.status.host || "",
          ips: tj.status.resolvedIps ?? [],
          state: tj.status.relayState || "off",
          alertCount: tj.status.recentAlerts?.length ?? 0,
        };
      }
    }
  } catch {  }
}

async function patchBriefingPref(patch: Partial<typeof briefingPrefs.value>): Promise<void> {
  briefingPrefs.value = { ...briefingPrefs.value, ...patch };
  try {
    await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/briefing/prefs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
  } catch {  }
}

async function copyFreeBusyUrl(): Promise<void> {
  try {
    await navigator.clipboard.writeText(freeBusyUrl);
    copiedFreeBusy.value = true;
    setTimeout(() => { copiedFreeBusy.value = false; }, 1600);
  } catch {  }
}

const newPkg = ref("");
const windowDraft = ref(5);

const KNOWN_WORK_LABELS: Record<string, string> = {
  "com.tencent.wework": "企业微信",
  "com.ss.android.lark": "飞书",
  "com.alibaba.android.rimet": "钉钉",
  "com.microsoft.teams": "Teams",
  "com.tencent.androidqqmail": "QQ 邮箱",
  "com.netease.mail": "网易邮箱大师",
};

function pkgLabel(pkg: string): string {
  const known = KNOWN_WORK_LABELS[pkg.toLowerCase()];
  return known ? `${known}（${pkg}）` : pkg;
}

function send(m: ClientToServer): void {
  if (!props.connected) return;
  emit("send", m);
}

function load(): void {
  send({ type: "get_auto_privacy" });
  send({ type: "get_work_notify" });
}

function handleMessage(m: ServerToClient): void {
  if (m.type === "auto_privacy_state") {
    ap.value = m.payload;
  } else if (m.type === "work_notify_state") {
    wn.value = m.payload;
    windowDraft.value = m.payload.config.windowMin;
  }
}

watch(
  () => [props.active, props.connected],
  ([act, conn]) => {
    if (act && conn) { load(); void loadS34Status(); }
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
    if (act) tickTimer = setInterval(() => { nowMs.value = Date.now(); }, 15_000);
  },
  { immediate: true },
);
onBeforeUnmount(() => { if (tickTimer) clearInterval(tickTimer); });

function saveAutoPrivacy(next: AutoPrivacyConfig): void {
  send({ type: "set_auto_privacy", payload: next });
}

function cloneConfig(): AutoPrivacyConfig {
  const cur = ap.value?.config;
  return {
    places: (cur?.places ?? []).map((p) => ({
      ...p,
      ...(p.wifiHashes ? { wifiHashes: [...p.wifiHashes] } : {}),
      ...(p.schedule ? { schedule: { ...p.schedule, days: [...p.schedule.days] } } : {}),
    })),
    syncPcPrivacyOnZone: !!cur?.syncPcPrivacyOnZone,
    silentBatchWechatOnZone: !!cur?.silentBatchWechatOnZone,
  };
}

function addFromCandidate(c: AutoPrivacyCandidate): void {
  const cfg = cloneConfig();
  const id = `ap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  cfg.places.push({
    id,
    name: c.name || "办公地点",
    enabled: true,
    lat: c.lat,
    lon: c.lon,
    radiusM: 200,
    exitNoteReminder: true,
  });
  saveAutoPrivacy(cfg);
}

function submitManualPlace(): void {
  formErr.value = "";
  const name = draftName.value.trim();
  const lat = Number(draftLat.value);
  const lon = Number(draftLon.value);
  const radiusM = Math.max(50, Math.min(2000, Math.round(Number(draftRadius.value) || 200)));
  if (!name) { formErr.value = "请填写地点名称。"; return; }
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    formErr.value = "经纬度格式不对（纬度 -90~90，经度 -180~180）。";
    return;
  }
  const cfg = cloneConfig();
  const id = `ap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const place: AutoPrivacyPlace = {
    id,
    name,
    enabled: true,
    lat,
    lon,
    radiusM,
    exitNoteReminder: draftExitReminder.value,
    ...(draftWeekdayOnly.value
      ? { schedule: { days: [1, 2, 3, 4, 5], startHHMM: draftStart.value || "08:30", endHHMM: draftEnd.value || "18:30" } }
      : {}),
  };
  cfg.places.push(place);
  saveAutoPrivacy(cfg);
  draftName.value = "";
  draftLat.value = "";
  draftLon.value = "";
  draftRadius.value = 200;
  showManualAdd.value = false;
}

function togglePlaceEnabled(id: string, enabled: boolean): void {
  const cfg = cloneConfig();
  const p = cfg.places.find((x) => x.id === id);
  if (!p) return;
  p.enabled = enabled;
  saveAutoPrivacy(cfg);
}

function updatePlaceRadius(id: string, raw: string): void {
  const r = Math.max(50, Math.min(2000, Math.round(Number(raw) || 200)));
  const cfg = cloneConfig();
  const p = cfg.places.find((x) => x.id === id);
  if (!p || p.radiusM === r) return;
  p.radiusM = r;
  saveAutoPrivacy(cfg);
}

function togglePlaceExitReminder(id: string, on: boolean): void {
  const cfg = cloneConfig();
  const p = cfg.places.find((x) => x.id === id);
  if (!p) return;
  p.exitNoteReminder = on;
  saveAutoPrivacy(cfg);
}

function togglePlaceSchedule(id: string): void {
  const cfg = cloneConfig();
  const p = cfg.places.find((x) => x.id === id);
  if (!p) return;
  if (p.schedule) {
    delete p.schedule;
  } else {
    p.schedule = { days: [1, 2, 3, 4, 5], startHHMM: "08:30", endHHMM: "18:30" };
  }
  saveAutoPrivacy(cfg);
}

function deletePlace(id: string): void {
  if (confirmDelId.value !== id) { confirmDelId.value = id; return; }
  confirmDelId.value = "";
  const cfg = cloneConfig();
  cfg.places = cfg.places.filter((x) => x.id !== id);
  saveAutoPrivacy(cfg);
}

function setSyncPc(on: boolean): void {
  const cfg = cloneConfig();
  cfg.syncPcPrivacyOnZone = on;
  saveAutoPrivacy(cfg);
}

function setSilentBatchWechat(on: boolean): void {
  const cfg = cloneConfig();
  cfg.silentBatchWechatOnZone = on;
  saveAutoPrivacy(cfg);
}

function overrideZoneNow(): void {
  send({ type: "override_zone_privacy" });
}

function saveWorkNotify(patch: Partial<WorkNotifyConfig>): void {
  send({ type: "set_work_notify", payload: patch });
}

function addWorkPackage(): void {
  const pkg = newPkg.value.trim().toLowerCase();
  if (!pkg || !wn.value) return;
  const set = new Set(wn.value.config.packages.map((x) => x.toLowerCase()));
  set.add(pkg);
  newPkg.value = "";
  saveWorkNotify({ packages: Array.from(set) });
}

function removeWorkPackage(pkg: string): void {
  if (!wn.value) return;
  saveWorkNotify({ packages: wn.value.config.packages.filter((x) => x !== pkg) });
}

function saveWindowMin(): void {
  const v = Math.max(1, Math.min(30, Math.round(Number(windowDraft.value) || 5)));
  windowDraft.value = v;
  saveWorkNotify({ windowMin: v });
}

const triggerRemainingMin = computed(() => {
  const until = wn.value?.triggerActiveUntil ?? 0;
  if (!until || until <= nowMs.value) return 0;
  return Math.max(1, Math.ceil((until - nowMs.value) / 60_000));
});

const filteredCandidates = computed(() => {
  const list = ap.value?.candidates ?? [];
  const places = ap.value?.config.places ?? [];
  return list.filter((c) => !places.some((p) => Math.abs(p.lat - c.lat) < 0.002 && Math.abs(p.lon - c.lon) < 0.002));
});

defineExpose({ handleMessage, load });
</script>

<template>
  <div class="at-stack">
    <section class="at-card">
      <div class="at-card-head">
        <div>
          <h3 class="at-card-title"><UiIcon name="lock" :size="15" /> 自动隐私地点</h3>
          <p class="apw-sub">
            进入设定地点后，手机和手表会自动暂停随身听、定位与后台截屏；手动记便签与打字聊天不受影响。
          </p>
        </div>
        <button class="apw-btn" :disabled="!connected" @click="load">
          <UiIcon name="refresh" :size="13" /> 刷新
        </button>
      </div>

      <div v-if="ap?.zoneActive" class="at-notice warn" style="margin-bottom:12px">
        <UiIcon name="lock" :size="15" />
        <div class="apw-active-copy">
          <b>自动隐私中：{{ ap.activePlaceName || "已设定地点" }}</b>
          <span>手机与手表随身听已暂停，离开 5 分钟后自动恢复。</span>
        </div>
        <button class="apw-btn primary sm" :disabled="!connected" @click="overrideZoneNow">本次解除</button>
      </div>

      <div v-if="ap" class="apw-body">
        <div v-if="ap.config.places.length" class="at-list">
          <div v-for="p in ap.config.places" :key="p.id" class="at-row apw-row">
            <label class="apw-chk">
              <input type="checkbox" :checked="p.enabled" @change="togglePlaceEnabled(p.id, ($event.target as HTMLInputElement).checked)" />
              <b>{{ p.name }}</b>
            </label>
            <span class="apw-meta">
              半径
              <input class="apw-num" type="number" min="50" max="2000" step="50" :value="p.radiusM" @change="updatePlaceRadius(p.id, ($event.target as HTMLInputElement).value)" />
              米
            </span>
            <button class="apw-chip" @click="togglePlaceSchedule(p.id)">
              {{ p.schedule ? `工作日 ${p.schedule.startHHMM}–${p.schedule.endHHMM}` : "全天生效" }}
            </button>
            <label class="apw-chk small">
              <input type="checkbox" :checked="!!p.exitNoteReminder" @change="togglePlaceExitReminder(p.id, ($event.target as HTMLInputElement).checked)" />
              <span>离开时提醒记录未完事项</span>
            </label>
            <button class="apw-btn danger sm" @click="deletePlace(p.id)">
              {{ confirmDelId === p.id ? "确认删除" : "删除" }}
            </button>
          </div>
        </div>
        <p v-else class="at-empty">暂无自动隐私地点，可从下方常去停留点一键添加或手动填入坐标。</p>

        <div v-if="filteredCandidates.length" class="apw-cands">
          <p class="apw-label">近 30 天常去停留点候选（点击设为自动隐私地点）：</p>
          <div class="apw-cand-list">
            <button v-for="(c, idx) in filteredCandidates" :key="`${c.lat}:${c.lon}:${idx}`" class="apw-cand-btn" :disabled="!connected" @click="addFromCandidate(c)">
              <span>+ {{ c.name }}</span>
              <small>{{ c.days }} 天 · {{ c.visits }} 次 · 均停 {{ c.avgMin }} 分钟</small>
            </button>
          </div>
        </div>

        <div class="apw-toolbar">
          <button class="apw-btn sm" @click="showManualAdd = !showManualAdd">
            <UiIcon :name="showManualAdd ? 'chevron-down' : 'plus'" :size="13" />
            {{ showManualAdd ? "收起手动添加" : "手动输入坐标添加" }}
          </button>
          <label class="apw-chk small">
            <input type="checkbox" :checked="ap.config.syncPcPrivacyOnZone" @change="setSyncPc(($event.target as HTMLInputElement).checked)" />
            <span>进圈时同步暂停家里电脑监听与微信同步</span>
          </label>
          <label class="apw-chk small">
            <input type="checkbox" :checked="!!ap.config.silentBatchWechatOnZone" @change="setSilentBatchWechat(($event.target as HTMLInputElement).checked)" />
            <span>进入后静默汇总私人微信，离开时统一提醒</span>
          </label>
        </div>

        <div v-if="showManualAdd" class="apw-form">
          <div class="apw-form-row">
            <input v-model="draftName" class="apw-input" maxlength="24" placeholder="地点名称（如 办公园区）" />
            <input v-model="draftLat" class="apw-input short" placeholder="纬度 (如 31.2000)" />
            <input v-model="draftLon" class="apw-input short" placeholder="经度 (如 121.4000)" />
            <label class="apw-meta">
              半径 <input v-model.number="draftRadius" class="apw-num" type="number" min="50" max="2000" step="50" /> 米
            </label>
          </div>
          <div class="apw-form-row">
            <label class="apw-chk small"><input v-model="draftExitReminder" type="checkbox" /> <span>离开时提醒记录未完事项</span></label>
            <label class="apw-chk small"><input v-model="draftWeekdayOnly" type="checkbox" /> <span>仅工作日生效</span></label>
            <template v-if="draftWeekdayOnly">
              <input v-model="draftStart" class="apw-time" type="time" />
              <span class="apw-meta">至</span>
              <input v-model="draftEnd" class="apw-time" type="time" />
            </template>
            <button class="apw-btn primary sm" @click="submitManualPlace">保存地点</button>
          </div>
          <p v-if="formErr" class="apw-err">{{ formErr }}</p>
        </div>
      </div>
    </section>

    <section class="at-card">
      <div class="at-card-head">
        <div>
          <h3 class="at-card-title"><UiIcon name="shield" :size="15" /> 办公 App 通知保护</h3>
          <p class="apw-sub">
            全天独立生效。带正文通知自动标为「仅本机」不上传云端；隐藏正文通知将在随后窗口内自动保护手动截屏（仅走本机看图）。
          </p>
        </div>
        <span v-if="triggerRemainingMin > 0" class="at-pill ok">
          <UiIcon name="shield" :size="12" /> 截屏保护中 · 剩 {{ triggerRemainingMin }} 分
        </span>
      </div>

      <div v-if="wn" class="apw-body">
        <label class="apw-chk">
          <input type="checkbox" :checked="wn.config.enabled" @change="saveWorkNotify({ enabled: ($event.target as HTMLInputElement).checked })" />
          <span>启用办公 App 通知与随后截屏的仅本机保护</span>
        </label>

        <div class="apw-wn-opts" :class="{ dim: !wn.config.enabled }">
          <div class="apw-form-row">
            <span class="apw-meta">隐藏正文通知后的截屏保护窗口：</span>
            <input v-model.number="windowDraft" class="apw-num" type="number" min="1" max="30" step="1" @change="saveWindowMin" />
            <span class="apw-meta">分钟（仅针对截屏，不影响拍照）</span>
          </div>

          <div class="apw-pkg-list">
            <span v-for="pkg in wn.config.packages" :key="pkg" class="apw-pkg-chip">
              <span>{{ pkgLabel(pkg) }}</span>
              <button class="apw-pkg-x" title="移除包名" @click="removeWorkPackage(pkg)">×</button>
            </span>
          </div>

          <div class="apw-form-row">
            <input v-model="newPkg" class="apw-input" placeholder="添加办公 App 包名（如 com.microsoft.teams）" @keyup.enter="addWorkPackage" />
            <button class="apw-btn sm" @click="addWorkPackage"><UiIcon name="plus" :size="13" /> 添加包名</button>
          </div>
        </div>
      </div>
    </section>

    <section class="at-card">
      <div class="at-card-head">
        <div>
          <h3 class="at-card-title"><UiIcon name="sun" :size="15" /> 早间简报 · 忙闲日历 · 连接状态</h3>
          <p class="apw-sub">管理早间简报、对外分享的只读忙闲日历链接，以及外出中转连接状态。</p>
        </div>
      </div>
      <div class="apw-body">
        <div class="apw-form-row">
          <label class="apw-chk small">
            <input type="checkbox" :checked="briefingPrefs.morningEnabled" @change="patchBriefingPref({ morningEnabled: ($event.target as HTMLInputElement).checked })" />
            <span>开启每日早间简报</span>
          </label>
          <label class="apw-chk small">
            <input type="checkbox" :checked="briefingPrefs.voiceSpeakMorning" @change="patchBriefingPref({ voiceSpeakMorning: ($event.target as HTMLInputElement).checked })" />
            <span>早间简报自动语音轻声播报</span>
          </label>
          <label class="apw-chk small">
            <input type="checkbox" :checked="briefingPrefs.includeNewsDigest" @change="patchBriefingPref({ includeNewsDigest: ($event.target as HTMLInputElement).checked })" />
            <span>附带 2 条 AI/科技精简早报（隐私态自动停用）</span>
          </label>
        </div>
        <div class="apw-form-row">
          <span class="apw-meta">只读忙闲日历链接：</span>
          <code style="font-size:0.75rem;padding:2px 7px;border-radius:6px;background:var(--bg-input);color:var(--text-primary)">{{ freeBusyUrl }}</code>
          <button type="button" class="apw-btn sm" @click="copyFreeBusyUrl">{{ copiedFreeBusy ? "已复制" : "复制订阅链接" }}</button>
        </div>
        <div v-if="tunnelInfo" class="apw-meta">
          中转连接：{{ tunnelInfo.serverless ? "未启用公网中转（仅局域网）" : `${tunnelInfo.host || "未配中转"} · 状态 ${tunnelInfo.state}${tunnelInfo.ips.length ? ` · IP ${tunnelInfo.ips[0]}` : ""}` }}
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.apw-sub { margin: 4px 0 0; font-size: 0.78rem; color: var(--text-secondary); line-height: 1.52; max-width: 720px; }
.apw-body { display: flex; flex-direction: column; gap: 12px; }
.apw-active-copy { flex: 1; display: flex; flex-wrap: wrap; gap: 8px; align-items: baseline; }
.apw-active-copy span { color: var(--text-secondary); font-size: 0.78rem; }
.apw-row { flex-wrap: wrap; gap: 10px; }
.apw-row .danger { margin-left: auto; }
.apw-chk { display: inline-flex; align-items: center; gap: 6px; font-size: 0.82rem; color: var(--text-primary); cursor: pointer; }
.apw-chk.small { font-size: 0.77rem; color: var(--text-secondary); }
.apw-meta { font-size: 0.77rem; color: var(--text-muted); display: inline-flex; align-items: center; gap: 5px; }
.apw-num { width: 64px; border: 1px solid var(--border-subtle); border-radius: 8px; background: var(--bg-input); color: var(--text-primary); padding: 4px 7px; font: inherit; font-size: 0.79rem; }
.apw-chip { border: 1px solid var(--accent-border); background: var(--accent-soft); color: var(--accent); border-radius: 999px; padding: 3px 10px; font-size: 0.74rem; cursor: pointer; }
.apw-cands { display: flex; flex-direction: column; gap: 6px; padding-top: 8px; border-top: 1px solid var(--border-subtle); }
.apw-label { margin: 0; font-size: 0.76rem; color: var(--text-secondary); }
.apw-cand-list { display: flex; flex-wrap: wrap; gap: 8px; }
.apw-cand-btn {
  display: inline-flex; flex-direction: column; align-items: flex-start; gap: 2px;
  border: 1px solid var(--border-subtle); background: var(--bg-elevated); color: var(--text-primary);
  border-radius: 10px; padding: 7px 11px; cursor: pointer; font: inherit; font-size: 0.78rem;
}
.apw-cand-btn:hover { background: var(--bg-hover); border-color: var(--accent-border); }
.apw-cand-btn small { font-size: 0.71rem; color: var(--text-muted); }
.apw-toolbar { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; padding-top: 6px; }
.apw-form { display: flex; flex-direction: column; gap: 9px; padding-top: 12px; border-top: 1px dashed var(--border-subtle); }
.apw-form-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.apw-input { border: 1px solid var(--border-subtle); border-radius: 9px; background: var(--bg-input); color: var(--text-primary); padding: 6px 10px; font: inherit; font-size: 0.79rem; min-width: 210px; }
.apw-input.short { min-width: 120px; width: 130px; }
.apw-time { border: 1px solid var(--border-subtle); border-radius: 8px; background: var(--bg-input); color: var(--text-primary); padding: 5px 8px; font: inherit; font-size: 0.78rem; }
.apw-err { margin: 0; font-size: 0.76rem; color: var(--status-err); }
.apw-btn {
  display: inline-flex; align-items: center; gap: 5px;
  border: 1px solid var(--border-subtle); background: var(--bg-elevated); color: var(--text-primary);
  cursor: pointer; font: inherit; padding: 6px 12px; border-radius: 9px; font-size: 0.78rem; font-weight: 550;
}
.apw-btn:hover { background: var(--bg-hover); }
.apw-btn.primary { background: var(--cta-bg); color: var(--cta-ink); border-color: transparent; font-weight: 600; }
.apw-btn.danger { color: var(--status-err); border-color: color-mix(in srgb, var(--status-err) 30%, transparent); }
.apw-btn.sm { padding: 4px 10px; font-size: 0.74rem; }
.apw-wn-opts { display: flex; flex-direction: column; gap: 10px; }
.apw-wn-opts.dim { opacity: 0.55; }
.apw-pkg-list { display: flex; flex-wrap: wrap; gap: 6px; }
.apw-pkg-chip { display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border-radius: 999px; border: 1px solid var(--border-subtle); background: var(--bg-elevated); font-size: 0.75rem; color: var(--text-primary); }
.apw-pkg-x { border: 0; background: transparent; color: var(--text-muted); cursor: pointer; font-size: 0.85rem; line-height: 1; padding: 0 2px; }
.apw-pkg-x:hover { color: var(--status-err); }
</style>
