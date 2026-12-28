import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { WorkReport } from "../appTasks/report";
import type { TicketAuth } from "./longrun";
import {
  _setPropellerLogFileForTest,
  decidePropellerStep,
  evaluateAndLogPropeller,
  readPropellerLog,
} from "./propeller";

const NOW = Date.parse("2026-11-21T12:00:00+08:00");
const auth = (over: Partial<TicketAuth> = {}): TicketAuth => ({
  folders: ["E:\\桌宠任务\\1121-星图"],
  maxRuns: 3,
  runsUsed: 1,
  allowAutoContinue: true,
  updatedBy: "owner",
  updatedAt: NOW - 60_000,
  ...over,
});
const rep = (over: Partial<WorkReport> = {}): WorkReport => ({
  status: "progress",
  summary: "整理完前半段",
  produced: ["初稿.md"],
  at: NOW,
  ...over,
});

test("🛡 守卫 3：到了授权栏的趟数 / 预算 / 有效期上限，推进器必停（绝不继续烧额度）", () => {
  const r1 = decidePropellerStep({ auth: auth({ maxRuns: 3, runsUsed: 3 }) }, { kind: "report", now: NOW, report: rep(), history: [rep()] });
  assert.equal(r1.action, "pause_fuse");
  assert.equal(r1.fuse, "budget");
  assert.equal(r1.nextOwner, "我");

  const r2 = decidePropellerStep(
    { auth: auth({ maxSpendYuan: 5, spendYuan: 5.1 }) },
    { kind: "incoming", now: NOW, event: "new_material", summary: "新数据表" },
  );
  assert.equal(r2.action, "pause_fuse");
  assert.equal(r2.fuse, "budget");

  const r3 = decidePropellerStep(
    { auth: auth({ until: NOW - 1_000 }), waitingFor: { who: "它", reason: "周二上午复查", until: NOW - 500 } },
    { kind: "clock", now: NOW },
  );
  assert.equal(r3.action, "pause_fuse");
  assert.equal(r3.fuse, "budget");
});

test("⚙️ 推进器保险丝 2 & 三种唤醒（钟 / 进门 / 收工报告）及可回放日志", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-prop-"));
  _setPropellerLogFileForTest(path.join(dir, "propeller.jsonl"));
  t.after(() => { _setPropellerLogFileForTest(null); fs.rmSync(dir, { recursive: true, force: true }); });

  const empty1 = rep({ status: "progress", produced: [], summary: "没写出东西", at: NOW - 10_000 });
  const empty2 = rep({ status: "progress", produced: [], summary: "还是没写出东西", at: NOW });
  const fuse2 = evaluateAndLogPropeller("card-1", { auth: auth() }, { kind: "report", now: NOW, report: empty2, history: [empty1, empty2] });
  assert.equal(fuse2.action, "pause_fuse");
  assert.equal(fuse2.fuse, "no_progress");
  assert.equal(fuse2.nextOwner, "我");

  const cont = decidePropellerStep({ auth: auth() }, { kind: "report", now: NOW, report: rep(), history: [rep()] });
  assert.equal(cont.action, "run_again");
  assert.equal(cont.nextOwner, "它");

  const manualOnly = decidePropellerStep({ auth: auth({ allowAutoContinue: false }) }, { kind: "report", now: NOW, report: rep(), history: [rep()] });
  assert.equal(manualOnly.action, "ask_owner");

  assert.equal(decidePropellerStep({ auth: auth() }, { kind: "report", now: NOW, report: rep({ status: "done" }), history: [] }).action, "verify_output");
  const need = decidePropellerStep({ auth: auth() }, {
    kind: "report", now: NOW,
    report: rep({ status: "need_input", produced: [], ask: { text: "缺仪器编号", who: "小林" } }),
    history: [],
  });
  assert.equal(need.action, "ask_owner");
  assert.equal(need.ask?.text, "缺仪器编号");

  const wait = decidePropellerStep({ auth: auth() }, {
    kind: "report", now: NOW,
    report: rep({ status: "waiting_external", produced: [], waiting: { who: "小林", reason: "等对方确认样表", until: NOW + 86_400_000 } }),
    history: [],
  });
  assert.equal(wait.action, "wait");
  assert.equal(wait.nextOwner, "对方");
  assert.equal(wait.nextWaitingFor?.until, NOW + 86_400_000);

  const cancelled = evaluateAndLogPropeller("card-1", { auth: auth() }, { kind: "incoming", now: NOW + 1_000, event: "cancel", summary: "活动取消" });
  assert.equal(cancelled.action, "stop_cancelled");

  const lowConf = decidePropellerStep({ auth: auth() }, { kind: "incoming", now: NOW + 2_000, event: "new_material", lowConfidence: true, summary: "模糊消息" });
  assert.equal(lowConf.action, "ask_owner");

  const pending = decidePropellerStep(
    { auth: auth(), pendingApproval: { reason: "交办人要求外发，待确认", at: NOW } },
    { kind: "incoming", now: NOW + 3_000, event: "new_material" },
  );
  assert.equal(pending.action, "ask_owner");

  assert.equal(decidePropellerStep({ auth: auth(), waitingFor: { who: "它", reason: "明天查", until: NOW + 60_000 } }, { kind: "clock", now: NOW }).action, "noop");
  assert.equal(decidePropellerStep({ auth: auth(), waitingFor: { who: "它", reason: "到点复查", until: NOW - 1 } }, { kind: "clock", now: NOW }).action, "run_again");

  const rows = readPropellerLog(10);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.action), ["pause_fuse", "stop_cancelled"]);
});
