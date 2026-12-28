<script setup lang="ts">

import { computed, ref, watch } from "vue";
import type { RichBubbleAction, RichBubbleCard, RichBubbleTodoItem } from "../../shared/protocol";

const props = defineProps<{
  card: RichBubbleCard;
  anchorStyle?: Record<string, string | undefined>;
}>();

const emit = defineEmits<{
  (e: "toggle-todo", item: RichBubbleTodoItem): void;
  (e: "action", action: RichBubbleAction): void;
  (e: "dismiss"): void;
  (e: "hover-change", hovering: boolean): void;
}>();

const rootEl = ref<HTMLElement | null>(null);
const localDone = ref<Record<number, boolean>>({});
const imageExpanded = ref(false);

watch(
  () => props.card.id ?? props.card.title,
  () => {
    localDone.value = {};
    imageExpanded.value = false;
  },
);

function isTodoDone(t: RichBubbleTodoItem): boolean {
  return Boolean(localDone.value[t.id] ?? t.done);
}

function onToggleTodo(t: RichBubbleTodoItem) {
  if (isTodoDone(t)) return;
  localDone.value = { ...localDone.value, [t.id]: true };
  emit("toggle-todo", t);
}

function onActionClick(a: RichBubbleAction) {
  if (a.kind === "close_todo" && typeof a.todoId === "number") {
    localDone.value = { ...localDone.value, [a.todoId]: true };
  }
  emit("action", a);
}

const badgeLabel = computed(() => {
  if (props.card.badge) return props.card.badge;
  switch (props.card.kind) {
    case "todo_checklist": return "待办提醒";
    case "weather": return "实时天气";
    case "media": return "画面速览";
    case "confirm": return "快捷确认";
    default: return "桌面速报";
  }
});

const weatherKind = computed(() => props.card.weather?.code ?? "partly_cloudy");

defineExpose({
  getRootEl: () => rootEl.value,
});
</script>

<template>
  <div
    ref="rootEl"
    class="rb-card"
    :class="[`rb-kind-${card.kind}`, { 'rb-img-open': imageExpanded }]"
    :style="anchorStyle"
    @pointerdown.stop
    @mouseenter="emit('hover-change', true)"
    @mouseleave="emit('hover-change', false)"
  >
    <div class="rb-head">
      <span class="rb-badge">
        <span class="rb-dot" aria-hidden="true"></span>
        {{ badgeLabel }}
      </span>
      <button class="rb-close" type="button" title="收起气泡" @click.stop="emit('dismiss')">×</button>
    </div>

    <div v-if="card.weather" class="rb-weather">
      <div class="rb-w-icon" aria-hidden="true">
        <svg v-if="weatherKind === 'clear'" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <circle cx="12" cy="12" r="4.5" />
          <path d="M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6" />
        </svg>
        <svg v-else-if="weatherKind === 'rain' || weatherKind === 'storm'" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M6.5 15h11a3.5 3.5 0 0 0 .5-6.96A5 5 0 0 0 8.2 6.8 4 4 0 0 0 6.5 15Z" />
          <path d="M9 18.2l-1 2.3M13 18.2l-1 2.3M17 18.2l-1 2.3" />
        </svg>
        <svg v-else-if="weatherKind === 'snow'" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <path d="M6.5 14.5h11a3.5 3.5 0 0 0 .5-6.96A5 5 0 0 0 8.2 6.3 4 4 0 0 0 6.5 14.5Z" />
          <circle cx="9" cy="18.5" r="0.9" fill="currentColor" /><circle cx="12.5" cy="19.5" r="0.9" fill="currentColor" /><circle cx="16" cy="18.5" r="0.9" fill="currentColor" />
        </svg>
        <svg v-else viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M7 17h10.5a3.5 3.5 0 0 0 .6-6.95A5.2 5.2 0 0 0 8 8.3 4.2 4.2 0 0 0 7 17Z" />
        </svg>
      </div>
      <div class="rb-w-main">
        <div class="rb-w-top">
          <span class="rb-w-temp">{{ card.weather.temp }}</span>
          <span class="rb-w-cond">{{ card.weather.condition }}</span>
          <span v-if="card.weather.range" class="rb-w-range">{{ card.weather.range }}</span>
        </div>
        <div v-if="card.weather.city || card.weather.tip" class="rb-w-sub">
          <span v-if="card.weather.city">{{ card.weather.city }}</span>
          <span v-if="card.weather.city && card.weather.tip" class="rb-sep">·</span>
          <span v-if="card.weather.tip" class="rb-w-tip">{{ card.weather.tip }}</span>
        </div>
      </div>
    </div>

    <p v-if="card.title && !(card.kind === 'todo_checklist' && card.todos?.length === 1)" class="rb-title">{{ card.title }}</p>
    <p v-if="card.body" class="rb-body">{{ card.body }}</p>

    <div v-if="card.todos?.length" class="rb-todos">
      <button
        v-for="t in card.todos"
        :key="t.id"
        type="button"
        class="rb-todo"
        :class="{ done: isTodoDone(t) }"
        @click.stop="onToggleTodo(t)"
      >
        <span class="rb-check" aria-hidden="true">
          <svg v-if="isTodoDone(t)" viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3.2 8.4l3.1 3.1 6.5-6.6" />
          </svg>
        </span>
        <span class="rb-todo-text">{{ t.what }}</span>
        <span v-if="t.dueLabel" class="rb-todo-due">{{ t.dueLabel }}</span>
      </button>
    </div>

    <div v-if="card.image?.src" class="rb-media">
      <button
        type="button"
        class="rb-thumb-btn"
        :title="imageExpanded ? '点击收起缩略图' : '点击放大预览'"
        @click.stop="imageExpanded = !imageExpanded"
      >
        <img :src="card.image.src" :alt="card.image.caption || card.title || '预览图'" class="rb-thumb" :class="{ expanded: imageExpanded }" />
      </button>
      <p v-if="card.image.caption" class="rb-caption">{{ card.image.caption }}</p>
    </div>

    <div v-if="card.actions?.length" class="rb-actions">
      <button
        v-for="a in card.actions"
        :key="a.id"
        type="button"
        class="rb-btn"
        :class="[`rb-btn-${a.tone || 'ghost'}`]"
        @click.stop="onActionClick(a)"
      >
        {{ a.label }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.rb-card {
  position: absolute;
  left: 50%;
  top: 12px;
  transform: translateX(-50%);
  z-index: 10;
  width: min(92%, 284px);
  min-width: 214px;
  box-sizing: border-box;
  padding: 10px 12px 10px;
  border-radius: 15px;
  text-align: left;
  color: var(--ink, #f4f1ea);
  background: rgba(15, 16, 22, 0.93);
  border: 1px solid rgba(255, 255, 255, 0.14);
  backdrop-filter: blur(20px) saturate(1.2);
  box-shadow: 0 14px 34px rgba(0, 0, 0, 0.54), inset 0 1px 0 rgba(255, 255, 255, 0.12);
  animation: rbPop 0.2s cubic-bezier(0.22, 1, 0.36, 1);
  pointer-events: auto;
  user-select: none;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.18) transparent;
}
.rb-card::-webkit-scrollbar {
  width: 4px;
  height: 4px;
}
.rb-card::-webkit-scrollbar-track {
  background: transparent;
}
.rb-card::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.18);
  border-radius: 999px;
}

.rb-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.rb-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 0.68em;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--gold, #d9a86c);
}

.rb-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--gold, #d9a86c);
  box-shadow: 0 0 8px rgba(217, 168, 108, 0.72);
}

.rb-kind-todo_checklist .rb-dot {
  background: var(--ok, #4bd087);
  box-shadow: 0 0 8px rgba(75, 208, 135, 0.75);
}

.rb-close {
  border: none;
  background: rgba(255, 255, 255, 0.07);
  color: var(--sub, #b9b2a7);
  width: 20px;
  height: 20px;
  border-radius: 999px;
  display: grid;
  place-items: center;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  transition: background 0.14s, color 0.14s;
}

.rb-close:hover {
  background: rgba(255, 255, 255, 0.16);
  color: var(--ink, #f4f1ea);
}

.rb-weather {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 9px;
  margin-bottom: 7px;
  border-radius: 11px;
  background: linear-gradient(135deg, rgba(217, 168, 108, 0.14), rgba(255, 255, 255, 0.04));
  border: 1px solid rgba(217, 168, 108, 0.22);
}

.rb-w-icon {
  color: var(--gold, #d9a86c);
  flex-shrink: 0;
  display: grid;
  place-items: center;
}

.rb-w-main {
  min-width: 0;
  flex: 1;
}

.rb-w-top {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.rb-w-temp {
  font-size: 1.24em;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.05;
  color: var(--ink, #f4f1ea);
}

.rb-w-cond {
  font-size: 0.78em;
  font-weight: 600;
  color: #f2d5ad;
}

.rb-w-range {
  margin-left: auto;
  font-size: 0.7em;
  font-variant-numeric: tabular-nums;
  color: var(--sub, #b9b2a7);
}

.rb-w-sub {
  margin-top: 2px;
  font-size: 0.69em;
  color: var(--sub, #b9b2a7);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rb-sep {
  margin: 0 4px;
  opacity: 0.6;
}

.rb-w-tip {
  color: #e7c79a;
}

.rb-title {
  margin: 0 0 3px;
  font-size: 0.82em;
  font-weight: 600;
  line-height: 1.38;
  color: var(--ink, #f4f1ea);
  word-break: break-word;
}

.rb-body {
  margin: 0;
  font-size: 0.74em;
  line-height: 1.46;
  color: var(--sub, #b9b2a7);
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.rb-todos {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 7px;
}

.rb-todo {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 5px 7px;
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.05);
  color: var(--ink, #f4f1ea);
  font-size: 0.74em;
  text-align: left;
  cursor: pointer;
  transition: background 0.14s, border-color 0.14s, opacity 0.18s;
}

.rb-todo:hover:not(.done) {
  background: rgba(217, 168, 108, 0.14);
  border-color: rgba(217, 168, 108, 0.36);
}

.rb-todo.done {
  opacity: 0.6;
  border-color: rgba(75, 208, 135, 0.28);
  background: rgba(75, 208, 135, 0.08);
}

.rb-check {
  width: 15px;
  height: 15px;
  border-radius: 5px;
  border: 1.5px solid rgba(217, 168, 108, 0.65);
  display: grid;
  place-items: center;
  flex-shrink: 0;
  color: #101218;
  transition: background 0.15s, border-color 0.15s;
}

.rb-todo.done .rb-check {
  background: var(--ok, #4bd087);
  border-color: var(--ok, #4bd087);
}

.rb-todo-text {
  flex: 1;
  min-width: 0;
  white-space: normal;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  line-height: 1.38;
}

.rb-todo.done .rb-todo-text {
  text-decoration: line-through;
}

.rb-todo-due {
  font-size: 0.88em;
  color: var(--gold, #d9a86c);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.rb-media {
  margin-top: 7px;
}

.rb-thumb-btn {
  display: block;
  width: 100%;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 10px;
  overflow: hidden;
  background: rgba(0, 0, 0, 0.35);
  cursor: zoom-in;
}

.rb-img-open .rb-thumb-btn {
  cursor: zoom-out;
}

.rb-thumb {
  display: block;
  width: 100%;
  max-height: 108px;
  object-fit: cover;
  transition: max-height 0.22s ease;
}

.rb-thumb.expanded {
  max-height: 220px;
  object-fit: contain;
}

.rb-caption {
  margin: 4px 0 0;
  font-size: 0.68em;
  color: var(--sub, #b9b2a7);
}

.rb-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

.rb-btn {
  flex: 1;
  padding: 5px 9px;
  border-radius: 9px;
  font-size: 0.72em;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  border: 1px solid rgba(255, 255, 255, 0.13);
  background: rgba(255, 255, 255, 0.07);
  color: var(--ink, #f4f1ea);
  transition: background 0.14s, border-color 0.14s;
}

.rb-btn:hover {
  background: rgba(255, 255, 255, 0.15);
}

.rb-btn-primary {
  border-color: rgba(75, 208, 135, 0.45);
  background: rgba(75, 208, 135, 0.16);
  color: #c8f7dc;
}

.rb-btn-primary:hover {
  background: rgba(75, 208, 135, 0.26);
}

.rb-btn-danger {
  border-color: rgba(240, 110, 110, 0.45);
  background: rgba(240, 110, 110, 0.16);
  color: #ffd0d0;
}

.rb-btn:focus-visible,
.rb-todo:focus-visible,
.rb-close:focus-visible {
  outline: 2px solid var(--gold, #d9a86c);
  outline-offset: 1px;
}

@keyframes rbPop {
  from {
    opacity: 0;
    transform: translateX(-50%) translateY(4px) scale(0.96);
  }
  to {
    opacity: 1;
    transform: translateX(-50%) translateY(0) scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .rb-card {
    animation: none;
  }
}
</style>
