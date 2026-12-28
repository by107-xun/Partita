<script setup lang="ts">
import { ref, reactive, computed, defineAsyncComponent, watch, nextTick, onMounted, onUnmounted } from "vue";
import "./theme.css";
import { appearance } from "./theme";
import AppearancePopover from "./AppearancePopover.vue";
import TodayBentoView from "./TodayBentoView.vue";
import type { SkyHighlightRange } from "./MemorySkyView.vue";
import UiIcon from "../components/UiIcon.vue";
const UnifiedInboxView = defineAsyncComponent(() => import("./UnifiedInboxView.vue"));
const TodoWorkspaceView = defineAsyncComponent(() => import("./TodoWorkspaceView.vue"));
const LifePlayXrPanel = defineAsyncComponent(() => import("./LifePlayXrPanel.vue"));
const PeriodicReportsView = defineAsyncComponent(() => import("./PeriodicReportsView.vue"));
import CinematicBootOverlay, { type BootStyle } from "../components/CinematicBootOverlay.vue";
import type { EventCardView, CloudChoicesView, NoticesView, RoutineView, WatchView } from "../../shared/protocol";
import { AVATAR_PORT, BRAIN_PORT, type ServerToClient, type TimezoneMode, type TimezoneStateView, type MemoryFact, type MemoryEpisode, type MemoryRule, type UsageDay, type RuntimeStatus, type PersonaCard, type TodoView, type RecordingView, type RecordingListMsg, type RecordingTranscriptView, type PeopleListMsg, type NameCandidatesMsg, type MeetingOfferView, type ScreenrecStatus, type SetScreenrecMsg, type ScreenrecLine, type ScreenrecNoteView, type AsrFix, type ObservedItemView, type EventOfferView, type ReplySuggestionView, type PreparedAnswerView, type LiveStateView, type FileIndexView, type SetFileIndexMsg } from "../../shared/protocol";
import { applyServerSettings, setAvatarTransport } from "../avatarSettings";
import WorkSkillsPanel from "./WorkSkillsPanel.vue";
import PersonaStudioPanel from "./PersonaStudioPanel.vue";
import ChatHistoryView from "./ChatHistoryView.vue";
import SystemDiagnosticsPanel from "./SystemDiagnosticsPanel.vue";
import MemoryBookPanel from "./MemoryBookPanel.vue";
import PeoplePanel from "./PeoplePanel.vue";
import SettingsPanel from "./SettingsPanel.vue";
import IntegrationsPanel from "./IntegrationsPanel.vue";
import { appDate, appDateTime, appHms, appLocalInputToIso, setAppTimeZone } from "../utils/time";
import type VisionPanelComp from "./VisionPanel.vue";
import type SmartHomePanelComp from "./SmartHomePanel.vue";
import type PhonePanelComp from "./PhonePanel.vue";
import type WatchPanelComp from "./WatchPanel.vue";
import type WechatPanelComp from "./WechatPanel.vue";
import type ScreenTimePanelComp from "./ScreenTimePanel.vue";
import type VoiceSettingsPanelComp from "./VoiceSettingsPanel.vue";
import type TaskDeskComp from "./TaskDesk.vue";
import type SessionsPanelComp from "./SessionsPanel.vue";
import type EventsPanelComp from "./EventsPanel.vue";
import type ShapeStudioPanelComp from "./ShapeStudioPanel.vue";
const VisionPanel = defineAsyncComponent(() => import("./VisionPanel.vue"));
const SmartHomePanel = defineAsyncComponent(() => import("./SmartHomePanel.vue"));
const PhonePanel = defineAsyncComponent(() => import("./PhonePanel.vue"));
const WatchPanel = defineAsyncComponent(() => import("./WatchPanel.vue"));
const DeskScreenPanel = defineAsyncComponent(() => import("./DeskScreenPanel.vue"));
const WechatPanel = defineAsyncComponent(() => import("./WechatPanel.vue"));
const QqPanel = defineAsyncComponent(() => import("./QqPanel.vue"));
const ScreenTimePanel = defineAsyncComponent(() => import("./ScreenTimePanel.vue"));
const VoiceSettingsPanel = defineAsyncComponent(() => import("./VoiceSettingsPanel.vue"));
const TaskDesk = defineAsyncComponent(() => import("./TaskDesk.vue"));
const CampaignPanel = defineAsyncComponent(() => import("./CampaignPanel.vue"));
const CompanionDepthPanel = defineAsyncComponent(() => import("./CompanionDepthPanel.vue"));
const SessionsPanel = defineAsyncComponent(() => import("./SessionsPanel.vue"));
const EventsPanel = defineAsyncComponent(() => import("./EventsPanel.vue"));
const ShapeStudioPanel = defineAsyncComponent(() => import("./ShapeStudioPanel.vue"));
const FeatureGuideDrawer = defineAsyncComponent(() => import("./FeatureGuideDrawer.vue"));
const OnboardingWizardModal = defineAsyncComponent(() => import("./OnboardingWizardModal.vue"));
const ModuleGateBanner = defineAsyncComponent(() => import("./ModuleGateBanner.vue"));
const featureGuideOpen = ref(false);
const onboardingOpen = ref(false);
function onGlobalGuideHotkey(ev: KeyboardEvent) {
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "k") {
    ev.preventDefault();
    featureGuideOpen.value = !featureGuideOpen.value;
  }
}
onMounted(() => window.addEventListener("keydown", onGlobalGuideHotkey));
onUnmounted(() => window.removeEventListener("keydown", onGlobalGuideHotkey));

const fileIdx = ref<FileIndexView>({ ready: false, running: false, lookingImages: false, settings: { driveChoice: {}, images: "off", imageFolders: [] }, roots: [], files: 0, docsRead: 0, imagesSeen: 0, dbMB: 0, lastRun: null, owners: { mine: 0, likely: 0, app: 0, dsh: 0, not: 0 }, myFolders: [], pendingMarks: 0, progress: null });
const fileNow = ref(Date.now());
let fileNowTimer: number | undefined;
function fileElapsed(startedAt: number): string {
  const sec = Math.max(0, Math.round((fileNow.value - startedAt) / 1000));
  return sec < 60 ? `${sec} 秒` : `${Math.floor(sec / 60)} 分 ${sec % 60} 秒`;
}
const markFolderDraft = ref("");
const folderAnswered = (by: string) => by === "owner" || by === "same";
const foldersToAsk = computed(() => fileIdx.value.myFolders.filter((f) => !folderAnswered(f.by)));
const foldersMarked = computed(() => fileIdx.value.myFolders.filter((f) => folderAnswered(f.by)));
function fileMarkFolder(path: string, owner: "mine" | "not" | null) {
  if (!path.trim()) return;
  const row = fileIdx.value.myFolders.find((f) => f.path === path);
  if (row) { row.by = owner === null ? "guess" : "owner"; if (owner) row.owner = owner; }
  fileSet({ markFolder: { path: path.trim(), owner } });
}
const imageFolderDraft = ref("");
function fileSet(payload: SetFileIndexMsg["payload"]) { wsSend({ type: "set_file_index", payload }); }
function fileDriveSet(path: string, on: boolean | null) { fileSet({ drive: { letter: path.slice(0, 1), on } }); }
function fileAddImageFolder() { const d = imageFolderDraft.value.trim(); if (d) { fileSet({ addImageFolder: d }); imageFolderDraft.value = ""; } }
const fileRoleText = (r: FileIndexView["roots"][number]) => r.decision !== "in" ? "" : r.role === "active" ? "常用 · 每天读改过的" : "存放 · 每周读一次";
const fileDecisionText = { in: "扫", ask: "拿不准", out: "不扫" } as const;
const isDriveRoot = (p: string) => /^[A-Z]:\\$/i.test(p);

const deskPanel=ref<InstanceType<typeof TaskDeskComp>>();
const deskRoute = new URLSearchParams(location.hash.slice(1));
const deskInitial = ref(deskRoute.get("taskdesk") || "");
function rememberDesk(id: string) {
  deskInitial.value = id;
  const hash = new URLSearchParams({ taskdesk: id }).toString();
  history.replaceState(history.state, "", location.pathname + location.search + "#" + hash);
}
function openTaskDesk(id = deskInitial.value) {
  rememberDesk(id);
  view.value = "taskdesk";
}
const VALID_ADMIN_VIEWS = new Set([
  "today", "inbox", "chat", "reports", "taskdesk", "campaigns", "companion_depth", "memory", "observed", "people", "todo", "recordings", "sessions",
  "events", "persona", "life_xr", "work", "screen", "files", "vision", "shape", "voice",
  "wechat", "qq", "phone", "watch", "desk", "smarthome", "integrations", "settings", "status",
]);
type AdminView = "today" | "inbox" | "chat" | "reports" | "taskdesk" | "campaigns" | "companion_depth" | "memory" | "observed" | "people" | "todo" | "recordings" | "sessions" | "events" | "persona" | "life_xr" | "work" | "screen" | "files" | "vision" | "shape" | "voice" | "wechat" | "qq" | "phone" | "watch" | "desk" | "smarthome" | "integrations" | "settings" | "status";
type NavFolderId = "today_grp" | "work_grp" | "data_grp" | "pet_grp" | "conn_grp" | "sys_grp";
interface NavTabDef { id: AdminView; label: string; icon: string }
interface NavFolderDef { id: NavFolderId; label: string; icon: string; tabs: NavTabDef[] }

const NAV_FOLDERS: NavFolderDef[] = [
  {
    id: "today_grp",
    label: "今日",
    icon: "sun",
    tabs: [
      { id: "today", label: "今日总览", icon: "grid" },
      { id: "inbox", label: "待你处理", icon: "inbox" },
      { id: "chat", label: "聊天", icon: "chat" },
      { id: "reports", label: "复盘与报告", icon: "book-heart" },
    ],
  },
  {
    id: "work_grp",
    label: "办事",
    icon: "briefcase",
    tabs: [
      { id: "todo", label: "待办与提醒", icon: "check-circle" },
      { id: "campaigns", label: "课程与课题", icon: "briefcase" },
      { id: "taskdesk", label: "任务工作台", icon: "compass" },
      { id: "events", label: "事件", icon: "layers" },
      { id: "work", label: "助手与权限", icon: "wrench" },
    ],
  },
  {
    id: "data_grp",
    label: "资料",
    icon: "archive",
    tabs: [
      { id: "sessions", label: "课和会", icon: "graduation" },
      { id: "recordings", label: "录音", icon: "mic" },
      { id: "observed", label: "见闻", icon: "radar" },
      { id: "files", label: "文件", icon: "folder" },
      { id: "screen", label: "屏幕时间", icon: "bar-chart" },
    ],
  },
  {
    id: "pet_grp",
    label: "桌宠",
    icon: "sparkles",
    tabs: [
      { id: "memory", label: "记忆与回忆", icon: "sparkles" },
      { id: "people", label: "人物", icon: "users" },
      { id: "persona", label: "人格与关系", icon: "smile" },
      { id: "companion_depth", label: "陪伴风格与节律", icon: "sliders" },
      { id: "life_xr", label: "日常与 AR/VR", icon: "compass" },
    ],
  },
  {
    id: "conn_grp",
    label: "连接",
    icon: "plug",
    tabs: [
      { id: "smarthome", label: "智能家居", icon: "home" },
      { id: "vision", label: "视觉与手势", icon: "eye" },
      { id: "wechat", label: "微信", icon: "message-circle" },
      { id: "qq", label: "QQ", icon: "chat" },
      { id: "phone", label: "手机", icon: "smartphone" },
      { id: "watch", label: "手表", icon: "watch" },
      { id: "desk", label: "桌面副屏", icon: "monitor" },
      { id: "integrations", label: "邮箱与扩展", icon: "plug" },
    ],
  },
  {
    id: "sys_grp",
    label: "系统",
    icon: "settings",
    tabs: [
      { id: "shape", label: "形象调参", icon: "sliders" },
      { id: "voice", label: "语音与音色", icon: "volume" },
      { id: "settings", label: "模型与设置", icon: "cpu" },
      { id: "status", label: "状态与日志", icon: "activity" },
    ],
  },
];

import { useModulesOverview } from "./useModulesOverview";
const { refresh: refreshModulesOverview, subscribeHiddenNavTabs } = useModulesOverview();
const initialTabParam = deskRoute.get("tab") || "";
const initialTabRoot = initialTabParam.split(":")[0] || "";
const initialView: AdminView = deskRoute.has("taskdesk")
  ? "taskdesk"
  : (VALID_ADMIN_VIEWS.has(initialTabRoot) ? (initialTabRoot as AdminView) : "today");
const view = ref<AdminView>(initialView);
const visitedViews = reactive(new Set<AdminView>([initialView]));
const inboxEventCards = ref<EventCardView[]>([]);
function openSkyRange(range: SkyHighlightRange) {
  view.value = "memory";
  memoryBookPanel.value?.openSkyRange(range);
}

const hiddenNavTabs = ref<Set<string>>(new Set());
const CORE_SLIM_TABS = new Set<AdminView>([
  "today", "inbox", "chat", "reports",
  "todo",
  "memory", "people", "companion_depth",
  "wechat", "phone", "watch",
  "settings", "status",
]);
const navCompact = ref<boolean>((() => {
  try { return localStorage.getItem("partita.nav.compact") === "1"; } catch { return false; }
})());
function toggleNavCompact() {
  navCompact.value = !navCompact.value;
  try { localStorage.setItem("partita.nav.compact", navCompact.value ? "1" : "0"); } catch {  }
}
function applyHiddenNavTabs(tabs: string[]) {
  hiddenNavTabs.value = new Set(Array.isArray(tabs) ? tabs : []);
  if (hiddenNavTabs.value.has(view.value)) {
    view.value = visibleNavFolders.value[0]?.tabs[0]?.id ?? "today";
  }
}
let unsubHiddenTabs: (() => void) | null = null;
async function syncModuleNavFromServer() {
  const ov = await refreshModulesOverview({ silent: true });
  if (ov) {
    if (Array.isArray(ov.hiddenNavTabs)) applyHiddenNavTabs(ov.hiddenNavTabs);
    if (ov.onboardingCompleted === false) onboardingOpen.value = true;
  }
}

const visibleNavFolders = computed<NavFolderDef[]>(() =>
  NAV_FOLDERS
    .map((f) => ({
      ...f,
      tabs: f.tabs.filter((t) => {
        if (hiddenNavTabs.value.has(t.id)) return false;
        if (navCompact.value && !CORE_SLIM_TABS.has(t.id) && t.id !== view.value) return false;
        return true;
      }),
    }))
    .filter((f) => f.tabs.length > 0),
);

const activeFolder = computed<NavFolderDef>(() =>
  visibleNavFolders.value.find((f) => f.tabs.some((t) => t.id === view.value))
  ?? visibleNavFolders.value[0]
  ?? NAV_FOLDERS[0],
);

function selectFolder(f: NavFolderDef) {
  if (f.id === activeFolder.value.id) return;
  const target = f.tabs[0]?.id ?? "today";
  if (target === "taskdesk") openTaskDesk();
  else view.value = target;
}

function selectTab(id: AdminView) {
  if (id === "taskdesk") openTaskDesk();
  else view.value = id;
}

const lifeXrSub = ref<"life" | "game" | "xr">("life");

function navigateToView(target: string) {
  const [rawView, sub, anchor] = String(target || "").split(":");
  if (rawView === "settings" && sub === "extensions") {
    selectTab("integrations");
    void nextTick(() => integrationsPanel.value?.setSubTab(anchor || "mcp"));
    return;
  }
  if (!VALID_ADMIN_VIEWS.has(rawView)) return;
  const v = rawView as AdminView;
  if (v === "life_xr") {
    lifeXrSub.value = sub === "game" || sub === "xr" ? sub : "life";
  }
  if (v === "settings" && (sub === "models" || sub === "modules" || sub === "rhythm" || sub === "ledger")) {
    settingsPanel.value?.setSubTab(sub);
  }
  if (v === "people") {
    if (sub === "graph") peoplePanel.value?.setGraphOn(true);
    else if (sub === "list") peoplePanel.value?.setGraphOn(false);
  }
  selectTab(v);
  if (v === "integrations" && sub) {
    void nextTick(() => integrationsPanel.value?.setSubTab(sub));
  }
  if (v === "vision" && sub) {
    void nextTick(() => visionPanel.value?.setSubTab(sub));
  }
  if (v === "phone") {
    void nextTick(() => phonePanel.value?.jumpTo(sub || "link", anchor));
  }
}

const inboxBreakdown = computed(() => {
  const todos = (waitingShown.value ? 1 : 0) + eventOffers.value.length + offers.value.length + replies.value.length;
  const habits = routines.value.filter((r) => !r.stopped).length + fileIdx.value.roots.filter((r) => r.decision === "ask").length;
  const people = (nameCands.value?.groups.length ?? 0) + (nameCands.value?.maybe.length ?? 0);
  const events = inboxEventCards.value.filter((c) => !c.verdict).length;
  return { todos, habits, people, events };
});

const todoConfirmCount = computed(() =>
  (waitingShown.value ? 1 : 0) + eventOffers.value.length + offers.value.filter((o) => !o.quiet).length,
);
const hasOtherInboxItems = computed(() =>
  replies.value.length + inboxBreakdown.value.habits + inboxBreakdown.value.people + inboxBreakdown.value.events > 0
  || offers.value.some((o) => o.quiet),
);
const todayUsageCostCny = computed(() => {
  const row = usageDays.value[0];
  if (!row) return 0;
  if (typeof row.cost_cny === "number" && Number.isFinite(row.cost_cny)) return row.cost_cny;
  return (row.prompt_tokens / 1e6) * usagePriceIn.value + (row.completion_tokens / 1e6) * usagePriceOut.value;
});

function bentoCompleteTodo(id: number) {
  const t = todoOpen.value.find((x) => x.id === id);
  if (t) todoClose(t, "done");
}

function bentoAddTodo(what: string) {
  const clean = what.trim();
  if (!clean) return;
  wsSend({ type: "add_todo", payload: { what: clean, dueAt: "" } });
}

function inboxAcceptMeetingOffer(o: MeetingOfferView) {
  const picks = o.items.map((it, i) => ({ i, title: offerTitle[`${o.id}:${i}`] || it.title }));
  wsSend({ type: "answer_meeting_offer", payload: { id: o.id, picks } });
}

function folderBadge(id: NavFolderId): number {
  if (id === "today_grp") return todoConfirmCount.value;
  if (id === "work_grp") return todoOpen.value.length;
  return 0;
}

function folderHasRedDot(id: NavFolderId): boolean {
  if (!appearance.showRedDot) return false;
  if (id === "today_grp") return hasOtherInboxItems.value;
  if (id === "data_grp") return fileIdx.value.roots.some((r) => r.decision === "ask");
  if (id === "pet_grp") return (peopleData.value?.blocked ?? 0) > 0;
  return false;
}

function tabBadge(id: AdminView): string {
  if (id === "inbox" && todoConfirmCount.value > 0) return String(todoConfirmCount.value);
  if (id === "todo" && todoOpen.value.length > 0) return String(todoOpen.value.length);
  if (id === "recordings" && recBusy.value) return "…";
  if (id === "people" && peopleData.value?.privacyOn) return "隐私";
  return "";
}

function tabHasRedDot(id: AdminView): boolean {
  if (!appearance.showRedDot) return false;
  if (id === "inbox") return hasOtherInboxItems.value;
  if (id === "files") return fileIdx.value.roots.some((r) => r.decision === "ask");
  if (id === "people") return !peopleData.value?.privacyOn && (peopleData.value?.blocked ?? 0) > 0;
  return false;
}

const bgLayerStyle = computed(() => {
  if (!appearance.bgImage) return null;
  return {
    backgroundImage: `url("${appearance.bgImage}")`,
    opacity: String(appearance.bgOpacity),
    filter: appearance.bgBlur > 0 ? `blur(${appearance.bgBlur}px)` : "none",
  };
});
const visionPanel = ref<InstanceType<typeof VisionPanelComp> | null>(null);
const smartHomePanel = ref<InstanceType<typeof SmartHomePanelComp> | null>(null);
const phonePanel = ref<InstanceType<typeof PhonePanelComp> | null>(null);
const wechatPanel = ref<InstanceType<typeof WechatPanelComp> | null>(null);
const screenTimePanel = ref<InstanceType<typeof ScreenTimePanelComp> | null>(null);
const voiceSettingsPanel = ref<InstanceType<typeof VoiceSettingsPanelComp> | null>(null);
const watchPanel = ref<InstanceType<typeof WatchPanelComp> | null>(null);
const sessionsPanel = ref<InstanceType<typeof SessionsPanelComp> | null>(null);
const eventsPanel = ref<InstanceType<typeof EventsPanelComp> | null>(null);
const shapeStudioPanel = ref<InstanceType<typeof ShapeStudioPanelComp> | null>(null);
const workSkillsPanel = ref<InstanceType<typeof WorkSkillsPanel> | null>(null);
const personaStudioPanel = ref<InstanceType<typeof PersonaStudioPanel> | null>(null);
const chatHistoryView = ref<InstanceType<typeof ChatHistoryView> | null>(null);
const statusPanel = ref<InstanceType<typeof SystemDiagnosticsPanel> | null>(null);
const memoryBookPanel = ref<InstanceType<typeof MemoryBookPanel> | null>(null);
const peoplePanel = ref<InstanceType<typeof PeoplePanel> | null>(null);
const settingsPanel = ref<InstanceType<typeof SettingsPanel> | null>(null);
const integrationsPanel = ref<InstanceType<typeof IntegrationsPanel> | null>(null);
function loadViewData(v: typeof view.value) {
  if (v === "today") {
    wsSend({ type: "get_todos" });
    wsSend({ type: "get_meeting_offers" });
    wsSend({ type: "get_event_offers" });
    wsSend({ type: "get_reply_suggestions" });
    wsSend({ type: "get_persona_cards" });
    wsSend({ type: "get_usage" });
    wsSend({ type: "get_name_candidates" });
    wsSend({ type: "get_event_todos" });
  }
  if (v === "inbox") {
    wsSend({ type: "get_todos" });
    wsSend({ type: "get_meeting_offers" });
    wsSend({ type: "get_event_offers" });
    wsSend({ type: "get_reply_suggestions" });
    wsSend({ type: "get_name_candidates" });
    wsSend({ type: "get_event_todos" });
    wsSend({ type: "get_file_index" });
  }
  if (v === "shape") shapeStudioPanel.value?.onActivated();
  if (v === "voice") {
    wsSend({ type: "get_tts_config" });
    wsSend({ type: "get_sovits_status" });
    wsSend({ type: "get_sovits_models" });
  }
  if (v === "events") wsSend({ type: "get_action_logs" });
  if (v === "status") refreshRuntimeStatus();
  if (v === "persona") personaStudioPanel.value?.refresh();
  if (v === "work") workSkillsPanel.value?.refresh();
  if (v === "screen") wsSend({ type: "get_screen_time" });
  if (v === "files") wsSend({ type: "get_file_index" });
  if (v === "observed") wsSend({ type: "get_observed" });
  if (v === "people") peoplePanel.value?.refresh();
  if (v === "todo") { wsSend({ type: "get_todos" }); wsSend({ type: "get_meeting_offers" }); wsSend({ type: "get_event_offers" }); wsSend({ type: "get_reply_suggestions" }); wsSend({ type: "get_prepared_answers" }); wsSend({ type: "get_live" }); }
  if (v === "recordings") { wsSend({ type: "get_recordings" }); wsSend({ type: "get_screenrec" }); wsSend({ type: "get_asr_fixes" }); }
  if (v === "settings") settingsPanel.value?.refresh();
  if (v === "integrations") integrationsPanel.value?.refresh();
  if (v === "vision") visionPanel.value?.refresh();
  if (v === "smarthome") smartHomePanel.value?.refresh();
  if (v === "wechat") wsSend({ type: "get_wechat" });
  if (v === "chat") chatHistoryView.value?.onActivated();
}
watch(view, (v, previous) => {
  visitedViews.add(v);
  if (previous === "taskdesk" && v !== "taskdesk") history.replaceState(history.state, "", location.pathname + location.search);
  loadViewData(v);
});

const personaCards = ref<PersonaCard[]>([]);
const personaActiveId = ref("default");
const activeCardName = computed(() => personaCards.value.find((c) => c.id === personaActiveId.value)?.name ?? "默认人格");

type PeopleData = PeopleListMsg["payload"];
const peopleData = ref<PeopleData | null>(null);
const offers = ref<MeetingOfferView[]>([]);
const offerPick = reactive<Record<string, boolean>>({});
const offerTitle = reactive<Record<string, string>>({});
function offerAnswer(o: MeetingOfferView, none = false) {
  const picks = none ? [] : o.items.map((_, i) => i).filter((i) => offerPick[`${o.id}:${i}`])
    .map((i) => ({ i, title: offerTitle[`${o.id}:${i}`] }));
  wsSend({ type: "answer_meeting_offer", payload: { id: o.id, picks } });
}
const eventOffers = ref<EventOfferView[]>([]);
const waitingNow = ref<{ what: string; detail: string; kind?: string } | null>(null);
const waitingShown = computed(() => {
  const w = waitingNow.value;
  if (!w) return null;
  const dup = eventOffers.value.some((e) => e.ask === w.what || (!!w.detail && e.task === w.detail) || w.what === `帮你：${e.task}`);
  return dup ? null : w;
});
const offerGuide = ref<Record<string, string>>({});
function takeGuide(key: string): { guide?: string } {
  const guide = (offerGuide.value[key] ?? "").trim();
  const g = { ...offerGuide.value }; delete g[key]; offerGuide.value = g;
  return guide ? { guide } : {};
}
function waitingAnswer(ok: boolean, customGuide?: string, alreadyDone?: boolean) {
  if (alreadyDone) {
    takeGuide("waiting");
    wsSend({ type: "answer_pending", payload: { ok: true, alreadyDone: true } });
    waitingNow.value = null;
    return;
  }
  const more = customGuide !== undefined ? (customGuide ? { guide: customGuide } : {}) : takeGuide("waiting");
  wsSend({ type: "answer_pending", payload: { ok, ...(ok ? more : {}) } });
  waitingNow.value = null;
}
function eventOfferAnswer(id: string, ok: boolean, customGuide?: string, alreadyDone?: boolean) {
  if (alreadyDone) {
    takeGuide(id);
    wsSend({ type: "answer_event_offer", payload: { id, ok: true, alreadyDone: true } });
    eventOffers.value = eventOffers.value.filter((e) => e.id !== id);
    return;
  }
  const more = customGuide !== undefined ? (customGuide ? { guide: customGuide } : {}) : takeGuide(id);
  wsSend({ type: "answer_event_offer", payload: { id, ok, ...(ok ? more : {}) } });
  eventOffers.value = eventOffers.value.filter((e) => e.id !== id);
}
function todoWorkspaceOfferAnswer(
  o: MeetingOfferView,
  reject: boolean,
  picksMap: Record<string, boolean>,
  titlesMap: Record<string, string>,
) {
  const picks = reject
    ? []
    : o.items
        .map((_, i) => i)
        .filter((i) => picksMap[`${o.id}:${i}`] ?? Boolean(o.items[i]?.mine))
        .map((i) => ({ i, title: titlesMap[`${o.id}:${i}`] ?? o.items[i]?.title ?? "" }));
  wsSend({ type: "answer_meeting_offer", payload: { id: o.id, picks } });
}
function todoWorkspaceAdd(payload: { what: string; dueAt: string; leadMin?: number }) {
  wsSend({ type: "add_todo", payload });
}
const recSubTab = ref<"audio" | "screenrec" | "asrfix">("audio");
const filesSubTab = ref<"roots" | "folders" | "images">("roots");
const replies = ref<ReplySuggestionView[]>([]);
const replyCopied = ref("");
async function replyCopy(r: ReplySuggestionView, d: string) {
  try { await navigator.clipboard.writeText(d); replyCopied.value = `${r.id}|${d}`; } catch { replyCopied.value = ""; }
}
function replyDismiss(id: string) {
  wsSend({ type: "dismiss_reply", payload: { id } });
  replies.value = replies.value.filter((r) => r.id !== id);
}
const prepared = ref<PreparedAnswerView[]>([]);
const watches = ref<WatchView[]>([]);
function watchStop(id: string) { wsSend({ type: "stop_watch", payload: { id } }); }
function watchStart(todoId: number) { wsSend({ type: "start_watch", payload: { todoId } }); }
const notices = ref<NoticesView | null>(null);
function noticeStop(url: string) { wsSend({ type: "stop_notice_source", payload: { url } }); }
function topicStop(topic: string) { wsSend({ type: "stop_notice_source", payload: { topic } }); }
const routines = ref<RoutineView[]>([]);
function routineStop(id: string) { wsSend({ type: "stop_routine", payload: { id } }); }
const live = ref<LiveStateView | null>(null);
function setLive(on: boolean) { wsSend({ type: "set_live", payload: { on } }); }
function preparedDismiss(id: string) {
  wsSend({ type: "dismiss_prepared", payload: { id } });
  prepared.value = prepared.value.filter((a) => a.id !== id);
}
const observedItems = ref<ObservedItemView[] | null>(null);
const observedChannel = ref("");
const observedShowAll = ref(false);
const observedOpen = reactive<Record<string, boolean>>({});
const observedShown = computed(() => (observedItems.value ?? [])
  .filter((x) => (!observedChannel.value || x.channel === observedChannel.value) && (observedShowAll.value || x.status === "active")));
const observedChannels = computed(() => [...new Map((observedItems.value ?? []).map((x) => [x.channel, x.channelLabel])).entries()]);
const OPERATION_LABEL: Record<string, string> = {
  create: "记下", supersede: "改过", invalidate: "标了不对", relabel: "改了归属", expire: "过期", merge: "合并", contradict: "有矛盾", split: "拆开",
};
const asrFixes = ref<AsrFix[]>([]);
const asrFixNew = reactive({ wrong: "", right: "" });
const asrFixSent = ref("");
const asrFixErr = ref("");
function asrFixSave(fixes: AsrFix[]) { asrFixErr.value = ""; wsSend({ type: "set_asr_fixes", payload: { fixes } }); }
function asrFixAdd() {
  const wrong = asrFixNew.wrong.trim(), right = asrFixNew.right.trim();
  if (!wrong || !right) return;
  asrFixNew.wrong = ""; asrFixNew.right = "";
  asrFixSave([...asrFixes.value.filter((x) => x.wrong !== wrong), { wrong, right }]);
  asrFixSent.value = wrong;
}
const nameCands = ref<NameCandidatesMsg["payload"]>({ groups: [], maybe: [], links: [], pairs: [] });
const sr = ref<ScreenrecStatus | null>(null);
const srErr = ref("");
const srDirInput = ref("");
const srSensInput = ref("");
const srSensDirty = ref(false);

const srLines = ref<ScreenrecLine[] | null>(null);
const srNotes = ref<ScreenrecNoteView[] | null>(null);
const srExtractor = ref("");
let srTimer: number | undefined;
function srSet(p: SetScreenrecMsg["payload"]) { srErr.value = ""; wsSend({ type: "set_screenrec", payload: p }); }
function srSaveDir() { const d = srDirInput.value.trim(); if (d) { srSet({ dir: d }); srDirInput.value = ""; } }
function srSaveSensitive() {
  srSet({ sensitive: srSensInput.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) });
  srSensDirty.value = false;
}
const srSize = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB` : `${(b / 1024 / 1024).toFixed(1)} MB`);

const recs = ref<RecordingView[]>([]);
const recFfmpeg = ref<RecordingListMsg["payload"]["ffmpeg"]>(null);
const recFfInput = ref("");
const recAt = ref("");
const recUploading = ref("");
const recUploadErr = ref("");
const recDrag = ref(false);
const recOpen = ref<RecordingTranscriptView | null>(null);
const recOpenErr = ref("");
const recBusy = computed(() => recs.value.some((r) => r.state === "queued" || r.state === "transcribing"));
const REC_STATE: Record<RecordingView["state"], string> = { queued: "排队中", transcribing: "转写中", done: "转好了", error: "没转成" };
const REC_BASIS: Record<NonNullable<RecordingView["recordedAtBasis"]>, string> = {
  given: "你填的", filename: "从文件名认的", mtime: "按文件修改时间（拷贝过的文件会不准）",
};
const recClock = (iso?: string) => (iso ? appDateTime(iso) : "");
const recTime = (iso: string) => appHms(iso);
async function recUpload(files: FileList | File[]) {
  recUploadErr.value = "";
  for (const f of Array.from(files)) {
    recUploading.value = f.name;
    const qs = new URLSearchParams({ name: f.name, lastModified: String(f.lastModified) });
    if (recAt.value) qs.set("recordedAt", recAt.value);
    try {
      const r = await fetch(`http://localhost:${AVATAR_PORT}/__recording_upload?${qs}`, { method: "POST", body: f });
      if (!r.ok) recUploadErr.value = ((await r.json().catch(() => ({}))) as { error?: string }).error || `没传上去（${r.status}）`;
    } catch { recUploadErr.value = "没传上去：连不上大脑"; }
  }
  recUploading.value = "";
  recAt.value = "";
}
function recOnDrop(e: DragEvent) {
  recDrag.value = false;
  if (e.dataTransfer?.files?.length) void recUpload(e.dataTransfer.files);
}
function recPick(e: Event) {
  const input = e.target as HTMLInputElement;
  if (input.files?.length) void recUpload(input.files);
  input.value = "";
}
function recShow(id: string) {
  recOpen.value = null; recOpenErr.value = "";
  wsSend({ type: "get_recording_transcript", payload: { id } });
}
function recDelete(r: RecordingView) {
  if (!confirm(`删掉「${r.name}」和它的转写？删了就找不回来了。`)) return;
  if (recOpen.value?.id === r.id) recOpen.value = null;
  wsSend({ type: "delete_recording", payload: { id: r.id } });
}
function recRetry(id: string) { wsSend({ type: "retry_recording", payload: { id } }); }
function recSetFfmpeg() {
  if (!recFfInput.value.trim()) return;
  wsSend({ type: "set_recording_ffmpeg", payload: { path: recFfInput.value.trim() } });
  recFfInput.value = "";
}

const todos = ref<TodoView[]>([]);

const todoOpen = computed(() => todos.value.filter((t) => t.state === "open"));
const quests = ref<import("../../shared/protocol").QuestPanelView>();
function giveQuestFile(ask: number, e: Event) {
  const el = e.target as HTMLInputElement;
  const file = el.files?.[0];
  if (!file) return;
  el.setCustomValidity("");
  if (file.size > 8 * 1024 * 1024) { el.setCustomValidity("单份材料最多 8 MB"); el.reportValidity(); return; }
  const reader = new FileReader();
  reader.onload = () => wsSend({type:"quest_action",payload:{action:"file",ask,name:file.name,base64:String(reader.result).split(",")[1]}});
  reader.readAsDataURL(file);
}
const todoSameCloud = ref(true);
function todoSetSameCloud(on: boolean) { wsSend({ type: "set_todo_same", payload: { cloud: on } }); }
const cloudChoices = ref<CloudChoicesView>({ routinesCloud: false, liveStrict: false, arrivalCloud: true });
function setCloudChoice(key: keyof CloudChoicesView, on: boolean) { wsSend({ type: "set_cloud_choice", payload: { key, on } }); }
const todoClosed = computed(() =>
  todos.value
    .filter((t) => t.state !== "open")
    .sort((a, b) => {
      const ca = a.closedAt ? Date.parse(a.closedAt) : Number.NEGATIVE_INFINITY;
      const cb = b.closedAt ? Date.parse(b.closedAt) : Number.NEGATIVE_INFINITY;
      const na = Number.isFinite(ca) ? ca : Number.NEGATIVE_INFINITY;
      const nb = Number.isFinite(cb) ? cb : Number.NEGATIVE_INFINITY;
      if (na !== nb) return nb - na;
      return b.id - a.id;
    }),
);
const TODO_REOPEN_MS = 24 * 3_600_000;
const todoReopenable = (t: TodoView) => !!t.closedAt && Date.now() - Date.parse(t.closedAt) <= TODO_REOPEN_MS;
const todoRecentClosed = computed(() => todoClosed.value.filter(todoReopenable).length);
function todoReopen(t: TodoView) { wsSend({ type: "reopen_todo", payload: { id: t.id } }); }
function todoRevertRefinement(t: TodoView) { wsSend({ type: "revert_todo_refinement", payload: { id: t.id } }); }

function todoEditWhat(t: TodoView, what: string) {
  const v = what.trim();
  if (!v || v === t.what) return;
  wsSend({ type: "edit_todo", payload: { id: t.id, what: v } });
}
function todoEditWhen(t: TodoView, raw: string) {
  const dueAt = raw ? appLocalInputToIso(raw) : "";
  if (raw && !dueAt) return;
  if (dueAt === (t.dueAt ? new Date(t.dueAt).toISOString() : "")) return;
  wsSend({ type: "edit_todo", payload: { id: t.id, dueAt } });
}
function todoEditLead(t: TodoView, lead: string) {
  const n = Number(lead);
  if (!Number.isFinite(n) || n === t.leadMin) return;
  wsSend({ type: "edit_todo", payload: { id: t.id, leadMin: n } });
}
const todoAuditing = ref<Set<number>>(new Set());
function todoRun(t: TodoView) { wsSend({ type: "run_todo_task", payload: { id: t.id } }); }
function todoOpenFolder(t: TodoView) { wsSend({ type: "open_event_todo_folder", payload: { id: `todo:${t.id}` } }); }
function todoAudit(t: TodoView) {
  todoAuditing.value = new Set(todoAuditing.value).add(t.id);
  wsSend({ type: "audit_task_folder", payload: { kind: "todo", id: t.id } });
}
function todoClose(t: TodoView, state: "done" | "dropped" | "invalid") {
  const why = state === "done" ? "用户标记做完了"
    : state === "invalid" ? "用户标记压根没这回事（抽错了）"
      : "用户标记不做了";
  wsSend({ type: "close_todo", payload: { id: t.id, state, why } });
}

const connected = ref(false);
const status = ref("连接大脑中…");
let ws: WebSocket | null = null;
let reconnectTimer: number | undefined;
let statusTimer: number | undefined;
const runtime = ref<RuntimeStatus | null>(null);
const timezoneState = ref<TimezoneStateView | null>(null);
const tzManualDraft = ref("Asia/Shanghai");
function applyTimezoneState(st: TimezoneStateView): void {
  timezoneState.value = st;
  setAppTimeZone(st.effectiveTz);
  if (st.manualTz) tzManualDraft.value = st.manualTz;
  else if (!tzManualDraft.value) tzManualDraft.value = st.effectiveTz;
}
function setTimezoneMode(mode: TimezoneMode, tz?: string): void {
  const chosen = mode === "manual" ? (tz || tzManualDraft.value || timezoneState.value?.effectiveTz || "Asia/Shanghai") : undefined;
  if (chosen) tzManualDraft.value = chosen;
  wsSend({ type: "set_timezone", payload: chosen ? { mode, tz: chosen } : { mode } });
}
function dismissTimezoneAlert(): void {
  wsSend({ type: "dismiss_timezone_alert", payload: { id: timezoneState.value?.changeAlert?.id } });
}
const chatLiveBarExpanded = ref(false);
const chatLiveAnswers = computed(() => prepared.value.filter((a) => a.kind === "实时答题"));

const memoryFacts = ref<MemoryFact[]>([]);
const episodes = ref<MemoryEpisode[]>([]);
const memoryRules = ref<MemoryRule[]>([]);
const usageDays = ref<UsageDay[]>([]);
const usagePriceIn = ref(0);
const usagePriceOut = ref(0);

function connect() {
  ws = new WebSocket(`ws://localhost:${BRAIN_PORT}`);
  ws.onopen = () => {
    connected.value = true;
    status.value = "已连上大脑";
    wsSend({ type: "client_hello", payload: { role: "admin", caps: ["camera_snap"] } });
    wsSend({ type: "get_people" });
    if (view.value !== "today" && view.value !== "inbox" && view.value !== "todo") {
      wsSend({ type: "get_todos" });
      wsSend({ type: "get_meeting_offers" });
      wsSend({ type: "get_event_offers" });
    }
    wsSend({ type: "get_runtime_status" });
    setAvatarTransport((p) => wsSend({ type: "set_avatar_settings", payload: p }));
    wsSend({ type: "get_avatar_settings" });
    loadViewData(view.value);
  };
  ws.onmessage = (event) => {
    let msg: ServerToClient;
    try { msg = JSON.parse(event.data) as ServerToClient; } catch { return; }
    if(msg.type==="task_desk_state"){deskPanel.value?.receive(msg.payload);return;}
    if (msg.type === "scan_batches") { deskPanel.value?.handleScanMessage(msg); return; }
    if (
      msg.type === "vision_config"
      || msg.type === "vision_result"
      || msg.type === "vision_capture"
      || msg.type === "camera_decisions"
      || msg.type === "camera_ambient_pull"
      || msg.type === "camera_ambient_status"
      || msg.type === "camera_ambient_note"
      || msg.type === "camera_ambient_notes"
      || msg.type === "owner_face_status"
      || msg.type === "privacy_state"
    ) visionPanel.value?.handleMessage(msg);
    if (msg.type === "camera_capture_request") {
      const { requestId } = msg.payload;
      void import("../cameraSnap").then(({ snapPcCameraOnce }) => snapPcCameraOnce())
        .then((snap) => wsSend({ type: "camera_capture_reply", payload: { requestId, ok: true, imageDataUrl: snap.imageDataUrl, sourceLabel: snap.sourceLabel } }))
        .catch((err) => wsSend({ type: "camera_capture_reply", payload: { requestId, ok: false, error: err instanceof Error ? err.message : String(err) } }));
      return;
    }
    if (msg.type === "phone_status" || msg.type === "phone_pairing" || msg.type === "activity_timeline" || msg.type === "owner_day_state") {
      phonePanel.value?.handleMessage(msg);
      watchPanel.value?.handleMessage(msg);
      return;
    }
    if (msg.type === "phone_notes" || msg.type === "auto_privacy_state" || msg.type === "work_notify_state") { phonePanel.value?.handleMessage(msg); return; }
    if (
      msg.type === "wechat_recent_files"
      || msg.type === "wechat_file_staged"
      || msg.type === "wechat_status"
      || msg.type === "wechat_db_dirs"
      || msg.type === "wechat_read_progress"
      || msg.type === "wechat_ffmpeg_list"
      || msg.type === "wechat_ffmpeg_progress"
      || msg.type === "wechat_tool_result"
      || msg.type === "wechat_read_result"
    ) { wechatPanel.value?.handleMessage(msg); return; }
    if (msg.type === "watch_pair_usb_result") { watchPanel.value?.handleMessage(msg); return; }
    if (msg.type === "phone_heard" || msg.type === "phone_voices" || msg.type === "screenrec_voices" || msg.type === "voiceprint_book" || msg.type === "phone_notices") { phonePanel.value?.handleMessage(msg); return; }
    if (msg.type === "sessions_list" || msg.type === "session_text" || msg.type === "timetable" || msg.type === "schedule_import_result") { sessionsPanel.value?.handleMessage(msg); return; }
    if (msg.type === "meta_state") { settingsPanel.value?.handleMessage(msg); return; }
    if (msg.type === "desktop_command") {
      if (msg.payload.action === "set_console_theme") { if (msg.payload.mode === "dark" || msg.payload.mode === "light" || msg.payload.mode === "auto") appearance.mode = msg.payload.mode; if (msg.payload.accentId) appearance.accentId = msg.payload.accentId; }
      if (msg.payload.action === "open_admin" && msg.payload.tab) {
        navigateToView(String(msg.payload.tab));
      }
      return;
    }
    if (msg.type === "event_label_sheet" || msg.type === "event_labels" || msg.type === "event_todos") {
      if (msg.type === "event_todos") inboxEventCards.value = msg.payload.cards ?? [];
      eventsPanel.value?.handleMessage(msg);
      return;
    }
    if (msg.type === "mcp_resolved" || msg.type === "mcp" || msg.type === "agent_skills" || msg.type === "agent_skill_preview" || msg.type === "phone_calendar_state" || msg.type === "mail_state" || msg.type === "rana_state" || msg.type === "miniskydive_state" || msg.type === "write_action_result" || msg.type === "personal_source_result") {
      integrationsPanel.value?.handleMessage(msg);
      return;
    }
    if (msg.type === "local_model" || msg.type === "model_setup" || msg.type === "model_routing" || msg.type === "model_provider_test_result" || msg.type === "tool_runs") {
      settingsPanel.value?.handleMessage(msg);
      return;
    }
    if (msg.type === "people_list") {
      peopleData.value = msg.payload;
      peoplePanel.value?.handleMessage(msg);
      return;
    }
    if (msg.type === "name_candidates") {
      nameCands.value = msg.payload;
      peoplePanel.value?.handleMessage(msg);
      return;
    }
    if (msg.type === "people_graph" || msg.type === "moment_sources_status" || msg.type === "moment_preview_status" || msg.type === "person_detail" || msg.type === "my_profile_card_state" || msg.type === "my_profile_card_published" || msg.type === "profile_card_preview" || msg.type === "profile_card_import_result" || msg.type === "chat_card" || msg.type === "shared_memories" || msg.type === "address_book_synced" || msg.type === "owner_aliases") {
      peoplePanel.value?.handleMessage(msg);
      return;
    }
    if (msg.type === "observed_list") {
      observedItems.value = msg.payload.items;
      const validIds = new Set(msg.payload.items.map((x) => x.id));
      for (const k of Object.keys(observedOpen)) if (!validIds.has(k)) delete observedOpen[k];
      return;
    }
    if (msg.type === "file_index") { fileIdx.value = msg.payload; return; }
    if (msg.type === "file_index_progress") { fileIdx.value.progress = msg.payload; return; }
    if (msg.type === "proactive_reactions" || msg.type === "owner_goals") {
      settingsPanel.value?.handleMessage(msg);
      return;
    }
    if (msg.type === "asr_fixes") {
      asrFixes.value = msg.payload.fixes;
      const sent = asrFixSent.value;
      asrFixSent.value = "";
      if (sent && !msg.payload.fixes.some((x) => x.wrong === sent)) asrFixErr.value = `「${sent}」没加上：听成的词至少两个字，也不能跟右边一样或者已经有了`;
      return;
    }
    if (msg.type === "todo_list") { todos.value = msg.payload.todos; quests.value = msg.payload.quests; todoAuditing.value = new Set(); if (msg.payload.choices) cloudChoices.value = msg.payload.choices; todoSameCloud.value = msg.payload.sameCloud !== false; watches.value = msg.payload.watches ?? []; notices.value = msg.payload.notices ?? null; routines.value = msg.payload.routines ?? []; return; }
    if (msg.type === "event_offers") { eventOffers.value = msg.payload.items; return; }
    if (msg.type === "pending_ask") { waitingNow.value = msg.payload.waiting && msg.payload.what ? { what: msg.payload.what, detail: msg.payload.detail ?? "", kind: msg.payload.kind } : null; return; }
    if (msg.type === "reply_suggestions") { replies.value = msg.payload.items; return; }
    if (msg.type === "prepared_answers") { prepared.value = msg.payload.items; return; }
    if (msg.type === "live_state") { live.value = msg.payload; return; }
    if (msg.type === "live_answer") { prepared.value = [msg.payload, ...prepared.value.filter((a) => a.id !== msg.payload.id)]; return; }
    if (msg.type === "meeting_offers") {
      const previous = new Map(offers.value.map(o => [o.id, o.items]));
      offers.value = msg.payload.offers;
      const validKeys = new Set<string>();
      for (const o of offers.value) for (let i = 0; i < o.items.length; i++) {
        const k = `${o.id}:${i}`;
        validKeys.add(k);
        if (!(k in offerPick)) offerPick[k] = o.items[i].mine;
        if (!(k in offerTitle) || offerTitle[k] === previous.get(o.id)?.[i]?.title) offerTitle[k] = o.items[i].title;
      }
      for (const k of Object.keys(offerPick)) if (!validKeys.has(k)) delete offerPick[k];
      for (const k of Object.keys(offerTitle)) if (!validKeys.has(k)) delete offerTitle[k];
      return;
    }
    if (msg.type === "screenrec_lines") { srLines.value = msg.payload.lines; return; }
    if (msg.type === "screenrec_notes") { srNotes.value = msg.payload.notes; srExtractor.value = msg.payload.extractor; return; }
    if (msg.type === "screenrec_status") {
      sr.value = msg.payload; srErr.value = msg.payload.error ?? "";
      if (!srSensDirty.value) srSensInput.value = msg.payload.sensitive.join("\n");
      return;
    }
    if (msg.type === "recording_list") { recs.value = msg.payload.recordings; recFfmpeg.value = msg.payload.ffmpeg; return; }
    if (msg.type === "recording_transcript") {
      if ("error" in msg.payload) { recOpen.value = null; recOpenErr.value = msg.payload.error; }
      else { recOpen.value = msg.payload; recOpenErr.value = ""; }
      return;
    }
    if (msg.type === "memory_list") {
      memoryFacts.value = msg.payload.facts;
    } else if (msg.type === "episode_list") {
      episodes.value = msg.payload.episodes;
      memoryBookPanel.value?.handleMessage(msg);
    } else if (msg.type === "star_field" || msg.type === "episode_brief" || msg.type === "related_stars") {
      memoryBookPanel.value?.handleMessage(msg);
    } else if (msg.type === "rule_list") {
      memoryRules.value = msg.payload.rules;
    } else if (msg.type === "usage_stats") {
      usageDays.value = msg.payload.days;
      usagePriceIn.value = msg.payload.priceInPerM;
      usagePriceOut.value = msg.payload.priceOutPerM;
      settingsPanel.value?.handleMessage(msg);
    } else if (msg.type === "action_logs" || msg.type === "action_log" || msg.type === "energy" || msg.type === "backend_logs") {
      statusPanel.value?.handleMessage(msg);
    } else if (msg.type === "runtime_status") {
      runtime.value = msg.payload;
      if (msg.payload.timezone) applyTimezoneState(msg.payload.timezone);
    } else if (msg.type === "timezone_state") {
      applyTimezoneState(msg.payload);
    } else if (msg.type === "message_archive" || msg.type === "message_archive_item") {
      chatHistoryView.value?.handleMessage(msg);
    } else if (msg.type === "avatar_settings") {
      applyServerSettings(msg.payload);
      shapeStudioPanel.value?.handleMessage(msg);
    } else if (msg.type === "motion_spec" || msg.type === "motion_library_changed" || msg.type === "avatar_capability" || msg.type === "behavior_takeover_config" || msg.type === "avatar_map") {
      shapeStudioPanel.value?.handleMessage(msg);
    } else if (
      msg.type === "tts_config"
      || msg.type === "api_key_result"
      || msg.type === "tts_preview_result"
      || msg.type === "tts_health_result"
      || msg.type === "sovits_status"
      || msg.type === "sovits_models"
    ) {
      voiceSettingsPanel.value?.handleMessage(msg);
    } else if (msg.type === "style_samples") {
      personaStudioPanel.value?.handleMessage(msg);
    } else if (msg.type === "persona_cards") {
      personaCards.value = msg.payload.cards;
      personaActiveId.value = msg.payload.activeId;
    } else if (msg.type === "lore") {
      settingsPanel.value?.handleMessage(msg);
    } else if (msg.type === "hand_install_log" || msg.type === "file_policy" || msg.type === "hands" || msg.type === "hands_health" || msg.type === "work_skills" || msg.type === "work_tasks" || msg.type === "deliver_agent" || msg.type === "work_grants" || msg.type === "installed_apps") {
      workSkillsPanel.value?.handleMessage(msg);
    } else if (msg.type === "screen_time") {
      screenTimePanel.value?.handleMessage(msg);
    }
  };
  ws.onclose = () => {
    connected.value = false;
    peoplePanel.value?.handleDisconnect();
    status.value = "大脑断开，重连中…";
    wechatPanel.value?.handleDisconnect();
    reconnectTimer = window.setTimeout(connect, 2000);
  };
  ws.onerror = () => { ws?.close(); };
}

function wsSend(obj: unknown) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}
function refreshRuntimeStatus() {
  if (view.value === "status") statusPanel.value?.refresh();
  else wsSend({ type: "get_runtime_status" });
}

function readInitialConsoleBoot(): { play: boolean; style: BootStyle; gesture: boolean } {
  try {
    const enabled = localStorage.getItem("partita.boot.enabled") !== "0";
    const seen = sessionStorage.getItem("partita_console_boot_seen") === "1";
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    const rawStyle = localStorage.getItem("partita.boot.style");
    const style: BootStyle = rawStyle === "cyber" || rawStyle === "celestial" || rawStyle === "astrolabe" ? rawStyle : "astrolabe";
    const gesture = localStorage.getItem("partita.boot.gesture") === "1";
    if (enabled && !seen && !reduced) {
      sessionStorage.setItem("partita_console_boot_seen", "1");
      return { play: true, style, gesture };
    }
    return { play: false, style, gesture };
  } catch {
    return { play: false, style: "astrolabe", gesture: false };
  }
}
const initBoot = readInitialConsoleBoot();
const showBootOverlay = ref(initBoot.play);
const bootStyle = ref<BootStyle>(initBoot.style);
const bootGestureOn = ref(initBoot.gesture);
function replayConsoleBoot(style: BootStyle, gestureOn: boolean) {
  bootStyle.value = style;
  bootGestureOn.value = gestureOn;
  showBootOverlay.value = true;
}

function syncBootPrefsFromServer() {
  fetch(`http://127.0.0.1:${BRAIN_PORT}/api/air-gesture/status`)
    .then((r) => r.json())
    .then((j) => {
      if (!j?.prefs) return;
      const on = j.prefs.bootAnimEnabled !== false;
      localStorage.setItem("partita.boot.enabled", on ? "1" : "0");
      localStorage.setItem("partita.boot.style", j.prefs.bootStyle || "astrolabe");
      localStorage.setItem("partita.boot.gesture", j.prefs.bootGestureEnabled ? "1" : "0");
      if (!on && showBootOverlay.value) showBootOverlay.value = false;
    })
    .catch(() => {  });
}

let unlistenAdminNav: (() => void) | null = null;
function onHashChange() {
  try {
    const m = /^#?tab=([^&]+)/.exec(window.location.hash || "");
    if (m) {
      const target = decodeURIComponent(m[1]).trim();
      if (target) navigateToView(target);
    }
  } catch {  }
}

onMounted(() => {
  try { document.getElementById("preBootCur")?.remove(); } catch {  }
  unsubHiddenTabs = subscribeHiddenNavTabs(applyHiddenNavTabs);
  if (initialTabParam.includes(":")) {
    navigateToView(initialTabParam);
  }
  window.addEventListener("hashchange", onHashChange);
  if ("__TAURI_INTERNALS__" in window) {
    void import("@tauri-apps/api/event")
      .then(({ listen }) => listen<string>("admin-navigate-tab", (e) => {
        if (typeof e.payload === "string" && e.payload.trim()) navigateToView(e.payload.trim());
      }))
      .then((un) => { unlistenAdminNav = un; })
      .catch(() => {  });
  }
  connect();
  statusTimer = window.setInterval(() => { if (!document.hidden) refreshRuntimeStatus(); }, 5000);
  srTimer = window.setInterval(() => { if (!document.hidden && view.value === "recordings") wsSend({ type: "get_screenrec" }); }, 5000);
  fileNowTimer = window.setInterval(() => { if (!document.hidden && view.value === "files" && fileIdx.value.progress) fileNow.value = Date.now(); }, 1000);
  syncBootPrefsFromServer();
  void syncModuleNavFromServer();
});
onUnmounted(() => {
  window.removeEventListener("hashchange", onHashChange);
  unlistenAdminNav?.();
  unlistenAdminNav = null;
  unsubHiddenTabs?.();
  unsubHiddenTabs = null;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (statusTimer) clearInterval(statusTimer);
  if (srTimer) clearInterval(srTimer);
  if (fileNowTimer) clearInterval(fileNowTimer);
  if (ws) { ws.onclose = null; try { ws.close(); } catch {  } ws = null; }
});
</script>

<template>
  <div class="admin">
    <CinematicBootOverlay
      v-if="showBootOverlay"
      variant="console"
      :style-preset="bootStyle"
      :gesture-enabled="bootGestureOn"
      @done="showBootOverlay = false"
    />
    <div v-if="bgLayerStyle" class="admin-bg-layer" :style="bgLayerStyle" aria-hidden="true"></div>
    <header class="topbar">
      <div class="topbar-brand">
        <span class="brand-mark" aria-hidden="true">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="m12 2 2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8L12 2Z" />
          </svg>
        </span>
        <div class="brand-copy">
          <h1>Partita</h1>
          <span class="brand-tag">控制台</span>
        </div>
      </div>
      <div class="topbar-right">
        <button
          type="button"
          class="guide-trigger-btn"
          :title="navCompact ? '当前为 13 项精简导航，点击展开全部专业页面' : '当前显示全部页面，点击切到 13 项高频精简导航'"
          @click="toggleNavCompact"
        >
          <UiIcon :name="navCompact ? 'layers' : 'sliders'" :size="14" />
          <span>{{ navCompact ? "完整视图" : "精简视图" }}</span>
        </button>
        <button type="button" class="guide-trigger-btn" title="按意图快速找到所有功能（Ctrl+K）" @click="featureGuideOpen = true">
          <UiIcon name="compass" :size="14" />
          <span>功能导览</span>
          <kbd>Ctrl K</kbd>
        </button>
        <span class="conn" :class="{ ok: connected }">
          <i class="dot"></i>{{ status }}
        </span>
        <AppearancePopover />
      </div>
    </header>
    <FeatureGuideDrawer :open="featureGuideOpen" @close="featureGuideOpen = false" @navigate="navigateToView" />
    <OnboardingWizardModal :open="onboardingOpen" @close="onboardingOpen = false" @navigate="navigateToView" @modules-changed="applyHiddenNavTabs" />

    <div v-if="timezoneState?.changeAlert" class="tz-alert-banner" role="alert">
      <div class="tz-alert-text">
        <b><UiIcon name="globe" :size="15" /> 检测到设备时区变化</b>
        <span>{{ timezoneState.changeAlert.message }}</span>
      </div>
      <div class="tz-alert-actions">
        <button class="kb mini primary" @click="setTimezoneMode('manual', timezoneState.changeAlert!.toTz)">
          切换到 {{ timezoneState.changeAlert.toTz }}
        </button>
        <button class="kb mini" @click="setTimezoneMode('auto')">改回自动判断</button>
        <button class="kb mini" @click="dismissTimezoneAlert">保持 {{ timezoneState.manualTz }}（忽略）</button>
      </div>
    </div>

    <div class="body">

      <aside class="folder-rail" aria-label="主导航文件夹">
        
        <button
          v-for="f in visibleNavFolders"
          :key="f.id"
          type="button"
          class="folder-btn"
          :class="{ on: activeFolder.id === f.id }"
          @click="selectFolder(f)"
        >
          <span class="folder-ic"><UiIcon :name="f.icon" :size="16" /></span>
          <span class="folder-lb">{{ f.label }}</span>
          <span v-if="folderBadge(f.id) > 0" class="folder-badge">{{ folderBadge(f.id) }}</span>
          <span v-if="folderHasRedDot(f.id)" class="nav-red-dot" title="有其他待查看项（可在右上角自定义外观关闭红点）"></span>
        </button>
      </aside>

      <div class="workspace">
        <nav class="subtab-bar" :aria-label="`${activeFolder.label}目录`">
          <button
            v-for="t in activeFolder.tabs"
            :key="t.id"
            type="button"
            class="subtab-btn"
            :class="{ on: view === t.id }"
            @click="selectTab(t.id)"
          >
            <span class="subtab-ic"><UiIcon :name="t.icon" :size="14" /></span>
            <span>{{ t.label }}</span>
            <span v-if="tabBadge(t.id)" class="subtab-badge">{{ tabBadge(t.id) }}</span>
            <span v-if="tabHasRedDot(t.id)" class="nav-red-dot" title="有其他待查看项"></span>
          </button>
        </nav>

      <main class="content" :class="{ 'chat-content': view === 'chat', 'wide-content': view !== 'chat' && view !== 'memory', 'sky-content': view === 'memory' }">
      <TodayBentoView
        v-show="view === 'today'"
        :active="view === 'today'"
        :connected="connected"
        :status-text="status"
        :privacy-on="!!peopleData?.privacyOn"
        :active-persona-name="activeCardName"
        :todo-open="todoOpen"
        :watches="watches"
        :inbox-count="todoConfirmCount"
        :inbox-breakdown="inboxBreakdown"
        :facts="memoryFacts"
        :episodes="episodes"
        :usage-days="usageDays"
        :today-cost-cny="todayUsageCostCny"
        @navigate="navigateToView"
        @open-guide="featureGuideOpen = true"
        @complete-todo="bentoCompleteTodo"
        @add-todo="bentoAddTodo"
      />

      <UnifiedInboxView
        v-show="view === 'inbox'"
        :active="view === 'inbox'"
        :connected="connected"
        :waiting-shown="waitingShown"
        :event-offers="eventOffers"
        :offers="offers"
        :replies="replies"
        :routines="routines"
        :file-idx="fileIdx"
        :name-cands="nameCands"
        :event-cards="inboxEventCards"
        @send="wsSend"
        @navigate="navigateToView"
        @waiting-answer="waitingAnswer"
        @event-offer-answer="eventOfferAnswer"
        @accept-meeting-offer="inboxAcceptMeetingOffer"
        @dismiss-meeting-offer="(o) => offerAnswer(o, true)"
        @reply-copy="replyCopy"
        @reply-dismiss="replyDismiss"
        @routine-stop="routineStop"
        @mark-folder="fileMarkFolder"
      />

      <ChatHistoryView ref="chatHistoryView" :connected="connected" :active="view === 'chat'" :persona-cards="personaCards" :persona-active-id="personaActiveId" :active-card-name="activeCardName" :live="live" :chat-live-answers="chatLiveAnswers" :chat-live-bar-expanded="chatLiveBarExpanded" @send="wsSend" @navigate="(v) => navigateToView(v as any)" @toggle-live-bar="chatLiveBarExpanded = !chatLiveBarExpanded" @dismiss-prepared="preparedDismiss" />

      <PeriodicReportsView
        v-if="view === 'reports'"
        :connected="connected"
        @open-sky-range="openSkyRange"
      />

      <MemoryBookPanel ref="memoryBookPanel" :connected="connected" :active="view === 'memory'" :memory-facts="memoryFacts" :episodes="episodes" :memory-rules="memoryRules" @send="wsSend" />
      <LifePlayXrPanel v-if="view === 'life_xr'" :sub="lifeXrSub" />
    <CompanionDepthPanel v-if="view === 'companion_depth'" :active="view === 'companion_depth'" />

      <PersonaStudioPanel ref="personaStudioPanel" :connected="connected" :active="view === 'persona'" :persona-cards="personaCards" :persona-active-id="personaActiveId" :active-card-name="activeCardName" @send="wsSend" />
      <ModuleGateBanner v-if="view === 'work' || view === 'taskdesk'" module-id="conn-helper" :active="view === 'work' || view === 'taskdesk'" @navigate="navigateToView" style="margin-bottom:14px" />
      <ModuleGateBanner v-if="view === 'wechat'" module-id="conn-wechat" :active="view === 'wechat'" @navigate="navigateToView" style="margin-bottom:14px" />
      <ModuleGateBanner v-if="view === 'files'" module-id="conn-files" :active="view === 'files'" @navigate="navigateToView" style="margin-bottom:14px" />
      <ModuleGateBanner v-if="view === 'vision'" module-id="conn-vision" :active="view === 'vision'" @navigate="navigateToView" style="margin-bottom:14px" />
      <ModuleGateBanner v-if="view === 'recordings'" module-id="model-voice-asr" :active="view === 'recordings'" @navigate="navigateToView" style="margin-bottom:14px" />

      <WorkSkillsPanel ref="workSkillsPanel" :connected="connected" :active="view === 'work'" @send="wsSend" />

      <div class="at-page" v-show="view === 'observed'">
        <header class="at-page-head">
          <div class="at-page-title-group">
            
            <h2 class="at-page-title">
              <span class="at-ic-badge accent"><UiIcon name="radar" :size="16" /></span>
              见闻
            </h2>
            <p class="at-page-sub">从电脑与手机听闻或看到的外部信息（与亲身经历分库存放，纯本机保存）</p>
          </div>
          <div class="at-page-actions">
            <span class="at-pill">{{ observedShown.length }} 条</span>
            <select v-model="observedChannel">
              <option value="">全部来源</option>
              <option v-for="[k, label] in observedChannels" :key="k" :value="k">{{ label }}</option>
            </select>
            <label style="display:inline-flex;align-items:center;gap:5px;font-size:0.8rem;color:var(--text-secondary)">
              <input type="checkbox" v-model="observedShowAll" /> 显示已标不对
            </label>
            <button @click="wsSend({ type: 'get_observed' })"><UiIcon name="refresh" :size="13" /> 刷新</button>
          </div>
        </header>

        <section class="at-card">
          <div v-if="observedShown.length" class="at-list">
            <div v-for="x in observedShown" :key="x.id" class="at-row" style="flex-direction:column;align-items:stretch;gap:6px" :class="{ dim: x.status !== 'active' }">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <span class="at-pill accent">{{ x.channelLabel }}{{ x.sourceLabel ? ` · ${x.sourceLabel}` : "" }}</span>
                <span v-if="x.related" class="at-pill ok">与你有关</span>
                <span v-if="x.status !== 'active'" class="at-pill warn">已标不对</span>
                <span class="hint" style="margin:0;margin-left:auto">{{ appDateTime(x.at) }} · 可信度 {{ Math.round(x.confidence * 100) }}%</span>
              </div>
              <div style="font-size:0.86rem;line-height:1.55">{{ x.doing ? `${x.doing}：` : "" }}{{ x.statement }}</div>
              <div class="alias-add" style="margin:0">
                <button v-if="x.history.length > 1" @click="observedOpen[x.id] = !observedOpen[x.id]">{{ observedOpen[x.id] ? "收起修订" : `修订记录 (${x.history.length - 1})` }}</button>
                <button v-if="x.status === 'active'" @click="wsSend({ type: 'revise_observed', payload: { id: x.id, action: 'wrong' } })">标为不对</button>
                <button class="danger" @click="wsSend({ type: 'revise_observed', payload: { id: x.id, action: 'delete' } })">删除</button>
              </div>
              <ol v-if="observedOpen[x.id]" class="hint" style="margin:4px 0 0">
                <li v-for="v in x.history" :key="v.version">
                  {{ appDateTime(v.at) }} {{ OPERATION_LABEL[v.operation] ?? v.operation }}：{{ v.statement }}{{ v.reason ? `（${v.reason}）` : "" }}
                </li>
              </ol>
            </div>
          </div>
          <p v-else-if="observedItems" class="at-empty">暂无见闻记录。</p>
        </section>
      </div>

      <PeoplePanel ref="peoplePanel" :connected="connected" :active="view === 'people'" :people-data="peopleData" :name-cands="nameCands" :live="live" @send="wsSend" @navigate="(v) => navigateToView(v as any)" />

      <TodoWorkspaceView
        v-if="view === 'todo'"
        :todo-open="todoOpen"
        :todo-closed="todoClosed"
        :todo-recent-closed="todoRecentClosed"
        :todo-auditing="todoAuditing"
        :watches="watches"
        :routines="routines"
        :notices="notices"
        :live="live"
        :prepared="prepared"
        :replies="replies"
        :reply-copied="replyCopied"
        :waiting-shown="waitingShown"
        :event-offers="eventOffers"
        :offers="offers"
        :quests="quests"
        :todo-same-cloud="todoSameCloud"
        :cloud-choices="cloudChoices"
        @send="wsSend"
        @navigate="(tab) => navigateToView(tab as AdminView)"
        @open-task-desk="openTaskDesk"
        @add-todo="todoWorkspaceAdd"
        @edit-what="todoEditWhat"
        @edit-when="todoEditWhen"
        @edit-lead="todoEditLead"
        @close-todo="todoClose"
        @reopen-todo="todoReopen"
        @run-todo="todoRun"
        @open-todo-folder="todoOpenFolder"
        @audit-todo="todoAudit"
        @revert-refinement="todoRevertRefinement"
        @watch-start="watchStart"
        @watch-stop="watchStop"
        @routine-stop="routineStop"
        @topic-stop="topicStop"
        @notice-stop="noticeStop"
        @set-live="setLive"
        @prepared-dismiss="preparedDismiss"
        @reply-copy="replyCopy"
        @reply-dismiss="replyDismiss"
        @waiting-answer="waitingAnswer"
        @event-offer-answer="eventOfferAnswer"
        @offer-answer="todoWorkspaceOfferAnswer"
        @set-same-cloud="todoSetSameCloud"
        @set-cloud-choice="setCloudChoice"
        @give-quest-file="giveQuestFile"
      />

      <TaskDesk v-if="view === 'taskdesk'" ref="deskPanel" :connected="connected" :initial-id="deskInitial" @select="rememberDesk" @send="wsSend" />
      <CampaignPanel v-if="view === 'campaigns'" :active="view === 'campaigns'" @send="wsSend" @navigate="(v) => navigateToView(v)" />

      <div class="at-page" v-show="view === 'recordings'">
        <header class="at-page-head">
          <div class="at-page-title-group">
            
            <h2 class="at-page-title">
              <span class="at-ic-badge accent"><UiIcon name="mic" :size="16" /></span>
              录音与录屏
            </h2>
            <p class="at-page-sub">本地音频转写、自动屏幕记录与跨通道纠错词表，所有原始素材仅存本机</p>
          </div>
          <div class="at-page-actions">
            <span v-if="sr" class="at-pill" :class="{ ok: sr.recording }">
              <span class="at-dot"></span>
              {{ sr.recording ? "自动录屏中" : "录屏未运行" }}
            </span>
          </div>
        </header>

        <nav class="at-seg" role="tablist">
          <button type="button" class="at-seg-btn" :class="{ on: recSubTab === 'audio' }" @click="recSubTab = 'audio'">
            <UiIcon name="mic" :size="13" /> 录音转文字
            <span class="at-seg-count">{{ recs.length }}</span>
          </button>
          <button type="button" class="at-seg-btn" :class="{ on: recSubTab === 'screenrec' }" @click="recSubTab = 'screenrec'">
            <UiIcon name="film" :size="13" /> 自动录屏
          </button>
          <button type="button" class="at-seg-btn" :class="{ on: recSubTab === 'asrfix' }" @click="recSubTab = 'asrfix'">
            <UiIcon name="edit" :size="13" /> 纠错词表
            <span class="at-seg-count">{{ asrFixes.length }}</span>
          </button>
        </nav>

        <div v-if="recSubTab === 'audio'" class="at-stack">
          <section class="at-card">
            <div class="at-card-head">
              <h3 class="at-card-title"><UiIcon name="upload" :size="15" /> 导入本地录音</h3>
              <span v-if="recFfmpeg" class="at-pill ok">ffmpeg 就绪</span>
            </div>
            <label class="rec-drop" :class="{ on: recDrag }"
                   @dragover.prevent="recDrag = true" @dragleave.prevent="recDrag = false" @drop.prevent="recOnDrop">
              <input type="file" accept="audio/*,.m4a,.amr,.opus" multiple hidden @change="recPick" />
              <span v-if="recUploading">正在上传「{{ recUploading }}」…</span>
              <span v-else>将录音文件拖入此处，或点击选择（m4a / mp3 / wav）</span>
            </label>
            <div class="rec-at">
              <label title="不填则优先识别文件名日期或修改时间">
                录制时间（选填）：
                <input v-model="recAt" type="datetime-local" />
              </label>
            </div>
            <p v-if="recUploadErr" class="rec-err">{{ recUploadErr }}</p>
            <div v-if="!recFfmpeg" class="rec-ff">
              <b>缺少 ffmpeg：</b>解码 m4a/mp3 需指定 <code>ffmpeg.exe</code> 完整路径
              <div class="rec-ff-row">
                <input v-model="recFfInput" placeholder="例如 D:\tools\ffmpeg.exe" @keyup.enter="recSetFfmpeg" />
                <button class="primary" :disabled="!recFfInput.trim()" @click="recSetFfmpeg">使用此路径</button>
              </div>
            </div>
            <p v-else class="hint" style="margin:8px 0 0">解码器：<code>{{ recFfmpeg.path }}</code></p>
          </section>

          <section class="at-card">
            <div class="at-card-head">
              <h3 class="at-card-title"><UiIcon name="file-text" :size="15" /> 已导入录音</h3>
              <span class="at-pill">{{ recs.length }} 条</span>
            </div>
            <div class="at-list" v-if="recs.length">
              <div v-for="r in recs" :key="r.id" class="at-row" style="flex-direction:column;align-items:stretch;gap:6px">
                <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
                  <b class="rec-name">{{ r.name }}</b>
                  <span class="at-pill">{{ (r.bytes / 1024 / 1024).toFixed(1) }} MB</span>
                  <span class="at-pill" :class="r.state === 'done' ? 'ok' : r.state === 'error' ? 'err' : 'accent'">
                    {{ REC_STATE[r.state] }}<template v-if="r.state === 'transcribing' && r.progress !== null"> {{ Math.round(r.progress * 100) }}%</template>
                  </span>
                  <span v-if="r.recordedAt" class="hint" style="margin:0" :title="r.recordedAtBasis ? REC_BASIS[r.recordedAtBasis] : undefined">录于 {{ recClock(r.recordedAt) }}</span>
                  <div style="margin-left:auto;display:flex;gap:6px">
                    <button v-if="r.state === 'done'" @click="recShow(r.id)">看转写</button>
                    <button v-if="r.state === 'error'" @click="recRetry(r.id)">重试</button>
                    <button class="danger" @click="recDelete(r)">删除</button>
                  </div>
                </div>
                <div v-if="r.state === 'transcribing' && r.progress !== null" class="rec-bar"><i :style="{ width: `${Math.round(r.progress * 100)}%` }"></i></div>
                <div v-if="r.error" class="rec-err">{{ r.error }}</div>
              </div>
            </div>
            <p v-else class="at-empty">暂无录音记录。</p>
          </section>

          <p v-if="recOpenErr" class="rec-err">{{ recOpenErr }}</p>
          <section v-if="recOpen" class="at-card">
            <div class="at-card-head">
              <h3 class="at-card-title">{{ recs.find((r) => r.id === recOpen?.id)?.name }}</h3>
              <div style="display:flex;align-items:center;gap:8px">
                <span class="at-pill">{{ recOpen.lines.length }} 句 · 你 {{ recOpen.ownerLines }} 句 · {{ Math.round(recOpen.durationSec / 60) }} 分钟</span>
                <button @click="recOpen = null">收起</button>
              </div>
            </div>
            <p v-if="!recOpen.speakersReliable" class="hint">此段录音难以区分多人声线，仅标注确认为你的句子。</p>
            <ol class="rec-lines">
              <li v-for="(l, i) in recOpen.lines" :key="i" :class="{ me: l.isOwner }">
                <span class="rec-t">{{ recTime(l.at) }}</span>
                <span class="rec-who">{{ l.isOwner ? "你" : (l.speaker || "") }}</span>
                <span class="rec-text">{{ l.text }}</span>
              </li>
            </ol>
          </section>
        </div>

        <!-- Tab 2：自动录屏与电脑声 -->
        <div v-else-if="recSubTab === 'screenrec'" class="at-stack">
          <template v-if="sr">
            <section class="at-card">
              <div class="at-card-head">
                <label class="sr-row" style="margin:0"><input type="checkbox" :checked="sr.enabled" @change="srSet({ enabled: ($event.target as HTMLInputElement).checked })" /> <b>启用自动录屏与电脑声记录</b></label>
                <span class="at-pill">{{ srSize(sr.bytes) }} · 画面保留 {{ sr.keepHours }} 小时 / 文字保留 {{ sr.transcriptKeepDays }} 天</span>
              </div>
              <p v-if="!sr.recording" class="hint" style="margin:4px 0 0">当前未录制：{{ sr.why }}</p>
              <p class="hint" style="margin:6px 0 0">
                截图 {{ sr.frames }} 张 · 文字 {{ sr.transcripts }} 段 · 待转音频 {{ sr.audioSegments }} 段<template v-if="sr.transcribing">（转写中）</template>
                <template v-if="sr.lastFrameAt"> · 最近截帧 {{ recTime(sr.lastFrameAt) }}</template>
                <template v-if="sr.lastAudioAt"> · 最近音频 {{ recTime(sr.lastAudioAt) }}</template>
                <template v-if="sr.recording"> · 电脑声音{{ sr.audioLive ? "正常" : "未接上" }}</template>
                <template v-if="sr.heard"> · 听出你在{{ sr.heard }}</template>
              </p>
            </section>

            <div class="at-grid-2">
              <section class="at-card">
                <div class="at-card-head">
                  <h3 class="at-card-title"><UiIcon name="folder" :size="15" /> 保存路径</h3>
                  <span v-if="sr.dirIsDefault" class="at-pill">默认位置</span>
                </div>
                <div style="font-size:0.78rem;word-break:break-all;margin-bottom:10px"><code>{{ sr.dir }}</code></div>
                <div class="rec-ff-row">
                  <input v-model="srDirInput" placeholder="新保存路径，如 E:\录屏" @keyup.enter="srSaveDir" />
                  <button class="primary" :disabled="!srDirInput.trim()" @click="srSaveDir">迁移</button>
                  <button v-if="!sr.dirIsDefault" @click="srSet({ dir: null })">默认</button>
                </div>
              </section>

              <section class="at-card">
                <div class="at-card-head">
                  <h3 class="at-card-title"><UiIcon name="shield" :size="15" /> 敏感窗口黑名单</h3>
                  <span v-if="sr.sensitiveNow" class="at-pill warn">当前命中</span>
                </div>
                <textarea v-model="srSensInput" rows="4" style="width:100%" @input="srSensDirty = true"></textarea>
                <button v-if="srSensDirty" class="primary" style="margin-top:8px" @click="srSaveSensitive">保存名单</button>
              </section>
            </div>

            <section class="at-card">
              <div class="at-card-head">
                <h3 class="at-card-title"><UiIcon name="file-text" :size="15" /> 电脑声转写与整理笔记</h3>
                <div style="display:flex;gap:8px;flex-wrap:wrap">
                  <button @click="wsSend({ type: 'get_screenrec_lines' })">{{ srLines ? "刷新转写" : "查看转写" }}</button>
                  <button v-if="srLines" @click="srLines = null">收起转写</button>
                  <button @click="wsSend({ type: 'get_screenrec_notes' })">{{ srNotes ? "刷新笔记" : "查看笔记" }}</button>
                  <button v-if="srNotes" @click="srNotes = null">收起笔记</button>
                </div>
              </div>
              <ol v-if="srLines && srLines.length" class="rec-lines">
                <li v-for="(l, i) in srLines" :key="i" :class="{ 'sr-music': l.music }">
                  <span class="rec-t">{{ recTime(l.at) }}</span>
                  <span class="rec-who">{{ l.self ? "你" : l.music ? "音" : "" }}</span>
                  <span class="rec-text">{{ l.text }}<small v-if="l.source" class="sr-src">{{ l.source }}</small><small v-if="l.raw" class="sr-src">原转写：{{ l.raw }}{{ l.unsure ? "（不确定）" : "" }}</small></span>
                </li>
              </ol>
              <p v-else-if="srLines" class="at-empty">暂无转写文字。</p>
              <p v-if="srExtractor" class="hint">{{ srExtractor }}</p>
              <ul v-if="srNotes && srNotes.length" class="sr-notes">
                <li v-for="n in srNotes" :key="n.id">
                  <div class="sr-note-head">
                    <span class="rec-t">{{ recClock(n.from) }}</span>
                    <b>{{ n.doing || "（未标明场景）" }}</b>
                    <small v-if="n.source" class="sr-src">{{ n.source }}</small>
                    <span class="sr-tag" :class="{ warn: n.blocked }">{{ n.blocked ? "仅留本页" : n.inMemory ? (n.related ? `已进见闻 · ${n.related} 相关` : "已进见闻") : "未记" }}</span>
                    <button class="danger" @click="wsSend({ type: 'delete_screenrec_note', payload: { id: n.id } })">删除</button>
                  </div>
                  <ol><li v-for="(p, i) in n.points" :key="i">{{ p }}</li></ol>
                  <div v-if="n.dropped" class="hint">另有 {{ n.dropped }} 条与原文不符未记录</div>
                </li>
              </ul>
              <p v-else-if="srNotes" class="at-empty">暂无整理笔记。</p>
              <p v-if="srErr" class="rec-err">{{ srErr }}</p>
            </section>
          </template>
        </div>

        <!-- Tab 3：转写纠错词表 -->
        <section v-else class="at-card">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="edit" :size="15" /> 转写纠错词表</h3>
            <span class="at-pill">{{ asrFixes.length }} 条</span>
          </div>
          <p class="at-card-desc">麦克风、录屏与录音三路转写共用（纯本机；人名请在人物页合并）。</p>
          <table class="alias-table" v-if="asrFixes.length">
            <thead><tr><th>听成了</th><th>替换为</th><th></th></tr></thead>
            <tbody>
              <tr v-for="(f, i) in asrFixes" :key="f.wrong">
                <td>{{ f.wrong }}</td>
                <td>{{ f.right }}</td>
                <td><button class="danger" @click="asrFixSave(asrFixes.filter((_, j) => j !== i))">删除</button></td>
              </tr>
            </tbody>
          </table>
          <div class="alias-add" style="margin-top:12px">
            <input v-model="asrFixNew.wrong" placeholder="听成了" maxlength="20" @keyup.enter="asrFixAdd" />
            <span>→</span>
            <input v-model="asrFixNew.right" placeholder="应该是" maxlength="20" @keyup.enter="asrFixAdd" />
            <button class="primary" @click="asrFixAdd" :disabled="!asrFixNew.wrong.trim() || !asrFixNew.right.trim()">添加</button>
          </div>
          <p v-if="asrFixErr" class="rec-err">{{ asrFixErr }}</p>
        </section>
      </div>


      <!-- 本机文件索引（Canvas-first Level 0 + Level 1 卡片） -->
      <div class="at-page" v-show="view === 'files'">
        <header class="at-page-head">
          <div class="at-page-title-group">
            
            <h2 class="at-page-title">
              <span class="at-ic-badge accent"><UiIcon name="folder" :size="16" /></span>
              本机文件索引
            </h2>
            <p class="at-page-sub">
              本地记住文件路径、文档摘要与图片线索，内容全部保留在本机
              <template v-if="fileIdx.lastRun"> · 上次：{{ appDateTime(fileIdx.lastRun.at) }}</template>
            </p>
          </div>
          <div class="at-page-actions">
            <span class="at-pill">{{ fileIdx.files }} 文件 · {{ fileIdx.docsRead }} 文档 · {{ fileIdx.imagesSeen }} 图 · {{ fileIdx.dbMB }}MB</span>
            <button :disabled="fileIdx.running" @click="fileSet({ rescan: true })">
              <UiIcon name="refresh" :size="13" /> 全部重扫
            </button>
          </div>
        </header>

        <nav class="at-seg" role="tablist">
          <button type="button" class="at-seg-btn" :class="{ on: filesSubTab === 'roots' }" @click="filesSubTab = 'roots'">
            <UiIcon name="database" :size="13" /> 盘符与进度
          </button>
          <button type="button" class="at-seg-btn" :class="{ on: filesSubTab === 'folders' }" @click="filesSubTab = 'folders'">
            <UiIcon name="folder" :size="13" /> 文件夹与习惯
            <span v-if="foldersToAsk.length" class="at-seg-count">{{ foldersToAsk.length }}</span>
          </button>
          <button type="button" class="at-seg-btn" :class="{ on: filesSubTab === 'images' }" @click="filesSubTab = 'images'">
            <UiIcon name="image" :size="13" /> 本机看图
          </button>
        </nav>

        <section v-show="filesSubTab === 'roots'" class="at-card">
          <div v-if="fileIdx.progress" class="file-progress">
            <div class="file-progress-head">
              <b>{{ fileIdx.progress.text }}</b>
              <span v-if="fileIdx.progress.of" class="at-mono">{{ fileIdx.progress.done }} / {{ fileIdx.progress.of }}</span>
              <span class="hint">已耗时 {{ fileElapsed(fileIdx.progress.startedAt) }}</span>
            </div>
            <div class="file-progress-track">
              <div v-if="fileIdx.progress.of" class="file-progress-fill" :style="{ width: `${Math.min(100, Math.round(100 * (fileIdx.progress.done ?? 0) / fileIdx.progress.of))}%` }"></div>
              <div v-else class="file-progress-busy"></div>
            </div>
            <div class="hint">后台低负载索引，不影响日常使用。<template v-if="fileIdx.running">当前修改将在本轮结束后生效。</template></div>
          </div>
          <table class="file-roots">
            <thead><tr><th>位置</th><th>扫描策略</th><th>判定依据</th><th>文件数</th><th></th></tr></thead>
            <tbody>
              <tr v-for="r in fileIdx.roots" :key="r.path" :class="{ ask: r.decision === 'ask' }">
                <td>{{ r.label }}<div class="hint">{{ fileRoleText(r) }}</div></td>
                <td>{{ fileDecisionText[r.decision] }}<span v-if="fileIdx.settings.driveChoice[r.path.slice(0, 1)] !== undefined" class="hint">（手动）</span></td>
                <td class="hint">{{ r.reason }}</td>
                <td class="at-num">{{ r.files || '—' }}</td>
                <td>
                  <template v-if="isDriveRoot(r.path)">
                    <button v-if="r.decision !== 'in'" @click="fileDriveSet(r.path, true)">要扫</button>
                    <button v-if="r.decision !== 'out'" @click="fileDriveSet(r.path, false)">不扫</button>
                    <button v-if="fileIdx.settings.driveChoice[r.path.slice(0, 1)] !== undefined" @click="fileDriveSet(r.path, null)">自动</button>
                  </template>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-if="!fileIdx.roots.length" class="at-empty">尚未扫描，大脑启动 1 分钟后会自动执行首次索引。</p>
        </section>

        <div v-show="filesSubTab === 'folders'" class="at-stack">
          <section class="at-card">
            <div class="at-card-head">
              <h3 class="at-card-title"><UiIcon name="folder" :size="15" /> 个人文件夹识别</h3>
              <span class="at-pill">你的 {{ fileIdx.owners.mine }} · 疑似 {{ fileIdx.owners.likely }} · 软件 {{ fileIdx.owners.app }}</span>
            </div>
            <p class="at-card-desc">
              用于学习你平时的文件分类与命名偏好。
              <b v-if="fileIdx.pendingMarks">正在清点，你刚标的 {{ fileIdx.pendingMarks }} 个将在结束后生效。</b>
            </p>
            <table class="file-roots" v-if="foldersToAsk.length">
              <thead><tr><th>文件夹</th><th>文档</th><th>依据</th><th></th></tr></thead>
              <tbody>
                <tr v-for="f in foldersToAsk" :key="f.path">
                  <td>{{ f.path }}<div v-if="f.inside || f.similar" class="hint">{{ f.inside ? `含 ${f.inside} 子目录` : "" }}{{ f.inside && f.similar ? "，" : "" }}{{ f.similar ? `另有 ${f.similar} 个同结构` : "" }}</div></td>
                  <td class="at-num">{{ f.docs }}</td>
                  <td class="hint">{{ f.owner === 'mine' ? '你的' : '多半是你的' }}：{{ f.reason }}</td>
                  <td class="owner-btns">
                    <button @click="fileMarkFolder(f.path, 'mine')">是我的</button>
                    <button @click="fileMarkFolder(f.path, 'not')">不是</button>
                  </td>
                </tr>
              </tbody>
            </table>
            <p v-else-if="fileIdx.myFolders.length" class="at-empty">全部待确认目录已核对完成。</p>
            <details v-if="foldersMarked.length" class="file-marked">
              <summary>已标记目录（{{ foldersMarked.length }}）</summary>
              <table class="file-roots">
                <thead><tr><th>文件夹</th><th>文档</th><th>标记</th><th></th></tr></thead>
                <tbody>
                  <tr v-for="f in foldersMarked" :key="f.path">
                    <td>{{ f.path }}<div v-if="f.inside || f.similar" class="hint">{{ f.inside ? `含 ${f.inside} 子目录` : "" }}{{ f.inside && f.similar ? "，" : "" }}{{ f.similar ? `另有 ${f.similar} 个同结构` : "" }}</div></td>
                    <td class="at-num">{{ f.docs }}</td>
                    <td class="hint">{{ f.owner === 'not' ? '排除' : '是我的' }}<span v-if="f.by === 'same' || f.reason.includes('生效')">（{{ f.reason }}）</span></td>
                    <td class="owner-btns">
                      <button :class="{ 'on-btn': f.owner !== 'not' }" @click="fileMarkFolder(f.path, 'mine')">是我的</button>
                      <button :class="{ 'on-btn': f.owner === 'not' }" @click="fileMarkFolder(f.path, 'not')">不是</button>
                      <button @click="fileMarkFolder(f.path, null)">自动</button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </details>
            <div class="wechat-row" style="margin-top:12px">
              <input v-model="markFolderDraft" placeholder="粘贴文件夹完整路径，标为你的常用目录" @keyup.enter="fileMarkFolder(markFolderDraft, 'mine'); markFolderDraft = ''" />
              <button @click="fileMarkFolder(markFolderDraft, 'mine'); markFolderDraft = ''">标为我的</button>
            </div>
          </section>

          <section class="at-card">
            <div class="at-card-head">
              <h3 class="at-card-title"><UiIcon name="sparkles" :size="15" /> 存放与命名习惯</h3>
              <button :disabled="fileIdx.makingHabits" @click="fileSet({ redoHabits: true })">
                <UiIcon name="refresh" :size="13" /> {{ fileIdx.makingHabits ? "总结中…" : "重新总结" }}
              </button>
            </div>
            <p class="at-card-desc">
              桌宠干活未指定保存位置时按以下习惯自动归档，每周自动更新。
              <span v-if="fileIdx.habits">上次：{{ appDate(fileIdx.habits.at) }}（分析了 {{ fileIdx.habits.folders }} 个目录）</span>
            </p>
            <ul v-if="fileIdx.habits?.rules.length" class="file-habits">
              <li v-for="(r, i) in fileIdx.habits.rules" :key="i">
                <b>{{ r.scene }}</b> → 放在 {{ r.where }}，命名风格「{{ r.naming }}」
                <div class="hint">{{ r.why }}；例：{{ r.evidence.join('、') }}</div>
              </li>
            </ul>
            <p v-else class="at-empty">尚未总结出命名习惯（完成首轮扫描与目录确认后生成）。</p>
          </section>
        </div>

        <section v-show="filesSubTab === 'images'" class="at-card">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="image" :size="15" /> 本机图片识别策略</h3>
          </div>
          <div class="wechat-row">
            <label class="wechat-group" style="margin:0"><input type="radio" :checked="fileIdx.settings.images === 'off'" @change="fileSet({ images: 'off' })" /> 不看</label>
            <label class="wechat-group" style="margin:0"><input type="radio" :checked="fileIdx.settings.images === 'cloud'" @change="fileSet({ images: 'cloud' })" /> 交给云端看</label>
            <label class="wechat-group" style="margin:0"><input type="radio" :checked="fileIdx.settings.images === 'local'" @change="fileSet({ images: 'local' })" /> 只在本机看</label>
          </div>
          <p class="hint" v-if="fileIdx.settings.images === 'cloud'">云端速度更快；隐私模式开启时自动切回本机。</p>
          <p class="hint" v-else-if="fileIdx.settings.images === 'local'">仅在电脑空闲时低频处理以下目录中的图片。</p>
          <div v-if="fileIdx.settings.images !== 'off'" class="at-list" style="margin-top:10px">
            <div class="at-row" v-for="d in fileIdx.settings.imageFolders" :key="d">
              <span class="at-mono">{{ d }}</span>
              <button @click="fileSet({ removeImageFolder: d })">移除</button>
            </div>
            <div class="wechat-row" style="margin-top:10px">
              <input v-model="imageFolderDraft" placeholder="添加图片目录，例如 D:\照片\截图" @keyup.enter="fileAddImageFolder" />
              <button @click="fileAddImageFolder">添加</button>
            </div>
          </div>
        </section>
      </div>

      <ScreenTimePanel v-if="visitedViews.has('screen')" ref="screenTimePanel" v-show="view === 'screen'" :connected="connected" :active="view === 'screen'" @send="wsSend" />

      <VisionPanel v-if="visitedViews.has('vision')" ref="visionPanel" v-show="view === 'vision'" :connected="connected" :active="view === 'vision'" @send="wsSend" />
      <PhonePanel v-if="visitedViews.has('phone')" ref="phonePanel" v-show="view === 'phone'" :connected="connected" :active="view === 'phone'" @send="wsSend" @open-watch="view = 'watch'" />
      <WatchPanel v-if="visitedViews.has('watch')" ref="watchPanel" v-show="view === 'watch'" :connected="connected" :active="view === 'watch'" @send="wsSend" @open-phone="view = 'phone'" />
      <DeskScreenPanel v-if="visitedViews.has('desk')" v-show="view === 'desk'" :active="view === 'desk'" />
      <SmartHomePanel v-if="visitedViews.has('smarthome')" ref="smartHomePanel" v-show="view === 'smarthome'" :active="view === 'smarthome'" />
      <EventsPanel v-if="visitedViews.has('events')" ref="eventsPanel" v-show="view === 'events'" :connected="connected" :active="view === 'events'" @send="wsSend" />
      <SessionsPanel v-if="visitedViews.has('sessions')" ref="sessionsPanel" v-show="view === 'sessions'" :connected="connected" :active="view === 'sessions'" @send="wsSend" />

      <WechatPanel v-if="visitedViews.has('wechat')" ref="wechatPanel" v-show="view === 'wechat'" :connected="connected" :active="view === 'wechat'" @send="wsSend" />
      <QqPanel v-if="visitedViews.has('qq')" v-show="view === 'qq'" :connected="connected" :active="view === 'qq'" />

      <!-- 运行状态（Canvas-first 诊断台：无外层大盒，顶部画布页眉 + KPI 带 + 诊断卡） -->
      <SystemDiagnosticsPanel ref="statusPanel" :active="view === 'status'" :runtime="runtime" :timezone-state="timezoneState" @send="wsSend" />

      <IntegrationsPanel ref="integrationsPanel" :connected="connected" :active="view === 'integrations'" @send="wsSend" />

      <!-- 系统设置工作台（Canvas-first + 四段分层 + 双栏归组 + 零杂乱堆叠） -->
      <SettingsPanel ref="settingsPanel" :connected="connected" :active="view === 'settings'" :timezone-state="timezoneState" :sr="sr" @send="wsSend" @navigate="(v) => navigateToView(v as any)" @set-timezone-mode="setTimezoneMode" @replay-boot="replayConsoleBoot" @modules-changed="applyHiddenNavTabs" @open-onboarding="onboardingOpen = true" />

      <VoiceSettingsPanel v-if="visitedViews.has('voice')" ref="voiceSettingsPanel" v-show="view === 'voice'" :connected="connected" :active="view === 'voice'" @send="wsSend" />

      <ShapeStudioPanel ref="shapeStudioPanel" v-if="view === 'shape'" :connected="connected" :active="view === 'shape'" @send="wsSend" />

      </main>
      </div>
    </div>
  </div>
</template>

<style src="./admin.css"></style>
