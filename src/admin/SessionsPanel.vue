<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { GIVEN_IMAGE_MAX_EDGE, MAX_GIVEN_IMAGE_BYTES, type ClientToServer, type ServerToClient, type SessionView, type TermConfigView, type TimetableEntryView } from "../../shared/protocol";
import { appHm, appMdWeekday } from "../utils/time";
import UiIcon from "../components/UiIcon.vue";

const props = defineProps<{ connected: boolean; active: boolean }>();
const emit = defineEmits<{ send: [message: ClientToServer] }>();

const items = ref<SessionView[]>([]);
const courses = ref<string[]>([]);
const on = ref(true);
const loaded = ref(false);
const filter = ref("");
const open = ref<Set<string>>(new Set());
const evidence = ref<Record<string, { point: string; atMs: number; quote: string }[]>>({});
const texts = ref<Record<string, string>>({});
const textOpen = ref("");
const names = ref<Record<string, string>>({});
const confirmDel = ref("");
const redoing = ref<Set<string>>(new Set());
const notice = ref("");

const tt = ref<TimetableEntryView[]>([]);
const ttPeriods = ref<{ period: number; start: string; end: string }[]>([]);
const ttTerm = ref<TermConfigView | null>(null);
const ttCurrentWeek = ref<number | null>(null);
const ttTermInput = ref("");
const ttText = ref("");
const ttBusy = ref(false);
const ttResult = ref<{ summary: string; ok: boolean } | null>(null);
const ttDrag = ref(false);
const ttEdit = ref<Record<string, { course: string; place: string; start: string; end: string; weeks: string }>>({});
const WD = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];

function send(m: ClientToServer): void {
  if (!props.connected) { notice.value = "大脑还没连上，稍等几秒再试。"; return; }
  notice.value = "";
  emit("send", m);
}
function refresh(): void { if (props.connected) { emit("send", { type: "get_sessions" }); emit("send", { type: "get_timetable" }); } }

function shrink(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(new Error("读不了这个文件"));
    fr.onload = () => {
      const url = String(fr.result);
      const img = new Image();
      img.onerror = () => reject(new Error("这不像一张图片"));
      img.onload = () => {
        const max = Math.round(GIVEN_IMAGE_MAX_EDGE * 1.25), edge = Math.max(img.width, img.height);
        if (edge <= max) return resolve(url);
        const k = max / edge, c = document.createElement("canvas");
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL("image/jpeg", 0.9));
      };
      img.src = url;
    };
    fr.readAsDataURL(file);
  });
}
async function importFile(file: File | undefined | null): Promise<void> {
  if (!file) return;
  if (file.name.toLowerCase().endsWith(".ics") || file.type === "text/calendar") {
    try {
      const icsText = await file.text();
      if (!icsText.includes("BEGIN:VCALENDAR")) {
        ttResult.value = { summary: "这个文件不像标准 .ics 日历文件", ok: false };
        return;
      }
      ttBusy.value = true; ttResult.value = null;
      send({ type: "schedule_import", payload: { icsText } });
    } catch (e) { ttResult.value = { summary: e instanceof Error ? e.message : String(e), ok: false }; }
    return;
  }
  if (!file.type.startsWith("image/")) { ttResult.value = { summary: "只认图片（课表截图 / 照片）或 .ics 课表文件", ok: false }; return; }
  try {
    const dataUrl = await shrink(file);
    if (dataUrl.length > MAX_GIVEN_IMAGE_BYTES * 1.4) { ttResult.value = { summary: "这张图太大了，截小一点再试", ok: false }; return; }
    ttBusy.value = true; ttResult.value = null;
    send({ type: "schedule_import", payload: { imageDataUrl: dataUrl } });
  } catch (e) { ttResult.value = { summary: e instanceof Error ? e.message : String(e), ok: false }; }
}
function importText(): void {
  const t = ttText.value.trim();
  if (!t) return;
  ttBusy.value = true; ttResult.value = null;
  send({ type: "schedule_import", payload: { text: t } });
}
function saveTermStart(): void {
  const v = ttTermInput.value.trim();
  if (!v) return;
  ttBusy.value = true; ttResult.value = null;
  send({ type: "set_term_config", payload: { termStart: v } });
}
function lookupSchoolCal(): void {
  ttBusy.value = true; ttResult.value = null;
  send({ type: "lookup_school_calendar", payload: { force: true } });
}
function onDrop(ev: DragEvent): void { ttDrag.value = false; void importFile(ev.dataTransfer?.files?.[0]); }
function onPaste(ev: ClipboardEvent): void {
  const f = [...(ev.clipboardData?.files ?? [])].find((x) => x.type.startsWith("image/") || x.name.toLowerCase().endsWith(".ics"));
  if (f) { ev.preventDefault(); void importFile(f); }
}
function editTt(e: TimetableEntryView): void { ttEdit.value = { ...ttEdit.value, [e.id]: { course: e.course, place: e.place, start: e.start, end: e.end, weeks: e.weeks } }; }
function saveTt(id: string): void {
  const p = ttEdit.value[id];
  if (p) send({ type: "edit_timetable_entry", payload: { id, ...p } });
  const n = { ...ttEdit.value }; delete n[id]; ttEdit.value = n;
}
const periodsText = computed(() => {
  const out: string[] = [];
  const ps = ttPeriods.value;
  for (let i = 0; i < ps.length; i++) {
    let j = i;
    while (j + 1 < ps.length && ps[j + 1].period === ps[j].period + 1 && ps[j + 1].start === ps[i].start && ps[j + 1].end === ps[i].end) j++;
    out.push(`第${ps[i].period}${j > i ? `-${ps[j].period}` : ""}节 ${ps[i].start}–${ps[i].end}`);
    i = j;
  }
  return out.join("，");
});
const ttTime = (e: TimetableEntryView) => (e.start ? `${e.start}–${e.end}` : e.periods.length ? `第${e.periods[0]}${e.periods[1] !== e.periods[0] ? `-${e.periods[1]}` : ""}节` : "");
watch(() => [props.active, props.connected], () => { if (props.active) refresh(); }, { immediate: true });

function handleMessage(m: ServerToClient): void {
  if (m.type === "sessions_list") {
    items.value = m.payload.items;
    courses.value = m.payload.courses;
    on.value = m.payload.on;
    loaded.value = true;
    for (const s of m.payload.items) if (s.status !== "总结中") redoing.value.delete(s.id);
    if (filter.value && !m.payload.courses.includes(filter.value)) filter.value = "";
  }
  if (m.type === "session_text") {
    if (!m.payload.evidenceOnly) texts.value = { ...texts.value, [m.payload.id]: m.payload.text };
    evidence.value = { ...evidence.value, [m.payload.id]: m.payload.outlineEvidence ?? [] };
  }
  if (m.type === "timetable") {
    tt.value = m.payload.entries;
    ttPeriods.value = m.payload.periods;
    ttTerm.value = m.payload.term ?? null;
    ttCurrentWeek.value = m.payload.currentWeek ?? null;
    if (m.payload.term?.termStart) ttTermInput.value = m.payload.term.termStart;
  }
  if (m.type === "schedule_import_result") { ttBusy.value = false; ttResult.value = m.payload; if (m.payload.ok) ttText.value = ""; }
}
defineExpose({ handleMessage, refresh });

const shown = computed(() => (filter.value ? items.value.filter((s) => s.course === filter.value || s.maybe.some((x) => x.course === filter.value)) : items.value));

const fmtDay = (ms: number) => appMdWeekday(ms);
const fmtTime = (ms: number) => appHm(ms);
const STRONG = /汇报|分享|展示|上台|讲一讲|演讲|答辩|报告|提交|交上来|作业/;

function toggle(id: string): void {
  const s = new Set(open.value);
  if (s.has(id)) s.delete(id);
  else {
    s.add(id);
    send({ type: "get_session_text", payload: { id, evidenceOnly: true } });
  }
  open.value = s;
}
function showText(id: string): void {
  if (textOpen.value === id) { textOpen.value = ""; return; }
  textOpen.value = id;
  if (texts.value[id] === undefined) send({ type: "get_session_text", payload: { id } });
}
function startName(s: SessionView): void { names.value = { ...names.value, [s.id]: s.course }; }
function saveName(s: SessionView): void {
  const v = names.value[s.id] ?? "";
  send({ type: "set_session_course", payload: { id: s.id, course: v } });
  const n = { ...names.value }; delete n[s.id]; names.value = n;
}
function del(id: string): void {
  if (confirmDel.value !== id) { confirmDel.value = id; return; }
  confirmDel.value = "";
  send({ type: "delete_session", payload: { id } });
  const t = { ...texts.value }; delete t[id]; texts.value = t;
}
function redo(id: string): void {
  redoing.value = new Set(redoing.value).add(id);
  send({ type: "redo_session", payload: { id } });
}
</script>

<template>
  <div class="at-page">
    <header class="at-page-head">
      <div class="at-page-title-group">
        
        <h2 class="at-page-title">
          <span class="at-ic-badge accent"><UiIcon name="graduation" :size="16" /></span>
          课和会
        </h2>
        <p class="at-page-sub">自动整理满 15 分钟的课堂与会议纪要、提纲及待定事项，全文与总结仅存本机 90 天</p>
      </div>
      <div class="at-page-actions">
        <span class="at-pill" :class="{ ok: on }">
          <span class="at-dot"></span>
          {{ on ? "已开启" : "已关闭" }}
        </span>
      </div>
    </header>

    <div v-if="!on" class="at-notice warn">
      <UiIcon name="alert-triangle" :size="15" />
      <span>当前未开启：请在配置文件中启用课会纪要（PARTITA_SESSION_NOTES=1）后重启。</span>
    </div>
    <div v-if="notice" class="at-notice warn">
      <UiIcon name="info" :size="15" />
      <span>{{ notice }}</span>
    </div>

    <section class="at-card">
      <div class="at-card-head">
        <h3 class="at-card-title"><UiIcon name="calendar" :size="15" /> 课表</h3>
        <span v-if="ttCurrentWeek && ttCurrentWeek >= 1" class="at-pill">第 {{ ttCurrentWeek }} 周 · {{ ttCurrentWeek % 2 === 1 ? "单周" : "双周" }}</span>
        <span class="at-pill">{{ tt.length }} 节</span>
      </div>
        <div class="tt-term-bar">
          <label class="tt-term-label">
            <span>第 1 周周一</span>
            <input v-model="ttTermInput" type="date" class="tt-date" @change="saveTermStart" />
          </label>
          <button class="sess-btn" :disabled="ttBusy" @click="lookupSchoolCal" title="根据画像里的学校名称自动联网查询本学期校历">
            <UiIcon name="sparkles" :size="12" /> 按学校校历查
          </button>
          <small v-if="ttTerm?.sourceDetail" class="tt-term-src">{{ ttTerm.sourceDetail }}</small>
          <small v-else class="tt-term-src">设好开学第 1 周后，单双周与结课周会自动生效</small>
        </div>
        <div class="tt-drop" :class="{ on: ttDrag }" tabindex="0" @dragover.prevent="ttDrag = true" @dragleave="ttDrag = false" @drop.prevent="onDrop" @paste="onPaste">
          <span>{{ ttBusy ? "处理中…" : "拖入课表截图或 .ics 文件（WakeUp/教务导出），或 Ctrl+V 粘贴截图" }}</span>
          <label class="sess-btn"><UiIcon name="upload" :size="13" /> 选图片 / ICS<input type="file" accept="image/*,.ics,text/calendar" hidden @change="importFile(($event.target as HTMLInputElement).files?.[0])" /></label>
        </div>
        <div class="tt-text">
          <input v-model="ttText" maxlength="500" placeholder="或直接输入：这周第17周 / 统计学第15周结课 / 每周三1-2节 数据库（1-16周单）" @keyup.enter="importText" />
          <button class="sess-btn primary" :disabled="ttBusy || !ttText.trim()" @click="importText">录入</button>
        </div>
        <p v-if="ttResult" :class="ttResult.ok ? 'tt-ok' : 'sess-warn'">{{ ttResult.summary }}</p>

        <p v-if="!tt.length" class="sess-note">尚未录入课表。</p>
        <table v-else class="tt-table">
          <tr v-for="e in tt" :key="e.id">
            <td class="tt-day">{{ WD[e.weekday] }}</td>
            <template v-if="ttEdit[e.id]">
              <td><input v-model="ttEdit[e.id].start" class="tt-in s" placeholder="14:00" />–<input v-model="ttEdit[e.id].end" class="tt-in s" placeholder="15:30" /></td>
              <td><input v-model="ttEdit[e.id].course" class="tt-in" placeholder="课程" /></td>
              <td>
                <input v-model="ttEdit[e.id].place" class="tt-in s" placeholder="地点" />
                <input v-model="ttEdit[e.id].weeks" class="tt-in" placeholder="周次如1-16周(单)/第15周结课" />
              </td>
              <td class="tt-ops"><button class="sess-btn primary" @click="saveTt(e.id)">存</button></td>
            </template>
            <template v-else>
              <td :class="{ 'tt-miss': !e.start }">{{ ttTime(e) }}<small v-if="!e.start">（待定）</small></td>
              <td><b>{{ e.course }}</b></td>
              <td class="tt-place">{{ e.place }}<small v-if="e.weeks">{{ e.place ? " · " : "" }}{{ e.weeks }}</small></td>
              <td class="tt-ops">
                <small>{{ e.source }}</small>
                <button class="sess-link" @click="editTt(e)">改</button>
                <button class="sess-link danger" @click="send({ type: 'delete_timetable_entry', payload: { id: e.id } })">删</button>
              </td>
            </template>
          </tr>
        </table>
        <p v-if="ttPeriods.length" class="sess-note">作息表：{{ periodsText }}</p>
      </section>

    <section class="at-card">
      <div class="at-card-head">
        <h3 class="at-card-title"><UiIcon name="book" :size="15" /> 课会纪要归档</h3>
        <div v-if="courses.length" class="sess-filter" style="margin:0">
          <button :class="{ on: !filter }" @click="filter = ''">全部</button>
          <button v-for="c in courses" :key="c" :class="{ on: filter === c }" @click="filter = c">{{ c }}</button>
        </div>
      </div>

      <p v-if="!loaded" class="at-empty">{{ connected ? "读取中…" : "大脑未连接" }}</p>
      <p v-else-if="!shown.length" class="at-empty">{{ filter ? "该课程暂无归档记录。" : "暂无课会记录，上课或开会结束后会自动汇总在这里。" }}</p>

      <div v-else class="at-list">
        <div v-for="s in shown" :key="s.id" class="at-row" style="flex-direction:column;align-items:stretch;gap:6px;padding:13px 2px">
      <div class="sess-row">
        <span class="sess-kind" :class="s.kind === '上课' ? 'k-class' : 'k-meet'">{{ s.kind === "上课" ? "课" : "会" }}</span>
        <b>{{ fmtDay(s.fromMs) }} {{ fmtTime(s.fromMs) }}–{{ fmtTime(s.toMs) }}</b>

        <template v-if="names[s.id] !== undefined">
          <input v-model="names[s.id]" class="sess-name" maxlength="20" :placeholder="s.kind === '上课' ? '哪门课' : '什么会'" @keyup.enter="saveName(s)" />
          <button class="sess-btn primary" @click="saveName(s)">存</button>
          <small>同一个星期几、差不多这个点的{{ s.kind === "上课" ? "课" : "会" }}会跟着叫这个名</small>
        </template>
        <template v-else>
          <button class="sess-course" :class="{ empty: !s.course }" :title="s.courseFrom ? `名字来自：${s.courseFrom}` : '点一下起名'" @click="startName(s)">
            {{ s.course || (s.kind === "上课" ? "＋ 哪门课" : "＋ 什么会") }}
          </button>
          <small v-if="s.course && s.courseFrom && s.courseFrom !== '他起的'" class="sess-from">（{{ s.courseFrom === "同一时段" ? "按同一时段猜的" : "按课表待办猜的" }}）</small>
        </template>

        <span class="sess-status" :class="{ ok: s.status === '好了', bad: s.status === '出错' || s.status === '本机模型没开' }">{{ s.status }}</span>
        <small>{{ s.chars }} 字</small>
      </div>

      <p v-if="s.topic" class="sess-topic">{{ s.topic }}</p>
      <p v-if="s.blocked" class="sess-warn">总结被隐私闸拦下：只在这里看得到，不会拿去跟它聊天、也不会交给干活那边。</p>
      <p v-if="s.error" class="sess-warn">{{ s.status === "本机模型没开" ? "全文已保留，模型恢复后会自动重试，也可以点「重新总结」。" : s.error }}</p>

      <ul v-if="s.maybe.length" class="sess-maybe">
        <li v-for="(m, i) in s.maybe" :key="i" :class="{ strong: STRONG.test(m.quote) }">
          <b>{{ m.what }}</b>
          <span v-if="m.course && m.course !== s.course" class="sess-tag">说的是「{{ m.course }}」</span>
          <small>{{ m.atMs ? fmtTime(m.atMs) : "" }} 原话：「{{ m.quote }}」</small>
        </li>
      </ul>

      <div class="sess-actions">
        <button v-if="s.outline.length" class="sess-link" @click="toggle(s.id)">{{ open.has(s.id) ? "收起提纲" : `提纲 ${s.outline.length} 条` }}</button>
        <button v-if="s.chars && s.status !== '没听到多少'" class="sess-link" @click="showText(s.id)">{{ textOpen === s.id ? "收起全文" : "看全文" }}</button>
        <button v-if="s.status === '本机模型没开' || s.status === '出错' || s.status === '好了'" class="sess-btn" :disabled="redoing.has(s.id)" @click="redo(s.id)">
          {{ redoing.has(s.id) ? "总结中…" : "重新总结" }}
        </button>
        <button class="sess-btn danger" @click="del(s.id)">{{ confirmDel === s.id ? "再点一下确认删除" : "删除" }}</button>
      </div>

      <ol v-if="open.has(s.id)" class="sess-outline">
        <li v-for="(o, i) in s.outline" :key="i">
          {{ o }}
          <details v-for="e in (evidence[s.id] ?? []).filter(row => row.point === o)" :key="e.atMs">
            <summary>{{ fmtTime(e.atMs) }} 原话</summary>{{ e.quote }}
          </details>
        </li>
      </ol>
      <template v-for="kind in (['heard', 'ask'] as const)" :key="kind">
        <details v-if="s.questions?.some(q => q.kind === kind)" class="sess-qa">
          <summary>{{ kind === 'heard' ? '现场留下的问题与参考回答' : '可以向讲者追问' }}</summary>
          <ol class="sess-outline">
            <li v-for="q in s.questions.filter(q => q.kind === kind)" :key="q.question">
              <strong>{{ q.question }}</strong>
              <div v-if="q.kind === 'heard'">{{ q.answer ? '参考回答（AI 整理） · ' + q.answer : '录音中的依据不足，留待确认' }}</div>
              <details><summary>{{ q.atMs ? fmtTime(q.atMs) : '' }} 原话依据</summary>
                {{ q.quote }}<div v-if="q.basis">{{ q.basis }}</div>
              </details>
            </li>
          </ol>
        </details>
      </template>
      <pre v-if="textOpen === s.id" class="sess-text">{{ texts[s.id] === undefined ? "读取中…" : texts[s.id] || "全文已经不在了" }}</pre>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.sess-panel {
  border: 1px solid var(--border-subtle);
  background: var(--glass-surface);
  border-radius: 16px;
  padding: 20px 22px;
  box-shadow: var(--shadow-card);
  backdrop-filter: blur(12px);
  color: var(--text-primary);
}
.sess-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 18px; margin-bottom: 14px; }
.sess-head h2 { margin: 0; font-size: 1.12rem; font-weight: 600; color: var(--text-primary); }
.sess-head p { margin: 5px 0 0; color: var(--text-secondary); font-size: .82rem; line-height: 1.6; max-width: 760px; }
.sess-head b { color: var(--text-primary); font-weight: 600; }
.sess-state { flex: none; padding: 4px 10px; border: 1px solid var(--border-subtle); background: var(--bg-elevated); color: var(--text-muted); font-size: .74rem; border-radius: 999px; }
.sess-state.ready { color: var(--status-ok); border-color: color-mix(in srgb, var(--status-ok) 35%, transparent); background: color-mix(in srgb, var(--status-ok) 12%, transparent); }
.sess-note { margin: 8px 0; color: var(--text-muted); font-size: .78rem; line-height: 1.5; }
.sess-warn { margin: 6px 0; color: var(--status-warn); font-size: .78rem; line-height: 1.5; }
.sess-filter { display: flex; gap: 6px; flex-wrap: wrap; margin: 4px 0 14px; }
.sess-filter button { border: 1px solid var(--border-subtle); background: var(--bg-surface); color: var(--text-secondary); cursor: pointer; font: inherit; font-size: .76rem; padding: 5px 12px; border-radius: 999px; transition: all .14s ease; }
.sess-filter button:hover { border-color: var(--border-strong); color: var(--text-primary); }
.sess-filter button.on { background: var(--accent-soft); color: var(--accent); border-color: var(--accent-border); font-weight: 600; }
.sess-card { border: 1px solid var(--border-subtle); background: var(--bg-surface); border-radius: 12px; padding: 13px 15px; margin-bottom: 10px; }
.sess-row { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; font-size: .82rem; color: var(--text-primary); }
.sess-row small { color: var(--text-muted); font-size: .72rem; font-variant-numeric: tabular-nums; }
.sess-kind { font-size: .7rem; padding: 2px 8px; border-radius: 999px; font-weight: 500; }
.k-class { background: var(--accent-soft); color: var(--accent); }
.k-meet { background: color-mix(in srgb, var(--status-warn) 16%, transparent); color: var(--status-warn); }
.sess-course { border: 1px solid var(--border-subtle); background: var(--bg-elevated); color: var(--text-primary); cursor: pointer; font: inherit; font-size: .78rem; padding: 2px 10px; border-radius: 999px; }
.sess-course.empty { color: var(--text-muted); border-style: dashed; }
.sess-from { color: var(--text-muted); }
.sess-name { border: 1px solid var(--border-subtle); border-radius: 8px; background: var(--bg-input); color: var(--text-primary); padding: 4px 9px; font: inherit; font-size: .78rem; width: 150px; }
.sess-status { margin-left: auto; font-size: .72rem; color: var(--text-muted); }
.sess-status.ok { color: var(--status-ok); }
.sess-status.bad { color: var(--status-warn); }
.sess-topic { margin: 8px 0 2px; color: var(--text-primary); font-size: .88rem; font-weight: 500; }
.sess-maybe { margin: 8px 0 0; padding-left: 16px; }
.sess-maybe li { font-size: .8rem; color: var(--text-secondary); margin: 4px 0; line-height: 1.55; }
.sess-maybe li.strong b { color: var(--status-warn); }
.sess-maybe b { font-weight: 600; color: var(--text-primary); margin-right: 6px; }
.sess-maybe small { display: block; color: var(--text-muted); font-size: .73rem; }
.sess-tag { font-size: .68rem; padding: 1px 7px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); margin-right: 6px; }
.sess-actions { display: flex; gap: 10px; align-items: center; margin-top: 10px; flex-wrap: wrap; }
.sess-link { border: 0; background: transparent; color: var(--accent); cursor: pointer; font: inherit; font-size: .78rem; padding: 0; }
.sess-link:hover { text-decoration: underline; }
.sess-btn { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; flex-shrink: 0; border: 1px solid var(--border-subtle); background: var(--bg-elevated); color: var(--text-primary); cursor: pointer; font: inherit; padding: 5px 11px; border-radius: 8px; font-size: .76rem; transition: all .14s ease; }
.sess-btn:hover:not(:disabled) { border-color: var(--accent-border); background: var(--bg-hover); }
.sess-btn:disabled { opacity: .5; cursor: default; }
.sess-btn.primary { background: var(--cta-bg); color: var(--cta-ink); border-color: transparent; font-weight: 600; }
.sess-btn.danger { color: var(--status-err); margin-left: auto; }
.sess-qa { margin-top: 10px; font-size: .82rem; }
.sess-qa summary { cursor: pointer; color: var(--accent); }
.sess-qa li + li { margin-top: 10px; }
.sess-outline { margin: 8px 0 0; padding-left: 20px; color: var(--text-secondary); font-size: .8rem; line-height: 1.65; }
.tt-block { border: 1px solid var(--border-subtle); background: var(--bg-surface); border-radius: 12px; padding: 14px 16px; margin: 0 0 16px; }
.tt-block h3 { margin: 0 0 4px; font-size: .9rem; font-weight: 600; color: var(--text-primary); }
.tt-term-bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 8px 10px; margin: 6px 0 8px; border-radius: 9px; background: var(--bg-elevated); border: 1px solid var(--border-subtle); font-size: .78rem; }
.tt-term-label { display: inline-flex; align-items: center; gap: 6px; color: var(--text-secondary); }
.tt-date { border: 1px solid var(--border-subtle); border-radius: 7px; background: var(--bg-input); color: var(--text-primary); padding: 3px 7px; font: inherit; font-size: .76rem; }
.tt-term-src { color: var(--text-muted); font-size: .72rem; }
.tt-drop { display: flex; align-items: center; justify-content: space-between; gap: 12px; border: 1px dashed var(--border-strong); border-radius: 10px; padding: 12px 14px; margin: 8px 0; color: var(--text-secondary); background: var(--bg-elevated); font-size: .78rem; outline: none; }
.tt-drop:focus, .tt-drop.on { border-color: var(--accent-border); background: var(--accent-soft); color: var(--text-primary); }
.tt-text { display: flex; gap: 8px; margin-bottom: 6px; }
.tt-text input { flex: 1; border: 1px solid var(--border-subtle); border-radius: 8px; background: var(--bg-input); color: var(--text-primary); padding: 7px 10px; font: inherit; font-size: .8rem; }
.tt-ok { margin: 6px 0; color: var(--status-ok); font-size: .78rem; line-height: 1.5; }
.tt-table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: .8rem; color: var(--text-primary); }
.tt-table td { padding: 6px 8px 6px 0; border-top: 1px solid var(--border-subtle); vertical-align: middle; }
.tt-day { color: var(--accent); width: 48px; font-weight: 500; }
.tt-miss { color: var(--status-warn); }
.tt-table small { color: var(--text-muted); font-size: .72rem; }
.tt-place { color: var(--text-secondary); }
.tt-ops { text-align: right; white-space: nowrap; }
.tt-ops small { margin-right: 8px; }
.tt-ops .sess-link { margin-left: 8px; }
.sess-link.danger { color: var(--status-err); }
.tt-in { border: 1px solid var(--border-subtle); border-radius: 7px; background: var(--bg-input); color: var(--text-primary); padding: 4px 7px; font: inherit; font-size: .78rem; width: 118px; }
.tt-in.s { width: 56px; }
.sess-text { margin: 8px 0 0; max-height: 360px; overflow: auto; white-space: pre-wrap; word-break: break-all; background: var(--bg-input); border: 1px solid var(--border-subtle); border-radius: 10px; padding: 12px 14px; color: var(--text-secondary); font-size: .78rem; line-height: 1.6; font-family: inherit; }
</style>
