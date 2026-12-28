import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAutonomyMatrixView } from "./autonomyMatrix";

test("🛡💰 自主权限与成本透明矩阵：完整输出三栏权限、隐私态联动与今日成本结构", () => {
  const now = Date.parse("2026-12-16T10:00:00+08:00");
  const view = buildAutonomyMatrixView({ now, privacy: false });
  assert.equal(view.privacyActive, false);
  assert.ok(view.columns.auto.length >= 3, "可自动执行栏应列出核心静默能力");
  assert.ok(view.columns.confirm.length >= 3, "先交草案栏应列出需确认边界");
  assert.ok(view.columns.forbidden.length >= 3, "绝不自动碰栏应列出代码硬地板");
  assert.equal(view.cost.dayKey, "2026-12-16");
  assert.ok(view.cost.questBudgetYuan >= 0);

  const privView = buildAutonomyMatrixView({ now, privacy: true });
  assert.equal(privView.privacyActive, true);
  assert.equal(
    privView.columns.forbidden.find((x) => x.id === "privacy_gate")?.badge,
    "当前冻结中",
  );
});
