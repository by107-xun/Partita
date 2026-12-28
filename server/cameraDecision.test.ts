import assert from "node:assert/strict";
import { test } from "node:test";
import {
  _resetCameraDecisionsForTest,
  CAMERA_COOLDOWN_MS,
  CAMERA_REUSE_MS,
  decideCameraCapture,
  detectAmbientCameraCue,
  lastCameraDecisionAt,
  listCameraDecisions,
  recordCameraDecision,
} from "./cameraDecision";

const T = Date.UTC(2026, 10, 23, 8, 0, 0);

test("👓 自主镜头判断：实物线索走镜头、屏幕/报错线索不误触、手机指代优先走镜头", () => {
  const pcObj = decideCameraCapture({
    userText: "你看看我手里拿的这瓶药怎么吃",
    channel: "pc",
    mode: "auto",
    privacyOn: false,
    now: T,
  });
  assert.equal(pcObj.action, "snap_now");
  assert.equal(pcObj.target, "pc");
  assert.equal(pcObj.overrideScreenLook, true);

  const pcScreen = decideCameraCapture({
    userText: "帮我看看屏幕上这个报错什么意思",
    channel: "pc",
    mode: "auto",
    privacyOn: false,
    now: T,
  });
  assert.equal(pcScreen.action, "none");
  assert.equal(pcScreen.overrideScreenLook, false);

  const phoneAsk = decideCameraCapture({
    userText: "帮我看看这是什么东西",
    channel: "phone",
    mode: "ask",
    privacyOn: false,
    now: T,
  });
  assert.equal(phoneAsk.action, "ask_confirm");
  assert.equal(phoneAsk.target, "phone");

  const phoneAuto = decideCameraCapture({
    userText: "帮我看看这是什么东西",
    channel: "phone",
    mode: "auto",
    privacyOn: false,
    now: T,
  });
  assert.equal(phoneAuto.action, "snap_now");
  assert.equal(phoneAuto.target, "phone");

  assert.equal(decideCameraCapture({ userText: "今天天气真不错", channel: "phone", mode: "auto", privacyOn: false, now: T }).action, "none");
  assert.equal(decideCameraCapture({ userText: "别拍，我就是随便说说手里拿了个杯子", channel: "pc", mode: "auto", privacyOn: false, now: T }).action, "none");
});

test("🛡 自主镜头判断五道守卫：隐私硬拦、关闭模式跳过、旁人降级、20 秒新鲜复用、30 秒冷却与账本记录", () => {
  _resetCameraDecisionsForTest();

  const priv = decideCameraCapture({
    userText: "帮我看看桌子上这张纸写啥",
    channel: "pc",
    mode: "auto",
    privacyOn: true,
    now: T,
  });
  assert.equal(priv.action, "blocked_privacy");

  const off = decideCameraCapture({
    userText: "帮我看看桌子上这张纸写啥",
    channel: "pc",
    mode: "off",
    privacyOn: false,
    now: T,
  });
  assert.equal(off.action, "skip_mode_off");

  const crowd = decideCameraCapture({
    userText: "帮我看看手里这个说明书",
    channel: "pc",
    mode: "auto",
    privacyOn: false,
    othersPresent: true,
    now: T,
  });
  assert.equal(crowd.action, "ask_confirm");
  assert.match(crowd.reason, /旁人在场/);

  const reuse = decideCameraCapture({
    userText: "手里这瓶药怎么吃",
    channel: "pc",
    mode: "auto",
    privacyOn: false,
    lastCameraAt: T - (CAMERA_REUSE_MS - 2000),
    now: T,
  });
  assert.equal(reuse.action, "reuse_recent");

  const resnap = decideCameraCapture({
    userText: "我换了个角度，再拍一眼这瓶药的成分表",
    channel: "pc",
    mode: "auto",
    privacyOn: false,
    lastCameraAt: T - 5000,
    now: T,
  });
  assert.equal(resnap.action, "snap_now");

  const cool = decideCameraCapture({
    userText: "字太小了看不清",
    channel: "phone",
    mode: "ask",
    privacyOn: false,
    lastDecisionAt: T - (CAMERA_COOLDOWN_MS - 5000),
    now: T,
  });
  assert.equal(cool.action, "cooldown");

  const entry = recordCameraDecision({ userText: "帮我看看手里这个说明书", channel: "pc" }, crowd, T);
  assert.ok(entry);
  assert.equal(lastCameraDecisionAt(), T);
  assert.equal(listCameraDecisions(5).length, 1);
  assert.equal(listCameraDecisions(5)[0].action, "ask_confirm");
  _resetCameraDecisionsForTest();
});

test("⚡ 主人明确下达看一眼指令：强制必看（绕过 off/ask、多人降级、20 秒复用、冷却），仅隐私模式硬拦", () => {
  const forced = decideCameraCapture({
    userText: "帮我拍张照看一眼黑板这道题",
    channel: "phone",
    mode: "off",
    privacyOn: false,
    othersPresent: true,
    lastCameraAt: T - 3000,
    lastDecisionAt: T - 3000,
    now: T,
  });
  assert.equal(forced.action, "snap_now");
  assert.equal(forced.mandatory, true);

  const tactile = decideCameraCapture({
    userText: "",
    channel: "phone",
    mode: "off",
    privacyOn: false,
    othersPresent: true,
    forceCommand: true,
    now: T,
  });
  assert.equal(tactile.action, "snap_now");
  assert.equal(tactile.mandatory, true);

  const blocked = decideCameraCapture({
    userText: "用摄像头拍一下",
    channel: "pc",
    mode: "auto",
    privacyOn: true,
    now: T,
  });
  assert.equal(blocked.action, "blocked_privacy");
  assert.equal(blocked.mandatory, true);
});

test("👂 环境旁听视觉线索识别：课堂 PPT/题目、外出花草、社交穿搭神态，不误触普通闲聊", () => {
  const cls = detectAmbientCameraCue("同学们大家看PPT上这道题怎么解", "上课");
  assert.equal(cls.matched, true);
  assert.equal(cls.scene, "classroom");

  const plant = detectAmbientCameraCue("哇旁边这朵花叫什么名字认识吗");
  assert.equal(plant.matched, true);
  assert.equal(plant.scene, "outing");

  const social1 = detectAmbientCameraCue("你看她这身衣服穿搭怎么样搭不搭");
  assert.equal(social1.matched, true);
  assert.equal(social1.scene, "social");

  const social2 = detectAmbientCameraCue("对方现在表情看起来有点严肃");
  assert.equal(social2.matched, true);
  assert.equal(social2.scene, "social");

  assert.equal(detectAmbientCameraCue("待会儿中午去吃啥").matched, false);
  assert.equal(detectAmbientCameraCue("别拍，我就随便看看PPT").matched, false);
  assert.equal(detectAmbientCameraCue("嗯嗯").matched, false);
});
