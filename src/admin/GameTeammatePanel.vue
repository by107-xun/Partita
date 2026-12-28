<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";

const API = `http://127.0.0.1:${BRAIN_PORT}/api/game-teammate`;

interface DetectedGame {
  id: string;
  name: string;
  englishName: string;
  recommendedAdapter: "stardew_smapi" | "minecraft_mineflayer";
  supportedAdapters: ("stardew_smapi" | "minecraft_mineflayer")[];
  installed: boolean;
  aiReady: boolean;
  autoInstallable: boolean;
  installPath?: string;
  smapiInstalled?: boolean;
  smapiBridgeInstalled?: boolean;
  mcPluginInstalled?: boolean;
  cpuTier: "ultra_low" | "low" | "medium";
  note: string;
}

interface DiscoveredBlueprint {
  gameId: string;
  gameName: string;
  protocol: string;
  repoUrl?: string;
  installHint: string;
  summary: string;
  autoInstallable: boolean;
  discoveredAt: number;
}

interface EnvStatus {
  dotnetInstalled: boolean;
  nodeAvailable: boolean;
  npmAvailable: boolean;
  stardewPath: string;
  smapiInstalled: boolean;
  smapiBridgeInstalled: boolean;
  minecraftLauncherPath: string;
  minecraftPluginInstalled: boolean;
  detectedGames: DetectedGame[];
  discoveredGames: DiscoveredBlueprint[];
  checkedAt: number;
}

interface RuntimeState {
  state: "idle" | "preparing" | "connecting" | "playing" | "paused" | "error";
  adapterId: "stardew_smapi" | "minecraft_mineflayer" | null;
  gameId: string;
  gameName: string;
  currentOrder: { kind: string; label: string; issuedBy: string } | null;
  fastBrainHz: number;
  fastTicks: number;
  slowBrainCalls: number;
  dryRun: boolean;
  connected: boolean;
  prepareStage?: string;
  prepareProgress?: number;
  lastObservation: {
    location?: string;
    timeText?: string;
    playerHp?: number;
    playerMaxHp?: number;
    playerEnergy?: number;
    playerMaxEnergy?: number;
    foodLevel?: number;
    inventoryBrief?: string;
  } | null;
  lastCommandSummary: string;
  lastVoiceLine: string;
  lastError: string;
}

const env = ref<EnvStatus | null>(null);
const rt = ref<RuntimeState | null>(null);
const busy = ref(false);
const notice = ref("");
const selectedGameId = ref("stardew_valley");
const discoverInput = ref("");
const customOrderInput = ref("");
let es: EventSource | null = null;

const isActive = computed(() => {
  const st = rt.value?.state;
  return st === "preparing" || st === "playing" || st === "paused" || st === "connecting";
});

const selectedGame = computed(() =>
  env.value?.detectedGames.find((g) => g.id === selectedGameId.value) ?? env.value?.detectedGames[0] ?? null,
);

const quickOrders = computed(() => {
  if (rt.value?.gameId === "minecraft" || selectedGameId.value === "minecraft") {
    return [
      { kind: "auto_play", label: "自主生存协作" },
      { kind: "follow_player", label: "跟着我" },
      { kind: "chop_wood", label: "砍树集木" },
      { kind: "mine_support", label: "挖矿打怪" },
      { kind: "explore", label: "周边探索" },
      { kind: "sleep", label: "上床睡觉" },
      { kind: "wait_here", label: "停下待命" },
    ];
  }
  return [
    { kind: "auto_play", label: "自主打理农场" },
    { kind: "follow_player", label: "跟着我" },
    { kind: "clear_farm", label: "清理农场" },
    { kind: "water_crops", label: "自动浇水" },
    { kind: "harvest_crops", label: "收菜" },
    { kind: "chop_wood", label: "砍树" },
    { kind: "fish", label: "去钓鱼" },
    { kind: "mine_support", label: "下矿掩护" },
    { kind: "wait_here", label: "原地待命" },
  ];
});

function pickGame(g: DetectedGame) {
  selectedGameId.value = g.id;
}

async function fetchEnv(force = false) {
  try {
    const r = await fetch(`${API}/env${force ? "?force=1" : ""}`);
    const j = (await r.json()) as { ok?: boolean; env?: EnvStatus };
    if (j?.env) {
      env.value = j.env;
      if (!j.env.detectedGames.some((g) => g.id === selectedGameId.value) && j.env.detectedGames[0]) {
        selectedGameId.value = j.env.detectedGames[0].id;
      }
    }
  } catch {  }
}

async function fetchState() {
  try {
    const r = await fetch(`${API}/state`);
    const j = (await r.json()) as { ok?: boolean; state?: RuntimeState };
    if (j?.state) rt.value = j.state;
  } catch {  }
}

let esReconnectTimer: number | null = null;
let gtUnmounted = false;

function connectStream() {
  if (gtUnmounted) return;
  if (esReconnectTimer) { window.clearTimeout(esReconnectTimer); esReconnectTimer = null; }
  es?.close();
  try {
    es = new EventSource(`${API}/stream`);
    es.onmessage = (ev) => {
      try { rt.value = JSON.parse(ev.data) as RuntimeState; } catch {  }
    };
    es.onerror = () => {
      es?.close();
      es = null;
      if (!gtUnmounted && !esReconnectTimer) {
        esReconnectTimer = window.setTimeout(() => { esReconnectTimer = null; connectStream(); }, 3000);
      }
    };
  } catch {  }
}

async function startOrPrepareGame() {
  if (busy.value) return;
  busy.value = true;
  notice.value = "";
  try {
    const g = selectedGame.value;
    const r = await fetch(`${API}/prepare`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gameId: g?.id || selectedGameId.value,
        gameName: g?.name || "星露谷物语",
        adapterId: "auto",
        autoLaunch: true,
      }),
    });
    const j = (await r.json()) as { ok?: boolean; detail?: string; state?: RuntimeState };
    if (j.state) rt.value = j.state;
    notice.value = j.detail || "";
    void fetchEnv(true);
  } finally {
    busy.value = false;
  }
}

async function discoverNewGame() {
  const name = discoverInput.value.trim();
  if (!name || busy.value) return;
  busy.value = true;
  notice.value = "";
  try {
    const r = await fetch(`${API}/discover`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gameName: name }),
    });
    const j = (await r.json()) as { detail?: string; state?: RuntimeState };
    if (j.state) rt.value = j.state;
    notice.value = j.detail || "";
    discoverInput.value = "";
    window.setTimeout(() => void fetchEnv(true), 4000);
  } finally {
    busy.value = false;
  }
}

async function postSimple(path: "pause" | "resume" | "stop") {
  if (busy.value) return;
  busy.value = true;
  try {
    const r = await fetch(`${API}/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const j = (await r.json()) as { detail?: string; state?: RuntimeState };
    if (j.state) rt.value = j.state;
    if (j.detail) notice.value = j.detail;
  } finally {
    busy.value = false;
  }
}

async function sendOrder(kind: string, label: string) {
  try {
    const r = await fetch(`${API}/order`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, label }),
    });
    const j = (await r.json()) as { detail?: string; state?: RuntimeState };
    if (j.state) rt.value = j.state;
    if (j.detail) notice.value = j.detail;
  } catch {  }
}

async function sendFreeformOrder() {
  const text = customOrderInput.value.trim();
  if (!text) return;
  try {
    const r = await fetch(`${API}/order`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    const j = (await r.json()) as { detail?: string; state?: RuntimeState };
    if (j.state) rt.value = j.state;
    if (j.detail) notice.value = j.detail;
    customOrderInput.value = "";
  } catch {  }
}

onMounted(() => {
  void fetchEnv();
  void fetchState();
  connectStream();
});

onUnmounted(() => {
  gtUnmounted = true;
  if (esReconnectTimer) { window.clearTimeout(esReconnectTimer); esReconnectTimer = null; }
  es?.close();
  es = null;
});
</script>

<template>
  <section class="at-card gt-card">
    <div class="at-card-head">
      <div class="gt-head-copy">
        <h3 class="at-card-title"><UiIcon name="sparkles" :size="15" /> 联机游戏队友</h3>
        <p class="gt-sub">
          说出「一起来玩星露谷 / MC」即可自动准备环境并进入联机；局内可语音指挥或喊「停吧」立即暂停。不支持反作弊竞技网游。
        </p>
      </div>
      <button type="button" class="wx-btn sm" @click="fetchEnv(true)">
        <UiIcon name="refresh" :size="13" /> 刷新环境
      </button>
    </div>

    <div v-if="env" class="gt-games">
      <button
        v-for="g in env.detectedGames"
        :key="g.id"
        type="button"
        class="gt-game-chip"
        :class="{ on: selectedGameId === g.id, installed: g.aiReady }"
        @click="pickGame(g)"
      >
        <span class="gt-game-name">{{ g.name }}</span>
        <span class="at-pill" :class="g.aiReady ? 'ok' : 'warn'">
          {{ g.aiReady ? "AI 能力就绪" : "可自动准备安装" }}
        </span>
      </button>
    </div>

    <div v-if="selectedGame" class="gt-adapter-bar">
      <p class="gt-note">{{ selectedGame.note }}</p>
      <div v-if="env" class="gt-env-row">
        <template v-if="selectedGame.id === 'stardew_valley'">
          <span class="gt-dot" :class="env.smapiInstalled ? 'ok' : 'warn'" />
          <span>SMAPI：{{ env.smapiInstalled ? "已就绪" : "未装" }}</span>
          <span class="gt-sep">·</span>
          <span class="gt-dot" :class="env.smapiBridgeInstalled ? 'ok' : 'warn'" />
          <span>星露谷联机插件：{{ env.smapiBridgeInstalled ? "已就绪" : "未装" }}</span>
        </template>
        <template v-else-if="selectedGame.id === 'minecraft'">
          <span class="gt-dot" :class="env.minecraftPluginInstalled ? 'ok' : 'warn'" />
          <span>Mineflayer 联机能力：{{ env.minecraftPluginInstalled ? "已装好（隔离目录）" : "未装（点击或语音开玩将自动下载安装）" }}</span>
          <span class="gt-sep">·</span>
          <span class="gt-dot" :class="env.minecraftLauncherPath ? 'ok' : 'warn'" />
          <span>启动器：{{ env.minecraftLauncherPath ? "已检测到" : "手动打开后点「对局域网开放」即可自动进服" }}</span>
        </template>
      </div>
    </div>

    <!-- 3. 准备 / 启动 / 暂停 / 退出 + 实时进度 -->
    <div class="gt-ctrl-row">
      <button
        v-if="!isActive"
        type="button"
        class="wx-btn sm primary"
        :disabled="busy"
        @click="startOrPrepareGame"
      >
        {{
          busy
            ? "准备中…"
            : selectedGame?.aiReady
              ? `准备并拉起「${selectedGame.name}」一起玩`
              : `自动安装并准备「${selectedGame?.name || "联机"}」`
        }}
      </button>
      <template v-else>
        <button v-if="rt?.state === 'playing'" type="button" class="wx-btn sm" :disabled="busy" @click="postSimple('pause')">
          暂停行动
        </button>
        <button v-else-if="rt?.state === 'paused'" type="button" class="wx-btn sm primary" :disabled="busy" @click="postSimple('resume')">
          恢复自主协作
        </button>
        <button type="button" class="wx-btn sm danger" :disabled="busy" @click="postSimple('stop')">
          退出队友模式
        </button>
      </template>

      <div v-if="rt && isActive" class="at-pill" :class="rt.connected ? 'ok' : 'warn'">
        <span class="at-dot" />
        <span>
          {{ rt.gameName }} ·
          {{ rt.state === "preparing" ? `准备中 ${rt.prepareProgress ?? 0}%` : (rt.currentOrder?.label || "自主行动") }}
        </span>
      </div>
    </div>

    <!-- 准备进度条 -->
    <div v-if="rt?.state === 'preparing'" class="gt-progress-wrap">
      <div class="gt-progress-bar">
        <div class="gt-progress-fill" :style="{ width: `${rt.prepareProgress ?? 20}%` }" />
      </div>
      <span class="gt-progress-text">{{ rt.prepareStage || "正在准备联机环境…" }}</span>
    </div>

    <!-- 4. 局内一键分工 + 模糊自然语言目标 -->
    <div v-if="isActive && rt?.state !== 'preparing'" class="gt-orders">
      <span class="gt-orders-label">快捷分工：</span>
      <button
        v-for="o in quickOrders"
        :key="o.kind"
        type="button"
        class="gt-order-btn"
        :class="{ active: rt?.currentOrder?.kind === o.kind }"
        @click="sendOrder(o.kind, o.label)"
      >
        {{ o.label }}
      </button>
    </div>

    <div v-if="isActive && rt?.state !== 'preparing'" class="gt-input-row">
      <input
        v-model="customOrderInput"
        type="text"
        class="tf-input gt-input"
        placeholder="输入任意模糊目标（如：门口太乱收拾一下然后去钓鱼 / 先撸点木头做工具）…"
        @keyup.enter="sendFreeformOrder"
      />
      <button type="button" class="wx-btn sm" @click="sendFreeformOrder">下达目标</button>
    </div>

    <!-- 5. 扩展接入新合作游戏（自动发现开源 AI 操作方案） -->
    <div class="gt-discover-box">
      <div class="gt-input-row">
        <input
          v-model="discoverInput"
          type="text"
          class="tf-input gt-input"
          placeholder="想扩展接入其他合作游戏？（如：泰拉瑞亚 / 饥荒联机版 / 异星工厂，自动查开源 AI 方案）"
          @keyup.enter="discoverNewGame"
        />
        <button type="button" class="wx-btn sm" :disabled="busy || !discoverInput.trim()" @click="discoverNewGame">
          检索接入方案
        </button>
      </div>
      <div v-if="env?.discoveredGames?.length" class="gt-discovered-list">
        <div v-for="bp in env.discoveredGames.slice(0, 4)" :key="bp.gameId" class="gt-bp-item">
          <strong>{{ bp.gameName }}</strong>
          <span class="at-pill accent">{{ bp.protocol }}</span>
          <span class="gt-bp-sum">{{ bp.summary }}</span>
        </div>
      </div>
    </div>

    <div v-if="rt?.lastCommandSummary || notice" class="at-notice">
      <UiIcon name="info" :size="14" />
      <span>
        {{ rt?.lastCommandSummary || notice }}
        <span v-if="rt?.lastObservation?.timeText" class="gt-obs-meta">
          · {{ rt.lastObservation.location }} · {{ rt.lastObservation.timeText }}
        </span>
      </span>
    </div>
  </section>
</template>

<style scoped>
.gt-card {
  grid-column: 1 / -1;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.gt-head-copy {
  min-width: 0;
  flex: 1;
}
.gt-sub {
  margin: 4px 0 0;
  font-size: 0.79rem;
  line-height: 1.5;
  color: var(--text-secondary);
}
.gt-games {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.gt-game-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-primary);
  cursor: pointer;
  font-size: 0.84rem;
  font-weight: 550;
  transition: border-color 0.16s ease, background 0.16s ease;
}
.gt-game-chip:hover {
  border-color: var(--border-strong);
  background: var(--bg-hover);
}
.gt-game-chip.on {
  border-color: var(--accent-border);
  background: var(--accent-soft);
}
.gt-adapter-bar {
  padding: 12px 14px;
  border-radius: 11px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.gt-note {
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.5;
  color: var(--text-primary);
}
.gt-env-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 0.78rem;
  color: var(--text-secondary);
}
.gt-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  display: inline-block;
}
.gt-dot.ok { background: var(--status-ok); }
.gt-dot.warn { background: var(--status-warn); }
.gt-sep { color: var(--text-muted); }
.gt-ctrl-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.gt-progress-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.gt-progress-bar {
  height: 6px;
  border-radius: 999px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  overflow: hidden;
}
.gt-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), var(--status-ok));
  transition: width 0.3s ease;
}
.gt-progress-text {
  font-size: 0.78rem;
  color: var(--status-warn);
}
.gt-orders {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px;
}
.gt-orders-label {
  font-size: 0.78rem;
  color: var(--text-muted);
}
.gt-order-btn {
  padding: 5px 11px;
  border-radius: var(--radius-ctl);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-size: 0.78rem;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.gt-order-btn:hover {
  border-color: var(--border-strong);
  background: var(--bg-hover);
}
.gt-order-btn.active {
  border-color: color-mix(in srgb, var(--status-ok) 50%, transparent);
  background: color-mix(in srgb, var(--status-ok) 14%, transparent);
  color: var(--status-ok);
  font-weight: 600;
}
.gt-input-row {
  display: flex;
  gap: 8px;
  align-items: center;
}
.gt-input {
  flex: 1;
  min-width: 0;
}
.gt-discover-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}
.gt-discovered-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.gt-bp-item {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  font-size: 0.78rem;
  color: var(--text-primary);
}
.gt-bp-sum {
  color: var(--text-secondary);
}
.gt-obs-meta {
  color: var(--accent);
}
</style>
