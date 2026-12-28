import type { ActionChannelClaims } from "../../../shared/behavior/ActionChannelClaims";
import { energyPresentation } from "../../../shared/behavior/EnergyPresentation";
import type { IdleContinuityPlan, IdleEyePolicy, IdleGesturePhase } from "../../../shared/behavior/IdleBehavior";
import type { CharacterRuntimeState } from "../state/RuntimeState";

export interface IdleBehaviorPolicyOptions {
  random?: () => number;
  enabled?: boolean;
  initialDelayMs?: number;
  cooldownMs?: number;
  gestureDurationMs?: number;
}

interface ResolvedIdleBehaviorPolicy {
  enabled: boolean;
  initialDelayMs: number;
  cooldownMs: number;
  gestureDurationMs: number;
}

const MICRO_IDLE_CLAIMS: Readonly<ActionChannelClaims> = Object.freeze({
  gaze: "additive",
  expression: "none",
  posture: "additive",
  gesture: "none",
  spatial: "none",
});

const IDLE_GESTURE_CLAIMS: Readonly<ActionChannelClaims> = Object.freeze({
  gaze: "none",
  expression: "none",
  posture: "additive",
  gesture: "exclusive",
  spatial: "none",
});

export function idleEyePolicy(energyValue: number | undefined): IdleEyePolicy {
  const presentation = energyPresentation(energyValue);
  return {
    ...presentation,
    composition: "base_openness_x_blink_envelope",
    reason: presentation.energy >= 0.38
      ? ["normal energy uses the natural eye-open plateau", "blink remains a separate transient envelope"]
      : ["low energy continuously increases sleepiness", "attention target remains unchanged", "blink remains a separate transient envelope"],
  };
}

export const OWNER_FOCUS_BLOCK_AT = 0.6;

function activeOngoing(state: CharacterRuntimeState): boolean {
  return state.ongoing?.status === "active" || state.ongoing?.status === "waiting";
}

function activeTransient(state: CharacterRuntimeState, now: number): boolean {
  return state.transientEvents.some((event) => event.expiresAt > now);
}

function idleBlockers(state: CharacterRuntimeState, now: number): string[] {
  const blockers: string[] = [];
  if (state.activity.mode !== "idle") blockers.push(`activity:${state.activity.mode}`);
  if (activeOngoing(state)) blockers.push(`ongoing:${state.ongoing?.kind}`);
  if (activeTransient(state, now)) blockers.push("active_transient_event");
  if (state.attention.target.kind !== "none" && state.attention.strength >= 0.6) {
    blockers.push(`attention:${state.attention.target.kind}`);
  }
  const ownerFocus = process.env.PARTITA_ATTENTION_IDLE === "0" ? undefined : state.ownerState?.focus;
  const idleAct = process.env.PARTITA_ATTENTION_IDLE === "0" ? undefined : state.ownerState?.idleAct;
  if (idleAct === "no") blockers.push("owner_in_meeting");
  else if (idleAct !== "yes" && ownerFocus !== undefined && ownerFocus >= OWNER_FOCUS_BLOCK_AT) blockers.push("owner_focused");
  return blockers;
}

function envMs(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

function resolvedPolicy(options: IdleBehaviorPolicyOptions): ResolvedIdleBehaviorPolicy {
  return {
    enabled: options.enabled ?? process.env.PARTITA_IDLE_POLICY !== "0",
    initialDelayMs: Math.max(1_000, options.initialDelayMs ?? envMs("PARTITA_IDLE_INITIAL_MS", 25_000)),
    cooldownMs: Math.max(10_000, options.cooldownMs ?? envMs("PARTITA_IDLE_COOLDOWN_MS", 40_000)),
    gestureDurationMs: Math.max(500, options.gestureDurationMs ?? envMs("PARTITA_IDLE_GESTURE_MS", 9_000)),
  };
}

function jitteredCooldown(cooldownMs: number, random: () => number): number {
  return Math.round(cooldownMs * (0.65 + random() * 0.7));
}

export class IdleBehaviorController {
  private readonly random: () => number;
  private readonly policy: ResolvedIdleBehaviorPolicy;
  private previousActivityMode?: CharacterRuntimeState["activity"]["mode"];
  private nextGestureAt?: number;
  private activeGesture?: { startedAt: number; activeUntil: number };
  private lastTriggeredAt?: number;

  constructor(options: IdleBehaviorPolicyOptions = {}) {
    this.policy = resolvedPolicy(options);
    this.random = options.random ?? Math.random;
  }

  completeGesture(actionToken: string, now = Date.now()): boolean {
    if (!this.activeGesture || actionToken !== `idle-gesture:${this.activeGesture.startedAt}`) return false;
    this.activeGesture = undefined;
    this.nextGestureAt = now + jitteredCooldown(this.policy.cooldownMs, this.random);
    return true;
  }

  evaluate(state: CharacterRuntimeState, now = Date.now()): IdleContinuityPlan {
    const eye = idleEyePolicy(state.affect.energy);
    const blockers = idleBlockers(state, now);
    const eligible = this.policy.enabled && blockers.length === 0;
    let phase: IdleGesturePhase = this.policy.enabled ? "waiting" : "disabled";
    const reason: string[] = [];

    if (!this.policy.enabled) {
      this.activeGesture = undefined;
      this.nextGestureAt = undefined;
      reason.push("idle policy disabled by kill switch");
    } else if (!eligible) {
      if (this.activeGesture && this.activeGesture.activeUntil > now) reason.push("active idle gesture interrupted by runtime state");
      this.activeGesture = undefined;
      this.nextGestureAt = undefined;
      phase = "blocked";
      reason.push(...blockers.map((blocker) => `blocked:${blocker}`));
    } else {
      const enteredIdle = this.previousActivityMode !== "idle";
      if (enteredIdle || this.nextGestureAt === undefined) this.nextGestureAt = now + this.policy.initialDelayMs;

      if (this.activeGesture && this.activeGesture.activeUntil <= now) {
        this.nextGestureAt = this.activeGesture.activeUntil + jitteredCooldown(this.policy.cooldownMs, this.random);
        this.activeGesture = undefined;
      }
      if (!this.activeGesture && this.nextGestureAt <= now) {
        this.activeGesture = { startedAt: now, activeUntil: now + this.policy.gestureDurationMs };
        this.lastTriggeredAt = now;
      }

      if (this.activeGesture) {
        phase = "active";
        reason.push("low-frequency idle gesture window is active");
      } else if (this.lastTriggeredAt !== undefined && this.nextGestureAt > now) {
        phase = "cooldown";
        reason.push("idle gesture is cooling down");
      } else {
        phase = "waiting";
        reason.push("waiting for the low-frequency idle gesture window");
      }
    }
    this.previousActivityMode = state.activity.mode;

    const microActive = this.policy.enabled && state.activity.mode === "idle" && !activeTransient(state, now);
    const nextTransitionAt = this.activeGesture?.activeUntil ?? this.nextGestureAt;
    return {
      schemaVersion: 1,
      mode: "dark",
      enabled: this.policy.enabled,
      generatedAt: now,
      activityMode: state.activity.mode,
      eye,
      baseline: {
        idleClass: "baseline",
        active: this.policy.enabled,
        operations: ["breathing", "blink", "attention_directed_gaze", "low_amplitude_sway"],
        reason: ["continuous procedural life does not require a full motion clip"],
      },
      micro: {
        idleClass: "micro",
        active: microActive,
        amplitude: microActive ? 0.12 + eye.energy * 0.08 : 0,
        preservesAttentionTarget: true,
        preservesBaseExpression: true,
        claims: { ...MICRO_IDLE_CLAIMS },
        operations: ["weight_shift", "head_drift", "breathing_offset", "small_gaze_drift"],
        reason: microActive
          ? ["micro idle is additive and preserves attention and base expression"]
          : ["micro idle is suppressed outside an uninterrupted idle activity"],
      },
      gesture: {
        idleClass: "gesture",
        phase,
        eligible,
        interruptible: true,
        cooldownMs: this.policy.cooldownMs,
        claims: { ...IDLE_GESTURE_CLAIMS },
        ...(this.activeGesture ? {
          semanticAction: "idle" as const,
          startedAt: this.activeGesture.startedAt,
          activeUntil: this.activeGesture.activeUntil,
        } : {}),
        ...(this.lastTriggeredAt !== undefined ? { lastTriggeredAt: this.lastTriggeredAt } : {}),
        ...(this.nextGestureAt !== undefined ? { nextEligibleAt: this.nextGestureAt } : {}),
        reason,
      },
      ...(nextTransitionAt !== undefined ? { nextTransitionAt } : {}),
      reason: [
        "idle baseline, micro idle, and idle gesture remain separate layers",
        "motion assets do not define cognitive activity",
      ],
    };
  }
}
