<script setup lang="ts">
import { ref, computed, defineAsyncComponent, onMounted, onUnmounted, nextTick, watch } from "vue";
import { getCurrentWindow, cursorPosition, PhysicalPosition, LogicalSize } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { BRAIN_PORT, AVATAR_PORT, VOICES, GIVEN_IMAGE_MAX_EDGE, MAX_GIVEN_IMAGE_BYTES, type AvatarActionLifecycle, type AvatarCapabilityReportPayload, type CameraAmbientScene, type GivenFile, type GivenImage, type ServerToClient, type UserMessage, type SetVoiceMessage, type SetName } from "../shared/protocol";
import type { BehaviorTakeoverCommandPayload, BehaviorTakeoverPolicy, BehaviorTakeoverResultPayload } from "../shared/behavior/RealTakeover";
const J4Stage = defineAsyncComponent(() => import("./J4Stage.vue"));
const Live2DStage = defineAsyncComponent(() => import("./Live2DStage.vue"));
import SpriteStage from "./SpriteStage.vue";
import UiIcon from "./components/UiIcon.vue";
import RichBubble from "./components/RichBubble.vue";
import AirRemoteDock from "./components/AirRemoteDock.vue";
const MmdStage = defineAsyncComponent(() => import("./MmdStage.vue"));
import { avatarKindOf, isThreeAvatar } from "./avatarKind";
import { extractAvatarAssets } from "./avatarAssets";
import { getSway, saveSway, SWAY_DEFAULT, getFrame, getCard, getPosture, getThree, saveThree, THREE_DEFAULT, type SwayCfg, type FrameCfg, type CardCfg, type PostureCfg, type ThreeCfg } from "./avatarTuning";
import { overrideFor, saveOverride } from "./avatarOverrides";
import { AVATARS } from "./avatars";
import { avatarSettings, applyServerSettings, setAvatarTransport, pushCurrent, pushImported, motionExcludeOf, emotionMapOf, assetMapOf } from "./avatarSettings";
import { EmotionLease, estimateSpeechMs, IDLE_THOUGHT_MS, IDLE_VIBE_MS } from "./emotionLease";
import { snapPcCameraOnce } from "./cameraSnap";
import { PcAmbientCameraWatcher, captureVideoFrameJpeg, reportCameraAmbientLumaOnly, reportCameraPresenceProbe } from "./cameraAmbientWatch";
import { appHour, setAppTimeZone } from "./utils/time";
import { classifyTouchRegion, pickHeadRubBubbleLine, pickTouchBubbleLine, touchVisualProfile, type TouchRegion } from "./embodiment/touchRegion";
import { HeadRubDetector } from "./embodiment/petRubGesture";
import { MouthEnvelopeTracker, type MouthVisemes } from "./embodiment/mouthEnvelope";
import { SpriteGravityDrop } from "./embodiment/spriteGravity";
import { SPRITE_SLOTS } from "../shared/embodiment/SpriteStates";
import { usePetRichBubble } from "./pet/usePetRichBubble";
import { computeDockedCardTop, computeDockedOverlayLayout } from "./pet/dockOverlayGeometry";
import { usePetAirAndGuide } from "./pet/usePetAirAndGuide";

const ThreeStage = defineAsyncComponent(() => import("./ThreeStage.vue"));
const IkiStage = defineAsyncComponent(() => import("./IkiStage.vue"));
import CinematicBootOverlay, { type BootStyle } from "./components/CinematicBootOverlay.vue";
function readPetBootSync(): { play: boolean; enabled: boolean; style: BootStyle; gesture: boolean } {
  try {
    const enabled = localStorage.getItem("partita.boot.enabled") !== "0";
    const seen = sessionStorage.getItem("partita_pet_boot_seen") === "1";
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    const rawStyle = localStorage.getItem("partita.boot.style");
    const style: BootStyle = rawStyle === "cyber" || rawStyle === "celestial" || rawStyle === "astrolabe" ? rawStyle : "astrolabe";
    const gesture = localStorage.getItem("partita.boot.gesture") === "1";
    if (enabled && !seen && !reduced) {
      sessionStorage.setItem("partita_pet_boot_seen", "1");
      return { play: true, enabled, style, gesture };
    }
    return { play: false, enabled, style, gesture };
  } catch {
    return { play: false, enabled: true, style: "astrolabe", gesture: false };
  }
}
const initPetBoot = readPetBootSync();
const petBootEnabled = ref(initPetBoot.enabled);
const petBootPlaying = ref(initPetBoot.play);
const petBootStyle = ref<BootStyle>(initPetBoot.style);
const petBootGesture = ref(initPetBoot.gesture);
let petBootRestoreSize: [number, number] | null = null;
let petBootFinishing = false;
let petBootGuardTimer: number | undefined;

async function finishPetLauncherBoot() {
  if (!petBootPlaying.value || petBootFinishing) return;
  petBootFinishing = true;
  if (petBootGuardTimer) { window.clearTimeout(petBootGuardTimer); petBootGuardTimer = undefined; }
  const targetSize = petBootRestoreSize ?? savedWin ?? [340, 580];
  try {
    if (appWindow) {
      try { await appWindow.setSize(new LogicalSize(targetSize[0], targetSize[1])); } catch {  }
      winCssW.value = targetSize[0];
      winCssH.value = targetSize[1];
      try { await restoreWindowPos(targetSize[0], targetSize[1]); } catch {  }
      try { await setIgnore(true); } catch {  }
    }
  } finally {
    petBootPlaying.value = false;
    petBootFinishing = false;
  }
  window.setTimeout(() => showBubble(timeGreeting(), 3500), 320);
}
const latestBehaviorTakeoverPolicy = ref<BehaviorTakeoverPolicy | null>(null);

const ADMIN_URL = import.meta.env.DEV
  ? `http://localhost:1420/admin.html`
  : new URL("admin.html", window.location.href).toString();

type AppWindowHandle = ReturnType<typeof getCurrentWindow>;
type TauriEvent<T> = { payload: T };

function createAppWindow(): AppWindowHandle | null {
  try {
    return getCurrentWindow();
  } catch (err) {
    console.warn("[Tauri] window API unavailable; desktop-only window controls disabled.", err);
    return null;
  }
}

async function safeListen<T>(event: string, handler: (event: TauriEvent<T>) => void): Promise<(() => void) | undefined> {
  try {
    return await listen<T>(event, handler);
  } catch (err) {
    console.warn(`[Tauri] listen(${event}) unavailable.`, err);
    return undefined;
  }
}

async function invokeNative<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (err) {
    throw err;
  }
}

let canStreamAudio = false;
const streamProbe = invokeNative("audio_stream_probe")
  .then(() => { canStreamAudio = true; })
  .catch(() => {  });

const status = ref("连接中…");
const reply = ref("");
const replySticker = ref("");
const input = ref("");
const userSaid = ref("");
const saidWho = ref("你");
const thinking = ref(false);
const emotion = ref("neutral");
const emoMix = ref<Record<string, number> | undefined>(undefined);
const emotionIntensity = ref(0.35);
const moodValue = ref(0.1);
const ownerFocus = ref<number | null>(null);
const energyValue = ref(0.6);
const familiarityValue = ref(0.6);

function moodBaselineMix(): Record<string, number> {
  const m = moodValue.value;
  if (m >= 0.05) return { happy: m * 0.6, neutral: 1 };
  if (m <= -0.05) return { sad: -m * 0.6, neutral: 1 };
  return { neutral: 1 };
}

const emoLease = new EmotionLease();
function releaseEmotionLease(ownsMix: boolean) {
  emotion.value = "neutral";
  emotionIntensity.value = 0.35;
  if (ownsMix) emoMix.value = moodBaselineMix();
}
const replyBox = ref<HTMLElement | null>(null);
let ws: WebSocket | null = null;
let latestAvatarCapabilityReport: AvatarCapabilityReportPayload | null = null;
const spriteTakeover = ref<BehaviorTakeoverCommandPayload | undefined>(undefined);
const threeGestureLegacyMasked = ref(false);
const live2dGestureLegacyMasked = ref(false);

function reportBodyWarning(payload: { modelId: string; bone: string; degrees: number; context: string }) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "avatar_body_warning", payload }));
}
const petSpriteStates = ref<string[]>([]);
const manualSpriteState = ref("");
const manualSpriteHold = ref(false);
let manualSpriteTimer: number | null = null;
const arcActionsOpen = ref(false);
const arcActionsTab = ref<"daily" | "interact" | "emotion" | "work">("daily");

const petSpriteSlotItems = computed(() => {
  const avail = new Set(petSpriteStates.value);
  const known = new Map(SPRITE_SLOTS.map((s) => [s.key, s] as const));
  const items: Array<{ key: string; label: string; group: "daily" | "interact" | "emotion" | "work" }> = [];
  for (const s of SPRITE_SLOTS) {
    if (avail.size > 0 && !avail.has(s.key)) continue;
    const group: "daily" | "interact" | "emotion" | "work" =
      s.tier === "日常 · 动作" || s.tier === "生活 / 待机" ? "daily"
        : s.tier === "交互" || s.tier === "基础" ? "interact"
          : s.tier === "表达 · 情绪" ? "emotion" : "work";
    items.push({ key: s.key, label: s.label, group });
  }
  for (const k of petSpriteStates.value) {
    if (!known.has(k)) items.push({ key: k, label: k, group: "daily" });
  }
  return items;
});

const filteredPetSpriteSlots = computed(() =>
  petSpriteSlotItems.value.filter((s) => s.group === arcActionsTab.value),
);

const manualSpriteLabel = computed(() => {
  if (!manualSpriteState.value) return "";
  return SPRITE_SLOTS.find((s) => s.key === manualSpriteState.value)?.label || manualSpriteState.value;
});

function clearManualSpriteState() {
  if (manualSpriteTimer !== null) {
    window.clearTimeout(manualSpriteTimer);
    manualSpriteTimer = null;
  }
  manualSpriteState.value = "";
  manualSpriteHold.value = false;
}

function triggerManualSpriteState(state: string, opts?: { durationMs?: number; hold?: boolean }) {
  const clean = state.trim();
  if (!clean) {
    clearManualSpriteState();
    return;
  }
  if (manualSpriteTimer !== null) {
    window.clearTimeout(manualSpriteTimer);
    manualSpriteTimer = null;
  }
  manualSpriteState.value = clean;
  manualSpriteHold.value = Boolean(opts?.hold);
  triggerPetBounce();
  if (!manualSpriteHold.value) {
    const ms = Math.max(1500, Math.min(60_000, opts?.durationMs ?? 8000));
    manualSpriteTimer = window.setTimeout(() => {
      manualSpriteState.value = "";
      manualSpriteTimer = null;
    }, ms);
  }
}

function triggerRandomPetSpriteSlot() {
  const pool = petSpriteSlotItems.value.filter((x) => x.key !== "default" && x.key !== manualSpriteState.value);
  if (!pool.length) return;
  const pick = pool[Math.floor(Math.random() * pool.length)];
  triggerManualSpriteState(pick.key, { durationMs: 8000, hold: manualSpriteHold.value });
}

function openPetSpriteActionPicker() {
  closeMenu();
  arcOpen.value = true;
  arcHomeOpen.value = false;
  arcActionsOpen.value = true;
  cursorAwaySince = 0;
}

function reportAvatarCapabilities(report: AvatarCapabilityReportPayload) {
  latestAvatarCapabilityReport = report;
  if (report.bodyKind === "sprite") {
    petSpriteStates.value = Array.isArray(report.states) ? [...report.states] : [];
  } else {
    petSpriteStates.value = [];
    clearManualSpriteState();
  }
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "avatar_capabilities", payload: report }));
}
function reportBehaviorTakeoverResult(result: BehaviorTakeoverResultPayload) {
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "behavior_takeover_result", payload: result }));
  }
}
function reportAvatarActionLifecycle(payload: AvatarActionLifecycle["payload"]) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "avatar_action_lifecycle", payload }));
}
function handleThreeTakeoverResult(result: BehaviorTakeoverResultPayload) {
  if (result.channel === "gesture" && (result.result === "fallback_legacy" || result.result === "legacy" || result.result === "safe_noop" || result.result === "stale")) {
    threeGestureLegacyMasked.value = false;
  }
  reportBehaviorTakeoverResult(result);
}
let reconnectTimer: number | undefined;

function scrollToBottom() {
  nextTick(() => {
    const el = replyBox.value;
    if (el) el.scrollTop = el.scrollHeight;
  });
}

let loopWs: WebSocket | null = null;
let unlistenLoop: (() => void) | null = null;
let unlistenLoopSrc: (() => void) | null = null;
async function setLoopbackCapture(on: boolean) {
  if (!on) {
    unlistenLoop?.(); unlistenLoop = null;
    unlistenLoopSrc?.(); unlistenLoopSrc = null;
    if (loopWs) { loopWs.onclose = null; try { loopWs.close(); } catch {  } loopWs = null; }
    try { await invokeNative("stop_loopback_capture"); } catch {  }
    return;
  }
  if (loopWs) return;
  const sock = new WebSocket(`ws://localhost:${BRAIN_PORT}/loopback`);
  loopWs = sock;
  sock.onclose = () => { if (loopWs === sock) void setLoopbackCapture(false); };
  unlistenLoop = (await safeListen<number[]>("loopback-frame", (e) => {
    if (sock.readyState === WebSocket.OPEN) sock.send(new Int16Array(e.payload).buffer);
  })) ?? null;
  unlistenLoopSrc = (await safeListen<unknown[]>("loopback-sources", (e) => {
    if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ type: "sources", list: e.payload }));
  })) ?? null;
  if (loopWs !== sock) { unlistenLoop?.(); unlistenLoop = null; unlistenLoopSrc?.(); unlistenLoopSrc = null; return; }
  try { await invokeNative("start_loopback_capture"); }
  catch (err) { console.warn("电脑声音没开成（普通浏览器里没有外壳）", err); }
}

const brainOnline = ref(false);
function connect() {
  if (reconnectTimer) { window.clearTimeout(reconnectTimer); reconnectTimer = undefined; }
  if (ws) { ws.onclose = null; try { ws.close(); } catch {  } }
  ws = new WebSocket(`ws://localhost:${BRAIN_PORT}`);
  ws.onopen = () => {
    brainOnline.value = true;
    status.value = "在听你说～";
    void streamProbe.then(() => {
      const caps = [...(canStreamAudio ? ["audio_stream"] : []), "camera_snap"];
      ws?.send(JSON.stringify({ type: "client_hello", payload: { role: "pet", caps } }));
      if (latestAvatarCapabilityReport) ws?.send(JSON.stringify({ type: "avatar_capabilities", payload: latestAvatarCapabilityReport }));
      if (voice.value !== VOICES[0].id) changeVoice();
      if (petName.value !== "Partita") pushName();
      if (!ownerOnly.value) ws?.send(JSON.stringify({ type: "set_owner_only", payload: { on: false } }));
      if (listening.value) ws?.send(JSON.stringify({ type: "set_listen", payload: { on: true } }));
      void pushPrivacy().finally(() => {
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "get_vision_config" }));
        }
      });
      sendAvatarAssets();
      setAvatarTransport((p) => ws?.send(JSON.stringify({ type: "set_avatar_settings", payload: p })));
      ws?.send(JSON.stringify({ type: "get_avatar_settings" }));
    });
  };
  ws.onmessage = (event) => {
    let msg: ServerToClient;
    try { msg = JSON.parse(event.data) as ServerToClient; } catch { return; }
    if (msg.type === "system") {
      thinking.value = false;
      status.value = msg.payload.text;
      if (sysClearTimer) clearTimeout(sysClearTimer);
      const t = msg.payload.text;
      sysClearTimer = window.setTimeout(() => { if (status.value === t) status.value = ""; }, 4000);
    } else if (msg.type === "assistant_chunk") {
      if (!msg.payload.done) {
        if (replyFadeTimer) { clearTimeout(replyFadeTimer); replyFadeTimer = undefined; }
        if (thinking.value) { thinking.value = false; status.value = "说话中…"; }
        markActive();
        if (msg.payload.replace) {
          reply.value = msg.payload.text;
          replySticker.value = "";
        } else {
          reply.value += msg.payload.text;
        }
        scrollToBottom();
      } else {
        thinking.value = false;
        status.value = "";
        if (replyFadeTimer) clearTimeout(replyFadeTimer);
        replyFadeTimer = window.setTimeout(function fade() {
          if (mouthOpen.value > 0.05 || cursorOnCard.value) { replyFadeTimer = window.setTimeout(fade, 3000); return; }
          reply.value = ""; userSaid.value = ""; replySticker.value = "";
        }, 9000);
      }
    } else if (msg.type === "pet_sticker") {
      replySticker.value = msg.payload.dataUrl;
      if (docked.value) showBubble("", 6000, true, msg.payload.dataUrl);
    } else if (msg.type === "audio") {
      enqueueAudio(msg.payload.dataB64);
    } else if (msg.type === "audio_stream_start") {
      if (!muted.value && !recording.value) {
        invokeNative("audio_stream_start", { sid: msg.payload.sid, sampleRate: msg.payload.sampleRate })
          .catch((e) => console.error("流式播放开启失败", e));
      }
    } else if (msg.type === "audio_stream_chunk") {
      if (!muted.value && !recording.value) {
        const bytes = new Uint8Array(b64ToBuffer(msg.payload.dataB64));
        invokeNative("audio_stream_push", { sid: msg.payload.sid, bytes: Array.from(bytes) }).catch(() => {});
      }
    } else if (msg.type === "audio_stream_end") {
      invokeNative("audio_stream_end", { sid: msg.payload.sid }).catch(() => {});
    } else if (msg.type === "emotion") {
      emotion.value = msg.payload.emotion;
      emotionIntensity.value = msg.payload.intensity;
      emoMix.value = msg.payload.mix;
      emoLease.take("speech", Date.now(), estimateSpeechMs(reply.value), { ownsMix: true, speaking: speaking.value });
    } else if (msg.type === "action") {
      if (!((isThreeAvatarKind.value && threeGestureLegacyMasked.value) || (avatarKind.value === "live2d" && live2dGestureLegacyMasked.value))) {
        stageRef.value?.playAction?.(msg.payload.name);
      }
    } else if (msg.type === "behavior_takeover") {
      if (msg.payload.renderer === "sprite" && msg.payload.channel === "sprite_state") {
        if (msg.payload.modelId === avatarUrl.value) spriteTakeover.value = msg.payload;
        else reportBehaviorTakeoverResult({
          dispatchId: msg.payload.dispatchId,
          sessionId: msg.payload.sessionId,
          renderer: msg.payload.renderer,
          modelId: msg.payload.modelId,
          channel: msg.payload.channel,
          result: "stale",
          reason: "desktop pet has already switched to another model",
        });
      } else if (msg.payload.renderer === "live2d" && (msg.payload.channel === "gesture" || msg.payload.channel === "expression")) {
        if (msg.payload.modelId === avatarUrl.value) {
          if (msg.payload.channel === "gesture") live2dGestureLegacyMasked.value = msg.payload.legacyMasked;
          stageRef.value?.applyBehaviorTakeover?.(msg.payload);
        } else reportBehaviorTakeoverResult({
          dispatchId: msg.payload.dispatchId,
          sessionId: msg.payload.sessionId,
          renderer: msg.payload.renderer,
          modelId: msg.payload.modelId,
          channel: msg.payload.channel,
          result: "stale",
          reason: "desktop pet has already switched to another Live2D model",
        });
      } else if (msg.payload.renderer === "pmx" && msg.payload.channel === "gesture") {
        if (msg.payload.modelId === avatarUrl.value) stageRef.value?.applyBehaviorTakeover?.(msg.payload);
        else reportBehaviorTakeoverResult({
          dispatchId: msg.payload.dispatchId,
          sessionId: msg.payload.sessionId,
          renderer: msg.payload.renderer,
          modelId: msg.payload.modelId,
          channel: msg.payload.channel,
          result: "stale",
          reason: "desktop pet has already switched to another model",
        });
      } else if ((msg.payload.renderer === "vrm" || msg.payload.renderer === "gltf") && (msg.payload.channel === "gesture" || msg.payload.channel === "expression" || msg.payload.channel === "posture" || msg.payload.channel === "gaze" || msg.payload.channel === "eye" || msg.payload.channel === "blink")) {
        if (msg.payload.modelId === avatarUrl.value) {
          if (msg.payload.channel === "gesture") threeGestureLegacyMasked.value = msg.payload.legacyMasked;
          stageRef.value?.applyBehaviorTakeover?.(msg.payload);
        } else handleThreeTakeoverResult({
          dispatchId: msg.payload.dispatchId,
          sessionId: msg.payload.sessionId,
          renderer: msg.payload.renderer,
          modelId: msg.payload.modelId,
          channel: msg.payload.channel,
          result: "stale",
          reason: "desktop pet has already switched to another 3D model",
        });
      }
    } else if (msg.type === "motion_library_changed") {
      console.log(`[动作库] 新增 ${msg.payload.format}「${msg.payload.originalFileName}」，重新加载本模型的动作`);
      void stageRef.value?.reloadMotions?.();
    } else if (msg.type === "behavior_takeover_config") {
      latestBehaviorTakeoverPolicy.value = msg.payload;
      stageRef.value?.applyTakeoverPolicy?.(msg.payload);
      const renderer = avatarKind.value === "vrm" ? "vrm" : avatarKind.value === "gltf" ? "gltf" : undefined;
      const modelMode = renderer ? msg.payload.modelModes[avatarUrl.value] : undefined;
      const mode = renderer && msg.payload.globalEnabled && msg.payload.rendererEnabled[renderer] && msg.payload.channelEnabled.gesture
        ? modelMode?.renderer === renderer && modelMode.channels.gesture
          ? modelMode.channels.gesture
          : msg.payload.rendererModes[renderer].gesture ?? msg.payload.defaultMode
        : "legacy";
      if (mode !== "active") threeGestureLegacyMasked.value = false;
      if (avatarKind.value === "live2d") {
        const l2dModel = msg.payload.modelModes[avatarUrl.value];
        const l2dMode = msg.payload.globalEnabled && msg.payload.rendererEnabled.live2d && msg.payload.channelEnabled.gesture
          ? l2dModel?.renderer === "live2d" && l2dModel.channels.gesture
            ? l2dModel.channels.gesture
            : msg.payload.rendererModes.live2d.gesture ?? msg.payload.defaultMode
          : "legacy";
        if (l2dMode !== "active") live2dGestureLegacyMasked.value = false;
      } else {
        live2dGestureLegacyMasked.value = false;
      }
    } else if (msg.type === "owner_focus") {
      ownerFocus.value = msg.payload.focus;
    } else if (msg.type === "energy") {
      energyValue.value = msg.payload.value;
    } else if (msg.type === "mood") {
      moodValue.value = msg.payload.value;
      if (!emoLease.active) emoMix.value = moodBaselineMix();
    } else if (msg.type === "avatar_map") {
      avatarMap.value = msg.payload.items;
      console.log("[形象映射]", msg.payload.items);
    } else if (msg.type === "relationship") {
      metDays.value = msg.payload.days;
      if (typeof msg.payload.familiarity === "number") familiarityValue.value = msg.payload.familiarity;
    } else if (msg.type === "timezone_state") {
      setAppTimeZone(msg.payload.effectiveTz);
    } else if (msg.type === "apply_avatar") {
      if (msg.payload.url && msg.payload.url !== avatarUrl.value) avatarUrl.value = msg.payload.url;
    } else if (msg.type === "capture_avatar_poses") {
      lastUploadedPortraitUrl = "";
      if (avatarUrl.value) scheduleTransparentPortraitUpload(avatarUrl.value, true);
    } else if (msg.type === "work_tasks") {
      const run = msg.payload.tasks.filter((t) => t.status === "running");
      workBusy.value = run.length > 0;
      workNow.value = run.length
        ? { name: run[0].skillName, at: Date.parse(run[0].startedAt) || Date.now(), more: run.length - 1 }
        : null;
    } else if (msg.type === "work_outcome") {
      outcomeOk.value = msg.payload.ok;
      outcomeNonce.value = msg.payload.nonce;
    } else if (msg.type === "pending_ask") {
      const nextWhat = msg.payload.waiting ? (msg.payload.what || "") : "";
      if (!msg.payload.waiting || nextWhat !== pendingWhat.value) {
        pendingSnoozed.value = false;
      }
      pendingAsk.value = msg.payload.waiting;
      pendingWhat.value = nextWhat;
      pendingDetail.value = msg.payload.waiting ? (msg.payload.detail || "") : "";
      pendingKind.value = msg.payload.waiting ? (msg.payload.kind || "") : "";
    } else if (msg.type === "screenrec_capture") {
      void setLoopbackCapture(msg.payload.on);
    } else if (msg.type === "camera_capture_request") {
      const { requestId, goal } = msg.payload;
      const liveFrame = bgAmbientRunning ? captureVideoFrameJpeg(bgCamVideo) : null;
      if (liveFrame) {
        const trackLabel = bgCamStream?.getVideoTracks()[0]?.label?.trim();
        showBubble(`看一眼「${goal.slice(0, 20)}」`, 2600, true);
        ws?.send(JSON.stringify({
          type: "camera_capture_reply",
          payload: {
            requestId,
            ok: true,
            imageDataUrl: liveFrame,
            sourceLabel: trackLabel ? `电脑摄像头（${trackLabel}·常驻流）` : "电脑摄像头（常驻流）",
          },
        }));
      } else {
        showBubble(`看一下「${goal.slice(0, 20)}」（拍完自动关镜头）`, 3200, true);
        void snapPcCameraOnce()
          .then((snap) => {
            ws?.send(JSON.stringify({ type: "camera_capture_reply", payload: { requestId, ok: true, imageDataUrl: snap.imageDataUrl, sourceLabel: snap.sourceLabel } }));
          })
          .catch((err) => {
            const error = err instanceof Error ? err.message : String(err);
            ws?.send(JSON.stringify({ type: "camera_capture_reply", payload: { requestId, ok: false, error } }));
          });
      }
    } else if (msg.type === "vision_config") {
      bgVisionEnabled = msg.payload.enabled;
      bgAmbientEnabled = msg.payload.ambientCameraEnabled === true;
      bgAmbientScene = msg.payload.ambientCameraScene || "desk";
      bgAmbientWatcher.setScene(bgAmbientScene);
      if (bgAmbientRunning && ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "camera_ambient_state", payload: { active: true, scene: bgAmbientScene, host: "pet" } }));
      }
      syncBgAmbientCamera();
    } else if (msg.type === "privacy_state") {
      privacyActive = msg.payload.on === true;
      privacyUiOn.value = privacyActive;
      syncBgAmbientCamera();
    } else if (msg.type === "camera_ambient_pull") {
      if (bgAmbientRunning) {
        bgAmbientWatcher.snapNow({
          trigger: msg.payload.trigger,
          scene: msg.payload.scene,
          cueText: msg.payload.cueText,
          mandatory: msg.payload.trigger === "command",
        });
      }
    } else if (msg.type === "camera_presence_probe_now") {
      scheduleFastPresenceProbe(msg.payload?.delayMs, msg.payload?.followUpMs);
    } else if (msg.type === "camera_ambient_note" || msg.type === "camera_decisions") {
      if (bgAmbientBusyTimer !== null) {
        window.clearTimeout(bgAmbientBusyTimer);
        bgAmbientBusyTimer = null;
      }
      bgAmbientWatcher.setBusy(false);
    } else if (msg.type === "idle_state") {
      const lifeAct = String(msg.payload.activity || "").trim();
      const vibeLabel = String(msg.payload.vibe || "").trim();
      petLifeCaption.value = lifeAct || (vibeLabel && vibeLabel !== "安静发呆" && !/^[a-z_]+$/i.test(vibeLabel) ? vibeLabel : "");
      petLifeSpot.value = String(msg.payload.spot || "").trim();
      if (!thinking.value && !emoLease.blocksIdleVibe && mouthOpen.value <= 0.05) {
        const e = msg.payload.emotion || "neutral";
        const tint = Math.max(0.15, Math.min(0.8, msg.payload.intensity || 0.3));
        emoMix.value = e === "neutral" ? { neutral: 1 } : { [e]: tint, neutral: 1 };
        emotionIntensity.value = 0.35;
        emotion.value = e;
        emoLease.take("idle_vibe", Date.now(), IDLE_VIBE_MS, { ownsMix: true });
        if (msg.payload.act && e !== "neutral") idleActNonce.value++;
      }
    } else if (msg.type === "idle_thought") {
      if (!thinking.value) {
        if (msg.payload.rich) {
          showRichBubble(msg.payload.rich, msg.payload.text);
        } else {
          showBubble(msg.payload.text, IDLE_THOUGHT_MS, true);
        }
        const e = msg.payload.emotion || "neutral";
        if (e !== "neutral") {
          emotion.value = e;
          emotionIntensity.value = 0.8;
          emoMix.value = { [e]: 1 };
          emoLease.take("thought", Date.now(), IDLE_THOUGHT_MS, { ownsMix: true });
          thoughtBubble.value = true;
        }
        idleActNonce.value++;
      }
    } else if (msg.type === "listen_skipped") {
      if (!reply.value) {
        thinking.value = false;
        if (thinkWatchdog) { clearTimeout(thinkWatchdog); thinkWatchdog = undefined; }
        if (status.value === "思考中…") status.value = "";
        if (replyFadeTimer) clearTimeout(replyFadeTimer);
        replyFadeTimer = window.setTimeout(() => { if (!reply.value) userSaid.value = ""; }, 2500);
      }
      const skipReason = msg.payload?.reason?.trim();
      if (skipReason && !thinking.value && !speaking.value) {
        status.value = skipReason;
        if (sysClearTimer) clearTimeout(sysClearTimer);
        sysClearTimer = window.setTimeout(() => { if (status.value === skipReason) status.value = ""; }, 4200);
      }
    } else if (msg.type === "work_step") {
      if (thinking.value && msg.payload.text) {
        status.value = msg.payload.text.slice(0, 28);
        armThinking();
      }
      showBubble(msg.payload.text, 3500);
    } else if (msg.type === "desktop_command") {
      void handleDesktopCommand(msg.payload);
    } else if (msg.type === "desktop_guide_state") {
      applyDesktopGuideState(msg.payload);
    } else if (msg.type === "stop_audio") {
      thinking.value = false;
      stopPlayback();
      if (avatarKind.value === "j4" && listening.value) pulseJ4Hearing();
      if (msg.payload?.bubble) {
        showBubble(msg.payload.bubble, 1800, true);
      }
    } else if (msg.type === "owner_status") {
      enrolled.value = msg.payload.enrolled;
    } else if (msg.type === "asr_text") {
      if (replyFadeTimer) { clearTimeout(replyFadeTimer); replyFadeTimer = undefined; }
      userSaid.value = msg.payload.text;
      saidWho.value = msg.payload.who || "你";
      reply.value = ""; replySticker.value = "";
      emotion.value = "neutral";
      emotionIntensity.value = 0.35;
      emoLease.clear();
      emoMix.value = moodBaselineMix();
      armThinking();
      status.value = "思考中…";
    } else if (msg.type === "avatar_settings") {
      applyServerSettings(msg.payload);
      migrateLocalToBrain();
      if (!restoredCurrent && msg.payload.current && msg.payload.current !== avatarUrl.value) {
        avatarUrl.value = msg.payload.current;
      }
      restoredCurrent = true;
    }
  };
  ws.onclose = () => {
    brainOnline.value = false;
    status.value = "大脑断开，重连中…";
    workBusy.value = false;
    workNow.value = null;
    pendingAsk.value = false;
    applyDesktopGuideState(null);
    void setLoopbackCapture(false);
    stopBgAmbientCamera(false);
    reconnectTimer = window.setTimeout(connect, 2000);
  };
  ws.onerror = () => { status.value = "连接出错，重连中…"; ws?.close(); };
}

let thinkWatchdog: number | undefined;
function armThinking() {
  thinking.value = true;
  if (thinkWatchdog) clearTimeout(thinkWatchdog);
  thinkWatchdog = window.setTimeout(() => { thinking.value = false; }, 8000);
}

const pendingImage = ref<GivenImage | null>(null);
const pendingFile = ref<GivenFile | null>(null);
const attachedName = computed(() => pendingFile.value?.name || pendingImage.value?.label || "");
function clearAttachment(): void { pendingImage.value = null; pendingFile.value = null; }

function shrinkImage(dataUrl: string): Promise<string> {
  return new Promise((resolve) => {
    const im = new Image();
    im.onload = () => {
      try {
        const edge = Math.max(im.width, im.height);
        if (edge <= GIVEN_IMAGE_MAX_EDGE) return resolve(dataUrl);
        const k = GIVEN_IMAGE_MAX_EDGE / edge;
        const cv = document.createElement("canvas");
        cv.width = Math.round(im.width * k);
        cv.height = Math.round(im.height * k);
        const cx = cv.getContext("2d");
        if (!cx) return resolve(dataUrl);
        cx.drawImage(im, 0, 0, cv.width, cv.height);
        resolve(cv.toDataURL("image/jpeg", 0.85));
      } catch { resolve(dataUrl); }
    };
    im.onerror = () => resolve(dataUrl);
    im.src = dataUrl;
  });
}

async function takeImageFile(file: File): Promise<void> {
  if (!file.type.startsWith("image/")) return;
  const raw = await new Promise<string>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ""));
    fr.onerror = () => reject(new Error("读不出这个文件"));
    fr.readAsDataURL(file);
  }).catch(() => "");
  if (!raw.startsWith("data:image/")) { status.value = "这个我打不开…"; return; }
  const dataUrl = await shrinkImage(raw);
  if (dataUrl.length > MAX_GIVEN_IMAGE_BYTES) { status.value = "这张图太大啦"; return; }
  pendingImage.value = { dataUrl, label: file.name || "粘贴的图" };
  markActive();
}

function onPaste(e: ClipboardEvent): void {
  const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith("image/"));
  if (!item) return;
  const file = item.getAsFile();
  if (!file) return;
  e.preventDefault();
  void takeImageFile(file);
}

function onDropImage(e: DragEvent): void {
  const file = e.dataTransfer?.files?.[0];
  if (!file || !file.type.startsWith("image/")) return;
  e.preventDefault();
  dragOverImage.value = false;
  void takeImageFile(file);
}

function takeDroppedPath(p: string): void {
  const name = p.split(/[\\/]/).pop() || "这个文件";
  pendingImage.value = null;
  pendingFile.value = { path: p, name };
  markActive();
}
const dragOverImage = ref(false);
function onDragOverImage(e: DragEvent): void {
  if (!e.dataTransfer?.types?.includes("Files")) return;
  e.preventDefault();
  dragOverImage.value = true;
}

function sendMessage() {
  const text = input.value.trim();
  if ((!text && !pendingImage.value && !pendingFile.value) || ws?.readyState !== WebSocket.OPEN) return;
  markActive();
  ensureAudio();
  reply.value = ""; replySticker.value = "";
  userSaid.value = "";
  emotion.value = "neutral";
  emotionIntensity.value = 0.35;
  emoLease.clear();
  emoMix.value = moodBaselineMix();
  armThinking();
  status.value = "思考中…";
  const img = pendingImage.value, file = pendingFile.value;
  const msg: UserMessage = {
    type: "user_message",
    payload: { text, ...(img ? { image: img } : file ? { file } : {}) },
  };
  ws.send(JSON.stringify(msg));
  input.value = "";
  clearAttachment();
}

function openAdmin(tab?: string) {
  if (!import.meta.env.DEV) {
    invoke("open_admin_window", { tab: tab || null }).catch(() => {
      const url = tab ? `${ADMIN_URL}#tab=${encodeURIComponent(tab)}` : ADMIN_URL;
      window.open(url, "_blank");
    });
    return;
  }
  const url = tab ? `${ADMIN_URL}#tab=${encodeURIComponent(tab)}` : ADMIN_URL;
  try {
    void openUrl(url).catch(() => window.open(url, "_blank"));
  } catch {
    window.open(url, "_blank");
  }
}

let savedPosBeforeMove: [number, number] | null = null;
let perchTrackTimer: number | null = null;

interface ForegroundWindowRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  app: string;
  title: string;
  maximized: boolean;
}

function stopPerchTracking(): void {
  if (perchTrackTimer !== null) {
    window.clearInterval(perchTrackTimer);
    perchTrackTimer = null;
  }
}

async function syncPerchToForegroundWindow(fallbackToScreenTop = false): Promise<"window" | "screen" | "noop"> {
  if (!appWindow || !perchMode.value || dragging.value) return "noop";
  const dpr = window.devicePixelRatio || 1;
  const screenW = (window.screen.availWidth || window.screen.width || 1280) * dpr;
  const screenH = (window.screen.availHeight || window.screen.height || 720) * dpr;
  const winW = Math.max(1, window.innerWidth * dpr);
  const winH = Math.max(1, window.innerHeight * dpr);
  const maxX = Math.max(0, screenW - winW);
  const maxY = Math.max(0, screenH - winH);
  const pad = Math.round(18 * dpr);
  try {
    const rect = await invoke<ForegroundWindowRect | null>("get_foreground_window_rect");
    if (rect && rect.width >= 320) {
      const targetX = Math.max(pad, Math.min(maxX - pad, Math.round(rect.right - winW - Math.round(36 * dpr))));
      const targetY = !rect.maximized && rect.top >= Math.round(24 * dpr)
        ? Math.max(0, Math.min(maxY, Math.round(rect.top - Math.round(winH * 0.62))))
        : Math.max(0, Math.min(maxY, Math.round(Math.max(0, rect.top) + Math.round(6 * dpr))));
      await appWindow.setPosition(new PhysicalPosition(targetX, targetY));
      return "window";
    }
  } catch {  }
  if (!fallbackToScreenTop) return "noop";
  const targetX = Math.max(pad, Math.min(maxX - pad, Math.round(maxX * 0.72)));
  try {
    await appWindow.setPosition(new PhysicalPosition(targetX, pad));
    return "screen";
  } catch {
    return "noop";
  }
}

async function handleDesktopCommand(cmd: Extract<ServerToClient, { type: "desktop_command" }>["payload"]) {
  const dpr = window.devicePixelRatio || 1;
  const screenW = (window.screen.availWidth || window.screen.width || 1280) * dpr;
  const screenH = (window.screen.availHeight || window.screen.height || 720) * dpr;
  const winW = Math.max(1, window.innerWidth * dpr);
  const winH = Math.max(1, window.innerHeight * dpr);
  const maxX = Math.max(0, screenW - winW);
  const maxY = Math.max(0, screenH - winH);
  const pad = Math.round(18 * dpr);

  const captureCurrentPos = async () => {
    if (!appWindow) return;
    try {
      const p = await appWindow.innerPosition();
      if (p.x >= -1000 && p.y >= -1000) savedPosBeforeMove = [p.x, p.y];
    } catch {  }
  };

  if (cmd.action === "open_admin") {
    openAdmin(cmd.tab);
    return;
  }
  if (cmd.action === "yield_camera") {
    cameraYieldedToConsole = cmd.yield;
    if (cmd.yield) {
      stopBgAmbientCamera(true);
    } else {
      syncBgAmbientCamera(700);
    }
    return;
  }
  if (cmd.action === "set_mute") {
    applyMute(cmd.on);
    showBubble(cmd.on ? "已静音（仅显示文字气泡）" : "已恢复语音播报", 2800, true);
    return;
  }
  if (cmd.action === "set_listen") {
    if (listening.value !== cmd.on) void toggleListen();
    return;
  }
  if (cmd.action === "set_owner_only") {
    if (ownerOnly.value !== cmd.on) {
      ownerOnly.value = cmd.on;
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "set_owner_only", payload: { on: cmd.on } }));
    }
    return;
  }
  if (cmd.action === "set_caption") {
    showCaption.value = cmd.on;
    localStorage.setItem("partita.cap", cmd.on ? "1" : "0");
    return;
  }
  if (cmd.action === "set_docked") {
    const side = cmd.side ?? "right";
    if (!cmd.on && avatarHidden.value) {
      avatarHidden.value = false;
      try { await appWindow?.show(); await appWindow?.unminimize(); } catch {  }
    }
    dockSide.value = cmd.on ? side : null;
    if (cmd.on && appWindow) {
      const targetX = side === "left" ? 0 : maxX;
      try {
        const p = await appWindow.innerPosition();
        await appWindow.setPosition(new PhysicalPosition(Math.round(targetX), Math.max(0, Math.min(p.y, maxY))));
      } catch {  }
    }
    return;
  }
  if (cmd.action === "set_visible") {
    avatarHidden.value = !cmd.visible;
    if (!cmd.visible) {
      lastExplicitHideAt = Date.now();
      cursorOnCard.value = false;
      cursorOnSideOverlay.value = false;
      await setIgnore(true);
      try { await appWindow?.hide(); } catch {  }
    } else {
      lastExplicitHideAt = 0;
      dockSide.value = null;
      documentHidden.value = false;
      try { await appWindow?.show(); await appWindow?.unminimize(); } catch {  }
      await setIgnore(false);
    }
    return;
  }
  if (cmd.action === "set_perch") {
    perchMode.value = cmd.on;
    if (cmd.on) {
      await captureCurrentPos();
      dockSide.value = null;
      const perchedOn = await syncPerchToForegroundWindow(true);
      stopPerchTracking();
      perchTrackTimer = window.setInterval(() => {
        if (!perchMode.value) { stopPerchTracking(); return; }
        void syncPerchToForegroundWindow(false);
      }, 1800);
      showBubble(perchedOn === "window" ? "好呀，我坐到这个窗口上边陪你~" : "好呀，我去屏幕顶边坐着/探头看着你~", 2800, true);
    } else {
      stopPerchTracking();
      if (appWindow && savedPosBeforeMove) {
        const [rx, ry] = savedPosBeforeMove;
        savedPosBeforeMove = null;
        try { await appWindow.setPosition(new PhysicalPosition(Math.round(Math.max(0, Math.min(rx, maxX))), Math.round(Math.max(0, Math.min(ry, maxY))))); } catch {  }
      }
    }
    return;
  }
  if (cmd.action === "set_always_on_top") {
    try { await appWindow?.setAlwaysOnTop(cmd.on); } catch {  }
    return;
  }
  if (cmd.action === "play_expression") {
    const e = cmd.emotion || "playful";
    emotion.value = e;
    emotionIntensity.value = 0.78;
    emoMix.value = { [e]: 1 };
    emoLease.take("thought", Date.now(), 6000, { ownsMix: true });
    idleActNonce.value++;
    if (cmd.notice) showBubble(cmd.notice, 6500, true);
    return;
  }
  if (cmd.action === "trigger_sprite_state") {
    triggerManualSpriteState(cmd.state || "", { durationMs: cmd.durationMs, hold: cmd.hold });
    return;
  }
  if (cmd.action === "resize") {
    const curW = winCssW.value || SIZE_W.md;
    let nextW = curW;
    if (cmd.mode === "bigger") nextW = Math.min(540, Math.round(curW * 1.18));
    else if (cmd.mode === "smaller") nextW = Math.max(210, Math.round(curW * 0.84));
    else if (cmd.mode === "reset") nextW = SIZE_W.md;
    else nextW = SIZE_W[cmd.mode] ?? SIZE_W.md;
    petSize.value = curPreset(nextW);
    await applySize(nextW, Math.round(nextW * ratio()));
    return;
  }
  if (cmd.action === "crop") {
    cropLevel.value = cmd.level;
    localStorage.setItem("partita.crop", cmd.level);
    const curW = winCssW.value || SIZE_W.md;
    await applySize(curW, Math.round(curW * (CROP_RATIO[cmd.level] ?? CROP_RATIO.full)));
    return;
  }
  if (cmd.action === "restore_position") {
    if (appWindow && savedPosBeforeMove) {
      const [rx, ry] = savedPosBeforeMove;
      savedPosBeforeMove = null;
      const x = Math.max(0, Math.min(rx, maxX));
      const y = Math.max(0, Math.min(ry, maxY));
      try { await appWindow.setPosition(new PhysicalPosition(Math.round(x), Math.round(y))); } catch {  }
      localStorage.setItem("partita.pos", `${Math.round(x)},${Math.round(y)}`);
    } else {
      await restoreWindowPos();
    }
    if (cmd.notice) showBubble(cmd.notice, 5000, true);
    return;
  }
  if (cmd.action === "move_anchor") {
    if (!savedPosBeforeMove || !cmd.byMeta) await captureCurrentPos();
    let x = maxX - pad;
    let y = maxY - pad;
    switch (cmd.anchor) {
      case "top_left": x = pad; y = pad; break;
      case "top_right": x = maxX - pad; y = pad; break;
      case "bottom_left": x = pad; y = maxY - pad; break;
      case "bottom_right": x = maxX - pad; y = maxY - pad; break;
      case "left": x = pad; y = Math.round(maxY * 0.5); break;
      case "right": x = maxX - pad; y = Math.round(maxY * 0.5); break;
      case "top": x = Math.round(maxX * 0.5); y = pad; break;
      case "bottom": x = Math.round(maxX * 0.5); y = maxY - pad; break;
      case "center": x = Math.round(maxX * 0.5); y = Math.round(maxY * 0.5); break;
    }
    x = Math.max(0, Math.min(x, maxX));
    y = Math.max(0, Math.min(y, maxY));
    dockSide.value = null;
    try { await appWindow?.setPosition(new PhysicalPosition(Math.round(x), Math.round(y))); } catch {  }
    if (!cmd.byMeta) localStorage.setItem("partita.pos", `${Math.round(x)},${Math.round(y)}`);
    if (cmd.notice) showBubble(cmd.notice, 6500, true);
    return;
  }
  if (cmd.action === "move_delta") {
    if (!savedPosBeforeMove || !cmd.byMeta) await captureCurrentPos();
    if (!appWindow) return;
    try {
      const p = await appWindow.innerPosition();
      const x = Math.max(0, Math.min(p.x + Math.round(cmd.dx * dpr), maxX));
      const y = Math.max(0, Math.min(p.y + Math.round(cmd.dy * dpr), maxY));
      dockSide.value = null;
      await appWindow.setPosition(new PhysicalPosition(x, y));
      if (!cmd.byMeta) localStorage.setItem("partita.pos", `${x},${y}`);
      if (cmd.notice) showBubble(cmd.notice, 5000, true);
    } catch {  }
  }
}
const savedVoice = localStorage.getItem("partita.voice");
const voice = ref(VOICES.some((v) => v.id === savedVoice) ? savedVoice! : VOICES[0].id);
function changeVoice() {
  localStorage.setItem("partita.voice", voice.value);
  if (ws?.readyState !== WebSocket.OPEN) return;
  const msg: SetVoiceMessage = { type: "set_voice", payload: { voiceId: voice.value } };
  ws.send(JSON.stringify(msg));
}

let restoredCurrent = false;
const avatarUrl = ref(AVATARS[0].url);
watch(avatarUrl, (u) => pushCurrent(u));
watch(avatarUrl, () => { spriteTakeover.value = undefined; threeGestureLegacyMasked.value = false; live2dGestureLegacyMasked.value = false; });
const AVATAR_BASE = `http://localhost:${AVATAR_PORT}`;
const avatarOptions = computed(() => [
  ...AVATARS,
  ...avatarSettings.imported.map((it) => ({ label: it.label, url: `${AVATAR_BASE}/${it.rel}` })),
]);
function migrateLocalToBrain() {
  if (localStorage.getItem("partita.migratedAvatarToBrain")) return;
  try {
    const imp = JSON.parse(localStorage.getItem("importedAvatars") || "[]");
    if (Array.isArray(imp) && imp.length && !avatarSettings.imported.length) pushImported(imp);
    const tun = JSON.parse(localStorage.getItem("partita.avatarTuning") || "{}");
    for (const url in tun) if (tun[url]?.sway && !avatarSettings.tuning[url]) saveSway(url, { ...SWAY_DEFAULT, ...tun[url].sway });
    const ovr = JSON.parse(localStorage.getItem("partita.avatarOverrides") || "{}");
    for (const url in ovr) if (ovr[url]?.hide && !avatarSettings.overrides[url]) saveOverride(url, ovr[url]);
  } catch {  }
  localStorage.setItem("partita.migratedAvatarToBrain", "1");
}

const avatarMap = ref<{ name: string; kind: string; emotion?: string; intensity?: "low" | "mid" | "high"; triggers?: string[]; pair?: string; faces?: string[] }[] | null>(null);
const effectiveAvatarMap = computed(() => {
  const ov = emotionMapOf(avatarUrl.value);
  const manual = assetMapOf(avatarUrl.value);
  if (!Object.keys(ov).length && !Object.keys(manual).length) return avatarMap.value;
  const m = (avatarMap.value ?? []).map((it) => ({ ...it }));
  const byName = new Map(m.map((it) => [it.name, it]));
  for (const [name, emo] of Object.entries(ov)) {
    const it = byName.get(name);
    if (it) { it.kind = "emotion"; it.emotion = emo; } else m.push({ name, kind: "emotion", emotion: emo });
  }
  for (const [name, entry] of Object.entries(manual)) {
    const it = byName.get(name);
    const kind = entry.kind ?? it?.kind ?? "action";
    const next = { name, kind, ...(kind === "emotion" && entry.emotion ? { emotion: entry.emotion } : {}), ...(kind === "emotion" && entry.intensity ? { intensity: entry.intensity } : {}), ...(entry.triggers?.length ? { triggers: entry.triggers } : {}), ...(kind === "toggle" && entry.pair ? { pair: entry.pair } : {}), ...(entry.faces?.length ? { faces: entry.faces } : {}) };
    if (it) Object.assign(it, next);
    else { m.push(next); byName.set(name, next); }
  }
  return m;
});
async function sendAvatarAssets() {
  if (ws?.readyState !== WebSocket.OPEN) return;
  if (avatarKind.value !== "live2d") return;
  const modelId = avatarUrl.value;
  try {
    const a = await extractAvatarAssets(modelId);
    if (avatarUrl.value !== modelId || avatarKind.value !== "live2d") return;
    ws.send(JSON.stringify({
      type: "avatar_assets",
      payload: {
        modelId,
        expressions: a.expressions.map((e) => ({ name: e.name, params: e.params.map((p) => ({ id: p.id, value: p.value })) })),
        motions: a.motions.map((m) => ({ name: m.name, group: m.group, moved: m.moved })),
      },
    }));
  } catch {  }
}
watch(avatarUrl, () => {
  latestAvatarCapabilityReport = null;
  avatarMap.value = null;
  sendAvatarAssets();
});
watch(() => avatarSettings.assetMap, () => { sendAvatarAssets(); }, { deep: true });

const swayCfg = ref<SwayCfg>(getSway(avatarUrl.value));
const frameCfg = ref<FrameCfg>(getFrame(avatarUrl.value));
const cardCfg = ref<CardCfg | null>(getCard(avatarUrl.value));
const postureCfg = ref<PostureCfg>(getPosture(avatarUrl.value));
const threeCfg = ref<ThreeCfg>(getThree(avatarUrl.value));
watch([avatarUrl, () => avatarSettings.tuning], () => {
  swayCfg.value = getSway(avatarUrl.value);
  frameCfg.value = getFrame(avatarUrl.value);
  cardCfg.value = getCard(avatarUrl.value);
  postureCfg.value = getPosture(avatarUrl.value);
  threeCfg.value = getThree(avatarUrl.value);
  applyCardSize();
}, { deep: true });
const hideParts = ref<string[]>(overrideFor(avatarUrl.value).hide?.parts ?? []);
watch([avatarUrl, () => avatarSettings.overrides], () => { hideParts.value = overrideFor(avatarUrl.value).hide?.parts ?? []; }, { deep: true });
const excludeMotions = ref<string[]>(motionExcludeOf(avatarUrl.value));
watch([avatarUrl, () => avatarSettings.motionExclude], () => { excludeMotions.value = motionExcludeOf(avatarUrl.value); }, { deep: true });
const petName = ref(localStorage.getItem("partita.name") || "Partita");
const editingName = ref(false);
const nameDraft = ref("");
const nameInput = ref<HTMLInputElement | null>(null);
function startEditName() {
  nameDraft.value = petName.value;
  editingName.value = true;
  nextTick(() => nameInput.value?.focus());
}
function finishName() {
  if (!editingName.value) return;
  editingName.value = false;
  const name = nameDraft.value.trim() || "Partita";
  petName.value = name;
  localStorage.setItem("partita.name", name);
  pushName();
}
function pushName() {
  if (ws?.readyState !== WebSocket.OPEN) return;
  const msg: SetName = { type: "set_name", payload: { name: petName.value } };
  ws.send(JSON.stringify(msg));
}

async function pushPrivacy(): Promise<void> {
  let on = false;
  try { on = await invokeNative<boolean>("privacy_on"); } catch {  }
  privacyActive = on;
  privacyUiOn.value = on;
  if (on) stopBgAmbientCamera(false);
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "set_privacy", payload: { on } }));
}

let bgVisionEnabled = true;
let bgAmbientEnabled = false;
let bgAmbientScene: CameraAmbientScene = "desk";
let privacyActive = false;
const privacyUiOn = ref(false);
const {
  airGestureHudOn,
  airGestureRunning,
  airGesturePose,
  airGestureFlash,
  airGesturePoseLabel,
  stopAirGestureFromPet,
  airDockMode,
  airDictating,
  airRadialSlots,
  airRemoteDockComp,
  toggleAirDock,
  toggleAirDictation,
  desktopGuideUi,
  desktopGuideResuming,
  desktopGuideActive,
  applyDesktopGuideState,
  resumeDesktopGuideFromPet,
  stopDesktopGuideFromPet,
  confirmDesktopGuideFromPet,
  executeDesktopGuideStepFromPet,
  connectAirGestureHud,
  disposeAirAndGuide,
} = usePetAirAndGuide({
  brainPort: BRAIN_PORT,
  listening: computed(() => listening.value),
  toggleListen: () => { void toggleListen(); },
  closeMenu: () => closeMenu(),
  closeArcMenu: () => closeArcMenu(),
  showBubble: (text, stay, priority, sticker) => showBubble(text, stay, priority, sticker),
  invokeNative: (cmd, args) => invokeNative(cmd, args),
});
let cameraYieldedToConsole = false;
let bgCamStream: MediaStream | null = null;
let bgCamVideo: HTMLVideoElement | null = null;
let bgAmbientRunning = false;
let bgAmbientStarting = false;
let bgAmbientRetries = 0;
let bgAmbientHeartbeat: number | null = null;
let bgPresenceProbeTimer: number | null = null;
let bgFastProbeTimer: number | null = null;
let bgFastProbeFollowUpTimer: number | null = null;
let bgAmbientBusyTimer: number | null = null;
let bgAmbientInitTimer: number | null = null;
let bgAmbientRetryTimer: number | null = null;
let bgAmbientReclaimTimer: number | null = null;

const bgAmbientWatcher = new PcAmbientCameraWatcher(
  () => bgCamVideo,
  (frame) => {
    if (ws?.readyState !== WebSocket.OPEN || privacyActive) return;
    const trackLabel = bgCamStream?.getVideoTracks()[0]?.label?.trim();
    bgAmbientWatcher.setBusy(true);
    if (bgAmbientBusyTimer !== null) window.clearTimeout(bgAmbientBusyTimer);
    bgAmbientBusyTimer = window.setTimeout(() => {
      bgAmbientBusyTimer = null;
      bgAmbientWatcher.setBusy(false);
    }, 12_000);
    ws.send(JSON.stringify({
      type: "camera_ambient_frame",
      payload: {
        imageDataUrl: frame.imageDataUrl,
        sourceLabel: trackLabel ? `桌宠常驻视觉（${trackLabel}）` : "桌宠常驻视觉",
        trigger: frame.trigger,
        scene: frame.scene,
        ...(frame.cueText ? { cueText: frame.cueText } : {}),
        mandatory: frame.mandatory,
        sensorSource: "visual_only",
      },
    }));
  },
  undefined,
  (ev) => {
    if (!bgAmbientRunning || !bgCamVideo || privacyActive) return;
    if (ev.kind === "luma_only") {
      void reportCameraAmbientLumaOnly(ev.luma, BRAIN_PORT);
    } else {
      void reportCameraPresenceProbe(bgCamVideo, BRAIN_PORT).then((res) => {
        if (typeof res?.luma === "number") bgAmbientWatcher.noteExternalLumaReport(res.luma);
      });
    }
  },
);

function shouldRunBgAmbient(): boolean {
  return ws?.readyState === WebSocket.OPEN
    && bgVisionEnabled
    && bgAmbientEnabled
    && !privacyActive
    && !cameraYieldedToConsole;
}

function stopBgAmbientCamera(notifyServer = true): void {
  const wasRunning = bgAmbientRunning;
  bgAmbientRunning = false;
  bgAmbientStarting = false;
  bgAmbientWatcher.stop();
  if (bgAmbientHeartbeat !== null) { window.clearInterval(bgAmbientHeartbeat); bgAmbientHeartbeat = null; }
  if (bgPresenceProbeTimer !== null) { window.clearInterval(bgPresenceProbeTimer); bgPresenceProbeTimer = null; }
  if (bgFastProbeTimer !== null) { window.clearTimeout(bgFastProbeTimer); bgFastProbeTimer = null; }
  if (bgFastProbeFollowUpTimer !== null) { window.clearTimeout(bgFastProbeFollowUpTimer); bgFastProbeFollowUpTimer = null; }
  if (bgAmbientBusyTimer !== null) { window.clearTimeout(bgAmbientBusyTimer); bgAmbientBusyTimer = null; }
  if (bgAmbientInitTimer !== null) { window.clearTimeout(bgAmbientInitTimer); bgAmbientInitTimer = null; }
  if (bgAmbientRetryTimer !== null) { window.clearTimeout(bgAmbientRetryTimer); bgAmbientRetryTimer = null; }
  if (bgAmbientReclaimTimer !== null) { window.clearTimeout(bgAmbientReclaimTimer); bgAmbientReclaimTimer = null; }
  if (bgCamStream) {
    bgCamStream.getTracks().forEach((t) => t.stop());
    bgCamStream = null;
  }
  if (bgCamVideo) {
    bgCamVideo.srcObject = null;
    bgCamVideo = null;
  }
  if (notifyServer && wasRunning && ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({
      type: "camera_ambient_state",
      payload: { active: false, scene: bgAmbientScene, host: "pet" },
    }));
  }
}

function scheduleFastPresenceProbe(delayMs?: number, followUpMs?: number): void {
  if (!bgAmbientRunning || !bgCamVideo || privacyActive) return;
  const d1 = Math.max(0, Math.min(8000, Math.round(delayMs ?? 500)));
  const d2 = typeof followUpMs === "number" && followUpMs > 0 ? Math.min(6000, Math.round(followUpMs)) : 0;
  if (bgFastProbeTimer !== null) { window.clearTimeout(bgFastProbeTimer); bgFastProbeTimer = null; }
  if (bgFastProbeFollowUpTimer !== null) { window.clearTimeout(bgFastProbeFollowUpTimer); bgFastProbeFollowUpTimer = null; }
  bgFastProbeTimer = window.setTimeout(() => {
    bgFastProbeTimer = null;
    if (!bgAmbientRunning || !bgCamVideo || privacyActive) return;
    void reportCameraPresenceProbe(bgCamVideo, BRAIN_PORT).then((res) => {
      if (!d2 || !bgAmbientRunning || !bgCamVideo || privacyActive) return;
      if (res?.seatState === "owner" || res?.seatState === "other") return;
      bgFastProbeFollowUpTimer = window.setTimeout(() => {
        bgFastProbeFollowUpTimer = null;
        if (!bgAmbientRunning || !bgCamVideo || privacyActive) return;
        void reportCameraPresenceProbe(bgCamVideo, BRAIN_PORT);
      }, d2);
    });
  }, d1);
}

async function startBgAmbientCamera(): Promise<void> {
  if (!shouldRunBgAmbient() || bgAmbientRunning || bgAmbientStarting) return;
  if (!navigator.mediaDevices?.getUserMedia) return;
  bgAmbientStarting = true;
  let stream: MediaStream | null = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    if (!shouldRunBgAmbient()) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play().catch(() => {  });
    if (!video.videoWidth || !video.videoHeight) {
      await new Promise<void>((resolve) => {
        video.onloadedmetadata = () => resolve();
        window.setTimeout(resolve, 1500);
      });
    }
    if (!shouldRunBgAmbient()) {
      stream.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
      return;
    }
    bgCamStream = stream;
    bgCamVideo = video;
    bgAmbientRunning = true;
    bgAmbientRetries = 0;
    bgAmbientWatcher.start(bgAmbientScene);
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: "camera_ambient_state",
        payload: { active: true, scene: bgAmbientScene, host: "pet" },
      }));
    }
    bgAmbientInitTimer = window.setTimeout(() => {
      bgAmbientInitTimer = null;
      if (!bgAmbientRunning || !bgCamVideo) return;
      void reportCameraPresenceProbe(bgCamVideo, BRAIN_PORT).then((res) => {
        if (typeof res?.luma === "number") bgAmbientWatcher.noteExternalLumaReport(res.luma);
      });
      bgAmbientWatcher.snapNow({ trigger: "periodic_check", scene: bgAmbientScene, mandatory: false });
    }, 3000);
    bgPresenceProbeTimer = window.setInterval(() => {
      if (bgAmbientRunning && bgCamVideo) {
        void reportCameraPresenceProbe(bgCamVideo, BRAIN_PORT).then((res) => {
          if (typeof res?.luma === "number") bgAmbientWatcher.noteExternalLumaReport(res.luma);
        });
      }
    }, 30_000);
    bgAmbientHeartbeat = window.setInterval(() => {
      if (bgAmbientRunning && ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: "camera_ambient_state",
          payload: { active: true, scene: bgAmbientScene, host: "pet" },
        }));
      }
    }, 60_000);
  } catch (err) {
    stream?.getTracks().forEach((t) => t.stop());
    const name = err instanceof DOMException ? err.name : "";
    const friendly = name === "NotAllowedError"
      ? "桌宠窗口未获得摄像头权限"
      : name === "NotFoundError"
        ? "未检测到可用电脑摄像头"
        : name === "NotReadableError"
          ? "摄像头正被其他软件占用，稍后自动重试"
          : `桌宠常驻镜头启动失败：${err instanceof Error ? err.message : String(err)}`;
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: "camera_ambient_state",
        payload: { active: false, scene: bgAmbientScene, host: "pet", error: friendly },
      }));
    }
    if ((name === "NotReadableError" || name === "AbortError") && bgAmbientRetries < 4 && shouldRunBgAmbient()) {
      bgAmbientRetries += 1;
      if (bgAmbientRetryTimer !== null) window.clearTimeout(bgAmbientRetryTimer);
      bgAmbientRetryTimer = window.setTimeout(() => {
        bgAmbientRetryTimer = null;
        void startBgAmbientCamera();
      }, 4000);
    }
  } finally {
    bgAmbientStarting = false;
  }
}

function syncBgAmbientCamera(delayMs = 0): void {
  if (bgAmbientReclaimTimer !== null) {
    window.clearTimeout(bgAmbientReclaimTimer);
    bgAmbientReclaimTimer = null;
  }
  if (!shouldRunBgAmbient()) {
    stopBgAmbientCamera(true);
    return;
  }
  if (bgAmbientRunning || bgAmbientStarting) return;
  if (delayMs > 0) {
    bgAmbientReclaimTimer = window.setTimeout(() => {
      bgAmbientReclaimTimer = null;
      void startBgAmbientCamera();
    }, delayMs);
  } else {
    void startBgAmbientCamera();
  }
}

function timeGreeting(): string {
  const h = appHour();
  if (h < 5) return "夜深了，还没睡啊？";
  if (h < 9) return "早啊。";
  if (h < 12) return "上午好，今天打算先忙啥？";
  if (h < 14) return "中午了，吃饭没？";
  if (h < 18) return "下午好。";
  if (h < 23) return "晚上好。";
  return "都这么晚了，差不多早点歇着。";
}

const blink = ref(false);
const lookOffset = ref(0);
const idleAction = ref("");
let blinkTimer: number | undefined;
let lookTimer: number | undefined;
function scheduleBlink() {
  blinkTimer = window.setTimeout(() => {
    blink.value = true;
    window.setTimeout(() => (blink.value = false), 140);
    scheduleBlink();
  }, 2500 + Math.random() * 4000);
}
function scheduleLook() {
  lookTimer = window.setTimeout(() => {
    lookOffset.value = (Math.random() < 0.5 ? -1 : 1) * (2 + Math.random() * 2);
    window.setTimeout(() => (lookOffset.value = 0), 900);
    scheduleLook();
  }, 4000 + Math.random() * 6000);
}

const pokeMsg = ref("");
const {
  richBubble,
  richBubbleComp,
  clearRichBubble,
  showRichBubble,
  onRichBubbleHover,
  onRichBubbleToggleTodo,
  onRichBubbleAction,
} = usePetRichBubble({
  isBubblesMuted: () => bubblesMuted.value,
  isFullscreenQuiet: () => fullscreenQuiet.value,
  clearPokeBanner: () => {
    pokeMsg.value = "";
    pokeSticker.value = "";
    if (pokeTimer) { window.clearTimeout(pokeTimer); pokeTimer = undefined; }
  },
  setBubbleLockUntil: (untilMs) => { bubbleLockUntil = untilMs; },
  markActive: () => markActive(),
  sendWs: (msg) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); },
  showBubble: (text, stay, priority, sticker) => showBubble(text, stay, priority, sticker),
  openAdmin: (tab) => openAdmin(tab),
});

const squish = ref(false);
let pokeTimer: number | undefined;
let deferredPokeStay = 0;
let deferredPokeAt = 0;
let replyFadeTimer: number | undefined;
let sysClearTimer: number | undefined;
let bubbleLockUntil = 0;
function showBubble(text: string, stay = 2600, priority = false, sticker = "") {
  if (bubblesMuted.value && !sticker) return;
  if (fullscreenQuiet.value && !priority) return;
  if (!priority && Date.now() < bubbleLockUntil) return;
  if (priority && richBubble.value) clearRichBubble();
  pokeMsg.value = text;
  pokeSticker.value = sticker;
  if (priority) bubbleLockUntil = Date.now() + stay;
  if (pokeTimer) window.clearTimeout(pokeTimer);
  if (priority && busyStatus.value) {
    deferredPokeStay = stay;
    deferredPokeAt = Date.now();
    pokeTimer = window.setTimeout(() => {
      pokeMsg.value = ""; pokeSticker.value = ""; deferredPokeStay = 0;
    }, Math.max(stay, 12000));
  } else {
    deferredPokeStay = 0;
    pokeTimer = window.setTimeout(() => { pokeMsg.value = ""; pokeSticker.value = ""; }, stay);
  }
}
const pokeSticker = ref("");

const pokeCount = ref(Number(localStorage.getItem("partita.pokes")) || 0);
const pokeRegion = ref<TouchRegion>("head");
let lastTapRegion: TouchRegion = "head";
const pokeMilestones: Record<number, string> = {
  5: "嘿嘿，你很喜欢摸我嘛~",
  15: "我们越来越熟啦！",
  30: "有你在身边真好~",
  50: "你是我最好的朋友！💕",
  100: "摸了我 100 次啦，我会一直陪着你哦~",
  200: "（脸都被你摸亮了）你真的好喜欢我呀😳",
};
type PetParticle = { id: number; kind: "heart" | "star" | "spark"; color: string; dx: number; rot: number; scale: number };
const particles = ref<PetParticle[]>([]);
let particleSeq = 0;
function spawnParticles(tone: "warm" | "blush" | "spark" | "playful" = "warm") {
  if (!particlesOn.value) return;
  const pool: Array<{ kind: PetParticle["kind"]; color: string }> =
    tone === "blush"
      ? [
          { kind: "heart", color: "#ff7e8a" },
          { kind: "heart", color: "#f6999b" },
          { kind: "spark", color: "#ffd2d8" },
        ]
      : tone === "spark"
        ? [
            { kind: "star", color: "#f7d27c" },
            { kind: "spark", color: "#9ee6ff" },
            { kind: "star", color: "#f7dfb3" },
          ]
        : tone === "playful"
          ? [
              { kind: "spark", color: "#ffd584" },
              { kind: "star", color: "#f6999b" },
              { kind: "heart", color: "#ff9aa2" },
            ]
          : pokeCount.value >= 50
            ? [
                { kind: "heart", color: "#f6999b" },
                { kind: "heart", color: "#ff7e8a" },
                { kind: "star", color: "#f2c87e" },
                { kind: "spark", color: "#f7dfb3" },
              ]
            : pokeCount.value >= 15
              ? [
                  { kind: "heart", color: "#f6999b" },
                  { kind: "star", color: "#f2c87e" },
                  { kind: "spark", color: "#f7dfb3" },
                ]
              : [
                  { kind: "star", color: "#f2c87e" },
                  { kind: "spark", color: "#f7dfb3" },
                ];
  const n = 4 + Math.floor(Math.random() * 3);
  for (let i = 0; i < n; i++) {
    const id = particleSeq++;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    const dx = (Math.random() * 2 - 1) * 34;
    const rot = (Math.random() * 2 - 1) * 38;
    const scale = 0.8 + Math.random() * 0.45;
    particles.value.push({ id, kind: pick.kind, color: pick.color, dx, rot, scale });
    window.setTimeout(() => { particles.value = particles.value.filter((p) => p.id !== id); }, 950);
  }
}
function resolveTapRegionFromEvent(e: { clientX: number; clientY: number }): TouchRegion {
  const rect = card.value?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return "head";
  const rx = (e.clientX - rect.left) / rect.width;
  const ry = (e.clientY - rect.top) / rect.height;
  return classifyTouchRegion({ rx, ry, cropLevel: cropLevel.value, docked: docked.value });
}
const headRubDetector = new HeadRubDetector();
const rubbingHead = ref(false);
let rubbingHeadTimer: number | undefined;
function poke(region?: TouchRegion, opts?: { rubbing?: boolean }) {
  markActive();
  const reg = opts?.rubbing ? "head" : (region ?? lastTapRegion);
  const profile = touchVisualProfile(reg);
  pokeRegion.value = reg;
  if (opts?.rubbing) {
    rubbingHead.value = true;
    if (rubbingHeadTimer) window.clearTimeout(rubbingHeadTimer);
    rubbingHeadTimer = window.setTimeout(() => { rubbingHead.value = false; }, 2200);
  }
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "avatar_touch", payload: { region: reg, intensity: opts?.rubbing ? 0.92 : profile.intensity, capturedAt: Date.now() } }));
  }
  pokeCount.value++;
  localStorage.setItem("partita.pokes", String(pokeCount.value));
  spawnParticles(opts?.rubbing ? "blush" : profile.particleTone);
  const special = pokeMilestones[pokeCount.value];
  const line = opts?.rubbing ? pickHeadRubBubbleLine() : pickTouchBubbleLine(reg);
  showBubble(special || line, special ? 3400 : 2800, true);
  squish.value = true;
  window.setTimeout(() => (squish.value = false), 220);
  pokeNonce.value++;
}

const pokeNonce = ref(0);
const idleActNonce = ref(0);
let petDownX = 0, petDownY = 0, petDownT = 0, petMoved = false;
let holdTimer: number | undefined;
const HOLD_MS = 300;
function loadDblClickWindowMs(): number {
  const n = Number(localStorage.getItem("partita.life.dblClickMs"));
  return Number.isFinite(n) ? Math.max(150, Math.min(600, Math.round(n))) : 260;
}
const dblClickWindowMs = ref(loadDblClickWindowMs());
let pendingSingleTapTimer: number | undefined;
let lastSingleTapAt = 0;
let lastSingleTapX = 0;
let lastSingleTapY = 0;
function clearPendingSingleTap() {
  if (pendingSingleTapTimer) {
    window.clearTimeout(pendingSingleTapTimer);
    pendingSingleTapTimer = undefined;
  }
  lastSingleTapAt = 0;
}
const isThreeLike = computed(() => avatarKind.value === "vrm" || avatarKind.value === "gltf" || avatarKind.value === "pmx");
let orbit: { x: number; y: number; yaw: number; pitch: number } | null = null;
const ORBIT_YAW_PER_PX = 0.45;
const ORBIT_PITCH_PER_PX = 0.28;

function orbitDown(e: PointerEvent): boolean {
  if (e.button !== 1 || !isThreeLike.value) return false;
  e.preventDefault();
  orbit = { x: e.clientX, y: e.clientY, yaw: threeCfg.value.rotationY ?? 0, pitch: threeCfg.value.pitchDeg ?? 0 };
  (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId);
  return true;
}
function orbitMove(e: PointerEvent): boolean {
  if (!orbit) return false;
  const yaw = orbit.yaw + (e.clientX - orbit.x) * ORBIT_YAW_PER_PX;
  const pitch = orbit.pitch - (e.clientY - orbit.y) * ORBIT_PITCH_PER_PX;
  threeCfg.value = {
    ...threeCfg.value,
    rotationY: ((yaw % 360) + 360) % 360 > 180 ? (((yaw % 360) + 360) % 360) - 360 : ((yaw % 360) + 360) % 360,
    pitchDeg: Math.max(-30, Math.min(40, pitch)),
  };
  return true;
}
function orbitUp(): boolean {
  if (!orbit) return false;
  orbit = null;
  saveThree(avatarUrl.value, threeCfg.value);
  return true;
}
function resetView() {
  threeCfg.value = {
    ...threeCfg.value,
    zoom: THREE_DEFAULT.zoom,
    offsetX: THREE_DEFAULT.offsetX,
    offsetY: THREE_DEFAULT.offsetY,
    rotationY: THREE_DEFAULT.rotationY,
    pitchDeg: THREE_DEFAULT.pitchDeg,
  };
  saveThree(avatarUrl.value, threeCfg.value);
}

function petDown(e: PointerEvent) {
  if (orbitDown(e)) return;
  if (e.button !== 0) return;
  stopGravityDrop();
  petDownX = e.clientX; petDownY = e.clientY; petDownT = Date.now(); petMoved = false;
  lastTapRegion = resolveTapRegionFromEvent(e);
  clearTimeout(holdTimer);
  holdTimer = window.setTimeout(() => {
    clearPendingSingleTap();
    dragging.value = true;
  }, HOLD_MS);
}
function petMove(e: PointerEvent) {
  if (orbitMove(e)) return;
  if (petDownT && !petMoved && (e.buttons & 1) && Math.hypot(e.clientX - petDownX, e.clientY - petDownY) > 6) {
    petMoved = true;
    clearPendingSingleTap();
    headRubDetector.reset();
    stopRoamStep();
    posBeforeFullscreen = null;
    closeArcMenu();
    dragging.value = true;
    lastMoveAt = Date.now();
    appWindow?.startDragging().catch(() => {});
    return;
  }
  if ((e.buttons & 1) === 0 && !dragging.value && !resizeMode.value && !docked.value && !arcOpen.value && !menuOpen.value) {
    const hoverReg = resolveTapRegionFromEvent(e);
    if (headRubDetector.feed(e.clientX, hoverReg)) {
      clearPendingSingleTap();
      triggerPetBounce();
      poke("head", { rubbing: true });
    }
  }
}
function petUp() {
  if (orbitUp()) return;
  clearTimeout(holdTimer);
  const wasGrabbed = dragging.value;
  if (!petMoved) {
    dragging.value = false;
    if (!wasGrabbed && petDownT && Date.now() - petDownT < 400) {
      if (resizeMode.value) {
        clearPendingSingleTap();
      } else if (arcOpen.value) {
        clearPendingSingleTap();
        closeArcMenu();
      } else if (docked.value) {
        clearPendingSingleTap();
        triggerPetBounce();
        poke("head");
      } else {
        const now = Date.now();
        const isDbl =
          lastSingleTapAt > 0
          && now - lastSingleTapAt <= dblClickWindowMs.value
          && Math.hypot(petDownX - lastSingleTapX, petDownY - lastSingleTapY) <= 26;
        if (isDbl) {
          clearPendingSingleTap();
          headRubDetector.reset();
          toggleArcMenu();
        } else {
          clearPendingSingleTap();
          lastSingleTapAt = now;
          lastSingleTapX = petDownX;
          lastSingleTapY = petDownY;
          const tapRegion = lastTapRegion;
          pendingSingleTapTimer = window.setTimeout(() => {
            pendingSingleTapTimer = undefined;
            lastSingleTapAt = 0;
            if (!dragging.value && !arcOpen.value && !resizeMode.value && !menuOpen.value) {
              triggerPetBounce();
              poke(tapRegion);
            }
          }, dblClickWindowMs.value);
        }
      }
    }
  }
  petDownT = 0;
}

const arcOpen = ref(false);
const arcHomeOpen = ref(false);
const arcHomeBusy = ref(false);
const arcHomeDevices = ref<Array<{ deviceKey: string; alias: string; domains: string[]; online: boolean; powerState?: string }>>([]);
const resizeMode = ref(false);
const bubblesMuted = ref(localStorage.getItem("partita.bubblesMuted") === "1");
const petBounce = ref(false);
let petBounceTimer: number | undefined;

function triggerPetBounce() {
  petBounce.value = false;
  void nextTick(() => {
    petBounce.value = true;
    if (petBounceTimer) window.clearTimeout(petBounceTimer);
    petBounceTimer = window.setTimeout(() => { petBounce.value = false; }, 380);
  });
}

function closeArcMenu() {
  arcOpen.value = false;
  arcHomeOpen.value = false;
  arcActionsOpen.value = false;
}

function toggleArcMenu() {
  if (arcOpen.value) {
    closeArcMenu();
    return;
  }
  closeMenu();
  arcOpen.value = true;
  arcHomeOpen.value = false;
  arcActionsOpen.value = false;
  cursorAwaySince = 0;
  triggerPetBounce();
}

function arcInteract() {
  if (isSpriteAvatar.value && petSpriteSlotItems.value.length > 1) {
    arcHomeOpen.value = false;
    arcActionsOpen.value = !arcActionsOpen.value;
    return;
  }
  closeArcMenu();
  triggerPetBounce();
  idleActNonce.value++;
  poke();
}

async function toggleArcHome() {
  if (arcHomeOpen.value) {
    arcHomeOpen.value = false;
    return;
  }
  arcHomeOpen.value = true;
  arcHomeBusy.value = true;
  try {
    const r = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/smarthome/status`);
    const j = (await r.json()) as { ok?: boolean; adopted?: Array<{ deviceKey: string; alias: string; domains: string[]; live?: { online: boolean; powerState?: string } }> };
    if (j.ok && Array.isArray(j.adopted)) {
      arcHomeDevices.value = j.adopted.slice(0, 4).map((d) => ({
        deviceKey: d.deviceKey,
        alias: d.alias,
        domains: d.domains || [],
        online: d.live?.online ?? false,
        powerState: d.live?.powerState,
      }));
    }
  } catch {  } finally {
    arcHomeBusy.value = false;
  }
}

async function arcHomeAct(deviceKey: string, action: "turn_on" | "turn_off") {
  arcHomeBusy.value = true;
  try {
    await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/smarthome/act`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceKey, action }),
    });
    const r = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/smarthome/status`);
    const j = (await r.json()) as { ok?: boolean; adopted?: Array<{ deviceKey: string; alias: string; domains: string[]; live?: { online: boolean; powerState?: string } }> };
    if (j.ok && Array.isArray(j.adopted)) {
      arcHomeDevices.value = j.adopted.slice(0, 4).map((d) => ({
        deviceKey: d.deviceKey,
        alias: d.alias,
        domains: d.domains || [],
        online: d.live?.online ?? false,
        powerState: d.live?.powerState,
      }));
    }
  } catch {  } finally {
    arcHomeBusy.value = false;
  }
}

function togglePrivacyQuick(closeOverlays = true) {
  const next = !privacyUiOn.value;
  privacyActive = next;
  privacyUiOn.value = next;
  syncBgAmbientCamera();
  if (appWindow) {
    void invokeNative("set_privacy_mode", { on: next }).catch(() => {});
  }
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "set_privacy", payload: { on: next } }));
  }
  if (closeOverlays) {
    closeArcMenu();
    showBubble(next ? "已开启隐私模式" : "已关闭隐私模式", 2200, true);
  }
}

function toggleMuteQuick() {
  const next = !muted.value;
  applyMute(next);
  if (appWindow) {
    void invokeNative("set_mute_mode", { on: next }).catch(() => {});
  }
}

function hidePetToTray() {
  closeMenu();
  closeArcMenu();
  lastExplicitHideAt = Date.now();
  if (appWindow) {
    void invokeNative("hide_pet_window").catch(() => {
      void appWindow?.hide().catch(() => {});
    });
  }
}

function toggleBubblesMuted() {
  bubblesMuted.value = !bubblesMuted.value;
  localStorage.setItem("partita.bubblesMuted", bubblesMuted.value ? "1" : "0");
  if (bubblesMuted.value) {
    pokeMsg.value = "";
    pokeSticker.value = "";
  }
}

function enterResizeMode() {
  closeMenu();
  closeArcMenu();
  resizeMode.value = true;
}

function exitResizeMode() {
  if (!resizeMode.value) return;
  resizeMode.value = false;
  saveWin(winCssW.value, winCssH.value);
}

const bubbleAnchorStyle = computed(() => {
  if (docked.value) return {};
  const topPx = cropLevel.value === "head" ? 10 : cropLevel.value === "half" ? 12 : 16;
  return { top: `${topPx}px` };
});

const dockOverlayLayout = computed(() => {
  if (!docked.value || !dockSide.value) return null;
  return computeDockedOverlayLayout({
    dockSide: dockSide.value,
    winW: winCssW.value,
    winH: winCssH.value,
    dockSize: DOCK_SIZE,
    dockOffset: dockOffset.value,
    cardTop: dockCardTop.value,
    maxCardW: 268,
    minSideW: 196,
  });
});
const dockOverlayStyle = computed((): Record<string, string | undefined> => dockOverlayLayout.value?.style ?? {});

const dockPokeLayout = computed(() => {
  if (!docked.value || !dockSide.value) return null;
  return computeDockedOverlayLayout({
    dockSide: dockSide.value,
    winW: winCssW.value,
    winH: winCssH.value,
    dockSize: DOCK_SIZE,
    dockOffset: dockOffset.value,
    cardTop: dockCardTop.value,
    maxCardW: 220,
    minSideW: 144,
    fitContent: true,
  });
});
const dockPokeStyle = computed((): Record<string, string | undefined> => (
  docked.value ? (dockPokeLayout.value?.style ?? {}) : bubbleAnchorStyle.value
));

const metDays = ref(0);
const petLifeCaption = ref("");
const petLifeSpot = ref("");
const showCaption = ref(localStorage.getItem("partita.cap") !== "0");
function toggleCaption() { showCaption.value = !showCaption.value; localStorage.setItem("partita.cap", showCaption.value ? "1" : "0"); }
const menuOpen = ref(false); const menuX = ref(0); const menuY = ref(0); const menuMaxH = ref(400);
const menuEl = ref<HTMLElement | null>(null);
const menuSection = ref<"" | "avatar" | "voice" | "more">("");
const MENU_MARGIN = 8;
const CURSOR_AWAY_MS = 1200;
let cursorAwaySince = 0;

const currentAvatarLabel = computed(() => {
  const hit = avatarOptions.value.find((a) => a.url === avatarUrl.value);
  return (hit?.label || "默认形象").replace(/^📁\s*/, "");
});
const currentVoiceLabel = computed(() => {
  const hit = VOICES.find((v) => v.id === voice.value);
  return hit?.label || voice.value;
});

function clampMenuPosition(scrollActiveOption = false) {
  const availH = Math.max(160, window.innerHeight - MENU_MARGIN * 2);
  menuMaxH.value = availH;
  void nextTick(() => {
    const el = menuEl.value;
    if (!el) return;
    const w = el.offsetWidth || 246;
    const h = Math.min(Math.max(el.offsetHeight, el.scrollHeight), availH);
    const maxX = Math.max(MENU_MARGIN, window.innerWidth - w - MENU_MARGIN);
    const maxY = Math.max(MENU_MARGIN, window.innerHeight - h - MENU_MARGIN);
    menuX.value = Math.max(MENU_MARGIN, Math.min(menuX.value, maxX));
    menuY.value = Math.max(MENU_MARGIN, Math.min(menuY.value, maxY));
    menuMaxH.value = Math.max(160, window.innerHeight - menuY.value - MENU_MARGIN);
    if (scrollActiveOption) {
      el.querySelector(".pm-opt.on")?.scrollIntoView({ block: "center" });
    }
  });
}

function toggleMenuSection(sec: "avatar" | "voice" | "more") {
  menuSection.value = menuSection.value === sec ? "" : sec;
  clampMenuPosition(menuSection.value === "avatar" || menuSection.value === "voice");
}

function selectAvatarFromMenu(url: string) {
  avatarUrl.value = url;
  menuSection.value = "";
  clampMenuPosition();
}

function selectVoiceFromMenu(id: string) {
  voice.value = id;
  changeVoice();
  menuSection.value = "";
  clampMenuPosition();
}

function openMenu(e: MouseEvent) {
  e.preventDefault();
  clearPendingSingleTap();
  closeArcMenu();
  menuSection.value = "";
  menuX.value = Math.max(MENU_MARGIN, Math.min(e.clientX, window.innerWidth - 248));
  menuY.value = Math.max(MENU_MARGIN, Math.min(e.clientY, window.innerHeight - 160));
  menuMaxH.value = Math.max(160, window.innerHeight - menuY.value - MENU_MARGIN);
  cursorAwaySince = 0;
  menuOpen.value = true;
  clampMenuPosition();
}
const autoQuietFullscreen = ref(localStorage.getItem("partita.life.autoQuiet") !== "0");
const keyReactOn = ref(localStorage.getItem("partita.life.keyReact") === "1");
const spriteAutoFlip = ref(localStorage.getItem("partita.life.autoFlip") !== "0");
const idleRoamOn = ref(localStorage.getItem("partita.life.roam") === "1");
const spriteGravityOn = ref(localStorage.getItem("partita.life.gravity") === "1");
const particlesOn = ref(localStorage.getItem("partita.life.particles") !== "0");

function toggleAutoQuietFullscreen() {
  autoQuietFullscreen.value = !autoQuietFullscreen.value;
  localStorage.setItem("partita.life.autoQuiet", autoQuietFullscreen.value ? "1" : "0");
  if (!autoQuietFullscreen.value && fullscreenQuiet.value) void setFullscreenQuiet(false);
}
function toggleIdleRoam() {
  idleRoamOn.value = !idleRoamOn.value;
  localStorage.setItem("partita.life.roam", idleRoamOn.value ? "1" : "0");
  if (!idleRoamOn.value) stopRoamStep();
}
function toggleSpriteGravity() {
  spriteGravityOn.value = !spriteGravityOn.value;
  localStorage.setItem("partita.life.gravity", spriteGravityOn.value ? "1" : "0");
  if (!spriteGravityOn.value) {
    stopGravityDrop();
  } else if (isSpriteAvatar.value && !docked.value && !perchMode.value && !dragging.value) {
    void startGravityDrop();
  }
}

const gravityDrop = new SpriteGravityDrop();
const gravityFalling = ref(false);
let gravityRaf = 0;

function stopGravityDrop() {
  gravityDrop.stop();
  if (gravityRaf) { cancelAnimationFrame(gravityRaf); gravityRaf = 0; }
  gravityFalling.value = false;
}

async function startGravityDrop() {
  if (!spriteGravityOn.value || !isSpriteAvatar.value || !appWindow || docked.value || perchMode.value || fullscreenQuiet.value || dragging.value) {
    return;
  }
  stopGravityDrop();
  try {
    const pos = await appWindow.innerPosition();
    const dpr = window.devicePixelRatio || 1;
    const availH = (window.screen.availHeight || window.screen.height || 720) * dpr;
    const winH = Math.max(1, window.innerHeight * dpr);
    const floorY = Math.max(0, Math.round(availH - winH));
    if (!gravityDrop.start(pos.y, floorY)) return;
    gravityFalling.value = true;
    const fixedX = pos.x;
    let lastTs = performance.now();
    const tick = (now: number) => {
      if (!gravityDrop.isActive() || dragging.value || docked.value || perchMode.value || !spriteGravityOn.value) {
        stopGravityDrop();
        return;
      }
      const dt = Math.max(0.001, Math.min(0.05, (now - lastTs) / 1000));
      lastTs = now;
      const step = gravityDrop.step(dt);
      void appWindow?.setPosition(new PhysicalPosition(Math.round(fixedX), Math.round(step.y))).catch(() => {});
      if (step.settled) {
        gravityFalling.value = false;
        gravityRaf = 0;
        return;
      }
      gravityRaf = requestAnimationFrame(tick);
    };
    gravityRaf = requestAnimationFrame(tick);
  } catch {
    stopGravityDrop();
  }
}

const typingBeat = ref(0);
let keyBurstTimers: number[] = [];
function clearKeyBurst() {
  for (const t of keyBurstTimers) window.clearTimeout(t);
  keyBurstTimers = [];
}
function triggerTypingBurst(count: number) {
  if (!keyReactOn.value || count <= 0) return;
  clearKeyBurst();
  const beats = Math.min(8, Math.max(1, count));
  const stepMs = Math.max(115, Math.min(220, Math.round(1500 / beats)));
  for (let i = 0; i < beats; i++) {
    const t = window.setTimeout(() => { typingBeat.value++; }, i * stepMs);
    keyBurstTimers.push(t);
  }
}
function onPetInputActivity() {
  markActive();
  if (keyReactOn.value) typingBeat.value++;
}

const fullscreenQuiet = ref(false);
const gpuDeepSleep = ref(false);
let fsConfirmStreak = 0;
let fsDeepSleepTimer: number | undefined;
let posBeforeFullscreen: [number, number] | null = null;

function isRealBlockingFullscreen(p: { app?: string; title?: string; fullscreen?: boolean }): boolean {
  if (p.fullscreen !== true) return false;
  const title = String(p.title ?? "").trim();
  const app = String(p.app ?? "").trim();
  if (!title) return false;
  if (/partita\s*desk|partita副屏/i.test(title)) return false;
  if (/^(?:partita|explorer|shellexperiencehost|searchhost|startmenuexperiencehost|lockapp)(\.exe)?$/i.test(app)) return false;
  return true;
}

async function setFullscreenQuiet(on: boolean) {
  if (fullscreenQuiet.value === on) return;
  fullscreenQuiet.value = on;
  if (fsDeepSleepTimer) { window.clearTimeout(fsDeepSleepTimer); fsDeepSleepTimer = undefined; }
  if (on) {
    fsDeepSleepTimer = window.setTimeout(() => {
      if (fullscreenQuiet.value) gpuDeepSleep.value = true;
    }, 15_000);
  } else {
    gpuDeepSleep.value = false;
  }
  if (!appWindow) return;
  try {
    const dpr = window.devicePixelRatio || 1;
    const screenW = (window.screen.availWidth || window.screen.width || 1280) * dpr;
    const winW = Math.max(1, window.innerWidth * dpr);
    const maxX = Math.max(0, screenW - winW);
    if (on) {
      const p = await appWindow.innerPosition();
      if (p.x > 16 * dpr && maxX - p.x > 16 * dpr) {
        posBeforeFullscreen = [p.x, p.y];
        const targetX = p.x + winW * 0.5 < screenW * 0.5 ? 0 : maxX;
        await appWindow.setPosition(new PhysicalPosition(Math.round(targetX), p.y));
      } else {
        posBeforeFullscreen = null;
      }
    } else if (posBeforeFullscreen) {
      const [rx, ry] = posBeforeFullscreen;
      posBeforeFullscreen = null;
      await appWindow.setPosition(new PhysicalPosition(Math.round(Math.max(0, Math.min(rx, maxX))), Math.round(ry)));
    }
  } catch {  }
}

const isRoamingStep = ref(false);
const roamDir = ref<-1 | 0 | 1>(0);
let roamTimer: number | undefined;
let roamRaf = 0;
function stopRoamStep() {
  if (roamRaf) { cancelAnimationFrame(roamRaf); roamRaf = 0; }
  isRoamingStep.value = false;
  roamDir.value = 0;
}
async function tryIdleRoam() {
  if (
    !idleRoamOn.value || isRoamingStep.value || docked.value || fullscreenQuiet.value ||
    dragging.value || cursorOnCard.value || menuOpen.value || arcOpen.value || resizeMode.value ||
    showNod.value || speaking.value || thinking.value || workBusy.value || !appWindow
  ) return;
  if (Math.random() > 0.55) return;
  try {
    const dpr = window.devicePixelRatio || 1;
    const screenW = (window.screen.availWidth || window.screen.width || 1280) * dpr;
    const winW = Math.max(1, window.innerWidth * dpr);
    const margin = 48 * dpr;
    const minX = margin;
    const maxX = Math.max(minX, screenW - winW - margin);
    if (maxX - minX < 80 * dpr) return;
    const p = await appWindow.innerPosition();
    const step = (72 + Math.random() * 88) * dpr;
    let dir: -1 | 1 = Math.random() < 0.5 ? -1 : 1;
    if (p.x - step < minX) dir = 1;
    else if (p.x + step > maxX) dir = -1;
    const startX = p.x;
    const endX = Math.max(minX, Math.min(maxX, startX + dir * step));
    if (Math.abs(endX - startX) < 24 * dpr) return;
    isRoamingStep.value = true;
    roamDir.value = dir;
    const durMs = 1350;
    const t0 = performance.now();
    const stepFn = (now: number) => {
      if (!idleRoamOn.value || dragging.value || cursorOnCard.value || fullscreenQuiet.value || menuOpen.value || arcOpen.value) {
        stopRoamStep();
        return;
      }
      const u = Math.min(1, (now - t0) / durMs);
      const ease = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
      const nx = Math.round(startX + (endX - startX) * ease);
      void appWindow?.setPosition(new PhysicalPosition(nx, p.y)).catch(() => {});
      if (u < 1) {
        roamRaf = requestAnimationFrame(stepFn);
      } else {
        stopRoamStep();
      }
    };
    roamRaf = requestAnimationFrame(stepFn);
  } catch {
    stopRoamStep();
  }
}

function closeMenu() { menuOpen.value = false; menuSection.value = ""; cursorAwaySince = 0; }
function onMenuKey(e: KeyboardEvent) {
  if (e.key === "Escape") {
    if (menuOpen.value) closeMenu();
    if (arcOpen.value) closeArcMenu();
    if (resizeMode.value) exitResizeMode();
  }
}
watch([menuOpen, arcOpen, resizeMode], ([m, a, r]) => {
  if (m || a || r) window.addEventListener("keydown", onMenuKey);
  else window.removeEventListener("keydown", onMenuKey);
});
function menuDo(fn?: () => void) { fn && fn(); closeMenu(); }
const SIZE_W: Record<string, number> = { sm: 260, md: 340, lg: 440 };
const CROP_RATIO: Record<string, number> = { full: 580 / 340, half: 0.95, head: 0.55 };
const savedWin: [number, number] | null = (() => { try { return JSON.parse(localStorage.getItem("partita.winsize") || "null"); } catch { return null; } })();
function ratio() { return CROP_RATIO[cropLevel.value] ?? ((winCssH.value / winCssW.value) || CROP_RATIO.full); }
function curPreset(w: number): string { for (const k in SIZE_W) if (Math.abs(SIZE_W[k] - w) < 6) return k; return ""; }
function curCrop(w: number, h: number): string { const rr = h / w; for (const k in CROP_RATIO) if (Math.abs(CROP_RATIO[k] - rr) < 0.06) return k; return ""; }
const petSize = ref(savedWin ? curPreset(savedWin[0]) : "md");
const cropLevel = ref(savedWin ? (curCrop(savedWin[0], savedWin[1]) || "full") : (localStorage.getItem("partita.crop") || "full"));
const lockAspect = ref(localStorage.getItem("partita.lockaspect") !== "0");
const customCrop = ref(localStorage.getItem("partita.customcrop") === "1");
const HEAD_MIN_R = 0.42;
const baseH = ref(savedWin ? savedWin[1] : 580);
const globalWin = ref<[number, number]>(savedWin ?? [SIZE_W.md, Math.round(SIZE_W.md * CROP_RATIO.full)]);
function saveWin(w: number, h: number) { localStorage.setItem("partita.winsize", JSON.stringify([Math.round(w), Math.round(h)])); }
async function keepOnTop() {
  try { await appWindow?.setAlwaysOnTop(true); } catch {  }
}
async function applySize(w: number, h: number) { baseH.value = h; globalWin.value = [Math.round(w), Math.round(h)]; try { if (appWindow) await appWindow.setSize(new LogicalSize(Math.round(w), Math.round(h))); saveWin(w, h); } catch {  } }
async function applyCardWindow(w: number, h: number) { baseH.value = h; try { if (appWindow) await appWindow.setSize(new LogicalSize(Math.round(w), Math.round(h))); } catch {  } }
function applyCardSize() {
  const [w, h] = cardCfg.value ? [cardCfg.value.w, cardCfg.value.h] : globalWin.value;
  if (Math.abs(w - winCssW.value) > 4 || Math.abs(h - baseH.value) > 4) applyCardWindow(w, h);
}
async function setPetSize(key: string) { const w = SIZE_W[key]; if (!w) return; petSize.value = key; await applySize(w, w * ratio()); }
async function setCrop(level: string) { if (!CROP_RATIO[level]) return; cropLevel.value = level; localStorage.setItem("partita.crop", level); await applySize(winCssW.value, winCssW.value * CROP_RATIO[level]); }
let rzActive = false, rzSX = 0, rzSY = 0, rzSW = 0, rzSH = 0;
function rzDown(e: PointerEvent) {
  if (e.button !== 0) return;
  rzActive = true; rzSX = e.screenX; rzSY = e.screenY; rzSW = winCssW.value; rzSH = winCssH.value;
  try { (e.target as HTMLElement).setPointerCapture(e.pointerId); } catch {  }
  e.stopPropagation(); e.preventDefault();
}
function rzMove(e: PointerEvent) {
  if (!rzActive) return;
  const w = Math.max(180, Math.min(680, rzSW + (e.screenX - rzSX)));
  const h = customCrop.value
    ? Math.max(Math.round(w * HEAD_MIN_R), Math.min(1160, rzSH + (e.screenY - rzSY)))
    : Math.round(w * (rzSH / rzSW));
  appWindow?.setSize(new LogicalSize(Math.round(w), h)).catch(() => {});
}
function rzUp(e: PointerEvent) {
  if (!rzActive) return;
  rzActive = false;
  try { (e.target as HTMLElement).releasePointerCapture(e.pointerId); } catch {  }
  petSize.value = curPreset(winCssW.value);
  if (customCrop.value) cropLevel.value = curCrop(winCssW.value, winCssH.value);
  baseH.value = winCssH.value; globalWin.value = [winCssW.value, winCssH.value]; saveWin(winCssW.value, winCssH.value);
}
const hasText = computed(() => !!(reply.value || userSaid.value));
function neededTextH() { return winCssW.value * HEAD_MIN_R + 180; }
watch(hasText, (has) => {
  if (rzActive) return;
  const target = Math.round(has ? Math.max(baseH.value, neededTextH()) : baseH.value);
  if (Math.abs(target - winCssH.value) > 4) appWindow?.setSize(new LogicalSize(Math.round(winCssW.value), target)).catch(() => {});
});

let lastActive = Date.now();
let nextIdleGap = randIdleGap();
let idleTimer: number | undefined;
function randIdleGap() { return 45000 + Math.random() * 30000; }
function markActive() { lastActive = Date.now(); }
function idleTick() {
  if (thinking.value) { markActive(); return; }
  if (Date.now() - lastActive >= nextIdleGap) {
    markActive();
    nextIdleGap = randIdleGap();
    if (Math.random() < 0.35) doIdleAction();
  }
}
function doIdleAction() {
  idleAction.value = Math.random() < 0.5 ? "yawn" : "stretch";
  window.setTimeout(() => (idleAction.value = ""), 1300);
}

const mouthOpen = ref(0);
const mouthForm = ref(0);
const mouthVisemes = ref<MouthVisemes>({ aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 });
const speechCadence = ref(0);
const mouthTracker = new MouthEnvelopeTracker();
let lastMouthFrameAt = performance.now();
const speaking = ref(false);
watch(speaking, (on) => emoLease.voice(on, Date.now()));
const useLive2D = ref(true);
const avatarKind = computed(() => avatarKindOf(avatarUrl.value));
const isSpriteAvatar = computed(() => avatarKind.value === "sprite");
const isIkiAvatar = computed(() => avatarKind.value === "iki");
const isThreeAvatarKind = computed(() => isThreeAvatar(avatarKind.value));
const isPmxAvatar = computed(() => avatarKind.value === "pmx");
const workBusy = ref(false);
const workNow = ref<{ name: string; at: number; more: number } | null>(null);
const workSecs = ref(0);
let workTimer: number | undefined;
watch(workNow, (v) => {
  if (workTimer) { window.clearInterval(workTimer); workTimer = undefined; }
  if (!v) { workSecs.value = 0; return; }
  const tick = () => { workSecs.value = Math.max(0, Math.round((Date.now() - v.at) / 1000)); };
  tick();
  workTimer = window.setInterval(tick, 1000);
});
const workElapsed = computed(() => workSecs.value < 60
  ? `${workSecs.value} 秒`
  : `${Math.floor(workSecs.value / 60)} 分 ${workSecs.value % 60} 秒`);
const pendingAsk = ref(false);
const pendingWhat = ref("");
const pendingDetail = ref("");
const pendingKind = ref("");
const pendingSnoozed = ref(false);
const showNod = computed(() => pendingAsk.value && Boolean(pendingWhat.value) && !pendingSnoozed.value);
function answerPending(ok: boolean, alreadyDone = false): void {
  ws?.send(JSON.stringify({ type: "answer_pending", payload: alreadyDone ? { ok: true, alreadyDone: true } : { ok } }));
  pendingAsk.value = false; pendingWhat.value = ""; pendingKind.value = ""; pendingSnoozed.value = false;
}
function snoozePending(): void {
  pendingSnoozed.value = true;
}
const outcomeNonce = ref(0);
const outcomeOk = ref(true);
const thoughtBubble = ref(false);
const muted = ref(false);
const recording = ref(false);
const unplugGuardInfo = ref<{ from: string; to: string } | null>(null);
const unplugEl = ref<HTMLElement | null>(null);
let unplugGuardTimer: number | undefined;
const showUnplugToast = computed(() => Boolean(unplugGuardInfo.value));
function triggerUnplugGuardToast(info: { from: string; to: string }) {
  stopPlayback();
  muted.value = true;
  unplugGuardInfo.value = info;
  if (unplugGuardTimer) window.clearTimeout(unplugGuardTimer);
  unplugGuardTimer = window.setTimeout(() => { unplugGuardInfo.value = null; }, 12_000);
}
function continueSpeakerAfterUnplug() {
  if (unplugGuardTimer) { window.clearTimeout(unplugGuardTimer); unplugGuardTimer = undefined; }
  unplugGuardInfo.value = null;
  invokeNative("audio_unplug_guard_clear").catch(() => {});
  applyMute(false);
}
function keepMutedAfterUnplug() {
  if (unplugGuardTimer) { window.clearTimeout(unplugGuardTimer); unplugGuardTimer = undefined; }
  unplugGuardInfo.value = null;
  applyMute(true);
}
let audioCtx: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let scheduledSources: AudioBufferSourceNode[] = [];
const audioQueue: ArrayBuffer[] = [];
let playing = false;

function ensureAudio() {
  if (!audioCtx) {
    audioCtx = new AudioContext();
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    analyser.connect(audioCtx.destination);
    if (!mouthLoopOn) { mouthLoopOn = true; requestAnimationFrame(animateMouth); }
  }
  if (audioCtx.state === "suspended") audioCtx.resume();
}
function b64ToBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}
function enqueueAudio(b64: string) {
  if (muted.value || recording.value) return;
  const bytes = new Uint8Array(b64ToBuffer(b64));
  invokeNative("play_audio", { bytes: Array.from(bytes) }).catch((e) => console.error("原生播放失败", e));
}
function stopPlayback() {
  j4Interrupt.value++;
  invokeNative("stop_audio_native").catch(() => {});
  for (const s of scheduledSources) { try { s.stop(); } catch {  } }
  scheduledSources = [];
  playing = false;
  mouthTracker.reset();
  mouthOpen.value = 0;
  mouthForm.value = 0;
  mouthVisemes.value = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  speechCadence.value = 0;
}

function applyMute(on: boolean) {
  muted.value = on;
  if (on) stopPlayback();
}
let mouthLoopOn = false;
let mouthRafId = 0;
let mouthAnalyserBuf: Uint8Array | null = null;
function animateMouth() {
  if (!mouthLoopOn) return;
  const now = performance.now();
  const dtMs = Math.max(1, Math.min(100, now - lastMouthFrameAt));
  lastMouthFrameAt = now;
  let webAudioRms = 0;
  if (analyser) {
    if (!mouthAnalyserBuf || mouthAnalyserBuf.length !== analyser.fftSize) {
      mouthAnalyserBuf = new Uint8Array(analyser.fftSize);
    }
    analyser.getByteTimeDomainData(mouthAnalyserBuf as any);
    let sum = 0;
    for (let i = 0; i < mouthAnalyserBuf.length; i++) { const x = (mouthAnalyserBuf[i] - 128) / 128; sum += x * x; }
    webAudioRms = Math.sqrt(sum / mouthAnalyserBuf.length);
  }
  const sample = mouthTracker.step(dtMs, webAudioRms);
  mouthOpen.value = sample.open;
  mouthForm.value = sample.formOffset;
  mouthVisemes.value = sample.visemes;
  speechCadence.value = sample.cadence;
  const expired = emoLease.expire(Date.now());
  if (expired) releaseEmotionLease(expired.ownsMix);
  if (thoughtBubble.value && emoLease.kind !== "thought") thoughtBubble.value = false;
  mouthRafId = requestAnimationFrame(animateMouth);
}

let micStream: MediaStream | null = null;
let micCtx: AudioContext | null = null;
let micNode: ScriptProcessorNode | null = null;
let micMode: "ptt" | "listen" | "enroll" | null = null;
const listening = ref(false);
// The continuous-listening switch is persistent. Only animate a recent
// burst of input, never the entire time the mic is armed.
const j4Hearing = ref(false);
const j4Interrupt = ref(0);
let j4Release: number | undefined;
function clearJ4Hearing() {
  window.clearTimeout(j4Release);
  j4Hearing.value = false;
}
function pulseJ4Hearing() {
  window.clearTimeout(j4Release);
  j4Hearing.value = true;
  j4Release = window.setTimeout(clearJ4Hearing, 580);
}
function observeJ4Input(samples: Float32Array | Int16Array, scale: number) {
  if (avatarKind.value !== "j4" || !listening.value || thinking.value || speaking.value || mouthOpen.value >= .04) return;
  let power = 0;
  for (let i = 0; i < samples.length; i++) power += samples[i] * samples[i];
  if (power > samples.length * (.022 * scale) ** 2) pulseJ4Hearing();
}
watch(avatarKind, clearJ4Hearing);
onUnmounted(clearJ4Hearing);
const enrolled = ref(false);
const ownerOnly = ref(true);

async function startMic(mode: "ptt" | "listen" | "enroll"): Promise<boolean> {
  if (micMode) return true;
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: mode !== "listen",
        noiseSuppression: mode !== "listen",
        autoGainControl: mode === "ptt",
        channelCount: 1,
      },
    });
  } catch {
    status.value = "拿不到麦克风权限";
    return false;
  }
  micMode = mode;
  micCtx = new AudioContext({ sampleRate: 16000 });
  const src = micCtx.createMediaStreamSource(micStream);
  micNode = micCtx.createScriptProcessor(4096, 1, 1);
  const sink = micCtx.createGain();
  sink.gain.value = 0;
  micNode.onaudioprocess = (ev) => {
    if (!micMode || ws?.readyState !== WebSocket.OPEN) return;
    if (micMode === "listen" && (playing || audioQueue.length > 0) && !(ownerOnly.value && enrolled.value)) return;
    const f32 = ev.inputBuffer.getChannelData(0);
    if (micMode === "listen") observeJ4Input(f32, 1);
    const i16 = new Int16Array(f32.length);
    for (let i = 0; i < f32.length; i++) {
      const s = Math.max(-1, Math.min(1, f32[i]));
      i16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    ws.send(i16.buffer);
  };
  src.connect(micNode);
  micNode.connect(sink);
  sink.connect(micCtx.destination);
  return true;
}
function stopMic() {
  clearJ4Hearing();
  micMode = null;
  try { micNode?.disconnect(); } catch {  }
  try { micCtx?.close(); } catch {  }
  micStream?.getTracks().forEach((t) => t.stop());
  micNode = null; micCtx = null; micStream = null;
}

async function startTalk() {
  if (recording.value || listening.value || ws?.readyState !== WebSocket.OPEN) return;
  markActive();
  ensureAudio();
  stopPlayback();
  if (!(await startMic("ptt"))) return;
  recording.value = true;
  status.value = "听你说…";
  ws.send(JSON.stringify({ type: "speech_start" }));
}
function stopTalk() {
  if (!recording.value) return;
  recording.value = false;
  status.value = "在听你说～";
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "speech_end" }));
  stopMic();
}

let unlistenNativeMic: (() => void) | null = null;
async function toggleListen() {
  if (listening.value) {
    listening.value = false;
    clearJ4Hearing();
    if (micMode === "listen") stopMic();
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "set_listen", payload: { on: false } }));
    invokeNative("stop_native_mic").catch(() => {});
    unlistenNativeMic?.(); unlistenNativeMic = null;
    status.value = "在听你说～";
  } else {
    markActive();
    ensureAudio();
    unlistenNativeMic = (await safeListen<number[]>("native-mic-frame", (e) => {
      if (ws?.readyState !== WebSocket.OPEN) return;
      const pcm = new Int16Array(e.payload);
      observeJ4Input(pcm, 32768);
      ws.send(pcm.buffer);
    })) ?? null;
    try { await invokeNative("start_native_mic"); }
    catch (err) {
      console.error("原生麦启动失败，退回 WebView 采集", err);
      unlistenNativeMic?.(); unlistenNativeMic = null;
      if (!(await startMic("listen"))) return;
    }
    listening.value = true;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "set_listen", payload: { on: true } }));
    const tip = "已开启一直听";
    status.value = tip;
    if (sysClearTimer) window.clearTimeout(sysClearTimer);
    sysClearTimer = window.setTimeout(() => { if (status.value === tip) status.value = ""; }, 2200);
  }
}

function toggleOwnerOnly() {
  ownerOnly.value = !ownerOnly.value;
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "set_owner_only", payload: { on: ownerOnly.value } }));
}

const appWindow = createAppWindow();
const card = ref<HTMLElement | null>(null);
const stageRef = ref<{ hitAt?: (x: number, y: number) => boolean; getDockAnchorY?: () => number | null; capturePortrait?: () => string | null; capturePosePack?: () => Partial<Record<"idle" | "happy" | "cheek" | "peek" | "blink" | "talk", string>>; playAction?: (name: string) => boolean; listParts?: () => Promise<{ id: string; name: string }[]>; applyBehaviorTakeover?: (payload: BehaviorTakeoverCommandPayload) => boolean; applyTakeoverPolicy?: (policy: BehaviorTakeoverPolicy) => void; reloadMotions?: () => void | Promise<void> } | null>(null);
let lastUploadedPortraitUrl = "";
let portraitCaptureTimer: number | undefined;
function scheduleTransparentPortraitUpload(url: string, immediate = false, attempt = 0) {
  if (!url || url.toLowerCase().includes("sprite.json")) return;
  if (portraitCaptureTimer) window.clearTimeout(portraitCaptureTimer);
  const delay = immediate ? 250 : attempt === 0 ? 1500 : 2200;
  portraitCaptureTimer = window.setTimeout(async () => {
    if (url !== avatarUrl.value) return;
    if (!immediate && lastUploadedPortraitUrl === url) return;
    const pack = stageRef.value?.capturePosePack?.();
    const entries: Array<[string, string]> = pack
      ? (Object.entries(pack).filter((x): x is [string, string] => typeof x[1] === "string" && x[1].length > 64))
      : (() => {
          if (docked.value) return [];
          const single = stageRef.value?.capturePortrait?.();
          return single ? [["idle", single]] : [];
        })();
    if (!entries.length) {
      if (attempt < 8) scheduleTransparentPortraitUpload(url, false, attempt + 1);
      return;
    }
    lastUploadedPortraitUrl = url;
    for (const [pose, dataUrl] of entries) {
      try {
        await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/embodiment/avatar-portrait`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url, pose, dataUrl }),
        });
      } catch {
        lastUploadedPortraitUrl = "";
        break;
      }
    }
  }, delay);
}
watch(stageRef, (stage) => {
  if (stage && latestBehaviorTakeoverPolicy.value) stage.applyTakeoverPolicy?.(latestBehaviorTakeoverPolicy.value);
  if (stage && avatarUrl.value) scheduleTransparentPortraitUpload(avatarUrl.value);
}, { immediate: true });
watch(avatarUrl, (u) => {
  lastUploadedPortraitUrl = "";
  if (u) scheduleTransparentPortraitUpload(u);
});
let cursorTimer: number | undefined;
let ignoring: boolean | null = null;
const dragging = ref(false);
let lastWinX: number | null = null, lastWinY = 0, lastMoveAt = 0;
async function setIgnore(next: boolean) {
  if (!appWindow) { ignoring = false; return; }
  if (ignoring === next) return;
  ignoring = next;
  await appWindow.setIgnoreCursorEvents(next);
}

const dockSide = ref<"left" | "right" | null>(null);
const avatarHidden = ref(false);
const perchMode = ref(false);
const documentHidden = ref(typeof document !== "undefined" ? document.hidden : false);
const cursorOnCard = ref(false);
const nodEl = ref<HTMLElement | null>(null);
const airHudEl = ref<HTMLElement | null>(null);
const guideHudEl = ref<HTMLElement | null>(null);
const cursorOnSideOverlay = ref(false);
const cursorInWindow = ref<{ x: number; y: number } | null>(null);
function onBrowserCursor(e: MouseEvent): void {
  cursorInWindow.value = { x: e.clientX, y: e.clientY };
  ownerAway.value = false;
}
const AWAY_IDLE_SEC = 180;
const ownerAway = ref(false);
let lastCursorKey = "";
const lowPower = computed(() => (ownerAway.value || fullscreenQuiet.value) && !speaking.value && !thinking.value);
const gpuPaused = computed(() => avatarHidden.value || documentHidden.value || (gpuDeepSleep.value && fullscreenQuiet.value && !cursorOnCard.value && !speaking.value && !thinking.value));
const dockOffset = ref(0);
const winCssW = ref(window.innerWidth);
const winCssH = ref(window.innerHeight);
const DOCK_SIZE = 64;
const measuredDockAnchorY = ref<number | null>(null);
function sampleDockAnchorY() {
  if (docked.value || dragging.value) return;
  const y = stageRef.value?.getDockAnchorY?.();
  if (typeof y === "number" && Number.isFinite(y) && y > 0) {
    const rounded = Math.round(y);
    if (measuredDockAnchorY.value !== rounded) measuredDockAnchorY.value = rounded;
  }
}
watch([avatarUrl, cropLevel, winCssW, winCssH], () => {
  measuredDockAnchorY.value = null;
});
const docked = computed(() => !!dockSide.value && !cursorOnCard.value);
const dockCardTop = computed(() => computeDockedCardTop({
  winW: winCssW.value,
  winH: winCssH.value,
  dockSize: DOCK_SIZE,
  isSprite: isSpriteAvatar.value,
  cropLevel: cropLevel.value,
  measuredAnchorY: measuredDockAnchorY.value,
}));
const dockClass = computed(() => docked.value ? `docked dock-${dockSide.value}` : "");
const dockRevealReady = ref(true);
let dockRevealTimer: number | undefined;
watch(docked, (isDocked) => {
  if (dockRevealTimer) { window.clearTimeout(dockRevealTimer); dockRevealTimer = undefined; }
  if (isDocked) {
    dockRevealReady.value = false;
  } else {
    dockRevealTimer = window.setTimeout(() => { dockRevealReady.value = true; }, 220);
    if (avatarUrl.value && lastUploadedPortraitUrl !== avatarUrl.value) {
      scheduleTransparentPortraitUpload(avatarUrl.value);
    }
  }
}, { immediate: true });
const isCompactWin = computed(() => winCssH.value < 260 || cropLevel.value === "head");
const bare = computed(() => !cursorOnCard.value && !docked.value);
const busyStatus = computed(() => thinking.value || speaking.value || !!workNow.value || (!!status.value && status.value !== "在听你说～"));
watch(busyStatus, (busy) => {
  if (!busy && deferredPokeStay > 0 && (pokeMsg.value || pokeSticker.value)) {
    const stay = deferredPokeStay;
    const age = Date.now() - deferredPokeAt;
    deferredPokeStay = 0;
    if (pokeTimer) window.clearTimeout(pokeTimer);
    if (age <= 12000) {
      bubbleLockUntil = Date.now() + stay;
      pokeTimer = window.setTimeout(() => { pokeMsg.value = ""; pokeSticker.value = ""; }, stay);
    } else {
      pokeMsg.value = ""; pokeSticker.value = "";
    }
  }
});
const gazeMode = computed(() => {
  if (thinking.value) return "thinking";
  if (speaking.value || mouthOpen.value > 0.05) return "focused";
  if (recording.value) return "watching";
  return "idle";
});
const cardStyle = computed(() => {
  if (!docked.value) {
    return { top: "8px", left: "8px", width: winCssW.value - 16 + "px", height: winCssH.value - 16 + "px" };
  }
  const left = dockSide.value === "left" ? dockOffset.value : winCssW.value - DOCK_SIZE - dockOffset.value;
  return { top: dockCardTop.value + "px", left: left + "px", width: DOCK_SIZE + "px", height: DOCK_SIZE + "px" };
});

let tickInFlight = false;
async function tick() {
  if (tickInFlight) return;
  tickInFlight = true;
  try {
  if (petBootPlaying.value) return;
  if (avatarHidden.value) {
    cursorOnCard.value = false;
    cursorOnSideOverlay.value = false;
    await setIgnore(true);
    return;
  }
  const el = card.value;
  if (!el) return;
  if (!appWindow) {
    cursorOnCard.value = true;
    winCssW.value = window.innerWidth;
    winCssH.value = window.innerHeight;
    dockSide.value = null;
    return;
  }
  try {
    const r = el.getBoundingClientRect();
    if (
      !docked.value
      && !dragging.value
      && Math.abs(r.height - (winCssH.value - 16)) < 4
      && Math.abs(r.width - (winCssW.value - 16)) < 4
    ) {
      sampleDockAnchorY();
    }
    const dpr = window.devicePixelRatio || 1;
    const [win, c] = await Promise.all([appWindow.innerPosition(), cursorPosition()]);
    const left = win.x + r.left * dpr, top = win.y + r.top * dpr;
    const right = win.x + r.right * dpr, bottom = win.y + r.bottom * dpr;
    const inside = c.x >= left && c.x <= right && c.y >= top && c.y <= bottom;
    const hitSideEl = (el: HTMLElement | null): boolean => {
      const r = el?.getBoundingClientRect();
      if (!r || r.width <= 0 || r.height <= 0) return false;
      const pad = 2 * dpr;
      return c.x >= win.x + r.left * dpr - pad
        && c.x <= win.x + r.right * dpr + pad
        && c.y >= win.y + r.top * dpr - pad
        && c.y <= win.y + r.bottom * dpr + pad;
    };
    const inNod = !inside && (
      hitSideEl(nodEl.value)
      || hitSideEl(unplugEl.value)
      || hitSideEl(guideHudEl.value)
      || hitSideEl(airHudEl.value)
      || hitSideEl(airRemoteDockComp.value?.getRootEl?.() ?? null)
      || hitSideEl(richBubbleComp.value?.getRootEl?.() ?? null)
    );
    cursorOnSideOverlay.value = inNod;
    cursorInWindow.value = { x: (c.x - win.x) / dpr, y: (c.y - win.y) / dpr };
    const cursorKey = `${c.x},${c.y}`;
    if (cursorKey !== lastCursorKey) { lastCursorKey = cursorKey; ownerAway.value = false; }
    if (inNod && docked.value) {
      cursorOnCard.value = false;
    } else if (inside && docked.value) {
      cursorOnCard.value = true;
    } else if (cursorOnCard.value) {
      cursorOnCard.value = inside;
    } else if (inside && useLive2D.value) {
      const cssX = (c.x - win.x) / dpr, cssY = (c.y - win.y) / dpr;
      cursorOnCard.value = !!stageRef.value?.hitAt?.(cssX, cssY);
    } else {
      cursorOnCard.value = inside;
    }
    if (menuOpen.value || arcOpen.value || resizeMode.value) {
      const inWindow = c.x >= win.x && c.x <= win.x + window.innerWidth * dpr
                    && c.y >= win.y && c.y <= win.y + window.innerHeight * dpr;
      const busyInMenu = !!menuEl.value && !!document.activeElement && menuEl.value.contains(document.activeElement);
      if (resizeMode.value || rzActive) {
        cursorAwaySince = 0;
        cursorOnCard.value = true;
      } else if (inWindow || busyInMenu) {
        cursorAwaySince = 0;
        cursorOnCard.value = true;
      } else {
        if (!cursorAwaySince) cursorAwaySince = Date.now();
        if (Date.now() - cursorAwaySince > CURSOR_AWAY_MS) {
          if (menuOpen.value) closeMenu();
          if (arcOpen.value) closeArcMenu();
        } else {
          cursorOnCard.value = true;
        }
      }
    }
    await setIgnore(!cursorOnCard.value && !cursorOnSideOverlay.value);

    winCssW.value = window.innerWidth;
    winCssH.value = window.innerHeight;
    const screenW = window.screen.width * dpr;
    const winW = window.innerWidth * dpr;
    const T = 16 * dpr;
    if (win.x <= T) {
      dockSide.value = "left";
      dockOffset.value = Math.min(Math.max(0, -win.x) / dpr, Math.max(0, winCssW.value - DOCK_SIZE - 8));
    } else if (screenW - (win.x + winW) <= T) {
      dockSide.value = "right";
      dockOffset.value = Math.min(Math.max(0, win.x + winW - screenW) / dpr, Math.max(0, winCssW.value - DOCK_SIZE - 8));
    } else {
      dockSide.value = null;
    }

    if (lastWinX !== null && (win.x !== lastWinX || win.y !== lastWinY)) lastMoveAt = Date.now();
    lastWinX = win.x; lastWinY = win.y;
    if (dragging.value && petMoved && Date.now() - lastMoveAt > 400) {
      dragging.value = false;
      petMoved = false;
      if (spriteGravityOn.value && isSpriteAvatar.value && !docked.value && !perchMode.value) {
        void startGravityDrop();
      }
    }
  } catch {  }
  } finally {
    tickInFlight = false;
  }
}

let savePosTimer: number | undefined;
let keepOnTopTimer: number | undefined;
async function restoreWindowPos(overrideCssW?: number, overrideCssH?: number) {
  if (!appWindow) return;
  const saved = localStorage.getItem("partita.pos");
  if (!saved) return;
  let [x, y] = saved.split(",").map(Number);
  if (Number.isFinite(x) && Number.isFinite(y)) {
    const dpr = window.devicePixelRatio || 1;
    const screenW = (window.screen.availWidth || window.screen.width || 1280) * dpr;
    const screenH = (window.screen.availHeight || window.screen.height || 720) * dpr;
    const winW = Math.max(1, (overrideCssW ?? window.innerWidth) * dpr);
    const winH = Math.max(1, (overrideCssH ?? window.innerHeight) * dpr);
    const maxX = Math.max(0, screenW - winW);
    const maxY = Math.max(0, screenH - winH);
    const posGuardKey = "partita.posGuard.20260707";
    const needsOneTimeUndock = !localStorage.getItem(posGuardKey) && (x <= 16 * dpr || maxX - x <= 16 * dpr);
    if (x < -winW || y < -winH || x > screenW || y > screenH || needsOneTimeUndock) {
      x = Math.max(0, maxX - 160 * dpr);
      y = Math.max(0, Math.round(maxY * 0.55));
      localStorage.setItem("partita.pos", `${Math.round(x)},${Math.round(y)}`);
      localStorage.setItem(posGuardKey, "1");
    } else {
      x = Math.max(0, Math.min(x, maxX));
      y = Math.max(0, Math.min(y, maxY));
      localStorage.setItem(posGuardKey, "1");
    }
    try { await appWindow.setPosition(new PhysicalPosition(Math.round(x), Math.round(y))); } catch {  }
  }
}
async function saveWindowPos() {
  if (!appWindow || petBootPlaying.value) return;
  try {
    const p = await appWindow.innerPosition();
    if (p.x < -1000 || p.y < -1000) return;
    localStorage.setItem("partita.pos", `${p.x},${p.y}`);
  } catch {  }
}

let unlistenMute: (() => void) | undefined;
let unlistenAdmin: (() => void) | undefined;
let unlistenOwner: (() => void) | undefined;
const extraUnlistens: Array<() => void> = [];
function trackUnlisten(u: (() => void) | undefined): void { if (u) extraUnlistens.push(u); }
onMounted(async () => {
  connect();
  fetch(`http://127.0.0.1:${BRAIN_PORT}/api/air-gesture/status`)
    .then((r) => r.json())
    .then((j) => {
      if (!j?.prefs) return;
      const on = j.prefs.bootAnimEnabled !== false;
      petBootEnabled.value = on;
      petBootStyle.value = (j.prefs.bootStyle as BootStyle) || "astrolabe";
      petBootGesture.value = Boolean(j.prefs.bootGestureEnabled);
      try {
        localStorage.setItem("partita.boot.enabled", on ? "1" : "0");
        localStorage.setItem("partita.boot.style", petBootStyle.value);
        localStorage.setItem("partita.boot.gesture", petBootGesture.value ? "1" : "0");
      } catch {  }
      if (!on && petBootPlaying.value) void finishPetLauncherBoot();
    })
    .catch(() => {});

  if (petBootPlaying.value) {
    petBootGuardTimer = window.setTimeout(() => { void finishPetLauncherBoot(); }, 3800);
    if (appWindow) {
      petBootRestoreSize = savedWin ? [savedWin[0], savedWin[1]] : [window.innerWidth || 340, window.innerHeight || 580];
      try {
        await appWindow.setAlwaysOnTop(true);
        await appWindow.setPosition(new PhysicalPosition(0, 0));
        await appWindow.setSize(new LogicalSize(window.screen.width || 1920, window.screen.height || 1080));
        await setIgnore(false);
      } catch {  }
    }
  } else {
    if (savedWin && appWindow) { try { await appWindow.setSize(new LogicalSize(savedWin[0], savedWin[1])); } catch {  } }
    await restoreWindowPos();
    await setIgnore(true);
  }
  savePosTimer = window.setInterval(saveWindowPos, 2000);
  keepOnTopTimer = window.setInterval(keepOnTop, 4000);
  cursorTimer = window.setInterval(tick, 40);
  if (!appWindow) window.addEventListener("mousemove", onBrowserCursor);
  scheduleBlink();
  scheduleLook();
  idleTimer = window.setInterval(idleTick, 3000);
  roamTimer = window.setInterval(() => { void tryIdleRoam(); }, 16_000);
  if (!petBootPlaying.value) window.setTimeout(() => showBubble(timeGreeting(), 3500), 1200);
  unlistenMute = await safeListen<boolean>("set-mute", (e) => applyMute(e.payload));
  trackUnlisten(await safeListen<{ from: string; to: string; guardMs?: number }>("audio-output-unplugged", (e) => {
    triggerUnplugGuardToast({ from: e.payload?.from || "耳机", to: e.payload?.to || "扬声器" });
  }));
  unlistenAdmin = await safeListen("open-admin", () => openAdmin());
  unlistenOwner = await safeListen("toggle-owner-only", () => toggleOwnerOnly());
  trackUnlisten(await safeListen<number>("mic-probe-result", (e) => { status.value = `麦克风音量测试：${e.payload.toFixed(3)}`; }));
  trackUnlisten(await safeListen<boolean>("native-playing", (e) => {
    speaking.value = e.payload;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "playing_state", payload: { on: e.payload } }));
  }));
  trackUnlisten(await safeListen<number>("mouth-level", (e) => { mouthTracker.pushRms(e.payload); }));
  trackUnlisten(await safeListen<number[]>("mouth-visemes", (e) => { mouthTracker.pushVisemes(e.payload); }));
  if (!mouthLoopOn) { mouthLoopOn = true; mouthRafId = requestAnimationFrame(animateMouth); }
  let lastRealtimeTypingAt = 0;
  trackUnlisten(await safeListen<number>("typing-pulse", (e) => {
    lastRealtimeTypingAt = Date.now();
    if (!keyReactOn.value) return;
    clearKeyBurst();
    const hits = Math.max(1, Math.min(3, Number(e.payload) || 1));
    typingBeat.value++;
    for (let i = 1; i < hits; i++) {
      const t = window.setTimeout(() => { typingBeat.value++; }, i * 55);
      keyBurstTimers.push(t);
    }
  }));
  trackUnlisten(await safeListen<{ app: string; title: string; idleSec: number; fullscreen?: boolean; keys?: number }>("env-activity", (e) => {
    ownerAway.value = (e.payload.idleSec ?? 0) >= AWAY_IDLE_SEC;
    if (autoQuietFullscreen.value) {
      if (isRealBlockingFullscreen(e.payload)) {
        fsConfirmStreak = Math.min(10, fsConfirmStreak + 1);
        if (fsConfirmStreak >= 3) void setFullscreenQuiet(true);
      } else {
        fsConfirmStreak = 0;
        if (fullscreenQuiet.value) void setFullscreenQuiet(false);
      }
    } else {
      fsConfirmStreak = 0;
    }
    if (keyReactOn.value && (e.payload.keys ?? 0) > 0 && Date.now() - lastRealtimeTypingAt > 3000) {
      triggerTypingBurst(e.payload.keys ?? 0);
    }
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "env_activity", payload: e.payload }));
  }));
  trackUnlisten(await safeListen<{ windows: { app: string; title: string; minimized: boolean }[] }>("env-windows", (e) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "env_windows", payload: e.payload }));
  }));
  trackUnlisten(await safeListen<{ durMs: number; peak: number }>("wechat-sound", (e) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "wechat_sound", payload: e.payload }));
  }));
  trackUnlisten(await safeListen<{ paths?: string[] }>("tauri://drag-drop", (e) => {
    dragOverImage.value = false;
    const p = e.payload?.paths?.[0];
    if (p) takeDroppedPath(p);
  }));
  trackUnlisten(await safeListen("tauri://drag-enter", () => { dragOverImage.value = true; }));
  trackUnlisten(await safeListen("tauri://drag-leave", () => { dragOverImage.value = false; }));
  trackUnlisten(await safeListen<boolean>("privacy-mode", (e) => {
    privacyActive = e.payload === true;
    privacyUiOn.value = privacyActive;
    syncBgAmbientCamera();
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "set_privacy", payload: { on: e.payload === true } }));
  }));
  connectAirGestureHud();
  window.addEventListener("focus", onWindowFocusRestore);
  document.addEventListener("visibilitychange", onDocumentVisibilityChange);
});
let lastExplicitHideAt = 0;
function onWindowFocusRestore() {
  if (lastExplicitHideAt > 0 && Date.now() - lastExplicitHideAt < 1500) return;
  if (avatarHidden.value) {
    avatarHidden.value = false;
    documentHidden.value = false;
  }
}
function onDocumentVisibilityChange() {
  documentHidden.value = document.hidden;
}
onUnmounted(() => {
  window.removeEventListener("focus", onWindowFocusRestore);
  window.removeEventListener("keydown", onMenuKey);
  document.removeEventListener("visibilitychange", onDocumentVisibilityChange);
  mouthLoopOn = false;
  if (mouthRafId) { cancelAnimationFrame(mouthRafId); mouthRafId = 0; }
  if (audioCtx) { void audioCtx.close().catch(() => {}); audioCtx = null; analyser = null; mouthAnalyserBuf = null; }
  if (sysClearTimer) window.clearTimeout(sysClearTimer);
  if (replyFadeTimer) window.clearTimeout(replyFadeTimer);
  if (thinkWatchdog) window.clearTimeout(thinkWatchdog);
  if (workTimer) window.clearInterval(workTimer);
  if (unplugGuardTimer) window.clearTimeout(unplugGuardTimer);
  if (portraitCaptureTimer) window.clearTimeout(portraitCaptureTimer);
  if (manualSpriteTimer) window.clearTimeout(manualSpriteTimer);
  if (petBounceTimer) window.clearTimeout(petBounceTimer);
  if (fsDeepSleepTimer) window.clearTimeout(fsDeepSleepTimer);
  while (extraUnlistens.length) {
    try { extraUnlistens.pop()?.(); } catch {  }
  }
  disposeAirAndGuide();
  clearRichBubble();
  if (cursorTimer) window.clearInterval(cursorTimer);
  window.removeEventListener("mousemove", onBrowserCursor);
  if (reconnectTimer) window.clearTimeout(reconnectTimer);
  if (ws) { ws.onclose = null; try { ws.close(); } catch {  } ws = null; }
  void setLoopbackCapture(false);
  stopBgAmbientCamera(false);
  if (petBootGuardTimer) window.clearTimeout(petBootGuardTimer);
  clearPendingSingleTap();
  if (holdTimer) window.clearTimeout(holdTimer);
  if (pokeTimer) window.clearTimeout(pokeTimer);
  if (rubbingHeadTimer) window.clearTimeout(rubbingHeadTimer);
  if (dockRevealTimer) window.clearTimeout(dockRevealTimer);
  if (blinkTimer) window.clearTimeout(blinkTimer);
  if (lookTimer) window.clearTimeout(lookTimer);
  if (idleTimer) window.clearInterval(idleTimer);
  if (roamTimer) window.clearInterval(roamTimer);
  stopRoamStep();
  stopGravityDrop();
  stopPerchTracking();
  clearKeyBurst();
  if (savePosTimer) window.clearInterval(savePosTimer);
  if (keepOnTopTimer) window.clearInterval(keepOnTopTimer);
  if (unlistenMute) unlistenMute();
  if (unlistenAdmin) unlistenAdmin();
  if (unlistenOwner) unlistenOwner();
  stopTalk();
  stopMic();
});
</script>

<template>

  <main class="frame" :class="{ dropping: dragOverImage, 'avatar-hidden': avatarHidden }"
        @dragover="onDragOverImage" @dragleave="dragOverImage = false" @drop="onDropImage">

    <div class="card-bg" :class="[dockClass, { bare, resizing: resizeMode && !docked }]" :style="cardStyle">
      <template v-if="resizeMode && !docked">
        <span class="rz-corner tl"></span>
        <span class="rz-corner tr"></span>
        <span class="rz-corner bl"></span>
        <span class="rz-corner br"></span>
      </template>
    </div>

    <!-- ② 🎭 角色舞台：开机演出 / 主动隐藏形象 / 全屏游戏遮挡静默期间彻底卸载渲染循环，保护显卡 0% 占用 -->
    <template v-if="!petBootPlaying && !gpuPaused">

    <J4Stage v-if="useLive2D && avatarKind === 'j4'" ref="stageRef" :target="card" :bust="docked"
      :full-h="cardCfg ? cardCfg.h : winCssW * CROP_RATIO.full" :crop-h="baseH" :frame-cfg="frameCfg"
      :recording="recording" :listening="j4Hearing" :thinking="thinking" :speaking="speaking"
      :mouth="mouthOpen" :mouth-form="mouthForm" :speech-cadence="speechCadence" :muted="muted"
      :interruption="j4Interrupt" :working="workBusy" :emotion="emotion" :poke-nonce="pokeNonce"
      :idle-act="idleActNonce" :typing-beat="typingBeat" :perching="perchMode" :low-power="lowPower" />

    <MmdStage v-else-if="useLive2D && isPmxAvatar" ref="stageRef" :model-url="avatarUrl" :target="card" :bust="docked"
      :full-h="cardCfg ? cardCfg.h : winCssW * CROP_RATIO.full" :crop-h="baseH"
      :mouth="mouthOpen" :mouth-visemes="mouthVisemes" :emotion="emotion" :intensity="emotionIntensity" :energy="energyValue" :mood="moodValue" :poke-nonce="pokeNonce" :poke-region="pokeRegion" :tuning="threeCfg"
      :cursor="cursorInWindow" :owner-focus="ownerFocus" :low-power="lowPower" :avatar-map="effectiveAvatarMap"
      @body-warning="reportBodyWarning"
      @capabilities="reportAvatarCapabilities" @takeover-result="reportBehaviorTakeoverResult" />
    <ThreeStage v-else-if="useLive2D && isThreeAvatarKind" ref="stageRef" :model-url="avatarUrl" :target="card" :bust="docked"
      :full-h="cardCfg ? cardCfg.h : winCssW * CROP_RATIO.full" :crop-h="baseH"
      :mouth="mouthOpen" :mouth-visemes="mouthVisemes" :emotion="emotion" :mix="emoMix" :intensity="emotionIntensity" :energy="energyValue" :mood="moodValue" :familiarity="familiarityValue" :poke-nonce="pokeNonce" :poke-region="pokeRegion" :tuning="threeCfg"
      :cursor="cursorInWindow" :owner-focus="ownerFocus" :low-power="lowPower"
      @body-warning="reportBodyWarning"
      @capabilities="reportAvatarCapabilities" @action-lifecycle="reportAvatarActionLifecycle" @takeover-result="handleThreeTakeoverResult" />
    <Live2DStage v-else-if="useLive2D && avatarKind === 'live2d'" ref="stageRef" class="stage" :model-url="avatarUrl" :mouth="mouthOpen" :mouth-form="mouthForm" :target="card" :bust="docked" :emotion="emotion" :gaze-mode="gazeMode" :intensity="emotionIntensity" :mix="emoMix" :poke-nonce="pokeNonce" :poke-region="pokeRegion" :perching="perchMode" :mood="moodValue" :energy="energyValue" :familiarity="familiarityValue" :idle-act="idleActNonce" :stretch="!lockAspect" :crop-h="baseH" :full-h="cardCfg ? cardCfg.h : winCssW * CROP_RATIO.full" :avatar-map="effectiveAvatarMap" :sway-cfg="swayCfg" :frame-cfg="frameCfg" :posture-cfg="postureCfg" :hide-parts="hideParts" :exclude-motions="excludeMotions" @takeover-result="reportBehaviorTakeoverResult" />

    <IkiStage v-else-if="useLive2D && isIkiAvatar" ref="stageRef" class="stage" :model-url="avatarUrl" :mouth="mouthOpen" :mouth-form="mouthForm" :target="card" :bust="docked" :emotion="emotion" :gaze-mode="gazeMode" :intensity="emotionIntensity" :mix="emoMix" :poke-nonce="pokeNonce" :poke-region="pokeRegion" :perching="perchMode" :mood="moodValue" :energy="energyValue" :familiarity="familiarityValue" :idle-act="idleActNonce" :stretch="!lockAspect" :crop-h="baseH" :full-h="cardCfg ? cardCfg.h : winCssW * CROP_RATIO.full" :cursor="cursorInWindow" :low-power="lowPower" :frame-cfg="frameCfg" :sway-cfg="swayCfg" @capabilities="reportAvatarCapabilities" @takeover-result="reportBehaviorTakeoverResult" />

    <SpriteStage v-else-if="useLive2D && isSpriteAvatar" ref="stageRef" :model-url="avatarUrl" :target="card" :bust="docked"
      :emotion="emotion" :mix="emoMix" :thinking="thinking" :speaking="mouthOpen > 0.05" :mouth="mouthOpen" :speech-cadence="speechCadence" :listening="listening" :working="workBusy" :waiting="pendingAsk"
      :dragging="dragging" :falling="gravityFalling" :energy="energyValue" :poke-nonce="pokeNonce" :poke-region="pokeRegion" :rubbing="rubbingHead" :perching="perchMode" :cursor="cursorInWindow"
      :typing-beat="typingBeat" :walking="isRoamingStep" :walk-dir="roamDir" :auto-flip="spriteAutoFlip" :fx-on="particlesOn"
      :manual-state="manualSpriteState"
      :takeover="spriteTakeover" :frame-cfg="frameCfg"
      :outcome-nonce="outcomeNonce" :outcome-ok="outcomeOk" :thought-bubble="thoughtBubble"
      @capabilities="reportAvatarCapabilities" @takeover-result="reportBehaviorTakeoverResult" />
    </template>

    <!-- ③ 启动器全屏开机演出：全屏铺满播完后再收缩窗口请出桌宠 -->
    <CinematicBootOverlay
      v-if="petBootPlaying"
      variant="launcher"
      :style-preset="petBootStyle"
      :gesture-enabled="petBootGesture"
      subtitle="正在启动"
      @done="finishPetLauncherBoot"
    />
    <div v-show="!petBootPlaying" class="card card-ui" :class="[dockClass, { bare, 'has-overlay': docked || !!richBubble || showNod || !!pokeMsg || !!pokeSticker, 'pet-bounce': petBounce, 'in-resize': resizeMode && !docked, 'quiet-fs': fullscreenQuiet && !cursorOnCard }]" :style="cardStyle" ref="card">
      <!-- 🫳 摸头/拖拽交互层；单击等待双击窗口后按部位互动，双击在阈值内干净唤出顶部弧形菜单（防撞车），头顶轻划顺毛揉头，拖动移窗 -->
      <div v-if="useLive2D" class="pet-hit" @pointerdown="petDown" @pointermove="petMove"
           @pointerup="petUp" @pointercancel="petUp" @pointerleave="headRubDetector.reset()" @contextmenu="openMenu"
           @auxclick.prevent></div>

      <!-- 📐 右键「调整大小」顶部实时尺寸条与完成按钮 -->
      <div v-if="resizeMode && !docked" class="rz-bar">
        <span class="rz-dim">{{ winCssW }} × {{ winCssH }}</span>
        <button class="rz-done" @click.stop="exitResizeMode">完成 (Esc)</button>
      </div>

      <!-- 🖐️ 隔空遥控侧面状态胶囊（自由态贴在右侧边，贴边侧边栏时自动探出到屏幕内侧，清晰展示开启/关闭/手势反馈） -->
      <div v-if="airGestureHudOn && !resizeMode" ref="airHudEl" class="air-hud-pill" :class="[airGesturePose, { flashing: !!airGestureFlash, closed: !airGestureRunning }]" @click.stop>
        <span class="air-hud-dot"></span>
        <span class="air-hud-txt">{{ airGesturePoseLabel }}</span>
        <button class="air-hud-stop" title="快捷轮盘" @click.stop="toggleAirDock('radial')">轮盘</button>
        <button class="air-hud-stop" title="悬浮小键盘" @click.stop="toggleAirDock('keypad')">键盘</button>
        <button v-if="airGestureRunning" class="air-hud-stop" @click.stop="stopAirGestureFromPet">停</button>
      </div>

      <!-- 🎡⌨️ S3-5 桌面悬浮 8 槽轮盘 + 磁吸小键盘 + 一键听写 -->
      <AirRemoteDock
        ref="airRemoteDockComp"
        :open-mode="airDockMode"
        :dictating="airDictating"
        :slots="airRadialSlots"
        @close="airDockMode = 'none'"
        @switch-mode="(m) => (airDockMode = m)"
        @toggle-dictate="toggleAirDictation"
        @feedback="(t) => showBubble(t, 2000, true)"
      />

      <!-- 🎯 桌面标注 / 人机接管快捷胶囊（贴边时自动探到头像外侧绝不遮挡，且已纳入穿透命中区可随时点击） -->
      <div
        v-if="desktopGuideActive && desktopGuideUi && !resizeMode"
        ref="guideHudEl"
        class="guide-hud-pill"
        :class="[desktopGuideUi.state, { shifted: airGestureHudOn }]"
        @click.stop
      >
        <span class="guide-hud-dot"></span>
        <span class="guide-hud-txt">
          {{
            desktopGuideResuming
              ? "正在看新界面…"
              : desktopGuideUi.pendingConfirm
                ? `${desktopGuideUi.pendingConfirm.tier === "floor" ? "高风险确认" : "确认点击"}·${desktopGuideUi.pendingConfirm.label}`
                : desktopGuideUi.state === "paused_by_user"
                  ? "操作中·停顿后继续"
                  : desktopGuideUi.state === "dormant"
                    ? "标注已休眠"
                    : `${desktopGuideUi.mode === "assist" ? "伴随" : "引导"}·第${desktopGuideUi.stepIndex}步`
          }}
        </span>
        <template v-if="desktopGuideUi.pendingConfirm">
          <button class="guide-hud-resume" @click.stop="confirmDesktopGuideFromPet(true)">点</button>
          <button class="air-hud-stop" @click.stop="confirmDesktopGuideFromPet(false)">否</button>
        </template>
        <template v-else>
          <button v-if="desktopGuideUi.canResume" class="guide-hud-resume" :disabled="desktopGuideResuming" @click.stop="resumeDesktopGuideFromPet">
            {{ desktopGuideResuming ? "…" : "继续" }}
          </button>
          <button
            v-else-if="desktopGuideUi.state === 'guiding' && desktopGuideUi.annotation && !desktopGuideUi.sensitiveReason"
            class="guide-hud-resume"
            @click.stop="executeDesktopGuideStepFromPet"
          >
            代点
          </button>
          <button class="air-hud-stop" @click.stop="stopDesktopGuideFromPet">停</button>
        </template>
      </div>

      <!-- ✨ 单击唤出的顶部弧形快捷菜单（折扇弹性展开，参考大肥鱼交互手感） -->
      <div v-if="arcOpen && !docked && !resizeMode" class="arc-menu" @click.stop>
        <button class="arc-orb" :class="{ active: arcActionsOpen }" style="--i:0; --ax:-82px; --ay:18px" @click="arcInteract" :title="isSpriteAvatar ? '手动点播动作 / 表情' : '互动 / 换个动作'">
          <span class="arc-ic"><UiIcon name="sparkles" :size="15" /></span>
          <span class="arc-lb">{{ isSpriteAvatar ? '动作' : '互动' }}</span>
        </button>
        <button class="arc-orb" :class="{ active: arcHomeOpen }" style="--i:1; --ax:-29px; --ay:0px" @click="arcActionsOpen = false; toggleArcHome()" title="快捷智能家居">
          <span class="arc-ic"><UiIcon name="home" :size="15" /></span>
          <span class="arc-lb">家居</span>
        </button>
        <button class="arc-orb" :class="{ active: privacyUiOn }" style="--i:2; --ax:29px; --ay:0px" @click="togglePrivacyQuick(true)" title="一键开关隐私模式">
          <span class="arc-ic"><UiIcon :name="privacyUiOn ? 'lock' : 'eye'" :size="15" /></span>
          <span class="arc-lb">隐私</span>
        </button>
        <button class="arc-orb" style="--i:3; --ax:82px; --ay:18px" @click="closeArcMenu(); openAdmin()" title="打开控制台">
          <span class="arc-ic"><UiIcon name="grid" :size="15" /></span>
          <span class="arc-lb">控制台</span>
        </button>
      </div>

      <!-- 🎭 2D 全槽位快捷动作/表情遥控盘（支持临时播 8s 或常驻保持） -->
      <div v-if="arcOpen && arcActionsOpen && isSpriteAvatar && !docked" class="arc-actions-pop" @click.stop>
        <div class="arc-act-top">
          <div class="arc-act-tabs">
            <button :class="{ on: arcActionsTab === 'daily' }" @click="arcActionsTab = 'daily'">动作</button>
            <button :class="{ on: arcActionsTab === 'interact' }" @click="arcActionsTab = 'interact'">互动</button>
            <button :class="{ on: arcActionsTab === 'emotion' }" @click="arcActionsTab = 'emotion'">情绪</button>
            <button :class="{ on: arcActionsTab === 'work' }" @click="arcActionsTab = 'work'">状态</button>
          </div>
          <div class="arc-act-ctrl">
            <button class="arc-act-mini" :class="{ on: manualSpriteHold }" @click="manualSpriteHold = !manualSpriteHold" title="点亮后一直保持选中动作，不自动退回">常驻</button>
            <button class="arc-act-mini" @click="triggerRandomPetSpriteSlot" title="随机演一个动作">随机</button>
            <button v-if="manualSpriteState" class="arc-act-mini" @click="clearManualSpriteState" title="恢复自动状态">还原</button>
          </div>
        </div>
        <div class="arc-act-grid">
          <button
            v-for="s in filteredPetSpriteSlots"
            :key="s.key"
            class="arc-act-chip"
            :class="{ on: manualSpriteState === s.key }"
            @click="triggerManualSpriteState(s.key, { durationMs: 8000, hold: manualSpriteHold })"
          >{{ s.label }}</button>
        </div>
      </div>

      <!-- 📌 常驻锁定动作时的极薄释放提示条 -->
      <button v-if="manualSpriteState && manualSpriteHold && !arcOpen && !docked && !resizeMode" class="manual-hold-chip" @click.stop="clearManualSpriteState" title="点击退出常驻动作，恢复自动状态">
        <span>保持：{{ manualSpriteLabel }}</span><span class="x">×</span>
      </button>

      <!-- 💡 弧形菜单「家居」展开的极薄快捷开关胶囊 -->
      <div v-if="arcOpen && arcHomeOpen && !docked" class="arc-home-pop" @click.stop>
        <span v-if="arcHomeBusy && !arcHomeDevices.length" class="arc-home-hint">读取设备中…</span>
        <span v-else-if="!arcHomeDevices.length" class="arc-home-hint">暂未接管智能设备</span>
        <div v-for="d in arcHomeDevices" :key="d.deviceKey" class="arc-home-row">
          <span class="arc-home-name">{{ d.alias }}</span>
          <button
            v-if="d.domains.includes('light') || d.domains.includes('switch')"
            class="arc-home-btn"
            :class="{ on: d.online && d.powerState === 'on' }"
            :disabled="arcHomeBusy || !d.online"
            @click="arcHomeAct(d.deviceKey, d.powerState === 'on' ? 'turn_off' : 'turn_on')"
          >
            {{ !d.online ? "离线" : (d.powerState === "on" ? "已开" : "已关") }}
          </button>
        </div>
      </div>

      <!-- 🫧 S3-2 桌面多模态富容器气泡：支持待办勾选 / 实时天气卡 / 图片缩略图 / 快捷确认 -->
      <RichBubble
        v-if="richBubble && !busyStatus && !arcOpen && !resizeMode && !showNod"
        ref="richBubbleComp"
        :card="richBubble"
        :anchor-style="docked ? dockOverlayStyle : bubbleAnchorStyle"
        @toggle-todo="onRichBubbleToggleTodo"
        @action="onRichBubbleAction"
        @dismiss="clearRichBubble"
        @hover-change="onRichBubbleHover"
      />
      <!-- 气泡：摸头/念头(poke) + 回复(reply)，锚定角色头顶。状态条/弧形菜单/缩放态/确认卡占着时让位 -->
      <div v-if="!richBubble && (pokeMsg || pokeSticker) && !busyStatus && !arcOpen && !resizeMode && !showNod" class="poke" :class="{ 'poke-no-arrow': docked && (dockPokeLayout?.placement !== 'side' || dockPokeLayout?.shiftedUp) }" :style="dockPokeStyle">{{ pokeMsg }}<img v-if="pokeSticker" :src="pokeSticker" class="poke-sticker" alt="" /></div>
      <div class="reply" :class="{ 'dock-up': !bare && !docked }" ref="replyBox" v-show="(userSaid || reply || replySticker) && !showNod">
        <p v-if="userSaid" class="said">{{ saidWho }}：{{ userSaid }}</p>
        <p v-if="reply" class="reply-text">{{ reply }}</p>
        <img v-if="replySticker" :src="replySticker" class="reply-sticker" alt="" />
      </div>

      <!-- 🙋 等你应一声：系统绘制的确定性确认卡，不与底盘/回复气泡叠压 -->
      <div v-if="showNod" ref="nodEl" class="nod" :style="docked ? dockOverlayStyle : undefined" @pointerdown.stop>
        <div class="nod-head">
          <span class="nod-tag"><UiIcon name="sparkles" :size="12" /> 要你应一声</span>
          <button class="nod-snooze" type="button" title="先收起不挡打字（既不开办也不关闭，留到控制台再点）" @click.stop="snoozePending">先放着 <UiIcon name="x" :size="11" /></button>
        </div>
        <p class="nod-what">{{ pendingWhat }}</p>
        <p v-if="pendingDetail" class="nod-detail">{{ pendingDetail }}</p>
        <div class="nod-btns" :class="{ three: pendingKind === 'workOffer' }">
          <button class="nod-yes" type="button" @click.stop="answerPending(true)">好，去吧</button>
          <button
            v-if="pendingKind === 'workOffer'"
            class="nod-done"
            type="button"
            title="记成提得对但已自己做完，不消耗额度也不记婉拒"
            @click.stop="answerPending(true, true)"
          >我已做完</button>
          <button class="nod-no" type="button" @click.stop="answerPending(false)">先不用</button>
        </div>
        <p class="nod-hint">直接说一句「好」或「不用」也一样</p>
      </div>

      <!-- 🎧 S2-6 拔耳机防外放保护确认条 -->
      <div v-if="showUnplugToast && !showNod" ref="unplugEl" class="unplug-guard" :style="docked ? dockOverlayStyle : undefined" @pointerdown.stop>
        <div class="unplug-guard-text">检测到耳机已断开，已自动静音</div>
        <div class="unplug-guard-btns">
          <button class="unplug-guard-ok" type="button" @click.stop="continueSpeakerAfterUnplug">继续外放</button>
          <button class="unplug-guard-mute" type="button" @click.stop="keepMutedAfterUnplug">保持静音</button>
        </div>
      </div>

      <!-- 状态小条：思考中/说话中(整段出声)/其它有意义状态；贴边态自动弹出到屏幕内侧，绝不盖脸 -->
      <div v-if="busyStatus && !showNod" class="status-chip">
        <span class="status-dot" :class="{ work: !!workNow, speak: speaking }"></span>
        <span v-if="thinking" class="dots">思考中</span>
        <span v-else-if="speaking">说话中…</span>
        <span v-else-if="workNow" class="dots">干活中 · {{ workElapsed }}</span>
        <span v-else>{{ status }}</span>
      </div>
      <!-- 贴边小头像在「一直听」时显示一枚极轻的绿光呼吸小点，不弹文字横幅挡脸 -->
      <span v-if="docked && listening" class="dock-listen-dot" aria-hidden="true"></span>

      <!-- 非 Live2D 占位脸(兼容旧皮，平时隐藏) -->
      <div v-if="!useLive2D" class="face" :class="[emotion, idleAction, { squish, thinking, dragging }]" @click="poke()">
        <div class="eyes" :class="{ blink }" :style="{ transform: `translateX(${lookOffset}px)` }"><span class="eye"></span><span class="eye"></span></div>
        <div class="mouth" :style="{ transform: `scaleY(${0.15 + mouthOpen * 1.4})` }"></div>
      </div>

      <!-- 矢量亲密微粒（星光 / 暖心，可开关） -->
      <div v-if="particles.length" class="particles">
        <span v-for="p in particles" :key="p.id" class="particle" :style="{ '--dx': p.dx + 'px', '--rot': p.rot + 'deg', '--sc': String(p.scale), color: p.color }">
          <svg v-if="p.kind === 'heart'" viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
            <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
          </svg>
          <svg v-else-if="p.kind === 'star'" viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
            <path d="M12 2l2.6 6.8L21.5 11l-6.9 2.2L12 20l-2.6-6.8L2.5 11l6.9-2.2L12 2z" />
          </svg>
          <svg v-else viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true">
            <circle cx="12" cy="12" r="5" />
          </svg>
        </span>
      </div>

      <!-- hover 底盘：资料行(可选) + 药丸(一直听 / 输入 / 说话-发送)。移开、贴边、过渡中或弹确认卡时隐藏 -->
      <div class="dock" :class="{ hide: bare || docked || showNod || !dockRevealReady, compact: isCompactWin }">
        <div v-if="showCaption" class="caption">
          <span v-if="!editingName" class="cap-name">{{ petName }}</span>
          <input v-else ref="nameInput" class="nameedit" v-model="nameDraft" maxlength="12"
                 @keyup.enter="finishName" @blur="finishName" @keyup.esc="editingName = false" />
          <span class="midp"></span><span class="cap-days">相识第 {{ metDays }} 天</span>
          <template v-if="petLifeCaption">
            <span class="midp midp-life"></span><span class="cap-life" :title="petLifeSpot ? `${petLifeSpot} · ${petLifeCaption}` : petLifeCaption">{{ petLifeCaption }}</span>
          </template>
        </div>
        <!-- 🖼 递过来的图/文件预览 -->
        <div v-if="pendingImage || pendingFile" class="imgchip">
          <img v-if="pendingImage" :src="pendingImage.dataUrl" alt="" />
          <span v-else class="imgchip-ic"><UiIcon name="paperclip" :size="14" /></span>
          <span class="imgchip-t" :title="pendingFile?.path || ''">{{ attachedName || '这张图' }}</span>
          <button class="imgchip-x" type="button" title="不给它看了" @click="clearAttachment"><UiIcon name="x" :size="13" /></button>
        </div>
        <div class="pill">
          <button class="ic" type="button" :class="{ on: listening }" @click="toggleListen" title="一直听（点开/关）"><UiIcon name="headphones" :size="17" /></button>
          <input class="field" :class="{ 'has-text': input.trim() }" v-model="input" @input="onPetInputActivity" @focus="markActive" @paste="onPaste" @keyup.enter="sendMessage" :placeholder="(pendingImage || pendingFile) ? '想问这个什么？（也可以直接发）' : '说点什么…'" />
          <button v-if="input.trim() || pendingImage || pendingFile" class="ic act" type="button" @click="sendMessage" title="发送"><UiIcon name="send" :size="16" /></button>
          <button v-else class="ic" type="button" :class="{ rec: recording }" @pointerdown="startTalk" @pointerup="stopTalk"
                  @pointerleave="stopTalk" @pointercancel="stopTalk" title="按住说话"><UiIcon name="mic" :size="17" /></button>
        </div>
      </div>

      <!-- 拖拽缩放手柄：仅右键进入「调整大小」模式时显示（平时彻底隐藏，保持零程序感） -->
      <div v-if="useLive2D" class="rz-handle" :class="{ hide: !resizeMode || docked }"
           @pointerdown="rzDown" @pointermove="rzMove" @pointerup="rzUp" @pointercancel="rzUp"
           :title="lockAspect ? '拖动缩放（已锁定比例）' : '拖动缩放（自由）'">
        <svg viewBox="0 0 24 24" class="gl"><path d="M20 10L10 20M20 15l-5 5"/></svg>
      </div>

      <!-- 右键菜单 + 遮罩：精简精工暗金悬浮面板（双向同步托盘隐私/静音、内置形象与音色抽屉、无冗余调试项） -->
      <div v-if="menuOpen" class="menu-mask" @click="closeMenu" @contextmenu.prevent="closeMenu"></div>
      <div v-if="menuOpen" ref="menuEl" class="menu pm-sheet" :style="{ left: menuX + 'px', top: menuY + 'px', maxHeight: menuMaxH + 'px' }" @click.stop>
        <!-- 顶部身份栏 + 一键调整大小 -->
        <div class="pm-head">
          <div class="pm-id">
            <span class="pm-dot" :class="{ priv: privacyUiOn, off: !brainOnline }"></span>
            <div class="pm-id-txt">
              <div class="pm-name-row">
                <span class="pm-name">{{ petName }}</span>
                <button class="pm-icon-btn" type="button" title="改名字" @click="menuDo(startEditName)">
                  <UiIcon name="edit" :size="11" />
                </button>
              </div>
              <span class="pm-meta">{{ privacyUiOn ? '隐私保护中' : (brainOnline ? `相识第 ${metDays} 天` : '重连中…') }}</span>
            </div>
          </div>
          <button class="pm-resize-pill" type="button" :title="`当前 ${winCssW}×${winCssH}，点击拖拽缩放`" @click="enterResizeMode">
            <UiIcon name="scan" :size="12" />
            <span>调大小</span>
          </button>
        </div>

        <!-- 三枚高频状态磁贴（点击即切，与任务栏托盘双向同步） -->
        <div class="pm-tiles">
          <button type="button" class="pm-tile" :class="{ on: privacyUiOn, warn: privacyUiOn }" @click="togglePrivacyQuick(false)">
            <span class="pm-tile-ic"><UiIcon :name="privacyUiOn ? 'lock' : 'eye'" :size="15" /></span>
            <span class="pm-tile-lb">隐私</span>
            <span class="pm-tile-led"></span>
          </button>
          <button type="button" class="pm-tile" :class="{ on: muted, warn: muted }" @click="toggleMuteQuick">
            <span class="pm-tile-ic"><UiIcon :name="muted ? 'volume-x' : 'volume'" :size="15" /></span>
            <span class="pm-tile-lb">静音</span>
            <span class="pm-tile-led"></span>
          </button>
          <button type="button" class="pm-tile" :class="{ on: bubblesMuted }" @click="toggleBubblesMuted()">
            <span class="pm-tile-ic"><UiIcon :name="bubblesMuted ? 'bell-off' : 'bell'" :size="15" /></span>
            <span class="pm-tile-lb">静默气泡</span>
            <span class="pm-tile-led"></span>
          </button>
        </div>

        <div class="pm-sep"></div>

        <!-- 核心外观与互动 -->
        <div class="pm-group">
          <button type="button" class="pm-row" :class="{ active: menuSection === 'avatar' }" @click="toggleMenuSection('avatar')">
            <span class="pm-ic"><UiIcon name="user" :size="14" /></span>
            <span class="pm-lb">形象</span>
            <span class="pm-val">{{ currentAvatarLabel }}</span>
            <span class="pm-chev" :class="{ rot: menuSection === 'avatar' }"><UiIcon name="chevron-right" :size="13" /></span>
          </button>
          <div v-if="menuSection === 'avatar'" class="pm-drawer">
            <button
              v-for="a in avatarOptions"
              :key="a.url"
              type="button"
              class="pm-opt"
              :class="{ on: avatarUrl === a.url }"
              @click="selectAvatarFromMenu(a.url)"
            >
              <span class="pm-opt-lb">{{ a.label.replace(/^📁\s*/, '') }}</span>
              <span v-if="avatarUrl === a.url" class="pm-opt-chk"><UiIcon name="check" :size="12" /></span>
            </button>
          </div>

          <button v-if="isSpriteAvatar && petSpriteSlotItems.length > 1" type="button" class="pm-row" @click="openPetSpriteActionPicker">
            <span class="pm-ic"><UiIcon name="sparkles" :size="14" /></span>
            <span class="pm-lb">动作与表情</span>
            <span class="pm-badge">{{ petSpriteSlotItems.length }} 槽</span>
          </button>

          <button v-if="manualSpriteState" type="button" class="pm-row accent" @click="menuDo(clearManualSpriteState)">
            <span class="pm-ic"><UiIcon name="rotate-ccw" :size="14" /></span>
            <span class="pm-lb">恢复自动动作</span>
            <span class="pm-val">{{ manualSpriteLabel }}</span>
          </button>

          <button type="button" class="pm-row" :class="{ active: menuSection === 'voice' }" @click="toggleMenuSection('voice')">
            <span class="pm-ic"><UiIcon name="music" :size="14" /></span>
            <span class="pm-lb">音色</span>
            <span class="pm-val">{{ currentVoiceLabel }}</span>
            <span class="pm-chev" :class="{ rot: menuSection === 'voice' }"><UiIcon name="chevron-right" :size="13" /></span>
          </button>
          <div v-if="menuSection === 'voice'" class="pm-drawer">
            <button
              v-for="v in VOICES"
              :key="v.id"
              type="button"
              class="pm-opt"
              :class="{ on: voice === v.id }"
              @click="selectVoiceFromMenu(v.id)"
            >
              <span class="pm-opt-lb">{{ v.label }}</span>
              <span v-if="voice === v.id" class="pm-opt-chk"><UiIcon name="check" :size="12" /></span>
            </button>
          </div>

          <button type="button" class="pm-row" :class="{ active: menuSection === 'more' }" @click="toggleMenuSection('more')">
            <span class="pm-ic"><UiIcon name="sliders" :size="14" /></span>
            <span class="pm-lb">外观与行为</span>
            <span class="pm-chev" :class="{ rot: menuSection === 'more' }"><UiIcon name="chevron-right" :size="13" /></span>
          </button>
          <div v-if="menuSection === 'more'" class="pm-drawer pm-more">
            <div class="pm-ctrl">
              <span class="pm-ctrl-lb">窗口大小</span>
              <div class="pm-seg">
                <button type="button" :class="{ on: petSize === 'sm' }" @click="setPetSize('sm')">小</button>
                <button type="button" :class="{ on: petSize === 'md' }" @click="setPetSize('md')">中</button>
                <button type="button" :class="{ on: petSize === 'lg' }" @click="setPetSize('lg')">大</button>
              </div>
            </div>
            <div class="pm-ctrl">
              <span class="pm-ctrl-lb">展示比例</span>
              <div class="pm-seg">
                <button type="button" :class="{ on: cropLevel === 'full' }" @click="setCrop('full')">全身</button>
                <button type="button" :class="{ on: cropLevel === 'half' }" @click="setCrop('half')">半身</button>
                <button type="button" :class="{ on: cropLevel === 'head' }" @click="setCrop('head')">头肩</button>
              </div>
            </div>
            <button type="button" class="pm-toggle-row" @click="toggleAutoQuietFullscreen">
              <span>全屏自动贴边</span>
              <span class="pm-switch" :class="{ on: autoQuietFullscreen }"><i></i></span>
            </button>
            <button type="button" class="pm-toggle-row" @click="toggleIdleRoam">
              <span>空闲沿底栏漫步</span>
              <span class="pm-switch" :class="{ on: idleRoamOn }"><i></i></span>
            </button>
            <button v-if="isSpriteAvatar" type="button" class="pm-toggle-row" @click="toggleSpriteGravity">
              <span>松手重力落底</span>
              <span class="pm-switch" :class="{ on: spriteGravityOn }"><i></i></span>
            </button>
            <button type="button" class="pm-toggle-row" @click="toggleCaption()">
              <span>显示底栏名牌</span>
              <span class="pm-switch" :class="{ on: showCaption }"><i></i></span>
            </button>
            <button v-if="isThreeLike" type="button" class="pm-toggle-row" @click="menuDo(resetView)">
              <span>恢复默认 3D 视角</span>
              <span class="pm-val">重置</span>
            </button>
          </div>
        </div>

        <div class="pm-sep"></div>

        <!-- 底部直达 -->
        <div class="pm-foot">
          <button type="button" class="pm-row primary" @click="menuDo(openAdmin)">
            <span class="pm-ic"><UiIcon name="grid" :size="14" /></span>
            <span class="pm-lb">打开控制台</span>
            <span class="pm-chev"><UiIcon name="external-link" :size="12" /></span>
          </button>
          <button v-if="appWindow" type="button" class="pm-row subtle" @click="hidePetToTray">
            <span class="pm-ic"><UiIcon name="eye-off" :size="14" /></span>
            <span class="pm-lb">暂时隐藏到托盘</span>
          </button>
        </div>
      </div>
    </div>
  </main>
</template>

<style>
html, body, #app {
  margin: 0; padding: 0; width: 100%; height: 100%;
  background: transparent; overflow: hidden;
}
:root {
  font-family: Inter, Avenir, Helvetica, Arial, sans-serif;
  font-size: 16px; color: #f6f6f6; -webkit-font-smoothing: antialiased;
}
.frame {
  width: 100vw; height: 100vh; box-sizing: border-box; padding: 8px;
  display: flex; background: transparent;
}
.frame.avatar-hidden {
  opacity: 0; pointer-events: none; visibility: hidden;
}

.card-bg {
  position: fixed; box-sizing: border-box; overflow: visible; z-index: 1;
  border-radius: 16px;
  background: transparent;
  backdrop-filter: none;
  box-shadow: none;
  border: 1.5px solid transparent;
  transition: top 0.34s cubic-bezier(.22,.61,.36,1), left 0.34s cubic-bezier(.22,.61,.36,1),
              width 0.34s cubic-bezier(.22,.61,.36,1), height 0.34s cubic-bezier(.22,.61,.36,1),
              border-radius 0.34s ease, background-color 0.25s ease, border-color 0.25s ease, backdrop-filter 0.25s ease;
}
.card-bg.resizing {
  background: rgba(14, 16, 20, 0.26);
  border: 1.5px dashed rgba(242, 240, 236, 0.52);
  backdrop-filter: blur(4px);
}
.rz-corner {
  position: absolute; width: 9px; height: 9px; border-radius: 2px;
  background: #f2f0ec; border: 1px solid #0b0c0e;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.45);
}
.rz-corner.tl { top: 2px; left: 2px; }
.rz-corner.tr { top: 2px; right: 2px; }
.rz-corner.bl { bottom: 2px; left: 2px; }
.rz-corner.br { bottom: 2px; right: 2px; }
.card-bg.bare {
  background: transparent;
  backdrop-filter: none;
  box-shadow: none;
}

.stage {
  position: fixed; top: 0; left: 0; z-index: 2;
}
.card {
  position: fixed; box-sizing: border-box; overflow: hidden; z-index: 3;
  padding: 14px 16px;
  display: flex; flex-direction: column; gap: 10px; min-height: 0;
  border-radius: 18px;
  user-select: none;

  transition: top 0.34s cubic-bezier(.22,.61,.36,1), left 0.34s cubic-bezier(.22,.61,.36,1),
              width 0.34s cubic-bezier(.22,.61,.36,1), height 0.34s cubic-bezier(.22,.61,.36,1),
              padding 0.34s ease, border-radius 0.34s ease;
}
.card > .head { position: relative; z-index: 1; }

.pet-hit { position: absolute; inset: 0; z-index: 0; cursor: pointer; }
.card > .row { position: relative; z-index: 1; }

.card-bg.docked {
  border-radius: 50%;
  background: transparent; backdrop-filter: none; box-shadow: none;
}

.card.has-overlay {
  overflow: visible;
}
.card.docked {
  padding: 7px; border-radius: 50%;
  gap: 0; justify-content: center; align-items: center;
  overflow: visible;
}
.card.docked .face {
  box-shadow: inset 0 -3px 8px rgba(0,0,0,0.3), 0 0 15px 3px rgba(140,150,255,0.5);
}
.card.docked .head { gap: 0; }
.card.docked .meta { width: 0; opacity: 0; overflow: hidden; pointer-events: none; }
.card.docked .reply,
.card.docked .row { flex: 0 0 0; height: 0; min-height: 0; opacity: 0; overflow: hidden; pointer-events: none; }

.meta { transition: opacity 0.2s ease, width 0.25s ease; }
.reply, .row { transition: opacity 0.2s ease, height 0.25s ease; }

.head { position: relative; flex-shrink: 0; display: flex; align-items: center; gap: 12px; }
.face {
  width: 50px; height: 50px; flex-shrink: 0; border-radius: 50%;
  background: radial-gradient(circle at 50% 38%, #6f7bff, #3a3f7a);
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px;
  box-shadow: inset 0 -3px 8px rgba(0,0,0,0.3);
  cursor: pointer; transition: transform 0.12s ease, box-shadow 0.3s ease;
}

.face:not(.thinking):not(.squish):not(.curious):not(.dragging):not(.yawn):not(.stretch) { animation: breathe 3.6s ease-in-out infinite; }
@keyframes breathe {
  0%, 100% { transform: translateY(0) scale(1); }
  50% { transform: translateY(-1px) scale(1.03); }
}

.face.dragging { animation: wobble 0.45s ease-in-out infinite; }
@keyframes wobble {
  0%, 100% { transform: rotate(-5deg); }
  50% { transform: rotate(5deg) scale(1.04); }
}

.face.stretch { animation: stretch 1.2s ease-in-out; }
@keyframes stretch {
  0%, 100% { transform: scale(1); }
  35% { transform: scale(1.05, 1.18) translateY(-3px); }
  65% { transform: scale(1.12, 0.92); }
}

.face.yawn .mouth { animation: yawnMouth 1.2s ease-in-out; }
@keyframes yawnMouth {
  0%, 100% { transform: scaleY(0.3); }
  40%, 60% { transform: scale(1.4, 3.2); }
}
.face.yawn .eye { transform: scaleY(0.15); }
.face.squish { transform: scale(1.15, 0.85); }
.face.thinking { animation: pulse 1s ease-in-out infinite; }
@keyframes pulse {
  0%, 100% { transform: scale(1); box-shadow: inset 0 -3px 8px rgba(0,0,0,0.3); }
  50% { transform: scale(1.08); box-shadow: inset 0 -3px 8px rgba(0,0,0,0.3), 0 0 12px rgba(111,123,255,0.6); }
}

.eyes { display: flex; gap: 10px; transition: transform 0.35s ease; }
.eye {
  width: 6px; height: 6px; border-radius: 50%; background: #1b1b2b;
  transform-origin: center; transition: all 0.18s ease;
}
.eyes.blink .eye { transform: scaleY(0.12); }

.mouth {
  width: 16px; height: 10px; border-radius: 50%;
  background: #1b1b2b; transform-origin: center;
  transition: transform 0.04s linear, border-radius 0.25s ease, width 0.25s ease, height 0.25s ease;
}

.face.happy { box-shadow: inset 0 -3px 8px rgba(0,0,0,0.3), 0 0 14px rgba(255,170,90,0.55); }
.face.happy .eye { height: 4px; background: transparent; border-radius: 6px 6px 0 0; border-top: 3px solid #1b1b2b; }
.face.happy .mouth { height: 7px; border-radius: 0 0 16px 16px; }

.face.surprised { box-shadow: inset 0 -3px 8px rgba(0,0,0,0.3), 0 0 16px rgba(120,180,255,0.7); }
.face.surprised .eye { width: 9px; height: 9px; }
.face.surprised .mouth { width: 11px; height: 11px; border-radius: 50%; }

.face.curious { transform: rotate(-8deg); box-shadow: inset 0 -3px 8px rgba(0,0,0,0.3), 0 0 14px rgba(180,140,255,0.6); }

.face.sad { box-shadow: inset 0 -3px 8px rgba(0,0,0,0.4), 0 0 10px rgba(90,110,150,0.5); }
.face.sad .eyes { gap: 12px; }
.face.sad .eye { width: 5px; height: 7px; opacity: 0.85; }
.face.sad .mouth { height: 7px; border-radius: 16px 16px 0 0; }
.meta { display: flex; flex-direction: column; line-height: 1.2; gap: 2px; min-width: 0; }
.titlerow { display: flex; align-items: center; gap: 4px; }
.title { font-size: 0.9em; font-weight: 500; opacity: 0.5; transition: opacity 0.2s ease; }
.card:hover .title { opacity: 0.85; }

.rename {
  flex-shrink: 0; padding: 0; width: 16px; height: 16px; line-height: 16px;
  font-size: 0.7em; border-radius: 5px; background: transparent; opacity: 0.45;
}
.rename:hover { opacity: 0.9; background: rgba(255,255,255,0.15); }

.nameedit {
  width: 96px; padding: 1px 5px; font-size: 0.95em; font-weight: 600;
  border-radius: 6px; border: 1px solid rgba(255,255,255,0.3);
  background: rgba(255,255,255,0.15); color: #fff;
}
.status { font-size: 0.72em; opacity: 0.6; }

.voice {
  margin-top: 2px; max-width: 120px; padding: 1px 4px;
  font-size: 0.68em; font-family: inherit; color: #e8e8f0;
  background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.12);
  border-radius: 7px; outline: none; cursor: pointer;
}
.voice option { color: #1b1b2b; }

.setrow { display: flex; gap: 5px; margin-top: 3px; }
.tiny {
  padding: 1px 6px; font-size: 0.66em; border-radius: 7px;
  background: rgba(255,255,255,0.12); color: #e8e8f0;
  user-select: none; touch-action: none; flex-shrink: 0;
}
.tiny:hover { background: rgba(255,255,255,0.22); }
.tiny.on { background: rgba(90,200,120,0.7); }

.particles { position: absolute; left: 50%; top: 90px; width: 0; height: 0; pointer-events: none; z-index: 6; }
.particle {
  position: absolute; left: 0; top: 0; font-size: 14px;
  transform: translate(-50%, -50%);
  animation: floatUp 0.95s ease-out forwards;
  will-change: transform, opacity;
}
@keyframes floatUp {
  0%   { opacity: 0; transform: translate(-50%, -50%) scale(0.4); }
  15%  { opacity: 1; }
  100% { opacity: 0; transform: translate(calc(-50% + var(--dx)), calc(-50% - 62px)) scale(1.15) rotate(var(--rot)); }
}

@keyframes pop {
  from { transform: translateX(-50%) scale(0.6); opacity: 0; }
  to { transform: translateX(-50%) scale(1); opacity: 1; }
}

.dots::after {
  content: "…"; animation: dots 1.2s steps(4, end) infinite; width: 1em; display: inline-block; text-align: left;
}
@keyframes dots { 0% { content: ""; } 25% { content: "."; } 50% { content: ".."; } 75% { content: "..."; } }

.reply::-webkit-scrollbar { width: 6px; }
.reply::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.2); border-radius: 3px; }

.row { flex-shrink: 0; margin-top: auto; position: relative; z-index: 1; display: flex; gap: 8px; transition: opacity 0.25s ease, transform 0.25s ease; }

.card.bare .meta { opacity: 0; pointer-events: none; }
.card.bare .row { opacity: 0; pointer-events: none; transform: translateY(10px); }
.card.bare .placeholder { opacity: 0; }
input, button {
  border-radius: 10px; border: 1px solid transparent; padding: 0.5em 0.9em;
  font-size: 0.92em; font-family: inherit; color: #fff;
  background: rgba(255,255,255,0.12); outline: none;
}
input { flex: 1; min-width: 0; }
button { flex-shrink: 0; cursor: pointer; background: rgba(100,130,255,0.55); }
button:hover { background: rgba(100,130,255,0.8); }

.mic {
  background: rgba(255,255,255,0.12); padding: 0.5em 0.6em;
  user-select: none; touch-action: none;
}
.mic:hover { background: rgba(255,255,255,0.2); }
.mic.rec { background: rgba(255,80,80,0.65); animation: micpulse 1s ease-in-out infinite; }
.mic.dim { opacity: 0.35; }
.mic.listen.on { background: rgba(90,200,120,0.7); animation: micpulse 1.6s ease-in-out infinite; }
@keyframes micpulse {
  0%, 100% { box-shadow: 0 0 0 0 rgba(255,80,80,0.5); }
  50% { box-shadow: 0 0 0 6px rgba(255,80,80,0); }
}

.said { margin: 0 0 6px; font-size: 0.82em; opacity: 0.75; color: #bfe0ff; }

:root{
  --ink:#f4f1ea; --sub:#b9b2a7;
  --glass:rgba(16,17,22,.82); --glass-strong:rgba(17,18,24,.92);
  --line:rgba(255,255,255,.13); --hi:rgba(255,255,255,.12);
  --gold:#d9a86c; --gold-soft:rgba(217,168,108,.18); --gold-line:rgba(217,168,108,.45);
  --accent:#d9a86c; --ok:#4bd087; --busy:#f06e6e;
}
.card.quiet-fs { opacity: 0.42; transition: opacity 0.35s ease; }
.card.quiet-fs:hover { opacity: 1; }
svg.gl{ width:20px;height:20px; display:block; fill:none; stroke:currentColor; stroke-width:1.7; stroke-linecap:round; stroke-linejoin:round; }

.particle {
  position: absolute; left: 0; top: 0;
  display: inline-flex; align-items: center; justify-content: center;
  filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.35));
  transform: translate(-50%, -50%) scale(var(--sc, 1));
  animation: floatUp 0.95s ease-out forwards;
  will-change: transform, opacity;
}

.poke{
  position:absolute; left:50%; top:14px; transform:translateX(-50%); z-index:7;
  box-sizing:border-box; max-width:86%; width:max-content; padding:8px 13px; border-radius:14px; text-align:center;
  font-size:0.8em; line-height:1.45; color:var(--ink); white-space:normal; word-break:break-word;
  background:var(--glass); border:1px solid var(--line); backdrop-filter:blur(16px) saturate(1.18);
  box-shadow:0 10px 26px rgba(0,0,0,.44), inset 0 1px 0 var(--hi);
  animation:pop 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}
.poke .poke-sticker{ display:block; max-width:96px; max-height:96px; border-radius:8px; margin:4px auto 0; }
.card.docked .poke{
  opacity:1; top:0; left:auto; right:auto; transform:none; overflow:visible;
  max-width:min(220px, calc(100vw - 84px)); text-align:left; z-index:9;
  animation:popDockedCard 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}
.card.docked.dock-right .poke{
  right:calc(100% + 8px);
  transform-origin:right top;
}
.card.docked.dock-right .poke::after{
  content:""; position:absolute; top:11px; left:100%;
  border:6px solid transparent; border-right:0; border-left-color:var(--glass);
}
.card.docked.dock-left .poke{
  left:calc(100% + 8px);
  transform-origin:left top;
}
.card.docked.dock-left .poke::after{
  content:""; position:absolute; top:11px; right:100%;
  border:6px solid transparent; border-left:0; border-right-color:var(--glass);
}
.card.docked .poke.poke-no-arrow::after{ display:none; }
@keyframes popSide{
  from{ transform:translateY(-50%) scale(0.6); opacity:0; }
  to{ transform:translateY(-50%) scale(1); opacity:1; }
}

.reply{
  position:absolute; left:50%; bottom:18px; transform:translateX(-50%); z-index:6;
  box-sizing:border-box; width:max-content; max-width:88%; max-height:6.4em; overflow-x:hidden; overflow-y:auto; text-align:left;
  padding:10px 14px; line-height:1.52; border-radius:15px; user-select:none; pointer-events:none;
  background:var(--glass); border:1px solid var(--line); backdrop-filter:blur(16px) saturate(1.18);
  box-shadow:0 12px 30px rgba(0,0,0,.46), inset 0 1px 0 var(--hi);
  scrollbar-width:thin; scrollbar-color:rgba(255,255,255,.18) transparent;
  transition:bottom 0.26s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease;
}
.reply.dock-up{ bottom:94px; }
.reply::-webkit-scrollbar, .nod::-webkit-scrollbar, .unplug-guard::-webkit-scrollbar{ width:4px; height:4px; }
.reply::-webkit-scrollbar-track, .nod::-webkit-scrollbar-track, .unplug-guard::-webkit-scrollbar-track{ background:transparent; }
.reply::-webkit-scrollbar-thumb, .nod::-webkit-scrollbar-thumb, .unplug-guard::-webkit-scrollbar-thumb{ background:rgba(255,255,255,.18); border-radius:999px; }
.reply:has(.reply-text),.reply:has(.said){ pointer-events:auto; }
.reply:has(.reply-sticker){ pointer-events:auto; }
.reply-sticker{ display:block; max-width:120px; max-height:120px; margin-top:6px; border-radius:10px; }
.reply-text{ margin:0; font-size:0.88em; white-space:pre-wrap; word-break:break-word; color:var(--ink); }
.reply .said{ margin:0 0 5px; font-size:0.76em; opacity:.74; color:var(--sub); }
.card.docked .reply{ opacity:0; }

.nod{
  position:absolute; left:50%; bottom:14px; transform:translateX(-50%); z-index:12;
  width:min(92%, 312px); min-width:228px; box-sizing:border-box; padding:12px 14px 11px; border-radius:16px; text-align:left;
  background:rgba(15, 16, 22, 0.95); border:1px solid var(--line); backdrop-filter:blur(22px);
  box-shadow:0 16px 38px rgba(0,0,0,.6), inset 0 1px 0 var(--hi);
  animation:pop .18s cubic-bezier(0.22, 1, 0.36, 1);
}
.nod-head{ display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:7px; }
.nod-tag{ display:inline-flex; align-items:center; gap:5px; font-size:.7em; letter-spacing:.04em; color:var(--gold); font-weight:600; }
.nod-snooze{
  display:inline-flex; align-items:center; gap:3px;
  border:1px solid var(--line); background:rgba(255,255,255,.06); color:var(--sub);
  border-radius:999px; padding:2px 8px; font-size:.66em; line-height:1.35; cursor:pointer; white-space:nowrap; transition:.14s;
}
.nod-snooze:hover{ background:rgba(255,255,255,.14); color:var(--ink); border-color:rgba(255,255,255,.26); }
.nod-what{ margin:0; font-size:.82em; line-height:1.48; color:var(--ink); font-weight:500; word-break:break-word; }
.nod-detail{ margin:4px 0 0; font-size:.72em; line-height:1.42; color:var(--sub); word-break:break-word;
  display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
.nod-hint{ margin:7px 0 0; font-size:.65em; line-height:1.3; color:var(--sub); opacity:.72; text-align:center; }
.nod-btns{ display:flex; gap:8px; margin-top:10px; }
.nod-btns.three{ gap:6px; }
.nod-btns button{
  flex:1; padding:7px 10px; border-radius:10px; font-size:.76em; font-weight:500; cursor:pointer; white-space:nowrap;
  border:1px solid var(--line); background:rgba(255,255,255,.07); color:var(--ink); transition:all .14s ease;
}
.nod-btns.three button{ padding:7px 6px; font-size:.72em; }
.nod-btns button:hover{ background:rgba(255,255,255,.15); }
.nod-yes{ border-color:rgba(75,208,135,.48) !important; background:rgba(75,208,135,.16) !important; color:#c8f7dc !important; }
.nod-yes:hover{ background:rgba(75,208,135,.26) !important; }
.nod-done{ border-color:rgba(125,196,255,.42) !important; background:rgba(125,196,255,.12) !important; color:#d2ebff !important; }
.nod-done:hover{ background:rgba(125,196,255,.22) !important; }
.nod-no{ color:var(--sub) !important; }

.status-chip{
  position:absolute; left:50%; top:14px; transform:translateX(-50%); z-index:4;
  display:inline-flex; align-items:center; gap:7px;
  padding:5px 12px; border-radius:999px; font-size:0.72em; letter-spacing:0.4px; color:var(--ink); white-space:nowrap;
  background:var(--glass); border:1px solid var(--line); backdrop-filter:blur(14px);
  box-shadow:0 8px 20px rgba(0,0,0,.36), inset 0 1px 0 var(--hi); animation:pop .2s ease;
}

.card.docked .status-chip{
  top:50%; left:auto; right:auto; z-index:9; max-width:calc(100vw - 84px); overflow:hidden; text-overflow:ellipsis;
}
.card.docked.dock-right .status-chip{
  right:calc(100% + 8px); transform:translateY(-50%); transform-origin:right center; animation:popSide .18s ease;
}
.card.docked.dock-left .status-chip{
  left:calc(100% + 8px); transform:translateY(-50%); transform-origin:left center; animation:popSide .18s ease;
}
.card.docked .nod{
  top:0; bottom:auto; left:auto; right:auto; min-width:0; transform:none; z-index:12;
  pointer-events:auto; scrollbar-width:thin; scrollbar-color:rgba(255,255,255,.18) transparent;
  animation:popDockedCard .18s cubic-bezier(0.22, 1, 0.36, 1) !important;
}

.card.docked .rb-card{
  top:0; bottom:auto; left:auto; right:auto; min-width:0; transform:none;
  scrollbar-width:thin; scrollbar-color:rgba(255,255,255,.18) transparent;
  animation:popDockedCard .18s cubic-bezier(0.22, 1, 0.36, 1) !important;
}
.card.docked .rb-card::-webkit-scrollbar{ width:4px; height:4px; }
.card.docked .rb-card::-webkit-scrollbar-track{ background:transparent; }
.card.docked .rb-card::-webkit-scrollbar-thumb{ background:rgba(255,255,255,.18); border-radius:999px; }
@keyframes popDockedCard{
  from{ opacity:0; transform:translateY(4px) scale(0.96); }
  to{ opacity:1; transform:translateY(0) scale(1); }
}
.dock-listen-dot{
  position:absolute; right:3px; bottom:3px; z-index:8; width:9px; height:9px; border-radius:50%;
  background:var(--ok); border:1.5px solid rgba(15,16,22,.9);
  box-shadow:0 0 8px rgba(75,208,135,.85); pointer-events:none;
  animation:wc-pulse 1.8s ease-in-out infinite;
}
.status-dot{
  width:6px; height:6px; border-radius:50%; background:var(--gold);
  box-shadow:0 0 8px rgba(217,168,108,.7); animation:wc-pulse 1.2s ease-in-out infinite;
}
.status-dot.work{ background:var(--ok); box-shadow:0 0 8px rgba(75,208,135,.7); }
.status-dot.speak{ background:#79c2ff; box-shadow:0 0 8px rgba(121,194,255,.7); }

.rz-handle{ position:absolute; right:6px; bottom:6px; z-index:5; width:28px; height:28px;
  display:grid; place-items:center; cursor:nwse-resize; color:rgba(255,255,255,.5);
  transition:opacity .26s ease, color .15s; }
.rz-handle:hover{ color:rgba(255,255,255,.92); }
.rz-handle.hide{ opacity:0; pointer-events:none; }
.rz-handle svg{ width:16px; height:16px; }

.workchip{ position:relative; display:flex; align-items:center; gap:7px; max-width:100%; margin:0 auto 6px; padding:5px 9px;
  border-radius:10px; background:var(--glass); backdrop-filter:blur(10px); border:1px solid var(--line); overflow:hidden; }
.workchip-dot{ width:7px; height:7px; border-radius:50%; background:var(--ok); flex:none; animation:wc-pulse 1.2s ease-in-out infinite; }
@keyframes wc-pulse{ 0%,100%{ opacity:.35; transform:scale(.85); } 50%{ opacity:1; transform:scale(1.15); } }
.workchip-t{ font-size:.74rem; color:var(--ink); max-width:170px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.workchip-s{ font-size:.68rem; color:var(--sub); font-variant-numeric:tabular-nums; flex:none; }
.workchip-bar{ position:absolute; left:0; right:0; bottom:0; height:2px; background:rgba(255,255,255,.1); }
.workchip-bar i{ position:absolute; left:0; top:0; bottom:0; width:38%; border-radius:2px;
  background:linear-gradient(90deg, transparent, var(--ok), transparent); animation:wc-slide 1.5s ease-in-out infinite; }
@keyframes wc-slide{ 0%{ transform:translateX(-100%); } 100%{ transform:translateX(300%); } }

.imgchip{ display:flex; align-items:center; gap:7px; max-width:100%; margin:0 auto 2px; padding:4px 8px 4px 5px;
  border-radius:11px; background:var(--glass); backdrop-filter:blur(12px); border:1px solid var(--line); }
.imgchip img{ width:26px; height:26px; object-fit:cover; border-radius:6px; flex:none; }
.imgchip-ic{ width:26px; height:26px; display:grid; place-items:center; border-radius:6px; flex:none; background:rgba(255,255,255,.08); color:var(--gold); }
.imgchip-t{ font-size:.72rem; color:var(--ink); max-width:132px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.imgchip-x{ flex:none; border:0; background:transparent; cursor:pointer; color:var(--sub); padding:2px; display:grid; place-items:center; }
.imgchip-x:hover{ color:var(--ink); }
.frame.dropping{ outline:2px dashed var(--gold-line); outline-offset:-6px; border-radius:16px; }

.card.docked .dock,
.card.docked .reply{ display:none !important; }
.dock{
  position:absolute; left:10px; right:10px; bottom:12px; z-index:4;
  display:flex; flex-direction:column; align-items:center; gap:6px;
  pointer-events:none;
  transition:opacity .22s ease, transform .22s cubic-bezier(0.22, 1, 0.36, 1);
}
.dock > *{ pointer-events:auto; }
.dock.hide{ opacity:0; transform:translateY(10px); pointer-events:none; }
.dock.hide > *{ pointer-events:none; }
.dock.compact{ bottom:6px; gap:3px; }
.dock.compact .caption{ display:none; }
.dock.compact .pill{ padding:3px; gap:4px; }
.dock.compact .pill .ic{ width:30px; height:30px; }
.dock.compact .pill .field{ height:30px; font-size:12px; }
.caption{
  max-width:100%; box-sizing:border-box;
  font-size:11px; line-height:1.4; letter-spacing:0.4px; color:var(--sub);
  display:inline-flex; flex-wrap:nowrap; gap:6px; align-items:center;
  padding:3px 10px; border-radius:999px; background:rgba(15,16,22,.66); backdrop-filter:blur(10px);
  border:1px solid rgba(255,255,255,.08); white-space:nowrap; overflow:hidden;
}
.cap-name{ flex:0 0 auto; max-width:96px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--ink); font-weight:500; }
.cap-days{ flex:0 0 auto; white-space:nowrap; font-variant-numeric:tabular-nums; }
.caption .midp{ flex:0 0 auto; width:3px; height:3px; border-radius:50%; background:var(--gold); opacity:.85; }
.caption .cap-life{ flex:0 1 auto; min-width:0; max-width:148px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--ink); opacity:.86; }
.nameedit{ flex:0 0 auto; width:88px; background:rgba(255,255,255,.1); border:1px solid var(--gold-line); border-radius:7px; color:var(--ink); font-size:12px; padding:1px 6px; outline:none; }
@media (max-width: 268px){
  .caption{ padding:2px 8px; gap:5px; }
  .caption .midp-life, .caption .cap-life{ display:none; }
}

.pill{
  display:flex; align-items:center; gap:5px; padding:5px; border-radius:999px;
  max-width:100%; box-sizing:border-box;
  background:var(--glass-strong); border:1px solid var(--line); backdrop-filter:blur(20px) saturate(1.22);
  box-shadow:0 12px 28px rgba(0,0,0,.44), inset 0 1px 0 var(--hi);
}
.pill .ic{
  width:36px; height:36px; padding:0; border:1px solid transparent; border-radius:50%; cursor:pointer;
  color:var(--ink); display:grid; place-items:center;
  transition:transform .16s ease, background .16s ease, border-color .16s ease;
  background:rgba(255,255,255,.07);
}
.pill .ic:hover{ transform:translateY(-1px); background:rgba(255,255,255,.14); border-color:var(--gold-line); }
.pill .ic:active{ transform:translateY(0) scale(.95); }
.pill .ic.on{ background:linear-gradient(180deg,#52d98e,#34b86d); color:#052e17; box-shadow:0 2px 10px rgba(60,200,115,.4); }
.pill .ic.act{ background:linear-gradient(180deg,#e4ba7e,#cf9b5a); color:#1a130b; box-shadow:0 2px 10px rgba(217,168,108,.4); }
.pill .ic.rec{ background:linear-gradient(180deg,#ff8888,#e85858); color:#3d0707; animation:micpulse 1s ease-in-out infinite; }
.pill .field{
  width:0; padding:0; border:none; height:36px; background:transparent; color:var(--ink); font-size:13px; outline:none;
  transition:width .28s cubic-bezier(0.22, 1, 0.36, 1), padding .28s ease;
}
.pill:hover .field, .pill .field.has-text, .pill .field:focus{ width:min(132px, calc(100vw - 134px)); padding:0 8px; }
.pill .field::placeholder{ color:#8f8980; }

.menu-mask{ position:fixed; inset:0; z-index:59; }
@keyframes pmSheetIn{
  from{ opacity:0; transform:translateY(-4px) scale(0.96); }
  to{ opacity:1; transform:translateY(0) scale(1); }
}
@keyframes pmDrawerIn{
  from{ opacity:0; transform:translateY(-3px); }
  to{ opacity:1; transform:translateY(0); }
}
.menu.pm-sheet{
  position:fixed; z-index:60; width:246px; max-width:calc(100vw - 16px); padding:9px;
  box-sizing:border-box; transform-origin:top left; overflow-y:auto;
  font-family:"Plus Jakarta Sans","Noto Sans SC","PingFang SC","Microsoft YaHei UI",sans-serif;
  background:rgba(16,18,24,.95);
  border:1px solid rgba(255,255,255,.12);
  border-radius:16px;
  backdrop-filter:blur(26px) saturate(1.24);
  box-shadow:0 22px 54px rgba(0,0,0,.62), inset 0 1px 0 rgba(255,255,255,.10);
  color:var(--ink);
  animation:pmSheetIn .16s cubic-bezier(0.22, 1, 0.36, 1);
}
.menu.pm-sheet::-webkit-scrollbar{ width:4px; }
.menu.pm-sheet::-webkit-scrollbar-thumb{ background:rgba(255,255,255,.16); border-radius:999px; }

.pm-head{
  display:flex; align-items:center; justify-content:space-between; gap:8px;
  padding:3px 4px 8px;
}
.pm-id{ display:flex; align-items:center; gap:8px; min-width:0; }
.pm-dot{
  width:7px; height:7px; border-radius:50%; flex:none;
  background:#52d98e; box-shadow:0 0 8px rgba(82,217,142,.68);
}
.pm-dot.priv{ background:#ef6f6c; box-shadow:0 0 8px rgba(239,111,108,.7); }
.pm-dot.off{ background:#d9a86c; box-shadow:0 0 8px rgba(217,168,108,.6); }
.pm-id-txt{ display:flex; flex-direction:column; min-width:0; }
.pm-name-row{ display:flex; align-items:center; gap:4px; min-width:0; }
.pm-name{
  font-size:13px; font-weight:600; letter-spacing:-0.01em; color:var(--ink);
  white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
}
.pm-sheet button{ font-family:inherit; box-sizing:border-box; }
.pm-sheet .pm-icon-btn{
  border:0; background:transparent; color:var(--sub); opacity:.62; padding:3px; border-radius:6px;
  display:inline-grid; place-items:center; cursor:pointer;
  transition:opacity .14s ease, color .14s ease, background .14s ease;
}
.pm-sheet .pm-icon-btn:hover{ opacity:1; color:var(--gold); background:rgba(255,255,255,.09); }
.pm-meta{ font-size:10.5px; color:var(--sub); opacity:.78; font-variant-numeric:tabular-nums; }

.pm-sheet .pm-resize-pill{
  display:inline-flex; align-items:center; gap:4px; flex:none;
  padding:4px 8px; border-radius:999px; font-size:11px; font-weight:500;
  background:rgba(255,255,255,.06); color:var(--ink);
  border:1px solid rgba(255,255,255,.10); cursor:pointer;
  transition:background .14s ease, border-color .14s ease, color .14s ease, transform .14s ease;
}
.pm-sheet .pm-resize-pill:hover{
  background:var(--gold-soft); border-color:var(--gold-line); color:#f6e7cf; transform:translateY(-0.5px);
}

.pm-tiles{
  display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); gap:6px;
  padding:2px 0 4px;
}
.pm-sheet .pm-tile{
  position:relative; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:4px;
  padding:8px 4px 7px; border-radius:11px; cursor:pointer;
  background:rgba(255,255,255,.045); border:1px solid rgba(255,255,255,.08); color:var(--sub);
  transition:background .15s ease, border-color .15s ease, color .15s ease, transform .12s ease;
}
.pm-sheet .pm-tile:hover{ background:rgba(255,255,255,.09); border-color:rgba(255,255,255,.15); color:var(--ink); }
.pm-sheet .pm-tile:active{ transform:scale(0.96); }
.pm-sheet .pm-tile.on{
  background:rgba(217,168,108,.16); border-color:rgba(217,168,108,.48); color:#f6e7cf;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.12);
}
.pm-sheet .pm-tile.on:hover{ background:rgba(217,168,108,.24); border-color:rgba(217,168,108,.62); }
.pm-sheet .pm-tile.warn{
  background:rgba(239,111,108,.16); border-color:rgba(239,111,108,.46); color:#ffd7d6;
}
.pm-sheet .pm-tile.warn:hover{ background:rgba(239,111,108,.24); border-color:rgba(239,111,108,.62); }
.pm-tile-ic{ display:grid; place-items:center; line-height:1; }
.pm-tile-lb{ font-size:10.5px; font-weight:500; letter-spacing:0.01em; white-space:nowrap; }
.pm-tile-led{
  position:absolute; top:6px; right:6px; width:4px; height:4px; border-radius:50%;
  background:rgba(255,255,255,.14); transition:background .15s ease, box-shadow .15s ease;
}
.pm-tile.on .pm-tile-led{ background:var(--gold); box-shadow:0 0 6px rgba(217,168,108,.8); }
.pm-tile.warn .pm-tile-led{ background:#ef6f6c; box-shadow:0 0 6px rgba(239,111,108,.85); }

.pm-sep{ height:1px; margin:6px 4px; background:linear-gradient(90deg, transparent, rgba(255,255,255,.11), transparent); }
.pm-group, .pm-foot{ display:flex; flex-direction:column; gap:2px; }

.pm-sheet .pm-row{
  width:100%; display:flex; align-items:center; gap:9px; padding:7px 8px;
  border:1px solid transparent; border-radius:10px; background:transparent;
  color:var(--ink); font-size:12.5px; font-weight:500; text-align:left; cursor:pointer;
  transition:background .13s ease, border-color .13s ease, color .13s ease;
}
.pm-sheet .pm-row:hover{ background:rgba(255,255,255,.075); }
.pm-sheet .pm-row.active{ background:rgba(217,168,108,.12); border-color:rgba(217,168,108,.26); color:#f6e7cf; }
.pm-sheet .pm-row.active:hover{ background:rgba(217,168,108,.18); }
.pm-sheet .pm-row.accent{ background:rgba(217,168,108,.14); color:#f6e7cf; }
.pm-sheet .pm-row.accent:hover{ background:rgba(217,168,108,.22); }
.pm-sheet .pm-row.primary{
  background:rgba(217,168,108,.12); border-color:rgba(217,168,108,.24); color:#f6e7cf;
}
.pm-sheet .pm-row.primary:hover{ background:rgba(217,168,108,.22); border-color:rgba(217,168,108,.44); }
.pm-sheet .pm-row.subtle{ color:var(--sub); font-size:12px; }
.pm-sheet .pm-row.subtle:hover{ color:var(--ink); background:rgba(255,255,255,.06); }

.pm-ic{ width:16px; display:grid; place-items:center; color:var(--sub); flex:none; transition:color .13s ease; }
.pm-row:hover .pm-ic, .pm-row.active .pm-ic, .pm-row.primary .pm-ic, .pm-row.accent .pm-ic{ color:var(--gold); }
.pm-lb{ flex:0 0 auto; white-space:nowrap; }
.pm-val{
  margin-left:auto; max-width:112px; font-size:11px; font-weight:400; color:var(--sub);
  white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
}
.pm-badge{
  margin-left:auto; padding:1px 6px; border-radius:999px; font-size:10.5px; font-variant-numeric:tabular-nums;
  background:rgba(217,168,108,.14); color:var(--gold); border:1px solid rgba(217,168,108,.26);
}
.pm-chev{
  margin-left:2px; display:inline-grid; place-items:center; color:var(--sub); opacity:.72;
  transition:transform .16s cubic-bezier(0.22, 1, 0.36, 1), color .13s ease;
}
.pm-row:not(:has(.pm-val)):not(:has(.pm-badge)) .pm-chev{ margin-left:auto; }
.pm-chev.rot{ transform:rotate(90deg); color:var(--gold); opacity:1; }

.pm-drawer{
  margin:2px 2px 4px; padding:5px; border-radius:11px;
  background:rgba(255,255,255,.035); border:1px solid rgba(255,255,255,.07);
  display:flex; flex-direction:column; gap:2px; max-height:168px; overflow-y:auto;
  animation:pmDrawerIn .14s ease;
}
.pm-drawer::-webkit-scrollbar{ width:3px; }
.pm-drawer::-webkit-scrollbar-thumb{ background:rgba(255,255,255,.15); border-radius:999px; }
.pm-drawer.pm-more{ max-height:none; overflow:visible; gap:5px; padding:7px 8px; }

.pm-sheet .pm-opt{
  width:100%; display:flex; align-items:center; justify-content:space-between; gap:8px;
  padding:6px 8px; border:0; border-radius:8px; background:transparent;
  color:var(--sub); font-size:12px; text-align:left; cursor:pointer;
  transition:background .12s ease, color .12s ease;
}
.pm-sheet .pm-opt:hover{ background:rgba(255,255,255,.08); color:var(--ink); }
.pm-sheet .pm-opt.on{ background:rgba(217,168,108,.16); color:#f6e7cf; font-weight:600; }
.pm-sheet .pm-opt.on:hover{ background:rgba(217,168,108,.22); }
.pm-opt-lb{ min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.pm-opt-chk{ color:var(--gold); display:inline-grid; place-items:center; flex:none; }

.pm-ctrl{ display:flex; align-items:center; justify-content:space-between; gap:8px; }
.pm-ctrl-lb{ font-size:11.5px; color:var(--sub); }
.pm-seg{
  display:inline-flex; gap:2px; padding:2px; border-radius:8px;
  background:rgba(0,0,0,.32); border:1px solid rgba(255,255,255,.08);
}
.pm-sheet .pm-seg button{
  border:0; border-radius:6px; padding:3px 7px; font-size:11px; font-weight:500;
  background:transparent; color:var(--sub); cursor:pointer; white-space:nowrap;
  transition:background .13s ease, color .13s ease;
}
.pm-sheet .pm-seg button:hover{ background:rgba(255,255,255,.09); color:var(--ink); }
.pm-sheet .pm-seg button.on{ background:var(--gold); color:#16110a; font-weight:600; }
.pm-sheet .pm-seg button.on:hover{ background:#e4ba7e; color:#16110a; }

.pm-sheet .pm-toggle-row{
  width:100%; display:flex; align-items:center; justify-content:space-between; gap:8px;
  padding:5px 6px; border:0; border-radius:8px; background:transparent;
  color:var(--ink); font-size:11.5px; text-align:left; cursor:pointer;
  transition:background .12s ease, color .12s ease;
}
.pm-sheet .pm-toggle-row:hover{ background:rgba(255,255,255,.06); color:#f6e7cf; }
.pm-switch{
  width:28px; height:16px; border-radius:999px; padding:2px; box-sizing:border-box;
  background:rgba(255,255,255,.15); display:inline-flex; align-items:center; flex:none;
  transition:background .18s ease;
}
.pm-switch i{
  width:12px; height:12px; border-radius:50%; background:#f4f1ea;
  box-shadow:0 1px 3px rgba(0,0,0,.4);
  transition:transform .18s cubic-bezier(0.22, 1, 0.36, 1);
}
.pm-switch.on{ background:var(--gold); }
.pm-switch.on i{ transform:translateX(12px); background:#18120a; }

@media (prefers-reduced-motion: reduce){
  .menu.pm-sheet, .pm-drawer{ animation:none; }
}

@keyframes petBounceKey {
  0% { transform: scale(1, 1); }
  30% { transform: scale(1.045, 0.955); }
  62% { transform: scale(0.98, 1.025); }
  100% { transform: scale(1, 1); }
}
.card.pet-bounce { animation: petBounceKey 0.36s cubic-bezier(0.22, 1, 0.36, 1); }

.rz-bar {
  position: absolute; top: 10px; left: 50%; transform: translateX(-50%); z-index: 9;
  display: flex; align-items: center; gap: 8px; padding: 4px 6px 4px 11px;
  border-radius: 999px; background: rgba(16, 17, 22, 0.92);
  border: 1px solid var(--gold-line); backdrop-filter: blur(16px);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.48);
  animation: pop 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}
.rz-dim {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px; color: var(--ink); letter-spacing: 0.4px; white-space: nowrap;
}
.rz-done {
  border: 0; border-radius: 999px; padding: 3px 10px; font-size: 11px; font-weight: 600;
  background: var(--gold); color: #16110a; cursor: pointer; white-space: nowrap;
  transition: transform 0.14s ease, opacity 0.14s ease;
}
.rz-done:hover { opacity: 0.92; transform: translateY(-1px); }

.arc-menu {
  position: absolute; top: 12px; left: 50%; width: 0; height: 0; z-index: 9;
  pointer-events: none;
}
@keyframes arcFanIn {
  0% { opacity: 0; transform: translate(-50%, 16px) scale(0.55); }
  100% { opacity: 1; transform: translate(calc(-50% + var(--ax)), var(--ay)) scale(1); }
}
.arc-orb {
  position: absolute; top: 0; left: 0; pointer-events: auto;
  width: 44px; height: 44px; padding: 0; border-radius: 50%;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1px;
  background: rgba(16, 17, 23, 0.88); color: var(--ink);
  border: 1px solid var(--line); backdrop-filter: blur(18px);
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.45), inset 0 1px 0 var(--hi);
  cursor: pointer;
  transform: translate(calc(-50% + var(--ax)), var(--ay));
  animation: arcFanIn 0.26s cubic-bezier(0.22, 1, 0.36, 1) backwards;
  animation-delay: calc(var(--i) * 28ms);
  transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1), background 0.16s ease, border-color 0.16s ease;
}
.arc-orb:hover {
  transform: translate(calc(-50% + var(--ax)), calc(var(--ay) - 3px)) scale(1.07);
  background: rgba(24, 26, 34, 0.96);
  border-color: var(--gold-line);
  color: var(--gold);
}
.arc-orb.active {
  background: var(--gold-soft);
  border-color: var(--gold);
  color: #f6e7cf;
}
.arc-ic { display: inline-flex; align-items: center; justify-content: center; line-height: 1; }
.arc-lb { font-size: 9px; line-height: 1; color: rgba(244, 241, 234, 0.82); letter-spacing: 0.2px; }

.arc-home-pop {
  position: absolute; top: 76px; left: 50%; transform: translateX(-50%); z-index: 10;
  min-width: 176px; max-width: 86%; padding: 8px 10px; border-radius: 14px;
  background: rgba(16, 17, 23, 0.94); border: 1px solid var(--line);
  backdrop-filter: blur(18px); box-shadow: 0 14px 32px rgba(0, 0, 0, 0.52);
  display: flex; flex-direction: column; gap: 6px;
  animation: pop 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}
.arc-home-hint { font-size: 11px; color: var(--sub); text-align: center; padding: 2px 0; }
.arc-home-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.arc-home-name { font-size: 12px; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.arc-home-btn {
  border: 1px solid var(--line); border-radius: 999px; padding: 2px 10px;
  font-size: 11px; background: rgba(255, 255, 255, 0.08); color: var(--sub); cursor: pointer;
}
.arc-home-btn.on { background: var(--gold); color: #16110a; border-color: transparent; font-weight: 600; }
.arc-home-btn:disabled { opacity: 0.45; cursor: default; }

.arc-actions-pop {
  position: absolute; top: 74px; left: 50%; transform: translateX(-50%); z-index: 10;
  width: min(266px, 92%); padding: 8px 9px; border-radius: 14px;
  background: rgba(16, 17, 23, 0.95); border: 1px solid var(--gold-line);
  backdrop-filter: blur(18px); box-shadow: 0 14px 32px rgba(0, 0, 0, 0.56);
  display: flex; flex-direction: column; gap: 7px;
  animation: pop 0.18s cubic-bezier(0.22, 1, 0.36, 1);
  pointer-events: auto;
}
.arc-act-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
.arc-act-tabs { display: flex; gap: 3px; }
.arc-act-tabs button {
  padding: 2px 7px; border-radius: 999px; font-size: 11px;
  border: 1px solid var(--line); background: rgba(255, 255, 255, 0.06); color: var(--sub); cursor: pointer;
}
.arc-act-tabs button.on { background: var(--gold-soft); border-color: var(--gold); color: #f6e7cf; font-weight: 600; }
.arc-act-ctrl { display: flex; gap: 4px; }
.arc-act-mini {
  padding: 2px 6px; border-radius: 7px; font-size: 10px;
  border: 1px solid var(--line); background: rgba(255, 255, 255, 0.08); color: var(--sub); cursor: pointer;
}
.arc-act-mini.on { background: var(--gold); color: #16110a; border-color: transparent; font-weight: 600; }
.arc-act-grid {
  display: flex; flex-wrap: wrap; gap: 4px; max-height: 156px; overflow-y: auto; padding-right: 2px;
}
.arc-act-chip {
  padding: 3px 8px; border-radius: 8px; font-size: 11px; line-height: 1.3;
  border: 1px solid var(--line); background: rgba(255, 255, 255, 0.07); color: var(--ink); cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.arc-act-chip:hover { background: rgba(255, 255, 255, 0.16); border-color: var(--gold-line); }
.arc-act-chip.on { background: var(--gold); color: #16110a; border-color: transparent; font-weight: 600; }
.manual-hold-chip {
  position: absolute; top: 10px; left: 50%; transform: translateX(-50%); z-index: 8;
  display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px;
  font-size: 11px; color: #f6e7cf; background: rgba(16, 17, 23, 0.88);
  border: 1px solid var(--gold-line); backdrop-filter: blur(12px); cursor: pointer; pointer-events: auto;
}
.manual-hold-chip .x { opacity: 0.72; font-weight: 700; }
.manual-hold-chip:hover { background: rgba(34, 28, 20, 0.94); }

.air-hud-pill {
  position: absolute; top: 22px; right: 6px; left: auto; transform: none; z-index: 11;
  display: inline-flex; align-items: center; gap: 6px; padding: 4px 8px 4px 10px;
  border-radius: 999px; font-size: 11px; color: #f5efe4;
  background: rgba(16, 18, 26, 0.92); border: 1px solid rgba(255, 255, 255, 0.15);
  backdrop-filter: blur(14px); box-shadow: 0 8px 20px rgba(0, 0, 0, 0.42);
  white-space: nowrap; pointer-events: auto;
  transition: border-color 0.18s ease, background 0.18s ease;
}
.air-hud-pill.flashing {
  border-color: rgba(242, 201, 125, 0.85);
  background: rgba(38, 30, 20, 0.94);
}
.air-hud-pill.closed .air-hud-dot { background: #e06c75; }
.card.docked.dock-right .air-hud-pill {
  top: 50%; right: calc(100% + 8px); left: auto; transform: translateY(-50%);
}
.card.docked.dock-left .air-hud-pill {
  top: 50%; left: calc(100% + 8px); right: auto; transform: translateY(-50%);
}
.air-hud-dot { width: 6px; height: 6px; border-radius: 50%; background: #63b8a6; flex-shrink: 0; }
.air-hud-pill.ok_closing .air-hud-dot { background: #e06c75; }
.air-hud-pill.palm_ready .air-hud-dot { background: #e0a958; }
.air-hud-pill.none .air-hud-dot { background: #7e8392; }
.air-hud-pill.starting .air-hud-dot { background: #e0a958; }
.air-hud-txt { max-width: 168px; overflow: hidden; text-overflow: ellipsis; }
.air-hud-stop {
  border: 0; border-radius: 999px; padding: 1px 6px; font-size: 10px;
  background: rgba(255, 255, 255, 0.14); color: #f5efe4; cursor: pointer;
}
.air-hud-stop:hover { background: rgba(224, 108, 117, 0.8); }

.guide-hud-pill {
  position: absolute; top: 22px; right: 6px; left: auto; transform: none; z-index: 11;
  display: inline-flex; align-items: center; gap: 6px; padding: 4px 8px 4px 10px;
  border-radius: 999px; font-size: 11px; color: #f6f1e8;
  background: rgba(15, 18, 28, 0.92); border: 1px solid rgba(255, 255, 255, 0.15);
  backdrop-filter: blur(14px); box-shadow: 0 8px 20px rgba(0, 0, 0, 0.42);
  white-space: nowrap; pointer-events: auto;
}
.guide-hud-pill.shifted { top: 52px; }
.card.docked.dock-right .guide-hud-pill {
  top: 50%; right: calc(100% + 10px); left: auto; transform: translateY(-50%);
}
.card.docked.dock-right .guide-hud-pill.shifted {
  top: calc(50% + 32px);
}
.card.docked.dock-left .guide-hud-pill {
  top: 50%; left: calc(100% + 10px); right: auto; transform: translateY(-50%);
}
.card.docked.dock-left .guide-hud-pill.shifted {
  top: calc(50% + 32px);
}
.guide-hud-pill.paused_by_user { border-color: rgba(243, 198, 107, 0.68); background: rgba(26, 21, 14, 0.92); }
.guide-hud-pill.dormant { border-color: rgba(148, 163, 184, 0.36); }
.guide-hud-dot { width: 6px; height: 6px; border-radius: 50%; background: #67e8f9; box-shadow: 0 0 8px rgba(103, 232, 249, 0.75); flex-shrink: 0; }
.guide-hud-pill.paused_by_user .guide-hud-dot { background: #f3c66b; box-shadow: 0 0 8px rgba(243, 198, 107, 0.7); }
.guide-hud-pill.dormant .guide-hud-dot { background: #94a3b8; box-shadow: none; }
.guide-hud-txt { max-width: 132px; overflow: hidden; text-overflow: ellipsis; }
.guide-hud-resume {
  border: 0; border-radius: 999px; padding: 2px 8px; font-size: 10px; font-weight: 700;
  background: linear-gradient(135deg, #e7bc74, #c98f46); color: #17120a; cursor: pointer;
}
.guide-hud-resume:disabled { opacity: 0.55; cursor: default; }
.guide-hud-resume:hover:not(:disabled) { filter: brightness(1.08); }
.unplug-guard {
  position: absolute; top: 10px; left: 50%; transform: translateX(-50%); z-index: 16;
  display: flex; flex-direction: column; gap: 6px; padding: 8px 11px;
  border-radius: 12px; min-width: 196px; max-width: 240px;
  background: rgba(16, 19, 28, 0.94); border: 1px solid rgba(231, 188, 116, 0.55);
  color: #f6f1e8; font-size: 11px; line-height: 1.35;
  backdrop-filter: blur(14px); box-shadow: 0 10px 24px rgba(0, 0, 0, 0.45);
  pointer-events: auto;
}
.unplug-guard-text { font-weight: 600; color: #f6e7c8; }
.unplug-guard-btns { display: flex; gap: 6px; }
.unplug-guard-ok, .unplug-guard-mute {
  flex: 1; border: 0; border-radius: 8px; padding: 4px 8px; font-size: 11px; font-weight: 600; cursor: pointer;
}
.unplug-guard-ok { background: linear-gradient(135deg, #e7bc74, #c98f46); color: #17120a; }
.unplug-guard-mute { background: rgba(255, 255, 255, 0.14); color: #f6f1e8; }
.unplug-guard-ok:hover { filter: brightness(1.08); }
.unplug-guard-mute:hover { background: rgba(255, 255, 255, 0.22); }
</style>
