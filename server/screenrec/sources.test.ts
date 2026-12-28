import assert from "node:assert/strict";
import { test } from "node:test";
import { classifySource, dominantSource, sourceLabel } from "./sources";

test("按程序名认：会议软件、通话、播放器、音乐", () => {
  assert.equal(classifySource("wemeetapp.exe", ""), "meeting");
  assert.equal(classifySource("Feishu.exe", "飞书"), "call", "双栖办公聊天软件平时按通话走内容判定，不盲判开会");
  assert.equal(classifySource("Feishu.exe", "飞书会议 - 项目周会"), "meeting", "窗口标题明示会议才直判 meeting");
  assert.equal(classifySource("DingTalk.exe", "钉钉"), "call");
  assert.equal(classifySource("DingTalk.exe", "钉钉视频会议"), "meeting");
  assert.equal(classifySource("WXWork.exe", "企业微信"), "call");
  assert.equal(classifySource("WeChat.exe", ""), "call");
  assert.equal(classifySource("PotPlayerMini64.exe", "某部电影.mkv"), "video");
  assert.equal(classifySource("cloudmusic.exe", ""), "music");
});

test("★★ 浏览器只能看标题：认得出的归类，认不出的老实说是浏览器", () => {
  assert.equal(classifySource("chrome.exe", "【某UP主】讲一讲显卡_哔哩哔哩_bilibili - Google Chrome"), "video");
  assert.equal(classifySource("msedge.exe", "Meet - abc-defg-hij - Google Meet"), "meeting");
  assert.equal(classifySource("chrome.exe", "某个文档 - Google Docs"), "browser");
  assert.equal(classifySource("unknown_game.exe", "某个游戏"), "other");
});

test("★★ 一段时间里主要是谁：会议中间弹一声微信，不能把整段算成通话", () => {
  const meet = { app: "wemeetapp.exe", title: "腾讯会议", peak: 0.4 };
  const ding = { app: "WeChat.exe", title: "微信", peak: 0.9 };
  const snaps = [[meet], [meet], [meet, ding], [meet], [meet]];
  assert.deepEqual(dominantSource(snaps), { app: "wemeetapp.exe", title: "腾讯会议", kind: "meeting" });
  assert.equal(dominantSource([]), null);
});

test("来源的说法：会议软件说名字，浏览器/播放器带上标题", () => {
  assert.equal(sourceLabel({ app: "wemeetapp.exe", title: "腾讯会议", kind: "meeting" }), "腾讯会议");
  assert.equal(sourceLabel({ app: "chrome.exe", title: "讲一讲显卡_哔哩哔哩_bilibili - Google Chrome", kind: "video" }), "Chrome 里的「讲一讲显卡_哔哩哔哩_bilibili」");
  assert.equal(sourceLabel({ app: "SomeGame.exe", title: "x", kind: "other" }), "SomeGame");
});

test("Oopz / KOOK 出声算通话（跟 Discord 一样）", () => {
  assert.equal(classifySource("oopz.exe", ""), "call");
  assert.equal(sourceLabel({ app: "Oopz.exe", title: "", kind: "call" }), "Oopz");
});

import { meetingHeard } from "./sources";

test("🎮 开会时摸鱼玩游戏：会议软件响过就算，哪怕游戏更响（主人 2026-12-01）", () => {
  const game = { app: "Terraria.exe", title: "Terraria", peak: 0.6 };
  const meet = { app: "wemeetapp.exe", title: "腾讯会议", peak: 0.1 };
  assert.equal(dominantSource([[game, meet]])?.app, "Terraria.exe", "最响的是游戏");
  assert.equal(meetingHeard([[game, meet]]), true, "但会议软件响过");
  assert.equal(meetingHeard([[game], [{ app: "chrome.exe", title: "腾讯会议 - 正在开会", peak: 0.05 }]]), true, "浏览器里的会议页也算");
  assert.equal(meetingHeard([[game, { app: "Weixin.exe", title: "", peak: 0.3 }]]), false, "微信 / 开黑语音不算会议");
  assert.equal(meetingHeard([[game, { ...meet, peak: 0 }]]), false, "开着没出声不算");
});

test("游戏时段的媒体、系统混音和会议不进游戏声纹池", async () => {
  const { gameAudioSource, shouldSweepAsGame } = await import("./sources");
  const source = (app:string, kind:string, title="") => gameAudioSource({app,kind,title});
  assert.ok(source("VALORANT-Win64-Shipping.exe","other"));
  assert.ok(source("SplitFiction-Win64-Shipping.exe","other"));
  assert.ok(source("eldenring.exe","other"));
  assert.ok(!source("哔哩哔哩.exe","video"));
  assert.ok(!source("chrome.exe","other","哔哩哔哩"));
  assert.ok(!source("audiodg.exe","other"));
  assert.ok(!source("weixin.exe","call"));

  for (const app of ["ts3client_win64.exe", "yy.exe", "kaiheila.exe", "heybox.exe", "gamebar.exe"]) {
    assert.equal(classifySource(app, ""), "call", app);
  }
  assert.equal(sourceLabel({ app: "ts3client_win64.exe", title: "", kind: "call" }), "TeamSpeak");
  assert.equal(sourceLabel({ app: "WXWork.exe", title: "", kind: "call" }), "企业微信");

  assert.equal(shouldSweepAsGame({ app: "Weixin.exe", kind: "call", callPurpose: "game", gaming: true }), true);
  assert.equal(shouldSweepAsGame({ app: "Oopz.exe", kind: "call", callPurpose: "game" }), true);
  assert.equal(shouldSweepAsGame({ app: "Weixin.exe", kind: "call", callPurpose: "meeting", gaming: true }), false);
  assert.equal(shouldSweepAsGame({ app: "Weixin.exe", kind: "call", callPurpose: "unknown", gaming: true }), false);
  assert.equal(shouldSweepAsGame({ app: "wemeetapp.exe", kind: "meeting", gaming: true }), false);
  assert.equal(shouldSweepAsGame({ app: "Terraria.exe", kind: "other", gaming: true, withMeeting: true }), false);
  assert.equal(shouldSweepAsGame({ app: "Terraria.exe", kind: "other", gaming: true }), true);
});

test("🔇 娱乐/赛事直播录屏降噪：识别直播间与电竞赛事自动跳过，严守公开课/讲座/技术直播/会议白名单", async () => {
  const { isEntertainmentLivestream } = await import("./sources");
  assert.equal(isEntertainmentLivestream({ app: "哔哩哔哩.exe", title: "桌面端直播间", kind: "video" }), true);
  assert.equal(isEntertainmentLivestream({ app: "chrome.exe", title: "某解说正在直播_哔哩哔哩直播 - Google Chrome", kind: "video" }), true);
  assert.equal(isEntertainmentLivestream({ app: "chrome.exe", title: "LPL 季后赛复盘与启点赛解说_哔哩哔哩", kind: "video" }), true);
  assert.equal(isEntertainmentLivestream({ app: "douyu.exe", title: "游戏房间", kind: "video" }), true);
  assert.equal(isEntertainmentLivestream({ app: "chrome.exe", title: "算法与数据结构公开课直播_哔哩哔哩", kind: "video" }), false);
  assert.equal(isEntertainmentLivestream({ app: "chrome.exe", title: "春季新品发布会直播", kind: "video" }), false);
  assert.equal(isEntertainmentLivestream({ app: "chrome.exe", title: "雨课堂直播课 - 统计学", kind: "video" }), false);
  assert.equal(isEntertainmentLivestream({ app: "wemeetapp.exe", title: "桌面端直播间讨论", kind: "meeting" }), false);
  assert.equal(isEntertainmentLivestream({ app: "哔哩哔哩.exe", title: "桌面端直播间", kind: "video", withMeeting: true }), false);
});
