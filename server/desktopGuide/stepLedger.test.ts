import assert from "node:assert/strict";
import { test } from "node:test";
import { DesktopGuideService } from "./guideService";
import {
  detectActionLoop,
  formatStepLedgerForPrompt,
  parseRichPlannedAction,
  rectIoU,
  type ExecutedStepRecord,
} from "./stepLedger";
import type {
  ExecuteActionResult,
  PlannedGuiAction,
  UiaSnapshot,
  WindowCaptureResult,
} from "./types";
import type { UiaBridgeEvents, UiaBridgeLike } from "./uiaBridge";
import { locateTargetWithVlm } from "./visualFallback";

function mkSnap(partial: Partial<UiaSnapshot> = {}): UiaSnapshot {
  return {
    at: Date.now(),
    hwnd: 5001,
    pid: 9100,
    app: "demo_app.exe",
    title: "测试工作台",
    windowRect: { x: 100, y: 80, w: 1200, h: 800 },
    monitorRect: { x: 0, y: 0, w: 1920, h: 1080 },
    screen: { w: 1920, h: 1080 },
    inputIdleMs: 3000,
    sensitiveReason: "",
    focused: null,
    controls: [],
    elapsedMs: 18,
    ...partial,
  };
}

function mkRecord(partial: Partial<ExecutedStepRecord> = {}): ExecutedStepRecord {
  return {
    stepIndex: 1,
    actionKind: "click",
    label: "常规设置",
    targetControlId: "c1",
    rect: { x: 200, y: 150, w: 100, h: 36 },
    hwnd: 5001,
    windowTitle: "测试工作台",
    source: "uia",
    verified: false,
    readbackKind: "no_effect",
    readbackSummary: "界面未检测到可见变化",
    at: Date.now(),
    ...partial,
  };
}

test("📒 stepLedger：IoU 重叠检测、防死循环拦截、滚动容忍上限与不同窗口豁免", () => {
  assert.equal(rectIoU({ x: 0, y: 0, w: 100, h: 100 }, { x: 0, y: 0, w: 100, h: 100 }), 1);
  assert.equal(rectIoU({ x: 0, y: 0, w: 50, h: 50 }, { x: 200, y: 200, w: 50, h: 50 }), 0);
  const partialIou = rectIoU({ x: 0, y: 0, w: 100, h: 100 }, { x: 20, y: 0, w: 100, h: 100 });
  assert.ok(partialIou > 0.65 && partialIou < 0.7);

  const history = [mkRecord({ verified: false })];
  const sameCtrlLoop = detectActionLoop({
    proposed: { actionKind: "click", targetControlId: "c1", label: "常规设置", rect: { x: 600, y: 600, w: 80, h: 30 } },
    history,
    currentSnap: { hwnd: 5001, title: "测试工作台" },
  });
  assert.equal(sameCtrlLoop.looping, true);
  assert.equal(sameCtrlLoop.failedBefore, true);

  const overlapLoop = detectActionLoop({
    proposed: { actionKind: "click", label: "常规设置", rect: { x: 205, y: 152, w: 100, h: 36 } },
    history,
    currentSnap: { hwnd: 5001, title: "测试工作台" },
  });
  assert.equal(overlapLoop.looping, true);

  const diffTitle = detectActionLoop({
    proposed: { actionKind: "click", targetControlId: "c1", label: "常规设置", rect: { x: 200, y: 150, w: 100, h: 36 } },
    history,
    currentSnap: { hwnd: 5001, title: "测试工作台 - 二级页" },
  });
  assert.equal(diffTitle.looping, false);

  const scrollHist = [
    mkRecord({ stepIndex: 1, actionKind: "scroll", targetControlId: undefined, label: "向下滚动", verified: true, readbackKind: "visual_diff_changed" }),
    mkRecord({ stepIndex: 2, actionKind: "scroll", targetControlId: undefined, label: "向下滚动", verified: true, readbackKind: "visual_diff_changed" }),
  ];
  assert.equal(
    detectActionLoop({
      proposed: { actionKind: "scroll", label: "向下滚动", rect: { x: 200, y: 150, w: 100, h: 36 } },
      history: scrollHist,
      currentSnap: { hwnd: 5001, title: "测试工作台" },
    }).looping,
    false,
  );
  assert.equal(
    detectActionLoop({
      proposed: { actionKind: "scroll", label: "向下滚动", rect: { x: 200, y: 150, w: 100, h: 36 } },
      history: [...scrollHist, mkRecord({ stepIndex: 3, actionKind: "scroll", targetControlId: undefined, label: "向下滚动", verified: false })],
      currentSnap: { hwnd: 5001, title: "测试工作台" },
    }).looping,
    true,
  );

  assert.equal(formatStepLedgerForPrompt([]), "");
  const formatted = formatStepLedgerForPrompt([
    mkRecord({ stepIndex: 1, verified: true, readbackSummary: "窗口切换至二级页" }),
    mkRecord({ stepIndex: 2, source: "vlm_l2", verified: false, readbackSummary: "未见变化" }),
  ]);
  assert.match(formatted, /第1步 \[✓已生效｜UIA\]/);
  assert.match(formatted, /第2步 \[✗未生效\(勿重复原坐标\)｜视觉\]/);
});

test("🎛 parseRichPlannedAction：支持 6 类桌面动作、安全快捷键白名单与滚轮幅值限幅", () => {
  const rect = { x: 100, y: 200, w: 80, h: 40 };

  assert.deepEqual(parseRichPlannedAction({ rawAction: "click", rect }), { kind: "click", x: 140, y: 220 });
  assert.deepEqual(parseRichPlannedAction({ rawAction: "double_click", rect }), { kind: "double_click", x: 140, y: 220 });
  assert.deepEqual(parseRichPlannedAction({ rawAction: "right_click", rect }), { kind: "right_click", x: 140, y: 220 });
  assert.deepEqual(
    parseRichPlannedAction({ rawAction: "type", rect, text: "筛选关键字", pressEnter: true }),
    { kind: "type", x: 140, y: 220, text: "筛选关键字", pressEnter: true },
  );
  assert.deepEqual(parseRichPlannedAction({ rawAction: "type", rect, text: "   " }), { kind: "click", x: 140, y: 220 });

  assert.deepEqual(parseRichPlannedAction({ rawAction: "key", rect, key: "Ctrl + F" }), { kind: "key", key: "ctrl+f" });
  assert.deepEqual(parseRichPlannedAction({ rawAction: "key", rect, key: "alt+f4" }), { kind: "click", x: 140, y: 220 });

  assert.deepEqual(parseRichPlannedAction({ rawAction: "scroll", rect, delta: -5000 }), { kind: "scroll", x: 140, y: 220, delta: -1200 });
  assert.deepEqual(parseRichPlannedAction({ rawAction: "scroll_up", rect }), { kind: "scroll", x: 140, y: 220, delta: 480 });
});

test("👁 visualFallback：向 VLM 注入步骤账本提示，并支持无坐标框的 scroll 动作与 double_click 解析", async () => {
  let capturedPrompt = "";
  const snap = mkSnap({ controls: [] });

  const scrollOut = await locateTargetWithVlm({
    goal: "找到底部的保存设置按钮",
    snap,
    capture: { ok: true, origRect: snap.windowRect, jpegBase64: "MOCK" },
    briefing: null,
    stepHistoryPrompt: "【本轮已执行步骤】\n- 第1步 [✗未生效] click「旧按钮」",
    vlmCall: async ({ user }) => {
      capturedPrompt = user;
      return {
        tag: "mock-vlm",
        raw: JSON.stringify({
          done: false,
          found: true,
          action: "scroll",
          delta: -600,
          label: "向下滚动页面",
          hint: "向下滚动查看底部设置项",
        }),
      };
    },
  });
  assert.match(capturedPrompt, /本轮已执行步骤/);
  assert.ok(scrollOut && !scrollOut.done && scrollOut.annotation);
  assert.equal(scrollOut.annotation.plannedAction?.kind, "scroll");
  assert.equal(scrollOut.annotation.plannedAction?.delta, -600);
});

test("⏱ DesktopGuideService 自适应双阶段读回：慢渲染首检未变、二检变了仍准确判定 verified 并写入账本", async () => {
  const executed: PlannedGuiAction[] = [];
  let postClickSnapCount = 0;

  const snapBefore = mkSnap({
    hwnd: 6001,
    title: "慢渲染应用 - 首页",
    controls: [
      { id: "t1", role: "tab", name: "高级设置标签", automationId: "tab_adv", rect: { x: 200, y: 120, w: 120, h: 32 }, isPassword: false, valueLen: 0, value: "", checked: null, selected: false },
      { id: "t2", role: "tab", name: "常规页", automationId: "tab_gen", rect: { x: 80, y: 120, w: 100, h: 32 }, isPassword: false, valueLen: 0, value: "", checked: null, selected: true },
      { id: "b1", role: "button", name: "刷新", automationId: "btn_ref", rect: { x: 340, y: 120, w: 70, h: 32 }, isPassword: false, valueLen: 0, value: "", checked: null, selected: null },
      { id: "b2", role: "button", name: "帮助", automationId: "btn_hlp", rect: { x: 420, y: 120, w: 70, h: 32 }, isPassword: false, valueLen: 0, value: "", checked: null, selected: null },
    ],
  });
  const snapAfter = mkSnap({
    hwnd: 6001,
    title: "慢渲染应用 - 高级设置",
    controls: [],
  });

  const mockBridge: UiaBridgeLike = {
    ensureStarted: async () => true,
    snapshot: async () => {
      if (executed.length === 0) return snapBefore;
      postClickSnapCount++;
      return postClickSnapCount === 1 ? snapBefore : snapAfter;
    },
    captureWindow: async (opts) => ({
      ok: true,
      origRect: snapBefore.windowRect,
      tiles: postClickSnapCount >= 2 ? new Array(64).fill(200) : new Array(64).fill(40),
      ...(opts?.hashOnly ? {} : { jpegBase64: "MOCK" }),
    } as WindowCaptureResult),
    executeAction: async (action) => {
      executed.push(action);
      return { ok: true, kind: action.kind, x: action.x ?? null, y: action.y ?? null } as ExecuteActionResult;
    },
    setWatch: async () => {},
    stop: () => {},
    isRunning: () => true,
    setHandlers: (_h: UiaBridgeEvents) => {},
  };

  const svc = new DesktopGuideService(mockBridge, {
    preClickMs: 0,
    postClickMs: 0,
    retrySettleMs: 15,
    vlmCall: async () => ({
      tag: "mock-vlm",
      raw: executed.length > 0
        ? JSON.stringify({ done: true, summary: "已进入高级设置页" })
        : JSON.stringify({ done: false, found: false }),
    }),
  });

  await svc.startGuide({ goal: "切换到高级设置标签", mode: "teach" });
  svc.setManualAnnotation({
    label: "高级设置标签",
    hint: "点击切换到高级设置",
    targetControlId: "t1",
    targetControlName: "高级设置标签",
    role: "tab",
    rect: { x: 200, y: 120, w: 120, h: 32 },
    style: "box",
  });

  const res = await svc.executeCurrentStep();
  assert.equal(res.ok, true);
  assert.equal(executed.length, 1);
  assert.ok(postClickSnapCount >= 2, "首检无变化时必须触发二阶段复检");
  assert.equal(res.overlay.state, "ended", "二检通过后由规划器收尾");
  assert.equal(svc.getStepHistory().length, 0, "任务结束后内存账本必须清空（退出即焚）");
});

test("🔁 DesktopGuideService 防死循环自纠偏 + assist 暂停恢复自动接力 + 退出即焚账本", async () => {
  const executed: PlannedGuiAction[] = [];
  let vlmCalls = 0;
  let lastVlmPrompt = "";

  const snapStuck = mkSnap({
    hwnd: 7001,
    title: "测试设置页",
    controls: [
      { id: "tab1", role: "tab", name: "常规标签", automationId: "t_gen", rect: { x: 160, y: 120, w: 100, h: 32 }, isPassword: false, valueLen: 0, value: "", checked: null, selected: false },
      { id: "tab2", role: "tab", name: "外观标签", automationId: "t_app", rect: { x: 270, y: 120, w: 100, h: 32 }, isPassword: false, valueLen: 0, value: "", checked: null, selected: false },
      { id: "btn1", role: "button", name: "重置", automationId: "b_rst", rect: { x: 380, y: 120, w: 70, h: 32 }, isPassword: false, valueLen: 0, value: "", checked: null, selected: null },
      { id: "btn2", role: "button", name: "关于", automationId: "b_abt", rect: { x: 460, y: 120, w: 70, h: 32 }, isPassword: false, valueLen: 0, value: "", checked: null, selected: null },
      { id: "btn3", role: "button", name: "检查更新", automationId: "b_upd", rect: { x: 540, y: 120, w: 90, h: 32 }, isPassword: false, valueLen: 0, value: "", checked: null, selected: null },
    ],
  });

  const mockBridge: UiaBridgeLike = {
    ensureStarted: async () => true,
    snapshot: async () => snapStuck,
    captureWindow: async (opts) => ({
      ok: true,
      origRect: snapStuck.windowRect,
      tiles: new Array(64).fill(60),
      ...(opts?.hashOnly ? {} : { jpegBase64: "MOCK" }),
    } as WindowCaptureResult),
    executeAction: async (action) => {
      executed.push(action);
      return { ok: true, kind: action.kind, x: action.x ?? null, y: action.y ?? null } as ExecuteActionResult;
    },
    setWatch: async () => {},
    stop: () => {},
    isRunning: () => true,
    setHandlers: () => {},
  };

  const svc = new DesktopGuideService(mockBridge, {
    preClickMs: 0,
    postClickMs: 0,
    retrySettleMs: 0,
    vlmCall: async ({ user }) => {
      vlmCalls++;
      lastVlmPrompt = user;
      return {
        tag: "mock-vlm",
        raw: JSON.stringify({
          done: false,
          found: true,
          box: [500, 300, 620, 360],
          action: "click",
          label: "真实保存入口",
          hint: "点击右侧真正的保存入口",
        }),
      };
    },
  });

  await svc.startGuide({ goal: "进入常规设置", mode: "teach" });
  vlmCalls = 0;
  lastVlmPrompt = "";
  svc.setManualAnnotation({
    label: "常规标签",
    hint: "点常规标签",
    targetControlId: "tab1",
    targetControlName: "常规标签",
    role: "tab",
    rect: { x: 160, y: 120, w: 100, h: 32 },
    style: "box",
  });
  const firstRes = await svc.executeCurrentStep();
  assert.equal(firstRes.ok, true);
  assert.equal(executed.length, 1);
  assert.equal(vlmCalls, 1);
  assert.match(lastVlmPrompt, /本轮已执行步骤/, "L2 视觉重定位必须收到步骤账本");
  assert.equal(svc.getStepHistory().length, 1);
  assert.equal(svc.getStepHistory()[0].verified, false);
  assert.equal(svc.hasPendingConfirm(), true, "视觉重定位后必须挂载确认环，用户说「点吧」才能生效");
  assert.equal(firstRes.overlay.pendingConfirm?.label, "真实保存入口");

  await svc.confirmPendingAction(false);
  svc.setManualAnnotation({
    label: "常规标签",
    hint: "点常规标签",
    targetControlId: "tab1",
    targetControlName: "常规标签",
    role: "tab",
    rect: { x: 160, y: 120, w: 100, h: 32 },
    style: "box",
  });
  const loopRes = await svc.executeCurrentStep();
  assert.equal(loopRes.ok, true);
  assert.equal(executed.length, 1, "防死循环守卫必须拦住重复空点，点击总数仍为 1");
  assert.equal(vlmCalls, 2);
  assert.equal(svc.hasPendingConfirm(), true);

  svc.stopGuide("explicit_ui");
  assert.equal(svc.getStepHistory().length, 0);

  const resumeExecuted: PlannedGuiAction[] = [];
  const snapEmpty = mkSnap({ hwnd: 8001, title: "自绘应用", controls: [] });
  const resumeSvc = new DesktopGuideService(
    {
      ...mockBridge,
      snapshot: async () => snapEmpty,
      executeAction: async (a) => { resumeExecuted.push(a); return { ok: true }; },
    },
    {
      preClickMs: 0,
      postClickMs: 0,
      retrySettleMs: 0,
      vlmCall: async () => ({
        tag: "mock-vlm",
        raw: JSON.stringify({
          done: false,
          found: true,
          box: [400, 400, 520, 460],
          action: "click",
          label: "继续导出",
          hint: "点击继续导出按钮",
        }),
      }),
    },
  );
  await resumeSvc.startGuide({ goal: "导出文档", mode: "assist" });
  assert.equal(resumeSvc.hasPendingConfirm(), true);
  await resumeSvc.pauseByUser("mouse_move");
  assert.equal(resumeSvc.getOverlayState().state, "paused_by_user");

  const resumed = await resumeSvc.resumeGuide();
  assert.equal(resumed.ok, true);
  assert.equal(resumeSvc.getOverlayState().state, "guiding");
  assert.equal(resumeSvc.getOverlayState().mode, "assist");
  assert.equal(resumeSvc.hasPendingConfirm(), true, "assist 模式恢复后必须重新驱动伴随执行流（按策略挂确认环或自动执行）");
  assert.equal(resumeExecuted.length, 0, "未知 VLM 按钮仍严格受 ask 确认环保护，不越权点击");
  resumeSvc.stopGuide("explicit_ui");
});
