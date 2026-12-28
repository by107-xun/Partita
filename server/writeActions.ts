import { randomBytes } from "node:crypto";
import { recordFact } from "./factLedger";
import { mcpCapabilities, mcpServerStates } from "./mcp/McpRegistry";
import { privacyOn } from "./privacy";
import { quotaWhy, type QuotaView } from "./quota";
import { ROUTE_CAPABILITIES } from "./router/capabilities";
import { discoverAgentSkills } from "./skills/SkillRegistry";
import { availableTools, listTools, recordToolRun } from "./tools";
import { canWriteActionAuto, listWriteReadbacks, recordPermitEvent, type ReadbackSpec } from "./workGrants";

export const EXTERNAL_WRITE_TOOL_IDS = [
  "phone_calendar_write",
  "qq_mail_draft",
  "qq_mail_send",
] as const;

export type ExternalWriteToolId = (typeof EXTERNAL_WRITE_TOOL_IDS)[number] | string;

export interface ExternalWritePolicyInput {
  toolId: ExternalWriteToolId;
  actionName: string;
  readbackAction: string;
  remote: boolean;
  blockedInPrivacy?: boolean;
  hardFloor?: boolean;
  destructive?: boolean;
  consoleTrusted?: boolean;
  localOnly?: boolean;
}

export type ExternalWriteDecision =
  | { decision: "deny"; reason: string }
  | { decision: "floor"; reason: string }
  | { decision: "ask"; reason: string }
  | { decision: "allow_auto"; reason: string; readback: ReadbackSpec };

export function evaluateExternalWriteAction(
  input: ExternalWritePolicyInput,
  opts: { privacy?: boolean; quota?: QuotaView } = {},
): ExternalWriteDecision {
  const priv = opts.privacy ?? privacyOn();
  const blockedInPrivacy = input.blockedInPrivacy ?? true;
  if (priv && (input.remote || blockedInPrivacy)) {
    return { decision: "deny", reason: `隐私模式已开启，已拦截外部写动作「${input.actionName}」` };
  }
  if (input.localOnly && input.remote) {
    return { decision: "deny", reason: `内容标记为仅本机保留（localOnly），禁止外发至「${input.actionName}」` };
  }
  if (input.hardFloor || input.destructive) {
    return { decision: "floor", reason: `硬地板：${input.actionName} 属于不可逆/外发操作，每次必须先看预览并由你确认` };
  }
  const rb = canWriteActionAuto(input.readbackAction);
  if (!rb.allowed) {
    return { decision: "ask", reason: rb.reason };
  }
  if (opts.quota?.over) {
    return { decision: "ask", reason: quotaWhy(opts.quota) };
  }
  if (input.consoleTrusted) {
    return { decision: "allow_auto", reason: `已在控制台信任且登记读回（${rb.readback.label}）`, readback: rb.readback };
  }
  return { decision: "ask", reason: `写动作「${input.actionName}」默认先展示预览，等你点头确认再执行` };
}

export interface PendingWritePreview<TPayload = Record<string, unknown>> {
  id: string;
  toolId: string;
  channel: "calendar" | "mail" | "mcp" | "other";
  actionName: string;
  readbackAction: string;
  summary: string;
  fields: Record<string, string>;
  warnings: string[];
  remote: boolean;
  blockedInPrivacy: boolean;
  hardFloor: boolean;
  localOnly: boolean;
  payload: TPayload;
  createdAt: number;
  expiresAt: number;
}

export interface WriteExecutionResult<TReceipt = unknown> {
  ok: boolean;
  executed: boolean;
  verified: boolean;
  detail: string;
  receipt?: TReceipt;
}

const PREVIEW_TTL_MS = 10 * 60_000;
const pendingPreviews = new Map<string, PendingWritePreview>();

function prunePreviews(now = Date.now()): void {
  for (const [id, p] of pendingPreviews) {
    if (p.expiresAt <= now) pendingPreviews.delete(id);
  }
}

export function stageWritePreview<TPayload>(
  input: Omit<PendingWritePreview<TPayload>, "id" | "createdAt" | "expiresAt">,
  now = Date.now(),
  ttlMs = PREVIEW_TTL_MS,
): PendingWritePreview<TPayload> {
  prunePreviews(now);
  const id = `wp_${now.toString(36)}_${randomBytes(4).toString("hex")}`;
  const preview: PendingWritePreview<TPayload> = {
    ...input,
    id,
    createdAt: now,
    expiresAt: now + Math.max(10_000, ttlMs),
  };
  pendingPreviews.set(id, preview as PendingWritePreview);
  return preview;
}

export function getPendingWritePreview<TPayload = Record<string, unknown>>(
  id: string,
  now = Date.now(),
): PendingWritePreview<TPayload> | undefined {
  prunePreviews(now);
  return pendingPreviews.get(id) as PendingWritePreview<TPayload> | undefined;
}

export function listPendingWritePreviews(channel?: PendingWritePreview["channel"], now = Date.now()): PendingWritePreview[] {
  prunePreviews(now);
  const all = [...pendingPreviews.values()].sort((a, b) => b.createdAt - a.createdAt);
  return channel ? all.filter((p) => p.channel === channel) : all;
}

export function cancelWritePreview(id: string): boolean {
  const p = pendingPreviews.get(id);
  if (!p) return false;
  pendingPreviews.delete(id);
  recordPermitEvent({
    at: Date.now(),
    title: `${p.actionName}：${p.summary.slice(0, 60)}`,
    plan: p.hardFloor ? "floor" : "ask",
    why: "主人取消了待确认写动作",
    outcome: "cancelled",
  });
  return true;
}

export async function executeConfirmedWriteAction<TPayload, TReceipt>(params: {
  previewId: string;
  source?: string;
  privacy?: boolean;
  execute: (payload: TPayload) => Promise<{ ok: boolean; detail?: string; receipt?: TReceipt }>;
  readback: (payload: TPayload, receipt?: TReceipt) => Promise<{ matched: boolean; observed: string }>;
  logFact?: (kind: "work_done" | "work_failed", what: string, ok: boolean) => void;
  recordRun?: (toolId: string, arg: string, ok: boolean, ms: number, text: string, source: string) => void;
}): Promise<WriteExecutionResult<TReceipt>> {
  const preview = getPendingWritePreview<TPayload>(params.previewId);
  if (!preview) {
    return { ok: false, executed: false, verified: false, detail: "该变更预览已过期或不存在，请重新生成预览后再确认" };
  }

  const gate = evaluateExternalWriteAction({
    toolId: preview.toolId,
    actionName: preview.actionName,
    readbackAction: preview.readbackAction,
    remote: preview.remote,
    blockedInPrivacy: preview.blockedInPrivacy,
    hardFloor: preview.hardFloor,
    localOnly: preview.localOnly,
  }, { privacy: params.privacy });
  if (gate.decision === "deny") {
    pendingPreviews.delete(preview.id);
    recordPermitEvent({
      at: Date.now(),
      title: `${preview.actionName}：${preview.summary.slice(0, 60)}`,
      plan: preview.hardFloor ? "floor" : "ask",
      why: gate.reason,
      outcome: "deny",
    });
    return { ok: false, executed: false, verified: false, detail: gate.reason };
  }

  pendingPreviews.delete(preview.id);
  const startedAt = Date.now();
  const src = params.source ?? "manual";
  const factFn = params.logFact ?? ((kind, what, ok) => recordFact(kind, what, ok));
  const runFn = params.recordRun ?? ((toolId, arg, ok, ms, text, source) => {
    recordToolRun(toolId, { arg, ok, ms, ...(ok ? { result: text } : { note: text }), source });
  });

  recordPermitEvent({
    at: startedAt,
    title: `${preview.actionName}：${preview.summary.slice(0, 60)}`,
    plan: preview.hardFloor ? "floor" : "ask",
    why: "主人确认预览后执行",
    outcome: "allow",
    tier: "once",
  });

  let execRes: { ok: boolean; detail?: string; receipt?: TReceipt };
  try {
    execRes = await params.execute(preview.payload);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const detail = `执行失败：${msg}`;
    runFn(preview.toolId, preview.summary, false, Date.now() - startedAt, detail, src);
    factFn("work_failed", `${preview.actionName}（${detail}）`, false);
    return { ok: false, executed: false, verified: false, detail };
  }
  if (!execRes.ok) {
    const detail = execRes.detail || "目标系统返回失败";
    runFn(preview.toolId, preview.summary, false, Date.now() - startedAt, detail, src);
    factFn("work_failed", `${preview.actionName}（${detail}）`, false);
    return { ok: false, executed: false, verified: false, detail, receipt: execRes.receipt };
  }

  let rb: { matched: boolean; observed: string };
  try {
    rb = await params.readback(preview.payload, execRes.receipt);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const detail = `已提交但读回校验失败：${msg}`;
    runFn(preview.toolId, preview.summary, false, Date.now() - startedAt, detail, src);
    factFn("work_failed", `${preview.actionName}（${detail}）`, false);
    return { ok: false, executed: true, verified: false, detail, receipt: execRes.receipt };
  }
  if (!rb.matched) {
    const detail = `已提交但读回对不上：${rb.observed}`;
    runFn(preview.toolId, preview.summary, false, Date.now() - startedAt, detail, src);
    factFn("work_failed", `${preview.actionName}（${detail}）`, false);
    return { ok: false, executed: true, verified: false, detail, receipt: execRes.receipt };
  }

  const detail = `已执行并读回确认：${rb.observed}`;
  runFn(preview.toolId, preview.summary, true, Date.now() - startedAt, detail, src);
  factFn("work_done", `${preview.actionName}：${preview.summary}（${rb.observed}）`, true);
  return { ok: true, executed: true, verified: true, detail, receipt: execRes.receipt };
}

export interface UnifiedCapabilitySummary {
  toolsTotal: number;
  toolsAvailable: number;
  routeCapabilities: Array<{ cap: string; kind: "read" | "act"; name: string }>;
  mcpServers: { total: number; connected: number; remote: number; tools: number };
  agentSkills: { discovered: number; enabled: number };
  registeredWriteReadbacks: ReadbackSpec[];
  pendingWritePreviews: number;
  privacyBlockingRemote: boolean;
}

export function unifiedCapabilitySummary(): UnifiedCapabilitySummary {
  const allTools = listTools();
  const avail = availableTools();
  const servers = mcpServerStates();
  const skills = discoverAgentSkills();
  return {
    toolsTotal: allTools.length,
    toolsAvailable: avail.length,
    routeCapabilities: ROUTE_CAPABILITIES.map((c) => ({ cap: c.cap, kind: c.kind, name: c.name })),
    mcpServers: {
      total: servers.length,
      connected: servers.filter((s) => s.connected).length,
      remote: servers.filter((s) => s.remote).length,
      tools: mcpCapabilities().length,
    },
    agentSkills: {
      discovered: skills.length,
      enabled: skills.filter((s) => s.enabled).length,
    },
    registeredWriteReadbacks: listWriteReadbacks(),
    pendingWritePreviews: listPendingWritePreviews().length,
    privacyBlockingRemote: privacyOn(),
  };
}
