<script setup lang="ts">
import { computed, ref, watch } from "vue";
import QRCode from "qrcode";
import {
  AVATAR_PORT,
  PROFILE_CARD_VOICE_PROMPTS,
  type OwnerProfileCardView,
  type PersonCardView,
  type ProfileCardImportResultView,
  type ProfileCardPreviewView,
  type ProfileCardShareView,
} from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";

export type ProfileCardTab = "edit" | "qr" | "import";

const props = defineProps<{
  open: boolean;
  initialTab?: ProfileCardTab;
  card: OwnerProfileCardView | null;
  note?: string;
  share: ProfileCardShareView | null;
  preview: ProfileCardPreviewView | null;
  importResult: ProfileCardImportResultView | null;
  people: PersonCardView[];
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "refresh"): void;
  (e: "save", payload: {
    nickname: string;
    preferredCalling: string;
    bio: string;
    likes: string[];
    dislikes: string[];
    basicInfo: { city?: string; role?: string; mbti?: string; birthday?: string; note?: string };
    shareFlags: { info: boolean; avatar: boolean; face: boolean; voiceprint: boolean };
  }): void;
  (e: "clear-media", kind: "avatar" | "face" | "voiceprint"): void;
  (e: "publish"): void;
  (e: "preview-import", raw: string): void;
  (e: "commit-import", payload: { raw: string; targetPersonId?: number; label?: string }): void;
  (e: "open-person", personId: number): void;
}>();

const tab = ref<ProfileCardTab>("edit");
const mediaBust = ref(0);
const uploading = ref<"avatar" | "face" | null>(null);
const localNotice = ref("");
const qrDataUrl = ref("");
const copied = ref(false);
const voicePromptIdx = ref(0);
const recordingVp = ref(false);
const recordingSecLeft = ref(0);
const currentVoicePrompt = computed(() => PROFILE_CARD_VOICE_PROMPTS[voicePromptIdx.value % PROFILE_CARD_VOICE_PROMPTS.length]);

function nextVoicePrompt() {
  voicePromptIdx.value = (voicePromptIdx.value + 1) % PROFILE_CARD_VOICE_PROMPTS.length;
}

async function recordCardVoiceprint() {
  if (recordingVp.value) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    localNotice.value = "当前环境无法调用麦克风，请检查麦克风权限或改在手机端录制";
    return;
  }
  localNotice.value = "";
  recordingVp.value = true;
  recordingSecLeft.value = 5;
  let stream: MediaStream | null = null;
  let ctx: AudioContext | null = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const chunks: Float32Array[] = [];
    proc.onaudioprocess = (ev) => {
      chunks.push(new Float32Array(ev.inputBuffer.getChannelData(0)));
    };
    src.connect(proc);
    proc.connect(ctx.destination);

    await new Promise<void>((resolve) => {
      const iv = setInterval(() => {
        recordingSecLeft.value = Math.max(0, recordingSecLeft.value - 1);
        if (recordingSecLeft.value <= 0) {
          clearInterval(iv);
          resolve();
        }
      }, 1000);
    });

    proc.disconnect();
    src.disconnect();
    const inRate = ctx.sampleRate || 48000;
    const total = chunks.reduce((s, c) => s + c.length, 0);
    const merged = new Float32Array(total);
    let off = 0;
    for (const c of chunks) { merged.set(c, off); off += c.length; }
    const outLen = Math.max(1, Math.round((merged.length * 16000) / inRate));
    const pcm16 = new Int16Array(outLen);
    const ratio = inRate / 16000;
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = merged[Math.min(idx, merged.length - 1)] || 0;
      const b = merged[Math.min(idx + 1, merged.length - 1)] || a;
      const v = Math.max(-1, Math.min(1, a + (b - a) * frac));
      pcm16[i] = Math.round(v * 32767);
    }

    const r = await fetch(`http://localhost:${AVATAR_PORT}/__owner_card_voiceprint`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: pcm16.buffer,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      localNotice.value = j.error || "声纹提取失败，请靠近麦克风清晰重读一遍";
    } else {
      localNotice.value = j.message || "资料卡声纹已录入";
      emit("refresh");
    }
  } catch (e) {
    localNotice.value = `录音失败：${e instanceof Error ? e.message : "请检查麦克风权限"}`;
  } finally {
    stream?.getTracks().forEach((t) => t.stop());
    try { await ctx?.close(); } catch {  }
    recordingVp.value = false;
    recordingSecLeft.value = 0;
  }
}

const fNickname = ref("");
const fCalling = ref("");
const fBio = ref("");
const fLikes = ref("");
const fDislikes = ref("");
const fCity = ref("");
const fRole = ref("");
const fMbti = ref("");
const fBirthday = ref("");
const fNote = ref("");
const shareInfo = ref(true);
const shareAvatar = ref(true);
const shareFace = ref(true);
const shareVoiceprint = ref(true);

const importRaw = ref("");
const importTargetId = ref<number>(0);
const importCustomLabel = ref("");

function syncFromCard(c: OwnerProfileCardView | null) {
  if (!c) return;
  fNickname.value = c.nickname || "";
  fCalling.value = c.preferredCalling || "";
  fBio.value = c.bio || "";
  fLikes.value = (c.likes || []).join("、");
  fDislikes.value = (c.dislikes || []).join("、");
  fCity.value = c.basicInfo?.city || "";
  fRole.value = c.basicInfo?.role || "";
  fMbti.value = c.basicInfo?.mbti || "";
  fBirthday.value = c.basicInfo?.birthday || "";
  fNote.value = c.basicInfo?.note || "";
  shareInfo.value = c.shareFlags?.info !== false;
  shareAvatar.value = c.shareFlags?.avatar !== false;
  shareFace.value = c.shareFlags?.face !== false;
  shareVoiceprint.value = c.shareFlags?.voiceprint !== false;
}

function selectTab(next: ProfileCardTab) {
  tab.value = next;
  localNotice.value = "";
  if (next === "qr") {
    emit("publish");
  }
}

watch(() => props.card, (c) => syncFromCard(c), { immediate: true });
watch(() => props.open, (v) => {
  if (v) {
    tab.value = props.initialTab ?? "edit";
    localNotice.value = "";
    copied.value = false;
    emit("refresh");
    if (tab.value === "qr") emit("publish");
  }
});
watch(() => props.initialTab, (next) => {
  if (props.open && next) {
    selectTab(next);
  }
});

watch(() => props.share, async (s) => {
  if (!s) { qrDataUrl.value = ""; return; }
  const target = s.shareUrl || s.inlineCode || "";
  if (!target) { qrDataUrl.value = ""; return; }
  try {
    qrDataUrl.value = await QRCode.toDataURL(target, { width: 240, margin: 2, color: { dark: "#111827", light: "#ffffff" } });
  } catch {
    qrDataUrl.value = "";
  }
}, { immediate: true });

watch(() => props.preview, (p) => {
  if (!p?.ok) return;
  const firstMatch = p.suggestedMatches?.[0];
  importTargetId.value = firstMatch ? firstMatch.id : 0;
  importCustomLabel.value = p.preview?.nickname || p.preview?.preferredCalling || "";
});

const avatarUrl = computed(() => `http://localhost:${AVATAR_PORT}/__owner_card_avatar?v=${mediaBust.value}`);
const faceUrl = computed(() => `http://localhost:${AVATAR_PORT}/__owner_card_face?v=${mediaBust.value}`);
const displayTitle = computed(() => props.card?.nickname || props.card?.preferredCalling || "未命名资料卡");
const displaySub = computed(() => {
  const bits: string[] = [];
  if (props.card?.preferredCalling && props.card.preferredCalling !== props.card.nickname) {
    bits.push(`称呼：${props.card.preferredCalling}`);
  }
  if (props.card?.basicInfo?.city) bits.push(props.card.basicInfo.city);
  if (props.card?.basicInfo?.role) bits.push(props.card.basicInfo.role);
  if (props.card?.basicInfo?.mbti) bits.push(props.card.basicInfo.mbti);
  return bits.join(" · ");
});

function splitTags(s: string): string[] {
  return s.split(/[，,、/\n]+/).map((x) => x.trim()).filter(Boolean);
}

function saveCard(openQrAfter = false) {
  localNotice.value = "";
  emit("save", {
    nickname: fNickname.value.trim(),
    preferredCalling: fCalling.value.trim(),
    bio: fBio.value.trim(),
    likes: splitTags(fLikes.value),
    dislikes: splitTags(fDislikes.value),
    basicInfo: {
      ...(fCity.value.trim() ? { city: fCity.value.trim() } : {}),
      ...(fRole.value.trim() ? { role: fRole.value.trim() } : {}),
      ...(fMbti.value.trim() ? { mbti: fMbti.value.trim().toUpperCase() } : {}),
      ...(fBirthday.value.trim() ? { birthday: fBirthday.value.trim() } : {}),
      ...(fNote.value.trim() ? { note: fNote.value.trim() } : {}),
    },
    shareFlags: {
      info: shareInfo.value,
      avatar: shareAvatar.value,
      face: shareFace.value,
      voiceprint: shareVoiceprint.value,
    },
  });
  if (openQrAfter) {
    tab.value = "qr";
    emit("publish");
  }
}

function pickCardImage(kind: "avatar" | "face") {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    uploading.value = kind;
    localNotice.value = "";
    try {
      const endpoint = kind === "avatar" ? "__owner_card_avatar" : "__owner_card_face";
      const r = await fetch(`http://localhost:${AVATAR_PORT}/${endpoint}`, { method: "POST", body: file });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { localNotice.value = j.error || "图片上传失败"; return; }
      mediaBust.value++;
      emit("refresh");
      localNotice.value = kind === "avatar" ? "已更新展示头像" : "已更新自拍（单人正脸核验通过）";
    } catch {
      localNotice.value = "上传失败，请确认本机大脑服务在线";
    } finally {
      uploading.value = null;
    }
  };
  input.click();
}

async function copyShareLink() {
  const text = props.share?.shareUrl || props.share?.inlineCode || "";
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    copied.value = true;
    setTimeout(() => { copied.value = false; }, 2000);
  } catch {  }
}

function decodeQrFromImage() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    const Detector = (window as unknown as { BarcodeDetector?: new (opts: { formats: string[] }) => { detect: (img: ImageBitmap) => Promise<Array<{ rawValue?: string }>> } }).BarcodeDetector;
    if (!Detector) {
      localNotice.value = "当前浏览器不支持直接解码二维码图片，请复制链接或用 Partita 手机端扫一扫";
      return;
    }
    try {
      const bmp = await createImageBitmap(file);
      const det = new Detector({ formats: ["qr_code"] });
      const codes = await det.detect(bmp);
      const val = codes[0]?.rawValue?.trim() || "";
      if (!val) {
        localNotice.value = "这张图里没识别到二维码，换一张清晰的试试";
        return;
      }
      importRaw.value = val;
      emit("preview-import", val);
    } catch {
      localNotice.value = "二维码图片解析失败，请直接粘贴链接";
    }
  };
  input.click();
}

function runPreview() {
  localNotice.value = "";
  if (!importRaw.value.trim()) {
    localNotice.value = "请先粘贴对方资料卡链接或二维码口令";
    return;
  }
  emit("preview-import", importRaw.value.trim());
}

function confirmImport() {
  if (!importRaw.value.trim()) return;
  emit("commit-import", {
    raw: importRaw.value.trim(),
    ...(importTargetId.value > 0 ? { targetPersonId: importTargetId.value } : {}),
    ...(importTargetId.value === 0 && importCustomLabel.value.trim() ? { label: importCustomLabel.value.trim() } : {}),
  });
}
</script>

<template>
  <div v-if="open" class="pc-backdrop" @click.self="emit('close')">
    <div class="pc-dialog" :class="{ compact: tab === 'qr' }" role="dialog" aria-label="Partita 个人资料卡">
      <header class="pc-head">
        <div>
          <h3 class="pc-title">
            <UiIcon :name="tab === 'qr' ? 'qr-code' : tab === 'import' ? 'scan' : 'user'" :size="17" />
            <span>{{ tab === "qr" ? "我的资料卡二维码" : tab === "import" ? "导入好友资料卡" : "填写个人资料卡" }}</span>
          </h3>
          <p class="pc-sub">
            {{
              tab === "qr"
                ? "直接向好友展示二维码，对方扫码后即可把你勾选的模块录入对方桌宠人物库"
                : tab === "import"
                  ? "粘贴对方资料卡链接或读取二维码截图，预览确认后写入人物库"
                  : "所有项目均为选填；保存后可随时切到「我的二维码」直接亮码"
            }}
          </p>
        </div>
        <button type="button" class="pc-close" @click="emit('close')" title="关闭">
          <UiIcon name="x" :size="16" />
        </button>
      </header>

      <nav class="pc-seg" role="tablist">
        <button type="button" class="pc-seg-btn" :class="{ on: tab === 'edit' }" @click="selectTab('edit')">
          <UiIcon name="edit" :size="14" /> 填写资料
        </button>
        <button type="button" class="pc-seg-btn" :class="{ on: tab === 'qr' }" @click="selectTab('qr')">
          <UiIcon name="qr-code" :size="14" /> 我的二维码
        </button>
        <button type="button" class="pc-seg-btn" :class="{ on: tab === 'import' }" @click="selectTab('import')">
          <UiIcon name="scan" :size="14" /> 导入好友
        </button>
      </nav>

      <div v-if="localNotice || note" class="pc-banner">
        <UiIcon name="info" :size="14" />
        <span>{{ localNotice || note }}</span>
      </div>

      <div v-if="tab === 'edit'" class="pc-body">
        <div class="pc-grid-two">

          <div class="pc-col">
            <div class="pc-media-row">
              <div class="pc-photo-box">
                <div class="pc-photo-label">展示头像</div>
                <div class="pc-photo-preview" @click="pickCardImage('avatar')">
                  <img v-if="card?.hasAvatar" :src="avatarUrl" alt="头像" />
                  <div v-else class="pc-photo-ph">
                    <UiIcon name="image" :size="20" />
                    <span>未设头像</span>
                  </div>
                </div>
                <div class="pc-photo-btns">
                  <button type="button" class="wx-btn sm" :disabled="uploading === 'avatar'" @click="pickCardImage('avatar')">
                    <UiIcon name="upload" :size="12" /> {{ card?.hasAvatar ? "更换" : "上传" }}
                  </button>
                  <button v-if="card?.hasAvatar" type="button" class="wx-btn sm" @click="emit('clear-media', 'avatar')">清空</button>
                </div>
              </div>

              <div class="pc-photo-box">
                <div class="pc-photo-label">上传自拍</div>
                <div class="pc-photo-preview" @click="pickCardImage('face')">
                  <img v-if="card?.hasFace" :src="faceUrl" alt="自拍" />
                  <div v-else class="pc-photo-ph">
                    <UiIcon name="camera" :size="20" />
                    <span>未传自拍</span>
                  </div>
                </div>
                <div class="pc-photo-btns">
                  <button type="button" class="wx-btn sm" :disabled="uploading === 'face'" @click="pickCardImage('face')">
                    <UiIcon name="camera" :size="12" /> {{ card?.hasFace ? "更换" : "上传" }}
                  </button>
                  <button v-if="card?.hasFace" type="button" class="wx-btn sm" @click="emit('clear-media', 'face')">清空</button>
                </div>
                <div class="pc-mini-tip">自动核验单人正脸，拦非人像/合照</div>
              </div>
            </div>

            <div class="pc-vp-card">
              <div class="pc-vp-head">
                <strong class="pc-ic-lbl"><UiIcon name="mic" :size="14" /> 声纹特征</strong>
                <span class="pc-pill" :class="{ ok: card?.hasVoiceprint }">
                  {{ card?.hasVoiceprint ? (card.voiceprintSource === "card" ? "已就绪 · 资料卡自录" : "已就绪 · 复用本机声纹") : "未录入" }}
                </span>
              </div>
              <div class="pc-vp-quote">
                <div class="pc-vp-quote-lbl">推荐朗读（无意义音节数字，覆盖全音素声调，公开场合不尴尬）：</div>
                <div class="pc-vp-quote-txt">「{{ currentVoicePrompt }}」</div>
              </div>
              <div class="pc-photo-btns" style="justify-content:flex-start;margin-top:8px">
                <button type="button" class="wx-btn sm primary" :disabled="recordingVp" @click="recordCardVoiceprint">
                  <UiIcon name="mic" :size="12" /> {{ recordingVp ? `录音中… ${recordingSecLeft}s` : "照着念录声纹（5秒）" }}
                </button>
                <button type="button" class="wx-btn sm" :disabled="recordingVp" @click="nextVoicePrompt">
                  <UiIcon name="refresh" :size="12" /> 换一句
                </button>
                <button v-if="card?.voiceprintSource === 'card'" type="button" class="wx-btn sm" @click="emit('clear-media', 'voiceprint')">清空</button>
              </div>
              <p class="pc-hint">仅导出声纹特征，不含原始录音，录音处理后立即删除。</p>
            </div>

            <div class="pc-switches">
              <div class="pc-switch-title">展示二维码时包含的模块</div>
              <label><input type="checkbox" v-model="shareInfo" /> 基本资料 / 简介 / 喜好</label>
              <label><input type="checkbox" v-model="shareAvatar" /> 展示头像</label>
              <label><input type="checkbox" v-model="shareFace" /> 上传的自拍</label>
              <label><input type="checkbox" v-model="shareVoiceprint" /> 声纹特征</label>
            </div>
          </div>

          <div class="pc-col">
            <div class="pc-field">
              <label>昵称 / 名字（选填）</label>
              <input v-model="fNickname" maxlength="40" placeholder="例如：小橙" />
            </div>
            <div class="pc-field">
              <label>希望对方或桌宠怎么称呼我（选填）</label>
              <input v-model="fCalling" maxlength="30" placeholder="例如：叫我阿橙就行" />
            </div>
            <div class="pc-field">
              <label>一句话简介 / 签名（选填）</label>
              <textarea v-model="fBio" rows="2" maxlength="180" placeholder="简单介绍一下自己" />
            </div>
            <div class="pc-field">
              <label>喜好 / 常聊话题（顿号或逗号分隔，选填）</label>
              <input v-model="fLikes" placeholder="例如：星露谷、咖啡、摄影、科幻片" />
            </div>
            <div class="pc-field">
              <label>不太聊 / 避雷点（供推荐回复避坑，选填）</label>
              <input v-model="fDislikes" placeholder="例如：不吃香菜、不太聊工作八卦" />
            </div>
            <div class="pc-mini-row">
              <input v-model="fCity" maxlength="30" placeholder="城市" />
              <input v-model="fRole" maxlength="40" placeholder="专业 / 职业" />
              <input v-model="fMbti" maxlength="12" placeholder="MBTI" />
              <input v-model="fBirthday" maxlength="20" placeholder="生日（如 08-12）" />
            </div>
            <div class="pc-field">
              <input v-model="fNote" maxlength="80" placeholder="其他想补充的说明（选填）" />
            </div>
            <div class="pc-actions">
              <button type="button" class="wx-btn primary" @click="saveCard(false)">
                <UiIcon name="check" :size="14" /> 保存资料卡
              </button>
              <button type="button" class="wx-btn" @click="saveCard(true)">
                <UiIcon name="qr-code" :size="14" /> 保存并展示二维码
              </button>
            </div>
          </div>
        </div>
      </div>

      <div v-else-if="tab === 'qr'" class="pc-body pc-qr-stage">
        <div class="pc-qr-card">
          <div class="pc-qr-profile">
            <div class="pc-qr-ava">
              <img v-if="card?.hasAvatar" :src="avatarUrl" alt="头像" />
              <UiIcon v-else name="user" :size="22" />
            </div>
            <div class="pc-qr-who">
              <div class="pc-qr-name">{{ displayTitle }}</div>
              <div v-if="displaySub" class="pc-qr-sub">{{ displaySub }}</div>
              <div v-if="card?.bio" class="pc-qr-bio">{{ card.bio }}</div>
            </div>
          </div>

          <div class="pc-qr-frame">
            <img v-if="qrDataUrl" :src="qrDataUrl" class="pc-qr-img" alt="个人资料卡二维码" />
            <div v-else class="pc-qr-loading">
              <UiIcon name="qr-code" :size="28" />
              <span>正在生成二维码…</span>
            </div>
          </div>

          <template v-if="share">
            <p v-if="share.isEmpty" class="pc-warn-box">
              <UiIcon name="alert-triangle" :size="14" />
              <span>当前资料卡尚未填写内容：对方扫码时会提示「对方还什么信息都没有填写哦」，且不会写入对方人物库。</span>
            </p>
            <div v-else class="pc-chips pc-chips-center">
              <span v-for="m in share.displayModules" :key="m" class="pc-chip">{{ m }}</span>
            </div>

            <div class="pc-url-row" style="width:100%">
              <input readonly :value="share.shareUrl" />
              <button type="button" class="wx-btn sm" @click="copyShareLink">
                <UiIcon :name="copied ? 'check' : 'copy'" :size="12" /> {{ copied ? "已复制" : "复制链接" }}
              </button>
            </div>
          </template>

          <div class="pc-qr-footer">
            <button type="button" class="wx-btn sm" @click="emit('publish')">
              <UiIcon name="refresh" :size="12" /> 刷新二维码
            </button>
            <button type="button" class="wx-btn sm" @click="selectTab('edit')">
              <UiIcon name="edit" :size="12" /> 修改资料
            </button>
          </div>
          <p class="pc-hint" style="text-align:center">二维码 15 分钟内有效 · 同一 Wi-Fi 下朋友可用 Partita 手机端竖屏直接扫一扫导入</p>
        </div>
      </div>

      <!-- Tab 3: 导入好友资料卡 -->
      <div v-else class="pc-body">
        <div class="pc-import-bar">
          <input
            v-model="importRaw"
            placeholder="粘贴好友资料卡链接或口令"
            @keyup.enter="runPreview"
          />
          <button type="button" class="wx-btn" @click="decodeQrFromImage">
            <UiIcon name="image" :size="13" /> 选二维码截图
          </button>
          <button type="button" class="wx-btn primary" @click="runPreview">
            <UiIcon name="search" :size="13" /> 读取预览
          </button>
        </div>

        <div v-if="preview" class="pc-preview-box" :class="{ empty: preview.empty, err: !preview.ok && !preview.empty }">
          <div class="pc-preview-msg">{{ preview.message }}</div>

          <template v-if="preview.ok && preview.preview">
            <div class="pc-preview-top">
              <div class="pc-preview-imgs">
                <div v-if="preview.preview.avatarDataUrl" class="pc-thumb-wrap">
                  <img :src="preview.preview.avatarDataUrl" alt="头像" />
                  <span>头像</span>
                </div>
                <div v-if="preview.preview.faceDataUrl" class="pc-thumb-wrap">
                  <img :src="preview.preview.faceDataUrl" alt="自拍" />
                  <span>自拍</span>
                </div>
              </div>
              <div class="pc-preview-info">
                <div class="pc-preview-name">{{ preview.preview.nickname || preview.preview.preferredCalling || "未填昵称" }}</div>
                <div v-if="preview.preview.preferredCalling" class="pc-hint">希望称呼：{{ preview.preview.preferredCalling }}</div>
                <p v-if="preview.preview.bio" class="pc-preview-bio">{{ preview.preview.bio }}</p>
                <div v-if="preview.preview.likes.length" class="pc-hint">喜好：{{ preview.preview.likes.join("、") }}</div>
                <div v-if="preview.preview.dislikes.length" class="pc-hint">避雷：{{ preview.preview.dislikes.join("、") }}</div>
                <div class="pc-chips" style="margin-top:8px">
                  <span v-for="m in preview.moduleLabels" :key="m" class="pc-chip">{{ m }}</span>
                  <span v-if="preview.preview.voiceprintCount" class="pc-chip">声纹 ×{{ preview.preview.voiceprintCount }}</span>
                </div>
              </div>
            </div>

            <div class="pc-merge-row">
              <label class="pc-merge-lbl">
                <span>导入到：</span>
                <select v-model.number="importTargetId">
                  <option :value="0">新建一位人物</option>
                  <option v-for="m in preview.suggestedMatches || []" :key="'sug-' + m.id" :value="m.id">
                    [推荐合并] {{ m.label }}（{{ m.reason }}）
                  </option>
                  <option v-for="p in people" :key="p.id" :value="p.id">{{ p.label }}</option>
                </select>
              </label>
              <input
                v-if="importTargetId === 0"
                v-model="importCustomLabel"
                placeholder="新建人物名称（留空用对方昵称）"
              />
              <button type="button" class="wx-btn primary" @click="confirmImport">
                <UiIcon name="check" :size="13" /> 确认录入人物库
              </button>
            </div>
          </template>
        </div>

        <div v-if="importResult" class="pc-result-box" :class="{ ok: importResult.ok, empty: importResult.empty }">
          <div>{{ importResult.message }}</div>
          <button
            v-if="importResult.ok && importResult.personId"
            type="button"
            class="wx-btn sm primary"
            @click="emit('open-person', importResult.personId); emit('close')"
          >
            查看此人档案
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pc-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: rgba(8, 12, 20, 0.56);
  backdrop-filter: blur(8px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  font-family: var(--font-sans, inherit);
}
.pc-dialog {
  width: min(860px, 96vw);
  max-height: 90vh;
  overflow-y: auto;
  background: var(--bg-surface, #161b22);
  color: var(--text-primary, #e6edf3);
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.12));
  border-radius: 18px;
  padding: 20px 22px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.32);
  transition: width 0.2s ease;
}
.pc-dialog.compact {
  width: min(460px, 94vw);
}
.pc-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  margin-bottom: 14px;
}
.pc-title {
  margin: 0;
  font-family: var(--font-display, var(--font-sans, inherit));
  font-size: 1.06rem;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-primary, inherit);
}
.pc-sub {
  margin: 4px 0 0;
  font-size: 0.78rem;
  color: var(--text-secondary, #8b949e);
  line-height: 1.45;
}
.pc-close {
  width: 30px;
  height: 30px;
  border-radius: 9px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: 1px solid transparent;
  color: var(--text-muted, #8b949e);
  cursor: pointer;
}
.pc-close:hover {
  background: var(--bg-hover, rgba(255, 255, 255, 0.08));
  color: var(--text-primary, inherit);
}
.pc-seg {
  display: inline-flex;
  padding: 3px;
  border-radius: 11px;
  background: var(--bg-elevated, rgba(255, 255, 255, 0.05));
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
  gap: 3px;
  margin-bottom: 14px;
}
.pc-seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: transparent;
  border: 0;
  color: var(--text-secondary, #8b949e);
  padding: 6px 13px;
  border-radius: 8px;
  cursor: pointer;
  font-family: inherit;
  font-size: 0.82rem;
  font-weight: 500;
  transition: background 0.15s, color 0.15s;
}
.pc-seg-btn:hover {
  color: var(--text-primary, inherit);
}
.pc-seg-btn.on {
  background: var(--bg-surface, rgba(255, 255, 255, 0.1));
  color: var(--text-primary, inherit);
  font-weight: 600;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.14);
}
.pc-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--accent-soft, rgba(56, 139, 253, 0.14));
  border: 1px solid color-mix(in srgb, var(--accent, #388bfd) 32%, transparent);
  color: var(--text-primary, inherit);
  border-radius: 10px;
  padding: 8px 12px;
  font-size: 0.8rem;
  margin-bottom: 12px;
}
.pc-grid-two {
  display: grid;
  grid-template-columns: 300px 1fr;
  gap: 18px;
}
@media (max-width: 720px) {
  .pc-grid-two { grid-template-columns: 1fr; }
}
.pc-col {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.pc-media-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.pc-photo-box {
  background: var(--bg-elevated, rgba(255, 255, 255, 0.04));
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
  border-radius: 12px;
  padding: 10px;
  text-align: center;
}
.pc-photo-label {
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--text-secondary, #8b949e);
  margin-bottom: 7px;
}
.pc-photo-preview {
  width: 92px;
  height: 92px;
  margin: 0 auto 8px;
  border-radius: 14px;
  overflow: hidden;
  border: 1px dashed var(--border-strong, rgba(255, 255, 255, 0.2));
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  background: var(--bg-input, rgba(0, 0, 0, 0.12));
}
.pc-photo-preview img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.pc-photo-ph {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  font-size: 0.72rem;
  color: var(--text-muted, #8b949e);
}
.pc-photo-btns {
  display: flex;
  justify-content: center;
  gap: 6px;
  flex-wrap: wrap;
}
.pc-mini-tip {
  margin-top: 6px;
  font-size: 0.68rem;
  color: var(--text-muted, #8b949e);
  line-height: 1.35;
}
.pc-ic-lbl {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.82rem;
  font-weight: 600;
}
.pc-vp-quote {
  margin-top: 8px;
  padding: 9px 11px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--accent-soft, rgba(56, 139, 253, 0.12)) 55%, var(--bg-surface, transparent));
  border: 1px solid color-mix(in srgb, var(--accent, #388bfd) 24%, transparent);
}
.pc-vp-quote-lbl {
  font-size: 0.7rem;
  color: var(--text-secondary, #8b949e);
  margin-bottom: 3px;
}
.pc-vp-quote-txt {
  font-size: 0.83rem;
  line-height: 1.48;
  font-weight: 600;
  color: var(--text-primary, inherit);
}
.pc-vp-card, .pc-switches {
  background: var(--bg-elevated, rgba(255, 255, 255, 0.04));
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
  border-radius: 12px;
  padding: 11px 12px;
}
.pc-vp-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.pc-pill {
  font-size: 0.71rem;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--bg-surface, rgba(140, 140, 140, 0.16));
  border: 1px solid var(--border-subtle, transparent);
  color: var(--text-secondary, #8b949e);
}
.pc-pill.ok {
  background: color-mix(in srgb, #2da44e 16%, transparent);
  border-color: color-mix(in srgb, #2da44e 32%, transparent);
  color: #2da44e;
}
.pc-switches {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 0.8rem;
}
.pc-switch-title {
  font-weight: 600;
  color: var(--text-primary, inherit);
  margin-bottom: 2px;
}
.pc-switches label {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--text-secondary, inherit);
  cursor: pointer;
}
.pc-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.pc-field label {
  font-size: 0.76rem;
  font-weight: 500;
  color: var(--text-secondary, #8b949e);
}
.pc-field input, .pc-field textarea, .pc-mini-row input, .pc-import-bar input, .pc-url-row input, .pc-merge-row input, .pc-merge-row select {
  background: var(--bg-input, rgba(0, 0, 0, 0.18));
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.14));
  color: var(--text-primary, inherit);
  border-radius: 9px;
  padding: 7px 10px;
  font-family: inherit;
  font-size: 0.83rem;
  outline: none;
}
.pc-field input:focus, .pc-field textarea:focus, .pc-mini-row input:focus, .pc-import-bar input:focus {
  border-color: var(--accent, #388bfd);
}
.pc-mini-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.pc-actions {
  display: flex;
  gap: 8px;
  margin-top: 6px;
  flex-wrap: wrap;
}

.pc-qr-stage {
  display: flex;
  justify-content: center;
}
.pc-qr-card {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 18px 16px;
  border-radius: 16px;
  background: var(--bg-elevated, rgba(255, 255, 255, 0.04));
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.12));
}
.pc-qr-profile {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
}
.pc-qr-ava {
  width: 48px;
  height: 48px;
  border-radius: 13px;
  overflow: hidden;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-surface, rgba(255, 255, 255, 0.08));
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.12));
  color: var(--text-muted, #8b949e);
}
.pc-qr-ava img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.pc-qr-who {
  min-width: 0;
  flex: 1;
}
.pc-qr-name {
  font-size: 0.96rem;
  font-weight: 600;
  color: var(--text-primary, inherit);
}
.pc-qr-sub {
  font-size: 0.75rem;
  color: var(--text-secondary, #8b949e);
  margin-top: 2px;
}
.pc-qr-bio {
  font-size: 0.76rem;
  color: var(--text-muted, #8b949e);
  margin-top: 3px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pc-qr-frame {
  padding: 12px;
  border-radius: 16px;
  background: #ffffff;
  border: 1px solid var(--border-subtle, rgba(0, 0, 0, 0.08));
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.1);
}
.pc-qr-img {
  display: block;
  width: 216px;
  height: 216px;
}
.pc-qr-loading {
  width: 216px;
  height: 216px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: #6b7280;
  font-size: 0.8rem;
}
.pc-qr-footer {
  display: flex;
  gap: 8px;
  justify-content: center;
}
.pc-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.pc-chips-center {
  justify-content: center;
}
.pc-chip {
  font-size: 0.73rem;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--accent-soft, rgba(56, 139, 253, 0.16));
  color: var(--accent, #58a6ff);
  font-weight: 500;
}
.pc-url-row, .pc-import-bar, .pc-merge-row {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.pc-url-row input, .pc-import-bar input {
  flex: 1;
  min-width: 180px;
  font-family: var(--font-mono, monospace);
  font-size: 0.76rem;
}
.pc-import-bar input {
  font-family: inherit;
  font-size: 0.83rem;
}
.pc-merge-lbl {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.82rem;
  color: var(--text-secondary, inherit);
}
.pc-warn-box {
  margin: 0;
  width: 100%;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 11px;
  border-radius: 10px;
  font-size: 0.78rem;
  line-height: 1.45;
  color: #c2820a;
  background: color-mix(in srgb, #f0b429 12%, transparent);
  border: 1px solid color-mix(in srgb, #f0b429 35%, transparent);
}
.pc-hint {
  margin: 2px 0 0;
  font-size: 0.74rem;
  color: var(--text-muted, #8b949e);
  line-height: 1.45;
}
.pc-preview-box, .pc-result-box {
  margin-top: 14px;
  padding: 14px;
  border-radius: 14px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.14));
  background: var(--bg-elevated, rgba(255, 255, 255, 0.04));
}
.pc-preview-box.empty, .pc-result-box.empty {
  border-color: color-mix(in srgb, #f0b429 45%, transparent);
  background: color-mix(in srgb, #f0b429 8%, transparent);
}
.pc-preview-box.err {
  border-color: color-mix(in srgb, #f85149 45%, transparent);
  background: color-mix(in srgb, #f85149 8%, transparent);
}
.pc-result-box.ok {
  border-color: color-mix(in srgb, #2da44e 45%, transparent);
  background: color-mix(in srgb, #2da44e 10%, transparent);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
}
.pc-preview-msg {
  font-weight: 600;
  font-size: 0.88rem;
  margin-bottom: 10px;
}
.pc-preview-top {
  display: flex;
  gap: 14px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}
.pc-preview-imgs {
  display: flex;
  gap: 8px;
}
.pc-thumb-wrap {
  text-align: center;
  font-size: 0.72rem;
  color: var(--text-muted, #8b949e);
}
.pc-thumb-wrap img {
  display: block;
  width: 72px;
  height: 72px;
  border-radius: 12px;
  object-fit: cover;
  margin-bottom: 3px;
}
.pc-preview-info {
  flex: 1;
  min-width: 200px;
}
.pc-preview-name {
  font-size: 0.98rem;
  font-weight: 600;
}
.pc-preview-bio {
  margin: 6px 0;
  font-size: 0.83rem;
}
</style>
