import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import test from "node:test";
import {
  AgentHubHttpError,
  AgentHubWorkProvider,
  loadAgentHubProviderConfig,
  type AgentHubProviderConfig,
} from "./AgentHubWorkProvider";

const TOKEN = "a".repeat(64);

function contract(version = 1): Record<string, unknown> {
  return {
    ok: true,
    schema_version: 1,
    kind: "agent_hub.integration_contract",
    contract_id: "agent-hub-plugin-api",
    contract_version: version,
    status: "frozen",
    operations: ["discover", "submit_task", "poll_task", "cancel_task", "submit_feedback"]
      .map((id) => ({ id, available: true })),
    readiness: {
      state: "ready_for_adapter_development",
      agent_hub_side_ready: true,
      agent_hub_side_blockers: [],
    },
  };
}

function status(state = "running", terminal = false): Record<string, unknown> {
  return {
    ok: true,
    schema_version: 1,
    kind: "agent_hub.integration_task_status",
    contract_version: 1,
    task: {
      task_id: "task-plugin-1",
      task_code: "T1234ABCD",
      work_item_code: "W1234ABCD",
      state,
      terminal,
      cancellable: !terminal,
      agent: "codex",
      route_id: "coding",
      target: "local",
      created_at: "2026-09-01T00:00:00+00:00",
      updated_at: "2026-09-01T00:00:01+00:00",
      summary: terminal ? "完成了" : "",
      error: "",
      quality: null,
      feedback: null,
      result: terminal ? { summary: "完成了" } : null,
    },
  };
}

async function fixture(
  handler: (req: http.IncomingMessage, body: Record<string, unknown>) => { status?: number; body: Record<string, unknown> },
): Promise<{ provider: AgentHubWorkProvider; close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? JSON.parse(raw) as Record<string, unknown> : {};
      const reply = handler(req, body);
      res.writeHead(reply.status ?? 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const config: AgentHubProviderConfig = {
    baseUrl: `http://127.0.0.1:${port}`,
    token: TOKEN,
    workspace: "subagent",
    requestTimeoutMs: 2_000,
    pollIntervalMs: 500,
  };
  return {
    provider: new AgentHubWorkProvider(config),
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

test("AgentHub config stays disabled without a token and accepts a local tunnel", () => {
  assert.equal(loadAgentHubProviderConfig({}), null);
  const cfg = loadAgentHubProviderConfig({ AGENT_HUB_TOKEN: TOKEN });
  assert.equal(cfg?.baseUrl, "http://127.0.0.1:18092");
  assert.equal(cfg?.workspace, "subagent");
  assert.throws(
    () => loadAgentHubProviderConfig({ AGENT_HUB_TOKEN: TOKEN, AGENT_HUB_URL: "https://example.com" }),
    /loopback/,
  );
});

test("AgentHub provider discovers the frozen v1 contract and exposes one stable capability", async () => {
  const f = await fixture((req) => {
    assert.equal(req.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(req.url, "/api/v1/integration-contract");
    return { body: contract() };
  });
  try {
    const descriptor = await f.provider.describe();
    assert.equal(descriptor.id, "agenthub");
    assert.equal(descriptor.capabilities[0]?.id, "agenthub:general");
    assert.equal(descriptor.capabilities[0]?.risk, "act");
    const health = await f.provider.health();
    assert.equal(health.online, true);
    assert.equal(health.ready, true);
    assert.equal(health.contractVersion, 1);
  } finally { await f.close(); }
});

test("AgentHub provider rejects incompatible contracts and reports bounded health", async () => {
  const f = await fixture(() => ({ body: contract(2) }));
  try {
    await assert.rejects(() => f.provider.describe(), (error: unknown) => {
      assert.ok(error instanceof AgentHubHttpError);
      assert.equal(error.code, "contract_incompatible");
      return true;
    });
    const health = await f.provider.health();
    assert.equal(health.online, false);
    assert.equal(health.ready, false);
  } finally { await f.close(); }
});

test("AgentHub provider completes submit, polling, cancellation and feedback without leaking its token", async () => {
  const seen: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];
  const f = await fixture((req, body) => {
    assert.equal(req.headers.authorization, `Bearer ${TOKEN}`);
    seen.push({ method: req.method || "", url: req.url || "", body });
    if (req.url === "/api/v1/integration/tasks" && req.method === "POST") {
      return { status: 201, body: {
        ok: true,
        schema_version: 1,
        kind: "agent_hub.integration_task_acceptance",
        contract_version: 1,
        task_id: "task-plugin-1",
        task_code: "T1234ABCD",
        duplicate: false,
        agent: "codex",
        route_id: "coding",
        target: "local",
        poll_path: "/api/v1/integration/tasks/task-plugin-1",
      } };
    }
    if (req.url?.endsWith("/cancel")) return { body: status("cancelled", true) };
    if (req.url?.endsWith("/feedback")) return { body: status("succeeded", true) };
    return { body: status("running", false) };
  });
  try {
    const accepted = await f.provider.submit({
      idempotencyKey: "partita.req-12345678",
      conversationId: "conversation:main",
      task: "整理这一批代码并运行测试",
      riskClass: "standard",
    });
    assert.equal(accepted.externalTaskId, "task-plugin-1");
    assert.equal(accepted.providerId, "agenthub");
    assert.equal(seen[0]?.body.contract_version, 1);
    assert.equal(seen[0]?.body.request_id, "partita.req-12345678");
    assert.equal(seen[0]?.body.workspace, "subagent");

    const running = await f.provider.getTask(accepted.externalTaskId);
    assert.equal(running.state, "running");
    assert.equal(running.terminal, false);

    const cancelled = await f.provider.cancel(accepted.externalTaskId, "主人说停下");
    assert.equal(cancelled.state, "cancelled");
    assert.equal(cancelled.terminal, true);

    const done = await f.provider.sendFeedback(accepted.externalTaskId, { rating: "useful", comment: "结果可用" });
    assert.equal(done.state, "succeeded");
    assert.equal(seen.at(-1)?.body.rating, "useful");
    assert.ok(!JSON.stringify(seen.map((item) => item.body)).includes(TOKEN));
  } finally { await f.close(); }
});

test("AgentHub provider preserves structured HTTP errors and never includes the bearer token", async () => {
  const f = await fixture(() => ({
    status: 503,
    body: { ok: false, error_code: "worker_unavailable", error: "暂时没有执行器" },
  }));
  try {
    await assert.rejects(() => f.provider.getTask("task-plugin-1"), (error: unknown) => {
      assert.ok(error instanceof AgentHubHttpError);
      assert.equal(error.status, 503);
      assert.equal(error.code, "worker_unavailable");
      assert.equal(error.retriable, true);
      assert.ok(!error.message.includes(TOKEN));
      return true;
    });
  } finally { await f.close(); }
});

test("AgentHub provider treats a disconnected local tunnel as offline instead of throwing from health", async () => {
  const provider = new AgentHubWorkProvider({
    baseUrl: "http://127.0.0.1:9",
    token: TOKEN,
    workspace: "subagent",
    requestTimeoutMs: 500,
    pollIntervalMs: 500,
  });
  const health = await provider.health();
  assert.equal(health.online, false);
  assert.equal(health.ready, false);
  assert.equal(health.status, "temporarily_unavailable");
  assert.ok(!health.note.includes(TOKEN));
});
