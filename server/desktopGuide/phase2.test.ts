import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyGuiActionRisk } from "./actionPolicy";
import { DesktopGuideService } from "./guideService";
import { computeTileDiffScore, verifyGuiActionReadback } from "./readbackVerify";
import type {
  ExecuteActionResult,
  GuideAnnotation,
  PlannedGuiAction,
  UiaSnapshot,
  WindowCaptureResult,
} from "./types";
import type { UiaBridgeEvents, UiaBridgeLike } from "./uiaBridge";
import { locateTargetWithVlm, mapNormalizedCoordsToScreen, shouldTriggerVisualFallback } from "./visualFallback";
import { parseDesktopGuideLiveVoice } from "./voiceRedirect";

function mkSnap(partial: Partial<UiaSnapshot> = {}): UiaSnapshot {
  return {
    at: Date.now(),
    hwnd: 1001,
    pid: 4200,
    app: "demo.exe",
    title: "测试窗口",
    windowRect: { x: 100, y: 80, w: 1200, h: 800 },
    monitorRect: { x: 0, y: 0, w: 1920, h: 1080 },
    screen: { w: 1920, h: 1080 },
    inputIdleMs: 3000,
    sensitiveReason: "",
    focused: null,
    controls: [],
    elapsedMs: 25,
    ...partial,
  };
}

test("🛡 actionPolicy：3 档权限分级 + 敏感窗/密码框强制降级 + 守卫 2 兜底", () => {
  const click = { kind: "click" as const, x: 300, y: 200 };

  assert.equal(
    classifyGuiActionRisk({ sensitiveReason: "valorant", label: "开始游戏", action: click }).tier,
    "downgrade_teach",
  );
  assert.equal(
    classifyGuiActionRisk({ isPassword: true, label: "输入框", action: { kind: "type", text: "abc" } }).tier,
    "downgrade_teach",
  );
  assert.equal(
    classifyGuiActionRisk({ label: "输入验证码", action: click }).tier,
    "downgrade_teach",
  );

  for (const label of ["发送消息", "删除文件", "立即支付", "卸载程序", "以管理员身份运行"]) {
    assert.equal(
      classifyGuiActionRisk({ label, controlRole: "button", action: click }).tier,
      "floor",
      `${label} 必须是硬地板 floor`,
    );
  }
  assert.equal(
    classifyGuiActionRisk({
      app: "chat.exe",
      title: "聊天窗口",
      label: "输入框",
      action: { kind: "type", text: "你好", pressEnter: true },
    }).tier,
    "floor",
    "聊天窗回车发送必须是 floor",
  );

  assert.equal(
    classifyGuiActionRisk({ label: "搜索框", controlRole: "tab", action: click, hasReadbackGuard: false }).tier,
    "ask",
  );

  assert.equal(classifyGuiActionRisk({ label: "保存配置", controlRole: "button", action: click }).tier, "ask");
  assert.equal(classifyGuiActionRisk({ label: "搜索内容", action: { kind: "type", text: "测试" } }).tier, "ask");
  assert.equal(classifyGuiActionRisk({ label: "自定义图标", controlRole: "vlm_target", action: click }).tier, "ask");

  assert.equal(classifyGuiActionRisk({ label: "任务栏·搜索", controlRole: "taskbar_button", action: click }).tier, "auto");
  assert.equal(classifyGuiActionRisk({ label: "常规设置标签", controlRole: "tab", action: click }).tier, "auto");
  assert.equal(classifyGuiActionRisk({ label: "向下滚动", action: { kind: "scroll", delta: -240 } }).tier, "auto");
});

test("🔍 readbackVerify：窗口切换 / UIA 变化 / 像素差分均可通过读回，无变化则如实判 no_effect", () => {
  const before = mkSnap({
    hwnd: 1001,
    title: "设置 - 主页",
    controls: [
      { id: "c1", role: "checkbox", name: "深色模式", automationId: "dark", rect: { x: 200, y: 200, w: 100, h: 30 }, isPassword: false, valueLen: 0, value: "", checked: false, selected: null },
    ],
  });
  const ann: GuideAnnotation = {
    id: "a1", stepIndex: 1, label: "深色模式", hint: "切换开关",
    targetControlId: "c1", targetControlName: "深色模式",
    rect: { x: 200, y: 200, w: 100, h: 30 }, style: "box", createdAt: Date.now(),
  };

  const rWin = verifyGuiActionReadback({
    beforeSnap: before,
    afterSnap: mkSnap({ hwnd: 2002, app: "other.exe", title: "新窗口" }),
    annotated: ann,
  });
  assert.equal(rWin.verified, true);
  assert.equal(rWin.kind, "window_changed");

  const afterToggle = mkSnap({
    hwnd: 1001,
    title: "设置 - 主页",
    controls: [{ ...before.controls[0], checked: true }],
  });
  const rUia = verifyGuiActionReadback({ beforeSnap: before, afterSnap: afterToggle, annotated: ann });
  assert.equal(rUia.verified, true);
  assert.equal(rUia.kind, "uia_state_changed");

  const tilesA = new Array(64).fill(40);
  const tilesB = tilesA.map((v, i) => (i < 10 ? 180 : v));
  const metrics = computeTileDiffScore(tilesA, tilesB);
  assert.ok(metrics && metrics.changedTiles === 10);
  const rVis = verifyGuiActionReadback({
    beforeSnap: before,
    afterSnap: before,
    beforeTiles: tilesA,
    afterTiles: tilesB,
    annotated: ann,
  });
  assert.equal(rVis.verified, true);
  assert.equal(rVis.kind, "visual_diff_changed");

  const rNone = verifyGuiActionReadback({
    beforeSnap: before,
    afterSnap: before,
    beforeTiles: tilesA,
    afterTiles: tilesA,
    annotated: ann,
  });
  assert.equal(rNone.verified, false);
  assert.equal(rNone.kind, "no_effect");
});

test("👁 visualFallback：UIA 稀疏触发、敏感窗阻断、多屏归一化坐标精确回映", async () => {
  const sparseSnap = mkSnap({
    controls: [
      { id: "tb1", role: "taskbar_button", name: "任务栏·开始", automationId: "start", rect: { x: 20, y: 1040, w: 40, h: 40 }, isPassword: false, valueLen: 0, value: "", checked: null, selected: null },
    ],
  });
  assert.equal(shouldTriggerVisualFallback({ snap: sparseSnap, uiaPicked: false }).trigger, true);
  assert.equal(shouldTriggerVisualFallback({ snap: mkSnap({ sensitiveReason: "alipay" }), uiaPicked: false }).trigger, false);
  assert.equal(
    shouldTriggerVisualFallback({
      snap: mkSnap({ focused: { role: "input", name: "密码", automationId: "", rect: { x: 0, y: 0, w: 100, h: 30 }, isPassword: true, valueLen: 0, value: "", checked: null, selected: null } }),
      uiaPicked: false,
    }).trigger,
    false,
  );

  const mapped = mapNormalizedCoordsToScreen(
    { x: 1920, y: 100, w: 1000, h: 600 },
    { box: [500, 250, 620, 350] },
  );
  assert.deepEqual(mapped, { x: 2420, y: 250, w: 120, h: 60 });

  const vlmOut = await locateTargetWithVlm({
    goal: "点击导出按钮",
    snap: sparseSnap,
    capture: { ok: true, origRect: { x: 100, y: 80, w: 1000, h: 600 }, jpegBase64: "AAAA" },
    briefing: null,
    vlmCall: async () => ({
      tag: "mock-vlm",
      raw: JSON.stringify({ done: false, found: true, box: [800, 100, 920, 160], action: "click", label: "导出 PDF", hint: "点击右上角导出按钮" }),
    }),
  });
  assert.ok(vlmOut && !vlmOut.done && vlmOut.annotation);
  assert.equal(vlmOut.annotation.source, "vlm_l2");
  assert.deepEqual(vlmOut.annotation.rect, { x: 900, y: 140, w: 120, h: 36 });
});

test("🎯 DesktopGuideService 端到端：L2 视觉定位 + 高危确认环不自动点 + 确认后执行并读回 + 敏感窗自动降级", async () => {
  const executed: PlannedGuiAction[] = [];
  let snapSeq = 0;
  let captureSeq = 0;

  const snapBefore = mkSnap({
    hwnd: 3001,
    app: "custom_canvas.exe",
    title: "自绘编辑器",
    controls: [],
  });
  const snapAfter = mkSnap({
    hwnd: 3001,
    app: "custom_canvas.exe",
    title: "自绘编辑器 - 已发送",
    controls: [],
  });

  const mockBridge: UiaBridgeLike = {
    ensureStarted: async () => true,
    snapshot: async () => {
      snapSeq++;
      return executed.length > 0 ? snapAfter : snapBefore;
    },
    captureWindow: async (opts) => {
      captureSeq++;
      const tiles = executed.length > 0 ? new Array(64).fill(210) : new Array(64).fill(30);
      return {
        ok: true,
        origRect: snapBefore.windowRect,
        tiles,
        ...(opts?.hashOnly ? {} : { jpegBase64: "MOCKJPEG" }),
      } as WindowCaptureResult;
    },
    executeAction: async (action) => {
      executed.push(action);
      return { ok: true, kind: action.kind, x: action.x ?? null, y: action.y ?? null } as ExecuteActionResult;
    },
    setWatch: async () => {},
    stop: () => {},
    isRunning: () => true,
    setHandlers: (_h: UiaBridgeEvents) => {},
  };

  let vlmCalls = 0;
  const svc = new DesktopGuideService(mockBridge, {
    preClickMs: 0,
    postClickMs: 0,
    vlmCall: async () => {
      vlmCalls++;
      if (executed.length > 0) {
        return { tag: "mock-vlm", raw: JSON.stringify({ done: true, summary: "消息已发送" }) };
      }
      return {
        tag: "mock-vlm",
        raw: JSON.stringify({
          done: false,
          found: true,
          box: [700, 800, 820, 860],
          action: "click",
          label: "发送消息",
          hint: "点击右下角发送按钮",
        }),
      };
    },
  });

  const rStart = await svc.startGuide({ goal: "点击发送消息", mode: "assist" });
  assert.equal(rStart.ok, true);
  assert.equal(vlmCalls, 1);
  assert.equal(executed.length, 0, "高危 floor 动作绝不能未经确认自动点击");
  assert.equal(svc.hasPendingConfirm(), true);
  assert.equal(rStart.overlay.pendingConfirm?.tier, "floor");
  assert.equal(rStart.overlay.annotation?.source, "vlm_l2");

  const rConfirm = await svc.confirmPendingAction(true);
  assert.equal(rConfirm.ok, true);
  assert.equal(executed.length, 1);
  assert.equal(svc.hasPendingConfirm(), false);
  assert.equal(rConfirm.overlay.state, "ended");
  assert.ok(snapSeq >= 2 && captureSeq >= 2);

  const sensExecuted: PlannedGuiAction[] = [];
  const sensSvc = new DesktopGuideService(
    {
      ...mockBridge,
      snapshot: async () => mkSnap({ sensitiveReason: "valorant", app: "VALORANT.exe", title: "VALORANT" }),
      executeAction: async (a) => { sensExecuted.push(a); return { ok: true }; },
    },
    { preClickMs: 0, postClickMs: 0 },
  );
  const rSens = await sensSvc.startGuide({ goal: "点设置", mode: "assist" });
  assert.equal(rSens.overlay.mode, "teach", "敏感窗必须强制降级为只指不点");
  assert.equal(sensExecuted.length, 0);
  sensSvc.stopGuide("explicit_ui");
});

test("🎙 中途语音插话改道与秒停解析：准确区分紧急叫停、确认环、视觉改道与普通闲聊", () => {
  assert.equal(parseDesktopGuideLiveVoice("停", { active: false, hasPendingConfirm: false }), null);

  assert.equal(parseDesktopGuideLiveVoice("停", { active: true, hasPendingConfirm: false })?.kind, "emergency_stop");
  assert.equal(parseDesktopGuideLiveVoice("别动！", { active: true, hasPendingConfirm: false })?.kind, "emergency_stop");

  assert.deepEqual(
    parseDesktopGuideLiveVoice("点吧", { active: true, hasPendingConfirm: true }),
    { kind: "confirm", approve: true, label: "确认执行当前桌面操作" },
  );
  assert.deepEqual(
    parseDesktopGuideLiveVoice("别点", { active: true, hasPendingConfirm: true }),
    { kind: "confirm", approve: false, label: "取消本次桌面点击" },
  );

  const rColor = parseDesktopGuideLiveVoice("别点那个，点旁边蓝色的", { active: true, hasPendingConfirm: true });
  assert.ok(rColor && rColor.kind === "redirect");
  assert.equal(rColor.preferVisual, true);

  const rCorner = parseDesktopGuideLiveVoice("点右上角那个齿轮", { active: true, hasPendingConfirm: false });
  assert.ok(rCorner && rCorner.kind === "redirect");
  assert.equal(rCorner.preferVisual, true);

  assert.equal(parseDesktopGuideLiveVoice("今天中午吃什么呀", { active: true, hasPendingConfirm: false }), null);
});

test("🎙 端到端热重规划与前摇秒断：喊「点旁边蓝色的」取消旧确认环并切视觉重定位；前摇期喊停 0 误点", async () => {
  const executed: PlannedGuiAction[] = [];
  const snap = mkSnap({
    hwnd: 4001,
    app: "editor.exe",
    title: "设计画板",
    controls: [],
  });
  let vlmRound = 0;
  let lastVlmUser = "";

  const mockBridge: UiaBridgeLike = {
    ensureStarted: async () => true,
    snapshot: async () => snap,
    captureWindow: async (opts) => ({
      ok: true,
      origRect: snap.windowRect,
      tiles: new Array(64).fill(50),
      ...(opts?.hashOnly ? {} : { jpegBase64: "MOCKJPEG" }),
    }),
    executeAction: async (action) => {
      executed.push(action);
      return { ok: true, kind: action.kind, x: action.x ?? null, y: action.y ?? null };
    },
    setWatch: async () => {},
    stop: () => {},
    isRunning: () => true,
    setHandlers: () => {},
  };

  const svc = new DesktopGuideService(mockBridge, {
    preClickMs: 0,
    postClickMs: 0,
    vlmCall: async ({ user }) => {
      vlmRound++;
      lastVlmUser = user;
      if (vlmRound === 1) {
        return {
          tag: "mock-vlm",
          raw: JSON.stringify({ done: false, found: true, box: [200, 200, 300, 260], action: "click", label: "红色删除按钮", hint: "删除项目" }),
        };
      }
      return {
        tag: "mock-vlm",
        raw: JSON.stringify({ done: false, found: true, box: [320, 200, 420, 260], action: "click", label: "蓝色导出按钮", hint: "导出当前画板" }),
      };
    },
  });

  await svc.startGuide({ goal: "导出画板", mode: "assist" });
  assert.equal(svc.hasPendingConfirm(), true);
  assert.equal(svc.getOverlayState().annotation?.label, "红色删除按钮");

  const rRedir = await svc.redirectGuide("别点那个，点旁边蓝色的", true);
  assert.equal(rRedir.ok, true);
  assert.equal(executed.length, 0, "旧的红色删除按钮绝不能被点到");
  assert.match(lastVlmUser, /红色删除按钮.*是错的/, "重规划提示词必须明确要求避开原错误按钮");
  assert.equal(rRedir.overlay.annotation?.label, "蓝色导出按钮");
  assert.equal(rRedir.overlay.pendingConfirm?.label, "蓝色导出按钮");

  const slowSvc = new DesktopGuideService(
    {
      ...mockBridge,
      snapshot: async () => mkSnap({
        hwnd: 4002,
        controls: [
          { id: "c1", role: "tab", name: "搜索标签", automationId: "tab1", rect: { x: 150, y: 120, w: 80, h: 30 }, isPassword: false, valueLen: 0, value: "", checked: null, selected: null },
        ],
      }),
    },
    { preClickMs: 120, postClickMs: 0 },
  );
  const p = slowSvc.startGuide({ goal: "点搜索标签", mode: "assist" });
  setTimeout(() => { slowSvc.stopGuide("explicit_phone"); }, 25);
  await p;
  assert.equal(executed.length, 0, "前摇期间远程叫停必须 0 点击中断");
  assert.equal(slowSvc.getOverlayState().state, "ended");
});
