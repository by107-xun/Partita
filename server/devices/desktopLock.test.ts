import assert from "node:assert/strict";
import { test } from "node:test";
import {
  _setDesktopLockedForTest,
  detectDesktopLocked,
  isDesktopProvablyActiveFromEnv,
  lastKnownDesktopLocked,
  parseDesktopLockProbeOutput,
} from "./desktopLock";

test("🔒 Windows 桌面锁屏探针解析覆盖 tasklist CSV、中英文空结果与显式令牌", () => {
  assert.deepEqual(
    parseDesktopLockProbeOutput('"LogonUI.exe","5420","Console","1","45,120 K"\r\n'),
    { locked: true, reason: "logonui_process" },
  );
  assert.deepEqual(
    parseDesktopLockProbeOutput("INFO: No tasks are running which match the specified criteria.\r\n"),
    { locked: false, reason: "desktop_active" },
  );
  assert.deepEqual(
    parseDesktopLockProbeOutput("信息: 没有运行的任务匹配指定标准。\r\n"),
    { locked: false, reason: "desktop_active" },
  );
  assert.deepEqual(parseDesktopLockProbeOutput("LOCKED:DESKTOP_WINLOGON"), {
    locked: true,
    reason: "winlogon_desktop",
  });
  assert.deepEqual(parseDesktopLockProbeOutput("LOCKED:DESKTOP_SCREENSAVER"), {
    locked: true,
    reason: "screensaver_desktop",
  });
  assert.deepEqual(parseDesktopLockProbeOutput(""), {
    locked: false,
    reason: "probe_unknown",
  });
});

test("🔒 前台活跃 0ms 快速判定与测试覆写保持确定性", async () => {
  const now = 1_700_000_000_000;
  assert.equal(isDesktopProvablyActiveFromEnv({ envLastApp: "chrome.exe", envIdleSec: 1, envUpdatedAt: now - 1000 }, now), true);
  assert.equal(isDesktopProvablyActiveFromEnv({ envLastApp: "LockApp.exe", envIdleSec: 0, envUpdatedAt: now - 500 }, now), false);
  assert.equal(isDesktopProvablyActiveFromEnv({ envLastApp: "chrome.exe", envIdleSec: 15, envUpdatedAt: now - 500 }, now), false);
  assert.equal(isDesktopProvablyActiveFromEnv({ envLastApp: "chrome.exe", envIdleSec: 1, envUpdatedAt: now - 20_000 }, now), false);

  try {
    _setDesktopLockedForTest(true);
    const s1 = await detectDesktopLocked({ recentActiveDesktop: true });
    assert.equal(s1.locked, true, "测试覆写优先级高于快速通道");
    assert.equal(lastKnownDesktopLocked(), true);

    _setDesktopLockedForTest(false);
    const s2 = await detectDesktopLocked();
    assert.equal(s2.locked, false);
    assert.equal(lastKnownDesktopLocked(), false);
  } finally {
    _setDesktopLockedForTest(null);
  }
});
