import assert from "node:assert/strict";
import { test } from "node:test";
import { parseVoiceControlIntent } from "../voiceSettings";
import { parseSystemToolIntent } from "../desktopGuide/systemToolIntent";
import {
  buildQuietOfficeSkipHint,
  classifyNameCall,
  evaluateAmbientGate,
  resolveAmbientVoiceMode,
  setAmbientModeOverride,
  ShortOtherSpeakerTracker,
} from "./ambientPolicy";
import {
  arbitratePendingReply,
  chooseFuzzyToolLane,
  resolveUrgentStopTarget,
} from "./intentArbitrator";

test("🎙 Voice V2 三境自适应模式：办公/上课/会议自动切极静档，短句旁人爆发自动切社交克制档", () => {
  setAmbientModeOverride("auto");

  assert.equal(resolveAmbientVoiceMode({ inFormalMeeting: true }).mode, "quiet_office");
  assert.equal(resolveAmbientVoiceMode({ inScheduledClass: true }).mode, "quiet_office");
  assert.equal(resolveAmbientVoiceMode({ placeCategory: "work" }).mode, "quiet_office");
  assert.equal(resolveAmbientVoiceMode({ placeCategory: "study" }).mode, "quiet_office");
  assert.equal(resolveAmbientVoiceMode({ placeLabel: "南区图书馆自习室" }).mode, "quiet_office");

  assert.equal(resolveAmbientVoiceMode({ shortOtherBurstActive: true }).mode, "social");
  assert.equal(resolveAmbientVoiceMode({ cameraOthersPresent: true }).mode, "social");
  assert.equal(resolveAmbientVoiceMode({}).mode, "solo");

  assert.equal(resolveAmbientVoiceMode({ override: "quiet_office" }).mode, "quiet_office");
  assert.equal(resolveAmbientVoiceMode({ override: "solo", placeCategory: "work" }).mode, "solo");

  const tracker = new ShortOtherSpeakerTracker();
  const t0 = 1_000_000;
  assert.equal(tracker.recordShortNonOwner({ ownerSim: 0.12, peakRms: 0.02, farVoiceRms: 0.04, now: t0 }), false, "远场轻声不计数");
  assert.equal(tracker.recordShortNonOwner({ ownerSim: 0.26, peakRms: 0.09, farVoiceRms: 0.04, now: t0 + 1000 }), false, "接近主人声纹不计数");
  assert.equal(tracker.recordShortNonOwner({ ownerSim: 0.11, peakRms: 0.08, farVoiceRms: 0.04, now: t0 + 2000 }), false, "单次短句不触发");
  assert.equal(tracker.recordShortNonOwner({ ownerSim: 0.09, peakRms: 0.08, farVoiceRms: 0.04, now: t0 + 12_000 }), true, "45 秒内第 2 次近场非主人短句触发社交态");
  assert.equal(tracker.isActive(t0 + 60_000), true);
  assert.equal(tracker.isActive(t0 + 120_000), false);
});

test("🏷 Voice V2 点名消歧：区分「直接呼唤桌宠」vs「向朋友第三人称聊起桌宠名字」", () => {
  const pet = "星芽";

  assert.equal(classifyNameCall({ text: "星芽帮我查一下明天天气", petName: pet, rawNameMatched: true, othersAround: true }), "direct_call");
  assert.equal(classifyNameCall({ text: "喂星芽在吗", petName: pet, rawNameMatched: true, othersAround: true }), "direct_call");
  assert.equal(classifyNameCall({ text: "星芽，打开台灯", petName: pet, rawNameMatched: true, othersAround: false }), "direct_call");

  assert.equal(classifyNameCall({ text: "我给这个桌宠起名叫星芽", petName: pet, rawNameMatched: true, othersAround: true }), "mention_about_pet");
  assert.equal(classifyNameCall({ text: "星芽他有声纹识别不会听你的", petName: pet, rawNameMatched: true, othersAround: true }), "mention_about_pet");
  assert.equal(classifyNameCall({ text: "昨天我测试星芽的时候遇到了个小问题", petName: pet, rawNameMatched: true, othersAround: true }), "mention_about_pet");
  assert.equal(classifyNameCall({ text: "这就是我做的软件叫星芽", petName: pet, rawNameMatched: true, othersAround: false }), "mention_about_pet");

  assert.equal(
    evaluateAmbientGate({ mode: "quiet_office", isOwner: false, nameCall: "direct_call" }).action,
    "silent",
  );
  assert.equal(
    evaluateAmbientGate({ mode: "quiet_office", isOwner: true, nameCall: "none" }).action,
    "silent",
  );
  const officeOwnerCall = evaluateAmbientGate({ mode: "quiet_office", isOwner: true, nameCall: "direct_call" });
  assert.equal(officeOwnerCall.action, "pass_direct");
  assert.equal(officeOwnerCall.preferQuietReply, true);

  assert.equal(
    evaluateAmbientGate({ mode: "social", isOwner: true, nameCall: "mention_about_pet" }).action,
    "pass_judges",
  );
});

test("🧭 Voice V2 统一多挂起仲裁 + 急停安全分流 + 模糊工具互斥车道 + 正则防打架", () => {
  const now = 2_000_000;

  const arbRecent = arbitratePendingReply({
    text: "好",
    now,
    slots: [
      { kind: "game_teammate", askedAt: now - 18_000, ttlMs: 90_000 },
      { kind: "work_ask", askedAt: now - 2_000, ttlMs: 180_000 },
    ],
  });
  assert.equal(arbRecent.winner, "work_ask");
  assert.equal(arbRecent.polarity, "yes");

  const arbSpec = arbitratePendingReply({
    text: "直接打开",
    now,
    slots: [
      { kind: "system_tool", askedAt: now - 20_000, ttlMs: 90_000 },
      { kind: "work_ask", askedAt: now - 2_000, ttlMs: 180_000 },
    ],
  });
  assert.equal(arbSpec.winner, "system_tool");

  assert.equal(
    resolveUrgentStopTarget({ text: "停", desktopGuideActive: true, gameTeammateActive: true, workTaskRunning: true }),
    "desktop_guide",
  );
  assert.equal(
    resolveUrgentStopTarget({ text: "停下", desktopGuideActive: false, gameTeammateActive: true, workTaskRunning: true }),
    "game_teammate",
  );
  assert.equal(
    resolveUrgentStopTarget({ text: "算了", desktopGuideActive: false, gameTeammateActive: false, workTaskRunning: true }),
    "work_task",
  );
  assert.equal(
    resolveUrgentStopTarget({ text: "那就停吧", desktopGuideActive: false, gameTeammateActive: false, workTaskRunning: true }),
    "work_task",
  );
  assert.equal(
    resolveUrgentStopTarget({ text: "算了别弄了", desktopGuideActive: false, gameTeammateActive: false, workTaskRunning: true }),
    "work_task",
  );
  assert.equal(
    resolveUrgentStopTarget({ text: "行，先停一下吧", desktopGuideActive: false, gameTeammateActive: false, workTaskRunning: true }),
    "work_task",
  );

  assert.equal(chooseFuzzyToolLane("看下明早课表和天气，如果下雨就把早八提前15分钟"), "brain_tool");
  assert.equal(chooseFuzzyToolLane("来一份今日简报"), "brain_tool");
  assert.equal(chooseFuzzyToolLane("屋里有点暗帮我把灯调亮一点"), "smart_home");
  assert.equal(chooseFuzzyToolLane("今天心情真不错呀"), "none");

  assert.equal(parseVoiceControlIntent("帮我打开系统设置"), null);
  assert.equal(parseVoiceControlIntent("打开控制面板"), null);
  assert.equal(parseSystemToolIntent("帮我打开系统设置", null, now)?.kind, "open_now");
  assert.equal(parseVoiceControlIntent("打开控制台设置页")?.kind, "open_admin");

  assert.equal(parseVoiceControlIntent("点右上角那个齿轮图标"), null);
  assert.equal(parseVoiceControlIntent("看看左上角按钮写的啥"), null);
  assert.equal(parseVoiceControlIntent("你移到右上角去")?.kind, "move_anchor");

  assert.equal(parseVoiceControlIntent("进入办公安静模式")?.kind, "ambient_mode");
  assert.equal(parseVoiceControlIntent("恢复自动一直听")?.kind, "ambient_mode");

  const hint = buildQuietOfficeSkipHint("课表显示正在上课", "Partita");
  assert.equal(hint, "静默模式（课表显示正在上课），叫「Partita」或按住说话");
  const manualHint = buildQuietOfficeSkipHint("用户手动开启办公安静模式", "小帕");
  assert.equal(manualHint, "静默模式（办公安静模式），叫「小帕」或按住说话");
});
