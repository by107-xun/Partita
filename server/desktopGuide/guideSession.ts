import { compressInterruptionEvents, diffUiaSnapshots, observeIncrementalChanges } from "./snapshotDiff";
import type {
  CompressedTakeoverSummary,
  ExitReason,
  GuideAnnotation,
  GuideMode,
  GuideOverlayPayload,
  GuideSessionState,
  InterruptionEvent,
  PendingGuiConfirm,
  ResumeHandoffBriefing,
  ScreenRect,
  TakeoverTrigger,
  UiaSnapshot,
} from "./types";

export const RING_MAX_EVENTS = 40;
export const OFF_WINDOW_DORMANT_MS = 2 * 60_000;
export const PAUSE_COMPRESS_MS = 3 * 60_000;
export const DORMANT_TTL_MS = 30 * 60_000;
export const TARGET_CLOSED_GRACE_MS = 15_000;
export const SEAMLESS_AUTO_RESUME_IDLE_MS = 1800;
const SYSTEM_GUIDE_SHELL_APPS = new Set([
  "searchhost.exe",
  "searchapp.exe",
  "startmenuexperiencehost.exe",
  "shellexperiencehost.exe",
  "explorer.exe",
  "systemsettings.exe",
  "control.exe",
  "mmc.exe",
  "taskmgr.exe",
]);

export type TakeoverDecision =
  | { action: "keep_paused"; why: string }
  | { action: "auto_resume"; why: string }
  | { action: "demote_dormant"; why: string }
  | { action: "implicit_exit"; reason: ExitReason; why: string };

export function classifyPauseLifecycle(params: {
  state: GuideSessionState;
  pausedAt: number;
  now: number;
  continuousOffWindowMs: number;
  targetMissingMs: number;
}): TakeoverDecision {
  const { state, pausedAt, now, continuousOffWindowMs, targetMissingMs } = params;
  const elapsed = Math.max(0, now - pausedAt);

  if (elapsed >= DORMANT_TTL_MS) {
    return {
      action: "implicit_exit",
      reason: "dormant_ttl_expired",
      why: "挂起超过 30 分钟未恢复，自动结束引导并清空打断记录",
    };
  }
  if (targetMissingMs >= TARGET_CLOSED_GRACE_MS) {
    return {
      action: "implicit_exit",
      reason: "target_closed",
      why: "目标应用窗口已关闭超过 15 秒，自动结束引导并清空记录",
    };
  }
  if (state === "paused_by_user") {
    if (continuousOffWindowMs >= OFF_WINDOW_DORMANT_MS) {
      return {
        action: "demote_dormant",
        why: "已在无关窗口停留满 2 分钟，先休眠收起悬浮条（30 分钟内仍可一键恢复）",
      };
    }
    if (elapsed >= PAUSE_COMPRESS_MS) {
      return {
        action: "demote_dormant",
        why: "暂停已满 3 分钟，已将打断观察压缩为紧凑摘要并转入低耗休眠态",
      };
    }
  }
  return { action: "keep_paused", why: "用户短暂接管中" };
}

export class DesktopGuideSession {
  private sessionId = "";
  private state: GuideSessionState = "idle";
  private mode: GuideMode = "teach";
  private goal = "";
  private stepIndex = 0;
  private targetApp = "";
  private targetPid = 0;
  private monitorRect: ScreenRect = { x: 0, y: 0, w: 1920, h: 1080 };
  private sensitiveReason = "";

  private annotation: GuideAnnotation | null = null;
  private pausedAt: number | null = null;
  private takeoverReason: TakeoverTrigger | null = null;

  private beforeSnapshot: UiaSnapshot | null = null;
  private beforeWindowAnchor: { app: string; title: string } = { app: "", title: "" };
  private lastObservedSnapshot: UiaSnapshot | null = null;
  private rawEvents: InterruptionEvent[] = [];
  private compressedSummary: CompressedTakeoverSummary | null = null;
  private memoryTier: "none" | "tier0_ring" | "tier1_compressed" | "purged" = "none";

  private offWindowSince: number | null = null;
  private totalOffWindowMs = 0;
  private targetMissingSince: number | null = null;

  private lastResumeSummary = "";
  private completionNotice = "";
  private pendingConfirm: PendingGuiConfirm | null = null;
  private lastReadbackNote = "";
  private resumeCount = 0;
  private lastExitReason: ExitReason | null = null;
  private updatedAt = 0;

  getState(): GuideSessionState { return this.state; }
  getMode(): GuideMode { return this.mode; }
  setMode(mode: GuideMode, now = Date.now()): void { this.mode = mode; this.updatedAt = now; }
  getAnnotation(): GuideAnnotation | null { return this.annotation; }
  getPendingConfirm(): PendingGuiConfirm | null { return this.pendingConfirm; }
  setPendingConfirm(c: PendingGuiConfirm | null, now = Date.now()): void {
    this.pendingConfirm = c;
    this.updatedAt = now;
  }
  getLastReadbackNote(): string { return this.lastReadbackNote; }
  setLastReadbackNote(note: string, now = Date.now()): void {
    this.lastReadbackNote = String(note || "").slice(0, 80);
    this.updatedAt = now;
  }
  updateAnnotationExecPhase(
    phase: NonNullable<GuideAnnotation["execPhase"]>,
    style?: GuideAnnotation["style"],
    now = Date.now(),
  ): void {
    if (!this.annotation) return;
    this.annotation = {
      ...this.annotation,
      execPhase: phase,
      ...(style ? { style } : {}),
    };
    this.updatedAt = now;
  }
  advanceStepIndex(): number {
    this.stepIndex++;
    return this.stepIndex;
  }
  getLastExitReason(): ExitReason | null { return this.lastExitReason; }
  getResumeCount(): number { return this.resumeCount; }
  getMemoryTier(): "none" | "tier0_ring" | "tier1_compressed" | "purged" { return this.memoryTier; }
  getRawEventCount(): number { return this.rawEvents.length; }
  getCompressedSummary(): CompressedTakeoverSummary | null { return this.compressedSummary; }
  getTargetApp(): string { return this.targetApp; }
  getGoal(): string { return this.goal; }

  start(params: {
    goal: string;
    mode?: GuideMode;
    initialSnapshot?: UiaSnapshot | null;
    now?: number;
  }): GuideOverlayPayload {
    const now = params.now ?? Date.now();
    this.purgeInterruptionMemory("none");
    this.sessionId = `guide_${now.toString(36)}`;
    this.state = "guiding";
    this.goal = String(params.goal || "桌面引导").trim().slice(0, 120);
    this.mode = params.mode ?? "teach";
    this.stepIndex = 1;
    this.annotation = null;
    this.pausedAt = null;
    this.takeoverReason = null;
    this.lastResumeSummary = "";
    this.completionNotice = "";
    this.pendingConfirm = null;
    this.lastReadbackNote = "";
    this.resumeCount = 0;
    this.lastExitReason = null;
    this.updatedAt = now;

    if (params.initialSnapshot) {
      this.applySnapshotMeta(params.initialSnapshot);
      this.lastObservedSnapshot = params.initialSnapshot;
      if (params.initialSnapshot.sensitiveReason && this.mode === "assist") {
        this.mode = "teach";
      }
    }
    return this.toOverlayPayload(now);
  }

  setAnnotation(ann: Omit<GuideAnnotation, "id" | "stepIndex" | "createdAt"> & { stepIndex?: number }, now = Date.now()): GuideOverlayPayload {
    if (this.state !== "guiding") return this.toOverlayPayload(now);
    const idx = ann.stepIndex ?? this.stepIndex;
    this.stepIndex = idx;
    if (ann.monitorRect) this.monitorRect = ann.monitorRect;
    this.annotation = {
      ...ann,
      id: `ann_${idx}_${now.toString(36)}`,
      stepIndex: idx,
      createdAt: now,
    };
    this.updatedAt = now;
    return this.toOverlayPayload(now);
  }

  onUserTakeover(
    reason: TakeoverTrigger,
    beforeSnapshot: UiaSnapshot | null,
    now = Date.now(),
  ): GuideOverlayPayload | null {
    if (this.state !== "guiding") return null;
    this.state = "paused_by_user";
    this.pausedAt = now;
    this.takeoverReason = reason;
    this.pendingConfirm = null;
    this.beforeSnapshot = beforeSnapshot ?? this.lastObservedSnapshot;
    this.lastObservedSnapshot = this.beforeSnapshot;
    if (this.beforeSnapshot) {
      this.applySnapshotMeta(this.beforeSnapshot);
      this.beforeWindowAnchor = { app: this.beforeSnapshot.app, title: this.beforeSnapshot.title };
    }
    this.rawEvents = [];
    this.compressedSummary = null;
    this.memoryTier = "tier0_ring";
    this.offWindowSince = null;
    this.totalOffWindowMs = 0;
    this.targetMissingSince = null;
    this.updatedAt = now;
    return this.toOverlayPayload(now);
  }

  observeDuringPause(curr: UiaSnapshot, now = Date.now(), targetProcessAlive = true): {
    eventsAdded: InterruptionEvent[];
    lifecycle: TakeoverDecision;
  } {
    if (this.state !== "paused_by_user" || !this.pausedAt) {
      return { eventsAdded: [], lifecycle: { action: "keep_paused", why: "not_paused" } };
    }

    const currAppLow = (curr.app || "").toLowerCase();
    const targetLow = (this.targetApp || "").toLowerCase();
    const isSystemShellFollow = SYSTEM_GUIDE_SHELL_APPS.has(currAppLow);
    const isOffWindow = Boolean(targetLow && currAppLow && currAppLow !== targetLow && !isSystemShellFollow);

    if (isOffWindow) {
      if (this.offWindowSince === null) this.offWindowSince = now;
    } else if (this.offWindowSince !== null) {
      this.totalOffWindowMs += Math.max(0, now - this.offWindowSince);
      this.offWindowSince = null;
    }

    if (!targetProcessAlive && !isSystemShellFollow) {
      if (this.targetMissingSince === null) this.targetMissingSince = now;
    } else {
      this.targetMissingSince = null;
    }

    const prev = this.lastObservedSnapshot ?? this.beforeSnapshot;
    const effectiveTargetForDiff = isSystemShellFollow ? curr.app : this.targetApp;
    const added = prev
      ? observeIncrementalChanges(prev, curr, effectiveTargetForDiff, this.annotation, now)
      : [];

    for (const ev of added) {
      const last = this.rawEvents[this.rawEvents.length - 1];
      if (last && last.kind === ev.kind && last.summary === ev.summary) continue;
      this.rawEvents.push(ev);
      if (this.rawEvents.length > RING_MAX_EVENTS) {
        this.rawEvents.shift();
      }
    }

    if (!isOffWindow) {
      this.lastObservedSnapshot = curr;
      this.applySnapshotMeta(curr);
    }
    this.updatedAt = now;

    const lifecycle = this.tickLifecycle(now, targetProcessAlive || isSystemShellFollow);
    if (lifecycle.action === "keep_paused") {
      const manualPause = this.takeoverReason === "voice_pause" || this.takeoverReason === "ui_pause";
      const inPassword = Boolean(curr.focused?.isPassword);
      const idleOk = typeof curr.inputIdleMs === "number" && curr.inputIdleMs >= SEAMLESS_AUTO_RESUME_IDLE_MS;
      const pauseElapsedOk = now - this.pausedAt >= 1500;
      if (!manualPause && !isOffWindow && !inPassword && idleOk && pauseElapsedOk) {
        return {
          eventsAdded: added,
          lifecycle: { action: "auto_resume", why: "用户操作停稳，自动无感衔接下一步标注" },
        };
      }
    }
    return { eventsAdded: added, lifecycle };
  }

  tickLifecycle(now = Date.now(), targetProcessAlive = true): TakeoverDecision {
    if ((this.state !== "paused_by_user" && this.state !== "dormant") || !this.pausedAt) {
      return { action: "keep_paused", why: "not_waiting" };
    }

    if (!targetProcessAlive) {
      if (this.targetMissingSince === null) this.targetMissingSince = now;
    } else {
      this.targetMissingSince = null;
    }

    const continuousOffWindowMs = this.offWindowSince !== null ? Math.max(0, now - this.offWindowSince) : 0;
    const targetMissingMs = this.targetMissingSince !== null ? Math.max(0, now - this.targetMissingSince) : 0;

    const dec = classifyPauseLifecycle({
      state: this.state,
      pausedAt: this.pausedAt,
      now,
      continuousOffWindowMs,
      targetMissingMs,
    });

    if (dec.action === "demote_dormant" && this.state === "paused_by_user") {
      this.compressToDormant(now);
    } else if (dec.action === "implicit_exit") {
      this.end(dec.reason, now);
    }
    return dec;
  }

  private compressToDormant(now: number): void {
    const offMs = this.totalOffWindowMs + (this.offWindowSince !== null ? Math.max(0, now - this.offWindowSince) : 0);
    this.compressedSummary = compressInterruptionEvents({
      pausedAt: this.pausedAt ?? now,
      now,
      before: this.beforeSnapshot,
      lastObserved: this.lastObservedSnapshot,
      annotated: this.annotation,
      rawEvents: this.rawEvents,
      offWindowMs: offMs,
    });
    this.rawEvents = [];
    this.beforeSnapshot = null;
    this.lastObservedSnapshot = null;
    this.state = "dormant";
    this.memoryTier = "tier1_compressed";
    this.updatedAt = now;
  }

  requestResume(freshAfterSnapshot: UiaSnapshot | null, now = Date.now()): {
    ok: boolean;
    briefing: ResumeHandoffBriefing | null;
    overlay: GuideOverlayPayload;
  } {
    if (this.state !== "paused_by_user" && this.state !== "dormant") {
      return { ok: false, briefing: null, overlay: this.toOverlayPayload(now) };
    }

    const wasDormant = this.state === "dormant";
    const pausedAt = this.pausedAt ?? now;
    const interruptedSec = Math.max(1, Math.round((now - pausedAt) / 1000));
    const afterWin = freshAfterSnapshot
      ? { app: freshAfterSnapshot.app, title: freshAfterSnapshot.title }
      : this.beforeWindowAnchor;

    let annotatedStepDone = false;
    let windowChanged = false;
    let stateChanges: string[] = [];
    let offWindowNote = "";

    if (wasDormant && this.compressedSummary) {
      annotatedStepDone = this.compressedSummary.annotatedStepDone;
      stateChanges = [...this.compressedSummary.keyChanges];
      if (freshAfterSnapshot && (
        freshAfterSnapshot.app !== this.beforeWindowAnchor.app
        || freshAfterSnapshot.title !== this.beforeWindowAnchor.title
      )) {
        windowChanged = true;
        stateChanges.push(`恢复时界面位于「${freshAfterSnapshot.title.slice(0, 28) || freshAfterSnapshot.app}」`);
      }
      if (this.compressedSummary.offWindowSec >= 5 && this.compressedSummary.offWindowApps.length) {
        offWindowNote = `中途曾切往 ${this.compressedSummary.offWindowApps.join("、")}（约 ${this.compressedSummary.offWindowSec} 秒）`;
      }
    } else {
      const diff = diffUiaSnapshots(this.beforeSnapshot, freshAfterSnapshot, this.annotation, this.rawEvents);
      annotatedStepDone = diff.annotatedStepDone;
      windowChanged = diff.windowChanged;
      stateChanges = diff.stateChanges;
      const offSec = Math.round(
        (this.totalOffWindowMs + (this.offWindowSince !== null ? Math.max(0, now - this.offWindowSince) : 0)) / 1000,
      );
      if (offSec >= 3 && diff.offWindowApps.length) {
        offWindowNote = `中途曾短暂切往 ${diff.offWindowApps.join("、")}（约 ${offSec} 秒）`;
      }
    }

    const changesText = stateChanges.length
      ? stateChanges.join("；")
      : "界面没有明显结构变化";
    const stepText = annotatedStepDone && this.annotation
      ? `用户已自行完成刚才标注的「${this.annotation.label}」`
      : this.annotation
        ? `刚才标注的「${this.annotation.label}」仍在当前界面`
        : "此前尚未落标";
    const promptSummary =
      `【桌面标注重新接管简报】目标：「${this.goal}」。用户打断接管了 ${interruptedSec} 秒${wasDormant ? "（曾休眠压缩）" : ""}。`
      + `${stepText}。期间变化：${changesText}${offWindowNote ? `（${offWindowNote}）` : ""}。`
      + `请基于最新前台控件树直接衔接下一步标注，不要重复已经完成的步骤。`;

    const briefing: ResumeHandoffBriefing = {
      sessionId: this.sessionId,
      goal: this.goal,
      pausedAt,
      resumedAt: now,
      interruptedSec,
      wasDormant,
      annotatedStepDone,
      windowChanged,
      beforeWindow: { ...this.beforeWindowAnchor },
      afterWindow: afterWin,
      stateChanges,
      offWindowNote,
      promptSummary,
    };

    this.state = "guiding";
    this.resumeCount++;
    if (annotatedStepDone) this.stepIndex++;
    this.lastResumeSummary = annotatedStepDone && this.annotation
      ? `看到你已完成「${this.annotation.label}」，继续标下一步`
      : stateChanges.length
        ? `已同步你刚才的操作（${stateChanges[0]}），继续标注`
        : `已重新接管标注（暂停 ${interruptedSec} 秒）`;

    this.purgeInterruptionMemory("none");
    this.pausedAt = null;
    this.takeoverReason = null;
    if (freshAfterSnapshot) {
      this.applySnapshotMeta(freshAfterSnapshot);
      this.lastObservedSnapshot = freshAfterSnapshot;
    }
    this.updatedAt = now;

    return { ok: true, briefing, overlay: this.toOverlayPayload(now) };
  }

  end(reason: ExitReason, now = Date.now(), notice = ""): GuideOverlayPayload {
    this.lastExitReason = reason;
    this.completionNotice = notice;
    this.state = "ended";
    this.annotation = null;
    this.pendingConfirm = null;
    this.lastReadbackNote = "";
    this.pausedAt = null;
    this.takeoverReason = null;
    this.purgeInterruptionMemory("purged");
    this.updatedAt = now;
    return this.toOverlayPayload(now);
  }

  private purgeInterruptionMemory(tierAfter: "none" | "purged"): void {
    this.beforeSnapshot = null;
    this.lastObservedSnapshot = null;
    this.rawEvents = [];
    this.compressedSummary = null;
    this.offWindowSince = null;
    this.totalOffWindowMs = 0;
    this.targetMissingSince = null;
    this.memoryTier = tierAfter;
  }

  private applySnapshotMeta(snap: UiaSnapshot): void {
    if (snap.app) this.targetApp = snap.app;
    if (snap.pid) this.targetPid = snap.pid;
    if (snap.monitorRect && snap.monitorRect.w > 0) this.monitorRect = snap.monitorRect;
    this.sensitiveReason = snap.sensitiveReason || "";
  }

  toOverlayPayload(now = Date.now()): GuideOverlayPayload {
    const takeoverDurationSec = this.pausedAt ? Math.max(0, Math.round((now - this.pausedAt) / 1000)) : 0;
    let bannerTitle = "";
    let bannerSubtitle = "";

    if (this.state === "guiding") {
      bannerTitle = this.mode === "teach"
        ? `🎯 桌宠标注引导中（只指不点）· 第 ${this.stepIndex} 步`
        : `🎯 桌宠伴随标注中 · 第 ${this.stepIndex} 步`;
      bannerSubtitle = this.sensitiveReason
        ? `安全保护窗口（已自动只指不点）· 动鼠标即让权 · 双击 Esc 退出`
        : this.lastResumeSummary
          ? `${this.lastResumeSummary} · 动鼠标即让权 · 双击 Esc 退出`
          : `动鼠标/键盘立即让权 · 双击 Esc 随时退出`;
    } else if (this.state === "paused_by_user") {
      const manual = this.takeoverReason === "voice_pause" || this.takeoverReason === "ui_pause";
      bannerTitle = manual
        ? `⏸ 已手动暂停（${takeoverDurationSec}s）`
        : `⏸ 你正在操作（停稳 2 秒自动续标）`;
      bannerSubtitle = manual
        ? `弄完点「继续标注」或说「继续标注」恢复；双击 Esc 退出并清空记录`
        : `桌宠已静默让权，等你手停稳自动衔接下一步；也可点此立刻续标或双击 Esc 退出`;
    } else if (this.state === "dormant") {
      bannerTitle = `🌙 引导已休眠（已压缩摘要，0 占用）`;
      bannerSubtitle = `30 分钟内可随时点「恢复标注」或说「继续标注」接着指；超时或退出自动清空`;
    } else if (this.state === "ended") {
      bannerTitle = this.completionNotice || "桌面标注已结束";
      bannerSubtitle = "临时观察记录已清空";
    }

    return {
      sessionId: this.sessionId,
      state: this.state,
      mode: this.mode,
      goal: this.goal,
      stepIndex: this.stepIndex,
      annotation: this.state === "guiding" ? this.annotation : null,
      monitorRect: { ...this.monitorRect },
      sensitiveReason: this.sensitiveReason,
      pausedAt: this.pausedAt,
      takeoverReason: this.takeoverReason,
      takeoverDurationSec,
      canResume: this.state === "paused_by_user" || this.state === "dormant",
      bannerTitle,
      bannerSubtitle,
      lastResumeSummary: this.lastResumeSummary,
      pendingConfirm: this.state === "guiding" && this.pendingConfirm ? { ...this.pendingConfirm } : null,
      lastReadbackNote: this.lastReadbackNote,
      memoryTier: this.memoryTier,
      rawEventCount: this.rawEvents.length,
      updatedAt: this.updatedAt || now,
    };
  }
}
