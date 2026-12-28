import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { OUT_DIR_NAME } from "./folder";
import {
  REPORT_FILE_NAME,
  finalizeWorkReport,
  normalizeWorkReport,
  parseReportFromOutput,
  readWorkReport,
  readWorkReportHistory,
  twoRunsWithoutProgress,
  writeWorkReport,
} from "./report";

const NOW = Date.parse("2026-11-21T10:00:00+08:00");

test("📋 收工报告：严格认六种闭集状态，自动把 missing 第一条提升为唯一主问", () => {
  assert.equal(normalizeWorkReport({ status: "almost_done", summary: "快好了" }, NOW), null, "表外状态一律拒绝");
  const r = normalizeWorkReport({
    status: "need_input",
    summary: "缺实验参数",
    produced: [],
    missing: [{ text: "确认观测台经纬度", who: "小林" }, { text: "确认封面配色" }],
  }, NOW);
  assert.ok(r);
  assert.equal(r.status, "need_input");
  assert.deepEqual(r.ask, { text: "确认观测台经纬度", who: "小林" }, "一次只问最要紧的一个问题");
  assert.equal(r.missing?.length, 2);

  const fromOut = parseReportFromOutput(
    "完成前半段\n```work-report\n{\"status\":\"waiting_external\",\"summary\":\"等反馈\",\"produced\":[\"初稿.md\"],\"waiting\":{\"who\":\"小林\",\"reason\":\"等对方确认初稿\",\"until\":\"2026-11-22T12:00:00+08:00\"}}\n```",
    NOW,
  );
  assert.equal(fromOut?.status, "waiting_external");
  assert.equal(fromOut?.waiting?.who, "小林");
  assert.equal(fromOut?.waiting?.until, Date.parse("2026-11-22T12:00:00+08:00"));
});

test("📋 收工报告落盘与合成：优先采纳智能体自写报告；未写时照磁盘产出与交接如实合成，并准确触发两趟无进展保险丝", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-rep-"));
  fs.mkdirSync(path.join(dir, OUT_DIR_NAME), { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, "交接.md"), "# 交接\n- 缺的东西（要主人补的）：\n  - 观测表原件 要找：小林\n- 下一步：等材料\n", "utf8");
  const r1 = finalizeWorkReport(dir, { taskStatus: "done", agent: "dsh", output: "等材料", startedAt: NOW - 10_000, now: NOW });
  assert.equal(r1.status, "need_input");
  assert.equal(r1.ask?.text, "观测表原件");
  assert.equal(r1.ask?.who, "小林");
  assert.deepEqual(r1.produced, []);

  const r2 = finalizeWorkReport(dir, { taskStatus: "done", agent: "dsh", output: "还是缺材料", startedAt: NOW + 1_000, now: NOW + 5_000 });
  assert.deepEqual(r2.produced, []);
  const hist2 = readWorkReportHistory(dir);
  assert.equal(hist2.length, 2);
  assert.equal(twoRunsWithoutProgress(hist2), true, "连着两趟无产出进展触发保险丝");

  fs.writeFileSync(path.join(dir, "交接.md"), "# 交接\n- 缺的东西（要主人补的）：无\n", "utf8");
  fs.writeFileSync(path.join(dir, OUT_DIR_NAME, "星图报告.md"), "# 报告\n", "utf8");
  const r3 = finalizeWorkReport(dir, { taskStatus: "done", agent: "dsh", output: "已写出报告", startedAt: NOW + 10_000, now: NOW + 20_000 });
  assert.equal(r3.status, "done");
  assert.deepEqual(r3.produced, ["星图报告.md"]);
  assert.equal(twoRunsWithoutProgress(readWorkReportHistory(dir)), false);

  writeWorkReport(dir, { status: "blocked", summary: "缺少导出工具", produced: [], agent: "干活的手", at: NOW + 30_000 });
  const r4 = finalizeWorkReport(dir, { taskStatus: "done", agent: "干活的手", output: "ignored", startedAt: NOW + 25_000, now: NOW + 35_000 });
  assert.equal(r4.status, "blocked");
  assert.equal(readWorkReport(dir)?.summary, "缺少导出工具");
  assert.ok(fs.existsSync(path.join(dir, REPORT_FILE_NAME)));

  const repPath = path.join(dir, REPORT_FILE_NAME);
  fs.writeFileSync(repPath, JSON.stringify({ status: "done", summary: "已补齐第二份产出", produced: ["星图报告.md", "确认话术.md"], at: NOW + 30_000 }), "utf8");
  const t5Start = Date.now() - 1000;
  const t5Now = t5Start + 2000;
  const r5 = finalizeWorkReport(dir, { taskStatus: "done", agent: "dsh", output: "", startedAt: t5Start, now: t5Now });
  assert.equal(r5.status, "done");
  assert.equal(r5.summary, "已补齐第二份产出");
  assert.equal(r5.at, t5Now);
  const oldSec = Math.floor((t5Start - 60_000) / 1000);
  fs.writeFileSync(repPath, JSON.stringify({ status: "blocked", summary: "上轮旧状态", produced: [], at: t5Start - 60_000 }), "utf8");
  fs.utimesSync(repPath, oldSec, oldSec);
  const r6 = finalizeWorkReport(dir, { taskStatus: "done", agent: "dsh", output: "本轮重新交了表", startedAt: t5Start, now: t5Now + 5000 });
  assert.equal(r6.status, "done", "陈旧磁盘报告不覆盖本轮真实状态");
});
