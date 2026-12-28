<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import {
  AVATAR_PORT,
  BRAIN_PORT,
  type ClientToServer,
  type EventCardView,
  type EventOfferView,
  type FileIndexView,
  type MeetingOfferView,
  type NameCandidatesMsg,
  type ReplySuggestionView,
  type RoutineView,
} from "../../shared/protocol";
import { appMdHm } from "../utils/time";
import UiIcon from "../components/UiIcon.vue";
import { appearance } from "./theme";

interface PendingAskBrief {
  what: string;
  detail?: string;
  kind?: string;
}

interface DiscoveredSmartDevice {
  deviceKey: string;
  name: string;
  domains: string[];
}

const props = defineProps<{
  active: boolean;
  connected: boolean;
  waitingShown: PendingAskBrief | null;
  eventOffers: EventOfferView[];
  offers: MeetingOfferView[];
  replies: ReplySuggestionView[];
  routines: RoutineView[];
  fileIdx: FileIndexView;
  nameCands: NameCandidatesMsg["payload"] | null;
  eventCards: EventCardView[];
}>();

const emit = defineEmits<{
  send: [msg: ClientToServer];
  navigate: [view: string];
  waitingAnswer: [yes: boolean, guide?: string, alreadyDone?: boolean];
  eventOfferAnswer: [id: string, yes: boolean, guide?: string, alreadyDone?: boolean];
  acceptMeetingOffer: [offer: MeetingOfferView];
  dismissMeetingOffer: [offer: MeetingOfferView];
  replyCopy: [r: ReplySuggestionView, draft: string];
  replyDismiss: [id: string];
  routineStop: [id: string];
  markFolder: [path: string, owner: "mine" | "not"];
}>();

const secOpen = reactive({
  todos: true,
  safetynet: false,
  habits: false,
  people: false,
  events: false,
});

type SafetyNetItem = { id: string; what: string; quote: string; source: string; dueHint: string; dropReason: string };
const safetyNetItems = ref<SafetyNetItem[]>([]);
const safetyNetPending = ref(0);
const safetyNetMsg = ref("");

const newDevices = ref<DiscoveredSmartDevice[]>([]);
const peopleDraft = reactive<Record<string, string>>({});
const batchBusy = ref(false);

const activeRoutines = computed(() => props.routines.filter((r) => !r.stopped));
const askRoots = computed(() => props.fileIdx.roots.filter((r) => r.decision === "ask"));
const askFolders = computed(() => props.fileIdx.myFolders.filter((f) => f.by !== "owner" && f.by !== "same"));

const flatNameCandidates = computed(() => {
  const c = props.nameCands;
  if (!c) return [] as Array<{ key: string; names: string[]; label: string; count: number }>;
  const out: Array<{ key: string; names: string[]; label: string; count: number }> = [];
  c.groups.forEach((grp, idx) => {
    const names = grp.map((g) => g.name);
    const total = grp.reduce((s, g) => s + (g.count || 1), 0);
    if (names.length) out.push({ key: `g:${idx}:${names[0]}`, names, label: names.join(" / "), count: total });
  });
  c.maybe.forEach((m, idx) => {
    out.push({ key: `m:${idx}:${m.name}`, names: [m.name], label: m.name, count: m.count || 1 });
  });
  return out;
});

const unmarkedEventCards = computed(() => props.eventCards.filter((c) => !c.verdict));

const todoCount = computed(() =>
  (props.waitingShown ? 1 : 0) + props.eventOffers.length + props.offers.length + props.replies.length,
);
const habitCount = computed(() => activeRoutines.value.length + newDevices.value.length + askRoots.value.length + askFolders.value.length);
const peopleCount = computed(() => flatNameCandidates.value.length);
const eventCount = computed(() => unmarkedEventCards.value.length);

async function refreshExtras() {
  if (props.connected) {
    emit("send", { type: "get_todos" });
    emit("send", { type: "get_meeting_offers" });
    emit("send", { type: "get_event_offers" });
    emit("send", { type: "get_reply_suggestions" });
    emit("send", { type: "get_name_candidates" });
    emit("send", { type: "get_event_todos" });
    emit("send", { type: "get_file_index" });
  }
  try {
    const r = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/smarthome/status`);
    const j = (await r.json()) as { ok?: boolean; discovered?: Array<{ deviceKey: string; name: string; domains: string[]; adopted?: boolean }> };
    if (j.ok && Array.isArray(j.discovered)) {
      newDevices.value = j.discovered.filter((d) => !d.adopted);
      if (newDevices.value.length > 0 || askRoots.value.length > 0) secOpen.habits = true;
    }
  } catch {  }
  try {
    const sn = await fetch(`http://127.0.0.1:${AVATAR_PORT}/__todo_safetynet`);
    if (sn.ok) {
      const data = (await sn.json()) as { pendingCount?: number; items?: SafetyNetItem[] };
      safetyNetItems.value = Array.isArray(data.items) ? data.items : [];
      safetyNetPending.value = Number(data.pendingCount ?? safetyNetItems.value.length) || 0;
    }
  } catch {  }
}

async function decideSafetyNet(id: string, decision: "add" | "dismiss") {
  try {
    const r = await fetch(`http://127.0.0.1:${AVATAR_PORT}/__todo_safetynet_decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, decision }),
    });
    if (r.ok) {
      const data = (await r.json()) as { message?: string; view?: { pendingCount?: number; items?: SafetyNetItem[] } };
      safetyNetMsg.value = data.message || "";
      if (data.view) {
        safetyNetItems.value = Array.isArray(data.view.items) ? data.view.items : [];
        safetyNetPending.value = Number(data.view.pendingCount ?? safetyNetItems.value.length) || 0;
      }
      if (decision === "add") emit("send", { type: "get_todos" });
    }
  } catch {  }
}

function acceptAllOffers() {
  for (const o of props.offers) emit("acceptMeetingOffer", o);
}

function dismissAllOffers() {
  for (const o of props.offers) emit("dismissMeetingOffer", o);
}

function confirmPersonCandidate(item: { key: string; names: string[]; label: string }) {
  const label = (peopleDraft[item.key] || item.names[0] || "").trim();
  if (!label) return;
  emit("send", { type: "merge_names", payload: { names: item.names, label } });
}

function ignorePersonCandidate(names: string[]) {
  emit("send", { type: "ignore_names", payload: { names } });
}

function ignoreAllPeopleCandidates() {
  const allNames = flatNameCandidates.value.flatMap((x) => x.names);
  if (!allNames.length) return;
  emit("send", { type: "ignore_names", payload: { names: allNames } });
}

function markEventCard(id: string, act: "right" | "soso" | "wrong" | "not_mine") {
  emit("send", { type: "event_card_act", payload: { id, act } });
}

function batchAckAllEvents() {
  if (!unmarkedEventCards.value.length) return;
  batchBusy.value = true;
  for (const c of unmarkedEventCards.value) {
    emit("send", { type: "event_card_act", payload: { id: c.id, act: "soso" } });
  }
  window.setTimeout(() => { batchBusy.value = false; }, 350);
}

watch(() => props.active, (on) => { if (on) void refreshExtras(); });
onMounted(() => { if (props.active) void refreshExtras(); });
</script>

<template>
  <section class="at-page inbox-root">
    <header class="at-page-head">
      <div class="at-page-title-group">
        
        <h2 class="at-page-title">
          <span class="at-ic-badge accent"><UiIcon name="inbox" :size="16" /></span>
          待你处理
        </h2>
        <p class="at-page-sub">把需要你拍板的小事集中在一页，按轻重分组可随时折叠——不急的事件核对默认收起，不再刷屏催你点。</p>
      </div>
      <div class="at-page-actions">
        <button
          class="wx-btn sm"
          type="button"
          :title="appearance.showRedDot ? '关闭侧栏与今日页签的红点提示' : '开启侧栏与今日页签的红点提示'"
          @click="appearance.showRedDot = !appearance.showRedDot"
        >
          <UiIcon :name="appearance.showRedDot ? 'bell-off' : 'bell'" :size="13" />
          {{ appearance.showRedDot ? "隐藏红点" : "显示红点" }}
        </button>
        <button class="wx-btn sm" type="button" @click="refreshExtras"><UiIcon name="refresh" :size="13" /> 刷新</button>
      </div>
    </header>

    <section class="acc-box">
      <button class="acc-head" type="button" @click="secOpen.safetynet = !secOpen.safetynet">
        <div class="acc-title">
          <UiIcon :name="secOpen.safetynet ? 'chevron-down' : 'chevron-right'" :size="14" class="acc-chev" />
          <UiIcon name="shield" :size="15" />
          <strong>疑似遗漏待办</strong>
          <span class="acc-badge" :class="{ hot: safetyNetPending > 0 }">{{ safetyNetPending }}</span>
        </div>
        <span class="acc-hint">快速核对今天被过滤的候选条目</span>
      </button>
      <div v-show="secOpen.safetynet" class="acc-body">
        <p v-if="safetyNetMsg" class="ib-card-sub" style="margin:0 0 8px">{{ safetyNetMsg }}</p>
        <div v-if="!safetyNetItems.length" class="ib-empty">今天暂时没有被过滤的疑似待办，稳稳的。</div>
        <div v-for="sn in safetyNetItems" :key="sn.id" class="ib-card">
          <div class="ib-card-meta">{{ sn.source }} · 拦截原因：{{ sn.dropReason }}</div>
          <div class="ib-card-title">{{ sn.what }}<span v-if="sn.dueHint">（{{ sn.dueHint }}）</span></div>
          <p v-if="sn.quote" class="ib-card-sub">原句：{{ sn.quote }}</p>
          <div class="ib-actions">
            <button class="ib-cta" type="button" @click="decideSafetyNet(sn.id, 'add')">补进待办</button>
            <button class="ib-btn" type="button" @click="decideSafetyNet(sn.id, 'dismiss')">确实不算</button>
          </div>
        </div>
      </div>
    </section>

    <section class="acc-box">
      <button class="acc-head" type="button" @click="secOpen.todos = !secOpen.todos">
        <div class="acc-title">
          <UiIcon :name="secOpen.todos ? 'chevron-down' : 'chevron-right'" :size="14" class="acc-chev" />
          <UiIcon name="check-circle" :size="15" />
          <strong>批准待办与待回消息</strong>
          <span class="acc-badge" :class="{ hot: todoCount > 0 }">{{ todoCount }}</span>
        </div>
        <span class="acc-hint">最值得先看 · 点完即生效</span>
      </button>

      <div v-show="secOpen.todos" class="acc-body">
        <div v-if="offers.length > 1" class="acc-batch">
          <span>共 {{ offers.length }} 组待确认待办草稿</span>
          <div class="acc-batch-btns">
            <button class="ib-cta" type="button" @click="acceptAllOffers">全部记进待办</button>
            <button class="ib-btn" type="button" @click="dismissAllOffers">全部都不用</button>
          </div>
        </div>

        <div v-if="waitingShown" class="ib-card accent">
          <div class="ib-card-meta"><UiIcon name="hand" :size="12" /> 桌宠正等你应一声</div>
          <div class="ib-card-title">{{ waitingShown.what }}</div>
          <p v-if="waitingShown.detail" class="ib-card-sub">{{ waitingShown.detail }}</p>
          <div class="ib-actions wrap">
            <button class="ib-cta" type="button" @click="emit('waitingAnswer', true)">好，去吧</button>
            <button
              v-if="waitingShown.kind === 'workOffer'"
              class="ib-btn ib-done"
              type="button"
              title="记成提得对但已自己做完，不消耗额度也不记婉拒"
              @click="emit('waitingAnswer', true, undefined, true)"
            >我已做完</button>
            <button class="ib-btn" type="button" @click="emit('waitingAnswer', false)">先不用</button>
          </div>
        </div>

        <div v-for="e in eventOffers" :key="e.id" class="ib-card">
          <div class="ib-card-meta"><UiIcon name="sparkles" :size="12" /> 想帮你做 · {{ e.from }}</div>
          <div class="ib-card-title">{{ e.ask }}</div>
          <p class="ib-card-sub">点头后它会：{{ e.task }}</p>
          <div class="ib-actions wrap">
            <button class="ib-cta" type="button" @click="emit('eventOfferAnswer', e.id, true)">去办</button>
            <button
              class="ib-btn ib-done"
              type="button"
              title="记成提得对但已自己做完，不消耗额度也不记婉拒"
              @click="emit('eventOfferAnswer', e.id, true, undefined, true)"
            >我已做完</button>
            <button class="ib-btn" type="button" @click="emit('eventOfferAnswer', e.id, false)">不用</button>
          </div>
        </div>

        <div v-for="o in offers" :key="o.id" class="ib-card">
          <div class="ib-card-meta"><UiIcon name="file-text" :size="12" /> {{ o.source || "会议/对话" }} · {{ o.items.length }} 条候选</div>
          <ul class="ib-offer-list">
            <li v-for="(it, idx) in o.items" :key="idx">
              <b>{{ it.title }}</b>
              <span v-if="it.why" class="ib-why">（{{ it.why }}）</span>
            </li>
          </ul>
          <div class="ib-actions">
            <button class="ib-cta" type="button" @click="emit('acceptMeetingOffer', o)">记进待办</button>
            <button class="ib-btn" type="button" @click="emit('dismissMeetingOffer', o)">都不用</button>
            <button class="ib-link" type="button" @click="emit('navigate', 'todo')">去待办页细改 →</button>
          </div>
        </div>

        <div v-for="r in replies" :key="r.id" class="ib-card">
          <div class="ib-card-meta"><UiIcon name="message-circle" :size="12" /> 要回的私聊 · {{ r.who }}</div>
          <div class="ib-card-title">「{{ r.msg }}」</div>
          <div class="ib-actions wrap">
            <button v-for="d in r.drafts" :key="d" class="ib-cta" type="button" @click="emit('replyCopy', r, d)">
              复制：{{ d }}
            </button>
            <button class="ib-btn" type="button" @click="emit('replyDismiss', r.id)">已回或不用回</button>
          </div>
        </div>

        <p v-if="todoCount === 0" class="acc-empty">目前没有等你拍板的待办或私聊草稿。</p>
      </div>
    </section>

    <section class="acc-box">
      <button class="acc-head" type="button" @click="secOpen.habits = !secOpen.habits">
        <div class="acc-title">
          <UiIcon :name="secOpen.habits ? 'chevron-down' : 'chevron-right'" :size="14" class="acc-chev" />
          <UiIcon name="sparkles" :size="15" />
          <strong>习惯、新设备与权限</strong>
          <span class="acc-badge" :class="{ hot: newDevices.length + askRoots.length > 0 }">{{ habitCount }}</span>
        </div>
        <span class="acc-hint">总结到的规律、新发现设备与盘符确认</span>
      </button>

      <div v-show="secOpen.habits" class="acc-body">
        <div v-for="d in newDevices" :key="d.deviceKey" class="ib-card accent">
          <div class="ib-card-meta"><UiIcon name="home" :size="12" /> 发现未接管设备</div>
          <div class="ib-card-title">{{ d.name }}</div>
          <div class="ib-actions">
            <button class="ib-cta" type="button" @click="emit('navigate', 'smarthome')">去智能家居接管 →</button>
          </div>
        </div>

        <div v-for="root in askRoots" :key="root.path" class="ib-card">
          <div class="ib-card-meta"><UiIcon name="folder" :size="12" /> 磁盘扫描询问</div>
          <div class="ib-card-title">{{ root.path }}</div>
          <div class="ib-actions">
            <button class="ib-cta" type="button" @click="emit('navigate', 'files')">去文件页决定 →</button>
          </div>
        </div>

        <div v-if="askFolders.length" class="ib-card">
          <div class="ib-card-meta"><UiIcon name="folder" :size="12" /> 个人文件夹归属识别 · 共 {{ askFolders.length }} 个待确认</div>
          <p class="ib-card-sub">用于学习你的文件归类与命名习惯；不急，随时可点或去文件页批量处理。</p>
          <div class="ib-folder-list">
            <div v-for="f in askFolders.slice(0, 6)" :key="f.path" class="ib-folder-row">
              <div class="ib-folder-info">
                <span class="ib-folder-path" :title="f.path">{{ f.path }}</span>
                <small v-if="f.reason" class="ib-folder-why">{{ f.docs }} 份文档 · {{ f.reason }}</small>
              </div>
              <div class="ib-folder-btns">
                <button class="ib-cta sm" type="button" @click="emit('markFolder', f.path, 'mine')">是我的</button>
                <button class="ib-btn sm" type="button" @click="emit('markFolder', f.path, 'not')">不是</button>
              </div>
            </div>
          </div>
          <div v-if="askFolders.length > 6" class="ib-actions" style="margin-top:8px">
            <button class="ib-link" type="button" @click="emit('navigate', 'files')">还有 {{ askFolders.length - 6 }} 个，去文件页查看全部 →</button>
          </div>
        </div>

        <div v-for="r in activeRoutines" :key="r.id" class="ib-card">
          <div class="ib-card-meta"><UiIcon name="clock" :size="12" /> {{ r.kind === "习惯" ? "观察到的习惯" : "固定安排" }} · {{ r.days }} {{ r.time }}</div>
          <div class="ib-card-title">{{ r.what }}<span v-if="r.need" class="ib-why">（提醒：{{ r.need }}）</span></div>
          <p v-if="r.quote" class="ib-card-sub">依据：{{ r.quote }}</p>
          <div v-if="r.need" class="ib-actions">
            <button class="ib-btn" type="button" @click="emit('routineStop', r.id)">不用提醒</button>
          </div>
        </div>

        <p v-if="habitCount === 0" class="acc-empty">没有新的习惯、设备或盘符等待确认。</p>
      </div>
    </section>

    <section class="acc-box">
      <button class="acc-head" type="button" @click="secOpen.people = !secOpen.people">
        <div class="acc-title">
          <UiIcon :name="secOpen.people ? 'chevron-down' : 'chevron-right'" :size="14" class="acc-chev" />
          <UiIcon name="users" :size="15" />
          <strong>认人 / 新声音</strong>
          <span class="acc-badge">{{ peopleCount }}</span>
        </div>
        <span class="acc-hint">默认收起 · 有空再标</span>
      </button>

      <div v-show="secOpen.people" class="acc-body">
        <div v-if="flatNameCandidates.length" class="acc-batch">
          <span>待认领的称呼或声音片段共 {{ flatNameCandidates.length }} 组</span>
          <div class="acc-batch-btns">
            <button class="ib-btn" type="button" @click="ignoreAllPeopleCandidates">全部忽略</button>
            <button class="ib-link" type="button" @click="emit('navigate', 'people')">去人物页完整处理 →</button>
          </div>
        </div>

        <div v-for="item in flatNameCandidates.slice(0, 12)" :key="item.key" class="ib-card">
          <div class="ib-card-meta">出现 {{ item.count }} 次</div>
          <div class="ib-card-title">{{ item.label }}</div>
          <div class="ib-inline-form">
            <input
              v-model="peopleDraft[item.key]"
              :placeholder="`归到某人名下（默认：${item.names[0]}）`"
            />
            <button class="ib-cta" type="button" @click="confirmPersonCandidate(item)">记住此人</button>
            <button class="ib-btn" type="button" @click="ignorePersonCandidate(item.names)">忽略</button>
          </div>
        </div>

        <p v-if="!flatNameCandidates.length" class="acc-empty">暂无等待认领的新人名或声音。</p>
      </div>
    </section>

    <section class="acc-box muted-box">
      <button class="acc-head" type="button" @click="secOpen.events = !secOpen.events">
        <div class="acc-title">
          <UiIcon :name="secOpen.events ? 'chevron-down' : 'chevron-right'" :size="14" class="acc-chev" />
          <UiIcon name="layers" :size="15" />
          <strong>事件核对</strong>
          <span class="acc-badge">{{ eventCount }}</span>
        </div>
        <span class="acc-hint">默认收起 · 不急可稍后（不影响日常使用）</span>
      </button>

      <div v-show="secOpen.events" class="acc-body">
        <div v-if="unmarkedEventCards.length" class="acc-batch">
          <span>还有 {{ unmarkedEventCards.length }} 张事件卡未打标</span>
          <div class="acc-batch-btns">
            <button class="ib-btn" type="button" :disabled="batchBusy" @click="batchAckAllEvents">
              一键全部先搁置（标为已知）
            </button>
            <button class="ib-link" type="button" @click="emit('navigate', 'events')">打开完整事件页 →</button>
          </div>
        </div>

        <div v-for="c in unmarkedEventCards.slice(0, 15)" :key="c.id" class="ib-card">
          <div class="ib-card-meta">
            {{ c.lane ? `${c.lane} · ` : "" }}{{ appMdHm(new Date(c.at).toISOString()) }} · {{ c.sources.length }} 条线索
          </div>
          <div class="ib-card-title">{{ c.title }}</div>
          <div class="ib-actions">
            <button class="ib-cta" type="button" @click="markEventCard(c.id, 'right')">是对的</button>
            <button class="ib-btn" type="button" @click="markEventCard(c.id, 'soso')">凑合/已知</button>
            <button class="ib-btn" type="button" @click="markEventCard(c.id, 'wrong')">抽错了</button>
            <button class="ib-btn" type="button" @click="markEventCard(c.id, 'not_mine')">不是我的事</button>
          </div>
        </div>

        <p v-if="!unmarkedEventCards.length" class="acc-empty">所有事件卡都已处理或收拢完毕。</p>
      </div>
    </section>
  </section>
</template>

<style scoped>
.inbox-root {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.inbox-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
}
.inbox-head h2 {
  margin: 0;
  font-size: 22px;
  color: var(--text-primary);
}
.inbox-sub {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.acc-box {
  border-radius: 16px;
  background: var(--glass-surface);
  border: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-card);
  overflow: hidden;
}
.acc-box.muted-box {
  border-style: dashed;
}
.acc-head {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  cursor: pointer;
  text-align: left;
  transition: background 0.16s ease;
}
.acc-head:hover {
  background: var(--bg-hover);
}
.acc-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
}
.acc-chev {
  font-size: 12px;
  color: var(--text-muted);
  width: 14px;
}
.acc-badge {
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
}
.acc-badge.hot {
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}
.acc-hint {
  font-size: 12px;
  color: var(--text-muted);
}

.acc-body {
  padding: 0 18px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.acc-batch {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 9px 12px;
  border-radius: 10px;
  background: var(--bg-elevated);
  font-size: 12px;
  color: var(--text-secondary);
}
.acc-batch-btns {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.acc-empty {
  margin: 4px 0;
  font-size: 12px;
  color: var(--text-muted);
}

.ib-card {
  padding: 13px 15px;
  border-radius: 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.ib-card.accent {
  border-color: var(--accent-border);
}
.ib-card-meta {
  font-size: 11px;
  color: var(--text-muted);
}
.ib-card-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}
.ib-card-sub {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
}
.ib-offer-list {
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
  color: var(--text-primary);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ib-why {
  font-weight: 400;
  font-size: 12px;
  color: var(--text-secondary);
}
.ib-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 2px;
}
.ib-actions.wrap {
  flex-wrap: wrap;
}
.ib-inline-form {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ib-inline-form input {
  flex: 1;
  min-width: 180px;
  padding: 6px 10px;
  border-radius: 9px;
  border: 1px solid var(--border-strong);
  background: var(--bg-input);
  color: var(--text-primary);
  font-size: 12px;
}
.ib-cta {
  padding: 6px 13px;
  border-radius: 999px;
  border: 0;
  background: var(--cta-bg);
  color: var(--cta-ink);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.ib-btn {
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 12px;
  cursor: pointer;
}
.ib-btn:hover {
  background: var(--bg-hover);
}
.ib-btn.ib-done {
  border-color: color-mix(in srgb, var(--status-ok) 42%, var(--border-strong));
  color: var(--text-primary);
}
.ib-btn.ib-done:hover {
  background: color-mix(in srgb, var(--status-ok) 12%, var(--bg-surface));
}
.ib-link {
  border: 0;
  background: transparent;
  color: var(--accent);
  font-size: 12px;
  cursor: pointer;
}
.inbox-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ib-folder-list {
  display: flex;
  flex-direction: column;
  margin-top: 4px;
}
.ib-folder-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 0;
  border-top: 1px solid var(--border-subtle);
}
.ib-folder-row:first-child {
  border-top: none;
  padding-top: 4px;
}
.ib-folder-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.ib-folder-path {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ib-folder-why {
  font-size: 11px;
  color: var(--text-muted);
}
.ib-folder-btns {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.ib-cta.sm,
.ib-btn.sm {
  padding: 4px 10px;
  font-size: 11px;
}
.ib-link:hover {
  text-decoration: underline;
}
</style>
