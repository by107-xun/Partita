<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onDeactivated, onMounted, reactive, ref, watch } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import type {
  CameraAmbientNote,
  CameraAmbientScene,
  CameraAutoMode,
  CameraDecisionView,
  ClientToServer,
  OwnerFaceStatusPublic,
  ServerToClient,
  VisionConfigPublic,
  VisionProvider,
  VisionResult,
} from "../../shared/protocol";
import { PcAmbientCameraWatcher, reportCameraAmbientLumaOnly, reportCameraPresenceProbe } from "../cameraAmbientWatch";
import { appHm, appHms } from "../utils/time";
import UiIcon from "../components/UiIcon.vue";

const AirGesturePanel = defineAsyncComponent(() => import("../components/AirGesturePanel.vue"));

const props = defineProps<{ connected: boolean; active?: boolean }>();
const emit = defineEmits<{ send: [message: ClientToServer] }>();

const visionSubTab = ref<"camera" | "gesture">("camera");
function setSubTab(sub?: string): void {
  visionSubTab.value = sub === "gesture" ? "gesture" : "camera";
}

const config = ref<VisionConfigPublic | null>(null);
const draft = reactive({
  enabled: true,
  watchEnabled: false,
  cameraAutoMode: "ask" as CameraAutoMode,
  ambientCameraEnabled: false,
  ambientCameraScene: "desk" as CameraAmbientScene,
  provider: "local" as VisionProvider,
  baseUrl: "https://api.openai.com/v1",
  cloudModel: "", localModel: "", chatModel: "",
  apiKey: "",
});
const cameraDecisions = ref<CameraDecisionView[]>([]);
const ambientNotes = ref<CameraAmbientNote[]>([]);
const ambientOn = ref(false);
const ambientScene = ref<CameraAmbientScene>("desk");
const ambientHost = ref<{
  active: boolean;
  host: "pet" | "console" | null;
  scene: CameraAmbientScene;
  consolePreview: boolean;
  error?: string;
}>({
  active: false,
  host: null,
  scene: "desk",
  consolePreview: false,
});
const ambientEnabled = computed(() => config.value?.ambientCameraEnabled === true);
const ambientRunningAnywhere = computed(() => ambientOn.value || (ambientEnabled.value && ambientHost.value.active));
const ambientStatus = ref("未开启");
const ambientDeltaPct = ref(0);
const ambientCenterDeltaPct = ref(0);
let ambientHeartbeat: number | null = null;
let ambientBusyTimer: number | null = null;
const imageDataUrl = ref("");
const imageInput = ref<HTMLInputElement | null>(null);
const sourceLabel = ref("");
const fromCamera = ref(false);
const visionPrompt = ref("");
const result = ref<VisionResult | null>(null);
const capturing = ref(false);
const captureCountdown = ref(0);
const analyzing = ref(false);
const notice = ref("");
const clearKey = ref(false);
const ownerFace = ref<OwnerFaceStatusPublic | null>(null);
const ownerFaceBusy = ref(false);
const ownerFaceInput = ref<HTMLInputElement | null>(null);
const labelingNoteId = ref<number | null>(null);
const labelPersonId = ref<number>(0);
const labelNewName = ref("");

interface ItemLocationView {
  id: string;
  item: string;
  location: string;
  note: string;
  source: "camera_pc" | "camera_phone" | "user_photo" | "user_text";
  seenAt: number;
  thumbFile?: string;
  history: Array<{ location: string; atMs: number; source: string }>;
}
const itemMemoryList = ref<ItemLocationView[]>([]);
const itemMemoryPrivacy = ref(false);
const itemMemoryQuery = ref("");
const itemDraftName = ref("");
const itemDraftLoc = ref("");
const itemDraftBusy = ref(false);
const itemDraftMsg = ref("");

const filteredItemMemory = computed(() => {
  const q = itemMemoryQuery.value.trim().toLowerCase();
  if (!q) return itemMemoryList.value;
  return itemMemoryList.value.filter(
    (x) => x.item.toLowerCase().includes(q) || x.location.toLowerCase().includes(q) || x.note.toLowerCase().includes(q),
  );
});

function itemSourceLabel(src: ItemLocationView["source"]): string {
  if (src === "camera_pc") return "桌前镜头";
  if (src === "camera_phone") return "手机镜头";
  if (src === "user_photo") return "随手拍";
  return "手动/口述";
}

async function loadItemMemory() {
  try {
    const r = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/item-memory`);
    const d = (await r.json()) as { ok?: boolean; privacyMasked?: boolean; items?: ItemLocationView[] };
    if (d.ok) {
      itemMemoryPrivacy.value = Boolean(d.privacyMasked);
      itemMemoryList.value = Array.isArray(d.items) ? d.items : [];
    }
  } catch {  }
}

async function addItemMemoryManual() {
  const item = itemDraftName.value.trim();
  const location = itemDraftLoc.value.trim();
  if (!item || !location || itemDraftBusy.value) return;
  itemDraftBusy.value = true;
  itemDraftMsg.value = "";
  try {
    const r = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/item-memory`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ item, location }),
    });
    const d = (await r.json()) as { ok?: boolean; items?: ItemLocationView[]; error?: string };
    if (d.ok) {
      itemDraftName.value = "";
      itemDraftLoc.value = "";
      if (Array.isArray(d.items)) itemMemoryList.value = d.items;
      else await loadItemMemory();
      itemDraftMsg.value = "已记住位置，以后直接问桌宠「放哪了」即可查询。";
    } else {
      itemDraftMsg.value = d.error || "保存失败";
    }
  } catch {
    itemDraftMsg.value = "未能连接本机大脑";
  } finally {
    itemDraftBusy.value = false;
  }
}

async function removeItemMemory(id: string) {
  try {
    const r = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/item-memory/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (r.ok) {
      itemMemoryList.value = itemMemoryList.value.filter((x) => x.id !== id);
    }
  } catch {  }
}

const camOpen = ref(false);
const camStarting = ref(false);
const camVideo = ref<HTMLVideoElement | null>(null);
const camDevices = ref<MediaDeviceInfo[]>([]);
const camDeviceId = ref("");
let camStream: MediaStream | null = null;

const ready = computed(() => {
  const c = config.value;
  if (!c?.enabled) return false;
  if (c.provider === "local") return !!c.localModel;
  if (c.provider === "chat") return c.chatKeySet && !!(c.chatModel || c.chatDefaultModel);
  return !!c.cloudModel && c.apiKeySet;
});
const expiresLabel = computed(() => result.value ? appHm(result.value.expiresAt) : "");

function send(message: ClientToServer): void {
  if (!props.connected) { notice.value = "大脑还没连上，稍等几秒再试。"; return; }
  emit("send", message);
}

function refresh(): void {
  send({ type: "get_vision_config" });
  send({ type: "get_camera_decisions" });
  send({ type: "get_camera_ambient_notes" });
  send({ type: "get_owner_face_status" });
  void loadItemMemory();
}
function onConnected(): void { refresh(); }

const ambientWatcher = new PcAmbientCameraWatcher(
  () => camVideo.value,
  (frame) => {
    const trackLabel = camStream?.getVideoTracks()[0]?.label?.trim();
    ambientWatcher.setBusy(true);
    if (ambientBusyTimer !== null) window.clearTimeout(ambientBusyTimer);
    ambientBusyTimer = window.setTimeout(() => {
      ambientBusyTimer = null;
      ambientWatcher.setBusy(false);
    }, 12_000);
    send({
      type: "camera_ambient_frame",
      payload: {
        imageDataUrl: frame.imageDataUrl,
        sourceLabel: trackLabel ? `电脑眼镜预演（${trackLabel}）` : "电脑眼镜预演",
        trigger: frame.trigger,
        scene: frame.scene,
        ...(frame.cueText ? { cueText: frame.cueText } : {}),
        mandatory: frame.mandatory,
        sensorSource: "visual_only",
      },
    });
  },
  (t) => {
    ambientDeltaPct.value = Math.round(t.deltaFromRef * 100);
    ambientCenterDeltaPct.value = Math.round(t.centerDeltaFromRef * 100);
    ambientStatus.value = t.statusText;
  },
  (ev) => {
    if (!ambientOn.value || !camOpen.value) return;
    if (ev.kind === "luma_only") {
      void reportCameraAmbientLumaOnly(ev.luma, BRAIN_PORT);
    } else {
      void reportCameraPresenceProbe(camVideo.value, BRAIN_PORT).then((res) => {
        if (typeof res?.luma === "number") ambientWatcher.noteExternalLumaReport(res.luma);
      });
    }
  },
);

function handleMessage(message: ServerToClient): void {
  if (message.type === "vision_config") {
    config.value = message.payload;
    draft.enabled = message.payload.enabled;
    draft.watchEnabled = message.payload.watchEnabled;
    draft.cameraAutoMode = message.payload.cameraAutoMode ?? "ask";
    draft.ambientCameraEnabled = message.payload.ambientCameraEnabled === true;
    draft.ambientCameraScene = message.payload.ambientCameraScene ?? "desk";
    ambientScene.value = draft.ambientCameraScene;
    ambientWatcher.setScene(ambientScene.value);
    draft.provider = message.payload.provider;
    draft.baseUrl = message.payload.baseUrl;
    draft.cloudModel = message.payload.cloudModel;
    draft.localModel = message.payload.localModel;
    draft.chatModel = message.payload.chatModel;
    draft.apiKey = "";
    clearKey.value = false;
    if (camOpen.value) {
      if (draft.ambientCameraEnabled && draft.enabled && !ambientOn.value) {
        startLocalAmbientWatcher();
      } else if ((!draft.ambientCameraEnabled || !draft.enabled) && ambientOn.value) {
        stopAmbient(true, true);
      }
    }
    if (notice.value.startsWith("大脑还没连上")) notice.value = "";
  } else if (message.type === "camera_ambient_status") {
    ambientHost.value = message.payload;
  } else if (message.type === "camera_decisions") {
    cameraDecisions.value = message.payload.items ?? [];
    if (ambientBusyTimer !== null) {
      window.clearTimeout(ambientBusyTimer);
      ambientBusyTimer = null;
    }
    ambientWatcher.setBusy(false);
  } else if (message.type === "camera_ambient_notes") {
    ambientNotes.value = message.payload.items ?? [];
  } else if (message.type === "camera_ambient_note") {
    if (ambientBusyTimer !== null) {
      window.clearTimeout(ambientBusyTimer);
      ambientBusyTimer = null;
    }
    ambientWatcher.setBusy(false);
    ambientNotes.value = [message.payload, ...ambientNotes.value.filter((n) => n.id !== message.payload.id)].slice(0, 20);
  } else if (message.type === "owner_face_status") {
    ownerFaceBusy.value = false;
    ownerFace.value = message.payload;
    if (message.payload.error) notice.value = message.payload.error;
    else if (message.payload.notice) notice.value = message.payload.notice;
  } else if (message.type === "camera_ambient_pull") {
    if (ambientOn.value && camOpen.value) {
      const ok = ambientWatcher.snapNow({
        trigger: message.payload.trigger,
        scene: message.payload.scene,
        cueText: message.payload.cueText,
        mandatory: message.payload.trigger === "command",
      });
      if (ok) ambientStatus.value = `${message.payload.trigger === "command" ? "手表遥控抓拍" : "旁听触发抓拍"}：${message.payload.cueText.slice(0, 20)}`;
    }
  } else if (message.type === "privacy_state") {
    if (message.payload.on && (ambientOn.value || camOpen.value)) {
      stopCamera("隐私模式已开启，眼镜视角预演已立即停止并释放镜头。");
    }
  } else if (message.type === "vision_result") {
    analyzing.value = false;
    if (message.payload.ok && message.payload.result) {
      result.value = message.payload.result;
      notice.value = message.payload.result.sensitive
        ? "分析完成。画面可能含敏感内容，结果仍只作十分钟临时上下文。"
        : "分析完成。这份画面理解已进入十分钟临时上下文。";
    } else {
      notice.value = message.payload.error || "视觉分析失败。";
    }
  } else if (message.type === "vision_capture") {
    capturing.value = false;
    captureCountdown.value = 0;
    if (message.payload.ok && message.payload.imageDataUrl) {
      void imageToPreview(message.payload.imageDataUrl, message.payload.sourceLabel || "鼠标所在屏幕")
        .then(() => { notice.value = "截图已回到本页，确认无误后再点“分析画面”。"; })
        .catch((error) => { notice.value = `截图读取失败：${error instanceof Error ? error.message : String(error)}`; });
    } else {
      notice.value = message.payload.error || "本地截图失败。";
    }
  }
}

async function imageToPreview(source: string, label: string): Promise<void> {
  const image = new Image();
  image.src = source;
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("图片无法读取"));
  });
  const maxWidth = 1600;
  const scale = Math.min(1, maxWidth / Math.max(1, image.naturalWidth));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("浏览器无法创建图片画布");
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  imageDataUrl.value = canvas.toDataURL("image/jpeg", 0.84);
  sourceLabel.value = label;
  fromCamera.value = false;
  result.value = null;
}

function stopAmbient(notifyServer = true, keepConsolePreview = false): void {
  const wasOn = ambientOn.value;
  ambientOn.value = false;
  ambientWatcher.stop();
  ambientStatus.value = "未开启";
  ambientDeltaPct.value = 0;
  ambientCenterDeltaPct.value = 0;
  if (ambientBusyTimer !== null) {
    window.clearTimeout(ambientBusyTimer);
    ambientBusyTimer = null;
  }
  if (ambientHeartbeat !== null) {
    window.clearInterval(ambientHeartbeat);
    ambientHeartbeat = null;
  }
  if (presenceProbeTimer !== null) {
    window.clearInterval(presenceProbeTimer);
    presenceProbeTimer = null;
  }
  if (notifyServer && (wasOn || !keepConsolePreview) && props.connected) {
    emit("send", {
      type: "camera_ambient_state",
      payload: {
        active: false,
        scene: ambientScene.value,
        host: "console",
        consolePreview: keepConsolePreview,
      },
    });
  }
}

function stopCamera(msg?: string, releaseConsoleYield = true): void {
  const wasOpen = camOpen.value || camStarting.value || ambientOn.value;
  stopAmbient(false, !releaseConsoleYield);
  if (camStream) {
    camStream.getTracks().forEach((t) => t.stop());
    camStream = null;
  }
  if (camVideo.value) camVideo.value.srcObject = null;
  camOpen.value = false;
  camStarting.value = false;
  if (releaseConsoleYield && wasOpen && props.connected) {
    emit("send", {
      type: "camera_ambient_state",
      payload: {
        active: false,
        scene: ambientScene.value,
        host: "console",
        consolePreview: false,
      },
    });
  }
  if (msg) notice.value = msg;
}

let presenceProbeTimer: number | null = null;

function startLocalAmbientWatcher(): void {
  if (!camOpen.value || ambientOn.value) return;
  ambientOn.value = true;
  ambientStatus.value = "本页预览中，正在本地监测画面变化…";
  ambientWatcher.start(ambientScene.value);
  send({
    type: "camera_ambient_state",
    payload: { active: true, scene: ambientScene.value, host: "console", consolePreview: true },
  });
  window.setTimeout(() => {
    if (!ambientOn.value || !camOpen.value) return;
    void reportCameraPresenceProbe(camVideo.value, BRAIN_PORT).then((res) => {
      if (typeof res?.luma === "number") ambientWatcher.noteExternalLumaReport(res.luma);
    });
    ambientWatcher.snapNow({ trigger: "periodic_check", scene: ambientScene.value, mandatory: false });
  }, 3000);
  if (presenceProbeTimer) window.clearInterval(presenceProbeTimer);
  presenceProbeTimer = window.setInterval(() => {
    if (ambientOn.value && camOpen.value) {
      void reportCameraPresenceProbe(camVideo.value, BRAIN_PORT).then((res) => {
        if (typeof res?.luma === "number") ambientWatcher.noteExternalLumaReport(res.luma);
      });
    }
  }, 30_000);
  if (ambientHeartbeat) window.clearInterval(ambientHeartbeat);
  ambientHeartbeat = window.setInterval(() => {
    if (ambientOn.value && props.connected) {
      emit("send", {
        type: "camera_ambient_state",
        payload: { active: true, scene: ambientScene.value, host: "console", consolePreview: true },
      });
    }
  }, 60_000);
}

async function toggleAmbientPreview(): Promise<void> {
  if (!props.connected) {
    notice.value = "大脑还没连上，稍等几秒再试。";
    return;
  }
  const nextOn = !ambientEnabled.value;
  if (nextOn && !ready.value) {
    notice.value = "先在右侧配好视觉模型，再开启常驻视觉。";
    return;
  }
  draft.ambientCameraEnabled = nextOn;
  send({
    type: "set_vision_config",
    payload: {
      ambientCameraEnabled: nextOn,
      ambientCameraScene: ambientScene.value,
    },
  });
  if (!nextOn) {
    if (camOpen.value) stopCamera("已关闭常驻视觉并释放摄像头。");
    else notice.value = "已关闭常驻桌前视觉并释放摄像头（重启后也将保持关闭）。";
    return;
  }
  if (camOpen.value) {
    startLocalAmbientWatcher();
    notice.value = "常驻视觉已开启并记住选择：当前由本页预览接管，关闭本页或切换标签页后自动交由桌宠后台持续运行。";
  } else {
    notice.value = "常驻桌前视觉已开启并记住选择：由桌宠主窗口在后台接管摄像头，关闭控制台网页或重启电脑后都会自动保持。";
  }
}

function onAmbientSceneChange(): void {
  draft.ambientCameraScene = ambientScene.value;
  ambientWatcher.setScene(ambientScene.value);
  if (props.connected) {
    send({ type: "set_vision_config", payload: { ambientCameraScene: ambientScene.value } });
    if (ambientOn.value) {
      emit("send", {
        type: "camera_ambient_state",
        payload: { active: true, scene: ambientScene.value, host: "console", consolePreview: true },
      });
    }
  }
  if (ambientScene.value === "desk") {
    notice.value = "已切到桌前/游戏陪伴演练（已保存）：日常坐姿自适应不乱拍，把物品举到镜头中央稳住 1.6 秒立即识别，离座/回座自动感知。";
  }
}

function forceAmbientSnap(): void {
  if (camOpen.value) {
    const ok = ambientWatcher.snapNow({
      trigger: "command",
      scene: ambientScene.value,
      cueText: visionPrompt.value.trim() || undefined,
      mandatory: true,
    });
    if (ok) {
      ambientStatus.value = "正在立即拍照分析…";
      notice.value = "正在立即拍照分析…";
    }
    return;
  }
  if (ambientHost.value.active) {
    send({
      type: "camera_ambient_snap",
      payload: {
        prompt: visionPrompt.value.trim() || undefined,
        scene: ambientScene.value,
      },
    });
    notice.value = "已通知桌宠后台摄像头立刻抓拍一帧（无需打开本页预览）…";
    return;
  }
  notice.value = "请先开启常驻视觉或打开本页摄像头预览，再按强制看一眼。";
}

function onGlobalKeydown(e: KeyboardEvent): void {
  if (!ambientRunningAnywhere.value && !camOpen.value) return;
  if (e.altKey && e.shiftKey && (e.key === "L" || e.key === "l")) {
    e.preventDefault();
    forceAmbientSnap();
  }
}

watch(() => [props.active, props.connected], ([isActive, isConnected]) => {
  if (isActive && isConnected) {
    refresh();
  } else if (isActive === false && camOpen.value) {
    stopCamera();
  }
}, { immediate: true });

onMounted(() => window.addEventListener("keydown", onGlobalKeydown));
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onGlobalKeydown);
  stopCamera();
});
onDeactivated(() => stopCamera());

async function openCamera(deviceId = camDeviceId.value): Promise<void> {
  notice.value = "";
  if (!navigator.mediaDevices?.getUserMedia) {
    notice.value = "当前浏览器不支持摄像头接口，请用新版 Edge 或 Chrome 打开控制台。";
    return;
  }
  const needYieldFromPet = ambientHost.value.host === "pet" || ambientEnabled.value;
  stopCamera(undefined, false);
  camStarting.value = true;
  if (props.connected) {
    emit("send", {
      type: "camera_ambient_state",
      payload: { active: false, scene: ambientScene.value, host: "console", consolePreview: true },
    });
    if (needYieldFromPet) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 420));
    }
  }
  try {
    const videoConstraint: MediaTrackConstraints = deviceId
      ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
      : { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraint, audio: false });
    } catch (firstErr) {
      const firstName = firstErr instanceof DOMException ? firstErr.name : "";
      if (firstName === "NotReadableError" && needYieldFromPet) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 650));
        stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraint, audio: false });
      } else {
        throw firstErr;
      }
    }
    camStream = stream;
    camOpen.value = true;
    await nextTick();
    if (camVideo.value) {
      camVideo.value.srcObject = stream;
      await camVideo.value.play().catch(() => {  });
    }
    const track = stream.getVideoTracks()[0];
    const activeId = track?.getSettings?.().deviceId || deviceId || "";
    try {
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
      camDevices.value = devs;
      if (activeId) camDeviceId.value = activeId;
    } catch {  }
    if (ambientEnabled.value && ready.value) {
      startLocalAmbientWatcher();
      notice.value = "已切到本页实时预览（可直接调角度或录入本人面容）；关闭本页预览或关标签页后会自动交回桌宠后台常驻。";
    } else {
      notice.value = "摄像头仅在本页本地预览（未上传、不录像）。对准后可拍一帧或录入本人面容，拍完即关灯。";
    }
  } catch (error) {
    stopCamera();
    const name = error instanceof DOMException ? error.name : "";
    notice.value = name === "NotAllowedError"
      ? "未授予摄像头权限，没有打开镜头。"
      : name === "NotFoundError"
        ? "没有检测到可用的电脑摄像头。"
        : name === "NotReadableError"
          ? "摄像头正被其他程序占用，请稍后再试。"
          : `打开电脑摄像头失败：${error instanceof Error ? error.message : String(error)}`;
  } finally {
    camStarting.value = false;
  }
}

function snapCamera(analyzeNow = false): void {
  const video = camVideo.value;
  if (!video || !video.videoWidth || !video.videoHeight) {
    notice.value = "摄像头画面还没准备好，稍等半秒再拍。";
    return;
  }
  const maxWidth = 1280;
  const scale = Math.min(1, maxWidth / Math.max(1, video.videoWidth));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) { notice.value = "浏览器无法创建画布。"; return; }
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  const trackLabel = camStream?.getVideoTracks()[0]?.label?.trim();
  imageDataUrl.value = canvas.toDataURL("image/jpeg", 0.84);
  sourceLabel.value = trackLabel ? `电脑摄像头（${trackLabel}·按需单帧）` : "电脑摄像头（按需单帧）";
  fromCamera.value = true;
  result.value = null;
  stopCamera(analyzeNow ? "已拍下一帧并关闭镜头，正在让桌宠看…" : "已拍下一帧并关闭镜头。确认画面无误后再点「分析画面」。");
  if (analyzeNow) analyze();
}

async function capture(): Promise<void> {
  notice.value = "";
  if (!navigator.mediaDevices?.getDisplayMedia) {
    notice.value = "当前浏览器不支持屏幕选择，请用新版 Edge 或 Chrome 打开控制台。";
    return;
  }
  capturing.value = true;
  let stream: MediaStream | null = null;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 1 }, audio: false });
    const track = stream.getVideoTracks()[0];
    sourceLabel.value = track?.label || "用户选择的屏幕或窗口";
    const video = document.createElement("video");
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    if (!video.videoWidth || !video.videoHeight) {
      await new Promise<void>((resolve) => { video.onloadedmetadata = () => resolve(); window.setTimeout(resolve, 1000); });
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const maxWidth = 1600;
    const scale = Math.min(1, maxWidth / Math.max(1, video.videoWidth));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("浏览器无法创建截图画布");
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    imageDataUrl.value = canvas.toDataURL("image/jpeg", 0.84);
    result.value = null;
    notice.value = "画面只在本页预览。确认无误后再点“分析画面”。";
  } catch (error) {
    const name = error instanceof DOMException ? error.name : "";
    notice.value = name === "NotAllowedError" ? "已取消屏幕选择，没有发送任何画面。" : `截图失败：${error instanceof Error ? error.message : String(error)}`;
  } finally {
    stream?.getTracks().forEach((track) => track.stop());
    capturing.value = false;
  }
}

async function captureDesktop(): Promise<void> {
  if (!props.connected) { notice.value = "大脑还没连上，稍等几秒再试。"; return; }
  capturing.value = true;
  for (let second = 3; second >= 1; second -= 1) {
    captureCountdown.value = second;
    notice.value = `${second} 秒后截取鼠标所在屏幕。现在切到目标画面，并把鼠标移到那块屏幕上。`;
    await new Promise<void>((resolve) => window.setTimeout(resolve, 1000));
    if (!capturing.value) return;
  }
  captureCountdown.value = 0;
  notice.value = "正在截取鼠标所在屏幕…";
  send({ type: "vision_capture_screen" });
}

async function importImage(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  if (!/^image\/(?:png|jpeg|webp)$/i.test(file.type)) { notice.value = "请选择 PNG、JPEG 或 WebP 图片。"; return; }
  if (file.size > 20 * 1024 * 1024) { notice.value = "图片超过 20MB，请先缩小。"; return; }
  try {
    const source = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("图片读取失败"));
      reader.readAsDataURL(file);
    });
    await imageToPreview(source, file.name);
    notice.value = "图片只在本页预览。确认无误后再点“分析画面”。";
  } catch (error) {
    notice.value = `图片导入失败：${error instanceof Error ? error.message : String(error)}`;
  }
}

function analyze(): void {
  if (!imageDataUrl.value) return;
  if (!ready.value) { notice.value = "先在右侧填好视觉模型、接口地址和 API Key。"; return; }
  analyzing.value = true;
  notice.value = "正在理解画面…";
  const prompt = visionPrompt.value.trim();
  send({
    type: "vision_analyze",
    payload: {
      imageDataUrl: imageDataUrl.value,
      sourceLabel: sourceLabel.value,
      ...(fromCamera.value ? { camera: true } : {}),
      ...(prompt ? { prompt } : {}),
    },
  });
}

function discardImage(): void {
  imageDataUrl.value = "";
  sourceLabel.value = "";
  fromCamera.value = false;
  result.value = null;
  notice.value = "本页画面已丢弃。";
}

function clearContext(): void {
  send({ type: "clear_vision_context" });
  result.value = null;
  notice.value = "临时画面上下文已清除。";
}

function decisionBadge(action: CameraDecisionView["action"]): string {
  switch (action) {
    case "snap_now": return "自主直拍";
    case "ask_confirm": return "先问再拍";
    case "reuse_recent": return "复用刚拍";
    case "blocked_privacy": return "隐私拦截";
    case "cooldown": return "冷却跳过";
    case "skip_mode_off": return "已关跳过";
    case "ambient_surfaced": return "自动记录";
    case "ambient_ignored": return "已忽略";
    case "ambient_dedup": return "重复已合并";
    case "ambient_busy": return "忙碌跳过";
    default: return "未触发";
  }
}

function triggerBadge(t: CameraAmbientNote["trigger"], mandatory: boolean): string {
  if (mandatory || t === "command") return "手动触发";
  if (t === "slide_flip") return "画面稳定";
  if (t === "speech_cue") return "旁听触发";
  if (t === "periodic_check") return "低频巡检";
  return "凝视抓拍";
}

function ownerMatchLabel(m?: CameraAmbientNote["ownerMatch"], name?: string, labeledAs?: CameraAmbientNote["labeledAs"]): string {
  if (labeledAs === "stranger") return "陌生人（已标记）";
  if (m === "owner") return "本人";
  if (m === "known") return `熟人：${name || "认识的人"} · 防窥`;
  if (m === "other") return "非本人 · 防窥";
  if (m === "unknown") return "未核验";
  return "";
}

function canLabelNoteFace(n: CameraAmbientNote): boolean {
  if (n.scene !== "desk" || n.labeledAs) return false;
  return n.ownerMatch === "other" || (n.ownerMatch === "unknown" && (n.faceCount ?? 0) > 0);
}

function openKnownPicker(noteId: number): void {
  if (labelingNoteId.value === noteId) {
    labelingNoteId.value = null;
    return;
  }
  labelingNoteId.value = noteId;
  labelPersonId.value = 0;
  labelNewName.value = "";
}

function submitLabelStranger(noteId: number): void {
  ownerFaceBusy.value = true;
  labelingNoteId.value = null;
  send({ type: "label_ambient_face", payload: { noteId, action: "stranger" } });
}

function submitLabelOwner(noteId: number): void {
  ownerFaceBusy.value = true;
  labelingNoteId.value = null;
  send({ type: "label_ambient_face", payload: { noteId, action: "owner" } });
}

function submitLabelKnown(noteId: number): void {
  const newName = labelNewName.value.trim();
  const personId = labelPersonId.value > 0 ? labelPersonId.value : undefined;
  if (!personId && !newName) {
    notice.value = "请先从人物库选一位熟人，或直接输入 TA 的称呼。";
    return;
  }
  ownerFaceBusy.value = true;
  labelingNoteId.value = null;
  send({
    type: "label_ambient_face",
    payload: {
      noteId,
      action: "known",
      ...(personId ? { personId } : { newName }),
    },
  });
}

function enrollOwnerFromCamera(): void {
  const video = camVideo.value;
  if (!video || !video.videoWidth || !video.videoHeight) {
    notice.value = "请先打开电脑摄像头或眼镜预演，正对镜头再录入本人特征。";
    return;
  }
  const maxEdge = 960;
  const scale = Math.min(1, maxEdge / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) { notice.value = "浏览器无法创建画布。"; return; }
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.9);
  ownerFaceBusy.value = true;
  notice.value = "正在本机离线提取本人面部特征（绝不上传云端）…";
  send({ type: "enroll_owner_face", payload: { imageDataUrl: dataUrl } });
}

async function enrollOwnerFromFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  if (!/^image\/(?:png|jpeg|webp)$/i.test(file.type)) {
    notice.value = "请选择 PNG、JPEG 或 WebP 正面照。";
    return;
  }
  try {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("照片读取失败"));
      reader.readAsDataURL(file);
    });
    ownerFaceBusy.value = true;
    notice.value = "正在本机离线提取本人面部特征…";
    send({ type: "enroll_owner_face", payload: { imageDataUrl: dataUrl } });
  } catch (error) {
    notice.value = `读取照片失败：${error instanceof Error ? error.message : String(error)}`;
  }
}

function clearOwnerFaceProfile(): void {
  ownerFaceBusy.value = true;
  send({ type: "clear_owner_face" });
}

function fmtDecisionTime(ms: number): string {
  return appHms(ms);
}

function saveConfig(): void {
  send({
    type: "set_vision_config",
    payload: {
      enabled: draft.enabled,
      watchEnabled: draft.watchEnabled,
      cameraAutoMode: draft.cameraAutoMode,
      ambientCameraEnabled: draft.ambientCameraEnabled,
      ambientCameraScene: draft.ambientCameraScene,
      provider: draft.provider,
      baseUrl: draft.baseUrl,
      cloudModel: draft.cloudModel,
      localModel: draft.localModel,
      chatModel: draft.chatModel,
      apiKey: draft.apiKey || undefined,
      clearApiKey: clearKey.value,
    },
  });
  notice.value = "正在保存视觉设置…";
}

defineExpose({ refresh, onConnected, handleMessage, setSubTab });
</script>

<template>
  <div class="at-page vision-page">
    <header class="at-page-head">
      <div class="at-page-title-group">
        
        <h2 class="at-page-title">
          <span class="at-ic-badge accent"><UiIcon name="eye" :size="16" /></span>
          视觉与隔空手势
        </h2>
        <p class="at-page-sub">管理截屏分析、摄像头识物、物品摆放记忆与隔空手势控制；默认关闭，不后台录像或上传人脸</p>
      </div>
      <div class="at-page-actions">
        <span class="at-pill" :class="{ ok: ambientRunningAnywhere }">
          <span class="at-dot"></span>
          {{ ambientRunningAnywhere ? "常驻桌前视觉运行中" : "常驻视觉已关闭" }}
        </span>
        <span class="at-pill" :class="{ ok: ready }">
          <span class="at-dot"></span>
          {{ ready ? "视觉模型就绪" : "等待配置" }}
        </span>
      </div>
    </header>

    <nav class="at-seg" role="tablist">
      <button type="button" class="at-seg-btn" :class="{ on: visionSubTab === 'camera' }" @click="visionSubTab = 'camera'">
        <UiIcon name="eye" :size="13" /> 视觉感知与物品记忆
      </button>
      <button type="button" class="at-seg-btn" :class="{ on: visionSubTab === 'gesture' }" @click="visionSubTab = 'gesture'">
        <UiIcon name="sparkles" :size="13" /> 隔空手势遥控
      </button>
    </nav>

    <div v-if="visionSubTab === 'gesture'">
      <AirGesturePanel section="gesture" />
    </div>

    <div v-show="visionSubTab === 'camera'" class="at-grid-main-side">

      <div class="at-stack">
        <section class="at-card">
          <div class="vision-frame" :class="{ filled: imageDataUrl || camOpen }">
            <template v-if="camOpen">
              <video ref="camVideo" class="vision-video" autoplay playsinline muted></video>
              <span class="cam-live-badge" :class="{ ambient: ambientOn }">
                {{ ambientOn
                  ? (ambientScene === "desk"
                    ? `桌前预演 · 全屏 ${ambientDeltaPct}% / 中央 ${ambientCenterDeltaPct}% · ${ambientStatus}`
                    : `眼镜预演 · 变化 ${ambientDeltaPct}% · ${ambientStatus}`)
                  : "本地预览中（未上传 · 拍完即关灯）" }}
              </span>
            </template>
            <img v-else-if="imageDataUrl" :src="imageDataUrl" alt="待分析的画面" />
            <div v-else class="vision-empty">
              <span class="viewfinder" aria-hidden="true"></span>
              <b>{{ ambientEnabled && ambientHost.active && ambientHost.host === "pet" ? "桌宠后台常驻视觉运行中" : "暂无画面" }}</b>
              <small>{{ ambientEnabled && ambientHost.active && ambientHost.host === "pet"
                ? "关闭本页或重启电脑后自动保持；需要调角度或录入本人面容时点击下方「本页预览」"
                : "开启「常驻桌前视觉」后后台自动保活；也可随时截屏、导入图片或临时开启预览" }}</small>
            </div>
          </div>

          <div class="ambient-host-bar" :class="{ on: ambientEnabled }">
            <span class="ambient-host-pill" :class="{ running: ambientRunningAnywhere, err: !ambientRunningAnywhere && ambientEnabled && !!ambientHost.error }">
              <UiIcon :name="ambientRunningAnywhere ? 'eye' : 'eye-off'" :size="13" />
              {{ camOpen && ambientOn
                ? "本页预览接管中（关闭本页自动交回后台）"
                : ambientEnabled && ambientHost.active && ambientHost.host === "pet"
                  ? "桌宠后台常驻中 · 关页与重启均保持"
                  : ambientEnabled && ambientHost.error
                    ? ambientHost.error
                    : ambientEnabled
                      ? "正在唤醒桌宠后台镜头…"
                      : "常驻视觉未开启" }}
            </span>
            <select v-model="ambientScene" class="cam-select" @change="onAmbientSceneChange">
              <option value="desk">场景：桌前 / 游戏陪伴</option>
              <option value="auto">场景：自动判断</option>
              <option value="classroom">场景：课堂 / 会议解 PPT</option>
              <option value="outing">场景：外出识物</option>
              <option value="social">场景：社交神态</option>
            </select>
            <button v-if="ambientRunningAnywhere && !camOpen" class="cam-mini-btn primary" title="快捷键 Alt+Shift+L" @click="forceAmbientSnap">
              <UiIcon name="zap" :size="12" /> 强制看一眼
            </button>
          </div>

          <div v-if="camOpen" class="cam-bar">
            <select v-if="camDevices.length > 1" v-model="camDeviceId" class="cam-select" @change="openCamera(camDeviceId)">
              <option v-for="(d, idx) in camDevices" :key="d.deviceId" :value="d.deviceId">{{ d.label || `摄像头 ${idx + 1}` }}</option>
            </select>
            <button v-if="ambientOn" class="vision-button primary" title="快捷键 Alt+Shift+L" @click="forceAmbientSnap">
              <UiIcon name="zap" :size="13" /> 强制看一眼 (Alt+Shift+L)
            </button>
            <button v-else class="vision-button primary" @click="snapCamera(true)">
              <UiIcon name="sparkles" :size="13" /> 拍一帧并分析
            </button>
            <button v-if="!ambientOn" class="vision-button" @click="snapCamera(false)">
              <UiIcon name="camera" :size="13" /> 拍一帧并关镜
            </button>
            <button class="vision-button" @click="stopCamera(ambientEnabled ? '已关闭本页预览，桌宠后台将在 1 秒内自动接回常驻镜头。' : '已关闭电脑摄像头。')">
              {{ ambientEnabled ? "交回桌宠后台" : "关闭镜头" }}
            </button>
          </div>

          <p v-if="sourceLabel && !camOpen" class="vision-source" :title="sourceLabel">来源：{{ sourceLabel }}</p>

          <div class="vision-ask-row">
            <input
              v-model="visionPrompt"
              type="text"
              class="vision-ask-input"
              placeholder="可选：附带问题（如「我手里拿的是什么」「纸上的截止时间是几号」）"
              @keydown.enter="camOpen ? snapCamera(true) : analyze()"
            />
          </div>

          <div class="vision-actions">
            <button class="vision-button primary" :disabled="capturing || camStarting" @click="toggleAmbientPreview">
              <UiIcon :name="ambientEnabled ? 'square' : 'camera'" :size="13" />
              {{ ambientEnabled ? "关闭常驻视觉" : "开启常驻桌前视觉" }}
            </button>
            <button class="vision-button" :disabled="capturing || camStarting" @click="camOpen ? stopCamera(ambientEnabled ? '已关闭本页预览，桌宠后台将自动接回。' : '已关闭电脑摄像头。') : openCamera()">
              <UiIcon :name="camOpen ? 'eye-off' : 'eye'" :size="13" />
              {{ camOpen ? "关闭预览" : camStarting ? "打开中…" : "本页预览" }}
            </button>
            <button class="vision-button" :disabled="capturing || camOpen" @click="captureDesktop">
              <UiIcon name="monitor" :size="13" />
              {{ captureCountdown ? `${captureCountdown}s 后截图` : capturing ? "截取中…" : "3 秒后截图" }}
            </button>
            <button class="vision-button" :disabled="capturing || camOpen" @click="capture">系统选窗</button>
            <button class="vision-button" :disabled="camOpen" @click="imageInput?.click()">
              <UiIcon name="upload" :size="13" /> 导入图片
            </button>
            <button class="vision-button" :disabled="!imageDataUrl || analyzing || camOpen" @click="analyze">
              <UiIcon name="sparkles" :size="13" /> {{ analyzing ? "分析中…" : "分析画面" }}
            </button>
            <button v-if="imageDataUrl && !camOpen" class="vision-icon" title="丢弃画面" aria-label="丢弃画面" @click="discardImage">
              <UiIcon name="x" :size="14" />
            </button>
            <input ref="imageInput" class="vision-file" type="file" accept="image/png,image/jpeg,image/webp" @change="importImage" />
          </div>

          <p class="vision-notice">{{ notice || "截图与摄像头画面默认不自动上传、不落盘；隐私模式开启时摄像头会被硬拦截。" }}</p>
        </section>

        <section v-if="result" class="at-card">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="sparkles" :size="15" /> 画面分析结论</h3>
            <span class="at-pill">保留至 {{ expiresLabel }}</span>
          </div>
          <p class="vision-summary">{{ result.summary }}</p>
          <div v-if="result.activity" class="vision-line"><span>正在做</span><p>{{ result.activity }}</p></div>
          <div v-if="result.facts.length" class="vision-line"><span>可确认</span><ul><li v-for="fact in result.facts" :key="fact">{{ fact }}</li></ul></div>
          <div v-if="result.uncertainties.length" class="vision-line uncertain"><span>拿不准</span><ul><li v-for="item in result.uncertainties" :key="item">{{ item }}</li></ul></div>
          <button class="vision-button sm" style="margin-top:10px" @click="clearContext">清除临时上下文</button>
        </section>

        <!-- 无感识别流与自主决策抽屉（独立 Level-1 卡片，内部细线行） -->
        <section class="at-card">
          <details class="vision-drawer">
            <summary class="vision-drawer-head">
              <span class="at-card-title"><UiIcon name="scan" :size="15" /> 自动识别记录</span>
              <div class="vision-drawer-right">
                <span class="at-pill">{{ ambientNotes.length }} 条</span>
                <button class="vision-mini-ic" title="刷新" @click.stop.prevent="send({ type: 'get_camera_ambient_notes' })">
                  <UiIcon name="refresh" :size="13" />
                </button>
              </div>
            </summary>
            <p v-if="!ambientNotes.length" class="at-empty">暂无无感识别卡片，画面变化、语音触发或手动拍照后的记录会显示在这里。</p>
            <div v-else class="at-list" style="margin-top:8px">
              <div v-for="n in ambientNotes" :key="n.id" class="at-row vision-note-row">
                <div class="cam-dec-top">
                  <span class="at-pill" :class="n.mandatory ? 'ok' : 'accent'">{{ triggerBadge(n.trigger, n.mandatory) }}</span>
                  <span v-if="n.ownerMatch && (n.ownerMatch !== 'unknown' || n.scene === 'desk')" class="at-pill" :class="n.ownerMatch === 'owner' ? 'ok' : n.ownerMatch === 'other' ? 'warn' : ''">
                    {{ ownerMatchLabel(n.ownerMatch, n.matchedPersonName, n.labeledAs) }}
                  </span>
                  <span class="at-pill">{{ n.via === "phone" ? "手机" : n.via === "glasses" ? "眼镜" : "电脑" }}</span>
                  <b class="cam-note-title">{{ n.title }}</b>
                  <span class="cam-dec-time at-mono">{{ fmtDecisionTime(n.at) }}</span>
                </div>
                <p class="cam-note-body">{{ n.summary }}</p>
                <small v-if="n.text" class="cam-note-ocr">画面文字：{{ n.text.slice(0, 140) }}{{ n.text.length > 140 ? "…" : "" }}</small>
                <div v-if="canLabelNoteFace(n)" class="cam-note-label-bar">
                  <button class="cam-mini-btn" :disabled="ownerFaceBusy" @click="openKnownPicker(n.id)">
                    {{ labelingNoteId === n.id ? "收起" : "标记为熟人" }}
                  </button>
                  <button class="cam-mini-btn" :disabled="ownerFaceBusy" @click="submitLabelStranger(n.id)">标为陌生人</button>
                  <button v-if="n.frameRef" class="cam-mini-btn" :disabled="ownerFaceBusy" @click="submitLabelOwner(n.id)">其实是本人</button>
                </div>
                <div v-if="labelingNoteId === n.id" class="cam-note-known-picker">
                  <select v-if="ownerFace?.peopleOptions?.length" v-model.number="labelPersonId" class="cam-select">
                    <option :value="0">从人物库选择熟人…</option>
                    <option v-for="p in ownerFace.peopleOptions" :key="p.id" :value="p.id">
                      {{ p.label }}{{ p.hasFace ? "（已有头像）" : "" }}
                    </option>
                  </select>
                  <input v-model="labelNewName" type="text" class="cam-mini-input" placeholder="或输入新熟人称呼" @keydown.enter="submitLabelKnown(n.id)" />
                  <button class="cam-mini-btn primary" :disabled="ownerFaceBusy" @click="submitLabelKnown(n.id)">确认记住</button>
                </div>
              </div>
            </div>
          </details>

          <details class="vision-drawer vision-drawer-sep">
            <summary class="vision-drawer-head">
              <span class="at-card-title"><UiIcon name="camera" :size="15" /> 自主判断拍照记录</span>
              <div class="vision-drawer-right">
                <span class="at-pill">{{ cameraDecisions.length }} 条</span>
                <button class="vision-mini-ic" title="刷新" @click.stop.prevent="send({ type: 'get_camera_decisions' })">
                  <UiIcon name="refresh" :size="13" />
                </button>
              </div>
            </summary>
            <p v-if="!cameraDecisions.length" class="at-empty">暂无触发记录。对话中询问眼前实物时会记录触发或拦截原因。</p>
            <div v-else class="at-list" style="margin-top:8px">
              <div v-for="d in cameraDecisions" :key="d.id" class="at-row vision-note-row">
                <div class="cam-dec-top">
                  <span class="at-pill" :class="d.action === 'snap_now' ? 'ok' : d.action === 'blocked_privacy' ? 'err' : 'accent'">{{ decisionBadge(d.action) }}</span>
                  <span class="at-pill">{{ d.channel === "phone" ? "手机" : d.channel === "glasses" ? "眼镜" : "电脑" }}</span>
                  <span class="cam-dec-time at-mono">{{ fmtDecisionTime(d.at) }}</span>
                </div>
                <p class="cam-dec-quote">「{{ d.userSnippet }}」</p>
                <small class="cam-dec-why">{{ d.reason }}</small>
              </div>
            </div>
          </details>
        </section>

        <!-- 物品摆放记忆台账（摄像头观察 + 随手拍 + 口述/手动补录） -->
        <section class="at-card">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="map-pin" :size="15" /> 物品摆放记忆</h3>
            <div class="vision-drawer-right">
              <span class="at-pill">{{ itemMemoryList.length }} 件</span>
              <button class="vision-mini-ic" title="刷新台账" @click="loadItemMemory">
                <UiIcon name="refresh" :size="13" />
              </button>
            </div>
          </div>
          <p class="at-card-desc">
            桌前镜头、手机随手拍或你口述「把钥匙放玄关抽屉了」都会沉淀到这里，直接问桌宠「我耳机放哪了」即可查询。
          </p>

          <div v-if="itemMemoryPrivacy" class="at-notice warn">
            <UiIcon name="lock" :size="14" />
            <span>隐私模式已开启，物品摆放台账已暂停读取与写入。</span>
          </div>
          <template v-else>
            <div class="item-mem-toolbar">
              <input v-model="itemMemoryQuery" class="cam-mini-input" placeholder="搜索物品或位置（如：耳机 / 抽屉）…" />
            </div>
            <div class="item-mem-add">
              <input v-model="itemDraftName" class="cam-mini-input" placeholder="物品名（如：门禁卡）" @keyup.enter="addItemMemoryManual" />
              <input v-model="itemDraftLoc" class="cam-mini-input" placeholder="放哪了（如：书桌右侧笔筒旁）" @keyup.enter="addItemMemoryManual" />
              <button class="vision-button sm primary" :disabled="itemDraftBusy || !itemDraftName.trim() || !itemDraftLoc.trim()" @click="addItemMemoryManual">
                <UiIcon name="plus" :size="12" /> 记一下
              </button>
            </div>
            <p v-if="itemDraftMsg" class="vision-notice" style="margin:6px 0 4px">{{ itemDraftMsg }}</p>

            <p v-if="!filteredItemMemory.length" class="at-empty">暂无匹配的物品摆放记录。</p>
            <div v-else class="at-list" style="margin-top:6px">
              <div v-for="rec in filteredItemMemory" :key="rec.id" class="at-row item-mem-row">
                <img
                  v-if="rec.thumbFile"
                  class="item-mem-thumb"
                  :src="`http://127.0.0.1:${BRAIN_PORT}/api/item-memory/thumb/${rec.id}`"
                  :alt="rec.item"
                  loading="lazy"
                />
                <div class="item-mem-copy">
                  <div class="cam-dec-top">
                    <strong class="cam-note-title">{{ rec.item }}</strong>
                    <span class="at-pill accent">{{ rec.location }}</span>
                    <span class="at-pill">{{ itemSourceLabel(rec.source) }}</span>
                    <span class="cam-dec-time at-mono">{{ fmtDecisionTime(rec.seenAt) }}</span>
                  </div>
                  <small v-if="rec.history.length" class="cam-note-ocr">
                    此前位置：{{ rec.history.map((h) => h.location).join(" ← ") }}
                  </small>
                  <small v-else-if="rec.note" class="cam-note-ocr">{{ rec.note }}</small>
                </div>
                <button class="vision-mini-ic" title="忘掉这条记录" @click="removeItemMemory(rec.id)">
                  <UiIcon name="trash" :size="13" />
                </button>
              </div>
            </div>
          </template>
        </section>
      </div>

      <!-- 右栏：离线身份核验 + 视觉模型配置 -->
      <aside class="at-stack">
        <section class="at-card">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="shield" :size="15" /> 本机离线身份核验</h3>
            <span class="at-pill" :class="{ ok: ownerFace?.enrolled }">
              {{ ownerFace?.enrolled ? `本人 ${ownerFace.sampleCount}/5` : "未录入" }}
            </span>
          </div>
          <p class="vision-side-desc">
            {{ ownerFace?.modelReady === false
              ? (ownerFace.modelHint || "本机人脸识别模型未就绪，视觉仅报告客观画面。")
              : `100% 本机离线比对（人物库已对接 ${ownerFace?.knownFaceCount ?? 0} 位熟人）。非本人坐桌前时自动静默防窥，绝不上传云端。` }}
          </p>
          <div class="owner-face-actions">
            <button class="vision-button sm" :disabled="ownerFaceBusy || !camOpen || ownerFace?.modelReady === false" @click="enrollOwnerFromCamera">
              <UiIcon :name="ownerFace?.enrolled ? 'plus' : 'camera'" :size="13" />
              {{ ownerFaceBusy ? "处理中…" : (ownerFace?.enrolled ? "追加镜头样本" : "录入镜头为本人") }}
            </button>
            <button class="vision-button sm" :disabled="ownerFaceBusy || ownerFace?.modelReady === false" @click="ownerFaceInput?.click()">
              导入正面照
            </button>
            <button v-if="ownerFace?.enrolled" class="vision-button sm danger" :disabled="ownerFaceBusy" @click="clearOwnerFaceProfile">
              清除
            </button>
            <input ref="ownerFaceInput" class="vision-file" type="file" accept="image/png,image/jpeg,image/webp" @change="enrollOwnerFromFile" />
          </div>
        </section>

        <section class="at-card vision-config-card">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="sliders" :size="15" /> 视觉模型与策略</h3>
            <button class="vision-mini-ic" title="刷新配置" @click="refresh"><UiIcon name="refresh" :size="13" /></button>
          </div>

          <label class="vision-toggle"><input v-model="draft.enabled" type="checkbox" /> 启用画面分析</label>

          <div class="vision-src">
            <span class="vision-src-title">自主拍照策略</span>
            <label class="vision-src-opt" :class="{ on: draft.cameraAutoMode === 'ask' }">
              <input v-model="draft.cameraAutoMode" type="radio" value="ask" />
              <b>先征求再拍（默认）</b><i>需要看现实画面时先询问或推送确认按钮</i>
            </label>
            <label class="vision-src-opt" :class="{ on: draft.cameraAutoMode === 'auto' }">
              <input v-model="draft.cameraAutoMode" type="radio" value="auto" />
              <b>直拍体验</b><i>明确询问眼前实物时直拍 1 帧并关灯（旁人/隐私自动拦截）</i>
            </label>
            <label class="vision-src-opt" :class="{ on: draft.cameraAutoMode === 'off' }">
              <input v-model="draft.cameraAutoMode" type="radio" value="off" />
              <b>仅手动触发</b><i>对话中永不主动请求摄像头</i>
            </label>
          </div>

          <label class="vision-toggle" :class="{ dim: !draft.enabled }">
            <input v-model="draft.watchEnabled" type="checkbox" :disabled="!draft.enabled" /> 定期低频看屏（10 分钟自动过期）
          </label>
          <p class="vision-watch-note">
            仅在屏幕实质变化且空闲时低频截取，绝不写入长期记忆。
          </p>

          <div class="vision-src">
            <span class="vision-src-title">识图引擎</span>
            <label class="vision-src-opt" :class="{ on: draft.provider === 'local' }">
              <input v-model="draft.provider" type="radio" value="local" />
              <b>本机模型</b><i>免费，画面不出本机</i>
            </label>
            <label class="vision-src-opt" :class="{ on: draft.provider === 'chat' }">
              <input v-model="draft.provider" type="radio" value="chat" />
              <b>复用对话模型</b><i>共用对话 Key，需支持图片输入</i>
            </label>
            <label class="vision-src-opt" :class="{ on: draft.provider === 'cloud' }">
              <input v-model="draft.provider" type="radio" value="cloud" />
              <b>独立云端接口</b><i>自定义 OpenAI 兼容视觉接口</i>
            </label>
          </div>

          <template v-if="draft.provider === 'local'">
            <label class="vision-field"><span>本机模型名</span><input v-model="draft.localModel" placeholder="qwen3.5:2b" /></label>
          </template>
          <template v-else-if="draft.provider === 'chat'">
            <label class="vision-field"><span>模型名称</span><input v-model="draft.chatModel" :placeholder="config?.chatDefaultModel || '留空复用对话模型'" /></label>
            <p class="vision-watch-note">{{ config?.chatKeySet ? `复用 ${config.chatBaseUrl}` : "对话 API Key 尚未配置。" }}</p>
          </template>
          <template v-else>
            <label class="vision-field"><span>接口地址</span><input v-model="draft.baseUrl" placeholder="https://api.openai.com/v1" /></label>
            <label class="vision-field"><span>模型名称</span><input v-model="draft.cloudModel" placeholder="支持图片输入的模型名" /></label>
            <label class="vision-field"><span>API Key</span><input v-model="draft.apiKey" type="password" :placeholder="config?.apiKeySet ? '已保存，留空保持不变' : '仅存本机'" /></label>
            <label v-if="config?.apiKeySet" class="vision-remove-key"><input v-model="clearKey" type="checkbox" /> 删除已保存的 Key</label>
          </template>

          <button class="vision-button primary" style="width:100%;justify-content:center" @click="saveConfig">保存视觉设置</button>
        </section>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.vision-frame { position: relative; width: 100%; aspect-ratio: 16 / 9; overflow: hidden; border-radius: 11px; border: 1px solid var(--border-subtle); background: #0c0e13; }
.vision-frame::before, .vision-frame::after { content: ""; position: absolute; z-index: 2; inset: 12px; pointer-events: none; border-color: color-mix(in srgb, var(--accent) 60%, transparent); }
.vision-frame::before { border-left: 1px solid; border-top: 1px solid; width: 22px; height: 22px; }
.vision-frame::after { left: auto; top: auto; border-right: 1px solid; border-bottom: 1px solid; width: 22px; height: 22px; }
.vision-frame img, .vision-video { width: 100%; height: 100%; display: block; object-fit: contain; background: #080a0e; }
.cam-live-badge { position: absolute; left: 12px; top: 12px; z-index: 3; max-width: calc(100% - 24px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 3px 10px; border-radius: 999px; background: rgba(180, 42, 42, 0.88); color: #fff; font-size: 0.72rem; }
.cam-live-badge.ambient { background: rgba(34, 128, 114, 0.92); }
.vision-empty { height: 100%; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 7px; color: #e2dfd8; text-align: center; padding: 20px; }
.vision-empty b { font-size: 0.9rem; font-weight: 600; }
.vision-empty small { color: rgba(242,240,236,0.62); font-size: 0.75rem; max-width: 300px; line-height: 1.5; }
.viewfinder { width: 36px; height: 24px; border: 1px solid color-mix(in srgb, var(--accent) 70%, transparent); margin-bottom: 4px; position: relative; border-radius: 3px; }
.viewfinder::after { content: ""; position: absolute; width: 5px; height: 5px; border-radius: 50%; background: var(--accent); left: 50%; top: 50%; transform: translate(-50%,-50%); }

.ambient-host-bar {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border-subtle);
}
.ambient-host-pill { display: inline-flex; align-items: center; gap: 6px; font-size: 0.78rem; color: var(--text-secondary); margin-right: auto; }
.ambient-host-pill.running { color: var(--status-ok); font-weight: 600; }
.ambient-host-pill.err { color: var(--status-err); }
.cam-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 10px; }
.cam-select { border: 1px solid var(--border-subtle); border-radius: 9px; background: var(--bg-input); color: var(--text-primary); padding: 6px 10px; font: inherit; font-size: 0.78rem; max-width: 220px; }
.vision-source { margin: 8px 0 0; color: var(--text-muted); font-size: 0.74rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vision-ask-row { margin-top: 10px; }
.vision-ask-input { width: 100%; border: 1px solid var(--border-subtle); border-radius: 9px; background: var(--bg-input); color: var(--text-primary); padding: 8px 11px; font: inherit; font-size: 0.8rem; }
.vision-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; margin-top: 10px; }
.vision-button, .vision-icon, .cam-mini-btn {
  display: inline-flex; align-items: center; gap: 5px;
  border: 1px solid var(--border-subtle); background: var(--bg-elevated); color: var(--text-primary);
  cursor: pointer; font: inherit; border-radius: 9px; padding: 7px 12px; font-size: 0.78rem; font-weight: 550;
  transition: background 0.15s, border-color 0.15s;
}
.vision-button.sm, .cam-mini-btn { padding: 5px 10px; font-size: 0.74rem; }
.vision-button.primary, .cam-mini-btn.primary { background: var(--cta-bg); color: var(--cta-ink); border-color: transparent; font-weight: 600; }
.vision-button.danger { color: var(--status-err); border-color: color-mix(in srgb, var(--status-err) 30%, transparent); }
.vision-button:hover:not(:disabled), .cam-mini-btn:hover:not(:disabled), .vision-icon:hover { background: var(--bg-hover); border-color: var(--border-strong); }
.vision-button:disabled, .cam-mini-btn:disabled { opacity: 0.45; cursor: default; }
.vision-icon { margin-left: auto; width: 32px; height: 32px; padding: 0; justify-content: center; }
.vision-file { display: none; }
.vision-notice { min-height: 18px; margin: 10px 0 0; color: var(--text-muted); font-size: 0.76rem; line-height: 1.5; }

.vision-summary { margin: 0 0 10px; color: var(--text-primary); font-size: 0.86rem; line-height: 1.58; }
.vision-line { display: grid; grid-template-columns: 56px 1fr; gap: 10px; margin: 7px 0; }
.vision-line > span { color: var(--accent); font-size: 0.74rem; padding-top: 2px; font-weight: 600; }
.vision-line p, .vision-line ul { margin: 0; color: var(--text-secondary); font-size: 0.8rem; line-height: 1.55; }
.vision-line ul { padding-left: 17px; }
.vision-line.uncertain > span { color: var(--status-warn); }

.vision-drawer-sep { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border-subtle); }
.vision-drawer-head { display: flex; justify-content: space-between; align-items: center; cursor: pointer; list-style: none; user-select: none; }
.vision-drawer-head::-webkit-details-marker { display: none; }
.vision-drawer-right { display: inline-flex; align-items: center; gap: 8px; }
.vision-mini-ic { border: 1px solid var(--border-subtle); background: var(--bg-elevated); color: var(--text-secondary); width: 28px; height: 28px; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
.vision-mini-ic:hover { background: var(--bg-hover); color: var(--text-primary); }

.vision-note-row { flex-direction: column; align-items: stretch; gap: 5px; padding: 11px 2px; }
.cam-dec-top { display: flex; align-items: center; gap: 7px; font-size: 0.75rem; color: var(--text-muted); flex-wrap: wrap; }
.cam-dec-time { margin-left: auto; font-size: 0.72rem; }
.cam-note-title { color: var(--text-primary); font-size: 0.82rem; font-weight: 600; }
.cam-note-body { margin: 2px 0; font-size: 0.8rem; color: var(--text-secondary); line-height: 1.5; white-space: pre-wrap; }
.cam-note-ocr { display: block; color: var(--text-muted); font-size: 0.73rem; line-height: 1.45; }
.cam-note-label-bar, .cam-note-known-picker { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 4px; }
.cam-mini-input { flex: 1; min-width: 140px; border: 1px solid var(--border-subtle); border-radius: 8px; background: var(--bg-input); color: var(--text-primary); padding: 5px 9px; font: inherit; font-size: 0.75rem; }
.cam-dec-quote { margin: 2px 0; font-size: 0.81rem; color: var(--text-primary); }
.cam-dec-why { color: var(--text-muted); font-size: 0.74rem; line-height: 1.45; }

.vision-side-desc { margin: 0 0 12px; color: var(--text-secondary); font-size: 0.78rem; line-height: 1.55; }
.owner-face-actions { display: flex; flex-wrap: wrap; gap: 7px; }

.vision-config-card { display: flex; flex-direction: column; gap: 12px; }
.vision-toggle, .vision-remove-key { display: flex; align-items: center; gap: 7px; color: var(--text-primary); font-size: 0.8rem; cursor: pointer; }
.vision-toggle.dim { opacity: 0.45; }
.vision-remove-key { color: var(--status-err); }
.vision-watch-note { margin: -6px 0 0; color: var(--text-muted); font-size: 0.74rem; line-height: 1.5; }
.vision-src { display: flex; flex-direction: column; gap: 6px; }
.vision-src-title { color: var(--text-muted); font-size: 0.73rem; font-weight: 600; letter-spacing: 0.03em; }
.vision-src-opt {
  display: grid; grid-template-columns: auto 1fr; column-gap: 7px; align-items: baseline;
  border: 1px solid var(--border-subtle); background: var(--bg-elevated); border-radius: 10px; padding: 8px 10px; cursor: pointer;
}
.vision-src-opt.on { border-color: var(--accent-border); background: var(--accent-soft); }
.vision-src-opt b { font-size: 0.79rem; font-weight: 600; color: var(--text-primary); }
.vision-src-opt i { grid-column: 2; color: var(--text-muted); font-size: 0.72rem; font-style: normal; line-height: 1.45; }
.vision-field { display: flex; flex-direction: column; gap: 5px; }
.vision-field span { color: var(--text-secondary); font-size: 0.75rem; }
.vision-field input { width: 100%; border: 1px solid var(--border-subtle); border-radius: 9px; background: var(--bg-input); color: var(--text-primary); padding: 7px 10px; font: inherit; font-size: 0.8rem; }
.item-mem-toolbar { margin-bottom: 8px; display: flex; }
.item-mem-add { display: flex; gap: 7px; flex-wrap: wrap; align-items: center; }
.item-mem-row { align-items: center; gap: 10px; padding: 10px 2px; }
.item-mem-thumb { width: 46px; height: 46px; border-radius: 8px; object-fit: cover; border: 1px solid var(--border-subtle); flex-shrink: 0; background: var(--bg-elevated); }
.item-mem-copy { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
</style>
