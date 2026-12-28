import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import Database from "better-sqlite3";
import { computeWeeklyHealthKpis, extractLatencySamplesFromLogs, formatWeeklyKpiLines } from "./kpiWeekly";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-kpi-"));

after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("computeWeeklyHealthKpis 从合成 SQLite + JSON + 日志准确计算全部 5 项周度 KPI", () => {
  const nowMs = Date.parse("2026-12-22T12:00:00+08:00");
  const day = "2026-12-22";
  const memoryDbPath = path.join(tmpDir, "memory.db");
  const worklogDbPath = path.join(tmpDir, "worklog.db");
  const reactionsPath = path.join(tmpDir, "proactive-reactions.json");
  const decisionsPath = path.join(tmpDir, "owner-decisions.jsonl");
  const logDir = path.join(tmpDir, "logs");
  const feedbackFile = path.join(tmpDir, "user-feedback-cases.jsonl");
  fs.mkdirSync(logDir, { recursive: true });

  const mdb = new Database(memoryDbPath);
  mdb.exec(`
    CREATE TABLE todos (id INTEGER PRIMARY KEY, what TEXT, created_at TEXT, origin TEXT, state TEXT, closed_at TEXT);
    CREATE TABLE usage_daily (day TEXT, model TEXT, calls INTEGER, prompt_tokens INTEGER, completion_tokens INTEGER, cached_tokens INTEGER);
  `);
  const recentIso = new Date(nowMs - 3600_000).toISOString();
  mdb.prepare("INSERT INTO todos VALUES (1,'交报告',?,'extracted','done',?)").run(recentIso, recentIso);
  mdb.prepare("INSERT INTO todos VALUES (2,'开组会',?,'extracted','done',?)").run(recentIso, recentIso);
  mdb.prepare("INSERT INTO todos VALUES (3,'误抽项',?,'extracted','dropped',?)").run(recentIso, recentIso);
  mdb.prepare("INSERT INTO todos VALUES (4,'手加项',?,'told','dropped',?)").run(recentIso, recentIso);
  mdb.prepare("INSERT INTO usage_daily VALUES (?,'deepseek-chat',10,100000,20000,50000)").run(day);
  mdb.close();

  const wdb = new Database(worklogDbPath);
  wdb.exec(`
    CREATE TABLE work_tasks (id INTEGER PRIMARY KEY, skill_id TEXT, input TEXT, status TEXT, route_id TEXT, started_at TEXT);
    CREATE TABLE tool_runs (id INTEGER PRIMARY KEY, tool TEXT, ok INTEGER, ms INTEGER, at INTEGER);
  `);
  wdb.prepare("INSERT INTO work_tasks VALUES (1,'dsh','整理表格','done','r1',?)").run(recentIso);
  wdb.prepare("INSERT INTO work_tasks VALUES (2,'dsh','搜文献','failed','r2',?)").run(recentIso);
  wdb.prepare("INSERT INTO work_tasks VALUES (3,'dsh','搜文献','done','r2',?)").run(recentIso);
  wdb.prepare("INSERT INTO tool_runs VALUES (1,'web_search',1,300,?)").run(nowMs - 2000);
  wdb.prepare("INSERT INTO tool_runs VALUES (2,'web_search',1,500,?)").run(nowMs - 1500);
  wdb.prepare("INSERT INTO tool_runs VALUES (3,'file_find',0,1500,?)").run(nowMs - 1000);
  wdb.close();

  fs.writeFileSync(reactionsPath, JSON.stringify([
    { at: nowMs - 5000, outcome: "replied" },
    { at: nowMs - 4000, outcome: "replied" },
    { at: nowMs - 3000, outcome: "ignored" },
    { at: nowMs - 2000, outcome: "annoyed" },
  ]));
  fs.writeFileSync(decisionsPath, [
    JSON.stringify({ at: recentIso, kind: "work_offer", choice: "yes" }),
    JSON.stringify({ at: recentIso, kind: "work_offer", choice: "no" }),
  ].join("\n") + "\n");

  fs.writeFileSync(
    path.join(logDir, `brain-${day}.log`),
    "[10:00:01] [语音] 首字 420ms 完成\n[10:01:02] [加载] 加载耗时 1.2s\n",
  );
  fs.writeFileSync(feedbackFile, `${JSON.stringify({ sig: "abc", kind: "todo_false_positive" })}\n`);

  const report = computeWeeklyHealthKpis({
    days: 7,
    nowMs,
    paths: { memoryDbPath, worklogDbPath, reactionsPath, decisionsPath, logDir, feedbackFile },
  });

  assert.equal(report.proactiveAcceptance.settled, 4);
  assert.equal(report.proactiveAcceptance.headlineRate, 0.5);
  assert.equal(report.proactiveAcceptance.offerAcceptanceRate, 0.5);

  assert.equal(report.todoAccuracy.done, 2);
  assert.equal(report.todoAccuracy.dropped, 1);
  assert.ok(Math.abs((report.todoAccuracy.accuracyRate ?? 0) - 2 / 3) < 0.001);

  assert.equal(report.helpFirstPass.totalGroups, 2);
  assert.equal(report.helpFirstPass.firstPassDone, 1);
  assert.equal(report.helpFirstPass.firstPassRate, 0.5);
  assert.equal(report.helpFirstPass.toolRunsOk, 2);

  assert.equal(report.latency.sampleCount, 5);
  assert.equal(report.latency.p50Ms, 500);
  assert.equal(report.latency.p95Ms, 1500);

  assert.equal(report.tokenDailyCost.activeDays, 1);
  assert.equal(report.tokenDailyCost.cacheHitRate, 0.5);
  assert.ok(report.tokenDailyCost.totalCostCny > 0);
  assert.ok(report.tokenDailyCost.avgDailyCostCny > 0);
  assert.equal(report.feedbackEvalCount, 1);

  const lines = formatWeeklyKpiLines(report);
  assert.equal(lines.length, 6);
  assert.match(lines[0], /主动打扰接纳率/);
  assert.match(lines[4], /Token 日均成本/);
});

test("extractLatencySamplesFromLogs 识别 ms 与 s 耗时并过滤异常大值", () => {
  const samples = extractLatencySamplesFromLogs([
    "[语音] 首字 280ms",
    "[模型] 加载耗时 1.5s",
    "[无关] 温度 22°C",
    "[异常] 耗时 9999999ms",
  ]);
  assert.deepEqual(samples, [280, 1500]);
});
