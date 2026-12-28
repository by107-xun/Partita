import type { GuiActionKind, PlannedGuiAction, ScreenRect, UiaSnapshot } from "./types";

export interface ExecutedStepRecord {
  stepIndex: number;
  actionKind: GuiActionKind;
  label: string;
  targetControlId?: string;
  rect: ScreenRect;
  hwnd: number;
  windowTitle: string;
  source: "uia" | "vlm_l2";
  verified: boolean;
  readbackKind: "window_changed" | "uia_state_changed" | "visual_diff_changed" | "no_effect";
  readbackSummary: string;
  at: number;
}

export interface ActionLoopCheck {
  looping: boolean;
  repeatCount: number;
  failedBefore: boolean;
  reason: string;
}

export function rectIoU(a: ScreenRect, b: ScreenRect): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const interW = Math.max(0, x2 - x1);
  const interH = Math.max(0, y2 - y1);
  const inter = interW * interH;
  if (inter <= 0) return 0;
  const areaA = Math.max(1, a.w * a.h);
  const areaB = Math.max(1, b.w * b.h);
  return inter / (areaA + areaB - inter);
}

export function detectActionLoop(params: {
  proposed: {
    actionKind: GuiActionKind;
    targetControlId?: string;
    label: string;
    rect: ScreenRect;
  };
  history: readonly ExecutedStepRecord[];
  currentSnap: Pick<UiaSnapshot, "hwnd" | "title">;
}): ActionLoopCheck {
  const { proposed, history, currentSnap } = params;
  const isNavRepeat = proposed.actionKind === "scroll" || proposed.actionKind === "key";

  const recentSameWin = history.slice(-6).filter(
    (h) => h.hwnd === currentSnap.hwnd && h.windowTitle === currentSnap.title,
  );
  if (!recentSameWin.length) {
    return { looping: false, repeatCount: 0, failedBefore: false, reason: "" };
  }

  let repeatCount = 0;
  let failedBefore = false;
  for (const h of recentSameWin) {
    if (h.actionKind !== proposed.actionKind) continue;
    const sameCtrl = Boolean(proposed.targetControlId && h.targetControlId && proposed.targetControlId === h.targetControlId);
    const highOverlap = rectIoU(h.rect, proposed.rect) >= 0.55;
    const sameLabel = Boolean(proposed.label && h.label === proposed.label);
    if (sameCtrl || highOverlap || (isNavRepeat && sameLabel)) {
      repeatCount++;
      if (!h.verified) failedBefore = true;
    }
  }

  const threshold = isNavRepeat ? 3 : 1;
  if (repeatCount >= threshold) {
    const why = failedBefore
      ? `「${proposed.label}」在当前画面已经点过且无变化（${repeatCount} 次），避免原地空点循环`
      : `「${proposed.label}」在当前画面刚刚已执行过（${repeatCount} 次），界面未切走，触发重定位`;
    return { looping: true, repeatCount, failedBefore, reason: why };
  }
  return { looping: false, repeatCount, failedBefore, reason: "" };
}

export function formatStepLedgerForPrompt(
  history: readonly ExecutedStepRecord[],
  maxItems = 6,
): string {
  if (!history.length) return "";
  const tail = history.slice(-maxItems);
  const lines = tail.map((h) => {
    const mark = h.verified ? "✓已生效" : "✗未生效(勿重复原坐标)";
    const src = h.source === "vlm_l2" ? "视觉" : "UIA";
    return `- 第${h.stepIndex}步 [${mark}｜${src}] ${h.actionKind}「${h.label}」(x=${h.rect.x},y=${h.rect.y}) → ${h.readbackSummary.slice(0, 36)}`;
  });
  return `【本轮已执行步骤（严禁重复已生效或已失败的原位置，若列表下方可能还有入口请优先考虑 scroll 向下滚动）】\n${lines.join("\n")}`;
}

const SAFE_SHORTCUT_KEYS = new Set([
  "enter",
  "escape",
  "esc",
  "tab",
  "up",
  "down",
  "left",
  "right",
  "pageup",
  "pagedown",
  "home",
  "end",
  "backspace",
  "ctrl+f",
  "ctrl+l",
  "ctrl+a",
  "ctrl+c",
  "ctrl+v",
  "ctrl+s",
  "alt+left",
]);

export function parseRichPlannedAction(params: {
  rawAction?: unknown;
  rect: ScreenRect;
  text?: unknown;
  pressEnter?: unknown;
  key?: unknown;
  delta?: unknown;
}): PlannedGuiAction {
  const cx = params.rect.x + Math.round(params.rect.w / 2);
  const cy = params.rect.y + Math.round(params.rect.h / 2);
  const raw = String(params.rawAction || "click").trim().toLowerCase();

  if (raw === "double_click" || raw === "dblclick") {
    return { kind: "double_click", x: cx, y: cy };
  }
  if (raw === "right_click" || raw === "rclick") {
    return { kind: "right_click", x: cx, y: cy };
  }
  if (raw === "type") {
    const text = String(params.text ?? "").trim().slice(0, 120);
    if (text) {
      return {
        kind: "type",
        x: cx,
        y: cy,
        text,
        ...(params.pressEnter === true ? { pressEnter: true } : {}),
      };
    }
    return { kind: "click", x: cx, y: cy };
  }
  if (raw === "key") {
    const k = String(params.key ?? "").trim().toLowerCase().replace(/\s+/g, "");
    if (SAFE_SHORTCUT_KEYS.has(k)) {
      return { kind: "key", key: k };
    }
    return { kind: "click", x: cx, y: cy };
  }
  if (raw === "scroll" || raw === "scroll_down" || raw === "scroll_up") {
    const numDelta = Number(params.delta);
    const delta = Number.isFinite(numDelta) && numDelta !== 0
      ? Math.max(-1200, Math.min(1200, Math.round(numDelta)))
      : raw === "scroll_up"
        ? 480
        : -480;
    return { kind: "scroll", x: cx, y: cy, delta };
  }
  return { kind: "click", x: cx, y: cy };
}
