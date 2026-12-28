<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { BRAIN_PORT } from "../shared/protocol";

interface ScreenRect { x: number; y: number; w: number; h: number }
interface GuideAnnotation {
  id: string;
  stepIndex: number;
  label: string;
  hint: string;
  rect: ScreenRect;
  monitorRect?: ScreenRect;
  style: "ring" | "box" | "confirm";
  source?: "uia" | "vlm_l2";
  execPhase?: "idle" | "pre_click" | "executing" | "verified" | "no_effect" | "awaiting_confirm";
}
interface PendingGuiConfirm {
  id: string;
  tier: "ask" | "floor";
  reason: string;
  label: string;
  hint: string;
  source: "uia" | "vlm_l2";
  createdAt: number;
}
interface OverlayState {
  sessionId: string;
  state: "idle" | "guiding" | "paused_by_user" | "dormant" | "ended";
  mode: "teach" | "assist";
  goal: string;
  stepIndex: number;
  annotation: GuideAnnotation | null;
  monitorRect: ScreenRect;
  sensitiveReason: string;
  pausedAt: number | null;
  takeoverReason: string | null;
  takeoverDurationSec: number;
  canResume: boolean;
  bannerTitle: string;
  bannerSubtitle: string;
  lastResumeSummary: string;
  pendingConfirm?: PendingGuiConfirm | null;
  lastReadbackNote?: string;
  memoryTier: string;
  rawEventCount: number;
  updatedAt: number;
}

const BRAIN_HTTP = `http://127.0.0.1:${BRAIN_PORT}`;
const guide = ref<OverlayState | null>(null);
const busyAction = ref<"" | "resume" | "pause" | "stop" | "confirm" | "execute-step">("");
const capsuleEl = ref<HTMLElement | null>(null);
const nowTick = ref(Date.now());
const completionToast = ref("");
let completionTimer: number | undefined;
let es: EventSource | null = null;
let tickTimer: number | undefined;
let hitboxTimer: number | undefined;
let ro: ResizeObserver | null = null;

const isActive = computed(() => {
  const st = guide.value?.state;
  return st === "guiding" || st === "paused_by_user" || st === "dormant";
});

const livePausedSec = computed(() => {
  const p = guide.value?.pausedAt;
  if (!p || (guide.value?.state !== "paused_by_user" && guide.value?.state !== "dormant")) {
    return guide.value?.takeoverDurationSec ?? 0;
  }
  return Math.max(0, Math.round((nowTick.value - p) / 1000));
});

const isManualPause = computed(() => {
  const r = guide.value?.takeoverReason;
  return r === "voice_pause" || r === "ui_pause";
});

const targetLayout = computed(() => {
  const ann = guide.value?.annotation;
  if (!ann || guide.value?.state !== "guiding") return null;
  const mon = guide.value?.monitorRect ?? { x: 0, y: 0, w: window.screen.width, h: window.screen.height };
  const dpr = window.devicePixelRatio || 1;
  const viewW = window.innerWidth || Math.round(mon.w / dpr);
  const pad = 6;
  const left = Math.max(4, (ann.rect.x - mon.x) / dpr - pad);
  const top = Math.max(4, (ann.rect.y - mon.y) / dpr - pad);
  const width = Math.max(28, ann.rect.w / dpr + pad * 2);
  const height = Math.max(24, ann.rect.h / dpr + pad * 2);
  const placeBelow = top < 104;
  const centerX = left + width / 2;
  let align: "left" | "center" | "right" = "center";
  if (centerX < 210) align = "left";
  else if (centerX > viewW - 210) align = "right";
  return {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
    placeBelow,
    align,
  };
});

async function syncCapsuleHitbox() {
  try {
    if (!isActive.value || !capsuleEl.value) {
      await invoke("desktop_overlay_clear_capsule_rect");
      return;
    }
    const r = capsuleEl.value.getBoundingClientRect();
    const mon = guide.value?.monitorRect ?? { x: 0, y: 0, w: 1920, h: 1080 };
    const dpr = window.devicePixelRatio || 1;
    await invoke("desktop_overlay_set_capsule_rect", {
      x: Math.round(mon.x + r.left * dpr),
      y: Math.round(mon.y + r.top * dpr),
      w: Math.round(r.width * dpr),
      h: Math.round(r.height * dpr),
    });
  } catch {  }
}

function applyIncomingState(next: OverlayState) {
  const prevState = guide.value?.state;
  guide.value = next;
  if (next.state === "ended" && prevState && prevState !== "ended" && next.bannerTitle?.startsWith("✓")) {
    completionToast.value = next.bannerTitle;
    if (completionTimer) window.clearTimeout(completionTimer);
    completionTimer = window.setTimeout(() => {
      completionToast.value = "";
    }, 2500);
  } else if (next.state !== "ended") {
    completionToast.value = "";
  }
  void nextTick(syncCapsuleHitbox);
}

async function postAction(action: "resume" | "pause" | "stop" | "execute-step") {
  if (busyAction.value) return;
  busyAction.value = action;
  try {
    await fetch(`${BRAIN_HTTP}/api/desktop-guide/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
  } catch {  }
  finally {
    busyAction.value = "";
  }
}

async function postConfirm(approve: boolean) {
  if (busyAction.value) return;
  busyAction.value = "confirm";
  try {
    await fetch(`${BRAIN_HTTP}/api/desktop-guide/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approve }),
    });
  } catch {  }
  finally {
    busyAction.value = "";
  }
}

async function fetchInitialState() {
  try {
    const r = await fetch(`${BRAIN_HTTP}/api/desktop-guide/state`);
    const j = (await r.json()) as { ok?: boolean; state?: OverlayState };
    if (j?.state) applyIncomingState(j.state);
  } catch {  }
}

let esReconnectTimer: number | null = null;
let overlayUnmounted = false;

function connectStream() {
  if (overlayUnmounted) return;
  if (esReconnectTimer) { window.clearTimeout(esReconnectTimer); esReconnectTimer = null; }
  es?.close();
  try {
    es = new EventSource(`${BRAIN_HTTP}/api/desktop-guide/stream`);
    es.onmessage = (ev) => {
      try {
        applyIncomingState(JSON.parse(ev.data) as OverlayState);
      } catch {  }
    };
    es.onerror = () => {
      es?.close();
      es = null;
      if (!overlayUnmounted && !esReconnectTimer) {
        esReconnectTimer = window.setTimeout(() => { esReconnectTimer = null; connectStream(); }, 2000);
      }
    };
  } catch {
    if (!overlayUnmounted && !esReconnectTimer) {
      esReconnectTimer = window.setTimeout(() => { esReconnectTimer = null; connectStream(); }, 2500);
    }
  }
}

watch(
  capsuleEl,
  (el, oldEl) => {
    if (ro && oldEl) ro.unobserve(oldEl);
    if (ro && el) ro.observe(el);
    void nextTick(syncCapsuleHitbox);
  },
  { flush: "post" },
);

watch(
  () => [
    guide.value?.state,
    guide.value?.bannerTitle,
    guide.value?.canResume,
    guide.value?.pendingConfirm?.id,
    guide.value?.lastReadbackNote,
    guide.value?.monitorRect?.x,
    guide.value?.monitorRect?.y,
  ],
  () => { void nextTick(syncCapsuleHitbox); },
);

onMounted(() => {
  void fetchInitialState();
  connectStream();
  tickTimer = window.setInterval(() => { nowTick.value = Date.now(); }, 1000);
  hitboxTimer = window.setInterval(() => {
    if (isActive.value) void syncCapsuleHitbox();
  }, 600);
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(() => { void syncCapsuleHitbox(); });
    if (capsuleEl.value) ro.observe(capsuleEl.value);
  }
});

onUnmounted(() => {
  overlayUnmounted = true;
  if (esReconnectTimer) { window.clearTimeout(esReconnectTimer); esReconnectTimer = null; }
  es?.close();
  es = null;
  if (tickTimer) window.clearInterval(tickTimer);
  if (hitboxTimer) window.clearInterval(hitboxTimer);
  if (completionTimer) window.clearTimeout(completionTimer);
  ro?.disconnect();
  void invoke("desktop_overlay_clear_capsule_rect").catch(() => {});
});
</script>

<template>
  <div class="overlay-root">

    <transition name="toast-fade">
      <div v-if="completionToast && !isActive" class="completion-toast">
        <span class="completion-check">✓</span>
        <span class="completion-text">{{ completionToast.replace(/^✓\s*/, "") }}</span>
        <span class="completion-sub">引导已自动收尾</span>
      </div>
    </transition>

    <template v-if="isActive && guide">

      <transition name="box-pop">
        <div
          v-if="targetLayout && guide.annotation"
          :key="guide.annotation.id"
          class="target-box"
          :class="[
            guide.annotation.style,
            guide.annotation.execPhase || '',
            guide.pendingConfirm?.tier === 'floor' ? 'floor-risk' : '',
          ]"
          :style="{
            left: targetLayout.left,
            top: targetLayout.top,
            width: targetLayout.width,
            height: targetLayout.height,
          }"
        >
          <span class="corner tl" />
          <span class="corner tr" />
          <span class="corner bl" />
          <span class="corner br" />
          <span class="pulse-ring" />

          <div
            class="callout"
            :class="[targetLayout.align, { below: targetLayout.placeBelow, confirm: !!guide.pendingConfirm }]"
          >
            <span class="callout-caret" />
            <span class="step-badge" :class="{ danger: guide.pendingConfirm?.tier === 'floor', warn: guide.pendingConfirm?.tier === 'ask' }">
              <template v-if="guide.pendingConfirm?.tier === 'floor'">高风险确认</template>
              <template v-else-if="guide.pendingConfirm?.tier === 'ask'">待确认</template>
              <template v-else-if="guide.annotation.execPhase === 'pre_click' || guide.annotation.execPhase === 'executing'">即将点击</template>
              <template v-else>第 {{ guide.annotation.stepIndex }} 步</template>
            </span>
            <div class="callout-body">
              <div class="callout-title">
                {{ guide.annotation.label }}
                <span v-if="guide.annotation.source === 'vlm_l2'" class="vlm-chip">视觉定位</span>
              </div>
              <div v-if="guide.pendingConfirm?.reason || guide.annotation.hint" class="callout-hint">
                {{ guide.pendingConfirm?.reason || guide.annotation.hint }}
              </div>
            </div>
          </div>
        </div>
      </transition>

      <!-- 2. 极简磨砂悬浮控制胶囊（仅此区域可点，其余整屏 100% 鼠标穿透） -->
      <div
        ref="capsuleEl"
        class="capsule"
        :class="{
          guiding: guide.state === 'guiding',
          paused: guide.state === 'paused_by_user',
          dormant: guide.state === 'dormant',
          confirming: !!guide.pendingConfirm,
          floor: guide.pendingConfirm?.tier === 'floor',
          loading: !!busyAction,
        }"
      >
        <span class="status-dot" />

        <div class="capsule-main">
          <span class="capsule-label">
            <template v-if="busyAction === 'resume'">正在识别新界面…</template>
            <template v-else-if="busyAction === 'confirm' || busyAction === 'execute-step'">正在执行并检查结果…</template>
            <template v-else-if="guide.pendingConfirm">
              {{ guide.pendingConfirm.tier === 'floor' ? '高风险确认' : '确认点击' }} · {{ guide.pendingConfirm.label }}
            </template>
            <template v-else-if="guide.state === 'guiding'">
              {{ guide.mode === 'assist' ? '伴随操作' : '桌面引导' }} · 第 {{ guide.stepIndex }} 步
            </template>
            <template v-else-if="guide.state === 'paused_by_user'">
              {{ isManualPause ? `已暂停（${livePausedSec}s）` : `操作中 · 停顿后自动继续` }}
            </template>
            <template v-else>引导休眠中</template>
          </span>
          <span v-if="guide.pendingConfirm && !busyAction" class="capsule-note warn">
            点「执行」或说「点吧」
          </span>
          <span v-else-if="guide.state === 'guiding' && guide.lastReadbackNote && !busyAction" class="capsule-note">
            {{ guide.lastReadbackNote }}
          </span>
          <span v-else-if="guide.state === 'guiding' && guide.lastResumeSummary && !busyAction" class="capsule-note">
            {{ guide.lastResumeSummary }}
          </span>
          <span v-else-if="guide.state === 'guiding' && guide.sensitiveReason" class="capsule-note warn">
            保护窗·只指不点
          </span>
          <span v-else-if="guide.state === 'guiding' && !busyAction" class="capsule-note">
            双击 Esc 退出
          </span>
        </div>

        <div class="capsule-actions">
          <template v-if="guide.pendingConfirm">
            <button
              class="pill-btn primary"
              :disabled="!!busyAction"
              @click="postConfirm(true)"
            >
              ✓ 执行
            </button>
            <button
              class="pill-btn subtle"
              :disabled="!!busyAction"
              @click="postConfirm(false)"
            >
              别点
            </button>
          </template>
          <template v-else>
            <button
              v-if="guide.canResume"
              class="pill-btn primary"
              :disabled="!!busyAction"
              @click="postAction('resume')"
            >
              {{ busyAction === 'resume' ? '识别中…' : guide.state === 'dormant' ? '恢复' : '继续引导' }}
            </button>
            <button
              v-if="guide.state === 'guiding' && guide.annotation && !guide.sensitiveReason"
              class="pill-btn primary"
              :disabled="!!busyAction"
              title="代点当前标注目标，并检查界面变化"
              @click="postAction('execute-step')"
            >
              代点
            </button>
            <button
              v-if="guide.state === 'guiding'"
              class="pill-btn subtle"
              :disabled="!!busyAction"
              @click="postAction('pause')"
            >
              暂停
            </button>
          </template>
          <button
            class="pill-btn close"
            :disabled="!!busyAction"
            title="退出并清空临时观察记录（也可双击 Esc）"
            @click="postAction('stop')"
          >
            ✕
          </button>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.overlay-root {
  position: fixed;
  inset: 0;
  pointer-events: none;
  font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}

.target-box {
  position: fixed;
  border-radius: 11px;
  border: 1.5px solid rgba(103, 232, 249, 0.88);
  background: linear-gradient(135deg, rgba(56, 189, 248, 0.09), rgba(217, 168, 108, 0.05));
  box-shadow:
    0 0 0 1px rgba(14, 165, 233, 0.25),
    0 0 22px rgba(56, 189, 248, 0.36),
    inset 0 0 12px rgba(56, 189, 248, 0.12);
  transition:
    left 220ms cubic-bezier(0.22, 1, 0.36, 1),
    top 220ms cubic-bezier(0.22, 1, 0.36, 1),
    width 220ms cubic-bezier(0.22, 1, 0.36, 1),
    height 220ms cubic-bezier(0.22, 1, 0.36, 1);
  pointer-events: none;
}

.pulse-ring {
  position: absolute;
  inset: -5px;
  border-radius: 15px;
  border: 1.5px solid rgba(125, 211, 252, 0.72);
  animation: guide-pulse 2s cubic-bezier(0.16, 1, 0.3, 1) infinite;
}

@keyframes guide-pulse {
  0% { transform: scale(0.99); opacity: 0.85; }
  75% { transform: scale(1.06, 1.14); opacity: 0; }
  100% { transform: scale(1.06, 1.14); opacity: 0; }
}

.corner {
  position: absolute;
  width: 11px;
  height: 11px;
  border-color: #f3d092;
  border-style: solid;
  border-width: 0;
  filter: drop-shadow(0 0 4px rgba(243, 208, 146, 0.65));
}
.corner.tl { top: -2px; left: -2px; border-top-width: 2.5px; border-left-width: 2.5px; border-top-left-radius: 5px; }
.corner.tr { top: -2px; right: -2px; border-top-width: 2.5px; border-right-width: 2.5px; border-top-right-radius: 5px; }
.corner.bl { bottom: -2px; left: -2px; border-bottom-width: 2.5px; border-left-width: 2.5px; border-bottom-left-radius: 5px; }
.corner.br { bottom: -2px; right: -2px; border-bottom-width: 2.5px; border-right-width: 2.5px; border-bottom-right-radius: 5px; }

.callout {
  position: absolute;
  bottom: calc(100% + 14px);
  display: inline-flex;
  align-items: center;
  gap: 10px;
  max-width: 380px;
  padding: 9px 14px;
  border-radius: 14px;
  background: rgba(15, 18, 28, 0.90);
  border: 1px solid rgba(217, 168, 108, 0.42);
  color: #f6f1e8;
  box-shadow:
    0 12px 32px rgba(4, 6, 14, 0.56),
    inset 0 1px 0 rgba(255, 255, 255, 0.08);
  backdrop-filter: blur(16px);
  white-space: nowrap;
}
.callout.center { left: 50%; transform: translateX(-50%); }
.callout.left { left: 0; transform: none; }
.callout.right { right: 0; left: auto; transform: none; }
.callout.below {
  bottom: auto;
  top: calc(100% + 14px);
}

.callout-caret {
  position: absolute;
  bottom: -5px;
  left: 50%;
  width: 9px;
  height: 9px;
  background: rgba(15, 18, 28, 0.94);
  border-right: 1px solid rgba(217, 168, 108, 0.42);
  border-bottom: 1px solid rgba(217, 168, 108, 0.42);
  transform: translateX(-50%) rotate(45deg);
}
.callout.left .callout-caret { left: 22px; transform: rotate(45deg); }
.callout.right .callout-caret { left: auto; right: 22px; transform: rotate(45deg); }
.callout.below .callout-caret {
  bottom: auto;
  top: -5px;
  border-right: 0;
  border-bottom: 0;
  border-left: 1px solid rgba(217, 168, 108, 0.42);
  border-top: 1px solid rgba(217, 168, 108, 0.42);
}

.step-badge {
  padding: 3px 8px;
  border-radius: 999px;
  background: linear-gradient(135deg, #e7bc74, #c98f46);
  color: #17120a;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.05em;
  flex-shrink: 0;
}
.callout-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.callout-title {
  font-size: 13px;
  font-weight: 600;
  color: #fbf7f0;
  line-height: 1.25;
}
.callout-hint {
  font-size: 11.5px;
  color: rgba(226, 232, 240, 0.82);
  max-width: 270px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.capsule {
  position: fixed;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 10px;
  height: 36px;
  padding: 0 8px 0 12px;
  border-radius: 999px;
  background: rgba(15, 18, 28, 0.86);
  border: 1px solid rgba(217, 168, 108, 0.34);
  box-shadow:
    0 10px 28px rgba(4, 6, 14, 0.44),
    inset 0 1px 0 rgba(255, 255, 255, 0.07);
  color: #f6f1e8;
  pointer-events: auto;
  backdrop-filter: blur(16px);
  transition: all 200ms cubic-bezier(0.22, 1, 0.36, 1);
}
.target-box.box {
  border-color: rgba(243, 198, 107, 0.96);
  background: linear-gradient(135deg, rgba(243, 198, 107, 0.16), rgba(56, 189, 248, 0.08));
  box-shadow:
    0 0 0 1px rgba(243, 198, 107, 0.35),
    0 0 26px rgba(243, 198, 107, 0.44);
}
.target-box.confirm {
  border-color: rgba(251, 191, 36, 0.96);
  background: linear-gradient(135deg, rgba(251, 191, 36, 0.18), rgba(245, 158, 11, 0.08));
  box-shadow:
    0 0 0 1px rgba(251, 191, 36, 0.4),
    0 0 28px rgba(245, 158, 11, 0.48);
}
.target-box.confirm.floor-risk {
  border-color: rgba(248, 113, 113, 0.96);
  background: linear-gradient(135deg, rgba(239, 68, 68, 0.18), rgba(245, 158, 11, 0.08));
  box-shadow:
    0 0 0 1px rgba(248, 113, 113, 0.45),
    0 0 30px rgba(239, 68, 68, 0.52);
}
.step-badge.warn { background: linear-gradient(135deg, #fbbf24, #d97706); color: #1a1204; }
.step-badge.danger { background: linear-gradient(135deg, #f87171, #dc2626); color: #fff7f7; }
.vlm-chip {
  margin-left: 6px;
  padding: 1px 5px;
  border-radius: 999px;
  font-size: 9.5px;
  font-weight: 600;
  color: #7dd3fc;
  background: rgba(56, 189, 248, 0.16);
  border: 1px solid rgba(56, 189, 248, 0.36);
}
.capsule.confirming {
  border-color: rgba(251, 191, 36, 0.72);
  background: rgba(30, 22, 12, 0.93);
}
.capsule.confirming.floor {
  border-color: rgba(248, 113, 113, 0.78);
  background: rgba(36, 15, 18, 0.94);
}
.capsule.paused {
  border-color: rgba(243, 198, 107, 0.58);
  background: rgba(26, 21, 14, 0.90);
}
.capsule.dormant {
  left: auto;
  right: 16px;
  transform: none;
  height: 32px;
  background: rgba(15, 18, 28, 0.78);
  border-color: rgba(148, 163, 184, 0.28);
}

.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #67e8f9;
  box-shadow: 0 0 10px rgba(103, 232, 249, 0.85);
  flex-shrink: 0;
}
.capsule.paused .status-dot {
  background: #f3c66b;
  box-shadow: 0 0 10px rgba(243, 198, 107, 0.8);
  animation: dot-blink 1.5s ease-in-out infinite;
}
.capsule.dormant .status-dot {
  background: #94a3b8;
  box-shadow: none;
}
.capsule.loading .status-dot {
  background: #f3d092;
  animation: dot-blink 0.65s ease-in-out infinite;
}

@keyframes dot-blink {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.4; transform: scale(0.8); }
}

.capsule-main {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.capsule-label {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.01em;
  white-space: nowrap;
}
.capsule-note {
  font-size: 11px;
  color: rgba(203, 213, 225, 0.76);
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding-left: 8px;
  border-left: 1px solid rgba(148, 163, 184, 0.22);
}
.capsule-note.warn {
  color: #f3c66b;
}

.capsule-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.pill-btn {
  border: 0;
  border-radius: 999px;
  height: 24px;
  padding: 0 10px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: transform 120ms ease, filter 120ms ease, background 120ms ease;
}
.pill-btn:hover:not(:disabled) { transform: translateY(-0.5px); filter: brightness(1.08); }
.pill-btn:disabled { opacity: 0.55; cursor: default; }
.pill-btn.primary {
  background: linear-gradient(135deg, #e7bc74, #c98f46);
  color: #17120a;
}
.pill-btn.subtle {
  background: rgba(255, 255, 255, 0.10);
  color: #e6dfd3;
}
.pill-btn.close {
  width: 24px;
  padding: 0;
  background: rgba(255, 255, 255, 0.08);
  color: rgba(248, 250, 252, 0.78);
}
.pill-btn.close:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.32);
  color: #fecaca;
}

.completion-toast {
  position: fixed;
  top: 16px;
  left: 50%;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  border-radius: 999px;
  background: rgba(15, 26, 22, 0.92);
  border: 1px solid rgba(99, 184, 166, 0.55);
  box-shadow: 0 12px 28px rgba(4, 12, 10, 0.48);
  color: #ecfdf5;
  backdrop-filter: blur(14px);
}
.completion-check {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: #34d399;
  color: #052e16;
  font-size: 11px;
  font-weight: 700;
}
.completion-text {
  font-size: 12.5px;
  font-weight: 600;
}
.completion-sub {
  font-size: 11px;
  color: rgba(167, 243, 208, 0.78);
  padding-left: 8px;
  border-left: 1px solid rgba(99, 184, 166, 0.28);
}

.box-pop-enter-active, .box-pop-leave-active {
  transition: opacity 180ms ease, transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
}
.box-pop-enter-from, .box-pop-leave-to {
  opacity: 0;
  transform: scale(0.96);
}
.toast-fade-enter-active, .toast-fade-leave-active {
  transition: opacity 240ms ease, transform 240ms ease;
}
.toast-fade-enter-from, .toast-fade-leave-to {
  opacity: 0;
  transform: translate(-50%, -8px);
}
</style>
