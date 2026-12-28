<script setup lang="ts">
import { onMounted, ref } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import UiIcon from "./UiIcon.vue";

interface VoiceMacroStep {
  kind: "pc_volume" | "pc_media" | "desk_mode" | "privacy" | "pet_say" | "pet_emotion" | "smart_home_phrase";
  volume?: number | "mute" | "unmute";
  mediaAction?: "play_pause" | "next" | "prev";
  deskMode?: "normal" | "dim" | "off";
  privacyOn?: boolean;
  text?: string;
  emotion?: string;
  phrase?: string;
}

interface VoiceMacroRule {
  id: string;
  name: string;
  phrases: string[];
  enabled: boolean;
  steps: VoiceMacroStep[];
  builtin?: boolean;
  runCount: number;
}

const API = `http://127.0.0.1:${BRAIN_PORT}`;
const macros = ref<VoiceMacroRule[]>([]);
const notice = ref("");
const busy = ref(false);

const draftOpen = ref(false);
const draftName = ref("");
const draftPhrases = ref("");
const draftDesk = ref<"" | "normal" | "dim" | "off">("dim");
const draftVolume = ref<string>("30");
const draftHomePhrase = ref("");
const draftSay = ref("");

async function refreshMacros() {
  try {
    const r = await fetch(`${API}/api/voice-macros`);
    const d = (await r.json()) as { ok?: boolean; macros?: VoiceMacroRule[] };
    if (d.ok && Array.isArray(d.macros)) macros.value = d.macros;
  } catch {  }
}

async function runMacroNow(id: string) {
  busy.value = true;
  notice.value = "";
  try {
    const r = await fetch(`${API}/api/voice-macros/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const d = (await r.json()) as { ok?: boolean; summary?: string; error?: string };
    notice.value = d.ok ? d.summary || "已执行" : `执行失败：${d.error || "未知错误"}`;
    await refreshMacros();
  } finally {
    busy.value = false;
  }
}

async function toggleMacroNow(m: VoiceMacroRule) {
  const r = await fetch(`${API}/api/voice-macros`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: m.id, toggleOnly: true, enabled: !m.enabled }),
  });
  const d = (await r.json()) as { ok?: boolean; macros?: VoiceMacroRule[] };
  if (d.ok && d.macros) macros.value = d.macros;
}

async function deleteMacroNow(id: string) {
  const r = await fetch(`${API}/api/voice-macros?id=${encodeURIComponent(id)}`, { method: "DELETE" });
  const d = (await r.json()) as { ok?: boolean; macros?: VoiceMacroRule[] };
  if (d.ok && d.macros) macros.value = d.macros;
}

async function createMacroNow() {
  const name = draftName.value.trim();
  const phrases = draftPhrases.value
    .split(/[，,、/\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!name) { notice.value = "请填写口令名称"; return; }
  const steps: VoiceMacroStep[] = [];
  if (draftDesk.value) steps.push({ kind: "desk_mode", deskMode: draftDesk.value });
  const volTrim = draftVolume.value.trim();
  if (volTrim === "mute" || volTrim === "unmute") {
    steps.push({ kind: "pc_volume", volume: volTrim });
  } else if (volTrim !== "" && Number.isFinite(Number(volTrim))) {
    steps.push({ kind: "pc_volume", volume: Math.max(0, Math.min(100, Math.round(Number(volTrim)))) });
  }
  if (draftHomePhrase.value.trim()) {
    steps.push({ kind: "smart_home_phrase", phrase: draftHomePhrase.value.trim() });
  }
  if (draftSay.value.trim()) {
    steps.push({ kind: "pet_say", text: draftSay.value.trim() });
  }
  if (!steps.length) { notice.value = "至少填写一个动作步骤"; return; }

  busy.value = true;
  try {
    const r = await fetch(`${API}/api/voice-macros`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, phrases: phrases.length ? phrases : [name], steps, enabled: true }),
    });
    const d = (await r.json()) as { ok?: boolean; macros?: VoiceMacroRule[]; error?: string };
    if (d.ok && d.macros) {
      macros.value = d.macros;
      draftName.value = "";
      draftPhrases.value = "";
      draftHomePhrase.value = "";
      draftSay.value = "";
      draftOpen.value = false;
      notice.value = `已保存口令「${name}」，直接说出即可执行`;
    } else {
      notice.value = d.error || "保存失败";
    }
  } finally {
    busy.value = false;
  }
}

function stepLabel(s: VoiceMacroStep): string {
  switch (s.kind) {
    case "desk_mode":
      return s.deskMode === "off" ? "副屏熄屏" : s.deskMode === "dim" ? "副屏暗屏" : "副屏亮屏";
    case "pc_volume":
      return s.volume === "mute" ? "电脑静音" : s.volume === "unmute" ? "恢复声音" : `音量 ${s.volume}%`;
    case "pc_media":
      return s.mediaAction === "next" ? "下一首" : s.mediaAction === "prev" ? "上一首" : "播放/暂停";
    case "privacy":
      return s.privacyOn ? "开隐私模式" : "关隐私模式";
    case "smart_home_phrase":
      return `家居：${s.phrase}`;
    case "pet_emotion":
      return `表情：${s.emotion}`;
    case "pet_say":
      return `播报：${(s.text || "").slice(0, 18)}`;
  }
}

onMounted(() => { void refreshMacros(); });
</script>

<template>
  <section class="at-card vm-card">
    <div class="at-card-head">
      <div class="vm-head-copy">
        <h3 class="at-card-title"><UiIcon name="mic" :size="15" /> 自定义语音口令</h3>
        <p class="vm-sub">一句话触发多步操作，也可直接说「新建口令「名称」：音量调到 30，副屏熄屏」</p>
      </div>
      <button type="button" class="wx-btn sm" @click="draftOpen = !draftOpen">
        {{ draftOpen ? "收起" : "+ 新建口令" }}
      </button>
    </div>

    <div v-if="draftOpen" class="vm-form">
      <div class="vm-row">
        <input v-model="draftName" class="tf-input vm-in" placeholder="口令名称（如：深夜观影）" />
        <input v-model="draftPhrases" class="tf-input vm-in" placeholder="触发口令，逗号分隔（如：深夜观影,看电影模式）" />
      </div>
      <div class="vm-row">
        <select v-model="draftDesk" class="tf-input vm-sel" title="副屏模式">
          <option value="">不调整副屏</option>
          <option value="normal">副屏亮屏</option>
          <option value="dim">副屏暗屏</option>
          <option value="off">副屏熄屏</option>
        </select>
        <input v-model="draftVolume" class="tf-input vm-in sm" placeholder="音量 0-100 / mute / 留空" title="留空则不调音量" />
        <input v-model="draftHomePhrase" class="tf-input vm-in" placeholder="智能家居短句（可选，如：打开书桌灯）" />
      </div>
      <div class="vm-row">
        <input v-model="draftSay" class="tf-input vm-in" placeholder="执行完桌宠说一句（可选）" />
        <button type="button" class="wx-btn sm primary" :disabled="busy" @click="createMacroNow">保存口令</button>
      </div>
    </div>

    <div v-if="notice" class="at-notice ok vm-notice">
      <UiIcon name="check-circle" :size="14" />
      <span>{{ notice }}</span>
    </div>

    <div v-if="macros.length" class="at-list">
      <div v-for="m in macros" :key="m.id" class="at-row vm-item" :class="{ off: !m.enabled }">
        <div class="vm-item-main">
          <div class="vm-item-top">
            <b>{{ m.name }}</b>
            <span v-for="p in m.phrases" :key="p" class="at-pill accent">「{{ p }}」</span>
            <span v-if="m.runCount > 0" class="vm-count">已运行 {{ m.runCount }} 次</span>
          </div>
          <div class="vm-steps">
            <span v-for="(s, idx) in m.steps" :key="idx" class="at-pill">{{ idx + 1 }}. {{ stepLabel(s) }}</span>
          </div>
        </div>
        <div class="vm-actions">
          <button type="button" class="wx-btn sm" :disabled="busy" @click="runMacroNow(m.id)">试运行</button>
          <button type="button" class="wx-btn sm" @click="toggleMacroNow(m)">{{ m.enabled ? "已启用" : "已停用" }}</button>
          <button v-if="!m.builtin" type="button" class="wx-btn sm danger" @click="deleteMacroNow(m.id)">删</button>
        </div>
      </div>
    </div>
    <p v-else class="at-empty">暂无自定义语音口令，点击右上角「+ 新建口令」即可创建。</p>
  </section>
</template>

<style scoped>
.vm-card { display: flex; flex-direction: column; gap: 10px; }
.vm-head-copy { min-width: 0; flex: 1; }
.vm-sub { margin: 4px 0 0; font-size: 0.78rem; color: var(--text-secondary); line-height: 1.5; }
.vm-form { display: flex; flex-direction: column; gap: 8px; padding: 12px; border-radius: 11px; background: var(--bg-elevated); border: 1px solid var(--border-subtle); }
.vm-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.vm-in, .vm-sel { flex: 1; min-width: 140px; }
.vm-in.sm { flex: 0 1 180px; }
.vm-notice { margin: 2px 0; }
.vm-item { align-items: center; gap: 12px; }
.vm-item.off { opacity: 0.52; }
.vm-item-main { display: flex; flex-direction: column; gap: 6px; min-width: 0; flex: 1; }
.vm-item-top { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 0.85rem; color: var(--text-primary); }
.vm-count { font-size: 0.72rem; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.vm-steps { display: flex; flex-wrap: wrap; gap: 5px; }
.vm-actions { display: flex; gap: 6px; flex-shrink: 0; flex-wrap: wrap; }
</style>
