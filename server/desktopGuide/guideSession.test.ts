import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DesktopGuideSession,
  DORMANT_TTL_MS,
  OFF_WINDOW_DORMANT_MS,
  PAUSE_COMPRESS_MS,
  RING_MAX_EVENTS,
  TARGET_CLOSED_GRACE_MS,
} from "./guideSession";
import { sanitizeControlValue } from "./snapshotDiff";
import type { UiaControl, UiaSnapshot } from "./types";

function ctrl(over: Partial<UiaControl> & { id: string; role: string; name: string }): UiaControl {
  return {
    automationId: "",
    rect: { x: 100, y: 100, w: 120, h: 36 },
    isPassword: false,
    valueLen: 0,
    value: "",
    checked: null,
    selected: null,
    ...over,
  };
}

function snap(over: Partial<UiaSnapshot> = {}): UiaSnapshot {
  return {
    at: 1000,
    hwnd: 101,
    pid: 2020,
    app: "settings.exe",
    title: "系统设置 - 显示",
    windowRect: { x: 0, y: 0, w: 1200, h: 800 },
    monitorRect: { x: 0, y: 0, w: 1920, h: 1080 },
    screen: { w: 1920, h: 1080 },
    sensitiveReason: "",
    focused: null,
    controls: [
      ctrl({ id: "c1", role: "button", name: "导出设置", automationId: "btn_export" }),
      ctrl({ id: "c2", role: "checkbox", name: "硬件加速", automationId: "chk_gpu", checked: false }),
      ctrl({ id: "c3", role: "input", name: "输出名称", automationId: "txt_name", value: "", valueLen: 0 }),
    ],
    elapsedMs: 30,
    ...over,
  };
}

test("🎯 人机接管与恢复：桌宠标注后用户动鼠标打断 → 期间完成标注步并勾选选项 → 恢复后桌宠完整知晓并推进下一步", () => {
  const s = new DesktopGuideSession();
  const s0 = snap({ at: 10_000 });
  s.start({ goal: "开启硬件加速并导出", mode: "teach", initialSnapshot: s0, now: 10_000 });
  s.setAnnotation({
    label: "勾选硬件加速",
    hint: "点一下这个复选框",
    role: "checkbox",
    targetControlId: "c2",
    targetControlName: "硬件加速",
    targetAutomationId: "chk_gpu",
    rect: { x: 100, y: 100, w: 120, h: 36 },
    style: "ring",
  }, 10_500);

  const paused = s.onUserTakeover("mouse_move", s0, 12_000);
  assert.ok(paused);
  assert.equal(paused.state, "paused_by_user");
  assert.equal(paused.canResume, true);
  assert.equal(paused.memoryTier, "tier0_ring");

  const s1 = snap({
    at: 20_000,
    controls: [
      ctrl({ id: "c1", role: "button", name: "导出设置", automationId: "btn_export" }),
      ctrl({ id: "c2", role: "checkbox", name: "硬件加速", automationId: "chk_gpu", checked: true }),
      ctrl({ id: "c3", role: "input", name: "输出名称", automationId: "txt_name", value: "demo_report", valueLen: 11 }),
    ],
  });
  const obs = s.observeDuringPause(s1, 20_000, true);
  assert.equal(obs.lifecycle.action, "keep_paused");
  assert.ok(obs.eventsAdded.some((e) => e.kind === "control_toggled" && e.summary.includes("硬件加速")));
  assert.ok(obs.eventsAdded.some((e) => e.kind === "target_completed"));

  const resumed = s.requestResume(s1, 25_000);
  assert.equal(resumed.ok, true);
  assert.ok(resumed.briefing);
  assert.equal(resumed.briefing.annotatedStepDone, true, "桌宠必须识别到用户已经自己完成了刚才标注的步骤");
  assert.equal(resumed.briefing.wasDormant, false);
  assert.equal(resumed.briefing.interruptedSec, 13);
  assert.match(resumed.briefing.promptSummary, /硬件加速/);
  assert.equal(resumed.overlay.state, "guiding");
  assert.equal(resumed.overlay.stepIndex, 2, "上一步已由用户完成，步号自动递增到第 2 步");
  assert.equal(s.getRawEventCount(), 0);
  assert.equal(s.getMemoryTier(), "none");
});

test("🔒 隐私脱敏：密码框 / 手机号 / API Key 绝不进入事件与摘要；无关窗口绝不采内部控件", () => {
  assert.equal(sanitizeControlValue("登录密码", "secret123", false).masked, true);
  assert.equal(sanitizeControlValue("输入框", "anything", true).masked, true);
  assert.equal(sanitizeControlValue("手机号", "13800138000", false).masked, true);
  assert.equal(sanitizeControlValue("令牌", "sk-1234567890abcdefghij", false).masked, true);
  assert.equal(sanitizeControlValue("文件名", "report_v2", false).masked, false);

  const s = new DesktopGuideSession();
  const s0 = snap({ at: 1000 });
  s.start({ goal: "登录并导出", initialSnapshot: s0, now: 1000 });
  s.onUserTakeover("mouse_click", s0, 2000);

  const otherApp = snap({
    at: 4000,
    hwnd: 999,
    pid: 8888,
    app: "WeChat.exe",
    title: "私聊窗口",
    controls: [ctrl({ id: "w1", role: "input", name: "聊天输入", value: "秘密聊天内容", valueLen: 6 })],
  });
  const obs1 = s.observeDuringPause(otherApp, 4000, true);
  assert.equal(obs1.eventsAdded.length, 1);
  assert.equal(obs1.eventsAdded[0].kind, "off_window");
  assert.doesNotMatch(obs1.eventsAdded[0].summary, /私聊|秘密聊天/);

  const pwdSnap = snap({
    at: 8000,
    focused: {
      role: "input",
      name: "输入密码",
      automationId: "pwd",
      rect: { x: 10, y: 10, w: 100, h: 30 },
      isPassword: true,
      valueLen: 0,
      value: "",
      checked: null,
      selected: null,
    },
  });
  const obs2 = s.observeDuringPause(pwdSnap, 8000, true);
  assert.ok(obs2.eventsAdded.some((e) => e.kind === "password_masked"));
});

test("🗜️ 长时挂起压缩与恢复：暂停 ≥ 3 分钟自动从 Tier 0 压成 Tier 1 单条紧凑摘要并进入 DORMANT；12 分钟后仍可无缝恢复", () => {
  const s = new DesktopGuideSession();
  const t0 = 100_000;
  const s0 = snap({ at: t0 });
  s.start({ goal: "修改配置", initialSnapshot: s0, now: t0 });
  s.onUserTakeover("mouse_move", s0, t0 + 1000);

  for (let i = 0; i < RING_MAX_EVENTS + 15; i++) {
    const toggled = snap({
      at: t0 + 2000 + i * 1000,
      controls: [
        ctrl({ id: "c1", role: "button", name: "导出设置", automationId: "btn_export" }),
        ctrl({ id: "c2", role: "checkbox", name: "硬件加速", automationId: "chk_gpu", checked: i % 2 === 0 }),
        ctrl({ id: "c3", role: "input", name: "输出名称", automationId: "txt_name", value: `v${i}`, valueLen: 2 }),
      ],
    });
    s.observeDuringPause(toggled, t0 + 2000 + i * 1000, true);
  }
  assert.ok(s.getRawEventCount() <= RING_MAX_EVENTS, "Tier 0 事件环绝不超过上限");

  const dec = s.tickLifecycle(t0 + 1000 + PAUSE_COMPRESS_MS, true);
  assert.equal(dec.action, "demote_dormant");
  assert.equal(s.getState(), "dormant");
  assert.equal(s.getMemoryTier(), "tier1_compressed");
  assert.equal(s.getRawEventCount(), 0, "压缩后原始事件数组必须已释放");
  const comp = s.getCompressedSummary();
  assert.ok(comp);
  assert.ok(comp.oneLine.length <= 240, "压缩摘要必须 ≤ 240 字");

  const laterSnap = snap({
    at: t0 + 12 * 60_000,
    title: "系统设置 - 高级",
  });
  const resumed = s.requestResume(laterSnap, t0 + 12 * 60_000);
  assert.equal(resumed.ok, true);
  assert.ok(resumed.briefing);
  assert.equal(resumed.briefing.wasDormant, true);
  assert.equal(resumed.briefing.windowChanged, true);
  assert.equal(s.getState(), "guiding");
  assert.equal(s.getCompressedSummary(), null, "恢复消费后压缩摘要同样清空");
});

test("🗑 打断不接管彻底删除 + 隐式退出判定：无关窗口 ≥2min 休眠、休眠 ≥30min 隐式退出、目标关闭 >15s 退出、双击 Esc 立即清空", () => {
  const s1 = new DesktopGuideSession();
  const base = 500_000;
  s1.start({ goal: "测试隐式退出", initialSnapshot: snap({ at: base }), now: base });
  s1.onUserTakeover("mouse_move", snap({ at: base }), base + 1000);
  const offSnap = snap({ at: base + 2000, hwnd: 777, pid: 777, app: "browser.exe", title: "其他网页" });
  s1.observeDuringPause(offSnap, base + 2000, true);
  assert.equal(s1.getState(), "paused_by_user");
  const dOff = s1.tickLifecycle(base + 2000 + OFF_WINDOW_DORMANT_MS, true);
  assert.equal(dOff.action, "demote_dormant");
  assert.equal(s1.getState(), "dormant");

  const dExpire = s1.tickLifecycle(base + 1000 + DORMANT_TTL_MS, true);
  assert.equal(dExpire.action, "implicit_exit");
  assert.equal(s1.getState(), "ended");
  assert.equal(s1.getLastExitReason(), "dormant_ttl_expired");
  assert.equal(s1.getMemoryTier(), "purged");
  assert.equal(s1.getRawEventCount(), 0);
  assert.equal(s1.getCompressedSummary(), null);

  const s2 = new DesktopGuideSession();
  s2.start({ goal: "导出报表", initialSnapshot: snap({ at: base }), now: base });
  s2.onUserTakeover("mouse_click", snap({ at: base }), base + 1000);
  s2.tickLifecycle(base + 2000, false);
  assert.equal(s2.getState(), "paused_by_user");
  const dClosed = s2.tickLifecycle(base + 2000 + TARGET_CLOSED_GRACE_MS, false);
  assert.equal(dClosed.action, "implicit_exit");
  assert.equal(s2.getLastExitReason(), "target_closed");
  assert.equal(s2.getMemoryTier(), "purged");

  const s3 = new DesktopGuideSession();
  s3.start({ goal: "配置插件", initialSnapshot: snap({ at: base }), now: base });
  s3.onUserTakeover("keyboard", snap({ at: base }), base + 1000);
  const ended = s3.end("double_esc", base + 5000);
  assert.equal(ended.state, "ended");
  assert.equal(ended.canResume, false);
  assert.equal(ended.memoryTier, "purged");
  assert.equal(s3.requestResume(snap(), base + 6000).ok, false);
});

test("🛡 敏感窗口保护：游戏/支付类窗口即使请求 assist 模式也强制降级为 teach 只指不点", () => {
  const s = new DesktopGuideSession();
  const paySnap = snap({ app: "alipay.exe", title: "快捷支付确认", sensitiveReason: "alipay" });
  const ov = s.start({ goal: "查看账单", mode: "assist", initialSnapshot: paySnap, now: 1000 });
  assert.equal(ov.mode, "teach", "敏感窗口必须强制降级为只指不点");
  assert.equal(ov.sensitiveReason, "alipay");
});

test("✨ 无感自动续标：物理操作停稳 ≥1.8s（含切到 Windows 搜索/设置窗）自动触发 auto_resume；密码框与手动暂停绝不乱续", () => {
  const s = new DesktopGuideSession();
  const t0 = 20_000;
  s.start({ goal: "帮我找控制面板", mode: "teach", initialSnapshot: snap({ at: t0, app: "video.exe", title: "视频" }), now: t0 });
  s.onUserTakeover("mouse_click", snap({ at: t0, app: "video.exe", title: "视频" }), t0 + 500);

  const active = s.observeDuringPause(snap({ at: t0 + 2500, app: "SearchHost.exe", title: "搜索", inputIdleMs: 400 }), t0 + 2500, true);
  assert.equal(active.lifecycle.action, "keep_paused");

  const settled = s.observeDuringPause(snap({ at: t0 + 4500, app: "SearchHost.exe", title: "搜索", inputIdleMs: 2000 }), t0 + 4500, true);
  assert.equal(settled.lifecycle.action, "auto_resume");

  const sPwd = new DesktopGuideSession();
  sPwd.start({ goal: "登录", initialSnapshot: snap({ at: t0 }), now: t0 });
  sPwd.onUserTakeover("keyboard", snap({ at: t0 }), t0 + 500);
  const pwdObs = sPwd.observeDuringPause(snap({
    at: t0 + 5000,
    inputIdleMs: 3000,
    focused: {
      role: "input", name: "密码", automationId: "pwd", rect: { x: 0, y: 0, w: 100, h: 30 },
      isPassword: true, valueLen: 0, value: "", checked: null, selected: null,
    },
  }), t0 + 5000, true);
  assert.equal(pwdObs.lifecycle.action, "keep_paused", "密码框内绝不打扰");

  const sMan = new DesktopGuideSession();
  sMan.start({ goal: "改设置", initialSnapshot: snap({ at: t0 }), now: t0 });
  sMan.onUserTakeover("voice_pause", snap({ at: t0 }), t0 + 500);
  const manObs = sMan.observeDuringPause(snap({ at: t0 + 5000, inputIdleMs: 3000 }), t0 + 5000, true);
  assert.equal(manObs.lifecycle.action, "keep_paused");
});
