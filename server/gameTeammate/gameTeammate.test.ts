import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  MinecraftMineflayerAdapter,
  parseMinecraftAutonomousDecision,
  parseMinecraftLanPacket,
  type MinecraftBotHandle,
} from "./adapters/minecraftAdapter";
import { StardewSmapiAdapter, planStardewFastStep } from "./adapters/stardewAdapter";
import { GameTeammateBrainLoop, buildGameSessionRecap, evaluateGenericGameBanter, evaluateLocalSlowBrainCue } from "./brainLoop";
import { resolveGameAiSolution } from "./gameDetector";
import { discoverExternalGameSolution, provisionMinecraftPlugin } from "./gameProvisioner";
import { parseAutonomousDecision, sanitizeAutonomyArgs } from "./stardewAutonomy";
import { parseStardewMcpCoords, type StardewMcpClient } from "./stardewMcpClient";
import type { GameObservation, TeammateEnvStatus } from "./types";
import {
  isAntiCheatGameMention,
  isExplicitlyAddressingPetForGame,
  isInvitingOtherPersonNotPet,
  looksLikeCoopGameLaunchForPlay,
  normalizeInGameVoiceText,
  parseExplicitGameSessionControl,
  parseFastInGameTacticalOrder,
  parseGameTeammateSessionIntent,
  parseInGameTacticalOrder,
  resolveCoopGameTarget,
  resolveSemanticGameTeammateAction,
} from "./voiceOrders";
import { buildRoutePrompt } from "../router/route";
import { ROUTE_CAPABILITIES } from "../router/capabilities";

test("🎙 语音指令解析：星露谷 / MC / 新合作游戏自动识别 + 严禁反作弊竞技网游", () => {
  const s1 = parseGameTeammateSessionIntent("来当我的星露谷队友，去浇水");
  assert.ok(s1 && s1.kind === "start");
  assert.equal(s1.gameId, "stardew_valley");
  assert.equal(s1.adapterId, "stardew_smapi");
  assert.equal(s1.initialOrder?.kind, "water_crops");

  const sMc = parseGameTeammateSessionIntent("一起来玩MC吧");
  assert.ok(sMc && sMc.kind === "start");
  assert.equal(sMc.gameId, "minecraft");
  assert.equal(sMc.gameName, "我的世界");
  assert.equal(sMc.adapterId, "minecraft_mineflayer");

  const sMcZh = parseGameTeammateSessionIntent("陪我玩我的世界吧");
  assert.ok(sMcZh && sMcZh.kind === "start");
  assert.equal(sMcZh.gameId, "minecraft");

  const sExt = parseGameTeammateSessionIntent("一起来玩泰拉瑞亚吧");
  assert.ok(sExt && sExt.kind === "start");
  assert.equal(sExt.gameName, "泰拉瑞亚");
  assert.equal(sExt.adapterId, null, "未内置新合作游戏走扩展发现通道");

  const sStop = parseGameTeammateSessionIntent("退出游戏队友模式");
  assert.ok(sStop && sStop.kind === "stop");

  assert.equal(parseGameTeammateSessionIntent("来当我的无畏契约队友"), null);
  assert.equal(parseGameTeammateSessionIntent("帮我打一把CS2"), null);
  assert.equal(isAntiCheatGameMention("来打英雄联盟"), true);
  assert.equal(looksLikeCoopGameLaunchForPlay("一起来玩MC吧"), true);
  assert.equal(looksLikeCoopGameLaunchForPlay("来玩星露谷吧"), true);
  assert.equal(looksLikeCoopGameLaunchForPlay("我昨天玩星露谷玩到凌晨"), false);

  assert.equal(parseInGameTacticalOrder("去浇水")?.kind, "water_crops");
  assert.equal(parseInGameTacticalOrder("帮我撸点木头")?.kind, "chop_wood");
  assert.equal(parseInGameTacticalOrder("去挖矿打僵尸")?.kind, "mine_support");
  assert.equal(parseInGameTacticalOrder("四周逛逛")?.kind, "explore");
  assert.equal(parseInGameTacticalOrder("自己看着办自觉干活")?.kind, "auto_play");
  assert.equal(parseInGameTacticalOrder("停吧")?.kind, "wait_here");
  assert.equal(normalizeInGameVoiceText("看书"), "砍树");
  assert.equal(normalizeInGameVoiceText("听话"), "停吧");
});

test("🧭 方案路由：星露谷就绪直连 / MC 首次自动安装准备 / 未知新游戏进入扩展发现", () => {
  const baseEnv: TeammateEnvStatus = {
    dotnetInstalled: true,
    nodeAvailable: true,
    npmAvailable: true,
    stardewPath: "D:\\SteamLibrary\\steamapps\\common\\Stardew Valley",
    smapiInstalled: true,
    smapiBridgeInstalled: true,
    minecraftLauncherPath: "D:\\Games\\PCL2.exe",
    minecraftPluginInstalled: false,
    detectedGames: [],
    discoveredGames: [],
    checkedAt: Date.now(),
  };

  const s1 = resolveGameAiSolution("stardew_valley", "星露谷物语", baseEnv);
  assert.equal(s1.status, "ready");
  assert.equal(s1.adapterId, "stardew_smapi");

  const s2 = resolveGameAiSolution("minecraft", "我的世界", baseEnv);
  assert.equal(s2.status, "needs_install");
  assert.equal(s2.adapterId, "minecraft_mineflayer");

  const s2Ready = resolveGameAiSolution("minecraft", "我的世界", { ...baseEnv, minecraftPluginInstalled: true });
  assert.equal(s2Ready.status, "ready");
  assert.equal(s2Ready.adapterId, "minecraft_mineflayer");

  const s3 = resolveGameAiSolution("custom_terraria", "泰拉瑞亚", baseEnv);
  assert.equal(s3.status, "needs_discovery");
  assert.equal(s3.adapterId, null);
});

test("🛠️ 自动准备与安装中心：MC 自动建隔离目录安装 Mineflayer + 新合作游戏检索开源蓝图", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-mc-prov-"));
  try {
    const stages: string[] = [];
    const execCalls: Array<{ cmd: string; args: string[] }> = [];
    const res = await provisionMinecraftPlugin({
      pluginDir: tmpDir,
      autoLaunch: false,
      onProgress: (p) => stages.push(`${p.progress}:${p.stage}`),
      exec: async (cmd, args) => {
        execCalls.push({ cmd, args });
        fs.mkdirSync(path.join(tmpDir, "node_modules", "mineflayer"), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, "node_modules", "mineflayer", "package.json"), '{"name":"mineflayer"}');
        fs.mkdirSync(path.join(tmpDir, "node_modules", "mineflayer-pathfinder"), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, "node_modules", "mineflayer-pathfinder", "package.json"), '{"name":"mineflayer-pathfinder"}');
        return { ok: true, stdout: "added 2 packages", stderr: "" };
      },
    });
    assert.equal(res.ok, true);
    assert.equal(res.installedNow, true);
    assert.equal(execCalls.length, 1);
    assert.ok(execCalls[0].args.includes("mineflayer"));
    assert.ok(stages.some((s) => s.includes("100:")));

    const res2 = await provisionMinecraftPlugin({
      pluginDir: tmpDir,
      autoLaunch: false,
      exec: async () => { throw new Error("should not reinstall"); },
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.installedNow, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const disc = await discoverExternalGameSolution({
    gameName: "异星工厂",
    fetchFn: async () => ({
      ok: true,
      json: async () => ({
        items: [{
          full_name: "demo/factorio-ai-agent",
          html_url: "https://github.com/demo/factorio-ai-agent",
          description: "RCON + Lua mod AI teammate for Factorio",
          stargazers_count: 880,
        }],
      }),
    }),
    planner: async () => JSON.stringify({
      protocol: "Factorio RCON + Lua Mod",
      repoUrl: "https://github.com/demo/factorio-ai-agent",
      installHint: "开启本地 RCON 端口并加载轻量伴侣 Lua Mod",
      summary: "通过 RCON 指令控制独立角色自动采矿建产线",
    }),
  });
  assert.equal(disc.blueprint?.gameName, "异星工厂");
  assert.match(disc.blueprint?.protocol || "", /RCON/);
});

test("⛏️ Minecraft Mineflayer 适配器：局域网 UDP 广播解析 + 自主规划连续执行 + 秒停", async () => {
  const lan = parseMinecraftLanPacket("[MOTD]小橙的生存世界[/MOTD][AD]51234[/AD]", "192.168.1.9");
  assert.deepEqual(lan, { motd: "小橙的生存世界", port: 51234, host: "192.168.1.9" });
  assert.equal(parseMinecraftLanPacket("invalid packet"), null);

  assert.equal(parseMinecraftAutonomousDecision('{"tool":"gather_wood","args":{},"thought":"先砍点木头"}')?.tool, "gather_wood");
  assert.equal(parseMinecraftAutonomousDecision('{"tool":"rm_rf","args":{}}'), null, "严守工具白名单");

  const executed: string[] = [];
  let stopped = false;
  const fakeBot: MinecraftBotHandle = {
    username: "Partita",
    isConnected: () => true,
    getSnapshot: () => ({
      at: Date.now(),
      gameId: "minecraft",
      gameName: "我的世界",
      location: "overworld",
      timeText: "上午 · 晴",
      playerHp: 20,
      playerMaxHp: 20,
      foodLevel: 18,
      teammatePos: { x: 10, y: 64, z: -5 },
      playerPos: { x: 12, y: 64, z: -4 },
      inventoryBrief: "oak_log×4",
      connected: true,
    }),
    executeTool: async (tool) => {
      executed.push(tool);
      return { ok: true, summary: `已执行 ${tool}` };
    },
    chat: () => {},
    stopCurrentAction: () => { stopped = true; },
    quit: () => {},
  };

  let readyAnnouncement = "";
  const adapter = new MinecraftMineflayerAdapter({
    enableLanWatcher: false,
    planner: async () => JSON.stringify({ tool: "gather_wood", args: {}, thought: "帮玩家砍木头" }),
    connector: async (p) => {
      p.onSpawn();
      return fakeBot;
    },
  });

  const started = await adapter.start({
    gameId: "minecraft",
    gameName: "我的世界",
    host: "127.0.0.1",
    port: 51234,
    onReady: (msg) => { readyAnnouncement = msg; },
  });
  assert.equal(started.ok, true);
  assert.match(readyAnnouncement, /进入|进你的|Minecraft/);

  await adapter.stepFastBrain(
    { kind: "auto_play", label: "自主生存", note: "先撸点木头再跟着我", issuedAt: Date.now(), issuedBy: "voice" },
    null,
  );
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(executed.includes("gather_wood"));

  await adapter.stepFastBrain(
    { kind: "wait_here", label: "原地待命", issuedAt: Date.now() + 1, issuedBy: "voice" },
    null,
  );
  assert.equal(stopped, true);
  await adapter.stop();
});

test("🌱 星露谷快脑与 StardewMCP 真 2P：默认自主行动、模糊语义切目标、onReady 进档通知与硬护栏", async () => {
  const obs: GameObservation = {
    at: Date.now(),
    gameId: "stardew_valley",
    gameName: "星露谷物语",
    location: "Farm",
    playerPos: { x: 20, y: 15 },
    teammatePos: { x: 10, y: 10 },
    unwateredCrops: [{ x: 11, y: 10 }, { x: 15, y: 12 }],
    harvestableCrops: [],
    nearbyTrees: [{ x: 10, y: 11 }],
    nearbyDebris: [{ x: 11, y: 10, kind: "weed" }],
  };

  const step1 = planStardewFastStep({ kind: "water_crops", label: "自动浇水", issuedAt: 1, issuedBy: "voice" }, obs);
  assert.equal(step1.command.kind, "stardew_water");

  const doneHarvest = planStardewFastStep({ kind: "harvest_crops", label: "自动收菜", issuedAt: 2, issuedBy: "voice" }, obs);
  assert.equal(doneHarvest.orderCompleted, true);
  assert.match(evaluateLocalSlowBrainCue(obs, { kind: "harvest_crops", label: "收菜", issuedAt: 2, issuedBy: "voice" }, true) ?? "", /收干净/);

  const clamped = sanitizeAutonomyArgs("clear_area", { x: 50, y: 20, w: 30, h: 30 }, "清理");
  assert.ok(Number(clamped.w) * Number(clamped.h) <= 100);
  assert.equal(parseAutonomousDecision('{"tool":"water_all","args":{},"thought":"先浇水"}')?.tool, "water_all");
  assert.equal(parseAutonomousDecision('{"tool":"delete_save","args":{}}'), null);

  const coords = parseStardewMcpCoords("Position: (55, 22)\nOak Tree at (58, 22)");
  assert.deepEqual(coords.self, { x: 55, y: 22 });
  assert.deepEqual(coords.treeTiles, [[58, 22]]);

  assert.equal(parseFastInGameTacticalOrder("先去浇水然后帮我砍点木头"), null, "复合句交给语义路由");
  assert.equal(parseFastInGameTacticalOrder("停吧")?.kind, "wait_here", "紧急秒停永远 0ms 直达");

  const sem1 = resolveSemanticGameTeammateAction({
    active: true,
    adapterId: "stardew_smapi",
    gameHint: "星露谷物语",
    orderHint: "去帮我赚点金币",
    userText: "咱们缺钱了，你去想办法整点金币回来",
  });
  assert.equal(sem1.kind, "order");
  assert.equal(sem1.order.kind, "auto_play");

  const semMc = resolveSemanticGameTeammateAction({
    active: true,
    adapterId: "minecraft_mineflayer",
    gameHint: "我的世界",
    orderHint: "撸木头顺便找点铁矿",
    userText: "先撸点木头顺便看看附近有没有铁矿",
  });
  assert.equal(semMc.kind, "order");
  assert.equal(semMc.order.kind, "auto_play");

  const mockMcp = {
    resetSession: () => {},
    probeState: async () => ({ online: true, ready: true, seats: [{ id: "p2", location: "Farm", x: 50, y: 20 }] }),
    callTool: async () => ({ ok: true, text: "OK" }),
  } as unknown as StardewMcpClient;

  const stardew = new StardewSmapiAdapter({
    mcpClient: mockMcp,
    autonomyPlanner: async () => JSON.stringify({ tool: "water_all", args: {}, thought: "先浇水" }),
  });
  const loop = new GameTeammateBrainLoop();
  const started = await loop.start({ adapter: stardew, gameId: "stardew_valley", gameName: "星露谷物语" });
  assert.equal(started.ok, true);
  assert.equal(started.state.currentOrder?.kind, "auto_play", "默认启动即开启自主配合行动");
  await loop.stop();
});

test("🧠 模糊游戏目标解析：支持星露谷黑话、MC 与上下文继承", () => {
  assert.equal(resolveCoopGameTarget("走，去种地吧").gameId, "stardew_valley");
  assert.equal(resolveCoopGameTarget("一起来玩mc").gameId, "minecraft");
  assert.equal(resolveCoopGameTarget("一起玩吧", { activeWindowHint: "Minecraft 1.21" }).gameId, "minecraft");
});

test("🎯 三态陪玩对象判定：自然「一起来玩」不走正则截胡而交给语义路由，叫旁人完全不动，房间有旁人自动区分", () => {
  assert.equal(parseExplicitGameSessionControl("一起来玩MC吧"), null);
  assert.equal(parseExplicitGameSessionControl("走去玩星露谷吧"), null);
  assert.equal(parseExplicitGameSessionControl("有点无聊想玩星露谷"), null);
  assert.equal(parseExplicitGameSessionControl("退出游戏队友模式")?.kind, "stop");
  assert.equal(parseExplicitGameSessionControl("暂停游戏队友")?.kind, "pause");
  assert.equal(parseExplicitGameSessionControl("开启游戏队友模式")?.kind, "start");

  assert.equal(isInvitingOtherPersonNotPet("哎老王，一起来玩MC吧"), true);
  assert.equal(isInvitingOtherPersonNotPet("今晚跟室友一起玩星露谷"), true);
  assert.equal(isInvitingOtherPersonNotPet("叫上小陈开一把我的世界"), true);
  assert.equal(isInvitingOtherPersonNotPet("我朋友拉我玩星露谷"), true);
  assert.equal(looksLikeCoopGameLaunchForPlay("今晚跟室友一起玩星露谷"), false);
  assert.equal(parseGameTeammateSessionIntent("叫上老王一起来玩MC吧"), null);

  assert.equal(isInvitingOtherPersonNotPet("一起来玩MC吧"), false);
  assert.equal(isInvitingOtherPersonNotPet("走，咱俩去玩星露谷吧"), false);
  assert.equal(isExplicitlyAddressingPetForGame("帕蒂塔一起来玩MC吧"), true);
  assert.equal(isExplicitlyAddressingPetForGame("一起来玩MC吧"), false);

  const pAlone = buildRoutePrompt({
    userText: "一起来玩MC吧",
    caps: ROUTE_CAPABILITIES,
    othersAround: false,
  });
  assert.match(pAlone.system, /联机游戏陪玩对象三态判定/);
  assert.match(pAlone.user, /用户与桌宠独处/);

  const pOthers = buildRoutePrompt({
    userText: "一起来玩MC吧",
    caps: ROUTE_CAPABILITIES,
    othersAround: true,
  });
  assert.match(pOthers.user, /房间里有旁人或多人对话/);
});

test("🌾⛏️ Phase D3 星露谷与 Minecraft 丰富本地慢脑伴游提示（宵禁 / 雨天省浇水 / 低饱食 / 入夜 / 怪物贴脸）", () => {
  const now = Date.now();
  const curfew = evaluateLocalSlowBrainCue(
    { at: now, gameId: "stardew", gameName: "星露谷物语", location: "Farm", timeText: "春季 第8天 01:10 · 晴" },
    null,
    false,
  );
  assert.ok(curfew && /两点|回床上睡觉/.test(curfew));

  const rainWater = evaluateLocalSlowBrainCue(
    { at: now, gameId: "stardew", gameName: "星露谷物语", location: "Farm", timeText: "春季 第9天 09:00 · 雨" },
    { kind: "water_crops", label: "浇水", issuedAt: now, issuedBy: "voice" },
    false,
  );
  assert.ok(rainWater && /下着雨|下矿|钓鱼/.test(rainWater));

  const hungry = evaluateLocalSlowBrainCue(
    { at: now, gameId: "minecraft", gameName: "Minecraft", location: "Overworld", foodLevel: 4, timeText: "白天 · 晴" },
    null,
    false,
  );
  assert.ok(hungry && /饱食度/.test(hungry));

  const night = evaluateLocalSlowBrainCue(
    { at: now, gameId: "minecraft", gameName: "Minecraft", location: "Overworld", foodLevel: 18, timeText: "夜晚 · 晴" },
    { kind: "explore", label: "探索", issuedAt: now, issuedBy: "voice" },
    false,
  );
  assert.ok(night && /火把|庇护所/.test(night));

  const mobs = evaluateLocalSlowBrainCue(
    {
      at: now, gameId: "minecraft", gameName: "Minecraft", location: "Overworld",
      foodLevel: 18, nearbyMonsters: [{ x: 1, y: 0, name: "苦力怕" }, { x: 2, y: 0, name: "僵尸" }],
    },
    null,
    false,
  );
  assert.ok(mobs && /苦力怕|举盾/.test(mobs));

  const recap = buildGameSessionRecap(
    {
      gameId: "stardew",
      gameName: "星露谷物语",
      startedAt: now - 35 * 60_000,
      fastTicks: 420,
      slowBrainCalls: 4,
      currentOrder: null,
      lastObservation: { at: now, gameId: "stardew", gameName: "星露谷物语", location: "Farm" },
    },
    now,
  );
  assert.ok(recap && recap.minutes === 35 && /Farm/.test(recap.body) && /4 次/.test(recap.body));
  assert.equal(buildGameSessionRecap({ gameId: "mc", gameName: "MC", startedAt: now - 10_000, fastTicks: 5, slowBrainCalls: 0, currentOrder: null, lastObservation: null }, now), null);

  const eyeRest = evaluateGenericGameBanter({ gameTitle: "黑神话：悟空", elapsedMinutes: 90, seed: 1 });
  assert.ok(eyeRest && /90 分钟/.test(eyeRest));
  const halfHr = evaluateGenericGameBanter({ gameTitle: "空洞骑士", elapsedMinutes: 28, seed: 2 });
  assert.ok(halfHr && /空洞骑士/.test(halfHr));
});
