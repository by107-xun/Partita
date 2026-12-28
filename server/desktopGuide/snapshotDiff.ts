import { shapeGateHit } from "../privacyGate";
import type {
  CompressedTakeoverSummary,
  GuideAnnotation,
  InterruptionEvent,
  UiaControl,
  UiaSnapshot,
} from "./types";

const SENSITIVE_FIELD_NAME_RE = /密码|口令|验证码|安全码|支付|password|passcode|pin|secret|token|otp|cvv/i;

export interface SanitizedValue {
  masked: boolean;
  safePreview: string;
  len: number;
}

export function sanitizeControlValue(
  name: string,
  value: string,
  isPassword: boolean,
  valueLen = value.length,
): SanitizedValue {
  if (isPassword || SENSITIVE_FIELD_NAME_RE.test(name)) {
    return { masked: true, safePreview: "", len: 0 };
  }
  const trimmed = String(value || "").trim();
  if (trimmed && shapeGateHit(trimmed)) {
    return { masked: true, safePreview: "", len: 0 };
  }
  const len = Math.max(valueLen, trimmed.length);
  if (!trimmed) return { masked: false, safePreview: "", len };
  return {
    masked: false,
    safePreview: trimmed.length <= 20 ? trimmed : `${trimmed.slice(0, 18)}…`,
    len,
  };
}

function controlKey(c: Pick<UiaControl, "role" | "name" | "automationId">): string {
  if (c.automationId) return `${c.role}#${c.automationId}`;
  return `${c.role}:${c.name}`;
}

function controlLabel(c: Pick<UiaControl, "role" | "name" | "automationId">): string {
  return c.name || c.automationId || c.role;
}

export function observeIncrementalChanges(
  prev: UiaSnapshot,
  curr: UiaSnapshot,
  targetApp: string,
  annotated: GuideAnnotation | null,
  now: number,
): InterruptionEvent[] {
  const out: InterruptionEvent[] = [];
  const prevApp = (prev.app || "").toLowerCase();
  const currApp = (curr.app || "").toLowerCase();
  const targetLow = (targetApp || "").toLowerCase();

  if (curr.hwnd !== prev.hwnd || currApp !== prevApp || curr.title !== prev.title) {
    if (targetLow && currApp && currApp !== targetLow) {
      out.push({
        at: now,
        kind: "off_window",
        app: curr.app,
        summary: `临时切换到 ${curr.app}`,
      });
      return out;
    }
    if (targetLow && prevApp !== targetLow && currApp === targetLow) {
      out.push({
        at: now,
        kind: "returned_window",
        app: curr.app,
        summary: `回到目标窗口「${curr.title.slice(0, 28) || curr.app}」`,
      });
    } else if (curr.title && curr.title !== prev.title) {
      out.push({
        at: now,
        kind: "window_switch",
        app: curr.app,
        summary: `窗口切到「${curr.title.slice(0, 28)}」`,
      });
    }
  }

  if (targetLow && currApp && currApp !== targetLow) return out;

  if (curr.focused && (curr.focused.isPassword || SENSITIVE_FIELD_NAME_RE.test(curr.focused.name))) {
    const prevWasPwd = Boolean(prev.focused && (prev.focused.isPassword || SENSITIVE_FIELD_NAME_RE.test(prev.focused.name)));
    if (!prevWasPwd) {
      out.push({
        at: now,
        kind: "password_masked",
        app: curr.app,
        summary: "在安全/密码框内手动操作（内容已跳过保护）",
      });
    }
    return out;
  }

  const prevMap = new Map<string, UiaControl>();
  for (const c of prev.controls) prevMap.set(controlKey(c), c);

  for (const c of curr.controls) {
    const p = prevMap.get(controlKey(c));
    const label = controlLabel(c);
    if (!p) continue;

    if (c.checked !== null && p.checked !== null && c.checked !== p.checked) {
      out.push({
        at: now,
        kind: "control_toggled",
        app: curr.app,
        summary: `${c.checked ? "勾选" : "取消勾选"}了「${label}」`,
      });
    } else if (c.selected === true && p.selected === false && (c.role === "tab" || c.role === "radio" || c.role === "list_item")) {
      out.push({
        at: now,
        kind: "control_toggled",
        app: curr.app,
        summary: `切到了「${label}」`,
      });
    } else if (c.role === "input" || c.role === "combobox") {
      const svBefore = sanitizeControlValue(p.name, p.value, p.isPassword, p.valueLen);
      const svAfter = sanitizeControlValue(c.name, c.value, c.isPassword, c.valueLen);
      if (svAfter.masked) {
        if (!svBefore.masked) {
          out.push({
            at: now,
            kind: "password_masked",
            app: curr.app,
            summary: `在「${label}」中修改了敏感内容（已脱敏）`,
          });
        }
      } else if (svAfter.len !== svBefore.len || svAfter.safePreview !== svBefore.safePreview) {
        out.push({
          at: now,
          kind: "text_edited",
          app: curr.app,
          summary: svAfter.len > 0
            ? `编辑了「${label}」（约 ${svAfter.len} 字）`
            : `清空了「${label}」`,
        });
      }
    }
    if (out.length >= 4) break;
  }

  if (annotated && didCompleteAnnotatedTarget(prev, curr, annotated)) {
    out.push({
      at: now,
      kind: "target_completed",
      app: curr.app,
      summary: `你已经自己完成了刚才标注的「${annotated.label}」`,
    });
  }

  return out;
}

export function didCompleteAnnotatedTarget(
  before: UiaSnapshot | null,
  after: UiaSnapshot | null,
  annotated: GuideAnnotation | null,
): boolean {
  if (!before || !after || !annotated) return false;
  const match = (c: UiaControl) => {
    if (annotated.targetAutomationId && c.automationId) {
      return c.automationId === annotated.targetAutomationId;
    }
    if (annotated.targetControlName && c.name) {
      return c.name === annotated.targetControlName && (!annotated.role || c.role === annotated.role);
    }
    if (annotated.targetControlId) return c.id === annotated.targetControlId;
    return false;
  };

  const b = before.controls.find(match);
  const a = after.controls.find(match);

  if (b && !a) return true;
  if (b && a) {
    if (b.checked !== null && a.checked !== null && b.checked !== a.checked) return true;
    if (b.selected !== null && a.selected !== null && b.selected !== a.selected) return true;
    if ((b.role === "input" || b.role === "combobox") && (b.valueLen !== a.valueLen || b.value !== a.value)) return true;
  }
  if (before.app && before.app === after.app && before.title !== after.title) return true;
  return false;
}

export function diffUiaSnapshots(
  before: UiaSnapshot | null,
  after: UiaSnapshot | null,
  annotated: GuideAnnotation | null,
  rawEvents: readonly InterruptionEvent[],
): {
  annotatedStepDone: boolean;
  windowChanged: boolean;
  stateChanges: string[];
  offWindowApps: string[];
} {
  const changes: string[] = [];
  const pushUnique = (s: string) => {
    const t = s.trim();
    if (t && !changes.includes(t) && changes.length < 8) changes.push(t);
  };

  const offWindowApps = [...new Set(
    rawEvents.filter((e) => e.kind === "off_window" && e.app).map((e) => e.app!),
  )];

  let annotatedStepDone = rawEvents.some((e) => e.kind === "target_completed")
    || didCompleteAnnotatedTarget(before, after, annotated);

  const windowChanged = Boolean(
    before && after && (before.app !== after.app || before.title !== after.title || before.hwnd !== after.hwnd),
  );

  for (const ev of rawEvents) {
    if (ev.kind === "off_window" || ev.kind === "returned_window") continue;
    pushUnique(ev.summary);
  }

  if (before && after && before.app.toLowerCase() === after.app.toLowerCase()) {
    const beforeMap = new Map(before.controls.map((c) => [controlKey(c), c]));
    const afterMap = new Map(after.controls.map((c) => [controlKey(c), c]));

    if (before.title !== after.title) {
      pushUnique(`界面标题从「${before.title.slice(0, 24)}」变为「${after.title.slice(0, 24)}」`);
    }

    for (const [k, a] of afterMap) {
      const b = beforeMap.get(k);
      const label = controlLabel(a);
      if (!b) continue;
      if (a.checked !== null && b.checked !== null && a.checked !== b.checked) {
        pushUnique(`${a.checked ? "已勾选" : "已取消勾选"}「${label}」`);
      } else if (a.selected === true && b.selected === false && (a.role === "tab" || a.role === "radio")) {
        pushUnique(`当前停留在「${label}」页签`);
      } else if (a.role === "input" || a.role === "combobox") {
        const svB = sanitizeControlValue(b.name, b.value, b.isPassword, b.valueLen);
        const svA = sanitizeControlValue(a.name, a.value, a.isPassword, a.valueLen);
        if (svA.masked) {
          if (!svB.masked || a.valueLen !== b.valueLen) pushUnique(`在「${label}」中完成了安全输入（已脱敏）`);
        } else if (svA.len !== svB.len || svA.safePreview !== svB.safePreview) {
          pushUnique(svA.len > 0 ? `已填写「${label}」（约 ${svA.len} 字）` : `已清空「${label}」`);
        }
      }
    }

    const addedButtons = after.controls
      .filter((a) => !beforeMap.has(controlKey(a)) && a.name && (a.role === "button" || a.role === "tab"))
      .slice(0, 3)
      .map((a) => `「${a.name}」`);
    if (addedButtons.length) {
      pushUnique(`新出现操作项：${addedButtons.join("、")}`);
    }
  } else if (before && after && before.app !== after.app) {
    pushUnique(`当前焦点应用已从 ${before.app || "未知"} 切到 ${after.app || "未知"}`);
  }

  return {
    annotatedStepDone,
    windowChanged,
    stateChanges: changes,
    offWindowApps,
  };
}

export function compressInterruptionEvents(params: {
  pausedAt: number;
  now: number;
  before: UiaSnapshot | null;
  lastObserved: UiaSnapshot | null;
  annotated: GuideAnnotation | null;
  rawEvents: readonly InterruptionEvent[];
  offWindowMs: number;
}): CompressedTakeoverSummary {
  const { pausedAt, now, before, lastObserved, annotated, rawEvents, offWindowMs } = params;
  const diff = diffUiaSnapshots(before, lastObserved, annotated, rawEvents);
  const interruptedSec = Math.max(1, Math.round((now - pausedAt) / 1000));
  const offWindowSec = Math.max(0, Math.round(offWindowMs / 1000));
  const keyChanges = diff.stateChanges.slice(0, 4);

  const parts: string[] = [];
  if (diff.annotatedStepDone && annotated) parts.push(`已自完成「${annotated.label}」`);
  if (keyChanges.length) parts.push(keyChanges.join("；"));
  if (offWindowSec >= 5 && diff.offWindowApps.length) {
    parts.push(`中途切往 ${diff.offWindowApps.slice(0, 2).join("/")} 约 ${offWindowSec} 秒`);
  }
  if (!parts.length) parts.push("期间界面结构基本未变");

  const oneLine = parts.join("；").slice(0, 240);
  return {
    compressedAt: now,
    pausedAt,
    interruptedSec,
    annotatedStepDone: diff.annotatedStepDone,
    offWindowSec,
    offWindowApps: diff.offWindowApps.slice(0, 3),
    keyChanges,
    oneLine,
    droppedRawCount: rawEvents.length,
  };
}
