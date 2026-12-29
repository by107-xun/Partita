import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { deliverKindOf, deliverLoreId } from "../lore";
import {
  AUDIT_FILE_NAME,
  auditFolderCode,
  auditFolderCrossModel,
  modelFamilyOf,
  pickDistinctReviewer,
  readAuditReport,
} from "./deliverAudit";
import { OUT_DIR_NAME, SOURCES_DIR_NAME, SOURCES_INDEX_NAME } from "./folder";

const NOW = Date.parse("2026-11-21T11:00:00+08:00");

test("🔎 异模型选路 & 按活的种类挂心得：优先挑与执行方不同家族的模型，同家族时如实预警", () => {
  const cands = [
    { id: "deepseek", name: "DeepSeek", family: "deepseek" as const },
    { id: "qwen", name: "硅基 Qwen", family: "qwen" as const },
  ];
  const r1 = pickDistinctReviewer("dsh", cands);
  assert.equal(r1.picked?.id, "qwen", "dsh(deepseek) 做的优先换不同家族查");
  assert.equal(r1.distinctFromDoer, true);

  const r2 = pickDistinctReviewer("skill:claude-main", cands);
  assert.equal(r2.picked?.id, "deepseek", "Claude 做的换 DeepSeek 查");
  assert.equal(r2.distinctFromDoer, true);

  assert.equal(modelFamilyOf("Antigravity CLI"), "gemini");
  assert.equal(modelFamilyOf("skill:sk_agy_cli"), "gemini");
  assert.equal(modelFamilyOf("agy"), "gemini");
  assert.equal(modelFamilyOf("strategy"), "other");
  const rAgy = pickDistinctReviewer("skill:sk_agy_cli", [
    { id: "gemini", name: "Gemini", family: "gemini" as const },
    ...cands,
  ]);
  assert.equal(rAgy.picked?.id, "deepseek", "Antigravity CLI(gemini) 做的换非 gemini 家族查");
  assert.equal(rAgy.distinctFromDoer, true);

  const r3 = pickDistinctReviewer("dsh", [cands[0]]);
  assert.equal(r3.distinctFromDoer, false);
  assert.match(r3.warning ?? "", /同属 deepseek/);

  assert.equal(deliverLoreId(deliverKindOf("汇报PPT")), "deliver:ppt");
  assert.equal(deliverLoreId(deliverKindOf("观测数据统计表 Excel")), "deliver:excel");
  assert.equal(deliverLoreId(deliverKindOf("课程总结文档 Word")), "deliver:word");
  assert.equal(deliverLoreId(deliverKindOf("清洗脚本 .py")), "deliver:code");
});

test("🔎 交付自查：代码硬核查空产出/格式/出处/未明示模拟数据；异模型复核受预算限制且不能洗白代码高危问题", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-aud-"));
  fs.mkdirSync(path.join(dir, OUT_DIR_NAME), { recursive: true });
  fs.mkdirSync(path.join(dir, SOURCES_DIR_NAME), { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.equal(auditFolderCode(dir, { now: NOW }).verdict, "incomplete");

  fs.writeFileSync(path.join(dir, SOURCES_DIR_NAME, SOURCES_INDEX_NAME), "# 素材清单\n- 观测成功率 42.5%\n- 原话：「周五前完成星图汇总」\n", "utf8");
  fs.writeFileSync(path.join(dir, "交接.md"), "# 交接\n- 状态：完成\n", "utf8");
  fs.writeFileSync(path.join(dir, OUT_DIR_NAME, "星图摘要.md"), "成功率 42.5%，这里附一组模拟数据，还有【待确认】项。\n", "utf8");

  const c1 = auditFolderCode(dir, { expectedFiles: "PPT", now: NOW });
  assert.equal(c1.verdict, "needs_fix");
  assert.equal(c1.todoConfirmCount, 1);
  assert.ok(c1.issues.some((i) => i.severity === "high" && /PPT/.test(i.item)));
  assert.ok(c1.issues.some((i) => i.severity === "high" && /模拟数据/.test(i.item)));

  const crossBad = await auditFolderCrossModel(dir, {
    doerAgentId: "dsh",
    expectedFiles: "PPT",
    criteria: ["必须交 PPT"],
    reviewerName: "硅基 Qwen",
    reviewerFamily: "qwen",
    reviewer: async () => JSON.stringify({ verdict: "pass", issues: [] }),
    now: NOW,
  });
  assert.equal(crossBad.verdict, "needs_fix", "复核模型不能覆盖代码高危问题");
  assert.equal(crossBad.reviewer?.distinctFromDoer, true);
  assert.ok(fs.existsSync(path.join(dir, AUDIT_FILE_NAME)));

  let called = 0;
  const skipped = await auditFolderCrossModel(dir, {
    doerAgentId: "dsh",
    budgetExhausted: true,
    reviewer: async () => { called++; return "{}"; },
    now: NOW,
  });
  assert.equal(called, 0);
  assert.match(skipped.skippedModelReason ?? "", /预算上限/);

  fs.writeFileSync(path.join(dir, "交接.md"), "# 交接\n- 说明：当前表格里含模拟数据，待真数据到位替换\n", "utf8");
  const clean = await auditFolderCrossModel(dir, {
    doerAgentId: "dsh",
    criteria: ["引用的成功率与素材一致"],
    reviewerName: "硅基 Qwen",
    reviewerFamily: "qwen",
    reviewer: async () => JSON.stringify({ verdict: "pass", issues: [] }),
    now: NOW + 1_000,
  });
  assert.equal(clean.verdict, "pass");
  assert.equal(readAuditReport(dir)?.verdict, "pass");
});
