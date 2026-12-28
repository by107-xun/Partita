import assert from "node:assert/strict";
import { test } from "node:test";
import { ALLOW, _resetActivityLedger, adjustFocus, noteActivity, workModeOf } from "./interruption";

test("🚦 主人确认过的那张表：每种事各自允许什么打扰", () => {
  assert.deepEqual(ALLOW.meeting, { speak: "no", bubble: "urgent", idleAct: "no" });
  assert.deepEqual(ALLOW.deepWork, { speak: "no", bubble: "all", idleAct: "light" });
  assert.deepEqual(ALLOW.waiting, { speak: "short", bubble: "all", idleAct: "yes" });
  assert.deepEqual(ALLOW.video, { speak: "no", bubble: "all", idleAct: "yes" });
  assert.deepEqual(ALLOW.game, { speak: "no", bubble: "all", idleAct: "yes" });
  assert.deepEqual(ALLOW.light, { speak: "yes", bubble: "all", idleAct: "yes" });
});

test("🚦 专注算准一点：刚切过来 / 切得勤 / 手没在打字都会往下压；开会不压", () => {
  const settled = { activity: "写代码", stableMs: 10 * 60_000, switches: 0, idleSec: 3 };
  assert.equal(adjustFocus(0.8, settled), 0.8, "做满 5 分钟、没怎么切、在打字 → 原样");
  assert.equal(adjustFocus(0.8, { ...settled, stableMs: 0 }), 0.48, "刚切过来 → 打六折");
  assert.ok(adjustFocus(0.8, { ...settled, switches: 9 }) < 0.6, "10 分钟切了 9 次 → 掉到线下");
  assert.equal(adjustFocus(0.8, { ...settled, idleSec: 60 }), 0.6, "写代码但一分钟没碰键鼠 → 七五折");
  assert.equal(adjustFocus(0.45, { ...settled, activity: "看视频", idleSec: 600 }), 0.45, "看视频本来就不打字，不按打字打折");
  assert.equal(adjustFocus(0.95, { activity: "开会", stableMs: 0, switches: 10, idleSec: 900 }), 0.95, "开会不打折");
});

test("🚦 分档：终端在打字＝专心干活，手停了＝在等它跑；写代码过线才算专心", () => {
  assert.equal(workModeOf("开会", 0.9, null), "meeting");
  assert.equal(workModeOf("通话", 0.9, 5), "meeting");
  assert.equal(workModeOf("敲命令行", 0.7, 5), "deepWork");
  assert.equal(workModeOf("敲命令行", 0.7, 45), "waiting", "终端里手停了 45 秒：多半在等输出");
  assert.equal(workModeOf("敲命令行", 0.4, 5), "waiting", "专注不够（刚切过来 / 切得勤）也不算专心");
  assert.equal(workModeOf("敲命令行", 0.7, 5, true), "waiting", "终端里的 AI 正在跑：他在等它，边等边敲别的也不算专心");
  assert.equal(workModeOf("写代码", 0.7, 5), "deepWork");
  assert.equal(workModeOf("写代码", 0.5, 5), "light");
  assert.equal(workModeOf("看视频", 0.3, 600), "video");
  assert.equal(workModeOf("打游戏", 0.6, 1), "game");
  assert.equal(workModeOf("聊天", 0.3, 1), "light");
});

test("🚦 切换小账本：类别变了记一笔，10 分钟前的不算；回报这一类连着多久", () => {
  _resetActivityLedger();
  const t = 1_000_000;
  assert.deepEqual(noteActivity("敲命令行", t), { stableMs: 0, switches: 0 });
  assert.deepEqual(noteActivity("敲命令行", t + 60_000), { stableMs: 60_000, switches: 0 });
  noteActivity("聊天", t + 120_000);
  noteActivity("敲命令行", t + 150_000);
  assert.equal(noteActivity("敲命令行", t + 180_000).switches, 2);
  assert.equal(noteActivity("敲命令行", t + 15 * 60_000).switches, 0, "10 分钟前的切换过期了");
});
