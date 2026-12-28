import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  _setExecutorDir,
  approveSupervisedRun,
  rejectSupervisedRun,
  startSupervisedRun,
} from "./supervisedExecutor";

test("🤖✋ 受控代办执行器：只读与草稿步自动完成，不可逆动作硬暂停，批复后放行 / 驳回即中止", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-exec-"));
  _setExecutorDir(tmp);
  try {
    const run = await startSupervisedRun(
      { goal: "提交课程在线问卷并发送附件到邮箱", targetUrl: "https://example.org/form", recipient: "team@example.org" },
      { dryRun: true },
    );
    assert.ok(run);
    assert.equal(run.status, "awaiting_approval");
    assert.equal(run.steps[0].status, "done");
    assert.equal(run.steps[1].status, "done");
    assert.equal(run.steps[2].status, "done");
    assert.equal(run.detectedFields?.length, 1);
    assert.ok(run.draftPath && fs.existsSync(run.draftPath), "应已生成本地可执行预案草稿");
    assert.equal(run.steps[3].status, "awaiting_approval", "不可逆步必须硬暂停");

    const afterStep4 = await approveSupervisedRun(run.id, { dryRun: true });
    assert.equal(afterStep4?.status, "awaiting_approval");
    assert.equal(afterStep4?.steps[3].status, "done");
    assert.equal(afterStep4?.steps[4].status, "awaiting_approval");

    const finished = await approveSupervisedRun(run.id, { dryRun: true });
    assert.equal(finished?.status, "completed");
    assert.equal(finished?.steps.every((s) => s.status === "done"), true);

    const run2 = await startSupervisedRun({ goal: "整理周报发群里" }, { dryRun: true });
    assert.equal(run2?.status, "awaiting_approval");
    const rejected = rejectSupervisedRun(run2!.id, "先不发");
    assert.equal(rejected?.status, "rejected");
    assert.equal(rejected?.steps.at(-1)?.status, "rejected");
  } finally {
    _setExecutorDir(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
