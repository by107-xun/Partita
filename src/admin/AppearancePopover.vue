<script setup lang="ts">

import { ref } from "vue";
import UiIcon from "../components/UiIcon.vue";
import {
  ACCENT_PRESETS,
  appearance,
  compressImageFileToDataUrl,
  resolvedAccent,
  resolvedTheme,
  toggleQuickTheme,
  type ThemeMode,
} from "./theme";

const open = ref(false);
const uploadBusy = ref(false);
const uploadErr = ref("");
const fileInput = ref<HTMLInputElement | null>(null);

const MODES: Array<{ id: ThemeMode; label: string }> = [
  { id: "dark", label: "深色" },
  { id: "light", label: "浅色" },
  { id: "auto", label: "跟随系统" },
];

function selectAccent(id: string) {
  appearance.accentId = id;
}

function onCustomColor(e: Event) {
  const v = (e.target as HTMLInputElement).value;
  if (/^#[0-9a-fA-F]{6}$/.test(v)) {
    appearance.customAccent = v;
    appearance.accentId = "custom";
  }
}

function pickBgImage() {
  fileInput.value?.click();
}

async function onBgFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = "";
  if (!f) return;
  uploadBusy.value = true;
  uploadErr.value = "";
  try {
    appearance.bgImage = await compressImageFileToDataUrl(f, 1600, 0.82);
  } catch (err) {
    uploadErr.value = err instanceof Error ? err.message : "图片读取失败";
  } finally {
    uploadBusy.value = false;
  }
}

function clearBg() {
  appearance.bgImage = "";
}
</script>

<template>
  <div class="appear-wrap">
    <button
      class="theme-pill"
      type="button"
      :title="resolvedTheme === 'dark' ? '切换到浅色模式' : '切换到深色模式'"
      @click="toggleQuickTheme"
    >
      <UiIcon :name="resolvedTheme === 'dark' ? 'sun' : 'moon'" :size="14" />
      <span class="pill-txt">{{ resolvedTheme === "dark" ? "浅色" : "深色" }}</span>
    </button>

    <button
      class="theme-pill"
      :class="{ active: open }"
      type="button"
      @click="open = !open"
    >
      <UiIcon name="palette" :size="14" />
      <span class="pill-txt">自定义外观</span>
    </button>

    <div v-if="open" class="appear-backdrop" @click="open = false"></div>
    <div v-if="open" class="appear-pop" role="dialog" aria-label="自定义外观">
      <div class="ap-head">
        <strong>自定义外观</strong>
        <button class="ap-close" type="button" @click="open = false">完成</button>
      </div>

      <div class="ap-sec">
        <div class="ap-label">主题模式</div>
        <div class="ap-seg">
          <button
            v-for="m in MODES"
            :key="m.id"
            type="button"
            class="ap-seg-btn"
            :class="{ on: appearance.mode === m.id }"
            @click="appearance.mode = m.id"
          >
            {{ m.label }}
          </button>
        </div>
      </div>

      <div class="ap-sec">
        <div class="ap-label">强调色调 <span class="ap-hex">{{ resolvedAccent }}</span></div>
        <div class="ap-swatches">
          <button
            v-for="p in ACCENT_PRESETS"
            :key="p.id"
            type="button"
            class="accent-dot"
            :class="{ on: appearance.accentId === p.id }"
            :style="{ background: resolvedTheme === 'light' ? p.light : p.dark }"
            :title="p.label"
            @click="selectAccent(p.id)"
          />
          <label class="accent-custom" :class="{ on: appearance.accentId === 'custom' }" title="自定义色盘">
            <input type="color" :value="appearance.customAccent" @input="onCustomColor" @change="onCustomColor" />
            <span>自选</span>
          </label>
        </div>
      </div>

      <div class="ap-sec">
        <div class="ap-label">自定义背景图（本地保存，不上传云端）</div>
        <input ref="fileInput" type="file" accept="image/*" hidden @change="onBgFile" />
        <div class="ap-bg-row">
          <button type="button" class="ap-btn" :disabled="uploadBusy" @click="pickBgImage">
            {{ uploadBusy ? "处理中…" : (appearance.bgImage ? "更换图片" : "上传背景图") }}
          </button>
          <button v-if="appearance.bgImage" type="button" class="ap-btn ghost" @click="clearBg">清除</button>
        </div>
        <p v-if="uploadErr" class="ap-err">{{ uploadErr }}</p>

        <template v-if="appearance.bgImage">
          <label class="ap-slider">
            <span>背景透明度 {{ Math.round(appearance.bgOpacity * 100) }}%</span>
            <input type="range" min="0.04" max="0.45" step="0.01" v-model.number="appearance.bgOpacity" />
          </label>
          <label class="ap-slider">
            <span>背景模糊 {{ appearance.bgBlur }}px</span>
            <input type="range" min="0" max="24" step="1" v-model.number="appearance.bgBlur" />
          </label>
        </template>
      </div>

      <div class="ap-sec ap-divider">
        <label class="ap-toggle-row">
          <div>
            <div class="ap-toggle-title">显示小红点提醒</div>
            <div class="ap-toggle-sub">除待确认待办显示数字外，其余待处理项合并为红点</div>
          </div>
          <input type="checkbox" v-model="appearance.showRedDot" />
        </label>
      </div>
    </div>
  </div>
</template>

<style scoped>
.appear-wrap {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
}
.theme-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-size: 12px;
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease, transform 0.12s ease;
}
.theme-pill:hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}
.theme-pill.active {
  border-color: var(--accent-border);
  background: var(--accent-soft);
}
.appear-backdrop {
  position: fixed;
  inset: 0;
  z-index: 40;
}
.appear-pop {
  position: absolute;
  top: calc(100% + 10px);
  right: 0;
  z-index: 45;
  width: 296px;
  padding: 16px;
  border-radius: 16px;
  background: var(--bg-surface);
  border: 1px solid var(--border-strong);
  box-shadow: var(--shadow-pop);
  color: var(--text-primary);
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.ap-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.ap-head strong {
  font-size: 14px;
  letter-spacing: 0.2px;
}
.ap-close {
  border: 0;
  border-radius: 999px;
  padding: 4px 12px;
  font-size: 12px;
  font-weight: 600;
  background: var(--cta-bg);
  color: var(--cta-ink);
  cursor: pointer;
}
.ap-sec {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ap-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-secondary);
}
.ap-hex {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: var(--accent);
}
.ap-seg {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 4px;
  padding: 3px;
  border-radius: 10px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}
.ap-seg-btn {
  border: 0;
  border-radius: 7px;
  padding: 6px 4px;
  font-size: 12px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transition: background 0.16s ease, color 0.16s ease;
}
.ap-seg-btn.on {
  background: var(--bg-surface);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.12);
}
.ap-swatches {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.accent-dot {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 2px solid transparent;
  cursor: pointer;
  padding: 0;
  transition: transform 0.15s ease, box-shadow 0.15s ease;
}
.accent-dot:hover {
  transform: scale(1.1);
}
.accent-dot.on {
  border-color: var(--text-primary);
  box-shadow: 0 0 0 2px var(--bg-surface) inset;
}
.accent-custom {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--bg-elevated);
  font-size: 11px;
  color: var(--text-secondary);
  cursor: pointer;
}
.accent-custom.on {
  border-color: var(--accent);
  color: var(--text-primary);
}
.accent-custom input[type="color"] {
  width: 14px;
  height: 14px;
  border: 0;
  padding: 0;
  background: transparent;
  cursor: pointer;
}
.ap-bg-row {
  display: flex;
  gap: 8px;
}
.ap-btn {
  flex: 1;
  padding: 7px 10px;
  border-radius: 10px;
  border: 1px solid var(--border-strong);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-size: 12px;
  cursor: pointer;
}
.ap-btn.ghost {
  flex: 0 0 auto;
  color: var(--text-secondary);
}
.ap-slider {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
  color: var(--text-secondary);
}
.ap-slider input[type="range"] {
  width: 100%;
  accent-color: var(--accent);
}
.ap-err {
  margin: 0;
  font-size: 11px;
  color: var(--status-err);
}
.ap-divider {
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}
.ap-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  cursor: pointer;
}
.ap-toggle-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}
.ap-toggle-sub {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
  line-height: 1.35;
}
.ap-toggle-row input[type="checkbox"] {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  cursor: pointer;
}
@media (max-width: 640px) {
  .pill-txt { display: none; }
}
</style>
