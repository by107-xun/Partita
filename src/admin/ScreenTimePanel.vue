<script setup lang="ts">

import { computed, ref } from "vue";
import type { ClientToServer, PhoneAppDay, ScreenDayStat, ScreenSessionRow, ServerToClient } from "../../shared/protocol";
import { appDayKey, appHm, appMd } from "../utils/time";
import UiIcon from "../components/UiIcon.vue";

const props = defineProps<{ connected: boolean; active: boolean }>();
const emit = defineEmits<{ send: [msg: ClientToServer] }>();

const ST_COLORS = ["#3987e5", "#008300", "#d55181", "#c98500", "#199e70"];
const ST_OTHER = "#6b6879";

const screenSubTab = ref<"today" | "history">("today");
const screenData = ref<{
  detailTitles: boolean;
  days: ScreenDayStat[];
  todaySessions: ScreenSessionRow[];
  todayTitles: { process: string; title: string; sec: number }[];
  phoneDays: PhoneAppDay[];
} | null>(null);

const stTodayKey = () => appDayKey();

const stPhoneToday = computed(() =>
  ((screenData.value?.phoneDays ?? []).find((d) => d.day === stTodayKey())?.apps ?? []).filter((a) => a.sec >= 60),
);
const stPhoneTotal = computed(() =>
  ((screenData.value?.phoneDays ?? []).find((d) => d.day === stTodayKey())?.apps ?? []).reduce((n, a) => n + a.sec, 0),
);
const stPhoneMax = computed(() => Math.max(...stPhoneToday.value.map((a) => a.sec), 1));

const stPhoneWeek = computed(() => {
  const by = new Map((screenData.value?.phoneDays ?? []).map((d) => [d.day, d]));
  const out: { day: string; label: string; isToday: boolean; total: number; top: string }[] = [];
  for (let i = 6; i >= 0; i--) {
    const dt = Date.now() - i * 86400000;
    const key = appDayKey(dt);
    const d = by.get(key);
    out.push({ day: key, label: appMd(dt), isToday: i === 0, total: d ? d.apps.reduce((n, a) => n + a.sec, 0) : 0, top: d?.apps[0]?.name ?? "" });
  }
  return out;
});
const stPhoneWeekMax = computed(() => Math.max(...stPhoneWeek.value.map((d) => d.total), 1));

function stRefresh() {
  if (props.connected) emit("send", { type: "get_screen_time" });
}
function stToggleDetail(ev: Event) {
  emit("send", { type: "set_screen_time_detail", payload: { detailTitles: (ev.target as HTMLInputElement).checked } });
}
function fmtDur(sec: number): string {
  if (sec >= 3600) {
    const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
    return m ? `${h}小时${m}分` : `${h}小时`;
  }
  return sec >= 60 ? `${Math.round(sec / 60)}分钟` : "<1分钟";
}
function fmtHM(iso: string): string {
  return appHm(iso);
}

const stAssign = computed(() => {
  const total = new Map<string, number>();
  for (const d of screenData.value?.days ?? []) {
    for (const it of d.items) total.set(it.process, (total.get(it.process) || 0) + it.sec);
  }
  const top = [...total.entries()].sort((a, b) => b[1] - a[1]).slice(0, ST_COLORS.length).map(([p]) => p);
  return new Map(top.map((p, i) => [p, ST_COLORS[i]]));
});
const stToday = computed(() =>
  ((screenData.value?.days ?? []).find((d) => d.day === stTodayKey())?.items ?? []).filter((i) => i.sec >= 60),
);
const stTodayTotal = computed(() => stToday.value.reduce((n, x) => n + x.sec, 0));
const stMax = computed(() => Math.max(...stToday.value.map((r) => r.sec), 1));

const stDays = computed(() => {
  const days = screenData.value?.days ?? [];
  const assign = stAssign.value;
  const out: { day: string; label: string; isToday: boolean; total: number; segs: { process: string; sec: number; color: string }[] }[] = [];
  for (let i = 6; i >= 0; i--) {
    const dt = Date.now() - i * 86400000;
    const key = appDayKey(dt);
    const items = days.find((d) => d.day === key)?.items ?? [];
    const segs: { process: string; sec: number; color: string }[] = [];
    let other = 0;
    for (const it of items) {
      const c = assign.get(it.process);
      if (c) segs.push({ process: it.process, sec: it.sec, color: c });
      else other += it.sec;
    }
    if (other > 0) segs.push({ process: "其他", sec: other, color: ST_OTHER });
    segs.sort((a, b) => b.sec - a.sec);
    out.push({ day: key, label: appMd(dt), isToday: i === 0, total: items.reduce((n, x) => n + x.sec, 0), segs });
  }
  return out;
});
const stWeekMax = computed(() => Math.max(...stDays.value.map((d) => d.total), 1));
const stLegend = computed(() => {
  const items = [...stAssign.value.entries()].map(([process, color]) => ({ process, color }));
  if (stDays.value.some((d) => d.segs.some((s) => s.process === "其他"))) items.push({ process: "其他", color: ST_OTHER });
  return items;
});

function handleMessage(msg: ServerToClient) {
  if (msg.type === "screen_time") {
    screenData.value = msg.payload;
  }
}

defineExpose({ handleMessage, refresh: stRefresh });
</script>

<template>
  <div class="at-page">
    <header class="at-page-head">
      <div class="at-page-title-group">
        
        <h2 class="at-page-title">
          <span class="at-ic-badge accent"><UiIcon name="bar-chart" :size="16" /></span>
          屏幕时间
        </h2>
        <p class="at-page-sub">统计电脑与手机各应用使用时长</p>
      </div>
      <div class="at-page-actions">
        <span class="at-pill">电脑 {{ fmtDur(stTodayTotal) }}</span>
        <span v-if="screenData?.phoneDays?.length" class="at-pill">手机 {{ fmtDur(stPhoneTotal) }}</span>
        <label class="wsk-check" style="font-size:0.78rem;color:var(--text-secondary)">
          <input type="checkbox" :checked="screenData?.detailTitles ?? false" @change="stToggleDetail" /> 详细窗口标题
        </label>
        <button class="st-refresh" @click="stRefresh()"><UiIcon name="refresh" :size="13" /> 刷新</button>
      </div>
    </header>

    <nav class="at-seg" role="tablist">
      <button type="button" class="at-seg-btn" :class="{ on: screenSubTab === 'today' }" @click="screenSubTab = 'today'">
        <UiIcon name="bar-chart" :size="13" /> 今日分布
      </button>
      <button type="button" class="at-seg-btn" :class="{ on: screenSubTab === 'history' }" @click="screenSubTab = 'history'">
        <UiIcon name="calendar" :size="13" /> 近 7 天与会话
      </button>
    </nav>

    <div v-show="screenSubTab === 'today'" class="at-grid-2">
      <section class="at-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="monitor" :size="15" /> 电脑 · 今日应用时长</h3>
          <span class="at-pill">{{ fmtDur(stTodayTotal) }}</span>
        </div>
        <div class="st-bars" v-if="stToday.length">
          <div v-for="r in stToday" :key="r.process" class="st-bar-row" :title="`${r.process}｜${fmtDur(r.sec)}｜分${r.sessions}段`">
            <span class="st-bar-label" :title="r.process">{{ r.process }}<i v-if="r.category">{{ r.category }}</i></span>
            <div class="st-bar-track"><div class="st-bar-fill" :style="{ width: (r.sec / stMax * 100) + '%' }"></div></div>
            <span class="st-bar-val">{{ fmtDur(r.sec) }}<em v-if="r.sessions > 1"> · {{ r.sessions }}段</em></span>
          </div>
        </div>
        <p v-else class="at-empty">{{ stTodayTotal > 0 ? "今日各应用均不足 1 分钟。" : "今日暂无记录。" }}</p>
      </section>

      <section class="at-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="smartphone" :size="15" /> 手机 · 今日应用时长</h3>
          <span v-if="screenData?.phoneDays?.length" class="at-pill">{{ fmtDur(stPhoneTotal) }}</span>
        </div>
        <div class="st-bars" v-if="stPhoneToday.length">
          <div v-for="a in stPhoneToday" :key="a.pkg" class="st-bar-row" :title="`${a.name}｜${fmtDur(a.sec)}`">
            <span class="st-bar-label" :title="a.pkg">{{ a.name }}</span>
            <div class="st-bar-track"><div class="st-bar-fill" :style="{ width: (a.sec / stPhoneMax * 100) + '%' }"></div></div>
            <span class="st-bar-val">{{ fmtDur(a.sec) }}</span>
          </div>
        </div>
        <p v-else class="at-empty">{{ screenData?.phoneDays?.length ? "手机今日使用时长较短。" : "尚未收到手机上报（需在手机端开启使用状态权限）。" }}</p>
        <div class="st-phone-week" v-if="screenData?.phoneDays?.length">
          <div v-for="d in stPhoneWeek" :key="d.day" class="st-phone-day" :class="{ today: d.isToday }" :title="d.top ? `用得最多：${d.top}` : ''">
            <span>{{ d.isToday ? "今天" : d.label }}</span>
            <div class="st-bar-track"><div class="st-bar-fill" :style="{ width: (d.total / stPhoneWeekMax * 100) + '%' }"></div></div>
            <span class="st-bar-val">{{ d.total ? fmtDur(d.total) : "—" }}</span>
          </div>
        </div>
      </section>
    </div>

    <div v-show="screenSubTab === 'history'" class="at-stack">
      <section class="at-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="bar-chart" :size="15" /> 近 7 天趋势</h3>
        </div>
        <div class="st-week">
          <div v-for="d in stDays" :key="d.day" class="st-col" :class="{ today: d.isToday }">
            <span class="st-col-total">{{ d.total >= 60 ? fmtDur(d.total) : "" }}</span>
            <div class="st-col-stack">
              <div v-for="seg in d.segs" :key="seg.process" class="st-seg"
                :style="{ height: Math.max(2, seg.sec / stWeekMax * 132) + 'px', background: seg.color }"
                :title="`${d.label}｜${seg.process}｜${fmtDur(seg.sec)}`"></div>
            </div>
            <span class="st-col-day">{{ d.isToday ? "今天" : d.label }}</span>
          </div>
        </div>
        <div class="st-legend">
          <span v-for="l in stLegend" :key="l.process"><i :style="{ background: l.color }"></i>{{ l.process }}</span>
        </div>
      </section>

      <section class="at-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="clock" :size="15" /> 今日会话明细</h3>
          <span class="at-pill">{{ screenData?.todaySessions?.length ?? 0 }} 段</span>
        </div>
        <table class="st-table" v-if="screenData?.todaySessions?.length">
          <thead><tr><th>时段</th><th>应用</th><th>类别</th><th>实际用时</th></tr></thead>
          <tbody>
            <tr v-for="(s, i) in [...(screenData?.todaySessions ?? [])].reverse()" :key="i">
              <td class="st-num">{{ fmtHM(s.startedAt) }} – {{ fmtHM(s.endedAt) }}</td>
              <td>{{ s.process }}</td>
              <td>{{ s.category || "—" }}</td>
              <td class="st-num">{{ fmtDur(s.activeSec) }}</td>
            </tr>
          </tbody>
        </table>
        <p v-else class="at-empty">今天还没有会话记录。</p>

        <template v-if="screenData?.detailTitles && screenData?.todayTitles?.length">
          <h3 class="st-sub" style="margin-top:18px">今日窗口标题明细</h3>
          <table class="st-table">
            <thead><tr><th>标题</th><th>应用</th><th>用时</th></tr></thead>
            <tbody>
              <tr v-for="(t, i) in screenData!.todayTitles" :key="i">
                <td class="st-title-cell" :title="t.title">{{ t.title }}</td>
                <td>{{ t.process }}</td>
                <td class="st-num">{{ fmtDur(t.sec) }}</td>
              </tr>
            </tbody>
          </table>
        </template>
      </section>
    </div>
  </div>
</template>
