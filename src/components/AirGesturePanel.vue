<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import type { BootStyle } from "./CinematicBootOverlay.vue";

const props = withDefaults(defineProps<{
  section?: "all" | "gesture" | "boot";
}>(), {
  section: "all",
});

const emit = defineEmits<{
  (e: "replay-boot", style: BootStyle, gestureOn: boolean): void;
}>();

const showGesture = computed(() => props.section === "all" || props.section === "gesture");
const showBoot = computed(() => props.section === "all" || props.section === "boot");

const BRAIN_HTTP = `http://127.0.0.1:${BRAIN_PORT}`;

const running = ref(false);
const mode = ref<"full" | "boot" | "hud" | null>(null);
const pose = ref<string>("none");
const paused = ref(false);
const previewOn = ref(false);
const modelReady = ref(false);
const lastError = ref("");
const lastActionLabel = ref("未启动");
const radialOpen = ref(false);
const airKbOpen = ref(false);
const airDraft = ref("");

const remoteProfile = ref<"browse" | "media" | "slides">("browse");
const scrollStrength = ref(1.0);
const bootAnimEnabled = ref(true);
const bootGestureEnabled = ref(false);
const bootStyle = ref<BootStyle>("astrolabe");

function profileLabelOf(p: string): string {
  if (p === "media") return "听歌切曲档";
  if (p === "slides") return "PPT 翻页档";
  return "刷剧刷网页档";
}

function poseLabelOf(p: string): string {
  switch (p) {
    case "scroll": return "双指连续滑屏";
    case "win_next": return "指右 · 下一个窗口";
    case "win_prev": return "指左 · 上一个窗口";
    case "ok_closing": return "OK · 准备关闭遥控…";
    case "play_pause": return "亮掌 · 播放/暂停";
    case "palm_ready": return "亮掌稳停中…";
    case "vol_up": return "竖拇指 · 音量 +";
    case "vol_down": return "倒拇指 · 音量 -";
    case "ready": return "已见手 · 等待挥手指令";
    default: return "待命中（举手即控）";
  }
}

const skeletonCanvas = ref<HTMLCanvasElement | null>(null);
let sse: EventSource | null = null;

const HAND_EDGES: [number, number][] = [
  [0,1],[1,2],[2,3],[3,4],
  [0,5],[5,6],[6,7],[7,8],
  [5,9],[9,10],[10,11],[11,12],
  [9,13],[13,14],[14,15],[15,16],
  [13,17],[17,18],[18,19],[19,20],[0,17],
];

const RADIAL_PRESETS = [
  { key: "play_pause", label: "播放/暂停", badge: "⏯" },
  { key: "vol_up", label: "音量 +", badge: "🔊" },
  { key: "vol_down", label: "音量 -", badge: "🔉" },
  { key: "vol_mute", label: "静音", badge: "🔇" },
  { key: "next_track", label: "下一首", badge: "⏭" },
  { key: "prev_track", label: "上一首", badge: "⏮" },
  { key: "copy", label: "复制", badge: "📋" },
  { key: "paste", label: "粘贴", badge: "📥" },
  { key: "undo", label: "撤销", badge: "↩" },
  { key: "alt_tab", label: "切窗口", badge: "⧉" },
  { key: "win_d", label: "回桌面", badge: "🖥" },
  { key: "enter", label: "回车", badge: "↵" },
  { key: "esc", label: "Esc", badge: "⎋" },
  { key: "space", label: "空格", badge: "␣" },
  { key: "pgup", label: "上一页", badge: "⇞" },
  { key: "pgdn", label: "下一页", badge: "⇟" },
];

const DEFAULT_RADIAL_SLOTS = [
  { key: "play_pause", label: "播放/暂停", badge: "⏯" },
  { key: "vol_up", label: "音量 +", badge: "🔊" },
  { key: "next_track", label: "下一首", badge: "⏭" },
  { key: "copy", label: "复制", badge: "📋" },
  { key: "paste", label: "粘贴", badge: "📥" },
  { key: "alt_tab", label: "切窗口", badge: "⧉" },
  { key: "vol_down", label: "音量 -", badge: "🔉" },
  { key: "win_d", label: "回桌面", badge: "🖥" },
];

const radialSlots = ref(DEFAULT_RADIAL_SLOTS.map((s) => ({ ...s })));
const editingRadial = ref(false);

function setRadialSlotPreset(idx: number, key: string) {
  const preset = RADIAL_PRESETS.find((p) => p.key === key);
  if (!preset || idx < 0 || idx >= 8) return;
  radialSlots.value[idx] = { ...preset };
  void savePrefs();
}

function resetRadialSlots() {
  radialSlots.value = DEFAULT_RADIAL_SLOTS.map((s) => ({ ...s }));
  void savePrefs();
}

const KB_ROWS = [
  ["1","2","3","4","5","6","7","8","9","0"],
  ["Q","W","E","R","T","Y","U","I","O","P"],
  ["A","S","D","F","G","H","J","K","L"],
  ["Z","X","C","V","B","N","M"],
];

async function refreshStatus() {
  try {
    const r = await fetch(`${BRAIN_HTTP}/api/air-gesture/status`);
    const j = await r.json();
    running.value = Boolean(j.running);
    mode.value = j.mode ?? null;
    pose.value = typeof j.pose === "string" ? j.pose : "none";
    paused.value = Boolean(j.paused);
    previewOn.value = Boolean(j.preview);
    modelReady.value = Boolean(j.modelReady);
    lastError.value = j.lastError || "";
    if (j.prefs) {
      bootAnimEnabled.value = j.prefs.bootAnimEnabled !== false;
      bootGestureEnabled.value = Boolean(j.prefs.bootGestureEnabled);
      bootStyle.value = j.prefs.bootStyle || "astrolabe";
      remoteProfile.value = j.prefs.remoteProfile === "media" || j.prefs.remoteProfile === "slides" ? j.prefs.remoteProfile : "browse";
      if (typeof j.prefs.scrollStrength === "number" && Number.isFinite(j.prefs.scrollStrength)) {
        scrollStrength.value = j.prefs.scrollStrength;
      }
      if (Array.isArray(j.prefs.radialSlots) && j.prefs.radialSlots.length === 8) {
        radialSlots.value = j.prefs.radialSlots.map((s: { key?: string; label?: string; badge?: string }) => ({
          key: String(s.key || "play_pause"),
          label: String(s.label || "快捷"),
          badge: String(s.badge || "✦"),
        }));
      }
      try {
        localStorage.setItem("partita.boot.enabled", bootAnimEnabled.value ? "1" : "0");
        localStorage.setItem("partita.boot.style", bootStyle.value);
        localStorage.setItem("partita.boot.gesture", bootGestureEnabled.value ? "1" : "0");
      } catch {  }
    }
    if (running.value) {
      lastActionLabel.value = `${poseLabelOf(pose.value)} · ${profileLabelOf(remoteProfile.value)}`;
    }
  } catch {  }
}

async function startGesture(targetMode: "full" | "hud") {
  lastError.value = "";
  lastActionLabel.value = "正在启动手势识别…";
  try {
    const r = await fetch(`${BRAIN_HTTP}/api/air-gesture/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: targetMode, preview: previewOn.value }),
    });
    const j = await r.json();
    running.value = Boolean(j.running);
    mode.value = j.mode ?? null;
    lastError.value = j.lastError || "";
    ensureSse();
  } catch (e) {
    lastError.value = e instanceof Error ? e.message : String(e);
  }
}

async function stopGesture() {
  await fetch(`${BRAIN_HTTP}/api/air-gesture/stop`, { method: "POST" }).catch(() => {});
  running.value = false;
  mode.value = null;
  paused.value = false;
  lastActionLabel.value = "已停止，摄像头已释放";
  clearSkeleton();
}

async function togglePreview() {
  previewOn.value = !previewOn.value;
  if (running.value) {
    await fetch(`${BRAIN_HTTP}/api/air-gesture/mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preview: previewOn.value }),
    }).catch(() => {});
  }
  if (!previewOn.value) clearSkeleton();
}

async function savePrefs() {
  try {
    localStorage.setItem("partita.boot.enabled", bootAnimEnabled.value ? "1" : "0");
    localStorage.setItem("partita.boot.style", bootStyle.value);
    localStorage.setItem("partita.boot.gesture", bootGestureEnabled.value ? "1" : "0");
  } catch {  }
  await fetch(`${BRAIN_HTTP}/api/air-gesture/prefs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      bootAnimEnabled: bootAnimEnabled.value,
      bootGestureEnabled: bootGestureEnabled.value,
      bootStyle: bootStyle.value,
      remoteProfile: remoteProfile.value,
      scrollStrength: Number(scrollStrength.value),
      radialSlots: radialSlots.value,
    }),
  }).catch(() => {});
}

async function sendKey(name: string, label?: string) {
  await fetch(`${BRAIN_HTTP}/api/air-gesture/input`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: name }),
  }).catch(() => {});
  lastActionLabel.value = `已发送按键：${label || name}`;
}

async function sendText(text: string) {
  if (!text) return;
  await fetch(`${BRAIN_HTTP}/api/air-gesture/input`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ typeText: text }),
  }).catch(() => {});
  lastActionLabel.value = `已输入：${text}`;
}

function clearSkeleton() {
  const c = skeletonCanvas.value;
  if (!c) return;
  const ctx = c.getContext("2d");
  if (ctx) ctx.clearRect(0, 0, c.width, c.height);
}

function drawSkeleton(pts?: number[][], isPinch?: boolean) {
  const c = skeletonCanvas.value;
  if (!c) return;
  const ctx = c.getContext("2d");
  if (!ctx) return;
  const w = c.width, h = c.height;
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = "rgba(217,168,108,0.22)";
  ctx.setLineDash([4, 4]);
  ctx.strokeRect(w * 0.18, h * 0.16, w * 0.64, h * 0.62);
  ctx.setLineDash([]);
  if (!pts || pts.length < 21) return;

  ctx.strokeStyle = isPinch ? "#63B8A6" : "rgba(217,168,108,0.82)";
  ctx.lineWidth = 2;
  for (const [a, b] of HAND_EDGES) {
    ctx.beginPath();
    ctx.moveTo(pts[a][0] * w, pts[a][1] * h);
    ctx.lineTo(pts[b][0] * w, pts[b][1] * h);
    ctx.stroke();
  }
  for (let i = 0; i < pts.length; i++) {
    const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
    ctx.fillStyle = i === 8 ? "#FFF4D8" : isTip ? "#63B8A6" : "#D9A86C";
    ctx.beginPath();
    ctx.arc(pts[i][0] * w, pts[i][1] * h, isTip ? 4.2 : 2.6, 0, Math.PI * 2);
    ctx.fill();
  }
}

function ensureSse() {
  if (sse) return;
  try {
    sse = new EventSource(`${BRAIN_HTTP}/api/air-gesture/stream`);
    sse.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.event === "ready") {
          running.value = true;
          mode.value = msg.mode;
          lastActionLabel.value = `隔空手势已就绪 · ${profileLabelOf(remoteProfile.value)}`;
        } else if (msg.event === "stopped") {
          running.value = false;
          mode.value = null;
          pose.value = "none";
          paused.value = false;
          clearSkeleton();
        } else if (msg.event === "action") {
          lastActionLabel.value = `已执行：${msg.label || msg.action}（${profileLabelOf(remoteProfile.value)}）`;
        } else if (msg.event === "pose") {
          pose.value = String(msg.pose || "none");
          lastActionLabel.value = `${poseLabelOf(pose.value)} · ${profileLabelOf(remoteProfile.value)}`;
        } else if (msg.event === "clutch") {
          paused.value = Boolean(msg.paused);
          lastActionLabel.value = paused.value ? "握拳离合中（自由回手）" : "隔空光标已恢复";
        } else if (msg.event === "prefs" && Array.isArray(msg.prefs?.radialSlots) && msg.prefs.radialSlots.length === 8) {
          radialSlots.value = msg.prefs.radialSlots;
        } else if (msg.event === "radial_toggle") {
          radialOpen.value = !radialOpen.value;
          lastActionLabel.value = radialOpen.value ? "已打开快捷轮盘" : "已收起快捷轮盘";
        } else if (msg.event === "swipe") {
          lastActionLabel.value = msg.dir === "right" ? "右挥（切歌/切屏）" : "左挥";
        } else if (msg.event === "click") {
          lastActionLabel.value = msg.button === "right" ? "右键" : (msg.down ? "左键按下" : "左键松开");
        } else if (msg.event === "error") {
          lastError.value = msg.message || "手势引擎异常";
        } else if (msg.event === "landmarks") {
          drawSkeleton(msg.hand ? msg.pts : undefined, Boolean(msg.pinch));
        }
      } catch {  }
    };
  } catch {  }
}

onMounted(() => {
  void refreshStatus();
  if (showGesture.value) ensureSse();
});

onBeforeUnmount(() => {
  if (sse) { sse.close(); sse = null; }
});
</script>

<template>
  <section class="at-card air-card">
    <template v-if="showGesture">
      <div class="at-card-head">
        <h3 class="at-card-title">隔空手势控制{{ showBoot ? "与开机动画" : "" }}</h3>
        <div class="wx-head-actions">
          <span class="at-pill" :class="{ ok: running && !paused, warn: paused }">
            {{ running ? (paused ? '已暂停' : mode === 'hud' ? '仅预览' : '运行中') : '待机' }}
          </span>
          <button class="wx-btn sm" @click="refreshStatus">刷新</button>
        </div>
      </div>

      <p class="at-card-desc">
        适合远距离看剧或浏览时使用，不抢占鼠标。双指上下移动翻页，食指左右指切换窗口，张开手掌停顿播放/暂停，竖起或倒扣拇指调音量，比 OK 停顿关闭。
      </p>

      <div class="air-actions">
        <button v-if="!running" class="wx-btn primary" @click="startGesture('full')">启动隔空手势</button>
        <button v-if="!running" class="wx-btn" @click="startGesture('hud')">仅手势预览（不发按键）</button>
        <button v-if="running" class="wx-btn danger" @click="stopGesture">停止并释放摄像头</button>
        <button class="wx-btn" @click="togglePreview">{{ previewOn ? '关闭骨架预览' : '开启骨架预览' }}</button>
        <button class="wx-btn" @click="radialOpen = !radialOpen">{{ radialOpen ? '收起快捷轮盘' : '展开快捷轮盘' }}</button>
        <button class="wx-btn" @click="airKbOpen = !airKbOpen">{{ airKbOpen ? '收起隔空键盘' : '展开隔空键盘' }}</button>
      </div>

      <div class="air-tune-row">
        <div class="boot-style-pills">
          <button class="wx-btn sm" :class="{ primary: remoteProfile === 'browse' }" @click="remoteProfile = 'browse'; savePrefs()">刷剧刷网页（滚轮翻页）</button>
          <button class="wx-btn sm" :class="{ primary: remoteProfile === 'media' }" @click="remoteProfile = 'media'; savePrefs()">听歌影音（左右切歌）</button>
          <button class="wx-btn sm" :class="{ primary: remoteProfile === 'slides' }" @click="remoteProfile = 'slides'; savePrefs()">PPT / 文档翻页</button>
        </div>
        <label class="air-sens-wrap">
          <span>翻页幅度 {{ scrollStrength.toFixed(2) }}×</span>
          <input type="range" min="0.5" max="2.0" step="0.1" v-model.number="scrollStrength" @change="savePrefs" />
        </label>
      </div>

      <div class="air-status-line">
        <span>{{ lastActionLabel }}</span>
        <span v-if="!modelReady" class="air-warn">（首次启动会自动下载 7.8MB 手部模型）</span>
        <span v-if="lastError" class="air-err">{{ lastError }}</span>
      </div>

      <div v-if="previewOn" class="air-skeleton-wrap">
        <canvas ref="skeletonCanvas" width="380" height="214" class="air-skeleton-canvas" />
        <div class="air-legend">
          <span>双指上下 = 翻页</span>
          <span>食指左右 = 切窗口</span>
          <span>张掌停顿 = 播放/暂停</span>
          <span>竖/倒拇指 = 调音量</span>
          <span>OK 手势 = 关闭</span>
        </div>
      </div>

      <div v-if="radialOpen" class="air-radial-box">
        <div class="air-subhead air-radial-head">
          <span>快捷轮盘（与桌宠悬浮轮盘同步）</span>
          <div class="air-radial-tools">
            <button class="wx-btn sm" @click="editingRadial = !editingRadial">{{ editingRadial ? '完成编辑' : '编辑按键' }}</button>
            <button v-if="editingRadial" class="wx-btn sm" @click="resetRadialSlots">恢复默认</button>
          </div>
        </div>
        <div class="air-radial-grid">
          <div v-for="(act, idx) in radialSlots" :key="`${idx}-${act.key}`" class="air-tile-wrap">
            <button class="air-tile" @click="sendKey(act.key, act.label)">
              <span class="air-ico">{{ act.badge }}</span>
              <span>{{ act.label }}</span>
            </button>
            <select
              v-if="editingRadial"
              class="air-slot-select"
              :value="act.key"
              @change="setRadialSlotPreset(idx, ($event.target as HTMLSelectElement).value)"
            >
              <option v-for="p in RADIAL_PRESETS" :key="p.key" :value="p.key">{{ p.badge }} {{ p.label }}</option>
            </select>
          </div>
        </div>
      </div>

      <div v-if="airKbOpen" class="air-kb-box">
        <div class="air-subhead">快捷键盘（适合短词与快捷键，长文建议用语音听写）</div>
        <div class="air-kb-draft">
          <input v-model="airDraft" placeholder="输入文字后发送…" />
          <button class="wx-btn sm primary" @click="sendText(airDraft); airDraft = ''">发送</button>
        </div>
        <div v-for="(row, rIdx) in KB_ROWS" :key="rIdx" class="air-kb-row">
          <button v-for="k in row" :key="k" class="air-key" @click="sendText(k.toLowerCase())">{{ k }}</button>
        </div>
        <div class="air-kb-row air-kb-fn">
          <button class="air-key wide" @click="sendKey('esc', 'Esc')">Esc</button>
          <button class="air-key wide" @click="sendKey('tab', 'Tab')">Tab</button>
          <button class="air-key space" @click="sendKey('space', '空格')">Space</button>
          <button class="air-key wide" @click="sendKey('backspace', '退格')">⌫ 退格</button>
          <button class="air-key wide primary" @click="sendKey('enter', '回车')">↵ Enter</button>
        </div>
      </div>
    </template>

    <!-- 开机动画配置 -->
    <div v-if="showBoot" :class="showGesture ? 'boot-cfg-box' : ''">
      <div v-if="!showGesture" class="at-card-head" style="margin-bottom:8px">
        <h3 class="at-card-title">开机动画</h3>
        <span class="at-pill">{{ bootAnimEnabled ? '已启用' : '已关闭' }}</span>
      </div>
      <div v-else class="air-subhead">开机动画</div>
      <p v-if="!showGesture" class="at-card-desc" style="margin-bottom:10px">
        控制台、桌宠与副屏共用开机动画，播完自动释放资源。隔空手势已移至「连接 → 视觉与手势」。
      </p>
      <div class="boot-cfg-row">
        <label class="boot-chk">
          <input type="checkbox" v-model="bootAnimEnabled" @change="savePrefs" />
          <span>启用开机动画（控制台 / 桌宠 / 副屏）</span>
        </label>
        <label class="boot-chk">
          <input type="checkbox" v-model="bootGestureEnabled" @change="savePrefs" />
          <span>开机时允许手势跳过（挥手跳过，捏合快进）</span>
        </label>
      </div>
      <div class="boot-cfg-row">
        <div class="boot-style-pills">
          <button class="wx-btn sm" :class="{ primary: bootStyle === 'astrolabe' }" @click="bootStyle = 'astrolabe'; savePrefs()">暖铜</button>
          <button class="wx-btn sm" :class="{ primary: bootStyle === 'cyber' }" @click="bootStyle = 'cyber'; savePrefs()">青蓝</button>
          <button class="wx-btn sm" :class="{ primary: bootStyle === 'celestial' }" @click="bootStyle = 'celestial'; savePrefs()">青瓷</button>
        </div>
        <button class="wx-btn sm primary" @click="emit('replay-boot', bootStyle, bootGestureEnabled)">预览开机动画</button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.air-card { display: flex; flex-direction: column; gap: 12px; }
.air-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.air-tune-row {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px;
  padding: 9px 12px; border-radius: 10px;
  background: var(--bg-elevated); border: 1px solid var(--border-subtle);
}
.air-sens-wrap { display: inline-flex; align-items: center; gap: 8px; font-size: 0.78rem; color: var(--text-secondary); }
.air-sens-wrap input[type="range"] { width: 120px; accent-color: var(--accent); }
.air-status-line { font-size: 0.8rem; color: var(--text-secondary); display: flex; flex-wrap: wrap; gap: 10px; }
.air-warn { color: var(--status-warn); }
.air-err { color: var(--status-err); }
.air-skeleton-wrap {
  display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 10px; border-radius: 12px;
  background: var(--bg-elevated); border: 1px solid var(--accent-border);
}
.air-skeleton-canvas { width: 100%; max-width: 380px; height: auto; border-radius: 8px; background: #090b10; }
.air-legend { display: flex; flex-wrap: wrap; gap: 12px; font-size: 0.74rem; color: var(--text-muted); }
.air-subhead { font-size: 0.8rem; font-weight: 600; color: var(--accent); margin-bottom: 8px; }
.air-radial-box, .air-kb-box, .boot-cfg-box {
  padding: 12px 14px; border-radius: 12px;
  background: var(--bg-elevated); border: 1px solid var(--border-subtle);
}
.air-radial-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.air-radial-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.air-radial-tools { display: flex; gap: 6px; }
.air-tile-wrap { display: flex; flex-direction: column; gap: 4px; }
.air-slot-select {
  width: 100%; padding: 4px 7px; border-radius: 7px;
  border: 1px solid var(--border-subtle); background: var(--bg-input); color: var(--text-primary); font-size: 0.72rem;
}
.air-tile {
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
  padding: 12px 6px; border-radius: 11px;
  border: 1px solid var(--accent-border); background: var(--accent-soft); color: var(--text-primary);
  cursor: pointer; font-size: 0.78rem; font-weight: 550;
  transition: transform 0.14s ease, background 0.14s ease;
}
.air-tile:hover { transform: translateY(-1px); background: color-mix(in srgb, var(--accent) 22%, transparent); }
.air-ico { font-size: 1.15rem; }
.air-kb-draft { display: flex; gap: 8px; margin-bottom: 8px; }
.air-kb-draft input {
  flex: 1; padding: 6px 10px; border-radius: 8px;
  border: 1px solid var(--border-subtle); background: var(--bg-input); color: var(--text-primary);
}
.air-kb-row { display: flex; justify-content: center; gap: 5px; margin-bottom: 5px; flex-wrap: wrap; }
.air-key {
  min-width: 34px; height: 38px; border-radius: 8px;
  border: 1px solid var(--border-subtle); background: var(--bg-surface); color: var(--text-primary);
  font-weight: 600; cursor: pointer; font-size: 0.84rem;
}
.air-key:hover { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent); }
.air-key.wide { padding: 0 12px; }
.air-key.space { flex: 1; max-width: 180px; }
.air-key.primary { background: var(--cta-bg); color: var(--cta-ink); border-color: transparent; }
.boot-cfg-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-top: 8px; }
.boot-chk { display: inline-flex; align-items: center; gap: 6px; font-size: 0.82rem; color: var(--text-primary); cursor: pointer; }
.boot-style-pills { display: flex; gap: 6px; flex-wrap: wrap; }
</style>
