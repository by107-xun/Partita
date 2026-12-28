import assert from "node:assert/strict";
import { test } from "node:test";
import { CASUAL_VOICE, GAME_RECENT_MS, decideByContext, parseNature } from "./callNature";

const NOW = Date.parse("2026-10-20T20:00:00+08:00");
const base = { saidLabel: "", saidAt: 0, todos: [] as { what: string; dueAt: string }[], lastGameAt: 0, now: NOW };

test("🎧 第 1 层：他说过在开会 / 待办里的会快到点了 → 开会（压过游戏）", () => {
  assert.equal(decideByContext({ ...base, saidLabel: "跟组里开周会", saidAt: NOW - 5 * 60_000, lastGameAt: NOW })?.nature, "meeting");
  const todo = { what: "晚上八点线上组会", dueAt: new Date(NOW - 10 * 60_000).toISOString() };
  assert.equal(decideByContext({ ...base, todos: [todo] })?.layer, 1);
  assert.equal(decideByContext({ ...base, saidLabel: "跟组里开周会", saidAt: NOW - 3 * 3600_000 }), null, "说过但早过期了");
  assert.equal(decideByContext({ ...base, todos: [{ what: "组会", dueAt: new Date(NOW + 2 * 3600_000).toISOString() }] }), null, "会还早");
  assert.equal(decideByContext({ ...base, todos: [{ what: "交报告", dueAt: new Date(NOW).toISOString() }] }), null, "到点的不是会");
});

test("🎧 第 2 层：几分钟内前台是游戏 → 开黑；太久以前的不算", () => {
  assert.deepEqual(decideByContext({ ...base, lastGameAt: NOW - 60_000 }), { nature: "casual", why: "游戏在跑", layer: 2 });
  assert.equal(decideByContext({ ...base, lastGameAt: NOW - GAME_RECENT_MS - 1 }), null);
});

test("🎧 第 3 层：判断器那句 → 判定；拿不准 / 认不出就是判不出", () => {
  assert.equal(parseNature("MEETING"), "meeting");
  assert.equal(parseNature("casual。"), "casual");
  assert.equal(parseNature("UNSURE"), null);
  assert.equal(parseNature("不知道"), null);
});

test("🎧 哪些算这类语音软件", () => {
  for (const s of ["通话·Oopz", "discord.exe", "KOOK", "YY 语音"]) assert.ok(CASUAL_VOICE.test(s), s);
  for (const s of ["会议·腾讯会议", "微信", "yyyy-mm"]) assert.ok(!CASUAL_VOICE.test(s), s);
});

test("通话内容有多个不同的手柄操作才作为游戏证据，正式会议标记优先", async () => {
  const { gameCallSpeech, meetingCallSpeech, recordedCallPurpose } = await import("./callPurpose");
  const { resolveCallPurpose } = await import("./callNature");
  const controls = "X冲刺、Y互动、A跳跃、B取消";
  assert.equal(recordedCallPurpose(undefined, controls, false), "game");
  assert.equal(recordedCallPurpose(undefined, "下次开会记得带手柄", false), "unknown");
  assert.equal(recordedCallPurpose("meeting", controls, true), "meeting");
  assert.equal(parseNature("GAME"), "game");
  assert.equal(parseNature("not a MEETING"), null);

  assert.equal(gameCallSpeech("对面残血了快开大，中路推塔"), true);
  assert.equal(gameCallSpeech("拉我一下我倒地了先封烟"), true);
  assert.equal(gameCallSpeech("周末晚上要不要一起开黑"), false, "单次提及开黑不算游戏报点");

  const realWork = "今天同步一下项目进度和分工排期，前端接口文档周五截止前先发群里评审一下";
  assert.equal(meetingCallSpeech(realWork), true);
  assert.equal(recordedCallPurpose(undefined, realWork, true), "meeting");

  const meetPrior = { nature: "meeting" as const, why: "待办组会到点了", layer: 1 as const };
  const gamePrior = { nature: "casual" as const, why: "游戏在跑", layer: 2 as const };
  assert.equal(resolveCallPurpose({ ctx: meetPrior, contentRule: "game", contentModel: null }), "game", "会议取消打游戏时内容压过日程先验");
  assert.equal(resolveCallPurpose({ ctx: meetPrior, contentRule: null, contentModel: "casual" }), "casual", "本机模型判闲聊时压过日程先验");
  assert.equal(resolveCallPurpose({ ctx: gamePrior, contentRule: "meeting", contentModel: null }), "meeting", "挂着游戏窗口开正经会时内容压过前台游戏先验");
  assert.equal(resolveCallPurpose({ ctx: meetPrior, contentRule: null, contentModel: null }), "meeting", "无足够转写时用先验冷启动");
  assert.equal(resolveCallPurpose({ ctx: gamePrior, contentRule: null, contentModel: null }), "game");
  assert.equal(resolveCallPurpose({ ctx: null, contentRule: null, contentModel: null }), "unknown");
});

test("🎮 游戏语音模式判别：区分多人开黑语音 vs 单人游戏（含 NPC 角色配音）", async () => {
  const { classifyGameVoiceMode, hasBuiltinTeamVoice, isSoloStoryGame, looksLikeGameNpcVoice, looksLikeMultiplayerComms } = await import("./gameMode");

  assert.equal(hasBuiltinTeamVoice("VALORANT-Win64-Shipping.exe"), true);
  assert.equal(hasBuiltinTeamVoice("eldenring.exe"), false);
  assert.equal(isSoloStoryGame("eldenring.exe"), true);
  assert.equal(isSoloStoryGame("bg3_dx11.exe"), true);
  assert.equal(isSoloStoryGame("VALORANT-Win64-Shipping.exe"), false);

  assert.equal(looksLikeGameNpcVoice("勇者啊，命运的封印已经松动，帝国的领主正在召唤先祖之力"), true);
  assert.equal(looksLikeGameNpcVoice("兄弟们快封烟拆包，对面残血了"), false);
  assert.equal(looksLikeMultiplayerComms("封烟架枪我来下包"), true);

  assert.equal(
    classifyGameVoiceMode({ inGame: true, externalCallActive: true, gameApp: "eldenring.exe" }).mode,
    "multiplayer_voice",
  );
  assert.equal(
    classifyGameVoiceMode({ inGame: true, externalCallActive: false, gameApp: "VALORANT-Win64-Shipping.exe" }).mode,
    "multiplayer_voice",
  );
  assert.equal(
    classifyGameVoiceMode({
      inGame: true,
      externalCallActive: false,
      gameApp: "eldenring.exe",
      recentGameAudioText: "勇者阁下，命运的封印正在瓦解，休想踏入此地",
      recentOwnerUtterances: 1,
      recentOwnerText: "这 boss 怎么还有二阶段啊",
    }).mode,
    "solo_game",
  );
  assert.equal(
    classifyGameVoiceMode({
      inGame: true,
      externalCallActive: false,
      gameApp: "indie_rpg.exe",
      recentGameAudioText: "旅人，领主与长老正等待你完成使命",
      recentOwnerUtterances: 1,
    }).mode,
    "solo_game",
  );
  assert.equal(
    classifyGameVoiceMode({
      inGame: true,
      externalCallActive: false,
      gameApp: "unknown_game.exe",
      recentOwnerUtterances: 5,
    }).mode,
    "multiplayer_voice",
  );
});
