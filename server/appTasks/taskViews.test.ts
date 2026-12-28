import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { OUT_DIR_NAME, SOURCES_DIR_NAME, SOURCES_INDEX_NAME } from "./folder";
import { writeWorkReport } from "./report";
import { readTaskSummary, runCodeAuditForFolder } from "./taskViews";

test("📋🔎 任务摘要视图与控制台复查产出：读取 收工报告.json / 自查报告.json，并支持代码硬核复查落盘", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-tv-"));
  fs.mkdirSync(path.join(dir, OUT_DIR_NAME), { recursive: true });
  fs.mkdirSync(path.join(dir, SOURCES_DIR_NAME), { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.deepEqual(readTaskSummary(dir), {}, "空文件夹暂无收工与自查报告");

  fs.writeFileSync(path.join(dir, SOURCES_DIR_NAME, SOURCES_INDEX_NAME), "# 素材\n星图观测人数 48 人，经费 1,200 元\n", "utf8");
  fs.writeFileSync(path.join(dir, OUT_DIR_NAME, "星图汇总.md"), "# 汇总\n本次观测 48 人，经费 1,200 元，场地【待确认】。\n", "utf8");
  writeWorkReport(dir, {
    status: "need_input",
    summary: "已写出星图汇总.md，仅缺场地确认",
    produced: ["星图汇总.md"],
    ask: { text: "周六集合场地在哪？", who: "小林" },
    agent: "dsh",
    at: 1790000000000,
  });

  const audited = runCodeAuditForFolder(dir, "Markdown（.md）", 1790000010000);
  assert.ok(audited);
  assert.equal(audited!.verdict, "pass");
  assert.equal(audited!.unverifiedNumbers, 0);
  assert.equal(audited!.todoConfirmCount, 1);

  const summary = readTaskSummary(dir);
  assert.equal(summary.report?.status, "need_input");
  assert.equal(summary.report?.ask?.who, "小林");
  assert.equal(summary.audit?.verdict, "pass");
  assert.equal(summary.audit?.files[0], "星图汇总.md");
  assert.equal(runCodeAuditForFolder(path.join(dir, "不存在")), null);
});
