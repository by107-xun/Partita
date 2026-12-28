import type { ActionExecutionEventPayload, ActionExecutionEventType } from "../behavior/ActionLifecycle";
import type { ActivityState, AttentionState, BehaviorDecisionSource, BehaviorIntent, OngoingView } from "../behavior/BehaviorTypes";
import type { SemanticAction } from "../behavior/SemanticAction";
import type { AmbientSensorSource, CameraAmbientScene, CameraAmbientTriggerKind } from "../cameraAmbientLogic";
import type { RuntimeCloudSplitStatus } from "../cloudProtocol";
import type { AssetControlProfile, CapabilityManifest } from "../embodiment/AssetCapabilities";
import type { PhoneBluetoothKind, PhoneHealthActivityState, PhoneHealthLightEnv, PhoneHealthMotionHint, PhoneHealthStressLevel } from "./lifeDevices";

export type { RuntimeCloudSplitStatus };
export type { AmbientSensorSource, CameraAmbientScene, CameraAmbientTriggerKind };

export interface ClientHello {
  type: "client_hello";
  payload: {
    role: "pet" | "admin";
    caps?: string[];
    identity?: {
      userId?: string;
      companionId?: string;
      conversationId?: string;
      deviceId?: string;
      encounterId?: string;
    };
  };
}

export interface GivenImage {
  dataUrl: string;
  label?: string;
}

export const MAX_GIVEN_IMAGE_BYTES = 8 * 1024 * 1024;
export const GIVEN_IMAGE_MAX_EDGE = 1600;

export interface GivenFile {
  path: string;
  name?: string;
}

export interface UserMessage {
  type: "user_message";
  payload: {
    text: string;
    image?: GivenImage;
    file?: GivenFile;
    sticker?: { file: string; meaning?: string };
  };
}

export interface SetVoiceMessage {
  type: "set_voice";
  payload: { voiceId: string };
}

export interface SpeechStart {
  type: "speech_start";
}

export interface SpeechEnd {
  type: "speech_end";
}

export interface AvatarTouch {
  type: "avatar_touch";
  payload: { region?: "head" | "cheek" | "body" | "hand"; intensity?: number; capturedAt?: number };
}

export interface AvatarCapabilityReportPayload {
  modelId: string;
  bodyKind: "live2d" | "sprite" | "vrm" | "gltf" | "pmx";
  expressions?: string[];
  animations?: string[];
  states?: string[];
  capabilityManifest?: CapabilityManifest;
  animationProfiles?: AssetControlProfile[];
  loadMs?: number;
  idleBase?: {
    clip: string;
    durationSec: number;
    source: "library" | "procedural" | "none";
    poolSize?: number;
  };
}

export interface AvatarBodyWarningPayload {
  modelId: string;
  bone: string;
  degrees: number;
  context: string;
}
export interface AvatarBodyWarning {
  type: "avatar_body_warning";
  payload: AvatarBodyWarningPayload;
}

export interface AvatarCapabilities {
  type: "avatar_capabilities";
  payload: AvatarCapabilityReportPayload;
}

export interface AvatarActionLifecycle {
  type: "avatar_action_lifecycle";
  payload: ActionExecutionEventPayload & { eventType: ActionExecutionEventType; capturedAt?: number };
}

export interface SetName {
  type: "set_name";
  payload: { name: string };
}

export interface SetListen {
  type: "set_listen";
  payload: { on: boolean };
}

export interface EnrollStart {
  type: "enroll_start";
}

export interface EnrollEnd {
  type: "enroll_end";
}

export interface SetOwnerOnly {
  type: "set_owner_only";
  payload: { on: boolean };
}

export interface EnvActivity {
  type: "env_activity";
  payload: { app: string; title: string; idleSec: number; fullscreen?: boolean; keys?: number };
}
export interface EnvWindowsMsg {
  type: "env_windows";
  payload: { windows: { app: string; title: string; minimized: boolean }[] };
}

export interface SetPrivacy {
  type: "set_privacy";
  payload: { on: boolean };
}

export const VOICES = [
  { id: "zh-CN-XiaoxiaoNeural", label: "晓晓 女声" },
  { id: "zh-CN-XiaoyiNeural", label: "晓伊 软妹" },
  { id: "zh-CN-YunxiNeural", label: "云溪 男声" },
  { id: "zh-CN-YunyangNeural", label: "云扬 男声" },
  { id: "zh-CN-liaoning-XiaobeiNeural", label: "晓北 东北" },
] as const;

export type EmotionKey = "happy" | "surprised" | "curious" | "sad" | "neutral";
export const TTS_REF_SLOTS = ["default", "happy", "surprised", "curious", "sad", "neutral"] as const;
export type TtsRefSlot = (typeof TTS_REF_SLOTS)[number];
export const TTS_REF_SLOT_LABELS: Record<TtsRefSlot, string> = {
  default: "默认（兜底）", happy: "开心", surprised: "惊讶", curious: "疑惑/好奇", sad: "难过", neutral: "平静",
};
export interface SovitsRef {
  audioPath: string;
  promptText: string;
  promptLang: string;
}
export interface SovitsConfig {
  baseUrl: string;
  textLang: string;
  speed: number;
  refs: Partial<Record<TtsRefSlot, SovitsRef>>;
  gptWeights?: string;
  sovitsWeights?: string;
  streamingMode?: 0 | 1 | 2 | 3;
}
export type CloudTtsProvider = "mimo" | "siliconflow";
export interface CloudTtsConfig {
  provider: CloudTtsProvider;
  timeoutSec: number;
}
export type TtsEngine = "msedge" | "gptsovits" | "cloud" | "local_onnx";
export interface LocalOpenAiTtsConfig {
  enabled: boolean;
  baseUrl: string;
  model: string;
  voice: string;
  speed: number;
  timeoutSec: number;
  passRefAudio: boolean;
}
export interface TtsConfig {
  engine: TtsEngine;
  voice: string;
  sovits: SovitsConfig;
  cloud: CloudTtsConfig;
  localOpenAi?: LocalOpenAiTtsConfig;
}

export interface GetTtsConfig { type: "get_tts_config"; }
export interface SetTtsEngine { type: "set_tts_engine"; payload: { engine: TtsEngine }; }
export interface SetTtsCloud { type: "set_tts_cloud"; payload: { provider?: CloudTtsProvider; timeoutSec?: number }; }
export interface SetTtsSovits { type: "set_tts_sovits"; payload: { baseUrl?: string; textLang?: string; speed?: number; streamingMode?: number }; }
export interface SetTtsLocalOpenAi { type: "set_tts_local_openai"; payload: Partial<LocalOpenAiTtsConfig>; }
export interface SetTtsRef {
  type: "set_tts_ref";
  payload: { slot: TtsRefSlot; clear?: boolean; promptText?: string; promptLang?: string; audioB64?: string; audioName?: string };
}
export interface TtsHealthReq { type: "tts_health"; }
export interface TtsPreviewReq { type: "tts_preview"; payload: { text?: string; emotion?: EmotionKey }; }

export interface TtsConfigMsg { type: "tts_config"; payload: { config: TtsConfig; cloudKeys: Record<CloudTtsProvider, boolean> }; }
export interface TtsHealthResult { type: "tts_health_result"; payload: { ok: boolean; detail: string }; }
export interface TtsPreviewResult { type: "tts_preview_result"; payload: { dataB64: string; format: string }; }

export interface AudioStreamStart { type: "audio_stream_start"; payload: { sid: number; sampleRate: number } }
export interface AudioStreamChunk { type: "audio_stream_chunk"; payload: { sid: number; dataB64: string } }
export interface AudioStreamEnd { type: "audio_stream_end"; payload: { sid: number } }

export type SovitsInstallState =
  | "not_installed"
  | "downloading"
  | "extracting"
  | "installed"
  | "starting"
  | "running"
  | "error";
export interface SovitsStatus {
  state: SovitsInstallState;
  progress?: number;
  downloadedMB?: number;
  totalMB?: number;
  detail?: string;
  version?: string;
}
export interface SovitsStatusMsg { type: "sovits_status"; payload: SovitsStatus; }

export interface GetSovitsStatus { type: "get_sovits_status"; }
export interface SovitsInstall { type: "sovits_install"; }
export interface SovitsCancelInstall { type: "sovits_cancel_install"; }
export interface SovitsStart { type: "sovits_start"; }
export interface SovitsStop { type: "sovits_stop"; }
export interface SovitsUninstall { type: "sovits_uninstall"; }

export interface GetSovitsModels { type: "get_sovits_models"; }
export interface SovitsModelsMsg { type: "sovits_models"; payload: { dir: string; gpt: string[]; sovits: string[] }; }
export interface SetSovitsWeights { type: "set_sovits_weights"; payload: { gpt: string; sovits: string }; }
export interface OpenSovitsModelsDir { type: "open_sovits_models_dir"; }

export interface AvatarAssetsMsg {
  type: "avatar_assets";
  payload: {
    modelId: string;
    expressions: { name: string; params: { id: string; value: number }[] }[];
    motions: { name: string; group?: string; moved?: { id: string; peak: number }[] }[];
  };
}

export interface MotionLibraryChangedMsg {
  type: "motion_library_changed";
  payload: { format: "fbx" | "vrma" | "vmd"; originalFileName: string };
}
export interface AvatarMapMsg {
  type: "avatar_map";
  payload: {
    modelId: string;
    items: { name: string; kind: "emotion" | "idle" | "tap" | "action" | "other" | "toggle"; emotion?: string; intensity?: EmotionIntensityLayer; triggers?: string[]; pair?: string }[];
  };
}
export type AvatarAssetKind = "emotion" | "idle" | "tap" | "action" | "other" | "toggle";
export type EmotionIntensityLayer = "low" | "mid" | "high";
export interface AvatarAssetMapEntry {
  kind?: AvatarAssetKind; emotion?: string; intensity?: EmotionIntensityLayer;
  triggers?: string[]; pair?: string; semantic?: SemanticAction[];
  faces?: string[];
}

export interface AssistantChunk {
  type: "assistant_chunk";
  payload: { text: string; done: boolean; replace?: boolean };
}

export interface AudioChunk {
  type: "audio";
  payload: { dataB64: string; format: string };
}

export interface EmotionCommand {
  type: "emotion";
  payload: { emotion: string; intensity: number; mix?: Record<string, number> };
}

export interface MoodUpdate {
  type: "mood";
  payload: { value: number };
}

export interface EnergyUpdate {
  type: "energy";
  payload: { value: number };
}

export interface OwnerFocusMsg {
  type: "owner_focus";
  payload: { focus: number | null };
}

export interface ActionCommand {
  type: "action";
  payload: { name: string };
}

export interface ActionDecisionLog {
  id: number;
  at: string;
  text: string;
  emotion: string;
  mix: Record<string, number>;
  action?: string;
  accepted: boolean;
  reason: "sent" | "cooldown" | "none";
  cooldownLeftSec?: number;
  cooldownSec: number;
  poolSize: number;
}
export interface GetActionLogs { type: "get_action_logs"; }
export interface ActionLogsMsg { type: "action_logs"; payload: { items: ActionDecisionLog[] }; }
export interface ActionLogMsg { type: "action_log"; payload: ActionDecisionLog; }

export type ContinuityMode = "none" | "follow_live" | "play_along" | "listen_along" | "relationship_context" | "task_watch";

export type RuntimeBehaviorChannel = "attention" | "gaze" | "expression" | "posture" | "gesture" | "speech" | "spatial";

export type RuntimeAvatarBodyKind = "live2d" | "sprite" | "vrm" | "gltf" | "pmx" | "unknown";
export type RuntimeAvatarCapabilitySupport = "native" | "mapped" | "procedural" | "fallback" | "unsupported";

export interface RuntimeAvatarCapabilityProfile {
  schemaVersion: 1;
  modelId: string;
  bodyKind: RuntimeAvatarBodyKind;
  generatedAt: number;
  channels: Record<RuntimeBehaviorChannel, { support: RuntimeAvatarCapabilitySupport; reason: string }>;
  capabilityManifest?: CapabilityManifest;
  resources: Array<{
    name: string;
    kind: AvatarAssetKind;
    emotion?: string;
    intensity?: EmotionIntensityLayer;
    triggers?: string[];
    pair?: string;
    semantic?: SemanticAction[];
    provenance?: "builtin" | "ai_classified" | "user_mapped" | "procedural";
    controlProfile?: AssetControlProfile;
    executable: boolean;
  }>;
}

export interface RuntimeAvatarPlanChannel {
  status: "resolved" | "fallback" | "unsupported" | "noop";
  operation: string;
  target: string;
  resourceName?: string;
  reason: string[];
}

export interface RuntimeAvatarAdapterPlan {
  schemaVersion: 1;
  mode: "dark";
  generatedAt: string;
  intentId: string;
  modelId: string;
  bodyKind: RuntimeAvatarBodyKind;
  profile: RuntimeAvatarCapabilityProfile;
  channels: Record<RuntimeBehaviorChannel, RuntimeAvatarPlanChannel>;
}

export interface RuntimeBehaviorStatus {
  mode: "dark";
  trigger: string;
  conversationId: string;
  generatedAt: string;
  stateRevision: number;
  activity: ActivityState;
  attention: AttentionState;
  ongoing?: OngoingView;
  activeAccents: Array<{ id: string; kind: string; expiresAt: number; sourceEventId?: string }>;
  intent?: BehaviorIntent;
  avatarPlan?: RuntimeAvatarAdapterPlan;
  channels: Record<RuntimeBehaviorChannel, {
    priority: number;
    source: BehaviorDecisionSource;
    reason: string[];
    expiresAt?: number;
  } | null>;
}

export interface RuntimePerceptionStatus {
  presence: { state: "active" | "idle" | "unknown"; source: string; why: string };
  activeDevice: "电脑" | "手机" | "电脑+手机" | "unknown";
  activity: string;
  scene: string;
  situation: string;
  whereSource: string;
  nearbyCount: number;
  groupMode: boolean;
  sourceSummary: { fresh: number; stale: number; unknown: number; paused: number };
  sources: {
    id: string;
    name: string;
    device: string;
    shapes: string[];
    cloudPolicy: string;
    state: "fresh" | "stale" | "unknown" | "paused_privacy";
    ageSec: number | null;
    detail: string;
  }[];
}

export interface RuntimeStatus {
  now: string;
  uptimeSec: number;
  clients: number;
  logFile: string;
  clock?: RuntimeClockHealth;
  timezone?: TimezoneStateView;
  proactive: {
    enabled: boolean;
    intervalMin: number;
    maxMisses: number;
    misses: number;
    lastUserAt: string;
    lastProactiveAt: string;
    nextAt: string;
    waitSec: number;
    state: "off" | "stopped" | "waiting" | "ready";
  };
  innerThought: {
    enabled: boolean;
    intervalMin: number;
    maxPerIdle: number;
    countThisIdle: number;
    lastAt: string;
    waitSec: number;
    state: "off" | "capped" | "waiting" | "ready";
  };
  action: {
    cooldownSec: number;
    cooldownLeftSec: number;
    poolSize: number;
    pickPoolSize: number;
    lastActionAt: string;
  };
  environment: {
    category: string;
    title: string;
    fresh: boolean;
    idleSec: number;
    updatedAt: string;
  };
  continuity: {
    mode: ContinuityMode;
    focus: string;
    rules: string;
    ageSec: number;
    state: "none" | "active" | "stale";
    updatedAt: string;
  };
  avatar: {
    current: string;
    importedCount: number;
  };
  behavior: RuntimeBehaviorStatus | null;
  perception?: RuntimePerceptionStatus;
  devices?: RuntimeDevicesStatus;
  cloudSplit?: RuntimeCloudSplitStatus;
  scheduler?: RuntimeSchedulerView;
  stateStore?: { totalKeys: number; namespaces: string[] };
}

export interface RuntimeSchedulerTaskView {
  id: string;
  label: string;
  intervalMs: number;
  running: boolean;
  runs: number;
  errors: number;
  lastRunAt?: number;
  lastDurationMs: number;
  maxDurationMs: number;
  nextRunInSec: number;
  lastError?: string;
}

export interface RuntimeSchedulerView {
  running: boolean;
  startedAt?: number;
  taskCount: number;
  totalRuns: number;
  totalErrors: number;
  tasks: RuntimeSchedulerTaskView[];
}

export interface RuntimeDeviceCardView {
  id: string;
  name: string;
  category: "pc" | "phone" | "wearable" | "glasses" | "camera" | "iot";
  state: "online" | "standby" | "offline" | "unpaired";
  via?: string;
  detail: string;
  powerTier: 1 | 2 | 3 | 4;
  pairing: "local" | "phone_envelope" | "mcp" | "external_script" | "none";
  reachability: "local_pc" | "lan_or_relay" | "vendor_cloud" | "home_hub";
  sources: string[];
  deliveryChannels: string[];
  replyModes: string[];
  supportsAmbient: boolean;
  readActions: number;
  writeActions: number;
  hardFloorActions: number;
  presenceHow: string;
  lastAt: number;
}

export interface RuntimeOutboxEntryView {
  id: string;
  kind: "due_reminder" | "ask_decision" | "inform" | "chitchat";
  title: string;
  status: "queued" | "sent" | "delivered" | "acked" | "deferred_brief" | "expired" | "suppressed";
  targetDevice?: string;
  targetChannel?: string;
  createdAt: number;
  deliveredAt?: number;
  reason?: string;
}

export interface RuntimeDevicesStatus {
  ambientReady: boolean;
  cards: RuntimeDeviceCardView[];
  bluetooth: {
    fresh: boolean;
    audioPrivate: boolean;
    carConnected: boolean;
    wearableConnected: boolean;
    devices: { kind: PhoneBluetoothKind; label: string }[];
    at: number;
  };
  health: {
    configured: boolean;
    lastSleepMin: number;
    lastSleepRange: string;
    heartRateBpm: number | null;
    heartRateAt: number;
    restingBpm: number | null;
    spo2Pct?: number | null;
    spo2At?: number;
    wristTempC?: number | null;
    wristBodyTempC?: number | null;
    wristAmbTempC?: number | null;
    wristTempDeltaC?: number | null;
    wristTempAt?: number;
    onWrist?: boolean | null;
    onWristAt?: number;
    charging?: boolean | null;
    plugged?: string;
    activityState?: PhoneHealthActivityState | null;
    motionHint?: PhoneHealthMotionHint | null;
    cadenceSpm?: number | null;
    angleDeltaDeg?: number | null;
    walkRhythm?: number | null;
    stillMin?: number;
    hrvRmssdMs?: number | null;
    hrvSdnnMs?: number | null;
    hrvAt?: number;
    stressScore?: number | null;
    stressLevel?: PhoneHealthStressLevel | null;
    baseline?: {
      restingBpm: number | null;
      rmssdMs: number | null;
      wristTempC: number | null;
      sampleDays: number;
    };
    pressureHpa?: number | null;
    altitudeDeltaM?: number | null;
    altitudeAt?: number;
    pressureTrend3hHpa?: number | null;
    ambientLux?: number | null;
    ambientLuxAt?: number;
    lightEnv?: PhoneHealthLightEnv | null;
    darkMin?: number;
    lastWristTiltAt?: number;
    lastSigMotionAt?: number;
    watchBatteryPct?: number | null;
    source: string;
    at: number;
  };
  outbox: {
    queued: number;
    sent: number;
    delivered: number;
    deferred: number;
    expired: number;
    todayNonUrgent: number;
    recent: RuntimeOutboxEntryView[];
  };
}
export interface RuntimeClockHealth {
  appTz: string;
  appOffsetMin: number;
  hostTz: string;
  hostOffsetMin: number;
  tzMismatch: boolean;
  utcDriftSec: number | null;
  netSource?: string;
  checkedAt: string;
  status: "ok" | "tz_mismatch" | "clock_drift";
  note: string;
}
export type TimezoneMode = "auto" | "manual";
export interface TimezoneDeviceEntry {
  id: string;
  kind: "pc" | "phone" | "watch";
  name: string;
  tz: string;
  offsetMin: number;
  online: boolean;
  updatedAt: number;
}
export interface TimezoneChangeAlert {
  id: string;
  deviceId: string;
  deviceKind: "pc" | "phone" | "watch";
  deviceName: string;
  fromTz: string;
  toTz: string;
  toOffsetMin: number;
  suggestedTz: string;
  at: number;
  message: string;
}
export interface TimezoneStateView {
  mode: TimezoneMode;
  manualTz: string;
  effectiveTz: string;
  effectiveOffsetMin: number;
  effectiveLabel: string;
  reason: string;
  devices: TimezoneDeviceEntry[];
  changeAlert: TimezoneChangeAlert | null;
}
export interface GetTimezoneMsg { type: "get_timezone"; }
export interface SetTimezoneMsg { type: "set_timezone"; payload: { mode: TimezoneMode; tz?: string }; }
export interface DismissTimezoneAlertMsg { type: "dismiss_timezone_alert"; payload?: { id?: string }; }
export interface TimezoneStateMsg { type: "timezone_state"; payload: TimezoneStateView; }
