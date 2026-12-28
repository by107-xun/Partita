import type { BehaviorTakeoverCommandPayload, BehaviorTakeoverPolicy, BehaviorTakeoverPolicyPatch, BehaviorTakeoverResultPayload } from "../behavior/RealTakeover";
import type { SemanticAction } from "../behavior/SemanticAction";
import type { AmbientSensorSource, CameraAmbientScene, CameraAmbientTriggerKind } from "../cameraAmbientLogic";
import type { MotionAssetClass } from "../embodiment/AssetCapabilities";
import type { AvatarAssetKind, AvatarAssetMapEntry, RuntimeAvatarBodyKind } from "./coreMessages";
import type { PhoneAppDay } from "./lifeDevices";

export interface AvatarClipInfo {
  name: string;
  label?: string;
  kind: AvatarAssetKind;
  executable: boolean;
  motionClass?: MotionAssetClass;
  durationSec?: number;
  sourceFormat?: string;
}
export interface AvatarSemanticBindingRow {
  semantic: SemanticAction;
  resource?: string;
  provenance?: "builtin" | "ai_classified" | "user_mapped" | "procedural";
  confidence?: number;
  status: "resolved" | "fallback" | "missing";
  fallbackFrom?: SemanticAction;
}
export interface GenerateMotion { type: "generate_motion"; payload: { prompt: string; count?: number; bodyKind?: "vrm" | "pmx" }; }
export interface MotionSpecMsg {
  type: "motion_spec";
  payload: {
    requestId: string;
    spec: unknown | null;
    bodyKind: "vrm" | "pmx";
    prompt: string;
    warnings?: string[];
    error?: string;
  };
}

export interface GetAvatarCapability { type: "get_avatar_capability"; payload: { modelId: string }; }
export interface AvatarCapabilityViewMsg {
  type: "avatar_capability";
  payload: {
    modelId: string;
    bodyKind: RuntimeAvatarBodyKind;
    reported: boolean;
    clips: AvatarClipInfo[];
    bindings: AvatarSemanticBindingRow[];
  };
}

export interface GetBehaviorTakeover { type: "get_behavior_takeover"; }
export interface SetBehaviorTakeover { type: "set_behavior_takeover"; payload: BehaviorTakeoverPolicyPatch; }
export interface BehaviorTakeoverConfigMsg { type: "behavior_takeover_config"; payload: BehaviorTakeoverPolicy; }
export interface BehaviorTakeoverCommandMsg { type: "behavior_takeover"; payload: BehaviorTakeoverCommandPayload; }
export interface BehaviorTakeoverResult { type: "behavior_takeover_result"; payload: BehaviorTakeoverResultPayload; }
export interface BackendLogs {
  file: string;
  lines: string[];
  energySpendLines?: string[];
  totalLines: number;
  truncated: boolean;
  limit: number;
}
export interface GetBackendLogs { type: "get_backend_logs"; payload?: { limit?: number }; }
export interface BackendLogsMsg { type: "backend_logs"; payload: BackendLogs; }

export type MessageArchiveKind = "user" | "assistant" | "proactive" | "idle_thought";
export interface MessageArchiveItem {
  id: number;
  at: string;
  kind: MessageArchiveKind;
  text: string;
  emotion: string;
  meta: Record<string, unknown>;
  personaId?: string;
}
export interface GetMessageArchive { type: "get_message_archive"; payload?: { limit?: number; personaId?: string }; }
export interface MessageArchiveMsg { type: "message_archive"; payload: { items: MessageArchiveItem[] }; }
export interface MessageArchiveItemMsg { type: "message_archive_item"; payload: MessageArchiveItem; }

export interface RelationshipInfo {
  type: "relationship";
  payload: { days: number; familiarity?: number };
}

export interface RichBubbleTodoItem {
  id: number;
  what: string;
  dueLabel?: string;
  done?: boolean;
}

export interface RichBubbleWeather {
  temp: string;
  condition: string;
  code?: "clear" | "partly_cloudy" | "cloudy" | "rain" | "snow" | "fog" | "storm";
  city?: string;
  range?: string;
  tip?: string;
}

export interface RichBubbleAction {
  id: string;
  label: string;
  tone?: "primary" | "ghost" | "danger";
  kind: "close_todo" | "answer_pending" | "send_text" | "open_admin" | "dismiss";
  todoId?: number;
  yes?: boolean;
  text?: string;
  tab?: string;
}

export interface RichBubbleCard {
  id?: string;
  kind: "todo_checklist" | "weather" | "media" | "confirm" | "brief";
  badge?: string;
  title?: string;
  body?: string;
  stayMs?: number;
  todos?: RichBubbleTodoItem[];
  weather?: RichBubbleWeather;
  image?: { src: string; caption?: string };
  actions?: RichBubbleAction[];
}

export interface IdleThought {
  type: "idle_thought";
  payload: { text: string; emotion?: string; rich?: RichBubbleCard };
}

export interface IdleState {
  type: "idle_state";
  payload: {
    vibe: string;
    emotion: string;
    intensity: number;
    act?: boolean;
    activity?: string;
    spot?: string;
  };
}

export interface AsrText {
  type: "asr_text";
  payload: { text: string; who?: string };
}

export interface OwnerStatus {
  type: "owner_status";
  payload: { enrolled: boolean };
}

export interface StopAudio {
  type: "stop_audio";
  payload?: {
    bubble?: string;
    style?: "lively" | "gentle" | "minimal";
  };
}

export interface SystemMessage {
  type: "system";
  payload: { text: string };
}

export interface AvatarTuningEntry {
  sway?: { gain?: number; speed?: number; headPitch?: number; bodyPitch?: number; source?: string };
  frame?: { zoom?: number; offsetX?: number; offsetY?: number };
  card?: { w?: number; h?: number };
  posture?: Record<string, Record<string, number>>;
  three?: { zoom?: number; offsetX?: number; offsetY?: number; rotationY?: number; swayGain?: number; swaySpeed?: number; light?: number; exposure?: number };
}
export interface AvatarHideEntry { parts: string[]; params: { id: string; value: number }[]; }
export interface ImportedAvatar { label: string; rel: string; }
export type ActionPolicyMode = "calm" | "normal" | "active" | "custom";
export interface ActionPolicy { mode: ActionPolicyMode; cooldownSec: number; }
export interface ProactiveSpeechPolicy { enabled: boolean; intervalMin: number; maxMisses: number; }
export interface InnerThoughtPolicy { enabled: boolean; intervalMin: number; maxPerIdle: number; }
export interface NudgePolicy { enabled: boolean; breakMin: number; }
export interface AvatarSettings {
  tuning: Record<string, AvatarTuningEntry>;
  overrides: Record<string, { hide?: AvatarHideEntry }>;
  motionExclude: Record<string, string[]>;
  emotionMap: Record<string, Record<string, string>>;
  assetMap: Record<string, Record<string, AvatarAssetMapEntry>>;
  emotionTags: Record<string, string[]>;
  customEmotions: Record<string, string[]>;
  imported: ImportedAvatar[];
  current: string;
  actionPolicy: ActionPolicy;
  proactiveSpeech: ProactiveSpeechPolicy;
  innerThought: InnerThoughtPolicy;
  nudges: NudgePolicy;
}
export interface AvatarSettingsPatch {
  tuning?: { url: string; sway?: AvatarTuningEntry["sway"] | null; frame?: AvatarTuningEntry["frame"] | null; card?: AvatarTuningEntry["card"] | null; posture?: AvatarTuningEntry["posture"] | null; three?: AvatarTuningEntry["three"] | null };
  override?: { url: string; hide: AvatarHideEntry | null };
  motionExclude?: { url: string; names: string[] };
  emotionMap?: { url: string; map: Record<string, string> };
  assetMap?: { url: string; map: Record<string, AvatarAssetMapEntry> };
  emotionTags?: { url: string; labels: string[] };
  customEmotions?: { url: string; labels: string[] };
  imported?: ImportedAvatar[];
  current?: string;
  actionPolicy?: Partial<ActionPolicy>;
  proactiveSpeech?: Partial<ProactiveSpeechPolicy>;
  innerThought?: Partial<InnerThoughtPolicy>;
  nudges?: Partial<NudgePolicy>;
}
export interface PersonaCard {
  id: string;
  name: string;
  personality: string;
  speakingStyle: string;
  background: string;
  examples: string;
  greeting: string;
  avatarUrl: string;
  memoryScope?: "shared" | "isolated";
  updatedAt: string;
}
export interface GetPersonaCards { type: "get_persona_cards"; }
export interface SavePersonaCardMsg { type: "save_persona_card"; payload: { card: PersonaCard }; }
export interface DeletePersonaCardMsg { type: "delete_persona_card"; payload: { id: string }; }
export interface SetActivePersonaCardMsg { type: "set_active_persona_card"; payload: { id: string }; }
export interface PersonaCardsMsg { type: "persona_cards"; payload: { cards: PersonaCard[]; activeId: string }; }
export interface ApplyAvatar { type: "apply_avatar"; payload: { url: string }; }
export interface CaptureAvatarPosesMsg { type: "capture_avatar_poses"; }

export interface ScreenDayStat { day: string; items: { process: string; category: string; sec: number; sessions: number }[] }
export interface ScreenSessionRow { process: string; category: string; startedAt: string; endedAt: string; activeSec: number }
export interface GetScreenTime { type: "get_screen_time"; }
export interface SetScreenTimeDetail { type: "set_screen_time_detail"; payload: { detailTitles: boolean }; }
export interface ScreenTimeMsg {
  type: "screen_time";
  payload: {
    detailTitles: boolean;
    days: ScreenDayStat[];
    todaySessions: ScreenSessionRow[];
    todayTitles: { process: string; title: string; sec: number }[];
    phoneDays: PhoneAppDay[];
  };
}

export type VisionProvider = "local" | "cloud" | "chat";
export type CameraAutoMode = "off" | "ask" | "auto";
export type CameraDecisionActionView =
  | "none"
  | "snap_now"
  | "ask_confirm"
  | "reuse_recent"
  | "blocked_privacy"
  | "skip_mode_off"
  | "cooldown"
  | "ambient_surfaced"
  | "ambient_ignored"
  | "ambient_dedup"
  | "ambient_busy";
export interface CameraDecisionView {
  id: number;
  at: number;
  channel: "pc" | "phone" | "glasses";
  target: "pc" | "phone" | "glasses";
  userSnippet: string;
  goal: string;
  confidence: "high" | "medium" | "none";
  action: CameraDecisionActionView;
  reason: string;
  trigger?: CameraAmbientTriggerKind;
  mandatory?: boolean;
}
export type OwnerFaceVerdict = "owner" | "known" | "other" | "unknown";

export interface OwnerFacePersonOption {
  id: number;
  label: string;
  hasFace: boolean;
}

export interface OwnerFaceStatusPublic {
  enrolled: boolean;
  sampleCount: number;
  updatedAt: number | null;
  knownFaceCount: number;
  peopleOptions?: OwnerFacePersonOption[];
  modelReady: boolean;
  modelHint?: string;
  notice?: string;
  error?: string;
}

export interface CameraAmbientNote {
  id: number;
  at: number;
  via: "pc" | "phone" | "glasses";
  trigger: CameraAmbientTriggerKind;
  scene: CameraAmbientScene;
  mandatory: boolean;
  title: string;
  summary: string;
  text?: string;
  uncertainties?: string[];
  cueText?: string;
  sensorSource?: AmbientSensorSource;
  ownerMatch?: OwnerFaceVerdict;
  ownerMatchScore?: number;
  matchedPersonName?: string;
  faceCount?: number;
  frameRef?: string;
  labeledAs?: "owner" | "known" | "stranger";
}
export interface VisionConfigPublic {
  enabled: boolean;
  watchEnabled: boolean;
  cameraAutoMode: CameraAutoMode;
  ambientCameraEnabled: boolean;
  ambientCameraScene: CameraAmbientScene;
  provider: VisionProvider;
  baseUrl: string;
  cloudModel: string;
  localModel: string;
  chatModel: string;
  apiKeySet: boolean;
  chatKeySet: boolean;
  chatBaseUrl: string;
  chatDefaultModel: string;
  contextTtlMin: number;
}
export interface VisionResult {
  summary: string;
  activity: string;
  text: string;
  facts: string[];
  uncertainties: string[];
  sensitive: boolean;
  sourceLabel: string;
  analyzedAt: string;
  expiresAt: string;
}
export interface GetVisionConfig { type: "get_vision_config"; }
export interface SetVisionConfig {
  type: "set_vision_config";
  payload: {
    enabled?: boolean;
    watchEnabled?: boolean;
    cameraAutoMode?: CameraAutoMode;
    ambientCameraEnabled?: boolean;
    ambientCameraScene?: CameraAmbientScene;
    provider?: VisionProvider;
    baseUrl?: string;
    cloudModel?: string;
    localModel?: string;
    chatModel?: string;
    apiKey?: string;
    clearApiKey?: boolean;
  };
}
export interface VisionAnalyze {
  type: "vision_analyze";
  payload: { imageDataUrl: string; sourceLabel?: string; camera?: boolean; prompt?: string };
}
export interface VisionCaptureScreen { type: "vision_capture_screen"; }
export interface ClearVisionContext { type: "clear_vision_context"; }
export interface CameraCaptureRequestMsg { type: "camera_capture_request"; payload: { requestId: string; goal: string }; }
export interface CameraCaptureReplyMsg { type: "camera_capture_reply"; payload: { requestId: string; ok: boolean; imageDataUrl?: string; sourceLabel?: string; error?: string }; }
export interface CameraAmbientStateMsg {
  type: "camera_ambient_state";
  payload: {
    active: boolean;
    scene: CameraAmbientScene;
    host?: "pet" | "console";
    consolePreview?: boolean;
    error?: string;
  };
}
export interface CameraAmbientSnapMsg {
  type: "camera_ambient_snap";
  payload?: { prompt?: string; scene?: CameraAmbientScene };
}
export interface CameraAmbientStatusMsg {
  type: "camera_ambient_status";
  payload: {
    active: boolean;
    host: "pet" | "console" | null;
    scene: CameraAmbientScene;
    consolePreview: boolean;
    error?: string;
  };
}
export interface CameraAmbientFrameMsg {
  type: "camera_ambient_frame";
  payload: {
    imageDataUrl: string;
    sourceLabel?: string;
    trigger: CameraAmbientTriggerKind;
    scene: CameraAmbientScene;
    cueText?: string;
    mandatory?: boolean;
    sensorSource?: AmbientSensorSource;
  };
}
export interface GetCameraAmbientNotesMsg { type: "get_camera_ambient_notes"; }
export interface GetOwnerFaceStatusMsg { type: "get_owner_face_status"; }
export interface EnrollOwnerFaceMsg { type: "enroll_owner_face"; payload: { imageDataUrl: string; replace?: boolean }; }
export interface ClearOwnerFaceMsg { type: "clear_owner_face"; }
export interface LabelAmbientFaceMsg {
  type: "label_ambient_face";
  payload: {
    noteId: number;
    action: "stranger" | "known" | "owner";
    personId?: number;
    newName?: string;
  };
}
export interface OwnerFaceStatusMsg { type: "owner_face_status"; payload: OwnerFaceStatusPublic; }
export interface CameraAmbientPullMsg { type: "camera_ambient_pull"; payload: { requestId: string; scene: CameraAmbientScene; cueText: string; trigger: CameraAmbientTriggerKind }; }
export interface CameraPresenceProbeNowMsg { type: "camera_presence_probe_now"; payload: { reason: "pir" | "input" | "miss_recheck"; delayMs?: number; followUpMs?: number }; }
export interface CameraAmbientNoteMsg { type: "camera_ambient_note"; payload: CameraAmbientNote; }
export interface CameraAmbientNotesMsg { type: "camera_ambient_notes"; payload: { items: CameraAmbientNote[] }; }
export interface PrivacyStateMsg { type: "privacy_state"; payload: { on: boolean }; }
export interface GetCameraDecisionsMsg { type: "get_camera_decisions"; }
export interface CameraDecisionsMsg { type: "camera_decisions"; payload: { items: CameraDecisionView[] }; }
export interface VisionConfigMsg { type: "vision_config"; payload: VisionConfigPublic; }
export interface VisionResultMsg { type: "vision_result"; payload: { ok: boolean; result?: VisionResult; error?: string }; }
export interface VisionCaptureMsg { type: "vision_capture"; payload: { ok: boolean; imageDataUrl?: string; sourceLabel?: string; error?: string }; }

export interface StyleSampleView { id: number; content: string; createdAt: string; anchored: boolean }
export interface GetStyleSamples { type: "get_style_samples" }
export interface SetStyleAnchorMsg { type: "set_style_anchor"; payload: { id: number; on: boolean } }
export interface DeleteStyleSampleMsg { type: "delete_style_sample"; payload: { id: number } }
export interface StyleSamplesMsg {
  type: "style_samples";
  payload: {
    samples: StyleSampleView[];
    anchors: number;
    styleLine: string;
  };
}

export interface WorkGrantsMsg {
  type: "work_grants";
  payload: {
    grants: { id: string; scope: string; tier: "24h"; grantedAt: number; until: number; note?: string }[];
    events: { at: number; title: string; plan: "auto" | "ask" | "floor"; why: string; outcome: "auto" | "allow" | "deny" | "cancelled"; scope?: string; tier?: "once" | "this_run" | "24h" }[];
    readbacks: { action: string; kind: string; label: string }[];
  };
}
export interface GetWorkGrantsMsg { type: "get_work_grants" }
export interface GrantWorkScopeMsg { type: "grant_work_scope"; payload: { scope: string; note?: string } }
export interface RevokeWorkGrantMsg { type: "revoke_work_grant"; payload: { id: string } }

export type DesktopAnchor =
  | "top_left" | "top_right" | "bottom_left" | "bottom_right"
  | "left" | "right" | "top" | "bottom" | "center";

export type DesktopCommandPayload =
  | { action: "open_admin"; tab?: string }
  | { action: "move_anchor"; anchor: DesktopAnchor; byMeta?: boolean; notice?: string }
  | { action: "move_delta"; dx: number; dy: number; byMeta?: boolean; notice?: string }
  | { action: "restore_position"; notice?: string }
  | { action: "resize"; mode: "bigger" | "smaller" | "sm" | "md" | "lg" | "reset" }
  | { action: "crop"; level: "full" | "half" | "head" }
  | { action: "set_mute"; on: boolean }
  | { action: "set_listen"; on: boolean }
  | { action: "set_owner_only"; on: boolean }
  | { action: "set_caption"; on: boolean }
  | { action: "set_docked"; on: boolean; side?: "left" | "right" }
  | { action: "set_visible"; visible: boolean }
  | { action: "set_perch"; on: boolean }
  | { action: "set_always_on_top"; on: boolean }
  | { action: "set_console_theme"; mode?: "dark" | "light" | "auto"; accentId?: string }
  | { action: "play_expression"; emotion: string; notice?: string }
  | { action: "trigger_sprite_state"; state: string; durationMs?: number; hold?: boolean }
  | { action: "yield_camera"; yield: boolean };

export interface TriggerSpriteStateMsg {
  type: "trigger_sprite_state";
  payload: { state: string; durationMs?: number; hold?: boolean };
}

export interface DesktopCommandMsg {
  type: "desktop_command";
  payload: DesktopCommandPayload;
}

export type MetaIntensity = "gentle" | "standard" | "lively";

export interface MetaSettingsView {
  enabled: boolean;
  allowAmbientLight: boolean;
  allowEdgeMove: boolean;
  allowBoundedRefusal: boolean;
  intensity: MetaIntensity;
  cooldownMin: number;
  dailyCap: number;
}

export interface MetaActionRecord {
  id: string;
  at: number;
  kind: "edge_move" | "ambient_light" | "expression_bubble" | "earphone_banter" | "diary" | "refusal";
  summary: string;
  notice: string;
  restorable: boolean;
  restoredAt?: number;
}

export interface MetaStateMsg {
  type: "meta_state";
  payload: {
    settings: MetaSettingsView;
    todayCount: number;
    lastActionAt: number;
    silencedUntil: number;
    canRestoreLight: boolean;
    canRestorePosition: boolean;
    recent: MetaActionRecord[];
  };
}
export interface GetMetaStateMsg { type: "get_meta_state" }

export interface DesktopGuideStateMsg {
  type: "desktop_guide_state";
  payload: {
    sessionId: string;
    state: "idle" | "guiding" | "paused_by_user" | "dormant" | "ended";
    mode: "teach" | "assist";
    goal: string;
    stepIndex: number;
    annotation: {
      id: string;
      stepIndex: number;
      label: string;
      hint: string;
      rect: { x: number; y: number; w: number; h: number };
      monitorRect?: { x: number; y: number; w: number; h: number };
      style: "ring" | "box" | "confirm";
      source?: "uia" | "vlm_l2";
      execPhase?: "idle" | "pre_click" | "executing" | "verified" | "no_effect" | "awaiting_confirm";
    } | null;
    monitorRect: { x: number; y: number; w: number; h: number };
    sensitiveReason: string;
    pausedAt: number | null;
    takeoverReason: string | null;
    takeoverDurationSec: number;
    canResume: boolean;
    bannerTitle: string;
    bannerSubtitle: string;
    lastResumeSummary: string;
    pendingConfirm?: {
      id: string;
      tier: "ask" | "floor";
      reason: string;
      label: string;
      hint: string;
      source: "uia" | "vlm_l2";
      createdAt: number;
    } | null;
    lastReadbackNote?: string;
    memoryTier: "none" | "tier0_ring" | "tier1_compressed" | "purged";
    rawEventCount: number;
    updatedAt: number;
  };
}
export interface SetMetaSettingsMsg { type: "set_meta_settings"; payload: Partial<MetaSettingsView> }
export interface MetaRestoreMsg { type: "meta_restore"; payload?: { target?: "all" | "light" | "position" } }
