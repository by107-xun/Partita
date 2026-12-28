import type {
  ExternalWorkRef,
  ExternalWorkRequest,
  ExternalWorkState,
  ExternalWorkTask,
  WorkFeedback,
  WorkProvider,
  WorkProviderDescriptor,
  WorkProviderHealth,
} from "../work/WorkProvider";

export const AGENT_HUB_CONTRACT_VERSION = 1;
export const AGENT_HUB_PROVIDER_ID = "agenthub";
export const AGENT_HUB_CAPABILITY_ID = "agenthub:general";

export interface AgentHubProviderConfig {
  baseUrl: string;
  token: string;
  workspace: string;
  requestTimeoutMs: number;
  pollIntervalMs: number;
}

interface JsonObject { [key: string]: unknown }

interface IntegrationContract extends JsonObject {
  ok: true;
  contract_id: string;
  contract_version: 1;
  status: "frozen";
  operations: Array<{ id: string; available: boolean }>;
  readiness: { state: string; agent_hub_side_ready: boolean; agent_hub_side_blockers?: unknown[] };
}

interface TaskAcceptance extends JsonObject {
  ok: true;
  contract_version: 1;
  task_id: string;
  task_code: string;
  duplicate: boolean;
  agent: string;
  route_id: string;
  target: string;
  poll_path: string;
}

interface TaskStatusEnvelope extends JsonObject {
  ok: true;
  contract_version: 1;
  task: JsonObject;
}

const DESCRIPTOR: WorkProviderDescriptor = {
  id: AGENT_HUB_PROVIDER_ID,
  name: "AgentHub",
  version: AGENT_HUB_CONTRACT_VERSION,
  capabilities: [{
    id: AGENT_HUB_CAPABILITY_ID,
    name: "AgentHub 长任务",
    description: "主人明确要处理需要在后台持续执行、跨重启保留、由 CLI/Agent 完成的较长或复杂任务时用我。普通聊天、立即能完成的本地查看、已有专用能力都不用。",
    risk: "act",
    destructive: false,
    supportsCancel: true,
    supportsIdempotency: true,
    supportsRefinement: false,
  }],
};

const REQUIRED_OPERATIONS = ["discover", "submit_task", "poll_task", "cancel_task", "submit_feedback"];
const TASK_REF = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const WORKSPACE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function boundedInt(raw: string | undefined, fallback: number, min: number, max: number, name: string): number {
  if (!raw?.trim()) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function normalizedBaseUrl(raw: string): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("AGENT_HUB_URL is invalid"); }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("AGENT_HUB_URL must be a plain HTTP(S) origin");
  }
  const host = url.hostname.toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") {
    throw new Error("AGENT_HUB_URL must use a loopback address or local tunnel");
  }
  if (url.pathname !== "/") throw new Error("AGENT_HUB_URL must not include a path");
  return url.origin;
}

export function loadAgentHubProviderConfig(env: NodeJS.ProcessEnv = process.env): AgentHubProviderConfig | null {
  const token = String(env.AGENT_HUB_TOKEN || "").trim();
  if (!token) return null;
  if (token.length < 32 || token.length > 512) throw new Error("AGENT_HUB_TOKEN is invalid");
  const workspace = String(env.AGENT_HUB_WORKSPACE || "subagent").trim();
  if (!WORKSPACE.test(workspace)) throw new Error("AGENT_HUB_WORKSPACE is invalid");
  return {
    baseUrl: normalizedBaseUrl(String(env.AGENT_HUB_URL || "http://127.0.0.1:18092")),
    token,
    workspace,
    requestTimeoutMs: boundedInt(env.AGENT_HUB_REQUEST_TIMEOUT_MS, 10_000, 500, 60_000, "AGENT_HUB_REQUEST_TIMEOUT_MS"),
    pollIntervalMs: boundedInt(env.AGENT_HUB_POLL_INTERVAL_MS, 3_000, 500, 60_000, "AGENT_HUB_POLL_INTERVAL_MS"),
  };
}

export class AgentHubHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly retriable: boolean,
  ) {
    super(message);
    this.name = "AgentHubHttpError";
  }
}

function object(value: unknown, label: string): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AgentHubHttpError(`${label} is not a JSON object`, 502, "invalid_response", false);
  }
  return value as JsonObject;
}

function text(value: unknown): string { return typeof value === "string" ? value : ""; }

function providerState(raw: string, terminal: boolean): ExternalWorkState {
  const state = raw.toLowerCase();
  if (terminal) {
    if (state.includes("cancel")) return "cancelled";
    if (state.includes("partial")) return "partial";
    if (state.includes("succeed") || state === "done" || state === "completed") return "succeeded";
    return "failed";
  }
  if (state.includes("approval")) return "pending_approval";
  if (state.includes("wait") || state.includes("handoff")) return "waiting_local";
  if (state.includes("aggregat") || state.includes("finaliz")) return "aggregating";
  if (state.includes("run") || state.includes("dispatch") || state.includes("claim")) return "running";
  if (state.includes("submit") || state.includes("receive")) return "submitted";
  return "queued";
}

export class AgentHubWorkProvider implements WorkProvider {
  readonly id = AGENT_HUB_PROVIDER_ID;

  constructor(readonly config: AgentHubProviderConfig) {}

  async describe(): Promise<WorkProviderDescriptor> {
    await this.discover();
    return structuredClone(DESCRIPTOR);
  }

  async health(): Promise<WorkProviderHealth> {
    try {
      const contract = await this.discover();
      return {
        online: true,
        ready: contract.readiness.agent_hub_side_ready,
        status: contract.readiness.state,
        contractVersion: contract.contract_version,
        note: contract.readiness.agent_hub_side_ready ? "AgentHub v1 已就绪" : "AgentHub 尚未允许适配器接入",
      };
    } catch (error) {
      return {
        online: false,
        ready: false,
        status: error instanceof AgentHubHttpError && error.retriable ? "temporarily_unavailable" : "unavailable",
        note: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async discover(): Promise<IntegrationContract> {
    const raw = await this.request("GET", "/api/v1/integration-contract");
    const operations = Array.isArray(raw.operations) ? raw.operations.map((item) => object(item, "operation")) : [];
    const readiness = object(raw.readiness, "readiness");
    if (
      raw.ok !== true
      || raw.contract_id !== "agent-hub-plugin-api"
      || raw.contract_version !== AGENT_HUB_CONTRACT_VERSION
      || raw.status !== "frozen"
      || readiness.agent_hub_side_ready !== true
    ) {
      throw new AgentHubHttpError("AgentHub integration contract is incompatible or not ready", 409, "contract_incompatible", false);
    }
    const available = new Set(operations.filter((item) => item.available === true).map((item) => text(item.id)));
    const missing = REQUIRED_OPERATIONS.filter((id) => !available.has(id));
    if (missing.length) {
      throw new AgentHubHttpError(`AgentHub principal is missing operations: ${missing.join(", ")}`, 403, "operation_unavailable", false);
    }
    return {
      ...raw,
      ok: true,
      contract_id: "agent-hub-plugin-api",
      contract_version: 1,
      status: "frozen",
      operations: operations.map((item) => ({ id: text(item.id), available: item.available === true })),
      readiness: {
        state: text(readiness.state),
        agent_hub_side_ready: true,
        agent_hub_side_blockers: Array.isArray(readiness.agent_hub_side_blockers) ? readiness.agent_hub_side_blockers : [],
      },
    };
  }

  async submit(request: ExternalWorkRequest): Promise<ExternalWorkRef> {
    if (!REQUEST_ID.test(request.idempotencyKey)) throw new Error("AgentHub idempotency key is invalid");
    if (!CONVERSATION_ID.test(request.conversationId)) throw new Error("AgentHub conversation id is invalid");
    const task = request.task.trim();
    if (!task || task.length > 100_000) throw new Error("AgentHub task must contain 1 to 100000 characters");
    const raw = await this.request("POST", "/api/v1/integration/tasks", {
      contract_version: AGENT_HUB_CONTRACT_VERSION,
      request_id: request.idempotencyKey,
      conversation_id: request.conversationId,
      task,
      mode: request.mode ?? "auto",
      selection_id: request.selectionId ?? "",
      workspace: request.workspace ?? this.config.workspace,
      priority: request.priority ?? "normal",
      risk_class: request.riskClass ?? "standard",
    });
    const accepted = this.acceptance(raw);
    return {
      providerId: this.id,
      externalTaskId: accepted.task_id,
      taskCode: accepted.task_code,
      duplicate: accepted.duplicate,
      agent: accepted.agent,
      routeId: accepted.route_id,
      target: accepted.target,
      pollPath: accepted.poll_path,
    };
  }

  async getTask(externalTaskId: string): Promise<ExternalWorkTask> {
    return this.status(await this.request("GET", this.taskPath(externalTaskId)));
  }

  async cancel(externalTaskId: string, reason: string): Promise<ExternalWorkTask> {
    const clean = reason.trim();
    if (!clean || clean.length > 1000) throw new Error("AgentHub cancellation reason is invalid");
    return this.status(await this.request("POST", `${this.taskPath(externalTaskId)}/cancel`, {
      contract_version: AGENT_HUB_CONTRACT_VERSION,
      reason: clean,
    }));
  }

  async sendFeedback(externalTaskId: string, feedback: WorkFeedback): Promise<ExternalWorkTask> {
    return this.status(await this.request("POST", `${this.taskPath(externalTaskId)}/feedback`, {
      contract_version: AGENT_HUB_CONTRACT_VERSION,
      rating: feedback.rating,
      suggested_agent: feedback.suggestedAgent ?? "",
      comment: feedback.comment ?? "",
    }));
  }

  private taskPath(taskRef: string): string {
    if (!TASK_REF.test(taskRef)) throw new Error("AgentHub task reference is invalid");
    return `/api/v1/integration/tasks/${encodeURIComponent(taskRef)}`;
  }

  private acceptance(raw: JsonObject): TaskAcceptance {
    if (
      raw.ok !== true
      || raw.kind !== "agent_hub.integration_task_acceptance"
      || raw.contract_version !== AGENT_HUB_CONTRACT_VERSION
      || !TASK_REF.test(text(raw.task_id))
      || !/^T[A-F0-9]{8}$/.test(text(raw.task_code))
      || typeof raw.duplicate !== "boolean"
      || !text(raw.poll_path).startsWith("/api/v1/integration/tasks/")
    ) {
      throw new AgentHubHttpError("AgentHub task acceptance is invalid", 502, "invalid_response", false);
    }
    return raw as unknown as TaskAcceptance;
  }

  private status(raw: JsonObject): ExternalWorkTask {
    if (raw.ok !== true || raw.kind !== "agent_hub.integration_task_status" || raw.contract_version !== 1) {
      throw new AgentHubHttpError("AgentHub task status is invalid", 502, "invalid_response", false);
    }
    const envelope = raw as unknown as TaskStatusEnvelope;
    const task = object(envelope.task, "task status");
    const externalTaskId = text(task.task_id);
    const rawState = text(task.state);
    if (!TASK_REF.test(externalTaskId) || !rawState || typeof task.terminal !== "boolean") {
      throw new AgentHubHttpError("AgentHub task status fields are invalid", 502, "invalid_response", false);
    }
    const recordOrNull = (value: unknown): Record<string, unknown> | null =>
      value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
    return {
      providerId: this.id,
      externalTaskId,
      taskCode: text(task.task_code),
      workItemCode: task.work_item_code === null ? null : text(task.work_item_code) || null,
      state: providerState(rawState, task.terminal),
      providerState: rawState,
      terminal: task.terminal,
      cancellable: task.cancellable === true,
      agent: text(task.agent),
      routeId: text(task.route_id),
      target: text(task.target),
      createdAt: text(task.created_at),
      updatedAt: text(task.updated_at),
      summary: text(task.summary),
      error: text(task.error),
      quality: recordOrNull(task.quality),
      feedback: recordOrNull(task.feedback),
      result: recordOrNull(task.result),
    };
  }

  private async request(method: "GET" | "POST", path: string, body?: JsonObject): Promise<JsonObject> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.requestTimeoutMs);
    try {
      const response = await fetch(`${this.config.baseUrl}${path}`, {
        method,
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${this.config.token}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const source = await response.text();
      let parsed: unknown = {};
      try { parsed = source ? JSON.parse(source) : {}; } catch {
        throw new AgentHubHttpError("AgentHub returned invalid JSON", response.status || 502, "invalid_json", response.status >= 500);
      }
      const payload = object(parsed, "AgentHub response");
      if (!response.ok) {
        const code = text(payload.error_code) || "http_error";
        const message = text(payload.error) || `AgentHub request failed with HTTP ${response.status}`;
        throw new AgentHubHttpError(message.slice(0, 1000), response.status, code, response.status === 408 || response.status === 429 || response.status >= 500);
      }
      return payload;
    } catch (error) {
      if (error instanceof AgentHubHttpError) throw error;
      if (controller.signal.aborted) {
        throw new AgentHubHttpError("AgentHub request timed out", 408, "request_timeout", true);
      }
      throw new AgentHubHttpError(
        `AgentHub is unavailable: ${error instanceof Error ? error.message : String(error)}`.slice(0, 1000),
        503,
        "connection_failed",
        true,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
