<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import {
  BRAIN_PORT,
  TTS_REF_SLOT_LABELS,
  TTS_REF_SLOTS,
  VOICES,
  type ClientToServer,
  type CloudTtsProvider,
  type EmotionKey,
  type LocalOpenAiTtsConfig,
  type ServerToClient,
  type SovitsInstallState,
  type SovitsStatus,
  type TtsConfig,
  type TtsEngine,
  type TtsRefSlot,
} from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";

const props = defineProps<{ connected: boolean; active: boolean }>();
const emit = defineEmits<{ send: [msg: ClientToServer] }>();

function wsSend(msg: ClientToServer) { emit("send", msg); }

const ttsConfig = ref<TtsConfig | null>(null);
const ttsPreviewBusy = ref(false);
const previewText = ref("");
const previewEmotion = ref<EmotionKey>("neutral");
const TEXT_LANGS = [{ v: "zh", label: "中文" }, { v: "en", label: "英文" }, { v: "ja", label: "日文" }, { v: "auto", label: "自动/中英混" }];
const EMO_OPTIONS: { v: EmotionKey; label: string }[] = [
  { v: "neutral", label: "平静" }, { v: "happy", label: "开心" }, { v: "surprised", label: "惊讶" }, { v: "curious", label: "疑惑/好奇" }, { v: "sad", label: "难过" },
];
let previewAudioEl: HTMLAudioElement | null = null;

const ttsEngine = computed(() => ttsConfig.value?.engine ?? "msedge");
const sovitsCfg = computed(() => ttsConfig.value?.sovits ?? null);
const localOpenAiCfg = computed(() => ttsConfig.value?.localOpenAi ?? null);
const localTtsHealthBusy = ref(false);
const localTtsHealthNote = ref("");
interface VoiceModelReadinessItem {
  id: string;
  name: string;
  role: string;
  tier: "core" | "optional";
  approxSizeMb: number;
  installed: boolean;
  sizeMb: number;
}
interface VoiceModelsReadinessView {
  readyCore: number;
  totalCore: number;
  readyAll: number;
  totalAll: number;
  allCoreReady: boolean;
  models: VoiceModelReadinessItem[];
  download?: { busy: boolean; progressNote: string };
}
const voiceReadiness = ref<VoiceModelsReadinessView | null>(null);
const voiceReadinessLoading = ref(false);
const voiceDownloadBusy = ref(false);
const voiceDownloadNote = ref("");
let voiceDownloadPollTimer = 0;

async function fetchVoiceReadiness() {
  voiceReadinessLoading.value = true;
  try {
    const r = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/models/voice-readiness`, { cache: "no-store" });
    if (r.ok) {
      const data = (await r.json()) as VoiceModelsReadinessView;
      voiceReadiness.value = data;
      voiceDownloadBusy.value = Boolean(data.download?.busy);
      if (data.download?.progressNote) voiceDownloadNote.value = data.download.progressNote;
      if (voiceDownloadBusy.value && !voiceDownloadPollTimer) {
        voiceDownloadPollTimer = window.setInterval(() => { void fetchVoiceReadiness(); }, 2500);
      } else if (!voiceDownloadBusy.value && voiceDownloadPollTimer) {
        window.clearInterval(voiceDownloadPollTimer);
        voiceDownloadPollTimer = 0;
      }
    }
  } catch {  } finally {
    voiceReadinessLoading.value = false;
  }
}

async function triggerVoiceModelDownload(tier: "core" | "all" = "all") {
  voiceDownloadBusy.value = true;
  voiceDownloadNote.value = "正在请求后台拉取缺失模型…";
  try {
    const r = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/models/voice-download`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tier }),
    });
    if (r.ok) {
      if (!voiceDownloadPollTimer) {
        voiceDownloadPollTimer = window.setInterval(() => { void fetchVoiceReadiness(); }, 2500);
      }
      await fetchVoiceReadiness();
    } else {
      voiceDownloadBusy.value = false;
      voiceDownloadNote.value = `触发下载失败（HTTP ${r.status}）`;
    }
  } catch {
    voiceDownloadBusy.value = false;
    voiceDownloadNote.value = "无法连接大脑服务";
  }
}
const TTS_ENGINE_LABEL: Record<TtsEngine, string> = { msedge: "微软在线", gptsovits: "本地克隆", cloud: "云端克隆", local_onnx: "本机离线" };

function setEngine(engine: TtsEngine) { wsSend({ type: "set_tts_engine", payload: { engine } }); }
function pushLocalOpenAi(p: Partial<LocalOpenAiTtsConfig>) {
  localTtsHealthNote.value = "";
  wsSend({ type: "set_tts_local_openai", payload: p });
}
function checkLocalTtsHealth() {
  localTtsHealthBusy.value = true;
  localTtsHealthNote.value = "正在测试本机语音服务…";
  wsSend({ type: "tts_health" });
}

const CLOUD_TTS: { v: CloudTtsProvider; label: string; note: string }[] = [
  { v: "mimo", label: "小米 MiMo", note: "限时免费 · 快的时候 1~2 秒出声" },
  { v: "siliconflow", label: "硅基流动", note: "按字收费（很便宜）· 一般 5~15 秒出声，选它把等待调到 20 秒 · 参考音要填原话" },
];
const cloudKeys = ref<Record<CloudTtsProvider, boolean>>({ mimo: false, siliconflow: false });
const cloudKeyDraft = ref("");
const cloudKeyBusy = ref(false);
const cloudKeyNote = ref("");
const cloudCfg = computed(() => ttsConfig.value?.cloud ?? null);
function pushCloud(p: { provider?: CloudTtsProvider; timeoutSec?: number }) { cloudKeyNote.value = ""; wsSend({ type: "set_tts_cloud", payload: p }); }
function saveCloudKey() {
  const provider = cloudCfg.value?.provider;
  if (!provider || !cloudKeyDraft.value.trim()) return;
  cloudKeyBusy.value = true; cloudKeyNote.value = "正在验证 API Key…";
  wsSend({ type: "set_api_key", payload: { provider, key: cloudKeyDraft.value.trim() } });
}
function setMsedgeVoice(voiceId: string) { wsSend({ type: "set_voice", payload: { voiceId } }); }
function pushSovits(p: { baseUrl?: string; textLang?: string; speed?: number; streamingMode?: number }) { wsSend({ type: "set_tts_sovits", payload: p }); }
const STREAM_MODES = [
  { v: 1, label: "开（推荐）— 边合成边说，音质无损" },
  { v: 2, label: "更快 — 中等音质" },
  { v: 3, label: "最快 — 音质较低" },
  { v: 0, label: "关 — 整句合成完再说" },
];

const refDraft = reactive<Record<string, { promptText: string; promptLang: string }>>({});
function ensureRefDrafts() {
  for (const slot of TTS_REF_SLOTS) {
    const cur = ttsConfig.value?.sovits.refs[slot];
    if (!refDraft[slot]) refDraft[slot] = { promptText: cur?.promptText ?? "", promptLang: cur?.promptLang ?? "zh" };
    else if (cur) { refDraft[slot].promptText = cur.promptText; refDraft[slot].promptLang = cur.promptLang; }
  }
}
function refPathName(slot: TtsRefSlot): string {
  const p = ttsConfig.value?.sovits.refs[slot]?.audioPath ?? "";
  return p ? p.replace(/^.*[\\/]/, "") : "";
}
function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => { const s = String(r.result); resolve(s.slice(s.indexOf(",") + 1)); };
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}
async function pickRefAudio(slot: TtsRefSlot, ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const b64 = await fileToBase64(file);
  const d = refDraft[slot] ?? { promptText: "", promptLang: "zh" };
  wsSend({ type: "set_tts_ref", payload: { slot, audioB64: b64, audioName: file.name, promptText: d.promptText, promptLang: d.promptLang } });
  input.value = "";
}
function saveRefText(slot: TtsRefSlot) {
  const d = refDraft[slot]; if (!d) return;
  wsSend({ type: "set_tts_ref", payload: { slot, promptText: d.promptText, promptLang: d.promptLang } });
}
function setRefLang(slot: TtsRefSlot, ev: Event) {
  const d = refDraft[slot]; if (!d) return;
  d.promptLang = (ev.target as HTMLSelectElement).value;
  saveRefText(slot);
}
function clearRef(slot: TtsRefSlot) {
  wsSend({ type: "set_tts_ref", payload: { slot, clear: true } });
  delete refDraft[slot];
}
function doPreview() { ttsPreviewBusy.value = true; wsSend({ type: "tts_preview", payload: { text: previewText.value, emotion: previewEmotion.value } }); }
let previewAudioUrl = "";
function revokePreviewAudioUrl() {
  if (previewAudioUrl) { URL.revokeObjectURL(previewAudioUrl); previewAudioUrl = ""; }
}
function playPreviewAudio(b64: string, format: string) {
  try {
    const bin = atob(b64); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    revokePreviewAudioUrl();
    const url = URL.createObjectURL(new Blob([bytes], { type: format || "audio/wav" }));
    previewAudioUrl = url;
    if (previewAudioEl) { try { previewAudioEl.pause(); } catch {  } }
    previewAudioEl = new Audio(url);
    previewAudioEl.onended = () => { if (previewAudioUrl === url) revokePreviewAudioUrl(); };
    void previewAudioEl.play().catch(() => { if (previewAudioUrl === url) revokePreviewAudioUrl(); });
  } catch {  }
}

const sovitsStatus = ref<SovitsStatus | null>(null);
const sovitsState = computed<SovitsInstallState>(() => sovitsStatus.value?.state ?? "not_installed");
const SOVITS_LABELS: Record<SovitsInstallState, string> = {
  not_installed: "未安装", downloading: "下载中", extracting: "解压中", installed: "已安装", starting: "启动中", running: "运行中", error: "出错",
};
const sovitsStateLabel = computed(() => SOVITS_LABELS[sovitsState.value]);
function installSovits() { wsSend({ type: "sovits_install" }); }
function cancelSovitsInstall() { wsSend({ type: "sovits_cancel_install" }); }
function startSovits() { wsSend({ type: "sovits_start" }); }
function stopSovits() { wsSend({ type: "sovits_stop" }); }
function uninstallSovits() {
  if (confirm("确定卸载 GPT-SoVITS 引擎吗？会删掉约 15GB 的引擎文件（之后可重新一键安装）。")) wsSend({ type: "sovits_uninstall" });
}

const sovitsModels = ref<{ dir: string; gpt: string[]; sovits: string[] } | null>(null);
const gptWeightName = computed(() => (ttsConfig.value?.sovits.gptWeights || "").replace(/^.*[\\/]/, ""));
const sovitsWeightName = computed(() => (ttsConfig.value?.sovits.sovitsWeights || "").replace(/^.*[\\/]/, ""));
function refreshModels() { if (props.connected) wsSend({ type: "get_sovits_models" }); }
const modelsDirHint = ref(false);
let modelsDirHintTimer = 0;
function openModelsDir() {
  wsSend({ type: "open_sovits_models_dir" });
  modelsDirHint.value = true;
  window.clearTimeout(modelsDirHintTimer);
  modelsDirHintTimer = window.setTimeout(() => { modelsDirHint.value = false; }, 10000);
}
function onPickGpt(e: Event) { wsSend({ type: "set_sovits_weights", payload: { gpt: (e.target as HTMLSelectElement).value, sovits: sovitsWeightName.value } }); }
function onPickSovits(e: Event) { wsSend({ type: "set_sovits_weights", payload: { gpt: gptWeightName.value, sovits: (e.target as HTMLSelectElement).value } }); }

function refresh() {
  if (!props.connected) return;
  wsSend({ type: "get_tts_config" });
  wsSend({ type: "get_sovits_status" });
  wsSend({ type: "get_sovits_models" });
  ensureRefDrafts();
  void fetchVoiceReadiness();
}

watch(() => props.active, (on) => {
  if (on) {
    ensureRefDrafts();
    refresh();
  }
}, { immediate: true });

onBeforeUnmount(() => {
  window.clearTimeout(modelsDirHintTimer);
  if (voiceDownloadPollTimer) { window.clearInterval(voiceDownloadPollTimer); voiceDownloadPollTimer = 0; }
  if (previewAudioEl) { try { previewAudioEl.pause(); } catch {  } previewAudioEl = null; }
  revokePreviewAudioUrl();
});

function handleMessage(msg: ServerToClient) {
  if (msg.type === "tts_config") {
    ttsConfig.value = msg.payload.config;
    cloudKeys.value = msg.payload.cloudKeys;
    ensureRefDrafts();
  } else if (msg.type === "api_key_result") {
    if (msg.payload.provider === "mimo" || msg.payload.provider === "siliconflow") {
      cloudKeyBusy.value = false;
      cloudKeyNote.value = msg.payload.note;
      if (msg.payload.ok) cloudKeyDraft.value = "";
    }
  } else if (msg.type === "tts_preview_result") {
    ttsPreviewBusy.value = false;
    playPreviewAudio(msg.payload.dataB64, msg.payload.format);
  } else if (msg.type === "tts_health_result") {
    localTtsHealthBusy.value = false;
    localTtsHealthNote.value = msg.payload.detail;
    if (!msg.payload.ok) console.warn("[语音] 探活：", msg.payload.detail);
  } else if (msg.type === "sovits_status") {
    sovitsStatus.value = msg.payload;
  } else if (msg.type === "sovits_models") {
    sovitsModels.value = msg.payload;
  }
}

defineExpose({ handleMessage, refresh });
</script>

<template>
  <div class="at-page">
    <header class="at-page-head">
      <div class="at-page-title-group">
        
        <h2 class="at-page-title">
          <span class="at-ic-badge accent"><UiIcon name="volume" :size="16" /></span>
          语音与音色
        </h2>
        <p class="at-page-sub">配置语音合成引擎、克隆参考音频并随时本页试听</p>
      </div>
      <div class="at-page-actions">
        <span class="at-pill accent">{{ TTS_ENGINE_LABEL[ttsEngine] }}</span>
      </div>
    </header>

    <div class="voice-studio-grid">
      <div class="voice-col">
        <section class="panel">
          <div class="panel-head">
            <h2><UiIcon name="volume" :size="16" /> 语音引擎</h2>
            <span class="count">{{ TTS_ENGINE_LABEL[ttsEngine] }}</span>
          </div>
          <p class="hint">决定桌宠的嗓音引擎。克隆引擎不可用或超时会自动回落到微软在线，确保正常发声。</p>
          <div class="tts-engine">
            <button class="policy-btn" :class="{ on: ttsEngine === 'msedge' }" @click="setEngine('msedge')">微软在线<small>在线 · 免配置</small></button>
            <button class="policy-btn" :class="{ on: ttsEngine === 'local_onnx' }" @click="setEngine('local_onnx')">本机离线<small>完全离线 · 隐私可用</small></button>
            <button class="policy-btn" :class="{ on: ttsEngine === 'gptsovits' }" @click="setEngine('gptsovits')">本地克隆<small>GPT-SoVITS</small></button>
            <button class="policy-btn" :class="{ on: ttsEngine === 'cloud' }" @click="setEngine('cloud')">云端克隆<small>小米 / 硅基</small></button>
          </div>
          <p class="hint" v-if="ttsEngine === 'local_onnx'">纯本机离线发音，不联网、不占显存，隐私模式下也可用；下方可按需开启本机 Qwen3-TTS 音色克隆，未启动时自动回退离线发音。</p>
          <div class="tts-row" v-if="ttsEngine === 'msedge'">
            <span class="tts-label">音色</span>
            <select :value="ttsConfig?.voice" @change="setMsedgeVoice(($event.target as HTMLSelectElement).value)">
              <option v-for="v in VOICES" :key="v.id" :value="v.id">{{ v.label }}</option>
            </select>
          </div>
        </section>

        <section class="panel" v-if="ttsEngine === 'local_onnx' && localOpenAiCfg">
          <div class="panel-head">
            <h2><UiIcon name="sparkles" :size="16" /> Qwen3-TTS 0.6B 本机音色克隆（按需启用）</h2>
            <span class="count">{{ localOpenAiCfg.enabled ? '已开启' : '未启用（纯 CPU）' }}</span>
          </div>
          <p class="hint">
            支持对接本机/局域网 OpenAI 协议语音服务（推荐 <code>Qwen/Qwen3-TTS-12Hz-0.6B-Base</code>，约占 2~4 GB 显存、3 秒参考音即可克隆）。<b>不用时直接关闭服务端即可释放全部显存</b>，桌宠会自动回落 0 显存 CPU MeloTTS 绝不变哑巴。
          </p>
          <div class="tts-row">
            <label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer">
              <input type="checkbox" :checked="localOpenAiCfg.enabled" @change="pushLocalOpenAi({ enabled: ($event.target as HTMLInputElement).checked })" />
              优先走本机 Qwen3-TTS / OpenAI 兼容语音服务
            </label>
            <button class="reflect-btn" :disabled="localTtsHealthBusy" @click="checkLocalTtsHealth">
              {{ localTtsHealthBusy ? '检测中…' : '测试连接' }}
            </button>
          </div>
          <p class="hint" v-if="localTtsHealthNote">{{ localTtsHealthNote }}</p>
          <template v-if="localOpenAiCfg.enabled">
            <div class="tts-row">
              <span class="tts-label">服务地址</span>
              <input class="tts-input" type="text" :value="localOpenAiCfg.baseUrl" placeholder="http://127.0.0.1:8880" @change="pushLocalOpenAi({ baseUrl: ($event.target as HTMLInputElement).value })" />
            </div>
            <div class="tts-row">
              <span class="tts-label">模型名</span>
              <input class="tts-input" type="text" :value="localOpenAiCfg.model" placeholder="Qwen/Qwen3-TTS-12Hz-0.6B-Base" @change="pushLocalOpenAi({ model: ($event.target as HTMLInputElement).value })" />
            </div>
            <div class="tts-row">
              <span class="tts-label">音色名</span>
              <input class="tts-input" style="max-width:140px" type="text" :value="localOpenAiCfg.voice" placeholder="default / vivian" @change="pushLocalOpenAi({ voice: ($event.target as HTMLInputElement).value })" />
              <span class="tts-label">语速</span>
              <input class="tts-num" type="number" min="0.5" max="2" step="0.05" :value="localOpenAiCfg.speed" @change="pushLocalOpenAi({ speed: +($event.target as HTMLInputElement).value })" />
              <span class="tts-label">超时(秒)</span>
              <input class="tts-num" type="number" min="2" max="30" step="1" :value="localOpenAiCfg.timeoutSec" @change="pushLocalOpenAi({ timeoutSec: +($event.target as HTMLInputElement).value })" />
            </div>
            <div class="tts-row">
              <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer">
                <input type="checkbox" :checked="localOpenAiCfg.passRefAudio" @change="pushLocalOpenAi({ passRefAudio: ($event.target as HTMLInputElement).checked })" />
                附带右侧参考音频进行音色克隆（适用于 Base 模型）
              </label>
            </div>
          </template>
        </section>

        <section class="panel" v-if="ttsEngine === 'cloud' && cloudCfg">
          <div class="panel-head">
            <h2><UiIcon name="cloud" :size="16" /> 云端克隆</h2>
            <span class="count">{{ cloudKeys[cloudCfg.provider] ? 'Key 已配' : '未配 Key' }}</span>
          </div>
          <p class="hint">使用右侧参考音频在云端克隆（隐私模式开启时自动回落微软在线）。</p>
          <div class="tts-engine">
            <button v-for="c in CLOUD_TTS" :key="c.v" class="policy-btn" :class="{ on: cloudCfg.provider === c.v }" @click="pushCloud({ provider: c.v })">{{ c.label }}<small>{{ c.note }}</small></button>
          </div>
          <div class="tts-row">
            <span class="tts-label">{{ CLOUD_TTS.find((c) => c.v === cloudCfg?.provider)?.label }} key</span>
            <input class="tts-input" type="password" v-model="cloudKeyDraft" :placeholder="cloudKeys[cloudCfg.provider] ? '已配好；要换就粘新的' : '粘贴 API key'" @keyup.enter="saveCloudKey" />
            <button class="reflect-btn" :disabled="cloudKeyBusy || !cloudKeyDraft.trim()" @click="saveCloudKey">{{ cloudKeyBusy ? '验证中…' : '保存' }}</button>
          </div>
          <p class="hint" v-if="cloudKeyNote">{{ cloudKeyNote }}</p>
          <div class="tts-row">
            <span class="tts-label">单句超时</span>
            <input class="tts-num" type="number" min="3" max="60" step="1" :value="cloudCfg.timeoutSec" @change="pushCloud({ timeoutSec: +($event.target as HTMLInputElement).value })" />
            <span class="tts-label">秒</span>
          </div>
        </section>

        <section class="panel" v-if="ttsEngine === 'gptsovits'">
          <div class="panel-head">
            <h2><UiIcon name="wrench" :size="16" /> 引擎管家</h2>
            <span class="count">{{ sovitsStateLabel }}</span>
          </div>
          <div v-if="sovitsState === 'not_installed'" class="sovits-box">
            <p class="sovits-detail">{{ sovitsStatus?.detail || '尚未安装（约 8GB 下载 / 15GB 占盘）' }}</p>
            <button class="sovits-primary" @click="installSovits"><UiIcon name="download" :size="13" /> 一键安装</button>
          </div>
          <div v-else-if="sovitsState === 'downloading' || sovitsState === 'extracting'" class="sovits-box">
            <div class="sovits-bar"><div class="sovits-bar-fill" :style="{ width: (sovitsStatus?.progress ?? 0) + '%' }"></div></div>
            <p class="sovits-detail">{{ sovitsStatus?.detail }}</p>
            <button v-if="sovitsState === 'downloading'" class="tts-clear" @click="cancelSovitsInstall">取消（可续传）</button>
          </div>
          <div v-else-if="sovitsState === 'starting'" class="sovits-box">
            <p class="sovits-detail">{{ sovitsStatus?.detail || '启动中…' }}</p>
          </div>
          <div v-else-if="sovitsState === 'installed' || sovitsState === 'running'" class="sovits-box">
            <p class="sovits-detail" :class="{ ok: sovitsState === 'running' }">{{ sovitsState === 'running' ? '运行中，可用' : (sovitsStatus?.detail || '已安装（未运行）') }}</p>
            <div class="sovits-actions">
              <button v-if="sovitsState !== 'running'" class="sovits-primary" @click="startSovits"><UiIcon name="play" :size="13" /> 启动引擎</button>
              <button v-else class="tts-clear" @click="stopSovits"><UiIcon name="square" :size="13" /> 停止</button>
              <button class="tts-clear" @click="uninstallSovits">卸载</button>
            </div>
          </div>
          <div v-else-if="sovitsState === 'error'" class="sovits-box">
            <p class="sovits-detail bad">{{ sovitsStatus?.detail }}</p>
            <button class="sovits-primary" @click="installSovits">重试安装</button>
          </div>
        </section>

        <section class="panel" v-if="ttsEngine === 'gptsovits'">
          <div class="panel-head">
            <h2><UiIcon name="sliders" :size="16" /> 角色模型与合成参数</h2>
            <button class="reflect-btn" @click="refreshModels"><UiIcon name="refresh" :size="13" /> 刷新模型</button>
          </div>
          <div class="tts-row">
            <button class="tts-file-btn" @click="openModelsDir"><UiIcon name="folder" :size="13" /> 打开模型文件夹</button>
            <span class="tts-ref-file" v-if="modelsDirHint">已打开</span>
            <span class="tts-ref-file" v-else-if="sovitsModels">{{ (sovitsModels.gpt.length + sovitsModels.sovits.length) ? `${sovitsModels.gpt.length} GPT · ${sovitsModels.sovits.length} SoVITS` : '暂无自定义模型' }}</span>
          </div>
          <div class="tts-row">
            <span class="tts-label">GPT (.ckpt)</span>
            <select :value="gptWeightName" @change="onPickGpt">
              <option value="">默认底模</option>
              <option v-for="f in sovitsModels?.gpt || []" :key="f" :value="f">{{ f }}</option>
            </select>
          </div>
          <div class="tts-row">
            <span class="tts-label">SoVITS (.pth)</span>
            <select :value="sovitsWeightName" @change="onPickSovits">
              <option value="">默认底模</option>
              <option v-for="f in sovitsModels?.sovits || []" :key="f" :value="f">{{ f }}</option>
            </select>
          </div>
          <div class="tts-row">
            <span class="tts-label">语言</span>
            <select :value="sovitsCfg?.textLang" @change="pushSovits({ textLang: ($event.target as HTMLSelectElement).value })">
              <option v-for="l in TEXT_LANGS" :key="l.v" :value="l.v">{{ l.label }}</option>
            </select>
            <span class="tts-label">语速</span>
            <input class="tts-num" type="number" min="0.5" max="2" step="0.05" :value="sovitsCfg?.speed" @change="pushSovits({ speed: +($event.target as HTMLInputElement).value })" />
          </div>
          <div class="tts-row">
            <span class="tts-label">流式出声</span>
            <select :value="sovitsCfg?.streamingMode ?? 1" @change="pushSovits({ streamingMode: +($event.target as HTMLSelectElement).value })">
              <option v-for="m in STREAM_MODES" :key="m.v" :value="m.v">{{ m.label }}</option>
            </select>
          </div>
        </section>
      </div>

      <div class="voice-col">
        <section class="panel">
          <div class="panel-head"><h2><UiIcon name="headphones" :size="16" /> 即时试听</h2></div>
          <p class="hint">用当前引擎和参数合成一句试听（仅本页播放，不打扰桌宠）。</p>
          <div class="tts-row">
            <input class="tts-input" v-model="previewText" placeholder="输入试听台词（留空用默认问候）" @keyup.enter="doPreview" />
          </div>
          <div class="tts-row">
            <select v-model="previewEmotion">
              <option v-for="e in EMO_OPTIONS" :key="e.v" :value="e.v">{{ e.label }}</option>
            </select>
            <button class="primary" :disabled="ttsPreviewBusy" @click="doPreview"><UiIcon name="play" :size="13" /> {{ ttsPreviewBusy ? '合成中…' : '试听' }}</button>
          </div>
        </section>

        <section class="panel">
          <div class="panel-head">
            <h2><UiIcon name="download" :size="16" /> 本地语音核心模型（首启就绪）</h2>
            <span class="count" v-if="voiceReadiness">
              {{ voiceReadiness.readyAll }}/{{ voiceReadiness.totalAll }} 已就绪
            </span>
          </div>
          <p class="hint">安装包默认不含语音模型文件，首次使用可点击下方按钮下载本地识别、降噪、声纹与离线发音组件。</p>
          <div class="tts-row">
            <button class="reflect-btn" :disabled="voiceReadinessLoading" @click="fetchVoiceReadiness">
              <UiIcon name="refresh" :size="13" /> {{ voiceReadinessLoading ? '检测中…' : '刷新状态' }}
            </button>
            <button
              v-if="voiceReadiness && voiceReadiness.readyAll < voiceReadiness.totalAll"
              class="primary"
              :disabled="voiceDownloadBusy"
              @click="triggerVoiceModelDownload('all')"
            >
              <UiIcon name="download" :size="13" /> {{ voiceDownloadBusy ? '补齐中…' : '一键补齐缺失模型' }}
            </button>
          </div>
          <p class="hint" v-if="voiceDownloadNote">{{ voiceDownloadNote }}</p>
          <div v-if="voiceReadiness" style="display:flex;flex-direction:column;gap:6px;margin-top:8px">
            <div
              v-for="m in voiceReadiness.models"
              :key="m.id"
              style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border-radius:8px;background:var(--at-surface-2);font-size:12px"
            >
              <div style="min-width:0">
                <b>{{ m.name }}</b>
                <span style="opacity:0.7;margin-left:6px">{{ m.role }}</span>
              </div>
              <span
                style="white-space:nowrap;font-weight:600"
                :style="{ color: m.installed ? 'var(--at-ok, #22c55e)' : 'var(--at-warn, #f59e0b)' }"
              >
                {{ m.installed ? `已安装 · ${m.sizeMb} MB` : `缺失（~${m.approxSizeMb} MB）` }}
              </span>
            </div>
          </div>
        </section>

        <section class="panel" v-if="ttsEngine === 'gptsovits' || ttsEngine === 'cloud' || (ttsEngine === 'local_onnx' && localOpenAiCfg?.enabled)">
          <div class="panel-head"><h2><UiIcon name="music" :size="16" /> 参考音频（按情绪）</h2></div>
          <p class="hint">本地克隆、Qwen3-TTS 0.6B Base 与云端克隆共用。建议 3~10 秒干净音频，并填写音频里的原话；至少配好「默认」槽位。</p>
          <div class="tts-ref" v-for="slot in TTS_REF_SLOTS" :key="slot">
            <div class="tts-ref-head">
              <b class="tts-ref-name">{{ TTS_REF_SLOT_LABELS[slot] }}</b>
              <span class="tts-ref-file" v-if="refPathName(slot)"><UiIcon name="headphones" :size="12" /> {{ refPathName(slot) }}</span>
              <span class="tts-ref-file none" v-else>未设置</span>
              <label class="tts-file-btn">选音频<input type="file" accept="audio/*" @change="pickRefAudio(slot, $event)" /></label>
              <button class="tts-clear" v-if="refPathName(slot)" @click="clearRef(slot)">清空</button>
            </div>
            <div class="tts-ref-body" v-if="refDraft[slot]">
              <input class="tts-input" v-model="refDraft[slot].promptText" @change="saveRefText(slot)" placeholder="这段参考音里说的原话（必填）" />
              <select :value="refDraft[slot].promptLang" @change="setRefLang(slot, $event)">
                <option v-for="l in TEXT_LANGS" :key="l.v" :value="l.v">{{ l.label }}</option>
              </select>
            </div>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>
