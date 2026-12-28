import type { AmbientSensorSource, CameraAmbientScene, CameraAmbientTriggerKind } from "../cameraAmbientLogic";
import type { OwnerProfileCardView, PhoneJournalEntry, ProfileCardImportResultView, ProfileCardPreviewView, ProfileCardShareView } from "./memoryPeople";

export type PhoneItemKind = "shot" | "photo" | "file" | "audio";
export type PhoneItemOrigin = "camera" | "share" | "screenshot" | "file" | "call_record";
export type PhoneItemTimeBasis = "mediastore" | "exif" | "received" | "unknown";
export interface PhoneAppDay { day: string; apps: { pkg: string; name: string; sec: number }[] }
export type PhoneBluetoothKind = "audio_headset" | "audio_speaker" | "car" | "wearable" | "other";
export interface PhoneBluetoothDevice { kind: PhoneBluetoothKind; label: string }
export interface PhoneHealthSleep { startMs: number; endMs: number; source?: string }
export type PhoneHealthActivityState = "charging" | "off_wrist" | "still" | "light" | "active";
export type PhoneHealthMotionHint = "still" | "light" | "walking" | "running" | "cycling_like" | "climbing" | "active";
export type PhoneHealthLightEnv = "dark" | "indoor" | "outdoor";
export type PhoneHealthStressLevel = "放松" | "平稳" | "偏紧" | "偏高";
export interface PhoneHealthHrv {
  rmssdMs: number;
  sdnnMs?: number;
  hrBpm?: number;
  quality?: number;
  validBeats?: number;
  atMs: number;
}
export type PhoneToBrain =
  | { type: "hello"; at: number; app: string; device?: string; deviceKind?: "phone" | "watch"; calendar?: boolean; calendarWritable?: boolean; caps?: string[]; tz?: string; tzOffsetMin?: number }
  | { type: "tz_update"; tz: string; tzOffsetMin: number; at: number }
  | { type: "journal_batch"; batchId: string; entries: PhoneJournalEntry[] }
  | { type: "calendar_changed" }
  | { type: "calendar_result"; id: string; status: "ok" | "off" | "permission" | "error"; items?: PhoneCalendarItem[] }
  | { type: "calendar_write_result"; id: string; op: "create" | "update" | "delete"; status: "ok" | "off" | "permission" | "not_found" | "error"; eventId?: string; detail?: string }
  | {
      type: "bluetooth";
      connected: PhoneBluetoothDevice[];
      audioPrivate: boolean;
      at: number;
      phoneModel?: string;
      audioRouteVerified?: boolean;
      wiredHeadset?: boolean;
    }
  | {
      type: "health";
      sleep?: PhoneHealthSleep[];
      heartRate?: { bpm: number; atMs: number };
      restingBpm?: number;
      hrv?: PhoneHealthHrv;
      spo2Pct?: number;
      wristTempC?: number;
      wristBodyTempC?: number;
      wristAmbTempC?: number;
      onWrist?: boolean;
      charging?: boolean;
      plugged?: "usb" | "ac" | "wireless" | "none";
      activityState?: PhoneHealthActivityState;
      motionHint?: PhoneHealthMotionHint;
      cadenceSpm?: number;
      angleDeltaDeg?: number;
      walkRhythm?: number;
      stillMin?: number;
      ongoingSleepMin?: number;
      motionMg?: number;
      pressureHpa?: number;
      altitudeDeltaM?: number;
      pressureTrend3hHpa?: number;
      ambientLux?: number;
      ambientLuxAt?: number;
      lastWristTiltAt?: number;
      lastSigMotionAt?: number;
      batteryPct?: number;
      source?: string;
      at: number;
    }
  | { type: "watch_remote_snap"; scene?: CameraAmbientScene; at: number }
  | { type: "watch_meeting"; on: boolean; at: number }
  | { type: "chat_text"; text: string; at: number; imageMime?: string; imageLabel?: string }
  | { type: "chat_sticker"; file: string; meaning?: string; at?: number }
  | { type: "sticker_pack_request" }
  | { type: "sticker_asset_request"; file: string }
  | { type: "ar_avatar_sync_request"; currentHash?: string; haveStates?: string[] }
  | { type: "ar_poke"; at: number }
  | { type: "camera_look"; mime?: string; dataB64?: string; prompt?: string; at: number }
  | { type: "camera_ambient_state"; active: boolean; scene: CameraAmbientScene; at: number }
  | {
      type: "camera_ambient_frame";
      mime?: string;
      dataB64?: string;
      trigger: CameraAmbientTriggerKind;
      scene: CameraAmbientScene;
      cueText?: string;
      mandatory?: boolean;
      sensorSource?: AmbientSensorSource;
      at: number;
    }
  | {
      type: "item_begin";
      itemId: string;
      kind: PhoneItemKind;
      name: string;
      mime: string;
      size: number;
      sha256: string;
      at: number;
      endAt?: number;
      origin?: PhoneItemOrigin;
      capturedAt?: number;
      timeBasis?: PhoneItemTimeBasis;
      groupId?: string;
    }
  | { type: "item_chunk"; itemId: string; offset: number }
  | { type: "item_end"; itemId: string }
  | { type: "where"; lat: number; lon: number; accuracyM?: number; datum?: "wgs84" | "gcj02"; atMs: number; place?: string; speedMps?: number; speedAccMps?: number }
  | { type: "usage"; screenOn: boolean; app?: string; at: number }
  | { type: "app_time"; days: PhoneAppDay[] }
  | { type: "notification"; pkg: string; app: string; title?: string; text: string; at: number }
  | { type: "parcel_screen"; pkg: string; app: string; text: string; at: number }
  | { type: "steps"; delta: number; steps?: number; total?: number; source?: "phone" | "watch"; sinceMs: number; atMs: number }
  | { type: "answer"; kind: "pending"; ok: boolean }
  | { type: "answer"; kind: "event"; id: string; ok: boolean }
  | { type: "answer"; kind: "meeting"; id: number; picks: { i: number }[] }
  | { type: "answer"; kind: "reply"; id: string }
  | { type: "answer"; kind: "prepared"; id: string }
  | { type: "answer"; kind: "exec"; id: string; ok: boolean }
  | { type: "talk"; on: boolean; wake?: boolean; silent?: boolean }
  | { type: "talk_audio" }
  | { type: "talk_barge" }
  | { type: "live"; on: boolean }
  | { type: "live_audio" }
  | { type: "companion"; on: boolean }
  | { type: "companion_audio"; codec?: "pcm16"; eos?: boolean; at?: number }
  | { type: "notice_shown"; id: string; at: number;  seen?: string }
  | { type: "note_upsert"; note: PhoneNote }
  | { type: "note_sync_req"; sinceMs: number }
  | { type: "zone_privacy_state"; active: boolean; placeId?: string; reason: "enter" | "exit" | "temp_override"; at: number }
  | {
      type: "scan_page";
      batchId: string;
      pageIndex: number;
      totalHint?: number;
      questId?: string;
      askId?: number;
      mime?: string;
      dataB64?: string;
      corners?: { x: number; y: number }[];
      mode?: "enhance" | "color";
      at: number;
    }
  | {
      type: "scan_batch_act";
      batchId: string;
      action: "delete_page" | "finalize" | "confirm" | "cancel";
      pageIndex?: number;
      mergePdf?: boolean;
      questId?: string;
      askId?: number;
      at: number;
    }
  | { type: "todo_action"; op: "add" | "done" | "drop"; id?: number; what?: string; dueAt?: string }
  | {
      type: "smarthome_act";
      deviceKey: string;
      action: "turn_on" | "turn_off" | "set_brightness" | "set_number" | "select_option";
      entityId?: string;
      brightnessPct?: number;
      value?: number;
      option?: string;
    }
  | { type: "sync_dashboard" }
  | { type: "smart_watch_action"; op: "stop" | "refresh"; id?: string }
  | { type: "get_my_profile_card" }
  | {
      type: "save_my_profile_card";
      nickname?: string;
      preferredCalling?: string;
      bio?: string;
      likes?: string[];
      dislikes?: string[];
      basicInfo?: { city?: string; role?: string; mbti?: string; birthday?: string; note?: string };
      shareFlags?: { info?: boolean; avatar?: boolean; face?: boolean; voiceprint?: boolean };
    }
  | { type: "set_my_profile_card_media"; kind: "avatar" | "face" | "voiceprint"; dataBase64?: string; clear?: boolean }
  | { type: "publish_my_profile_card" }
  | { type: "preview_profile_card"; raw: string }
  | { type: "import_profile_card"; raw: string; targetPersonId?: number; label?: string }
  | { type: "ping"; at: number };

export type DataDomain = "life" | "work";
export type PhoneNoteSource = "widget" | "tile" | "app" | "share" | "brain";
export interface PhoneNote {
  id: string;
  title?: string;
  body: string;
  domain: DataDomain;
  localOnly: boolean;
  tags?: string[];
  pinned?: boolean;
  archived?: boolean;
  deleted?: boolean;
  source: PhoneNoteSource;
  originApp?: string;
  createdAt: number;
  updatedAt: number;
  rev: number;
  linkedTodoId?: number | null;
}
export interface GetPhoneNotesMsg { type: "get_phone_notes"; payload?: { includeArchived?: boolean } }
export interface UpsertPhoneNoteMsg {
  type: "upsert_phone_note";
  payload: {
    id?: string;
    title?: string;
    body: string;
    domain?: DataDomain;
    localOnly?: boolean;
    tags?: string[];
    pinned?: boolean;
    archived?: boolean;
  };
}
export interface DeletePhoneNoteMsg { type: "delete_phone_note"; payload: { id: string } }
export interface PhoneNotesMsg { type: "phone_notes"; payload: { items: PhoneNote[]; serverNow: number } }

export interface WechatRecentFileItem {
  id: string;
  name: string;
  chatId: string;
  chatName: string;
  sender: string;
  self: boolean;
  atMs: number;
  contextLines: string[];
  relatedTodo?: string;
  relatedCardTitle?: string;
  stagedName?: string;
}
export interface GetWechatRecentFilesMsg { type: "get_wechat_recent_files"; payload?: { days?: number; query?: string } }
export interface WechatRecentFilesMsg { type: "wechat_recent_files"; payload: { items: WechatRecentFileItem[]; wechatReady: boolean; error?: string } }
export interface StageWechatFileMsg { type: "stage_wechat_file"; payload: { chatId: string; name: string } }
export interface WechatFileStagedMsg { type: "wechat_file_staged"; payload: { ok: boolean; name: string; downloadUrl?: string; bytes?: number; error?: string } }
export interface LiveStateView {
  enabled: boolean;
  on: boolean;
  by: "auto" | "manual" | null;
  scene: string | null;
  muted: string | null;
  since: number;
}
export interface GetLiveMsg { type: "get_live" }
export interface SetLiveMsg { type: "set_live"; payload: { on: boolean } }
export interface LiveStateMsg { type: "live_state"; payload: LiveStateView }
export interface LiveAnswerMsg { type: "live_answer"; payload: PreparedAnswerView }

export interface SessionMaybeView { what: string; quote: string; atMs: number; course: string }
export interface SessionView {
  questions?: { kind: "ask" | "heard"; question: string; quote: string; atMs: number; answer?: string; basis?: string }[];
  id: string; kind: "上课" | "开会"; fromMs: number; toMs: number; chars: number;
  status: string;
  course: string; courseFrom: string;
  blocked: boolean;
  error: string; topic: string; outline: string[]; maybe: SessionMaybeView[];
}
export interface GetSessionsMsg { type: "get_sessions" }
export interface SessionsListMsg { type: "sessions_list"; payload: { items: SessionView[]; courses: string[]; on: boolean } }
export interface GetSessionTextMsg { type: "get_session_text"; payload: { id: string; evidenceOnly?: boolean } }
export interface SessionTextMsg { type: "session_text"; payload: { id: string; text: string; evidenceOnly?: boolean; outlineEvidence?: { point: string; atMs: number; quote: string }[] } }
export interface SetSessionCourseMsg { type: "set_session_course"; payload: { id: string; course: string } }
export interface DeleteSessionMsg { type: "delete_session"; payload: { id: string } }
export interface RedoSessionMsg { type: "redo_session"; payload: { id: string } }

export interface TimetableEntryView {
  id: string; course: string;
  weekday: number;
  start: string; end: string;
  periods: number[];
  place: string; weeks: string;
  source: string;
}
export interface GetTimetableMsg { type: "get_timetable" }
export interface GoogleInboxItem { id: string; threadId?: string; at: number; unread: boolean; subject: string; from: string; preview: string }
export interface TodoMailUpdateView { messageId: string; at: number; subject: string; from: string; preview: string; url: string; reviewed: boolean }
export interface ReviewTodoMailMsg { type: "review_todo_mail"; payload: { todoId: number; messageId: string } }
export function gmailMessageUrl(id: string): string {
  return /^[a-z\d]+$/i.test(id) ? `https://mail.google.com/mail/#all/${id}` : "";
}
export interface PhoneCalendarItem { id: string; title: string; start: number; end: number; allDay: boolean }
export interface ReadPersonalSourceMsg { type: "read_personal_source"; payload: { source: "gmail" | "phone_calendar" } }
export type PersonalSourceResultMsg = {
  type: "personal_source_result";
  payload: { source: "gmail"; items: GoogleInboxItem[]; syncedAt?: number; ingested?: number; offered?: number } | { source: "phone_calendar"; items: PhoneCalendarItem[] } | { source: "gmail" | "phone_calendar"; error: string };
};
export interface TermConfigView {
  termStart: string;
  termLabel?: string;
  source: "manual" | "voice" | "screenshot" | "ics" | "school_calendar";
  sourceDetail?: string;
  updatedAt: number;
}
export interface TimetableMsg {
  type: "timetable";
  payload: {
    entries: TimetableEntryView[];
    periods: { period: number; start: string; end: string }[];
    term?: TermConfigView | null;
    currentWeek?: number | null;
  };
}
export interface ScheduleImportMsg { type: "schedule_import"; payload: { imageDataUrl?: string; text?: string; icsText?: string } }
export interface ScheduleImportResultMsg { type: "schedule_import_result"; payload: { summary: string; ok: boolean } }
export interface SetTermConfigMsg { type: "set_term_config"; payload: { termStart?: string; currentWeek?: number } }
export interface LookupSchoolCalendarMsg { type: "lookup_school_calendar"; payload?: { school?: string; force?: boolean } }
export interface SegmentView {
  id: string; at: number; endAt: number;
  channel: string; label: string; doing: string; gist: string;
  people: { who: string; role: string; sure: string }[];
}
export interface EventLabelsView {
  segs: Record<string, { event?: string; unrelated?: boolean; chitchat?: boolean; at: number }>;
  events: Record<string, { userTodo?: string; appTask?: string }>;
}
export interface GetEventLabelSheetMsg { type: "get_event_label_sheet"; payload: { days: number } }
export interface EventLabelSheetMsg { type: "event_label_sheet"; payload: { segments: SegmentView[]; labels: EventLabelsView; fromMs: number; toMs: number } }
export interface SetSegmentLabelMsg { type: "set_segment_label"; payload: { id: string; event?: string; unrelated?: boolean; chitchat?: boolean } }
export interface SetEventNoteMsg { type: "set_event_note"; payload: { name: string; userTodo?: string; appTask?: string; rename?: string } }
export interface EventLabelsMsg { type: "event_labels"; payload: EventLabelsView }
export interface TaskAskView { text: string; who?: string; status: "open" | "answered" | "skipped"; answer?: string; todoId?: number }
export interface TaskWorkReportView {
  status: "done" | "progress" | "need_input" | "waiting_external" | "blocked" | "failed";
  summary: string;
  produced: string[];
  ask?: { text: string; who?: string };
  waiting?: { who?: string; reason: string; until?: number };
  agent?: string;
  at: number;
}
export interface TaskDeliverAuditView {
  verdict: "pass" | "needs_fix" | "incomplete";
  files: string[];
  issueCount: number;
  highCount: number;
  issues: { severity: "high" | "medium" | "low"; source: "code" | "model"; item: string; detail: string }[];
  unverifiedNumbers: number;
  unverifiedQuotes: number;
  todoConfirmCount: number;
  reviewer?: { name: string; family: string; distinctFromDoer: boolean; warning?: string };
  skippedModelReason?: string;
  checkedAt: number;
}
export interface EventTodoView {
  id: string; at: number; endAt: number; where: string; userTodo: string; appTask: string | null; quote: string | null; verdict?: "yes" | "no";
  kind?: "quick" | "deliver";
  files?: string;
  query?: string;
  task?: { folder: string; agent: string; at: number; asks?: TaskAskView[]; report?: TaskWorkReportView; audit?: TaskDeliverAuditView };
  done?: { at: number; line: string };
  check?: { files: number; quotes: { total: number; missing: string[] }; numbers: { total: number; missing: string[] } };
}
export interface EventCardMaterialView { segId: string; atMs: number; where: string; use: string; quote: string }
export interface EventCardView {
  id: string; title: string; at: number; endAt: number;
  lane?: string;
  sources: { key: string; title: string; where: string; atMs: number; said: "yes" | "no" | "open"; time?: { text: string; how: string; words: string; titleSays?: string } }[];
  timeNotes?: string[];
  direct?: EventCardMaterialView[];
  maybe: EventCardMaterialView[];
  background: number;
  removed: EventCardMaterialView[];
  verdict?: "right" | "soso" | "wrong";
  task?: { folder: string; agent: string; at: number; newCount?: number; report?: TaskWorkReportView; audit?: TaskDeliverAuditView };
  files?: { path: string; name: string; dir: string; mtime: number; clue: string; where: "name" | "folder" | "body"; final: boolean }[];
  filesDone?: boolean;
  ticket?: {
    step: string;
    kind?: "once" | "standing";
    owner?: "我" | "它" | "对方" | "";
    next: string;
    waitingFor?: { who: "我" | "它" | "对方" | ""; reason: string; until?: number };
    requester?: { where: string; id?: string };
    budget?: { runsUsed: number; maxRuns?: number };
    criteria?: string;
    proofs: { step: string; at: number; kind: string; line: string; ref?: string; askedAt?: number }[];
  };
}
export interface EventTodosView {
  mode: "off" | "local" | "cloud"; runAt: number; lastError: string; running: boolean; todos: EventTodoView[];
  cards: EventCardView[]; hiddenCards: number; cardError: string;
  notMineCards?: { id: string; title: string; at: number }[];
  doneCards?: { id: string; title: string; at: number; step: string }[];
  receivedScore?: { seen: number; right: number; early: number; open: number };
  agents: { id: string; name: string }[];
  deliverAgent: string;
}
export interface GetEventTodosMsg { type: "get_event_todos"; payload?: Record<string, never> }
export interface SetEventTodosModeMsg { type: "set_event_todos_mode"; payload: { mode: "off" | "local" | "cloud" } }
export interface RunEventTodosMsg { type: "run_event_todos"; payload?: Record<string, never> }
export interface SetEventTodoVerdictMsg { type: "set_event_todo_verdict"; payload: { id: string; verdict: "yes" | "no" | null } }
export interface EventTodosMsg { type: "event_todos"; payload: EventTodosView }
export interface RunEventCardMsg { type: "run_event_card"; payload: { id: string;  guide?: string } }
export interface EventCardActMsg { type: "event_card_act"; payload: { id: string; act: "right" | "soso" | "wrong" | "clear" | "not_mine" | "mine" | "drop_material" | "keep_material" | "split" | "merge"; segId?: string; key?: string; targetId?: string } }
export interface RunEventTodoTaskMsg { type: "run_event_todo_task"; payload: { id: string; agent: string } }
export interface SetDeliverAgentMsg { type: "set_deliver_agent"; payload: { agent: string } }
export interface GetDeliverAgentMsg { type: "get_deliver_agent" }
export interface AgentCooldownView { agentId: string; agentName: string; kind: string; reason: string; until: number; resetText?: string }
export interface DeliverAgentMsg { type: "deliver_agent"; payload: { agents: { id: string; name: string }[]; current: string; cooldowns?: AgentCooldownView[]; fallbackOn?: boolean } }
export interface ClearAgentCooldownMsg { type: "clear_agent_cooldown"; payload: { agentId: string } }
export interface RedoWorkTaskMsg { type: "redo_work_task"; payload: { id: number; agent: string } }
export interface OpenEventTodoFolderMsg { type: "open_event_todo_folder"; payload: { id: string } }
export interface AuditTaskFolderMsg { type: "audit_task_folder"; payload: { kind: "card" | "event_todo" | "todo"; id: string | number } }
export interface TaskAskMsg { type: "task_ask"; payload: { id: string; k: number; act: "answer" | "skip" | "todo"; answer?: string } }
export interface ContinueEventTaskMsg { type: "continue_event_task"; payload: { id: string } }
export interface DeleteTimetableEntryMsg { type: "delete_timetable_entry"; payload: { id: string } }
export interface EditTimetableEntryMsg { type: "edit_timetable_entry"; payload: { id: string; course?: string; place?: string; start?: string; end?: string; weeks?: string } }
export interface PhoneAsks {
  pending: { what: string; detail: string } | null;
  offers: { id: string; ask: string; from: string; why: string }[];
  meetings: { id: number; from: string; source: string; items: { i: number; title: string; quote: string; why: string }[] }[];
  replies?: ReplySuggestionView[];
  answers?: PreparedAnswerView[];
  execApprovals?: { id: string; goal: string; stepTitle: string; preview: string; hasFiles: boolean }[];
}
export interface PreparedAnswerView { id: string; kind: string; q: string; answer: string; from: string; at: number }
export interface GetPreparedAnswersMsg { type: "get_prepared_answers" }
export interface PreparedAnswersMsg { type: "prepared_answers"; payload: { items: PreparedAnswerView[] } }
export interface DismissPreparedMsg { type: "dismiss_prepared"; payload: { id: string } }
export interface ReplySuggestionView {
  id: string; who: string; msg: string; drafts: string[]; at: number;
  looked?: { q: string; answer: string };
}
export interface GetReplySuggestionsMsg { type: "get_reply_suggestions" }
export interface ReplySuggestionsMsg { type: "reply_suggestions"; payload: { items: ReplySuggestionView[] } }
export interface DismissReplyMsg { type: "dismiss_reply"; payload: { id: string } }
export type BrainToPhone =
  | { type: "welcome"; sid: string; privacy: boolean; cloudCore?: boolean; pcOnline?: boolean }
  | { type: "pc_state"; online: boolean; cloudCore: boolean; cloudImage?: boolean; why?: string }
  | { type: "calendar_query"; id: string }
  | {
      type: "calendar_write";
      id: string;
      op: "create" | "update" | "delete";
      eventId?: string;
      title?: string;
      start?: number;
      end?: number;
      allDay?: boolean;
      description?: string;
      location?: string;
    }
  | { type: "ack"; itemId: string; ok: boolean; why?: string; retry?: boolean }
  | { type: "journal_ack"; batchId: string; ok: boolean; accepted?: number }
  | { type: "privacy"; on: boolean }
  | ({ type: "asks" } & PhoneAsks)
  | { type: "answer_result"; ok: boolean; text: string }
  | { type: "notice"; id: string; title: string; text: string }
  | { type: "camera_request"; id: string; goal: string; prompt?: string; auto: boolean }
  | { type: "camera_ambient_pull"; id: string; scene: CameraAmbientScene; cueText: string; trigger: CameraAmbientTriggerKind }
  | {
      type: "camera_ambient_note";
      id: number;
      at: number;
      title: string;
      summary: string;
      text?: string;
      scene: CameraAmbientScene;
      trigger: CameraAmbientTriggerKind;
      mandatory: boolean;
    }
  | { type: "timed_notice"; id: string; title: string; text: string }
  | { type: "talk_state"; state: "listening" | "off" | "no_pet"; why?: string; confirmed?: boolean; afterPlay?: boolean }
  | { type: "talk_heard"; text: string; who: string }
  | { type: "talk_text"; text: string; done: boolean }
  | { type: "talk_audio"; format: string }
  | { type: "talk_sticker"; file: string; mime: string; meaning?: string }
  | {
      type: "sticker_pack";
      items: Array<{ md5: string; file: string; meaning: string; emotion: string; size: number }>;
    }
  | { type: "sticker_asset"; file: string; mime: string }
  | {
      type: "ar_avatar_meta";
      avatarId: string;
      label: string;
      kind: "live2d" | "sprite" | "vrm" | "pmx";
      bodyForm?: "chibi" | "humanoid";
      versionHash: string;
      states: string[];
      upToDate: boolean;
      pushingAssets?: boolean;
      emotion: string;
      moodLabel: string;
      lifeSpot?: string;
      lifeActivity?: string;
    }
  | { type: "ar_avatar_asset"; avatarId: string; versionHash: string; state: string; mime: string }
  | { type: "ar_reaction"; emotion: string; text: string; at: number }
  | { type: "talk_barge_result"; ok: boolean }
  | { type: "live_state"; on: boolean; by: "auto" | "manual" | null; scene: string | null; hint?: string }
  | { type: "live_answer"; id: string; q: string; a: string; at: number }
  | { type: "scene_state"; scene: string; pcSuppress?: "typing" | "video" | "game" | ""; at: number }
  | { type: "companion_state"; on: boolean; why?: string }
  | { type: "companion_banter"; id: string; text: string; spice: 2 | 3; angle?: string; channel: "whisper" | "card"; at: number; format?: string }
  | { type: "note_ack"; id: string; rev: number; updatedAt: number; ok: boolean; localOnly?: boolean }
  | { type: "note_sync"; notes: PhoneNote[]; serverNow: number }
  | { type: "privacy_places"; places: AutoPrivacyPlace[]; at: number }
  | { type: "zone_privacy_override"; placeId?: string; at: number }
  | { type: "scan_mode_prompt"; active: boolean; batchId?: string; questId?: string; askId?: number; title?: string; spec?: string; windowSec?: number; at: number }
  | {
      type: "scan_page_result";
      batchId: string;
      pageIndex: number;
      ok: boolean;
      status: "ok" | "warn" | "retake";
      issue: string;
      blurScore: number;
      clippedEdges: string[];
      previewB64?: string;
      width: number;
      height: number;
      at: number;
    }
  | {
      type: "scan_batch_done";
      batchId: string;
      ok: boolean;
      pageCount: number;
      pdfFile?: string;
      imageFiles: string[];
      summary: string;
      verified?: boolean;
      reviewPending?: boolean;
      at: number;
    }
  | {
      type: "todos_sync";
      items: Array<{ id: number; what: string; dueAt: string; origin: "extracted" | "residue" | "told"; watched: boolean; prepped?: boolean }>;
      rev?: number;
      at: number;
    }
  | {
      type: "my_profile_card_state";
      card: OwnerProfileCardView;
      avatarBase64?: string;
      faceBase64?: string;
      note?: string;
      at: number;
    }
  | {
      type: "my_profile_card_published";
      share: ProfileCardShareView;
      at: number;
    }
  | {
      type: "profile_card_preview";
      result: ProfileCardPreviewView;
      at: number;
    }
  | {
      type: "profile_card_import_result";
      result: ProfileCardImportResultView;
      at: number;
    }
  | {
      type: "weather_sync";
      tempC: number;
      lowC?: number;
      highC?: number;
      code: "clear" | "partly_cloudy" | "cloudy" | "rain" | "snow" | "fog" | "storm";
      label: string;
      city?: string;
      rev?: number;
      updatedAt: number;
    }
  | {
      type: "smarthome_sync";
      devices: Array<{
        deviceKey: string;
        alias: string;
        domains: string[];
        online: boolean;
        powerState?: string;
        brightnessPct?: number;
        totalPowerW?: number;
        summary: string;
        metrics?: Array<{ label: string; value: string; sub?: string; active: boolean }>;
        quickSlider?: { entityId: string; domain: string; label: string; value: number; min: number; max: number; unit: string };
        quickSelect?: { entityId: string; label: string; current: string; options: string[] };
        ports?: Array<{ label: string; powerW: number; protocol?: string; active: boolean }>;
      }>;
      rev?: number;
      at: number;
    }
  | {
      type: "daily_report_sync";
      periodKey: string;
      title: string;
      moodLabel: string;
      moodScore: number;
      todosDone: number;
      todosOverdue: number;
      screenTotalMin: number;
      phoneScreenMin?: number;
      sleepMin: number | null;
      summaryText: string;
      personaNote: string;
      highlights: string[];
      isLivePreview?: boolean;
      rev?: number;
      at: number;
    }
  | {
      type: "smart_watch_sync";
      items: Array<{
        id: string;
        kind: "stock" | "ticket_sale" | "price_drop";
        title: string;
        state: string;
        detail: string;
        latestAlert?: string;
        latestAlertAt?: number;
      }>;
      rev?: number;
      at: number;
    }
  | { type: "pong"; at: number };

export interface ScanPageView {
  pageIndex: number;
  status: "ok" | "warn" | "retake";
  issue: string;
  blurScore: number;
  clippedEdges: string[];
  warped: boolean;
  width: number;
  height: number;
  at: number;
  ocrSummary?: string;
}
export interface ScanBatchGroupView {
  groupIndex: number;
  title: string;
  askId?: number;
  questId?: string;
  pageIndices: number[];
  missingPages: number[];
  pdfFile?: string;
}
export interface ScanBatchView {
  batchId: string;
  title: string;
  spec: string;
  questId?: string;
  askId?: number;
  status: "capturing" | "reviewing" | "finalized" | "discarded";
  createdAt: number;
  updatedAt: number;
  pages: ScanPageView[];
  pdfFile?: string;
  verified?: boolean;
  verifySummary?: string;
  groups?: ScanBatchGroupView[];
  filteredCount?: number;
}
export interface GetScanBatchesMsg { type: "get_scan_batches" }
export interface StartScanBatchMsg {
  type: "start_scan_batch";
  payload?: { questId?: string; askId?: number; title?: string; spec?: string; windowSec?: number };
}
export interface ScanBatchDeletePageMsg { type: "scan_batch_delete_page"; payload: { batchId: string; pageIndex: number } }
export interface ScanBatchFinalizeMsg {
  type: "scan_batch_finalize";
  payload: { batchId: string; mergePdf?: boolean; questId?: string; askId?: number; requireConfirm?: boolean };
}
export interface ScanBatchConfirmMsg { type: "scan_batch_confirm"; payload: { batchId?: string } }
export interface ScanBatchDiscardMsg { type: "scan_batch_discard"; payload: { batchId: string } }
export interface ScanBatchesMsg { type: "scan_batches"; payload: { batches: ScanBatchView[]; activeBatchId: string } }

export interface AutoPrivacyPlace {
  id: string;
  name: string;
  enabled: boolean;
  lat: number;
  lon: number;
  radiusM: number;
  wifiHashes?: string[];
  schedule?: { days: number[]; startHHMM: string; endHHMM: string };
  exitNoteReminder?: boolean;
}
export interface AutoPrivacyConfig {
  places: AutoPrivacyPlace[];
  syncPcPrivacyOnZone: boolean;
  silentBatchWechatOnZone?: boolean;
}
export interface AutoPrivacyCandidate {
  lat: number;
  lon: number;
  name: string;
  visits: number;
  days: number;
  avgMin: number;
}
export interface AutoPrivacyStateView {
  config: AutoPrivacyConfig;
  candidates: AutoPrivacyCandidate[];
  zoneActive: boolean;
  activePlaceId: string;
  activePlaceName: string;
  lastReason: "" | "enter" | "exit" | "temp_override";
  updatedAt: number;
}
export interface GetAutoPrivacyMsg { type: "get_auto_privacy" }
export interface SetAutoPrivacyMsg { type: "set_auto_privacy"; payload: AutoPrivacyConfig }
export interface OverrideZonePrivacyMsg { type: "override_zone_privacy" }
export interface AutoPrivacyStateMsg { type: "auto_privacy_state"; payload: AutoPrivacyStateView }

export interface WorkNotifyConfig {
  enabled: boolean;
  packages: string[];
  windowMin: number;
}
export interface WorkNotifyStateView {
  config: WorkNotifyConfig;
  triggerActiveUntil: number;
  lastTriggerApp: string;
}
export interface GetWorkNotifyMsg { type: "get_work_notify" }
export interface SetWorkNotifyMsg { type: "set_work_notify"; payload: Partial<WorkNotifyConfig> }
export interface WorkNotifyStateMsg { type: "work_notify_state"; payload: WorkNotifyStateView }

export interface PhoneStatusView {
  enabled: boolean;
  forced: "on" | "off" | null;
  privacy: boolean;
  relay: { configured: boolean; url: string; pinShort: string; state: string; stateAt: number };
  lan: string[];
  phones: { id: string; name: string; kind: "phone" | "watch"; pairedAt: number; online: boolean; via: "relay" | "lan" | null; lastSeenAt: number }[];
  last: { shot: number; photo: number; file: number; audio: number; where: number; usage: number; notification: number; steps: number; hello: number; bluetooth?: number; health?: number };
  mic: { lastClipAt: number; lastSpeechAt: number; clips: number };
  usage: { screenOn: boolean; app: string; at: number };
  where: { at: number; accuracyM: number | null; place: string } | null;
  steps: { today: number; motion: string; at: number; week: { day: string; steps: number }[] };
  bluetooth?: { fresh: boolean; audioPrivate: boolean; carConnected: boolean; wearableConnected: boolean; devices: PhoneBluetoothDevice[]; at: number };
  health?: {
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
  imageCloud: boolean;
  imageRestSec: number;
  watchVoiceprint?: { enrolled: boolean; updatedAt: number };
  unlabeledStrangers?: { count: number; totalUtts: number; topSize: number };
  banter?: {
    mode: "off" | "quiet" | "normal" | "chatty";
    whisper: boolean;
    respectFocus: boolean;
    envDisabled: boolean;
    todayCount: number;
    todayLimit: number;
    focusQuietNow: boolean;
  };
}
export interface GetPhoneMsg { type: "get_phone" }
export interface PhoneNoticesView {
  apps: { pkg: string; app: string; n: number; lastAt: number; skipped: boolean; why: string }[];
  recent: { at: number; line: string }[];
}
export interface GetPhoneNoticesMsg { type: "get_phone_notices" }
export interface SetPhoneNoticeAppMsg { type: "set_phone_notice_app"; payload: { pkg: string; read: boolean } }
export interface PhoneNoticesMsg { type: "phone_notices"; payload: PhoneNoticesView }
export interface SetPhoneMsg { type: "set_phone"; payload: { enabled?: boolean; relay?: { url: string; pin: string; token?: string } | null; imageCloud?: boolean; imageRestSec?: number; banter?: { mode?: "off" | "quiet" | "normal" | "chatty"; whisper?: boolean; respectFocus?: boolean } } }
export interface PhonePairNewMsg { type: "phone_pair_new"; payload: { name: string; kind?: "phone" | "watch" } }
export interface PhoneRevokeMsg { type: "phone_revoke"; payload: { id: string } }
export interface WatchPairUsbMsg { type: "watch_pair_usb"; payload: { id: string } }
export interface WatchPairUsbResultMsg { type: "watch_pair_usb_result"; payload: { id: string; ok: boolean; note: string } }
export interface ClearWatchVoiceprintMsg { type: "clear_watch_voiceprint" }
export interface PhoneStatusMsg { type: "phone_status"; payload: PhoneStatusView }
export interface PhoneHeardClip {
  id: string;
  at: number;
  durSec: number;
  state: RecordingState;
  error?: string;
  lines: { at: number; text: string; mine: boolean }[];
}
export interface PhoneHeardNote { group: string; fromMs: number; toMs: number; doing: string; points: string[] }
export interface GetPhoneHeardMsg { type: "get_phone_heard"; payload: { day: number } }
export interface PhoneHeardMsg { type: "phone_heard"; payload: { day: number; clips: PhoneHeardClip[]; notes: PhoneHeardNote[] } }
export interface DeletePhoneHeardMsg { type: "delete_phone_heard"; payload: { day: number; clipId?: string; group?: string } }
export interface PhoneVoiceCluster {
  key: string;
  size: number;
  fromMs: number;
  toMs: number;
  samples: { clip: string; from: number; to: number; text: string; at: number }[];
  guess: { label: string; personId: number; owner: boolean; score: number }[];
  named: string;
  source?: string;
  audioKind?: "phone" | "screenrec";
}
export interface GetPhoneVoicesMsg { type: "get_phone_voices"; payload: { day: number } }
export interface PhoneVoicesMsg { type: "phone_voices"; payload: { day: number; clusters: PhoneVoiceCluster[]; more: number; people: { id: number; label: string }[]; note?: string } }
export interface BindPhoneVoiceMsg { type: "bind_phone_voice"; payload: { day: number; key: string; personId?: number; newName?: string; owner?: boolean; noise?: boolean } }
export interface GetScreenrecVoicesMsg { type: "get_screenrec_voices"; payload: { day: number } }
export interface ScreenrecVoicesMsg { type: "screenrec_voices"; payload: { day: number; clusters: PhoneVoiceCluster[]; more: number; people: { id: number; label: string }[]; note?: string } }
export interface BindScreenrecVoiceMsg { type: "bind_screenrec_voice"; payload: { day: number; key: string; personId?: number; newName?: string; owner?: boolean; noise?: boolean } }
export interface VoiceprintBookView {
  people: {
    personId: number; label: string; isOwner: boolean; wechatN: number;
    phone: { id: number; n: number; centered: boolean; note: string; madeAt: string }[];
    nearfield: { id: number; n: number; source: string; note: string; madeAt: string }[];
  }[];
  noise: { id: number; n: number; madeAt: string }[];
  wechatCount: number;
  note?: string;
}
export interface GetVoiceprintBookMsg { type: "get_voiceprint_book" }
export interface VoiceprintBookMsg { type: "voiceprint_book"; payload: VoiceprintBookView }
export interface DeleteVoiceprintItemMsg { type: "delete_voiceprint_item"; payload: { kind: "phone" | "nearfield" | "wechat" | "live" | "noise"; id: number; personId?: number } }
export interface DeletePersonVoiceprintMsg { type: "delete_person_voiceprint"; payload: { personId: number; kind: "phone" | "nearfield" | "wechat" | "live" | "noise"; id: number } }
export interface RefreshVoiceBookMsg { type: "refresh_voice_book" }
export interface PhonePairingMsg { type: "phone_pairing"; payload: { id: string; name: string; kind: "phone" | "watch"; svg: string; pairB64?: string } }
export interface PersonTagMsg { type: "person_tag"; payload: { id: number; tag: string; add: boolean } }
export interface MergePersonsMsg { type: "merge_persons"; payload: { keep: number; drop: number } }
export interface DeletePersonMsg { type: "delete_person"; payload: { id: number; forget: boolean } }
export interface SyncAddressBookMsg { type: "sync_address_book" }
export interface PeopleGraphNode { id: string; kind: "owner" | "person" | "group"; label: string; personId?: number; weight: number }
export interface PeopleGraphEdge { a: string; b: string; kind: "private" | "member" | "link" | "talk"; label?: string; guess?: boolean; weight: number }
export interface GetPeopleGraphMsg { type: "get_people_graph" }
export interface ModelSetupView {
  hardware: {
    gpus: { name: string; vendor: string; vramMB: number | null }[];
    ramMB: number; cores: number; modelDir: string; diskFreeMB: number | null; ollamaInstalled: boolean;
  };
  recommendation: {
    recommended: "local" | "cloud";
    local: { ok: boolean; model: string; slow: boolean; why: string; needInstall: boolean };
    cloud: { why: string };
    summary: string;
  };
  choice: "local" | "cloud" | "";
  install: { state: string; progress: number; detail: string; model: string };
  local: { installed: boolean; running: boolean; modelReady: boolean; onGpu: boolean | null; model: string; judgeOn: boolean };
  keys: { provider: "deepseek" | "siliconflow" | "dashscope" | "mimo"; name: string; required: boolean; why: string; set: boolean; tail: string }[];
  asr: { finalize: "local" | "cloud"; cloudModel: string; models: { id: string; name: string; note: string }[]; effective: "local" | "cloud"; why: string };
  probedAt: string;
}
export interface SetAsrModeMsg { type: "set_asr_mode"; payload: { finalize?: "local" | "cloud"; cloudModel?: string } }
export interface GetModelSetupMsg { type: "get_model_setup"; payload?: { refresh?: boolean } }
export interface SetModelChoiceMsg { type: "set_model_choice"; payload: { choice: "local" | "cloud" } }
export interface CancelLocalSetupMsg { type: "cancel_local_setup" }
export interface SetApiKeyMsg { type: "set_api_key"; payload: { provider: "deepseek" | "siliconflow" | "dashscope" | "mimo"; key: string } }
export interface ModelSetupMsg { type: "model_setup"; payload: ModelSetupView }
export interface ApiKeyResultMsg { type: "api_key_result"; payload: { provider: string; ok: boolean; note: string } }

export interface TodoView {
  id: number;
  progress?: { reason: string; venue: string; inherited: boolean; held: boolean };
  what: string;
  dueAt: string;
  createdAt: string;
  origin: "extracted" | "residue" | "told";
  originNote: string;
  confidence: number | null;
  discharge: "at_time" | "on_resume" | "on_say_done";
  state: "open" | "done" | "dropped" | "invalid";
  leadMin: number;
  askedAt: string;
  remindedAt: string;
  closedAt: string;
  closedWhy: string;
  task?: { folder: string; agent: string; at: number; status?: { state: "running" | "ready" | "failed" | "done"; files?: number; note?: string }; report?: TaskWorkReportView; audit?: TaskDeliverAuditView };
  mailUpdates?: TodoMailUpdateView[];
  refined?: { prevWhat: string; at: string; summary: string };
}
export interface TaskHold { token: string; kind: "budget" | "quota"; overBudget: boolean; message: string }
export interface DeskTask { holdKind?: TaskHold["kind"]; id: string; title: string; stage: string }
export interface DeskFile { name: string; bytes: number; at: number; editable: boolean }
export interface DeskTurn { token: string; instruction: string; base: string; result: string; state: "queued"|"running"|"done"|"failed"; note: string; at: number }
export interface TaskDeskRequest { type: "task_desk"; payload: { request: string; id?: string; file?: string; historyOnly?:boolean; resume?: string; revise?: {token:string; instruction:string; digest:string} } }
export interface TaskDeskResponse { type: "task_desk_state"; payload: { request: string; id?: string; tasks?: DeskTask[]; files?: DeskFile[];
  hold?: TaskHold; turns?: DeskTurn[]; file?: string; digest?: string; preview?: string; previewError?: string; truncated?: boolean; error?: string } }
export interface QuestPanelView {
  limit: number; used: number; approvalRequired: boolean;
  jobs: { id: string; title: string; stage: string; reason: string; hold?: TaskHold; artifact: string; folder: string;
    asks: { id: number; child: number; kind: string; spec: string; who: string; proof: string; attachment: string }[] }[];
}
export interface QuestActionMsg { type: "quest_action"; payload:
  { action: "budget"; yuan: number } | { action: "retry"; id: string } | { action: "text"; ask: number; text: string } |
  { action: "file"; ask: number; name: string; base64: string } }
export interface GetTodos { type: "get_todos"; }
export interface RunTodoTaskMsg { type: "run_todo_task"; payload: { id: number } }
export interface TodoListMsg { type: "todo_list"; payload: { todos: TodoView[]; quests?: QuestPanelView; choices?: CloudChoicesView; sameCloud?: boolean;  watches?: WatchView[];  notices?: NoticesView;  routines?: RoutineView[] } }
export interface RoutineView { id: string; kind: string; what: string;  need: string; time: string; days: string; quote: string; source: string; stopped: boolean; stopWhy: string }
export interface StopRoutineMsg { type: "stop_routine"; payload: { id: string } }
export interface NoticesView { school: string; sources: { url: string; name: string; stopped: boolean }[]; topics: { topic: string; why: string; stopped: boolean }[]; found: { at: number; title: string; url: string; date: string; source: string }[] }
export interface StopNoticeSourceMsg { type: "stop_notice_source"; payload: { url?: string; topic?: string } }
export interface WatchView { id: string; todoId: number; what: string; lookFor: string;  web: boolean; active: boolean; stopWhy: string; news: { at: number; what: string; source: string; url?: string }[] }
export interface StopWatchMsg { type: "stop_watch"; payload: { id: string } }
export interface StartWatchMsg { type: "start_watch"; payload: { todoId: number } }
export interface SetTodoSameMsg { type: "set_todo_same"; payload: { cloud: boolean } }
export interface CloudChoicesView { routinesCloud: boolean; liveStrict: boolean; arrivalCloud: boolean }
export interface SetCloudChoiceMsg { type: "set_cloud_choice"; payload: { key: keyof CloudChoicesView; on: boolean } }
export interface AddTodoMsg { type: "add_todo"; payload: { what: string; dueAt?: string; leadMin?: number } }
export interface EditTodoMsg { type: "edit_todo"; payload: { id: number; what?: string; dueAt?: string; leadMin?: number } }
export interface CloseTodoMsg { type: "close_todo"; payload: { id: number; state: "done" | "dropped" | "invalid"; why: string } }
export interface ReopenTodoMsg { type: "reopen_todo"; payload: { id: number } }
export interface RevertTodoRefinementMsg { type: "revert_todo_refinement"; payload: { id: number } }

export type RecordingState = "queued" | "transcribing" | "done" | "error";
export interface RecordingView {
  id: string;
  name: string;
  bytes: number;
  uploadedAt: string;
  state: RecordingState;
  progress: number | null;
  error?: string;
  recordedAt?: string;
  recordedAtBasis?: "given" | "filename" | "mtime";
}
export interface RecordingLine {
  at: string;
  from: number;
  text: string;
  isOwner: boolean;
  speaker: string;
}
export interface RecordingTranscriptView {
  id: string;
  lines: RecordingLine[];
  speakersReliable: boolean;
  ownerLines: number;
  durationSec: number;
}
export interface GetRecordings { type: "get_recordings" }
export interface RecordingListMsg {
  type: "recording_list";
  payload: {
    recordings: RecordingView[];
    ffmpeg: { path: string; from: "setting" | "env" | "path" | "common" } | null;
  };
}
export interface SetRecordingFfmpegMsg { type: "set_recording_ffmpeg"; payload: { path: string } }
export interface RetryRecordingMsg { type: "retry_recording"; payload: { id: string } }
export interface GetRecordingTranscript { type: "get_recording_transcript"; payload: { id: string } }
export interface RecordingTranscriptMsg { type: "recording_transcript"; payload: RecordingTranscriptView | { id: string; error: string } }
export interface ScreenrecStatus {
  enabled: boolean;
  recording: boolean;
  why: string;
  dir: string;
  dirIsDefault: boolean;
  keepHours: number;
  transcriptKeepDays?: number;
  audioSegments: number;
  frames: number;
  transcripts: number;
  transcribing: boolean;
  bytes: number;
  lastAudioAt: string | null;
  lastFrameAt: string | null;
  audioLive: boolean;
  sensitive: string[];
  sensitiveNow: boolean;
  heard: string;
}
export interface ScreenrecLine {
  at: string; text: string; music: boolean;  source: string;
  raw?: string; unsure?: boolean;
  self?: boolean;
}
export interface GetScreenrec { type: "get_screenrec" }
export interface GetScreenrecLines { type: "get_screenrec_lines" }
export interface ScreenrecNoteView {
  id: string;
  from: string;
  to: string;
  doing: string;
  points: string[];
  dropped: number;
  blocked: boolean;
  inMemory: boolean;
  related: number;
  source: string;
}
export interface GetScreenrecNotes { type: "get_screenrec_notes" }
export interface ScreenrecNotesMsg { type: "screenrec_notes"; payload: { notes: ScreenrecNoteView[];  extractor: string } }
export interface DeleteScreenrecNoteMsg { type: "delete_screenrec_note"; payload: { id: string } }
export interface ScreenrecLinesMsg { type: "screenrec_lines"; payload: { lines: ScreenrecLine[] } }
export interface SetScreenrecMsg { type: "set_screenrec"; payload: { enabled?: boolean;  dir?: string | null; sensitive?: string[] } }
