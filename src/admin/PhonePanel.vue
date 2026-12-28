<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { AVATAR_PORT, type ClientToServer, type PhoneHeardClip, type PhoneHeardNote, type PhoneNoticesView, type PhoneStatusView, type PhoneVoiceCluster, type ServerToClient, type VoiceprintBookView } from "../../shared/protocol";
import { appDate, appHm, appMdHm } from "../utils/time";
import UiIcon from "../components/UiIcon.vue";
import ActivityTimelineCard from "./ActivityTimelineCard.vue";
import PhoneNotesCard from "./PhoneNotesCard.vue";
import AutoPrivacyWorkCard from "./AutoPrivacyWorkCard.vue";
import SemanticPlacesCard from "./SemanticPlacesCard.vue";
import MatterCardsPanel from "./MatterCardsPanel.vue";
import ParcelButlerCard from "./ParcelButlerCard.vue";

const props = defineProps<{ connected: boolean; active: boolean }>();
const emit = defineEmits<{ send: [message: ClientToServer]; openWatch: [] }>();

const st = ref<PhoneStatusView | null>(null);
const phoneTab = ref<"link" | "hear" | "life" | "advanced">("link");
const parcelBlock = ref<HTMLElement | null>(null);
const placesBlock = ref<HTMLElement | null>(null);
const mattersBlock = ref<HTMLElement | null>(null);
const timelineCard = ref<InstanceType<typeof ActivityTimelineCard> | null>(null);
const notesCard = ref<InstanceType<typeof PhoneNotesCard> | null>(null);
const autoPrivacyCard = ref<InstanceType<typeof AutoPrivacyWorkCard> | null>(null);
const pairing = ref<{ id: string; name: string; svg: string } | null>(null);
const newName = ref("我的手机");
const phonesOnly = computed(() => st.value?.phones.filter((p) => p.kind !== "watch") ?? []);
const watchCount = computed(() => st.value?.phones.filter((p) => p.kind === "watch").length ?? 0);
const revoking = ref("");
const relayUrl = ref("");
const relayPin = ref("");
const relayToken = ref("");
const relayEditing = ref(false);
const notice = ref("");
const deployMode = ref<{
  topology: "local_only" | "with_server";
  forced: "local_only" | "with_server" | null;
  label: string;
  summary: string;
  serverlessTip: string;
} | null>(null);
const deployBusy = ref(false);

async function loadDeployMode(): Promise<void> {
  try {
    const r = await fetch(`http://127.0.0.1:${AVATAR_PORT}/__deployment_mode`, { cache: "no-store" });
    const j = await r.json();
    if (j?.ok) deployMode.value = j;
  } catch {  }
}

async function switchDeployMode(topology: "local_only" | "with_server"): Promise<void> {
  if (deployBusy.value || deployMode.value?.forced) return;
  deployBusy.value = true;
  try {
    const r = await fetch(`http://127.0.0.1:${AVATAR_PORT}/__deployment_mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topology }),
    });
    const j = await r.json();
    if (j?.ok) {
      deployMode.value = j;
      notice.value = topology === "local_only"
        ? "已切换为「无服务器 · 纯本机与局域网」模式：家里 Wi-Fi 自动直连，已静默暂停公网中转。"
        : "已切换为「有服务器 · 公网中转」模式：配置服务器信息后即可外出 4G/5G 直连。";
      refresh();
    }
  } finally {
    deployBusy.value = false;
  }
}
const heardDay = ref(0);
const heard = ref<{ clips: PhoneHeardClip[]; notes: PhoneHeardNote[] } | null>(null);
const heardLoading = ref(false);
const openClips = ref<Set<string>>(new Set());
const deleting = ref("");
const voiceTab = ref<"phone" | "screenrec" | "manage">("phone");
const voiceDay = ref(0);
const skippedVoiceKeys = ref<Record<string, boolean>>({});
function skipVoiceCluster(key: string): void {
  skippedVoiceKeys.value = { ...skippedVoiceKeys.value, [key]: true };
}
function resetSkippedVoices(): void {
  skippedVoiceKeys.value = {};
}
const voices = ref<{ clusters: PhoneVoiceCluster[]; more: number; people: { id: number; label: string }[]; note: string } | null>(null);
const voicesLoading = ref(false);
const srVoiceDay = ref(0);
const srVoices = ref<{ clusters: PhoneVoiceCluster[]; more: number; people: { id: number; label: string }[]; note: string } | null>(null);
const srVoicesLoading = ref(false);
const vpBook = ref<VoiceprintBookView | null>(null);
const vpBookLoading = ref(false);
const vpBookRefreshing = ref(false);
const deletingVp = ref("");
const voicePick = ref<Record<string, string>>({});
const voiceNewName = ref<Record<string, string>>({});
let player: HTMLAudioElement | null = null;
const playing = ref("");

function send(m: ClientToServer): void {
  if (!props.connected) { notice.value = "大脑还没连上，稍等几秒再试。"; return; }
  emit("send", m);
}
function refresh(): void {
  if (props.connected) emit("send", { type: "get_phone" });
  void loadDeployMode();
}

function handleMessage(m: ServerToClient): void {
  if (m.type === "phone_notes") {
    notesCard.value?.handleMessage(m);
    return;
  }
  if (m.type === "auto_privacy_state" || m.type === "work_notify_state") {
    autoPrivacyCard.value?.handleMessage(m);
    return;
  }
  if (m.type === "activity_timeline" || m.type === "owner_day_state") {
    timelineCard.value?.handleMessage(m);
    return;
  }
  if (m.type === "phone_status") {
    st.value = m.payload;
    if (!relayEditing.value) { relayUrl.value = m.payload.relay.url; relayPin.value = ""; }
  }
  if (m.type === "phone_pairing" && m.payload.kind !== "watch") pairing.value = m.payload;
  if (m.type === "phone_notices") notices.value = m.payload;
  if (m.type === "phone_heard" && m.payload.day === heardDay.value) {
    heard.value = { clips: m.payload.clips, notes: m.payload.notes };
    heardLoading.value = false;
  }
  if (m.type === "phone_voices" && m.payload.day === voiceDay.value) {
    voices.value = { clusters: m.payload.clusters, more: m.payload.more, people: m.payload.people, note: m.payload.note ?? "" };
    voicesLoading.value = false;
    const pick: Record<string, string> = { ...voicePick.value };
    for (const c of m.payload.clusters) {
      const g = c.guess[0];
      pick[c.key] = voicePick.value[c.key] ?? (g ? (g.owner ? "me" : String(g.personId)) : "");
    }
    voicePick.value = pick;
  }
  if (m.type === "screenrec_voices" && m.payload.day === srVoiceDay.value) {
    srVoices.value = { clusters: m.payload.clusters, more: m.payload.more, people: m.payload.people, note: m.payload.note ?? "" };
    srVoicesLoading.value = false;
    const pick: Record<string, string> = { ...voicePick.value };
    for (const c of m.payload.clusters) {
      const g = c.guess[0];
      pick[c.key] = voicePick.value[c.key] ?? (g ? (g.owner ? "me" : String(g.personId)) : "");
    }
    voicePick.value = pick;
  }
  if (m.type === "voiceprint_book") {
    vpBook.value = m.payload;
    vpBookLoading.value = false;
    if (m.payload.note && !m.payload.note.includes("正在全量扫描")) vpBookRefreshing.value = false;
  }
}

function loadVoices(day = voiceDay.value): void {
  voiceTab.value = "phone";
  voiceDay.value = day;
  voicesLoading.value = true;
  send({ type: "get_phone_voices", payload: { day } });
}
const voicesBlock = ref<HTMLElement | null>(null);
function goVoices(): void {
  phoneTab.value = "hear";
  loadVoices(0);
  requestAnimationFrame(() => {
    voicesBlock.value?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}
function loadScreenrecVoices(day = srVoiceDay.value): void {
  voiceTab.value = "screenrec";
  srVoiceDay.value = day;
  srVoicesLoading.value = true;
  send({ type: "get_screenrec_voices", payload: { day } });
}
function loadVoiceprintBook(): void {
  voiceTab.value = "manage";
  vpBookLoading.value = true;
  send({ type: "get_voiceprint_book" });
}
function deleteVpItem(key: string, kind: "phone" | "nearfield" | "wechat" | "live" | "noise", id: number, personId?: number): void {
  if (deletingVp.value !== key) { deletingVp.value = key; return; }
  deletingVp.value = "";
  vpBookLoading.value = true;
  send({ type: "delete_voiceprint_item", payload: { kind, id, ...(personId ? { personId } : {}) } });
}
function refreshVoiceBook(): void {
  vpBookRefreshing.value = true;
  send({ type: "refresh_voice_book" });
}
function playSample(s: PhoneVoiceCluster["samples"][number], audioKind: "phone" | "screenrec" = "phone"): void {
  const id = `${audioKind}:${s.clip}:${s.from}`;
  if (player) { player.pause(); player = null; }
  if (playing.value === id) { playing.value = ""; return; }
  const route = audioKind === "screenrec" ? "/__screenrec_audio" : "/__phone_audio";
  const a = new Audio(`http://localhost:${AVATAR_PORT}${route}?id=${s.clip}#t=${s.from.toFixed(2)},${s.to.toFixed(2)}`);
  player = a;
  playing.value = id;
  const stop = () => { if (player === a) { playing.value = ""; player = null; } };
  a.addEventListener("pause", stop);
  a.addEventListener("ended", stop);
  a.addEventListener("error", () => { stop(); notice.value = "这一句的录音放不出来（录音可能已经过期删掉了）。"; });
  void a.play().catch(stop);
}
function bindVoice(c: PhoneVoiceCluster, mode: "phone" | "screenrec" = "phone"): void {
  const v = voicePick.value[c.key] ?? "";
  if (!v) { notice.value = "先选这是谁。"; return; }
  const name = (voiceNewName.value[c.key] ?? "").trim();
  if (v === "new" && !name) { notice.value = "新的人要写个名字。"; return; }
  const who = v === "me" ? { owner: true } : v === "noise" ? { noise: true } : v === "new" ? { newName: name } : { personId: Number(v) };
  if (mode === "screenrec") {
    srVoicesLoading.value = true;
    send({ type: "bind_screenrec_voice", payload: { day: srVoiceDay.value, key: c.key, ...who } });
  } else {
    voicesLoading.value = true;
    send({ type: "bind_phone_voice", payload: { day: voiceDay.value, key: c.key, ...who } });
  }
}
const shortDate = (iso: string): string => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? appMdHm(t) : iso;
};

function closeHeard(): void {
  heard.value = null;
  heardLoading.value = false;
  openClips.value = new Set();
  deleting.value = "";
}
function loadHeard(day = heardDay.value): void {
  if ((heard.value || heardLoading.value) && heardDay.value === day) {
    closeHeard();
    return;
  }
  heardDay.value = day;
  heardLoading.value = true;
  send({ type: "get_phone_heard", payload: { day } });
}
function toggleClip(id: string): void {
  const s = new Set(openClips.value);
  if (s.has(id)) s.delete(id); else s.add(id);
  openClips.value = s;
}
function forget(key: string, what: { clipId?: string; group?: string }): void {
  if (deleting.value !== key) { deleting.value = key; return; }
  deleting.value = "";
  send({ type: "delete_phone_heard", payload: { day: heardDay.value, ...what } });
}
const hm = (ms: number): string => appHm(ms);
const STATE_WORD: Record<string, string> = { queued: "排队转写", transcribing: "在转写", done: "", error: "没转成" };

let timer: ReturnType<typeof setInterval> | null = null;
watch(() => props.active, (on) => {
  if (timer) { clearInterval(timer); timer = null; }
  if (on) { refresh(); timer = setInterval(refresh, 5000); }
  else { pairing.value = null; heard.value = null; voices.value = null; srVoices.value = null; vpBook.value = null; if (player) { player.pause(); player = null; } }
}, { immediate: true });
onBeforeUnmount(() => { if (timer) clearInterval(timer); });

const notices = ref<PhoneNoticesView | null>(null);
const noticesOpen = ref(false);
function openNotices(): void {
  noticesOpen.value = !noticesOpen.value;
  if (noticesOpen.value) send({ type: "get_phone_notices" });
}
function setNoticeApp(pkg: string, read: boolean): void { send({ type: "set_phone_notice_app", payload: { pkg, read } }); }

function toggle(on: boolean): void { send({ type: "set_phone", payload: { enabled: on } }); }
function setBanter(patch: { mode?: "off" | "quiet" | "normal" | "chatty"; whisper?: boolean; respectFocus?: boolean }): void {
  send({ type: "set_phone", payload: { banter: patch } });
}
function setImageCloud(on: boolean): void { send({ type: "set_phone", payload: { imageCloud: on } }); }
const restDraft = ref(20);
watch(() => st.value?.imageRestSec, (v) => { if (typeof v === "number") restDraft.value = v; }, { immediate: true });
function saveRest(): void {
  const v = Math.min(300, Math.max(0, Math.round(Number(restDraft.value) || 0)));
  restDraft.value = v;
  send({ type: "set_phone", payload: { imageRestSec: v } });
}
function pairNew(): void { pairing.value = null; send({ type: "phone_pair_new", payload: { name: newName.value.trim() || "手机", kind: "phone" } }); }
function revoke(id: string): void {
  if (revoking.value !== id) { revoking.value = id; return; }
  revoking.value = "";
  send({ type: "phone_revoke", payload: { id } });
}
function saveRelay(): void {
  send({ type: "set_phone", payload: { relay: { url: relayUrl.value, pin: relayPin.value, token: relayToken.value } } });
  relayToken.value = "";
  relayEditing.value = false;
}

const RELAY_WORD: Record<string, string> = {
  off: "未开启", "no-config": "还没设服务器", connecting: "连接中…", online: "已连接",
  "bad-pin": "证书不匹配，已暂停连接", denied: "大脑口令不对", offline: "断了，等会儿自己重连",
};
const relayText = computed(() => st.value ? (RELAY_WORD[st.value.relay.state] ?? st.value.relay.state) : "");

function ago(ms: number): string {
  if (!ms) return "还没有";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return "刚刚";
  if (s < 3600) return `${Math.round(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.round(s / 3600)} 小时前`;
  return appMdHm(ms);
}

const pendingAnchor = ref<string | null>(null);

function scrollAnchorEl(anchor: string | null): boolean {
  if (!anchor) return true;
  const targetEl =
    anchor === "voices" ? voicesBlock.value
    : anchor === "parcel" ? parcelBlock.value
    : anchor === "places" ? placesBlock.value
    : anchor === "matters" ? mattersBlock.value
    : null;
  if (targetEl) {
    targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
    return true;
  }
  return false;
}

watch(st, (val) => {
  if (val && pendingAnchor.value) {
    const a = pendingAnchor.value;
    void nextTick(() => {
      if (scrollAnchorEl(a)) pendingAnchor.value = null;
    });
  }
});

function jumpTo(sub?: string, anchor?: string): void {
  if (sub === "link" || sub === "hear" || sub === "life" || sub === "advanced") {
    phoneTab.value = sub;
  } else if (sub === "voices") {
    phoneTab.value = "hear";
  }
  const resolvedAnchor = anchor || (sub === "voices" ? "voices" : "");
  if (phoneTab.value === "hear" && resolvedAnchor === "voices") {
    voiceTab.value = "phone";
    if (!voices.value && !voicesLoading.value && props.connected) {
      loadVoices(0);
    }
  }
  pendingAnchor.value = resolvedAnchor || null;
  void nextTick(() => {
    if (scrollAnchorEl(pendingAnchor.value)) pendingAnchor.value = null;
  });
}

defineExpose({ refresh, handleMessage, jumpTo });
</script>

<template>
  <div class="at-page phone-page">

    <header class="at-page-head">
      <div class="at-page-title-group">
        
        <h2 class="at-page-title">
          <span class="at-ic-badge accent"><UiIcon name="smartphone" :size="16" /></span>
          手机
        </h2>
        <p class="at-page-sub">手机截图、随身听、定位与使用状态实时同步至本机大脑</p>
      </div>
      <div class="at-page-actions">
        <label v-if="st" class="phone-master-toggle" :class="{ dim: st.forced }">
          <input type="checkbox" :checked="st.enabled" :disabled="!!st.forced" @change="toggle(($event.target as HTMLInputElement).checked)" />
          <span>接收手机数据</span>
        </label>
        <span class="at-pill" :class="{ ok: st?.enabled }">
          <span class="at-dot"></span>
          {{ st?.enabled ? "已开启" : "已关闭" }}
        </span>
      </div>
    </header>

    <div v-if="!st" class="at-card at-empty">{{ connected ? "正在读取手机状态…" : "大脑未连接" }}</div>

    <template v-else>
      <div v-if="st.privacy" class="at-notice warn">
        <UiIcon name="lock" :size="15" />
        <span>隐私模式开启中：手机端暂不接收新数据。</span>
      </div>
      <div v-if="st.unlabeledStrangers && st.unlabeledStrangers.count > 0" class="at-notice">
        <UiIcon name="headphones" :size="15" />
        <span style="flex:1">
          今天随身听新识别到 <b>{{ st.unlabeledStrangers.count }}</b> 位常说话的陌生人（共 {{ st.unlabeledStrangers.totalUtts }} 句），录音保留 3 天内可点名建档。
        </span>
        <button class="phone-btn primary sm" @click="goVoices">去听今天</button>
      </div>
      <div v-if="notice" class="at-notice">
        <UiIcon name="info" :size="15" />
        <span>{{ notice }}</span>
      </div>

      <nav class="at-seg" role="tablist">
        <button class="at-seg-btn" :class="{ on: phoneTab === 'link' }" @click="phoneTab = 'link'">
          <UiIcon name="wifi" :size="14" /> 连接与信号
        </button>
        <button class="at-seg-btn" :class="{ on: phoneTab === 'hear' }" @click="phoneTab = 'hear'">
          <UiIcon name="headphones" :size="14" /> 随身听与声纹
          <span v-if="st.unlabeledStrangers && st.unlabeledStrangers.count > 0" class="at-seg-count">{{ st.unlabeledStrangers.count }}</span>
        </button>
        <button class="at-seg-btn" :class="{ on: phoneTab === 'life' }" @click="phoneTab = 'life'">
          <UiIcon name="map-pin" :size="14" /> 便签·地点·轨迹
        </button>
        <button class="at-seg-btn" :class="{ on: phoneTab === 'advanced' }" @click="phoneTab = 'advanced'">
          <UiIcon name="shield" :size="14" /> 看图·隐私·网络
        </button>
      </nav>

      <div v-show="phoneTab === 'link'" class="at-grid-main-side">
        <div class="at-stack">
          <section class="at-card">
            <div class="at-card-head">
              <h3 class="at-card-title"><UiIcon name="smartphone" :size="15" /> 已配对手机</h3>
              <span class="at-pill">{{ phonesOnly.length }} 台</span>
            </div>
            <div v-if="phonesOnly.length" class="at-list">
              <div v-for="p in phonesOnly" :key="p.id" class="at-row at-row-hover">
                <div class="phone-dev-meta">
                  <span class="dot" :class="{ on: p.online }"></span>
                  <b>{{ p.name }}</b>
                  <span class="at-pill" :class="{ ok: p.online }">
                    {{ p.online ? (p.via === "lan" ? "局域网直连" : "云端中转") : "离线" }}
                  </span>
                  <small class="phone-muted">配于 {{ appDate(p.pairedAt) }}</small>
                </div>
                <button class="phone-btn danger sm" @click="revoke(p.id)">
                  {{ revoking === p.id ? "确认作废" : "作废" }}
                </button>
              </div>
            </div>
            <p v-else class="at-empty">暂无已配对手机，可在下方生成二维码配对。</p>

            <div class="phone-pair-bar">
              <input v-model="newName" type="text" maxlength="20" placeholder="手机名称" />
              <button class="phone-btn primary" @click="pairNew">
                <UiIcon name="qr-code" :size="14" /> 配对新手机
              </button>
            </div>
            <p class="phone-foot-note">
              {{ watchCount ? `另有 ${watchCount} 台已配对手表。` : "" }}手表配对与穿戴体征位于
              <button class="phone-inline-link" @click="emit('openWatch')">手表页</button>。
            </p>

            <div v-if="pairing" class="phone-qr-drawer">
              <div class="qr" v-html="pairing.svg"></div>
              <div class="phone-qr-copy">
                <b>使用手机端 App 扫描配对</b>
                <p>扫完请立即关闭，此二维码包含该设备的访问密钥，切勿外传。</p>
                <p v-if="!st.relay.configured" class="phone-warn">未配置云端中转：当前仅支持家里 Wi-Fi 直连。</p>
                <p v-if="!st.lan.length" class="phone-warn">未检测到局域网地址：只能经服务器中转。</p>
                <button class="phone-btn sm" @click="pairing = null">扫好了，关闭</button>
              </div>
            </div>
          </section>

          <section class="at-card">
            <div class="at-card-head">
              <div>
                <h3 class="at-card-title"><UiIcon name="bell" :size="15" /> 手机通知归档</h3>
                <p class="phone-sub-desc">仅存进见闻供询问时查阅，不主动打扰；微信与银行支付类默认跳过。</p>
              </div>
              <button class="phone-btn sm" @click="openNotices">{{ noticesOpen ? "收起" : "查看详情" }}</button>
            </div>
            <template v-if="noticesOpen && notices">
              <p v-if="!notices.apps.length" class="at-empty">暂未收到通知，请先在手机 App 开启「通知递给桌宠」。</p>
              <div v-else class="at-list">
                <div v-for="a in notices.apps" :key="a.pkg" class="at-row">
                  <span class="phone-app-label">
                    <b>{{ a.app }}</b>
                    <small>（{{ a.n }} 条）</small>
                    <small v-if="a.skipped && a.why">{{ a.why }}</small>
                  </span>
                  <button class="phone-btn sm" @click="setNoticeApp(a.pkg, a.skipped)">{{ a.skipped ? "恢复读取" : "设为跳过" }}</button>
                </div>
              </div>
              <div v-if="notices.recent.length" class="phone-recent-list">
                <div v-for="(r, i) in notices.recent" :key="i" class="phone-recent-item">
                  <small>{{ ago(r.at) }}</small>
                  <span>{{ r.line }}</span>
                </div>
              </div>
            </template>
          </section>
        </div>

        <!-- 右栏：实时信号遥测 -->
        <section class="at-card">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="activity" :size="15" /> 最近同步信号</h3>
          </div>
          <dl class="phone-dl">
            <div class="phone-dl-row"><dt>截图</dt><dd>{{ ago(st.last.shot) }}</dd></div>
            <div class="phone-dl-row"><dt>通知</dt><dd>{{ ago(st.last.notification) }}</dd></div>
            <div class="phone-dl-row">
              <dt>计步</dt>
              <dd>{{ ago(st.last.steps) }} <small v-if="st.steps.at">· {{ st.steps.today }} 步{{ st.steps.motion ? ` (${st.steps.motion})` : "" }}</small></dd>
            </div>
            <div class="phone-dl-row"><dt>拍照</dt><dd>{{ ago(st.last.photo) }}</dd></div>
            <div class="phone-dl-row"><dt>文件</dt><dd>{{ ago(st.last.file) }}</dd></div>
            <div class="phone-dl-row">
              <dt>随身听</dt>
              <dd>{{ ago(st.last.audio) }} <small v-if="st.mic.clips">· 本次 {{ st.mic.clips }} 段</small></dd>
            </div>
            <div class="phone-dl-row">
              <dt>定位</dt>
              <dd>{{ ago(st.last.where) }} <small v-if="st.where">· {{ st.where.place || "已定位" }}{{ st.where.accuracyM ? ` (±${Math.round(st.where.accuracyM)}m)` : "" }}</small></dd>
            </div>
            <div class="phone-dl-row">
              <dt>使用状态</dt>
              <dd>{{ ago(st.last.usage) }} <small v-if="st.usage.at">· {{ st.usage.screenOn ? (st.usage.app || "亮屏") : "息屏" }}</small></dd>
            </div>
            <div class="phone-dl-row">
              <dt>蓝牙外设</dt>
              <dd>{{ ago(st.last.bluetooth ?? 0) }} <small v-if="st.bluetooth?.fresh">· {{ [st.bluetooth.audioPrivate ? "耳机" : "", st.bluetooth.carConnected ? "车机" : "", st.bluetooth.wearableConnected ? "穿戴" : ""].filter(Boolean).join(" / ") || `${st.bluetooth.devices.length} 台` }}</small></dd>
            </div>
            <div class="phone-dl-row">
              <dt>健康数据</dt>
              <dd>{{ ago(st.last.health ?? 0) }} <small v-if="st.health?.configured">· {{ [st.health.lastSleepRange ? `睡眠 ${st.health.lastSleepRange}` : "", st.health.heartRateBpm ? `${st.health.heartRateBpm} bpm` : ""].filter(Boolean).join(" / ") || st.health.source }}</small></dd>
            </div>
          </dl>
        </section>
      </div>

      <!-- Tab 2：随身听与声纹 -->
      <div v-show="phoneTab === 'hear'" class="at-stack">
        <section v-if="st.banter" class="at-card">
          <div class="at-card-head">
            <div>
              <h3 class="at-card-title"><UiIcon name="message-circle" :size="15" /> 随身吐槽</h3>
              <p class="phone-sub-desc">
                旁听日常闲聊时偶尔补一句短吐槽（上课/开会/打游戏/隐私模式自动静默）。今日 {{ st.banter.todayCount }}/{{ st.banter.todayLimit }} 条
                <template v-if="st.banter.focusQuietNow"> · <b>专注暂静</b></template>
              </p>
            </div>
          </div>
          <p v-if="st.banter.envDisabled" class="phone-warn">当前已在配置文件中关闭随身吐槽。</p>
          <div class="phone-pair">
            <button
              v-for="opt in ([
                { v: 'off', label: '关闭' },
                { v: 'quiet', label: '少说 · 15分/次' },
                { v: 'normal', label: '适中 · 8分/次' },
                { v: 'chatty', label: '活跃 · 3分/次' },
              ] as const)"
              :key="opt.v"
              class="phone-btn sm"
              :class="{ primary: st.banter.mode === opt.v }"
              :disabled="st.banter.envDisabled"
              @click="setBanter({ mode: opt.v })"
            >{{ opt.label }}</button>
          </div>
          <div v-if="st.banter.mode !== 'off'" class="banter-opts">
            <label class="phone-chk">
              <input type="checkbox" :checked="st.banter.whisper" @change="setBanter({ whisper: ($event.target as HTMLInputElement).checked })" />
              <span>戴蓝牙耳机时轻声耳语</span>
              <small>（关闭后仅发静默卡片与桌面气泡）</small>
            </label>
            <label class="phone-chk">
              <input type="checkbox" :checked="st.banter.respectFocus" @change="setBanter({ respectFocus: ($event.target as HTMLInputElement).checked })" />
              <span>专注干活或看视频时暂停打岔</span>
            </label>
          </div>
        </section>

        <section class="at-card">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="mic" :size="15" /> 随身听记录</h3>
            <div class="heard-ctrl-bar">
              <div class="at-seg">
                <button
                  v-for="(label, d) in ['今天', '昨天', '前天']"
                  :key="d"
                  class="at-seg-btn"
                  :class="{ on: (heard || heardLoading) && heardDay === d }"
                  :title="(heard || heardLoading) && heardDay === d ? '再次点击收起' : `查看${label}随身听记录`"
                  @click="loadHeard(d)"
                >
                  {{ label }}
                </button>
              </div>
              <button v-if="heard || heardLoading" class="phone-btn ghost sm" type="button" @click="closeHeard">
                <UiIcon name="x" :size="12" /> 收起
              </button>
            </div>
          </div>
          <p v-if="heardLoading" class="at-empty">读取中…</p>
          <template v-else-if="heard">
            <p v-if="!heard.clips.length && !heard.notes.length" class="at-empty">当天没有录到有效对话片段。</p>
            <template v-if="heard.notes.length">
              <div class="phone-sec-lbl">提炼要点</div>
              <div class="at-list">
                <div v-for="n in heard.notes" :key="n.group" class="at-row heard-row">
                  <div class="heard-main">
                    <div class="heard-head">
                      <b class="at-mono">{{ hm(n.fromMs) }}{{ n.toMs - n.fromMs > 90_000 ? `–${hm(n.toMs)}` : "" }}</b>
                      <span>{{ n.doing }}</span>
                    </div>
                    <ul class="heard-pts"><li v-for="(p, i) in n.points" :key="i">{{ p }}</li></ul>
                  </div>
                  <button class="phone-btn danger sm" @click="forget(`n:${n.group}`, { group: n.group })">
                    {{ deleting === `n:${n.group}` ? "确认删除" : "删除" }}
                  </button>
                </div>
              </div>
            </template>
            <template v-if="heard.clips.length">
              <div class="phone-sec-lbl">原始转写片段（{{ heard.clips.length }} 段）</div>
              <div class="at-list">
                <div v-for="c in heard.clips" :key="c.id" class="at-row heard-row">
                  <div class="heard-main">
                    <div class="heard-head">
                      <button class="heard-open" @click="toggleClip(c.id)">
                        <UiIcon :name="openClips.has(c.id) ? 'chevron-down' : 'chevron-right'" :size="13" />
                        <span class="at-mono">{{ hm(c.at) }}</span>
                      </button>
                      <span>{{ c.state === "done" ? (c.lines.length ? `${c.lines.length} 句` : "无有效语音") : STATE_WORD[c.state] }}{{ c.error ? `：${c.error}` : "" }}</span>
                      <small v-if="c.durSec" class="phone-muted">{{ Math.round(c.durSec) }}s</small>
                    </div>
                    <div v-if="openClips.has(c.id)" class="heard-lines">
                      <p v-for="(l, i) in c.lines" :key="i"><small>{{ hm(l.at) }}</small><b v-if="l.mine">你</b>{{ l.text }}</p>
                      <p v-if="!c.lines.length" class="phone-muted">（本段未听出话语）</p>
                    </div>
                  </div>
                  <button class="phone-btn danger sm" @click="forget(`c:${c.id}`, { clipId: c.id })">
                    {{ deleting === `c:${c.id}` ? "确认删除" : "删除" }}
                  </button>
                </div>
              </div>
            </template>
          </template>
          <p v-else class="at-empty">选择上方日期查阅当天随身听记录，删除操作会同步清理音频与转写。</p>
        </section>

        <section ref="voicesBlock" class="at-card">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="users" :size="15" /> 声纹点名与管理</h3>
            <div class="at-seg">
              <button class="at-seg-btn" :class="{ on: voiceTab === 'phone' }" @click="voiceTab = 'phone'">
                <UiIcon name="smartphone" :size="13" /> 随身听
              </button>
              <button class="at-seg-btn" :class="{ on: voiceTab === 'screenrec' }" @click="loadScreenrecVoices(srVoiceDay)">
                <UiIcon name="monitor" :size="13" /> 会议与通话
              </button>
              <button class="at-seg-btn" :class="{ on: voiceTab === 'manage' }" @click="loadVoiceprintBook()">
                <UiIcon name="database" :size="13" /> 已录声纹
              </button>
            </div>
          </div>

          <template v-if="voiceTab === 'phone'">
            <div class="phone-bar-inline">
              <p class="phone-sub-desc">按说话人分组试听并确认身份，仅保存声纹特征，录音 3 天后自动清理。</p>
              <div class="at-seg">
                <button v-for="(label, d) in ['今天', '昨天', '前天']" :key="d" class="at-seg-btn" :class="{ on: voices && voiceDay === d }" @click="loadVoices(d)">{{ label }}</button>
              </div>
            </div>
            <p v-if="voicesLoading" class="at-empty">正在整理当天人声…</p>
            <template v-else-if="voices">
              <p v-if="voices.note" class="phone-sub-desc">{{ voices.note }}</p>
              <p v-if="!voices.clusters.length" class="at-empty">当天暂无可聚类的人声片段。</p>
              <div v-else class="at-list">
                <div v-for="c in voices.clusters.filter((x) => !skippedVoiceKeys[`phone:${x.key}`])" :key="c.key" class="at-row voice-row">
                  <div class="heard-head">
                    <b>{{ c.size }} 句</b>
                    <small class="at-mono">{{ hm(c.fromMs) }}–{{ hm(c.toMs) }}</small>
                    <span class="at-pill" :class="c.named ? 'ok' : 'warn'">{{ c.named ? `已认：${c.named}` : "待认领" }}</span>
                  </div>
                  <div class="voice-samples">
                    <button v-for="s in c.samples" :key="`${s.clip}:${s.from}`" class="voice-play" :class="{ on: playing === `phone:${s.clip}:${s.from}` }" @click="playSample(s, 'phone')">
                      <UiIcon :name="playing === `phone:${s.clip}:${s.from}` ? 'square' : 'play'" :size="12" />
                      <span>{{ s.text }}</span>
                    </button>
                    <p v-if="!c.samples.length" class="phone-muted">（录音已过期）</p>
                  </div>
                  <div class="voice-bind">
                    <small v-if="c.guess.length">候选：{{ c.guess.map((g) => `${g.owner ? "你" : g.label} ${g.score}`).join(" · ") }}</small>
                    <select v-model="voicePick[c.key]">
                      <option value="">这是谁？</option>
                      <option value="me">我自己</option>
                      <option v-for="p in voices.people" :key="p.id" :value="String(p.id)">{{ p.label }}</option>
                      <option value="new">新人物（输入名字）</option>
                      <option value="noise">杂音 / 非人声</option>
                    </select>
                    <input v-if="voicePick[c.key] === 'new'" v-model="voiceNewName[c.key]" type="text" maxlength="30" placeholder="输入名字" />
                    <button class="phone-btn primary sm" @click="bindVoice(c, 'phone')">{{ voicePick[c.key] === "noise" ? "标为杂音" : "确认归属" }}</button>
                    <button class="phone-btn sm" @click="skipVoiceCluster(`phone:${c.key}`)">暂时跳过</button>
                  </div>
                </div>
              </div>
              <p v-if="voices.clusters.some((x) => skippedVoiceKeys[`phone:${x.key}`])" class="phone-foot-note">
                已跳过 {{ voices.clusters.filter((x) => skippedVoiceKeys[`phone:${x.key}`]).length }} 组 · <a href="#" @click.prevent="resetSkippedVoices()">重新显示</a>
              </p>
              <p v-if="voices.more" class="phone-foot-note">另有 {{ voices.more }} 组待整理。</p>
            </template>
            <p v-else class="at-empty">选择上方日期开始聚类试听。</p>
          </template>

          <template v-else-if="voiceTab === 'screenrec'">
            <div class="phone-bar-inline">
              <p class="phone-sub-desc">电脑会议/语音通话干净近场人声，点名后存为独立近场声纹供随身听复用。</p>
              <div class="at-seg">
                <button v-for="(label, d) in ['今天', '昨天', '前天']" :key="d" class="at-seg-btn" :class="{ on: srVoices && srVoiceDay === d }" @click="loadScreenrecVoices(d)">{{ label }}</button>
              </div>
            </div>
            <p v-if="srVoicesLoading" class="at-empty">正在整理会议与通话声音…</p>
            <template v-else-if="srVoices">
              <p v-if="srVoices.note" class="phone-sub-desc">{{ srVoices.note }}</p>
              <p v-if="!srVoices.clusters.length" class="at-empty">当天暂无带声纹的会议或通话片段。</p>
              <div v-else class="at-list">
                <div v-for="c in srVoices.clusters.filter((x) => !skippedVoiceKeys[`sr:${x.key}`])" :key="c.key" class="at-row voice-row">
                  <div class="heard-head">
                    <b>{{ c.size }} 段</b>
                    <small class="at-mono">{{ hm(c.fromMs) }}–{{ hm(c.toMs) }}</small>
                    <span v-if="c.source" class="at-pill accent">{{ c.source }}</span>
                    <span class="at-pill" :class="c.named ? 'ok' : 'warn'">{{ c.named || "待点名" }}</span>
                  </div>
                  <div class="voice-samples">
                    <button v-for="s in c.samples" :key="`${s.clip}:${s.from}`" class="voice-play" :class="{ on: playing === `screenrec:${s.clip}:${s.from}` }" @click="playSample(s, 'screenrec')">
                      <UiIcon :name="playing === `screenrec:${s.clip}:${s.from}` ? 'square' : 'play'" :size="12" />
                      <span>{{ s.text }}</span>
                    </button>
                    <p v-if="!c.samples.length" class="phone-muted">（试听音频已过 3 天保留期）</p>
                  </div>
                  <div class="voice-bind">
                    <small v-if="c.guess.length">近场候选：{{ c.guess.map((g) => `${g.owner ? "你" : g.label} ${g.score}`).join(" · ") }}</small>
                    <select v-model="voicePick[c.key]">
                      <option value="">这是谁？</option>
                      <option value="me">我自己</option>
                      <option v-for="p in srVoices.people" :key="p.id" :value="String(p.id)">{{ p.label }}</option>
                      <option value="new">新人物（输入名字）</option>
                      <option value="noise">忽略</option>
                    </select>
                    <input v-if="voicePick[c.key] === 'new'" v-model="voiceNewName[c.key]" type="text" maxlength="30" placeholder="输入名字" />
                    <button class="phone-btn primary sm" @click="bindVoice(c, 'screenrec')">{{ voicePick[c.key] === "noise" ? "忽略" : "存为近场声纹" }}</button>
                    <button class="phone-btn sm" @click="skipVoiceCluster(`sr:${c.key}`)">暂时跳过</button>
                  </div>
                </div>
              </div>
              <p v-if="srVoices.clusters.some((x) => skippedVoiceKeys[`sr:${x.key}`])" class="phone-foot-note">
                已跳过 {{ srVoices.clusters.filter((x) => skippedVoiceKeys[`sr:${x.key}`]).length }} 组 · <a href="#" @click.prevent="resetSkippedVoices()">重新显示</a>
              </p>
            </template>
          </template>

          <template v-else>
            <div class="phone-pair" style="margin-bottom:10px">
              <button class="phone-btn sm" @click="loadVoiceprintBook()"><UiIcon name="refresh" :size="13" /> 刷新清单</button>
              <button class="phone-btn primary sm" :disabled="vpBookRefreshing" @click="refreshVoiceBook()">
                <UiIcon name="refresh" :size="13" /> {{ vpBookRefreshing ? "微信声音名册重算中…" : "重算微信声音名册" }}
              </button>
            </div>
            <p v-if="vpBookLoading && !vpBook" class="at-empty">读取已录声纹…</p>
            <template v-else-if="vpBook">
              <p class="phone-sub-desc">微信声音名册当前共有 <b>{{ vpBook.wechatCount }}</b> 人；下方列出手动点名的近场与手机声纹，可单条删除。</p>
              <p v-if="vpBook.note" class="phone-sub-desc">{{ vpBook.note }}</p>
              <p v-if="!vpBook.people.length && !vpBook.noise.length" class="at-empty">暂无手动点名录入的声纹。</p>
              <div v-else class="at-list">
                <div v-for="p in vpBook.people" :key="p.personId" class="at-row voice-row">
                  <div class="heard-head">
                    <b>{{ p.label }}</b>
                    <span v-if="p.wechatN" class="at-pill">微信 {{ p.wechatN }} 段</span>
                    <span v-if="p.nearfield.length" class="at-pill accent">近场 {{ p.nearfield.length }}</span>
                    <span v-if="p.phone.length" class="at-pill">手机 {{ p.phone.length }}</span>
                  </div>
                  <div class="vp-list">
                    <div v-for="nf in p.nearfield" :key="`nf-${nf.id}`" class="vp-row">
                      <span><UiIcon name="monitor" :size="12" /> 会议/通话 · {{ nf.n }} 段<small v-if="nf.note"> · {{ nf.note }}</small><small> · {{ shortDate(nf.madeAt) }}</small></span>
                      <button class="phone-btn danger sm" @click="deleteVpItem(`nf:${nf.id}`, 'nearfield', nf.id, p.personId)">{{ deletingVp === `nf:${nf.id}` ? "确认删除" : "删除" }}</button>
                    </div>
                    <div v-for="ph in p.phone" :key="`ph-${ph.id}`" class="vp-row">
                      <span><UiIcon name="smartphone" :size="12" /> 手机点名 · {{ ph.n }} 句<small v-if="ph.note"> · {{ ph.note }}</small><small v-if="!ph.centered" class="phone-warn-inline"> · 旧版未生效</small><small> · {{ shortDate(ph.madeAt) }}</small></span>
                      <button class="phone-btn danger sm" @click="deleteVpItem(`ph:${ph.id}`, 'phone', ph.id, p.personId)">{{ deletingVp === `ph:${ph.id}` ? "确认删除" : "删除" }}</button>
                    </div>
                  </div>
                </div>
                <div v-if="vpBook.noise.length" class="at-row voice-row">
                  <div class="heard-head"><b><UiIcon name="bell-off" :size="13" /> 杂音簇（{{ vpBook.noise.length }} 条）</b></div>
                  <div class="vp-list">
                    <div v-for="nz in vpBook.noise" :key="`nz-${nz.id}`" class="vp-row">
                      <span>杂音 #{{ nz.id }} · {{ nz.n }} 句<small> · {{ shortDate(nz.madeAt) }}</small></span>
                      <button class="phone-btn danger sm" @click="deleteVpItem(`nz:${nz.id}`, 'noise', nz.id)">{{ deletingVp === `nz:${nz.id}` ? "确认删除" : "删除" }}</button>
                    </div>
                  </div>
                </div>
              </div>
            </template>
          </template>
        </section>
      </div>

      <!-- Tab 3：便签 · 快递 · 常识 · 轨迹（直接落于画布的 Level-1 卡片群，零套娃） -->
      <div v-show="phoneTab === 'life'" class="at-stack">
        <div ref="parcelBlock"><ParcelButlerCard :active="active" /></div>
        <PhoneNotesCard ref="notesCard" :connected="connected" :active="active" @send="emit('send', $event)" />
        <div ref="placesBlock"><SemanticPlacesCard :active="active" /></div>
        <div ref="mattersBlock"><MatterCardsPanel :active="active" /></div>
        <ActivityTimelineCard ref="timelineCard" :connected="connected" :active="active" @send="emit('send', $event)" />
      </div>

      <!-- Tab 4：看图 · 隐私 · 网络（上方双栏 Bento + 下方隐私保护卡） -->
      <div v-show="phoneTab === 'advanced'" class="at-stack">
        <div class="at-grid-2">
          <section class="at-card">
            <div class="at-card-head">
              <h3 class="at-card-title"><UiIcon name="image" :size="15" /> 看图策略</h3>
            </div>
            <label class="phone-chk">
              <input type="checkbox" :checked="st.imageCloud" @change="setImageCloud(($event.target as HTMLInputElement).checked)" />
              <span>手机截图与照片交给云端看</span>
            </label>
            <p class="phone-sub-desc" style="margin-top:6px">
              速度更快、不占本机显卡；不勾选或开启隐私模式时仅在本机处理。
            </p>
            <div class="phone-rest">
              <span>本机看图冷却间隔</span>
              <input type="range" min="0" max="120" step="5" :value="restDraft" @input="restDraft = Number(($event.target as HTMLInputElement).value)" @change="saveRest" />
              <input type="number" min="0" max="300" step="5" :value="restDraft" @input="restDraft = Number(($event.target as HTMLInputElement).value)" @change="saveRest" />
              <span>秒</span>
            </div>
            <p class="phone-warn">建议不低于 20 秒，避免连续本机识图导致显卡长时间满载。</p>
          </section>

          <section class="at-card">
            <div class="at-card-head">
              <h3 class="at-card-title"><UiIcon name="cloud" :size="15" /> 运行形态与外出中转</h3>
              <span class="at-pill" :class="{ ok: deployMode?.topology === 'local_only' || st.relay.state === 'online' }">
                {{ deployMode?.topology === "local_only" ? "无服务器 · 局域网" : relayText }}
              </span>
            </div>
            <div v-if="deployMode" class="phone-deploy-switch">
              <button
                type="button"
                class="phone-btn sm"
                :class="{ primary: deployMode.topology === 'local_only' }"
                :disabled="deployBusy || !!deployMode.forced"
                @click="switchDeployMode('local_only')"
              >
                无服务器（纯本机 / Wi-Fi）
              </button>
              <button
                type="button"
                class="phone-btn sm"
                :class="{ primary: deployMode.topology === 'with_server' }"
                :disabled="deployBusy || !!deployMode.forced"
                @click="switchDeployMode('with_server')"
              >
                有服务器（公网中转）
              </button>
            </div>
            <p v-if="deployMode" class="phone-sub-desc" style="margin-top:8px">
              {{ deployMode.summary }}
            </p>
            <dl class="phone-dl" style="margin-top:10px">
              <div class="phone-dl-row">
                <dt>局域网直连</dt>
                <dd class="at-mono">{{ st.lan.join("、") || "未检测到" }}</dd>
              </div>
              <template v-if="!deployMode || deployMode.topology === 'with_server'">
                <div class="phone-dl-row">
                  <dt>中转地址</dt>
                  <dd class="at-mono">{{ st.relay.configured ? `${st.relay.url}` : "未配置" }}</dd>
                </div>
                <div class="phone-dl-row" v-if="st.relay.configured">
                  <dt>证书指纹</dt>
                  <dd class="at-mono">{{ st.relay.pinShort }}</dd>
                </div>
              </template>
            </dl>
            <p v-if="deployMode && deployMode.topology === 'local_only'" class="phone-foot-note">
              {{ deployMode.serverlessTip }}
            </p>
            <div v-else style="margin-top:12px">
              <button v-if="!relayEditing" class="phone-btn sm" @click="relayEditing = true">
                <UiIcon name="edit" :size="13" /> 修改服务器设置
              </button>
              <div v-else class="phone-relay">
                <label><span>地址</span><input v-model="relayUrl" type="text" placeholder="wss://IP:端口" /></label>
                <label><span>证书指纹（64 位）</span><input v-model="relayPin" type="text" :placeholder="st.relay.configured ? '不改留空' : ''" /></label>
                <label><span>大脑口令（64 位）</span><input v-model="relayToken" type="password" :placeholder="st.relay.configured ? '已设，不改留空' : ''" /></label>
                <div class="phone-pair">
                  <button class="phone-btn primary sm" @click="saveRelay">保存</button>
                  <button class="phone-btn sm" @click="relayEditing = false">取消</button>
                </div>
              </div>
            </div>
          </section>
        </div>

        <AutoPrivacyWorkCard ref="autoPrivacyCard" :connected="connected" :active="active" @send="emit('send', $event)" />
      </div>
    </template>
  </div>
</template>

<style scoped>
.phone-master-toggle {
  display: inline-flex; align-items: center; gap: 7px; font-size: 0.8rem; color: var(--text-secondary);
  padding: 5px 11px; border-radius: 999px; border: 1px solid var(--border-subtle); background: var(--bg-surface); cursor: pointer;
}
.phone-master-toggle.dim { opacity: 0.55; cursor: not-allowed; }
.phone-sub-desc { margin: 3px 0 0; font-size: 0.78rem; color: var(--text-secondary); line-height: 1.5; }
.phone-muted { color: var(--text-muted); font-size: 0.74rem; }
.phone-warn { margin: 8px 0 0; color: var(--status-warn); font-size: 0.77rem; line-height: 1.5; }
.phone-warn-inline { color: var(--status-warn); }
.phone-inline-link { border: none; background: transparent; color: var(--accent); cursor: pointer; font: inherit; padding: 0; text-decoration: underline; }
.phone-foot-note { margin: 10px 0 0; font-size: 0.76rem; color: var(--text-muted); }

.phone-dev-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 0.84rem; }
.dot { width: 7px; height: 7px; border-radius: 50%; background: var(--text-muted); flex-shrink: 0; }
.dot.on { background: var(--status-ok); box-shadow: 0 0 6px color-mix(in srgb, var(--status-ok) 60%, transparent); }

.phone-pair-bar {
  display: flex; gap: 8px; margin-top: 14px; padding-top: 14px;
  border-top: 1px solid var(--border-subtle); flex-wrap: wrap;
}
.phone-pair-bar input {
  flex: 1; min-width: 160px; border: 1px solid var(--border-subtle); border-radius: 9px;
  background: var(--bg-input); color: var(--text-primary); padding: 7px 11px; font: inherit; font-size: 0.81rem;
}
.phone-pair { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.phone-deploy-switch { display: flex; gap: 8px; flex-wrap: wrap; }

.phone-btn {
  display: inline-flex; align-items: center; gap: 6px;
  border: 1px solid var(--border-subtle); background: var(--bg-elevated); color: var(--text-primary);
  cursor: pointer; font: inherit; padding: 7px 13px; border-radius: 9px; font-size: 0.79rem; font-weight: 550;
  transition: background 0.15s, border-color 0.15s;
}
.phone-btn:hover:not(:disabled) { background: var(--bg-hover); border-color: var(--border-strong); }
.phone-btn:disabled { opacity: 0.45; cursor: default; }
.phone-btn.primary { background: var(--cta-bg); color: var(--cta-ink); border-color: transparent; font-weight: 600; }
.phone-btn.danger { color: var(--status-err); border-color: color-mix(in srgb, var(--status-err) 30%, transparent); }
.phone-btn.sm { padding: 5px 10px; font-size: 0.75rem; }

.phone-qr-drawer {
  display: flex; gap: 18px; margin-top: 14px; padding-top: 14px;
  border-top: 1px dashed var(--accent-border); align-items: flex-start; flex-wrap: wrap;
}
.phone-qr-drawer .qr { width: 204px; height: 204px; background: #fff; border-radius: 10px; padding: 8px; flex: none; }
.phone-qr-drawer .qr :deep(svg) { width: 100%; height: 100%; display: block; }
.phone-qr-copy { flex: 1; min-width: 200px; }
.phone-qr-copy b { font-size: 0.88rem; color: var(--text-primary); }
.phone-qr-copy p { margin: 6px 0; color: var(--text-secondary); font-size: 0.78rem; line-height: 1.55; }

.phone-dl { margin: 0; display: flex; flex-direction: column; }
.phone-dl-row {
  display: flex; justify-content: space-between; align-items: baseline; gap: 12px;
  padding: 9px 0; border-bottom: 1px solid var(--border-subtle); font-size: 0.82rem;
}
.phone-dl-row:first-child { padding-top: 2px; }
.phone-dl-row:last-child { border-bottom: none; padding-bottom: 2px; }
.phone-dl-row dt { color: var(--text-muted); flex-shrink: 0; }
.phone-dl-row dd { margin: 0; text-align: right; color: var(--text-primary); font-variant-numeric: tabular-nums; word-break: break-all; }
.phone-dl-row dd small { color: var(--text-muted); font-size: 0.74rem; }

.phone-app-label { font-size: 0.82rem; color: var(--text-primary); }
.phone-app-label small { color: var(--text-muted); margin-left: 4px; }
.phone-recent-list { margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border-subtle); display: flex; flex-direction: column; gap: 5px; }
.phone-recent-item { font-size: 0.78rem; color: var(--text-secondary); display: flex; gap: 8px; }
.phone-recent-item small { color: var(--text-muted); flex-shrink: 0; font-variant-numeric: tabular-nums; }

.phone-chk { display: flex; align-items: center; gap: 7px; font-size: 0.82rem; color: var(--text-primary); cursor: pointer; flex-wrap: wrap; }
.phone-chk small { color: var(--text-muted); font-size: 0.74rem; }
.banter-opts { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border-subtle); }

.phone-sec-lbl {
  margin: 12px 0 4px; font-size: 0.73rem; font-weight: 600; letter-spacing: 0.04em;
  color: var(--text-muted); text-transform: uppercase;
}
.heard-ctrl-bar { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.heard-row { align-items: flex-start; padding: 12px 2px; }
.heard-main { flex: 1; min-width: 0; }
.heard-head { display: flex; align-items: center; gap: 8px; font-size: 0.82rem; color: var(--text-primary); flex-wrap: wrap; }
.heard-pts { margin: 6px 0 0; padding-left: 18px; color: var(--text-secondary); font-size: 0.8rem; line-height: 1.55; }
.heard-open { display: inline-flex; align-items: center; gap: 4px; border: 0; background: transparent; color: var(--accent); cursor: pointer; font: inherit; padding: 0; font-weight: 600; }
.heard-lines { margin-top: 8px; padding-left: 14px; border-left: 2px solid var(--border-subtle); }
.heard-lines p { margin: 4px 0; font-size: 0.8rem; color: var(--text-primary); line-height: 1.55; }
.heard-lines small { color: var(--text-muted); margin-right: 8px; font-family: var(--font-mono); }
.heard-lines b { color: var(--status-ok); margin-right: 6px; font-weight: 600; }

.phone-bar-inline { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 10px; }
.voice-row { flex-direction: column; align-items: stretch; gap: 8px; padding: 13px 2px; }
.voice-samples { display: flex; flex-direction: column; gap: 5px; }
.voice-play {
  display: inline-flex; gap: 8px; align-items: center; text-align: left;
  border: 1px solid var(--border-subtle); background: var(--bg-elevated); color: var(--text-primary);
  cursor: pointer; font: inherit; font-size: 0.8rem; padding: 6px 10px; border-radius: 8px;
}
.voice-play:hover, .voice-play.on { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent); }
.voice-play span { color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.voice-bind { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.voice-bind small { color: var(--text-muted); font-size: 0.74rem; width: 100%; }
.voice-bind select, .voice-bind input {
  border: 1px solid var(--border-subtle); border-radius: 8px; background: var(--bg-input);
  color: var(--text-primary); padding: 6px 9px; font: inherit; font-size: 0.78rem;
}
.voice-bind input { width: 150px; }
.vp-list { display: flex; flex-direction: column; gap: 4px; padding-left: 10px; border-left: 2px solid var(--border-subtle); }
.vp-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 0.79rem; color: var(--text-primary); padding: 4px 0; }
.vp-row small { color: var(--text-muted); }

.phone-rest { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 12px; font-size: 0.82rem; color: var(--text-primary); }
.phone-rest input[type="range"] { flex: 1; min-width: 120px; }
.phone-rest input[type="number"] { width: 64px; border: 1px solid var(--border-subtle); border-radius: 8px; background: var(--bg-input); color: var(--text-primary); padding: 5px 8px; font: inherit; }

.phone-relay { display: flex; flex-direction: column; gap: 8px; }
.phone-relay label { display: flex; flex-direction: column; gap: 4px; }
.phone-relay label span { color: var(--text-secondary); font-size: 0.74rem; }
.phone-relay input { border: 1px solid var(--border-subtle); border-radius: 9px; background: var(--bg-input); color: var(--text-primary); padding: 7px 10px; font: inherit; font-size: 0.8rem; }
</style>
