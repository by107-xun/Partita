export interface ScreenRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface UiaControl {
  id: string;
  role: string;
  name: string;
  automationId: string;
  rect: ScreenRect;
  isPassword: boolean;
  valueLen: number;
  value: string;
  checked: boolean | null;
  selected: boolean | null;
}

export interface UiaSnapshot {
  at: number;
  hwnd: number;
  pid: number;
  app: string;
  title: string;
  windowRect: ScreenRect;
  monitorRect?: ScreenRect;
  screen: { w: number; h: number };
  inputIdleMs?: number;
  sensitiveReason: string;
  skippedOwnWindow?: boolean;
  error?: string;
  focused: Omit<UiaControl, "id"> | null;
  controls: UiaControl[];
  elapsedMs: number;
}

export type GuideMode = "teach" | "assist";

export type GuideSessionState =
  | "idle"
  | "guiding"
  | "paused_by_user"
  | "dormant"
  | "ended";

export type TakeoverTrigger =
  | "mouse_move"
  | "mouse_click"
  | "keyboard"
  | "voice_pause"
  | "ui_pause";

export type ExitReason =
  | "double_esc"
  | "explicit_voice"
  | "explicit_ui"
  | "explicit_phone"
  | "privacy_on"
  | "target_closed"
  | "dormant_ttl_expired"
  | "goal_completed"
  | "new_session";

export type GuiActionKind = "click" | "double_click" | "right_click" | "type" | "key" | "scroll";

export interface PlannedGuiAction {
  kind: GuiActionKind;
  x?: number;
  y?: number;
  text?: string;
  pressEnter?: boolean;
  key?: string;
  delta?: number;
}

export interface WindowCaptureResult {
  ok: boolean;
  hwnd?: number;
  app?: string;
  title?: string;
  origRect?: ScreenRect;
  imgW?: number;
  imgH?: number;
  bytes?: number;
  tiles?: number[];
  jpegBase64?: string;
  sensitiveReason?: string;
  error?: string;
  elapsedMs?: number;
}

export interface ExecuteActionResult {
  ok: boolean;
  kind?: string;
  x?: number | null;
  y?: number | null;
  blockedReason?: string;
  error?: string;
  elapsedMs?: number;
}

export type GuiRiskTier = "auto" | "ask" | "floor" | "downgrade_teach";

export interface PendingGuiConfirm {
  id: string;
  tier: "ask" | "floor";
  reason: string;
  label: string;
  hint: string;
  action: PlannedGuiAction;
  rect: ScreenRect;
  source: "uia" | "vlm_l2";
  createdAt: number;
}

export interface GuideAnnotation {
  id: string;
  stepIndex: number;
  label: string;
  hint: string;
  role?: string;
  targetControlId?: string;
  targetControlName?: string;
  targetAutomationId?: string;
  rect: ScreenRect;
  monitorRect?: ScreenRect;
  style: "ring" | "box" | "confirm";
  source?: "uia" | "vlm_l2";
  plannedAction?: PlannedGuiAction;
  execPhase?: "idle" | "pre_click" | "executing" | "verified" | "no_effect" | "awaiting_confirm";
  createdAt: number;
}

export interface InterruptionEvent {
  at: number;
  kind:
    | "window_switch"
    | "off_window"
    | "returned_window"
    | "focus_change"
    | "control_toggled"
    | "text_edited"
    | "password_masked"
    | "target_completed"
    | "dialog_opened";
  app?: string;
  summary: string;
}

export interface CompressedTakeoverSummary {
  compressedAt: number;
  pausedAt: number;
  interruptedSec: number;
  annotatedStepDone: boolean;
  offWindowSec: number;
  offWindowApps: string[];
  keyChanges: string[];
  oneLine: string;
  droppedRawCount: number;
}

export interface ResumeHandoffBriefing {
  sessionId: string;
  goal: string;
  pausedAt: number;
  resumedAt: number;
  interruptedSec: number;
  wasDormant: boolean;
  annotatedStepDone: boolean;
  windowChanged: boolean;
  beforeWindow: { app: string; title: string };
  afterWindow: { app: string; title: string };
  stateChanges: string[];
  offWindowNote: string;
  promptSummary: string;
}

export interface GuideOverlayPayload {
  sessionId: string;
  state: GuideSessionState;
  mode: GuideMode;
  goal: string;
  stepIndex: number;
  annotation: GuideAnnotation | null;
  monitorRect: ScreenRect;
  sensitiveReason: string;
  pausedAt: number | null;
  takeoverReason: TakeoverTrigger | null;
  takeoverDurationSec: number;
  canResume: boolean;
  bannerTitle: string;
  bannerSubtitle: string;
  lastResumeSummary: string;
  pendingConfirm?: PendingGuiConfirm | null;
  lastReadbackNote?: string;
  memoryTier: "none" | "tier0_ring" | "tier1_compressed" | "purged";
  rawEventCount: number;
  updatedAt: number;
}
