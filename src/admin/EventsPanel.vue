<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type { ClientToServer, EventCardView, EventLabelsView, EventTodosView, SegmentView, ServerToClient } from "../../shared/protocol";
import { appHm, appMdHm, appMdWeekday } from "../utils/time";
import UiIcon from "../components/UiIcon.vue";

const props = defineProps<{ connected: boolean; active: boolean }>();
const emit = defineEmits<{ send: [message: ClientToServer] }>();

const days = ref(7);
const segs = ref<SegmentView[]>([]);
const lab = ref<EventLabelsView>({ segs: {}, events: {} });
const loading = ref(false);
const loaded = ref(false);
const onlyTodo = ref(false);
const chan = ref("");
const draft = ref<Record<string, string>>({});
const open = ref<Set<string>>(new Set());
const notes = ref<Record<string, { userTodo: string; appTask: string; rename: string }>>({});

const CH: Record<string, string> = { chat: "微信", recording: "随身听 / 会议", phone: "手机截图", screen: "屏幕", media: "视频", ambient: "环境", world: "外界" };

function send(m: ClientToServer): void { if (props.connected) emit("send", m); }
function refresh(): void { loading.value = true; send({ type: "get_event_label_sheet", payload: { days: days.value } }); send({ type: "get_event_todos" }); }

const et = ref<EventTodosView>({ mode: "off", runAt: 0, lastError: "", running: false, todos: [], agents: [], deliverAgent: "dsh", cards: [], hiddenCards: 0, cardError: "" });
const cardOpen = ref(true);
const evTab = ref<"cards" | "todos" | "segments">("cards");
const going = ref<Set<string>>(new Set());
const guideOf = ref<Record<string, string>>({});
function cardGo(id: string): void {
  going.value = new Set(going.value).add(id);
  const guide = (guideOf.value[id] ?? "").trim();
  send({ type: "run_event_card", payload: { id, ...(guide ? { guide } : {}) } });
  const g = { ...guideOf.value }; delete g[id]; guideOf.value = g;
}
function cardAct(id: string, act: "right" | "soso" | "wrong" | "clear" | "not_mine" | "mine" | "drop_material" | "keep_material" | "split" | "merge", more: { segId?: string; key?: string; targetId?: string } = {}): void { send({ type: "event_card_act", payload: { id, act, ...more } }); }
function cardMergeInto(id: string, ev: Event): void {
  const el = ev.target as HTMLSelectElement;
  const targetId = el.value;
  el.value = "";
  if (targetId && targetId !== id) cardAct(id, "merge", { targetId });
}
function cardVerdict(id: string, v: "right" | "soso" | "wrong"): void { cardAct(id, et.value.cards.find((c) => c.id === id)?.verdict === v ? "clear" : v); }
const cardSaid: Record<string, string> = { yes: "你要了", no: "你说不用", open: "还没答" };
const fileWhy: Record<string, string> = { name: "名字里有", folder: "文件夹名里有", body: "正文里有" };
const tkSteps = ["有人要", "他接了", "在准备", "准备好了", "交出去了", "对方收到了", "结了"];
const tkEnd = (cur: string) => !tkSteps.includes(cur);
const tkClass = (cur: string, s: string) => {
  const i = tkSteps.indexOf(cur), k = tkSteps.indexOf(s);
  return i < 0 ? "" : k < i ? "past" : k === i ? "now" : "";
};
const dirTail = (d: string) => d.split(/[\\/]+/).filter(Boolean).slice(-3).join("\\");
const cardsRight = computed(() => et.value.cards.filter((c) => c.verdict === "right").length);
const cardsSoso = computed(() => et.value.cards.filter((c) => c.verdict === "soso").length);
const cardsWrong = computed(() => et.value.cards.filter((c) => c.verdict === "wrong").length);
const cardsUnmarked = computed(() => et.value.cards.filter((c) => !c.verdict).length);
const cardsMarked = computed(() => et.value.cards.length - cardsUnmarked.value);
const cardFilter = ref<"all" | "unmarked" | "marked">("all");
const groupByLane = ref(true);
const laneToggled = ref<Record<string, boolean>>({});
const shownCards = computed(() => et.value.cards.filter((c) => (
  cardFilter.value === "unmarked" ? !c.verdict : cardFilter.value === "marked" ? !!c.verdict : true
)));
interface CardBlock { key: string; lane: string | null; unmarked: number; cards: EventCardView[] }
const cardBlocks = computed<CardBlock[]>(() => {
  const list = shownCards.value;
  if (!groupByLane.value || list.length < 3) {
    return list.map((c) => ({ key: c.id, lane: null, unmarked: c.verdict ? 0 : 1, cards: [c] }));
  }
  const byLane = new Map<string, EventCardView[]>();
  for (const c of list) {
    if (!c.lane) continue;
    const arr = byLane.get(c.lane);
    if (arr) arr.push(c); else byLane.set(c.lane, [c]);
  }
  const emitted = new Set<string>();
  const out: CardBlock[] = [];
  for (const c of list) {
    const lane = c.lane;
    const bucket = lane ? byLane.get(lane) : undefined;
    if (lane && bucket && bucket.length >= 2) {
      if (emitted.has(lane)) continue;
      emitted.add(lane);
      out.push({ key: `lane:${lane}`, lane, unmarked: bucket.filter((x) => !x.verdict).length, cards: bucket });
    } else {
      out.push({ key: c.id, lane: null, unmarked: c.verdict ? 0 : 1, cards: [c] });
    }
  }
  return out;
});
const multiLaneCount = computed(() => cardBlocks.value.filter((b) => b.lane !== null).length);
function isLaneOpen(b: CardBlock): boolean {
  if (!b.lane) return true;
  if (b.lane in laneToggled.value) return laneToggled.value[b.lane];
  if (cardFilter.value === "unmarked") return b.cards.length <= 5;
  return b.cards.length === 2 && b.unmarked > 0;
}
function toggleLane(b: CardBlock): void {
  if (!b.lane) return;
  laneToggled.value = { ...laneToggled.value, [b.lane]: !isLaneOpen(b) };
}
const agentOf = ref<Record<string, string>>({});
function runTask(id: string): void { send({ type: "run_event_todo_task", payload: { id, agent: agentOf.value[id] ?? et.value.deliverAgent ?? et.value.agents[0]?.id ?? "默认助手" } }); }
function agentName(id: string | undefined): string { return et.value.agents.find((a) => a.id === (id ?? et.value.deliverAgent))?.name ?? "默认助手"; }
function setDeliverAgent(agent: string): void { send({ type: "set_deliver_agent", payload: { agent } }); }
function openFolder(id: string): void { send({ type: "open_event_todo_folder", payload: { id } }); }
const auditing = ref<Set<string>>(new Set());
function auditTask(kind: "card" | "event_todo", id: string): void {
  const key = `${kind}:${id}`;
  auditing.value = new Set(auditing.value).add(key);
  send({ type: "audit_task_folder", payload: { kind, id } });
}
const REPORT_STATUS: Record<string, string> = {
  done: "已完成", progress: "进行中", need_input: "待补答",
  waiting_external: "等对方", blocked: "受阻", failed: "失败",
};
const AUDIT_VERDICT: Record<string, string> = {
  pass: "自查通过", needs_fix: "需修正", incomplete: "未完成",
};
const askDraft = ref<Record<string, string>>({});
function askAct(id: string, k: number, act: "answer" | "skip" | "todo"): void {
  const key = `${id}#${k}`;
  const answer = (askDraft.value[key] ?? "").trim();
  if (act === "answer" && !answer) return;
  send({ type: "task_ask", payload: { id, k, act, ...(act === "answer" ? { answer } : {}) } });
  if (act === "answer") { const d = { ...askDraft.value }; delete d[key]; askDraft.value = d; }
}
function continueTask(id: string): void { send({ type: "continue_event_task", payload: { id } }); }
const etOpen = ref(true);
const MODE_NOTE: Record<string, string> = {
  off: "关着",
  local: "本机模型：素材不出电脑，但没那么准",
  cloud: "云端 DeepSeek：更准；新的聊天、录音要点会发给 DeepSeek，一周大约两三毛钱",
};
function setMode(mode: "off" | "local" | "cloud"): void { send({ type: "set_event_todos_mode", payload: { mode } }); }
function runNow(): void { send({ type: "run_event_todos" }); }
function verdict(id: string, v: "yes" | "no"): void {
  const cur = et.value.todos.find((t) => t.id === id)?.verdict;
  send({ type: "set_event_todo_verdict", payload: { id, verdict: cur === v ? null : v } });
}
const etYes = computed(() => et.value.todos.filter((t) => t.verdict === "yes").length);
const etNo = computed(() => et.value.todos.filter((t) => t.verdict === "no").length);
const etUnmarked = computed(() => et.value.todos.filter((t) => !t.verdict).length);
const etOnlyUnmarked = ref(false);
const shownTodos = computed(() => etOnlyUnmarked.value ? et.value.todos.filter((t) => !t.verdict) : et.value.todos);
const md = (ms: number) => appMdHm(ms);
watch(() => [props.active, props.connected], () => { if (props.active && props.connected && !loaded.value) refresh(); }, { immediate: true });

function handleMessage(m: ServerToClient): void {
  if (m.type === "event_label_sheet") { segs.value = m.payload.segments; setLabels(m.payload.labels); loading.value = false; loaded.value = true; }
  if (m.type === "event_labels") setLabels(m.payload);
  if (m.type === "event_todos") { et.value = m.payload; going.value = new Set([...going.value].filter((id) => !m.payload.cards.find((c) => c.id === id)?.task)); auditing.value = new Set(); }
}
defineExpose({ handleMessage, refresh });

function setLabels(l: EventLabelsView): void {
  lab.value = l;
  const n: typeof notes.value = {};
  for (const [k, v] of Object.entries(l.events)) n[k] = notes.value[k] ?? { userTodo: v.userTodo ?? "", appTask: v.appTask ?? "", rename: "" };
  notes.value = n;
}

const eventNames = computed(() => Object.keys(lab.value.events).sort());
const doneCount = computed(() => segs.value.filter((s) => lab.value.segs[s.id]).length);
const unrelatedCount = computed(() => segs.value.filter((s) => lab.value.segs[s.id]?.unrelated).length);
const chitchatCount = computed(() => segs.value.filter((s) => lab.value.segs[s.id]?.chitchat).length);
const notEvent = (id: string) => !!(lab.value.segs[id]?.unrelated || lab.value.segs[id]?.chitchat);
const shown = computed(() => segs.value.filter((s) => (!onlyTodo.value || !lab.value.segs[s.id]) && (!chan.value || s.channel === chan.value)));
const channels = computed(() => [...new Set(segs.value.map((s) => s.channel))]);
const byDay = computed(() => {
  const out: { day: string; items: SegmentView[] }[] = [];
  for (const s of shown.value) {
    const day = appMdWeekday(s.at);
    if (out[out.length - 1]?.day !== day) out.push({ day, items: [] });
    out[out.length - 1].items.push(s);
  }
  return out;
});
const segCount = (name: string) => Object.values(lab.value.segs).filter((x) => x.event === name).length;

const hm = (ms: number) => appHm(ms);
const evOf = (id: string) => draft.value[id] ?? lab.value.segs[id]?.event ?? "";

function saveEvent(s: SegmentView, value: string, next = false): void {
  const v = value.trim();
  send({ type: "set_segment_label", payload: { id: s.id, event: v } });
  const d = { ...draft.value }; delete d[s.id]; draft.value = d;
  if (next) focusNext(s.id);
}
function unrelated(s: SegmentView): void {
  const cur = lab.value.segs[s.id]?.unrelated;
  send({ type: "set_segment_label", payload: cur ? { id: s.id } : { id: s.id, unrelated: true } });
}
function chitchat(s: SegmentView): void {
  const cur = lab.value.segs[s.id]?.chitchat;
  send({ type: "set_segment_label", payload: cur ? { id: s.id } : { id: s.id, chitchat: true } });
  if (!cur) focusNext(s.id);
}
function sameAsAbove(s: SegmentView): void {
  const list = shown.value;
  const i = list.findIndex((x) => x.id === s.id);
  for (let j = i - 1; j >= 0; j--) { const e = lab.value.segs[list[j].id]?.event; if (e) { saveEvent(s, e, true); return; } }
}
function focusNext(id: string): void {
  const list = shown.value;
  const i = list.findIndex((x) => x.id === id);
  const nx = list[i + 1];
  if (nx) void nextTick(() => (document.getElementById(`ev-in-${nx.id}`) as HTMLInputElement | null)?.focus());
}
function toggle(id: string): void { const s = new Set(open.value); if (s.has(id)) s.delete(id); else s.add(id); open.value = s; }
function saveNote(name: string): void {
  const n = notes.value[name];
  if (!n) return;
  send({ type: "set_event_note", payload: { name, userTodo: n.userTodo, appTask: n.appTask, ...(n.rename.trim() ? { rename: n.rename.trim() } : {}) } });
  if (n.rename.trim()) n.rename = "";
}
</script>

<template>
  <div class="at-page ev-page">
    <header class="at-page-head">
      <div class="at-page-title-group">
        
        <h2 class="at-page-title">
          <span class="at-ic-badge accent"><UiIcon name="layers" :size="16" /></span>
          事件线
        </h2>
        <p class="at-page-sub">自动汇总相关对话与文件为事件卡，提取待办并支持手动校对</p>
      </div>
      <div class="at-page-actions">
        <button type="button" class="ev-btn primary" :disabled="et.mode === 'off' || et.running" @click="runNow">
          <UiIcon name="sparkles" :size="13" /> {{ et.running ? "正在整理…" : "现在理一遍" }}
        </button>
        <button type="button" class="ev-btn" :disabled="loading" @click="refresh">
          <UiIcon name="refresh" :size="13" /> {{ loading ? "刷新中…" : "刷新" }}
        </button>
      </div>
    </header>

    <nav class="at-seg" role="tablist">
      <button type="button" class="at-seg-btn" :class="{ on: evTab === 'cards' }" @click="evTab = 'cards'">
        <UiIcon name="layers" :size="13" /> 事件卡
        <span class="at-seg-count">{{ et.cards.length }}</span>
        <i v-if="cardsUnmarked" class="ev-dot" />
      </button>
      <button type="button" class="at-seg-btn" :class="{ on: evTab === 'todos' }" @click="evTab = 'todos'">
        <UiIcon name="list-checks" :size="13" /> 提取清单
        <span class="at-seg-count">{{ et.todos.length }}</span>
        <i v-if="etUnmarked" class="ev-dot" />
      </button>
      <button type="button" class="at-seg-btn" :class="{ on: evTab === 'segments' }" @click="evTab = 'segments'">
        <UiIcon name="tag" :size="13" /> 片段标注
        <span class="at-seg-count">{{ doneCount }}/{{ segs.length }}</span>
      </button>
    </nav>

    <div v-show="evTab === 'cards'" class="at-stack">
      <section class="at-card ev-toolbar-card">
        <div class="at-card-head" style="margin-bottom:8px">
          <div>
            <h3 class="at-card-title"><UiIcon name="layers" :size="15" /> 合成事件卡</h3>
            <p class="at-card-desc" style="margin:3px 0 0">同一件事的对话、日程与本地材料自动归并成一张卡，支持一键交办与核验。</p>
          </div>
          <span v-if="et.cards.length" class="at-pill ev-stat-pill">
            <span v-if="cardsUnmarked" class="cd-unmarked-inline">待标 {{ cardsUnmarked }}</span>
            <span v-else class="cd-all-done">已全部标记</span>
            · 准 {{ cardsRight }} · 一般 {{ cardsSoso }} · 合错 {{ cardsWrong }} · 共 {{ et.cards.length }}
            <template v-if="et.notMineCards?.length"> · 非我 {{ et.notMineCards.length }}</template>
          </span>
        </div>
        <div v-if="cardOpen && et.cards.length" class="ev-bar cd-filter-bar" style="margin-bottom:0">
          <button type="button" class="ev-btn" :class="{ active: cardFilter === 'all' }" @click="cardFilter = 'all'">全部 ({{ et.cards.length }})</button>
          <button type="button" class="ev-btn warn" :class="{ active: cardFilter === 'unmarked' }" @click="cardFilter = cardFilter === 'unmarked' ? 'all' : 'unmarked'">仅看未标记 ({{ cardsUnmarked }})</button>
          <button type="button" class="ev-btn" :class="{ active: cardFilter === 'marked' }" @click="cardFilter = cardFilter === 'marked' ? 'all' : 'marked'">已标记 ({{ cardsMarked }})</button>
          <label class="cd-lane-toggle" title="把同一项目/课程/群聊下的散碎小卡自动收进折叠抽屉，不用一张张手动点合并">
            <input v-model="groupByLane" type="checkbox" /> 按主线归拢<template v-if="groupByLane && multiLaneCount">（{{ multiLaneCount }} 组）</template>
          </label>
        </div>
        <p v-if="et.cardError" class="et-err cd-line" style="margin:8px 0 0">上次没理成：{{ et.cardError }}</p>
        <p v-if="et.receivedScore?.seen" class="ev-note" style="margin:8px 0 0">对方回「收到」{{ et.receivedScore.seen }} 次，每次都先问你：你说办完了 {{ et.receivedScore.right }} 次，说还没办完 {{ et.receivedScore.early }} 次<template v-if="et.receivedScore.open">，还没答 {{ et.receivedScore.open }} 次</template>。说还没办完的，就是一收到就自动结会结早的。</p>
      </section>

      <template v-if="cardOpen">
        <section v-if="!et.cards.length" class="at-card">
          <p class="at-empty">{{ et.mode === "cloud" ? "还没有合成事件卡。点右上角「现在理一遍」，或等大脑定时自动整理。" : "需在「提取清单」中选择「云端 DeepSeek」才会自动合成事件卡。" }}</p>
        </section>
        <section v-else-if="!shownCards.length" class="at-card">
          <p class="at-empty">
            {{ cardFilter === "unmarked" ? "当前没有未标记的事件卡。" : "当前筛选下没有事件卡。" }}
            <button type="button" class="ev-btn" style="margin-left:8px" @click="cardFilter = 'all'">看全部 ({{ et.cards.length }})</button>
          </p>
        </section>

        <div v-for="b in cardBlocks" :key="b.key" :class="{ 'cd-lane': !!b.lane, 'has-unmarked': !!b.lane && b.unmarked > 0 }">
          <div v-if="b.lane" class="cd-lane-head" @click="toggleLane(b)">
            <span class="cd-lane-arrow">{{ isLaneOpen(b) ? "▾" : "▸" }}</span>
            <b>{{ b.lane }}</b>
            <span class="cd-lane-meta">共 {{ b.cards.length }} 张</span>
            <span v-if="b.unmarked" class="cd-unmarked-badge">待标 {{ b.unmarked }} 张{{ isLaneOpen(b) ? "" : " · 展开" }}</span>
            <span v-else class="cd-all-done">已全标</span>
            <small>自动归拢同一主线下的散卡，免手动合并</small>
          </div>
          <template v-if="isLaneOpen(b)">
            <article v-for="c in b.cards" :key="c.id" class="cd-card" :class="{ unmarked: !c.verdict, yes: c.verdict === 'right', soso: c.verdict === 'soso', no: c.verdict === 'wrong', dimmed: cardFilter === 'all' && !!c.verdict && cardsUnmarked > 0 }">
              <div class="cd-head">
                <span v-if="!c.verdict" class="cd-unmarked-badge">待标</span>
                <b>{{ c.title }}</b>
                <small>{{ md(c.at) }}<template v-if="c.endAt - c.at > 60_000"> ~ {{ md(c.endAt) }}</template></small>
                <span class="et-ctl">
                  <button v-if="!c.task" type="button" class="ev-btn ok" :disabled="going.has(c.id)" @click="cardGo(c.id)">{{ going.has(c.id) ? "在理材料…" : "去办" }}</button>
                  <template v-else>
                    <button type="button" class="ev-btn" @click="openFolder(c.id)"><UiIcon name="folder" :size="12" /> 已交给 {{ c.task.agent }}</button>
                    <button type="button" class="ev-btn" :disabled="auditing.has(`card:${c.id}`)" @click="auditTask('card', c.id)" title="检查任务产出文件并生成检查报告">{{ auditing.has(`card:${c.id}`) ? "复查中…" : "复查产出" }}</button>
                    <button v-if="c.task.newCount" type="button" class="ev-btn ok" @click="cardGo(c.id)">又来了 {{ c.task.newCount }} 样，接着做</button>
                  </template>
                  <button type="button" class="ev-btn" :class="{ ok: c.verdict === 'right' }" @click="cardVerdict(c.id, 'right')">准</button>
                  <button type="button" class="ev-btn" :class="{ chat: c.verdict === 'soso' }" @click="cardVerdict(c.id, 'soso')">一般</button>
                  <button type="button" class="ev-btn" :class="{ on: c.verdict === 'wrong' }" title="几句话不是同一件事，或者材料不对" @click="cardVerdict(c.id, 'wrong')">合错了</button>
                  <button type="button" class="ev-btn" title="这件不是你要做的：收到最下面，不再找材料、不再跟着看" @click="cardAct(c.id, 'not_mine')">不是我的事</button>
                  <select v-if="et.cards.length > 1" class="ev-btn" title="把这张卡并进另一张同一件事的卡" @change="cardMergeInto(c.id, $event)">
                    <option value="">并进…</option>
                    <option v-for="o in et.cards.filter((x) => x.id !== c.id)" :key="o.id" :value="o.id">{{ o.title.slice(0, 16) }}</option>
                  </select>
                </span>
              </div>
              <div v-if="c.task?.report || c.task?.audit" class="td-box">
                <div v-if="c.task.report" class="td-line">
                  <span class="td-badge" :class="`st-${c.task.report.status}`">{{ REPORT_STATUS[c.task.report.status] ?? c.task.report.status }}</span>
                  <span>{{ c.task.report.summary || "（无摘要）" }}</span>
                  <small v-if="c.task.report.produced.length">· 产出 {{ c.task.report.produced.length }} 份</small>
                  <small v-if="c.task.report.ask" class="td-ask">· 待问{{ c.task.report.ask.who ? `（${c.task.report.ask.who}）` : "" }}：{{ c.task.report.ask.text }}</small>
                  <small v-else-if="c.task.report.waiting" class="td-ask">· 等待{{ c.task.report.waiting.who ? ` ${c.task.report.waiting.who}` : "" }}：{{ c.task.report.waiting.reason }}</small>
                </div>
                <div v-if="c.task.audit" class="td-line">
                  <span class="td-badge" :class="`av-${c.task.audit.verdict}`">{{ AUDIT_VERDICT[c.task.audit.verdict] ?? c.task.audit.verdict }}</span>
                  <span>产出 {{ c.task.audit.files.length }} 份 · 未核实数字 {{ c.task.audit.unverifiedNumbers }} · 未核实引号 {{ c.task.audit.unverifiedQuotes }} · 待确认 {{ c.task.audit.todoConfirmCount }}</span>
                  <small v-if="c.task.audit.reviewer">· 复核：{{ c.task.audit.reviewer.name }}{{ c.task.audit.reviewer.distinctFromDoer ? "（异模型）" : "（同家族）" }}</small>
                  <small v-else-if="c.task.audit.skippedModelReason">· {{ c.task.audit.skippedModelReason }}</small>
                </div>
                <details v-if="c.task.audit?.issues.length" class="td-issues">
                  <summary>查看自查问题（{{ c.task.audit.issueCount }} 条<template v-if="c.task.audit.highCount">，高危 {{ c.task.audit.highCount }}</template>）</summary>
                  <div v-for="(iss, idx) in c.task.audit.issues" :key="idx" class="td-issue" :class="`sev-${iss.severity}`">
                    <b>[{{ iss.severity }}] {{ iss.item }}</b>：{{ iss.detail }}
                  </div>
                </details>
              </div>
              <details v-if="c.ticket" class="tk-box">
                <summary>
                  <span class="tk-steps"><span v-for="s in tkSteps" :key="s" class="tk-step" :class="tkClass(c.ticket.step, s)">{{ s }}</span><span v-if="tkEnd(c.ticket.step)" class="tk-step now">{{ c.ticket.step }}</span></span>
                  <span v-if="c.ticket.owner" class="ev-ch">{{ c.ticket.owner === "我" ? "该你" : c.ticket.owner === "它" ? "它在做" : "等对方" }}</span>
                  <small v-if="c.ticket.next">还差：{{ c.ticket.next }}</small>
                </summary>
                <div v-for="(p, i) in c.ticket.proofs" :key="i" class="cd-item" :title="p.ref || ''">
                  <span class="ev-ch">{{ p.step }}</span><span class="cd-text">{{ p.line }}<span class="et-quote">{{ p.at ? md(p.at) : "" }}<template v-if="p.askedAt"> 答（{{ md(p.askedAt) }} 问的）</template> · {{ p.kind }}</span></span>
                </div>
              </details>
              <textarea v-if="!c.task || c.task.newCount" v-model="guideOf[c.id]" class="cd-guide" rows="1" placeholder="想让它怎么做就写在这里，点去办时带上（不写就按它自己的）" />
              <div class="cd-sec">说过的（{{ c.sources.length }}）</div>
              <div v-for="(n, i) in c.timeNotes ?? []" :key="`tn${i}`" class="cd-timenote">提示：{{ n }}</div>
              <div v-for="s in c.sources" :key="s.key" class="cd-item">
                <span class="ev-ch">{{ s.where || "它问的" }}</span><span class="cd-text">{{ s.title }}</span><small>{{ cardSaid[s.said] }}</small>
                <span v-if="s.time" class="cd-time" :title="s.time.words ? `原话里是「${s.time.words}」，按这条说的时候（${md(s.atMs)}）算` : '原话只说了个已经过了的钟点，按第二天猜的'">{{ s.time.text }}<small>{{ s.time.how }}<template v-if="s.time.titleSays"> · 标题写的是「{{ s.time.titleSays }}」</template></small></span>
                <button v-if="c.sources.length > 1" type="button" class="ev-btn" @click="cardAct(c.id, 'split', { key: s.key })">不是这件事</button>
              </div>
              <template v-if="c.files?.length">
                <div class="cd-sec">电脑里的文件（{{ c.files.length }}）<small v-if="c.filesDone"> · 像是已经做好了，点去办会先核对，对得上就不重做</small></div>
                <div v-for="f in c.files" :key="f.path" class="cd-item" :title="f.path">
                  <span class="ev-ch">{{ f.final ? "最终版" : "电脑里" }}</span><span class="cd-text"><b>{{ f.name }}</b><span class="et-quote">{{ md(f.mtime) }} 改的 · {{ dirTail(f.dir) }} · {{ fileWhy[f.where] }}「{{ f.clue }}」</span></span>
                </div>
              </template>
              <template v-if="c.direct">
                <div class="cd-sec">能直接用的材料（{{ c.direct.length }}）<small v-if="c.background"> · 另有 {{ c.background }} 段只是相关，没放上来</small></div>
                <p v-if="!c.direct.length && !c.maybe.length" class="ev-note">没找到能直接用的。</p>
                <div v-for="d in c.direct" :key="d.segId" class="cd-item">
                  <span class="ev-ch">{{ d.where }}</span><span class="cd-text"><b>{{ d.use }}</b><span class="et-quote">{{ md(d.atMs) }}「{{ d.quote }}」</span></span>
                  <button type="button" class="ev-btn" @click="cardAct(c.id, 'drop_material', { segId: d.segId })">这份不对</button>
                </div>
                <template v-if="c.maybe.length">
                  <div class="cd-sec">别的事里的，可能用得上（{{ c.maybe.length }}）</div>
                  <div v-for="d in c.maybe" :key="d.segId" class="cd-item">
                    <span class="ev-ch">{{ d.where }}</span><span class="cd-text"><b>{{ d.use }}</b><span class="et-quote">{{ md(d.atMs) }}「{{ d.quote }}」</span></span>
                    <button type="button" class="ev-btn" @click="cardAct(c.id, 'drop_material', { segId: d.segId })">这份不对</button>
                  </div>
                </template>
                <div v-if="c.removed.length" class="cd-off">已去掉 {{ c.removed.length }} 份：
                  <button v-for="d in c.removed" :key="d.segId" type="button" class="ev-btn" @click="cardAct(c.id, 'keep_material', { segId: d.segId })">恢复「{{ d.quote.slice(0, 12) }}」</button>
                </div>
              </template>
              <p v-else class="ev-note">材料还没找。</p>
            </article>
          </template>
        </div>

        <section v-if="et.notMineCards?.length || et.doneCards?.length || et.hiddenCards" class="at-card ev-foot-card">
          <div v-if="et.notMineCards?.length" class="cd-off">你说不是你的事（{{ et.notMineCards.length }}）：
            <button v-for="n in et.notMineCards" :key="n.id" type="button" class="ev-btn" @click="cardAct(n.id, 'mine')">恢复「{{ n.title.slice(0, 14) }}」</button>
          </div>
          <details v-if="et.doneCards?.length" class="cd-off">
            <summary>已经结了的（{{ et.doneCards.length }}）</summary>
            <span v-for="n in et.doneCards" :key="n.id" class="tk-done">{{ n.title.slice(0, 18) }}<small>{{ n.step }}</small></span>
          </details>
          <p v-if="et.hiddenCards" class="ev-note" style="margin:4px 0 0">另有 {{ et.hiddenCards }} 件不用找材料，或者只问过一次你说了不用，没放上来。</p>
        </section>
      </template>
    </div>

    <!-- Tab 2：提取清单 -->
    <div v-show="evTab === 'todos'" class="at-stack">
      <section class="at-card ev-toolbar-card">
        <div class="at-card-head" style="margin-bottom:8px">
          <div>
            <h3 class="at-card-title"><UiIcon name="list-checks" :size="15" /> 自动提取的待办线索</h3>
            <p class="at-card-desc" style="margin:3px 0 0">每 3 小时自动整理一次聊天与录音，确认后再交给它执行或创建任务文件夹。</p>
          </div>
          <span v-if="et.todos.length" class="at-pill ev-stat-pill">
            <span v-if="etUnmarked" class="cd-unmarked-inline">待标 {{ etUnmarked }}</span>
            <span v-else class="cd-all-done">已全部标记</span>
            · 认 {{ etYes }} · 不认 {{ etNo }} · 共 {{ et.todos.length }}
          </span>
        </div>
        <template v-if="etOpen">
          <div class="ev-bar">
            <label>整理引擎
              <select :value="et.mode" @change="setMode((($event.target as HTMLSelectElement).value) as 'off' | 'local' | 'cloud')">
                <option value="off">关</option><option value="local">本机模型</option><option value="cloud">云端 DeepSeek</option>
              </select>
            </label>
            <small>{{ MODE_NOTE[et.mode] }}</small>
            <button type="button" class="ev-btn" :disabled="et.mode === 'off' || et.running" @click="runNow">{{ et.running ? "在理…" : "现在理一遍" }}</button>
            <small v-if="et.runAt">上次 {{ md(et.runAt) }}</small>
            <small v-if="et.lastError" class="et-err">上次没理成：{{ et.lastError }}</small>
            <button v-if="et.todos.length" type="button" class="ev-btn warn" :class="{ active: etOnlyUnmarked }" @click="etOnlyUnmarked = !etOnlyUnmarked">仅看未标记 ({{ etUnmarked }})</button>
          </div>
          <div v-if="et.agents.length > 1" class="ev-bar" style="margin-bottom:0">
            <label>要交文件的事默认交给
              <select :value="et.deliverAgent" @change="setDeliverAgent((($event.target as HTMLSelectElement).value))">
                <option v-for="a in et.agents" :key="a.id" :value="a.id">{{ a.name }}</option>
              </select>
            </label>
            <small>查一下就够的事不用它：桌宠自己查、说给你听，不建文件夹</small>
          </div>
        </template>
      </section>

      <template v-if="etOpen">
        <section v-if="!et.todos.length" class="at-card">
          <p class="at-empty">{{ et.mode === "off" ? "打开整理引擎以后，第一遍会整理过去一天的线索。" : "还没有理出来的条目。" }}</p>
        </section>
        <section v-else-if="!shownTodos.length" class="at-card">
          <p class="at-empty">
            当前没有未标记条目。
            <button type="button" class="ev-btn" style="margin-left:8px" @click="etOnlyUnmarked = false">看全部 ({{ et.todos.length }})</button>
          </p>
        </section>

        <article v-for="t in shownTodos" :key="t.id" class="et-row" :class="{ unmarked: !t.verdict, yes: t.verdict === 'yes', no: t.verdict === 'no', dimmed: !etOnlyUnmarked && !!t.verdict && etUnmarked > 0 }">
          <div class="ev-meta"><span class="ev-time">{{ md(t.endAt) }}</span><span class="ev-ch">{{ t.where }}</span></div>
          <div class="et-main">
            <div>
              <span v-if="!t.verdict" class="cd-unmarked-badge">待标</span><b>{{ t.userTodo }}</b><span v-if="t.appTask" class="et-app">它能帮：{{ t.appTask }}<small class="et-kind">{{ t.kind === "quick" ? "查一下就够" : `要交文件${t.files ? `：${t.files}` : ""}` }}</small></span>
              <p v-if="t.quote" class="et-quote">「{{ t.quote }}」</p>
              <div v-if="t.done" class="et-done">看起来你已经办了（{{ md(t.done.at) }}）：「{{ t.done.line }}」</div>
              <div v-if="t.task && !t.task.folder" class="et-task">查过了（{{ md(t.task.at) }}），结果在桌宠的回话里</div>
              <div v-else-if="t.task" class="et-task">已交给 {{ t.task.agent }}（{{ md(t.task.at) }}）<button type="button" class="ev-btn" @click="openFolder(t.id)"><UiIcon name="folder" :size="12" /> 打开任务文件夹</button>
                <button type="button" class="ev-btn" @click="send({ type: 'get_event_todos' })">刷新核对</button>
                <button type="button" class="ev-btn" :disabled="auditing.has(`event_todo:${t.id}`)" @click="auditTask('event_todo', t.id)" title="检查任务产出文件并生成检查报告">{{ auditing.has(`event_todo:${t.id}`) ? "复查中…" : "复查产出" }}</button></div>
              <div v-if="t.task?.report || t.task?.audit" class="td-box">
                <div v-if="t.task.report" class="td-line">
                  <span class="td-badge" :class="`st-${t.task.report.status}`">{{ REPORT_STATUS[t.task.report.status] ?? t.task.report.status }}</span>
                  <span>{{ t.task.report.summary || "（无摘要）" }}</span>
                  <small v-if="t.task.report.ask" class="td-ask">· 待问{{ t.task.report.ask.who ? `（${t.task.report.ask.who}）` : "" }}：{{ t.task.report.ask.text }}</small>
                </div>
                <div v-if="t.task.audit" class="td-line">
                  <span class="td-badge" :class="`av-${t.task.audit.verdict}`">{{ AUDIT_VERDICT[t.task.audit.verdict] ?? t.task.audit.verdict }}</span>
                  <span>产出 {{ t.task.audit.files.length }} 份 · 未核实数字 {{ t.task.audit.unverifiedNumbers }} · 未核实引号 {{ t.task.audit.unverifiedQuotes }} · 待确认 {{ t.task.audit.todoConfirmCount }}</span>
                </div>
                <details v-if="t.task.audit?.issues.length" class="td-issues">
                  <summary>查看自查问题（{{ t.task.audit.issueCount }} 条<template v-if="t.task.audit.highCount">，高危 {{ t.task.audit.highCount }}</template>）</summary>
                  <div v-for="(iss, idx) in t.task.audit.issues" :key="idx" class="td-issue" :class="`sev-${iss.severity}`">
                    <b>[{{ iss.severity }}] {{ iss.item }}</b>：{{ iss.detail }}
                  </div>
                </details>
              </div>
              <div v-if="t.task && t.check" class="et-check" :class="{ bad: t.check.quotes.missing.length || t.check.numbers.missing.length }">
                核对 {{ t.check.files }} 份产出：引号里的话 {{ t.check.quotes.total - t.check.quotes.missing.length }}/{{ t.check.quotes.total }}、数字 {{ t.check.numbers.total - t.check.numbers.missing.length }}/{{ t.check.numbers.total }} 在素材里找得到
                <template v-if="t.check.quotes.missing.length || t.check.numbers.missing.length">；找不到出处的：{{ [...t.check.quotes.missing.map((q) => `「${q}」`), ...t.check.numbers.missing].slice(0, 8).join("、") }}</template>
              </div>
              <div v-else-if="t.task?.folder" class="et-check">还没有产出（做完了点「刷新核对」；Word / Excel 这类文件现在只核文字类的）</div>
              <div v-if="t.task?.asks?.length" class="et-asks">
                <div class="et-asks-head">待补充信息</div>
                <div v-for="(a, k) in t.task.asks" :key="k" class="et-ask" :class="a.status">
                  <span>{{ a.text }}<small v-if="a.who"> · 要找：{{ a.who }}</small></span>
                  <template v-if="a.status === 'open'">
                    <input v-model="askDraft[`${t.id}#${k}`]" placeholder="补一句（会写进素材清单，算出处）" @keyup.enter="askAct(t.id, k, 'answer')" />
                    <button type="button" class="ev-btn ok" @click="askAct(t.id, k, 'answer')">补上</button>
                    <button type="button" class="ev-btn" @click="askAct(t.id, k, 'skip')">不用了</button>
                    <button type="button" class="ev-btn" :disabled="!!a.todoId" @click="askAct(t.id, k, 'todo')">{{ a.todoId ? "已记进待办" : "记进待办" }}</button>
                  </template>
                  <small v-else-if="a.status === 'answered'">✓ 补了：{{ a.answer }}</small>
                  <small v-else>不用补</small>
                </div>
                <div v-if="t.task.asks.some((a) => a.status === 'answered')" class="et-task">
                  <button type="button" class="ev-btn ok" @click="continueTask(t.id)">接着做</button>
                  <small>把你补的交给{{ t.task.agent }}，在同一个文件夹里把能补的【待确认】换掉</small>
                </div>
              </div>
              <div v-else-if="t.verdict === 'yes' && t.appTask && !t.task && t.kind === 'quick'" class="et-task">
                <button type="button" class="ev-btn ok" @click="runTask(t.id)">让它查一下</button>
                <small>不建文件夹：桌宠自己搜「{{ t.query || t.appTask }}」，说给你听</small>
              </div>
              <div v-else-if="t.verdict === 'yes' && t.appTask && !t.task" class="et-task">
                <select v-if="et.agents.length > 1" :value="agentOf[t.id] ?? et.deliverAgent" @change="agentOf[t.id] = (($event.target as HTMLSelectElement).value)"><option v-for="a in et.agents" :key="a.id" :value="a.id">{{ a.name }}</option></select>
                <button type="button" class="ev-btn ok" @click="runTask(t.id)">让它先做</button>
                <small>建一个任务文件夹（任务书 / 素材文件夹 / 交接 / 产出），交给{{ agentName(agentOf[t.id]) }}去做</small>
              </div>
            </div>
            <div class="et-ctl">
              <button type="button" class="ev-btn" :class="{ ok: t.verdict === 'yes' }" @click="verdict(t.id, 'yes')">是我要做的</button>
              <button type="button" class="ev-btn" :class="{ on: t.verdict === 'no' }" @click="verdict(t.id, 'no')">不是</button>
            </div>
          </div>
        </article>
      </template>
    </div>

    <!-- Tab 3：片段标注 -->
    <div v-show="evTab === 'segments'" class="at-stack">
      <section class="at-card ev-toolbar-card">
        <div class="at-card-head" style="margin-bottom:8px">
          <div>
            <h3 class="at-card-title"><UiIcon name="tag" :size="15" /> 原始片段标注</h3>
            <p class="at-card-desc" style="margin:3px 0 0">把最近几天的片段标上事件名（同名 = 同一件事），作为它归并事件的本地校准样本。</p>
          </div>
          <span class="at-pill ev-progress">
            {{ doneCount }} / {{ segs.length }}
            <small v-if="unrelatedCount || chitchatCount">（<template v-if="unrelatedCount">无关 {{ unrelatedCount }}</template><template v-if="unrelatedCount && chitchatCount"> · </template><template v-if="chitchatCount">闲聊 {{ chitchatCount }}</template>）</small>
          </span>
        </div>
        <div class="ev-bar" style="margin-bottom:0">
          <label>过去 <select v-model.number="days" @change="refresh"><option :value="3">3</option><option :value="7">7</option><option :value="14">14</option></select> 天</label>
          <label class="ev-chk"><input v-model="onlyTodo" type="checkbox" /> 只看没标的</label>
          <select v-model="chan"><option value="">全部来源</option><option v-for="c in channels" :key="c" :value="c">{{ CH[c] ?? c }}</option></select>
          <small>回车 = 存好并跳下一段；「同上」= 归入上一段事件</small>
        </div>
      </section>

      <datalist id="ev-names"><option v-for="n in eventNames" :key="n" :value="n" /></datalist>

      <div class="ev-body">
        <div class="ev-list">
          <section v-if="!loaded" class="at-card">
            <p class="at-empty">{{ connected ? "读取中…（第一次会从见闻库整理片段，要几秒）" : "大脑还没连上" }}</p>
          </section>
          <section v-else-if="!segs.length" class="at-card">
            <p class="at-empty">这几天没有可标的片段（见闻库是空的，或者都是看视频那类）。</p>
          </section>
          <template v-for="d in byDay" :key="d.day">
            <h3 class="ev-day">{{ d.day }}</h3>
            <div v-for="s in d.items" :key="s.id" class="ev-row" :class="{ done: !!lab.segs[s.id]?.event, off: lab.segs[s.id]?.unrelated, chit: lab.segs[s.id]?.chitchat }">
              <div class="ev-meta">
                <span class="ev-time">{{ hm(s.at) }}<template v-if="s.endAt - s.at > 90_000">–{{ hm(s.endAt) }}</template></span>
                <span class="ev-ch">{{ CH[s.channel] ?? s.channel }}</span>
                <span class="ev-label">{{ s.label }}</span>
                <span v-for="p in s.people.slice(0, 5)" :key="p.who" class="ev-person" :class="{ said: p.role === '说话' }">{{ p.who }}</span>
              </div>
              <p class="ev-gist" :class="{ full: open.has(s.id) }" @click="toggle(s.id)">{{ s.gist }}</p>
              <div class="ev-ctl">
                <input :id="`ev-in-${s.id}`" :value="evOf(s.id)" list="ev-names" maxlength="30" placeholder="属于哪件事（起个名）"
                       :disabled="notEvent(s.id)" @input="draft[s.id] = ($event.target as HTMLInputElement).value"
                       @keyup.enter="saveEvent(s, ($event.target as HTMLInputElement).value, true)" @blur="draft[s.id] !== undefined && saveEvent(s, draft[s.id])" />
                <button type="button" class="ev-btn" :disabled="notEvent(s.id)" @click="sameAsAbove(s)">同上</button>
                <button type="button" class="ev-btn" :class="{ chat: lab.segs[s.id]?.chitchat }" @click="chitchat(s)">{{ lab.segs[s.id]?.chitchat ? "已标闲聊" : "闲聊" }}</button>
                <button type="button" class="ev-btn" :class="{ on: lab.segs[s.id]?.unrelated }" @click="unrelated(s)">{{ lab.segs[s.id]?.unrelated ? "已标无关" : "无关" }}</button>
              </div>
            </div>
          </template>
        </div>

        <aside class="at-card ev-events">
          <div class="at-card-head" style="margin-bottom:8px">
            <h3 class="at-card-title"><UiIcon name="tag" :size="14" /> 已建事件</h3>
            <span class="at-pill">{{ eventNames.length }}</span>
          </div>
          <p v-if="!eventNames.length" class="ev-note">还没有。在左边给片段起个事件名就会出现在这里。</p>
          <div v-for="n in eventNames" :key="n" class="ev-event">
            <div class="ev-event-head"><b>{{ n }}</b><small>{{ segCount(n) }} 段</small></div>
            <template v-if="notes[n]">
              <input v-model="notes[n].userTodo" placeholder="你要做什么（没有就空着）" @blur="saveNote(n)" @keyup.enter="saveNote(n)" />
              <input v-model="notes[n].appTask" placeholder="它能帮什么（没有就空着）" @blur="saveNote(n)" @keyup.enter="saveNote(n)" />
              <input v-model="notes[n].rename" placeholder="改名（回车）" @keyup.enter="saveNote(n)" />
            </template>
          </div>
        </aside>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ev-page { color: var(--text-primary); }
.ev-toolbar-card { padding: 16px 18px; }
.ev-foot-card { padding: 14px 18px; }
.ev-stat-pill { font-variant-numeric: tabular-nums; }
.ev-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--status-warn); margin-left: 2px; }
.ev-progress { font-variant-numeric: tabular-nums; color: var(--status-ok); }
.ev-progress small { color: var(--text-muted); font-size: .72rem; }
.ev-bar { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; font-size: .78rem; color: var(--text-secondary); margin-bottom: 10px; }
.ev-bar small { color: var(--text-muted); }
.ev-bar select { background: var(--bg-input); color: var(--text-primary); border: 1px solid var(--border-subtle); border-radius: 8px; padding: 4px 8px; font: inherit; }
.ev-chk { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; user-select: none; }
.ev-body { display: grid; grid-template-columns: minmax(0, 1fr) 310px; gap: 16px; align-items: start; }
.ev-list { min-width: 0; }
.ev-note { color: var(--text-muted); font-size: .8rem; margin: 4px 0; }
.ev-day { margin: 14px 0 8px; font-size: .78rem; color: var(--accent); font-weight: 600; letter-spacing: .04em; }
.ev-day:first-child { margin-top: 0; }
.ev-row { border: 1px solid var(--border-subtle); background: var(--bg-surface); border-radius: 12px; padding: 12px 14px; margin-bottom: 10px; transition: border-color .15s ease; }
.ev-row.done { border-color: color-mix(in srgb, var(--status-ok) 36%, transparent); }
.ev-row.off { opacity: .5; }
.ev-row.chit { opacity: .68; border-color: var(--accent-border); }
.ev-meta { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: .72rem; color: var(--text-muted); }
.ev-time { color: var(--text-secondary); font-variant-numeric: tabular-nums; }
.ev-ch { padding: 1px 7px; border-radius: 6px; background: var(--accent-soft); color: var(--accent); font-size: .72rem; }
.ev-label { color: var(--text-secondary); max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ev-person { padding: 1px 6px; border-radius: 6px; background: var(--bg-elevated); color: var(--text-secondary); }
.ev-person.said { background: var(--accent-soft); color: var(--accent); }
.ev-gist { margin: 7px 0; font-size: .83rem; color: var(--text-primary); line-height: 1.58; cursor: pointer; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; word-break: break-all; }
.ev-gist.full { display: block; }
.ev-ctl { display: flex; gap: 6px; }
.ev-ctl input { flex: 1; min-width: 0; border: 1px solid var(--border-subtle); border-radius: 8px; background: var(--bg-input); color: var(--text-primary); padding: 5px 10px; font: inherit; font-size: .78rem; }
.ev-btn {
  display: inline-flex; align-items: center; gap: 5px;
  border: 1px solid var(--border-subtle); background: var(--bg-elevated); color: var(--text-primary);
  cursor: pointer; font: inherit; padding: 5px 11px; border-radius: 8px; font-size: .75rem;
  white-space: nowrap; transition: all .14s ease;
}
.ev-btn:hover:not(:disabled) { border-color: var(--accent-border); background: var(--bg-hover); }
.ev-btn:disabled { opacity: .45; cursor: default; }
.ev-btn.primary { background: var(--cta-bg); color: var(--cta-ink); border-color: transparent; font-weight: 600; }
.ev-btn.primary:hover:not(:disabled) { filter: brightness(1.06); background: var(--cta-bg); border-color: transparent; }
.ev-btn.on { background: color-mix(in srgb, var(--status-err) 14%, transparent); border-color: color-mix(in srgb, var(--status-err) 35%, transparent); color: var(--status-err); }
.ev-btn.chat { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent); }
.ev-btn.ok { background: color-mix(in srgb, var(--status-ok) 16%, transparent); border-color: color-mix(in srgb, var(--status-ok) 36%, transparent); color: var(--status-ok); }
.ev-btn.active { border-color: var(--accent-border); background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.ev-btn.warn { border-color: color-mix(in srgb, var(--status-warn) 38%, transparent); color: var(--status-warn); }
.ev-btn.warn.active { border-color: var(--status-warn); background: color-mix(in srgb, var(--status-warn) 18%, transparent); color: var(--status-warn); }
.cd-filter-bar { gap: 8px; }
.cd-lane-toggle { margin-left: auto; display: inline-flex; align-items: center; gap: 5px; cursor: pointer; user-select: none; color: var(--text-secondary); }
.cd-unmarked-inline { color: var(--status-warn); font-weight: 600; }
.cd-all-done { color: var(--status-ok); font-size: .74rem; }
.cd-unmarked-badge { display: inline-block; padding: 1px 7px; margin-right: 6px; border-radius: 999px; background: color-mix(in srgb, var(--status-warn) 16%, transparent); border: 1px solid color-mix(in srgb, var(--status-warn) 38%, transparent); color: var(--status-warn); font-size: .68rem; font-weight: 600; vertical-align: baseline; }
.cd-lane { border: 1px solid var(--border-subtle); border-radius: 14px; background: var(--bg-surface); overflow: hidden; }
.cd-lane.has-unmarked { border-color: color-mix(in srgb, var(--status-warn) 38%, transparent); border-left: 3px solid var(--status-warn); }
.cd-lane-head { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding: 11px 16px; cursor: pointer; user-select: none; font-size: .84rem; color: var(--text-primary); }
.cd-lane-head:hover { background: var(--bg-hover); }
.cd-lane-arrow { color: var(--accent); width: 12px; text-align: center; }
.cd-lane-meta { font-size: .74rem; color: var(--text-secondary); }
.cd-lane-head small { color: var(--text-muted); font-size: .72rem; margin-left: auto; }
.cd-lane .cd-card { margin: 0 12px 12px; background: var(--bg-elevated); }
.et-err { color: var(--status-err); }
.cd-line { font-size: .76rem; }
.cd-card { border: 1px solid var(--border-subtle); background: var(--bg-surface); border-radius: 14px; padding: 15px 18px; font-size: .82rem; color: var(--text-primary); transition: opacity .15s ease, border-color .15s ease; }
.cd-card.unmarked { border-color: color-mix(in srgb, var(--status-warn) 42%, transparent); border-left: 3px solid var(--status-warn); }
.cd-card.yes { border-color: color-mix(in srgb, var(--status-ok) 36%, transparent); }
.cd-card.soso { border-color: var(--accent-border); }
.cd-card.no { opacity: .52; }
.cd-card.dimmed:not(.no) { opacity: .76; }
.cd-guide { display: block; width: 100%; box-sizing: border-box; margin-top: 10px; border: 1px solid var(--border-subtle); border-radius: 9px; background: var(--bg-input); color: var(--text-primary); padding: 7px 11px; font: inherit; font-size: .79rem; resize: vertical; }
.cd-head { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.cd-head b { font-size: .92rem; color: var(--text-primary); }
.cd-head small { color: var(--text-muted); flex: 1; min-width: 120px; font-variant-numeric: tabular-nums; }
.cd-sec { margin-top: 10px; font-size: .74rem; color: var(--accent); font-weight: 600; }
.cd-sec small { color: var(--text-muted); font-weight: 400; }
.tk-box { margin-top: 8px; }
.tk-box summary { cursor: pointer; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: .74rem; list-style: none; }
.tk-box summary small { color: var(--text-muted); }
.tk-steps { display: inline-flex; flex-wrap: wrap; gap: 3px; }
.tk-step { padding: 1px 7px; border-radius: 999px; color: var(--text-muted); background: var(--bg-elevated); }
.tk-step.past { color: var(--accent); }
.tk-done { display: inline-block; margin: 2px 8px 2px 0; }
.tk-done small { margin-left: 4px; color: var(--text-muted); }
.tk-step.now { color: var(--cta-ink); background: var(--cta-bg); font-weight: 600; }
.cd-item { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; padding: 4px 0; }
.cd-item > small { color: var(--text-muted); font-size: .72rem; }
.cd-time { font-size: .74rem; color: var(--accent); display: inline-flex; gap: 4px; align-items: baseline; font-variant-numeric: tabular-nums; }
.cd-time small { color: var(--text-muted); font-size: .7rem; }
.cd-timenote { font-size: .74rem; color: var(--status-warn); padding: 2px 0; }
.cd-text { flex: 1 1 240px; min-width: 0; word-break: break-all; }
.cd-text b { font-weight: 500; }
.cd-text .et-quote { display: block; margin: 0; }
.cd-off { margin-top: 5px; display: flex; gap: 6px; align-items: center; flex-wrap: wrap; font-size: .74rem; color: var(--text-muted); }
.et-row { border: 1px solid var(--border-subtle); background: var(--bg-surface); border-radius: 14px; padding: 13px 16px; transition: opacity .15s ease; }
.et-row.unmarked { border-color: color-mix(in srgb, var(--status-warn) 42%, transparent); border-left: 3px solid var(--status-warn); }
.et-row.yes { border-color: color-mix(in srgb, var(--status-ok) 36%, transparent); }
.et-row.no { opacity: .52; }
.et-row.dimmed:not(.no) { opacity: .76; }
.et-main { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; font-size: .83rem; color: var(--text-primary); margin-top: 6px; }
.et-app { margin-left: 10px; color: var(--accent); font-size: .76rem; }
.et-kind { margin-left: 6px; padding: 1px 6px; border-radius: 6px; background: var(--accent-soft); color: var(--accent); font-size: .7rem; }
.et-quote { margin: 4px 0 0; color: var(--text-muted); font-size: .74rem; word-break: break-all; }
.et-done { margin: 4px 0 0; color: var(--status-ok); font-size: .76rem; word-break: break-all; }
.et-ctl { display: flex; gap: 6px; flex: none; flex-wrap: wrap; }
.et-task { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 7px; font-size: .76rem; color: var(--status-ok); }
.et-task small { color: var(--text-muted); }
.et-check { margin-top: 5px; font-size: .74rem; color: var(--status-ok); }
.et-check.bad { color: var(--status-warn); }
.td-box { margin-top: 8px; padding: 9px 12px; border-radius: 10px; background: var(--bg-elevated); border: 1px solid var(--border-subtle); font-size: .75rem; display: flex; flex-direction: column; gap: 5px; }
.td-line { display: flex; flex-wrap: wrap; gap: 6px; align-items: baseline; color: var(--text-secondary); }
.td-line small { color: var(--text-muted); }
.td-ask { color: var(--status-warn) !important; }
.td-badge { padding: 1px 7px; border-radius: 999px; font-weight: 600; font-size: .68rem; background: var(--bg-surface); }
.td-badge.st-done, .td-badge.av-pass { background: color-mix(in srgb, var(--status-ok) 18%, transparent); color: var(--status-ok); }
.td-badge.st-need_input, .td-badge.st-waiting_external, .td-badge.av-needs_fix { background: color-mix(in srgb, var(--status-warn) 18%, transparent); color: var(--status-warn); }
.td-badge.st-blocked, .td-badge.st-failed { background: color-mix(in srgb, var(--status-err) 18%, transparent); color: var(--status-err); }
.td-issues { margin-top: 3px; color: var(--text-secondary); }
.td-issues summary { cursor: pointer; color: var(--status-warn); }
.td-issue { margin: 2px 0 0 8px; word-break: break-all; }
.td-issue.sev-high b { color: var(--status-err); }
.td-issue.sev-medium b { color: var(--status-warn); }
.et-asks { margin-top: 8px; border-left: 2px solid var(--accent-border); padding-left: 10px; }
.et-asks-head { font-size: .74rem; color: var(--accent); margin-bottom: 4px; font-weight: 500; }
.et-ask { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; font-size: .76rem; color: var(--text-primary); padding: 4px 0; }
.et-ask > span { flex: 1 1 220px; min-width: 0; }
.et-ask small { color: var(--text-muted); }
.et-ask.answered > span, .et-ask.skipped > span { color: var(--text-muted); }
.et-ask input { flex: 1 1 180px; min-width: 120px; border: 1px solid var(--border-subtle); border-radius: 7px; background: var(--bg-input); color: var(--text-primary); padding: 4px 8px; font: inherit; font-size: .75rem; }
.et-task select { background: var(--bg-input); color: var(--text-primary); border: 1px solid var(--border-subtle); border-radius: 7px; padding: 3px 7px; font: inherit; }
.ev-events { position: sticky; top: 12px; max-height: calc(100vh - 140px); overflow: auto; padding: 14px 16px; }
.ev-event { border-top: 1px solid var(--border-subtle); padding: 9px 0; display: flex; flex-direction: column; gap: 6px; }
.ev-event-head { display: flex; justify-content: space-between; font-size: .82rem; color: var(--text-primary); }
.ev-event-head small { color: var(--text-muted); }
.ev-event input { border: 1px solid var(--border-subtle); border-radius: 7px; background: var(--bg-input); color: var(--text-primary); padding: 5px 8px; font: inherit; font-size: .76rem; }
@media (max-width: 900px) { .ev-body { grid-template-columns: 1fr; } .ev-events { position: static; max-height: none; } }
</style>
