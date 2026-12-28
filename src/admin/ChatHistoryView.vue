<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";
import {
  BRAIN_PORT,
  type LiveStateView,
  type MessageArchiveItem,
  type MessageArchiveKind,
  type PersonaCard,
  type PreparedAnswerView,
  type ServerToClient,
} from "../../shared/protocol";
import { appDate, appDayDiff, appDayKey, appHm } from "../utils/time";
import UiIcon from "../components/UiIcon.vue";
import { emotionDisplay, fmtTime } from "./adminFormatters";

const props = defineProps<{
  connected: boolean;
  active: boolean;
  personaCards: PersonaCard[];
  personaActiveId: string;
  activeCardName: string;
  live: LiveStateView | null;
  chatLiveAnswers: PreparedAnswerView[];
  chatLiveBarExpanded: boolean;
}>();
const emit = defineEmits<{
  send: [msg: unknown];
  navigate: [viewId: string];
  toggleLiveBar: [];
  dismissPrepared: [id: string];
}>();
function wsSend(msg: unknown) { emit("send", msg); }

const MESSAGE_ARCHIVE_LIMIT = 300;
const messageArchive = ref<MessageArchiveItem[]>([]);
const chatDraft = ref("");
const chatEnd = ref<HTMLElement | null>(null);
const stickerTrayOpen = ref(false);
const stickerLoading = ref(false);
const stickerPack = ref<Array<{ md5: string; file: string; meaning: string; emotion: string; count: number; url: string }>>([]);
function stickerUrl(file: string): string {
  return `http://127.0.0.1:${BRAIN_PORT}/api/stickers/file/${encodeURIComponent(file)}`;
}
function stickerFileOf(m: MessageArchiveItem): string {
  const f = m.meta?.stickerFile;
  return typeof f === "string" ? f : "";
}
function stickerMeaningOf(m: MessageArchiveItem): string {
  const s = m.meta?.stickerMeaning;
  return typeof s === "string" ? s : "";
}
function isStickerOnlyText(m: MessageArchiveItem): boolean {
  return Boolean(stickerFileOf(m)) && /^（发了个表情包/.test((m.text || "").trim());
}
async function loadStickerPack() {
  if (stickerLoading.value) return;
  stickerLoading.value = true;
  try {
    const r = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/stickers`, { cache: "no-store" });
    if (r.ok) {
      const j = await r.json();
      if (Array.isArray(j?.items)) stickerPack.value = j.items;
    }
  } catch {  } finally {
    stickerLoading.value = false;
  }
}
function toggleStickerTray() {
  stickerTrayOpen.value = !stickerTrayOpen.value;
  if (stickerTrayOpen.value && stickerPack.value.length === 0) void loadStickerPack();
}
function sendChatSticker(s: { file: string; meaning: string }) {
  if (!props.connected) return;
  const text = chatDraft.value.trim();
  if (chatTab.value !== "dialog" && chatTab.value !== "all") chatTab.value = "dialog";
  chatStickToBottom.value = true;
  chatUnreadCount.value = 0;
  wsSend({ type: "user_message", payload: { text, sticker: { file: s.file, meaning: s.meaning } } });
  chatDraft.value = "";
  resetChatComposerHeight();
  stickerTrayOpen.value = false;
  scrollChatToBottom(true);
}
const chatUnreadCount = ref(0);
const chatStickToBottom = ref(true);
const CHAT_BOTTOM_THRESHOLD = 180;

type ChatTab = "dialog" | "proactive" | "thought" | "notice" | "all";
type ChatCategory = "dialog" | "proactive" | "thought" | "notice";
const CHAT_NOTICE_SOURCES = new Set([
  "todo_echo", "todo_auto_closed", "todo_roundup", "resume", "meta_autonomy",
  "watch_notice", "routine_notice", "session", "smart_scene", "smart_habit_proposal",
  "phone_calendar", "brief", "phone_seen", "chat_card_hint",
  "live_answer", "todo_auto_advance", "periodic_report",
]);

const chatTab = ref<ChatTab>("dialog");
const chatPersonaFilter = ref<string>("all");
const chatSearch = ref("");
const chatComposerEl = ref<HTMLTextAreaElement | null>(null);

function normalizeArchivePersonaId(m: MessageArchiveItem): string {
  const pid = (m.personaId || "").trim();
  return pid || "default";
}
function personaLabelForArchive(m: MessageArchiveItem): string {
  const pid = normalizeArchivePersonaId(m);
  if (pid === "default") return "Partita";
  return props.personaCards.find((c) => c.id === pid)?.name || pid;
}
function chatMatchesPersona(m: MessageArchiveItem): boolean {
  const f = chatPersonaFilter.value;
  if (!f || f === "all") return true;
  const target = f === "active" ? (props.personaActiveId || "default") : f;
  return normalizeArchivePersonaId(m) === target;
}
function onChatPersonaFilterChange(next: string) {
  chatPersonaFilter.value = next || "all";
  chatUnreadCount.value = 0;
  if (props.connected) {
    const pid = chatPersonaFilter.value === "all"
      ? undefined
      : (chatPersonaFilter.value === "active" ? (props.personaActiveId || "default") : chatPersonaFilter.value);
    wsSend({ type: "get_message_archive", payload: { limit: MESSAGE_ARCHIVE_LIMIT, ...(pid ? { personaId: pid } : {}) } });
  }
  scrollChatToBottom(false);
}

function chatCategoryOf(m: MessageArchiveItem): ChatCategory {
  if (m.kind === "user" || m.kind === "assistant") return "dialog";
  if (m.kind === "proactive") return "proactive";
  const src = typeof m.meta?.source === "string" ? m.meta.source : "";
  if (CHAT_NOTICE_SOURCES.has(src)) return "notice";
  return "thought";
}
function chatMatchesTab(m: MessageArchiveItem, tab: ChatTab = chatTab.value): boolean {
  return tab === "all" || chatCategoryOf(m) === tab;
}
function chatSourceLabel(m: MessageArchiveItem): string {
  const src = typeof m.meta?.source === "string" ? m.meta.source : "";
  if (src === "watch_notice") return "提醒动态";
  if (src === "routine_notice") return "日程提醒";
  if (src === "smart_scene") return "智能家居";
  if (src === "smart_habit_proposal") return "习惯建议";
  if (src === "session") return "课会记录";
  if (src === "phone_calendar") return "日历提醒";
  if (src === "brief") return "简报";
  if (src === "phone_seen") return "手机动态";
  if (src === "chat_card_hint") return "人物提示";
  if (src === "todo_auto_closed") return "待办结办";
  if (src === "todo_roundup") return "待办汇整";
  if (src === "todo_echo") return "待办回执";
  if (src === "resume") return "回座提醒";
  if (src === "meta_autonomy") return "自主行动";
  if (src === "todo_auto_advance") return "主动推进";
  if (src === "live_answer") return "实时答题";
  if (src === "periodic_report") return "周期手账";
  if (src === "companion_banter") return "闲聊碎念";
  if (src === "persona_greeting") return "打招呼";
  return archiveKindLabel(m.kind);
}
function chatDayLabel(iso: string): string {
  const diff = appDayDiff(iso);
  if (diff === 0) return "今天";
  if (diff === 1) return "昨天";
  return appDate(iso) || "";
}
function chatTimeShort(iso: string): string {
  return appHm(iso) || fmtTime(iso);
}
const chatCounts = computed(() => {
  let dialog = 0, proactive = 0, thought = 0, notice = 0;
  for (const m of messageArchive.value) {
    if (!chatMatchesPersona(m)) continue;
    const c = chatCategoryOf(m);
    if (c === "dialog") dialog += 1;
    else if (c === "proactive") proactive += 1;
    else if (c === "thought") thought += 1;
    else notice += 1;
  }
  return { dialog, proactive, thought, notice, all: dialog + proactive + thought + notice };
});
const chatVisibleRows = computed(() => {
  const q = chatSearch.value.trim().toLowerCase();
  const list = messageArchive.value.filter((m) => {
    if (!chatMatchesPersona(m)) return false;
    if (!chatMatchesTab(m)) return false;
    if (!q) return true;
    const text = (m.text || "").toLowerCase();
    const emo = (m.emotion ? emotionDisplay(m.emotion) : "").toLowerCase();
    const src = chatSourceLabel(m).toLowerCase();
    const pName = personaLabelForArchive(m).toLowerCase();
    return text.includes(q) || emo.includes(q) || src.includes(q) || pName.includes(q);
  });
  let prevDay = "";
  let prevItem: MessageArchiveItem | null = null;
  let prevCat: ChatCategory | null = null;
  return list.map((m) => {
    const category = chatCategoryOf(m);
    const dayKey = appDayKey(m.at);
    const dayDivider = dayKey && dayKey !== prevDay ? chatDayLabel(m.at) : "";
    const prevMs = prevItem ? Date.parse(prevItem.at) : 0;
    const curMs = Date.parse(m.at);
    const closeInTime = Number.isFinite(prevMs) && Number.isFinite(curMs) && Math.abs(curMs - prevMs) < 3 * 60 * 1000;
    const compact = !dayDivider && category !== "notice" && prevCat === category && prevItem?.kind === m.kind && closeInTime;
    prevDay = dayKey || prevDay;
    prevItem = m;
    prevCat = category;
    return { item: m, category, dayDivider, compact };
  });
});
const chatEmptyCopy = computed(() => {
  if (chatSearch.value.trim()) return `没有找到包含「${chatSearch.value.trim()}」的消息。`;
  if (chatTab.value === "dialog") return "还没有对话记录，在下方输入一句和它打个招呼吧。";
  if (chatTab.value === "proactive") return "还没有主动开口记录，它在合适的时候会主动来找你聊。";
  if (chatTab.value === "thought") return "还没有独处念头，安静陪伴一段时间后它会冒出自己的小想法。";
  if (chatTab.value === "notice") return "还没有待办结办、回座或自主行动播报。";
  return "还没有归档消息，聊几句后这里会出现完整时间线。";
});
function switchChatTab(tab: ChatTab) {
  if (chatTab.value === tab) return;
  chatTab.value = tab;
  chatUnreadCount.value = 0;
  scrollChatToBottom(false);
}
function resizeChatComposer() {
  const el = chatComposerEl.value;
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
}
function resetChatComposerHeight() {
  nextTick(() => {
    const el = chatComposerEl.value;
    if (el) el.style.height = "auto";
  });
}
function onChatKeydown(e: KeyboardEvent) {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendChatMessage();
  }
}

function sendChatMessage() {
  const text = chatDraft.value.trim();
  if (!text || !props.connected) return;
  if (chatTab.value !== "dialog" && chatTab.value !== "all") chatTab.value = "dialog";
  chatStickToBottom.value = true;
  chatUnreadCount.value = 0;
  wsSend({ type: "user_message", payload: { text } });
  chatDraft.value = "";
  resetChatComposerHeight();
  scrollChatToBottom(true);
}
function isChatNearBottom(): boolean {
  const doc = document.documentElement;
  const bottomGap = doc.scrollHeight - window.innerHeight - window.scrollY;
  return bottomGap <= CHAT_BOTTOM_THRESHOLD;
}
function onChatScroll() {
  if (!props.active) return;
  const near = isChatNearBottom();
  chatStickToBottom.value = near;
  if (near) chatUnreadCount.value = 0;
}
function scrollChatToBottom(smooth = true) {
  nextTick(() => {
    chatEnd.value?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "end" });
    chatStickToBottom.value = true;
    chatUnreadCount.value = 0;
  });
}

function archiveKindLabel(k: MessageArchiveKind) {
  if (k === "user") return "你";
  if (k === "assistant") return "回复";
  if (k === "proactive") return "主动";
  return "念头";
}
function archiveKindClass(k: MessageArchiveKind) {
  return `kind-${k}`;
}

function onActivated() {
  chatStickToBottom.value = true;
  chatUnreadCount.value = 0;
  const pid = chatPersonaFilter.value === "all"
    ? undefined
    : (chatPersonaFilter.value === "active" ? (props.personaActiveId || "default") : chatPersonaFilter.value);
  wsSend({ type: "get_message_archive", payload: { limit: MESSAGE_ARCHIVE_LIMIT, ...(pid ? { personaId: pid } : {}) } });
  scrollChatToBottom(false);
}

function handleMessage(msg: ServerToClient) {
  if (msg.type === "message_archive") {
    const shouldFollow = props.active && (messageArchive.value.length === 0 || isChatNearBottom() || chatStickToBottom.value);
    messageArchive.value = msg.payload.items;
    if (shouldFollow) scrollChatToBottom(false);
  } else if (msg.type === "message_archive_item") {
    const matchesActive = chatMatchesTab(msg.payload);
    const shouldFollow = props.active && matchesActive && (isChatNearBottom() || chatStickToBottom.value);
    messageArchive.value = [...messageArchive.value.filter((x) => x.id !== msg.payload.id), msg.payload].slice(-MESSAGE_ARCHIVE_LIMIT);
    if (shouldFollow) scrollChatToBottom(true);
    else if (props.active && matchesActive) chatUnreadCount.value += 1;
  }
}

onMounted(() => window.addEventListener("scroll", onChatScroll, { passive: true }));
onUnmounted(() => window.removeEventListener("scroll", onChatScroll));

defineExpose({ handleMessage, onActivated });
</script>

<template>
      <section class="chat-panel" v-show="props.active">
        <header class="chat-head">
          <div class="chat-head-top">
            <div class="chat-head-title">
              
              <div class="chat-title-row">
                <h2>{{ activeCardName === '默认人格' ? 'Partita 对话' : activeCardName }}</h2>
                <span class="chat-live-pill" :class="{ on: connected }">
                  <i></i>{{ connected ? '在线陪伴' : '未连接' }}
                </span>
              </div>
            </div>
            <div class="chat-head-tools" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <select
                v-if="personaCards.length > 1"
                class="chat-persona-select"
                :value="chatPersonaFilter"
                title="按人格独立对话线筛选聊天记录"
                style="height:30px;padding:0 10px;border-radius:999px;border:1px solid var(--at-line);background:var(--at-surface-2);color:var(--at-ink);font-size:12px;cursor:pointer"
                @change="onChatPersonaFilterChange(($event.target as HTMLSelectElement).value)"
              >
                <option value="all">全部人格线</option>
                <option value="active">当前人格（{{ activeCardName }}）</option>
                <option v-for="c in personaCards" :key="c.id" :value="c.id">{{ c.name }}</option>
              </select>
              <div class="chat-search-wrap">
                <UiIcon name="search" :size="13" />
                <input v-model="chatSearch" class="chat-search-in" placeholder="搜索当前分类…" />
                <button v-if="chatSearch" type="button" class="chat-search-clear" @click="chatSearch = ''" title="清除搜索">
                  <UiIcon name="x" :size="12" />
                </button>
              </div>
            </div>
          </div>

          <nav class="at-seg chat-seg" role="tablist" aria-label="聊天记录分类">
            <button type="button" class="at-seg-btn" :class="{ on: chatTab === 'dialog' }" @click="switchChatTab('dialog')">
              <UiIcon name="message-circle" :size="13" /> 对话
              <span class="at-seg-count">{{ chatCounts.dialog }}</span>
            </button>
            <button type="button" class="at-seg-btn" :class="{ on: chatTab === 'proactive' }" @click="switchChatTab('proactive')">
              <UiIcon name="sparkles" :size="13" /> 主动开口
              <span class="at-seg-count">{{ chatCounts.proactive }}</span>
            </button>
            <button type="button" class="at-seg-btn" :class="{ on: chatTab === 'thought' }" @click="switchChatTab('thought')">
              <UiIcon name="cloud" :size="13" /> 念头
              <span class="at-seg-count">{{ chatCounts.thought }}</span>
            </button>
            <button type="button" class="at-seg-btn" :class="{ on: chatTab === 'notice' }" @click="switchChatTab('notice')">
              <UiIcon name="bell" :size="13" /> 播报
              <span class="at-seg-count">{{ chatCounts.notice }}</span>
            </button>
            <button type="button" class="at-seg-btn" :class="{ on: chatTab === 'all' }" @click="switchChatTab('all')">
              全部
              <span class="at-seg-count">{{ chatCounts.all }}</span>
            </button>
          </nav>

          <div v-if="live?.on || chatLiveAnswers.length" class="chat-live-dock">
            <div class="chat-live-dock-row">
              <span class="chat-live-dock-tag">
                <UiIcon name="zap" :size="12" />
                {{ live?.on ? `实时答题中（${live.scene || "课会"}）` : `实时答题 · ${chatLiveAnswers.length} 条` }}
              </span>
              <span v-if="chatLiveAnswers[0]" class="chat-live-dock-preview">
                {{ chatLiveAnswers[0].q }} — {{ chatLiveAnswers[0].answer }}
              </span>
              <div class="chat-live-dock-acts">
                <button
                  v-if="chatLiveAnswers.length"
                  type="button"
                  class="chat-live-dock-btn"
                  @click="emit('toggleLiveBar')"
                >{{ chatLiveBarExpanded ? "收起" : "展开" }}</button>
                <button
                  type="button"
                  class="chat-live-dock-btn"
                  @click="emit('navigate', 'todo')"
                >去待办页</button>
              </div>
            </div>
            <div v-if="chatLiveBarExpanded && chatLiveAnswers.length" class="chat-live-dock-list">
              <div v-for="a in chatLiveAnswers.slice(0, 4)" :key="a.id" class="chat-live-dock-item">
                <div class="chat-live-dock-q">{{ a.q }}</div>
                <div class="chat-live-dock-a">{{ a.answer }}</div>
                <button type="button" class="chat-live-dock-btn" @click="emit('dismissPrepared', a.id)">移除</button>
              </div>
            </div>
          </div>
        </header>

        <div class="chat-thread">
          <div v-if="chatVisibleRows.length === 0" class="chat-empty">
            <UiIcon :name="chatTab === 'thought' ? 'cloud' : chatTab === 'notice' ? 'bell' : chatTab === 'proactive' ? 'sparkles' : 'message-circle'" :size="24" />
            <p>{{ chatEmptyCopy }}</p>
          </div>

          <template v-for="row in chatVisibleRows" :key="row.item.id">
            <div v-if="row.dayDivider" class="chat-day-sep">
              <span>{{ row.dayDivider }}</span>
            </div>

            <div v-if="row.category === 'notice'" class="chat-notice-row">
              <span class="chat-notice-badge">
                <UiIcon name="bell" :size="11" />
                {{ chatSourceLabel(row.item) }}
              </span>
              <span class="chat-notice-text">{{ row.item.text }}</span>
              <time class="chat-notice-time" :title="fmtTime(row.item.at)">{{ chatTimeShort(row.item.at) }}</time>
            </div>

            <article v-else-if="row.category === 'thought'" class="chat-thought-card" :class="{ compact: row.compact }">
              <div class="chat-thought-head">
                <span class="chat-thought-tag">
                  <UiIcon name="cloud" :size="12" />
                  {{ chatSourceLabel(row.item) }}
                </span>
                <span v-if="row.item.emotion" class="chat-emo-pill">{{ emotionDisplay(row.item.emotion) }}</span>
                <time class="chat-time" :title="fmtTime(row.item.at)">{{ chatTimeShort(row.item.at) }}</time>
              </div>
              <p class="chat-thought-text">{{ row.item.text }}</p>
            </article>

            <div
              v-else
              class="chat-msg"
              :class="[archiveKindClass(row.item.kind), { compact: row.compact }]"
            >
              <div v-if="!row.compact" class="chat-msg-meta">
                <span v-if="row.item.kind !== 'user'" class="chat-sender-dot" :class="{ proactive: row.item.kind === 'proactive' }">
                  <UiIcon :name="row.item.kind === 'proactive' ? 'sparkles' : 'chat'" :size="11" />
                </span>
                <span class="chat-sender-name">
                  {{ row.item.kind === 'user' ? '你' : row.item.kind === 'proactive' ? '主动开口' : personaLabelForArchive(row.item) }}
                </span>
                <span v-if="chatPersonaFilter === 'all' && personaCards.length > 1 && row.item.personaId && row.item.personaId !== 'default'" class="chat-emo-pill" title="独立人格对话线">
                  {{ personaLabelForArchive(row.item) }}
                </span>
                <span v-if="row.item.emotion" class="chat-emo-pill">{{ emotionDisplay(row.item.emotion) }}</span>
                <span v-if="row.item.meta?.interrupted" class="chat-interrupted-pill">已打断</span>
                <time class="chat-time" :title="fmtTime(row.item.at)">{{ chatTimeShort(row.item.at) }}</time>
              </div>
              <div v-if="!isStickerOnlyText(row.item)" class="chat-bubble">
                {{ row.item.text }}
              </div>
              <img
                v-if="stickerFileOf(row.item)"
                class="chat-sticker"
                :src="stickerUrl(stickerFileOf(row.item))"
                :alt="stickerMeaningOf(row.item) || '表情包'"
                :title="stickerMeaningOf(row.item) || '表情包'"
                loading="lazy"
              />
            </div>
          </template>
          <div ref="chatEnd" class="chat-end" aria-hidden="true"></div>
        </div>

        <button v-if="chatUnreadCount > 0" class="chat-new-msg" type="button" @click="scrollChatToBottom(true)">
          ↓ {{ chatUnreadCount }} 条新消息
        </button>

        <div v-if="stickerTrayOpen" class="sticker-tray">
          <div class="sticker-tray-head">
            <span>常用表情包（{{ stickerPack.length }}）</span>
            <button type="button" class="sticker-tray-refresh" @click="loadStickerPack">刷新</button>
          </div>
          <p v-if="stickerLoading && !stickerPack.length" class="sticker-tray-empty">加载表情库中…</p>
          <p v-else-if="!stickerPack.length" class="sticker-tray-empty">暂未采集到微信常用表情，开启微信读取后会自动攒进这里。</p>
          <div v-else class="sticker-grid">
            <button
              v-for="s in stickerPack"
              :key="s.file"
              type="button"
              class="sticker-tile"
              :title="s.meaning || '发送表情'"
              @click="sendChatSticker(s)"
            >
              <img :src="stickerUrl(s.file)" :alt="s.meaning || '表情'" loading="lazy" />
            </button>
          </div>
        </div>

        <form class="chat-composer" @submit.prevent="sendChatMessage">
          <button
            type="button"
            class="chat-sticker-btn"
            :class="{ active: stickerTrayOpen }"
            :disabled="!connected"
            title="表情包"
            @click="toggleStickerTray"
          >
            <UiIcon name="smile" :size="18" />
          </button>
          <textarea
            ref="chatComposerEl"
            v-model="chatDraft"
            rows="1"
            :disabled="!connected"
            placeholder="和它说点什么…（Enter 发送，Shift+Enter 换行）"
            @input="resizeChatComposer"
            @keydown="onChatKeydown"
          ></textarea>
          <button type="submit" class="chat-send-btn" :disabled="!connected || !chatDraft.trim()" title="发送">
            <UiIcon name="send" :size="14" />
            <span>发送</span>
          </button>
        </form>
      </section>
</template>
