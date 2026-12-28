<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import { appMdHm } from "../utils/time";

interface SmartWatcherView {
  id: string;
  kind: "stock" | "ticket_sale" | "price_drop";
  title: string;
  rawText: string;
  state: "active" | "triggered" | "fulfilled" | "stopped";
  createdAt: number;
  updatedAt: number;
  stopWhy?: string;
  stock?: {
    symbol: string;
    displayName: string;
    metric: "change_pct" | "price";
    comparator: "gte" | "lte" | "abs_gte";
    threshold: number;
    lastPrice?: number;
    lastChangePct?: number;
  };
  ticket?: {
    label: string;
    travelDateIso?: string;
    saleOpenLabel?: string;
    destination?: string;
    autoCreated?: boolean;
    confirmedTrip?: { summary: string; carrierCode?: string; source: string };
  };
  priceDrop?: {
    productName: string;
    targetPrice: number;
    currency: "CNY" | "USD";
    lastPrice?: number;
  };
  alerts: Array<{ at: number; message: string; source: string }>;
}

interface GoalPlanStepView {
  id: string;
  order: number;
  title: string;
  phaseLabel: string;
  status: "pending" | "active" | "done" | "skipped";
  doneReason?: string;
  linkedWatchId?: string;
}

interface LifeGoalPlanView {
  id: string;
  title: string;
  category: string;
  rawGoal: string;
  targetDateIso?: string;
  state: "active" | "completed" | "paused" | "archived";
  steps: GoalPlanStepView[];
  updatedAt: number;
}

const API = `http://127.0.0.1:${BRAIN_PORT}`;
const openCard = ref(true);
const subTab = ref<"watchers" | "goals">("watchers");

const watchers = ref<SmartWatcherView[]>([]);
const watchersPrivacy = ref(false);
const watcherInput = ref("");
const watcherBusy = ref(false);
const watcherHint = ref("");

const goalPlans = ref<LifeGoalPlanView[]>([]);
const goalsPrivacy = ref(false);
const goalInput = ref("");
const goalBusy = ref(false);
const goalHint = ref("");

const activeWatchers = computed(() => watchers.value.filter((w) => w.state === "active" || w.state === "triggered"));
const archivedWatchers = computed(() => watchers.value.filter((w) => w.state === "fulfilled" || w.state === "stopped"));
const activeGoals = computed(() => goalPlans.value.filter((p) => p.state === "active"));
const archivedGoals = computed(() => goalPlans.value.filter((p) => p.state !== "active"));

const KIND_LABELS: Record<SmartWatcherView["kind"], string> = {
  stock: "行情",
  ticket_sale: "车票/开售",
  price_drop: "降价",
};

const CAT_LABELS: Record<string, string> = {
  travel: "出行",
  fitness: "健身",
  study_exam: "备考",
  project_prep: "筹备",
  life_event: "生活",
  custom: "计划",
};

function watcherDetailLine(w: SmartWatcherView): string {
  if (w.kind === "stock" && w.stock) {
    const cmp = w.stock.comparator === "lte" ? "≤" : w.stock.comparator === "abs_gte" ? "波动≥" : "≥";
    const unit = w.stock.metric === "change_pct" ? "%" : "";
    const cur = typeof w.stock.lastPrice === "number"
      ? ` · 现价 ${w.stock.lastPrice}${typeof w.stock.lastChangePct === "number" ? ` (${w.stock.lastChangePct >= 0 ? "+" : ""}${w.stock.lastChangePct.toFixed(2)}%)` : ""}`
      : "";
    return `${w.stock.displayName} ${cmp}${w.stock.threshold}${unit}${cur}`;
  }
  if (w.kind === "ticket_sale" && w.ticket) {
    if (w.ticket.confirmedTrip) return `已完成：${w.ticket.confirmedTrip.summary}`;
    const parts: string[] = [];
    if (w.ticket.travelDateIso) parts.push(`出行 ${w.ticket.travelDateIso}`);
    if (w.ticket.saleOpenLabel) parts.push(`开售 ${w.ticket.saleOpenLabel}`);
    if (w.ticket.autoCreated) parts.push("根据放假通知自动添加");
    return parts.join(" · ") || w.ticket.label;
  }
  if (w.kind === "price_drop" && w.priceDrop) {
    const curSym = w.priceDrop.currency === "USD" ? "$" : "¥";
    const cur = typeof w.priceDrop.lastPrice === "number" ? ` · 最近 ${curSym}${w.priceDrop.lastPrice}` : "";
    return `${w.priceDrop.productName} 目标 ≤${curSym}${w.priceDrop.targetPrice}${cur}`;
  }
  return w.rawText;
}

async function refreshWatchers() {
  try {
    const r = await fetch(`${API}/api/smart-watchers`);
    const d = (await r.json()) as { ok?: boolean; privacyMasked?: boolean; watchers?: SmartWatcherView[] };
    if (d.ok) {
      watchersPrivacy.value = Boolean(d.privacyMasked);
      watchers.value = Array.isArray(d.watchers) ? d.watchers : [];
    }
  } catch {  }
}

async function addWatcher() {
  const text = watcherInput.value.trim();
  if (!text) return;
  watcherBusy.value = true;
  watcherHint.value = "";
  try {
    const r = await fetch(`${API}/api/smart-watchers`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    const d = (await r.json()) as { ok?: boolean; error?: string; watcher?: SmartWatcherView };
    if (d.ok) {
      watcherInput.value = "";
      watcherHint.value = `已添加提醒「${d.watcher?.title || text.slice(0, 18)}」`;
      await refreshWatchers();
      setTimeout(() => { watcherHint.value = ""; }, 2400);
    } else {
      watcherHint.value = d.error || "未能识别盯守意图";
    }
  } catch {
    watcherHint.value = "请求失败，请确认大脑在线";
  } finally {
    watcherBusy.value = false;
  }
}

async function stopWatcher(id: string) {
  try {
    await fetch(`${API}/api/smart-watchers/${encodeURIComponent(id)}/stop`, { method: "POST" });
    await refreshWatchers();
  } catch {  }
}

async function fulfillWatcher(id: string) {
  try {
    await fetch(`${API}/api/smart-watchers/${encodeURIComponent(id)}/fulfill`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ summary: "控制台手动确认已购票/已完成" }),
    });
    await refreshWatchers();
  } catch {  }
}

async function refreshGoals() {
  try {
    const r = await fetch(`${API}/api/life-goals`);
    const d = (await r.json()) as { ok?: boolean; privacyMasked?: boolean; plans?: LifeGoalPlanView[] };
    if (d.ok) {
      goalsPrivacy.value = Boolean(d.privacyMasked);
      goalPlans.value = Array.isArray(d.plans) ? d.plans : [];
    }
  } catch {  }
}

async function addGoalPlan() {
  const goal = goalInput.value.trim();
  if (goal.length < 3) return;
  goalBusy.value = true;
  goalHint.value = "";
  try {
    const r = await fetch(`${API}/api/life-goals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ goal }),
    });
    const d = (await r.json()) as { ok?: boolean; error?: string; plan?: LifeGoalPlanView; linkedTicketWatchId?: string };
    if (d.ok) {
      goalInput.value = "";
      goalHint.value = d.linkedTicketWatchId
        ? `已拆解「${d.plan?.title}」，并联动预挂了车票盯守`
        : `已拆解「${d.plan?.title}」（${d.plan?.steps.length ?? 0} 步）`;
      await Promise.all([refreshGoals(), refreshWatchers()]);
      setTimeout(() => { goalHint.value = ""; }, 2800);
    } else {
      goalHint.value = d.error || "创建失败";
    }
  } catch {
    goalHint.value = "请求失败，请确认大脑在线";
  } finally {
    goalBusy.value = false;
  }
}

async function toggleStepStatus(plan: LifeGoalPlanView, step: GoalPlanStepView) {
  const nextStatus = step.status === "done" ? "active" : "done";
  try {
    await fetch(
      `${API}/api/life-goals/${encodeURIComponent(plan.id)}/steps/${encodeURIComponent(step.id)}/status`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus, reason: "控制台勾选" }),
      },
    );
    await refreshGoals();
  } catch {  }
}

async function archiveGoal(planId: string) {
  try {
    await fetch(`${API}/api/life-goals/${encodeURIComponent(planId)}/archive`, { method: "POST" });
    await refreshGoals();
  } catch {  }
}

function goalProgressText(plan: LifeGoalPlanView): string {
  const done = plan.steps.filter((s) => s.status === "done" || s.status === "skipped").length;
  return `${done}/${plan.steps.length}`;
}

onMounted(() => {
  void Promise.all([refreshWatchers(), refreshGoals()]);
});
</script>

<template>
  <section class="swg-card">
    <button type="button" class="swg-head" @click="openCard = !openCard">
      <span class="swg-title">
        智能盯守与多步目标
        <em>{{ activeWatchers.length + activeGoals.length }}</em>
      </span>
      <span class="swg-chevron">{{ openCard ? "−" : "+" }}</span>
    </button>

    <div v-if="openCard" class="swg-body">
      <div class="swg-seg">
        <button type="button" :class="{ on: subTab === 'watchers' }" @click="subTab = 'watchers'">
          行情 / 车票 / 降价 <em>{{ activeWatchers.length }}</em>
        </button>
        <button type="button" :class="{ on: subTab === 'goals' }" @click="subTab = 'goals'">
          多步生活目标 <em>{{ activeGoals.length }}</em>
        </button>
      </div>

      <template v-if="subTab === 'watchers'">
        <div v-if="watchersPrivacy" class="swg-muted">隐私模式已开启，智能盯守已暂停展示与轮询。</div>
        <template v-else>
          <div class="swg-add-row">
            <input
              v-model="watcherInput"
              class="swg-input"
              placeholder="如：茅台涨超3% / 24号回家车票 / 耳机降到1800以下"
              @keyup.enter="addWatcher"
            />
            <button type="button" class="swg-cta" :disabled="watcherBusy || !watcherInput.trim()" @click="addWatcher">
              {{ watcherBusy ? "…" : "添加盯守" }}
            </button>
          </div>
          <div v-if="watcherHint" class="swg-hint">{{ watcherHint }}</div>

          <div v-if="!activeWatchers.length" class="swg-muted">
            暂无进行中的行情/车票/降价盯守。收到放假通知也会自动预挂车票盯守，买完票自动销盯。
          </div>

          <div v-for="w in activeWatchers" :key="w.id" class="swg-item">
            <div class="swg-item-top">
              <span class="swg-name">
                <span class="swg-badge" :class="w.state === 'triggered' ? 'warn' : 'accent'">{{ KIND_LABELS[w.kind] }}</span>
                {{ w.title }}
              </span>
              <span class="swg-acts">
                <button v-if="w.kind === 'ticket_sale'" type="button" class="swg-link" @click="fulfillWatcher(w.id)">已购票</button>
                <button type="button" class="swg-link" @click="stopWatcher(w.id)">停盯</button>
              </span>
            </div>
            <div class="swg-sub">{{ watcherDetailLine(w) }}</div>
            <div v-if="w.alerts.length" class="swg-alert">
              <span>{{ appMdHm(w.alerts[w.alerts.length - 1].at) }}</span>
              {{ w.alerts[w.alerts.length - 1].message }}
            </div>
          </div>

          <details v-if="archivedWatchers.length" class="swg-details">
            <summary>已完成 / 已停止（{{ archivedWatchers.length }}）</summary>
            <div v-for="w in archivedWatchers.slice(0, 8)" :key="w.id" class="swg-item ended">
              <div class="swg-item-top">
                <span class="swg-name">{{ w.title }}</span>
                <span class="swg-badge" :class="w.state === 'fulfilled' ? 'ok' : ''">{{ w.state === "fulfilled" ? "已完成" : "已停" }}</span>
              </div>
              <div class="swg-sub">{{ w.stopWhy || watcherDetailLine(w) }}</div>
            </div>
          </details>
        </template>
      </template>

      <!-- 子页 B：多步生活目标编排（Goal-to-Plan） -->
      <template v-else>
        <div v-if="goalsPrivacy" class="swg-muted">隐私模式已开启，生活目标已隐藏。</div>
        <template v-else>
          <div class="swg-add-row">
            <input
              v-model="goalInput"
              class="swg-input"
              placeholder="如：月底前准备一次杭州短途旅行 / 四周跑步计划"
              @keyup.enter="addGoalPlan"
            />
            <button type="button" class="swg-cta" :disabled="goalBusy || goalInput.trim().length < 3" @click="addGoalPlan">
              {{ goalBusy ? "…" : "拆步骤" }}
            </button>
          </div>
          <div v-if="goalHint" class="swg-hint">{{ goalHint }}</div>

          <div v-if="!activeGoals.length" class="swg-muted">
            暂无进行中的多步目标。出行类带日期目标会自动联动挂起车票预售盯守，办完某步自动核销打勾。
          </div>

          <div v-for="p in activeGoals" :key="p.id" class="swg-item">
            <div class="swg-item-top">
              <span class="swg-name">
                <span class="swg-badge accent">{{ CAT_LABELS[p.category] || "目标" }}</span>
                {{ p.title }}
              </span>
              <span class="swg-acts">
                <span class="swg-badge ok">{{ goalProgressText(p) }}</span>
                <button type="button" class="swg-link" @click="archiveGoal(p.id)">归档</button>
              </span>
            </div>
            <div v-if="p.targetDateIso" class="swg-sub">目标日期：{{ p.targetDateIso }}</div>
            <ul class="swg-steps">
              <li
                v-for="s in p.steps"
                :key="s.id"
                class="swg-step"
                :class="`st-${s.status}`"
                role="button"
                tabindex="0"
                @click="toggleStepStatus(p, s)"
                @keydown.enter.prevent="toggleStepStatus(p, s)"
                @keydown.space.prevent="toggleStepStatus(p, s)"
              >
                <span class="swg-step-box">{{ s.status === "done" ? "✓" : s.status === "active" ? "●" : "○" }}</span>
                <span class="swg-step-text">
                  <b>{{ s.phaseLabel }}</b> {{ s.title }}
                  <em v-if="s.linkedWatchId" class="swg-step-link">· 已联动车票盯守</em>
                </span>
              </li>
            </ul>
          </div>

          <details v-if="archivedGoals.length" class="swg-details">
            <summary>已达成 / 已归档（{{ archivedGoals.length }}）</summary>
            <div v-for="p in archivedGoals.slice(0, 8)" :key="p.id" class="swg-item ended">
              <div class="swg-item-top">
                <span class="swg-name">{{ p.title }}</span>
                <span class="swg-badge" :class="p.state === 'completed' ? 'ok' : ''">{{ p.state === "completed" ? "已达成" : "已归档" }}</span>
              </div>
              <div class="swg-sub">完成度 {{ goalProgressText(p) }}</div>
            </div>
          </details>
        </template>
      </template>
    </div>
  </section>
</template>

<style scoped>
.swg-card {
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: 14px;
  overflow: hidden;
}

.swg-head {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 11px 14px;
  border: none;
  background: transparent;
  cursor: pointer;
  color: var(--text-primary);
  text-align: left;
}

.swg-head:hover {
  background: color-mix(in srgb, var(--bg-elevated) 60%, transparent);
}

.swg-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 0.84rem;
  font-weight: 620;
  color: var(--text-primary);
}

.swg-title em {
  font-style: normal;
  font-size: 0.72rem;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
}

.swg-chevron {
  font-size: 0.9rem;
  color: var(--text-muted);
}

.swg-body {
  padding: 0 13px 13px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-top: 1px solid var(--border-subtle);
  padding-top: 10px;
}

.swg-seg {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 3px;
  border-radius: 9px;
  background: var(--bg-elevated);
}

.swg-seg button {
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 0.74rem;
  font-weight: 560;
  padding: 5px 6px;
  border-radius: 7px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
}

.swg-seg button.on {
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.swg-seg button em {
  font-style: normal;
  font-size: 0.68rem;
  opacity: 0.78;
}

.swg-add-row {
  display: flex;
  gap: 6px;
}

.swg-input {
  flex: 1;
  min-width: 0;
  padding: 6px 9px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-size: 0.76rem;
}

.swg-input:focus {
  outline: none;
  border-color: var(--accent);
}

.swg-cta {
  flex: none;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid var(--accent);
  background: var(--accent);
  color: #fff;
  font-size: 0.74rem;
  font-weight: 600;
  cursor: pointer;
}

.swg-cta:disabled {
  opacity: 0.45;
  cursor: default;
}

.swg-hint {
  font-size: 0.73rem;
  color: var(--accent);
  background: var(--accent-soft);
  padding: 5px 8px;
  border-radius: 7px;
}

.swg-muted {
  font-size: 0.75rem;
  color: var(--text-muted);
  line-height: 1.48;
}

.swg-item {
  padding: 8px 9px;
  border-radius: 9px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.swg-item.ended {
  opacity: 0.68;
}

.swg-item-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
}

.swg-name {
  font-size: 0.79rem;
  font-weight: 580;
  color: var(--text-primary);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  line-height: 1.38;
}

.swg-acts {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.swg-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 0.66rem;
  font-weight: 600;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
}

.swg-badge.accent {
  color: var(--accent);
  border-color: var(--accent-border);
  background: var(--accent-soft);
}

.swg-badge.ok {
  color: var(--status-ok);
  border-color: color-mix(in srgb, var(--status-ok) 32%, transparent);
}

.swg-badge.warn {
  color: var(--status-warn);
  border-color: color-mix(in srgb, var(--status-warn) 36%, transparent);
}

.swg-link {
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 0.72rem;
  cursor: pointer;
  padding: 0;
}

.swg-link:hover {
  text-decoration: underline;
}

.swg-sub {
  font-size: 0.73rem;
  color: var(--text-secondary);
  line-height: 1.42;
}

.swg-alert {
  font-size: 0.72rem;
  color: var(--text-primary);
  padding: 4px 7px;
  border-radius: 6px;
  background: var(--bg-surface);
  border-left: 2px solid var(--accent);
}

.swg-alert span {
  color: var(--text-muted);
  margin-right: 5px;
}

.swg-steps {
  list-style: none;
  margin: 4px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.swg-step {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 4px 6px;
  border-radius: 7px;
  cursor: pointer;
  font-size: 0.74rem;
  color: var(--text-primary);
  transition: background 0.14s ease;
}

.swg-step:hover {
  background: var(--bg-surface);
}

.swg-step.st-done {
  color: var(--text-muted);
  text-decoration: line-through;
}

.swg-step.st-active {
  background: color-mix(in srgb, var(--accent-soft) 55%, transparent);
}

.swg-step-box {
  flex: none;
  width: 14px;
  text-align: center;
  color: var(--accent);
  font-weight: 700;
}

.swg-step.st-done .swg-step-box {
  color: var(--status-ok);
}

.swg-step-text {
  line-height: 1.4;
}

.swg-step-text b {
  font-weight: 600;
  margin-right: 4px;
  color: var(--text-secondary);
}

.swg-step-link {
  font-style: normal;
  color: var(--accent);
  font-size: 0.69rem;
}

.swg-details {
  font-size: 0.74rem;
  color: var(--text-muted);
}

.swg-details summary {
  cursor: pointer;
  padding: 2px 0;
}
</style>
