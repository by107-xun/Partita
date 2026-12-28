import type http from "node:http";
import { judgeChat } from "../llm";
import { parseJudgeJson } from "../judge/parseJudgeJson";
import { onPrivacyChange, privacyOn } from "../privacy";
import { emergencyStopMiniSkydive } from "../devices/miniSkydiveBridge";
import { dismissMatchingPromises } from "../goals/petGoals";
import { broadcast } from "../ws/hub";
import { classifyGuiActionRisk, recordGuiPermitOutcome } from "./actionPolicy";
import { DesktopGuideSession } from "./guideSession";
import { verifyGuiActionReadback } from "./readbackVerify";
import {
  detectActionLoop,
  formatStepLedgerForPrompt,
  parseRichPlannedAction,
  type ExecutedStepRecord,
} from "./stepLedger";
import type {
  ExitReason,
  GuideAnnotation,
  GuideMode,
  GuideOverlayPayload,
  PendingGuiConfirm,
  PlannedGuiAction,
  ResumeHandoffBriefing,
  ScreenRect,
  TakeoverTrigger,
  UiaControl,
  UiaSnapshot,
} from "./types";
import { PythonUiaBridge, type UiaBridgeLike } from "./uiaBridge";
import { locateTargetWithVlm, shouldTriggerVisualFallback, type VlmCallFn } from "./visualFallback";

const PAUSE_OBSERVE_INTERVAL_MS = 1000;
const DORMANT_TICK_INTERVAL_MS = 15_000;
const PRE_CLICK_VISUAL_MS = 280;
const POST_CLICK_SETTLE_MS = 300;
const POST_CLICK_RETRY_SETTLE_MS = 450;
const MAX_ASSIST_STEPS_PER_TURN = 8;
const MAX_STEP_HISTORY = 20;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type PlannedStep =
  | { done: true; summary: string }
  | { done: false; annotation: Omit<GuideAnnotation, "id" | "stepIndex" | "createdAt"> };

export interface GuideServiceResult {
  ok: boolean;
  detail: string;
  overlay: GuideOverlayPayload;
  briefing?: ResumeHandoffBriefing | null;
}

export class DesktopGuideService {
  private readonly session = new DesktopGuideSession();
  private readonly bridge: UiaBridgeLike;
  private readonly vlmCall?: VlmCallFn;
  private readonly preClickMs: number;
  private readonly postClickMs: number;
  private readonly retrySettleMs: number;
  private readonly sseClients = new Set<http.ServerResponse>();
  private pauseTimer: ReturnType<typeof setInterval> | null = null;
  private dormantTimer: ReturnType<typeof setInterval> | null = null;
  private observing = false;
  private executing = false;
  private opSeq = 0;
  private lastSnap: UiaSnapshot | null = null;
  private stepHistory: ExecutedStepRecord[] = [];

  constructor(
    bridge: UiaBridgeLike = new PythonUiaBridge(),
    opts: { vlmCall?: VlmCallFn; preClickMs?: number; postClickMs?: number; retrySettleMs?: number } = {},
  ) {
    this.bridge = bridge;
    this.vlmCall = opts.vlmCall;
    this.preClickMs = opts.preClickMs ?? PRE_CLICK_VISUAL_MS;
    this.postClickMs = opts.postClickMs ?? POST_CLICK_SETTLE_MS;
    this.retrySettleMs = opts.retrySettleMs ?? POST_CLICK_RETRY_SETTLE_MS;
    this.bridge.setHandlers({
      onTakeover: (ev) => {
        if (this.session.getMode() === "teach" && ev.reason === "mouse_move") {
          void this.bridge.setWatch(true, true);
          return;
        }
        void this.handlePhysicalTakeover(ev.reason, ev.at);
      },
      onDoubleEsc: (ev) => {
        this.stopGuide("double_esc", ev.at);
      },
      onForegroundChanged: (ev) => {
        if (this.session.getState() === "guiding") {
          if (ev.sensitiveReason) {
            if (this.session.getMode() === "assist") {
              this.session.setMode("teach");
              this.session.setPendingConfirm(null);
            }
            console.log(`[桌面标注] 检测到切入敏感窗口（${ev.sensitiveReason}），自动保持只指不点保护`);
            this.pushOverlay();
          } else if (!this.session.getAnnotation()) {
            void this.reannotateForeground();
          }
        }
      },
    });
    onPrivacyChange((on) => {
      if (on && this.session.getState() !== "idle" && this.session.getState() !== "ended") {
        console.log("[桌面标注] 隐私模式开启 → 立即结束引导并清空所有临时记录");
        this.stopGuide("privacy_on");
      }
    });
  }

  getOverlayState(): GuideOverlayPayload {
    return this.session.toOverlayPayload();
  }

  isActive(): boolean {
    const st = this.session.getState();
    return st === "guiding" || st === "paused_by_user" || st === "dormant";
  }

  hasPendingConfirm(): boolean {
    return this.session.getState() === "guiding" && Boolean(this.session.getPendingConfirm());
  }

  getStepHistory(): ExecutedStepRecord[] {
    return [...this.stepHistory];
  }

  private pushStepRecord(rec: ExecutedStepRecord): void {
    this.stepHistory.push(rec);
    if (this.stepHistory.length > MAX_STEP_HISTORY) {
      this.stepHistory.splice(0, this.stepHistory.length - MAX_STEP_HISTORY);
    }
  }

  private armRelocalizedConfirm(ann: Omit<GuideAnnotation, "id" | "createdAt" | "stepIndex">, snap: UiaSnapshot, fallbackReason: string): void {
    const action: PlannedGuiAction = ann.plannedAction ?? {
      kind: "click",
      x: ann.rect.x + Math.round(ann.rect.w / 2),
      y: ann.rect.y + Math.round(ann.rect.h / 2),
    };
    const risk = classifyGuiActionRisk({
      app: snap.app,
      title: snap.title,
      sensitiveReason: snap.sensitiveReason,
      controlName: ann.targetControlName,
      controlRole: ann.role ?? "vlm_target",
      isPassword: Boolean(snap.focused?.isPassword),
      label: ann.label,
      hint: ann.hint,
      action,
    });
    if (risk.tier === "downgrade_teach") {
      this.session.setMode("teach");
      this.session.setPendingConfirm(null);
      this.session.updateAnnotationExecPhase("idle", "ring");
      return;
    }
    this.session.setPendingConfirm({
      id: `cfm_${Date.now().toString(36)}`,
      tier: risk.tier === "floor" ? "floor" : "ask",
      reason: risk.reason || fallbackReason,
      label: ann.label,
      hint: ann.hint,
      action,
      rect: ann.rect,
      source: ann.source ?? "vlm_l2",
      createdAt: Date.now(),
    });
    this.session.updateAnnotationExecPhase("awaiting_confirm", "confirm");
  }

  async redirectGuide(instruction: string, preferVisual = false): Promise<GuideServiceResult> {
    if (!this.isActive()) {
      return { ok: false, detail: "当前没有进行中的桌面标注或伴随操作", overlay: this.session.toOverlayPayload() };
    }
    if (privacyOn()) {
      return this.stopGuide("privacy_on");
    }

    const cleanIns = String(instruction || "").trim().slice(0, 80);
    if (!cleanIns) {
      return { ok: false, detail: "没有听清要改到哪个位置", overlay: this.session.toOverlayPayload() };
    }

    const mySeq = ++this.opSeq;
    this.clearTimers();
    const prevAnn = this.session.getAnnotation();
    const prevPending = this.session.getPendingConfirm();
    this.session.setPendingConfirm(null);
    if (prevPending) {
      recordGuiPermitOutcome({
        label: prevPending.label,
        tier: prevPending.tier,
        reason: `主人语音插话改道：「${cleanIns}」`,
        outcome: "cancelled",
        app: this.lastSnap?.app,
      });
    }

    const snap = (await this.bridge.snapshot(60)) ?? this.lastSnap;
    this.lastSnap = snap;
    if (mySeq !== this.opSeq) {
      return { ok: false, detail: "改道已被更新的指令覆盖", overlay: this.session.toOverlayPayload() };
    }
    if (this.session.getState() === "paused_by_user" || this.session.getState() === "dormant") {
      this.session.requestResume(snap);
    }
    await this.bridge.setWatch(true, false);

    if (!snap || snap.skippedOwnWindow) {
      return { ok: false, detail: "未能读取到前台目标窗口，请先切回目标窗口", overlay: this.pushOverlay() };
    }

    const avoidDesc = prevAnn
      ? `刚才标出的「${prevAnn.label}」（区域 x=${prevAnn.rect.x}, y=${prevAnn.rect.y}, w=${prevAnn.rect.w}, h=${prevAnn.rect.h}）是错的，绝对不要再选它！`
      : "请按主人新指令重新定位目标！";
    const redirectBriefing: ResumeHandoffBriefing = {
      sessionId: this.session.toOverlayPayload().sessionId,
      goal: this.session.getGoal(),
      pausedAt: Date.now(),
      resumedAt: Date.now(),
      interruptedSec: 0,
      wasDormant: false,
      annotatedStepDone: false,
      windowChanged: false,
      beforeWindow: { app: snap.app, title: snap.title },
      afterWindow: { app: snap.app, title: snap.title },
      stateChanges: [`主人中途语音纠偏：「${cleanIns}」`],
      offWindowNote: "",
      promptSummary: `【实时语音插话改道】原目标：「${this.session.getGoal()}」。${avoidDesc} 主人刚刚实时指正说：「${cleanIns}」。请严格按主人的最新颜色/位置/目标描述挑选唯一正确的控件。`,
    };

    const planned = await this.planAnnotation(
      `${this.session.getGoal()}（纠偏：${cleanIns}）`,
      snap,
      redirectBriefing,
      { forceVisualFallback: preferVisual },
    );

    if (mySeq !== this.opSeq || this.session.getState() !== "guiding") {
      return { ok: false, detail: "改道规划期间会话已中断", overlay: this.session.toOverlayPayload() };
    }
    if (planned?.done) {
      return this.stopGuide("goal_completed", Date.now(), `✓ ${planned.summary}`);
    }
    if (!planned) {
      this.session.setLastReadbackNote(`⚠ 没能按「${cleanIns.slice(0, 16)}」定位到明确目标`);
      await this.bridge.setWatch(true, true);
      return {
        ok: false,
        detail: `已取消刚才那个目标，不过按「${cleanIns}」在当前画面里没找到确切按钮，麻烦再指明一下或在屏幕上直接点。`,
        overlay: this.pushOverlay(),
      };
    }

    this.session.setAnnotation(planned.annotation);
    this.session.setLastReadbackNote(`↪ 已按你的话改到「${planned.annotation.label}」`);
    const overlay = this.pushOverlay();
    await this.bridge.setWatch(true, true);
    console.log(`[桌面标注] 🎙 中途语音改道（${preferVisual ? "L2视觉重定位" : "热重规划"}）：「${cleanIns}」→「${planned.annotation.label}」`);

    if (this.session.getMode() === "assist") {
      return this.driveAssistFromCurrentStep(snap, 0);
    }

    const srcTag = planned.annotation.source === "vlm_l2" ? "（视觉重定位）" : "";
    return {
      ok: true,
      detail: `明白，已避开刚才那个，重新为你标出「${planned.annotation.label}」${srcTag}（${planned.annotation.hint}）。`,
      overlay,
    };
  }

  attachSse(req: http.IncomingMessage, res: http.ServerResponse): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*",
    });
    res.write(`data: ${JSON.stringify(this.session.toOverlayPayload())}\n\n`);
    this.sseClients.add(res);
    req.on("close", () => {
      this.sseClients.delete(res);
    });
  }

  private pushOverlay(): GuideOverlayPayload {
    const payload = this.session.toOverlayPayload();
    broadcast({ type: "desktop_guide_state", payload });
    const line = `data: ${JSON.stringify(payload)}\n\n`;
    for (const res of this.sseClients) {
      try {
        res.write(line);
      } catch {
        this.sseClients.delete(res);
      }
    }
    return payload;
  }

  private clearTimers(): void {
    if (this.pauseTimer) { clearInterval(this.pauseTimer); this.pauseTimer = null; }
    if (this.dormantTimer) { clearInterval(this.dormantTimer); this.dormantTimer = null; }
  }

  private startPauseObserver(): void {
    this.clearTimers();
    this.pauseTimer = setInterval(() => {
      if (this.observing || this.session.getState() !== "paused_by_user") return;
      this.observing = true;
      void (async () => {
        try {
          const snap = await this.bridge.snapshot(50);
          if (this.session.getState() !== "paused_by_user") return;
          if (!snap) {
            const dec = this.session.tickLifecycle(Date.now(), true);
            if (dec.action !== "keep_paused") this.handleLifecycleTransition(dec.action);
            return;
          }
          if (snap.skippedOwnWindow) {
            const dec = this.session.tickLifecycle(Date.now(), true);
            if (dec.action !== "keep_paused") this.handleLifecycleTransition(dec.action);
            return;
          }
          const { lifecycle } = this.session.observeDuringPause(snap, Date.now(), true);
          if (lifecycle.action === "auto_resume") {
            console.log(`[桌面标注] ✨ ${lifecycle.why}`);
            await this.resumeGuide("", true);
            return;
          }
          this.handleLifecycleTransition(lifecycle.action);
          this.pushOverlay();
        } finally {
          this.observing = false;
        }
      })();
    }, PAUSE_OBSERVE_INTERVAL_MS);
    this.pauseTimer.unref();
  }

  private startDormantTimer(): void {
    this.clearTimers();
    this.bridge.stop();
    this.dormantTimer = setInterval(() => {
      if (this.session.getState() !== "dormant") {
        this.clearTimers();
        return;
      }
      const dec = this.session.tickLifecycle(Date.now(), true);
      if (dec.action === "implicit_exit") {
        this.clearTimers();
        console.log(`[桌面标注] ${dec.why}`);
        this.pushOverlay();
      }
    }, DORMANT_TICK_INTERVAL_MS);
    this.dormantTimer.unref();
  }

  private handleLifecycleTransition(action: "keep_paused" | "auto_resume" | "demote_dormant" | "implicit_exit"): void {
    if (action === "demote_dormant") {
      console.log("[桌面标注] 挂起达阈值 → 已将打断观察压缩成 Tier 1 紧凑摘要并进入低耗休眠（30 分钟内可随时恢复）");
      this.startDormantTimer();
      this.pushOverlay();
    } else if (action === "implicit_exit") {
      this.clearTimers();
      this.bridge.stop();
      console.log("[桌面标注] 判定隐式退出 → 已彻底销毁打断记录并关闭 UIA 监听");
      this.pushOverlay();
    }
  }

  async startGuide(params: { goal: string; mode?: GuideMode }): Promise<GuideServiceResult> {
    if (privacyOn()) {
      return {
        ok: false,
        detail: "当前处于隐私模式，已禁止读取前台控件树与开启屏幕标注",
        overlay: this.session.toOverlayPayload(),
      };
    }

    this.opSeq++;
    this.clearTimers();
    this.stepHistory = [];
    const snap = await this.bridge.snapshot(60);
    this.lastSnap = snap;
    const mode: GuideMode = params.mode ?? "teach";
    this.session.start({ goal: params.goal, mode, initialSnapshot: snap });
    await this.bridge.setWatch(true, false);

    const planned = snap && !snap.skippedOwnWindow
      ? await this.planAnnotation(params.goal, snap, null)
      : null;

    if (this.session.getState() !== "guiding") {
      return { ok: false, detail: "引导在规划期间已被取消", overlay: this.session.toOverlayPayload() };
    }
    if (planned?.done) {
      return this.stopGuide("goal_completed", Date.now(), `✓ ${planned.summary}`);
    }
    if (planned && !planned.done) {
      this.session.setAnnotation(planned.annotation);
    }

    const overlay = this.pushOverlay();
    await this.bridge.setWatch(true, true);

    if (this.session.getMode() === "assist" && planned && !planned.done && snap) {
      return this.driveAssistFromCurrentStep(snap, 0);
    }

    const srcTag = planned && !planned.done && planned.annotation.source === "vlm_l2" ? "（视觉兜底定位）" : "";
    const detail = planned && !planned.done
      ? `已在屏幕上为你标出「${planned.annotation.label}」${srcTag}（${planned.annotation.hint}）。直接过去操作就行，点完手停稳 2 秒我会自动标下一步，双击 Esc 随时退出。`
      : `已开启桌面视觉标注引导（目标：${params.goal}）。请切到目标窗口，我会自动标出入口，双击 Esc 随时退出。`;

    return { ok: true, detail, overlay };
  }

  private async driveAssistFromCurrentStep(
    beforeSnap: UiaSnapshot,
    autoStepCount: number,
    retriedVlm = false,
  ): Promise<GuideServiceResult> {
    const ann = this.session.getAnnotation();
    if (!ann || this.session.getState() !== "guiding") {
      return { ok: false, detail: "当前没有可执行的标注目标", overlay: this.session.toOverlayPayload() };
    }
    const action: PlannedGuiAction = ann.plannedAction ?? {
      kind: "click",
      x: ann.rect.x + Math.round(ann.rect.w / 2),
      y: ann.rect.y + Math.round(ann.rect.h / 2),
    };
    const matchedCtrl = ann.targetControlId
      ? beforeSnap.controls.find((c) => c.id === ann.targetControlId)
      : undefined;

    const loopCheck = detectActionLoop({
      proposed: {
        actionKind: action.kind,
        targetControlId: ann.targetControlId,
        label: ann.label,
        rect: ann.rect,
      },
      history: this.stepHistory,
      currentSnap: beforeSnap,
    });
    if (loopCheck.looping) {
      if (!retriedVlm && ann.source !== "vlm_l2" && !beforeSnap.skippedOwnWindow) {
        const vlmRetry = await this.planAnnotation(this.session.getGoal(), beforeSnap, null, { forceVisualFallback: true });
        if (this.session.getState() === "guiding" && vlmRetry && !vlmRetry.done) {
          this.session.setAnnotation(vlmRetry.annotation);
          this.armRelocalizedConfirm(vlmRetry.annotation, beforeSnap, `检测到重复操作，视觉重定位到「${vlmRetry.annotation.label}」`);
          this.session.setLastReadbackNote(`↪ 检测到重复操作，已视觉重定位到「${vlmRetry.annotation.label}」`);
          const overlay = this.pushOverlay();
          return {
            ok: true,
            detail: `${loopCheck.reason}，已自动切视觉重定位到「${vlmRetry.annotation.label}」，请核对后说「点吧」或亲自操作。`,
            overlay,
          };
        }
      }
      this.session.updateAnnotationExecPhase("no_effect", "ring");
      this.session.setLastReadbackNote(`⚠ ${loopCheck.reason}`);
      const overlay = this.pushOverlay();
      return {
        ok: true,
        detail: `${loopCheck.reason}，已停下请你确认或直接帮我指明下一步，避免反复空点。`,
        overlay,
      };
    }

    const risk = classifyGuiActionRisk({
      app: beforeSnap.app,
      title: beforeSnap.title,
      sensitiveReason: beforeSnap.sensitiveReason,
      controlName: matchedCtrl?.name ?? ann.targetControlName,
      controlRole: matchedCtrl?.role ?? ann.role,
      isPassword: Boolean(matchedCtrl?.isPassword || beforeSnap.focused?.isPassword),
      label: ann.label,
      hint: ann.hint,
      action,
    });

    if (risk.tier === "downgrade_teach") {
      this.session.setMode("teach");
      this.session.setPendingConfirm(null);
      this.session.updateAnnotationExecPhase("idle", "ring");
      this.session.setLastReadbackNote(`🛡 ${risk.reason}`);
      recordGuiPermitOutcome({ label: ann.label, tier: "downgrade_teach", reason: risk.reason, outcome: "deny", app: beforeSnap.app });
      const overlay = this.pushOverlay();
      return { ok: true, detail: `${risk.reason}。已保留高亮指引，请你亲自操作。`, overlay };
    }

    if (risk.tier === "ask" || risk.tier === "floor") {
      const confirm: PendingGuiConfirm = {
        id: `cfm_${Date.now().toString(36)}`,
        tier: risk.tier,
        reason: risk.reason,
        label: ann.label,
        hint: ann.hint,
        action,
        rect: ann.rect,
        source: ann.source ?? "uia",
        createdAt: Date.now(),
      };
      this.session.setPendingConfirm(confirm);
      this.session.updateAnnotationExecPhase("awaiting_confirm", "confirm");
      const overlay = this.pushOverlay();
      const head = risk.tier === "floor" ? "⚠ 高危硬地板操作，必须由你确认" : "需要你确认一下";
      return {
        ok: true,
        detail: `${head}：即将对「${ann.label}」执行操作（${risk.reason}）。点悬浮条「确认执行」或说「点吧 / 确认」我就动手，说「别点 / 停」立刻取消。`,
        overlay,
      };
    }

    return this.executeAndVerifyStep({
      ann,
      action,
      beforeSnap,
      tier: "auto",
      reason: risk.reason,
      outcome: "auto",
      autoStepCount,
      retriedVlm,
    });
  }

  async confirmPendingAction(approve: boolean): Promise<GuideServiceResult> {
    const pending = this.session.getPendingConfirm();
    if (!pending || this.session.getState() !== "guiding") {
      return { ok: false, detail: "当前没有等待确认的桌面操作", overlay: this.session.toOverlayPayload() };
    }
    this.session.setPendingConfirm(null);
    if (!approve) {
      this.session.updateAnnotationExecPhase("idle", "ring");
      this.session.setLastReadbackNote(`已取消点击「${pending.label}」`);
      recordGuiPermitOutcome({
        label: pending.label,
        tier: pending.tier,
        reason: pending.reason,
        outcome: "cancelled",
        app: this.lastSnap?.app,
      });
      const overlay = this.pushOverlay();
      return { ok: true, detail: `已取消执行「${pending.label}」，保持高亮指引不自动点击。`, overlay };
    }

    const beforeSnap = (await this.bridge.snapshot(60)) ?? this.lastSnap;
    this.lastSnap = beforeSnap;
    const ann = this.session.getAnnotation();
    if (!beforeSnap || !ann) {
      return { ok: false, detail: "未能获取当前窗口快照，已取消点击", overlay: this.pushOverlay() };
    }
    if (beforeSnap.sensitiveReason) {
      this.session.setMode("teach");
      this.session.updateAnnotationExecPhase("idle", "ring");
      recordGuiPermitOutcome({
        label: pending.label,
        tier: "downgrade_teach",
        reason: `确认期间切入敏感窗口（${beforeSnap.sensitiveReason}）`,
        outcome: "deny",
        app: beforeSnap.app,
      });
      return { ok: false, detail: `检测到已切入保护窗口（${beforeSnap.sensitiveReason}），已自动降级为只指不点，取消点击。`, overlay: this.pushOverlay() };
    }

    return this.executeAndVerifyStep({
      ann,
      action: pending.action,
      beforeSnap,
      tier: pending.tier,
      reason: pending.reason,
      outcome: "allow",
      autoStepCount: 0,
      retriedVlm: false,
    });
  }

  async executeCurrentStep(): Promise<GuideServiceResult> {
    if (this.session.getState() !== "guiding" || !this.session.getAnnotation()) {
      return { ok: false, detail: "当前没有已标出的目标可以代点", overlay: this.session.toOverlayPayload() };
    }
    if (this.session.getPendingConfirm()) {
      return this.confirmPendingAction(true);
    }
    const snap = (await this.bridge.snapshot(60)) ?? this.lastSnap;
    this.lastSnap = snap;
    if (!snap) {
      return { ok: false, detail: "未能采集当前窗口，无法代点", overlay: this.session.toOverlayPayload() };
    }
    this.session.setMode("assist");
    return this.driveAssistFromCurrentStep(snap, 0);
  }

  private async executeAndVerifyStep(params: {
    ann: GuideAnnotation;
    action: PlannedGuiAction;
    beforeSnap: UiaSnapshot;
    tier: "auto" | "ask" | "floor";
    reason: string;
    outcome: "auto" | "allow";
    autoStepCount: number;
    retriedVlm: boolean;
  }): Promise<GuideServiceResult> {
    if (this.executing) {
      return { ok: false, detail: "正在执行上一步操作，请稍候", overlay: this.session.toOverlayPayload() };
    }
    if (!this.bridge.executeAction) {
      return { ok: false, detail: "当前环境未接入桌面点击执行器", overlay: this.session.toOverlayPayload() };
    }
    const mySeq = this.opSeq;
    this.executing = true;
    try {
      this.session.updateAnnotationExecPhase("pre_click", "box");
      this.pushOverlay();
      if (this.preClickMs > 0) await sleep(this.preClickMs);
      if (mySeq !== this.opSeq || this.session.getState() !== "guiding") {
        return { ok: false, detail: "操作前已由你接管、改道或取消，未执行点击", overlay: this.session.toOverlayPayload() };
      }

      const beforeCap = this.bridge.captureWindow
        ? await this.bridge.captureWindow({ hashOnly: true }).catch(() => null)
        : null;
      if (mySeq !== this.opSeq || this.session.getState() !== "guiding") {
        return { ok: false, detail: "操作前已中断，未执行点击", overlay: this.session.toOverlayPayload() };
      }

      this.session.updateAnnotationExecPhase("executing", "box");
      this.pushOverlay();
      const execRes = await this.bridge.executeAction(params.action);
      if (!execRes?.ok) {
        const why = execRes?.blockedReason || execRes?.error || "执行器未返回成功";
        if (execRes?.blockedReason?.startsWith("sensitive_window") || execRes?.blockedReason === "password_field_blocked") {
          this.session.setMode("teach");
        }
        this.session.updateAnnotationExecPhase("idle", "ring");
        this.session.setLastReadbackNote(`已拦截未执行：${why}`);
        recordGuiPermitOutcome({ label: params.ann.label, tier: params.tier, reason: why, outcome: "deny", app: params.beforeSnap.app });
        return { ok: false, detail: `未执行「${params.ann.label}」（${why}），已保持只指不点。`, overlay: this.pushOverlay() };
      }

      recordGuiPermitOutcome({
        label: params.ann.label,
        tier: params.tier,
        reason: params.reason,
        outcome: params.outcome,
        app: params.beforeSnap.app,
      });

      if (this.postClickMs > 0) await sleep(this.postClickMs);
      if (mySeq !== this.opSeq || this.session.getState() !== "guiding") {
        return { ok: true, detail: "点击后已由你接管或改道", overlay: this.session.toOverlayPayload() };
      }
      let afterSnap = await this.bridge.snapshot(60);
      this.lastSnap = afterSnap ?? this.lastSnap;
      let afterCap = this.bridge.captureWindow
        ? await this.bridge.captureWindow({ hashOnly: true }).catch(() => null)
        : null;

      let verify = verifyGuiActionReadback({
        beforeSnap: params.beforeSnap,
        afterSnap,
        beforeTiles: beforeCap?.tiles,
        afterTiles: afterCap?.tiles,
        annotated: params.ann,
      });

      if (!verify.verified && this.retrySettleMs > 0) {
        await sleep(this.retrySettleMs);
        if (mySeq !== this.opSeq || this.session.getState() !== "guiding") {
          return { ok: true, detail: "点击后已由你接管或改道", overlay: this.session.toOverlayPayload() };
        }
        afterSnap = (await this.bridge.snapshot(60)) ?? afterSnap;
        this.lastSnap = afterSnap ?? this.lastSnap;
        afterCap = this.bridge.captureWindow
          ? (await this.bridge.captureWindow({ hashOnly: true }).catch(() => null)) ?? afterCap
          : afterCap;
        verify = verifyGuiActionReadback({
          beforeSnap: params.beforeSnap,
          afterSnap,
          beforeTiles: beforeCap?.tiles,
          afterTiles: afterCap?.tiles,
          annotated: params.ann,
        });
      }

      this.pushStepRecord({
        stepIndex: params.ann.stepIndex,
        actionKind: params.action.kind,
        label: params.ann.label,
        targetControlId: params.ann.targetControlId,
        rect: params.ann.rect,
        hwnd: params.beforeSnap.hwnd,
        windowTitle: params.beforeSnap.title,
        source: params.ann.source ?? "uia",
        verified: verify.verified,
        readbackKind: verify.kind,
        readbackSummary: verify.summary,
        at: Date.now(),
      });

      if (!verify.verified) {
        this.session.updateAnnotationExecPhase("no_effect", "ring");
        this.session.setLastReadbackNote(`⚠ ${verify.summary}`);
        this.pushOverlay();

        if (params.ann.source !== "vlm_l2" && !params.retriedVlm && afterSnap && !afterSnap.skippedOwnWindow) {
          const vlmRetry = await this.planAnnotation(this.session.getGoal(), afterSnap, null, { forceVisualFallback: true });
          if (this.session.getState() === "guiding" && vlmRetry && !vlmRetry.done) {
            this.session.setAnnotation(vlmRetry.annotation);
            this.armRelocalizedConfirm(vlmRetry.annotation, afterSnap, `读回无变化，视觉重定位到「${vlmRetry.annotation.label}」`);
            const overlay = this.pushOverlay();
            return {
              ok: true,
              detail: `刚才点击「${params.ann.label}」后读回未见界面变化，已切到视觉兜底重新标出「${vlmRetry.annotation.label}」，请核对后再点或说「点吧」。`,
              overlay,
            };
          }
        }
        return {
          ok: true,
          detail: `已点击「${params.ann.label}」，但读回校验显示${verify.summary}，已停下请你确认，不会谎称完成。`,
          overlay: this.session.toOverlayPayload(),
        };
      }

      this.session.updateAnnotationExecPhase("verified", "box");
      this.session.setLastReadbackNote(`✓ ${verify.summary}`);
      this.session.advanceStepIndex();
      this.pushOverlay();

      if (!afterSnap || afterSnap.skippedOwnWindow) {
        return { ok: true, detail: `已执行「${params.ann.label}」（${verify.summary}）。`, overlay: this.session.toOverlayPayload() };
      }

      const nextPlan = await this.planAnnotation(this.session.getGoal(), afterSnap, null);
      if (mySeq !== this.opSeq || this.session.getState() !== "guiding") {
        return { ok: true, detail: `已执行「${params.ann.label}」（${verify.summary}）。`, overlay: this.session.toOverlayPayload() };
      }
      if (nextPlan?.done) {
        return this.stopGuide("goal_completed", Date.now(), `✓ ${nextPlan.summary}`);
      }
      if (!nextPlan) {
        return {
          ok: true,
          detail: `已执行「${params.ann.label}」（${verify.summary}），接下来请指示下一步。`,
          overlay: this.pushOverlay(),
        };
      }

      this.session.setAnnotation(nextPlan.annotation);
      this.pushOverlay();

      if (this.session.getMode() === "assist" && params.autoStepCount + 1 < MAX_ASSIST_STEPS_PER_TURN) {
        this.executing = false;
        return this.driveAssistFromCurrentStep(afterSnap, params.autoStepCount + 1, false);
      }

      return {
        ok: true,
        detail: `已执行「${params.ann.label}」（${verify.summary}），并标出下一步「${nextPlan.annotation.label}」。`,
        overlay: this.session.toOverlayPayload(),
      };
    } finally {
      this.executing = false;
    }
  }

  private async reannotateForeground(): Promise<void> {
    if (this.session.getState() !== "guiding") return;
    const snap = await this.bridge.snapshot(60);
    if (!snap || snap.skippedOwnWindow || this.session.getState() !== "guiding") return;
    const planned = await this.planAnnotation(this.session.getGoal(), snap, null);
    if (this.session.getState() !== "guiding") return;
    if (planned?.done) {
      this.stopGuide("goal_completed", Date.now(), `✓ ${planned.summary}`);
      return;
    }
    if (planned && !planned.done) {
      this.session.setAnnotation(planned.annotation);
      this.pushOverlay();
    }
  }

  setManualAnnotation(ann: Omit<GuideAnnotation, "id" | "stepIndex" | "createdAt"> & { stepIndex?: number }): GuideOverlayPayload {
    this.session.setAnnotation(ann);
    return this.pushOverlay();
  }

  async pauseByUser(reason: TakeoverTrigger = "voice_pause"): Promise<GuideServiceResult> {
    if (this.session.getState() !== "guiding") {
      return {
        ok: false,
        detail: "当前没有正在进行的桌面标注",
        overlay: this.session.toOverlayPayload(),
      };
    }
    return this.handlePhysicalTakeover(reason, Date.now());
  }

  private async handlePhysicalTakeover(reason: TakeoverTrigger, at: number): Promise<GuideServiceResult> {
    if (this.session.getState() !== "guiding") {
      return { ok: false, detail: "非标注态", overlay: this.session.toOverlayPayload() };
    }
    const snap = await this.bridge.snapshot(50);
    this.session.onUserTakeover(reason, snap, at);
    await this.bridge.setWatch(true, false);
    this.startPauseObserver();
    const overlay = this.pushOverlay();
    console.log(`[桌面标注] 检测到人类接管（${reason}）→ 已立刻让权，开启轻度状态观察（不接管退出会自动销毁）`);
    return {
      ok: true,
      detail: "已把控制权交给你，屏幕标注先收起避让。忙完点「继续标注」或说「继续标注」我就会结合你刚才的操作接着指；直接退出会自动清空观察记录。",
      overlay,
    };
  }

  async resumeGuide(extraUserHint = "", isAuto = false): Promise<GuideServiceResult> {
    const st = this.session.getState();
    if (st !== "paused_by_user" && st !== "dormant") {
      return {
        ok: false,
        detail: "当前没有等待恢复的桌面标注会话（可能已退出或超时清空）",
        overlay: this.session.toOverlayPayload(),
      };
    }
    if (privacyOn()) {
      this.stopGuide("privacy_on");
      return {
        ok: false,
        detail: "隐私模式已开启，已安全结束引导并清空记录",
        overlay: this.session.toOverlayPayload(),
      };
    }

    this.clearTimers();
    const freshSnap = await this.bridge.snapshot(60);
    const resumed = this.session.requestResume(freshSnap);
    if (!resumed.ok || !resumed.briefing) {
      return { ok: false, detail: "无法恢复桌面标注", overlay: resumed.overlay };
    }

    await this.bridge.setWatch(true, false);

    const effectiveGoal = extraUserHint
      ? `${this.session.getGoal()}（用户补充：${extraUserHint.slice(0, 60)}）`
      : this.session.getGoal();
    const planned = freshSnap && !freshSnap.skippedOwnWindow
      ? await this.planAnnotation(effectiveGoal, freshSnap, resumed.briefing)
      : null;

    if (this.session.getState() !== "guiding") {
      return { ok: false, detail: "引导已被取消", overlay: this.session.toOverlayPayload() };
    }
    if (planned?.done) {
      const doneNotice = `✓ ${planned.summary || "引导目标已完成"}`;
      console.log(`[桌面标注] 检测到目标已完成 → 自动无感收尾：${doneNotice}`);
      return this.stopGuide("goal_completed", Date.now(), doneNotice);
    }

    if (planned && !planned.done) {
      this.session.setAnnotation(planned.annotation);
    }

    const overlay = this.pushOverlay();
    await this.bridge.setWatch(true, true);
    console.log(`[桌面标注] ${isAuto ? "无感自动续标" : "已重新接管标注"}（暂停 ${resumed.briefing.interruptedSec}s${resumed.briefing.wasDormant ? "·休眠唤醒" : ""}）：${resumed.briefing.promptSummary.slice(0, 120)}`);

    if (this.session.getMode() === "assist" && planned && !planned.done && freshSnap && !freshSnap.skippedOwnWindow) {
      return this.driveAssistFromCurrentStep(freshSnap, 0);
    }

    const detail = planned && !planned.done
      ? `${overlay.lastResumeSummary}，现在为你标出下一步「${planned.annotation.label}」（${planned.annotation.hint}）。`
      : `${overlay.lastResumeSummary}。当前窗口暂未匹配到明确控件，可以告诉我接下来要找哪一个。`;

    return { ok: true, detail, overlay, briefing: resumed.briefing };
  }

  stopGuide(reason: ExitReason = "explicit_ui", at = Date.now(), notice = ""): GuideServiceResult {
    const prevGoal = this.session.toOverlayPayload().goal;
    this.opSeq++;
    this.clearTimers();
    this.stepHistory = [];
    this.bridge.stop();
    void emergencyStopMiniSkydive();
    const overlay = this.session.end(reason, at, notice);
    this.pushOverlay();
    if (prevGoal) dismissMatchingPromises(prevGoal, at);
    console.log(`[桌面标注] 引导已结束（${reason}），临时观察数据已彻底清空`);
    return {
      ok: true,
      detail: notice ? `${notice}，桌面标注已自动结束并清空临时记录。` : "已结束桌面视觉标注，并彻底清空打断期间的临时观察记录。",
      overlay,
    };
  }

  async inspectForeground(): Promise<UiaSnapshot | null> {
    if (privacyOn()) return null;
    const snap = await this.bridge.snapshot(60);
    if (this.session.getState() === "idle" || this.session.getState() === "ended") {
      this.bridge.stop();
    }
    return snap;
  }

  private async planAnnotation(
    goal: string,
    snap: UiaSnapshot,
    briefing: ResumeHandoffBriefing | null,
    opts: { forceVisualFallback?: boolean } = {},
  ): Promise<PlannedStep | null> {
    const candidates = snap.controls.filter((c) => c.rect.w >= 8 && c.rect.h >= 8 && (c.name || c.automationId));

    if (isSystemGoalAlreadyOpen(goal, snap)) {
      return { done: true, summary: `已到达「${snap.title.slice(0, 20) || snap.app}」` };
    }

    const stepHistoryPrompt = formatStepLedgerForPrompt(this.stepHistory);
    let picked: UiaControl | undefined;
    let label = "";
    let hint = "";
    let rawAction: string = "click";
    let plannedText = "";
    let plannedPressEnter = false;
    let plannedKey = "";
    let plannedDelta: number | undefined;
    let windowLevelAction = false;

    if (!opts.forceVisualFallback && candidates.length > 0) {
      const compactList = candidates.slice(0, 48).map((c) => ({
        id: c.id,
        role: c.role,
        name: c.name,
        ...(c.checked !== null ? { checked: c.checked } : {}),
        ...(c.selected !== null ? { selected: c.selected } : {}),
      }));

      const sys = `你是 Windows 桌面视觉标注与多步操作规划器。只从给定的 UIA 控件清单里挑选【最应该执行的下一步 1 个动作】，或判断目标是否已经在当前屏幕上完成。
规则：
1. 如果当前前台窗口标题/界面说明用户的目标已经完成（例如要找控制面板，而现在已经打开了控制面板），返回 {"done":true,"summary":"一句话说明已完成"}；
2. 支持 6 种动作：click / double_click（打开桌面图标或文件列表项）/ right_click / type（输入文本，按需写 pressEnter:true）/ key（快捷键如 ctrl+l、ctrl+f、enter、escape、pagedown）/ scroll（长页面向下找入口用 delta:-480，向上用 480）；
3. 除 scroll / key 窗口级操作外，必须选清单里真实存在的 id，绝不编造控件名；如果清单里找不到目标按钮（例如自绘界面未暴露控件），返回 {"done":false,"id":""} 交给视觉兜底；如果当前前台应用与目标无关（例如在看视频却要找系统控制面板/设置/某程序），优先选「任务栏·搜索」或「任务栏·开始」；
4. 严格参考【本轮已执行步骤】和【重新接管简报】：绝不要重复已完成或已失败的原控件，顺着推进下一步；
5. 只输出 JSON：{"done":false,"id":"c1","action":"click|double_click|right_click|type|key|scroll","text":"仅type","pressEnter":false,"key":"仅key","delta":-480,"label":"简洁动作名(<=14字)","hint":"一句话指引(<=28字)"} 或 {"done":true,"summary":"..."}。`;

      const user = [
        `目标：${goal}`,
        `当前前台窗口：${snap.app}｜${snap.title}`,
        stepHistoryPrompt,
        briefing ? briefing.promptSummary : "",
        `可选控件清单：\n${JSON.stringify(compactList)}`,
      ].filter(Boolean).join("\n");

      try {
        const raw = await judgeChat({ system: sys, user, maxTokens: 200, temperature: 0, json: true });
        const j = parseJudgeJson<{
          done?: boolean;
          summary?: string;
          id?: string;
          action?: string;
          text?: string;
          pressEnter?: boolean;
          key?: string;
          delta?: number;
          label?: string;
          hint?: string;
        }>(raw);
        if (j.done === true) {
          return { done: true, summary: String(j.summary ?? "目标已完成").trim().slice(0, 40) };
        }
        rawAction = String(j.action ?? "click").trim().toLowerCase();
        label = String(j.label ?? "").trim().slice(0, 18);
        hint = String(j.hint ?? "").trim().slice(0, 36);
        plannedText = String(j.text ?? "").trim().slice(0, 120);
        plannedPressEnter = j.pressEnter === true;
        plannedKey = String(j.key ?? "").trim();
        plannedDelta = typeof j.delta === "number" ? j.delta : undefined;
        if (j.id) {
          picked = candidates.find((c) => c.id === String(j.id).trim());
        } else if (rawAction === "scroll" || rawAction === "key") {
          windowLevelAction = true;
        }
      } catch {
      }
    }

    if (windowLevelAction && !picked) {
      const wr = snap.windowRect;
      const centerRect: ScreenRect = {
        x: wr.x + Math.round(wr.w / 2) - 48,
        y: wr.y + Math.round(wr.h / 2) - 28,
        w: 96,
        h: 56,
      };
      const plannedAction = parseRichPlannedAction({
        rawAction,
        rect: centerRect,
        key: plannedKey,
        delta: plannedDelta,
      });
      return {
        done: false,
        annotation: {
          label: label || (plannedAction.kind === "scroll" ? "滚动浏览页面" : `按键 ${plannedAction.kind === "key" ? plannedAction.key : ""}`),
          hint: hint || (plannedAction.kind === "scroll" ? "滚动页面查找下方目标入口" : "发送快捷键推进下一步"),
          role: "window_action",
          rect: centerRect,
          monitorRect: snap.monitorRect,
          style: "ring",
          source: "uia",
          plannedAction,
          execPhase: "idle",
        },
      };
    }

    const vlmCheck = shouldTriggerVisualFallback({
      snap,
      uiaPicked: Boolean(picked),
      previousUiaNoEffect: opts.forceVisualFallback,
    });
    const shouldPreferVlm = opts.forceVisualFallback || (vlmCheck.trigger && (!picked || vlmCheck.reason.startsWith("uia_sparse")));
    if (shouldPreferVlm && this.bridge.captureWindow && !privacyOn()) {
      const cap = await this.bridge.captureWindow({ maxDim: 1280, quality: 75 }).catch(() => null);
      if (cap?.ok && cap.jpegBase64) {
        const vlmRes = await locateTargetWithVlm({
          goal,
          snap,
          capture: cap,
          briefing,
          stepHistoryPrompt,
          vlmCall: this.vlmCall,
        }).catch(() => null);
        if (vlmRes?.done) {
          console.log(`[桌面视觉兜底] ${vlmRes.providerTag ?? "VLM"} 判定目标已完成：${vlmRes.summary}`);
          return { done: true, summary: vlmRes.summary || "目标已完成" };
        }
        if (vlmRes && !vlmRes.done && vlmRes.annotation) {
          console.log(`[桌面视觉兜底] ${vlmRes.providerTag ?? "VLM"}（${vlmCheck.reason}）→ 定位「${vlmRes.annotation.label}」`);
          return { done: false, annotation: vlmRes.annotation };
        }
      }
    }

    if (!picked && candidates.length > 0) {
      const fb = fallbackPickControl(goal, candidates);
      if (fb) {
        picked = fb.control;
        label = label || fb.label;
        hint = hint || fb.hint;
      }
    }
    if (!picked) return null;

    const plannedAction = parseRichPlannedAction({
      rawAction,
      rect: picked.rect,
      text: plannedText,
      pressEnter: plannedPressEnter,
      key: plannedKey,
      delta: plannedDelta,
    });

    return {
      done: false,
      annotation: {
        label: label || picked.name || picked.role,
        hint: hint || `点击或操作「${picked.name || picked.role}」`,
        role: picked.role,
        targetControlId: picked.id,
        targetControlName: picked.name,
        targetAutomationId: picked.automationId,
        rect: picked.rect,
        monitorRect: snap.monitorRect,
        style: "ring",
        source: "uia",
        plannedAction,
        execPhase: "idle",
      },
    };
  }
}

const SYSTEM_TOOL_RE = /(控制面板|系统设置|设置|任务管理器|设备管理器|注册表|命令提示符|终端|计算器|资源管理器|蓝牙|网络|声音设置)/;

function isSystemGoalAlreadyOpen(goal: string, snap: UiaSnapshot): boolean {
  const m = SYSTEM_TOOL_RE.exec(goal);
  if (!m) return false;
  const kw = m[1];
  const title = (snap.title || "").toLowerCase();
  const app = (snap.app || "").toLowerCase();
  if (kw === "控制面板" && (title.includes("控制面板") || title.includes("control panel") || app === "control.exe")) return true;
  if (kw === "任务管理器" && (title.includes("任务管理器") || app === "taskmgr.exe")) return true;
  if (kw === "设备管理器" && title.includes("设备管理器")) return true;
  if ((kw === "系统设置" || kw === "设置") && app === "systemsettings.exe") return true;
  return false;
}

function fallbackPickControl(
  goal: string,
  controls: readonly UiaControl[],
): { control: UiaControl; label: string; hint: string } | undefined {
  const words = (goal.match(/[一-龥A-Za-z0-9]{2,}/g) || []).filter(
    (w) => !/怎么|如何|帮我|一下|桌面|标注|引导|教我|找到|打开/.test(w),
  );
  let best: UiaControl | undefined;
  let bestScore = 0;
  for (const c of controls) {
    if (c.role === "document") continue;
    const hay = `${c.name} ${c.automationId}`.toLowerCase();
    let score = 0;
    for (const w of words) {
      if (hay.includes(w.toLowerCase())) score += w.length;
    }
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  if (best && bestScore > 0) {
    return { control: best, label: best.name || best.role, hint: `点击「${best.name || best.role}」` };
  }
  const sysMatch = SYSTEM_TOOL_RE.exec(goal);
  const searchBtn = controls.find((c) => c.role === "taskbar_button" && /搜索|search/i.test(`${c.name} ${c.automationId}`));
  const startBtn = controls.find((c) => c.role === "taskbar_button" && /开始|start/i.test(`${c.name} ${c.automationId}`));
  const tb = searchBtn ?? startBtn;
  if (tb) {
    const targetWord = sysMatch?.[1] || words[0] || "目标程序";
    return {
      control: tb,
      label: searchBtn ? "点击任务栏搜索" : "点击开始菜单",
      hint: `点这里后直接输入「${targetWord}」`,
    };
  }
  const firstInteractive = controls.find((c) => c.role !== "document") ?? controls[0];
  return firstInteractive ? { control: firstInteractive, label: firstInteractive.name || firstInteractive.role, hint: `先看「${firstInteractive.name || firstInteractive.role}」` } : undefined;
}

export const desktopGuide = new DesktopGuideService();

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, any>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total <= 64 * 1024) chunks.push(c);
    });
    req.on("end", () => {
      try {
        const txt = Buffer.concat(chunks).toString("utf8").trim();
        resolve(txt ? (JSON.parse(txt) as Record<string, any>) : {});
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(body));
}

export async function handleDesktopGuideHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const rawUrl = req.url || "";
  if (!rawUrl.startsWith("/api/desktop-guide/")) return false;

  if (req.method === "OPTIONS") {
    sendJson(res, 204, {});
    return true;
  }

  const pathname = rawUrl.split("?")[0];

  if (req.method === "GET" && pathname === "/api/desktop-guide/stream") {
    desktopGuide.attachSse(req, res);
    return true;
  }
  if (req.method === "GET" && pathname === "/api/desktop-guide/state") {
    sendJson(res, 200, { ok: true, state: desktopGuide.getOverlayState() });
    return true;
  }
  if (req.method === "GET" && pathname === "/api/desktop-guide/snapshot") {
    const snap = await desktopGuide.inspectForeground();
    sendJson(res, snap ? 200 : 403, { ok: Boolean(snap), snapshot: snap });
    return true;
  }
  if (req.method === "POST" && pathname === "/api/desktop-guide/start") {
    const body = await readJsonBody(req);
    const goal = String(body.goal || "桌面引导").trim();
    const mode = body.mode === "assist" ? "assist" : "teach";
    const r = await desktopGuide.startGuide({ goal, mode });
    sendJson(res, r.ok ? 200 : 400, r);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/desktop-guide/annotate") {
    const body = await readJsonBody(req);
    const rect = body.rect && typeof body.rect === "object"
      ? {
          x: Number(body.rect.x) || 100,
          y: Number(body.rect.y) || 100,
          w: Math.max(24, Number(body.rect.w) || 120),
          h: Math.max(24, Number(body.rect.h) || 40),
        }
      : { x: 100, y: 100, w: 120, h: 40 };
    const overlay = desktopGuide.setManualAnnotation({
      label: String(body.label || "点击这里").slice(0, 24),
      hint: String(body.hint || "").slice(0, 60),
      rect,
      style: body.style === "box" || body.style === "confirm" ? body.style : "ring",
    });
    sendJson(res, 200, { ok: true, overlay });
    return true;
  }
  if (req.method === "POST" && pathname === "/api/desktop-guide/pause") {
    const body = await readJsonBody(req);
    const reason = body.reason === "voice_pause" ? "voice_pause" : "ui_pause";
    const r = await desktopGuide.pauseByUser(reason);
    sendJson(res, r.ok ? 200 : 400, r);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/desktop-guide/resume") {
    const body = await readJsonBody(req);
    const r = await desktopGuide.resumeGuide(String(body.hint || ""));
    sendJson(res, r.ok ? 200 : 400, r);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/desktop-guide/confirm") {
    const body = await readJsonBody(req);
    const r = await desktopGuide.confirmPendingAction(body.approve === true);
    sendJson(res, r.ok ? 200 : 400, r);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/desktop-guide/execute-step") {
    const r = await desktopGuide.executeCurrentStep();
    sendJson(res, r.ok ? 200 : 400, r);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/desktop-guide/redirect") {
    const body = await readJsonBody(req);
    const r = await desktopGuide.redirectGuide(String(body.instruction || ""), body.preferVisual === true);
    sendJson(res, r.ok ? 200 : 400, r);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/desktop-guide/stop") {
    const body = await readJsonBody(req);
    const reason = body.reason === "explicit_voice" ? "explicit_voice" : body.reason === "explicit_phone" ? "explicit_phone" : "explicit_ui";
    const r = desktopGuide.stopGuide(reason);
    sendJson(res, 200, r);
    return true;
  }

  sendJson(res, 404, { ok: false, error: "not_found" });
  return true;
}
