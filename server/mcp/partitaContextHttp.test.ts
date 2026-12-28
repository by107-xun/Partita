import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { _setSmartWatchersFileForTest, addSmartWatcher, parseStockWatchRequest } from "../goals/smartWatchers";
import { addEpisode, initMemory } from "../memory";
import { setPrivacy } from "../privacy";
import { generatePeriodicReport, getPeriodicReport } from "../reports/periodicReports";
import { initTodos } from "../todos";
import { buildContextEventBundle, handlePartitaContextMcpHttpRequest } from "./partitaContextHttp";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
let tmpDir = "";

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-ctx-mcp-test-"));
  _setSmartWatchersFileForTest(path.join(tmpDir, "smart-watchers.json"));
  setPrivacy(false);
});

afterEach(() => {
  setPrivacy(false);
  _setSmartWatchersFileForTest(null);
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {  }
});

function startTestServer(): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      void handlePartitaContextMcpHttpRequest(req, res).then((handled) => {
        if (!handled) {
          res.writeHead(404);
          res.end("not found");
        }
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, port: typeof addr === "object" && addr ? addr.port : 0 });
    });
  });
}

test("HTTP Context MCP 端点支持 /now、/event-bundle、/watches、/config-snippet，并在隐私模式返回 423 锁死", async () => {
  const stock = parseStockWatchRequest("帮我盯一下茅台涨超3%")!;
  addSmartWatcher({ kind: "stock", title: stock.title, rawText: "盯茅台", stock: stock.rule });

  const { server, port } = await startTestServer();
  try {
    const nowRes = await fetch(`http://127.0.0.1:${port}/api/context-mcp/now`);
    assert.equal(nowRes.status, 200);
    const nowJson = (await nowRes.json()) as { ok: boolean; data: { activeWatchCount: number } };
    assert.equal(nowJson.ok, true);
    assert.ok(nowJson.data.activeWatchCount >= 1);

    const wRes = await fetch(`http://127.0.0.1:${port}/api/context-mcp/watches`);
    const wJson = (await wRes.json()) as { ok: boolean; data: { smartWatchers: Array<{ title: string }> } };
    assert.equal(wJson.ok, true);
    assert.ok(wJson.data.smartWatchers.some((w) => w.title.includes("茅台")));

    const b = buildContextEventBundle({ query: "茅台" });
    assert.ok(b.watches.some((w) => w.title.includes("茅台")));
    assert.match(b.markdownBrief, /Partita 事件上下文材料包/);

    setPrivacy(true);
    const lockedRes = await fetch(`http://127.0.0.1:${port}/api/context-mcp/now`);
    assert.equal(lockedRes.status, 423);
    const cfgRes = await fetch(`http://127.0.0.1:${port}/api/context-mcp/config-snippet`);
    assert.equal(cfgRes.status, 200);
    const cfgJson = (await cfgRes.json()) as { ok: boolean; mcpServerName: string };
    assert.equal(cfgJson.mcpServerName, "partita-context");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("partitaContextMcp.mjs 标准 stdio MCP 握手、tools/list 与 tools/call 端到端贯通", async () => {
  const stock = parseStockWatchRequest("帮我盯一下 NVDA 涨超5%")!;
  addSmartWatcher({ kind: "stock", title: stock.title, rawText: "盯NVDA", stock: stock.rule });

  const { server, port } = await startTestServer();
  const mcpPath = path.join(REPO, "server", "partitaContextMcp.mjs");

  try {
    const child = spawn(process.execPath, [mcpPath], {
      env: { ...process.env, PARTITA_BRAIN_PORT: String(port) },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const responses: Array<Record<string, unknown>> = [];
    let buf = "";
    const waitCount = (n: number) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${n} MCP replies (got ${responses.length})`)), 8000);
        const check = () => {
          if (responses.length >= n) {
            clearTimeout(timer);
            resolve();
          }
        };
        child.stdout.on("data", (chunk) => {
          buf += chunk.toString("utf8");
          let idx: number;
          while ((idx = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, idx).trim();
            buf = buf.slice(idx + 1);
            if (line) {
              try { responses.push(JSON.parse(line) as Record<string, unknown>); } catch {  }
              check();
            }
          }
        });
        check();
      });

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "partita_list_watches", arguments: {} } })}\n`);
    await waitCount(3);
    child.kill();

    const initReply = responses.find((r) => r.id === 1) as { result?: { serverInfo?: { name?: string } } };
    assert.equal(initReply?.result?.serverInfo?.name, "partita-context");

    const listReply = responses.find((r) => r.id === 2) as { result?: { tools?: Array<{ name: string }> } };
    const toolNames = (listReply?.result?.tools ?? []).map((t) => t.name);
    assert.ok(toolNames.includes("partita_get_event_bundle"));
    assert.ok(toolNames.includes("partita_get_todos"));
    assert.ok(toolNames.includes("partita_list_watches"));

    const callReply = responses.find((r) => r.id === 3) as { result?: { isError?: boolean; content?: Array<{ text: string }> } };
    assert.equal(callReply?.result?.isError, false);
    assert.match(callReply?.result?.content?.[0]?.text || "", /NVDA/);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("MCP 每日/周期日报端点与 stdio 工具/资源：支持 latest、指定日期、today 实时只读预览、脱敏与隐私锁", async () => {
  initMemory();
  initTodos();
  const reportDay = "2026-11-18";
  const previewDay = "2026-11-19";
  addEpisode("完成合成实验复盘并整理好图表", {
    type: "经历",
    entities: "实验,复盘",
    emotion: "happy",
    importance: 4,
    kind: "互动",
    at: "2026-11-18T06:00:00.000Z",
  });
  addEpisode("上午推进了新模块单测验证", {
    type: "经历",
    entities: "单测",
    emotion: "happy",
    importance: 3,
    kind: "互动",
    at: "2026-11-19T03:00:00.000Z",
  });
  await generatePeriodicReport("daily", reportDay, {
    force: true,
    tz: "Asia/Shanghai",
    now: Date.parse("2026-11-19T12:00:00+08:00"),
    judge: null,
  });

  const { server, port } = await startTestServer();
  const mcpPath = path.join(REPO, "server", "partitaContextMcp.mjs");

  try {
    const rStored = await fetch(`http://127.0.0.1:${port}/api/context-mcp/daily-report?date=${reportDay}`);
    assert.equal(rStored.status, 200);
    const jStored = (await rStored.json()) as {
      ok: boolean;
      data: { found: boolean; report: { periodKey: string; isLivePreview: boolean; markdown?: string } };
    };
    assert.equal(jStored.ok, true);
    assert.equal(jStored.data.found, true);
    assert.equal(jStored.data.report.periodKey, reportDay);
    assert.equal(jStored.data.report.isLivePreview, false);
    assert.match(jStored.data.report.markdown || "", /2026年11月18日/);

    const rPreview = await fetch(`http://127.0.0.1:${port}/api/context-mcp/daily-report?date=${previewDay}`);
    assert.equal(rPreview.status, 200);
    const jPreview = (await rPreview.json()) as {
      ok: boolean;
      data: { found: boolean; report: { periodKey: string; isLivePreview: boolean; metrics: { episodeCount: number } } };
    };
    assert.equal(jPreview.data.found, true);
    assert.equal(jPreview.data.report.isLivePreview, true);
    assert.ok(jPreview.data.report.metrics.episodeCount >= 1);
    assert.equal(getPeriodicReport("daily", previewDay), null, "只读预览绝不得偷偷写库");

    const rList = await fetch(`http://127.0.0.1:${port}/api/context-mcp/reports?granularity=daily&limit=5`);
    assert.equal(rList.status, 200);
    const jList = (await rList.json()) as { ok: boolean; data: { count: number; reports: Array<{ periodKey: string }> } };
    assert.equal(jList.ok, true);
    assert.ok(jList.data.reports.some((r) => r.periodKey === reportDay));

    const child = spawn(process.execPath, [mcpPath], {
      env: { ...process.env, PARTITA_BRAIN_PORT: String(port) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const responses: Array<Record<string, unknown>> = [];
    let buf = "";
    const waitCount = (n: number) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${n} MCP replies (got ${responses.length})`)), 8000);
        const check = () => {
          if (responses.length >= n) {
            clearTimeout(timer);
            resolve();
          }
        };
        child.stdout.on("data", (chunk) => {
          buf += chunk.toString("utf8");
          let idx: number;
          while ((idx = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, idx).trim();
            buf = buf.slice(idx + 1);
            if (line) {
              try { responses.push(JSON.parse(line) as Record<string, unknown>); } catch {  }
              check();
            }
          }
        });
        check();
      });

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "partita_get_daily_report", arguments: { date: reportDay } } })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "partita_list_reports", arguments: { granularity: "daily", limit: 5 } } })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 4, method: "resources/read", params: { uri: "partita://context/daily-report/latest" } })}\n`);
    await waitCount(4);
    child.kill();

    const listTools = responses.find((r) => r.id === 1) as { result?: { tools?: Array<{ name: string }> } };
    const names = (listTools?.result?.tools ?? []).map((t) => t.name);
    assert.ok(names.includes("partita_get_daily_report"));
    assert.ok(names.includes("partita_list_reports"));

    const dailyCall = responses.find((r) => r.id === 2) as { result?: { isError?: boolean; content?: Array<{ text: string }> } };
    assert.equal(dailyCall?.result?.isError, false);
    assert.match(dailyCall?.result?.content?.[0]?.text || "", /2026年11月18日/);

    const listCall = responses.find((r) => r.id === 3) as { result?: { isError?: boolean; content?: Array<{ text: string }> } };
    assert.equal(listCall?.result?.isError, false);
    assert.match(listCall?.result?.content?.[0]?.text || "", new RegExp(reportDay));

    const resRead = responses.find((r) => r.id === 4) as { result?: { contents?: Array<{ mimeType: string; text: string }> } };
    assert.equal(resRead?.result?.contents?.[0]?.mimeType, "text/markdown");
    assert.match(resRead?.result?.contents?.[0]?.text || "", /核心指标/);

    setPrivacy(true);
    const locked = await fetch(`http://127.0.0.1:${port}/api/context-mcp/daily-report`);
    assert.equal(locked.status, 423);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
