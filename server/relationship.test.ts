import test from "node:test";
import assert from "node:assert/strict";
import {
  _resetRelationshipForTest,
  closenessHours,
  closenessLabel,
  getRelationshipSnapshot,
  recordOwnerOverride,
  recordReturnAfterOverride,
} from "./relationship";

test("双轴关系：主人明确划定边界（Override）不扣亲密度，正常回访反而提升边界安全感", () => {
  _resetRelationshipForTest({ safetyScore: 60, closenessMs: 10 * 3600_000 });
  const beforeH = closenessHours();
  const t0 = Date.parse("2026-12-16T10:00:00+08:00");

  recordOwnerOverride("当下需要安静免打扰", t0);
  assert.equal(closenessHours(), beforeH, "划边界绝不机械扣亲密度");
  assert.equal(getRelationshipSnapshot().overrideCount, 1);
  assert.ok(getRelationshipSnapshot().boundaries.includes("当下需要安静免打扰"));

  assert.equal(recordReturnAfterOverride(t0 + 60_000), false);
  assert.equal(recordReturnAfterOverride(t0 + 20 * 60_000), true);
  assert.equal(getRelationshipSnapshot().safetyScore, 64);
  assert.equal(getRelationshipSnapshot().safetyStage, "安心");
  assert.match(closenessLabel(), /信任/);
});
