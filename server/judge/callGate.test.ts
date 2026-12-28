import assert from "node:assert/strict";
import { test } from "node:test";
import { GAME_FOLLOW_MS, GAME_TALK_CAP_MS, gameTalkTo, isShortAnswer, letThroughInCall } from "./callGate";
import { stepForPet } from "../dshAcpDecide";

test("🎮 开黑语音里：像在使唤它的话放过去，跟队友聊的照旧只记不接", () => {
  assert.equal(letThroughInCall("帮我整理一下附近的烤肉店", false), "request");
  assert.equal(letThroughInCall("你查一下明天几点开门", false), "request");
  assert.equal(letThroughInCall("这把我们打得过吗", false), "");
  assert.equal(letThroughInCall("往左边走啊", false), "");
});

test("🎮 它正等着回答时，「好 / 不用」就是回它；没在等就不算", () => {
  assert.equal(letThroughInCall("好", true), "answer");
  assert.equal(letThroughInCall("不用了", true), "answer");
  assert.equal(letThroughInCall("好", false), "");
  assert.equal(isShortAnswer("行啊"), true);
  assert.equal(isShortAnswer("好的我等会儿再看"), false, "长的不是短答，交给判断器");
});

test("🔧 干活中的一步在桌宠上怎么显示：命令不念原文、网址只留域名、路径只留文件名、「好了」不报", () => {
  assert.equal(stepForPet("在跑 $p = Join-Path $env:TEMP 'x.js'"), "在跑一条命令");
  assert.equal(stepForPet("在查 https://example.com/a/b?c=1"), "在查网页 example.com");
  assert.equal(stepForPet("在写 C:\\Users\\someone\\Desktop\\清单.md"), "在写 清单.md");
  assert.equal(stepForPet("在用 web_search"), "在网上搜");
  assert.equal(stepForPet("跑 dir——好了"), "");
  assert.equal(stepForPet("在跑 dir——好了"), "");
});

test("★★ 打游戏时带「你」也不算对它说（2026-11-04）", () => {
  const away = { waitingAnswer: false, sincePetSpokeMs: Infinity, sinceAnchorMs: Infinity };
  for (const line of ["你守左边那条路", "你怎么又没跟上", "左边有两个人", "帮我架住门口", "给我留个位置", "你看一下后面"]) {
    assert.equal(gameTalkTo(line, away), "", line);
  }
});

test("★★ 打游戏时明确让它办事的照样放过去", () => {
  const away = { waitingAnswer: false, sincePetSpokeMs: Infinity, sinceAnchorMs: Infinity };
  for (const line of ["帮我查一下明天的天气", "提醒我十点睡觉", "帮我找找附近的店", "搜一下这个活动", "记一下这个电话"]) {
    assert.equal(gameTalkTo(line, away), "request", line);
  }
});

test("★★ 它正等他回话：回的就是答复；没等就不算", () => {
  assert.equal(gameTalkTo("好的", { waitingAnswer: true, sincePetSpokeMs: Infinity, sinceAnchorMs: Infinity }), "answer");
  assert.equal(gameTalkTo("好的", { waitingAnswer: false, sincePetSpokeMs: Infinity, sinceAnchorMs: Infinity }), "");
});

test("★★ 它自己续不上：刚叫过它才能接着说，从叫它那一下起有上限", () => {
  const line = "左边有两个人";
  assert.equal(gameTalkTo(line, { waitingAnswer: false, sincePetSpokeMs: 5000, sinceAnchorMs: 10_000 }), "follow", "叫过它、它刚说完");
  assert.equal(gameTalkTo(line, { waitingAnswer: false, sincePetSpokeMs: 5000, sinceAnchorMs: Infinity }), "", "它开过口但他没叫过它");
  assert.equal(gameTalkTo(line, { waitingAnswer: false, sincePetSpokeMs: GAME_FOLLOW_MS, sinceAnchorMs: 10_000 }), "", "它说完太久了");
  assert.equal(gameTalkTo(line, { waitingAnswer: false, sincePetSpokeMs: 5000, sinceAnchorMs: GAME_TALK_CAP_MS }), "", "一直接着说也有头");
});
