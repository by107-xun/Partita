<script setup lang="ts">
import { computed, ref } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";

export interface AirRadialSlot {
  key: string;
  label: string;
  badge: string;
}

const props = withDefaults(
  defineProps<{
    openMode: "none" | "radial" | "keypad";
    dictating?: boolean;
    slots?: AirRadialSlot[];
  }>(),
  {
    dictating: false,
  },
);

const emit = defineEmits<{
  (e: "close"): void;
  (e: "switch-mode", mode: "radial" | "keypad"): void;
  (e: "toggle-dictate"): void;
  (e: "feedback", text: string): void;
}>();

const BRAIN_HTTP = `http://127.0.0.1:${BRAIN_PORT}`;
const rootEl = ref<HTMLElement | null>(null);
const draft = ref("");
const activeWedge = ref<string>("");
const shiftOn = ref(false);

const DEFAULT_SLOTS: AirRadialSlot[] = [
  { key: "play_pause", label: "播放/暂停", badge: "⏯" },
  { key: "vol_up", label: "音量 +", badge: "🔊" },
  { key: "next_track", label: "下一首", badge: "⏭" },
  { key: "copy", label: "复制", badge: "📋" },
  { key: "paste", label: "粘贴", badge: "📥" },
  { key: "alt_tab", label: "切窗口", badge: "⧉" },
  { key: "vol_down", label: "音量 -", badge: "🔉" },
  { key: "win_d", label: "回桌面", badge: "🖥" },
];

const wheelSlots = computed(() => (props.slots?.length === 8 ? props.slots : DEFAULT_SLOTS));

const wheelItems = computed(() =>
  wheelSlots.value.map((slot, idx) => {
    const angleDeg = -90 + idx * 45;
    const rad = (angleDeg * Math.PI) / 180;
    const r = 74;
    return {
      ...slot,
      x: Math.round(Math.cos(rad) * r),
      y: Math.round(Math.sin(rad) * r),
    };
  }),
);

const KB_ROWS = [
  ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
  ["q", "w", "e", "r", "t", "y", "u", "i", "o", "p"],
  ["a", "s", "d", "f", "g", "h", "j", "k", "l"],
  ["z", "x", "c", "v", "b", "n", "m"],
];

async function sendKey(key: string, label: string) {
  activeWedge.value = key;
  setTimeout(() => { if (activeWedge.value === key) activeWedge.value = ""; }, 260);
  try {
    await fetch(`${BRAIN_HTTP}/api/air-gesture/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key }),
    });
    emit("feedback", `已执行：${label}`);
  } catch {  }
}

function appendChar(ch: string) {
  draft.value += shiftOn.value ? ch.toUpperCase() : ch;
  if (shiftOn.value) shiftOn.value = false;
}

async function flushDraft() {
  const txt = draft.value;
  if (!txt) return;
  draft.value = "";
  try {
    await fetch(`${BRAIN_HTTP}/api/air-gesture/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ typeText: txt }),
    });
    emit("feedback", `已输入：${txt.slice(0, 16)}`);
  } catch {  }
}

defineExpose({
  getRootEl: () => rootEl.value,
});
</script>

<template>
  <div v-if="openMode !== 'none'" ref="rootEl" class="ard-wrap" :class="`ard-${openMode}`" @pointerdown.stop @click.stop>
    <div class="ard-bar">
      <div class="ard-tabs">
        <button type="button" class="ard-tab" :class="{ on: openMode === 'radial' }" @click="emit('switch-mode', 'radial')">快捷轮盘</button>
        <button type="button" class="ard-tab" :class="{ on: openMode === 'keypad' }" @click="emit('switch-mode', 'keypad')">快捷键盘</button>
      </div>
      <button type="button" class="ard-dict" :class="{ on: dictating }" title="语音听写：把说的话直接输入当前窗口" @click="emit('toggle-dictate')">
        {{ dictating ? "听写中…" : "听写" }}
      </button>
      <button type="button" class="ard-x" title="收起" @click="emit('close')">×</button>
    </div>

    <div v-if="openMode === 'radial'" class="ard-wheel">
      <div class="ard-ring" aria-hidden="true"></div>
      <button
        type="button"
        class="ard-hub"
        :class="{ live: dictating }"
        title="点击切换一键语音听写"
        @click="emit('toggle-dictate')"
      >
        <span class="ard-hub-ic">{{ dictating ? "●" : "🎙" }}</span>
        <span class="ard-hub-lb">{{ dictating ? "听写中" : "听写" }}</span>
      </button>
      <button
        v-for="item in wheelItems"
        :key="item.key"
        type="button"
        class="ard-node"
        :class="{ hit: activeWedge === item.key }"
        :style="{ transform: `translate(calc(-50% + ${item.x}px), calc(-50% + ${item.y}px))` }"
        @click="sendKey(item.key, item.label)"
      >
        <span class="ard-node-ic">{{ item.badge }}</span>
        <span class="ard-node-lb">{{ item.label }}</span>
      </button>
    </div>

    <div v-else class="ard-kb">
      <div class="ard-draft-row">
        <input
          v-model="draft"
          class="ard-draft"
          placeholder="输入文字，点击发送到当前窗口…"
          @keyup.enter="flushDraft"
        />
        <button type="button" class="ard-send" :disabled="!draft" @click="flushDraft">发送</button>
      </div>
      <div v-for="(row, rIdx) in KB_ROWS" :key="rIdx" class="ard-row">
        <button
          v-for="ch in row"
          :key="ch"
          type="button"
          class="ard-key"
          @click="appendChar(ch)"
        >
          {{ shiftOn ? ch.toUpperCase() : ch }}
        </button>
      </div>
      <div class="ard-row ard-fn-row">
        <button type="button" class="ard-key fn" :class="{ on: shiftOn }" @click="shiftOn = !shiftOn">⇧</button>
        <button type="button" class="ard-key fn" @click="sendKey('esc', 'Esc')">Esc</button>
        <button type="button" class="ard-key space" @click="draft ? (draft += ' ') : sendKey('space', '空格')">空格</button>
        <button type="button" class="ard-key fn" @click="draft ? (draft = draft.slice(0, -1)) : sendKey('backspace', '退格')">⌫</button>
        <button type="button" class="ard-key fn ok" @click="draft ? flushDraft() : sendKey('enter', '回车')">↵</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ard-wrap {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  z-index: 14;
  border-radius: 16px;
  padding: 9px 10px 10px;
  color: var(--ink, #f4f1ea);
  background: rgba(14, 15, 22, 0.95);
  border: 1px solid rgba(217, 168, 108, 0.38);
  backdrop-filter: blur(22px) saturate(1.2);
  box-shadow: 0 18px 42px rgba(0, 0, 0, 0.62), inset 0 1px 0 rgba(255, 255, 255, 0.12);
  pointer-events: auto;
  user-select: none;
}

.ard-radial {
  width: 224px;
}

.ard-keypad {
  width: min(96%, 304px);
}

.ard-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}

.ard-tabs {
  display: inline-flex;
  background: rgba(255, 255, 255, 0.06);
  border-radius: 8px;
  padding: 2px;
  gap: 2px;
}

.ard-tab {
  border: none;
  background: transparent;
  color: var(--sub, #b9b2a7);
  font-size: 0.68em;
  padding: 3px 7px;
  border-radius: 6px;
  cursor: pointer;
}

.ard-tab.on {
  background: rgba(217, 168, 108, 0.24);
  color: var(--ink, #f4f1ea);
  font-weight: 600;
}

.ard-dict {
  margin-left: auto;
  border: 1px solid rgba(217, 168, 108, 0.35);
  background: rgba(217, 168, 108, 0.14);
  color: #f3d5aa;
  font-size: 0.67em;
  border-radius: 999px;
  padding: 2px 8px;
  cursor: pointer;
}

.ard-dict.on {
  border-color: rgba(240, 110, 110, 0.65);
  background: rgba(240, 110, 110, 0.24);
  color: #ffd7d7;
}

.ard-x {
  border: none;
  background: rgba(255, 255, 255, 0.08);
  color: var(--sub, #b9b2a7);
  width: 20px;
  height: 20px;
  border-radius: 999px;
  cursor: pointer;
  line-height: 1;
}

.ard-wheel {
  position: relative;
  width: 202px;
  height: 202px;
  margin: 0 auto;
}

.ard-ring {
  position: absolute;
  inset: 22px;
  border-radius: 50%;
  border: 1px dashed rgba(217, 168, 108, 0.28);
}

.ard-hub {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: 56px;
  height: 56px;
  border-radius: 50%;
  border: 1px solid rgba(217, 168, 108, 0.45);
  background: radial-gradient(circle, rgba(217, 168, 108, 0.22), rgba(20, 22, 30, 0.94));
  color: var(--ink, #f4f1ea);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: transform 0.14s, box-shadow 0.14s;
}

.ard-hub:hover {
  transform: translate(-50%, -50%) scale(1.06);
  box-shadow: 0 0 18px rgba(217, 168, 108, 0.35);
}

.ard-hub.live {
  border-color: rgba(240, 110, 110, 0.8);
  color: #ffb8b8;
  box-shadow: 0 0 18px rgba(240, 110, 110, 0.45);
}

.ard-hub-ic {
  font-size: 13px;
  line-height: 1;
}

.ard-hub-lb {
  font-size: 9px;
  margin-top: 2px;
  opacity: 0.85;
}

.ard-node {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 46px;
  height: 46px;
  border-radius: 13px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(26, 28, 38, 0.92);
  color: var(--ink, #f4f1ea);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: border-color 0.14s, background 0.14s, box-shadow 0.14s;
}

.ard-node:hover,
.ard-node.hit {
  border-color: rgba(217, 168, 108, 0.72);
  background: rgba(217, 168, 108, 0.22);
  box-shadow: 0 0 14px rgba(217, 168, 108, 0.34);
}

.ard-node-ic {
  font-size: 13px;
  line-height: 1.05;
}

.ard-node-lb {
  font-size: 8.5px;
  margin-top: 2px;
  color: var(--sub, #b9b2a7);
  white-space: nowrap;
}

.ard-kb {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ard-draft-row {
  display: flex;
  gap: 5px;
  margin-bottom: 3px;
}

.ard-draft {
  flex: 1;
  min-width: 0;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.06);
  color: var(--ink, #f4f1ea);
  font-size: 0.72em;
  padding: 4px 7px;
  outline: none;
}

.ard-send {
  border: 1px solid rgba(75, 208, 135, 0.45);
  background: rgba(75, 208, 135, 0.18);
  color: #c8f7dc;
  border-radius: 8px;
  padding: 4px 9px;
  font-size: 0.7em;
  cursor: pointer;
}

.ard-send:disabled {
  opacity: 0.45;
  cursor: default;
}

.ard-row {
  display: flex;
  justify-content: center;
  gap: 3px;
}

.ard-key {
  min-width: 24px;
  height: 25px;
  padding: 0 4px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.07);
  color: var(--ink, #f4f1ea);
  font-size: 0.72em;
  cursor: pointer;
}

.ard-key:hover {
  background: rgba(217, 168, 108, 0.24);
  border-color: rgba(217, 168, 108, 0.52);
}

.ard-key.space {
  flex: 1;
  max-width: 112px;
}

.ard-key.fn {
  min-width: 34px;
  font-size: 0.68em;
}

.ard-key.fn.on {
  background: rgba(217, 168, 108, 0.3);
  border-color: rgba(217, 168, 108, 0.7);
}

.ard-key.fn.ok {
  border-color: rgba(75, 208, 135, 0.45);
  background: rgba(75, 208, 135, 0.16);
  color: #c8f7dc;
}
</style>
