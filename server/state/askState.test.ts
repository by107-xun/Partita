import assert from "node:assert/strict";
import { test } from "node:test";
import { askState, clearPendingIf, registerPendingSetter } from "./askState";

test("🙋 控制台答了桌宠正等着的那一条 → 走唯一入口清掉（卡片跟着收）；不是同一条不动", () => {
  const calls: unknown[] = [];
  registerPendingSetter((p) => { calls.push(p); askState.pending = p; });
  askState.pending = { kind: "workOffer", ask: "要不要我先整理一份书单？", task: "整理书单", goalId: "event:a", at: 1 };
  assert.equal(clearPendingIf((p) => p.kind === "workOffer" && p.goalId === "event:b"), false);
  assert.notEqual(askState.pending, null);
  assert.equal(clearPendingIf((p) => p.kind === "workOffer" && p.goalId === "event:a"), true);
  assert.deepEqual(calls, [null], "走的是 setPending（会广播），不是直接赋值");
  assert.equal(clearPendingIf(() => true), false, "已经没有等着的了");
  askState.pending = null;
});
