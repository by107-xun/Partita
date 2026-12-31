import assert from "node:assert/strict";
import { test } from "node:test";
import type { JudgeChat, JudgeRequest } from "./JudgeChat";
import { decideGroupReply, decideNoiseGate } from "./listenJudge";

function fakeChat(reply: string) {
  const seen: JudgeRequest[] = [];
  const chat: JudgeChat = async (req) => { seen.push(req); return reply; };
  return { chat, seen };
}
const BOOM: JudgeChat = async () => { throw new Error("模型抽风了"); };

const TURNS = [{ who: "主人", text: "今天好累啊" }, { who: "访客", text: "我也是" }];
const IN = { name: "小七", recentTurns: TURNS, who: "主人", text: "你觉得我该早点睡吗" };

test("三选一都认得出来", async () => {
  for (const [reply, want] of [["RESPOND", "RESPOND"], ["BACKCHANNEL", "BACKCHANNEL"], ["SILENT", "SILENT"]] as const) {
    assert.equal(await decideGroupReply(fakeChat(reply).chat, IN), want);
  }
  assert.equal(await decideGroupReply(fakeChat(" respond.\n").chat, IN), "RESPOND");
  assert.equal(await decideGroupReply(fakeChat("backchannel").chat, IN), "BACKCHANNEL");
});

test("吐了看不懂的东西就安静听着——宁可不吭声也别乱插嘴", async () => {
  assert.equal(await decideGroupReply(fakeChat("好的我这就回").chat, IN), "SILENT");
  assert.equal(await decideGroupReply(fakeChat("").chat, IN), "SILENT");
  assert.equal(await decideGroupReply(BOOM, IN), "SILENT", "模型抽风也不能乱接话");
});

test("最近对话和说话人要喂进去——判「这句是不是冲我说的」全靠它", async () => {
  const { chat, seen } = fakeChat("SILENT");
  await decideGroupReply(chat, IN);
  assert.equal(seen[0].maxTokens, 4, "选择题就该只吐几个 token");
  assert.equal(seen[0].temperature, 0);
  assert.match(seen[0].system, /小七/, "得让它知道自己叫什么，不然听不出被点名");
  assert.match(seen[0].user, /主人：今天好累啊/);
  assert.match(seen[0].user, /访客：我也是/);
  assert.match(seen[0].user, /最新一句（主人说）：你觉得我该早点睡吗/);
});

test("提示词里那条「默认 SILENT」不能被后人删掉", async () => {
  const { chat, seen } = fakeChat("SILENT");
  await decideGroupReply(chat, IN);
  assert.match(seen[0].system, /默认是 SILENT/);
  assert.match(seen[0].system, /在跟谁说/, "「谁在说不重要，在跟谁说才重要」是这段的核心判别法");
  assert.match(seen[0].system, /不是在问你/, "「在说你」和「在问你」要分开，这是 BACKCHANNEL 的立身之本");
});

test("没有上下文时也别把提示词拼坏", async () => {
  const { chat, seen } = fakeChat("RESPOND");
  await decideGroupReply(chat, { ...IN, recentTurns: [] });
  assert.match(seen[0].user, /最近对话：\n（无）/);
});

test("OK 放行、SKIP 拦掉", async () => {
  assert.equal(await decideNoiseGate(fakeChat("OK").chat, "帮我打开b站"), true);
  assert.equal(await decideNoiseGate(fakeChat("SKIP").chat, "嗯"), false);
  assert.equal(await decideNoiseGate(fakeChat(" skip \n").chat, "啊哦"), false, "小写和空白不该骗过它");
});

test("🔒 判断失败一律放行——漏掉主人一句话，比多回一句废话严重得多", async () => {
  assert.equal(await decideNoiseGate(BOOM, "今天天气怎么样"), true);
  assert.equal(await decideNoiseGate(fakeChat("").chat, "今天天气怎么样"), true);
  assert.equal(await decideNoiseGate(fakeChat("这句话没什么意义").chat, "呃"), true, "没明说 SKIP 就是放行");
});

test("闸门只喂那一句话，不带上下文——它只管这句是不是噪音", async () => {
  const { chat, seen } = fakeChat("OK");
  await decideNoiseGate(chat, "清河大学");
  assert.equal(seen[0].user, "清河大学");
  assert.equal(seen[0].maxTokens, 4);
  assert.match(seen[0].system, /绝大多数情况都回 OK/);
});

test("🎬 媒体在放：没冲着它、离它上次开口超过 25 秒 → YES 改 NO；它刚说完就回的照旧 YES", async () => {
  const { mediaGuard } = await import("./listenJudge");
  const media = "电脑正在放声音（某直播间）";
  const g = (text: string, s: number) => mediaGuard("YES", { media, text, name: "团子", sincePetSpokeMs: s * 1000 }).verdict;
  assert.equal(g("最后的八强了", Infinity), "NO", "它没开过口");
  assert.equal(g("第二张图是沙漠图", 138), "NO");
  assert.equal(g("然后红队选的是双控一突的阵容", 38), "NO");
  assert.equal(g("哈哈我纯看热闹", 12), "YES", "它刚问完，他在回答");
  assert.equal(g("确实挺好看的", 13), "YES");
  assert.equal(g("你觉得这把谁能赢", 300), "YES", "冲着它问");
  assert.equal(g("帮我查查比分", 300), "YES");
  assert.equal(g("团子看这个", 300), "YES", "叫了它名字");
});

test("🎬 媒体闸只会把 YES 改成 NO：没在放媒体一个字不动，NO / WAIT 原样", async () => {
  const { mediaGuard } = await import("./listenJudge");
  assert.equal(mediaGuard("YES", { media: "", text: "第二张图是沙漠图", name: "团子", sincePetSpokeMs: Infinity }).verdict, "YES");
  assert.equal(mediaGuard("WAIT", { media: "放着视频", text: "然后", name: "团子", sincePetSpokeMs: Infinity }).verdict, "WAIT");
  assert.equal(mediaGuard("NO", { media: "放着视频", text: "你好", name: "团子", sincePetSpokeMs: 1000 }).verdict, "NO");
});

test("🎬 接它话头的放行：它上一句说过的词又出现在他的话里，3 分钟内交回判断器（真机：隔 57 秒纠正它）", async () => {
  const { mediaGuard, sharesWords } = await import("./listenJudge");
  const media = "电脑正在放声音（某直播间）";
  const pet = "欸你换台了？刚还在看篮球呢，这会儿又足球啦。";
  const g = (text: string, s: number) => mediaGuard("YES", { media, text, name: "团子", sincePetSpokeMs: s * 1000, petLastLine: pet }).verdict;
  assert.equal(g("这是篮球啊这不是足球", 57), "YES", "带着它说过的词，是在接它的话");
  assert.equal(g("这是篮球啊这不是足球", 240), "NO", "过了 3 分钟就不算接话头了");
  assert.equal(g("然后红队选的是双控一突的阵容", 57), "NO", "跟它上一句没有共同的词，照样拦");
  assert.equal(sharesWords("这是一个好球", "这是一个问题"), false, "「这是」「一个」这种太常见，不算");
});

test("🎬 群聊：认不出是谁 + 电脑在放东西 → 附和改沉默；主人说的、要回应的、没放东西的都不动", async () => {
  const { groupMediaHush } = await import("./listenJudge");
  const media = "他在看视频";
  assert.equal(groupMediaHush("BACKCHANNEL", { isOwner: false, media }), "SILENT", "外放视频里的人不是在跟它聊");
  assert.equal(groupMediaHush("BACKCHANNEL", { isOwner: true, media }), "BACKCHANNEL", "主人本人说的照旧附和");
  assert.equal(groupMediaHush("BACKCHANNEL", { isOwner: false, media: "" }), "BACKCHANNEL", "没在放东西，可能真有访客");
  assert.equal(groupMediaHush("RESPOND", { isOwner: false, media }), "RESPOND", "访客真在问它，不拦");
  assert.equal(groupMediaHush("SILENT", { isOwner: false, media }), "SILENT");
});

test("🎬 媒体闸白名单（2026-12-10 真机）：看视频时直接说控灯/查设备状态/查待办课表放行，普通直播吐槽照样拦", async () => {
  const { mediaGuard } = await import("./listenJudge");
  const media = "电脑正在放声音（某直播间）";
  const g = (text: string, deviceNames?: string[]) =>
    mediaGuard("YES", { media, text, name: "团子", sincePetSpokeMs: Infinity, deviceNames }).verdict;
  for (const okText of [
    "看一下灯的状态",
    "把灯打开",
    "关灯",
    "调暗一点",
    "把桌灯调暖一点",
    "查一下明天的课表",
    "看看有哪些待办",
    "扫描一下新设备",
  ]) {
    assert.equal(g(okText), "YES", `明确指令应放行：${okText}`);
  }
  assert.equal(g("查一下小电箱功率", ["小电箱"]), "YES", "已接管自定义设备名也应放行");
  assert.equal(g("手机没电了", ["小电箱"]), "YES", "已接管智能家居设备时，典型模糊家居情景词应放行");
  assert.equal(g("屋里太暗了", ["桌灯"]), "YES", "已接管灯具时，屋里太暗了应放行");
  assert.equal(g("手机没电了"), "NO", "没有已接管设备时，媒体闸不放行模糊情景词");
  for (const blockText of [
    "最后的八强了",
    "第二张图是沙漠图",
    "这波打得真漂亮",
    "看一下这个操作太秀了",
  ]) {
    assert.equal(g(blockText), "NO", `普通直播吐槽仍应拦截：${blockText}`);
  }
});

test("🗣️ 身边有人聊天/演示防插嘴（2026-12-10 真机）：第三人称介绍、多人在线、连遭打断均收紧，明确点名/指令照常放行", async () => {
  const { nearbyConversationGuard, isTalkingAboutPetToOther, ADDRESSED_SYS } = await import("./listenJudge");
  assert.match(ADDRESSED_SYS("团子", true, true), /身边有人时拿不准先判 NO/);
  assert.match(ADDRESSED_SYS("团子", true, false), /默认是 YES/);

  for (const demoLine of [
    "他不会听你的他有声纹识别的",
    "没有这是我另外做的一个软件",
    "你自己做的软件哦对呀",
  ]) {
    assert.equal(isTalkingAboutPetToOther(demoLine), true, demoLine);
    assert.equal(
      nearbyConversationGuard("YES", { text: demoLine, name: "团子", othersAround: false, bargeInStreak: 0 }).verdict,
      "NO",
      `演示/第三人称聊起桌宠应拦：${demoLine}`,
    );
  }

  for (const ctx of [
    { othersAround: true, bargeInStreak: 0 },
    { othersAround: false, bargeInStreak: 2 },
  ]) {
    for (const sideTalk of [
      "这个是我要做的事情，下周开始汇报",
      "刚才不是开过了吗让那关灯了关灯",
      "根我就没听清开灯",
      "我想再晚一点六点或者七点再发",
    ]) {
      assert.equal(
        nearbyConversationGuard("YES", { text: sideTalk, name: "团子", ...ctx, deviceNames: ["床头灯"] }).verdict,
        "NO",
        `身边对话中非明确指令应拦：${sideTalk}`,
      );
    }
    for (const directCmd of [
      "团子帮我看看",
      "开灯",
      "把灯调暗一点",
      "查一下明天的课表",
      "帮我查一下今天的待办",
    ]) {
      assert.equal(
        nearbyConversationGuard("YES", { text: directCmd, name: "团子", ...ctx, deviceNames: ["床头灯"] }).verdict,
        "YES",
        `明确点名/指令应放行：${directCmd}`,
      );
    }
  }

  assert.equal(
    nearbyConversationGuard("YES", { text: "我想再晚一点再交", name: "团子", othersAround: false, bargeInStreak: 1 }).verdict,
    "YES",
  );
});

test("🎮🎬 情境感知对象闸 + 桌宠能做 vs 队友能做能力分流（2026-12-18）", async () => {
  const {
    ADDRESSED_SYS,
    formatAddressedSceneBlock,
    looksLikePetOnlyCapability,
    mediaGuard,
    shouldRouteGameSpeechToJudge,
  } = await import("./listenJudge");

  const media = "电脑正在放声音（某视频）";
  assert.equal(
    mediaGuard("YES", { media, text: "我想看看现在我电脑都连了什么蓝牙设备", name: "团子", sincePetSpokeMs: Infinity }).verdict,
    "YES",
  );
  assert.equal(
    mediaGuard("YES", { media, text: "我想打开任务管理器", name: "团子", sincePetSpokeMs: Infinity }).verdict,
    "YES",
  );
  assert.equal(
    mediaGuard("YES", { media, text: "这波反转太离谱了", name: "团子", sincePetSpokeMs: Infinity }).verdict,
    "NO",
  );

  assert.equal(looksLikePetOnlyCapability("我想看看现在我电脑都连了什么蓝牙设备"), true);
  assert.equal(looksLikePetOnlyCapability("明天几点有课"), true);
  assert.equal(looksLikePetOnlyCapability("帮我架一下A大"), false);
  assert.equal(looksLikePetOnlyCapability("拉我一下我残血了"), false);
  assert.equal(looksLikePetOnlyCapability("你去种田我来整理箱子"), false);
  assert.equal(looksLikePetOnlyCapability("帮我给地里浇水再去矿洞拿材料"), false);

  assert.equal(
    shouldRouteGameSpeechToJudge({
      text: "A大两个帮我架一下",
      isOwner: true,
      gameVoiceMode: "multiplayer_voice",
      gameTalkResult: "",
    }).route,
    "silent",
  );
  assert.equal(
    shouldRouteGameSpeechToJudge({
      text: "你去种田顺便整理箱子",
      isOwner: true,
      gameVoiceMode: "multiplayer_voice",
      gameTalkResult: "",
    }).route,
    "silent",
  );
  assert.equal(
    shouldRouteGameSpeechToJudge({
      text: "我想看看现在我电脑都连了什么蓝牙设备",
      isOwner: true,
      gameVoiceMode: "multiplayer_voice",
      gameTalkResult: "",
    }).route,
    "judge",
  );

  assert.equal(
    shouldRouteGameSpeechToJudge({
      text: "卧槽吓死我了",
      isOwner: true,
      gameVoiceMode: "solo_game",
      gameTalkResult: "",
    }).route,
    "banter",
  );
  assert.equal(
    shouldRouteGameSpeechToJudge({
      text: "这关Boss怎么打啊",
      isOwner: true,
      gameVoiceMode: "solo_game",
      gameTalkResult: "",
    }).route,
    "judge",
  );
  assert.equal(
    mediaGuard("YES", { media, text: "这关Boss怎么打啊", name: "团子", sincePetSpokeMs: Infinity, soloGame: true }).verdict,
    "YES",
  );

  const mpPrompt = ADDRESSED_SYS("团子", true, false, {
    media,
    game: { active: true, title: "Valorant", voiceMode: "multiplayer_voice", petIsTeammate: false },
  });
  assert.match(mpPrompt, /桌宠能做 vs 队友能做/);
  assert.match(mpPrompt, /后台媒体/);
  assert.match(formatAddressedSceneBlock({ game: { active: true, title: "Balatro", voiceMode: "solo_game" } }), /单人游戏/);

  const { detectActiveVoiceChannelApp } = await import("./listenJudge");
  assert.deepEqual(
    detectActiveVoiceChannelApp({ foregroundApp: "oopz.exe" }),
    { kind: "voice_channel", appName: "Oopz" },
  );
  assert.deepEqual(
    detectActiveVoiceChannelApp({
      foregroundApp: "Antigravity.exe",
      openWindows: [{ app: "oopz.exe", title: "Oopz", minimized: false }],
    }),
    { kind: "voice_channel", appName: "Oopz" },
  );
  assert.deepEqual(
    detectActiveVoiceChannelApp({
      foregroundApp: "chrome.exe",
      openWindows: [{ app: "wemeetapp.exe", title: "腾讯会议", minimized: false }],
    }),
    { kind: "meeting", appName: "腾讯会议" },
  );
  assert.equal(
    detectActiveVoiceChannelApp({
      foregroundApp: "chrome.exe",
      openWindows: [{ app: "discord.exe", title: "Discord", minimized: true }],
    }),
    null,
    "最小化的 Discord 不误判为语音通话",
  );
  assert.deepEqual(
    detectActiveVoiceChannelApp({
      foregroundApp: "chrome.exe",
      openWindows: [
        { app: "discord.exe", title: "Discord", minimized: false },
        { app: "steamwebhelper.exe", title: "Steam", minimized: false },
      ],
    }),
    { kind: "voice_channel", appName: "Discord" },
  );
  assert.match(
    ADDRESSED_SYS("团子", true, false, { voiceCallApp: "Oopz" }),
    /正在语音通话时拿不准先判 NO/,
  );

  assert.equal(
    detectActiveVoiceChannelApp({
      foregroundApp: "Antigravity.exe",
      openWindows: [{ app: "oopz.exe", title: "Oopz", minimized: false }],
      soundingApps: ["哔哩哔哩.exe"],
      audioTelemetryFresh: true,
    }),
    null,
    "Oopz 挂后台且零音频输出时不得误锁通话防插嘴",
  );
  assert.deepEqual(
    detectActiveVoiceChannelApp({
      foregroundApp: "Antigravity.exe",
      openWindows: [{ app: "oopz.exe", title: "Oopz", minimized: true }],
      soundingApps: ["oopz.exe"],
      audioTelemetryFresh: true,
    }),
    { kind: "voice_channel", appName: "Oopz" },
    "Oopz 实测有音频输出时立即判为语音频道活跃",
  );
  assert.equal(
    detectActiveVoiceChannelApp({
      foregroundApp: "chrome.exe",
      openWindows: [{ app: "oopz.exe", title: "Oopz", minimized: true }],
    }),
    null,
    "无音频遥测时，最小化挂托盘的 Oopz 也不误锁",
  );
});

test("🎯 2026-12-31 回归：群聊模式下主人发出的明确桌面/窗口/直播间操控指令不该被静默吞掉", async () => {
  const { shouldBypassGroupSilenceForOwnerCommand } = await import("./listenJudge");
  for (const cmd of [
    "把把网易云的那个界面关掉。",
    "现在这个最前面的什么店面把它关了，我不要这个投稿。",
    "呃，点那个直播。",
    "点一下现在屏目。",
    "点一下第一个直播间。",
    "开一下那个第一个直播间。",
  ]) {
    assert.equal(
      shouldBypassGroupSilenceForOwnerCommand({ text: cmd, petName: "团子", deviceNames: ["床头灯"] }),
      true,
      `主人桌面操控指令在群聊模式下也应放行：${cmd}`,
    );
  }
  for (const nonCmd of [
    "他不会听你的他有声纹识别的",
    "刚才不是开过了吗让那关灯了关灯",
    "你今天中午吃啥",
    "这波打得真漂亮",
  ]) {
    assert.equal(
      shouldBypassGroupSilenceForOwnerCommand({ text: nonCmd, petName: "团子", deviceNames: ["床头灯"] }),
      false,
      `非操控闲聊或第三人称介绍仍保持群聊克制：${nonCmd}`,
    );
  }
});
