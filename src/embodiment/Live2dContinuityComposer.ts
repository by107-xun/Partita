import type {
  BehaviorTakeoverCommandPayload,
  BehaviorTakeoverResultPayload,
} from "../../shared/behavior/RealTakeover";

export type Live2dTakeoverResult = BehaviorTakeoverResultPayload["result"];

export interface Live2dTakeoverContext {
  modelId: string;
  hasAction: (name: string) => boolean;
  hasExpression: (name: string) => boolean;
  activeGestureLocked?: boolean;
  nowMs?: number;
}

export type Live2dTakeoverExecAction =
  | { kind: "none" }
  | { kind: "play_action"; name: string }
  | { kind: "touch_pulse" }
  | { kind: "expression_override"; emotion: string; durationMs: number };

export interface Live2dTakeoverDecision {
  result: Live2dTakeoverResult;
  action: Live2dTakeoverExecAction;
  actualTarget?: string;
  reason: string;
}

export function decideLive2dTakeover(
  payload: BehaviorTakeoverCommandPayload,
  ctx: Live2dTakeoverContext,
): Live2dTakeoverDecision {
  if (payload.renderer !== "live2d") {
    return { result: "safe_noop", action: { kind: "none" }, reason: "renderer mismatch" };
  }
  if (payload.modelId !== ctx.modelId) {
    return { result: "stale", action: { kind: "none" }, reason: "live2d model changed" };
  }
  if (payload.effectiveMode === "shadow") {
    return { result: "shadow", action: { kind: "none" }, reason: "live2d shadow observation" };
  }
  if (payload.effectiveMode !== "active" || payload.writer !== "runtime") {
    return { result: "legacy", action: { kind: "none" }, reason: "live2d legacy writer retained" };
  }
  const cmd = payload.command;
  if (!cmd) {
    return { result: "fallback_legacy", action: { kind: "none" }, reason: "no executable live2d command" };
  }

  const nowMs = ctx.nowMs ?? Date.now();
  if (cmd.expiresAt && Number.isFinite(cmd.expiresAt) && nowMs > cmd.expiresAt) {
    return { result: "stale", action: { kind: "none" }, reason: "command already expired" };
  }

  if (payload.channel === "gesture") {
    if (ctx.activeGestureLocked && (cmd.priority ?? 0) < 85) {
      return {
        result: "safe_noop",
        action: { kind: "none" },
        reason: "active motion playing; lower-priority gesture deferred for continuity",
      };
    }
    if (cmd.operation === "live2d.touch.react_procedurally") {
      return {
        result: "applied",
        action: { kind: "touch_pulse" },
        actualTarget: cmd.target || "touch_reaction",
        reason: "applied procedural touch micro-reaction",
      };
    }
    if (cmd.operation === "live2d.motion.play" || cmd.operation === "live2d.expression.play_as_gesture") {
      const candidate = (cmd.resourceName || cmd.target || "").trim();
      if (candidate && ctx.hasAction(candidate)) {
        return {
          result: "applied",
          action: { kind: "play_action", name: candidate },
          actualTarget: candidate,
          reason: `played mapped live2d gesture "${candidate}"`,
        };
      }
      return {
        result: "fallback_legacy",
        action: { kind: "none" },
        reason: `live2d gesture resource "${candidate || "empty"}" unavailable`,
      };
    }
    return { result: "fallback_legacy", action: { kind: "none" }, reason: `unsupported gesture op ${cmd.operation}` };
  }

  if (payload.channel === "expression") {
    if (cmd.operation === "live2d.expression.play" || cmd.operation === "live2d.expression.apply_recipe") {
      const target = (cmd.resourceName || cmd.target || "").trim();
      if (!target) {
        return { result: "fallback_legacy", action: { kind: "none" }, reason: "empty expression target" };
      }
      const durationMs = cmd.expiresAt && cmd.expiresAt > nowMs
        ? Math.max(1200, Math.min(8000, cmd.expiresAt - nowMs))
        : 3200;
      if (cmd.operation === "live2d.expression.play" && ctx.hasExpression(target)) {
        return {
          result: "applied",
          action: { kind: "expression_override", emotion: target, durationMs },
          actualTarget: target,
          reason: `applied mapped live2d expression "${target}"`,
        };
      }
      if (cmd.operation === "live2d.expression.apply_recipe") {
        return {
          result: "applied",
          action: { kind: "expression_override", emotion: target, durationMs },
          actualTarget: target,
          reason: `applied live2d recipe expression "${target}"`,
        };
      }
      return {
        result: "fallback_legacy",
        action: { kind: "none" },
        reason: `live2d expression "${target}" not found`,
      };
    }
    return { result: "fallback_legacy", action: { kind: "none" }, reason: `unsupported expression op ${cmd.operation}` };
  }

  return { result: "safe_noop", action: { kind: "none" }, reason: `channel ${payload.channel} not owned by live2d composer` };
}

export class Live2dExpressionOverrideRamp {
  private emotion = "";
  private weight = 0;
  private untilMs = 0;

  trigger(emotion: string, nowMs: number, durationMs = 3200): void {
    const clean = emotion.trim();
    if (!clean) return;
    this.emotion = clean;
    this.untilMs = nowMs + Math.max(800, Math.min(10_000, durationMs));
  }

  clear(): void {
    this.emotion = "";
    this.weight = 0;
    this.untilMs = 0;
  }

  step(dtSec: number, nowMs: number): { emotion: string; weight: number } {
    const dt = Math.max(0, Math.min(0.1, Number.isFinite(dtSec) ? dtSec : 0));
    const active = Boolean(this.emotion) && nowMs < this.untilMs;
    const target = active ? 1 : 0;
    const tau = active ? 0.14 : 0.28;
    const k = 1 - Math.exp(-dt / tau);
    this.weight += (target - this.weight) * k;
    if (!active && this.weight < 0.008) {
      this.weight = 0;
      this.emotion = "";
    }
    return { emotion: this.emotion, weight: this.weight };
  }
}
