<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import type {
  CliHandHealthView,
  FilePolicyMsg,
  HandView,
  ServerToClient,
  WorkSkill,
  WorkSkillKind,
  WorkTask,
} from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";
import { appDayDiff, appHm, appHms, appMdHmCn } from "../utils/time";
import { fmtTime } from "./adminFormatters";

const props = defineProps<{ connected: boolean; active: boolean }>();
const emit = defineEmits<{ send: [msg: unknown] }>();
function wsSend(msg: unknown) { emit("send", msg); }

const workSubTab = ref<"policy" | "skills" | "runs">("policy");

const hands = ref<HandView[]>([]);
const handsHealth = ref<CliHandHealthView[]>([]);
const handsCcSwitch = ref(false);
const handsProbedAt = ref(0);
const handsHealthBusy = ref(false);
function probeHandsHealth(force = false): void {
  handsHealthBusy.value = true;
  wsSend({ type: "probe_hands_health", payload: { force } });
}
function toggleHandCooldown(item: CliHandHealthView): void {
  wsSend({
    type: "mark_hand_cooldown",
    payload: {
      id: item.id,
      cooldown: item.status !== "cooldown",
      reason: "额度用尽/暂跳过",
    },
  });
}
const filePolicy = ref<FilePolicyMsg["payload"] | null>(null);
const rulesDraft = ref("");
const rulesDirty = computed(() => !!filePolicy.value && rulesDraft.value !== filePolicy.value.rules);
const AUTO_LEVELS = [
  { v: "ask_each" as const, t: "每次问", d: "每撞上一处要授权的地方就问一次" },
  { v: "per_job" as const, t: "一趟一问", d: "一件事最多打断你一次，这一次点头把这趟活要的都放了" },
  { v: "hands_off" as const, t: "放手办", d: "位置和命令都不再问，只留下面那几样" },
];
function setAutoLevel(level: "ask_each" | "per_job" | "hands_off"): void {
  wsSend({ type: "set_auto_level", payload: { level } });
}
function setOutboundAsk(on: boolean): void { wsSend({ type: "set_outbound_ask", payload: { on } }); }
function setBackup(on: boolean): void { wsSend({ type: "set_backup", payload: { on } }); }
function setBackupDir(dir: string): void { if (dir.trim()) wsSend({ type: "set_backup", payload: { dir: dir.trim() } }); }
function setOutDir(dir: string): void { wsSend({ type: "set_backup", payload: { outDir: dir.trim() } }); }
function setOutShortcut(on: boolean): void { wsSend({ type: "set_backup", payload: { outShortcut: on } }); }
function saveRules(): void { wsSend({ type: "set_handbook_rules", payload: { text: rulesDraft.value } }); }
function setHand(id: string, on: boolean): void { wsSend({ type: "set_hand_enabled", payload: { id, on } }); }
const handBusy = ref("");
const handLog = ref<string[]>([]);
function installHand(id: string): void {
  handBusy.value = id; handLog.value = [];
  wsSend({ type: "install_hand", payload: { id } });
}
function uninstallHand(id: string): void {
  handBusy.value = id; handLog.value = [];
  wsSend({ type: "uninstall_hand", payload: { id } });
}

const workSkills = ref<WorkSkill[]>([]);
const workTasks = ref<WorkTask[]>([]);
const deliverAgents = ref<{ id: string; name: string }[]>([]);
const deliverCurrent = ref("dsh");
const deliverCooldowns = ref<{ agentId: string; agentName: string; kind: string; reason: string; until: number; resetText?: string }[]>([]);
const deliverFallbackOn = ref(true);
const workGrants = ref<{ id: string; scope: string; tier: "24h"; grantedAt: number; until: number; note?: string }[]>([]);
const workPermitEvents = ref<{ at: number; title: string; plan: "auto" | "ask" | "floor"; why: string; outcome: "auto" | "allow" | "deny" | "cancelled"; scope?: string; tier?: string }[]>([]);
const workReadbacks = ref<{ action: string; kind: string; label: string }[]>([]);
const newGrantScope = ref("");
function setDeliverAgent(agent: string) { wsSend({ type: "set_deliver_agent", payload: { agent } }); }
function clearCooldown(agentId: string) { wsSend({ type: "clear_agent_cooldown", payload: { agentId } }); }
function add24hGrant() {
  const scope = newGrantScope.value.trim();
  if (!scope) return;
  wsSend({ type: "grant_work_scope", payload: { scope } });
  newGrantScope.value = "";
}
function revokeGrant(id: string) { wsSend({ type: "revoke_work_grant", payload: { id } }); }
function fmtUntil(until: number): string {
  return appDayDiff(until) === 0 ? appHm(until) : appMdHmCn(until);
}
const taskAgentId = (t: WorkTask) => (t.skillId === "builtin:dsh" ? "dsh" : `skill:${t.skillId}`);
const redoAgents = (t: WorkTask) => (t.status === "failed" && t.kind === "agent" ? deliverAgents.value.filter((a) => a.id !== taskAgentId(t)) : []);
function redoTask(id: number, agent: string) { wsSend({ type: "redo_work_task", payload: { id, agent } }); }
const installedApps = ref<{ name: string; path: string }[]>([]);
const wskSel = ref("");
const wskEditing = ref(false);
const wskDraft = reactive({ name: "", desc: "", kind: "app" as WorkSkillKind, target: "", cwd: "", confirm: false, fallback: false, timeoutSec: 0 });
const appSearch = ref("");
const wskRunInput = ref("");
const wskNeedsInput = computed(() => /\{(输入|input)\}/i.test(wskDraft.target));
const appMatches = computed(() => {
  const q = appSearch.value.trim().toLowerCase();
  if (!q) return [];
  return installedApps.value.filter((a) => a.name.toLowerCase().includes(q)).slice(0, 12);
});
const KIND_LABEL: Record<WorkSkillKind, string> = { app: "打开应用", command: "执行命令", agent: "CLI 智能体" };
function wskLoad() {
  const s = workSkills.value.find((x) => x.id === wskSel.value);
  wskDraft.name = s?.name ?? ""; wskDraft.desc = s?.desc ?? ""; wskDraft.kind = s?.kind ?? "app";
  wskDraft.target = s?.target ?? ""; wskDraft.cwd = s?.cwd ?? "";
  wskDraft.confirm = s?.confirm ?? false; wskDraft.fallback = s?.fallback ?? false; wskDraft.timeoutSec = s?.timeoutSec ?? 0;
  appSearch.value = "";
  if (s?.kind === "agent" && /^\s*claude(\.exe|\.cmd)?\s/i.test(s.target)) wskClaudePerm.value = claudePermOf(s.target);
  if (s?.kind === "agent" && /^\s*agy(\.exe|\.cmd)?\s/i.test(s.target)) wskAgyPerm.value = agyPermOf(s.target);
}
watch(wskSel, (v) => { if (v !== "") { wskLoad(); wskEditing.value = true; } });
function wskNew(kind: WorkSkillKind) {
  wskSel.value = "";
  wskDraft.name = ""; wskDraft.desc = ""; wskDraft.kind = kind; wskDraft.target = ""; wskDraft.cwd = "";
  wskDraft.confirm = kind !== "app";
  wskDraft.fallback = false;
  wskDraft.timeoutSec = 0;
  appSearch.value = "";
  wskEditing.value = true;
}
function wskPickApp(a: { name: string; path: string }) {
  wskDraft.target = a.path;
  if (!wskDraft.name.trim()) wskDraft.name = `打开${a.name}`;
  if (!wskDraft.desc.trim()) wskDraft.desc = `用户叫我打开/启动「${a.name}」的时候`;
  appSearch.value = "";
}
type ClaudePerm = "full" | "cmd" | "edits" | "readonly";
const wskClaudePerm = ref<ClaudePerm>("full");
const CLAUDE_PERM_FLAG: Record<ClaudePerm, string> = {
  full: " --dangerously-skip-permissions",
  cmd: ' --permission-mode acceptEdits --allowedTools "Bash"',
  edits: " --permission-mode acceptEdits",
  readonly: ' --allowedTools "Read,Glob,Grep"',
};
function claudePermOf(target: string): ClaudePerm {
  if (target.includes("--dangerously-skip-permissions")) return "full";
  if (target.includes("acceptEdits") && target.includes("Bash")) return "cmd";
  if (target.includes("acceptEdits")) return "edits";
  return "readonly";
}
type AgyPerm = "full" | "auto" | "edits" | "plan";
const wskAgyPerm = ref<AgyPerm>("full");
const AGY_PERM_FLAG: Record<AgyPerm, string> = {
  full: " --dangerously-skip-permissions",
  auto: " --mode auto",
  edits: " --mode accept-edits",
  plan: " --mode plan",
};
function agyPermOf(target: string): AgyPerm {
  if (target.includes("--dangerously-skip-permissions")) return "full";
  if (/--mode(?:=|\s+)auto\b/.test(target)) return "auto";
  if (/--mode(?:=|\s+)plan\b/.test(target)) return "plan";
  return "edits";
}
const wskCliKind = computed<"claude" | "agy" | "opencode" | "codex" | "custom">(() => {
  const t = wskDraft.target.trimStart();
  if (/^claude(\.exe|\.cmd)?\s/i.test(t)) return "claude";
  if (/^agy(\.exe|\.cmd)?\s/i.test(t)) return "agy";
  if (/^opencode(\.exe|\.cmd)?\s/i.test(t)) return "opencode";
  if (/^codex(\.exe|\.cmd)?\s/i.test(t)) return "codex";
  return "custom";
});
const wskIsClaude = computed(() => wskCliKind.value === "claude");
const wskIsAgy = computed(() => wskCliKind.value === "agy");
function wskUseClaude() {
  wskDraft.target = `claude -p "{输入}" --output-format stream-json --verbose${CLAUDE_PERM_FLAG[wskClaudePerm.value]}`;
  if (!wskDraft.name.trim()) wskDraft.name = "让 Claude Code 干活";
  if (!wskDraft.desc.trim()) wskDraft.desc = "用户交代写代码/改文件/整理项目这类要动手干的活的时候";
  wskDraft.confirm = true;
}
function wskUseAgy() {
  wskDraft.target = `agy -p "{输入}" --output-format stream-json${AGY_PERM_FLAG[wskAgyPerm.value]}`;
  if (!wskDraft.name.trim()) wskDraft.name = "Antigravity CLI";
  if (!wskDraft.desc.trim()) wskDraft.desc = "用户点名让 Antigravity / agy 干活，或需要综合编码、文档调研与多步工程任务的时候";
  wskDraft.confirm = true;
}
function wskUseOpencode() {
  wskDraft.target = 'opencode run "{输入}"';
  if (!wskDraft.name.trim()) wskDraft.name = "让 OpenCode 干活";
  if (!wskDraft.desc.trim()) wskDraft.desc = "用户点名让 opencode 做事、或交代轻量小活的时候";
  wskDraft.confirm = true;
}
function wskUseCodex() {
  wskDraft.target = 'codex exec --full-auto "{输入}"';
  if (!wskDraft.name.trim()) wskDraft.name = "让 Codex 干活";
  if (!wskDraft.desc.trim()) wskDraft.desc = "用户点名让 codex 做事、或要第二意见复核代码的时候";
  wskDraft.confirm = true;
}
function wskUseCustomCli() {
  wskDraft.target = "";
  wskDraft.confirm = true;
}
function wskSetClaudePerm(ev: Event) {
  wskClaudePerm.value = (ev.target as HTMLSelectElement).value as ClaudePerm;
  wskUseClaude();
}
function wskSetAgyPerm(ev: Event) {
  wskAgyPerm.value = (ev.target as HTMLSelectElement).value as AgyPerm;
  wskUseAgy();
}
function wskSave() {
  wsSend({ type: "save_work_skill", payload: { skill: {
    id: wskSel.value, name: wskDraft.name, desc: wskDraft.desc, kind: wskDraft.kind,
    target: wskDraft.target, cwd: wskDraft.cwd, confirm: wskDraft.confirm, fallback: wskDraft.fallback,
    timeoutSec: Math.max(0, Math.round(wskDraft.timeoutSec || 0)), updatedAt: "",
  } } });
}
function wskDelete() {
  if (!wskSel.value) return;
  if (!window.confirm(`删掉技能「${wskDraft.name || "未命名"}」？`)) return;
  wsSend({ type: "delete_work_skill", payload: { id: wskSel.value } });
  wskSel.value = ""; wskEditing.value = false;
}
function wskRun() {
  if (!wskSel.value) return;
  wsSend({ type: "run_work_skill", payload: { id: wskSel.value, input: wskRunInput.value } });
}
function wskCancel(id: number) { wsSend({ type: "cancel_work_task", payload: { id } }); }
const WTASK_STATUS: Record<WorkTask["status"], string> = { running: "进行中", done: "已完成", failed: "失败", canceled: "已停止" };

function refresh() {
  wsSend({ type: "get_work_skills" });
  wsSend({ type: "get_work_tasks" });
  wsSend({ type: "get_deliver_agent" });
  wsSend({ type: "get_hands" });
  wsSend({ type: "probe_hands_health" });
  wsSend({ type: "get_file_policy" });
  wsSend({ type: "get_work_grants" });
  if (!installedApps.value.length) wsSend({ type: "get_installed_apps" });
}

function handleMessage(msg: ServerToClient) {
  if (msg.type === "hand_install_log") {
    handLog.value = [...handLog.value, msg.payload.line].slice(-60);
    if (msg.payload.done) handBusy.value = "";
  } else if (msg.type === "file_policy") {
    filePolicy.value = msg.payload;
    if (!rulesDirty.value) rulesDraft.value = msg.payload.rules;
  } else if (msg.type === "hands") {
    hands.value = msg.payload.hands;
  } else if (msg.type === "hands_health") {
    handsHealth.value = msg.payload.items;
    handsCcSwitch.value = msg.payload.ccSwitchInstalled;
    handsProbedAt.value = msg.payload.probedAt;
    handsHealthBusy.value = false;
  } else if (msg.type === "work_skills") {
    workSkills.value = msg.payload.skills;
    if (wskSel.value === "" && wskEditing.value) {
      const newest = [...msg.payload.skills].sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""))[0];
      if (newest) wskSel.value = newest.id;
    } else if (wskSel.value && !msg.payload.skills.some((s) => s.id === wskSel.value)) {
      wskSel.value = "";
      wskEditing.value = false;
    }
  } else if (msg.type === "work_tasks") {
    workTasks.value = msg.payload.tasks;
  } else if (msg.type === "deliver_agent") {
    deliverAgents.value = msg.payload.agents;
    deliverCurrent.value = msg.payload.current;
    deliverCooldowns.value = msg.payload.cooldowns ?? [];
    deliverFallbackOn.value = msg.payload.fallbackOn !== false;
  } else if (msg.type === "work_grants") {
    workGrants.value = msg.payload.grants ?? [];
    workPermitEvents.value = msg.payload.events ?? [];
    workReadbacks.value = msg.payload.readbacks ?? [];
  } else if (msg.type === "installed_apps") {
    installedApps.value = msg.payload.apps;
  }
}

defineExpose({ handleMessage, refresh });
</script>

<template>
      <div class="at-page" v-show="props.active">
        <header class="at-page-head">
          <div class="at-page-title-group">
            
            <h2 class="at-page-title">
              <span class="at-ic-badge accent"><UiIcon name="wrench" :size="16" /></span>
              助手与权限
            </h2>
            <p class="at-page-sub">放手档位、目录边界、可用执行器与已登记技能</p>
          </div>
          <div class="at-page-actions">
            <div class="work-engine-pill">
              <span class="hint-inline">默认执行</span>
              <select :value="deliverCurrent" @change="setDeliverAgent(($event.target as HTMLSelectElement).value)">
                <option v-for="a in deliverAgents" :key="a.id" :value="a.id">{{ a.name }}</option>
              </select>
            </div>
            <nav class="at-seg" role="tablist">
              <button type="button" class="at-seg-btn" :class="{ on: workSubTab === 'policy' }" @click="workSubTab = 'policy'">权限与边界</button>
              <button type="button" class="at-seg-btn" :class="{ on: workSubTab === 'skills' }" @click="workSubTab = 'skills'">执行器与技能 <span class="at-seg-count">{{ workSkills.length }}</span></button>
              <button type="button" class="at-seg-btn" :class="{ on: workSubTab === 'runs' }" @click="workSubTab = 'runs'">任务记录 <span class="at-seg-count">{{ workTasks.length }}</span></button>
            </nav>
          </div>
        </header>

        <div v-if="deliverCooldowns.length" class="at-notice warn">
          <UiIcon name="clock" :size="15" />
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
            <span v-for="c in deliverCooldowns" :key="c.agentId" :title="c.resetText || c.reason">
              冷却中：<b>{{ c.agentName }}</b>（{{ c.reason }}，至 {{ fmtUntil(c.until) }}）
              <button class="wx-btn sm" style="margin-left:6px" @click="clearCooldown(c.agentId)">解除</button>
            </span>
          </div>
        </div>

        <div v-if="workSubTab === 'policy' && filePolicy" class="at-grid-2">
          <div class="stg-tab-stack">
            <section class="at-card">
              <div class="at-card-head">
                <h3 class="at-card-title"><UiIcon name="shield" :size="15" /> 放手档位</h3>
                <span class="at-pill">一件事最多打断你几回</span>
              </div>
              <div class="fp-auto">
                <label v-for="o in AUTO_LEVELS" :key="o.v" class="fp-auto-o" :class="{ on: filePolicy.auto === o.v }">
                  <input type="radio" name="autolevel" :value="o.v" :checked="filePolicy.auto === o.v" @change="setAutoLevel(o.v)" />
                  <span class="fp-auto-t"><b>{{ o.t }}</b><i>{{ o.d }}</i></span>
                </label>
              </div>
              <p class="hint" style="margin:10px 0 6px">
                进禁区、写 `.bat/.exe`、装软件/工具、删除和覆盖无论哪一档都会先问你。
                <span v-if="filePolicy.auto === 'hands_off'" class="fp-warn">
                  「放手办」允许它自行跑命令行，事后可在任务记录复查。
                </span>
              </p>
              <label class="hands-sw" style="margin:8px 0 0">
                <input type="checkbox" :checked="filePolicy.outboundAsk" @change="setOutboundAsk(($event.target as HTMLInputElement).checked)" />
                <span>把东西发到外面先问我（上传/推代码/发邮件）</span>
              </label>
            </section>

            <section class="at-card">
              <div class="at-card-head">
                <h3 class="at-card-title"><UiIcon name="folder" :size="15" /> 文件活动边界</h3>
                <span class="at-pill">桌面随手动，别处先问</span>
              </div>
              <div class="fp-zones">
                <div class="fp-z"><b>免问</b><span>{{ filePolicy.freePlaces.join("、") || "桌面" }}</span></div>
                <div class="fp-z"><b>问一句</b><span>C 盘别处（按目录问）、其他盘（点一次头管整盘）、可执行文件</span></div>
                <div class="fp-z bad"><b>不碰</b><span>{{ filePolicy.forbidden.join("、") }}</span></div>
              </div>
            </section>
          </div>

          <div class="stg-tab-stack">
            <section class="at-card">
              <div class="at-card-head">
                <h3 class="at-card-title"><UiIcon name="folder" :size="15" /> 默认产出位置与自动备份</h3>
                <label class="hands-sw" v-if="filePolicy.outDir">
                  <input type="checkbox" :checked="filePolicy.outShortcut" @change="setOutShortcut(($event.target as HTMLInputElement).checked)" />
                  <span>桌面快捷方式</span>
                </label>
              </div>
              <div class="fp-row">
                <input class="fp-dir" :value="filePolicy.outDir" @change="setOutDir(($event.target as HTMLInputElement).value)" placeholder="留空则默认放桌面" />
              </div>
              <p v-if="filePolicy.outLnk" class="hint" style="margin:6px 0 0">桌面快捷方式：{{ filePolicy.outLnk }}</p>

              <div class="stg-block" style="margin-top:14px;padding-top:14px;border-top:1px solid var(--border-subtle)">
                <div class="at-card-head" style="margin-bottom:8px">
                  <h4 class="ppl-sec-title" style="margin:0">覆盖前自动备份</h4>
                  <label class="hands-sw">
                    <input type="checkbox" :checked="filePolicy.backup.on" @change="setBackup(($event.target as HTMLInputElement).checked)" />
                    <span>开启</span>
                  </label>
                </div>
                <div class="fp-row">
                  <input class="fp-dir" :value="filePolicy.backup.dir" @change="setBackupDir(($event.target as HTMLInputElement).value)" placeholder="备份目录路径" />
                </div>
                <p class="hint" style="margin:6px 0 0">仅在覆盖已有文件时留原样备份，改错随时可找回。</p>
              </div>
            </section>

            <section class="at-card">
              <div class="at-card-head">
                <h3 class="at-card-title"><UiIcon name="book" :size="15" /> 你给它定的规矩</h3>
                <span class="at-pill">每次干活前必读</span>
              </div>
              <textarea class="fp-rules" v-model="rulesDraft" rows="4" placeholder="比如：写完文件先告诉我放哪儿了；别一次改一堆东西；拿不准就先问我"></textarea>
              <div class="fp-row" style="margin-top:8px">
                <button class="wx-btn sm primary" :disabled="!rulesDirty" @click="saveRules">{{ rulesDirty ? "保存规矩" : "已保存" }}</button>
                <span class="hint-inline">保存后下一次干活即生效</span>
              </div>
              <details class="fp-book">
                <summary>查看完整干活总纲</summary>
                <pre>{{ filePolicy.handbook }}</pre>
              </details>
            </section>

            <details class="at-card stg-fold">
              <summary>
                <span><UiIcon name="lock" :size="14" /> 24 小时临时授权与近期记录</span>
                <small>生效 {{ workGrants.length }} · 记录 {{ workPermitEvents.length }}</small>
              </summary>
              <div class="stg-fold-body">
                <div class="wx-tool-row" style="margin-bottom:8px">
                  <input class="wx-text-in" v-model="newGrantScope" placeholder="给某个目录批 24 小时免问（禁区不放行）" />
                  <button class="wx-btn sm" @click="add24hGrant">批 24 小时</button>
                </div>
                <div v-if="workGrants.length" style="margin-bottom:8px">
                  <div v-for="g in workGrants" :key="g.id" style="display:flex;align-items:center;gap:8px;font-size:12px;margin:4px 0">
                    <span class="todo-tag">24h</span>
                    <span>{{ g.scope }}</span>
                    <span class="hint-inline">至 {{ fmtUntil(g.until) }}</span>
                    <button class="link-btn" @click="revokeGrant(g.id)">撤销</button>
                  </div>
                </div>
                <div v-if="workReadbacks.length" class="hint" style="margin-bottom:6px">
                  支持结果检查的操作：{{ workReadbacks.map((r) => `${r.action}（${r.label}）`).join("、") }}
                </div>
                <div v-if="workPermitEvents.length">
                  <div v-for="(ev, idx) in workPermitEvents.slice(0, 12)" :key="idx" style="font-size:12px;margin:3px 0;opacity:.9">
                    <span>[{{ fmtUntil(ev.at) }}]</span>
                    <span class="todo-tag" :class="ev.plan === 'floor' ? 'warn' : ''">{{ ev.outcome }}</span>
                    <span>{{ ev.title }}</span>
                    <span class="hint-inline">（{{ ev.why }}）</span>
                  </div>
                </div>
                <p v-else class="at-empty" style="padding:8px 0">近期还没有干活权限记录。</p>
              </div>
            </details>
          </div>
        </div>

        <div v-else-if="workSubTab === 'skills'" class="stg-tab-stack">
          <section class="at-card">
            <div class="at-card-head">
              <h3 class="at-card-title"><UiIcon name="zap" :size="15" /> 外部执行器</h3>
              <span class="at-pill">必须由你手动点开</span>
            </div>
            <div class="hands-row" v-for="h in hands" :key="h.id" :class="{ off: !h.installed }">
              <label class="hands-sw">
                <input type="checkbox" :checked="h.enabled" :disabled="!h.installed" @change="setHand(h.id, ($event.target as HTMLInputElement).checked)" />
                <b>{{ h.name }}</b>
              </label>
              <span class="hands-tag" :class="h.installed ? (h.enabled ? 'on' : 'idle') : 'no'">
                {{ h.installed ? (h.enabled ? "已启用" : "已装未开") : "未安装" }}
              </span>
              <span class="hands-good">{{ h.good }}</span>
              <span class="hands-proj" v-if="h.canProject" :class="{ dim: !h.projectCount }">
                {{ h.projectCount ? `投 ${h.projectCount} 技能` : "可投技能" }}
              </span>
              <code class="hands-path" v-if="h.binPath">{{ h.binPath }}</code>
              <button v-if="!h.installed && h.installCmd" class="wx-btn sm" :disabled="handBusy === h.id" :title="h.installCmd" @click="installHand(h.id)">
                {{ handBusy === h.id ? "安装中…" : "装上" }}
              </button>
              <button v-else-if="h.installed && h.undoCmd" class="wx-btn sm" :disabled="handBusy === h.id" :title="h.undoCmd" @click="uninstallHand(h.id)">
                {{ handBusy === h.id ? "卸载中…" : "卸载" }}
              </button>
            </div>
            <div v-if="handLog.length" class="hands-log">
              <div v-for="(l, i) in handLog" :key="i">{{ l }}</div>
            </div>
            <div style="margin-top:12px; padding-top:12px; border-top:1px solid var(--border-subtle, rgba(128,128,128,0.16));">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px; flex-wrap:wrap;">
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                  <b style="font-size:13px;">外部助手连接与额度检测</b>
                  <span v-if="handsCcSwitch" class="at-pill" style="background:rgba(52,199,89,0.12); color:#1f8a4c;">已检测到 cc-switch</span>
                  <span v-if="handsProbedAt" class="hint-inline" style="font-size:12px;">上次检测：{{ appHms(handsProbedAt) }}</span>
                </div>
                <button class="wx-btn sm" :disabled="handsHealthBusy" @click="probeHandsHealth(true)">
                  {{ handsHealthBusy ? "探活中…" : "重新检测" }}
                </button>
              </div>
              <div v-if="handsHealth.length" style="display:flex; flex-direction:column; gap:6px;">
                <div v-for="item in handsHealth" :key="item.id" class="hands-row" :class="{ off: !item.installed || item.status === 'cooldown' }">
                  <b>{{ item.name }}</b>
                  <span class="hands-tag" :class="item.status === 'ready' ? 'on' : item.status === 'cooldown' ? 'no' : 'idle'">
                    {{ item.status === "ready" ? "可用" : item.status === "cooldown" ? "已冷却跳过" : item.status === "no_auth" ? "缺认证" : "未安装" }}
                  </span>
                  <code v-if="item.version" class="hands-path">{{ item.version }}</code>
                  <span class="hands-good">{{ item.note }}</span>
                  <button
                    v-if="item.installed && item.id !== 'dsh'"
                    class="wx-btn sm"
                    @click="toggleHandCooldown(item)"
                  >
                    {{ item.status === "cooldown" ? "恢复可用" : "标为无额度" }}
                  </button>
                </div>
              </div>
              <p v-else class="hint-inline" style="margin:4px 0 0; font-size:12px;">点击「重新检测」查看本机 CLI 真实安装、认证与额度冷却状态（不消耗费用）。</p>
            </div>
          </section>

          <section class="at-card">
            <div class="at-card-head">
              <h3 class="at-card-title"><UiIcon name="wrench" :size="15" /> 已登记技能</h3>
              <span class="at-pill">只执行登记过的，绝不自创命令</span>
            </div>
            <div class="pcard-layout">
              <div class="pcard-list">
                <div v-for="s in workSkills" :key="s.id" class="pcard-item" :class="{ sel: wskSel === s.id }" @click="wskSel = s.id">
                  <b>{{ s.name }}</b>
                  <span class="wsk-kind">{{ KIND_LABEL[s.kind] }}</span>
                </div>
                <div v-if="wskSel === '' && wskEditing" class="pcard-item sel"><b>{{ wskDraft.name || "（新技能·未保存）" }}</b></div>
                <button class="pcard-new" @click="wskNew('app')">＋ 打开应用 / 网址</button>
                <button class="pcard-new" @click="wskNew('command')">＋ 执行一条命令</button>
                <button class="pcard-new" @click="wskNew('agent')">＋ CLI 智能体（如 Claude Code / Antigravity）</button>
              </div>
              <div class="pcard-form" v-if="wskEditing">
                <div class="wsk-kinds">
                  <label><input type="radio" value="app" v-model="wskDraft.kind" /> 打开应用/文件/网址</label>
                  <label><input type="radio" value="command" v-model="wskDraft.kind" /> 执行一条命令</label>
                  <label><input type="radio" value="agent" v-model="wskDraft.kind" /> CLI 智能体（长活）</label>
                </div>
                <label class="pcard-field"><span>技能名</span>
                  <input v-model="wskDraft.name" placeholder="比如：打开网易云音乐 / 让 Claude Code 干活" />
                </label>
                <label class="pcard-field"><span>什么时候用</span>
                  <input v-model="wskDraft.desc" placeholder="比如：用户叫我放歌/打开网易云的时候" />
                </label>
                <template v-if="wskDraft.kind === 'app'">
                  <label class="pcard-field"><span>搜开始菜单应用</span>
                    <input v-model="appSearch" placeholder="输入应用名搜索，点一下自动填好" />
                  </label>
                  <div class="wsk-apps" v-if="appMatches.length">
                    <button v-for="a in appMatches" :key="a.path" class="wsk-app" @click="wskPickApp(a)">{{ a.name }}</button>
                  </div>
                  <label class="pcard-field"><span>目标路径或网址</span>
                    <input v-model="wskDraft.target" placeholder="https://... 或 C:\...\app.exe" />
                  </label>
                </template>
                <template v-else>
                  <template v-if="wskDraft.kind === 'agent'">
                    <div class="wsk-cli-presets">
                      <button class="wsk-app" :class="{ sel: wskCliKind === 'claude' }" @click="wskUseClaude()">Claude Code</button>
                      <button class="wsk-app" :class="{ sel: wskCliKind === 'agy' }" @click="wskUseAgy()">Antigravity CLI</button>
                      <button class="wsk-app" :class="{ sel: wskCliKind === 'opencode' }" @click="wskUseOpencode()">OpenCode</button>
                      <button class="wsk-app" :class="{ sel: wskCliKind === 'codex' }" @click="wskUseCodex()">Codex</button>
                      <button class="wsk-app" :class="{ sel: wskCliKind === 'custom' }" @click="wskUseCustomCli()">自定义</button>
                    </div>
                    <label v-if="wskIsClaude" class="pcard-field"><span>权限模式</span>
                      <select :value="wskClaudePerm" @change="wskSetClaudePerm">
                        <option value="full">全自动（推荐配合先问我一声）</option>
                        <option value="cmd">改文件 + 跑命令（推荐，可建 Office 文档）</option>
                        <option value="edits">只许改文件（跑命令会被拦）</option>
                        <option value="readonly">只读调研（只看不改）</option>
                      </select>
                    </label>
                    <label v-else-if="wskIsAgy" class="pcard-field"><span>权限模式</span>
                      <select :value="wskAgyPerm" @change="wskSetAgyPerm">
                        <option value="full">全自动（免权限确认，推荐配合先问我一声）</option>
                        <option value="auto">自动模式（安全操作自动放行，需本机沙箱）</option>
                        <option value="edits">自动改文件（仅自动批准工作区文件修改）</option>
                        <option value="plan">只读规划（只分析调研不改文件）</option>
                      </select>
                    </label>
                  </template>
                  <label class="pcard-field"><span>命令行（{输入} 会替换成你的指令）</span>
                    <textarea v-model="wskDraft.target" rows="3" :placeholder="wskDraft.kind === 'agent' ? 'codex exec &quot;{输入}&quot;' : 'shutdown /s /t 600'"></textarea>
                  </label>
                  <label class="pcard-field"><span>工作目录（可空）</span>
                    <input v-model="wskDraft.cwd" placeholder="例如：D:\my-project" />
                  </label>
                  <label class="pcard-field wsk-num"><span>超时（秒，0=默认）</span>
                    <input type="number" v-model.number="wskDraft.timeoutSec" min="0" />
                  </label>
                </template>
                <label class="wsk-check"><input type="checkbox" v-model="wskDraft.confirm" /> 执行前先问我一声</label>
                <label class="wsk-check" v-if="wskDraft.kind !== 'app'"><input type="checkbox" v-model="wskDraft.fallback" /> 设为默认助手（无匹配技能时由它处理，执行前先询问）</label>
                <label class="pcard-field" v-if="wskSel && wskNeedsInput"><span>试跑测试输入</span>
                  <input v-model="wskRunInput" placeholder="测试用任务描述" />
                </label>
                <div class="pcard-actions">
                  <button class="pcard-save" :disabled="!wskDraft.name.trim() || !wskDraft.target.trim()" @click="wskSave()">{{ wskSel ? "保存修改" : "保存新技能" }}</button>
                  <button v-if="wskSel" class="pcard-use wsk-try" @click="wskRun()">▶ 试跑一次</button>
                  <button v-if="wskSel" class="pcard-del" @click="wskDelete()">删除</button>
                </div>
              </div>
              <div class="pcard-form" v-else><p class="at-empty">左侧选一个技能编辑，或点「＋」新建。</p></div>
            </div>
          </section>
        </div>

        <!-- Tab 3：任务记录 -->
        <section v-else class="at-card wtask-list">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="list-checks" :size="15" /> 本次运行任务记录</h3>
            <span class="at-pill">{{ workTasks.length }} 条</span>
          </div>
          <p class="at-card-desc">本次运行期间触发过的干活记录（大脑重启后清空）。</p>
          <p v-if="workTasks.length === 0" class="at-empty">还没跑过任务，可在「执行器与技能」里试跑或直接交代桌宠。</p>
          <div v-for="t in workTasks" :key="t.id" class="wtask-row">
            <div class="wtask-head">
              <b>{{ t.skillName }}</b>
              <span class="wtask-status" :class="t.status">{{ WTASK_STATUS[t.status] }}</span>
              <span class="wtask-time">{{ fmtTime(t.startedAt) }}</span>
              <span class="wtask-src">{{ t.source === 'chat' ? '聊天触发' : '试跑' }}</span>
              <span v-if="t.input" class="wtask-input" :title="t.input">「{{ t.input }}」</span>
              <button v-if="t.status === 'running'" class="pcard-del wtask-stop" @click="wskCancel(t.id)">停止</button>
              <button v-for="a in redoAgents(t)" :key="a.id" class="wtask-redo" @click="redoTask(t.id, a.id)">换给 {{ a.name.replace("（默认）", "") }} 重做</button>
            </div>
            <pre v-if="t.output.trim()" class="wtask-out">{{ t.output.trim() }}</pre>
          </div>
        </section>
      </div>
</template>
