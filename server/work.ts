import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { dataPath } from "./paths";
import type { WorkSkill, WorkTask, WorkSkillKind } from "../shared/protocol";
import { humanizeAgentLine, humanizeChunk } from "./agentStream";
import { failStaleWorkTasks, loadWorkTasks, maxWorkTaskId, pruneWorkTasks, saveWorkTask } from "./worklog";
import { projectInto } from "./handProject";
import { buildMatchedSkillContext } from "./skills/SkillRegistry";
import { PET_TOOLS_ID, petToolsServer, refreshPetToolsState } from "./dshAcp";
import { widenAllowedTools } from "./handPermit";
import { readMcpConfig } from "./mcp/McpRegistry";
import {
  AGENT_HUB_CAPABILITY_ID,
  AgentHubHttpError,
  AgentHubWorkProvider,
  loadAgentHubProviderConfig,
} from "./agenthub/AgentHubWorkProvider";
import type { ExternalWorkTask, WorkFeedback, WorkProvider } from "./work/WorkProvider";

const SKILLS_PATH = dataPath("work-skills.json");

function readSkillsFile(): WorkSkill[] {
  try {
    const j = JSON.parse(fs.readFileSync(SKILLS_PATH, "utf8"));
    if (Array.isArray(j?.skills)) {
      return j.skills.map((s: Record<string, unknown>) => ({ cwd: "", confirm: false, timeoutSec: 0, ...s })) as WorkSkill[];
    }
  } catch {  }
  return [];
}
function writeSkillsFile(skills: WorkSkill[]): void {
  fs.writeFileSync(SKILLS_PATH, JSON.stringify({ skills }, null, 2), "utf8");
}

export function listWorkSkills(): WorkSkill[] { return readSkillsFile(); }

const KEYS_NOT_FOR_FALLBACK = ["BOCHA_API_KEY", "VISION_API_KEY", "OPENAI_API_KEY"] as const;

export function childEnv(base: NodeJS.ProcessEnv, skill: Pick<WorkSkill, "fallback">): NodeJS.ProcessEnv {
  const env = { ...base };
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  if (skill.fallback) for (const k of KEYS_NOT_FOR_FALLBACK) delete env[k];
  return env;
}

export function resolveCwd(skill: Pick<WorkSkill, "cwd" | "name">): string {
  const want = (skill.cwd || "").trim();
  if (!want) return os.homedir();
  if (fs.existsSync(want)) return want;
  try {
    fs.mkdirSync(want, { recursive: true });
    console.log(`[干活] 「${skill.name}」的工作目录不存在，已新建：${want}`);
    return want;
  } catch (e) {
    console.warn(`[干活] ⚠ 「${skill.name}」的工作目录建不出来（${want}）：${e instanceof Error ? e.message : e}——这次退回主目录跑`);
    return os.homedir();
  }
}

export function looksLikeRetry(text: string): boolean {
  const t = (text || "").replace(/\s/g, "");
  if (!t || t.length > 20) return false;
  return /(再|重新|重)(试|来|跑|弄|做|搞)|再跑一(次|遍)|重来一遍|再来一(次|遍)/.test(t);
}

export function wantTooVague(text: string): string {
  const raw = String(text || "");
  const t = raw.replace(/[\s，。！？、~～]/g, "");
  if (looksLikeRetry(raw)) return "只是个指代，没说是哪件事";
  if (!t || t.length < 4) return "太短了，等于没交代";
  const ANSWER_HEAD = /^(嗯+|哦+|噢+|啊+|唉+|好的?|行吧?|对(的|啊)?|是(的|啊)?|可以|没错|OK|ok|Ok|Yes|yes)([，。、~～!！\s]|$)/;
  if (!ANSWER_HEAD.test(raw.trim())) return "";
  const ORDER = /(帮我|给我|替我|你去|去把|把它|新建|建个|建一个|创建|生成|写个|写一个|写上|做个|做一个|弄个|安装|装个|装一个|下载|下个|打开|启动|运行|跑一下|查一下|搜一下|找一下|删掉|改成|整理|复制|移动|重命名|导出|发给)/;
  if (ORDER.test(raw)) return "";
  return "这像是在回答你上一句，不是在派一件活";
}

export function looksLikeReference(text: string): boolean {
  const t = (text || "").replace(/\s/g, "");
  if (!t || t.length > 24) return false;
  if (!/(那个|这个|那件|这件|刚才|刚说|上次|上回|之前|前面|上面那)/.test(t)) return false;
  return !/(新建|建一?个|创建|写一?[个份]|改|删|读|打开|整理|总结|发|存|导出|生成|装|跑|执行)/.test(t);
}

export function canBeFallback(kind: WorkSkillKind): boolean {
  return kind === "command" || kind === "agent";
}

export function saveWorkSkill(input: WorkSkill): WorkSkill[] {
  const skills = readSkillsFile();
  const s: WorkSkill = {
    id: (input.id || "").trim() || `sk_${Date.now().toString(36)}`,
    name: (input.name || "").trim().slice(0, 40),
    desc: (input.desc || "").trim().slice(0, 200),
    kind: (["app", "command", "agent"] as const).includes(input.kind) ? input.kind : "command",
    target: (input.target || "").trim().slice(0, 600),
    cwd: (input.cwd || "").trim().slice(0, 260),
    confirm: !!input.confirm,
    fallback: !!input.fallback && canBeFallback(input.kind),
    timeoutSec: Math.max(0, Math.min(6 * 3600, Math.round(input.timeoutSec || 0))),
    updatedAt: new Date().toISOString(),
  };
  if (!s.name || !s.target) return skills;
  const i = skills.findIndex((x) => x.id === s.id);
  if (i >= 0) skills[i] = s; else skills.push(s);
  writeSkillsFile(skills);
  console.log(`[干活] 技能已保存：${s.name}（${s.kind}）`);
  return skills;
}

export function deleteWorkSkill(id: string): WorkSkill[] {
  const skills = readSkillsFile().filter((s) => s.id !== id);
  writeSkillsFile(skills);
  return skills;
}

const MAX_TASKS = 30;
const MAX_OUTPUT = 4000;
let tasks: WorkTask[] = [];
const procs = new Map<number, ChildProcess>();
const agentHubTimers = new Map<number, ReturnType<typeof setTimeout>>();
let nextTaskId = 1;

let agentHubProviderOverride: WorkProvider | null | undefined;
let agentHubProviderCache: WorkProvider | null | undefined;

export function setAgentHubWorkProviderForTests(provider: WorkProvider | null | undefined): void {
  for (const timer of agentHubTimers.values()) clearTimeout(timer);
  agentHubTimers.clear();
  agentHubProviderOverride = provider;
  agentHubProviderCache = undefined;
}

function agentHubProvider(): WorkProvider | null {
  if (agentHubProviderOverride !== undefined) return agentHubProviderOverride;
  if (agentHubProviderCache !== undefined) return agentHubProviderCache;
  try {
    const config = loadAgentHubProviderConfig();
    agentHubProviderCache = config ? new AgentHubWorkProvider(config) : null;
  } catch (error) {
    console.warn(`[AgentHub] 配置不可用：${error instanceof Error ? error.message : error}`);
    agentHubProviderCache = null;
  }
  return agentHubProviderCache;
}

export const AGENT_HUB_WORK_DESCRIPTION = "主人明确要把一件需要多步处理、CLI/Agent 执行、可能持续较久或跨重启继续的复杂任务交出去时用我。普通聊天、立即能完成的本地查看、打开应用、已有专用技能或 MCP 能力都不用。";

const AGENT_HUB_SKILL: WorkSkill = {
  id: AGENT_HUB_CAPABILITY_ID,
  name: "AgentHub 长任务",
  desc: AGENT_HUB_WORK_DESCRIPTION,
  kind: "agent",
  target: "{输入}",
  cwd: "",
  confirm: false,
  timeoutSec: 0,
  updatedAt: "",
};

export function agentHubWorkSkill(): WorkSkill | null {
  return agentHubProvider() ? { ...AGENT_HUB_SKILL } : null;
}

export function isAgentHubWorkSkill(skill: Pick<WorkSkill, "id">): boolean {
  return skill.id === AGENT_HUB_CAPABILITY_ID;
}

function agentHubPollInterval(provider: WorkProvider): number {
  return provider instanceof AgentHubWorkProvider ? provider.config.pollIntervalMs : 3000;
}

function clearAgentHubTimer(taskId: number): void {
  const timer = agentHubTimers.get(taskId);
  if (timer) clearTimeout(timer);
  agentHubTimers.delete(taskId);
}

function scheduleAgentHub(task: WorkTask, action: () => Promise<void>, provider: WorkProvider): void {
  if (task.status !== "running") return;
  clearAgentHubTimer(task.id);
  const timer = setTimeout(() => void action(), agentHubPollInterval(provider));
  timer.unref();
  agentHubTimers.set(task.id, timer);
}

export function initWorkTasks(): void {
  for (const timer of agentHubTimers.values()) clearTimeout(timer);
  agentHubTimers.clear();
  const stale = failStaleWorkTasks("（大脑重启了，这个任务没跟上来）");
  pruneWorkTasks();
  tasks = loadWorkTasks(MAX_TASKS);
  nextTaskId = maxWorkTaskId() + 1;
  console.log(`[干活] 任务记录已恢复 ${tasks.length} 条${stale ? `，其中 ${stale} 条上次没收尾的已据实标为失败` : ""}`);
  setTimeout(() => { void prewarmInstalledApps(); }, 4000).unref();
  const pending = tasks.filter((t) => t.status === "running" && t.provider === "agenthub");
  queueMicrotask(() => resumeAgentHubTasks(pending));
  const queued = loadQueuedWork();
  if (queued.length) {
    saveQueuedWork([]);
    console.log(`[干活] 重启恢复 ${queued.length} 件排队中未开跑的任务`);
    queueMicrotask(() => resumeQueuedWork(queued));
  }
}

export type WorkEvent =
  | { kind: "tasks_changed" }
  | { kind: "task_started"; task: WorkTask }
  | { kind: "task_done"; task: WorkTask };
let notify: (ev: WorkEvent) => void = () => {};
export function onWorkEvent(cb: (ev: WorkEvent) => void): void { notify = cb; }

export function listWorkTasks(): WorkTask[] { return tasks; }
export function runningWorkTasks(): WorkTask[] { return tasks.filter((t) => t.status === "running"); }

export function fillInput(template: string, input: string): string {
  const safe = String(input || "")
    .replace(/\0/g, "")
    .replace(/[\r\n]+/g, " ")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/`/g, "``")
    .replace(/"/g, '`"')
    .replace(/\$/g, "`$");
  return template.replace(/\{输入\}/g, safe).replace(/\{input\}/gi, safe);
}

export const AGENT_QUEUE_MAX = 1;
export interface QueuedWorkItem {
  id: string;
  skillId: string;
  skillName: string;
  input: string;
  source: WorkTask["source"];
  permit: string[];
  cwd?: string;
  enqueuedAt: number;
}
let queueFileOverride: string | null = null;
export function _setWorkQueueFileForTest(p: string | null): void { queueFileOverride = p; }
const workQueuePath = () => queueFileOverride ?? dataPath("work-queue.json");
function loadQueuedWork(): QueuedWorkItem[] {
  try {
    const j = JSON.parse(fs.readFileSync(workQueuePath(), "utf8"));
    return Array.isArray(j) ? j.filter((x): x is QueuedWorkItem => !!x && typeof x.id === "string" && typeof x.skillId === "string") : [];
  } catch { return []; }
}
function saveQueuedWork(items: readonly QueuedWorkItem[]): void {
  try {
    const p = workQueuePath();
    if (!items.length) { fs.rmSync(p, { force: true }); return; }
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(items, null, 1), "utf8");
    try { fs.renameSync(tmp, p); } catch { fs.copyFileSync(tmp, p); fs.rmSync(tmp, { force: true }); }
  } catch (e) { console.warn("[干活] 排队记录没存上（不影响执行）：", e instanceof Error ? e.message : e); }
}
const agentQueue: { item: QueuedWorkItem; run: () => void }[] = [];
const queuedRunning = new Set<number>();
export function queuedWorkTasks(): QueuedWorkItem[] { return agentQueue.map((x) => ({ ...x.item, permit: [...x.item.permit] })); }
function syncQueueDisk(): void { saveQueuedWork(agentQueue.map((x) => x.item)); }
function drainAgentQueue(): void {
  const next = agentQueue.shift();
  if (!next) return;
  syncQueueDisk();
  next.run();
}
function resumeQueuedWork(items: readonly QueuedWorkItem[]): void {
  const skills = listWorkSkills();
  for (const it of items) {
    const sk = skills.find((s) => s.id === it.skillId);
    if (!sk) { console.warn(`[干活] 恢复排队跳过「${it.skillName}」：技能已不存在`); continue; }
    startWorkTaskQueued(sk, it.input, it.source, it.permit, it.cwd ? { cwd: it.cwd } : {});
  }
}
export function _resetAgentQueueForTest(): void { agentQueue.length = 0; queuedRunning.clear(); saveQueuedWork([]); }
export function startWorkTaskQueued(...args: Parameters<typeof startWorkTask>): void {
  const [skill, input, source, permit = [], opts = {}] = args;
  const go = () => { const t = startWorkTask(skill, input, source, permit, opts); if (t.status === "running") queuedRunning.add(t.id); else drainAgentQueue(); };
  if (queuedRunning.size < AGENT_QUEUE_MAX) go();
  else {
    const item: QueuedWorkItem = { id: `q_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`, skillId: skill.id, skillName: skill.name, input: String(input || "").slice(0, 500), source, permit: [...permit], ...(opts.cwd ? { cwd: opts.cwd } : {}), enqueuedAt: Date.now() };
    agentQueue.push({ item, run: go });
    syncQueueDisk();
    console.log(`[干活] 「${skill.name}」手上已经有 ${queuedRunning.size} 件在做，这件落盘排队（前面还有 ${agentQueue.length - 1} 件）`);
  }
}

export function lastLine(output: string): string {
  const lines = output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return (lines[lines.length - 1] ?? "").slice(0, 150);
}

export function taskFolderOf(t: Pick<WorkTask, "cwd" | "input">): string {
  return t.cwd || /任务文件夹「([^」]+)」/.exec(t.input)?.[1] || "";
}

function endTask(task: WorkTask, status: WorkTask["status"], tail = ""): void {
  if (task.status !== "running") return;
  if (queuedRunning.delete(task.id)) setImmediate(() => drainAgentQueue());
  clearAgentHubTimer(task.id);
  task.status = status;
  task.endedAt = new Date().toISOString();
  if (tail) task.output = (task.output + "\n" + tail).slice(-MAX_OUTPUT);
  procs.delete(task.id);
  saveWorkTask(task);
  const why = status === "failed" ? lastLine(task.output) : "";
  console.log(`[干活] 任务「${task.skillName}」${status === "done" ? "完成" : status === "failed" ? "失败" : "已取消"}${why ? `：${why}` : ""}`);
  notify({ kind: "tasks_changed" });
  notify({ kind: "task_done", task });
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  try { execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => {}); } catch {  }
}

export function startWorkTask(
  skill: WorkSkill, input: string, source: WorkTask["source"],
  permit: readonly string[] = [],
  opts: { cwd?: string } = {},
): WorkTask {
  const task: WorkTask = {
    id: nextTaskId++,
    skillId: skill.id, skillName: skill.name, kind: skill.kind,
    input: (input || "").slice(0, 500),
    status: "running", output: "",
    startedAt: new Date().toISOString(), endedAt: "",
    source, provider: "local",
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
  };
  tasks.unshift(task);
  if (tasks.length > MAX_TASKS) tasks.length = MAX_TASKS;
  saveWorkTask(task);
  console.log(`[干活] 开始任务「${skill.name}」（${skill.kind}${task.input ? `，输入：${task.input.slice(0, 60)}` : ""}）`);
  notify({ kind: "tasks_changed" });
  notify({ kind: "task_started", task });

  if (skill.kind === "app") {
    const rawTarget = String(skill.target || "").trim();
    if (!rawTarget || /[\r\n\0]/.test(rawTarget)) {
      endTask(task, "failed", "无效的应用路径或地址");
      return task;
    }
    const isDirectExe = /\.exe$/i.test(rawTarget) && fs.existsSync(rawTarget);
    const child = isDirectExe
      ? spawn(rawTarget, [], { detached: true, stdio: "ignore" })
      : spawn("explorer.exe", [rawTarget], { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", (e) => endTask(task, "failed", `打不开：${e.message}`));
    child.on("exit", (code) => endTask(task, code === 0 || (!isDirectExe && code === 1) ? "done" : "failed", code === 0 || (!isDirectExe && code === 1) ? "已打开" : `启动退出码 ${code}`));
    child.unref();
    return task;
  }

  refreshPetToolsState();
  const own = skill.kind === "agent" ? petToolsServer() : null;
  const skillCtx = skill.kind === "agent" ? buildMatchedSkillContext(task.input) : "";
  const effectiveInput = skillCtx ? `${task.input}\n\n${skillCtx}` : task.input;
  const projected = projectInto(fillInput(skill.target, effectiveInput), readMcpConfig(), undefined, own ? [own] : []);
  if (projected.count) console.log(`[投影] 把 ${projected.count} 台 MCP 服务器（含桌宠自己的工具）投给了「${skill.name}」${projected.strict ? "，它这一趟只能用这些" : ""}`);
  else if (skill.kind === "agent") console.log(`[投影] 没往「${skill.name}」投技能：${projected.why}`);
  const perms = own && projected.count ? [...permit, `mcp__${PET_TOOLS_ID}`] : permit;
  const widened = perms.length ? widenAllowedTools(projected.command, perms) : null;
  if (widened?.added.length) console.log(`[权限] 这一趟给「${skill.name}」多放了：${widened.added.join("、")}（只这一趟，没改主人登记的命令）`);
  else if (permit.length) console.log(`[权限] 没给「${skill.name}」加权限：${widened?.why || "没什么可加的"}`);
  const cmd = widened?.added.length ? widened.command : projected.command;
  const full = `chcp 65001 | Out-Null; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; ${cmd}`;
  const cwd = opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : resolveCwd(skill);
  const env = childEnv(process.env, skill);
  const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", full], { cwd, env, windowsHide: true });
  procs.set(task.id, child);

  let throttle: ReturnType<typeof setTimeout> | null = null;
  let pendingLine = "";
  const onData = (buf: Buffer) => {
    const { text, rest } = humanizeChunk(pendingLine, buf.toString("utf8"));
    pendingLine = rest;
    if (text) task.output = (task.output + text).slice(-MAX_OUTPUT);
    if (!throttle) throttle = setTimeout(() => { throttle = null; saveWorkTask(task); notify({ kind: "tasks_changed" }); }, 1500);
  };
  child.stdout?.on("data", onData);
  child.stderr?.on("data", onData);

  const timeoutMs = (skill.timeoutSec || (skill.kind === "agent" ? 1800 : 120)) * 1000;
  const timer = setTimeout(() => {
    if (task.status === "running") { killTree(child.pid); endTask(task, "failed", `超时（${Math.round(timeoutMs / 1000)}秒没跑完，已停止）`); }
  }, timeoutMs);

  child.on("error", (e) => { clearTimeout(timer); endTask(task, "failed", `启动失败：${e.message}`); });
  child.on("exit", (code) => {
    clearTimeout(timer);
    if (pendingLine.trim()) {
      const last = humanizeAgentLine(pendingLine);
      if (last) task.output = (task.output + last).slice(-MAX_OUTPUT);
      pendingLine = "";
    }
    if (throttle) { clearTimeout(throttle); throttle = null; }
    endTask(task, code === 0 ? "done" : "failed", code === 0 ? "" : `退出码 ${code}`);
  });
  return task;
}

export interface StartAgentHubTaskOptions {
  conversationId?: string;
}

export function startAgentHubTask(
  input: string,
  source: WorkTask["source"],
  options: StartAgentHubTaskOptions = {},
): WorkTask {
  const task: WorkTask = {
    id: nextTaskId++,
    skillId: AGENT_HUB_CAPABILITY_ID,
    skillName: "AgentHub 长任务",
    kind: "agent",
    input: String(input || "").trim().slice(0, 500),
    status: "running",
    output: "",
    startedAt: new Date().toISOString(),
    endedAt: "",
    source,
    provider: "agenthub",
    requestId: `partita.${randomUUID()}`,
    conversationId: options.conversationId || `partita.${randomUUID()}`,
    externalState: "submitting",
  };
  tasks.unshift(task);
  if (tasks.length > MAX_TASKS) tasks.length = MAX_TASKS;
  saveWorkTask(task);
  notify({ kind: "tasks_changed" });
  notify({ kind: "task_started", task });
  queueMicrotask(() => void submitAgentHubTask(task, options));
  return task;
}

export const DSH_SKILL_ID = "builtin:dsh";

export function startDshTask(input: string, source: WorkTask["source"], cwd?: string): WorkTask {
  const task: WorkTask = {
    id: nextTaskId++,
    skillId: DSH_SKILL_ID, skillName: "自己动手", kind: "agent",
    input: String(input || "").trim().slice(0, 500),
    status: "running", output: "",
    startedAt: new Date().toISOString(), endedAt: "",
    source, provider: "local",
    ...(cwd ? { cwd } : {}),
  };
  tasks.unshift(task);
  if (tasks.length > MAX_TASKS) tasks.length = MAX_TASKS;
  saveWorkTask(task);
  console.log(`[干活] 开始任务「${task.skillName}」（dsh${task.input ? `，${task.input.slice(0, 60)}` : ""}）`);
  notify({ kind: "tasks_changed" });
  notify({ kind: "task_started", task });
  return task;
}

export function endDshTask(task: WorkTask, ok: boolean, tail = ""): void {
  endTask(task, ok ? "done" : "failed", tail);
}

function resumeAgentHubTasks(pending: readonly WorkTask[]): void {
  const provider = agentHubProvider();
  for (const task of pending) {
    if (task.status !== "running" || task.provider !== "agenthub") continue;
    if (!provider) {
      task.externalState = "provider_unavailable";
      saveWorkTask(task);
      continue;
    }
    if (task.externalTaskId) void pollAgentHubTask(task, provider);
    else if (task.requestId && task.conversationId) void submitAgentHubTask(task);
    else {
      task.externalState = "resume_data_missing";
      endTask(task, "failed", "AgentHub 任务缺少恢复所需的编号，无法继续跟踪");
    }
  }
}

async function submitAgentHubTask(task: WorkTask, options: StartAgentHubTaskOptions = {}): Promise<void> {
  clearAgentHubTimer(task.id);
  if (task.status !== "running") return;
  const provider = agentHubProvider();
  if (!provider) {
    task.externalState = "provider_unavailable";
    endTask(task, "failed", "AgentHub 尚未配置或当前不可用，任务没有提交");
    return;
  }
  task.externalState = "submitting";
  saveWorkTask(task);
  notify({ kind: "tasks_changed" });
  try {
    const ref = await provider.submit({
      idempotencyKey: task.requestId || "",
      conversationId: task.conversationId || "",
      task: task.input,
    });
    task.externalTaskId = ref.externalTaskId;
    task.externalTaskCode = ref.taskCode;
    task.agent = ref.agent;
    task.routeId = ref.routeId;
    task.target = ref.target;
    task.externalState = "submitted";
    saveWorkTask(task);
    notify({ kind: "tasks_changed" });
    if (task.status !== "running") {
      void provider.cancel(ref.externalTaskId, "Partita task was cancelled while submission completed").catch(() => {});
      return;
    }
    scheduleAgentHub(task, () => pollAgentHubTask(task, provider), provider);
  } catch (error) {
    handleAgentHubError(task, error, () => submitAgentHubTask(task, options), provider, "提交失败");
  }
}

function externalResultText(snapshot: ExternalWorkTask): string {
  const result = snapshot.result || {};
  const useful = [snapshot.summary, snapshot.error, result.user_message, result.summary, result.output]
    .find((value) => typeof value === "string" && value.trim());
  if (typeof useful === "string") return useful.trim().slice(-MAX_OUTPUT);
  if (!Object.keys(result).length) return "";
  try { return JSON.stringify(result).slice(-MAX_OUTPUT); } catch { return ""; }
}

function applyAgentHubSnapshot(task: WorkTask, snapshot: ExternalWorkTask): void {
  if (task.status !== "running") return;
  task.externalTaskId = snapshot.externalTaskId;
  task.externalTaskCode = snapshot.taskCode || task.externalTaskCode;
  task.externalState = snapshot.state;
  task.agent = snapshot.agent || task.agent;
  task.routeId = snapshot.routeId || task.routeId;
  task.target = snapshot.target || task.target;
  const text = externalResultText(snapshot);
  if (text) task.output = text;
  if (!snapshot.terminal) {
    saveWorkTask(task);
    notify({ kind: "tasks_changed" });
    return;
  }
  if (snapshot.state === "succeeded") endTask(task, "done");
  else if (snapshot.state === "cancelled") endTask(task, "canceled", text ? "" : "（AgentHub 已停止）");
  else endTask(task, "failed", text ? "" : `AgentHub 任务以 ${snapshot.state} 收尾`);
}

function handleAgentHubError(
  task: WorkTask,
  error: unknown,
  retry: () => Promise<void>,
  provider: WorkProvider,
  context: string,
): void {
  if (task.status !== "running") return;
  const retriable = error instanceof AgentHubHttpError && error.retriable;
  const message = error instanceof Error ? error.message : String(error);
  if (!retriable) {
    task.externalState = "failed";
    endTask(task, "failed", `${context}：${message}`);
    return;
  }
  if (task.externalState !== "offline") console.warn(`[AgentHub] ${context}，保留任务并等待恢复：${message}`);
  task.externalState = "offline";
  saveWorkTask(task);
  notify({ kind: "tasks_changed" });
  scheduleAgentHub(task, retry, provider);
}

async function pollAgentHubTask(task: WorkTask, provider = agentHubProvider()): Promise<void> {
  clearAgentHubTimer(task.id);
  if (task.status !== "running") return;
  if (!provider) {
    task.externalState = "provider_unavailable";
    saveWorkTask(task);
    notify({ kind: "tasks_changed" });
    return;
  }
  if (!task.externalTaskId) {
    await submitAgentHubTask(task);
    return;
  }
  try {
    const snapshot = await provider.getTask(task.externalTaskId);
    applyAgentHubSnapshot(task, snapshot);
    if (task.status === "running") scheduleAgentHub(task, () => pollAgentHubTask(task, provider), provider);
  } catch (error) {
    handleAgentHubError(task, error, () => pollAgentHubTask(task, provider), provider, "查询失败");
  }
}

export async function pollAgentHubTaskNow(id: number): Promise<void> {
  const task = tasks.find((item) => item.id === id);
  if (!task || task.provider !== "agenthub") return;
  await pollAgentHubTask(task);
}

export async function sendAgentHubTaskFeedback(
  id: number,
  rating: WorkFeedback["rating"],
  comment = "",
): Promise<{ ok: boolean; note: string }> {
  const task = tasks.find((item) => item.id === id);
  if (!task || task.provider !== "agenthub") return { ok: false, note: "不是 AgentHub 任务" };
  if (!task.externalTaskId) return { ok: false, note: "AgentHub 尚未返回任务号" };
  const provider = agentHubProvider();
  if (!provider) return { ok: false, note: "AgentHub 尚未连接" };
  try {
    await provider.sendFeedback(task.externalTaskId, { rating, comment: comment.trim().slice(0, 1000) });
    return { ok: true, note: "评价已同步给 AgentHub" };
  } catch (error) {
    const note = error instanceof Error ? error.message : String(error);
    console.warn(`[AgentHub] 成果评价暂未同步：${note}`);
    return { ok: false, note };
  }
}

export function cancelWorkTask(id: number): void {
  const task = tasks.find((t) => t.id === id);
  if (!task || task.status !== "running") return;
  if (task.provider === "agenthub") {
    clearAgentHubTimer(id);
    const provider = agentHubProvider();
    if (!provider || !task.externalTaskId) {
      endTask(task, "canceled", "（提交完成前已手动停止）");
      return;
    }
    task.externalState = "cancel_requested";
    saveWorkTask(task);
    notify({ kind: "tasks_changed" });
    void provider.cancel(task.externalTaskId, "主人从 Partita 手动停止").then((snapshot) => {
      applyAgentHubSnapshot(task, snapshot);
      if (task.status === "running") scheduleAgentHub(task, () => pollAgentHubTask(task, provider), provider);
    }).catch((error) => {
      handleAgentHubError(task, error, () => pollAgentHubTask(task, provider), provider, "停止请求暂未确认");
    });
    return;
  }
  const child = procs.get(id);
  killTree(child?.pid);
  endTask(task, "canceled", "（手动停止）");
}

const APPS_CACHE_TTL_MS = 30 * 60_000;
let appsCache: { at: number; apps: { name: string; path: string }[] } | null = null;
let appsPrewarmPromise: Promise<{ name: string; path: string }[]> | null = null;

function startMenuRoots(): string[] {
  return [
    path.join(process.env.ProgramData || "C:\\ProgramData", "Microsoft", "Windows", "Start Menu", "Programs"),
    path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "Microsoft", "Windows", "Start Menu", "Programs"),
  ];
}

export function prewarmInstalledApps(): Promise<{ name: string; path: string }[]> {
  if (appsCache && Date.now() - appsCache.at < APPS_CACHE_TTL_MS) return Promise.resolve(appsCache.apps);
  if (appsPrewarmPromise) return appsPrewarmPromise;
  appsPrewarmPromise = (async () => {
    const apps: { name: string; path: string }[] = [];
    const seen = new Set<string>();
    const walk = async (dir: string, depth: number) => {
      if (depth > 3) return;
      let entries: fs.Dirent[] = [];
      try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { await walk(p, depth + 1); continue; }
        if (!/\.lnk$/i.test(e.name)) continue;
        const name = e.name.replace(/\.lnk$/i, "");
        if (/uninstall|卸载|readme|帮助|help$|website|官网/i.test(name)) continue;
        if (seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        apps.push({ name, path: p });
      }
    };
    for (const r of startMenuRoots()) await walk(r, 0);
    apps.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    appsCache = { at: Date.now(), apps };
    console.log(`[干活] 异步预热开始菜单应用 ${apps.length} 个`);
    return apps;
  })().finally(() => { appsPrewarmPromise = null; });
  return appsPrewarmPromise;
}

export function scanInstalledApps(): { name: string; path: string }[] {
  if (appsCache && Date.now() - appsCache.at < APPS_CACHE_TTL_MS) return appsCache.apps;
  if (appsCache) {
    void prewarmInstalledApps();
    return appsCache.apps;
  }
  const apps: { name: string; path: string }[] = [];
  const seen = new Set<string>();
  const walk = (dir: string, depth: number) => {
    if (depth > 3) return;
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p, depth + 1); continue; }
      if (!/\.lnk$/i.test(e.name)) continue;
      const name = e.name.replace(/\.lnk$/i, "");
      if (/uninstall|卸载|readme|帮助|help$|website|官网/i.test(name)) continue;
      if (seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      apps.push({ name, path: p });
    }
  };
  for (const r of startMenuRoots()) walk(r, 0);
  apps.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  appsCache = { at: Date.now(), apps };
  console.log(`[干活] 扫到开始菜单应用 ${apps.length} 个`);
  return apps;
}
