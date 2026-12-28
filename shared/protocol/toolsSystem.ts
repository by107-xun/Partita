import type { AvatarSettings, AvatarSettingsPatch } from "./avatarPersona";
import type { PeopleGraphEdge, PeopleGraphNode, PhoneCalendarItem } from "./lifeDevices";

export type ModelSlotId =
  | "chat"
  | "fast_judge"
  | "vision"
  | "extract"
  | "social_todo"
  | "quest_review"
  | "live_answer";

export type ModelProviderKind =
  | "ollama"
  | "deepseek"
  | "siliconflow"
  | "dashscope"
  | "zhipu"
  | "openrouter"
  | "openai"
  | "custom";

export type ModelRoutingPresetId =
  | "dual_recommended"
  | "local_first"
  | "deepseek_only"
  | "siliconflow_only"
  | "siliconflow_saver";

export interface ModelProviderView {
  id: string;
  kind: ModelProviderKind;
  name: string;
  baseUrl: string;
  builtin: boolean;
  recommended?: boolean;
  badge?: string;
  configured: boolean;
  keyTail: string;
  suggestedModels: string[];
  supportsVision?: boolean;
}

export interface SlotFallbackConfig {
  enabled: boolean;
  mode: "local" | "cloud";
  providerId: string;
  model: string;
}

export interface ModelSlotConfig {
  id: ModelSlotId;
  mode: "local" | "cloud";
  providerId: string;
  model: string;
  fallback?: SlotFallbackConfig;
}

export interface ModelSlotView extends ModelSlotConfig {
  label: string;
  desc: string;
  effective: string;
  note?: string;
}

export interface ModelRoutingView {
  providers: ModelProviderView[];
  slots: ModelSlotView[];
  localModels: string[];
  localRunning: boolean;
  privacyActive: boolean;
  presets: { id: ModelRoutingPresetId; name: string; platforms: string; desc: string }[];
}

export interface GetModelRoutingMsg { type: "get_model_routing"; payload?: { refreshLocal?: boolean } }
export interface SaveModelProviderMsg {
  type: "save_model_provider";
  payload: {
    id: string;
    kind?: ModelProviderKind;
    name?: string;
    baseUrl?: string;
    apiKey?: string;
    clearKey?: boolean;
    suggestedModels?: string[];
  };
}
export interface DeleteModelProviderMsg { type: "delete_model_provider"; payload: { id: string } }
export interface TestModelProviderMsg {
  type: "test_model_provider";
  payload: { id: string; baseUrl?: string; apiKey?: string };
}
export interface SetModelSlotMsg {
  type: "set_model_slot";
  payload: {
    id: ModelSlotId;
    mode: "local" | "cloud";
    providerId: string;
    model: string;
    fallback?: SlotFallbackConfig;
  };
}
export interface ApplyModelPresetMsg { type: "apply_model_preset"; payload: { preset: ModelRoutingPresetId } }
export interface ModelRoutingMsg { type: "model_routing"; payload: ModelRoutingView }
export interface ModelProviderTestResultMsg {
  type: "model_provider_test_result";
  payload: { id: string; ok: boolean; note: string; models?: string[] };
}
export interface PeopleGraphMsg { type: "people_graph"; payload: { nodes: PeopleGraphNode[]; edges: PeopleGraphEdge[] } }
export interface SetPeopleGuessMsg { type: "set_people_guess"; payload: { mode: "off" | "local" | "cloud" } }
export interface AddressBookSyncedMsg { type: "address_book_synced"; payload: { ok: boolean; people: number; tags: number; note: string } }

export interface UsageDay {
  day: string;
  calls: number;
  prompt_tokens: number;
  cached_tokens?: number;
  completion_tokens: number;
  cost_cny?: number;
}

export interface UsageModuleItem {
  slot: string;
  caller: string;
  model: string;
  calls: number;
  prompt_tokens: number;
  cached_tokens: number;
  completion_tokens: number;
  cost_cny: number;
}

export type BudgetModuleKey =
  | "todo_extract"
  | "event_timeline"
  | "ambient_life"
  | "people_and_reply"
  | "vision_ambient";
export type BudgetModulePolicy = "always" | "hard" | "soft";
export type BudgetModulePolicies = Record<BudgetModuleKey, BudgetModulePolicy>;

export interface UsageBudgetView {
  enabled: boolean;
  softCapCny: number;
  hardCapCny: number;
  modules?: BudgetModulePolicies;
  todayCostCny: number;
  level: "ok" | "soft" | "hard";
  blockedToday: number;
}

export interface UsageGateStats {
  day: string;
  l0Skipped: number;
  l1Skipped: number;
  passed: number;
  fastTracked: number;
  failOpened: number;
}

export interface GetUsage { type: "get_usage"; }
export interface SetBudgetGuard {
  type: "set_budget_guard";
  payload: {
    enabled?: boolean;
    softCapCny?: number;
    hardCapCny?: number;
    modules?: Partial<BudgetModulePolicies>;
  };
}
export interface UsageStats {
  type: "usage_stats";
  payload: {
    days: UsageDay[];
    total: UsageDay;
    priceInPerM: number;
    priceOutPerM: number;
    byModule?: UsageModuleItem[];
    budget?: UsageBudgetView;
    gateStats?: UsageGateStats;
  };
}

export type WorkSkillKind = "app" | "command" | "agent";
export interface WorkSkill {
  id: string;
  name: string;
  desc: string;
  kind: WorkSkillKind;
  target: string;
  cwd: string;
  confirm: boolean;
  timeoutSec: number;
  fallback?: boolean;
  updatedAt: string;
}
export type WorkTaskStatus = "running" | "done" | "failed" | "canceled";
export type WorkTaskProvider = "local" | "agenthub";
export interface WorkTask {
  id: number;
  skillId: string;
  skillName: string;
  kind: WorkSkillKind;
  input: string;
  status: WorkTaskStatus;
  output: string;
  startedAt: string;
  endedAt: string;
  source: "chat" | "manual";
  cwd?: string;
  provider?: WorkTaskProvider;
  requestId?: string;
  conversationId?: string;
  externalTaskId?: string;
  externalTaskCode?: string;
  externalState?: string;
  agent?: string;
  routeId?: string;
  target?: string;
}
export interface GetWorkSkills { type: "get_work_skills"; }
export interface SaveWorkSkillMsg { type: "save_work_skill"; payload: { skill: WorkSkill }; }
export interface DeleteWorkSkillMsg { type: "delete_work_skill"; payload: { id: string }; }
export interface RunWorkSkillMsg { type: "run_work_skill"; payload: { id: string; input?: string }; }
export interface CancelWorkTaskMsg { type: "cancel_work_task"; payload: { id: number }; }
export interface GetWorkTasks { type: "get_work_tasks"; }
export interface GetInstalledApps { type: "get_installed_apps"; }
export interface WorkSkillsMsg { type: "work_skills"; payload: { skills: WorkSkill[] }; }
export interface WorkTasksMsg { type: "work_tasks"; payload: { tasks: WorkTask[] }; }
export interface InstalledAppsMsg { type: "installed_apps"; payload: { apps: { name: string; path: string }[] }; }

export type HandKind = "agent" | "mcp" | "device";
export interface HandView {
  id: string;
  name: string;
  kind: HandKind;
  installed: boolean;
  binPath: string;
  enabled: boolean;
  good: string;
  canProject: boolean;
  projectCount: number;
  installCmd: string;
  undoCmd: string;
}
export interface GetHands { type: "get_hands"; }
export interface SetHandEnabledMsg { type: "set_hand_enabled"; payload: { id: string; on: boolean }; }
export interface InstallHandMsg { type: "install_hand"; payload: { id: string }; }
export interface UninstallHandMsg { type: "uninstall_hand"; payload: { id: string }; }
export interface HandInstallLogMsg { type: "hand_install_log"; payload: { id: string; line: string; done?: boolean; ok?: boolean }; }
export interface HandsMsg { type: "hands"; payload: { hands: HandView[] }; }
export interface CliHandHealthView {
  id: string;
  name: string;
  installed: boolean;
  enabled: boolean;
  binPath: string;
  version: string;
  authDetected: boolean;
  ccSwitchDetected: boolean;
  status: "ready" | "cooldown" | "no_auth" | "missing";
  cooldownReason?: string;
  cooldownUntil?: number;
  note: string;
}
export interface ProbeHandsHealthReq { type: "probe_hands_health"; payload?: { force?: boolean }; }
export interface MarkHandCooldownReq { type: "mark_hand_cooldown"; payload: { id: string; cooldown: boolean; reason?: string }; }
export interface HandsHealthMsg { type: "hands_health"; payload: { ccSwitchInstalled: boolean; probedAt: number; items: CliHandHealthView[] }; }

export interface GetFilePolicy { type: "get_file_policy"; }
export interface SetBackupMsg { type: "set_backup"; payload: { on?: boolean; dir?: string;  outDir?: string;  outShortcut?: boolean }; }
export type AutoLevelView = "ask_each" | "per_job" | "hands_off";
export interface SetAutoLevelMsg { type: "set_auto_level"; payload: { level: AutoLevelView }; }
export interface SetOutboundAskMsg { type: "set_outbound_ask"; payload: { on: boolean }; }
export interface SetHandbookRulesMsg { type: "set_handbook_rules"; payload: { text: string }; }
export interface FilePolicyMsg {
  type: "file_policy";
  payload: {
    backup: { on: boolean; dir: string };
    outDir: string;
    outShortcut: boolean;
    outLnk: string;
    auto: AutoLevelView;
    outboundAsk: boolean;
    freePlaces: string[];
    forbidden: string[];
    rules: string;
    handbook: string;
  };
}

export interface GetAvatarSettings { type: "get_avatar_settings"; }
export interface SetAvatarSettings { type: "set_avatar_settings"; payload: AvatarSettingsPatch; }
export interface AvatarSettingsMsg { type: "avatar_settings"; payload: AvatarSettings; }

export interface LocalModelStatus {
  installed: boolean;
  running: boolean;
  modelReady: boolean;
  onGpu: boolean | null;
  model: string;
  judgeOn: boolean;
  privateViaCloud: boolean;
  privacyBlocksCloud: boolean;
  autostart: boolean;
  note: string;
}
export interface GetLocalModel { type: "get_local_model"; }
export interface SetLocalModel {
  type: "set_local_model";
  payload: { judgeOn?: boolean; privateViaCloud?: boolean; autostart?: boolean; action?: "start" | "stop" };
}
export interface LocalModelMsg { type: "local_model"; payload: LocalModelStatus; }

export interface McpToolView {
  id: string; name: string; description: string;
  risk: "read" | "act";
  trusted: boolean;
}
export interface McpServerView {
  id: string;
  connected: boolean;
  serverName: string;
  toolCount: number;
  note: string;
  transport: "stdio" | "http";
  url?: string;
  remote?: boolean;
  presetId?: string;
  tools: McpToolView[];
}
export interface McpPresetView {
  id: string;
  name: string;
  summary: string;
  transport: "stdio" | "http";
  suggestedId: string;
  url?: string;
  command?: string;
  args?: string[];
  secretFields: Array<{ target: "header" | "env"; key: string; label: string; placeholder: string; optional?: boolean }>;
  docsUrl: string;
  tags: string[];
}
export interface McpCandidateView {
  id: string;
  transport?: "stdio" | "http";
  command: string;
  args: string[];
  url?: string;
  presetId?: string;
  source: "npm" | "command" | "url" | "registry" | "preset";
  packageName?: string;
  description?: string;
  version?: string;
  maintainers?: string[];
  firstPublished?: string;
  lastPublished?: string;
  weeklyDownloads?: number;
  repo?: string;
  warnings: string[];
}
export interface WorkOutcomeMsg {
  type: "work_outcome";
  payload: { ok: boolean; what: string; nonce: number };
}

export interface GetPendingAskMsg { type: "get_pending_ask" }
export interface PendingAskMsg {
  type: "pending_ask";
  payload: {
    waiting: boolean;
    what: string;
    kind?: string;
    detail?: string;
  };
}
export interface AnswerPendingMsg { type: "answer_pending"; payload: { ok: boolean;  alreadyDone?: boolean;  guide?: string } }

export interface GetMcp { type: "get_mcp"; }

export interface WechatStatusView {
  enabled: boolean;
  pullUrl: string;
  dashboardUrl: string;
  reachable: boolean;
  privacyBlocking: boolean;
  groups: { id: string; name: string; on: boolean; auto?: number; off?: boolean }[];
  autoGroups: boolean;
  scanningGroups?: boolean;
  activeDays: number;
  lastPollAt: number | null;
  lastPollTotal: number;
  lookbackDays: number;
  lookupLines: number;
  backupDbDirs: string[];
  backupOutputDir: string;
  tool: { path: string; autoStart: boolean; running: boolean; ours: boolean; launchable: boolean; candidates: string[];
    ffmpeg: string };
  imageCloud: boolean;
  watch?: {
    dingQuietSec: number; dingMaxSec: number; walMinMin: number; walMaxMin: number; hourlyMax: number;
    dingsToday: number; decryptsHour: number; lastReadAt: number; lastReason: string; walBackoffMin: number;
  };
}
export interface PetStickerMsg { type: "pet_sticker"; payload: { dataUrl: string; file?: string; meaning?: string } }
export interface ListenSkippedMsg {
  type: "listen_skipped";
  payload?: { mode?: string; reason?: string };
}
export interface WorkStepMsg { type: "work_step"; payload: { text: string } }
export interface FileIndexView {
  ready: boolean; running: boolean; lookingImages: boolean;
  settings: { driveChoice: Record<string, boolean>; images: "off" | "cloud" | "local"; imageFolders: string[] };
  roots: { path: string; label: string; role: "active" | "storage"; decision: "in" | "ask" | "out"; reason: string; docs: number; files: number; lastScan: number }[];
  files: number; docsRead: number; imagesSeen: number; dbMB: number;
  lastRun: { at: number; mode: string; summary: string } | null;
  owners: { mine: number; likely: number; app: number; dsh: number; not: number };
  myFolders: { path: string; owner: "mine" | "likely" | "not"; by: string; reason: string; docs: number; similar: number; inside: number }[];
  pendingMarks: number;
  progress: FileIndexProgress | null;
  makingHabits?: boolean;
  habits?: { at: number; folders: number; rules: { scene: string; where: string; naming: string; why: string; evidence: string[] }[] } | null;
}
export interface GetFileIndexMsg { type: "get_file_index" }
export interface SetFileIndexMsg { type: "set_file_index"; payload: { drive?: { letter: string; on: boolean | null }; images?: "off" | "cloud" | "local"; addImageFolder?: string; removeImageFolder?: string; rescan?: boolean; markFolder?: { path: string; owner: "mine" | "not" | null }; redoHabits?: boolean } }
export interface FileIndexMsg { type: "file_index"; payload: FileIndexView }
export interface FileIndexProgress { text: string; done?: number; of?: number; startedAt: number }
export interface FileIndexProgressMsg { type: "file_index_progress"; payload: FileIndexProgress | null }
export interface GetWechat { type: "get_wechat"; }
export interface SetWechatMsg { type: "set_wechat"; payload: { enabled?: boolean; pullUrl?: string; dashboardUrl?: string; addGroup?: string; removeGroup?: string; autoGroups?: boolean; scanGroups?: boolean; activeDays?: number; lookbackDays?: number; lookupLines?: number; backupDbDirs?: string[]; backupOutputDir?: string; toolPath?: string; toolAutoStart?: boolean; dingQuietSec?: number; dingMaxSec?: number; walMinMin?: number; walMaxMin?: number; hourlyMax?: number; imageCloud?: boolean } }
export interface WechatToolMsg { type: "wechat_tool"; payload: { action: "start" | "stop" } }
export interface WechatFfmpegMsg { type: "wechat_ffmpeg"; payload: { action: "scan" } | { action: "use"; path: string } | { action: "download" } }
export interface WechatFfmpegProgressMsg { type: "wechat_ffmpeg_progress"; payload: { text: string } }
export interface WechatFfmpegListMsg { type: "wechat_ffmpeg_list"; payload: { items: { path: string; mb: number; version: string; hevc: boolean }[] } }
export interface WechatToolResultMsg { type: "wechat_tool_result"; payload: { ok: boolean; msg: string } }
export interface WechatDetectDbs { type: "wechat_detect_dbs"; }
export interface WechatDbDirsMsg { type: "wechat_db_dirs"; payload: { dirs: { path: string; lastAt: number | null; bytes: number }[] } }
export interface WechatReadNow { type: "wechat_read_now"; }
export interface WechatSoundMsg { type: "wechat_sound"; payload: { durMs: number; peak: number } }
export interface WechatReadProgressMsg { type: "wechat_read_progress"; payload: { text: string } }
export interface WechatStatusMsg { type: "wechat_status"; payload: WechatStatusView; }
export interface WechatReadResultMsg { type: "wechat_read_result"; payload: { total: number; primed: number; sessions: number } }

export interface ToolRunView {
  id: number;
  tool: string;
  arg: string;
  ok: boolean;
  ms: number;
  summary: string;
  source: string;
  feedback: "" | "good" | "bad";
  at: number;
}
export interface GetToolRuns { type: "get_tool_runs"; payload?: { limit?: number } }
export interface SetToolFeedbackReq {
  type: "set_tool_feedback";
  payload: { id: number; feedback: "" | "good" | "bad" };
}
export interface ToolRunsMsg { type: "tool_runs"; payload: { runs: ToolRunView[] } }
export interface McpResolveReq { type: "mcp_resolve"; payload: { input: string } }
export interface McpResolveResult {
  type: "mcp_resolved";
  payload: { input: string; candidates: McpCandidateView[]; note: string };
}
export interface McpInstallReq {
  type: "mcp_install";
  payload: {
    id: string;
    transport?: "stdio" | "http";
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    cwd?: string;
    url?: string;
    headers?: Record<string, string>;
    presetId?: string;
  };
}
export interface McpUninstallReq { type: "mcp_uninstall"; payload: { id: string } }
export interface McpReconnectReq { type: "mcp_reconnect"; payload: { id: string } }
export interface McpTrustReq { type: "mcp_trust"; payload: { capId: string; trusted: boolean } }
export interface McpMsg { type: "mcp"; payload: { servers: McpServerView[]; presets?: McpPresetView[]; note?: string } }

export interface AgentSkillView {
  id: string;
  source: "partita" | "claude" | "codex" | "agents" | "dsh";
  sourceLabel: string;
  slug: string;
  name: string;
  description: string;
  skillFile: string;
  enabled: boolean;
  managed: boolean;
  hasScripts: boolean;
  scriptFiles: string[];
  warnings: string[];
  bodyChars: number;
  tags: string[];
}
export interface SkillImportPreviewView {
  slug: string;
  name: string;
  description: string;
  origin: "paste" | "folder" | "github";
  sourceRef: string;
  hasScripts: boolean;
  scriptFiles: string[];
  warnings: string[];
  bodyPreview: string;
  rawMarkdown: string;
}
export interface GetAgentSkillsReq { type: "get_agent_skills" }
export interface SetAgentSkillEnabledReq { type: "set_agent_skill_enabled"; payload: { id: string; enabled: boolean } }
export interface PreviewAgentSkillReq {
  type: "preview_agent_skill";
  payload: { kind: "paste" | "folder" | "github"; content: string; slugHint?: string };
}
export interface ImportAgentSkillReq {
  type: "import_agent_skill";
  payload: { slug: string; rawMarkdown?: string; folderPath?: string; enable?: boolean };
}
export interface DeleteAgentSkillReq { type: "delete_agent_skill"; payload: { id: string } }
export interface AgentSkillsMsg { type: "agent_skills"; payload: { skills: AgentSkillView[]; note?: string } }
export interface AgentSkillPreviewMsg {
  type: "agent_skill_preview";
  payload: { ok: boolean; preview?: SkillImportPreviewView; note?: string };
}

export interface WritePreviewView {
  id: string;
  toolId: string;
  channel: "calendar" | "mail" | "mcp" | "other";
  actionName: string;
  summary: string;
  fields: Record<string, string>;
  warnings: string[];
  hardFloor: boolean;
  createdAt: number;
  expiresAt: number;
}
export interface GetPhoneCalendarReq { type: "get_phone_calendar" }
export interface CalendarWritePreviewReq {
  type: "calendar_write_preview";
  payload: {
    op: "create" | "update" | "delete";
    eventId?: string;
    title?: string;
    start?: number;
    end?: number;
    allDay?: boolean;
    description?: string;
    location?: string;
  };
}
export interface CalendarWriteConfirmReq { type: "calendar_write_confirm"; payload: { previewId: string } }
export interface CalendarWriteCancelReq { type: "calendar_write_cancel"; payload: { previewId: string } }
export interface PhoneCalendarStateMsg {
  type: "phone_calendar_state";
  payload: {
    items: PhoneCalendarItem[];
    readable: boolean;
    writable: boolean;
    pendingPreviews: WritePreviewView[];
    note?: string;
  };
}
export interface WriteActionResultMsg {
  type: "write_action_result";
  payload: { channel: "calendar" | "mail"; ok: boolean; verified: boolean; detail: string; previewId?: string };
}

export interface MailConfigView {
  enabled: boolean;
  preset: "qq" | "163" | "custom";
  email: string;
  hasAuthCode: boolean;
  displayName: string;
  smtpHost: string;
  smtpPort: number;
  imapHost: string;
  imapPort: number;
  draftsFolder: string;
  inboxSyncEnabled: boolean;
}
export interface MailInboxItemView {
  id: string;
  from: string;
  subject: string;
  preview: string;
  at: number;
  unread: boolean;
}
export interface GetMailStateReq { type: "get_mail_state" }

export type RanaConnectionModeView = "auto" | "builtin" | "cloud" | "local" | "off";
export interface RanaPlatformAuthView {
  platform: "bilibili" | "douyin";
  loggedIn: boolean;
  accountName: string;
  accountId: string;
  loginMethod: "qrcode" | "browser" | "cookie" | "none";
  updatedAt: number;
  verifiedAt: number;
  expiresHint: string;
  cookieCount: number;
}
export interface BuiltinRanaStatsView {
  totalItems: number;
  bilibiliCount: number;
  douyinCount: number;
  otherCount: number;
  notedCount: number;
  digestCount: number;
  lastSyncAt: number;
  lastError: string;
}
export interface RanaConfigView {
  mode: RanaConnectionModeView;
  localUrl: string;
  hasLocalToken: boolean;
  autoReadFavsyncConfig: boolean;
  detectedLocalFile: boolean;
  builtinEnabled: boolean;
  builtinAutoSync: boolean;
  builtinAiNotes: boolean;
  builtinStats: BuiltinRanaStatsView;
  accounts: {
    bilibili: RanaPlatformAuthView;
    douyin: RanaPlatformAuthView;
  };
  activeRoute: "cloud" | "builtin" | "local" | "none";
  ready: boolean;
}
export interface GetRanaStateReq { type: "get_rana_state" }
export interface SaveRanaConfigReq {
  type: "save_rana_config";
  payload: {
    mode?: RanaConnectionModeView;
    localUrl?: string;
    localToken?: string;
    clearLocalToken?: boolean;
    autoReadFavsyncConfig?: boolean;
    builtinEnabled?: boolean;
    builtinAutoSync?: boolean;
    builtinAiNotes?: boolean;
  };
}
export interface TestRanaConnectionReq { type: "test_rana_connection" }
export interface SyncRanaKnowledgeReq { type: "sync_rana_knowledge" }
export interface RanaAuthActionReq {
  type: "rana_auth_action";
  payload: {
    action:
      | "bili_qr_start"
      | "bili_qr_poll"
      | "bili_qr_cancel"
      | "browser_open"
      | "browser_capture"
      | "browser_close"
      | "import_cookie"
      | "verify"
      | "logout"
      | "sync_builtin"
      | "generate_digest";
    platform?: "bilibili" | "douyin";
    qrcodeKey?: string;
    rawCookie?: string;
  };
}
export interface RanaQrSessionView {
  ok: boolean;
  status: "waiting" | "scanned" | "confirmed" | "expired" | "error";
  qrcodeKey?: string;
  qrDataUrl?: string;
  expiresAt?: number;
  note: string;
}
export interface RanaFusionView {
  total: number;
  videoCount: number;
  articleCount: number;
  digestCount: number;
  videoMemesLearned: number;
  topTopics: { topic: string; count: number }[];
  lastSyncAt: number;
  toneSampleCount: number;
  toneHabits: string[];
}
export interface RanaStateMsg {
  type: "rana_state";
  payload: { config: RanaConfigView; fusion?: RanaFusionView; qr?: RanaQrSessionView | null; note?: string };
}

export interface MiniSkydiveStatusView {
  enabled: boolean;
  installed: boolean;
  installDir: string;
  mcpCommand: string;
  daemonPort: number;
  target: "auto" | "phone";
  autoStartDaemon: boolean;
  daemonOnline: boolean;
  daemonManagedByPartita: boolean;
  daemonUrl: string;
  daemonModel: string;
  daemonHasToken: boolean;
  mcpConnected: boolean;
  mcpToolCount: number;
  dshInjected: boolean;
}
export interface GetMiniSkydiveStateReq { type: "get_miniskydive_state" }
export interface SetMiniSkydiveDeepLinkReq {
  type: "set_miniskydive_deep_link";
  payload: {
    enabled: boolean;
    installDir?: string;
    daemonPort?: number;
    target?: "auto" | "phone";
    autoStartDaemon?: boolean;
  };
}
export interface MiniSkydiveActionReq {
  type: "miniskydive_action";
  payload: { action: "start_daemon" | "stop_daemon" | "sync_vision_model" | "sync_chat_model" | "emergency_stop" };
}
export interface MiniSkydiveStateMsg {
  type: "miniskydive_state";
  payload: { status: MiniSkydiveStatusView; note?: string };
}
export interface SaveMailConfigReq {
  type: "save_mail_config";
  payload: {
    enabled?: boolean;
    preset?: "qq" | "163" | "custom";
    email?: string;
    authCode?: string;
    clearAuthCode?: boolean;
    displayName?: string;
    smtpHost?: string;
    smtpPort?: number;
    imapHost?: string;
    imapPort?: number;
    draftsFolder?: string;
    inboxSyncEnabled?: boolean;
  };
}
export interface TestMailConnectionReq { type: "test_mail_connection" }
export interface SyncMailInboxReq { type: "sync_mail_inbox" }
export interface MailWritePreviewReq {
  type: "mail_write_preview";
  payload: { mode: "draft" | "send"; to: string[]; cc?: string[]; subject: string; text: string };
}
export interface MailWriteConfirmReq { type: "mail_write_confirm"; payload: { previewId: string } }
export interface MailWriteCancelReq { type: "mail_write_cancel"; payload: { previewId: string } }
export interface MailStateMsg {
  type: "mail_state";
  payload: {
    config: MailConfigView;
    inbox: MailInboxItemView[];
    lastSyncAt: number;
    pendingPreviews: WritePreviewView[];
    note?: string;
  };
}

export interface LoreView {
  id: number;
  capId: string;
  capName: string;
  note: string;
  hits: number;
  at: number;
}
export interface AutonomyView {
  capId: string;
  capName: string;
  verdict: "run" | "ask" | "offer";
  why: string;
  grantsLeft: number;
  destructive: boolean;
  trusted: boolean;
  ok: number; fail: number; bad: number;
}
export interface GetLore { type: "get_lore" }
export interface DeleteLoreReq { type: "delete_lore"; payload: { id: number } }
export interface QuotaViewMsg { used: number; cap: number; left: number; over: boolean }
export interface LoreMsg { type: "lore"; payload: { notes: LoreView[]; autonomy: AutonomyView[]; quota: QuotaViewMsg } }
