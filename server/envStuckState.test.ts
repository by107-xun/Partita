import assert from "node:assert/strict";
import { test } from "node:test";
import {
  STUCK_COOLDOWN_MS,
  STUCK_DWELL_MIN_MS,
  _resetBrowserStuckForTest,
  initialBrowserStuckState,
  isBrowserTroubleshootingPage,
  stepBrowserStuckState,
  takePossibleStuckCue,
  updateBrowserStuckCue,
} from "./envAwareness";

const T0 = Date.parse("2026-12-22T10:00:00+08:00");

test("isBrowserTroubleshootingPage 识别浏览器排障页，不误判普通视频/非浏览器", () => {
  assert.equal(isBrowserTroubleshootingPage("chrome.exe", "TypeError cannot find module - Stack Overflow"), true);
  assert.equal(isBrowserTroubleshootingPage("msedge.exe", "怎么解决 502 报错 - CSDN"), true);
  assert.equal(isBrowserTroubleshootingPage("chrome.exe", "音乐推荐合集 - 首页"), false);
  assert.equal(isBrowserTroubleshootingPage("code.exe", "TypeError fix - Visual Studio Code"), false);
});

test("stepBrowserStuckState: 连续在报错搜索页停留 >=8 分钟触发轻提示，且只返回脱敏粗标签并进入冷却", () => {
  let state = initialBrowserStuckState();
  const title = "SecretProject TypeError cannot find module - Stack Overflow";

  let res = stepBrowserStuckState(state, { app: "chrome.exe", title, idleSec: 5, now: T0 });
  assert.equal(res.cue, null);
  state = res.next;

  res = stepBrowserStuckState(state, { app: "chrome.exe", title, idleSec: 8, now: T0 + 2 * 60_000 });
  assert.equal(res.cue, null);
  state = res.next;

  res = stepBrowserStuckState(state, { app: "chrome.exe", title, idleSec: 6, now: T0 + 4 * 60_000 });
  assert.equal(res.cue, null);
  state = res.next;

  res = stepBrowserStuckState(state, { app: "chrome.exe", title, idleSec: 4, now: T0 + 6 * 60_000 });
  assert.equal(res.cue, null);
  state = res.next;

  res = stepBrowserStuckState(state, { app: "chrome.exe", title, idleSec: 3, now: T0 + STUCK_DWELL_MIN_MS });
  assert.ok(res.cue);
  assert.equal(res.cue.kind, "possible_stuck_state");
  assert.ok(!res.cue.topicHint.includes("SecretProject"), "绝不泄露原始窗口标题");
  state = res.next;

  res = stepBrowserStuckState(state, { app: "chrome.exe", title, idleSec: 2, now: T0 + STUCK_DWELL_MIN_MS + 10_000 });
  state = res.next;
  res = stepBrowserStuckState(state, { app: "chrome.exe", title, idleSec: 2, now: T0 + STUCK_DWELL_MIN_MS + 9 * 60_000 });
  assert.equal(res.cue, null, "冷却期内不应重复触发");

  let afterCool = state;
  const start2 = T0 + STUCK_DWELL_MIN_MS + STUCK_COOLDOWN_MS + 1000;
  for (let m = 0; m <= 8; m += 2) {
    res = stepBrowserStuckState(afterCool, { app: "chrome.exe", title, idleSec: 1, now: start2 + m * 60_000 });
    afterCool = res.next;
  }
  assert.ok(res.cue, "过冷却后应能再次触发");
});

test("stepBrowserStuckState: 键鼠长空闲（离开座位）绝不误报卡壳；代码↔浏览器来回切 >=4 次触发", () => {
  let state = initialBrowserStuckState();
  const resIdle = stepBrowserStuckState(state, {
    app: "chrome.exe",
    title: "GitHub Issue #42 Error",
    idleSec: 200,
    now: T0,
  });
  assert.equal(resIdle.cue, null);

  _resetBrowserStuckForTest();
  let got = null;
  for (let i = 0; i < 4; i++) {
    const tDev = T0 + i * 60_000;
    updateBrowserStuckCue("code.exe", "index.ts - Visual Studio Code", 1, tDev);
    got = updateBrowserStuckCue("msedge.exe", "怎么解决 TypeError 报错 - Stack Overflow", 1, tDev + 20_000);
  }
  assert.ok(got, "第 4 次在编辑器和排障浏览器之间来回切应触发轻提示");
  assert.equal(got!.bounces, 4);
  const taken = takePossibleStuckCue(T0 + 5 * 60_000);
  assert.ok(taken);
  assert.equal(takePossibleStuckCue(T0 + 5 * 60_000), null, "取出即消费，不重复触发");
});
