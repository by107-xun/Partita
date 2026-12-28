<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import {
  BRAIN_PORT,
  type CloudChoicesView,
  type EventOfferView,
  type LiveStateView,
  type MeetingOfferView,
  type NoticesView,
  type PreparedAnswerView,
  type QuestPanelView,
  type ReplySuggestionView,
  type RoutineView,
  type TodoView,
  type WatchView,
} from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";
import SmartWatchersGoalsRailCard from "./SmartWatchersGoalsRailCard.vue";
import { appDateTime, appDayKey, appHm, appLocalInputToIso, appMdHm } from "../utils/time";

export interface WaitingItemView {
  what: string;
  detail?: string;
  kind?: string;
}

const props = defineProps<{
  todoOpen: TodoView[];
  todoClosed: TodoView[];
  todoRecentClosed: number;
  todoAuditing: Set<number>;
  watches: WatchView[];
  routines: RoutineView[];
  notices: NoticesView | null;
  live: LiveStateView | null;
  prepared: PreparedAnswerView[];
  replies: ReplySuggestionView[];
  replyCopied: string;
  waitingShown: WaitingItemView | null;
  eventOffers: EventOfferView[];
  offers: MeetingOfferView[];
  quests: QuestPanelView | undefined;
  todoSameCloud: boolean;
  cloudChoices: CloudChoicesView;
}>();

const emit = defineEmits<{
  (e: "send", msg: unknown): void;
  (e: "navigate", tab: string): void;
  (e: "open-task-desk", id: string): void;
  (e: "add-todo", payload: { what: string; dueAt: string; leadMin?: number }): void;
  (e: "edit-what", todo: TodoView, what: string): void;
  (e: "edit-when", todo: TodoView, rawLocal: string): void;
  (e: "edit-lead", todo: TodoView, lead: string): void;
  (e: "close-todo", todo: TodoView, state: "done" | "dropped" | "invalid"): void;
  (e: "reopen-todo", todo: TodoView): void;
  (e: "run-todo", todo: TodoView): void;
  (e: "open-todo-folder", todo: TodoView): void;
  (e: "audit-todo", todo: TodoView): void;
  (e: "revert-refinement", todo: TodoView): void;
  (e: "watch-start", todoId: number): void;
  (e: "watch-stop", watchId: string): void;
  (e: "routine-stop", routineId: string): void;
  (e: "topic-stop", topic: string): void;
  (e: "notice-stop", url: string): void;
  (e: "set-live", on: boolean): void;
  (e: "prepared-dismiss", id: string): void;
  (e: "reply-copy", r: ReplySuggestionView, draft: string): void;
  (e: "reply-dismiss", id: string): void;
  (e: "waiting-answer", ok: boolean, guide?: string, alreadyDone?: boolean): void;
  (e: "event-offer-answer", id: string, ok: boolean, guide?: string, alreadyDone?: boolean): void;
  (e: "offer-answer", offer: MeetingOfferView, reject: boolean, picks: Record<string, boolean>, titles: Record<string, string>): void;
  (e: "set-same-cloud", on: boolean): void;
  (e: "set-cloud-choice", key: keyof CloudChoicesView, on: boolean): void;
  (e: "give-quest-file", askId: number, ev: Event): void;
}>();

const listTab = ref<"open" | "closed">("open");
const searchQuery = ref("");
const showSmartSettings = ref(false);
const showAddExtra = ref(false);
const expandedTodoId = ref<number | null>(null);
const menuTodoId = ref<number | null>(null);

const openWatchSec = ref(true);
const openAutoAdvSec = ref(true);
const openQuestSec = ref(true);
const openPendingSec = ref(false);
const openCyclesSec = ref(true);
const openExecSec = ref(true);
const openRadarSec = ref(false);

interface AutoAdvConfigView {
  enabled: boolean;
  dailyCap: number;
  minScore: number;
  createPrepFolder: boolean;
}
interface AutoAdvCandidateView {
  todoId: number;
  what: string;
  score: number;
  tier: "high" | "medium" | "low";
  reasons: string[];
}
interface AutoAdvRecordView {
  id: string;
  todoId: number;
  what: string;
  score: number;
  reasons: string[];
  mode: "quick_brief" | "prep_folder";
  summary: string;
  briefMarkdown: string;
  cluesCount: number;
  filesCount: number;
  templatePages: number;
  templateTitle?: string;
  folder?: string;
  at: number;
}
interface StitchedPackSummaryView {
  id: string;
  title: string;
  pageCount: number;
  expectedTotal: number | null;
  missingPages: number[];
  toMs: number;
}
const AUTO_ADV_API = `http://127.0.0.1:${BRAIN_PORT}/api/agent/auto-advance`;
const PREP_CARDS_API = `http://127.0.0.1:${BRAIN_PORT}/api/agent/prep-cards`;
const AUTONOMY_API = `http://127.0.0.1:${BRAIN_PORT}/api/agent/autonomy-matrix`;
const LIVE_DIGEST_API = `http://127.0.0.1:${BRAIN_PORT}/api/live/session-digest`;
const CYCLES_API = `http://127.0.0.1:${BRAIN_PORT}/api/todos/cycles`;
const EXEC_API = `http://127.0.0.1:${BRAIN_PORT}/api/agent/executor`;

interface ExecStepView {
  id: string;
  title: string;
  kind: string;
  risk: "read" | "prepare" | "irreversible";
  status: string;
  preview?: string;
  result?: string;
}
interface ExecRunView {
  id: string;
  todoId?: number;
  goal: string;
  targetUrl?: string;
  recipient?: string;
  status: "running" | "awaiting_approval" | "completed" | "rejected" | "failed";
  steps: ExecStepView[];
  matchedFiles: Array<{ name: string; path: string }>;
  pageTitle?: string;
  detectedFields?: Array<{ tag: string; type: string; name: string; label: string }>;
  filledFields?: Array<{ label: string; preview: string; isFile?: boolean }>;
  previewImageUrl?: string;
  receiptImageUrl?: string;
  receiptSnippet?: string;
  cdpHint?: string;
  mailtoUrl?: string;
  emlPath?: string;
  todoAutoClosed?: boolean;
  createdAt: number;
}
const execRuns = ref<ExecRunView[]>([]);
const execCdpHint = ref("");
const execCdpReady = ref(false);
const execCdpLaunching = ref(false);
const execGoal = ref("");
const execUrl = ref("");
const execBusy = ref(false);
const briefingBusy = ref(false);
const briefingText = ref("");

async function pushBriefingNow() {
  briefingBusy.value = true;
  try {
    const res = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/briefing/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const data = (await res.json()) as { ok?: boolean; briefing?: { headline?: string; summary?: string } };
    if (data.ok && data.briefing) {
      briefingText.value = `${data.briefing.headline ?? "今日简报"}：${data.briefing.summary ?? ""}`;
    }
  } finally {
    briefingBusy.value = false;
  }
}

function downloadCalendarIcs() {
  window.open(`http://127.0.0.1:${BRAIN_PORT}/api/schedule/calendar.ics?download=1`, "_blank");
}

async function refreshExecRuns() {
  try {
    const res = await fetch(EXEC_API);
    const data = (await res.json()) as {
      ok?: boolean;
      runs?: ExecRunView[];
      cdp?: { available?: boolean; hint?: string };
    };
    if (data.ok) {
      execRuns.value = data.runs ?? [];
      execCdpReady.value = Boolean(data.cdp?.available);
      execCdpHint.value = data.cdp?.hint ?? "";
    }
  } catch {  }
}

async function launchManagedCdpBrowser() {
  execCdpLaunching.value = true;
  try {
    const res = await fetch(`${EXEC_API}/launch-cdp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ startUrl: execUrl.value.trim() || undefined }),
    });
    const data = (await res.json()) as { ok?: boolean; note?: string; cdp?: { available?: boolean; hint?: string } };
    execCdpReady.value = Boolean(data.cdp?.available ?? data.ok);
    execCdpHint.value = data.note ?? data.cdp?.hint ?? "";
  } finally {
    execCdpLaunching.value = false;
  }
}

async function startExecRun(todoId?: number, goalOverride?: string) {
  const goal = (goalOverride ?? execGoal.value).trim();
  if (!todoId && goal.length < 2) return;
  execBusy.value = true;
  try {
    const res = await fetch(`${EXEC_API}/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ todoId, goal: goal || undefined, targetUrl: execUrl.value.trim() || undefined }),
    });
    const data = (await res.json()) as { ok?: boolean; runs?: ExecRunView[] };
    if (data.ok) {
      execRuns.value = data.runs ?? [];
      execGoal.value = "";
      execUrl.value = "";
    }
  } finally {
    execBusy.value = false;
  }
}

async function approveExecRun(runId: string) {
  try {
    const res = await fetch(`${EXEC_API}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ runId }),
    });
    const data = (await res.json()) as { ok?: boolean; runs?: ExecRunView[] };
    if (data.ok) execRuns.value = data.runs ?? [];
  } catch {  }
}

async function rejectExecRun(runId: string) {
  try {
    const res = await fetch(`${EXEC_API}/reject`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ runId }),
    });
    const data = (await res.json()) as { ok?: boolean; runs?: ExecRunView[] };
    if (data.ok) execRuns.value = data.runs ?? [];
  } catch {  }
}

interface TurnTrackedView {
  todoId: number;
  what: string;
  dueAt: string;
  slot: { slot: number; unit: string; label: string } | null;
  suggestedNextDueAt: string;
  suggestedVia: string;
  rolloverCount: number;
  lastReason?: string;
}
interface RecurringRuleView {
  id: string;
  title: string;
  cadence: "weekly" | "biweekly";
  weekdays: number[];
  time: string;
  leadMin: number;
  skipHolidays: boolean;
  active: boolean;
  autoDetected: boolean;
  source: string;
  quote: string;
  cadenceText: string;
  nextDueAt: string;
  nextDueLabel: string;
  hasOpenTodo: boolean;
}
const turnTodos = ref<TurnTrackedView[]>([]);
const recurringRules = ref<RecurringRuleView[]>([]);
const cyclesScanning = ref(false);
const cyclesHint = ref("");
const showAddCycle = ref(false);
const newCycleTitle = ref("");
const newCycleWeekday = ref(3);
const newCycleTime = ref("14:30");
const newCycleBiweekly = ref(false);

async function refreshCycles() {
  try {
    const res = await fetch(CYCLES_API);
    const data = (await res.json()) as { ok?: boolean; turnTodos?: TurnTrackedView[]; rules?: RecurringRuleView[] };
    if (data.ok) {
      turnTodos.value = data.turnTodos ?? [];
      recurringRules.value = data.rules ?? [];
    }
  } catch {  }
}

async function scanCyclesNow() {
  cyclesScanning.value = true;
  cyclesHint.value = "";
  try {
    const res = await fetch(`${CYCLES_API}/scan`, { method: "POST" });
    const data = (await res.json()) as {
      ok?: boolean;
      turnTodos?: TurnTrackedView[];
      rules?: RecurringRuleView[];
      discoveredCount?: number;
      rolledCount?: number;
      spawnedCount?: number;
    };
    if (data.ok) {
      turnTodos.value = data.turnTodos ?? [];
      recurringRules.value = data.rules ?? [];
      const parts: string[] = [];
      if (data.discoveredCount) parts.push(`新整理 ${data.discoveredCount} 条周期规律`);
      if (data.rolledCount) parts.push(`顺延 ${data.rolledCount} 条未轮到汇报`);
      if (data.spawnedCount) parts.push(`续出 ${data.spawnedCount} 条下期待办`);
      cyclesHint.value = parts.length ? parts.join(" · ") : "已扫描，当前都已对齐";
    }
  } catch {
    cyclesHint.value = "扫描失败，请稍后重试";
  } finally {
    cyclesScanning.value = false;
  }
}

async function rolloverTurnTodo(todoId: number) {
  try {
    const res = await fetch(`${CYCLES_API}/rollover`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ todoId }),
    });
    const data = (await res.json()) as { ok?: boolean; turnTodos?: TurnTrackedView[]; rules?: RecurringRuleView[] };
    if (data.ok) {
      turnTodos.value = data.turnTodos ?? [];
      recurringRules.value = data.rules ?? [];
      cyclesHint.value = "已顺延至下一节";
    }
  } catch {  }
}

async function submitNewCycle() {
  const title = newCycleTitle.value.trim();
  if (title.length < 2) return;
  try {
    const res = await fetch(`${CYCLES_API}/upsert`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title,
        cadence: newCycleBiweekly.value ? "biweekly" : "weekly",
        weekdays: [newCycleWeekday.value],
        time: newCycleTime.value || "14:30",
      }),
    });
    const data = (await res.json()) as { ok?: boolean; turnTodos?: TurnTrackedView[]; rules?: RecurringRuleView[] };
    if (data.ok) {
      turnTodos.value = data.turnTodos ?? [];
      recurringRules.value = data.rules ?? [];
      newCycleTitle.value = "";
      showAddCycle.value = false;
      cyclesHint.value = "已加入周期待办，办完后自动续下期";
    }
  } catch {  }
}

async function toggleCycleRule(rule: RecurringRuleView) {
  try {
    const res = await fetch(`${CYCLES_API}/toggle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: rule.id, active: !rule.active }),
    });
    const data = (await res.json()) as { ok?: boolean; turnTodos?: TurnTrackedView[]; rules?: RecurringRuleView[] };
    if (data.ok) {
      turnTodos.value = data.turnTodos ?? [];
      recurringRules.value = data.rules ?? [];
    }
  } catch {  }
}

async function deleteCycleRule(rule: RecurringRuleView) {
  try {
    const res = await fetch(`${CYCLES_API}/delete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: rule.id }),
    });
    const data = (await res.json()) as { ok?: boolean; turnTodos?: TurnTrackedView[]; rules?: RecurringRuleView[] };
    if (data.ok) {
      turnTodos.value = data.turnTodos ?? [];
      recurringRules.value = data.rules ?? [];
    }
  } catch {  }
}

interface LiveSessionDigestView {
  active: boolean;
  scene: "上课" | "开会" | null;
  durationMin: number;
  lineCount: number;
  charCount: number;
  pendingAudio: number;
  points: Array<{ atMs: number; hm: string; text: string }>;
  heardQuestions: Array<{ atMs: number; hm: string; text: string }>;
  suggestedAsks: string[];
  privacyBlocked?: boolean;
}
const liveDigest = ref<LiveSessionDigestView | null>(null);
async function refreshLiveDigest() {
  try {
    const res = await fetch(LIVE_DIGEST_API);
    const data = (await res.json()) as { ok?: boolean; digest?: LiveSessionDigestView };
    if (data.ok && data.digest) liveDigest.value = data.digest;
  } catch {  }
}

interface PrepCardView {
  cardKey?: string;
  kind?: "todo" | "class";
  todoId: number;
  what: string;
  dueHm: string;
  minutesUntil: number;
  urgency: "imminent" | "today" | "upcoming";
  venue: string;
  departureHint: string;
  weatherSummary: string;
  checklist: Array<{ kind: string; status: "ok" | "warn" | "info"; text: string }>;
}
interface AutonomyRuleView {
  id: string;
  tier: "auto" | "confirm" | "forbidden";
  title: string;
  detail: string;
  enabled: boolean;
  configurable: boolean;
  badge?: string;
}
interface AutonomyMatrixState {
  privacyActive: boolean;
  columns: { auto: AutonomyRuleView[]; confirm: AutonomyRuleView[]; forbidden: AutonomyRuleView[] };
  cost: {
    dayKey: string;
    questBudgetYuan: number;
    questSpentYuan: number;
    autoAdvanceUsed: number;
    autoAdvanceCap: number;
    apiCallsToday: number;
    promptTokensToday: number;
    completionTokensToday: number;
  };
  recentActions: Array<{ at: number; kind: string; title: string; detail: string }>;
}

const prepCards = ref<PrepCardView[]>([]);
const autonomyMatrix = ref<AutonomyMatrixState | null>(null);
const openPrepSec = ref(true);
const openMatrixSec = ref(false);
const matrixBusy = ref(false);

async function refreshPrepCards() {
  try {
    const res = await fetch(PREP_CARDS_API);
    const data = (await res.json()) as { ok?: boolean; cards?: PrepCardView[] };
    if (data.ok && Array.isArray(data.cards)) prepCards.value = data.cards;
  } catch {  }
}

async function refreshAutonomyMatrix() {
  try {
    const res = await fetch(AUTONOMY_API);
    const data = (await res.json()) as { ok?: boolean } & Partial<AutonomyMatrixState>;
    if (data.ok && data.columns && data.cost) {
      autonomyMatrix.value = {
        privacyActive: Boolean(data.privacyActive),
        columns: data.columns,
        cost: data.cost,
        recentActions: data.recentActions ?? [],
      };
    }
  } catch {  }
}

async function patchAutonomyMatrix(patch: Record<string, unknown>) {
  matrixBusy.value = true;
  try {
    const res = await fetch(AUTONOMY_API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const data = (await res.json()) as { ok?: boolean } & Partial<AutonomyMatrixState>;
    if (data.ok && data.columns && data.cost) {
      autonomyMatrix.value = {
        privacyActive: Boolean(data.privacyActive),
        columns: data.columns,
        cost: data.cost,
        recentActions: data.recentActions ?? [],
      };
      void refreshAutoAdvance();
    }
  } finally {
    matrixBusy.value = false;
  }
}
const autoAdvConfig = ref<AutoAdvConfigView>({ enabled: true, dailyCap: 3, minScore: 55, createPrepFolder: true });
const autoAdvTodayUsed = ref(0);
const autoAdvCandidates = ref<AutoAdvCandidateView[]>([]);
const autoAdvRecent = ref<AutoAdvRecordView[]>([]);
const autoAdvPacks = ref<StitchedPackSummaryView[]>([]);
const autoAdvBusy = ref(false);
const autoAdvTip = ref("");
const expandedAdvId = ref<string | null>(null);

function applyAutoAdvPayload(d: Record<string, unknown>) {
  if (d.config && typeof d.config === "object") autoAdvConfig.value = d.config as AutoAdvConfigView;
  if (typeof d.todayUsed === "number") autoAdvTodayUsed.value = d.todayUsed;
  if (Array.isArray(d.candidates)) autoAdvCandidates.value = d.candidates as AutoAdvCandidateView[];
  if (Array.isArray(d.recent)) autoAdvRecent.value = d.recent as AutoAdvRecordView[];
  if (Array.isArray(d.templatePacks)) autoAdvPacks.value = d.templatePacks as StitchedPackSummaryView[];
}

async function refreshAutoAdvance() {
  try {
    const res = await fetch(`${AUTO_ADV_API}/status`);
    const data = (await res.json()) as Record<string, unknown>;
    if (data.ok) applyAutoAdvPayload(data);
  } catch {  }
}

async function saveAutoAdvConfig(patch: Partial<AutoAdvConfigView>) {
  autoAdvBusy.value = true;
  autoAdvTip.value = "";
  try {
    const res = await fetch(`${AUTO_ADV_API}/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const data = (await res.json()) as Record<string, unknown>;
    if (data.ok) applyAutoAdvPayload(data);
  } finally {
    autoAdvBusy.value = false;
  }
}

async function runAutoAdvNow(todoId?: number) {
  autoAdvBusy.value = true;
  autoAdvTip.value = "";
  try {
    const res = await fetch(`${AUTO_ADV_API}/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(todoId !== undefined ? { todoId } : {}),
    });
    const data = (await res.json()) as Record<string, unknown> & {
      result?: { ran?: boolean; reason?: string; advanced?: AutoAdvRecordView };
    };
    if (data.ok) {
      applyAutoAdvPayload(data);
      if (data.result?.ran && data.result.advanced) {
        autoAdvTip.value = `已推进「${data.result.advanced.what.slice(0, 18)}」`;
        expandedAdvId.value = data.result.advanced.id;
      } else {
        const why = data.result?.reason;
        autoAdvTip.value =
          why === "privacy_on"
            ? "隐私模式开启中，已跳过"
            : why === "no_eligible_candidate"
              ? "当前暂无符合重要度与安全条件的可筹备待办"
              : why === "risky_blocked"
                ? "高风险操作已安全拦截"
                : "暂无可推进条目";
      }
    }
  } finally {
    autoAdvBusy.value = false;
  }
}

async function dismissAutoAdv(id: string) {
  try {
    const res = await fetch(`${AUTO_ADV_API}/dismiss`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const data = (await res.json()) as Record<string, unknown>;
    if (data.ok) applyAutoAdvPayload(data);
  } catch {  }
}

function openAdvFolder(todoId: number) {
  const match = props.todoOpen.find((t) => t.id === todoId) ?? props.todoClosed.find((t) => t.id === todoId);
  if (match) {
    emit("open-todo-folder", match);
    return;
  }
  emit("send", { type: "open_event_todo_folder", payload: { id: `todo:${todoId}` } });
}

onMounted(() => {
  void refreshAutoAdvance();
  void refreshPrepCards();
  void refreshAutonomyMatrix();
  void refreshLiveDigest();
  void refreshCycles();
  void refreshExecRuns();
});

const newWhat = ref("");
const newWhen = ref("");
const newLead = ref<number | "">("");

const guideDraft = ref<Record<string, string>>({});
const questText = ref<Record<number, string>>({});
const offerPick = ref<Record<string, boolean>>({});
const offerTitle = ref<Record<string, string>>({});

function ensureOfferDefaults(o: MeetingOfferView) {
  o.items.forEach((it, i) => {
    const k = `${o.id}:${i}`;
    if (offerPick.value[k] === undefined) offerPick.value[k] = Boolean(it.mine);
    if (offerTitle.value[k] === undefined) offerTitle.value[k] = it.title;
  });
}

const ORIGIN_META: Record<TodoView["origin"], { label: string; hint: string }> = {
  extracted: { label: "对话抽取", hint: "从你的对话或消息里自动抽取" },
  residue: { label: "被岔开", hint: "你做到一半被别的事岔开了" },
  told: { label: "手动记下", hint: "你亲口交代或手动添加" },
};

const STATE_LABEL: Record<string, string> = {
  done: "已完成",
  dropped: "不做了",
  invalid: "记错了",
};

const QUEST_STAGES: Record<string, string> = {
  closed: "已完结",
  followup: "等对方回复",
  queued: "等它起草",
  waiting: "等补材料",
  audit: "等独立复核",
  ready: "等你确认交付",
  paused: "等你处理",
  review: "等你核对",
};

const REPORT_LABEL: Record<string, string> = {
  done: "已完成",
  progress: "进行中",
  need_input: "待补答",
  waiting_external: "等对方",
  blocked: "受阻",
  failed: "失败",
};

const AUDIT_LABEL: Record<string, string> = {
  pass: "自查通过",
  needs_fix: "需修正",
  incomplete: "未完成",
};

const activeWatches = computed(() => props.watches.filter((w) => w.active));
const inactiveWatches = computed(() => props.watches.filter((w) => !w.active));

const activeWatchTodoIds = computed(() => new Set(activeWatches.value.map((w) => w.todoId)));

const activeRoutines = computed(() => props.routines.filter((r) => !r.stopped));
const activeNoticesCount = computed(() =>
  (props.notices?.sources.filter((s) => !s.stopped).length ?? 0)
  + (props.notices?.topics.filter((t) => !t.stopped).length ?? 0),
);

const liveAnswers = computed(() => props.prepared.filter((a) => a.kind === "实时答题"));
const otherPrepared = computed(() => props.prepared.filter((a) => a.kind !== "实时答题"));

const pendingActionCount = computed(() =>
  (props.waitingShown ? 1 : 0)
  + props.eventOffers.length
  + props.offers.length
  + props.replies.length
  + otherPrepared.value.length,
);

const activeQuestJobs = computed(() => props.quests?.jobs.filter((j) => j.stage !== "closed") ?? []);
const closedQuestJobs = computed(() => props.quests?.jobs.filter((j) => j.stage === "closed") ?? []);

const filteredOpenTodos = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  const base = !q
    ? props.todoOpen
    : props.todoOpen.filter((t) =>
      t.what.toLowerCase().includes(q)
      || (t.originNote || "").toLowerCase().includes(q)
      || (t.progress?.venue || "").toLowerCase().includes(q),
    );
  return base;
});

const filteredClosedTodos = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return !q
    ? props.todoClosed
    : props.todoClosed.filter((t) =>
      t.what.toLowerCase().includes(q) || (t.closedWhy || "").toLowerCase().includes(q),
    );
});

function formatDisplayNote(text?: string | null): string {
  if (!text) return "";
  return text
    .replace(/我[（(]主人自己[）)]/g, "我")
    .replace(/主人手动/g, "手动")
    .replace(/主人/g, "用户");
}

function clockText(isoOrMs: string | number): string {
  const iso = typeof isoOrMs === "number" ? new Date(isoOrMs).toISOString() : isoOrMs;
  return appHm(iso) || appMdHm(iso);
}

function dueState(t: TodoView): "overdue" | "soon" | "scheduled" | "none" {
  if (!t.dueAt) return "none";
  const ms = Date.parse(t.dueAt);
  if (!Number.isFinite(ms)) return "none";
  const diff = ms - Date.now();
  if (diff < 0) return "overdue";
  if (diff <= 3 * 3600_000) return "soon";
  return "scheduled";
}

function dueLabel(t: TodoView): string {
  if (!t.dueAt) return "无时间点";
  const nowDay = appDayKey(Date.now());
  const tomorrowDay = appDayKey(Date.now() + 86_400_000);
  const dk = appDayKey(t.dueAt);
  const hm = appHm(t.dueAt);
  if (dk === nowDay) return `今天 ${hm}`;
  if (dk === tomorrowDay) return `明天 ${hm}`;
  return appMdHm(t.dueAt);
}

function leadText(t: TodoView): string {
  if (!t.dueAt) return "";
  return t.leadMin >= 60
    ? `提前 ${Math.floor(t.leadMin / 60)} 小时${t.leadMin % 60 ? ` ${t.leadMin % 60} 分` : ""}`
    : `提前 ${t.leadMin} 分钟`;
}

function whenInputVal(t: TodoView): string {
  if (!t.dueAt) return "";
  const d = appDayKey(t.dueAt);
  const hm = appHm(t.dueAt);
  return d && hm ? `${d}T${hm}` : "";
}

function canReopen(t: TodoView): boolean {
  if (!t.closedAt) return false;
  const ms = Date.parse(t.closedAt);
  return Number.isFinite(ms) && Date.now() - ms < 86_400_000;
}

function submitAdd() {
  const what = newWhat.value.trim();
  if (!what) return;
  emit("add-todo", {
    what,
    dueAt: newWhen.value ? appLocalInputToIso(newWhen.value) : "",
    ...(newLead.value === "" ? {} : { leadMin: Number(newLead.value) }),
  });
  newWhat.value = "";
  newWhen.value = "";
  newLead.value = "";
  showAddExtra.value = false;
}

function toggleExpand(id: number) {
  expandedTodoId.value = expandedTodoId.value === id ? null : id;
  menuTodoId.value = null;
}

function toggleMenu(id: number) {
  menuTodoId.value = menuTodoId.value === id ? null : id;
}

function onBudgetChange(e: Event) {
  const el = e.target as HTMLInputElement;
  if (el.value && el.validity.valid) {
    emit("send", { type: "quest_action", payload: { action: "budget", yuan: el.valueAsNumber } });
  }
}

function submitOffer(o: MeetingOfferView, reject: boolean) {
  ensureOfferDefaults(o);
  emit("offer-answer", o, reject, offerPick.value, offerTitle.value);
}

function handleWaiting(ok: boolean, alreadyDone = false) {
  const g = (guideDraft.value.waiting || "").trim();
  delete guideDraft.value.waiting;
  emit("waiting-answer", ok, alreadyDone ? undefined : (g || undefined), alreadyDone || undefined);
}

function handleEventOffer(id: string, ok: boolean, alreadyDone = false) {
  const g = (guideDraft.value[id] || "").trim();
  delete guideDraft.value[id];
  emit("event-offer-answer", id, ok, alreadyDone ? undefined : (g || undefined), alreadyDone || undefined);
}
</script>

<template>
  <div class="tw-root" @click="menuTodoId = null">

    <header class="tw-header">
      <div class="tw-title-group">
        <h2 class="tw-title">待办与提醒</h2>
        <div class="tw-pills">
          <span class="tw-stat-pill accent">{{ todoOpen.length }} 条进行中</span>
          <span v-if="activeWatches.length" class="tw-stat-pill ok">
            <i class="live-dot" /> 正在盯 {{ activeWatches.length }} 项
          </span>
          <button
            v-if="pendingActionCount"
            type="button"
            class="tw-stat-pill warn clickable"
            @click="openPendingSec = !openPendingSec"
          >
            {{ pendingActionCount }} 项待拍板
          </button>
        </div>
      </div>

      <button
        type="button"
        class="tw-ghost-btn"
        :class="{ on: showSmartSettings }"
        @click="showSmartSettings = !showSmartSettings"
      >
        <UiIcon name="sliders" :size="14" />
        <span>智能判断设置</span>
      </button>
    </header>

    <Transition name="tw-slide">
      <section v-if="showSmartSettings" class="tw-settings-drawer">
        <div class="tw-settings-head">
          <span>判断与隐私偏好</span>
          <span class="tw-muted">关掉后仅用本机规则，不向云端发送上下文</span>
        </div>
        <div class="tw-settings-grid">
          <label class="tw-switch">
            <input type="checkbox" :checked="todoSameCloud" @change="emit('set-same-cloud', !todoSameCloud)" />
            <span><b>云端合并重复待办</b><small>同件事的新时间与说法自动归并到原条目</small></span>
          </label>
          <label class="tw-switch">
            <input type="checkbox" :checked="cloudChoices.routinesCloud" @change="emit('set-cloud-choice', 'routinesCloud', !cloudChoices.routinesCloud)" />
            <span><b>云端总结固定规律</b><small>从聊天与习惯里提炼周期安排</small></span>
          </label>
          <label class="tw-switch">
            <input type="checkbox" :checked="cloudChoices.arrivalCloud" @change="emit('set-cloud-choice', 'arrivalCloud', !cloudChoices.arrivalCloud)" />
            <span><b>云端研判出门去向</b><small>结合上下文更准地识别外出事项与自动销账</small></span>
          </label>
          <label class="tw-switch">
            <input type="checkbox" :checked="cloudChoices.liveStrict" @change="emit('set-cloud-choice', 'liveStrict', !cloudChoices.liveStrict)" />
            <span><b>实时答题前本机隐私核验</b><small>更稳妥但稍慢；本机模型未开时暂停发问</small></span>
          </label>
        </div>
      </section>
    </Transition>

    <div class="tw-composer">
      <div class="tw-composer-main">
        <span class="tw-plus">+</span>
        <input
          v-model="newWhat"
          class="tw-composer-input"
          placeholder="记一条要做的事，回车即添加…"
          @keyup.enter="submitAdd"
        />
        <button
          type="button"
          class="tw-icon-pill"
          :class="{ on: showAddExtra || Boolean(newWhen) }"
          title="设定截止时间与提前提醒"
          @click="showAddExtra = !showAddExtra"
        >
          <UiIcon name="calendar" :size="14" />
          <span>{{ newWhen ? "已设时间" : "设时间" }}</span>
        </button>
        <button
          type="button"
          class="primary tw-add-btn"
          :disabled="!newWhat.trim()"
          @click="submitAdd"
        >
          添加
        </button>
      </div>
      <div v-if="showAddExtra" class="tw-composer-extra">
        <label class="tw-field">
          <span>执行时间</span>
          <input v-model="newWhen" type="datetime-local" />
        </label>
        <label class="tw-field narrow">
          <span>提前提醒（分）</span>
          <input v-model.number="newLead" type="number" min="0" max="240" step="5" placeholder="自动" />
        </label>
        <span class="tw-muted">留空时间＝无截止点，你说做完才销账</span>
      </div>
    </div>

    <div class="tw-layout">

      <section class="tw-main-col">
        <div class="tw-list-bar">
          <div class="tw-seg">
            <button type="button" :class="{ on: listTab === 'open' }" @click="listTab = 'open'">
              进行中 <em>{{ todoOpen.length }}</em>
            </button>
            <button type="button" :class="{ on: listTab === 'closed' }" @click="listTab = 'closed'">
              已了结 <em>{{ todoClosed.length }}</em>
            </button>
          </div>
          <div class="tw-search-wrap">
            <input v-model="searchQuery" class="tw-search" placeholder="筛选待办…" />
          </div>
        </div>

        <div v-if="listTab === 'open'" class="tw-cards">
          <div v-if="!filteredOpenTodos.length" class="tw-empty">
            <div class="tw-empty-title">{{ searchQuery ? "没有匹配的待办" : "手头清清爽爽，暂时没有挂着的事" }}</div>
            <p class="tw-muted">在上方输入框敲一句即可记下；平时对话提到时间安排时，它也会自动帮你记好。</p>
          </div>

          <article
            v-for="t in filteredOpenTodos"
            :key="t.id"
            class="todo-card"
            :class="[`due-${dueState(t)}`, { expanded: expandedTodoId === t.id }]"
          >
            <div class="todo-row">
              <button
                type="button"
                class="todo-check"
                title="标为已完成"
                @click="emit('close-todo', t, 'done')"
              >
                <span class="check-ring" />
              </button>

              <div class="todo-body" @click="toggleExpand(t.id)">
                <div class="todo-headline">
                  <span class="todo-text">{{ t.what }}</span>
                  <span v-if="activeWatchTodoIds.has(t.id)" class="chip ok" title="正在持续留意新进展">
                    <i class="live-dot" />在盯
                  </span>
                  <span v-if="t.task" class="chip" :class="t.task.status?.state === 'failed' ? 'err' : 'accent'">
                    {{ t.task.status?.state === "ready" ? `已交出 ${t.task.status.files} 份` : t.task.status?.state === "failed" ? "执行失败" : `已交给 ${t.task.agent}` }}
                  </span>
                </div>

                <div class="todo-sub">
                  <span class="time-badge" :class="dueState(t)">
                    {{ dueLabel(t) }}
                    <template v-if="t.dueAt"> · {{ leadText(t) }}</template>
                  </span>
                  <span class="meta-dot">·</span>
                  <span class="meta-txt" :title="ORIGIN_META[t.origin].hint">
                    {{ t.origin === "residue" && t.originNote ? `被「${t.originNote}」岔开` : ORIGIN_META[t.origin].label }}
                  </span>
                  <span v-if="t.confidence !== null && t.confidence < 0.8" class="chip warn">
                    把握 {{ Math.round(t.confidence * 100) }}%
                  </span>
                  <span v-if="t.remindedAt" class="meta-txt">· 已提前提醒</span>
                  <span v-if="t.refined" class="meta-txt accent-txt">· 已结合事件更新</span>
                </div>

                <div v-if="t.progress" class="todo-note">
                  {{ t.progress.reason }}
                  <template v-if="t.progress.venue"> · 地点 {{ t.progress.venue }}</template>
                  <template v-if="t.progress.held"> · 已暂停到点提醒</template>
                </div>
              </div>

              <!-- 精简主操作 + 收纳次要菜单 -->
              <div class="todo-actions" @click.stop>
                <button
                  v-if="!t.task"
                  type="button"
                  class="act-btn"
                  title="建任务文件夹，交给它先做"
                  @click="emit('run-todo', t)"
                >先做</button>
                <button
                  v-else
                  type="button"
                  class="act-btn"
                  title="打开任务文件夹"
                  @click="emit('open-todo-folder', t)"
                >文件夹</button>

                <button
                  v-if="!activeWatchTodoIds.has(t.id)"
                  type="button"
                  class="act-btn"
                  title="持续留意微信/录音里的改期与新消息"
                  @click="emit('watch-start', t.id)"
                >盯一下</button>

                <button
                  type="button"
                  class="act-btn icon-only"
                  :class="{ on: expandedTodoId === t.id }"
                  title="展开编辑时间与详情"
                  @click="toggleExpand(t.id)"
                >
                  <UiIcon name="sliders" :size="13" />
                </button>

                <div class="more-wrap">
                  <button
                    type="button"
                    class="act-btn icon-only"
                    title="更多操作"
                    @click="toggleMenu(t.id)"
                  >⋯</button>
                  <div v-if="menuTodoId === t.id" class="more-menu">
                    <button v-if="t.task" type="button" :disabled="todoAuditing.has(t.id)" @click="emit('audit-todo', t); menuTodoId = null">
                      {{ todoAuditing.has(t.id) ? "复查中…" : "复查产出" }}
                    </button>
                    <button type="button" @click="emit('close-todo', t, 'dropped'); menuTodoId = null">不做了</button>
                    <button type="button" class="danger-item" @click="emit('close-todo', t, 'invalid'); menuTodoId = null">抽错了（记错了）</button>
                  </div>
                </div>
              </div>
            </div>

            <!-- 展开态：内联编辑标题 / 时间 / 提前量 / 产出报告 / 关联邮件 -->
            <div v-if="expandedTodoId === t.id" class="todo-drawer">
              <div class="drawer-edit-grid">
                <label class="tw-field wide">
                  <span>内容</span>
                  <input
                    :value="t.what"
                    @change="emit('edit-what', t, ($event.target as HTMLInputElement).value)"
                  />
                </label>
                <label class="tw-field">
                  <span>执行时间</span>
                  <input
                    type="datetime-local"
                    :value="whenInputVal(t)"
                    @change="emit('edit-when', t, ($event.target as HTMLInputElement).value)"
                  />
                </label>
                <label v-if="t.dueAt" class="tw-field narrow">
                  <span>提前（分）</span>
                  <input
                    type="number"
                    min="0"
                    max="240"
                    step="5"
                    :value="t.leadMin"
                    @change="emit('edit-lead', t, ($event.target as HTMLInputElement).value)"
                  />
                </label>
              </div>

              <div v-if="t.refined" class="drawer-strip">
                <span>原描述：「{{ t.refined.prevWhat }}」· {{ t.refined.summary }}</span>
                <button type="button" class="tw-link-btn" @click="emit('revert-refinement', t)">还原旧文案</button>
              </div>

              <div v-if="t.task?.report || t.task?.audit" class="drawer-deliver">
                <div v-if="t.task.report" class="deliver-line">
                  <span class="chip" :class="t.task.report.status === 'done' ? 'ok' : t.task.report.status === 'failed' || t.task.report.status === 'blocked' ? 'err' : ''">
                    {{ REPORT_LABEL[t.task.report.status] ?? t.task.report.status }}
                  </span>
                  <span>{{ t.task.report.summary || "（无摘要）" }}</span>
                  <span v-if="t.task.report.ask" class="tw-muted">· 待问：{{ t.task.report.ask.text }}</span>
                </div>
                <div v-if="t.task.audit" class="deliver-line">
                  <span class="chip" :class="t.task.audit.verdict === 'pass' ? 'ok' : 'warn'">
                    {{ AUDIT_LABEL[t.task.audit.verdict] ?? t.task.audit.verdict }}
                  </span>
                  <span>产出 {{ t.task.audit.files.length }} 份 · 待确认 {{ t.task.audit.todoConfirmCount }}</span>
                </div>
                <details v-if="t.task.audit?.issues.length" class="tw-details">
                  <summary>查看自查问题（{{ t.task.audit.issueCount }} 条）</summary>
                  <div v-for="(iss, idx) in t.task.audit.issues" :key="idx" class="issue-row">
                    <b>[{{ iss.severity }}] {{ iss.item }}</b>：{{ iss.detail }}
                  </div>
                </details>
              </div>

              <details v-if="t.mailUpdates?.length" class="tw-details">
                <summary>关联邮件线索（{{ t.mailUpdates.length }}）</summary>
                <div v-for="m in t.mailUpdates" :key="m.messageId" class="mail-row">
                  <div class="mail-head">
                    <b>{{ m.subject }}</b>
                    <span class="tw-muted">{{ m.from }} · {{ appDateTime(m.at) }}</span>
                  </div>
                  <p>{{ m.preview }}</p>
                  <div class="mail-acts">
                    <a :href="m.url" target="_blank" rel="noopener noreferrer">查看原邮件 ↗</a>
                    <button
                      v-if="!m.reviewed"
                      type="button"
                      class="tw-link-btn"
                      @click="emit('send', { type: 'review_todo_mail', payload: { todoId: t.id, messageId: m.messageId } })"
                    >标为已看</button>
                    <span v-else class="tw-muted">已看过</span>
                  </div>
                </div>
              </details>
            </div>
          </article>
        </div>

        <!-- 已了结清单 -->
        <div v-else class="tw-cards">
          <div v-if="!filteredClosedTodos.length" class="tw-empty">
            <div class="tw-empty-title">暂无已了结记录</div>
          </div>
          <article v-for="t in filteredClosedTodos" :key="t.id" class="todo-card closed">
            <div class="todo-row">
              <span class="closed-mark" :class="t.state">
                {{ t.state === "done" ? "✓" : t.state === "invalid" ? "×" : "–" }}
              </span>
              <div class="todo-body">
                <div class="todo-headline">
                  <span class="todo-text">{{ t.what }}</span>
                  <span class="chip" :class="t.state === 'done' ? 'ok' : t.state === 'invalid' ? 'err' : ''">
                    {{ STATE_LABEL[t.state] ?? t.state }}
                  </span>
                </div>
                <div class="todo-sub">
                  <span>{{ formatDisplayNote(t.closedWhy) || "已销账" }}</span>
                  <span v-if="t.closedAt" class="meta-dot">·</span>
                  <span v-if="t.closedAt">{{ appDateTime(t.closedAt) }}</span>
                  <span v-if="t.confidence !== null" class="meta-dot">·</span>
                  <span v-if="t.confidence !== null">原把握 {{ Math.round(t.confidence * 100) }}%</span>
                </div>
              </div>
              <div class="todo-actions">
                <button v-if="canReopen(t)" type="button" class="act-btn" @click="emit('reopen-todo', t)">恢复</button>
              </div>
            </div>
          </article>
        </div>
      </section>

      <!-- ── 右栏：它在替你盯着（可折叠伴随轨） ── -->
      <aside class="tw-side-col">
        <!-- 1. 正在盯的事 -->
        <section class="rail-card">
          <button type="button" class="rail-head" @click="openWatchSec = !openWatchSec">
            <span class="rail-title">
              <i class="live-dot" :class="{ off: !activeWatches.length }" />
              正在盯的事
              <em>{{ activeWatches.length }}</em>
            </span>
            <span class="rail-chevron">{{ openWatchSec ? "−" : "+" }}</span>
          </button>
          <div v-if="openWatchSec" class="rail-body">
            <p v-if="!watches.length" class="tw-muted">
              待办记下后它会自动判断是否需要留意群聊/邮件动态，你也可以在左侧点「盯一下」。
            </p>
            <div v-for="w in activeWatches" :key="w.id" class="watch-item">
              <div class="watch-top">
                <span class="watch-name">{{ w.what }}</span>
                <button type="button" class="tw-link-btn" @click="emit('watch-stop', w.id)">停盯</button>
              </div>
              <div class="watch-look">{{ w.lookFor }} · {{ w.web ? "身边消息 + 网页" : "身边消息" }}</div>
              <div v-for="n in w.news" :key="n.at" class="watch-news">
                <span>{{ clockText(n.at) }}</span> {{ n.what }}
                <a v-if="n.url" :href="n.url" target="_blank" rel="noopener">原文 ↗</a>
              </div>
            </div>
            <details v-if="inactiveWatches.length" class="tw-details">
              <summary>已结束盯梢（{{ inactiveWatches.length }}）</summary>
              <div v-for="w in inactiveWatches" :key="w.id" class="watch-item ended">
                <div class="watch-name">{{ w.what }}</div>
                <div class="watch-look">{{ w.stopWhy || "已停止" }}</div>
              </div>
            </details>
          </div>
        </section>

        <!-- 1.1 智能结构化盯守（股票/12306车票/降价）+ 多步生活目标编排 -->
        <SmartWatchersGoalsRailCard />

        <!-- 1.2 行动准备卡（考前/会前/出行前自动融合天气、地点与本机材料检查） -->
        <section v-if="prepCards.length" class="rail-card">
          <button type="button" class="rail-head" @click="openPrepSec = !openPrepSec">
            <span class="rail-title">
              行动准备卡
              <em>{{ prepCards.length }}</em>
            </span>
            <span class="rail-chevron">{{ openPrepSec ? "−" : "+" }}</span>
          </button>
          <div v-if="openPrepSec" class="rail-body">
            <div v-for="pc in prepCards" :key="pc.cardKey || pc.todoId" class="prep-card">
              <div class="prep-head">
                <span class="prep-title">{{ pc.what }}</span>
                <span v-if="pc.kind === 'class'" class="chip">课表</span>
                <span v-if="pc.weatherSummary" class="chip">{{ pc.weatherSummary }}</span>
                <span class="chip" :class="pc.urgency === 'imminent' ? 'warn' : 'accent'">
                  {{ pc.dueHm }}
                </span>
              </div>
              <div class="prep-sub">{{ pc.departureHint }}</div>
              <ul class="prep-list">
                <li v-for="(it, idx) in pc.checklist" :key="idx" :class="`st-${it.status}`">
                  {{ it.text }}
                </li>
              </ul>
            </div>
          </div>
        </section>

        <!-- 1.3 三栏自主权限与成本透明矩阵 -->
        <section v-if="autonomyMatrix" class="rail-card">
          <button type="button" class="rail-head" @click="openMatrixSec = !openMatrixSec">
            <span class="rail-title">
              自主权限与费用
              <em>¥{{ autonomyMatrix.cost.questSpentYuan.toFixed(2) }}/{{ autonomyMatrix.cost.questBudgetYuan }}</em>
            </span>
            <span class="rail-chevron">{{ openMatrixSec ? "−" : "+" }}</span>
          </button>
          <div v-if="openMatrixSec" class="rail-body">
            <div class="mx-cost-bar">
              <span>今日调用 <b>{{ autonomyMatrix.cost.apiCallsToday }}</b> 次</span>
              <span>·</span>
              <span>Token <b>{{ Math.round((autonomyMatrix.cost.promptTokensToday + autonomyMatrix.cost.completionTokensToday) / 1000) }}k</b></span>
              <span>·</span>
              <label class="mx-budget-in">
                日预算 ¥
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="1"
                  :value="autonomyMatrix.cost.questBudgetYuan"
                  :disabled="matrixBusy"
                  @change="patchAutonomyMatrix({ questBudgetYuan: Number(($event.target as HTMLInputElement).value) })"
                />
              </label>
            </div>
            <div class="mx-tier">
              <div class="mx-tier-head ok">可自动静默执行</div>
              <div v-for="r in autonomyMatrix.columns.auto" :key="r.id" class="mx-row">
                <div class="mx-row-top">
                  <span class="mx-name">{{ r.title }}</span>
                  <span v-if="r.badge" class="chip ok">{{ r.badge }}</span>
                </div>
                <div class="mx-detail">{{ r.detail }}</div>
              </div>
            </div>
            <div class="mx-tier">
              <div class="mx-tier-head warn">先交草案 · 等你点头</div>
              <div v-for="r in autonomyMatrix.columns.confirm" :key="r.id" class="mx-row">
                <div class="mx-row-top">
                  <span class="mx-name">{{ r.title }}</span>
                  <span v-if="r.badge" class="chip warn">{{ r.badge }}</span>
                </div>
                <div class="mx-detail">{{ r.detail }}</div>
              </div>
            </div>
            <div class="mx-tier">
              <div class="mx-tier-head err">禁止自动操作</div>
              <div v-for="r in autonomyMatrix.columns.forbidden" :key="r.id" class="mx-row">
                <div class="mx-row-top">
                  <span class="mx-name">{{ r.title }}</span>
                  <span v-if="r.badge" class="chip err">{{ r.badge }}</span>
                </div>
                <div class="mx-detail">{{ r.detail }}</div>
              </div>
            </div>
            <div v-if="autonomyMatrix.recentActions.length" class="mx-log">
              <div class="adv-sec-label">今日后台自主行动流水（{{ autonomyMatrix.recentActions.length }}）</div>
              <div v-for="(a, i) in autonomyMatrix.recentActions.slice(0, 6)" :key="i" class="mx-log-row">
                <span class="mx-log-t">{{ appHm(a.at) }}</span>
                <span class="mx-log-txt">{{ a.title }} · {{ a.detail }}</span>
              </div>
            </div>
          </div>
        </section>

        <!-- 1.5 Personal Agent 主动持续推进（与「一直盯」并行，有限额有安全闸） -->
        <section class="rail-card">
          <button type="button" class="rail-head" @click="openAutoAdvSec = !openAutoAdvSec">
            <span class="rail-title">
              主动持续推进
              <em>{{ autoAdvTodayUsed }}/{{ autoAdvConfig.dailyCap }}</em>
            </span>
            <span class="rail-chevron">{{ openAutoAdvSec ? "−" : "+" }}</span>
          </button>
          <div v-if="openAutoAdvSec" class="rail-body">
            <div class="adv-sub">
              与「一直盯」并行 · 盯梢看外界动态，持续推进按重要度提前攒齐本机资料、线索与多页模板截图。
            </div>
            <div class="adv-toolbar">
              <label class="adv-switch">
                <input
                  type="checkbox"
                  :checked="autoAdvConfig.enabled"
                  :disabled="autoAdvBusy"
                  @change="saveAutoAdvConfig({ enabled: ($event.target as HTMLInputElement).checked })"
                />
                <span>{{ autoAdvConfig.enabled ? "自动推进已开" : "已暂停" }}</span>
              </label>
              <button
                type="button"
                class="primary tw-mini-cta"
                :disabled="autoAdvBusy"
                @click="runAutoAdvNow()"
              >{{ autoAdvBusy ? "推进中…" : "立即推进" }}</button>
            </div>
            <div class="adv-controls">
              <label class="adv-field">
                <span>每日上限</span>
                <select
                  :value="autoAdvConfig.dailyCap"
                  :disabled="autoAdvBusy"
                  @change="saveAutoAdvConfig({ dailyCap: Number(($event.target as HTMLSelectElement).value) })"
                >
                  <option v-for="n in [1, 2, 3, 4, 5, 6, 8]" :key="n" :value="n">{{ n }} 条/天</option>
                </select>
              </label>
              <label class="adv-field">
                <span>重要度阈值</span>
                <select
                  :value="autoAdvConfig.minScore"
                  :disabled="autoAdvBusy"
                  @change="saveAutoAdvConfig({ minScore: Number(($event.target as HTMLSelectElement).value) })"
                >
                  <option :value="45">45（积极）</option>
                  <option :value="55">55（推荐）</option>
                  <option :value="65">65（稳健）</option>
                  <option :value="75">75（仅紧急）</option>
                </select>
              </label>
            </div>
            <label class="adv-switch muted">
              <input
                type="checkbox"
                :checked="autoAdvConfig.createPrepFolder"
                :disabled="autoAdvBusy"
                @change="saveAutoAdvConfig({ createPrepFolder: ($event.target as HTMLInputElement).checked })"
              />
              <span>高分文档类自动建筹备文件夹（只读不改原文件）</span>
            </label>
            <p v-if="autoAdvTip" class="adv-tip">{{ autoAdvTip }}</p>

            <div v-if="autoAdvPacks.length" class="adv-packs">
              <div class="adv-sec-label">
                <UiIcon name="layers" :size="12" /> 已自动拼合的多页模板截图（{{ autoAdvPacks.length }} 套）
              </div>
              <div v-for="p in autoAdvPacks" :key="p.id" class="adv-pack-pill">
                <span class="adv-pack-name">{{ p.title }}</span>
                <span class="adv-pack-meta">
                  {{ p.pageCount }}页<template v-if="p.expectedTotal">/{{ p.expectedTotal }}页</template>
                  <template v-if="p.missingPages.length"> · 缺 {{ p.missingPages.join(",") }}</template>
                </span>
              </div>
            </div>

            <div v-if="autoAdvRecent.length" class="adv-list">
              <div v-for="r in autoAdvRecent" :key="r.id" class="watch-item">
                <div class="watch-top">
                  <span class="watch-name">{{ r.what }}</span>
                  <span class="chip accent">{{ r.score }}分</span>
                </div>
                <div class="watch-look">{{ r.summary }}</div>
                <div class="adv-acts">
                  <button
                    type="button"
                    class="tw-link-btn"
                    @click="expandedAdvId = expandedAdvId === r.id ? null : r.id"
                  >{{ expandedAdvId === r.id ? "收起简报" : "查看简报" }}</button>
                  <button v-if="r.folder" type="button" class="tw-link-btn" @click="openAdvFolder(r.todoId)">打开文件夹</button>
                  <button type="button" class="tw-link-btn" @click="dismissAutoAdv(r.id)">收起</button>
                </div>
                <pre v-if="expandedAdvId === r.id" class="adv-brief-pre">{{ r.briefMarkdown }}</pre>
              </div>
            </div>
            <div v-else-if="autoAdvCandidates.length" class="adv-cands">
              <div class="adv-sec-label">待推进候选（前 {{ Math.min(3, autoAdvCandidates.length) }} 条）</div>
              <div v-for="c in autoAdvCandidates.slice(0, 3)" :key="c.todoId" class="adv-cand-row">
                <span class="adv-cand-name">{{ c.what }}</span>
                <span class="adv-cand-score">{{ c.score }}分</span>
                <button type="button" class="tw-link-btn" :disabled="autoAdvBusy" @click="runAutoAdvNow(c.todoId)">先筹备</button>
              </div>
            </div>
            <div v-else class="tw-muted">暂无高重要度可筹备待办，有新汇报/材料类待办时会自动评估。</div>
          </div>
        </section>

        <!-- 2. 实时答题与课中实时要点（仅启用、课会进行中或已有答题记录时显示） -->
        <section v-if="live?.enabled || liveAnswers.length || liveDigest?.active" class="rail-card compact">
          <div class="live-row">
            <div>
              <div class="rail-title">
                课会实时辅助
                <em v-if="liveAnswers.length">{{ liveAnswers.length }}</em>
              </div>
              <div class="watch-look">
                <template v-if="liveDigest?.active">
                  {{ liveDigest.scene }}进行中 · 已 {{ liveDigest.durationMin }} 分钟（{{ liveDigest.lineCount }} 句）
                </template>
                <template v-else-if="live?.on">开启中（{{ live.by === "auto" ? `${live.scene}自动触发` : "手动开启" }}）</template>
                <template v-else-if="live?.muted">已在本场暂停</template>
                <template v-else>待命 · 课会提问自动推手机与此处</template>
              </div>
            </div>
            <div style="display:flex;gap:6px;align-items:center">
              <button
                v-if="liveDigest?.active"
                type="button"
                class="tw-link-btn"
                @click="refreshLiveDigest"
              >刷新要点</button>
              <button
                v-if="live?.enabled"
                type="button"
                :class="live.on ? 'act-btn' : 'primary tw-mini-cta'"
                @click="emit('set-live', !live.on)"
              >{{ live.on ? "关掉" : "打开" }}</button>
            </div>
          </div>
          <div v-if="liveDigest?.active && !liveDigest.privacyBlocked" class="live-answers-box">
            <div v-if="liveDigest.points.length" class="pending-box">
              <div class="pending-tag">本场滚动要点（进行中）</div>
              <ul class="prep-list" style="margin-top:4px">
                <li v-for="(pt, idx) in liveDigest.points" :key="idx">
                  <b>{{ pt.hm }}</b> {{ pt.text }}
                </li>
              </ul>
            </div>
            <div v-if="liveDigest.heardQuestions.length" class="pending-box">
              <div class="pending-tag">现场听到的提问 / 思考题</div>
              <ul class="prep-list" style="margin-top:4px">
                <li v-for="(q, idx) in liveDigest.heardQuestions" :key="idx" class="st-warn">
                  <b>{{ q.hm }}</b> {{ q.text }}
                </li>
              </ul>
            </div>
            <div v-if="liveDigest.suggestedAsks.length" class="pending-box">
              <div class="pending-tag">此刻可向主讲人追问</div>
              <ul class="prep-list" style="margin-top:4px">
                <li v-for="(ask, idx) in liveDigest.suggestedAsks" :key="idx" class="st-ok">
                  {{ ask }}
                </li>
              </ul>
            </div>
          </div>
          <div v-if="liveAnswers.length" class="live-answers-box">
            <div v-for="a in liveAnswers.slice(0, 5)" :key="a.id" class="pending-box">
              <div class="pending-tag">{{ a.from }} · {{ clockText(a.at) }}</div>
              <div class="pending-title">{{ a.q }}</div>
              <p class="watch-look">{{ a.answer }}</p>
              <button type="button" class="tw-link-btn" @click="emit('prepared-dismiss', a.id)">收起</button>
            </div>
          </div>
        </section>

        <!-- 3. 后台任务推进（Quests） -->
        <section v-if="quests" class="rail-card">
          <button type="button" class="rail-head" @click="openQuestSec = !openQuestSec">
            <span class="rail-title">
              后台任务推进
              <em>{{ activeQuestJobs.length }}</em>
            </span>
            <span class="rail-chevron">{{ openQuestSec ? "−" : "+" }}</span>
          </button>
          <div v-if="openQuestSec" class="rail-body">
            <div class="budget-bar">
              <label>
                <span>日预算 ¥</span>
                <input type="number" min="0" step="0.01" :value="quests.limit" @change="onBudgetChange" />
              </label>
              <span class="tw-muted">已用 ¥{{ quests.used.toFixed(3) }}</span>
            </div>
            <p v-if="quests.approvalRequired" class="tw-warn-note">今日已切为逐项确认，可在工作台放行。</p>

            <div v-if="!activeQuestJobs.length && !closedQuestJobs.length" class="tw-muted">暂无进行中的长任务</div>

            <div v-for="j in activeQuestJobs" :key="j.id" class="quest-item">
              <div class="watch-top">
                <span class="watch-name">{{ j.title }}</span>
                <span class="chip accent">{{ j.hold ? (j.hold.kind === "budget" ? "待确认预算" : "额度用完") : QUEST_STAGES[j.stage] || j.stage }}</span>
              </div>
              <p v-if="j.hold?.message || j.reason" class="watch-look">{{ j.hold?.message || j.reason }}</p>
              <progress v-if="j.asks.length" class="quest-prog" :value="j.asks.filter((a) => a.proof).length" :max="j.asks.length" />
              <div class="quest-acts">
                <button type="button" class="act-btn" @click="emit('open-task-desk', j.id)">进入工作台</button>
                <button type="button" class="act-btn" @click="emit('send', { type: 'open_event_todo_folder', payload: { id: j.id.replace(/^eventTodo:/, '') } })">文件夹</button>
                <button v-if="['paused', 'review'].includes(j.stage)" type="button" class="act-btn" @click="emit('send', { type: 'quest_action', payload: { action: 'retry', id: j.id } })">重试</button>
              </div>
              <div v-for="a in j.asks" :key="a.id" class="quest-ask">
                <div class="ask-spec">{{ a.spec }} <span v-if="a.proof" class="ok-txt">· 已验收</span></div>
                <div v-if="!a.proof && j.stage === 'waiting'" class="ask-inputs">
                  <template v-if="a.kind === 'text'">
                    <input v-model="questText[a.id]" placeholder="补充内容" />
                    <button type="button" class="act-btn" :disabled="!questText[a.id]?.trim()" @click="emit('send', { type: 'quest_action', payload: { action: 'text', ask: a.id, text: questText[a.id] } })">核验</button>
                  </template>
                  <label class="file-pick">传材料<input type="file" accept=".md,.txt,.csv,.docx,.xlsx,.pptx,.pdf,.png,.jpg,.jpeg,.webp" @change="emit('give-quest-file', a.id, $event)" /></label>
                  <button
                    type="button"
                    class="act-btn"
                    @click="emit('send', { type: 'start_scan_batch', payload: { questId: j.id, askId: a.id, title: j.title, spec: a.spec, windowSec: 90 } }); emit('open-task-desk', j.id)"
                  >手机连拍</button>
                </div>
              </div>
            </div>

            <details v-if="closedQuestJobs.length" class="tw-details">
              <summary>已完结任务（{{ closedQuestJobs.length }}）</summary>
              <div v-for="j in closedQuestJobs" :key="j.id" class="watch-item ended">
                <div class="watch-top">
                  <span class="watch-name">{{ j.title }}</span>
                  <button type="button" class="tw-link-btn" @click="emit('open-task-desk', j.id)">查看</button>
                </div>
              </div>
            </details>
          </div>
        </section>

        <!-- 4. 待你拍板汇总（把原来占满上半屏的 5 个卡片折叠收进这里） -->
        <section v-if="pendingActionCount" class="rail-card highlight">
          <button type="button" class="rail-head" @click="openPendingSec = !openPendingSec">
            <span class="rail-title">
              待你拍板与查好
              <em class="warn-em">{{ pendingActionCount }}</em>
            </span>
            <span class="rail-chevron">{{ openPendingSec ? "−" : "+" }}</span>
          </button>
          <div v-if="openPendingSec" class="rail-body">
            <!-- 桌宠正等 -->
            <div v-if="waitingShown" class="pending-box">
              <div class="pending-tag">桌宠正等你应一声</div>
              <div class="pending-title">{{ waitingShown.what }}</div>
              <p v-if="waitingShown.detail" class="watch-look">{{ waitingShown.detail }}</p>
              <input v-model="guideDraft.waiting" class="guide-in" placeholder="交代做法（可留空）" />
              <div class="pending-btns">
                <button type="button" class="primary tw-mini-cta" @click="handleWaiting(true)">好，去吧</button>
                <button
                  v-if="waitingShown.kind === 'workOffer'"
                  type="button"
                  class="act-btn"
                  title="记成提得对但已自己做完，不消耗额度也不记婉拒"
                  @click="handleWaiting(true, true)"
                >我已做完</button>
                <button type="button" class="act-btn" @click="handleWaiting(false)">先不用</button>
              </div>
            </div>

            <!-- 想帮你做 -->
            <div v-for="e in eventOffers" :key="e.id" class="pending-box">
              <div class="pending-tag">想帮你做 · {{ e.from }}</div>
              <div class="pending-title">{{ e.ask }}</div>
              <p class="watch-look">{{ e.task }}</p>
              <input v-model="guideDraft[e.id]" class="guide-in" placeholder="交代做法（可留空）" />
              <div class="pending-btns">
                <button type="button" class="primary tw-mini-cta" @click="handleEventOffer(e.id, true)">去办</button>
                <button
                  type="button"
                  class="act-btn"
                  title="记成提得对但已自己做完，不消耗额度也不记婉拒"
                  @click="handleEventOffer(e.id, true, true)"
                >我已做完</button>
                <button type="button" class="act-btn" @click="handleEventOffer(e.id, false)">不用</button>
              </div>
            </div>

            <!-- 拟好的回复 -->
            <div v-for="r in replies" :key="r.id" class="pending-box">
              <div class="pending-tag">待回消息 · {{ r.who }}</div>
              <div class="pending-title">「{{ r.msg }}」</div>
              <div class="draft-row">
                <button v-for="d in r.drafts" :key="d" type="button" class="act-btn" @click="emit('reply-copy', r, d)">
                  {{ replyCopied === `${r.id}|${d}` ? "✓ 已复制" : d }}
                </button>
                <button type="button" class="tw-link-btn" @click="emit('reply-dismiss', r.id)">不用回</button>
              </div>
            </div>

            <!-- 替你查好的（课会实时答题已独立收纳至上方「课会实时答题」卡） -->
            <div v-for="a in otherPrepared" :key="a.id" class="pending-box">
              <div class="pending-tag">替你查好的 · {{ a.from }}</div>
              <div class="pending-title">{{ a.q }}</div>
              <p class="watch-look">{{ a.answer }}</p>
              <button type="button" class="tw-link-btn" @click="emit('prepared-dismiss', a.id)">收起</button>
            </div>

            <!-- 会后/聊天待确认入待办 -->
            <div v-for="o in offers" :key="o.id" class="pending-box">
              <div class="pending-tag">{{ o.immediate ? "眼下顺手办" : "待确认入待办" }} · {{ o.source || "会议" }}</div>
              <div v-for="(it, i) in o.items" :key="i" class="offer-mini">
                <input
                  type="checkbox"
                  :checked="offerPick[`${o.id}:${i}`] ?? Boolean(it.mine)"
                  @change="ensureOfferDefaults(o); offerPick[`${o.id}:${i}`] = ($event.target as HTMLInputElement).checked"
                />
                <input
                  class="offer-mini-in"
                  :value="offerTitle[`${o.id}:${i}`] ?? it.title"
                  @input="ensureOfferDefaults(o); offerTitle[`${o.id}:${i}`] = ($event.target as HTMLInputElement).value"
                />
              </div>
              <div class="pending-btns">
                <button type="button" class="primary tw-mini-cta" @click="submitOffer(o, false)">记进待办</button>
                <button type="button" class="act-btn" @click="submitOffer(o, true)">都不用</button>
              </div>
            </div>

            <button type="button" class="tw-link-btn full" @click="emit('navigate', 'inbox')">去「待你处理」完整查看 →</button>
          </div>
        </section>

        <!-- 4.5 周期与轮转待办（轮转未轮到自动顺延 + 每周例行汇报自动续期） -->
        <section class="rail-card">
          <button type="button" class="rail-head" @click="openCyclesSec = !openCyclesSec">
            <span class="rail-title">
              周期与轮转待办
              <em>{{ turnTodos.length + recurringRules.filter((r) => r.active).length }}</em>
            </span>
            <span class="rail-chevron">{{ openCyclesSec ? "−" : "+" }}</span>
          </button>
          <div v-if="openCyclesSec" class="rail-body">
            <div class="adv-sub">
              轮转汇报未轮到自动顺延至课表下节；每周固定汇报/周报办完后自动续出下周（自动避开法定放假）。
            </div>
            <div class="cyc-toolbar">
              <button type="button" class="act-btn" :disabled="cyclesScanning" @click="scanCyclesNow">
                {{ cyclesScanning ? "整理中…" : "一键整理扫描" }}
              </button>
              <button type="button" class="act-btn" @click="showAddCycle = !showAddCycle">
                {{ showAddCycle ? "收起" : "+ 新增周期汇报" }}
              </button>
            </div>
            <div v-if="cyclesHint" class="cyc-hint">{{ cyclesHint }}</div>

            <div v-if="showAddCycle" class="cyc-form">
              <input v-model="newCycleTitle" class="tw-input" placeholder="如：每周组会汇报进度 / 每周五提交周报" />
              <div class="cyc-form-row">
                <select v-model.number="newCycleWeekday" class="tw-select">
                  <option :value="1">周一</option>
                  <option :value="2">周二</option>
                  <option :value="3">周三</option>
                  <option :value="4">周四</option>
                  <option :value="5">周五</option>
                  <option :value="6">周六</option>
                  <option :value="7">周日</option>
                </select>
                <input v-model="newCycleTime" type="time" class="tw-input cyc-time" />
                <label class="cyc-chk">
                  <input v-model="newCycleBiweekly" type="checkbox" />
                  双周
                </label>
                <button type="button" class="primary tw-mini-cta" @click="submitNewCycle">保存</button>
              </div>
            </div>

            <div v-if="turnTodos.length" class="cyc-group">
              <div class="cyc-group-hd">轮转排号待办（未轮到自动顺延）</div>
              <div v-for="t in turnTodos" :key="t.todoId" class="watch-item">
                <div class="watch-top">
                  <span class="watch-name">
                    <span v-if="t.slot" class="cyc-badge">{{ t.slot.label }}</span>
                    {{ t.what }}
                  </span>
                  <button type="button" class="tw-link-btn" @click="rolloverTurnTodo(t.todoId)">顺延下节</button>
                </div>
                <div class="watch-look">
                  当前：{{ t.dueAt ? appMdHm(Date.parse(t.dueAt)) : "未定时" }} · 下轮：{{ appMdHm(Date.parse(t.suggestedNextDueAt)) }}（{{ t.suggestedVia }}）
                  <span v-if="t.rolloverCount"> · 已顺延 {{ t.rolloverCount }} 次</span>
                </div>
              </div>
            </div>

            <div v-if="recurringRules.length" class="cyc-group">
              <div class="cyc-group-hd">每周例行汇报与周期任务</div>
              <div v-for="r in recurringRules" :key="r.id" class="watch-item" :class="{ ended: !r.active }">
                <div class="watch-top">
                  <span class="watch-name">
                    <span class="cyc-badge" :class="{ muted: !r.active }">{{ r.cadenceText }}</span>
                    {{ r.title }}
                  </span>
                  <span class="cyc-acts">
                    <button type="button" class="tw-link-btn" @click="toggleCycleRule(r)">{{ r.active ? "暂停" : (r.autoDetected ? "确认启用" : "恢复") }}</button>
                    <button type="button" class="tw-link-btn" @click="deleteCycleRule(r)">删</button>
                  </span>
                </div>
                <div class="watch-look">
                  下期：{{ r.nextDueLabel }} · {{ r.hasOpenTodo ? "本期已在待办" : (r.active ? "待自动续入" : (r.autoDetected ? "待你确认启用" : "已暂停")) }} · {{ r.source }}
                </div>
              </div>
            </div>

            <div v-if="!turnTodos.length && !recurringRules.length" class="cyc-empty">
              暂未发现轮转或每周固定汇报，点上方「一键整理扫描」或手动新增。
            </div>
          </div>
        </section>

        <!-- 4.6 受控代办执行与批复闸（自动筹备 + 不可逆动作前硬暂停等主人放行） -->
        <section class="rail-card">
          <button type="button" class="rail-head" @click="openExecSec = !openExecSec">
            <span class="rail-title">
              受控代办执行
              <em>{{ execRuns.filter((r) => r.status === "awaiting_approval").length }}</em>
            </span>
            <span class="rail-chevron">{{ openExecSec ? "−" : "+" }}</span>
          </button>
          <div v-if="openExecSec" class="rail-body">
            <div class="adv-sub">
              自动检索本机附件并拟定预案草稿；凡涉及打开外链、发送或提交，强制暂停等你批复。
              <span v-if="execCdpHint"> · {{ execCdpReady ? "🟢 " : "⚪ " }}{{ execCdpHint }}</span>
            </div>
            <div v-if="!execCdpReady" class="cyc-toolbar" style="margin-bottom: 8px;">
              <button type="button" class="act-btn" :disabled="execCdpLaunching" @click="launchManagedCdpBrowser">
                {{ execCdpLaunching ? "正在拉起专用 Edge…" : "启动专用浏览器" }}
              </button>
            </div>
            <div class="cyc-form">
              <input v-model="execGoal" class="tw-input" placeholder="如：整理本周作业附件并准备提交到系统" />
              <div class="cyc-form-row">
                <input v-model="execUrl" class="tw-input" style="flex:1" placeholder="可选：目标网页链接 https://…" />
                <button type="button" class="primary tw-mini-cta" :disabled="execBusy" @click="startExecRun()">
                  {{ execBusy ? "筹备中…" : "生成预案" }}
                </button>
              </div>
            </div>

            <div v-if="execRuns.length" class="cyc-group">
              <div v-for="run in execRuns.slice(0, 5)" :key="run.id" class="watch-item" :class="{ ended: run.status === 'rejected' || run.status === 'completed' }">
                <div class="watch-top">
                  <span class="watch-name">
                    <span class="cyc-badge" :class="{ muted: run.status !== 'awaiting_approval' }">
                      {{ run.status === "awaiting_approval" ? "待你批复" : run.status === "completed" ? "已放行" : run.status === "rejected" ? "已驳回" : run.status }}
                    </span>
                    {{ run.goal }}
                  </span>
                </div>
                <div v-for="s in run.steps" :key="s.id" class="watch-look">
                  {{ s.status === "done" ? "✓" : s.status === "awaiting_approval" ? "⏸" : s.status === "rejected" ? "×" : "·" }}
                  {{ s.title }}
                  <span v-if="s.result"> — {{ s.result }}</span>
                  <span v-else-if="s.preview"> — {{ s.preview }}</span>
                </div>
                <div v-if="run.detectedFields?.length" class="watch-look">
                  检出控件：{{ run.detectedFields.slice(0, 5).map((f) => f.label).join(" · ") }}
                </div>
                <div v-if="run.filledFields?.length" class="watch-look">
                  已预填（未提交）：{{ run.filledFields.slice(0, 4).map((f) => `${f.label}=${f.preview}`).join(" · ") }}
                </div>
                <div v-if="run.mailtoUrl" class="watch-look">
                  邮件草稿已就绪（确认后打开本机邮件客户端，已留存副本）
                </div>
                <div v-if="run.cdpHint && !run.filledFields?.length" class="watch-look">
                  {{ run.cdpHint }}
                </div>
                <img
                  v-if="run.previewImageUrl"
                  :src="`http://127.0.0.1:${BRAIN_PORT}${run.previewImageUrl}`"
                  alt="目标网页批复前预览"
                  class="exec-shot"
                />
                <div v-if="run.receiptSnippet || run.todoAutoClosed" class="watch-look">
                  {{ run.todoAutoClosed ? "已确认提交并完成待办" : "提交回执" }}{{ run.receiptSnippet ? `：${run.receiptSnippet.slice(0, 80)}` : "" }}
                </div>
                <img
                  v-if="run.receiptImageUrl"
                  :src="`http://127.0.0.1:${BRAIN_PORT}${run.receiptImageUrl}`"
                  alt="提交回执实景截图"
                  class="exec-shot"
                />
                <div v-if="run.status === 'awaiting_approval'" class="cyc-toolbar">
                  <button type="button" class="primary tw-mini-cta" @click="approveExecRun(run.id)">批复放行</button>
                  <button type="button" class="act-btn" @click="rejectExecRun(run.id)">驳回中止</button>
                </div>
              </div>
            </div>

            <div class="cyc-toolbar" style="margin-top: 10px;">
              <button type="button" class="act-btn" :disabled="briefingBusy" @click="pushBriefingNow">
                {{ briefingBusy ? "生成中…" : "播报今日简报" }}
              </button>
              <button type="button" class="act-btn" @click="downloadCalendarIcs">
                导出系统日历 (.ics)
              </button>
            </div>
            <div v-if="briefingText" class="cyc-hint">{{ briefingText }}</div>
          </div>
        </section>

        <!-- 5. 规律与公开留意（默认收起，保持界面安静） -->
        <section v-if="routines.length || notices?.sources.length || notices?.topics.length" class="rail-card">
          <button type="button" class="rail-head" @click="openRadarSec = !openRadarSec">
            <span class="rail-title">
              规律与公开留意
              <em>{{ activeRoutines.length + activeNoticesCount }}</em>
            </span>
            <span class="rail-chevron">{{ openRadarSec ? "−" : "+" }}</span>
          </button>
          <div v-if="openRadarSec" class="rail-body">
            <div v-for="r in routines" :key="r.id" class="watch-item" :class="{ ended: r.stopped }">
              <div class="watch-top">
                <span class="watch-name">{{ r.days }} {{ r.time }} {{ r.what }}</span>
                <button v-if="!r.stopped && r.need" type="button" class="tw-link-btn" @click="emit('routine-stop', r.id)">停提醒</button>
              </div>
              <div class="watch-look">{{ r.need ? `提醒${r.need}` : "只记不提醒" }} · {{ r.source }}</div>
            </div>
            <div v-for="t in notices?.topics" :key="t.topic" class="watch-item" :class="{ ended: t.stopped }">
              <div class="watch-top">
                <span class="watch-name">{{ t.topic }}</span>
                <button v-if="!t.stopped" type="button" class="tw-link-btn" @click="emit('topic-stop', t.topic)">不看了</button>
              </div>
              <div class="watch-look">{{ t.why }}</div>
            </div>
            <div v-for="s in notices?.sources" :key="s.url" class="watch-item" :class="{ ended: s.stopped }">
              <div class="watch-top">
                <a :href="s.url" target="_blank" rel="noopener" class="watch-name">{{ s.name }} ↗</a>
                <button v-if="!s.stopped" type="button" class="tw-link-btn" @click="emit('notice-stop', s.url)">不看了</button>
              </div>
            </div>
          </div>
        </section>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.tw-root {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.tw-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.tw-title-group {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.tw-title {
  margin: 0;
  font-size: 1.18rem;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}
.tw-pills {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.tw-stat-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 0.74rem;
  font-variant-numeric: tabular-nums;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
}
.tw-stat-pill.accent {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent);
}
.tw-stat-pill.ok {
  color: var(--status-ok);
  border-color: color-mix(in srgb, var(--status-ok) 30%, transparent);
}
.tw-stat-pill.warn {
  color: var(--status-warn);
  border-color: color-mix(in srgb, var(--status-warn) 32%, transparent);
}
.tw-stat-pill.clickable {
  cursor: pointer;
}
.tw-stat-pill.clickable:hover {
  background: var(--bg-hover);
}

.live-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--status-ok);
  box-shadow: 0 0 8px var(--status-ok);
}
.live-dot.off {
  background: var(--text-muted);
  box-shadow: none;
  opacity: 0.5;
}

.tw-ghost-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 0.78rem;
  cursor: pointer;
  transition: all 0.16s ease;
}
.tw-ghost-btn:hover,
.tw-ghost-btn.on {
  border-color: var(--accent-border);
  color: var(--text-primary);
  background: var(--bg-elevated);
}

.tw-settings-drawer {
  padding: 14px 16px;
  border-radius: 14px;
  background: var(--glass-surface);
  border: 1px solid var(--border-subtle);
  backdrop-filter: blur(12px);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.tw-settings-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text-primary);
}
.tw-settings-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.tw-switch {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 11px;
  border-radius: 10px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  cursor: pointer;
}
.tw-switch input {
  margin-top: 3px;
}
.tw-switch span {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tw-switch b {
  font-size: 0.8rem;
  font-weight: 500;
  color: var(--text-primary);
}
.tw-switch small {
  font-size: 0.72rem;
  color: var(--text-muted);
  line-height: 1.4;
}

.tw-composer {
  border-radius: 15px;
  background: var(--glass-surface);
  border: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-card);
  backdrop-filter: blur(12px);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.tw-composer-main {
  display: flex;
  align-items: center;
  gap: 8px;
}
.tw-plus {
  width: 26px;
  height: 26px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
  flex: none;
}
.tw-composer-input {
  flex: 1;
  min-width: 0;
  border: none !important;
  box-shadow: none !important;
  background: transparent;
  color: var(--text-primary);
  font-size: 0.9rem;
  padding: 6px 4px;
}
.tw-composer-input::placeholder {
  color: var(--text-muted);
}
.tw-icon-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 10px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 0.76rem;
  cursor: pointer;
  white-space: nowrap;
}
.tw-icon-pill.on {
  border-color: var(--accent-border);
  color: var(--accent);
  background: var(--accent-soft);
}
.tw-add-btn {
  padding: 6px 16px;
  border-radius: 9px;
  font-size: 0.82rem;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
.tw-add-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.tw-composer-extra {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 8px 6px 2px 34px;
  border-top: 1px solid var(--border-subtle);
}

.tw-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.85fr) minmax(270px, 1fr);
  gap: 18px;
  align-items: start;
}

.tw-main-col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.tw-list-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.tw-seg {
  display: inline-flex;
  padding: 3px;
  border-radius: 11px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  gap: 2px;
}
.tw-seg button {
  padding: 5px 12px;
  border-radius: 8px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 0.78rem;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.tw-seg button em {
  font-style: normal;
  font-size: 0.7rem;
  opacity: 0.7;
  font-variant-numeric: tabular-nums;
}
.tw-seg button.on {
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.14);
}
.tw-search-wrap {
  flex: 0 1 200px;
}
.tw-search {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 11px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 0.78rem;
}

.tw-cards {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.tw-empty {
  padding: 36px 20px;
  text-align: center;
  border-radius: 14px;
  border: 1px dashed var(--border-strong);
  background: var(--bg-surface);
}
.tw-empty-title {
  font-size: 0.92rem;
  font-weight: 500;
  color: var(--text-primary);
  margin-bottom: 6px;
}

.todo-card {
  border-radius: 14px;
  background: var(--glass-surface);
  border: 1px solid var(--border-subtle);
  padding: 12px 14px;
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}
.todo-card:hover {
  border-color: var(--border-strong);
}
.todo-card.due-overdue {
  border-left: 3px solid var(--status-err);
}
.todo-card.due-soon {
  border-left: 3px solid var(--status-warn);
}
.todo-card.closed {
  opacity: 0.76;
}

.todo-row {
  display: flex;
  align-items: flex-start;
  gap: 11px;
}
.todo-check {
  flex: none;
  margin-top: 2px;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.check-ring {
  width: 17px;
  height: 17px;
  border-radius: 50%;
  border: 1.8px solid var(--border-strong);
  transition: all 0.16s ease;
}
.todo-check:hover .check-ring {
  border-color: var(--status-ok);
  background: color-mix(in srgb, var(--status-ok) 18%, transparent);
  transform: scale(1.06);
}

.closed-mark {
  flex: none;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 0.72rem;
  font-weight: 700;
  background: var(--bg-elevated);
  color: var(--text-muted);
}
.closed-mark.done {
  color: var(--status-ok);
  background: color-mix(in srgb, var(--status-ok) 14%, transparent);
}
.closed-mark.invalid {
  color: var(--status-err);
  background: color-mix(in srgb, var(--status-err) 14%, transparent);
}

.todo-body {
  flex: 1;
  min-width: 0;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.todo-headline {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.todo-text {
  font-size: 0.9rem;
  font-weight: 500;
  line-height: 1.45;
  color: var(--text-primary);
  word-break: break-word;
}
.todo-sub {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 0.74rem;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
.time-badge {
  font-weight: 500;
  color: var(--text-secondary);
}
.time-badge.overdue {
  color: var(--status-err);
}
.time-badge.soon {
  color: var(--status-warn);
}
.meta-dot {
  opacity: 0.45;
}
.accent-txt {
  color: var(--accent);
}
.todo-note {
  font-size: 0.75rem;
  color: var(--text-secondary);
  padding: 5px 9px;
  border-radius: 8px;
  background: var(--bg-elevated);
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 0.68rem;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
}
.chip.ok {
  color: var(--status-ok);
  border-color: color-mix(in srgb, var(--status-ok) 32%, transparent);
}
.chip.accent {
  color: var(--accent);
  border-color: var(--accent-border);
  background: var(--accent-soft);
}
.chip.warn {
  color: var(--status-warn);
  border-color: color-mix(in srgb, var(--status-warn) 34%, transparent);
}
.chip.err {
  color: var(--status-err);
  border-color: color-mix(in srgb, var(--status-err) 34%, transparent);
}

.todo-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: none;
}
.act-btn {
  padding: 4px 9px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 0.73rem;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.14s ease;
}
.act-btn:hover,
.act-btn.on {
  border-color: var(--accent-border);
  color: var(--text-primary);
  background: var(--bg-hover);
}
.act-btn.icon-only {
  padding: 4px 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.more-wrap {
  position: relative;
}
.more-menu {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: 20;
  min-width: 124px;
  padding: 5px;
  border-radius: 10px;
  background: var(--bg-surface);
  border: 1px solid var(--border-strong);
  box-shadow: var(--shadow-pop);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.more-menu button {
  text-align: left;
  padding: 6px 9px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--text-primary);
  font-size: 0.76rem;
  cursor: pointer;
}
.more-menu button:hover {
  background: var(--bg-hover);
}
.more-menu .danger-item {
  color: var(--status-err);
}

.todo-drawer {
  margin-top: 11px;
  padding-top: 11px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.drawer-edit-grid {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.tw-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 0.72rem;
  color: var(--text-muted);
}
.tw-field.wide {
  flex: 1 1 220px;
}
.tw-field.narrow {
  width: 110px;
}
.tw-field input {
  padding: 6px 9px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-input);
  color: var(--text-primary);
  font-size: 0.8rem;
}

.drawer-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 0.75rem;
  color: var(--text-secondary);
  padding: 6px 9px;
  border-radius: 8px;
  background: var(--bg-elevated);
}
.drawer-deliver {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 10px;
  background: var(--bg-elevated);
  font-size: 0.76rem;
}
.deliver-line {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.tw-side-col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.rail-card {
  border-radius: 14px;
  background: var(--glass-surface);
  border: 1px solid var(--border-subtle);
  backdrop-filter: blur(12px);
  overflow: hidden;
}
.rail-card.compact {
  padding: 12px 14px;
}
.rail-card.highlight {
  border-color: color-mix(in srgb, var(--status-warn) 34%, var(--border-subtle));
}
.rail-head {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 11px 14px;
  border: none;
  background: transparent;
  cursor: pointer;
  color: var(--text-primary);
}
.rail-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 0.84rem;
  font-weight: 600;
}
.rail-title em {
  font-style: normal;
  font-size: 0.72rem;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
.rail-title em.warn-em {
  background: color-mix(in srgb, var(--status-warn) 18%, transparent);
  color: var(--status-warn);
}
.rail-chevron {
  font-size: 0.9rem;
  color: var(--text-muted);
}
.rail-body {
  padding: 0 14px 13px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.watch-item,
.quest-item,
.pending-box {
  padding: 9px 10px;
  border-radius: 10px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.watch-item.ended {
  opacity: 0.6;
}
.watch-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.watch-name {
  flex: 1;
  min-width: 0;
  font-size: 0.82rem;
  font-weight: 500;
  color: var(--text-primary);
  line-height: 1.45;
  word-break: break-word;
}
.watch-look {
  margin: 0;
  font-size: 0.73rem;
  color: var(--text-muted);
  line-height: 1.45;
}
.watch-news {
  font-size: 0.74rem;
  color: var(--text-secondary);
  padding-top: 4px;
  border-top: 1px dashed var(--border-subtle);
}

.live-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.budget-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 0.74rem;
  color: var(--text-secondary);
}
.budget-bar label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.budget-bar input {
  width: 64px;
  padding: 3px 6px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-input);
  color: var(--text-primary);
  font-size: 0.75rem;
}
.tw-warn-note {
  margin: 0;
  font-size: 0.73rem;
  color: var(--status-warn);
}
.quest-prog {
  width: 100%;
  height: 5px;
  accent-color: var(--accent);
}
.quest-acts,
.pending-btns,
.draft-row,
.ask-inputs {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 3px;
}
.quest-ask {
  padding-top: 5px;
  border-top: 1px dashed var(--border-subtle);
  font-size: 0.73rem;
}
.ask-spec {
  color: var(--text-secondary);
}
.ok-txt {
  color: var(--status-ok);
}
.ask-inputs input {
  flex: 1;
  min-width: 90px;
  padding: 4px 7px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-input);
  color: var(--text-primary);
  font-size: 0.74rem;
}
.file-pick {
  padding: 4px 8px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 0.72rem;
  cursor: pointer;
}
.file-pick input {
  display: none;
}

.pending-tag {
  font-size: 0.68rem;
  color: var(--status-warn);
  font-weight: 600;
}
.pending-title {
  font-size: 0.82rem;
  color: var(--text-primary);
  line-height: 1.45;
}
.guide-in,
.offer-mini-in {
  width: 100%;
  box-sizing: border-box;
  padding: 5px 8px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-input);
  color: var(--text-primary);
  font-size: 0.75rem;
}
.offer-mini {
  display: flex;
  align-items: center;
  gap: 6px;
}
.tw-mini-cta {
  padding: 4px 11px;
  border-radius: 8px;
  font-size: 0.74rem;
  font-weight: 600;
  cursor: pointer;
}

.tw-link-btn {
  background: none;
  border: none;
  color: var(--accent);
  font-size: 0.74rem;
  cursor: pointer;
  padding: 2px 4px;
  white-space: nowrap;
  flex-shrink: 0;
}
.tw-link-btn:hover {
  text-decoration: underline;
}
.tw-link-btn.full {
  text-align: center;
  padding-top: 4px;
}

.tw-muted {
  margin: 0;
  font-size: 0.74rem;
  color: var(--text-muted);
  line-height: 1.5;
}
.tw-details {
  font-size: 0.75rem;
  color: var(--text-secondary);
}
.tw-details summary {
  cursor: pointer;
  color: var(--text-muted);
}
.issue-row,
.mail-row {
  margin-top: 6px;
  padding: 6px 8px;
  border-radius: 8px;
  background: var(--bg-surface);
  font-size: 0.74rem;
}
.mail-head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.mail-row p {
  margin: 4px 0;
  color: var(--text-secondary);
}
.mail-acts {
  display: flex;
  align-items: center;
  gap: 10px;
}

.adv-sub {
  font-size: 0.72rem;
  color: var(--text-muted);
  line-height: 1.45;
  margin-bottom: 8px;
}
.adv-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.adv-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.75rem;
  color: var(--text-primary);
  cursor: pointer;
}
.adv-switch.muted {
  font-size: 0.72rem;
  color: var(--text-secondary);
  margin-top: 6px;
}
.adv-controls {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.adv-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 0.7rem;
  color: var(--text-muted);
}
.adv-field select {
  padding: 5px 8px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 0.74rem;
}
.adv-tip {
  margin: 6px 0 0;
  font-size: 0.72rem;
  color: var(--accent);
}
.adv-packs,
.adv-list,
.adv-cands {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.adv-sec-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 0.71rem;
  font-weight: 600;
  color: var(--text-secondary);
}
.adv-pack-pill {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 8px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  font-size: 0.72rem;
}
.adv-pack-name {
  color: var(--text-primary);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.adv-pack-meta {
  color: var(--text-muted);
  white-space: nowrap;
  flex-shrink: 0;
}
.adv-acts {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 6px;
}
.adv-brief-pre {
  margin: 8px 0 0;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--bg-elevated, var(--bg-surface));
  border: 1px solid var(--border-subtle);
  font-family: inherit;
  font-size: 0.72rem;
  line-height: 1.5;
  color: var(--text-secondary);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 240px;
  overflow-y: auto;
}
.adv-cand-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 8px;
  background: var(--bg-surface);
  font-size: 0.73rem;
}
.adv-cand-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary);
}
.adv-cand-score {
  color: var(--accent);
  font-size: 0.7rem;
  font-weight: 600;
}
.live-answers-box {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.prep-card {
  padding: 10px 12px;
  border-radius: 11px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.prep-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.prep-title {
  font-size: 0.83rem;
  font-weight: 620;
  color: var(--text-primary);
}
.prep-sub {
  font-size: 0.74rem;
  color: var(--accent);
}
.prep-list {
  margin: 0;
  padding-left: 16px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 0.75rem;
  color: var(--text-secondary);
}
.prep-list li.st-warn { color: var(--status-warn); }
.prep-list li.st-ok { color: var(--status-ok); }
.mx-cost-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 0.75rem;
  color: var(--text-secondary);
  padding: 8px 10px;
  border-radius: 9px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}
.mx-budget-in {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.mx-budget-in input {
  width: 48px;
  padding: 2px 5px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 0.74rem;
}
.mx-tier {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
}
.mx-tier-head {
  font-size: 0.72rem;
  font-weight: 650;
  letter-spacing: 0.04em;
}
.mx-tier-head.ok { color: var(--status-ok); }
.mx-tier-head.warn { color: var(--status-warn); }
.mx-tier-head.err { color: var(--status-err); }
.mx-row {
  padding: 7px 9px;
  border-radius: 9px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}
.mx-row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.mx-name {
  font-size: 0.77rem;
  font-weight: 600;
  color: var(--text-primary);
}
.mx-detail {
  margin-top: 2px;
  font-size: 0.71rem;
  color: var(--text-muted);
  line-height: 1.4;
}
.mx-log {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.mx-log-row {
  display: flex;
  gap: 6px;
  font-size: 0.72rem;
  color: var(--text-secondary);
}
.mx-log-t {
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.mx-log-txt {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cyc-toolbar {
  display: flex;
  gap: 8px;
  margin-top: 8px;
  flex-wrap: wrap;
}
.cyc-hint {
  margin-top: 6px;
  font-size: 0.74rem;
  color: var(--accent);
}
.cyc-form {
  margin-top: 10px;
  padding: 10px;
  border-radius: 10px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.cyc-form-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.cyc-time {
  width: 96px;
}
.cyc-chk {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 0.76rem;
  color: var(--text-secondary);
}
.cyc-group {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.cyc-group-hd {
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.02em;
}
.cyc-badge {
  display: inline-block;
  margin-right: 6px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 0.7rem;
  background: var(--accent-soft);
  color: var(--accent);
  vertical-align: middle;
}
.cyc-badge.muted {
  background: var(--bg-elevated);
  color: var(--text-muted);
}
.cyc-acts {
  display: inline-flex;
  gap: 8px;
  flex-shrink: 0;
}
.cyc-empty {
  margin-top: 8px;
  font-size: 0.76rem;
  color: var(--text-muted);
}
.exec-shot {
  margin-top: 8px;
  width: 100%;
  max-height: 150px;
  object-fit: cover;
  object-position: top;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
}

.tw-slide-enter-active,
.tw-slide-leave-active {
  transition: opacity 0.2s ease, transform 0.22s ease;
}
.tw-slide-enter-from,
.tw-slide-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}

@media (max-width: 920px) {
  .tw-layout {
    grid-template-columns: 1fr;
  }
  .tw-settings-grid {
    grid-template-columns: 1fr;
  }
}
</style>
