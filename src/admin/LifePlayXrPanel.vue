<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";
import VoiceMacrosCard from "../components/VoiceMacrosCard.vue";
import GameTeammatePanel from "./GameTeammatePanel.vue";

const props = defineProps<{
  sub?: "life" | "game" | "xr";
}>();

const API = `http://127.0.0.1:${BRAIN_PORT}`;
const activeSub = ref<"life" | "game" | "xr">(props.sub ?? "life");
watch(() => props.sub, (v) => {
  if (v === "life" || v === "game" || v === "xr") activeSub.value = v;
});

interface PetLifeActivity {
  id: string;
  spotLabel: string;
  activity: string;
  detail: string;
  moodTag: string;
  startedAt: number;
}
interface PetNeeds {
  curiosity: number;
  connection: number;
  expression: number;
  rest: number;
}
interface NeedDecision {
  dominant: string;
  dominantLabel: string;
  intention: string;
  channel: string;
  reason: string;
}
interface PetDiaryEntry {
  id: string;
  dayKey: string;
  at: number;
  spotLabel: string;
  activity: string;
  note: string;
  kind?: string;
  weatherTag?: string;
}
interface PetCollectible {
  id: string;
  name: string;
  note: string;
  at: number;
}
interface ActivePersonaView {
  id: string;
  name: string;
  realm: "digital_companion" | "shared_reality" | "fictional_world";
  realmLabel: string;
}
interface RealitySyncView {
  fetchedAt: number;
  dayKey: string;
  calendarNote: string;
  isolationLabel: string;
  weatherLabel: string;
  profile: {
    role: "campus" | "colleague" | "family" | "neighbor_friend";
    roleLabel: string;
    isStudent: boolean;
    school: string;
    sameSchool: boolean;
    grade: string;
    major: string;
    sameMajor: boolean;
    isColleague: boolean;
    company: string;
    sameCompany: boolean;
    department: string;
    sameDepartment: boolean;
    industry: string;
    jobTitle: string;
    isFamily: boolean;
    kinship: string;
    city: string;
    sameCity: boolean;
  };
  campusNoticeCount: number;
  domainUpdateCount: number;
  worldNewsCount: number;
  courseCount: number;
  verifiedTeachers: string[];
  campusPreview: Array<{ title: string; date: string; source: string }>;
  domainPreview: Array<{ title: string; date: string; source: string }>;
  newsPreview: Array<{ title: string; site: string }>;
}
const lifeCurrent = ref<PetLifeActivity | null>(null);
const lifeNeeds = ref<PetNeeds | null>(null);
const lifeDecision = ref<NeedDecision | null>(null);
const lifeDiary = ref<PetDiaryEntry[]>([]);
const lifeGifts = ref<PetCollectible[]>([]);
const lifePersona = ref<ActivePersonaView | null>(null);
const lifeRealitySync = ref<RealitySyncView | null>(null);
const realitySyncBusy = ref(false);
const giftInput = ref("");
const lifeBusy = ref(false);
const richPreviewNotice = ref("");

async function sendRichBubblePreview(kind: "brief" | "todo" | "weather" | "confirm") {
  richPreviewNotice.value = "正在向桌宠发送富气泡…";
  try {
    const r = await fetch(`${API}/api/rich-bubble/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind }),
    });
    const d = (await r.json()) as { ok?: boolean; card?: { title?: string } };
    richPreviewNotice.value = d.ok ? `已发送预览卡片：${d.card?.title || kind}` : "发送失败";
  } catch {
    richPreviewNotice.value = "发送失败，请确认大脑正在运行";
  }
}

interface CharacterDeferredItem {
  id: string;
  kind: string;
  text: string;
  suppressedBy: string;
  degradedTo: string;
  createdAt: number;
}
interface SoulHistoryItem {
  at: number;
  reason: string;
  nextHash: string;
  added: string[];
  removed: string[];
}
interface DualRelationshipView {
  stageName: string;
  daysKnown: number;
  safetyScore: number;
  safetyStage: string;
  overrideCount: number;
  boundaries: string[];
}
const charRel = ref<DualRelationshipView | null>(null);
const charQueue = ref<CharacterDeferredItem[]>([]);
const charSoulHistory = ref<SoulHistoryItem[]>([]);

async function refreshCharacterCore() {
  try {
    const r = await fetch(`${API}/api/character/state`);
    const d = (await r.json()) as {
      ok?: boolean;
      relationship?: DualRelationshipView;
      expressionQueue?: CharacterDeferredItem[];
      soulHistory?: SoulHistoryItem[];
    };
    if (d.ok) {
      charRel.value = d.relationship ?? null;
      charQueue.value = d.expressionQueue ?? [];
      charSoulHistory.value = d.soulHistory ?? [];
    }
  } catch {  }
}

async function clearExpressionQueueNow() {
  try {
    const r = await fetch(`${API}/api/character/expression-queue/clear`, { method: "POST" });
    const d = (await r.json()) as { ok?: boolean; expressionQueue?: CharacterDeferredItem[] };
    if (d.ok) charQueue.value = d.expressionQueue ?? [];
  } catch {  }
}

function applyLifePayload(d: {
  ok?: boolean;
  current?: PetLifeActivity | null;
  needs?: PetNeeds | null;
  decision?: NeedDecision | null;
  diary?: PetDiaryEntry[];
  collectibles?: PetCollectible[];
  activePersona?: ActivePersonaView | null;
  realitySync?: RealitySyncView | null;
}) {
  if (!d.ok) return;
  lifeCurrent.value = d.current ?? null;
  lifeNeeds.value = d.needs ?? null;
  lifeDecision.value = d.decision ?? null;
  lifeDiary.value = d.diary ?? [];
  lifeGifts.value = d.collectibles ?? [];
  if (d.activePersona) lifePersona.value = d.activePersona;
  lifeRealitySync.value = d.realitySync ?? null;
}

async function refreshRealitySyncNow() {
  realitySyncBusy.value = true;
  try {
    const r = await fetch(`${API}/api/pet-life/reality-sync`, { method: "POST" });
    applyLifePayload(await r.json());
  } finally {
    realitySyncBusy.value = false;
  }
}

async function refreshLife() {
  try {
    const r = await fetch(`${API}/api/pet-life`);
    applyLifePayload(await r.json());
  } catch {  }
}

async function advanceLifeNow() {
  lifeBusy.value = true;
  try {
    const r = await fetch(`${API}/api/pet-life/advance`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    applyLifePayload(await r.json());
  } finally {
    lifeBusy.value = false;
  }
}

async function sendGiftNow(preset?: string) {
  const name = (preset ?? giftInput.value).trim();
  if (!name) return;
  lifeBusy.value = true;
  try {
    const r = await fetch(`${API}/api/pet-life/gift`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const d = await r.json();
    applyLifePayload(d);
    if (d.ok && !preset) giftInput.value = "";
  } finally {
    lifeBusy.value = false;
  }
}

interface GameCatalogItem {
  id: string;
  name: string;
  genre: string;
  coPlayTier: string;
  companionStyle: string;
  whyGreatForPet: string;
}
interface GomokuState {
  board: number[][];
  winner: number;
  moves: number;
  lastOwnerMove: { row: number; col: number } | null;
  lastPetMove: { row: number; col: number } | null;
  petLine: string;
}
const gameMode = ref<"quiet" | "companion" | "coach">("quiet");
const currentGame = ref<{ name: string; genre: string; companionStyle: string } | null>(null);
const gameCatalog = ref<GameCatalogItem[]>([]);
const mineflayerUrl = ref("ws://127.0.0.1:18770");
const gomoku = ref<GomokuState | null>(null);
const gameBusy = ref(false);

async function refreshGame() {
  try {
    const r = await fetch(`${API}/api/games/companion`);
    const d = (await r.json()) as {
      ok?: boolean;
      mode?: "quiet" | "companion" | "coach";
      currentGame?: { name: string; genre: string; companionStyle: string } | null;
      catalog?: GameCatalogItem[];
      mineflayerWsUrl?: string;
      gomoku?: GomokuState;
    };
    if (d.ok) {
      gameMode.value = d.mode ?? "quiet";
      currentGame.value = d.currentGame ?? null;
      gameCatalog.value = d.catalog ?? [];
      if (d.mineflayerWsUrl) mineflayerUrl.value = d.mineflayerWsUrl;
      gomoku.value = d.gomoku ?? null;
    }
  } catch {  }
}

async function changeGameMode(mode: "quiet" | "companion" | "coach") {
  gameBusy.value = true;
  try {
    const r = await fetch(`${API}/api/games/companion/mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode }),
    });
    const d = (await r.json()) as { ok?: boolean; mode?: "quiet" | "companion" | "coach" };
    if (d.ok && d.mode) gameMode.value = d.mode;
  } finally {
    gameBusy.value = false;
  }
}

async function clickGomokuCell(row: number, col: number) {
  if (!gomoku.value || gomoku.value.winner !== 0 || gomoku.value.board[row]?.[col] !== 0) return;
  const r = await fetch(`${API}/api/games/minigame/move`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ row, col }),
  });
  const d = (await r.json()) as { ok?: boolean; gomoku?: GomokuState };
  if (d.gomoku) gomoku.value = d.gomoku;
}

async function resetGomokuNow() {
  const r = await fetch(`${API}/api/games/minigame/reset`, { method: "POST" });
  const d = (await r.json()) as { ok?: boolean; gomoku?: GomokuState };
  if (d.gomoku) gomoku.value = d.gomoku;
}

interface ActiveAvatarBrief {
  id: string;
  label: string;
  kind: string;
  bodyForm?: "chibi" | "humanoid";
  versionHash: string;
  hasPortrait: boolean;
  states?: string[];
  portraitUrl: string;
}
interface Vr3dOption {
  url: string;
  label: string;
  kind: string;
  rel: string;
}
const arLocalUrl = ref(`${API}/ar`);
const arLanUrls = ref<string[]>([]);
const arAvatar = ref<ActiveAvatarBrief | null>(null);
const phoneArVia = ref("offline");
const phoneArCount = ref(0);
const oscEnabled = ref(false);
const oscHost = ref("127.0.0.1");
const oscPort = ref(9000);
const oscChatbox = ref(true);
const vrAvatarUrl = ref("");
const vrAvailable3d = ref<Vr3dOption[]>([]);
const vrModeNote = ref("");
const oscSentCount = ref(0);
const oscRecvPort = ref(9001);
const oscBidirectional = ref(true);
const oscIncoming = ref<{ listening: boolean; currentAvatarId: string; eyeGazeSuppressed: boolean; nativeEyeTrackingDetected: boolean; receivedCount: number } | null>(null);
const oscParams = ref<string[]>([]);
const oscNotice = ref("");

interface MultiPersonaScriptView {
  id: string;
  title: string;
  scene: string;
  topic: string;
  lines: Array<{ speakerName: string; side: "left" | "right"; text: string }>;
}
const mpCastOptions = ref<Array<{ id: string; name: string; active: boolean }>>([]);
const mpPresets = ref<Array<{ id: string; label: string; topic: string }>>([]);
const mpScripts = ref<MultiPersonaScriptView[]>([]);
const mpCastA = ref("default");
const mpCastB = ref("");
const mpScene = ref("cafe");
const mpTopic = ref("");
const mpBusy = ref(false);
const mpPlayingId = ref("");

async function refreshMultiPersona() {
  try {
    const r = await fetch(`${API}/api/multi-persona/state`);
    const d = await r.json() as {
      ok?: boolean;
      presets?: Array<{ id: string; label: string; topic: string }>;
      castOptions?: Array<{ id: string; name: string; active: boolean }>;
      scripts?: MultiPersonaScriptView[];
      playing?: { scriptId: string } | null;
    };
    if (d.ok) {
      mpPresets.value = d.presets ?? [];
      mpCastOptions.value = d.castOptions ?? [];
      mpScripts.value = d.scripts ?? [];
      mpPlayingId.value = d.playing?.scriptId ?? "";
      if (!mpCastB.value && mpCastOptions.value.length > 1) {
        mpCastB.value = mpCastOptions.value.find((c) => c.id !== mpCastA.value)?.id ?? "";
      }
    }
  } catch {  }
}

async function generateMultiPersonaNow() {
  mpBusy.value = true;
  try {
    const castIds = [mpCastA.value, mpCastB.value].filter(Boolean);
    const r = await fetch(`${API}/api/multi-persona/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ castIds, scene: mpScene.value, topic: mpTopic.value }),
    });
    const d = await r.json() as { ok?: boolean; scripts?: MultiPersonaScriptView[] };
    if (d.ok) mpScripts.value = d.scripts ?? mpScripts.value;
  } finally {
    mpBusy.value = false;
  }
}

async function playMultiPersonaNow(scriptId: string) {
  const r = await fetch(`${API}/api/multi-persona/play`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scriptId }),
  });
  const d = await r.json() as { playing?: { scriptId: string } | null };
  mpPlayingId.value = d.playing?.scriptId ?? "";
}

async function stopMultiPersonaNow() {
  await fetch(`${API}/api/multi-persona/stop`, { method: "POST" });
  mpPlayingId.value = "";
}

async function refreshXr() {
  try {
    const [arRes, oscRes] = await Promise.all([
      fetch(`${API}/api/embodiment/ar/status`),
      fetch(`${API}/api/embodiment/vrchat`),
    ]);
    const ar = (await arRes.json()) as {
      ok?: boolean;
      localUrl?: string;
      lanUrls?: string[];
      activeAvatar?: ActiveAvatarBrief;
      phoneAr?: { connectedPhones?: number; via?: string };
    };
    if (ar.ok) {
      if (ar.localUrl) arLocalUrl.value = ar.localUrl;
      arLanUrls.value = ar.lanUrls ?? [];
      arAvatar.value = ar.activeAvatar ?? null;
      phoneArCount.value = ar.phoneAr?.connectedPhones ?? 0;
      phoneArVia.value = ar.phoneAr?.via ?? "offline";
    }
    const osc = (await oscRes.json()) as {
      ok?: boolean;
      config?: { enabled: boolean; host: string; sendPort: number; recvPort?: number; bidirectional?: boolean; chatboxEnabled: boolean; vrAvatarUrl?: string };
      binding?: { available3d?: Vr3dOption[]; modeNote?: string; vrAvatar?: Vr3dOption | null };
      stats?: { sentCount: number };
      incoming?: { listening: boolean; currentAvatarId: string; eyeGazeSuppressed: boolean; nativeEyeTrackingDetected: boolean; receivedCount: number };
      parameters?: string[];
    };
    if (osc.ok && osc.config) {
      oscEnabled.value = osc.config.enabled;
      oscHost.value = osc.config.host;
      oscPort.value = osc.config.sendPort;
      oscRecvPort.value = osc.config.recvPort ?? 9001;
      oscBidirectional.value = osc.config.bidirectional !== false;
      oscChatbox.value = osc.config.chatboxEnabled;
      vrAvatarUrl.value = osc.config.vrAvatarUrl || osc.binding?.vrAvatar?.url || "";
      vrAvailable3d.value = osc.binding?.available3d ?? [];
      vrModeNote.value = osc.binding?.modeNote ?? "";
      oscSentCount.value = osc.stats?.sentCount ?? 0;
      oscIncoming.value = osc.incoming ?? null;
      oscParams.value = osc.parameters ?? [];
    }
  } catch {  }
}

async function saveOscConfig() {
  const r = await fetch(`${API}/api/embodiment/vrchat/config`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      enabled: oscEnabled.value,
      host: oscHost.value,
      sendPort: oscPort.value,
      recvPort: oscRecvPort.value,
      bidirectional: oscBidirectional.value,
      chatboxEnabled: oscChatbox.value,
      vrAvatarUrl: vrAvatarUrl.value,
    }),
  });
  const d = (await r.json()) as {
    ok?: boolean;
    config?: { host: string; sendPort: number; recvPort?: number };
    binding?: { modeNote?: string };
    incoming?: { listening: boolean; currentAvatarId: string; eyeGazeSuppressed: boolean; nativeEyeTrackingDetected: boolean; receivedCount: number };
  };
  if (d.ok) {
    if (d.binding?.modeNote) vrModeNote.value = d.binding.modeNote;
    if (d.incoming) oscIncoming.value = d.incoming;
    oscNotice.value = `已保存 VR 3D 绑定与双向 OSC 配置（发 ${d.config?.host}:${d.config?.sendPort} / 收 ${d.config?.recvPort ?? 9001}）`;
  }
}

async function discoverOscQueryNow() {
  oscNotice.value = "正在探测本机 VRChat OSCQuery 服务…";
  try {
    const r = await fetch(`${API}/api/embodiment/vrchat/discover`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ host: oscHost.value }),
    });
    const d = await r.json() as {
      discovered?: { found: boolean; hostName?: string; oscPort?: number; hasNativeEyeParams?: boolean };
      incoming?: { listening: boolean; currentAvatarId: string; eyeGazeSuppressed: boolean; nativeEyeTrackingDetected: boolean; receivedCount: number };
    };
    if (d.incoming) oscIncoming.value = d.incoming;
    if (d.discovered?.found) {
      if (d.discovered.oscPort) oscPort.value = d.discovered.oscPort;
      oscNotice.value = `已自动发现 ${d.discovered.hostName || "VRChat"}（OSC 端口 ${d.discovered.oscPort}${d.discovered.hasNativeEyeParams ? " · 检测到头显原生眼动，已自动让权" : ""}）`;
    } else {
      oscNotice.value = "未探测到运行中的 VRChat OSCQuery 节点（请确认 VRChat 已开启 OSC）";
    }
  } catch {
    oscNotice.value = "自动查找 VRChat失败";
  }
}

async function testOscNow() {
  const r = await fetch(`${API}/api/embodiment/vrchat/test`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ emotion: "happy", text: "Partita 已连上 VRChat OSC 身体啦！" }),
  });
  const d = (await r.json()) as { ok?: boolean; stats?: { sentCount: number } };
  if (d.ok) {
    oscSentCount.value = d.stats?.sentCount ?? oscSentCount.value;
    oscNotice.value = `已发送测试消息（累计 ${oscSentCount.value} 次）`;
  }
}

function openArWindow(url: string) {
  window.open(url, "_blank");
}

async function setBodyFormNow(form: "humanoid" | "chibi") {
  try {
    const r = await fetch(`${API}/api/embodiment/body-form`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bodyForm: form }),
    });
    const d = (await r.json()) as { ok?: boolean };
    if (d.ok) await refreshXr();
  } catch {  }
}

function fmtHm(ms: number) {
  try {
    return new Date(ms).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  } catch {
    return "";
  }
}

onMounted(() => {
  void refreshLife();
  void refreshCharacterCore();
  void refreshMultiPersona();
  void refreshGame();
  void refreshXr();
});
</script>

<template>
  <div class="at-page lxr-page">
    <header class="at-page-head">
      <div class="at-page-title-group">
        
        <h2 class="at-page-title">
          <span class="at-ic-badge accent"><UiIcon name="sparkles" :size="16" /></span>
          虚拟日常、游戏与 AR/VR
        </h2>
        <p class="at-page-sub">管理桌宠日常活动、游戏联机陪玩，以及手机 AR 合影与 VRChat 联动。</p>
      </div>
      <nav class="at-seg" role="tablist" aria-label="虚拟生活与空间分区">
        <button type="button" class="at-seg-btn" :class="{ on: activeSub === 'life' }" @click="activeSub = 'life'">虚拟生活</button>
        <button type="button" class="at-seg-btn" :class="{ on: activeSub === 'game' }" @click="activeSub = 'game'">游戏陪玩</button>
        <button type="button" class="at-seg-btn" :class="{ on: activeSub === 'xr' }" @click="activeSub = 'xr'">AR 与 VR</button>
      </nav>
    </header>

    <section v-if="activeSub === 'life'" class="at-grid-2 lxr-grid">
      <div class="at-card lxr-card">
        <div class="at-card-head">
          <div class="lxr-title-group">
            <h3 class="at-card-title">此刻她的小日子</h3>
            <span class="at-pill accent">记忆同步</span>
          </div>
          <button type="button" class="wx-btn sm" :disabled="lifeBusy" @click="advanceLifeNow">{{ lifeBusy ? "生成中…" : "推进一段日常" }}</button>
        </div>
        <div class="lxr-preview-strip">
          <span class="lxr-muted">预览桌宠卡片：</span>
          <button type="button" class="wx-btn sm" @click="sendRichBubblePreview('brief')">简报卡</button>
          <button type="button" class="wx-btn sm" @click="sendRichBubblePreview('todo')">待办快勾</button>
          <button type="button" class="wx-btn sm" @click="sendRichBubblePreview('weather')">天气卡</button>
          <button type="button" class="wx-btn sm" @click="sendRichBubblePreview('confirm')">快捷确认</button>
          <span v-if="richPreviewNotice" class="lxr-muted">{{ richPreviewNotice }}</span>
        </div>
        <div v-if="lifePersona" class="lxr-muted">
          世界观联动：<b>{{ lifePersona.name }}</b> · <span class="at-pill accent">{{ lifePersona.realmLabel }}</span>
        </div>
        <div v-if="lifePersona?.realm === 'shared_reality'" class="lxr-sublist">
          <div class="lxr-card-head" style="margin-bottom:4px">
            <span class="lxr-label">现实信息同步</span>
            <button type="button" class="wx-btn sm" :disabled="realitySyncBusy" @click="refreshRealitySyncNow">
              {{ realitySyncBusy ? "同步中…" : "刷新现实同步" }}
            </button>
          </div>
          <div v-if="lifeRealitySync" class="lxr-muted" style="line-height:1.65">
            <div>
              坐标：<span class="at-pill accent">{{ lifeRealitySync.profile.roleLabel }}</span>
              <b v-if="lifeRealitySync.profile.kinship"> · {{ lifeRealitySync.profile.kinship }}</b>
              <b v-if="lifeRealitySync.profile.school"> · {{ lifeRealitySync.profile.school }}</b>
              <span v-if="lifeRealitySync.profile.grade"> · {{ lifeRealitySync.profile.grade }}</span>
              <span v-if="lifeRealitySync.profile.major"> · {{ lifeRealitySync.profile.major }}</span>
              <b v-if="lifeRealitySync.profile.company"> · {{ lifeRealitySync.profile.company }}</b>
              <span v-if="lifeRealitySync.profile.department"> · {{ lifeRealitySync.profile.department }}</span>
              <span v-if="lifeRealitySync.profile.jobTitle"> · {{ lifeRealitySync.profile.jobTitle }}</span>
              <span v-if="lifeRealitySync.profile.industry"> · {{ lifeRealitySync.profile.industry }}行业</span>
              <span v-if="lifeRealitySync.profile.city"> · {{ lifeRealitySync.profile.city }}</span>
              <span> · {{ lifeRealitySync.calendarNote }} · {{ lifeRealitySync.weatherLabel }}</span>
            </div>
            <div>
              隔离与同步：
              <span class="at-pill accent">{{ lifeRealitySync.isolationLabel }}</span>
              · 圈层动态 {{ lifeRealitySync.domainUpdateCount }} 条 · 今日新闻 {{ lifeRealitySync.worldNewsCount }} 条
            </div>
            <div v-if="lifeRealitySync.verifiedTeachers.length">
              真实任课老师白名单：{{ lifeRealitySync.verifiedTeachers.join("、") }}
            </div>
            <div v-if="lifeRealitySync.domainPreview.length">
              圈层动态：{{ lifeRealitySync.domainPreview.map((c) => c.title).join(" / ") }}
            </div>
            <div v-if="lifeRealitySync.newsPreview.length">
              今日新闻：{{ lifeRealitySync.newsPreview.map((n) => n.title).join(" / ") }}
            </div>
          </div>
          <div v-else class="lxr-muted">正在后台同步现实天气、校园考务与今日新闻…</div>
        </div>
        <div v-if="lifeCurrent" class="lxr-now-box">
          <div class="lxr-spot">{{ lifeCurrent.spotLabel }} · {{ lifeCurrent.activity }}</div>
          <p class="lxr-detail">{{ lifeCurrent.detail }}</p>
        </div>
        <div v-if="lifeNeeds" class="lxr-needs">
          <div class="lxr-need-row"><span>好奇心</span><div class="lxr-bar"><i :style="{ width: Math.round(lifeNeeds.curiosity * 100) + '%' }"></i></div><b>{{ Math.round(lifeNeeds.curiosity * 100) }}%</b></div>
          <div class="lxr-need-row"><span>陪伴感</span><div class="lxr-bar"><i :style="{ width: Math.round(lifeNeeds.connection * 100) + '%' }"></i></div><b>{{ Math.round(lifeNeeds.connection * 100) }}%</b></div>
          <div class="lxr-need-row"><span>表达欲</span><div class="lxr-bar"><i :style="{ width: Math.round(lifeNeeds.expression * 100) + '%' }"></i></div><b>{{ Math.round(lifeNeeds.expression * 100) }}%</b></div>
          <div class="lxr-need-row"><span>休息欲</span><div class="lxr-bar"><i :style="{ width: Math.round(lifeNeeds.rest * 100) + '%' }"></i></div><b>{{ Math.round(lifeNeeds.rest * 100) }}%</b></div>
          <div v-if="lifeDecision" class="lxr-muted">
            主导驱动：<b>{{ lifeDecision.dominantLabel }}</b>（{{ lifeDecision.intention }}）· 表达方式：<code>{{ lifeDecision.channel }}</code>
          </div>
        </div>
        <div class="lxr-gift-row">
          <input v-model="giftInput" class="tf-input lxr-input" placeholder="顺手送她个数字小心意（如：数字星光贴纸 / 一首轻音乐）" @keyup.enter="sendGiftNow()" />
          <button type="button" class="wx-btn sm primary" :disabled="lifeBusy" @click="sendGiftNow()">送给她</button>
        </div>
        <div class="lxr-chips">
          <button type="button" class="lxr-chip" @click="sendGiftNow('数字星光贴纸')">数字星光贴纸</button>
          <button type="button" class="lxr-chip" @click="sendGiftNow('一首轻音乐')">一首轻音乐</button>
          <button type="button" class="lxr-chip" @click="sendGiftNow('手写书签纸条')">手写书签纸条</button>
        </div>
        <div v-if="lifeGifts.length" class="lxr-sublist">
          <div class="lxr-label">数字小心意收藏（{{ lifeGifts.length }}）</div>
          <div class="lxr-chips">
            <span v-for="g in lifeGifts.slice(0, 8)" :key="g.id" class="at-pill accent">{{ g.name }}</span>
          </div>
        </div>
      </div>

      <div class="at-card lxr-card">
        <div class="at-card-head">
          <h3 class="at-card-title">独处日记</h3>
          <span class="at-pill">共 {{ lifeDiary.length }} 条</span>
        </div>
        <div class="lxr-diary-list">
          <div v-for="d in lifeDiary.slice(0, 12)" :key="d.id" class="lxr-diary-item">
            <div class="lxr-diary-meta">
              <b>{{ d.spotLabel }} · {{ d.activity }}</b>
              <span>{{ d.dayKey }} {{ fmtHm(d.at) }}</span>
            </div>
            <p>{{ d.note }}</p>
          </div>
        </div>
      </div>

      <div class="at-card lxr-card lxr-span-full">
        <div class="at-card-head">
          <h3 class="at-card-title">关系状态、暂存消息与成长记录</h3>
          <button type="button" class="wx-btn sm" @click="refreshCharacterCore">
            <UiIcon name="refresh" :size="13" /> 刷新
          </button>
        </div>
        <div class="at-grid-2">
          <div class="lxr-now-box">
            <div class="lxr-spot">相处状态</div>
            <p v-if="charRel" class="lxr-detail">
              熟稔阶段：<b>{{ charRel.stageName }}</b>（相识第 {{ charRel.daysKnown }} 天）<br />
              边界安全感：<b>{{ charRel.safetyScore }}/100 · {{ charRel.safetyStage }}</b>（明确边界覆盖 {{ charRel.overrideCount }} 次，冲突不机械扣好感）
            </p>
            <div v-if="charRel?.boundaries?.length" class="lxr-chips" style="margin-top:6px">
              <span v-for="b in charRel.boundaries" :key="b" class="at-pill accent">{{ b }}</span>
            </div>
          </div>
          <div class="lxr-now-box">
            <div class="lxr-card-head" style="margin-bottom:4px">
              <div class="lxr-spot" style="margin:0">暂存消息（{{ charQueue.length }}）</div>
              <button v-if="charQueue.length" type="button" class="wx-btn sm" @click="clearExpressionQueueNow">清空</button>
            </div>
            <p v-if="!charQueue.length" class="lxr-muted" style="margin:0">
              当前无暂缓表达。当你开会或专注时，她忍住没说的话会先降级为微神态并暂存这里，等你空下来再自然提起。
            </p>
            <div v-else class="lxr-diary-list" style="max-height:150px">
              <div v-for="q in charQueue" :key="q.id" class="lxr-diary-item">
                <div class="lxr-diary-meta"><b>{{ q.text }}</b><span>因「{{ q.suppressedBy }}」暂缓</span></div>
              </div>
            </div>
          </div>
        </div>
        <div v-if="charSoulHistory.length" class="lxr-sublist">
          <div class="lxr-label">成长记录（最近 {{ charSoulHistory.length }} 次更新）</div>
          <div class="lxr-diary-list" style="max-height:160px">
            <div v-for="h in charSoulHistory.slice(0, 6)" :key="`${h.at}-${h.nextHash}`" class="lxr-diary-item">
              <div class="lxr-diary-meta"><b>{{ h.reason }} · #{{ h.nextHash }}</b><span>{{ fmtHm(h.at) }}</span></div>
              <p v-if="h.added.length">+ {{ h.added.slice(0, 2).join(" / ") }}</p>
            </div>
          </div>
        </div>
      </div>

      <div class="at-card lxr-card lxr-span-full">
        <div class="at-card-head">
          <h3 class="at-card-title">多角色同屏互动剧本</h3>
          <div class="lxr-head-acts">
            <button type="button" class="wx-btn sm" @click="refreshMultiPersona">刷新剧单</button>
            <button v-if="mpPlayingId" type="button" class="wx-btn sm danger" @click="stopMultiPersonaNow">停止演出</button>
          </div>
        </div>
        <p class="lxr-detail">选择两张人格卡和主题，生成简短对话并在桌宠气泡中轮流展示。</p>
        <div class="lxr-gift-row">
          <select v-model="mpCastA" class="tf-input lxr-input">
            <option v-for="c in mpCastOptions" :key="c.id" :value="c.id">左席：{{ c.name }}</option>
          </select>
          <select v-model="mpCastB" class="tf-input lxr-input">
            <option value="">右席：自动挑搭档</option>
            <option v-for="c in mpCastOptions" :key="c.id" :value="c.id">右席：{{ c.name }}</option>
          </select>
          <select v-model="mpScene" class="tf-input lxr-input">
            <option v-for="p in mpPresets" :key="p.id" :value="p.id">{{ p.label }}</option>
          </select>
          <input v-model="mpTopic" class="tf-input lxr-input" placeholder="自定义话题（留空用场景默认）" />
          <button type="button" class="wx-btn sm primary" :disabled="mpBusy" @click="generateMultiPersonaNow">
            {{ mpBusy ? "编剧中…" : "生成同屏剧本" }}
          </button>
        </div>
        <div v-if="mpScripts.length" class="lxr-diary-list" style="max-height:220px">
          <div v-for="s in mpScripts.slice(0, 5)" :key="s.id" class="lxr-diary-item">
            <div class="lxr-diary-meta">
              <b>{{ s.title }}</b>
              <button type="button" class="wx-btn sm primary" @click="playMultiPersonaNow(s.id)">
                {{ mpPlayingId === s.id ? "演出中…" : "在桌宠上演" }}
              </button>
            </div>
            <p v-for="(ln, idx) in s.lines.slice(0, 3)" :key="idx" style="margin:2px 0">
              <b>{{ ln.speakerName }}：</b>{{ ln.text }}
            </p>
          </div>
        </div>
      </div>

      <div class="lxr-span-full">
        <VoiceMacrosCard />
      </div>
    </section>

    <section v-else-if="activeSub === 'game'" class="at-grid-2 lxr-grid">
      <GameTeammatePanel />
      <div class="at-card lxr-card">
        <div class="at-card-head">
          <h3 class="at-card-title">观战陪玩</h3>
          <span class="at-pill" :class="{ ok: Boolean(currentGame) }">{{ currentGame ? `识别中：${currentGame.name}` : "当前未在游戏" }}</span>
        </div>
        <div class="lxr-mode-row">
          <button type="button" class="wx-btn sm" :class="{ primary: gameMode === 'quiet' }" :disabled="gameBusy" @click="changeGameMode('quiet')">安静降噪</button>
          <button type="button" class="wx-btn sm" :class="{ primary: gameMode === 'companion' }" :disabled="gameBusy" @click="changeGameMode('companion')">观战吐槽</button>
          <button type="button" class="wx-btn sm" :class="{ primary: gameMode === 'coach' }" :disabled="gameBusy" @click="changeGameMode('coach')">战术搭档</button>
        </div>
        <p class="lxr-muted">
          外部联机桥接（Minecraft）：<code>{{ mineflayerUrl }}</code>（启动本地 Mineflayer 节点即可与 Partita 同服联机）
        </p>
        <div class="lxr-diary-list">
          <div v-for="g in gameCatalog" :key="g.id" class="lxr-diary-item">
            <div class="lxr-diary-meta">
              <b>{{ g.name }}</b>
              <span>{{ g.genre }}</span>
            </div>
            <p>{{ g.whyGreatForPet }}</p>
          </div>
        </div>
      </div>

      <div class="at-card lxr-card">
        <div class="at-card-head">
          <h3 class="at-card-title">9×9 五子棋</h3>
          <button type="button" class="wx-btn sm" @click="resetGomokuNow">新开一盘</button>
        </div>
        <div v-if="gomoku" class="lxr-gomoku-wrap">
          <div class="at-notice lxr-pet-say">「{{ gomoku.petLine }}」</div>
          <div class="lxr-board">
            <template v-for="(row, rIdx) in gomoku.board" :key="rIdx">
              <button
                v-for="(cell, cIdx) in row"
                :key="`${rIdx}-${cIdx}`"
                type="button"
                class="lxr-cell"
                :class="{
                  last: (gomoku.lastOwnerMove?.row === rIdx && gomoku.lastOwnerMove?.col === cIdx)
                    || (gomoku.lastPetMove?.row === rIdx && gomoku.lastPetMove?.col === cIdx),
                }"
                @click="clickGomokuCell(rIdx, cIdx)"
              >
                <span v-if="cell === 1" class="stone black"></span>
                <span v-else-if="cell === 2" class="stone white"></span>
              </button>
            </template>
          </div>
          <div class="lxr-muted" style="text-align:center">黑子 = 你 · 白子 = Partita（共 {{ gomoku.moves }} 手）</div>
        </div>
      </div>
    </section>

    <!-- 3. 手机原生实景 AR（公网可用） & VR 3D 专属具身 -->
    <section v-else class="at-grid-2 lxr-grid">
      <div class="at-card lxr-card">
        <div class="at-card-head">
          <h3 class="at-card-title">手机 AR 合影</h3>
          <button type="button" class="wx-btn sm primary" @click="openArWindow(arLocalUrl)">本机预览 /ar</button>
        </div>
        <div v-if="arAvatar" class="lxr-avatar-box">
          <div class="lxr-avatar-preview">
            <img v-if="arAvatar.hasPortrait" :src="`${API}${arAvatar.portraitUrl}`" :alt="arAvatar.label" class="lxr-thumb" />
            <div class="lxr-avatar-copy">
              <div class="lxr-spot">
                当前绑定形象：{{ arAvatar.label }}（{{ arAvatar.kind.toUpperCase() }} · {{ arAvatar.bodyForm === "chibi" ? "团子形态" : "人形形态" }}）
              </div>
              <p class="lxr-detail">
                在手机端打开「AR 实景」即可前后置合影，支持多种构图、前景遮挡与光影匹配，照片直接存相册。
              </p>
              <div class="lxr-muted" style="margin-top:4px">
                在线手机：{{ phoneArCount }} 台（当前信道：<code>{{ phoneArVia }}</code>）
              </div>
            </div>
          </div>
          <div class="lxr-chips">
            <button type="button" class="lxr-chip" :class="{ on: arAvatar.bodyForm !== 'chibi' }" @click="setBodyFormNow('humanoid')">人形（并肩/贴脸/探头）</button>
            <button type="button" class="lxr-chip" :class="{ on: arAvatar.bodyForm === 'chibi' }" @click="setBodyFormNow('chibi')">团子（自动落肩）</button>
          </div>
          <div v-if="(arAvatar.states || []).length" class="lxr-chips lxr-pose-chips">
            <span class="lxr-muted">可用姿势（{{ arAvatar.states!.length }}）：</span>
            <span v-for="st in arAvatar.states!.slice(0, 6)" :key="st" class="at-pill">{{ st }}</span>
            <span v-if="arAvatar.states!.length > 6" class="at-pill accent">+{{ arAvatar.states!.length - 6 }} 项</span>
          </div>
        </div>
        <div class="lxr-url-box">
          <div><span class="lxr-muted">桌面 / 本机快捷兜底：</span><code>{{ arLocalUrl }}</code></div>
          <div v-for="u in arLanUrls" :key="u"><span class="lxr-muted">局域网备用：</span><code>{{ u }}</code></div>
        </div>
      </div>

      <div class="at-card lxr-card">
        <div class="at-card-head">
          <h3 class="at-card-title">VRChat 联动（OSC）</h3>
          <span class="at-pill">已发 {{ oscSentCount }} 包</span>
        </div>
        <p class="lxr-detail">{{ vrModeNote || "VR 模式仅使用 3D 模型（VRM / PMX）。" }}</p>
        <div class="lxr-sublist">
          <label class="lxr-label">VR 专用 3D 绑定形象（自动过滤 Live2D / 2D）</label>
          <select v-model="vrAvatarUrl" class="tf-input lxr-input">
            <option value="">自动匹配（优先同 3D 形象，否则选首个 3D 模型）</option>
            <option v-for="opt in vrAvailable3d" :key="opt.url" :value="opt.url">
              {{ opt.label }}（{{ opt.kind.toUpperCase() }}）
            </option>
          </select>
        </div>
        <div class="lxr-osc-form">
          <label class="lxr-check"><input v-model="oscEnabled" type="checkbox" /> 启用 VRChat 实时同步</label>
          <label class="lxr-check"><input v-model="oscBidirectional" type="checkbox" /> 监听 VRChat 状态（端口 9001，自动避让原生眼动）</label>
          <label class="lxr-check"><input v-model="oscChatbox" type="checkbox" /> 同步回复到 VRChat Chatbox</label>
          <div class="lxr-gift-row">
            <input v-model="oscHost" class="tf-input lxr-input" placeholder="127.0.0.1" />
            <input v-model.number="oscPort" type="number" class="tf-input lxr-port-in" title="发送端口(9000)" />
            <input v-model.number="oscRecvPort" type="number" class="tf-input lxr-port-in" title="接收端口(9001)" />
          </div>
          <div class="lxr-mode-row">
            <button type="button" class="wx-btn sm" @click="saveOscConfig">保存配置</button>
            <button type="button" class="wx-btn sm" @click="discoverOscQueryNow">自动查找 VRChat</button>
            <button type="button" class="wx-btn sm primary" @click="testOscNow">发送测试</button>
          </div>
        </div>
        <div v-if="oscIncoming" class="lxr-muted" style="margin-top:6px">
          双向 9001：{{ oscIncoming.listening ? "监听中" : "未启动" }}
          <template v-if="oscIncoming.currentAvatarId"> · Avatar: <code>{{ oscIncoming.currentAvatarId }}</code></template>
          <template v-if="oscIncoming.eyeGazeSuppressed"> · 眼动防冲突让权中</template>
          <template v-if="oscIncoming.receivedCount"> · 已收 {{ oscIncoming.receivedCount }} 包</template>
        </div>
        <div v-if="oscNotice" class="at-notice ok" style="margin-top:6px">{{ oscNotice }}</div>
        <div class="lxr-sublist">
          <div class="lxr-label">已映射 OSC 参数</div>
          <div v-for="p in oscParams" :key="p" class="lxr-muted"><code>{{ p }}</code></div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.lxr-grid { align-items: start; }
.lxr-span-full { grid-column: 1 / -1; }
.lxr-card { display: flex; flex-direction: column; gap: 11px; }
.lxr-card-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; min-width: 0; }
.lxr-head-acts { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.lxr-preview-strip {
  display: flex; align-items: center; flex-wrap: wrap; gap: 6px;
  padding: 9px 11px; border-radius: 10px;
  background: var(--accent-soft); border: 1px solid var(--accent-border);
}
.lxr-title-group { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.lxr-muted { font-size: 0.78rem; color: var(--text-muted); }
.lxr-now-box { padding: 12px 13px; border-radius: 11px; background: var(--bg-elevated); border: 1px solid var(--border-subtle); }
.lxr-spot { font-weight: 600; color: var(--accent); margin-bottom: 4px; font-size: 0.88rem; }
.lxr-detail { margin: 0; font-size: 0.82rem; line-height: 1.56; color: var(--text-secondary); }
.lxr-gift-row, .lxr-mode-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.lxr-input { flex: 1; min-width: 140px; }
.lxr-chips { display: flex; gap: 6px; flex-wrap: wrap; }
.lxr-chip {
  padding: 4px 10px; border-radius: 999px; border: 1px solid var(--border-subtle);
  background: var(--bg-elevated); color: var(--text-secondary); font-size: 0.75rem; cursor: pointer;
  white-space: nowrap; transition: border-color 0.15s ease, background 0.15s ease, color 0.15s ease;
}
.lxr-chip:hover { border-color: var(--border-strong); color: var(--text-primary); }
.lxr-chip.on {
  background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent); font-weight: 600;
}
.lxr-sublist { display: flex; flex-direction: column; gap: 6px; margin-top: 4px; }
.lxr-label { font-size: 0.76rem; font-weight: 600; color: var(--text-secondary); }
.lxr-diary-list { display: flex; flex-direction: column; gap: 8px; max-height: 360px; overflow-y: auto; }
.lxr-diary-item { padding: 10px 12px; border-radius: 10px; background: var(--bg-elevated); border: 1px solid var(--border-subtle); }
.lxr-diary-meta { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; font-size: 0.8rem; color: var(--text-primary); margin-bottom: 4px; }
.lxr-diary-meta span { color: var(--text-muted); font-size: 0.72rem; white-space: nowrap; flex-shrink: 0; font-family: var(--font-mono); }
.lxr-diary-item p { margin: 0; font-size: 0.79rem; color: var(--text-secondary); line-height: 1.5; }

.lxr-gomoku-wrap { display: flex; flex-direction: column; align-items: center; gap: 10px; }
.lxr-pet-say { width: 100%; }
.lxr-board {
  display: grid; grid-template-columns: repeat(9, 30px); grid-template-rows: repeat(9, 30px);
  gap: 2px; padding: 8px; border-radius: 12px;
  background: color-mix(in srgb, var(--accent) 22%, #2b2218);
  border: 1px solid var(--accent-border);
}
.lxr-cell {
  width: 30px; height: 30px; border: 1px solid color-mix(in srgb, var(--accent) 28%, transparent); border-radius: 5px;
  background: rgba(255, 244, 225, 0.08); display: grid; place-items: center; cursor: pointer; padding: 0;
}
.lxr-cell.last { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
.stone { width: 20px; height: 20px; border-radius: 50%; display: block; }
.stone.black { background: radial-gradient(circle at 35% 30%, #555, #0e0f14); box-shadow: 0 2px 4px rgba(0,0,0,.45); }
.stone.white { background: radial-gradient(circle at 35% 30%, #fff, #d5d0c6); box-shadow: 0 2px 4px rgba(0,0,0,.35); }

.lxr-url-box { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-radius: 10px; background: var(--bg-elevated); border: 1px solid var(--border-subtle); font-size: 0.8rem; word-break: break-all; }
.lxr-osc-form { display: flex; flex-direction: column; gap: 8px; }
.lxr-check { display: flex; align-items: center; gap: 8px; font-size: 0.82rem; color: var(--text-primary); cursor: pointer; }
.lxr-needs { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-radius: 11px; background: var(--bg-elevated); border: 1px solid var(--border-subtle); }
.lxr-need-row { display: grid; grid-template-columns: 52px 1fr 40px; align-items: center; gap: 8px; font-size: 0.76rem; color: var(--text-secondary); }
.lxr-bar { height: 7px; border-radius: 99px; background: var(--bg-surface); border: 1px solid var(--border-subtle); overflow: hidden; }
.lxr-bar i { display: block; height: 100%; border-radius: 99px; background: var(--cta-bg); }
.lxr-avatar-box { display: flex; flex-direction: column; gap: 10px; padding: 12px; border-radius: 11px; background: var(--bg-elevated); border: 1px solid var(--border-subtle); }
.lxr-avatar-preview { display: flex; gap: 12px; align-items: center; }
.lxr-avatar-copy { min-width: 0; flex: 1; }
.lxr-pose-chips { align-items: center; }
.lxr-port-in { width: 92px; flex: 0 0 92px; }
.lxr-thumb { width: 72px; height: 72px; border-radius: 11px; object-fit: contain; background: var(--bg-surface); border: 1px solid var(--border-subtle); flex-shrink: 0; }
</style>
