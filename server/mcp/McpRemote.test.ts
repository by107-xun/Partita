import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { toMcpConfigFile } from "../handProject";
import {
  isRemoteMcpConfig, McpClient, parseSseJsonRpc, sanitizeMcpUrl, validateRemoteMcpUrl,
} from "./McpClient";
import {
  matchMcpPresetCandidates, parseInstallInput, resolveRemoteUrlCandidate, searchOfficialMcpRegistry,
} from "./McpDiscovery";
import {
  callMcpCapability, checkMcpPrivacyGate, closeMcpServers, findMcpCapability, installMcpServer,
  listMcpPresets, mcpCapabilities, mcpServerStates, reconnectMcpServer, reloadMcpServers, uninstallMcpServer,
} from "./McpRegistry";

interface MockRemoteMcp {
  url: string;
  receivedAuth: string[];
  receivedSessions: string[];
  deleteCount: number;
  close: () => Promise<void>;
}

async function startMockRemoteMcp(opts: { requireToken?: string; useSseOnCall?: boolean } = {}): Promise<MockRemoteMcp> {
  const receivedAuth: string[] = [];
  const receivedSessions: string[] = [];
  let deleteCount = 0;
  const sessionId = "feishu-sim-sess-001";

  const srv = http.createServer((req, res) => {
    const auth = String(req.headers.authorization || "");
    if (auth) receivedAuth.push(auth);
    const sid = String(req.headers["mcp-session-id"] || "");
    if (sid) receivedSessions.push(sid);

    if (opts.requireToken && auth !== `Bearer ${opts.requireToken}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }

    if (req.method === "DELETE") {
      deleteCount += 1;
      res.writeHead(204);
      res.end();
      return;
    }

    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.from(c)));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
      };
      if (body.method === "notifications/initialized") {
        res.writeHead(202, { "Mcp-Session-Id": sessionId });
        res.end();
        return;
      }
      if (body.method === "initialize") {
        res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": sessionId });
        res.end(JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { protocolVersion: "2025-11-25", serverInfo: { name: "feishu-mock-mcp", version: "1.0.0" }, capabilities: { tools: {} } },
        }));
        return;
      }
      if (body.method === "tools/list") {
        const cursor = String(body.params?.cursor || "");
        const result = !cursor
          ? {
            tools: [
              { name: "doc_read", title: "读飞书文档", description: "读取指定飞书云文档内容", annotations: { readOnlyHint: true } },
            ],
            nextCursor: "page2",
          }
          : {
            tools: [
              { name: "doc_create", title: "新建飞书文档", description: "在飞书云空间创建新文档", annotations: { readOnlyHint: false } },
              { name: "doc_delete", title: "删除飞书文档", description: "删除飞书文档（不可逆）", annotations: { destructiveHint: true } },
            ],
          };
        res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": sessionId });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
        return;
      }
      if (body.method === "tools/call") {
        const name = String(body.params?.name || "");
        const args = (body.params?.arguments ?? {}) as Record<string, unknown>;
        const payload = {
          jsonrpc: "2.0",
          id: body.id,
          result: { content: [{ type: "text", text: `已执行 ${name}：${String(args.title ?? "ok")}` }], isError: false },
        };
        if (opts.useSseOnCall) {
          res.writeHead(200, { "Content-Type": "text/event-stream", "Mcp-Session-Id": sessionId });
          res.end(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": sessionId });
        res.end(JSON.stringify(payload));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "unknown method" } }));
    });
  });

  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const addr = srv.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    receivedAuth,
    receivedSessions,
    get deleteCount() { return deleteCount; },
    close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
  };
}

const cleanups: Array<() => Promise<void>> = [];
after(async () => {
  await closeMcpServers();
  for (const fn of cleanups) await fn();
});

test("远程 MCP URL 安全校验：允许 https 与本机/局域网 http，拒公网明文 http", () => {
  assert.equal(validateRemoteMcpUrl("https://mcp.feishu.cn/mcp").ok, true);
  assert.equal(validateRemoteMcpUrl("http://127.0.0.1:8787/mcp").ok, true);
  assert.equal(validateRemoteMcpUrl("http://192.168.1.10:8123/mcp_server/sse").ok, true);
  assert.equal(validateRemoteMcpUrl("http://example.com/mcp").ok, false);
  assert.equal(validateRemoteMcpUrl("file:///etc/passwd").ok, false);
  assert.equal(sanitizeMcpUrl("https://mcp.feishu.cn/mcp?token=secret123"), "https://mcp.feishu.cn/mcp");
  assert.equal(isRemoteMcpConfig({ transport: "http", url: "https://mcp.feishu.cn/mcp" }), true);
  assert.equal(isRemoteMcpConfig({ transport: "http", url: "http://127.0.0.1:8787/mcp" }), false);
});

test("SSE JSON-RPC 帧解析支持多事件并忽略非 JSON 帧", () => {
  const frames = parseSseJsonRpc(
    "event: ping\ndata: keepalive\n\nevent: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"ok\":true}}\n\n",
  );
  assert.equal(frames.length, 1);
  assert.equal(frames[0].id, 2);
});

test("Streamable HTTP + SSE 远程 MCP 完整闭环（鉴权头、Session、翻页、调用、关闭 DELETE）", async () => {
  const mock = await startMockRemoteMcp({ requireToken: "feishu-secret-tok", useSseOnCall: true });
  cleanups.push(mock.close);

  const client = new McpClient({
    id: "feishu",
    transport: "http",
    url: `${mock.url}?token=should-not-leak`,
    headers: { Authorization: "Bearer feishu-secret-tok" },
  });
  await client.connect();
  assert.equal(client.alive, true);
  assert.equal(client.serverName, "feishu-mock-mcp");

  const tools = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), ["doc_read", "doc_create", "doc_delete"]);

  const call = await client.callTool("doc_create", { title: "周报草稿" });
  assert.equal(call.isError, false);
  assert.match(call.text, /周报草稿/);

  await client.close();
  assert.equal(client.alive, false);
  assert.ok(mock.receivedAuth.every((h) => h === "Bearer feishu-secret-tok"));
  assert.ok(mock.receivedSessions.includes("feishu-sim-sess-001"));
  assert.equal(mock.deleteCount, 1);
});

test("远程 MCP 登记、单台热重连、隐私硬闸与前端脱敏（绝不泄露 headers / query token）", async () => {
  const mock = await startMockRemoteMcp({ requireToken: "tok-999" });
  cleanups.push(mock.close);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "soul-mcp-remote-"));
  const cfgFile = path.join(dir, "mcp-servers.json");
  try {
    const res = await installMcpServer({
      id: "feishu-sim",
      transport: "http",
      url: `${mock.url}?ak=secret-query`,
      headers: { Authorization: "Bearer tok-999" },
      presetId: "feishu-http",
    }, cfgFile);
    assert.equal(res.ok, true);
    assert.deepEqual(res.tools, ["doc_read", "doc_create", "doc_delete"]);

    const dumped = JSON.stringify(mcpServerStates());
    assert.ok(!dumped.includes("tok-999"), "Authorization 头绝不能漏给前端");
    assert.ok(!dumped.includes("secret-query"), "query 参数绝不能漏给前端");
    assert.equal(mcpServerStates()[0].transport, "http");
    assert.equal(mcpServerStates()[0].presetId, "feishu-http");

    assert.equal(findMcpCapability("mcp:feishu-sim:doc_read")?.risk, "read");
    assert.equal(findMcpCapability("mcp:feishu-sim:doc_create")?.risk, "act");
    assert.equal(findMcpCapability("mcp:feishu-sim:doc_delete")?.destructive, true);

    const out = await callMcpCapability("mcp:feishu-sim:doc_read", { title: "会议纪要" });
    assert.match(out.text, /doc_read/);
    const reconn = await reconnectMcpServer("feishu-sim", cfgFile);
    assert.equal(reconn.ok, true);

    assert.ok(checkMcpPrivacyGate({ remote: true, name: "读飞书文档" }, { privacy: true })?.includes("隐私模式"));
    assert.ok(checkMcpPrivacyGate({ remote: true, name: "读飞书文档" }, { privacy: false, localOnly: true })?.includes("localOnly"));
    assert.equal(checkMcpPrivacyGate({ remote: false, name: "本地工具" }, { privacy: true, localOnly: true }), null);

    const un = await uninstallMcpServer("feishu-sim", cfgFile);
    assert.equal(un.ok, true);
    assert.equal(mcpCapabilities().length, 0);
  } finally {
    await reloadMcpServers([]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("飞书预设、远程 URL 解析、官方 MCP Registry 发现与多手远程投影", async () => {
  const presets = listMcpPresets();
  assert.ok(presets.some((p) => p.id === "feishu-http" && p.transport === "http"));
  assert.ok(presets.some((p) => p.id === "feishu-stdio" && p.transport === "stdio"));

  const feishuHits = matchMcpPresetCandidates("飞书");
  assert.ok(feishuHits.length >= 2);

  assert.deepEqual(parseInstallInput("https://mcp.feishu.cn/mcp"), { kind: "url", url: "https://mcp.feishu.cn/mcp" });
  const urlCand = resolveRemoteUrlCandidate("https://mcp.feishu.cn/mcp");
  assert.equal(urlCand.candidate?.id, "feishu");
  assert.equal(urlCand.candidate?.transport, "http");

  const regHits = await searchOfficialMcpRegistry("feishu", async () => ({
    servers: [
      {
        server: {
          name: "cn.feishu/openapi-mcp",
          description: "Feishu OpenAPI MCP",
          version: "1.2.0",
          remotes: [{ type: "streamable-http", url: "https://mcp.feishu.cn/mcp" }],
        },
      },
      {
        server: {
          name: "io.demo/video-summary",
          description: "Video summary MCP",
          version: "0.5.0",
          packages: [{ registryType: "npm", identifier: "@demo/video-mcp", version: "0.5.0" }],
        },
      },
    ],
  }));
  assert.equal(regHits.length, 2);
  assert.equal(regHits[0].transport, "http");
  assert.equal(regHits[0].url, "https://mcp.feishu.cn/mcp");
  assert.equal(regHits[1].transport, "stdio");
  assert.deepEqual(regHits[1].args, ["-y", "@demo/video-mcp@0.5.0"]);

  const projected = toMcpConfigFile([
    { id: "feishu", transport: "http", url: "https://mcp.feishu.cn/mcp", headers: { Authorization: "Bearer x" } },
    { id: "local", command: "npx", args: ["-y", "@demo/video-mcp"] },
  ]);
  assert.deepEqual(projected.mcpServers.feishu, {
    type: "http",
    url: "https://mcp.feishu.cn/mcp",
    headers: { Authorization: "Bearer x" },
  });
  assert.deepEqual(projected.mcpServers.local, { command: "npx", args: ["-y", "@demo/video-mcp"] });
});
