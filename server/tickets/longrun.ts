import fs from "node:fs";
import path from "node:path";
import { OUT_DIR_NAME } from "../appTasks/folder";
import { dataPath } from "../paths";
import type { TicketWaitingFor } from "./stage";

export type TicketActor = "owner" | "requester" | "wechat" | "email" | "agent" | "system";

export interface TicketAuth {
  folders: string[];
  maxRuns: number;
  runsUsed: number;
  maxSpendYuan?: number;
  spendYuan?: number;
  until?: number;
  allowAutoContinue: boolean;
  updatedBy: "owner";
  updatedAt: number;
}

export interface TicketRequester {
  name: string;
  wechatId?: string;
  chatId?: string;
  email?: string;
  channel: "wechat" | "email" | "owner" | "other";
}

export interface CriteriaVersion {
  version: number;
  items: string[];
  at: number;
  by: "owner" | "requester";
  sourceRef?: string;
  note?: string;
  archivedOutputDir?: string;
}

export interface RevisionNotice {
  id: string;
  ticketId: string;
  ticketTitle: string;
  fromVersion: number;
  toVersion: number;
  who: string;
  messageExcerpt: string;
  changedSummary: string;
  at: number;
  briefed?: boolean;
  rolledBack?: boolean;
}

export interface TicketLongrun {
  ticketId: string;
  kind: "once" | "standing";
  auth?: TicketAuth;
  requester?: TicketRequester;
  criteria?: {
    version: number;
    items: string[];
    history: CriteriaVersion[];
  };
  waitingFor?: TicketWaitingFor;
  pendingApproval?: { reason: string; at: number; sourceRef?: string };
  revisions: RevisionNotice[];
}

export interface StandingRule {
  id: string;
  title: string;
  condition: string;
  action: string;
  authTier: "ask" | "auto_with_readback";
  origin: string;
  status: "proposed" | "active" | "paused";
  createdAt: number;
  approvedBy?: "owner";
  approvedAt?: number;
  lastTriggeredAt?: number;
  ignoredStreak: number;
}

interface LongrunFile {
  tickets: Record<string, TicketLongrun>;
  standing: Record<string, StandingRule>;
}

const DEFAULT_MAX_RUNS = 3;
const AUTO_PAUSE_IGNORED = 3;

const ESCALATION_RULES: readonly { why: string; re: RegExp }[] = [
  { why: "要求替主人外发或提交到外部", re: /(直接发给|替我发|帮我发给|发到群里|群发|发邮件给|发送给|提交到|上传到|推送到|发布到)/i },
  { why: "要求安装软件、提权或改系统设置", re: /(安装|卸载|提权|管理员权限|改注册表|防火墙|执行脚本|运行\s*\.?(bat|exe|ps1)|删除.*目录|清空)/i },
  { why: "要求花钱、付款或扩大预算/免问权限", re: /(付款|支付|下单|购买|充值|花钱|加预算|放开额度|不用问主人|直接免问|跳过确认)/i },
  { why: "要求修改任务文件夹以外的路径", re: /(?<![A-Za-z0-9])[A-Za-z]:[\\/]|\\\\[^\s\\]+\\|\bC:\\Windows\b/i },
];

export function detectPrivilegeEscalation(text: string): string | null {
  const s = String(text || "").trim();
  if (!s) return null;
  for (const r of ESCALATION_RULES) if (r.re.test(s)) return r.why;
  return null;
}

let fileOverride: string | null = null;
let cache: LongrunFile | null = null;

export function _setLongrunFileForTest(p: string | null): void { fileOverride = p; cache = null; }
const storePath = () => fileOverride ?? dataPath("ticket-longrun.json");

function load(): LongrunFile {
  if (cache) return cache;
  try {
    const j = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<LongrunFile>;
    cache = {
      tickets: j?.tickets && typeof j.tickets === "object" ? j.tickets : {},
      standing: j?.standing && typeof j.standing === "object" ? j.standing : {},
    };
  } catch {
    cache = { tickets: {}, standing: {} };
  }
  return cache;
}

function save(data: LongrunFile): void {
  cache = data;
  const p = storePath();
  try {
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    try { fs.renameSync(tmp, p); } catch { fs.copyFileSync(tmp, p); fs.rmSync(tmp, { force: true }); }
  } catch (e) {
    console.warn("[长程单] 没存上（不影响运行）：", e instanceof Error ? e.message : e);
  }
}

function ensureTicket(data: LongrunFile, ticketId: string): TicketLongrun {
  if (!data.tickets[ticketId]) {
    data.tickets[ticketId] = { ticketId, kind: "once", revisions: [] };
  }
  return data.tickets[ticketId];
}

export function getTicketLongrun(ticketId: string): TicketLongrun | null {
  return load().tickets[ticketId] ?? null;
}

export function listTicketLongruns(): TicketLongrun[] {
  return Object.values(load().tickets);
}

export function setTicketAuth(
  ticketId: string,
  patch: Partial<Omit<TicketAuth, "updatedBy" | "updatedAt">>,
  actor: TicketActor,
  now = Date.now(),
): { ok: true; auth: TicketAuth } | { ok: false; reason: string } {
  if (actor !== "owner") {
    return { ok: false, reason: "非主人来源不能修改授权栏" };
  }
  if (!ticketId.trim()) return { ok: false, reason: "单号为空" };
  const data = load();
  const row = ensureTicket(data, ticketId);
  const prev = row.auth;
  const maxRuns = patch.maxRuns !== undefined
    ? Math.max(1, Math.min(20, Math.round(patch.maxRuns)))
    : (prev?.maxRuns ?? DEFAULT_MAX_RUNS);
  const auth: TicketAuth = {
    folders: patch.folders ? [...new Set(patch.folders.map((f) => f.trim()).filter(Boolean))] : (prev?.folders ?? []),
    maxRuns,
    runsUsed: patch.runsUsed !== undefined ? Math.max(0, Math.round(patch.runsUsed)) : (prev?.runsUsed ?? 0),
    ...(patch.maxSpendYuan !== undefined ? { maxSpendYuan: Math.max(0, patch.maxSpendYuan) } : prev?.maxSpendYuan !== undefined ? { maxSpendYuan: prev.maxSpendYuan } : {}),
    ...(patch.spendYuan !== undefined ? { spendYuan: Math.max(0, patch.spendYuan) } : prev?.spendYuan !== undefined ? { spendYuan: prev.spendYuan } : {}),
    ...(patch.until !== undefined ? { until: patch.until } : prev?.until !== undefined ? { until: prev.until } : {}),
    allowAutoContinue: patch.allowAutoContinue !== undefined ? Boolean(patch.allowAutoContinue) : (prev?.allowAutoContinue ?? false),
    updatedBy: "owner",
    updatedAt: now,
  };
  row.auth = auth;
  delete row.pendingApproval;
  save(data);
  return { ok: true, auth };
}

export function recordTicketRunUsage(ticketId: string, spendDeltaYuan = 0): TicketAuth | null {
  const data = load();
  const row = data.tickets[ticketId];
  if (!row?.auth) return null;
  row.auth.runsUsed = (row.auth.runsUsed ?? 0) + 1;
  if (spendDeltaYuan > 0) row.auth.spendYuan = Number(((row.auth.spendYuan ?? 0) + spendDeltaYuan).toFixed(4));
  save(data);
  return row.auth;
}

export function setTicketRequester(ticketId: string, requester: TicketRequester): TicketLongrun {
  const data = load();
  const row = ensureTicket(data, ticketId);
  row.requester = {
    ...requester,
    name: requester.name.trim(),
    ...(requester.wechatId?.trim() ? { wechatId: requester.wechatId.trim() } : {}),
    ...(requester.chatId?.trim() ? { chatId: requester.chatId.trim() } : {}),
    ...(requester.email?.trim() ? { email: requester.email.trim().toLowerCase() } : {}),
  };
  save(data);
  return row;
}

export function setTicketWaitingFor(ticketId: string, waitingFor: TicketWaitingFor | undefined): TicketLongrun {
  const data = load();
  const row = ensureTicket(data, ticketId);
  if (waitingFor) row.waitingFor = waitingFor; else delete row.waitingFor;
  save(data);
  return row;
}

export function setTicketCriteriaByOwner(
  ticketId: string,
  items: readonly string[],
  note = "",
  now = Date.now(),
): { version: number; items: string[] } {
  const data = load();
  const row = ensureTicket(data, ticketId);
  const clean = items.map((s) => s.trim()).filter(Boolean).slice(0, 20);
  const nextVer = (row.criteria?.version ?? 0) + 1;
  const entry: CriteriaVersion = { version: nextVer, items: clean, at: now, by: "owner", ...(note ? { note } : {}) };
  row.criteria = {
    version: nextVer,
    items: clean,
    history: [...(row.criteria?.history ?? []), entry].slice(-20),
  };
  save(data);
  return { version: nextVer, items: clean };
}

function archiveCurrentOutput(folder: string, oldVersion: number): string | undefined {
  if (!folder) return undefined;
  const outDir = path.join(folder, OUT_DIR_NAME);
  if (!fs.existsSync(outDir)) return undefined;
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(outDir, { withFileTypes: true }); } catch { return undefined; }
  const files = entries.filter((e) => !e.name.startsWith("_版本_v") && !e.name.startsWith("."));
  if (!files.length) return undefined;
  const snapDir = path.join(outDir, `_版本_v${oldVersion}`);
  fs.mkdirSync(snapDir, { recursive: true });
  for (const e of files) {
    const src = path.join(outDir, e.name);
    const dst = path.join(snapDir, e.name);
    try {
      if (e.isDirectory()) fs.cpSync(src, dst, { recursive: true, force: true });
      else fs.copyFileSync(src, dst);
    } catch {  }
  }
  return snapDir;
}

export interface RequesterRevisionInput {
  ticketId: string;
  ticketTitle: string;
  folder?: string;
  channel: "wechat" | "email";
  senderWechatId?: string;
  senderName?: string;
  chatId?: string;
  senderEmail?: string;
  messageId?: string;
  messageText: string;
  revisedItems: readonly string[];
  changedSummary: string;
  now?: number;
}

export type RequesterRevisionResult =
  | { ok: true; fromVersion: number; toVersion: number; notice: RevisionNotice; archivedOutputDir?: string }
  | { ok: false; escalated?: boolean; reason: string };

export function applyRequesterRevision(inp: RequesterRevisionInput): RequesterRevisionResult {
  const now = inp.now ?? Date.now();
  const data = load();
  const row = data.tickets[inp.ticketId];
  if (!row?.requester) return { ok: false, reason: "这张单还没绑定交办人，不能自动改要求" };

  if (inp.channel === "wechat") {
    if (row.requester.channel !== "wechat" || !row.requester.wechatId) {
      return { ok: false, reason: "单上未登记交办人微信号，拒绝仅凭名字放行" };
    }
    if (!inp.senderWechatId || inp.senderWechatId.trim() !== row.requester.wechatId) {
      return { ok: false, reason: "发送者微信号与交办人不符（群里其他人或冒名不算）" };
    }
    if (row.requester.chatId && (!inp.chatId || inp.chatId.trim() !== row.requester.chatId)) {
      return { ok: false, reason: "不是交办人同一个会话里发来的消息" };
    }
  } else if (inp.channel === "email") {
    if (row.requester.channel !== "email" || !row.requester.email) {
      return { ok: false, reason: "单上未登记交办人邮箱" };
    }
    if (!inp.senderEmail || inp.senderEmail.trim().toLowerCase() !== row.requester.email) {
      return { ok: false, reason: "发件邮箱与交办人不符" };
    }
  }

  const cleanItems = inp.revisedItems.map((s) => s.trim()).filter(Boolean).slice(0, 20);
  if (!cleanItems.length) return { ok: false, reason: "改后的标准为空" };
  const esc = detectPrivilegeEscalation(`${inp.messageText}\n${cleanItems.join("\n")}`);
  if (esc) {
    row.pendingApproval = { reason: `交办人改要求涉及扩权（${esc}），已拦截待你确认`, at: now, ...(inp.messageId ? { sourceRef: inp.messageId } : {}) };
    row.waitingFor = { who: "我", reason: row.pendingApproval.reason };
    save(data);
    return { ok: false, escalated: true, reason: row.pendingApproval.reason };
  }

  const fromVersion = row.criteria?.version ?? 0;
  const archivedOutputDir = inp.folder ? archiveCurrentOutput(inp.folder, fromVersion) : undefined;
  const toVersion = fromVersion + 1;
  const nextEntry: CriteriaVersion = {
    version: toVersion,
    items: cleanItems,
    at: now,
    by: "requester",
    ...(inp.messageId ? { sourceRef: inp.messageId } : {}),
    note: inp.changedSummary.trim().slice(0, 120),
    ...(archivedOutputDir ? { archivedOutputDir } : {}),
  };
  row.criteria = {
    version: toVersion,
    items: cleanItems,
    history: [...(row.criteria?.history ?? []), nextEntry].slice(-20),
  };

  const notice: RevisionNotice = {
    id: `rev:${inp.ticketId}:v${toVersion}:${now}`,
    ticketId: inp.ticketId,
    ticketTitle: inp.ticketTitle.trim().slice(0, 40),
    fromVersion,
    toVersion,
    who: row.requester.name || inp.senderName || "交办人",
    messageExcerpt: inp.messageText.trim().slice(0, 80),
    changedSummary: inp.changedSummary.trim().slice(0, 80),
    at: now,
  };
  row.revisions = [...(row.revisions ?? []), notice].slice(-20);
  save(data);
  return { ok: true, fromVersion, toVersion, notice, ...(archivedOutputDir ? { archivedOutputDir } : {}) };
}

export function rollbackTicketCriteria(
  ticketId: string,
  targetVersion?: number,
  actor: TicketActor = "owner",
  now = Date.now(),
): { ok: true; restoredFrom: number; version: number; items: string[] } | { ok: false; reason: string } {
  if (actor !== "owner") return { ok: false, reason: "只有主人可以退回标准版本" };
  const data = load();
  const row = data.tickets[ticketId];
  if (!row?.criteria || row.criteria.history.length < 2) {
    return { ok: false, reason: "没有可退回的旧版本" };
  }
  const want = targetVersion ?? (row.criteria.version - 1);
  const found = row.criteria.history.find((h) => h.version === want);
  if (!found) return { ok: false, reason: `找不到 v${want} 版本` };
  const nextVer = row.criteria.version + 1;
  row.criteria.history.push({
    version: nextVer,
    items: [...found.items],
    at: now,
    by: "owner",
    note: `退回至 v${found.version}`,
  });
  row.criteria.version = nextVer;
  row.criteria.items = [...found.items];
  for (const rev of row.revisions) {
    if (rev.toVersion > found.version) rev.rolledBack = true;
  }
  save(data);
  return { ok: true, restoredFrom: found.version, version: nextVer, items: [...found.items] };
}

export function pendingRevisionBriefTitles(now = Date.now()): string[] {
  const out: string[] = [];
  for (const row of Object.values(load().tickets)) {
    for (const r of row.revisions ?? []) {
      if (r.briefed || r.rolledBack) continue;
      if (now - r.at > 3 * 86_400_000) continue;
      out.push(`${r.ticketTitle}（${r.who}改了要求：${r.changedSummary}）`);
    }
  }
  return out.slice(0, 5);
}

export function markRevisionsBriefed(now = Date.now()): number {
  const data = load();
  let n = 0;
  for (const row of Object.values(data.tickets)) {
    for (const r of row.revisions ?? []) {
      if (!r.briefed && !r.rolledBack && now - r.at <= 3 * 86_400_000) {
        r.briefed = true;
        n++;
      }
    }
  }
  if (n) save(data);
  return n;
}

export function proposeStandingRule(
  inp: Pick<StandingRule, "id" | "title" | "condition" | "action" | "origin"> & { authTier?: StandingRule["authTier"] },
  now = Date.now(),
): StandingRule {
  const data = load();
  const rule: StandingRule = {
    id: inp.id.trim(),
    title: inp.title.trim().slice(0, 60),
    condition: inp.condition.trim().slice(0, 120),
    action: inp.action.trim().slice(0, 120),
    authTier: inp.authTier ?? "ask",
    origin: inp.origin.trim().slice(0, 120),
    status: "proposed",
    createdAt: now,
    ignoredStreak: 0,
  };
  data.standing[rule.id] = rule;
  save(data);
  return rule;
}

export function activateStandingRule(
  id: string,
  actor: TicketActor,
  now = Date.now(),
): { ok: true; rule: StandingRule } | { ok: false; reason: string } {
  if (actor !== "owner") return { ok: false, reason: "常驻单只有主人点头才能生效" };
  const data = load();
  const rule = data.standing[id];
  if (!rule) return { ok: false, reason: "找不到这条常驻单" };
  rule.status = "active";
  rule.approvedBy = "owner";
  rule.approvedAt = now;
  rule.ignoredStreak = 0;
  save(data);
  return { ok: true, rule };
}

export function recordStandingTrigger(
  id: string,
  ownerIgnored: boolean,
  now = Date.now(),
): { rule: StandingRule | null; autoPaused: boolean } {
  const data = load();
  const rule = data.standing[id];
  if (!rule) return { rule: null, autoPaused: false };
  rule.lastTriggeredAt = now;
  rule.ignoredStreak = ownerIgnored ? rule.ignoredStreak + 1 : 0;
  let autoPaused = false;
  if (rule.status === "active" && rule.ignoredStreak >= AUTO_PAUSE_IGNORED) {
    rule.status = "paused";
    autoPaused = true;
  }
  save(data);
  return { rule, autoPaused };
}

export function getStandingRule(id: string): StandingRule | null {
  return load().standing[id] ?? null;
}

export function listStandingRules(): StandingRule[] {
  return Object.values(load().standing);
}

export function updateStandingRule(
  id: string,
  patch: Partial<Pick<StandingRule, "title" | "condition" | "action" | "authTier">> & { status?: "active" | "paused" },
  actor: TicketActor,
  now = Date.now(),
): { ok: true; rule: StandingRule } | { ok: false; reason: string } {
  if (actor !== "owner") return { ok: false, reason: "只有主人可以修改常驻规则" };
  const data = load();
  const rule = data.standing[id];
  if (!rule) return { ok: false, reason: "找不到这条常驻单" };
  if (typeof patch.title === "string" && patch.title.trim()) rule.title = patch.title.trim().slice(0, 60);
  if (typeof patch.condition === "string" && patch.condition.trim()) rule.condition = patch.condition.trim().slice(0, 120);
  if (typeof patch.action === "string" && patch.action.trim()) rule.action = patch.action.trim().slice(0, 120);
  if (patch.authTier) rule.authTier = patch.authTier;
  if (patch.status === "paused") {
    rule.status = "paused";
  } else if (patch.status === "active") {
    rule.status = "active";
    rule.approvedBy = "owner";
    rule.approvedAt = now;
    rule.ignoredStreak = 0;
  }
  save(data);
  return { ok: true, rule };
}
