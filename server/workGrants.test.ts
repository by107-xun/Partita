import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  GRANT_24H_MS,
  _setWorkGrantsFileForTest,
  activeGrantScopes,
  activeWorkGrants,
  canWriteActionAuto,
  grant24hScope,
  recentPermitEvents,
  recordPermitEvent,
  registerWriteReadback,
  revokeWorkGrant,
  unregisterWriteReadbackForTest,
} from "./workGrants";
import { decidePermit } from "./workPolicy";

const NOW = Date.parse("2026-11-21T10:00:00+08:00");

test("🛡 守卫 2：没登记读回的写动作不许进免问档；登记读回后才允许按放手档评估", () => {
  assert.equal(canWriteActionAuto("unregistered_write").allowed, false);
  assert.equal(canWriteActionAuto("file_write").allowed, true);

  const blocked = decidePermit({
    facts: { tool: "custom_write", path: "E:\\work\\a.txt", command: "" },
    level: "hands_off",
    workspace: "E:\\work",
    granted: ["E:\\work"],
    askedThisRun: true,
    writeAction: "unregistered_write",
  });
  assert.equal(blocked.plan, "ask");
  assert.match(blocked.why, /未登记读回/);
  assert.equal(blocked.grantOnYes, null);

  registerWriteReadback({ action: "test_device_toggle", kind: "state_readback", label: "读回开关状态" });
  try {
    const ok = decidePermit({
      facts: { tool: "custom_write", path: "E:\\work\\a.txt", command: "" },
      level: "hands_off",
      workspace: "E:\\work",
      granted: ["E:\\work"],
      askedThisRun: true,
      writeAction: "test_device_toggle",
    });
    assert.equal(ok.plan, "auto");
  } finally {
    unregisterWriteReadbackForTest("test_device_toggle");
  }
});

test("🔐 干活权限分档（24h 临时授权可撤销、过期自清、硬地板强拒）与权限总览日志", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-wg-"));
  const file = path.join(dir, "work-grants.json");
  _setWorkGrantsFileForTest(file);
  t.after(() => { _setWorkGrantsFileForTest(null); fs.rmSync(dir, { recursive: true, force: true }); });

  assert.equal(grant24hScope("C:\\Windows\\System32", "", NOW).ok, false);
  assert.equal(grant24hScope("E:\\subagent\\agent-hub", "", NOW).ok, false);
  assert.equal(grant24hScope("E:\\", "", NOW).ok, false, "盘符根不放行");
  assert.equal(grant24hScope("E:\\work\\run.bat", "", NOW).ok, false, "可执行文件不放行");

  const g = grant24hScope("E:\\astro_project", "天文社资料目录", NOW);
  assert.equal(g.ok, true);
  _setWorkGrantsFileForTest(file);
  assert.equal(activeWorkGrants(NOW + 1_000).length, 1);

  const v = decidePermit({
    facts: { tool: "pwsh", path: "", command: "Set-Content -Path 'E:\\astro_project\\a.txt' -Value 1" },
    level: "hands_off",
    workspace: "C:\\Users\\me\\Desktop",
    granted: activeGrantScopes(NOW + 1_000),
    askedThisRun: false,
  });
  assert.equal(v.plan, "auto");

  if (g.ok) assert.equal(revokeWorkGrant(g.grant.id, NOW + 1_500), true);
  assert.equal(activeWorkGrants(NOW + 2_000).length, 0);

  grant24hScope("E:\\astro_project", "", NOW);
  assert.equal(activeWorkGrants(NOW + GRANT_24H_MS + 1).length, 0);

  recordPermitEvent({ at: NOW, title: "写 a.txt", plan: "ask", why: "越界", outcome: "allow", scope: "E:\\astro_project", tier: "this_run" });
  recordPermitEvent({ at: NOW + 1_000, title: "跑 winget", plan: "floor", why: "硬地板：装东西", outcome: "deny" });
  const evs = recentPermitEvents(10);
  assert.equal(evs.length, 2);
  assert.equal(evs[0].plan, "floor");
});
