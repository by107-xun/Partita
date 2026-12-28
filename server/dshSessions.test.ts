import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  DSH_ROTATE_FILE_BYTES,
  DSH_ROTATE_SURFACE_TOKENS,
  DSH_SAVED_SESSION_TTL_MS,
  DSH_SHARED_DIR_TASK_IDLE_MS,
  _setDshSessionsFileForTest,
  buildSessionHandoffBlock,
  collectAgentTextUpdate,
  createTurnTextBuffer,
  decideDshSessionAction,
  forgetDshSession,
  inspectDshSessionHealth,
  isContinuationPrompt,
  isSharedDefaultDir,
  openOrResumeDshSession,
  readTurnTextBuffer,
  recordDshTurn,
  saveDshSession,
  savedDshSession,
  savedDshSessionId,
} from "./dshSessions";

const NOW = Date.parse("2026-11-21T10:00:00+08:00");

test("🧵 dsh 跨日续会话：落盘按目录匹配、优先 session/resume、续不上自动清旧号并回退新建、7 天过期自清", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-dshs-"));
  const file = path.join(dir, "dsh-sessions.json");
  _setDshSessionsFileForTest(file);
  t.after(() => { _setDshSessionsFileForTest(null); fs.rmSync(dir, { recursive: true, force: true }); });

  const cwd = "E:\\桌宠任务\\1121-星图汇总";
  let created = 0;
  let resumed = 0;

  const r1 = await openOrResumeDshSession(cwd, {
    resume: async () => { resumed++; throw new Error("should not call"); },
    create: async () => ({ sessionId: `sess-${++created}` }),
    now: NOW,
  });
  assert.equal(r1.resumed, false);
  assert.equal(r1.session.sessionId, "sess-1");
  assert.equal(resumed, 0);

  _setDshSessionsFileForTest(file);
  const r2 = await openOrResumeDshSession("e:\\桌宠任务\\1121-星图汇总\\", {
    resume: async (id) => { resumed++; return { sessionId: id }; },
    create: async () => ({ sessionId: `sess-${++created}` }),
    now: NOW + 3_600_000,
  });
  assert.equal(r2.resumed, true);
  assert.equal(r2.session.sessionId, "sess-1");
  assert.equal(resumed, 1);
  assert.equal(created, 1);

  const logs: string[] = [];
  const r3 = await openOrResumeDshSession(cwd, {
    resume: async () => { throw new Error("session is not resumable"); },
    create: async () => ({ sessionId: `sess-${++created}` }),
    log: (s) => logs.push(s),
    now: NOW + 7_200_000,
  });
  assert.equal(r3.resumed, false);
  assert.equal(r3.session.sessionId, "sess-2");
  assert.equal(savedDshSessionId(cwd, NOW + 7_200_000), "sess-2");
  assert.ok(logs.some((l) => l.includes("续不上") && l.includes("改开新会话")));

  assert.equal(savedDshSessionId(cwd, NOW + 7_200_000 + DSH_SAVED_SESSION_TTL_MS + 1), null);
  saveDshSession(cwd, "sess-3", NOW);
  assert.equal(forgetDshSession(cwd, NOW), true);
  assert.equal(savedDshSessionId(cwd, NOW), null);
});

test("🧵 session/resume 文本收集：正确拼接 agent_message_chunk 与替换 agent_message，忽略非文本块", () => {
  const buf = createTurnTextBuffer();
  collectAgentTextUpdate(buf, { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "前半句" } });
  collectAgentTextUpdate(buf, { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "，后半句。" } });
  collectAgentTextUpdate(buf, { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "image", data: "xxx" } });
  collectAgentTextUpdate(buf, { sessionUpdate: "agent_message", messageId: "m2", content: [{ type: "text", text: "收尾总结" }] });
  assert.equal(readTurnTextBuffer(buf), "前半句，后半句。收尾总结");
});

test("🧭 按任务分会话 & 上下文膨胀无感交接：默认桌面换任务切新、同任务过重带交接摘要换新、独立目录不误切", (t) => {
  const desktop = path.join(os.homedir(), "Desktop");
  const project = "E:\\桌宠任务\\1221-报表整理";
  assert.equal(isSharedDefaultDir(desktop), true);
  assert.equal(isSharedDefaultDir(project), false);
  assert.equal(isContinuationPrompt("可以继续了"), true);
  assert.equal(isContinuationPrompt("换个科目重新开一个"), false);

  const saved = {
    sessionId: "sess-old",
    cwd: desktop,
    updatedAt: NOW,
    turns: 3,
    taskGoal: "在浏览器里打开数据看板并导出月度表格",
    lastOwner: "导出前三个月的表格",
    lastSummary: "已完成 1 月和 2 月数据导出，3 月页面尚未翻页。",
    lastPaths: ["C:\\Users\\demo\\Desktop\\report_01.csv"],
  };
  const healthy = { surfaceTokens: 24_000, pressureTokens: 32_000, fileBytes: 80_000, lastTurn: 3 };
  const bloatedTokens = { surfaceTokens: DSH_ROTATE_SURFACE_TOKENS + 5000, pressureTokens: 130_000, fileBytes: 200_000, lastTurn: 6 };
  const bloatedFile = { surfaceTokens: 40_000, pressureTokens: 50_000, fileBytes: DSH_ROTATE_FILE_BYTES + 10_000, lastTurn: 4 };

  assert.equal(decideDshSessionAction(desktop, "可以继续了", saved, healthy, NOW + 600_000).action, "reuse");
  assert.equal(decideDshSessionAction(desktop, "继续导出浏览器数据看板的表格", saved, healthy, NOW + 600_000).action, "reuse");

  assert.equal(decideDshSessionAction(desktop, "帮我检查一下蓝牙耳机连接状态", saved, healthy, NOW + 600_000).action, "fresh");
  assert.equal(decideDshSessionAction(desktop, "换个网站重新开一个表格看板", saved, healthy, NOW + 600_000).action, "fresh");
  assert.equal(decideDshSessionAction(desktop, "导出浏览器数据看板的月度表格", saved, healthy, NOW + DSH_SHARED_DIR_TASK_IDLE_MS + 60_000).action, "fresh");

  assert.equal(decideDshSessionAction(desktop, "可以继续了", saved, bloatedTokens, NOW + 600_000).action, "handoff");
  assert.equal(decideDshSessionAction(desktop, "可以继续了", saved, bloatedFile, NOW + 600_000).action, "handoff");

  const projSaved = { ...saved, cwd: project };
  assert.equal(decideDshSessionAction(project, "顺便把图表配色调成浅灰", projSaved, healthy, NOW + 8 * 3600_000).action, "reuse");
  assert.equal(decideDshSessionAction(project, "顺便把图表配色调成浅灰", projSaved, bloatedTokens, NOW + 600_000).action, "handoff");

  const block = buildSessionHandoffBlock(saved);
  assert.match(block, /上一会话交接摘要/);
  assert.match(block, /已完成 1 月和 2 月数据导出/);
  assert.match(block, /report_01\.csv/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-dshh-"));
  const file = path.join(dir, "dsh-sessions.json");
  _setDshSessionsFileForTest(file);
  t.after(() => { _setDshSessionsFileForTest(null); fs.rmSync(dir, { recursive: true, force: true }); });

  recordDshTurn(desktop, "sess-a", { owner: "导出月度表格", stopReason: "end_turn", text: "已导出前两张表", paths: ["a.csv"] }, NOW);
  recordDshTurn(desktop, "sess-a", { owner: "可以继续了", stopReason: "end_turn", text: "", paths: ["b.csv"] }, NOW + 1000);
  const rec = savedDshSession(desktop, NOW + 2000)!;
  assert.equal(rec.turns, 2);
  assert.equal(rec.taskGoal, "导出月度表格", "续跑口令不覆盖原始任务目标");
  assert.match(rec.lastSummary ?? "", /已导出前两张表.*空输出/, "空输出时保留上一轮有效摘要并标注");
  assert.deepEqual(rec.lastPaths, ["b.csv", "a.csv"]);

  const dshHome = path.join(dir, ".dsh");
  const pcDir = path.join(dshHome, "storages", "session_projcache", "sessions");
  const sDir = path.join(dshHome, "sessions", "--desktop--", "sess-a");
  fs.mkdirSync(pcDir, { recursive: true });
  fs.mkdirSync(sDir, { recursive: true });
  fs.writeFileSync(path.join(pcDir, "sess-a.json"), JSON.stringify({
    record: {
      rows: {
        contextPressure: { val: { surfaceTokens: 123456, pressureTokens: 180000 } },
        turnBoundary: { val: { lastTurn: 7 } },
      },
    },
  }), "utf8");
  fs.writeFileSync(path.join(sDir, "session.jsonl.zstd"), Buffer.alloc(1024));
  const h = inspectDshSessionHealth(dshHome, desktop, "sess-a");
  assert.equal(h.surfaceTokens, 123456);
  assert.equal(h.pressureTokens, 180000);
  assert.equal(h.lastTurn, 7);
  assert.equal(h.fileBytes, 1024);
});

test("🛑 cancel 子进程清剿过滤：保留常驻 partita-tools.mjs，清掉 dsh-sandbox-windows-acl / powershell / python 工具子进程", async () => {
  const { selectToolChildPidsToKill } = await import("./dshAcp");
  const pids = selectToolChildPidsToKill([
    { pid: 51660, commandLine: '"C:\\Program Files\\nodejs\\node.exe" "E:\\work\\server\\.dsh\\partita-tools.mjs"' },
    { pid: 63140, commandLine: '"C:\\Program Files\\nodejs\\node.exe" "...\\@deepseek-ai\\dsh-sandbox-windows-acl\\lib\\runner.js" -- powershell.exe -Command "foreach..."' },
    { pid: 60772, commandLine: 'powershell.exe -Command "python run.py"' },
  ]);
  assert.deepEqual(pids, [63140, 60772]);
});
